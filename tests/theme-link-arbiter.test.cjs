"use strict";
/* Theme 2.1 W2（IF-v1.1 §A／§B，A02 Core 独占）：link 联动仲裁。钉住：
 * - ZU_THEME_CAPS 追加 link:1、policy:1（加法，既有三键不变）。
 * - linkReport（包→Core）整帧校验：live＋caps.link（trial 收发都丢弃计数）、version===1、
 *   generation===会话代、seq 按来源严格递增（重复／倒退丢弃）、kind 白名单且来源 themeId 匹配、
 *   键集精确（信封 4＋公共 4＋该 kind 载荷键，多余键整帧丢弃）、≤4Hz 只冻 rinkPhase（transfer 握手
 *   是 token 门控的天然有界步骤，豁免限速——accepted→prepared 零间隔合法）、载荷值在枚举内；
 *   全部拒绝计 drops.linkDrops。
 * - rinkPhase 仲裁：frostrink 是冰面唯一状态源；缓存最近一次 phase，边沿向除来源外的 caps.link live
 *   广播（seq 按目标实例各自单调重编号）；重复上报去重；晚加入回放（≠waiting 才回）；来源销毁／
 *   fault／suspend／degraded／devBounce → 向消费者发 waiting 并清缓存。
 * - buddyTransfer（§B.2）：每步超时 2000ms → abort 双方（先接收方后源方）；Core→包 transfer 帧键集
 *   恰为信封 4＋version/generation/seq/source/kind/token（abort 多 reason），source 取对端（发 SnowTale
 *   →"frostrink"、发 FrostRink→"snowtale"）、reason 按勘误枚举上线（内部因由映射，scene_changed／
 *   disabled／unsafe）；同一时刻至多一笔；transferRejected／abort 后闩住，直到下一个 transferReady
 *   才再发 offer；thawing／waiting 边沿、transferClosed、任一方 dispose／fault／suspend／degraded、
 *   link 偏好关 → abort；同一 token 幂等。
 * - weatherSummary（IF-v2 §I）：caps.weather:1；SnowTale 唯一源、载荷枚举严校（scene／light 枚举、
 *   wind ∈ −1..1 有限数）、独立 2Hz 门（500ms，与 rinkPhase 4Hz 桶互不占位）、三元元器件去重、
 *   转发恰 12 键（source=snowtale）只投 caps.weather、晚加入回放快照、来源 fault／suspend／degraded／
 *   偏好关 → 恰一次 clear／0／neutral 撤销并清缓存。
 * - discardEdit（W3 追加）：面板关闭／换主题／显式丢弃后陈旧 edit 草稿作废——applySettingsEdit
 *   返回 false 且不发 theme-apply；同主题重开面板保留在途草稿。
 * 夹具法与 tests/theme-caps-negotiation.test.cjs 同型（vm 装分片＋sessionWorld 同构桩，另加可拨的
 * 虚拟时钟供 4Hz 限速与 2000ms 步进超时测试），独立成文不碰共享套件。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const CTX_FILES = ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"];

function docWith(ids, revision) {
  const V = { frostrink: "1.2.2", snowtale: "1.5.17", obsidian: "1.0.7", northlight: "1.0.0" }, locks = {};
  for (const id of ids) locks[id] = { themeId: id, version: V[id], digest: "dg-" + id };
  return { schemaVersion: 3, revision, activeThemeIds: ids.slice(), locks, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} };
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
  return api;
}

/* 迷你 DOM 节点：createLayer 只用 setAttribute／style.cssText／appendChild；destroy 用 remove。 */
function mkEl(tag) {
  const node = { tagName: tag || "div", attrs: {}, children: [], style: { cssText: "" } };
  node.setAttribute = (k, v) => { node.attrs[k] = String(v); };
  node.getAttribute = (k) => (Object.hasOwn(node.attrs, k) ? node.attrs[k] : null);
  node.hasAttribute = (k) => Object.hasOwn(node.attrs, k);
  node.removeAttribute = (k) => { delete node.attrs[k]; };
  node.appendChild = (c) => { node.children.push(c); return c; };
  node.remove = () => {};
  return node;
}

/* 可拨钟世界：setTimeout 记到期时刻，advance(ms) 只放行到期定时器（2000ms 步进超时／4Hz 限速确定性）。 */
function makeWorld() {
  const world = { posted: [], messageHandler: null, listeners: new Map(), now: 0, timers: new Map(), tseq: 0, focused: true };
  const element = () => mkEl();
  world.document = {
    visibilityState: "visible", hidden: false,
    hasFocus: () => world.focused,
    documentElement: element(), body: element(), createElement: () => element(),
    addEventListener: (name, fn) => world.listeners.set(name, fn),
    removeEventListener: (name) => world.listeners.delete(name),
  };
  world.document.body.isConnected = true;
  world.window = {
    addEventListener(name, fn) { if (name === "message") world.messageHandler = fn; world.listeners.set(name, fn); },
    removeEventListener(name) { if (name === "message") world.messageHandler = null; world.listeners.delete(name); },
    postMessage(msg) { world.posted.push(JSON.parse(JSON.stringify(msg))); },
    setTimeout(fn, ms) { const id = ++world.tseq; world.timers.set(id, { fn, at: world.now + (ms || 0) }); return id; },
    clearTimeout(id) { world.timers.delete(id); },
  };
  world.advance = (ms) => { world.now += ms; for (const [id, t] of Array.from(world.timers)) if (t.at <= world.now) { world.timers.delete(id); t.fn(); } };
  world.fire = (name, ev) => { const fn = world.listeners.get(name); if (fn) fn(Object.assign({ type: name }, ev || {})); return !!fn; };
  world.receive = (data, source) => {
    if (!world.messageHandler) throw new Error("session did not register a message listener");
    world.messageHandler({ source: source === undefined ? world.window : source, data });
  };
  return world;
}

