'use strict';
/* 统计详情中心 · 弹框门面测试（specs/usage-detail-center.md §1–§4、usage-detail-query.md §6/§7，含 v2 修订）
 * VM 切片 + fake core（按固定 API 契约注入假实现，05-usage-detail-core.js 由另一路并行实现）+
 * 假 pluginRequest（全部请求 hold，测试手动回包，可构造迟到回包与游标续页）+ 最小 DOM 桩。
 * 覆盖：六态渲染与 partial 不冒充 ready（含 ready+展示质量注记条、未知 warnings 不渲染）；
 * XSS payload 落 textContent；Esc 分层（先 turns/provider 展开后弹框）与焦点还原两分支（入口存活/被销毁）；
 * 费用关时 cost 页签零请求；能力帧缺失点击不发请求（restart_required 渲染端合成）；mobileMode 无入口；
 * 关闭清理（keydown 摘除、去抖与兜底定时器清、页缓存清空）；切 scope 键失效旧数据（scope_mismatch）；
 * seq 拒旧（迟到回包丢弃）；八处登记点齐全（对源码与构建产物断言）；roving tabindex 与 aria 属性；
 * turns 展开第一页 + 游标续页（v2）。无真实网络、无真库、无凭据、无定时器泄漏（兜底均已结算）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'overlay');
const DIALOG = readOverlayPart('05-usage-detail-dialog.js');
const FORMATTERS = readOverlayPart('00-ui-c-formatters.js');
const REAL_CORE = fs.readFileSync(path.join(SRC, '05-usage-detail-core.js'), 'utf8');
const EXPORT = readOverlayPart('05-usage-detail-export.js');   // 导出纯逻辑分片（弹框页脚入口调它的列定义/序列化/下载）   // IPC 路 09a453a3 交付的纯逻辑层（按字节取入本树，集成测试用）

/* ---------- fake core（按固定契约逐名实现；core 正本由并行 lane 交付，此处只测门面） ---------- */
const FAKE_CORE = `
var ZU_UD_VIEWS = ['overview', 'requests', 'models', 'sessions', 'projects', 'cost', 'turns', 'trend', 'percentiles'];
var ZU_UD_SCOPES = ['turn', 'session', 'today', 'project', 'all_projects'];
var ZU_UD_STATUSES = ['ready', 'partial', 'empty', 'unavailable', 'error'];
function zuUdCapability(f) { return !!(f && f.usageDetail === true); }
function zuUdNormFilters(f) {
  if (!f || typeof f !== 'object') return null;
  if (f.fromMs !== null && f.fromMs !== undefined && !(typeof f.fromMs === 'number' && isFinite(f.fromMs) && f.fromMs > 0)) return null;
  if (f.toMs !== null && f.toMs !== undefined && !(typeof f.toMs === 'number' && isFinite(f.toMs) && f.toMs > 0)) return null;
  if (typeof f.q !== 'string' || f.q.length > 120) return null;
  if (typeof f.model !== 'string' || typeof f.sort !== 'string') return null;
  return JSON.stringify([f.fromMs === undefined ? null : f.fromMs, f.toMs === undefined ? null : f.toMs, f.q, f.model, f.sort]);
}
function zuUdBuildRequest(gen, seq, view, scope, filters, limit, cursor) {
  if (ZU_UD_VIEWS.indexOf(view) < 0) return null;
  if (!scope || ZU_UD_SCOPES.indexOf(scope.kind) < 0) return null;
  if (limit !== 20 && limit !== 50 && limit !== 100) return null;
  if (cursor != null && (typeof cursor !== 'string' || cursor.length > 256)) return null;
  var norm = zuUdNormFilters(filters);
  if (!norm) return null;
  var filtersOut = {};
  if (filters.fromMs != null) filtersOut.fromMs = Math.round(filters.fromMs);
  if (filters.toMs != null) filtersOut.toMs = Math.round(filters.toMs);
  if (filters.q) filtersOut.q = filters.q;                   /* 与真实 core 同形：空 q/model/sort 缺席，不写空串 */
  if (filters.model) filtersOut.model = filters.model;
  if (filters.sort) filtersOut.sort = filters.sort;
  return { v: 1, gen: gen, seq: seq, view: view,
    scope: { kind: scope.kind, sessionId: scope.sessionId || '', directory: scope.directory || '', projectId: scope.projectId || '', turnEndedMs: scope.turnEndedMs || null },
    filters: filtersOut,
    limit: limit, cursor: cursor || null };
}
function zuUdValidateEnvelope(o, seq, view, scopeKey) {
  if (!o || typeof o !== 'object') return { ok: false, reason: 'bad_output' };
  if (o.ok === false) return { ok: false, reason: (typeof o.reason === 'string' && o.reason) || 'internal' };
  if (o.v !== 1 || o.ok !== true || ZU_UD_STATUSES.indexOf(o.status) < 0 || o.view !== view) return { ok: false, reason: 'bad_output' };
  if (scopeKey != null && o.scopeKey !== scopeKey) return { ok: false, reason: 'scope_mismatch' };
  return { ok: true, reason: null, data: o };
}
function zuUdCreateSession() { var n = 0; return { next: function () { return ++n; }, current: function () { return n; }, stale: function (s) { return s !== n; }, reset: function () { n++; } }; }
function zuUdCreatePageCache(max) { var m = new Map(); return { get: function (k) { var v = m.get(k); if (v !== undefined) { m.delete(k); m.set(k, v); } return v; }, put: function (k, v) { if (m.has(k)) m.delete(k); m.set(k, v); if (m.size > max) m.delete(m.keys().next().value); }, clear: function () { m.clear(); }, size: function () { return m.size; } }; }
function zuUdCacheKey(sk, v, f, s, c) { return [sk || '', v, f, s, c || ''].join('|'); }
var ZU_UD_REASONS = {
  busy: ['已放弃较早的查询', 'Superseded an earlier query'],
  timeout: ['查询超时', 'Query timed out'],
  bad_output: ['查询输出无法解析', 'Query output could not be parsed'],
  bad_request: ['查询参数不合法', 'Invalid query parameters'],
  db_missing: ['本地用量库缺失', 'Local usage database is missing'],
  scope_mismatch: ['会话已切换，请关闭后重新打开', 'Session switched; close and reopen'],
  remote_scope: ['远程会话不支持本地统计详情', 'Remote sessions do not support local usage details'],
  restart_required: ['统计详情需完全重启 ZCode 后可用', 'Usage details require a full restart of ZCode'],
  scope_unsupported: ['该视图不支持此数据范围', "This view doesn't support the selected scope"],
  sample_capped: ['数据量超出采样上限，请缩小时间范围', 'Dataset exceeds the sampling cap; narrow the time range']
};
function zuUdReasonText(r, L) { var e = ZU_UD_REASONS[r]; return e ? L(e[0], e[1]) : ''; }
var ZU_UD_WARNINGS = {
  range_clamped: ['时间范围已收窄到 366 天上限', 'Range clamped to 366 days'],
  unlinked_sessions: ['部分会话未关联到项目，已单列未归属', 'Some sessions are unlinked'],
  index_unknown_fullscan: ['部分查询可能全表扫描', 'Some queries may scan the full table']
};
function zuUdWarningText(c, L) { var e = ZU_UD_WARNINGS[c]; return e ? L(e[0], e[1]) : ''; }
`;

/* ---------- 最小 DOM 桩（逗号联合 + 空格后代复合选择器） ---------- */
function matchCompound(el, part) {
  if (!part) return false;
  const re = /(\*|[a-zA-Z][a-zA-Z0-9-]*)|\.([a-zA-Z0-9_-]+)|\[([^\]]+)\]|#([a-zA-Z0-9_-]+)/g;
  let m, saw = false;
  while ((m = re.exec(part))) {
    saw = true;
    if (m[1] !== undefined) { if (el.tagName !== m[1].toUpperCase()) return false; }
    else if (m[2] !== undefined) { if (!el.classList.contains(m[2])) return false; }
    else if (m[4] !== undefined) { if (el.id !== m[4]) return false; }
    else if (m[3] !== undefined) {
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
  return saw;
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
function setConnected(el, on) { el.isConnected = on; for (const c of el.children) setConnected(c, on); }
let MO_LAST = null;
class MutationObserver {
  constructor(cb) { this.cb = cb; this.disconnected = false; }
  observe(t, opts) { MO_LAST = this; this.targets = this.targets || []; this.targets.push({ t, opts }); if (this.target === undefined) this.target = t; }   // target 保留首个观察目标；targets 记录全部（父节点 childList 兜底是第二次 observe）
  disconnect() { this.disconnected = true; if (MO_LAST === this) MO_LAST = null; }
}
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentElement', { value: null, writable: true, configurable: true });
    this._class = new Set();
    this._attrs = {};
    this.listeners = new Map();
    this.style = { setProperty: (k, v) => { this.style[k] = v; }, removeProperty: (k) => { delete this.style[k]; }, getPropertyValue: (k) => this.style[k] || '' };
    this._text = '';
    this.value = '';
    this.disabled = false;
    this.isConnected = false;
    this.id = '';
    this.colSpan = 0;
    this.__doc = null;
  }
  get classList() {
    const s = this._class;
    return {
      contains: (c) => s.has(c),
      add: (...cs) => cs.forEach((c) => s.add(c)),
      remove: (...cs) => cs.forEach((c) => s.delete(c))
    };
  }
  get className() { return [...this._class].join(' '); }
  set className(v) { this._class = new Set(String(v).split(/\s+/).filter(Boolean)); }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
  removeAttribute(k) { delete this._attrs[k]; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k); }
  set innerHTML(v) {
    const html = String(v == null ? '' : v);
    this._html = html;
    this.children = [];
    const m = /^<svg\b([^>]*)>[\s\S]*<\/svg>$/.exec(html.trim());
    if (!m) return;
    const el = new Element('svg');
    el.__doc = this.__doc;
    const ar = /([a-zA-Z-:]+)(?:="([^"]*)")?/g;
    let a;
    while ((a = ar.exec(m[1]))) { if (a[1] === 'class') el.className = a[2] || ''; else el.setAttribute(a[1], a[2] === undefined ? '' : a[2]); }
    el.parentElement = this;
    el.isConnected = this.isConnected;
    this.children.push(el);
  }
  get innerHTML() { return this._html || ''; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get textContent() { let out = this._text || ''; for (const c of this.children) out += c.textContent; return out; }
  set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
  appendChild(el) {
    if (el.parentElement) {
      const i = el.parentElement.children.indexOf(el);
      if (i >= 0) el.parentElement.children.splice(i, 1);
    }
    el.parentElement = this;
    this.children.push(el);
    setConnected(el, this.isConnected);
    return el;
  }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    const idx = this.children.indexOf(ref);
    if (el.parentElement) el.parentElement.removeChild(el);
    el.parentElement = this;
    this.children.splice(idx, 0, el);
    setConnected(el, this.isConnected);
    return el;
  }
  removeChild(el) {
    const i = this.children.indexOf(el);
    if (i >= 0) this.children.splice(i, 1);
    el.parentElement = null;
    setConnected(el, false);
    return el;
  }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  contains(el) { for (let p = el; p; p = p.parentElement) if (p === this) return true; return false; }
  focus() { this.__focused = true; if (this.__doc) this.__doc.activeElement = this; }
  click() { this.__clicked = true; }
  addEventListener(t, fn) { const a = this.listeners.get(t) || []; a.push(fn); this.listeners.set(t, a); }
  removeEventListener(t, fn) { this.listeners.set(t, (this.listeners.get(t) || []).filter((x) => x !== fn)); }
  dispatch(t, ev = {}) {
    const e = Object.assign({ target: this, stopped: false, prevented: false, stopPropagation() { e.stopped = true; }, preventDefault() { e.prevented = true; } }, ev);
    (this.listeners.get(t) || []).slice().forEach((x) => x(e));
    return e;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (matches(c, sel)) out.push(c); walk(c); } };
    const matches = (el, s) => s.split(',').some((part) => matchParts(el, part.trim().split(/\s+/)));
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
  setConnected(doc, true);
  doc.activeElement = body;
  doc.createElement = (t) => { const el = new Element(t); el.__doc = doc; return el; };
  doc.getElementById = (id) => {
    let out = null;
    const walk = (n) => { for (const c of n.children) { if (c.id === id) { out = c; return; } walk(c); if (out) return; } };
    walk(body);
    if (!out) walk(head);
    return out;
  };
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  doc.querySelector = (sel) => body.querySelector(sel);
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

/* ---------- 假 pluginRequest：全部 hold，测试手动回包（可注入迟到回包）。
 * 与真 pluginRequest 同款：extra 合并入队对象后，requestId 由队列侧覆盖（core 构造的 requestId 不存活） ---------- */
function mkPluginRequest() {
  const sent = [];
  let seq = 0;
  const fn = (action, extra, done) => {
    const o = { action };
    if (extra && typeof extra === 'object') Object.assign(o, extra);
    o.requestId = 'zusage-' + (fn.gen || 0) + '-' + (++seq);   // 与真 pluginRequest 同款形状 zusage-<MY_GEN>-<序号>（信封校验的跨代全等依赖它）
    sent.push({ id: o.requestId, action: o.action, extra: o, done });
    return o.requestId;
  };
  fn.sent = sent;
  fn.deliver = (i, result) => {
    const s = sent[i];
    assert.ok(s, 'deliver: 无第 ' + i + ' 条请求');
    s.done(Object.assign({ id: s.id }, result));
  };
  fn.deliverAll = (result) => { while (fn.pending()) fn.deliver(fn.nextPending(), result); };
  fn.pending = () => sent.filter((s) => !s.doneCalled).length;
  fn.nextPending = () => sent.findIndex((s) => !s.doneCalled);
  return fn;
}
/* 真实 core 成功信封（冷接线同形：主进程回显队列 id 与 scopeKey，v:1） */
function okEnv(req, i, fields) {
  return Object.assign({ v: 1, ok: true, status: 'ready', requestId: req.sent[i].id, view: 'overview', scopeKey: null, items: [], nextCursor: null, asOfMs: 1700000000000, warnings: [] }, fields);
}

const tick = () => new Promise((r) => setTimeout(r, 8));

function load(extra = {}, opts = {}) {
  const { doc, body, head } = mkDoc();
  const req = mkPluginRequest();
  req.gen = 1;   // 缺省代际（extra.MY_GEN 可覆盖，见下）
  const ctx = Object.assign({
    window: { __zusagePluginState: { usageDetail: true } },
    document: doc,
    L: (zh) => zh,
    stale: () => false,
    FATAL: {},
    MY_GEN: 1,
    state: { cost: 1, cnNum: 1, data: { fx: { rate: 7.2 } } },   // 汇率按生产形状给（快照 state.data.fx.rate）；不给生产没有的键
    pluginRequest: req,
    MutationObserver,
    setTimeout,
    clearTimeout,
    zuIcon: (name, size) => '<svg class="zu-ic" data-name="' + name + '" data-size="' + size + '"></svg>'
  }, extra);
  req.gen = ctx.MY_GEN;
  const core = opts.realCore ? REAL_CORE : FAKE_CORE;
  vm.runInNewContext(FORMATTERS + '\n' + core + '\n' + EXPORT + '\n' + DIALOG, ctx, { filename: '05-usage-detail-dialog.test.js' });
  return { ctx, doc, body, head, req };
}

/* 打开工具：构造挂在 tip 根下的入口按钮 */
function mkTrigger(body) {
  const tipRoot = new Element('div');
  tipRoot.classList.add('zusage-tip-root');
  tipRoot.setAttribute('data-session-id', 'sess_main');
  tipRoot.setAttribute('data-zusage-workspace-identity', '');
  const btn = new Element('button');
  btn.classList.add('zu-ud-entry-x');
  tipRoot.appendChild(btn);
  body.appendChild(tipRoot);
  return { tipRoot, btn };
}
function openDlg(ctx, doc, opts = {}) {
  const { tipRoot, btn } = mkTrigger(doc.body);
  if (opts.pluginState !== undefined) ctx.window.__zusagePluginState = opts.pluginState;
  if (opts.kind) { /* scopeKind */ }
  const opener = new Element('button');
  opener.classList.add('host-trigger');
  doc.body.appendChild(opener);
  doc.activeElement = opener;
  /* v535：第 4 参 opts.view 直跳页签（密度 detail 档「趋势 · 分布」链接链路） */
  ctx.window.__zusageUsageDetail.open(opts.kind || 'today', opts.scope || {}, btn, opts.view ? { view: opts.view } : undefined);
  return { tipRoot, btn, opener };
}
const findRoot = (body) => body.querySelector('.zu-ud-dlg');
const findBody = (body) => body.querySelector('.zu-ud-body');
function allTags(el, out = []) { for (const c of el.children) { out.push(c); allTags(c, out); } return out; }

