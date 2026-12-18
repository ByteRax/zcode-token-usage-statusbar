'use strict';
/* 引擎更新链改造后的回归（规格 §8.3/§13.2）：旧「主世界 theme-engine.js + zusage-theme-engine-loaded
 * 热换事件」链路已整体删除，引擎更新改为整实例替换（Core 重新 theme-load → 新实例 mount → 旧实例
 * dispose）。本文件钉住三件事：
 * 1) 实例替换：新实例接管后旧实例真实释放（无双画布/双 RAF/残留监听），会话状态经 geometryState 保留语义
 *    由「新 mount 携带 ctx.geometryState」链路继续成立；
 * 2) A04-02：GPU 上下文丢失 → pause/恢复，20s 不可恢复 → 受控回退 Canvas2D ＋ 60s 冷却门（无永久锁）；
 * 3) A02-03：Pixi 初始化挂起 15s 被裁决失败并 dispose（不叠加泄漏）；
 * 4) A02-04：updateHost/resume/suspend 的后端拒绝如实上浮（C4 裁决消费）。
 * 反例源自 CP1 审查 A02-01/A02-02：仅重执行 IIFE 不构成引擎更新；删除事件链后由实例替换承载同一验收目标。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pack = require('./helpers/theme-pack-load.cjs');

const TOKENS = { color: { 'c-danger': { fallback: '#ff5c5c' }, 'c-success': { fallback: '#46bf72' }, 'c-warning': { fallback: '#ff8a30' }, 'c-text-inverse': { fallback: '#000' } },
  scene: { 'env-frost': '#bcd8e8', 'env-snow-crystal': '#e9f5f9', 'env-sun': '#f6b73c', 'env-sun-dawn': '#f6d5aa',
    'env-sun-dusk': '#f4b17d', 'env-cloud': '#8699ad', 'env-cloud-storm': '#455670', 'env-rain': '#7aa7d9', 'env-leaf': '#8fae7e',
    'env-splash': '#c0e6f5', 'env-heat': '#e2a23c', 'env-heat-glow': '#ffc47c' } };

/* 失败型 Pixi（无 WebGL2）：bridge 挂载失败 → provider 走 Canvas2D 回落（T20 的「WebGL2 不可用」半边）。 */
const FAILING_PIXI = { Application: class { async init() { throw new Error('no webgl'); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };

/* ---- 实例替换（旧 R05 热换用例的替代承载，见文件头） ---- */

function makeFakeFx() {
  const created = [];
  return { created, stub: {
    raxCreateThemeFxRuntime() {
      const runtime = { events: { on: () => () => {} }, setScene() {}, mount: async () => false,
        getStatus: () => ({ renderer: 'none', frames: 0 }), pause() {}, resume() {}, dispose() {} };
      created.push(runtime);
      return runtime;
    },
    raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({})
  } };
}

function makeInstanceReplacementHarness() {
  const dom = pack.makeThemeDom({}, { make2dContext: () => ({ setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, closePath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, fill() {}, stroke() {}, arc() {}, fillRect() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) }) });
  const fx = makeFakeFx();
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: fx.stub,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_DEBUG: [], ZU_TOKENS: TOKENS, L: (zh) => zh } });
  const sent = [];
  const defaults = { scope: 'workspace', density: 340, flakeSize: 1, wind: 0, maxPileDepth: 24, accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true, blizzard: false, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 3, plowStyle: 'classic', plowSpeed: 1, trees: true, treePlacement: 'edges', sleigh: true, santa: true, sleighIntervalMin: 10, sleighRelease: true, bell: false, gifts: true, meteors: true, buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 };
  function boot(n) {
    return { instance: String(n).repeat(32), nonce: String(n + 1).repeat(32), themeId: 'snowtale', version: '1.0.1',
      lockDigest: 'c'.repeat(64), lang: 'zh', tokens: TOKENS, post: (m) => sent.push({ n, ...m }) };
  }
  function envelope(n, type, extra) { return Object.assign({ __raxTheme: String(n + 1).repeat(32), dir: 'host', instance: String(n).repeat(32), type }, extra); }
  async function pump(rounds = 6) {
    for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
      const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
      for (const [, fn] of list) fn(i * 50);
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
      const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
      for (const [, fn] of list) fn(500 + i * 50);
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }
  return { dom, fx, exports, sent, defaults, boot, envelope, pump };
}