let tokSeed = 7919;
function makeHarness(opts) {
  opts = opts || {};
  const ctx = vm.createContext(Object.assign({ setTimeout, clearTimeout }, opts.sandbox));
  for (const name of CTX_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
  const world = makeWorld();
  const client = clientStub(docWith([], 0));
  const pref = Object.assign({ mode: "auto", link: true }, opts.pref || {});
  ctx.zuThemePolicyPref = () => pref;
  ctx.zuThemeEnvAcquire = () => ({ ok: true, token: { owner: "theme" } });
  ctx.zuThemeEnvRelease = () => true;
  const raw = ctx.zuThemeCreateSession({
    client, document: world.document, window: world.window, generation: 1,
    now: () => world.now,
    crypto: { getRandomValues(b) { for (let i = 0; i < b.length; i++) { tokSeed = (tokSeed * 1103515245 + 12345) & 0x7fffffff; b[i] = (tokSeed >>> 16) & 255; } } },
    statistics: { record() {}, query(c, done) { done({ ok: true, today: {}, total: {} }); } },
  });
  const h = { ctx, client, world, pref, raw };
  h.session = {
    status: () => JSON.parse(JSON.stringify(raw.status())),
    drops: () => JSON.parse(JSON.stringify(raw.drops())),
    policyChanged: () => raw.policyChanged(),
    workChanged: raw.workChanged,
    dispose: raw.dispose,
  };
  return h;
}

const IDS = {
  frostrink: { id: "2".repeat(32), nonce: "b".repeat(32) },
  snowtale: { id: "3".repeat(32), nonce: "c".repeat(32) },
  obsidian: { id: "4".repeat(32), nonce: "d".repeat(32) },
  northlight: { id: "5".repeat(32), nonce: "f".repeat(32) },
};

/* 逐包挂载 live：发布快照→应答 theme-load（应答顺序＝快照 activeIds 顺序）。
 * 每次整集发布＋全局单调 revision：重复调用只做超集扩张，绝不发布缩小集把已挂实例当 superseded 拆掉。 */
let mountRev = 0;
function mountInOrder(h, order) {
  h.client.publish(docWith(order, ++mountRev));
  const done = [];
  for (const req of h.client.requests) {
    if (req.action !== "theme-load" || req.done === null) continue;
    const t = req.payload.themeId, r = IDS[t];
    assert.ok(r, "夹具表里有该主题: " + t);
    req.done({ ok: true, instance: r.id, nonce: r.nonce, lockDigest: "dg-" + t, version: "1.0.0" });
    req.done = null;
    done.push(t);
  }
  return done;
}
const readyOf = (h, theme, caps) => {
  const r = IDS[theme];
  h.world.receive(Object.assign({ __raxTheme: r.nonce, dir: "pkg", instance: r.id, type: "ready", hostApi: 1, version: "1.0.0" }, caps ? { caps } : {}));
};
const readyAll = (h, capsOf, order) => {
  for (const t of (order || Object.keys(IDS))) if (h.session.status().instances.some((x) => x.id === IDS[t].id)) readyOf(h, t, capsOf ? capsOf[t] : { link: 1 });
};
const report = (h, theme, kind, extra, seq) => {
  const r = IDS[theme];
  return h.world.receive(Object.assign({ __raxTheme: r.nonce, dir: "pkg", instance: r.id, type: "linkReport", version: 1, generation: 1, seq, kind }, extra || {}));
};
const linkTo = (h, theme, kind) => h.world.posted.filter((m) => m.type === "link" && m.instance === IDS[theme].id && (!kind || m.kind === kind));

test("ZU_THEME_CAPS 追加 link:1、policy:1、weather:1（IF-v1.1 §A＋IF-v2 §I 加法；既有键与授权规则不变）", () => {
  const h = makeHarness();
  assert.deepEqual(JSON.parse(JSON.stringify(h.ctx.ZU_THEME_CAPS)), { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 });
  const drops = { unknownCap: 0 };
  const caps = JSON.parse(JSON.stringify(h.ctx.zuThemeNegotiateCaps("frostrink", { hostApi: 1, version: "1.2.2", caps: { link: 1, policy: 1, weather: 1, ai: 2, unknown: 1 } }, drops)));
  assert.deepEqual(caps, { ai: false, events: false, diag: false, link: true, policy: true, weather: true }, "值等于登记版本才授予；版本不符／未知键忽略并计 unknownCap");
  assert.equal(drops.unknownCap, 2);
  h.session.dispose();
});

test("六种挂载顺序：rinkPhase 边沿转发（来源排除、seq 按目标各自单调、键集精确）＋同相去重", () => {
  const ORDERS = [
    ["snowtale", "frostrink", "obsidian"], ["snowtale", "obsidian", "frostrink"],
    ["frostrink", "snowtale", "obsidian"], ["frostrink", "obsidian", "snowtale"],
    ["obsidian", "snowtale", "frostrink"], ["obsidian", "frostrink", "snowtale"],
  ];
  for (const order of ORDERS) {
    const h = makeHarness();
    const mounted = mountInOrder(h, order);
    readyAll(h, null, mounted);
    assert.equal(h.session.status().instances.length, 3, order.join(">") + ": 三实例在场");
    report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 1);
    const st = linkTo(h, "snowtale", "rinkPhase"), ot = linkTo(h, "obsidian", "rinkPhase"), src = linkTo(h, "frostrink");
    assert.equal(st.length, 1, order.join(">") + ": snowtale 收到一次转发");
    assert.equal(ot.length, 1, "obsidian 收到一次转发");
    assert.equal(src.length, 0, "来源不收自己的相位");
    const want = { __raxTheme: IDS.snowtale.nonce, dir: "host", instance: IDS.snowtale.id, type: "link", version: 1, generation: 1, seq: 1, source: "frostrink", kind: "rinkPhase", phase: "freezing" };
    assert.deepEqual(st[0], want, "帧键集与载荷精确（信封 4＋version/generation/seq/source/kind/phase）");
    assert.deepEqual(Object.keys(st[0]).length, 10);
    assert.equal(ot[0].seq, 1, "每个目标各自从 1 起单调编号");
    h.world.advance(300);
    report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 2);
    assert.equal(linkTo(h, "snowtale").length, 1, "重复上报（同相）去重：不转发、不计数");
    assert.equal(h.session.drops().linkDrops, 0, "去重不是坏帧：linkDrops 不动");
    h.world.advance(300);
    report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 3);
    const st2 = linkTo(h, "snowtale", "rinkPhase");
    assert.equal(st2.length, 2, "相位边沿再次转发");
    assert.equal(st2[1].seq, 2, "目标 seq 严格递增");
    assert.equal(st2[1].phase, "frozen");
    h.session.dispose();
  }
});

test("晚加入：协商出 caps.link 后回放缓存 phase（≠waiting 才回）；缓存为空／waiting 不回；无 caps.link 不收", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink"]);
  readyOf(h, "frostrink", { link: 1 });
  report(h, "frostrink", "rinkPhase", { phase: "waiting" }, 1);
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "snowtale", { link: 1 });
  assert.equal(linkTo(h, "snowtale").length, 0, "缓存是 waiting：晚加入不回放");
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 2);
  assert.equal(linkTo(h, "snowtale").length, 1);
  mountInOrder(h, ["frostrink", "snowtale", "obsidian"]);
  readyOf(h, "obsidian", { link: 1 });
  const ob = linkTo(h, "obsidian");
  assert.equal(ob.length, 1, "晚加入立即回放缓存相位一次");
  assert.deepEqual(ob[0], { __raxTheme: IDS.obsidian.nonce, dir: "host", instance: IDS.obsidian.id, type: "link", version: 1, generation: 1, seq: 1, source: "frostrink", kind: "rinkPhase", phase: "frozen" });
  /* 无 caps.link 的 live 不收转发也不收回放（northlight 零能力） */
  mountInOrder(h, ["frostrink", "snowtale", "obsidian", "northlight"]);
  readyOf(h, "northlight", null);
  assert.equal(linkTo(h, "northlight").length, 0, "晚加入不回放给无 caps.link 的 live");
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "thawing" }, 3);
  assert.equal(linkTo(h, "obsidian").length, 2, "obsidian（caps.link）照常收边沿转发");
  assert.equal(linkTo(h, "northlight").length, 0, "无 caps.link 的 live 不收转发");
  h.session.dispose();

  const h2 = makeHarness();
  mountInOrder(h2, ["frostrink", "snowtale"]);
  readyOf(h2, "frostrink", { link: 1 });
  readyOf(h2, "snowtale", { link: 1 });
  assert.equal(linkTo(h2, "snowtale").length, 0, "无缓存：什么也不回放");
  h2.session.dispose();
});