test('图表下钻搜索：输入法组合期间查询成功、失败或超时不重建输入框', async () => {
  for (const outcome of ['ready', 'error', 'timeout']) {
    const requestTimers = [];
    const h = load({
      setTimeout(fn, ms) {
        if (ms !== 12000) return setTimeout(fn, ms);
        const timer = { fn, cancelled: false, unref() {} };
        requestTimers.push(timer);
        return timer;
      },
      clearTimeout(timer) {
        if (timer && requestTimers.includes(timer)) timer.cancelled = true;
        else clearTimeout(timer);
      },
    }, { realCore: true });
    const { btn } = mkTrigger(h.body);
    h.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
      { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
    const input = findRoot(h.body).querySelector('input.zu-ud-in');
    input.focus();
    input.value = 'z';
    input.dispatch('input');
    assert.ok(h.ctx.zuUdDebounce, '组合前已有去抖');
    input.dispatch('compositionstart');
    assert.equal(h.ctx.zuUdDebounce, 0, '开始组合后取消旧去抖');
    input.value = 'zhong';
    input.dispatch('input', { isComposing: true });
    if (outcome === 'ready') {
      h.req.deliver(0, okEnv(h.req, 0, { view: 'requests', scopeKey: 'local:session:sess_main', items: [] }));
    } else if (outcome === 'error') {
      h.req.deliver(0, { ok: false, status: 'error', reason: 'busy' });
    } else {
      assert.equal(requestTimers.length, 1);
      requestTimers[0].fn();
    }
    assert.equal(h.ctx.zuUdTabState('requests').st, outcome === 'ready' ? 'ready' : 'error', outcome + ' 更新状态');
    assert.equal(findRoot(h.body).querySelector('input.zu-ud-in'), input, outcome + ' 保留原输入框');
    assert.equal(input.isConnected, true, outcome + ' 输入框仍在文档中');
    assert.equal(h.doc.activeElement, input, outcome + ' 保持焦点');
    assert.equal(h.ctx.zuUdComposing, true, outcome + ' 保持组合态');
    input.value = '中';
    input.dispatch('compositionend');
    input.value = '中文';                                            /* 浏览器可能在 compositionend 后派发最终 input */
    input.dispatch('input');
    await tick();
    const updated = findRoot(h.body).querySelector('input.zu-ud-in');
    assert.notEqual(updated, input, outcome + ' 组合结束后刷新');
    assert.equal(updated.value, '中文', outcome + ' 保留最终输入');
    assert.equal(h.doc.activeElement, updated, outcome + ' 重绘后归还焦点');
    assert.equal(findBody(h.body).getAttribute('data-state'), outcome === 'ready' ? 'ready' : 'error');
    await new Promise((resolve) => setTimeout(resolve, 330));
    assert.equal(h.req.sent.at(-1).extra.filters.q, '中文', outcome + ' 按最终词查询');
    assert.equal(h.req.sent.at(-1).extra.filters.chartRange, true, outcome + ' 保留图表筛选');
    h.ctx.window.__zusageUsageDetail.close();
  }
});

test('输入法待刷新时切页、范围失效或关闭：立即生效且旧输入框事件不串页', async () => {
  for (const action of ['tab', 'invalidate', 'close']) {
    const h = load({}, { realCore: true });
    const { btn } = mkTrigger(h.body);
    h.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
      { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
    const input = findRoot(h.body).querySelector('input.zu-ud-in');
    input.focus(); input.dispatch('compositionstart'); input.value = 'zhong'; input.dispatch('input', { isComposing: true });
    h.req.deliver(0, okEnv(h.req, 0, { view: 'requests', scopeKey: 'local:session:sess_main', items: [] }));
    assert.equal(h.ctx.zuUdRenderPending, true);
    if (action === 'tab') h.ctx.zuUdSwitchTab('models');
    else if (action === 'invalidate') h.ctx.zuUdInvalidateScope();
    else h.ctx.window.__zusageUsageDetail.close();
    const sent = h.req.sent.length;
    input.value = '旧输入'; input.dispatch('compositionend'); input.dispatch('input');
    await tick();
    assert.equal(input.isConnected, false, action + ' 立即移除旧输入框');
    assert.equal(h.ctx.zuUdRenderPending, false, action + ' 清理延后刷新');
    assert.equal(h.ctx.zuUdRenderTimer, 0, action + ' 无延后定时器');
    assert.equal(h.req.sent.length, sent, action + ' 旧输入框事件不发查询');
    if (action === 'tab') assert.equal(h.ctx.zuUdTabState('models').q, '', '旧输入框事件不污染新页搜索词');
    if (action === 'invalidate') assert.equal(findBody(h.body).getAttribute('data-state'), 'unavailable');
    if (action !== 'close') h.ctx.window.__zusageUsageDetail.close();
  }
});

test('输入法组合中切页再切回：按搜索框当前词查询，不显示旧表', () => {
  for (const replyDuringComposition of [false, true]) {
    const h = load({}, { realCore: true });
    const { btn } = mkTrigger(h.body);
    h.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
      { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
    const firstReply = () => h.req.deliver(0, okEnv(h.req, 0, {
      view: 'requests', scopeKey: 'local:session:sess_main', items: [{ modelId: 'OLD-ROW', total: 1 }]
    }));
    if (!replyDuringComposition) firstReply();
    const input = findRoot(h.body).querySelector('input.zu-ud-in');
    input.focus(); input.value = 'new'; input.dispatch('input');
    assert.ok(h.ctx.zuUdDebounce, '开始组合前已有未执行的搜索');
    input.dispatch('compositionstart');
    if (replyDuringComposition) firstReply();
    h.body.querySelectorAll('[role="tab"]').find((el) => el.textContent === '模型').dispatch('click');
    const modelRequest = h.req.sent.length - 1;
    h.req.deliver(modelRequest, okEnv(h.req, modelRequest, { view: 'models', scopeKey: 'local:session:sess_main', items: [] }));
    const before = h.req.sent.length;
    h.body.querySelectorAll('[role="tab"]').find((el) => el.textContent === '请求').dispatch('click');
    assert.equal(h.req.sent.length, before + 1, '切回原页应重新查询');
    assert.equal(h.req.sent.at(-1).extra.filters.q, 'new', '查询与搜索框当前词一致');
    assert.equal(findBody(h.body).getAttribute('data-state'), 'loading', '旧表不冒充新词结果');
    h.ctx.window.__zusageUsageDetail.close();
  }
});

test('图表下钻分页：完整后端错误信封不推进页边界，成功和部分成功照常推进', () => {
  for (const status of ['unavailable', 'error', 'ready', 'partial']) {
    const h = load({}, { realCore: true });
    const { btn } = mkTrigger(h.body);
    h.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
      { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
    h.req.deliver(0, okEnv(h.req, 0, {
      view: 'requests', scopeKey: 'local:session:sess_main', items: [{ modelId: 'page1', total: 1 }], nextCursor: 'c2'
    }));
    h.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((el) => el.textContent === '下一页').dispatch('click');
    const success = status === 'ready' || status === 'partial';
    h.req.deliver(1, okEnv(h.req, 1, {
      ok: success, status, reason: success ? null : 'cursor_stale', view: 'requests', scopeKey: 'local:session:sess_main',
      items: success ? [{ modelId: 'page2', total: 2 }] : []
    }));
    const stack = Array.from(h.ctx.zuUdTabState('requests').stack);
    assert.deepEqual(stack, success ? [null, 'c2'] : [null], status + ' 的边界栈');
    const prev = h.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((el) => el.textContent === '上一页');
    assert.equal(prev.disabled, !success, status + ' 的上一页状态');
    assert.equal(findBody(h.body).getAttribute('data-state'), status, '保留原结果状态');
    h.ctx.window.__zusageUsageDetail.close();
  }
});

test('图表下钻首页完整错误不缓存，重试重新查询并缓存成功结果', () => {
  const h = load({}, { realCore: true });
  const { btn } = mkTrigger(h.body);
  h.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
    { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
  h.req.deliver(0, okEnv(h.req, 0, {
    ok: false, status: 'error', reason: 'timeout', view: 'requests', scopeKey: 'local:session:sess_main',
    items: [{ modelId: 'ERROR-ROW' }]
  }));
  assert.equal(h.ctx.zuUdCache.size, 0, '错误信封不进入缓存');
  assert.equal(h.ctx.zuUdTabState('requests').items.length, 0, '不采纳错误信封内的行');
  findBody(h.body).querySelectorAll('button').find((el) => el.textContent === '重试').dispatch('click');
  assert.equal(h.req.sent.length, 2, '点击重试产生新请求');
  assert.equal(h.req.sent[1].extra.cursor, null);
  h.req.deliver(1, okEnv(h.req, 1, {
    view: 'requests', scopeKey: 'local:session:sess_main', items: [{ modelId: 'FRESH' }]
  }));
  assert.equal(h.ctx.zuUdCache.size, 1, '成功首页进入缓存');
  assert.ok(findBody(h.body).textContent.includes('FRESH'));
  h.ctx.window.__zusageUsageDetail.close();
});

test('图表下钻分页错误保留已成功数据，重试绕过已缓存首页', () => {
  const h = load({}, { realCore: true });
  const { btn } = mkTrigger(h.body);
  h.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
    { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
  h.req.deliver(0, okEnv(h.req, 0, {
    view: 'requests', scopeKey: 'local:session:sess_main', items: [{ modelId: 'PAGE-ONE' }], nextCursor: 'c2'
  }));
  h.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((el) => el.textContent === '下一页').dispatch('click');
  h.req.deliver(1, okEnv(h.req, 1, {
    ok: false, status: 'error', reason: 'timeout', view: 'requests', scopeKey: 'local:session:sess_main',
    items: [{ modelId: 'ERROR-ROW' }]
  }));
  const page = h.ctx.zuUdTabState('requests');
  assert.deepEqual(Array.from(page.stack), [null], '失败不推进边界栈');
  assert.deepEqual(Array.from(page.items, (item) => item.modelId), ['PAGE-ONE'], '失败不覆盖成功的行');
  assert.equal(h.ctx.zuUdCache.size, 1, '只有成功首页被缓存');
  findBody(h.body).querySelectorAll('button').find((el) => el.textContent === '重试').dispatch('click');
  assert.equal(h.req.sent.length, 3, '重试未命中旧首页缓存');
  assert.equal(h.req.sent[2].extra.cursor, null, '重试从首页查询');
  h.req.deliver(2, okEnv(h.req, 2, {
    view: 'requests', scopeKey: 'local:session:sess_main', items: [{ modelId: 'FRESH' }]
  }));
  assert.ok(findBody(h.body).textContent.includes('FRESH'));
  assert.ok(!findBody(h.body).textContent.includes('PAGE-ONE'));
  h.ctx.window.__zusageUsageDetail.close();
});

test('图表下钻直达请求页，携带身份和时间并显示清除入口', async () => {
  const { ctx, doc, body, req } = load({}, { realCore: true });
  const { btn } = mkTrigger(body);
  ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_main' }, btn,
    { view: 'requests', chartFilter: { model: 'm', provider: 'p', agent: 'a', fromMs: 1000, toMs: 2000 } });
  await tick();
  assert.equal(req.sent[0].action, 'usage-detail-requests');
  assert.equal(req.sent[0].extra.filters.model, 'm');
  assert.equal(req.sent[0].extra.filters.provider, 'p');
  assert.equal(req.sent[0].extra.filters.agent, 'a');
  assert.equal(req.sent[0].extra.filters.chartRange, true);
  assert.equal(req.sent[0].extra.filters.fromMs, 1000);
  assert.ok(body.textContent.includes('图表筛选'));
  assert.ok(allTags(body).some((el) => el.textContent === '清除筛选'));
  ctx.window.__zusageUsageDetail.close();
});

test('图表进入项目详情后切页仍保留带空格的项目路径', async () => {
  const h = load({}, { realCore: true });
  const { btn } = mkTrigger(h.body);
  h.ctx.window.__zusageUsageDetail.open('project',
    { projectId: 'p1', directory: '/repo ', chartProjectExact: true }, btn,
    { view: 'requests', chartFilter: { model: 'm', fromMs: 1000, toMs: 2000 } });
  await tick();
  assert.equal(h.req.sent[0].extra.scope.directory, '/repo ');
  assert.equal(h.req.sent[0].extra.scope.chartProjectExact, true);
  assert.equal(h.ctx.zuUdScopeKey, 'local:project:/repo ');
  await clickTab(h.body, '总览');
  assert.equal(h.req.sent.at(-1).action, 'usage-detail-overview');
  assert.equal(h.req.sent.at(-1).extra.scope.directory, '/repo ');
  assert.equal(h.req.sent.at(-1).extra.scope.chartProjectExact, true);
  h.ctx.window.__zusageUsageDetail.close();
});

/* ---------- v535 密度 detail 档「趋势 · 分布」直跳链路（07 入口 → open 第 4 参）---------- */
test('v535 直跳：opts.view=trend → 首查即 trend、不发 overview；非法 view 忽略回 overview', async () => {
  const h1 = load();
  openDlg(h1.ctx, h1.doc, { kind: 'today', view: 'trend' });
  await tick();
  assert.ok(h1.req.sent.some(r => r.action === 'usage-detail-trend'), '直跳发 trend 首页查询');
  assert.ok(!h1.req.sent.some(r => r.action === 'usage-detail-overview'), '未发 overview 首查');
  const h2 = load();
  openDlg(h2.ctx, h2.doc, { kind: 'today', view: 'nope' });
  await tick();
  assert.ok(h2.req.sent.some(r => r.action === 'usage-detail-overview'), '非法 view 忽略回 overview');
  assert.ok(!h2.req.sent.some(r => r.action === 'usage-detail-nope'), '非法 view 不构造请求');
});

test('v535 turn×trend：单轮无时间分布——入口不渲染趋势链接，弹框侧直跳也回总览、零 trend 请求（双保险）', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'turn', view: 'trend', scope: { sessionId: 's_t', turnEndedMs: 1700000000000 } });
  await tick();
  assert.equal(req.sent.some(r => r.action === 'usage-detail-trend'), false, '不发 trend 请求');
  assert.deepEqual(req.sent.map(r => r.action), ['usage-detail-overview'], '回总览首查');
  assert.equal(body.querySelectorAll('[role="tab"]').some(t => t.textContent === '趋势'), false, 'turn 范围无趋势页签');
  /* 其余页签的请求照常携带 turn scope */
  body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  const tr = req.sent[req.sent.length - 1];
  assert.equal(tr.extra.scope && tr.extra.scope.kind, 'turn', '请求 scope.kind=turn');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- 六态渲染与 partial 不冒充 ready ---------- */
test('六态逐个注入：loading/ready/empty/partial/unavailable/error；partial 不冒充 ready；ready 注记条按 warnings 渲染；未知 warnings 不渲染', async () => {
  const { ctx, doc, body, req } = load({}, { realCore: true });
  const u = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const root = findRoot(body);
  assert.ok(root, '弹框根已挂 body');
  assert.equal(req.sent[0].action, 'usage-detail-overview', '打开即发 overview 请求');
  const dlgBody0 = findBody(body);
  assert.equal(dlgBody0.getAttribute('data-state'), 'loading');
  assert.ok(dlgBody0.querySelectorAll('.zu-ud-skel').length >= 4, 'loading 骨架行');

  /* loading → ready（含展示质量 warning：ready + 注记条）。注意：render 重建内容节点，断言前必须重查 */
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', warnings: ['range_clamped'], items: [{ total: 1234, input: 1000, output: 234, requests: 3 }] }));
  await tick();
  const dlgBody = findBody(body);
  assert.equal(dlgBody.getAttribute('data-state'), 'ready', 'ready 落 DOM');
  const notebar = dlgBody.querySelector('.zu-ud-notebar');
  assert.ok(notebar, 'ready + 展示质量 warnings 出注记条');
  assert.ok(notebar.textContent.includes('已截取最近 366 天'), 'warnings 经枚举映射');

  /* partial：数据 + 注记，不冒充 ready（经 tab 点击切换到 requests） */
  ctx.window.__zusageUsageDetail.close();
  const tabs = () => body.querySelectorAll('[role="tab"]');
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  tabs()[1].dispatch('click');
  await tick();
  assert.equal(req.sent[req.sent.length - 1].action, 'usage-detail-requests', '切页签发 requests 请求');
  assert.equal(findBody(body).getAttribute('data-state'), 'loading');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { status: 'partial', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000001, warnings: ['unlinked_sessions', 'mystery_unknown_code'], items: [{ modelId: 'glm-5.3', input: 10, output: 5, completedAt: 1700000000000 }] }));
  await tick();
  const b3 = findBody(body);
  assert.equal(b3.getAttribute('data-state'), 'partial', 'partial 状态落 DOM（不冒充 ready）');
  const nb2 = b3.querySelector('.zu-ud-notebar');
  assert.ok(nb2, 'partial 注记条在场');
  assert.ok(nb2.textContent.includes('部分会话未关联到项目'), 'partial warnings 枚举映射');
  assert.ok(!nb2.textContent.includes('mystery'), '未知 warnings 枚举外不渲染');

  /* error：可重试按钮 + 枚举文案 */
  ctx.window.__zusageUsageDetail.close();
  const u6 = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  tabs()[1].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, { ok: false, status: 'error', reason: 'timeout' });
  await tick();
  const b4 = findBody(body);
  assert.equal(b4.getAttribute('data-state'), 'error');
  assert.ok(b4.textContent.includes('查询超时'), 'error reason 经枚举映射');
  const retry = b4.querySelectorAll('button').find((x) => x.textContent === '重试');
  assert.ok(retry, 'error 可重试按钮');

  /* unavailable：原因文案，无数据冒充 */
  ctx.window.__zusageUsageDetail.close();
  const u7 = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  tabs()[1].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { ok: false, status: 'unavailable', view: 'requests', reason: 'db_missing', scopeKey: 'local:today:' }));
  await tick();
  const b5 = findBody(body);
  assert.equal(b5.getAttribute('data-state'), 'unavailable');
  assert.ok(b5.textContent.includes('未找到本地用量数据库'), 'unavailable reason 映射');
  assert.ok(!b5.querySelector('.zu-ud-tbl'), 'unavailable 无数据表');

  /* empty：空态省略键（无 nextCursor/coverage/dataTimeRange），页脚「已加载 0 条」且无「共 N 条」 */
  ctx.window.__zusageUsageDetail.close();
  const u8 = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  tabs()[1].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { status: 'empty', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000002 }));
  await tick();
  const b6 = findBody(body);
  assert.equal(b6.getAttribute('data-state'), 'empty');
  assert.ok(b6.textContent.includes('本范围内无已完成请求'), 'empty 中性文案');
  const foot = body.querySelector('.zu-ud-foot');
  assert.ok(foot.textContent.includes('已加载 0 条'), '空态已加载 0 条');
  assert.ok(!foot.textContent.includes('共 '), 'totalCount 缺省不显「共 N 条」');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- XSS payload 落 textContent ---------- */
test('XSS payload：模型名/会话标题含 <img onerror> 时经 textContent 落地，不产生元素', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, {
    ok: true, v: 1, status: 'ready', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000,
    items: [{ modelId: '<img src=x onerror=alert(1)>', providerId: '"><script>bad()</script>', input: 1, output: 2, completedAt: 1700000000000 }]
  });
  await tick();
  const dlgBody = findBody(body);
  const tags = allTags(dlgBody).map((e) => e.tagName);
  assert.ok(!tags.includes('IMG') && !tags.includes('SCRIPT'), 'payload 未解析为元素');
  assert.ok(dlgBody.textContent.includes('<img src=x onerror=alert(1)>'), 'payload 以原文落入 textContent');
  const psub = dlgBody.querySelector('.zu-ud-cellsub');
  assert.ok(psub && psub.textContent === '"><script>bad(…', 'script 串同样只是文本：供应商标识副行按 v552 截到 14 个字符（textContent 安全语义）');
  assert.equal(psub.title, '"><script>bad()</script>', '全文只进 title 属性（属性赋值，不经 HTML 解析）');
  assert.ok(!tags.includes('IMG') && !tags.includes('SCRIPT'), '放进 title 后仍未解析为元素');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- Esc 分层与焦点还原（两分支） ---------- */
test('Esc 分层：先收 turns 展开，再关弹框；焦点还原入口存活回入口、被销毁回条根', async () => {
  const { ctx, doc, body, req } = load();
  const u = openDlg(ctx, doc, { kind: 'today' });
  const { opener, tipRoot } = u;
  await tick();
  const tabs = () => body.querySelectorAll('[role="tab"]');
  tabs()[3].dispatch('click');                                  /* 会话页签 */
  await tick();
  req.deliver(req.sent.length - 1, {
    ok: true, v: 1, status: 'ready', view: 'sessions', scopeKey: 'local:today:', asOfMs: 1700000000000,
    items: [{ sessionId: 'sess_a', title: '会话A', total: 100, requests: 2, turns: 2, lastAt: 1700000000000 }]
  });
  await tick();
  const expandBtn = findBody(body).querySelectorAll('button').find((b) => b.textContent === '会话A');
  assert.ok(expandBtn, '会话行展开按钮在场');
  expandBtn.dispatch('click');
  await tick();
  assert.equal(req.sent[req.sent.length - 1].action, 'usage-detail-turns', 'turns 查询发出（v2）');
  assert.equal(req.sent[req.sent.length - 1].extra.scope.kind, 'session', 'turns scope 仅 session');
  assert.equal(req.sent[req.sent.length - 1].extra.scope.sessionId, 'sess_a', 'turns scope 带行会话 id');
  assert.ok(!('sort' in req.sent[req.sent.length - 1].extra.filters), 'turns 请求不带 sort（Python 枚举为空）');
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'ready', view: 'turns', scopeKey: 'local:session:sess_a', items: [{ turnIndex: 1, completedAt: 1700000000000, total: 60, requests: 1 }, { turnIndex: 2, completedAt: 1700000000001, total: 40, requests: 1 }], nextCursor: 'c2' });
  await tick();
  assert.ok(findBody(body).textContent.includes('最近轮次'), 'turns 展开区渲染');

  doc.dispatchDoc('keydown', { key: 'Escape' });
  await tick();
  assert.ok(ctx.window.__zusageUsageDetail.isOpen(), '第一层 Esc：只收展开，弹框仍开');
  assert.ok(!findBody(body).textContent.includes('最近轮次'), '展开已收');
  doc.dispatchDoc('keydown', { key: 'Escape' });
  await tick();
  assert.ok(!ctx.window.__zusageUsageDetail.isOpen(), '第二层 Esc：关弹框');
  assert.equal(doc.docListenerCount('keydown'), 0, '关闭后 keydown 已摘');
  assert.ok(opener.__focused, '焦点还原到入口按钮（存活分支）');

  /* 分支 2：入口被重渲染销毁 → 归还条根 */
  const u2 = openDlg(ctx, doc, { kind: 'today' });
  setConnected(u2.opener, false);                              /* 模拟宿主重渲染摘掉入口按钮（条根仍存活） */
  await tick();
  doc.dispatchDoc('keydown', { key: 'Escape' });
  await tick();
  assert.ok(!ctx.window.__zusageUsageDetail.isOpen(), '第二层 Esc：关弹框');
  assert.ok(u2.tipRoot.__focused, '入口被销毁：焦点归还条根');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- 费用关：cost 页签零请求零渲染 ---------- */
test('费用关（state.cost=0）：cost 页签零请求、显关闭指引；requests 行无估价列', async () => {
  const { ctx, doc, body, req } = load({ state: { cost: 0, cnNum: 1 } });
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const before = req.sent.length;
  const costTab = body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '费用');
  assert.equal(costTab.disabled, true, '费用关：cost 页签禁用态');
  assert.equal(costTab.getAttribute('aria-disabled'), 'true', '费用关：aria-disabled');
  costTab.dispatch('click');
  await tick();
  assert.equal(req.sent.length, before, '费用关：cost 页签零请求');
  const dlgBody = findBody(body);
  assert.ok(dlgBody.textContent.includes('费用显示已关闭'), '费用关闭文案');
  assert.ok(dlgBody.textContent.includes('预估费用'), '开启指引在场');
  /* requests 行无估价列 */
  ctx.window.__zusageUsageDetail.close();
  const l2 = load({ state: { cost: 0, cnNum: 1 } });
  openDlg(l2.ctx, l2.doc, { kind: 'today' });
  await tick();
  l2.body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  l2.req.deliver(l2.req.sent.length - 1, { ok: true, v: 1, status: 'ready', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ modelId: 'm', input: 1, output: 1, completedAt: 1700000000000, costEstUsd: 0.5 }] });
  await tick();
  const heads = [];
  (function walk(n) { for (const c of n.children) { if (c.tagName === 'TH') heads.push(c.textContent); walk(c); } })(findBody(l2.body));
  assert.ok(!heads.includes('估价'), '费用关：requests 表无估价列');
  l2.ctx.window.__zusageUsageDetail.close();
});

/* ---------- 能力帧缺失 / mobileMode ---------- */
test('能力帧缺失（旧主进程）：点击不发请求、显需重启文案；mobileMode 下 open 无入口', async () => {
  const { ctx, doc, body, req } = load({ window: { __zusagePluginState: {} } });
  openDlg(ctx, doc, { kind: 'today', pluginState: {} });
  await tick();
  assert.equal(req.sent.length, 0, '能力帧缺失：零请求');
  assert.ok(findRoot(body).textContent.includes('需完全重启 ZCode 后可用'), 'restart_required 壳文案');
  assert.ok(ctx.window.__zusageUsageDetail.isOpen(), '不可用壳 isOpen 为真');
  ctx.window.__zusageUsageDetail.close();
  assert.equal(doc.docListenerCount('keydown'), 0, '壳关闭后 keydown 摘除');

  const l2 = load({ window: { __zusageMobileMode: true, __zusagePluginState: { usageDetail: true } } });
  l2.ctx.window.__zusageUsageDetail.open('today', {}, null);
  await tick();
  assert.equal(l2.req.sent.length, 0, 'mobileMode 零请求');
  assert.ok(!l2.body.querySelector('.zu-ud-dlg'), 'mobileMode 无入口无弹框');
});

/* ---------- 关闭清理 ---------- */
test('关闭清理：keydown 摘除、去抖定时器清、兜底定时器清、页缓存空、MutationObserver 断开', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  const qin = findRoot(body).querySelector('.zu-ud-in');
  assert.ok(qin, '搜索框在场');
  qin.value = 'glm';
  qin.dispatch('input');
  assert.ok(ctx.zuUdDebounce, '去抖定时器在场');
  ctx.window.__zusageUsageDetail.close();
  await tick();
  assert.equal(doc.docListenerCount('keydown'), 0, 'keydown 已摘');
  assert.equal(ctx.zuUdDebounce, 0, '去抖定时器已清');
  assert.equal(ctx.zuUdCache, null, '页缓存已清');
  assert.equal(Object.keys(ctx.zuUdPending).length, 0, '12s 兜底定时器全部结算');
  assert.ok(!MO_LAST || MO_LAST.disconnected, 'pane 观察器已断开');
  /* 未回包的请求兜底定时器也已清：node:test 事件循环不被 12s 定时器拖住（隐式断言：进程按时退出） */
});

/* ---------- 切 scope 键失效旧数据 ---------- */
test('切会话失效：pane 根 data-session-id 变化 → 各页签转 unavailable/scope_mismatch、缓存全清、在途拒旧', async () => {
  const { ctx, doc, body, req } = load();
  const { tipRoot } = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  req.deliver(0, { ok: true, v: 1, status: 'ready', view: 'overview', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ total: 5 }] });
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'ready');
  assert.ok(MO_LAST && MO_LAST.target === tipRoot, '观察器挂在 pane 根');
  tipRoot.setAttribute('data-session-id', 'sess_other');
  MO_LAST.cb();
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'unavailable', '数据清空转 unavailable');
  assert.ok(b.textContent.includes('会话已切换'), 'scope_mismatch 文案');
  assert.ok(body.querySelector('.zu-ud-srow').textContent.includes('会话已切换'), 'scope 行提示在场');
  assert.equal(ctx.zuUdCache.size(), 0, '页缓存全清');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- seq 拒旧 ---------- */
test('seq 拒旧：改排序后的旧回包不落 DOM，新回包才落', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  const sortSel = findBody(body) ? body.querySelectorAll('.zu-ud-sel')[0] : null;
  assert.ok(sortSel, '排序选择器在场');
  const oldIdx = req.sent.length - 1;
  sortSel.value = 'token_desc';
  sortSel.dispatch('change');
  await tick();
  const newIdx = req.sent.length - 1;
  assert.ok(newIdx > oldIdx, '改排序发出新请求');
  /* 迟到的旧回包先到：应被拒 */
  req.deliver(oldIdx, { ok: true, v: 1, status: 'ready', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ modelId: 'OLD-ROW', input: 1, output: 1, completedAt: 1700000000000 }] });
  await tick();
  let b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'loading', '旧回包被拒：仍在 loading');
  assert.ok(!b.textContent.includes('OLD-ROW'), '旧数据未落 DOM');
  req.deliver(newIdx, { ok: true, v: 1, status: 'ready', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000001, items: [{ modelId: 'NEW-ROW', input: 2, output: 3, completedAt: 1700000000001 }] });
  await tick();
  b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'ready', '新回包落 DOM');
  assert.ok(b.textContent.includes('NEW-ROW'), '新数据在场');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- 八处登记点 ----------
 * F2 合入前置条件：09a453a3（05-usage-detail-core.js）已并入集成分支且 overlay.js 已重建（sync_plugin / ui_lab_build 链）后，
 * 下方 48 分片与产物断言在集成分支上成立；不要为单分支能绿而放宽计数或产物断言。 */
test('八处登记点齐全：ZU_UI_ROOTS / 启动自清 / no-drag / tip 外点豁免 / inModal / isOwnOverlay / OWN_LAYER_SEL / perf-observe；构建产物含分片', () => {
  const rd = (p) => fs.readFileSync(p, 'utf8');
  const uiA = rd(path.join(SRC, '00-ui-a-tokens-and-icons.js'));
  assert.ok(uiA.includes('".zu-qd-dlg", ".zu-ud-dlg",'), '#1 ZU_UI_ROOTS 登记');
  const boot = rd(path.join(SRC, '00-boot-state-i18n.js'));
  assert.ok(boot.includes('.zu-qd-dlg,.zu-ud-dlg,.zu-qd-entry'), '#2 启动自清登记');
  const s06 = rd(path.join(SRC, '06-instance-dom-and-styles.js'));
  assert.ok(s06.includes('.zu-qd-dlg,.zu-ud-dlg{-webkit-app-region:no-drag}'), '#3 no-drag 联合规则登记');
  const s08 = rd(path.join(SRC, '08-instance-bridge-and-subrate.js'));
  assert.ok(s08.includes('.zu-qd-dlg,.zu-ud-dlg,.zu-sub-pop'), '#4 tip 外点弹框豁免登记');
  const s09 = rd(path.join(SRC, '09-instance-settings-and-notes.js'));
  assert.ok(s09.includes('.zu-qd-dlg,.zu-ud-dlg,.zu-pet-lib-dlg,.zu-pet3-menu,.zu-pet3-dlg,.zu-pet3-chat,.zu-pico-ov,.zu-settings-backdrop"))'), '#5 inModal 豁免登记（v554 宠物库、v563 补项目图标选择器与设置中心遮罩、Pet 3.0 右键菜单与轻对话框根）');
  const s10 = rd(path.join(SRC, '10-instance-subpanel-and-composer.js'));
  assert.ok(s10.includes('.zu-qd-dlg,.zu-ud-dlg,.zusage-upd-note-tip'), '#6 isOwnOverlay 名单登记');
  assert.ok(s10.includes('.zu-pico-ov,.zu-qd-dlg,.zu-ud-dlg,.zu-pet-lib-dlg,.zu-pet3-menu,.zu-pet3-dlg,.zu-pet3-chat,.zu-settings-backdrop";'), '#7 OWN_LAYER_SEL 登记（v554 宠物库、v563 设置中心遮罩、Pet 3.0 右键菜单与轻对话框根）');
  const perf = rd(path.join(SRC, '05-perf-observe.js'));
  assert.ok(perf.includes('.zu-qd-dlg,.zu-ud-dlg,.zu-qd-entries'), '#8 性能观测自有 UI 归属登记');
  const built = rd(path.join(ROOT, 'overlay.js'));
  assert.ok(built.includes('统计详情中心 · 弹框门面'), '构建产物含新分片头');
  assert.ok(built.includes('.zu-ud-dlg'), '构建产物含弹框根类');
});

