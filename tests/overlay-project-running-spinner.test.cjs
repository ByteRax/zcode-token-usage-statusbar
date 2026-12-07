'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v578 项目行「运行中」转圈：05 分片的点亮判定
 * （fiber 上溯取项目 props、isOpen === false 门、__zcodeSessionActivity.phase ∈ running/prewarming、
 * fail-closed）、注入位置（名称容器之前、图标槽之后）、WeakMap 归属复用、孤儿摘除、幂等、
 * 自续约对账拍（隐藏窗口只续约不干活、stale 断链）、代际归属、dispose、顶层零副作用、
 * 移动远控不启动，以及四处接线（12 启动 / 03 清理链 / ZU_UI_ROOTS / 无 setInterval 契约）。
 * 纯渲染端，inject-main 零改动。 */

const PART = '05-project-running-spinner.js';
const SRC = readOverlayPart(PART);
const ATTR = 'data-zusage-proj-run';
const GEN_ATTR = 'data-zusage-proj-run-gen';
const ROW_TESTID = 'virtual-project-row';
const TOGGLE_TESTID = 'virtual-project-toggle';
const MS = 1500;
const SRC_DIR = path.join(__dirname, '..', 'src', 'overlay');

/* 极小 DOM 桩：只实现本分片用到的面。选择器支持 [attr] / [attr="v"] / tag.cls / .clsA.clsB。 */
class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    /* 回链字段设为不可枚举，避免断言失败时 Node util.inspect 沿整棵树展开引发差分膨胀 */
    Object.defineProperty(this, 'children', { value: [], writable: true, configurable: true });
    Object.defineProperty(this, 'parentNode', { value: null, writable: true, configurable: true });
    this.className = '';
    this.textContent = '';
  }
  get firstElementChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode; }
  get nextElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    return p.children[p.children.indexOf(this) + 1] || null;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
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
    const multi = sel.match(/^\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)$/);
    if (multi) {
      const have = this.className.split(/\s+/);
      return multi[1].split('.').every((c) => have.indexOf(c) >= 0);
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

/* 行元素挂 fiber：头是离 DOM 最近的一层，沿 return 上行 depth 层后到带项目 props 的层
 * （真机 4.0.0 实测约 35 层，上限 48 同 05-project-open-folder）。键后缀每次不同——真机 React
 * 的键是 `__reactFiber$` + 随机后缀，实现按前缀扫描，夹具不能写死后缀。 */
let fiberSeq = 0;
function attachProjectFiber(row, props, depth) {
  let f = { memoizedProps: props, return: null };
  for (let i = 1; i < (depth || 35); i++) {
    f = { memoizedProps: { className: 'x' }, return: f };
  }
  row['__reactFiber$' + (++fiberSeq)] = f;
  return f;
}

const act = (phase, bg) => ({ phase, lastActivityAt: 1, hasBackgroundWork: !!bg });
const TASK = (activity, extra) =>
  Object.assign({ taskId: 's' + (++fiberSeq), title: 't' },
    activity === undefined ? {} : { __zcodeSessionActivity: activity }, extra || {});

let rowSeq = 0;
/* 宿主项目行（真机 4.0.0 DOM 形态，注入相关子集）：
 *   div[data-testid=virtual-project-row]
 *     └ button[data-testid=virtual-project-toggle]（flex 容器，gap-2）
 *        ├ span[aria-hidden]            ← 图标槽
 *        └ span.items-baseline          ← 名称容器（注入点 = 它之前）
 *           └ span.truncate.text-ui-base ← 项目名
 * opts.brokenAnchor 摘掉名称容器（宿主改版形态）。 */
function makeProjectRow(doc, props, opts) {
  opts = opts || {};
  const row = new FakeEl('div');
  row.setAttribute('data-testid', ROW_TESTID);
  const btn = new FakeEl('button');
  btn.setAttribute('data-testid', TOGGLE_TESTID);
  const icon = new FakeEl('span');
  icon.setAttribute('aria-hidden', 'true');
  const nameWrap = new FakeEl('span');
  nameWrap.className = 'flex min-w-0 items-baseline gap-2';
  const name = new FakeEl('span');
  name.className = 'truncate text-ui-base';
  name.textContent = 'proj-' + (++rowSeq);
  nameWrap.appendChild(name);
  btn.appendChild(icon);
  if (!opts.brokenAnchor) btn.appendChild(nameWrap);
  row.appendChild(btn);
  if (props) attachProjectFiber(row, props, opts.depth);
  if (doc) doc.body.appendChild(row);
  return { row, btn, icon, nameWrap, name, props };
}
const projectProps = (tasks, isOpen) => ({ tasks, project: { id: 'p', name: 'x' }, isOpen: !!isOpen });

function marksOf(doc) { return doc.querySelectorAll('[' + ATTR + ']'); }
/* 夹具侧「应亮」判定（与规格同义，独立于被测实现） */
function wantOfRow(r) {
  if (!r.props || r.props.isOpen !== false || !Array.isArray(r.props.tasks)) return 0;
  let n = 0;
  for (const t of r.props.tasks) {
    const a = t && t.__zcodeSessionActivity;
    if (a && (a.phase === 'running' || a.phase === 'prewarming')) n++;
  }
  return n;
}
/* 不变量：每个行「应亮 ⇔ 按钮里恰有一枚圈，且位置 = 名称容器之前、图标槽之后」；
 * 圈总数等于应亮行数（无孤儿、无重复）。 */
function checkInvariants(doc, rows, note) {
  const marks = marksOf(doc);
  let wantN = 0;
  for (const r of rows) {
    const want = wantOfRow(r) > 0 && !!r.btn.querySelector('.truncate.text-ui-base');
    const inBtn = r.btn.querySelectorAll('[' + ATTR + ']');
    if (want) {
      wantN++;
      assert.equal(inBtn.length, 1, (note || '') + '应亮的行，按钮里应恰有一枚圈');
      const m = inBtn[0];
      assert.equal(m.nextElementSibling, r.nameWrap, (note || '') + '圈应紧贴名称容器之前');
      assert.equal(r.icon.nextElementSibling, m, (note || '') + '圈应在图标槽之后');
    } else {
      assert.equal(inBtn.length, 0, (note || '') + '不应亮的行，按钮里不得有圈');
    }
  }
  assert.equal(marks.length, wantN, (note || '') + '圈总数应等于应亮行数');
}

/* 先摆好行再求值分片，然后模拟「首个实例创建」显式启动（12 分片 spawnInstance 末尾那条调用）。
 * opts.doc 复用现成文档（多代际场景）、opts.gen 指定代际号、opts.boot=false 只求值不启动。 */
function boot(rows, opts) {
  opts = opts || {};
  const doc = opts.doc || makeDoc();
  const built = (rows || []).map((r) => (r.row ? r : makeProjectRow(doc, r.props, r)));
  const timeouts = [], cleared = [];
  const sb = {
    document: doc, FATAL: {}, console, MY_GEN: opts.gen || 7, mobileMode: !!opts.mobileMode,
    state: ('state' in opts) ? opts.state : null,
    stale() { return !!sb.__stale; },
    zuDocHidden() { return !!sb.__hidden; },
    setTimeout(fn, ms) { const t = { fn, ms, unrefed: false, unref() { this.unrefed = true; } }; timeouts.push(t); return t; },
    clearTimeout(t) { cleared.push(t); },
    L: (zh, en) => (opts.lang === 'en' ? en : zh),
  };
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: PART });
  if (opts.boot !== false) {
    sb.zuProjRunBoot();
  }
  return { sb, doc, rows: built, timeouts, cleared };
}
/* 触发自续约对账拍（arm 链上 ms === MS 的那枚；触达后它应已重新排程） */
function fireTick(ctx) {
  const t = ctx.timeouts.filter((x) => x.ms === MS && typeof x.fn === 'function');
  assert.ok(t.length > 0, '应有 ' + MS + 'ms 自续约拍在途');
  const timer = t[t.length - 1];
  timer.fn();
  return timer;
}

