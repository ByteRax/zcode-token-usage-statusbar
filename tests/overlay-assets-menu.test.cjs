'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 会话资源中心 · 渲染端入口（specs/session-assets-invoke.md §3）：行捕获（项目 / 任务两种键形态）、
 * 菜单识别与注入（testid 锚 + 多语言文案表 + 结构签名）、激活与回执复核、键盘桥、能力门与零足迹、
 * dispose 与热重载补扫描。纯渲染端；主桥与扩展进程不在本文件。 */

const SRC = readOverlayPart('05-session-assets-menu.js');

/* 极小 DOM 桩：支持标签、.类、[attr]、[attr="v"]、[attr^='v'] 与它们的组合选择器。 */
class FakeEl {
  constructor(tag) {
    this.tag = String(tag || 'div');
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.dispatched = [];
    this.textContent = '';
    this.focused = 0;
    this.style = { cssText: '' };   // 分片的轻提示走 el.style.cssText：真实 DOM 恒有 style
  }
  get tagName() { return this.tag.toUpperCase(); }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get firstChild() { return this.children[0] || null; }
  get nextElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return p.children[i + 1] || null;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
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
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  cloneNode() {
    const c = new FakeEl(this.tag);
    c.attrs = Object.assign({}, this.attrs);
    c.textContent = this.textContent;
    c.children = this.children.slice();
    c.parentNode = this.parentNode;
    return c;
  }
  focus() { this.focused++; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatchEvent(ev) {
    this.dispatched.push(ev);
    (this.listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
  }
  click() {
    const ev = { type: 'click', stopPropagation() {}, preventDefault() {} };
    this.dispatchEvent(ev);
    return ev;
  }
  closest(sel) {
    const m = sel.match(/^\[([A-Za-z-]+)(?:="([^"]*)")?\]$/);
    assert.ok(m, 'unexpected closest sel: ' + sel);
    const attr = m[1];
    const want = m[2];
    let p = this;   // 与真实 closest 一致：先看自己
    while (p) {
      const v = p.attrs[attr];
      if (v !== undefined && (want === undefined || v === want)) return p;
      p = p.parentNode;
    }
    return null;
  }
  _matchSel(sel) {   // 剥掉全部方括号条件，再解析标签与类
    const conds = [];
    const rest = sel.replace(/\[([A-Za-z-]+)(?:([\^])?=(?:"([^"]*)"|'([^']*)'))?\]/g, (s, a, caret, dq, sq) => {
      conds.push({ attr: a, want: dq !== undefined ? dq : sq, prefix: caret === '^' });
      return ' ';
    });
    const m = rest.match(/^\s*([A-Za-z][A-Za-z0-9-]*)?\s*((?:\.[A-Za-z][\w-]*)*)\s*$/);
    assert.ok(m, '不支持的选择器: ' + sel);
    if (m[1] !== undefined && this.tag.toLowerCase() !== m[1].toLowerCase()) return false;
    if (m[2]) {
      const cls = this.attrs.class || '';
      for (const want of m[2].slice(1).split('.')) {
        if (cls.split(/\s+/).indexOf(want) < 0) return false;
      }
    }
    for (const c of conds) {
      const v = this.attrs[c.attr];
      if (v === undefined) return false;
      if (c.want === undefined) continue;
      if (c.prefix ? v.indexOf(c.want) !== 0 : v !== c.want) return false;
    }
    return true;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (c._matchSel(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}

/* 多语言锚点文案（宿主五种语言的两条键） */
const GO = ['前往配置', 'Go to config', '構成へ移動', '구성으로 이동', 'К конфигурации'];
const TRAJ = ['查看调用轨迹', 'View model trajectory', 'モデルの軌跡を表示', '모델 호출 기록 보기', 'Траектория модели'];
const FEEDBACK = ['反馈问题', 'Report issue', '問題を報告', '문제 신고', 'Сообщить о проблеме'];
/* 真机 4.1.2 的锚点形状：属性值 = tab.viewId（<插件 id>@<市场>/<viewId>），不带标签 id 的 extension-view: 前缀 */
const VIEW_ID = 'zcode-token-usage-statusbar@market-x/session-assets';
const CAPS_ON = { sessionAssets: { enabled: true, bridge: true, extension: true } };

function menuItem(testid, text) {
  const el = new FakeEl('div');
  if (testid) el.attrs['data-testid'] = testid;
  el.attrs.role = 'menuitem';
  el.textContent = text || testid || '';
  return el;
}
/* 宿主项目菜单项带 lucide 图标：给模板项补一枚 svg 子节点，验证「沿用模板项的图标位」 */
function withIcon(el) {
  const svg = new FakeEl('svg');
  svg.attrs.class = 'lucide size-4';
  el.appendChild(svg);
  const label = new FakeEl('#text');
  label.text = el.textContent;
  el.appendChild(label);
  el.textContent = '';
  return el;
}
function makeMenu(children, opts) {
  const menu = new FakeEl('div');
  menu.attrs['data-radix-menu-content'] = '';
  menu.attrs.role = 'menu';
  for (const c of children) menu.appendChild(c);
  if (opts && opts.labelledby) menu.attrs['aria-labelledby'] = opts.labelledby;
  return menu;
}
/* 本地项目行：section[data-project-id][data-project-host] → row（真机 DOM 形态） */
function makeProjSection(projectId, hostKind) {
  const sec = new FakeEl('section');
  sec.attrs['data-project-id'] = projectId;
  sec.attrs['data-project-host'] = hostKind || 'local';
  const row = new FakeEl('div');
  row.attrs['data-testid'] = 'virtual-project-row';
  sec.appendChild(row);
  return { sec, row };
}
/* 项目右键菜单：文件项 → worktrees → edit（宿主条目序） */
function makeProjCtxMenu() {
  const files = menuItem('virtual-project-context-files-0', '查看文件 · /tmp/proj-a');
  const w = withIcon(menuItem('virtual-project-worktrees', 'Worktrees'));
  const e = menuItem('virtual-project-edit', '编辑项目');
  const menu = makeMenu([menuItem('virtual-project-context-create-task', '新建任务'), files, w, e]);
  return { menu, files, w, e };
}
/* 项目「…」下拉：worktrees → edit，aria-labelledby 指向行内触发器 */
function makeProjDropMenu(labelledby) {
  const w = withIcon(menuItem('virtual-project-worktrees', 'Worktrees'));
  const e = menuItem('virtual-project-edit', '编辑项目');
  const menu = makeMenu([w, e], { labelledby: labelledby });
  return { menu, w, e };
}
/* 任务右键菜单（宿主条目序：移动分组 → … → 前往配置 → 查看调用轨迹 → 反馈） */
function makeTaskMenu(lang, opts) {
  opts = opts || {};
  const move = menuItem('task-group-move-menu', '移动到项目');
  const pin = menuItem(null, '置顶');
  const go = menuItem(null, opts.goText !== undefined ? opts.goText : GO[lang]);
  const traj = menuItem(null, opts.trajText !== undefined ? opts.trajText : TRAJ[lang]);
  const fb = menuItem(null, '反馈问题');
  const menu = makeMenu([move, new FakeEl('hr'), pin, new FakeEl('hr'), go, new FakeEl('hr'), traj, new FakeEl('hr'), fb]);
  return { menu, move, go, traj };
}
/* 任务行：普通键 <workspaceKey>:<taskId> 或按分组视图的百分号编码键 + data-grouped-task-key */
function makeTaskRow(wsKey, taskId, opts) {
  opts = opts || {};
  const row = new FakeEl(opts.grouped !== undefined ? 'div' : 'li');
  row.attrs['data-testid'] = 'task-item-' + (opts.testidSuffix !== undefined ? opts.testidSuffix : taskId);
  row.attrs['data-task-item-key'] = opts.key !== undefined ? opts.key : (wsKey + ':' + taskId);
  if (opts.grouped !== undefined) row.attrs['data-grouped-task-key'] = opts.grouped;
  let sec = null;
  if (opts.host !== undefined) {
    sec = new FakeEl('section');
    sec.attrs['data-project-id'] = 'proj-1';
    sec.attrs['data-project-host'] = opts.host;
    sec.appendChild(row);
  }
  return { row, sec };
}
function encTaskKey(wsKey, taskId) { return encodeURIComponent(wsKey + '\u0000' + taskId); }
/* 按分组视图分组内行的任务右键菜单（宿主 4.1.2 实测：移动到分组 → 移动到顶部 → ─ → 重命名 / 归档 / 标记为未读
   → ─ → … → 前往配置 → ─ → 反馈问题；没有「查看调用轨迹」） */
function makeGroupedTaskMenu(lang, opts) {
  opts = opts || {};
  const move = menuItem('task-group-move-menu', '移动到分组');
  const top = menuItem(null, '移动到顶部');
  const rename = menuItem(null, '重命名任务');
  const archive = menuItem(null, '归档任务');
  const unread = menuItem(null, '标记为未读');
  const copy = menuItem(null, '复制路径');
  const go = menuItem(null, opts.goText !== undefined ? opts.goText : GO[lang]);
  const fb = menuItem(null, opts.fbText !== undefined ? opts.fbText : FEEDBACK[lang]);
  const sep = () => new FakeEl('hr');
  const menu = makeMenu([move, top, sep(), rename, archive, unread, sep(), copy, go, sep(), fb]);
  return { menu, move, go, fb, copy };
}

function makeCtx(opts) {
  opts = opts || {};
  const ctx = {
    menus: opts.menus || [],
    panes: opts.panes || [],
    byId: opts.byId || {},
    observers: [],
    rafCbs: [],
    rafCancelled: [],
    docListeners: [],
    requests: [],
    pushCalls: [],
    reqSeq: 0,
    timSeq: 0,
    timers: [],
    lang: opts.lang || 'zh',
    staleFlag: false,
    FATAL: {},
    stale() { return ctx.staleFlag; },
    L(zh, en) { return ctx.lang === 'en' ? en : zh; },
    pluginRequest(action, extra, done) {
      ctx.requests.push({ action, extra, done });
      return 'zu-sa-rid-' + (++ctx.reqSeq);
    },
    document: {
      body: new FakeEl('body'),
      activeElement: null,
      querySelectorAll(sel) {
        if (sel === '[data-radix-menu-content][role="menu"]') return ctx.menus.slice();
        if (sel === '[data-extension-view-id]') return ctx.panes.slice();
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (c._matchSel(sel)) out.push(c); walk(c); } };
        walk(this.body);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      createElement(t) { return new FakeEl(t); },
      createTextNode(s) { const n = new FakeEl('#text'); n.text = s; return n; },
      getElementById(id) { return ctx.byId[id] || null; },
      addEventListener(type, fn, capture) { ctx.docListeners.push({ type, fn, capture }); },
      removeEventListener(type, fn, capture) {
        ctx.docListeners = ctx.docListeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
      },
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; ctx.observers.push(this); }
      observe(target, o) { this.target = target; this.options = o; }
      disconnect() { this.disconnected = true; }
    },
    KeyboardEvent: class {
      constructor(type, init) { this.type = type; this.key = init && init.key; }
    },
    requestAnimationFrame(fn) { ctx.rafCbs.push(fn); return ctx.rafCbs.length; },
    cancelAnimationFrame(id) { ctx.rafCancelled.push(id); },
    setTimeout(fn, ms) { ctx.timers.push({ id: ++ctx.timSeq, fn, ms }); return ctx.timSeq; },
    clearTimeout(id) { const i = ctx.timers.findIndex(t => t.id === id); if (i >= 0) ctx.timers.splice(i, 1); },
  };
  ctx.window = {
    __zusagePluginState: opts.pluginState === undefined ? null : opts.pluginState,
    __zusagePluginUpdate: function (s) { ctx.pushCalls.push(s); },
  };
  ctx.origPush = ctx.window.__zusagePluginUpdate;
  ctx.Date = opts.clock ? { now: () => opts.clock.value } : Date;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: '05-session-assets-menu.js' });
  return ctx;
}
function boot(ctx) { ctx.zuSessionAssetsBoot(); }
function listener(ctx, type) {
  const l = ctx.docListeners.filter(x => x.type === type);
  assert.equal(l.length, 1, type + ' 捕获监听唯一');
  return l[0];
}
function firePointerDown(ctx, target, button, pointerType) {
  listener(ctx, 'pointerdown').fn({ target, button: button === undefined ? 2 : button, pointerType: pointerType || 'mouse' });
}
function fireCtxMenu(ctx, target) { listener(ctx, 'contextmenu').fn({ target }); }
function keyEv(key) {
  return { type: 'keydown', key, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
}
function fireKeyDown(ctx, target, key, ev) {
  ev = ev || keyEv(key);
  listener(ctx, 'keydown').fn(ev);
  return ev;
}
function runRaf(ctx) { ctx.rafCbs.splice(0).forEach(fn => fn()); }
function runScan(ctx) { ctx.observers.forEach(o => o.cb()); runRaf(ctx); }
function fireTimers(ctx) { ctx.timers.splice(0).forEach(t => t.fn()); }
function toastOf(ctx) { return ctx.document.body.children.find(c => (c.attrs.class || '').indexOf('zu-sa-tip') >= 0) || null; }
function ourItemOf(menu) { return menu.querySelector('[data-zusage-session-assets]'); }
function paneOf(instanceId, viewId) {
  const p = new FakeEl('div');
  p.attrs['data-extension-view-id'] = viewId === undefined ? VIEW_ID : viewId;
  p.attrs['data-extension-view-instance'] = instanceId;
  return p;
}
function lastReq(ctx) { return ctx.requests[ctx.requests.length - 1]; }

/* ---------- 能力门与零足迹 ---------- */

test('gate off: boot leaves zero footprint (no listeners, no observer, no injection)', () => {
  const { menu } = makeProjCtxMenu();
  const ctx = makeCtx({ menus: [menu], pluginState: null });
  boot(ctx);
  assert.equal(ctx.docListeners.length, 0, '关闭时不挂任何监听');
  assert.equal(ctx.observers.length, 0, '关闭时不挂观察器');
  runScan(ctx);
  assert.equal(ourItemOf(menu), null, '关闭时不注入');
  // 关闭状态下的代际释放不做注入项清除查询（只有挂过的代才需要清）
  const queries = [];
  const realQsa = ctx.document.querySelectorAll.bind(ctx.document);
  ctx.document.querySelectorAll = (sel) => { queries.push(sel); return realQsa(sel); };
  ctx.zuSessionAssetsDispose();
  assert.equal(queries.filter((s) => s.indexOf('data-zusage-session-assets') >= 0).length, 0, '未挂过的代释放时不查注入项');
});

for (const broken of [
  ['enabled false', { sessionAssets: { enabled: false, bridge: true, extension: true } }],
  ['bridge false', { sessionAssets: { enabled: true, bridge: false, extension: true } }],
  ['extension false', { sessionAssets: { enabled: true, bridge: true, extension: false } }],
  ['field missing', { sessionAssets: { enabled: true, bridge: true } }],
  ['frame missing', {}],
]) {
  test('gate off per capability: ' + broken[0], () => {
    const { menu } = makeProjCtxMenu();
    const ctx = makeCtx({ menus: [menu], pluginState: broken[1] });
    boot(ctx);
    runScan(ctx);
    assert.equal(ourItemOf(menu), null, '任一能力缺失或为 false 都不注入');
    assert.equal(ctx.docListeners.length, 0);
  });
}

test('gate on: listeners and observer attach; state frame toggle starts and stops at runtime', () => {
  const ctx = makeCtx({ pluginState: CAPS_ON });
  boot(ctx);
  assert.equal(ctx.docListeners.length, 3, 'contextmenu、pointerdown、keydown 各一枚');
  assert.ok(ctx.docListeners.every(l => l.capture === true), '全部是捕获阶段');
  assert.equal(ctx.observers.length, 1);
  const mo = ctx.observers[0];
  assert.equal(mo.target, ctx.document.body);
  assert.deepEqual({ ...mo.options }, { childList: true }, '观察器只看 body 直属子节点');
  // 运行中关闭：状态帧推 enabled=false 即整体摘除
  ctx.window.__zusagePluginState = { sessionAssets: { enabled: false, bridge: true, extension: true } };
  ctx.window.__zusagePluginUpdate(ctx.window.__zusagePluginState);
  assert.equal(ctx.docListeners.length, 0, '关闭后监听随状态帧摘除');
  assert.equal(mo.disconnected, true, '观察器随状态帧摘除');
  // 运行中再开
  ctx.window.__zusagePluginState = CAPS_ON;
  ctx.window.__zusagePluginUpdate(CAPS_ON);
  assert.equal(ctx.docListeners.length, 3, '重新开启后监听恢复');
});

test('plugin state wrapper is restored on dispose and never clobbers a newer generation', () => {
  const ctx = makeCtx({ pluginState: null });
  boot(ctx);
  assert.notEqual(ctx.window.__zusagePluginUpdate, ctx.origPush, '启动后入口被包装');
  assert.equal(ctx.window.__zusagePluginUpdate.__zuSa, true);
  ctx.zuSessionAssetsDispose();
  assert.equal(ctx.window.__zusagePluginUpdate, ctx.origPush, 'dispose 按引用还原');
  // 新代已覆盖入口时，旧代 dispose 不得覆盖回去
  const ctx2 = makeCtx({ pluginState: null });
  boot(ctx2);
  const newer = function () {};
  ctx2.window.__zusagePluginUpdate = newer;
  ctx2.zuSessionAssetsDispose();
  assert.equal(ctx2.window.__zusagePluginUpdate, newer, '入口已被新代接管时不还原');
});

/* ---------- 行捕获 ---------- */

test('capture: local project row records and drives project context menu injection', () => {
  const { menu, e } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const probe = new FakeEl('span');
  row.appendChild(probe);
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, probe);
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.ok(item, '本地项目右键注入');
  assert.equal(menu.children[menu.children.indexOf(item) + 1], e, '注入在 edit 之前、worktrees 之后');
  assert.equal(item.attrs['data-testid'], undefined, '宿主 testid 剥掉');
  assert.equal(item.attrs.id, undefined, 'id 剥掉');
  assert.equal(item.attrs.tabindex, '-1');
  assert.equal(item.children[0].tag, 'svg', '沿用模板项的图标位');
  assert.equal(item.children[item.children.length - 1].text, '查看项目资源');
});

test('capture: remote project row does not record and clears an earlier record', () => {
  const { menu } = makeProjCtxMenu();
  const localRow = makeProjSection('proj-local').row;
  const remoteRow = makeProjSection('proj-remote', 'ssh-host').row;
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, localRow);
  fireCtxMenu(ctx, remoteRow);   // 非 local：不记录且清掉旧记录
  runScan(ctx);
  assert.equal(ourItemOf(menu), null, '远程项目行不注入');
});

test('capture: a press elsewhere clears the record; left press on a target row keeps it', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  firePointerDown(ctx, row);
  firePointerDown(ctx, new FakeEl('main'));   // 落在别处的按下清空
  runScan(ctx);
  assert.equal(ourItemOf(menu), null, '别处的按下清掉记录');
  firePointerDown(ctx, row);
  firePointerDown(ctx, row, 0);   // 左键落在目标行不动记录
  runScan(ctx);
  assert.ok(ourItemOf(menu), '目标行上的左键不清记录');
});

