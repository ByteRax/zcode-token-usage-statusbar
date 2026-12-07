'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 任务侧栏「后台运行中」动态标识（task-background-running-badge.md（git 历史）；v512 首版、v515 位置调整）：
 * 05 分片的点亮判定（fiber 上溯取任务对象、hasBackgroundWork 严格 true、本体运行中 / 行首已有宿主指示时
 * 不叠加、fail-closed）、挂进行首状态槽（与宿主默认 loading 同位置同尺寸）、按标题归属记录复用、
 * 孤儿摘除、幂等、自续约对账拍（不占补拍登记表）、代际归属、dispose、顶层零副作用、移动远控模式不启动，
 * 以及四处接线（12 启动 / 03 清理链 / ZU_UI_ROOTS / 图标注册表）。纯渲染端，inject-main 零改动。 */

const PART = '05-task-background-running.js';
const SRC = readOverlayPart(PART);
const ATTR = 'data-zusage-bg-running';
const TRACK = 'data-task-title-marquee-track';
const ROW = 'data-task-item-key';
const GEN_ATTR = 'data-zusage-tbr-gen';
const SRC_DIR = path.join(__dirname, '..', 'src', 'overlay');

/* 极小 DOM 桩：只实现本分片用到的面。选择器支持 [attr] / [attr="v"] / [attr^="v"] / tag.cls。 */
class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    /* 回链字段设为不可枚举，避免断言失败时 Node util.inspect 沿整棵 1000 行树展开引发差分膨胀 */
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentNode', { value: null, writable: true, configurable: true });
    this.className = '';
    this.textContent = '';
  }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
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
  removeAttribute(k) { delete this.attrs[k]; }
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
  closest(sel) {
    let p = this;   // 与真实 closest 一致：先看自己
    while (p) { if (p._matchSel(sel)) return p; p = p.parentNode; }
    return null;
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

let rowSeq = 0;
/* 宿主任务项（真机 4.0.0 DOM 形态）：
 *   li[data-task-item-key]
 *     ├ div（图标位容器，宿主给 relative size-4）
 *     │   ├ span[aria-hidden="true"]   ← 状态槽：宿主的 React 条件单子元素（转圈 svg / 状态点 / 无）
 *     │   └ button                      ← 置顶按钮（占位兄弟，真实宿主里在槽之后）
 *     └ div > div > [div > p 标题, span 元数据]
 * 返回值带 task 引用，供用例原地改活动状态。 */
function makeRow(doc, task, depth, fiberOpts) {
  const row = new FakeEl('li');
  row.setAttribute(ROW, 'task-item-' + (++rowSeq));
  const box = new FakeEl('div');
  const slot = new FakeEl('span');
  slot.setAttribute('aria-hidden', 'true');
  box.appendChild(slot);
  box.appendChild(new FakeEl('button'));   // 置顶按钮：槽的后兄弟（「槽 = 容器首子元素」须被锁住）
  const col = new FakeEl('div'), gap = new FakeEl('div'), wrap = new FakeEl('div');
  const title = makeTitle(task, depth, fiberOpts);
  wrap.appendChild(title);
  gap.appendChild(wrap);
  gap.appendChild(new FakeEl('span'));   // 右侧元数据（时长等）
  col.appendChild(gap);
  row.appendChild(box);
  row.appendChild(col);
  if (doc) doc.body.appendChild(row);
  return { row, box, slot, wrap, title, task };
}
const act = (phase, bg) => ({ phase, lastActivityAt: 1, hasBackgroundWork: bg });
const TASK = (activity, extra) => Object.assign({ taskId: 'session_a', title: 't' }, activity === undefined ? {} : { __zcodeSessionActivity: activity }, extra || {});

function marksOf(doc) { return doc.querySelectorAll('[' + ATTR + ']'); }
function markInSlot(r) { return r.slot.querySelector('[' + ATTR + ']'); }
function slotOfTitle(title) {
  const row = title.closest('[' + ROW + ']');
  const box = row ? row.firstElementChild : null;
  return box ? box.firstElementChild : null;
}
/* 夹具侧的「应亮」判定（与规格同义，独立于被测实现；同样按前缀找 fiber） */
function fiberKeyOf(el) { return Object.keys(el).find((k) => k.indexOf('__reactFiber$') === 0); }
function wantOfTitle(title) {
  let f = title[fiberKeyOf(title)];
  for (let i = 0; f && i < 48; i++, f = f.return) {
    const t = f.memoizedProps && f.memoizedProps.task;
    if (!t || typeof t !== 'object' || typeof t.taskId !== 'string') continue;
    const a = t.__zcodeSessionActivity;
    return !!(a && a.hasBackgroundWork === true && a.phase !== 'running' && a.phase !== 'prewarming' &&
      a.phase !== 'error' && typeof t.unreadAt !== 'number');
  }
  return false;
}
/* 不变量：每个在册标题「应亮 ⇔ 它的槽里恰有一枚标识」（取不到槽的标题不显示）；标题前面不插任何节点；
 * 标识总数等于应亮且可显示的标题数（无孤儿、无重复）；每枚标识都挂在某个在册行的状态槽里。 */
function checkInvariants(doc, note) {
  const titles = doc.querySelectorAll('[' + TRACK + ']').map((tr) => tr.parentElement).filter((t) => t && t.parentNode);
  const marks = marksOf(doc);
  let wantN = 0;
  for (const title of titles) {
    const slot = slotOfTitle(title);
    const shown = !!(slot && wantOfTitle(title));
    const n = slot ? slot.querySelectorAll('[' + ATTR + ']').length : 0;
    if (shown) { wantN++; assert.equal(n, 1, (note || '') + '应亮的标题，其槽里应恰有一枚标识'); }
    else assert.equal(n, 0, (note || '') + '不应亮的标题，其槽里不得有标识');
    assert.ok(!title.previousElementSibling, (note || '') + '标题前面不得插入任何节点');
  }
  assert.equal(marks.length, wantN, (note || '') + '标识总数应等于应亮标题数');
  for (const m of marks) {
    const p = m.parentNode;
    assert.ok(p && p.getAttribute('aria-hidden') === 'true' && p.closest('[' + ROW + ']'), (note || '') + '标识应挂在某行的状态槽里');
  }
}

/* 先摆好行再求值分片，然后模拟「首个实例创建」显式启动（12 分片 spawnInstance 末尾那条调用）。
 * opts.doc 复用现成文档（多代际场景）、opts.gen 指定代际号、opts.boot=false 只求值不启动。 */
function boot(rows, opts) {
  opts = opts || {};
  const doc = opts.doc || makeDoc();
  const built = (rows || []).map((r) => makeRow(doc, r.task, r.depth, r));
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
  if (opts.membershipCounters) {
    vm.runInContext(`
      globalThis.__zuTbrMembershipCounters = { arrayComparisons: 0, setLookups: 0, setConstructs: 0 };
      const oldIndexOf = Array.prototype.indexOf;
      Array.prototype.indexOf = function (needle, from) {
        if (this.length && this[0] && this[0].className === "zu-tbr") {
          let i = from == null ? 0 : Math.max(0, from);
          for (; i < this.length; i++) {
            globalThis.__zuTbrMembershipCounters.arrayComparisons++;
            if (this[i] === needle) return i;
          }
          return -1;
        }
        return oldIndexOf.call(this, needle, from);
      };
      const OrigSet = globalThis.Set;
      const oldSetHas = OrigSet.prototype.has;
      OrigSet.prototype.has = function (needle) {
        if (needle && needle.className === "zu-tbr") globalThis.__zuTbrMembershipCounters.setLookups++;
        return oldSetHas.call(this, needle);
      };
      globalThis.Set = class TrackedSet extends OrigSet {
        constructor(...args) {
          super(...args);
          globalThis.__zuTbrMembershipCounters.setConstructs++;
        }
      };
    `, sb);
  }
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

test('批量对账：1、100 与 1000 行的标识归属检查按引用集合线性执行，移位标识仍可修复', () => {
  for (const count of [1, 100, 1000]) {
    const b = boot(Array.from({ length: count }, (_, i) => ({
      task: TASK(act('completedSuccess', true), { taskId: 'session_' + i }),
    })), { membershipCounters: true });
    const counters = b.sb.__zuTbrMembershipCounters;
    assert.equal(marksOf(b.doc).length, count, `${count} 行启动后各有一个标识`);

    counters.arrayComparisons = 0;
    counters.setLookups = 0;
    counters.setConstructs = 0;
    b.sb.zuTbrSync();
    assert.equal(counters.arrayComparisons, 0, '稳定对账不线性扫描已存活标识数组');
    assert.equal(counters.setLookups, count, '每枚现有标识只做一次身份集合查询');
    assert.equal(counters.setConstructs, 1, '稳定对账只在单拍内新建局部 Set，不跨拍持有');
    checkInvariants(b.doc, `${count} 行稳定对账后：`);

    const moved = [];
    for (let i = 0; i < count; i += 10) {
      const mark = markInSlot(b.rows[i]);
      assert.ok(mark, `第 ${i} 行初始标识存在`);
      b.doc.body.appendChild(mark);
      moved.push(mark);
    }
    counters.arrayComparisons = 0;
    counters.setLookups = 0;
    counters.setConstructs = 0;
    b.sb.zuTbrSync();
    assert.equal(counters.arrayComparisons, 0, '修复被移位标识也不扫描存活数组');
    assert.equal(counters.setLookups, count + moved.length,
      '每个现存及新建标识均只检查一次归属');
    assert.equal(counters.setConstructs, 1, '修复移位标识同样只在单拍内新建局部 Set');
    checkInvariants(b.doc, `${count} 行修复后：`);
  }
});

test('本体已停 + hasBackgroundWork=true：标识落在行首状态槽里（与默认 loading 同槽），标题前面不插任何节点', () => {
  const { doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', false)) }]);
  const r = rows[0];
  const m = markInSlot(r);
  assert.ok(m, '应亮行的槽里应有标识');
  assert.equal(marksOf(doc).length, 1);
  assert.equal(m.parentNode, r.slot, '标识是行首状态槽的子节点（与宿主运行中转圈同一个槽）');
  assert.equal(r.slot.lastElementChild, m, '挂在槽内末尾');
  assert.equal(r.row.firstElementChild, r.box, '行首结构不动');
  assert.equal(r.title.previousElementSibling, null, '标题前面不插节点');
  assert.equal(r.wrap.children.length, 1, '标题容器结构不动');
  assert.equal(markInSlot(rows[1]), null, '无后台工作的行不显示');
  checkInvariants(doc);
});

test('本体运行中 / 预热中、行首显示错误点或未读点时不叠加，无论 hasBackgroundWork', () => {
  const { doc, rows } = boot([
    { task: TASK(act('running', true)) }, { task: TASK(act('running', false)) }, { task: TASK(act('prewarming', true)) },
    { task: TASK(act('error', true)) },                       // 行首是宿主的错误点
    { task: TASK(act('completedSuccess', true), { unreadAt: 5 }) },   // 行首是宿主的未读点
    { task: TASK(act('completedSuccess', false), { unreadAt: 5 }) },
    { task: TASK(act('completedSuccess', true), { unreadAt: 0 }) },   // 0 也是数字：行首是未读点，不叠加
  ]);
  assert.equal(marksOf(doc).length, 0);
  for (const r of rows) assert.equal(markInSlot(r), null);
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

test('只认离 DOM 最近的那个任务对象：近层没有活动字段时不继续上溯借远层的（规格已知边界，防回退）', () => {
  const { sb, doc, rows } = boot([{ task: undefined }], { boot: false });
  const title = rows[0].title;
  delete title[fiberKeyOf(title)];   // 换成下面这条带两层任务对象的链（实现取第一个 __reactFiber$ 键，不能留两个）
  title['__reactFiber$' + (++fiberSeq)] = {   // 近层：裁剪过的任务对象（无活动字段）；远层：完整任务对象且后台在跑
    memoizedProps: { task: TASK() },
    return: { memoizedProps: {}, return: { memoizedProps: { task: TASK(act('completedSuccess', true)) }, return: null } },
  };
  sb.zuTbrBoot();
  assert.equal(markInSlot(rows[0]), null, '近层任务对象说了算：没有活动字段就不亮，不去借远层的');
  assert.equal(marksOf(doc).length, 0);
});

test('槽里已有宿主自己的节点、随后本功能判亮（宿主尚未摘掉它的节点）：标识挂在槽内末尾', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('running', true)) }]);
  const r = rows[0];
  const hostSvg = new FakeEl('svg');
  r.slot.appendChild(hostSvg);                          // 宿主的转圈（React 节点）先在
  r.task.__zcodeSessionActivity.phase = 'completedSuccess';   // 本体已停、后台仍在跑
  sb.zuTbrSync();
  const m = markInSlot(r);
  assert.ok(m, '应亮');
  assert.equal(r.slot.firstElementChild, hostSvg, '宿主节点留在首位');
  assert.equal(r.slot.lastElementChild, m, '标识挂在槽内末尾（宿主节点之后）');
  assert.deepEqual(r.box.children.map((c) => c.tag), ['span', 'button'], '容器结构不变：槽在首位、置顶按钮在后（标识挂在槽里，不是容器的直接子节点）');
  checkInvariants(doc);
});

