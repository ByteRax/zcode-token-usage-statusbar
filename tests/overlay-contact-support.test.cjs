const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* v652 联系与支持弹窗行为套件（specs/contact-support.md）：真 openMpShell/cleanupMpModal/
 * openContactSupportModal 切片直跑，DOM 桩带轻量 HTML 解析（壳与弹窗内容都经 innerHTML 拼接后
 * querySelector）。Image load/error 由测试手动触发；异步回调的生命周期令牌（gen × cardAttempt ×
 * isConnected）是本套件的重点打击面。
 * v864（2026-12-22 用户拍板，取代 12-06 的单视图口径）：三卡（联系我/打赏我/领红包）、二维码可点击放大
 * ——预览层展示标准码、Escape 分层、焦点还回原二维码；仍无保存链、无致谢区。 */

const shellSource = sliceOverlay('    /* 通用弹窗壳：body 级遮罩', '    /* v652 联系与支持弹窗：', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const modalSource = sliceOverlay('    /* v652 联系与支持弹窗：', '    /* 模型选择弹窗：勾选', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const cleanupSource = sliceOverlay('    function cleanupMpModal() {', '    /* 供应商归属', { file: 'src/overlay/09-instance-settings-and-notes.js' });
const assetsSource = readOverlayPart('05-contact-support-assets.js');
const uiSource = readOverlayPart('00-ui-a-tokens-and-icons.js');   // zuIcon/ZU_ICONS：顶层纯声明，可直接进 VM

/* ---------- 最小 DOM 桩（复合选择器 + 轻量 HTML 解析，仿 overlay-quota-detail-dialog） ---------- */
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
  /* 弹窗与壳的 innerHTML 都是机器生成的平衡标签（属性双引号、无自闭合、无 script/style）；
   * <svg>…</svg> 作为不透明叶子整体保留（zuIcon 输出），其余文本按字面收集。 */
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
    } else if (m[0].charCodeAt(1) === 47) {   // </close>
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
      if (el.getAttribute('hidden') !== null) el.hidden = true;   /* 真 DOM：hidden 特性默认不渲染 */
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
    /* children / parentElement 不可枚举：失败断言的全深度差分炸弹（.zcode/rules/tests.md） */
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentElement', { value: null, writable: true, configurable: true });
    this._class = new Set();
    this._attrs = {};
    this.listeners = new Map();
    this.style = { setProperty: (k, v) => { this.style[k] = v; }, removeProperty: (k) => { delete this.style[k]; } };
    this._text = '';
    this.isConnected = false;
    this.draggable = true;
    this.clicked = 0;
  }
  /* hidden 属性／特性同步（真实 DOM 语义）：赋值即增删特性，祖先 [hidden] 判定才可靠 */
  get hidden() { return Object.prototype.hasOwnProperty.call(this._attrs, 'hidden'); }
  set hidden(v) { if (v) this._attrs.hidden = ''; else delete this._attrs.hidden; }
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
    for (const c of this.children) setConnected(c, false);   /* 真 DOM：被替换的旧子树整体断连 */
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
  set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }   /* 真 DOM 语义：替换全部子节点 */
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
  removeAttribute(k) { delete this._attrs[k]; }
  contains(el) { for (let p = el; p; p = p.parentElement) if (p === this) return true; return false; }
  closest(sel) {   /* 复合选择器（tag/.class/[attr]），自本节点向上找 */
    const parts = sel.trim().split(/\s+/);
    for (let n = this; n; n = n.parentElement) if (matchParts(n, parts)) return n;
    return null;
  }
  addEventListener(t, fn) { const a = this.listeners.get(t) || []; a.push(fn); this.listeners.set(t, a); }
  removeEventListener(t, fn) { this.listeners.set(t, (this.listeners.get(t) || []).filter((f) => f !== fn)); }
  dispatch(t, ev = {}) {   /* 真实冒泡：祖先链上的监听也收到同一事件（target 不变）——弹窗级点击委托靠它 */
    const e = Object.assign({ target: this, prevented: false, stopPropagation() {}, preventDefault() {} }, ev);
    for (let n = this; n; n = n.parentElement) (n.listeners.get(t) || []).slice().forEach((fn) => fn.call(n, e));
    return e;
  }
  click() { this.clicked++; this.dispatch('click'); }
  focus() { if (this.__doc) this.__doc.activeElement = this; }
  querySelectorAll(sel) {
    const parts = sel.trim().split(/\s+/);
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (matchParts(c, parts)) out.push(c);
        walk(c);
      }
    };
    walk(this);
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
  /* 每种类型 × 每种样式用不同的占位 data URI：艺术码与标准码必须可区分（变异「预览改取艺术码」要能被杀） */
  const mk = (kind) => ({ artDark: 'data:image/png;base64,' + kind + '-artDark', artLight: 'data:image/png;base64,' + kind + '-artLight', standard: 'data:image/png;base64,' + kind + '-standard' });
  return { contact: mk('contact'), support: mk('support'), redpacket: mk('redpacket') };
}
function mkEnv(opts = {}) {
  const doc = mkDoc();
  const entryBtn = new Element('button');
  entryBtn.className = 'zu-settings-contact';
  entryBtn.__doc = doc;
  entryBtn.isConnected = true;   /* 真实入口按钮在设置面板文档内，还焦守卫按在场放行 */
  const panel = {
    querySelector: (sel) => sel === '.zu-settings-contact' ? entryBtn : null
  };
  const ctx = {
    document: doc,
    panel,
    window: {},
    themeDark: opts.themeDark !== false,
    mpModal: null, mpModalDispose: null, mpModalThemeSync: null, mpWaiters: [],
    L: (zh, en) => (opts.lang === 'en' ? en : zh),
    mEsc: (s) => String(s == null ? '' : s),
    ZU_CS_QR_ASSETS: opts.assets || mkAssets(),
    setTimeout, clearTimeout,
    __entry: entryBtn, __doc: doc
  };
  vm.runInNewContext(uiSource, ctx, { filename: '00-ui-a-tokens-and-icons.js' });
  vm.runInNewContext(cleanupSource + '\n' + shellSource + '\n' + modalSource, ctx, { filename: '09-instance-settings-and-notes.js slices' });
  ctx.open = () => { ctx.__entry.focus(); return ctx.openContactSupportModal(); };
  return ctx;
}
const imgsOf = (ctx, sel) => ctx.__doc.body.querySelectorAll(sel + ' img');   /* 卡片码用 '.zu-cs-card'：弹窗里还有一枚预览层 img */

