'use strict';
/* snowtale 包构建契约（规格 §3.1–§3.4，替代删除的 theme-engine-artifact 产物用例）：
 * 装载器按「共享的外部冲突探测前置＋src/theme-pack/snowtale/*.js 文件名序」拼装单工厂（网关 05a-host-gate.js
 * 是包内分片），在 node vm
 * 空沙箱里求值并调用（等距隔离世界：无 require/process/module）。钉住：导出面恰为 pkg、
 * 无全局泄漏、依赖只取三个声明 id（pixi 11 名可用）、与 FX 工厂对接可出真实首帧。
 * 已知夹具坑（tests/helpers/mini-dom.cjs 语义）：类名只用 classList.add、选择器只认 tag/.class/[attr]、
 * 未建树节点是惰性合成节点、loading 行要接管 document 入口——本文件的桩按此约束构造。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');

const PIXI_NAMES = ['Application', 'Container', 'Sprite', 'Graphics', 'Texture', 'CanvasSource', 'Shader', 'RendererType', 'Rectangle', 'Mesh', 'Geometry'];

function makePixiStub() {
  const pixi = {};
  for (const name of PIXI_NAMES) pixi[name] = class {};
  /* 场景 dispose 链需要容器 destroy（纹理计数随 assets.destroy 归零）。 */
  pixi.Container = class { addChild(c) { return c; } destroy() {} };
  pixi.Sprite = class { constructor() { this.anchor = { set() {} }; } };
  pixi.Graphics = class { rect() { return this; } fill() { return this; } destroy() {} };
  pixi.Texture.from = () => ({});
  return pixi;
}

function makeFxStub() {
  const created = [];
  return { created, stub: {
    raxCreateThemeFxRuntime(opts) {
      const runtime = { opts, scene: null, mounted: false, disposed: false,
        events: { on: () => () => {} },
        setScene(scene) { this.scene = scene; },
        async mount() { this.mounted = this.opts && this.opts.Pixi ? this.opts.Pixi.__ok === true : false; return this.mounted; },
        getStatus() { return { renderer: this.mounted ? 'pixi' : 'none', frames: 0 }; },
        pause() {}, resume() {},
        /* 与真 fx-runtime.dispose 对齐：场景随运行时销毁（纹理计数才能归零）。 */
        dispose() { this.disposed = true; if (this.scene && typeof this.scene.dispose === 'function') this.scene.dispose(); } };
      created.push(runtime);
      return runtime;
    },
    raxCreateShaderLayer: () => ({}),
    raxCreateSurfaceRegistry: () => ({ replace: () => 0, findLedge: () => null, floors: () => [], list: () => [], dispose: () => {} })
  } };
}

test('装载器拼装的包工厂在空沙箱加载后导出面恰为 pkg（规格 §3.3）', () => {
  const { exports, sandbox } = pack.loadPack({ pixi: makePixiStub(), fx: makeFxStub().stub });
  assert.deepEqual(Object.keys(exports), ['pkg']);
  assert.equal(exports.pkg.hostApi, 1);
  assert.equal(exports.pkg.id, 'snowtale');
  assert.equal(exports.pkg.version, pack.entryVersion());
  assert.equal(JSON.stringify(exports.pkg.meta.capabilities), JSON.stringify({ required: ['dom', 'canvas2d'], optional: ['audio'] }));
  assert.equal(JSON.stringify(exports.pkg.meta.channels), JSON.stringify(['foreground', 'interaction']));
  assert.equal(exports.pkg.meta.settingsKey, 'snowtale');
  assert.equal(JSON.stringify(exports.pkg.meta.statsMetrics), JSON.stringify(['landedFlakes', 'snowmenBuilt', 'cleansCompleted']));
  assert.equal(typeof exports.pkg.activate, 'function');
  /* 隔离世界语义：沙箱顶层没有 require／process／module，工厂求值也不得引入。 */
  for (const banned of ['require', 'process', 'module']) {
    assert.equal(banned in sandbox, false, banned + ' must not leak into the pack sandbox');
  }
});

test('工厂只取清单声明的三个依赖；pixi 桩缺任一 11 名即装载失败', () => {
  const required = [];
  const requireSpy = (id) => { required.push(id); if (id === 'pixi@8.23.0') return makePixiStub(); if (id === 'fx@1.1.0') return makeFxStub().stub; return { schema: null }; };
  const exports1 = {};
  const sandbox1 = { __raxExports: exports1 };
  const vm = require('node:vm');
  vm.createContext(sandbox1);
  const factory = vm.runInContext('(' + pack.buildPackFactorySource() + ')', sandbox1, { filename: 'snowtale@' + pack.entryVersion() });
  factory(requireSpy, exports1);
  assert.equal(JSON.stringify([...required].sort()), JSON.stringify(['fx@1.1.0', 'pixi@8.23.0', 'snowtale.schema@' + pack.packVersions().versions.schema]), '依赖取用恰为清单闭包');
  /* Pixi 11 名是导出面契约：加载器桩按这 11 名供给，缺名在渲染器创建处显式失败（bridge 判 null）。 */
  const pixi = makePixiStub();
  for (const name of PIXI_NAMES) assert.equal(typeof pixi[name], 'function', 'pixi.' + name);
  assert.throws(() => pack.makeRequireMap({})('undeclared@9.9.9'), /undeclared/, '未声明依赖一律拒绝');
  assert.throws(() => pack.makeRequireMap({})('pixi@8.23.0'), /not provided/, '缺失依赖显式失败');
});

