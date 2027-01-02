"use strict";
/* 05-theme-session.js：隔离世界桥、会话状态机、试用转正、统计准入与热重载解绑（规格 §9.1–§9.3）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function docV2(overrides) {
  const o = Object.assign({}, overrides);
  if (o.schemaVersion === 3) return Object.assign({ schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} }, o);
  const locks = {}, previousLocks = {};
  if (o.lock && o.lock.themeId) locks[o.lock.themeId] = o.lock;
  if (o.previous && o.previous.themeId) previousLocks[o.previous.themeId] = o.previous;
  return {
    schemaVersion: 3,
    revision: o.revision !== undefined ? o.revision : 1,
    activeThemeIds: Object.keys(locks).sort(),
    locks,
    previousLocks,
    runtime: o.runtime || { quality: "adaptive" },
    settings: o.settings || {}
  };
}

function clientStub(doc) {
  const api = { requests: [], subs: [], evtSubs: [], current: doc };
  api.snapshot = () => api.current && JSON.parse(JSON.stringify(api.current));
  api.subscribe = (fn) => { api.subs.push(fn); return () => { const i = api.subs.indexOf(fn); if (i >= 0) api.subs.splice(i, 1); }; };
  api.onEvent = (fn) => { api.evtSubs.push(fn); return () => { const i = api.evtSubs.indexOf(fn); if (i >= 0) api.evtSubs.splice(i, 1); }; };
  api.publish = (next) => { api.current = next; api.subs.slice().forEach((fn) => fn()); };
  api.emit = (evt) => api.evtSubs.slice().forEach((fn) => fn(evt));
  api.request = (action, payload, done) => { api.requests.push({ action, payload, done }); return "r" + api.requests.length; };
  api.lang = () => "zh";
  api.tokens = () => ({ scene: { "env-sun": "#f6b73c" }, color: { "c-bg": { fallback: "#161616" } } });
  api.loadError = () => null;
  api.reply = (index, result) => api.requests[index].done(result);
  /* 统计队列走 client.stats 面（与真 client 同一出口）：clear/get 落成对应动作并同步回执 */
  api.statAdds = [];
  api.stats = (action, batch, done) => {
    if (action === "add") api.statAdds.push(batch);
    if (action === "clear") { api.requests.push({ action: "theme-stats-clear", payload: { protocol: 1, confirmed: true }, done }); done({ ok: true }); return; }
    if (action === "get") { api.requests.push({ action: "theme-stats-get", payload: { protocol: 1 }, done }); done({ ok: true, generation: 0, today: {}, total: {} }); return; }
    done({ ok: true });
  };
  return api;
}

const CTX_FILES = ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"];   /* session 消费 client 的 zuThemeClone/zuThemePlainObject */

function makeSandbox(extra) {
  const ctx = vm.createContext(Object.assign({ setTimeout, clearTimeout }, extra));
  for (const name of CTX_FILES) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
  }
  return ctx;
}

/* 世界桩：window 收 message 监听与 postMessage 出站；document 造图层节点。 */
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

function sessionHarness(opts) {
  opts = opts || {};
  const ctx = makeSandbox(opts.sandbox);
  const client = clientStub(opts.doc || docV2());
  const world = dom.sessionWorld();
  const stats = { recorded: [], record(metric, count) { stats.recorded.push([metric, count]); } };
  const envStub = { revokes: [], released: [], acquire(owner, generation, revoke) { envStub.revokes.push(revoke); envStub.lastOwner = owner; envStub.lastGen = generation; return { ok: true, token: { owner } }; } };
  ctx.zuThemeEnvAcquire = opts.acquire || envStub.acquire;
  ctx.zuThemeEnvRelease = (token) => { envStub.released.push(token); return true; };
  const statistics = opts.stats || stats;
  /* noStats＝生产接线（zuThemeBoot 不传 statistics，由会话自建队列）；其余用例显式传桩 */
  const raw = ctx.zuThemeCreateSession(Object.assign({
    client, document: world.document, window: world.window, generation: 1,
    crypto: opts.crypto || {}, lang: "zh",
  }, opts.noStats ? {} : { statistics }));
  /* vm 跨界的对象原型不同，deepEqual 需先落主上下文：出口包一层数据克隆。 */
  const session = {
    status: () => JSON.parse(JSON.stringify(raw.status())),
    drops: () => JSON.parse(JSON.stringify(raw.drops())),
    statistics: raw.statistics,
    workChanged: raw.workChanged, openSettings: raw.openSettings, closeSettings: raw.closeSettings,
    applySettingsEdit: raw.applySettingsEdit, dispose: raw.dispose,
  };
  return { ctx, client, world, stats: statistics, session, raw, envStub };
}

/* IF-R2.0 §4b（A05，接口加法）：status() 新增 wakes／paused——全量 deepEqual 前摘除新键单独验形，
 * 其余键与旧契约形状逐一比对（不放松任何旧断言）。 */
function assertStatusShape(st, expected, message) {
  assert.equal(st.paused, false, message ? message + "：paused=false" : "paused=false");
  assert.ok(st.wakes, message ? message + "：wakes 在" : "wakes 在");
  for (const k of ["scheduled", "fired", "ipc"]) assert.equal(typeof st.wakes[k], "number", message ? message + "：wakes." + k + " 是数" : "wakes." + k + " 是数");
  for (const k of ["draw", "layout", "workerTicks", "audio"]) assert.equal(st.wakes[k], 0, message ? message + "：wakes." + k + "===0" : "wakes." + k + "===0");
  const { wakes, paused, ...rest } = st;
  assert.deepEqual(rest, expected, message);
}

function mountReplies(client, world) {
  /* 对所有未应答的 theme-load 请求回一份合法载入回执；返回对应 instance/nonce。 */
  const out = [];
  client.requests.forEach((req, index) => {
    if (req.action !== "theme-load" || req.done === null) return;
    const instance = ("aaaa000" + index).repeat(4), nonce = ("bbbb111" + index).repeat(4);   // §9.2：32 位小写十六进制
    req.done({ ok: true, instance, nonce, lockDigest: "digest-" + index, version: "1.0.0" });
    req.done = null;
    out.push({ instance, nonce });
  });
  return out;
}

test("native snapshot keeps the page untouched: no requests, no layers, no slot", () => {
  const h = sessionHarness();
  assert.deepEqual(h.client.requests.filter((r) => r.action !== "theme-stats-get"), []);
  assert.equal(h.world.document.body.children.length, 0);
  assertStatusShape(h.session.status(), { themeId: "builtin.native", themeIds: [], lockDigest: null, state: "idle", instances: [], lastFault: null, lastFaults: {} });
});

test("live load: theme-load carries lang and tokens, hidden layer mounts and reveals on first frame", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" } }) });
  const loads = h.client.requests.filter((r) => r.action === "theme-load");
  assert.equal(loads.length, 1, "snapshot subscription triggers exactly one theme-load");
  assert.deepEqual(JSON.parse(JSON.stringify(loads[0].payload)), { themeId: "snowtale", lang: "zh", tokens: { scene: { "env-sun": "#f6b73c" }, color: { "c-bg": { fallback: "#161616" } } } });
  h.client.requests.length = 0;
  loads[0].done({ ok: true, instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110", lockDigest: "digest-0", version: "1.0.0" });
  const mounted = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  const layer = h.world.document.body.children[0];
  assert.ok(layer, "a layer element was appended");
  assert.equal(layer.getAttribute("data-theme-mode"), "live");
  assert.equal(layer.hasAttribute("hidden"), true, "layer stays hidden until the first frame");
  const mountMsg = h.world.posted.find((m) => m.type === "mount");
  assert.equal(h.world.posted.findIndex((m) => m.type === "hello"), 0, "hello 先于 mount 发出（包收到才回 ready）");
  assert.deepEqual(JSON.parse(JSON.stringify(h.world.posted[0])), { __raxTheme: mounted.nonce, dir: "host", instance: mounted.instance, type: "hello" });
  assert.equal(h.world.posted.findIndex((m) => m.type === "mount"), 1);
  assert.equal(mountMsg.dir, "host");
  assert.equal(mountMsg.instance, mounted.instance);
  assert.equal(mountMsg.__raxTheme, mounted.nonce);
  assert.equal(mountMsg.mode, "live");
  /* 图层元素不过桥（结构化克隆不了 DOM 节点）：mount 只带实例 id，元素以 data-zu-theme-instance 标记，包按 id 查回 */
  assert.equal(mountMsg.layer, mounted.instance);
  assert.equal(layer.getAttribute("data-zu-theme-instance"), mounted.instance);
  assert.deepEqual(h.world.postErrors, [], "出站消息必须都能结构化克隆（浏览器语义）");
  assert.equal(mountMsg.generation, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(mountMsg.settings)), {});
  assert.deepEqual(JSON.parse(JSON.stringify(mountMsg.runtime)), { quality: "adaptive" });
  assert.deepEqual(JSON.parse(JSON.stringify(mountMsg.env)), { busy: false, mobile: false, panelOpen: false });
  assert.equal(h.session.status().state, "loading");
  h.world.receive({ __raxTheme: mounted.nonce, dir: "pkg", instance: mounted.instance, type: "firstFrame", t: 12 });
  assert.equal(layer.hasAttribute("hidden"), false, "first frame reveals the layer");
  assert.equal(h.session.status().state, "ready");
  assert.equal(h.session.status().lockDigest, "digest-0");
});

