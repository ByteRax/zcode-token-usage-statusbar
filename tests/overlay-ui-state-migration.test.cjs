'use strict';
/* 全面热更新 3.0 · 渲染端热更新状态迁移（specs/hot-update-3.md §S5，cases U01）：
 * 热更新是整条重注入，上一代在注入串开头导出 UI 快照（面板开合、分区、滚动、焦点与选区、未保存草稿），新代首个实例
 * 按 owner 认领并恢复。走完整生产 overlay.js VM 路径（夹具纪律同 overlay-settings-center-e2e.test.cjs：Element 暴露、
 * performance.now 冻结、回链不可枚举）。面板里的输入框由用例挂在真实面板节点下，选择器按最小语法在节点树上解析
 * （tag／.class／[attr]／[attr="v"]／:nth-of-type(n)／` > `／逗号）——导出的焦点路径就是新代要查的那一串，往返都走真代码。
 * 认不出的语法按「没有匹配」处理，其余夹具行为与 e2e 一致（querySelector 没命中时仍给惰性合成节点）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OVERLAY_PATH = path.join(__dirname, '..', 'overlay.js');
const source = fs.readFileSync(OVERLAY_PATH, 'utf8');

/* ---------- 最小选择器 ---------- */
function tokenize(compound) {
  const out = { tag: '', classes: [], attrs: [], nth: 0 };
  let rest = compound.trim();
  const re = /^([a-zA-Z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:nth-of-type\((\d+)\)/;
  while (rest) {
    const m = re.exec(rest);
    if (!m) return null;
    if (m[1]) out.tag = m[1].toLowerCase();
    else if (m[2]) out.classes.push(m[2]);
    else if (m[3]) out.attrs.push([m[3], m[4] === undefined ? null : m[4]]);
    else out.nth = Number(m[5]);
    rest = rest.slice(m[0].length);
  }
  return out;
}
function matchCompound(el, tok) {
  if (!el || typeof el.tagName !== 'string') return false;
  if (tok.tag && el.tagName.toLowerCase() !== tok.tag) return false;
  if (tok.classes.some((c) => !el.classList.contains(c))) return false;
  for (const [name, value] of tok.attrs) {
    const got = el.getAttribute(name);
    if (got === null || got === undefined) return false;
    if (value !== null && got !== value) return false;
  }
  if (tok.nth) {
    const p = el.parentElement;
    const sibs = p ? p.children.filter((c) => c.tagName === el.tagName) : [el];
    if (sibs.indexOf(el) + 1 !== tok.nth) return false;
  }
  return true;
}
function matchChain(el, chain) {   // 最右一段匹配 el，往左依次匹配祖先
  if (!matchCompound(el, chain[chain.length - 1])) return false;
  let node = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i--, node = node && node.parentElement) if (!matchCompound(node, chain[i])) return false;
  return true;
}
function selectAll(root, selector) {
  const out = [];
  const alternatives = String(selector).split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split(' > ').map(tokenize));
  if (!alternatives.length || alternatives.some((chains) => chains.some((t) => t === null))) return out;
  const walk = (n) => { for (const c of n.children) { if (alternatives.some((ch) => matchChain(c, ch))) out.push(c); walk(c); } };
  walk(root);
  return out;
}

const EVERY = [];   // 本文件建过的每一个节点都登记在这里（含各代卸载后留下的游离节点）：数监听时一个都不漏
class Element {
  constructor(tag = 'div') {
    EVERY.push(this);
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = {
      setProperty: (k, v) => { this.style[k] = String(v); },
      getPropertyValue: k => this.style[k] || '',
      removeProperty: k => { delete this.style[k]; },
    };
    this.listeners = new Map();
    this.queries = new Map();
    this.classes = new Set();
    this.classList = {
      contains: k => this.classes.has(k),
      add: (...ks) => ks.forEach(k => this.classes.add(k)),
      remove: (...ks) => ks.forEach(k => this.classes.delete(k)),
      toggle: (k, on) => {
        const want = on === undefined ? !this.classes.has(k) : !!on;
        if (want) this.classes.add(k); else this.classes.delete(k);
        return want;
      },
    };
    /* 真实 DOMTokenList 的 length 与下标（zuUiPath 靠它们决定路径里带不带类名） */
    Object.defineProperty(this.classList, 'length', { get: () => this.classes.size });
    for (let i = 0; i < 4; i++) Object.defineProperty(this.classList, String(i), { get: () => [...this.classes][i] });
    this.textContent = '';
    this.innerHTML = '';
    this.isConnected = true;
    this.hidden = false;
    this.offsetWidth = 920;
    this.offsetHeight = 720;
    this.scrollHeight = 900;
    this.clientHeight = 500;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.value = '';
    Object.defineProperty(this, 'parentElement', { value: null, writable: true, configurable: true });
    Object.defineProperty(this, 'parentNode', { value: null, writable: true, configurable: true });
    Object.defineProperty(this, 'ownerDoc', { value: null, writable: true, configurable: true });
  }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  setAttribute(k, v) { this.dataset[k] = String(v); }
  removeAttribute(k) { delete this.dataset[k]; }
  hasAttribute(k) {
    if (k === 'data-pane-id') return !!this.pid;
    return Object.prototype.hasOwnProperty.call(this.dataset, k);
  }
  getAttribute(k) {
    if (k === 'data-pane-id') return this.pid;
    return Object.prototype.hasOwnProperty.call(this.dataset, k) ? this.dataset[k] : null;
  }
  addEventListener(type, fn) {
    const a = this.listeners.get(type) || [];
    a.push(fn);
    this.listeners.set(type, a);
  }
  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn));
  }
  appendChild(el) {
    if (el.parentElement) el.remove();
    this.children.push(el);
    el.parentElement = this;
    el.parentNode = this;
    el.isConnected = true;
    return el;
  }
  insertBefore(el, ref) {
    if (!ref || ref.parentElement !== this) return this.appendChild(el);
    if (el.parentElement) el.remove();
    const idx = this.children.indexOf(ref);
    this.children.splice(idx, 0, el);
    el.parentElement = this;
    el.parentNode = this;
    el.isConnected = true;
    return el;
  }
  get nextSibling() {
    const p = this.parentElement;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return i >= 0 ? (p.children[i + 1] || null) : null;
  }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(e => e !== this);
    this.parentElement = null;
    this.parentNode = null;
    this.isConnected = false;
  }
  /* 真实 DOM 的 removeChild／replaceChild：各分片摘自己的样式表走的是 parentNode.removeChild，夹具少了它就会把
     「摘不掉」误报成泄漏（try/catch 吞掉 TypeError） */
  removeChild(el) {
    const i = this.children.indexOf(el);
    if (i < 0) { const err = new Error('NotFoundError: The node to be removed is not a child of this node'); err.name = 'NotFoundError'; throw err; }
    this.children.splice(i, 1);
    el.parentElement = null;
    el.parentNode = null;
    el.isConnected = false;
    return el;
  }
  replaceChild(el, ref) {
    const i = this.children.indexOf(ref);
    if (i < 0) { const err = new Error('NotFoundError'); err.name = 'NotFoundError'; throw err; }
    if (el.parentElement) el.remove();
    ref.parentElement = null; ref.parentNode = null; ref.isConnected = false;
    this.children[i] = el;
    el.parentElement = this; el.parentNode = this; el.isConnected = true;
    return ref;
  }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  querySelector(k) {
    const hit = selectAll(this, k)[0];
    if (hit) return hit;
    if (!this.queries.has(k)) {
      const n = new Element();
      n.ownerDoc = this.ownerDoc;
      this.queries.set(k, n);
    }
    return this.queries.get(k);
  }
  querySelectorAll(k) { return selectAll(this, k); }
  cloneNode() { const c = new Element(this.tagName); c.className = this.className; return c; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
  focus() { if (this.ownerDoc) this.ownerDoc.activeElement = this; }
  setSelectionRange(a, b) { this.selRange = [a, b]; }
  blur() { if (this.ownerDoc && this.ownerDoc.activeElement === this) this.ownerDoc.activeElement = null; }
}