test('assets shard: nine data URIs (three kinds), png base64 only, no script surface', () => {
  const ctx = { ZU_CS_QR_ASSETS: undefined };
  vm.runInNewContext(assetsSource, ctx);
  const a = ctx.ZU_CS_QR_ASSETS;
  assert.ok(a && a.contact && a.support && a.redpacket);
  for (const kind of ['contact', 'support', 'redpacket']) {
    for (const key of ['artDark', 'artLight', 'standard']) {
      assert.match(a[kind][key], /^data:image\/png;base64,[A-Za-z0-9+/=]+$/, kind + '.' + key);
      assert.ok(Buffer.from(a[kind][key].slice(22), 'base64').length > 1000, kind + '.' + key + ' 非占位字节');
    }
  }
  assert.ok(!/<script|javascript:/i.test(assetsSource), '资产分片无脚本面');
});

const KINDS = ['contact', 'support', 'redpacket'];

test('open: one shared-shell modal, three themed art cards in order, close button focused, preview hidden', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  assert.ok(ov.classList.contains('zu-mp-ov') && ov.classList.contains('zu-cs-ov'));
  assert.equal(ctx.mpModal, ov, '同一弹窗壳单例');
  const cards = ov.querySelectorAll('.zu-cs-card');
  assert.equal(cards.length, 3, '三张卡');
  assert.deepEqual(KINDS.map((k) => ov.querySelector('.zu-cs-card-' + k + ' .zu-cs-card-title').textContent), ['联系我', '打赏我', '领红包'], '标题：联系我、打赏我、领红包');
  const imgs = imgsOf(ctx, '.zu-cs-card');
  assert.equal(imgs.length, 3);
  for (const img of imgs) assert.match(img.src, /^data:image\/png;base64,/);
  assert.ok(ctx.themeDark && imgs.every((i) => i.src === ctx.ZU_CS_QR_ASSETS.contact.artDark || i.src === ctx.ZU_CS_QR_ASSETS.support.artDark || i.src === ctx.ZU_CS_QR_ASSETS.redpacket.artDark), '深色主题取 artDark');
  const boxes = ov.querySelectorAll('[data-zu-cs-box]');
  assert.equal(boxes.length, 3, '三个二维码容器');
  assert.deepEqual(boxes.map((b) => b.getAttribute('data-zu-cs-box')), KINDS, '顺序：联系我、打赏我、领红包');
  assert.equal(ov.querySelectorAll('button').length, 6, '按钮=壳关闭钮 + 三个二维码放大钮 + 一枚名单导航按钮 + 预览层右上「返回」（v867 起预览层无标题行与独立关闭钮，仍无保存/致谢）');
  assert.equal(ov.querySelectorAll('[data-zu-cs-qr]').length, 3, '三枚二维码都是放大按钮');
  assert.match(ov.querySelector('[data-zu-cs-qr="redpacket"]').getAttribute('data-tip'), /点击放大二维码/);
  assert.match(ov.querySelector('[data-zu-cs-qr="redpacket"]').getAttribute('aria-label'), /领红包.*点击放大二维码/);
  assert.ok(ov.querySelector('.zu-cs-card-redpacket svg'), '红包卡标题图标走 zuIcon');
  assert.match(ov.querySelector('.zu-cs-card-redpacket .zu-cs-hint').textContent, /支付宝扫码/);
  const preview = ov.querySelector('.zu-cs-preview');
  assert.ok(preview && preview.hidden === true, '预览层随弹窗创建、默认隐藏');
  assert.equal(ctx.__doc.activeElement.classList.contains('zu-mp-close'), true, '打开聚焦可见关闭按钮');
  assert.equal(ov.querySelector('.zu-mp-title').textContent, '联系与支持');
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), '联系与支持');
  assert.ok(ov.querySelector('.zu-cs-live'), 'live region 存在');
  assert.ok(ov.querySelector('.zu-cs-notice') === null, '致谢区已按用户拍板移除');
  const html = ov.innerHTML;
  for (const bad of ['http://', 'https://', 'wxp://', 'alipay://', 'target="_blank"', 'zu-cs-save', 'zu-cs-back']) assert.ok(!html.includes(bad), '弹窗无 ' + bad);
});

