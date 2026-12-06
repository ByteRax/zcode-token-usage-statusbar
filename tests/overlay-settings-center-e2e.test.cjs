'use strict';
/**
 * 状态条设置中心 V2（settings-center-v2.md（git 历史），v566）整源 IIFE 行为回归。
>>>>>>> origin/main
 * 走完整生产 overlay.js VM 路径（夹具纪律见 docs/rules/tests.md §2：
 * Element 暴露、performance.now 冻结为 0、回链不可枚举防差分炸弹），验证：
 * - I05：齿轮打开→单例遮罩就位、aria-modal=true；hideBar 临时隐藏不关设置；default/pill/compact 切档不关设置
 * - I06：双 pane 同 document 仅一个活动 owner 与一份遮罩；跨分栏打开先完整关闭旧 owner
 * - I07：真实 dispose 关闭并停用遮罩；热更 __zusageDispose 彻底移除遮罩
 * - I09：mobileMode 保持非模态居中（无桌面遮罩、aria-modal=false）
 * - P02：关闭态与打开稳定态各跑 300 个 track 帧，设置专属几何读写新增 = 0 且不解除 cardMode 空闲门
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
  return { window, document, root, body, timers, frames, observers, ctx, inject, boot, setPanes, runFrame };
}

function getSettingsPanels(h) {
  return h.body.children.filter(c => /zu-settings zusage-panel/.test(c.className || ''));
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

test('I05 齿轮打开设置中心：单例遮罩就位、aria-modal=true、hideBar 临时隐藏与 default/pill/compact 切档均不关闭设置', () => {
  const h = harness();
  const [composer] = h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  h.runFrame();
  const [gear] = getGears(h);
  assert.ok(gear, 'harness sanity: 齿轮就绪');

  gear.focus();
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  const [panel] = getSettingsPanels(h);
  assert.ok(panel, '齿轮点击后面板挂回 body（关闭态不在文档）');
  assert.equal(panel.classList.contains('open'), true, '齿轮点击打开设置中心');
  assert.equal(panel.getAttribute('aria-modal'), 'true', '桌面模式设置中心为模态');
  const bds = getBackdrops(h);
  assert.equal(bds.length, 1, '懒建唯一单例遮罩');
  assert.equal(bds[0].classList.contains('open'), true, '遮罩处于打开态');
  assert.ok(bds[0].nextSibling === panel, '遮罩位于活动面板正前方');

  // 模拟 composer 暂离触发 hideBar()：独立设置中心不得关闭
  composer.isConnected = false;
  h.runFrame();
  composer.isConnected = true;
  h.runFrame();
  assert.equal(panel.classList.contains('open'), true, '状态条临时隐藏（hideBar）不关闭设置中心');
  assert.equal(bds[0].classList.contains('open'), true, '遮罩保持打开态');

  // default -> pill -> compact -> default 切档不关闭设置中心
  for (const theme of ['pill', 'compact', 'default']) {
    h.window.v2Test.setBarTheme(theme);
    h.runFrame();
    h.runFrame();
    assert.equal(panel.classList.contains('open'), true, `切换到 ${theme} 档不关闭设置中心`);
  }
  h.window.__zusageDispose();
  assert.equal(getBackdrops(h).length, 0, '热更 __zusageDispose 彻底移除遮罩');
});

test('I06 同 document 双 pane：仅一个活动 owner 与一份遮罩；跨分栏打开先完整关闭旧 owner', () => {
  const h = harness();
  h.setPanes(['a', 'b'], { toolbar: true });
  h.inject();
  h.boot();
  const gears = getGears(h);
  assert.equal(gears.length, 2, '双分栏各有齿轮');
  assert.equal(getSettingsPanels(h).length, 0, '关闭态面板不在文档');

  gears[0].listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  let panels = getSettingsPanels(h);
  assert.equal(panels.length, 1, '打开的 owner 面板挂回文档');
  assert.equal(panels[0].classList.contains('open'), true);
  assert.equal(getBackdrops(h).length, 1);
  assert.ok(getBackdrops(h)[0].nextSibling === panels[0]);

  gears[1].listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  panels = getSettingsPanels(h);
  assert.equal(panels.length, 1, '切分栏打开时旧 owner 自动关闭并脱离文档');
  assert.equal(panels[0].classList.contains('open'), true, '新 owner 打开');
  assert.equal(getBackdrops(h).length, 1, '全 document 始终仅一份单例遮罩');
  assert.ok(getBackdrops(h)[0].nextSibling === panels[0], '单例遮罩重排至新 owner 前方');

  // 真实 dispose 关闭并停用遮罩
  h.window.v2Test.instances()[1].dispose();
  assert.equal(getSettingsPanels(h).length, 0, 'dispose 关闭活动设置并摘离文档');
  assert.equal(getBackdrops(h)[0].classList.contains('open'), false, 'dispose 隐藏遮罩');
  assert.equal(h.window.v2Test.coord().getActive(), null, 'dispose 清空活动 owner');

  h.window.__zusageDispose();
  assert.equal(getBackdrops(h).length, 0, '热更清理移除单例遮罩');
});

test('I09 mobileMode 整源行为：打开设置保持非模态居中（无桌面遮罩、aria-modal=false）', () => {
  const h = harness({ mobileMode: true, innerWidth: 390, innerHeight: 844 });
  h.setPanes(['m'], { toolbar: true });
  h.inject();
  h.boot();
  const [gear] = getGears(h);
  assert.ok(gear, '移动模式实例与齿轮挂载成功');

  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  const [panel] = getSettingsPanels(h);
  assert.ok(panel, '移动模式打开后面板挂回 body');
  assert.equal(panel.classList.contains('open'), true, '移动模式打开设置面板');
  assert.equal(panel.getAttribute('aria-modal'), 'false', '移动模式保持非模态');
  assert.equal(getBackdrops(h).length, 0, '移动模式不挂载桌面阻断遮罩');
  h.window.__zusageDispose();
});

test('P02 300 帧几何计数门禁：关闭态与设置打开稳定态各跑 300 帧，零设置几何读写且不解除 cardMode 空闲门', () => {
  const h = harness();
  const [composer] = h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();

  // 冻结 vm 内部 Date.now（遵循 overlay-lifecycle 夹具纪律）
  const now = { v: Date.now() };
  vm.runInContext('Date.now = () => __now.v;', Object.assign(h.ctx, { __now: now }));

  let composerRectReads = 0;
  const origRect = composer.getBoundingClientRect.bind(composer);
  composer.getBoundingClientRect = () => { composerRectReads++; return origRect(); };

  // 首帧挂载入 cardMode
  h.runFrame();
  assert.ok(composerRectReads >= 1, 'harness sanity: 首帧执行了初始挂载几何读取');

  // 关闭态 300 帧（时钟冻结）：新增读取恒为 0
  const closedBase = composerRectReads;
  for (let i = 0; i < 300; i++) h.runFrame();
  assert.equal(composerRectReads - closedBase, 0, '关闭态 300 帧新增几何读取 = 0');

  // 打开设置中心：再跑 300 帧（时钟冻结），设置中心不解除 cardMode 空闲门，新增几何读取仍 = 0
  const [gear] = getGears(h);
  let barRectReads = 0;
  const bar = composer.parentElement.children.find(c => /zusage-root/.test(c.className || ''));
  assert.ok(bar, 'harness sanity: 状态条已内嵌到输入卡');
  const origBarRect = bar.getBoundingClientRect.bind(bar);
  bar.getBoundingClientRect = () => { barRectReads++; return origBarRect(); };

  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  const [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), '设置中心已打开（打开路径挂回 body）');
  assert.equal(barRectReads, 0, '打开设置中心本身不读 bar.getBoundingClientRect');

  const openComposerBase = composerRectReads;
  const openBarBase = barRectReads;
  for (let i = 0; i < 300; i++) h.runFrame();
  assert.equal(composerRectReads - openComposerBase, 0, '打开稳定态 300 帧 composer 几何读取新增 = 0');
  assert.equal(barRectReads - openBarBase, 0, '打开稳定态 300 帧 bar 几何读取新增 = 0');
  assert.equal(h.window.__zusageDiag.trackErr, undefined, '300 帧运行零 trackErr');

  h.window.__zusageDispose();
});

test('P4 BLOCKER 回归：!composer 早退与 cardMode 空闲门期间宿主 alertdialog / 原生设置页打开时立即收起设置中心与遮罩', () => {
  const h = harness({ innerWidth: 1200, innerHeight: 800 });
  const [composer] = h.setPanes(['a'], { toolbar: true });
  // 支持 modalOpen 读取样式
  h.ctx.getComputedStyle = el => ({
    display: (el && el.style && el.style.display) || 'block',
    visibility: (el && el.style && el.style.visibility) || 'visible',
    opacity: (el && el.style && el.style.opacity !== undefined) ? String(el.style.opacity) : '1',
    position: (el && el.style && el.style.position) || 'static',
    zIndex: (el && el.style && el.style.zIndex) || '0',
    backgroundColor: 'rgb(18,20,26)',
    borderRadius: '12px',
    borderTopWidth: '1px',
    borderTopColor: 'rgb(50,50,50)',
  });
  h.inject();
  h.boot();
  const now = { v: Date.now() };
  vm.runInContext('Date.now = () => __now.v;', Object.assign(h.ctx, { __now: now }));
  h.runFrame();

  const [gear] = getGears(h);

  // 场景 A：composer 断连（!composer 早退路径）+ 宿主弹出 alertdialog + 遮罩
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  const [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), '打开路径挂回 body');
  assert.equal(getBackdrops(h)[0].classList.contains('open'), true);

  composer.isConnected = false;
  const hostDlg = h.document.createElement('div');
  hostDlg.setAttribute('role', 'alertdialog');
  const hostBd = h.document.createElement('div');
  hostBd.style.position = 'fixed';
  hostBd.style.zIndex = '100';
  hostBd.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 });
  h.body.appendChild(hostBd);
  h.body.appendChild(hostDlg);
  now.v += 500; // 越过 modalOpenCached 160ms TTL
  h.runFrame();
  assert.equal(panel.classList.contains('open'), false, '!composer 早退路径下宿主 alertdialog 立即关闭设置中心');
  assert.equal(getBackdrops(h)[0].classList.contains('open'), false, '!composer 早退路径下同步隐藏遮罩，无死锁');
  hostDlg.remove();
  hostBd.remove();
  composer.isConnected = true;
  now.v += 500;
  h.runFrame();

  // 场景 B：cardMode 空闲门冻结时钟内，宿主切入原生设置页（[data-testid="settings-page"]）
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  assert.equal(panel.classList.contains('open'), true);
  const hostSettingsPage = h.document.createElement('div');
  hostSettingsPage.setAttribute('data-testid', 'settings-page');
  h.body.appendChild(hostSettingsPage);
  // 时钟不推进（处于 cardMode 220ms 空闲门早退期）
  h.runFrame();
  assert.equal(panel.classList.contains('open'), false, 'cardMode 空闲门早退期宿主原生设置页打开时立即关闭设置中心');
  assert.equal(getBackdrops(h)[0].classList.contains('open'), false, '空闲门收起设置中心时同步隐藏遮罩');
  hostSettingsPage.remove();

  h.window.__zusageDispose();
});

test('规则 19 守卫节拍：⚙ 面板打开期间只有属性变化（无 body 子层增删）时，宿主 alertdialog 在 250ms 结构探针内被发现并收起设置中心', () => {
  const h = harness({ innerWidth: 1200, innerHeight: 800 });
  const [composer] = h.setPanes(['a'], { toolbar: true });
  // 支持 modalOpen 读取样式
  h.ctx.getComputedStyle = el => ({
    display: (el && el.style && el.style.display) || 'block',
    visibility: (el && el.style && el.style.visibility) || 'visible',
    opacity: (el && el.style && el.style.opacity !== undefined) ? String(el.style.opacity) : '1',
    position: (el && el.style && el.style.position) || 'static',
    zIndex: (el && el.style && el.style.zIndex) || '0',
    backgroundColor: 'rgb(18,20,26)',
  });
  h.inject();
  h.boot();
  const now = { v: Date.now() };
  vm.runInContext('Date.now = () => __now.v;', Object.assign(h.ctx, { __now: now }));
  h.runFrame();

  // 宿主遮罩与「将来会被标成对话框」的既有节点先于面板打开就位：之后只有属性变化，没有子层增删信号
  const futureDlg = h.document.createElement('div');
  const hostBd = h.document.createElement('div');
  hostBd.style.position = 'fixed';
  hostBd.style.zIndex = '100';
  hostBd.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 });
  h.body.appendChild(hostBd);
  h.body.appendChild(futureDlg);
  now.v += 500; // 让子层增删带来的守卫失效与 modalOpen 的 150ms TTL 都结算掉
  h.runFrame();

  const [gear] = getGears(h);
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  const [panel] = getSettingsPanels(h);   // 关闭态整树脱离文档：打开后才查得到
  assert.ok(panel && panel.classList.contains('open'), '打开路径挂回 body');
  now.v += 16; h.runFrame();   // 面板打开当帧：一次性 v566 检测已消费，宿主尚无对话框 → 保持打开
  assert.equal(panel.classList.contains('open'), true, 'no host dialog yet: the panel stays open');

  futureDlg.setAttribute('role', 'alertdialog');   // 仅属性变化
  /* 守卫节拍以面板打开当帧（守卫求值并记时的那一帧）为起点：前一帧 now.v += 16 之后就是打开帧 */
  now.v += 249; h.runFrame();  // 打开帧后 249ms：未到 250ms 探针节拍 → 不发现
  assert.equal(panel.classList.contains('open'), true, '249ms after the open frame: below the 250ms probe cadence, not discovered yet');
  now.v += 1; h.runFrame();    // 打开帧后整 250ms：廉价结构探针（标记计数变化）→ 守卫为真 → v566 检测
  assert.equal(panel.classList.contains('open'), false, 'at exactly 250ms the structural probe finds the host alertdialog and closes the settings center');
  assert.equal(getBackdrops(h)[0].classList.contains('open'), false, 'backdrop hidden together');
  hostBd.remove();
  futureDlg.remove();

  h.window.__zusageDispose();
});