test('capture: task row with plain <workspaceKey>:<taskId> key records scope fields', () => {
  const { menu, go, traj } = makeTaskMenu(0);
  const { row } = makeTaskRow('/home/me/proj-a', 'sess_ab-1.2');
  const probe = new FakeEl('span');
  row.appendChild(probe);
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  firePointerDown(ctx, probe);
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.ok(item, '普通键任务行注入');
  assert.equal(menu.children[menu.children.indexOf(item) + 1], traj, '注入在「查看调用轨迹」之前');
  assert.equal(item.children[0].text, '查看会话资源', '任务菜单原生项没有图标，不加强加图标');
  assert.equal(go.getAttribute('data-zusage-session-assets'), null, '锚点项本身不带标记');
  item.click();
  const req = ctx.requests[0];
  assert.equal(req.action, 'assets-open');
  // vm 跨域对象不做 deepEqual（原型不同域）：按字段逐项比对
  const sc = req.extra.scope;
  assert.equal(sc.kind, 'session');
  assert.equal(sc.host, 'zcode');
  assert.equal(sc.hostId, 'local');
  assert.equal(sc.sessionId, 'sess_ab-1.2');
  assert.equal(sc.workspaceKey, '/home/me/proj-a');
});

test('capture: grouped view rows (percent-encoded key + data-grouped-task-key) decode to workspaceKey', () => {
  const { menu } = makeTaskMenu(0);
  const wsKey = '/home/me/组 目 录';
  const taskId = 'session_0123456789abcdef0123456789abcdef';
  const key = encTaskKey(wsKey, taskId);
  const { row } = makeTaskRow(wsKey, taskId, { key, grouped: key });
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.ok(item, '按分组视图的行注入');
  item.click();
  assert.equal(ctx.requests[0].extra.scope.workspaceKey, wsKey, '解码一次得到 workspaceKey');
  assert.equal(ctx.requests[0].extra.scope.sessionId, taskId);
});

