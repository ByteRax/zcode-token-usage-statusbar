'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v512 任务侧栏「后台运行中」动态标识（specs/task-background-running-badge.md）：05 分片的点亮判定
 * （fiber 上溯取任务对象、hasBackgroundWork 严格 true、本体运行中不叠加、fail-closed）、按标题归属记录
 * 插入、React 挤位挪回、孤儿摘除、幂等、自续约对账拍（不占补拍登记表）、代际归属（标识与样式表只归本代）、
 * dispose、顶层零副作用、移动远控模式不启动，以及四处接线（12 启动 / 03 清理链 / ZU_UI_ROOTS / 图标注册表）。
 * 纯渲染端，inject-main 零改动。 */

const PART = '05-task-background-running.js';
const SRC = readOverlayPart(PART);
const ATTR = 'data-zusage-bg-running';
const TRACK = 'data-task-title-marquee-track';
const GEN_ATTR = 'data-zusage-tbr-gen';
const SRC_DIR = path.join(__dirname, '..', 'src', 'overlay');

/* 极小 DOM 桩：只实现本分片用到的面。选择器支持 [attr] / [attr="v"] / [attr^="v"] / tag.cls。 */
class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.className = '';
    this.textContent = '';
  }
  get firstElementChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode; }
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
  get innerHTML() { return this._html || ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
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
  _matchSel(sel) {
    const am = sel.match(/^\[([A-Za-z-]+)(\^?=)?"([^"]*)"\]$/) || sel.match(/^\[([A-Za-z-]+)\]$/);
    if (am) {
      if (!Object.prototype.hasOwnProperty.call(this.attrs, am[1])) return false;
      if (am[2] === undefined) return true;
      const v = this.attrs[am[1]];
      return am[2] === '^=' ? v.indexOf(am[3]) === 0 : v === am[3];
    }
    const tm = sel.match(/^([a-z]+)\.([A-Za-z-]+)$/);
    if (tm) return this.tag === tm[1] && this.className.split(/\s+/).indexOf(tm[2]) >= 0;
    assert.ok(false, '不支持的选择器: ' + sel);
  }
  _queryAll(sel, includeSelf) {
    const out = [];
    if (includeSelf && this._matchSel(sel)) out.push(this);
    const walk = (n) => { for (const c of n.children) { if (c._matchSel(sel)) out.push(c); walk(c); } };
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
  return {
    documentElement: root, head, body,
    createElement: (t) => new FakeEl(t),
    querySelector: (sel) => root._queryAll(sel, true)[0] || null,
    querySelectorAll: (sel) => root._queryAll(sel, true),
  };
}

/* 给标题元素挂 fiber：头是离 DOM 最近的一层，沿 return 上行 depth 层后到带 task 的 props（真机 22 层）。
 * 键后缀每个标题不同——真机 React 的键是 `__reactFiber$` + 随机后缀，实现按前缀扫描，夹具不能写死一个后缀
 * 把「前缀匹配」偷偷放宽成「精确匹配」。opts.nullPropsAt=i 让自任务层数第 i 个空层的 props 为 null
 * （宿主有些 fiber 节点没有 props），实现应跳过它继续上溯。 */
let fiberSeq = 0;
function attachFiber(title, task, depth, opts) {
  let f = task !== undefined ? { memoizedProps: { task }, return: null } : null;
  for (let i = 1; i < (depth || 3); i++) {
    f = { memoizedProps: (opts && opts.nullPropsAt === i) ? null : { className: 'x' }, return: f };
  }
  if (f) title['__reactFiber$' + (++fiberSeq)] = f;
}
/* 标题元素：p > span[data-task-title-marquee-track] */
function makeTitle(task, depth, fiberOpts) {
  const title = new FakeEl('p');
  const track = new FakeEl('span');
  track.setAttribute(TRACK, 'true');
  title.appendChild(track);
  attachFiber(title, task, depth, fiberOpts);
  return title;
}
/* 宿主任务项（真机 4.0.0 DOM 形态，自内向外）：p 标题 → flex-wrap 容器 → 行。
 * 传入 wrap 时复用现成容器（同容器多标题的形态）。 */
function makeRow(doc, task, depth, wrap, fiberOpts) {
  const row = new FakeEl('li');
  const w = wrap || new FakeEl('div');
  const title = makeTitle(task, depth, fiberOpts);
  w.appendChild(title);
  if (!wrap) row.appendChild(w);
  if (!wrap && doc) doc.body.appendChild(row);
  return { row, wrap: w, title, task };
}
const act = (phase, bg) => ({ phase, lastActivityAt: 1, hasBackgroundWork: bg });
const TASK = (activity) => ({ taskId: 'session_a', title: 't', ...(activity === undefined ? {} : { __zcodeSessionActivity: activity }) });

function marksOf(doc) { return doc.querySelectorAll('[' + ATTR + ']'); }
function markBefore(title) {
  const m = title.previousElementSibling;
  return m && m.hasAttribute(ATTR) ? m : null;
}
/* 夹具侧的「应亮」判定（与规格同义，独立于被测实现；同样按前缀找 fiber） */
function fiberKeyOf(el) { return Object.keys(el).find((k) => k.indexOf('__reactFiber$') === 0); }
function wantOfTitle(title) {
  let f = title[fiberKeyOf(title)];
  for (let i = 0; f && i < 48; i++, f = f.return) {
    const t = f.memoizedProps && f.memoizedProps.task;
    if (!t || typeof t !== 'object' || typeof t.taskId !== 'string') continue;
    const a = t.__zcodeSessionActivity;
    return !!(a && a.hasBackgroundWork === true && a.phase !== 'running' && a.phase !== 'prewarming');
  }
  return false;
}
/* 不变量：每个在册标题「应亮 ⇔ 前一兄弟是标识」；标识总数等于应亮标题数（无孤儿、无重复）；每枚标识后面紧跟标题 */
function checkInvariants(doc, note) {
  const titles = doc.querySelectorAll('[' + TRACK + ']').map((tr) => tr.parentElement).filter((t) => t && t.parentNode);
  const marks = marksOf(doc);
  let wantN = 0;
  for (const title of titles) {
    const m = markBefore(title);
    if (wantOfTitle(title)) { wantN++; assert.ok(m, (note || '') + '应亮的标题前应有标识'); }
    else assert.equal(m, null, (note || '') + '不应亮的标题前不得有标识');
  }
  assert.equal(marks.length, wantN, (note || '') + '标识总数应等于应亮标题数');
  for (const m of marks) {
    assert.ok(m.parentNode, (note || '') + '标识应挂在容器里');
    const nx = m.nextElementSibling;
    assert.ok(nx && nx.querySelector('[' + TRACK + ']'), (note || '') + '标识后面应紧跟标题');
  }
}

/* 先摆好行再求值分片，然后模拟「首个实例创建」显式启动（12 分片 spawnInstance 末尾那条调用）。
 * opts.doc 复用现成文档（多代际场景）、opts.gen 指定代际号、opts.boot=false 只求值不启动。 */
function boot(rows, opts) {
  opts = opts || {};
  const doc = opts.doc || makeDoc();
  const built = (rows || []).map((r) => makeRow(doc, r.task, r.depth, r.wrap, r));
  const timeouts = [], cleared = [], vis = [];
  const sb = {
    document: doc, FATAL: {}, console, MY_GEN: opts.gen || 7, mobileMode: !!opts.mobileMode,
    stale() { return !!sb.__stale; },
    zuDocHidden() { return !!sb.__hidden; },
    setTimeout(fn, ms) { const t = { fn, ms, unrefed: false, unref() { this.unrefed = true; } }; timeouts.push(t); return t; },
    clearTimeout(t) { cleared.push(t); },
    L: (zh, en) => (opts.lang === 'en' ? en : zh),
    zuIcon: (name, size) => '<svg data-icon="' + name + '" data-size="' + size + '"></svg>',
    /* 与 00 分片契约一致：同一函数重复登记幂等 */
    onVisibilityResume(fn, ms) { if (!vis.some((v) => v.fn === fn)) vis.push({ fn, ms }); },
  };
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: PART });
  if (opts.boot !== false) sb.zuTbrBoot();
  return { sb, doc, timeouts, cleared, vis, rows: built };
}

