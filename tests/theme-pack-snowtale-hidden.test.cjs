'use strict';
/* RaxBox Theme Engine 2.1 R2 · A03（03-ZERO-WAKE §4）：SnowTale 隐藏期零自主唤醒。
 *
 * 基线反例（01-REVIEW P1 行 4 与本轮 W0 probe）：
 *   · 06-host-watch.js 节流入队先于隐藏门——hidden 期间流式 DOM 变更（MutationObserver 风暴）仍被
 *     吸进 100/150ms 窗口并 arm/fire 节流定时器（渲染器被定时器反复唤醒），恢复可见时节流窗口已被
 *     隐藏期标记污染；可见期 arm 的定时器在隐藏后照样 fire。
 *   · 13-engine-bridge.js resize 附带延迟重绘（80ms renderOnce 定时器）与 renderOnce 本身不受
 *     hidden/covered/contextLost/代际约束——resize/DPR 变化后 80ms 内隐藏，重绘照画；
 *     冻结态下 contextrestored 在隐藏窗口里到达时 `if (frozen) renderOnce()` 无任何门。
 *   · 12-snow-audio 风声循环源在 hidden 后继续发声（allowed() 门只挡新的 setWind，不停已在响的源）；
 *     隐藏没有「即停」入口，也没有「不续期」约束。
 *   · 诊断行缺 IF-R2.0 §4a 的 wakes 实计（scheduled/fired/draw/layout/workerTicks/audio/ipc），
 *     Canvas／WebGL 两后端各自的真实绘制次数没有按实例的实计出口。
 *
 * 断言纪律：actual/expected 一律标量（assert.ok(a === b, msg) / assert.equal），绝不放 DOM 节点。
 * 时钟纪律：假钟＝tests/helpers/snowfx-test-clock.cjs（advanceFrame／advanceTime 唯一推时入口），
 * 微任务用 setImmediate 排空（等价 pump，不推进时钟）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const pack = require('./helpers/theme-pack-load.cjs');
const sceneFx = require('./helpers/snowfx-scene-fixture.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');
const { createLifecycleProbe } = require('./helpers/snowfx-lifecycle-probe.cjs');
const { assertSnowContinuity } = require('./helpers/snowfx-lifecycle-harness.cjs');

/* ══════════════════════════ 第一部分：06-host-watch 隐藏门（直接装载分片） ══════════════════════════ */

function makeHostWatchFixture() {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/theme-pack/snowtale/06-host-watch.js'), 'utf8'), ctx);
  let visibility = 'visible';
  function targeted() {
    const events = new Map();
    return { events, addEventListener(n, fn) { events.set(n, fn); }, removeEventListener(n) { events.delete(n); } };
  }
  const doc = Object.assign(targeted(), { defaultView: null });
  Object.defineProperty(doc, 'visibilityState', { get: () => visibility });
  const timers = new Map();
  let timerId = 0;
  const win = Object.assign(targeted(), {
    setTimeout(fn, ms) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    performance: { now: () => 0 },   /* 节流窗口用 doc.defaultView.performance.now（真实宿主语义） */
  });
  doc.defaultView = win;
  const frames = new Map(); let nextFrame = 0;
  win.requestAnimationFrame = (fn) => { frames.set(++nextFrame, fn); return nextFrame; };
  win.cancelAnimationFrame = (id) => frames.delete(id);
  const root = { isConnected: true, parentElement: { parentElement: null } };
  let reads = 0, invalidations = 0;
  const reader = { read: () => { reads++; return { ok: true, snapshot: { rev: 1 } }; }, invalidate: () => { invalidations++; } };
  class MO { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} }
  class RO { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} }
  const unsafe = [], snapshots = [];
  const watch = ctx.zuThemeCreateHostWatch({ document: doc, window: win, reader, roots: [root],
    MutationObserver: MO, ResizeObserver: RO,
    onUnsafe: (reason) => unsafe.push(reason), onSnapshot: (r) => snapshots.push(r) });
  const flushFrames = () => { const f = [...frames.values()]; frames.clear(); f.forEach((fn) => fn()); };
  const flushTimers = () => { const pending = [...timers.entries()]; timers.clear(); for (const [, fn] of pending) fn(); };
  const structureMark = () => watch.invalidate('structure', true);
  return { watch, timers, flushFrames, flushTimers, structureMark,
    reads: { get n() { return reads; } }, invalidations: { get n() { return invalidations; } },
    unsafe, snapshots, setVisibility: (v) => { visibility = v; } };
}