test('收起 + 会话 running：名称容器之前、图标槽之后注入一枚，title/aria/代际齐备', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running')), TASK(act('completedSuccess'))], false) }]);
  const r = ctx.rows[0];
  const marks = marksOf(ctx.doc);
  assert.equal(marks.length, 1);
  const m = marks[0];
  assert.equal(m.className, 'zu-proj-run');
  assert.equal(m.getAttribute('title'), '1 个会话运行中');
  assert.equal(m.getAttribute('aria-label'), '1 个会话运行中');
  assert.equal(m.getAttribute('role'), 'img');
  assert.equal(m.getAttribute(GEN_ATTR), '7');
  assert.equal(m.nextElementSibling, r.nameWrap);
  assert.equal(r.icon.nextElementSibling, m);
  checkInvariants(ctx.doc, ctx.rows);
});

test('展开 + running 不叠加；收起但无实时 phase 不亮', () => {
  const ctx = boot([
    { props: projectProps([TASK(act('running'))], true) },
    { props: projectProps([TASK(act('completedSuccess')), TASK({ lastActivityAt: 1 })], false) },
  ]);
  assert.equal(marksOf(ctx.doc).length, 0, '展开行与无 phase 行都不注入');
  checkInvariants(ctx.doc, ctx.rows);
});