test('顶层零副作用：只求值分片不排定时器、不注入样式与标识、不登记补拍（切片沙箱纪律）', () => {
  const { sb, doc, timeouts, vis } = boot([{ task: TASK(act('completedSuccess', true)) }], { boot: false });
  assert.equal(timeouts.length, 0);
  assert.equal(vis.length, 0);
  assert.equal(doc.querySelector('style.zu-tbr-style'), null);
  assert.equal(marksOf(doc).length, 0);
  assert.equal(sb.zuTbrTimer, 0);
  assert.equal(typeof sb.zuTbrBoot, 'function');
});

test('本体已停 + hasBackgroundWork=true：启动首拍后标题紧邻前一兄弟恰一枚标识', () => {
  const { doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', false)) }]);
  const m = markBefore(rows[0].title);
  assert.ok(m, '应出现标识');
  assert.equal(marksOf(doc).length, 1);
  assert.equal(m.nextElementSibling, rows[0].title, '标识是标题的紧邻前一兄弟');
  assert.equal(m.parentNode, rows[0].wrap, '标识挂在标题的父容器（不进 <p> 内部）');
  assert.equal(rows[0].title.children.length, 1, '标题内部结构不动');
  assert.equal(markBefore(rows[1].title), null, '无后台工作的行不显示');
  checkInvariants(doc);
});

test('本体运行中 / 预热中不叠加（宿主行首已有转圈），无论 hasBackgroundWork', () => {
  const { doc, rows } = boot([
    { task: TASK(act('running', true)) }, { task: TASK(act('running', false)) }, { task: TASK(act('prewarming', true)) },
  ]);
  assert.equal(marksOf(doc).length, 0);
  for (const r of rows) assert.equal(r.title.previousElementSibling, null);
});

test('fail-closed：非严格 true / 无活动字段 / 无 task props / task 无 taskId / 无 fiber 一律不显示', () => {
  const { doc, rows } = boot([
    { task: TASK({ phase: 'completedSuccess', hasBackgroundWork: 1 }) },        // 非布尔 true
    { task: TASK({ phase: 'completedSuccess', hasBackgroundWork: 'true' }) },
    { task: TASK(null) },                                                       // 活动字段为 null
    { task: TASK() },                                                           // 无活动字段
    { task: { title: 'no task id' } },                                          // task 无 taskId
    { task: undefined },                                                        // 标题没挂 fiber（上溯到底无 task）
    { task: { title: 'no task id', __zcodeSessionActivity: act('completedSuccess', true) } },   // 带「后台在跑」但不是任务对象：不认
  ]);
  assert.equal(marksOf(doc).length, 0, '全部 fail-closed');
  assert.equal(rows.length, 7);
});

test('状态翻转：真变假后一次对账摘除，假变真后一次对账补上', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  assert.equal(marksOf(doc).length, 1);
  const task = rows[0].task;
  task.__zcodeSessionActivity.hasBackgroundWork = false;
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 0, '后台工作结束后摘除');
  task.__zcodeSessionActivity.hasBackgroundWork = true;
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 1, '新后台工作开始后补上');
  assert.equal(markBefore(rows[0].title).hasAttribute('role'), true);
  checkInvariants(doc);
});