function harness(opts = {}) {
  const h = { docFocused: opts.docFocused === undefined ? true : opts.docFocused };
  const window = new Element();
  const body = new Element('body');
  const root = new Element('html');
  root.classes.add('dark');
  Object.assign(window, { innerWidth: opts.innerWidth || 1200, innerHeight: opts.innerHeight || 800 });
  let panes = [];
  const document = new Element();
  body.ownerDoc = document;
  root.ownerDoc = document;
  Object.assign(document, {
    body,
    documentElement: root,
    hidden: false,
    activeElement: null,
    hasFocus: () => h.docFocused,
    createElement: tag => { const e = new Element(tag); e.ownerDoc = document; return e; },
    getElementById: id => body.children.find(e => e.id === id),
    /* 样式表的选择器（style.xxx）交给真实现：各分片「按选择器找上一代留下的样式表再复用或换掉」
       的去重靠它才走得通；夹具只认几个特例时去重永远落空，会把「每代新建一份」夸大成泄漏 */
    querySelector: (sel) => {
      if (sel === '.zusage-panel.zu-settings.open') {
        return body.children.find(e => e.classList.contains('zusage-panel') && e.classList.contains('zu-settings') && e.classList.contains('open')) || null;
      }
      return /^style\b/.test(sel) ? (genericSelectAll(sel)[0] || null) : null;
    },
    querySelectorAll: selector => {
      const generic = /^style\b/.test(selector) ? genericSelectAll(selector) : [];   // 只放行样式表的选择器：别的选择器照旧走下面的特例（分栏等语义靠它们）
      if (generic.length) return generic;
      if (selector.startsWith('textarea,')) return panes;
      if (selector.includes('role="dialog"')) {
        const out = [];
        const walk = n => { for (const c of n.children) { const r = c.getAttribute('role'); if (r === 'dialog' || r === 'alertdialog') out.push(c); walk(c); } };
        walk(body);
        return out;
      }
      if (selector === '.zu-gear') {
        const out = [];
        const walk = n => {
          for (const c of n.children) {
            if (c.classList.contains('zusage-root') && c.queries.has('.zu-gear')) out.push(c.queries.get('.zu-gear'));
            walk(c);
          }
        };
        walk(body);
        return out;
      }
      return [];
    },
    elementFromPoint: () => panes[0] || body,
  });
  const genericSelectAll = (selector) => {
    const out = [];
    for (const node of [root, body]) {
      try { out.push(...selectAll(node, selector)); } catch (e) { /* 夹具不认的选择器形状：当作没有命中 */ }
    }
    return out;
  };
  const timers = new Map();
  const frames = new Map();
  const observers = [];
  let id = 0;
  const store = new Map(Object.entries(opts.seed || { 'zusage3.sysmonCfg': JSON.stringify({ v: 2, enabled: false }) }));
  const ls = {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  const ctx = vm.createContext({
    window, document, console, Element,
    innerHeight: window.innerHeight, innerWidth: window.innerWidth,
    location: { href: 'file:///fixture' },
    localStorage: ls,
    performance: { now: () => 0 },
    getComputedStyle: el => ({
      borderTopWidth: '1px',
      backgroundColor: el.classList && el.classList.contains('zu-settings-backdrop') ? 'rgba(0, 0, 0, 0.28)' : 'black',
      opacity: el.style.opacity ?? '1',
      display: el.style.display ?? 'block',
      visibility: el.style.visibility ?? 'visible',
      position: el.style.position ?? 'fixed',
      zIndex: el.style.zIndex ?? '2147483646',
    }),
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms, interval: false }); return id; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class {
      constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); }
      observe() { this.connected = true; }
      disconnect() { this.connected = false; }
    },
  });
  const executable = source.replace(
    /\}\)\(\);\s*$/,
    'window.uiTest = { instances: function () { return instances; }, state: function () { return state; }, gen: function () { return MY_GEN; } };})();'
  );
  assert.notEqual(executable, source, '夹具锚点：IIFE 结尾');
  function inject() { window.__zusageOverlay = false; vm.runInContext(executable, ctx); }
  function boot() { for (const [n, t] of [...timers]) if (!t.interval && t.ms === 0) { timers.delete(n); t.fn(); } }
  function setPanes(keys, opts2 = {}) {
    panes = keys.map(k => {
      const card = body.appendChild(new Element());
      card.ownerDoc = document;
      card.style.marginBottom = '0px';
      const e = card.appendChild(new Element('textarea'));
      e.ownerDoc = document;
      e.pid = k;
      e.sid = 'sid_' + k;
      if (opts2.toolbar) {
        const row = card.appendChild(new Element());
        row.className = 'group/toolbar flex items-end gap-3';
      }
      return e;
    });
    return panes;
  }
  function runFrame() {
    const queued = [...frames];
    frames.clear();
    for (const [, fn] of queued) fn();
  }
  function fireIntervals() { for (const [, t] of [...timers]) if (t.interval) t.fn(); }   // 协调器等周期拍各走一拍
  return Object.assign(h, { window, document, root, body, timers, frames, observers, ctx, inject, boot, setPanes, runFrame, fireIntervals });
}
const listenerTotal = (h) => [h.document, h.window, h.body, h.root].reduce((sum, node) => sum + [...node.listeners.values()].reduce((n, list) => n + list.length, 0), 0);
const listenerCount = (node) => [...node.listeners.values()].reduce((n, list) => n + list.length, 0);
/* 从 from 号节点起全部节点上的监听总数：挂在游离节点上的也算——只数 document／window／body／root 会漏掉面板、徽标这些元素自己身上的 */
const listenersEverywhere = (from) => EVERY.slice(from).reduce((sum, node) => sum + listenerCount(node), 0);
const settle = (h) => { h.boot(); h.runFrame(); h.boot(); h.fireIntervals(); h.boot(); h.runFrame(); h.boot(); };

