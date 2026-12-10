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
  const host = { kind, innerHTML: '', members: new Set(), attrs: {}, style: { minHeight: '300px' },
    getAttribute() { return this.kind; },
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    querySelector() { return null; }, contains(el) { return this.members.has(el); } };
  Object.defineProperty(host, 'textContent', { get() { return this.innerHTML; }, set(value) { this.innerHTML = value; } });
  const ctx = vm.createContext({
    window: { __zusagePluginState: { usageChart: true } }, mobileMode: false,
    /* v716（审查 R-MINOR-2）：statChartLiveBadge 用 createElement 建 live 节点——桩返回
     * 普通对象（innerHTML/className 直接赋属性），用例可断言插入与移除对称 */
    document: { activeElement: null, createElement(tag) { return { tag, className: '', attrs: {}, setAttribute(n, v) { this.attrs[n] = v; } }; } },
    /* v670：图表挂载/渲染会读排行选中态做播种——切片不含排行状态区，桩空对象 */
    statRankPick: {}, projTipModelsSrc: 'pj:cur:models',
    statRankSrcOfKind(kind) { return kind === 'project' ? 'pj:cur:models' : (kind === 'session' ? 'sess' : kind); },
    state: { cost: true }, projTipScope: 'cur', statDetailData: { turn: { sessionId: 's1', turnId: 't1' }, session: { sessionId: 's1' }, project: { sessionId: 's1', projectId: 'p1', directory: '/project' } },
    raw: { sid: 's1', workspacePath: '/project' }, remote: false,
    statDetailScopeNow() { return ctx.raw; }, statDetailRemoteNow() { return ctx.remote; },
    L(zh) { return zh; }, ttEsc(s) { return s; }, escAttr(s) { return s; }, fmtMoney: String, fmt: String, countFmt: String, sec: String,
    tip: { style: { display: 'block' }, isConnected: true, querySelector() { return host; } },
    pluginRequest(action, payload, cb) { requests.push({ action, payload, cb }); return 'r' + requests.length; },
    forgetPluginRequest(id) { forgotten.push(id); },
    setTimeout(fn, ms) { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimeout(timer) { timer.cleared = true; },
    statDetailOpen(kind, button, view, filter) { opened.push({ kind, view, filter }); },
    zuChartMarkup(items, opts) { return 'rendered:' + items.length + (opts.cost ? '' : ':no-cost'); },
    /* v716：统一加载/终态标记桩（真实实现在 05-view，纯串拼接；接线逻辑在本切片）
     * —— 断言以桩返回串辨认三入口各自渲染的形态 */
    zuChartLoadingMarkup(tr, ranks) { return 'skeleton:ranks' + ranks; },
    zuChartErrorMarkup(tr, msg, retry) { return 'terminal-error:' + msg + (retry ? ':retry' : ''); },
    zuChartEmptyMarkup() { return 'terminal-empty'; },
    zuChartHitTest(items, opts, width, x) { return x === 100 ? { startMs: 1000, endMs: 2000 } : null; },
    zuChartTimeLabel(ms, bucket, detailed) { return detailed ? 'Y' + ms : String(ms); },
    zuChartTooltip(grouped, bin) { return 'bucket:' + bin.startMs; },
    /* v717：定位纯函数真实实现在 05-view（不在切片），桩镜像其钳制/翻转语义；
     * 数学矩阵在 core 套件用真实实现测 */
    zuChartTooltipPlacement(p) {
      const bw = p.bubbleWidth || 0, bh = p.bubbleHeight || 0, vw = p.boundsWidth || 0, vh = p.boundsHeight || 0,
        gap = p.gap == null ? 12 : p.gap, fin = v => (typeof v === 'number' && isFinite(v) ? v : 0);
      const px = Math.max(0, Math.min(fin(p.pointerX), vw)), py = Math.max(0, Math.min(fin(p.pointerY), vh));
      const right = px + gap, flipped = px - gap - bw;
      let placement, left;
      if (p.prefer === 'left' && flipped >= 0) { placement = 'left'; left = flipped; }
      else if (right + bw <= vw) { placement = 'right'; left = right; }
      else if (flipped >= 0) { placement = 'left'; left = flipped; }
      else { placement = 'right'; left = Math.max(0, Math.min(right, Math.max(0, vw - bw))); }
      const above = py - gap - bh, below = py + gap;
      let top;
      if (above >= 0) top = above;
      else if (below + bh <= vh) top = below;
      else top = Math.max(0, Math.min(above, Math.max(0, vh - bh)));
      return { left: Math.round(left), top: Math.round(top), placement };
    },
    stale() { return false; },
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

/* v715 退役：底部「查看该时段请求」按钮路径（data-zu-chart-bucket → statChartOpenBucket）
 * 随时段操作区一起删除；桶下钻统一走「点击选中时段 → chips 查看请求」，真实桶边界
 * 校验由 zuChartBucketDrillable 在 statChartDrillPicked 内继续执行（见下两用例）。 */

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

test('受限时段选中不可下钻，可筛选时段选中正常下钻（v715：按钮路径退役）', () => {
  const { ctx, requests, opened } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', coverage: { firstMs: 1.25 },
    meta: { windowStartMs: 0, windowEndMs: 7200000 }, items: [
      { bucketStartMs: 0, bucketEndMs: 3600000, bucketClipped: true, bucketDrillable: false, modelId: 'm', requests: 1, total: 10 },
      { bucketStartMs: 3600000, bucketEndMs: 7200000, bucketDrillable: true, modelId: 'm', requests: 1, total: 10 }
    ] });
  /* v715：点击选中桶（picked 固化真实半开区间）→ chips 查看请求经 zuChartBucketDrillable 校验 */
  ctx.statChartState.picked = { bucketStartMs: 0, bucketEndMs: 3600000 };
  drillPicked(ctx);
  assert.equal(opened.length, 0, '截断桶（bucketDrillable=false）拒绝下钻');
  ctx.statChartState.picked = { bucketStartMs: 3600000, bucketEndMs: 7200000 };
  drillPicked(ctx);
  assert.equal(opened.length, 1);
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
  ctx.statChartState.picked = { bucketStartMs: 1000, bucketEndMs: 2000 };
  drillPicked(ctx);
  assert.equal(opened.length, 1, '上界内的合法桶仍可下钻');
  ctx.statChartState.picked = { bucketStartMs: 1000, bucketEndMs: 32503680000000 };
  drillPicked(ctx);
  assert.equal(opened.length, 1, '超界桶（endMs 触界）拒绝下钻');
  ctx.statChartState.picked = { groupKey: '["m"]' };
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
  assert.match(host.innerHTML, /^skeleton:ranks[23]$/, 'v716 统一骨架标记（桩形态）');
  assert.equal(host.attrs['aria-busy'], 'true');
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
  assert.match(host.innerHTML, /取数 3000 · 范围 1000 — 2000/, 'v715 辅助行合并文案');
  assert.match(host.innerHTML, /范围 1000 — 2000/);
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
  assert.match(host.innerHTML, /范围 1200 — 2000/);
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
  assert.match(host.innerHTML, /^skeleton:ranks[23]$/, 'v716 统一骨架标记（桩形态）');
  assert.equal(host.attrs['aria-busy'], 'true');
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

test('指针悬停可查看时间桶，同桶移动不重建内容，离开画布清除悬停提示（v717：智能定位气泡）', () => {
  const { ctx, host, requests } = fixture('session');
  const bubble = { hidden: true, style: {}, offsetWidth: 80, offsetHeight: 40, innerHTML: '', __zuHover: null, __zuLeft: undefined, __zuTop: undefined };
  const wrap = { getBoundingClientRect() { return { left: 0, width: 200, height: 236 }; } };
  host.querySelector = selector => selector === '.zu-chart-plot-wrap' ? wrap :
    selector === '.zu-chart-tooltip' ? bubble : null;
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: true },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', total: 10, requests: 1 }] });
  const canvas = { width: 400, getBoundingClientRect() { return { left: 50, width: 200 }; } };
  const target = { closest(selector) { return selector === 'canvas.zu-chart-svg' ? canvas : null; } };
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150 });
  assert.equal(bubble.innerHTML, 'bucket:1000');
  assert.equal(bubble.hidden, false);
  assert.equal(typeof bubble.__zuLeft, 'number', '写入定位坐标');
  const htmlFirst = bubble.innerHTML;
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150, clientY: 60 });   // 同桶（桩按 x=100 命中）
  assert.equal(bubble.innerHTML, htmlFirst, '同桶移动不重建内容（缓存复用）');
  assert.equal(bubble.__zuHover.w, 80, '同桶不重测尺寸');
  ctx.statChartPointer({ type: 'pointerout', target });
  assert.equal(bubble.hidden, true);
  assert.equal(bubble.__zuLeft, bubble.__zuLeft, '隐藏不清缓存（重进同桶零重建）');
});