test('多行各自独立；一行变化不影响其它行', () => {
  const { sb, doc, rows } = boot([
    { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('idle', false)) },
  ]);
  assert.equal(marksOf(doc).length, 2);
  const keep = markBefore(rows[0].title);
  rows[1].task.__zcodeSessionActivity.hasBackgroundWork = false;
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 1);
  assert.equal(markBefore(rows[0].title), keep, '未变化的行保留同一枚（不重建）');
  assert.equal(markBefore(rows[1].title), null, '变化的行摘除');
});

test('React 挤位：宿主在标识与标题之间插入节点后，对账把标识挪回紧贴标题', () => {
  const { sb, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const { wrap, title } = rows[0];
  const mark = markBefore(title);
  const intruder = new FakeEl('span');
  wrap.insertBefore(intruder, title);   // 宿主 insertBefore(newNode, 标题)：落在标识与标题之间
  assert.equal(mark.nextElementSibling, intruder, '前置：标识已被挤开');
  sb.zuTbrSync();
  assert.equal(marksOf(sb.document).length, 1, '不重复插入');
  assert.equal(markBefore(title), mark, '挪回的是同一枚（不重建）');
  assert.equal(mark.nextElementSibling, title, '挪回后紧贴标题');
  assert.equal(wrap.children.length, 3, '宿主节点保留在容器里');
  assert.equal(intruder.parentNode, wrap);
  assert.equal(wrap.children.indexOf(intruder), 0, '宿主节点留在标识之前');
  checkInvariants(sb.document, '挤位后');
});

test('孤儿：宿主重挂载标题（旧容器里已无标题）→ 旧标识摘除，新标题前重建恰一枚', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const { wrap, title } = rows[0];
  const oldMark = markBefore(title);
  assert.ok(oldMark);
  /* 宿主重挂载：整块容器被换成新节点，旧容器连同旧标题留在别处后与新行脱离 */
  const fresh = makeRow(doc, TASK(act('completedSuccess', true)));
  wrap.removeChild(title);          // 旧容器里标题消失
  doc.body.appendChild(wrap);       // 旧容器（只剩标识）仍在文档里
  sb.zuTbrSync();
  assert.equal(oldMark.parentNode, null, '孤儿标识被摘除');
  assert.equal(marksOf(doc).length, 1);
  assert.equal(markBefore(fresh.title).hasAttribute(ATTR), true, '新标题前重建');
  checkInvariants(doc, '重挂载后');
});

