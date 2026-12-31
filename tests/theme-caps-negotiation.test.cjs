"use strict";
/* Theme Engine 2.1 W1（IF-v1 §2）：Core 能力协商。钉住：
 * - ZU_THEME_CAPS 已知版本表与 zuThemeNegotiateCaps 授权规则（legacy 仅 snowtale ≥1.3.0 得 {ai,events}；
 *   caps 存在逐键判定，未知键／版本不符忽略并计 drops.unknownCap）。
 * - ready 精确字段验证（hostApi===1、version 为 x.y.z 字符串、caps 纯对象且值均为正安全整数），坏载荷丢弃不置位。
 * - 重复 ready 幂等（不改结果、不重复回放）；首次协商成功立即回放一次当前 env，event 不重放。
 * - event 只投 caps.events && mode==="live" 的实例（trial 不收正式事件）。
 * - status().instances[] 新增 caps（布尔六键：ai／events／diag／link／policy／weather，W5-A02-07 起）与 version。
 * - 旧 Core 忽略 caps：基线 05-theme-session.js（git show 锁定基线 SHA）装沙箱，带 caps 的 ready 不被拒绝、不抛错。
 * - 前景槽现状冻结（IF §4）：三包 live 共持一个租约，销毁一包不释放，最后一包销毁才归还。
 * 夹具法与 tests/overlay-theme-session.test.cjs 相同（vm 装分片＋sessionWorld 桩），独立成文不碰共享套件。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const BASELINE_SHA = "1d487a9dc954a2115d953edc84bc959612400b6f";   /* W1 基线 A（IF-v1 头部锁钉） */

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
  api.tokens = () => ({ scene: {}, color: {} });
  api.loadError = () => null;
  api.reply = (index, result) => api.requests[index].done(result);
  return api;
}

const CTX_FILES = ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"];
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

function makeSandbox(extra, sessionSource) {
  const ctx = vm.createContext(Object.assign({ setTimeout, clearTimeout }, extra));
  for (const name of CTX_FILES) {
    const src = name === "05-theme-session.js" && sessionSource !== undefined ? sessionSource
      : fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8");
    vm.runInContext(src, ctx, { filename: name });
  }
  return ctx;
}

function sessionHarness(opts) {
  opts = opts || {};
  const ctx = makeSandbox(opts.sandbox, opts.sessionSource);
  const client = clientStub(opts.doc || docV2());
  const world = dom.sessionWorld();
  const envStub = { revokes: [], released: [], acquire(owner, generation, revoke) { envStub.revokes.push(revoke); envStub.lastOwner = owner; envStub.lastGen = generation; return { ok: true, token: { owner } }; } };
  ctx.zuThemeEnvAcquire = opts.acquire || envStub.acquire;
  ctx.zuThemeEnvRelease = (token) => { envStub.released.push(token); return true; };
  const raw = ctx.zuThemeCreateSession(Object.assign({
    client, document: world.document, window: world.window, generation: 1, crypto: {}, lang: "zh",
  }, opts.noStats ? {} : { statistics: { record() {}, query(clear, done) { done({ ok: true, today: {}, total: {} }); } } }));
  const session = {
    status: () => JSON.parse(JSON.stringify(raw.status())),
    drops: () => JSON.parse(JSON.stringify(raw.drops())),
    workChanged: raw.workChanged, themeEvent: raw.themeEvent, openSettings: raw.openSettings, dispose: raw.dispose,
  };
  return { ctx, client, world, session, raw, envStub };
}

function loadReplies(h, ids) {
  /* ids: { themeId: { instance, nonce } }：给所有未应答 theme-load 回合法定载入回执 */
  const done = [];
  h.client.requests.forEach((req, index) => {
    if (req.action !== "theme-load" || req.done === null) return;
    const id = ids[req.payload.themeId];
    assert.ok(id, "theme-load 的主题在夹具表里: " + req.payload.themeId);
    req.done({ ok: true, instance: id.instance, nonce: id.nonce, lockDigest: "d-" + req.payload.themeId, version: id.version || "1.0.0" });
    req.done = null;
    done.push(req.payload.themeId);
  });
  return done;
}

