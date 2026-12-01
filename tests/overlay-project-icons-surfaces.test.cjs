'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* issue #549 字形应用与 UI 注入（specs/project-custom-icons.md §5.2–§5.4）：
 * 侧栏/管理行/Composer 项的字形应用（相邻插入+可逆隐藏+签名幂等）、远程/无身份/非法值还原、
 * 菜单项注入（本地+映射条件、幂等、克隆剥身份属性）、编辑弹窗按钮（身份绑定窗口、失败不出）。
 * 极小 DOM 桩只实现分片用到的面（选择器=逗号分隔的 [attr]/[attr="v"]/[attr^='v']/tag 复合）。 */

const REG_SRC = readOverlayPart('05-project-icons-registry.js');
const STORE_SRC = readOverlayPart('05-project-icons-store.js');
const GLYPH_SRC = readOverlayPart('05-project-icons-glyph.js');
const UI_SRC = readOverlayPart('05-project-icons-ui.js');

/* —— 极小 DOM 桩 —— */
let EL_SEQ = 0;
class TextNode {
  constructor(t) { this.id = ++EL_SEQ; this._text = String(t); this.parentNode = null; }
  get textContent() { return this._text; }
}
class FakeEl {
  constructor(tag) {
    this.id = ++EL_SEQ;
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.style = {};
    this.tabIndex = 0;
    this.value = '';
    this.disposed = false;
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
  get isConnected() {
    let p = this;
    while (p.parentNode) p = p.parentNode;
    return p === DOC.documentElement || p === DOC.body || p === DOC.head;
  }
  get textContent() {
    return this.children.map((c) => (c instanceof TextNode ? c._text : c.textContent)).join('');
  }
  set textContent(v) { this.children = [new TextNode(v)]; }
  set innerHTML(v) { const c = new FakeEl('svg'); c._html = v; this.children = [c]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(i < 0 ? this.children.length : i, 0, c);
    return c;
  }
  insertAdjacentElement(pos, c) {
    const p = this.parentNode;
    if (pos === 'afterend') {
      const i = p.children.indexOf(this);
      p.children.splice(i + 1, 0, c);
      c.parentNode = p;
    }
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  cloneNode() {
    const c = new FakeEl(this.tag);
    c.attrs = Object.assign({}, this.attrs);
    c.children = this.children.map((ch) => (ch instanceof TextNode ? new TextNode(ch._text) : ch.cloneNode()));
    for (const k of c.children) k.parentNode = c;
    return c;
  }
  focus() { DOC.activeElement = this; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) {
    const l = this.listeners[type] || [];
    const i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  }
  dispatch(evt) {
    evt.target = evt.target || this;
    for (const fn of (this.listeners[evt.type] || []).slice()) fn.call(this, evt);
    return true;
  }
  /* 选择器匹配：支持逗号分隔；单元=[tag] / [attr] / [attr="v"] / [attr^='v']，可空格连写（AND） */
  matchesSel(sel) {
    return sel.split(',').map((s) => s.trim()).some((one) => this.matchesCompound(one));
  }
  matchesCompound(one) {
    const re = /(\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[a-z][a-z0-9-]*|\[[^\]]+\])/gi;
    let m;
    let any = false;
    while ((m = re.exec(one)) !== null) {
      any = true;
      const tok = m[1];
      if (tok[0] === '.') {
        const cls = String(this.getAttribute('class') || '').split(/\s+/);
        if (cls.indexOf(tok.slice(1)) < 0) return false;
      } else if (tok[0] === '#') {
        if (this.getAttribute('id') !== tok.slice(1)) return false;
      } else if (tok[0] === '[') {
        const am = tok.match(/^\[([a-zA-Z-]+)(?:="([^"]*)"|='([^']*)'|\^="([^"]*)"|\^='([^']*)')?\]$/);
        if (!am) return false;
        const name = am[1];
        if (am[2] !== undefined || am[3] !== undefined) {
          if (this.getAttribute(name) !== (am[2] !== undefined ? am[2] : am[3])) return false;
        } else if (am[4] !== undefined || am[5] !== undefined) {
          const v = this.getAttribute(name);
          const pre = am[4] !== undefined ? am[4] : am[5];
          if (!v || v.indexOf(pre) !== 0) return false;
        } else if (!this.hasAttribute(name)) return false;
      } else if (this.tag !== tok) return false;
    }
    return any;
  }
  descendants(out) {
    for (const c of this.children) {
      if (!(c instanceof TextNode)) {
        out.push(c);
        c.descendants(out);
      }
    }
    return out;
  }
  querySelectorAll(sel) { return this.descendants([]).filter((n) => n.matchesSel(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    let p = this;
    while (p) {
      if (p.matchesSel(sel)) return p;
      p = p.parentNode;
    }
    return null;
  }
}

/* —— 文档桩 —— */
const DOC = {
  documentElement: new FakeEl('html'),
  head: null,
  body: null,
  activeElement: null,
  listeners: {},
  createElement(tag) { return new FakeEl(tag); },
  createTextNode(t) { return new TextNode(t); },
  createElementNS(ns, tag) { const e = new FakeEl(tag); e.ns = ns; return e; },
  getElementById(id) { return DOC.getElementByIdDirect(id); },
  getElementByIdDirect(id) {
    for (const root of [DOC.head, DOC.body]) {
      if (!root) continue;
      const hit = root.descendants([]).find((n) => n.attrs.id === id);
      if (hit) return hit;
    }
    return null;
  },
  querySelectorAll(sel) { return DOC.body ? DOC.body.querySelectorAll(sel) : []; },
  querySelector(sel) { const r = DOC.querySelectorAll(sel); return r[0] || null; },
  addEventListener(t, fn) { (DOC.listeners[t] = DOC.listeners[t] || []).push(fn); },
  removeEventListener(t, fn) {
    const l = DOC.listeners[t] || [];
    const i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  },
};
DOC.head = new FakeEl('head');
DOC.body = new FakeEl('body');
DOC.documentElement.appendChild(DOC.head);
DOC.documentElement.appendChild(DOC.body);

function evalShards(storeState) {
  storeState.visResume = storeState.visResume || [];
  const sandbox = {
    document: DOC,
    window: { __zusagePluginRequests: [], __zusageMobileMode: storeState.mobile === true },
    L: (zh) => zh,
    stale: () => false,
    MY_GEN: 1,
    FATAL: {},
    ZU_OPF_FILES_SEL: "[data-testid^='virtual-project-context-files-']",
    pluginRequest: (action, extra, done) => {
      if (storeState.reply) setTimeout(() => done(storeState.reply(action)), 0);
      return 'r' + Math.random();
    },
    MutationObserver: class { observe() { } disconnect() { } },
    performance: { now: () => 0 },   // 冻结 perf 时钟：heavy() 的跳拍门（v349）不吃墙钟，见 tests/test_fixture_portability.py
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => { },
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 5)),
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => { },
    createVisibleInterval: () => 0,
    onVisibilityResume: (fn) => { if (!storeState.visResume.includes(fn)) storeState.visResume.push(fn); },   // 与 00 分片同契约：按 fn 身份去重
    KeyboardEvent: class { constructor(type, opts) { this.type = type; this.key = opts && opts.key; } },
    zuConfirm: (title, desc, okText, onOk) => { storeState.confirms.push({ title, desc, okText }); if (storeState.confirmOk) onOk(); },
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
  };
  vm.createContext(sandbox);
  vm.runInContext(REG_SRC, sandbox, { filename: 'registry.js' });
  vm.runInContext(STORE_SRC, sandbox, { filename: 'store.js' });
  vm.runInContext(GLYPH_SRC, sandbox, { filename: 'glyph.js' });
  vm.runInContext(UI_SRC, sandbox, { filename: 'ui.js' });
  return sandbox;
}

function sidebarRow(host, id, withIcon) {
  const section = new FakeEl('section');
  section.setAttribute('data-project-id', id);
  section.setAttribute('data-project-host', host);
  section.setAttribute('data-project-name', 'proj-' + id);
  const content = new FakeEl('div');
  content.setAttribute('data-testid', 'virtual-project-row');
  const iconWrap = new FakeEl('span');
  if (withIcon !== false) {
    const svg = new FakeEl('svg');
    iconWrap.appendChild(svg);
  }
  const toggle = new FakeEl('button');
  toggle.setAttribute('data-testid', 'virtual-project-toggle');
  content.appendChild(iconWrap);
  content.appendChild(toggle);
  section.appendChild(content);
  DOC.body.appendChild(section);
  return { section, content, iconWrap, toggle };
}

test('glyph: apply on local mapped row — native hidden, glyph adjacent, signature idempotent', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 1 }] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));   // 探测回执异步到达后再对账
  const row = sidebarRow('local', 'p1');
  sb.zuPicoReconcileAll();
  const nat = row.content.querySelector('[data-zusage-pico-native]');
  assert.ok(nat, '原生图标容器已标记');
  assert.equal(nat.style.display, 'none', '原生图标隐藏');
  const glyph = row.content.querySelector('[data-zusage-pico-glyph]');
  assert.ok(glyph, '自有字形已插入');
  assert.equal(glyph.attrs.class, 'zu-pico-svg');
  assert.equal(glyph.attrs.viewBox, '0 0 24 24');
  // 同签名不重写：再对账一次，glyph 节点身份不变
  const before = row.content.querySelector('[data-zusage-pico-glyph]');
  sb.zuPicoReconcileAll();
  assert.equal(row.content.querySelector('[data-zusage-pico-glyph]'), before, '同签名零 DOM 写');
});