test('prewarming 点亮；仅 hasBackgroundWork 不点亮；多会话计数进 title', () => {
  const ctx = boot([
    { props: projectProps([TASK(act('prewarming'))], false) },
    { props: projectProps([TASK(act('completedSuccess', true))], false) },
    { props: projectProps([TASK(act('running')), TASK(act('prewarming')), TASK(act('running'))], false) },
  ]);
  const marks = marksOf(ctx.doc);
  assert.equal(marks.length, 2, 'prewarming 行与三运行行亮，仅后台工作行不亮');
  assert.equal(marks[0].getAttribute('title'), '1 个会话运行中');
  assert.equal(marks[1].getAttribute('title'), '3 个会话运行中');
  checkInvariants(ctx.doc, ctx.rows);
});

test('英文 UI 计数文案单复数', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }], { lang: 'en' });
  assert.equal(marksOf(ctx.doc)[0].getAttribute('title'), '1 session running');
  const ctx3 = boot([{ props: projectProps([TASK(act('running')), TASK(act('running'))], false) }], { lang: 'en' });
  assert.equal(marksOf(ctx3.doc)[0].getAttribute('title'), '2 sessions running');
});

test('跑完 → 下一拍摘除；开始跑 → 下一拍点亮（对账拍驱动状态翻转）', () => {
  const doc = makeDoc();
  const task = TASK(act('running'));
  const r = makeProjectRow(doc, projectProps([task], false));
  const ctx = boot([r], { doc });
  assert.equal(marksOf(ctx.doc).length, 1);
  task.__zcodeSessionActivity = act('completedSuccess');
  fireTick(ctx);
  assert.equal(marksOf(ctx.doc).length, 0, '收尾后下一拍摘除');
  task.__zcodeSessionActivity = act('running');
  fireTick(ctx);
  assert.equal(marksOf(ctx.doc).length, 1, '重新运行下一拍点亮');
  checkInvariants(ctx.doc, ctx.rows);
});

test('归属复用与位置对账：二次 sync 不重复插；被挪位的圈归位', () => {
  const doc = makeDoc();
  const r = makeProjectRow(doc, projectProps([TASK(act('running'))], false));
  const ctx = boot([r], { doc });
  const first = marksOf(ctx.doc)[0];
  ctx.sb.zuProjRunSync();
  assert.equal(marksOf(ctx.doc).length, 1, '同一行重复对账不重复插');
  assert.equal(marksOf(ctx.doc)[0], first, '复用同一节点');
  r.btn.appendChild(first);   // 模拟 React 重渲染把圈挤到按钮末尾
  ctx.sb.zuProjRunSync();
  assert.equal(marksOf(ctx.doc)[0], first, '仍复用同一节点');
  assert.equal(first.nextElementSibling, r.nameWrap, '位置被对账拨回名称容器之前');
  checkInvariants(ctx.doc, ctx.rows);
});

