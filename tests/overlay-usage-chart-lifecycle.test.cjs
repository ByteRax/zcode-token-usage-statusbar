'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(kind = 'project') {
  const source = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  const start = source.indexOf('    var statChartState = null');
  const end = source.indexOf('    /* ---------- v202 预估费用', start);
  assert.ok(start >= 0 && end > start);
  const requests = [], forgotten = [], opened = [], timers = [];
  const host = { kind, innerHTML: '', members: new Set(), getAttribute() { return this.kind; },
    querySelector() { return null; }, contains(el) { return this.members.has(el); } };
  Object.defineProperty(host, 'textContent', { get() { return this.innerHTML; }, set(value) { this.innerHTML = value; } });
  const ctx = vm.createContext({
    window: { __zusagePluginState: { usageChart: true } }, mobileMode: false,
    document: { activeElement: null },
    /* v670：图表挂载/渲染会读排行选中态做播种——切片不含排行状态区，桩空对象 */
    statRankPick: {}, projTipModelsSrc: 'pj:cur:models',
    statRankSrcOfKind(kind) { return kind === 'project' ? 'pj:cur:models' : (kind === 'session' ? 'sess' : kind); },
    state: { cost: true }, projTipScope: 'cur', statDetailData: { turn: { sessionId: 's1', turnId: 't1' }, session: { sessionId: 's1' }, project: { sessionId: 's1', projectId: 'p1', directory: '/project' } },
    raw: { sid: 's1', workspacePath: '/project' }, remote: false,
    statDetailScopeNow() { return ctx.raw; }, statDetailRemoteNow() { return ctx.remote; },
    L(zh) { return zh; }, ttEsc(s) { return s; }, fmtMoney: String, fmt: String, countFmt: String, sec: String,
    tip: { style: { display: 'block' }, isConnected: true, querySelector(selector) { return selector === '[data-zu-chart-bucket-select]' ? { value: '1000' } : host; } },
    pluginRequest(action, payload, cb) { requests.push({ action, payload, cb }); return 'r' + requests.length; },
    forgetPluginRequest(id) { forgotten.push(id); },
    setTimeout(fn, ms) { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimeout(timer) { timer.cleared = true; },
    statDetailOpen(kind, button, view, filter) { opened.push({ kind, view, filter }); },
    zuChartMarkup(items, opts) { return 'rendered:' + items.length + (opts.cost ? '' : ':no-cost'); },
    zuChartHitTest(items, opts, width, x) { return x === 100 ? { startMs: 1000, endMs: 2000 } : null; },
    zuChartTimeLabel(ms) { return String(ms); },
    zuChartTooltip(grouped, bin) { return 'bucket:' + bin.startMs; }, stale() { return false; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-core.js'), 'utf8'), ctx);
  vm.runInContext(source.slice(start, end), ctx);
  return { ctx, host, requests, forgotten, opened, timers };
}

function reply(req, scopeKey, count = 1) {
  req.cb({ ok: true, view: 'chart', scopeKey, items: Array(count).fill({ costEstUsd: 0, costUnits: '0' }), meta: { costAvailable: true } });
}

/* v641（D04）：点击先选中（桶/组），显式 chips「查看请求」才下钻——测试统一走这条链 */
function drillPicked(ctx) {
  const drillBtn = { disabled: false };
  ctx.statChartActivate({ type: 'click', target: { closest: sel => sel === 'button[data-zu-chart-drill]' ? drillBtn : null },
    preventDefault() {}, stopPropagation() {} });
}

function followRender(ctx) {
  const source = fs.readFileSync(path.join(__dirname, '../src/overlay/08-instance-bridge-and-subrate.js'), 'utf8');
  const render = source.indexOf('    function render(d) {');
  const start = source.indexOf('      if (tipFor) {', render);
  const end = source.indexOf('      subPopFollowPush(view);', start);
  assert.ok(render >= 0 && start > render && end > start);
  vm.runInContext('(function () {\n' + source.slice(start, end) + '\n})()', ctx);
}

test('v674.2 数据落地侧行→图播种：明细点行后图表首开，活选中按名解析进 picked（变异锁）', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statRankPick.sess = 'mmm-big';   // 明细视图先行点行（此时 statChartState 为空，sync 早退）
  ctx.statChartMount();
  assert.equal(requests.length, 1);
  /* 数据落地：真实 parts（modelId=mmm-big）→ grouped 组键=JSON(["mmm-big"]) */
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1',
    items: [{ modelId: 'mmm-big', bucketStartMs: 1000, bucketEndMs: 2000, costEstUsd: 0, costUnits: '0' }],
    meta: { costAvailable: true } });
  assert.equal(ctx.statChartState && ctx.statChartState.picked && ctx.statChartState.picked.groupKey,
    '["mmm-big"]', '行选中经落地播种进 picked（组键空间）；M-1 播种块删除即红');
  assert.equal(ctx.statChartState.options.highlight, '["mmm-big"]');
  /* 行取消走生产路径（statRankDoPick → statRankChartSync 清 picked）→ 渲染期不再播种复活 */
  delete ctx.statRankPick.sess;
  ctx.statRankChartSync('sess');
  assert.equal(ctx.statChartState.picked && ctx.statChartState.picked.groupKey, undefined, '取消后不复活');
  ctx.statChartRender();
  assert.equal(ctx.statChartState.picked && ctx.statChartState.picked.groupKey, undefined, '渲染期不复活');
});

test('图表分片只在趋势/排行视图进 DOM，重绘同范围不重复查询（v638 T22）', () => {
  const { ctx, host, requests } = fixture();
  /* v638：statChartShell 退役——明细视图无 .zu-chart-section → mount 零查询 */
  ctx.tip.querySelector = () => null;
  ctx.statChartMount();
  assert.equal(requests.length, 0, '明细视图零图表查询（首开零 spawn）');
  ctx.tip.querySelector = function (selector) { return selector === '[data-zu-chart-bucket-select]' ? { value: '1000' } : host; };
  ctx.statChartMount();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].action, 'usage-detail-chart');
  assert.equal(requests[0].payload.scope.projectId, 'p1');
  reply(requests[0], 'local:project:/project');
  assert.match(host.innerHTML, /rendered:1$/);
  ctx.state.cost = false;
  ctx.statChartMount();
  assert.equal(requests.length, 1);
  assert.match(host.innerHTML, /rendered:1:no-cost$/);
});

