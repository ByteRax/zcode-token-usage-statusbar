'use strict';
/* SnowTale 包测试装载器（specs/theme-on-demand.md §3.4）。
 *
 * - packFileNames() / fragmentSource(name)：src/theme-pack/snowtale/*.js 按文件名序（宿主几何网关
 *   05a-host-gate.js 是包内普通分片，按名序就位；函数声明提升，05-host.js 可先行引用）；
 *   name="gate" 是 05a-host-gate.js 的别名（gateSource() 同源）；name="external" 取与 Core
 *   共享的外部冲突探测 src/overlay/05-theme-external.js（构建器把它内联在包最前，包内无副本）。
 * - buildPackFactorySource()：按规格 §3.1 拼出单文件工厂原文（共享探测前置＋分片名序，外包
 *   (function (__raxRequire, __raxExports) { "use strict"; … })），与构建器 assemble_package_bytes 同序。
 * - loadPack({ pixi, fx, schema, globals })：node vm 空沙箱装载工厂（沙箱无 require/process/module，
 *   等距隔离世界语义），返回 { exports, sandbox }；依赖经 makeRequireMap 注入桩。
 * - loadFragments(names, globals)：旧分片式直载（不包工厂），供纯函数级单测沿用既有夹具形态——
 *   ZU_TOKENS/L 以沙箱全局注入（90-entry 不在内，不与其包内绑定冲突）。
 * - makeThemeDom(overrides)：迷你 ZCode 工作区 DOM（root>shell>frame>timeline>composer>card）＋
 *   window 桩（rAF/observer/timer/AudioContext 缺省无），供 scene-host／settings-ui 全链路用例。
 *   SnowFX 5.2 R4.2：options.clock 注入 snowfx-test-clock（帧时间戳／performance／定时器同一时间轴）；监听／observer／画布
 *   一律经 snowfx-resource-ledger 记账（浏览器语义），doc.emit／win.emit 派发给全部监听；loadPack({ hooks }) 装生命周期探针。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createResourceLedger } = require('./snowfx-resource-ledger.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const PACK_DIR = path.join(ROOT, 'src', 'theme-pack', 'snowtale');
const GATE_NAME = '05a-host-gate.js';
const GATE_PATH = path.join(PACK_DIR, GATE_NAME);
const EXTERNAL_PATH = path.join(ROOT, 'src', 'overlay', '05-theme-external.js');

function gateSource() {
  return fs.readFileSync(GATE_PATH, 'utf8');
}

function packFileNames() {
  return fs.readdirSync(PACK_DIR).filter((name) => name.endsWith('.js')).sort();
}

function fragmentSource(name) {
  if (name === 'external') return fs.readFileSync(EXTERNAL_PATH, 'utf8');
  if (name === 'gate') name = GATE_NAME;
  return fs.readFileSync(path.join(PACK_DIR, name.endsWith('.js') ? name : name + '.js'), 'utf8');
}

/* 入口声明的包版本（单点真源：src/theme-pack/snowtale/90-entry.js 的 PKG_VERSION）。标签、boot.version 与
 * 断言一律从这里取：升版只改入口，测试里不再各存一份会过期的版本串（2026-12-24 snowtale 连升两版，
 * 两份测试里写死的旧版本各自把用例打红）。 */
function entryVersion() {
  const sv = /var PKG_VERSION = "([^"]+)";/.exec(fragmentSource('90-entry'));
  if (!sv) throw new Error('snowtale entry lost its PKG_VERSION declaration');
  return sv[1];
}

/* SnowFX 5.2 R4.2 · 生命周期探针的注入点（测试侧，生产零改动）：hooks 是可选的安装函数。给了就在工厂体末尾追加一行，
 * 把工厂作用域里的构造器以可读写的访问器交给它——探针包一层记账后写回同一个绑定，生产分片一个字节不动。
 * 生产构建（scripts/theme_pkg.py 的 assemble_package_bytes）没有这一行；不给 hooks 时字节与之前完全相同。 */