test("repeated snapshots do not reload; settings and runtime changes arrive as a settings message", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }));
  assert.equal(h.client.requests.filter((r) => r.action === "theme-load").length, 1, "same active theme is not reloaded");
  h.client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" },
    settings: { snowtale: { density: 320 } } }));
  const settingsMsg = h.world.posted.filter((m) => m.type === "settings").pop();
  assert.ok(settingsMsg, "changed settings are forwarded");
  assert.deepEqual(JSON.parse(JSON.stringify(settingsMsg.settings)), { density: 320 });
});

test("bridge envelope validation drops foreign frames and unknown types with counters", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  const nonce = "bbbb1110bbbb1110bbbb1110bbbb1110", instance = "aaaa0000aaaa0000aaaa0000aaaa0000";
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "firstFrame", t: 1 }, {});
  h.world.receive({ __raxTheme: "deadbeefdeadbeefdeadbeefdeadbeef", dir: "pkg", instance, type: "firstFrame" });
  h.world.receive({ __raxTheme: nonce, dir: "package", instance, type: "firstFrame" });
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance: "ffff0000ffff0000ffff0000ffff0000", type: "firstFrame" });
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "giveMeWindow" });
  const drops = h.session.drops();
  assert.ok(drops.badEnvelope >= 4, "bad envelope frames are counted, got " + JSON.stringify(drops));
  assert.ok(drops.unknownType >= 1, "unknown types are counted");
  assert.notEqual(h.session.status().state, "ready", "none of the dropped frames advanced the machine");
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "firstFrame", t: 1 });
  assert.equal(h.session.status().state, "ready");
});

test("trial: hidden mount, theme-ready on first frame, promotion on committed snapshot, destroy when not promoted", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.client.emit({ type: "trial", operationId: "op-1", themeId: "snowtale", lockDigest: "d2", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333",
    token: "tok-1", settings: { density: 640 }, runtime: { quality: "balanced" } });
  const trialLayer = h.world.document.body.children[1];
  assert.ok(trialLayer && trialLayer.getAttribute("data-theme-mode") === "trial" && trialLayer.hasAttribute("hidden"));
  const trialMount = h.world.posted.filter((m) => m.type === "mount").pop();
  assert.equal(trialMount.mode, "trial");
  assert.equal(trialMount.instance, "cccc2222cccc2222cccc2222cccc2222");
  assert.deepEqual(JSON.parse(JSON.stringify(trialMount.settings)), { density: 640 });
  h.world.receive({ __raxTheme: "dddd3333dddd3333dddd3333dddd3333", dir: "pkg", instance: "cccc2222cccc2222cccc2222cccc2222", type: "firstFrame", t: 2 });
  const ready = h.client.requests.find((r) => r.action === "theme-ready");
  assert.ok(ready, "first frame of a trial submits theme-ready");
  assert.equal(trialLayer.hasAttribute("hidden"), true, "试用首帧不揭示图层：首帧可能画在开着的设置面板下，提交确认后才转正揭示");
  assert.equal(h.world.posted.filter((m) => m.type === "promote").length, 0, "未转正不发 promote（包仍忽略遮挡）");
  /* 下载期/试用期的 progress 事件不把试用当成已终结：期间来一次快照广播（别的窗口改配置）试用必须还活着。 */
  h.client.emit({ type: "progress", operationId: "op-1", themeId: "snowtale", intent: "apply", seq: 2, stage: "trial", received: 10, total: 10 });
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }));
  assert.equal(h.session.status().instances.filter((r) => r.mode === "trial").length, 1, "快照仲裁不得拆掉进行中的试用实例");
  assert.deepEqual(JSON.parse(JSON.stringify(ready.payload)), { operationId: "op-1", token: "tok-1" });
  /* 终态 done 但快照仍未切到该主题：未转正的试用实例销毁 */
  h.client.emit({ type: "progress", operationId: "op-1", themeId: "snowtale", intent: "apply", seq: 3, stage: "failed", error: "integrity_failed" });
  assert.equal(h.world.document.body.children.length, 1, "failed trial is destroyed");
  /* 成功路径：done 之后快照确认 → 转正揭示，旧实例销毁 */
  h.client.emit({ type: "trial", operationId: "op-2", themeId: "snowtale", lockDigest: "d2", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333",
    token: "tok-2", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "dddd3333dddd3333dddd3333dddd3333", dir: "pkg", instance: "cccc2222cccc2222cccc2222cccc2222", type: "firstFrame", t: 3 });
  h.client.emit({ type: "progress", operationId: "op-2", themeId: "snowtale", intent: "apply", seq: 4, stage: "done" });
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d2" } }));
  const live = h.session.status().instances;
  assert.equal(live.length, 1, "old live instance is destroyed on promotion");
  assert.equal(live[0].mode, "live");
  assert.equal(live[0].id, "cccc2222cccc2222cccc2222cccc2222");
  assert.equal(h.world.document.body.children[0].hasAttribute("hidden"), false, "promoted instance is revealed");
  assert.equal(h.world.document.body.children[0].getAttribute("data-theme-mode"), "live", "图层标记随转正改成 live（真机转正后仍标 trial，诊断会误读）");
  const promoted = h.world.posted.filter((m) => m.type === "promote");
  assert.equal(promoted.length, 1, "转正恰发一次 promote：包从此恢复读遮挡（面板开着即挂起）");
  assert.equal(promoted[0].instance, "cccc2222cccc2222cccc2222cccc2222");
  assert.equal(promoted[0].dir, "host");
  assert.equal(promoted[0].__raxTheme, "dddd3333dddd3333dddd3333dddd3333");
});

test("同摘要重下：试用期间同摘要快照广播不提前转正、theme-ready 照发；操作 done 到达才转正（2026-12-17 隔离宿主 #22）", () => {
  const live = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  const trial = { instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333" };
  const frame = (r) => h.world.receive(Object.assign({ __raxTheme: r.nonce, dir: "pkg", instance: r.instance, type: "firstFrame", t: 1 }));
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  frame(live);
  h.client.emit({ type: "trial", operationId: "op-r", themeId: "snowtale", lockDigest: "d1", instance: trial.instance, nonce: trial.nonce, token: "tok-r", settings: {}, runtime: { quality: "adaptive" } });
  /* 面板在 prepare 回执后紧接着的 theme-list：主进程广播当前文档——摘要与试用锁相同，但提交还没发生 */
  h.client.publish(docV2({ revision: 1, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }));
  let st = h.session.status().instances;
  assert.equal(st.filter((r) => r.mode === "trial").length, 1, "同摘要快照广播不提前转正：试用仍是试用");
  assert.equal(st.filter((r) => r.mode === "live").map((r) => r.id).join(), live.instance, "原实例仍在用");
  assert.equal(h.world.document.body.children[1].getAttribute("data-theme-mode"), "trial");
  frame(trial);
  const ready = h.client.requests.find((r) => r.action === "theme-ready");
  assert.ok(ready, "试用首帧照发 theme-ready（提前转正会让这一步永远发不出，主进程 8 s 后 init_failed）");
  assert.deepEqual(JSON.parse(JSON.stringify(ready.payload)), { operationId: "op-r", token: "tok-r" });
  assert.equal(h.world.document.body.children[1].hasAttribute("hidden"), true, "操作未 done 前不揭示");
  assert.equal(h.world.posted.filter((m) => m.type === "promote").length, 0);
  /* 操作 done＝提交成功（文档没变）：当场转正，旧实例销毁 */
  h.client.emit({ type: "progress", operationId: "op-r", themeId: "snowtale", intent: "redownload", seq: 9, stage: "done" });
  st = h.session.status().instances;
  assert.equal(st.length, 1, "转正后旧实例销毁");
  assert.equal(st[0].mode, "live");
  assert.equal(st[0].id, trial.instance);
  assert.equal(h.world.document.body.children[0].getAttribute("data-theme-mode"), "live");
  assert.equal(h.world.document.body.children[0].hasAttribute("hidden"), false, "转正揭示");
  const promoted = h.world.posted.filter((m) => m.type === "promote");
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].instance, trial.instance);
  /* 失败的同摘要重下：试用销毁，原实例不受影响、卡片不挂假错误 */
  h.client.emit({ type: "trial", operationId: "op-r2", themeId: "snowtale", lockDigest: "d1", instance: "eeee4444eeee4444eeee4444eeee4444", nonce: "ffff5555ffff5555ffff5555ffff5555", token: "tok-r2", settings: {}, runtime: { quality: "adaptive" } });
  h.client.emit({ type: "progress", operationId: "op-r2", themeId: "snowtale", intent: "redownload", seq: 3, stage: "failed", error: "integrity_failed" });
  st = h.session.status().instances;
  assert.equal(st.length, 1);
  assert.equal(st[0].id, trial.instance, "失败的重下不动在用实例");
});