test('时段下钻使用真实桶边界并钉住本轮身份', () => {
  const { ctx, requests, opened } = fixture('turn');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:turn:s1',
    meta: { turnId: 't1', windowStartMs: 1200, windowEndMs: 1800 },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', requests: 1, total: 10 }] });
  const button = { disabled: false, getAttribute() { return null; }, hasAttribute(name) { return name === 'data-zu-chart-bucket'; } };
  /* v641：closest 桩按子串命中（激活处用合并选择器取按钮；选中 chips 选择器不命中本按钮） */
  ctx.statChartActivate({ type: 'click', target: { closest(selector) { return selector.indexOf('data-zu-chart-bucket]') >= 0 ? button : null; } }, preventDefault() {}, stopPropagation() {} });
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, 'turn');
  assert.deepEqual({ ...opened[0].filter }, { fromMs: 1200, toMs: 1800, turnId: 't1' });
});

test('点击画布经实际坐标命中时段并保留真实轮次', () => {
  const { ctx, requests, opened } = fixture('turn');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:turn:s1',
    meta: { turnId: 't1', windowStartMs: 1200, windowEndMs: 1800 }, items: [{ bucketStartMs: 1000 }] });
  const canvas = { width: 400, getBoundingClientRect() { return { left: 50, width: 200 }; } };
  /* v640：绘制/命中统一 CSS 逻辑像素——命中 x = clientX - rect.left（不再乘 device 尺寸比） */
  const event = { type: 'pointerdown', button: 0, clientX: 150,
    target: { closest(sel) { return sel === 'canvas.zu-chart-svg' ? canvas : null; } }, preventDefault() {}, stopPropagation() {} };
  ctx.statChartActivate(event);
  /* v641：点击先选桶（不直接下钻），chips「查看请求」按选中区间+轮身份组合筛选 */
  assert.equal(ctx.statChartState.picked && ctx.statChartState.picked.bucketStartMs, 1000, '点击选中时段');
  assert.equal(opened.length, 0, '选中本身不下钻');
  drillPicked(ctx);
  assert.equal(opened.length, 1);
  assert.deepEqual({ ...opened[0].filter }, { fromMs: 1200, toMs: 1800, turnId: 't1' });
});

test('受限时段禁用下钻，切换到可筛选时段后按钮恢复', () => {
  const { ctx, host, requests, opened } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', coverage: { firstMs: 1.25 },
    meta: { windowStartMs: 0, windowEndMs: 7200000 }, items: [
      { bucketStartMs: 0, bucketEndMs: 3600000, bucketClipped: true, bucketDrillable: false, modelId: 'm', requests: 1, total: 10 },
      { bucketStartMs: 3600000, bucketEndMs: 7200000, bucketDrillable: true, modelId: 'm', requests: 1, total: 10 }
    ] });
  const bins = ctx.statChartState.grouped.bins;
  ctx.statChartOpenBucket(bins[0], {});
  assert.equal(opened.length, 0, '截断桶不打开请求');
  const detail = {}, button = { disabled: false };
  host.querySelector = sel => sel === '.zu-chart-bucket-detail' ? detail : sel === 'button[data-zu-chart-bucket]' ? button : null;
  const select = { value: '0', matches: sel => sel === 'select[data-zu-chart-bucket-select]' };
  ctx.statChartBucketInfo({ target: select });
  assert.equal(button.disabled, true);
  assert.equal(detail.innerHTML, 'bucket:0', '禁用下钻时仍可读取时段数值');
  select.value = '3600000';
  ctx.statChartBucketInfo({ target: select });
  assert.equal(button.disabled, false);
  ctx.statChartOpenBucket(bins[1], button);
  assert.deepEqual({ ...opened[0].filter }, { fromMs: 3600000, toMs: 7200000 });
});

test('排行下钻向下取整并拒绝无法表达的亚毫秒起点', () => {
  for (const [first, expected] of [[1000.75, 1000], [0.75, null]]) {
    const { ctx, requests, opened } = fixture('session');
    ctx.statChartMount();
    requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', coverage: { firstMs: first },
      meta: { windowStartMs: 0, windowEndMs: 4000 },
      items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', requests: 1, total: 10 }] });
    const button = { disabled: false, getAttribute: name => name === 'data-zu-chart-pick' ? '["m"]' : null, hasAttribute: () => false };
    ctx.statChartActivate({ type: 'click', target: { closest: sel => sel.startsWith('button[data-zu-chart-metric]') ? button : null },
      preventDefault() {}, stopPropagation() {} });
    assert.equal(ctx.statChartState.picked && ctx.statChartState.picked.groupKey, '["m"]', '点击排行先选组');
    assert.equal(opened.length, 0, '选中不下钻');
    drillPicked(ctx);
    assert.equal(opened.length, expected === null ? 0 : 1, expected === null ? '亚毫秒起点拒绝下钻' : '显式下钻按取整起点');
    if (expected !== null) assert.equal(opened[0].filter.fromMs, expected);
  }
});

test('超出时间上界的回包清除旧图表，旧主桥超界帧也不开放下钻', () => {
  for (const invalid of [
    { ok: false, meta: { chartTimeUnavailable: true } },
    { ok: true, items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm' }],
      coverage: { firstMs: 1000 }, meta: { windowEndMs: 32503680000000 } }
  ]) {
    const { ctx, host, requests, opened } = fixture('session');
    ctx.statDetailData.session.chartStamp = 'a';
    ctx.statChartMount();
    requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', coverage: { firstMs: 1000 },
      meta: { windowStartMs: 0, windowEndMs: 4000 },
      items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', requests: 1, total: 10 }] });
    const focus = {}; host.members.add(focus); ctx.document.activeElement = focus;
    ctx.statChartState.lastStarted = Date.now() - 6000;
    ctx.statDetailData.session.chartStamp = 'b';
    ctx.statChartMount();
    requests[1].cb({ view: 'chart', scopeKey: 'local:session:s1', ...invalid });
    assert.equal(ctx.statChartState.data, null);
    assert.equal(ctx.statChartState.pendingData, null);
    assert.match(host.innerHTML, /图表时间超出支持范围/);
    assert.equal(opened.length, 0);
  }
});

