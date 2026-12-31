'use strict';
/* 套餐额度消耗明细 · DOM 门面测试
 * VM + stub DOM：入口识别与幂等（宿主 4.0.0 弹层结构夹具，93px 窄格默认图标态）、
 * 弹框生命周期、Tab 键盘、Esc 先抽屉后弹框、遮罩关闭、焦点归还、切 kind / 账号 epoch
 * 丢弃在途回包、不可信会话标题 textContent 渲染、记录筛选/翻页/抽屉/导出、
 * 会话分析 KPI 与下钻、数据对照（差值恒 —）、热力日历、设置行、release/disposeAll。
 * 无真实网络、无真库、无凭据。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const CORE = readOverlayPart('05-quota-detail-core.js');
const DIALOG = readOverlayPart('05-quota-detail-dialog.js');
const UI = readOverlayPart('00-ui-a-tokens-and-icons.js');   // 设计 Token / 图标工厂：拼接产物里排在前面，按需前置加载

/* ---------- 最小 DOM 桩（tag/.class/[attr] 复合选择器 + 祖先链匹配） ---------- */
function matchCompound(el, part) {
  if (part === '*') return true;
  const re = /(\*|[a-zA-Z][a-zA-Z0-9-]*)|\.([a-zA-Z0-9_-]+)|\[([^\]]+)\]/g;
  let m, consumed = '', saw = false;
  while ((m = re.exec(part))) {
    consumed += m[0];
    saw = true;
    if (m[1] !== undefined) { if (el.tagName !== m[1].toUpperCase()) return false; }
    else if (m[2] !== undefined) { if (!el.classList.contains(m[2])) return false; }
    else {
      const inner = m[3];
      const eq = inner.indexOf('=');
      if (eq === -1) { if (el.getAttribute(inner) === null) return false; }
      else {
        const k = inner.slice(0, eq);
        const v = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        if (el.getAttribute(k) !== v) return false;
      }
    }
  }
  return saw && consumed === part;
}
function matchParts(el, parts) {
  if (!matchCompound(el, parts[parts.length - 1])) return false;
  let p = el.parentElement;
  let i = parts.length - 2;
  while (i >= 0) {
    while (p && !matchCompound(p, parts[i])) p = p.parentElement;
    if (!p) return false;
    p = p.parentElement;
    i--;
  }
  return true;
}
/* isConnected 在真实 DOM 里按祖先链算：摘掉 / 挂回一个节点，整棵子树一起变。只标直接子节点的话，
 * 「父浮层整层卸载」这类场景在桩里测不出来（入口仍报已连接） */
function setConnected(el, on) { el.isConnected = on; for (const c of el.children) setConnected(c, on); }
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    /* 回链字段不可枚举：assert 失败时 Node 会全深度 inspect 两侧再跑差分，可枚举的 children / parentElement 回链会让输出指数膨胀（docs/rules/tests.md「失败断言的差分炸弹」） */
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentElement', { value: null, writable: true, configurable: true });
    this._class = new Set();
    this._attrs = {};
    this.listeners = new Map();
    this.style = { setProperty: (k, v) => { this.style[k] = v; }, removeProperty: (k) => { delete this.style[k]; }, getPropertyValue: (k) => this.style[k] || '' };
    this._text = '';
    this.value = '';
    this._attrs.title = '';
    this._attrs.type = '';
    this.disabled = false;
    this.scrollTop = 0;
    this.isConnected = false;
    this.id = '';
    this.__width = 600;
    this.__doc = null;
  }
  get classList() {
    const s = this._class;
    return {
      contains: (c) => s.has(c),
      add: (...cs) => cs.forEach((c) => s.add(c)),
      remove: (...cs) => cs.forEach((c) => s.delete(c)),
      toggle: (c, on) => { ((on === undefined) ? !s.has(c) : on) ? s.add(c) : s.delete(c); }
    };
  }
  get className() { return [...this._class].join(' '); }
  set className(v) { this._class = new Set(String(v).split(/\s+/).filter(Boolean)); }
  /* innerHTML 只认「单个 <svg …>…</svg>」（图标工厂 zuIcon 的输出形态，产品代码里唯一的 innerHTML 用法）：
   * 解析开标签属性，产物节点携带原始串供断言；别的形态不解析、按空处理 */
  set innerHTML(v) {
    const html = String(v == null ? '' : v);
    this._html = html;
    this.children = [];
    const m = /^<svg\b([^>]*)>[\s\S]*<\/svg>$/.exec(html.trim());
    if (!m) return;
    const el = new Element('svg');
    el.__doc = this.__doc;
    el._html = html;
    const ar = /([a-zA-Z-:]+)(?:="([^"]*)")?/g;
    let a;
    while ((a = ar.exec(m[1]))) { if (a[1] === 'class') el.className = a[2] || ''; else el.setAttribute(a[1], a[2] === undefined ? '' : a[2]); }
    el.parentElement = this;
    this.children.push(el);
  }
  get innerHTML() { return this._html || ''; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get textContent() {
    let out = this._text || '';
    for (const c of this.children) out += c.textContent;
    return out;
  }
  set textContent(v) { this._text = String(v == null ? '' : v); }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  get type() { return this._attrs.type || ''; }
  set type(v) { this._attrs.type = String(v); }
  get title() { return this._attrs.title || ''; }
  set title(v) { this._attrs.title = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
  removeAttribute(k) { delete this._attrs[k]; }
  appendChild(el) { if (el.parentElement) el.parentElement.removeChild(el); el.parentElement = this; this.children.push(el); setConnected(el, true); return el; }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    if (el === ref) return el;
    if (el.parentElement) el.parentElement.removeChild(el);
    this.children.splice(this.children.indexOf(ref), 0, el);
    el.parentElement = this;
    setConnected(el, true);
    return el;
  }
  removeChild(el) { const i = this.children.indexOf(el); if (i >= 0) this.children.splice(i, 1); el.parentElement = null; setConnected(el, false); return el; }
  replaceChild(n, o) { const i = this.children.indexOf(o); if (i < 0) return o; this.children[i] = n; o.parentElement = null; setConnected(o, false); n.parentElement = this; setConnected(n, true); return o; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  contains(el) { for (let p = el; p; p = p.parentElement) if (p === this) return true; return false; }
  addEventListener(t, fn) { const a = this.listeners.get(t) || []; a.push(fn); this.listeners.set(t, a); }
  removeEventListener(t, fn) { this.listeners.set(t, (this.listeners.get(t) || []).filter((f) => f !== fn)); }
  dispatch(t, ev = {}) {
    const e = Object.assign({
      target: this,
      stopped: false,
      prevented: false,
      stopPropagation() { e.stopped = true; },
      preventDefault() { e.prevented = true; }
    }, ev);
    (this.listeners.get(t) || []).slice().forEach((fn) => fn.call(this, e));
    return e;
  }
  focus() { if (this.__doc) this.__doc.activeElement = this; }
  getBoundingClientRect() { return { width: this.__width, height: 40, top: 0, left: 0, right: this.__width, bottom: 40 }; }
  querySelectorAll(sel) {
    const parts = sel.trim().split(/\s+/);
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (matchParts(c, parts)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function mkDoc() {
  const doc = new Element('#document');
  const body = new Element('body');
  const head = new Element('head');
  doc.body = body;
  doc.head = head;
  doc.appendChild(head);
  doc.appendChild(body);
  doc.documentElement = new Element('html');
  doc.activeElement = body;
  doc.createElement = (t) => { const el = new Element(t); el.__doc = doc; return el; };
  doc.getElementById = (id) => {
    let out = null;
    const walk = (n) => { for (const c of n.children) { if (c.id === id) { out = c; return; } walk(c); if (out) return; } };
    walk(body);
    if (!out) walk(head);
    return out;
  };
  const docL = new Map();
  doc.addEventListener = (t, fn, cap) => { const a = docL.get(t) || []; a.push({ fn, cap }); docL.set(t, a); };
  doc.removeEventListener = (t, fn, cap) => docL.set(t, (docL.get(t) || []).filter((x) => x.fn !== fn || !!x.cap !== !!cap));
  doc.dispatchDoc = (t, ev = {}) => {
    const e = Object.assign({ target: body, stopped: false, prevented: false, stopPropagation() { e.stopped = true; }, preventDefault() { e.prevented = true; } }, ev);
    (docL.get(t) || []).slice().forEach((x) => x.fn(e));
    return e;
  };
  doc.docListenerCount = (t) => (docL.get(t) || []).length;
  return { doc, body, head };
}
const tick = () => new Promise((r) => setTimeout(r, 8));

/* ---------- io 桩 ---------- */
function mkIo(over = {}) {
  const calls = [];
  const manual = [];
  const io = {
    canUse: () => (over.canUse ? over.canUse() : true),
    prefs: () => Object.assign({ supported: true, tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90 }, over.prefs ? over.prefs() : {}),
    request: (action, extra) => {
      calls.push({ action, extra: extra || {} });
      if (over.hold && over.hold(action, extra || {})) {
        return new Promise((res) => manual.push(res));
      }
      const r = over.reply ? over.reply(action, extra || {}) : { ok: true, epoch: 1 };
      return Promise.resolve(r);
    },
    quota: () => null,
    confirm: (t, d, okText) => { (over.confirmed = over.confirmed || []).push([t, okText]); return Promise.resolve(over.confirmOk === undefined ? true : over.confirmOk()); },
    copy: (text) => { (over.copied = over.copied || []).push(text); return Promise.resolve(true); },
    saveText: (name, text, mime) => { (over.saved = over.saved || []).push({ name, text, mime }); return Promise.resolve(true); },
    openSettings: () => { over.settingsOpened = (over.settingsOpened || 0) + 1; },
    rangeDefault: () => over.rangeDefault || '30d'
  };
  return { io, calls, manual, over };
}

function load(extra = {}, opts = {}) {
  const { doc, body, head } = mkDoc();
  const ctx = Object.assign({
    window: {},
    document: doc,
    L: (zh) => zh,
    stale: () => false,
    FATAL: {},
    setTimeout,
    clearTimeout
  }, extra);
  vm.runInNewContext((opts.ui ? UI + '\n' : '') + CORE + '\n' + DIALOG, ctx, { filename: '05-quota-detail.js' });
  return { ctx, doc, body, head };
}

/* ---------- 宿主 4.0.0 「剩余额度」段夹具（真机实测：网格 grid gap-2 grid-cols-3，每格约 93px） ---------- */
function mkMeter(labelText, width) {
  const block = new Element('div');
  block.classList.add('space-y-1.5', 'min-w-0');
  block.__width = width === undefined ? 93 : width;
  const inner = new Element('div');
  inner.classList.add('space-y-0.5', 'text-ui-sm');
  const row = new Element('div');
  row.classList.add('flex', 'min-h-5', 'min-w-0', 'items-center', 'gap-1');
  const span = new Element('span');
  span.classList.add('min-w-0', 'truncate', 'text-foreground-subtle');
  span.textContent = labelText;
  row.appendChild(span);
  const valRow = new Element('div');
  valRow.classList.add('flex');
  const val = new Element('span');
  val.classList.add('text-foreground-subtle');
  val.textContent = '100%';
  valRow.appendChild(val);
  inner.appendChild(row);
  inner.appendChild(valRow);
  block.appendChild(inner);
  const trackOuter = new Element('div');
  trackOuter.classList.add('h-1.5', 'overflow-hidden', 'rounded-full', 'bg-surface-hover');
  block.appendChild(trackOuter);
  block.__labelRow = row;
  return block;
}
function mkSection(opts = {}) {
  const section = new Element('section');
  section.classList.add('border-t', 'border-border', 'pt-2');
  section.__width = 294;
  const grid = new Element('div');
  grid.classList.add('grid', 'gap-2', 'grid-cols-3', 'space-y-3');
  section.appendChild(grid);
  grid.appendChild(mkMeter(opts.en ? '5 hours' : '5 小时'));
  const tool = mkMeter(opts.en ? 'Tool calls' : '工具调用');
  grid.appendChild(tool);
  let mcp = null;
  if (opts.mcp !== false) {
    mcp = new Element('div');
    mcp.classList.add('space-y-1.5', 'min-w-0');
    mcp.__width = 93;
    mcp.setAttribute('data-context-mcp-usage', 'inline');
    mcp.setAttribute('data-context-mcp-layout', 'card');
    const row = new Element('div');
    row.classList.add('flex', 'min-h-5', 'min-w-0', 'items-center');   // 真机：无 gap-1
    const span = new Element('span');
    span.classList.add('min-w-0', 'truncate', 'text-foreground-subtle');
    span.textContent = 'ZCode MCP';
    row.appendChild(span);
    const info = new Element('button');
    info.setAttribute('data-context-mcp-info', 'true');
    info.classList.add('shrink-0');
    row.appendChild(info);
    const trackOuter = new Element('div');
    trackOuter.classList.add('h-1.5', 'overflow-hidden', 'rounded-full');
    mcp.appendChild(row);
    mcp.appendChild(trackOuter);
    grid.appendChild(mcp);
    mcp.__labelRow = row;
  }
  return { section, grid, tool, mcp };
}

/* ---------- 数据回包 ---------- */
const REC_ROW = {
  id: 9, sessionId: 'sess_abc', parentSessionId: null, rootSessionId: 'sess_abc',
  sessionTitle: '演示会话', sessionDeleted: false, sessionKind: 'main', draft: false,
  projectKey: 'proj_x', projectTitle: 'demo', turnId: 'turn_1', turnNumber: 3,
  categoryId: 'web-reader', rawToolName: 'webReader', official: 'verified', transport: 'http',
  /* 时间取「今年的 11-15 09:05」而不是写死年份：fmtDTShort 按是否跨年决定带不带年份，
   * 写死 2026 的话跨年当天（2027-01-01 起）这条记录就变成跨年记录、格内改出 16 字符的全格式（WDA-551）。 */
  timestampMs: new Date(new Date().getFullYear(), 10, 15, 9, 5).getTime(), durationMs: 1500, status: 'completed',
  agentKind: 'main', billing: 'unverified', canLocate: false, locateReason: 'no_verified_navigation'
};
function mkReplies(state) {
  return (action, extra) => {
    const ep = state.epoch;
    if (action === 'quota-detail-summary') {
      return {
        ok: true, epoch: ep, kind: extra.kind, status: 'ready', reason: null,
        summary: { used: 3, limit: 100, remaining: 97, usedPct: 3, resetAtMs: 1770000000, unit: 'calls', period: extra.kind === 'mcp' ? 'day' : 'month' },
        meta: { fetchedAt: '2026-11-30T10:00:00Z', level: 'personal', plan: { productName: 'Max', version: 1 }, unverified: false, ambiguous: false }
      };
    }
    if (action === 'quota-detail-mcp-usage') {
      return {
        ok: true, epoch: ep, kind: 'mcp', status: 'ready', reason: null, fetchedAt: '2026-11-30T10:00:00Z', stale: false,
        mcpUsage: { status: 'ready', reason: null, fetchedAt: '2026-11-30T10:00:00Z', stale: false, summary: { used: 999, limit: 1000, remaining: 1, usedPct: 99.9, resetAtMs: 1770000000, unit: 'calls', period: 'day' } }
      };
    }
    if (action === 'quota-detail-history') {
      return {
        ok: true, epoch: ep, range: extra.range, status: 'ready', reason: null, fetchedAtMs: 1, stale: false,
        coverage: { fromMs: 0, toMsExclusive: 1, granularity: 'day', coverage: 'complete', source: 'server' },
        granularity: 'day',
        xTime: ['12-01', '12-02'], xStartMs: [1764547200000, 1764633600000],
        series: [
          { id: 'search-prime', zh: '联网搜索', en: 'Web search', unit: 'calls', values: [71, 2] },
          { id: 'web-reader', zh: '网页读取', en: 'Web reader', unit: 'calls', values: [35, 1] }
        ]
      };
    }
    if (action === 'quota-detail-local') {
      const win = { fromMs: extra.fromMs, toMs: extra.toMs };
      if (extra.view === 'summary') {
        return { ok: true, epoch: ep, v: 1, ok: true, status: 'ready', reason: null, kind: extra.kind, view: 'summary', range: win, categories: [{ id: 'web-reader', zh: '网页读取', en: 'Web reader', cls: 'official' }], coverage: { firstMs: 1, lastMs: 2 }, data: { calls: 53, running: 0, byStatus: { completed: 50, error: 2, cancelled: 1, running: 0 }, byCategory: { 'web-reader': 26, 'search-prime': 27 }, sessions: 20, unlinkedCalls: 2, unlinkedSessions: 1, candidateCalls: 0, otherCalls: 0 } };
      }
      if (extra.view === 'trend') {
        return { ok: true, epoch: ep, v: 1, ok: true, status: 'ready', reason: null, kind: extra.kind, view: 'trend', range: win, categories: [], coverage: { firstMs: 1, lastMs: 2 }, data: { bucket: 'day', tzName: 'UTC', points: [{ startMs: 1764547200000, endMs: 1764633599999, total: 26, byCategory: {}, state: 'observed' }, { startMs: 1764633600000, endMs: 1764719999999, total: null, byCategory: {}, state: 'missing' }] } };
      }
      if (extra.view === 'records') {
        const rows = state.rows !== undefined ? state.rows : [Object.assign({}, REC_ROW)];
        return { ok: true, epoch: ep, v: 1, ok: true, status: rows.length ? 'ready' : 'empty', reason: null, kind: extra.kind, view: 'records', range: win, categories: [{ id: 'web-reader', zh: '网页读取', en: 'Web reader', cls: 'official' }], coverage: { firstMs: 1, lastMs: 2 }, data: { rows, total: rows.length, nextCursor: state.nextCursor || null } };
      }
      if (extra.view === 'ranking') {
        return { ok: true, epoch: ep, v: 1, ok: true, status: 'ready', reason: null, kind: extra.kind, view: 'ranking', range: win, categories: [], coverage: { firstMs: 1, lastMs: 2 }, data: { dim: extra.dim, merge: extra.merge, calls: 53, rows: [{ key: 'sess_a', label: '会话 A', calls: 8, sessions: 1, lastAtMs: 5, kind: 'session' }], unlinked: { calls: 2, sessions: 1 }, nextOffset: null } };
      }
    }
    if (action === 'quota-detail-snapshots') {
      if (extra.op === 'list') return { ok: true, epoch: ep, days: state.snapDays || [], recording: true, retentionDays: 90, persistent: true, scopeKnown: true };
      if (extra.op === 'export') return { ok: true, epoch: ep, name: 'snaps.json', text: '{"v":1}' };
      if (extra.op === 'clear') return { ok: true, epoch: ep, removed: 3 };
    }
    if (action === 'quota-detail-prefs') return { ok: true, epoch: ep, prefs: Object.assign({ tool: true, mcp: true, local: true, compare: true, snapshot: true, retentionDays: 90 }, extra) };
    return { ok: true, epoch: ep };
  };
}
function defaultLoad(extra = {}) {
  const state = { epoch: 1, nextCursor: null, snapDays: [] };
  const h = load(Object.assign({}, extra.ctx || {}), { ui: !!extra.ui });
  const ioWrap = mkIo(Object.assign({ reply: mkReplies(state) }, extra.io || {}));
  h.state = state;
  h.ioWrap = ioWrap;
  return h;
}
function openRoot(h) {
  return h.body.children.find((c) => c.classList.contains('zu-qd-dlg'));
}

/* ==================== 入口按钮 ==================== */
/* v514 真机定案：入口在「剩余额度」段末尾的独立一行（每格仅 88–93px，塞进标签行会挤窄宿主标签） */
const entryRow = (fx) => fx.section.querySelector('[data-zusage-qd="entries"]');
const entryBtn = (fx, kind) => fx.section.querySelector('button[data-zusage-qd="' + kind + '"]');

test('入口识别：真机 4.0.0 结构下段末尾挂一行两枚文字按钮，aria/标题/文本正确，原生标签行不动', () => {
  const h = defaultLoad();
  const fx = mkSection();
  const before = fx.section.children.length;
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  const btns = fx.section.querySelectorAll('button[data-zusage-qd]');
  assert.equal(btns.length, 2, '恰好两枚入口');
  const row = entryRow(fx);
  assert.ok(row, '入口行存在');
  assert.equal(row.parentElement, fx.section, '挂在「剩余额度」段内');
  assert.equal(fx.section.children.length, before + 1, '段内只多这一个节点');
  assert.equal(fx.section.children[fx.section.children.length - 1], row, '排在网格（进度条）之后');
  assert.deepEqual(Array.from(row.children).map((c) => c.getAttribute('data-zusage-qd')), ['tool', 'mcp'], '工具调用在前、MCP 在后，与两格左右顺序一致');
  const toolBtn = entryBtn(fx, 'tool');
  const mcpBtn = entryBtn(fx, 'mcp');
  assert.ok(toolBtn && mcpBtn);
  assert.equal(toolBtn.getAttribute('aria-label'), '查看工具调用消耗明细');
  assert.equal(mcpBtn.getAttribute('aria-label'), '查看 ZCode MCP 消耗明细');
  assert.equal(mcpBtn.getAttribute('title'), '查看 ZCode MCP 消耗明细');
  assert.equal(toolBtn.getAttribute('type'), 'button');
  assert.ok(toolBtn.classList.contains('zu-qd-entry'));
  assert.ok(String(toolBtn.textContent).includes('工具调用明细'), '工具调用入口可见文案');
  assert.ok(String(mcpBtn.textContent).includes('MCP 明细'), 'MCP 入口可见文案');
  assert.equal(fx.tool.__labelRow.querySelectorAll('button[data-zusage-qd]').length, 0, '宿主标签行里不塞按钮（88px 窄格会把标签挤成省略号）');
  assert.equal(fx.mcp.__labelRow.querySelectorAll('button[data-zusage-qd]').length, 0);
  assert.ok(fx.mcp.__labelRow.querySelector('[data-context-mcp-info]') === fx.mcp.__labelRow.children[1], 'ⓘ 原样保留');   // 身份断言用 ok：不 inspect 操作数
  assert.equal(fx.tool.__labelRow.children[0].textContent, '工具调用', '宿主标签不动');
  assert.equal(fx.tool.__labelRow.children[0].classList.contains('min-w-0'), true, '宿主标签 min-w-0 保留');
  // v514 真机回归：入口样式与弹框共用 #zu-qd-style——弹框从未打开过时挂入口也必须先注入样式节点
  const style = h.head.children.find((c) => c.id === 'zu-qd-style');
  assert.ok(style, '入口挂载即注入样式节点');
  assert.ok(style.textContent.includes('.zu-qd-entry{') && style.textContent.includes('.zu-qd-entries{'), '入口行与按钮规则在样式节点内');
});

test('入口幂等：重复 sync 不翻倍；React 重建（行脱离）后重挂', () => {
  const h = defaultLoad();
  const fx = mkSection();
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  const row = entryRow(fx);
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  assert.equal(fx.section.querySelectorAll('button[data-zusage-qd]').length, 2);
  assert.equal(fx.section.querySelectorAll('[data-zusage-qd="entries"]').length, 1, '入口行只有一个');
  assert.equal(entryRow(fx), row, '同一行复用');
  row.remove();                                            // 宿主重渲染把整行带走
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  assert.ok(entryRow(fx) && entryRow(fx) !== row, '重挂新行');
  assert.equal(fx.section.querySelectorAll('button[data-zusage-qd]').length, 2);
});

test('入口识别：英文宿主文案命中；5 小时格不挂；网格外同标签不挂', () => {
  const h = defaultLoad();
  const fx = mkSection({ en: true });
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  assert.ok(entryBtn(fx, 'tool'));
  assert.equal(fx.grid.children[0].querySelectorAll('button[data-zusage-qd]').length, 0, '5 小时格不挂');
  // 网格外的游离块（同标签同结构）不挂
  const stray = mkMeter('工具调用');
  fx.section.appendChild(stray);
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  assert.equal(stray.querySelectorAll('button[data-zusage-qd]').length, 0, '有 MCP 锚时只认同网格');
});

test('入口安全：缺进度条不挂；缺 MCP 属性且无进度条的同形段不挂；canUse=false / supported=false 不挂', () => {
  const h = defaultLoad();
  const fx = mkSection({ mcp: false });
  fx.tool.children[1].remove();                            // 去掉进度条
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  assert.equal(fx.section.querySelectorAll('button[data-zusage-qd]').length, 0, '无进度条结构佐证失败不挂');
  const h2 = defaultLoad({ io: { canUse: () => false } });
  const fx2 = mkSection();
  h2.ctx.ZuQuotaDetail.syncEntries(fx2.section, h2.ioWrap.io);
  assert.equal(fx2.section.querySelectorAll('button[data-zusage-qd]').length, 0, 'canUse=false 不挂');
  const h3 = defaultLoad({ io: { prefs: () => ({ supported: false }) } });
  const fx3 = mkSection();
  h3.ctx.ZuQuotaDetail.syncEntries(fx3.section, h3.ioWrap.io);
  assert.equal(fx3.section.querySelectorAll('button[data-zusage-qd]').length, 0, '旧主进程 supported=false 不挂');
});

test('入口开关：per-kind 关 → 摘按钮并关该 kind 弹框；tool 不受影响', () => {
  let mcpOn = true;
  const h = defaultLoad({ io: { prefs: () => ({ supported: true, tool: true, mcp: mcpOn, local: true, compare: true, snapshot: false, retentionDays: 90 }) } });
  const fx = mkSection();
  const io = h.ioWrap.io;
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, io);
  h.ctx.ZuQuotaDetail.open('mcp', io);
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true);
  mcpOn = false;
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, io);
  assert.equal(entryRow(fx).querySelectorAll('button[data-zusage-qd="mcp"]').length, 0, '按钮被摘');
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false, '对应弹框被关');
  assert.ok(entryBtn(fx, 'tool'), 'tool 不受影响');
});