test('A03(a) hidden 期间 structure 风暴 ≥200 次：零定时器、零票据、零读，恢复后节流窗口未被污染', () => {
  const t = makeHostWatchFixture();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  assert.equal(t.reads.n, 1, 'start 首读恰一次');
  t.snapshots.length = 0;

  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);          // 真实可见性事件（转 hidden）
  for (let i = 0; i < 220; i++) t.structureMark();  // 流式 DOM 风暴：220 个结构标记
  assert.equal(t.timers.size, 0, 'hidden 期间节流入队前短路：不得 arm 任何定时器（基线在这里 ≥1）');
  assert.equal(t.reads.n, 1, 'hidden 期间零全量读');
  assert.equal(t.invalidations.n, 0, 'hidden 期间零 reader.invalidate（脏记在恢复后的重读里补）');
  t.flushTimers();
  assert.equal(t.reads.n, 1, '隐藏期结束后 timer 不存在、更不产生读');

  t.setVisibility('visible');
  t.watch.invalidate('visibility', false);          // 恢复可见：即时路径补一次全读
  t.flushFrames();
  assert.equal(t.reads.n, 2, '恢复可见恰补一次全读');
  assert.equal(t.snapshots.length, 1, '恢复可见恰送一次有效快照');
  t.watch.dispose();
});

test('A03(a2) 可见期 arm 的节流定时器在转 hidden 时被撤销（票据＋clearTimeout），不产出迟到读', () => {
  const t = makeHostWatchFixture();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.snapshots.length = 0;

  t.structureMark();                                 // 可见：第一个 structure 标记走即时 rAF 路径
  t.structureMark();                                 // 100ms 窗口内：被吸收 → arm 定时器
  assert.equal(t.timers.size, 1, '可见时吸收路径 arm 了节流定时器（前提）');
  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);
  assert.equal(t.timers.size, 0, '转 hidden 必须撤销未决节流定时器（基线留着它，隐藏期照 fire）');
  t.flushTimers();
  assert.equal(t.reads.n, 1, '撤销后的定时器不产生读');
  assert.equal(t.snapshots.length, 0, '撤销后的定时器不产生快照');
  t.watch.dispose();
});

test('A03(b-hw) hidden 期间不排 geometry/scroll/resize 延迟任务：rAF 不挂、定时器不挂', () => {
  const t = makeHostWatchFixture();
  assert.equal(t.watch.start(), true);
  t.flushFrames();
  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);
  for (let i = 0; i < 60; i++) { t.watch.invalidate('scroll', false); t.watch.invalidate('resize', false); t.watch.invalidate('geometry', false); }
  assert.equal(t.timers.size, 0, 'geometry 槽同样不得在隐藏期 arm（基线：scroll/resize 进 100ms 几何窗）');
  assert.equal(t.reads.n, 1, '隐藏期零读');
  t.watch.dispose();
});

/* ══════════════ 第二部分：07-document 重挂门 × 隐藏（真 06 宿主监看 ＋ 真 07 会话链） ══════════════ */

const RELEASED = 'data-zu-theme-released';