test('P4 MAJOR2 回归：zuRcTipOpenSettings 收编到统一 openSettings({ section: "resmon" })，带未读待重启红点时不误 ack', () => {
  const h = harness();
  h.setPanes(['a'], { toolbar: true });
  h.inject();
  h.boot();
  h.runFrame();

  const [gear] = getGears(h);
  assert.equal(typeof gear.__zuOpenSettings, 'function', 'gear 挂载统一 __zuOpenSettings 供外层分片调用');

  // 触发待重启红点（markerAt > 0 + restartRequired）
  const updSeenKey = h.window.v2Test.lsKeys().updSeen;
  h.window.__zusagePluginUpdate({ restartRequired: true, markerAt: 1700000000000, version: '9.9.9', latest: '9.9.9' });
  const gearDot = gear.querySelector('.zu-gear-dot');
  assert.equal(h.ctx.localStorage.getItem(updSeenKey), null, '前置条件：待重启红点尚未被 ack');
  assert.equal(gearDot.style.display, 'block', '前置条件：齿轮待重启红点亮起');

  // 经资源监控入口打开设置：应直达 resmon 且不误 ack 待重启红点
  h.window.v2Test.openResmon('perf');
  const [panel] = getSettingsPanels(h);
  assert.ok(panel && panel.classList.contains('open'), 'zuRcTipOpenSettings 经统一入口打开设置中心（打开路径挂回 body）');
  assert.equal(h.window.v2Test.state().settingsSec, 'resmon', '直达 resmon 分区而非 update');
  assert.equal(h.ctx.localStorage.getItem(updSeenKey), null, '直达 resmon 分区不得误 ack 待重启红点');
  assert.equal(gearDot.style.display, 'block', '齿轮待重启红点保持亮起');

  // 对照：关闭后改点齿轮普通打开，才应自动落 update 并 ack 红点
  gear.__zuOpenSettings({ toggle: true });
  assert.equal(panel.classList.contains('open'), false);
  gear.listeners.get('click')[0]({ stopPropagation() {}, preventDefault() {} });
  assert.equal(h.window.v2Test.state().settingsSec, 'update', '对照：普通齿轮打开保留待重启红点自动落 update');
  assert.ok(h.ctx.localStorage.getItem(updSeenKey), '对照：落 update 后正常 ack 待重启红点');
  assert.equal(gearDot.style.display, 'none', '对照：ack 后齿轮红点熄灭');

  h.window.__zusageDispose();
});