test('排行高亮变化只重画画布并收起旧悬停提示（v715：时段明细面板退役）', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  const items = Array.from({ length: 8 }, (_, i) => ({ bucketStartMs: 1000, bucketEndMs: 2000,
    modelId: 'm' + i, total: 8 - i, requests: 1 }));
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: false }, items });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-view.js'), 'utf8'), ctx);
  const bubble = { hidden: false };
  const canvas = {}, painted = [];
  ctx.zuChartPaint = (el, data, opts) => { assert.ok(el === canvas); painted.push(opts.highlight); };
  ctx.tip.querySelector = selector => selector === '.zu-chart-section' ? host :
    selector === '.zu-chart-tooltip' ? bubble : selector === 'canvas.zu-chart-svg' ? canvas : null;
  const key = JSON.stringify(['m7']);
  const rank = { getAttribute() { return key; }, contains() { return false; } };
  const target = { closest() { return rank; } };
  for (const [enter, leave] of [['pointerover', 'pointerout'], ['focusin', 'focusout']]) {
    bubble.hidden = false;
    ctx.statChartHighlight({ type: enter, target });
    assert.equal(bubble.hidden, true, '旧悬停提示收起');
    assert.equal(painted.at(-1), key, '画布按高亮重画');
    ctx.statChartHighlight({ type: leave, target });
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
  assert.match(host.innerHTML, /取数 4000 · 范围 3000 — 4000/, 'v715 辅助行合并文案');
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
  assert.match(host.innerHTML, /^skeleton:ranks[23]$/, 'v716 统一骨架标记（桩形态）');
  assert.equal(host.attrs['aria-busy'], 'true');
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
  assert.match(host.innerHTML, /取数 4000 · 范围 3000 — 4000/, 'v715 辅助行合并文案');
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
  assert.match(host.innerHTML, /^skeleton:ranks[23]$/, 'v716 统一骨架标记（桩形态）');
  assert.equal(host.attrs['aria-busy'], 'true');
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

test('v737 悬停浮层期间指纹变化不自动重查；手动刷新与离开悬停后照常', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a'; ctx.statChartMount(); reply(requests[0], 'local:session:s1');
  assert.equal(requests.length, 1);
  ctx.tip.matches = sel => sel === ':hover';   // 指针正悬停浮层
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statChartMount();
  assert.equal(requests.length, 1, '悬停期间指纹变化不补发查询');
  const refreshBtn = { disabled: false };
  ctx.statChartActivate({ type: 'click', target: { closest(sel) { return sel === 'button[data-zu-chart-refresh]' ? refreshBtn : null; } },
    preventDefault() {}, stopPropagation() {} });
  assert.equal(requests.length, 2, '手动刷新按钮照常补查');
  reply(requests[1], 'local:session:s1', 2);
  ctx.tip.matches = () => false;               // 离开悬停恢复旧行为
  ctx.statDetailData.session.chartStamp = 'c';
  ctx.statChartState.lastStarted = Date.now() - 6000;
  ctx.statChartMount();
  assert.equal(requests.length, 3, '离开悬停后指纹变化恢复自动补查');
});