function makeRemountFixture() {
  const ctx = vm.createContext({ console, L: (zh) => zh });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/theme-pack/snowtale/06-host-watch.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/theme-pack/snowtale/07-document.js'), 'utf8'), ctx);
  let visibility = 'visible';
  const calls = [];
  const body = { isConnected: true, parentElement: null, appendChild(n) { calls.push(['body', n]); n.parentElement = body; return n; } };
  const surfaceParent = { isConnected: true, parentElement: body, appendChild(n) { calls.push(['surfaceParent', n]); n.parentElement = surfaceParent; return n; } };
  const root = { isConnected: true, parentElement: surfaceParent };
  const timers = new Map(); let timerId = 0;
  const frames = new Map(); let nextFrame = 0;
  const win = {
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    performance: { now: () => 0 },
    requestAnimationFrame(fn) { frames.set(++nextFrame, fn); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
    MutationObserver: class { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} },
    ResizeObserver: class { constructor(fn) { this.fn = fn; } observe() {} disconnect() {} },
    addEventListener() {}, removeEventListener() {}, AbortController,
  };
  const doc = {
    body, defaultView: win,
    documentElement: { classList: { contains: () => false } }, getElementById: () => null, head: {},
    querySelector: (sel) => (sel === '[data-root-workspace-surface="interactive"]' ? root : null),
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(doc, 'visibilityState', { get: () => visibility });
  const layer = { attrs: {}, isConnected: true, parentElement: body,
    setAttribute(name, value) { this.attrs[name] = String(value); },
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
    hasAttribute(name) { return Object.hasOwn(this.attrs, name); } };
  let reads = 0;
  Object.assign(ctx, {
    zuSnowSettingsContract: () => ({ validateSettings: () => true, validateSession: () => true, defaults: () => ({}) }),
    zuThemeReadWorkspaceGate: () => ({ verified: true, covered: false, modal: false, capabilities: ['dom', 'canvas2d'], channels: ['foreground', 'interaction'] }),
    zuThemeExternalState: () => 'none',
    zuThemeCreateHostReader: () => ({ read: () => { reads++; return { ok: true, snapshot: { rev: 7, capabilities: ['dom', 'canvas2d'] } }; },
      isCurrent: () => true, invalidate() {} }),
    zuThemeSnowProvider: () => ({ manifest: { capabilities: ['scene'] } }),
    zuThemeRegistry: () => ({ register: () => ({ ok: true }), freeze() {}, resolve: () => ({ ok: true }) }),
    zuThemeLeaseBroker: () => ({}),
    zuThemeRuntime: () => ({ status: () => ({ status: 'disabled' }), park: () => true, reconcile: () => ({ ok: true }) }),
    zuThemeCreateCoordinator: (options) => { ctx.__createWatch = options.createWatch; return { start: () => true, dispose() {} }; },
  });
  const session = ctx.zuThemeConnectDocument({ document: doc, window: win, generation: 3, post() {}, layer, settings: {},
    runtime: { quality: 'adaptive' }, res: null, env: null, inTrial: () => false });
  const callbacks = { onUnsafe: [], onSnapshot: [] };
  const watch = ctx.__createWatch({ onUnsafe(r) { callbacks.onUnsafe.push(r); }, onStopped() {}, onSnapshot(r) { callbacks.onSnapshot.push(r); } });
  assert.equal(watch.start(), true, '宿主监看起跑');
  const flushFrames = () => { const f = [...frames.values()]; frames.clear(); f.forEach((fn) => fn()); };
  const flushTimers = () => { const pending = [...timers.entries()]; timers.clear(); for (const [, fn] of pending) fn(); };
  return { session, watch, layer, calls, timers, flushFrames, flushTimers, surfaceParent,
    reads: { get n() { return reads; } }, callbacks,
    setVisibility: (v) => { visibility = v; } };
}

test('A03(d) hidden 期间图层被宿主摘除（无标记）：零定时器零读；恢复可见一次读内挂回恰一次', () => {
  const t = makeRemountFixture();
  t.flushFrames();
  assert.equal(t.reads.n, 1, 'start 首读');
  t.setVisibility('hidden');
  t.watch.invalidate('visibility', false);
  /* 摘除本身是结构变更：宿主监看（沿祖先链）会收到 ≥2 个结构标记 */
  t.layer.isConnected = false; t.layer.parentElement = null;
  t.watch.invalidate('structure', true);
  t.watch.invalidate('structure', true);
  t.watch.invalidate('structure', true);
  assert.equal(t.timers.size, 0, '隐藏期结构标记不得 arm 节流定时器（基线 ≥1）');
  assert.equal(t.reads.n, 1, '隐藏期不读宿主（#33 重挂判定等恢复可见后的那一次有效读）');
  assert.deepEqual(t.calls, [], '隐藏期不重挂');
  t.flushTimers();
  t.setVisibility('visible');
  t.watch.invalidate('visibility', false);
  t.flushFrames();
  assert.equal(t.reads.n, 2, '恢复可见恰读一次');
  assert.deepEqual(t.calls, [['surfaceParent', t.layer]], '无标记摘除：恢复后挂回恰一次（勘误 #33 宿主摘除分支）');
  t.watch.dispose();
});

test('A03(d2) Core 打了 data-zu-theme-released 再摘：隐藏期同样绝不重挂', () => {
  const t = makeRemountFixture();
  t.flushFrames();
  t.layer.setAttribute(RELEASED, '');
  t.layer.isConnected = false; t.layer.parentElement = null;
  t.setVisibility('visible');
  t.watch.invalidate('visibility', false);
  t.watch.invalidate('structure', true);
  t.flushFrames();
  assert.deepEqual(t.calls, [], '已释放实例的图层不得回到文档（基线行为保留，防回归）');
  t.watch.dispose();
});

/* ══════════════ 第三部分：全包等价夹具（真 FX runtime ＋ GPU 桩 ＋ 假钟，真机语义同 static-gate） ══════════════ */

const ENGINE_FILES = [
  'src/theme-engine/runtime/fx-events.js', 'src/theme-engine/runtime/fx-batch.js', 'src/theme-engine/runtime/fx-clock.js',
  'src/theme-engine/runtime/fx-quality.js', 'src/theme-engine/runtime/fx-visibility.js', 'src/theme-engine/runtime/fx-resize.js',
  'src/theme-engine/motion/rax-motion.js', 'src/theme-engine/integration/host-surface-adapter.js',
  'src/theme-engine/renderers/pixi-renderer.js', 'src/theme-engine/renderers/webgl2-renderer.js',
  'src/theme-engine/runtime/fx-runtime.js', 'src/theme-engine/index.js',
];

function loadRealFx() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Promise, Error, TypeError, setTimeout, clearTimeout };
  vm.createContext(ctx);
  for (const rel of ENGINE_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  return { raxCreateThemeFxRuntime: ctx.raxCreateThemeFxRuntime };
}