const HOOK_SITES = ['zuThemeConnectDocument', 'zuThemeCreateCoordinator', 'zuThemeRuntime', 'zuThemeCreateHostWatch', 'zuThemeRecovery',
  'zuThemeSnowProvider', 'zuThemeCreateRenderer', 'zuThemeCreatePixiRenderer', 'zuThemeCreateEngineRenderer', 'zuSnowCreateSimulation', 'zuSnowCreateInput'];
function buildPackFactorySource(hooks) {
  var body = ['external', ...packFileNames()].map((name) => fragmentSource(name)).join('');
  var tail = hooks ? '\n;if (__raxRequire.hooks) __raxRequire.hooks({' + HOOK_SITES.map((name) =>
    name + ':{get:function(){return ' + name + ';},set:function(v){' + name + '=v;}}').join(',') + '});' : '';
  return '/* raxbox-theme-pkg snowtale@' + entryVersion() + ' */\n(function (__raxRequire, __raxExports) {\n"use strict";\n' +
    body + tail + '\n})\n';
}

/* 真包声明的版本（入口里各只有一处）：snowtale＝PKG_VERSION，fx／snowtale.schema＝入口 require 的键。
 * 真包用例据此让夹具清单与包自洽（schema 键随 SnowFX 4.1 的内容寻址升版前移）。 */
function packVersions() {
  const src = buildPackFactorySource();
  const sv = /var PKG_VERSION = "([^"]+)";/.exec(src), fv = /__raxRequire\("fx@([^"]+)"\)/.exec(src), kv = /__raxRequire\("snowtale\.schema@([^"]+)"\)/.exec(src);
  if (!sv || !fv || !kv) throw new Error('pack source lost its version declarations');
  return { versions: { snowtale: sv[1], fx: fv[1], schema: kv[1] } };
}

function makeRequireMap({ pixi, fx, schema } = {}) {
  /* schema 键跟真入口的 require 同步（90-entry 单点），不再写死版本串。 */
  const kv = /__raxRequire\("snowtale\.schema@([^"]+)"\)/.exec(fragmentSource('90-entry'));
  const schemaKey = 'snowtale.schema@' + (kv ? kv[1] : '1.0.0');
  return function __raxRequire(id) {
    if (id === 'pixi@8.23.0') {
      if (!pixi) throw new Error('test require map: pixi@8.23.0 not provided');
      return pixi;
    }
    if (id === 'fx@1.1.0') {
      if (!fx) throw new Error('test require map: fx@1.1.0 not provided');
      return fx;
    }
    if (id === schemaKey) {
      return { schema: schema || null };
    }
    throw new Error(' undeclared dependency: ' + id);
  };
}

function loadPack({ pixi, fx, schema, globals, hooks } = {}) {
  const exports = {};
  const sandbox = Object.assign({ window: undefined }, globals || {});
  vm.createContext(sandbox);
  const source = buildPackFactorySource(hooks);
  /* 规格里包文件本体就是工厂表达式：装载＝求值出函数，再以 __raxRequire／__raxExports 调用
   * （主进程引导头同型）。求值阶段不得有任何副作用。 */
  const factory = vm.runInContext('(' + source + ')', sandbox, { filename: 'snowtale@' + entryVersion(), timeout: 10000 });
  if (typeof factory !== 'function') throw new Error('pack factory did not evaluate to a function');
  const requireMap = makeRequireMap({ pixi, fx, schema });
  if (hooks) requireMap.hooks = hooks;
  factory(requireMap, exports);
  return { exports, sandbox, source };
}

/* 直接以沙箱全局形态装载若干分片（不走工厂）；ZU_TOKENS/L 由调用方以 globals 注入。 */
function loadFragments(names, globals) {
  const ctx = Object.assign({}, globals || {});
  vm.createContext(ctx);
  for (const name of names) {
    vm.runInContext(fragmentSource(name), ctx, { filename: name.endsWith('.js') ? name : name + '.js' });
  }
  return ctx;
}

