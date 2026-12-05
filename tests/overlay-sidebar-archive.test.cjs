'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 侧栏「归档管理」快捷按钮（sidebar-archive-button.md（git 历史）；v563）：
 * 05 分片的注入位置（搜索按钮左侧、fail-closed）、幂等、位置漂移自愈、上一代残留摘除、
 * 三条打开链（已开设置=window 事件不落存储 / 未开=写意图键+点宿主齿轮 / 兜底=官方快捷键合成键）、
 * 语言跟随、dispose 代际隔离、自续约对账拍（隐藏窗口只续约不干活、stale 停链、不用 setInterval）、
 * 顶层零副作用、移动远控不启动，以及四处接线（12 启动 / 03 清理链 / ZU_UI_ROOTS / 图标注册表）。
 * 纯渲染端，inject-main 零改动。 */

const PART = '05-sidebar-archive-button.js';
const SRC = readOverlayPart(PART);
const ATTR = 'data-zusage-sidebar-arch';
const GEN_ATTR = 'data-zusage-arch-gen';
const BAR_SEL = '[data-testid="sidebar-search-toolbar"]';
const SEARCH_SEL = '[data-testid="sidebar-search-open"]';
const PAGE_SEL = '[data-testid="settings-page"]';
const GEAR_SEL = '[data-testid="task-settings-button"]';
const INTENT_KEY = 'zcode-settings-section-intent';
const INTENT_EVENT = 'zcode:settings-section-intent';
const MENU_ATTR = 'data-zusage-arch-menu';
const MENU_PROJ_ATTR = 'data-zusage-arch-proj';
const SRC_DIR = path.join(__dirname, '..', 'src', 'overlay');

/* 极小 DOM 桩：只实现本分片用到的面。选择器支持 [attr] / [attr="v"] / tag.cls。 */
class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.id = '';
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentNode', { value: null, writable: true, configurable: true });
    this.className = '';
    this.textContent = '';
    this._html = '';
    this._ls = {};
    this._disp = [];
  }
  get parentElement() { return this.parentNode; }
  get firstChild() { return this.children[0] || null; }
  get previousElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return i > 0 ? p.children[i - 1] : null;
  }
  get nextElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    return p.children[p.children.indexOf(this) + 1] || null;
  }
  set innerHTML(v) {
    this._html = v;
    const c = new FakeEl('svg');   // 图标工厂产物的占位节点
    c._html = v;
    this.children = [c];
  }
  get innerHTML() { return this._html; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    let i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) i = this.children.length;
    this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  closest(sel) {
    let p = this;   // 与真实 closest 一致：先看自己
    while (p) { if (p._matchSel(sel)) return p; p = p.parentNode; }
    return null;
  }
  addEventListener(type, fn) { (this._ls[type] = this._ls[type] || []).push(fn); }
  cloneNode() {   // 深度被实现忽略：克隆后分片会清空子节点重建内容
    const c = new FakeEl(this.tag);
    c.attrs = Object.assign({}, this.attrs);
    c.className = this.className;
    c.id = this.id;
    return c;
  }
  click() {
    this._clicked = (this._clicked || 0) + 1;
    const ls = this._ls.click || [];
    for (const fn of ls) fn({ stopPropagation() {}, preventDefault() {} });
  }
  dispatchEvent(ev) { this._disp.push(ev); return true; }
  scrollIntoView() { this._scrolled = (this._scrolled || 0) + 1; }
  _matchSel(sel) {
    if (sel.indexOf('][') >= 0) {   // 复合属性选择器（如 [data-radix-menu-content][role="menu"]）
      const frags = sel.split('][');
      return frags.every((f, i) => this._matchSel((i ? '[' : '') + f + (i < frags.length - 1 ? ']' : '')));
    }
    const am = sel.match(/^\[([A-Za-z-]+)(\^?=)?"([^"]*)"\]$/) || sel.match(/^\[([A-Za-z-]+)\]$/);
    if (am) {
      if (!Object.prototype.hasOwnProperty.call(this.attrs, am[1])) return false;
      if (am[2] === undefined) return true;
      return am[2] === '^=' ? this.attrs[am[1]].indexOf(am[3]) === 0 : this.attrs[am[1]] === am[3];
    }
    const tm = sel.match(/^([a-z]+)\.([A-Za-z-]+)$/);
    if (tm) return this.tag === tm[1] && this.className.split(/\s+/).indexOf(tm[2]) >= 0;
    assert.ok(false, '不支持的选择器: ' + sel);
  }
  _queryAll(sel, includeSelf) {
    const out = [];
    if (includeSelf && this._matchSel(sel)) out.push(this);
    const walk = (n) => { for (const c of n.children) { if (!c || typeof c._matchSel !== 'function') continue; if (c._matchSel(sel)) out.push(c); walk(c); } };   // 跳过 createTextNode 产物等无 _matchSel 的节点
    walk(this);
    return out;
  }
  querySelector(sel) { return this._queryAll(sel, false)[0] || null; }
  querySelectorAll(sel) { return this._queryAll(sel, false); }
}

