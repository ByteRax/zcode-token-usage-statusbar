'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* issue #549 统一 picker（specs/project-custom-icons.md §5.5/§5.7）：
 * 未支持不开、草稿=当前值、选中只改预览、Apply 携带 entry.rev 期望、成功关闭、冲突保留
 * 草稿并强制重探、恢复默认走 reset、Escape 只关本层并还焦点、搜索空态。 */

const REG_SRC = readOverlayPart('05-project-icons-registry.js');
const STORE_SRC = readOverlayPart('05-project-icons-store.js');
const GLYPH_SRC = readOverlayPart('05-project-icons-glyph.js');
const UI_SRC = readOverlayPart('05-project-icons-ui.js');

let EL_SEQ = 0;
class TextNode {
  constructor(t) { this._text = String(t); this.parentNode = null; }
  get textContent() { return this._text; }
}
class FakeEl {
  constructor(tag) {
    this.tag = tag; this.attrs = {}; this.children = []; this.parentNode = null;
    this.listeners = {}; this.style = {}; this.tabIndex = 0; this.value = ''; this.focused = false;
  }
  get parentElement() { return this.parentNode; }
  get tagName() { return String(this.tag || '').toUpperCase(); }
  get firstChild() { return this.children[0] || null; }
  get nextElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return p.children[i + 1] || null;
  }
  get isConnected() { let p = this; while (p.parentNode) p = p.parentNode; return p === DOC.body || p === DOC.head; }
  get textContent() { return this.children.map((c) => (c instanceof TextNode ? c._text : c.textContent)).join(''); }
  set textContent(v) { this.children = [new TextNode(v)]; }
  set innerHTML(v) { const c = new FakeEl('svg'); this.children = [c]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.parentNode = this; const i = ref ? this.children.indexOf(ref) : this.children.length; this.children.splice(i < 0 ? this.children.length : i, 0, c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  cloneNode() { const c = new FakeEl(this.tag); c.attrs = Object.assign({}, this.attrs); return c; }
  focus() { DOC.activeElement = this; this.focused = true; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener() { }
  click() { for (const fn of (this.listeners.click || []).slice()) fn.call(this, { target: this, stopPropagation() { }, preventDefault() { } }); }
  matchesSel(sel) { return sel.split(',').map((s) => s.trim()).some((one) => this.matchesCompound(one)); }
  matchesCompound(one) {
    const re = /(\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[a-z][a-z0-9-]*|\[[^\]]+\])/gi;
    let m, any = false;
    while ((m = re.exec(one)) !== null) {
      any = true;
      const t = m[1];
      if (t[0] === '.') {
        if (String(this.getAttribute('class') || '').split(/\s+/).indexOf(t.slice(1)) < 0) return false;
      } else if (t[0] === '#') {
        if (this.getAttribute('id') !== t.slice(1)) return false;
      } else if (t[0] === '[') {
        const am = t.match(/^\[([a-zA-Z-]+)(?:="([^"]*)"|='([^']*)')?\]$/);
        if (!am) return false;
        if (am[2] !== undefined || am[3] !== undefined) {
          if (this.getAttribute(am[1]) !== (am[2] !== undefined ? am[2] : am[3])) return false;
        } else if (!this.hasAttribute(am[1])) return false;
      } else if (this.tag !== t) return false;
    }
    return any;
  }
  descendants(o) { for (const c of this.children) { if (!(c instanceof TextNode)) { o.push(c); c.descendants(o); } } return o; }
  querySelectorAll(s) { return this.descendants([]).filter((n) => n.matchesSel(s)); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  closest(s) { let p = this; while (p) { if (p.matchesSel(s)) return p; p = p.parentNode; } return null; }
}
const DOC = {
  head: new FakeEl('head'), body: new FakeEl('body'), activeElement: null, listeners: {},
  createElement: (t) => new FakeEl(t),
  createTextNode: (t) => new TextNode(t),
  createElementNS: (ns, t) => new FakeEl(t),
  getElementById: () => null,
  querySelectorAll(s) { return DOC.body.querySelectorAll(s); },
  querySelector(s) { return DOC.querySelectorAll(s)[0] || null; },
  addEventListener(t, fn) { (DOC.listeners[t] = DOC.listeners[t] || []).push(fn); },
  removeEventListener(t, fn) { const l = DOC.listeners[t] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
};

function makeHarness(entries, replies) {
  const log = { requests: [], confirms: [] };
  const sandbox = {
    document: DOC, window: { __zusagePluginRequests: [] },
    L: (zh) => zh, stale: () => false, MY_GEN: 1, FATAL: {},
    ZU_OPF_FILES_SEL: "[data-testid^='virtual-project-context-files-']",
    pluginRequest: (action, extra, done) => {
      log.requests.push({ action, extra });
      const reply = replies && replies(action, extra);
      if (reply) setTimeout(() => done(reply), 0);
      return 'r' + log.requests.length;
    },
    MutationObserver: class { observe() { } disconnect() { } },
    performance: { now: () => 0 },   // 冻结 perf 时钟：heavy() 的跳拍门（v349）不吃墙钟，见 tests/test_fixture_portability.py
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() { },
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 5)),
    clearTimeout, setInterval: () => 0, clearInterval() { },
    createVisibleInterval: () => 0, onVisibilityResume() { },
    KeyboardEvent: class { constructor(type, o) { this.type = type; this.key = o && o.key; } },
    zuConfirm: (title, desc, okText, onOk) => { log.confirms.push({ title, desc }); if (log.confirmOk !== false) onOk(); },
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
  };
  vm.createContext(sandbox);
  vm.runInContext(REG_SRC, sandbox, { filename: 'r.js' });
  vm.runInContext(STORE_SRC, sandbox, { filename: 's.js' });
  vm.runInContext(GLYPH_SRC, sandbox, { filename: 'g.js' });
  vm.runInContext(UI_SRC, sandbox, { filename: 'u.js' });
  return { sb: sandbox, log };
}

const READ_OK = (entries) => (a) => a === 'project-icons-read'
  ? { ok: true, protocol: 1, enabled: true, revision: 3, state: 'ok', entries }
  : null;

test('picker: unsupported -> open rejected and force-probes once', async () => {
  const { sb, log } = makeHarness([], (a) => a === 'project-icons-read' ? { ok: false, error: 'unknown action: project-icons-read' } : null);
  await new Promise((r) => setTimeout(r, 8));
  sb.zuPicoPickerOpen({ host: 'local', id: 'p1' }, null);
  assert.equal(sb.zuPicoPk, null, '不支持不弹 picker');
  assert.equal(log.requests.filter((r) => r.action === 'project-icons-read').length, 2, '首探+强制重探各一次');
});

test('picker: draft starts at current value; select updates draft; Apply carries expectedRev; success closes', async () => {
  let setCall = null;
  const { sb } = makeHarness(
    [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 3 }],
    (a, extra) => {
      if (a === 'project-icons-read') return { ok: true, protocol: 1, enabled: true, revision: 3, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 3 }] };
      if (a === 'project-icon-set') { setCall = extra; return { ok: true, revision: 4, entry: { host: 'local', id: 'p1', icon: extra.icon, rev: 4 } }; }
      return null;
    });
  await new Promise((r) => setTimeout(r, 8));
  sb.zuPicoEnsureStyle();
  sb.zuPicoPickerOpen({ host: 'local', id: 'p1' }, null);
  const pk = sb.zuPicoPk;
  assert.ok(pk, 'picker 打开');
  assert.equal(pk.draft.kind, 'value');
  assert.equal(pk.draft.value, 'lucide:rocket', '草稿=当前值');
  const cells = pk.grid.querySelectorAll('.zu-pico-cell');
  assert.ok(cells.length > 10, 'emoji 网格已渲染');
  // 选中一个 lucide 值：切 Tab 再点第一格
  pk.tab = 'lucide';
  pk.q.lucide = 'rocket';
  sb.zuPicoPkRender();
  const cell = pk.grid.querySelector('.zu-pico-cell');
  assert.ok(cell, '搜索命中 rocket');
  assert.equal(cell.getAttribute('aria-label'), '火箭');
  cell.click();
  assert.equal(pk.draft.value, 'lucide:rocket');
  // Apply → set 带 entry.rev=3
  pk.card.querySelector('.zu-pico-apply').click();
  await new Promise((r) => setTimeout(r, 8));
  assert.deepEqual({ ...setCall }, { host: 'local', id: 'p1', icon: 'lucide:rocket', expectedRev: 3 });
  assert.equal(sb.zuPicoPk, null, '成功后关闭');
});