test('上界内可下钻；超界时段与窗口不能触发请求', () => {
  const { ctx, requests, opened } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', coverage: { firstMs: 1000 },
    meta: { windowStartMs: 0, windowEndMs: 32503679999999 },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', requests: 1, total: 10 }] });
  const button = { disabled: false, getAttribute: name => name === 'data-zu-chart-pick' ? '["m"]' : null, hasAttribute: () => false };
  ctx.statChartActivate({ type: 'click', target: { closest: sel => sel.startsWith('button[data-zu-chart-metric]') ? button : null },
    preventDefault() {}, stopPropagation() {} });
  drillPicked(ctx);
  assert.equal(opened[0].filter.toMs, 32503679999999);
  ctx.statChartState.data.meta.windowEndMs = 32503680000000;
  ctx.statChartOpenBucket({ startMs: 1000, endMs: 2000 }, button);
  ctx.statChartOpenBucket({ startMs: 1000, endMs: 32503680000000 }, button);
  ctx.statChartActivate({ type: 'click', target: { closest: sel => sel.startsWith('button[data-zu-chart-metric]') ? button : null },
    preventDefault() {}, stopPropagation() {} });
  /* v641：第二次点击=取消同组选中，不产生新的下钻 */
  assert.equal(ctx.statChartState.picked && ctx.statChartState.picked.groupKey, undefined, '重复点击取消选中');
  assert.equal(opened.length, 1);
});

test('超时结束等待并丢弃迟到回包，关闭时清理计时器', () => {
  const { ctx, host, requests, forgotten, timers } = fixture();
  ctx.statChartMount();
  timers[0].fn();
  assert.match(host.innerHTML, /图表查询超时/);
  assert.deepEqual(forgotten, ['r1']);
  ctx.statChartClose();
  reply(requests[0], 'local:project:/project');
  assert.match(host.innerHTML, /图表查询超时/);
  ctx.statChartMount();
  ctx.statChartClose();
  assert.equal(timers[1].cleared, false, '关闭时保留在途槽，直到查询结算');
  reply(requests[1], 'local:project:/project');
  assert.equal(timers[1].cleared, true);
});

test('项目切换和关闭后忽略迟到回包', () => {
  const { ctx, host, requests, forgotten } = fixture();
  ctx.statChartMount();
  ctx.projTipScope = 'all';
  ctx.statChartMount();
  assert.deepEqual(forgotten, []);
  assert.equal(requests.length, 1, '原范围尚未结算时新范围不并发查询');
  assert.match(host.innerHTML, /正在加载/);
  reply(requests[0], 'local:project:/project');
  assert.equal(requests[1].payload.scope.kind, 'all_projects');
  assert.doesNotMatch(host.innerHTML, /rendered/);
  reply(requests[1], 'local:all_projects:');
  assert.match(host.innerHTML, /rendered:1$/);
  ctx.statChartClose();
  reply(requests[1], 'local:all_projects:', 2);
  assert.match(host.innerHTML, /rendered:1$/);
});

test('切换会话或变为远端时不接受旧会话回包', () => {
  const { ctx, host, requests } = fixture('turn');
  ctx.statChartMount();
  ctx.raw = { sid: 's2', workspacePath: '/project' };
  reply(requests[0], 'local:turn:s1');
  assert.doesNotMatch(host.innerHTML, /rendered/);
  ctx.statChartMount();
  assert.match(host.textContent, /范围不可用/);
  ctx.statDetailData.turn.sessionId = 's2';
  ctx.statChartMount();
  assert.equal(requests.length, 2);
  ctx.remote = true;
  reply(requests[1], 'local:turn:s2');
  assert.doesNotMatch(host.innerHTML, /rendered/);
  ctx.remote = false;
  ctx.statChartMount();
  assert.equal(requests.length, 3);
});

test('已渲染的本地图表切远端时立即清空', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  reply(requests[0], 'local:session:s1');
  assert.match(host.innerHTML, /rendered:1$/);
  ctx.remote = true;
  ctx.statChartMount();
  assert.match(host.textContent, /远程会话暂不支持/);
});

test('费用对账失败时禁用费用并提示，开关关闭后连提示也隐藏', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', asOfMs: 3000,
    warnings: ['cost_fuzzy'], items: [{}], meta: { costAvailable: false, costReason: 'cost_mismatch', windowStartMs: 1000, windowEndMs: 2000 } });
  assert.match(host.innerHTML, /费用无法与统计口径对账/);
  assert.doesNotMatch(host.innerHTML, /近似估价/);
  assert.match(host.innerHTML, /取数时间 3000/);
  assert.match(host.innerHTML, /图表范围 1000 — 2000/);
  assert.match(host.innerHTML, /rendered:1:no-cost$/);
  ctx.statChartState.options.metric = 'cost';
  ctx.state.cost = false;
  ctx.statChartMount();
  assert.equal(ctx.statChartState.options.metric, 'tokens');
  assert.doesNotMatch(host.innerHTML, /费用|估价/);
});

test('旧数据缺少费用单位时关闭费用，关闭开关后也不展示单位或提示', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', items: [{ costEstUsd: 1 }],
    meta: { costAvailable: true } });
  assert.match(host.innerHTML, /费用数据不完整/);
  assert.match(host.innerHTML, /rendered:1:no-cost$/);
  assert.doesNotMatch(host.innerHTML, /costUnits/);
  ctx.state.cost = false;
  ctx.statChartMount();
  assert.doesNotMatch(host.innerHTML, /费用|costUnits/);
});

test('无固定起点的范围以实际首条记录展示图表范围', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', asOfMs: 3000,
    items: [{}], coverage: { firstMs: 1200, lastMs: 1900 },
    meta: { costAvailable: true, windowStartMs: 0, windowEndMs: 2000 } });
  assert.match(host.innerHTML, /图表范围 1200 — 2000/);
});

