"use strict";
/* SnowFX 4.1 协议对账：Core ai 快照与离散事件（05-theme-session，喂拍在 08 分片 updateLive）＋
 * 包侧 event／env.ai 校验（20-scene-host／07-document）。兼容矩阵（工作包裁决）：
 * 新 Core＋旧包＝旧契约（env 不带 ai、event 不投递）；新 Core＋新包（ready 版本 ≥1.3.0）＝完整；
 * 旧 Core＋新包＝ai 缺失中性。速度 ≤4Hz 合并、3s 无样本回归 null（视觉钳制 0..2000）；
 * 风险只传 normal/warn/critical/unknown 枚举（阈值沿用条面五档 crit≥90／high≥80 边界）；
 * 事件 kind 白名单＋按类冷却（success 30s／error 10s／inputPulse 5Hz）＋单调 seq。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));
const pack = require("./helpers/theme-pack-load.cjs");

const CTX_FILES = ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"];

function docV2(overrides) {
  const base = { schemaVersion: 3, revision: 1, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.3.0", digest: "d1" } }, previousLocks: {},
    runtime: { quality: "adaptive" }, settings: {} };
  return Object.assign(base, overrides);
}

function clientStub(doc) {
  const api = { requests: [], subs: [], current: doc };
  api.snapshot = () => api.current && JSON.parse(JSON.stringify(api.current));
  api.subscribe = (fn) => { api.subs.push(fn); return () => { const i = api.subs.indexOf(fn); if (i >= 0) api.subs.splice(i, 1); }; };
  api.onEvent = () => () => {};
  api.request = (action, payload, done) => { api.requests.push({ action, payload, done }); return "r" + api.requests.length; };
  api.lang = () => "zh";
  api.tokens = () => ({ scene: {}, color: {} });
  return api;
}

function makeClock() { let t = 100000; return { now: () => t, advance: (ms) => { t += ms; } }; }

function coreHarness(opts = {}) {
  const clock = opts.clock || makeClock();
  const ctx = vm.createContext({ setTimeout, clearTimeout });
  for (const name of CTX_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
  const client = clientStub(docV2());
  const world = dom.sessionWorld();
  /* 虚拟时钟定时器：sessionWorld 的桩是排队制（flushTimers 无视时延），这里换成按注入时钟到点的
   * 调度器，4Hz 尾随／3s 过期／150ms env 去抖才可能分开验证。必须在建会话之前替换（会话捕获 on）。 */
  let timerSeq = 0;
  const pending = new Map();
  world.window.setTimeout = (fn, ms) => { const id = ++timerSeq; pending.set(id, { fn, at: clock.now() + (ms || 0) }); return id; };
  world.window.clearTimeout = (id) => { pending.delete(id); };
  world.flushUntil = (t) => {
    for (;;) {
      let best = null;
      for (const e of pending.values()) if (e.at <= t && (best === null || e.at < best.at)) best = e.at;
      if (best === null) break;
      for (const [id, e] of Array.from(pending)) if (e.at === best) { pending.delete(id); e.fn(); }
    }
  };
  ctx.zuThemeEnvAcquire = () => ({ ok: true, token: { owner: "t" } });
  ctx.zuThemeEnvRelease = () => true;
  const raw = ctx.zuThemeCreateSession({ client, document: world.document, window: world.window, generation: 7,
    crypto: {}, lang: "zh", statistics: { record() {}, query() {} }, now: clock.now, aiTtlMs: opts.aiTtlMs });
  const session = {
    status: () => JSON.parse(JSON.stringify(raw.status())),
    workChanged: raw.workChanged, aiUpdate: raw.aiUpdate, themeEvent: raw.themeEvent, dispose: raw.dispose,
  };
  /* 载入一个实例（theme-load 回执 → mount/hello 出站），并让包按版本回 ready。 */
  function load(version) {
    const req = client.requests.find((r) => r.action === "theme-load");
    const instance = "a".repeat(32), nonce = "b".repeat(32);
    req.done({ ok: true, instance, nonce, lockDigest: "digest-0", version: "1.3.0" });
    /* Theme 2.1（IF §2）：Core 精确校验 ready——hostApi 必须 ===1，缺了整帧按坏载荷丢弃、不协商。 */
    world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "ready", hostApi: 1, version });
    return { instance, nonce };
  }
  const envFrames = () => world.posted.filter((m) => m.type === "env");
  const eventFrames = () => world.posted.filter((m) => m.type === "event");
  const lastAi = () => { const e = envFrames()[envFrames().length - 1]; return e && e.ai ? JSON.parse(JSON.stringify(e.ai)) : null; };
  return { clock, ctx, client, world, session, load, envFrames, eventFrames, lastAi };
}

/* 把虚拟时钟推进到当下，冲掉所有到点定时器（aiPace／过期／env 去抖可能链式排程）。 */
function settle(h) { h.world.flushUntil(h.clock.now()); }