test("更新（摘要变了）：done 事件先于新锁快照到达时试用不被拆掉，快照到了才转正", () => {
  const live = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  const trial = { instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333" };
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: live.nonce, dir: "pkg", instance: live.instance, type: "firstFrame", t: 1 });
  h.client.emit({ type: "trial", operationId: "op-u", themeId: "snowtale", lockDigest: "d2", instance: trial.instance, nonce: trial.nonce, token: "tok-u", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: trial.nonce, dir: "pkg", instance: trial.instance, type: "firstFrame", t: 2 });
  h.client.emit({ type: "progress", operationId: "op-u", themeId: "snowtale", intent: "update", seq: 7, stage: "done" });
  let st = h.session.status().instances;
  assert.equal(st.filter((r) => r.mode === "trial").length, 1, "快照还是旧锁：不转正也不拆");
  assert.equal(st.filter((r) => r.mode === "live").map((r) => r.id).join(), live.instance, "旧版本继续在用");
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d2" } }));
  st = h.session.status().instances;
  assert.equal(st.length, 1);
  assert.equal(st[0].mode, "live");
  assert.equal(st[0].id, trial.instance, "新锁快照到达：转正");
  assert.equal(h.session.status().lockDigest, "d2", "会话权威锁跟随新快照");
});

test("面板开着时试用转正：设置槽转交给新实例，表单不随旧实例销毁而消失（2026-12-17 隔离宿主 #23）", () => {
  const live = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  const trial = { instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333" };
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: live.nonce, dir: "pkg", instance: live.instance, type: "firstFrame", t: 1 });
  const slot = h.world.document.createElement("div");
  h.session.openSettings(slot);
  assert.equal(slot.getAttribute("data-zu-theme-slot"), live.instance);
  h.world.posted.length = 0;
  h.client.emit({ type: "trial", operationId: "op-u", themeId: "snowtale", lockDigest: "d2", instance: trial.instance, nonce: trial.nonce, token: "tok-u", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: trial.nonce, dir: "pkg", instance: trial.instance, type: "firstFrame", t: 2 });
  assert.equal(h.world.posted.filter((m) => m.type === "ui").length, 0, "未转正不给试用实例发设置表单");
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d2" } }));
  const ui = h.world.posted.filter((m) => m.type === "ui");
  assert.equal(ui.length, 1, "转正后给新实例补发 ui");
  assert.equal(ui[0].instance, trial.instance);
  assert.equal(ui[0].slot, trial.instance);
  assert.equal(ui[0].open, true);
  assert.equal(slot.getAttribute("data-zu-theme-slot"), trial.instance, "设置槽改绑到新实例");
  /* 面板关着时转正：不发 ui */
  h.session.openSettings(null);
  h.world.posted.length = 0;
  h.client.emit({ type: "trial", operationId: "op-v", themeId: "snowtale", lockDigest: "d3", instance: "eeee4444eeee4444eeee4444eeee4444", nonce: "ffff5555ffff5555ffff5555ffff5555", token: "tok-v", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "ffff5555ffff5555ffff5555ffff5555", dir: "pkg", instance: "eeee4444eeee4444eeee4444eeee4444", type: "firstFrame", t: 3 });
  h.client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d3" } }));
  assert.equal(h.world.posted.filter((m) => m.type === "ui").length, 0);
});

test("面板开着时实载实例重新载入（回滚后）：首帧到达即给新实例补发 ui，表单不随故障实例消失（2026-12-17 隔离宿主 #31）", () => {
  const instance = "aaaa0000aaaa0000aaaa0000aaaa0000", nonce = "bbbb1110bbbb1110bbbb1110bbbb1110";
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "firstFrame", t: 1 });
  const slot = h.world.document.createElement("div");
  h.session.openSettings(slot);   // 面板开着时场景出了故障
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "fault", code: "runtime_error" });
  assert.equal(h.session.status().state, "failed");
  /* 回滚提交广播快照 → 会话按 live 重新载入上一个版本（不走试用） */
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d0" } }));
  const fresh = mountReplies(h.client, h.world).pop();
  assert.equal(h.session.status().state, "loading");
  h.world.posted.length = 0;
  h.world.receive({ __raxTheme: fresh.nonce, dir: "pkg", instance: fresh.instance, type: "firstFrame", t: 2 });
  assert.equal(h.session.status().state, "ready");
  assert.equal(h.session.status().instances[0].mode, "live");
  const ui = h.world.posted.filter((m) => m.type === "ui");
  assert.equal(ui.length, 1, "面板开着时实载实例首帧到达：补发 ui");
  assert.equal(ui[0].instance, fresh.instance);
  assert.equal(ui[0].open, true);
  assert.equal(slot.getAttribute("data-zu-theme-slot"), fresh.instance, "设置槽改绑到新实例");
  /* 面板关着时实载首帧：不发 ui */
  h.session.closeSettings();
  h.world.posted.length = 0;
  h.world.receive({ __raxTheme: fresh.nonce, dir: "pkg", instance: fresh.instance, type: "fault", code: "runtime_error" });
  h.client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d9" } }));
  const again = mountReplies(h.client, h.world).pop();
  h.world.receive({ __raxTheme: again.nonce, dir: "pkg", instance: again.instance, type: "firstFrame", t: 3 });
  assert.equal(h.session.status().state, "ready");
  assert.equal(h.world.posted.filter((m) => m.type === "ui").length, 0);
});

test("trial under a cover is never revealed before the commit is confirmed", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.client.emit({ type: "trial", operationId: "op-9", themeId: "snowtale", lockDigest: "d2", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333",
    token: "tok-9", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "dddd3333dddd3333dddd3333dddd3333", dir: "pkg", instance: "cccc2222cccc2222cccc2222cccc2222", type: "firstFrame", t: 5 });
  const layer = h.world.document.body.children[1];
  assert.ok(layer && layer.getAttribute("data-theme-mode") === "trial");
  assert.equal(layer.hasAttribute("hidden"), true, "trial layer stays hidden after its first frame");
  assert.equal(h.session.status().instances.find((r) => r.mode === "trial").state, "ready");
});

test("fault destroys the instance, records lastFault and falls back to the default look", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "fault", code: "gpu_context", detail: "lost" });
  assert.equal(h.client.requests.some((r) => r.action === "theme-fault"), false, "theme-fault 动作已删除：fault 只留在渲染端诊断里面板读取");
  assert.equal(h.world.document.body.children.length, 0, "layer removed; default appearance shows");
  assert.equal(h.session.status().state, "failed");
  assert.deepEqual(h.session.status().lastFault, { themeId: "snowtale", code: "gpu_context" });
});

test("销毁会话先给图层打释放标记再摘除：包的重挂逻辑不得把已销毁实例的图层放回文档（#33）", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  const layer = h.world.document.body.children[0];
  assert.ok(layer && layer.getAttribute("data-zu-theme-layer") === "1");
  let releasedAtRemove = null;   // 摘除那一刻标记在不在：包在「摘除之后、dispose 到达之前」读到的是这个状态
  const remove = layer.remove;
  layer.remove = function () { releasedAtRemove = layer.hasAttribute("data-zu-theme-released"); return remove.call(layer); };
  /* 切回原生：dispose 已投递（异步到包），图层随即摘除——标记必须在摘除前打上 */
  h.client.publish(docV2({ revision: 2, activeThemeId: "builtin.native" }));
  assert.equal(h.world.document.body.children.length, 0, "图层已摘除");
  assert.equal(releasedAtRemove, true, "摘除那一刻标记已在（先标记后摘除）");
  assert.equal(layer.hasAttribute("data-zu-theme-released"), true, "摘除前打了释放标记");
  assert.equal(h.world.posted.filter((m) => m.type === "dispose").length, 1, "包收到 dispose");
  /* 未转正的试用实例被终态进度收掉：同样打标记 */
  const t = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(t.client, t.world);
  t.client.emit({ type: "trial", operationId: "op-33", themeId: "snowtale", lockDigest: "d2", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333",
    token: "tok-33", settings: {}, runtime: { quality: "adaptive" } });
  const trialLayer = t.world.document.body.children[1];
  assert.ok(trialLayer && trialLayer.getAttribute("data-theme-mode") === "trial");
  t.client.emit({ type: "progress", operationId: "op-33", stage: "cancelled" });
  assert.equal(t.world.document.body.children.indexOf(trialLayer), -1, "试用图层已摘除");
  assert.equal(trialLayer.hasAttribute("data-zu-theme-released"), true);
});

test("stats admission: only the active live instance counts, invalid deltas are dropped", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: { landedFlakes: 5 } });
  assert.deepEqual(JSON.parse(JSON.stringify(h.stats.recorded)), [["landedFlakes", 5]]);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: { landedFlakes: 3, snowmenBuilt: 17 } });
  assert.deepEqual(JSON.parse(JSON.stringify(h.stats.recorded)), [["landedFlakes", 5], ["landedFlakes", 3], ["snowmenBuilt", 17]]);
  const before = JSON.stringify(h.stats.recorded);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: {} });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: { "9bad": 1 } });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: { landedFlakes: -1 } });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: "sneaky" });
  /* 试用实例的统计不收 */
  h.client.emit({ type: "trial", operationId: "op-x", themeId: "snowtale", lockDigest: "d2", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333", token: "t" });
  h.world.receive({ __raxTheme: "dddd3333dddd3333dddd3333dddd3333", dir: "pkg", instance: "cccc2222cccc2222cccc2222cccc2222", type: "stats", delta: { landedFlakes: 99 } });
  assert.equal(JSON.stringify(h.stats.recorded), before, "invalid or non-active stats never reach the queue");
  assert.ok(h.session.drops().badPayload >= 4);
});

