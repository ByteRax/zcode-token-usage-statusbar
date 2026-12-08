const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* v685 鸣谢与支持名单弹窗行为套件（specs/supporters.md 契约）：真 openMpShell/cleanupMpModal/
 * openSupportersModal/openContactSupportModal 切片直跑，DOM 桩带轻量 HTML 解析与逗号复合选择器
 * （名单视图 tabTrap 用 "button, input, select"）。pluginRequest 桩受控回执，能力帧
 * window.__zusagePluginState.supporters 可切换。重点打击面：九态渲染、展开/筛选/分页边界、
 * 链路状态（sup⇄contact 单层互切保留查询态）、gen×requestSeq×isConnected 迟到回包作废、
 * textContent 纪律（名单内容绝不喂 innerHTML）。 */

const shellSource = sliceOverlay('    /* 通用弹窗壳：body 级遮罩', '    /* v652 联系与支持弹窗：', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const csSource = sliceOverlay('    /* v652 联系与支持弹窗：', '    /* v685 支持者名单弹窗：', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const supSource = sliceOverlay('    /* v685 支持者名单弹窗：', '    /* 模型选择弹窗：勾选', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const cleanupSource = sliceOverlay('    function cleanupMpModal() {', '    /* 供应商归属', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const uiSource = readOverlayPart('00-ui-a-tokens-and-icons.js');   // zuIcon/ZU_ICONS：顶层纯声明，可直接进 VM

/* ---------- 最小 DOM 桩（复合选择器 + 逗号并集 + 轻量 HTML 解析，仿 overlay-contact-support） ---------- */
function matchCompound(el, part) {
  if (part === '*') return true;
  const re = /(\*|[a-zA-Z][a-zA-Z0-9-]*)|\.([a-zA-Z0-9_-]+)|\[([^\]=]+)(?:="([^"]*)")?\]/g;
  let m, saw = false;
  while ((m = re.exec(part))) {
    saw = true;
    if (m[1] !== undefined) { if (el.tagName !== m[1].toUpperCase()) return false; }
    else if (m[2] !== undefined) { if (!el.classList.contains(m[2])) return false; }
    else if (m[4] !== undefined) { if (el.getAttribute(m[3]) !== m[4]) return false; }
    else if (el.getAttribute(m[3]) === null) return false;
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
function setConnected(el, on) {
  el.isConnected = on;
  for (const c of el.children) setConnected(c, on);
}
function parseHtml(html, doc) {
  const root = new Element('#fragment');
  root.__doc = doc;
  const stack = [root];
  const re = /<svg\b[^>]*>[\s\S]*?<\/svg>|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|[^>"])*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[3] !== undefined) {
      if (m[3].trim()) {
        const t = new Element('#text');
        t.__doc = doc;
        t._text = m[3];
        t.parentElement = top;
        top.children.push(t);
      }
    } else if (m[0].charCodeAt(1) === 47) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === m[1].toUpperCase()) { stack.length = i; break; }
      }
    } else if (m[0].slice(0, 4) === '<svg') {
      const el = new Element('svg');
      el.__doc = doc;
      el._html = m[0];
      el.parentElement = top;
      top.children.push(el);
    } else {
      const el = new Element(m[1]);
      el.__doc = doc;
      const ar = /([a-zA-Z][a-zA-Z0-9-]*)(?:="([^"]*)")?/g;
      let a;
      while ((a = ar.exec(m[2] || ''))) {
        if (a[1] === 'class') el.className = a[2] || '';
        else el.setAttribute(a[1], a[2] === undefined ? '' : a[2]);
      }
      if (el.getAttribute('hidden') !== null) el.hidden = true;
      el.parentElement = top;
      top.children.push(el);
      stack.push(el);
    }
  }
  return root;
}
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentElement', { value: null, writable: true, configurable: true });
    this._class = new Set();
    this._attrs = {};
    this.listeners = new Map();
    this.style = { setProperty: (k, v) => { this.style[k] = v; }, removeProperty: (k) => { delete this.style[k]; } };
    this._text = '';
    this.isConnected = false;
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.title = '';
    this.clicked = 0;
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
  set innerHTML(v) {
    const doc = this.__doc;
    for (const c of this.children) setConnected(c, false);
    const parsed = parseHtml(String(v == null ? '' : v), doc);
    for (const c of parsed.children) {
      c.parentElement = this;
      if (this.isConnected) setConnected(c, true);
    }
    this.children = parsed.children;
    this._html = String(v == null ? '' : v);
  }
  get innerHTML() { return this._html || ''; }
  get textContent() {
    let out = this._text || '';
    for (const c of this.children) out += c.textContent;
    return out;
  }
  set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
  appendChild(el) {
    if (el.parentElement) el.parentElement.removeChild(el);
    el.parentElement = this;
    this.children.push(el);
    if (this.isConnected) setConnected(el, true);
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
  addEventListener(t, fn) { const a = this.listeners.get(t) || []; a.push(fn); this.listeners.set(t, a); }
  removeEventListener(t, fn) { this.listeners.set(t, (this.listeners.get(t) || []).filter((f) => f !== fn)); }
  dispatch(t, ev = {}) {
    const e = Object.assign({ target: this, prevented: false, stopPropagation() {}, preventDefault() {} }, ev);
    (this.listeners.get(t) || []).slice().forEach((fn) => fn.call(this, e));
    return e;
  }
  click() { this.clicked++; this.dispatch('click'); }
  focus() { if (this.__doc) this.__doc.activeElement = this; }
  querySelectorAll(sel) {
    const seen = new Set();
    for (const part of String(sel).split(',')) {   // 逗号并集：sup tabTrap 用 "button, input, select"
      const parts = part.trim().split(/\s+/);
      if (!parts[0]) continue;
      const walk = (n) => {
        for (const c of n.children) {
          if (matchParts(c, parts)) seen.add(c);
          walk(c);
        }
      };
      walk(this);
    }
    const out = [];   // 真 DOM 语义：并集按文档序输出
    const collect = (n) => {
      for (const c of n.children) {
        if (seen.has(c)) out.push(c);
        collect(c);
      }
    };
    collect(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function mkDoc() {
  const doc = new Element('#document');
  doc.keydownCaps = [];
  doc.keydownRemoved = [];
  doc.body = new Element('body');
  doc.body.__doc = doc;
  doc.appendChild(doc.body);
  setConnected(doc.body, true);
  doc.createElement = (tag) => {
    const el = new Element(tag);
    el.__doc = doc;
    return el;
  };
  doc.addEventListener = (t, fn, cap) => { if (t === 'keydown' && cap) doc.keydownCaps.push(fn); };
  doc.removeEventListener = (t, fn, cap) => { doc.keydownRemoved.push([t, fn, !!cap]); };
  doc.activeElement = null;
  return doc;
}
function mkAssets() {
  return {
    contact: { artDark: 'data:image/png;base64,AA==', artLight: 'data:image/png;base64,AA==', standard: 'data:image/png;base64,AA==' },
    support: { artDark: 'data:image/png;base64,AA==', artLight: 'data:image/png;base64,AA==', standard: 'data:image/png;base64,AA==' }
  };
}
function mkEnv(opts = {}) {
  const doc = mkDoc();
  const supBtn = new Element('button');
  supBtn.className = 'zu-settings-supporters';
  supBtn.__doc = doc;
  supBtn.isConnected = true;
  const csBtn = new Element('button');
  csBtn.className = 'zu-settings-contact';
  csBtn.__doc = doc;
  csBtn.isConnected = true;
  const panel = {
    querySelector: (sel) => sel === '.zu-settings-supporters' ? supBtn : (sel === '.zu-settings-contact' ? csBtn : null)
  };
  const ctx = {
    document: doc,
    panel,
    window: opts.capability === false ? {} : { __zusagePluginState: { supporters: true } },
    themeDark: opts.themeDark !== false,
    mpModal: null, mpModalDispose: null, mpModalThemeSync: null, mpWaiters: [],
    L: (zh, en) => (opts.lang === 'en' ? en : zh),
    mEsc: (s) => String(s == null ? '' : s),
    mobileMode: opts.mobile === true,   /* A8-P1：移动远控页门（切片内 typeof 守卫读取） */
    ZU_CS_QR_ASSETS: mkAssets(),
    pluginRequestCallbacks: {},
    setTimeout, clearTimeout,
    __supBtn: supBtn, __csBtn: csBtn, __doc: doc, __reqs: [], __pending: []
  };
  ctx.pluginRequest = (action, extra, cb) => {   // __reqs=累计发送日志；__pending=未回执队列
    const id = 'sup-req-' + ctx.__reqs.length;
    const entry = { id, action, extra };
    ctx.__reqs.push(entry);
    ctx.__pending.push(entry);
    ctx.pluginRequestCallbacks[id] = cb;
    return id;
  };
  vm.runInNewContext(uiSource, ctx, { filename: '00-ui-a-tokens-and-icons.js' });
  vm.runInNewContext(cleanupSource + '\n' + shellSource + '\n' + csSource + '\n' + supSource, ctx, { filename: '09-instance-settings-and-notes.js slices' });
  ctx.open = () => { ctx.__supBtn.focus(); return ctx.openSupportersModal(); };
  return ctx;
}

/* ---------- 受控回执与数据桩 ---------- */
function lastReq(ctx) { return ctx.__pending[ctx.__pending.length - 1] || null; }
function deliver(ctx, result) {   // 走真实回调表投递（迟到作废用例直接持有 cb 引用绕过）
  const req = lastReq(ctx);
  assert.ok(req, 'expected a pending request');
  const cb = ctx.pluginRequestCallbacks[req.id];
  assert.ok(typeof cb === 'function', 'callback registered in pluginRequestCallbacks');
  delete ctx.pluginRequestCallbacks[req.id];
  ctx.__pending.pop();
  cb(result);
}
function row(id, name, month, anonymous) {
  /* 匿名行契约双 null（domain 校验器同语义）：夹具不得把 null 归一成 ''，否则匿名形态永远测不到 */
  return anonymous
    ? { id, anonymous: true, name: null, month: null }
    : { id, anonymous: false, name: name == null ? '' : name, month: month == null ? null : month };
}
function mkRows(n) {
  const months = ['2025-03', '2024-06', '2023-11'];
  const names = ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank', 'Grace', 'Heidi'];
  const rows = [];
  for (let i = 0; i < n; i++) {
    if (i === 2) rows.push(row('id-' + i, '', null, true));   // 固定一枚匿名
    else rows.push(row('id-' + i, names[i % names.length] + '-' + i, months[i % 3]));
  }
  return rows;
}
function okPayload(rows, extra) {
  return Object.assign({
    ok: true, status: rows.length ? 'ready' : 'empty',
    data: { schemaVersion: 1, revision: 3, updatedAt: '2025-12-01T10:00:00Z', supporters: rows },
    checkedAt: '2025-12-08T09:00:00Z', source: 'remote', stale: false
  }, extra || {});
}
function escEvent() { return { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} }; }
function closeByEsc(ctx) { ctx.__doc.keydownCaps[0](escEvent()); }   // 壳 Esc 捕获相监听 = keydownCaps[0]

/* ---------- 源码契约 ---------- */
test('source: openSupportersModal defined after openContactSupportModal, list content is textContent-only', () => {
  assert.match(supSource, /function openSupportersModal\(/, '名单弹窗函数存在于 09 分片');
  assert.ok(csSource.indexOf('openSupportersModal') >= 0, 'contact 壳源含名单互切入口');
  const part = readOverlayPart('09-instance-settings-and-notes.js');
  const iCs = part.indexOf('function openContactSupportModal() {');
  const iSup = part.indexOf('function openSupportersModal(');
  assert.ok(iCs >= 0 && iSup > iCs, '名单弹窗在联系弹窗之后定义（同风格单层互切）');
  assert.match(supSource, /pluginRequest\("supporters-get", \{ force: /, 'IPC 契约：supporters-get + force 形参');
  assert.match(supSource, /zu-sup-ov/, '壳专属类名');
  /* 真机回归（2026-12-08 用户实报）：宿主页面 reset 把弹层内 svg 置 block，标题心形与文本叠成两行——
   * 注入 span 必须 atomic inline（06 的 .zu-sup-ov .zu-mp-title>span 规则），09 不得再写内联样式 */
  assert.match(readOverlayPart('06-instance-dom-and-styles.js'), /\.zu-sup-ov \.zu-mp-title>span\{display:inline-flex;align-items:center;vertical-align:-2px;margin-right:6px;color:var\(--zu-ui-c-warning/,
    '标题心形 span 必须有 atomic inline 规则（宿主 svg:block reset 下保同行）');
  assert.doesNotMatch(supSource, /supTitleIco\.style\./, '标题图标样式收拢在 06 CSS，09 不写内联样式');
  /* 真渲染回归（PR #786 后抓到）：display:flex/grid 类会压过 [hidden] 的 UA 规则，06 必须带显隐压过规则 */
  assert.match(readOverlayPart('06-instance-dom-and-styles.js'), /\.zu-sup-ov \[hidden\]\{display:none!important\}/,
    '.zu-sup-ov 必须带 [hidden] 显隐压过规则（缺它折叠态搜索框/分页钮真渲染常显）');
  assert.match(supSource, /textContent/g, '渲染走 textContent');
  /* 名单动态字段绝不进 innerHTML：innerHTML= 赋值仅限 zuIcon 图标三处（头像心形/标题心形/statebox 状态图标），骨架经壳 innerHTML 一次成型 */
  const inner = supSource.match(/\.innerHTML\s*=/g) || [];
  assert.ok(inner.length <= 3, 'innerHTML 赋值仅限静态骨架与 zuIcon 图标（骨架/头像心形/标题心形），实际 ' + inner.length + ' 处');
});

/* ---------- 打开与请求 ---------- */
test('open with capability: exactly one non-force supporters-get, shell class, focus on close', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  assert.ok(ov.classList.contains('zu-mp-ov') && ov.classList.contains('zu-sup-ov'));
  assert.equal(ctx.mpModal, ov);
  assert.equal(ov.querySelector('.zu-mp-title').textContent, '鸣谢与支持');
  assert.equal(ctx.__doc.activeElement.classList.contains('zu-mp-close'), true, '初始聚焦壳关闭钮');
  assert.equal(ctx.__reqs.length, 1, '打开即发恰一请求');
  assert.equal(ctx.__reqs[0].action, 'supporters-get');
  assert.equal(ctx.__reqs[0].extra && ctx.__reqs[0].extra.force === false, true, '非 force');
  /* 加载态：不显示人数不显示 0 */
  assert.match(ov.querySelector('.zu-sup-statebox').textContent, /正在读取名单…/);
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '');
  assert.equal(ov.querySelector('.zu-sup-refresh').disabled, true, '在途禁用刷新');
  deliver(ctx, okPayload(mkRows(3)));
  const people = ov.querySelectorAll('.zu-sup-person');
  assert.equal(people.length, 3);
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '共 3 位支持者');
  assert.ok(ov.querySelector('.zu-sup-status').hidden === true, '「更新于」日期行已移除（2026-12-08 用户指定）');
  assert.equal(ov.querySelector('.zu-sup-refresh').disabled, false);
  /* 骨架齐备 */
  assert.ok(ov.querySelector('.zu-sup-body'), '内容区');
  assert.ok(ov.querySelector('.zu-sup-gratitude strong'), '感谢块');
  assert.ok(ov.querySelector('.zu-sup-rule'), '分隔');
  assert.match(ov.querySelector('.zu-sup-listhead strong').textContent, /支持者名单/);
  assert.ok(ov.querySelector('.zu-sup-foot .zu-sup-foot-note'), '底部排名与免责小字');
  assert.ok(ov.querySelector('.zu-sup-foot .zu-sup-foot-line'), '底部感谢副行');
  assert.ok(ov.querySelector('.zu-sup-hero-ico svg'), 'hero 居中大心（2026-12-08 用户结构稿）');
  assert.match(ov.querySelector('.zu-sup-hero-sub').textContent, /因为有你们，开源之路不再孤单。/, 'hero 副行（用户指定）');
  assert.match(readOverlayPart('06-instance-dom-and-styles.js'), /\.zu-sup-grid\{display:flex;flex-wrap:wrap;justify-content:space-around/,
    '网格 space-around（2026-12-08 用户指定对齐）');
  assert.match(readOverlayPart('06-instance-dom-and-styles.js'), /\.zu-sup-avatar-img\{position:absolute;inset:0;.*?object-fit:cover\}/,
    '头像 img 圆形覆盖样式');
  assert.match(ov.querySelector('.zu-sup-cta').textContent, /我也想支持项目/);
});

test('capability frame missing: UNAVAILABLE statebox copy, zero requests, refresh disabled even when clicked', () => {
  const ctx = mkEnv({ capability: false });
  const ov = ctx.open();
  assert.equal(ctx.__reqs.length, 0, '能力帧缺失零请求');
  const box = ov.querySelector('.zu-sup-statebox');
  assert.match(box.textContent, /当前版本暂不支持获取名单/);
  assert.match(box.textContent, /二维码仍可正常使用。/);
  const refresh = ov.querySelector('.zu-sup-refresh');
  assert.equal(refresh.disabled, true);
  refresh.click();
  assert.equal(ctx.__reqs.length, 0, '禁用态点击也不发请求（含 unknown-action 在内的任何 action 都不发）');
  assert.equal(ov.querySelector('.zu-sup-grid').hidden, true, '无网格');
});

test('reopen while open: no-op, no second request, focus lands on close', () => {
  const ctx = mkEnv();
  const a = ctx.open();
  const b = ctx.openSupportersModal();
  assert.equal(a, b);
  assert.equal(ctx.__doc.body.querySelectorAll('.zu-mp-ov').length, 1);
  assert.equal(ctx.__reqs.length, 1, '重复打开不发新请求');
  assert.equal(ctx.__doc.activeElement.classList.contains('zu-mp-close'), true);
});

/* ---------- 九态渲染 ---------- */
test('empty: heart statebox + 共 0 位支持者, no updated-date row', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload([]));
  const box = ov.querySelector('.zu-sup-statebox');
  assert.ok(box.querySelector('svg'), 'heart 图标存在');
  assert.match(box.textContent, /暂无公开支持者名单/);
  assert.match(box.textContent, /感谢每一份心意。/);
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '共 0 位支持者', 'EMPTY 头行照常显示 0');
  assert.ok(ov.querySelector('.zu-sup-status').hidden === true, 'EMPTY 也无「更新于」日期行');
  assert.equal(ov.querySelector('.zu-sup-grid').hidden, true);
});

test('refreshing: keeps old list, disables refresh, no duplicate in-flight, reply updates grid', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(10)));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9, '折叠 9 条');
  ov.querySelector('.zu-sup-refresh').click();
  assert.equal(ctx.__reqs.length, 2);
  assert.equal(ctx.__reqs[1].extra && ctx.__reqs[1].extra.force === true, true, '刷新发 force:true');
  assert.match(ov.querySelector('.zu-sup-status').textContent, /正在刷新，保留已有名单…/);
  assert.equal(ov.querySelector('.zu-sup-refresh').disabled, true);
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9, '旧名单保持');
  ov.querySelector('.zu-sup-refresh').click();   // 在途再点：不重复发
  assert.equal(ctx.__reqs.length, 2, '在途不重复发');
  deliver(ctx, okPayload(mkRows(12)));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9, '回包后恢复折叠视图（新数据）');
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '共 12 位支持者');
  assert.equal(ov.querySelector('.zu-sup-refresh').disabled, false);
  assert.ok(ov.querySelector('.zu-sup-status').hidden === true, '回包后无「更新于」日期行');
});

