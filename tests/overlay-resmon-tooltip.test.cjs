'use strict';
/* 资源中心七 Tab Tooltip：壳与定位、Tab 显隐、
 * 七 Tab 区块、状态呈现（— / 不适用 / 过期 / partial / 估算 / 重试）、签名幂等与滚动/焦点保留、
 * pin 与 Esc/外点关闭、趋势缺口、事件筛选与展开、dispose 无残留、动态文本转义、
 * 主题页签（v852：数据面 05-resmon-theme 的采样随页签开停，渲染按视图模型分态）。
 * 联动用例加载真实 registry + store 分片（冻结接口 §B.3/§B.4）；其余并行分片按接口签名写桩。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, readOverlayPart, sliceOverlay, unwrapTokens } = require('./helpers/overlay-extract.cjs');

const K = 1024, M = K * K, G = M * K;

/* ---------- 迷你 DOM：类名/属性/后代选择器/监听器/innerHTML 解析，仅覆盖本分片的用法 ---------- */
function compoundMatch(el, part) {
  const m = part.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/);
  if (!m) return false;
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  const tokens = (m[2] || '').match(/(\.[\w-]+|\[[^\]]+\])/g) || [];
  for (const tk of tokens) {
    if (tk[0] === '.') { if (!el._cls.has(tk.slice(1))) return false; }
    else {
      const inner = tk.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq < 0) { if (!(inner in el.attrs)) return false; }
      else {
        const k = inner.slice(0, eq), v = inner.slice(eq + 1).replace(/^"|"$/g, '');
        if (el.attrs[k] !== v) return false;
      }
    }
  }
  return true;
}
function matchSel(el, sel) {
  if (el._text !== undefined) return false;
  const parts = sel.trim().split(/\s+/);
  if (!compoundMatch(el, parts[parts.length - 1])) return false;
  let idx = parts.length - 2, node = el.parent;
  while (idx >= 0 && node) { if (compoundMatch(node, parts[idx])) idx--; node = node.parent; }
  return idx < 0;
}
/* 逗号并列选择器（本分片的事件委托用 closest("[data-a],[data-b],…"，与真实 DOM 一致） */
function matchAny(el, sel) {
  return String(sel).split(',').some((s) => { s = s.trim(); return s && matchSel(el, s); });
}
const VOID_TAGS = new Set(['br', 'img', 'input', 'line', 'rect', 'circle', 'polyline', 'path', 'hr']);
class El {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    /* 回链字段不可枚举：失败的 assert.equal(actual, expected, msg) 会对两侧做全深度 util.inspect 再跑 Myers 差分——
     * 带自定义消息也照样算，并且无视 [util.inspect.custom]。带 parent / ownerDocument 回链的节点会被沿链反复展开、
     * 输出指数膨胀，差分以 GB/秒吃内存（2026-11-28 实测 120 万行，把 48 GB 的机器吃到 panic）。
     * 不可枚举后 inspect 只看得到标量字段，一眼到底。 */
    for (const key of ['children', 'parent', 'ownerDocument']) {
      Object.defineProperty(this, key, { value: key === 'children' ? [] : null, writable: true, configurable: true });
    }
    this.attrs = {}; this._cls = new Set();
    this.listeners = new Map(); this.style = {}; this.isConnected = true;
    this.scrollTop = 0; this.textContent = ''; this.value = '';
    this._rect = { top: 40, bottom: 70, left: 300, right: 750, width: 450, height: 30 };
  }
  get classList() {
    const s = this._cls;
    return {
      contains: (k) => s.has(k),
      add: (k) => String(k).split(/\s+/).filter(Boolean).forEach((x) => s.add(x)),
      remove: (k) => String(k).split(/\s+/).filter(Boolean).forEach((x) => s.delete(k)),
      toggle: (k, on) => { if (on === undefined) { if (s.has(k)) s.delete(k); else s.add(k); } else if (on) s.add(k); else s.delete(k); }
    };
  }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get innerHTML() {
    if (this._html !== undefined) return this._html;
    /* 解析得到的子树按结构序列化（断言用），与真实 DOM 的 innerHTML 语义对齐 */
    const VOID = new Set(['br', 'img', 'input', 'line', 'rect', 'circle', 'polyline', 'path', 'hr']);
    const ser = (el) => {
      if (el._text !== undefined) return el._text;
      const attrs = Object.keys(el.attrs).map((k) => ' ' + k + '="' + String(el.attrs[k]).replace(/"/g, '&quot;') + '"').join('');
      const tag = el.tagName.toLowerCase();
      if (VOID.has(tag)) return '<' + tag + attrs + '>';
      return '<' + tag + attrs + '>' + el.children.map(ser).join('') + '</' + tag + '>';
    };
    return this.children.map(ser).join('');
  }
  set innerHTML(v) {
    this._html = String(v);
    this.children = [];
    if (this._html.indexOf('<') >= 0) {
      const frag = parseHTML(this._html, this.ownerDocument);
      frag.children.forEach((c) => { c.parent = this; });
      this.children = frag.children;
    }
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { c.parent = this; this.children.push(c); c.isConnected = true; return c; }
  remove() {
    if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null; }
    this.isConnected = false;
  }
  addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
  removeEventListener(t, fn) { const a = this.listeners.get(t) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }
  fire(t, ev) { (this.listeners.get(t) || []).slice().forEach((fn) => fn.call(this, ev || { target: this })); }
  getBoundingClientRect() { return this._rect; }
  get offsetWidth() { return 450; }
  get offsetHeight() { return 300; }
  contains(el) { for (let x = el; x; x = x.parent) { if (x === this) return true; } return false; }
  click() { this.fire('click', { target: this }); }
  focus(opts) { this._lastFocusOpts = opts; if (this.ownerDocument) this.ownerDocument.activeElement = this; }   /* 与浏览器一致：focus() 更新 activeElement，记录 preventScroll 等选项 */
  closest(sel) { for (let x = this; x; x = x.parent) { if (matchAny(x, sel)) return x; } return null; }
  querySelector(sel) { const all = this.querySelectorAll(sel); return all.length ? all[0] : null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (c) => c.children.forEach((ch) => { if (matchAny(ch, sel)) out.push(ch); walk(ch); });
    walk(this);
    return out;
  }
}
function parseAttr(line, el) {
  const re = /([a-zA-Z_][\w:-]*)\s*(?:=\s*("([^"]*)"|'([^']*)'|[^\s"'<>]+))?/g;
  let m;
  while ((m = re.exec(line))) {
    if (m[0] === '/') continue;
    el.attrs[m[1]] = m[2] === undefined ? '' : (m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[2]);
  }
}
function parseHTML(html, doc) {
  const root = new El('#fragment');
  root.ownerDocument = doc;
  const stack = [root];
  const re = /<\/([a-zA-Z][\w-]*)>|<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)\/?\s*>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[4]) {
      const t = new El('#text');
      t._text = m[4];
      stack[stack.length - 1].appendChild(t);
      continue;
    }
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === m[1].toUpperCase()) { stack.length = i; break; }
      }
      continue;
    }
    const el = new El(m[2]);
    el.ownerDocument = doc;
    if (m[3]) parseAttr(m[3], el);
    const cls = el.attrs['class'];
    if (cls) el.className = cls;
    stack[stack.length - 1].appendChild(el);
    const selfClose = /\/\s*>$/.test(m[0]) || VOID_TAGS.has(m[2].toLowerCase());
    if (!selfClose) stack.push(el);
  }
  return root;
}
function makeDoc() {
  const doc = new El('#document');
  doc.ownerDocument = doc;
  doc.body = new El('body');
  doc.body.ownerDocument = doc;
  doc.appendChild(doc.body);
  doc.activeElement = null;
  doc.createElement = (t) => { const e = new El(t); e.ownerDocument = doc; return e; };
  return doc;
}

/* ---------- 装载：00 助手切片 + 真实 registry/store + 本分片；并行分片按接口签名写桩 ---------- */
function load(extra) {
  const win = { innerWidth: 1000, innerHeight: 800, __zusageGen: 1, __zusageMobileMode: false };
  const doc = makeDoc();
  doc.ownerDocument = doc;
  const timers = new Map();
  const ivs = new Map();
  let tid = 0, ivId = 0;
  const lsStore = new Map();
  const master = { on: true };   // 资源中心总开关（cfg.enabled）的替身：与状态条「系统状态」格的开关 state.show.sysmon 无关
  const ctx = vm.createContext({
    window: win, document: doc, console,
    localStorage: {
      getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => { lsStore.set(k, String(v)); },
      removeItem: (k) => { lsStore.delete(k); }
    },
    setTimeout: (fn, ms) => { timers.set(++tid, { fn, ms }); return tid; },
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: (fn, ms) => { ivs.set(++ivId, { fn, ms }); return ivId; },
    clearInterval: (id) => { ivs.delete(id); },
    L: (zh, en) => (ctx.state.lang === 'en' ? en : zh),
    state: { lang: 'zh', show: { sysmon: 1 }, sysmonCfg: null },
    zuRcMasterOn: () => master.on,
    stale: () => ctx.__stale === true,
    FATAL: {},
    instances: [],
    ls: (k, d) => (lsStore.has(k) ? lsStore.get(k) : d),
    lsSet: (k, v) => { lsStore.set(k, String(v)); },
    LS: {},
    sAttr: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    pluginRequest: (action, extra2) => { ctx.requests.push([action, extra2]); return 'r1'; },
    __stale: false,
    requests: [],
    timers,
    __ivs: ivs,
    flushIv: () => { for (const [id, t] of [...ivs]) { ivs.delete(id); t.fn(); } }
  });
  vm.runInContext(getNamedSlice('barOrderHelpers'), ctx);
  vm.runInContext(readOverlayPart('00-ui-a-tokens-and-icons.js'), ctx);
  vm.runInContext(readOverlayPart('05-resmon-registry.js'), ctx);
  vm.runInContext(readOverlayPart('05-resmon-store.js'), ctx);
  vm.runInContext(readOverlayPart('05-resmon-theme.js'), ctx);   /* v852 主题页签数据面：zuThemeClient 缺席时零请求（其余用例不受影响） */
  vm.runInContext(readOverlayPart('05-resmon-tooltip.js'), ctx);
  /* 切片自带真实 persistSysmonCfg / sysmonWantRecalc / sysmonProjectFrame：按用例覆写 */
  ctx.persistSysmonCfg = () => { };
  ctx.sysmonWantRecalc = () => { };
  ctx.sysmonProjectFrame = (cfg, frame) => frame;
  ctx.flush = (ms) => {
    for (const [id, t] of [...timers]) { if (ms === undefined || t.ms === ms) { timers.delete(id); t.fn(); } }
  };
  if (extra) extra(ctx);
  ctx.state.sysmonCfg = ctx.zuRcDefaultCfg();
  ctx.master = master;
  return ctx;
}

/* ---------- 夹具：V2 采样帧 + V1 系统帧（值取 demo/designs 演示值量级；NOW 取真实当前时刻，避免夹具整体落进过期态） ---------- */
const NOW = Date.now();
function smpl(over) {
  return Object.assign({ state: 'ok', quality: 'measured', sampledAt: NOW, sampleIntervalMs: 5000 }, over);
}
function v2Samples() {
  const s = {};
  s['cpu:system'] = smpl({ unit: 'percent', value: 23.4, values: { cores: 8 } });
  s['memory:system'] = smpl({ unit: 'percent', value: null, values: { pct: 54, used: 8.6 * G, total: 16 * G } });
  s['storage:system'] = smpl({ unit: 'percent', value: null, values: {} });
  s['network:system'] = smpl({ unit: 'bytes/s', values: { rx: 2.4 * M, tx: 460 * K, rxTotal: 286 * M, txTotal: 42 * M } });
  s['diskIo:system'] = smpl({ unit: 'bytes/s', values: { read: 4.2 * M, write: 1.6 * M } });
  s['gpu:system'] = smpl({ state: 'unavailable', reason: 'no-sensor', unit: 'percent' });
  s['temperature:system'] = smpl({ unit: 'celsius', value: 52 });
  s['battery:system'] = smpl({ state: 'notApplicable', reason: 'no-battery', unit: 'percent' });
  s['processes:system'] = smpl({ unit: 'count', value: 268 });
  s['uptime:system'] = smpl({ unit: 'seconds', value: 2 * 86400 + 5 * 3600 });
  s['cpu:electron'] = smpl({ unit: 'percent', value: 3.2, values: { procs: 7, evP95Ms: 6.8 } });
  s['memory:electron'] = smpl({ unit: 'bytes', value: 1.2 * G, values: { procs: 7 } });
  s['processes:electron'] = smpl({
    unit: 'count', value: 7,
    detail: { list: [
      { type: 'Main', pid: 1001, cpu: 0.4, rss: 185 * M },
      { type: 'Renderer', pid: 1007, cpu: 2.1, rss: 680 * M },
      { type: 'GPU Process', pid: 1009, cpu: 0.5, rss: 235 * M },
      { type: 'Utility', pid: 1012, cpu: 0.2, rss: 100 * M }
    ] }
  });
  s['uptime:electron'] = smpl({ unit: 'seconds', value: 3 * 3600 + 21 * 60 });
  s['storage:electron'] = smpl({
    quality: 'partial', unit: 'bytes', value: 820 * M,
    detail: { dirs: [{ id: 'userData', label: '应用数据', bytes: 820 * M, quality: 'measured' }] }
  });
  s['network:electron'] = smpl({ quality: 'partial', unit: 'bytes/s', values: { rx: 180 * K, tx: 28 * K } });
  s['diskIo:electron'] = smpl({ state: 'unavailable', reason: 'no-process-io', unit: 'bytes/s' });
  s['cpu:plugin'] = smpl({ state: 'unavailable', reason: 'shared-process', unit: 'percent' });
  s['memory:plugin'] = smpl({ state: 'unavailable', reason: 'shared-process', unit: 'bytes' });
  s['storage:plugin'] = smpl({
    unit: 'bytes', value: 36 * M,
    detail: { dirs: [
      { id: 'db', label: 'SQLite 数据库', bytes: 28.4 * M, quality: 'measured' },
      { id: 'cache', label: '缓存与日志', bytes: 7.6 * M, quality: 'measured' }
    ] }
  });
  s['network:plugin'] = smpl({ quality: 'partial', unit: 'bytes/s', values: { rx: 12 * K, tx: 2 * K } });
  s['processes:plugin'] = smpl({ quality: 'partial', unit: 'count', value: 1 });
  s['uptime:plugin'] = smpl({ unit: 'seconds', value: 1 * 3600 + 8 * 60 });
  s['performance:electron'] = smpl({ unit: 'ms', value: 18.4, values: { p50: 16, max: 72, n: 612, longTasks: 2, commitRate: 8.3 } });
  s['performance:plugin'] = smpl({
    unit: 'ms', value: 2.1,
    detail: { tasks: [
      { name: 'bridgeTick', count: 120, avg: 0.3, p95: 1.2, max: 4.8 },
      { name: 'track', count: 240, avg: 0.5, p95: 2.1, max: 8.3 }
    ] }
  });
  return s;
}
function v1Frame() {
  return {
    ts: NOW,
    cpu: { state: 'ok', pct: 23.4, cores: 8, load: [1.28, 1.11, 0.98], sampledAt: NOW },
    mem: { state: 'ok', used: 8.6 * G, total: 16 * G, pct: 54, wired: 2.1 * G, swap_used: 0.6 * G, swap_total: 2 * G, sampledAt: NOW },
    disk: {
      state: 'ok', sampledAt: NOW,
      projects: [{ path: '/proj', mount: '/Volumes/Data' }],
      vols: [
        { name: 'Data', mount: '/Volumes/Data', role: 'project', container: 'c1', total: 512 * G, used: 312 * G, avail: 200 * G, free_pct: 39 },
        { name: 'Macintosh HD', mount: '/', role: 'system', container: 'c1', total: 512 * G, used: 312 * G, avail: 200 * G, free_pct: 39 }
      ]
    }
  };
}
function feed(ctx) {
  ctx.sysFrame = v1Frame();
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 1, s: v2Samples(), caps: { 'plugin.cpu': 'shared-process' } } });
}
const body = (ctx) => ctx.document.querySelector('.zu-rc-tip').querySelector('.zu-rc-body');
function open(ctx, tab, metric, pin) {
  const anchor = ctx.document.createElement('div');
  anchor.className = 'zu-rc-root';
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, tab || 'overview', metric || '', !!pin);
  return anchor;
}

/* ---------- 用例 ---------- */

test('壳与骨架：body 级单例、标题/状态/固定/设置/关闭、tablist 语义、foot 报告入口与样式契约', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = open(ctx, 'overview');
  assert.equal(ctx.zuRcTipIsOpen(), true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  assert.ok(tip, '壳已挂到 body');
  assert.equal(tip.classList.contains('tip'), true, '复用 tip 基类（no-drag 联合规则与样式基座）');
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 1, '单例');
  const html = tip.innerHTML;
  assert.ok(html.indexOf('-webkit-app-region:no-drag') >= 0, '样式显式声明 no-drag');
  assert.ok(html.indexOf('width:450px') >= 0 && html.indexOf('max-width:calc(100vw - 16px)') >= 0);
  assert.ok(html.indexOf('box-sizing:border-box') >= 0, '盒模型 border-box：450px 是含 .tip 基类 1px 边框的外宽口径（删掉后真实外宽 452，右对齐与视口钳制口径全错）');
  assert.ok(html.indexOf('max-height:calc(100vh - 54px)') >= 0);
  assert.ok(html.indexOf('overflow-x:hidden') >= 0, '禁止横向滚动');
  assert.ok(html.indexOf('@media (max-width:479px)') >= 0, '窄视口分组卡媒体查询');
  assert.ok(html.indexOf('content:attr(data-label)') >= 0, '分组卡列标签');
  assert.ok(html.indexOf('资源与性能监控') >= 0);
  assert.ok(tip.querySelector('[data-zu-rc-pin]') && tip.querySelector('[data-zu-rc-settings]') && tip.querySelector('[data-zu-rc-close]'));
  const tablist = tip.querySelector('[role="tablist"]');
  assert.ok(tablist, 'role=tablist');
  const tabs = tip.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 7, '三范围全开 → 七个 Tab（v852 加「主题」）');
  assert.ok(html.indexOf('.zu-rc-tab{flex:1;min-width:max-content;white-space:nowrap') >= 0, '页签不窄于自身文案：七个页签在英文下（Performance／Theme）不互相压字，放不下就换行');
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.ok(tip.getAttribute('aria-label').indexOf('资源与性能监控') >= 0);
  assert.ok(tip.querySelector('[data-zu-rc-report]'), 'foot 诊断报告入口');
  assert.ok(html.indexOf('本地 · 5s / 60s') >= 0, '采样节奏');
  assert.ok(html.indexOf('部分覆盖') >= 0, '质量标记（夹具 storage:electron 为 partial，foot 质量词取最弱项）');
  /* 定位：右缘对齐锚右缘（750-450=300，未触发视口钳制）、锚点下方 +7 */
  assert.equal(tip.style.left, '300px');
  assert.equal(tip.style.top, '77px');     // 70+7
  ctx.zuRcTipHideNow();
  assert.equal(tip.style.display, 'none');
});

test('六 Tab 区块齐全（对照 demo 六个 Tab 函数与 plans/01 六子节）', () => {
  const ctx = load((c) => {
    c.zuPerfSnapshot = () => ({
      started: true, at: NOW, collectSec: 5,
      observations: { frame: 1 },
      frame: { p50: 16, p95: 18.4, mean: 18, max: 72, n: 612, paused: 0 },
      commit: { rate: 8.3, n: 10 }, longTask: { supported: 1, count: 2, max: 84 },
      scroll: { p95: 24, max: 60 }, input: { p95: 16, max: 40 }, dom: { count: 3248, heapMB: 286 },
      older: { events: [{ ms: 318 }] },
      notify: { count: 42, lastAgoMs: 1200 }
    });
    c.zuPatchStatus = () => [
      { patchId: 'throttle', requestedEnabled: true, appliedState: 'applied' },
      { patchId: 'paneHold', requestedEnabled: false, appliedState: 'off' }
    ];
    c.zuPatchConflict = () => null;
    c.zuPerfFrameSeries = () => [16, 20, 18, 120, 30].map((ms, i) => ({ t: NOW - (30 - i) * 1000, ms }));
  });
  /* 设计图 17 的「10 行」场景 = 全部指标启用（demo overview() 按 cfg.metrics 过滤行；extra 里 cfg 尚未赋值） */
  ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime']
    .forEach((k) => { ctx.state.sysmonCfg.metrics[k] = true; });
  feed(ctx);
  /* 总览 */
  open(ctx, 'overview');
  let h = body(ctx).innerHTML;
  assert.ok(h.indexOf('本机资源 · 3 个范围') >= 0);
  assert.ok(h.indexOf('zu-rc-compare') >= 0, 'compare 表');
  ['CPU', '内存', '存储', '网络', '磁盘 I/O', 'GPU', '温度', '电池', '进程', '运行时间'].forEach((n) => assert.ok(h.indexOf(n) >= 0, '总览行 ' + n));
  assert.ok(h.indexOf('性能 · 当前宿主窗口（不按范围重复）') >= 0);
  ['帧间隔 P95', '长任务', '保护模式', '插件任务 P95'].forEach((n) => assert.ok(h.indexOf(n) >= 0, '性能区 ' + n));
  assert.ok(h.indexOf('三者不可直接相加') >= 0, '包含关系注记');
  assert.ok(h.indexOf('历史趋势') >= 0, '趋势块');
  /* 系统 */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'system', '', true);
  h = body(ctx).innerHTML;
  ['CPU 使用率', '内存使用率', '项目卷占用', '8 逻辑核心', '平均负载 1 / 5 / 15m', '1.28 / 1.11 / 0.98',
    '可用内存 · Wired · Swap', 'Wired', 'Swap', '磁盘容量 · APFS 共享容器', '共享容器', '项目卷',
    '550 GB', '215 GB',   // 卷表容量列十进制（夹具 512*2^30→550 GB、200*2^30→215 GB；v611 磁盘十进制）
    '网络与磁盘 I/O', '本次累计收 / 发', '286 MB / 42 MB', '设备与系统', 'GPU / 显存', 'CPU 温度', '电池',
    '进程 / 开机时长', '2d 5h'].forEach((n) => assert.ok(h.indexOf(n) >= 0, '系统 Tab ' + n));
  /* Electron */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'electron', '', true);
  h = body(ctx).innerHTML;
  ['归一化 CPU', 'ZCode 进程树内存', '可能重复共享内存', '应用存储', '网络 / I/O / 运行状态', '（部分）', 'GPU 时间占比',
    '进程 I/O', '运行时长 / 关联进程', '主进程事件循环 P95', '6.8ms', 'Renderer JS Heap / DOM', '286 MB',
    '进程明细', '按 CPU', 'Main', 'Renderer', '显示 4 / 7 个进程', '窗口性能', '帧 P95 / 投影提交',
    'guest 内部性能'].forEach((n) => assert.ok(h.indexOf(n) >= 0, 'Electron Tab ' + n));
  /* 插件 */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'plugin', '', true);
  h = body(ctx).innerHTML;
  ['Token Usage Statusbar', '共享进程', '可归属 CPU', '独立内存', '插件存储', '插件与宿主共享 Electron 进程',
    '存储明细', 'SQLite 数据库', '28.4 MB', '缓存与日志', '（请求层）', '可识别服务进程 / 运行时长',
    '插件自身任务耗时', 'bridgeTick', 'track', '插桩是任务墙钟耗时，非 CPU 时间'].forEach((n) => assert.ok(h.indexOf(n) >= 0, '插件 Tab ' + n));
  /* 性能 */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'performance', '', true);
  h = body(ctx).innerHTML;
  ['帧间隔 P95', '长任务', '投影提交', '负载，不是帧率', '帧间隔趋势', '<rect', '帧 P50', '最近最长帧',
    '滚动帧 P95', '输入响应代理', 'DOM 节点', '补页耗时', '性能保护状态', '仅观测', '插件自身预算',
    '宿主通知合并', '合并生效 · 120ms', '当前保护', '外部冲突', '未检测到', '窗口冻结期间无法实时更新',
    '帧 P95 聚合趋势'].forEach((n) => assert.ok(h.indexOf(n) >= 0, '性能 Tab ' + n));
  assert.equal(ctx.document.querySelector('.zu-rc-tip').querySelectorAll('rect[title], rect').length >= 5, true, '30s 柱状图逐样本 rect');
  /* 诊断 */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'diagnostics', '', true);
  h = body(ctx).innerHTML;
  ['性能事件时间线', '全部场景', '诊断边界', '本窗口 · 匿名会话 · 本地样本'].forEach((n) => assert.ok(h.indexOf(n) >= 0, '诊断 Tab ' + n));
  assert.ok(h.indexOf('暂无性能事件') >= 0, '空时间线空状态');
});

