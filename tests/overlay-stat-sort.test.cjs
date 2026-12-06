const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');

/* v534 明细表交互排序（specs/stat-kpi-differentiation.md §5）：原始精度比较、稳定次键、
 * 缺失置末（升/降）、费用关无费用排序、全量先排序再切片、截断说明、aria-sort 三态、
 * 键盘与点击幂等、按「实例 × 数据源 × 范围键」隔离与复位、快照数组只读、
 * 排序结果按「数组引用+排序键」缓存（同帧重复渲染不重复排序）。 */

const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');

const RENDER_CTX = {
  state: { lang: 'zh', cost: 1, show: { turn: true, win: true, today: true, proj: true } },
  L: (zh) => zh, fmt: v => String(v || 0), countFmt: v => String(v || 0),
  sec: v => String(v || 0), secLong: v => String(v || 0), cachePct: () => '',
  shrink: false, liveStatsCur: null, bridge: { handle: null }, subRate: { rate: null, at: 0 },
  zuBarSpeedView: () => null, zuIcoThinking: () => '<svg/>',
  lastView: { last: { tps: 0 } }, speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
  FXQ_ICON: '<svg class="tip-fxq"></svg>',
  pickedSid: 's1',
};

const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');

/* 夹具在 VM realm 内重建（JSON.parse 产 VM 数组）：sort 计数补丁才能命中 statSorted
 * 的排序（宿主数组走宿主 Array.prototype，跨 realm 不可见） */
function inVM(ctx, data) {
  ctx.__json = JSON.stringify(data);
  return vm.runInContext('JSON.parse(__json)', ctx);
}

function mkCtx(patch) {
  const seed = Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, (patch && patch.state) || {}),
  });
  if (patch && patch.en) seed.L = (zh, en) => en;
  const ctx = vm.createContext(seed);
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers, ctx);
  /* 测试隔离：抹掉条面排序与费用图标内部的 .sort，排序计数只剩 statSorted 一处来源 */
  vm.runInContext('zuBarSortItems = function (rows) { return rows; }; fxqIcon = function () { return ""; };', ctx);
  if (patch && patch.ctx) patch.ctx(ctx);
  return ctx;
}

function sessModels() {
  return [
    { model: 'mmm-big', requests: 1, total: 2000000000, cost_usd: 2, avg_tps: 10 },
    { model: 'zzz-small', requests: 5, total: 99999, cost_usd: 1, avg_tps: 0 },
    { model: 'aaa-mid', requests: 3, total: 99999, cost_usd: 0, avg_tps: 50 },
  ];
}

function baseData(models) {
  return {
    session: {
      sid: 's1', turns: 3, total: 500, input: 400, output: 100, cache_read: 300, requests: 4,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200,
      models: models || sessModels(),
      tool_calls: 0, retries: 0, tool_errors: 0,
    },
    last: { tps: 0 },
    last_turn: {
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900,
      started: 1, ended: 2, avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      models: [{ model: 'glm-big', requests: 1, total: 1000 }],
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, requests: 5,
      turns: 2, sessions: 1, started: 1, last_at: 2,
      avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
      models: [{ model: 'glm-big', requests: 5, total: 4000 }],
    },
  };
}

function tipOf(ctx, data, variant) {
  const needle = 'zu-stat-tip--' + variant + '"';
  const tip = ctx.html(data).tips.filter(Boolean).find(t => t.includes(needle));
  assert.ok(tip, variant + ' renders');
  return noStyle(tip);
}