test('慢查询中快照多次变化只保留一条在途，结算后限频补发一次', () => {
  const { ctx, host, requests, forgotten, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a';
  ctx.statChartMount();
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartMount();
  ctx.statDetailData.session.chartStamp = 'c';
  ctx.statChartMount();
  assert.deepEqual(forgotten, []);
  assert.equal(requests.length, 1);
  reply(requests[0], 'local:session:s1', 2);
  assert.equal(ctx.statChartState.data, null);
  timers[1].fn();
  assert.equal(requests.length, 2);
  reply(requests[1], 'local:session:s1');
  assert.match(host.innerHTML, /rendered:1$/);
  ctx.statDetailData.session.chartStamp = 'd';
  ctx.statChartMount();
  assert.match(host.innerHTML, /数据已更新，正在刷新图表/);
  timers[3].fn();
  assert.equal(requests.length, 3);
  reply(requests[2], 'local:session:s1', 2);
  assert.doesNotMatch(host.innerHTML, /数据已更新/);
  assert.match(host.innerHTML, /rendered:2$/);
});

test('同目录变更 projectId 时丢弃上一个项目的在途结果', () => {
  const { ctx, requests, forgotten } = fixture('project');
  ctx.statChartMount();
  ctx.statDetailData.project.projectId = 'p2';
  ctx.statChartMount();
  assert.deepEqual(forgotten, []);
  assert.equal(requests.length, 1);
  reply(requests[0], 'local:project:/project', 2);
  assert.equal(requests[1].payload.scope.projectId, 'p2');
  assert.equal(ctx.statChartState.data, null);
  reply(requests[1], 'local:project:/project');
  assert.equal(ctx.statChartState.data.items.length, 1);
});

test('跨范围快速切换和关闭重开共享一个在途槽，旧回包只释放槽', () => {
  const { ctx, host, requests, forgotten, timers } = fixture('project');
  ctx.statChartMount();
  ctx.statDetailData.project.projectId = 'p2';
  ctx.statChartMount();
  ctx.statChartClose();
  ctx.statDetailData.project.projectId = 'p3';
  ctx.statChartMount();
  assert.equal(requests.length, 1);
  assert.deepEqual(forgotten, []);
  assert.match(host.innerHTML, /正在加载/);
  reply(requests[0], 'local:project:/project', 3);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].payload.scope.projectId, 'p3');
  assert.equal(timers[0].cleared, true);
  assert.doesNotMatch(host.innerHTML, /rendered:3/);
  reply(requests[1], 'local:project:/project', 1);
  assert.match(host.innerHTML, /rendered:1/);
});

test('旧范围超时才释放在途槽，新范围仍可查询且迟到旧回包无效', () => {
  const { ctx, requests, forgotten, timers } = fixture('project');
  ctx.statChartMount();
  ctx.statDetailData.project.projectId = 'p2';
  ctx.statChartMount();
  assert.equal(requests.length, 1);
  timers[0].fn();
  assert.deepEqual(forgotten, ['r1']);
  assert.equal(requests.length, 2);
  reply(requests[0], 'local:project:/project', 3);
  assert.equal(ctx.statChartState.data, null);
  reply(requests[1], 'local:project:/project');
  assert.equal(ctx.statChartState.data.items.length, 1);
});

test('指针和时段选择可查看相同时间桶，离开画布清除悬停提示', () => {
  const { ctx, host, requests } = fixture('session');
  const bubble = { hidden: true, style: {}, offsetWidth: 80, innerHTML: '' };
  const detail = { hidden: true, innerHTML: '' };
  host.querySelector = selector => selector === '.zu-chart-tooltip' ? bubble : selector === '.zu-chart-bucket-detail' ? detail : null;
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: true },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', total: 10, requests: 1 }] });
  const canvas = { width: 400, getBoundingClientRect() { return { left: 50, width: 200 }; } };
  const target = { closest(selector) { return selector === 'canvas.zu-chart-svg' ? canvas : null; } };
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150 });
  assert.equal(bubble.innerHTML, 'bucket:1000');
  assert.equal(bubble.hidden, false);
  ctx.statChartPointer({ type: 'pointerout', target });
  assert.equal(bubble.hidden, true);
  ctx.statChartBucketInfo({ target: { value: '1000', matches: sel => sel === 'select[data-zu-chart-bucket-select]' } });
  assert.equal(detail.innerHTML, 'bucket:1000');
  assert.equal(detail.hidden, false);
});

test('排行高亮变化时同步已展开时段明细并收起旧悬停提示', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  const items = Array.from({ length: 8 }, (_, i) => ({ bucketStartMs: 1000, bucketEndMs: 2000,
    modelId: 'm' + i, total: 8 - i, requests: 1 }));
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: false }, items });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-view.js'), 'utf8'), ctx);
  const detail = { hidden: true, innerHTML: '' }, bubble = { hidden: false };
  const select = { value: '1000', matches(selector) { return selector === 'select[data-zu-chart-bucket-select]'; } };
  const canvas = {}, painted = [];
  ctx.zuChartPaint = (el, data, opts) => { assert.ok(el === canvas); painted.push(opts.highlight); };
  host.querySelector = selector => selector === '.zu-chart-bucket-detail' ? detail : null;
  ctx.tip.querySelector = selector => selector === '.zu-chart-section' ? host :
    selector === '.zu-chart-bucket-detail' ? detail : selector === '.zu-chart-tooltip' ? bubble :
    selector === 'select[data-zu-chart-bucket-select]' ? select : selector === 'canvas.zu-chart-svg' ? canvas : null;
  ctx.statChartBucketInfo({ target: select });
  assert.doesNotMatch(detail.innerHTML, /m7/);
  const key = JSON.stringify(['m7']);
  const rank = { getAttribute() { return key; }, contains() { return false; } };
  const target = { closest() { return rank; } };
  for (const [enter, leave] of [['pointerover', 'pointerout'], ['focusin', 'focusout']]) {
    bubble.hidden = false;
    ctx.statChartHighlight({ type: enter, target });
    assert.match(detail.innerHTML, /m7/);
    assert.equal(bubble.hidden, true);
    assert.equal(painted.at(-1), key);
    ctx.statChartHighlight({ type: leave, target });
    assert.doesNotMatch(detail.innerHTML, /m7/);
    assert.equal(painted.at(-1), '');
  }
});