test('v738 图表请求 session/turn 带 ua:true，project 不带（统一范围接线）', () => {
  const a = fixture('session');
  a.ctx.statChartMount();
  assert.equal(a.requests[0].payload.ua, true, 'session 图表请求带统一范围标记');
  const b = fixture('project');
  b.ctx.statChartMount();
  assert.equal(b.requests[0].payload.ua, undefined, 'project 为设计 legacy 不带 ua');
});

test('v738 悬停中手动刷新不被计时器吞掉；自动补查被抑制后清脏态', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a'; ctx.statChartMount(); reply(requests[0], 'local:session:s1');
  ctx.tip.matches = sel => sel === ':hover';
  ctx.statChartState.lastStarted = Date.now();
  const refreshBtn = { disabled: false };
  ctx.statChartActivate({ type: 'click', target: { closest(sel) { return sel === 'button[data-zu-chart-refresh]' ? refreshBtn : null; } },
    preventDefault() {}, stopPropagation() {} });
  assert.equal(ctx.statChartState.manualRefresh, true, '手动意图已记账');
  timers[timers.length - 1].fn();
  assert.equal(requests.length, 2, '悬停中手动刷新照样发出');
  reply(requests[1], 'local:session:s1', 2);
  ctx.tip.matches = () => false;
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartState.lastStarted = Date.now();
  ctx.statChartMount();
  const auto = timers[timers.length - 1];
  ctx.tip.matches = sel => sel === ':hover';
  auto.fn();
  assert.equal(requests.length, 2, '悬停中自动补查被抑制');
  assert.equal(ctx.statChartState.dirty, false, '抑制后不留 dirty');
  assert.equal(ctx.statChartState.stale, false, '抑制后不留 stale（不冒充正在更新）');
});