test('取不到行首状态槽（宿主改版）一律不显示：行根无 data-task-item-key / 首子元素没有子元素 / 槽不带 aria-hidden', () => {
  const { sb, doc, rows } = boot([
    { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) },
  ]);
  rows[0].row.removeAttribute(ROW);
  rows[1].box.removeChild(rows[1].slot);
  rows[2].slot.removeAttribute('aria-hidden');
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 0);
  assert.equal(sb.FATAL.tbrErr, undefined, '结构对不上不算异常');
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
  assert.equal(markInSlot(rows[0]).hasAttribute('role'), true);
  checkInvariants(doc);
});

test('多行各自独立；一行变化不影响其它行，未变化的行不重建节点', () => {
  const { sb, doc, rows } = boot([
    { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('idle', false)) },
  ]);
  assert.equal(marksOf(doc).length, 2);
  const keep = markInSlot(rows[0]);
  rows[1].task.__zcodeSessionActivity.hasBackgroundWork = false;
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 1);
  assert.equal(markInSlot(rows[0]), keep, '未变化的行保留同一枚（不重建）');
  assert.equal(markInSlot(rows[1]), null, '变化的行摘除');
});

test('宿主开始往槽里渲染自己的转圈（本体开始运行）而本功能尚未对账：标识仍在槽内、不被挤走；下一次对账摘除', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const r = rows[0];
  const mark = markInSlot(r);
  assert.ok(mark);
  const hostSvg = new FakeEl('svg');   // React 把自己的转圈 append 到槽里
  r.slot.appendChild(hostSvg);
  r.task.__zcodeSessionActivity.phase = 'running';
  assert.equal(mark.parentNode, r.slot, '未对账前标识仍在槽内');
  assert.equal(r.slot.children.length, 2);
  sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 0, '本体在跑：宿主的转圈已占用槽位，标识摘除');
  assert.equal(r.slot.children.length, 1);
  assert.equal(r.slot.firstElementChild, hostSvg, '宿主自己的节点原样保留');
});