test('同容器两个标题：各自一枚、互不干扰，反复对账不累积（按容器猜归属会每拍多插一枚）', () => {
  const wrap = new FakeEl('div');
  const row = new FakeEl('li');
  row.appendChild(wrap);
  const { sb, doc } = boot([{ task: TASK(act('completedSuccess', true)), wrap }, { task: TASK(act('completedSuccess', true)), wrap }]);
  doc.body.appendChild(row);
  const [t1, t2] = wrap.children.filter((c) => c.tag === 'p');
  sb.zuTbrSync();
  const m1 = markBefore(t1), m2 = markBefore(t2);
  assert.ok(m1 && m2, '两个标题各一枚');
  assert.notEqual(m1, m2);
  /* 挤位第二个：宿主在 m2 与 t2 之间插节点 */
  const intruder = new FakeEl('span');
  wrap.insertBefore(intruder, t2);
  for (let i = 0; i < 6; i++) sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 2, '反复对账不累积');
  assert.equal(markBefore(t1), m1, '第一个标题的标识不动');
  assert.equal(markBefore(t2), m2, '第二个标题的标识挪回自己的标题前');
  assert.equal(wrap.children.length, 5, '容器里：标识、标题、标识、宿主节点、标题 → 挪回后 宿主节点在 m2 前');
  checkInvariants(doc, '双标题');
});

test('标识被宿主挪到别的容器：原标题前重建一枚，被挪走的按孤儿摘除', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', false)) }]);
  const moved = markBefore(rows[0].title);
  rows[1].wrap.appendChild(moved);   // 宿主把标识挪到了另一行
  sb.zuTbrSync();
  assert.equal(moved.parentNode, null, '被挪走的旧标识摘除');
  assert.ok(markBefore(rows[0].title) && markBefore(rows[0].title) !== moved, '原标题前重建');
  assert.equal(markBefore(rows[1].title), null, '不应亮的行不会被塞进标识');
  checkInvariants(doc, '挪走后');
});

test('嵌套容器：标识挂在标题自己的父节点，不依赖外层容器结构', () => {
  const outer = new FakeEl('div');
  const inner = new FakeEl('div');
  outer.appendChild(inner);
  const row = new FakeEl('li');
  row.appendChild(outer);
  const { sb, doc } = boot([{ task: TASK(act('completedSuccess', true)), wrap: inner }]);
  doc.body.appendChild(row);
  sb.zuTbrSync();
  const m = markBefore(inner.children.filter((c) => c.tag === 'p')[0]);
  assert.ok(m);
  assert.equal(m.parentNode, inner, '挂在标题的直接父节点');
  assert.equal(outer.children.length, 1, '外层容器不被塞入');
  checkInvariants(doc, '嵌套');
});