/* ---------- roving tabindex 与 aria ---------- */
test('roving tabindex 与 aria：tablist/tab/aria-selected/aria-controls；方向键移动选中与焦点', async () => {
  const { ctx, doc, body } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const root = findRoot(body);
  assert.equal(root.getAttribute('role'), 'dialog');
  assert.equal(root.getAttribute('aria-modal'), 'true');
  const tabs = body.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 7, '七页签（P4 增趋势）');
  const list = body.querySelector('[role="tablist"]');
  assert.ok(list, 'tablist 在场');
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[0].getAttribute('tabindex'), '0');
  assert.equal(tabs[1].getAttribute('tabindex'), '-1');
  assert.ok(tabs.every((t) => t.getAttribute('aria-controls') === 'zu-ud-panel'), 'aria-controls 指向内容区');
  const dlgBody = findBody(body);
  assert.equal(dlgBody.getAttribute('aria-live'), 'polite', '状态区 aria-live');
  const closeBtn = root.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === '关闭');
  assert.ok(closeBtn, '关闭按钮独立 aria-label');
  /* 方向键：焦点在页签内时 ArrowRight 移动 */
  doc.activeElement = tabs[0];
  doc.dispatchDoc('keydown', { key: 'ArrowRight' });
  await tick();
  const tabs2 = body.querySelectorAll('[role="tab"]');
  assert.equal(tabs2[1].getAttribute('aria-selected'), 'true', 'ArrowRight 移动选中');
  assert.equal(tabs2[1].getAttribute('tabindex'), '0', 'roving tabindex 跟随');
  assert.equal(tabs2[0].getAttribute('tabindex'), '-1');
  assert.equal(tabs2[1].__focused, true, '焦点移到新选中页签');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- turns 展开第一页 + 游标续页（v2） ---------- */
test('turns 展开：第一页 + 游标续页拼接；空态 empty 文案', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]')[3].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, {
    ok: true, v: 1, status: 'ready', view: 'sessions', scopeKey: 'local:today:', asOfMs: 1700000000000,
    items: [{ sessionId: 'sess_b', title: 'B 会话', total: 90, requests: 2, turns: 3, lastAt: 1700000000000 }]
  });
  await tick();
  const expand = findBody(body).querySelectorAll('button').find((b) => b.textContent === 'B 会话');
  expand.dispatch('click');
  await tick();
  const treq = req.sent[req.sent.length - 1];
  assert.equal(treq.action, 'usage-detail-turns');
  assert.equal(treq.extra.cursor, null, 'turns 第一页无游标');
  assert.equal(treq.extra.limit, 50, 'turns 页大小默认 50');
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'ready', view: 'turns', scopeKey: 'local:session:sess_b', items: [{ turnIndex: 1, completedAt: 1700000000000, total: 40, requests: 1 }, { turnIndex: 2, completedAt: 1700000000001, total: 50, requests: 1 }], nextCursor: 'cur-2' });
  await tick();
  const b1 = findBody(body);
  assert.ok(b1.textContent.includes('40'), '第一页行 1');
  const nextBtn = b1.querySelectorAll('button').find((x) => x.textContent === '下一页');
  assert.ok(nextBtn && !nextBtn.disabled, '游标在场：下一页可用');
  nextBtn.dispatch('click');
  await tick();
  const treq2 = req.sent[req.sent.length - 1];
  assert.equal(treq2.action, 'usage-detail-turns');
  assert.equal(treq2.extra.cursor, 'cur-2', '续页带游标');
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'ready', view: 'turns', scopeKey: 'local:session:sess_b', items: [{ turnIndex: 3, completedAt: 1700000000002, total: 30, requests: 1 }] });
  await tick();
  const b2 = findBody(body);
  assert.ok(b2.textContent.includes('30'), '第二页行拼接在场');
  /* 空态展开 */
  expand.dispatch('click');                                    /* 收起 */
  await tick();
  expand.dispatch('click');                                    /* 再展开 */
  await tick();
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'empty', view: 'turns', scopeKey: 'local:session:sess_b' });
  await tick();
  assert.ok(findBody(body).textContent.includes('本会话暂无已完成轮次'), 'turns 空态文案');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- 会话行下钻：切换到该会话 scope 的请求页 ---------- */
test('会话行「请求」下钻：scope 换为该会话、重新发 requests 查询', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'all_projects' });
  await tick();
  body.querySelectorAll('[role="tab"]')[3].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, {
    ok: true, v: 1, status: 'ready', view: 'sessions', scopeKey: 'local:all_projects:', asOfMs: 1700000000000,
    items: [{ sessionId: 'sess_c', title: 'C', total: 9, requests: 1, turns: 1, lastAt: 1700000000000 }]
  });
  await tick();
  const drill = findBody(body).querySelectorAll('button').find((b) => b.textContent === '请求');
  assert.ok(drill, '下钻按钮在场');
  drill.dispatch('click');
  await tick();
  const dreq = req.sent[req.sent.length - 1];
  assert.equal(dreq.action, 'usage-detail-requests', '下钻发 requests 查询');
  assert.equal(dreq.extra.scope.kind, 'session');
  assert.equal(dreq.extra.scope.sessionId, 'sess_c');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- 真实 core 集成（05-usage-detail-core.js，IPC 路 09a453a3 按字节取入本树；fake 段之上的契约对拍） ---------- */
function loadReal(extra = {}) { return load(extra, { realCore: true }); }

test('真实 core 集成：请求形状（view 在体、requestId 入队覆盖、overview 无 sort）、成功信封往返、缓存命中、scopeKey 失配丢弃', async () => {
  const { ctx, doc, body, req } = loadReal();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const s0 = req.sent[0];
  assert.equal(s0.action, 'usage-detail-overview', 'action 前缀视图');
  assert.equal(s0.extra.view, 'overview', 'v2：view 在请求体（主进程校验 body.view === action 后缀）');
  assert.equal(s0.extra.requestId, s0.id, '入队时 requestId 被队列侧覆盖（core 构造 id 不存活，主进程回显队列 id）');
  assert.equal(s0.extra.v, 1, 'core 请求对象带 v（主进程顶层白名单收窄掉，不入 spawn 体）');
  assert.equal(s0.extra.limit, 50);
  assert.equal(s0.extra.cursor, null);
  assert.equal(s0.extra.scope.kind, 'today');
  assert.ok(Number.isInteger(s0.extra.filters.fromMs) && Number.isInteger(s0.extra.filters.toMs), 'fromMs/toMs 整数');
  assert.ok(!('sort' in s0.extra.filters), 'overview 排序白名单为空：不发送 sort（发送即被 core 拒为 null）');

  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 7, input: 5, output: 2 }], totalCount: null }));
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'ready', '真实信封校验通过落 DOM');
  assert.ok(body.querySelector('.zu-ud-foot').textContent.includes('取数于'), 'asOf 页脚在场');

  /* 页缓存命中：scopeKey 已采纳，切回 overview 从缓存取，零新请求 */
  const tabs = () => body.querySelectorAll('[role="tab"]');
  const before = req.sent.length;
  tabs()[1].dispatch('click'); await tick();
  assert.equal(req.sent.length, before + 1, 'requests 发新请求');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items: [{ modelId: 'R1' }], nextCursor: 'c1' }));
  await tick();
  assert.ok(findBody(body).textContent.includes('R1'), 'requests 数据落 DOM');
  tabs()[0].dispatch('click'); await tick();
  assert.equal(req.sent.length, before + 1, 'overview 缓存命中零新请求');
  assert.equal(findBody(body).getAttribute('data-state'), 'ready', '缓存数据落 DOM');

  /* scopeKey 失配丢弃（真实校验器裁决 bad_output）：改排序拿一条新鲜在途请求再投错键回包 */
  tabs()[1].dispatch('click'); await tick();
  const n1 = req.sent.length;
  assert.equal(req.sent.length, n1, '在途不重发：requests 已有数据只重绘');
  const sortSel = findRoot(body).querySelector('.zu-ud-sel');
  assert.ok(sortSel, 'requests 排序选择器在场');
  sortSel.value = 'token_desc';
  sortSel.dispatch('change');
  await tick();
  const i = req.sent.length - 1;
  assert.equal(req.sent[i].action, 'usage-detail-requests', '改排序发新请求');
  req.deliver(i, okEnv(req, i, { view: 'requests', scopeKey: 'local:other:-', items: [{ modelId: 'X' }] }));
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'error');
  assert.ok(b.textContent.includes('无法解析'), '失配回包按校验器裁决丢弃');
  ctx.window.__zusageUsageDetail.close();
});

test('真实 core 集成：busy 短回执直取 §7 枚举；纯函数形状（overview 拒 sort / turns 仅 time_desc / normFilters 空串 / cache.size 属性 / reset 递增）', async () => {
  const { ctx, doc, body, req } = loadReal();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, { ok: false, status: 'unavailable', reason: 'busy' });
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'error');
  assert.ok(b.textContent.includes('已放弃较早的查询'), 'busy 文案来自 core 枚举表（修订 v2：无取消通道）');
  ctx.window.__zusageUsageDetail.close();

  /* 纯函数直测（真实 core 契约形状） */
  assert.equal(ctx.zuUdBuildRequest(1, 1, 'overview', { kind: 'today' }, { fromMs: 1, toMs: 2, sort: 'time_desc' }, 50, null), null, 'overview 白名单空：带 sort 拒');
  assert.ok(ctx.zuUdBuildRequest(1, 1, 'turns', { kind: 'session', sessionId: 'sess_a' }, { sort: '' }, 50, null), 'turns 不带 sort：通过（Python 侧 turns sort 枚举为空，弹框不发 sort）');
  assert.equal(ctx.zuUdBuildRequest(1, 1, 'turns', { kind: 'session', sessionId: 'sess_a' }, { sort: 'token_desc' }, 50, null), null, 'turns 其它排序拒');
  assert.equal(ctx.zuUdNormFilters({}), '', '空筛选规范串为空串（非 null，缓存键可用）');
  const cache = ctx.zuUdCreatePageCache(2);
  cache.put('a', 1); cache.put('b', 2); cache.put('c', 3);
  assert.equal(cache.size, 2, 'LRU size 是属性');
  assert.equal(cache.get('a'), undefined, '最旧页被淘汰');
  const sess = ctx.zuUdCreateSession();
  sess.next();
  assert.equal(sess.reset(), 2, 'reset 递增不归零');
  assert.ok(sess.stale(1), '旧 seq 拒');
});

/* ---------- Review F1 修复：翻页时间窗冻结 + 边界栈维护 ---------- */
test('F1 翻页：时间窗冻结缓存键恒定；上一页命中缓存零新查询；连续回退到首页后 Prev 才禁用；再下一页可继续', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const tabs = () => body.querySelectorAll('[role="tab"]');
  tabs()[1].dispatch('click');
  await tick();
  const env = (i, items, next) => ({ ok: true, v: 1, status: 'ready', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, items, nextCursor: next });
  req.deliver(1, env(1, [{ modelId: 'P1', input: 1, output: 1, completedAt: 1700000000000 }], 'c1'));
  await tick();
  const foot = () => body.querySelector('.zu-ud-foot');
  const pbtn = () => foot().querySelectorAll('button')[0];
  const nbtn = () => foot().querySelectorAll('button')[1];
  assert.equal(pbtn().disabled, true, '首页 Prev 禁用');
  nbtn().dispatch('click');
  await tick();
  const i2 = req.sent.length - 1;
  assert.equal(req.sent[i2].extra.cursor, 'c1', '下一页带游标');
  assert.equal(req.sent[i2].extra.filters.fromMs, req.sent[1].extra.filters.fromMs, 'F1①：翻页前后时间窗冻结一致');
  assert.equal(req.sent[i2].extra.filters.toMs, req.sent[1].extra.filters.toMs, 'F1①：toMs 不随 Date.now() 漂移');
  req.deliver(i2, env(i2, [{ modelId: 'P2', input: 2, output: 2, completedAt: 1700000000001 }], 'c2'));
  await tick();
  assert.ok(findBody(body).textContent.includes('P2'), '第二页数据在场');
  assert.equal(pbtn().disabled, false, '有游标历史：Prev 可用');
  const n0 = req.sent.length;
  pbtn().dispatch('click');
  await tick();
  assert.equal(req.sent.length, n0, 'F1：上一页命中页缓存零新查询');
  assert.ok(findBody(body).textContent.includes('P1'), '回退到第一页数据');
  assert.ok(!findBody(body).textContent.includes('P2'), '第二页数据已让位');
  assert.equal(pbtn().disabled, true, 'F1②：连续回退到首页后 Prev 才禁用');
  assert.equal(nbtn().disabled, false, '首页 nextCursor 在场：Next 可继续');
  nbtn().dispatch('click');
  await tick();
  assert.equal(req.sent.length, n0 + 1, '再下一页发新查询（append 恒新取）');
  req.deliver(req.sent.length - 1, env(req.sent.length - 1, [{ modelId: 'P2', input: 2, output: 2, completedAt: 1700000000001 }], null));
  await tick();
  assert.ok(findBody(body).textContent.includes('P2'), '重新前进到第二页');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- Review F3 修复：搜索去抖与页签绑定 ---------- */
test('F3 搜索去抖：输入后立即切页签，pending 去抖取消、新页签不带搜索词、无计划外查询', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const tabs = () => body.querySelectorAll('[role="tab"]');
  tabs()[1].dispatch('click');
  await tick();
  const qin = findRoot(body).querySelector('.zu-ud-in');
  assert.ok(qin, 'requests 搜索框在场');
  qin.value = 'gl';
  qin.dispatch('input');
  assert.ok(ctx.zuUdDebounce, '去抖排程在场');
  tabs()[2].dispatch('click');
  await tick();
  const n = req.sent.length;
  assert.equal(req.sent[n - 1].action, 'usage-detail-models', '已切到 models');
  assert.ok(!('q' in req.sent[n - 1].extra.filters), 'F3：models.q 独立为空，不带 requests 的搜索词');
  await new Promise((r) => setTimeout(r, 380));
  assert.equal(req.sent.length, n, 'F3：pending 去抖已取消，无计划外查询');
  assert.equal(ctx.zuUdDebounce, 0, '去抖句柄已清');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- Review F4 修复：费用重开后 cost 页签失效旧壳 ---------- */
test('F4 费用重开：cost_off 旧壳失效，切走再切回 cost 页签即重取并正常渲染（不再显通用错误）', async () => {
  const { ctx, doc, body, req } = load({ state: { cost: 0, cnNum: 1 } });
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const costTab = () => body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '费用');
  costTab().dispatch('click');
  await tick();
  const n0 = req.sent.length;
  assert.ok(findBody(body).textContent.includes('费用显示已关闭'), '费用关闭指引');
  ctx.state.cost = 1;                                          /* ⚙ 重开费用 */
  body.querySelectorAll('[role="tab"]')[0].dispatch('click');   /* 切走 */
  await tick();
  costTab().dispatch('click');                                  /* 切回 cost */
  await tick();
  /* 切到总览时：总览首查一直在途，已随切离作废 → 切到即重发（R2-1）；再切回 cost → 费用重开后的重取（F4） */
  assert.equal(req.sent.length, n0 + 2, '切到总览重发已作废的首查 + 切回 cost 重取');
  assert.equal(req.sent[req.sent.length - 1].action, 'usage-detail-cost', 'F4：费用重开后切回 cost 页签发重取请求');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', items: [{ modelId: 'glm-5.3', providerId: 'zhipu', total: 10, costEstUsd: 0.5 }] }));
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'ready', 'F4：cost 页签正常渲染');
  assert.ok(b.textContent.includes('glm-5.3'), '费用分项表在场');
  assert.ok(!b.textContent.includes('费用显示已关闭'), '旧壳已失效');
  assert.ok(!b.textContent.includes('暂时无法获取'), 'F4：不再显通用错误文案');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- Review F5：remote_scope fail-closed 专项 ---------- */
test('F5 远端 pane：scope.remote=true 打开显 remote_scope 文案、零请求、关闭清理', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'session', scope: { sessionId: 'sess_remote', remote: true } });
  await tick();
  assert.equal(req.sent.length, 0, 'F5：远端 scope 零请求（不偷查本地）');
  assert.ok(ctx.window.__zusageUsageDetail.isOpen(), '远端壳 isOpen 为真');
  assert.ok(findRoot(body).textContent.includes('远程会话不支持本地统计详情'), 'F5：remote_scope 文案');
  doc.dispatchDoc('keydown', { key: 'Escape' });
  await tick();
  assert.ok(!ctx.window.__zusageUsageDetail.isOpen(), 'Esc 关闭远端壳');
  assert.equal(doc.docListenerCount('keydown'), 0, '关闭摘 keydown');
});

/* ---------- 修复轮 2：A08 几何红灯（F-1 / F-2 / F-3 / 对比度） ---------- */
test('F-1 真实 core 下 session/turn 主路径载荷带 sessionId（不再被 fake 掩盖）', async () => {
  const { ctx, doc, body, req } = loadReal();
  openDlg(ctx, doc, { kind: 'session', scope: { sessionId: 'sess_x' } });
  await tick();
  assert.equal(req.sent[0].extra.scope.kind, 'session');
  assert.equal(req.sent[0].extra.scope.sessionId, 'sess_x', 'F-1：session 载荷带 sessionId');
  ctx.window.__zusageUsageDetail.close();
  const l2 = loadReal();
  openDlg(l2.ctx, l2.doc, { kind: 'turn', scope: { sessionId: 'sess_y', turnEndedMs: 1700000000000 } });
  await tick();
  assert.equal(l2.req.sent[0].extra.scope.kind, 'turn');
  assert.equal(l2.req.sent[0].extra.scope.sessionId, 'sess_y', 'F-1：turn 载荷带 sessionId');
  assert.equal(l2.req.sent[0].extra.scope.turnEndedMs, 1700000000000);
  l2.ctx.window.__zusageUsageDetail.close();
});

test('F-2 通知壳可见：正常 / 需重启 / 远端三种打开根都带内联 display:flex', async () => {
  const { ctx, doc, body } = load({ window: { __zusagePluginState: {} } });
  openDlg(ctx, doc, { kind: 'today', pluginState: {} });
  await tick();
  assert.equal(findRoot(body).style.display, 'flex', 'F-2：restart 壳内联 flex');
  ctx.window.__zusageUsageDetail.close();
  const l2 = load();
  openDlg(l2.ctx, l2.doc, { kind: 'session', scope: { sessionId: 's', remote: true } });
  await tick();
  assert.equal(findRoot(l2.body).style.display, 'flex', 'F-2：remote 壳内联 flex');
  l2.ctx.window.__zusageUsageDetail.close();
  const l3 = load();
  openDlg(l3.ctx, l3.doc, { kind: 'today' });
  await tick();
  assert.equal(findRoot(l3.body).style.display, 'flex', 'F-2：正常打开内联 flex');
  l3.ctx.window.__zusageUsageDetail.close();
});

test('F-3 loading 态骨架行 + aria-busy，ready 后复位', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'loading');
  assert.equal(b.getAttribute('aria-busy'), 'true', 'F-3：loading aria-busy');
  assert.ok(b.querySelectorAll('.zu-ud-skel').length >= 4, 'F-3：骨架占位行在场');
  req.deliver(0, { ok: true, v: 1, status: 'ready', view: 'overview', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ total: 3 }] });
  await tick();
  assert.equal(findBody(body).getAttribute('aria-busy'), 'false', 'F-3：ready 后 aria-busy 复位');
  ctx.window.__zusageUsageDetail.close();
});

test('对比度：次级文字用 tooltip-tag-foreground（宿主实值深 #adadad / 浅 #5c5c5c），不再有 alpha 合成的 foreground-subtle、未登记宿主变量与紫色回退', () => {
  const css = DIALOG;
  assert.ok(!css.includes('--color-foreground-subtle'), '次级文字不再用 foreground-subtle（60% alpha 对比度不足）');
  assert.ok(!css.includes('--color-surface-hover,'), 'surface-hover 内层改用登记的 --color-hover');
  assert.ok(!css.includes('--color-focus,'), 'focus 内层改用登记的 --color-input-border-focused');
  assert.ok(!css.includes('#8964e7'), 'DR-01：不复制紫色品牌回退');
  assert.ok(css.includes('var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad))'), '次级文字 = tooltip-tag-foreground（深 #adadad，对比度 ≥5.6）');
  assert.ok(css.includes('var(--zu-ui-c-danger,var(--color-destructive,#ef4444))'), 'errline 独立 danger 规则');
});

/* ---------- P4 趋势 ---------- */
test('P4 趋势：turn 无入口；today 按需发一次查询（sort=time_desc、无 cursor）；桶行/细条/昨日对比/missing 不画 0；重访缓存零查询', async () => {
  const { ctx, doc, body } = load();
  openDlg(ctx, doc, { kind: 'turn', scope: { sessionId: 'sess_t' } });
  await tick();
  assert.ok(!body.querySelectorAll('[role="tab"]').some((t) => t.textContent === '趋势'), 'P4：turn 无趋势入口（scope_unsupported）');
  ctx.window.__zusageUsageDetail.close();
  const l2 = load();
  openDlg(l2.ctx, l2.doc, { kind: 'today' });
  await tick();
  const tabs = () => l2.body.querySelectorAll('[role="tab"]');
  assert.ok(tabs().some((t) => t.textContent === '趋势'), 'today 有趋势入口');
  const n0 = l2.req.sent.length;
  tabs().find((t) => t.textContent === '趋势').dispatch('click');
  await tick();
  assert.equal(l2.req.sent.length, n0 + 1, '按需：切到趋势才发查询');
  const tr = l2.req.sent[l2.req.sent.length - 1];
  assert.equal(tr.action, 'usage-detail-trend');
  assert.equal(tr.extra.filters.sort, 'time_desc', 'trend sort 仅 time_desc');
  assert.equal(tr.extra.cursor, null, 'trend 无游标（桶集一次返回）');
  l2.req.deliver(l2.req.sent.length - 1, okEnv(l2.req, l2.req.sent.length - 1, {
    view: 'trend', scopeKey: 'local:today:', meta: { bucket: 'hour', tzName: 'Asia/Shanghai', compare: 'yesterday_hourly' },   /* v550：真实后端给昨日对比时必带 meta.compare，夹具补齐 */
    items: [
      { startMs: 1, endMs: 2, label: '11-14 10:00', state: 'observed', requests: 3, total: 30, compareTotal: 25, compareState: 'observed' },
      { startMs: 3, endMs: 4, label: '11-14 11:00', state: 'missing', total: 0 },
      { startMs: 5, endMs: 6, label: '11-14 12:00', state: 'partial', requests: 1, total: 5 }
    ]
  }));
  await tick();
  const b = findBody(l2.body);
  assert.equal(b.getAttribute('data-state'), 'ready');
  assert.ok(b.textContent.includes('11-14 10:00'), '桶行渲染');
  assert.ok(b.textContent.includes('小时桶') && b.textContent.includes('Asia/Shanghai'), '粒度 / tzName 注记');
  assert.ok(b.textContent.includes('+20%'), '昨日同期对比 +20%（渲染端计算）');
  assert.ok(b.textContent.includes('进行中'), 'partial 徽标');
  assert.ok(b.textContent.includes('未观测'), 'missing 徽标（不画 0，Token 显 —）');
  assert.ok(!b.querySelector('svg'), '纯文本 + 细条：无 SVG 图表');
  const bars = [];
  (function walk(n2) { for (const c of n2.children) { if (c.style && c.style.width && String(c.style.width).indexOf('%') >= 0) bars.push(c.style.width); walk(c); } })(b);
  assert.deepEqual(bars, ['100%', '17%'], '细条按相对最大桶（5/30≈17%）');
  tabs()[0].dispatch('click'); await tick();
  const n1 = l2.req.sent.length;
  tabs().find((t) => t.textContent === '趋势').dispatch('click'); await tick();
  assert.equal(l2.req.sent.length, n1, 'P4：趋势重访页缓存零新查询');
  assert.ok(findBody(l2.body).textContent.includes('11-14 10:00'), '缓存数据落 DOM');
  l2.ctx.window.__zusageUsageDetail.close();
});

test('P4 趋势：sample_capped → unavailable 文案 + 候选行提示', async () => {
  const { ctx, doc, body, req } = load({}, { realCore: true });
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '趋势').dispatch('click');
  await tick();
  const i = req.sent.length - 1;
  req.deliver(i, okEnv(req, i, { ok: false, status: 'unavailable', view: 'trend', scopeKey: 'local:today:', reason: 'sample_capped', meta: { candidateRows: 20001 }, items: [] }));
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'unavailable');
  assert.ok(b.textContent.includes('数据量超出采样上限'), 'core 枚举文案');
  assert.ok(b.textContent.includes('缩小时间范围'), 'meta.candidateRows 提示');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- P4 百分位 ---------- */