test('孤儿清扫：不属于任何在册行的标记被摘除', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }]);
  const stray = ctx.doc.createElement('span');
  stray.setAttribute(ATTR, '1');
  ctx.doc.body.appendChild(stray);
  ctx.sb.zuProjRunSync();
  assert.ok(!stray.parentNode, '游离标记应被孤儿清理摘除');
  assert.equal(marksOf(ctx.doc).length, 1, '在册行的圈不受影响');
  checkInvariants(ctx.doc, ctx.rows);
});

test('fail-closed：无 fiber、tasks 非数组、缺 project、缺 isOpen、锚结构破坏都不注入且不抛', () => {
  const ctx = boot([
    makeProjectRow(null, null),                                                       // 无 fiber
    makeProjectRow(null, { tasks: [TASK(act('running'))] }),                          // 缺 project 与 isOpen
    makeProjectRow(null, { tasks: 'x', project: {}, isOpen: false }),                 // tasks 非数组
    makeProjectRow(null, { tasks: [TASK(act('running'))], project: {} }),             // 缺 isOpen
    makeProjectRow(null, projectProps([TASK(act('running'))], false), { brokenAnchor: true }), // 无名称锚
  ]);
  assert.equal(marksOf(ctx.doc).length, 0);
  checkInvariants(ctx.doc, ctx.rows);
});

test('祖先层带 tasks 数组但形态不全：跳过继续上溯，不误认', () => {
  const doc = makeDoc();
  const r = makeProjectRow(doc, null);
  // 近层伪装：只有 tasks 数组（缺 project/isOpen）；真 props 在更远层
  const real = { memoizedProps: projectProps([TASK(act('running'))], false), return: null };
  let f = real;
  for (let i = 0; i < 5; i++) f = { memoizedProps: { tasks: [TASK(act('running'))] }, return: f };
  r.row['__reactFiber$' + (++fiberSeq)] = f;
  r.props = real.memoizedProps;   // 夹具侧判定读真 props（近层伪装只在 fiber 链上）
  const ctx = boot([r], { doc });
  assert.equal(marksOf(ctx.doc).length, 1, '形态不全的近层被跳过，真 props 命中');
  checkInvariants(ctx.doc, ctx.rows);
});

test('形态校验单项缺一：近层缺 project / 缺 isOpen 均被拒，真 props 命中', () => {
  // 近层 A：tasks+isOpen 齐、独缺 project（project 校验被删时会误认 → 真层 running 不亮 → 红）
  const docA = makeDoc();
  const rA = makeProjectRow(docA, null);
  const realA = { memoizedProps: projectProps([TASK(act('running'))], false), return: null };
  rA.row['__reactFiber$' + (++fiberSeq)] =
    { memoizedProps: { tasks: [TASK(act('completedSuccess'))], isOpen: false }, return: realA };
  rA.props = realA.memoizedProps;
  const ctxA = boot([rA], { doc: docA });
  assert.equal(marksOf(docA).length, 1, '缺 project 的近层被拒，真 props 命中');
  checkInvariants(docA, [rA]);
  // 近层 B：tasks+project 齐、独缺 isOpen（isOpen 校验被删时会误认 → 红）
  const docB = makeDoc();
  const rB = makeProjectRow(docB, null);
  const realB = { memoizedProps: projectProps([TASK(act('running'))], false), return: null };
  rB.row['__reactFiber$' + (++fiberSeq)] =
    { memoizedProps: { tasks: [TASK(act('completedSuccess'))], project: { id: 'decoy' } }, return: realB };
  rB.props = realB.memoizedProps;
  const ctxB = boot([rB], { doc: docB });
  assert.equal(marksOf(docB).length, 1, '缺 isOpen 的近层被拒，真 props 命中');
  checkInvariants(docB, [rB]);
  // 近层 C：project 为数组（typeof === "object" 会放过；!Array.isArray 加固拒绝 → 红）
  const docC = makeDoc();
  const rC = makeProjectRow(docC, null);
  const realC = { memoizedProps: projectProps([TASK(act('running'))], false), return: null };
  rC.row['__reactFiber$' + (++fiberSeq)] =
    { memoizedProps: { tasks: [TASK(act('completedSuccess'))], project: [], isOpen: false }, return: realC };
  rC.props = realC.memoizedProps;
  const ctxC = boot([rC], { doc: docC });
  assert.equal(marksOf(docC).length, 1, '数组 project 的近层被拒，真 props 命中');
  checkInvariants(docC, [rC]);
});