test('glyph: remote host / missing identity / invalid icon -> native restored', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 1 }, { host: 'remote-host', id: 'p2', icon: 'lucide:bot', rev: 1 }] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));   // 探测回执异步到达后再对账
  const remote = sidebarRow('remote-host', 'p2');
  const unmapped = sidebarRow('local', 'pX');
  const noId = new FakeEl('section');
  const content0 = new FakeEl('div');
  content0.setAttribute('data-testid', 'virtual-project-row');
  const iw = new FakeEl('span');
  iw.appendChild(new FakeEl('svg'));
  content0.appendChild(iw);
  noId.appendChild(content0);
  DOC.body.appendChild(noId);
  sb.zuPicoReconcileAll();
  assert.ok(!remote.content.querySelector('[data-zusage-pico-glyph]'), '远程项目不增强（图标槽承载连接状态）');
  assert.ok(!unmapped.content.querySelector('[data-zusage-pico-glyph]'), '无映射保持原生');
  assert.ok(!content0.querySelector('[data-zusage-pico-glyph]'), '缺身份不增强');
  // 本地已映射行先应用，随后映射消失（广播 entries=[]）→ 还原
  const mapped = sidebarRow('local', 'p1');
  sb.zuPicoReconcileAll();
  assert.ok(mapped.content.querySelector('[data-zusage-pico-glyph]'));
  sb.zuPicoStore.onPush({ gen: 2, revision: 2, enabled: true, entries: [] });
  assert.ok(!mapped.content.querySelector('[data-zusage-pico-glyph]'), '映射删除后还原原生');
  assert.ok(mapped.content.querySelector('[data-zusage-pico-native]') === null, '原生隐藏标记已清');
  assert.notEqual(mapped.iconWrap.style.display, 'none', '原生 display 还原');
});