test('禁用范围的 Tab 隐藏；无效 tab 参数回退总览', () => {
  const ctx = load();
  ctx.state.sysmonCfg.enabledScopes = ['system'];
  ctx.state.sysmonCfg.activeScope = 'system';
  feed(ctx);
  open(ctx, 'plugin');
  const tabs = ctx.document.querySelector('.zu-rc-tip').querySelectorAll('[role="tab"]');
  assert.deepEqual(tabs.map((t) => t.getAttribute('data-zu-rc-tab')), ['overview', 'system', 'performance', 'theme', 'diagnostics']);
  assert.equal(body(ctx).innerHTML.indexOf('zu-rc-compare') >= 0, true, '回退总览');
});

test('总览帧值只出现一次（performance 不入 10 行，帧 P95 不按范围重复）', () => {
  const ctx = load();
  feed(ctx);
  open(ctx, 'overview');
  const h = body(ctx).innerHTML;
  assert.equal(h.split('18.4ms').length - 1, 1, '帧 P95 只渲染一次');
  assert.equal(h.indexOf('>性能<'), -1, '10 行不含性能');
  assert.equal(h.split('>CPU</span>').length - 1, 1, '行首指标名只出现一次（趋势指标下拉的 option 不计）');
});

test('状态呈现：— / 不适用 / 共享进程 / 过期灰显 / ≈估算 / partial / 错误重试', () => {
  const ctx = load();
  ['cpu', 'memory', 'storage', 'network', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime']
    .forEach((k) => { ctx.state.sysmonCfg.metrics[k] = true; });   /* 温度/电池行在场，非系统列才显「不适用」 */
  ctx.sysFrame = v1Frame();
  const s = v2Samples();
  s['battery:system'] = smpl({ state: 'notApplicable', reason: 'no-battery', unit: 'percent' });
  s['gpu:electron'] = smpl({ state: 'unavailable', reason: 'no-electron', unit: 'percent' });
  s['cpu:plugin'] = smpl({ state: 'unavailable', reason: 'shared-process', unit: 'percent' });
  s['memory:system'] = smpl({ quality: 'estimated', unit: 'percent', value: null, values: { pct: 54, used: 8.6 * G, total: 16 * G } });
  s['storage:electron'] = smpl({ quality: 'partial', unit: 'bytes', value: 820 * M });
  s['uptime:system'] = smpl({ sampledAt: NOW - 120000, sampleIntervalMs: 5000, unit: 'seconds', value: 2 * 86400 + 5 * 3600 });
  s['temperature:system'] = smpl({ state: 'error', reason: 'cmd-failed', unit: 'celsius' });
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 1, s, caps: {} } });
  open(ctx, 'overview');
  let h = body(ctx).innerHTML;
  assert.ok(h.indexOf('不适用') >= 1, '温度/电池非系统列 = 不适用');
  assert.ok(h.indexOf('共享进程') >= 1, '插件 CPU = — + 共享进程');
  assert.ok(h.indexOf('≈54%') >= 0, '估算前缀 ≈（视图 text/full 已带）');
  assert.ok(h.indexOf('2d 5h') >= 0 && h.indexOf('zu-rc-dim') >= 0, '过期样本保留最后有效值');
  assert.ok(/过期 2m \d+s 前/.test(h), '过期子行带时长（时长随夹具到渲染的真实间隔取整，容 runner 秒级时差）');
  /* 系统 Tab：错误短原因 + 重试入口（pluginRequest sysmon-refresh） */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'system', '', true);
  h = body(ctx).innerHTML;
  assert.ok(h.indexOf('采集失败') >= 0 && h.indexOf('data-zu-rc-retry') >= 0, '错误短原因 + 重试入口');
  const rb = body(ctx).querySelector('[data-zu-rc-retry]');
  ctx.document.querySelector('.zu-rc-tip').fire('click', { target: rb });   /* 点击委托在壳根 */
  assert.equal(ctx.requests.length, 1, '重试恰发出一次');
  assert.equal(ctx.requests[0][0], 'sysmon-refresh', '重试走既有 pluginRequest');
  assert.equal(Object.keys(ctx.requests[0][1]).length, 0, '空 extra（跨 realm 对象逐字段比较，§7b）');
  /* Electron Tab：网络 partial 标注、进程 I/O 不可用显原因 */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'electron', '', true);
  h = body(ctx).innerHTML;
  assert.ok(h.indexOf('（部分）') >= 0, '网络 partial 标注');
  assert.ok(h.indexOf('没有按进程读磁盘 I/O 的实现') >= 0, '不可用显原因');
  assert.ok(h.indexOf('部分覆盖') >= 0, 'partial 子行标注');
});

test('单位与格式化：内存 used/total、速率上下行、时长、字节累计', () => {
  const ctx = load();
  feed(ctx);
  open(ctx, 'system');
  const h = body(ctx).innerHTML;
  assert.ok(h.indexOf('8.6G / 16G') >= 0, '内存视图次行（视图 sub）');
  assert.ok(h.indexOf('↓2.4 MB/s') >= 0 && h.indexOf('↑460 KB/s') >= 0, '网络全单位');
  assert.ok(h.indexOf('2d 5h') >= 0, '开机时长 2d 5h+');
  assert.ok(h.indexOf('52°C') >= 0);
});

test('窄视口分组卡：td 带 data-label，媒体查询把 compare 表转分组卡', () => {
  const ctx = load();
  feed(ctx);
  open(ctx, 'overview');
  const tds = body(ctx).querySelectorAll('td[data-label]');
  assert.ok(tds.length >= 10, '范围列都带 data-label');
  assert.equal(tds[0].getAttribute('data-label'), '系统');
  const style = ctx.document.querySelector('.zu-rc-tip').innerHTML;
  assert.ok(style.indexOf('.zu-rc-tip .zu-rc-compare tr{display:grid') >= 0);
  assert.ok(style.indexOf('td:not(:first-child):before{content:attr(data-label)') >= 0);
});

test('签名幂等：同数据不重建；数据变化重建保滚动；焦点在表单控件上时冻结后台刷新', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'system');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const b1 = tip.querySelector('.zu-rc-body');
  b1.scrollTop = 100;
  /* 同数据 store 通知：body 元素不换 */
  ctx.zuRcStoreNotify('frame');
  assert.equal(tip.querySelector('.zu-rc-body'), b1, '签名不变不重建');
  assert.equal(b1.scrollTop, 100);
  /* 数据变化：重建，滚动保留 */
  const s = v2Samples();
  s['cpu:system'] = smpl({ unit: 'percent', value: 41, values: { cores: 8 } });
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 2, s, caps: {} } });
  const b2 = tip.querySelector('.zu-rc-body');
  assert.notEqual(b2, b1, '内容真变才重建');
  assert.equal(b2.scrollTop, 100, '重建保留 scrollTop');
  assert.ok(b2.innerHTML.indexOf('41%') >= 0, '新值已渲染');
  /* 焦点在表单控件（下拉框）上：后台刷新冻结重建——免得冲掉正开着的下拉；失焦后下一次刷新再落 */
  open(ctx, 'overview');   /* 趋势指标下拉框（data-zu-rc-trendmetric）在总览趋势块 */
  const sel = tip.querySelector('[data-zu-rc-trendmetric]');
  sel.focus();
  assert.equal(ctx.document.activeElement, sel);
  const b3 = tip.querySelector('.zu-rc-body');   /* 先记下：帧进来时同步通知，重建就发生在这一步 */
  const s2 = v2Samples();
  s2['cpu:system'] = smpl({ unit: 'percent', value: 66, values: { cores: 8 } });
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 3, s: s2, caps: {} } });
  ctx.zuRcStoreNotify('frame');
  assert.equal(tip.querySelector('.zu-rc-body'), b3, '焦点在下拉框上：后台刷新不重建');
  ctx.zuRcTipRefresh();
  assert.equal(tip.querySelector('.zu-rc-body'), b3, 'store 通知同样不重建');
  ctx.document.activeElement = null;   /* 失焦 */
  ctx.zuRcTipRefresh();
  assert.notEqual(tip.querySelector('.zu-rc-body'), b3, '失焦后恢复重建');
});

/* 真实点击页签：鼠标按下时按钮先拿到焦点，click 触发的重建不能被「焦点在 tip 内」冻住
 * （2026-11-29 用户真机手点页签没反应；验收脚本切页签走 API，七轮都没测到这条路径）。
 * 说明：按钮类控件上后台刷新本来也重建，所以页签 / 图钉 / 时段这些调用点的 user 标记对它们是冗余防线；
 * user 标记真正起作用的是表单控件路径（改下拉框、焦点在下拉框上时 API 切页签），由下面两条用例锁住。 */
test('页签真实点击：按钮拿到焦点后照样切过去，焦点落回新页签；之后后台刷新照常重建并保留焦点', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'overview', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const sel = (id) => tip.querySelector('.zu-rc-tab[data-zu-rc-tab="' + id + '"]');
  const tab = sel('system');
  tab.focus();                                  /* mousedown 的默认行为：按钮拿到焦点 */
  assert.equal(ctx.document.activeElement, tab);
  tip.fire('click', { target: tab });           /* 点击委托在壳根 */
  assert.equal(sel('system').getAttribute('aria-selected'), 'true', '页签切过去了');
  assert.equal(sel('overview').getAttribute('aria-selected'), 'false');
  const active = ctx.document.activeElement;
  assert.ok(active && active.getAttribute('data-zu-rc-tab') === 'system', '焦点还给同一个页签');
  assert.notEqual(active, tab, '还给的是重建后的新按钮');
  /* 焦点停在页签按钮上：后台刷新（store 通知）照常重建，数据继续更新，焦点不丢 */
  const b1 = body(ctx);
  const s = v2Samples();
  s['cpu:system'] = smpl({ unit: 'percent', value: 41, values: { cores: 8 } });
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 2, s, caps: {} } });
  assert.notEqual(body(ctx), b1, '焦点在按钮上不冻结后台刷新');
  assert.ok(body(ctx).innerHTML.indexOf('41%') >= 0, '新值已渲染');
  assert.ok(ctx.document.activeElement && ctx.document.activeElement.getAttribute('data-zu-rc-tab') === 'system', '刷新后焦点仍在该页签');
  /* 连着再点两个页签：每次都切得动 */
  for (const t of ['performance', 'diagnostics']) {
    const b = sel(t);
    b.focus();
    tip.fire('click', { target: b });
    assert.equal(sel(t).getAttribute('aria-selected'), 'true', t + ' 切过去');
    assert.equal(ctx.document.activeElement.getAttribute('data-zu-rc-tab'), t, '焦点跟随');
  }
  /* API 切页签时焦点也在 tip 内：同样照常重建 */
  sel('diagnostics').focus();
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'overview', '', true);
  assert.equal(sel('overview').getAttribute('aria-selected'), 'true', 'API 切页签不被焦点冻住');
});

test('图钉 / 时段 / 下拉框：焦点在控件上时用户动作照常重建并把焦点还给同一控件', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'overview', '', false);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  /* 图钉：hover 打开 → 点固定 → 离开不排程关闭 */
  const pin = tip.querySelector('[data-zu-rc-pin]');
  pin.focus();
  tip.fire('click', { target: pin });
  tip.fire('mouseleave');
  ctx.flush(260);
  assert.equal(ctx.zuRcTipIsOpen(), true, '固定生效：离开不关');
  assert.ok(ctx.document.activeElement && ctx.document.activeElement.hasAttribute('data-zu-rc-pin'), '焦点还给图钉按钮');
  /* 时段 */
  const p1 = tip.querySelector('[data-zu-rc-period="1"]');
  p1.focus();
  tip.fire('click', { target: p1 });
  assert.ok(body(ctx).innerHTML.indexOf('aria-pressed="true"') >= 0, '时段切换生效');
  assert.equal(ctx.document.activeElement.getAttribute('data-zu-rc-period'), '1', '焦点还给时段按钮');
  /* 下拉框：改趋势指标（焦点就在下拉框上） */
  ctx.state.sysmonCfg.metrics.gpu = true;
  const sel = tip.querySelector('[data-zu-rc-trendmetric]');
  sel.focus();
  sel.value = 'gpu';
  tip.fire('change', { target: sel });
  assert.ok(body(ctx).innerHTML.indexOf('暂无有效样本') >= 0, '换指标后已重建');
  const sel2 = tip.querySelector('[data-zu-rc-trendmetric]');
  assert.notEqual(sel2, sel, '下拉框已重建');
  assert.equal(ctx.document.activeElement, sel2, '焦点还给新的下拉框');
});

test('焦点在下拉框上时：后台刷新冻结，但 API 切页签（用户动作）照常重建', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'overview', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const sel = tip.querySelector('[data-zu-rc-trendmetric]');
  sel.focus();
  const b1 = body(ctx);
  const s = v2Samples();
  s['cpu:system'] = smpl({ unit: 'percent', value: 77, values: { cores: 8 } });
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 2, s, caps: {} } });
  assert.equal(body(ctx), b1, '焦点在下拉框上：帧到了也不重建');
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'system', '', true);
  assert.notEqual(body(ctx), b1, 'API 切页签：重建');
  assert.equal(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="system"]').getAttribute('aria-selected'), 'true');
  assert.ok(body(ctx).innerHTML.indexOf('77%') >= 0, '攒下的那次刷新一并落下');
});

test('pin 与非 pin 的关闭语义：hover 260ms 宽限、pin 立即、mouseleave/mouseenter 保活', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = open(ctx, 'overview', '', false);   /* hover 打开（非固定） */
  const tip = ctx.document.querySelector('.zu-rc-tip');
  ctx.zuRcTipHide();   /* 顶栏在鼠标离开锚点时调用：260ms 宽限 */
  assert.equal(ctx.zuRcTipIsOpen(), true, '宽限期内仍开');
  ctx.flush(260);
  assert.equal(ctx.zuRcTipIsOpen(), false, '宽限到点关');
  /* 移入浮层保活：排程被取消 */
  open(ctx, 'overview', '', false);
  tip.fire('mouseleave');
  assert.equal(ctx.zuRcTipIsOpen(), true);
  tip.fire('mouseenter');
  ctx.flush(260);
  assert.equal(ctx.zuRcTipIsOpen(), true, '进入浮层保活');
  ctx.zuRcTipHideNow();
  /* pin 打开：zuRcTipHide 立即关 */
  open(ctx, 'overview', '', true);
  ctx.zuRcTipHide();
  assert.equal(ctx.zuRcTipIsOpen(), false, 'pin 时 hide 立即生效');
  /* hover 打开后点固定按钮切为固定：再 mouseleave 不排程关闭 */
  open(ctx, 'overview', '', false);
  const pinBtn = tip.querySelector('[data-zu-rc-pin]');
  tip.fire('click', { target: pinBtn });   /* 点击委托在壳根，经 tip.fire 送达 */
  tip.fire('mouseleave');
  ctx.flush(260);
  assert.equal(ctx.zuRcTipIsOpen(), true, '切固定后离开不排程关闭');
});

test('Esc / 点击外部关闭；设置面板打开时 Esc 让位', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = open(ctx, 'overview', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const outside = ctx.document.createElement('div');
  ctx.document.body.appendChild(outside);
  ctx.document.fire('pointerdown', { target: outside });
  assert.equal(ctx.zuRcTipIsOpen(), false, '外点关闭');
  open(ctx, 'overview', '', true);
  ctx.document.fire('pointerdown', { target: tip.querySelector('.zu-rc-body') });
  assert.equal(ctx.zuRcTipIsOpen(), true, '浮层内点击保留');
  ctx.document.fire('keydown', { key: 'Escape' });
  assert.equal(ctx.zuRcTipIsOpen(), false, 'Esc 关闭');
  /* 设置面板开着：Esc 优先关闭面板，tooltip 不动 */
  open(ctx, 'overview', '', true);
  const panel = ctx.document.createElement('div');
  panel.className = 'zusage-panel zu-settings open';
  ctx.document.body.appendChild(panel);
  ctx.document.fire('keydown', { key: 'Escape' });
  assert.equal(ctx.zuRcTipIsOpen(), true, 'Esc 优先级：设置 > tooltip');
});

test('趋势：断采缺口断线、无数据空状态、周期切换与点 title', () => {
  const ctx = load();
  /* 只喂数据不喂完整帧；publish 须在 cfg 赋值后（历史 ring 只在 cfg.history 开时写）。
   * 5 个 5s 间隔样本 + 25s 缺口后 2 个样本（断口两侧各有 ≥2 点才各成一段折线） */
  for (let k = 0; k < 5; k++) {
    ctx.zuRcStorePublish('cpu:system', smpl({ unit: 'percent', value: 20 + k, sampledAt: NOW - 100000 + k * 5000, sampleIntervalMs: 5000 }));
  }
  ctx.zuRcStorePublish('cpu:system', smpl({ unit: 'percent', value: 40, sampledAt: NOW - 55000, sampleIntervalMs: 5000 }));
  ctx.zuRcStorePublish('cpu:system', smpl({ unit: 'percent', value: 41, sampledAt: NOW - 50000, sampleIntervalMs: 5000 }));
  open(ctx, 'overview');   /* 趋势指标选择器（data-zu-rc-trendmetric）在总览趋势块 */
  let svg = body(ctx).innerHTML;
  const polylines = svg.split('<polyline').length - 1;
  assert.equal(polylines, 2, '25s 断口 > 20s 阈值 → 两段折线');
  assert.ok(svg.indexOf('zu-rc-pt') >= 0 && svg.indexOf('<title>') >= 0, '数据点带 title');
  assert.ok(svg.split('<circle').length - 1 >= 6, '六个历史点');
  /* 周期切换到 1 分钟：60s 前样本出窗，只剩缺口后两点 */
  const btn = ctx.document.querySelector('.zu-rc-tip').querySelector('[data-zu-rc-period="1"]');
  ctx.document.querySelector('.zu-rc-tip').fire('click', { target: btn });   /* 点击委托在壳根 */
  svg = body(ctx).innerHTML;
  assert.ok(svg.indexOf('aria-pressed="true"') >= 0);
  const dots1m = body(ctx).innerHTML.split('<circle').length - 1;
  assert.ok(dots1m < 6, '1 分钟窗口点数变少');
  /* 无数据空状态：换没有历史的指标 */
  ctx.state.sysmonCfg.metrics.gpu = true;
  const sel = ctx.document.querySelector('.zu-rc-tip').querySelector('[data-zu-rc-trendmetric]');
  sel.value = 'gpu';
  ctx.document.querySelector('.zu-rc-tip').fire('change', { target: sel });   /* change 委托在壳根 */
  assert.ok(body(ctx).innerHTML.indexOf('暂无有效样本') >= 0, '无数据不绘制虚假趋势');
});

test('趋势同轴守卫：单位一致才并列、混单位只画首系列并注明、缺样本范围不虚画（D12）', () => {
  /* 趋势块窗口：图例断言只看趋势块自身，避免与对比表同文名互相污染 */
  const trendWin = (h) => h.slice(h.indexOf('data-zu-rc-trendmetric'), h.indexOf('data-zu-rc-trendmetric') + 4000);
  /* 点数只数趋势图 SVG 内的 circle：指标图标（注册表内联 SVG）也带 circle，不能按全文数 */
  const chartCircles = (h) => {
    const tw = trendWin(h);
    const s = tw.indexOf('zu-rc-chart');
    return tw.slice(s, tw.indexOf('</svg>', s)).split('<circle').length - 1;
  };
  /* cpu 三范围同为 percent：系统 + 应用双系列同轴（插件共享进程无历史，不虚画） */
  const ctx = load();
  for (let k = 0; k < 4; k++) {
    ctx.zuRcStorePublish('cpu:system', smpl({ unit: 'percent', value: 20 + k, sampledAt: NOW - 100000 + k * 5000, sampleIntervalMs: 5000 }));
    ctx.zuRcStorePublish('cpu:electron', smpl({ unit: 'percent', value: 3 + k, sampledAt: NOW - 100000 + k * 5000, sampleIntervalMs: 5000 }));
  }
  open(ctx, 'overview');
  let h = body(ctx).innerHTML;
  assert.equal(h.split('<polyline').length - 1, 2, '同单位双系列同轴：两段折线');
  assert.equal(chartCircles(h), 8, '两系列各 4 点全部入轴');
  assert.equal(h.indexOf('部分范围单位不同'), -1, '同单位无混轴注');
  let tw = trendWin(h);
  assert.ok(tw.indexOf('●</span> 整机系统') >= 0 && tw.indexOf('●</span> ZCode 应用') >= 0, '同轴图例列两范围');

  /* memory: system=%、electron/plugin=B 混口径 → 只画首系列（系统 %）并注明，字节点绝不并入同轴 */
  for (let k = 0; k < 4; k++) {
    const t = NOW - 100000 + k * 5000;
    ctx.zuRcStorePublish('memory:system', smpl({ unit: 'percent', value: null, values: { pct: 54 + k }, sampledAt: t, sampleIntervalMs: 5000 }));
    ctx.zuRcStorePublish('memory:electron', smpl({ unit: 'bytes', value: 1.2 * G + k * M, sampledAt: t, sampleIntervalMs: 5000 }));
    ctx.zuRcStorePublish('memory:plugin', smpl({ unit: 'bytes', value: 36 * M + k * M, sampledAt: t, sampleIntervalMs: 5000 }));
  }
  const sel = ctx.document.querySelector('.zu-rc-tip').querySelector('[data-zu-rc-trendmetric]');
  sel.value = 'memory';
  ctx.document.querySelector('.zu-rc-tip').fire('change', { target: sel });   /* change 委托在壳根 */
  h = body(ctx).innerHTML;
  assert.equal(h.split('<polyline').length - 1, 1, '混口径只画首系列（系统 %）');
  assert.equal(chartCircles(h), 4, '应用/插件字节序列不入 % 轴（含 memory:plugin 排除）');
  assert.ok(h.indexOf('部分范围单位不同，未并入同轴。') >= 0, '混口径注在场');
  tw = trendWin(h);
  assert.ok(tw.indexOf('●</span> 整机系统') >= 0, '图例保留首系列');
  assert.equal(tw.indexOf('●</span> ZCode 应用'), -1, '图例不再列被剔除系列');

  /* 缺样本范围不虚画：应用有最新帧样本但无历史 → 趋势只画有历史的系统系列，单系列不触混轴守卫 */
  const ctx2 = load((c) => { feed(c); });   /* feed 在 cfg 赋值前：帧样本在场、不写历史 */
  for (let k = 0; k < 4; k++) {
    ctx2.zuRcStorePublish('cpu:system', smpl({ unit: 'percent', value: 20 + k, sampledAt: NOW - 100000 + k * 5000, sampleIntervalMs: 5000 }));
  }
  open(ctx2, 'overview');
  h = body(ctx2).innerHTML;
  assert.equal(h.split('<polyline').length - 1, 1, '无历史范围不产系列');
  assert.equal(h.indexOf('部分范围单位不同'), -1, '缺样本范围不触混轴注');
});

test('诊断时间线：筛选、展开详情（证据质量 + 仅时间相关）、告警值黄色', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 186, styleMs: 42 }, q: 'measured', ctx: { src: '<script>x</script>' } });
    c.zuRcStoreEventPush({ t: NOW - 20000, k: 'older', w: 'win123', v: { firstChanged: 1 }, q: 'estimated' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  let h = body(ctx).innerHTML;
  assert.ok(h.indexOf('data-zu-rc-event="laf@') >= 0 && h.indexOf('历史补页') >= 0, '事件行');
  assert.ok(h.indexOf('186ms') >= 0, '事件值');
  assert.ok(h.indexOf('zu-rc-yellow') >= 0, '≥严重阈值（100ms）黄色（v728：行值分档改按 badMs，warnMs 等于观测门不再恒黄）');
  const opts = tip.querySelector('[data-zu-rc-diagfilter]').querySelectorAll('option');
  assert.equal(opts.length, 3, '全部场景 + 两类');
  /* 展开 laf 事件：详情（含上下文转义）只在展开态渲染（设计图 22）；点击委托在壳根，经 tip.fire 送达 */
  const lafKey = '[data-zu-rc-event="laf@' + (NOW - 30000) + '"]';
  tip.fire('click', { target: body(ctx).querySelector(lafKey) });
  h = body(ctx).innerHTML;
  assert.ok(h.indexOf('&lt;script&gt;x&lt;/script&gt;') >= 0, '事件上下文转义');
  assert.ok(h.indexOf('证据质量：相关性 /') >= 0 && h.indexOf('不能自动归责') >= 0, '展开详情证据质量');
  assert.ok(h.indexOf('（仅时间相关）') >= 0, '资源快照时间差 + 仅时间相关声明');
  tip.fire('click', { target: body(ctx).querySelector(lafKey) });
  assert.equal(body(ctx).innerHTML.indexOf('&lt;script&gt;'), -1, '再点收起');
  /* 筛选到 older */
  const sel = tip.querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'older';
  tip.fire('change', { target: sel });
  h = body(ctx).innerHTML;
  /* 场景下拉的 option 恒含全部事件名，断言事件行标记而非标题文本 */
  assert.equal(h.indexOf('data-zu-rc-event="laf@'), -1, '筛选生效：laf 事件行消失');
  assert.ok(h.indexOf('data-zu-rc-event="older@') >= 0, 'older 事件行在场');
  /* 展开 older：证据质量 + 资源快照时间差声明（older 事件晚于资源采样） */
  const ev = body(ctx).querySelector('[data-zu-rc-event]');
  tip.fire('click', { target: ev });
  h = body(ctx).innerHTML;
  assert.ok(h.indexOf('证据质量：相关性 /') >= 0 && h.indexOf('不能自动归责') >= 0, '展开详情证据质量');
  assert.ok(h.indexOf('（仅时间相关）') >= 0, '资源快照时间差 + 仅时间相关声明');
  assert.ok(h.indexOf('晚于事件') >= 0, '时间差数值');
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-event]') });
  assert.equal(body(ctx).innerHTML.indexOf('不能自动归责'), -1, '再点收起');
});