function makeDoc() {
  const root = new FakeEl('html');
  const head = new FakeEl('head');
  const body = new FakeEl('body');
  root.appendChild(head);
  root.appendChild(body);
  const docListeners = {};
  const onDoc = (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); };
  const offDoc = (t, fn) => { const a = docListeners[t] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
  const doc = {
    documentElement: root, head, body,
    _docListeners: docListeners,
    createElement: (t) => new FakeEl(t),
    querySelector: (sel) => root._queryAll(sel, true)[0] || null,
    querySelectorAll: (sel) => root._queryAll(sel, true),
    getElementById: (id) => root._queryAll('[id="' + id + '"]', true)[0] || null,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    addEventListener: onDoc,
    removeEventListener: offDoc,
  };
  return doc;
}

class FakeMO {
  constructor() { this.connected = false; }
  observe() { this.connected = true; }
  disconnect() { this.connected = false; }
}

function makeToolbar(doc, opts) {
  opts = opts || {};
  const bar = new FakeEl('div');
  bar.setAttribute('data-testid', 'sidebar-search-toolbar');
  bar.appendChild(new FakeEl('span'));   // 标题（flex-1）
  if (!opts.noSearch) {
    const search = new FakeEl('button');
    search.setAttribute('data-testid', 'sidebar-search-open');
    bar.appendChild(search);
  }
  const view = new FakeEl('button');
  view.setAttribute('data-testid', 'sidebar-view-menu');
  bar.appendChild(view);
  if (doc) doc.body.appendChild(bar);
  return bar;
}

/* 先摆好工具条再求值分片，然后显式启动（12 分片 spawnInstance 末尾那条调用）。 */
function makeWorld(opts) {
  opts = opts || {};
  const doc = makeDoc();
  const sess = {
    store: {}, setItemCount: 0,
    setItem(k, v) { this.store[k] = String(v); this.setItemCount++; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(this.store, k) ? this.store[k] : null; },
    removeItem(k) { delete this.store[k]; },
  };
  const win = { dispatched: [], sessionStorage: sess, dispatchEvent(ev) { win.dispatched.push(ev); } };
  const timeouts = [], cleared = [];
  const world = { lang: opts.lang || 'zh' };
  const sb = {
    document: doc, window: win, navigator: opts.navigator || { platform: 'MacIntel' },
    FATAL: {}, MY_GEN: 7, mobileMode: !!opts.mobileMode,
    stale() { return !!sb.__stale; },
    zuDocHidden() { return !!sb.__hidden; },
    setTimeout(fn, ms) { const t = { fn, ms, unrefed: false, unref() { this.unrefed = true; } }; timeouts.push(t); return t; },
    clearTimeout(t) { cleared.push(t); },
    L: (zh, en) => (world.lang === 'en' ? en : zh),
    zuIcon: (name, size, cls) => '<svg data-icon="' + name + '" data-size="' + size + '" data-cls="' + cls + '"></svg>',
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
    KeyboardEvent: class { constructor(type, o) { this.type = type; Object.assign(this, o || {}); } },
    MutationObserver: FakeMO,
    console,
  };
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: PART });
  return { doc, sess, win, sb, timeouts, cleared, world };
}

const buttonsOf = (w) => w.doc.querySelectorAll('[' + ATTR + ']');

/* 项目「…」下拉夹具：section[data-project-host] > row[data-testid=virtual-project-row] > 触发按钮#id；
 * 菜单 portal 挂 body（aria-labelledby 回指触发按钮）。fiber 挂在行元素上（实现从行上溯）。 */
let fiberSeq = 0;
function attachProjectFiber(el, project, depth) {
  let f = project !== undefined ? { memoizedProps: { project }, return: null } : null;
  for (let i = 0; i < (depth || 5); i++) f = { memoizedProps: { className: 'x' }, return: f };
  if (f) el['__reactFiber$' + (++fiberSeq)] = f;
}
function makeMenu(doc, opts) {
  opts = opts || {};
  const tid = 'trig-' + (opts.id || 1);
  const sec = new FakeEl('section');
  if (!opts.noHost) sec.setAttribute('data-project-host', opts.host || 'local');
  const row = new FakeEl('div');
  row.setAttribute('data-testid', 'virtual-project-row');
  const trig = new FakeEl('button');
  trig.setAttribute('id', tid);
  trig.setAttribute('aria-haspopup', 'menu');
  row.appendChild(trig);
  sec.appendChild(row);
  attachProjectFiber(row, opts.project, opts.depth);
  const menu = new FakeEl('div');
  menu.setAttribute('data-radix-menu-content', '');
  menu.setAttribute('role', 'menu');
  if (!opts.noLabelled) menu.setAttribute('aria-labelledby', tid);
  const edit = new FakeEl('div');
  edit.setAttribute('data-testid', 'virtual-project-edit');
  const tmpl = new FakeEl('div');
  tmpl.setAttribute('data-testid', 'virtual-project-worktrees');
  const pin = new FakeEl('div');
  pin.setAttribute('data-testid', 'virtual-project-pin');
  const files = new FakeEl('div');
  files.setAttribute('data-testid', 'virtual-project-context-files-0');
  if (opts.files) menu.appendChild(files);
  menu.appendChild(edit);
  menu.appendChild(tmpl);
  menu.appendChild(pin);
  if (doc) { doc.body.appendChild(sec); doc.body.appendChild(menu); }
  return { menu, sec, row, trig, tmpl, pin, edit };
}
function menuItemOf(w) { return w.doc.querySelector('[' + MENU_ATTR + ']'); }
function makeSettingsPage(w) {
  const page = new FakeEl('div');
  page.setAttribute('data-testid', 'settings-page');
  w.doc.body.appendChild(page);
  return page;
}
function makeArchiveGroup(w, id, state, host) {
  const grp = new FakeEl('section');
  grp.setAttribute('data-testid', 'archive-group');
  grp.setAttribute('data-project-id', id);
  if (host !== null) grp.setAttribute('data-host-id', host || 'local');   // host=null 模拟缺 host 属性的分组
  grp.setAttribute('data-state', state || 'closed');
  const toggle = new FakeEl('button');
  toggle.setAttribute('data-testid', 'archive-group-toggle');
  grp.appendChild(toggle);
  w.doc.body.appendChild(grp);
  return { grp, toggle };
}