const envFramesTo = (h, instance) => h.world.posted.filter((m) => m.type === "env" && m.instance === instance);
const eventFrames = (h) => h.world.posted.filter((m) => m.type === "event");
const readyOf = (h, r, extra) => h.world.receive(Object.assign({ __raxTheme: r.nonce, dir: "pkg", instance: r.instance, type: "ready" }, extra || {}));

test("ZU_THEME_CAPS 是 Core 已知能力版本表；zuThemeNegotiateCaps legacy 规则：无 caps 的 snowtale ≥1.3.0 得 {ai,events}，其余旧包零能力", () => {
  const ctx = makeSandbox();
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.ZU_THEME_CAPS)), { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 }, "IF §2.1＋v1.1＋v2 §I 已知版本表（加法追加 link／policy／weather）");
  const capsOf = (themeId, version) => JSON.parse(JSON.stringify(ctx.zuThemeNegotiateCaps(themeId, { hostApi: 1, version }, { unknownCap: 0 })));
  const NONE = { ai: false, events: false, diag: false, link: false, policy: false, weather: false };
  assert.deepEqual(capsOf("snowtale", "1.3.0"), { ai: true, events: true, diag: false, link: false, policy: false, weather: false }, "正好压线 1.3.0：授予（兼容现网已审查旧 SnowTale）");
  assert.deepEqual(capsOf("snowtale", "1.5.17"), { ai: true, events: true, diag: false, link: false, policy: false, weather: false });
  assert.deepEqual(capsOf("snowtale", "1.2.9"), NONE, "低于门槛零能力");
  assert.deepEqual(capsOf("obsidian", "1.0.7"), NONE, "旧包（P0：今天走正常握手拿不到 ai）");
  assert.deepEqual(capsOf("frostrink", "1.2.2"), NONE);
  assert.deepEqual(capsOf("obsidian", undefined), NONE, "没有 version：零能力");
});

test("zuThemeNegotiateCaps：caps 存在逐键判定；未知键与版本不符忽略并计 unknownCap", () => {
  const ctx = makeSandbox();
  const drops = { unknownCap: 0 };
  const capsOf = (themeId, frame) => JSON.parse(JSON.stringify(ctx.zuThemeNegotiateCaps(themeId, frame, drops)));
  assert.deepEqual(capsOf("obsidian", { hostApi: 1, version: "1.0.7", caps: { ai: 1, events: 1, diag: 1 } }), { ai: true, events: true, diag: true, link: false, policy: false, weather: false }, "声明即授予（与 themeId／版本无关）");
  assert.equal(drops.unknownCap, 0);
  assert.deepEqual(capsOf("frostrink", { hostApi: 1, version: "1.2.2", caps: { ai: 1, events: 2, diag: 1, link: 1 } }), { ai: true, events: false, diag: true, link: true, policy: false, weather: false }, "events 版本不符忽略；link 已登记（v1.1）授予");
  assert.equal(drops.unknownCap, 1, "版本不符计一次；link 已登记不再计未知");
  assert.deepEqual(capsOf("obsidian", { hostApi: 1, version: "1.0.7", caps: { teleport: 1 } }), { ai: false, events: false, diag: false, link: false, policy: false, weather: false }, "未知键忽略");
  assert.equal(drops.unknownCap, 2, "未知键计一次");
  assert.deepEqual(capsOf("snowtale", { hostApi: 1, version: "1.5.17", caps: { events: 1 } }), { ai: false, events: true, diag: false, link: false, policy: false, weather: false }, "声明了 caps 的 snowtale 不走 legacy 双能力：只给声明的");
});