test('stale: ok+stale renders grid with warn cached-offline status line', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(4), { stale: true, status: 'stale' }));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 4, 'STALE 照常网格');
  const status = ov.querySelector('.zu-sup-status');
  assert.ok(status.classList.contains('zu-sup-status-warn'), 'warn 形态');
  assert.match(status.textContent, /^离线缓存 · 最近检查 2025-12-08$/);
});

test('error: alert statebox + retry resends with force:true; unpublished reason shows the same view', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, { ok: false, status: 'error', reason: 'boom', data: null });
  let box = ov.querySelector('.zu-sup-statebox');
  assert.ok(box.querySelector('svg'), 'alert 图标');
  assert.match(box.textContent, /暂时无法获取名单/);
  assert.match(box.textContent, /请稍后重试。/);
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '', '错误态不显示人数');
  const retry = box.querySelector('.zu-sup-retry');
  assert.ok(retry, '重试按钮');
  retry.click();
  assert.equal(ctx.__reqs.length, 2);
  assert.equal(ctx.__reqs[1].extra && ctx.__reqs[1].extra.force === true, true, '重试发 force:true');
  /* reason=unpublished 同视图（诚实：暂时无法获取） */
  deliver(ctx, { ok: false, status: 'error', reason: 'unpublished', data: null });
  box = ov.querySelector('.zu-sup-statebox');
  assert.match(box.textContent, /暂时无法获取名单/);
  assert.ok(box.querySelector('.zu-sup-retry'), 'unpublished 同样给重试');
});

