'use strict';
/* 统计详情中心 · 弹框门面测试（specs/usage-detail-center.md §1–§4、usage-detail-query.md §6/§7，含 v2 修订）
 * VM 切片 + fake core（按固定 API 契约注入假实现，05-usage-detail-core.js 由另一路并行实现）+
 * 假 pluginRequest（全部请求 hold，测试手动回包，可构造迟到回包与游标续页）+ 最小 DOM 桩。
 * 覆盖：六态渲染与 partial 不冒充 ready（含 ready+展示质量注记条、未知 warnings 不渲染）；
 * XSS payload 落 textContent；Esc 分层（先 turns/provider 展开后弹框）与焦点还原两分支（入口存活/被销毁）；
 * 费用关时 cost 页签零请求；能力帧缺失点击不发请求（restart_required 渲染端合成）；mobileMode 无入口；
 * 关闭清理（keydown 摘除、去抖与兜底定时器清、页缓存清空）；切 scope 键失效旧数据（scope_mismatch）；
 * seq 拒旧（迟到回包丢弃）；九处登记点齐全（对源码与构建产物断言）；roving tabindex 与 aria 属性；
 * turns 展开第一页 + 游标续页（v2）。无真实网络、无真库、无凭据、无定时器泄漏（兜底均已结算）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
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
  observe(t) { MO_LAST = this; this.target = t; }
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
    o.requestId = 'zusage-test-' + (++seq);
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
  const ctx = Object.assign({
    window: { __zusagePluginState: { usageDetail: true } },
    document: doc,
    L: (zh) => zh,
    stale: () => false,
    FATAL: {},
    MY_GEN: 1,
    state: { cost: 1, cnNum: 1, fxRate: 7.2 },
    pluginRequest: req,
    MutationObserver,
    setTimeout,
    clearTimeout,
    zuIcon: (name, size) => '<svg class="zu-ic" data-name="' + name + '" data-size="' + size + '"></svg>'
  }, extra);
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
  /* v536：第 4 参 opts.view 直跳页签（密度 detail 档「趋势 · 分布」链接链路） */
  ctx.window.__zusageUsageDetail.open(opts.kind || 'today', opts.scope || {}, btn, opts.view ? { view: opts.view } : undefined);
  return { tipRoot, btn, opener };
}
const findRoot = (body) => body.querySelector('.zu-ud-dlg');
const findBody = (body) => body.querySelector('.zu-ud-body');
function allTags(el, out = []) { for (const c of el.children) { out.push(c); allTags(c, out); } return out; }

/* ---------- v536 密度 detail 档「趋势 · 分布」直跳链路（07 入口 → open 第 4 参）---------- */
test('v536 直跳：opts.view=trend → 首查即 trend、不发 overview；非法 view 忽略回 overview', async () => {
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

test('v536 turn×trend：直跳请求携带 turn scope；服务端回 scope_unsupported → 弹框显不可用（能力探测同款）', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'turn', view: 'trend' });
  await tick();
  const tr = req.sent.find(r => r.action === 'usage-detail-trend');
  assert.ok(tr, 'trend 首查已发');
  assert.equal(tr.extra.view, 'trend');
  const kind = tr.extra.scope && tr.extra.scope.kind;
  assert.equal(kind, 'turn', '请求 scope.kind=turn');
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'unavailable', view: 'trend', reason: 'scope_unsupported', scopeKey: 'local:turn:' });
  await tick();
  const root = findRoot(body);
  assert.ok(root, '弹框仍在');
  assert.match(root.textContent, /不支持|不可用/, '按能力探测口径显示不可用');
});