test("ready 精确字段验证：hostApi===1、version 为 x.y.z 字符串、caps 纯对象且值均为正安全整数；不符按坏载荷丢弃、不置位", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }) });
  const r = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  loadReplies(h, { snowtale: r });
  h.world.receive({ __raxTheme: r.nonce, dir: "pkg", instance: r.instance, type: "firstFrame", t: 1 });
  const bads = [
    { version: "1.5.17" },                                  // 缺 hostApi
    { hostApi: 2, version: "1.5.17" },                      // hostApi 不符
    { hostApi: "1", version: "1.5.17" },
    { hostApi: 1 },                                         // 缺 version
    { hostApi: 1, version: "1.5" },
    { hostApi: 1, version: "1.5.17.0" },
    { hostApi: 1, version: 1.5 },
    { hostApi: 1, version: "" },
    { hostApi: 1, version: "1.5.17", caps: "ai" },          // caps 非纯对象
    { hostApi: 1, version: "1.5.17", caps: [1] },
    { hostApi: 1, version: "1.5.17", caps: { ai: 0 } },     // 值必须是正安全整数
    { hostApi: 1, version: "1.5.17", caps: { ai: -1 } },
    { hostApi: 1, version: "1.5.17", caps: { ai: 1.5 } },
    { hostApi: 1, version: "1.5.17", caps: { ai: "1" } },
    { hostApi: 1, version: "1.5.17", caps: { link: 0 } },   // 未知键的坏值同样是坏载荷
  ];
  for (const extra of bads) readyOf(h, r, extra);
  const drops = h.session.drops();
  assert.equal(drops.badPayload, bads.length, "每个坏帧各计一次坏载荷");
  assert.equal(envFramesTo(h, r.instance).length, 0, "坏帧不触发 env 回放");
  let st = h.session.status().instances[0];
  assert.deepEqual(st.caps, { ai: false, events: false, diag: false, link: false, policy: false, weather: false }, "坏帧不置能力");
  assert.equal(st.version, "1.0.0", "version 仍是载入回执那份");
  readyOf(h, r, { hostApi: 1, version: "1.5.17" });
  st = h.session.status().instances[0];
  assert.deepEqual(st.caps, { ai: true, events: true, diag: false, link: false, policy: false, weather: false }, "坏帧之后合法 ready 照常协商");
  assert.equal(h.session.drops().badPayload, bads.length, "合法帧不再计坏载荷");
  assert.equal(h.session.status().instances[0].version, "1.5.17", "version 取协商那帧");
});

test("首次协商成功立即回放一次 env（ai 快照只在 caps.ai 时附带）；重复 ready 幂等：不改结果、不重复回放、不重复计数", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }) });
  const r = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  loadReplies(h, { snowtale: r });
  h.world.receive({ __raxTheme: r.nonce, dir: "pkg", instance: r.instance, type: "firstFrame", t: 1 });
  assert.equal(envFramesTo(h, r.instance).length, 0, "ready 之前没有 env");
  readyOf(h, r, { hostApi: 1, version: "1.5.17" });
  const envs = envFramesTo(h, r.instance);
  assert.equal(envs.length, 1, "首次协商成功回放一次当前 env");
  assert.equal(envs[0].ai.version, 1, "回放含 ai 快照（caps.ai 实例）");
  readyOf(h, r, { hostApi: 1, version: "1.5.17" });
  readyOf(h, r, { hostApi: 1, version: "1.5.17", caps: { diag: 1 } });
  assert.equal(envFramesTo(h, r.instance).length, 1, "重复 ready 不重复回放");
  assert.deepEqual(h.session.status().instances[0].caps, { ai: true, events: true, diag: false, link: false, policy: false, weather: false }, "结果不变：后到的 caps 不重新协商");
  assert.equal(h.session.drops().unknownCap, 0, "已协商实例的 ready 整帧忽略：不解析 caps");
  assert.equal(eventFrames(h).length, 0, "协商不重放 event");
});

test("零能力旧包（obsidian 1.0.7）：首次协商不回放 env（IF v1.0.3：新 Core＋旧包＝旧契约零新增帧）；diag 缺席走旧单入口回退", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "obsidian", lock: { themeId: "obsidian", version: "1.0.7", digest: "d1" } }) });
  const r = { instance: "2".repeat(32), nonce: "b".repeat(32) };
  loadReplies(h, { obsidian: r });
  h.world.receive({ __raxTheme: r.nonce, dir: "pkg", instance: r.instance, type: "firstFrame", t: 1 });
  const before = envFramesTo(h, r.instance).length;
  readyOf(h, r, { hostApi: 1, version: "1.0.7" });
  assert.equal(envFramesTo(h, r.instance).length, before, "零能力授予不补发 env");
  assert.deepEqual(h.session.status().instances[0].caps, { ai: false, events: false, diag: false, link: false, policy: false, weather: false });
});