const rowsOf = (tip) => (tip.match(/<tr(?:\s[^>]*)?><td class="zu-c-name[^]*?<\/tr>/g) || []);
const namesOf = (tip) => rowsOf(tip).map(r => (r.match(/zu-model-fit[^>]*>(?:<div[^>]*>[^]*?<\/div>)?([a-z-]+)</) || [])[1]);
const headOf = (tip, cls) => (tip.match(new RegExp('<th class="' + cls + '"[^>]*>[^<]*')) || [''])[0];
const stEq = (st, want) => assert.equal(JSON.stringify(st), JSON.stringify(want));

test('v534 §5 原始精度排序、稳定次键、缺失置末（升/降）', () => {
  const ctx = mkCtx();
  let tip = tipOf(ctx, baseData(), 'session');
  /* 默认 Token 降序：原始精度 2000000000 > 99999；同值 99999 按名称次键 aaa-mid < zzz-small */
  assert.deepEqual(namesOf(tip), ['mmm-big', 'aaa-mid', 'zzz-small'], 'Token 降序 + 同值名称次键');
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'avg_tps') });
  tip = tipOf(ctx, baseData(), 'session');
  /* avg_tps=0 不可排（有限正数才可排）→ 缺失；缺失置末：50 > 10 > [0 缺, 0 缺] 按名称 */
  assert.deepEqual(namesOf(tip), ['aaa-mid', 'mmm-big', 'zzz-small'], 'avg_tps 降序缺失置末');
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'avg_tps') });
  tip = tipOf(ctx, baseData(), 'session');
  assert.deepEqual(namesOf(tip), ['mmm-big', 'aaa-mid', 'zzz-small'], 'avg_tps 升序缺失仍置末');
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') });
  tip = tipOf(ctx, baseData(), 'session');
  assert.deepEqual(namesOf(tip), ['zzz-small', 'aaa-mid', 'mmm-big'], 'requests 降序原始精度');
  /* cost 0 是有效值：aaa-mid(cost 0) 在升序居首 */
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'cost') });
  tip = tipOf(ctx, baseData(), 'session');
  assert.deepEqual(namesOf(tip), ['mmm-big', 'zzz-small', 'aaa-mid'], 'cost 降序 2>1>0');
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'cost') });
  tip = tipOf(ctx, baseData(), 'session');
  assert.deepEqual(namesOf(tip), ['aaa-mid', 'zzz-small', 'mmm-big'], 'cost 升序 0 有效居首');
});

test('v534 §5 费用关：费用列与费用排序整体不出现，生效态回默认', () => {
  const ctx = mkCtx({ state: { cost: 0 } });
  ctx.statSortSt.sess = { k: 'cost', dir: 'asc' };   // 费用关后残留态必须失效
  const tip = tipOf(ctx, baseData(), 'session');
  assert.doesNotMatch(tip, /zu-c-cost/, '费用列不出现');
  assert.doesNotMatch(tip, /data-zu-sort="cost"/, '无费用排序入口');
  assert.deepEqual(namesOf(tip), ['mmm-big', 'aaa-mid', 'zzz-small'], '费用残留态失效回 Token 默认');
});

test('v534 §5 aria-sort 三态循环：首次降序→再升序→第三次回默认（Token 恒承载默认态）', () => {
  const ctx = mkCtx();
  let tip = tipOf(ctx, baseData(), 'session');
  assert.match(headOf(tip, 'zu-c-tok'), /aria-sort="descending"/, '默认 Token 降序');
  assert.match(headOf(tip, 'zu-c-req'), /aria-sort="none"/);
  const req = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(headOf(tip, 'zu-c-req'), /aria-sort="descending"/, 'requests 首次降序');
  assert.match(headOf(tip, 'zu-c-tok'), /aria-sort="none"/, 'Token 让位');
  assert.match(headOf(tip, 'zu-c-req'), /请求次数 ↓$/, '箭头随态');
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(headOf(tip, 'zu-c-req'), /aria-sort="ascending"/);
  assert.match(headOf(tip, 'zu-c-req'), /请求次数 ↑$/);
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(headOf(tip, 'zu-c-req'), /aria-sort="none"/, '第三次回默认');
  assert.match(headOf(tip, 'zu-c-tok'), /aria-sort="descending"/, 'Token 回默认降序');
  assert.match(headOf(tip, 'zu-c-tok'), /Token 用量 ↓$/, '默认箭头文案与 v533 前一致');
});