/* Canvas2D 上下文桩：记录 fill/stroke/arc 形状调用，几何零实现（渲染链路用例断言「画过」而非像素）。 */
function makeCtxStub() {
  const calls = { paints: [], arcs: [], strokes: [], clips: [] };
  const ctx = {
    canvas: null, globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
    setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, closePath() {},
    rect(...a) { calls.clips.push(a); }, clip() {},
    moveTo() {}, lineTo() {},
    fill() { calls.paints.push(ctx.fillStyle); },
    stroke() { calls.strokes.push([ctx.strokeStyle, ctx.globalAlpha]); },
    arc(...a) { calls.arcs.push([ctx.fillStyle, ctx.globalAlpha, ...a]); },
    fillRect(...a) { calls.paints.push(ctx.fillStyle); },
    translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {},
    roundRect() { calls.paints.push(ctx.fillStyle); },
    ellipse(...a) { calls.arcs.push([ctx.fillStyle, ctx.globalAlpha, ...a]); },
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} })
  };
  ctx.calls = calls;
  return ctx;
}

/* 迷你工作区 DOM。rects: { root, timeline, dock, card }；options.make2dContext() 覆盖 canvas 2d 上下文。
 * 元素语义取自既有夹具（isConnected/getBoundingClientRect/querySelector(All)/closest/checkVisibility）。 */