test('glyph: row identity rebind (virtual reuse) re-applies for the new identity', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 1 }, { host: 'local', id: 'p2', icon: '🚀', rev: 1 }] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));   // 探测回执异步到达后再对账
  const row = sidebarRow('local', 'p1');
  sb.zuPicoReconcileAll();
  assert.ok(row.content.querySelector('.zu-pico-svg'), 'lucide 字形在场');
  // React 复用：同一 DOM 行改绑 p2
  row.section.setAttribute('data-project-id', 'p2');
  sb.zuPicoReconcileAll();
  const emoji = row.content.querySelector('.zu-pico-emoji');
  assert.ok(emoji, '身份重绑后换新字形');
  assert.equal(emoji.textContent, '🚀');
});

test('menu: 「更改项目图标」 injected after edit item for local rows; reset item only when mapped', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: 'lucide:rocket', rev: 1 }] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));   // 探测回执异步到达后再对账
  const row = sidebarRow('local', 'p1');
  const menu = new FakeEl('div');
  menu.setAttribute('data-radix-menu-content', '');
  menu.setAttribute('role', 'menu');
  const tmplItem = new FakeEl('div');
  tmplItem.setAttribute('role', 'menuitem');
  menu.appendChild(tmplItem);
  const editItem = new FakeEl('div');
  editItem.setAttribute('data-testid', 'virtual-project-edit');
  menu.appendChild(editItem);
  DOC.body.appendChild(menu);
  // ⋯ 下拉路径：aria-labelledby → 触发按钮 → closest 行
  const trig = new FakeEl('button');
  trig.setAttribute('id', 'trig-1');
  row.content.appendChild(trig);
  menu.setAttribute('aria-labelledby', 'trig-1');
  sb.zuPicoUiScan();
  const mine = menu.querySelector('[data-zusage-pico-menu]');
  assert.ok(mine, '菜单项已注入');
  assert.equal(mine.textContent.indexOf('更改项目图标'), 0);
  assert.ok(!mine.hasAttribute('data-testid') && !mine.hasAttribute('data-radix-collection-item'), '宿主身份属性已剥');
  assert.ok(menu.querySelector('[data-zusage-pico-reset]'), '已设置映射时出恢复默认项');
  // 幂等
  sb.zuPicoUiScan();
  assert.equal(menu.querySelectorAll('[data-zusage-pico-menu]').length, 1);
  // 未映射行：不出菜单项（无写入口）？——规格：无配置也可设置（入口恒有），恢复默认才隐藏
  const row2 = sidebarRow('local', 'p9');
  const menu2 = new FakeEl('div');
  menu2.setAttribute('data-radix-menu-content', '');
  menu2.setAttribute('role', 'menu');
  const tmpl2 = new FakeEl('div');
  tmpl2.setAttribute('role', 'menuitem');
  menu2.appendChild(tmpl2);
  const edit2 = new FakeEl('div');
  edit2.setAttribute('data-testid', 'virtual-project-edit');
  menu2.appendChild(edit2);
  const trig2 = new FakeEl('button');
  trig2.setAttribute('id', 'trig-2');
  row2.content.appendChild(trig2);
  menu2.setAttribute('aria-labelledby', 'trig-2');
  DOC.body.appendChild(menu2);
  sb.zuPicoUiScan();
  assert.ok(menu2.querySelector('[data-zusage-pico-menu]'), '未映射行同样有更改入口（F09 可设置）');
  assert.ok(!menu2.querySelector('[data-zusage-pico-reset]'), '无映射不出恢复默认项');
  // 远程行不注入
  const rowR = sidebarRow('remote-h', 'p3');
  const menuR = new FakeEl('div');
  menuR.setAttribute('data-radix-menu-content', '');
  menuR.setAttribute('role', 'menu');
  const tmplR = new FakeEl('div');
  tmplR.setAttribute('role', 'menuitem');
  menuR.appendChild(tmplR);
  const editR = new FakeEl('div');
  editR.setAttribute('data-testid', 'virtual-project-edit');
  menuR.appendChild(editR);
  const trigR = new FakeEl('button');
  trigR.setAttribute('id', 'trig-3');
  rowR.content.appendChild(trigR);
  menuR.setAttribute('aria-labelledby', 'trig-3');
  DOC.body.appendChild(menuR);
  sb.zuPicoUiScan();
  assert.ok(!menuR.querySelector('[data-zusage-pico-menu]'), '远程行不注入写入口');
});

