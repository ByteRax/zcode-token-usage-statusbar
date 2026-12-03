'use strict';
/**
 * ⚙ 设置面板「关闭态脱离文档」契约（specs/settings-center-v2.md §4 关闭态脱离文档）整源行为回归。
 * 面板只在打开期间是文档节点：创建后与每次关闭后整树脱离 body，打开瞬间由 openSettings 挂回，
 * 关闭（✕ / Esc / 移动外点 / toggle / dispose）在摘 .open 的同一处整树摘离；监听只绑一次。
 * 夹具为 overlay-settings-center-e2e 同款整源 VM harness（纪律见 .zcode/rules/tests.md §2：
 * Element 暴露、performance.now 冻结为 0、回链不可枚举防差分炸弹）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OVERLAY_PATH = path.join(__dirname, '..', 'overlay.js');
const source = fs.readFileSync(OVERLAY_PATH, 'utf8');

class Element {
  constructor(tag = 'div') {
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
    this.textContent = '';
    this.innerHTML = '';
    this.isConnected = true;
    this.hidden = false;
    this.offsetWidth = 920;
    this.offsetHeight = 720;
    this.scrollHeight = 900;
    this.clientHeight = 500;
    this.scrollTop = 0;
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
    if (k === 'data-session-id') return !!this.sid;
    return Object.prototype.hasOwnProperty.call(this.dataset, k);
  }
  getAttribute(k) {
    if (k === 'data-pane-id') return this.pid;
    if (k === 'data-session-id') return this.sid;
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
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  querySelector(k) {
    if (!this.queries.has(k)) {
      const n = new Element();
      n.ownerDoc = this.ownerDoc;
      this.queries.set(k, n);
    }
    return this.queries.get(k);
  }
  querySelectorAll() { return []; }
  cloneNode() { const c = new Element(this.tagName); c.className = this.className; return c; }
  getBoundingClientRect() { return { top: 600, bottom: 650, left: 20, right: 520, width: 500, height: 50 }; }
  focus() { if (this.ownerDoc) this.ownerDoc.activeElement = this; }
}

function harness(opts = {}) {
  const window = new Element();
  const body = new Element('body');
  const root = new Element('html');
  root.classes.add('dark');
  Object.assign(window, { innerWidth: opts.innerWidth || 1200, innerHeight: opts.innerHeight || 800 });
  if (opts.mobileMode) window.__zusageMobileMode = true;
  let panes = [];
  const document = new Element();
  body.ownerDoc = document;
  root.ownerDoc = document;
  Object.assign(document, {
    body,
    documentElement: root,
    hidden: false,
    activeElement: null,
    createElement: tag => { const e = new Element(tag); e.ownerDoc = document; return e; },
    getElementById: id => body.children.find(e => e.id === id),
    querySelector: sel => {
      if (sel.includes('data-testid="settings-page"')) {
        const hit = body.children.find(e => e.getAttribute('data-testid') === 'settings-page');
        return hit || null;
      }
      if (sel === '.zusage-panel.zu-settings.open') {
        return body.children.find(e => e.classList.contains('zusage-panel') && e.classList.contains('zu-settings') && e.classList.contains('open')) || null;
      }
      return null;
    },
    querySelectorAll: selector => {
      if (selector.startsWith('textarea,')) return panes;
      if (selector.includes('role="dialog"')) {
        const out = [];
        const walk = n => { for (const c of n.children) { const r = c.getAttribute('role'); if (r === 'dialog' || r === 'alertdialog') out.push(c); walk(c); } };
        walk(body);
        return out;
      }
      if (selector.includes('settings-page')) {
        const out = [];
        const walk = n => {
          for (const c of n.children) {
            if (c.getAttribute('data-testid') === 'settings-page' || c.hasAttribute('data-settings-content-frame') || c.hasAttribute('data-settings-panel-frame')) out.push(c);
            walk(c);
          }
        };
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
  if (opts.mobileMode) {
    document.currentScript = {
      __zusagePlatformApi: {
        apiVersion: 1,
        functions: {
          supportsFeature: id => id === 'mobileScriptLink',
          prepareFrame: d => d,
          selectView: () => null,
          publishPaneDemand() {},
          startLiveSpeed: () => () => {},
          onDisplayPrefsChanged() {},
        },
      },
    };
  }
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
    'window.v2Test = { instances: function() { return instances; }, coord: function() { return zuSettingsCoord; }, setBarTheme: function(t) { setBarTheme(t); }, openResmon: function(sub) { return zuRcTipOpenSettings(sub); }, state: function() { return state; }, lsKeys: function() { return LS; } };})();'
  );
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
        row.ownerDoc = document;
        card.toolbarRow = row;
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
  function fireDoc(type, ev) {
    for (const fn of document.listeners.get(type) || []) fn(ev);
  }
  return { window, document, root, body, timers, frames, observers, ctx, inject, boot, setPanes, runFrame, fireDoc };
}

function getSettingsPanels(h) {
  return h.body.children.filter(c => /zu-settings zusage-panel/.test(c.className || ''));
}
function getSubPanels(h) {
  return h.body.children.filter(c => /zu-sub-pop zusage-panel/.test(c.className || ''));
}
function getBackdrops(h) {
  return h.body.children.filter(c => (c.className || '').includes('zu-settings-backdrop'));
}
function getGears(h) {
  const bars = [];
  const walk = node => {
    for (const c of node.children) {
      if (/zusage-root/.test(c.className || '')) bars.push(c);
      walk(c);
    }
  };
  walk(h.body);
  return bars.map(b => b.querySelector('.zu-gear'));
}
function gearClick(gear) {
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
}
function escKey(panel) {
  for (const fn of panel.listeners.get('keydown') || []) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  }
}
function panelClick(panel, closestSel, dataset) {
  const nav = { dataset: Object.assign({}, dataset), getAttribute: () => null, hasAttribute: () => false, closest: () => null };
  const hit = closestSel === '.zu-navitem'
    ? { closest: s => (s === '.zu-navitem' ? nav : null) }
    : (closestSel ? { closest: s => (s === closestSel ? {} : null) } : { closest: () => null });
  for (const fn of panel.listeners.get('click') || []) fn({ target: hit, stopPropagation() {}, preventDefault() {} });
}

test('创建后与每次关闭后：设置面板整树不在文档，子代理浮层与遮罩登记不受影响', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  assert.equal(getSettingsPanels(h).length, 0, '创建后（从未打开）面板不在 body');
  assert.equal(getSubPanels(h).length, 1, '子代理浮层仍按既有行为常挂 body');
  assert.equal(h.document.querySelector('.zusage-panel.zu-settings.open'), null, '全局 .open 查询在关闭态查不到面板');

  const [gear] = getGears(h);
  gearClick(gear);
  const [panel] = getSettingsPanels(h);
  assert.ok(panel, '齿轮点击后面板挂回 body');
  assert.equal(panel.classList.contains('open'), true, '挂回即带 .open');
  assert.equal(panel.getAttribute('aria-modal'), 'true', '桌面模态语义不变');
  const bds = getBackdrops(h);
  assert.equal(bds.length, 1);
  assert.ok(bds[0].nextSibling === panel, '遮罩仍插在活动面板正前方');
  panel.__zuDetachMarker = 1;

  escKey(panel);
  assert.equal(panel.classList.contains('open'), false);
  assert.equal(getSettingsPanels(h).length, 0, 'Esc 关闭后面板整树脱离文档');
  assert.equal(getBackdrops(h).length, 1, '遮罩按既有行为保留在文档（隐藏态）');

  gearClick(gear);
  const [panel2] = getSettingsPanels(h);
  assert.ok(panel2 === panel, '复开挂回的是同一节点（监听不重建不重复绑定）');
  assert.equal(panel2.__zuDetachMarker, 1);
  assert.equal(getBackdrops(h)[0].nextSibling === panel2, true, '复开时遮罩重排至面板正前方');
  h.window.__zusageDispose();
});

test('统一入口与资源中心直达路径同样先挂回再打开', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  const [gear] = getGears(h);
  assert.equal(typeof gear.__zuOpenSettings, 'function', 'gear 挂统一入口');

  gear.__zuOpenSettings({});
  let [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), '__zuOpenSettings 打开即挂回');
  gearClick(gear);   // toggle 关闭
  assert.equal(getSettingsPanels(h).length, 0, 'toggle 关闭即脱离');

  h.window.v2Test.openResmon('perf');
  [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), 'zuRcTipOpenSettings 直达路径打开即挂回');
  assert.equal(h.window.v2Test.state().settingsSec, 'resmon');
  gearClick(gear);
  assert.equal(getSettingsPanels(h).length, 0);
  h.window.__zusageDispose();
});

test('关闭路径逐条覆盖：✕、Esc（桌面）；面板外 mousedown（移动非模态）', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  const [gear] = getGears(h);

  gearClick(gear);
  let [panel] = getSettingsPanels(h);
  panelClick(panel, '.zu-settings-close');
  assert.equal(getSettingsPanels(h).length, 0, '✕ 关闭即脱离文档');

  gearClick(gear);
  [panel] = getSettingsPanels(h);
  escKey(panel);
  assert.equal(getSettingsPanels(h).length, 0, 'Esc 关闭即脱离文档');

  const hm = harness({ mobileMode: true, innerWidth: 390, innerHeight: 844 });
  hm.setPanes(['m'], { toolbar: true });
  hm.inject();
  hm.boot();
  const [gearM] = getGears(hm);
  gearClick(gearM);
  const [panelM] = getSettingsPanels(hm);
  assert.ok(panelM && panelM.classList.contains('open'), '移动模式打开挂回');
  assert.equal(panelM.getAttribute('aria-modal'), 'false', '移动模式非模态');
  hm.fireDoc('mousedown', { target: new Element() });
  assert.equal(getSettingsPanels(hm).length, 0, '移动模式面板外 mousedown 关闭并脱离');
  hm.window.__zusageDispose();
  h.window.__zusageDispose();
});

test('反复开关 5 次后齿轮单击仍只切换一次（监听不重复绑定），切分区保持打开且 zusage3.sec 持久化', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  const [gear] = getGears(h);
  for (let i = 0; i < 5; i++) {
    gearClick(gear);
    assert.equal(getSettingsPanels(h).length, 1, '第 ' + (i + 1) + ' 次打开挂回');
    escKey(getSettingsPanels(h)[0]);
    assert.equal(getSettingsPanels(h).length, 0, '第 ' + (i + 1) + ' 次关闭摘离');
  }
  gearClick(gear);
  const [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), '5 次循环后单击齿轮仍打开（处理器未被重复绑定）');

  panelClick(panel, '.zu-navitem', { sec: 'rotator' });
  assert.equal(h.window.v2Test.state().settingsSec, 'rotator', '导航点击切到 rotator 分区');
  assert.equal(h.ctx.localStorage.getItem('zusage3.sec'), 'rotator', '选择持久化 zusage3.sec');
  assert.equal(getSettingsPanels(h).length, 1, '切分区不关闭面板（既有行为），面板保持在文档');
  assert.equal(panel.classList.contains('open'), true);
  h.window.__zusageDispose();
});

test('dispose 后文档里没有面板节点', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  const [gear] = getGears(h);
  gearClick(gear);
  assert.equal(getSettingsPanels(h).length, 1);
  h.window.__zusageDispose();
  assert.equal(getSettingsPanels(h).length, 0, 'dispose 后面板不在文档');
  assert.equal(getBackdrops(h).length, 0, 'dispose 移除单例遮罩');
  assert.equal(getSubPanels(h).length, 0, 'dispose 摘除子代理浮层');
  assert.equal(h.body.children.filter(e => /zusage/.test(e.className || '')).length, 0, '无插件 DOM 残留');
});