test('快照里的标题已脱离文档：跳过，不抛错、不计错', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const { wrap, title } = rows[0];
  const snapshot = Array.from(doc.querySelectorAll('[' + TRACK + ']'));   // 先取快照
  wrap.removeChild(title);                                                 // 随后标题脱离
  const real = doc.querySelectorAll;
  let first = true;
  doc.querySelectorAll = (sel) => { if (first && sel === '[' + TRACK + ']') { first = false; return snapshot; } return real(sel); };
  sb.zuTbrSync();
  doc.querySelectorAll = real;
  assert.equal(sb.FATAL.tbrErr, undefined, '不抛错');
  assert.equal(marksOf(doc).length, 0, '脱离的标题不留标识');
});

test('幂等：重复对账不重复插入、不重建节点；对账不抛错时 tbrErr 不计', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) }]);
  const before = rows.map((r) => markBefore(r.title));
  for (let i = 0; i < 5; i++) sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 2);
  assert.deepEqual(rows.map((r) => markBefore(r.title)), before, '节点不被重建');
  assert.equal(sb.FATAL.tbrErr, undefined);
});

test('重复启动（每个实例创建都调一次 zuTbrBoot）：定时器与补拍登记不叠加，标识不重复', () => {
  const { sb, doc, timeouts, vis } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  for (let i = 0; i < 3; i++) sb.zuTbrBoot();
  assert.equal(timeouts.length, 1, '自续约链只有一条');
  assert.equal(vis.length, 0, '不占补拍登记表');
  assert.equal(doc.querySelectorAll('style.zu-tbr-style').length, 1);
  assert.equal(marksOf(doc).length, 1);
});

test('标识节点：类名、标记属性、代际标记、role/aria-label 双语、图标工厂 loaderCircle 14', () => {
  const zh = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const m = markBefore(zh.rows[0].title);
  assert.equal(m.tag, 'span');
  assert.equal(m.className, 'zu-tbr');
  assert.equal(m.getAttribute(ATTR), '1');
  assert.equal(m.getAttribute(GEN_ATTR), '7');
  assert.equal(m.getAttribute('role'), 'img');
  assert.equal(m.getAttribute('aria-label'), '后台任务运行中');
  assert.equal(m.innerHTML, '<svg data-icon="loaderCircle" data-size="14"></svg>');
  const en = boot([{ task: TASK(act('completedSuccess', true)) }], { lang: 'en' });
  assert.equal(markBefore(en.rows[0].title).getAttribute('aria-label'), 'Background tasks running');
});

test('自续约对账拍：1200ms + unref；tick 对账后续约；隐藏时只续约不干活；切回可见后的下一拍对齐；stale 后链自行终止', () => {
  const { sb, doc, rows, timeouts } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 1200, '不与心跳慢档的 1000ms 同值（心跳用例按毫秒值认领定时器）');
  assert.equal(timeouts[0].unrefed, true, '定时器句柄已 unref');
  const task = rows[0].task;
  /* tick：状态已变 → 摘除，并续约下一拍 */
  task.__zcodeSessionActivity.hasBackgroundWork = false;
  timeouts[0].fn();
  assert.equal(marksOf(doc).length, 0, 'tick 对账后摘除');
  assert.equal(timeouts.length, 2, '续约下一拍');
  assert.equal(timeouts[1].ms, 1200);
  /* 隐藏窗口：状态变了也不对账（只续约） */
  task.__zcodeSessionActivity.hasBackgroundWork = true;
  sb.__hidden = true;
  timeouts[1].fn();
  assert.equal(marksOf(doc).length, 0, '隐藏时不对账');
  assert.equal(timeouts.length, 3, '隐藏时仍续约');
  /* 切回可见：在途的下一拍到点即对账（不靠补拍登记） */
  sb.__hidden = false;
  timeouts[2].fn();
  assert.equal(marksOf(doc).length, 1, '切回可见后的下一拍补上');
  assert.equal(timeouts.length, 4);
  /* 换代：旧链的下一个 tick 自行终止；换代后直接调对账也不动 DOM */
  sb.__stale = true;
  task.__zcodeSessionActivity.hasBackgroundWork = false;   // 对账若仍生效会把标识摘掉
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 1, 'stale 后对账不动 DOM（新代负责）');
  timeouts[3].fn();
  assert.equal(timeouts.length, 4, 'stale 后不再续约');
  assert.equal(sb.zuTbrTimer, 0, '句柄已清');
});