const mountMsg = (defaults, generation) => ({ mode: 'live', generation, layer: null, settings: defaults, runtime: { quality: 'adaptive' }, env: { busy: false, mobile: false, panelOpen: false } });

test('实例替换：新实例接管后旧实例真实释放，画布/RAF/监听不叠加', async () => {
  const h = makeInstanceReplacementHarness();
  const layers = [h.dom.makeLayer(), h.dom.makeLayer()];
  const inst1 = activateOnce(h, 1, layers[0]);
  await h.pump();
  assert.ok(h.sent.some(m => m.type === 'firstFrame'), '旧实例首帧真实渲染后发 firstFrame');
  /* 第二实例接管（隔离世界里 __raxThemeDiag 被新实例覆盖；旧实例句柄仍可直驱）。 */
  const diag1 = h.dom.win.__raxThemeDiag();
  assert.equal(diag1.canvases, 1);
  const inst2 = activateOnce(h, 3, layers[1]);
  await h.pump();
  assert.ok(h.sent.filter(m => m.type === 'firstFrame').length >= 2, '新实例独立出首帧');
  const diag2 = h.dom.win.__raxThemeDiag;
  assert.equal(diag2.__zuInstance, String(3).repeat(32), '诊断钩子随新实例换代');
  inst1.dispose();
  await h.pump();
  const afterOldDispose = h.dom.win.__raxThemeDiag();
  assert.equal(h.dom.win.__raxThemeDiag.__zuInstance, String(3).repeat(32), '旧实例不得摘掉新实例的钩子');
  assert.ok(afterOldDispose.canvases <= 1, '旧实例 dispose 后画布不叠加');
  inst2.dispose();
  await h.pump();
  const afterAll = h.dom.win.__raxThemeDiag ? h.dom.win.__raxThemeDiag() : { canvases: 0, tickers: 0, listeners: 0 };
  assert.equal(afterAll.canvases, 0, '全部 dispose 后画布归零');
  assert.equal(afterAll.tickers, 0, 'RAF 归零');
  assert.equal(afterAll.listeners, 0, '监听归零');
  assert.equal(h.dom.win.rafFrames.size, 0, '夹具侧 RAF 句柄归零');
  assert.equal(h.dom.docEvents.size, 0, 'document 监听归零');
  assert.equal(h.dom.winEvents.size, 0, 'window 监听归零');
});

/* activate 的便捷包装：注入 layer 并完成 mount。 */
function activateOnce(h, n, layer) {
  const instance = h.exports.pkg.activate(h.boot(n));
  const msg = h.envelope(n, 'mount', mountMsg(h.defaults, n));
  msg.layer = layer;
  instance.handle(msg);
  return instance;
}

/* ---- A04-02：context 丢失受控行为（bridge 直驱，FX 桩返回带事件总线的假 runtime） ---- */

function bridgeContext(extraFx) {
  const dom = pack.makeThemeDom({});
  const fxStub = Object.assign({
    raxCreateThemeFxRuntime: () => { throw new Error('bridge test must inject a runtime'); },
    raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({})
  }, extraFx || {});
  return pack.loadFragments(['02-core', '10-snow-physics', '11-render', '12-snow-audio', '13-engine-bridge', '40-scene-assets', '41-scene-pile-mesh', '42-scene'],
    { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_DEBUG: [], ZU_TOKENS: TOKENS, L: (zh) => zh, PIXI: FAILING_PIXI, FX: fxStub });
}

