'use strict';
/* 2.1 R05 引擎热换受控重建回归（全真 runtime 链路）：活跃 Pixi 后端在收到主进程 loaded 事件且
 * __build 变化时经 ctx.revoke 真实释放本轮（provider.dispose → 旧后端 dispose，无双画布/双 RAF
 * 驻留），geometryState 保留模拟器状态；同 build / eco-Canvas2D 不触发。反例源自 CP1 审查
 * A02-01/A02-02（evidence/review/agent-02-render-lifecycle-findings.md）：仅重执行 IIFE 不构成
 * 活跃场景热更新。夹具形态取自 overlay-theme-snow-pack.test.cjs（真 registry/broker/runtime）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({ ZU_DEBUG: [], ZU_TOKENS: { color: { 'c-danger': { fallback: '#ff5c5c' } },
  scene: { 'env-frost': '#bcd8e8', 'env-snow-crystal': '#e9f5f9', 'env-sun': '#f6b73c', 'env-sun-dawn': '#f6d5aa',
    'env-sun-dusk': '#f4b17d', 'env-cloud': '#8699ad', 'env-cloud-storm': '#455670', 'env-rain': '#7aa7d9', 'env-leaf': '#8fae7e' } } });
for (const name of ['05-theme-core.js', '05-theme-config.js', '05-theme-runtime.js', '05-theme-snow-physics.js',
  '05-theme-render.js', '05-theme-engine-bridge.js', '05-theme-snow-pack.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay', name), 'utf8'), context);
}
const realCreateEngineRenderer = context.zuThemeCreateEngineRenderer;   // 真工厂（含 A04-02 冷却门）；各用例桩化后用它还原

function setup() {
  function target() { const events = new Map(); return { events, addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); } }; }
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; },
    querySelectorAll: () => [] };
  let arcs = 0;
  const ctx = { setTransform() {}, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillRect() {}, stroke() {}, arc() { arcs++; }, restore() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() { arcs++; } };
  const doc = Object.assign(target(), { visibilityState: 'visible', hasFocus: () => true,
    createElement() {
      const attributes = new Map();
      return Object.assign(target(), { style: {}, setAttribute(key, value) { attributes.set(key, value); }, getAttribute(key) { return attributes.get(key); },
        getContext: () => ctx, remove() { this.parent.children = this.parent.children.filter(item => item !== this); } });
    } });
  const frames = new Map(); let frame = 0;
  const win = Object.assign(target(), { devicePixelRatio: 2, requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; }, cancelAnimationFrame(id) { frames.delete(id); } });
  const mountSpy = { count: 0, instances: [] };
  const mountCtxs = [];
  const provider = context.zuThemeSnowProvider({ document: doc, window: win, root, rng: () => 0.5, now: () => Date.now(), isCurrent: gen => gen === 7,
    enableInteraction: false });
  if (globalThis.__wrapCreate !== false) {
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
  const settings = context.zuThemeConfigContract().defaults().packSettings['builtin.snowtale'];
  return { root, doc, win, frames, runtime, host, settings, provider, mountSpy, mountCtxs };
}

function fakePixiFactory(buildOf) {
  const created = [];
  context.zuThemeCreateEngineRenderer = () => {
    const fake = { kind: 'pixi', __zuEngineBuild: buildOf(), disposed: false,
      mount: async () => true, dispose() { this.disposed = true; }, suspend() { }, resume() { }, updateHost() { return true; },
      get canvas() { return {}; } };
    created.push(fake);
    return fake;
  };
  return created;
}

const microtasks = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

test('R05 热换：loaded 事件 build 变化 → 真实 revoke 释放旧后端，geometryState 保留', async () => {
  let build = 'v1';
  const created = fakePixiFactory(() => build);
  const f = setup();
  const config = { revision: 1, activeThemeId: 'builtin.snowtale', settings: f.settings };
  const r1 = await f.runtime.reconcile(config, f.host);
  assert.ok(r1.ok);
  console.error('DBG ZU_DEBUG after mount:', JSON.stringify(context.ZU_DEBUG));
  await microtasks();
  assert.equal(created.length, 1, 'armPixi 候选已创建并提交');
  assert.equal(created[0].disposed, false);
  const onLoaded = f.win.events.get('zusage-theme-engine-loaded');
  assert.equal(typeof onLoaded, 'function', 'pack 注册热换 loaded 监听（A02-02 反例：旧实现无触发器）');
  const originalSim = f.mountSpy.instances[0].geometryState();   // 派发前取样（dispose 后 pack 的 geometryState() 返 null）
  build = 'v2';
  onLoaded({ detail: { build: 'v2' } });
  await microtasks();
  assert.equal(created[0].disposed, true, '旧 Pixi 后端经真实释放链 dispose（无双画布/双 RAF 驻留）');
  /* 重建后新后端接续：下一轮 reconcile 以新 build 候选接管；R1a-02：runtime 捕获几何——
   * 新 mount 的 ctx.geometryState 必须仍是同一 simulation 对象（积雪/铲车/雪橇跨重建保留） */
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  await microtasks();
  assert.ok(created.length >= 2, '重建创建新候选');
  assert.equal(created[created.length - 1].disposed, false, '新后端在场');
  const rebuildCtx = f.mountCtxs[f.mountCtxs.length - 1];
  assert.ok(rebuildCtx && rebuildCtx.geometryState === originalSim, '重建复用同一 simulation（AD-1：状态不重播；R1a-02 修复后 revoke 捕获几何）');
  f.runtime.shutdown();
});