const getSettingsPanels = (h) => h.body.children.filter(c => /zu-settings zusage-panel/.test(c.className || ''));
const getGears = (h) => {
  const bars = [];
  const walk = node => {
    for (const c of node.children) {
      if (/zusage-root/.test(c.className || '')) bars.push(c);
      walk(c);
    }
  };
  walk(h.body);
  return bars.map(b => b.querySelector('.zu-gear'));
};
const openByGear = (h) => {
  const [gear] = getGears(h);
  assert.ok(gear, 'harness sanity: 齿轮就绪');
  gear.focus();
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  const [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), 'harness sanity: 齿轮点击后面板打开');
  return panel;
};
const inside = (panel) => function (sel) {   // 真实 DOM 的 closest：自下而上匹配逗号列表里任一段
  const chains = String(sel).split(',').map((s) => s.trim()).filter(Boolean).map(tokenize);
  if (chains.some((c) => c === null)) return null;
  for (let n = this; n; n = n.parentElement) if (chains.some((c) => matchCompound(n, c))) return n;
  return null;
};
/* 面板里的真实输入面（buildPanel 的产物里与本用例有关的那部分）：滚动体、四个带 data-arc-key 的数值输入、
 * 操作下拉、以及两个没有稳定锚的备注框（焦点路径只能走 nth-of-type 链） */
const ARC_KEYS = ['min_used_percent', 'max_card_expire_min', 'cooldown_min', 'high_water_poll_sec'];
function attachInputs(h, panel) {
  const body = panel.appendChild(new Element('div'));
  body.classList.add('zu-settings-body');
  const inputs = {};
  for (const key of ARC_KEYS) {
    const el = body.appendChild(new Element('input'));
    el.classList.add('zu-arc-num');
    el.setAttribute('data-arc-key', key);
    el.closest = inside(panel);
    inputs[key] = el;
  }
  const op = body.appendChild(new Element('select'));
  op.classList.add('zu-arc-op');
  op.closest = inside(panel);
  const sec = body.appendChild(new Element('div'));
  sec.classList.add('zu-sec');
  const notes = [0, 1].map(() => {
    const t = sec.appendChild(new Element('textarea'));
    t.classList.add('zu-note');
    t.closest = inside(panel);
    return t;
  });
  for (const el of [body, sec, op, ...Object.values(inputs), ...notes]) el.ownerDoc = h.document;
  return { body, inputs, op, notes };
}
/* 模拟主桥的重注入：导出快照 → 摘旧代 → 快照放进 window.__zusagePendingState → 新代启动。
 * 真实面板里的输入框在实例创建时就由 buildPanel 建好；夹具不解析 innerHTML，所以输入面由用例挂上去。
 * openFirst：新代启动后先经齿轮打开面板、挂上输入面，再放行认领后排的那只 0ms（导入）；
 * 缺省：直接放行导入——由导入自己把面板打开（真实流程的形态）。 */
function reloadTo(h, openFirst) {
  const exported = h.window.__zusageExportState();
  const frozen = JSON.parse(JSON.stringify(exported));   // 新代认领时会从快照的 instances 里摘走已认领的那条：事后断言用这份冻结副本
  h.window.__zusageDispose();
  h.window.__zusagePendingState = exported;
  const before = h.window.uiTest.gen();
  h.inject();
  assert.equal(h.window.__zusagePendingState, exported, '新代脚本已执行：快照还在，等本代第一个实例来认领');
  assert.ok(h.window.uiTest.gen() > before, '新代已启动');
  h.boot(); h.runFrame();
  assert.equal(h.window.__zusagePendingState, null, '新代实例已创建并认领：认领即清（导入排在下一个 0ms）');
  assert.equal(exported.instances.length, 0, '认领把已认领的那条从快照里摘走：全部认领完快照为空');   // 跨 realm 的数组不比原型
  if (!openFirst) { h.boot(); h.runFrame(); h.boot(); return { exported: frozen, panel: getSettingsPanels(h)[0] || null, ui: null }; }
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  h.boot();   // 认领后排的那只 0ms：导入
  h.runFrame(); h.boot();
  return { exported: frozen, panel, ui };
}