test('设计系统适配（v514）：图标经 zuIcon 工厂输出 svg.zu-ico，层级 / 阴影引用 --zu-ui-* Token，Token 样式表随插件样式注入且恰一份', () => {
  // 拼接产物形态：00-ui-a 分片在前，工厂与 Token 可用
  const h = defaultLoad({ ui: true });
  const css = h.ctx.ZU_QD_CSS;
  assert.ok(css.indexOf('z-index:var(--zu-ui-z-modal,2147483647)') > 0, '弹框层级引用 modal Token，带同值回退');
  assert.ok(css.indexOf('z-index:2147483647;') === -1, '裸层级字面量不再出现');
  assert.ok(css.indexOf('box-shadow:var(--zu-ui-sh-popover,0 12px 36px rgba(0,0,0,.4))') > 0, '卡片阴影引用 popover 阴影 Token，Token 缺席期回退原值');
  assert.ok(css.indexOf('box-shadow:0 12px 36px rgba(0,0,0,.4)') === -1, '裸阴影字面量不再出现');
  const fx = mkSection();
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  assert.equal(h.head.children.filter((c) => c.classList.contains('zu-ui-style')).length, 1, 'Token 样式表恰一份');
  h.ctx.ZuQuotaDetail.open('mcp', h.ioWrap.io);
  const svgs = h.body.querySelectorAll('svg.zu-ico');
  assert.equal(svgs.length, 3, '标题（MCP 用 blocks）/ 刷新 / 关闭 三枚图标都出自工厂');
  for (const svg of svgs) {
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24');
    assert.ok(['12', '14', '16'].indexOf(svg.getAttribute('width')) >= 0, '尺寸取阶梯 12 / 14 / 16');
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
  }
  assert.equal(h.head.children.filter((c) => c.classList.contains('zu-ui-style')).length, 1, '打开弹框后 Token 样式表仍恰一份（幂等）');
  assert.equal(h.head.children.filter((c) => c.id === 'zu-qd-style').length, 1, '插件自有样式节点仍恰一份');
});

test('设计系统适配（v514）：切片沙箱里图标工厂缺席时留空占位、不抛错，弹框照常打开', () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true);
  assert.equal(h.body.querySelectorAll('svg.zu-ico').length, 0, '工厂缺席：没有图标也没有自拼的 svg');
  assert.equal(h.head.children.filter((c) => c.classList.contains('zu-ui-style')).length, 0, 'Token 样式表由上游分片负责，缺席时不凭空造');
});

test('入口点击：stopPropagation+preventDefault，经 window 钩子分发当前 facade（热更后旧按钮存活）', () => {
  const h = defaultLoad();
  const fx = mkSection();
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  const opened = [];
  h.ctx.window.__zusageQuotaDetail = { open: (kind, io) => opened.push([kind, io]) };
  const btn = entryBtn(fx, 'tool');
  const ev = btn.dispatch('click');
  assert.equal(ev.stopped, true);
  assert.equal(ev.prevented, true);
  assert.deepEqual(opened, [['tool', h.ioWrap.io]]);
});

/* ==================== 弹框生命周期 ==================== */

test('生命周期：文档级单例、style 幂等、isOpen、aria、no-drag、焦点归还、keydown 挂摘', () => {
  const h = defaultLoad();
  const fx = mkSection();
  const io = h.ioWrap.io;
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, io);
  const opener = entryBtn(fx, 'tool');
  opener.focus();
  h.ctx.ZuQuotaDetail.open('tool', io);
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true);
  const roots = h.body.children.filter((c) => c.classList.contains('zu-qd-dlg'));
  assert.equal(roots.length, 1);
  const root = roots[0];
  assert.equal(root.getAttribute('role'), 'dialog');
  assert.equal(root.getAttribute('aria-modal'), 'true');
  assert.equal(root.getAttribute('aria-labelledby'), 'zu-qd-title');
  assert.equal(root.style['-webkit-app-region'], 'no-drag', '显式 no-drag');
  assert.equal(h.head.children.filter((c) => c.id === 'zu-qd-style').length, 1);
  assert.equal(h.doc.docListenerCount('keydown'), 1, 'open 挂一枚文档级 keydown');
  h.ctx.ZuQuotaDetail.close();
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false);
  assert.equal(root.isConnected, false, '关闭即摘根');
  assert.equal(h.doc.docListenerCount('keydown'), 0, 'close 摘 keydown');
  assert.equal(h.doc.activeElement, opener, '焦点归还仍连接的入口');
  h.ctx.ZuQuotaDetail.open('tool', io);
  h.ctx.ZuQuotaDetail.close();
  h.ctx.ZuQuotaDetail.open('tool', io);
  assert.equal(h.head.children.filter((c) => c.id === 'zu-qd-style').length, 1, 'style 只注入一次');
});