test('reopen while open: no second modal, focus lands on close', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const again = ctx.openContactSupportModal();
  assert.equal(again, ov);
  assert.equal(ctx.__doc.body.querySelectorAll('.zu-mp-ov').length, 1);
  assert.equal(ctx.__doc.activeElement.classList.contains('zu-mp-close'), true);
});

function escEvent() { return { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} }; }

test('esc of the shared shell (no preview open) closes the modal and restores entry focus', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const esc = ov.__zuMpEsc;   // 接管后的 Esc 捕获相监听（v864：预览开着只关预览，否则沿用壳行为）
  const e1 = escEvent();
  esc(e1);
  assert.ok(e1.prevented);
  assert.equal(ctx.mpModal, null, 'Esc 关闭弹窗');
  assert.equal(ov.isConnected, false);
  assert.equal(ctx.__doc.activeElement, ctx.__entry, '关闭还焦入口按钮');
});

test('art error auto-falls back to same-type standard once; standard error gives retry; retry restarts at art', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const contactImg = ov.querySelector('[data-zu-cs-box="contact"] img');
  const supportImg = ov.querySelector('[data-zu-cs-box="support"] img');
  contactImg.dispatch('error');
  assert.equal(contactImg.src, ctx.ZU_CS_QR_ASSETS.contact.standard, '同一 img 自动降级同类型标准码');
  assert.equal(supportImg.src, ctx.ZU_CS_QR_ASSETS.support.artDark, '另一张卡不受影响');
  contactImg.dispatch('error');
  const box = ov.querySelector('[data-zu-cs-box="contact"]');
  assert.ok(box.querySelector('.zu-cs-retry'), '标准码再失败给占位与重试');
  assert.match(box.querySelector('.zu-cs-failtext').textContent, /二维码暂不可用/);
  assert.match(ov.querySelector('.zu-cs-live').textContent, /联系我二维码加载失败/);
  box.querySelector('.zu-cs-retry').click();
  const img2 = ov.querySelector('[data-zu-cs-box="contact"] img');
  assert.ok(img2 && img2 !== contactImg, '重试重建二维码');
  assert.equal(img2.src, ctx.ZU_CS_QR_ASSETS.contact.artDark, '重试从艺术码重新开始');
  img2.dispatch('load');
  assert.equal(ov.querySelector('.zu-cs-live').textContent, '', '恢复后清空播报');
});