test('offline_disabled with snapshot: cached-style warn list (stale-shaped)', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, {
    ok: false, status: 'offline_disabled', reason: 'offline',
    data: { schemaVersion: 1, revision: 2, updatedAt: '2025-11-30T00:00:00Z', supporters: mkRows(5) },
    checkedAt: '2025-12-08T08:00:00Z'
  });
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 5, '有缓存按 STALE 式展示');
  const status = ov.querySelector('.zu-sup-status');
  assert.ok(status.classList.contains('zu-sup-status-warn'));
  assert.match(status.textContent, /^离线缓存 · 最近检查 2025-12-08$/);
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '共 5 位支持者');
});

test('offline_disabled without data: alert statebox offline copy', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, { ok: false, status: 'offline_disabled', reason: 'offline', data: null });
  const box = ov.querySelector('.zu-sup-statebox');
  assert.match(box.textContent, /当前离线，无法获取名单/);
  assert.match(box.textContent, /离线策略已禁止网络请求。/);
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 0);
});

test('malformed payloads are treated as error, never rendered', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const retryOnce = () => { ov.querySelector('.zu-sup-retry').click(); };   // 错误态重试 = 重新发请求
  deliver(ctx, { ok: true, status: 'ready', data: { schemaVersion: 1, revision: 1, updatedAt: 'x', supporters: 'nope' }, stale: false });
  assert.match(ov.querySelector('.zu-sup-statebox').textContent, /暂时无法获取名单/, 'supporters 非数组 → 错误');
  retryOnce();
  deliver(ctx, { ok: true, status: 'ready', data: { schemaVersion: 1, revision: 1, updatedAt: '2025-12-01T00:00:00Z', supporters: [{ anonymous: false, name: 'A', month: null }] }, stale: false });
  assert.match(ov.querySelector('.zu-sup-statebox').textContent, /暂时无法获取名单/, '行缺 id → 错误');
  retryOnce();
  deliver(ctx, { ok: true, status: 'ready', data: { schemaVersion: 1, revision: 1, updatedAt: '2025-12-01T00:00:00Z', supporters: [Object.assign(row('a', 'A', null), { name: 42 })] }, stale: false });
  assert.match(ov.querySelector('.zu-sup-statebox').textContent, /暂时无法获取名单/, 'name 非字符串 → 错误');
  retryOnce();
  deliver(ctx, { ok: true, status: 'ready', data: { schemaVersion: 1, revision: 1, updatedAt: '2025-12-01T00:00:00Z', supporters: [Object.assign(row('a', 'A', null), { month: 42 })] }, stale: false });
  assert.match(ov.querySelector('.zu-sup-statebox').textContent, /暂时无法获取名单/, 'month 非字符串非 null → 错误');
  retryOnce();
  deliver(ctx, okPayload(mkRows(2)));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 2, '合法回包恢复正常渲染');
});