test('诊断时间线的补页事件：差分显示「向上补页≈Npx」与推断说明（旧形状退回「首行变化」）；包装模式显示时延、成败、前后行数与触发分类', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 44000, k: 'older', w: 'win123', v: { prepend: 1, px: 240 }, q: 'estimated' });
    c.zuRcStoreEventPush({ t: NOW - 33000, k: 'older', w: 'win123', v: { firstChanged: 1 }, q: 'estimated' });   /* 旧形状：方向未知 */
    c.zuRcStoreEventPush({ t: NOW - 22000, k: 'older', w: 'win123', v: { ms: 12, ok: true, rowsBefore: 100, rowsAfter: 220 }, q: 'measured', ctx: { trigger: 'scroll', mode: 'wrapped' } });
    c.zuRcStoreEventPush({ t: NOW - 11000, k: 'older', w: 'win123', v: { ms: 30, ok: false, rowsBefore: 100, rowsAfter: null }, q: 'measured', ctx: { trigger: 'unknown', mode: 'wrapped' } });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const sel = tip.querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'older';
  tip.fire('change', { target: sel });
  let h = body(ctx).innerHTML;
  assert.ok(h.indexOf('向上补页≈240px') >= 0, '差分推断：向上补页与插入高度');
  assert.ok(h.indexOf('首行变化') >= 0, '旧形状 → 首行变化');
  assert.ok(h.indexOf('补页 12ms') >= 0 && h.indexOf('补页 30ms · 失败') >= 0, '包装模式值：时延 + 成败');
  /* 逐条展开看详情 */
  const expand = (ts) => { tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-event="older@' + (NOW - ts) + '"]') }); return body(ctx).innerHTML; };
  let d = expand(44000);
  assert.ok(d.indexOf('更早的行进入上方、锚行下移 240px') >= 0 && d.indexOf('推断，行数不可得') >= 0, '差分的口径说明：推断，不冒充因果');
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-event="older@' + (NOW - 44000) + '"]') });
  d = expand(33000);
  assert.ok(d.indexOf('只证首行变化，方向与行数不可得') >= 0, '方向未知的口径说明');
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-event="older@' + (NOW - 33000) + '"]') });
  d = expand(22000);
  assert.ok(d.indexOf('行 100→220') >= 0 && d.indexOf('滚动触发') >= 0 && d.indexOf('已返回（行数没变不等于加载成功）') >= 0, '包装成功：行数前后、触发分类、resolve ≠ 加载成功');
  assert.ok(d.indexOf('ms=12ms') >= 0, '时延');
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-event="older@' + (NOW - 22000) + '"]') });
  d = expand(11000);
  assert.ok(d.indexOf('行 100→?') >= 0 && d.indexOf('触发未知') >= 0 && d.indexOf(' · 失败') >= 0, '包装失败：缺行数显 ?、触发未知、失败');
});

test('dispose 无残留：摘壳、清监听与订阅、清定时器；可重建', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'overview', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  ctx.zuRcTipDispose();
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 0, '壳已摘除');
  assert.equal(ctx.zuRcTipIsOpen(), false);
  const dw = ctx.zuRcTipWants();   /* 跨 realm 对象逐字段比较（§7b） */
  assert.equal(dw.want, false, 'dispose 后无采样意愿');
  assert.equal(dw.details, false, 'dispose 后无明细意愿');
  /* dispose 后文档级事件与 store 通知都不再触碰已摘节点 */
  ctx.document.fire('keydown', { key: 'Escape' });
  ctx.document.fire('pointerdown', { target: ctx.document.createElement('div') });
  ctx.zuRcStoreNotify('frame');
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 0);
  /* 再 show 可重建 */
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, 'overview', '', false);
  assert.equal(ctx.zuRcTipIsOpen(), true);
  ctx.zuRcTipDispose();
});

test('转义：进程类型 / 存储 label / 窗口号等动态文本', () => {
  const ctx = load((c) => {
    const s = v2Samples();
    s['processes:electron'] = smpl({
      unit: 'count', value: 1,
      detail: { list: [{ type: '<img src=x onerror=alert(1)>', pid: 7, cpu: 1, rss: 10 * M }] }
    });
    s['storage:plugin'] = smpl({
      unit: 'bytes', value: 36 * M,
      detail: { dirs: [{ id: 'x', label: '"><script>', bytes: 1, quality: 'measured' }] }
    });
    c.sysFrame = v1Frame();
    c.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 1, s, caps: {} } });
  });
  open(ctx, 'electron');
  let h = body(ctx).innerHTML;
  assert.equal(h.indexOf('<img src=x'), -1, '进程类型不出现原始 HTML');
  assert.ok(h.indexOf('&lt;img src=x onerror=alert(1)&gt;') >= 0);
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'plugin', '', true);
  h = body(ctx).innerHTML;
  assert.equal(h.indexOf('"><script>'), -1);
  assert.ok(h.indexOf('&quot;&gt;&lt;script&gt;') >= 0, '存储 label 转义');
});

test('守卫：移动远控页不挂载、总开关关闭不打开、stale 后刷新不动', () => {
  const ctx = load();
  ctx.window.__zusageMobileMode = true;
  feed(ctx);
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal(ctx.zuRcTipIsOpen(), false, '移动模式不挂载');
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 0);
  ctx.window.__zusageMobileMode = false;
  ctx.master.on = false;
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal(ctx.zuRcTipIsOpen(), false, '资源中心总开关关闭不打开');
  ctx.master.on = true;
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal(ctx.zuRcTipIsOpen(), true);
  const b1 = ctx.document.querySelector('.zu-rc-tip').querySelector('.zu-rc-body');
  ctx.__stale = true;
  ctx.zuRcStoreNotify('frame');
  assert.equal(ctx.document.querySelector('.zu-rc-tip').querySelector('.zu-rc-body'), b1, '旧代际刷新被 stale 守卫');
  ctx.__stale = false;
  ctx.zuRcTipDispose();
});

test('设置入口（真实设置分片集成）：⚙ 复用开启链；诊断报告 → 维护子 Tab 高亮与内容一致（M-A）；resTab 裸串', () => {
  const ctx = load((c) => {
    feed(c);
    vm.runInContext(readOverlayPart('05-resmon-settings.js'), c);   /* 真实设置分片：不再伪造 data-zu-rc-sub 生产端 */
  });
  open(ctx, 'overview', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  /* 模拟 09 分片现场：gear（点击开面板）、panel、resmon 分区（真实 zuRcSetHtml 内容） */
  const gear = ctx.document.createElement('button');
  gear.className = 'zu-gear';
  ctx.document.body.appendChild(gear);
  const panel = ctx.document.createElement('div');
  panel.className = 'zusage-panel zu-settings';
  ctx.document.body.appendChild(panel);
  const nav = ctx.document.createElement('button');
  nav.className = 'zu-navitem';
  nav.setAttribute('data-sec', 'resmon');
  panel.appendChild(nav);
  const section = ctx.document.createElement('section');
  section.className = 'zu-settings-section';
  section.setAttribute('data-sec', 'resmon');
  panel.appendChild(section);
  section.innerHTML = ctx.zuRcSetHtml();   /* 分区初始构建于 display Tab（高亮/内容一致基线） */
  let gearClicks = 0, navClicks = 0;
  gear.addEventListener('click', () => { gearClicks++; panel.classList.add('open'); });
  nav.addEventListener('click', () => { navClicks++; nav.setAttribute('aria-current', 'page'); });
  const fireBtn = (sel) => tip.fire('click', { target: tip.querySelector(sel) });   /* 点击委托在壳根 */
  /* 五个子 Tab 按钮带 data-zu-rc-sub（review 11 M-A：生产端在场） */
  assert.equal(section.querySelectorAll('[data-zu-rc-sub]').length, 5, '五个子 Tab 均带 data-zu-rc-sub');
  /* ⚙：面板未开 → gear.click 打开 → 导航项点击激活 resmon 分区；不带子页 */
  fireBtn('[data-zu-rc-settings]');
  assert.equal(gearClicks, 1, 'gear.click 复用既有开启路径');
  assert.equal(navClicks, 1, '导航项激活 resmon 分区（activateSettingsSec 的委托入口）');
  assert.ok(section.querySelector('.zu-rc-body').innerHTML.indexOf('zu-rc-master') >= 0, '⚙ 落在 display Tab');
  /* 再点：面板已开不再点 gear；resmon 已激活不再点导航 */
  fireBtn('[data-zu-rc-settings]');
  assert.equal(gearClicks, 1);
  assert.equal(navClicks, 1);
  /* 诊断报告：resTab 写裸字符串（m-3），分区重渲染为维护诊断内容（高亮与内容一致，不再「点了没反应」） */
  fireBtn('[data-zu-rc-report]');
  assert.equal(ctx.localStorage.getItem('zusage3.resTab'), 'maintenance', 'resTab 裸字符串写入（不再 JSON.stringify）');
  const onTab = section.querySelector('.zu-rc-tab.zu-rc-on');
  assert.ok(onTab && onTab.getAttribute('data-zu-rc-tab') === 'maintenance', '子 Tab 高亮 = 维护诊断');
  assert.ok(section.querySelector('.zu-rc-body').innerHTML.indexOf('当前模式') >= 0, '分区内容同步为维护诊断（M-A：高亮变内容动）');
  assert.equal(section.querySelector('[data-zu-rc-page]'), null, '「诊断报告」落维护子 Tab，不直接开报告子页');
  /* 幂等：重复触发不重建、不抛错 */
  const bodyEl = section.querySelector('.zu-rc-body');
  fireBtn('[data-zu-rc-report]');
  assert.ok(section.querySelector('.zu-rc-body') === bodyEl, '状态一致时不重写分区 DOM');
  /* zuRcSetOpenSub 直达报告子页（与手点子 Tab + 子页按钮等价） */
  assert.equal(ctx.zuRcSetOpenSub('report'), true);
  assert.ok(section.querySelector('[data-zu-rc-page="report"]'), '报告子页打开');
  assert.ok(section.querySelector('.zu-rc-body').innerHTML.indexOf('本地诊断报告') >= 0);
  /* 关闭按钮 */
  fireBtn('[data-zu-rc-close]');
  assert.equal(ctx.zuRcTipIsOpen(), false);
});

test('zuRcTipWants：关闭时零采样意愿；打开时 want+details', () => {
  const ctx = load((c) => { feed(c); });
  let w = ctx.zuRcTipWants();   /* 跨 realm 对象逐字段比较（§7b） */
  assert.equal(w.want, false, '关闭时无采样意愿');
  assert.equal(w.details, false, '关闭时无明细意愿');
  open(ctx, 'electron');
  w = ctx.zuRcTipWants();
  assert.equal(w.want, true, '打开时需要采样');
  assert.equal(w.details, true, '打开时需要明细');
  ctx.zuRcTipDispose();
});

test('观测关闭：性能 Tab 明确「无数据」整页替代；总览卡片不冒 0', () => {
  const ctx = load((c) => { feed(c); });   /* extra 先于 cfg 赋值执行，observe 在 load 后改 */
  ctx.state.sysmonCfg.observe = false;
  open(ctx, 'performance');
  const h = body(ctx).innerHTML;
  assert.ok(h.indexOf('性能观测已关闭') >= 0 && h.indexOf('无数据') >= 0, '整页 warn info');
  assert.equal(h.indexOf('帧间隔 P95'), -1, '关闭时不渲染指标卡');
  open(ctx, 'overview');
  assert.ok(body(ctx).innerHTML.indexOf('>—<') >= 0, '帧卡显 — 不冒 0');
});

test('真实联动：store 视图模型直接喂 Tooltip（禁用指标列缺行、disable Tab 隐藏同源）', () => {
  const ctx = load((c) => { feed(c); });
  /* demo overview() 按 cfg.metrics 过滤行：启用除网络外全部指标 → 10 行 - 网络 = 9 行 */
  ['cpu', 'memory', 'storage', 'diskIo', 'gpu', 'temperature', 'battery', 'processes', 'uptime']
    .forEach((k) => { ctx.state.sysmonCfg.metrics[k] = true; });
  ctx.state.sysmonCfg.metrics.network = false;
  ctx.zuRcStoreNotify('cfg');
  open(ctx, 'overview');
  const h = body(ctx).innerHTML;
  assert.ok(h.indexOf('磁盘 I/O') >= 0, '打开的指标出现');
  const rows = h.split('zu-rc-rowic').length - 1;
  assert.equal(rows, 9, '10 行 - 网络 = 9 指标行（行首图标每行一个）');
  assert.equal(h.indexOf('↓2.4 MB/s'), -1, '关网络的指标不渲染');
});

/* ---------- 第三轮修复（09-tooltip MINOR 1-8 + 测试缺口 M2/M3/M4/M6） ---------- */

test('默认 Tab（不传 tab）：C 皮肤落当前范围；A/B 一律总览；范围未启用回总览（MINOR-5/M4）', () => {
  const ctx = load((c) => { feed(c); });
  ctx.state.sysmonCfg.skin = 'A';
  ctx.state.sysmonCfg.activeScope = 'system';
  assert.equal(ctx.zuRcTipDefaultTab(), 'overview', 'A 皮肤一律总览');
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor);   /* 不传 tab：走默认 Tab 规则 */
  assert.equal(ctx.ZU_RC_TIP_TAB, 'overview', 'A 皮肤 + activeScope 残留 system 不落系统 Tab');
  ctx.zuRcTipHideNow();
  ctx.state.sysmonCfg.skin = 'B';
  ctx.zuRcTipShow(anchor);
  assert.equal(ctx.ZU_RC_TIP_TAB, 'overview', 'B 皮肤一律总览');
  ctx.zuRcTipHideNow();
  ctx.state.sysmonCfg.skin = 'C';
  ctx.zuRcTipShow(anchor);
  assert.equal(ctx.ZU_RC_TIP_TAB, 'system', 'C 皮肤落当前范围');
  ctx.zuRcTipHideNow();
  ctx.state.sysmonCfg.enabledScopes = ['system'];
  ctx.state.sysmonCfg.activeScope = 'electron';
  ctx.zuRcTipShow(anchor);
  assert.equal(ctx.ZU_RC_TIP_TAB, 'overview', '当前范围未启用（Tab 不在场）回总览');
  ctx.zuRcTipDispose();
});

test('锚点脱管守卫（M6）：append 后 remove() 再 show 不开', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  anchor.remove();
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal(ctx.zuRcTipIsOpen(), false, '脱管锚不开');
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 0);
});

test('dispose 断言 document 监听表清空（M3）；年龄心跳定时器一并撤（MINOR-8）', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal((ctx.document.listeners.get('pointerdown') || []).length, 1, '外点监听在挂');
  assert.equal((ctx.document.listeners.get('pointerup') || []).length, 1, '松开监听在挂（v502 按下保活的收尾）');
  assert.equal((ctx.document.listeners.get('pointercancel') || []).length, 1, '取消监听在挂');
  assert.equal((ctx.document.listeners.get('keydown') || []).length, 1, 'Esc 监听在挂');
  /* 年龄心跳是 1s 自续约的 setTimeout（不是 setInterval：轮播分片的「零新增 interval」源码契约覆盖本区段） */
  const heart = () => [...ctx.timers.entries()].filter(([, t]) => t.ms === 1000);
  assert.equal(heart().length, 1, '年龄心跳仅打开期间存在，且只有一拍在队');
  assert.equal(ctx.__ivs.size, 0, '不使用 setInterval');
  const [beatId, beat] = heart()[0];
  ctx.zuRcTipDispose();
  assert.equal((ctx.document.listeners.get('pointerdown') || []).length, 0, 'dispose 清 pointerdown');
  assert.equal((ctx.document.listeners.get('pointerup') || []).length, 0, 'dispose 清 pointerup');
  assert.equal((ctx.document.listeners.get('pointercancel') || []).length, 0, 'dispose 清 pointercancel');
  assert.equal((ctx.document.listeners.get('keydown') || []).length, 0, 'dispose 清 keydown');
  assert.equal(heart().length, 0, 'dispose 清年龄心跳');
  ctx.timers.delete(beatId); beat.fn();   /* 浏览器语义：已出队的残留回调执行——不再触碰已摘节点，也不续约 */
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 0);
  assert.equal(heart().length, 0, 'dispose 后残留心跳不续约');
  /* 关闭路径同样清心跳 */
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal(heart().length, 1);
  ctx.zuRcTipHideNow();
  assert.equal(heart().length, 0, '关闭即停心跳');
  ctx.zuRcTipDispose();
});

test('年龄心跳驱动重渲染（MINOR-8）：数据停更后新样本仍可达；文案不变不写 DOM', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, 'system', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const b1 = tip.querySelector('.zu-rc-body');
  const beat = () => {   /* 浏览器语义：出队后执行；回调末尾续约下一拍 */
    const pending = [...ctx.timers.entries()].filter(([, t]) => t.ms === 1000);
    assert.equal(pending.length, 1, '每拍只有一拍在队');
    ctx.timers.delete(pending[0][0]); pending[0][1].fn();
  };
  beat();   /* 同数据：签名不变不重建 */
  assert.ok(tip.querySelector('.zu-rc-body') === b1, '文案没变不写 DOM（签名幂等）');
  ctx.zuRcStorePublish('cpu:system', smpl({ unit: 'percent', value: 77, sampledAt: NOW, sampleIntervalMs: 5000 }));
  beat();   /* 心跳拍把新值带上（不依赖 store 通知） */
  assert.ok(tip.querySelector('.zu-rc-body').innerHTML.indexOf('77%') >= 0, '心跳驱动重渲染');
  ctx.zuRcTipDispose();
  assert.equal([...ctx.timers.values()].filter((t) => t.ms === 1000).length, 0, 'dispose 后心跳不再续约');
});

test('观测关（MINOR-7/M2）：总览长任务卡显 —+原因不显残留计数；性能 Tab 有 started 快照仍整页 warn', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuPerfSnapshot = () => ({ started: true, at: NOW, observations: { frame: 1 }, longTask: { supported: 1, count: 7, max: 84 }, frame: { p95: 18.4 } });
  });
  ctx.state.sysmonCfg.observe = false;
  const s = v2Samples();
  s['performance:electron'] = smpl({ unit: 'ms', value: 18.4, values: { longTasks: 7 } });
  ctx.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 2, s, caps: {} } });
  open(ctx, 'overview');
  let h = body(ctx).innerHTML;
  assert.ok(h.indexOf('观测已暂停') >= 0, '长任务卡带原因');
  assert.equal(h.indexOf('>7 次<'), -1, '不显示停更前残留计数');
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'performance', '', true);
  h = body(ctx).innerHTML;
  assert.ok(h.indexOf('性能观测已关闭') >= 0 && h.indexOf('无数据') >= 0, '快照 started 但观测关：仍整页 warn（M2）');
  assert.equal(h.indexOf('帧间隔 P95'), -1, '不渲染指标卡');
  ctx.zuRcTipDispose();
});

test('Electron Tab 上行速率只渲染一次（MINOR-1）；任务耗时三列经格式化转义（MINOR-2）', () => {
  const ctx = load((c) => {
    const s = v2Samples();
    s['performance:plugin'] = smpl({
      unit: 'ms', value: 2.1,
      detail: { tasks: [{ name: 'bridgeTick', count: 120, avg: 0.3, p95: 1.2, max: 4.8 }] }
    });
    c.sysFrame = v1Frame();
    c.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 1, s, caps: {} } });
  });
  open(ctx, 'electron');
  let h = body(ctx).innerHTML;
  assert.equal(h.split('↑28 KB/s').length - 1, 1, '上行速率不重复（netSub 只保留（部分）标注）');
  assert.ok(h.indexOf('（部分）') >= 0, 'partial 标注保留');
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'plugin', '', true);
  h = body(ctx).innerHTML;
  assert.ok(h.indexOf('0.3ms') >= 0 && h.indexOf('1.2ms') >= 0 && h.indexOf('4.8ms') >= 0, 'avg/P95/max 经 zuRcFmtMs');
  ctx.zuRcTipDispose();
});

test('详情 Tab 趋势块带趋势指标选择器（MINOR-6，复用总览选择状态）', () => {
  const ctx = load((c) => { feed(c); });
  ctx.state.sysmonCfg.metrics.diskIo = true;
  ctx.state.sysmonCfg.metrics.gpu = true;
  open(ctx, 'system');
  const sel = body(ctx).querySelector('[data-zu-rc-trendmetric]');
  assert.ok(sel, '系统 Tab 趋势块有指标选择器');
  assert.ok(sel.querySelectorAll('option').some((o) => o.getAttribute('value') === 'diskIo'), '选项覆盖适用指标');
  ctx.ZU_RC_TIP_TREND = 'memory';
  ctx.zuRcTipRender(true);
  const sel2 = body(ctx).querySelector('[data-zu-rc-trendmetric]');
  assert.ok(sel2.querySelectorAll('option').some((o) => o.getAttribute('value') === 'memory' && o.getAttribute('selected') !== null), '选择状态与总览共用');
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'electron', '', true);
  assert.ok(body(ctx).querySelector('[data-zu-rc-trendmetric]'), 'Electron Tab 同样有选择器');
  ctx.zuRcTipDispose();
});

/* ---------- 采样门接缝（review 14 MAJOR-1）：真实 Tooltip 分片 × 真实 00 订阅重算切片。
 * 默认 header 布局 + 顶栏挂载时 want 恒真、订阅常驻，rc 块的 details/放宽只随 Tooltip 开关走：
 * 打开即重发 sysmon-sub（空闲窗口无人搭车也要生效），关闭即收回；sig 去重使同状态重复 show 幂等。 */
const wantSlice = sliceOverlay('function sysmonWantRecalc(force) {', '\n  var state = {');
function loadSeam(extra) {
  const ctx = load(extra);
  /* 真实 00 切片替换 load() 的空桩：函数声明覆盖 context 上的同名全局属性 */
  ctx.sysFrame = null;
  ctx.sysLevelState = {};
  ctx.sysmonSubSent = '';
  ctx.sysmonScheduleExpiry = () => { };
  ctx.persistSysmonCfg = () => { };
  ctx.zuRcWantsSamples = () => true;                        /* 顶栏挂载：订阅常驻（want 不随 Tooltip 变） */
  ctx.zuRcWantsDetails = () => ctx.zuRcTipWants().details;  /* details 只随 Tooltip 开关（门面同款接线） */
  vm.runInContext(wantSlice, ctx);
  return ctx;
}
test('采样门接缝：Tooltip 打开 → 重发 sysmon-sub（details 全 11 项）；关闭 → 收回；同状态重复 show 不多发', () => {
  const ctx = loadSeam((c) => { feed(c); });
  const subs = () => ctx.requests.filter((r) => r[0] === 'sysmon-sub');
  const anchor = ctx.document.createElement('div');
  anchor.className = 'zu-rc-root';
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  let s = subs();
  assert.equal(s.length, 1, '打开即恰好重发一次 sysmon-sub（不再靠无关渲染搭车）');
  assert.equal(s[0][1].want, true, '顶栏挂载：订阅保持');
  assert.equal(s[0][1].cfg.rc.details, true, '放宽：details=true');
  assert.equal(s[0][1].cfg.rc.metrics.join(), 'cpu,memory,storage,network,diskIo,gpu,temperature,battery,processes,uptime,performance',
    '放宽：采样覆盖全部 11 项注册指标');
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  assert.equal(subs().length, 1, '同状态重复 show 不多发（sig 去重幂等）');
  ctx.zuRcTipHideNow();
  s = subs();
  assert.equal(s.length, 2, '关闭即收回（再发一次）');
  assert.equal(s[1][1].want, true, '顶栏挂载：订阅仍在');
  assert.equal(s[1][1].cfg.rc.details, false, '收回：details=false');
  assert.equal(s[1][1].cfg.rc.metrics.join(), 'cpu,memory,storage,network', '收回：metrics 回到已启用集合');
  assert.equal(ctx.zuRcTipIsOpen(), false);
  ctx.zuRcTipDispose();
});