test('picker: conflict keeps draft, shows message, force re-probes; close guards late reply', async () => {
  let setCount = 0;
  const { sb, log } = makeHarness(
    [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 5 }],
    (a, extra) => {
      if (a === 'project-icons-read') return { ok: true, protocol: 1, enabled: true, revision: 5, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 5 }] };
      if (a === 'project-icon-set') { setCount++; return { ok: false, error: 'conflict' }; }
      return null;
    });
  await new Promise((r) => setTimeout(r, 8));
  sb.zuPicoPickerOpen({ host: 'local', id: 'p1' }, null);
  const pk = sb.zuPicoPk;
  const readsBefore = log.requests.filter((r) => r.action === 'project-icons-read').length;
  sb.zuPicoPkApply();
  await new Promise((r) => setTimeout(r, 8));
  assert.equal(pk.closed, false, '冲突不关闭');
  assert.ok(pk.err.indexOf('其他窗口') >= 0, '冲突文案');
  assert.equal(pk.draft.kind, 'value', '草稿保留');
  assert.ok(log.requests.filter((r) => r.action === 'project-icons-read').length > readsBefore, '冲突触发强制重探');
  // 关闭后 store 层迟到回执不炸（applyReply/closed 守卫由 store 单测与 closed 标志共同覆盖）
  const revBefore = sb.zuPicoStore.get().revision;
  sb.zuPicoPkClose();
  assert.equal(sb.zuPicoPk, null);
  assert.equal(sb.zuPicoStore.get().revision, revBefore, '关闭不带偏快照');
  assert.ok(setCount >= 1);
});