test('[U01] export: closed panel exports open:false; an open panel exports section, scroll, drafts, focus and selection', () => {
  const h = harness();
  const [composer] = h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  assert.equal(typeof h.window.__zusageExportState, 'function', '文档级导出入口已挂');
  assert.equal(typeof h.window.__zusageUiBusy, 'function', '输入法忙入口已挂');
  assert.equal(h.window.__zusageExportState._zuGen, h.window.uiTest.gen(), '入口带代号');
  const owner = h.window.uiTest.instances()[0].uiOwner();
  assert.equal(typeof owner, 'string');
  const snap = h.window.__zusageExportState();
  assert.equal(snap.schema, 1);
  assert.equal(snap.gen, h.window.uiTest.gen());
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), { schema: 1, gen: snap.gen, instances: [{ owner, pid: 'a', slot: snap.instances[0].slot, open: false,
    section: 'display', scroll: null, focus: null, selection: null, drafts: {}, draftOp: null, fields: null }] },
    '面板关着：只记身份与 open:false（滚动／焦点／草稿都不记）');
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  ui.inputs.min_used_percent.value = '77';
  ui.inputs.max_card_expire_min.value = '6';
  h.window.uiTest.state().arcDirty = { min_used_percent: true };   // 只有 min_used_percent 是用户改过没保存的；max_card_expire_min 的 6 是回填的真值
  ui.body.scrollTop = 321;
  ui.inputs.min_used_percent.focus();
  ui.inputs.min_used_percent.selectionStart = 1;
  ui.inputs.min_used_percent.selectionEnd = 2;
  ui.op.value = 'and';
  h.window.uiTest.state().arcDirty.expire_gate_mode = true;
  const one = h.window.__zusageExportState().instances[0];
  assert.equal(one.open, true);
  assert.equal(one.owner, owner);
  assert.deepEqual(JSON.parse(JSON.stringify(one.drafts)), { min_used_percent: '77' }, '已触发 change 的草稿（arcDirty）照导出；回填的真值不进草稿');
  /* fields：面板里全部可编辑文本类字段的当前值，按稳定路径 */
  assert.deepEqual(JSON.parse(JSON.stringify(one.fields)), {
    '[data-arc-key="min_used_percent"]': '77', '[data-arc-key="max_card_expire_min"]': '6', '[data-arc-key="cooldown_min"]': '',
    '[data-arc-key="high_water_poll_sec"]': '', 'div.zu-settings-body > select.zu-arc-op': 'and',
    'div.zu-settings-body > div.zu-sec > textarea.zu-note:nth-of-type(1)': '', 'div.zu-settings-body > div.zu-sec > textarea.zu-note:nth-of-type(2)': '' },
    '文本／数字输入、下拉、多行文本都按路径记下当前值');
  assert.equal(one.draftOp, 'and', '操作下拉的草稿值');
  assert.deepEqual(JSON.parse(JSON.stringify(one.scroll)), [321, 0]);
  assert.equal(one.focus, '[data-arc-key="min_used_percent"]', '有稳定锚的元素按 data 属性定位');
  assert.deepEqual(JSON.parse(JSON.stringify(one.selection)), [1, 2]);
  assert.equal(one.section, 'display', '分区照记');
  /* 焦点在面板外（宿主输入框）：不记焦点，也不记选区 */
  composer.focus();
  const out = h.window.__zusageExportState().instances[0];
  assert.equal(out.focus, null, '宿主输入框的焦点从不属于这里');
  assert.equal(out.selection, null);
  /* 没有稳定锚的元素：tag.class 的 nth-of-type 链（面板内的 tag.class 路径） */
  ui.notes[1].focus();
  assert.equal(h.window.__zusageExportState().instances[0].focus, 'div.zu-settings-body > div.zu-sec > textarea.zu-note:nth-of-type(2)');
});

test('[U01] hot reload round trip: the new generation reopens the panel on the same section with drafts, scroll, focus and selection intact', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  const section = h.window.__zusageExportState().instances[0].section;
  ui.inputs.min_used_percent.value = '77';
  h.window.uiTest.state().arcDirty = { min_used_percent: true };
  ui.body.scrollTop = 321;
  ui.body.scrollLeft = 12;
  ui.inputs.min_used_percent.focus();
  ui.inputs.min_used_percent.selectionStart = 1;
  ui.inputs.min_used_percent.selectionEnd = 2;
  const before = h.window.__zusageExportState();
  const { exported, panel: panel2, ui: ui2 } = reloadTo(h, true);
  assert.deepEqual(JSON.parse(JSON.stringify(exported)), JSON.parse(JSON.stringify(before)), '导出的是摘旧代前那一刻的快照（原样交给新代）');
  assert.notEqual(panel2, panel, '新代自己的面板节点（旧代面板已随 dispose 关闭并摘出文档）');
  assert.equal(getSettingsPanels(h).length, 1, '文档里只有新代这一份面板');
  assert.equal(h.window.__zusagePendingState, null, '认领一次即清');
  assert.ok(panel2.classList.contains('open'), '上一代面板开着：新代面板照常开着');
  assert.equal(h.window.__zusageExportState().instances[0].section, section, '同一分区');
  assert.equal(ui2.inputs.min_used_percent.value, '77', '未保存的草稿回来了');
  assert.equal(h.window.uiTest.state().arcDirty.min_used_percent, true, '草稿标回 dirty（不被真值回填冲掉）');
  assert.equal(ui2.inputs.max_card_expire_min.value, '', '不是草稿的输入不被旧值污染');
  assert.deepEqual([ui2.body.scrollTop, ui2.body.scrollLeft], [321, 12], '滚动位置回来');
  assert.equal(h.document.activeElement, ui2.inputs.min_used_percent, '文档有焦点：焦点落回原输入框');
  assert.deepEqual(ui2.inputs.min_used_percent.selRange, [1, 2], '选区回来');
  assert.equal(h.window.__zusageExportState._zuGen, h.window.uiTest.gen(), '导出入口属于新代');
  assert.equal(h.window.__zusageUiBusy._zuGen, h.window.uiTest.gen(), '输入法入口属于新代');
  assert.equal(h.window.uiTest.instances().length, 1, '新代只有一个实例（旧代实例不混进新代的实例表）');
  /* 没有稳定锚的焦点元素同样往返 */
  ui2.notes[1].focus();
  const again = reloadTo(h, true);
  assert.equal(again.exported.instances[0].focus, 'div.zu-settings-body > div.zu-sec > textarea.zu-note:nth-of-type(2)');
  assert.equal(h.document.activeElement, again.ui.notes[1], 'nth-of-type 路径在新代面板里解析到同一个位置的元素');
});

test('[U01] the import itself opens a panel that was open in the old generation, on the same section', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  openByGear(h);
  const section = h.window.__zusageExportState().instances[0].section;
  const { panel } = reloadTo(h, false);
  assert.ok(panel && panel.classList.contains('open'), '面板由导入打开（上一代开着）');
  assert.equal(h.window.__zusageExportState().instances[0].section, section, '同一分区');
  assert.equal(h.window.__zusagePendingState, null, '认领一次即清');
});