test('local 12s fallback timeout lands in the error view; retry restarts with force', () => {
  const ctx = mkEnv();
  const timers = [];
  ctx.setTimeout = (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; };
  ctx.clearTimeout = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
  const ov = ctx.open();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 12000, '兜底超时 12s');
  timers[0].fn();   // 触发超时
  assert.equal(timers.length, 0, '超时后清计时器');
  const box = ov.querySelector('.zu-sup-statebox');
  assert.match(box.textContent, /暂时无法获取名单/);
  assert.ok(box.querySelector('.zu-sup-retry'));
  box.querySelector('.zu-sup-retry').click();
  assert.equal(ctx.__reqs.length, 2, '超时后重试重新发请求');
  assert.equal(ctx.__reqs[1].extra && ctx.__reqs[1].extra.force === true, true, '重试发 force:true');
  assert.equal(timers.length, 1, '重试带新的 12s 兜底');
  deliver(ctx, okPayload(mkRows(2)));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 2);
});

/* ---------- 列表规则：折叠/展开/分页/筛选/排序 ---------- */
function expandAndReply(ctx, n) {
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(n)));
  return ov;
}
test('boundaries 9/10: collapsed shows 9; ten rows give 查看全部 10 位, expand all and collapse back', () => {
  const ctx9 = mkEnv();
  const ov9 = expandAndReply(ctx9, 9);
  assert.equal(ov9.querySelectorAll('.zu-sup-person').length, 9);
  assert.equal(ov9.querySelector('.zu-sup-more').hidden, true, '≤9 无展开按钮');
  const ctx = mkEnv();
  const ov = expandAndReply(ctx, 10);
  const more = ov.querySelector('.zu-sup-more');
  assert.equal(more.hidden, false);
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  assert.equal(more.textContent, '查看全部 10 位');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9);
  more.click();
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  assert.equal(more.textContent, '收起名单');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 10, '≤30 展开全显');
  assert.equal(ov.querySelector('.zu-sup-filter').hidden, true, '≤30 无筛选行');
  assert.equal(ov.querySelector('.zu-sup-pager').hidden, true, '≤30 无分页');
  more.click();
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9, '收起回 9 条');
  assert.equal(ov.querySelector('.zu-sup-more').textContent, '查看全部 10 位');
});