test('v638 表头右侧兜底文案随排序态变化；sortfiller 恒在（工具注记迁扩展区不再挤占表头）', () => {
  const ctx = mkCtx();
  const req = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  let tip = tipOf(ctx, baseData(), 'session');
  assert.match(tip, /zu-pj-morder" data-zu-sortfiller="sess">按用量排序</, '默认态兜底文案不变且带 sortfiller 标记');
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(tip, /zu-pj-morder" data-zu-sortfiller="sess">按 请求 ↓</, '非默认态=按 {列} {↓}');
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(tip, /zu-pj-morder" data-zu-sortfiller="sess">按 请求 ↑</, '升序箭头');
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(tip, /zu-pj-morder" data-zu-sortfiller="sess">按用量排序</, '回默认恢复');
  /* v638：工具注记迁扩展区请求组，表头兜底文案与 sortfiller 恒在（旧「注记优先」语义退役） */
  const dNote = baseData();
  dNote.session.tool_calls = 2;
  ctx.statSortCommit(req);
  const tipNote = tipOf(ctx, dNote, 'session');
  assert.match(tipNote, /zu-pj-morder" data-zu-sortfiller="sess">按 请求 ↓</, '有注记时兜底文案与 sortfiller 仍在');
  assert.match(tipNote, /<span class="zu-ins-k">工具调用<\/span><span class="zu-ins-v" title="2">2</, '工具注记在扩展区请求组');
});

test('v534 §5 pointerdown 先行 + click 同列幂等吞掉；keydown Enter/Space 等价', () => {
  const ctx = mkCtx();
  const th = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  const ev = type => ({ type, target: { closest: () => th }, button: 0, stopPropagation() { }, preventDefault() { } });
  ctx.statSortActivate(ev('pointerdown'));
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'desc' });
  ctx.statSortActivate(ev('click'));
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'desc' }, '同列 click 3s 内吞掉');
  ctx.statSortCommit(th);
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'asc' }, 'commit 再升序');
  ctx.statSortKeydown({ key: 'Enter', target: { closest: () => th }, preventDefault() { }, stopPropagation() { } });
  assert.equal(ctx.statSortSt.sess, null, 'Enter 第三次回默认');
  ctx.statSortKeydown({ key: ' ', target: { closest: () => th }, preventDefault() { }, stopPropagation() { } });
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'desc' }, 'Space 与点击等价');
});

test('v534 §5 项目卡双 Tab 排序隔离；归属键变化整体复位', () => {
  const allProjects = () => ({
    projects_total: 7, projects_truncated: true, total: 100000,
    projects: [
      { name: 'p7', directory: '/d7', total: 1, requests: 60 },
      { name: 'p1', directory: '/d1', total: 2, requests: 50 },
      { name: 'p2', directory: '/d2', total: 3, requests: 40 },
      { name: 'p3', directory: '/d3', total: 4, requests: 30 },
      { name: 'p4', directory: '/d4', total: 5, requests: 20 },
      { name: 'p5', directory: '/d5', total: 6, requests: 10 },
      { name: 'p6', directory: '/d6', total: 7, requests: 5 },
    ],
  });
  const projCtx = () => mkCtx({ ctx: c => {
    c.projTipKey = ':1';
    c.state.data = { all_projects: allProjects() };
  } });
  /* 全部 Tab：截断说明注明排序范围（已加载 7 项 / 共 7 项——列表真值） */
  const c1 = projCtx();
  c1.projTipScope = 'all';
  let allTip = tipOf(c1, Object.assign(baseData(), { session: Object.assign(baseData().session, { project: { started: 1, total: 900, models: [] } }) }), 'project');
  assert.match(allTip, /已加载前 7 项（共 7 项）/, '截断注记含排序范围 N/M');
  /* 全部 Tab 项目明细按 requests 升序后再切片 5：全量排序生效（p6 requests=5 进首屏） */
  const c2 = projCtx();
  c2.projTipScope = 'all';
  c2.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'pj:all:proj' : 'requests') });
  allTip = tipOf(c2, Object.assign(baseData(), { session: Object.assign(baseData().session, { project: { started: 1, total: 900, models: [] } }) }), 'project');
  const projRows = (allTip.match(/<tr(?:\s[^>]*)?><td class="zu-c-name zu-pj-mname" title="\/d\d+"[^]*?<\/tr>/g) || [])
    .map(r => (r.match(/title="\/(d\d+)"/) || [])[1]);
  assert.deepEqual(projRows, ['d6', 'd5', 'd4', 'd3', 'd2'], '先全量升序再切前 5（p7 requests=60 置末不在首屏）');
  /* cur/all 数据源隔离：cur 态不受 all 态影响（先渲染一帧落归属键，再落排序态） */
  const c3 = projCtx();
  const c3d = Object.assign(baseData(), { session: Object.assign(baseData().session, { project: { started: 1, total: 900, models: [{ model: 'cm', requests: 1, total: 700 }] } }) });
  tipOf(c3, c3d, 'project');
  c3.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'pj:cur:models' : 'requests') });
  c3.projTipScope = 'all';
  tipOf(c3, c3d, 'project');
  assert.equal(c3.statSortSt['pj:all:proj'], undefined, 'all 表排序态独立');
  stEq(c3.statSortSt['pj:cur:models'], { k: 'requests', dir: 'desc' }, 'cur 态保留');
  /* 归属键变化（pickedSid 换会话）整体复位 */
  const c4 = projCtx();
  tipOf(c4, baseData(), 'session');
  c4.statSortSt.sess = { k: 'requests', dir: 'desc' };
  c4.statSortSt['pj:cur:models'] = { k: 'cost', dir: 'asc' };
  c4.pickedSid = 's2';
  tipOf(c4, baseData(), 'session');
  stEq(c4.statSortSt, {}, '归属键变化复位全部排序态');
});