test('遮罩/✕ 关闭；Tab 键盘、焦点圈、方向键切 Tab', () => {
  const h = defaultLoad();
  const io = h.ioWrap.io;
  h.ctx.ZuQuotaDetail.open('tool', io);
  let root = openRoot(h);
  root.dispatch('mousedown', { target: root });
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false, '遮罩点击关闭');
  h.ctx.ZuQuotaDetail.open('tool', io);
  root = openRoot(h);
  root.querySelector('[aria-label="关闭"]').dispatch('click');
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false, '✕ 关闭');
  h.ctx.ZuQuotaDetail.open('tool', io);
  root = openRoot(h);
  // 焦点圈（先测：不触发重建）
  const focusables = [];
  (function walk(n) {
    for (const c of n.children) {
      const tag = (c.tagName || '').toLowerCase();
      if (!c.disabled && (tag === 'button' || tag === 'input' || tag === 'select')) focusables.push(c);
      walk(c);
    }
  })(root);
  h.doc.activeElement = focusables[focusables.length - 1];
  h.doc.dispatchDoc('keydown', { key: 'Tab' });
  assert.equal(h.doc.activeElement, focusables[0], 'Tab 循环回首');
  // 方向键切 Tab（切 Tab 会重建卡片，断言前重查并重聚焦）
  let tabs = root.querySelectorAll('[data-zusage-qd-tab]');
  assert.equal(tabs.length, 4, 'tool 四 Tab（compare 预开）');
  tabs[0].focus();
  h.doc.dispatchDoc('keydown', { key: 'ArrowRight' });
  root = openRoot(h);
  assert.equal(root.querySelector('[data-zusage-qd-tab="overview"]').getAttribute('aria-selected'), 'false');
  assert.equal(root.querySelector('[data-zusage-qd-tab="records"]').getAttribute('aria-selected'), 'true', '右箭头切 Tab');
  tabs = root.querySelectorAll('[data-zusage-qd-tab]');
  tabs[0].focus();
  h.doc.dispatchDoc('keydown', { key: 'Home' });
  root = openRoot(h);
  assert.equal(root.querySelector('[data-zusage-qd-tab="overview"]').getAttribute('aria-selected'), 'true', 'Home 回首个 Tab');
});

test('Tab 集合：compare 关 → 隐藏；mcp 为额度历史且无 compare', () => {
  const h = defaultLoad({ io: { prefs: () => ({ supported: true, tool: true, mcp: true, local: true, compare: false, snapshot: false, retentionDays: 90 }) } });
  const io = h.ioWrap.io;
  h.ctx.ZuQuotaDetail.open('tool', io);
  let root = openRoot(h);
  assert.ok(!root.querySelector('[data-zusage-qd-tab="compare"]'), 'compare 关 → Tab 隐藏');
  h.ctx.ZuQuotaDetail.close();
  h.ctx.ZuQuotaDetail.open('mcp', io);
  root = openRoot(h);
  assert.ok(root.querySelector('[data-zusage-qd-tab="history"]'), 'mcp 是额度历史');
  assert.ok(!root.querySelector('[data-zusage-qd-tab="compare"]'));
  assert.ok(root.textContent.includes('额度历史'));
});

test('旧代 stale 自卫：keydown 自摘且不吞宿主按键', () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  assert.equal(h.doc.docListenerCount('keydown'), 1);
  h.ctx.stale = () => true;                                // 模拟热更后旧代
  h.doc.dispatchDoc('keydown', { key: 'Escape' });
  assert.equal(h.doc.docListenerCount('keydown'), 0, '旧代自摘监听');
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false);
});

/* ==================== 概览与回包准入 ==================== */

test('概览：加载中骨架 → 真实回包才出数字（KPI/进度/重置/来源徽标/分类）', async () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  let root = openRoot(h);
  const body = root.querySelector('.zu-qd-body');
  assert.ok(body.querySelector('.zu-qd-skel'), '加载中先出骨架，不伪造 0');
  await tick();
  root = openRoot(h);
  const t = root.querySelector('.zu-qd-body').textContent;
  assert.ok(t.includes('97'), '剩余 97');
  assert.ok(t.includes('100'), '总量 100');
  assert.ok(t.includes('重置时间'), '重置时间行');
  assert.ok(t.includes('服务端'), '来源标注');
  assert.ok(t.includes('联网搜索') && t.includes('73'), '服务端分类明细（71+2 合计）');
  assert.ok(t.includes('本机'), '本机分区');
  assert.ok(root.textContent.includes('Max'), '副标题套餐名（header 区）');
});

test('旧主进程：supported=false 打开显示需重启壳，不挂入口不发起查询', () => {
  const h = defaultLoad({ io: { prefs: () => ({ supported: false }) } });
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  const root = openRoot(h);
  assert.ok(root.textContent.includes('重启'), '提示需完全重启');
  assert.equal(h.ioWrap.calls.filter((c) => c.action.indexOf('quota-detail') === 0).length, 0, '不发起明细查询');
  h.ctx.ZuQuotaDetail.close();
});

test('切 kind 丢弃在途回包：迟到 tool summary 不渲染进 mcp 弹框', async () => {
  let holdCount = 0;
  const h = load();
  const ioWrap = mkIo({
    hold: () => (holdCount++ === 0),
    reply: mkReplies({ epoch: 1 })
  });
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  assert.equal(ioWrap.manual.length, 1, '首个请求被挂起');
  h.ctx.ZuQuotaDetail.open('mcp', ioWrap.io);              // 切 kind：seq 递增
  ioWrap.manual[0]({ ok: true, epoch: 1, kind: 'tool', status: 'ready', summary: { used: 424242, limit: 100, remaining: -424142, usedPct: 4242 } });
  await tick();
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true);
  const root = openRoot(h);
  assert.ok(!root.textContent.includes('424242'), '迟到回包被令牌丢弃');
  assert.ok(root.querySelector('[data-zusage-qd-tab="history"]'), '当前是 mcp 内容');
});

test('epoch 变化：异号回包丢弃、清账号数据、自动重取；同号新数据照常渲染', async () => {
  const state = { epoch: 1 };
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies(state) });
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick();
  let root = openRoot(h);
  assert.ok(root.textContent.includes('97'));
  const before = ioWrap.calls.length;
  state.epoch = 2;                                         // 账号切换
  root.querySelector('[aria-label="刷新"]').dispatch('click');
  await tick();
  assert.ok(ioWrap.calls.length > before, '已发出重取');
  assert.ok(!openRoot(h).textContent.includes('999'), '异号回包的数据不渲染');
  await tick();
  assert.ok(openRoot(h).textContent.includes('97'), '重取（新 epoch）照常渲染');
});

/* ==================== 记录页 ==================== */

async function openRecords(h, ioWrap) {
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="records"]').dispatch('click');
  await tick();
  return openRoot(h);
}

test('记录页：筛选 payload、nextCursor 翻页、空态、行点开抽屉（定位恒禁用 + 复制）', async () => {
  const state = { epoch: 1, nextCursor: { t: 123, id: 9 } };
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies(state) });
  const root = await openRecords(h, ioWrap);
  let recCall = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.equal(recCall.extra.kind, 'tool');
  assert.equal(recCall.extra.limit, 20);
  assert.ok(recCall.extra.fromMs > 0 && recCall.extra.toMs > 0, '默认范围带窗口');
  assert.ok(root.textContent.includes('演示会话'), '行渲染');
  assert.ok(root.textContent.includes('完成'), '状态列');
  // 翻页
  const pgnBtns = root.querySelectorAll('.zu-qd-pgn button');
  assert.equal(pgnBtns[0].disabled, true, '无上一页');
  assert.equal(pgnBtns[1].disabled, false, '有下一页');
  pgnBtns[1].dispatch('click');
  await tick();
  recCall = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.deepEqual(recCall.extra.cursor, { t: 123, id: 9 }, '游标入 payload');
  // 抽屉
  const root2 = openRoot(h);
  root2.querySelector('tr[data-zusage-qd-row="9"]').dispatch('click');
  const drawer = root2.querySelector('.zu-qd-drawer');
  assert.ok(drawer, '抽屉打开');
  assert.ok(drawer.textContent.includes('webReader'), '工具原名');
  assert.ok(drawer.textContent.includes('未验证'), '计费状态恒未验证');
  assert.ok(drawer.textContent.includes('http'), '传输方式');
  const dBtns = drawer.querySelectorAll('button');
  const copyBtn = dBtns[1];                                // [0] 是抽屉关闭 ✕
  const locBtn = dBtns[2];
  assert.equal(locBtn.disabled, true, '「在 ZCode 中打开」恒禁用');
  assert.ok(locBtn.title.includes('会话跳转通道'), '禁用带原因');
  copyBtn.dispatch('click');
  await tick();
  assert.deepEqual(ioWrap.over.copied, ['sess_abc'], '复制会话 ID 走 io.copy');
  h.doc.dispatchDoc('keydown', { key: 'Escape' });
  assert.ok(!openRoot(h).querySelector('.zu-qd-drawer'), 'Esc 先关抽屉');
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true, '弹框仍在');
  h.doc.dispatchDoc('keydown', { key: 'Escape' });
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false, '再 Esc 关弹框');
});

test('记录页抽屉：caps.locate 开启时可点击跳转主会话；已删除会话禁用并说明原因', async () => {
  const rows = [
    {
      id: 1, sessionId: 'sess_sub_1', parentSessionId: 'sess_main_1', rootSessionId: 'sess_main_1',
      sessionTitle: '子代理任务', sessionDeleted: false, turnNumber: 2, categoryId: 'web-reader',
      rawToolName: 'webReader', official: true, transport: 'http', timestampMs: 1700000000000,
      durationMs: 120, status: 'completed', agentKind: 'subagent', billing: 'unverified',
      canLocate: true, locateReason: null, locateSessionId: 'sess_main_1',
    },
    {
      id: 2, sessionId: 'sess_gone', parentSessionId: null, rootSessionId: null,
      sessionTitle: null, sessionDeleted: true, turnNumber: null, categoryId: 'search-prime',
      rawToolName: 'WebSearch', official: true, transport: 'http', timestampMs: 1700000000000,
      durationMs: 80, status: 'completed', agentKind: null, billing: 'unverified',
      canLocate: false, locateReason: 'session_deleted', locateSessionId: null,
    },
  ];
  const state = { epoch: 1, rows };
  const h = load();
  const baseReply = mkReplies(state);
  const ioWrap = mkIo({
    prefs: () => ({ supported: true, tool: true, mcp: true, local: true, compare: true, locate: true, locateReason: null }),
    reply: (action, extra) => {
      if (action === 'quota-detail-caps') return { ok: true, v: 1, epoch: 1, caps: { locate: true, locateReason: null } };
      if (action === 'quota-detail-locate') return { ok: true, sessionId: extra.sessionId };
      return baseReply(action, extra);
    },
  });
  const root = await openRecords(h, ioWrap);
  // 1. 子会话记录：按钮可用，点击发送 locateSessionId (sess_main_1)
  root.querySelector('tr[data-zusage-qd-row="1"]').dispatch('click');
  const drawer1 = root.querySelector('.zu-qd-drawer');
  const locBtn1 = drawer1.querySelectorAll('button')[2];
  assert.equal(locBtn1.disabled, false, 'caps.locate + canLocate 为真时可点击');
  assert.ok(drawer1.textContent.includes('所属主会话'), '子会话提示打开所属主会话');
  locBtn1.dispatch('click');
  await tick();
  const locCalls = ioWrap.calls.filter((c) => c.action === 'quota-detail-locate');
  assert.equal(locCalls.length, 1);
  assert.equal(locCalls[0].extra.sessionId, 'sess_main_1');
  assert.ok(drawer1.textContent.includes('已打开'));
  // 2. 已删除会话：按钮禁用并显示 session_deleted 文案
  root.querySelector('tr[data-zusage-qd-row="2"]').dispatch('click');
  const drawer2 = root.querySelector('.zu-qd-drawer');
  const locBtn2 = drawer2.querySelectorAll('button')[2];
  assert.equal(locBtn2.disabled, true, '已删除会话按钮禁用');
  assert.ok(drawer2.textContent.includes('原会话已删除或不存在'));
});

test('记录页抽屉：授权按钮点击触发 quota-detail-grant 并临时让出弹框显示', async () => {
  const rows = [
    {
      id: 1, sessionId: 'sess_main_1', parentSessionId: null, rootSessionId: 'sess_main_1',
      sessionTitle: '主会话', sessionDeleted: false, turnNumber: 1, categoryId: 'web-reader',
      rawToolName: 'webReader', official: true, transport: 'http', timestampMs: 1700000000000,
      durationMs: 100, status: 'completed', agentKind: 'main', billing: 'unverified',
      canLocate: true, locateReason: null, locateSessionId: 'sess_main_1',
    },
  ];
  const state = { epoch: 1, rows };
  const h = load();
  const baseReply = mkReplies(state);
  let holdGrant = null;
  const ioWrap = mkIo({
    prefs: () => ({ supported: true, tool: true, mcp: true, local: true, compare: true, locate: true, locateReason: null, grantSupported: true, sessionsGranted: false }),
    reply: (action, extra) => {
      if (action === 'quota-detail-caps') return { ok: true, v: 1, epoch: 1, caps: { locate: true, locateReason: null, grantSupported: true, sessionsGranted: false } };
      if (action === 'quota-detail-grant') return new Promise((res) => { holdGrant = res; });
      return baseReply(action, extra);
    },
  });
  const root = await openRecords(h, ioWrap);
  root.querySelector('tr[data-zusage-qd-row="1"]').dispatch('click');
  const drawer = root.querySelector('.zu-qd-drawer');
  const grantBtn = drawer.querySelectorAll('button')[3];
  assert.ok(grantBtn && grantBtn.textContent.includes('授权会话跳转'), '显示授权按钮');
  grantBtn.dispatch('click');
  await tick();
  assert.equal(root.style.display, 'none', '弹窗等待授权期间弹框让位');
  h.doc.dispatchDoc('keydown', { key: 'Escape' });
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true, '授权期间 Esc 不关闭弹框');
  holdGrant({ ok: true, granted: true });
  await tick();
  assert.equal(root.style.display, 'flex', '授权完成后弹框恢复');
  assert.ok(drawer.textContent.includes('已授予会话权限'));
  assert.equal(drawer.querySelectorAll('button').length, 3, '获权后收起授权按钮');
});