function makeThemeDom(rects = {}, options = {}) {
  const R = Object.assign({
    root: { x: 0, y: 0, w: 1200, h: 800 },
    timeline: { x: 0, y: 40, w: 1200, h: 760 },
    dock: { x: 160, y: 540, w: 880, h: 260 },
    card: { x: 160, y: 600, w: 880, h: 180 }
  }, rects);
  function box(r) { return { left: r.x, top: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h }; }
  /* SnowFX 5.2 R4.2：监听、observer、画布走资源台账（snowfx-resource-ledger，浏览器语义：身份＝目标＋类型＋回调＋捕获）。
     docEvents／winEvents 保留为「每个 (类型, 捕获) 键最后一个监听」的只读视图，老用例照旧能 size／get。 */
  const ledger = createResourceLedger();
  function element(tag, r, attrs = {}) {
    const el = {
      tagName: String(tag).toLowerCase(), isConnected: true, _attrs: attrs, children: [], childNodes: [],
      getBoundingClientRect: () => box(r),
      checkVisibility: () => true,
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute() {},
      addEventListener: (type, fn, opts) => ledger.listen(el, type, fn, opts),
      removeEventListener: (type, fn, opts) => ledger.unlisten(el, type, fn, opts),
      emit(type, event = {}) { return ledger.dispatch(el, type, event); },
      style: { cssText: '', visibility: '' },
      hidden: false,
      appendChild(node) { node.parent = this; this.children.push(node); this.childNodes.push(node); return node; },
      remove() { if (this.parent) { this.parent.children = this.parent.children.filter((item) => item !== this); this.parent.childNodes = this.parent.childNodes.filter((item) => item !== this); this.parent = null; } },
      contains: (other) => other === el
    };
    return el;
  }
  const card = element('div', R.card, {});
  card.className = 'chat-composer-input-surface';
  const composer = element('div', R.dock, { 'data-v4-composer-dock-content': 'true' });
  composer.querySelector = (sel) => (sel === '.chat-composer-input-surface' ? card : null);
  composer.querySelectorAll = () => [];
  const timeline = element('div', R.timeline, { 'data-v4-timeline-scroll': 'true' });
  timeline.querySelector = (sel) => (sel === '[data-v4-composer-dock-content="true"]' ? composer : null);
  timeline.querySelectorAll = (sel) => (sel.startsWith('[data-v4-timeline-message-layer') ? [] :
    sel.includes('composer-status-row') || sel.includes('v4-queue') ? [] : []);
  const frame = element('div', R.root, { 'data-workspace-conversation-frame': 'true' });
  frame.querySelector = (sel) => (sel === '[data-v4-timeline-scroll="true"]' ? timeline : null);
  const shell = element('div', R.root, { 'data-workspace-shell': 'true' });
  shell.querySelector = (sel) => (sel === '[data-workspace-conversation-frame]' ? frame : null);
  const root = element('div', R.root, { 'data-root-workspace-surface': 'interactive' });
  root.querySelector = (sel) => (sel === '[data-workspace-shell]' ? shell : null);
  root.querySelectorAll = (sel) => (sel === '[data-root-workspace-surface="interactive"]' ? [root] :
    sel === '[data-v4-timeline-scroll="true"]' ? [timeline] :
    sel.includes('[data-workspace-sidebar-panel') ? [] : []);
  root.parentElement = { isConnected: true, appendChild(node) { this.children = this.children || []; node.parent = this; this.children.push(node); }, parentElement: null };
  root.parentElement.parentElement = null;
  shell.parentElement = root; frame.parentElement = shell; timeline.parentElement = frame; composer.parentElement = timeline; card.parentElement = composer;
  const docEvents = new Map();
  const winEvents = new Map();
  function syncView(map, target, type, capture) {
    const cap = capture === true || !!capture && capture.capture === true, key = type + (cap ? ':cap' : ''), remaining = ledger.listenersFor(target, type, cap);
    if (remaining.length) map.set(key, remaining[remaining.length - 1].fn); else map.delete(key);
  }
  const doc = Object.assign({
    visibilityState: 'visible',
    /* 与真实 DOM 一致：document.defaultView 就是 window（06-host-watch 的 nowMs 走它取 performance）。 */
    defaultView: null,
    documentElement: { classList: { contains: () => true }, getAttribute: () => 'winter' },
    getElementById: () => null,
    body: element('body', R.root),
    head: element('head', R.root),
    elementFromPoint: () => timeline,
    createElement(tag) {
      const created = element(tag, { x: 0, y: 0, w: 0, h: 0 });
      if (String(tag).toLowerCase() === 'canvas') ledger.canvasCreated(created);
      created.getContext = () => (String(tag).toLowerCase() === 'canvas' && typeof options.make2dContext === 'function' ? options.make2dContext() : null);
      return created;
    }
  });
  doc.addEventListener = (type, fn, capture) => { ledger.listen(doc, type, fn, capture); syncView(docEvents, doc, type, capture); };
  doc.removeEventListener = (type, fn, capture) => { ledger.unlisten(doc, type, fn, capture); syncView(docEvents, doc, type, capture); };
  /* 派发给该类型的全部监听（宿主监看、Canvas2D 渲染器、输入层都监听 document 的 visibilitychange）。 */
  doc.emit = (type, event = {}) => ledger.dispatch(doc, type, event);
  let cover = options.cover ? makeCover() : null;   // 可见的模态遮挡（设置面板／对话框）；网关据此报 covered
  function makeCover() { return element('div', R.root, { role: 'dialog' }); }
  doc.querySelector = (sel) => (sel === '[data-root-workspace-surface="interactive"]' ? root : null);
  doc.querySelectorAll = (sel) => (sel === '[data-root-workspace-surface="interactive"]' ? [root] :
    sel.includes('[role="dialog"]') && cover ? [cover] : []);
  const styleDefaults = { display: 'block', visibility: 'visible', opacity: '1', borderRadius: '16px' };
  /* options.clock（snowfx-test-clock）：给了就让 performance／rAF／定时器都走测试时钟（帧时间戳与 performance.now() 同基准、
     定时器在时间轴上到期）；options.wallClock:true 用 Date.now() 墙钟（真实耗时测量）；两者都不给＝帧锁时钟（见下）。
     doc.defaultView＝win 与真实 DOM 一致：06-host-watch 的节流窗口取 doc.defaultView.performance。 */
  const clock = options.clock || null;
  /* SnowFX 5.2 R4.2（P1-01 根因的夹具侧收口）：默认夹具的 performance.now()＝最近一次派发的 rAF 时间戳（帧内恒定；没派发过帧时为 0）。
     旧写法是 Date.now() 墙钟：Canvas2D 渲染器用它量每帧耗时（连续 3 帧 >50ms 即 budget_long_frame 降级），整机被并行测试占满时
     同一份生命周期用例会走进不同状态（历史失败「开合 30 次新增 2 个监听」）。帧内恒定之后渲染器量到的耗时恒为 0、06 的节流窗
     按帧时间走，用例结果与机器负载无关。真要量真实耗时的用例传 wallClock:true（墙钟），或 clock（snowfx-test-clock，可注入成本）。 */
  let frameNow = 0;
  const win = {
    innerWidth: R.root.w, innerHeight: R.root.h, devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ ...styleDefaults }),
    AbortController,
    performance: clock ? clock.performance : options.wallClock ? { now: () => Date.now() } : { now: () => frameNow, timeOrigin: 0 },
  };
  const frames = clock ? clock.frames : new Map();
  let nextFrame = 0;
  win.requestAnimationFrame = clock ? clock.requestAnimationFrame : (fn) => {
    const id = ++nextFrame;
    /* 记下最近一次派发的帧时间戳（测试直接调 rafFrames 里的回调也走这里），performance.now() 才与帧时间戳同基准 */
    frames.set(id, options.wallClock || typeof fn !== 'function' ? fn : function (time) { if (Number.isFinite(time)) frameNow = Math.max(frameNow, time); return fn.apply(this, arguments); });
    return id;
  };
  win.cancelAnimationFrame = clock ? clock.cancelAnimationFrame : (id) => frames.delete(id);
  const timers = clock ? clock.timers : new Map();
  let nextTimer = 0;
  win.setTimeout = clock ? clock.setTimeout : (fn, ms) => { timers.set(++nextTimer, { fn, ms }); return nextTimer; };
  win.clearTimeout = clock ? clock.clearTimeout : (id) => timers.delete(id);
  win.fireTimer = clock ? clock.fireTimer : (id) => { const t = timers.get(id); timers.delete(id); if (t) t.fn(); };
  Object.defineProperty(win, 'pendingTimers', { get: () => timers.size });
  class Observer {
    constructor(fn, kind) { this.fn = fn; this.kind = kind; this.observed = []; this.closed = false; ledger.observerCreated(); ledger.observerConnected(this); }
    observe(node, options) { this.observed.push([node, options]); ledger.stats.observers.observe++; }
    unobserve(node) { this.observed = this.observed.filter((entry) => entry[0] !== node); ledger.stats.observers.unobserve++; }
    disconnect() { if (this.closed) { ledger.stats.observers.repeatedDisconnect++; return; } this.closed = true; ledger.observerDisconnected(this); }
  }
  win.MutationObserver = class extends Observer { constructor(fn) { super(fn, 'mutation'); } };
  win.ResizeObserver = class extends Observer { constructor(fn) { super(fn, 'resize'); } };
  win.addEventListener = (type, fn, capture) => { ledger.listen(win, type, fn, capture); syncView(winEvents, win, type, capture); };
  win.removeEventListener = (type, fn, capture) => { ledger.unlisten(win, type, fn, capture); syncView(winEvents, win, type, capture); };
  /* 派发给该类型的全部监听（捕获与非捕获，登记先后）；返回调用数。 */
  win.emit = (type, event = {}) => ledger.dispatch(win, type, event);
  Object.defineProperty(win, 'events', { value: winEvents });
  Object.defineProperty(win, 'rafFrames', { value: frames });
  doc.defaultView = win;
  function makeLayer() {
    const layer = element('div', R.root, {});
    layer.setAttribute('data-zu-theme-layer', '');
    return layer;
  }
  return { doc, win, root, shell, frame, timeline, composer, card, makeLayer, makeCover, box, docEvents, winEvents, ledger, clock,
    setCover(node) { cover = node || null; }, hasCover: () => !!cover };
}