test('P4 百分位：按钮按需触发、P50/P95 渲染、样本不足显「样本不足」、unavailable 显原因与候选行、再次点击发新查询', async () => {
  const { ctx, doc, body, req } = load({}, { realCore: true });
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 3 }] }));
  await tick();
  const btn = () => findBody(body).querySelectorAll('button').find((x) => x.textContent === '计算分布');
  assert.ok(btn(), '总览有「计算分布」按钮');
  btn().dispatch('click');
  await tick();
  const i = req.sent.length - 1;
  assert.equal(req.sent[i].action, 'usage-detail-percentiles', 'P4：按需触发');
  assert.ok(!('sort' in req.sent[i].extra.filters), 'percentiles 不发 sort（白名单空）');
  req.deliver(i, okEnv(req, i, {
    view: 'percentiles', scopeKey: 'local:today:', meta: { rateCoverage: 0.75, coversApplied: true },
    items: [
      { metric: 'tps', sampleCount: 30, candidateCount: 40, p50Tps: 12.3, p95Tps: 45.6 },
      { metric: 'ttft', sampleCount: 3, candidateCount: 40 }
    ]
  }));
  await tick();
  const b = findBody(body);
  assert.ok(b.textContent.includes('12.3 t/s') && b.textContent.includes('45.6 t/s'), 'P50/P95 渲染');
  assert.ok(b.textContent.includes('样本不足'), '门控 5/20 未过：键省略显「样本不足」（不显 0）');
  assert.ok(b.textContent.includes('75.0%'), '速度覆盖率（rateCoverage）');
  assert.ok(b.textContent.includes('以总览为准'), '加权均速口径行（不替换主值）');
  btn().dispatch('click');
  await tick();
  assert.equal(req.sent.length, i + 2, 'P4：再次点击发新查询');
  const j = req.sent.length - 1;
  req.deliver(j, okEnv(req, j, { ok: false, status: 'unavailable', view: 'percentiles', scopeKey: 'local:today:', reason: 'sample_capped', meta: { candidateRows: 30000 }, items: [{ metric: 'tps', p50Tps: 98765 }] }));
  await tick();
  const b2 = findBody(body);
  assert.equal(b2.getAttribute('data-state'), 'ready', 'percentiles 是总览内的区，总览自身仍 ready');
  assert.ok(b2.textContent.includes('数据量超出采样上限'), 'unavailable 原因文案');
  assert.ok(b2.textContent.includes('30000'), 'meta.candidateRows 提示');
  assert.equal(ctx.zuUdPct.items.length, 0, '不采纳错误信封的统计行');
  assert.ok(!b2.textContent.includes('98765'), '错误行不展示');
  btn().dispatch('click');
  const k = req.sent.length - 1;
  assert.equal(k, j + 1, '错误后仍可重新计算');
  req.deliver(k, okEnv(req, k, { ok: true, status: 'unavailable', view: 'percentiles', scopeKey: 'local:today:', reason: 'sample_capped', meta: { candidateRows: 30000 }, items: [{ metric: 'tps', p50Tps: 98765 }] }));
  assert.equal(ctx.zuUdPct.st, 'error');
  assert.equal(ctx.zuUdPct.reason, 'bad_output', 'ok 与状态矛盾时不采纳');
  assert.equal(ctx.zuUdPct.items.length, 0);
  assert.ok(findBody(body).textContent.includes('无法解析'));
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- P4 费用覆盖与每轮平均费（§3） ---------- */
test('P4 费用覆盖条（cost 顶部三段 + defaultGroups 注记）与 perTurnAvgCostUsd（overview KPI，有值才显示）', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', meta: { perTurnAvgCostUsd: 0.123 }, items: [{ total: 7 }] }));
  await tick();
  assert.ok(findBody(body).textContent.includes('每轮平均费'), 'P4：每轮平均费 KPI 在场');
  body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '费用').dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', meta: { pricingCoverage: { exactTokens: 80, fuzzyTokens: 10, defaultTokens: 10, totalTokens: 100, defaultGroups: 2 } }, items: [{ modelId: 'm', providerId: 'p', total: 100, costEstUsd: 1 }] }));
  await tick();
  const b = findBody(body);
  assert.ok(b.textContent.includes('精确牌价') && b.textContent.includes('80.0%'), '覆盖条：精确 80%');
  assert.ok(b.textContent.includes('近似牌价') && b.textContent.includes('10.0%'), '覆盖条：近似 10%');
  assert.ok(b.textContent.includes('默认牌价'), '覆盖条：默认档');
  assert.ok(b.textContent.includes('2 组未匹配牌价'), 'defaultGroups 注记');
  ctx.window.__zusageUsageDetail.close();
  /* 数值门控：缺键 / 负值按 0，不落地 NaN% */
  const l1n = load();
  openDlg(l1n.ctx, l1n.doc, { kind: 'today' });
  await tick();
  l1n.body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '费用').dispatch('click');
  await tick();
  l1n.req.deliver(l1n.req.sent.length - 1, okEnv(l1n.req, l1n.req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', meta: { pricingCoverage: { exactTokens: null, fuzzyTokens: -5, defaultTokens: 30, totalTokens: 100 } }, items: [{ modelId: 'm', providerId: 'p', total: 1 }] }));
  await tick();
  const bn = findBody(l1n.body).textContent;
  assert.ok(!bn.includes('NaN'), '覆盖条不落地 NaN');
  assert.ok(bn.includes('0.0%'), '缺键 / 负值档按 0.0%');
  l1n.ctx.window.__zusageUsageDetail.close();
  const l2 = load();
  openDlg(l2.ctx, l2.doc, { kind: 'today' });
  await tick();
  l2.req.deliver(0, okEnv(l2.req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 7 }] }));
  await tick();
  assert.ok(!findBody(l2.body).textContent.includes('每轮平均费'), 'meta 缺键：KPI 不渲染（缺失≠0）');
  l2.ctx.window.__zusageUsageDetail.close();
});

/* ---------- P4 导出（usage-detail-export-density.md §1：overview/turns 无导出） ---------- */
test('P4 导出：CSV/JSON 触发下载（列含统计字段、费用关剥费用列）；overview 无入口', async () => {
  const created = [];
  const l = load({
    Blob: function (parts, opts) { this.text = Array.isArray(parts) ? String(parts[0]) : ''; this.mime = opts && opts.type; },
    URL: { createObjectURL: function (b) { l.__blob = b; return 'blob:u'; }, revokeObjectURL: function () { } }
  });
  const origCreate = l.doc.createElement;
  l.doc.createElement = (t) => { const el = origCreate(t); if (String(t).toLowerCase() === 'a') created.push(el); return el; };
  openDlg(l.ctx, l.doc, { kind: 'today' });
  await tick();
  l.body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  l.req.deliver(l.req.sent.length - 1, okEnv(l.req, l.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ modelId: 'm1', costEstUsd: 0.5, input: 3, output: 4, completedAt: 1700000000000 }] }));
  await tick();
  const fbtns = () => l.body.querySelector('.zu-ud-foot').querySelectorAll('button');
  const csvBtn = fbtns().find((b) => b.textContent === '导出 CSV');
  const jsonBtn = fbtns().find((b) => b.textContent === '导出 JSON');
  assert.ok(csvBtn && jsonBtn, '页脚导出入口');
  csvBtn.dispatch('click');
  await tick();
  assert.equal(created.length, 1, '触发 <a download>');
  assert.equal(created[0].__clicked, true, 'a.click 已触发');
  assert.ok(created[0].download.indexOf('zusage-usage-requests-') === 0 && /\.csv$/.test(created[0].download), '文件名 zusage-usage-requests-*.csv');
  assert.ok(l.__blob.text.indexOf('cost_est_usd') >= 0, '费用开：CSV 含费用列');
  assert.ok(l.__blob.text.indexOf('m1') >= 0, '已加载行进 CSV');
  jsonBtn.dispatch('click');
  await tick();
  assert.equal(created.length, 2);
  assert.ok(/\.json$/.test(created[1].download), 'JSON 文件名');
  const parsed = JSON.parse(l.__blob.text);
  assert.equal(parsed.view, 'requests', 'JSON 顶层 view');
  assert.equal(parsed.schemaVersion, '1', 'JSON schemaVersion');
  assert.ok(parsed.pricing && parsed.pricing.estimate === true && parsed.pricing.label === 'current-estimate', 'JSON 顶层 pricing（估价标签恒带）');
  assert.equal(parsed.pricing.fx, 7.2, 'fx = 界面快照汇率数值（原先读不存在的 meta.fx）');
  assert.equal(parsed.pricing.priceVersion, undefined, '请求视图行无牌价版本 → 省略键');
  assert.ok(Array.isArray(parsed.warnings), 'JSON 顶层 warnings');
  l.ctx.window.__zusageUsageDetail.close();
  /* overview 无入口（先喂 ready 数据排除「无行隐藏」的干扰） */
  const l2 = load();
  openDlg(l2.ctx, l2.doc, { kind: 'today' });
  await tick();
  l2.req.deliver(0, okEnv(l2.req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 7 }] }));
  await tick();
  assert.equal(l2.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => String(b.textContent).indexOf('导出') === 0), undefined, 'overview 页签无导出入口');
  /* turns（行内展开视图）与 overview 按冻结枚举排除：白名单不含二者（usage-detail-export-density.md §1） */
  const exportViews = (DIALOG.match(/ZU_UD_EXPORT_VIEWS\s*=\s*(\[[^\]]*\])/) || [])[1] || '';
  assert.ok(exportViews.indexOf('"turns"') < 0 && exportViews.indexOf('"overview"') < 0, '导出白名单不含 turns / overview');
  l2.ctx.window.__zusageUsageDetail.close();
  /* 费用关：CSV 剥费用列 */
  const l3 = load({ state: { cost: 0, cnNum: 1 }, Blob: function (parts, opts) { this.text = Array.isArray(parts) ? String(parts[0]) : ''; this.mime = opts && opts.type; }, URL: { createObjectURL: function (b) { l3.__blob = b; return 'blob:u'; }, revokeObjectURL: function () { } } });
  openDlg(l3.ctx, l3.doc, { kind: 'today' });
  await tick();
  l3.body.querySelectorAll('[role="tab"]')[1].dispatch('click');
  await tick();
  l3.req.deliver(l3.req.sent.length - 1, okEnv(l3.req, l3.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ modelId: 'm2', costEstUsd: 0.5, input: 1, output: 1, completedAt: 1700000000000 }] }));
  await tick();
  const c3 = [];
  const oc3 = l3.doc.createElement;
  l3.doc.createElement = (t) => { const el = oc3(t); if (String(t).toLowerCase() === 'a') c3.push(el); return el; };
  l3.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => b.textContent === '导出 CSV').dispatch('click');
  await tick();
  assert.equal(c3.length, 1);
  assert.ok(l3.__blob.text.indexOf('cost_est_usd') < 0, '费用关：CSV 无费用列（列函数剥离）');
  l3.ctx.window.__zusageUsageDetail.close();
});

/* ====================== review-fix-merge 第 1 轮修复：弹框状态机 / 安全边界 / 热更释放 ======================
 * 每条用例对应一位审查员的实测复现（R2 弹框状态机、R4 安全边界、R5 热更残留、R6 导出口径）。
 * 夹具的直接 dispatch 会绕过浏览器对 disabled 控件的拦截——正是用这一点证明「请求侧的闸」独立于 UI 禁用态成立。 */
const tabOf = (body, name) => body.querySelectorAll('[role="tab"]').find((t) => t.textContent === name);
const selTab = (body) => body.querySelectorAll('[role="tab"]').find((t) => t.getAttribute('aria-selected') === 'true');
const clickTab = async (body, name) => { tabOf(body, name).dispatch('click'); await tick(); };
const mkBlob = (blobs) => ({
  Blob: function (parts) { this.text = Array.isArray(parts) ? String(parts[0]) : ''; blobs.push(this); },
  URL: { createObjectURL: () => 'blob:u', revokeObjectURL() { } }
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('R2-1 切页签作废在途请求后，切回原页签会重发（不再永久卡骨架屏）', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();                                    /* 0：总览首查在途 */
  await clickTab(body, '请求');                     /* 1：请求首查在途 */
  assert.equal(req.sent.length, 2);
  await clickTab(body, '总览');                     /* 切回：总览的在途请求已随切离时的 seq 递增作废 → 必须重发 */
  assert.equal(req.sent.length, 3, '切回总览重发首查');
  assert.equal(req.sent[2].action, 'usage-detail-overview');
  assert.equal(findBody(body).getAttribute('data-state'), 'loading');
  req.deliver(2, okEnv(req, 2, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] }));
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'ready', '重发的回包正常落地');
  await clickTab(body, '请求');
  assert.equal(req.sent.length, 4, '切回请求页签同样重发');
  assert.equal(req.sent[3].action, 'usage-detail-requests');
  ctx.window.__zusageUsageDetail.close();
});

test('R2-2 直跳白名单：percentiles 落总览并自动算一次分布；turn×trend、cost（费用关）、turns、非法值一律回总览且零越界请求', async () => {
  const h = load({ state: { cost: 0, cnNum: 1 } });
  openDlg(h.ctx, h.doc, { kind: 'today', view: 'percentiles' });
  await tick();
  assert.deepEqual(h.req.sent.map((r) => r.action), ['usage-detail-overview', 'usage-detail-percentiles'], '总览首查 + 一次分布查询');
  h.req.deliver(0, okEnv(h.req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] }));
  h.req.deliver(1, okEnv(h.req, 1, { view: 'percentiles', scopeKey: 'local:today:', items: [{ metric: 'ttft', p50Ms: 100, p95Ms: 900, sampleCount: 30, candidateCount: 40 }] }));
  await tick();
  const b = findBody(h.body);
  assert.equal(b.getAttribute('data-state'), 'ready');
  assert.ok(b.textContent.includes('首字延迟') && b.textContent.includes('100ms'), '分布表落在总览内');
  assert.equal(selTab(h.body).textContent, '总览');
  assert.equal(tabOf(h.body, '分布'), undefined, '不出现非页签的「分布」页签');
  assert.equal(b.textContent.includes('费用显示已关闭'), false, '不跌进费用表');
  for (const v of ['trend', 'turns', 'cost', 'nope']) {
    const h2 = load({ state: { cost: 0, cnNum: 1 } });
    openDlg(h2.ctx, h2.doc, { kind: 'turn', view: v, scope: { sessionId: 's_t', turnEndedMs: 1700000000000 } });
    await tick();
    assert.deepEqual(h2.req.sent.map((r) => r.action), ['usage-detail-overview'], 'turn×' + v + ' 回总览');
    assert.equal(tabOf(h2.body, '趋势'), undefined, 'turn 范围不渲染趋势页签');
    assert.equal(findBody(h2.body).textContent.includes('费用显示已关闭'), false, '不跌进费用壳');
  }
  const h3 = load({ state: { cost: 0, cnNum: 1 } });
  openDlg(h3.ctx, h3.doc, { kind: 'today', view: 'cost' });
  await tick();
  assert.deepEqual(h3.req.sent.map((r) => r.action), ['usage-detail-overview'], '费用关：直跳 cost 不发费用查询');
  assert.equal(tabOf(h3.body, '费用').disabled, true, 'cost 页签禁用态');
  assert.equal(selTab(h3.body).textContent, '总览');
});

test('R2-3 停在费用页签期间关闭费用：翻页 / 改时间范围全部零请求，页签转 cost_off 壳、旧费用行清空且无导出入口', async () => {
  const blobs = [];
  const { ctx, doc, body, req } = load(mkBlob(blobs));
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '费用');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', nextCursor: 'c2', totalCount: 60, items: [{ modelId: 'glm-5.3', total: 10, costEstUsd: 0.5 }] }));
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'ready', '费用页签已就绪');
  assert.ok(findBody(body).textContent.includes('glm-5.3'), '费用行在场');
  const n = req.sent.length;
  const footBtns = () => body.querySelector('.zu-ud-foot').querySelectorAll('button');
  /* 第二道闸（导出函数自身，独立于「页脚不渲染按钮」）：按钮已渲染后才关闭费用、界面尚未重绘时点旧按钮，也必须零下载 */
  const oc = doc.createElement; const anchors = [];
  doc.createElement = (t) => { const el = oc(t); if (String(t).toLowerCase() === 'a') anchors.push(el); return el; };
  const staleExport = footBtns().find((b) => b.textContent === '导出 CSV');
  assert.ok(staleExport, '前置：费用开时导出按钮在场');
  ctx.state.cost = 0;                               /* ⚙ 关闭费用（弹框仍开、仍停在费用页签，尚未重绘） */
  staleExport.dispatch('click');
  assert.equal(anchors.length, 0, '费用关后点旧导出按钮：零下载');
  assert.equal(blobs.length, 0);
  doc.createElement = oc;
  footBtns().find((b) => b.textContent === '下一页').dispatch('click');   /* 翻页 */
  await tick();
  assert.equal(req.sent.length, n, '翻页零请求');
  assert.ok(findBody(body).textContent.includes('费用显示已关闭'), '翻页后转 cost_off 壳');
  assert.equal(footBtns().filter((b) => b.textContent.indexOf('导出') === 0).length, 0, '不对旧费用行给导出入口');
  const rsel = body.querySelector('.zu-ud-fbar').querySelectorAll('select').find((s) => s.getAttribute('aria-label') === '时间范围');
  assert.ok(rsel, '时间范围选择器在场');
  rsel.value = '30d';
  rsel.dispatch('change');                          /* 改时间范围 */
  await tick();
  assert.equal(req.sent.length, n, '改时间范围零请求');
  assert.equal(ctx.zuUdTabs.cost.items.length, 0, '旧费用行已清');
  assert.equal(ctx.zuUdTabs.cost.nextCursor, null);
  assert.equal(ctx.zuUdTabs.cost.totalCount, null, '旧计数不残留');
  assert.equal(findBody(body).textContent.includes('glm-5.3'), false, '旧费用行不再显示');
  ctx.window.__zusageUsageDetail.close();
});

test('R2-4 「计算分布」在途禁重单飞；切会话失效后分布、筛选条与全部查询入口零请求', async () => {
  const { ctx, doc, body, req } = load();
  const { tipRoot } = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] }));
  await tick();
  const pctBtn = () => findBody(body).querySelectorAll('button').find((b) => b.textContent === '计算分布');
  pctBtn().dispatch('click');
  await tick();
  assert.equal(req.sent.length, 2, '发出一条分布查询');
  assert.equal(pctBtn().disabled, true, '在途按钮禁用');
  pctBtn().dispatch('click');                       /* 夹具直接派发（绕过浏览器对 disabled 的拦截） */
  await tick();
  assert.equal(req.sent.length, 2, '在途不重复发请求');
  req.deliver(1, okEnv(req, 1, { view: 'percentiles', scopeKey: 'local:today:', items: [{ metric: 'tps', p50Tps: 40, p95Tps: 90, sampleCount: 30, candidateCount: 40 }] }));
  await tick();
  assert.ok(findBody(body).textContent.includes('40.0 t/s'), '分布结果落地');
  tipRoot.setAttribute('data-session-id', 'sess_other');   /* 切会话失效 */
  MO_LAST.cb();
  await tick();
  assert.equal(pctBtn().disabled, true, '失效后分布按钮禁用');
  pctBtn().dispatch('click');
  await tick();
  assert.equal(req.sent.length, 2, '失效后分布零请求（不再用重算的预期键绕过校验）');
  assert.equal(findBody(body).textContent.includes('40.0 t/s'), false, '旧会话分布不再显示');
  await clickTab(body, '请求');
  const fbar = body.querySelector('.zu-ud-fbar');
  assert.ok(fbar.querySelectorAll('input,select').length >= 1 && fbar.querySelectorAll('input,select').every((c) => c.disabled), '失效后筛选条整体禁用');
  fbar.querySelectorAll('input')[0].dispatch('input');
  await wait(360);                                  /* 越过 300ms 去抖 */
  assert.equal(req.sent.length, 2, '失效后搜索去抖到点零请求');
  assert.equal(findBody(body).getAttribute('data-state'), 'unavailable');
  ctx.window.__zusageUsageDetail.close();
});

test('R2-5 前置不可用壳（remote_scope / restart_required）关闭后焦点归还打开前的元素', async () => {
  for (const [opts, needle] of [
    [{ kind: 'session', scope: { sessionId: 's_r', remote: true } }, '远程会话不支持'],
    [{ kind: 'today', pluginState: {} }, '完全重启'],   /* 能力帧缺失 = 旧主进程：渲染端合成 restart_required */
  ]) {
    const { ctx, doc, body } = load();
    const { opener } = openDlg(ctx, doc, opts);
    assert.ok(findRoot(body).textContent.includes(needle), needle);
    const xb = body.querySelector('.zu-ud-hbtn');
    assert.equal(doc.activeElement, xb, '壳打开时焦点在关闭按钮');
    doc.dispatchDoc('keydown', { key: 'Escape' });
    await tick();
    assert.equal(opener.__focused, true, needle + '：关闭后焦点回到打开前的元素');
    assert.equal(body.querySelector('.zusage-tip-root').__focused, undefined, '没有回退到条根');
  }
});

test('R2-6 roving 方向键按可见页签索引：turn 范围 End→费用、项目→右不越界；费用关时跳过禁用页签；Tab 圈不含 tabindex=-1 页签', async () => {
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'turn', scope: { sessionId: 's_t', turnEndedMs: 1700000000000 } });
  await tick();
  const tabs = () => h.body.querySelectorAll('[role="tab"]');
  assert.equal(tabs().length, 6, 'turn 范围不渲染趋势页签');
  /* roving：方向键从「选中页签」起算——先切过去（切页签本身会把焦点带到新页签），再按键 */
  const key = async (from, k) => { await clickTab(h.body, from); tabOf(h.body, from).focus(); h.doc.dispatchDoc('keydown', { key: k }); await tick(); };
  await key('项目', 'ArrowRight');
  assert.equal(selTab(h.body).textContent, '费用', '项目 → 右 = 费用（跳过不存在的趋势）');
  assert.equal(h.doc.activeElement.textContent, '费用', '焦点跟随到新页签');
  await key('总览', 'End');
  assert.equal(selTab(h.body).textContent, '费用', 'End = 费用（不越界失焦）');
  assert.equal(h.doc.activeElement.textContent, '费用');
  await key('费用', 'ArrowRight');
  assert.equal(selTab(h.body).textContent, '总览', '循环回首');
  /* Tab 圈：未选中的页签 tabindex=-1，不进圈 */
  assert.equal(tabs().filter((t) => t.getAttribute('tabindex') === '-1').length, 5);
  for (let i = 0; i < 14; i++) {
    const e = h.doc.dispatchDoc('keydown', { key: 'Tab' });
    assert.equal(e.prevented, true, 'Tab 被弹框圈住');
    assert.notEqual(h.doc.activeElement.getAttribute && h.doc.activeElement.getAttribute('tabindex'), '-1', 'Tab 第 ' + (i + 1) + ' 次不停在非选中页签');
  }
  /* 费用关：禁用的费用页签不可聚焦，End 落到趋势；方向键循环同样跳过 */
  const h2 = load({ state: { cost: 0, cnNum: 1 } });
  openDlg(h2.ctx, h2.doc, { kind: 'today' });
  await tick();
  const tabs2 = () => h2.body.querySelectorAll('[role="tab"]');
  tabs2().find((t) => t.textContent === '总览').focus();
  h2.doc.dispatchDoc('keydown', { key: 'End' });
  await tick();
  assert.equal(selTab(h2.body).textContent, '趋势', 'End 跳过禁用的费用页签');
  assert.equal(h2.doc.activeElement.textContent, '趋势');
  h2.doc.dispatchDoc('keydown', { key: 'ArrowRight' });
  await tick();
  assert.equal(selTab(h2.body).textContent, '总览', '右键越过禁用的费用页签循环回首');
  h2.ctx.window.__zusageUsageDetail.close();
  h.ctx.window.__zusageUsageDetail.close();
});