test('R05 热换：同 build 事件不触发重建', async () => {
  let build = 'v1';
  const created = fakePixiFactory(() => build);
  const f = setup();
  const config = { revision: 1, activeThemeId: 'builtin.snowtale', settings: f.settings };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  await microtasks();
  const onLoaded = f.win.events.get('zusage-theme-engine-loaded');
  onLoaded({ detail: { build: 'v1' } });
  await microtasks();
  assert.equal(created[0].disposed, false, '同 build 不 revoke 不 dispose');
  f.runtime.shutdown();
});

test('R05 热换：eco/Canvas2D 在场时事件不触发重建', async () => {
  context.zuThemeCreateEngineRenderer = () => null;   // eco：引擎工厂返回 null（真实口径）
  const f = setup();
  const settings = f.settings;
  const config = { revision: 1, activeThemeId: 'builtin.snowtale', settings, runtime: { quality: 'eco' } };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  await microtasks();
  const onLoaded = f.win.events.get('zusage-theme-engine-loaded');
  onLoaded({ detail: { build: 'v9' } });
  await microtasks();
  assert.equal(f.frames.size + f.root.children.length > 0, true, 'Canvas2D 场不受影响');
  f.runtime.shutdown();
  context.zuThemeCreateEngineRenderer = realCreateEngineRenderer;   // 还原真工厂（后续用例要过冷却门）
});


/* 2.1 A04-02：bridge 的 context 丢失受控行为——丢失即 runtime.pause、恢复即 resume；
 * 持续丢失 20s → onFault(context_lost_timeout) ＋ ZU_THEME_ENGINE 冷却戳（工厂 60s 内拒绝 Pixi）。 */
test("A04-02 context 丢失：pause→恢复 resume；持续丢失触发受控回退与冷却门", async () => {
  function target() { const events = new Map(); return { events, addEventListener(n, fn) { events.set(n, fn); }, removeEventListener(n) { events.delete(n); } }; }
  const timers = new Map(); let timerId = 0;
  const doc = Object.assign(target(), { visibilityState: "visible" });
  const win = Object.assign(target(), {
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    devicePixelRatio: 1,
  });
  const bus = { handlers: new Map(), on(n, fn) { (this.handlers.get(n) || this.handlers.set(n, []).get(n)).push(fn); return () => {}; }, emit(n) { for (const fn of this.handlers.get(n) || []) fn(); } };
  const paused = [], resumed = [], faults = [];
  const fakeRuntime = { events: bus,
    setScene() { }, mount: async () => true, getStatus: () => ({ renderer: "pixi" }),
    pause(reason) { paused.push(reason); }, resume(reason) { resumed.push(reason); },
    update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { }, dispose() { } };
  const fakeScene = {};
  win.RaxPixi = { Application: function () { this.stage = { addChild() {} }; this.canvas = { style: {}, setAttribute() {}, parentNode: null, addEventListener() {} }; this.renderer = { type: 1 }; } };
  win.RaxThemeEngine = { __build: "v1",
    createThemeFxRuntime: () => fakeRuntime, createSnowTaleScene: () => fakeScene };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const bridge = context.zuThemeCreatePixiRenderer({ document: doc, window: win, root,
    quality: "adaptive", isCurrent: () => true,
    onFault: (reason) => faults.push(reason), scope: { defer() { } } });
  assert.notEqual(bridge, null);
  assert.equal(await bridge.mount({ viewport: { width: 200, height: 100 } }), true);
  const onLost = bus.handlers.get("contextlost") || [], onRestored = bus.handlers.get("contextrestored") || [];
  assert.ok(onLost.length >= 1 && onRestored.length >= 1, "bridge 订阅 runtime 的 context 事件");
  /* 快速恢复：pause → resume，无故障回退 */
  onLost[0]();
  assert.deepEqual(paused, ["context_lost"]);
  onRestored[0]();
  assert.deepEqual(resumed, ["context_restored"]);
  assert.deepEqual(faults, []);
  /* 持续丢失：20s 计时器到期 → onFault＋冷却戳 */
  onLost[0]();
  assert.equal(timers.size >= 1, true, "丢失计时器在场");
  for (const [, fn] of [...timers.entries()]) fn();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(faults, ["context_lost_timeout"], "20s 不可恢复 → 受控回退");
  assert.ok(context.ZU_THEME_ENGINE.contextLostCooldownUntil > 0, "冷却戳已置位");
  /* 冷却门：工厂在冷却期内拒绝创建 Pixi */
  assert.equal(context.zuThemeCreateEngineRenderer({ quality: "adaptive" }), null, "冷却期内工厂拒绝 Pixi");
  context.ZU_THEME_ENGINE.contextLostCooldownUntil = 0;
  const win2 = Object.assign(target(), { devicePixelRatio: 1 });
  win2.RaxPixi = { Application: function () { this.stage = { addChild() {} }; this.canvas = { style: {}, setAttribute() {}, parentNode: null, addEventListener() {} }; this.renderer = { type: 1 }; } };
  win2.RaxThemeEngine = { __build: "v2", createThemeFxRuntime: () => fakeRuntime, createSnowTaleScene: () => fakeScene };
  const again = context.zuThemeCreateEngineRenderer({ quality: "adaptive", window: win2, document: doc, root });
  assert.notEqual(again, null, "冷却到期恢复创建（无永久锁）");
  again.dispose();
  bridge.dispose();
});

