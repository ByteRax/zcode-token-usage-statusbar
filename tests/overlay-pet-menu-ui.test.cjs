'use strict';
/* 05-pet-menu-ui 分片测试（specs/smart-pet-center-ui.md §7）：文档级单例右键菜单组件。
 * 纯 vm + 手工 DOM 桩（同 overlay-pet-library-ui 夹具风格）：不依赖 overlay.js 产物。
 * 覆盖：静态纪律、单例 open/close/isOpen、items 渲染与 disabled+reason、选择回调、
 * 二级子菜单（播放动画分类）、键盘（方向键/Esc/Tab/焦点还原）、外点/resize 关闭、
 * 定位翻转与 8px 钳制、close(restoreFocus) 语义、监听清理。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ROOT, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const vm = require('node:vm');

const SRC = readOverlayPart('05-pet-menu-ui.js');

/* ---------- DOM 桩 ---------- */
let seq = 0;
function mkEl(tag, props) {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], attrs: {}, listeners: {},
    hidden: false, disabled: false, textContent: '', nodeType: 1,
    offsetWidth: 120, offsetHeight: 100, rect: { left: 0, top: 0, width: 120, height: 28 },
    _html: '', _q: {}, _qa: {}, id: 'el' + (++seq),
  };
  el.style = { setProperty(k, v) { this[k] = v; } };
  Object.defineProperties(el, {
    innerHTML: { get() { return this._html; }, set(v) { this._html = String(v); this.children = []; } },
    className: { get() { return el.attrs['class'] || ''; }, set(v) { el.attrs['class'] = String(v); } },
    parentNode: { get() { return el._parent || null; } },
    parentElement: { get() { return el._parent || null; } },
    isConnected: { get() { let n = el; while (n._parent) n = n._parent; return n === rootScope.body || n === rootScope.doc; } },
  });
  el.classList = {
    contains(c) { return (' ' + (el.attrs['class'] || '') + ' ').indexOf(' ' + c + ' ') >= 0; },
    add(c) { if (!el.classList.contains(c)) el.attrs['class'] = (el.attrs['class'] ? el.attrs['class'] + ' ' : '') + c; },
    remove(c) { el.attrs['class'] = ((' ' + (el.attrs['class'] || '') + ' ').replace(' ' + c + ' ', ' ')).trim(); },
    toggle(c, on) { if (on === undefined) on = !el.classList.contains(c); if (on) el.classList.add(c); else el.classList.remove(c); },
  };
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.removeAttribute = (k) => { delete el.attrs[k]; };
  el.hasAttribute = (k) => k in el.attrs;
  el.appendChild = (c) => { el.children.push(c); c._parent = el; return c; };
  el.remove = () => { if (el._parent) { const i = el._parent.children.indexOf(el); if (i >= 0) el._parent.children.splice(i, 1); el._parent = null; } };
  el.addEventListener = (t, f) => { (el.listeners[t] = el.listeners[t] || []).push(f); };
  el.removeEventListener = (t, f) => { const a = el.listeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
  el.dispatchEvent = (ev) => {   // 真实 DOM 语义：事件从目标沿 _parent 链冒泡
    ev = ev || {}; ev.target = ev.target || el;
    let n = el;
    while (n) { (n.listeners[ev.type] || []).slice().forEach((f) => f(ev)); if (n === rootScope.doc) break; n = n._parent || (n.parentNode || null); }
    return true;
  };
  el.contains = (c) => { let n = c; while (n) { if (n === el) return true; n = n._parent || (n.parentNode || null); } return false; };
  el.focus = () => { rootScope.doc.activeElement = el; el.focusCount = (el.focusCount || 0) + 1; };
  el.getBoundingClientRect = () => ({ left: el.rect.left, top: el.rect.top, width: el.rect.width, height: el.rect.height, right: el.rect.left + el.rect.width, bottom: el.rect.top + el.rect.height });
  el.querySelector = (s) => {
    const hit = findDesc(el, (n) => matchesSimple(n, s));
    if (hit) return hit;
    if (!(s in el._q)) el._q[s] = mkEl('div');
    return el._q[s];
  };
  el.querySelectorAll = (s) => {
    const out = [];
    walkDesc(el, (n) => { if (n !== el && matchesSimple(n, s)) out.push(n); });
    return out;
  };
  Object.assign(el, props || {});
  return el;
}
function matchesSimple(n, sel) {
  if (!sel || typeof sel !== 'string') return false;
  if (sel[0] === '.') return n.classList && n.classList.contains(sel.slice(1));
  if (sel[0] === '#') return n.attrs && n.attrs.id === sel.slice(1);
  return n.tagName === sel.toUpperCase();
}
function walkDesc(n, fn) { (n.children || []).forEach((c) => { fn(c); walkDesc(c, fn); }); }
function findDesc(n, fn) { let hit = null; walkDesc(n, (c) => { if (!hit && fn(c)) hit = c; }); return hit; }