test('指针与键盘焦点交错时保留仍有效的排行高亮', () => {
  const { ctx, requests } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: false },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'a', total: 1 }] });
  const canvas = {}, painted = [];
  ctx.zuChartPaint = (el, data, opts) => { assert.ok(el === canvas); painted.push(opts.highlight); };
  ctx.tip.querySelector = selector => selector === 'canvas.zu-chart-svg' ? canvas : null;
  function target(name) {
    const rank = { getAttribute() { return JSON.stringify([name]); }, contains() { return false; } };
    return { closest() { return rank; } };
  }
  const a = target('a'), b = target('b'), keyA = JSON.stringify(['a']), keyB = JSON.stringify(['b']);
  ctx.statChartHighlight({ type: 'focusin', target: a });
  ctx.statChartHighlight({ type: 'pointerover', target: b });
  ctx.statChartHighlight({ type: 'pointerout', target: b });
  assert.deepEqual(painted, [keyA, keyB, keyA], '鼠标离开后恢复尚有焦点的排行');
  ctx.statChartHighlight({ type: 'pointerover', target: b });
  ctx.statChartHighlight({ type: 'focusout', target: a });
  assert.equal(painted.at(-1), keyB, '焦点离开时保留仍悬停的排行');
  ctx.statChartHighlight({ type: 'pointerout', target: b });
  assert.equal(painted.at(-1), '');
  ctx.statChartHighlight({ type: 'pointerover', target: b });
  ctx.statChartHighlight({ type: 'focusin', target: a });
  assert.equal(painted.at(-1), keyA, '鼠标停留时，后进入的键盘焦点优先');
  const insideB = { closest() { return { getAttribute() { return keyB; }, contains() { return true; } }; } };
  ctx.statChartHighlight({ type: 'pointerover', target: insideB, relatedTarget: {} });
  assert.equal(painted.at(-1), keyA, '鼠标在同一排行内部移动不抢占焦点');
  ctx.statChartHighlight({ type: 'focusout', target: a });
  assert.equal(painted.at(-1), keyB, '焦点离开后恢复鼠标悬停的排行');
});

test('打开的图表在主题变化时只重画画布', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: false },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'a', total: 1 }] });
  const canvas = {}, focus = {}, html = host.innerHTML, painted = [];
  ctx.document.activeElement = focus;
  ctx.tip.querySelector = selector => selector === 'canvas.zu-chart-svg' ? canvas : null;
  ctx.zuChartPaint = (el, items) => { assert.ok(el === canvas); painted.push(items.length); };
  ctx.statChartThemeChanged();
  ctx.statChartThemeChanged();
  assert.deepEqual(painted, [1, 1]);
  assert.equal(host.innerHTML, html);
  assert.ok(ctx.document.activeElement === focus);
  assert.equal(requests.length, 1);
  ctx.tip.style.display = 'none';
  ctx.statChartThemeChanged();
  assert.equal(painted.length, 2, '关闭浮层时不绘制');
});

test('宿主主题类或样式变化会通知打开的图表重画', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/overlay/06-instance-dom-and-styles.js'), 'utf8');
  const start = source.indexOf('    var rootEl = document.documentElement;');
  const end = source.indexOf('    var $ = function', start);
  assert.ok(start >= 0 && end > start);
  let dark = true, callback, repaints = 0;
  const element = { classList: { toggle() {} } };
  const sandbox = vm.createContext({ document: { documentElement: { classList: { contains() { return dark; } } } },
    bar: element, tip: element, excBubble: element, panel: element, subPanel: element,
    mpModalThemeSync: null, queuePillSurface() {}, statChartThemeChanged() { repaints++; },
    MutationObserver: class { constructor(fn) { callback = fn; } observe() {} } });
  vm.runInContext(source.slice(start, end), sandbox);
  dark = false; callback();
  dark = true; callback();
  callback();
  assert.equal(repaints, 3, '深浅切换和同模式下样式更新均重画');
});

test('焦点在图表内时暂存新结果，操作仍读取屏幕上的旧数据，离开后更新', () => {
  const { ctx, host, requests, opened, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a';
  ctx.statChartMount();
  const old = { ok: true, view: 'chart', scopeKey: 'local:session:s1', asOfMs: 2000,
    coverage: { firstMs: 1000 }, meta: { costAvailable: true, windowStartMs: 1000, windowEndMs: 2000 },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'old', requests: 1, total: 10 }] };
  requests[0].cb(old);
  const focus = {}; host.members.add(focus); ctx.document.activeElement = focus;
  const oldHTML = host.innerHTML;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartMount();
  assert.equal(requests.length, 2);
  assert.equal(host.innerHTML, oldHTML, '后台刷新不替换焦点节点');
  const latest = { ...old, asOfMs: 4000, coverage: { firstMs: 3000 },
    meta: { ...old.meta, windowStartMs: 3000, windowEndMs: 4000 },
    items: [{ ...old.items[0], bucketStartMs: 3000, bucketEndMs: 4000, modelId: 'new' }] };
  requests[1].cb(latest);
  assert.equal(host.innerHTML, oldHTML);
  assert.equal(ctx.statChartState.data.asOfMs, 2000);
  assert.equal(ctx.statChartState.pendingData.asOfMs, 4000);
  const button = { disabled: false, getAttribute(name) { return name === 'data-zu-chart-pick' ? '["old"]' : null; }, hasAttribute() { return false; } };
  ctx.statChartActivate({ type: 'click', target: { closest(sel) { return sel.startsWith('button[data-zu-chart-metric]') ? button : null; } },
    preventDefault() {}, stopPropagation() {} });
  drillPicked(ctx);
  assert.equal(opened[0].filter.model, 'old');
  assert.equal(opened[0].filter.toMs, 2000, '交互仍按可见旧数据的范围执行');
  const outside = {};
  ctx.statChartApplyPending({ target: focus, relatedTarget: outside });
  const applyTimer = timers[timers.length - 1];
  assert.equal(applyTimer.ms, 0);
  assert.equal(host.innerHTML, oldHTML, 'focusout 派发期间不替换控件');
  assert.equal(ctx.statChartState.data.asOfMs, 2000);
  ctx.document.activeElement = outside;
  applyTimer.fn();
  assert.equal(ctx.statChartState.pendingData, null);
  assert.equal(ctx.statChartState.data.asOfMs, 4000);
  assert.equal(ctx.document.activeElement, outside, '目标焦点已完成迁移并得以保留');
  assert.match(host.innerHTML, /取数时间 4000/);
});