test('theme flip: art reloads with other theme asset, stale callbacks ignored', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const staleImg = ov.querySelector('[data-zu-cs-box="contact"] img');
  ctx.themeDark = false;
  ctx.mpModalThemeSync(false);   // 壳主题同步（包装后追加弹窗逻辑）
  assert.equal(ov.querySelector('[data-zu-cs-box="contact"] img').src, ctx.ZU_CS_QR_ASSETS.contact.artLight, '艺术码按新主题重取');
  assert.ok(ov.querySelector('[data-zu-cs-box="contact"] img') !== staleImg);
  staleImg.dispatch('error');
  assert.ok(ov.querySelector('[data-zu-cs-box="contact"] .zu-cs-retry') === null, '旧主题回调作废：error 不改变状态');
  const supportImg = ov.querySelector('[data-zu-cs-box="support"] img');
  assert.equal(supportImg.src, ctx.ZU_CS_QR_ASSETS.support.artLight, '另一张卡同样换装');
});

test('theme flip keeps standard choice: card re-renders as standard (choice kept)', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  ov.querySelector('[data-zu-cs-box="contact"] img').dispatch('error');   // 降级到标准码
  const stdImg = ov.querySelector('[data-zu-cs-box="contact"] img');
  ctx.themeDark = false;
  ctx.mpModalThemeSync(false);
  const after = ov.querySelector('[data-zu-cs-box="contact"] img');
  assert.notEqual(after, stdImg, '换装对标准码卡也重渲染（旧在途回调随 gen 作废，R2 MINOR-1 修复语义）');
  assert.equal(after.src, ctx.ZU_CS_QR_ASSETS.contact.standard, '标准码选择保持：不回跳艺术码（变异 h 的防守用例）');
  assert.equal(after.isConnected, true);
  assert.ok(ov.querySelector('[data-zu-cs-box="contact"] .zu-cs-retry') === null, '有效标准码不进占位');
});

test('theme flip during in-flight standard fallback: subsequent error still lands in retry', () => {
  const assets = mkAssets();
  assets.contact.standard = 'data:image/png;base64,AA==';   // 标准码也将失败
  const ctx = mkEnv({ assets });
  const ov = ctx.open();
  ov.querySelector('[data-zu-cs-box="contact"] img').dispatch('error');   // art 失败 → standard 在途
  ctx.themeDark = false;
  ctx.mpModalThemeSync(false);   // 换装：标准码卡照常重渲染（R2 MINOR-1 修复）
  const stdImg = ov.querySelector('[data-zu-cs-box="contact"] img');
  stdImg.dispatch('error');   // 新标准码也失败 → 必须落 Failed 占位而非被吞
  const box = ov.querySelector('[data-zu-cs-box="contact"]');
  assert.ok(box.querySelector('.zu-cs-retry'), '换装后在途标准码失败仍给占位与重试');
  assert.match(ov.querySelector('.zu-cs-live').textContent, /联系我二维码加载失败/);
});

test('stale img callbacks after close: no state mutation, listeners cleaned', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const escTakenOver = ov.__zuMpEsc;
  const contactImg = ov.querySelector('[data-zu-cs-box="contact"] img');
  assert.equal(ctx.__doc.keydownCaps.length, 3, '壳 Esc（登记后被接管摘除）＋接管后的 Esc ＋ Tab trap');
  ctx.cleanupMpModal();
  assert.equal(ctx.mpModal, null);
  assert.equal(ctx.__doc.keydownRemoved.length, 3, 'Esc（壳原监听＋接管监听）与 Tab 监听同 flag 摘除');
  assert.ok(ctx.__doc.keydownRemoved.some((r) => r[1] === escTakenOver), '接管的 Esc 监听随关壳摘除');
  contactImg.dispatch('error');   // isConnected=false 守卫短路
  contactImg.dispatch('load');
  assert.ok(true, '关闭后的回调不抛错不改状态');
});