function makeGpuPixi() {
  const { Pixi } = sceneFx.miniPixi();
  Pixi.Container.prototype.addChildAt = function (c, i) { c.parent = this; this.children.splice(Math.max(0, Math.min(i | 0, this.children.length)), 0, c); return c; };
  Pixi.Container.prototype.removeChild = function (c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; };
  Pixi.Container.prototype.getChildAt = function (i) { return this.children[i]; };
  const stats = { renders: 0, canvasEvents: new Map() };
  Pixi.RendererType = { WEBGL: 1 };
  Pixi.Application = class {
    constructor() {
      this.ticker = { stop() { } };
      this.stage = new Pixi.Container();
      this.canvas = { width: 0, height: 0, style: {}, setAttribute() { },
        addEventListener(type, fn) { let list = stats.canvasEvents.get(type); if (!list) { list = []; stats.canvasEvents.set(type, list); } list.push(fn); },
        removeEventListener() { }, remove() { }, parentNode: null };
      this.renderer = { type: 1, resolution: 1,
        gl: { VERSION: 7937, getParameter: () => 'WebGL 2.0 (test-stub)', getExtension: () => null,
          getSupportedExtensions: () => [], getContextAttributes: () => ({ alpha: true }) },
        resize() { } };
      this.render = () => { stats.renders++; };
    }
    async init() { return this; }
    destroy() { }
  };
  return { Pixi, stats };
}

function makeAssetCtxStub() {
  const ctx = pack.makeCtxStub();
  ctx.drawImage = () => { };
  ctx.bezierCurveTo = () => { };
  ctx.arcTo = () => { };
  ctx.measureText = () => ({ width: 8 });
  return ctx;
}

const ID = '1'.repeat(32), NONCE = '2'.repeat(32);