test('记录页：空态不伪造行；搜索 250ms 去抖进 q；不可用显示原因码文案', async () => {
  const state = { epoch: 1, rows: [] };
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies(state) });
  const root = await openRecords(h, ioWrap);
  assert.ok(root.textContent.includes('暂无'), '空态');
  // 搜索去抖
  const input = root.querySelector('input');
  input.value = 'webReader';
  input.dispatch('input');
  const count = () => ioWrap.calls.filter((c) => c.extra.view === 'records').length;
  const n0 = count();
  await tick();
  assert.equal(count(), n0, '去抖窗口内不发');
  await new Promise((r) => setTimeout(r, 300));
  const last = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.equal(last.extra.q, 'webReader');
  h.ctx.ZuQuotaDetail.close();
  // 不可用
  const h2 = load();
  const io2 = mkIo({
    reply: (action, extra) => {
      if (action === 'quota-detail-local' && extra.view === 'records') return { ok: true, epoch: 1, v: 1, ok: true, status: 'unavailable', reason: 'db_locked' };
      return mkReplies({ epoch: 1 })(action, extra);
    }
  });
  await openRecords(h2, io2);
  assert.ok(openRoot(h2).textContent.includes('用量库正忙'), 'db_locked 文案');
});

test('记录页抽屉：从正文区顶边起算，不盖住标题栏与页签（v514 真机回归：抽屉盖住 ✕ 致弹框关不掉）', async () => {
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies({ epoch: 1, nextCursor: null }) });
  const root = await openRecords(h, ioWrap);
  const bodyEl = root.querySelector('.zu-qd-body');
  assert.ok(bodyEl, '正文区存在');
  bodyEl.offsetTop = 110;                                   // 夹具：标题栏 + 页签占 110px
  root.querySelector('tr[data-zusage-qd-row="9"]').dispatch('click');
  const drawer = root.querySelector('.zu-qd-drawer');
  assert.ok(drawer, '抽屉打开');
  assert.equal(drawer.parentElement.classList.contains('zu-qd-card'), true, '抽屉仍是卡片子节点');
  assert.equal(drawer.style.top, '110px', '抽屉 top = 正文区顶边，不再从卡片顶边（0）起算盖住标题栏');
  bodyEl.offsetTop = 0;
  root.querySelector('tr[data-zusage-qd-row="9"]').dispatch('click');
  assert.equal(root.querySelector('.zu-qd-drawer').style.top, '0px', '正文区顶边为 0 时回到 0');
});

test('记录页：XSS 会话标题按 textContent 渲染，不产生元素', async () => {
  const h = load();
  const ioWrap = mkIo({
    reply: (action, extra) => {
      const r = mkReplies({ epoch: 1 })(action, extra);
      if (action === 'quota-detail-local' && extra.view === 'records') {
        r.data.rows = [Object.assign({}, REC_ROW, { sessionTitle: '<img src=x onerror=alert(1)>' })];
      }
      return r;
    }
  });
  const root = await openRecords(h, ioWrap);
  assert.equal(root.querySelectorAll('img').length, 0, '无 img 元素');
  let found = false;
  (function walk(n) {
    for (const c of n.children) {
      if (c.tagName === 'DIV' && c.textContent === '<img src=x onerror=alert(1)>') found = true;
      walk(c);
    }
  })(root.querySelector('.zu-qd-body'));
  assert.ok(found, '原样文本渲染');
});

test('记录页导出：CSV 防公式注入 + JSON 形状（元数据、billing 恒 unverified）', async () => {
  const h = load();
  const ioWrap = mkIo({
    reply: (action, extra) => {
      const r = mkReplies({ epoch: 1 })(action, extra);
      if (action === 'quota-detail-local' && extra.view === 'records') {
        r.data.rows = [Object.assign({}, REC_ROW, { sessionTitle: '=1+1' })];
        r.data.nextCursor = null;
      }
      return r;
    }
  });
  const root = await openRecords(h, ioWrap);
  const btns = root.querySelectorAll('.zu-qd-pgn button');
  btns[btns.length - 2].dispatch('click');                 // 导出 CSV
  await tick();
  assert.equal(ioWrap.over.saved.length, 1);
  const csv = ioWrap.over.saved[0];
  assert.ok(csv.name.endsWith('.csv') && csv.name.includes('tool'));
  assert.equal(csv.mime, 'text/csv');
  assert.ok(csv.text.startsWith('\ufeff'), 'BOM');
  assert.ok(csv.text.includes("'=1+1"), '公式注入前缀');
  assert.ok(csv.text.includes('unverified'));
  btns[btns.length - 1].dispatch('click');                 // 导出 JSON
  await tick();
  const js = ioWrap.over.saved[1];
  assert.ok(js.name.endsWith('.json') && js.mime === 'application/json');
  const parsed = JSON.parse(js.text);
  assert.equal(parsed.v, 1);
  assert.equal(parsed.view, 'records');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].billing, 'unverified');
  assert.equal(parsed.rows[0].sessionTitle, '=1+1');
  assert.ok(!('rawError' in parsed.rows[0]) && !('prompt' in parsed.rows[0]), '无正文/错误原文字段');
});

/* ==================== 会话分析 ==================== */

test('会话分析：KPI 来自 summary、排行行、未关联桶、merge 切换与下钻返回', async () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="sessions"]').dispatch('click');
  await tick();
  let root = openRoot(h);
  const t = root.querySelector('.zu-qd-body').textContent;
  assert.ok(t.includes('53'), '调用 KPI');
  assert.ok(t.includes('20'), '会话 KPI');
  assert.ok(t.includes('8'), '最高单项 KPI');
  assert.ok(t.includes('会话 A'), '排行标签');
  assert.ok(t.includes('未关联会话'), '未关联桶单独展示');
  // merge 切 parent
  const sels = root.querySelectorAll('.zu-qd-tb select');
  const mg = sels[sels.length - 1];
  mg.value = 'parent';
  mg.dispatch('change');
  await tick();
  let lastRank = h.ioWrap.calls.filter((c) => c.extra.view === 'ranking').pop();
  assert.equal(lastRank.extra.merge, 'parent');
  // 下钻
  root = openRoot(h);
  root.querySelector('.zu-qd-rank').dispatch('click');
  await tick();
  const recCall = h.ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.equal(recCall.extra.session, 'sess_a', '会话筛选预置');
  root = openRoot(h);
  assert.ok(root.querySelector('.zu-qd-crumb'), '面包屑在场');
  root.querySelector('.zu-qd-crumb button').dispatch('click');
  await tick();
  root = openRoot(h);
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true);
  assert.ok(!root.querySelector('.zu-qd-crumb'), '返回后面包屑消失');
  assert.ok(root.querySelector('[data-zusage-qd-tab="records"]'), '仍在记录 Tab');
});

/* ==================== 数据对照 ==================== */

test('数据对照：服务端分类行、缺失侧 —、差值恒 —、KPI 与固定脚注', async () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="compare"]').dispatch('click');
  await tick();
  await tick();
  const root = openRoot(h);
  const tbody = root.querySelector('.zu-qd-body tbody');
  assert.ok(tbody, '对照表渲染');
  const rows = tbody.children;
  assert.equal(rows.length, 2, '服务端两类');
  const t0 = rows[0].textContent;
  const t1 = rows[1].textContent;
  assert.ok(t0.includes('73') && t0.includes('27'), 'search-prime 服务端 73（71+2）/ 本机 27');
  assert.ok(t0.split('—').length >= 2, '差值列恒 —');
  assert.ok(t1.includes('36') && t1.includes('26'), 'web-reader 服务端 36（35+1）/ 本机 26');
  assert.ok(root.textContent.includes('归属未确认，不计算差值'));
  assert.ok(root.textContent.includes('不代表漏记或其他设备'));
  assert.ok(root.textContent.includes('单位：次') || root.textContent.includes('账号范围'), 'scope 行');
});

/* ==================== 额度历史（mcp） ==================== */

function snapDaysFixture() {
  const today = new Date();
  const y = today.getFullYear(), m = today.getMonth();
  const key = (d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const days = [
    { periodKey: key(3), used: 0, limit: 1000, samples: 1, fetchedAtMs: new Date(y, m, 3, 9).getTime() },
    { periodKey: key(5), used: 60, limit: 1000, samples: 2, fetchedAtMs: new Date(y, m, 5, 9).getTime() },
    { periodKey: key(7), used: 3, limit: 100, samples: 1, anomaly: true, fetchedAtMs: new Date(y, m, 7, 9).getTime() }
  ];
  const tk = today.getDate();
  if (!days.find((d) => d.periodKey === key(tk))) days.push({ periodKey: key(tk), used: 5, limit: 500, samples: 1, fetchedAtMs: Date.now() });
  else days.find((d) => d.periodKey === key(tk)).used = 5;
  // 今天这一行的日内观测点（今日累计曲线用）：上午 3 点、中午 12 点、现在
  const todayRow = days.find((d) => d.periodKey === key(tk));
  todayRow.obs = [{ t: new Date(y, m, tk, 9, 0).getTime(), used: 1 }, { t: new Date(y, m, tk, 12, 0).getTime(), used: 3 }, { t: Date.now(), used: 5 }];
  return days;
}
function mcpSnapIo(snapDays, over = {}) {
  return mkIo(Object.assign({
    prefs: () => ({ supported: true, tool: true, mcp: true, local: true, compare: true, snapshot: true, retentionDays: 90 }),
    reply: (action, extra) => {
      if (action === 'quota-detail-snapshots' && extra.op === 'list') return { ok: true, epoch: 1, days: snapDays, recording: true, retentionDays: 90, persistent: true, scopeKnown: true };
      return mkReplies({ epoch: 1 })(action, extra);
    }
  }, over));
}
async function openHistory(h, ioWrap) {
  h.ctx.ZuQuotaDetail.open('mcp', ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="history"]').dispatch('click');
  await tick();
  return openRoot(h);
}

test('额度历史：未开快照 → 空态说明 + 打开设置按钮（io.openSettings）', async () => {
  const h = defaultLoad();                                 // snapshot 缺省关
  const root = await openHistory(h, h.ioWrap);
  assert.ok(root.textContent.includes('未开启'), '空态说明');
  const go = [...root.querySelectorAll('.zu-qd-empty button')].pop();
  go.dispatch('click');
  assert.equal(h.ioWrap.over.settingsOpened, 1, '转跳 ⚙ 设置');
});

test('额度历史：月网格（缺失/零/值/部分角标/异常描边）、当日分母、脚注、导出与清理', async () => {
  const h = load();
  const ioWrap = mcpSnapIo(snapDaysFixture());
  const root = await openHistory(h, ioWrap);
  const cells = root.querySelectorAll('.zu-qd-hc');
  assert.ok(cells.length >= 28, '整月网格');
  assert.ok(cells.some((c) => c.classList.contains('zu-qd-hmiss')), '缺失格（虚线 —）');
  const zero = cells.find((c) => c.textContent.indexOf('0') >= 0 && !c.classList.contains('zu-qd-hmiss') && c.getAttribute('title'));
  assert.ok(zero, '观测为零显 0 且有观测');
  assert.ok(zero.title.includes('1,000'), '分母是当日自己的 limit');
  assert.ok(cells.some((c) => c.classList.contains('zu-qd-hanom')), '异常描边');
  assert.ok(cells.some((c) => c.classList.contains('zu-qd-hpart')), '今日部分观测角标');
  assert.ok(root.textContent.includes('不可相加'), '快照脚注');
  assert.ok(root.textContent.includes('未观测'), '缺失 KPI 注记');
  // 导出 / 清理
  const ex = [...root.querySelectorAll('.zu-qd-body button')].find((b) => b.textContent.indexOf('导出 JSON') >= 0);
  const clr = [...root.querySelectorAll('.zu-qd-body button')].find((b) => b.textContent.indexOf('清理本账号快照') >= 0);
  assert.ok(ex && clr);
  ex.dispatch('click');
  await tick();
  assert.equal(ioWrap.over.saved.length, 1);
  assert.ok(ioWrap.over.saved[0].name.endsWith('.json'));
  assert.equal(ioWrap.over.saved[0].text, '{"v":1}');
  clr.dispatch('click');
  await tick();
  assert.equal(ioWrap.over.confirmed.length, 1, '清理先确认');
  assert.equal(ioWrap.calls.filter((c) => c.action === 'quota-detail-snapshots' && c.extra.op === 'clear').length, 1, '确认后清理');
});

/* ==================== release / disposeAll ==================== */

test('release：摘本实例按钮并关本实例弹框；disposeAll 清根/样式/按钮/监听', async () => {
  const h = defaultLoad();
  const fx = mkSection();
  h.body.appendChild(fx.section);                          // release/disposeAll 走 document 级查询
  const io = h.ioWrap.io;
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, io);
  h.ctx.ZuQuotaDetail.open('tool', io);
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), true);
  h.ctx.ZuQuotaDetail.release(io);
  assert.equal(h.ctx.ZuQuotaDetail.isOpen(), false, '本实例弹框被关');
  assert.equal(fx.section.querySelectorAll('button[data-zusage-qd]').length, 0, '按钮被摘');
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, io);
  h.ctx.ZuQuotaDetail.open('tool', io);
  assert.equal(h.doc.docListenerCount('keydown'), 1);
  h.ctx.ZuQuotaDetail.disposeAll();
  assert.equal(h.body.children.filter((c) => c.classList.contains('zu-qd-dlg')).length, 0);
  assert.equal(h.head.children.filter((c) => c.id === 'zu-qd-style').length, 0, '样式节点摘除');
  assert.equal(fx.section.querySelectorAll('button[data-zusage-qd]').length, 0);
  assert.equal(h.doc.docListenerCount('keydown'), 0, 'keydown 已摘');
});

/* ==================== 独立审查回归（v514） ==================== */

/* Python 的 byCategory 是 {id: 次数} 字典（zusage.py tool-usage summary 实测）。此前的夹具写成数组，
 * 两端各自测试都绿、拼起来本机分类恒空——默认夹具改成生产形状，让每一例都走真实契约。 */

test('契约：本机分类来自 Python 字典形状——概览「本机 · 设备范围」与数据对照本机列都出数', async () => {
  const h = defaultLoad();
  const ioWrap = h.ioWrap;
  const lastSummary = () => ioWrap.calls.filter((c) => c.action === 'quota-detail-local' && c.extra.view === 'summary').pop();
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick(); await tick();
  assert.ok(lastSummary(), '概览请求了本机汇总');
  const reply = await ioWrap.over.reply('quota-detail-local', Object.assign({ view: 'summary' }, lastSummary().extra));
  assert.equal(Array.isArray(reply.data.byCategory), false, '夹具与 Python 同形：字典而不是数组');
  const root = openRoot(h);
  assert.ok(root.textContent.includes('本机 · 设备范围'), '本机分段标题在');
  const localCats = Array.from(root.querySelectorAll('.zu-qd-cat')).filter((c) => c.textContent.includes('网页读取') || c.textContent.includes('联网搜索'));
  assert.ok(localCats.length >= 2, '本机分类两行已渲染（字典归一成行）');
  assert.ok(localCats.some((c) => c.textContent.includes('27')) && localCats.some((c) => c.textContent.includes('26')), '本机次数来自字典值');
  root.querySelector('[data-zusage-qd-tab="compare"]').dispatch('click');
  await tick(); await tick();
  const rows = openRoot(h).querySelector('.zu-qd-body tbody').children;
  assert.ok(rows.length >= 2, '对照表两行');
  assert.ok(rows[0].textContent.includes('73') && rows[0].textContent.includes('27'), 'search-prime：服务端 73 / 本机 27');
  assert.ok(rows[1].textContent.includes('36') && rows[1].textContent.includes('26'), 'web-reader：服务端 36 / 本机 26');
});

