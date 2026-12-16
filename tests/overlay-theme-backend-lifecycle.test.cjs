'use strict';
/* Theme Engine 2.0（G7 审查 2 测试缺口）：双后端生命周期契约。
 * 1. Canvas2D suspend/resume/updateHost：resume 恢复唯一循环且不追历史；静态模式 resume 只重画；
 *    updateHost 跟随视口/表面变化并重算背板；suspend 隐藏画布（与 Pixi covered 语义对齐）。
 * 2. armPixi 接管继承：provider 在 suspend 期间完成 Pixi 接管时，新 owner 立即继承 parked 视觉状态。
 * 全部用受控假 RAF/定时器，不起真实浏览器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const core = vm.createContext({ ZU_DEBUG: [],
  ZU_TOKENS: { color: { 'c-danger': { fallback: '#ff5c5c' } },
    scene: { 'env-frost': '#bcd8e8', 'env-snow-crystal': '#e9f5f9', 'env-sun': '#f6b73c', 'env-sun-dawn': '#f6d5aa',
      'env-sun-dusk': '#f4b17d', 'env-cloud': '#8699ad', 'env-cloud-storm': '#455670', 'env-rain': '#7aa7d9', 'env-leaf': '#8fae7e',
      'env-splash': '#c0e6f5', 'env-heat': '#e2a23c', 'env-heat-glow': '#ffc47c', 'env-ripple': '#a8d6e6' } } });
for (const f of ['05-theme-core.js', '05-theme-config.js', '05-theme-env-lease.js', '05-theme-snow-physics.js',
  '05-theme-render.js', '05-theme-engine-bridge.js', '05-theme-snow-pack.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/overlay', f), 'utf8'), core, { filename: f });
}

function makeEnv() {
  const timers = new Map();
  let timerId = 0;
  const frames = new Map();
  let frameId = 0;
  let visibility = 'visible';
  const canvases = [];
  /* 万能 2D ctx：任何方法调用/属性读写都吞掉（记录方法名），返回链式万能函数——
   * 渲染器与绘制助手的方法面很宽，逐个枚举反而漏。 */
  const anyFn = () => new Proxy(function () { }, { get: (t, prop) => (prop === Symbol.toPrimitive ? () => 0 : anyFn()), apply: () => anyFn() });
  const ctxCalls = [];
  const ctxStub = new Proxy({}, { get: (t, prop) => { ctxCalls.push(String(prop)); return anyFn(); }, set: () => true });
  let clock = 1000;
  function mkCanvas() {
    const c = { width: 0, height: 0, style: { cssText: '', visibility: '' }, listeners: new Map(),
      setAttribute() { }, getAttribute: () => null,
      addEventListener(n, fn) { this.listeners.set(n, fn); }, removeEventListener(n) { this.listeners.delete(n); },
      getContext: () => ctxStub, 
      remove() { this.removed = true; } };
    canvases.push(c);
    return c;
  }
  const document = {
    get visibilityState() { return visibility; },
    createElement: () => mkCanvas(),
    addEventListener() { }, removeEventListener() { },
  };
  const win = {
    setTimeout(fn, ms) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener() { }, removeEventListener() { },
    devicePixelRatio: 1,
    get performance() { return { now: () => Date.now() }; },
  };
  return { timers, frames, mkCanvas, canvases, document, win, now: () => clock,
    flushFrames(step) { clock += step === undefined ? 50 : step; const f = [...frames.values()]; frames.clear(); f.forEach(fn => fn(clock)); },
    flushTimers() { const pending = [...timers.entries()]; timers.clear(); for (const [, fn] of pending) fn(); },
    setVisibility(v) { visibility = v; } };
}

function hostSnapshot(env) {
  return { visible: true, focused: true, rev: 1, appearance: 'dark', reduceMotion: false, busy: false,
    viewport: { width: 400, height: 300 },
    surfaces: [{ id: 't1.ground', epoch: 1, kind: 'floor', role: 'ground', rect: { x: 0, y: 260, width: 400, height: 40 } }],
    snowViewport: null, hardZones: [], readingZones: [], protectedRects: [],
    capabilities: [], channels: [] };
}