test('不占补拍登记表：启动、销毁后重启都不向 onVisibilityResume 登记（F-01 四个模块级单槽的防惊群预算）', () => {
  const { sb, vis } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  sb.zuTbrBoot();
  sb.zuTbrDispose();
  sb.zuTbrBoot();
  assert.equal(vis.length, 0);
  assert.ok(!/onVisibilityResume\(/.test(SRC), '分片不得登记补拍');
});

test('dispose：停链、摘除本代标识、摘除本代样式表；之后再启动可完整重建', () => {
  const { sb, doc, timeouts, cleared } = boot([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) }]);
  assert.ok(doc.querySelector('style.zu-tbr-style'), '样式表已注入');
  assert.equal(marksOf(doc).length, 2);
  sb.zuTbrDispose();
  assert.deepEqual(cleared, [timeouts[0]], '在途定时器被清');
  assert.equal(sb.zuTbrTimer, 0);
  assert.equal(marksOf(doc).length, 0);
  assert.equal(doc.querySelector('style.zu-tbr-style'), null, '样式表摘除');
  sb.zuTbrBoot();   // 热重载重注入走同一条启动路径
  assert.equal(marksOf(doc).length, 2);
  assert.equal(timeouts.length, 2, '重启后恰一条新链');
  assert.ok(doc.querySelector('style.zu-tbr-style'), '样式表重建');
  checkInvariants(doc, '重启后');
});

test('代际归属：新代启动遇到上一代残留的标识与样式表一律换出自己的；晚到的旧代 dispose 不动新代的', () => {
  const doc = makeDoc();
  const old = boot([{ task: TASK(act('completedSuccess', true)) }], { doc, gen: 6 });
  const oldSheet = doc.querySelector('style.zu-tbr-style');
  const oldMark = markBefore(old.rows[0].title);
  assert.equal(oldSheet.getAttribute(GEN_ATTR), '6');
  assert.equal(oldMark.getAttribute(GEN_ATTR), '6');
  /* 新代先启动（上一代的 dispose 尚未执行）：残留全部被换掉 */
  const cur = boot([], { doc, gen: 7 });
  const newSheet = doc.querySelector('style.zu-tbr-style');
  const newMark = markBefore(old.rows[0].title);
  assert.notEqual(newSheet, oldSheet, '上一代残留的样式表被换掉');
  assert.equal(newSheet.getAttribute(GEN_ATTR), '7');
  assert.equal(doc.querySelectorAll('style.zu-tbr-style').length, 1, '每文档恰一份');
  assert.ok(newMark && newMark !== oldMark, '上一代残留的标识被换掉');
  assert.equal(oldMark.parentNode, null);
  assert.equal(newMark.getAttribute(GEN_ATTR), '7');
  /* 旧代清理晚到：本代的标识与样式表原样保留 */
  old.sb.zuTbrDispose();
  assert.equal(doc.querySelector('style.zu-tbr-style'), newSheet, '新代的样式表不被旧代摘除');
  assert.equal(markBefore(old.rows[0].title), newMark, '新代的标识不被旧代摘除');
  checkInvariants(doc, '晚到清理后');
});

test('样式表：挂在 head、内容是样式常量；同代重复 ensure 不叠加', () => {
  const { sb, doc } = boot([]);
  const first = doc.querySelector('style.zu-tbr-style');
  assert.ok(first);
  assert.equal(first.parentNode, doc.head, '样式表挂在 head');
  assert.equal(first.textContent, sb.ZU_TBR_STYLE, '样式表内容就是样式常量');
  sb.zuTbrEnsureStyle();
  assert.equal(doc.querySelectorAll('style.zu-tbr-style').length, 1);
  assert.equal(doc.querySelector('style.zu-tbr-style'), first);
});