/* U04（case-matrix-U 缺口 2）：进程明细与任务耗时表的排序行为锁——此前无任何排序用例。 */
test('明细排序：进程表按 CPU/内存/类型三键重排；任务耗时表 P95 降序前 8 行', () => {
  const ctx = load((c) => {
    const s = v2Samples();
    /* CPU 序与内存序刻意相反、类型乱序，三键都能区分 */
    s['processes:electron'] = smpl({
      unit: 'count', value: 4,
      detail: { list: [
        { type: 'Renderer', pid: 33, cpu: 0.5, rss: 700 * M },
        { type: 'GPU Process', pid: 11, cpu: 2.5, rss: 120 * M },
        { type: 'Main', pid: 22, cpu: 1.0, rss: 300 * M },
        { type: 'Utility', pid: 44, cpu: 0.1, rss: 900 * M }
      ] }
    });
    s['performance:plugin'] = smpl({
      unit: 'ms', value: 2.1,
      detail: { tasks: Array.from({ length: 10 }, (_, i) => ({ name: 'task' + i, count: 3, avg: 1, p95: (i + 1) * 2, max: (i + 1) * 3 })) }
    });
    c.sysFrame = v1Frame();
    c.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 1, s, caps: {} } });
  });
  open(ctx, 'electron');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const pidOrder = () => [...body(ctx).innerHTML.matchAll(/<td data-label="PID">([^<]+)<\/td>/g)].map((m) => m[1]);
  assert.deepEqual(pidOrder(), ['11', '22', '33', '44'], '默认按 CPU 降序');
  const sel = body(ctx).querySelector('[data-zu-rc-sort]');
  assert.ok(sel, '进程表带排序选择器');
  sel.value = 'memory';
  tip.fire('change', { target: sel });   /* change 委托在壳根 */
  assert.deepEqual(pidOrder(), ['44', '33', '22', '11'], '按内存（工作集）降序');
  sel.value = 'type';
  tip.fire('change', { target: sel });
  assert.deepEqual(pidOrder(), ['11', '22', '33', '44'], '按类型字典序');
  /* 任务耗时表在插件 Tab：P95 降序取前 8（task9..task2），task1/task0 被截掉 */
  ctx.zuRcTipShow(ctx.document.querySelector('.zu-rc-root'), 'plugin', '', true);
  const taskNames = [...body(ctx).innerHTML.matchAll(/<td data-label="任务">([^<]+)<\/td>/g)].map((m) => m[1]);
  assert.equal(taskNames.length, 8, '任务表最多 8 行');
  assert.deepEqual(taskNames, ['task9', 'task8', 'task7', 'task6', 'task5', 'task4', 'task3', 'task2'], 'P95 降序前 8');
  ctx.zuRcTipDispose();
});
/* ---------- 用例矩阵 U 弱断言补强（case-matrix-U §5 缺口 6/8） ---------- */

/* WCAG 相对亮度与对比度：色值一律取自分片样式串（宿主变量取 fallback；
 * 浮层底色 fallback 取自 06 分片的 .tip 基类——本分片自身不声明背景）。 */
function tipRelLum(hex) {
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const f = (i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(0) + 0.7152 * f(2) + 0.0722 * f(4);
}
function tipContrast(fg, bg) {
  const a = tipRelLum(fg), b = tipRelLum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function tipAssertContrast(css, ruleRe, bg, label) {
  const m = css.match(ruleRe);
  assert.ok(m, label + '：样式串含色值');
  const ratio = tipContrast(m[1], bg);
  assert.ok(ratio >= 4.5, label + ' ' + m[1] + ' 对 ' + bg + ' 对比度 ' + ratio.toFixed(2) + ' ≥ 4.5:1（色值改动导致不足会红）');
}

test('U06 深色对比度（Tooltip）：关键前景/背景色对 WCAG ≥ 4.5:1（色值取自样式串，宿主变量取 fallback）（缺口 6）', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'overview');
  const css = ctx.document.querySelector('.zu-rc-tip').innerHTML;
  /* 浮层底色 fallback 来自 06 分片 .tip 基类（真机同一张样式表生效） */
  const base = readOverlayPart('06-instance-dom-and-styles.js');
  const bgM = unwrapTokens(base).match(/\.tip\{[^}]*background:var\(--color-tooltip,(#[0-9a-f]{6})\)/);   // Token 包装规范化
  assert.ok(bgM, '06 分片 .tip 基类含浮层背景 fallback');
  const tipBg = bgM[1];
  assert.equal(tipBg, '#171717');
  /* 标题/正文前景、kv 标签前景 × 浮层底色 */
  tipAssertContrast(css, /\.zu-rc-title\{[^}]*var\(--color-tooltip-foreground,(#[0-9a-f]{6})\)/, tipBg, 'Tooltip 标题');
  tipAssertContrast(css, /\.zu-rc-kv\{[^}]*var\(--color-tooltip-tag-foreground,(#[0-9a-f]{6})\)/, tipBg, 'Tooltip kv 标签');
  /* 警示 info：字面 #e5b94e × info 卡背景 fallback（--color-card,#222） */
  /* W2 Token 迁移（uigoal-20261130-a7f3）：允许一层可选 --zu-ui-c-* 包装，内层宿主变量与回退不变 */
  const cardBg = css.match(/\.zu-rc-info\{background:var\((?:--zu-ui-[a-z0-9-]+,)?var\(--color-card,(#[0-9a-f]{3,6})\)/);
  assert.ok(cardBg, '样式串含 info 卡背景 fallback');
  tipAssertContrast(css, /\.zu-rc-info\.warn\{[^}]*color:(#[0-9a-f]{6})\}/, cardBg[1], 'Tooltip 警示 info');
  /* foot 诊断报告按钮：字面 #82aaff × 浮层底色 */
  tipAssertContrast(css, /\.zu-rc-foot button\{[^}]*color:(#[0-9a-f]{6})/, tipBg, 'Tooltip 报告按钮');
  ctx.zuRcTipDispose();
});

test('U06 英文文案（Tooltip）：标题/七 Tab/页脚/按钮 en 快照（缺口 8）', () => {
  const ctx = load((c) => { c.state.lang = 'en'; feed(c); });
  open(ctx, 'overview');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  assert.equal(tip.getAttribute('aria-label'), 'Resources & performance', '壳 aria en（en 文案改动 → 本断言变红）');
  /* zuRcEsc 转义 &：innerHTML 里断言转义实体，锁文案 + 转义两件事 */
  assert.equal(tip.querySelector('.zu-rc-title').innerHTML, 'Resources &amp; performance', '标题 en + 转义');
  const tabs = tip.querySelectorAll('[role="tab"]');
  assert.deepEqual(tabs.map((t) => t.innerHTML), ['Overview', 'System', 'App', 'Plugin', 'Performance', 'Theme', 'Diagnostics'], '七 Tab en');
  assert.equal(tip.querySelector('[data-zu-rc-settings]').getAttribute('aria-label'), 'Resource center settings');
  assert.equal(tip.querySelector('[data-zu-rc-settings]').getAttribute('title'), 'Settings');
  assert.equal(tip.querySelector('[data-zu-rc-close]').getAttribute('title'), 'Close');
  assert.equal(tip.querySelector('[data-zu-rc-pin]').getAttribute('title'), 'Pin');
  assert.ok(tip.querySelector('.zu-rc-foot').innerHTML.indexOf('Local · 5s / 60s') >= 0, 'foot 采样节奏 en');
  assert.ok(tip.querySelector('[data-zu-rc-report]').innerHTML.indexOf('Diagnostics report') >= 0, '报告入口 en');
  const h = body(ctx).innerHTML;
  assert.ok(h.indexOf('Local resources · 3 scope(s)') >= 0, '总览标题 en');
  assert.ok(h.indexOf('Performance · host window (not repeated per scope)') >= 0, '性能区标题 en');
  ctx.zuRcTipDispose();
});

test('应用 Tab = ZCode 进程树：GPU 时间占比行、进程 I/O 物理读写标注、进程表首列「进程」与其余进程的可执行名', () => {
  const mk = (lang) => load((c) => {
    if (lang) c.state.lang = lang;
    const s = v2Samples();
    s['gpu:electron'] = smpl({ quality: 'partial', unit: 'percent', value: 28.6, coverage: 'gpu-time-share', values: { treeGpuMs: 40, allGpuMs: 100, deviceUtil: 71, procs: 1 } });
    s['diskIo:electron'] = smpl({ quality: 'partial', unit: 'bytes/s', coverage: 'process-tree', values: { read: 244 * M, write: 1.2 * M } });
    s['processes:electron'] = smpl({
      unit: 'count', value: 3, coverage: 'process-tree',
      detail: { list: [
        { type: 'Tab', service: 'ZCode Helper (Renderer)', pid: 2001, cpu: 2.1, rss: 680 * M },
        { type: 'Process', service: 'zcode-cli', pid: 2100, cpu: 1.4, rss: 300 * M, ageSec: null },
        { type: 'Process', service: 'python3.13', pid: 2101, cpu: null, rss: null, ageSec: null }
      ] }
    });
    c.sysFrame = v1Frame();
    c.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq: 1, s, caps: {} } });
  });
  let ctx = mk('');
  open(ctx, 'electron');
  let h = body(ctx).innerHTML;
  const row = (a, b) => h.slice(h.indexOf(a), h.indexOf(b));
  const gRow = row('GPU 时间占比', '运行时长 / 关联进程');
  assert.ok(gRow.indexOf('29%') >= 0 && gRow.indexOf('部分覆盖') >= 0, 'GPU 时间占比主数字 + partial 子行：' + gRow.slice(0, 200));
  assert.equal(gRow.indexOf('（部分）'), -1, '不重复标「（部分）」');
  const ioRow = row('进程 I/O', 'GPU 时间占比');
  assert.ok(ioRow.indexOf('读 244 MB/s') >= 0 && ioRow.indexOf('写 1.2 MB/s') >= 0 && ioRow.indexOf('（物理读写）') >= 0, '进程 I/O 读写 + 物理读写标注：' + ioRow.slice(0, 200));
  const tbl = row('进程明细', '窗口性能');
  assert.ok(/<th[^>]*>进程<\/th>/.test(tbl), '进程表首列表头是「进程」（列里既有 Electron 类型也有可执行名）');
  assert.ok(tbl.indexOf('zcode-cli') >= 0 && tbl.indexOf('python3.13') >= 0, '其余进程直接列可执行名基名');
  assert.equal(tbl.indexOf('Process'), -1, '不出现内部类型名 Process');
  assert.ok(tbl.indexOf('Tab（服务）') >= 0, 'Electron 行仍是类型（服务）');
  assert.ok(h.indexOf('「应用」= ZCode 整棵进程树') >= 0 && h.indexOf('GPU 时间占比 = 进程树的 GPU 时间 ÷ 全部进程 × 设备利用率') >= 0, '口径说明');
  assert.equal(h.indexOf('应用网络为可覆盖的应用层流量'), -1, '旧注记（应用层流量）退场');
  ctx.zuRcTipDispose();

  /* en */
  ctx = mk('en');
  open(ctx, 'electron');
  h = body(ctx).innerHTML;
  const tabs = [...ctx.document.querySelector('.zu-rc-tip').querySelectorAll('[role="tab"]')].map((t) => t.innerHTML);
  assert.ok(tabs.indexOf('App') >= 0 && tabs.indexOf('Electron') === -1, '页签 en = App：' + tabs.join('|'));
  assert.ok(h.indexOf('GPU time share') >= 0 && h.indexOf('Process tree memory') >= 0, 'en 新文案');
  assert.ok(h.indexOf("is the whole ZCode process tree") >= 0 && h.indexOf("cache hits don") >= 0, 'en 口径说明（撇号经 zuRcEsc 转义成实体，只断言实体两侧的原文）');
  ctx.zuRcTipDispose();
});

test('转义：视图主值（text / full）含 HTML 时同样转义', () => {
  const ctx = load((c) => { feed(c); });
  const orig = ctx.zuRcStoreView;
  ctx.zuRcStoreView = (id, scope, c) => {
    const v = orig(id, scope, c);
    return id === 'cpu' ? Object.assign({}, v, { state: 'ok', text: '<img src=x onerror=alert(1)>', full: '<img src=x onerror=alert(1)>%', cls: 'v' }) : v;
  };
  open(ctx, 'overview');
  const h = body(ctx).innerHTML;
  assert.equal(h.indexOf('<img src=x'), -1, '主值不出现原始 HTML');
  assert.ok(h.indexOf('&lt;img src=x onerror=alert(1)&gt;') >= 0, '主值按 HTML 转义');
});
/* ---------- 规则 21：年龄心跳隐藏门控（2026-11-30 最终审查） ---------- */
test('年龄心跳按规则 21 门控：文档隐藏时只续约不重渲染，切回可见后下一拍照常渲染', () => {
  let now = NOW + 60000;   // 样本已过期：脚注显示「最后样本 Ns 前」，随假时钟每拍走 1 秒
  const ctx = load((c) => { feed(c); });
  ctx.Date = class extends Date { static now() { return now; } };
  const anchor = ctx.document.createElement('div');
  ctx.document.body.appendChild(anchor);
  ctx.zuRcTipShow(anchor, 'overview', '', true);
  const beat = () => [...ctx.timers.values()].filter((t) => t.ms === 1000);
  assert.equal(beat().length, 1, 'harness sanity：心跳在队');
  const h0 = body(ctx).innerHTML;
  now += 1000; ctx.flush(1000);
  const h1 = body(ctx).innerHTML;
  assert.notEqual(h1, h0, 'harness sanity：可见时每拍都重渲染（最后样本年龄走动）');
  assert.equal(beat().length, 1, '续约');
  ctx.document.hidden = true;
  now += 1000; ctx.flush(1000);
  assert.equal(body(ctx).innerHTML, h1, '隐藏期不重渲染（固定打开的详情卡不再每秒写 DOM）');
  assert.equal(beat().length, 1, '隐藏期只续约：定时器拓扑不变');
  now += 1000; ctx.flush(1000);
  assert.equal(body(ctx).innerHTML, h1, '连续隐藏拍都不渲染');
  ctx.document.hidden = false;
  now += 1000; ctx.flush(1000);
  assert.notEqual(body(ctx).innerHTML, h1, '切回可见后下一拍照常渲染');
  ctx.zuRcTipDispose();
});

/* ---------- v501 图标尺寸兜底：.zu-rc-tip 作用域内 .zu-rc-ico / .zu-rc-rowic 必须有基础规则 ---------- */
test('tip 样式兜底图标尺寸：插件页头部与重试按钮里的 SVG 不再因漏配上下文规则被撑满整行（v501）', () => {
  const src = readOverlayPart('05-resmon-tooltip.js');
  const a = src.indexOf('var ZU_RC_TIP_STYLE');
  const b = src.indexOf('function zuRcTipMobile');
  assert.ok(a > 0 && b > a, '样式块定位失败');
  const style = src.slice(a, b);
  const baseIco = style.indexOf('.zu-rc-tip .zu-rc-ico{width:14px;height:14px;flex:none}');
  const baseRowic = style.indexOf('.zu-rc-tip .zu-rc-rowic{display:flex;align-items:center;gap:5px;min-width:0}');
  assert.ok(baseIco > 0, '缺 .zu-rc-tip .zu-rc-ico 基础尺寸——zuRcIcon 的 SVG 只有 viewBox 没有宽高，漏配上下文规则就撑满整行（v501 插件页实报）');
  assert.ok(baseRowic > 0, '缺 .zu-rc-tip .zu-rc-rowic 基础布局');
  // 基础规则必须排在上下文覆盖之前：.zu-rc-ib / .zu-rc-info 等与基础规则同为两级选择器，特异性打平靠源序取胜
  for (const later of ['.zu-rc-ib .zu-rc-ico', '.zu-rc-info .zu-rc-ico', '.zu-rc-ev .zu-rc-ico', '.zu-rc-compare .zu-rc-rowic']) {
    const at = style.indexOf(later);
    assert.ok(at > baseIco && at > baseRowic, '基础规则须先于 ' + later + ' 出现（后者靠源序覆盖基础值）');
  }
  // 插件页头部的真实落点：拼图图标走 .zu-rc-rowic，名称行带省略号（窄宽不挤压右侧徽标）
  const head = src.indexOf('zuRcIcon("puzzle")');
  assert.ok(head > 0 && src.slice(Math.max(0, head - 200), head).includes('zu-rc-rowic'), '插件页头部图标未走 .zu-rc-rowic');
  assert.ok(src.includes('ellipsis;white-space:nowrap">Token Usage Statusbar'), '插件页名称行缺省略号兜底');
});

/* ---------- 2026-11-30 按 Tab 懒订阅（总规格 §4.2）：激活 Tab 经 zuRcTipActiveTab 交给 zuRcRcBlock；
 * 切页签 / 已打开时换锚点换 Tab 都要 force 重发（00 分片的发送签名不含 rc 块，非 force 会被去重挡掉）。 */
test('zuRcTipActiveTab 与切页签 force 重发：打开返回当前 Tab、关闭按总览、切页签 sysmonWantRecalc(true)', () => {
  const calls = [];
  const ctx = load((c) => {
    feed(c);
    c.sysmonWantRecalc = (force) => calls.push(force === true);
  });
  assert.equal(ctx.zuRcTipActiveTab(), 'overview', '未打开按总览（注册表收窄退化为旧行为）');
  ctx.zuRcTipShow(ctx.document.body, 'electron', '', true);
  assert.equal(ctx.zuRcTipActiveTab(), 'electron', '打开时返回当前激活 Tab');
  assert.equal(calls[calls.length - 1], false, '打开走常规重发（cfg 签名随 details 翻转已变化）');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const target = tip.querySelector('.zu-rc-tab[data-zu-rc-tab="performance"]');
  tip.fire('click', { target });
  assert.equal(ctx.zuRcTipActiveTab(), 'performance', '切页签后激活 Tab 跟随');
  assert.equal(calls[calls.length - 1], true, '切页签必须 force 重发（rc 块变了而 cfg 签名没变）');
  const openCalls = calls.length;
  ctx.zuRcTipShow(ctx.document.body, 'diagnostics', '', true);   // 已打开：换锚点落到不同 Tab
  assert.equal(ctx.zuRcTipActiveTab(), 'diagnostics');
  assert.equal(calls.length, openCalls + 1, '已打开换锚点换 Tab：恰好再发一次');
  assert.equal(calls[calls.length - 1], true, '同样 force');
  ctx.zuRcTipHideNow();
  assert.equal(ctx.zuRcTipActiveTab(), 'overview', '关闭回到总览口径');
});

/* ---------- v559 Fastfetch 硬件传感器 Tooltip 契约 ---------- */
test('v559 系统 Tab 温度：GPU-only 标签为 GPU 温度且不含 CPU 温度；ACPI/SMC 副注与逐设备 XSS 转义', () => {
  const pushV2 = (c, seq, s) => {
    c.sysFrame = v1Frame();
    c.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq, s, caps: {} } });
  };
  /* GPU-only：绝不得出现 CPU 温度 */
  const ctxGpu = load((c) => {
    const s = v2Samples();
    s['temperature:system'] = smpl({
      quality: 'partial', unit: 'celsius', value: 46.2, coverage: 'gpu-only', source: 'fastfetch',
      values: { primaryKind: 'gpu', sensorKind: 'elevated-gpu-only', sensors: [{ name: 'RTX <img onerror=1>', c: 46.2, cpu: false, kind: 'gpu' }] },
    });
    pushV2(c, 1, s);
  });
  ctxGpu.zuRcTipShow(ctxGpu.document.body, 'system', '', true);
  const hGpu = body(ctxGpu).innerHTML;
  assert.ok(hGpu.includes('GPU 温度'), 'gpu-only 必须标为 GPU 温度');
  assert.ok(!hGpu.includes('CPU 温度'), 'gpu-only 严禁出现 CPU 温度');
  assert.ok(hGpu.includes('管理员权限下仅采集 GPU'), '提权 GPU-only 副注');
  assert.ok(hGpu.includes('RTX &lt;img onerror=1&gt;'), '设备名必须转义 XSS');
  assert.ok(!hGpu.includes('<img onerror=1>'));

  /* CPU + ACPI 副注 */
  const ctxAcpi = load((c) => {
    const s = v2Samples();
    s['temperature:system'] = smpl({
      quality: 'partial', unit: 'celsius', value: 58.4, coverage: 'cpu+gpu', source: 'fastfetch',
      values: { primaryKind: 'cpu', sensorKind: 'acpi-or-unknown', sensors: [{ name: 'CPU', c: 58.4, cpu: true, kind: 'cpu' }, { name: 'GPU 1', c: 44.1, cpu: false, kind: 'gpu' }] },
    });
    pushV2(c, 1, s);
  });
  ctxAcpi.zuRcTipShow(ctxAcpi.document.body, 'system', '', true);
  const hAcpi = body(ctxAcpi).innerHTML;
  assert.ok(hAcpi.includes('CPU 温度'));
  assert.ok(hAcpi.includes('Fastfetch 报告值（可能为 ACPI 温区）'), 'ACPI 副注');
  assert.ok(hAcpi.includes('58°C') && hAcpi.includes('44°C'), '逐设备明细行与主行统一取整');

  /* macOS SMC 副注 */
  const ctxSmc = load((c) => {
    const s = v2Samples();
    s['temperature:system'] = smpl({
      unit: 'celsius', value: 51.0, coverage: 'cpu-only', source: 'fastfetch',
      values: { primaryKind: 'cpu', sensorKind: 'smc', sensors: [{ name: 'CPU', c: 51.0, cpu: true, kind: 'cpu' }] },
    });
    pushV2(c, 1, s);
  });
  ctxSmc.zuRcTipShow(ctxSmc.document.body, 'system', '', true);
  assert.ok(body(ctxSmc).innerHTML.includes('聚合读数，非逐核心'), 'SMC 副注');
});

test('v559 系统 Tab 温度引导：未安装按钮只跳设置滚动聚焦、绝不发 install；旧 loader/移动端隐藏；无传感器给重新检测', () => {
  let scrolled = false, focused = false, openedSub = '';
  const fakeCard = { scrollIntoView: () => { scrolled = true; }, focus: () => { focused = true; } };
  const fakeNav = { hasAttribute: () => true, focus: () => { } };
  const fakePanel = { querySelector: (sel) => (sel === '[data-zu-rc-ff-card]' ? fakeCard : sel.includes('data-sec="resmon"') ? fakeNav : null) };
  const pushV2 = (c, seq, s) => {
    c.sysFrame = v1Frame();
    c.zuRcStoreOnFrame({ ts: NOW, v2: { v: 2, gen: 1, seq, s, caps: {} } });
  };
  const ctx = load((c) => {
    const s = v2Samples();
    s['temperature:system'] = smpl({ state: 'unavailable', reason: 'fastfetch-not-installed', unit: 'celsius', value: null, source: 'none' });
    pushV2(c, 1, s);
    c.zuRcSetOpenSub = (sub) => { openedSub = sub; return true; };
    const origQs = c.document.querySelector.bind(c.document);
    c.document.querySelector = (sel) => (sel === '.zusage-panel.zu-settings.open' ? fakePanel : origQs(sel));
  });
  ctx.zuRcTipShow(ctx.document.body, 'system', '', true);
  const h = body(ctx).innerHTML;
  assert.ok(h.includes('温度') && !h.includes('CPU 温度'), '非 ok 态显示通用标签「温度」');
  /* R2-M2 & M6：fastfetch + no-sensor 使用准确文案（不含「不装工具」），.zu-rc-rb 为 inline-flex 不折行 */
  const ctxNs = load((c) => {
    const s = v2Samples();
    s['temperature:system'] = smpl({ state: 'unavailable', reason: 'no-sensor', unit: 'celsius', value: null, source: 'fastfetch' });
    pushV2(c, 1, s);
  });
  ctxNs.zuRcTipShow(ctxNs.document.body, 'system', '', true);
  const hNs = body(ctxNs).innerHTML;
  const tempKv = (hNs.match(/<div class="zu-rc-kv"><span>温度<\/span><b[^>]*>[\s\S]*?<\/b><\/div>/) || [''])[0];
  assert.ok(tempKv.includes('硬件未提供可读温度传感器（不提权）'), 'fastfetch+no-sensor 显示准确文案');
  assert.ok(!tempKv.includes('不装工具'), 'fastfetch+no-sensor 温度行不得出现「不装工具」');
  assert.ok(tempKv.includes('data-zu-rc-ff-test'), 'fastfetch+no-sensor 提供重新检测按钮');
  assert.ok(ctxNs.ZU_RC_TIP_STYLE.includes('.zu-rc-rb{display:inline-flex;align-items:center;gap:3px;white-space:nowrap;'), '.zu-rc-rb 图标与文字同行不折行');
  assert.ok(h.includes('data-zu-rc-ff-setup') && h.includes('安装传感器组件'));
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const setupBtn = tip.querySelector('[data-zu-rc-ff-setup]');
  tip.fire('click', { target: setupBtn });
  assert.equal(openedSub, 'resources', '点击引导打开 resources 子页');
  assert.equal(scrolled, true, '滚动到 Fastfetch 卡片');
  assert.equal(focused, true, '聚焦到 Fastfetch 卡片');
  assert.equal(ctx.requests.some((r) => String(r[0]).includes('install')), false, 'Tooltip 引导按钮绝不发任何 install 请求');

  /* 旧 loader：不显示安装按钮，展示重启提示 */
  ctx.zuRcFfIsRestartRequired = () => true;
  ctx.zuRcTipRender(true, true);
  const hOld = body(ctx).innerHTML;
  assert.ok(!hOld.includes('data-zu-rc-ff-setup'), '旧 loader 不显示安装按钮');
  assert.ok(hOld.includes('请完全重启 ZCode'));

  /* 移动端：不显示安装按钮 */
  ctx.zuRcFfIsRestartRequired = () => false;
  ctx.window.__zusageMobileMode = true;
  const hMob = ctx.zuRcTipSystem();
  assert.ok(!hMob.includes('data-zu-rc-ff-setup'), '移动端不显示安装按钮');
  ctx.window.__zusageMobileMode = false;

  /* 已安装无读数（no-sensor + source=fastfetch）：提供重新检测，点击发 resmon-fastfetch-test */
  const s2 = v2Samples();
  s2['temperature:system'] = smpl({ state: 'unavailable', reason: 'no-sensor', unit: 'celsius', value: null, source: 'fastfetch' });
  pushV2(ctx, 2, s2);
  ctx.zuRcTipRender(true, true);
  const hNo = body(ctx).innerHTML;
  assert.ok(hNo.includes('data-zu-rc-ff-test') && hNo.includes('重新检测'));
  assert.ok(!hNo.includes('data-zu-rc-ff-setup'));
  const testBtn = tip.querySelector('[data-zu-rc-ff-test]');
  tip.fire('click', { target: testBtn });
  assert.ok(ctx.requests.some((r) => r[0] === 'resmon-fastfetch-test'), '重新检测发 resmon-fastfetch-test');
});

/* ---------- 诊断列表滚动冻结 / 吸顶控制头 / 原地增量更新 / 焦点防抢滚（v703） ---------- */
test('诊断时间线滚动浏览冻结（AC1/AC2/AC4）：下滚锁住当前已渲染快照、后台刷新不重建 body 且原地更新新事件数、回顶自动恢复', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'collect' } });
    c.zuRcStoreEventPush({ t: NOW - 40000, k: 'laf', w: 'win123', v: { ms: 65 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'longtask', w: 'win123', v: { ms: 72 }, q: 'measured' });
  });
  open(ctx, 'diagnostics', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const b1 = body(ctx);
  assert.ok(b1.classList.contains('zu-rc-body-diag'), '诊断页 body 带 zu-rc-body-diag 类便于吸顶头贴顶');
  assert.ok(b1.querySelector('[data-zu-rc-diag-head]'), '吸顶控制头存在');
  /* v728：相邻的长帧与长任务合并为一行——列表按「显示单元」计（单条或合并行各计 1），3 条事件 = 2 个单元 */
  const unitsOf = (root) => [...root.querySelectorAll('[data-zu-rc-event],[data-zu-rc-evgroup]')].map((el) => el.getAttribute('data-zu-rc-event') || el.getAttribute('data-zu-rc-evgroup'));
  assert.deepEqual(unitsOf(b1), ['g:laf@' + (NOW - 40000), 'task@' + (NOW - 50000)], '初始渲染 3 条事件（长帧+长任务合并）= 2 个显示单元');
  /* AC2：新事件 E4 先入 store 但尚未渲染到 DOM，此时用户开始向下滚动 */
  ctx.zuRcStoreEventPush({ t: NOW - 20000, k: 'laf', w: 'win123', v: { ms: 99 }, q: 'measured' });
  b1.scrollTop = 120;
  tip.fire('scroll', { target: b1 });
  assert.equal(body(ctx), b1, '触发滚动冻结不重建 body');
  /* 随后再到达 2 条新事件，并触发 1s 心跳与 store 刷新 */
  ctx.zuRcStoreEventPush({ t: NOW - 15000, k: 'task', w: 'win123', v: { ms: 55 }, q: 'measured', ctx: { name: 'ipc' } });
  ctx.zuRcStoreEventPush({ t: NOW - 10000, k: 'laf', w: 'win123', v: { ms: 120 }, q: 'measured' });
  ctx.flush(1000);
  ctx.zuRcStoreNotify('frame');
  /* AC1：body 节点未销毁重建、scrollTop 保留、列表行仍停留在滚动前已渲染的 3 条，未被新事件下推 */
  assert.equal(body(ctx), b1, '冻结态后台刷新不重写 body DOM');
  assert.equal(b1.scrollTop, 120, 'scrollTop 不被扰动');
  const keys = unitsOf(b1);
  assert.deepEqual(keys, ['g:laf@' + (NOW - 40000), 'task@' + (NOW - 50000)],
    '冻结锁住滚动前已渲染的 3 条（连同尚未渲染的 E4 一并计入待查看）');
  const info = b1.querySelector('[data-zu-rc-diag-info]');
  assert.ok(info && info.innerHTML.includes('+3 条新事件'), '状态条原地更新待查看新事件数（含未渲染的 E4）：' + (info && info.innerHTML));
  const resumeBtn = b1.querySelector('[data-zu-rc-diag-resume]');
  assert.ok(resumeBtn && !resumeBtn.hasAttribute('hidden'), '冻结态显示一键恢复/回顶按钮');
  /* AC4：滚回顶部（scrollTop=0）自动解除冻结并拉入全部 6 条事件 */
  b1.scrollTop = 0;
  tip.fire('scroll', { target: b1 });
  const b2 = body(ctx);
  assert.deepEqual(unitsOf(b2), ['laf@' + (NOW - 10000), 'task@' + (NOW - 15000), 'g:laf@' + (NOW - 40000), 'task@' + (NOW - 50000)],
    '滚回顶部自动解冻并渲染全部新事件（6 条 = 4 个显示单元）');
  tip.fire('click', { target: b2.querySelector('[data-zu-rc-evgroup]') });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 6, '展开合并行后 6 条事件逐条可见');
  assert.ok(b2.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('本窗口 · 匿名会话 · 本地样本'), '恢复默认副注');
  assert.equal(b2.querySelector('[data-zu-rc-diag-resume]').hasAttribute('hidden'), true, '实时态隐藏恢复按钮');
  ctx.zuRcTipDispose();
});

test('诊断时间线未发 scroll 事件仅靠 scrollTop>4（后台拍兜底）同样冻结且不重建 body', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 20000, k: 'task', w: 'win123', v: { ms: 40 }, q: 'measured', ctx: { name: 'track' } });
  });
  open(ctx, 'diagnostics', '', true);
  const b1 = body(ctx);
  b1.scrollTop = 90;   /* 直接设置 scrollTop 而不派发 scroll 事件 */
  ctx.zuRcStoreEventPush({ t: NOW - 10000, k: 'laf', w: 'win123', v: { ms: 88 }, q: 'measured' });
  ctx.zuRcTipRefresh();
  assert.equal(body(ctx), b1, '后台刷新检测到 scrollTop>4 即冻结且不销毁 body');
  assert.equal(b1.querySelectorAll('[data-zu-rc-event]').length, 2, '新事件不插入当前列表');
  assert.ok(b1.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+1 条新事件'), '状态条原地标 +1');
  ctx.zuRcTipDispose();
});

test('诊断时间线展开详情即冻结（AC5）、焦点恢复传 preventScroll（AC7）、收起回顶自动恢复实时', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 80 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 20000, k: 'task', w: 'win123', v: { ms: 45 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctx, 'diagnostics', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  /* 顶部（scrollTop=0）展开一条事件：此时即便 store 已有一条未渲染的新事件也不应跳入 */
  ctx.zuRcStoreEventPush({ t: NOW - 15000, k: 'longtask', w: 'win123', v: { ms: 90 }, q: 'measured' });
  const rowBtn = body(ctx).querySelector('[data-zu-rc-event="laf@' + (NOW - 30000) + '"]');
  rowBtn.focus();
  tip.fire('click', { target: rowBtn });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 2, '展开瞬间锁住已渲染的 2 条，不把正点的条目顶走');
  assert.ok(ctx.document.activeElement && ctx.document.activeElement._lastFocusOpts && ctx.document.activeElement._lastFocusOpts.preventScroll === true,
    '焦点恢复带 preventScroll: true，不劫持滚动位置');
  /* 展开期间又到新事件 + 心跳刷新：body 不重建、详情保留、计数递增 */
  const bExp = body(ctx);
  ctx.zuRcStoreEventPush({ t: NOW - 10000, k: 'laf', w: 'win123', v: { ms: 110 }, q: 'measured' });
  ctx.flush(1000);
  assert.equal(body(ctx), bExp, '展开查看期间后台刷新不重建 body');
  assert.ok(bExp.innerHTML.includes('证据质量：相关性 /'), '展开详情稳定在场');
  assert.ok(bExp.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+2 条新事件'), '计数包含未渲染+新到共 2 条');
  /* 再点收起（此时 scrollTop=0 且未手动暂停）：自动解冻并显示全部 4 条 */
  tip.fire('click', { target: bExp.querySelector('[data-zu-rc-event="laf@' + (NOW - 30000) + '"]') });
  /* v728：新到的长任务与长帧相邻 → 合并为一行；4 条事件 = 3 个显示单元 */
  const bLive = body(ctx);
  assert.deepEqual([...bLive.querySelectorAll('[data-zu-rc-event],[data-zu-rc-evgroup]')].map((el) => el.getAttribute('data-zu-rc-event') || el.getAttribute('data-zu-rc-evgroup')),
    ['g:longtask@' + (NOW - 15000), 'task@' + (NOW - 20000), 'laf@' + (NOW - 30000)], '顶部收起详情后恢复实时，拉入 4 条');
  assert.equal(bLive.querySelector('[data-zu-rc-evgroup] .zu-rc-evn').innerHTML, '长任务 ×1 · 长帧 ×1', '合并行计入两条新事件');
  ctx.zuRcTipDispose();
});

test('诊断时间线手动暂停/恢复（AC6）、一键回到顶部、场景筛选（AC8）、环溢出计数（AC3）', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 40000, k: 'laf', w: 'win123', v: { ms: 70 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'task', w: 'win123', v: { ms: 30 }, q: 'measured', ctx: { name: 'collect' } });
  });
  open(ctx, 'diagnostics', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  /* 手动点击暂停：scrollTop=0 滚回顶部也不自动解冻 */
  const pauseBtn = body(ctx).querySelector('[data-zu-rc-diag-pause]');
  assert.ok(pauseBtn && pauseBtn.getAttribute('aria-pressed') === 'false', '初始未暂停');
  tip.fire('click', { target: pauseBtn });
  const bPaused = body(ctx);
  assert.equal(bPaused.querySelector('[data-zu-rc-diag-pause]').getAttribute('aria-pressed'), 'true', '手动暂停后 aria-pressed=true');
  /* 推送 205 条事件触发 200 条环形队列溢出（AC3） */
  for (let i = 0; i < 205; i++) {
    ctx.zuRcStoreEventPush({ t: NOW - 25000 + i * 10, k: i % 5 === 0 ? 'laf' : 'task', w: 'win123', v: { ms: 55 }, q: 'measured' });
  }
  ctx.flush(1000);
  assert.equal(body(ctx), bPaused, '环溢出期间冻结 body 不销毁');
  assert.equal(bPaused.querySelectorAll('[data-zu-rc-event]').length, 2, '环溢出后用户正在看的原始 2 条仍完整保留');
  assert.ok(bPaused.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+205 条新事件'), '环溢出后待查看计数仍精确为 +205');
  /* 手动暂停时切换场景筛选（AC8）：保留冻结快照并按新场景过滤 */
  const sel = bPaused.querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'laf';
  tip.fire('change', { target: sel });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 1, '手动暂停下切筛选仍作用于冻结快照（仅 1 条旧 laf）');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+40+ 条新事件'),
    '环溢出切筛选后精确报下界 +40+（200 条残环里 i=5..204 共 40 条 laf）：' + body(ctx).querySelector('[data-zu-rc-diag-info]').innerHTML);
  assert.ok(body(ctx).querySelector('[data-zu-rc-diag-resume]').innerHTML.includes('<svg'), '待查看新事件时恢复按钮带向上箭头图标');
  /* 手动暂停下先下滚（立起 SCROLL_PIN）再滚回顶部（真走 wasPin=true 分支）：仍不误解冻 */
  const bManScroll = body(ctx);
  bManScroll.scrollTop = 120;
  tip.fire('scroll', { target: bManScroll });
  bManScroll.scrollTop = 0;
  tip.fire('scroll', { target: bManScroll });
  assert.equal(body(ctx), bManScroll, '手动暂停回顶不重建 body');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 1, '手动暂停回顶（wasPin=true）不误解冻');
  /* 点击一键恢复/查看最新（AC6）：解除手动暂停、回顶、拉入最新事件；焦点在隐藏后的恢复按钮时回落到暂停按钮 */
  const resBtn = body(ctx).querySelector('[data-zu-rc-diag-resume]');
  resBtn.focus();
  tip.fire('click', { target: resBtn });
  assert.equal(body(ctx).querySelector('[data-zu-rc-diag-pause]').getAttribute('aria-pressed'), 'false', '恢复实时后按钮复位');
  assert.equal(ctx.document.activeElement, body(ctx).querySelector('[data-zu-rc-diag-pause]'), '隐藏后的恢复按钮焦点安全回落到暂停按钮');
  /* v728：laf 筛选下 40 条长帧相邻 → 合并为一行；恢复实时后它们全部在场（合并行计数 = 40） */
  const bLiveLaf = body(ctx);
  assert.equal(bLiveLaf.querySelectorAll('[data-zu-rc-event]').length, 0, 'laf 筛选下没有单行长帧（全部并入合并行）');
  assert.equal(bLiveLaf.querySelectorAll('[data-zu-rc-evgroup]').length, 1, '恰一个合并行');
  assert.equal(bLiveLaf.querySelector('[data-zu-rc-evgroup] .zu-rc-evn').innerHTML, '长帧 ×40', '恢复实时后拉入全部 40 条 laf 事件');
  tip.fire('click', { target: bLiveLaf.querySelector('[data-zu-rc-evgroup]') });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 40, '展开后 40 条 laf 事件逐条可见');
  ctx.zuRcTipDispose();
});