const rootScope = {};
function mkCtx(over) {
  const doc = mkEl('document');
  doc.body = mkEl('body');
  doc.body._parent = doc;
  doc.createElement = (t) => mkEl(t);
  doc.activeElement = null;
  doc.addEventListener = doc.addEventListener || doc.dispatchEvent && null;
  const win = { innerWidth: 400, innerHeight: 420, listeners: {} };
  win.addEventListener = (t, f) => { (win.listeners[t] = win.listeners[t] || []).push(f); };
  win.removeEventListener = (t, f) => { const a = win.listeners[t] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
  const ctx = {
    document: doc, window: win, stale: () => false,
    state: { lang: 'zh' },
    setTimeout: () => 0, clearTimeout: () => {},
  };
  ctx.L = (zh, en) => (ctx.state.lang === 'en' ? en : zh);
  ctx.__doc = doc; ctx.__win = win;
  rootScope.body = doc.body; rootScope.doc = doc;
  Object.assign(ctx, over || {});
  return ctx;
}
function load(ctx) { vm.runInNewContext(SRC, ctx, { filename: '05-pet-menu-ui.js' }); }
function itemsOf(root) { return root.querySelectorAll('.zu-pet3-menu-item'); }
function dispatchDocKey(ctx, key) {
  const ev = { key, type: 'keydown', target: ctx.__doc.activeElement || ctx.__doc.body, preventDefault() { this.d = 1; }, stopPropagation() { this.s = 1; } };
  (ctx.__doc.listeners.keydown || []).slice().forEach((f) => f(ev));
  return ev;
}
function itemByText(ctx, text) {
  const root = ctx.zuPetMenuEl;
  const all = root ? root.querySelectorAll('.zu-pet3-menu-item') : [];
  return all.filter((b) => (b.textContent || '').indexOf(text) >= 0)[0] || null;
}

/* ---------- 静态纪律 ---------- */
test('分片静态纪律：顶层零副作用、禁词、无内联 svg、形参不叫 body、命名前缀', () => {
  assert.ok(!/\n\s*(const|let)\s/.test(SRC), '顶层只允许 var/function');
  assert.ok(!SRC.includes('setInterval(') && !SRC.includes('createVisibleInterval('), '禁词（含注释）');
  assert.ok(!SRC.includes('<svg'), '图标一律 zuIcon，不写内联 svg');
  assert.ok(!SRC.includes('(body'), 'JS 形参不叫 body');
  const sandbox = {};
  vm.runInNewContext(SRC, sandbox, { filename: '05-pet-menu-ui.js' });
  const keys = Object.keys(sandbox);
  assert.ok(keys.length >= 3, '导出面齐');
  for (const k of keys) assert.ok(/^(petMenu|zuPetMenu|ZU_PET_MENU)/.test(k), '顶层名带分片前缀: ' + k);
});

/* ---------- 单例与打开/关闭 ---------- */
test('open：文档级单例挂 body，role=menu、标题/副标题、items 渲染，返回 close；isOpen/close 幂等', () => {
  const ctx = mkCtx(); load(ctx);
  assert.equal(ctx.zuPetMenu.isOpen(), false, '初始未打开');
  const opener = mkEl('button');
  const handle = ctx.zuPetMenu.open({
    anchorRect: { left: 10, top: 10, width: 0, height: 0 },
    title: '智谱娘 · 小谱', subtitle: '主伙伴 · 待机中',
    items: [
      { id: 'a', label: '和我聊天' },
      { id: 'b', label: '移除', danger: true },
    ],
    onSelect() {}, opener,
  });
  assert.ok(handle && typeof handle.close === 'function', '返回 {close}');
  assert.equal(ctx.zuPetMenu.isOpen(), true, '打开中');
  const root = ctx.zuPetMenuEl;
  assert.ok(root && root.parentNode === ctx.__doc.body, '菜单根挂在 body');
  assert.equal(root.getAttribute('role'), 'menu', 'role=menu');
  assert.equal(root.querySelector('.zu-pet3-menu-title').textContent, '智谱娘 · 小谱');
  assert.equal(root.querySelector('.zu-pet3-menu-sub').textContent, '主伙伴 · 待机中');
  const items = itemsOf(root);
  assert.equal(items.length, 2, '两个条目');
  assert.equal(items[0].getAttribute('role'), 'menuitem');
  handle.close();
  assert.equal(ctx.zuPetMenu.isOpen(), false, '已关闭');
  assert.ok(!root.isConnected, '根从 body 摘除');
  ctx.zuPetMenu.close();   // 幂等
  assert.equal(ctx.zuPetMenu.isOpen(), false);
});

test('open 两次：旧菜单先关闭，同一时刻只有一个根', () => {
  const ctx = mkCtx(); load(ctx);
  const h1 = ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'A', items: [{ id: 'a', label: 'A1' }], onSelect() {} });
  const first = ctx.zuPetMenuEl;
  const h2 = ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'B', items: [{ id: 'b', label: 'B1' }], onSelect() {} });
  assert.ok(!first.isConnected, '旧根已摘除');
  assert.equal(ctx.zuPetMenuEl, ctx.__doc.body.children[ctx.__doc.body.children.length - 1] || ctx.__doc.body.children[0], '新根在 body');
  assert.equal(ctx.__doc.body.children.filter((c) => c.classList.contains('zu-pet3-menu')).length, 1, '单例');
  h1.close(); h2.close();
});