test('editor: button appears only with fresh click-identity binding; new project (no identity) none', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));   // 探测回执异步到达后再对账
  const row = sidebarRow('local', 'p1');
  // 模拟点击记录（编辑入口在行内点击）
  sb.zuPicoOnClick({ target: row.toggle });   // 直调捕获处理器（document 级监听）
  const portal = new FakeEl('div');
  const input = new FakeEl('input');
  input.setAttribute('data-testid', 'virtual-project-name');
  portal.appendChild(input);
  DOC.body.appendChild(portal);
  sb.zuPicoEditorButtonInject(portal);
  const btn = portal.querySelector('[data-zusage-pico-editbtn]');
  assert.ok(btn, '身份新鲜时按钮出现');
  // 无点击记录（超时/未点行）：不出按钮
  const portal2 = new FakeEl('div');
  const input2 = new FakeEl('input');
  input2.setAttribute('data-testid', 'virtual-project-name');
  portal2.appendChild(input2);
  DOC.body.appendChild(portal2);
  sb.zuPicoClickAt = 0;   // 清绑定窗口
  sb.zuPicoEditorButtonInject(portal2);
  assert.ok(!portal2.querySelector('[data-zusage-pico-editbtn]'), '无身份绑定不出按钮（fail-closed）');
  // 幂等
  sb.zuPicoClickAt = Date.now();
  sb.zuPicoEditorButtonInject(portal);
  assert.equal(portal.querySelectorAll('[data-zusage-pico-editbtn]').length, 1);
});