test("来源 destroy／fault／suspend／devBounce → 消费者收 waiting 并清缓存；消费者 suspend 后恢复回放当前相", () => {
  for (const how of ["fault", "devBounce"]) {
    const h = makeHarness();
    mountInOrder(h, ["frostrink", "snowtale"]);
    readyOf(h, "frostrink", { link: 1 });
    readyOf(h, "snowtale", { link: 1 });
    report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
    assert.equal(linkTo(h, "snowtale").length, 1);
    if (how === "fault") h.world.receive({ __raxTheme: IDS.frostrink.nonce, dir: "pkg", instance: IDS.frostrink.id, type: "fault", code: "runtime_error" });
    else h.world.window.__zusageThemeDevBounce("frostrink");
    const w = linkTo(h, "snowtale", "rinkPhase");
    assert.equal(w.length, 2, how + ": 消费者收到 waiting");
    assert.equal(w[1].phase, "waiting");
    assert.equal(w[1].source, "frostrink");
    /* 缓存已清：来源恢复后晚加入的消费者不再拿到旧相 */
    mountInOrder(h, ["frostrink", "snowtale", "obsidian"]);
    readyOf(h, "obsidian", { link: 1 });
    assert.equal(linkTo(h, "obsidian").length, 0, how + ": 缓存已清，晚加入不回放旧相");
    h.session.dispose();
  }
  {
    const h = makeHarness();
    mountInOrder(h, ["frostrink", "snowtale"]);
    readyOf(h, "frostrink", { link: 1 });
    readyOf(h, "snowtale", { link: 1 });
    h.world.advance(100);
    report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 1);
    h.world.receive({ __raxTheme: IDS.frostrink.nonce, dir: "pkg", instance: IDS.frostrink.id, type: "status", phase: "suspended" });
    const w = linkTo(h, "snowtale", "rinkPhase");
    assert.equal(w.length, 2, "suspend：消费者收到 waiting");
    assert.equal(w[1].phase, "waiting");
    /* 消费者自身 suspend→resume：重放当前相（缓存已清则无） */
    h.world.advance(400);
    report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 2);
    assert.equal(linkTo(h, "snowtale").length, 3, "来源恢复产出后照常转发");
    h.world.receive({ __raxTheme: IDS.snowtale.nonce, dir: "pkg", instance: IDS.snowtale.id, type: "status", phase: "suspended" });
    h.world.receive({ __raxTheme: IDS.snowtale.nonce, dir: "pkg", instance: IDS.snowtale.id, type: "status", phase: "running" });
    const again = linkTo(h, "snowtale", "rinkPhase");
    assert.equal(again.length, 4, "消费者 resume：回放当前相一次");
    assert.equal(again[3].phase, "frozen");
    assert.equal(again[3].seq, 4, "seq 继续按该目标单调");
    h.session.dispose();
  }
});

test("trial：报告一律丢弃计数；live 转发不投 trial（收发两侧都隔离）", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  h.client.emit({ type: "trial", operationId: "op-link", themeId: "frostrink", lockDigest: "dg-x", instance: "5".repeat(32), nonce: "e".repeat(32), token: "tok-link", settings: {}, runtime: { quality: "adaptive" } });
  h.world.receive({ __raxTheme: "e".repeat(32), dir: "pkg", instance: "5".repeat(32), type: "ready", hostApi: 1, version: "1.2.2", caps: { link: 1 } });
  assert.equal(h.session.status().instances.find((x) => x.id === "5".repeat(32)).mode, "trial");
  h.world.receive({ __raxTheme: "e".repeat(32), dir: "pkg", instance: "5".repeat(32), type: "linkReport", version: 1, generation: 1, seq: 1, kind: "rinkPhase", phase: "frozen" });
  assert.equal(h.session.drops().linkDrops, 1, "trial 报告丢弃计数");
  assert.equal(linkTo(h, "snowtale").length, 0, "trial 报告不驱动广播");
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
  assert.equal(h.world.posted.some((m) => m.type === "link" && m.instance === "5".repeat(32)), false, "trial 不收正式 link 帧");
  assert.equal(linkTo(h, "snowtale").length, 1, "live 照常收");
  h.session.dispose();
});

test("速率 ≤4Hz 只冻 rinkPhase：250ms 内第二相丢弃计数、过间隔恢复；transfer 握手豁免且不占限速桶", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 1);
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 2);
  assert.equal(h.session.drops().linkDrops, 1, "间隔不足 250ms：丢弃计数");
  assert.equal(linkTo(h, "snowtale").length, 1, "超速帧不转发");
  h.world.advance(250);
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 3);
  assert.equal(h.session.drops().linkDrops, 1, "过间隔后恢复接收");
  assert.equal(linkTo(h, "snowtale").length, 2, "恢复后照常转发（限速窗内错过的边沿此刻补上）");
  /* 豁免面（A10 r2 层 A）：transfer 握手 report 不进 rinkPhase 限速桶——与 rinkPhase 零间隔也放行 */
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 4);
  assert.equal(h.session.drops().linkDrops, 1, "零间隔的 transferReady 不被 rinkPhase 限速桶吞掉");
  /* 反向：transfer report 不重置限速桶——其后零间隔的 rinkPhase 仍按上一个 rinkPhase 的时限记账 */
  report(h, "frostrink", "rinkPhase", { phase: "thawing" }, 5);
  assert.equal(h.session.drops().linkDrops, 2, "零间隔 rinkPhase 仍丢弃（transfer 不重置桶）");
  h.session.dispose();
});