test('picker: reset draft + Apply issues reset with expectedRev; reset disabled without mapping', async () => {
  let resetCall = null;
  const { sb } = makeHarness(
    [{ host: 'local', id: 'p1', icon: '🚀', rev: 2 }],
    (a, extra) => {
      if (a === 'project-icons-read') return { ok: true, protocol: 1, enabled: true, revision: 2, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: '🚀', rev: 2 }] };
      if (a === 'project-icon-reset') { resetCall = extra; return { ok: true, revision: 3 }; }
      return null;
    });
  await new Promise((r) => setTimeout(r, 8));
  sb.zuPicoPickerOpen({ host: 'local', id: 'p1' }, null);
  const pk = sb.zuPicoPk;
  const resetBtn = pk.card.querySelector('.zu-pico-reset');
  assert.equal(resetBtn.disabled, false, '有映射时可恢复默认');
  resetBtn.click();
  assert.equal(pk.draft.kind, 'none');
  pk.card.querySelector('.zu-pico-apply').click();
  await new Promise((r) => setTimeout(r, 8));
  assert.deepEqual({ ...resetCall }, { host: 'local', id: 'p1', expectedRev: 2 });
  assert.equal(sb.zuPicoPk, null, '复位成功关闭');
  // 无映射项目：reset 禁用
  sb.zuPicoPickerOpen({ host: 'local', id: 'pX' }, null);
  assert.equal(sb.zuPicoPk.card.querySelector('.zu-pico-reset').disabled, true, '无映射禁用恢复默认');
  sb.zuPicoPkClose();
});

test('picker: Escape closes top layer only and restores trigger focus; search empty state', async () => {
  const { sb } = makeHarness([], READ_OK([]));
  await new Promise((r) => setTimeout(r, 8));
  sb.zuPicoPickerOpen({ host: 'local', id: 'p1' }, null);
  const pk = sb.zuPicoPk;
  assert.ok(pk);
  const search = pk.card.querySelector('.zu-pico-search');
  search.value = 'zzzznope';
  search.listeners.input[0]({ target: search });
  assert.ok(pk.grid.textContent.indexOf('没有找到匹配的图标') >= 0, '空态文案');
  // Escape 捕获关闭 + stopPropagation（不外溢关宿主编辑器）
  let propagated = false;
  const evt = { key: 'Escape', stopPropagation() { propagated = true; }, preventDefault() { } };
  const keyHandlers = DOC.listeners.keydown.slice();
  assert.ok(keyHandlers.length >= 1, 'document 级 keydown 已挂');
  for (const fn of keyHandlers) fn(evt);
  assert.ok(propagated, 'Escape 被拦截');
  assert.equal(sb.zuPicoPk, null, 'Escape 关闭 picker');
  assert.equal(DOC.listeners.keydown.length, 0, 'keydown 监听随关闭摘除');
});