test('对抗审查回归（M1/m1/pressing/anchorOffset/0新事件回顶）：focusField 中止不污染 LAST、选字冻结一键真恢复、按压防吞、展开行锚定补偿', () => {
  /* M1：焦点在筛选下拉框内 → 后台心跳带新事件但被 focusField 中止 → 紧接着下滚，冻结必须锁到 DOM 上原有 2 条 */
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 40000, k: 'laf', w: 'win123', v: { ms: 70 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'task', w: 'win123', v: { ms: 30 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctx, 'diagnostics', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const b0 = body(ctx);
  const sel = b0.querySelector('[data-zu-rc-diagfilter]');
  sel.focus();
  ctx.zuRcStoreEventPush({ t: NOW - 20000, k: 'longtask', w: 'win123', v: { ms: 90 }, q: 'measured' });
  ctx.flush(1000);   /* focusField 守卫中止写 DOM：DOM 仍是 2 条，STAGE 必须被丢弃、LAST 保持 2 条 */
  assert.equal(body(ctx), b0, 'focusField 中止不重建 body');
  assert.equal(b0.querySelectorAll('[data-zu-rc-event]').length, 2, 'DOM 仍只有 2 条');
  b0.scrollTop = 100;
  tip.fire('scroll', { target: b0 });
  assert.ok(b0.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+1 条新事件'),
    'M1：中止后下滚冻结锁住真实 DOM 的 2 条，未渲染的 1 条如实计为 +1：' + b0.querySelector('[data-zu-rc-diag-info]').innerHTML);
  /* 展开其中一行：应只渲染冻结的 2 条，不得把未渲染的第 3 条突入顶部 */
  ctx.document.activeElement = null;
  tip.fire('click', { target: b0.querySelector('[data-zu-rc-event="laf@' + (NOW - 40000) + '"]') });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 2, 'M1：冻结态展开行不突入未渲染事件');
  ctx.zuRcTipDispose();

  /* 0 新事件回顶（pend.total===0）：原地恢复默认副注，不重建 body */
  const ctx0 = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
  });
  open(ctx0, 'diagnostics', '', true);
  const tip0 = ctx0.document.querySelector('.zu-rc-tip');
  const bZero = body(ctx0);
  bZero.scrollTop = 80;
  tip0.fire('scroll', { target: bZero });
  assert.ok(bZero.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('浏览中已暂停刷新'), '下滚 0 新事件显示浏览中已暂停');
  bZero.scrollTop = 0;
  tip0.fire('scroll', { target: bZero });
  assert.equal(body(ctx0), bZero, '0 新事件回顶原地恢复不销毁 body');
  assert.ok(bZero.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('本窗口 · 匿名会话 · 本地样本'), '恢复默认副注');
  assert.equal(bZero.querySelector('[data-zu-rc-diag-resume]').hasAttribute('hidden'), true, '恢复按钮隐藏');
  assert.equal(bZero.querySelector('[data-zu-rc-diag-info]').getAttribute('aria-live'), 'polite', '状态条带 aria-live=polite');
  ctx0.zuRcTipDispose();

  /* m1：顶部选字单独触发冻结 → 点「恢复」按钮一步真正恢复（不反转为手动暂停） */
  const ctxSel = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 75 }, q: 'measured' });
  });
  open(ctxSel, 'diagnostics', '', true);
  const tipSel = ctxSel.document.querySelector('.zu-rc-tip');
  const bSel = body(ctxSel);
  const rowInBody = bSel.querySelector('[data-zu-rc-event]');
  let selActive = true;
  ctxSel.window.getSelection = () => (selActive
    ? { isCollapsed: false, anchorNode: rowInBody, focusNode: rowInBody, toString: () => '75ms' }
    : { isCollapsed: true, anchorNode: null, focusNode: null, toString: () => '' });
  ctxSel.zuRcStoreEventPush({ t: NOW - 10000, k: 'task', w: 'win123', v: { ms: 40 }, q: 'measured' });
  ctxSel.flush(1000);
  assert.equal(body(ctxSel), bSel, '选字期间心跳不销毁 body');
  assert.equal(bSel.querySelector('[data-zu-rc-diag-pause]').getAttribute('aria-pressed'), 'true', '选字冻结同步按钮为恢复态');
  selActive = false;
  tipSel.fire('click', { target: bSel.querySelector('[data-zu-rc-diag-pause]') });
  assert.equal(body(ctxSel).querySelector('[data-zu-rc-diag-pause]').getAttribute('aria-pressed'), 'false', 'm1：选字冻结态点恢复一次即恢复实时，不反向进入手动暂停');
  assert.equal(body(ctxSel).querySelectorAll('[data-zu-rc-event]').length, 2, '恢复后拉入 2 条事件');
  ctxSel.zuRcTipDispose();

  /* pressing：列表体 pointerdown 后 1500ms 内心跳不销毁 body（防点击被吞），click 后清按压窗 */
  const ctxPr = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 70 }, q: 'measured' });
  });
  open(ctxPr, 'diagnostics', '', true);
  const tipPr = ctxPr.document.querySelector('.zu-rc-tip');
  const bPr = body(ctxPr);
  const targetRow = bPr.querySelector('[data-zu-rc-event]');
  tipPr.fire('pointerdown', { target: targetRow });
  ctxPr.zuRcStoreEventPush({ t: NOW - 10000, k: 'task', w: 'win123', v: { ms: 50 }, q: 'measured' });
  ctxPr.flush(1000);
  assert.equal(body(ctxPr), bPr, 'pointerdown 按压窗内后台心跳不销毁 body');
  ctxPr.zuRcTipDispose();

  /* anchorOffset 补偿：展开上方行后点击下方行（上方详情收起导致下方行上移 70px），scrollTop 补偿 -70px 保持点击行视觉原位 */
  const ctxAn = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 40000, k: 'laf', w: 'win123', v: { ms: 70 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'task', w: 'win123', v: { ms: 50 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctxAn, 'diagnostics', '', true);
  const tipAn = ctxAn.document.querySelector('.zu-rc-tip');
  /* 先展开上方的 task（最新在最上） */
  const upperKey = 'task@' + (NOW - 30000);
  const lowerKey = 'laf@' + (NOW - 40000);
  tipAn.fire('click', { target: body(ctxAn).querySelector('[data-zu-rc-event="' + upperKey + '"]') });
  const bBefore = body(ctxAn);
  bBefore.scrollTop = 180;
  /* 模拟几何：旧树中 body top=100、lower 行因上方展开而落在 top=240（偏移 140）；
   * 新树中上方收起后，以 scrollTop=180 渲染时 lower 行落到 top=170（偏移 70，delta=-70） */
  bBefore._rect = { top: 100, bottom: 500, left: 0, right: 450, width: 450, height: 400 };
  const lowerBtnBefore = bBefore.querySelector('[data-zu-rc-event="' + lowerKey + '"]');
  lowerBtnBefore._rect = { top: 240, bottom: 280, left: 0, right: 450, width: 450, height: 40 };
  const origInnerSet = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(tipAn), 'innerHTML').set;
  Object.defineProperty(tipAn, 'innerHTML', {
    configurable: true,
    get() { return Object.getOwnPropertyDescriptor(Object.getPrototypeOf(tipAn), 'innerHTML').get.call(this); },
    set(v) {
      origInnerSet.call(this, v);
      const nb = this.querySelector('.zu-rc-body');
      if (nb) {
        nb._rect = { top: 100, bottom: 500, left: 0, right: 450, width: 450, height: 400 };
        const lb = nb.querySelector('[data-zu-rc-event="' + lowerKey + '"]');
        if (lb) lb._rect = { top: 170, bottom: 210, left: 0, right: 450, width: 450, height: 40 };
      }
    }
  });
  tipAn.fire('click', { target: lowerBtnBefore });
  assert.equal(body(ctxAn).scrollTop, 110, 'anchorOffset 补偿 scrollTop（180 + (70 - 140) = 110），点击行视觉不跳动');
  ctxAn.zuRcTipDispose();
});

