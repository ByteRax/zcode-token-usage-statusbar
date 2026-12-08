const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');

/* v534 明细表交互排序：原始精度比较、稳定次键、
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
const namesOf = (tip) => (tip.match(/zu-mr-name zu-model-fit" title="([^"]+)"/g) || []).map(r => (r.match(/title="([^"]+)"/) || [])[1]);   // v670 排行行
const headOf = (tip, cls) => (tip.match(new RegExp('<th class="' + cls + '"[^>]*>[^<]*')) || [''])[0];
const stEq = (st, want) => assert.equal(JSON.stringify(st), JSON.stringify(want));

test('v670 排行 + v534 §5 原始精度排序、稳定次键、缺失置末（升/降）', () => {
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

test('v670 费用关：行内费用段与费用排序选项整体不出现，生效态回默认', () => {
  const ctx = mkCtx({ state: { cost: 0 } });
  ctx.statSortSt.sess = { k: 'cost', dir: 'asc' };   // 费用关后残留态必须失效
  const tip = tipOf(ctx, baseData(), 'session');
  assert.doesNotMatch(tip, /<option value="cost"/, '无费用排序选项');
  assert.doesNotMatch(tip.replace(/<style>[\s\S]*?<\/style>/g, ''), /tip-fxq/, '无行内费用说明图标');
  assert.deepEqual(namesOf(tip), ['mmm-big', 'aaa-mid', 'zzz-small'], '费用残留态失效回 Token 默认');
});

test('v670 排序控件三态：切指标默认降序→方向切升序→切回 Token（下拉选中态同步）', () => {
  const ctx = mkCtx();
  const selOf = tip => (tip.match(/<select class="zu-mr-sort"[^>]*>([^]*?)<\/select>/) || [''])[1];
  const dirOf = tip => (tip.match(/<button type="button" class="zu-mr-dir"[^>]*>([↓↑])</) || [''])[1];
  let tip = tipOf(ctx, baseData(), 'session');
  assert.match(selOf(tip), /<option value="total" selected>/, '默认 Token');
  assert.equal(dirOf(tip), '↓', '默认降序');
  const req = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(selOf(tip), /<option value="requests" selected>/, 'requests 选中');
  assert.equal(dirOf(tip), '↓', '首次降序');
  assert.deepEqual(namesOf(tip), ['zzz-small', 'aaa-mid', 'mmm-big']);
  ctx.statSortSt.sess = { k: 'requests', dir: 'asc' };   // 方向按钮路径（statRankDoDir 同款落态）
  tip = tipOf(ctx, baseData(), 'session');
  assert.equal(dirOf(tip), '↑', '升序箭头');
  assert.deepEqual(namesOf(tip), ['mmm-big', 'aaa-mid', 'zzz-small']);
  ctx.statSortSt.sess = null;   // 第三次回默认（Token 降序）
  tip = tipOf(ctx, baseData(), 'session');
  assert.match(selOf(tip), /<option value="total" selected>/, 'Token 回默认');
  assert.equal(dirOf(tip), '↓');
  assert.deepEqual(namesOf(tip), ['mmm-big', 'aaa-mid', 'zzz-small']);
});
test('用户规格（2026-12-07）：「按用量排序」行删除——不再渲染 sortfiller；表头排序与工具注记不受影响', () => {
  const ctx = mkCtx();
  const req = { getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') };
  let tip = tipOf(ctx, baseData(), 'session');
  assert.doesNotMatch(tip, /data-zu-sortfiller|按用量排序/, '默认态不再渲染兜底文案');
  ctx.statSortCommit(req);
  tip = tipOf(ctx, baseData(), 'session');
  assert.doesNotMatch(tip, /data-zu-sortfiller|按 请求/, '排序后也不出状态文案');
  assert.deepEqual(namesOf(tip), ['zzz-small', 'aaa-mid', 'mmm-big'], '排序仍生效（行序变化）');
  /* v638：工具注记不受本改动影响；v711 §10.3：注记=活动摘要原子项，扩展区去重 */
  const dNote = baseData();
  dNote.session.tool_calls = 2;
  const tipNote = tipOf(ctx, dNote, 'session');
  assert.doesNotMatch(tipNote, /data-zu-sortfiller/, '有注记时也不出兜底文案');
  assert.match(tipNote, /<span class="zu-ins-mp">2 次工具</, '工具注记在活动摘要');
  assert.doesNotMatch(tipNote, /<div class="zu-ext-tl">工具调用</, '扩展区同义指标去重');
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