test('标识被宿主挪到别处：原槽里重建一枚，被挪走的按孤儿摘除', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', false)) }]);
  const moved = markInSlot(rows[0]);
  rows[1].wrap.appendChild(moved);   // 宿主把标识挪到了另一行的标题容器
  sb.zuTbrSync();
  assert.equal(moved.parentNode, null, '被挪走的旧标识摘除');
  assert.ok(markInSlot(rows[0]) && markInSlot(rows[0]) !== moved, '原槽里重建');
  assert.equal(rows[1].wrap.children.length, 1, '不应亮的行不被塞进标识');
  checkInvariants(doc, '挪走后');
});

test('宿主重挂载状态槽（旧槽连同里面的标识被挪走、换成新槽）→ 旧标识按孤儿摘除，新槽里恰一枚', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const r = rows[0];
  const oldSlot = r.slot, oldMark = markInSlot(r);
  assert.ok(oldMark);
  r.box.removeChild(oldSlot);
  r.row.appendChild(oldSlot);                // 旧槽被宿主挪到别处、仍在文档里
  r.slot = new FakeEl('span');
  r.slot.setAttribute('aria-hidden', 'true');
  r.box.insertBefore(r.slot, r.box.firstElementChild);   // 新槽仍在容器首位（置顶按钮之前）
  sb.zuTbrSync();
  assert.equal(oldMark.parentNode, null, '旧槽里的标识不再属于在册标题的槽：摘除');
  assert.equal(marksOf(doc).length, 1);
  assert.ok(markInSlot(r) && markInSlot(r) !== oldMark, '新槽里重建一枚');
  checkInvariants(doc, '换槽后');
});