test("mount 载荷保持旧契约三键；ready 版本 <1.3.0（旧包）永远不收 ai 与 event", () => {
  const h = coreHarness();
  const req = h.client.requests.find((r) => r.action === "theme-load");
  const instance = "a".repeat(32), nonce = "b".repeat(32);
  req.done({ ok: true, instance, nonce, lockDigest: "digest-0", version: "1.3.0" });
  const mount = h.world.posted.find((m) => m.type === "mount");
  assert.deepEqual(JSON.parse(JSON.stringify(mount.env)), { busy: false, mobile: false, panelOpen: false }, "mount 的 env 是旧契约三键（包版本在 ready 才可知，ai 缺失即中性）");
  h.world.receive({ __raxTheme: nonce, dir: "pkg", instance, type: "ready", hostApi: 1, version: "1.2.9" });
  assert.equal(h.envFrames().length, 0, "旧包 ready 不触发带 ai 的补发");
  h.session.aiUpdate({ tps: 120, phase: "generating", contextPct: 95, quotaPct: 30 });
  settle(h);
  for (const e of h.envFrames()) assert.equal(e.ai, undefined, "旧包实例的 env 一律不带 ai（新 Core＋旧包＝旧契约）");
  assert.equal(h.session.themeEvent("success"), true, "事件被接受（冷却与 seq 记账照常）");
  settle(h);
  assert.equal(h.eventFrames().length, 0, "event 不投给旧包实例");
});

test("ready 版本 ≥1.3.0：env 立即附带中性 ai；忙闲与喂拍按枚举归一", () => {
  const h = coreHarness({ aiTtlMs: 1e12 });   /* 过期另测：桩定时器没有虚拟时钟，这里把 TTL 拉到不触发 */
  h.load("1.3.0");
  assert.equal(h.envFrames().length, 1, "新包 ready 后补发一次 env");
  assert.deepEqual(h.lastAi(), { version: 1, phase: "idle", speedTps: null, contextRisk: "unknown", quotaRisk: "unknown" }, "默认中性");
  h.session.workChanged(true);
  h.clock.advance(200);   /* env 变化走 150ms 去抖 */
  settle(h);
  assert.equal(h.lastAi().phase, "unknown", "忙而无任何提示＝unknown（中性，不猜）");
  h.session.aiUpdate({ tps: 120, phase: "thinking", contextPct: 82, quotaPct: 91 });
  settle(h);
  assert.deepEqual(h.lastAi(), { version: 1, phase: "thinking", speedTps: 120, contextRisk: "warn", quotaRisk: "critical" });
  h.session.aiUpdate({ tps: 1, phase: "tool", contextPct: 90, quotaPct: 5 });
  h.clock.advance(250);
  settle(h);
  assert.deepEqual(h.lastAi(), { version: 1, phase: "tool", speedTps: 1, contextRisk: "critical", quotaRisk: "normal" });
  h.session.workChanged(false);
  h.clock.advance(200);
  settle(h);
  assert.equal(h.lastAi().phase, "idle", "不忙即 idle");
  h.session.workChanged(true);
  h.clock.advance(200);
  settle(h);
  assert.equal(h.lastAi().phase, "tool", "忙时恢复粘性提示（空闲不清 hint，下一拍喂拍自然刷新）");
});

test("速度 ≤4Hz 合并、视觉钳制 0..2000、畸形样本不收", () => {
  const h = coreHarness({ aiTtlMs: 1e12 });
  h.load("1.3.0");
  const envCount = () => h.envFrames().length;
  h.session.aiUpdate({ tps: 100 });
  settle(h);
  assert.equal(h.lastAi().speedTps, 100);
  const n0 = envCount();
  h.clock.advance(100);   /* 距上次发送 100ms < 250ms：只排尾随定时器，不立即发 */
  h.session.aiUpdate({ tps: 220 });
  h.clock.advance(200);   /* 冲过尾随定时器的到点时刻 */
  settle(h);
  assert.equal(envCount(), n0 + 1, "合并成一次尾随广播");
  assert.equal(h.lastAi().speedTps, 220);
  h.clock.advance(250);
  h.session.aiUpdate({ tps: 300 });
  settle(h);
  assert.equal(envCount(), n0 + 2, "间隔够长立即发");
  assert.equal(h.lastAi().speedTps, 300);
  h.clock.advance(250);
  h.session.aiUpdate({ tps: 5000 });
  settle(h);
  assert.equal(h.lastAi().speedTps, 2000, "超上限仅视觉钳制");
  h.clock.advance(250);
  h.session.aiUpdate({ tps: -3 });
  settle(h);
  assert.equal(h.lastAi().speedTps, 0, "负值钳到 0");
  h.clock.advance(250);
  h.session.aiUpdate({ tps: "x" });
  settle(h);
  assert.equal(h.lastAi().speedTps, 0, "字符串不是样本（不更新也不清零）");
  h.clock.advance(250);
  h.session.aiUpdate({ tps: NaN });
  settle(h);
  assert.equal(h.lastAi().speedTps, 0, "NaN 不是有限数");
  assert.equal(envCount(), n0 + 4, "无效样本不触发广播（220／300／5000／-3 各一次）");
});