test('boundaries 1/30/31: single entry copy, 30 all-shown, 31 gains filter+pager with 24/page', () => {
  const ctx1 = mkEnv();
  const ov1 = expandAndReply(ctx1, 1);
  assert.equal(ov1.querySelector('.zu-sup-count').textContent, '共 1 位支持者');
  assert.equal(ov1.querySelectorAll('.zu-sup-person').length, 1);
  assert.equal(ov1.querySelector('.zu-sup-more').hidden, true);
  const ctx30 = mkEnv();
  const ov30 = expandAndReply(ctx30, 30);
  ov30.querySelector('.zu-sup-more').click();
  assert.equal(ov30.querySelectorAll('.zu-sup-person').length, 30, '30 全显');
  assert.equal(ov30.querySelector('.zu-sup-filter').hidden, true);
  const ctx = mkEnv();
  const ov = expandAndReply(ctx, 31);
  ov.querySelector('.zu-sup-more').click();
  assert.equal(ov.querySelector('.zu-sup-filter').hidden, false, '>30 展开给筛选行');
  const search = ov.querySelector('.zu-sup-search');
  const yearSel = ov.querySelector('.zu-sup-year');
  assert.equal(search.getAttribute('aria-label'), '搜索昵称');
  assert.equal(search.getAttribute('placeholder'), '搜索昵称');
  assert.equal(yearSel.getAttribute('aria-label'), '按年份筛选');
  const opts = yearSel.children.map((o) => o.textContent);
  assert.deepEqual(opts, ['全部年份', '2025', '2024', '2023'], '年份选项降序 + 全部年份');
  const pager = ov.querySelector('.zu-sup-pager');
  assert.equal(pager.hidden, false);
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 24, '每页 24');
  assert.equal(ov.querySelector('.zu-sup-pages').textContent, '1 / 2');
  assert.equal(ov.querySelector('.zu-sup-prev').disabled, true);
  ov.querySelector('.zu-sup-next').click();
  assert.equal(ov.querySelector('.zu-sup-pages').textContent, '2 / 2');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 7, '第二页 7 条');
  assert.equal(ov.querySelector('.zu-sup-next').disabled, true);
  ov.querySelector('.zu-sup-prev').click();
  assert.equal(ov.querySelector('.zu-sup-pages').textContent, '1 / 2');
  /* 展开重置页码：翻到第 2 页 → 收起 → 展开 回第 1 页 */
  ov.querySelector('.zu-sup-next').click();
  ov.querySelector('.zu-sup-more').click();   // 收起
  ov.querySelector('.zu-sup-more').click();   // 再展开
  assert.equal(ov.querySelector('.zu-sup-pages').textContent, '1 / 2', '展开/收起重置页码');
});

test('year filter and search combine; page resets to 0 on filter/search', () => {
  const ctx = mkEnv();
  const ov = expandAndReply(ctx, 31);
  ov.querySelector('.zu-sup-more').click();
  const search = ov.querySelector('.zu-sup-search');
  search.value = '匿名';
  search.dispatch('input');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 1, '匿名行按展示名参与搜索');
  search.value = '';
  search.dispatch('input');   // 清搜索再做年份子步骤（否则查询与年份交集恒空）
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 24, '清搜索回全量第一页');
  ov.querySelector('.zu-sup-next').click();   // page=1
  const yearSel = ov.querySelector('.zu-sup-year');
  yearSel.value = '2024';
  yearSel.dispatch('change');
  assert.equal(ov.querySelector('.zu-sup-pages').textContent, '1 / 1', '筛选重置页码');
  const expected2024 = mkRows(31).filter((r) => r.month === '2024-06').length;
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, expected2024, '匿名行无年份被年份筛掉');
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '共 31 位支持者', '总人数不随筛选变化');
  search.value = 'alice';
  search.dispatch('input');
  const aliceTotal = mkRows(31).filter((r) => !r.anonymous && r.name.toLocaleLowerCase().indexOf('alice') >= 0 && r.month === '2024-06').length;
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, aliceTotal, '搜索按 displayName includes + 年份叠加');
  search.value = 'alice';
  search.dispatch('input');   // 同值不重渲不发
  assert.equal(ctx.__reqs.length, 1);
});

test('no_match (expanded >30, filtered to zero): statebox + 清除筛选 restores and focuses search; total count untouched', () => {
  const ctx = mkEnv();
  const ov = expandAndReply(ctx, 31);
  ov.querySelector('.zu-sup-more').click();
  const search = ov.querySelector('.zu-sup-search');
  search.value = 'zzz-no-such-name';
  search.dispatch('input');
  assert.equal(ov.querySelector('.zu-sup-grid').hidden, true);
  const box = ov.querySelector('.zu-sup-statebox');
  assert.match(box.textContent, /没有匹配的支持者/);
  const clear = box.querySelector('.zu-sup-clear');
  assert.ok(clear, '清除筛选按钮');
  assert.equal(clear.textContent, '清除筛选');
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '共 31 位支持者', '不改变总人数');
  clear.click();
  assert.equal(ov.querySelector('.zu-sup-grid').hidden, false, '回默认视图');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 24, '展开全量第一页');
  assert.equal(search.value, '', 'query 已清');
  assert.equal(ov.querySelector('.zu-sup-year').value, '', 'year 已清');
  assert.equal(ctx.__doc.activeElement, search, '聚焦搜索框');
});

test('sort: month desc, null month last, same month by id asc — and DOM order follows', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const rows = [
    row('u-b', 'Bee', '2025-01'),
    row('u-c', 'Cat', null),
    row('u-a', 'Ant', '2025-01'),
    row('u-d', 'Dog', '2024-12'),
    row('u-e', 'Emu', null)
  ];
  deliver(ctx, okPayload(rows));
  const names = ov.querySelectorAll('.zu-sup-name').map((el) => el.textContent);
  assert.deepEqual(names, ['Ant', 'Bee', 'Dog', 'Cat', 'Emu'], 'month 降序、null 最后、同月 id 升序');
});