test("来源 status degraded → 撤相（消费者收 waiting 并清缓存，与 fault／suspend 同列）；恢复后新边沿照常转发", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
  assert.equal(linkTo(h, "snowtale").length, 1);
  h.world.receive({ __raxTheme: IDS.frostrink.nonce, dir: "pkg", instance: IDS.frostrink.id, type: "status", phase: "degraded" });
  const w = linkTo(h, "snowtale", "rinkPhase");
  assert.equal(w.length, 2, "degraded：消费者收到 waiting");
  assert.equal(w[1].phase, "waiting");
  assert.equal(w[1].source, "frostrink");
  /* 缓存已清：晚加入的消费者不回放旧相 */
  mountInOrder(h, ["frostrink", "snowtale", "obsidian"]);
  readyOf(h, "obsidian", { link: 1 });
  assert.equal(linkTo(h, "obsidian").length, 0, "缓存已清，晚加入不回放旧相");
  /* 来源恢复产出后新边沿照常转发（degraded 不摘 caps、不禁言后续边沿） */
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 2);
  const st = linkTo(h, "snowtale", "rinkPhase");
  assert.equal(st.length, 3, "degraded 后新边沿照常转发");
  assert.equal(st[2].phase, "freezing");
  h.session.dispose();
});

test("linkReport 整帧校验：多余键／坏枚举／seq 重复倒退／version／generation／kind 来源不符／场景不符全部丢弃计数", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  const badOf = (theme, frame) => h.world.receive(Object.assign({ __raxTheme: IDS[theme].nonce, dir: "pkg", instance: IDS[theme].id, type: "linkReport" }, frame));
  badOf("frostrink", { version: 1, generation: 1, seq: 1, kind: "rinkPhase", phase: "freezing", extra: 1 });
  badOf("frostrink", { version: 1, generation: 1, seq: 1, kind: "rinkPhase", phase: "melting" });
  badOf("frostrink", { version: 1, generation: 1, seq: 1, kind: "rinkPhase" });
  badOf("frostrink", { version: 2, generation: 1, seq: 1, kind: "rinkPhase", phase: "freezing" });
  badOf("frostrink", { version: 1, generation: 9, seq: 1, kind: "rinkPhase", phase: "freezing" });
  badOf("frostrink", { version: 1, generation: 1, seq: 1.5, kind: "rinkPhase", phase: "freezing" });
  badOf("snowtale", { version: 1, generation: 1, seq: 1, kind: "rinkPhase", phase: "freezing" });
  badOf("frostrink", { version: 1, generation: 1, seq: 1, kind: "transferReady", scene: "delivery" });
  badOf("snowtale", { version: 1, generation: 1, seq: 1, kind: "transferReady", scene: "penguins" });
  badOf("frostrink", { version: 1, generation: 1, seq: 1, kind: "weatherSummary", foo: 1 });
  assert.equal(h.session.drops().linkDrops, 10, "每坏帧各计一次 linkDrops");
  assert.equal(linkTo(h, "snowtale").length, 0, "坏帧零转发");
  /* seq 严格递增：跳号首帧接受；重复（5）与倒退（4）丢弃；递增（6）照常转发 */
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 5);
  assert.equal(linkTo(h, "snowtale").length, 1, "跳号首帧接受并转发");
  h.world.advance(300);
  badOf("frostrink", { version: 1, generation: 1, seq: 5, kind: "rinkPhase", phase: "frozen" });
  h.world.advance(300);
  badOf("frostrink", { version: 1, generation: 1, seq: 4, kind: "rinkPhase", phase: "frozen" });
  assert.equal(h.session.drops().linkDrops, 12, "重复与倒退各计一次");
  assert.equal(linkTo(h, "snowtale").length, 1, "重复／倒退零转发");
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 6);
  assert.equal(linkTo(h, "snowtale").length, 2, "递增帧照常转发");
  h.session.dispose();
});

test("transfer 全链路零拨钟同步路由：offer→accept→prepare→hide→commit+done 零间隔完成、零 linkDrops；Core→包四类帧键集恰为信封4＋version/generation/seq/source/kind/token（abort 多 reason）且 source 取对端", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 1);
  const offer = linkTo(h, "snowtale", "transferOffer");
  assert.equal(offer.length, 1, "接收方就绪且无在途：向 SnowTale 发 offer");
  const token = offer[0].token;
  assert.match(token, /^[0-9a-f]{32}$/, "token 是 32 位小写十六进制");
  assert.deepEqual(offer[0], { __raxTheme: IDS.snowtale.nonce, dir: "host", instance: IDS.snowtale.id, type: "link", version: 1, generation: 1, seq: 1, source: "frostrink", kind: "transferOffer", token, scene: "penguins" }, "offer 恰 11 键（多 scene）");
  assert.equal(h.world.timers.size, 1, "步进超时已武装");
  /* 零拨钟同步路由（A10 r2 层 A 反例的复现口径）：accepted→prepared→hidden 三跳零间隔，全部放行 */
  report(h, "snowtale", "transferAccepted", { token, species: "penguin" }, 1);
  const prep = linkTo(h, "frostrink", "transferPrepare");
  assert.equal(prep.length, 1, "接受后立即向接收方发 prepare（零间隔不被限速吞掉）");
  assert.deepEqual(Object.keys(prep[0]).sort(), ["__raxTheme", "dir", "generation", "instance", "kind", "seq", "source", "token", "type", "version"], "prepare 恰 10 键");
  assert.equal(prep[0].source, "snowtale");
  assert.equal(prep[0].token, token);
  assert.equal(h.world.timers.size, 1);
  report(h, "frostrink", "transferPrepared", { token }, 2);
  const hide = linkTo(h, "snowtale", "transferHide");
  assert.equal(hide.length, 1, "替身就绪后立即向源方发 hide");
  assert.equal(h.session.drops().linkDrops, 0, "握手 report 零间隔全放行：linkDrops 不动（≤4Hz 门不适用于 transfer kind）");
  assert.deepEqual(Object.keys(hide[0]).sort(), ["__raxTheme", "dir", "generation", "instance", "kind", "seq", "source", "token", "type", "version"], "hide 恰 10 键（信封 4＋version/generation/seq/source/kind/token）");
  assert.equal(hide[0].source, "frostrink", "hide 发给 SnowTale，source 是对端 frostrink");
  assert.equal(hide[0].token, token);
  report(h, "snowtale", "transferHidden", { token }, 2);
  const commit = linkTo(h, "frostrink", "transferCommit"), done = linkTo(h, "snowtale", "transferDone");
  assert.equal(commit.length, 1, "隐藏确认后向接收方发 commit");
  assert.equal(done.length, 1, "向源方发 done");
  assert.deepEqual(Object.keys(commit[0]).sort(), ["__raxTheme", "dir", "generation", "instance", "kind", "seq", "source", "token", "type", "version"], "commit 恰 10 键");
  assert.equal(commit[0].source, "snowtale", "commit 发给 FrostRink，source 是对端 snowtale");
  assert.deepEqual(Object.keys(done[0]).sort(), ["__raxTheme", "dir", "generation", "instance", "kind", "seq", "source", "token", "type", "version"], "done 恰 10 键");
  assert.equal(done[0].source, "frostrink", "done 发给 SnowTale，source 是对端 frostrink");
  assert.equal(commit[0].token, token);
  assert.equal(done[0].token, token);
  assert.equal(h.world.timers.size, 0, "终态撤掉步进定时器");
  assert.equal(linkTo(h, "frostrink", "transferAbort").length + linkTo(h, "snowtale", "transferAbort").length, 0, "成功链路无 abort");
  assert.equal(h.session.drops().linkDrops, 0, "全链路零丢弃");
  /* token 一次性：完成后的下一笔 transferReady 零间隔拿到新 token */
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 3);
  const offer2 = linkTo(h, "snowtale", "transferOffer");
  assert.equal(offer2.length, 2, "终态后等下一个 transferReady 再发新 offer");
  assert.notEqual(offer2[1].token, token, "token 不复用");
  h.session.dispose();
});