test('v534-r2 F1：排序原地重建保留表体定位属性，排序后展开/收起行数正确', () => {
  const ctx = mkCtx();
  /* 12 模型项目卡（total 乱序给排序留空间）；tip/table 用 stub——重建串与属性因果都在断言里 */
  const models12 = Array.from({ length: 12 }, (_, i) => ({ model: 'pm-' + (11 - i), requests: 1, total: 100 + i }));
  ctx.projTipPj = { total: 1200, models: models12 };
  ctx.projTipKey = 'k1';
  ctx.projTipExpanded = false;
  let tblHtml = '<thead></thead><tbody data-zu-pj-rows><tr></tr></tbody>';
  const tbl = {
    querySelector(sel) {
      if (sel === 'tbody') return { getAttribute: k => (k === 'data-zu-pj-rows' && tblHtml.indexOf('data-zu-pj-rows') >= 0) ? '' : null };
      if (sel.indexOf('th[data-zu-sort=') === 0) return { focus() { } };
      return null;
    },
    set innerHTML(v) { tblHtml = v; },
    get innerHTML() { return tblHtml; },
  };
  ctx.tip = { querySelector: sel => (sel.indexOf('th[data-zu-sortsrc=') === 0) ? { closest: () => tbl } : null };
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'pj:cur:models' : 'requests') });
  assert.ok(tblHtml.indexOf('<tbody data-zu-pj-rows>') >= 0, '重建 tbody 保留 data-zu-pj-rows（F1 主断言）');
  assert.ok(tblHtml.indexOf('data-zu-pj-projects') < 0, '不串另一个表的属性');
  /* 属性在 → projTipApplyModels 找得到表体：排序后展开 12 行 / 收起 6 行；
   * 若属性丢失（回归 F1 原始缺陷），root.querySelector 返回 null、行数不变 → 红 */
  let rowsHtml = '';
  ctx.fitModelNames = () => { };   // 切片不含 02 分片的 fitModelNames，apply 内直呼需桩
  ctx.tipFor = null;               // 同理：tipFor 声明在 08 分片（apply 尾部 grow-up 分支）
  const rowsEl = { set innerHTML(v) { rowsHtml = v; } };
  const root = { querySelector: sel => (sel === '[data-zu-pj-rows]' && tblHtml.indexOf('data-zu-pj-rows') >= 0) ? rowsEl : null };
  const btn = { getAttribute: () => 'k1', closest: () => root, setAttribute() { }, set innerHTML(v) { void v; } };
  assert.equal(ctx.projTipApplyModels(btn, true), true);
  assert.equal((rowsHtml.match(/<tr(?:\s[^>]*)?>/g) || []).length, 12, '排序后展开=全量 12 行');
  ctx.projTipApplyModels(btn, false);
  assert.equal((rowsHtml.match(/<tr(?:\s[^>]*)?>/g) || []).length, 6, '排序后收起=前 6 行');
  assert.deepEqual((rowsHtml.match(/title="pm-\d+"/g) || []).map(v => v.slice(7, -1)).slice(0, 2), ['pm-0', 'pm-1'], '行序=排序态（requests 同值名称次键）');
});