test('顶层零副作用：只求值不启动，无定时器无节点', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  assert.equal(w.timeouts.length, 0);
  assert.equal(buttonsOf(w).length, 0);
});

test('注入位置与外观：搜索按钮左侧、图标与双语文案、代际与登记类', () => {
  const w = makeWorld();
  const bar = makeToolbar(w.doc);
  w.sb.zuArchBoot();
  const btns = buttonsOf(w);
  assert.equal(btns.length, 1);
  const btn = btns[0];
  assert.equal(btn.parentNode, bar);
  assert.equal(btn.nextElementSibling, btn.parentNode.querySelector(SEARCH_SEL), '按钮应紧邻搜索按钮左侧');
  assert.equal(btn.type, 'button');
  assert.equal(btn.getAttribute(GEN_ATTR), '7');
  assert.equal(btn.getAttribute('title'), '归档管理');
  assert.equal(btn.getAttribute('aria-label'), '归档管理');
  assert.ok(btn.className.indexOf('zu-arch') >= 0, '应带 ZU_UI_ROOTS 登记类');
  assert.ok(btn.className.indexOf('rounded-md') >= 0 && btn.className.indexOf('hover:text-foreground') >= 0,
    '应整串复用宿主搜索按钮 Tailwind 类');
  assert.ok(btn.innerHTML.indexOf('data-icon="archive"') > 0 && btn.innerHTML.indexOf('data-size="14"') > 0,
    '应经 zuIcon 工厂产出 archive 图标');
  assert.ok(btn.innerHTML.indexOf("data-cls=\"size-3.5\"") > 0, '图标尺寸应与搜索按钮 size-3.5 同档');
  assert.equal(w.timeouts.length, 1, '启动应排一个自续约拍');
  assert.equal(w.timeouts[0].ms, 1200);
  assert.equal(w.timeouts[0].unrefed, true, '定时器应 unref');
});

test('幂等：再次启动（多实例）不重复插入、不重复排拍', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  w.sb.zuArchBoot();
  assert.equal(buttonsOf(w).length, 1);
  assert.equal(w.timeouts.length, 1);
});

test('找不到搜索按钮的工具条不注入（fail-closed）', () => {
  const w = makeWorld();
  makeToolbar(w.doc, { noSearch: true });
  w.sb.zuArchBoot();
  assert.equal(buttonsOf(w).length, 0);
});

test('移动远控模式：启动即退，无节点无定时器', () => {
  const w = makeWorld({ mobileMode: true });
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  assert.equal(buttonsOf(w).length, 0);
  assert.equal(w.timeouts.length, 0);
});

test('位置漂移自愈：按钮被挪到末尾后对账拍挪回搜索按钮左侧', () => {
  const w = makeWorld();
  const bar = makeToolbar(w.doc);
  w.sb.zuArchBoot();
  const btn = buttonsOf(w)[0];
  bar.appendChild(btn);   // 模拟挤压漂移
  assert.notEqual(btn.nextElementSibling, bar.querySelector(SEARCH_SEL));
  w.sb.zuArchSync();
  assert.equal(btn.nextElementSibling, bar.querySelector(SEARCH_SEL), '对账拍应挪回');
});

test('上一代残留：对账拍摘除他代按钮并只补本代一枚', () => {
  const w = makeWorld();
  const bar = makeToolbar(w.doc);
  const old = w.doc.createElement('button');
  old.setAttribute(ATTR, '1');
  old.setAttribute(GEN_ATTR, '6');
  bar.insertBefore(old, bar.querySelector(SEARCH_SEL));
  w.sb.zuArchBoot();
  const btns = buttonsOf(w);
  assert.equal(btns.length, 1, '应只剩一枚');
  assert.equal(btns[0].getAttribute(GEN_ATTR), '7', '应是本代按钮');
  assert.equal(btns[0].nextElementSibling, bar.querySelector(SEARCH_SEL));
});