test('移动远控模式：不启动对账拍、不登记补拍、不注入样式与标识', () => {
  const { sb, doc, timeouts, vis } = boot([{ task: TASK(act('completedSuccess', true)) }], { mobileMode: true });
  assert.equal(timeouts.length, 0);
  assert.equal(vis.length, 0);
  assert.equal(doc.querySelector('style.zu-tbr-style'), null);
  assert.equal(marksOf(doc).length, 0);
  assert.equal(sb.zuTbrTimer, 0);
});

test('上溯上限 48：任务对象在第 48 层可达，第 49 层 fail-closed', () => {
  const { rows } = boot([{ task: TASK(act('completedSuccess', true)), depth: 48 }, { task: TASK(act('completedSuccess', true)), depth: 49 }]);
  assert.ok(markBefore(rows[0].title), '第 48 层可达');
  assert.equal(markBefore(rows[1].title), null, '超过上限不猜');
});

test('上溯路径上有一层 fiber 没有 props（memoizedProps 为 null）：跳过它继续上溯，照常点亮', () => {
  const { doc, rows } = boot([
    { task: TASK(act('completedSuccess', true)), nullPropsAt: 1 },   // 紧挨任务层的那一层没有 props
    { task: TASK(act('completedSuccess', true)), nullPropsAt: 2 },   // 再往上一层没有 props
    { task: TASK(act('completedSuccess', false)), nullPropsAt: 1 },  // 不该亮的照样不亮
  ]);
  assert.ok(markBefore(rows[0].title), '第 1 层无 props 仍点亮');
  assert.ok(markBefore(rows[1].title), '第 2 层无 props 仍点亮');
  assert.equal(markBefore(rows[2].title), null);
  checkInvariants(doc);
});

test('对账抛错不外抛：每次计一次 FATAL.tbrErr；不抛错时不计', () => {
  const { sb, doc } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  assert.equal(sb.FATAL.tbrErr, undefined);
  const real = doc.querySelectorAll;
  doc.querySelectorAll = () => { throw new Error('boom'); };
  assert.doesNotThrow(() => sb.zuTbrSync());
  assert.doesNotThrow(() => sb.zuTbrSync());
  assert.equal(sb.FATAL.tbrErr, 2, '两次抛错计 2（不是恒为 1）');
  doc.querySelectorAll = real;
  sb.zuTbrSync();
  assert.equal(sb.FATAL.tbrErr, 2, '不抛错时不计');
});

test('属性测试：随机扰动（挤位 / 重挂载 / 挪走 / 翻转 / 增删行）下不变量恒成立', () => {
  const { sb, doc } = boot([]);
  let seed = 20261130;   // 固定种子的线性同余（int32 乘法，精确可复现）
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  let rows = [];
  const newTask = () => TASK(act(rnd() < 0.6 ? 'completedSuccess' : 'running', rnd() < 0.6));
  const addRow = () => { const r = makeRow(doc, newTask(), 3); rows.push(r); return r; };
  const liveMarks = () => marksOf(doc);
  for (let step = 0; step < 300; step++) {
    const note = '第 ' + step + ' 步后：';
    const before = liveMarks().slice();
    const op = Math.floor(rnd() * 7);
    if (op === 0 && liveMarks().length) {                 // 挤位：宿主在标识与其标题之间插节点
      const m = pick(liveMarks());
      m.parentNode.insertBefore(new FakeEl('span'), m.nextElementSibling);
    } else if (op === 1 && rows.length) {                 // 重挂载标题：旧标题换成新节点
      const r = pick(rows);
      r.wrap.removeChild(r.title);
      r.title = makeTitle(r.task, 3);
      r.wrap.appendChild(r.title);
    } else if (op === 2 && liveMarks().length && rows.length) {   // 标识被挪到别的行
      pick(rows).wrap.appendChild(pick(liveMarks()));
    } else if (op === 3 && rows.length) {                 // 翻转任务状态
      const r = pick(rows);
      if (r.task.__zcodeSessionActivity) r.task.__zcodeSessionActivity.hasBackgroundWork = rnd() < 0.5;
      else r.task.__zcodeSessionActivity = act('completedSuccess', rnd() < 0.5);
    } else if (op === 4 && rows.length > 1) {             // 宿主删行
      const r = pick(rows);
      r.row.remove();
      rows = rows.filter((x) => x !== r);
    } else if (op === 5 && rows.length < 8) {             // 宿主加行
      addRow();
    }
    sb.zuTbrSync();
    checkInvariants(doc, note);
    if (op === 6) {   // op 6 不做任何扰动：这一拍不得重建节点（归属记录应被复用，不是摘了重插一枚内容相同的）
      const after = liveMarks();
      assert.equal(after.length, before.length, note + '无扰动的一拍标识数不变');
      for (let i = 0; i < after.length; i++) assert.equal(after[i], before[i], note + '无扰动的一拍不得重建标识（须是同一节点）');
    }
  }
  assert.equal(sb.FATAL.tbrErr, undefined, '全程无对账异常');
  assert.ok(rows.length >= 1, '扰动序列保留了行');
});

