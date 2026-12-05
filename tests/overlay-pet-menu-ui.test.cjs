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

/* ---------- 滚动条只在滚动时显示（v590，specs/smart-pet-center-ui.md §7） ---------- */
function fakeWinTimers(win) {
  const T = { seq: 1, live: new Map() };
  win.setTimeout = (fn, ms) => { const id = T.seq++; T.live.set(id, { fn, ms }); return id; };
  win.clearTimeout = (id) => { T.live.delete(id); };
  /* 触发全部在途计时器并回传各自的时长 */
  T.fire = () => { const pend = [...T.live.values()]; T.live.clear(); return pend.map((t) => { t.fn(); return t.ms; }); };
  return T;
}
function fireScroll(el) { (el.listeners.scroll || []).slice().forEach((f) => f({ type: 'scroll', target: el })); }
function openScrollMenu(ctx) {
  return ctx.zuPetMenu.open({
    anchorRect: { left: 0, top: 0 },
    title: 'T',
    items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', children: [{ id: 'b1', label: 'B1' }] }],
    onSelect() {},
  });
}
test('滚动条样式：空闲透明、.zu-pet3-scrolling 才给滑块颜色、只写标准属性不写 webkit 伪元素', () => {
  const dom = readOverlayPart('06-instance-dom-and-styles.js');
  const listRule = dom.match(/"\.zu-pet3-menu-list\{[^}]*\}"/)[0];
  assert.ok(/scrollbar-width:thin;scrollbar-color:transparent transparent/.test(listRule), listRule);
  const subRule = dom.match(/"\.zu-pet3-sub\{[^}]*\}"/)[0];
  assert.ok(/overflow:auto;scrollbar-width:thin;scrollbar-color:transparent transparent;/.test(subRule), '子菜单同样空闲透明');
  assert.ok(dom.includes('".zu-pet3-scrolling{scrollbar-color:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.45))) transparent}"'), '滚动时滑块走语义 Token 包装');
  // 只扫以这三个选择器开头的样式字符串字面量（注释里会提到 ::-webkit-scrollbar，不算）
  const literals = [...dom.matchAll(/"(\.zu-pet3-(?:menu|sub|scrolling)[^"]*)"/g)].map((m) => m[1]);
  assert.ok(literals.length >= 4, '规则本身要能被上面的扫描读到：' + literals.length);
  for (const lit of literals) assert.ok(!lit.includes('::-webkit-scrollbar'), '写了 webkit 伪元素会把 macOS 悬浮滚动条变成常驻占位条：' + lit.slice(0, 60));
});
test('滚动条显隐：空闲无标记无计时器；scroll 加标记并只挂一个 800ms 计时器，到点撤销', () => {
  const ctx = mkCtx(); load(ctx);
  const T = fakeWinTimers(ctx.__win);
  const handle = openScrollMenu(ctx);
  const root = ctx.zuPetMenuEl, list = root.querySelector('.zu-pet3-menu-list');
  assert.ok(!list.classList.contains('zu-pet3-scrolling'), '打开时不显示滚动条');
  assert.equal(T.live.size, 0, '没滚动过就不该有计时器');
  fireScroll(list);
  assert.ok(list.classList.contains('zu-pet3-scrolling'), '滚动即显示');
  assert.equal(T.live.size, 1);
  assert.deepEqual([...T.live.values()].map((t) => t.ms), [800]);
  assert.deepEqual(T.fire(), [800]);
  assert.ok(!list.classList.contains('zu-pet3-scrolling'), '停手 800ms 后隐藏');
  assert.equal(T.live.size, 0);
  fireScroll(list); fireScroll(list); fireScroll(list);
  assert.equal(T.live.size, 1, '连续滚动只保留一个计时器');
  handle.close();
  assert.equal(T.live.size, 0, 'close 清计时器');
});
test('滚动条显隐：close 之后迟到的计时回调不动 DOM；window 的 pointerup/pointercancel/blur 监听随 close 摘除', () => {
  const ctx = mkCtx(); load(ctx);
  const T = fakeWinTimers(ctx.__win);
  const handle = openScrollMenu(ctx);
  const list = ctx.zuPetMenuEl.querySelector('.zu-pet3-menu-list');
  fireScroll(list);
  const late = [...T.live.values()][0].fn;
  handle.close();
  for (const t of ['pointerup', 'pointercancel', 'blur', 'resize']) assert.equal((ctx.__win.listeners[t] || []).length, 0, t + ' 监听摘除');
  const root = ctx.zuPetMenuEl;
  assert.doesNotThrow(() => late());
  assert.equal(ctx.zuPetMenu.isOpen(), false);
  assert.equal(root, null, 'close 已清根引用');
});
test('滚动条显隐：指针按在菜单内（拖滑块/按轨道）过了空闲时间也不隐藏，pointerup 立即隐藏', () => {
  const ctx = mkCtx(); load(ctx);
  const T = fakeWinTimers(ctx.__win);
  openScrollMenu(ctx);
  const root = ctx.zuPetMenuEl, list = root.querySelector('.zu-pet3-menu-list');
  (root.listeners.pointerdown || []).forEach((f) => f({ stopPropagation() {} }));
  fireScroll(list);
  assert.deepEqual(T.fire(), [800]);
  assert.equal(T.live.size, 1, '还按着：计时器重新挂上');
  assert.ok(list.classList.contains('zu-pet3-scrolling'), '还按着：滚动条保持可见');
  (ctx.__win.listeners.pointerup || []).slice().forEach((f) => f({}));
  assert.equal(T.live.size, 0, '松手：位置不再变，清计时器');
  assert.ok(!list.classList.contains('zu-pet3-scrolling'), '松手即隐藏');
  assert.doesNotThrow(() => (ctx.__win.listeners.pointerup || []).slice().forEach((f) => f({})), '没有按着时 pointerup 是空操作');
  assert.equal(ctx.zuPetMenu.isOpen(), true, 'pointerup 不关菜单');
});
test('滚动条显隐：子菜单滚动只标记子菜单自己，不标记一级条目区', () => {
  const ctx = mkCtx(); load(ctx);
  const T = fakeWinTimers(ctx.__win);
  openScrollMenu(ctx);
  const list = ctx.zuPetMenuEl.querySelector('.zu-pet3-menu-list');
  ctx.petMenuOpenSub(itemByText(ctx, 'B'));
  const sub = ctx.zuPetMenuSub;
  assert.ok(sub && sub.listeners.scroll && sub.listeners.scroll.length === 1, '子菜单挂了 scroll 监听');
  fireScroll(sub);
  assert.ok(sub.classList.contains('zu-pet3-scrolling'));
  assert.ok(!list.classList.contains('zu-pet3-scrolling'));
  assert.equal(T.live.size, 1);
  ctx.zuPetMenu.close();
  assert.equal(T.live.size, 0);
});
test('滚动条显隐：热更旧代的计时回调自己关闭菜单，不再操作 DOM', () => {
  const ctx = mkCtx(); load(ctx);
  const T = fakeWinTimers(ctx.__win);
  openScrollMenu(ctx);
  const list = ctx.zuPetMenuEl.querySelector('.zu-pet3-menu-list');
  fireScroll(list);
  ctx.stale = () => true;
  assert.deepEqual(T.fire(), [800]);
  assert.equal(ctx.zuPetMenu.isOpen(), false, '旧代菜单已关');
  assert.ok(!list.isConnected, '根已从 body 摘除');
  fireScroll(list);
  assert.equal(T.live.size, 0, '旧代不再挂计时器');
});