/* boot.tokens 的纯数据拷贝（与 overlay 00-ui-a-tokens-and-icons.js 的 ZU_TOKENS.scene/color 同值）。 */
const PACK_TOKENS = Object.freeze({
  scene: Object.freeze({ "env-sun": "#f6b73c", "env-sun-dawn": "#f6d5aa", "env-sun-dusk": "#f4b17d", "env-moon": "#c8ccd4",
    "env-star": "#e7e9e4", "env-rain": "#7aa7d9", "env-cloud": "#8699ad", "env-cloud-storm": "#455670", "env-splash": "#c0e6f5",
    "env-snow": "#dfe7ef", "env-snow-crystal": "#e9f5f9", "env-snow-ground": "#e6eff6", "env-frost": "#bcd8e8",
    "env-fog": "#aeb6bf", "env-heat": "#e2a23c", "env-heat-glow": "#ffc47c", "env-leaf": "#8fae7e" }),
  color: Object.freeze({ "c-danger": Object.freeze({ fallback: "#ff5c5c" }), "c-success": Object.freeze({ fallback: "#46bf72" }),
    "c-warning": Object.freeze({ fallback: "#ff8a30" }), "c-text-inverse": Object.freeze({ fallback: "#000" }) })
});

/* 基线 33 键默认值（与 01-config.js 的 spec.defaults 一致，测试侧独立持有做对账；SnowFX 4.1 起含两个联动开关，schema 1.1.1 起默认开）。 */
function packDefaults() {
  return { scope: 'workspace', density: 950, flakeSize: 1.65, wind: 0.7, maxPileDepth: 44,
    accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true,
    blizzard: true, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 1,
    plowStyle: 'ice', plowSpeed: 1.8,
    trees: true, treePlacement: 'both', sleigh: true, santa: true, sleighIntervalMin: 5, sleighRelease: true, bell: false,
    gifts: true, meteors: true,
    aiWeatherEnabled: true, pointerWindEnabled: true,
    buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1,
    /* Theme Engine 2.1（IF-v2 §G）新键：legacy 哨兵＝旧行为，既有用例语义不变 */
    weatherScene: 'legacy', buddyAutonomy: 'legacy', snowDetail: 'legacy' };
}