test('lifecycle: dispose restores rows, removes menu items and editor buttons and style', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: '🚀', rev: 1 }] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));   // 探测回执异步到达后再对账
  const row = sidebarRow('local', 'p1');
  sb.zuPicoReconcileAll();
  assert.ok(row.content.querySelector('[data-zusage-pico-glyph]'));
  const menu = new FakeEl('div');
  menu.setAttribute('data-radix-menu-content', '');
  menu.setAttribute('role', 'menu');
  const tmplItem = new FakeEl('div');
  tmplItem.setAttribute('role', 'menuitem');
  menu.appendChild(tmplItem);
  const editItem = new FakeEl('div');
  editItem.setAttribute('data-testid', 'virtual-project-edit');
  menu.appendChild(editItem);
  const trig = new FakeEl('button');
  trig.setAttribute('id', 'trig-lc');
  row.content.appendChild(trig);
  menu.setAttribute('aria-labelledby', 'trig-lc');
  DOC.body.appendChild(menu);
  sb.zuPicoUiScan();
  assert.ok(menu.querySelector('[data-zusage-pico-menu]'), '归属链齐全时注入');
  sb.zuPicoDispose();
  assert.ok(!row.content.querySelector('[data-zusage-pico-glyph]'), 'dispose 还原字形');
  assert.notEqual(row.iconWrap.style.display, 'none');
  assert.ok(!menu.querySelector('[data-zusage-pico-menu]'), 'dispose 摘除菜单项');
  assert.ok(!DOC.getElementByIdDirect('zu-pico-style'), 'dispose 摘除样式');
});