function makeHiddenHarness() {
  const clock = createThemeTestClock({ frameMs: 1000 / 60 });
  const dom = pack.makeThemeDom({}, { make2dContext: makeAssetCtxStub, clock });
  dom.win.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
  const gpu = makeGpuPixi();
  const fx = loadRealFx();
  const probe = createLifecycleProbe({ clock });
  let rendererApi = null;
  const hooks = function (sites) {
    probe.hooks(sites);
    const orig = sites.zuThemeCreateEngineRenderer.get();
    sites.zuThemeCreateEngineRenderer.set(function (opts) { const r = orig(opts); if (r) rendererApi = r; return r; });
  };
  const { exports } = pack.loadPack({ pixi: gpu.Pixi, fx,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh }, hooks });
  const sent = [];
  const h = { dom, clock, exports, sent, gpu, probe, rendererApi: () => rendererApi, inst: null };
  h.post = (m) => sent.push(m);
  h.diag = () => h.dom.win.__raxThemeDiags[ID]();
  /* wakes 行读取（IF-R2.0 §4a）：行缺失＝红（本文件钉的新契约）。 */
  h.wakes = () => {
    const row = h.diag();
    assert.ok(row && row.wakes && typeof row.wakes === 'object', '诊断行带 wakes 实计对象（IF-R2.0 §4a；基线缺这一行）');
    for (const key of ['scheduled', 'fired', 'draw', 'layout', 'workerTicks', 'audio', 'ipc']) {
      assert.ok(typeof row.wakes[key] === 'number' && Number.isFinite(row.wakes[key]), 'wakes.' + key + ' 是有限数（不得缺省）');
    }
    return row.wakes;
  };
  h.sceneFrames = () => {
    try { const v = h.dom.win.__raxSceneStats; const s = typeof v === 'function' ? v() : v; return s && typeof s.frames === 'number' ? s.frames : -1; }
    catch (e) { return -1; }
  };
  h.settle = async function (rounds) {
    const limit = rounds || 60;
    for (let i = 0; i < limit; i++) {
      for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
      const api = h.rendererApi();
      if (api && api.ready && api.diagnostics && api.diagnostics().renderer === 'pixi') break;
      h.clock.advanceFrame(1000 / 60);
    }
    for (let k = 0; k < 6; k++) await new Promise((r) => setImmediate(r));
  };
  h.tickSeconds = function (secs) {
    const steps = Math.round(secs * 60);
    for (let i = 0; i < steps; i++) h.clock.advanceFrame(1000 / 60);
    return steps;
  };
  h.hide = function () { h.dom.doc.visibilityState = 'hidden'; h.dom.doc.emit('visibilitychange', {}); };
  h.show = function () { h.dom.doc.visibilityState = 'visible'; h.dom.doc.emit('visibilitychange', {}); };
  h.mutationStorm = function (count) {
    const observers = [...h.dom.ledger.observers].filter((o) => !o.closed && o.kind === 'mutation');
    assert.ok(observers.length >= 1, '包的 MutationObserver 在场（前提）');
    for (let i = 0; i < count; i++) {
      const node = h.dom.doc.createElement('div');
      const record = { type: 'childList', target: h.dom.timeline, addedNodes: [node], removedNodes: [] };
      for (const o of observers) o.fn([record]);
    }
  };
  h.mountLive = async function () {
    const inst = pack.activatePack(h.exports, h.dom, { post: h.post });
    assert.equal(inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'hello' }), true);
    inst.handle(pack.packMount(inst, 1, { layer: h.dom.makeLayer() }));
    await h.settle();
    const api = h.rendererApi();
    assert.ok(api && api.ready, 'GPU 引擎桥已接管');
    assert.equal(api.diagnostics().renderer, 'pixi', '渲染后端＝pixi');
    h.inst = inst;
    return inst;
  };
  h.policyFrame = (seq, mode, level, reason) => ({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'policy',
    version: 1, generation: 1, seq, mode, level, reason });
  return h;
}

test('A03(a-full) 隐藏后 220 次结构风暴：定时器零 arm 零 fire、零绘制零读、wakes 增量全 0、elapsed 恰等于目标', async () => {
  const h = makeHiddenHarness();
  await h.mountLive();
  h.tickSeconds(1);
  const wakes0 = h.wakes();
  const timersSet0 = h.clock.stats.timersSet, timersRun0 = h.clock.stats.timersRun;
  const renders0 = h.gpu.stats.renders, frames0 = h.sceneFrames();

  h.hide();
  await h.settle(1);                                  // 隐藏暂停确认（IF §2：t0 在确认之后）
  const t0 = h.clock.now();
  const wakesHidden0 = h.wakes();
  for (let i = 0; i < 220; i++) { h.mutationStorm(1); h.clock.advanceFrame(25); }
  const targetMs = 220 * 25;
  assert.equal(h.clock.now() - t0, targetMs, 'elapsed 恰等于目标（fixture 口径精确相等）');

  assert.equal(h.clock.stats.timersSet - timersSet0, 0, '隐藏风暴期间零定时器 arm（基线：≈110 个节流定时器被反复 arm）');
  assert.equal(h.clock.stats.timersRun - timersRun0, 0, '隐藏风暴期间零定时器 fire（基线：定时器在 hidden 里照跑）');
  assert.equal(h.gpu.stats.renders - renders0, 0, '隐藏风暴期间零 GPU 提交');
  assert.equal(h.sceneFrames() - frames0, 0, '隐藏风暴期间场景帧不前进');
  const wakesHidden1 = h.wakes();
  assert.equal(wakesHidden1.scheduled - wakesHidden0.scheduled, 0, '隐藏期 scheduled 增量 0');
  assert.equal(wakesHidden1.fired - wakesHidden0.fired, 0, '隐藏期 fired 增量 0');
  assert.equal(wakesHidden1.draw - wakesHidden0.draw, 0, '隐藏期 draw 增量 0');
  assert.equal(wakesHidden1.layout - wakesHidden0.layout, 0, '隐藏期 layout（全量宿主重读）增量 0');

  h.show();
  await h.settle(1);
  h.tickSeconds(1);
  const wakesShown = h.wakes();
  assert.ok(wakesShown.layout - wakesHidden1.layout >= 1, '恢复可见后补了宿主全量读（有效快照）');
  assert.ok(h.gpu.stats.renders - renders0 >= 1, '恢复可见后场景恢复逐帧');
  void wakes0;
  h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'dispose', reason: 'test' });
});