/* 激活一个实例并返回句柄；boot/post 形态与主进程引导头一致。 */
function activatePack(exports, dom, { lang = 'zh', post = () => {}, n = 1, tokens = PACK_TOKENS } = {}) {
  return exports.pkg.activate({
    instance: String(n).repeat(32), nonce: String(n + 1).repeat(32), themeId: 'snowtale', version: entryVersion(),
    lockDigest: 'c'.repeat(64), lang, tokens, post
  });
}

function packMount(instance, n, extra = {}) {
  return instance.handle(Object.assign({ __raxTheme: String(n + 1).repeat(32), dir: 'host', instance: String(n).repeat(32), type: 'mount',
    mode: 'live', generation: n, layer: null, settings: packDefaults(), runtime: { quality: 'adaptive' },
    env: { busy: false, mobile: false, panelOpen: false } }, extra));
}

/* ---- RaxBox 2.1（W1-A09）加法扩展：参数化的三包装载面。只加不改——既有导出与行为不变；
 * frostrink／obsidian 与 snowtale 同一拼法（external 前缀＋包目录名序＋单文件工厂外包，与
 * assemble_package_bytes 同序，frostrink/obsidian 套件的 assemblePackage 已验证该形态）；
 * 版本与 schema require 键从各包 90-entry 单点解析，与 packVersions 同源。 */

const PACK_SPEC_FNS = { snowtale: 'zuSnowSettingsSpec', frostrink: 'zuFrostRinkSettingsSpec', obsidian: 'zuObsidianSettingsSpec' };

function packDirOf(packId) {
  return path.join(ROOT, 'src', 'theme-pack', packId);
}

/* 目录化变体：OBS_PACK_DIR 类基线快照装载（先红后绿取证）用——版本与 schema 键从「被装载目录自己」的
 * 90-entry 解析，基线快照的入口声明它自己的依赖，包版本对账也随目录走。标准变体即 packDirOf 本尊。 */
function packEntryVersionOfDir(packId, dir) {
  const src = fs.readFileSync(path.join(dir, '90-entry.js'), 'utf8');
  const m = /var PKG_VERSION = "([^"]+)";/.exec(src);
  if (!m) throw new Error(packId + ' entry (dir=' + dir + ') lost its PKG_VERSION declaration');
  return m[1];
}

function packSchemaKeyOfDir(packId, dir) {
  const src = fs.readFileSync(path.join(dir, '90-entry.js'), 'utf8');
  const m = new RegExp('__raxRequire\\("' + packId + '\\.schema@([^"]+)"\\)').exec(src);
  if (!m) throw new Error(packId + ' entry (dir=' + dir + ') lost its schema require');
  return packId + '.schema@' + m[1];
}