test("速度过期：TTL 内无新样本回归 null 并补一次广播（过期定时器随样本重臂）", () => {
  const h = coreHarness({ aiTtlMs: 40 });
  h.load("1.3.0");
  h.session.aiUpdate({ tps: 42 });
  settle(h);
  assert.equal(h.lastAi().speedTps, 42, "TTL 内保持样本值");
  h.clock.advance(41);
  settle(h);   /* 过期定时器到点：归 null 并排尾随补发 */
  h.clock.advance(300);
  settle(h);
  assert.equal(h.lastAi().speedTps, null, "无新样本过期回归 null");
});

test("事件：kind 白名单、seq 单调安全整数、success 30s／error 10s／inputPulse 5Hz 冷却、载荷最小", () => {
  const h = coreHarness();
  h.load("1.3.0");
  assert.equal(h.session.themeEvent("bogus"), false, "kind 不在表内拒收");
  assert.equal(h.session.themeEvent("success"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(h.eventFrames()[0])),
    { __raxTheme: "b".repeat(32), dir: "host", instance: "a".repeat(32), type: "event", version: 1, generation: 7, seq: 1, kind: "success" }, "载荷只有信封＋版本/代际/seq/kind");
  assert.equal(h.session.themeEvent("success"), false, "30s 冷却内不再发");
  h.clock.advance(29999);
  assert.equal(h.session.themeEvent("success"), false, "冷却按注入时钟计");
  h.clock.advance(2);
  assert.equal(h.session.themeEvent("success"), true, "冷却过后可再发");
  assert.equal(h.session.themeEvent("error"), true, "不同类各有冷却");
  assert.equal(h.session.themeEvent("error"), false, "10s 冷却内不再发");
  h.clock.advance(10001);
  assert.equal(h.session.themeEvent("error"), true);
  assert.equal(h.session.themeEvent("inputPulse"), true);
  assert.equal(h.session.themeEvent("inputPulse"), false, "输入脉冲 200ms 间隔（≤5Hz）");
  h.clock.advance(200);
  assert.equal(h.session.themeEvent("inputPulse"), true);
  assert.equal(h.session.themeEvent("submitPulse"), true, "提交脉冲无冷却（边沿驱动）");
  assert.equal(h.session.themeEvent("retry"), true, "重试横幅无冷却（边沿驱动）");
  const seqs = h.eventFrames().map((m) => m.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8], "seq 全会话单调递增安全整数");
});

test("dispose 后不再接受：aiUpdate/themeEvent 静默，无任何出站消息", () => {
  const h = coreHarness();
  h.load("1.3.0");
  h.session.dispose();
  assert.equal(h.session.themeEvent("success"), false);
  h.session.aiUpdate({ tps: 100 });
  const before = h.world.posted.length;
  settle(h);
  assert.equal(h.world.posted.length, before, "dispose 后无出站消息");
});

/* ---------- 包侧：type "event" 与 env.ai 的校验（20-scene-host／07-document） ---------- */