test("workChanged debounce sends env updates and suspend/resume follow the foreground slot", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  const envBefore = h.world.posted.filter((m) => m.type === "env").length;
  h.session.workChanged(true); h.session.workChanged(false); h.session.workChanged(true);
  assert.equal(h.world.posted.filter((m) => m.type === "env").length, envBefore, "debounce holds the message back");
  h.world.flushTimers();
  const envs = h.world.posted.filter((m) => m.type === "env");
  assert.equal(envs.length, envBefore + 1, "coalesced into one env message");
  assert.equal(envs[envs.length - 1].busy, true, "only the latest busy value is sent");
  h.session.workChanged(false);
  h.world.flushTimers();
  assert.equal(h.world.posted.filter((m) => m.type === "env").pop().busy, false);
  /* 槽位被收回 → suspend；重新拿到 → resume */
  const revoke = h.envStub.revokes[h.envStub.revokes.length - 1];
  revoke("revoke");
  assert.equal(h.world.posted.filter((m) => m.type === "suspend").length, 1);
  h.world.flushTimers();
  assert.equal(h.world.posted.filter((m) => m.type === "resume").length, 1, "slot regained after the revoke sends resume");
});

test("zuThemeControlBusy（没有实时统计时的在途判定，勘误 #34）: prewarming／running 或 activeWorks 非空算忙；草稿与三种已结束算闲；拿不到 control 或不认识的阶段按忙", () => {
  /* 宿主 sessionPhaseSchema 没有 "idle"——旧判定拿 "idle" 比较，已结束的会话在没有可看的统计时恒忙（雪景粒子 ÷3）。
   * 这里直接钉真值表；经 updateLive 的端到端路径见 overlay-bridge.test.cjs「theme busy follows the host control phase」。 */
  const ctx = makeSandbox();
  const busy = (phase, activeWorks) => ctx.zuThemeControlBusy({ phase, activeWorks });
  assert.equal(ctx.zuThemeControlBusy(null), true, "拿不到 control：不知道，按忙");
  assert.equal(ctx.zuThemeControlBusy(undefined), true);
  assert.equal(ctx.zuThemeControlBusy("running"), true, "不是对象：按忙");
  assert.equal(busy("prewarming", []), true, "预热中是在途");
  assert.equal(busy("running", []), true, "生成中是在途");
  for (const phase of ["draft", "completedSuccess", "completedInterrupted", "error"]) {
    assert.equal(busy(phase, []), false, phase + " 没有在途的工作：闲");
    assert.equal(busy(phase, [{ kind: "compact", startedAt: 1 }]), true, phase + " 但 activeWorks 非空：仍在途");
    assert.equal(busy(phase, undefined), false, phase + " 的 activeWorks 缺席视同为空");
  }
  assert.equal(busy("queued", []), true, "不认识的阶段按忙（宁可少画）");
  /* 后台 bash／workflow（backgroundWorks）不计入：它们不改时间线，不占场景的重读预算；后台子代理由实时统计分支判忙。 */
  assert.equal(ctx.zuThemeControlBusy({ phase: "completedSuccess", activeWorks: [], backgroundWorks: [{ id: "b1", status: "running" }] }), false);
});

test("foreground slot: the lease is returned when the page goes native and borrowed again on the next activation", () => {
  /* 2026-12-17 P5 复审：ensureSlot 里的局部 var lease 遮蔽了会话级 lease——租约只借不还，
   * 切回原生后前景槽位仍被死令牌占着，宠物前景场景再也不归还；每次 reveal 还多挂一条 revoke 闭包。 */
  const lock = { themeId: "snowtale", version: "1.0.0", digest: "d1" };
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock }) });
  const frame = (m) => h.world.receive({ __raxTheme: m.nonce, dir: "pkg", instance: m.instance, type: "firstFrame", t: 1 });
  frame(mountReplies(h.client, h.world)[0]);
  assert.equal(h.envStub.revokes.length, 1, "首帧借一次槽位");
  assert.deepEqual(h.envStub.released, [], "主题运行期间持有");
  h.client.publish(docV2({ revision: 2, activeThemeId: "builtin.native", lock: null }));
  assert.deepEqual(h.envStub.released, [{ owner: "theme" }], "切回原生归还租约");
  h.client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock }));
  const mounts = mountReplies(h.client, h.world);
  frame(mounts[mounts.length - 1]);
  assert.equal(h.envStub.revokes.length, 2, "每次激活只登记一条 revoke：闭包链不增长");
  h.session.dispose();
  assert.equal(h.envStub.released.length, 2, "dispose 归还租约");
});

test("a refused slot lease is not mistaken for a held one: the retry borrows a live token", () => {
  let busy = true;
  const tokens = [];
  const acquire = (owner, generation, revoke) => busy ? { ok: false, code: "lease_busy" } : (tokens.push(revoke), { ok: true, token: { owner, n: tokens.length } });
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }), acquire });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  assert.deepEqual(h.envStub.released, [], "没借到就没有可归还的");
  busy = false;
  h.world.flushTimers();   /* 250ms 重试 */
  assert.equal(tokens.length, 1, "重试拿到令牌");
  tokens[0]("pet");
  assert.equal(h.world.posted.filter((m) => m.type === "suspend").length, 1, "重试借到的令牌是活的：宠物要槽位时挂起场景");
  h.world.flushTimers();   /* 宠物用完 → 守卫放行后再借一枚 */
  assert.equal(tokens.length, 2, "挂起后重新借到");
  assert.equal(h.world.posted.filter((m) => m.type === "resume").length, 1, "重新借到后恢复场景");
  h.client.publish(docV2({ revision: 2, activeThemeId: "builtin.native", lock: null }));
  assert.deepEqual(h.envStub.released, [{ owner: "theme", n: 2 }], "切回原生归还的是手上那枚（守卫收回的那枚不再重复归还）");
});

test("production wiring (no statistics option): live stats reach the session's own queue; ui and statsClear go through it", () => {
  /* 2026-12-17 P5 复审：onStats／sendUi／onStatsClear 读的是 opts.statistics，而 zuThemeBoot 不传——
   * 包上报的统计被静默丢弃，设置界面统计卡恒空。 */
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }), noStats: true,
    crypto: { getRandomValues(a) { for (let i = 0; i < a.length; i++) a[i] = i + 1; return a; } } });
  assert.equal(typeof h.session.statistics.record, "function", "会话自建统计队列");
  mountReplies(h.client, h.world);
  const stat = (delta) => ({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.world.receive(stat({ landedFlakes: 1 })); h.world.receive(stat({ landedFlakes: 1 })); h.world.receive(stat({ landedFlakes: 1 }));
  assert.equal(h.client.statAdds.length, 0, "高频 +1 指标只入队，不逐片落盘");
  assert.equal(h.session.statistics.unsaved(), true);
  h.world.receive(stat({ snowmenBuilt: 1 }));
  assert.deepEqual(h.client.statAdds.map((b) => JSON.parse(JSON.stringify(b.delta))), [{ landedFlakes: 3, snowmenBuilt: 1 }], "罕见事件把同批增量一并落盘");
  assert.equal(h.session.drops().badPayload, 0, "合法统计帧不被当作坏载荷");
  h.session.openSettings(h.world.document.createElement("div"));
  assert.ok(h.client.requests.some((r) => r.action === "theme-stats-get"), "ui 打开经自建队列查询统计");
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "statsClear" });
  assert.ok(h.client.requests.some((r) => r.action === "theme-stats-clear"), "statsClear 经自建队列清空");
});

test("panel open forwards the settings slot as a ui message and closes it on panel close", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  const slot = h.world.document.createElement("div");
  h.session.openSettings(slot);
  const ui = h.world.posted.filter((m) => m.type === "ui").pop();
  assert.ok(ui, "ui message forwards the slot reference");
  const live = h.session.status().instances[0];
  assert.equal(ui.slot, live.id, "设置槽元素同样不过桥：只带实例 id");
  assert.equal(slot.getAttribute("data-zu-theme-slot"), live.id);
  assert.deepEqual(h.world.postErrors, []);
  assert.equal(ui.open, true);
  h.session.openSettings(null);
  assert.equal(h.world.posted.filter((m) => m.type === "ui").pop().open, false);
});

test("ui 立刻发出（带缓存统计），查询到的统计随后以 statsView 补发——表单不等主进程往返（#25）", () => {
  /* 真队列的 query 要往返主进程（取件节拍聚焦 1 s／失焦 5 s）：此前 ui 等它，开面板后设置槽要空 1–5 s */
  let answer = null;
  const statsStub = { record() {}, queries: [],
    query(clear, done) { statsStub.queries.push(clear); if (clear) { done({ ok: true, today: {}, total: {} }); return; } answer = done; } };
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }), stats: statsStub });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.session.openSettings(h.world.document.createElement("div"));
  const posted = (type) => h.world.posted.filter((m) => m.type === type);
  assert.deepEqual(statsStub.queries, [false], "ui 打开即查询统计（不清空）");
  assert.equal(posted("ui").length, 1, "查询还没回执，ui 已经发出");
  assert.deepEqual(JSON.parse(JSON.stringify(posted("ui")[0].stats)), { today: {}, total: {} }, "没有缓存时带空账");
  assert.equal(posted("statsView").length, 0);
  answer({ ok: true, day: "2026-12-17", today: { petals: 3 }, total: { petals: 30 }, generation: 2 });
  assert.equal(posted("statsView").length, 1, "统计晚到只补发 statsView");
  assert.deepEqual(JSON.parse(JSON.stringify(posted("statsView")[0])), { __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "host", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "statsView", stats: { today: { petals: 3 }, total: { petals: 30 } } });
  assert.equal(posted("ui").length, 1, "不重发 ui（重建表单会冲掉在拖的草稿）");
  /* 再开面板：ui 带缓存统计立刻可见；面板关了以后迟到的回执不再补发 */
  h.session.openSettings(null);
  h.session.openSettings(h.world.document.createElement("div"));
  assert.deepEqual(JSON.parse(JSON.stringify(posted("ui").pop().stats)), { today: { petals: 3 }, total: { petals: 30 } }, "再次打开带缓存统计");
  h.session.openSettings(null);
  answer({ ok: false });
  answer({ ok: true, today: { petals: 9 }, total: { petals: 90 } });
  assert.equal(posted("statsView").length, 1, "面板已关／查询失败都不补发");
  assert.deepEqual(statsStub.queries, [false, false], "每次开面板都重新查询");
});