test('A03(b) 冻结态 resize 后 80ms 内隐藏：80ms 定时器不得在隐藏期重绘', async () => {
  const h = makeHiddenHarness();
  await h.mountLive();
  const api = h.rendererApi();
  assert.equal(api.freeze(), true, '冻结（visible：补的那一帧是合法失效重绘）');
  h.tickSeconds(1);
  const renders1 = h.gpu.stats.renders;
  const timersRun0 = h.clock.stats.timersRun;

  h.dom.win.emit('resize', {});                        // 冻结态 resize：arm 80ms renderOnce 定时器
  h.clock.advanceFrame(30);                            // 30ms：仍可见、定时器未到期
  h.hide();                                            // 80ms 内隐藏
  h.clock.advanceFrame(100);                           // 越过 80ms：定时器（若未被撤销）到期
  assert.equal(h.gpu.stats.renders - renders1, 0, '隐藏期不得重绘（基线：onFrozenResize 的 renderOnce 在 hidden 里照画）');
  assert.equal(h.clock.stats.timersRun - timersRun0, 0, '隐藏期零定时器 fire（基线：80ms 定时器在 hidden 里 fire＋renderOnce）');

  h.show();
  await h.settle(1);
  h.tickSeconds(1);
  const drawnB = h.gpu.stats.renders - renders1;
  assert.ok(drawnB >= 1 && drawnB <= 2, '恢复可见后冻结态恰补一帧（±1 抗计数相位，实得 ' + drawnB + '）');
  h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'dispose', reason: 'test' });
});

test('A03(c) 缩放/DPR 改变后隐藏：延迟重绘同样不得越过隐藏门', async () => {
  const h = makeHiddenHarness();
  await h.mountLive();
  const api = h.rendererApi();
  assert.equal(api.freeze(), true);
  h.tickSeconds(1);
  const renders1 = h.gpu.stats.renders;
  const timersRun0 = h.clock.stats.timersRun;

  h.dom.win.devicePixelRatio = 3;                      // 跨屏拖动：DPR 1→3，宿主发 resize
  h.dom.win.emit('resize', {});
  h.clock.advanceFrame(20);
  h.hide();
  h.clock.advanceFrame(120);
  assert.equal(h.gpu.stats.renders - renders1, 0, 'DPR 变化后隐藏：80ms 窗口内不重绘（基线：照画）');
  assert.equal(h.clock.stats.timersRun - timersRun0, 0, '隐藏期零定时器 fire');

  h.show();
  await h.settle(1);
  h.tickSeconds(1);
  const drawnC = h.gpu.stats.renders - renders1;
  assert.ok(drawnC >= 1 && drawnC <= 2, '恢复可见后补帧（±1 抗计数相位，实得 ' + drawnC + '）');
  h.dom.win.devicePixelRatio = 2;
  h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'dispose', reason: 'test' });
});

test('A03(e) WebGL contextlost 后隐藏：contextrestored 在隐藏窗口里到达不重绘；恢复可见冻结态恰补一帧', async () => {
  const h = makeHiddenHarness();
  await h.mountLive();
  const api = h.rendererApi();
  assert.equal(api.freeze(), true);
  h.tickSeconds(1);
  const renders1 = h.gpu.stats.renders;

  h.gpu.stats.canvasEvents.get('webglcontextlost')[0]({ preventDefault() { } });
  h.clock.advanceFrame(1000);
  assert.equal(h.gpu.stats.renders - renders1, 0, '丢失期间零提交');

  h.hide();
  h.gpu.stats.canvasEvents.get('webglcontextrestored')[0]();
  h.clock.advanceFrame(1000);
  assert.equal(h.gpu.stats.renders - renders1, 0, '隐藏窗口里 contextrestored 不得触发 renderOnce（基线：frozen 分支无门照画）');

  h.show();
  await h.settle(1);
  h.tickSeconds(1);
  const drawn = h.gpu.stats.renders - renders1;
  assert.ok(drawn >= 1 && drawn <= 2, '恢复可见后冻结态恰补一帧（±1 抗计数相位，实得 ' + drawn + '）');
  h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'dispose', reason: 'test' });
});