test('capture: plain keys whose workspaceKey itself contains colons split at the LAST colon', () => {
  // 宿主把键拼成 `${工作区键}:${taskId}`，工作区键是原样的工作目录或远端身份（resolveWorkspaceStateKey）：
  // Windows 盘符、带冒号的远端身份都会让冒号出现在分隔符之前；会话 id 的形状里没有冒号
  const cases = [
    ['C:\\Users\\me\\proj-a', 'sess_win-1'],
    ['ssh://host:2222/ws', 'sess_idn-1'],
    ['/a/b:c/d', 'sess_colon-1'],
  ];
  for (const [wsKey, taskId] of cases) {
    const { menu } = makeTaskMenu(0);
    const { row } = makeTaskRow(wsKey, taskId);
    const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
    boot(ctx);
    fireCtxMenu(ctx, row);
    runScan(ctx);
    ourItemOf(menu).click();
    assert.equal(ctx.requests[0].extra.scope.workspaceKey, wsKey, '工作区键取到最后一个冒号之前：' + wsKey);
    assert.equal(ctx.requests[0].extra.scope.sessionId, taskId);
  }
});

test('scope over 2 KiB in UTF-8 bytes is refused even when its code-unit length is under the limit', () => {
  const { menu } = makeTaskMenu(0);
  const wsKey = '/' + '水'.repeat(700);   // 701 个码元、2101 个 UTF-8 字节
  const { row } = makeTaskRow(wsKey, 'sess_cjk');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  assert.ok(ourItemOf(menu), '行本身有效，入口照常注入');
  ourItemOf(menu).click();
  assert.deepEqual(ctx.requests, [], '按 UTF-8 字节超 2 KiB 的 scope 不发请求（与主桥同口径）');
  assert.equal(ctx.FATAL.sessionAssetsErr.n, 1, '计一次失败');
  // 对照：同样码元数的 ASCII 路径在限内，照常发出
  const okKey = '/' + 'x'.repeat(700);
  const { row: okRow } = makeTaskRow(okKey, 'sess_ascii');
  const ctx2 = makeCtx({ menus: [makeTaskMenu(0).menu], pluginState: CAPS_ON });
  boot(ctx2);
  fireCtxMenu(ctx2, okRow);
  runScan(ctx2);
  ourItemOf(ctx2.menus[0]).click();
  assert.equal(ctx2.requests.length, 1, '701 字节的 ASCII 路径在 2 KiB 内');
  assert.equal(ctx2.requests[0].extra.scope.workspaceKey, okKey);
});