test('person cells: anonymous heart avatar, named first grapheme, month format, aria-hidden avatar', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload([
    row('a1', null, null, true),
    row('b2', 'ByteRan', '2024-02'),
    row('c3', '🌟Star', '2023-03')
  ]));
  const people = ov.querySelectorAll('.zu-sup-person');
  assert.equal(people.length, 3, '含匿名行的快照整包可用（name:null 不得整包判坏）');
  /* 排序契约：null month 最后——匿名行（双 null）必须排末位，不按输入顺序找 */
  const anon = people[2];
  const named = people[0];
  const emoji = people[1];
  assert.ok(anon.querySelector('.zu-sup-avatar svg'), '匿名 avatar=heart 图标');
  assert.equal(anon.querySelector('.zu-sup-avatar').getAttribute('aria-hidden'), 'true', '头像容器 aria-hidden（朗读只有名字）');
  assert.equal(anon.querySelector('.zu-sup-name').textContent, '匿名支持者');
  assert.ok(anon.querySelector('.zu-sup-month') === null, '匿名行不显示月份（契约双 null）');
  assert.equal(named.querySelector('.zu-sup-avatar').textContent, 'B', '具名取首字');
  assert.equal(named.querySelector('.zu-sup-name').textContent, 'ByteRan');
  assert.equal(named.querySelector('.zu-sup-name').title, 'ByteRan', 'title=全名');
  assert.equal(named.querySelector('.zu-sup-month').textContent, '2024.02', 'YYYY.MM');
  assert.equal(emoji.querySelector('.zu-sup-avatar').textContent, '🌟', '字素簇首字（Intl.Segmenter）');
  const av = named.querySelector('.zu-sup-avatar');
  assert.ok(av.style['--zu-sup-av-bg'] && av.style['--zu-sup-av-fg'], '头像低饱和双主题内联变量');
});

test('xss: hostile name stays textContent, never parsed into DOM', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const evil = '<img src=x onerror="window.__zuXss=1"><b>bold</b>';
  deliver(ctx, okPayload([row('x1', evil, '2025-01')]));
  const grid = ov.querySelector('.zu-sup-grid');
  assert.equal(grid.querySelectorAll('img').length, 0, '无 img 节点');
  assert.equal(grid.querySelectorAll('b').length, 0, '无 b 节点');
  const name = ov.querySelector('.zu-sup-name');
  assert.equal(name.textContent, evil, '原样文本');
  assert.equal(name.title, evil);
  const av = ov.querySelector('.zu-sup-avatar');
  assert.equal(av.children.length, 0, '具名头像为纯文本首字（不解析标记）');
  assert.equal(av.textContent, '<', '首字符取自 name 且走 textContent（安全）');
});

/* ---------- 关闭/还焦/生命周期 ---------- */
test('close paths (Esc / ✕ / overlay mousedown) restore focus to the bottom-bar entry', () => {
  const ctx = mkEnv();
  let ov = ctx.open();
  closeByEsc(ctx);
  assert.equal(ctx.mpModal, null);
  assert.equal(ov.isConnected, false);
  assert.equal(ctx.__doc.activeElement, ctx.__supBtn, 'Esc 还焦底栏按钮');
  assert.ok(ctx.__doc.keydownRemoved.length >= 2, 'Esc 与 Tab trap 摘除');
  ov = ctx.open();
  deliver(ctx, okPayload(mkRows(3)));
  ov.querySelector('.zu-mp-close').click();
  assert.equal(ctx.mpModal, null);
  assert.equal(ctx.__doc.activeElement, ctx.__supBtn, '✕ 还焦');
  ov = ctx.open();
  ov.dispatch('mousedown', { target: ov });
  assert.equal(ctx.mpModal, null, '遮罩关闭');
  assert.equal(ctx.__doc.activeElement, ctx.__supBtn);
});

test('late reply after close: no mutation, no throw; stale callback after reopen is ignored by requestSeq 守卫', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const req = lastReq(ctx);
  const staleCb = ctx.pluginRequestCallbacks[req.id];
  closeByEsc(ctx);
  assert.equal(ctx.mpModal, null);
  assert.equal(ctx.pluginRequestCallbacks[req.id], undefined, '清理摘除回调');
  staleCb(okPayload(mkRows(3)));   // 迟到回包：不得抛错、不得改 DOM
  assert.equal(ctx.__doc.body.querySelectorAll('.zu-sup-ov').length, 0);
  const ov2 = ctx.openSupportersModal();   // 重开：新代际
  assert.equal(ctx.__reqs.length, 2);
  staleCb(okPayload(mkRows(99)));   // 旧回调在新会话里也不生效
  assert.match(ov2.querySelector('.zu-sup-statebox').textContent, /正在读取名单…/, '迟到回包不更新旧/新 DOM');
  deliver(ctx, okPayload(mkRows(3)));
  assert.equal(ov2.querySelectorAll('.zu-sup-person').length, 3);
});

test('theme flip: re-render keeps expanded/query state with zero new requests and flips avatar palette', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(31)));
  ov.querySelector('.zu-sup-more').click();
  const search = ov.querySelector('.zu-sup-search');
  search.value = 'alice-';
  search.dispatch('input');
  const beforeCount = ov.querySelectorAll('.zu-sup-person').length;
  const avBefore = ov.querySelector('.zu-sup-avatar').style['--zu-sup-av-bg'];
  const reqCount = ctx.__reqs.length;
  ctx.themeDark = false;
  ctx.mpModalThemeSync(true);   // 宿主语义：lite=true=浅色（壳 toggle("zu-light", lite)）
  assert.ok(ov.classList.contains('zu-light'), '壳 zu-light 同步');
  assert.equal(ctx.__reqs.length, reqCount, '主题重渲零新请求');
  assert.equal(search.value, 'alice-', '查询态保持');
  assert.equal(ov.querySelector('.zu-sup-more').getAttribute('aria-expanded'), 'true', '展开态保持');
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, beforeCount, '过滤结果一致');
  assert.notEqual(ov.querySelector('.zu-sup-avatar').style['--zu-sup-av-bg'], avBefore, '头像双主题换挡');
});