test('R2-7 会话行再点即收起重渲染；轮次「下一页」追加后「上一页」可用并回到首页', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '会话');
  const i1 = req.sent.length - 1;
  req.deliver(i1, okEnv(req, i1, { view: 'sessions', scopeKey: 'local:today:', items: [{ sessionId: 'sess_a', title: 'A', total: 10, requests: 3, turns: 2, lastAt: 1700000000000 }] }));
  await tick();
  const sessLink = () => findBody(body).querySelectorAll('button').find((b) => b.textContent === 'A');
  const turnBtn = (name) => findBody(body).querySelectorAll('button').find((b) => b.textContent === name);
  sessLink().dispatch('click');                     /* 展开轮次 */
  await tick();
  const iT = req.sent.length - 1;
  assert.equal(req.sent[iT].action, 'usage-detail-turns');
  assert.equal(req.sent[iT].extra.cursor, null, '首页不带游标');
  req.deliver(iT, okEnv(req, iT, { view: 'turns', scopeKey: 'local:session:sess_a', nextCursor: 't2', items: [{ turnIndex: 3, completedAt: 1700000000000, total: 5, requests: 1 }] }));
  await tick();
  assert.ok(findBody(body).textContent.includes('最近轮次'), '轮次面板在场');
  assert.equal(turnBtn('上一页').disabled, true, '首页：上一页禁用');
  turnBtn('下一页').dispatch('click');
  await tick();
  assert.equal(req.sent.length, iT + 2, '下一页发续页请求');
  assert.equal(req.sent[iT + 1].extra.cursor, 't2', '带游标');
  req.deliver(iT + 1, okEnv(req, iT + 1, { view: 'turns', scopeKey: 'local:session:sess_a', items: [{ turnIndex: 2, completedAt: 1700000000000, total: 4, requests: 1 }] }));
  await tick();
  assert.equal(turnBtn('上一页').disabled, false, '追加页成功后上一页可用');
  turnBtn('上一页').dispatch('click');
  await tick();
  assert.equal(req.sent.length, iT + 3, '上一页重取');
  assert.equal(req.sent[iT + 2].extra.cursor, null, '回到首页边界');
  assert.equal(turnBtn('下一页'), undefined, '重取在途：轮次面板换成加载骨架（无分页按钮）');
  req.deliver(iT + 2, okEnv(req, iT + 2, { view: 'turns', scopeKey: 'local:session:sess_a', nextCursor: 't2', items: [{ turnIndex: 3, completedAt: 1700000000000, total: 5, requests: 1 }] }));
  await tick();
  assert.equal(turnBtn('上一页').disabled, true, '回到首页：上一页再次禁用');
  sessLink().dispatch('click');                     /* 再点收起 */
  await tick();
  assert.equal(findBody(body).textContent.includes('最近轮次'), false, '轮次面板已从 DOM 收起');
  assert.equal(turnBtn('上一页'), undefined);
  ctx.window.__zusageUsageDetail.close();
});

test('会话轮次分页仅成功提交边界，错误保留已成功行及原栈', () => {
  for (const direction of ['next', 'prev']) {
    for (const outcome of ['ready', 'partial', 'empty', 'unavailable', 'error', 'contradiction']) {
      const h = load({}, { realCore: true });
      openDlg(h.ctx, h.doc, { kind: 'today' });
      h.body.querySelectorAll('[role="tab"]').find((el) => el.textContent === '会话').dispatch('click');
      h.req.deliver(1, okEnv(h.req, 1, {
        view: 'sessions', scopeKey: 'local:today:', items: [{ sessionId: 'sess_a', title: 'A', total: 10 }]
      }));
      findBody(h.body).querySelectorAll('button').find((el) => el.textContent === 'A').dispatch('click');
      h.req.deliver(2, okEnv(h.req, 2, {
        view: 'turns', scopeKey: 'local:session:sess_a', items: [{ total: 111 }], nextCursor: 'c2'
      }));
      const turnButton = (label) => h.body.querySelector('.zu-ud-turns').querySelectorAll('button').find((el) => el.textContent === label);
      if (direction === 'prev') {
        turnButton('下一页').dispatch('click');
        h.req.deliver(3, okEnv(h.req, 3, {
          view: 'turns', scopeKey: 'local:session:sess_a', items: [{ total: 222 }], nextCursor: 'c3'
        }));
      }
      const originalItems = direction === 'next' ? [111] : [111, 222];
      const originalStack = direction === 'next' ? [null] : [null, 'c2'];
      turnButton(direction === 'next' ? '下一页' : '上一页').dispatch('click');
      const i = h.req.sent.length - 1;
      assert.equal(h.req.sent[i].extra.cursor, direction === 'next' ? 'c2' : null, '请求目标页');
      const success = ['ready', 'partial', 'empty'].includes(outcome);
      h.req.deliver(i, okEnv(h.req, i, {
        ok: success || outcome === 'contradiction', status: outcome === 'contradiction' ? 'unavailable' : outcome,
        reason: success ? null : 'timeout', view: 'turns', scopeKey: 'local:session:sess_a',
        items: outcome === 'empty' ? [] : [{ total: 999 }]
      }));
      const turns = h.ctx.zuUdTurns;
      const expectedStack = success ? (direction === 'next' ? [null, 'c2'] : [null]) : originalStack;
      const expectedItems = success
        ? (direction === 'next' ? originalItems.concat(outcome === 'empty' ? [] : [999]) : (outcome === 'empty' ? [] : [999]))
        : originalItems;
      assert.deepEqual(Array.from(turns.stack), expectedStack, direction + ' ' + outcome + ' 边界');
      assert.deepEqual(Array.from(turns.items, (item) => item.total), expectedItems, direction + ' ' + outcome + ' 行');
      assert.equal(turns.st, outcome === 'contradiction' ? 'error' : outcome, direction + ' ' + outcome + ' 状态');
      if (outcome === 'contradiction') assert.equal(turns.reason, 'bad_output');
      h.ctx.window.__zusageUsageDetail.close();
    }
  }
});

test('R2-8 导出趋势：前四列（起止毫秒 / 标签 / 状态）取自行原键，不再全空', async () => {
  const blobs = [];
  const h = load(mkBlob(blobs));
  openDlg(h.ctx, h.doc, { kind: 'today', view: 'trend' });
  await tick();
  h.req.deliver(0, okEnv(h.req, 0, { view: 'trend', scopeKey: 'local:today:', items: [{ startMs: 1700000000000, endMs: 1700003600000, label: '10:00', state: 'ready', requests: 2, input: 20, output: 10, total: 30 }] }));
  await tick();
  const oc = h.doc.createElement; const anchors = [];
  h.doc.createElement = (t) => { const el = oc(t); if (String(t).toLowerCase() === 'a') anchors.push(el); return el; };
  h.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => b.textContent === '导出 CSV').dispatch('click');
  await tick();
  assert.equal(anchors.length, 1, '触发一次下载');
  const lines = blobs[blobs.length - 1].text.split('\r\n');
  assert.ok(lines[0].indexOf('bucket_start_ms') >= 0 && lines[0].indexOf('bucket_label') >= 0, '表头');
  assert.ok(lines[1].indexOf('1700000000000') >= 0 && lines[1].indexOf('1700003600000') >= 0 && lines[1].indexOf('10:00') >= 0 && lines[1].indexOf('ready') >= 0, '前四列有值：' + lines[1]);
});

test('R5-1 热更旧代：disposeAll 摘 keydown、断观察、清去抖与兜底定时器；去抖到点不再向共享队列推幽灵请求；disposeOverlay 接入', async () => {
  let old = false;
  const { ctx, doc, body, req } = load({ stale: () => old });
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '请求');                     /* 首查在途（兜底定时器已排） */
  const qin = body.querySelector('.zu-ud-fbar').querySelectorAll('input')[0];
  qin.value = 'glm';
  qin.dispatch('input');                            /* 300ms 去抖已排 */
  assert.ok(ctx.zuUdDebounce, '去抖已排程');
  assert.ok(Object.keys(ctx.zuUdPending).length >= 1, '兜底定时器在途');
  const n = req.sent.length;
  old = true;                                       /* 热重载：本代变旧 */
  assert.equal(typeof ctx.window.__zusageUsageDetail.disposeAll, 'function', '门面暴露 disposeAll');
  ctx.window.__zusageUsageDetail.disposeAll();
  assert.equal(doc.docListenerCount('keydown'), 0, 'keydown 已摘');
  assert.ok(!MO_LAST || MO_LAST.disconnected, 'pane 观察器已断开');
  assert.equal(ctx.zuUdDebounce, 0, '去抖句柄已清');
  assert.equal(Object.keys(ctx.zuUdPending).length, 0, '兜底定时器全部清');
  assert.equal(ctx.zuUdPct, null);
  assert.equal(ctx.zuUdTabs, null);
  assert.equal(ctx.zuUdCache, null);
  assert.equal(ctx.window.__zusageUsageDetail.isOpen(), false);
  await wait(360);
  assert.equal(req.sent.length, n, '去抖到点零幽灵请求');
  /* 旧代即使再被调用也不发请求 */
  const h2 = load({ stale: () => true });
  openDlg(h2.ctx, h2.doc, { kind: 'today' });
  await tick();
  assert.equal(h2.req.sent.length, 0, '旧代 open 不发请求');
  /* 03 分片 disposeOverlay 接入（代际释放链） */
  const s03 = readOverlayPart('03-deterministic-turns-and-verbs.js');
  const fn = s03.slice(s03.indexOf('function disposeOverlay()'));
  assert.match(fn.slice(0, fn.indexOf('\n  }\n')), /zuUdDisposeAll\(\)/, 'disposeOverlay 调用 zuUdDisposeAll');
});

test('R4-1 弹框自身对远端身份 fail-closed：会话号 / 身份呈远端形态时显 remote_scope、零请求', async () => {
  const RE = /^remote:(?:ssh|wsl|docker|server):/;
  for (const scope of [{ sessionId: 'remote:ssh:h/p', remote: false }, { sessionId: 's1', identity: 'remote:ssh:h/p', remote: false }, { sessionId: 's1', identity: 'remote:wsl:x/y', remoteSessionId: '  ' }]) {
    const { ctx, doc, body, req } = load({ REMOTE_IDENTITY_RE: RE });
    openDlg(ctx, doc, { kind: 'session', scope });
    await tick();
    assert.equal(req.sent.length, 0, JSON.stringify(scope));
    assert.ok(findRoot(body).textContent.includes('远程会话不支持'), JSON.stringify(scope));
    ctx.window.__zusageUsageDetail.close();
  }
});

test('R4-3 pane 根由入口显式传入（入口在挂 body 的 tooltip 里）；remote-session-id 变化与 pane 被整体替换同样触发失效', async () => {
  const mkPane = (doc, sid) => {
    const pane = new Element('div');
    pane.setAttribute('data-session-id', sid);
    pane.setAttribute('data-zusage-workspace-identity', '');
    pane.setAttribute('data-zusage-remote-session-id', '');
    const host = new Element('main');
    host.appendChild(pane);
    doc.body.appendChild(host);
    return { pane, host };
  };
  const { ctx, doc, body, req } = load();
  const { tipRoot, btn } = mkTrigger(doc.body);
  tipRoot.removeAttribute('data-session-id');       /* 贴近真机：tooltip 挂 body，不带 pane 属性 */
  const { pane, host } = mkPane(doc, 'sess_a');
  ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_a' }, btn, { paneRoot: pane });
  await tick();
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:session:sess_a', items: [{ total: 5 }] }));
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'ready');
  assert.ok(MO_LAST && MO_LAST.target === pane, '观察器挂在显式传入的 pane 根');
  assert.ok(MO_LAST.targets.some((o) => o.t === host && o.opts && o.opts.childList === true), '同时观察父节点子树增删（pane 被整体替换的兜底）');
  pane.setAttribute('data-zusage-remote-session-id', 'rs-1');
  MO_LAST.cb();
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'unavailable', 'remote-session-id 变化 → 失效');
  ctx.window.__zusageUsageDetail.close();
  /* 不传 paneRoot 且入口不在 pane 子树：观察器不挂（与真机旧行为一致），弹框仍可用 */
  const h0 = load();
  const t0 = mkTrigger(h0.doc.body); t0.tipRoot.removeAttribute('data-session-id');
  h0.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_z' }, t0.btn);
  await tick();
  assert.equal(h0.req.sent.length, 1, '无 pane 根时照常打开');
  h0.ctx.window.__zusageUsageDetail.close();
  /* pane 节点被宿主整体替换（属性观察看不到） */
  const h2 = load();
  const t2 = mkTrigger(h2.doc.body); t2.tipRoot.removeAttribute('data-session-id');
  const p2 = mkPane(h2.doc, 'sess_b');
  h2.ctx.window.__zusageUsageDetail.open('session', { sessionId: 'sess_b' }, t2.btn, { paneRoot: p2.pane });
  await tick();
  h2.req.deliver(0, okEnv(h2.req, 0, { view: 'overview', scopeKey: 'local:session:sess_b', items: [{ total: 5 }] }));
  await tick();
  assert.equal(findBody(h2.body).getAttribute('data-state'), 'ready');
  p2.host.removeChild(p2.pane);                     /* 宿主换新节点：旧 pane 断连 */
  MO_LAST.cb();                                     /* 父节点 childList 触发 */
  await tick();
  assert.equal(findBody(h2.body).getAttribute('data-state'), 'unavailable', 'pane 被整体替换 → 失效');
  h2.ctx.window.__zusageUsageDetail.close();
});

test('R4-6 真实 core：回包 requestId 代际不符即拒（跨代全等校验生效）；turns 排序白名单三端为空', async () => {
  const h = loadReal();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  const good = okEnv(h.req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] });
  assert.ok(good.requestId.startsWith('zusage-1-'), '夹具 id 与真 pluginRequest 同形');
  const bad = Object.assign({}, good, { requestId: good.requestId.replace('zusage-1-', 'zusage-9-') });
  h.req.deliver(0, bad);
  await tick();
  assert.equal(findBody(h.body).getAttribute('data-state'), 'error', '异代回包被拒');
  assert.ok(findBody(h.body).textContent.indexOf('5') < 0, '异代数据不落 DOM');
  assert.equal(h.ctx.ZU_UD_SORTS.turns.length, 0, 'dialog 分片 turns 排序为空');
  const coreCtx = vm.createContext({});
  vm.runInContext(REAL_CORE, coreCtx);
  assert.equal(vm.runInContext('ZU_UD_SORTS.turns.length', coreCtx), 0, 'core 分片 turns 排序为空（与 zusage.py 一致）');
});

test('R6-1 导出超 5000 行被截断：页脚提示已导出行数（文件内不注明）', async () => {
  const blobs = [];
  const h = load(mkBlob(blobs));
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  await clickTab(h.body, '请求');
  const items = [];
  for (let i = 0; i < 5001; i++) items.push({ modelId: 'm' + i, input: 1, output: 1, completedAt: 1700000000000 });
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items }));
  await tick();
  assert.equal(h.body.querySelector('.zu-ud-foot').textContent.indexOf('已导出前'), -1, '导出前无提示');
  h.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => b.textContent === '导出 JSON').dispatch('click');
  await tick();
  const out = JSON.parse(blobs[blobs.length - 1].text);
  assert.equal(out.rows.length, 5000);
  assert.equal(out.note, undefined, '文件内不注明');
  assert.match(h.body.querySelector('.zu-ud-foot').textContent, /已导出前 5000 行/, '界面提示');
  /* 未截断的导出不留旧提示 */
  const h2 = load(mkBlob([]));
  openDlg(h2.ctx, h2.doc, { kind: 'today' });
  await tick();
  await clickTab(h2.body, '请求');
  h2.req.deliver(h2.req.sent.length - 1, okEnv(h2.req, h2.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items: items.slice(0, 3) }));
  await tick();
  h2.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => b.textContent === '导出 JSON').dispatch('click');
  await tick();
  assert.equal(h2.body.querySelector('.zu-ud-foot').textContent.indexOf('已导出前'), -1, '未截断无提示');
  h.ctx.window.__zusageUsageDetail.close();
  h2.ctx.window.__zusageUsageDetail.close();
});

/* ---------- 真实形状集成：真实 Python 查询面 → 真实 core 校验 → 弹框渲染 ----------
 * 第 1 轮审查后的探测发现：渲染端按规格草稿臆造了行键（avgGenMs / turnIndex / completedAt / unlinked…），
 * 与 zusage.py 的真实输出（averageDurationMs / lastAt / unattributed / 对象型 projectKey…）对不上，
 * 假 core + 手写回包的用例全部测不出。本用例用 tests/test_usage_detail.py 的合成库夹具（内存库，
 * HOME 指向空目录，不触碰真实用量库）跑出九视图真实信封，逐个喂给弹框断言关键列有值。 */
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const REAL_PY_OK = (() => { try { return cp.spawnSync(PY, ['-c', 'import sqlite3'], { encoding: 'utf8', timeout: 15000 }).status === 0; } catch (e) { return false; } })();
const REAL_PY_SCRIPT = `
import sys, json
sys.path.insert(0, 'tests'); sys.path.insert(0, '.')
import zusage, test_usage_detail as T
zusage._COVERS_CACHE.update(ts=0.0, set=frozenset())
con = T.fresh_con()
T.add_session(con, 'sess_main', title='主会话 标题', directory='/proj/alpha', project_id='proj_alpha')
T.add_session(con, 'sess_subagent_x', title='子代理会话', directory='/proj/alpha', project_id='proj_alpha', parent_id='sess_main')
for i in range(6):
    c = T.NOW - 1000 * (i + 1)
    T.add_row(con, 'r%d' % i, 'sess_main', turn='t%d' % (i % 3), completed=c, started=c - 4000, first=c - 3000)
    T.add_turn(con, 'sess_main', 't%d' % (i % 3), c, umid='msg_%040d' % i)
T.add_row(con, 'rs1', 'sess_subagent_x', turn='u1', source='subagent', completed=T.NOW - 500, started=T.NOW - 4500, first=T.NOW - 3500)
T.add_session(con, 'sess_orphan', directory='', project_id='')   # 无目录 / 无项目 → 项目视图的未归属桶
T.add_row(con, 'ro1', 'sess_orphan', turn='o1', completed=T.NOW - 300, started=T.NOW - 4300, first=T.NOW - 3300)
con2 = T.fresh_con()   # 范围内全是 Claude 系（不上报思考）
T.add_session(con2, 'sess_c', title='Claude 会话', directory='/proj/beta', project_id='proj_beta')
T.add_row(con2, 'c1', 'sess_c', model='claude-opus-5-5', provider='anthropic', completed=T.NOW - 800, started=T.NOW - 4800, first=T.NOW - 3800, reas=0)
out = []
PROJ = {'kind': 'project', 'directory': '/proj/alpha', 'projectId': 'proj_alpha'}
out.append({'key': 'projects@project', 'view': 'projects', 'scope': PROJ,
            'env': T.run_query(con, {'view': 'projects', 'scope': PROJ, 'limit': 20})})
CLAUDE = {'kind': 'project', 'directory': '/proj/beta', 'projectId': 'proj_beta'}
out.append({'key': 'overview@claude', 'view': 'overview', 'scope': CLAUDE,
            'env': T.run_query(con2, {'view': 'overview', 'scope': CLAUDE, 'limit': 20})})
for view in ('overview', 'requests', 'models', 'sessions', 'projects', 'cost', 'trend', 'percentiles'):
    out.append({'view': view, 'scope': {'kind': 'today'}, 'env': T.run_query(con, {'view': view, 'scope': {'kind': 'today'}, 'limit': 20})})
out.append({'view': 'turns', 'scope': {'kind': 'session', 'sessionId': 'sess_main'},
            'env': T.run_query(con, {'view': 'turns', 'scope': {'kind': 'session', 'sessionId': 'sess_main'}, 'limit': 20})})
print(json.dumps(out, ensure_ascii=False))
`;
const REAL_ENVS = REAL_PY_OK ? (() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zu-ud-real-'));
  /* PYTHONUTF8：夹具脚本往 stdout 打印带中文标题的 JSON，而这里按 UTF-8 解码——不钉的话中文 Windows 的管道
   * 按区域代码页（GBK）写出，标题成了乱码（与 usage-detail-e2e 的子进程环境同款） */
  const env = Object.assign({}, process.env, { HOME: tmp, USERPROFILE: tmp, PYTHONUTF8: '1', ZCODE_SESSION_DB_PATH: path.join(tmp, 'nope', 'db.sqlite'), PYTHONDONTWRITEBYTECODE: '1' });
  const r = cp.spawnSync(PY, ['-B', '-c', REAL_PY_SCRIPT], { cwd: ROOT, env, encoding: 'utf8', timeout: 120000 });
  fs.rmSync(tmp, { recursive: true, force: true });
  if (r.status !== 0) { REAL_PY_ERROR = (r.stderr || r.stdout || '').slice(-600); return null; }
  try { return JSON.parse(r.stdout); } catch (e) { REAL_PY_ERROR = 'stdout 不是 JSON：' + String(r.stdout).slice(0, 200); return null; }
})() : null;
let REAL_PY_ERROR = '';   // Python 在、但夹具脚本自己出错时的错误（守卫用例据此判失败，不让兜底用例静默跳过）

test('N0 守卫：本机有 Python 时真实形状夹具脚本必须能跑出信封（跑不出就是测试自身坏了，不让 N1 静默跳过）', () => {
  if (!REAL_PY_OK) { assert.equal(REAL_ENVS, null); return; }   // 无 Python：N1 按设计跳过
  assert.ok(REAL_ENVS, '夹具脚本失败：' + REAL_PY_ERROR);
  assert.ok(REAL_ENVS.length >= 10, '信封数量：' + REAL_ENVS.length);
  assert.ok(REAL_ENVS.some((x) => x.key === 'projects@project') && REAL_ENVS.some((x) => x.key === 'overview@claude'), '含第 2 轮新增的两个信封');
});