test('[U01] focus is restored only while the document still has focus; a closed panel stays closed; a foreign owner is left alone', () => {
  /* 文档没有焦点（用户切到了别的应用）：不抢焦点 */
  const h = harness({ docFocused: false });
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  ui.inputs.cooldown_min.value = '9';
  h.window.uiTest.state().arcDirty = { cooldown_min: true };
  ui.inputs.cooldown_min.focus();
  assert.equal(h.document.activeElement, ui.inputs.cooldown_min, '夹具：焦点记录仍在文档上');
  const { ui: ui2 } = reloadTo(h, true);
  assert.equal(ui2.inputs.cooldown_min.value, '9', '草稿照常回来');
  assert.notEqual(h.document.activeElement, ui2.inputs.cooldown_min, '文档没有焦点：不把焦点抢回来');
  /* 面板关着：新代不替用户打开 */
  const k = harness();
  k.setPanes(['a'], { toolbar: true });
  k.inject(); k.boot(); k.runFrame();
  const exported = k.window.__zusageExportState();
  assert.equal(exported.instances[0].open, false);
  const closed = reloadTo(k, false);
  assert.equal(closed.panel, null, '上一代面板关着：新代面板不打开');
  assert.equal(k.window.__zusagePendingState, null, '快照已被本代实例认领（open:false 的快照恢复成「不开」）');
  /* owner 对不上（布局变了）：不认领、不抛错，快照留在原地 */
  const m = harness();
  m.setPanes(['a'], { toolbar: true });
  m.inject(); m.boot(); m.runFrame();
  m.window.__zusageDispose();
  m.window.__zusagePendingState = { schema: 1, gen: 1, instances: [{ owner: 'set-zz-9', pid: 'zz', slot: 0, open: true, section: null, scroll: [5, 0], focus: null, selection: null, drafts: { min_used_percent: '1' }, draftOp: null }] };
  m.inject(); m.boot(); m.runFrame(); m.boot(); m.runFrame(); m.boot();
  assert.equal(getSettingsPanels(m).length, 0, '别人的面板状态不会被套到本窗');
  assert.equal(m.window.__zusagePendingState.instances[0].owner, 'set-zz-9', '快照原样留着');
  /* 形状不对的快照：当没有，不影响新代运行 */
  const n = harness();
  n.setPanes(['a'], { toolbar: true });
  for (const bad of [{}, { schema: 1, instances: 'x' }, { schema: 1, instances: [null] }, { schema: 1, instances: [{ owner: 'set-0-a', open: 'yes', drafts: 7 }] }, 'text', 42]) {
    n.window.__zusagePendingState = bad;
    n.inject(); n.boot(); n.runFrame(); n.boot(); n.runFrame();
    assert.equal(typeof n.window.__zusageExportState, 'function', '坏快照不影响新代运行：' + JSON.stringify(bad));
    assert.equal(n.window.uiTest.instances().length, 1, '实例照常建立：' + JSON.stringify(bad));
    n.window.__zusageDispose();
  }
  /* 恢复过程自己抛错：新代照常运行 */
  const q = harness();
  q.setPanes(['a'], { toolbar: true });
  q.inject(); q.boot(); q.runFrame();
  q.window.__zusageDispose();
  q.window.__zusagePendingState = { schema: 1, gen: 1, instances: [{ owner: 'set-0-a', pid: 'a', slot: 0, open: true, section: null, scroll: [5, 0], focus: '[data-arc-key="min_used_percent"]', selection: [1, 2], drafts: { min_used_percent: '1' }, draftOp: null }] };
  q.inject(); q.boot(); q.runFrame(); q.boot(); q.runFrame(); q.boot();
  assert.equal(typeof q.window.__zusageExportState, 'function');
  assert.equal(q.window.uiTest.instances().length, 1);
});

test('[U01] a reload landing between adoption and the deferred import still carries the user state (a throttled tab can hold that 0ms timer for about a second)', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  const ui = attachInputs(h, openByGear(h));
  ui.inputs.min_used_percent.value = '66';
  h.window.uiTest.state().arcDirty = { min_used_percent: true };   // 改过没保存的草稿
  const exported = h.window.__zusageExportState();
  h.window.__zusageDispose();
  h.window.__zusagePendingState = exported;
  h.inject(); h.boot(); h.runFrame();   // 实例已建、快照已认领；导入的那只 0ms 还挂着
  assert.equal(h.window.__zusagePendingState, null, '认领即清');
  const again = h.window.__zusageExportState();   // 这一刻重注入前主桥取到的快照（信封形状，与线上一致）
  const mid = again.instances[0];
  assert.equal(mid.open, true, '还没导入的实例导出的是认领到的那份快照，不是「面板还关着」的现状');
  assert.deepEqual(JSON.parse(JSON.stringify(mid.drafts)), { min_used_percent: '66' });
  assert.equal(mid.fields['[data-arc-key="min_used_percent"]'], '66');
  // 就在这一刻又热更新一次（真页面 100 次连注时在后台节流的标签页里实测遇到的窗口）：用户的状态照样带过去
  h.window.__zusageDispose();
  h.window.__zusagePendingState = again;
  h.inject(); h.boot(); h.runFrame();   // 第三代实例已建、已认领；导入的 0ms 还挂着
  const panel2 = openByGear(h);          // 夹具里面板节点要点击才建出来
  const ui2 = attachInputs(h, panel2);   // 夹具不解析 innerHTML：输入面由用例挂上（真页面里输入面随面板建好），再让导入跑
  h.boot(); h.runFrame(); h.boot();
  assert.ok(panel2.classList.contains('open'), '连注两次之后面板仍开着');
  assert.equal(ui2.inputs.min_used_percent.value, '66', '草稿仍在');
  assert.equal(h.window.uiTest.state().arcDirty.min_used_percent, true, '草稿标回 dirty');
  // 导入跑过之后：导出回到按现状算（认领扣着的那份已清）
  const live = h.window.__zusageExportState().instances[0];
  assert.equal(live.drafts.min_used_percent, '66');
  assert.notEqual(live, again.instances[0]);
  h.window.__zusageDispose();
  h.window.__zusagePendingState = { schema: 1, gen: 1, instances: [{ owner: 'set-0-a', pid: 'a', slot: 0, open: false, section: null, scroll: null, focus: null, selection: null, drafts: {}, draftOp: null }] };
  h.inject(); h.boot(); h.runFrame(); h.boot(); h.runFrame(); h.boot();
  assert.equal(h.window.uiTest.instances()[0].exportUiState().open, false, '快照里面板本来就关着：导入后导出如实是关着');
});