test('A04-02 context 丢失：pause→恢复 resume；持续丢失触发受控回退与冷却门', async () => {
  const timers = new Map(); let timerId = 0;
  const bus = { handlers: new Map(), on(n, fn) { (this.handlers.get(n) || this.handlers.set(n, []).get(n)).push(fn); return () => {}; }, emit(n) { for (const fn of this.handlers.get(n) || []) fn(); } };
  const paused = [], resumed = [], faults = [];
  const fakeRuntime = { events: bus,
    setScene() { }, mount: async () => true, getStatus: () => ({ renderer: 'pixi' }),
    pause(reason) { paused.push(reason); }, resume(reason) { resumed.push(reason); },
    update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { }, dispose() { } };
  const ctx = bridgeContext({ raxCreateThemeFxRuntime: () => fakeRuntime });
  const win = { setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); }, devicePixelRatio: 1 };
  const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const bridge = ctx.zuThemeCreatePixiRenderer({ document: doc, window: win, root,
    quality: 'adaptive', isCurrent: () => true,
    onFault: (reason) => faults.push(reason), scope: { defer() { } } });
  assert.notEqual(bridge, null);
  assert.equal(await bridge.mount({ viewport: { width: 200, height: 100 } }), true);
  const onLost = bus.handlers.get('contextlost') || [], onRestored = bus.handlers.get('contextrestored') || [];
  assert.ok(onLost.length >= 1 && onRestored.length >= 1, 'bridge 订阅 runtime 的 context 事件');
  /* 快速恢复：pause → resume，无故障回退 */
  onLost[0]();
  assert.deepEqual(paused, ['context_lost']);
  onRestored[0]();
  assert.deepEqual(resumed, ['context_restored']);
  assert.deepEqual(faults, []);
  /* 持续丢失：20s 计时器到期 → onFault＋冷却戳 */
  onLost[0]();
  assert.equal(timers.size >= 1, true, '丢失计时器在场');
  for (const [, fn] of [...timers.entries()]) fn();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(faults, ['context_lost_timeout'], '20s 不可恢复 → 受控回退');
  assert.ok(ctx.ZU_THEME_ENGINE.contextLostCooldownUntil > 0, '冷却戳已置位');
  /* 冷却门：工厂在冷却期内拒绝创建 Pixi */
  assert.equal(ctx.zuThemeCreateEngineRenderer({ quality: 'adaptive' }), null, '冷却期内工厂拒绝 Pixi');
  ctx.ZU_THEME_ENGINE.contextLostCooldownUntil = 0;
  const again = ctx.zuThemeCreateEngineRenderer({ quality: 'adaptive', window: { devicePixelRatio: 1, setTimeout, clearTimeout }, document: doc, root });
  assert.notEqual(again, null, '冷却到期恢复创建（无永久锁）');
  again.dispose();
  bridge.dispose();
});

test('A02-03 init 超时：挂起的 runtime.mount 15s 后被裁决失败并 dispose', async () => {
  const timers = new Map(); let timerId = 0;
  let disposedCount = 0;
  const hangingRuntime = { events: { on: () => () => { } },
    setScene() { }, mount: () => new Promise(() => { }), getStatus: () => ({ renderer: 'pixi' }),
    pause() { }, resume() { }, update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { },
    dispose() { disposedCount++; } };
  const ctx = bridgeContext({ raxCreateThemeFxRuntime: () => hangingRuntime });
  const win = { setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); }, devicePixelRatio: 1 };
  const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const bridge = ctx.zuThemeCreatePixiRenderer({ document: doc, window: win, root,
    quality: 'adaptive', isCurrent: () => true, onFault() { }, scope: { defer() { } } });
  const mountPromise = bridge.mount({ viewport: { width: 200, height: 100 } });
  const pending = [...timers.entries()];
  assert.ok(pending.length >= 1, '初始化超时计时器在场');
  for (const [, fn] of pending) fn();   // 15s 超时到期
  assert.equal(await mountPromise, false, '挂起的 mount 被超时裁决为失败');
  assert.ok(disposedCount >= 1, 'runtime 已被 dispose（GPU 资源不悬挂）');
  assert.equal(bridge.ready, false);
});