test('真实 render 的定位分支也对账图表，同时保留图表焦点', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a';
  ctx.statChartMount();
  reply(requests[0], 'local:session:s1');
  const focused = {}; host.members.add(focused); ctx.document.activeElement = focused;
  ctx.tip.contains = el => el === focused;
  const oldTip = { __n: 1, __idx: 0, getAttribute() { return 'win'; } };
  const newTip = { __tip: 'session', getAttribute() { return 'win'; }, setAttribute() {} };
  Object.assign(ctx, { tipFor: oldTip, els: [newTip], main: {}, moreButton: {}, lastPt: { x: -1, y: -1 },
    drawTip() { throw new Error('焦点在浮层内时不应重建'); }, positionTip() {}, hideTip() { throw new Error('不应关闭'); } });
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'b';
  const oldHTML = host.innerHTML;
  followRender(ctx);
  assert.equal(ctx.tipFor, newTip);
  assert.equal(requests.length, 2, '即使只调用 positionTip 也会启动图表刷新');
  assert.equal(host.innerHTML, oldHTML);
  reply(requests[1], 'local:session:s1', 2);
  assert.equal(ctx.statChartState.data.items.length, 1);
  assert.equal(ctx.statChartState.pendingData.items.length, 2);
});

test('保留选区的普通刷新不重建，主动切项目范围时立即切换', () => {
  const bridge = fs.readFileSync(path.join(__dirname, '../src/overlay/08-instance-bridge-and-subrate.js'), 'utf8');
  const dom = fs.readFileSync(path.join(__dirname, '../src/overlay/06-instance-dom-and-styles.js'), 'utf8');
  const drawStart = bridge.indexOf('    function drawTip(el, keepTop) {');
  const drawEnd = bridge.indexOf('    function showTipFor(el) {', drawStart);
  const projectStart = dom.indexOf('    function projTipRebuildNow() {');
  const projectEnd = dom.indexOf('    /* v276', projectStart);
  assert.ok(drawStart >= 0 && drawEnd > drawStart && projectStart >= 0 && projectEnd > projectStart);
  const selectionStart = {}, selectionEnd = {}, body = { innerHTML: '原范围', scrollTop: 0 };
  let rebuilds = 0;
  const tip = { style: { display: 'block' }, scrollTop: 0, firstChild: body,
    contains(el) { return el === selectionStart || el === selectionEnd; }, querySelector() { return null; } };
  Object.defineProperty(tip, 'innerHTML', { set() { rebuilds++; body.innerHTML = ''; } });
  const anchor = { __tip: '\x01普通刷新' };
  let selection = { isCollapsed: false, anchorNode: selectionStart, focusNode: selectionEnd };
  const ctx = vm.createContext({ tip, tipFor: anchor, tipSig: '旧内容', projTipPj: {}, projTipKey: 'p',
    window: { getSelection() { return selection; } },
    buildProjectTipHTML() { return '新范围'; }, positionTip() {}, hideFxTip() {}, spdFitTip() {}, fitModelNames() {} });
  vm.runInContext(bridge.slice(drawStart, drawEnd), ctx);
  vm.runInContext(dom.slice(projectStart, projectEnd), ctx);
  ctx.drawTip(anchor, true);
  assert.equal(rebuilds, 0, '同范围常规刷新保留选区');
  assert.equal(body.innerHTML, '原范围');
  selection = { isCollapsed: false, anchorNode: selectionStart, focusNode: {} };
  ctx.drawTip(anchor, true);
  assert.equal(rebuilds, 0, '选区一端在浮层内时也保留');
  selection = { isCollapsed: false, anchorNode: {}, focusNode: {}, rangeCount: 1,
    getRangeAt() { return { intersectsNode(node) { return node === tip; } }; } };
  ctx.drawTip(anchor, true);
  assert.equal(rebuilds, 0, '选区两端都在浮层外但跨越浮层时也保留');
  ctx.projTipRebuildNow();
  assert.equal(rebuilds, 1, '用户切换范围时不被选区阻止');
  assert.equal(body.innerHTML, '新范围');
  selection = { isCollapsed: false, anchorNode: {}, focusNode: {}, rangeCount: 1,
    getRangeAt() { return { intersectsNode() { return false; } }; } };
  anchor.__tip = '\x01普通更新';
  ctx.drawTip(anchor, true);
  assert.equal(rebuilds, 2, '与浮层无交集的选区不阻止刷新');
  assert.equal(body.innerHTML, '普通更新');
});

test('图表内焦点切换不应用暂存结果，范围变化或关闭费用立即去掉旧内容', () => {
  const { ctx, host, requests } = fixture('project');
  ctx.statDetailData.project.chartStamp = 'a';
  ctx.statChartMount();
  reply(requests[0], 'local:project:/project');
  const first = {}, second = {}; host.members.add(first); host.members.add(second);
  ctx.document.activeElement = first;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.project.chartStamp = 'b';
  ctx.statChartMount();
  reply(requests[1], 'local:project:/project', 2);
  ctx.document.activeElement = second;
  ctx.statChartApplyPending({ target: first, relatedTarget: second });
  assert.equal(ctx.statChartState.data.items.length, 1);
  assert.equal(ctx.statChartState.pendingData.items.length, 2);
  ctx.state.cost = false;
  ctx.statChartMount();
  assert.match(host.innerHTML, /rendered:1:no-cost/, '费用关闭不等待焦点离开');
  ctx.statDetailData.project.projectId = 'p2';
  ctx.statChartMount();
  assert.match(host.innerHTML, /正在加载/);
  assert.doesNotMatch(host.innerHTML, /rendered/);
  assert.equal(ctx.statChartState.pendingData, null);
});

test('连续 focusout 只排一次；焦点返回图表后继续暂存，真正离开再应用', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statChartMount();
  reply(requests[0], 'local:session:s1');
  const first = {}, inside = {}, outside = {}; host.members.add(first); host.members.add(inside);
  ctx.document.activeElement = first;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'changed';
  ctx.statChartMount();
  reply(requests[1], 'local:session:s1', 2);
  const before = timers.length;
  ctx.statChartApplyPending({ target: first, relatedTarget: outside });
  ctx.statChartApplyPending({ target: first, relatedTarget: outside });
  assert.equal(timers.length, before + 1);
  ctx.document.activeElement = inside;
  timers[timers.length - 1].fn();
  assert.equal(ctx.statChartState.data.items.length, 1);
  assert.equal(ctx.statChartState.pendingData.items.length, 2);
  ctx.statChartApplyPending({ target: inside, relatedTarget: outside });
  ctx.document.activeElement = outside;
  timers[timers.length - 1].fn();
  assert.equal(ctx.statChartState.data.items.length, 2);
  assert.equal(ctx.statChartState.pendingData, null);
});