test('代际：新代换出旧代样式表并重建圈；旧代晚到的 dispose 只摘本代', () => {
  const doc = makeDoc();
  const r = makeProjectRow(doc, projectProps([TASK(act('running'))], false));
  const g7 = boot([r], { doc, gen: 7 });
  assert.equal(marksOf(doc)[0].getAttribute(GEN_ATTR), '7');
  let style = doc.querySelector('style.zu-proj-run-style');
  assert.equal(style.getAttribute(GEN_ATTR), '7');
  const g8 = boot([r], { doc, gen: 8 });
  style = doc.querySelector('style.zu-proj-run-style');
  assert.equal(style.getAttribute(GEN_ATTR), '8', '新代启动换出旧代样式表');
  const marks = marksOf(doc);
  assert.equal(marks.length, 1, '旧代圈按孤儿清理让位，新代恰一枚');
  assert.equal(marks[0].getAttribute(GEN_ATTR), '8');
  g7.sb.zuProjRunDispose();   // 旧代清理晚于新代启动的理论序
  const after = marksOf(doc);
  assert.equal(after.length, 1, '旧代 dispose 不摘新代的圈');
  assert.equal(after[0].getAttribute(GEN_ATTR), '8');
  g8.sb.zuProjRunDispose();
  assert.equal(marksOf(doc).length, 0, '本代 dispose 摘除本代圈');
  assert.ok(!style.parentNode, '本代 dispose 摘除本代样式表');
});

test('dispose：停拍、摘本代圈与样式表', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }]);
  assert.equal(marksOf(ctx.doc).length, 1);
  ctx.sb.zuProjRunDispose();
  assert.equal(marksOf(ctx.doc).length, 0);
  assert.ok(ctx.cleared.length >= 1, '对账拍句柄被清');
  assert.ok(!ctx.doc.querySelector('style.zu-proj-run-style'));
});

test('顶层零副作用：只求值不启动，无定时器、无 DOM 变化', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }], { boot: false });
  assert.equal(ctx.timeouts.length, 0, '求值期不排定时器');
  assert.equal(marksOf(ctx.doc).length, 0, '求值期不注入');
  assert.ok(!ctx.doc.querySelector('style.zu-proj-run-style'), '求值期不落样式表');
});

test('移动远控模式不启动', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }], { mobileMode: true });
  assert.equal(ctx.timeouts.length, 0);
  assert.equal(marksOf(ctx.doc).length, 0);
  assert.ok(!ctx.doc.querySelector('style.zu-proj-run-style'));
});

test('隐藏窗口：对账拍只续约不干活；切回可见后下一拍对齐', () => {
  const r = makeProjectRow(null, projectProps([TASK(act('running'))], false));
  const ctx = boot([]);   // 启动时还没有行
  assert.equal(ctx.timeouts.length, 1, '启动即排程');
  ctx.doc.body.appendChild(r.row);
  ctx.sb.__hidden = true;
  const t1 = fireTick(ctx);
  assert.equal(marksOf(ctx.doc).length, 0, '隐藏窗口拍不干活');
  ctx.sb.__hidden = false;
  fireTick(ctx);
  assert.equal(marksOf(ctx.doc).length, 1, '切回可见后下一拍点亮');
  checkInvariants(ctx.doc, [r]);
});

test('stale（换代）：对账链到此为止，不再续约', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }]);
  const before = ctx.timeouts.length;
  ctx.sb.__stale = true;
  fireTick(ctx);
  assert.equal(ctx.timeouts.length, before, 'stale 后不重新排程');
});