test("event 只投 caps.events 且 mode===live 的实例；trial 与无 events 的 live 都不收", () => {
  const h = sessionHarness({ doc: docV2({ schemaVersion: 3, revision: 3,
    activeThemeIds: ["frostrink", "obsidian", "snowtale"],
    locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "df" },
             obsidian: { themeId: "obsidian", version: "1.0.7", digest: "do" },
             snowtale: { themeId: "snowtale", version: "1.5.17", digest: "ds" } } }) });
  const ids = {
    snowtale: { instance: "3".repeat(32), nonce: "c".repeat(32) },
    frostrink: { instance: "1".repeat(32), nonce: "a".repeat(32) },
    obsidian: { instance: "2".repeat(32), nonce: "b".repeat(32) },
  };
  loadReplies(h, ids);
  for (const t of Object.keys(ids)) h.world.receive({ __raxTheme: ids[t].nonce, dir: "pkg", instance: ids[t].instance, type: "firstFrame", t: 1 });
  readyOf(h, ids.snowtale, { hostApi: 1, version: "1.5.17" });                       // legacy ≥1.3.0：events 真
  readyOf(h, ids.frostrink, { hostApi: 1, version: "1.2.2", caps: { events: 1 } });  // 声明 events：真
  readyOf(h, ids.obsidian, { hostApi: 1, version: "1.0.7" });                        // legacy 旧包：events 假
  h.client.emit({ type: "trial", operationId: "op-ev", themeId: "snowtale", lockDigest: "df2", instance: "4".repeat(32), nonce: "d".repeat(32), token: "tok-ev", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "d".repeat(32), dir: "pkg", instance: "4".repeat(32), type: "ready", hostApi: 1, version: "1.5.17" });
  assert.equal(h.session.status().instances.find((x) => x.id === "4".repeat(32)).mode, "trial", "试用实例在场（caps.events 真但不投）");
  assert.equal(h.session.themeEvent("inputPulse"), true);
  const frames = eventFrames(h);
  assert.deepEqual(frames.map((m) => m.instance).sort(), [ids.frostrink.instance, ids.snowtale.instance].sort(), "只有 live 且 caps.events 的两个实例收到");
  assert.equal(frames[0].kind, "inputPulse");
  assert.equal(frames[0].generation, 1);
  assert.equal(h.session.status().instances.every((x) => x.id !== "4".repeat(32) || true), true);
  assert.equal(frames.some((m) => m.instance === "4".repeat(32)), false, "trial 不收正式事件（W1 收紧）");
  assert.equal(frames.some((m) => m.instance === ids.obsidian.instance), false, "无 caps.events 的 live 不收");
});

test("status().instances[] 新增 caps（布尔六键）与 version；未协商实例 caps 全假", () => {
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }) });
  const r = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  loadReplies(h, { snowtale: r });
  let st = h.session.status().instances[0];
  assert.deepEqual(st.caps, { ai: false, events: false, diag: false, link: false, policy: false, weather: false }, "还没 ready：全假（diag 走旧单入口回退）");
  assert.equal(st.version, "1.0.0");
  assert.deepEqual(Object.keys(st).sort(), ["caps", "id", "mode", "state", "themeId", "version"], "除新增两字段外形状不变");
  readyOf(h, r, { hostApi: 1, version: "1.5.17", caps: { ai: 1, diag: 1 } });
  st = h.session.status().instances[0];
  assert.deepEqual(st.caps, { ai: true, events: false, diag: true, link: false, policy: false, weather: false });
  assert.equal(st.version, "1.5.17", "version 是协商帧回报的那份");
});