test('tab trap wraps focus across the modal buttons', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const trap = ctx.__doc.keydownCaps[2];   // 第三个捕获监听 = tabTrap（前两个是壳 Esc 与接管的 Esc）
  const btns = ov.querySelectorAll('button').filter((b) => !b.closest('.zu-cs-preview'));   /* 预览层隐藏（祖先 [hidden]）时其按钮不进循环 */
  btns[btns.length - 1].focus();
  const e = { key: 'Tab', prevented: false, preventDefault() { this.prevented = true; }, shiftKey: false, stopPropagation() {} };
  trap(e);
  assert.equal(ctx.__doc.activeElement, btns[0], 'Tab 从末位回绕到首位（关闭钮）');
  btns[0].focus();
  const e2 = { key: 'Tab', prevented: false, preventDefault() { this.prevented = true; }, shiftKey: true, stopPropagation() {} };
  trap(e2);
  assert.ok(e2.prevented);
  assert.equal(ctx.__doc.activeElement, btns[btns.length - 1], 'Shift+Tab 从首位回绕到末位');
});

test('light theme open picks artLight assets for all three cards', () => {
  const ctx = mkEnv({ themeDark: false });
  const ov = ctx.open();
  const imgs = imgsOf(ctx, '.zu-cs-card');
  assert.ok(imgs.every((i) => i.src === ctx.ZU_CS_QR_ASSETS.contact.artLight || i.src === ctx.ZU_CS_QR_ASSETS.support.artLight || i.src === ctx.ZU_CS_QR_ASSETS.redpacket.artLight));
});

/* ---------- v685 名单互切导航行（specs/supporters.md）：单视图唯一放宽 = +一枚名单导航按钮 ---------- */
test('v685 supnav row: one nav button at the bottom above the live region; click single-layer switches to the list modal without any request', () => {
  const ctx = mkEnv();
  let reqs = 0;
  ctx.pluginRequest = () => { reqs++; return ''; };   // 计数桩：二维码弹窗零名单请求
  const ov = ctx.open();
  const nav = ov.querySelector('.zu-cs-supnav');
  assert.ok(nav && nav.querySelector('.zu-cs-supnav-btn'), '导航行 + 按钮存在');
  assert.equal(nav.querySelectorAll('button').length, 1, '导航行只有一枚按钮');
  assert.match(nav.querySelector('.zu-cs-supnav-btn').textContent, /查看支持者名单/);
  const kids = nav.parentElement.children;
  assert.equal(kids[kids.indexOf(nav) + 1].classList.contains('zu-cs-live'), true, '导航行紧邻 live region 之前（内容底部）');
  nav.querySelector('.zu-cs-supnav-btn').click();
  assert.equal(reqs, 0, '二维码弹窗不读名单、不发请求');
  assert.ok(ctx.mpModal.classList.contains('zu-sup-ov'), '单层切换到名单弹窗');
  assert.equal(ctx.__doc.body.querySelectorAll('.zu-mp-ov').length, 1, '同一时刻只有一层弹窗');
  /* 能力帧缺省桩（mkEnv window 无 supporters）：名单弹窗直接 UNAVAILABLE 视图 */
  assert.match(ctx.mpModal.querySelector('.zu-sup-statebox').textContent, /当前版本暂不支持获取名单/);
  assert.ok(ctx.mpModal.querySelector('.zu-cs-supnav') === null, '名单弹窗无二维码导航行（单向入口在二维码侧）');
});

/* v697（每日巡检 WDA-131）：短视口的内滚落在 .zu-cs-overview 自己身上——纵向 flex 子项缺省 min-height:auto 不收缩，
 * 两张艺术码卡与导航行会画出圆角框外（名单视图内滚容器 v699 起是 .zu-sup-scroll（.zu-sup-body 不再纵滚），二维码视图此前没有对应规则）。壳的 76vh 只约束
 * 内容盒，单补内滚会让原先装得下的高度（隔离 Chromium 实测 800×500）多出一条滚动条，所以高度帽一并改成按视口留边。
 * 源码契约钉；像素表现由真实渲染验收。 */