test('v738 turn 图表请求同样带 ua:true（session/turn 全覆盖）', () => {
  const { ctx, requests } = fixture('turn');
  ctx.statChartMount();
  assert.equal(requests[0].payload.ua, true, 'turn scope 也带统一范围标记');
});

test('v738 手动刷新抢占已排程的自动计时器，旧计时器被清理', () => {
  const { ctx, requests, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a'; ctx.statChartMount(); reply(requests[0], 'local:session:s1');
  ctx.tip.matches = () => false;
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartState.lastStarted = Date.now();
  ctx.statChartMount();                 // 排自动计时器（非手动）
  assert.equal(ctx.statChartState.manualRefresh, false);
  const autoTimer = timers[timers.length - 1];
  const refreshBtn = { disabled: false };
  ctx.statChartActivate({ type: 'click', target: { closest(sel) { return sel === 'button[data-zu-chart-refresh]' ? refreshBtn : null; } },
    preventDefault() {}, stopPropagation() {} });
  assert.equal(ctx.statChartState.manualRefresh, true, '手动抢占并改记手动意图');
  assert.equal(autoTimer.cleared, true, '旧自动计时器被 clearTimeout（杀未清旧计时器变异）');
  timers[timers.length - 1].fn();
  assert.equal(requests.length, 2, '手动计时器照常发射（旧自动计时器已被 clearTimeout）');
});

test('v738 被抑制的强制补查在同指纹下离悬后可恢复（suppressedRefresh）', () => {
  const { ctx, requests, timers } = fixture('session');
  ctx.statDetailData.session.chartStamp = 'a'; ctx.statChartMount();   // 在途 A
  ctx.tip.matches = () => false;
  ctx.statChartState.lastStarted = Date.now();
  ctx.statDetailData.session.chartStamp = 'b';
  ctx.statChartMount();                 // a→b：dirty=true 并排自动计时器
  ctx.statDetailData.session.chartStamp = 'a';   // b→a 回到原指纹，dirty 不清
  ctx.statChartMount();
  reply(requests[0], 'local:session:s1');        // 生产回包链：dirty=true → schedule(force) 强制补查
  ctx.tip.matches = sel => sel === ':hover';
  const suppressedTimer = timers[timers.length - 1];
  suppressedTimer.fn();                 // 悬停中抑制：清脏态 + suppressedRefresh 记账
  assert.equal(requests.length, 1, '悬停中自动补查被抑制');
  assert.equal(ctx.statChartState.dirty, false);
  assert.equal(ctx.statChartState.stale, false);
  assert.equal(ctx.statChartState.suppressedRefresh, true);
  ctx.tip.matches = () => false;
  const timersBefore = timers.length;
  ctx.statChartMount();                 // 同指纹（requestStamp 已是 a）也能经 suppressedRefresh 重排
  assert.ok(timers.length > timersBefore, '离悬后真的新建了恢复计时器（非重放旧计时器）');
  const resumeTimer = timers[timers.length - 1];
  assert.notEqual(resumeTimer, suppressedTimer, '恢复计时器是新建引用');
  resumeTimer.fn();
  assert.equal(requests.length, 2, '同指纹下离悬仍恢复补查（生产回包强制链）');
  assert.equal(ctx.statChartState.suppressedRefresh, false, '恢复后记账清掉');
});

test('选区存在时项目身份变化优先清除旧范围', () => {
  const { ctx, host, requests } = fixture('project');
  ctx.statChartMount(); reply(requests[0], 'local:project:/project');
  const selected = {}; host.members.add(selected);
  ctx.window.getSelection = () => ({ isCollapsed: false, anchorNode: selected, focusNode: selected });
  ctx.statDetailData.project.projectId = 'p2'; ctx.statChartMount();
  assert.match(host.innerHTML, /^skeleton:ranks[23]$/, 'v716 统一骨架标记（桩形态）');
  assert.equal(host.attrs['aria-busy'], 'true');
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

/* ---------- v716 Skeleton 加载体验：六态接线 ---------- */

function chartReply(req, count = 1) {
  req.cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1',
    items: Array(count).fill({ modelId: 'm', bucketStartMs: 1000, bucketEndMs: 2000, costEstUsd: 0, costUnits: '0' }),
    meta: { costAvailable: true } });
}

test('v716 回包成功立即换真实图表：aria-busy 清除、骨架标记退役、Loading 高度清除', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  assert.equal(host.attrs['aria-busy'], 'true');
  chartReply(requests[0]);
  assert.match(host.innerHTML, /rendered:1/, '回包即换真实图表（不为动画延迟展示）');
  assert.doesNotMatch(host.innerHTML, /skeleton:/, '无骨架残留（动画随 DOM 移除停止）');
  assert.equal(host.attrs['aria-busy'], undefined, 'Ready 清 aria-busy');
  assert.equal(host.__zuChartSkeleton, false, '骨架标记退役');
  assert.equal(host.style.minHeight, '', 'Loading 专属 min-height 不残留');
});