test("每步超时 2000ms → abort 双方（先接收方释放替身、后源方回平台）；abort 后到下一个 transferReady 才再 offer", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 1);
  const token = linkTo(h, "snowtale", "transferOffer")[0].token;
  h.world.advance(1999);
  assert.equal(linkTo(h, "frostrink", "transferAbort").length, 0, "1999ms 不触发");
  h.world.advance(1);
  const ra = linkTo(h, "frostrink", "transferAbort"), sa = linkTo(h, "snowtale", "transferAbort");
  assert.equal(ra.length, 1, "接收方收到 abort（先）");
  assert.equal(sa.length, 1, "源方收到 abort（后）");
  assert.ok(h.world.posted.indexOf(ra[0]) < h.world.posted.indexOf(sa[0]), "abort 顺序：接收方在前");
  assert.equal(ra[0].token, token);
  assert.equal(ra[0].reason, "unsafe", "内部因由 timeout 按勘误枚举映射为 unsafe 上线");
  assert.equal(ra[0].source, "snowtale", "发给 FrostRink 的 abort source 是对端 snowtale");
  assert.deepEqual(Object.keys(ra[0]).sort(), ["__raxTheme", "dir", "generation", "instance", "kind", "reason", "seq", "source", "token", "type", "version"], "abort 恰 11 键（多 reason）");
  assert.equal(sa[0].source, "frostrink", "发给 SnowTale 的 abort source 是对端 frostrink");
  assert.equal(sa[0].reason, "unsafe");
  assert.equal(h.world.timers.size, 0);
  /* 不重试风暴：abort 后没有新 transferReady 就没有新 offer（拨时间／送别的帧都不触发） */
  h.world.advance(10000);
  assert.equal(linkTo(h, "snowtale", "transferOffer").length, 1, "abort 后不自动重试");
  h.world.advance(300);
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 2);
  assert.equal(linkTo(h, "snowtale", "transferOffer").length, 1);
  h.world.advance(300);
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 3);
  assert.equal(linkTo(h, "snowtale", "transferOffer").length, 2, "下一个 transferReady 重新武装");
  h.session.dispose();
});

test("transferRejected：不 abort、清在途、闩住到下一个 transferReady（不重试风暴）", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 1);
  const token = linkTo(h, "snowtale", "transferOffer")[0].token;
  h.world.advance(300);
  report(h, "snowtale", "transferRejected", { token, reason: "no_idle" }, 1);
  assert.equal(linkTo(h, "frostrink", "transferAbort").length, 0, "拒绝不产生 abort（替身从未准备）");
  assert.equal(h.world.timers.size, 0, "在途撤表");
  h.world.advance(10000);
  assert.equal(linkTo(h, "snowtale", "transferOffer").length, 1, "拒绝后不自动再 offer");
  h.world.advance(300);
  report(h, "snowtale", "transferAccepted", { token, species: "penguin" }, 2);
  assert.equal(linkTo(h, "frostrink", "transferPrepare").length, 0, "旧 token 迟到帧被忽略");
  h.world.advance(300);
  report(h, "frostrink", "transferReady", { scene: "penguins" }, 2);
  assert.equal(linkTo(h, "snowtale", "transferOffer").length, 2, "下一个 transferReady 才再 offer");
  h.session.dispose();
});

test("thawing／waiting 边沿与 transferClosed（切场）中止在途交接；先 waiting 相广播、abort 先接收方", () => {
  for (const edge of ["thawing", "waiting", "closed"]) {
    const h = makeHarness();
    mountInOrder(h, ["frostrink", "snowtale"]);
    readyOf(h, "frostrink", { link: 1 });
    readyOf(h, "snowtale", { link: 1 });
    report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
    h.world.advance(300);
    report(h, "frostrink", "transferReady", { scene: "penguins" }, 2);
    const token = linkTo(h, "snowtale", "transferOffer")[0].token;
    h.world.advance(300);
    report(h, "snowtale", "transferAccepted", { token, species: "penguin" }, 1);
    h.world.advance(300);
    report(h, "frostrink", "transferPrepared", { token }, 3);
    assert.equal(linkTo(h, "snowtale", "transferHide").length, 1, "prepared 后 Core 向源方发 hide（停在 hide 步）");
    h.world.advance(300);
    if (edge === "closed") report(h, "frostrink", "transferClosed", { scene: "penguins" }, 4);
    else report(h, "frostrink", "rinkPhase", { phase: edge }, 4);
    const ra = linkTo(h, "frostrink", "transferAbort"), sa = linkTo(h, "snowtale", "transferAbort");
    assert.equal(ra.length, 1, edge + ": 接收方收到 abort");
    assert.equal(sa.length, 1, edge + ": 源方收到 abort");
    assert.ok(h.world.posted.indexOf(ra[0]) < h.world.posted.indexOf(sa[0]), edge + ": abort 先接收方");
    assert.equal(ra[0].source, "snowtale", edge + ": 发给接收方的 abort source 是 snowtale");
    assert.equal(sa[0].source, "frostrink", edge + ": 发给源方的 abort source 是 frostrink");
    assert.equal(ra[0].reason, "scene_changed", edge + ": 解冻边沿／切场的内部因由映射为 scene_changed 上线");
    if (edge !== "closed") {
      const ph = linkTo(h, "snowtale", "rinkPhase");
      assert.equal(ph[ph.length - 1].phase, edge, edge + ": 相位边沿照常转发");
      assert.ok(h.world.posted.indexOf(ph[ph.length - 1]) < h.world.posted.indexOf(ra[0]), "waiting／thawing 相广播先于 abort");
    }
    assert.equal(h.world.timers.size, 0, edge + ": 在途撤表");
    /* 幂等：同一 token 的迟到 hidden／重复帧不再 commit／abort */
    h.world.advance(300);
    report(h, "snowtale", "transferHidden", { token }, 3);
    assert.equal(linkTo(h, "frostrink", "transferCommit").length, 0, "abort 后迟到的 hidden 不触发 commit");
    assert.equal(linkTo(h, "frostrink", "transferAbort").length, 1, "同一 token 不重复 abort");
    h.session.dispose();
  }
});