test('contact-support overview is its own scroll container on short viewports (v697 source lock)', () => {
  const css = readOverlayPart('06-instance-dom-and-styles.js');
  const scroll = '".zu-cs-overview{min-height:0;overflow-y:auto}"';   // 连引号一起找：台账行里提到同一段文字不算
  assert.ok(css.includes(scroll), '内滚规则缺失：短视口下内容画出圆角框外');
  assert.ok(css.includes('".zu-cs-ov .zu-mp-modal{box-sizing:border-box;width:min(880px,calc(100vw - 48px));padding:24px 26px;gap:0;border-radius:16px;max-height:calc(100vh - 48px);max-height:calc(100dvh - 48px);'),
    '壳显式 border-box 且高度帽按视口留边（帽=100vh−48 含内边距与边框，上下各留 24px）：沿用 76vh 会让装得下的高度也出滚动条');
  const later = css.slice(css.indexOf(scroll) + scroll.length);
  assert.ok(!/\.zu-cs-overview\s*\{[^}]*overflow/.test(later), '后续规则不得改写 .zu-cs-overview 的 overflow');
});

/* ---------- v864 二维码点击放大预览层（用户 2026-12-22 拍板，取代 12-06 单视图口径） ---------- */
const qrBtn = (ov, type) => ov.querySelector('[data-zu-cs-qr="' + type + '"]');
const CJK = /[\u3400-\u9fff\uff01-\uffef\u3000-\u303f]/;

test('preview: clicking a QR button opens the in-dialog preview with the standard code, hides the overview from AT, focuses back', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  qrBtn(ov, 'redpacket').click();
  assert.equal(ov.querySelector('.zu-cs-preview').hidden, false, '预览层显示');
  assert.equal(ov.querySelector('.zu-cs-preview-img').src, ctx.ZU_CS_QR_ASSETS.redpacket.standard, '预览展示白底黑白标准码');
  assert.equal(ov.querySelector('.zu-cs-preview-back').getAttribute('aria-label'), '返回', '预览层唯一控件＝右上「返回」');
  assert.ok(ov.querySelector('.zu-cs-preview-close') === null, 'v867：预览层没有独立关闭钮');
  assert.ok(ov.querySelector('.zu-cs-preview-title') === null, 'v867：预览层没有标题行');
  assert.equal(ov.querySelector('.zu-cs-preview-hint').textContent, '打开支付宝扫一扫领取红包');
  assert.equal(ov.querySelector('.zu-cs-preview-note').hidden, false, '红包预览带活动规则说明');
  assert.match(ov.querySelector('.zu-cs-preview-note').textContent, /以支付宝活动页面为准/);
  for (const el of [ov.querySelector('.zu-mp-head'), ov.querySelector('.zu-cs-overview')]) {
    assert.notEqual(el.getAttribute('inert'), null, '总览区与标题栏置 inert');
    assert.equal(el.getAttribute('aria-hidden'), 'true');
  }
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), '支付宝扫码领红包', '对话框可访问名称随预览');
  assert.equal(ctx.__doc.activeElement.classList.contains('zu-cs-preview-back'), true, '焦点落「返回」');
  assert.equal(ctx.mpModal, ov, '仍是同一个弹窗壳（没有第二层遮罩）');
  assert.equal(ctx.__doc.body.querySelectorAll('.zu-mp-ov').length, 1);
  assert.equal(ov.querySelectorAll('[data-zu-cs-box]').length, 3, '总览三卡仍在（不重建）');
});

test('preview: WeChat cards use their own titles/standard codes and never show the Alipay note', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  qrBtn(ov, 'contact').click();
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), '微信联系作者', '微信卡预览的标题进对话框名称');
  assert.equal(ov.querySelector('.zu-cs-preview-note').hidden, true);
  assert.equal(ov.querySelector('.zu-cs-preview-img').src, ctx.ZU_CS_QR_ASSETS.contact.standard);
  ov.querySelector('.zu-cs-preview-back').click();
  qrBtn(ov, 'support').click();
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), '微信赞赏作者');
  assert.equal(ov.querySelector('.zu-cs-preview-img').src, ctx.ZU_CS_QR_ASSETS.support.standard);
  assert.equal(ov.querySelector('.zu-cs-preview-note').hidden, true);
});