test('侧栏重挂载：旧工具条消失后，对账拍把按钮补进新工具条', () => {
  const w = makeWorld();
  const bar1 = makeToolbar(w.doc);
  w.sb.zuArchBoot();
  bar1.remove();
  const bar2 = makeToolbar(w.doc);
  w.sb.zuArchSync();
  assert.equal(buttonsOf(w).length, 1);
  assert.equal(buttonsOf(w)[0].parentNode, bar2);
});

test('语言切换后跟随：title 与 aria-label 至迟一次对账更新', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  assert.equal(buttonsOf(w)[0].getAttribute('title'), '归档管理');
  w.world.lang = 'en';
  w.sb.zuArchSync();
  assert.equal(buttonsOf(w)[0].getAttribute('title'), 'Archive management');
  assert.equal(buttonsOf(w)[0].getAttribute('aria-label'), 'Archive management');
});

test('点击·设置未开：写意图键并点宿主齿轮，不派事件', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  const gear = new FakeEl('button');
  gear.setAttribute('data-testid', 'task-settings-button');
  w.doc.body.appendChild(gear);
  buttonsOf(w)[0].click();
  assert.equal(w.sess.store[INTENT_KEY], 'archives', '意图键应为纯字符串 archives');
  assert.equal(w.sess.setItemCount, 1);
  assert.equal(gear._clicked, 1, '应点击宿主设置按钮一次');
  assert.equal(w.win.dispatched.length, 0, '未开设置不应派发事件');
});

test('点击·设置已开：只派宿主意图事件，不落存储不点齿轮', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  const page = new FakeEl('div');
  page.setAttribute('data-testid', 'settings-page');
  w.doc.body.appendChild(page);
  const gear = new FakeEl('button');
  gear.setAttribute('data-testid', 'task-settings-button');
  w.doc.body.appendChild(gear);
  buttonsOf(w)[0].click();
  assert.equal(w.win.dispatched.length, 1);
  assert.equal(w.win.dispatched[0].type, INTENT_EVENT);
  assert.equal(w.win.dispatched[0].detail.section, 'archives', 'detail 应为跨 realm 安全的逐字段断言');
  assert.equal(w.sess.setItemCount, 0, '已开路径不得写意图键（陈旧意图防护）');
  assert.ok(!gear._clicked, '已开路径不应点齿轮');
});

test('点击·兜底：宿主齿轮缺席时合成官方快捷键（mac=⌘, / win=Ctrl+,）', () => {
  for (const [platform, metaKey, ctrlKey] of [['MacIntel', true, false], ['Win32', false, true]]) {
    const w = makeWorld({ navigator: { platform } });
    makeToolbar(w.doc);
    w.sb.zuArchBoot();
    buttonsOf(w)[0].click();
    assert.equal(w.sess.store[INTENT_KEY], 'archives');
    assert.equal(w.win.dispatched.length, 1, platform + ' 应派发合成键');
    const ev = w.win.dispatched[0];
    assert.equal(ev.key, ',');
    assert.equal(ev.code, 'Comma');
    assert.equal(ev.metaKey, metaKey, platform + ' metaKey');
    assert.equal(ev.ctrlKey, ctrlKey, platform + ' ctrlKey');
    assert.equal(ev.bubbles, true);
  }
});

test('dispose：停拍并只摘本代按钮，他代残留不碰', () => {
  const w = makeWorld();
  const bar = makeToolbar(w.doc);
  w.sb.zuArchBoot();
  const foreign = w.doc.createElement('button');
  foreign.setAttribute(ATTR, '1');
  foreign.setAttribute(GEN_ATTR, '6');
  bar.appendChild(foreign);
  assert.equal(w.timeouts.length, 1);
  w.sb.zuArchDispose();
  assert.equal(w.cleared.length, 1, '对账拍句柄应被清');
  assert.deepEqual(buttonsOf(w).map((b) => b.getAttribute(GEN_ATTR)), ['6'], '只摘本代');
});

test('对账拍：隐藏窗口只续约不干活；stale 换代停链', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  w.sb.__hidden = true;
  makeToolbar(w.doc);   // 隐藏期间新挂的工具条
  w.timeouts[0].fn();
  assert.equal(buttonsOf(w).length, 1, '隐藏窗口不干活：不补插');
  assert.equal(w.timeouts.length, 2, '但仍续约');
  w.sb.__hidden = false;
  w.sb.__stale = true;
  w.timeouts[1].fn();
  assert.equal(w.timeouts.length, 2, '换代后停链，不再排拍');
});

test('分片不使用 setInterval（statusRotator 切片计数契约）', () => {
  assert.ok(SRC.indexOf('setInterval(') < 0, '周期工作一律 setTimeout 自续约');
});