test('记录页：信封状态不得覆盖状态筛选值（真机缺陷：下拉框空白 + 下一次请求带非法 status）', async () => {
  const state = { epoch: 1, nextCursor: { t: 5, id: 5 } };
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies(state) });
  const root = await openRecords(h, ioWrap);
  await tick();
  const sels = root.querySelectorAll('.zu-qd-tb select');       // 顺序：范围、分类、状态、代理、会话、项目、条数
  assert.equal(sels.length, 7, '工具条七个下拉');
  assert.equal(sels[2].value, '', '首次加载后状态筛选仍是「全部状态」（空串）');
  root.querySelectorAll('.zu-qd-pgn button')[1].dispatch('click');   // 下一页 → 再发一次本机查询
  await tick(); await tick();
  const rec = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.equal(rec.extra.status, undefined, '请求不带被信封状态污染的 status（Python 枚举会判 bad_request）');
  assert.deepEqual(rec.extra.cursor, { t: 5, id: 5 }, '游标照常');
  assert.equal(openRoot(h).querySelectorAll('.zu-qd-tb select')[2].value, '', '重绘后状态筛选框仍显示首项');
});

test('记录页：失败原因取 reason——库被锁显示「用量库正忙」，不是「查询输出异常」', async () => {
  for (const [reply, expected] of [
    [{ ok: false, status: 'unavailable', reason: 'db_locked' }, '用量库正忙'],
    [{ v: 1, ok: false, status: 'unavailable', reason: 'db_missing', range: null, categories: [], coverage: null, data: null }, '本机用量库不存在'],
    [{ ok: false, status: 'unavailable', reason: 'timeout' }, '查询超时'],
    [{ ok: true, epoch: 1, v: 1, status: 'unavailable', reason: 'no_table', kind: 'tool', view: 'records', range: null, categories: [], coverage: null, data: null }, '用量表尚未建立'],
  ]) {
    const h = load();
    const ioWrap = mkIo({ reply: (action, extra) => (action === 'quota-detail-local' ? Object.assign({ id: 'x' }, reply) : { ok: true, epoch: 1, kind: extra.kind, status: 'ready', summary: null }) });
    const root = await openRecords(h, ioWrap);
    await tick();
    assert.ok(root.textContent.includes(expected), `原因文案：${expected}（实际：${root.textContent.slice(-80)}）`);
    assert.ok(!root.textContent.includes('查询输出异常'), '不落进 bad_output 兜底');
    h.ctx.ZuQuotaDetail.close();
  }
});

test('epoch：账号代际变化后重取，上一轮迟到的回包不渲染（独立审查变异 c 补锁）', async () => {
  const state = { epoch: 1 };
  const h = load();
  const base = mkReplies(state);
  const ioWrap = mkIo({
    reply: base,
    // 换代后刷新这一轮里，把「本机趋势」请求挂起（晚于其它回包到达）
    hold: (action, extra) => action === 'quota-detail-local' && extra.view === 'trend' && state.epoch === 2 && ioWrap.manual.length === 0,
  });
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick(); await tick();
  const summaries = () => ioWrap.calls.filter((c) => c.action === 'quota-detail-summary').length;
  assert.equal(summaries(), 1, '打开时取过一次账号摘要（epoch 1）');
  assert.ok(openRoot(h).textContent.includes('97'), '旧代数据已渲染');
  state.epoch = 2;                                          // 账号切换
  openRoot(h).querySelector('[aria-label="刷新"]').dispatch('click');
  await tick(); await tick(); await tick();
  assert.equal(summaries(), 3, '打开 1 次 + 刷新 1 次 + 异号回包触发整页重取 1 次（没有重取就是 2 次）');
  assert.equal(ioWrap.manual.length, 1, '换代后第一轮的本机趋势请求被挂起');
  // 上一轮（旧代 tok）迟到回包：带着夸张的数值，渲染出来就会被看见
  const late = base('quota-detail-local', { view: 'trend', kind: 'tool', fromMs: 1, toMs: 2 });
  late.data = Object.assign({}, late.data, { points: Array.from({ length: 30 }, (_, i) => ({ startMs: i, endMs: i + 1, total: 987654, byCategory: { 'web-reader': 987654 }, state: 'observed' })) });
  ioWrap.manual[0](late);
  await tick(); await tick();
  const txt = openRoot(h).textContent;
  assert.ok(!txt.includes('987,654') && !txt.includes('987654'), '迟到回包的数据不渲染');
});

/* 跨语言契约：真实的 zusage.py tool-usage 输出直接喂给渲染端（合成库；无 Python 时跳过）。
 * 解释器按 Windows 夹具约定取（tests.md §1）：Windows 没有 python3 别名，写死 python3 会让这条契约在本平台恒跳过。 */
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON || process.env.PYTHON3 || (process.platform === 'win32' ? 'python' : 'python3');
const ZUSAGE_PY = path.join(__dirname, '..', 'zusage.py');
const PY_DDL = `
import sqlite3, sys, time
con = sqlite3.connect(sys.argv[1])
con.executescript("""
CREATE TABLE tool_usage(id text primary key, session_id text not null, turn_id text, trace_id text, tool_call_id text not null,
 tool_name text not null, side_effect_scope text, read_only integer, destructive integer, approval_status text,
 status text not null check(status in ('running','completed','error','cancelled')), started_at integer not null, first_output_at integer,
 completed_at integer, duration_ms integer, time_to_first_output_ms integer, exit_code integer, output_bytes integer not null default 0,
 stdout_bytes integer not null default 0, stderr_bytes integer not null default 0, truncated integer not null default 0,
 retry_count integer not null default 0, retryable integer not null default 0 check(retryable in (0,1)), cancelled_by_user integer not null default 0,
 error_type text, error_code text, error_message text);
CREATE UNIQUE INDEX tool_usage_session_tool_call_idx on tool_usage(session_id, tool_call_id);
CREATE INDEX tool_usage_started_tool_idx on tool_usage(started_at, tool_name);
CREATE INDEX tool_usage_session_turn_idx on tool_usage(session_id, turn_id);
CREATE TABLE session(id text primary key, project_id text not null, workspace_id text, parent_id text, slug text not null, directory text not null,
 path text, title text not null, version text not null, share_url text, summary_additions integer, summary_deletions integer, summary_files integer,
 summary_diffs text, revert text, permission text, time_created integer not null, time_updated integer not null, time_compacting integer, time_archived integer,
 task_type text not null default 'interactive', title_source text not null default 'first_input' check(title_source in ('default','first_input','generated','custom')),
 title_message_id text, time_title_updated integer, trace_id text, time_deleted integer, last_outcome text);
CREATE TABLE turn_usage(session_id text not null, turn_id text not null, trace_id text, user_message_id text, status text not null,
 started_at integer not null, first_model_start_at integer, first_token_at integer, completed_at integer, duration_ms integer, time_to_first_token_ms integer,
 model_request_count integer not null default 0, model_retry_count integer not null default 0, tool_call_count integer not null default 0, tool_error_count integer not null default 0,
 input_tokens integer not null default 0, output_tokens integer not null default 0, reasoning_tokens integer not null default 0,
 cache_creation_input_tokens integer not null default 0, cache_read_input_tokens integer not null default 0, computed_total_tokens integer not null default 0,
 retryable integer not null default 0, cancelled_by_user integer not null default 0, context_exceeded integer not null default 0, error_type text, error_code text, primary key(session_id, turn_id));
""")
now = int(time.time() * 1000); day = 86400000
con.execute("INSERT INTO session(id, project_id, slug, directory, title, version, time_created, time_updated, task_type) VALUES ('sess_py_main','p','s','/tmp/py-proj','契约主会话','1',?,?,'interactive')", (now - day, now))
con.execute("INSERT INTO session(id, project_id, slug, directory, title, version, time_created, time_updated, task_type, parent_id) VALUES ('sess_py_child','p','s','/tmp/py-proj','合约子代理','1',?,?,'subagent_child','sess_py_main')", (now - day, now))
con.execute("INSERT INTO turn_usage(session_id, turn_id, status, started_at) VALUES ('sess_py_main','turn_py_1','completed',?)", (now - day,))
rows = [('sess_py_main','WebSearch','completed',now-3600000), ('sess_py_main','webReader','completed',now-7200000), ('sess_py_main','webReader','completed',now-7205000),
        ('sess_py_child','WebSearch','completed',now-2*day), ('sess_py_main','mcp__plugin_image-generation_image_generation__generate_image','completed',now-3*day)]
for i, (sid, name, st, ts) in enumerate(rows):
    con.execute("INSERT INTO tool_usage(id, session_id, turn_id, tool_call_id, tool_name, status, started_at, completed_at, duration_ms) VALUES (?,?,?,?,?,?,?,?,?)",
                ('py%d' % i, sid, 'turn_py_1' if sid == 'sess_py_main' else None, 'pycall%d' % i, name, st, ts, ts + 800, 800))
con.commit(); con.close()
`;
function pyAvailable() {
  const probe = spawnSync(PY, ['-c', 'import sqlite3, sys; sys.exit(0 if sys.version_info >= (3, 8) else 3)'], { encoding: 'utf8' });
  return !probe.error && probe.status === 0;
}
test('跨语言契约：真实 zusage.py tool-usage 回包喂给渲染端——概览本机分类、会话分析、记录页都出数', { skip: pyAvailable() ? false : 'Python 不可用' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zusage-qd-contract-'));
  const db = path.join(tmp, 'db.sqlite');
  const created = spawnSync(PY, ['-B', '-I', '-c', PY_DDL, db], { encoding: 'utf8' });
  assert.equal(created.status, 0, '合成库创建失败：' + (created.stderr || ''));
  // 双别名按 env 键序取后、后到的空值弃用整个 env 来源（db-path（git 历史）… 契约）：先删干净再只设一个，否则会读真实库
  const env = Object.assign({}, process.env);
  delete env.ZCODE_SESSION_DB; delete env.ZCODE_SESSION_DB_PATH; delete env.ZUSAGE_DB;
  env.ZCODE_SESSION_DB_PATH = db; env.PYTHONDONTWRITEBYTECODE = '1';
  const run = (req) => {
    const r = spawnSync(PY, ['-B', ZUSAGE_PY, 'tool-usage', JSON.stringify(req)], { encoding: 'utf8', env });
    assert.equal(r.status, 0, 'CLI 退出码：' + (r.stderr || ''));
    return JSON.parse(r.stdout.split('\n')[0]);
  };
  const now = Date.now();
  const range = { fromMs: now - 7 * 86400000, toMs: now };
  const caps = run({ kind: 'tool', view: 'capabilities' });
  assert.equal(caps.ok, true, 'capabilities：' + JSON.stringify(caps).slice(0, 200));
  assert.equal(caps.data.db.hasToolUsage, true, 'CLI 读到了合成库');
  assert.ok(caps.data.firstMs >= Date.now() - 8 * 86400000, '覆盖范围起点是合成库里的最早一行（不是本机真实库）');
  const reply = (action, extra) => {
    if (action !== 'quota-detail-local') return mkReplies({ epoch: 7 })(action, extra);
    const r = run(Object.assign({ kind: extra.kind, view: extra.view, limit: extra.limit }, range, extra.q ? { q: extra.q } : {}, extra.cursor ? { cursor: extra.cursor } : {}));
    assert.equal(r.status !== 'unavailable', true, '本机查询不可用：' + r.reason);
    return Object.assign({ epoch: 7 }, r);
  };
  const h = load();
  const ioWrap = mkIo({ reply });
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick(); await tick(); await tick();
  const root = openRoot(h);
  assert.ok(root.textContent.includes('本机 · 设备范围'), '概览有本机分段');
  const localCats = Array.from(root.querySelectorAll('.zu-qd-cat')).filter((c) => c.textContent.includes('网页读取') || c.textContent.includes('联网搜索'));
  assert.ok(localCats.some((c) => /^联网搜索\s*2\s*次$/.test(c.textContent.trim())), '联网搜索 2 次（合成库）；实际：' + localCats.map((c) => c.textContent).join(' / '));
  assert.ok(localCats.some((c) => /^网页读取\s*2\s*次$/.test(c.textContent.trim())), '网页读取 2 次（合成库）');
  // 会话分析：KPI 来自真实汇总，排行来自真实排行
  root.querySelector('[data-zusage-qd-tab="sessions"]').dispatch('click');
  await tick(); await tick(); await tick();
  const sess = openRoot(h);
  assert.ok(sess.textContent.includes('契约主会话') && sess.textContent.includes('合约子代理'), '会话排行出数');
  assert.ok(sess.textContent.includes('子代理') || sess.textContent.includes('独立'), '维度/合并控件在');
  // 记录页：真实行
  sess.querySelector('[data-zusage-qd-tab="records"]').dispatch('click');
  await tick(); await tick(); await tick();
  const rec = openRoot(h);
  assert.ok(rec.textContent.includes('契约主会话'), '记录页出数');
  assert.ok(rec.textContent.includes('联网搜索') && rec.textContent.includes('网页读取'), '分类名来自 Python 注册表');
  h.ctx.ZuQuotaDetail.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/* ---------- 第二轮独立复审补锁 ---------- */

test('来源徽标：数据源 error 显「获取失败」（记录行仍是「失败」）；原因进 title', async () => {
  const base = mkReplies({ epoch: 1 });
  const ioWrap = mkIo({ reply: (action, extra) => { const r = base(action, extra); if (action === 'quota-detail-summary') { r.status = 'error'; r.reason = 'timeout'; } return r; } });
  const h = load();
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick();
  const root = openRoot(h);
  const badge = root.querySelector('.zu-qd-badge');
  assert.ok(badge, '非 ready 状态出徽标');
  assert.equal(badge.textContent, '获取失败', '数据源语义：获取失败，不是调用失败');
  assert.equal(badge.title, '查询超时');
  assert.ok(root.querySelector('.zu-qd-body').textContent.includes('97'), '保留了最近成功值，不因获取失败清零');
  // 记录行同一枚枚举走调用语义
  root.querySelector('[data-zusage-qd-tab="records"]').dispatch('click');
  await tick();
  const recRoot = openRoot(h);
  assert.ok(recRoot.textContent.includes('失败'), '记录行 status=error 显「失败」');
  assert.ok(!recRoot.querySelector('.zu-qd-rrow').textContent.includes('获取失败'), '记录行不借用数据源措辞');
});

test('概览趋势：本机 missing 桶留空——不按 total 画柱，也不画成 0（独立审查变异 M5 补锁）', async () => {
  const base = mkReplies({ epoch: 1 });
  const ioWrap = mkIo({ reply: (action, extra) => {
    if (action === 'quota-detail-local' && extra.view === 'trend') {
      // 三天：missing（total=0，早于 coverage.firstMs）、observed、explicit-zero（真 0）
      return { ok: true, epoch: 1, v: 1, status: 'ready', reason: null, kind: extra.kind, view: 'trend', range: { fromMs: extra.fromMs, toMs: extra.toMs }, categories: [], coverage: { firstMs: 1764547200000, lastMs: 1764719999999 }, data: { bucket: 'day', tzName: 'UTC', clamped: false, points: [
        { startMs: 1764460800000, endMs: 1764547199999, total: 0, byCategory: {}, state: 'missing' },
        { startMs: 1764547200000, endMs: 1764633599999, total: 26, byCategory: { 'web-reader': 26 }, state: 'observed' },
        { startMs: 1764633600000, endMs: 1764719999999, total: 0, byCategory: {}, state: 'explicit-zero' } ] } };
    }
    return base(action, extra);
  } });
  const h = load();
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick(); await tick();
  const cols = openRoot(h).querySelectorAll('.zu-qd-col');
  assert.equal(cols.length, 5, '账号图 2 列 + 本机图 3 列');
  const localCols = cols.slice(2);                       // 本机趋势图在账号图之后，各自独立成图
  const bars = localCols.map((c) => c.children.find((x) => x.classList.contains('zu-qd-cbar')));
  assert.ok(bars.every(Boolean), '每列一根本机柱');
  assert.ok(bars[0].classList.contains('zu-qd-miss'), 'missing 桶是空位（缺测标）');
  assert.equal(bars[0].style.height, '6px', 'missing 桶按空位高度，不按 total 画');
  assert.equal(bars[0].style.background, undefined, 'missing 桶不上色');
  assert.ok(!bars[1].classList.contains('zu-qd-miss') && bars[1].style.height === '100%', 'observed 桶正常画柱');
  assert.ok(!bars[2].classList.contains('zu-qd-miss') && bars[2].style.height === '2%', 'explicit-zero 桶是真 0：有柱、贴底，不是空位');
  assert.ok(!/无观测数据/.test(openRoot(h).querySelector('.zu-qd-body').textContent), '至少一个观测值就不出空态');
});

test('表格列宽作用域：记录表与对照表各用自己的列宽类，记录表规则不串到对照表；语言标记随 L', async () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  let root = openRoot(h);
  assert.equal(root.getAttribute('data-zusage-qd-lang'), 'zh', '中文：根节点带语言标记（CSS 按语言加宽英文列）');
  root.querySelector('[data-zusage-qd-tab="records"]').dispatch('click');
  await tick();
  root = openRoot(h);
  const rec = root.querySelector('table.zu-qd-rtable');
  assert.ok(rec && rec.classList.contains('zu-qd-table'), '记录表 = 基础表样式 + 记录表列宽类');
  assert.equal(rec.querySelectorAll('th').length, 8);
  assert.equal(root.querySelectorAll('table.zu-qd-ctable').length, 0, '记录页没有对照表');
  root.querySelector('[data-zusage-qd-tab="compare"]').dispatch('click');
  await tick();
  root = openRoot(h);
  const cmp = root.querySelector('table.zu-qd-ctable');
  assert.ok(cmp && cmp.classList.contains('zu-qd-table'), '对照表 = 基础表样式 + 对照表列宽类');
  assert.equal(cmp.querySelectorAll('th').length, 4);
  assert.equal(root.querySelectorAll('table.zu-qd-rtable').length, 0, '对照页没有记录表');
  h.ctx.ZuQuotaDetail.close();
  const en = defaultLoad({ ctx: { L: (zh, en) => en } });
  en.ctx.ZuQuotaDetail.open('tool', en.ioWrap.io);
  await tick();
  assert.equal(openRoot(en).getAttribute('data-zusage-qd-lang'), 'en', '英文宿主标记 en');
  en.ctx.ZuQuotaDetail.close();
});

test('记录表列宽：内容 em + 16px 内边距、显式 border-box、无定宽像素列，列表化阈值随字号（v514 真机回归：时间列截成「11-30 1…」）', () => {
  assert.ok(DIALOG.includes('.zu-qd-table th,.zu-qd-table td{box-sizing:border-box}'), '显式盒模型，不依赖宿主全局盒模型');
  assert.ok(/\.zu-qd-rtable th:nth-child\(1\)\{width:calc\(6\.3em \+ 16px\)\}/.test(DIALOG), '时间列：内容约 6em（宿主字体等宽数字下「11-30 13:35」78px）+ 内边距');
  assert.ok(/\.zu-qd-rtable th:nth-child\(8\)\{width:calc\(2em \+ 42px\)\}/.test(DIALOG), '操作列：放得下「查看」按钮 + 内边距');
  assert.ok(!/\.zu-qd-rtable th:nth-child\(\d\)\{width:\d+px\}/.test(DIALOG), '记录表没有定宽像素列');
  assert.ok(!/\.zu-qd-rtable th:nth-child\(\d\)\{width:[\d.]+em\}/.test(DIALOG), '记录表没有裸 em 列（裸 em 不含内边距，同样会截断）');
  assert.ok(DIALOG.includes('@container (max-width:35.5em){.zu-qd-rtable thead{display:none}'), '列表化阈值用 em，随界面字号缩放');
  /* v517：Tab 行横向滚动的窄容器档要带 scrollbar-width:thin——Windows 经典滚动条会在 Tab 行下多出约 17px 横条（macOS 覆盖式不可见） */
  assert.ok(DIALOG.includes('.zu-qd-tabs{overflow-x:auto;flex-wrap:nowrap;scrollbar-width:thin}'), 'Tab 行窄容器档声明细滚动条');
  assert.ok(!/\.zu-qd-table th:nth-child/.test(DIALOG), '基础表类不挂列宽（否则串到对照表）');
});

test('记录页时间格：title 带完整时间（跨年记录在窄列里会截断）', async () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="records"]').dispatch('click');
  await tick();
  const td = openRoot(h).querySelector('.zu-qd-rtable tbody tr td');
  const year = new Date().getFullYear();
  assert.equal(td.title, year + '-11-15 09:05', 'title = 完整时间（带年份）');
  assert.equal(td.textContent, '11-15 09:05', '今年的记录：格内是省略年份的短格式');
  h.ctx.ZuQuotaDetail.close();
});

