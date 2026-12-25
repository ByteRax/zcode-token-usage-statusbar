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
  const defaults = { scope: 'workspace', density: 950, flakeSize: 1.65, wind: 0.7, maxPileDepth: 44, accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true, blizzard: true, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 1, plowStyle: 'ice', plowSpeed: 1.8, trees: true, treePlacement: 'both', sleigh: true, santa: true, sleighIntervalMin: 5, sleighRelease: true, bell: false, gifts: true, meteors: true, aiWeatherEnabled: true, pointerWindEnabled: true, buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 };
  function boot(n) {
    return { instance: String(n).repeat(32), nonce: String(n + 1).repeat(32), themeId: 'snowtale', version: pack.entryVersion(),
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
  return pack.loadFragments(['02-core', '10-snow-physics', '16-wind-field', '17-mpm-solver', '18-mpm-patches', '28-cornice', '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '48-render-report', '24-mpm-auto-mode', '11-render', '12-snow-audio', '13-engine-bridge', '39-snow-display', '40-scene-assets', '41-scene-pile-mesh', '42-scene', '43-decor-layout', '44-snow-ladder', '45-snow-flake-batch'],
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

test('SnowFX v2 减少动态效果：freeze 停时钟留画面；updateHost／resume／上下文恢复只补一帧、时钟不重启；resize 后补画；dispose 释放', async () => {
  const timers = new Map(); let timerId = 0;
  const bus = { handlers: new Map(), on(n, fn) { (this.handlers.get(n) || this.handlers.set(n, []).get(n)).push(fn); return () => {}; }, emit(n) { for (const fn of this.handlers.get(n) || []) fn(); } };
  const paused = [], resumed = [], winEvents = new Map();
  let renders = 0, sceneRenders = 0, liveScene = null;
  const fakeRuntime = { events: bus,
    setScene(scene) { liveScene = scene; if (scene && scene.render) { const real = scene.render; scene.render = function () { sceneRenders++; return real.apply(this, arguments); }; } },
    mount: async () => true, getStatus: () => ({ renderer: 'pixi' }),
    pause(reason) { paused.push(reason); }, resume(reason) { resumed.push(reason); },
    update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { }, dispose() { },
    renderer: { render() { renders++; }, canvas: { style: { visibility: '' } } } };
  const ctx = bridgeContext({ raxCreateThemeFxRuntime: () => fakeRuntime });
  const win = { setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); }, devicePixelRatio: 1,
    addEventListener(n, fn) { winEvents.set(n, fn); }, removeEventListener(n) { winEvents.delete(n); } };
  const docEvents = new Map();
  const doc = { visibilityState: 'visible', addEventListener(n, fn) { docEvents.set(n, fn); }, removeEventListener(n) { docEvents.delete(n); } };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const bridge = ctx.zuThemeCreatePixiRenderer({ document: doc, window: win, root,
    quality: 'adaptive', isCurrent: () => true, onFault() { }, scope: { defer() { } } });
  assert.equal(await bridge.mount({ viewport: { width: 200, height: 100 } }), true);
  assert.equal(timers.size, 0, '挂载成功后 15s 初始化超时计时器随即撤销，不把挂载闭包拖到到期（P5 复审 R2）');
  assert.equal(bridge.frozen, false); assert.equal(bridge.diagnostics().frozen, false);
  assert.equal(renders, 0, '接管前还没有帧（时钟刚启动、rAF 未到）');
  /* 桥接诊断带出雪花绘制路径与回退原因——设置面板「兼容性诊断」经 runtime.status().liveBudget 读这里（P5 复审 R3） */
  const realGetStats = liveScene.getStats;
  liveScene.getStats = () => ({ backend: 'webgl2', qualityTier: 0, qualityReason: 'policy_adaptive', pileGlsl: 'es300', flakePath: 'sprite', flakePathFallback: 'not-webgl2' });
  assert.deepEqual([bridge.diagnostics().flakePath, bridge.diagnostics().flakePathFallback, bridge.diagnostics().backend], ['sprite', 'not-webgl2', 'webgl2'],
    '诊断带出 flakePath／flakePathFallback');
  liveScene.getStats = realGetStats;
  assert.equal(bridge.freeze(), true, '首次冻结＝状态变化');
  assert.deepEqual(paused, ['reduced_motion'], '冻结即停时钟');
  assert.deepEqual([renders, sceneRenders], [1, 1], '冻结先画一帧再停：画布上是一帧成型雪景，不是空白（P5 复审 R5）');
  assert.equal(bridge.freeze(), false, '重复冻结无副作用'); assert.equal(paused.length, 1); assert.equal(renders, 1, '重复冻结不重画');
  /* 宿主热更新：只补一帧（场景重排一次＋提交一次），不 resume */
  const r0 = renders;
  assert.equal(bridge.updateHost({ appearance: 'dark', viewport: { width: 300, height: 120 }, surfaces: [] }), true);
  assert.equal(renders, r0 + 1, 'updateHost 补一帧'); assert.equal(resumed.length, 0, '时钟不重启');
  /* 遮挡揭开：补一帧、保持停住；盖住期间的可见性变化不补帧（画面被盖着） */
  bridge.suspend(); assert.equal(fakeRuntime.renderer.canvas.style.visibility, 'hidden');
  const rCovered = renders;
  docEvents.get('visibilitychange')();
  assert.equal(renders, rCovered, '盖住时不补帧');
  bridge.resume(); assert.equal(fakeRuntime.renderer.canvas.style.visibility, '');
  assert.equal(renders, r0 + 2, 'resume 补一帧'); assert.deepEqual(resumed, [], '冻结态 resume 不启动时钟');
  /* 外观切换与上下文恢复同样只补一帧 */
  bridge.setAppearance('light'); assert.equal(renders, r0 + 3);
  bus.emit('contextlost'); bus.emit('contextrestored');
  assert.equal(renders, r0 + 4, '上下文恢复补一帧'); assert.deepEqual(resumed, [], '恢复后仍冻结');
  assert.deepEqual(paused, ['reduced_motion', 'covered', 'context_lost'], '遮挡与丢失照常 pause（幂等，时钟始终停着）');
  /* 窗口 resize（FX 重设画布背板）后补画一帧 */
  assert.equal(typeof winEvents.get('resize'), 'function', '冻结后监听窗口 resize');
  /* 窗口隐藏再显示（visibilitychange）：冻结态同样只补一帧、时钟不重启（P5 复审 R2） */
  assert.equal(typeof docEvents.get('visibilitychange'), 'function', '桥接监听 visibilitychange');
  doc.visibilityState = 'hidden'; docEvents.get('visibilitychange')();
  doc.visibilityState = 'visible'; docEvents.get('visibilitychange')();
  assert.equal(renders, r0 + 5, '隐藏再显示补一帧'); assert.deepEqual(resumed, [], '冻结态的可见性变化不重启时钟');
  assert.equal(bridge.frozen, true);
  const r1 = renders, timersBefore = timers.size;
  winEvents.get('resize')();
  assert.equal(timers.size, timersBefore + 1, '补画走 80ms 去抖');
  winEvents.get('resize')();
  assert.equal(timers.size, timersBefore + 1, '连续 resize 合并成一次补画');
  const last = Math.max(...timers.keys());
  timers.get(last)(); timers.delete(last);   // 夹具里触发过的计时器要手动出表（真实时钟触发即出队）
  assert.equal(renders, r1 + 1, 'resize 后补一帧');
  assert.ok(sceneRenders >= 5, '每次补帧都让场景按当前宿主重排（实测 ' + sceneRenders + ' 次）');
  bridge.dispose();
  assert.equal(winEvents.size, 0, 'dispose 释放 resize 监听'); assert.equal(timers.size, timersBefore, 'dispose 清掉补画计时器');
});

test('失焦降频：blur 切 30fps rAF 门控并通知场景暂停阶梯观测；focus／隐藏／遮挡／丢失上下文／dispose 正确切换与释放', async () => {
  const bus = { handlers: new Map(), on(n, fn) { (this.handlers.get(n) || this.handlers.set(n, []).get(n)).push(fn); return () => {}; }, emit(n) { for (const fn of this.handlers.get(n) || []) fn(); } };
  const paused = [], resumed = [], throttledCalls = [], steps = [], winEvents = new Map(), docEvents = new Map();
  const rafs = new Map(); let rafId = 0, renders = 0, sceneRenders = 0;
  const fakeRuntime = { events: bus,
    setScene(scene) {
      if (scene) {
        scene.setThrottled = (v) => throttledCalls.push(v);
        scene.step = (dt) => steps.push(dt);
        scene.render = () => { sceneRenders++; };
      }
    },
    mount: async () => true, getStatus: () => ({ renderer: 'pixi' }),
    pause(reason) { paused.push(reason); }, resume(reason) { resumed.push(reason); },
    update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { }, dispose() { },
    renderer: { ready: true, contextLost: false, render() { renders++; }, canvas: { style: { visibility: '' } } } };
  const resCount = { listeners: 0 };
  const res = { add(k, n) { if (k === 'listeners') resCount.listeners += n; } };
  const ctx = bridgeContext({ raxCreateThemeFxRuntime: () => fakeRuntime });
  const win = {
    setTimeout() { return 1; }, clearTimeout() { }, devicePixelRatio: 1,
    requestAnimationFrame(fn) { rafs.set(++rafId, fn); return rafId; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    addEventListener(n, fn) { winEvents.set(n, fn); }, removeEventListener(n) { winEvents.delete(n); }
  };
  const doc = { visibilityState: 'visible', hasFocus: () => true,
    addEventListener(n, fn) { docEvents.set(n, fn); }, removeEventListener(n) { docEvents.delete(n); } };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const bridge = ctx.zuThemeCreatePixiRenderer({ document: doc, window: win, root, res,
    quality: 'adaptive', isCurrent: () => true, onFault() { }, scope: { defer() { } } });
  assert.equal(await bridge.mount({ viewport: { width: 200, height: 100 } }), true);
  assert.equal(rafs.size, 0, '聚焦态不挂桥接 30fps rAF');
  assert.equal(paused.length, 0);

  const flushRaf = (t) => {
    const entries = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of entries) fn(t);
  };
  /* 失焦：暂停 fx 60fps 时钟，改挂 30fps rAF 门控 */
  winEvents.get('blur')();
  assert.deepEqual(paused, ['blur_throttle']);
  assert.deepEqual(throttledCalls.slice(-1), [true]);
  assert.equal(rafs.size, 1);

  flushRaf(0);      // 起点 0ms（验证 throttleLastAt 使用 null 而不是 0）：必画首帧
  assert.deepEqual([renders, sceneRenders], [1, 1]);
  flushRaf(16.6);   // 16.6ms（60Hz 第 2 拍）：跳过
  assert.deepEqual([renders, sceneRenders], [1, 1]);
  flushRaf(32.8);   // 32.8ms（留 2ms 容差）：照画，推进 ~0.0328s 物理 dt
  assert.deepEqual([renders, sceneRenders], [2, 2]);
  assert.ok(steps[1] > 0.031 && steps[1] < 0.035, 'dt=' + steps[1]);

  /* 失焦期间 hide → visible：停 rAF，恢复时仍进 30fps 门控而不唤醒 60fps 时钟 */
  doc.visibilityState = 'hidden'; docEvents.get('visibilitychange')();
  assert.equal(rafs.size, 0);
  doc.visibilityState = 'visible'; docEvents.get('visibilitychange')();
  assert.equal(rafs.size, 1);
  assert.equal(resumed.length, 0, '失焦态 visible 不恢复 60fps 时钟');

  /* 失焦期间 suspend → resume：同样停/回 30fps 门控 */
  bridge.suspend();
  assert.equal(rafs.size, 0);
  bridge.resume();
  assert.equal(rafs.size, 1);
  assert.equal(resumed.length, 0, '失焦态 resume 不恢复 60fps 时钟');

  /* 失焦期间 contextlost → contextrestored：停/回 30fps 门控 */
  bus.emit('contextlost');
  assert.equal(rafs.size, 0);
  bus.emit('contextrestored');
  assert.equal(rafs.size, 1);
  assert.equal(resumed.length, 0, '失焦态 contextrestored 不恢复 60fps 时钟');

  /* 复焦：撤 30fps rAF、解除 throttled、恢复 fx 60fps 时钟 */
  winEvents.get('focus')();
  assert.equal(rafs.size, 0);
  assert.deepEqual(throttledCalls.slice(-1), [false]);
  assert.deepEqual(resumed, ['focus_restored']);

  /* 再次失焦后直接 dispose：rAF 与监听全部归零 */
  winEvents.get('blur')();
  assert.equal(rafs.size, 1);
  bridge.dispose();
  assert.equal(rafs.size, 0);
  assert.equal(winEvents.size, 0);
  assert.equal(docEvents.size, 0);
  assert.equal(resCount.listeners, 0, 'res 监听计数归零');
});

test('SnowFX v2 诊断句柄按身份释放：旧实例晚于新实例释放时，不得删掉新实例挂在 window 上的句柄', async () => {
  const timers = new Map(); let timerId = 0;
  const mkRuntime = () => ({ events: { on: () => () => {}, emit() { } }, setScene(scene) { this.scene = scene; }, mount: async () => true,
    getStatus: () => ({ renderer: 'pixi' }), pause() { }, resume() { }, update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { }, dispose() { } });
  const win = { setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); }, devicePixelRatio: 1,
    addEventListener() { }, removeEventListener() { } };
  const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const opts = () => ({ document: doc, window: win, root, quality: 'adaptive', isCurrent: () => true, onFault() { }, scope: { defer() { } } });
  /* 每次包实例化各有一份模块状态（ZU_THEME_ENGINE）：两个 context＝同一隔离世界里的新旧两个包实例 */
  const ctxA = bridgeContext({ raxCreateThemeFxRuntime: () => mkRuntime() });
  const ctxB = bridgeContext({ raxCreateThemeFxRuntime: () => mkRuntime() });
  const first = ctxA.zuThemeCreatePixiRenderer(opts());
  assert.equal(await first.mount({ viewport: { width: 200, height: 100 } }), true);
  assert.equal(typeof win.__raxSceneStats, 'object');
  /* 同一隔离世界里新实例接管（候选先出首帧再交接）：句柄被新实例覆盖 */
  const second = ctxB.zuThemeCreatePixiRenderer(opts());
  assert.equal(await second.mount({ viewport: { width: 200, height: 100 } }), true);
  first.dispose();   // 旧实例晚释放
  assert.equal(typeof win.__raxSceneStats, 'object', '新实例的 __raxSceneStats 还在');
  assert.equal(typeof win.__raxGeometrySnapshot, 'object'); assert.equal(typeof win.__raxTree, 'object');
  assert.equal(win.__raxSnowDebug, false, '新实例的调试开关还在');
  assert.equal(second.updateHost({ appearance: 'dark', viewport: { width: 300, height: 120 }, surfaces: [] }), true, '新实例照常热更新（桩 runtime 不挂场景，几何快照为 null 属预期）');
  assert.equal(win.__raxGeometrySnapshot, null);
  second.dispose();
  assert.equal(win.__raxSceneStats, undefined, '自己挂的句柄自己释放'); assert.equal(win.__raxGeometrySnapshot, undefined);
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
  const context = pack.loadFragments(['02-core', '01-config', '03-runtime', '10-snow-physics', '16-wind-field', '17-mpm-solver', '18-mpm-patches', '28-cornice', '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '31-mouse-snow', '48-render-report', '24-mpm-auto-mode', '11-render', '12-snow-audio', '13-engine-bridge', '14-snow-input', '15-snow-pack', '39-snow-display', '43-decor-layout'],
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