test("任一方 dispose／fault／suspend／degraded → 对在途交接 abort（对端收，已销毁方不收）；frostrink 销毁／降级同时撤相位", () => {
  for (const party of ["snowtale", "frostrink"]) {
    for (const how of ["fault", "suspend", "degraded"]) {
      const h = makeHarness();
      mountInOrder(h, ["frostrink", "snowtale"]);
      readyOf(h, "frostrink", { link: 1 });
      readyOf(h, "snowtale", { link: 1 });
      report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
      h.world.advance(300);
      report(h, "frostrink", "transferReady", { scene: "penguins" }, 2);
      const token = linkTo(h, "snowtale", "transferOffer")[0].token;
      h.world.advance(300);
      report(h, "snowtale", "transferAccepted", { token, species: "penguin" }, 1);
      if (how === "fault") h.world.receive({ __raxTheme: IDS[party].nonce, dir: "pkg", instance: IDS[party].id, type: "fault", code: "runtime_error" });
      else h.world.receive({ __raxTheme: IDS[party].nonce, dir: "pkg", instance: IDS[party].id, type: "status", phase: how === "suspend" ? "suspended" : how });
      const other = party === "snowtale" ? "frostrink" : "snowtale";
      const oa = linkTo(h, other, "transferAbort"), pa = linkTo(h, party, "transferAbort");
      assert.equal(oa.length, 1, party + " " + how + ": 对端收到 abort");
      assert.equal(oa[0].reason, "disabled", party + " " + how + ": 销毁／挂起／降级的内部因由映射为 disabled 上线");
      assert.equal(oa[0].source, party === "snowtale" ? "snowtale" : "frostrink", party + " " + how + ": abort 帧带对端为 source");
      assert.equal(pa.length, how === "fault" ? 0 : 1, party + " " + how + ": 挂起／降级方仍在场也收 abort；销毁方不收");
      assert.equal(h.world.timers.size, 0);
      if (party === "frostrink") {
        const w = linkTo(h, "snowtale", "rinkPhase");
        assert.equal(w[w.length - 1].phase, "waiting", "frostrink（相位源）" + (how === "degraded" ? "降级" : "销毁") + "同时向消费者撤相");
      }
      h.session.dispose();
    }
  }
});

test("v1.1.1 任一方主动中止：transferAbort 报告 → 另一方收到 abort（发起方无回声、幂等、闩住到下一个 transferReady）", () => {
  for (const party of ["snowtale", "frostrink"]) {
    const h = makeHarness();
    mountInOrder(h, ["frostrink", "snowtale"]);
    readyOf(h, "frostrink", { link: 1 });
    readyOf(h, "snowtale", { link: 1 });
    report(h, "frostrink", "transferReady", { scene: "penguins" }, 1);
    const token = linkTo(h, "snowtale", "transferOffer")[0].token;
    h.world.advance(300);
    report(h, "snowtale", "transferAccepted", { token, species: "penguin" }, 1);
    h.world.advance(300);
    report(h, "frostrink", "transferPrepared", { token }, 2);   /* 停在 hide 步：替身已备、企鹅未隐藏 */
    h.world.advance(300);
    const other = party === "snowtale" ? "frostrink" : "snowtale";
    report(h, party, "transferAbort", { token, reason: "dragging" }, party === "snowtale" ? 2 : 3);
    const oa = linkTo(h, other, "transferAbort"), pa = linkTo(h, party, "transferAbort");
    assert.equal(oa.length, 1, party + " 主动中止：另一方收到 abort");
    assert.equal(oa[0].token, token);
    assert.equal(oa[0].reason, "dragging", "报告 reason 已过枚举校验，转发原样不映射");
    assert.equal(oa[0].source, other === "snowtale" ? "frostrink" : "snowtale", party + " 主动中止：转发帧 source 是对端");
    assert.deepEqual(Object.keys(oa[0]).sort(), ["__raxTheme", "dir", "generation", "instance", "kind", "reason", "seq", "source", "token", "type", "version"], "转发 abort 恰 11 键");
    assert.equal(pa.length, 0, party + " 主动中止：发起方不收回声");
    assert.equal(h.world.timers.size, 0, "在途撤表");
    /* 幂等：已结束 token 的迟到帧忽略、不重复 abort */
    h.world.advance(300);
    report(h, "snowtale", "transferHidden", { token }, 3);
    assert.equal(linkTo(h, "frostrink", "transferCommit").length, 0, "已结束 token 的迟到 hidden 不触发 commit");
    assert.equal(linkTo(h, other, "transferAbort").length, 1, "同一 token 不重复 abort");
    /* 主动中止同样闩住：下一个 transferReady 才再 offer */
    h.world.advance(300);
    report(h, "frostrink", "transferReady", { scene: "penguins" }, 4);
    assert.equal(linkTo(h, "snowtale", "transferOffer").length, 2, "主动中止后下一个 transferReady 重新武装");
    h.session.dispose();
  }
  { /* 接收方在途 transferClosed → 源方收到 abort（v1.1.1 明示方向） */
    const h = makeHarness();
    mountInOrder(h, ["frostrink", "snowtale"]);
    readyOf(h, "frostrink", { link: 1 });
    readyOf(h, "snowtale", { link: 1 });
    report(h, "frostrink", "transferReady", { scene: "penguins" }, 1);
    const token = linkTo(h, "snowtale", "transferOffer")[0].token;
    h.world.advance(300);
    report(h, "snowtale", "transferAccepted", { token, species: "penguin" }, 1);
    h.world.advance(300);
    report(h, "frostrink", "transferPrepared", { token }, 2);
    h.world.advance(300);
    report(h, "frostrink", "transferClosed", { scene: "penguins" }, 3);
    const sa = linkTo(h, "snowtale", "transferAbort");
    assert.equal(sa.length, 1, "接收方在途 Closed：源方收到 abort");
    assert.equal(sa[0].token, token);
    h.session.dispose();
  }
});

