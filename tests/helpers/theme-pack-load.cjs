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
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

function buildPackFactorySource() {
  const body = ['external', ...packFileNames()].map((name) => fragmentSource(name)).join('');
  return '/* raxbox-theme-pkg snowtale@' + entryVersion() + ' */\n(function (__raxRequire, __raxExports) {\n"use strict";\n' +
    body + '\n})\n';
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

function loadPack({ pixi, fx, schema, globals } = {}) {
  const exports = {};
  const sandbox = Object.assign({ window: undefined }, globals || {});
  vm.createContext(sandbox);
  const source = buildPackFactorySource();
  /* 规格里包文件本体就是工厂表达式：装载＝求值出函数，再以 __raxRequire／__raxExports 调用
   * （主进程引导头同型）。求值阶段不得有任何副作用。 */
  const factory = vm.runInContext('(' + source + ')', sandbox, { filename: 'snowtale@' + entryVersion(), timeout: 10000 });
  if (typeof factory !== 'function') throw new Error('pack factory did not evaluate to a function');
  factory(makeRequireMap({ pixi, fx, schema }), exports);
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
  function element(tag, r, attrs = {}) {
    const listeners = new Map();
    const el = {
      tagName: String(tag).toLowerCase(), isConnected: true, _attrs: attrs, children: [], childNodes: [],
      getBoundingClientRect: () => box(r),
      checkVisibility: () => true,
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute() {},
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
      emit(type, event = {}) { const fn = listeners.get(type); if (fn) fn(event); },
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
  const doc = Object.assign({
    visibilityState: 'visible',
    documentElement: { classList: { contains: () => true }, getAttribute: () => 'winter' },
    getElementById: () => null,
    body: element('body', R.root),
    head: element('head', R.root),
    elementFromPoint: () => timeline,
    createElement(tag) {
      const created = element(tag, { x: 0, y: 0, w: 0, h: 0 });
      created.getContext = () => (tag.toLowerCase() === 'canvas' && typeof options.make2dContext === 'function' ? options.make2dContext() : null);
      return created;
    }
  });
  doc.addEventListener = (type, fn, capture) => docEvents.set(type + (capture ? ':cap' : ''), fn);
  doc.removeEventListener = (type, fn, capture) => { if (docEvents.get(type + (capture ? ':cap' : '')) === fn) docEvents.delete(type + (capture ? ':cap' : '')); };
  let cover = options.cover ? makeCover() : null;   // 可见的模态遮挡（设置面板／对话框）；网关据此报 covered
  function makeCover() { return element('div', R.root, { role: 'dialog' }); }
  doc.querySelector = (sel) => (sel === '[data-root-workspace-surface="interactive"]' ? root : null);
  doc.querySelectorAll = (sel) => (sel === '[data-root-workspace-surface="interactive"]' ? [root] :
    sel.includes('[role="dialog"]') && cover ? [cover] : []);
  const styleDefaults = { display: 'block', visibility: 'visible', opacity: '1', borderRadius: '16px' };
  const win = {
    innerWidth: R.root.w, innerHeight: R.root.h, devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ ...styleDefaults }),
    AbortController,
    performance: { now: () => Date.now() },
  };
  const frames = new Map();
  let nextFrame = 0;
  win.requestAnimationFrame = (fn) => { frames.set(++nextFrame, fn); return nextFrame; };
  win.cancelAnimationFrame = (id) => frames.delete(id);
  const timers = new Map();
  let nextTimer = 0;
  win.setTimeout = (fn, ms) => { timers.set(++nextTimer, { fn, ms }); return nextTimer; };
  win.clearTimeout = (id) => timers.delete(id);
  win.fireTimer = (id) => { const t = timers.get(id); timers.delete(id); if (t) t.fn(); };
  Object.defineProperty(win, 'pendingTimers', { get: () => timers.size });
  class Observer { constructor(fn) { this.fn = fn; this.observed = []; this.closed = false; } observe(node, options) { this.observed.push([node, options]); } disconnect() { this.closed = true; } }
  win.MutationObserver = class extends Observer { };
  win.ResizeObserver = class extends Observer { };
  win.addEventListener = (type, fn, capture) => winEvents.set(type + (capture ? ':cap' : ''), fn);
  win.removeEventListener = (type, fn, capture) => { if (winEvents.get(type + (capture ? ':cap' : '')) === fn) winEvents.delete(type + (capture ? ':cap' : '')); };
  win.emit = (type, event = {}) => { const fn = winEvents.get(type + ':cap') || winEvents.get(type); if (fn) fn(event); };
  Object.defineProperty(win, 'events', { value: winEvents });
  Object.defineProperty(win, 'rafFrames', { value: frames });
  function makeLayer() {
    const layer = element('div', R.root, {});
    layer.setAttribute('data-zu-theme-layer', '');
    return layer;
  }
  return { doc, win, root, shell, frame, timeline, composer, card, makeLayer, makeCover, box, docEvents, winEvents,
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
    buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 };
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

module.exports = { ROOT, PACK_DIR, GATE_PATH, EXTERNAL_PATH, gateSource, packFileNames, fragmentSource, entryVersion, packVersions, buildPackFactorySource, makeRequireMap, loadPack, loadFragments, makeThemeDom, makeCtxStub, PACK_TOKENS, packDefaults, activatePack, packMount };