/* 2.1 A02-03：Pixi 初始化超时——mount 挂起 15s 后按失败处置（dispose→Canvas2D 回落），不叠加泄漏。 */
test("A02-03 init 超时：挂起的 runtime.mount 15s 后被裁决失败并 dispose", async () => {
  function target() { const events = new Map(); return { events, addEventListener(n, fn) { events.set(n, fn); }, removeEventListener(n) { events.delete(n); } }; }
  const timers = new Map(); let timerId = 0;
  const doc = Object.assign(target(), { visibilityState: "visible" });
  const win = Object.assign(target(), {
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    devicePixelRatio: 1,
  });
  let disposedCount = 0;
  const hangingRuntime = { events: { on: () => () => { } },
    setScene() { }, mount: () => new Promise(() => { }), getStatus: () => ({ renderer: "pixi" }),
    pause() { }, resume() { }, update() { }, resize() { }, setTheme() { }, setQuality() { }, setReducedMotion() { },
    dispose() { disposedCount++; } };
  win.RaxPixi = { Application: function () { this.stage = { addChild() {} }; this.canvas = { style: {}, setAttribute() {}, parentNode: null, addEventListener() {} }; this.renderer = { type: 1 }; } };
  win.RaxThemeEngine = { __build: "v1", createThemeFxRuntime: () => hangingRuntime, createSnowTaleScene: () => ({}) };
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const bridge = context.zuThemeCreatePixiRenderer({ document: doc, window: win, root,
    quality: "adaptive", isCurrent: () => true, onFault() { }, scope: { defer() { } } });
  const mountPromise = bridge.mount({ viewport: { width: 200, height: 100 } });
  const pending = [...timers.entries()];
  assert.ok(pending.length >= 1, "初始化超时计时器在场");
  for (const [, fn] of pending) fn();   // 15s 超时到期
  assert.equal(await mountPromise, false, "挂起的 mount 被超时裁决为失败");
  assert.ok(disposedCount >= 1, "runtime 已被 dispose（GPU 资源不悬挂）");
  assert.equal(bridge.ready, false);
});


test('A02-04 C4 裁决消费：updateHost/resume/suspend 拒绝如实上浮', async () => {
  context.zuThemeCreateEngineRenderer = () => null;   // Canvas2D 在场
  const f = setup();
  const config = { revision: 1, activeThemeId: 'builtin.snowtale', settings: f.settings };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  /* A02-04：updateHost/resume/suspend 的后端拒绝必须如实上浮（runtime 持有的是 create() 产物实例，patch 实例） */
  const inst = f.mountSpy.instances[f.mountSpy.instances.length - 1];
  assert.ok(inst, '活跃 provider 实例在场');
  const realUpdate = inst.updateHost;
  inst.updateHost = () => false;
  const movedHost = { ...f.host, viewport: { width: 260, height: 130 },
    surfaces: [{ id: 'a', epoch: 2, rect: { x: 0, y: 0, width: 260, height: 130 } }] };
  const mountsBefore = f.mountSpy.count;
  const refused = await f.runtime.reconcile(config, movedHost);
  /* C4 回落语义：拒绝 → hostOnlyChange 为假 → 落穿整组重挂（新实例接管，geometryState 保积雪） */
  assert.ok(refused === true || (refused && refused.ok === true), '拒绝后落穿重挂恢复');
  assert.ok(f.mountSpy.count > mountsBefore, '拒绝触发重挂（fresh provider instance）');
  inst.updateHost = realUpdate;
  /* resume 拒绝：resume_refused 走失败路径（patch 重挂后的最新实例） */
  const latest = f.mountSpy.instances[f.mountSpy.instances.length - 1];
  latest.resume = () => false;
  f.runtime.park('covered');
  const resumeRefused = await f.runtime.reconcile(config, f.host);
  assert.ok(resumeRefused === false || resumeRefused.ok === false, 'resume 拒绝走失败路径');
  latest.resume = () => true;
  /* suspend 拒绝：park false 且状态不虚报 suspended */
  latest.suspend = () => false;
  assert.equal(f.runtime.park('covered'), false, 'suspend 拒绝 park 返回 false');
  f.runtime.shutdown();
});