/* ---------- PC4 D5 菜单清单与快捷键门（specs/05-ui-ux.md §交互细节） ---------- */
function loadD5(ctx) {
  // 同源码再入一次只取新增符号（本文件上方 load(ctx) 已把 zuPetMenu 装进 ctx；D5 符号同文件）
  load(ctx);
  return { items: ctx.zuPetMenuD5Items, gate: ctx.zuPetMenuKeyGate, ids: ctx.ZU_PET_MENU_D5_IDS };
}

test('D5 清单：逐项齐全且有序（聊天/说句话/播放动画/额度/查询天气/睡觉醒来/暂停恢复/设置/主伙伴/下场）', () => {
  const ctx = mkCtx(); const d5 = loadD5(ctx);
  const items = d5.items({ langEn: false });
  const ids = items.filter((it) => it.id).map((it) => it.id);
  assert.deepEqual(ids, d5.ids, '清单顺序与冻结名单一致');
  const labels = items.filter((it) => it.id).map((it) => it.label);
  assert.ok(labels.some((l) => l.indexOf('聊天(T)') >= 0), '聊天带 T 快捷键标注');
  assert.ok(labels.some((l) => l === '说句话'), '说句话（取代碎碎念入口）');
  assert.ok(labels.every((l) => l.indexOf('碎碎念') < 0 && l.indexOf('IP') < 0 && l.indexOf('梗') < 0), '无碎碎念/IP/独立梗一级菜单');
  assert.ok(labels.some((l) => l === '睡觉(S)'), '睡觉带 S 标注');
  assert.ok(labels.some((l) => l.indexOf('暂停陪伴') >= 0), '暂停陪伴');
  assert.ok(labels.some((l) => l === '下场'), '下场');
  const anim = items.filter((it) => it.id === 'anim')[0];
  assert.equal(anim.disabled, true, '未提供 animChildren 时播放动画禁用');
  assert.ok(items.some((it) => it.sep), '管理项前有分隔');
});