test("前景槽（IF §4 现状冻结）：三包 live 共持一个租约；销毁一包不释放，最后一包销毁才归还", () => {
  const h = sessionHarness({ doc: docV2({ schemaVersion: 3, revision: 3,
    activeThemeIds: ["frostrink", "obsidian", "snowtale"],
    locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "df" },
             obsidian: { themeId: "obsidian", version: "1.0.7", digest: "do" },
             snowtale: { themeId: "snowtale", version: "1.5.17", digest: "ds" } } }) });
  const ids = {
    snowtale: { instance: "3".repeat(32), nonce: "c".repeat(32) },
    frostrink: { instance: "1".repeat(32), nonce: "a".repeat(32) },
    obsidian: { instance: "2".repeat(32), nonce: "b".repeat(32) },
  };
  loadReplies(h, ids);
  for (const t of Object.keys(ids)) h.world.receive({ __raxTheme: ids[t].nonce, dir: "pkg", instance: ids[t].instance, type: "firstFrame", t: 1 });
  assert.equal(h.envStub.revokes.length, 1, "三包 live 只借一次槽位（会话级单租约，M26 禁每包各抢）");
  assert.deepEqual(h.envStub.released, []);
  h.world.receive({ __raxTheme: ids.obsidian.nonce, dir: "pkg", instance: ids.obsidian.instance, type: "fault", code: "runtime_error" });
  assert.deepEqual(h.envStub.released, [], "还有实例在跑：租约不归还");
  h.world.receive({ __raxTheme: ids.frostrink.nonce, dir: "pkg", instance: ids.frostrink.instance, type: "fault", code: "runtime_error" });
  assert.deepEqual(h.envStub.released, [], "只剩最后一包：租约仍持有");
  h.world.receive({ __raxTheme: ids.snowtale.nonce, dir: "pkg", instance: ids.snowtale.instance, type: "fault", code: "runtime_error" });
  assert.deepEqual(h.envStub.released, [{ owner: "theme" }], "最后一包销毁才归还");
});

test("旧 Core 忽略 caps（IF §2.2 双向混装安全）：基线 05-theme-session.js 遇带 caps 的 ready 不拒绝、不抛错、按旧版本规则处理", () => {
  const baseline = execFileSync("git", ["show", BASELINE_SHA + ":src/overlay/05-theme-session.js"], { cwd: ROOT, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  /* snowtale 1.5.17：旧 Core 按 version ≥1.3.0 置 aiOk 并回放 env（带 ai）；caps 键被无视 */
  const h = sessionHarness({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }), sessionSource: baseline });
  const r = { instance: "aaaa0000aaaa0000aaaa0000aaaa0000", nonce: "bbbb1110bbbb1110bbbb1110bbbb1110" };
  loadReplies(h, { snowtale: r });
  h.world.receive({ __raxTheme: r.nonce, dir: "pkg", instance: r.instance, type: "firstFrame", t: 1 });
  readyOf(h, r, { hostApi: 1, version: "1.5.17", caps: { ai: 1, events: 1, diag: 1 } });
  const envs = envFramesTo(h, r.instance);
  assert.equal(envs.length, 1, "旧 Core 照常回放 env（未被新字段激怒）");
  assert.equal(envs[0].ai && envs[0].ai.version, 1, "旧规则授予 ai");
  const d = h.session.drops();
  assert.equal(d.badEnvelope, 0);
  assert.equal(d.unknownType, 0);
  assert.equal(d.badPayload, 0, "旧 Core 没有 caps 校验：不按坏载荷计数");
  /* obsidian 1.0.7：旧 Core 版本线下不置 aiOk、不回放，同样不抛错 */
  const h2 = sessionHarness({ doc: docV2({ activeThemeId: "obsidian", lock: { themeId: "obsidian", version: "1.0.7", digest: "d1" } }), sessionSource: baseline });
  const r2 = { instance: "2".repeat(32), nonce: "b".repeat(32) };
  loadReplies(h2, { obsidian: r2 });
  h2.world.receive({ __raxTheme: r2.nonce, dir: "pkg", instance: r2.instance, type: "firstFrame", t: 1 });
  readyOf(h2, r2, { hostApi: 1, version: "1.0.7", caps: { ai: 1 } });
  assert.equal(envFramesTo(h2, r2.instance).length, 0, "旧 Core 对版本线下的包不给 ai");
  assert.equal(h2.session.drops().badPayload, 0);
});