for (const bad of [
  ['two attrs unequal', (ws, id) => ({ key: ws + ':' + id, grouped: encTaskKey(ws, id) + 'x' })],
  ['decode failure', () => ({ key: '%zzbad', grouped: '%zzbad' })],
  ['grouped tail not taskId', (ws) => ({ key: encTaskKey(ws, 'other'), grouped: encTaskKey(ws, 'other') })],
  ['plain tail mismatch', (ws, id) => ({ key: ws + ':' + id + 'x' })],
  ['no colon', (ws, id) => ({ key: ws + id })],
  ['second NUL', (ws, id) => ({ key: encTaskKey(ws + '\u0000extra', id), grouped: encTaskKey(ws + '\u0000extra', id) })],
  ['bad taskId shape', (ws) => ({ key: ws + ':oops', testidSuffix: 'oops' })],
  ['empty workspaceKey', (ws, id) => ({ key: ':' + id })],
]) {
  test('capture rejects malformed task keys: ' + bad[0], () => {
    const { menu } = makeTaskMenu(0);
    const wsKey = '/tmp/ws';
    const taskId = 'sess_ok';
    const { row } = makeTaskRow(wsKey, taskId, bad[1](wsKey, taskId));
    const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
    boot(ctx);
    firePointerDown(ctx, row);
    runScan(ctx);
    assert.equal(ourItemOf(menu), null, bad[0] + ' 的行不注入');
    assert.deepEqual(ctx.requests, [], '也不发起请求');
  });
}

test('capture: task row inside a non-local project section is not recorded', () => {
  const { menu } = makeTaskMenu(0);
  const { row } = makeTaskRow('/tmp/ws', 'sess_remote1', { host: 'remote-ssh' });
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  assert.equal(ourItemOf(menu), null, '非 local 宿主内的任务行不记录');
});

test('capture: source record expires after 8 seconds', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const clock = { value: 1000000 };
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, clock });
  boot(ctx);
  firePointerDown(ctx, row);
  clock.value += 7999;
  runScan(ctx);
  assert.ok(ourItemOf(menu), '窗口内注入');
  menu.removeChild(ourItemOf(menu));
  clock.value += 2;   // 过 8 秒：记录过期
  runScan(ctx);
  assert.equal(ourItemOf(menu), null, '过期记录不注入');
});

test('capture: record is consumed once; a second activation sends nothing', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item = ourItemOf(menu);
  item.click();
  assert.equal(ctx.requests.length, 1);
  const sc = ctx.requests[0].extra.scope;   // vm 跨域对象按字段比对
  assert.equal(sc.kind, 'project');
  assert.equal(sc.host, 'zcode');
  assert.equal(sc.hostId, 'local');
  assert.equal(sc.projectId, 'proj-abc');
  item.click();
  assert.equal(ctx.requests.length, 1, '用一次即清：第二次点击不发请求');
});

/* ---------- 菜单识别与注入 ---------- */

test('project context menu: missing either anchor means no injection', () => {
  const onlyEdit = makeMenu([menuItem('virtual-project-context-files-0', '查看文件 · /tmp/a'), menuItem('virtual-project-edit', '编辑项目')]);
  const onlyWt = makeMenu([menuItem('virtual-project-worktrees', 'Worktrees')]);
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [onlyEdit, onlyWt], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  assert.equal(ourItemOf(onlyEdit), null, '缺 worktrees 锚不注入');
  assert.equal(ourItemOf(onlyWt), null, '缺 edit 锚不注入');
});

test('project dropdown: trigger row section attrs supply projectId; scan is idempotent', () => {
  const { sec, row } = makeProjSection('proj-drop-9');
  const trig = new FakeEl('button');
  trig.attrs.id = 'trig-1';
  row.appendChild(trig);
  const { menu } = makeProjDropMenu('trig-1');
  const ctx = makeCtx({ menus: [menu], byId: { 'trig-1': trig }, pluginState: CAPS_ON });
  boot(ctx);
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.ok(item, '「…」下拉注入');
  assert.equal(menu.children.indexOf(item), 1, '插在 worktrees 之后、edit 之前');
  item.click();
  assert.equal(ctx.requests[0].extra.scope.projectId, 'proj-drop-9', 'projectId 取 section 属性');
  runScan(ctx);
  assert.equal(menu.querySelectorAll('[data-zusage-session-assets]').length, 1, '重复扫描不重复插入');
  void sec;
});