test('自续约拍带 unref，毫秒值 1500 避开 tbr 1200 与心跳 1000', () => {
  const ctx = boot([]);
  const t = ctx.timeouts[0];
  assert.equal(t.ms, MS);
  assert.equal(t.unrefed, true, '实现对账拍句柄必须 unref（防挂测试进程与非浏览器宿主）');
  assert.ok(!/setInterval\(/.test(SRC), '分片源码不得出现 setInterval（statusRotator 区段契约）');
});

test('四处接线：12 启动、03 清理链、ZU_UI_ROOTS 登记、样式 Token 回退链', () => {
  const bootSrc = fs.readFileSync(path.join(SRC_DIR, '12-instance-mount-and-boot.js'), 'utf8');
  assert.ok(bootSrc.indexOf('zuProjRunBoot()') >= 0 && bootSrc.indexOf('typeof zuProjRunBoot') >= 0,
    '12 分片应有 zuProjRunBoot 幂等启动调用');
  const disposeSrc = fs.readFileSync(path.join(SRC_DIR, '03-deterministic-turns-and-verbs.js'), 'utf8');
  assert.ok(disposeSrc.indexOf('zuProjRunDispose()') >= 0, '03 分片 disposeOverlay 链应有 zuProjRunDispose');
  const rootsSrc = fs.readFileSync(path.join(SRC_DIR, '00-ui-a-tokens-and-icons.js'), 'utf8');
  assert.ok(/"\.zu-proj-run"/.test(rootsSrc), 'ZU_UI_ROOTS 应登记 .zu-proj-run');
  assert.ok(SRC.indexOf('var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))') >= 0,
    '颜色应走 Token → 宿主变量 → 字面量三级回退');
  const settingsSrc = fs.readFileSync(path.join(SRC_DIR, '06-instance-dom-and-styles.js'), 'utf8');
  assert.ok(settingsSrc.indexOf('zu-proj-run-spin') >= 0 && settingsSrc.indexOf('zu-sess-run-spin') >= 0,
    '⚙ 通用应有两枚开关行（06 面板构建）');
  assert.ok(settingsSrc.indexOf('state.projRunSpin') >= 0 && settingsSrc.indexOf('state.sessRunSpin') >= 0,
    '06 syncPanel 回填应覆盖两枚开关');
  const notesSrc = fs.readFileSync(path.join(SRC_DIR, '09-instance-settings-and-notes.js'), 'utf8');
  assert.ok(notesSrc.indexOf('state.projRunSpin = t2.checked ? 1 : 0') >= 0 &&
            notesSrc.indexOf('state.sessRunSpin = t2.checked ? 1 : 0') >= 0, '09 变更委托应覆盖两枚开关');
  const boot00 = fs.readFileSync(path.join(SRC_DIR, '00-boot-state-i18n.js'), 'utf8');
  assert.ok(boot00.indexOf('projRunSpin: "zusage3.projRunSpin"') >= 0 &&
            boot00.indexOf('sessRunSpin: "zusage3.sessRunSpin"') >= 0, 'LS 键登记');
  assert.ok(boot00.indexOf('lsSet(LS.projRunSpin') >= 0 && boot00.indexOf('lsSet(LS.sessRunSpin') >= 0,
    'persist() 写回两枚开关');
});

test('开关：projRunSpin=0 不注入；翻转回 1 下一拍点亮；亮着关掉走对账摘存量', () => {
  const doc = makeDoc();
  const r = makeProjectRow(doc, projectProps([TASK(act('running'))], false));
  const ctx = boot([r], { doc, state: { projRunSpin: 0, sessRunSpin: 1 } });
  assert.equal(marksOf(doc).length, 0, '开关关闭不注入');
  ctx.sb.state.projRunSpin = 1;
  fireTick(ctx);
  assert.equal(marksOf(doc).length, 1, '翻回开启下一拍点亮');
  ctx.sb.state.projRunSpin = 0;
  fireTick(ctx);
  assert.equal(marksOf(doc).length, 0, '亮着关掉，对账走孤儿清理摘存量');
});

test('开关：sessRunSpin=0 样式表追加行首抑制规则，翻回 1 签名重建移除', () => {
  const doc = makeDoc();
  const r = makeProjectRow(doc, projectProps([TASK(act('running'))], false));
  const ctx = boot([r], { doc, state: { projRunSpin: 1, sessRunSpin: 0 } });
  let css = doc.querySelector('style.zu-proj-run-style').textContent;
  assert.ok(css.indexOf('li[data-testid^="task-item-"]>div>.animate-spin') >= 0, '抑制规则在样式表里');
  assert.ok(css.indexOf('li[data-task-item-key]>div>.animate-spin') >= 0, '两面侧栏都覆盖');
  assert.ok(css.indexOf('.zu-proj-run{') >= 0, '基础样式保留');
  fireTick(ctx);   // 开关未变：签名命中不重建，样式仍在
  assert.ok(doc.querySelector('style.zu-proj-run-style').textContent.indexOf('.animate-spin{display:none!important}') >= 0);
  ctx.sb.state.sessRunSpin = 1;
  fireTick(ctx);
  css = doc.querySelector('style.zu-proj-run-style').textContent;
  assert.ok(css.indexOf('.animate-spin{display:none!important}') < 0, '翻回开启后抑制规则移除');
  assert.ok(css.indexOf('.zu-proj-run{') >= 0, '基础样式保留');
  ctx.sb.zuProjRunDispose();
});

test('state 缺席（切片沙箱/旧代）按双开关全开处理', () => {
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }], { state: null });
  assert.equal(marksOf(ctx.doc).length, 1);
  assert.ok(docCssOf(ctx.doc).indexOf('.animate-spin{display:none!important}') < 0, '缺省不注入抑制规则');
});