test("weatherSummary 路由：snowtale 唯一源、载荷枚举严校、转发恰 12 键且只投 caps.weather 的 live", () => {
  const h = makeHarness();
  mountInOrder(h, ["snowtale", "frostrink", "obsidian"]);
  readyOf(h, "snowtale", { link: 1 });
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "obsidian", { link: 1, weather: 1 });
  const bad = (frame) => h.world.receive(Object.assign({ __raxTheme: IDS.snowtale.nonce, dir: "pkg", instance: IDS.snowtale.id, type: "linkReport" }, frame));
  report(h, "obsidian", "weatherSummary", { scene: "storm", wind: 0.5, light: "cool" }, 1);
  report(h, "frostrink", "weatherSummary", { scene: "storm", wind: 0.5, light: "cool" }, 1);
  bad({ version: 1, generation: 1, seq: 1, kind: "weatherSummary", scene: "monsoon", wind: 0.5, light: "cool" });
  bad({ version: 1, generation: 1, seq: 1, kind: "weatherSummary", scene: "storm", wind: 1.5, light: "cool" });
  bad({ version: 1, generation: 1, seq: 1, kind: "weatherSummary", scene: "storm", wind: -1.5, light: "cool" });
  bad({ version: 1, generation: 1, seq: 1, kind: "weatherSummary", scene: "storm", wind: "calm", light: "cool" });
  bad({ version: 1, generation: 1, seq: 1, kind: "weatherSummary", scene: "storm", wind: 0.5, light: "neon" });
  bad({ version: 1, generation: 1, seq: 1, kind: "weatherSummary", scene: "storm", wind: 0.5, light: "cool", extra: 1 });
  assert.equal(h.session.drops().linkDrops, 8, "来源不符×2＋坏 scene／wind 越界×2／wind 非数／坏 light／多键各计一次");
  assert.equal(linkTo(h, "obsidian").length, 0, "坏帧零转发");
  report(h, "snowtale", "weatherSummary", { scene: "storm", wind: -0.25, light: "aurora" }, 2);
  const wx = linkTo(h, "obsidian", "weatherSummary");
  assert.equal(wx.length, 1, "合法帧恰转发一次");
  assert.deepEqual(wx[0], { __raxTheme: IDS.obsidian.nonce, dir: "host", instance: IDS.obsidian.id, type: "link", version: 1, generation: 1, seq: 1, source: "snowtale", kind: "weatherSummary", scene: "storm", wind: -0.25, light: "aurora" }, "恰 12 键（信封 4＋version/generation/seq/source/kind/scene/wind/light）");
  assert.equal(linkTo(h, "frostrink").length, 0, "无 caps.weather 的 live 不收（frostrink 只声明 link）");
  assert.equal(linkTo(h, "snowtale", "weatherSummary").length, 0, "来源不收自己的天气");
  h.session.dispose();
});

test("weatherSummary 2Hz 独立门：500ms 内第二帧丢弃计数、过门恢复（wind ±1 边界合法）；与 rinkPhase 4Hz 桶互不占位", () => {
  const h = makeHarness();
  mountInOrder(h, ["snowtale", "frostrink", "obsidian"]);
  readyOf(h, "snowtale", { link: 1 });
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "obsidian", { link: 1, weather: 1 });
  report(h, "snowtale", "weatherSummary", { scene: "first", wind: 0, light: "warm" }, 1);
  assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 1);
  report(h, "frostrink", "rinkPhase", { phase: "freezing" }, 1);
  assert.equal(linkTo(h, "obsidian", "rinkPhase").length, 1, "rinkPhase 走自己的 4Hz 桶照常转发");
  report(h, "snowtale", "weatherSummary", { scene: "light", wind: 0.1, light: "cool" }, 2);
  assert.equal(h.session.drops().linkDrops, 1, "同刻第二帧：丢弃计数（夹着的 rinkPhase 不重置天气桶）");
  assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 1, "超速天气帧不转发");
  h.world.advance(500);
  report(h, "snowtale", "weatherSummary", { scene: "light", wind: 1, light: "cool" }, 3);
  let wx = linkTo(h, "obsidian", "weatherSummary");
  assert.equal(wx.length, 2, "过 500ms 门恢复转发");
  assert.equal(wx[1].wind, 1, "wind 边界值 1 合法");
  h.world.advance(500);
  report(h, "snowtale", "weatherSummary", { scene: "holiday", wind: -1, light: "holiday" }, 4);
  wx = linkTo(h, "obsidian", "weatherSummary");
  assert.equal(wx.length, 3, "再次过门");
  assert.equal(wx[2].wind, -1, "wind 边界值 −1 合法");
  h.session.dispose();
});

test("weatherSummary 三元器件去重：同三元组过门也不重发、不计数；任一分量变化才转发", () => {
  const h = makeHarness();
  mountInOrder(h, ["snowtale", "obsidian"]);
  readyOf(h, "snowtale", { link: 1 });
  readyOf(h, "obsidian", { link: 1, weather: 1 });
  report(h, "snowtale", "weatherSummary", { scene: "storm", wind: 0.5, light: "cool" }, 1);
  assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 1);
  h.world.advance(500);
  report(h, "snowtale", "weatherSummary", { scene: "storm", wind: 0.5, light: "cool" }, 2);
  assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 1, "同三元组过门也不重发");
  assert.equal(h.session.drops().linkDrops, 0, "去重是合法帧：不计数");
  h.world.advance(500);
  report(h, "snowtale", "weatherSummary", { scene: "storm", wind: 0.6, light: "cool" }, 3);
  assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 2, "wind 变化才转发");
  h.world.advance(500);
  report(h, "snowtale", "weatherSummary", { scene: "storm", wind: 0.6, light: "warm" }, 4);
  assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 3, "light 变化才转发");
  h.session.dispose();
});

test("weatherSummary 晚加入：caps.weather 协商后回放当前快照一次；无缓存不回放；无 caps.weather 不回放", () => {
  const h = makeHarness();
  mountInOrder(h, ["snowtale"]);
  readyOf(h, "snowtale", { link: 1 });
  report(h, "snowtale", "weatherSummary", { scene: "aurora", wind: -1, light: "aurora" }, 1);
  mountInOrder(h, ["snowtale", "obsidian"]);
  readyOf(h, "obsidian", { link: 1, weather: 1 });
  const late = linkTo(h, "obsidian", "weatherSummary");
  assert.equal(late.length, 1, "晚加入立即回放当前快照一次");
  assert.deepEqual({ scene: late[0].scene, wind: late[0].wind, light: late[0].light, source: late[0].source }, { scene: "aurora", wind: -1, light: "aurora", source: "snowtale" });
  h.session.dispose();

  const h2 = makeHarness();
  mountInOrder(h2, ["snowtale"]);
  readyOf(h2, "snowtale", { link: 1 });
  mountInOrder(h2, ["snowtale", "obsidian"]);
  readyOf(h2, "obsidian", { link: 1, weather: 1 });
  assert.equal(linkTo(h2, "obsidian", "weatherSummary").length, 0, "无缓存：不回放");
  h2.session.dispose();
});