test('D5 清单：清醒/睡眠两态——睡眠禁用非唤醒/管理项并解释；睡觉/醒来与暂停/恢复标签翻转', () => {
  const ctx = mkCtx(); const d5 = loadD5(ctx);
  const asleep = d5.items({ asleep: true, sleepingText: '我在睡觉' });
  const sleepItem = asleep.filter((it) => it.id === 'sleep')[0];
  assert.equal(sleepItem.label, '醒来(S)', '睡眠态显示醒来');
  const pause = asleep.filter((it) => it.id === 'pause')[0];
  assert.equal(pause.disabled, undefined || false, '暂停是管理项不禁用');
  for (const id of ['chat', 'say', 'anim', 'quota', 'weather']) {
    const it = asleep.filter((x) => x.id === id)[0];
    assert.equal(it.disabled, true, id + ' 睡眠禁用');
    assert.equal(it.reason, '我在睡觉', id + ' 禁用解释');
  }
  for (const id of ['sleep', 'pause', 'settings', 'primary', 'exit']) {
    const it = asleep.filter((x) => x.id === id)[0];
    if (id === 'primary') continue;   // primary 随 asleep 禁用（已有 reason）
    assert.ok(!it.disabled, id + ' 可用（唤醒/管理项）');
  }
  const awake = d5.items({});
  assert.equal(awake.filter((it) => it.id === 'sleep')[0].label, '睡觉(S)');
  assert.equal(awake.filter((it) => it.id === 'pause')[0].label, '暂停陪伴');
  const paused = d5.items({ paused: true });
  assert.equal(paused.filter((it) => it.id === 'pause')[0].label, '恢复陪伴');
  const prim = d5.items({ isPrimary: true });
  assert.equal(prim.filter((it) => it.id === 'primary')[0].disabled, true, '已是主伙伴 → 禁用');
});

test('D5 清单：animChildren 注入二级子菜单；pauseSupported=false 显式禁用并解释', () => {
  const ctx = mkCtx(); const d5 = loadD5(ctx);
  const items = d5.items({ animChildren: [{ id: 'anim:daily', label: '待机' }, { id: 'anim:sleep', label: '瞌睡' }] });
  const anim = items.filter((it) => it.id === 'anim')[0];
  assert.equal(anim.disabled, undefined || false);
  assert.deepEqual(JSON.parse(JSON.stringify(anim.children.map((c) => c.id))), ['anim:daily', 'anim:sleep']);
  const noPause = d5.items({ pauseSupported: false });
  const p = noPause.filter((it) => it.id === 'pause')[0];
  assert.equal(p.disabled, true);
  assert.ok(p.reason.indexOf('更新主进程') >= 0, '禁用解释');
});

test('快捷键门：T/S 仅在合法焦点/悬停、无修饰键、非 IME、无输入目标、无模态时消费', () => {
  const ctx = mkCtx(); const d5 = loadD5(ctx);
  const ev = (over) => Object.assign({ key: 't', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, target: { tagName: 'DIV' } }, over);
  assert.equal(d5.gate(ev(), { hoverOk: true }), true, '合法悬停消费');
  assert.equal(d5.gate(ev(), { hoverOk: false }), false, '未悬停宠物不消费（放行宿主）');
  assert.equal(d5.gate(ev({ key: 's' }), { hoverOk: true }), true, 'S 同门');
  assert.equal(d5.gate(ev({ ctrlKey: true }), { hoverOk: true }), false, 'Ctrl 组合不消费');
  assert.equal(d5.gate(ev({ metaKey: true }), { hoverOk: true }), false, 'Cmd 组合不消费');
  assert.equal(d5.gate(ev({ shiftKey: true }), { hoverOk: true }), false, 'Shift 不消费（allowShift 才放行）');
  assert.equal(d5.gate(ev({ shiftKey: true, isComposing: false }), { hoverOk: true, allowShift: true }), true, 'allowShift 显式放行');
  assert.equal(d5.gate(ev({ isComposing: true }), { hoverOk: true }), false, 'IME 组合中不消费');
  assert.equal(d5.gate(ev({ target: { tagName: 'TEXTAREA' } }), { hoverOk: true }), false, '文本输入焦点不消费');
  assert.equal(d5.gate(ev({ target: { tagName: 'INPUT' } }), { hoverOk: true }), false, '输入框不消费');
  assert.equal(d5.gate(ev({ target: { tagName: 'DIV', isContentEditable: true } }), { hoverOk: true }), false, 'contentEditable 不消费');
  assert.equal(d5.gate(ev(), { hoverOk: true, modalOpen: () => true }), false, '模态在场不消费');
  assert.equal(d5.gate(null, { hoverOk: true }), false, '非事件对象放行');
  // 菜单开着：按键归菜单导航
  ctx.zuPetMenu.open({ anchorRect: { left: 0, top: 0 }, title: 'T', items: [{ id: 'a', label: 'A' }], onSelect() {} });
  assert.equal(d5.gate(ev(), { hoverOk: true }), false, '菜单开着不消费');
  ctx.zuPetMenu.close();
});