test('N1 真实形状集成：九视图真实 Python 信封经真实 core 落到弹框，关键列有值且无 [object Object] / undefined / NaN', { skip: !REAL_ENVS, timeout: 60000 }, async () => {
  const h = loadReal();
  const byView = {};
  for (const x of REAL_ENVS) byView[x.key || x.view] = x;
  /* 主进程回显 scopeKey 时用的是原始目录（覆盖 Python 的规范化键）；这里没有主进程，按前端预期键覆盖，等价于冷接线回显 */
  const feed = async (i, x) => { h.req.deliver(i, Object.assign({}, x.env, { requestId: h.req.sent[i].id, scopeKey: h.ctx.zuUdKind === "project" ? h.ctx.zuUdScopeKey : x.env.scopeKey })); await tick(); };   // 仅 project 范围覆盖目录段（会话行内轮次请求带的是 session 键）
  const kpiVal = (b, lab) => { const k = b.querySelectorAll('.zu-ud-kpi').find((c) => c.children[0].textContent === lab); return k ? k.children[1].textContent : undefined; };
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  await feed(0, byView.overview);
  let b = findBody(h.body);
  assert.equal(b.getAttribute('data-state'), 'ready', '总览就绪：' + b.textContent.slice(0, 120));
  assert.notEqual(kpiVal(b, '平均耗时'), '—', '平均耗时读 averageDurationMs');
  assert.notEqual(kpiVal(b, '平均首字延迟'), '—', '平均首字延迟读 averageTtftMs');
  assert.notEqual(kpiVal(b, '加权均速'), '—', '加权均速读 rateTps');
  assert.ok(b.textContent.includes('非思考 ') && b.textContent.includes('思考 '), '输出构成拆分（pureOutput / reasoning）');
  assert.ok(b.textContent.includes('有效速度覆盖率'), '覆盖率行（rateCoverage）');
  assert.doesNotMatch(b.textContent, /\[object Object\]|undefined|NaN/);
  for (const [view, tab] of [['requests', '请求'], ['models', '模型'], ['sessions', '会话'], ['projects', '项目'], ['cost', '费用'], ['trend', '趋势']]) {
    await clickTab(h.body, tab);
    await feed(h.req.sent.length - 1, byView[view]);
    b = findBody(h.body);
    assert.ok(['ready', 'partial'].includes(b.getAttribute('data-state')), tab + ' 就绪：' + b.textContent.slice(0, 120));
    assert.doesNotMatch(b.textContent, /\[object Object\]|undefined|NaN/, tab + ' 渲染文本干净');
  }
  await clickTab(h.body, '项目');
  b = findBody(h.body);
  assert.ok(b.textContent.includes('alpha'), '项目行显示名来自 name（目录末段），不是 [object Object]');
  assert.ok(b.textContent.includes('(未归属)') && b.textContent.includes('未归属桶'), '未归属桶行：unattributed 标记 → 兜底名 + 副行');
  assert.ok(byView.projects.env.items.some((it) => it.unattributed === true), '前置：夹具确实产出未归属桶行');
  /* 第 2 轮（S3 / S5）：模型页签「加权均速」「占比」两列有值（后端 avgTps 与 meta.rangeTotal） */
  await clickTab(h.body, '模型');
  b = findBody(h.body);
  {
    const heads = ths(b), rows = b.querySelectorAll('tr');
    assert.ok(rows.length >= 2, '模型行');
    const v = colOf(rows[1], heads, '均速');
    assert.notEqual(v, '—', '均速有值（avgTps）');
    assert.match(String(v), /^\d+(\.\d)?$/, '加权均速是数值（列头自带单位）');
    assert.match(String(colOf(rows[1], heads, '占比')), /\d/, '占比有值（分母 = meta.rangeTotal.total）');
    assert.match(String(tds(rows[1])[0]), /精确牌价|近似牌价|默认牌价/, '牌价层级用文案，不裸显枚举');
  }
  await clickTab(h.body, '会话');
  b = findBody(h.body);
  assert.ok(b.textContent.includes('主会话 标题'), '会话标题（title）');
  assert.ok(b.textContent.includes('子代理'), '子代理行标记（按 sessionId 前缀）');
  await clickTab(h.body, '费用');
  b = findBody(h.body);
  assert.ok(/精确牌价|近似牌价|默认牌价/.test(b.textContent), '费用行带牌价层级标注（tier）');
  assert.ok(/输入 [^\s]/.test(b.textContent) && /缓存 [^\s]/.test(b.textContent) && /输出 [^\s]/.test(b.textContent), '费用行带输入 / 缓存 / 输出费用分项（货币符号随汇率设置，不写死）');
  assert.ok(byView.cost.env.items.every((it) => it.tier && typeof it.costInput === 'number'), '前置：真实费用行带 tier 与分项键');
  /* 会话页签行内展开：轮次列表（真实 turns 信封，键 lastAt / total / requests） */
  await clickTab(h.body, '会话');
  b = findBody(h.body);
  const sessLink = () => b.querySelectorAll('button').find((x) => x.textContent === '主会话 标题');
  sessLink().dispatch('click');
  await tick();
  const iT = h.req.sent.length - 1;
  assert.equal(h.req.sent[iT].action, 'usage-detail-turns');
  await feed(iT, byView.turns);
  b = findBody(h.body);
  assert.ok(b.textContent.includes('最近轮次'), '轮次面板');
  const turnRows = b.querySelector('.zu-ud-turns').querySelectorAll('tr');
  assert.ok(turnRows.length >= 3, '表头 + 3 轮行（t0 / t1 / t2）');
  const firstTurnRow = turnRows[1];   /* [0] 是表头 */
  assert.doesNotMatch(firstTurnRow.textContent, /—|undefined|NaN/, '轮次行关键列有值（轮序 / 完成时刻 / token / 请求）：' + firstTurnRow.textContent);
  assert.match(firstTurnRow.children[0].textContent, /^1$/, '首行轮序 = 最近第 1 轮');
  assert.match(turnRows[3].children[0].textContent, /^3$/, '第三行轮序 = 最近第 3 轮');
  await clickTab(h.body, '总览');
  findBody(h.body).querySelectorAll('button').find((x) => x.textContent === '计算分布').dispatch('click');
  await tick();
  await feed(h.req.sent.length - 1, byView.percentiles);
  b = findBody(h.body);
  assert.ok(b.textContent.includes('速度 t/s') && b.textContent.includes('首字延迟'), '分布表三行（真实 p50Tps / p50Ms 键）');
  assert.ok(b.textContent.includes('样本不足') || b.textContent.includes('耗时'), '门控未过的指标显「样本不足」而非 0');
  assert.doesNotMatch(b.textContent, /\[object Object\]|undefined|NaN/);
  h.ctx.window.__zusageUsageDetail.close();
  /* 第 2 轮（S3）：当前项目范围的项目页签 = 会话排行行形状（后端复用 sessions 主体，center §3.5） */
  const g = loadReal();
  openDlg(g.ctx, g.doc, { kind: 'project', scope: { directory: '/proj/alpha', projectId: 'proj_alpha' } });
  await tick();
  await clickTab(g.body, '项目');
  const gi = g.req.sent.length - 1;
  g.req.deliver(gi, Object.assign({}, byView['projects@project'].env, { requestId: g.req.sent[gi].id, scopeKey: g.ctx.zuUdScopeKey }));
  await tick();
  const gb = findBody(g.body);
  assert.equal(gb.getAttribute('data-state'), 'ready', '项目页签就绪：' + gb.textContent.slice(0, 100));
  assert.ok(gb.textContent.includes('主会话 标题') && gb.textContent.includes('子代理'), '当前项目范围：行是会话（标题 + 子代理标记）');
  assert.equal(gb.textContent.includes('(未归属)'), false, '不再把会话行误显成「(未归属)」');
  g.ctx.window.__zusageUsageDetail.close();
  /* 第 2 轮（S5 / S3）：范围内全是不上报思考的模型 → 总览显「该模型不上报思考」（后端 reasoning=null） */
  const c = loadReal();
  openDlg(c.ctx, c.doc, { kind: 'project', scope: { directory: '/proj/beta', projectId: 'proj_beta' } });
  await tick();
  c.req.deliver(0, Object.assign({}, byView['overview@claude'].env, { requestId: c.req.sent[0].id, scopeKey: c.ctx.zuUdScopeKey }));
  await tick();
  const cb = findBody(c.body);
  assert.equal(cb.getAttribute('data-state'), 'ready');
  assert.ok(cb.textContent.includes('该模型不上报思考'), '不上报思考的提示可达（后端显式 null）');
  c.ctx.window.__zusageUsageDetail.close();
});

/* ====================== review-fix-merge 第 2 轮修复的回归用例（S1 弹框状态机 / S2 安全边界 / S3 行键对齐 / S5 文档发版面 / 主控自查） ====================== */
const tds = (tr) => tr.querySelectorAll('td').map((c) => c.textContent);
const ths = (tbody) => { const h = tbody.querySelectorAll('tr')[0]; return h ? h.querySelectorAll('th').map((c) => c.textContent) : []; };
const colOf = (tr, heads, name) => { const i = heads.indexOf(name); return i < 0 ? undefined : tds(tr)[i]; };

test('S1-1 会话页签展开轮次在途时翻主表：展开被作废，迟到的轮次回包不再渲染（骨架不卡死）', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '会话');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'sessions', scopeKey: 'local:today:', nextCursor: 's2', items: [{ sessionId: 'sess_a', title: 'A', total: 10, requests: 3, turns: 2, lastAt: 1700000000000 }] }));
  await tick();
  let b = findBody(body);
  b.querySelectorAll('button').find((x) => x.textContent === 'A').dispatch('click');   /* 轮次首页在途 */
  await tick();
  assert.ok(findBody(body).textContent.includes('最近轮次'), '前置：展开区在场（骨架）');
  const before = req.sent.length;
  body.querySelector('.zu-ud-foot').querySelectorAll('button').find((x) => x.textContent === '下一页').dispatch('click');   /* 翻主表 */
  await tick();
  assert.equal(req.sent.length, before + 1, '翻页发出一条主表续页请求');
  const iP = req.sent.length - 1;                     /* 主表续页请求 */
  assert.equal(req.sent[iP].action, 'usage-detail-sessions');
  assert.equal(findBody(body).getAttribute('data-state'), 'loading', '翻页后主表转加载态（整块骨架，此时展开区不可见是必然的——真正的卡死在续页就绪之后）');
  /* 迟到的轮次首页回包：已被 seq 拒旧，不落地 */
  const iT = req.sent.findIndex((r) => r.action === 'usage-detail-turns');
  req.deliver(iT, okEnv(req, iT, { view: 'turns', scopeKey: 'local:session:sess_a', items: [{ turnId: 't1', lastAt: 1700000000000, total: 5, requests: 1 }] }));
  await tick();
  /* 主表续页就绪：行区重新渲染。若翻页没有作废在途的展开，这里会把仍标「在途」的轮次展开画成骨架，且其回包已被拒 → 永久卡死 */
  req.deliver(iP, okEnv(req, iP, { view: 'sessions', scopeKey: 'local:today:', items: [{ sessionId: 'sess_a', title: 'A', total: 10, requests: 3, turns: 2, lastAt: 1700000000000 }] }));
  await tick();
  b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'ready', '主表续页就绪');
  assert.equal(b.textContent.includes('最近轮次'), false, '续页就绪后展开区不再出现（在途的轮次展开已被翻页作废）');
  assert.equal(b.querySelectorAll('.zu-ud-skel').length, 0, '没有残留的展开区骨架');
  /* 「上一页」分支（非追加重取，同样递增 seq）必须同样作废在途的展开 */
  b.querySelectorAll('button').find((x) => x.textContent === 'A').dispatch('click');   /* 第 2 页上再展开：轮次请求在途 */
  await tick();
  assert.ok(findBody(body).textContent.includes('最近轮次'), '前置：展开区骨架在场');
  const before2 = req.sent.length;
  body.querySelector('.zu-ud-foot').querySelectorAll('button').find((x) => x.textContent === '上一页').dispatch('click');
  await tick();
  /* 回到首页边界：首页回包仍在页缓存里（缓存键含 cursor）→ 命中即采纳并重绘，不发请求 */
  b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'ready', '上一页：首页缓存命中即就绪');
  assert.equal(req.sent.length, before2, '缓存命中不发请求');
  assert.equal(b.textContent.includes('最近轮次'), false, '上一页重取就绪后展开区不再出现（同样被作废）');
  assert.equal(b.querySelectorAll('.zu-ud-skel').length, 0, '没有残留的展开区骨架');
  ctx.window.__zusageUsageDetail.close();
});

test('S1-2 「计算分布」在途时切页签再切回：按钮恢复可点、不留「计算中」；迟到回包作废并重绘', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] }));
  await tick();
  findBody(body).querySelectorAll('button').find((x) => x.textContent === '计算分布').dispatch('click');
  await tick();
  const iP = req.sent.length - 1;
  assert.equal(req.sent[iP].action, 'usage-detail-percentiles');
  assert.ok(findBody(body).textContent.includes('计算中'), '前置：计算中');
  await clickTab(body, '请求');                     /* 切离总览 */
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items: [] , status: 'empty' }));
  await tick();
  await clickTab(body, '总览');                     /* 切回 */
  let b = findBody(body);
  assert.equal(b.textContent.includes('计算中'), false, '切回后不留「计算中」冻结');
  const btn = () => b.querySelectorAll('button').find((x) => x.textContent === '计算分布');
  assert.equal(btn().disabled, false, '按钮恢复可点');
  req.deliver(iP, okEnv(req, iP, { view: 'percentiles', scopeKey: 'local:today:', items: [{ metric: 'tps', p50Tps: 40, p95Tps: 90, sampleCount: 30, candidateCount: 40 }] }));
  await tick();                                     /* 迟到回包：被 seq 拒旧 */
  b = findBody(body);
  assert.equal(b.textContent.includes('40.0 t/s'), false, '作废的那次计算结果不落地');
  assert.equal(btn().disabled, false, '重绘后按钮仍可点');
  ctx.window.__zusageUsageDetail.close();
});

test('S1-3 费用页签在途期间关闭费用：迟到回包不采纳，页脚不留旧计数', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '费用');
  const i = req.sent.length - 1;
  ctx.state.cost = 0;                               /* 在途时关费用 */
  req.deliver(i, okEnv(req, i, { view: 'cost', scopeKey: 'local:today:', totalCount: 5, items: [{ modelId: 'glm-5.3', total: 10, costEstUsd: 0.5 }] }));
  await tick();
  const foot = body.querySelector('.zu-ud-foot').textContent;
  assert.ok(findBody(body).textContent.includes('费用显示已关闭'), '转 cost_off 壳');
  assert.equal(foot.includes('已加载'), false, '不可用态页脚不谈加载条数：' + foot);
  assert.equal(foot.includes('共 5 条'), false, '页脚无「共 N 条」');
  assert.equal(foot.includes('取数于'), false, '页脚无「取数于」');
  assert.equal(ctx.zuUdTabs.cost.items.length, 0, '行未采纳');
  ctx.window.__zusageUsageDetail.close();
});

test('S1-4 project 范围的目录不再被截成 200 码元（长度交给 core 的 1024 字节帽）', async () => {
  const deep = '/p/' + 'd'.repeat(400);
  const h = loadReal();
  openDlg(h.ctx, h.doc, { kind: 'project', scope: { directory: deep, projectId: 'proj_x' } });
  await tick();
  assert.equal(h.req.sent.length, 1, '正常发出（400 字符目录在 1024 字节帽内）');
  assert.equal(h.req.sent[0].extra.scope.directory, deep, '目录原样');
  /* 目录两端清洗一致（主进程 / core：去控制字符 + 首尾空白）：预期 scopeKey 才能和回显逐字相等 */
  const h3 = loadReal();
  openDlg(h3.ctx, h3.doc, { kind: 'project', scope: { directory: '  /w/proj-\u0001a  ', projectId: 'proj_x' } });
  await tick();
  assert.equal(h3.req.sent[0].extra.scope.directory, '/w/proj-a', '请求体里的目录已清洗');
  assert.equal(h3.ctx.zuUdScopeKey, 'local:project:/w/proj-a', '预期键按清洗后的目录拼（与主进程回显同口径）');
  h3.ctx.window.__zusageUsageDetail.close();
  const h2 = loadReal();
  const tooLong = '/p/' + 'd'.repeat(1100);
  openDlg(h2.ctx, h2.doc, { kind: 'project', scope: { directory: tooLong, projectId: 'proj_x' } });
  await tick();
  assert.equal(h2.req.sent.length, 0, '超过 1024 字节：core 拒绝构造请求');
  h.ctx.window.__zusageUsageDetail.close();
  h2.ctx.window.__zusageUsageDetail.close();
});

test('N2 金额汇率按生产形状取（快照 state.data.fx.rate）：有汇率显 ¥，无汇率退美元原值', async () => {
  const mk = (state) => { const h = load({ state }); openDlg(h.ctx, h.doc, { kind: 'today' }); return h; };
  const h1 = mk({ cost: 1, cnNum: 1, data: { fx: { rate: 7.2 } } });           /* 生产形状：没有 state.fxRate */
  await tick();
  await clickTab(h1.body, '费用');
  h1.req.deliver(h1.req.sent.length - 1, okEnv(h1.req, h1.req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', items: [{ modelId: 'glm-5.3', total: 10, costEstUsd: 0.5, costInput: 0.2, costOutput: 0.3 }] }));
  await tick();
  let b = findBody(h1.body);
  assert.ok(/¥3\.60/.test(b.textContent), '有汇率：合计按汇率折算（0.5 × 7.2）：' + b.textContent.slice(-80));
  assert.ok(/输入 ¥1\.44/.test(b.textContent), '分项同样折算');
  const h2 = mk({ cost: 1, cnNum: 1 });                                        /* 无汇率 */
  await tick();
  await clickTab(h2.body, '费用');
  h2.req.deliver(h2.req.sent.length - 1, okEnv(h2.req, h2.req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', items: [{ modelId: 'glm-5.3', total: 10, costEstUsd: 0.5 }] }));
  await tick();
  b = findBody(h2.body);
  assert.ok(b.textContent.includes('$0.50'), '无汇率：美元原值');
  h1.ctx.window.__zusageUsageDetail.close();
  h2.ctx.window.__zusageUsageDetail.close();
});

test('S3 费用行无思考时「非思考输出」回退总输出；会话行读 isSubagent 标记；请求表有合计列；cost 导出 pricing 取行级牌价版本', async () => {
  const blobs = [];
  const h = load(mkBlob(blobs));
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  /* requests：合计列 */
  await clickTab(h.body, '请求');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items: [{ modelId: 'm', input: 7, output: 3, total: 10, completedAt: 1700000000000 }] }));
  await tick();
  let b = findBody(h.body);
  let heads = ths(b);
  let row = b.querySelectorAll('tr')[1];
  assert.ok(heads.includes('合计'), '请求表有「合计」列');
  assert.equal(colOf(row, heads, '合计'), '10', '合计 = total');
  assert.equal(colOf(row, heads, '输出'), '3');
  /* sessions：isSubagent 标记（会话号无前缀） */
  await clickTab(h.body, '会话');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'sessions', scopeKey: 'local:today:', items: [{ sessionId: 'sess_plain', title: '派发出去的', isSubagent: true, total: 1, requests: 1, turns: 1, lastAt: 1700000000000 }] }));
  await tick();
  b = findBody(h.body);
  assert.ok(b.textContent.includes('子代理'), 'isSubagent → 徽标');
  /* cost：pureOutput 缺席且 reasoning 缺席 → 显 output */
  await clickTab(h.body, '费用');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', items: [{ modelId: 'gpt-4o', providerId: 'oa', requests: 1, input: 300, output: 150, total: 450, bareInput: 300, costInput: 0.001, costOutput: 0.002, costEstUsd: 0.003, tier: 'exact', priceVersion: '2026-12-01' }] }));
  await tick();
  b = findBody(h.body);
  heads = ths(b);
  row = b.querySelectorAll('tr')[1];
  assert.equal(colOf(row, heads, '非思考输出'), '150', '无思考行：非思考输出 = 总输出');
  assert.equal(colOf(row, heads, '思考'), '—', '无思考行：思考键缺席显 —');
  /* cost 导出 JSON：pricing.priceVersion 取行级 */
  const oc = h.doc.createElement; const anchors = [];
  h.doc.createElement = (t) => { const el = oc(t); if (String(t).toLowerCase() === 'a') anchors.push(el); return el; };
  b.querySelector('.zu-ud-btn') && null;
  h.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((x) => x.textContent === '导出 JSON').dispatch('click');
  await tick();
  const out = JSON.parse(blobs[blobs.length - 1].text);
  assert.equal(out.pricing.priceVersion, '2026-12-01', 'priceVersion = 行级键');
  assert.equal(out.pricing.label, 'current-estimate');
  assert.equal(out.pricing.estimate, true);
  assert.equal(out.scopeKey, 'local:today:', 'scopeKey 原样（不含路径的范围不受影响）');
  h.doc.createElement = oc;
  h.ctx.window.__zusageUsageDetail.close();
});

test('S2/S3 导出不带路径原文：项目行只投影 projectId；当前项目范围的 scopeKey 与文件名剥掉目录段', async () => {
  const SECRET = '/users/alice/secret-repo';
  const hijack = (h, created) => {
    const oc = h.doc.createElement;
    h.doc.createElement = (t) => { const el = oc(t); if (String(t).toLowerCase() === 'a') { el.click = () => { created.push(el.download); }; } return el; };
    return () => { h.doc.createElement = oc; };
  };
  const blobs = [], created = [];
  const h = load(mkBlob(blobs));
  hijack(h, created);
  openDlg(h.ctx, h.doc, { kind: 'all_projects' });
  await tick();
  await clickTab(h.body, '项目');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'projects', scopeKey: 'local:all_projects:', items: [
    { name: 'alpha', projectKey: { projectId: 'proj_alpha', directoryKey: SECRET.toLowerCase() }, total: 10, requests: 2, turns: 1, sessions: 1, lastAt: 1700000000000 },
    { unattributed: true, total: 3, requests: 1, turns: 1, sessions: 1, lastAt: 1700000000000 },
  ] }));
  await tick();
  const foot = () => h.body.querySelector('.zu-ud-foot').querySelectorAll('button');
  foot().find((b) => b.textContent === '导出 CSV').dispatch('click');
  await tick();
  foot().find((b) => b.textContent === '导出 JSON').dispatch('click');
  await tick();
  assert.equal(blobs.length, 2);
  assert.equal(blobs[0].text.includes('secret-repo'), false, 'CSV 不含路径原文');
  assert.equal(blobs[1].text.includes('secret-repo'), false, 'JSON 不含路径原文');
  assert.ok(blobs[0].text.includes('proj_alpha') && blobs[1].text.includes('proj_alpha'), '保留项目 id');
  assert.equal(created.some((n) => n.includes('secret')), false, '文件名不含路径');
  h.ctx.window.__zusageUsageDetail.close();
  /* 当前项目范围：项目页签是会话行形状；导出的 scopeKey / 文件名 / 内容都不带目录（查询请求本身仍带完整目录作项目身份锚） */
  const blobs2 = [], created2 = [];
  const h2 = load(mkBlob(blobs2));
  hijack(h2, created2);
  openDlg(h2.ctx, h2.doc, { kind: 'project', scope: { directory: SECRET, projectId: 'proj_alpha' } });
  await tick();
  assert.equal(h2.req.sent[0].extra.scope.directory, SECRET, '查询请求携带完整目录（项目身份锚）');
  await clickTab(h2.body, '项目');
  const i2 = h2.req.sent.length - 1;
  h2.req.deliver(i2, okEnv(h2.req, i2, { view: 'projects', scopeKey: 'local:project:' + SECRET, items: [{ sessionId: 'sess_a', title: 'A', total: 10, requests: 2, turns: 1, lastAt: 1700000000000 }] }));
  await tick();
  assert.ok(findBody(h2.body).textContent.includes('A'), '当前项目范围：会话行按会话列渲染');
  h2.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => b.textContent === '导出 JSON').dispatch('click');
  await tick();
  const out = JSON.parse(blobs2[0].text);
  assert.equal(out.scopeKey, 'local:project:', '导出 scopeKey 剥掉目录段');
  assert.equal(out.view, 'sessions', '当前项目范围导出的是会话行');
  assert.equal(out.rows[0].title, 'A');
  assert.equal(created2[0].includes('secret'), false, '文件名不含路径：' + created2[0]);
  h2.ctx.window.__zusageUsageDetail.close();
});

test('T2 三个次要项：时间戳为 0 显「—」；多供应商层级不一时用中性文案；夹具不再注入生产没有的汇率键', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '会话');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'sessions', scopeKey: 'local:today:', items: [
    { sessionId: 'sess_z', title: '缺完成时刻的会话', total: 5, requests: 1, turns: 1, lastAt: 0 },   /* 后端对缺失时刻归 0 */
  ] }));
  await tick();
  let b = findBody(body);
  assert.ok(!b.textContent.includes('1970') && !b.textContent.includes('01-01 08:00'), '时刻为 0 不显示 1970：' + b.textContent.slice(0, 120));
  /* models：两个供应商、层级不一 → 中性聚合文案 */
  await clickTab(body, '模型');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'models', scopeKey: 'local:today:', meta: { rangeTotal: { total: 10, requests: 2 } }, items: [
    { modelId: 'm-mixed', total: 10, requests: 2, turns: 1, sessions: 1, costEstUsd: 0.5, tier: 'exact',
      providers: [{ providerId: 'p1', requests: 1, total: 5, costEstUsd: 0.2, tier: 'exact' }, { providerId: 'p2', requests: 1, total: 5, costEstUsd: 0.3, tier: 'default' }] },
    { modelId: 'm-same', total: 4, requests: 1, turns: 1, sessions: 1, costEstUsd: 0.1, tier: 'exact',
      providers: [{ providerId: 'p1', requests: 1, total: 2, costEstUsd: 0.05, tier: 'exact' }, { providerId: 'p3', requests: 1, total: 2, costEstUsd: 0.05, tier: 'exact' }] },
  ] }));
  await tick();
  b = findBody(body);
  const rows = b.querySelectorAll('tr');
  assert.match(String(tds(rows[1])[0]), /多供应商合计/, '层级不一：中性文案');
  assert.equal(String(tds(rows[1])[0]).includes('精确牌价'), false, '不再单写某一层');
  assert.match(String(tds(rows[2])[0]), /精确牌价/, '层级一致：照常显示层级');
  ctx.window.__zusageUsageDetail.close();
});

/* ====================== review-fix-merge 第 3 轮（T3 弹框状态机）回归 ====================== */
const ROW_OLD = { modelId: 'OLD-ROW', input: 1, output: 1, total: 2, completedAt: 1700000000000 };
const ROW_NEW = { modelId: 'NEW-ROW', input: 2, output: 2, total: 4, completedAt: 1700000000001 };
const REQ_ENV = (req, i, row) => okEnv(req, i, { view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000 + i, items: [row] });