test('图表文字选区期间保留可见数据，选区解除后再应用暂存结果', () => {
  const { ctx, host, requests, timers, opened } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a';
  ctx.statChartMount();
  const old = { ok: true, view: 'chart', scopeKey: 'local:session:s1', asOfMs: 2000,
    coverage: { firstMs: 1000 }, meta: { costAvailable: true, windowStartMs: 1000, windowEndMs: 2000 },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'old', requests: 1, total: 10 }] };
  requests[0].cb(old);
  const start = {}, end = {}; host.members.add(start); host.members.add(end);
  let selection = { isCollapsed: false, anchorNode: start, focusNode: end };
  ctx.window.getSelection = () => selection;
  ctx.document.activeElement = {};
  const oldHTML = host.innerHTML;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartMount();
  assert.equal(host.innerHTML, oldHTML, '请求在途时不销毁选区');
  const latest = { ...old, asOfMs: 4000, coverage: { firstMs: 3000 },
    meta: { ...old.meta, windowStartMs: 3000, windowEndMs: 4000 },
    items: [{ ...old.items[0], bucketStartMs: 3000, bucketEndMs: 4000, modelId: 'new' }] };
  requests[1].cb(latest);
  assert.equal(host.innerHTML, oldHTML, '新回包也不重建图表');
  assert.equal(ctx.statChartState.data.asOfMs, 2000);
  assert.equal(ctx.statChartState.pendingData.asOfMs, 4000);
  const button = { disabled: false, getAttribute(name) { return name === 'data-zu-chart-pick' ? '["old"]' : null; }, hasAttribute() { return false; } };
  ctx.statChartActivate({ type: 'click', target: { closest(sel) { return sel.startsWith('button[data-zu-chart-metric]') ? button : null; } },
    preventDefault() {}, stopPropagation() {} });
  drillPicked(ctx);
  assert.equal(opened[0].filter.model, 'old');
  assert.equal(opened[0].filter.toMs, 2000);
  selection = { isCollapsed: true };
  ctx.statChartSelectionChanged();
  const applyTimer = timers[timers.length - 1];
  assert.equal(applyTimer.ms, 0);
  applyTimer.fn();
  assert.equal(ctx.statChartState.data.asOfMs, 4000);
  assert.match(host.innerHTML, /取数时间 4000/);
});

test('跨越图表的选区同样延迟更新，解除选区后仍须等待图表焦点离开', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statChartMount(); reply(requests[0], 'local:session:s1');
  const focused = {}, outside = {}; host.members.add(focused); ctx.document.activeElement = outside;
  let selection = { isCollapsed: false, anchorNode: {}, focusNode: {}, rangeCount: 1,
    getRangeAt() { return { intersectsNode(node) { return node === host; } }; } };
  ctx.window.getSelection = () => selection;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'changed';
  ctx.statChartMount(); reply(requests[1], 'local:session:s1', 2);
  assert.equal(ctx.statChartState.data.items.length, 1);
  assert.equal(ctx.statChartState.pendingData.items.length, 2);
  selection = { isCollapsed: true };
  ctx.document.activeElement = focused;
  const count = timers.length;
  ctx.statChartSelectionChanged();
  assert.equal(timers.length, count, '焦点仍在图表时不应用');
  ctx.statChartApplyPending({ target: focused, relatedTarget: outside });
  ctx.document.activeElement = outside;
  timers[timers.length - 1].fn();
  assert.equal(ctx.statChartState.data.items.length, 2);
});

test('选区解除后又快速返回图表时继续暂存', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statChartMount(); reply(requests[0], 'local:session:s1');
  const selected = {}; host.members.add(selected); ctx.document.activeElement = {};
  let selection = { isCollapsed: false, anchorNode: selected, focusNode: selected };
  ctx.window.getSelection = () => selection;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'changed'; ctx.statChartMount();
  reply(requests[1], 'local:session:s1', 2);
  selection = { isCollapsed: true };
  ctx.statChartSelectionChanged();
  const applyTimer = timers[timers.length - 1];
  selection = { isCollapsed: false, anchorNode: selected, focusNode: selected };
  applyTimer.fn();
  assert.equal(ctx.statChartState.data.items.length, 1);
  assert.equal(ctx.statChartState.pendingData.items.length, 2);
  selection = { isCollapsed: true };
  ctx.statChartSelectionChanged(); timers[timers.length - 1].fn();
  assert.equal(ctx.statChartState.data.items.length, 2);
});

test('选区监听按实例统一注册，并在 dispose 清理', () => {
  const dom = fs.readFileSync(path.join(__dirname, '../src/overlay/06-instance-dom-and-styles.js'), 'utf8');
  const chart = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  const boot = fs.readFileSync(path.join(__dirname, '../src/overlay/12-instance-mount-and-boot.js'), 'utf8');
  const start = dom.indexOf('    var globalListeners = [];');
  const end = dom.indexOf('    function inactive()', start);
  const registration = chart.match(/^\s*listenGlobal\(document, "selectionchange", statChartSelectionChanged\);/m);
  const cleanupStart = boot.indexOf('      globalListeners.forEach(function (binding) {');
  const cleanupEnd = boot.indexOf('      globalListeners = [];', cleanupStart);
  assert.ok(start >= 0 && end > start && registration && cleanupStart >= 0 && cleanupEnd > cleanupStart);
  const listeners = new Map(); let calls = 0;
  const document = { addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); } };
  const ctx = vm.createContext({ document, statChartSelectionChanged() { calls++; } });
  vm.runInContext(dom.slice(start, end), ctx);
  vm.runInContext(registration[0], ctx);
  listeners.get('selectionchange')();
  assert.equal(calls, 1);
  vm.runInContext(boot.slice(cleanupStart, cleanupEnd + '      globalListeners = [];'.length), ctx);
  assert.equal(listeners.has('selectionchange'), false);
});