test('project dropdown: remote row or unresolvable labelledby means no injection', () => {
  const { row } = makeProjSection('proj-r', 'remote-x');
  const trig = new FakeEl('button');
  trig.attrs.id = 'trig-2';
  row.appendChild(trig);
  const menuA = makeProjDropMenu('trig-2').menu;
  const menuB = makeProjDropMenu('gone-3').menu;
  const ctx = makeCtx({ menus: [menuA, menuB], byId: { 'trig-2': trig }, pluginState: CAPS_ON });
  boot(ctx);
  runScan(ctx);
  assert.equal(ourItemOf(menuA), null, '远程行不注入');
  assert.equal(ourItemOf(menuB), null, 'labelledby 解析不到不注入');
});

for (let lang = 0; lang < 5; lang++) {
  test('task menu injects in all five host languages (' + GO[lang] + ')', () => {
    const { menu, traj } = makeTaskMenu(lang);
    const { row } = makeTaskRow('/tmp/ws', 'sess_lang');
    const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
    boot(ctx);
    fireCtxMenu(ctx, row);
    runScan(ctx);
    const item = ourItemOf(menu);
    assert.ok(item, '该语言下注入');
    assert.equal(menu.children[menu.children.indexOf(item) + 1], traj, '位置在「查看调用轨迹」之前');
    assert.equal(menu.children[menu.children.indexOf(item) - 1].textContent.indexOf('前往配置') >= 0 || GO.indexOf(menu.children[menu.children.indexOf(item) - 1].textContent) >= 0 || menu.children[menu.children.indexOf(item) - 1].tag === 'hr', true, '前一项是分隔线或「前往配置」');
  });
}

test('task menu refuses duplicated anchor labels, wrong order or wrong first item', () => {
  const dup = makeTaskMenu(0, { trajText: '前往配置' }).menu;   // 「前往配置」命中两枚
  const rev = makeTaskMenu(0, { goText: '查看调用轨迹', trajText: '前往配置' }).menu;   // 顺序颠倒
  const noFirst = makeMenu([menuItem(null, '前往配置'), menuItem(null, '查看调用轨迹')]);   // 首项不是移动分组
  const { row } = makeTaskRow('/tmp/ws', 'sess_ok');
  const ctx = makeCtx({ menus: [dup, rev, noFirst], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  assert.equal(ourItemOf(dup), null, '文案重复不注入');
  assert.equal(ourItemOf(rev), null, '顺序不对不注入');
  assert.equal(ourItemOf(noFirst), null, '首项不是 task-group-move-menu 不注入');
});

for (let lang = 0; lang < 5; lang++) {
  test('grouped-view task menu (no trajectory item) injects right after "go to config" in all five host languages (' + GO[lang] + ')', () => {
    const { menu, go, fb } = makeGroupedTaskMenu(lang);
    const wsKey = '/tmp/ws';
    const taskId = 'sess_grp';
    const key = encTaskKey(wsKey, taskId);
    const { row } = makeTaskRow(wsKey, taskId, { key, grouped: key });   // 分组视图的行是 div、带两个键属性
    const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
    boot(ctx);
    fireCtxMenu(ctx, row);
    runScan(ctx);
    const item = ourItemOf(menu);
    assert.ok(item, '该语言下注入');
    assert.equal(menu.children[menu.children.indexOf(item) - 1], go, '紧跟「前往配置」');
    assert.equal(menu.children[menu.children.indexOf(item) + 1].tag, 'hr', '在其后的分隔线之前');
    assert.equal(menu.querySelectorAll("[role='menuitem']").slice(-1)[0], fb, '「反馈问题」仍是末项');
    assert.equal(item.children[0].text, '查看会话资源', '任务菜单原生项没有图标，不加强加的图标');
    item.click();
    assert.equal(ctx.requests[0].action, 'assets-open');
    assert.equal(ctx.requests[0].extra.scope.workspaceKey, wsKey);
    assert.equal(ctx.requests[0].extra.scope.sessionId, taskId);
  });
}

test('grouped-view task menu: without a separator the entry lands right before the feedback item', () => {
  const go = menuItem(null, '前往配置');
  const fb = menuItem(null, '反馈问题');
  const menu = makeMenu([menuItem('task-group-move-menu', '移动到分组'), go, fb]);
  const { row } = makeTaskRow('/tmp/ws', 'sess_grp2');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.ok(item, '「前往配置」直接挨着末项「反馈问题」也注入');
  assert.equal(menu.children[menu.children.indexOf(item) - 1], go);
  assert.equal(menu.children[menu.children.indexOf(item) + 1], fb);
});

test('grouped-view shape refuses: feedback not last, duplicated feedback or trajectory, another item in between, or no closing anchor', () => {
  const mv = () => menuItem('task-group-move-menu', '移动到分组');
  const hr = () => new FakeEl('hr');
  const cases = [
    ['feedback not last', makeMenu([mv(), menuItem(null, '前往配置'), hr(), menuItem(null, '反馈问题'), menuItem(null, '其它项')])],
    ['duplicated feedback', makeMenu([mv(), menuItem(null, '前往配置'), hr(), menuItem(null, '反馈问题'), menuItem(null, '反馈问题')])],
    ['duplicated feedback, the extra one before go-to-config', makeMenu([mv(), menuItem(null, '反馈问题'), hr(), menuItem(null, '前往配置'), hr(), menuItem(null, '反馈问题')])],
    ['feedback label elsewhere, other closing item', makeMenu([mv(), menuItem(null, '反馈问题'), menuItem(null, '前往配置'), hr(), menuItem(null, '其它项')])],
    ['another item between', makeMenu([mv(), menuItem(null, '前往配置'), menuItem(null, '其它项'), hr(), menuItem(null, '反馈问题')])],
    ['duplicated trajectory', makeMenu([mv(), menuItem(null, '前往配置'), menuItem(null, '查看调用轨迹'), menuItem(null, '查看调用轨迹'), hr(), menuItem(null, '反馈问题')])],
    ['no closing anchor', makeMenu([mv(), menuItem(null, '前往配置'), hr(), menuItem(null, '其它项')])],
    ['feedback before go-to-config', makeMenu([mv(), menuItem(null, '反馈问题'), hr(), menuItem(null, '前往配置')])],
    ['grouped shape with aria-labelledby', (() => { const m = makeMenu([mv(), menuItem(null, '前往配置'), hr(), menuItem(null, '反馈问题')], { labelledby: 'x' }); return m; })()],
  ];
  const { row } = makeTaskRow('/tmp/ws', 'sess_ok');
  const ctx = makeCtx({ menus: cases.map((c) => c[1]), pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  for (const [note, menu] of cases) assert.equal(ourItemOf(menu), null, note + ' 不注入');
  assert.deepEqual(ctx.requests, [], '也不发起请求');
});

test('workspace header task dropdown (aria-labelledby) is never injected', () => {
  const { menu } = makeTaskMenu(0);
  menu.attrs['aria-labelledby'] = 'head-trig';
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  runScan(ctx);
  assert.equal(ourItemOf(menu), null, '头部任务下拉不注入');
});

test('labels follow overlay language via L()', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, lang: 'en' });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.equal(item.children[item.children.length - 1].text, 'View project assets');
});

/* ---------- 激活 ---------- */

test('activation re-checks the gate and stale(): neither passes, no request', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item = ourItemOf(menu);
  ctx.staleFlag = true;
  item.click();
  assert.deepEqual(ctx.requests, [], '浮层已失效时不发请求');
  ctx.staleFlag = false;
  ctx.window.__zusagePluginState = { sessionAssets: { enabled: true, bridge: true, extension: false } };
  item.click();
  assert.deepEqual(ctx.requests, [], '能力门不再全真时不发请求');
});