test("edit carries runtime.quality and applySettingsEdit persists it with the settings", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 100 } } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "edit", settings: { density: 640 }, runtime: { quality: "eco" }, valid: true });
  h.session.applySettingsEdit();
  const apply = h.client.requests.find((r) => r.action === "theme-apply");
  assert.ok(apply);
  const candidate = JSON.parse(JSON.stringify(apply.payload.candidate));
  assert.deepEqual(candidate.runtime, { quality: "eco" }, "runtime.quality 随草稿持久化");
  assert.deepEqual(candidate.settings.snowtale, { density: 640 });
});

test("statsClear from the package clears via theme-stats-clear then refills ui stats", () => {
  /* 统计桩镜像真队列的 query 契约：clear 经 client 落成 theme-stats-clear 请求 */
  const statsStub = { client: null, cleared: false, record() {},
    query(clear, done) {
      if (clear) {
        this.client.requests.push({ action: "theme-stats-clear", payload: { protocol: 1, confirmed: true }, done: function () { } });
        this.cleared = true;
        done({ ok: true });
        return;
      }
      done({ ok: true, today: this.cleared ? {} : { petals: 7 }, total: this.cleared ? {} : { petals: 7 } });
    } };
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }), stats: statsStub });
  statsStub.client = h.client;
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  const slot = h.world.document.createElement("div");
  h.session.openSettings(slot);
  assert.equal(h.world.posted.filter((m) => m.type === "statsView").pop().stats.today.petals, 7, "打开时已缓存一份统计");
  const postedBefore = h.world.posted.length;
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "statsClear" });
  assert.ok(h.client.requests.some((r) => r.action === "theme-stats-clear"), "statsClear 落为 theme-stats-clear");
  const ui = h.world.posted.filter((m) => m.type === "ui").pop();
  assert.equal(h.world.posted.slice(postedBefore).map((m) => m.type).join(","), "ui,statsView", "清空后回发一次 ui（空账），再由 statsView 回填清空后的统计");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.stats)), { today: {}, total: {} }, "清空后不带旧缓存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.world.posted.filter((m) => m.type === "statsView").pop().stats)), { today: {}, total: {} });
});

test("edit messages land as a pending draft and applySettingsEdit submits theme-apply", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 100 } } }) });
  mountReplies(h.client, h.world);
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "firstFrame", t: 1 });
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "edit", settings: { density: 640 }, valid: true });
  h.session.applySettingsEdit();
  const apply = h.client.requests.find((r) => r.action === "theme-apply");
  assert.ok(apply, "panel close applies the edited settings");
  assert.equal(apply.payload.protocol, 1);
  assert.equal(apply.payload.expectedRevision, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(apply.payload.candidate.settings.snowtale)), { density: 640 });
  assert.deepEqual(apply.payload.candidate.activeThemeIds, ["snowtale"]);
});

test("applySettingsEdit reports through done; a failed save keeps the draft for the next close", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 100 } } }) });
  mountReplies(h.client, h.world);
  const receipts = [];
  assert.equal(h.session.applySettingsEdit((r) => receipts.push(r && r.error)), false, "没有草稿时不发请求");
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "edit", settings: { density: 640 }, valid: true });
  assert.equal(h.session.applySettingsEdit((r) => receipts.push(r && r.error)), true, "有草稿才提交");
  assert.equal(h.session.applySettingsEdit((r) => receipts.push("again")), false, "草稿已随请求取走，重复关闭不重复提交");
  const applies = () => h.client.requests.filter((r) => r.action === "theme-apply");
  assert.equal(applies().length, 1);
  applies()[0].done({ ok: false, error: "io_error" });
  assert.deepEqual(receipts, ["io_error"], "失败经 done 回给中心亮错误行（静默丢草稿是数据丢失）");
  assert.equal(h.session.applySettingsEdit(), true, "失败保留草稿：下次关闭再提交");
  assert.equal(applies().length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(applies()[1].payload.candidate.settings.snowtale)), { density: 640 });
  applies()[1].done({ ok: true });
  assert.equal(h.session.applySettingsEdit(), false, "成功后不再有待提交草稿");
});

/* 失败回执复活草稿的前提（2027-01-01 复审）：草稿被提交吃掉之后，「应用」的回执还在途时用户可能已经还原／关面板／换主题，
 * 或者已经改出了新草稿、又点了一次「应用」。回执失败时无条件把旧草稿放回会话，此后点 ✕ 就会把它落盘（与「未保存的改动
 * 已丢弃」相反），换主题后甚至会写进别的主题的弹框。上下文没变时照旧放回，供「应用」重试。 */
const DRAFT_INST = "aaaa0000aaaa0000aaaa0000aaaa0000", DRAFT_NONCE = "bbbb1110bbbb1110bbbb1110bbbb1110";
function draftSetup() {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 100 } } }) });
  mountReplies(h.client, h.world);
  h.session.openSettings(h.world.document.createElement("div"), "snowtale");
  h.edit = (density) => h.world.receive({ __raxTheme: DRAFT_NONCE, dir: "pkg", instance: DRAFT_INST, type: "edit", settings: { density }, valid: true });
  h.applies = () => h.client.requests.filter((r) => r.action === "theme-apply");
  h.sent = (i) => JSON.parse(JSON.stringify(h.applies()[i].payload.candidate.settings.snowtale));
  h.edit(640);
  return h;
}

test("applySettingsEdit 失败回执：草稿已被「还原」作废 → 不复活（再点 ✕ 不落盘）；回执照常经 done 报出", () => {
  const h = draftSetup();
  let got = null;
  assert.equal(h.session.applySettingsEdit((r) => { got = r; }), true, "有草稿：提交");
  h.raw.discardEdit("snowtale");
  h.applies()[0].done({ ok: false, error: "revision_conflict" });
  assert.equal(got && got.ok, false, "失败回执照常报出（中心亮错误行）");
  assert.equal(got && got.error, "revision_conflict");
  assert.equal(h.session.applySettingsEdit(), false, "已还原的草稿不被失败回执复活：再点 ✕ 不落盘");
});

test("applySettingsEdit 失败回执：面板已关 → 不复活", () => {
  const h = draftSetup();
  h.session.applySettingsEdit();
  h.session.closeSettings();
  h.applies()[0].done({ ok: false, error: "io_error" });
  assert.equal(h.session.applySettingsEdit(), false, "面板已关：失败回执不留下待提交草稿");
});

test("applySettingsEdit 失败回执：已换主题 → 旧主题草稿不复活（否则在新主题弹框点 ✕ 会写进旧草稿）", () => {
  const h = draftSetup();
  h.session.applySettingsEdit();
  h.session.openSettings(h.world.document.createElement("div"), "frostrink");
  h.applies()[0].done({ ok: false, error: "io_error" });
  assert.equal(h.session.applySettingsEdit(), false, "换主题：旧主题草稿不复活");
});

test("applySettingsEdit 失败回执：在途期间来了更新的草稿 → 不盖掉新草稿，重试提交的是新值", () => {
  const h = draftSetup();
  h.session.applySettingsEdit();
  h.edit(700);
  h.applies()[0].done({ ok: false, error: "io_error" });
  assert.equal(h.session.applySettingsEdit(), true, "更新的草稿仍在");
  assert.deepEqual(h.sent(1), { density: 700 }, "重试提交的是新草稿，不是被失败回执盖回的旧值");
});

test("applySettingsEdit 失败回执：更晚的提交在途 → 早一笔失败不复活（晚一笔成功后不留旧草稿）", () => {
  const h = draftSetup();
  h.session.applySettingsEdit();
  h.edit(700);
  h.session.applySettingsEdit();
  h.applies()[0].done({ ok: false, error: "io_error" });
  assert.equal(h.session.applySettingsEdit(), false, "早一笔失败：草稿不复活（晚一笔仍在途）");
  h.applies()[1].done({ ok: true });
  assert.equal(h.session.applySettingsEdit(), false, "晚一笔成功后没有待提交草稿");
});

test("applySettingsEdit 失败回执：上下文未变（同主题重开不算作废、无新草稿）→ 照旧放回草稿供「应用」重试", () => {
  const h = draftSetup();
  h.session.openSettings(h.world.document.createElement("div"), "snowtale");
  h.session.applySettingsEdit();
  h.applies()[0].done({ ok: false, error: "io_error" });
  assert.equal(h.session.applySettingsEdit(), true, "上下文未变：失败保留草稿供重试");
  assert.deepEqual(h.sent(1), { density: 640 });
});