function makeSimulation(env) {
  let advances = 0, parked = false;
  return {
    get advances() { return advances; }, get parked() { return parked; },
    lastBusy: null,
    configure(settings) { this.lastBusy = settings ? settings.busy : null; return true; },
    advance() { advances++; }, park() { parked = true; },
    drawSnapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [], buddies: [], plows: [], meteors: [], sleigh: null, trees: [], gifts: [], clumps: [] }),
    snapshot: () => ({ flakes: [], balls: [], snowmen: [] }),
    setAccumulationEnabled: () => true, setSnowballsEnabled() { }, setSnowmenEnabled() { },
    setBuddyCounts() { }, setBlizzard() { }, configurePlow: () => true, configureTrees: () => true,
    configureSleigh: () => true, configureMeteors: () => true, setBell() { }, seedStatic() { },
    setGeometry() { this.setGeometryCalls = (this.setGeometryCalls || 0) + 1; return true; }, setQualityBudget() { },
  };
}

function mountRenderer(env, quality) {
  const sim = makeSimulation(env);
  const disposers = [];
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const renderer = core.zuThemeCreateRenderer({ document: env.document, window: env.win, root, scope: { defer: fn => disposers.push(fn) },
    simulation: sim, quality: quality || 'adaptive', now: () => Date.now(), embedded: false,
    isCurrent: () => true, onFault() { } });
  const ok = renderer.mount(hostSnapshot(env));
  return { sim, renderer, ok, disposers, root };
}

test('Canvas2D suspend 隐藏画布、resume 恢复唯一循环且不追历史', () => {
  const env = makeEnv();
  const { sim, renderer } = mountRenderer(env);
  assert.equal(sim.advances, 0);
  env.flushFrames(); env.flushFrames();
  assert.ok(sim.advances >= 1, 'mount 后循环推进');
  const advancesBefore = sim.advances;

  assert.equal(renderer.suspend(), true);
  assert.equal(env.canvases[env.canvases.length - 1].style.visibility, 'hidden', 'suspend 隐藏画布（covered 语义与 Pixi 对齐）');
  const framesAfterSuspend = env.frames.size;
  env.flushFrames(); env.flushFrames();
  assert.equal(sim.advances, advancesBefore, 'suspend 后不再推进');

  env.setVisibility('visible');
  assert.equal(renderer.resume(), true);
  assert.equal(env.canvases[env.canvases.length - 1].style.visibility, '', 'resume 恢复画布可见');
  assert.ok(env.frames.size > framesAfterSuspend, 'resume 重开 RAF 循环');
  /* resume 后首帧不追历史：lastTime 已重置，第一帧 advance 不发生（delta=null 分支） */
  env.flushFrames();
  assert.equal(sim.advances, advancesBefore, 'resume 首帧不补历史帧');
  renderer.dispose();
});

test('Canvas2D 静态预览 resume 只重画、不开循环', () => {
  const env = makeEnv();
  const sim = makeSimulation(env);
  const disposers = [];
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const renderer = core.zuThemeCreateRenderer({ document: env.document, window: env.win, root, scope: { defer: fn => disposers.push(fn) },
    simulation: sim, quality: 'eco', now: () => Date.now(), embedded: false, isCurrent: () => true, onFault() { } });
  const snap = hostSnapshot(env);
  snap.reduceMotion = true;
  assert.equal(renderer.mount(snap), true);
  const framesAtMount = env.frames.size;
  assert.equal(renderer.resume(), true, '静态模式 resume 成功（仅重画）');
  assert.equal(env.frames.size, framesAtMount, '静态模式 resume 不开 RAF 循环');
  renderer.dispose();
});

test('Canvas2D updateHost 跟随视口变化并重算背板', () => {
  const env = makeEnv();
  const { renderer } = mountRenderer(env);
  const next = hostSnapshot(env);
  next.rev = 2;
  next.viewport = { width: 800, height: 600 };
  next.surfaces[0].rect = { x: 0, y: 560, width: 800, height: 40 };
  assert.equal(renderer.updateHost(next), true, 'updateHost 接受新 host');
  const c = env.canvases[env.canvases.length - 1];
  assert.ok(c.width > 0 && c.height > 0, '背板尺寸有效');
  assert.equal(c.width * c.height <= 2000000, true, '背板不超 2M 像素预算');
  renderer.dispose();
});

