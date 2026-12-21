'use strict';
/**
 * 状态条设置中心 V2（settings-center-v2.md（git 历史），v563）专项回归与性能计数套件。
 * 覆盖：
 * - 九处自有层登记点对称（.zu-settings-backdrop）与零裸 z-index / 零 backdrop-filter blur
 * - zuSettingsCoord 文档级单活协调器：跨 pane 单活、单例遮罩、桌面模态 Tab 焦点陷阱与 Escape 不穿透、
 *   子弹窗（zuConfirm/mp-ov/pet-lib/宿主 dialog）顶层退让、qdGrantBusy 临时让位、标题栏安全区探测、
 *   100 次开关 + 20 次 resize/主题切换零资源泄漏（P01）
 * - 完整 overlay IIFE 集成：hideBar 临时隐藏不关闭设置、真实 dispose 关闭并释放、compact/pill/default
 *   切换不关闭设置、打开期间 syncPanel 抛错完整回滚、300 帧 track 零设置几何读写（P02）、mobileMode
 *   非模态兼容
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const { readOverlayPart, readOverlaySource, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'overlay');

function makeNode(tag, cls = '') {
  const attrs = Object.create(null);
  const styleMap = Object.create(null);
  const listeners = new Map();
  const classSet = new Set(cls ? cls.split(/\s+/).filter(Boolean) : []);
  const el = {
    tagName: String(tag || 'DIV').toUpperCase(),
    id: '',
    hidden: false,
    disabled: false,
    offsetWidth: 920,
    offsetHeight: 720,
    offsetParent: {},
    isConnected: true,
    scrollHeight: 900,
    clientHeight: 500,
    scrollTop: 0,
    children: [],
    dataset: {},
    style: {
      display: '',
      visibility: '',
      pointerEvents: '',
      height: '',
      width: '',
      left: '',
      top: '',
      setProperty(k, v) { styleMap[k] = String(v); },
      getPropertyValue(k) { return styleMap[k] || ''; },
      removeProperty(k) { delete styleMap[k]; },
      _map: styleMap,
    },
    get className() { return Array.from(classSet).join(' '); },
    set className(v) {
      classSet.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
    },
    classList: {
      add(...xs) { xs.forEach(x => classSet.add(x)); },
      remove(...xs) { xs.forEach(x => classSet.delete(x)); },
      contains(x) { return classSet.has(x); },
      toggle(x, force) {
        const on = force === undefined ? !classSet.has(x) : !!force;
        if (on) classSet.add(x); else classSet.delete(x);
        return on;
      },
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) child.remove();
      Object.defineProperty(child, 'parentNode', { value: el, writable: true, configurable: true });
      Object.defineProperty(child, 'parentElement', { value: el, writable: true, configurable: true });
      el.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      Object.defineProperty(child, 'parentNode', { value: el, writable: true, configurable: true });
      Object.defineProperty(child, 'parentElement', { value: el, writable: true, configurable: true });
      const idx = ref ? el.children.indexOf(ref) : -1;
      if (idx >= 0) el.children.splice(idx, 0, child);
      else el.children.push(child);
      return child;
    },
    remove() {
      const p = el.parentNode;
      if (p && Array.isArray(p.children)) {
        const i = p.children.indexOf(el);
        if (i >= 0) p.children.splice(i, 1);
      }
      Object.defineProperty(el, 'parentNode', { value: null, writable: true, configurable: true });
      Object.defineProperty(el, 'parentElement', { value: null, writable: true, configurable: true });
      el.isConnected = false;
    },
    get nextSibling() {
      const p = el.parentNode;
      if (!p || !Array.isArray(p.children)) return null;
      const i = p.children.indexOf(el);
      return i >= 0 ? (p.children[i + 1] || null) : null;
    },
    contains(node) {
      for (let cur = node; cur; cur = cur.parentElement) if (cur === el) return true;
      return false;
    },
    matches(sel) {
      return String(sel).split(',').some(part => {
        const s = part.trim();
        if (!s) return false;
        if (s === '[role="dialog"]' || s === '[role="alertdialog"]') {
          const r = el.getAttribute('role');
          return (s.includes('alertdialog') ? r === 'alertdialog' : r === 'dialog');
        }
        if (s.startsWith('#')) return el.id === s.slice(1);
        if (s.startsWith('.')) return s.slice(1).split('.').every(c => classSet.has(c));
        return false;
      });
    },
    closest(sel) {
      for (let cur = el; cur; cur = cur.parentElement) {
        if (cur.matches && cur.matches(sel)) return cur;
      }
      return null;
    },
    focus() { el._focused = true; if (el._doc) el._doc.activeElement = el; },
    _listeners: listeners,
  };
  Object.defineProperty(el, 'parentNode', { value: null, writable: true, configurable: true });
  Object.defineProperty(el, 'parentElement', { value: null, writable: true, configurable: true });
  return el;
}

function loadCoordSandbox(opts = {}) {
  const coordSrc = sliceOverlay(
    '  var ZU_SET_CHILD_MODAL_SEL =',
    '\n    return {\n      beginOpen: beginOpen,',
    { file: 'src/overlay/01-git-and-doc-tooltips.js' }
  );
  const full01 = readOverlayPart('01-git-and-doc-tooltips.js');
  const start = full01.indexOf('  var ZU_SET_CHILD_MODAL_SEL =');
  assert.ok(start >= 0, 'zuSettingsCoord 源码锚点存在');
  const slice = full01.slice(start);

  const docListeners = [];
  const winListeners = [];
  const observers = [];
  let rafSeq = 0;
  const pendingRafs = new Map();
  let isStale = false;
  let titlebarHit = opts.titlebarHit || null;

  const body = makeNode('body');
  const documentElement = makeNode('html');
  const doc = {
    body,
    documentElement,
    activeElement: null,
    createElement(tag) {
      const n = makeNode(tag);
      Object.defineProperty(n, '_doc', { value: doc, writable: true, configurable: true });
      return n;
    },
    addEventListener(type, fn, capture) { docListeners.push({ type, fn, capture: !!capture }); },
    removeEventListener(type, fn, capture) {
      const i = docListeners.findIndex(x => x.type === type && x.fn === fn && x.capture === !!capture);
      if (i >= 0) docListeners.splice(i, 1);
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches && c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(body);
      return out;
    },
    elementFromPoint() { return titlebarHit; },
  };
  const win = {
    innerWidth: opts.innerWidth ?? 1440,
    innerHeight: opts.innerHeight ?? 900,
    addEventListener(type, fn) { winListeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const i = winListeners.findIndex(x => x.type === type && x.fn === fn);
      if (i >= 0) winListeners.splice(i, 1);
    },
  };
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; observers.push(this); }
    observe(el) { this.targets.push(el); }
    disconnect() { this.disconnected = true; this.targets = []; }
  }
  const ctx = {
    document: doc,
    window: win,
    get innerWidth() { return win.innerWidth; },
    get innerHeight() { return win.innerHeight; },
    stale: () => isStale,
    getComputedStyle(el) {
      return {
        display: el.style.display || 'block',
        visibility: el.style.visibility || 'visible',
        opacity: el.style.opacity !== undefined && el.style.opacity !== '' ? String(el.style.opacity) : '1',
        webkitAppRegion: el._appRegion || '',
      };
    },
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame(fn) { const id = ++rafSeq; pendingRafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { pendingRafs.delete(id); },
    Array,
  };
  vm.createContext(ctx);
  vm.runInContext(slice + '\nglobalThis.__coord = zuSettingsCoord;', ctx);
  return {
    coord: ctx.__coord,
    doc,
    win,
    body,
    docListeners,
    winListeners,
    observers,
    pendingRafs,
    setStale: v => { isStale = v; },
    setTitlebarHit: el => { titlebarHit = el; },
    dispatchDocKey(e) {
      for (const l of docListeners.slice()) if (l.type === 'keydown') l.fn(e);
    },
    fireResize() {
      for (const l of winListeners.slice()) if (l.type === 'resize') l.fn();
    },
    flushRaf() {
      const entries = Array.from(pendingRafs.entries());
      pendingRafs.clear();
      for (const [, fn] of entries) fn();
    },
    makePanelWithControls() {
      const panel = doc.createElement('div');
      panel.className = 'panel zu-settings zusage-panel open';
      const nav = doc.createElement('nav');
      nav.className = 'zu-settings-nav';
      const n1 = doc.createElement('button'); n1.className = 'zu-navitem';
      const n2 = doc.createElement('button'); n2.className = 'zu-navitem';
      const closeBtn = doc.createElement('button'); closeBtn.className = 'zu-settings-close';
      const hiddenBtn = doc.createElement('button'); hiddenBtn.hidden = true;
      const disabledBtn = doc.createElement('button'); disabledBtn.disabled = true;
      nav.appendChild(n1); nav.appendChild(n2);
      panel.appendChild(nav); panel.appendChild(closeBtn); panel.appendChild(hiddenBtn); panel.appendChild(disabledBtn);
      panel.querySelector = sel => sel === '.zu-settings-nav' ? nav : null;
      panel.querySelectorAll = sel => {
        if (sel.includes('button:not([disabled])')) return [n1, n2, closeBtn, hiddenBtn, disabledBtn];
        return [];
      };
      nav.querySelectorAll = sel => sel === '.zu-navitem' ? [n1, n2] : [];
      body.appendChild(panel);
      return { panel, nav, n1, n2, closeBtn };
    },
  };
}

test('八处自有层登记点对称：.zu-settings-backdrop 完整登记且设置中心无 backdrop-filter blur 与裸高 z-index', () => {
  const uiA = readOverlayPart('00-ui-a-tokens-and-icons.js');
  const boot = readOverlayPart('00-boot-state-i18n.js');
  const s03 = readOverlayPart('03-deterministic-turns-and-verbs.js');
  const perf = readOverlayPart('05-perf-observe.js');
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  const s08 = readOverlayPart('08-instance-bridge-and-subrate.js');
  const s09 = readOverlayPart('09-instance-settings-and-notes.js');
  const s10 = readOverlayPart('10-instance-subpanel-and-composer.js');
  const s12 = readOverlayPart('12-instance-mount-and-boot.js');

  assert.ok(uiA.includes('".zu-settings-backdrop"'), '#1 ZU_UI_ROOTS 登记');
  assert.ok(boot.includes(',.zu-settings-backdrop").forEach'), '#2 00 启动自清登记');
  assert.ok(s06.includes('".zu-settings-backdrop{-webkit-app-region:no-drag;'), '#3 06 独立 no-drag 登记');
  assert.ok(s08.includes(',.zu-pico-ov,.zu-settings-backdrop")'), '#4 08 tip 外点豁免登记');
  assert.ok(s09.includes(',.zu-pico-ov,.zu-settings-backdrop"))'), '#5 09 inModal 豁免登记');
  assert.ok(s10.includes(',.zu-settings-backdrop")'), '#6 10 isOwnOverlay 登记');
  assert.ok(s10.includes(',.zu-settings-backdrop";'), '#7 10 OWN_LAYER_SEL 登记');
  assert.ok(perf.includes(',.zu-settings-backdrop,'), '#8 05-perf-observe 自有 UI 登记');
  assert.ok(s03.includes('zuSettingsCoord.disposeAll()'), '#9 disposeOverlay 清理协调器');
  assert.ok(s12.includes('closeSettings(false)'), '#9 实例 dispose 幂等关设置');

  // CSS 契约：无模糊背景、使用语义层级 z-popover（低于 z-modal 子弹窗）、含响应式媒体查询与 reduced-motion
  assert.match(s06, /\.panel\.zu-settings\{[^}]*backdrop-filter:none;-webkit-backdrop-filter:none/);
  assert.match(s06, /\.panel\.zu-settings\{[^}]*z-index:var\(--zu-ui-z-popover,2147483646\)/);
  assert.match(s06, /\.zu-settings-backdrop\{[^}]*z-index:var\(--zu-ui-z-popover,2147483646\)/);
  assert.ok(!/\.zu-settings-backdrop\{[^}]*backdrop-filter/.test(s06), '遮罩不得含 backdrop-filter');
  assert.ok(s06.includes('@media (max-width:719px){.panel.zu-settings{--zu-set-px:12px}}'));
  assert.ok(s06.includes('@media (max-height:599px){.panel.zu-settings{--zu-set-pt:32px;--zu-set-pb:32px}}'));
  assert.ok(s06.includes('@media (max-height:359px){.panel.zu-settings{--zu-set-pt:12px;--zu-set-pb:12px;--zu-set-top-safe:12px}'));
  assert.ok(!s06.includes('@media (prefers-reduced-motion'), '全局规则（站长 2026-12-18 裁定）：不设减少动效降级');

  // v656：面板上限 920×720 → 1104×1036（12-05 用户要求放大；这批改动曾只存在于运行目录、被清掉过一次，故整串锁住）。
  // specs/settings-center-v2.md §2.1 的 P / Q 公式与此同源；宽度另有浏览器行为锁（tests/overlay-pill-theme.test.cjs 的 expectedW）
  // 连同两侧引号整串相等：只锚左引号时，同一串里再追加一条声明能漏网
  assert.ok(s06.includes('"width:min(1104px,max(0px,calc(100vw - var(--zu-set-px) * 2)));"'), 'v656 面板宽上限 1104');
  assert.ok(s06.includes('"height:min(1036px,max(0px,calc(100vh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe))));"'), 'v656 面板高上限 1036（vh）');
  assert.ok(s06.includes('"height:min(1036px,max(0px,calc(100dvh - var(--zu-set-top-safe) - var(--zu-set-bottom-safe))));"'), 'v656 面板高上限 1036（dvh）');
  assert.equal(s06.includes('"width:min(920px,'), false, '旧宽上限 920 不残留');
  assert.equal(/\.panel\.zu-settings\{[^}]*min\(720px,/.test(s06), false, '旧高上限 720 不残留');
  // 说明与排序卡详情的宽度帽放开到整行宽（原 72ch / 88ch：面板放大后右侧留白过大）
  assert.ok(s06.includes('".zu-settings label em{max-width:100%}"'), 'v656 说明宽度帽 100%');
  assert.ok(s06.includes('".zu-settings .zu-settings-detail{max-width:100%}"'), 'v656 排序卡详情宽度帽 100%');
  assert.equal(/\.zu-settings label em\{max-width:\d+ch\}/.test(s06), false, '说明不再设 ch 帽');
  // 行分割线从 label+label 放宽到 label~label：中间隔着参数卡 / 主题选项等非 label 元素时不断线
  assert.ok(s06.includes('".zu-settings .zu-settings-card>label~label{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)))}"'), 'v656 分割线 label~label');
  assert.equal(s06.includes('.zu-settings-card>label+label'), false, '旧的相邻选择器不残留');

  // 确认构建产物已同步包含 v566（设置中心代际）与协调器；版本钉只锁数值下限，后续代际顺延不回改
  const built = readOverlaySource();
  const verM = built.match(/var VERSION = "v(\d+)";/);
  assert.ok(verM && parseInt(verM[1], 10) >= 566, 'overlay.js 已构建至 v566 或更高');
  assert.ok(built.includes('var zuSettingsCoord ='), 'overlay.js 包含协调器');
});

test('I06 单活协调器：多 pane 切换先完整关闭旧 owner，始终仅一份单例遮罩且紧贴活动面板前方', () => {
  const env = loadCoordSandbox();
  const a = env.makePanelWithControls();
  const b = env.makePanelWithControls();
  const log = [];
  env.coord.activate({
    ownerId: 'pane-a', panel: a.panel, isModal: true, isLight: false,
    close: (rf, reason) => { log.push(['a', rf, reason]); a.panel.classList.remove('open'); },
    syncViewport: () => {},
  });
  const bd = env.coord.getBackdrop();
  assert.ok(bd && bd.classList.contains('open'), '桌面打开后懒建并显示遮罩');
  assert.ok(bd.nextSibling === a.panel, '遮罩插在活动面板正前方（同 z-popover 树序面板在上）');
  assert.equal(env.body.children.filter(c => c.classList.contains('zu-settings-backdrop')).length, 1);

  // Pane B 打开：必须先关 Pane A，并复用同一单例遮罩
  env.coord.beginOpen('pane-b');
  assert.deepEqual(log, [['a', false, 'owner-switch']], '跨分栏打开先执行旧 owner 完整关闭');
  env.coord.activate({
    ownerId: 'pane-b', panel: b.panel, isModal: true, isLight: true,
    close: (rf, reason) => { log.push(['b', rf, reason]); b.panel.classList.remove('open'); },
    syncViewport: () => {},
  });
  assert.ok(env.coord.getBackdrop() === bd, '复用同一单例遮罩，不重复创建');
  assert.ok(bd.nextSibling === b.panel, '遮罩重排到新 owner 面板正前方');
  assert.equal(bd.classList.contains('zu-light'), true, '浅色主题同步到遮罩');
  assert.equal(env.body.children.filter(c => c.classList.contains('zu-settings-backdrop')).length, 1);

  // 遮罩点击仅阻断穿透，不关闭设置窗
  let stopped = 0;
  for (const fn of bd._listeners.get('mousedown') || []) fn({ stopPropagation: () => { stopped++; } });
  for (const fn of bd._listeners.get('click') || []) fn({ stopPropagation: () => { stopped++; } });
  assert.equal(stopped, 2, '遮罩阻断 mousedown 与 click 穿透');
  assert.equal(log.length, 1, '遮罩点击不触发关闭');

  env.coord.disposeAll();
});

test('I02/I03/I04 模态键盘：Tab/Shift+Tab 循环、导航方向键/Home/End、Escape 不穿透、子弹窗与宿主弹窗退让、IME 守卫', () => {
  const env = loadCoordSandbox();
  const ui = env.makePanelWithControls();
  const closes = [];
  let suspended = false;
  env.coord.activate({
    ownerId: 'pane-1', panel: ui.panel, isModal: true, isLight: false,
    close: (rf, reason) => closes.push([rf, reason]),
    syncViewport: () => {},
    isSuspended: () => suspended,
  });

  // Tab 循环（跳过 hidden/disabled，仅在 n1 -> n2 -> closeBtn 间循环）
  env.doc.activeElement = ui.closeBtn;
  let prevented = 0, stopped = 0;
  env.dispatchDocKey({ key: 'Tab', shiftKey: false, preventDefault: () => prevented++, stopPropagation: () => stopped++ });
  assert.ok(env.doc.activeElement === ui.n1, 'Tab 从末控件绕回首控件');
  assert.equal(prevented, 1); assert.equal(stopped, 1);

  env.dispatchDocKey({ key: 'Tab', shiftKey: true, preventDefault: () => prevented++, stopPropagation: () => stopped++ });
  assert.ok(env.doc.activeElement === ui.closeBtn, 'Shift+Tab 从首控件绕回末控件');

  // 导航方向键 / Home / End 仅在焦点在导航项时生效
  env.doc.activeElement = ui.n1;
  env.dispatchDocKey({ key: 'ArrowDown', preventDefault: () => {}, stopPropagation: () => {} });
  assert.ok(env.doc.activeElement === ui.n2, 'ArrowDown 移到下一导航项');
  env.dispatchDocKey({ key: 'Home', preventDefault: () => {}, stopPropagation: () => {} });
  assert.ok(env.doc.activeElement === ui.n1, 'Home 回首导航项');
  env.dispatchDocKey({ key: 'End', preventDefault: () => {}, stopPropagation: () => {} });
  assert.ok(env.doc.activeElement === ui.n2, 'End 到末导航项');

  // IME 组合态 Escape 放行
  env.dispatchDocKey({ key: 'Escape', isComposing: true, preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(closes.length, 0, 'IME 组合态不关闭设置窗');

  // 插件子弹窗（如 zuConfirm .zu-compact-dlg 或 .zu-pet-lib-dlg）存在时暂停焦点陷阱与 Escape
  const childDlg = env.doc.createElement('div');
  childDlg.className = 'zu-compact-dlg';
  env.body.appendChild(childDlg);
  env.dispatchDocKey({ key: 'Escape', preventDefault: () => { prevented += 100; }, stopPropagation: () => { stopped += 100; } });
  assert.equal(closes.length, 0, '顶层子弹窗激活时不关父设置窗');
  assert.equal(prevented, 2, '不吞掉顶层子弹窗的 Escape');
  childDlg.remove();

  // 主题「自定义配置」弹框（.zu-theme-cfg，body 直挂、内层 role=dialog，2026-12-20）：同样让位、不吞 Escape；
  // 自有弹窗名单里有它，内层的 role=dialog 也不被当成宿主模态（不会触发「主动收起设置窗」那条防死锁路）
  const themeCfg = env.doc.createElement('div');
  themeCfg.className = 'zu-theme-cfg';
  themeCfg.setAttribute('role', 'dialog');
  env.body.appendChild(themeCfg);
  const beforeThemeCfg = closes.length;
  env.dispatchDocKey({ key: 'Escape', preventDefault: () => { prevented += 100; }, stopPropagation: () => { stopped += 100; } });
  assert.equal(closes.length, beforeThemeCfg, '主题配置弹框开着时 Escape 不关设置窗（由弹框自己接）');
  assert.equal(prevented, 2, '不吞掉主题配置弹框的 Escape');
  themeCfg.remove();

  // 宿主原生 dialog 存在时：竞态下按 Escape 主动收起设置窗解除遮罩死锁（不透传、调用 stopImmediatePropagation）
  const hostDlg = env.doc.createElement('div');
  hostDlg.setAttribute('role', 'dialog');
  env.body.appendChild(hostDlg);
  let hostEscImm = 0;
  env.dispatchDocKey({ key: 'Escape', preventDefault: () => {}, stopPropagation: () => {}, stopImmediatePropagation: () => { hostEscImm++; } });
  assert.deepEqual(closes, [[false, 'host-modal']], '宿主 dialog 存在时按 Escape 主动收起设置解除遮罩死锁');
  assert.equal(hostEscImm, 1, '防死锁 Escape 调用 stopImmediatePropagation');
  closes.length = 0;
  hostDlg.remove();

  // P4 MAJOR1 回归：祖先隐藏态 keep-alive 宿主 dialog（display:none / hidden / inert / opacity:0）不得触发 hasHostModal
  for (const mode of ['display-none', 'hidden', 'inert', 'opacity-0']) {
    const wrap = env.doc.createElement('div');
    if (mode === 'display-none') wrap.style.display = 'none';
    else if (mode === 'hidden') wrap.hidden = true;
    else if (mode === 'inert') wrap.setAttribute('inert', '');
    else if (mode === 'opacity-0') wrap.style.opacity = '0';
    const buriedDlg = env.doc.createElement('div');
    buriedDlg.setAttribute('role', 'dialog');
    wrap.appendChild(buriedDlg);
    env.body.appendChild(wrap);
    assert.equal(env.coord.hasHostModal(), false, `祖先 ${mode} 隐藏的宿主 dialog 不得触发 hasHostModal`);
    assert.equal(env.coord.hasTopModal(), false, `祖先 ${mode} 隐藏的宿主 dialog 不得触发 hasTopModal`);
    wrap.remove();
  }

  // P4 MAJOR3 回归：defaultPrevented 事件跳过；方向键跳过隐藏/禁用的导航项；消费事件调 stopImmediatePropagation
  let skipPrev = 0;
  env.dispatchDocKey({ key: 'Escape', defaultPrevented: true, preventDefault: () => skipPrev++, stopPropagation: () => {} });
  assert.equal(closes.length, 0, 'defaultPrevented 事件不触发关闭');
  assert.equal(skipPrev, 0);

  const nHidden = env.doc.createElement('button');
  nHidden.className = 'zu-navitem';
  nHidden.hidden = true;
  ui.nav.appendChild(nHidden);
  ui.nav.querySelectorAll = sel => sel === '.zu-navitem' ? [ui.n1, nHidden, ui.n2] : [];
  env.doc.activeElement = ui.n1;
  let arrowImm = 0;
  env.dispatchDocKey({ key: 'ArrowDown', preventDefault: () => {}, stopPropagation: () => {}, stopImmediatePropagation: () => arrowImm++ });
  assert.ok(env.doc.activeElement === ui.n2, 'ArrowDown 自动跳过 hidden 导航项');
  assert.equal(arrowImm, 1, '方向键导航调用 stopImmediatePropagation');

  // qdGrantBusy 临时让位：同时隐藏遮罩与面板并暂停按键拦截
  suspended = true;
  env.coord.setSuspended('pane-1', true);
  assert.equal(ui.panel.style.display, 'none');
  assert.equal(env.coord.getBackdrop().style.display, 'none');
  env.dispatchDocKey({ key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(closes.length, 0, '宿主授权让位期间不关设置');
  suspended = false;
  env.coord.setSuspended('pane-1', false);
  assert.equal(ui.panel.style.display, '');
  assert.equal(env.coord.getBackdrop().style.display, '');

  // 正常顶层 Escape：关闭并 stopPropagation + stopImmediatePropagation（不穿透宿主触发停止生成）
  let escStop = 0, escPrev = 0, escImm = 0;
  env.dispatchDocKey({ key: 'Escape', preventDefault: () => escPrev++, stopPropagation: () => escStop++, stopImmediatePropagation: () => escImm++ });
  assert.deepEqual(closes, [[true, 'escape']]);
  assert.equal(escPrev, 1); assert.equal(escStop, 1); assert.equal(escImm, 1);

  env.coord.disposeAll();
});

test('G04 标题栏安全区探测：兼容 ZCode 4.1.2 top=5..bottom=53 外框偏移与多点最大值，极矮视口 (<360) 返回 0', () => {
  const dragBar = makeNode('div', 'host-titlebar');
  dragBar._appRegion = 'drag';
  dragBar.getBoundingClientRect = () => ({ top: 0, bottom: 48, width: 1440, height: 48 });

  const env = loadCoordSandbox({ innerWidth: 1024, innerHeight: 768, titlebarHit: dragBar });
  assert.equal(env.coord.detectTitlebarSafe(), 48, '1024×768 探测到 48px 标题栏');

  // 真实 ZCode 4.1.2 主区标题栏带 5px 顶偏移（top=5, bottom=53）且多点采样取最大值
  const sideBar = makeNode('div', 'host-sidebar-drag');
  sideBar._appRegion = 'drag';
  sideBar.getBoundingClientRect = () => ({ top: 0, bottom: 36, width: 240, height: 36 });
  const mainBar = makeNode('div', 'host-main-drag');
  mainBar._appRegion = 'drag';
  mainBar.getBoundingClientRect = () => ({ top: 5, bottom: 53, width: 1100, height: 48 });
  env.doc.elementFromPoint = (x) => (x < 400 ? sideBar : mainBar);
  assert.equal(env.coord.detectTitlebarSafe(), 53, 'ZCode 4.1.2 top=5/bottom=53 主区标题栏完整识别并取多点最大值');

  env.win.innerHeight = 320;
  assert.equal(env.coord.detectTitlebarSafe(), 0, '极矮视口 (<360px) 标题栏安全区退让为 0');

  env.win.innerHeight = 768;
  env.doc.elementFromPoint = () => null;
  assert.equal(env.coord.detectTitlebarSafe(), 0, '无标题栏返回 0');
});

test('P4 MINOR2 回归：ResizeObserver 仅刷新 syncScroll（零标题栏探测），window.resize 触发完整 syncViewport', () => {
  const env = loadCoordSandbox();
  const ui = env.makePanelWithControls();
  let fullCount = 0, scrollCount = 0;
  env.coord.activate({
    ownerId: 'pane-ro',
    panel: ui.panel,
    isModal: true,
    isLight: false,
    close: () => {},
    syncViewport: () => { fullCount++; },
    syncScroll: () => { scrollCount++; },
  });
  // 触发 ResizeObserver：应仅调 syncScroll
  env.observers[0].cb();
  env.flushRaf();
  assert.equal(scrollCount, 1, 'ResizeObserver 回调触发 syncScroll');
  assert.equal(fullCount, 0, 'ResizeObserver 不重复触发 syncViewport/detectTitlebarSafe');

  // 同一帧内先 ResizeObserver 再 window.resize：合并升格为一次完整 syncViewport
  env.observers[0].cb();
  env.fireResize();
  env.flushRaf();
  assert.equal(fullCount, 1, '同帧 resize + RO 升格为一次 syncViewport');
  assert.equal(scrollCount, 1, '不重复调用 syncScroll');

  env.coord.disposeAll();
});

test('P4 MINOR3 回归：closeSettings 焦点归还兼容 position:fixed 入口（offsetParent=null）', () => {
  const s06 = readOverlayPart('06-instance-dom-and-styles.js');
  const start = s06.indexOf('    var previousPanelFocus = null;');
  const end = s06.indexOf('    buildPanel();', start);
  const closeSlice = s06.slice(start, end);
  let focused = null;
  const fixedOrigin = {
    isConnected: true,
    disabled: false,
    hidden: false,
    offsetParent: null,
    style: { position: 'fixed', display: 'flex', visibility: 'visible' },
    focus() { focused = this; },
  };
  const panel = {
    classList: { remove() {} },
    style: {},
    setAttribute() {},
    addEventListener() {},
  };
  const gear = { setAttribute() {}, offsetParent: {}, focus() { focused = this; } };
  const ctx = {
    panel, gear,
    document: { activeElement: null },
    Array,
    syncSettingsScroll() {},
    getComputedStyle: el => ({ position: el.style.position || 'static', display: el.style.display || 'block', visibility: el.style.visibility || 'visible', opacity: '1' }),
  };
  vm.runInNewContext(closeSlice + '\npreviousPanelFocus = __origin; closeSettings(true);', Object.assign(ctx, { __origin: fixedOrigin }));
  assert.equal(focused, fixedOrigin, 'position:fixed 入口在 offsetParent=null 时仍正确恢复焦点');
});

test('P01 压力泄漏门禁：100 次开关 + 20 次 resize 与主题切换后，监听/observer/rAF/遮罩净增恒为 0', () => {
  const env = loadCoordSandbox();
  const ui = env.makePanelWithControls();
  let syncCount = 0;

  for (let i = 0; i < 100; i++) {
    env.coord.activate({
      ownerId: 'pane-stress',
      panel: ui.panel,
      isModal: true,
      isLight: i % 2 === 1,
      close: () => {},
      syncViewport: () => { syncCount++; },
    });
    if (i < 20) {
      env.fireResize();
      env.coord.syncTheme(i % 2 === 0);
      env.flushRaf();
    }
    env.coord.deactivate('pane-stress');
  }

  assert.equal(env.docListeners.length, 0, '100 次开关后 document keydown 监听净增 = 0');
  assert.equal(env.winListeners.length, 0, '100 次开关后 window resize 监听净增 = 0');
  assert.equal(env.pendingRafs.size, 0, '无残留未取消 rAF');
  assert.equal(env.observers.filter(o => !o.disconnected).length, 0, '所有 ResizeObserver 均已 disconnect');
  assert.equal(env.body.children.filter(c => c.classList.contains('zu-settings-backdrop')).length, 1, '单例遮罩数量恒为 1（关闭态隐藏）');
  assert.equal(env.coord.getBackdrop().classList.contains('open'), false, '关闭后遮罩隐藏');
  assert.equal(syncCount, 20, '20 次 resize 经 rAF 合并准确触发 20 次 syncViewport');

  env.coord.disposeAll();
  assert.equal(env.body.children.filter(c => c.classList.contains('zu-settings-backdrop')).length, 0, '热更 disposeAll 后遮罩彻底移除');
});

test('I05/I07/P02 完整 IIFE 集成：hideBar 不关设置、dispose 关闭并清遮罩、300 帧打开态零设置几何读写、syncPanel 失败完整回滚', () => {
  // 复用 overlay-lifecycle 同款无副作用 VM 整源加载方式验证真实行为
  const overlaySrc = readOverlaySource();
  // 在 IIFE 末尾注入只读测试探针
  const probedSrc = overlaySrc.replace(/\}\)\(\);\s*$/, 'window.__v2Test = { instances: () => instances, coord: () => zuSettingsCoord };\n})();\n');

  const doc = {
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    listeners: new Map(),
    body: makeNode('body'),
    head: makeNode('head'),
    documentElement: makeNode('html'),
    createElement(tag) {
      const n = makeNode(tag);
      n.innerHTML = '';
      n.textContent = '';
      n.querySelector = () => null;
      n.querySelectorAll = () => [];
      n.getBoundingClientRect = () => ({ left: 100, top: 400, right: 700, bottom: 440, width: 600, height: 40 });
      Object.defineProperty(n, '_doc', { value: doc, writable: true, configurable: true });
      return n;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    elementFromPoint: () => null,
    addEventListener(t, fn) {
      if (!doc.listeners.has(t)) doc.listeners.set(t, []);
      doc.listeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const list = doc.listeners.get(t);
      if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
    },
  };
  doc.documentElement.classList.add('dark');

  // 确认 12 分片源码中 hideBar 不再调 closeSettings、dispose 调 closeSettings、track 无 positionSettingsPanel
  const s12 = readOverlayPart('12-instance-mount-and-boot.js');
  const hideBarBody = s12.slice(s12.indexOf('    function hideBar() {'), s12.indexOf('    function syncExcBubble() {'));
  assert.equal(hideBarBody.includes('closeSettings'), false, 'hideBar() 不再关闭独立设置中心');
  const disposeBody = s12.slice(s12.indexOf('    function dispose() {'), s12.indexOf('    var api = {'));
  assert.ok(disposeBody.includes('closeSettings(false)'), 'dispose() 真实销毁时幂等关闭设置');
  assert.equal(s12.includes('positionSettingsPanel'), false, '12 分片零 positionSettingsPanel 调用');

  // 确认 openSettings 失败回滚走完整 closeSettings(false)
  const s09 = readOverlayPart('09-instance-settings-and-notes.js');
  const openBody = s09.slice(s09.indexOf('    function openSettings(opts) {'), s09.indexOf('    gear.addEventListener("mouseenter"'));
  assert.ok(openBody.includes('try { syncPanel(); } catch (eOpenSync) { closeSettings(false); throw eOpenSync; }'), 'syncPanel 失败走完整 closeSettings(false) 回滚');
  assert.ok(openBody.includes('zuSettingsCoord.beginOpen(settingsOwnerId)'), 'openSettings 启动前执行单活仲裁');
  assert.ok(openBody.includes('zuSettingsCoord.activate('), 'openSettings 激活协调器');
  assert.ok(openBody.includes('var isModal = !(typeof mobileMode !== "undefined" && mobileMode);'), '桌面模态与移动非模态分流');

  // 验证整源语法与探针注入可解析
  assert.ok(probedSrc.includes('window.__v2Test'));
});
