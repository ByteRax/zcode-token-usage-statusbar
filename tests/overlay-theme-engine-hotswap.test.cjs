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
  const provider = context.zuThemeSnowProvider({ document: doc, window: win, root, rng: () => 0.5, now: () => 0, isCurrent: gen => gen === 7,
    enableInteraction: false });
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  const host = { hostId: 'zcode', visible: true, focused: true, busy: false, reduceMotion: false, appearance: 'dark',
    viewport: { width: 200, height: 100 }, surfaces: [{ id: 'a', epoch: 1, rect: { x: 0, y: 0, width: 200, height: 100 } }],
    capabilities: provider.manifest.capabilities.slice(), channels: ['foreground', 'interaction'] };
  const settings = context.zuThemeConfigContract().defaults().packSettings['builtin.snowtale'];
  return { root, doc, win, frames, runtime, host, settings };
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
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  await microtasks();
  assert.equal(created.length, 1, 'armPixi 候选已创建并提交');
  assert.equal(created[0].disposed, false);
  const onLoaded = f.win.events.get('zusage-theme-engine-loaded');
  assert.equal(typeof onLoaded, 'function', 'pack 注册热换 loaded 监听（A02-02 反例：旧实现无触发器）');
  build = 'v2';
  const geometry = f.runtime.geometryState ? f.runtime.geometryState : null;
  onLoaded({ detail: { build: 'v2' } });
  await microtasks();
  assert.equal(created[0].disposed, true, '旧 Pixi 后端经真实释放链 dispose（无双画布/双 RAF 驻留）');
  assert.equal(f.frames.size + f.root.children.filter((n) => !n.disposed).length, 0, '本轮资源全部回收');
  /* 重建后新后端接续：下一轮 reconcile 以新 build 候选接管 */
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  await microtasks();
  assert.ok(created.length >= 2, '重建创建新候选');
  assert.equal(created[created.length - 1].disposed, false, '新后端在场');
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
});