test('tab trap covers input and select (button, input, select)', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(31)));
  ov.querySelector('.zu-sup-more').click();
  const trap = ctx.__doc.keydownCaps[1];   // 第二个捕获监听 = sup tabTrap
  assert.match(supSource, /querySelectorAll\("button, input, select"\)/, 'trap 选择器必须含 input/select（名单视图有输入框与下拉）');
  const tab = (shift) => ({ key: 'Tab', prevented: false, preventDefault() { this.prevented = true; }, shiftKey: !!shift, stopPropagation() {} });
  const close = ov.querySelector('.zu-mp-close');
  const cta = ov.querySelector('.zu-sup-cta');
  /* 末位回绕首位 / 首位回绕末位（边界循环即 trap 的职责；中间序由浏览器原生 Tab 接管） */
  cta.focus();
  const e1 = tab(false);
  trap(e1);
  assert.ok(e1.prevented);
  assert.equal(ctx.__doc.activeElement, close, 'Tab 从末位（CTA）回绕到首位（关闭钮）');
  close.focus();
  const e2 = tab(true);
  trap(e2);
  assert.ok(e2.prevented);
  assert.equal(ctx.__doc.activeElement, cta, 'Shift+Tab 从首位回绕到末位');
  /* 焦点在弹窗外（底栏入口）：首个 Tab 拉回弹窗首位 */
  ctx.__supBtn.focus();
  const e3 = tab(false);
  trap(e3);
  assert.equal(ctx.__doc.activeElement, close, '弹窗外焦点拉回循环集合');
});

/* ---------- 链路状态：sup ⇄ contact 单层互切 ---------- */
test('chain: sup → contact (CTA) keeps query state; contact → sup (restore) re-requests non-force and restores; closing the chain resets', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(31)));
  ov.querySelector('.zu-sup-more').click();
  ov.querySelector('.zu-sup-next').click();   // page=1
  assert.equal(ov.querySelector('.zu-sup-pages').textContent, '2 / 2');
  ov.querySelector('.zu-sup-cta').click();   // 我也想支持项目 → 单层切往二维码弹窗
  assert.ok(ctx.mpModal.classList.contains('zu-cs-ov'), '单层切换：当前是二维码弹窗');
  assert.equal(ctx.__doc.body.querySelectorAll('.zu-mp-ov').length, 1, '同一时刻只有一层弹窗');
  const supnav = ctx.mpModal.querySelector('.zu-cs-supnav-btn');
  assert.ok(supnav, '二维码弹窗有名单导航按钮');
  supnav.click();
  const ov2 = ctx.mpModal;
  assert.ok(ov2.classList.contains('zu-sup-ov'), '导航回名单弹窗');
  assert.equal(ctx.__reqs.length, 2, 'restore 重新发非 force 请求');
  assert.equal(ctx.__reqs[1].extra && ctx.__reqs[1].extra.force === false, true, 'restore 重发非 force');
  deliver(ctx, okPayload(mkRows(31)));
  assert.equal(ov2.querySelector('.zu-sup-more').getAttribute('aria-expanded'), 'true', '展开态恢复');
  assert.equal(ov2.querySelector('.zu-sup-pages').textContent, '2 / 2', '页码恢复');
  assert.ok(ov2.querySelector('.zu-sup-filter').hidden === false, '筛选行恢复');
  /* 整条链路关闭 → 重开默认折叠 */
  closeByEsc(ctx);
  assert.equal(ctx.mpModal, null);
  const ov3 = ctx.open();
  assert.equal(ctx.__reqs.length, 3);
  deliver(ctx, okPayload(mkRows(31)));
  assert.equal(ov3.querySelector('.zu-sup-more').getAttribute('aria-expanded'), 'false', '链路关闭后重开默认折叠');
  assert.equal(ov3.querySelector('.zu-sup-filter').hidden, true, '查询态不复活');
  assert.equal(ov3.querySelector('.zu-sup-pager').hidden, true);
});

test('CTA and supnav: both directions are single-layer switches and never send supporters requests from the contact modal', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(3)));
  const reqsAfterSup = ctx.__reqs.length;
  ov.querySelector('.zu-sup-cta').click();
  assert.ok(ctx.mpModal.classList.contains('zu-cs-ov'));
  assert.equal(ctx.__reqs.length, reqsAfterSup, '切往 contact 不发名单请求');
  /* 二维码资产零改动：两张卡照常渲染 */
  assert.equal(ctx.mpModal.querySelectorAll('[data-zu-cs-box]').length, 2);
  ctx.mpModal.querySelector('.zu-cs-supnav-btn').click();
  assert.ok(ctx.mpModal.classList.contains('zu-sup-ov'), '回切名单');
  assert.equal(ctx.__reqs.length, reqsAfterSup + 1, '回切重新请求（restore 路径）');
});

test('english locale: count/status/expand/error copy is bilingual inline', () => {
  const ctx = mkEnv({ lang: 'en' });
  const ov = ctx.open();
  assert.match(ov.querySelector('.zu-mp-title').textContent, /^Supporters$/);
  deliver(ctx, okPayload(mkRows(3)));
  assert.equal(ov.querySelector('.zu-sup-count').textContent, '3 supporters');
  assert.ok(ov.querySelector('.zu-sup-status').hidden === true, 'no updated-date row');
  assert.match(ov.querySelector('.zu-sup-hero-sub').textContent, /never lonely/);
  ov.querySelector('.zu-sup-refresh').click();
  assert.match(ov.querySelector('.zu-sup-status').textContent, /Refreshing · keeping the current list…/);
  deliver(ctx, okPayload(mkRows(10)));
  const more = ov.querySelector('.zu-sup-more');
  assert.equal(more.textContent, 'View all 10 supporters');
  more.click();
  assert.equal(more.textContent, 'Collapse list');
  ov.querySelector('.zu-sup-refresh').click();
  deliver(ctx, { ok: false, status: 'error', reason: 'x', data: null });
  const box = ov.querySelector('.zu-sup-statebox');
  assert.match(box.textContent, /Unable to load supporters/);
  assert.match(box.textContent, /Please try again later\./);
  assert.equal(box.querySelector('.zu-sup-retry').textContent, 'Retry');
});