test('v534-r2 F2：右/中键 pointerdown 不翻转也不拦默认', () => {
  const ctx = mkCtx();
  const th = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  let pd = 0, sp = 0;
  ctx.statSortActivate({ type: 'pointerdown', button: 2, target: { closest: () => th }, stopPropagation() { sp++; }, preventDefault() { pd++; } });
  assert.equal(pd, 0, '右键不 preventDefault（上下文菜单照常）');
  assert.equal(sp, 0, '右键不 stopPropagation');
  assert.equal(ctx.statSortSt.sess, undefined, '右键不翻转排序');
  ctx.statSortActivate({ type: 'pointerdown', button: 1, target: { closest: () => th }, stopPropagation() { }, preventDefault() { } });
  assert.equal(ctx.statSortSt.sess, undefined, '中键同样不翻转');
  /* 主键照常 */
  ctx.statSortActivate({ type: 'pointerdown', button: 0, target: { closest: () => th }, stopPropagation() { }, preventDefault() { } });
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'desc' }, '主键 pointerdown 照常提交');
});

test('v534-r2 A10-F2：长按（>3s）后释放不二次翻转（一次性 id 标记，不设时限）', () => {
  const ctx = mkCtx();
  const th = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  const ev = t => ({ type: t, button: 0, target: { closest: () => th }, stopPropagation() { }, preventDefault() { } });
  ctx.statSortActivate(ev('pointerdown'));
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'desc' }, '按下即提交');
  /* 假计时：把 VM 的 Date.now 拨快 4s 再释放（旧 3s 时间窗会二次翻转 → 此断言钉住回归） */
  vm.runInContext('var __realNow = Date.now; Date.now = function () { return __realNow() + 4000; };', ctx);
  ctx.statSortActivate(ev('click'));
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'desc' }, '长按 >3s 释放的 click 只吞不翻转');
  vm.runInContext('Date.now = __realNow;', ctx);
  /* 标记一次性：下一次同列 click（新按下后的释放）正常走 pointerdown 提交 + click 吞掉 */
  ctx.statSortActivate(ev('pointerdown'));
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'asc' }, '再次按下正常翻转到升序');
  ctx.statSortActivate(ev('click'));
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'asc' }, '后续 click 照常吞掉');
});

test('v534-r2 F3：费用关清扫费用排序态，重开费用首击=首次激活降序', () => {
  const ctx = mkCtx();
  tipOf(ctx, baseData(), 'session');   // 先渲染一帧落归属键
  ctx.statSortSt.sess = { k: 'cost', dir: 'asc' };
  ctx.state.cost = 0;
  tipOf(ctx, baseData(), 'session');
  assert.equal(ctx.statSortSt.sess, undefined, '费用关闭期间 cost 排序态复位为默认');
  ctx.state.cost = 1;
  tipOf(ctx, baseData(), 'session');
  const thc = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'cost') };
  ctx.statSortCommit(thc);
  stEq(ctx.statSortSt.sess, { k: 'cost', dir: 'desc' }, '重开费用首击=首次激活降序（不直接变升序）');
});

test('v534 §5 排序只动副本：冻结快照数组不被改写', () => {
  const ctx = mkCtx();
  const frozen = Object.freeze([
    { model: 'b-small', requests: 1, total: 5 },
    { model: 'a-big', requests: 2, total: 999 },
  ]);
  const d = baseData(frozen);
  tipOf(ctx, d, 'session');
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') });
  tipOf(ctx, baseData(frozen), 'session');
  assert.deepEqual(frozen.map(m => m.model), ['b-small', 'a-big'], '原数组顺序不变');
});

test('v534 §5 排序缓存：同帧重复渲染不重复排序（计数断言），新帧换引用才重排', () => {
  const ctx = mkCtx();
  vm.runInContext('var __sorts = 0; var __os = Array.prototype.sort; Array.prototype.sort = function (c) { __sorts++; return __os.call(this, c); };', ctx);
  const d1 = inVM(ctx, baseData());   // VM realm 数组：sort 补丁可见
  tipOf(ctx, d1, 'session');
  const n1 = ctx.__sorts;
  assert.ok(n1 >= 1, '首帧对模型表排序');
  const outA = ctx.statSortCache.sess.out;
  tipOf(ctx, d1, 'session');   // 同一帧（同数组引用）重复渲染
  assert.equal(ctx.__sorts - n1, 0, '同帧重复渲染命中缓存不重排');
  assert.equal(ctx.statSortCache.sess.out, outA, '缓存命中同一结果引用');
  tipOf(ctx, inVM(ctx, baseData()), 'session');   // 新帧新引用
  assert.equal(ctx.__sorts - n1, 3, '新帧换了数组引用才重排（本轮/会话/今日三表各一次）');
});