test('右键 contextmenu：pointerdown 记录来源行后注入（置顶之前、id/host 同源）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const m = makeMenu(w.doc, { id: 9, project: { id: 'proj-ctx' }, noLabelled: true, files: true });
  w.sb.zuArchBoot();
  assert.equal(m.menu.querySelectorAll('[' + MENU_ATTR + ']').length, 0, '未记录来源行不注入');
  w.sb.zuArchOnPointerDown({ button: 2, target: m.row });   // 右键按下记录
  w.sb.zuArchSync();
  const item = menuItemOf(w);
  assert.ok(item, '记录后应注入');
  assert.equal(item.getAttribute(MENU_PROJ_ATTR), 'proj-ctx');
  assert.equal(item.getAttribute('data-zusage-arch-host'), 'local');
  assert.equal(item.nextElementSibling, m.pin, '应插在置顶之前');
  w.sb.zuArchSync();
  assert.equal(m.menu.querySelectorAll('[' + MENU_ATTR + ']').length, 1, '幂等');
});

test('右键 contextmenu：记录过期或缺失不注入', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const m = makeMenu(w.doc, { id: 10, project: { id: 'proj-ctx2' }, noLabelled: true, files: true });
  w.sb.zuArchBoot();
  w.sb.zuArchOnPointerDown({ button: 2, target: m.row });
  w.sb.zuArchCtxAt = Date.now() - 9000;   // 拨过 8s 有效期
  w.sb.zuArchSync();
  assert.equal(menuItemOf(w), null, '记录过期不注入');
});

test('右键 contextmenu：非项目菜单（无 context-files 项）不注入', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const m = makeMenu(w.doc, { id: 11, project: { id: 'proj-ctx3' }, noLabelled: true });   // 无 files 项
  w.sb.zuArchBoot();
  w.sb.zuArchOnPointerDown({ button: 2, target: m.row });
  w.sb.zuArchSync();
  assert.equal(menuItemOf(w), null, '无 context-files 项的菜单不注入');
});

test('右键记录：菜单内 contextmenu 不动记录、菜单外重置；dispose 摘监听与记录', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const m = makeMenu(w.doc, { id: 12, project: { id: 'proj-ctx4' }, noLabelled: true, files: true });
  w.sb.zuArchBoot();
  w.sb.zuArchOnPointerDown({ button: 2, target: m.row });
  const recorded = w.sb.zuArchCtxRow;
  assert.equal(recorded, m.row);
  w.sb.zuArchOnCtxMenu({ target: m.menu });   // 已开菜单内的右键：不动记录
  assert.equal(w.sb.zuArchCtxRow, recorded, '菜单内右键不动记录');
  w.sb.zuArchOnCtxMenu({ target: w.doc.body });   // 菜单外右键：重置
  assert.equal(w.sb.zuArchCtxRow, null, '菜单外右键重置记录');
  w.sb.zuArchOnPointerDown({ button: 2, target: m.row });
  assert.ok((w.doc._docListeners.pointerdown || []).length >= 1, 'boot 应挂 pointerdown 捕获');
  assert.ok((w.doc._docListeners.contextmenu || []).length >= 1, 'boot 应挂 contextmenu 捕获');
  w.sb.zuArchDispose();
  assert.equal((w.doc._docListeners.pointerdown || []).length, 0, 'pointerdown 随 dispose 摘除');
  assert.equal((w.doc._docListeners.contextmenu || []).length, 0, 'contextmenu 随 dispose 摘除');
  assert.equal(w.sb.zuArchCtxRow, null);
});

test('四处接线：12 启动 / 03 清理链 / ZU_UI_ROOTS / 图标注册表', () => {
  const boot12 = fs.readFileSync(path.join(SRC_DIR, '12-instance-mount-and-boot.js'), 'utf8');
  const disp03 = fs.readFileSync(path.join(SRC_DIR, '03-deterministic-turns-and-verbs.js'), 'utf8');
  const tokens = fs.readFileSync(path.join(SRC_DIR, '00-ui-a-tokens-and-icons.js'), 'utf8');
  assert.ok(boot12.includes('if (typeof zuArchBoot === "function") zuArchBoot();'), '12 分片 spawnInstance 末尾缺 zuArchBoot 启动');
  assert.ok(disp03.includes('if (typeof zuArchDispose === "function") zuArchDispose();'), '03 分片清理链缺 zuArchDispose');
  assert.ok(tokens.includes('".zu-tbr", ".zu-arch"'), 'ZU_UI_ROOTS 缺 .zu-arch 登记');
  assert.ok(/\n  archive: '</.test(tokens), 'ZU_ICONS 缺 archive 图标');
});

test('启动挂 body 菜单观察器；移动模式不挂', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  assert.ok(w.sb.zuArchObserver && w.sb.zuArchObserver.connected, 'boot 应挂观察器');
  const w2 = makeWorld({ mobileMode: true });
  makeToolbar(w2.doc);
  w2.sb.zuArchBoot();
  assert.equal(w2.sb.zuArchObserver, null, '移动模式不挂观察器');
});