function packEntryVersionOf(packId) {
  return packEntryVersionOfDir(packId, packDirOf(packId));
}

function packSchemaKeyOf(packId) {
  return packSchemaKeyOfDir(packId, packDirOf(packId));
}

function packFileNamesOf(packId) {
  if (packId === 'snowtale') return packFileNames();
  return fs.readdirSync(packDirOf(packId)).filter((name) => name.endsWith('.js')).sort();
}

function packFragmentSourceOf(packId, name) {
  if (packId === 'snowtale') return fragmentSource(name);
  if (name === 'external') return fs.readFileSync(EXTERNAL_PATH, 'utf8');
  return fs.readFileSync(path.join(packDirOf(packId), name.endsWith('.js') ? name : name + '.js'), 'utf8');
}

/* 单文件工厂原文（依赖桩由调用方的 require 面供给；hooks 探针仅在 snowtale 有登记点，其余包忽略）。 */
function buildPackFactorySourceFor(packId, hooks) {
  if (packId === 'snowtale') return buildPackFactorySource(hooks);
  const body = ['external', ...packFileNamesOf(packId)].map((name) => packFragmentSourceOf(packId, name)).join('');
  return '/* raxbox-theme-pkg ' + packId + '@' + packEntryVersionOf(packId) + ' */\n(function (__raxRequire, __raxExports) {\n"use strict";\n' + body + '\n})\n';
}

/* 各包 01-config.js 的设置规格（bare vm 求值，零 DOM 依赖），桥测试用它充当 schema 包内容。 */
function packSettingsSpecOf(packId) {
  const fn = PACK_SPEC_FNS[packId];
  if (!fn) throw new Error('unknown pack: ' + packId);
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(packFragmentSourceOf(packId, '01-config.js'), sb, { filename: packId + '/01-config.js' });
  const spec = vm.runInContext('typeof ' + fn + '==="function" ? ' + fn + '() : null', sb);
  if (!spec) throw new Error(packId + ' config lost its settings spec');
  return JSON.parse(JSON.stringify(spec));
}

/* FrostRink 50 键全量设置（W4-A05-r2：IF-v2 §G 严格键集）。从 zuFrostRinkSettingsSpec 的
 * defaults（真 01-config，bare vm）派生，overrides 浅覆盖——用例「故意改某键」在 overrides
 * 里写，原意保留。特殊键 __legacySlots:true＝旧用户形态（playlistMode:legacy ＋ 14 槽清成
 * -1/3/"1" 哨兵），适合钉旧行为的用例；不传则保持新用户默认全选。packDefaults 行为不动。 */
function frostRinkDefaults(overrides) {
  const base = JSON.parse(JSON.stringify(packSettingsSpecOf('frostrink').defaults));
  const o = Object.assign({}, overrides || {});
  const legacySlots = o.__legacySlots === true;
  delete o.__legacySlots;
  if (legacySlots) {
    o.playlistMode = o.playlistMode || 'legacy';
    for (let i = 0; i < 14; i++) {
      const nn = (i < 10 ? '0' : '') + i;
      base['pl' + nn + 'Scene'] = -1;
      base['pl' + nn + 'W'] = 3;
      base['pl' + nn + 'D'] = '1';
    }
  }
  return Object.assign(base, o);
}

module.exports = { ROOT, PACK_DIR, GATE_PATH, EXTERNAL_PATH, HOOK_SITES, gateSource, packFileNames, fragmentSource, entryVersion, packVersions, buildPackFactorySource, makeRequireMap, loadPack, loadFragments, makeThemeDom, makeCtxStub, PACK_TOKENS, packDefaults, activatePack, packMount, frostRinkDefaults,
  packDirOf, packEntryVersionOf, packSchemaKeyOf, packEntryVersionOfDir, packSchemaKeyOfDir, packFileNamesOf, packFragmentSourceOf, buildPackFactorySourceFor, packSettingsSpecOf };