/* ---------- 六态渲染与 partial 不冒充 ready ---------- */
test('六态逐个注入：loading/ready/empty/partial/unavailable/error；partial 不冒充 ready；ready 注记条按 warnings 渲染；未知 warnings 不渲染', async () => {
  const { ctx, doc, body, req } = load();
  const u = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const root = findRoot(body);
  assert.ok(root, '弹框根已挂 body');
  assert.equal(req.sent[0].action, 'usage-detail-overview', '打开即发 overview 请求');
  const dlgBody0 = findBody(body);
  assert.equal(dlgBody0.getAttribute('data-state'), 'loading');
  assert.ok(dlgBody0.querySelectorAll('.zu-ud-skel').length >= 4, 'loading 骨架行');

  /* loading → ready（含展示质量 warning：ready + 注记条）。注意：render 重建内容节点，断言前必须重查 */
  req.deliver(0, { ok: true, v: 1, status: 'ready', view: 'overview', scopeKey: 'local:today:', asOfMs: 1700000000000, warnings: ['range_clamped'], items: [{ total: 1234, input: 1000, output: 234, requests: 3 }] });
  await tick();
  const dlgBody = findBody(body);
  assert.equal(dlgBody.getAttribute('data-state'), 'ready', 'ready 落 DOM');
  const notebar = dlgBody.querySelector('.zu-ud-notebar');
  assert.ok(notebar, 'ready + 展示质量 warnings 出注记条');
  assert.ok(notebar.textContent.includes('时间范围已收窄到 366 天上限'), 'warnings 经枚举映射');

  /* partial：数据 + 注记，不冒充 ready（经 tab 点击切换到 requests） */
  ctx.window.__zusageUsageDetail.close();
  const tabs = () => body.querySelectorAll('[role="tab"]');
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  tabs()[1].dispatch('click');
  await tick();
  assert.equal(req.sent[req.sent.length - 1].action, 'usage-detail-requests', '切页签发 requests 请求');
  assert.equal(findBody(body).getAttribute('data-state'), 'loading');
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'partial', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000001, warnings: ['unlinked_sessions', 'mystery_unknown_code'], items: [{ modelId: 'glm-5.3', input: 10, output: 5, completedAt: 1700000000000 }] });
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
  req.deliver(req.sent.length - 1, { ok: false, reason: 'timeout' });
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
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'unavailable', view: 'requests', reason: 'db_missing', scopeKey: 'local:today:' });
  await tick();
  const b5 = findBody(body);
  assert.equal(b5.getAttribute('data-state'), 'unavailable');
  assert.ok(b5.textContent.includes('本地用量库缺失'), 'unavailable reason 映射');
  assert.ok(!b5.querySelector('.zu-ud-tbl'), 'unavailable 无数据表');

  /* empty：空态省略键（无 nextCursor/coverage/dataTimeRange），页脚「已加载 0 条」且无「共 N 条」 */
  ctx.window.__zusageUsageDetail.close();
  const u8 = openDlg(ctx, doc, { kind: 'today' });
  await tick();
  tabs()[1].dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'empty', view: 'requests', scopeKey: 'local:today:', asOfMs: 1700000000002 });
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
  assert.ok(dlgBody.textContent.includes('"><script>bad()</script>'), 'script 串同样只是文本（textContent 安全语义）');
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
  const { ctx, doc, body, req } = load({ state: { cost: 0, cnNum: 1, fxRate: 7.2 } });
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  const before = req.sent.length;
  const costTab = body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '费用');
  costTab.dispatch('click');
  await tick();
  assert.equal(req.sent.length, before, '费用关：cost 页签零请求');
  const dlgBody = findBody(body);
  assert.ok(dlgBody.textContent.includes('费用显示已关闭'), '费用关闭文案');
  assert.ok(dlgBody.textContent.includes('预估费用'), '开启指引在场');
  /* requests 行无估价列 */
  ctx.window.__zusageUsageDetail.close();
  const l2 = load({ state: { cost: 0, cnNum: 1, fxRate: 7.2 } });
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

/* ---------- 九处登记点 ----------
 * F2 合入前置条件：09a453a3（05-usage-detail-core.js）已并入集成分支且 overlay.js 已重建（sync_plugin / ui_lab_build 链）后，
 * 下方 48 分片与产物断言在集成分支上成立；不要为单分支能绿而放宽计数或产物断言。 */