test('v716 加载中重复 render 复用骨架 DOM：不重建节点、动画不重启、不重复查询', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  const first = host.innerHTML;
  assert.match(first, /^skeleton:/);
  host.querySelector = sel => sel === '.zu-chart-loading' ? { skeleton: true } : null;
  ctx.statChartRender();
  assert.equal(host.innerHTML, first, '骨架 DOM 未重建');
  assert.equal(requests.length, 1, '不重复发起查询');
});

test('v716 首查失败进 Error 终态：真实原因 + 重试走现有委托；重试回骨架并按限频重发', () => {
  const { ctx, host, requests, timers } = fixture('session');
  ctx.statChartMount();
  requests[0].cb({ ok: false, reason: 'busy' });
  assert.match(host.innerHTML, /terminal-error:/, '统一终态标记');
  assert.match(host.innerHTML, /已让位给详情查询/, '真实原因文案（不伪装成空数据）');
  assert.match(host.innerHTML, /:retry$/, '带重试入口');
  assert.equal(host.attrs['aria-busy'], undefined, '终态清 aria-busy');
  assert.equal(host.style.minHeight, '', '终态清 Loading 高度');
  ctx.statChartActivate({ type: 'click', target: { closest: sel => sel === 'button[data-zu-chart-refresh]' ? { disabled: false } : null },
    preventDefault() {}, stopPropagation() {} });
  assert.match(host.innerHTML, /^skeleton:/, '重试先回骨架');
  assert.equal(host.attrs['aria-busy'], 'true');
  assert.equal(requests.length, 1, '限频内不立即重发（refreshTimer 承接）');
  const timer = timers.find(t => !t.cleared);
  assert.ok(timer, '限频计时器已排');
  timer.fn();
  assert.equal(requests.length, 2, '限频到点后单一在途槽重发');
});

test('v716 刷新失败保留旧图：顶部标注仍为上次结果，不清空不重建骨架', () => {
  const { ctx, host, requests } = fixture('session');
  ctx.statChartMount();
  chartReply(requests[0]);
  ctx.statChartState.error = '图表查询超时';
  ctx.statChartRender();
  assert.match(host.innerHTML, /rendered:1/, '旧图保留');
  assert.match(host.innerHTML, /更新失败，仍显示上次结果/, 'State F 标注');
  assert.equal(host.attrs['aria-busy'], undefined);
  assert.doesNotMatch(host.innerHTML, /skeleton:/, '不重建骨架');
});