test('scope larger than 2 KiB is refused without a request', () => {
  const { menu } = makeTaskMenu(0);
  const wsKey = '/tmp/' + 'x'.repeat(3000);
  const { row } = makeTaskRow(wsKey, 'sess_big');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  assert.deepEqual(ctx.requests, [], '超 2 KiB 的 scope 不发请求');
  assert.ok(ctx.FATAL.sessionAssetsErr && ctx.FATAL.sessionAssetsErr.n === 1, '计一次失败');
});

test('activation dispatches Escape so the host closes the menu', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item = ourItemOf(menu);
  item.click();
  const esc = item.dispatched.filter(x => x.type === 'keydown');
  assert.ok(esc.length === 1 && esc[0].key === 'Escape', '点击后派发 Escape 关菜单（激活路径统一派发）');
});

test('pluginRequest is called with action/scope shape and our one-shot callback', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  const req = ctx.requests[0];
  assert.equal(req.action, 'assets-open');
  assert.deepEqual(Object.keys(req.extra), ['scope'], '除 scope 外不带其它键');
  assert.equal(typeof req.done, 'function', '回执回调随请求登记');
});

test('only the latest in-flight request is honored; late old acks are ignored', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();   // 第一次发起（rid-1）
  // 宿主重建菜单项（Radix 重渲染常态）后再右键一次：新项携带新行身份，第二次发起（rid-2）
  menu.removeChild(ourItemOf(menu));
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  assert.equal(ctx.requests.length, 2);
  ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: 'inst-old' });
  assert.equal(toastOf(ctx), null, '旧回执静默忽略');
  assert.equal(ctx.timers.length, 0, '旧回执不启动复核定时器');
  ctx.panes.push(paneOf('inst-new'));
  ctx.requests[1].done({ id: 'zu-sa-rid-2', ok: true, status: 'bound', instanceId: 'inst-new' });
  assert.equal(ctx.timers.length, 0, '最新回执当场复核通过、无定时器');
  assert.equal(toastOf(ctx), null);
});

/* ---------- 克隆只借外观：禁用态 / 高亮态不照抄 ---------- */

/* 真机 4.1.2 实测：任务菜单挂载后头几十毫秒「前往配置」是禁用态（宿主随后才启用）。克隆若照抄禁用属性，
   入口就永远禁用（pointer-events:none、字色变淡），点击落到菜单容器上。 */
test('a template item that is disabled/highlighted at clone time does not make the entry disabled', () => {
  const mark = (el) => { el.attrs['aria-disabled'] = 'true'; el.attrs['data-disabled'] = ''; el.attrs['data-highlighted'] = ''; el.attrs.id = 'radix-host-id'; };
  const cases = [];
  { const m = makeTaskMenu(0); mark(m.go); const t = makeTaskRow('/synthetic/ws', 'sess_a'); cases.push({ name: 'task menu', menu: m.menu, row: t.row }); }
  { const m = makeGroupedTaskMenu(0); mark(m.go); const k = encTaskKey('/synthetic/ws', 'sess_b'); const t = makeTaskRow('/synthetic/ws', 'sess_b', { key: k, grouped: k }); cases.push({ name: 'grouped task menu', menu: m.menu, row: t.row }); }
  { const m = makeProjCtxMenu(); mark(m.w); const p = makeProjSection('proj-abc'); cases.push({ name: 'project context menu', menu: m.menu, row: p.row }); }
  for (const c of cases) {
    const ctx = makeCtx({ menus: [c.menu], pluginState: CAPS_ON });
    boot(ctx);
    fireCtxMenu(ctx, c.row);
    runScan(ctx);
    const mine = ourItemOf(c.menu);
    assert.ok(mine, c.name + '：有入口');
    assert.deepStrictEqual(Object.keys(mine.attrs).sort(), ['data-zusage-session-assets', 'role', 'tabindex'], c.name + '：只剩 role、tabindex 与幂等标记');
    assert.equal(mine.attrs['aria-disabled'], undefined, c.name + '：不禁用');
    assert.equal(mine.attrs['data-disabled'], undefined);
    assert.equal(mine.attrs['data-highlighted'], undefined, c.name + '：不带高亮态');
    mine.click();
    assert.equal(ctx.requests.length, 1, c.name + '：入口可以激活');
  }
});

/* ---------- 回执与复核 ---------- */

test('bound ack verifies immediately when the pane instance matches', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, panes: [paneOf('inst-7')] });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: 'inst-7' });
  assert.equal(toastOf(ctx), null, '复核通过无提示');
  assert.equal(ctx.timers.length, 0, '不留下定时器');
});

/* 真机首验回归：P0 把标签 id 的形状（extension-view:<插件 id>@…）当成了锚点属性值，浮层按它找窗格永远找不到，
   每次成功打开都在 2 秒后误报「未能确认打开的范围」。锚点刚入 DOM（宿主 preparing 阶段）时实例属性是空串，
   mounted 才写入，所以复核要等到宿主写完。 */
test('real-host anchor shape (tab.viewId, no tab-id prefix): empty instance attr waits until the host writes it', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const clock = { value: 500000 };
  const pane = paneOf('', 'zcode-token-usage-statusbar@zusage-dev2/session-assets');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, clock, panes: [pane] });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: '689949d1-e067-41c4-8e69-f50e4d629cf6' });
  assert.equal(ctx.timers.length, 1, '实例属性还是空串：在 50ms 节拍上等宿主写入');
  clock.value += 50;
  fireTimers(ctx);
  assert.equal(ctx.timers.length, 1, '有界窗口内继续等');
  assert.equal(toastOf(ctx), null);
  pane.attrs['data-extension-view-instance'] = '689949d1-e067-41c4-8e69-f50e4d629cf6';
  fireTimers(ctx);
  assert.equal(ctx.timers.length, 0, '宿主写入后当场复核通过、不留定时器');
  assert.equal(toastOf(ctx), null, '成功打开不弹任何提示');
  assert.equal(ctx.FATAL.sessionAssetsErr, undefined, '不计失败');
});

test('tab-id-shaped ids, other plugins, other views and longer suffixes are not pane anchors', () => {
  for (const id of ['extension-view:zcode-token-usage-statusbar@market-x/session-assets',
    'other-plugin@market-x/session-assets',
    'zcode-token-usage-statusbar@market-x/context',
    'zcode-token-usage-statusbar@market-x/session-assets-extra',
    'x-zcode-token-usage-statusbar@market-x/session-assets']) {
    const { menu } = makeProjCtxMenu();
    const { row } = makeProjSection('proj-abc');
    const clock = { value: 500000 };
    const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, clock, panes: [paneOf('inst-7', id)] });
    boot(ctx);
    fireCtxMenu(ctx, row);
    runScan(ctx);
    ourItemOf(menu).click();
    ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: 'inst-7' });
    assert.equal(ctx.timers.length, 1, id + ' 不算本视图窗格');
    clock.value += 2001;
    fireTimers(ctx);
    assert.ok(toastOf(ctx), id + ' → binding_unverified');
  }
});