test('九处登记点齐全：ZU_UI_ROOTS / 启动自清 / no-drag / tip 外点豁免 / inModal / isOwnOverlay / OWN_LAYER_SEL / perf-observe / §11 表；构建产物含分片', () => {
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
  assert.ok(s09.includes('.zu-qd-dlg,.zu-ud-dlg"))'), '#5 inModal 豁免登记');
  const s10 = rd(path.join(SRC, '10-instance-subpanel-and-composer.js'));
  assert.ok(s10.includes('.zu-qd-dlg,.zu-ud-dlg,.zusage-upd-note-tip'), '#6 isOwnOverlay 名单登记');
  assert.ok(s10.includes('.zu-pico-ov,.zu-qd-dlg,.zu-ud-dlg";'), '#7 OWN_LAYER_SEL 登记');
  const perf = rd(path.join(SRC, '05-perf-observe.js'));
  assert.ok(perf.includes('.zu-qd-dlg,.zu-ud-dlg,.zu-qd-entries'), '#8 性能观测自有 UI 归属登记');
  const spec = rd(path.join(ROOT, 'specs', 'ui-design-system.md'));
  assert.ok(spec.includes('统计详情弹框（`.zu-ud-dlg`'), '#9 §11 浮层表登记');
  assert.ok(spec.includes('桌面浮层共 28 个'), '#9 §11 总数 27→28');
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
  const { ctx, doc, body, req } = load({ state: { cost: 0, cnNum: 1, fxRate: 7.2 } });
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
  assert.equal(req.sent.length, n0 + 1, 'F4：费用重开后切回 cost 页签发重取请求');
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

/* ---------- P4 趋势（specs/usage-detail-history.md §1） ---------- */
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
    view: 'trend', scopeKey: 'local:today:', meta: { bucket: 'hour', tzName: 'Asia/Shanghai' },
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
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  body.querySelectorAll('[role="tab"]').find((t) => t.textContent === '趋势').dispatch('click');
  await tick();
  req.deliver(req.sent.length - 1, { ok: true, v: 1, status: 'unavailable', view: 'trend', scopeKey: 'local:today:', reason: 'sample_capped', asOfMs: 1700000000000, meta: { candidateRows: 20001 }, items: [] });
  await tick();
  const b = findBody(body);
  assert.equal(b.getAttribute('data-state'), 'unavailable');
  assert.ok(b.textContent.includes('数据量超出采样上限'), 'core 枚举文案');
  assert.ok(b.textContent.includes('缩小时间范围'), 'meta.candidateRows 提示');
  ctx.window.__zusageUsageDetail.close();
});

/* ---------- P4 百分位（specs/usage-detail-history.md §2，规格裁决②按需触发） ---------- */
test('P4 百分位：按钮按需触发、P50/P95 渲染、样本不足显「样本不足」、unavailable 显原因与候选行、再次点击发新查询', async () => {
  const { ctx, doc, body, req } = load();
  openDlg(ctx, doc, { kind: 'today' });
  await tick();
  req.deliver(0, okEnv(req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 3 }] }));
  await tick();
  const btn = () => findBody(body).querySelectorAll('button').find((x) => x.textContent === '计算分布');
  assert.ok(btn(), '总览有「计算分布」按钮');
  btn().dispatch('click');
  await tick();
  const i = req.sent.length - 1;
  console.error('DBG-PCT btn=', !!btn(), 'sent=', req.sent.map((s) => s.action).join(','));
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
  req.deliver(j, { ok: true, v: 1, status: 'unavailable', view: 'percentiles', scopeKey: 'local:today:', reason: 'sample_capped', asOfMs: 1700000000000, meta: { candidateRows: 30000 }, items: [] });
  await tick();
  const b2 = findBody(body);
  assert.equal(b2.getAttribute('data-state'), 'ready', 'percentiles 是总览内的区，总览自身仍 ready');
  assert.ok(b2.textContent.includes('数据量超出采样上限'), 'unavailable 原因文案');
  assert.ok(b2.textContent.includes('30000'), 'meta.candidateRows 提示');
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
  l.ctx.window.__zusageUsageDetail.close();
  /* overview 无入口（先喂 ready 数据排除「无行隐藏」的干扰） */
  const l2 = load();
  openDlg(l2.ctx, l2.doc, { kind: 'today' });
  await tick();
  l2.req.deliver(0, okEnv(l2.req, 0, { view: 'overview', scopeKey: 'local:today:', items: [{ total: 7 }] }));
  await tick();
  assert.equal(l2.body.querySelector('.zu-ud-foot').querySelectorAll('button').find((b) => String(b.textContent).indexOf('导出') === 0), undefined, 'overview 页签无导出入口');
  l2.ctx.window.__zusageUsageDetail.close();
  /* 费用关：CSV 剥费用列 */
  const l3 = load({ state: { cost: 0, cnNum: 1, fxRate: 7.2 }, Blob: function (parts, opts) { this.text = Array.isArray(parts) ? String(parts[0]) : ''; this.mime = opts && opts.type; }, URL: { createObjectURL: function (b) { l3.__blob = b; return 'blob:u'; }, revokeObjectURL: function () { } } });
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