test('项目「…」下拉注入归档菜单项（置顶之前、id 与 host 入标记、幂等）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const m = makeMenu(w.doc, { id: 1, project: { id: 'proj-1', name: 'p' } });
  w.sb.zuArchBoot();
  const item = menuItemOf(w);
  assert.ok(item, '应注入菜单项');
  assert.equal(item.getAttribute(MENU_PROJ_ATTR), 'proj-1');
  assert.equal(item.getAttribute('data-zusage-arch-host'), 'local');
  assert.equal(item.nextElementSibling, m.pin, '应插在置顶之前');
  assert.ok(!item.getAttribute('data-testid') && !item.getAttribute('data-radix-collection-item') &&
    !item.getAttribute('data-orientation') && !item.getAttribute('id'),
    '克隆应剥宿主身份属性（testid/collection-item/orientation/id）');
  assert.ok(item.children.length >= 1 && item.children[0]._html.indexOf('data-icon="archive"') > 0, '应带 archive 图标');
  assert.equal(item.children[item.children.length - 1].textContent, '归档管理');
  w.sb.zuArchSync();
  assert.equal(m.menu.querySelectorAll('[' + MENU_ATTR + ']').length, 1, '重复扫描不重复插入');
});

test('菜单项点击：Escape 关菜单 + 打开链 + 进入待锚', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeMenu(w.doc, { id: 2, project: { id: 'proj-2' } });
  const gear = new FakeEl('button');
  gear.setAttribute('data-testid', 'task-settings-button');
  w.doc.body.appendChild(gear);
  w.sb.zuArchBoot();
  menuItemOf(w).click();
  assert.equal(w.sess.store[INTENT_KEY], 'archives');
  assert.equal(gear._clicked, 1);
  assert.equal(menuItemOf(w)._disp.length, 1, '应向菜单派发 Escape');
  assert.equal(menuItemOf(w)._disp[0].key, 'Escape');
  assert.ok(w.sb.zuArchPending && w.sb.zuArchPending.id === 'proj-2', '应进入分组锚定待办');
  assert.ok(w.sb.zuArchPending.at > Date.now());
});

test('锚定：收起分组先点展开、等动画后滚入视野、转宽限', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  const { grp, toggle } = makeArchiveGroup(w, 'proj-3', 'closed');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-3', 'local');
  const win = w.sb.zuArchPending.at - Date.now();
  assert.ok(win > 14000 && win <= 15000, '待锚窗应钉 15s（实测 ' + Math.round(win / 1000) + 's）');
  w.timeouts[0].fn();   // 对账拍：发现分组 → 点展开 → 排滚动 → 转宽限
  assert.equal(toggle._clicked, 1, '收起态应先点 toggle 展开');
  assert.ok(w.sb.zuArchPending && w.sb.zuArchPending.grace, '首锚命中应转宽限窗');
  const grace = w.sb.zuArchPending.at - Date.now();
  assert.ok(grace > 7000 && grace <= 8000, '宽限窗应钉 8s（实测 ' + Math.round(grace / 1000) + 's）');
  const scrollT = w.timeouts.find((t) => t.ms === 380);
  assert.ok(scrollT, '应排 380ms 展开动画等待');
  assert.ok(!grp._scrolled, '滚动应等动画结束');
  scrollT.fn();
  assert.equal(grp._scrolled, 1);
  /* 宽限：归档数据刷新重挂分组（新节点、收起态）→ 下一拍重新展开 */
  grp.remove();
  const again = makeArchiveGroup(w, 'proj-3', 'closed');
  w.timeouts[w.timeouts.length - 1].fn();   // 最新对账拍
  assert.equal(again.toggle._clicked, 1, '宽限期内重挂收起应重新展开');
  assert.equal(w.timeouts.filter((t) => t.ms === 380).length, 2, '重展开应等足 380ms 展开动画再滚（首锚+重展开各一）');
});

test('锚定宽限：已展开不动作；宽限到期清任务', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  const { grp, toggle } = makeArchiveGroup(w, 'proj-6', 'open');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-6', 'local');
  w.timeouts[0].fn();   // 首锚：已展开 → 只滚动 + 转宽限
  assert.ok(w.sb.zuArchPending && w.sb.zuArchPending.grace);
  assert.ok(!toggle._clicked, '已展开不点 toggle');
  const scrollCount = () => w.timeouts.filter((t) => t.ms === 80 || t.ms === 380).length;
  assert.equal(scrollCount(), 1, '首锚只排一次滚动');
  w.timeouts[w.timeouts.length - 1].fn();   // 宽限拍（对账拍自续约 +1 循环定时器属常态）：分组仍展开 → 不动作
  assert.ok(!toggle._clicked, '已展开不重复点');
  assert.equal(scrollCount(), 1, '已展开不排新滚动');
  w.sb.zuArchPending.at = Date.now() - 1;   // 拨过宽限期
  w.timeouts[w.timeouts.length - 1].fn();
  assert.equal(w.sb.zuArchPending, null, '宽限到期清任务');
});

test('锚定：已展开分组不点 toggle、80ms 后直接滚动', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  const { grp, toggle } = makeArchiveGroup(w, 'proj-4', 'open');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-4', 'local');
  w.timeouts[0].fn();
  assert.ok(!toggle._clicked, '已展开不应点 toggle');
  const scrollT = w.timeouts.find((t) => t.ms === 80);
  assert.ok(scrollT);
  scrollT.fn();
  assert.equal(grp._scrolled, 1);
});