test('记录页时间格：跨年记录格内带年份的全格式（窄列会截断，靠 title 看完整时间）', async () => {
  const h = defaultLoad();
  const lastYear = new Date().getFullYear() - 1;
  h.state.rows = [Object.assign({}, REC_ROW, { timestampMs: new Date(lastYear, 10, 15, 9, 5).getTime() })];
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="records"]').dispatch('click');
  await tick();
  const td = openRoot(h).querySelector('.zu-qd-rtable tbody tr td');
  assert.equal(td.textContent, lastYear + '-11-15 09:05', '跨年：格内带年份，与 title 同文');
  assert.equal(td.title, lastYear + '-11-15 09:05', 'title = 完整时间');
  h.ctx.ZuQuotaDetail.close();
});

/* ---------- 自定义日期范围（D05） ---------- */

test('自定义范围：下拉多「自定义」，选中出起止日期并沿用切换前范围；改日期后服务端与本机请求都带本机日界', async () => {
  const h = defaultLoad();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  const root = openRoot(h);
  const sel = root.querySelector('.zu-qd-rangectl select');
  assert.deepEqual([...sel.children].map((o) => o.value), ['today', '7d', '30d', 'custom'], '下拉多一项自定义');
  assert.ok(root.querySelectorAll('.zu-qd-date').every((i) => i.hidden === true && i.type === 'date'), '未选自定义时日期输入隐藏');
  assert.ok([...root.querySelectorAll('.zu-qd-date-sep')].every((x) => x.hidden === true), '没选自定义时分隔符也隐藏（真机截图：预设范围旁孤零零一个「–」）');
  assert.equal(root.querySelector('.zu-qd-range-hint').hidden, true);
  const now = new Date();
  const day = (off) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + off).getTime();
  const fmt = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  let n0 = h.ioWrap.calls.length;
  sel.value = 'custom'; sel.dispatch('change');
  await tick(); await tick();
  const hist1 = h.ioWrap.calls.slice(n0).find((c) => c.action === 'quota-detail-history');
  assert.deepEqual([hist1.extra.range, hist1.extra.fromMs, hist1.extra.toMs], ['custom', day(-29), day(1)], '默认沿用近 30 天，带本机日界');
  assert.ok(h.ioWrap.calls.slice(n0).some((c) => c.action === 'quota-detail-local' && c.extra.fromMs === day(-29) && c.extra.toMs === day(1)), '本机请求带同一窗口');
  let r = openRoot(h);
  let [f, t] = r.querySelectorAll('.zu-qd-date');
  assert.deepEqual([f.hidden, t.hidden, f.value, t.value, f.getAttribute('aria-label'), t.getAttribute('aria-label')], [false, false, fmt(day(-29)), fmt(day(0)), '开始日期', '结束日期']);
  assert.equal(openRoot(h).querySelector('.zu-qd-date-sep').hidden, false, '选了自定义分隔符才出现');
  // 改成一个已经过去的 7 天窗口（与今天无关，任何日期跑都一样）
  n0 = h.ioWrap.calls.length;
  f.value = fmt(day(-9)); f.dispatch('change');
  await tick(); await tick();
  r = openRoot(h); [f, t] = r.querySelectorAll('.zu-qd-date');
  assert.equal(f.value, fmt(day(-9)), '起点改完重绘后保留');
  t.value = fmt(day(-3)); t.dispatch('change');
  await tick(); await tick();
  const hist2 = h.ioWrap.calls.slice(n0).filter((c) => c.action === 'quota-detail-history').pop();
  assert.deepEqual([hist2.extra.range, hist2.extra.fromMs, hist2.extra.toMs], ['custom', day(-9), day(-2)], '末日次日零点排他');
  [f, t] = openRoot(h).querySelectorAll('.zu-qd-date');
  assert.deepEqual([f.value, t.value], [fmt(day(-9)), fmt(day(-3))]);
  assert.ok(openRoot(h).querySelector('.zu-qd-body').textContent.includes(fmt(day(-9)) + ' 至 ' + fmt(day(-3)) + ' 汇总'), '趋势图标题写自定义的起止日，不再写死近 30 天');
  // 结束早于开始：不重取、给原因、旧数据保留
  n0 = h.ioWrap.calls.length;
  r = openRoot(h);
  const bodyBefore = r.querySelector('.zu-qd-body').textContent;
  t.value = fmt(day(-20)); t.dispatch('change');
  await tick();
  assert.equal(h.ioWrap.calls.length, n0, '结束早于开始不重取');
  let hint = r.querySelector('.zu-qd-range-hint');
  assert.deepEqual([hint.hidden, hint.textContent, hint.getAttribute('role')], [false, '结束日期不能早于开始日期', 'status']);
  assert.equal(openRoot(h).querySelector('.zu-qd-body').textContent.replace('结束日期不能早于开始日期', ''), bodyBefore, '除了多出一行原因，旧数据原样保留');
  // 没改好的输入要活过重绘：上一轮请求的迟到回包会按状态重建控件（真机复跑抓到：提示被抹掉、输入被重置）
  openRoot(h).querySelector('.zu-qd-hbtn[aria-label="刷新"]').dispatch('click');
  await tick(); await tick(); await tick();
  r = openRoot(h);
  [f, t] = r.querySelectorAll('.zu-qd-date');
  assert.deepEqual([t.value, r.querySelector('.zu-qd-range-hint').hidden, r.querySelector('.zu-qd-range-hint').textContent], [fmt(day(-20)), false, '结束日期不能早于开始日期'], '重绘后输入与原因原样保留');
  n0 = h.ioWrap.calls.length;
  // 改回合法：提示消失并重取
  t.value = fmt(day(0)); t.dispatch('change');
  await tick(); await tick();
  assert.ok(h.ioWrap.calls.length > n0, '合法后重取');
  r = openRoot(h);
  assert.equal(r.querySelector('.zu-qd-range-hint').hidden, true);
  // 超过 30 天 / 清空：都不重取
  n0 = h.ioWrap.calls.length;
  [f, t] = r.querySelectorAll('.zu-qd-date');
  f.value = fmt(day(-40)); f.dispatch('change');
  await tick();
  assert.equal(h.ioWrap.calls.length, n0, '超过 30 天不重取');
  hint = r.querySelector('.zu-qd-range-hint');
  assert.deepEqual([hint.hidden, hint.textContent], [false, '最多 30 天，请缩小范围']);
  f.value = ''; f.dispatch('change');
  assert.equal(r.querySelector('.zu-qd-range-hint').textContent, '请选择开始和结束日期');
  assert.equal(h.ioWrap.calls.length, n0, '空日期不重取');
  // 没选「自定义」时日期框是隐藏的：这时若有 change 混进来，不得切范围、不得重取
  const selPre = openRoot(h).querySelector('.zu-qd-rangectl select');
  selPre.value = '7d'; selPre.dispatch('change');
  await tick(); await tick();
  n0 = h.ioWrap.calls.length;
  const hiddenDates = openRoot(h).querySelectorAll('.zu-qd-date');
  hiddenDates[0].value = fmt(day(-5)); hiddenDates[0].dispatch('change');
  hiddenDates[1].value = fmt(day(-1)); hiddenDates[1].dispatch('change');
  await tick(); await tick();
  assert.equal(h.ioWrap.calls.length, n0, '隐藏的日期框收到 change 不重取');
  assert.equal(openRoot(h).querySelector('.zu-qd-rangectl select').value, '7d', '范围仍是 7d，没被切到自定义');
  // 切回预设：custom 清掉，请求不再带边界
  const sel2 = openRoot(h).querySelector('.zu-qd-rangectl select');
  n0 = h.ioWrap.calls.length;
  sel2.value = '7d'; sel2.dispatch('change');
  await tick(); await tick();
  const hist3 = h.ioWrap.calls.slice(n0).find((c) => c.action === 'quota-detail-history');
  assert.deepEqual([hist3.extra.range, hist3.extra.fromMs, hist3.extra.toMs], ['7d', undefined, undefined]);
  assert.ok(openRoot(h).querySelector('.zu-qd-body').textContent.includes('近 7 天汇总'), '标题随预设范围变化');
  assert.ok(openRoot(h).querySelectorAll('.zu-qd-date').every((i) => i.hidden === true));
});