test('A8-P1 regression: failed refresh (error/rate_limited) with cached data keeps the list as stale-shaped', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(9)));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9, '前置：正常名单在列');
  // 刷新（force）→ 主进程节流/失败但带缓存回包：名单必须保留并转 stale 式，不得打成错误盒
  ov.querySelector('.zu-sup-refresh').dispatch('click');
  deliver(ctx, { ok: false, status: 'error', data: okPayload(mkRows(9)).data, reason: 'rate_limited', retryAfterMs: 9000 });
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 9, '失败带缓存：名单保留（A8-P1）');
  assert.match(ov.querySelector('.zu-sup-status').textContent, /离线缓存 · 最近检查 /, '状态行转离线缓存');
  assert.ok(ov.querySelector('.zu-sup-statebox').hidden === true, '不得出现错误盒');
  // 无任何数据的失败仍走错误盒
  const ctx2 = mkEnv();
  const ov2 = ctx2.open();
  deliver(ctx2, { ok: false, status: 'error', data: null, reason: 'timeout' });
  assert.equal(ov2.querySelectorAll('.zu-sup-person').length, 0);
  assert.match(ov2.querySelector('.zu-sup-statebox').textContent, /暂时无法获取名单/);
});

test('A8-P1 regression: mobile remote page renders no entry points (mobileMode gate)', () => {
  const ctx = mkEnv({ mobile: true });
  // 底栏按钮：06 分片源契约（mobileMode 条件包裹）
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  assert.ok(/typeof mobileMode !== "undefined" && mobileMode\) \? "" : '<button type="button" class="zu-settings-supporters">/.test(s06),
    '底栏 supporters 按钮必须有 mobileMode 门');
  assert.ok(/mobileMode\) \? "" : '<div class="zu-cs-supnav">/.test(readOverlayPart('09-instance-settings-and-notes.js')),
    'contact 弹窗 supnav 行必须有 mobileMode 门');
  // 行为：移动上下文打开 contact 弹窗 → 无 supnav；桌面上下文 → 有
  const csMobile = ctx.openContactSupportModal();
  assert.ok(csMobile.querySelector('.zu-cs-supnav') === null, '移动端 contact 弹窗无名单入口');
  ctx.cleanupMpModal();
  const ctx2 = mkEnv();
  const csDesk = ctx2.openContactSupportModal();
  assert.ok(csDesk.querySelector('.zu-cs-supnav'), '桌面 contact 弹窗有名单入口');
});

test('A8-P2 regression: REFRESHING keeps the count line visible (old layout preserved)', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, okPayload(mkRows(9)));
  const countBefore = ov.querySelector('.zu-sup-count').textContent;
  const countDuring = () => ov.querySelector('.zu-sup-count').textContent;
  ov.querySelector('.zu-sup-refresh').dispatch('click');
  assert.ok(ov.querySelector('.zu-sup-count').hidden === false, '刷新中人数保持可见');
  assert.ok(countDuring() === countBefore, '人数不变');
});


test('avatars: whitelisted URL renders img over initial letter, foreign host dropped, error falls back', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, { ok: true, status: 'ready', stale: false, checkedAt: '2025-12-01T00:00:00Z', data: { schemaVersion: 1, revision: 2, updatedAt: '2025-12-01T00:00:00Z', supporters: [
    { id: 'av1', anonymous: false, name: '有头像', month: null, avatar: 'https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/assets/growlr.webp' },
    { id: 'av2', anonymous: false, name: '坏头像', month: null, avatar: 'https://evil.example/x.webp' },
    { id: 'av3', anonymous: false, name: '无头像', month: null }
  ] } });
  const people = ov.querySelectorAll('.zu-sup-person');
  const withAv = people[0], badAv = people[1], noAv = people[2];
  assert.ok(withAv.querySelector('.zu-sup-avatar-img'), '白名单头像渲染 img');
  assert.equal(withAv.querySelector('.zu-sup-avatar-img').src, 'https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/assets/growlr.webp');
  assert.ok(withAv.querySelector('.zu-sup-avatar').textContent.length > 0, '首字先渲染（img 加载前的占位）');
  assert.ok(badAv.querySelector('.zu-sup-avatar-img') === null, '非白名单头像渲染端兜底丢弃');
  assert.equal(noAv.querySelector('.zu-sup-avatar').textContent, '无', '无头像保持首字');
  withAv.querySelector('.zu-sup-avatar-img').dispatch('error');
  assert.ok(withAv.querySelector('.zu-sup-avatar-img') === null, '加载失败回退首字');
});

test('month with day renders YYYY.MM.DD (v691 user request)', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  deliver(ctx, { ok: true, status: 'ready', stale: false, checkedAt: '2025-12-01T00:00:00Z', data: { schemaVersion: 1, revision: 7, updatedAt: '2025-12-01T00:00:00Z', supporters: [
    { id: 'd1', anonymous: false, name: '带日', month: '2025-12-08' },
    { id: 'd2', anonymous: false, name: '只月', month: '2025-01' }
  ] } });
  const months = [...ov.querySelectorAll('.zu-sup-month')].map((m) => m.textContent);
  assert.deepEqual(months, ['2025.12.08', '2025.01'], '带日显示 YYYY.MM.DD、只月保持 YYYY.MM');
});


test('v698: reopening renders the last good list instantly with a refreshing hint, then updates in place', () => {
  const ctx = mkEnv();
  const ov1 = ctx.open();
  deliver(ctx, okPayload(mkRows(3)));
  assert.equal(ov1.querySelectorAll('.zu-sup-person').length, 3);
  ctx.cleanupMpModal();
  assert.ok(!ctx.mpModal, '首弹窗已关');
  // 第二次打开：无需回包即应有上次名单（v698 stale-while-revalidate）
  const ov2 = ctx.open();
  const personsBefore = ov2.querySelectorAll('.zu-sup-person').length;
  assert.equal(personsBefore, 3, '打开瞬间即渲染上次名单（无 loading 空窗）');
  assert.ok(ov2.querySelector('.zu-sup-status').textContent.indexOf('正在刷新') >= 0, '状态行提示刷新中');
  assert.equal((ov2.querySelector('.zu-sup-count')||{}).textContent, '共 3 位支持者', '人数照常显示');
  // 回包新数据原位更新
  deliver(ctx, okPayload(mkRows(5)));
  assert.equal(ov2.querySelectorAll('.zu-sup-person').length, 5, '回包后原位更新');
  assert.ok(ov2.querySelector('.zu-sup-status').textContent.indexOf('正在刷新') < 0, '刷新提示消失');
});

test('v698: first-ever open still goes through loading (no last good yet)', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const statebox = ov.querySelector('.zu-sup-statebox');
  assert.equal(statebox.hidden, false, '首开无缓存走 loading 提示');
  assert.match(statebox.textContent, /正在读取名单/);
  deliver(ctx, okPayload(mkRows(2)));
  assert.equal(ov.querySelectorAll('.zu-sup-person').length, 2);
});