test('A03(f) 隐藏 ≥190s 再恢复：雪量与伙伴守恒、只取一次有效快照、每生产者恰好一条链、隐藏期零定时器', async () => {
  const h = makeHiddenHarness();
  await h.mountLive();
  h.tickSeconds(3);
  const sim = h.probe.latestSimulation();
  assert.ok(sim, '模拟在场');
  const before = h.probe.snowState(sim);
  assert.ok(before.landed > 0, '前台 3 秒已落雪（正对照前提）');
  const buddiesBefore = sim.snapshot().buddies.length;

  const timersSet0 = h.clock.stats.timersSet, timersRun0 = h.clock.stats.timersRun;
  h.hide();
  await h.settle(1);
  const t0 = h.clock.now();
  h.clock.advanceTime(190000);                         // IF §2：advance 是唯一推时入口
  assert.equal(h.clock.now() - t0, 190000, 'elapsed 恰等于 190000');
  assert.equal(h.clock.stats.timersSet - timersSet0, 0, '190s 隐藏期零定时器 arm');
  assert.equal(h.clock.stats.timersRun - timersRun0, 0, '190s 隐藏期零定时器 fire');

  const wakesHidden = h.wakes();
  h.show();
  await h.settle(1);
  h.tickSeconds(1);
  const after = h.probe.snowState(sim);
  assertSnowContinuity(assert, before, after, '190s 隐藏往返');
  assert.equal(sim.snapshot().buddies.length, buddiesBefore, '伙伴守恒');
  const wakesShown = h.wakes();
  assert.equal(wakesShown.layout - wakesHidden.layout, 1, '恢复只取一次有效快照（恰一次宿主全量读）');
  const summary = h.probe.summary();
  assert.deepEqual(summary.renderersLive, { pixi: 1 }, '渲染生产者恰一条链（GPU 桥唯一存活，interim Canvas 已释放）');
  assert.equal(summary.simulationsCreated, 1, '模拟不重挂（雪量守恒的结构前提）');
  assert.equal(h.clock.pendingFrames, 1, '恢复后恰一条 rAF 链在排（fx 时钟自续的那一条）');
  h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'dispose', reason: 'test' });
});

/* ══════════════ 第四部分：音频隐藏即停、不续期（12-snow-audio 直测 ＋ 15-snow-pack 接线） ══════════════ */

function makeAudioFixture() {
  const ctx = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/theme-pack/snowtale/12-snow-audio.js'), 'utf8'), ctx);
  let contexts = 0, allowed = true;
  class AudioContext {
    constructor() { contexts++; this.state = 'running'; this.currentTime = 0; this.destination = {}; this.sampleRate = 44100; }
    async resume() { this.state = 'running'; return undefined; }
    close() { return Promise.resolve(); }
    createOscillator() { return { type: '', frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {}, start() {}, stop() {}, onended: null }; }
    createGain() { return { gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
    createBufferSource() { return { buffer: null, loop: false, connect() {}, disconnect() {}, start() {}, stop() {}, onended: null }; }
    createBiquadFilter() { return { type: '', frequency: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} }, Q: { value: 0 }, connect() {}, disconnect() {} }; }
  }
  const bell = ctx.zuSnowCreateBell({ AudioContext }, () => allowed, null);
  return { bell, contexts: { get n() { return contexts; } }, setHidden: (v) => { allowed = !v; } };
}

test('A03(audio) 隐藏即停：gated setWind 停掉已在响的风声循环源（不续期）；上下文不重建', async () => {
  const f = makeAudioFixture();
  assert.equal(await f.bell.enable({ isTrusted: true }), true, '可信手势解锁');
  assert.equal(f.contexts.n, 1, '恰建一个上下文');
  assert.equal(f.bell.setWind(0.5), true, '风声起');
  assert.notEqual(f.bell.windInput(), null, '循环源在响（前提）');

  f.setHidden(true);
  assert.equal(f.bell.setWind(0.6), false, 'hidden 下不接受新风强');
  assert.equal(f.bell.windInput(), null, 'hidden 必须停掉已在响的风声源（基线：源继续响到底——音频线程持续唤醒）');
  assert.equal(f.bell.play('snowball'), false, 'hidden 不起一次性声部');

  f.setHidden(false);
  assert.equal(f.bell.setWind(0.4), true, '恢复后风声可重建（无新手势要求）');
  assert.notEqual(f.bell.windInput(), null, '风声源回到场上');
  assert.equal(f.contexts.n, 1, '全程恰一个 AudioContext（隐藏即停不得关上下文——关了恢复要新手势）');
  f.bell.dispose();
});