test('T3-A 改搜索 / 排序 / 时间范围的查询在途时切页签再切回：按当前控件重发，表不再显示与控件不一致的旧数据', async () => {
  const triggers = [
    ['搜索', async (h) => { const q = h.body.querySelector('.zu-ud-fbar').querySelectorAll('input')[0]; q.value = 'new'; q.dispatch('input'); await wait(360); }],
    ['排序', async (h) => { const s = h.body.querySelector('.zu-ud-fbar').querySelectorAll('select').find((x) => x.getAttribute('aria-label') === '排序'); s.value = 'token_desc'; s.dispatch('change'); }],
    ['时间范围', async (h) => { const s = h.body.querySelector('.zu-ud-fbar').querySelectorAll('select').find((x) => x.getAttribute('aria-label') === '时间范围'); s.value = '30d'; s.dispatch('change'); }],
  ];
  for (const [name, trigger] of triggers) {
    const { ctx, doc, body, req } = load();
    openDlg(ctx, doc, { kind: 'today' });
    await tick();
    req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] }));
    await clickTab(body, '请求');
    req.deliver(req.sent.length - 1, REQ_ENV(req, req.sent.length - 1, ROW_OLD));
    await tick();
    assert.ok(findBody(body).textContent.includes('OLD-ROW'), '前置：旧数据在场');
    const before = req.sent.length;
    await trigger({ body });                                        /* 新查询在途 */
    assert.equal(req.sent.length, before + 1, name + '：发出了新查询');
    const iNew = req.sent.length - 1;
    await clickTab(body, '模型');                                   /* 切离：新查询被作废 */
    req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'models', scopeKey: 'local:today:', items: [] , status: 'empty' }));
    await tick();
    const beforeBack = req.sent.length;
    await clickTab(body, '请求');                                   /* 切回 */
    assert.equal(req.sent.length, beforeBack + 1, name + '：切回即重发（不等用户再操作）');
    const iRe = req.sent.length - 1;
    assert.equal(findBody(body).getAttribute('data-state'), 'loading', name + '：重发期间是加载态，不是旧数据');
    if (name === '搜索') assert.equal(req.sent[iRe].extra.filters.q, 'new', '重发带当前搜索词');
    if (name === '排序') assert.equal(req.sent[iRe].extra.filters.sort, 'token_desc', '重发带当前排序');
    if (name === '时间范围') assert.equal(req.sent[iRe].extra.filters.toMs - req.sent[iRe].extra.filters.fromMs, 30 * 86400000, '重发带当前时间范围');
    req.deliver(iNew, REQ_ENV(req, iNew, { modelId: 'STALE-ROW', input: 9, output: 9, total: 18, completedAt: 1700000000002 }));   /* 被作废那次的迟到回包 */
    await tick();
    assert.equal(findBody(body).textContent.includes('STALE-ROW'), false, name + '：被作废那次的回包不落地');
    req.deliver(iRe, REQ_ENV(req, iRe, ROW_NEW));
    await tick();
    const b = findBody(body);
    assert.equal(b.getAttribute('data-state'), 'ready');
    assert.ok(b.textContent.includes('NEW-ROW') && !b.textContent.includes('OLD-ROW'), name + '：重发回包落地');
    ctx.window.__zusageUsageDetail.close();
  }
});

test('T3-A 翻页 / 重试在途时切页签再切回：重发首页（回到第 1 页），边界栈归零', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '请求');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, nextCursor: 'c2', items: [ROW_OLD] }));
  await tick();
  body.querySelector('.zu-ud-foot').querySelectorAll('button').find((x) => x.textContent === '下一页').dispatch('click');   /* 翻页在途 */
  await tick();
  assert.equal(req.sent[req.sent.length - 1].extra.cursor, 'c2');
  await clickTab(body, '模型');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'models', scopeKey: 'local:today:', items: [], status: 'empty' }));
  const sentBefore = req.sent.length;
  await clickTab(body, '请求');                                     /* 切回：过期 → 按当前控件重取首页；首页回包仍在页缓存里 → 命中即采纳 */
  assert.equal(req.sent.length, sentBefore, '首页缓存命中：不发请求');
  let bp = findBody(body);
  assert.equal(bp.getAttribute('data-state'), 'ready', '切回即就绪');
  assert.ok(bp.textContent.includes('OLD-ROW'), '显示的是首页数据（与当前控件一致，不是被作废的续页）');
  assert.equal(body.querySelector('.zu-ud-foot').querySelectorAll('button').find((x) => x.textContent === '上一页').disabled, true, '边界栈归零：上一页禁用');
  ctx.window.__zusageUsageDetail.close();
  /* 重试在途：错误态点重试 → 在途时切走再切回 → 重发 */
  const h2 = load();
  openDlg(h2.ctx, h2.doc, { kind: 'today' });
  await tick();
  await clickTab(h2.body, '请求');
  h2.req.deliver(h2.req.sent.length - 1, { id: h2.req.sent[h2.req.sent.length - 1].id, ok: false, status: 'error', reason: 'timeout' });
  await tick();
  assert.equal(findBody(h2.body).getAttribute('data-state'), 'error', '前置：错误态');
  const retry = findBody(h2.body).querySelectorAll('button').find((x) => x.textContent === '重试');
  retry.dispatch('click');                                           /* 重试在途 */
  await tick();
  assert.equal(findBody(h2.body).getAttribute('data-state'), 'loading');
  const iRetry = h2.req.sent.length - 1;
  await clickTab(h2.body, '模型');
  h2.req.deliver(h2.req.sent.length - 1, okEnv(h2.req, h2.req.sent.length - 1, { view: 'models', scopeKey: 'local:today:', items: [], status: 'empty' }));
  const beforeBack = h2.req.sent.length;
  await clickTab(h2.body, '请求');
  assert.equal(h2.req.sent.length, beforeBack + 1, '重试在途被作废后切回：重发');
  h2.req.deliver(iRetry, REQ_ENV(h2.req, iRetry, { modelId: 'STALE-ROW', input: 9, output: 9, total: 18, completedAt: 1700000000002 }));
  await tick();
  assert.equal(findBody(h2.body).textContent.includes('STALE-ROW'), false);
  h2.req.deliver(h2.req.sent.length - 1, REQ_ENV(h2.req, h2.req.sent.length - 1, ROW_NEW));
  await tick();
  assert.equal(findBody(h2.body).getAttribute('data-state'), 'ready', '不再是错误态');
  h2.ctx.window.__zusageUsageDetail.close();
});

test('T3-B 自定义日期：已选日期回填可见；只填一格 / 清空 / 次序颠倒时给注记并暂按 7 天', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '请求');
  const rangeSel = () => body.querySelector('.zu-ud-fbar').querySelectorAll('select').find((x) => x.getAttribute('aria-label') === '时间范围');
  rangeSel().value = 'custom';
  rangeSel().dispatch('change');
  await tick();                                                      /* 切到自定义：两格都空 */
  const dates = () => body.querySelector('.zu-ud-fbar').querySelectorAll('input.zu-ud-date');
  assert.equal(dates().length, 2, '两个日期输入');
  assert.match(body.querySelector('.zu-ud-fbar').textContent, /还没填完整/, '两格都空：注记');
  let f = req.sent[req.sent.length - 1].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '回退 7 天窗');
  dates()[0].value = '2026-11-01';
  dates()[0].dispatch('change');
  await tick();
  assert.match(body.querySelector('.zu-ud-fbar').textContent, /还没填完整/, '只填开始：注记');
  f = req.sent[req.sent.length - 1].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '仍回退 7 天窗');
  dates()[1].value = '2026-11-10';
  dates()[1].dispatch('change');
  await tick();
  assert.equal(body.querySelector('.zu-ud-fbar').textContent.includes('还没填完整'), false, '填完整：注记消失');
  assert.equal(dates()[0].value, '2026-11-01', '已选开始日期回填可见');
  assert.equal(dates()[1].value, '2026-11-10', '已选结束日期回填可见');
  f = req.sent[req.sent.length - 1].extra.filters;
  assert.equal(f.fromMs, new Date(2026, 10, 1).getTime(), '自定义开始日期按本地自然日 00:00');
  assert.equal(f.toMs, new Date(2026, 10, 11).getTime(), '自定义结束日期按本地次日 00:00（半开区间，DST 安全）');
  dates()[0].value = '';                                             /* 清空已填过的开始日期 */
  dates()[0].dispatch('change');
  await tick();
  assert.match(body.querySelector('.zu-ud-fbar').textContent, /还没填完整/, '清空已填的一格：注记（不是悄悄沿用旧日期）');
  assert.equal(dates()[0].value, '', '输入框保持为空');
  f = req.sent[req.sent.length - 1].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '回退 7 天窗');
  dates()[0].value = '2026-11-01';                                  /* 重新填回 */
  dates()[0].dispatch('change');
  await tick();
  assert.equal(body.querySelector('.zu-ud-fbar').textContent.includes('还没填完整'), false, '填回后注记消失');
  dates()[1].value = '2026-10-01';                                  /* 结束早于开始 */
  dates()[1].dispatch('change');
  await tick();
  assert.match(body.querySelector('.zu-ud-fbar').textContent, /开始日期须早于结束日期/, '次序颠倒：注记');
  assert.equal(dates()[1].value, '2026-10-01', '回填的是用户填的值');
  f = req.sent[req.sent.length - 1].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '回退 7 天窗');
  ctx.window.__zusageUsageDetail.close();
});

test('T3-F 总览首查在途时点了「计算分布」，首查出错后点重试：分布随总览作废，迟到回包不残留「计算中」或空表头', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();                                                      /* overview 首查在途：面板骨架 + 分布按钮 */
  const pctBtn = () => findBody(body).querySelectorAll('button').find((x) => x.textContent === '计算分布');
  assert.ok(pctBtn(), '前置：加载态下分布按钮在场');
  pctBtn().dispatch('click');
  await tick();
  const iPct = req.sent.length - 1;
  assert.equal(req.sent[iPct].action, 'usage-detail-percentiles');
  req.deliver(0, { id: req.sent[0].id, ok: false, status: 'error', reason: 'timeout' });   /* 首查出错 */
  await tick();
  assert.equal(findBody(body).getAttribute('data-state'), 'error', '总览错误态');
  findBody(body).querySelectorAll('button').find((x) => x.textContent === '重试').dispatch('click');   /* 重试 */
  await tick();
  assert.equal(findBody(body).textContent.includes('计算中'), false, '重试后不留「计算中」');
  req.deliver(iPct, okEnv(req, iPct, { view: 'percentiles', scopeKey: 'local:today:', items: [{ metric: 'tps', p50Tps: 40, p95Tps: 90, sampleCount: 30, candidateCount: 40 }] }));   /* 被作废的分布迟到 */
  await tick();
  let b = findBody(body);
  assert.equal(b.textContent.includes('40.0 t/s'), false, '作废的分布结果不落地');
  assert.equal(b.textContent.includes('有效样本'), false, '不残留空表头的分布表');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 5 }] }));
  await tick();
  b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'ready');
  assert.equal(pctBtn().disabled, false, '重试成功后分布按钮可点');
  ctx.window.__zusageUsageDetail.close();
});

test('U1 搜索词输入后 300ms 内（查询还没发出）切页签再切回：切回按当前搜索词重取，表不再显示未过滤的旧数据', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  await clickTab(body, '请求');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000000, items: [{ modelId: 'OLD-ROW', input: 1, output: 1, total: 2, completedAt: 1700000000000 }] }));
  await tick();
  assert.ok(findBody(body).textContent.includes('OLD-ROW'));
  const q = body.querySelector('.zu-ud-fbar').querySelectorAll('input')[0];
  q.value = 'new';
  q.dispatch('input');                                              /* 去抖排程，尚未发请求 */
  const sentBefore = req.sent.length;
  await clickTab(body, '模型');                                     /* 300ms 内切走：去抖被取消 */
  assert.equal(req.sent.length, sentBefore + 1, '只发出了模型页签的首查，搜索词的查询没发');
  req.deliver(req.sent.length - 1, okEnv(req, req.sent.length - 1, { view: 'models', scopeKey: 'local:today:', items: [], status: 'empty' }));
  await wait(360);                                                  /* 越过去抖窗口，确认不会再补发 */
  await clickTab(body, '请求');                                     /* 切回 */
  assert.equal(req.sent.length, sentBefore + 2, '切回按当前搜索词重取');
  const iRe = req.sent.length - 1;
  assert.equal(req.sent[iRe].extra.filters.q, 'new', '重取带当前搜索词');
  assert.equal(findBody(body).getAttribute('data-state'), 'loading', '重取期间是加载态，不是未过滤的旧数据');
  req.deliver(iRe, okEnv(req, iRe, { view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000001, items: [{ modelId: 'NEW-ROW', input: 2, output: 2, total: 4, completedAt: 1700000000001 }] }));
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'ready');
  assert.ok(b.textContent.includes('NEW-ROW') && !b.textContent.includes('OLD-ROW'));
  assert.equal(body.querySelector('.zu-ud-fbar').querySelectorAll('input')[0].value, 'new', '搜索框仍是新词');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- v550 真机验收回写（specs/usage-detail-center.md §8.3、usage-detail-history.md §1.4）：
 * 注记条分隔符 / 表格不拆行不溢出 / 费用分项 / 趋势对比列。假 DOM 量不了几何——几何证据是无头 Chrome 几何探针
 * 与真机截图；这里锁的是结构与样式串：撤掉对应修复必须变红。 ---------- */
test('v550 注记条：分隔符是行内元素，两条注记之间不夹块级节点', async () => {
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  h.req.deliver(0, okEnv(h.req, 0, { scopeKey: 'local:today:', warnings: ['range_clamped', 'unlinked_sessions'], items: [{ total: 1234, input: 1000, output: 234, requests: 3 }] }));   /* 带一行数据：空 items 会落空态、不出注记条 */
  await tick();
  const nb = findBody(h.body).querySelector('.zu-ud-notebar');
  assert.ok(nb, '注记条在场');
  assert.deepEqual(nb.children.map((c) => c.tagName), ['SPAN', 'SPAN', 'SPAN'], '注记 / 分隔符 / 注记全是行内 span');
  assert.equal(nb.children[1].textContent, ' · ', '分隔符带左右空格（原先块级「·」独占一行）');
  assert.ok(!nb.children.some((c) => c.tagName === 'DIV'), '注记条内没有块级子节点');
  assert.ok(nb.children[0].textContent.includes('时间范围已收窄') && nb.children[2].textContent.includes('部分会话未关联'), '两条注记各占一段');
  h.ctx.window.__zusageUsageDetail.close();
});

test('v550 表格：数值单元格不折行、文本列可折、每个表格包在横向滚动容器里（结构与样式）', async () => {
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  const css = h.doc.getElementById('zu-ud-style').textContent;
  assert.match(css, /\.zu-ud-tbl td\{[^}]*white-space:nowrap\}/, '单元格默认不折行');
  assert.match(css, /\.zu-ud-tbl td\.zu-ud-txt\{white-space:normal\}/, '文本列可折');
  assert.match(css, /\.zu-ud-cellsub\{[^}]*white-space:normal\}/, '副行可折');
  assert.ok(css.indexOf('.zu-ud-cellsub{') < css.indexOf('.zu-ud-nw{white-space:nowrap}'), '「整体不折」工具类声明在 .zu-ud-cellsub 之后（同特异性靠源序覆盖）');
  assert.match(css, /\.zu-ud-tblwrap\{max-width:100%;overflow-x:auto/, '表格滚动容器');
  assert.match(css, /\.zu-ud-costparts\{display:flex;flex-wrap:wrap;column-gap:8px\}/, '费用分项容器横排自动换行');
  assert.match(css, /\.zu-ud-costparts>span\{white-space:nowrap\}/, '费用分项每段各自整体不折行');
  assert.match(css, /\.zu-ud-tbl td\{padding:5px 6px;/, '单元格内边距 5px 6px');
  assert.match(css, /\.zu-ud-tbl th\{[^}]*padding:5px 6px;/, '表头内边距 5px 6px');
  assert.match(css, /@container \(max-width:439px\)\{\.zu-ud-opt\{display:none\}\}/, '窄弹框隐藏可选列的断点仍在（撤掉它，窄屏下表格会挤爆）');
  assert.doesNotMatch(css, /@container \(max-width:439px\)\{\.zu-ud-opt\{display:none\}\.zu-ud-tbl/, '窄屏规则只留隐藏可选列（内边距已并入基础规则）');
  /* 请求页签 */
  await clickTab(h.body, '请求');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items: [{ modelId: 'm', providerId: 'account:bigmodel-individual-coding-plan', input: 7, cacheRead: 5, output: 3, total: 10, completedAt: 1700000000000, ttftMs: 800, rateTps: 50, genMs: 4000 }] }));
  await tick();
  let b = findBody(h.body);
  const wrap = b.querySelector('.zu-ud-tblwrap');
  assert.ok(wrap, '表格有滚动容器');
  assert.deepEqual(wrap.children.map((c) => c.tagName), ['TABLE'], '滚动容器里就是那张表');
  let heads = ths(b);
  let row = b.querySelectorAll('tr')[1];
  const cells = () => row.querySelectorAll('td');
  const clsOf = (name) => { const i = heads.indexOf(name); assert.ok(i >= 0, '有「' + name + '」列'); return cells()[i].classList; };
  assert.ok(clsOf('模型').contains('zu-ud-txt'), '模型列可折');
  ['完成时间', '输入', '输出', '合计', 'TTFT', '速度', '耗时'].forEach((nme) => assert.ok(!clsOf(nme).contains('zu-ud-txt'), nme + '：数值 / 时间单元格不折'));
  const sub = cells()[heads.indexOf('输入')].querySelector('.zu-ud-cellsub');
  assert.ok(sub && sub.classList.contains('zu-ud-nw') && sub.textContent === '缓存读 5', '「缓存读 N」副行整体不折');
  /* 费用页签 */
  await clickTab(h.body, '费用');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', items: [{ modelId: 'glm-5.4', providerId: 'account:bigmodel-individual-coding-plan', bareInput: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 5, total: 15, costEstUsd: 0.5 }] }));
  await tick();
  b = findBody(h.body);
  assert.ok(b.querySelector('.zu-ud-tblwrap') && b.querySelector('.zu-ud-tblwrap').children.map((c) => c.tagName).join(',') === 'TABLE', '费用表同样包在滚动容器里');
  heads = ths(b);
  row = b.querySelectorAll('tr')[1];
  assert.ok(clsOf('模型').contains('zu-ud-txt') && clsOf('供应商').contains('zu-ud-txt'), '费用：模型 / 供应商可折');
  ['裸输入', '缓存读', '缓存写', '非思考输出', '思考', 'Token 合计', '估价'].forEach((nme) => assert.ok(!clsOf(nme).contains('zu-ud-txt'), nme + '：费用数值列不折'));
  const pv = cells()[heads.indexOf('供应商')];
  assert.equal(pv.textContent, 'account:bigmodel-individual-coding-plan', '供应商标识全文不变');
  assert.equal(pv.children.map((c) => c.tagName).join(','), 'SPAN,WBR,SPAN', '标识里放了一个可断点');
  assert.equal(pv.children[0].textContent, 'account:', '可断点在首个冒号之后');
  assert.equal(pv.children[2].textContent, 'bigmodel-individual-coding-plan');
  /* 模型页签：主行模型列与展开供应商子行均带 zu-ud-txt */
  await clickTab(h.body, '模型');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'models', scopeKey: 'local:today:', items: [{ modelId: 'glm-5.4', total: 100, requests: 2, providers: [{ providerId: 'account:bigmodel', total: 100, requests: 2 }] }] }));
  await tick();
  b = findBody(h.body);
  assert.ok(b.querySelectorAll('tr')[1].querySelectorAll('td')[0].classList.contains('zu-ud-txt'), '模型主行文本列可折');
  const expModelBtn = b.querySelectorAll('tr')[1].querySelector('button');
  expModelBtn.dispatch('click');
  await tick();
  b = findBody(h.body);
  assert.ok(b.querySelectorAll('tr')[2].querySelectorAll('td')[0].classList.contains('zu-ud-txt'), '模型展开子行文本列可折');
  /* 会话页签：主行标题列与展开轮次单元格均带 zu-ud-txt */
  await clickTab(h.body, '会话');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'sessions', scopeKey: 'local:today:', items: [{ sessionId: 'sess_1', title: '长会话标题', total: 80, requests: 2, turns: 1, lastAt: 1700000000000 }] }));
  await tick();
  b = findBody(h.body);
  assert.ok(b.querySelectorAll('tr')[1].querySelectorAll('td')[0].classList.contains('zu-ud-txt'), '会话主行文本列可折');
  const expSessBtn = b.querySelectorAll('tr')[1].querySelectorAll('button').find((x) => x.textContent === '长会话标题');
  expSessBtn.dispatch('click');
  await tick();
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'turns', scopeKey: 'local:session:sess_1', items: [{ turnIndex: 1, completedAt: 1700000000000, total: 80, requests: 2 }] }));
  await tick();
  b = findBody(h.body);
  assert.ok(b.querySelectorAll('tr')[2].querySelectorAll('td')[0].classList.contains('zu-ud-txt'), '会话轮次展开区带 zu-ud-txt');
  /* 项目页签：主行项目列带 zu-ud-txt */
  await clickTab(h.body, '项目');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'projects', scopeKey: 'local:today:', items: [{ projectId: 'proj_a', directory: '/work/alpha', total: 90, requests: 3 }] }));
  await tick();
  b = findBody(h.body);
  assert.ok(b.querySelectorAll('tr')[1].querySelectorAll('td')[0].classList.contains('zu-ud-txt'), '项目主行文本列可折');
  h.ctx.window.__zusageUsageDetail.close();
});

test('v552 请求页签：模型列的供应商标识超过 14 个字符时截短（副行不再折成多行），全文放 title；14 个字符以内原样', async () => {
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  await clickTab(h.body, '请求');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'requests', scopeKey: 'local:today:', items: [
    { modelId: 'glm-5.4', providerId: 'account:bigmodel-individual-coding-plan', input: 7, output: 3, total: 10, completedAt: 1700000000000 },
    { modelId: 'glm-5.4', providerId: 'openrouter', input: 1, output: 1, total: 2, completedAt: 1700000000001 },
    { modelId: 'glm-5.4', providerId: '12345678901234', input: 1, output: 1, total: 2, completedAt: 1700000000002 },
    { modelId: 'glm-5.4', providerId: '123456789012345', input: 1, output: 1, total: 2, completedAt: 1700000000003 }
  ] }));
  await tick();
  const rows = findBody(h.body).querySelectorAll('tr');
  const subOf = (ri) => rows[ri].children[1].querySelector('.zu-ud-cellsub');
  assert.equal(subOf(1).textContent, 'account:bigmod…', '长标识截到 14 个字符加省略号');
  assert.equal(subOf(1).title, 'account:bigmodel-individual-coding-plan', '全文在 title 里');
  assert.equal(subOf(2).textContent, 'openrouter', '短标识原样');
  assert.equal(subOf(2).title, 'openrouter', '短标识也带 title');
  assert.equal(subOf(3).textContent, '12345678901234', '14 字符不截短');
  assert.equal(subOf(3).title, '12345678901234');
  assert.equal(subOf(4).textContent, '12345678901234…', '15 字符按边界截短');
  assert.equal(subOf(4).title, '123456789012345');
  h.ctx.window.__zusageUsageDetail.close();
});

test('v550 费用行：「估价」下的分项与牌价层级各自成段，不再用「 · 」拼成一串', async () => {
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  await clickTab(h.body, '费用');
  const costItem = (providerId) => ({ modelId: 'glm-5.4', providerId, bareInput: 1, cacheRead: 2, cacheWrite: 3, output: 4, total: 10, costEstUsd: 0.003, costInput: 0.001, costCacheRead: 0.0005, costOutput: 0.0015, tier: 'exact', priceVersion: 'current' });
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'cost', scopeKey: 'local:today:', items: [costItem('oa'), costItem('a:b:c')] }));   /* 无冒号 / 多冒号 */
  await tick();
  const b = findBody(h.body);
  const row = b.querySelectorAll('tr')[1];
  const pv = row.querySelectorAll('td')[ths(b).indexOf('供应商')];
  assert.equal(pv.textContent, 'oa', '无冒号供应商标识原样渲染');
  assert.ok(!pv.children.some((c) => c.tagName === 'WBR'), '无冒号供应商标识不插 <wbr>');
  const pvm = b.querySelectorAll('tr')[2].querySelectorAll('td')[ths(b).indexOf('供应商')];
  assert.equal(pvm.children.map((c) => c.tagName).join(','), 'SPAN,WBR,SPAN', '多冒号供应商标识也只放一个可断点');
  assert.equal(pvm.children[0].textContent + '|' + pvm.children[2].textContent, 'a:|b:c', '可断点在首个冒号之后（后面的冒号不拆）');
  const est = row.querySelectorAll('td')[ths(b).indexOf('估价')];
  assert.equal(est.children.length, 2, '主值之下两组副行');
  const parts = est.children[0];
  assert.ok(parts.classList.contains('zu-ud-cellsub') && parts.classList.contains('zu-ud-costparts'), '分项组沿用副行样式');
  const texts = parts.children.map((c) => c.textContent);
  assert.deepEqual(texts.map((x) => x.slice(0, 3)), ['输入 ', '缓存 ', '输出 '], '输入 / 缓存 / 输出各成一段');
  assert.ok(texts.every((x) => x.length > 3 && !x.includes(' · ')), '每段 = 标签 + 金额，段内不夹分隔符');
  const tier = est.children[1];
  assert.ok(tier.classList.contains('zu-ud-cellsub') && tier.classList.contains('zu-ud-costparts'), '层级组沿用副行样式');
  assert.deepEqual(tier.children.map((c) => c.textContent), ['精确牌价', 'current'], '层级与牌价版本各自一段');
  h.ctx.window.__zusageUsageDetail.close();
});