test('今日图表跨午夜后丢弃暂存帧，焦点离开时查询新日期', () => {
  const { ctx, host, requests, timers } = fixture('today');
  vm.runInContext('this.NativeDate = Date; this.clock = new NativeDate(2026, 11, 2, 23, 59, 59).getTime(); Date = class extends NativeDate { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return clock; } };', ctx);
  ctx.statDetailData.today = { chartStamp: 'a' };
  ctx.statChartMount(); reply(requests[0], 'local:today:');
  const focused = {}, outside = {}; host.members.add(focused); ctx.document.activeElement = focused;
  ctx.statChartState.lastStarted = ctx.clock - 6000;
  ctx.statDetailData.today.chartStamp = 'b';
  ctx.statChartMount(); reply(requests[1], 'local:today:', 2);
  const previous = ctx.statChartState.scopeDay;
  ctx.clock += 2000;
  ctx.statChartApplyPending({ target: focused, relatedTarget: outside });
  ctx.document.activeElement = outside;
  timers[timers.length - 1].fn();
  assert.notEqual(ctx.statChartState.scopeDay, previous);
  assert.equal(ctx.statChartState.pendingData, null);
  assert.equal(ctx.statChartState.data, null);
  assert.match(host.innerHTML, /正在加载/);
  assert.equal(requests.length, 3);
  reply(requests[2], 'local:today:', 3);
  assert.equal(ctx.statChartState.data.items.length, 3);
});

test('今日在途请求跨午夜完成时不显示旧回包', () => {
  const { ctx, host, requests } = fixture('today');
  vm.runInContext('this.NativeDate = Date; this.clock = new NativeDate(2026, 11, 2, 23, 59, 59).getTime(); Date = class extends NativeDate { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return clock; } };', ctx);
  ctx.statDetailData.today = { chartStamp: 'a' };
  ctx.statChartMount();
  ctx.clock += 2000;
  reply(requests[0], 'local:today:', 2);
  assert.equal(requests.length, 2);
  assert.equal(ctx.statChartState.data, null);
  assert.doesNotMatch(host.innerHTML, /rendered:2/);
  reply(requests[1], 'local:today:');
  assert.equal(ctx.statChartState.data.items.length, 1);
});

test('暂存后快照指纹变化时，离开焦点不应用旧结果并补发查询', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a'; ctx.statChartMount(); reply(requests[0], 'local:session:s1');
  const focused = {}, outside = {}; host.members.add(focused); ctx.document.activeElement = focused;
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statDetailData.session.chartStamp = 'b'; ctx.statChartMount(); reply(requests[1], 'local:session:s1', 2);
  ctx.statDetailData.session.chartStamp = 'c';
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statChartApplyPending({ target: focused, relatedTarget: outside });
  ctx.document.activeElement = outside;
  timers[timers.length - 1].fn();
  assert.equal(ctx.statChartState.data.items.length, 1);
  assert.equal(ctx.statChartState.pendingData, null);
  assert.equal(requests.length, 3);
  reply(requests[2], 'local:session:s1', 3);
  assert.equal(ctx.statChartState.data.items.length, 3);
});

test('选区存在时项目身份变化优先清除旧范围', () => {
  const { ctx, host, requests } = fixture('project');
  ctx.statChartMount(); reply(requests[0], 'local:project:/project');
  const selected = {}; host.members.add(selected);
  ctx.window.getSelection = () => ({ isCollapsed: false, anchorNode: selected, focusNode: selected });
  ctx.statDetailData.project.projectId = 'p2'; ctx.statChartMount();
  assert.match(host.innerHTML, /正在加载/);
  assert.doesNotMatch(host.innerHTML, /rendered/);
  assert.equal(requests[1].payload.scope.projectId, 'p2');
});

test('延迟应用前关闭或切换范围会取消旧计时器，迟到回调不写新内容', () => {
  for (const action of ['close', 'scope']) {
    const { ctx, host, requests, timers } = fixture('project');
    ctx.statChartMount();
    reply(requests[0], 'local:project:/project');
    const focused = {}, outside = {}; host.members.add(focused); ctx.document.activeElement = focused;
    ctx.statChartState.lastStarted = Date.now() - 6000;
    ctx.statDetailData.project.chartStamp = 'changed';
    ctx.statChartMount();
    reply(requests[1], 'local:project:/project', 2);
    ctx.statChartApplyPending({ target: focused, relatedTarget: outside });
    const applyTimer = timers[timers.length - 1];
    if (action === 'close') ctx.statChartClose();
    else { ctx.statDetailData.project.projectId = 'p2'; ctx.statChartMount(); }
    assert.equal(applyTimer.cleared, true, action + ' 取消等待中的定时器');
    const current = host.innerHTML;
    ctx.document.activeElement = outside;
    applyTimer.fn();
    assert.equal(host.innerHTML, current, action + ' 后迟到回调不得渲染旧数据');
  }
});

test('延迟应用前转远端或关闭费用，先清理不再适用的数据', () => {
  for (const action of ['remote', 'cost']) {
    const { ctx, host, requests, timers } = fixture('session');
    ctx.statChartMount();
    reply(requests[0], 'local:session:s1');
    const focused = {}, outside = {}; host.members.add(focused); ctx.document.activeElement = focused;
    ctx.statChartState.lastStarted = Date.now() - 6000;
    ctx.statDetailData.session.chartStamp = 'changed';
    ctx.statChartMount();
    reply(requests[1], 'local:session:s1', 2);
    ctx.statChartApplyPending({ target: focused, relatedTarget: outside });
    const applyTimer = timers[timers.length - 1];
    if (action === 'remote') ctx.remote = true;
    else ctx.state.cost = false;
    ctx.document.activeElement = outside;
    applyTimer.fn();
    if (action === 'remote') {
      assert.match(host.innerHTML, /远程会话暂不支持/);
      assert.equal(ctx.statChartState, null);
    } else {
      assert.match(host.innerHTML, /rendered:2:no-cost/);
      assert.equal(ctx.statChartState.options.cost, false);
    }
  }
});

test('图表销毁后在途响应只释放槽，不写入已关闭 DOM', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statChartMount();
  ctx.statChartClose();
  const html = host.innerHTML;
  reply(requests[0], 'local:session:s1');
  assert.equal(host.innerHTML, html);
  assert.equal(ctx.statChartFlight, null);
  assert.equal(timers[0].cleared, true);
});