test('[U01] a disposed instance exports nothing; a late dispose of the old generation never removes the new generation entries', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  const inst = h.window.uiTest.instances()[0];
  const gen1Dispose = h.window.__zusageDispose, gen1Export = h.window.__zusageExportState, gen1Busy = h.window.__zusageUiBusy;
  const gen1Booted = h.window.__zusageBootedAt;
  assert.equal(typeof h.window.__zusageLocalUpdate, 'function', '实例创建后就地更新入口已挂上（主进程只差 Token／图标数据的发布走它）');
  assert.equal(h.window.__zusageLocalUpdate._zuGen, h.window.uiTest.gen(), '入口属于当前代');
  assert.equal(typeof gen1Booted.at, 'number', '本代建成时刻是个时间戳（部署工具据此记渲染端生效延迟）');
  assert.equal(gen1Booted._zuGen, h.window.uiTest.gen(), '建成时刻属于当前代');
  inst.dispose();
  assert.equal(inst.exportUiState(), null, '已停用的实例不导出');
  assert.equal(inst.importUiState({ open: true }), false, '已停用的实例不恢复');
  assert.deepEqual(JSON.parse(JSON.stringify(h.window.__zusageExportState())), { schema: 1, gen: 1, instances: [] }, '导出入口跳过停用实例');
  /* 常规次序（摘旧代在前、新代在后）：旧代摘掉自己那代的入口，新代挂上自己的 */
  gen1Dispose();
  assert.equal(h.window.__zusageExportState, undefined, '旧代卸载后入口摘掉（新代还没来）');
  assert.equal(h.window.__zusageUiBusy, undefined);
  assert.equal(h.window.__zusageBootedAt, undefined, '旧代卸载后建成时刻摘掉');
  assert.equal(h.window.__zusageLocalUpdate, undefined, '旧代卸载后就地更新入口摘掉（新代还没来）');
  h.inject(); h.boot(); h.runFrame();
  const gen2Export = h.window.__zusageExportState, gen2Busy = h.window.__zusageUiBusy;
  assert.notEqual(gen2Export, gen1Export);
  assert.notEqual(h.window.__zusageBootedAt, gen1Booted, '新代记自己的建成时刻');
  assert.equal(typeof h.window.__zusageLocalUpdate, 'function', '新代挂上自己的就地更新入口');
  /* 旧代的卸载晚于新代启动（清理串晚到的形态）：旧代只摘自己那代的入口 */
  const k = harness();
  k.setPanes(['a'], { toolbar: true });
  k.inject(); k.boot(); k.runFrame();
  const late = k.window.__zusageDispose, oldExport = k.window.__zusageExportState, oldBusy = k.window.__zusageUiBusy, oldBooted = k.window.__zusageBootedAt, oldLocal = k.window.__zusageLocalUpdate;
  assert.equal(typeof oldLocal, 'function', '新代实例创建后就地更新入口已挂上');
  assert.equal(oldLocal._zuGen, k.window.uiTest.gen(), '入口属于当前代');
  k.inject(); k.boot(); k.runFrame();
  const newExport = k.window.__zusageExportState, newBusy = k.window.__zusageUiBusy, newBooted = k.window.__zusageBootedAt, newLocal = k.window.__zusageLocalUpdate;
  assert.notEqual(newLocal, oldLocal, '新代挂自己的入口');
  assert.notEqual(newExport, oldExport);
  assert.notEqual(newBooted, oldBooted);
  late();   // 旧代的卸载晚于新代启动
  assert.equal(k.window.__zusageExportState, newExport, '新代的导出入口还在');
  assert.equal(k.window.__zusageUiBusy, newBusy, '新代的输入法入口还在');
  assert.equal(k.window.__zusageBootedAt, newBooted, '新代的建成时刻还在（旧代只摘自己那代的）');
  assert.equal(k.window.__zusageLocalUpdate, newLocal, '新代的就地更新入口还在（旧代只摘自己那代的）');
  assert.equal(newExport._zuGen, k.window.uiTest.gen());
  assert.equal(k.window.__zusageOverlay, true, '新代仍在（旧代卸载不把新代的在场标记清掉）');
  void gen1Busy;
});

test('[U01] IME composition inside the plugin marks the window busy; composition in the host composer does not', () => {
  const h = harness();
  const [composer] = h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  assert.equal(h.window.__zusageUiBusy(), false, '没有组合在进行');
  const count = (type) => (h.document.listeners.get(type) || []).length;
  const starts = h.document.listeners.get('compositionstart'), ends = h.document.listeners.get('compositionend');
  assert.ok(starts && starts.length >= 1 && ends && ends.length >= 1, '文档级捕获监听已挂');
  const baseline = ['compositionstart', 'compositionend'].map(count);
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  starts[0]({ target: ui.inputs.min_used_percent });
  assert.equal(h.window.__zusageUiBusy(), true, '插件输入框里开始组合：忙');
  starts[0]({ target: ui.notes[0] });
  assert.equal(h.window.__zusageUiBusy(), true, '另一处也在组合：仍忙');
  ends[0]({ target: ui.inputs.min_used_percent });
  assert.equal(h.window.__zusageUiBusy(), true, '还有一处没结束');
  ends[0]({ target: ui.notes[0] });
  assert.equal(h.window.__zusageUiBusy(), false, '全部结束：不忙');
  starts[0]({ target: composer });
  assert.equal(h.window.__zusageUiBusy(), false, '宿主输入框的组合不算：重注入不碰宿主输入，不必等');
  ends[0]({ target: composer });
  ends[0]({ target: ui.notes[0] });
  assert.equal(h.window.__zusageUiBusy(), false, '多余的结束事件不留怪状态');
  starts[0]({ target: null });
  assert.equal(h.window.__zusageUiBusy(), false, '没有目标的异常事件不计数');
  /* 卸载不留监听：连续热更新后文档上的组合监听数不涨 */
  for (let round = 0; round < 5; round++) {
    h.window.__zusageDispose();
    assert.equal(typeof h.window.__zusageUiBusy, 'undefined', '旧代卸载后输入法入口摘掉（第 ' + round + ' 轮）');
    assert.equal(typeof h.window.__zusageExportState, 'undefined', '旧代卸载后导出入口摘掉');
    assert.ok(count('compositionstart') <= baseline[0] - 1 && count('compositionend') <= baseline[1] - 1, '旧代的两只组合监听随卸载摘除（别的功能的同款监听也各自由它们的卸载收走）：' + [count('compositionstart'), count('compositionend')]);
    h.window.__zusageOverlay = false;
    h.inject(); h.boot(); h.runFrame(); h.boot(); h.runFrame();
    assert.deepEqual(['compositionstart', 'compositionend'].map(count), baseline, '新代挂回自己的一对：总数回到基线');
    assert.equal(h.window.__zusageUiBusy(), false, '新代的计数从 0 开始');
  }
});