test('bound ack with mismatching pane ends in binding_unverified after the bounded window', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const clock = { value: 500000 };
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, clock, panes: [paneOf('other-inst')] });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: 'inst-7' });
  assert.equal(ctx.timers.length, 1, '等 DOM 的复核在 50ms 节拍上');
  clock.value += 2001;   // 越过 2 秒有界窗口
  fireTimers(ctx);
  const tip = toastOf(ctx);
  assert.ok(tip, '超时给中性提示');
  assert.equal(tip.textContent, '未能确认打开的范围，请从启动器手动打开');
  assert.ok((tip.attrs.class || '').indexOf('tip') >= 0, '复用 tooltip 根类（配色、层级与 no-drag 来自已登记根）');
  assert.equal(ctx.FATAL.sessionAssetsErr.n, 1, '计一次失败');
  fireTimers(ctx);   // 提示自身的 3 秒定时器
  assert.equal(toastOf(ctx), null, '提示 3 秒后自动消失');
});

test('failed/superseded/timeout acks map to neutral hints; superseded stays silent', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON });
  boot(ctx);
  const cases = [
    [{ ok: false, status: 'failed', reason: 'permission-denied' }, '需要会话读取授权后才能查看资源'],
    [{ ok: false, status: 'failed', reason: 'scope_mismatch' }, '该对象已不在当前归属内，请刷新侧栏后重试'],
    [{ ok: false, status: 'failed', reason: 'remote_unsupported' }, '远程会话的资源暂不支持'],
    [{ ok: false, status: 'failed', reason: 'unsupported-version' }, '当前宿主版本不支持资源中心'],
    [{ ok: false, status: 'multi_window' }, '多窗口下暂不支持从右键打开，请从启动器手动选择'],
    [{ ok: false, status: 'timeout' }, '资源中心正忙，请稍后重试'],
    [{ ok: false, status: 'busy' }, '资源中心正忙，请稍后重试'],
    [{ ok: false, status: 'unavailable', reason: 'disabled' }, '资源中心不可用（需要较新的插件与主桥）'],
    [{ ok: false, status: 'failed', reason: 'ambiguous_instance' }, '未能确认打开的范围，请从启动器手动打开'],
  ];
  for (const [reply, text] of cases) {
    const prev = ourItemOf(menu);
    if (prev) menu.removeChild(prev);   // 宿主重建菜单项：每轮一枚带新行身份的项
    fireCtxMenu(ctx, row);
    runScan(ctx);
    ourItemOf(menu).click();
    lastReq(ctx).done(Object.assign({ id: 'zu-sa-rid-x' }, reply));
    const tip = toastOf(ctx);
    assert.ok(tip, reply.status + '/' + (reply.reason || '') + ' 有提示');
    assert.equal(tip.textContent, text);
    fireTimers(ctx);   // 3 秒提示定时器
    assert.equal(toastOf(ctx), null, '上一条提示已消失');
  }
  // superseded：静默
  const prev2 = ourItemOf(menu);
  if (prev2) menu.removeChild(prev2);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  lastReq(ctx).done({ id: 'zu-sa-rid-x', ok: false, status: 'superseded' });
  assert.equal(toastOf(ctx), null, 'superseded 不提示');
});

test('hints are static: scope values never leak into toast text', () => {
  const { menu } = makeTaskMenu(0);
  const wsKey = '/tmp/SECRETDIR-marker';
  const { row } = makeTaskRow(wsKey, 'sess_leak');
  const clock = { value: 100000 };
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, panes: [paneOf('mismatch')], clock });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: 'inst-x' });
  clock.value += 2001;
  fireTimers(ctx);
  const tip = toastOf(ctx);
  assert.ok(tip, 'binding_unverified 有提示');
  assert.equal(tip.textContent.indexOf('SECRETDIR'), -1, '提示不拼 scope 值');
  fireTimers(ctx);
});

/* ---------- 键盘桥 ---------- */

function injectDrop(ctx) {
  const { row } = makeProjSection('proj-kb');
  const trig = new FakeEl('button');
  trig.attrs.id = 'trig-kb';
  row.appendChild(trig);
  const { menu } = makeProjDropMenu('trig-kb');
  ctx.menus.push(menu);
  ctx.byId['trig-kb'] = trig;
  runScan(ctx);
  const item = ourItemOf(menu);
  assert.ok(item, '前置：下拉已注入');
  return { menu, item, wt: menu.children[0] };
}

test('keyboard: ArrowDown on the highlighted host item before ours hands over to our item', () => {
  const ctx = makeCtx({ pluginState: CAPS_ON });
  boot(ctx);
  const { item, wt } = injectDrop(ctx);
  wt.setAttribute('data-highlighted', '');
  ctx.document.activeElement = wt;
  const ev = fireKeyDown(ctx, wt, 'ArrowDown');
  assert.ok(ev.prevented && ev.stopped, '按键被拦下，宿主不移动焦点');
  assert.equal(item.focused, 1, '焦点移到我们项');
  assert.equal(wt.getAttribute('data-highlighted'), null, '宿主项高亮移除');
  assert.equal(item.getAttribute('data-highlighted'), '', '我们项自挂高亮');
});

test('keyboard: arrows on our item move focus to neighbor host items and block; Escape/Tab/others never blocked', () => {
  const ctx = makeCtx({ pluginState: CAPS_ON });
  boot(ctx);
  const { menu, item } = injectDrop(ctx);
  ctx.document.activeElement = item;
  const evDown = fireKeyDown(ctx, item, 'ArrowDown');
  assert.ok(evDown.prevented && evDown.stopped);
  assert.equal(menu.querySelector('[data-testid="virtual-project-edit"]').focused, 1, 'ArrowDown 聚焦后一个宿主项');
  assert.equal(item.getAttribute('data-highlighted'), null, '离开时自身高亮撤掉');
  const evUp = fireKeyDown(ctx, item, 'ArrowUp');
  assert.ok(evUp.prevented && evUp.stopped);
  assert.equal(menu.querySelector('[data-testid="virtual-project-worktrees"]').focused, 1, 'ArrowUp 聚焦前一个宿主项');
  const esc = fireKeyDown(ctx, item, 'Escape');
  assert.equal(esc.prevented, false, 'Escape 不拦');
  const tab = fireKeyDown(ctx, item, 'Tab');
  assert.equal(tab.prevented, false, 'Tab 不拦');
  const left = fireKeyDown(ctx, item, 'ArrowLeft');
  assert.equal(left.prevented, false, '其余按键一律不拦');
});