test("applySettingsEdit 失败回执：提交在途时同主题试用转正（草稿随转正作废）→ 不复活", () => {
  const h = draftSetup();
  h.session.applySettingsEdit();
  /* 试用实例首帧 → theme-ready；done 后快照切到新锁 → 转正（promote 清同主题草稿，草稿已被提交吃掉时同样算作废） */
  h.client.emit({ type: "trial", operationId: "op-p", themeId: "snowtale", lockDigest: "d2", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333",
    token: "tok-p", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "dddd3333dddd3333dddd3333dddd3333dddd3333", dir: "pkg", instance: "cccc2222cccc2222cccc2222cccc2222", type: "firstFrame", t: 2 });
  h.client.emit({ type: "progress", operationId: "op-p", themeId: "snowtale", intent: "apply", seq: 4, stage: "done" });
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d2" }, settings: { snowtale: { density: 100 } } }));
  assert.equal(h.world.posted.filter((m) => m.type === "promote").length, 1, "前提：试用已转正");
  h.applies()[0].done({ ok: false, error: "io_error" });
  assert.equal(h.session.applySettingsEdit(), false, "转正作废的草稿不被失败回执复活");
});

test("applySettingsEdit：主题锁不在时丢弃草稿同样算作废——在途那一笔失败后不把更早的草稿放回", () => {
  const h = draftSetup();
  h.session.applySettingsEdit();
  h.edit(700);
  h.client.publish(docV2({ revision: 2 }));   /* 锁没了（回到原生）：700 的草稿被丢弃 */
  assert.equal(h.session.applySettingsEdit(), false, "锁不在：草稿丢弃、不发请求");
  h.applies()[0].done({ ok: false, error: "io_error" });
  h.client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 100 } } }));
  assert.equal(h.session.applySettingsEdit(), false, "锁回来后也不落盘更早的 640");
  assert.equal(h.applies().length, 1, "没有发出第二笔提交");
});

test("a scene fault is reported once and cleared when the next instance starts (rollback / native reload)", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  const instance = "aaaa0000aaaa0000aaaa0000aaaa0000", nonce = "bbbb1110bbbb1110bbbb1110bbbb1110";
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "fault", code: "runtime_error" });
  assert.deepEqual(h.session.status().lastFault, { themeId: "snowtale", code: "runtime_error" });
  assert.equal(h.session.status().state, "failed", "有故障且无实例＝failed");
  assert.equal(h.world.document.body.children.length, 0, "故障实例的图层拆掉");
  /* 回滚提交广播快照 → 会话重新 theme-load → 新实例起跑 → 旧故障不再挂账 */
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.1", digest: "d0" } }));
  const loads = h.client.requests.filter((r) => r.action === "theme-load" && r.done);
  assert.ok(loads.length >= 1, "故障后收到快照会重新载入");
  mountReplies(h.client, h.world);
  assert.equal(h.session.status().lastFault, null, "新实例起跑即清旧故障（此前永不清除：回滚后卡片一直显示「场景运行出错」）");
  assert.equal(h.session.status().state, "loading");
});

test("hot reload (generation change): dispose unbinds the message listener and late frames are inert", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } }) });
  mountReplies(h.client, h.world);
  const handler = h.world.messageHandler;
  assert.equal(typeof handler, "function");
  const postedBeforeDispose = h.world.posted.length;
  h.session.dispose();
  assert.equal(h.world.messageHandler, null, "message listener unbound");
  assert.equal(h.world.document.body.children.length, 0, "layers removed");
  /* 迟到帧不再进状态机（T08：无重复广播、无复活） */
  h.world.messageHandler = handler;
  h.world.receive({ __raxTheme: "bbbb1110bbbb1110bbbb1110bbbb1110", dir: "pkg", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", type: "stats", delta: { landedFlakes: 7 } });
  assert.deepEqual(JSON.parse(JSON.stringify(h.stats.recorded)), [], "disposed session never records stats");
  /* P1 修正后 dispose 补发一帧收尾 dispose（唯一实例恰一条），此后旧代零应答（post 守卫未放宽） */
  const outbound = h.world.posted.slice(postedBeforeDispose);
  assert.deepEqual(outbound.map((m) => m.type), ["dispose"], "dispose 补发恰好一帧收尾 dispose");
  assert.equal(outbound[0].reason, "dispose");
  assert.equal(h.world.posted.length, postedBeforeDispose + 1, "disposed session never answers on the bridge");
});

test("hot reload P1（真机 s11）：dispose 先向 live×2＋trial×1 各发恰好一条 dispose 帧（信封＋reason 正确、先于 message 监听拆除），再置 dead 零出站、清理面不回归", () => {
  /* 真机复现（隔离 ZCode 三次热换）：dispose() 先置 dead、末尾 destroy(r,"dispose",false) 既被
   * post 的 dead 守卫拦死又显式跳过通知——上一代实例在包世界永不销毁、逐次累积（FrostRink/Obsidian 幽灵）。 */
  const doc3 = docV2({
    schemaVersion: 3, revision: 1,
    activeThemeIds: ["snowtale", "frostrink"],
    locks: {
      snowtale: { themeId: "snowtale", version: "1.0.0", digest: "d1" },
      frostrink: { themeId: "frostrink", version: "1.0.0", digest: "d2" },
    },
  });
  const h = sessionHarness({ doc: doc3 });
  const mounted = mountReplies(h.client, h.world);
  assert.equal(mounted.length, 2, "两把锁各挂一个 live 实例");
  for (const m of mounted) h.world.receive({ __raxTheme: m.nonce, dir: "pkg", instance: m.instance, type: "firstFrame", t: 1 });
  h.client.emit({ type: "trial", operationId: "op-hx", themeId: "snowtale", lockDigest: "d9", instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333", token: "tok-x", settings: {}, runtime: { quality: "adaptive" } });
  assert.equal(h.session.status().instances.length, 3, "live×2＋trial×1 就位");

  /* 顺序桩：出站帧与 message 监听拆除都记进同一条时间线 */
  const order = [];
  const realPost = h.world.window.postMessage, realRemove = h.world.window.removeEventListener;
  h.world.window.postMessage = (msg) => { order.push("post:" + msg.type + ":" + msg.instance); realPost.call(h.world.window, msg); };
  h.world.window.removeEventListener = (name) => { if (name === "message") order.push("remove:message"); realRemove.call(h.world.window, name); };

  const postedBefore = h.world.posted.length;
  const handler = h.world.messageHandler;
  h.session.dispose();

  /* 每个实例恰好一条 dispose 帧：信封（nonce/instance）与 destroy 的 reason 口径一致 */
  const outbound = h.world.posted.slice(postedBefore);
  const byInstance = {};
  for (const m of outbound) { if (m.type === "dispose") byInstance[m.instance] = (byInstance[m.instance] || 0) + 1; }
  assert.deepEqual(byInstance, {
    [mounted[0].instance]: 1, [mounted[1].instance]: 1, cccc2222cccc2222cccc2222cccc2222: 1,
  }, "三个实例各收到恰好一条 dispose");
  for (const m of outbound.filter((m) => m.type === "dispose")) {
    assert.equal(m.dir, "host");
    assert.ok(mounted.some((x) => x.instance === m.instance && x.nonce === m.__raxTheme) || (m.instance === "cccc2222cccc2222cccc2222cccc2222" && m.__raxTheme === "dddd3333dddd3333dddd3333dddd3333"), "dispose 信封带正确 nonce");
    assert.equal(m.reason, "dispose", "沿用 destroy 的 reason 口径");
  }
  /* 帧全部发出后才拆 message 监听 */
  const firstRemove = order.indexOf("remove:message");
  assert.ok(firstRemove >= 0, "message 监听确实被拆除");
  assert.equal(order.slice(0, firstRemove).filter((t) => t.indexOf(":dispose:") > 0).length, 3, "三条 dispose 帧都先于监听拆除");

  /* 清理面与 T08 既有断言一致：监听、订阅、图层、槽位 */
  assert.equal(h.world.messageHandler, null, "message listener unbound");
  assert.equal(h.world.listeners.size, 0, "window 监听全部拆除");
  assert.equal(h.world.document.body.children.length, 0, "layers removed");
  assert.equal(h.client.subs.length, 0, "快照订阅拆除");
  assert.equal(h.client.evtSubs.length, 0, "事件订阅拆除");
  assert.deepEqual(JSON.parse(JSON.stringify(h.envStub.released)), [{ owner: "theme" }], "槽位恰好释放一次");
  /* trial 收尾走既有 done 集合语义（destroy 内 done.delete(operationId)），无新消息类型 */
  assert.deepEqual(h.world.posted.filter((m) => m.instance === "cccc2222cccc2222cccc2222cccc2222").map((m) => m.type), ["hello", "mount", "dispose"], "trial 实例生命周期完整收尾");

  /* dead 之后旧代零出站（post 守卫未放宽）：迟到帧不再应答 */
  h.world.messageHandler = handler;
  h.world.receive({ __raxTheme: "dddd3333dddd3333dddd3333dddd3333", dir: "pkg", instance: "cccc2222cccc2222cccc2222cccc2222", type: "stats", delta: { landedFlakes: 1 } });
  assert.equal(h.world.posted.length, postedBefore + 3, "dispose 之后不再发任何帧");
  assert.deepEqual(h.world.postErrors, [], "出站帧全部可结构化克隆");
});

test("boot gates on plugin-update protocol 2 and wires client plus session", () => {
  const ctx = vm.createContext({ setTimeout, clearTimeout, window: dom.sessionWorld().window,
    document: dom.sessionWorld().document, instances: [], MY_GEN: 3,
    state: { lang: "en", pluginUpdate: { themeEngine: { protocol: 2, hostApi: 1, channel: true } } },
    stale: () => false, mobileMode: false,
    pluginRequest: (action, payload, done) => { ctx.requests.push({ action, payload, done }); return "req"; },
    requests: [] });
  for (const name of ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
  }
  ctx.window.__zusagePluginState = null;
  ctx.zuThemeBoot();
  assert.ok(ctx.zuThemeClient, "protocol 2 boots the client");
  assert.ok(ctx.zuThemeSession, "boot starts the session");
  assert.equal(ctx.zuThemeClient.lang(), "en");
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.zuThemeClient.tokens())).scene, {}, "tokens payload stays a plain data copy");
  const get = ctx.requests.find((r) => r.action === "theme-get");
  assert.ok(get, "boot issues theme-get");
  assert.equal(get.payload.protocol, 1);
  ctx.zuThemeStop();
  assert.equal(ctx.zuThemeClient, null);
  assert.equal(ctx.zuThemeSession, null);
  assert.equal(ctx.window.__zusageThemeEvent, undefined, "event entry removed on stop");
  assert.equal(ctx.window.__zusageThemeSnapshot, undefined, "snapshot entry removed on stop");
  /* 旧协议（1）不启动——更新后完全重启前的窗口保持无主题足迹 */
  const ctxOld = vm.createContext({ setTimeout, clearTimeout, window: dom.sessionWorld().window, document: dom.sessionWorld().document,
    instances: [], MY_GEN: 3, state: { lang: "zh", pluginUpdate: { themeEngine: { protocol: 1 } } },
    stale: () => false, mobileMode: false, pluginRequest: () => "req" });
  for (const name of ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctxOld, { filename: name });
  }
  ctxOld.zuThemeBoot();
  assert.equal(ctxOld.zuThemeClient, null, "protocol 1 never boots");
});