test("weatherSummary 撤销：snowtale fault／suspend／degraded 或偏好关 → 消费者恰收一次 clear／0／neutral 并清缓存（晚加入不回放）；degraded 后恢复产出照常转发", () => {
  for (const how of ["fault", "suspend", "degraded", "prefOff"]) {
    const h = makeHarness();
    mountInOrder(h, ["snowtale", "obsidian", "frostrink"]);
    readyOf(h, "snowtale", { link: 1 });
    readyOf(h, "obsidian", { link: 1, weather: 1 });
    report(h, "snowtale", "weatherSummary", { scene: "storm", wind: -0.5, light: "cool" }, 1);
    assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 1);
    if (how === "fault") h.world.receive({ __raxTheme: IDS.snowtale.nonce, dir: "pkg", instance: IDS.snowtale.id, type: "fault", code: "runtime_error" });
    else if (how === "suspend" || how === "degraded") h.world.receive({ __raxTheme: IDS.snowtale.nonce, dir: "pkg", instance: IDS.snowtale.id, type: "status", phase: how === "suspend" ? "suspended" : "degraded" });
    else { h.pref.link = false; h.session.policyChanged(); }
    const wx = linkTo(h, "obsidian", "weatherSummary");
    assert.equal(wx.length, 2, how + ": 消费者恰收一次撤销");
    assert.deepEqual({ scene: wx[1].scene, wind: wx[1].wind, light: wx[1].light, source: wx[1].source }, { scene: "clear", wind: 0, light: "neutral", source: "snowtale" }, how + ": 撤销元组 clear／0／neutral");
    /* 缓存已清：晚加入的 caps.weather 实例不回放旧快照 */
    readyOf(h, "frostrink", { link: 1, weather: 1 });
    assert.equal(linkTo(h, "frostrink", "weatherSummary").length, 0, how + ": 缓存已清，晚加入不回放");
    if (how === "degraded") {
      h.world.advance(500);
      report(h, "snowtale", "weatherSummary", { scene: "clear", wind: 0, light: "neutral" }, 2);
      assert.equal(linkTo(h, "obsidian", "weatherSummary").length, 3, "撤销后来源恢复产出：新快照照常转发");
    }
    h.session.dispose();
  }
});

test("discardEdit：面板取消／关闭／换主题后陈旧草稿作废——applySettingsEdit 返回 false 且不发 theme-apply", () => {
  const h = makeHarness();
  mountInOrder(h, ["frostrink", "obsidian"]);
  readyOf(h, "frostrink", null);
  readyOf(h, "obsidian", null);
  const applies = () => h.client.requests.filter((r) => r.action === "theme-apply").length;
  const editFrame = (theme, settings) => h.world.receive({ __raxTheme: IDS[theme].nonce, dir: "pkg", instance: IDS[theme].id, type: "edit", settings, valid: true });
  editFrame("frostrink", { keep: 1 });
  assert.equal(h.raw.applySettingsEdit(), true, "有效草稿可提交");
  assert.equal(applies(), 1, "theme-apply 恰发出一次");
  assert.equal(h.raw.applySettingsEdit(), false, "消费后草稿清空：重复提交 false");
  editFrame("frostrink", { keep: 2 });
  h.raw.discardEdit("frostrink");
  assert.equal(h.raw.applySettingsEdit(), false, "discardEdit(themeId) 后 false");
  assert.equal(applies(), 1, "discard 后不发 theme-apply");
  editFrame("frostrink", { keep: 3 });
  h.raw.closeSettings();
  assert.equal(h.raw.applySettingsEdit(), false, "面板关闭后陈旧草稿不可提交");
  assert.equal(applies(), 1);
  editFrame("frostrink", { keep: 4 });
  h.raw.openSettings(mkEl(), "obsidian");
  assert.equal(h.raw.applySettingsEdit(), false, "换主题开面板：旧主题草稿作废");
  assert.equal(applies(), 1);
  editFrame("obsidian", { other: 1 });
  h.raw.openSettings(mkEl(), "obsidian");
  assert.equal(h.raw.applySettingsEdit(), true, "同主题重开面板不误删在途草稿");
  assert.equal(applies(), 2);
  editFrame("obsidian", { other: 2 });
  h.raw.discardEdit();
  assert.equal(h.raw.applySettingsEdit(), false, "无参 discardEdit 清全部");
  assert.equal(applies(), 2);
  h.session.dispose();
});

test("link 偏好关：启动即关全部丢弃计数；中途关（policyChanged／storage 事件）发一次 waiting、abort 在途、停转发", () => {
  const h = makeHarness({ pref: { mode: "auto", link: false } });
  mountInOrder(h, ["frostrink", "snowtale"]);
  readyOf(h, "frostrink", { link: 1 });
  readyOf(h, "snowtale", { link: 1 });
  report(h, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
  assert.equal(h.session.drops().linkDrops, 1, "偏好关：报告丢弃计数");
  assert.equal(h.world.posted.filter((m) => m.type === "link").length, 0, "偏好关：零 link 帧");
  h.session.dispose();

  const h2 = makeHarness();
  mountInOrder(h2, ["frostrink", "snowtale"]);
  readyOf(h2, "frostrink", { link: 1 });
  readyOf(h2, "snowtale", { link: 1 });
  report(h2, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
  h2.world.advance(300);
  report(h2, "frostrink", "transferReady", { scene: "penguins" }, 2);
  const token = linkTo(h2, "snowtale", "transferOffer")[0].token;
  h2.pref.link = false;
  h2.session.policyChanged();
  const frames = h2.world.posted.filter((m) => m.type === "link");
  assert.equal(frames.filter((m) => m.kind === "rinkPhase" && m.phase === "waiting" && m.instance === IDS.snowtale.id).length, 1, "中途关：消费者收一次 waiting");
  assert.equal(frames.filter((m) => m.kind === "rinkPhase" && m.phase === "waiting" && m.instance === IDS.frostrink.id).length, 1, "仍在场的 frostrink（caps.link）同收 waiting");
  const ra = frames.filter((m) => m.kind === "transferAbort" && m.instance === IDS.frostrink.id);
  const sa = frames.filter((m) => m.kind === "transferAbort" && m.instance === IDS.snowtale.id);
  assert.equal(ra.length, 1, "在途交接中止（接收方先）");
  assert.ok(h2.world.posted.indexOf(ra[0]) < h2.world.posted.indexOf(sa[0]));
  assert.equal(ra[0].token, token);
  h2.world.advance(300);
  report(h2, "frostrink", "rinkPhase", { phase: "freezing" }, 3);
  assert.equal(h2.session.drops().linkDrops, 1, "关后报告丢弃计数");
  assert.equal(frames.length, 6, "此后零新增（frozen 广播＋offer＋waiting×2＋abort×2）");
  h2.session.dispose();

  const h3 = makeHarness();
  mountInOrder(h3, ["frostrink", "snowtale"]);
  readyOf(h3, "frostrink", { link: 1 });
  readyOf(h3, "snowtale", { link: 1 });
  report(h3, "frostrink", "rinkPhase", { phase: "frozen" }, 1);
  h3.pref.link = false;
  assert.equal(h3.world.fire("storage", { key: "zusage3.themeLink" }), true, "storage 监听在位");
  assert.equal(linkTo(h3, "snowtale", "rinkPhase").filter((m) => m.phase === "waiting").length, 1, "storage（zusage3.themeLink）触发同一撤回");
  h3.session.dispose();
});