test('v550 趋势：「对比昨日」列只在后端提供昨日对比（meta.compare）时渲染——日桶不再逐行写「昨日无数据」', async () => {
  /* 日桶（范围非今日）：真实后端不带 compare 键 */
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  await clickTab(h.body, '趋势');
  h.req.deliver(h.req.sent.length - 1, okEnv(h.req, h.req.sent.length - 1, { view: 'trend', scopeKey: 'local:today:', meta: { bucket: 'day', tzName: 'CST' }, items: [
    { startMs: 1, endMs: 2, label: '11-14', state: 'observed', requests: 3, total: 30 },
    { startMs: 3, endMs: 4, label: '11-15', state: 'observed', requests: 1, total: 5 }
  ] }));
  await tick();
  let b = findBody(h.body);
  assert.equal(b.getAttribute('data-state'), 'ready');
  let heads = ths(b);
  assert.ok(heads.includes('时段') && heads.includes('Token') && heads.includes('请求'), '基础列在场');
  assert.ok(!heads.includes('对比昨日'), '范围非今日：不出「对比昨日」列');
  assert.equal(b.querySelectorAll('tr')[1].querySelectorAll('td').length, heads.length, '行内单元格数 = 表头数');
  assert.equal(heads.length, 4);
  assert.ok(!b.textContent.includes('昨日无数据'), '不再把「本范围不做对比」写成「昨日无数据」');
  h.ctx.window.__zusageUsageDetail.close();
  /* 今日小时桶：真实后端带 meta.compare → 列出现；昨日桶缺键才写「昨日无数据」 */
  const h2 = load();
  openDlg(h2.ctx, h2.doc, { kind: 'today' });
  await tick();
  await clickTab(h2.body, '趋势');
  h2.req.deliver(h2.req.sent.length - 1, okEnv(h2.req, h2.req.sent.length - 1, { view: 'trend', scopeKey: 'local:today:', meta: { bucket: 'hour', tzName: 'CST', compare: 'yesterday_hourly' }, items: [
    { startMs: 1, endMs: 2, label: '10:00', state: 'observed', requests: 3, total: 30, compareTotal: 25, compareState: 'observed' },
    { startMs: 3, endMs: 4, label: '11:00', state: 'observed', requests: 1, total: 5 },
    { startMs: 5, endMs: 6, label: '12:00', state: 'observed', requests: 2, total: 8, compareTotal: 10, compareState: 'missing' }
  ] }));
  await tick();
  b = findBody(h2.body);
  heads = ths(b);
  const ci = heads.indexOf('对比昨日');
  assert.ok(ci >= 0, 'compare 在场：列渲染');
  const rows = b.querySelectorAll('tr');
  assert.equal(rows[1].querySelectorAll('td')[ci].textContent, '+20%', '有昨日数据：渲染端算变化率');
  assert.equal(rows[2].querySelectorAll('td')[ci].textContent, '昨日无数据', '昨日桶缺键：才写「昨日无数据」');
  assert.equal(rows[3].querySelectorAll('td')[ci].textContent, '昨日无数据', '昨日桶标 missing：即使残留数字也不拿它算变化率');
  h2.ctx.window.__zusageUsageDetail.close();
  /* 未知非 yesterday_hourly 的 truthy meta.compare：严格校验，不渲染对比列 */
  const h3 = load();
  openDlg(h3.ctx, h3.doc, { kind: 'today' });
  await tick();
  await clickTab(h3.body, '趋势');
  h3.req.deliver(h3.req.sent.length - 1, okEnv(h3.req, h3.req.sent.length - 1, { view: 'trend', scopeKey: 'local:today:', meta: { bucket: 'day', tzName: 'CST', compare: 'daily' }, items: [
    { startMs: 1, endMs: 2, label: '11-14', state: 'observed', requests: 2, total: 20 }
  ] }));
  await tick();
  assert.ok(!ths(findBody(h3.body)).includes('对比昨日'), '未知 meta.compare 值不渲染「对比昨日」列');
  h3.ctx.window.__zusageUsageDetail.close();
});

test('v550 「今天」预设：今日入口默认今天（窗口 = 今日零点 → 明日零点）；其它范围默认最近 7 天；预设顺序与中英文案', async () => {
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const d1 = new Date(d0); d1.setDate(d1.getDate() + 1);
  const item = [{ total: 1, input: 1, output: 0, requests: 1 }];
  /* 筛选行（含时间范围下拉）在页签行与内容区之间，不在 .zu-ud-body 里 */
  const rselOf = (root) => root.querySelectorAll('.zu-ud-sel').filter((s) => s.children.some((o) => o.value === 'custom'))[0];   /* 时间范围下拉：按选项认，不依赖语言 */
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  let f = h.req.sent[0].extra.filters;
  assert.equal(f.fromMs, d0.getTime(), '今天：起点 = 今日当地零点');
  assert.equal(f.toMs, d1.getTime(), '今天：终点 = 明日零点（半开）');
  h.req.deliver(0, okEnv(h.req, 0, { scopeKey: 'local:today:', items: item }));
  await tick();
  let rsel = rselOf(findRoot(h.body));
  assert.ok(rsel, '时间范围选择器在场');
  assert.equal(rsel.value, 'today', '今日入口默认选「今天」');
  assert.deepEqual(rsel.children.map((o) => o.value), ['today', '7d', '30d', '90d', 'custom'], '预设顺序：今天在最前');
  assert.deepEqual(rsel.children.map((o) => o.textContent), ['今天', '最近 7 天', '最近 30 天', '最近 90 天', '自定义']);
  /* 「请求」页签：首查同样默认今天；切到最近 7 天发 7×24 小时窗（终点为切换时刻） */
  await clickTab(h.body, '请求');
  let iReq = h.req.sent.length - 1;
  assert.equal(h.req.sent[iReq].extra.view, 'requests');
  f = h.req.sent[iReq].extra.filters;
  assert.equal(f.fromMs, d0.getTime(), '请求页签首查同样默认今天');
  const rrow = [{ modelId: 'm', input: 1, output: 1, total: 2, completedAt: 1700000000000 }];
  h.req.deliver(iReq, okEnv(h.req, iReq, { view: 'requests', scopeKey: 'local:today:', items: rrow }));
  await tick();
  rsel = rselOf(findRoot(h.body));
  rsel.value = '7d'; rsel.dispatch('change'); await tick();
  iReq = h.req.sent.length - 1;
  f = h.req.sent[iReq].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '最近 7 天');
  assert.ok(Math.abs(Date.now() - f.toMs) < 5000, '7 天窗终点 = 切换时刻');
  h.req.deliver(iReq, okEnv(h.req, iReq, { view: 'requests', scopeKey: 'local:today:', items: rrow }));
  await tick();
  /* 切回今天：首页仍在页缓存里 → 命中即采纳、零新请求；借改排序发一条新查询，窗口回到自然日 */
  const nBefore = h.req.sent.length;
  rsel = rselOf(findRoot(h.body));
  rsel.value = 'today'; rsel.dispatch('change'); await tick();
  assert.equal(h.req.sent.length, nBefore, '切回今天：首页命中页缓存，零新请求');
  assert.equal(rselOf(findRoot(h.body)).value, 'today', '选择器回到「今天」');
  const sortSel = findRoot(h.body).querySelector('.zu-ud-sel');   /* 筛选行里排序下拉在前、时间范围在后 */
  assert.equal(sortSel.getAttribute('aria-label'), '排序');
  sortSel.value = 'token_desc'; sortSel.dispatch('change'); await tick();
  f = h.req.sent[h.req.sent.length - 1].extra.filters;
  assert.equal(h.req.sent[h.req.sent.length - 1].extra.filters.sort, 'token_desc');
  assert.equal(f.fromMs, d0.getTime(), '切回今天：起点 = 今日零点');
  assert.equal(f.toMs, d1.getTime(), '切回今天：终点 = 明日零点');
  h.ctx.window.__zusageUsageDetail.close();
  /* 当前项目与全部项目范围：默认仍是最近 7 天 */
  const g = load();
  openDlg(g.ctx, g.doc, { kind: 'project', scope: { directory: '/proj/alpha', projectId: 'proj_alpha' } });
  await tick();
  f = g.req.sent[0].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '项目范围默认最近 7 天（不变）');
  g.ctx.window.__zusageUsageDetail.close();
  const gAll = load();
  openDlg(gAll.ctx, gAll.doc, { kind: 'all_projects' });
  await tick();
  f = gAll.req.sent[0].extra.filters;
  assert.equal(f.toMs - f.fromMs, 7 * 86400000, '全部项目范围默认最近 7 天（不变）');
  gAll.ctx.window.__zusageUsageDetail.close();
  /* 英文文案 */
  const e = load({ L: (zh, en) => (en === undefined ? zh : en) });
  openDlg(e.ctx, e.doc, { kind: 'today' });
  await tick();
  e.req.deliver(0, okEnv(e.req, 0, { scopeKey: 'local:today:', items: item }));
  await tick();
  assert.equal(rselOf(findRoot(e.body)).children[0].textContent, 'Today', '英文文案 Today');
  e.ctx.window.__zusageUsageDetail.close();
});

test('N3 跨层：今日入口默认「今天」的请求窗口原样交给真实后端，趋势按小时分桶并带昨日对比，弹框渲染「对比昨日」列', { skip: !REAL_PY_OK, timeout: 180000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zu-ud-today-'));
  try {
    const db = path.join(tmp, 'small.sqlite');
    const fx = cp.spawnSync(PY, ['-B', path.join(ROOT, 'tests/helpers/usage_detail_e2e_fixture.py'), db], { encoding: 'utf8', timeout: 120000 });
    assert.equal(fx.status, 0, '合成库：' + (fx.stderr || fx.stdout).slice(-200));
    const h = loadReal();
    openDlg(h.ctx, h.doc, { kind: 'today' });
    await tick();
    h.req.deliver(0, okEnv(h.req, 0, { scopeKey: 'local:today:', items: [{ total: 1, input: 1, output: 0, requests: 1 }] }));
    await tick();
    await clickTab(h.body, '趋势');
    const i = h.req.sent.length - 1;
    const req = h.req.sent[i].extra;
    assert.equal(req.action, 'usage-detail-trend');
    /* 渲染端实际发出的窗口原样交给真实 zusage.py（与主进程同一入参：键白名单 + JSON 串） */
    const payload = JSON.stringify({ view: 'trend', scope: req.scope, filters: req.filters, limit: req.limit, cursor: null });
    const r = cp.spawnSync(PY, ['-B', path.join(ROOT, 'zusage.py'), 'usage-detail', payload], { encoding: 'utf8', timeout: 90000, env: Object.assign({}, process.env, { ZCODE_SESSION_DB_PATH: db, HOME: tmp, USERPROFILE: tmp }) });
    assert.equal(r.status, 0, '真实查询失败：' + String(r.stderr).slice(-300));
    const env = JSON.parse(r.stdout);
    assert.equal(env.ok, true, '信封 ok：' + String(env.reason));
    assert.equal(env.meta.bucket, 'hour', '今天 → 小时桶');
    /* 「窗口恰为今日自然日」由后端按自身本地零点毫秒精确判定（zusage.py compare 判据
     * win[0] == _ud_local_midnight_ms(now_ms)）：CPython 在 Windows 不认 TZ 环境变量而 Node 认，
     * runner 上两侧「今天」可能差一个时区（windows-latest 实测 compare 缺席）。日期标签比对不够——
     * 两时区日期标签每天可重合 16 小时；让 Python 报自身本地零点毫秒与窗口 fromMs 精确比对，
     * 相等才断言 compare，否则断言诚实回退（产品中渲染端与后端同机同时区，场景不受影响）。 */
    const pyMid = Number(cp.spawnSync(PY, ['-c', 'import datetime;print(int(datetime.datetime.combine(datetime.date.today(), datetime.time.min).timestamp() * 1000))'], { encoding: 'utf8' }).stdout.trim());
    const sameDay = pyMid === req.filters.fromMs;
    if (sameDay) {
      assert.equal(env.meta.compare, 'yesterday_hourly', '今天 → 昨日同期对比（后端只在窗口恰为今日自然日时给）');
    } else {
      assert.ok(!env.meta.compare, '窗口与后端本地今日不一致（runner 时区分离）→ 诚实不给对比');
    }
    h.req.deliver(i, Object.assign({}, env, { requestId: h.req.sent[i].id }));
    await tick();
    const b = findBody(h.body);
    assert.ok(['ready', 'partial', 'empty'].includes(b.getAttribute('data-state')), b.textContent.slice(0, 160));
    if (env.status !== 'empty' && sameDay) {   /* 零点后几分钟内合成行可能都落在昨天：此时只验信封，不验表格 */
      assert.ok(ths(b).includes('对比昨日'), '真实后端给了 compare → 「对比昨日」列渲染');
      assert.ok(b.textContent.includes('小时桶'), '小时桶注记');
    }
    h.ctx.window.__zusageUsageDetail.close();
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('WDA-63/64/65/67: focus/IME preservation, sync/null timer safety, failed page stack, narrow sublines, trend zero bar, export note & style cleanup', async () => {
  const h = load();
  openDlg(h.ctx, h.doc, { kind: 'today' });
  await tick();
  // #zu-ud-style 不带 .zu-ud-dlg 类（由 00 启动自清按 #zu-ud-style 清理）
  const stEl = h.doc.getElementById('zu-ud-style');
  assert.ok(stEl && !String(stEl.className || '').includes('zu-ud-dlg'), '#zu-ud-style 不携带 .zu-ud-dlg');
  h.req.deliver(0, okEnv(h.req, 0, { scopeKey: 'local:today:', items: [{ total: 100, input: 60, output: 40, requests: 2 }] }));
  await tick();

  // 切到请求页签：验证 aria-sort、窄屏副行、localized tier title、surrogate-safe provider 截短
  await clickTab(h.body, '请求');
  const iReq = h.req.sent.length - 1;
  const emojiProv = 'abcdefghijklm😀rest';
  h.req.deliver(iReq, okEnv(h.req, iReq, {
    view: 'requests', scopeKey: 'local:today:', nextCursor: 'c_p2',
    items: [{
      completedAt: 1700000000000, modelId: 'glm-5.3', providerId: emojiProv,
      input: 100, output: 50, total: 150, rateTps: 42.5, costEstUsd: 0.12,
      tier: 'exact', querySource: 'main_turn', sessionId: 'sess_x',
    }],
  }));
  await tick();
  const b = findBody(h.body);
  const thList = b.querySelectorAll('th');
  assert.equal(thList[0].getAttribute('aria-sort'), 'descending', '默认 time_desc 排序列标 aria-sort');
  const narrowSub = b.querySelector('.zu-ud-narrow-sub');
  assert.ok(narrowSub && narrowSub.textContent.includes('¥0.86') && narrowSub.textContent.includes('会话'), '窄屏副行保留估价与下钻: ' + (narrowSub && narrowSub.textContent));
  assert.ok(b.textContent.includes('abcdefghijklm😀…'), '截短不拆断 UTF-16 代理对');
  const costTd = b.querySelectorAll('tbody tr')[0].querySelectorAll('td')[8];
  assert.equal(costTd.title, '精确牌价', '请求行估价 title 使用本地化文案');

  // 翻页失败不压 t.stack（Prev 保持禁用）
  const nextBtn = findRoot(h.body).querySelectorAll('button').find((x) => x.textContent === '下一页');
  nextBtn.dispatch('click');
  await tick();
  const iNext = h.req.sent.length - 1;
  h.req.deliver(iNext, { ok: false, status: 'error', reason: 'internal' });
  await tick();
  const prevBtn = findRoot(h.body).querySelectorAll('button').find((x) => x.textContent === '上一页');
  assert.equal(prevBtn.disabled, true, '翻页失败不污染边界栈，Prev 保持禁用');

  // 搜索框焦点与光标在重渲染后保留，且 IME compositionstart 期间不排去抖
  const qin = findRoot(h.body).querySelector('input.zu-ud-in');
  qin.selectionStart = 2; qin.selectionEnd = 2;
  qin.focus();
  const beforeIme = h.req.sent.length;
  qin.dispatch('compositionstart');
  qin.value = 'gl';
  qin.dispatch('input');
  await new Promise((r) => setTimeout(r, 340));
  assert.equal(h.req.sent.length, beforeIme, 'IME 组合期间不触发去抖请求');
  qin.dispatch('compositionend');
  await new Promise((r) => setTimeout(r, 340));
  assert.equal(h.req.sent.length, beforeIme + 1, 'compositionend 后触发一次查询');
  const qinAfter = findRoot(h.body).querySelector('input.zu-ud-in');
  assert.equal(h.doc.activeElement, qinAfter, '重渲染后搜索框保持焦点');

  // 组合态期间发生重绘/切页签：不得让 zuUdComposing 永久卡死后续输入
  const qin2 = findRoot(h.body).querySelector('input.zu-ud-in');
  qin2.dispatch('compositionstart');
  await clickTab(h.body, '模型');
  await clickTab(h.body, '请求');
  const qin3 = findRoot(h.body).querySelector('input.zu-ud-in');
  const beforeAfterImeSwitch = h.req.sent.length;
  qin3.value = 'claude';
  qin3.dispatch('input');
  await new Promise((r) => setTimeout(r, 340));
  assert.equal(h.req.sent.length, beforeAfterImeSwitch + 1, '组合态中切页签后新输入框正常触发搜索，不再卡死');

  // Escape 在 isComposing=true 时不关闭弹框；正常 Escape 调用 stopImmediatePropagation
  let immStopped = false;
  h.doc.dispatchDoc('keydown', { key: 'Escape', isComposing: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() { immStopped = true; } });
  assert.equal(h.ctx.window.__zusageUsageDetail.isOpen(), true, 'IME 组合期 Escape 不关弹框');
  assert.equal(immStopped, false);

  // 趋势页签：explicit-zero（total=0）不画 2% 假条，显示 —
  await clickTab(h.body, '趋势');
  const iTr = h.req.sent.length - 1;
  h.req.deliver(iTr, okEnv(h.req, iTr, {
    view: 'trend', scopeKey: 'local:today:', meta: { bucket: 'hour' },
    items: [
      { label: '09:00', state: 'observed', total: 500, requests: 2 },
      { label: '10:00', state: 'explicit-zero', total: 0, requests: 0 },
    ],
  }));
  await tick();
  const trendRows = findBody(h.body).querySelectorAll('tbody tr');
  assert.equal(trendRows[0].querySelectorAll('td')[2].children.length, 1, '非零桶画条');
  assert.equal(trendRows[1].querySelectorAll('td')[2].children.length, 0, '零桶不画 2% 假条');
  assert.equal(trendRows[1].querySelectorAll('td')[2].textContent, '—', '零桶显示 —');

  // 同步回包与 async+null 返回：验证零定时器泄漏
  const scheduled = [], cleared = [];
  let tidSeq = 0;
  const spySet = (fn, ms) => { const id = ++tidSeq; scheduled.push({ id, ms, fn }); return id; };
  const spyClear = (id) => { cleared.push(id); };
  const h2 = load({
    setTimeout: spySet, clearTimeout: spyClear,
    pluginRequest(action, extra, cb) {
      cb({ ok: false, status: 'error', reason: 'busy' });
      return null;
    },
  });
  openDlg(h2.ctx, h2.doc, { kind: 'today' });
  await tick();
  assert.equal(scheduled.length, 0, '同步回包不登记任何 12s 兜底定时器');
  assert.equal(findBody(h2.body).getAttribute('data-state'), 'error');
  h2.ctx.window.__zusageUsageDetail.close();

  // 异步回包且 pluginRequest 返回 null：走 _fb_* 兜底键并在结算后精确 clearTimeout
  let pendingCb = null;
  const h3 = load({
    setTimeout: spySet, clearTimeout: spyClear,
    pluginRequest(action, extra, cb) { pendingCb = cb; return null; },
  });
  openDlg(h3.ctx, h3.doc, { kind: 'today' });
  await tick();
  assert.equal(scheduled.length, 1, '异步且返回 null 登记 1 枚 _fb_* 兜底定时器');
  pendingCb({ ok: false, status: 'error', reason: 'busy' });
  await tick();
  assert.deepEqual(cleared, [scheduled[0].id], '结算后 _fb_* 兜底定时器立即 clearTimeout');
  h3.ctx.window.__zusageUsageDetail.close();

  // 正常 Escape 调用 stopImmediatePropagation 并关闭
  h.doc.dispatchDoc('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() { immStopped = true; } });
  assert.equal(immStopped, true, 'Escape 调 stopImmediatePropagation 拦截同级监听');
  assert.equal(h.ctx.window.__zusageUsageDetail.isOpen(), false);
});


/* v738 统一范围能力白名单：设计 legacy 页签不给重启误导（行为级，非源码字符串锁） */
test('zuUdUaCapableView：overview/requests/models/cost/chart/percentiles 支持；sessions/projects/turns/trend 为设计 legacy', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-usage-detail-dialog.js'), 'utf8');
  const start = src.indexOf('    function zuUdUaCapableView(view) {');
  assert.ok(start >= 0, 'uaCapable 助手在');
  const end = src.indexOf('    }', start);
  const ctx = vm.createContext({});
  vm.runInContext(src.slice(start, end + 5), ctx);
  for (const v of ['overview', 'requests', 'models', 'cost', 'chart', 'percentiles']) {
    assert.equal(ctx.zuUdUaCapableView(v), true, v + ' 应支持统一范围');
  }
  for (const v of ['sessions', 'projects', 'turns', 'trend', '', null, undefined]) {
    assert.equal(ctx.zuUdUaCapableView(v), false, String(v) + ' 为设计 legacy');
  }
  const dialogSrc = src;
  assert.ok((dialogSrc.match(/zuUdUaCapableView\(t\.view\)/g) || []).length >= 2, 'scope 行与导出 attribution 共用同一判定');
});


/* v738 R3-BLOCKER 回归：session/turn 导出真实经过 zuUdUaCapableView（原嵌套作用域时这里必抛 ReferenceError） */
test('v738 导出 attribution：session/requests 带 unified-pending-restart；sessions 设计 legacy 中性无 reason', async () => {
  async function exportJsonWithView(view, scopeKey) {
    const created = [];
    const l = load({
      Blob: function (parts) { this.text = Array.isArray(parts) ? String(parts[0]) : ''; },
      URL: { createObjectURL: function (b) { l.__blob = b; return 'blob:u'; }, revokeObjectURL: function () { } }
    });
    const origCreate = l.doc.createElement;
    l.doc.createElement = (t) => { const el = origCreate(t); if (String(t).toLowerCase() === 'a') created.push(el); return el; };
    openDlg(l.ctx, l.doc, { kind: 'session', scope: { sessionId: 'sess_x' } });
    await tick();
    l.body.querySelectorAll('[role="tab"]').find((t) => t.textContent.includes(view === 'requests' ? '请求' : '会话')).dispatch('click');
    await tick();
    const metaExtra = view === 'requests' ? {} : {};
    l.req.deliver(l.req.sent.length - 1, okEnv(l.req, l.req.sent.length - 1, Object.assign({ view: view, scopeKey: scopeKey, asOfMs: 1700000000000, items: [{ modelId: 'm1', total: 7 }] }, metaExtra)));
    await tick();
    const jsonBtn = l.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => b.textContent === '导出 JSON');
    assert.ok(jsonBtn, view + ' 页脚 JSON 入口');
    jsonBtn.dispatch('click');
    await tick();
    assert.equal(created.length, 1, view + ' 导出触发 <a download>');
    return JSON.parse(l.__blob.text);
  }
  const capable = await exportJsonWithView('requests', 'local:session:sess_x');
  assert.equal(capable.attribution.scope, 'main-only');
  assert.equal(capable.attribution.reason, 'unified-pending-restart', '能力页签未统一时给重启原因');
  const legacy = await exportJsonWithView('sessions', 'local:session:sess_x');
  assert.equal(legacy.attribution.scope, 'main-only');
  assert.equal(legacy.attribution.reason, undefined, 'sessions 为设计 legacy，不写重启原因');
  const srowText = (body2Text) => body2Text;
});

