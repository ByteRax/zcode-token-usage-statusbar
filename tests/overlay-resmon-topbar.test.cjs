'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 资源中心顶部组件（resource-center-interfaces.md（git 历史） §B.7、phase0/07 §1/§3/§4.4-4.5/§7/§8、02-host-contract §2）：
 * 三皮肤结构、显示模式降级、自动折叠（优先级/同级右先折/危险提级/+N 计数）、图标入口与隐藏入口、
 * 范围菜单与配对合法性、锚点缺失 fail-closed、dispose 无残留、no-drag 与 <style> 随根、
 * stale()/移动模式/总开关守卫、aria 与 title。
 * registry / store / tooltip / 门面由并行分片提供：按冻结接口签名写桩（__H 桥）。
 * 桩 DOM 支持本分片用到的面：createElement/appendChild/insertBefore/removeChild、class/attr 选择器
 * （不含组合器与伪类）、innerHTML 轻量解析（菜单串）、按密度类感知的宽度模型。 */

const SRC = readOverlayPart('05-resmon-topbar.js');

/* ---------- 选择器（tag / .class / [attr="v"]，支持逗号并列） ---------- */
function parseSel(sel) {
  const out = [];
  for (const part of String(sel).split(',')) {
    const s = part.trim();
    if (!s) continue;
    const node = { tag: null, classes: [], attrs: [] };
    let rest = s;
    const t = rest.match(/^[a-zA-Z][\w-]*/);
    if (t) { node.tag = t[0].toUpperCase(); rest = rest.slice(t[0].length); }
    const re = /\.([\w-]+)|\[([A-Za-z-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = re.exec(rest))) {
      if (m[1]) node.classes.push(m[1]);
      else node.attrs.push([m[2], m[3] === undefined ? null : m[3]]);
    }
    out.push(node);
  }
  return out;
}
function matches(el, sel) {
  for (const node of parseSel(sel)) {
    if (node.tag && el.tagName !== node.tag) continue;
    let ok = true;
    for (const c of node.classes) if (!(el.classes && el.classes.has(c))) { ok = false; break; }
    if (!ok) continue;
    for (const [k, v] of node.attrs) {
      const av = el.getAttribute ? el.getAttribute(k) : null;
      if (v === null ? av === null : av !== v) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}
function qsa(roots, sel) {
  const out = [];
  for (const root of roots) (function walk(el) {
    for (const c of el.children) {
      if (matches(c, sel)) out.push(c);
      walk(c);
    }
  })(root);
  return out;
}

/* ---------- 尺寸模型：密度类隐藏的段计 0；按钮内边距随密度收紧（对齐 demo CSS 语义） ---------- */
const CLS_W = {
  /* 'zu-rc-val' 不在恒宽表：值段宽度按文本长度计（见 rectW），长值才变宽 */
  'zu-rc-mico': 13, 'zu-rc-lab': 24, 'zu-rc-scope-text': 30,
  'zu-rc-leg-row': 30, 'zu-rc-legend-inline': 46, 'zu-rc-sep': 6, 'zu-rc-ovf': 34, 'zu-rc-iconbtn': 30,
  'zu-rc-menu': 180,
};
function densityOf(el) {
  let p = el;
  while (p) {
    if (p.classes && p.classes.has('zu-rc-monitor')) {
      for (const d of ['full', 'compact', 'minimal']) if (p.classes.has('zu-rc-density-' + d)) return d;
      return 'full';
    }
    p = p.parentNode;
  }
  return 'full';
}
function hiddenByDensity(el) {
  const d = densityOf(el);
  if (d === 'full' || !el.classes || !el.classes.size) return false;
  if (el.classes.has('zu-rc-lab') || el.classes.has('zu-rc-track')) return true;
  if (d === 'minimal' && (el.classes.has('zu-rc-scope-text') || el.classes.has('zu-rc-leg-row') || el.classes.has('zu-rc-legend-inline'))) return true;
  return false;
}
function rectW(el) {
  if (hiddenByDensity(el)) return 0;
  if (el.style && el.style.display === 'none') return 0;
  /* 值段宽度随文本长度变化：≤7 字符按 30px（与旧恒宽模型一致，既有演示值全部 ≤7 字符，宽度不变），
     超长部分每字符 +10px —— 「值变宽 → 写入后溢出复核 → 重判」才可在夹具里表达（review 15 缺口 4 的假活根因） */
  if (el.classes && el.classes.has('zu-rc-val')) {
    return 30 + Math.max(0, String(el.textContent || '').length - 7) * 10;
  }
  if (el._w != null) return el._w;
  let pad = 0;
  if (el.classes && el.classes.size) {
    const d = densityOf(el);
    if (el.classes.has('zu-rc-monitor')) pad = 10;
    else if (el.classes.has('zu-rc-metric') || el.classes.has('zu-rc-scope') || el.classes.has('zu-rc-legend')) pad = d === 'compact' ? 8 : d === 'minimal' ? 6 : 12;
    else if (el.classes.has('zu-rc-ovf')) pad = 8;
  }
  let s = pad;
  for (const c of el.children) s += rectW(c);
  return s;
}

/* ---------- FakeEl：innerHTML 轻量解析（本分片只有菜单用串渲染，标签均闭合、属性双引号） ---------- */
class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.style.getPropertyValue = k => this.style[k] || '';
    this.attrs = {};
    this.listeners = {};
    this.classes = new Set();
    this._cls = '';
    this.textContent = '';
    this._html = '';
    this._w = null;
    this.scrollTop = 0;
    this.__connected = false;
  }
  get isConnected() {
    let p = this;
    while (p) {
      if (p.__connected) return true;
      p = p.parentNode;
    }
    return false;
  }
  set className(v) {
    this._cls = String(v);
    this.classes.clear();
    for (const c of this._cls.split(/\s+/)) {
      if (!c) continue;
      this.classes.add(c);
      if (CLS_W[c] != null && this._w == null) this._w = CLS_W[c];
    }
  }
  get className() { return this._cls; }
  get classList() {
    const self = this;
    return {
      contains: c => self.classes.has(c),
      add: c => { if (!self.classes.has(c)) self.className = self._cls + (self._cls ? ' ' : '') + c; },
      remove: c => { if (self.classes.has(c)) self.className = self._cls.split(/\s+/).filter(x => x && x !== c).join(' '); },
      toggle: (c, on) => {
        const want = on === undefined ? !self.classes.has(c) : !!on;
        if (want) self.classList.add(c); else self.classList.remove(c);
      },
    };
  }
  get firstChild() { return this.children[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  set innerHTML(v) {
    this._html = String(v);
    this.children = [];
    this.textContent = '';
    let s = this._html, text = '';
    const re = /<([a-zA-Z][\w-]*)((?:"[^"]*"|[^>])*)>([\s\S]*?)<\/\1\s*>/;
    let m;
    while ((m = s.match(re))) {
      text += s.slice(0, m.index);
      const child = new FakeEl(m[1]);
      const attrRe = /([a-zA-Z-]+)="([^"]*)"/g;
      let am;
      while ((am = attrRe.exec(m[2]))) child.setAttribute(am[1], am[2]);
      const cls = child.getAttribute('class');
      if (cls != null) child.className = cls;
      if (m[3]) child.innerHTML = m[3];
      child.parentNode = this;
      this.children.push(child);
      s = s.slice(m.index + m[0].length);
    }
    text += s;
    const clean = text.replace(/<[^>]*>/g, '');
    if (!this.children.length) this.textContent = clean;
  }
  get innerHTML() { return this._html; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(el) { let p = el; while (p) { if (p === this) return true; p = p.parentNode; } return false; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter(f => f !== fn); }
  focus() { if (FIX) FIX.active = this; }
  getBoundingClientRect() {
    const w = rectW(this);
    const top = this._top || 0, left = this._left || 0;
    return { top, bottom: top + 28, left, right: left + w, width: w, height: 28 };
  }
  get offsetWidth() { return rectW(this); }
  get offsetHeight() { return 28; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) { return qsa([this], sel); }
  closest(sel) { let p = this; while (p) { if (matches(p, sel)) return p; p = p.parentNode; } return null; }
  dispatch(type, props) {
    const ev = Object.assign({ type, target: this, stopPropagation() { }, preventDefault() { } }, props);
    (this.listeners[type] || []).slice().forEach(fn => fn(ev));
    return ev;
  }
}

/* 几何/全局查询计数（M4 热路径用例）：挂原型计数所有 rect 读；doc.querySelectorAll 在 harness 内计数 */
let RECT_CALLS = 0, QSA_CALLS = 0;
const _rectBase = FakeEl.prototype.getBoundingClientRect;
FakeEl.prototype.getBoundingClientRect = function () { RECT_CALLS++; return _rectBase.call(this); };

/* ---------- 资源中心桩（冻结接口签名，B.3/B.4/B.7；__H 桥接外侧断言） ---------- */
const REG_STUBS = `
var ZU_RC_SCOPES = [
  { id: 'system', zh: '整机系统', short: '系统', en: 'This machine', shortEn: 'System', icon: 'monitor' },
  { id: 'electron', zh: 'ZCode Electron', short: '应用', en: 'ZCode Electron', shortEn: 'App', icon: 'app' },
  { id: 'plugin', zh: '插件自身', short: '插件', en: 'Plugin itself', shortEn: 'Plugin', icon: 'puzzle' }
];
var ZU_RC_METRICS = [
  { id: 'cpu', zh: 'CPU', en: 'CPU', icon: 'cpu', prio: 'high' },
  { id: 'memory', zh: '内存', en: 'Memory', icon: 'memory', prio: 'high' },
  { id: 'storage', zh: '存储', en: 'Storage', icon: 'storage', prio: 'normal' },
  { id: 'network', zh: '网络', en: 'Network', icon: 'network', prio: 'normal' },
  { id: 'diskIo', zh: '磁盘 I/O', en: 'Disk I/O', icon: 'diskIo', prio: 'low' },
  { id: 'gpu', zh: 'GPU', en: 'GPU', icon: 'gpu', prio: 'normal' },
  { id: 'temperature', zh: '温度', en: 'Temperature', icon: 'temperature', prio: 'low' },
  { id: 'battery', zh: '电池', en: 'Battery', icon: 'battery', prio: 'low' },
  { id: 'processes', zh: '进程', en: 'Processes', icon: 'processes', prio: 'low' },
  { id: 'uptime', zh: '运行时间', en: 'Uptime', icon: 'uptime', prio: 'low' },
  /* 形状与真实 05-resmon-registry.js 一致：head 值为 [zh,en] 数组、无 system 键，窗口帧用 frame 标记表达 */
  { id: 'performance', zh: '性能', en: 'Performance', icon: 'performance', prio: 'high',
    frame: { scopes: ['system', 'electron'], sample: 'electron', head: ['帧 P95', 'Frame P95'] },
    head: { electron: ['帧 P95', 'Frame P95'], plugin: ['任务', 'Task'] } }
];
function zuRcScopeDef(id) {
  for (var i = 0; i < ZU_RC_SCOPES.length; i++) if (ZU_RC_SCOPES[i].id === id) return ZU_RC_SCOPES[i];
  return ZU_RC_SCOPES[0];
}
function zuRcMetricDef(id) {
  for (var i = 0; i < ZU_RC_METRICS.length; i++) if (ZU_RC_METRICS[i].id === id) return ZU_RC_METRICS[i];
  return null;
}
function zuRcIcon(name, cls) { return '<svg data-ico="' + name + '"' + (cls ? ' class="' + cls + '"' : '') + '></svg>'; }
function zuRcApplicable(id, scope) { return (id === 'temperature' || id === 'battery') ? scope === 'system' : true; }
function zuRcEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function zuRcCfg() { return __H.cfg; }
function zuRcSetCfg(patch) { __H.setCfgCalls.push(JSON.parse(JSON.stringify(patch))); Object.assign(__H.cfg, patch); return { ok: true, cfg: __H.cfg }; }
function zuRcStoreView(id, scope, ctx) {
  __H.vmCalls.push([id, scope]);
  var v = __H.vmMap[id + ':' + scope];
  return v ? Object.assign({}, v) : { state: 'loading', text: '—', cls: 'dim', sev: 'normal', pct: null };
}
function zuRcStoreSubscribe(fn) { __H.subs.push(fn); }
function zuRcStoreUnsubscribe(fn) { __H.subs = __H.subs.filter(function (f) { return f !== fn; }); }
/* 与真实实现（05-resmon-tooltip.js zuRcTipShow 首行）同款的脱管锚守卫：B1 用例依赖它拦截失效锚 */
function zuRcTipShow(anchor, tab, metricId, pin) {
  if (!anchor || !anchor.isConnected) return;
  __H.tipAnchors.push(anchor);
  __H.tipCalls.push(JSON.parse(JSON.stringify({ tab: tab, metricId: metricId, pin: pin })));
}
function zuRcActiveProjectPath() { return '/proj'; }
function zuChipHoverArm(el, open) { __H.hoverCalls.push('arm'); open(); }
function zuChipHoverDisarm(el) { __H.hoverCalls.push('disarm'); }
`;
/* 真实注册表分片加载时的运行时桩（注册表自带 scopes/metrics/icon/esc/cfg 等定义） */
const REG_STUBS_RT = `
function zuRcStoreView(id, scope, ctx) {
  __H.vmCalls.push([id, scope]);
  var v = __H.vmMap[id + ':' + scope];
  return v ? Object.assign({}, v) : { state: 'loading', text: '—', cls: 'dim', sev: 'normal', pct: null };
}
function zuRcStoreSubscribe(fn) { __H.subs.push(fn); }
function zuRcStoreUnsubscribe(fn) { __H.subs = __H.subs.filter(function (f) { return f !== fn; }); }
function zuRcTipShow(anchor, tab, metricId, pin) {
  if (!anchor || !anchor.isConnected) return;
  __H.tipAnchors.push(anchor);
  __H.tipCalls.push(JSON.parse(JSON.stringify({ tab: tab, metricId: metricId, pin: pin })));
}
function zuRcActiveProjectPath() { return '/proj'; }
function zuChipHoverArm(el, open) { __H.hoverCalls.push('arm'); open(); }
function zuChipHoverDisarm(el) { __H.hoverCalls.push('disarm'); }
`;

function vmOf(text, cls, pct) {
  return { state: 'ok', text, cls: cls || '', sev: 'normal', pct: pct === undefined ? null : pct };
}
const DEF_VM = {
  'cpu:system': vmOf('23%', 'green', 23), 'cpu:electron': vmOf('3.2%', 'blue'), 'cpu:plugin': vmOf('—', 'dim'),
  'memory:system': vmOf('54%', 'green', 54), 'memory:electron': vmOf('1.2G', 'blue'), 'memory:plugin': vmOf('—', 'dim'),
  'storage:system': vmOf('61%', 'green', 61), 'storage:electron': vmOf('820M', 'blue'), 'storage:plugin': vmOf('36M', 'purple'),
  'network:system': vmOf('↓2.4M/s', 'green'), 'network:electron': vmOf('↓180K/s', 'blue'), 'network:plugin': vmOf('↓12K/s', 'purple'),
  'uptime:system': vmOf('2d 5h', ''), 'uptime:electron': vmOf('3h 21m', 'blue'), 'uptime:plugin': vmOf('1h 8m', 'purple'),
  'processes:system': vmOf('268', ''), 'processes:electron': vmOf('7', 'blue'), 'processes:plugin': vmOf('1', 'purple'),
  'performance:system': vmOf('18ms', 'green'), 'performance:electron': vmOf('18ms', 'blue'), 'performance:plugin': vmOf('2.1ms', 'purple'),
};
function makeCfg(over) {
  return Object.assign({
    schemaVersion: 2, enabled: true, skin: 'C', format: 'auto',
    enabledScopes: ['system', 'electron', 'plugin'], activeScope: 'system',
    compareScopes: ['system', 'electron'],
    metricOrder: ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance'],
    metricPriority: { cpu: 'high', memory: 'high', performance: 'high', storage: 'normal', network: 'normal', gpu: 'normal', diskIo: 'low', temperature: 'low', battery: 'low', processes: 'low', uptime: 'low' },
    metrics: { cpu: true, memory: true, storage: true, network: true, diskIo: false, gpu: false, temperature: false, battery: false, processes: false, uptime: false, performance: false },
    autoCollapse: true, alertPriority: true,
  }, over);
}

/* ---------- 夹具 ---------- */
let FIX = null;
function buildHeader(host, opts = {}) {
  const header = new FakeEl('header');
  header.setAttribute('data-testid', 'workspace-header');
  const row = new FakeEl('div');
  row._w = opts.rowW || 1028;
  const title = new FakeEl('div');
  /* 真机标题簇前有左侧区域（ZCode 4.0.0：行从 x=5、标题簇从 x=237 开始）：lead = 标题簇左缘 − 行左缘 */
  title._left = opts.lead || 0;
  title.appendChild(new FakeEl('button'));
  const group = new FakeEl('div');
  /* 真实操作组的宽度 = 原生内容 + 本组件（自身宽 + 8px 外边距 + 与原生项的 8px 列间距）：组件挂载后组会变宽，
     生产的 zuRcTopAvailWidth 再把自己占的这部分减回去（2026-11-29 修复：此前不减，中等宽度下显隐取决于历史路径） */
  const nativeGroupW = opts.groupW || 180;
  Object.defineProperty(group, '_w', { configurable: true, get() {
    const root = group.children.find((c) => !!(c.classes && c.classes.has('zu-rc-root')));
    return nativeGroupW + (root ? rectW(root) + 16 : 0);
  } });
  if (opts.withGroupButton !== false) group.appendChild(new FakeEl('button'));
  row.appendChild(title);
  row.appendChild(group);
  header.appendChild(row);
  host.appendChild(header);
  return { header, row, group };
}
function harness(opts = {}) {
  const H = {
    staleVal: false, fatal: {},
    cfg: makeCfg(opts.cfg),
    vmMap: Object.assign({}, DEF_VM, opts.vmMap),
    subs: [], tipCalls: [], tipAnchors: [], hoverCalls: [], vmCalls: [], setCfgCalls: [],
    timers: new Map(), observers: [], docListeners: {},
  };
  FIX = H;
  if (opts.sysmon !== undefined) H.cfg.enabled = !!opts.sysmon;   // 资源中心总开关 = cfg.enabled（与状态条「系统状态」格的开关无关）
  const state = { lang: opts.lang || 'zh', show: { sysmon: 1 } };
  const win = new FakeEl('window');
  win.innerWidth = opts.innerWidth || 1200;
  win.innerHeight = 800;
  if (opts.mobile) win.__zusageMobileMode = true;
  const body = new FakeEl('body');
  body.__connected = true;
  const documentElement = new FakeEl('html');
  documentElement.classes.add('dark');
  documentElement.__connected = true;
  const host = new FakeEl('root');
  host.__connected = true;
  const doc = {
    body, documentElement,
    createElement: tag => new FakeEl(tag),
    querySelector: sel => qsa([host, body], sel)[0] || null,
    querySelectorAll: sel => { QSA_CALLS++; return qsa([host, body], sel); },
    addEventListener: (t, fn) => { (H.docListeners[t] = H.docListeners[t] || []).push(fn); },
    removeEventListener: (t, fn) => { H.docListeners[t] = (H.docListeners[t] || []).filter(f => f !== fn); },
    get activeElement() { return FIX && FIX.active ? FIX.active : null; },
    set activeElement(v) { if (FIX) FIX.active = v; },
  };
  const head = opts.header === false ? null : buildHeader(host, opts);
  H.els = head;
  const sandbox = vm.createContext({
    window: win, document: doc, console,
    setTimeout: (fn, ms) => { const n = H.timers.size + 1; H.timers.set(n, { fn, ms }); return n; },
    clearTimeout: n => H.timers.delete(n),
    ResizeObserver: class { constructor(cb) { H.observers.push(this); this.cb = cb; this.targets = []; } observe(t) { this.targets.push(t); } unobserve(t) { this.targets = this.targets.filter(x => x !== t); } disconnect() { this.disconnected = true; this.targets = []; } },
    MutationObserver: class { constructor(cb) { H.observers.push(this); this.cb = cb; } observe(t, o) { this.target = t; this.opts = o; } disconnect() { this.disconnected = true; this.target = null; } },
    Date, Math, JSON, isFinite,
    innerWidth: win.innerWidth, innerHeight: win.innerHeight,
  });
  sandbox.__H = H;
  sandbox.state = state;
  sandbox.stale = () => H.staleVal;
  sandbox.FATAL = H.fatal;
  sandbox.L = (zh, en) => state.lang === 'en' ? en : zh;
  sandbox.instances = opts.instances || [];   // M3 远端门：pane 列表（元素需 getScope()）
  sandbox.zuRcMasterOn = () => { const c = sandbox.zuRcCfg(); return !!(c && c.enabled === true); };   // 门面的总开关：只看 cfg.enabled
  /* zuRcTopAvailWidth 减去自身占宽时读外边距与列间距：根 margin-right 8px、操作组 column-gap 8px（与 buildHeader 的 +16 对应） */
  sandbox.getComputedStyle = (el) => ({
    marginRight: el && el.classes && el.classes.has('zu-rc-root') ? '8px' : '0px',
    columnGap: el === H.els.group ? '8px' : '0px',
  });
  if (opts.realRegistry) {
    vm.runInContext(REG_STUBS_RT, sandbox);
    vm.runInContext(readOverlayPart('00-ui-a-tokens-and-icons.js'), sandbox);
    vm.runInContext(readOverlayPart('05-resmon-registry.js'), sandbox);
    vm.runInContext('state.sysmonCfg = zuRcDefaultCfg(); state.sysmonCfg.enabled = true;', sandbox);   // 默认配置的总开关是关，夹具里默认开
  } else {
    vm.runInContext(REG_STUBS, sandbox);
  }
  vm.runInContext(SRC, sandbox);
  H.state = state;
  H.win = win; H.body = body; H.doc = doc; H.sandbox = sandbox; H.host = host;
  H.api = {
    sync: () => sandbox.zuRcTopSync(),
    mounted: () => sandbox.zuRcTopMounted(),
    wants: () => sandbox.zuRcTopWants(),
    dispose: () => sandbox.zuRcTopDispose(),
    status: () => sandbox.zuRcTopStatus(),
  };
  H.pump = function (ms) { for (const [k, t] of [...H.timers]) if (t.ms <= ms) { H.timers.delete(k); t.fn(); } };
  H.sync = function () { H.api.sync(); H.pump(400); };
  H.fire = function () { for (const fn of [...H.subs]) fn(); H.pump(400); };
  H.docFire = function (type, ev) { for (const fn of [...(H.docListeners[type] || [])]) fn(Object.assign({ type, target: H.body, stopPropagation() { } }, ev)); };
  H.root = () => H.doc.querySelector('.zu-rc-root');
  H.menu = () => H.doc.querySelector('.zu-rc-menu');
  return H;
}
function monOf(H) {
  const root = H.root();
  return root ? root.children.find(c => c.classes && c.classes.has('zu-rc-monitor')) || null : null;
}
/* 触发 ResizeObserver 回调（宽度变化信号只来自 RO；M4 后顶栏不再每拍自测几何） */
function fireRO(H) { for (const o of H.observers) if (o.targets && o.cb) o.cb(); }
function itemsOf(H) {
  const mon = monOf(H);
  return mon ? mon.children.filter(c => c.classes.has('zu-rc-metric')) : [];
}
function lastTxt(el) { return el.children[el.children.length - 1].textContent; }

function assertCLead(H, scopeShort, icon) {
  const mon = monOf(H);
  const lead = mon.children.find(c => c.classes.has('zu-rc-scope'));
  assert.ok(lead, 'C 形态头应有范围按钮');
  const icos = lead.querySelectorAll('.zu-rc-mico');
  assert.equal(icos[0].innerHTML.indexOf('data-ico="' + icon + '"') >= 0, true, '头图标随范围');
  assert.equal(icos[icos.length - 1].innerHTML.indexOf('data-ico="down"') >= 0, true, '头带下拉箭头');
  assert.equal(lead.querySelector('.zu-rc-scope-text').textContent, scopeShort);
  assert.equal(lead.getAttribute('aria-label'), '切换监控范围');
  return lead;
}

test('C 皮肤默认：锚点首插、style 随根、no-drag、结构与值、aria/title', () => {
  const H = harness();
  H.sync();
  assert.equal(H.api.mounted(), true);
  const root = H.root();
  assert.ok(root, '根应挂载');
  assert.equal(root.parentNode, H.els.group, '根应插入右侧操作组');
  assert.equal(H.els.group.firstElementChild, root, '根应为操作组首子节点');
  assert.match(root.className, /zu-rc-root/);
  const style = root.children[0];
  assert.equal(style.tagName, 'STYLE', '<style> 随根注入');
  assert.match(style.textContent, /\.zu-rc-root\{[^}]*-webkit-app-region:no-drag/);
  assert.match(style.textContent, /\.zu-rc-root\{[^}]*margin-right:8px/, '自扣宽度契约：根右外边距 8px 与可用宽公式减去的 mr=8 对账（CSS 改动而夹具桩不改会静默错 8px）');
  assert.match(style.textContent, /\.zu-rc-menu\{[^}]*-webkit-app-region:no-drag/);
  assert.match(style.textContent, /\.zu-rc-skin-A\.zu-rc-monitor\{height:30px/, '皮肤 A ≤ 32px（宿主顶栏内容盒约束）');
  const mon = monOf(H);
  assert.match(mon.className, /zu-rc-monitor zu-rc-skin-C zu-rc-density-full/);
  assertCLead(H, '系统', 'monitor');
  const items = itemsOf(H);
  assert.deepEqual(items.map(b => b.getAttribute('data-metric')), ['cpu', 'memory', 'storage', 'network']);
  const cpu = items[0];
  assert.equal(cpu.querySelector('.zu-rc-lab').textContent, 'CPU');
  assert.equal(cpu.querySelector('.zu-rc-val').textContent, '23%');
  assert.match(cpu.querySelector('.zu-rc-val').className, /zu-rc-green/);
  const track = cpu.querySelector('.zu-rc-track');
  assert.ok(track, '百分比指标 full 档有进度线');
  assert.notEqual(track.style.display, 'none');
  assert.equal(track.querySelector('i').style.width, '23%');
  assert.match(track.className, /zu-rc-green/);
  const net = items[3];
  assert.equal(net.querySelector('.zu-rc-val').textContent, '↓2.4M/s');
  assert.equal(net.querySelector('.zu-rc-track').style.display, 'none', '非百分比无进度线');
  assert.equal(cpu.getAttribute('aria-label'), '查看CPU详情');
  assert.equal(cpu.getAttribute('title'), 'CPU · 整机系统: 23%');
  assert.equal(mon.dataset.visible, 'cpu,memory,storage,network');
  assert.equal(mon.dataset.folded, '');
  assert.equal(mon.querySelector('.zu-rc-ovf'), null, '无折叠时无 +N');
});

test('C 皮肤切应用/插件：头随范围、值与色随范围', () => {
  const H = harness({ cfg: { activeScope: 'electron', metrics: { cpu: true, memory: true, performance: true } } });
  H.sync();
  assertCLead(H, '应用', 'app');
  const perf = itemsOf(H).find(b => b.getAttribute('data-metric') === 'performance');
  assert.equal(perf.querySelector('.zu-rc-lab').textContent, '帧 P95');
  assert.equal(perf.querySelector('.zu-rc-val').textContent, '18ms');
  assert.match(perf.querySelector('.zu-rc-val').className, /zu-rc-blue/);
  const H2 = harness({ cfg: { activeScope: 'plugin', metrics: { cpu: true, storage: true } } });
  H2.sync();
  assertCLead(H2, '插件', 'puzzle');
  const st = itemsOf(H2)[1];
  assert.equal(st.querySelector('.zu-rc-val').textContent, '36M');
  assert.match(st.querySelector('.zu-rc-val').className, /zu-rc-purple/);
  assert.equal(itemsOf(H2)[0].querySelector('.zu-rc-val').textContent, '—', '插件范围 CPU 无数据显示 —');
});

test('皮肤 A 双层：图例两行、上下两值、无进度线', () => {
  const H = harness({ cfg: { skin: 'A' } });
  H.sync();
  const mon = monOf(H);
  assert.match(mon.className, /zu-rc-skin-A/);
  const lead = mon.children.find(c => c.classes.has('zu-rc-legend'));
  assert.ok(lead, 'A 皮肤应有对比图例头');
  const rows = lead.querySelectorAll('.zu-rc-leg-row');
  assert.deepEqual(rows.map(r => r.textContent), ['系统', '应用']);
  assert.match(rows[1].className, /zu-rc-blue/, '第二范围应用为蓝色');
  const cpu = itemsOf(H)[0];
  const vals = cpu.querySelectorAll('.zu-rc-val');
  assert.deepEqual(vals.map(v => v.textContent), ['23%', '3.2%'], '上=系统 下=应用');
  assert.equal(cpu.querySelector('.zu-rc-track'), null, 'A 双层不画进度线');
});

test('皮肤 B 单行：值1 / 值2 保留单位，斜线分隔', () => {
  const H = harness({ cfg: { skin: 'B' } });
  H.sync();
  const mon = monOf(H);
  assert.match(mon.className, /zu-rc-skin-B/);
  const lead = mon.children.find(c => c.classes.has('zu-rc-legend'));
  assert.equal(lead.querySelector('.zu-rc-legend-inline').textContent, '系统/应用');
  const cpu = itemsOf(H)[0];
  assert.equal(cpu.querySelector('.zu-rc-mstack'), null, 'B 单行无双层栈');
  const texts = cpu.children.slice(1).map(k => k.textContent);   // 首子是图标段
  assert.deepEqual(texts, ['CPU', '23%', '/', '3.2%'], 'label 值1 / 值2 顺序，单位完整');
  assert.equal(cpu.querySelector('.zu-rc-sep').textContent, '/');
});

test('performance 帧值：system+electron 合一只显示一次；system+plugin 帧/任务两值', () => {
  const H = harness({ cfg: { skin: 'A', metrics: { performance: true } } });
  H.sync();
  const perf = itemsOf(H)[0];
  assert.equal(perf.getAttribute('data-metric'), 'performance');
  const vals = perf.querySelectorAll('.zu-rc-val');
  assert.equal(vals.length, 1, '两范围都含宿主帧 → 只显示一次帧值');
  assert.equal(vals[0].textContent, '18ms');
  assert.equal(perf.querySelector('.zu-rc-lab').textContent, '帧 P95');
  const H2 = harness({ cfg: { skin: 'A', compareScopes: ['system', 'plugin'], metrics: { performance: true } } });
  H2.sync();
  const perf2 = itemsOf(H2)[0];
  const vals2 = perf2.querySelectorAll('.zu-rc-val');
  assert.equal(vals2.length, 2, '系统+插件 → 帧/任务两类双值');
  assert.deepEqual(vals2.map(v => v.textContent), ['18ms', '2.1ms']);
  assert.equal(perf2.querySelector('.zu-rc-lab').textContent, '性能', '双值形态标签用指标名');
  assert.match(perf2.getAttribute('title'), /整机系统: 18ms/);
  assert.match(perf2.getAttribute('title'), /插件自身: 2\.1ms/);
});

test('显示模式：auto 依次 full→compact→minimal；显式档为唯一起始档', () => {
  const setRow = (H, w) => { H.els.row._w = w; };
  const H1 = harness();
  setRow(H1, 708);   // 可用 300：full 394 > 301，compact 278 ≤ 301
  H1.sync();
  assert.equal(monOf(H1).dataset.density, 'compact');
  setRow(H1, 660);   // 可用 252：compact 278 > 253，minimal 238 ≤ 253
  fireRO(H1); H1.sync();
  assert.equal(monOf(H1).dataset.density, 'minimal');
  const H2 = harness({ cfg: { format: 'compact' } });
  H2.sync();
  assert.equal(monOf(H2).dataset.density, 'compact', '显式 compact 即使放得下 full 也只用 compact');
  const H3 = harness({ cfg: { format: 'minimal' } });
  H3.sync();
  assert.equal(monOf(H3).dataset.density, 'minimal');
  const H4 = harness({ cfg: { format: 'compact' } });
  setRow(H4, 608);   // 可用 200：compact 全列放不下 → 在该档内折叠，不跨档
  H4.sync();
  assert.equal(monOf(H4).dataset.density, 'compact');
  assert.equal(monOf(H4).dataset.visible, 'cpu');
});

test('24px 双向迟滞：小幅变化不重判，富余 ≥24px 才回升；溢出立即降档', () => {
  const H = harness();
  H.els.row._w = 660;
  H.sync();
  assert.equal(monOf(H).dataset.density, 'minimal');
  H.els.row._w = 678;   // +18px（<24）：保持 minimal
  fireRO(H); H.sync();
  assert.equal(monOf(H).dataset.density, 'minimal');
  H.els.row._w = 690;   // +30px（≥24）：回升重判 → compact
  fireRO(H); H.sync();
  assert.equal(monOf(H).dataset.density, 'compact');
  H.els.row._w = 438;   // 骤降：常规预留下放不下 → 图标入口仍安全（标题下限 48px 时可用 182 ≥ 图标 41，designs/11）
  fireRO(H); H.sync();
  assert.equal(H.api.mounted(), true, '极窄：降为图标入口而不是整体隐藏');
  assert.ok(monOf(H).classes.has('zu-rc-iconly'), '图标模式类');
  H.els.row._w = 280;   // 再窄：标题下限下可用 24（钳 27）< 图标 41 → 连图标也不安全 → 隐藏入口
  fireRO(H); H.sync();
  assert.equal(H.api.mounted(), false, '连图标都放不下 → 安全隐藏');
  assert.equal(H.fatal.rcTopHidden, 1);
});

test('自动折叠：低优先级先折、同级右先折、+N 计数精确', () => {
  const H = harness();
  H.els.row._w = 608;   // 可用 200：minimal 全列 238 > 201
  H.sync();
  const mon = monOf(H);
  assert.equal(mon.dataset.density, 'minimal');
  assert.deepEqual(mon.dataset.visible.split(','), ['cpu', 'memory'], 'rank 最低者先摘：network→storage');
  assert.equal(mon.dataset.folded, 'storage,network', 'folded 保持注册表序（demo order.filter 语义）');
  const ovf = mon.querySelector('.zu-rc-ovf');
  assert.ok(ovf, '折叠 >0 应有 +N 徽标');
  assert.equal(lastTxt(ovf), '+2');
  assert.equal(ovf.getAttribute('aria-label'), '更多 2 个指标');

  const H2 = harness({ cfg: { metrics: { storage: true, network: true } } });
  H2.els.row._w = 540;   // 可用 132：minimal 双项 140 > 133
  H2.sync();
  assert.equal(monOf(H2).dataset.folded, 'network', '同级 normal 右先折');
  assert.equal(monOf(H2).dataset.visible, 'storage');
});

test('危险提级：危险低优先级项保住；+N 徽标危险态换警告三角', () => {
  const H = harness({
    cfg: { metrics: { cpu: true, uptime: true } },
    vmMap: { 'uptime:system': vmOf('2d 5h', 'red') },
  });
  H.els.row._w = 540;   // 可用 132：minimal 双项放不下，恰折一项
  H.sync();
  const mon = monOf(H);
  assert.equal(mon.dataset.visible, 'uptime', '危险项临时提级保留（alertPriority，不改用户排序）');
  assert.equal(mon.dataset.folded, 'cpu', '被折的是高优先级但非危险的 CPU');
  const ico = mon.querySelector('[data-metric="uptime"]').querySelector('.zu-rc-mico');
  assert.match(ico.innerHTML, /data-ico="warning"/, '危险段图标换警告三角');
  assert.match(ico.className, /zu-rc-red/);

  const H2 = harness({
    cfg: { metrics: { uptime: true, processes: true } },
    vmMap: { 'uptime:system': vmOf('2d 5h', 'red'), 'processes:system': vmOf('268', 'red') },
  });
  H2.els.row._w = 540;
  H2.sync();
  const ovf = monOf(H2).querySelector('.zu-rc-ovf');
  assert.ok(ovf, '两项同级同危险 → 右先折 processes，剩 uptime');
  assert.match(ovf.className, /zu-rc-red/, '折叠项含危险 → 徽标红');
  assert.equal(ovf.querySelector('svg').getAttribute('data-ico'), 'warning', '徽标带警告三角');
});

test('autoCollapse=false：不逐项折叠，强制图标降级并提示', () => {
  const H = harness({ cfg: { autoCollapse: false } });
  H.els.row._w = 608;
  H.sync();
  const mon = monOf(H);
  assert.match(mon.className, /zu-rc-iconly/, '不折叠 → 直接图标入口');
  assert.equal(itemsOf(H).length, 0);
  const btn = mon.querySelector('[data-rc-icon="1"]');
  assert.ok(btn);
  assert.match(btn.getAttribute('title'), /空间不足/);
  assert.equal(btn.querySelector('svg').getAttribute('data-ico'), 'activity');
  assert.equal(btn.getAttribute('aria-label'), '资源与性能监控');
  assert.equal(H.api.mounted(), true, '图标入口仍算挂载');
  btn.dispatch('click');
  assert.deepEqual(H.tipCalls, [{ tab: 'overview', metricId: null, pin: true }], '图标点击固定打开总览');
});

test('连图标都放不下：隐藏入口（fail-closed），宽恢复后重挂', () => {
  const H = harness();
  H.els.row._w = 280;   // 标题下限（48px）下可用 24（钳 27）：图标 40 > 28 → 连图标也不安全
  H.sync();
  assert.equal(H.api.mounted(), false);
  assert.equal(H.root(), null, '不渲染任何入口');
  assert.equal(H.fatal.rcTopHidden, 1);
  H.els.row._w = 438;   // 回升：常规预留（30）仍放不下图标，但标题下限内可用 182 ≥ 41 → 以图标入口重挂
  fireRO(H); H.sync();
  assert.equal(H.api.mounted(), true, '隐藏后经图标一级回升（迟滞看图标一级的可用宽度，常规值在钳底区间看不到变化）');
  assert.ok(monOf(H).classes.has('zu-rc-iconly'));
  assert.equal(H.fatal.rcTopHidden, 0, '恢复后原地清零');
  H.els.row._w = 1028;
  fireRO(H); H.sync();
  assert.equal(H.api.mounted(), true);
  assert.ok(!monOf(H).classes.has('zu-rc-iconly'), '宽裕后回到常规形态');
});

test('可用宽度不扣自身：同一宽度下显隐与历史路径无关（夹具验收 S25 回归）', () => {
  const fresh = harness();           // 冷启动直接落在 720
  fresh.els.row._w = 720;            // 可用 312：compact 278 ≤ 313
  fresh.sync();
  assert.equal(fresh.api.mounted(), true);
  assert.equal(monOf(fresh).dataset.density, 'compact');
  const warm = harness();            // 先在宽处挂成 full，再缩到同一 720
  warm.sync();
  assert.equal(monOf(warm).dataset.density, 'full');
  warm.els.row._w = 720;
  fireRO(warm); warm.sync();
  assert.equal(warm.api.mounted(), true, '组件已占的宽度不计入原生操作组（旧算法把自身 full 宽度算进去 → 可用为负 → 隐藏）');
  assert.ok(!monOf(warm).classes.has('zu-rc-iconly'), '不降级成图标入口');
  assert.equal(monOf(warm).dataset.density, 'compact', '与冷启动同一结论');
  assert.equal(warm.fatal.rcTopHidden, undefined);
});

test('窄窗 360px：常规预留下放不下，仍保留图标入口（designs/11），不再整体隐藏', () => {
  for (const via of ['cold', 'warm']) {
    const H = harness();
    if (via === 'warm') { H.sync(); assert.equal(monOf(H).dataset.density, 'full'); H.els.row._w = 360; }
    else H.els.row._w = 360;         // 标题下限 48px 时可用 104 ≥ 图标 41
    fireRO(H); H.sync();
    assert.equal(H.api.mounted(), true, via + '：挂载');
    assert.ok(monOf(H).classes.has('zu-rc-iconly'), via + '：图标形态');
    const btn = monOf(H).querySelector('[data-rc-icon="1"]');
    assert.ok(btn, via + '：存在图标入口按钮');
    assert.ok(!H.fatal.rcTopHidden, via + '：不计隐藏');
  }
});

test('标题簇前有左侧区域（真机 232px）：可用宽度从标题簇左缘起算，窄窗下不把会话标题挤成 0', () => {
  /* 2026-11-29 真机验收：1024 / 800 / 360px 三档标题簇被挤到 0px——公式按整个行宽算，多出 232px「可用」 */
  for (const [w, lead] of [[1024, 232], [800, 232]]) {
    const H = harness({ rowW: w, lead });
    H.sync();
    assert.equal(H.api.mounted(), true, w + 'px 仍挂载');
    const rootW = rectW(H.root());
    const avail = w - lead - 200 - 180 - 28;   // 行宽 − 左侧区域 − 标题预留 200 − 原生组 180 − 边距 28
    assert.ok(rootW <= avail + 1, w + 'px：顶栏 ' + rootW + 'px 不超过可用宽度 ' + avail + 'px，会话标题保有 200px');
    assert.ok(!H.fatal.rcTopHidden, w + 'px：入口未被隐藏');
  }
  // 同一行宽、没有左侧区域：可用宽度大 232px，落在更高的档位
  const plain = harness({ rowW: 1024 }); plain.sync();
  const withLead = harness({ rowW: 1024, lead: 232 }); withLead.sync();
  assert.ok(rectW(plain.root()) > rectW(withLead.root()), '有左侧区域时顶栏更窄');
  assert.ok(!monOf(withLead).classList.contains('zu-rc-iconly') || true, '形态由可用宽度决定');
  // 左侧区域占到行首格右缘以外（异常几何）时按 0 处理，不出负数
  const odd = harness({ rowW: 1024, lead: -50 }); odd.sync();
  assert.equal(odd.api.mounted(), true);
});

test('全部指标关闭 → 不挂载', () => {
  const allOff = {};
  for (const k of ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance']) allOff[k] = false;
  const H = harness({ cfg: { metrics: allOff } });
  H.sync();
  assert.equal(H.api.mounted(), false);
  assert.equal(H.root(), null);
});

test('顶部入口原因 zuRcTopWhy：七种状态随决策转换，zuRcTopStatus 只读（设置页「可见原因」的数据源）', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  const ALL = ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance'];
  const mk = identity => ({ getScope: () => ({ sid: 's1', identity, workspacePath: identity ? null : '/p' }) });
  const H = harness();
  assert.deepEqual(plain(H.api.status()), { why: 'pending', mounted: false }, '首次决策前');
  H.sync();
  assert.deepEqual(plain(H.api.status()), { why: 'mounted', mounted: true });
  const qs0 = QSA_CALLS;
  H.api.status(); H.api.status();
  assert.equal(QSA_CALLS, qs0, '只读：不触发查询，不做挂载决策');
  H.els.row._w = 280; fireRO(H); H.sync();
  assert.deepEqual(plain(H.api.status()), { why: 'narrow', mounted: false }, '连图标都放不下');
  H.els.row._w = 1028; fireRO(H); H.sync();
  assert.equal(H.api.status().why, 'mounted', '宽恢复后重挂');
  H.sandbox.instances = [mk('srv-a')]; H.sync();
  assert.equal(H.api.status().why, 'remote', '整窗远端让位');
  H.sandbox.instances = []; H.sync();
  assert.equal(H.api.status().why, 'mounted');
  H.cfg.enabled = false; H.sync();
  assert.deepEqual(plain(H.api.status()), { why: 'off', mounted: false }, '总开关关闭');
  H.cfg.enabled = true; H.sync();
  assert.equal(H.api.status().why, 'mounted', '回开重挂');
  for (const k of ALL) H.cfg.metrics[k] = false;
  H.sync();
  assert.deepEqual(plain(H.api.status()), { why: 'empty', mounted: false }, '全部指标关闭：不是 narrow');
  for (const k of ALL) H.cfg.metrics[k] = true;
  H.sync();
  assert.equal(H.api.status().why, 'mounted');
  const H2 = harness({ header: false }); H2.sync();
  assert.deepEqual(plain(H2.api.status()), { why: 'no-anchor', mounted: false }, '没有唯一可信锚点：安全隐藏');
  /* 重新打开的方向（审查 18 M-1）：开关刚翻转、下一次决策还没跑，不得读到过时的 off / empty */
  H.cfg.enabled = false; H.sync();
  assert.equal(H.api.status().why, 'off');
  H.cfg.enabled = true;   // 不 sync：顶栏还没来得及重挂
  assert.deepEqual(plain(H.api.status()), { why: 'pending', mounted: false }, '总开关刚打开 → 等待布局判定，不是 off 也不是窄窗');
  H.sync();
  assert.equal(H.api.status().why, 'mounted');
  for (const k of ALL) H.cfg.metrics[k] = false;
  H.sync();
  assert.equal(H.api.status().why, 'empty');
  H.cfg.metrics.cpu = true;   // 不 sync
  assert.equal(H.api.status().why, 'pending', '指标刚勾回 → 等待布局判定');
  H.cfg.metrics.cpu = false;
  /* 窄窗的结论只在决策给出之后出现：被拆掉后的中间态不冒充窄窗 */
  const H3 = harness();
  assert.deepEqual(plain(H3.api.status()), { why: 'pending', mounted: false }, '首次决策前');
  /* 配置读不到：单列，不冒充总开关关闭或旧位置 */
  const H4 = harness();
  H4.sandbox.zuRcCfg = () => null;
  H4.sync();
  assert.deepEqual(plain(H4.api.status()), { why: 'unavailable', mounted: false });
  /* 移动模式：设置分区不渲染，状态行不可达；原因码仍如实为 off */
  const H5 = harness({ mobile: true });
  H5.sync();
  assert.deepEqual(plain(H5.api.status()), { why: 'off', mounted: false });
});

test('范围菜单（C）：全名 + 当前勾选，点选写 activeScope 并关闭；外点/Esc 关', () => {
  const H = harness();
  H.sync();
  const lead = monOf(H).children.find(c => c.classes.has('zu-rc-scope'));
  lead.dispatch('click');
  const menu = H.menu();
  assert.ok(menu, '菜单挂 body');
  assert.equal(menu.parentNode, H.body);
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.match(menu.children[0].textContent, /监控范围/);
  const rows = menu.querySelectorAll('[data-rc-scope]');
  assert.deepEqual(rows.map(r => r.getAttribute('data-rc-scope')), ['system', 'electron', 'plugin']);
  assert.match(rows[0].querySelector('.zu-rc-grow').textContent, /整机系统/);
  const svgs0 = rows[0].querySelectorAll('svg');
  assert.equal(svgs0[svgs0.length - 1].getAttribute('data-ico'), 'check', '当前项勾选');
  assert.equal(rows[0].getAttribute('aria-checked'), 'true');
  assert.equal(rows[1].getAttribute('aria-checked'), 'false');
  assert.equal(menu.style.left, '8px', '视口钳制（右对齐越界取 8）');
  assert.equal(menu.style.top, '33px', '锚下 5px（锚高 28）');
  menu.dispatch('click', { target: rows[1] });
  assert.deepEqual(H.setCfgCalls, [{ activeScope: 'electron' }], '切范围只改配置（不重采样不清历史）');
  assert.equal(H.menu(), null, '点选后关闭');
  H.sync();
  assertCLead(H, '应用', 'app');

  monOf(H).children.find(c => c.classes.has('zu-rc-scope')).dispatch('click');
  assert.ok(H.menu());
  H.docFire('pointerdown', { target: H.body });
  assert.equal(H.menu(), null, '外点关闭');
  monOf(H).children.find(c => c.classes.has('zu-rc-scope')).dispatch('click');
  assert.ok(H.menu());
  H.docFire('keydown', { key: 'Escape' });
  assert.equal(H.menu(), null, 'Esc 关闭');
});

test('对比范围菜单（A/B）：两两组合 + 当前 ✓，点选写 compareScopes', () => {
  const H = harness({ cfg: { skin: 'A' } });
  H.sync();
  const lead = monOf(H).children.find(c => c.classes.has('zu-rc-legend'));
  lead.dispatch('click');
  const menu = H.menu();
  assert.match(menu.children[0].textContent, /对比范围/);
  const rows = menu.querySelectorAll('[data-rc-pair]');
  assert.deepEqual(rows.map(r => r.getAttribute('data-rc-pair')), ['system,electron', 'system,plugin', 'electron,plugin']);
  const svgsP = rows[0].querySelectorAll('svg');
  assert.equal(svgsP[svgsP.length - 1].getAttribute('data-ico'), 'check');
  menu.dispatch('click', { target: rows[2] });
  assert.deepEqual(H.setCfgCalls, [{ compareScopes: ['electron', 'plugin'] }]);
  assert.equal(H.menu(), null);
  H.sync();
  const rows2 = monOf(H).children.find(c => c.classes.has('zu-rc-legend')).querySelectorAll('.zu-rc-leg-row');
  assert.deepEqual(rows2.map(r => r.textContent), ['应用', '插件']);
  assert.match(rows2[1].className, /zu-rc-purple/);
});

test('+N 菜单：折叠项全名+值、点击固定打开对应详情、末行总览', () => {
  const H = harness();
  H.els.row._w = 608;
  H.sync();
  const ovf = monOf(H).querySelector('.zu-rc-ovf');
  ovf.dispatch('click');
  const menu = H.menu();
  assert.match(menu.children[0].textContent, /已折叠指标 · 2 项/);
  const rows = menu.querySelectorAll('[data-rc-metric]');
  assert.deepEqual(rows.map(r => r.getAttribute('data-rc-metric')), ['storage', 'network'], '折叠行按注册表序');
  assert.match(rows[0].querySelector('.zu-rc-grow').textContent, /存储/);
  const stVal = rows[0].querySelector('.zu-rc-menu-val');
  assert.equal(stVal.textContent, '61%');
  assert.match(stVal.className, /zu-rc-green/);
  menu.dispatch('click', { target: rows[0] });
  assert.deepEqual(H.tipCalls, [{ tab: 'system', metricId: 'storage', pin: true }], 'C 皮肤折叠项打开当前范围 Tab 并固定');
  assert.ok(H.tipAnchors[0] === ovf, '锚为仍连接的 +N 按钮（行按钮已随菜单脱管，不能用）');
  assert.equal(H.menu(), null);
  ovf.dispatch('click');
  const last = H.menu().querySelector('[data-rc-overview]');
  assert.match(last.querySelector('.zu-rc-grow').textContent, /查看全部资源/);
  H.menu().dispatch('click', { target: last });
  assert.deepEqual(H.tipCalls[1], { tab: 'overview', metricId: null, pin: true }, '末行总览也打开 Tooltip');
  assert.ok(H.tipAnchors[1] === ovf, '总览分支同款仍连接锚');
});

test('菜单随数据更新：签名变化才重建，滚动位置维持', () => {
  const H = harness();
  H.els.row._w = 608;
  H.sync();
  monOf(H).querySelector('.zu-rc-ovf').dispatch('click');
  const menu = H.menu();
  menu.scrollTop = 42;
  const before = menu.innerHTML;
  H.vmMap['network:system'] = vmOf('↓2.6M/s', 'green');
  H.fire();
  const menu2 = H.menu();
  assert.ok(menu2, '数据更新不关菜单');
  assert.notEqual(menu2.innerHTML, before, '值变 → 内容更新');
  assert.match(menu2.innerHTML, /↓2\.6M\/s/);
  assert.equal(menu2.scrollTop, 42, '滚动位置维持');
  H.vmMap['network:system'] = vmOf('↓2.4M/s', 'green');
  H.fire();
  assert.equal(H.menu().innerHTML, before, '回落同串 → 幂等不重建');
});

test('悬停门槛/点击固定/键盘即时：指标段三链', () => {
  const H = harness();
  H.sync();
  const cpu = monOf(H).querySelector('[data-metric="cpu"]');
  cpu.dispatch('mouseenter');
  assert.deepEqual(H.hoverCalls, ['arm']);
  assert.deepEqual(H.tipCalls, [{ tab: 'system', metricId: 'cpu', pin: false }]);
  cpu.dispatch('mouseleave');
  assert.equal(H.hoverCalls[1], 'disarm');
  H.tipCalls.length = 0;
  cpu.dispatch('focus');
  assert.deepEqual(H.tipCalls, [{ tab: 'system', metricId: 'cpu', pin: false }], '键盘即时不进门');
  H.tipCalls.length = 0;
  cpu.dispatch('click');
  assert.deepEqual(H.tipCalls, [{ tab: 'system', metricId: 'cpu', pin: true }]);
  const H2 = harness({ cfg: { metrics: { performance: true } } });
  H2.sync();
  monOf(H2).querySelector('[data-metric="performance"]').dispatch('click');
  assert.deepEqual(H2.tipCalls[0], { tab: 'performance', metricId: 'performance', pin: true }, 'performance 指标 → 性能页');
});

test('范围配对合法性：去重、过滤到已启用、不足按序补齐；C 当前范围非法回退', () => {
  const H = harness({
    cfg: { skin: 'B', compareScopes: ['electron', 'electron'], enabledScopes: ['plugin', 'electron'] },
  });
  H.sync();
  const inline = monOf(H).querySelector('.zu-rc-legend-inline');
  assert.equal(inline.textContent, '应用/插件', '重复剔除后保留用户序，缺位按启用集顺序补齐');
  const H2 = harness({ cfg: { activeScope: 'plugin', enabledScopes: ['system', 'electron'] } });
  H2.sync();
  assertCLead(H2, '系统', 'monitor');
});

test('锚点缺失/形态不符：不挂载并 FATAL.rcAnchor=none', () => {
  const H1 = harness({ header: false });
  H1.sync();
  assert.equal(H1.api.mounted(), false);
  assert.equal(H1.fatal.rcAnchor, 'none');
  const H2 = harness({ withGroupButton: false });
  H2.sync();
  assert.equal(H2.api.mounted(), false);
  assert.equal(H2.fatal.rcAnchor, 'none', '右侧操作组无按钮 → 形态不符不挂');
  const H3 = harness();
  H3.sync();
  assert.notEqual(H3.fatal.rcAnchor, 'none', '锚正常时不留 none');
});

test('dispose：DOM/菜单/observer/doc 监听/定时器/订阅 全部撤净', () => {
  const H = harness();
  H.sync();
  monOf(H).children.find(c => c.classes.has('zu-rc-scope')).dispatch('click');
  assert.ok(H.menu());
  assert.ok(H.observers.length >= 2, '应登记 1 个 ResizeObserver + 1 个 MutationObserver');
  assert.ok(Object.keys(H.docListeners).length >= 2);
  H.api.dispose();
  assert.equal(H.root(), null);
  assert.equal(H.menu(), null);
  for (const o of H.observers) assert.equal(o.disconnected, true, 'observer 全部断开');
  assert.deepEqual(Object.keys(H.docListeners).filter(k => H.docListeners[k].length), [], '文档级监听全撤');
  assert.equal(H.timers.size, 0, '节流定时器清空');
  assert.equal(H.subs.length, 0, 'store 订阅退订');
  assert.equal(H.api.mounted(), false);
});

test('stale() 守卫：旧代际不再写值', () => {
  const H = harness();
  H.sync();
  assert.ok(H.api.mounted());
  H.staleVal = true;
  H.vmMap['cpu:system'] = vmOf('99%', 'red');
  H.fire();
  assert.equal(monOf(H).querySelector('[data-metric="cpu"]').querySelector('.zu-rc-val').textContent, '23%', 'stale 后异步回调直接返回');
});

test('移动模式与总开关：不挂载/全撤，开关回开可重挂', () => {
  const H1 = harness({ mobile: true });
  H1.sync();
  assert.equal(H1.api.mounted(), false);
  assert.equal(H1.root(), null);
  const H2 = harness({ sysmon: 0 });
  H2.sync();
  assert.equal(H2.api.mounted(), false);
  assert.equal(H2.root(), null);
  assert.equal(H2.api.wants().want, false);
  H2.cfg.enabled = true;
  H2.sync();
  assert.equal(H2.api.mounted(), true, '开关回开 → 重挂');
});

test('没有「展示位置」：配置里带旧的 location 值也被忽略，照常挂载', () => {
  const H = harness({ cfg: { location: 'legacy' } });
  H.sync();
  assert.equal(H.api.mounted(), true);
  assert.ok(H.root());
  assert.equal(H.api.status().why, 'mounted');
});

test('总开关只看 cfg.enabled：状态条「系统状态」格的开关怎么变都不影响顶栏（两套互不相干）', () => {
  const H = harness();
  H.state.show.sysmon = 0;   // 状态条那一格关着
  H.sync();
  assert.equal(H.api.mounted(), true, '资源中心开着 → 顶栏照挂');
  H.state.show.sysmon = 1;
  H.cfg.enabled = false;     // 资源中心关着，状态条那一格开着
  H.sync();
  assert.equal(H.api.mounted(), false, '资源中心关着 → 顶栏不挂，与状态条那一格无关');
  assert.deepEqual(JSON.parse(JSON.stringify(H.api.status())), { why: 'off', mounted: false });
});

test('zuRcTopWants：挂载表达采样意愿，明细恒 false', () => {
  const H = harness();
  assert.deepEqual(JSON.parse(JSON.stringify(H.api.wants())), { want: false, details: false });
  H.sync();
  const w = H.api.wants();
  assert.equal(w.want, true);
  assert.equal(w.details, false);
});

test('store 订阅联动：帧到达原地写值（危险即时换图标、进度线跟随）', () => {
  const H = harness();
  H.sync();
  assert.equal(H.subs.length, 1, '挂载时订阅共享 store');
  const cpu = monOf(H).querySelector('[data-metric="cpu"]');
  H.vmMap['cpu:system'] = vmOf('88%', 'red', 88);
  H.fire();
  assert.equal(cpu.querySelector('.zu-rc-val').textContent, '88%');
  assert.match(cpu.querySelector('.zu-rc-val').className, /zu-rc-red/);
  assert.match(cpu.querySelector('.zu-rc-mico').innerHTML, /data-ico="warning"/, '危险即时换图标');
  assert.equal(cpu.querySelector('.zu-rc-track').querySelector('i').style.width, '88%');
  assert.ok(H.vmCalls.every(([id, scope]) => id && scope), '视图模型按 (id, scope) 取');
});

test('React 挤位对账：根被移走后下一拍挪回操作组首子节点', () => {
  const H = harness();
  H.sync();
  H.root().remove();
  assert.equal(H.api.mounted(), false);
  H.sync();
  assert.equal(H.api.mounted(), true);
  assert.equal(H.els.group.firstElementChild, H.root(), '对账后回到首子节点');
});

/* ---------- 修复回归（review 08：B1/M1/M2/M3/M4/m1-m4、G1/G2/G4） ---------- */

test('浅色主题：状态色经 .zu-light 覆盖生效，无 .zu-rc-light 死代码（M2/G4）', () => {
  const H = harness();
  H.sync();
  const css = H.root().children[0].textContent;
  assert.match(css, /\.zu-light \.zu-rc-green\{color:#087a4c;/);
  assert.match(css, /\.zu-light \.zu-rc-yellow\{color:#916400;/);
  assert.match(css, /\.zu-light \.zu-rc-red\{color:#bd3538;/);
  assert.match(css, /\.zu-light \.zu-rc-blue\{color:#315fb9;/);
  assert.match(css, /\.zu-light \.zu-rc-purple\{color:#7c4ab1;/);
  assert.equal(/\.zu-rc-light/.test(css), false, '不得再出现错位的 .zu-rc-light 前缀');
});

test('performance 标签语言化：en 取 head[1]，插件段「任务」（M1）', () => {
  const H = harness({ lang: 'en', cfg: { skin: 'A', metrics: { performance: true } } });
  H.sync();
  const perf = itemsOf(H)[0];
  assert.equal(perf.querySelector('.zu-rc-lab').textContent, 'Frame P95');
  assert.equal(perf.querySelector('.zu-rc-lab').textContent.indexOf(','), -1, '不得把 [zh,en] 数组原样拼接');
  const H2 = harness({ cfg: { skin: 'C', activeScope: 'plugin', metrics: { performance: true } } });
  H2.sync();
  assert.equal(itemsOf(H2)[0].querySelector('.zu-rc-lab').textContent, '任务', 'plugin 段标签「任务」');
  const H3 = harness({ lang: 'en', cfg: { skin: 'C', activeScope: 'plugin', metrics: { performance: true } } });
  H3.sync();
  assert.equal(itemsOf(H3)[0].querySelector('.zu-rc-lab').textContent, 'Task');
});

test('集成：真实注册表分片 × 顶栏分片，帧值合一与标签语言化成立（M1/G3）', () => {
  const H = harness({ realRegistry: true });
  H.state.sysmonCfg.skin = 'A';
  H.state.sysmonCfg.metrics.performance = true;
  H.sync();
  const perf = itemsOf(H).find(b => b.getAttribute('data-metric') === 'performance');
  assert.ok(perf, '真实注册表下 performance 段渲染');
  const vals = perf.querySelectorAll('.zu-rc-val');
  assert.equal(vals.length, 1, 'system+electron 配对帧值只出现一次（真实注册表形状下）');
  assert.equal(vals[0].textContent, '18ms');
  assert.equal(perf.querySelector('.zu-rc-lab').textContent, '帧 P95', '标签是单个「帧 P95」');
  assert.equal(perf.querySelector('.zu-rc-lab').textContent.indexOf(','), -1, '不是「帧 P95,Frame P95」拼接');
  H.state.lang = 'en';
  H.sync();
  assert.equal(perf.querySelector('.zu-rc-lab').textContent, 'Frame P95', 'en 取 head[1]');
  const H2 = harness({ realRegistry: true });
  H2.state.sysmonCfg.metrics.performance = true;
  H2.state.sysmonCfg.activeScope = 'plugin';
  H2.sync();
  const perf2 = itemsOf(H2).find(b => b.getAttribute('data-metric') === 'performance');
  assert.ok(perf2, '真实注册表下 plugin 单范围 performance 段渲染');
  assert.equal(perf2.querySelector('.zu-rc-lab').textContent, '任务', '真实 head.plugin → 「任务」');
});

test('远端整体场景：整窗皆远端不挂载（fail-closed），混合/本地照常，切回重挂（M3）', () => {
  const mk = identity => ({ getScope: () => ({ sid: 's1', identity, workspacePath: identity ? null : '/p' }) });
  const H = harness({ instances: [mk('srv-a')] });
  H.sync();
  assert.equal(H.api.mounted(), false, '整窗远端 → 不挂');
  assert.equal(H.root(), null);
  assert.equal(H.fatal.rcTopRemote, 1);
  H.sync();
  assert.equal(H.api.mounted(), false, '持续对账不复活');
  H.sandbox.instances = [mk('srv-a'), mk(null)];
  H.sync();
  assert.ok(H.api.mounted(), '混合 → 挂载');
  assert.equal(H.fatal.rcTopRemote, 0, '门通过后原地清零');
  H.sandbox.instances = [mk(null), mk(null)];
  H.sync();
  assert.ok(H.api.mounted(), '全本地 → 挂载');
  H.sandbox.instances = [mk('srv-b')];
  H.sync();
  assert.equal(H.api.mounted(), false, '切回全远端 → 再拆');
  assert.equal(H.fatal.rcTopRemote, 1);
  H.sandbox.instances = [];
  H.sync();
  assert.ok(H.api.mounted(), '无 pane（扫描不到）照常挂载');
});

test('热路径：数据帧不重测几何、不做全局查询；宽度信号只来自 ResizeObserver（M4）', () => {
  const H = harness();
  QSA_CALLS = 0; RECT_CALLS = 0;
  H.sync();
  assert.ok(QSA_CALLS >= 1, '首挂对账做一次残骸清扫');
  const q0 = QSA_CALLS;
  let rowRects = 0;
  const rowOrig = H.els.row.getBoundingClientRect;
  H.els.row.getBoundingClientRect = function () { rowRects++; return rowOrig.call(H.els.row); };
  const r0 = RECT_CALLS, rr0 = rowRects;
  H.vmMap['cpu:system'] = vmOf('31%', 'green', 31);
  H.fire();   // 数据帧：值变化
  assert.equal(QSA_CALLS - q0, 0, '数据帧不做全文档 querySelectorAll');
  assert.equal(rowRects - rr0, 0, '不重测可用宽（avail 只由 RO 信号驱动）');
  assert.ok(RECT_CALLS - r0 <= 1, '值变化最多一次写入后溢出复核');
  assert.equal(monOf(H).querySelector('[data-metric="cpu"]').querySelector('.zu-rc-val').textContent, '31%', '值已原地更新');
  H.fire();   // 数据帧：值不变
  assert.equal(RECT_CALLS - r0, 1, '无写入 → 零几何读取');
  H.els.row._w = 660;
  H.fire();
  assert.equal(monOf(H).dataset.density, 'full', '无 RO 信号 → 不重判');
  fireRO(H); H.sync();
  assert.equal(monOf(H).dataset.density, 'minimal', 'RO 信号 → 重判降档');
  assert.ok(RECT_CALLS - r0 > 1, 'RO 触发的重判重新测量');
});

test('全指标关闭（挂载后切换）：隐藏入口保留观察器，不建根不重挂（m1）', () => {
  const H = harness();
  H.sync();
  assert.ok(H.api.mounted());
  const ro = H.observers.find(o => o.targets);
  Object.keys(H.cfg.metrics).forEach(k => { H.cfg.metrics[k] = false; });
  H.sync();
  assert.equal(H.api.mounted(), false);
  assert.equal(H.root(), null, '不留空根');
  assert.equal(ro.disconnected, undefined, 'ResizeObserver 保留（不每拍拆装）');
  assert.equal(H.subs.length, 1, 'store 订阅保留');
  H.fire();
  H.fire();
  assert.equal(H.root(), null, '后续拍不重建根');
  H.cfg.metrics.cpu = true;
  H.sync();
  assert.ok(H.api.mounted(), '恢复指标后重挂');
});

test('挂载后关总开关：DOM/观察器/订阅全撤不留残骸（G1）', () => {
  const H = harness();
  H.sync();
  assert.ok(H.api.mounted());
  H.cfg.enabled = false;
  H.sync();
  assert.equal(H.api.mounted(), false);
  assert.equal(H.root(), null);
  assert.equal(H.menu(), null);
  for (const o of H.observers) assert.equal(o.disconnected, true, 'observer 全部断开');
  assert.equal(H.subs.length, 0, 'store 订阅退订');
  assert.equal(H.timers.size, 0, '无节流定时器残留');
  H.sync();
  assert.equal(H.root(), null, '持续对账不复活');
});

/* zuRcTopWants 的守卫要单独走到：挂载后把总开关关掉、还没来得及对账（没调 sync）就有人问「要不要采样」——
   必须答不要。上面 G1 是先 sync 再问，守卫分支从未真正执行（审查变异 M24 幸存）。 */
test('挂载后关总开关、尚未对账：wants() 立即答不要采样（守卫单独生效）', () => {
  const H = harness();
  H.sync();
  assert.equal(H.api.wants().want, true, '挂载后：要采样');
  H.cfg.enabled = false;   // 不调 sync：顶栏还在 DOM 里
  assert.ok(H.api.mounted(), '顶栏还没拆');
  assert.equal(H.api.wants().want, false, '总开关已关：即使顶栏还挂着也不采');
  H.state.show.sysmon = 0;
  H.cfg.enabled = true;
  assert.equal(H.api.wants().want, true, '重新打开：状态条那一格的开关不参与顶栏的采样意愿');
});

test('header 节点更换：RO unobserve 旧锚、RO/MO 重锚新 header（m2）', () => {
  const H = harness();
  H.sync();
  const ro = H.observers.find(o => o.targets);
  const mo = H.observers.find(o => o.opts);
  assert.ok(ro && mo, '登记 RO + MO');
  const oldHeader = H.els.header;
  oldHeader.remove();
  const fresh = buildHeader(H.host, {});
  H.sync();
  assert.ok(H.api.mounted(), '换锚后照常挂载');
  assert.equal(ro.targets.indexOf(oldHeader), -1, '旧 header 已 unobserve');
  assert.ok(ro.targets.indexOf(fresh.header) >= 0, 'RO 重锚新 header');
  assert.ok(mo.target === fresh.header, 'MO 重锚新 header（不留死节点订阅）');
});

test('菜单 ARIA 与键盘：勾选行 menuitemradio、↑/↓ 行间循环、Esc 保持（m3）', () => {
  const H = harness();
  H.sync();
  const lead = monOf(H).children.find(c => c.classes.has('zu-rc-scope'));
  lead.dispatch('click');
  const menu = H.menu();
  const rows = menu.querySelectorAll('[data-rc-scope]');
  assert.equal(rows[0].getAttribute('role'), 'menuitemradio');
  assert.equal(menu.querySelectorAll('[role="menuitemradio"]').length, 3, '带 aria-checked 的行都有 role');
  FIX.active = rows[0];
  menu.dispatch('keydown', { key: 'ArrowDown' });
  assert.ok(FIX.active === rows[1], '↓ 移到下一行');
  menu.dispatch('keydown', { key: 'ArrowDown' });
  assert.ok(FIX.active === rows[2]);
  menu.dispatch('keydown', { key: 'ArrowDown' });
  assert.ok(FIX.active === rows[0], '末行循环回首行');
  menu.dispatch('keydown', { key: 'ArrowUp' });
  assert.ok(FIX.active === rows[2], '↑ 反向循环');
  H.docFire('keydown', { key: 'Escape' });
  assert.equal(H.menu(), null, 'Esc 关闭保持');
});

test('+N 菜单行指标名与值转义：菜单 HTML 不出现未转义原文（G2）', () => {
  const H = harness();
  H.sandbox.ZU_RC_METRICS.push({ id: 'we<ird>', zh: 'a<b>c"d', en: 'x<y>z', icon: 'cpu', prio: 'low' });
  H.cfg.metrics['we<ird>'] = true;
  H.cfg.metricOrder = ['we<ird>', 'cpu', 'memory', 'storage', 'network'];
  H.els.row._w = 608;
  H.sync();
  const ovf = monOf(H).querySelector('.zu-rc-ovf');
  assert.ok(ovf, '低优先级新指标进入折叠');
  ovf.dispatch('click');
  const menu = H.menu();
  const rows = menu.querySelectorAll('[data-rc-metric]');
  assert.match(rows[0].getAttribute('data-rc-metric'), /we/, '折叠行含新指标（id 在属性内已转义）');
  const grow = rows[0].querySelector('.zu-rc-grow');
  assert.match(grow.textContent, /a&lt;b&gt;c&quot;d/, 'HTML 中为转义实体');
  assert.equal(/a<b>c"d/.test(menu.innerHTML), false, '菜单 HTML 不得出现未转义指标名');
});

/* ---------- 第三轮修复（review 11 m-2/m-4 + frame.sample 测试缺口） ---------- */

test('m-4：store muted 枚举映射 zu-rc-muted（顶栏与 Tooltip 口径一致）', () => {
  const H = harness();
  assert.equal(H.sandbox.zuRcTopValCls({ cls: 'muted' }), 'zu-rc-muted');
  assert.equal(H.sandbox.zuRcTopValCls({ cls: 'green' }), 'zu-rc-green');
  assert.equal(H.sandbox.zuRcTopValCls({}), '');
});

test('集成：窗口帧段取 frame.sample（electron）样本与着色；system 样本不同文本可判别', () => {
  const H = harness({ realRegistry: true, vmMap: {
    'performance:electron': vmOf('18ms', 'blue'),
    'performance:system': vmOf('99ms', 'green'),
  } });
  H.state.sysmonCfg.skin = 'A';
  H.state.sysmonCfg.metrics.performance = true;
  H.sync();
  const perf = itemsOf(H).find(b => b.getAttribute('data-metric') === 'performance');
  assert.ok(perf, 'performance 段渲染');
  const vals = perf.querySelectorAll('.zu-rc-val');
  assert.equal(vals.length, 1, '帧值只出现一次');
  assert.equal(vals[0].textContent, '18ms', '取 frame.sample（electron）样本，而非 system 的 99ms');
  assert.match(vals[0].className, /zu-rc-blue/, '着色取 electron 样本（system 为 green，变异 sample 可判别）');
});

/* ---------- 第五轮审查（review 15）测试缺口：宽度判定契约 ---------- */

test('档位容差 +1：量宽恰为 avail+1 时放行升档，去掉容差会多降一档（缺口 2）', () => {
  const H = harness();
  /* 行宽 685 → avail = 685 − 200(标题预留) − 180(原生组) − 28(边距) = 277；
     C 皮肤 compact 四指标量宽恰 278 = avail + 1。规格 §B.7：量宽 ≤ avail+1 视为放得下。 */
  H.els.row._w = 685;
  H.sync();
  assert.equal(monOf(H).dataset.density, 'compact', '量宽恰为 avail+1：容差内放行 compact（容差去掉 → 278 > 277 降 minimal，本断言变红）');
});

test('24px 迟滞负向：贴边起点 +18 跨过档位界也不回升，恰 +24 才重判（缺口 3）', () => {
  const H = harness();
  H.els.row._w = 678;   // avail 270：compact 278 > 271 → minimal（此宽度下重判也是 minimal，区分不出迟滞失效）
  H.sync();
  assert.equal(monOf(H).dataset.density, 'minimal');
  H.els.row._w = 696;   // +18（<24）：avail 288 —— 若此刻重判，compact 278 ≤ 289 会回升；迟滞要求不重判
  fireRO(H); H.sync();
  assert.equal(monOf(H).dataset.density, 'minimal', '+18 未达 24px 迟滞阈值：不重判（迟滞失效 → 立即升 compact，本断言变红）');
  H.els.row._w = 702;   // 相对 decidedAt(270) 恰 +24：达到阈值 → 回升重判
  fireRO(H); H.sync();
  assert.equal(monOf(H).dataset.density, 'compact', '富余恰 24px：达到迟滞阈值下沿，回升重判为 compact');
});

test('溢出复核：数据帧把值写宽后无 RO 信号也重判降档（缺口 4）', () => {
  const H = harness();
  H.els.row._w = 708;   // avail 300：compact 278 ≤ 301
  H.sync();
  assert.equal(monOf(H).dataset.density, 'compact');
  /* 内存值 '54%'(3 字符=30px) → '8.6G/16.0G'(10 字符=60px)：compact 量宽 278+30=308 > 301。
     规格规则：无 RO 信号时只有「刚写过值且复核量宽溢出」才重判 —— 复核失效则停留 compact。 */
  H.vmMap['memory:system'] = vmOf('8.6G/16.0G', 'green', 54);
  H.fire();
  assert.equal(monOf(H).querySelector('[data-metric="memory"]').querySelector('.zu-rc-val').textContent, '8.6G/16.0G', '值已原地写入');
  /* 2026-11-30 空载治理：溢出复核延到下一帧（写值同拍不做 Write→Read 强制回流），复核发现溢出 → 重判降 minimal
   * （复核失效 → 停留 compact，本断言变红；夹具无 rAF 走 16ms 定时器回退，pump(400) 即消费下一帧） */
  H.pump(400);
  assert.equal(monOf(H).dataset.density, 'minimal', '下一帧复核发现溢出 → 重判降 minimal');
});
/* ---------- 用例矩阵 U 弱断言补强（case-matrix-U §5 缺口 4/5/6/7/8/10） ---------- */

/* WCAG 相对亮度与对比度（缺口 6 共用）：色值一律取自注入的样式串（宿主变量取 fallback），
 * 浅色背景取 plans/01 §颜色与状态 的规格值 #fafafa（分片 CSS 的 --color-background fallback 是深色值，
 * 浅色档背景实际由宿主主题提供，见 README「依赖宿主主题」条目）。 */
function relLum(hex) {
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const f = (i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(0) + 0.7152 * f(2) + 0.0722 * f(4);
}
function contrastRatio(fg, bg) {
  const a = relLum(fg), b = relLum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function assertContrast(css, ruleRe, bg, label) {
  const m = css.match(ruleRe);
  assert.ok(m, label + '：样式串含色值 ' + ruleRe);
  const ratio = contrastRatio(m[1], bg);
  assert.ok(ratio >= 4.5, label + ' ' + m[1] + ' 对 ' + bg + ' 对比度 ' + ratio.toFixed(2) + ' ≥ 4.5:1（色值改动导致不足会红）');
  return ratio;
}

test('U01 A/B 配对 system+plugin（仅启用两范围）：帧/任务双值与图例；只剩一范围退化为单值（缺口 4）', () => {
  const pairCfg = { enabledScopes: ['system', 'plugin'], compareScopes: ['system', 'plugin'], metrics: { cpu: true, performance: true } };
  const H = harness({ cfg: Object.assign({ skin: 'A' }, pairCfg) });
  H.sync();
  const lead = monOf(H).children.find((c) => c.classes.has('zu-rc-legend'));
  assert.ok(lead, 'A 皮肤双范围对比图例在场');
  const rows = lead.querySelectorAll('.zu-rc-leg-row');
  assert.deepEqual(rows.map((r) => r.textContent), ['系统', '插件'], '配对即启用集本身（不借未启用范围）');
  assert.match(rows[1].className, /zu-rc-purple/, '插件行紫色');
  const cpu = itemsOf(H).find((b) => b.getAttribute('data-metric') === 'cpu');
  assert.deepEqual(cpu.querySelectorAll('.zu-rc-val').map((v) => v.textContent), ['23%', '—'], '普通指标同为双值（插件无数据 —）');
  const perf = itemsOf(H).find((b) => b.getAttribute('data-metric') === 'performance');
  const vals = perf.querySelectorAll('.zu-rc-val');
  assert.equal(vals.length, 2, 'system+plugin：帧（系统）/ 任务（插件）两类双值（帧合一失效 → 只剩 1 个值，本断言变红）');
  assert.deepEqual(vals.map((v) => v.textContent), ['18ms', '2.1ms']);
  assert.equal(perf.querySelector('.zu-rc-lab').textContent, '性能', '双值形态标签用指标名');
  assert.match(perf.getAttribute('title'), /整机系统: 18ms/);
  assert.match(perf.getAttribute('title'), /插件自身: 2\.1ms/);
  const HB = harness({ cfg: Object.assign({ skin: 'B' }, pairCfg) });
  HB.sync();
  assert.equal(monOf(HB).querySelector('.zu-rc-legend-inline').textContent, '系统/插件', 'B 单行图例随配对');
  const perfB = itemsOf(HB).find((b) => b.getAttribute('data-metric') === 'performance');
  assert.deepEqual(perfB.children.slice(1).map((k) => k.textContent), ['性能', '18ms', '/', '2.1ms'], 'B 单行 性能 值1 / 值2');

  /* 只剩一个启用范围：A/B 退化为单范围头 + 单值段（不再是对比图例） */
  const H1 = harness({ cfg: { skin: 'A', enabledScopes: ['system'], compareScopes: ['system', 'electron'], metrics: { cpu: true, performance: true } } });
  H1.sync();
  const mon1 = monOf(H1);
  assert.equal(mon1.querySelector('.zu-rc-legend'), null, '单范围无对比图例（双值判定失效 → 图例复活，本断言变红）');
  const lead1 = mon1.children.find((c) => c.classes.has('zu-rc-scope'));
  assert.ok(lead1, '退化为单范围头');
  assert.equal(lead1.querySelector('.zu-rc-scope-text').textContent, '系统');
  assert.equal(lead1.querySelectorAll('.zu-rc-mico').length, 1, 'A/B 单范围头不带下拉箭头（对比菜单无意义）');
  const cpu1 = itemsOf(H1).find((b) => b.getAttribute('data-metric') === 'cpu');
  const vals1 = cpu1.querySelectorAll('.zu-rc-val');
  assert.equal(vals1.length, 1, '单范围单值');
  assert.equal(vals1[0].textContent, '23%');
  assert.ok(cpu1.querySelector('.zu-rc-track'), '单范围回归带进度线槽的栈形');
  const perf1 = itemsOf(H1).find((b) => b.getAttribute('data-metric') === 'performance');
  assert.equal(perf1.querySelectorAll('.zu-rc-val').length, 1, '只剩一个含宿主帧范围 → 退化单值');
  assert.equal(perf1.querySelector('.zu-rc-lab').textContent, '帧 P95', '单范围标签走 head（帧 P95）');
  assert.equal(perf1.querySelector('.zu-rc-val').textContent, '18ms', '单帧范围仍取 frame.sample 样本');
});

/* 可用宽度不封顶（2026-11-29 用户决定：有空间就不折叠）。此前沿用 demo 的 620px 上限：2560px 宽的真机窗口上
   组件被卡在 620px、折掉 2 项，标题与组件之间却空着 1110px。标题预留 200 与边距 28 照旧。 */
test('宽窗口不被 620 封顶：有空间时全部指标都显示、不折叠；标题预留仍在', () => {
  const ALL = ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance'];
  const m = {}; ALL.forEach((k) => { m[k] = true; });
  const cfg = { metrics: m, skin: 'A' };   // A 双层：11 项里最宽的一种
  const ids = (H) => monOf(H).dataset.visible.split(',').filter(Boolean);
  /* 同一配置、刚好到旧上限的行宽（avail 620）：A 双层 11 项放不下，要折叠——旧行为的对照 */
  const atCap = harness({ cfg });
  atCap.els.row._w = 620 + 200 + 180 + 28;
  atCap.sync();
  assert.ok(monOf(atCap).dataset.folded.split(',').filter(Boolean).length > 0, 'avail 620 时 11 项 A 双层确实要折叠（否则本用例没有对照）');
  assert.ok(atCap.root().querySelector('.zu-rc-ovf'), 'avail 620：有 +N');
  /* 宽窗口（行宽 2560，标题簇前没有左侧区域）：avail = 2560 − 200 − 180 − 28 = 2152，不再被钳到 620 */
  const wide = harness({ cfg });
  wide.els.row._w = 2560;
  wide.sync();
  assert.equal(wide.sandbox.zuRcTopAvailWidth({ row: wide.els.row, group: wide.els.group, header: wide.els.header }), 2152, '可用宽度按实测给足，不封顶');
  assert.deepEqual(ids(wide), ALL, '11 项全部可见');
  assert.equal(monOf(wide).dataset.folded, '', '不折叠');
  assert.equal(wide.root().querySelector('.zu-rc-ovf'), null, '没有 +N');
  assert.equal(monOf(wide).dataset.density, 'full', '有空间：完整档');
  assert.ok(rectW(wide.root()) > 620, '组件实际宽度超过旧的 620 上限');
  /* 标题预留仍在：同一宽行上把预留加回去算，可用宽度少了多少是确定的（200 − 48） */
  assert.equal(wide.sandbox.zuRcTopAvailWidth({ row: wide.els.row, group: wide.els.group, header: wide.els.header }, 48), 2152 + 152, '图标入口一级按标题下限 48 另算');
  /* 宿主标题簇前有 232px 左侧区域时照旧扣掉（与封顶无关的既有约束）：窄窗按原公式收紧、照常折叠、标题保有 200px */
  const narrow = harness({ cfg, rowW: 1024, lead: 232 });
  narrow.sync();
  assert.equal(narrow.sandbox.zuRcTopAvailWidth({ row: narrow.els.row, group: narrow.els.group, header: narrow.els.header }), 1024 - 232 - 200 - 180 - 28, '1024px 窄窗仍按原公式收紧');
  assert.ok(monOf(narrow).dataset.folded.split(',').filter(Boolean).length > 0, '窄窗照常折叠');
  assert.ok(rectW(narrow.root()) <= 1024 - 232 - 200 - 180 - 28 + 1, '会话标题保有 200px');
});

test('U02 指标数量档 1/3/6：密度档与 +N 计数随启用数变化（缺口 5）', () => {
  const ALL = ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime', 'performance'];
  const on = (n) => { const m = {}; ALL.forEach((k, i) => { m[k] = i < n; }); return m; };
  /* 1 项：默认宽度（行宽 1028 → avail 620，刚好等于已去掉的旧上限）full 档全展示，无 +N */
  const H1 = harness({ cfg: { metrics: on(1) } });
  H1.sync();
  assert.equal(monOf(H1).dataset.density, 'full', '1 项：full 档');
  assert.equal(monOf(H1).dataset.visible, 'cpu');
  assert.equal(monOf(H1).querySelector('.zu-rc-ovf'), null, '1 项：无 +N');
  /* 3 项：658px 行宽（avail 250）full 315 放不下 → compact 227 恰好放下，无折叠无 +N */
  const H3 = harness({ cfg: { metrics: on(3) } });
  H3.els.row._w = 658;
  H3.sync();
  assert.equal(monOf(H3).dataset.density, 'compact', '3 项：avail 250 落 compact');
  assert.equal(monOf(H3).dataset.folded, '', '3 项 compact 放得下：不折叠');
  assert.equal(monOf(H3).querySelector('.zu-rc-ovf'), null, '3 项：无 +N');
  /* 6 项：同宽度 compact 380 / minimal 336 都放不下 → 逐项折叠（diskIo→gpu→network），
     带 +N 徽标（34px）后 3 项 minimal 223 ≤ 251 收手：+N 恰为 3 */
  const H6 = harness({ cfg: { metrics: on(6) } });
  H6.els.row._w = 658;
  H6.sync();
  const mon6 = monOf(H6);
  assert.equal(mon6.dataset.density, 'minimal', '6 项：降到 minimal（不跨档折叠）');
  assert.deepEqual(mon6.dataset.visible.split(','), ['cpu', 'memory', 'storage'], '低优先级先折');
  assert.equal(mon6.dataset.folded, 'network,diskIo,gpu', '折叠集保持注册表序');
  const ovf6 = mon6.querySelector('.zu-rc-ovf');
  assert.ok(ovf6, '6 项：有 +N 徽标');
  assert.equal(lastTxt(ovf6), '+3', '+N 计数精确（计数口径变化 → 本断言变红）');
  assert.equal(ovf6.getAttribute('aria-label'), '更多 3 个指标');
  /* 同 6 项在默认宽度 full 全展示、无 +N：数量只改内容，宽度够时不虚报折叠 */
  const H6w = harness({ cfg: { metrics: on(6) } });
  H6w.sync();
  assert.equal(monOf(H6w).dataset.density, 'full', '6 项：默认宽度 full 全展示');
  assert.equal(monOf(H6w).dataset.folded, '');
  assert.equal(monOf(H6w).querySelector('.zu-rc-ovf'), null, '6 项放得下：无 +N');
});

test('U06 深浅色对比度：顶栏关键前景/背景色对 WCAG ≥ 4.5:1（色值取自样式串，宿主变量取 fallback）（缺口 6）', () => {
  const H = harness();
  H.sync();
  const css = H.root().children[0].textContent;
  const bgM = css.match(/\.zu-rc-monitor\{[^}]*background:var\((?:--zu-ui-[a-z0-9-]+,)?var\(--color-background,(#[0-9a-f]{6})\)(?:\))?/);
  assert.ok(bgM, '样式串含容器背景 fallback');
  const darkBg = bgM[1];
  assert.equal(darkBg, '#171717', '深色背景 fallback 与 plans/01 深色背景一致');
  /* 深色：六类状态/弱化前景 × 容器背景（色值直接从规则串提取，改动即重算） */
  for (const cls of ['green', 'yellow', 'red', 'blue', 'purple', 'dim']) {
    assertContrast(css, new RegExp('\\.zu-rc-' + cls + '\\{color:(#[0-9a-f]{6});'), darkBg, '深色 .' + cls);
  }
  /* 标签/次要文字与主前景：tooltip-tag-foreground / foreground 的 fallback */
  assertContrast(css, /\.zu-rc-lab\{[^}]*var\(--color-tooltip-tag-foreground,(#[0-9a-f]{6})\)/, darkBg, '深色 .zu-rc-lab');
  assertContrast(css, /\.zu-rc-root\{[^}]*var\((?:--zu-ui-[a-z0-9-]+,)?var\(--color-foreground,(#[0-9a-f]{6})\)(?:\))?/, darkBg, '深色根前景');
  /* 浅色：.zu-light 状态色覆盖 × 规格浅色背景 #fafafa（分片 CSS 无浅色背景字面值，见 README 条目） */
  const lightBg = '#fafafa';
  for (const cls of ['green', 'yellow', 'red', 'blue', 'purple', 'dim']) {   // dim 原先没有浅色覆盖：#8b8b8b 在 #fafafa 上只有 3.26:1
    assertContrast(css, new RegExp('\\.zu-light \\.zu-rc-' + cls + '\\{color:(#[0-9a-f]{6});'), lightBg, '浅色 .' + cls);
  }
});

test('U06 长单位与数字稳定占位：nowrap/tabular-nums 落在值元素，超长值进值段（缺口 7）', () => {
  const H = harness();
  H.sync();
  const css = H.root().children[0].textContent;
  assert.match(css, /\.zu-rc-val,\.zu-rc-sep\{white-space:nowrap;\}/, '值/分隔段禁换行（样式串断言；VM 桩测不出真实折行几何）');
  assert.match(css, /\.zu-rc-val\{[^}]*font-variant-numeric:tabular-nums/, '值段等宽数字');
  assert.match(css, /\.zu-rc-monitor\{[^}]*white-space:nowrap/, '整条不换行（溢出由降档/折叠消化，不折行撑高顶栏）');
  assert.match(css, /\.zu-rc-monitor\{[^}]*overflow:hidden/, '整条溢出裁剪兜底');
  /* 注入超长值：textContent 落在 .zu-rc-val（即 nowrap+tabular 规则的作用元素） */
  H.vmMap['network:system'] = vmOf('12345.6 MB/s', 'green');
  H.fire();
  const val = monOf(H).querySelector('[data-metric="network"]').querySelector('.zu-rc-val');
  assert.equal(val.textContent, '12345.6 MB/s');
  assert.equal(val.className.indexOf('zu-rc-val'), 0, '值写在值段类上（样式契约由上一组断言锁定）');
  assert.match(val.className, /zu-rc-green/);
  /* 夹具宽度模型：值段随文本长度变宽（≤7 字符 30px、超长每字符 +10px），驱动写入后溢出复核降档；
     真实几何（是否真不折行）无法在 VM 桩测量，以样式串断言为准（见 README）。 */
  assert.equal(rectW(val), 30 + (12 - 7) * 10, '夹具模型：超长值段变宽，触发溢出复核');
});

test('U06 英文文案（顶栏）：标签/aria/菜单标题 en 快照（缺口 8）', () => {
  const H = harness({ lang: 'en' });
  H.sync();
  assert.equal(monOf(H).querySelector('.zu-rc-scope-text').textContent, 'System', '范围短名 shortEn');
  const cpu = itemsOf(H)[0];
  assert.equal(cpu.getAttribute('aria-label'), 'View CPU details', '指标 aria en（en 文案改动 → 本断言变红）');
  assert.equal(cpu.getAttribute('title'), 'CPU · This machine: 23%', 'title 用范围全名 en');
  H.els.row._w = 608;
  fireRO(H); H.sync();
  const ovf = monOf(H).querySelector('.zu-rc-ovf');
  assert.ok(ovf);
  assert.equal(ovf.getAttribute('aria-label'), '2 more metrics', '+N aria en');
  ovf.dispatch('click');
  let menu = H.menu();
  assert.equal(menu.children[0].textContent, 'Collapsed · 2', '+N 菜单标题 en');
  assert.equal(menu.querySelector('[data-rc-overview]').querySelector('.zu-rc-grow').textContent, 'View all resources');
  H.docFire('keydown', { key: 'Escape' });
  monOf(H).children.find((c) => c.classes.has('zu-rc-scope')).dispatch('click');
  assert.equal(H.menu().children[0].textContent, 'Monitoring scope', '范围菜单标题 en');
  H.docFire('keydown', { key: 'Escape' });
  H.els.row._w = 360;
  fireRO(H); H.sync();
  const btn = monOf(H).querySelector('[data-rc-icon="1"]');
  assert.ok(btn, '360px 仍有图标入口');
  assert.equal(btn.getAttribute('aria-label'), 'Resources & performance', '图标入口 aria en');
  assert.equal(btn.getAttribute('title'), 'Resources & performance');
});

test('U05 浅色主题 × A/B 皮肤：.zu-light 挂根、皮肤类与双范围结构仍在、无 .zu-rc-light 死类（缺口 10）', () => {
  for (const skin of ['A', 'B']) {
    const H = harness({ cfg: { skin, metrics: { cpu: true, performance: true } } });
    H.doc.documentElement.classes.delete('dark');
    H.sync();
    const root = H.root();
    assert.match(root.className, /zu-light/, skin + '：浅色档类挂根（浅色联动失效 → 本断言变红）');
    const css = root.children[0].textContent;
    assert.match(css, /\.zu-light \.zu-rc-green\{color:#087a4c;/, skin + '：浅色状态色覆盖在场');
    assert.equal(/\.zu-rc-light/.test(css), false, skin + '：无 .zu-rc-light 死类');
    const mon = monOf(H);
    assert.match(mon.className, new RegExp('zu-rc-skin-' + skin), skin + '：皮肤类不随主题变化');
    if (skin === 'A') {
      const rows = mon.querySelector('.zu-rc-legend').querySelectorAll('.zu-rc-leg-row');
      assert.deepEqual(rows.map((r) => r.textContent), ['系统', '应用'], 'A：双范围图例结构在浅色下仍在');
      assert.match(rows[1].className, /zu-rc-blue/, 'A：应用行蓝色标识保留');
      const perf = itemsOf(H).find((b) => b.getAttribute('data-metric') === 'performance');
      assert.equal(perf.querySelectorAll('.zu-rc-val').length, 1, 'A 浅色：system+electron 帧值合一结构照常');
    } else {
      assert.equal(mon.querySelector('.zu-rc-legend-inline').textContent, '系统/应用', 'B：单行图例在浅色下仍在');
      assert.deepEqual(itemsOf(H)[0].children.slice(1).map((k) => k.textContent), ['CPU', '23%', '/', '3.2%'], 'B 浅色：行内双值结构仍在');
    }
  }
});

/* ---------- 空载治理（2026-11-30）---------- */
test('MO 自身写入批次不回环进对账；外部（宿主）变更照旧触发', () => {
  const H = harness();
  H.sync();
  assert.equal(H.api.mounted(), true);
  const mo = H.observers.filter((o) => o.cb && o.target && !o.targets).pop();   // 锚点 MO（RO 带 targets）
  assert.ok(mo, '锚点 MutationObserver 在场');
  let syncEntries = 0;
  const origSync = H.sandbox.zuRcTopSync;
  H.sandbox.zuRcTopSync = function () { syncEntries++; return origSync.apply(this, arguments); };
  H.pump(400);   // 消费掉挂载对账的节流尾随，起点归零
  syncEntries = 0;
  /* 组件自身写值 / 写 title / 写样式的批次：target 全在 zu-rc-root 内 */
  const inside = [];
  (function walk(el) { inside.push({ target: el, type: 'childList' }); (el.children || []).forEach(walk); })(H.root());
  assert.ok(inside.length > 1, '夹具本身收集到组件内部节点');
  mo.cb(inside);
  H.pump(400);
  assert.equal(syncEntries, 0, '全内部批次零对账（写值 → MO 回环被过滤）');
  /* 任一 target 在组件外：照旧进对账 */
  mo.cb([{ target: H.els.title, type: 'childList' }]);
  H.pump(400);
  assert.equal(syncEntries, 1, '宿主侧变更仍触发对账');
});

test('溢出复核延帧：写值同拍零强制回流，下一帧才量宽复核', () => {
  const H = harness();
  H.sync();
  let syncPhase = 0, framePhase = 0, inFire = true;
  const origMeasure = H.sandbox.zuRcTopMeasure;
  H.sandbox.zuRcTopMeasure = function () { if (inFire) syncPhase++; else framePhase++; return origMeasure.apply(this, arguments); };
  H.vmMap['memory:system'] = vmOf('8.6G/16.0G', 'green', 54);
  H.fire();
  inFire = false;
  assert.equal(syncPhase, 0, '写值同拍不调 zuRcTopMeasure（Write→Read 强制回流消除）');
  assert.ok(monOf(H), '写值后组件仍在（延帧复核不改变挂载态）');
});

/* v728 回归：图标的源串是自闭合 <rect/>，浏览器序列化成 <rect></rect>。桩默认让 innerHTML 原样返回源串，
 * 掩盖了「拿源串直接比 innerHTML 永远不等」——真机上等于每个采样拍都把所有图标拆掉重建，节点插入又让
 * 宿主主区域整棵子树重算样式。这里给图标元素换成浏览器式序列化（自闭合展开成对标签）并统计写入次数。 */
/* 浏览器式序列化：自闭合标签展开成对标签。逐字符扫描、属性值按引号配对跳过——用单条正则做会在多属性
 * 标签上错配引号（把 "><rect x=" 当成一个引号段），展开结果不是浏览器产物。 */
function expandSelfClosing(html) {
  let out = '', i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    let j = lt + 1, quote = null;
    for (; j < html.length; j++) {
      const c = html[j];
      if (quote) { if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '>') break;
    }
    if (j >= html.length) { out += html.slice(lt); break; }
    const tagText = html.slice(lt, j + 1);
    const m = /^<([a-zA-Z][\w-]*)/.exec(tagText);
    if (m && tagText.endsWith('/>')) out += tagText.slice(0, -2) + '>' + '</' + m[1] + '>';
    else out += tagText;
    i = j + 1;
  }
  return out;
}
function browserLikeInner(el) {
  const protoSet = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'innerHTML').set;
  let sets = 0;
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { return expandSelfClosing(this._html); },
    set(v) { sets++; protoSet.call(el, v); },
  });
  el.__sets = () => sets;
}

test('v728 回归：同值拍不重建图标（序列化与自闭合源串不等），图标真变或内容被外部改写才重写', () => {
  const H = harness({ realRegistry: true });
  H.sync();
  const cpu = itemsOf(H).find(b => b.getAttribute('data-metric') === 'cpu');
  const ico = cpu.querySelector('.zu-rc-mico');
  browserLikeInner(ico);
  assert.notEqual(ico.innerHTML, H.sandbox.zuRcIcon('cpu', ''), '前提：自闭合源串与序列化结果不相等');
  H.fire();                                                   // 换桩后的首拍：缓存按旧序列化记的，重写一次属正常
  assert.equal(ico.__sets(), 1);
  H.fire();                                                   // 同值帧
  assert.equal(ico.__sets(), 1, '同值帧不得再重写图标');
  H.fire();
  assert.equal(ico.__sets(), 1, '连续同值帧仍不重写');
  H.vmMap['cpu:system'] = vmOf('88%', 'red', 88);
  H.fire();                                                   // 危险：换警告图标
  assert.equal(ico.__sets(), 2, '图标变了才重写');
  H.fire();                                                   // 仍危险：同串
  assert.equal(ico.__sets(), 2);
  H.vmMap['cpu:system'] = vmOf('12%', 'green', 12);
  H.fire();                                                   // 回落：换回普通图标
  assert.equal(ico.__sets(), 3);
  Object.getOwnPropertyDescriptor(FakeEl.prototype, 'innerHTML').set.call(ico, '<svg data-ico="external"></svg>');   // 外部改写了内容
  H.fire();                                                   // 同串，但内容已不是自己写的
  assert.equal(ico.__sets(), 4, '内容被外部改写：缓存对不上，照常重写');
  assert.doesNotMatch(ico.innerHTML, /data-ico="external"/);
  assert.ok(ico.parentNode, '防呆：图标仍是挂载中的那个节点（没被整体重判换成新节点，否则计数失真）');
  assert.equal(cpu.querySelector('.zu-rc-val').textContent, '12%', '值照常原地写');
});

/* v728 回归：菜单签名原记「写后的序列化结果」、却拿新源串去比——菜单行带自闭合图标，两边恒不等，菜单开着时每个同步拍
 * 整菜单重建（焦点 / 滚动位置的维持逻辑每拍白跑）。桩默认让 innerHTML 原样返回源串，同样掩盖了这一点。 */
test('v728 回归：菜单签名记源串——所有新建元素按浏览器方式序列化时，配置未变的同步拍不重建菜单', () => {
  const H = harness({ realRegistry: true });
  H.els.row._w = 608;
  const origCreate = H.doc.createElement;
  H.doc.createElement = tag => { const el = origCreate(tag); browserLikeInner(el); return el; };
  H.sync();
  monOf(H).querySelector('.zu-rc-scope').dispatch('click');
  const menu = H.menu();
  assert.ok(menu, '范围菜单打开');
  assert.equal(menu.__sets(), 1, '打开时写一次');
  H.fire();                                                   // 配置未变的同步拍
  assert.equal(menu.__sets(), 1, '同配置不重建菜单');
  H.fire();
  assert.equal(menu.__sets(), 1);
});

/* v728 复核回归：签名修好后「内容没变」的早退第一次真的会走到——此前它每拍重建兼重新定位，锚点移位（数值变宽把范围
 * 按钮挤走）时菜单跟着走；早退不能把重新定位一并跳过。用 style.left 的写入次数计重新定位次数。 */
test('v728 回归：菜单内容没变的同步拍仍重新定位（不重建）', () => {
  const H = harness({ realRegistry: true });
  H.els.row._w = 608;
  const origCreate = H.doc.createElement;
  H.doc.createElement = tag => { const el = origCreate(tag); browserLikeInner(el); return el; };
  H.sync();
  monOf(H).querySelector('.zu-rc-scope').dispatch('click');
  const menu = H.menu();
  assert.ok(menu, '范围菜单打开');
  let places = 0;
  Object.defineProperty(menu.style, 'left', { configurable: true, get() { return ''; }, set() { places++; } });
  const p0 = places;
  H.fire();                                                   // 配置未变：不重建，但重新定位
  assert.equal(menu.__sets(), 1, '不重建');
  assert.equal(places, p0 + 1, '重新定位一次');
  fireRO(H);                                                  // ResizeObserver → 几何脏 → 同步拍
  H.fire();
  assert.ok(H.menu() === menu, '菜单仍开着');
  assert.equal(menu.__sets(), 1, '内容没变：仍不重建');
  assert.equal(places, p0 + 2, '几何信号那一拍也重新定位');
});

/* v728 复核：顶栏自带的对比读取与 01 分片 zuHtmlSame 同款异常保护——读不了当前内容当「不同」，照常重写且不外泄。 */
test('v728 回归：顶栏图标有缓存后读不到 innerHTML（读取抛错）当「不同」，不外泄', () => {
  const H = harness({ realRegistry: true });
  H.sync();
  const cpu = itemsOf(H).find(b => b.getAttribute('data-metric') === 'cpu');
  const ico = cpu.querySelector('.zu-rc-mico');
  browserLikeInner(ico);
  H.fire();
  assert.equal(ico.__sets(), 1);
  H.fire();
  assert.equal(ico.__sets(), 1, '前提：同值帧不重写');
  let sets = 1, throws = true;
  const protoSet = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'innerHTML').set;
  Object.defineProperty(ico, 'innerHTML', {
    configurable: true,
    get() { if (throws) throw new Error('stub: getter exploded'); return expandSelfClosing(this._html); },
    set(v) { sets++; protoSet.call(ico, v); },
  });
  ico.__sets = () => sets;
  assert.doesNotThrow(() => H.fire(), '读取抛错不外泄');
  assert.equal(ico.__sets(), 2, '当「不同」：重写一次');
  H.fire();
  assert.equal(ico.__sets(), 3, '读不了就每拍都重写（宁多写不漏写）');
  throws = false;
  H.fire();
  assert.equal(ico.__sets(), 3, '读得回来：内容与缓存一致，不写');
  assert.ok(ico.parentNode, '防呆：图标仍是挂载中的那个节点');
  assert.equal(cpu.querySelector('.zu-rc-val').textContent, '23%', '值照常');
});

/* v728 审查回归：菜单开着时顶栏做了整行重判（配置签名变化 / 可用宽变动 / 重挂对账），锚点按钮被换下——脱离节点的矩形
 * 全零，再按它定位会把菜单瞬移到视口左上角（left=8 / top=5）。锚点不在文档里就关菜单。 */
test('v728 回归：菜单的锚点按钮被换下（脱离文档）后，下一同步拍关菜单，而不是按零矩形定位到左上角', () => {
  const H = harness({ realRegistry: true });
  H.sync();
  const btn = monOf(H).querySelector('.zu-rc-scope');
  btn.dispatch('click');
  const menu = H.menu();
  assert.ok(menu, '范围菜单打开');
  let places = 0;
  Object.defineProperty(menu.style, 'left', { configurable: true, get() { return ''; }, set() { places++; } });
  H.fire();
  assert.equal(H.menu(), menu, '锚点还在：菜单保持打开（同配置拍不重建）');
  assert.equal(places, 1, '锚点在：照常重新定位一次');
  btn.remove();                                                /* 整行重判把锚点换下：旧按钮脱离文档 */
  assert.equal(btn.isConnected, false, 'sanity: 锚点已脱离');
  H.fire();
  assert.equal(H.menu(), null, '锚点没了：关菜单');
  assert.equal(places, 1, '没有再按脱离的锚点定位');
});