test('诊断时间线筛选下按场景精确统计新事件 + 非手动冻结切筛选释放快照（AC8）+ 切 Tab/关闭/dispose 清理（AC9）+ 英文文案', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 40000, k: 'laf', w: 'win123', v: { ms: 70 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'task', w: 'win123', v: { ms: 30 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctx, 'diagnostics', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  /* 先筛选到 laf，再下滚冻结 */
  const sel = body(ctx).querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'laf';
  tip.fire('change', { target: sel });
  const b1 = body(ctx);
  b1.scrollTop = 80;
  tip.fire('scroll', { target: b1 });
  /* 推送 2 条 task + 1 条 laf：只应显示 +1 条匹配新事件 */
  ctx.zuRcStoreEventPush({ t: NOW - 20000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured' });
  ctx.zuRcStoreEventPush({ t: NOW - 19000, k: 'task', w: 'win123', v: { ms: 25 }, q: 'measured' });
  ctx.zuRcStoreEventPush({ t: NOW - 18000, k: 'laf', w: 'win123', v: { ms: 90 }, q: 'measured' });
  ctx.flush(1000);
  assert.ok(b1.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+1 条新事件'), '筛选 laf 时仅计入匹配的 1 条新事件');
  /* 非手动冻结下切换筛选回 all：释放冻结快照并回到顶部渲染全部 5 条 */
  const sel2 = b1.querySelector('[data-zu-rc-diagfilter]');
  sel2.value = 'all';
  tip.fire('change', { target: sel2 });
  assert.equal(body(ctx).scrollTop, 0, '切筛选回到顶部');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 5, '非手动冻结切筛选释放快照');
  /* 下滚冻结后再点图钉 📌：冻结列表与滚动位置保留 */
  const bPin = body(ctx);
  bPin.scrollTop = 140;
  tip.fire('scroll', { target: bPin });
  ctx.zuRcStoreEventPush({ t: NOW - 12000, k: 'laf', w: 'win123', v: { ms: 95 }, q: 'measured' });
  tip.fire('click', { target: tip.querySelector('[data-zu-rc-pin]') });
  assert.equal(body(ctx).scrollTop, 140, '点图钉保留滚动位置');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 5, '点图钉不丢失冻结快照');
  /* 切到其他 Tab 再切回诊断：冻结状态清零，渲染最新 6 条（AC9） */
  tip.fire('click', { target: tip.querySelector('[data-zu-rc-tab="overview"]') });
  tip.fire('click', { target: tip.querySelector('[data-zu-rc-tab="diagnostics"]') });
  /* v728：相邻的两条长帧（-18000 / -12000）合并为一行，6 条事件 = 5 个显示单元 */
  const bTab = body(ctx);
  assert.equal(bTab.querySelectorAll('[data-zu-rc-event],[data-zu-rc-evgroup]').length, 5, '切 Tab 清冻结，切回看到最新 6 条（5 个显示单元）');
  assert.equal(bTab.querySelector('[data-zu-rc-evgroup] .zu-rc-evn').innerHTML, '长帧 ×2', '两条相邻长帧合并');
  /* 英文文案检查 */
  ctx.state.lang = 'en';
  ctx.zuRcTipRender(true, true);
  const bEn = body(ctx);
  assert.ok(bEn.querySelector('[data-zu-rc-diag-pause]').innerHTML.includes('Pause'), 'en Pause button');
  bEn.scrollTop = 80;
  tip.fire('scroll', { target: bEn });
  ctx.zuRcStoreEventPush({ t: NOW - 5000, k: 'laf', w: 'win123', v: { ms: 85 }, q: 'measured' });
  ctx.flush(1000);
  assert.ok(bEn.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+1 new'), 'en pending count');
  assert.ok(bEn.querySelector('[data-zu-rc-diag-resume]').innerHTML.includes('Latest'), 'en resume button');
  /* dispose 清监听与状态 */
  assert.equal((tip.listeners.get('scroll') || []).length, 1, 'scroll 监听在挂');
  assert.equal((tip.listeners.get('pointerdown') || []).length, 1, 'pointerdown 监听在挂');
  ctx.zuRcTipDispose();
  assert.equal((tip.listeners.get('scroll') || []).length, 0, 'dispose 清 scroll 监听');
  assert.equal((tip.listeners.get('pointerdown') || []).length, 0, 'dispose 清 pointerdown 监听');
});

/* ---------- v502 按下保活：tip 内按下到松开之间后台刷新不重建（specs/resource-center-ui.md §G） ---------- */
/* 2026-11-30 夹具全量 S20 偶发红：真实点击按住 40ms 的窗口里正好落了一次后台重渲染（「应用」页的运行时长每秒变一次，
 * 等于每秒整体重建一次），按下的页签按钮被换掉、mouseup 落在新节点上，click 不派发，页签切不过去。
 * 无头夹具对照试验：按住 1200ms 时 4 次里 1 次——松开时按下的按钮已不在文档、click 事件 0 次。 */
const elFrame = (v, seq) => { const s = v2Samples(); s['cpu:electron'] = smpl({ unit: 'percent', value: v, values: { procs: 7, evP95Ms: 6.8 } }); return { ts: NOW, v2: { v: 2, gen: 1, seq, s, caps: {} } }; };
const relTimers = (ctx) => [...ctx.timers.entries()].filter(([, t]) => t.ms === 0);

test('按下保活（v502）：tip 内按下到松开之间，帧 / store 通知 / 心跳都不重建；松开后的下一拍才补上', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'electron', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  /* 对照：没在按下时，同一帧照常重建 */
  const b1 = body(ctx);
  ctx.zuRcStoreOnFrame(elFrame(55, 2));
  assert.notEqual(body(ctx), b1, '没按下：帧到了照常重建');
  assert.ok(body(ctx).innerHTML.indexOf('55%') >= 0, '对照帧的新值已渲染');
  /* 按下：记下时刻，压住后台刷新 */
  const tab = tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]');
  ctx.document.fire('pointerdown', { target: tab });
  assert.ok(ctx.ZU_RC_TIP_PRESS > 0, 'tip 内按下记下时刻');
  assert.equal(ctx.zuRcTipIsOpen(), true, 'tip 内按下不关');
  const b2 = body(ctx);
  ctx.zuRcStoreOnFrame(elFrame(61, 3));   /* 帧到了：store 同步通知订阅者 */
  ctx.zuRcStoreNotify('frame');
  ctx.zuRcTipRefresh();                   /* 心跳走的同一入口 */
  assert.equal(body(ctx), b2, '按住期间后台刷新不重建');
  assert.ok(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]') === tab, '按下的页签按钮没被换掉');
  assert.ok(body(ctx).innerHTML.indexOf('61%') < 0, '压下的刷新没有漏出来');
  assert.equal(relTimers(ctx).length, 0, '按住期间不排补刷新');
  /* 松开：补刷新排到下一拍（click 紧随 mouseup，这一拍必须排在它后面），不是就地重建 */
  ctx.document.fire('pointerup', { target: tab });
  assert.equal(ctx.ZU_RC_TIP_PRESS, 0, '松开即清按下标记');
  assert.equal(body(ctx), b2, '松开当下不就地重建');
  assert.equal(relTimers(ctx).length, 1, '补刷新排在下一拍');
  ctx.flush(0);
  assert.notEqual(body(ctx), b2, '下一拍补上');
  assert.ok(body(ctx).innerHTML.indexOf('61%') >= 0, '压下的新值落地');
  assert.equal(relTimers(ctx).length, 0, '补刷新句柄结算即清');
  /* 没压下过刷新的松开：不排补刷新 */
  ctx.document.fire('pointerdown', { target: body(ctx) });
  ctx.document.fire('pointerup', { target: body(ctx) });
  assert.equal(relTimers(ctx).length, 0, '没有压下的刷新就不排补刷新');
});

test('按下保活（v502）：真实点击的顺序（pointerdown → 压下的刷新 → pointerup → click）页签切得过去，补刷新成为空操作', () => {
  const ctx = load((c) => { feed(c); });
  open(ctx, 'electron', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const tab = tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]');
  ctx.document.fire('pointerdown', { target: tab });
  ctx.zuRcStoreOnFrame(elFrame(44, 2));                     /* 按住期间来帧 */
  assert.ok(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]') === tab, 'click 派发前按下的按钮还在');
  ctx.document.fire('pointerup', { target: tab });
  assert.ok(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]') === tab, '松开当下不就地重建：click 派发前按钮没被换掉');
  tip.fire('click', { target: tab });                       /* 紧随 mouseup 的 click：落在同一个按钮上（委托在壳根） */
  assert.equal(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]').getAttribute('aria-selected'), 'true', '页签切过去了');
  const b = body(ctx);
  ctx.flush(0);                                             /* 排在 click 之后的补刷新：签名未变，空操作 */
  assert.equal(body(ctx), b, '补刷新不重复重建');
  assert.equal(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="plugin"]').getAttribute('aria-selected'), 'true', '补刷新不改页签');
});

test('按下保活（v502）：用户动作照常重建；pointercancel 同样收尾；按下超 10 秒按已松开处理', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = open(ctx, 'electron', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  ctx.document.fire('pointerdown', { target: body(ctx) });
  const b1 = body(ctx);
  ctx.zuRcTipShow(anchor, 'overview', '', true);            /* API 切页签 = 用户动作 */
  assert.notEqual(body(ctx), b1, '按住期间用户动作照常重建');
  assert.equal(tip.querySelector('.zu-rc-tab[data-zu-rc-tab="overview"]').getAttribute('aria-selected'), 'true');
  ctx.zuRcTipShow(anchor, 'electron', '', true);
  /* pointercancel：与松开同样清按下标记 */
  ctx.document.fire('pointerdown', { target: body(ctx) });
  assert.ok(ctx.ZU_RC_TIP_PRESS > 0);
  ctx.document.fire('pointercancel', { target: body(ctx) });
  assert.equal(ctx.ZU_RC_TIP_PRESS, 0, 'pointercancel 清按下标记');
  /* 按下超过 10 秒：mouseup 丢失也不永久停刷新 */
  ctx.ZU_RC_TIP_PRESS = Date.now() - 11000;
  const b2 = body(ctx);
  ctx.zuRcStoreOnFrame(elFrame(72, 3));
  assert.notEqual(body(ctx), b2, '超时后后台刷新照常重建');
});

test('按下保活（v502）：关闭 / dispose 清掉排队的补刷新', () => {
  const ctx = load((c) => { feed(c); });
  const anchor = open(ctx, 'electron', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const pressFrameRelease = (v) => {
    ctx.document.fire('pointerdown', { target: tip.querySelector('.zu-rc-body') });
    ctx.zuRcStoreOnFrame(elFrame(v, v));
    ctx.document.fire('pointerup', { target: tip.querySelector('.zu-rc-body') });
  };
  pressFrameRelease(63);
  assert.equal(relTimers(ctx).length, 1, '补刷新在队');
  ctx.zuRcTipHideNow();
  assert.equal(relTimers(ctx).length, 0, '关闭清补刷新');
  assert.equal(ctx.ZU_RC_TIP_DEFER, false, '关闭清压下标记');
  ctx.zuRcTipShow(anchor, 'electron', '', true);
  pressFrameRelease(64);
  assert.equal(relTimers(ctx).length, 1, '重新打开后补刷新照常排队');
  ctx.zuRcTipDispose();
  assert.equal(relTimers(ctx).length, 0, 'dispose 清补刷新');
  ctx.zuRcTipDispose();   /* 重复 dispose 无副作用 */
  assert.equal(ctx.document.querySelectorAll('.zu-rc-tip').length, 0);
});

/* ---------- v728 诊断时间线口径与成本：行名/分档/并入/合并/行数上限/后台刷新合并 ---------- */
const rowOf = (ctx, key) => body(ctx).querySelector('[data-zu-rc-event="' + key + '"]');
const plainText = (el) => el.innerHTML.replace(/<[^>]+>/g, '');
const valText = (row) => {
  const v = row.querySelector('.zu-rc-evv');
  return { text: plainText(v), yellow: v.classList.contains('zu-rc-yellow'), red: v.classList.contains('zu-rc-red') };
};
const clockOf = (t) => { const d = new Date(t), p2 = (n) => (n < 10 ? '0' : '') + n; return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()); };

test('v728 时间线口径：长帧行名不带「/ 强制布局」、强制布局进值列后缀、分档染色（低于严重阈值不染 / 黄 / 红）、无脚本与最贵脚本进副注', () => {
  const ctx = load((c) => {
    feed(c);
    /* 每条停顿事件之间隔一条 task，避免相邻停顿被合并，逐行断言 */
    const sep = (t) => c.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 43 }, q: 'measured', ctx: { name: 'track' } });
    c.zuRcStoreEventPush({ t: NOW - 70000, k: 'laf', w: 'win123', v: { ms: 52, styleMs: 0, scripts: 0 }, q: 'measured' });
    sep(NOW - 69000);
    c.zuRcStoreEventPush({ t: NOW - 68000, k: 'laf', w: 'win123', v: { ms: 98, styleMs: 45, scripts: 1 }, q: 'measured' });
    sep(NOW - 67000);
    c.zuRcStoreEventPush({ t: NOW - 66000, k: 'laf', w: 'win123', v: { ms: 186, styleMs: 42, scripts: 1 }, q: 'measured', ctx: { src: 'other', fn: 'track', type: 'user-callback' } });
    sep(NOW - 65000);
    c.zuRcStoreEventPush({ t: NOW - 64000, k: 'frame', w: 'win123', v: { ms: 420 }, q: 'measured' });
    sep(NOW - 63000);
    c.zuRcStoreEventPush({ t: NOW - 62000, k: 'longtask', w: 'win123', v: { ms: 150 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const h = body(ctx).innerHTML;
  assert.ok(h.indexOf('长帧 / 强制布局') === -1, '行名不再固定带「/ 强制布局」（有无强制布局都这么写会误导）');
  const opts = body(ctx).querySelector('[data-zu-rc-diagfilter]').querySelectorAll('option').map(plainText);
  assert.ok(opts.indexOf('长帧') >= 0, '筛选下拉同步改名：' + opts.join(','));
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 70000))), { text: '52ms', yellow: false, red: false }, '52ms 低于严重阈值：不染色、无强制布局后缀');
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 68000))), { text: '98ms · 强制布局 45ms', yellow: false, red: false }, '98ms：值列追加强制布局后缀，仍低于严重阈值不染');
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 66000))), { text: '186ms · 强制布局 42ms', yellow: true, red: false }, '186ms：达到严重阈值（100ms）染黄');
  assert.deepEqual(valText(rowOf(ctx, 'frame@' + (NOW - 64000))), { text: '420ms', yellow: false, red: true }, '420ms：达到红档起点（300ms）染红');
  assert.deepEqual(valText(rowOf(ctx, 'longtask@' + (NOW - 62000))), { text: '150ms', yellow: true, red: false }, '长任务行同一分档口径');
  assert.deepEqual(valText(rowOf(ctx, 'task@' + (NOW - 63000))), { text: 'track 43ms', yellow: false, red: false }, '插件慢任务行同一分档口径');
  const metaOf = (row) => plainText(row.querySelector('.zu-rc-emeta'));
  assert.ok(metaOf(rowOf(ctx, 'laf@' + (NOW - 70000))).includes('无脚本'), '无脚本归因的长帧副注「无脚本」');
  assert.ok(metaOf(rowOf(ctx, 'laf@' + (NOW - 66000))).includes('track'), '明细级长帧副注最贵脚本名');
  assert.ok(!metaOf(rowOf(ctx, 'laf@' + (NOW - 68000))).includes('无脚本'), '有脚本归因的帧不标无脚本');
  assert.ok(h.indexOf('染黄') >= 0 && h.indexOf('染红') >= 0, '诊断边界说明写出染色口径');
  ctx.zuRcTipDispose();
});

test('v728 时间线口径：同一长帧内的长任务并入该帧（按起点+时长判定）、详情列出；筛选「长任务」照常单列；缺起点的旧事件不并入', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 98, styleMs: 45, scripts: 1, st: 1000 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 49000, k: 'longtask', w: 'win123', v: { ms: 84, st: 1005 }, q: 'measured' });    /* [1005,1089] ⊂ [1000,1098] */
    c.zuRcStoreEventPush({ t: NOW - 48000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
    c.zuRcStoreEventPush({ t: NOW - 47000, k: 'longtask', w: 'win123', v: { ms: 30, st: 3000 }, q: 'measured' });    /* 起点在该帧之后：独立停顿 */
    c.zuRcStoreEventPush({ t: NOW - 46000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
    c.zuRcStoreEventPush({ t: NOW - 45000, k: 'longtask', w: 'win123', v: { ms: 60 }, q: 'measured' });             /* 旧形状：无起点，不并入 */
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  assert.equal(rowOf(ctx, 'longtask@' + (NOW - 49000)), null, '落在同一长帧内的长任务不再单列一行（同一次停顿不重复上报）');
  assert.ok(rowOf(ctx, 'longtask@' + (NOW - 47000)) && rowOf(ctx, 'longtask@' + (NOW - 45000)), '帧外的长任务与缺起点的旧长任务照常单列');
  tip.fire('click', { target: rowOf(ctx, 'laf@' + (NOW - 50000)) });
  assert.ok(body(ctx).innerHTML.includes('含长任务 84ms'), '长帧详情列出并入的长任务');
  /* 筛选到长任务场景：并入的长任务恢复可见（筛选视图不看长帧）；三条相邻 → 合并显示 */
  const sel = body(ctx).querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'longtask';
  tip.fire('change', { target: sel });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 0, '筛选视图里没有长帧行可并入');
  const g = body(ctx).querySelector('[data-zu-rc-evgroup]');
  assert.ok(g && plainText(g.querySelector('.zu-rc-evn')) === '长任务 ×3', '长任务筛选下三条长任务（含被并入的那条）都在场：' + (g && plainText(g)));
  tip.fire('click', { target: g });
  assert.deepEqual(body(ctx).querySelectorAll('.zu-rc-evm').map((el) => el.getAttribute('data-zu-rc-event')),
    ['longtask@' + (NOW - 45000), 'longtask@' + (NOW - 47000), 'longtask@' + (NOW - 49000)], '展开后逐条可见');
  ctx.zuRcTipDispose();
});

test('v728 时间线合并：相邻的长帧/长任务/帧停顿合并为一行，展开显示成员行且成员可再展开详情；展开即冻结、收起回顶恢复、切 Tab 与切筛选清展开态', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'collect' } });
    c.zuRcStoreEventPush({ t: NOW - 40000, k: 'laf', w: 'win123', v: { ms: 59 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 35000, k: 'longtask', w: 'win123', v: { ms: 84 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'laf', w: 'win123', v: { ms: 53 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 20000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
    c.zuRcStoreEventPush({ t: NOW - 10000, k: 'laf', w: 'win123', v: { ms: 98 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const grp = () => body(ctx).querySelector('[data-zu-rc-evgroup]');
  const gkey = 'g:laf@' + (NOW - 40000);
  assert.ok(grp() && grp().getAttribute('data-zu-rc-evgroup') === gkey, '三条相邻停顿合并为一行，键取最老成员');
  assert.equal(grp().getAttribute('aria-expanded'), 'false', '合并行默认收起');
  assert.equal(plainText(grp().querySelector('.zu-rc-evn')), '长帧 ×2 · 长任务 ×1', '合并行名按类计数');
  assert.equal(plainText(grp().querySelector('.zu-rc-emeta')), clockOf(NOW - 40000) + '–' + clockOf(NOW - 30000) + ' · 窗口 win123', '合并行副注给出成员时间范围');
  assert.deepEqual(valText(grp()), { text: '53ms–84ms', yellow: false, red: false }, '合并行值取成员区间，按最大值分档');
  const keys = body(ctx).querySelectorAll('[data-zu-rc-event]').map((el) => el.getAttribute('data-zu-rc-event'));
  assert.deepEqual(keys, ['laf@' + (NOW - 10000), 'task@' + (NOW - 20000), 'task@' + (NOW - 50000)], '收起时只渲染单行：最新在上');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-evgroup]').length, 1, '单独一条的长帧不合并（仍为普通行）');
  /* 展开：成员行带归属组的标记；列表冻结 */
  tip.fire('click', { target: grp() });
  assert.equal(grp().getAttribute('aria-expanded'), 'true', '合并行展开');
  const members = body(ctx).querySelectorAll('.zu-rc-evm');
  assert.deepEqual(members.map((el) => el.getAttribute('data-zu-rc-event')), ['laf@' + (NOW - 30000), 'longtask@' + (NOW - 35000), 'laf@' + (NOW - 40000)],
    '成员行按各自事件键渲染，最新在上，可逐条展开');
  assert.ok(members.every((el) => el.getAttribute('data-zu-rc-evgrp') === gkey), '成员行标记所属合并行');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diag-info]').innerHTML.includes('已暂停刷新'), '展开合并行即冻结（与展开详情同款）');
  ctx.zuRcStoreEventPush({ t: NOW - 5000, k: 'laf', w: 'win123', v: { ms: 70 }, q: 'measured' });
  ctx.flush(1000);
  assert.ok(body(ctx).querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+1 条新事件'), '冻结期间新事件只计数不顶移');
  /* 成员行再展开详情 */
  tip.fire('click', { target: rowOf(ctx, 'longtask@' + (NOW - 35000)) });
  assert.ok(body(ctx).innerHTML.includes('证据质量：相关性 /'), '成员行可展开详情');
  assert.equal(rowOf(ctx, 'longtask@' + (NOW - 35000)).getAttribute('aria-expanded'), 'true');
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, gkey, '展开成员详情时所属合并行保持展开');
  /* 收起合并行：成员详情一并收起、回顶部且未手动暂停 → 恢复实时并拉入新事件 */
  tip.fire('click', { target: grp() });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, '', '收起合并行清展开态');
  assert.equal(ctx.ZU_RC_TIP_EVTKEY, '', '成员详情随合并行收起');
  assert.equal(body(ctx).querySelectorAll('.zu-rc-evm').length, 0, '成员行不再渲染');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diag-info]').innerHTML.includes('本窗口 · 匿名会话 · 本地样本'), '收起后恢复实时（默认副注）');
  const topKey = 'g:laf@' + (NOW - 10000);
  assert.equal(grp().getAttribute('data-zu-rc-evgroup'), topKey, '冻结期间的长帧与相邻长帧并成新的合并行');
  assert.equal(plainText(grp().querySelector('.zu-rc-evn')), '长帧 ×2', '新合并行计入冻结期间的 70ms 长帧');
  /* 切 Tab 清展开态 */
  tip.fire('click', { target: grp() });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, topKey, 'sanity: 展开顶部合并行');
  tip.fire('click', { target: tip.querySelector('[data-zu-rc-tab="overview"]') });
  tip.fire('click', { target: tip.querySelector('[data-zu-rc-tab="diagnostics"]') });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, '', '切 Tab 清合并行展开态');
  assert.equal(grp().getAttribute('aria-expanded'), 'false');
  /* 切筛选清展开态 */
  tip.fire('click', { target: grp() });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, topKey, 'sanity: 再次展开');
  const sel = body(ctx).querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'all';
  tip.fire('change', { target: sel });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, '', '切筛选清合并行展开态');
  ctx.zuRcTipDispose();
});

test('v728 时间线成本：默认只渲染最近 40 个显示单元、末尾「显示更早」按批展开；恢复实时与切筛选回到最近 40；环满 200 条时 DOM 有界', () => {
  const ctx = load((c) => {
    feed(c);
    for (let i = 0; i < 205; i++) c.zuRcStoreEventPush({ t: NOW - 300000 + i * 100, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const rows = () => body(ctx).querySelectorAll('[data-zu-rc-event]').length;
  assert.equal(rows(), 40, '默认只渲染最近 40 个显示单元（环里实际 200 条）');
  const more = body(ctx).querySelector('[data-zu-rc-diagmore]');
  assert.ok(more && more.innerHTML.includes('显示更早的 160 条事件'), '末尾给出未显示的事件数：' + (more && more.innerHTML));
  tip.fire('click', { target: more });
  assert.equal(rows(), 80, '点一次多显示一批');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diagmore]').innerHTML.includes('显示更早的 120 条事件'));
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diagmore]') });
  assert.equal(rows(), 120, '再点一批');
  /* 手动暂停 → 恢复实时：回到最近 40 */
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diag-pause]') });
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diag-resume]') });
  assert.equal(rows(), 40, '恢复实时后回到最近 40 个显示单元');
  /* 切筛选回到最近 40 */
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diagmore]') });
  assert.equal(rows(), 80, 'sanity: 再次展开一批');
  const sel = body(ctx).querySelector('[data-zu-rc-diagfilter]');
  sel.value = 'all';
  tip.fire('change', { target: sel });
  assert.equal(rows(), 40, '切筛选回到最近 40 个显示单元');
  ctx.zuRcTipDispose();
});

test('v728 诊断页后台刷新合并：首次立即、1 秒内的后续后台刷新排到尾沿定时器到点补上；用户动作不受限；关闭与 dispose 清定时器', () => {
  const ctx = load((c) => { feed(c); });
  /* 拨快页面时钟 5ms：让合并定时器的延时（995ms）与 1s 心跳（1000ms）在夹具里可区分 */
  vm.runInContext('var __zuRealNow = Date.now; Date.now = function () { return __zuRealNow() + (typeof __zuSkew === "number" ? __zuSkew : 0); };', ctx);
  open(ctx, 'diagnostics', '', true);
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const rows = () => body(ctx).querySelectorAll('[data-zu-rc-event]').length;
  /* 定时器计数：打开期间恒有 1 个年龄心跳；被合并的刷新至多再排 1 个尾沿定时器 */
  const timers = () => ctx.timers.size;
  const push = (t) => { ctx.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } }); ctx.zuRcStoreNotify('frame'); };
  assert.equal(timers(), 1, 'sanity: 打开期间只有一个年龄心跳');
  push(NOW - 3000);
  assert.equal(rows(), 1, '首次后台刷新立即重建');
  assert.equal(timers(), 1, '立即重建不留定时器');
  ctx.__zuSkew = 5;
  push(NOW - 2000);
  assert.equal(rows(), 1, '1 秒内的第二次后台刷新不立即重建');
  assert.equal(timers(), 2, '被合并的刷新排了一个尾沿定时器');
  push(NOW - 1000);
  assert.equal(timers(), 2, '连续到达只保留一个尾沿定时器');
  ctx.flush(undefined);
  assert.equal(rows(), 3, '尾沿到点一次补齐全部新事件');
  /* 用户动作（展开一行）不受合并限制 */
  push(NOW - 500);
  tip.fire('click', { target: rowOf(ctx, 'task@' + (NOW - 3000)) });
  assert.ok(body(ctx).innerHTML.includes('证据质量：相关性 /'), '用户动作照常立即重建');
  /* 关闭清尾沿定时器 */
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diag-resume]') });   /* 展开态的一键恢复 */
  assert.equal(timers(), 2, 'sanity: 上一轮尾沿到点时心跳又被合并，排着一个尾沿定时器');
  ctx.zuRcTipHideNow();
  assert.equal(timers(), 0, '关闭清尾沿定时器与心跳');
  /* dispose 清尾沿定时器 */
  open(ctx, 'diagnostics', '', true);
  push(NOW - 100);
  push(NOW - 50);
  assert.equal(timers(), 2, 'sanity: 重新打开后合并照常排队');
  ctx.zuRcTipDispose();
  assert.equal(timers(), 0, 'dispose 清尾沿定时器与心跳');
});