test('escape is layered: first closes the preview and refocuses its QR button, second closes the dialog', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const btn = qrBtn(ov, 'redpacket');
  btn.click();
  const esc = ov.__zuMpEsc;
  const e1 = escEvent();
  esc(e1);
  assert.ok(e1.prevented, '预览层吃掉第一次 Escape');
  assert.equal(ov.querySelector('.zu-cs-preview').hidden, true, '预览关闭');
  assert.equal(ctx.mpModal, ov, '弹窗仍开着');
  assert.equal(ctx.__doc.activeElement, btn, '焦点回到原二维码按钮');
  for (const el of [ov.querySelector('.zu-mp-head'), ov.querySelector('.zu-cs-overview')]) {
    assert.equal(el.getAttribute('inert'), null, '总览区恢复可交互');
    assert.equal(el.getAttribute('aria-hidden'), null);
  }
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), '联系与支持', '对话框名称恢复');
  const e2 = escEvent();
  esc(e2);
  assert.ok(e2.prevented);
  assert.equal(ctx.mpModal, null, '第二次 Escape 关弹窗');
  assert.equal(ctx.__doc.activeElement, ctx.__entry, '关弹窗还焦入口按钮');
});

test('preview back returns to overview with focus restored and never closes the whole dialog', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const btn = qrBtn(ov, 'support');
  btn.click();
  ov.querySelector('.zu-cs-preview-back').click();
  assert.equal(ov.querySelector('.zu-cs-preview').hidden, true);
  assert.equal(ctx.__doc.activeElement, btn, '「返回」还焦原二维码按钮');
  assert.equal(ctx.mpModal, ov);
  qrBtn(ov, 'support').click();
  ov.querySelector('.zu-cs-preview-back').click();
  assert.equal(ov.querySelector('.zu-cs-preview').hidden, true);
  assert.equal(ctx.mpModal, ov, 'v867：右上「返回」只回总览，不关整个弹窗（旧预览 ✕ 关弹窗行为已移除）');
  assert.equal(ctx.__doc.activeElement, qrBtn(ov, 'support'), '还焦同类型当前按钮');
});

test('theme flip while the preview is open: preview keeps the standard code; focus later lands on the re-rendered button of the same card', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const btn = qrBtn(ov, 'contact');
  btn.click();
  const pvImg = ov.querySelector('.zu-cs-preview-img');
  ctx.themeDark = false;
  ctx.mpModalThemeSync(false);
  assert.equal(ov.querySelector('.zu-cs-preview').hidden, false, '预览不随换装关闭');
  assert.ok(ov.querySelector('.zu-cs-preview-img') === pvImg, '预览图不重建');
  assert.equal(pvImg.src, ctx.ZU_CS_QR_ASSETS.contact.standard, '标准码与主题无关');
  assert.equal(ov.querySelector('[data-zu-cs-box="contact"] img').src, ctx.ZU_CS_QR_ASSETS.contact.artLight, '背后卡片照常换装');
  ov.__zuMpEsc(escEvent());
  const now = qrBtn(ov, 'contact');
  assert.ok(now && now !== btn, '换装后同类型二维码按钮已重渲染');
  assert.equal(ctx.__doc.activeElement, now, '原按钮不在场：焦点落到同类型当前按钮');
});

test('tab trap is scoped to the preview layer while it is open', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const trap = ctx.__doc.keydownCaps[2];
  qrBtn(ov, 'redpacket').click();
  const back = ov.querySelector('.zu-cs-preview-back');
  back.focus();
  const e = { key: 'Tab', prevented: false, preventDefault() { this.prevented = true; }, shiftKey: false, stopPropagation() {} };
  trap(e);
  assert.ok(e.prevented, '预览层唯一控件 Tab 回绕');
  assert.equal(ctx.__doc.activeElement, back, '只在预览层内循环，不落到总览区按钮');
});

test('preview image load error hides the image and announces it; reopening clears the announcement and reloads', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  qrBtn(ov, 'contact').click();
  const pvImg = ov.querySelector('.zu-cs-preview-img');
  pvImg.dispatch('error');
  assert.equal(pvImg.hidden, true, '加载失败的标准码不显示破图');
  assert.match(ov.querySelector('.zu-cs-live').textContent, /二维码加载失败/, '失败经 live region 播报');
  ov.querySelector('.zu-cs-preview-back').click();
  qrBtn(ov, 'support').click();
  const again = ov.querySelector('.zu-cs-preview-img');
  assert.equal(again.hidden, false, '重开预览恢复显示并重取资源');
  assert.equal(again.src, ctx.ZU_CS_QR_ASSETS.support.standard);
  assert.equal(ov.querySelector('.zu-cs-live').textContent, '', '重开时清空上一次的失败播报');
});