test('锚定：无分组超时静默放弃（项目无已归档会话属常态）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  w.sb.zuArchBoot();
  w.sb.zuArchPending = { id: 'nope', host: null, at: Date.now() - 1 };
  w.timeouts[0].fn();
  assert.equal(w.sb.zuArchPending, null, '超时应静默清任务');
  assert.equal(w.timeouts.filter((t) => t.ms === 380 || t.ms === 80).length, 0, '不应排滚动');
});

test('锚定：host 不一致的同 id 分组不命中（设置页在场，过滤真正执行）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  const { toggle } = makeArchiveGroup(w, 'proj-5', 'open', 'local');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-5', 'remote');
  w.timeouts[0].fn();
  assert.ok(w.sb.zuArchPending && !w.sb.zuArchPending.grace, 'host 不一致应保留待锚');
  assert.ok(!toggle._clicked, '不点不匹配分组的 toggle');
  assert.equal(w.timeouts.filter((t) => t.ms === 80 || t.ms === 380).length, 0, '不排滚动');
});

test('锚定：设置页未开保留待锚（非宽限阶段）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeArchiveGroup(w, 'proj-5b', 'open', 'local');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-5b', 'local');
  w.timeouts[0].fn();
  assert.ok(w.sb.zuArchPending && !w.sb.zuArchPending.grace, '非宽限阶段设置页未开应保留待锚');
});

test('id 取不到仍注入菜单项、点击只开分区不锚定', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeMenu(w.doc, { id: 5, project: { name: 'x' } });   // project 无 id
  const gear = new FakeEl('button');
  gear.setAttribute('data-testid', 'task-settings-button');
  w.doc.body.appendChild(gear);
  w.sb.zuArchBoot();
  const item = menuItemOf(w);
  assert.ok(item, 'id 缺失仍注入');
  assert.ok(!item.getAttribute(MENU_PROJ_ATTR));
  item.click();
  assert.equal(w.sb.zuArchPending, null, '降级不锚定');
  assert.equal(w.sess.store[INTENT_KEY], 'archives');
  assert.equal(gear._clicked, 1);
});

test('非项目菜单（无 virtual-project-edit）与链断场景不注入', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const plain = new FakeEl('div');
  plain.setAttribute('data-radix-menu-content', '');
  plain.setAttribute('role', 'menu');
  plain.setAttribute('aria-labelledby', 'ghost-id');
  w.doc.body.appendChild(plain);
  const m = makeMenu(w.doc, { id: 6, project: { id: 'proj-6' }, noTmpl: false });
  m.trig.parentNode.removeChild(m.trig);   // 链断：触发按钮从行里摘走（getElementById 找不到）
  w.sb.zuArchBoot();
  assert.equal(plain.querySelectorAll('[' + MENU_ATTR + ']').length, 0);
  assert.equal(menuItemOf(w), null, '行链断裂不注入');
});

test('锚定：同 id 多分组 host 精确一致者优先（缺 host 属性者让位）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  const a = makeArchiveGroup(w, 'proj-m', 'closed', null);    // 缺 data-host-id、靠前
  const b = makeArchiveGroup(w, 'proj-m', 'closed', 'remote');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-m', 'remote');
  w.timeouts[0].fn();
  assert.ok(!a.toggle._clicked, '缺 host 属性的靠前分组应让位');
  assert.equal(b.toggle._clicked, 1, 'host 精确一致者应被展开');
  assert.ok(w.sb.zuArchPending && w.sb.zuArchPending.grace, '命中后转宽限');
});

test('锚定超时且设置页从未出现：清理滞留意图键；设置页已开则不动', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-t', 'local');
  assert.equal(w.sess.store[INTENT_KEY], 'archives');
  w.sb.zuArchPending.at = Date.now() - 1;
  w.timeouts[0].fn();
  assert.equal(w.sb.zuArchPending, null, '超时清任务');
  assert.equal(w.sess.store[INTENT_KEY], undefined, '滞留意图键应被清');
  const w3 = makeWorld();
  makeToolbar(w3.doc);
  w3.sb.zuArchBoot();
  w3.sb.zuArchOpen('proj-t3', 'local');   // 分支②写入 archives
  w3.sess.setItem(INTENT_KEY, 'appearance');   // 再被覆写为同键不同值（模拟宿主/用户意图），超时拍不得清
  w3.sb.zuArchPending.at = Date.now() - 1;
  w3.timeouts[0].fn();
  assert.equal(w3.sb.zuArchPending, null, '超时仍清任务');
  assert.equal(w3.sess.store[INTENT_KEY], 'appearance', '值非 archives 的同键意图不得清');
  const w2 = makeWorld();
  makeToolbar(w2.doc);
  makeSettingsPage(w2);
  w2.sb.zuArchBoot();
  // 已开分支走事件路径不落存储：手工种键模拟「此前分支②写过、兜底链未成行」的滞留场景
  w2.sess.setItem(INTENT_KEY, 'archives');
  w2.sb.zuArchOpen('proj-t2', 'local');   // 已开：只派事件
  w2.sb.zuArchPending.at = Date.now() - 1;
  w2.timeouts[0].fn();
  assert.equal(w2.sess.store[INTENT_KEY], 'archives', '设置页已开不动意图键（由挂载/事件消费）');
});