/* ---------- Theme Engine 3.1 R10：theme-load 在途去重（审计 07 实跑复现的双 live 实例） ---------- */
test("Theme Engine 3.1：theme-load 在途时再来快照——同一把锁不重复请求；回执晚到（快照已换锁）不挂第二个 live，晚到实例收到 dispose", () => {
  const lockA = { themeId: "snowtale", version: "1.0.0", digest: "d1" }, lockB = { themeId: "snowtale", version: "1.1.0", digest: "d2" };
  const h = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock: lockA }) });
  const pending = () => h.client.requests.filter((r) => r.action === "theme-load");
  assert.equal(pending().length, 1, "首份快照发一条 theme-load");
  /* 在途期间再来一份同锁的新 revision 快照（设置迁移写回、改设置）：不重复发 */
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: lockA }));
  assert.equal(pending().length, 1, "同一把锁在途：不重复请求");
  /* 快照换到另一把锁：为新锁再发一条；旧那条的回执晚到时不得挂第二个 live */
  h.client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: lockB }));
  const all = pending();
  assert.equal(all.length, 2, "换锁后的载入请求照发");
  all[0].done({ ok: true, instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110", lockDigest: "d1", version: "1.0.0" });
  const stale = h.world.posted.filter((m) => m.instance === "aaaa0000aaaa0000aaaa0000aaaa0000");
  assert.deepEqual(JSON.parse(JSON.stringify(stale.map((m) => m.type))), ["dispose"], "晚到的旧锁实例只收到 dispose，不挂载");
  assert.equal(h.world.document.body.children.length, 0, "没有它的图层");
  assert.equal(h.session.status().instances.length, 0);
  /* 新锁的回执到达：正常起跑，且是唯一的实载实例 */
  all[1].done({ ok: true, instance: "cccc2222cccc2222cccc2222cccc2222", nonce: "dddd3333dddd3333dddd3333dddd3333", lockDigest: "d2", version: "1.1.0" });
  assert.equal(h.session.status().lockDigest, "d2");
  assert.equal(h.session.status().instances.length, 1, "只有一个 live");
  assert.equal(h.world.document.body.children.length, 1, "只有一个图层");
});

test("Theme Engine 3.1：回滚的 theme-load 回执晚于试用转正——同主题已有实载实例时，晚到实例收到 dispose 而不是并存", () => {
  const lockA = { themeId: "snowtale", version: "1.0.0", digest: "d1" }, lockB = { themeId: "snowtale", version: "1.1.0", digest: "d2" };
  const h = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock: lockA }) });
  const load = h.client.requests.find((r) => r.action === "theme-load");   // A 的实载在途
  /* 试用 B 并由 done 事件转正（同摘要重下以外的路径：快照切到 B） */
  h.client.emit({ type: "trial", operationId: "op-t", themeId: "snowtale", lockDigest: "d2", instance: "eeee4444eeee4444eeee4444eeee4444", nonce: "ffff5555ffff5555ffff5555ffff5555", token: "tok-t", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "ffff5555ffff5555ffff5555ffff5555", dir: "pkg", instance: "eeee4444eeee4444eeee4444eeee4444", type: "firstFrame", t: 5 });
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: lockB }));
  assert.equal(h.session.status().lockDigest, "d2", "试用已转正");
  /* A 的实载回执这才到：不得并存 */
  load.done({ ok: true, instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110", lockDigest: "d1", version: "1.0.0" });
  const stale = h.world.posted.filter((m) => m.instance === "aaaa0000aaaa0000aaaa0000aaaa0000");
  assert.deepEqual(JSON.parse(JSON.stringify(stale.map((m) => m.type))), ["dispose"]);
  assert.equal(h.session.status().instances.length, 1, "仍只有转正的那个实例");
});

test("Theme Engine 3.1：晚到的失败载入回执——快照已换走时不拆现有实例、不挂别的主题的错误行", () => {
  const h = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" } }) });
  const load = h.client.requests.find((r) => r.action === "theme-load");   // snowtale 的实载在途
  h.client.publish(docV2({ revision: 2, activeThemeId: "builtin.native" }));   // 用户切到默认
  load.done({ ok: false, error: "exec_timeout" });                          // 这时它才失败
  assertStatusShape(h.session.status(), { themeId: "builtin.native", themeIds: [], lockDigest: null, state: "idle", instances: [], lastFault: null, lastFaults: {} }, "不记 fault");
  /* 对照：快照没换走时照常记 fault（回到默认后的下一份快照清掉） */
  const h2 = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" } }) });
  h2.client.requests.find((r) => r.action === "theme-load").done({ ok: false, error: "exec_timeout" });
  assert.equal(h2.session.status().state, "failed");
});

test("Theme Engine 3.1：失败的载入回执带实例 id（等待期间主题被卸载）——让那个实例自行销毁，不留孤儿", () => {
  const h = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" } }) });
  const instance = "aaaa0000aaaa0000aaaa0000aaaa0000", nonce = "bbbb1110bbbb1110bbbb1110bbbb1110";
  h.client.requests.find((r) => r.action === "theme-load").done({ ok: false, error: "not_installed", instance, nonce });
  const toIt = h.world.posted.filter((m) => m.instance === instance);
  assert.deepEqual(JSON.parse(JSON.stringify(toIt.map((m) => m.type))), ["dispose"], "已激活的实例收到 dispose");
  assert.equal(h.world.posted.some((m) => m.type === "mount" && m.instance === instance), false, "不挂载");
  /* 活动主题载入失败照旧记 fault（面板给「主题尚未安装。重试」）；区别只在：已在隔离世界激活的实例被销毁了，不留孤儿 */
  assert.equal(h.session.status().lastFault.code, "not_installed");
  assert.equal(h.session.status().instances.length, 0);
});

test("Theme Engine 3.1：同一把锁的载入回执晚于同摘要试用转正——晚到实例收到 dispose，只有一个 live", () => {
  const lock = { themeId: "snowtale", version: "1.0.0", digest: "d1" };
  const h = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock }) });
  const load = h.client.requests.find((r) => r.action === "theme-load");   // 同锁 L 的实载在途
  h.client.emit({ type: "trial", operationId: "op-t", themeId: "snowtale", lockDigest: "d1", instance: "eeee4444eeee4444eeee4444eeee4444", nonce: "ffff5555ffff5555ffff5555ffff5555", token: "tok-t", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "ffff5555ffff5555ffff5555ffff5555", dir: "pkg", instance: "eeee4444eeee4444eeee4444eeee4444", type: "firstFrame", t: 5 });
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock }));   // 同摘要重下：提交不改锁，快照摘要与回执相同
  h.client.emit({ type: "progress", operationId: "op-t", themeId: "snowtale", intent: "redownload", seq: 9, stage: "done" });   // 同摘要的试用由 done 事件转正（#22）
  assert.equal(h.session.status().lockDigest, "d1");
  assert.equal(h.session.status().instances.length, 1, "试用已转正");
  load.done({ ok: true, instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110", lockDigest: "d1", version: "1.0.0" });   // 摘要对得上，但已有 live
  const stale = h.world.posted.filter((m) => m.instance === "aaaa0000aaaa0000aaaa0000aaaa0000");
  assert.deepEqual(JSON.parse(JSON.stringify(stale.map((m) => m.type))), ["dispose"], "晚到实例只收到 dispose");
  assert.equal(h.session.status().instances.length, 1, "仍只有转正的那个实例（不挂第二个 live）");
  assert.equal(h.world.document.body.children.length, 1, "只有一个图层");
});