test('样式串：绿色 success Token → 宿主变量 → 继承的回退链、reduced-motion 静止、指针穿透；无内嵌 svg 与裸颜色', () => {
  const css = SRC.match(/var ZU_TBR_STYLE =\s*([\s\S]*?);\n  var zuTbrTimer/);
  assert.ok(css, '样式常量存在');
  const style = css[1];
  assert.match(style, /color:var\(--zu-ui-c-success,var\(--color-success,inherit\)\)/, '标识取成功色（用户指定绿色）');
  assert.match(style, /animation:zuTbrSpin 1s linear infinite/);
  assert.match(style, /prefers-reduced-motion:reduce\)\{\.zu-tbr \.zu-ico\{animation:none\}\}/);
  assert.match(style, /pointer-events:none/);
  assert.ok(!/<svg/.test(SRC), '分片不得内嵌 svg（设计系统棘轮 inline-svg）');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(style) && !/rgba?\(/.test(style) && !/hsla?\(/.test(style), '样式不得有裸颜色');
  assert.ok(!/z-index/.test(style), '标识不涉及层级');
  assert.ok(!/setInterval\(/.test(SRC), '周期工作走 setTimeout 自续约');
});

test('接线：12 启动调用 / 03 清理链 / .zu-tbr 在 ZU_UI_ROOTS / loaderCircle 是宿主同款 loader-circle', () => {
  const mount = readOverlayPart('12-instance-mount-and-boot.js');
  const bootLine = 'if (typeof zuTbrBoot === "function") zuTbrBoot();';
  assert.equal(mount.split('\n').filter((l) => l.trim().indexOf(bootLine) > 0).length, 1, 'spawnInstance 末尾恰一处启动调用');
  assert.ok(mount.indexOf(bootLine) > mount.indexOf('zuUiEnsureStyle(document)'), '启动调用在 Token 样式表注入之后（标识可读到 Token）');
  const cleanup = readOverlayPart('03-deterministic-turns-and-verbs.js');
  assert.ok(cleanup.includes('if (typeof zuTbrDispose === "function") zuTbrDispose();'), 'disposeOverlay 清理链缺少 zuTbrDispose');
  const ui = readOverlayPart('00-ui-a-tokens-and-icons.js');
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(ui, sb, { filename: '00-ui-a-tokens-and-icons.js' });
  assert.ok(Array.from(sb.ZU_UI_ROOTS).indexOf('.zu-tbr') >= 0, '.zu-tbr 未登记进 Token 根清单');
  /* 宿主 loader-circle 的 path（ZCode 4.0.0 归档源码实证，行首运行中转圈同款） */
  assert.equal(sb.ZU_ICONS.loaderCircle, '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>');
  const svg = sb.zuIcon('loaderCircle', 14);
  assert.ok(svg.indexOf('M21 12a9 9 0 1 1-6.219-8.56') > 0 && svg.indexOf('width="14"') > 0, svg);
});

test('加载序：本分片排在 00（L / FATAL / mobileMode / 可见性工具）之后、06 实例闭包之前', () => {
  const names = fs.readdirSync(SRC_DIR).filter((n) => /^\d\d-.*\.js$/.test(n)).sort();
  const at = names.indexOf(PART);
  assert.ok(at > names.indexOf('00-boot-state-i18n.js'), '须在 00 启动分片之后');
  assert.ok(at < names.indexOf('06-instance-dom-and-styles.js'), '须在实例闭包之前（进程级分片）');
});