test('自定义范围：会话分析选自定义后下钻到调用记录，带走同一窗口；调用记录页的范围控件独立于概览', async () => {
  const h = defaultLoad();
  const now = new Date();
  const day = (off) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + off).getTime();
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="sessions"]').dispatch('click');
  await tick(); await tick();
  const fmt = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  openRoot(h).querySelector('.zu-qd-rangectl select').value = 'custom';
  openRoot(h).querySelector('.zu-qd-rangectl select').dispatch('change');
  await tick(); await tick();
  // 把窗口改成与「近 30 天」不同的 7 天（否则退化成 30d 也测不出来）
  let [sf, st] = openRoot(h).querySelectorAll('.zu-qd-date');
  sf.value = fmt(day(-9)); sf.dispatch('change');
  await tick(); await tick();
  [sf, st] = openRoot(h).querySelectorAll('.zu-qd-date');
  st.value = fmt(day(-3)); st.dispatch('change');
  await tick(); await tick();
  openRoot(h).querySelector('.zu-qd-rank').dispatch('click');
  await tick(); await tick();
  const rec = h.ioWrap.calls.filter((c) => c.action === 'quota-detail-local' && c.extra.view === 'records').pop();
  assert.deepEqual([rec.extra.fromMs, rec.extra.toMs, rec.extra.session], [day(-9), day(-2), 'sess_a'], '下钻的记录查询沿用会话分析的自定义窗口');
  assert.equal(openRoot(h).querySelector('.zu-qd-rangectl select').value, 'custom', '记录页显示自定义');
  // 概览仍是预设：三个页签各记各的
  openRoot(h).querySelector('[data-zusage-qd-tab="overview"]').dispatch('click');
  await tick(); await tick();
  assert.equal(openRoot(h).querySelector('.zu-qd-rangectl select').value, '30d');
  h.ctx.ZuQuotaDetail.close();
});

test('自定义范围：合法改动后立刻重绘出加载态与新范围标题（不等回包）；焦点标记挂在下拉与两个日期框上', async () => {
  const h = defaultLoad();
  const now = new Date();
  const day = (off) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + off).getTime();
  const fmt = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  await tick();
  let root = openRoot(h);
  assert.deepEqual([root.querySelector('.zu-qd-rangectl select').getAttribute('data-zusage-qd-focus'), ...[...root.querySelectorAll('.zu-qd-date')].map((i) => i.getAttribute('data-zusage-qd-focus'))], ['qd-range', 'qd-date-from', 'qd-date-to'], '焦点标记');
  const sel = root.querySelector('.zu-qd-rangectl select');
  sel.value = 'custom'; sel.dispatch('change');
  await tick(); await tick();
  // 之后把历史与本机请求都挂起：模拟慢回包
  h.ioWrap.over.hold = (action) => action === 'quota-detail-history' || action === 'quota-detail-local';
  root = openRoot(h);
  const f = root.querySelectorAll('.zu-qd-date')[0];
  f.value = fmt(day(-9)); f.dispatch('change');                     // 同步检查：不等任何回包
  const r1 = openRoot(h);
  assert.ok(!r1.querySelector('.zu-qd-chart'), '旧范围的图立刻撤下');
  assert.ok(r1.querySelector('.zu-qd-body').textContent.includes('…'), '显示加载占位（回包没到之前不冒充数据）');
  assert.ok(r1.querySelector('.zu-qd-body').textContent.includes(fmt(day(-9)) + ' 至 ' + fmt(day(0)) + ' 汇总'), '标题同步成新范围');
  assert.equal(h.ioWrap.manual.length, 3, '历史 + 本机汇总 + 本机趋势三条请求挂起');
  const sel2 = r1.querySelector('.zu-qd-rangectl select');
  sel2.value = '7d'; sel2.dispatch('change');
  assert.ok(openRoot(h).querySelector('.zu-qd-body').textContent.includes('近 7 天汇总'), '切预设同样立刻更新');
  h.ctx.ZuQuotaDetail.close();
});

test('记录页「会话 / 项目」下拉：选项取当前范围排行的前 100 项，选中即进请求；换范围清空已选；取不到选项不影响记录', async () => {
  const base = mkReplies({ epoch: 1 });
  const ranks = [];
  const ioWrap = mkIo({ reply: (action, extra) => {
    if (action === 'quota-detail-local' && extra.view === 'ranking') {
      ranks.push(JSON.parse(JSON.stringify(extra)));
      return { ok: true, epoch: 1, v: 1, status: 'ready', reason: null, kind: extra.kind, view: 'ranking', range: { fromMs: extra.fromMs, toMs: extra.toMs }, categories: [], coverage: { firstMs: 1, lastMs: 2 },
        data: { dim: extra.dim, merge: extra.merge, calls: 53, rows: extra.dim === 'session' ? [{ key: 'sess_a', label: '会话 A', calls: 8, sessions: 1, lastAtMs: 5, kind: 'session' }, { key: 'sess_b', label: '会话 B', calls: 3, sessions: 1, lastAtMs: 4, kind: 'session' }] : [{ key: 'proj_x', label: 'demo', calls: 11, sessions: 2, lastAtMs: 5, kind: 'project' }], unlinked: { calls: 2, sessions: 1 }, nextOffset: null } };
    }
    return base(action, extra);
  } });
  const h = load();
  const root = await openRecords(h, ioWrap);
  await tick(); await tick();
  assert.deepEqual(ranks.map((r) => [r.dim, r.rankLimit, r.merge]), [['session', 100, 'self'], ['project', 100, 'self']], '记录回包后补取两个维度的排行');
  let sels = openRoot(h).querySelectorAll('.zu-qd-tb select');
  assert.deepEqual([...sels[4].children].map((o) => o.value + '|' + o.textContent), ['|全部会话', 'sess_a|会话 A (8)', 'sess_b|会话 B (3)'], '会话下拉');
  assert.deepEqual([...sels[5].children].map((o) => o.value + '|' + o.textContent), ['|全部项目', 'proj_x|demo (11)'], '项目下拉');
  const n0 = ranks.length;
  sels[4].value = 'sess_a'; sels[4].dispatch('change');
  await tick(); await tick();
  let rec = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.equal(rec.extra.session, 'sess_a', '选中的会话进请求');
  assert.equal(rec.extra.project, undefined);
  sels = openRoot(h).querySelectorAll('.zu-qd-tb select');
  assert.equal(sels[4].value, 'sess_a', '重绘后仍选中');
  sels[5].value = 'proj_x'; sels[5].dispatch('change');
  await tick(); await tick();
  rec = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.deepEqual([rec.extra.session, rec.extra.project], ['sess_a', 'proj_x'], '两个筛选并存');
  assert.equal(ranks.length, n0, '同范围内选项有缓存，不重复取');
  // 换范围：清空已选的会话 / 项目，并重取选项
  const rc = openRoot(h).querySelector('.zu-qd-rangectl select');
  rc.value = '7d'; rc.dispatch('change');
  await tick(); await tick();
  rec = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.deepEqual([rec.extra.session, rec.extra.project], [undefined, undefined], '换范围后不带旧范围的会话 / 项目');
  assert.equal(ranks.length, n0 + 2, '新范围重取两个维度的选项');
  assert.equal(openRoot(h).querySelectorAll('.zu-qd-tb select')[4].value, '', '会话下拉回到全部');
  h.ctx.ZuQuotaDetail.close();
});

test('记录页「会话 / 项目」下拉：排行取不到时只是没有选项；下钻带进来的键不在前 100 里时补一项', async () => {
  const base = mkReplies({ epoch: 1 });
  const ioWrap = mkIo({ reply: (action, extra) => {
    if (action === 'quota-detail-local' && extra.view === 'ranking') return { ok: true, epoch: 1, v: 1, ok: false, status: 'unavailable', reason: 'db_locked', kind: extra.kind, view: 'ranking', range: null, categories: [], coverage: null, data: null };
    return base(action, extra);
  } });
  const h = load();
  const root = await openRecords(h, ioWrap);
  await tick(); await tick();
  let sels = openRoot(h).querySelectorAll('.zu-qd-tb select');
  assert.deepEqual([...sels[4].children].map((o) => o.value), [''], '排行不可用：会话下拉只有「全部」');
  assert.equal(sels[4].disabled, false, '仍可选回全部');
  assert.ok(openRoot(h).querySelector('.zu-qd-rtable'), '记录本身照常渲染');
  h.ctx.ZuQuotaDetail.close();
  // 下钻：会话分析的行键不在记录页选项里 → 补一项并选中
  const h2 = defaultLoad();
  h2.ctx.ZuQuotaDetail.open('tool', h2.ioWrap.io);
  await tick();
  openRoot(h2).querySelector('[data-zusage-qd-tab="sessions"]').dispatch('click');
  await tick(); await tick();
  openRoot(h2).querySelector('.zu-qd-rank').dispatch('click');
  await tick(); await tick();
  sels = openRoot(h2).querySelectorAll('.zu-qd-tb select');
  assert.equal(sels[4].value, 'sess_a', '下钻后会话下拉即选中所钻的会话');
  const chosen = [...sels[4].children].find((o) => o.value === 'sess_a');
  assert.ok(chosen, '选项里有这个会话（排行夹具给了 sess_a）');
  const rec = h2.ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.equal(rec.extra.session, 'sess_a');
  // 手动改会话筛选即脱离下钻：面包屑消失
  sels[4].value = ''; sels[4].dispatch('change');
  await tick(); await tick();
  assert.ok(!openRoot(h2).querySelector('.zu-qd-crumb'), '脱离下钻');
  assert.equal(h2.ioWrap.calls.filter((c) => c.extra.view === 'records').pop().extra.session, undefined);
  h2.ctx.ZuQuotaDetail.close();
});

test('额度历史：今日累计观测画的是今天这一周期的日内观测点（一次刷新一点，不是每小时扣费）；今天没有观测时只给说明', async () => {
  const days = snapDaysFixture();
  const h = load();
  const root = await openHistory(h, mcpSnapIo(days, { reply: (action, extra) => (action === 'quota-detail-snapshots' && extra.op === 'list') ? { ok: true, epoch: 1, days, recording: true, retentionDays: 90, persistent: true, scopeKnown: true } : mkReplies({ epoch: 1 })(action, extra) }));
  assert.ok(root.textContent.includes('今日累计观测'), '标题在场');
  const kpiText = root.querySelector('.zu-qd-kpis').textContent;
  assert.ok(/\d\d-\d\d \d\d:\d\d/.test(kpiText) && !/20\d\d-\d\d-\d\d /.test(kpiText), '「最新观测」用短格式（整串日期在 KPI 大字号里会被截成「15:…」）：' + kpiText);
  assert.ok(root.textContent.includes('不是每小时扣费'), '写明口径');
  const charts = root.querySelectorAll('.zu-qd-chart');
  assert.equal(charts.length, 1, '一张图');
  const cols = charts[0].querySelectorAll('.zu-qd-col');
  assert.equal(cols.length, 3, '三个观测点三根柱');
  const bars = cols.map((c) => c.children.find((x) => x.classList.contains('zu-qd-cbar')));
  assert.deepEqual(bars.map((b) => b.classList.contains('zu-qd-miss')), [false, false, false], '都是真实观测，不是空位');
  assert.ok(/5 calls|5/.test(bars[2].title), '柱子悬停标题带数值：' + bars[2].title);
  assert.ok(bars[0].title.indexOf('09:00') > 0 || root.textContent.includes('09:00'), '横轴是观测时刻');
  assert.ok(!root.textContent.includes('今天还没有观测'), '有观测时不出空态');
  h.ctx.ZuQuotaDetail.close();
  // 今天没有观测点：只给说明，不画空图
  const none = snapDaysFixture().filter((d) => !d.obs);
  const h2 = load();
  const root2 = await openHistory(h2, mcpSnapIo(none, { reply: (action, extra) => (action === 'quota-detail-snapshots' && extra.op === 'list') ? { ok: true, epoch: 1, days: none, recording: true, retentionDays: 90, persistent: true, scopeKnown: true } : mkReplies({ epoch: 1 })(action, extra) }));
  assert.ok(root2.textContent.includes('今天还没有观测'), '空态说明');
  assert.equal(root2.querySelectorAll('.zu-qd-chart').length, 0, '不画空图');
  assert.ok(root2.querySelectorAll('.zu-qd-hc').length >= 28, '月历照常');
  h2.ctx.ZuQuotaDetail.close();
});

test('数据对照：按日对照列出每天的两侧合计（缺失显 —），点一天展开当天分类、再点收起；本机趋势随对照页一起取', async () => {
  const base = mkReplies({ epoch: 1 });
  const ioWrap = mkIo({ reply: (action, extra) => {
    if (action === 'quota-detail-local' && extra.view === 'trend') {
      return { ok: true, epoch: 1, v: 1, status: 'ready', reason: null, kind: extra.kind, view: 'trend', range: { fromMs: extra.fromMs, toMs: extra.toMs }, categories: [], coverage: { firstMs: 1764547200000, lastMs: 1764633599999 }, data: { bucket: 'day', tzName: 'UTC', points: [
        { startMs: 1764547200000, endMs: 1764633599999, total: 26, byCategory: { 'search-prime': 20, 'web-reader': 6 }, state: 'observed' },
        { startMs: 1764633600000, endMs: 1764719999999, total: 0, byCategory: {}, state: 'missing' }] } };
    }
    return base(action, extra);
  } });
  const h = load();
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="compare"]').dispatch('click');
  await tick(); await tick();
  assert.ok(ioWrap.calls.some((c) => c.extra.view === 'trend'), '对照页补取本机趋势');
  let root = openRoot(h);
  let days = root.querySelectorAll('.zu-qd-day');
  assert.equal(days.length, 2, '范围内的两天');
  assert.deepEqual([...days].map((d) => d.textContent), ['2025-12-023—未观测', '2025-12-0110626'], '最近的日子在前；服务端是当天各分类之和；本机缺失显 — 并标「未观测」');
  assert.equal(root.querySelector('.zu-qd-day-h').textContent, '日期服务端本机', '按日列表有表头');
  assert.equal(days[0].getAttribute('aria-expanded'), 'false');
  assert.equal(root.querySelectorAll('.zu-qd-day-x').length, 0, '默认不展开');
  days[1].dispatch('click');
  await tick();
  root = openRoot(h);
  assert.equal(root.querySelectorAll('.zu-qd-day-x').length, 1, '展开一天');
  assert.deepEqual([...root.querySelectorAll('.zu-qd-day-c')].map((l) => l.textContent), ['联网搜索7120', '网页读取356'], '当天分类：服务端 vs 本机');
  assert.equal(root.querySelector('.zu-qd-day[aria-expanded="true"] .zu-qd-day-d').textContent, '2025-12-01');
  // 点另一天：切换展开（同一时间只展开一天）
  root.querySelectorAll('.zu-qd-day')[0].dispatch('click');
  await tick();
  root = openRoot(h);
  assert.equal(root.querySelectorAll('.zu-qd-day-x').length, 1, '仍然只展开一天');
  assert.deepEqual([...root.querySelectorAll('.zu-qd-day-c')].map((l) => l.textContent), ['联网搜索2—', '网页读取1—'], '换成了另一天；本机缺失显 —');
  assert.ok(root.querySelector('.zu-qd-day-x').textContent.includes('本机这一天没有观测'), '写明缺失原因');
  assert.ok(!root.querySelector('.zu-qd-day-x').textContent.includes('服务端这一天没有数据'), '服务端有数就不写这句');
  // 再点同一天：收起
  root.querySelectorAll('.zu-qd-day')[0].dispatch('click');
  await tick();
  assert.equal(openRoot(h).querySelectorAll('.zu-qd-day-x').length, 0, '再点收起');
  // 对照页里换范围：本机趋势随之清空并重取（按日对照依赖它）
  const trendBefore = ioWrap.calls.filter((c) => c.extra.view === 'trend').length;
  const rc = openRoot(h).querySelector('.zu-qd-rangectl select');
  rc.value = '7d'; rc.dispatch('change');
  await tick(); await tick();
  assert.equal(ioWrap.calls.filter((c) => c.extra.view === 'trend').length, trendBefore + 1, '对照页换范围后重取本机趋势');
  const lastTrend = ioWrap.calls.filter((c) => c.extra.view === 'trend').pop();
  assert.ok(lastTrend.extra.fromMs < Date.now() - 6 * 86400000, '带新范围的起点');
  // 来源说明：可展开，写明两侧来源与口径
  const det = openRoot(h).querySelector('details.zu-qd-src');
  assert.ok(det, '来源说明块在场');
  assert.ok(det.querySelector('summary').textContent.includes('数据来源与范围'));
  const kvText = det.querySelector('.zu-qd-kv').textContent;
  for (const t of ['服务端', '账号套餐历史', '本机', '当前设备的调用记录', '不计算差值']) assert.ok(kvText.includes(t), '来源说明含「' + t + '」：' + kvText);
  // 展开状态活过重绘（真机：真实点击展开后，迟到回包的重绘把它合上了）
  det.open = true; det.dispatch('toggle');
  assert.equal(openRoot(h).querySelector('details.zu-qd-src').open, true);
  openRoot(h).querySelector('.zu-qd-hbtn[aria-label="刷新"]').dispatch('click'); await tick(); await tick(); await tick();   // 强制重绘
  assert.equal(openRoot(h).querySelector('details.zu-qd-src').open, true, '重绘后仍是展开');
  const det2 = openRoot(h).querySelector('details.zu-qd-src'); det2.open = false; det2.dispatch('toggle');
  openRoot(h).querySelector('.zu-qd-hbtn[aria-label="刷新"]').dispatch('click'); await tick(); await tick(); await tick();
  assert.equal(openRoot(h).querySelector('details.zu-qd-src').open, false, '合上后重绘不会自己打开');
  h.ctx.ZuQuotaDetail.close();
});