const FAILING_PIXI = { Application: class { async init() { throw new Error("no webgl"); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: "none" }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };

function packHarness() {
  const domStubs = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: domStubs.win, document: domStubs.doc, performance: domStubs.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  const instance = pack.activatePack(exports, domStubs, { post: (m) => sent.push(m) });
  const id = "1".repeat(32), nonce = "2".repeat(32);
  instance.handle({ __raxTheme: nonce, dir: "host", instance: id, type: "mount", mode: "live", generation: 3, layer: domStubs.makeLayer(), settings: pack.packDefaults(), runtime: { quality: "adaptive" }, env: { busy: false, mobile: false, panelOpen: false } });
  const diag = () => JSON.parse(JSON.stringify(domStubs.win.__raxThemeDiag()));
  function event(seq, kind, generation) {
    return instance.handle({ __raxTheme: nonce, dir: "host", instance: id, type: "event", version: 1, generation: generation === undefined ? 3 : generation, seq, kind });
  }
  function env(ai) {
    return instance.handle(Object.assign({ __raxTheme: nonce, dir: "host", instance: id, type: "env", busy: false, mobile: false, panelOpen: false }, ai !== undefined ? { ai } : {}));
  }
  return { dom: domStubs, instance, diag, event, env, id, nonce };
}

test("包侧 event 校验：代际＝当前代、seq 单调、kind 白名单、畸形载荷分桶计数；dispose 后拒收", () => {
  const h = packHarness();
  assert.equal(h.diag().events.last, null, "初始化快照没有可重播的事件");
  assert.equal(h.event(1, "success"), true, "信封合法即收悉");
  assert.deepEqual(h.diag().events.counts, { success: 1 });
  assert.equal(h.diag().events.last.kind, "success");
  assert.deepEqual(h.diag().eventDrops, { stale: 0, seq: 0, shape: 0 });
  assert.equal(h.event(2, "error"), true, "seq 仍须单调（与 kind 无关）");
  assert.equal(h.event(2, "retry"), true, "重复 seq 收悉但丢弃：不重复进入会话");
  assert.equal(h.diag().eventDrops.seq, 1, "重复 seq 计数");
  assert.deepEqual(h.diag().events.counts, { success: 1, error: 1 }, "丢弃的事件不进会话账");
  assert.equal(h.event(9, "retry"), true);
  assert.equal(h.event(5, "retry"), true);
  assert.equal(h.diag().eventDrops.seq, 2, "乱序（小于已见最大 seq）计数");
  assert.equal(h.diag().events.last.seq, 9, "丢弃不改变待取事件");
  assert.equal(h.event(10, "bogus"), true, "kind 不在表内：收悉但按 shape 丢弃");
  assert.equal(h.diag().eventDrops.shape, 1);
  assert.equal(h.event(11, "success", 4), true, "旧代际（≠mount 代）按 stale 丢弃");
  assert.equal(h.diag().eventDrops.stale, 1);
  assert.equal(h.event(12, "success", 4), true);
  assert.equal(h.diag().eventDrops.stale, 2);
  assert.equal(h.instance.handle({ __raxTheme: h.nonce, dir: "host", instance: h.id, type: "event", version: 2, generation: 3, seq: 13, kind: "success" }), true);
  assert.equal(h.diag().eventDrops.shape, 2, "version 不是 1 的载荷丢弃");
  assert.deepEqual(h.diag().events.counts, { success: 1, error: 1, retry: 1 }, "账里只有被接受的事件");
  h.instance.dispose();
  assert.equal(h.event(20, "success"), false, "dispose 后不再接受");
  assert.equal(h.diag().events, null, "dispose 后会话已拆，诊断不再暴露事件账");
});

test("包侧 env.ai：缺失即中性（旧 Core），畸形值归一（相位/风险枚举、速度钳制）", () => {
  const h = packHarness();
  assert.equal(h.diag().ai, null, "旧 Core 的 env 没有 ai 键＝中性（模拟层按无联动处理）");
  h.env({ version: 1, phase: "generating", speedTps: 640.5, contextRisk: "warn", quotaRisk: "normal" });
  assert.deepEqual(h.diag().ai, { version: 1, phase: "generating", speedTps: 640.5, contextRisk: "warn", quotaRisk: "normal" });
  h.env({ version: 1, phase: "dancing", speedTps: 5000, contextRisk: "wild", quotaRisk: 7 });
  assert.deepEqual(h.diag().ai, { version: 1, phase: "unknown", speedTps: 2000, contextRisk: "unknown", quotaRisk: "unknown" }, "畸形值归一，不静默透传");
  h.env({ version: 1, phase: "idle", speedTps: NaN, contextRisk: "critical", quotaRisk: "critical" });
  assert.deepEqual(h.diag().ai, { version: 1, phase: "idle", speedTps: null, contextRisk: "critical", quotaRisk: "critical" }, "NaN 速度回归 null");
  h.env({ version: 1, phase: "idle", speedTps: -2, contextRisk: "critical", quotaRisk: "critical" });
  assert.equal(h.diag().ai.speedTps, 0, "负速度钳到 0");
  h.env({ version: 1, phase: "idle", speedTps: "x", contextRisk: "critical", quotaRisk: "critical" });
  assert.equal(h.diag().ai.speedTps, null, "字符串速度归 null");
});

test("换代实例的事件账从零开始：初始化不重播、ai 缺省中性", () => {
  const h = packHarness();
  h.event(1, "submitPulse");
  h.instance.dispose();
  const dom2 = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: dom2.win, document: dom2.doc, performance: dom2.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const instance2 = pack.activatePack(exports, dom2, { post: () => {} });
  instance2.handle({ __raxTheme: "2".repeat(32), dir: "host", instance: "1".repeat(32), type: "mount", mode: "live", generation: 9, layer: dom2.makeLayer(), settings: pack.packDefaults(), runtime: { quality: "adaptive" }, env: { busy: false, mobile: false, panelOpen: false } });
  assert.deepEqual(JSON.parse(JSON.stringify(dom2.win.__raxThemeDiag().events)), { last: null, counts: {} }, "新实例事件账为空");
  assert.equal(dom2.win.__raxThemeDiag().ai, null);
});