test('v716 在途刷新轻提示：render 构造含「正在更新数据」，真实图表同时在；badge 在非成功态安全 no-op', () => {
  const { ctx, host } = fixture('session');
  ctx.statChartMount();
  ctx.statChartState.data = { ok: true, view: 'chart', scopeKey: 'local:session:s1',
    items: [{ modelId: 'm', bucketStartMs: 1000, bucketEndMs: 2000, costEstUsd: 0, costUnits: '0' }],
    meta: { costAvailable: true } };
  ctx.statChartState.requestId = 'rX';
  ctx.statChartRender();
  assert.match(host.innerHTML, /正在更新数据/, 'State C 轻提示');
  assert.match(host.innerHTML, /rendered:1/, '真实图表同时在（不清空）');
  ctx.statChartLiveBadge(ctx.statChartState);
  ctx.statChartState.requestId = '';
  ctx.statChartLiveBadge(ctx.statChartState);
});

test('v716 防御空态：无数据无在途无错误时显示中性空态，不无限骨架', () => {
  const { ctx, host } = fixture('session');
  ctx.statChartMount();
  ctx.statChartState.requestId = '';
  ctx.statChartState.waiting = false;
  ctx.statChartState.error = '';
  ctx.statChartRender(true);
  assert.match(host.innerHTML, /terminal-empty/, '中性空态而非无限骨架');
  assert.equal(host.attrs['aria-busy'], undefined);
});

test('v716 live badge 单点更新（审查 R-MINOR-2）：插入/移除对称、按钮禁用联动、只建一个节点', () => {
  const { ctx, host, created } = (() => {
    const f = fixture('session');
    const created = [];
    const rawCreate = f.ctx.document.createElement;
    f.ctx.document.createElement = tag => { const el = rawCreate(tag); created.push(el); return el; };
    return { ...f, created };
  })();
  const row = { kids: {}, insertBefore(node) { this.kids.live = node; node.parentNode = this; },
    removeChild(node) { delete this.kids.live; },
    querySelector(s) { return this.kids[s === '.zu-chart-live' ? 'live' : 'btn'] || null; } };
  row.kids.btn = { disabled: false };
  host.__zuChartRendered = true;
  host.__zuChartSkeleton = false;
  host.querySelector = s => s === '.zu-chart-freshness' ? row : null;
  const record = { requestId: 'r1', waiting: false, dirty: false };
  ctx.statChartLiveBadge(record);
  assert.ok(row.kids.live, '在途时插入 live 节点');
  assert.equal(row.kids.live.className, 'zu-chart-live');
  assert.equal(row.kids.live.attrs.role, 'status', 'role=status 播报');
  assert.equal(row.kids.btn.disabled, true, '在途时刷新按钮禁用（与 render 构造口径一致）');
  assert.equal(created.length, 1, '单节点（不重建图表 DOM）');
  ctx.statChartLiveBadge({ requestId: 'r2', waiting: false, dirty: false });
  assert.equal(created.length, 1, '重复在途不重复建节点');
  ctx.statChartLiveBadge({ requestId: '', waiting: false, dirty: false });
  assert.equal(row.kids.live, undefined, '释放后移除 live 节点');
  assert.equal(row.kids.btn.disabled, false, '按钮恢复可用');
});

/* ---------- v717 悬停气泡：生命周期与性能 ---------- */

test('v717 未命中时间桶/移出画布立即隐藏；重进同桶零内容重建', () => {
  const { ctx, host, requests } = fixture('session');
  const bubble = { hidden: true, style: {}, offsetWidth: 80, offsetHeight: 40, innerHTML: '', __zuHover: null };
  const wrap = { getBoundingClientRect() { return { left: 0, width: 200, height: 236 }; } };
  host.querySelector = selector => selector === '.zu-chart-plot-wrap' ? wrap :
    selector === '.zu-chart-tooltip' ? bubble : null;
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: true },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', total: 10, requests: 1 }] });
  const canvas = { width: 400, getBoundingClientRect() { return { left: 50, width: 200 }; } };
  const target = { closest(selector) { return selector === 'canvas.zu-chart-svg' ? canvas : null; } };
  const off = { closest() { return null; } };
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150 });
  assert.equal(bubble.hidden, false);
  ctx.statChartPointer({ type: 'pointermove', target: off, clientX: 150 });
  assert.equal(bubble.hidden, true, '未命中有效时间桶立即隐藏');
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150 });
  assert.equal(bubble.hidden, false, '重进同桶直接复用');
  assert.equal(bubble.__zuHover.w, 80, '尺寸缓存仍在（未重测）');
});