test('[U01] an input being typed into (no change event yet) is a draft; text fields typed but unsaved travel by value and come back without firing saves', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  /* 喂一帧带核销视图的数据：已保存的 min_used_percent 是 60 */
  h.window.__zusageUpdate({ quota: { autoReset: { enabled: true, dryRun: false, cfg: { min_used_percent: 60, max_card_expire_min: 20, expire_gate_mode: 'and' } } } });
  h.boot(); h.runFrame();
  /* 正在键入、还没失焦（面板的草稿标记是 change 时才打的）：值与已保存的不同才算草稿 */
  ui.inputs.min_used_percent.value = '77';
  ui.inputs.min_used_percent.focus();
  let one = h.window.__zusageExportState().instances[0];
  assert.deepEqual(JSON.parse(JSON.stringify(one.drafts)), { min_used_percent: '77' }, '正在输入的那一格按草稿导出（只认 arcDirty 会漏掉它）');
  assert.deepEqual(JSON.parse(JSON.stringify(h.window.uiTest.state().arcDirty || {})), {}, '导出不改动本代的草稿标记');
  ui.inputs.min_used_percent.value = '60';
  one = h.window.__zusageExportState().instances[0];
  assert.deepEqual(JSON.parse(JSON.stringify(one.drafts)), {}, '值与已保存的相同：不算草稿');
  ui.inputs.min_used_percent.value = '77';
  /* 一个带「保存」按钮的文本框（行情 Token 那种）：键入了还没保存 */
  const token = panel.appendChild(new Element('input'));
  token.classList.add('zu-mkt-tok'); token.setAttribute('type', 'text'); token.closest = inside(panel); token.ownerDoc = h.document;
  token.value = 'sk-test-123';
  /* 勾选框、按钮、禁用字段不进 fields */
  const box = panel.appendChild(new Element('input')); box.setAttribute('type', 'checkbox'); box.checked = true; box.value = 'on';
  const btn = panel.appendChild(new Element('button')); btn.value = 'save';
  const dis = panel.appendChild(new Element('input')); dis.classList.add('zu-disabled-num'); dis.setAttribute('type', 'number'); dis.disabled = true; dis.value = '999';
  one = h.window.__zusageExportState().instances[0];
  /* 同为面板直接子元素的 input 有三个（Token 框、勾选框、禁用框）：路径按同类兄弟序号定位——勾选框与禁用框不进 fields，但序号照它们算 */
  assert.equal(one.fields['input.zu-mkt-tok:nth-of-type(1)'], 'sk-test-123', '未保存的文本按值带走');
  assert.ok(!JSON.stringify(one.fields).includes('999'), '禁用字段不记');
  assert.ok(Object.keys(one.fields).every((k) => !/checkbox|button/i.test(k)), '勾选框与按钮不记');
  const exported = { schema: 1, gen: h.window.uiTest.gen(), instances: [JSON.parse(JSON.stringify(one))] };
  assert.equal(exported.instances[0].fields['[data-arc-key="min_used_percent"]'], '77');
  /* 往返：文本框的值回来；不派发 input／change（监听数不变、草稿标记只来自 drafts） */
  const inputListeners = (panel.listeners.get('input') || []).length, changeListeners = (panel.listeners.get('change') || []).length;
  h.window.__zusageDispose();
  h.window.__zusagePendingState = exported;
  h.window.__zusageOverlay = false;
  h.inject();
  h.boot(); h.runFrame();
  assert.equal(h.window.__zusagePendingState, null, '新代实例已认领');
  const panel2 = openByGear(h);
  const ui2 = attachInputs(h, panel2);
  const token2 = panel2.appendChild(new Element('input'));
  token2.classList.add('zu-mkt-tok'); token2.setAttribute('type', 'text'); token2.closest = inside(panel2); token2.ownerDoc = h.document;
  const dis2 = panel2.appendChild(new Element('input')); dis2.classList.add('zu-disabled-num'); dis2.setAttribute('type', 'number'); dis2.disabled = true; dis2.value = '1';
  h.boot(); h.runFrame(); h.boot();
  assert.equal(token2.value, 'sk-test-123', '键入未保存的文本在新代面板里回来了');
  assert.equal(ui2.inputs.min_used_percent.value, '77', '草稿回来');
  assert.equal(h.window.uiTest.state().arcDirty.min_used_percent, true, '正在输入的那格在新代标回 dirty（回填不再冲掉它）');
  assert.equal(dis2.value, '1', '禁用字段不被写回');
  assert.equal((panel2.listeners.get('input') || []).length, inputListeners, '没有为写回派发 input（不触发保存）');
  assert.equal((panel2.listeners.get('change') || []).length, changeListeners, '没有为写回派发 change');
});

test('[U01] the import ignores inherited keys and non-object drafts／fields', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); h.boot(); h.runFrame();
  const inst = h.window.uiTest.instances()[0];
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  const snap = { owner: inst.uiOwner(), pid: 'a', slot: 0, open: true, section: null, scroll: null, focus: null, selection: null,
    drafts: 'nope', draftOp: 'or', fields: 42 };
  assert.doesNotThrow(() => inst.importUiState(snap));
  assert.equal(h.window.uiTest.state().arcDirty && h.window.uiTest.state().arcDirty.expire_gate_mode, true, 'draftOp 照常生效');
  assert.equal(ui.inputs.min_used_percent.value, '', '形状不对的 drafts／fields 当没有');
  const proto = Object.create({ min_used_percent: '1' }); proto.own = '2';
  assert.doesNotThrow(() => inst.importUiState({ ...snap, drafts: proto }));
  assert.equal(h.window.uiTest.state().arcDirty.min_used_percent, undefined, '原型链上的键不被当成草稿');
  assert.equal(ui.inputs.own, undefined);
});

test('[U02] a session switch between generations: the snapshot waits for its own pane and is never applied to another', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject(); settle(h);
  const panel = openByGear(h);
  const ui = attachInputs(h, panel);
  ui.inputs.min_used_percent.value = '88';
  h.window.uiTest.state().arcDirty = { min_used_percent: true };
  const exported = h.window.__zusageExportState();
  h.window.__zusageDispose();
  h.window.__zusagePendingState = exported;
  h.setPanes(['c'], { toolbar: true });   // 用户切到另一个会话：分栏换了
  h.inject(); settle(h);
  assert.equal(h.window.__zusagePendingState, exported, '别的分栏不认领：快照原地留着');
  assert.equal(getSettingsPanels(h).length, 0, '新会话的面板不被别人的状态打开');
  assert.deepEqual(JSON.parse(JSON.stringify(h.window.uiTest.instances().map((i) => i.uiOwner()))), ['set-0-c']);
  /* 切回原来的会话：它的实例一出现就认领 */
  h.setPanes(['a', 'c'], { toolbar: true });
  for (let i = 0; i < 6 && h.window.uiTest.instances().length < 2; i++) { h.fireIntervals(); h.boot(); h.runFrame(); }
  assert.equal(h.window.uiTest.instances().length, 2, '协调器扫到新分栏并为它建实例');
  h.boot(); h.runFrame(); h.boot();
  assert.equal(h.window.__zusagePendingState, null, '原会话的实例认领了它');
  const [back] = getSettingsPanels(h);
  assert.ok(back && back.classList.contains('open'), '回到原会话：面板与草稿一起回来');
  assert.equal(back.querySelector('.zu-arc-num[data-arc-key="min_used_percent"]').value, '88');
  assert.equal(h.window.uiTest.instances().find((i) => i.uiOwner() === 'set-0-c').exportUiState().open, false, '另一个会话不受影响');
});