test('宿主重挂载标题（同一行换了新标题元素）→ 标识归属跟到新标题，槽里仍恰一枚且不累积', () => {
  const { sb, doc, rows } = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const r = rows[0];
  const oldMark = markInSlot(r);
  r.wrap.removeChild(r.title);
  r.title = makeTitle(r.task, 3);
  r.wrap.appendChild(r.title);
  for (let i = 0; i < 5; i++) sb.zuTbrSync();
  assert.equal(r.slot.querySelectorAll('[' + ATTR + ']').length, 1, '槽里恰一枚');
  assert.notEqual(markInSlot(r), oldMark, '归属记录跟到新标题（旧标识已摘、新建一枚）');
  checkInvariants(doc, '换标题后');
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
  const before = rows.map((r) => markInSlot(r));
  for (let i = 0; i < 5; i++) sb.zuTbrSync();
  assert.equal(marksOf(doc).length, 2);
  assert.deepEqual(rows.map((r) => markInSlot(r)), before, '节点不被重建');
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

test('标识节点：类名、标记属性、代际标记、role/aria-label 双语、内部为纯 CSS 呼吸圆点（issue #578 去 spinner 化）', () => {
  const zh = boot([{ task: TASK(act('completedSuccess', true)) }]);
  const m = markInSlot(zh.rows[0]);
  assert.equal(m.tag, 'span');
  assert.equal(m.className, 'zu-tbr');
  assert.equal(m.getAttribute(ATTR), '1');
  assert.equal(m.getAttribute(GEN_ATTR), '7');
  assert.equal(m.getAttribute('role'), 'img');
  assert.equal(m.getAttribute('aria-label'), '后台任务运行中');
  assert.equal(m.innerHTML, '<span class="zu-tbr-dot"></span>');
  const en = boot([{ task: TASK(act('completedSuccess', true)) }], { lang: 'en' });
  assert.equal(markInSlot(en.rows[0]).getAttribute('aria-label'), 'Background tasks running');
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
  const oldMark = markInSlot(old.rows[0]);
  assert.equal(oldSheet.getAttribute(GEN_ATTR), '6');
  assert.equal(oldMark.getAttribute(GEN_ATTR), '6');
  /* 新代先启动（上一代的 dispose 尚未执行）：残留全部被换掉 */
  const cur = boot([], { doc, gen: 7 });
  const newSheet = doc.querySelector('style.zu-tbr-style');
  const newMark = markInSlot(old.rows[0]);
  assert.notEqual(newSheet, oldSheet, '上一代残留的样式表被换掉');
  assert.equal(newSheet.getAttribute(GEN_ATTR), '7');
  assert.equal(doc.querySelectorAll('style.zu-tbr-style').length, 1, '每文档恰一份');
  assert.ok(newMark && newMark !== oldMark, '上一代残留的标识被换掉');
  assert.equal(oldMark.parentNode, null);
  assert.equal(newMark.getAttribute(GEN_ATTR), '7');
  /* 旧代清理晚到：本代的标识与样式表原样保留 */
  old.sb.zuTbrDispose();
  assert.equal(doc.querySelector('style.zu-tbr-style'), newSheet, '新代的样式表不被旧代摘除');
  assert.equal(markInSlot(old.rows[0]), newMark, '新代的标识不被旧代摘除');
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
  assert.ok(markInSlot(rows[0]), '第 48 层可达');
  assert.equal(markInSlot(rows[1]), null, '超过上限不猜');
});

test('上溯路径上有一层 fiber 没有 props（memoizedProps 为 null）：跳过它继续上溯，照常点亮', () => {
  const { doc, rows } = boot([
    { task: TASK(act('completedSuccess', true)), nullPropsAt: 1 },   // 紧挨任务层的那一层没有 props
    { task: TASK(act('completedSuccess', true)), nullPropsAt: 2 },   // 再往上一层没有 props
    { task: TASK(act('completedSuccess', false)), nullPropsAt: 1 },  // 不该亮的照样不亮
  ]);
  assert.ok(markInSlot(rows[0]), '第 1 层无 props 仍点亮');
  assert.ok(markInSlot(rows[1]), '第 2 层无 props 仍点亮');
  assert.equal(markInSlot(rows[2]), null);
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

test('属性测试：随机扰动（宿主往槽里塞 svg / 换标题 / 挪走 / 翻转 / 增删行）下不变量恒成立', () => {
  const { sb, doc } = boot([]);
  let seed = 20261201;   // 固定种子的线性同余（int32 乘法，精确可复现）
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  let rows = [];
  const newTask = () => TASK(act(rnd() < 0.5 ? 'completedSuccess' : 'running', rnd() < 0.6), rnd() < 0.1 ? { unreadAt: 3 } : undefined);
  const addRow = () => { const r = makeRow(doc, newTask(), 3); rows.push(r); return r; };
  const liveMarks = () => marksOf(doc);
  for (let step = 0; step < 300; step++) {
    const note = '第 ' + step + ' 步后：';
    const before = liveMarks().slice();
    const op = Math.floor(rnd() * 7);
    if (op === 0 && rows.length) {                        // 宿主往槽里塞自己的 svg（可能同时开始运行）
      const r = pick(rows);
      r.slot.appendChild(new FakeEl('svg'));
      if (rnd() < 0.6) r.task.__zcodeSessionActivity.phase = 'running';
    } else if (op === 1 && rows.length) {                 // 宿主换了标题元素
      const r = pick(rows);
      r.wrap.removeChild(r.title);
      r.title = makeTitle(r.task, 3);
      r.wrap.appendChild(r.title);
    } else if (op === 2 && liveMarks().length && rows.length) {   // 标识被挪到别处
      pick(rows).wrap.appendChild(pick(liveMarks()));
    } else if (op === 3 && rows.length) {                 // 翻转任务状态
      const r = pick(rows);
      r.task.__zcodeSessionActivity.hasBackgroundWork = rnd() < 0.5;
      r.task.__zcodeSessionActivity.phase = rnd() < 0.7 ? 'completedSuccess' : 'running';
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

test('样式串：铺满行首图标位（绝对定位 16×16）、绿色 success Token → 宿主变量 → 继承的回退链、8px 圆点呼吸脉冲与 reduced-motion 静止、指针穿透；无内嵌 svg 与裸颜色', () => {
  const css = SRC.match(/var ZU_TBR_STYLE =\s*([\s\S]*?);\n  var zuTbrTimer/);
  assert.ok(css, '样式常量存在');
  const style = css[1];
  assert.match(style, /\.zu-tbr\{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;/, '标识绝对定位铺满行首图标位');
  assert.match(style, /"width:16px;height:16px;pointer-events:none;"/, '16 = 宿主 size-4');
  assert.match(style, /color:var\(--zu-ui-c-success,var\(--color-success,inherit\)\)/, '标识取成功色（用户指定绿色）');
  assert.match(style, /\.zu-tbr-dot\{width:8px;height:8px;border-radius:50%;background:currentColor;/, '8px 实心圆点（issue #578 去 spinner 化）');
  assert.match(style, /animation:zuTbrPulse 1\.2s ease-in-out infinite/, '呼吸脉冲（不再与宿主 loading 同款旋转）');
  assert.match(style, /@keyframes zuTbrPulse\{0%,100%\{opacity:1\}50%\{opacity:\.35\}\}/, '呼吸幅度 1↔0.35（变异审查 V10：幅度归零会退化为静态点、失去与宿主静态状态点的区分）');
  assert.match(style, /prefers-reduced-motion:reduce\)\{\.zu-tbr \.zu-tbr-dot\{animation:none\}\}/);
  assert.ok(!/<svg/.test(SRC), '分片不得内嵌 svg（设计系统棘轮 inline-svg）');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(style) && !/rgba?\(/.test(style) && !/hsla?\(/.test(style), '样式不得有裸颜色');
  assert.ok(!/z-index/.test(style), '标识不涉及层级');
  assert.ok(!/setInterval\(/.test(SRC), '周期工作走 setTimeout 自续约');
});

test('接线：12 启动调用 / 03 清理链 / .zu-tbr 在 ZU_UI_ROOTS / loaderCircle 注册复辟有消费者（v694）', () => {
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
  /* v578/issue #578 曾以「无消费者」摘除 loaderCircle；v694 项目行运行圈（用户规格 2026-12-08，
   * 与任务行转圈是两个槽位、v521 的槽位歧义顾虑不适用）重新需要 loader 弧线，注册复辟且消费方
   * 恰为 05-project-running-spinner——消费者存在性重新成为事实 */
  assert.ok('loaderCircle' in sb.ZU_ICONS, 'loaderCircle 应在图标注册表（v694 复辟，05 分片消费）');
  assert.ok(readOverlayPart('05-project-running-spinner.js').includes('zuIcon("loaderCircle", 12)'),
    'loaderCircle 消费者应为 05 分片运行圈（无消费者即应再摘）');
});

test('加载序：本分片排在 00（L / FATAL / mobileMode / 可见性工具）之后、06 实例闭包之前', () => {
  const names = fs.readdirSync(SRC_DIR).filter((n) => /^\d\d-.*\.js$/.test(n)).sort();
  const at = names.indexOf(PART);
  assert.ok(at > names.indexOf('00-boot-state-i18n.js'), '须在 00 启动分片之后');
  assert.ok(at < names.indexOf('06-instance-dom-and-styles.js'), '须在实例闭包之前（进程级分片）');
});

/* v523 / issue #587：显示开关。沙箱注入 state.taskBgBadge（0=关），缺省未注入时按开处理。 */
function bootWithPref(rows, badge, opts) {
  const doc = (opts && opts.doc) || makeDoc();
  const built = (rows || []).map((r) => makeRow(doc, r.task, r.depth, r));
  const timeouts = [];
  const sb = {
    document: doc, FATAL: {}, console, MY_GEN: (opts && opts.gen) || 7, mobileMode: !!(opts && opts.mobileMode),
    stale() { return !!sb.__stale; },
    zuDocHidden() { return !!sb.__hidden; },
    setTimeout(fn, ms) { const t = { fn, ms, unref() { this.unrefed = true; } }; timeouts.push(t); return t; },
    clearTimeout() { },
    L: (zh, en) => en,
    onVisibilityResume() { },
    state: { taskBgBadge: badge },
  };
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: PART });
  sb.zuTbrBoot();
  return { sb, doc, timeouts, rows: built };
}

test('显示开关：state.taskBgBadge 缺省/为真时照常点亮（老用户无感）', () => {
  const on = bootWithPref([{ task: TASK(act('completedSuccess', true)) }], 1);
  assert.equal(marksOf(on.doc).length, 1);
  const unset = boot([{ task: TASK(act('completedSuccess', true)) }]);
  assert.equal(marksOf(unset.doc).length, 1, '沙箱未给 state 时按缺省开');
});

test('显示开关关闭：不注入标识、不新建节点；下一次对账仍保持空，计时器与样式表不受影响', () => {
  const off = bootWithPref([{ task: TASK(act('completedSuccess', true)) }], 0);
  assert.equal(marksOf(off.doc).length, 0, '关闭时首拍不得注入');
  assert.equal(off.timeouts.length, 1, '对账拍照常排');
  assert.ok(off.doc.querySelector('style.zu-tbr-style'), '样式表照常注入');
  off.sb.zuTbrSync();
  assert.equal(marksOf(off.doc).length, 0, '再次对账仍不新建');
});

test('显示开关由开→关：下一次对账摘除全部本代标识，行首恢复宿主原生内容', () => {
  const b = bootWithPref([{ task: TASK(act('completedSuccess', true)) }, { task: TASK(act('completedSuccess', true)) }], 1);
  assert.equal(marksOf(b.doc).length, 2);
  const keep = markInSlot(b.rows[0]);
  b.sb.state.taskBgBadge = 0;
  b.sb.zuTbrSync();
  assert.equal(marksOf(b.doc).length, 0, '关闭后所有标识被摘除');
  assert.ok(!keep.parentNode, '旧标识节点已脱离 DOM');
  const slot = b.rows[0].slot;
  assert.equal(slot.children.filter((c) => c.getAttribute(ATTR) === '1').length, 0, '槽里不再有插件标识');
});

test('显示开关由关→开：下一次对账按点亮判定补上，未变的标识不重建', () => {
  const b = bootWithPref([
    { task: TASK(act('completedSuccess', true)) }, { task: TASK(act('idle', false)) },
  ], 0);
  assert.equal(marksOf(b.doc).length, 0);
  b.sb.state.taskBgBadge = 1;
  b.sb.zuTbrSync();
  assert.equal(marksOf(b.doc).length, 1, '只补应亮的那一行');
  assert.ok(markInSlot(b.rows[0]), '应亮行已补上');
  assert.ok(!markInSlot(b.rows[1]), '不应亮的行仍无标识');
  b.sb.zuTbrSync();
  assert.equal(marksOf(b.doc).length, 1, '重复对账不叠加');
  checkInvariants(b.doc);
});

test('显示开关恰在 tick 里翻转、窗口隐藏时下一拍补上：关闭路径走同一个对账函数', () => {
  const b = bootWithPref([{ task: TASK(act('completedSuccess', true)) }], 0);
  b.sb.state.taskBgBadge = 1;
  b.sb.__hidden = true;
  b.timeouts[0].fn();   // 隐藏拍：不干活，只续约
  assert.equal(marksOf(b.doc).length, 0, '隐藏时仍不注入');
  b.sb.__hidden = false;
  b.timeouts[1].fn();
  assert.equal(marksOf(b.doc).length, 1, '切回可见后的下一拍补上');
});

test('移动远控模式即使开关打开也不启动', () => {
  const b = bootWithPref([{ task: TASK(act('completedSuccess', true)) }], 1, { mobileMode: true });
  assert.equal(b.timeouts.length, 0);
  assert.equal(marksOf(b.doc).length, 0);
});

test('设置接线：⚙ 通用复选框类名、两处回填、change 分支、LS 键与 persist 均已登记', () => {
  const c06 = readOverlayPart('06-instance-dom-and-styles.js');
  const c09 = readOverlayPart('09-instance-settings-and-notes.js');
  const c00 = readOverlayPart('00-boot-state-i18n.js');
  assert.ok(c06.includes('class="zu-task-bg-badge"'), '06 缺少通用分区复选框');
  assert.ok(c06.includes('panel.querySelector(".zu-task-bg-badge")'), '06 buildPanel 缺少回填');
  assert.ok(c09.includes('panel.querySelector(".zu-task-bg-badge")'), '09 syncPanel 缺少回填');
  assert.ok(c09.includes('t2.classList.contains("zu-task-bg-badge")'), '09 change 缺少分支');
  assert.ok(c00.includes('taskBgBadge: "zusage3.taskBgBadge"'), '00 LS 表缺少键');
  assert.ok(c00.includes('if (ls(LS.taskBgBadge, "") === "0") state.taskBgBadge = 0;'), '00 缺少显式关闭读取');
  assert.ok(c00.includes('lsSet(LS.taskBgBadge, state.taskBgBadge ? "1" : "0")'), '00 persist 缺少写入');
});

/* B 路变异审查：上面的接线断言全是文本锁，改坏 handler 逻辑也不会红。补行为级用例——
 * 切出 09 的真实 change handler，喂 zu-task-bg-badge 事件，断言 state 与 persist；再切出
 * syncPanel 的回填段，断言 checked 反射 state（防止「恒 false」「整段删掉」等漏网变异）。 */
function changeHandlerContext(initialBadge, lang) {
  const c09 = readOverlayPart('09-instance-settings-and-notes.js');
  const a = c09.indexOf('    panel.addEventListener("change", function (e) {');
  const b = c09.indexOf('    listenGlobal(document, "mousedown",');
  assert.ok(a > 0 && b > a, '09 change handler 切片锚点未找到');
  const src = c09.slice(a, b);
  let persists = 0, renders = 0;
  const sb = {
    state: { taskBgBadge: initialBadge },
    persist() { persists++; }, renderAll() { renders++; },
    L: (zh, en) => (lang === 'en' ? en : zh),
    console,
  };
  vm.createContext(sb);
  /* 只保留注册 handler 的语句，执行后从 sb 取出真实函数 */
  vm.runInContext(src.replace(/^    panel\.addEventListener\("change", function \(e\) \{/,
    'globalThis.__handler = function (e) {').replace(/\}\);\s*$/, '};'), sb, { filename: '09-change-slice' });
  sb.persists = () => persists;
  sb.renders = () => renders;
  return sb;
}

test('行为：09 change handler 关闭/开启 zu-task-bg-badge 会写 state 并 persist（非文本锁）', () => {
  const off = changeHandlerContext(1);
  const target = { checked: false, classList: { contains: (n) => n === 'zu-task-bg-badge' }, closest: () => null };
  off.__handler({ target });
  assert.equal(off.state.taskBgBadge, 0, '取消勾选应写 0');
  assert.equal(off.persists(), 1, '应持久化为显式关闭');
  assert.equal(off.renders(), 0, '开关分支不应触发 renderAll（不写条面）');

  const on = changeHandlerContext(0);
  const targetOn = { checked: true, classList: { contains: (n) => n === 'zu-task-bg-badge' }, closest: () => null };
  on.__handler({ target: targetOn });
  assert.equal(on.state.taskBgBadge, 1, '重新勾选应写 1');
  assert.equal(on.persists(), 1);
});

test('行为：syncPanel 回填把 checked 设为 !!state.taskBgBadge（两态，非文本锁）', () => {
  const c09 = readOverlayPart('09-instance-settings-and-notes.js');
  const a = c09.indexOf('      var ctxEnhBox = panel.querySelector(".zu-ctx-enh");');
  const b = c09.indexOf('      var ctxBkdBox = panel.querySelector(".zu-ctx-bkd");', a);
  assert.ok(a > 0 && b > a, 'syncPanel 回填切片锚点未找到');
  const src = c09.slice(a, b);
  function run(badge) {
    const box = { checked: !badge };   // 初始设成相反值，确保回填真改了它
    const panel = { querySelector: (sel) => (sel === '.zu-task-bg-badge' ? box : null) };
    const sb = { panel, state: { ctxEnh: 1, taskBgBadge: badge } };
    vm.createContext(sb);
    vm.runInContext(src, sb, { filename: '09-syncPanel-slice' });
    return box.checked;
  }
  assert.equal(run(1), true, '开启时回填为 checked');
  assert.equal(run(0), false, '关闭时回填为 unchecked');
});