test('v728 诊断页冻结态的后台刷新不受合并窗限制：待查看计数原地即时更新、不排尾沿定时器', () => {
  const ctx = load((c) => { feed(c); });
  /* 拨快页面时钟：让「距上次后台重建不足 1 秒」在夹具里成立 */
  vm.runInContext('var __zuRealNow = Date.now; Date.now = function () { return __zuRealNow() + (typeof __zuSkew === "number" ? __zuSkew : 0); };', ctx);
  open(ctx, 'diagnostics', '', true);
  const push = (t) => { ctx.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } }); ctx.zuRcStoreNotify('frame'); };
  push(NOW - 4000);                                     // 实时态的首次后台刷新：立即整卡重建（合并窗起点）
  const b = body(ctx);
  b.scrollTop = 120;
  ctx.document.querySelector('.zu-rc-tip').fire('scroll', { target: b });   // 下滚冻结
  ctx.__zuSkew = 5;
  push(NOW - 3000);
  push(NOW - 2000);   // 距上次后台重建不足 1 秒
  push(NOW - 1000);
  assert.ok(b.querySelector('[data-zu-rc-diag-info]').innerHTML.includes('+3 条新事件'), '冻结态的连续通知即时反映待查看计数（合并窗只管整卡重建）：' + b.querySelector('[data-zu-rc-diag-info]').innerHTML);
  assert.equal(ctx.timers.size, 1, '冻结态刷新不排尾沿定时器（只剩年龄心跳）');
  assert.equal(body(ctx), b, '冻结态不销毁 body');
  ctx.zuRcTipDispose();
});

test('v728 审查回归：展开 A 合并行的成员后切到 B 合并行再收起，不留下指向已不渲染行的展开键，列表恢复实时', () => {
  const ctx = load((c) => {
    feed(c);
    const task = (t) => c.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
    task(NOW - 60000);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 49000, k: 'laf', w: 'win123', v: { ms: 61 }, q: 'measured' });
    task(NOW - 40000);
    c.zuRcStoreEventPush({ t: NOW - 30000, k: 'longtask', w: 'win123', v: { ms: 70 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 29000, k: 'laf', w: 'win123', v: { ms: 71 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const grp = (k) => body(ctx).querySelector('[data-zu-rc-evgroup="' + k + '"]');
  const g1 = 'g:laf@' + (NOW - 50000), g2 = 'g:longtask@' + (NOW - 30000);
  tip.fire('click', { target: grp(g1) });
  tip.fire('click', { target: rowOf(ctx, 'laf@' + (NOW - 49000)) });
  assert.equal(ctx.ZU_RC_TIP_EVTKEY, 'laf@' + (NOW - 49000), 'sanity: G1 的成员详情已展开');
  tip.fire('click', { target: grp(g2) });                                  /* 切到 G2：G1 收起，其成员行不再渲染 */
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, g2);
  assert.equal(ctx.ZU_RC_TIP_EVTKEY, '', '换到别的合并行时，原成员的详情键一并收起');
  tip.fire('click', { target: grp(g2) });                                  /* 收起 G2 */
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, '');
  assert.equal(ctx.ZU_RC_TIP_EVTKEY, '');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diag-info]').innerHTML.includes('本窗口 · 匿名会话 · 本地样本'),
    '收起后恢复实时（不停在冻结态）');
  ctx.zuRcTipDispose();
});

test('v728 分档边界：恰等于严重阈值染黄、恰等于红档起点染红、低 1ms 不染', () => {
  const ctx = load((c) => {
    feed(c);
    const task = (t) => c.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
    c.zuRcStoreEventPush({ t: NOW - 80000, k: 'laf', w: 'win123', v: { ms: 99 }, q: 'measured' }); task(NOW - 79000);
    c.zuRcStoreEventPush({ t: NOW - 70000, k: 'laf', w: 'win123', v: { ms: 100 }, q: 'measured' }); task(NOW - 69000);
    c.zuRcStoreEventPush({ t: NOW - 60000, k: 'laf', w: 'win123', v: { ms: 299 }, q: 'measured' }); task(NOW - 59000);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 300 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 80000))), { text: '99ms', yellow: false, red: false }, '99ms 不染');
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 70000))), { text: '100ms', yellow: true, red: false }, '100ms 恰达严重阈值：黄');
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 60000))), { text: '299ms', yellow: true, red: false }, '299ms 仍黄');
  assert.deepEqual(valText(rowOf(ctx, 'laf@' + (NOW - 50000))), { text: '300ms', yellow: false, red: true }, '300ms 恰达红档起点：红');
  ctx.zuRcTipDispose();
});

test('v728 并入只认「整段落在同窗口的帧内」：与长帧部分重叠的长任务、别的窗口的长任务、帧缺实测起点时都照常单列', () => {
  const ctx = load((c) => {
    feed(c);
    const task = (t) => c.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
    c.zuRcStoreEventPush({ t: NOW - 70000, k: 'laf', w: 'win123', v: { ms: 98, styleMs: 45, scripts: 1, st: 1000 }, q: 'measured' });
    task(NOW - 69500);
    c.zuRcStoreEventPush({ t: NOW - 69000, k: 'longtask', w: 'win123', v: { ms: 80, st: 950 }, q: 'measured' });    /* [950,1030]：重叠但起点在帧前 */
    task(NOW - 68000);
    c.zuRcStoreEventPush({ t: NOW - 67000, k: 'longtask', w: 'win999', v: { ms: 20, st: 1010 }, q: 'measured' });   /* 落在帧内，但别的窗口 */
    task(NOW - 66000);
    c.zuRcStoreEventPush({ t: NOW - 65000, k: 'laf', w: 'win123', v: { ms: 90, st: null }, q: 'measured' });         /* 缺实测起点 */
    c.zuRcStoreEventPush({ t: NOW - 64000, k: 'longtask', w: 'win123', v: { ms: 30, st: 5000 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  assert.ok(rowOf(ctx, 'longtask@' + (NOW - 69000)) && rowOf(ctx, 'longtask@' + (NOW - 67000)), '重叠不并入、跨窗口不并入');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-evgroup]').length, 1, 'sanity: 只有最后两条相邻停顿合并成行（缺起点的帧 + 长任务）');
  tip.fire('click', { target: rowOf(ctx, 'laf@' + (NOW - 70000)) });
  assert.equal(body(ctx).innerHTML.includes('含长任务'), false, '部分重叠的长任务不算同一帧');
  ctx.zuRcTipDispose();
});

test('v728 合并的边界：同窗口且间隔不超过 10 秒才合并；跨窗口的相邻停顿各自成行', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 60000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 61 }, q: 'measured' });   /* 恰 10 秒：合并 */
    c.zuRcStoreEventPush({ t: NOW - 39000, k: 'laf', w: 'win123', v: { ms: 62 }, q: 'measured' });   /* 11 秒：独立 */
    c.zuRcStoreEventPush({ t: NOW - 20000, k: 'laf', w: 'win123', v: { ms: 63 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 19000, k: 'longtask', w: 'win456', v: { ms: 64 }, q: 'measured' }); /* 跨窗口：不合并 */
  });
  open(ctx, 'diagnostics');
  const groups = body(ctx).querySelectorAll('[data-zu-rc-evgroup]');
  assert.equal(groups.length, 1, '只有恰 10 秒内的两条合并');
  assert.equal(plainText(groups[0].querySelector('.zu-rc-evn')), '长帧 ×2');
  assert.ok(rowOf(ctx, 'laf@' + (NOW - 39000)) && rowOf(ctx, 'laf@' + (NOW - 20000)) && rowOf(ctx, 'longtask@' + (NOW - 19000)), '其余各自成行');
  assert.ok(body(ctx).innerHTML.includes('10 秒内相邻的长帧'), '边界说明写出合并的时间窗');
  ctx.zuRcTipDispose();
});

test('v728「显示更早」的条数按事件计：被截断的合并行按成员数计', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 90000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 89000, k: 'laf', w: 'win123', v: { ms: 61 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 88000, k: 'longtask', w: 'win123', v: { ms: 62 }, q: 'measured' });
    for (let i = 0; i < 40; i++) c.zuRcStoreEventPush({ t: NOW - 80000 + i * 100, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 40, '默认渲染最近 40 个单元');
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-evgroup]').length, 0, '最老的合并行在截断线之外');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diagmore]').innerHTML.includes('显示更早的 3 条事件'), '条数按成员事件计（不是按单元数）');
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diagmore]') });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-evgroup]').length, 1, '展开后合并行出现');
  assert.equal(body(ctx).querySelector('[data-zu-rc-diagmore]'), null, '全部显示后不再有按钮');
  ctx.zuRcTipDispose();
});

test('v728 滚回顶部恢复实时后「显示更早」归零（回到最近一批）', () => {
  const ctx = load((c) => {
    feed(c);
    for (let i = 0; i < 60; i++) c.zuRcStoreEventPush({ t: NOW - 300000 + i * 100, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  tip.fire('click', { target: body(ctx).querySelector('[data-zu-rc-diagmore]') });
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 60, 'sanity: 全部显示');
  const b = body(ctx);
  b.scrollTop = 120;
  tip.fire('scroll', { target: b });       // 下滚冻结
  b.scrollTop = 0;
  tip.fire('scroll', { target: b });       // 回顶恢复实时
  assert.equal(body(ctx).querySelectorAll('[data-zu-rc-event]').length, 40, '恢复实时后回到最近 40 个单元');
  assert.ok(body(ctx).querySelector('[data-zu-rc-diagmore]'), '「显示更早」重新出现');
  ctx.zuRcTipDispose();
});

test('v728 尾沿定时器到点时的守卫与心跳 / store 通知同款：stale、移动远控页、文档隐藏都不重建', () => {
  const run = function (arm) {
    const ctx = load((c) => { feed(c); });
    vm.runInContext('var __zuRealNow = Date.now; Date.now = function () { return __zuRealNow() + (typeof __zuSkew === "number" ? __zuSkew : 0); };', ctx);
    open(ctx, 'diagnostics', '', true);
    const rows = () => body(ctx).querySelectorAll('[data-zu-rc-event]').length;
    const push = (t) => { ctx.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } }); ctx.zuRcStoreNotify('frame'); };
    push(NOW - 3000);
    ctx.__zuSkew = 5;
    push(NOW - 2000);                     // 排尾沿定时器
    assert.equal(rows(), 1, 'sanity: 第二次刷新被合并');
    assert.equal(ctx.timers.size, 2, 'sanity: 尾沿定时器在队');
    arm(ctx);
    ctx.flush(undefined);
    return rows();
  };
  assert.equal(run((c) => { c.__stale = true; }), 1, 'stale 后到点不重建');
  assert.equal(run((c) => { c.window.__zusageMobileMode = true; }), 1, '移动远控页到点不重建');
  assert.equal(run((c) => { c.document.hidden = true; }), 1, '文档隐藏时到点不重建');
  assert.equal(run((c) => { c.zuRcTipHideNow(); }), 1, '关闭后到点不重建');
});

test('v728 系统时钟回拨不拉长诊断页的合并窗：尾沿定时器的延时不超一个间隔', () => {
  const ctx = load((c) => { feed(c); });
  vm.runInContext('var __zuRealNow = Date.now; Date.now = function () { return __zuRealNow() + (typeof __zuSkew === "number" ? __zuSkew : 0); };', ctx);
  open(ctx, 'diagnostics', '', true);
  const push = (t) => { ctx.zuRcStoreEventPush({ t, k: 'task', w: 'win123', v: { ms: 12 }, q: 'measured', ctx: { name: 'ipc' } }); ctx.zuRcStoreNotify('frame'); };
  push(NOW - 3000);                       // 实时态首次后台刷新：立即重建（合并窗起点）
  ctx.__zuSkew = -5000;                   // 系统时钟回拨 5 秒
  const ids = new Set(ctx.timers.keys());
  push(NOW - 2000);                       // 被合并：排尾沿定时器
  const armed = [...ctx.timers.entries()].filter(([id, t]) => !ids.has(id));
  assert.equal(armed.length, 1, '排了一个尾沿定时器');
  assert.ok(armed[0][1].ms > 0 && armed[0][1].ms <= 1000, '延时不因回拨变长（上限一个间隔 1000ms），实际 ' + armed[0][1].ms);
  ctx.zuRcTipDispose();
});

test('v728 收起成员详情时所属合并行仍展开：合并行保持展开、列表保持冻结（快照仍是同一份，不换基到最新事件）', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 49000, k: 'laf', w: 'win123', v: { ms: 61 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const g1 = 'g:laf@' + (NOW - 50000), m1 = 'laf@' + (NOW - 49000);
  const find = (sel) => body(ctx).querySelector(sel);
  tip.fire('click', { target: find('[data-zu-rc-evgroup="' + g1 + '"]') });
  tip.fire('click', { target: rowOf(ctx, m1) });
  assert.equal(ctx.ZU_RC_TIP_EVTKEY, m1, 'sanity: 成员详情已展开');
  const snap = ctx.ZU_RC_TIP_DIAG_SNAP, snapTotal = ctx.ZU_RC_TIP_DIAG_SNAP_TOTAL;
  assert.ok(snap, 'sanity: 已冻结');
  ctx.zuRcStoreEventPush({ t: NOW - 1000, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });   /* 新来一条事件 */
  tip.fire('click', { target: rowOf(ctx, m1) });                         /* 收起成员详情：合并行还展开着 */
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, g1, '合并行仍展开');
  assert.equal(ctx.ZU_RC_TIP_EVTKEY, '', '成员详情已收起');
  assert.equal(ctx.ZU_RC_TIP_DIAG_SNAP, snap, '快照仍是同一份（收起成员后重新冻结取的是上一拍渲染过的事件，不换基到最新事件环）');
  assert.equal(ctx.ZU_RC_TIP_DIAG_SNAP_TOTAL, snapTotal, '待查看计数的基点不动');
  assert.equal(find('[data-zu-rc-evgroup="' + g1 + '"]').getAttribute('aria-expanded'), 'true', '合并行照常展开');
  assert.equal(find('[data-zu-rc-event="' + m1 + '"]').getAttribute('aria-expanded'), 'false', '成员行已收起');
  tip.fire('click', { target: find('[data-zu-rc-evgroup="' + g1 + '"]') });   /* 收起合并行：回到实时 */
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, '');
  assert.equal(ctx.ZU_RC_TIP_DIAG_SNAP, null, '收起合并行后释放快照');
  ctx.zuRcTipDispose();
});

test('v728 审查回归：展开的合并行不在渲染集里（成员被事件环淘汰后快照换基）——展开键就地清掉，列表回到实时而不是停在冻结态', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 49000, k: 'laf', w: 'win123', v: { ms: 61 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const g1 = 'g:laf@' + (NOW - 50000);
  const find = (sel) => body(ctx).querySelector(sel);
  tip.fire('click', { target: find('[data-zu-rc-evgroup="' + g1 + '"]') });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, g1, 'sanity: 合并行已展开');
  assert.ok(ctx.ZU_RC_TIP_DIAG_SNAP, 'sanity: 已冻结');
  /* 灌满事件环（容量 200）：把 G1 的成员全部挤出去；再模拟快照被释放后带着展开键去渲染 */
  for (let i = 0; i < 205; i++) ctx.zuRcStoreEventPush({ t: NOW - 1000 + i * 50, k: 'task', w: 'win123', v: { ms: 20 }, q: 'measured', ctx: { name: 'ipc' } });
  ctx.ZU_RC_TIP_DIAG_SNAP = null; ctx.ZU_RC_TIP_DIAG_SNAP_TOTAL = 0;
  ctx.ZU_RC_TIP_DIAG_LAST = null; ctx.ZU_RC_TIP_DIAG_LAST_TOTAL = 0;   /* 冻结时取的是「上一拍渲染过的事件」，一并清掉才会换基到最新事件环 */
  ctx.zuRcTipRender(false, true);
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, '', '悬空的展开键被清掉');
  assert.equal(ctx.ZU_RC_TIP_DIAG_SNAP, null, '只因它而冻结：快照一并放掉，不停在冻结态');
  assert.equal(find('[data-zu-rc-evgroup="' + g1 + '"]'), null, '该合并行已不在事件环里');
  assert.ok(find('[data-zu-rc-diag-info]').innerHTML.includes('本窗口 · 匿名会话 · 本地样本'), '回到实时');
  ctx.zuRcTipDispose();
});

test('v728 审查回归：展开的合并行仍在渲染集里时展开键不动（清键只针对不在渲染集的合并行）', () => {
  const ctx = load((c) => {
    feed(c);
    c.zuRcStoreEventPush({ t: NOW - 50000, k: 'laf', w: 'win123', v: { ms: 60 }, q: 'measured' });
    c.zuRcStoreEventPush({ t: NOW - 49000, k: 'laf', w: 'win123', v: { ms: 61 }, q: 'measured' });
  });
  open(ctx, 'diagnostics');
  const tip = ctx.document.querySelector('.zu-rc-tip');
  const g1 = 'g:laf@' + (NOW - 50000);
  const find = (sel) => body(ctx).querySelector(sel);
  tip.fire('click', { target: find('[data-zu-rc-diag-pause]') });   /* 先手动暂停：另一个冻结理由 */
  assert.equal(ctx.ZU_RC_TIP_DIAG_MANUAL, true, 'sanity: 手动暂停已开');
  tip.fire('click', { target: find('[data-zu-rc-evgroup="' + g1 + '"]') });
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, g1, '合并行已展开');
  ctx.zuRcTipRender(false, true);
  assert.equal(ctx.ZU_RC_TIP_GRPKEY, g1, '合并行还在渲染集里：展开键保留');
  assert.ok(ctx.ZU_RC_TIP_DIAG_SNAP, '仍冻结');
  ctx.zuRcTipDispose();
});

/* ---------- v852 主题页签：数据面分片随 load() 装入；主题域客户端／会话按接口写桩，回执由用例手动给 ---------- */
const THEME_INST = 'a'.repeat(32), THEME_T0 = 50000;
const themeDoc = (activeThemeId = 'snowtale') => ({ schemaVersion: 3, revision: 3,
  activeThemeIds: activeThemeId === 'builtin.native' ? [] : [activeThemeId],
  locks: activeThemeId === 'builtin.native' ? {} : { [activeThemeId]: { themeId: activeThemeId, version: '1.3.2', digest: 'd-' + activeThemeId } },
  previousLocks: {},
  runtime: { quality: 'adaptive' }, settings: { snowtale: {} } });
const themeSample = (over = {}, scene = undefined) => Object.assign({ t: THEME_T0, instance: THEME_INST,
  theme: { instances: 1, tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: 'running', scene: 'ready', sceneReason: null, appearance: 'dark', dropped: 0, generation: 7 },
  scene: scene === undefined ? { frames: 600, costMs: 0.4, qualityTier: 0, qualityReason: 'policy_adaptive', backend: 'pixi-webgl2', flakePath: 'instanced',
    visibleFlakes: 290, totalFlakes: 312, pileUploads: 12, pileUploadBytes: 348160 } : scene, last: null }, over);
const themeObj = (over = {}) => ({ instances: 1, tickers: 1, listeners: 4, textures: 18, canvases: 2, audioContexts: 1, phase: 'running', scene: 'ready', sceneReason: null, appearance: 'dark', dropped: 0, generation: 7, ...over });
/* 可控时钟（节拍门与看门狗都读 Date.now）＋主题域桩：requests 收发出的请求，reply 手动给回执 */
function themeCtx({ doc = themeDoc(), sess = { state: 'ready', instances: [{ id: THEME_INST, mode: 'live' }], lastFault: null }, client = true, lang = 'zh' } = {}) {
  let now = Date.now();
  const requests = [];
  const ctx = load((c) => {
    c.state.lang = lang;
    c.Date = class extends Date { static now() { return now; } };
    feed(c);
    if (client) {
      c.zuThemeClient = { snapshot: () => doc, request: (action, payload, done) => { requests.push({ action, payload, done }); return 't' + requests.length; } };
      if (sess) c.zuThemeSession = { status: () => sess };   /* sess:null＝会话状态不可用（A10 F7 的旧单入口回退路径） */
    }
  });
  const tip = () => ctx.document.querySelector('.zu-rc-tip');
  return { ctx, requests, tip,
    beat: (ms = 1000) => { now += ms; ctx.flush(ms); },
    advance: (ms) => { now += ms; },   /* 只拨钟不到点；随后用 ctx.flush(1000) 跑那一拍心跳 */
    reply: (result) => { const r = requests[requests.length - 1]; assert.ok(r, '有在途请求可回'); r.done(result); },
    stat: (label) => { const s = tip().querySelectorAll('.zu-rc-stat'); return s.find((x) => x.querySelector('.k').innerHTML === label); },
    kv: (label) => { const k = tip().querySelectorAll('.zu-rc-kv'); return k.find((x) => x.children[0].innerHTML === label); } };
}

/* A10 F7 回退路径（每日巡检 2027-01-01 WDA-556）：会话状态不可用（zuThemeSession 缺席或 status() 抛错）时数据面按旧单入口
 * 放行（kind=ok）但 instance 为 null——渲染端此前裸读 v.instance.mode 抛 TypeError，页签点了出不来。 */
test('主题页签（A10 F7 回退）：会话状态不可用时单入口样本照常渲染——头行主题取 activeIds、三卡齐全，不抛 TypeError、不退化成 loading', () => {
  const h = themeCtx({ sess: null }), ctx = h.ctx;
  open(ctx, 'theme');
  assert.equal(h.requests.length, 1, '进页签即发 theme-diag');
  assert.equal(Object.keys(h.requests[0].payload).length, 0, '会话不可用：旧形状 {} 单入口请求');   /* 载荷对象生在 vm 上下文里，原型不同，不能 deepEqual */
  h.reply({ ok: true, diag: themeSample() });
  const html = body(ctx).innerHTML;
  assert.ok(html.indexOf('snowtale · 1.3.2') >= 0, '头行：主题 · 锁版本（实例记录缺失时主题取 activeIds[0]）；实际 body：' + html.slice(0, 160));
  assert.equal(h.tip().querySelectorAll('.zu-rc-stat').length, 3, '三卡照常');
  for (const n of ['渲染', '负载', '资源']) assert.ok(html.indexOf(n) >= 0, '主题 Tab ' + n);
  assert.ok(html.indexOf('正在读取主题诊断') < 0, '不退化成 loading');
  assert.ok(html.indexOf('试用实例') < 0, '实例如对不上就不打试用标');
});

/* 多实例并存（Theme 2.1）：「实例」分节按行循环时，样本所属实例不是末行——画布背板像素仍按样本实例的画布现读。
 * WDA-556 修复的复审补锁：渲染函数里的样本实例记录曾与该循环的行内 var inst 同名（var 是函数作用域），循环跑完
 * 被覆写成末行实例，「画布 · MP」按错实例计（旧的双实例用例里实载实例不带 themeId、进不了白名单，只有 1 行，踩不到）。 */
test('主题页签（多实例）：样本实例不是「实例」分节末行时，画布背板像素仍按样本实例的画布计', () => {
  const trial = 'd'.repeat(32);
  const h = themeCtx({ sess: { state: 'ready', instances: [{ id: trial, mode: 'trial', themeId: 'frostrink' }, { id: THEME_INST, mode: 'live', themeId: 'snowtale' }], lastFault: null } }), ctx = h.ctx;
  for (const [id, width] of [[trial, 1000], [THEME_INST, 2000]]) {
    const layer = ctx.document.createElement('div');
    layer.className = 'zu-theme-layer';
    layer.setAttribute('data-zu-theme-instance', id);
    const canvas = ctx.document.createElement('canvas');
    canvas.width = width;
    canvas.height = 1000;
    layer.appendChild(canvas);
    ctx.document.body.appendChild(layer);
  }
  open(ctx, 'theme');
  h.reply({ ok: true, diag: themeSample({ instance: trial, theme: { instances: 2, tickers: 1, listeners: 6, textures: 3, canvases: 1, audioContexts: 0, phase: 'running', scene: 'hockey', sceneReason: 'idle', appearance: 'light', dropped: 0, generation: 7 } }, null) });
  const view = ctx.zuRcThemeView();
  assert.equal(view.kind, 'ok');
  assert.equal(view.rows.length, 2, '前提：两个实例各一行（试用在前、实载在末）');
  assert.equal(view.instance.id, trial, '前提：样本属于试用实例，不是末行');
  assert.equal(h.kv('画布').children[1].innerHTML, '1 · 1.0 MP', '背板像素读样本实例自己的画布（1000×1000），不是末行实载实例的（2000×1000）');
  ctx.zuRcTipDispose();
});