test('表头排序原地刷新右侧兜底文案（空闲态三卡不靠整帧重建；注记在场时照常刷新）', () => {
  /* 本轮 / 会话累计 / 今日合计三张卡均验证：首次渲染挂 data-zu-sortfiller，
   * 空闲态点击表头（仅走 statSortCommit → statSortApply，不再调 html(data)）同步刷新右侧文案 */
  for (const [variant, src] of [['turn', 'turn'], ['session', 'sess'], ['today', 'today']]) {
    const ctx = mkCtx();
    const d = baseData();
    d.last_turn.models = [
      { model: 'm-a', requests: 1, total: 1000, cost_usd: 0.2, avg_tps: 40 },
      { model: 'm-b', requests: 5, total: 200, cost_usd: 0.8, avg_tps: 80 },
    ];
    d.today.models = d.last_turn.models.map(m => ({ ...m }));
    const initial = tipOf(ctx, d, variant);
    assert.match(initial, new RegExp('zu-pj-morder" data-zu-sortfiller="' + src + '">按用量排序<'), variant + ' 初始渲染带 sortfiller');
    let tblHtml = '<thead></thead><tbody></tbody>';
    const tbl = {
      querySelector() { return null; },
      set innerHTML(v) { tblHtml = v; },
      get innerHTML() { return tblHtml; },
    };
    const filler = { innerHTML: '按用量排序' };
    ctx.tip = {
      querySelector(sel) {
        if (sel === 'th[data-zu-sortsrc="' + src + '"]') return { closest: () => tbl };
        if (sel === '[data-zu-sortfiller="' + src + '"]') return filler;
        return null;
      },
    };
    const reqTh = { getAttribute: k => (k === 'data-zu-sortsrc' ? src : 'requests') };
    ctx.statSortCommit(reqTh);
    assert.equal(filler.innerHTML, '按 请求 ↓', variant + ' 降序原地刷新');
    ctx.statSortCommit(reqTh);
    assert.equal(filler.innerHTML, '按 请求 ↑', variant + ' 升序原地刷新');
    ctx.statSortCommit(reqTh);
    assert.equal(filler.innerHTML, '按用量排序', variant + ' 第三次回默认原地恢复');
  }
  /* 英文文案同样同步 */
  const ctxEn = mkCtx({ en: true });
  tipOf(ctxEn, baseData(), 'session');
  const fillerEn = { innerHTML: 'by usage' };
  const tblEn = { querySelector() { return null; }, innerHTML: '' };
  ctxEn.tip = {
    querySelector(sel) {
      if (sel === 'th[data-zu-sortsrc="sess"]') return { closest: () => tblEn };
      if (sel === '[data-zu-sortfiller="sess"]') return fillerEn;
      return null;
    },
  };
  ctxEn.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') });
  assert.equal(fillerEn.innerHTML, 'by Requests ↓', '英文原地刷新');
  /* v638：工具注记迁扩展区后 sortfiller 恒在——注记在场时排序照常原地刷新兜底文案 */
  const ctxNote = mkCtx();
  const dNote = baseData();
  dNote.last_turn.retries = 1;
  dNote.session.tool_calls = 2;
  dNote.today.tool_calls = 3;
  const srcOf = { turn: 'turn', session: 'sess', today: 'today' };
  for (const variant of ['turn', 'session', 'today']) {
    const html = tipOf(ctxNote, dNote, variant);
    assert.match(html, /data-zu-sortfiller/, variant + ' sortfiller 恒在（注记已迁扩展区）');
    assert.match(html, new RegExp('zu-pj-morder" data-zu-sortfiller="' + srcOf[variant] + '">按用量排序<'), variant + ' 兜底文案默认态');
  }
  assert.match(tipOf(ctxNote, dNote, 'session'), /<span class="zu-ins-k">工具调用<\/span><span class="zu-ins-v" title="2">2</, '工具注记在扩展区请求组');
  const fillerNote = { innerHTML: '按用量排序' };
  const tblNote = { querySelector() { return null; }, innerHTML: '' };
  ctxNote.tip = {
    querySelector(sel) {
      if (sel === 'th[data-zu-sortsrc="sess"]') return { closest: () => tblNote };
      if (sel === '[data-zu-sortfiller="sess"]') return fillerNote;
      return null;
    },
  };
  ctxNote.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') });
  assert.equal(fillerNote.innerHTML, '按 请求 ↓', '注记在场时原地刷新照常（不再被注记压制）');
});