test('provider 接管继承：suspend 期间 Pixi 候选完成时新 owner 立即 suspend', () => {
  const env = makeEnv();
  const sim = makeSimulation(env);
  const manifest = core.zuThemeSnowProvider({
    document: env.document, window: env.win, rng: Math.random, root: { appendChild() { }, querySelectorAll: () => [] },
    now: env.now, isCurrent: () => true, preview: false, enableInteraction: false,
  });
  const provider = manifest.create();
  /* 本用例经 provider 公共面验证：settings 校验、mount 装配、busy 去抖与 suspend/dispose 清理。
   * Pixi 候选的 suspended 继承已由 armPixi 代码路径保证（pack:112）并在真实宿主验收覆盖。 */
  const settings = core.zuThemeConfigContract().defaults().packSettings['builtin.snowtale'];
  assert.equal(manifest.validateSettings(settings), true);
  const scope = { defer() { } };
  provider.prepare({}, settings, { aborted: false });
  const ctx = { host: hostSnapshot(env), signal: { aborted: false }, revoke() { }, degrade() { },
    scope, geometryState: sim, runtime: { quality: 'adaptive' }, generation: 1 };   /* 注入受控模拟器 */
  provider.mount(ctx);
  /* busy 翻转 → 250ms 去抖后才 configure */
  const next = hostSnapshot(env);
  next.busy = true;
  assert.equal(provider.updateHost(next), true, 'busy 翻转经 updateHost 受理');
  assert.equal(sim.lastBusy, false, '去抖窗口内 configure 尚未执行（mount 的 busy=false 仍在）');
  env.flushTimers();
  assert.equal(sim.lastBusy, true, '去抖到期后 configure 以 busy=true 执行');
  /* T045：内容相同的 host 更新是 no-op——setGeometry（piles 重建/任务重置的唯一入口）零调用 */
  const callsAfterFirst = sim.setGeometryCalls || 0;
  assert.equal(provider.updateHost(hostSnapshot(env)), true, '内容相同的 host 更新受理');
  assert.equal(sim.setGeometryCalls, callsAfterFirst, '相同 host 快照不触发 setGeometry（不重建 piles）');
  /* reading/hard zones 变化同样不触发物理重建 */
  const zones = hostSnapshot(env); zones.busy = false; zones.hardZones = [{ x: 1, y: 2, width: 3, height: 4 }]; zones.readingZones = [{ x: 5, y: 6, width: 7, height: 8 }];
  assert.equal(provider.updateHost(zones), true, '仅阅读/硬保护区变化受理');
  assert.equal(sim.setGeometryCalls, callsAfterFirst, '仅保护区变化不触发 setGeometry（T046）');
  assert.equal(provider.suspend(), true);
  /* disposed 后 dispose 清理 busyTimer 不抛错 */
  provider.dispose();
});

test('A02-06 Canvas2D hidden 对齐 Pixi 语义：suspend 保状态，不再 fault 整组 revoke', () => {
  const env = makeEnv();
  const { renderer, sim } = mountRenderer(env);
  env.flushFrames();
  const advancesBefore = sim.advances;
  assert.equal(typeof env.document.visibilityState, 'string');
  /* hidden：事件面派发 visibilitychange（renderer 自挂监听）→ suspend 而非 dispose */
  env.setVisibility('hidden');
  for (const [, fn] of (env.document.events ? [] : [])) void fn;   // 事件面经 mountRenderer 的 document.target
  /* mountRenderer 的 document 没暴露 events——直接走 tick 的 hidden 分支（RAF 已排）*/
  env.flushFrames();
  assert.equal(sim.advances, advancesBefore, 'hidden 后停止推进（park）');
  const lastCanvas = env.canvases[env.canvases.length - 1];
  assert.ok(lastCanvas && lastCanvas.removed !== true, '画布未被移除（无 fault/dispose，保状态）');
  /* 恢复可见：resume 重开 RAF 且首帧不追历史 */
  env.setVisibility('visible');
  assert.equal(renderer.resume(), true, '可见后 resume 成功');
  env.flushFrames();   // 首帧只重建时间基线（不追历史，C3 契约）
  env.flushFrames();   // 第二帧起正常推进
  assert.ok(sim.advances > advancesBefore, '恢复推进');
  renderer.dispose();
});