test('[B03] 100 hot reloads in one document: listeners, timers, frames and observers come back to the baseline after every generation', () => {
  const from = EVERY.length;
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  /* 页面的节点＝注入浮层之前就有的那些（文档、窗口、body、html、分栏与工具条）。浮层每一代建的节点都算浮层自己的 */
  const page = new Set(EVERY.slice(from));
  const pageListeners = () => [...page].reduce((sum, node) => sum + listenerCount(node), 0);
  const attachedOverlay = () => {   // 此刻还挂在文档树上的浮层节点（从 body 与 html 出发遍历）
    const out = [], walk = (n) => { for (const c of n.children) { if (!page.has(c)) out.push(c); walk(c); } };
    walk(h.body); walk(h.root);
    return out;
  };
  const pageBase = pageListeners();   // 注入之前页面节点身上的监听数
  h.inject(); settle(h);
  assert.ok(listenerTotal(h) > 0 && h.timers.size > 0, '基线非空才有比对意义');
  assert.ok(attachedOverlay().length > 0, '浮层的节点挂在文档树上');
  /* 面板开着（带草稿迁移）走完一代之后的形态当基线：之后每一代都必须回到它——面板打开时设置中心会多挂两只键盘／尺寸监听，那是状态差异不是泄漏 */
  openByGear(h);
  const attach = attachInputs(h, getSettingsPanels(h)[0]);
  attach.inputs.min_used_percent.value = '88';
  /* 卸载之后允许留下的只有「浮层自己的、已脱离文档树的游离节点」（真实页面里随 GC 回收；假 DOM 没有回收，所以改为断言
     每一代留下的游离足迹一模一样、不叠加，新代也从不往旧代的游离节点上挂监听）。页面的节点上一只监听都不能多留，
     文档树上一片浮层节点都不能剩 */
  const liveListeners = () => pageListeners() + attachedOverlay().reduce((sum, node) => sum + listenerCount(node), 0);
  const stale = () => {              // 旧代游离节点：不在页面集合里、此刻也不在文档树上，身上却还有监听
    const attached = new Set(attachedOverlay());
    return EVERY.slice(from).filter((node) => !page.has(node) && !attached.has(node) && listenerCount(node) > 0);
  };
  const footprint = () => ({ page: pageListeners() - pageBase, attached: attachedOverlay().length, timers: h.timers.size, frames: h.frames.size });
  const zero = { page: 0, attached: 0, timers: 0, frames: 0 };
  const reload = () => {
    const exported = h.window.__zusageExportState();
    const frozen = JSON.parse(JSON.stringify(exported));   // 认领会从 exported.instances 里摘走已认领的那条
    h.window.__zusageDispose();
    const rest = footprint(), staleNodes = stale().length, staleListeners = stale().reduce((sum, node) => sum + listenerCount(node), 0);
    h.window.__zusagePendingState = exported;
    h.inject(); settle(h);
    /* 夹具不解析 innerHTML：新代面板里的输入面由用例挂上去，再让新代按同一份快照导入一遍（真实页面里输入面随面板一起建好） */
    const ui = attachInputs(h, getSettingsPanels(h)[0]);
    h.window.uiTest.instances()[0].importUiState(frozen.instances[0]);
    return { rest, ui, staleNodes, staleListeners };
  };
  const first = reload();            // 卸掉的是第 1 代（面板是后来点开的）
  assert.deepEqual(first.rest, zero, '卸载之后：页面的节点回到注入前的监听数、文档树上没有浮层节点、定时器与帧一只不留');
  assert.ok(first.staleNodes > 0, '夹具里游离的浮层节点还在（真实页面里它们随 GC 回收）——下面盯的是它不叠加');
  const snapshot = () => ({ live: liveListeners(), timers: h.timers.size, frames: h.frames.size,
    observers: h.observers.filter((o) => o.connected).length,
    globals: Object.keys(h.window).filter((k) => k.startsWith('__zusage') && k !== '__zusagePendingState').sort().join(",") });   // 快照槽是唯一的固定全局，认领后留空
  const base = snapshot();
  assert.equal(getSettingsPanels(h).length, 1, '面板随状态迁移一直开着');
  let perGeneration = null;          // 面板开着卸掉的一代留下的游离节点数与它们身上的监听数（第 2 代量得，之后每代都必须一样）
  for (let round = 1; round <= 100; round++) {
    const { rest, ui, staleNodes, staleListeners } = reload();
    assert.deepEqual(rest, zero, '第 ' + round + ' 轮卸载之后：页面节点、文档树、定时器、帧都回到零');
    if (perGeneration === null) perGeneration = { nodes: staleNodes - first.staleNodes, listeners: staleListeners - first.staleListeners };
    assert.deepEqual({ nodes: staleNodes - first.staleNodes, listeners: staleListeners - first.staleListeners },
      { nodes: perGeneration.nodes * round, listeners: perGeneration.listeners * round },
      '第 ' + round + ' 轮：每代留下的游离足迹与上一代相同、不叠加，新代没有往旧代的游离节点上挂监听');
    assert.equal(ui.inputs.min_used_percent.value, '88', '第 ' + round + ' 轮：草稿随状态迁移一路带下来');
    assert.deepEqual(snapshot(), base, '第 ' + (round + 2) + ' 代之后回到基线（在用的监听／定时器／帧／观察器／全局入口都不累积）');
    assert.equal(h.window.uiTest.instances().length, 1);
    assert.equal(h.window.__zusageGen, round + 2);
  }
  h.window.__zusageDispose();
  assert.deepEqual({ ...footprint(), observers: h.observers.filter((o) => o.connected).length },
    { ...zero, observers: 0 }, '全部卸载：页面节点、文档树、定时器、帧、观察器都回到零');
  assert.equal(liveListeners(), pageBase, '页面的节点回到注入前的监听数');
});