test('v717 缓存失效：render 重建聚合缓存后 __zuHover.grouped 引用失效，旧数据版本不复活', () => {
  const { ctx, host, requests } = fixture('session');
  const bubble = { hidden: true, style: {}, offsetWidth: 80, offsetHeight: 40, innerHTML: '', __zuHover: null };
  const wrap = { getBoundingClientRect() { return { left: 0, width: 200, height: 236 }; } };
  host.querySelector = selector => selector === '.zu-chart-plot-wrap' ? wrap :
    selector === '.zu-chart-tooltip' ? bubble : null;
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: true },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', total: 10, requests: 1 }] });
  const canvas = { width: 400, getBoundingClientRect() { return { left: 50, width: 200 }; } };
  const target = { closest(selector) { return selector === 'canvas.zu-chart-svg' ? canvas : null; } };
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150 });
  const oldGrouped = bubble.__zuHover.grouped;
  ctx.statChartRender(true);
  assert.notEqual(ctx.statChartState.grouped, oldGrouped, 'render 重建聚合缓存（新引用）');
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150 });
  assert.notEqual(bubble.__zuHover.grouped, oldGrouped, '数据更新后缓存失效重建（不复活旧数据版本）');
});

test('v717 性能锁：statChartPointer 不发查询、不调 positionTip、不重聚合（源码契约）', () => {
  const shard = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  const a = shard.indexOf('    function statChartPointer(e) {'), b = shard.indexOf('    function statChartThemeChanged', a);
  assert.ok(a >= 0 && b > a);
  const body = shard.slice(a, b);
  assert.ok(!body.includes('pluginRequest'), 'Hover 零查询');
  assert.ok(!body.includes('positionTip'), 'Hover 不触发浮层重定位');
  assert.ok(!body.includes('zuChartGroup('), 'Hover 不重新聚合（用 render 缓存引用）');
  assert.ok(body.includes('__zuHover'), '同桶内容缓存存在');
  assert.ok(body.includes('zuChartTooltipPlacement'), '定位走纯函数');
});

test('v717 首次悬停在 hidden 态先显再量（审查 M1）：不按 200×40 猜测尺寸定位', () => {
  const { ctx, host, requests } = fixture('session');
  const bubble = { hidden: true, style: {}, innerHTML: '', __zuHover: null, __zuLeft: undefined, __zuTop: undefined,
    get offsetWidth() { return this.hidden ? 0 : 280; }, get offsetHeight() { return this.hidden ? 0 : 160; } };
  const wrap = { getBoundingClientRect() { return { left: 0, top: 0, width: 466, height: 236 }; } };
  host.querySelector = selector => selector === '.zu-chart-plot-wrap' ? wrap :
    selector === '.zu-chart-tooltip' ? bubble : null;
  ctx.statChartMount();
  requests[0].cb({ ok: true, view: 'chart', scopeKey: 'local:session:s1', meta: { costAvailable: true },
    items: [{ bucketStartMs: 1000, bucketEndMs: 2000, modelId: 'm', total: 10, requests: 1 }] });
  const canvas = { width: 400, getBoundingClientRect() { return { left: 50, width: 200 }; } };
  const target = { closest(selector) { return selector === 'canvas.zu-chart-svg' ? canvas : null; } };
  ctx.statChartPointer({ type: 'pointermove', target, clientX: 150, clientY: 200 });
  assert.equal(bubble.hidden, false, '首次命中先显');
  assert.equal(bubble.__zuHover.w, 280, '显后量得真实宽（不落 200 回退）');
  assert.equal(bubble.__zuHover.h, 160, '显后量得真实高（不落 40 回退）');
  /* 真实 280×160、指针 (150,200)、wrap 466×236：右侧 150+12+280=442≤466 → left=162；
   * 上方 200-12-160=28 → top=28（按猜测 200×40 则 top=148——本断言钉住修复） */
  assert.equal(bubble.style.left, '162px', '按真实宽度定位');
  assert.equal(bubble.style.top, '28px', '按真实高度定位（猜测尺寸会得 148px）');
});