test('preview image error arriving while the preview is closed is ignored: no hide, no announcement', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const pvImg = ov.querySelector('.zu-cs-preview-img');
  pvImg.dispatch('error');                       // 从没开过预览
  assert.equal(pvImg.hidden, false, '预览未开着：不藏图');
  assert.equal(ov.querySelector('.zu-cs-live').textContent, '', '预览未开着：不播报');
  qrBtn(ov, 'contact').click();
  ov.querySelector('.zu-cs-preview-back').click();
  ov.querySelector('.zu-cs-preview-img').dispatch('error');   // 关闭预览后迟到的 error
  assert.equal(ov.querySelector('.zu-cs-live').textContent, '', '预览已关：不播报');
});

test('a failed card has no QR button so it cannot open the preview; other cards still enlarge', () => {
  const assets = mkAssets();
  assets.redpacket.standard = 'data:image/png;base64,AA==';
  const ctx = mkEnv({ assets });
  const ov = ctx.open();
  const img = ov.querySelector('[data-zu-cs-box="redpacket"] img');
  img.dispatch('error');
  img.dispatch('error');                       // art 失败 → standard 在途 → 再失败 = Failed
  assert.ok(ov.querySelector('[data-zu-cs-box="redpacket"] .zu-cs-retry'));
  assert.ok(ov.querySelector('[data-zu-cs-qr="redpacket"]') === null, '失败卡没有放大按钮');
  qrBtn(ov, 'contact').click();
  assert.equal(ov.querySelector('.zu-cs-preview').hidden, false, '其它卡照常放大');
});

test('english locale: three cards and the preview render without CJK; preview strings are bilingual', () => {
  const ctx = mkEnv({ lang: 'en' });
  const ov = ctx.open();
  assert.equal(ov.querySelector('.zu-mp-title').textContent, 'Contact & Support');
  assert.deepEqual(['contact', 'support', 'redpacket'].map((k) => ov.querySelector('.zu-cs-card-' + k + ' .zu-cs-card-title').textContent), ['Contact Me', 'Buy Me a Coffee', 'Claim a Reward']);
  assert.ok(!CJK.test(ov.textContent), '英文渲染不泄露中文/全角标点：' + ov.textContent);
  assert.equal(ov.querySelector('[data-zu-cs-box="contact"] img').alt, 'Contact Me WeChat QR code', '英文 alt 由标题与类型名以空格相接');
  assert.equal(ov.querySelector('[data-zu-cs-box="redpacket"] img').alt, 'Claim a Reward Alipay reward QR code');
  qrBtn(ov, 'redpacket').click();
  assert.equal(ov.querySelector('.zu-cs-preview-img').alt, 'Claim an Alipay Reward Alipay reward QR code');
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), 'Claim an Alipay Reward');
  assert.equal(ov.querySelector('.zu-cs-preview-back').getAttribute('aria-label'), 'Back', '英文返回钮无 CJK');
  assert.match(ov.querySelector('.zu-cs-preview-note').textContent, /subject to the terms shown in Alipay/);
  assert.ok(!CJK.test(ov.textContent));
});

test('v864 source contract: QR click is one delegated listener, escape is taken over (not stacked), no per-card listeners', () => {
  const src = sliceOverlay('    /* v652 联系与支持弹窗：', '    /* v685 支持者名单弹窗', { file: 'src/overlay/09-instance-settings-and-notes.js' });
  assert.equal((src.match(/ov\.addEventListener\("click"/g) || []).length, 1, '弹窗级点击委托只有一处');
  assert.equal((src.match(/document\.addEventListener\("keydown"/g) || []).length, 2, 'Escape 接管 ＋ Tab trap，不叠第二个 Escape 监听');
  assert.ok(src.includes('document.removeEventListener("keydown", shellEsc, true)'), '接管前先摘壳的 Escape 监听');
  assert.ok(src.includes('ov.__zuMpEsc = onEsc'), '接管监听登记到壳的摘除位');
  assert.ok(!src.includes('zu-cs-preview-close'), 'v867：预览层不再有独立关闭钮（右上 ✕ 已改为「返回」）');
  assert.ok(!src.includes('zu-cs-preview-title'), 'v867：预览层不再有标题行（标题只进对话框 aria-label）');
  for (const bad of ['addEventListener("keydown", function (e) { if (e.key === "Escape")']) assert.ok(!src.includes(bad));
});