/* v694 源码契约钉：旋转动画与视觉改宿主同款（用户实报 border 环旋转不可辨，活体探针实证在动
 * 但肉眼读作静止）。动画源=宿主自家 @keyframes spin（animate-spin 的动画源）；旧自绘键帧与
 * reduced-motion 守卫退役；弧线走 ZU_ICONS.loaderCircle 注册表（工厂是全部线性图标唯一 <svg
 * 出口），05 分片只留 zuIcon 调用；svg 显式 display:block（v688 svg reset 教训）。 */
test('样式契约：宿主 spin 键帧、旧键帧与守卫零残留、loaderCircle 工厂注册', () => {
  assert.ok(SRC.indexOf('animation:spin 1s linear infinite') >= 0,
    '旋转动画应引用宿主 @keyframes spin（与参考件 animate-spin 同源）');
  assert.ok(SRC.indexOf('zuProjRunSpin') < 0, '旧自绘键帧 zuProjRunSpin 应零残留');
  assert.ok(SRC.indexOf('@media (prefers-reduced-motion') < 0,
    '不设守卫规则：宿主 animate-spin 无守卫，守卫会复现「圈停宿主转」异貌');
  const iconsSrc = fs.readFileSync(path.join(SRC_DIR, '00-ui-a-tokens-and-icons.js'), 'utf8');
  assert.ok(iconsSrc.indexOf("loaderCircle: '<path d=\"M21 12a9 9 0 1 1-6.219-8.56\" stroke-width=\"2\"/>'") >= 0,
    'ZU_ICONS 应注册 loaderCircle（宿主同款弧线，描边 2＝12px 实效 ≈1px 与宿主等重）');
  assert.ok(SRC.indexOf('zuIcon("loaderCircle", 12)') >= 0, '05 分片应经 zuIcon 工厂取弧线（唯一 <svg 出口）');
  assert.ok(SRC.indexOf('typeof zuIcon === "function"') >= 0, 'zuIcon 调用带沙箱守卫（pet-center 先例）');
  assert.ok(SRC.indexOf('<svg') < 0, '05 分片不得出现裸 <svg（inline-svg 棘轮契约）');
  assert.ok(SRC.indexOf('.zu-proj-run>svg{display:block;width:100%;height:100%}') >= 0,
    'svg 显式 display:block 定宽高（宿主 svg reset 不可依赖）');
  assert.ok(SRC.indexOf('var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))') >= 0,
    '颜色 Token 三级回退链保持');
  const ctx = boot([{ props: projectProps([TASK(act('running'))], false) }]);
  assert.ok(docCssOf(ctx.doc).indexOf('animation:spin 1s linear infinite') >= 0,
    '运行期样式表携带宿主 spin 动画');
  assert.ok(docCssOf(ctx.doc).indexOf('@keyframes') < 0, '样式表不再自带键帧定义');
});
function docCssOf(doc) { return doc.querySelector('style.zu-proj-run-style').textContent; }