test('v670 排序原地重建：行容器原地刷新、展开态保持、排序点击不重建整卡', () => {
  const ctx = mkCtx();
  const d = baseData();
  d.session.models = Array.from({ length: 9 }, (_, i) => (
    { model: 'm-' + String(9 - i).padStart(2, '0'), requests: 1, total: 900 - i * 100, cost_usd: 0 }));
  tipOf(ctx, inVM(ctx, d), 'session');   // 构建 statSortCtx['sess']
  const body = { innerHTML: '' };
  ctx.tip = { querySelector: sel => (sel === '[data-zu-mr-rows="sess"]' ? body : null) };
  ctx.statRankExpand.sess = true;   // 预置展开态
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') });
  const rows = (body.innerHTML.match(/class="zu-mr-row/g) || []).length;
  assert.equal(rows, 9, '原地重建保持展开行数（不丢展开态、不重建整卡）');
  const names = (body.innerHTML.match(/title="(m-\d+)"/g) || []).map(x => x.slice(7, -1));
  assert.deepEqual(names, ['m-01', 'm-02', 'm-03', 'm-04', 'm-05', 'm-06', 'm-07', 'm-08', 'm-09'], 'requests 同值按名称次键升序');
  // 无行容器（收起态 tip 已关）时静默返回，状态仍落
  ctx.tip = { querySelector: () => null };
  ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? 'sess' : 'requests') });
  stEq(ctx.statSortSt.sess, { k: 'requests', dir: 'asc' }, '无容器时状态照常更新');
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

test('v670 归属键变化清理排行选中与展开态（不残留旧范围）', () => {
  const ctx = mkCtx();
  tipOf(ctx, baseData(), 'session');   // 先建 owner（首帧 owner 变化会整体复位，预置须在其后）
  ctx.statRankPick.sess = 'mmm-big';
  ctx.statRankExpand.sess = true;
  const dMany = baseData();
  dMany.session.models = sessModels().concat(Array.from({ length: 6 }, (_, i) => (
    { model: 'x-' + i, requests: 1, total: 50 - i })));   // 9 个模型：more 按钮在场，展开态才可观察
  let tip = tipOf(ctx, dMany, 'session');
  assert.match(tip, /aria-pressed="true"[^>]*data-zu-rank-pick="mmm-big"/, '选中态进渲染');
  assert.match(tip, /zu-mr-more[^>]*aria-expanded="true"/, '展开态进渲染');
  ctx.pickedSid = 's2';   // 归属键变化（statOwner=桥 pickedSid+会话起点，与生产同源）
  tip = tipOf(ctx, baseData(), 'session');   // pickedSid 已变 → owner 变化触发复位
  assert.equal(vm.runInContext('JSON.stringify(statRankPick)', ctx), '{}', '选中态随 owner 复位');
  assert.equal(vm.runInContext('JSON.stringify(statRankExpand)', ctx), '{}', '展开态随 owner 复位');
  assert.doesNotMatch(tip, /aria-pressed="true"/, '复位后无选中行');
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

test('用户规格（2026-12-07）：三卡、英文与注记在场时都不再渲染排序兜底文案', () => {
  for (const [variant, src] of [['turn', 'turn'], ['session', 'sess'], ['today', 'today']]) {
    const ctx = mkCtx();
    const d = baseData();
    d.last_turn.models = [
      { model: 'm-a', requests: 1, total: 1000, cost_usd: 0.2, avg_tps: 40 },
      { model: 'm-b', requests: 5, total: 200, cost_usd: 0.8, avg_tps: 80 },
    ];
    d.today.models = d.last_turn.models.map(m => ({ ...m }));
    const initial = tipOf(ctx, d, variant);
    assert.doesNotMatch(initial, /data-zu-sortfiller/, variant + ' 不再挂 sortfiller');
    assert.doesNotMatch(initial, /按用量排序/, variant + ' 不再渲染默认兜底文案');
    ctx.statSortCommit({ getAttribute: k => (k === 'data-zu-sortsrc' ? src : 'requests') });
    const after = tipOf(ctx, d, variant);
    assert.doesNotMatch(after, /按 请求/, variant + ' 排序后也不出状态文案');
    assert.match(after, /<option value="requests" selected>/, variant + ' 下拉选中态同步');
  }
  /* 英文文案同样删除 */
  const ctxEn = mkCtx({ en: true });
  assert.doesNotMatch(tipOf(ctxEn, baseData(), 'session'), /by usage/, '英文兜底文案同删');
  /* 注记在场（已迁扩展区）同样不出兜底文案 */
  const ctxNote = mkCtx();
  const dNote = baseData();
  dNote.last_turn.retries = 1;
  dNote.session.tool_calls = 2;
  dNote.today.tool_calls = 3;
  for (const variant of ['turn', 'session', 'today']) {
    assert.doesNotMatch(tipOf(ctxNote, dNote, variant), /data-zu-sortfiller/, variant + ' 注记在场也不出兜底文案');
  }
  assert.match(tipOf(ctxNote, dNote, 'session'), /<span class="zu-ins-mp">2 次工具</, '工具注记在活动摘要（v711 §10.3）');
});