test('数据对照：来源说明里哪一侧没取到就写那一侧的原因（不裸显枚举串）；两端都没数时仍是空态', async () => {
  const base = mkReplies({ epoch: 1 });
  const ioWrap = mkIo({ reply: (action, extra) => {
    if (action === 'quota-detail-history') return { ok: true, epoch: 1, status: 'unavailable', reason: 'not_configured' };   // 没有序列：normalizeHistory → null
    if (action === 'quota-detail-local') return { ok: true, epoch: 1, v: 1, ok: false, status: 'unavailable', reason: 'db_locked', kind: extra.kind, view: extra.view, range: null, categories: [], coverage: null, data: null };
    return base(action, extra);
  } });
  const h = load();
  h.ctx.ZuQuotaDetail.open('tool', ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="compare"]').dispatch('click');
  await tick(); await tick();
  const t = openRoot(h).querySelector('.zu-qd-body').textContent;
  assert.ok(t.includes('暂无对照数据'), '两端都没数：空态');
  // 只缺服务端
  const ok = mkReplies({ epoch: 1 });
  const io2 = mkIo({ reply: (action, extra) => (action === 'quota-detail-history') ? { ok: true, epoch: 1, status: 'unavailable', reason: 'not_configured' } : ok(action, extra) });
  const h2 = load();
  h2.ctx.ZuQuotaDetail.open('tool', io2.io);
  await tick();
  openRoot(h2).querySelector('[data-zusage-qd-tab="compare"]').dispatch('click');
  await tick(); await tick();
  const kv = openRoot(h2).querySelector('details.zu-qd-src .zu-qd-kv').textContent;
  assert.ok(kv.includes('没取到：未配置凭据'), '服务端原因用状态词，不裸显 not_configured：' + kv);
  assert.ok(!kv.includes('not_configured'));
  assert.ok(kv.includes('当前设备的调用记录'), '本机一侧照常说明');
  h.ctx.ZuQuotaDetail.close(); h2.ctx.ZuQuotaDetail.close();
});

/* ==================== 收口审查补锁（2026-12-01） ==================== */

test('焦点圈：隐藏的日期框不进可聚焦集合——范围不是「自定义」时，Tab 从范围下拉走到下一个可见控件，并能连续走过多個控件（审查 MAJOR：键盘卡死）', { timeout: 10000 }, async () => {
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies({ epoch: 1, nextCursor: null }) });
  const root = await openRecords(h, ioWrap);
  // 真实浏览器里隐藏元素 focus() 无效：桩里同样让 hidden 元素拒绝获焦
  (function denyHidden(n) { for (const c of n.children) { if (c.hidden === true) c.focus = () => {}; denyHidden(c); } })(root);
  const dates = root.querySelectorAll('.zu-qd-date');
  assert.equal(dates.length, 2, '两个日期框在标记里');
  assert.equal(dates[0].hidden, true, '范围不是自定义：日期框隐藏');
  const rangeSel = root.querySelector('[data-zusage-qd-focus="qd-range"]');
  assert.ok(rangeSel, '范围下拉存在');
  rangeSel.focus();
  assert.equal(h.doc.activeElement, rangeSel);
  // 修复前：下一个可聚焦项是隐藏的日期框，focus() 无效，activeElement 不动，之后每次 Tab 都算出同一个后继
  const seen = [];
  for (let i = 0; i < 14; i++) {
    h.doc.dispatchDoc('keydown', { key: 'Tab' });
    if (seen.indexOf(h.doc.activeElement) >= 0) break;         // 回到走过的元素 = 绕了一圈
    seen.push(h.doc.activeElement);
  }
  assert.ok(seen.length >= 5, 'Tab 能连续走过多个控件：' + seen.length);
  for (const el of seen) assert.equal(dates.indexOf(el) >= 0, false, '隐藏的日期框从未获得焦点');
});

test('导出恒从头开始：翻到第 2 页后导出，第一批请求不带游标（审查 MAJOR：导出丢掉前面的页）', { timeout: 10000 }, async () => {
  const h = load();
  const ioWrap = mkIo({
    reply: (action, extra) => {
      const r = mkReplies({ epoch: 1 })(action, extra);
      if (action === 'quota-detail-local' && extra.view === 'records') r.data.nextCursor = extra.cursor ? null : { t: 123, id: 9 };
      return r;
    }
  });
  const root = await openRecords(h, ioWrap);
  const pgn = root.querySelectorAll('.zu-qd-pgn button');
  pgn[1].dispatch('click');                                    // 下一页
  await tick();
  const paging = ioWrap.calls.filter((c) => c.extra.view === 'records').pop();
  assert.deepEqual(paging.extra.cursor, { t: 123, id: 9 }, '翻页请求带游标（前提）');
  const before = ioWrap.calls.filter((c) => c.extra.view === 'records').length;
  const btns = openRoot(h).querySelectorAll('.zu-qd-pgn button');
  btns[btns.length - 2].dispatch('click');                     // 导出 CSV
  for (let i = 0; i < 4; i++) await tick();
  const exportCalls = ioWrap.calls.filter((c) => c.extra.view === 'records').slice(before);
  assert.ok(exportCalls.length >= 1, '导出发了请求');
  assert.equal('cursor' in exportCalls[0].extra, false, '导出第一批不带游标：从第一页开始');
  assert.equal(exportCalls[0].extra.limit, 100);
  assert.equal(ioWrap.over.saved.length, 1);
});

test('记录页：同一令牌连发同一载荷只发一次本机查询（render 与 LoadTab 连发时不多起一次 Python）', { timeout: 10000 }, async () => {
  const h = load();
  const ioWrap = mkIo({ reply: mkReplies({ epoch: 1, nextCursor: null }) });
  await openRecords(h, ioWrap);
  const count = () => ioWrap.calls.filter((c) => c.action === 'quota-detail-local' && c.extra.view === 'records').length;
  const n0 = count();
  h.ctx.zuQdLoadRecords(h.ctx.zuQdSeq);
  h.ctx.zuQdLoadRecords(h.ctx.zuQdSeq);
  h.ctx.zuQdLoadRecords(h.ctx.zuQdSeq);
  assert.equal(count(), n0 + 1, '三次连发只多一次');
  await tick();
  h.ctx.zuQdLoadRecords(h.ctx.zuQdSeq);                       // 上一条已结算：照常再发
  assert.equal(count(), n0 + 2);
  await tick();
});

test('额度历史：快照列表回包不可读时显示原因与重试提示，不留永久骨架；刷新成功后恢复（审查 MINOR）', { timeout: 10000 }, async () => {
  let bad = true;
  const h = load();
  const ioWrap = mkIo({
    prefs: () => ({ supported: true, tool: true, mcp: true, local: true, compare: true, snapshot: true, retentionDays: 90 }),
    reply: (action, extra) => (action === 'quota-detail-snapshots' && bad) ? { ok: false, status: 'unavailable', reason: 'internal' } : mkReplies({ epoch: 1 })(action, extra)
  });
  h.ctx.ZuQuotaDetail.open('mcp', ioWrap.io);
  await tick();
  openRoot(h).querySelector('[data-zusage-qd-tab="history"]').dispatch('click');
  for (let i = 0; i < 3; i++) await tick();
  let body = openRoot(h).querySelector('.zu-qd-body');
  assert.ok(body.textContent.includes('额度快照读取失败'), '显示原因与重试提示');
  assert.equal(openRoot(h).querySelectorAll('.zu-qd-skel').length, 0, '不是永久骨架');
  bad = false;
  openRoot(h).querySelector('.zu-qd-hbtn[aria-label="刷新"]').dispatch('click');
  for (let i = 0; i < 3; i++) await tick();
  body = openRoot(h).querySelector('.zu-qd-body');
  assert.equal(body.textContent.includes('额度快照读取失败'), false, '刷新成功后恢复');
});

test('关闭后焦点归还：入口已被宿主重渲染摘掉时退到同类入口；入口全没了则焦点原地不动（审查 MINOR）', { timeout: 10000 }, () => {
  const h = defaultLoad();
  const fx = mkSection();
  h.body.appendChild(fx.section);
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  const opener = entryBtn(fx, 'tool'), sibling = entryBtn(fx, 'mcp');
  assert.ok(opener && sibling);
  h.doc.activeElement = opener;
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  opener.remove();                                             // 宿主重渲染把入口摘掉（弹框还开着）
  assert.equal(opener.isConnected, false);
  h.ctx.ZuQuotaDetail.close();
  assert.equal(h.doc.activeElement, sibling, '焦点退到同类入口（MCP 入口）');
  const h2 = defaultLoad();
  const fx2 = mkSection();
  h2.body.appendChild(fx2.section);
  h2.ctx.ZuQuotaDetail.syncEntries(fx2.section, h2.ioWrap.io);
  const opener2 = entryBtn(fx2, 'tool');
  h2.doc.activeElement = opener2;
  h2.ctx.ZuQuotaDetail.open('tool', h2.ioWrap.io);
  entryRow(fx2).remove();
  assert.equal(opener2.isConnected, false);
  const before = h2.doc.activeElement;                  // 这个桩里 open 之后焦点仍在入口上；真实浏览器里弹框摘掉后落回 body
  h2.ctx.ZuQuotaDetail.close();
  assert.equal(h2.doc.activeElement, before, '没有可退的入口：close 不动焦点，不抛错');
});

test('导出不完整时标明：第二批取不到 → JSON 带 truncated 且仍保存已得的行；第一批就取不到 → 无可导出记录（复审 MINOR）', { timeout: 10000 }, async () => {
  const mk = (failFirst) => {
    const phase = { exporting: false, k: 0 };
    const ioWrap = mkIo({
      reply: (action, extra) => {
        if (action !== 'quota-detail-local' || extra.view !== 'records' || !phase.exporting) return mkReplies({ epoch: 1 })(action, extra);
        phase.k += 1;
        if (phase.k === 1 && !failFirst) { const r = mkReplies({ epoch: 1 })(action, extra); r.data.nextCursor = { t: 5, id: 1 }; return r; }
        return { ok: true, epoch: 1, v: 1, status: 'unavailable', reason: 'db_locked' };
      }
    });
    return { ioWrap, phase };
  };
  const a = mk();
  const rootA = await openRecords(load(), a.ioWrap);
  a.phase.exporting = true;
  let btns = rootA.querySelectorAll('.zu-qd-pgn button');
  btns[btns.length - 1].dispatch('click');                      // 导出 JSON
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(a.ioWrap.over.saved.length, 1, '已得的部分照常导出');
  const doc = JSON.parse(a.ioWrap.over.saved[0].text);
  assert.equal(doc.rows.length, 1);
  assert.equal(doc.truncated, true, 'JSON 标明不完整');
  const b = mk(true);
  const hB = load();
  await openRecords(hB, b.ioWrap);
  b.phase.exporting = true;
  btns = openRoot(hB).querySelectorAll('.zu-qd-pgn button');
  btns[btns.length - 2].dispatch('click');                      // 导出 CSV
  for (let i = 0; i < 3; i++) await tick();
  assert.equal((b.ioWrap.over.saved || []).length, 0, '第一批就取不到：无可导出');
  const after = openRoot(hB).querySelectorAll('.zu-qd-pgn button');
  assert.ok(after[after.length - 2].title.includes('无可导出'), '按钮提示原因');
});

test('关闭后焦点归还：入口已随父浮层卸载时，退到宿主的「上下文容量」按钮（真实数据验收：父浮层隐藏后入口不在页面上，焦点曾丢到 body）', () => {
  const h = defaultLoad();
  const fx = mkSection();
  h.body.appendChild(fx.section);
  const trigger = h.doc.createElement('button');                 // 宿主上下文按钮（入口就挂在它的浮层里）
  trigger.setAttribute('data-testid', 'chat-context-usage-trigger');
  h.body.appendChild(trigger);
  h.ctx.ZuQuotaDetail.syncEntries(fx.section, h.ioWrap.io);
  const opener = entryBtn(fx, 'tool');
  h.doc.activeElement = opener;
  h.ctx.ZuQuotaDetail.open('tool', h.ioWrap.io);
  entryRow(fx).remove();                                         // 鼠标移开父浮层：宿主把整个浮层连同入口卸载
  assert.equal(opener.isConnected, false, '入口已不在页面上');
  assert.equal(entryBtn(fx, 'tool'), null, '同类入口也没有了');
  h.ctx.ZuQuotaDetail.close();
  assert.equal(h.doc.activeElement, trigger, '焦点退到宿主上下文按钮');
});