test('editor binding falls back to scan-time menu ident (C-MAJOR1 regression lock)', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));
  const row = sidebarRow('local', 'pMenu');
  const trig = new FakeEl('button');
  trig.setAttribute('id', 'trig-menu-edit');
  row.content.appendChild(trig);
  const menu = new FakeEl('div');
  menu.setAttribute('data-radix-menu-content', '');
  menu.setAttribute('role', 'menu');
  const tmplItem = new FakeEl('div');
  tmplItem.setAttribute('role', 'menuitem');
  menu.appendChild(tmplItem);
  const editItem = new FakeEl('div');
  editItem.setAttribute('data-testid', 'virtual-project-edit');
  menu.appendChild(editItem);
  menu.setAttribute('aria-labelledby', 'trig-menu-edit');
  DOC.body.appendChild(menu);
  sb.zuPicoUiScan();   // 扫描记录 zuPicoMenuIdent（宿主菜单项不带身份属性）
  assert.ok(menu.querySelector('[data-zusage-pico-menu]'), '归属解析正常');
  // 菜单项点击会清掉行内点击记录（portal 无 data-project-id 祖先）——编辑绑定必须走菜单归属回退
  sb.zuPicoOnClick({ target: menu.querySelector('[data-zusage-pico-menu]') });
  const portal = new FakeEl('div');
  const input = new FakeEl('input');
  input.setAttribute('data-testid', 'virtual-project-name');
  portal.appendChild(input);
  DOC.body.appendChild(portal);
  sb.zuPicoEditorButtonInject(portal);
  const btn = portal.querySelector('[data-zusage-pico-editbtn]');
  assert.ok(btn, '菜单→编辑路径的按钮经 zuPicoMenuIdent 回退出现（曾为死代码）');
});

test('picker search input keeps arrow/Home/End keys (C-MAJOR2 regression lock)', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));
  sb.zuPicoEnsureStyle();
  sb.zuPicoPickerOpen({ host: 'local', id: 'p1' }, null);
  const pk = sb.zuPicoPk;
  const search = pk.card.querySelector('.zu-pico-search');
  const ev = { key: 'ArrowLeft', target: search, stopPropagation() { }, preventDefault() { ev.prevented = true; } };
  for (const fn of DOC.listeners.keydown.slice()) fn(ev);
  assert.ok(!ev.prevented, 'INPUT 内方向键不得被 picker 劫持');
  const evHome = { key: 'Home', target: search, stopPropagation() { }, preventDefault() { evHome.prevented = true; } };
  for (const fn of DOC.listeners.keydown.slice()) fn(evHome);
  assert.ok(!evHome.prevented, 'INPUT 内 Home 不得被劫持');
  const grid = pk.card.querySelector('.zu-pico-grid');
  assert.ok(grid, '网格在位');
  const evGrid = { key: 'ArrowLeft', target: grid, stopPropagation() { }, preventDefault() { evGrid.prevented = true; } };
  for (const fn of DOC.listeners.keydown.slice()) fn(evGrid);
  assert.ok(evGrid.prevented, '网格方向键照常接管');
  sb.zuPicoPkClose();
});

test('visibility-resume registration stays single across 10 start/stop cycles (C-MAJOR3 regression lock)', async () => {
  const st = { reply: (a) => ({ ok: true, protocol: 1, enabled: true, revision: 1, state: 'ok', entries: [{ host: 'local', id: 'p1', icon: '🚀', rev: 1 }] }), confirms: [] };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));
  for (let i = 0; i < 10; i++) {
    sb.zuPicoTickStart();
    sb.zuPicoTickStop();
  }
  assert.equal(st.visResume.length, 1, '补拍登记必须按稳定引用去重（曾每次传新闭包无界累积）');
});

test('mobile relay page sleeps the whole feature (C-MINOR1 regression lock)', async () => {
  const st = { reply: () => { throw new Error('mobile page must not probe'); }, confirms: [], mobile: true };
  const sb = evalShards(st);
  await new Promise((r) => setTimeout(r, 8));
  assert.equal(sb.window.__zusagePluginRequests.filter((r) => String(r.action).indexOf('project-icon') === 0).length, 0, '移动端零探测请求');
  assert.equal(sb.zuPicoStore.get().supported, null, '不置位能力标记');
});
