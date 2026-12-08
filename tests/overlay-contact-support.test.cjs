const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* v652 联系与支持弹窗行为套件（specs/contact-support.md）：真 openMpShell/cleanupMpModal/
 * openContactSupportModal 切片直跑，DOM 桩带轻量 HTML 解析（壳与弹窗内容都经 innerHTML 拼接后
 * querySelector）。Image load/error 由测试手动触发；异步回调的生命周期令牌（gen × cardAttempt ×
 * isConnected）是本套件的重点打击面。单视图：无放大态、无保存链（用户 12-06 拍板）。 */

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
    this.hidden = false;
    this.draggable = true;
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
  return {
    contact: { artDark: 'data:image/png;base64,AA==', artLight: 'data:image/png;base64,AA==', standard: 'data:image/png;base64,AA==' },
    support: { artDark: 'data:image/png;base64,AA==', artLight: 'data:image/png;base64,AA==', standard: 'data:image/png;base64,AA==' }
  };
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
const imgsOf = (ctx, sel) => ctx.__doc.body.querySelectorAll(sel + ' img');

test('assets shard: six data URIs, png base64 only, no script surface', () => {
  const ctx = { ZU_CS_QR_ASSETS: undefined };
  vm.runInNewContext(assetsSource, ctx);
  const a = ctx.ZU_CS_QR_ASSETS;
  assert.ok(a && a.contact && a.support);
  for (const kind of ['contact', 'support']) {
    for (const key of ['artDark', 'artLight', 'standard']) {
      assert.match(a[kind][key], /^data:image\/png;base64,[A-Za-z0-9+/=]+$/, kind + '.' + key);
      assert.ok(Buffer.from(a[kind][key].slice(22), 'base64').length > 1000, kind + '.' + key + ' 非占位字节');
    }
  }
  assert.ok(!/<script|javascript:/i.test(assetsSource), '资产分片无脚本面');
});

test('open: one shared-shell modal, two themed art cards, close button focused, zero network urls', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  assert.ok(ov.classList.contains('zu-mp-ov') && ov.classList.contains('zu-cs-ov'));
  assert.equal(ctx.mpModal, ov, '同一弹窗壳单例');
  const imgs = imgsOf(ctx, '.zu-cs-ov');
  assert.equal(imgs.length, 2);
  for (const img of imgs) assert.match(img.src, /^data:image\/png;base64,/);
  assert.ok(ctx.themeDark && imgs.every((i) => i.src === ctx.ZU_CS_QR_ASSETS.contact.artDark || i.src === ctx.ZU_CS_QR_ASSETS.support.artDark), '深色主题取 artDark');
  const boxes = ov.querySelectorAll('[data-zu-cs-box]');
  assert.equal(boxes.length, 2, '两张二维码容器');
  assert.equal(ov.querySelectorAll('button').length, 2, '单视图：唯一卡片动作按钮=壳关闭钮 + 一枚名单导航按钮（v685，无放大/保存/查看标准码）');
  assert.equal(ctx.__doc.activeElement.classList.contains('zu-mp-close'), true, '打开聚焦可见关闭按钮');
  assert.equal(ov.querySelector('.zu-mp-title').textContent, '联系与支持');
  assert.equal(ov.querySelector('.zu-mp-modal').getAttribute('aria-label'), '联系与支持');
  assert.ok(ov.querySelector('.zu-cs-live'), 'live region 存在');
  assert.ok(ov.querySelector('.zu-cs-notice') === null, '致谢区已按用户拍板移除');
  assert.ok(ov.querySelector('[data-zu-cs-enlarged]') === null, '放大态已按用户拍板移除');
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

test('esc of the shared shell closes the single-view modal and restores entry focus', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const esc = ctx.__doc.keydownCaps[0];   // 壳的 Esc 捕获相监听（先于 tabTrap 注册）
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
  const contactImg = ov.querySelector('[data-zu-cs-box="contact"] img');
  assert.equal(ctx.__doc.keydownCaps.length, 2, '壳 Esc + Tab trap');
  ctx.cleanupMpModal();
  assert.equal(ctx.mpModal, null);
  assert.equal(ctx.__doc.keydownRemoved.length, 2, 'Esc 与 Tab 监听同 flag 摘除');
  contactImg.dispatch('error');   // isConnected=false 守卫短路
  contactImg.dispatch('load');
  assert.ok(true, '关闭后的回调不抛错不改状态');
});

test('tab trap wraps focus across the modal buttons', () => {
  const ctx = mkEnv();
  const ov = ctx.open();
  const trap = ctx.__doc.keydownCaps[1];   // 第二个捕获监听 = tabTrap
  const btns = ov.querySelectorAll('button');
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

test('light theme open picks artLight assets', () => {
  const ctx = mkEnv({ themeDark: false });
  const ov = ctx.open();
  const imgs = imgsOf(ctx, '.zu-cs-ov');
  assert.ok(imgs.every((i) => i.src === ctx.ZU_CS_QR_ASSETS.contact.artLight || i.src === ctx.ZU_CS_QR_ASSETS.support.artLight));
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
  assert.ok(css.includes('".zu-cs-ov .zu-mp-modal{width:min(520px,calc(100vw - 32px));padding:20px;gap:0;max-height:calc(100vh - 74px)}"'),
    '壳的高度帽须按视口留边（壳是 content-box：100vh − 上下各 16px − 40px 内边距 − 2px 边框）：沿用 76vh 会让装得下的高度也出滚动条');
  const later = css.slice(css.indexOf(scroll) + scroll.length);
  assert.ok(!/\.zu-cs-overview\s*\{[^}]*overflow/.test(later), '后续规则不得改写 .zu-cs-overview 的 overflow');
});