test('A02-04 C4 裁决消费：updateHost/resume/suspend 拒绝如实上浮', async () => {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const fx = makeFakeFx();
  const context = pack.loadFragments(['02-core', '01-config', '03-runtime', '10-snow-physics', '11-render', '12-snow-audio', '13-engine-bridge', '14-snow-input', '15-snow-pack'],
    { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_DEBUG: [], ZU_TOKENS: TOKENS, L: (zh) => zh, PIXI: FAILING_PIXI, FX: fx.stub });
  context.zuThemeCreateEngineRenderer = () => null;   // Canvas2D 在场（真实口径：eco/无 WebGL2）
  function target() { const events = new Map(); return { events, addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); } }; }
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; }, querySelectorAll: () => [] };
  const mountSpy = { count: 0, instances: [] };
  const mountCtxs = [];
  const provider = context.zuThemeSnowProvider({ document: dom.doc, window: dom.win, root, rng: () => 0.5, now: () => Date.now(), isCurrent: (gen) => gen === 7,
    enableInteraction: false });
  {
    const realProviderCreate = provider.create.bind(provider);
    provider.create = () => {   // 桩实例级 mount（manifest.create 产物才是 runtime 持有的 provider）
      const inst = realProviderCreate();
      const realInstMount = inst.mount.bind(inst);
      inst.mount = (ctx) => { mountSpy.count++; mountSpy.instances.push(inst); mountCtxs.push(ctx); return realInstMount(ctx); };
      return inst;
    };
  }
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  const host = { hostId: 'zcode', visible: true, focused: true, busy: false, reduceMotion: false, appearance: 'dark',
    viewport: { width: 200, height: 100 }, surfaces: [{ id: 'a', epoch: 1, rect: { x: 0, y: 0, width: 200, height: 100 } }],
    capabilities: provider.manifest.capabilities.slice(), channels: ['foreground', 'interaction'] };
  const settings = context.zuSnowSettingsContract().defaults();
  const config = { revision: 1, activeThemeId: 'snowtale', settings };
  assert.ok((await runtime.reconcile(config, host)).ok);
  /* A02-04：updateHost/resume/suspend 的后端拒绝必须如实上浮（runtime 持有的是 create() 产物实例） */
  const inst = mountSpy.instances[mountSpy.instances.length - 1];
  assert.ok(inst, '活跃 provider 实例在场');
  const realUpdate = inst.updateHost;
  inst.updateHost = () => false;
  const movedHost = { ...host, viewport: { width: 260, height: 130 },
    surfaces: [{ id: 'a', epoch: 2, rect: { x: 0, y: 0, width: 260, height: 130 } }] };
  const mountsBefore = mountSpy.count;
  const refused = await runtime.reconcile(config, movedHost);
  /* C4 回落语义：拒绝 → hostOnlyChange 为假 → 落穿整组重挂（新实例接管，geometryState 保积雪） */
  assert.ok(refused === true || (refused && refused.ok === true), '拒绝后落穿重挂恢复');
  assert.ok(mountSpy.count > mountsBefore, '拒绝触发重挂（fresh provider instance）');
  inst.updateHost = realUpdate;
  /* resume 拒绝：resume_refused 走失败路径（patch 重挂后的最新实例） */
  const latest = mountSpy.instances[mountSpy.instances.length - 1];
  latest.resume = () => false;
  runtime.park('covered');
  const resumeRefused = await runtime.reconcile(config, host);
  assert.ok(resumeRefused === false || resumeRefused.ok === false, 'resume 拒绝走失败路径');
  latest.resume = () => true;
  /* suspend 拒绝：park false 且状态不虚报 suspended */
  latest.suspend = () => false;
  assert.equal(runtime.park('covered'), false, 'suspend 拒绝 park 返回 false');
  runtime.shutdown();
});