/* ---------- disabled + reason / 选择回调 ---------- */
test('disabled 条目：aria-disabled + title=reason，点击不触发 onSelect；enabled 条目选择即回调并关闭', () => {
  const ctx = mkCtx(); load(ctx);
  const picked = [];
  ctx.zuPetMenu.open({
    anchorRect: { left: 0, top: 0 },
    title: 'T', items: [
      { id: 'hi', label: '设为主伙伴', disabled: true, reason: '该能力需更新主进程后可用' },
      { id: 'go', label: '单宠预览' },
    ],
    onSelect(id) { picked.push(id); },
  });
  const root = ctx.zuPetMenuEl;
  const dis = itemByText(ctx, '设为主伙伴');
  assert.equal(dis.getAttribute('aria-disabled'), 'true', 'aria-disabled');
  assert.ok((dis.getAttribute('title') || '').indexOf('需更新主进程') >= 0, 'reason 可读');
  dis.dispatchEvent({ type: 'click', target: dis, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(picked, [], 'disabled 不回调');
  const go = itemByText(ctx, '单宠预览');
  assert.equal(go.getAttribute('aria-disabled'), null, 'enabled 无 aria-disabled');
  go.dispatchEvent({ type: 'click', target: go, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(picked, ['go'], 'enabled 回调');
  assert.equal(ctx.zuPetMenu.isOpen(), false, '选择后关闭');
});

/* ---------- 二级子菜单 ---------- */
test('二级子菜单：父项 aria-haspopup/aria-expanded，激活展开 children，Esc 先收子菜单再关菜单', () => {
  const ctx = mkCtx(); load(ctx);
  const picked = [];
  ctx.zuPetMenu.open({
    anchorRect: { left: 0, top: 0 }, title: 'T',
    items: [
      { id: 'anim', label: '播放动画', children: [
        { id: 'anim:idle', label: '待机' },
        { id: 'anim:happy', label: '撒花庆祝' },
      ] },
      { id: 'x', label: '其它' },
    ],
    onSelect(id) { picked.push(id); },
  });
  const parent = itemByText(ctx, '播放动画');
  assert.equal(parent.getAttribute('aria-haspopup'), 'true', 'aria-haspopup');
  assert.equal(parent.getAttribute('aria-expanded'), 'false', '初始收起');
  parent.dispatchEvent({ type: 'click', target: parent, preventDefault() {}, stopPropagation() {} });
  assert.equal(parent.getAttribute('aria-expanded'), 'true', '展开');
  assert.equal(ctx.zuPetMenu.isOpen(), true, '父项激活不关菜单');
  const child = itemByText(ctx, '撒花庆祝');
  assert.ok(child, '子项渲染');
  child.dispatchEvent({ type: 'click', target: child, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(picked, ['anim:happy'], '子项回调带组合 id');
  assert.equal(ctx.zuPetMenu.isOpen(), false, '选择后关闭');

  // Esc 层级：再开 → 展开子菜单 → Esc 收子菜单（菜单还在）→ Esc 关菜单
  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', items: [{ id: 'anim', label: '播放动画', children: [{ id: 'anim:idle', label: '待机' }] }], onSelect() {} });
  const p2 = itemByText(ctx, '播放动画');
  p2.dispatchEvent({ type: 'click', target: p2, preventDefault() {}, stopPropagation() {} });
  dispatchDocKey(ctx, 'Escape');
  assert.equal(p2.getAttribute('aria-expanded'), 'false', 'Esc 收起子菜单');
  assert.equal(ctx.zuPetMenu.isOpen(), true, '菜单仍开');
  dispatchDocKey(ctx, 'Escape');
  assert.equal(ctx.zuPetMenu.isOpen(), false, '再按 Esc 关菜单');
});

/* ---------- 键盘导航与焦点还原 ---------- */
test('键盘：↓/↑ 在可启用条目间移动并聚焦；Enter 选择；Esc 关闭并归还焦点到 opener；Tab 关闭', () => {
  const ctx = mkCtx(); load(ctx);
  const opener = mkEl('button');
  const picked = [];
  ctx.zuPetMenu.open({
    anchorRect: { left: 0, top: 0 }, title: 'T', opener,
    items: [
      { id: 'a', label: '甲' },
      { id: 'b', label: '乙', disabled: true, reason: 'x' },
      { id: 'c', label: '丙' },
    ],
    onSelect(id) { picked.push(id); },
  });
  const root = ctx.zuPetMenuEl;
  assert.ok(root.focusCount >= 1, '打开即聚焦菜单根');
  const [a, , c] = itemsOf(root);
  dispatchDocKey(ctx, 'ArrowDown');
  assert.equal(ctx.__doc.activeElement, a, '首个可启用条目聚焦');
  dispatchDocKey(ctx, 'ArrowDown');
  assert.equal(ctx.__doc.activeElement, c, '跳过 disabled');
  dispatchDocKey(ctx, 'ArrowUp');
  assert.equal(ctx.__doc.activeElement, a, '循环向上');
  dispatchDocKey(ctx, 'Enter');
  assert.deepEqual(picked, ['a'], 'Enter 选择');
  assert.equal(ctx.__doc.activeElement, opener, '焦点还原到 opener');

  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', opener, items: [{ id: 'z', label: 'Z' }], onSelect() {} });
  dispatchDocKey(ctx, 'Tab');
  assert.equal(ctx.zuPetMenu.isOpen(), false, 'Tab 关闭');
  assert.equal(ctx.__doc.activeElement, opener, 'Tab 也归还焦点');
});

/* ---------- 外点 / resize 关闭 ---------- */
test('外点 pointerdown 与 window resize 关闭；关闭后监听摘除', () => {
  const ctx = mkCtx(); load(ctx);
  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', items: [{ id: 'a', label: 'A' }], onSelect() {} });
  const root = ctx.zuPetMenuEl;
  assert.ok((ctx.__doc.listeners.pointerdown || []).length >= 1, 'document pointerdown 监听在');
  assert.ok((ctx.__win.listeners.resize || []).length >= 1, 'window resize 监听在');
  const outside = mkEl('div');
  (ctx.__doc.listeners.pointerdown || []).slice().forEach((f) => f({ target: outside }));
  assert.equal(ctx.zuPetMenu.isOpen(), false, '外点关闭');
  assert.equal((ctx.__doc.listeners.pointerdown || []).length, 0, 'pointerdown 监听摘除');
  assert.equal((ctx.__win.listeners.resize || []).length, 0, 'resize 监听摘除');

  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', items: [{ id: 'a', label: 'A' }], onSelect() {} });
  (ctx.__win.listeners.resize || []).slice().forEach((f) => f({}));
  assert.equal(ctx.zuPetMenu.isOpen(), false, 'resize 关闭');
  // 菜单内部 pointerdown 不关闭
  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', items: [{ id: 'a', label: 'A' }], onSelect() {} });
  (ctx.__doc.listeners.pointerdown || []).slice().forEach((f) => f({ target: ctx.zuPetMenuEl }));
  assert.equal(ctx.zuPetMenu.isOpen(), true, '菜单内 pointerdown 不关闭');
  ctx.zuPetMenu.close();
});

/* ---------- onClose 钩子 ---------- */
test('onClose：handle.close / Esc / Tab / 外点 / resize / 选中 / 单例替换 每条关闭路径同步通知一次；无菜单不通知、重复 close 不重复', () => {
  const ctx = mkCtx(); load(ctx);
  const fired = [];
  const opener = mkEl('button');
  const mk = (tag) => ({ anchorRect: { left: 0, top: 0 }, title: 'T', opener, items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], onSelect() {}, onClose() { fired.push(tag); } });
  const outside = () => (ctx.__doc.listeners.pointerdown || []).slice().forEach((f) => f({ target: mkEl('div') }));
  const resize = () => (ctx.__win.listeners.resize || []).slice().forEach((f) => f({}));

  assert.equal(ctx.zuPetMenu.close(), false, '无菜单：close 返回 false');
  assert.deepEqual(fired, [], '无菜单不通知');

  ctx.zuPetMenu.open(mk('handle')).close();
  assert.deepEqual(fired, ['handle'], 'handle.close');
  ctx.zuPetMenu.open(mk('facade'));
  ctx.zuPetMenu.close();
  assert.deepEqual(fired, ['handle', 'facade'], '门面 close');
  ctx.zuPetMenu.open(mk('esc'));
  dispatchDocKey(ctx, 'Escape');
  assert.deepEqual(fired, ['handle', 'facade', 'esc'], 'Esc');
  ctx.zuPetMenu.open(mk('tab'));
  dispatchDocKey(ctx, 'Tab');
  assert.deepEqual(fired, ['handle', 'facade', 'esc', 'tab'], 'Tab');
  ctx.zuPetMenu.open(mk('outside'));
  outside();
  assert.deepEqual(fired, ['handle', 'facade', 'esc', 'tab', 'outside'], '外点');
  ctx.zuPetMenu.open(mk('resize'));
  resize();
  assert.deepEqual(fired, ['handle', 'facade', 'esc', 'tab', 'outside', 'resize'], 'resize');
  ctx.zuPetMenu.open(mk('select'));
  dispatchDocKey(ctx, 'ArrowDown');
  dispatchDocKey(ctx, 'Enter');
  assert.deepEqual(fired, ['handle', 'facade', 'esc', 'tab', 'outside', 'resize', 'select'], '选中条目');
  ctx.zuPetMenu.close();
  assert.equal(fired.length, 7, '已关后再 close 不重复通知');

  // 单例替换：open() 内部先关旧实例 → 旧实例的 onClose 先通知，新实例的留到它自己关闭
  ctx.zuPetMenu.open(mk('old'));
  ctx.zuPetMenu.open(mk('new'));
  assert.equal(ctx.zuPetMenu.isOpen(), true, '新菜单开着');
  assert.deepEqual(fired.slice(-1), ['old'], '替换时只通知旧实例');
  ctx.zuPetMenu.close();
  assert.deepEqual(fired.slice(-2), ['old', 'new']);
});

test('onClose：非函数忽略；抛错不影响关闭与焦点归还；钩子在菜单已摘除后调用', () => {
  const ctx = mkCtx(); load(ctx);
  const opener = mkEl('button');
  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', opener, items: [{ id: 'a', label: 'A' }], onSelect() {}, onClose: 'nope' });
  assert.equal(ctx.zuPetMenu.close(), true, '非函数 onClose 照常关闭');
  let sawOpen = null, calls = 0;
  const h = ctx.zuPetMenu.open({
    anchorRect: { left: 0, top: 0 }, title: 'T', opener, items: [{ id: 'a', label: 'A' }], onSelect() {},
    onClose() { calls++; sawOpen = ctx.zuPetMenu.isOpen(); throw new Error('hook boom'); },
  });
  assert.doesNotThrow(() => h.close());
  assert.equal(calls, 1);
  assert.equal(sawOpen, false, '钩子调用时 isOpen 已为 false（调用方在钩子里重新 open 不会被随后的清理误伤）');
  assert.equal(ctx.zuPetMenu.isOpen(), false);
  assert.equal(ctx.__doc.activeElement, opener, '抛错的钩子不影响焦点归还');
  assert.equal((ctx.__doc.listeners.keydown || []).length, 0, 'keydown 监听已摘');
  assert.equal((ctx.__doc.listeners.pointerdown || []).length, 0, 'pointerdown 监听已摘');
  assert.equal((ctx.__win.listeners.resize || []).length, 0, 'resize 监听已摘');
  assert.equal(ctx.zuPetMenuEl, null, '菜单根已摘');
});

/* ---------- 定位：翻转与钳制 ---------- */
test('定位：右下溢出上翻/左翻，越界钳 8px', () => {
  const ctx = mkCtx(); load(ctx);   // win 400x420，root 120x100（桩默认）
  ctx.zuPetMenu.open({ anchorRect: { left: 300, top: 400, width: 0, height: 0 }, title: 'T', items: [{ id: 'a', label: 'A' }], onSelect() {} });
  let root = ctx.zuPetMenuEl;
  assert.equal(root.style.left, '180px', '右侧溢出 → 左翻 300-120');
  assert.equal(root.style.top, '300px', '底部溢出 → 上翻 400-100');

  root.remove && root.remove();
  ctx.zuPetMenu.open({ anchorRect: { left: 2, top: 2, width: 0, height: 0 }, title: 'T', items: [{ id: 'a', label: 'A' }], onSelect() {} });
  root = ctx.zuPetMenuEl;
  assert.equal(root.style.left, '8px', '左缘钳 8px');
  assert.equal(root.style.top, '8px', '上缘钳 8px');
  ctx.zuPetMenu.close();
});

/* ---------- close(restoreFocus) ---------- */
test('close(false) 不归还焦点；close() 默认归还 opener', () => {
  const ctx = mkCtx(); load(ctx);
  const opener = mkEl('button');
  const h = ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', opener, items: [{ id: 'a', label: 'A' }], onSelect() {} });
  ctx.__doc.activeElement = null;   // 模拟焦点在别处被接管
  h.close(false);
  assert.ok(!ctx.__doc.activeElement || ctx.__doc.activeElement === null || ctx.__doc.activeElement.tagName !== 'BUTTON', '未强行归还');
  const h2 = ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', opener, items: [{ id: 'a', label: 'A' }], onSelect() {} });
  h2.close();
  assert.equal(ctx.__doc.activeElement, opener, '默认归还 opener');
});

/* ---------- 转义与单滚动区 ---------- */
test('上游文本不进 HTML：标题/条目文本走 textContent；条目区是单一滚动容器', () => {
  const ctx = mkCtx(); load(ctx);
  ctx.zuPetMenu.open({
    anchorRect: { left: 0, top: 0 },
    title: '<img src=x onerror=alert(1)>', subtitle: '<b>粗体</b>',
    items: [{ id: 'a', label: '<script>evil()</script>' }],
    onSelect() {},
  });
  const root = ctx.zuPetMenuEl;
  assert.equal(root.querySelector('.zu-pet3-menu-title').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(root.querySelector('.zu-pet3-menu-sub').textContent, '<b>粗体</b>');
  const item = itemByText(ctx, '<script>');
  assert.ok(item, '条目文本原样进 textContent');
  assert.equal(item._html.indexOf('<script'), -1, '不进 innerHTML');
  const list = root.querySelector('.zu-pet3-menu-list');
  assert.ok(list, '存在条目滚动容器');
  ctx.zuPetMenu.close();
});