test("Theme Engine 3.1：主题已切走后到达的带实例失败回执——销毁孤儿实例，不挂 fault", () => {
  const h = sessionHarness({ doc: docV2({ revision: 1, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" } }) });
  const load = h.client.requests.find((r) => r.action === "theme-load");
  h.client.publish(docV2({ revision: 2, activeThemeId: "builtin.native" }));
  load.done({ ok: false, error: "not_installed", instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" });
  const toIt = h.world.posted.filter((m) => m.instance === "aaaa0000aaaa0000aaaa0000aaaa0000");
  assert.deepEqual(JSON.parse(JSON.stringify(toIt.map((m) => m.type))), ["dispose"], "孤儿实例仍被销毁");
  assertStatusShape(h.session.status(), { themeId: "builtin.native", themeIds: [], lockDigest: null, state: "idle", instances: [], lastFault: null, lastFaults: {} }, "已切走的主题不挂 fault");
});

/* Theme Engine 3.1 R2（T55，渲染端会话侧）：连续切换 100 次。主进程侧的 100 次在 tests/theme-engine-31-r2.test.cjs；
 * 这里的观察点是会话对外可见的东西——实载实例数、图层数、窗口消息监听数、出站的 mount／dispose 消息。 */
test("Theme Engine 3.1 R2：连续切换 100 次——同一时刻至多一个实载实例、一个图层、一个消息监听；每个实例恰收到一次 dispose", () => {
  const h = sessionHarness();
  let seq = 0;
  const hex = () => (++seq).toString(16).padStart(32, "0").slice(-32);
  const themes = ["snowtale", "fixture.rain"], seen = new Map(), samples = [];
  let rev = 1, checked = 0, checkedDispose = 0;   // 每轮只核对新增加的 mount／dispose
  for (let i = 0; i < 100; i++) {
    if (i % 3 === 2) h.client.publish(docV2({ revision: ++rev }));   // 回默认
    else {
      const id = themes[i % 2], dg = "d" + String(i).padStart(3, "0") + "0".repeat(60);
      h.client.publish(docV2({ revision: ++rev, activeThemeId: id, lock: { themeId: id, version: "1.0.0", digest: dg, packages: [] } }));
      const req = h.client.requests[h.client.requests.length - 1];
      assert.equal(req.action, "theme-load", "i=" + i);
      const instance = hex(), nonce = hex();
      h.client.reply(h.client.requests.length - 1, { ok: true, instance, nonce, lockDigest: dg, version: "1.0.0" });
      const mount = h.world.posted.filter((m) => m.type === "mount").pop();
      assert.equal(mount && mount.instance, instance, "i=" + i + "：每条 theme-load 回执只挂出一个实载实例");
      assert.equal(mount.mode, "live");
      h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "firstFrame", t: 1 });
      assert.equal(h.session.status().state, "ready", "i=" + i);
    }
    const mounts = h.world.posted.filter((m) => m.type === "mount"), disposes = h.world.posted.filter((m) => m.type === "dispose");
    for (const m of mounts.slice(checked)) { assert.ok(!seen.has(m.instance), "同一个实例不会被挂两次"); seen.set(m.instance, 0); }
    checked = mounts.length;
    for (const m of disposes.slice(checkedDispose)) seen.set(m.instance, (seen.get(m.instance) || 0) + 1);
    checkedDispose = disposes.length;
    for (const [id, n] of seen) assert.ok(n <= 1, "每个实例至多收到一次 dispose（" + id + " 收到 " + n + "）");
    const st = h.session.status();
    assert.ok(st.instances.length <= 1, "i=" + i + "：实载实例至多一个（" + st.instances.length + "）");
    assert.ok(h.world.document.body.children.length <= 1, "i=" + i + "：图层至多一个（" + h.world.document.body.children.length + "）");
    /* W2（IF-v1.1 §E）：会话另挂一个 window storage 监听做多窗口偏好同步——消息监听仍只能有一个，且两类监听都不随切换累积 */
    assert.equal((h.world.listeners.get("message") || []).length, 1, "i=" + i + "：窗口消息监听只有一个");
    assert.ok(h.world.listeners.size <= 2, "i=" + i + "：窗口监听类型只有 message（＋storage），不累积：" + h.world.listeners.size);
    if ((i + 1) % 10 === 0) samples.push([i + 1, st.instances.length, h.world.document.body.children.length, h.world.listeners.size, mounts.length, disposes.length].join("/"));
  }
  const mounts = h.world.posted.filter((m) => m.type === "mount").length, disposes = h.world.posted.filter((m) => m.type === "dispose").length;
  const live = h.session.status().instances.length;
  assert.equal(mounts, 67, "100 步里 67 步是主题、33 步是默认");
  assert.equal(disposes, mounts - live, "每个挂出的实例都恰好收尾一次");
  assert.deepEqual(h.world.postErrors, []);
  /* 每 10 次一采：步数/实载实例/图层/监听/mount 累计/dispose 累计 */
  assert.equal(samples.length, 10);
});

test("Theme Engine 3.1 R2：retry()——实载失败后重新走一遍快照仲裁（重新发 theme-load）；有实载实例时不做事", () => {
  const h = sessionHarness();
  h.client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" } }));
  const first = h.client.requests.find((r) => r.action === "theme-load");
  assert.ok(first, "快照到了：发了 theme-load");
  first.done({ ok: false, error: "integrity_failed" });
  assert.equal(h.session.status().state, "failed");
  assert.equal(h.raw.retry(), true, "没有实载实例：重新仲裁");
  const again = h.client.requests.filter((r) => r.action === "theme-load");
  assert.equal(again.length, 2, "重新发了 theme-load");
  again[1].done({ ok: true, instance: "a".repeat(32), nonce: "b".repeat(32), lockDigest: "d1", version: "1.0.0" });
  assert.equal(h.session.status().state, "loading");
  assert.equal(h.raw.retry(), false, "已有实载实例：什么都不做");
  assert.equal(h.client.requests.filter((r) => r.action === "theme-load").length, 2, "不重复载入（两个 live＝两份引擎）");
});

/* ---------- W5-A02-07：status().instances[].caps 暴露协商出的全部能力键（面板据此显示「实际降级」） ----------
 * 面板（05-theme-center runText）按全局 status().policy 写「已降级」，但拿不到每实例 caps.policy 就分不清
 * 「真降级」与「无 policy 能力根本不参与降级」（如 FrostRink 只有 diag/link/weather）。caps 键集合与键序
 * 固定为 ZU_THEME_CAPS 声明序 ai/events/diag/link/policy/weather，每键布尔。既有「无 policy 能力的实例
 * 不收 policy 帧」由 tests/theme-policy.test.cjs「零能力实例不收 policy；后协商实例只拿当前值（不重放历史）」
 * 与同文件 frostrink 用例（「frostrink 不声明 caps.policy 不收 policy 帧」）覆盖，此处不重复。 */
test("W5-A02-07 (a)：ready 带 caps:{diag:1,link:1,weather:1}（无 policy）——status 实例行 caps 恰为 {ai:false,events:false,diag:true,link:true,policy:false,weather:true}", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "frostrink", lock: { themeId: "frostrink", version: "1.2.2", digest: "d1" } }) });
  const m = mountReplies(h.client, h.world)[0];
  h.world.receive({ __raxTheme: m.nonce, dir: "pkg", instance: m.instance, type: "ready", hostApi: 1, version: "1.2.2", caps: { diag: 1, link: 1, weather: 1 } });
  const st = h.session.status().instances[0];
  assert.deepEqual(st.caps, { ai: false, events: false, diag: true, link: true, policy: false, weather: true });
  assert.deepEqual(Object.keys(st.caps), ["ai", "events", "diag", "link", "policy", "weather"], "键集合与键序固定为 ZU_THEME_CAPS 声明序");
});

test("W5-A02-07 (b)：ready 带 caps:{policy:1}——status 实例行 caps.policy === true", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "obsidian", lock: { themeId: "obsidian", version: "1.2.0", digest: "d1" } }) });
  const m = mountReplies(h.client, h.world)[0];
  h.world.receive({ __raxTheme: m.nonce, dir: "pkg", instance: m.instance, type: "ready", hostApi: 1, version: "1.2.0", caps: { policy: 1 } });
  assert.equal(h.session.status().instances[0].caps.policy, true);
});

test("W5-A02-07 (c)：旧包 ready 不带 caps——status 实例行六键全 false（legacy 仅 snowtale ≥1.3.0 授 {ai,events}）", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "obsidian", lock: { themeId: "obsidian", version: "1.0.7", digest: "d1" } }) });
  const m = mountReplies(h.client, h.world)[0];
  h.world.receive({ __raxTheme: m.nonce, dir: "pkg", instance: m.instance, type: "ready", hostApi: 1, version: "1.0.7" });
  assert.deepEqual(h.session.status().instances[0].caps, { ai: false, events: false, diag: false, link: false, policy: false, weather: false });
});