test('keyboard: Enter and space on our item activate along the click path', () => {
  const ctx = makeCtx({ pluginState: CAPS_ON });
  boot(ctx);
  const { menu } = injectDrop(ctx);
  const { row } = makeProjSection('proj-kb');
  fireCtxMenu(ctx, row);   // 造一条在有效期内的项目记录供扫描定格到项上
  runScan(ctx);
  menu.removeChild(ourItemOf(menu));   // 宿主重建：让下拉里的项拿到这份记录
  runScan(ctx);
  const item2 = ourItemOf(menu);
  ctx.document.activeElement = item2;
  fireKeyDown(ctx, item2, 'Enter');
  assert.equal(ctx.requests.length, 1, 'Enter 走与点击相同的激活路径');
  // 用一次即清后再来一轮（宿主重建菜单项）
  menu.removeChild(item2);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  const item3 = ourItemOf(menu);
  ctx.document.activeElement = item3;
  fireKeyDown(ctx, item3, ' ');
  assert.equal(ctx.requests.length, 2, '空格同样激活');
});

test('keyboard: ArrowDown takeover requires the host item to be highlighted and adjacent-before-ours', () => {
  const ctx = makeCtx({ pluginState: CAPS_ON });
  boot(ctx);
  const { menu, item, wt } = injectDrop(ctx);
  ctx.document.activeElement = wt;   // 未高亮
  fireKeyDown(ctx, wt, 'ArrowDown');
  assert.equal(item.focused, 0, '非高亮宿主项不接手');
  wt.setAttribute('data-highlighted', '');
  const edit = menu.querySelector('[data-testid="virtual-project-edit"]');
  edit.setAttribute('data-highlighted', '');
  ctx.document.activeElement = edit;   // 高亮但下一个菜单项不是我们
  fireKeyDown(ctx, edit, 'ArrowDown');
  assert.equal(item.focused, 0, '邻项不是我们项不接手');
});

/* ---------- 生命周期 ---------- */

test('dispose removes listeners, observer, timers, toast and in-flight state', () => {
  const { menu } = makeProjCtxMenu();
  const { row } = makeProjSection('proj-abc');
  const ctx = makeCtx({ menus: [menu], pluginState: CAPS_ON, panes: [paneOf('mismatch')] });
  boot(ctx);
  fireCtxMenu(ctx, row);
  runScan(ctx);
  ourItemOf(menu).click();
  ctx.requests[0].done({ id: 'zu-sa-rid-1', ok: true, status: 'bound', instanceId: 'inst-7' });
  assert.equal(ctx.timers.length, 1, '复核定时器在途');
  ctx.zuSessionAssetsDispose();
  assert.equal(ctx.docListeners.length, 0, '监听随代际摘除');
  assert.equal(ctx.observers.every(o => o.disconnected), true, '观察器随代际摘除');
  assert.equal(ctx.timers.length, 0, '复核定时器已随 dispose 清掉');
  assert.equal(toastOf(ctx), null);
  // dispose 后迟到的回执不再产生任何动作
  const toasts = ctx.document.body.children.filter(c => (c.attrs.class || '').indexOf('zu-sa-tip') >= 0);
  assert.equal(toasts.length, 0, 'dispose 后无新提示');
});

test('hot reload: boot re-scans already-open menus immediately (dropdown needs no record)', () => {
  const { sec, row } = makeProjSection('proj-hot');
  const trig = new FakeEl('button');
  trig.attrs.id = 'trig-hot';
  row.appendChild(trig);
  const { menu } = makeProjDropMenu('trig-hot');
  const ctx = makeCtx({ menus: [menu], byId: { 'trig-hot': trig }, pluginState: CAPS_ON });
  boot(ctx);   // 无任何事件：启动即补一次扫描
  assert.ok(ourItemOf(menu), '跨代际存活的已开菜单被补注入');
  void sec;
});

test('turning the capability off removes the entry from already-open menus', () => {
  const trig = new FakeEl('button');
  trig.attrs.id = 'trig-off';
  const { row } = makeProjSection('proj-abc');
  row.appendChild(trig);
  const { menu } = makeProjDropMenu('trig-off');   // 菜单挂在 body 下：移除走 document 的查询路径
  const ctx = makeCtx({ menus: [menu], byId: { 'trig-off': trig }, pluginState: CAPS_ON });
  ctx.document.body.appendChild(menu);
  boot(ctx);
  runScan(ctx);
  const injected = ourItemOf(menu);
  assert.ok(injected, '开启时注入');
  ctx.window.__zusagePluginState = { sessionAssets: { enabled: false, bridge: true, extension: true } };
  ctx.window.__zusagePluginUpdate(ctx.window.__zusagePluginState);
  assert.equal(ourItemOf(menu), null, '能力门关闭后已打开菜单里的入口被移除');
  assert.equal(menu.children.indexOf(injected), -1, '旧节点确实离开了菜单');
  // 重新开启：菜单还开着就重新注入
  ctx.window.__zusagePluginState = CAPS_ON;
  ctx.window.__zusagePluginUpdate(CAPS_ON);
  runScan(ctx);
  assert.ok(ourItemOf(menu), '重新开启后补回');
});

test('boot removes leftover injected items of a previous generation; only what the new generation can vouch for comes back', () => {
  const trig = new FakeEl('button');
  trig.attrs.id = 'trig-gen';
  const { row } = makeProjSection('proj-abc');
  row.appendChild(trig);
  const drop = makeProjDropMenu('trig-gen').menu;       // 「…」下拉：身份取自触发器行，新代能重新担保
  const ctxMenu = makeProjCtxMenu().menu;                // 右键菜单：没有捕获记录，新代不补
  const stale = () => { const s = menuItem('gone', '旧项'); s.attrs['data-zusage-session-assets'] = '1'; return s; };
  const staleDrop = stale();
  const staleCtx = stale();
  drop.appendChild(staleDrop);
  ctxMenu.appendChild(staleCtx);
  const ctx = makeCtx({ menus: [drop, ctxMenu], byId: { 'trig-gen': trig }, pluginState: CAPS_ON });
  ctx.document.body.appendChild(drop);
  ctx.document.body.appendChild(ctxMenu);
  boot(ctx);
  assert.equal(drop.children.indexOf(staleDrop), -1, '下拉里的旧项已清');
  assert.equal(drop.querySelectorAll('[data-zusage-session-assets]').length, 1, '下拉：本代重新注入恰好一枚');
  const fresh = ourItemOf(drop);
  assert.equal(fresh.children[fresh.children.length - 1].text, '查看项目资源', '新项是本代建的');
  assert.equal(ctxMenu.children.indexOf(staleCtx), -1, '右键菜单里的旧项已清');
  assert.equal(ourItemOf(ctxMenu), null, '右键菜单：没有捕获记录不补（fail-closed）');
  // 同一代重复启动不再清（幂等：已注入的入口不因再次启动而消失）
  boot(ctx);
  assert.equal(ourItemOf(drop), fresh, '同代再次启动不动已注入的项');
});

test('boot sweeps leftover toast nodes from a crashed previous generation', () => {
  const ctx = makeCtx({ pluginState: CAPS_ON });
  const leftover = new FakeEl('div');
  leftover.attrs.class = 'tip zu-sa-tip';
  ctx.document.body.appendChild(leftover);
  boot(ctx);
  assert.equal(ctx.document.body.children.indexOf(leftover), -1, '上一代残留的提示节点被清掉');
});