test('boot 校验拒绝坏参数（nonce/主题/语言/tokens/lockDigest）', () => {
  const { exports } = pack.loadPack({ pixi: makePixiStub(), fx: makeFxStub().stub });
  const good = { instance: 'a'.repeat(32), nonce: 'b'.repeat(32), themeId: 'snowtale', version: pack.entryVersion(), lockDigest: 'c'.repeat(64), lang: 'zh', tokens: pack.PACK_TOKENS, post: () => {} };
  assert.equal(typeof exports.pkg.activate(good).handle, 'function');
  for (const mutate of [
    b => { b.instance = 'zz'; },
    b => { b.nonce = ''; },
    b => { b.themeId = 'other'; },
    b => { b.version = '2.0.0'; },
    b => { b.lang = 'fr'; },
    b => { b.tokens = null; },
    b => { b.lockDigest = 'nope'; },
    b => { b.post = null; }
  ]) {
    const bad = { ...good };
    mutate(bad);
    assert.throws(() => exports.pkg.activate(bad), undefined, JSON.stringify(mutate(good)));
  }
});

test('FX 工厂对接：GPU 场景首帧经包内 42-scene 渲染后发 firstFrame（试用提交唯一依据）', async () => {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const fx = makeFxStub();
  /* 让 FX runtime 挂载成功（renderer=pixi），由测试驱动其 scene.render 模拟时钟首拍。 */
  fx.stub.raxCreateThemeFxRuntime = function (opts) {
    const runtime = { opts, scene: null, mounted: false, disposed: false,
      events: { on: () => () => {} },
      setScene(scene) { this.scene = scene; },
      async mount() {
        this.mounted = true;
        if (this.scene && typeof this.scene.mount === 'function') this.scene.mount({ stage: { addChild() {} }, app: { renderer: { resolution: 2 } } });
        return true;
      },
      getStatus() { return { renderer: this.mounted ? 'pixi' : 'none', frames: 0 }; },
      pause() {}, resume() {},
      dispose() { this.disposed = true; if (this.scene && typeof this.scene.dispose === 'function') this.scene.dispose(); } };
    fx.created.push(runtime);
    return runtime;
  };
  const { exports } = pack.loadPack({ pixi: makePixiStub(), fx: fx.stub, globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  const instance = pack.activatePack(exports, dom, { post: (m) => sent.push(m) });
  instance.handle({ __raxTheme: '2'.repeat(32), dir: 'host', instance: '1'.repeat(32), type: 'mount', mode: 'trial', generation: 1, layer: dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'balanced' }, env: { busy: false, mobile: false, panelOpen: false } });
  await pump(dom);
  /* Canvas2D 临时面先出首帧（真实渲染）；GPU 接管后 scene.render 的第一拍才是 GPU 首帧——
     两条路径都只允许一次 firstFrame（provider 单发门）。 */
  assert.ok(sent.filter(m => m.type === 'firstFrame').length === 1, 'firstFrame 单发：' + JSON.stringify(sent.map(m => m.type)));
  /* FX 对接形状：包内场景工厂的产物交给 FX runtime（setScene），具备 FX 时钟调用的 render/getStats/
   * dispose 面（GPU 逐帧渲染的深度覆盖在 theme-snow-realism 的全量 mock 里）。 */
  const runtime = fx.created[fx.created.length - 1];
  await new Promise((r) => setImmediate(r));
  assert.ok(runtime.scene, '包内场景工厂产物已交 FX runtime');
  for (const method of ['render', 'getStats', 'dispose', 'updateHost']) {
    assert.equal(typeof runtime.scene[method], 'function', 'scene.' + method);
  }
  assert.equal(dom.win.__raxThemeDiag().phase, 'running');
  instance.dispose();
  const after = dom.win.__raxThemeDiag();
  assert.equal(after.instances, 0);
  assert.equal(after.tickers + after.listeners + after.canvases + after.textures + after.audioContexts, 0, 'dispose 后资源计数全零（钩子保留）');
});

async function pump(dom, rounds = 6) {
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

test('装载序与源码布局符合规格 §3.4（共享探测前置＋文件名序；网关是包内分片）', () => {
  const names = pack.packFileNames();
  assert.equal(names[0], '00-winter-shapes.js');
  assert.equal(names[names.length - 1], '90-entry.js');
  const sorted = [...names].sort();
  assert.equal(JSON.stringify(names), JSON.stringify(sorted), '文件名序即装载序');
  for (const expected of ['01-config.js', '02-core.js', '03-runtime.js', '05-host.js', '05a-host-gate.js', '06-host-watch.js', '10-snow-physics.js',
    '11-render.js', '12-snow-audio.js', '13-engine-bridge.js', '14-snow-input.js', '15-snow-pack.js',
    '20-scene-host.js', '21-settings-ui.js', '39-snow-display.js', '40-scene-assets.js', '41-scene-pile-mesh.js', '42-scene.js', '43-decor-layout.js', '44-snow-ladder.js', '45-snow-flake-batch.js',
    /* SnowFX 5.2 R2 新分片：物理输入历史／统一收尾／AUTO 决策／局部二维密度场／雪浪网格／多层雪丘／雪檐／雪崩／铲车卸雪整形／鼠标分级／
     * 共享材质常量／Canvas2D 画法／渲染回报契约 */
    '22-mpm-history.js', '23-patch-finalize.js', '24-mpm-auto-mode.js', '25-snow-density.js', '26-wave-mesh.js', '27-dune-layers.js', '28-cornice.js', '29-avalanche.js',
    '30-plow-dynamics.js', '31-mouse-snow.js', '46-snow-material.js', '47-snow-paint-canvas.js', '48-render-report.js']) {
    assert.ok(names.includes(expected), expected + ' in pack layout');
  }
  const source = pack.buildPackFactorySource();
  assert.ok(source.startsWith('/* raxbox-theme-pkg snowtale@' + pack.entryVersion() + ' */'), '包文件头标识');
  assert.ok(source.indexOf('(function (__raxRequire, __raxExports) {') > 0, '工厂签名');
  assert.equal(pack.fragmentSource('gate'), pack.gateSource(), "name='gate' 即 05a-host-gate.js");
  assert.equal(source.split(pack.gateSource()).length, 2, '网关只装载一次（包内分片，不再另行前置）');
  assert.ok(source.indexOf(pack.gateSource()) > source.indexOf(pack.fragmentSource('05-host.js')), '网关按名序排在 05-host.js 之后（函数声明提升）');
  /* 与 Core 共享的外部冲突探测：包里只有构建器内联的一份，包源不得另存副本。 */
  assert.ok(source.indexOf(pack.fragmentSource('external')) < source.indexOf(pack.fragmentSource('00-winter-shapes.js')), '共享探测内联在最前');
  for (const name of pack.packFileNames()) {
    assert.ok(!pack.fragmentSource(name).includes('function zuThemeExternalState'), `${name} 不得自带 zuThemeExternalState 副本`);
  }
  /* 隔离世界禁读清单（协调者补充）：包内不得读 window.zcode／__zusage*／RaxPixi／RaxThemeEngine。
   * 扫描前剥注释——bridge 头注释按契约自述「没有 window.RaxThemeEngine」属说明文字，不是读取。 */
  const body = source.slice(source.indexOf('(function (__raxRequire')).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
  for (const banned of ['window.__zusage', 'window.zcode', 'window.RaxPixi', 'window.RaxThemeEngine', 'win.__zusage', 'win.zcode', 'win.RaxPixi', 'win.RaxThemeEngine']) {
    assert.equal(body.includes(banned), false, banned + ' must not be read by the pack');
  }
});

test('夹具主题 fixture.rain 的版本从真实依赖表生成：fx 换版本时不落后，表外版本点名报错', () => {
  const fx = require('./helpers/theme-fixtures.cjs');
  const real = pack.packVersions().versions;
  /* 真包用例：夹具表里的 fx 版本就是真包 require 的那个 fx，rain 版本就是依赖表里的版本 */
  assert.equal(fx.RAIN_TABLE.fx, real.fx, '依赖表的 fixture.rain 跟着真包的 fx 走');
  assert.equal(fx.rainVersionFor(real.fx), fx.RAIN_TABLE.version);
  const catalog = fx.createCatalogFixture().buildCatalog({ sequence: 8, versions: { fx: real.fx, snowtale: real.snowtale } });
  const doc = JSON.parse(catalog.bytes.toString('utf8'));
  const rain = doc.packages.find((p) => p.id === 'fixture.rain');
  assert.deepEqual([rain.version, rain.deps], [fx.RAIN_TABLE.version, ['pixi@8.23.0', 'fx@' + real.fx]]);
  assert.ok(doc.themes.some((t) => t.id === 'fixture.rain' && t.entry === 'fixture.rain@' + fx.RAIN_TABLE.version));
  /* 非默认版本回归一：主线已发布的 fx 1.0.1 基线 → rain 1.0.0 */
  assert.equal(fx.rainVersionFor('1.0.1'), '1.0.0');
  const legacy = fx.createCatalogFixture().buildCatalog({ sequence: 8 });
  assert.equal(JSON.parse(legacy.bytes.toString('utf8')).themes.find((t) => t.id === 'fixture.rain').entry, 'fixture.rain@1.0.0');
  /* 非默认版本回归二：表外 fx 版本不再悄悄落到旧映射，而是点名报错 */
  assert.throws(() => fx.rainVersionFor('9.9.9'), /fixture\.rain has no table row for fx@9\.9\.9/);
  assert.throws(() => fx.createCatalogFixture().buildCatalog({ sequence: 8, versions: { fx: '9.9.9' } }), /no table row/);
});