test('A03(audio2) pause()：风声与在响声部全停、上下文保留；恢复不续期（只在下一帧风强驱动时重建）', async () => {
  const f = makeAudioFixture();
  assert.equal(await f.bell.enable({ isTrusted: true }), true);
  assert.equal(f.bell.setWind(0.7), true);
  assert.notEqual(f.bell.windInput(), null, '前提：风声在响');
  assert.equal(typeof f.bell.pause, 'function', 'bell 暴露 pause（隐藏即停入口；基线没有）');
  assert.equal(f.bell.pause(), true, 'pause 生效');
  assert.equal(f.bell.windInput(), null, '风声停');
  assert.equal(f.bell.play('snowball'), true, 'pause 只停在响的声部：allowed 时上下文仍可用（不要求新手势）');
  assert.equal(f.contexts.n, 1, 'pause 不关上下文');
  f.setHidden(true);
  assert.equal(f.bell.play('gift'), false, 'hidden 门照常约束一次性声部');
  f.setHidden(false);
  f.bell.dispose();
});

test('A03(audio3) provider 接线：bell 存在时 visibilitychange(hidden) 必须调 bell.pause 恰一次', async () => {
  const context = pack.loadFragments(['02-core', '01-config', '03-runtime', '10-snow-physics', '16-wind-field', '17-mpm-solver', '18-mpm-patches',
    '28-cornice', '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '48-render-report', '24-mpm-auto-mode',
    '11-render', '15-snow-pack', '39-snow-display', '43-decor-layout'],
    { ZU_TOKENS: pack.PACK_TOKENS, PIXI: { Application: class { async init() { throw new Error('no webgl in fixture'); } } }, FX: null });
  const bellCalls = { pause: 0, dispose: 0, setWind: 0 };
  context.zuSnowCreateBell = () => ({ setWind() { bellCalls.setWind++; }, pause() { bellCalls.pause++; },
    play() { return false; }, ring() {}, ringSanta() {}, dispose() { bellCalls.dispose++; } });
  context.zuSnowCreateInput = () => ({ mount: () => true, dispose() {}, suspend() {}, resume() {}, updateSurfaces() {}, armedHandles: () => 0 });

  const ctx2d = pack.makeCtxStub();
  const doc = { visibilityState: 'visible', hasFocus: () => true, listeners: [],
    addEventListener(type, fn) { this.listeners.push([type, fn]); }, removeEventListener() {},
    createElement() { return { style: {}, setAttribute() {}, getContext: () => ctx2d, remove() {} }; } };
  const win = { devicePixelRatio: 2, AudioContext: function () { }, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; }, cancelAnimationFrame(id) { frames.delete(id); }, setTimeout(fn) { fn(); return 1; }, clearTimeout() {} };
  const frames = new Map(); let frame = 0;
  const root = { children: [], appendChild(n) { this.children.push(n); n.parent = this; }, querySelector: () => null, querySelectorAll: () => [] };
  const provider = context.zuThemeSnowProvider({ document: doc, window: win, root, rng: () => 0.5, now: () => 0, isCurrent: () => true, enableInteraction: true });
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  const settings = Object.assign(context.zuSnowSettingsContract().defaults(), { bell: true });
  const host = { hostId: 'zcode', visible: true, focused: true, busy: false, reduceMotion: false, appearance: 'dark',
    viewport: { width: 800, height: 600 }, snowViewport: { x: 0, y: 0, width: 800, height: 600 },
    capabilities: ['particles', 'accumulation', 'snowballs', 'snowmen', 'plow', 'trees', 'sleigh', 'gifts', 'meteors', 'audio'],
    channels: ['foreground', 'interaction'],
    surfaces: [{ id: 'timeline.1.ground', sourceId: 'timeline.1', epoch: 1, kind: 'floor', role: 'ground', layerKey: 'ground',
      rect: { x: 0, y: 0, width: 784, height: 600 }, radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 778 }, occluders: [],
      allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } }] };
  const config = { revision: 1, activeThemeId: 'snowtale', settings };
  assert.ok((await runtime.reconcile(config, host)).ok, '挂载（bell 已建）');
  assert.ok(doc.listeners.some(([type]) => type === 'visibilitychange'), 'mount 注册了可见性监听（前提）');
  assert.equal(bellCalls.pause, 0, '可见期不误停');

  doc.visibilityState = 'hidden';
  for (const [, fn] of [...doc.listeners]) if (fn) { try { fn({}); } catch (e) { } }
  assert.equal(bellCalls.pause, 1, 'hidden 事件必须调 bell.pause 恰一次（基线：无接线，风声在隐藏期继续响）');
  doc.visibilityState = 'visible';
  for (const [, fn] of [...doc.listeners]) if (fn) { try { fn({}); } catch (e) { } }
  assert.equal(bellCalls.pause, 1, '恢复不重复 pause');
  runtime.shutdown();
});