test('锚定宽限：分组消失或设置页被关即提前停止', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const page = makeSettingsPage(w);
  const { grp } = makeArchiveGroup(w, 'proj-g1', 'open');
  w.sb.zuArchBoot();
  w.sb.zuArchOpen('proj-g1', 'local');
  w.timeouts[0].fn();
  assert.ok(w.sb.zuArchPending && w.sb.zuArchPending.grace, '先转宽限');
  grp.remove();
  w.timeouts[w.timeouts.length - 1].fn();
  assert.equal(w.sb.zuArchPending, null, '分组消失应停止');
  const w2 = makeWorld();
  makeToolbar(w2.doc);
  const page2 = makeSettingsPage(w2);
  makeArchiveGroup(w2, 'proj-g2', 'open');
  w2.sb.zuArchBoot();
  w2.sb.zuArchOpen('proj-g2', 'local');
  w2.timeouts[0].fn();
  assert.ok(w2.sb.zuArchPending && w2.sb.zuArchPending.grace);
  page2.remove();
  w2.timeouts[w2.timeouts.length - 1].fn();
  assert.equal(w2.sb.zuArchPending, null, '设置页被关应停止');
});

test('菜单行缺 data-project-host：host 记空、锚定按宽松匹配命中', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  const { grp, toggle } = makeArchiveGroup(w, 'proj-h', 'closed');
  const m = makeMenu(w.doc, { id: 8, project: { id: 'proj-h' }, noHost: true });
  w.sb.zuArchBoot();
  const item = menuItemOf(w);
  assert.ok(item && !item.getAttribute('data-zusage-arch-host'), '行无 host 标记时菜单项不带 host');
  item.click();
  assert.ok(w.sb.zuArchPending && w.sb.zuArchPending.host === null, '待锚 host 应为空');
  w.timeouts[0].fn();
  assert.equal(toggle._clicked, 1, 'host 为空按宽松匹配命中分组并展开');
  const rescroll = w.timeouts.find((t) => t.ms === 380);
  assert.ok(rescroll, '展开后应排 380ms 滚动');
  rescroll.fn();
  assert.equal(grp._scrolled, 1, '命中后应滚动');
});

test('dispose：断开观察器、清滚动定时器与待锚任务', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeSettingsPage(w);
  makeArchiveGroup(w, 'proj-9', 'closed');
  w.sb.zuArchBoot();
  const mo = w.sb.zuArchObserver;   // dispose 会置空引用，先取快照
  assert.ok(mo && mo.connected);
  w.sb.zuArchOpen('proj-9', 'local');
  w.timeouts[0].fn();   // 消费待锚 → 排滚动定时器
  const scrollT = w.timeouts.find((t) => t.ms === 380);
  assert.ok(scrollT);
  w.sb.zuArchDispose();
  assert.equal(mo.connected, false, '观察器应断开');
  assert.equal(w.sb.zuArchPending, null);
  assert.ok(w.cleared.includes(scrollT), '滚动定时器应被清');
});

test('WDA-91：菜单开着热重载——旧代残留项原位替换为本代（锚定不再写进停摆闭包）', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  const m = makeMenu(w.doc, { id: 3, project: { id: 'proj-gen' } });
  w.sb.zuArchBoot();
  const stale = menuItemOf(w);
  assert.ok(stale, '预置：本代项已注入');
  stale.setAttribute(GEN_ATTR, String(Number(stale.getAttribute(GEN_ATTR)) - 1));   // 模拟热重载后的旧代残留
  w.sb.zuArchSync();
  const items = m.menu.querySelectorAll('[' + MENU_ATTR + ']');
  assert.equal(items.length, 1, '旧代项被原位替换，不重复');
  assert.equal(items[0].getAttribute(GEN_ATTR), buttonsOf(w)[0].getAttribute(GEN_ATTR), '菜单项代际与工具栏按钮同代');
  assert.notEqual(items[0], stale, '换成了新代项');
  assert.equal(items[0].getAttribute(MENU_PROJ_ATTR), 'proj-gen', '替换项仍带同源 id');
  assert.equal(items[0].nextElementSibling, m.pin, '位置语义保持');
});

test('WDA-91：dispose 连本代菜单项一起摘', () => {
  const w = makeWorld();
  makeToolbar(w.doc);
  makeMenu(w.doc, { id: 4, project: { id: 'proj-dispose' } });
  w.sb.zuArchBoot();
  assert.ok(menuItemOf(w), '预置：菜单项已注入');
  w.sb.zuArchDispose();
  assert.equal(menuItemOf(w), null, '本代菜单项随 dispose 摘除');
});