test('主题页签（v852）：进页签即发第一拍；样本回来后三卡＋分区渲染，帧率／耗时按相邻两拍差分', () => {
  const h = themeCtx(), ctx = h.ctx;
  open(ctx, 'theme');
  assert.equal(h.tip().querySelector('.zu-rc-tab[data-zu-rc-tab="theme"]').getAttribute('aria-selected'), 'true', '主题页签选中');
  assert.equal(h.requests.length, 1, '进页签即发 theme-diag');
  assert.ok(body(ctx).innerHTML.indexOf('正在读取主题诊断…') >= 0, '首拍未回：读取中');
  assert.equal(ctx.timers.size, 2, 'Tooltip 心跳 + 一个在途请求的看门狗，没有别的定时器');
  h.reply({ ok: true, diag: themeSample() });
  let html = body(ctx).innerHTML;
  assert.ok(html.indexOf('snowtale · 1.3.2') >= 0, '头行：主题 · 锁版本');
  assert.equal(h.tip().querySelectorAll('.zu-rc-stat').length, 3, '三卡');
  assert.equal(h.stat('帧率').querySelector('.v').innerHTML, '—', '首拍没有上一拍可比：帧率未知');
  assert.equal(h.stat('帧率').querySelector('.v').className, 'v zu-rc-dim');
  assert.equal(h.stat('帧率').querySelector('.s').innerHTML, '包内帧计数差分', '副标一行放得下（.s 是 nowrap＋省略号，卡内宽约 11 个汉字）');
  assert.equal(h.stat('场景耗时').querySelector('.v').innerHTML, '—');
  assert.equal(h.stat('场景耗时').querySelector('.s').innerHTML, '预算 16.7ms');
  assert.equal(h.stat('质量档位').querySelector('.v').innerHTML, '完整', '档位 0＝full');
  assert.equal(h.stat('质量档位').querySelector('.s').innerHTML, '自适应起点', '降档／升档原因随副标');
  assert.equal(h.stat('质量档位').querySelector('.v').className, 'v zu-rc-blue', '策略起点不算问题：蓝');
  for (const n of ['渲染', '负载', '资源', '状态', 'Pixi · WebGL2', '实例化批绘', '自适应', '深色', '就绪', '运行中']) assert.ok(html.indexOf(n) >= 0, '主题 Tab ' + n);
  assert.equal(h.kv('雪花').children[1].innerHTML, '312 · 可见 290');
  assert.equal(h.kv('积雪上传').children[1].innerHTML, '—', '首拍无速率');
  assert.equal(h.kv('累计帧').children[1].innerHTML, '600');
  assert.equal(h.kv('画布').children[1].innerHTML, '2', '没有主题画布节点时只报包的计数');
  assert.equal(h.kv('监听器 / 定时器').children[1].innerHTML, '4 / 1');
  assert.equal(html.indexOf('丢弃的未知消息'), -1, '没丢消息就不占一行');
  assert.equal(html.indexOf('最近一次读取失败'), -1);
  /* 第二拍：隔离世界时钟 +1 秒、帧计数 +58、上传 +2 次；页签里有两块主题画布（共享 DOM 现读背板像素） */
  const layer = ctx.document.createElement('div');
  layer.className = 'zu-theme-layer';   /* 迷你 DOM 的类名匹配读 className（setAttribute("class") 不进 _cls） */
  layer.setAttribute('data-zu-theme-instance', THEME_INST);
  for (const [w, hgt] of [[2560, 1400], [512, 512]]) { const cv = ctx.document.createElement('canvas'); cv.width = w; cv.height = hgt; layer.appendChild(cv); }
  ctx.document.body.appendChild(layer);
  h.beat();
  assert.equal(h.requests.length, 2, '心跳满 1 秒发下一拍');
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 1000 }, { frames: 658, costMs: 0.4, pileUploads: 14, pileUploadBytes: 655360 }) });
  html = body(ctx).innerHTML;
  assert.equal(h.stat('帧率').querySelector('.v').innerHTML, '58 fps');
  assert.equal(h.stat('帧率').querySelector('.v').className, 'v zu-rc-green');
  assert.equal(h.stat('场景耗时').querySelector('.v').innerHTML, '0.4ms');
  assert.equal(h.stat('场景耗时').querySelector('.v').className, 'v zu-rc-green', '远低于 16.7ms 预算');
  assert.equal(h.kv('积雪上传').children[1].innerHTML, '2 次/s · 300K/s', '上传速率＝字节差 ÷ 秒差（307200 B/s）');
  assert.equal(h.kv('画布').children[1].innerHTML, '2 · 3.8 MP', '2560×1400 + 512×512 = 3,846,144 像素');
  /* 自动降档：档位前进、原因染黄；暂停（两拍间没有新帧）：帧率卡写「已暂停」 */
  h.beat();
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 2000 }, { frames: 658, qualityTier: 2, qualityReason: 'budget_over_3s' }) });
  html = body(ctx).innerHTML;
  assert.equal(h.stat('帧率').querySelector('.v').innerHTML, '已暂停');
  assert.equal(h.stat('场景耗时').querySelector('.v').innerHTML, '—', '没有新帧：耗时不再代表现状');
  assert.equal(h.stat('质量档位').querySelector('.v').innerHTML, '关近雪');
  assert.equal(h.stat('质量档位').querySelector('.s').innerHTML, '连续 3 秒超预算降档');
  assert.equal(h.stat('质量档位').querySelector('.v').className, 'v zu-rc-yellow');
  ctx.zuRcTipDispose();
});

test('主题页签：采样随页签开停——切走即停并清看门狗，切回立即重发；关闭／销毁后心跳不再采样', () => {
  const h = themeCtx(), ctx = h.ctx;
  open(ctx, 'theme');
  assert.equal(h.requests.length, 1);
  const late = h.requests[0].done;
  h.tip().fire('click', { target: h.tip().querySelector('[data-zu-rc-tab="overview"]') });
  assert.equal(ctx.timers.size, 1, '只剩 Tooltip 心跳：在途请求的看门狗已清');
  h.beat();
  assert.equal(h.requests.length, 1, '不在主题页签：心跳不采样');
  late({ ok: true, diag: themeSample() });
  assert.equal(ctx.zuRcThemeView().kind, 'loading', '切走后到的回执不落地');
  h.tip().fire('click', { target: h.tip().querySelector('[data-zu-rc-tab="theme"]') });
  assert.equal(h.requests.length, 2, '切回主题页签立即重发');
  assert.equal(ctx.timers.size, 2);
  h.reply({ ok: true, diag: themeSample() });
  assert.equal(ctx.zuRcThemeView().kind, 'ok');
  ctx.zuRcTipHideNow();
  assert.equal(ctx.timers.size, 0, '关闭：心跳与看门狗全停');
  assert.equal(ctx.ZU_RC_THEME_S, null, '采样会话作废');
  h.beat();
  assert.equal(h.requests.length, 2);
  open(ctx, 'theme', '', true);
  assert.equal(h.requests.length, 3, '重开：从头采样');
  h.reply({ ok: true, diag: themeSample() });
  ctx.zuRcTipDispose();
  assert.equal(ctx.timers.size, 0);
  assert.equal(ctx.ZU_RC_THEME_S, null, '销毁：采样会话作废');
});

test('主题页签：文档隐藏时不采样（规则 21），切回可见后续上；固定打开期间窗口隐藏的那拍零请求', () => {
  const h = themeCtx(), ctx = h.ctx;
  open(ctx, 'theme');
  h.reply({ ok: true, diag: themeSample() });
  ctx.document.hidden = true;
  h.beat(1000); h.beat(5000);
  assert.equal(h.requests.length, 1, '隐藏期心跳不采样');
  ctx.document.hidden = false;
  h.beat(1000);
  assert.equal(h.requests.length, 2, '切回可见：下一拍照常采样');
});

test('主题页签失败面：一次都没读到画错误原因；读到过之后失败保留上一样本并挂提示；超时由看门狗收场', () => {
  const h = themeCtx(), ctx = h.ctx;
  open(ctx, 'theme');
  h.reply({ ok: false, error: 'invalid_request' });
  let html = body(ctx).innerHTML;
  assert.ok(html.indexOf('读取主题诊断失败：主进程不认识 theme-diag') >= 0, '旧主进程（没热换到这一代）给出可行动的原因');
  assert.equal(h.tip().querySelectorAll('.zu-rc-stat').length, 0, '错误态不画卡片');
  h.beat();
  h.reply({ ok: true, diag: themeSample() });
  assert.ok(body(ctx).innerHTML.indexOf('snowtale · 1.3.2') >= 0);
  h.beat();
  assert.equal(h.requests.length, 3);
  ctx.flush(8000);
  html = body(ctx).innerHTML;
  assert.ok(html.indexOf('snowtale · 1.3.2') >= 0, '超时不清上一样本');
  assert.ok(html.indexOf('最近一次读取失败（主进程 8 秒内没有回执）') >= 0, '超时提示');
  assert.equal([...ctx.timers.values()].filter((t) => t.ms === 8000).length, 0, '看门狗触发后已清');
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 9000 }, { frames: 1200 }) });
  assert.equal(ctx.zuRcThemeView().s.fps, null, '超时之后才到的回执丢弃');
  h.beat();
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 10000 }, { frames: 1200 }) });
  html = body(ctx).innerHTML;
  assert.equal(html.indexOf('最近一次读取失败'), -1, '恢复后提示撤掉');
  assert.equal(h.stat('帧率').querySelector('.v').innerHTML, '—', '超出最大采样间隔，恢复拍只建立基线');
});

test('主题页签分态：主题域未起／原生主题／会话出错／包未在窗口内跑——都不发请求或停下', () => {
  const none = themeCtx({ client: false });
  open(none.ctx, 'theme');
  none.beat(); none.beat();
  assert.equal(none.requests.length, 0);
  assert.ok(body(none.ctx).innerHTML.indexOf('主题域未就绪') >= 0);
  none.ctx.zuRcTipDispose();
  const nat = themeCtx({ doc: themeDoc('builtin.native'), sess: { state: 'idle', instances: [], lastFault: null } });
  open(nat.ctx, 'theme');
  nat.beat(); nat.beat(5000);
  assert.equal(nat.requests.length, 0, '原生主题：零请求（原生用户全程零读取）');
  assert.ok(body(nat.ctx).innerHTML.indexOf('当前使用原生主题，没有动态主题开销。') >= 0);
  nat.ctx.zuRcTipDispose();
  const bad = themeCtx({ sess: { state: 'failed', instances: [], lastFault: { themeId: 'snowtale', code: 'mount_failed' } } });
  open(bad.ctx, 'theme');
  bad.beat(); bad.beat(5000);
  assert.equal(bad.requests.length, 0, '包已不在跑：没有可读的东西');
  assert.ok(body(bad.ctx).innerHTML.indexOf('主题场景运行出错（mount_failed）') >= 0);
  bad.ctx.zuRcTipDispose();
  const idle = themeCtx();
  open(idle.ctx, 'theme');
  idle.reply({ ok: true, diag: { t: THEME_T0, instance: null, theme: null, scene: null, last: null } });
  assert.ok(body(idle.ctx).innerHTML.indexOf('主题包还没有在这个窗口里跑起来') >= 0);
  assert.equal(idle.tip().querySelectorAll('.zu-rc-stat').length, 0);
  idle.ctx.zuRcTipDispose();
});

test('主题页签：不带场景统计的包（frostrink）只画渲染／资源／状态，场景键原样显示；钩子属于试用实例时标出来；动态文本转义', () => {
  const trial = 'b'.repeat(32);
  const h = themeCtx({ sess: { state: 'ready', instances: [{ id: THEME_INST, mode: 'live' }, { id: trial, mode: 'trial', themeId: 'frostrink' }] } }), ctx = h.ctx;
  for (const [id, width] of [[THEME_INST, 2000], [trial, 1000]]) {
    const layer = ctx.document.createElement('div');
    layer.className = 'zu-theme-layer';
    layer.setAttribute('data-zu-theme-instance', id);
    const canvas = ctx.document.createElement('canvas');
    canvas.width = width;
    canvas.height = 1000;
    layer.appendChild(canvas);
    ctx.document.body.appendChild(layer);
  }
  open(ctx, 'theme');
  h.reply({ ok: true, diag: themeSample({ instance: trial, theme: { instances: 2, tickers: 1, listeners: 6, textures: 3, canvases: 1, audioContexts: 0, phase: 'running', scene: '<b>hockey</b>', sceneReason: 'idle', appearance: 'light', dropped: 2, generation: 7 } }, null) });
  const html = body(ctx).innerHTML;
  assert.match(html, /frostrink/);
  assert.equal(h.kv('画布').children[1].innerHTML, '1 · 1.0 MP');
  assert.equal(h.tip().querySelectorAll('.zu-rc-stat').length, 3, '三卡照画');
  assert.equal(h.stat('帧率').querySelector('.v').innerHTML, '—', '包不提供帧计数');
  assert.equal(h.stat('质量档位').querySelector('.s').innerHTML, '包未提供');
  assert.equal(html.indexOf('负载'), -1, '没有场景统计就不画负载段');
  assert.ok(html.indexOf('<span class="zu-rc-tag">试用实例</span>') >= 0, '钩子属于试用实例：标出来');
  assert.equal(h.kv('后端').children[1].innerHTML, '—', '后端来自场景统计：包不提供就是未知');
  assert.equal(html.indexOf('<b>hockey</b>'), -1, '场景键里的 HTML 被转义');
  assert.ok(html.indexOf('&lt;b&gt;hockey&lt;/b&gt; · 空闲') >= 0, '不认识的场景键原样显示（转义后），原因按词表映射');
  assert.equal(h.kv('外观').children[1].innerHTML, '浅色');
  assert.equal(h.kv('丢弃的未知消息').children[1].innerHTML, '2', '丢过消息才占一行');
  assert.equal(h.kv('丢弃的未知消息').children[1].className, 'zu-rc-yellow');
  ctx.zuRcTipDispose();
  const evil = themeCtx({ doc: Object.assign(themeDoc('<img onerror=1>'), { activeThemeIds: ['<img onerror=1>'], locks: { '<img onerror=1>': { themeId: '<img onerror=1>', version: '<script>', digest: 'd' } } }) });
  open(evil.ctx, 'theme');
  evil.reply({ ok: true, diag: themeSample() });
  const e = body(evil.ctx).innerHTML;
  assert.equal(e.indexOf('<img'), -1, '主题 id／版本里的 HTML 被转义');
  assert.ok(e.indexOf('&lt;img onerror=1&gt; · &lt;script&gt;') >= 0);
  evil.ctx.zuRcTipDispose();
});

test('主题页签后端标签：包里的 pixi-<GL>[-<GLSL 变体>] 按真机取值映射（2026-12-21 真机实测 pixi-webgl2-es300）', () => {
  const h = themeCtx();
  open(h.ctx, 'theme');
  for (const [backend, want] of [['pixi-webgl2-es300', 'Pixi · WebGL2 · GLSL es300'], ['pixi-webgl1', 'Pixi · WebGL1'], ['pixi-unknown', 'Pixi · 未知 GL'], ['canvas2d', 'Canvas2D'], ['weird-backend', 'weird-backend']]) {
    h.reply({ ok: true, diag: themeSample({}, { backend }) });
    assert.equal(h.kv('后端').children[1].innerHTML, want, backend);
    h.beat();
  }
  h.requests[h.requests.length - 1].done({ ok: false, error: 'timeout' });   /* 收掉最后一拍在途请求 */
  h.ctx.zuRcTipDispose();
});

test('主题页签 en：页签与卡片／分区文案', () => {
  const h = themeCtx({ lang: 'en' });
  open(h.ctx, 'theme');
  assert.equal(h.tip().querySelector('.zu-rc-tab[data-zu-rc-tab="theme"]').innerHTML, 'Theme');
  h.reply({ ok: true, diag: themeSample() });
  const html = body(h.ctx).innerHTML;
  for (const n of ['Frame rate', 'Scene cost', 'Quality tier', 'full', 'adaptive start', 'Rendering', 'Load', 'Resources', 'Status', 'Flakes', 'Pile uploads', 'Canvases']) {
    assert.ok(html.indexOf(n) >= 0, 'en ' + n);
  }
  assert.equal(h.stat('Quality tier').querySelector('.v').innerHTML, 'full');
  /* 英文档位名「no near snow」比卡内宽（约 112px）长：档位卡的值区放开换行，其余卡保持单行省略 */
  assert.equal(h.stat('Quality tier').className, 'zu-rc-stat zu-rc-statwrap', '档位卡带换行类');
  assert.equal(h.stat('Frame rate').className, 'zu-rc-stat', '其余卡不带');
  assert.ok(h.tip().querySelector('style').innerHTML.indexOf('.zu-rc-tip .zu-rc-statwrap .v{white-space:normal;overflow-wrap:anywhere;line-height:1.15}') >= 0, '换行规则在 Tooltip 样式块里');
  h.beat();
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 1000 }, { frames: 660, qualityTier: 2, qualityReason: 'budget_over_3s' }) });
  assert.equal(h.stat('Quality tier').querySelector('.v').innerHTML, 'no near snow');
  assert.ok(html.indexOf('budget 16.7ms') >= 0);
  h.ctx.zuRcTipDispose();
});

/* ---------- 第 1 轮审查（变异路 6 条存活）补锁：词表、场景行染色、错误码分支、回落副标、可选字段守卫、试用实例排序 ---------- */
test('主题页签词表：档位原因／阶段／暂停原因逐项按词表映射（表驱动，任一词改坏即红）', () => {
  const h = themeCtx();
  open(h.ctx, 'theme');
  let first = true;
  const show = (diag) => { if (!first) h.beat(); first = false; h.reply({ ok: true, diag }); };
  const card = () => h.stat('质量档位').querySelector('.v').innerHTML + '|' + h.stat('质量档位').querySelector('.s').innerHTML;
  const rows = () => h.kv('阶段').children[1].innerHTML + '|' + h.kv('场景').children[1].innerHTML;
  const cases = [
    [{ qualityTier: 0, qualityReason: 'policy_adaptive' }, {}, () => card(), '完整|自适应起点'],
    [{ qualityTier: 1, qualityReason: 'policy_balanced' }, {}, () => card(), '关飞屑|平衡策略'],
    [{ qualityTier: 1, qualityReason: 'budget_under_15s' }, {}, () => card(), '关飞屑|连续 15 秒低于预算升档'],
    [{ qualityTier: 2, qualityReason: 'recovered' }, {}, () => card(), '关近雪|长帧后恢复'],
    [{ qualityTier: 3, qualityReason: 'budget_long_frame' }, {}, () => card(), '简化材质|长帧降档'],
    [{}, { phase: 'mounting' }, () => rows(), '启动中|就绪'],
    [{}, { phase: 'suspended', sceneReason: 'covered' }, () => rows(), '已暂停|就绪 · 被浮层盖住'],
    [{}, { phase: 'suspended', sceneReason: 'visibility' }, () => rows(), '已暂停|就绪 · 窗口不可见'],
    [{}, { scene: 'suspended', sceneReason: 'host_unavailable' }, () => rows(), '运行中|已暂停 · 宿主不可用'],
    [{}, { scene: 'frozen', phase: 'ready' }, () => rows(), '就绪|已冻结'],
    [{}, { appearance: 'light' }, () => h.kv('外观').children[1].innerHTML, '浅色'],
  ];
  for (const [scene, theme, read, want] of cases) {
    show(themeSample({ theme: themeObj(theme) }, scene));
    assert.equal(read(), want, JSON.stringify([scene, theme]));
  }
  h.ctx.zuRcTipDispose();
});

test('主题页签场景行染色：阶段降级或场景出错／降级时染黄，正常运行与单纯暂停不着色', () => {
  const h = themeCtx();
  open(h.ctx, 'theme');
  const cls = () => h.kv('场景').children[1].className;
  h.reply({ ok: true, diag: themeSample() });
  assert.equal(cls(), '', 'running／ready：不着色');
  h.beat(); h.reply({ ok: true, diag: themeSample({ theme: themeObj({ phase: 'degraded', sceneReason: 'budget_long_frame' }) }) });
  assert.equal(cls(), 'zu-rc-yellow', '阶段 degraded');
  assert.equal(h.kv('场景').children[1].innerHTML, '就绪 · 长帧降档');
  h.beat(); h.reply({ ok: true, diag: themeSample({ theme: themeObj({ scene: 'failed' }) }) });
  assert.equal(cls(), 'zu-rc-yellow', '场景 failed');
  h.beat(); h.reply({ ok: true, diag: themeSample({ theme: themeObj({ scene: 'degraded' }) }) });
  assert.equal(cls(), 'zu-rc-yellow', '场景 degraded');
  h.beat(); h.reply({ ok: true, diag: themeSample({ theme: themeObj({ phase: 'suspended', sceneReason: 'covered' }) }) });
  assert.equal(cls(), '', '被浮层盖住的暂停不是问题：不着色');
  h.ctx.zuRcTipDispose();
});

test('主题页签错误原因：窗口不可读、通道不可用、超时与兜底原始码各有针对性文案', () => {
  for (const [error, want] of [['unsupported_host', '当前窗口不是可读取的本地页'], ['receipt_timeout', '主题域通道不可用'], ['unavailable', '主题域通道不可用'],
    ['timeout', '主进程 8 秒内没有回执'], ['init_failed', '错误码 init_failed'], ['diag_failed', '错误码 diag_failed']]) {
    const h = themeCtx();
    open(h.ctx, 'theme');
    h.reply({ ok: false, error });
    assert.ok(body(h.ctx).innerHTML.indexOf('读取主题诊断失败：' + want) >= 0, error + ' → ' + body(h.ctx).innerHTML.slice(0, 120));
    h.ctx.zuRcTipDispose();
  }
});

test('主题页签可选字段：雪花绘制回落原因作为副标显示；包省略 visibleFlakes 时雪花行只给总数、不留「可见 undefined」', () => {
  const h = themeCtx();
  open(h.ctx, 'theme');
  h.reply({ ok: true, diag: themeSample({}, { flakePath: 'sprite', flakePathFallback: 'fx-no-instanced-quad' }) });
  assert.equal(h.kv('雪花绘制').children[1].innerHTML, '精灵 <span class="zu-rc-sub">fx-no-instanced-quad</span>', '副标是真标签不是字面文本');
  h.beat();
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 500 }, { flakePath: 'sprite', flakePathFallback: '<b>glsl:boom</b>' }) });
  assert.equal(h.kv('雪花绘制').children[1].innerHTML, '精灵 <span class="zu-rc-sub">&lt;b&gt;glsl:boom&lt;/b&gt;</span>', '回落原因里的 HTML 被转义');
  h.beat();
  const sc = { frames: 600, costMs: 0.4, qualityTier: 0, qualityReason: 'policy_adaptive', backend: 'pixi-webgl2', flakePath: 'instanced', totalFlakes: 312 };
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 1000 }, sc) });
  assert.equal(h.kv('雪花').children[1].innerHTML, '312');
  h.beat();
  h.reply({ ok: true, diag: themeSample({ t: THEME_T0 + 2000 }, { ...sc, visibleFlakes: 0 }) });
  assert.equal(h.kv('雪花').children[1].innerHTML, '312 · 可见 0', '显式 0 照常显示：缺键与 0 是两回事');
  h.ctx.zuRcTipDispose();
});

test('主题页签试用实例标记：钩子属于试用实例才标、属于实载实例不标；试用实例排在前面时仍按 mode 认实载', () => {
  const TRIAL = 'c'.repeat(32);
  const h = themeCtx({ sess: { state: 'ready', instances: [{ id: TRIAL, mode: 'trial' }, { id: THEME_INST, mode: 'live' }], lastFault: null } });
  open(h.ctx, 'theme');
  h.reply({ ok: true, diag: themeSample({ instance: TRIAL }) });
  assert.ok(h.tip().innerHTML.indexOf('<span class="zu-rc-tag">试用实例</span>') >= 0, '读到的是试用实例的数：标出来');
  h.beat();
  h.reply({ ok: true, diag: themeSample({ instance: THEME_INST, t: THEME_T0 + 1000 }) });
  /* IF-v1 §3.3：按实例各行后，试用实例那一行仍各自带标；主行（「主题」头行）跟样本归属——钩子是实载实例就不标 */
  assert.equal(h.kv('主题').innerHTML.indexOf('试用实例'), -1, '钩子是实载实例：主行不标');
  assert.ok(h.tip().innerHTML.indexOf('实例') >= 0, '多实例时渲染按实例分区');
  h.ctx.zuRcTipDispose();
});

test('文档隐藏时经 API 打开主题页签也不发首拍；切回可见后下一拍才发', () => {
  const h = themeCtx(), ctx = h.ctx;
  ctx.document.hidden = true;
  open(ctx, 'theme');
  assert.equal(h.requests.length, 0, '隐藏期进页签：首拍不发');
  assert.ok(body(ctx).innerHTML.indexOf('正在读取主题诊断') >= 0);
  h.beat(); h.beat();
  assert.equal(h.requests.length, 0, '隐藏期心跳拍也不发');
  ctx.document.hidden = false;
  h.advance(400);
  ctx.flush(1000);   /* 可见后的第一拍心跳（距上一拍只过了 400ms：首拍不受节拍门顺延） */
  assert.equal(h.requests.length, 1, '切回可见：首拍立即发（隐藏期不留节拍痕迹）');
  ctx.zuRcTipDispose();
});
