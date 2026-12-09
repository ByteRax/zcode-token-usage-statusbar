'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ctx = vm.createContext({});
ctx.ZU_TOKENS = { color: Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['c-chart-' + (i + 1), { host: '--color-usage-chart-' + (i + 1), fallback: 'gray' }])) };
ctx.ZU_TOKENS.color['c-tooltip-tag-text'] = { host: '--color-tooltip-tag-foreground', fallback: '#adadad' };
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-core.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-view.js'), 'utf8'), ctx);

const rows = [
  { bucketStartMs: 100, modelId: 'm1', providerId: 'p1', agent: 'a1', total: 60, requests: 2, input: 50, cacheRead: 30, ratedOutput: 20, ratedGenMs: 1000, ttftSumMs: 100, ttftSamples: 1, costEstUsd: 1, costUnits: '100000000' },
  { bucketStartMs: 200, modelId: 'm1', providerId: 'p2', agent: 'a2', total: 20, requests: 1, input: 10, cacheRead: 5, ratedOutput: 20, ratedGenMs: 3000, ttftSumMs: 300, ttftSamples: 1, costEstUsd: 2, costUnits: '200000000' },
  { bucketStartMs: 100, modelId: 'm2', providerId: 'p1', agent: 'a1', total: 20, requests: 1, input: 10, cacheRead: 0, ratedOutput: 0, ratedGenMs: 0, ttftSumMs: 0, ttftSamples: 0, costEstUsd: 0, costUnits: '0' }
];
test('模型用量排行按总量计算份额、按第一名计算条长', () => {
  const out = ctx.zuChartGroup(rows, 'model', 'tokens');
  assert.equal(out.total, 100);
  assert.equal(out.groups[0].parts[0], 'm1');
  assert.equal(out.groups[0].share, .8);
  assert.equal(out.groups[1].bar, .25);
  assert.equal(out.bins.length, 2);
});
test('速度与延迟按原始分子分母合并，不计算份额', () => {
  const speed = ctx.zuChartGroup(rows, 'model', 'speed');
  assert.equal(speed.groups[0].value, 10);
  assert.equal(speed.groups[0].share, null);
  assert.equal(speed.groups[1].value, null);
  const ttft = ctx.zuChartGroup(rows, 'model', 'ttft');
  assert.equal(ttft.groups[0].value, 200);
});
test('供应商和 Agent 的身份独立；缺失费用不视作零', () => {
  assert.equal(ctx.zuChartGroup(rows, 'modelAt', 'calls').groups.length, 3);
  assert.equal(ctx.zuChartGroup(rows, 'provider', 'tokens').groups.length, 2);
  assert.equal(ctx.zuChartGroup(rows, 'agent', 'tokens').groups.length, 2);
  const noCost = rows.map((r, i) => i ? r : { ...r, costEstUsd: undefined });
  assert.equal(ctx.zuChartGroup(noCost, 'model', 'cost').total, null);
  assert.equal(ctx.zuChartGroup(rows, 'model', 'traffic').groups[0].value, null);
  const noTotal = rows.map((r, i) => i ? r : { ...r, tokensKnown: false });
  assert.equal(ctx.zuChartGroup(noTotal, 'model', 'tokens').total, null);
});
test('费用按整数单位合计，拆分、排序和时间桶不产生浮点尾差', () => {
  const data = Array.from({ length: 1500 }, (_, i) => {
    const units = String((1000000000 + (i * 53749 % 1000000)) * 100);
    return { bucketStartMs: i % 4, bucketEndMs: i % 4 + 1, modelId: 'm' + i,
      providerId: 'p' + i % 7, agent: 'a' + i % 3, costUnits: units,
      costEstUsd: Number(units + 'e-8'), total: 1, requests: 1 };
  });
  const expectedUnits = data.reduce((sum, row) => sum + BigInt(row.costUnits), BigInt('0'));
  const expected = Number(expectedUnits.toString() + 'e-8');
  for (const split of ['model', 'modelAt', 'provider', 'agent']) {
    const out = ctx.zuChartGroup(data, split, 'cost');
    assert.equal(out.total, expected, split + ' 不因排序或拆分改变范围总额');
    assert.equal(out.groups.reduce((sum, group) => sum + group.costUnits, BigInt('0')), expectedUnits);
    for (const group of out.groups) assert.equal(group.share, group.value / expected);
    for (const bin of out.bins) {
      const expectedBucket = data.filter(row => row.bucketStartMs === bin.startMs)
        .reduce((sum, row) => sum + BigInt(row.costUnits), BigInt('0'));
      assert.equal(ctx.zuChartCostSum(bin.parts, Object.keys(bin.parts)), Number(expectedBucket.toString() + 'e-8'));
    }
  }
});
test('费用排行按整数单位比较大金额，缺失值靠后而其他指标不变', () => {
  // 复现真实后端返回的 100 模型 × 2 供应商；两个浮点总额相同，整数单位相差 2。
  const data = [];
  for (let i = 0; i < 100; i++) {
    for (const provider of ['a', 'z']) {
      const units = i === 0 ? (provider === 'a' ? '500000000499999' : '500000000500001') : '500000000000000';
      data.push({ bucketStartMs: 1796227200000, bucketEndMs: 1796313600000,
        modelId: 'm' + String(i).padStart(3, '0'), providerId: provider, agent: '',
        requests: 1, costUnits: units, costEstUsd: Number(units + 'e-8') });
    }
  }
  const out = ctx.zuChartGroup(data, 'provider', 'cost');
  assert.equal(out.groups[0].value, out.groups[1].value, '浮点数抹掉了低位差');
  assert.equal(out.groups[0].parts[0], 'z');
  assert.equal(String(out.groups[0].costUnits), '50000000000500001');
  assert.equal(String(out.groups[1].costUnits), '50000000000499999');
  const unknown = { ...data[0], providerId: 'unknown', costUnits: undefined };
  const withMissing = ctx.zuChartGroup([...data, unknown], 'provider', 'cost');
  assert.equal(withMissing.groups[2].parts[0], 'unknown');
  assert.equal(withMissing.groups[2].value, null);
  const tied = data.map(row => ({ ...row, costUnits: '500000000000000', costEstUsd: 5000000 }));
  assert.equal(ctx.zuChartGroup(tied, 'provider', 'cost').groups[0].parts[0], 'a', '整数相等按身份排序');
  assert.equal(ctx.zuChartGroup(data, 'provider', 'calls').groups[0].parts[0], 'a', '请求次数仍按原规则排序');
});
test('费用提示中的其他项和时段总额按整数单位求和', () => {
  const costs = ['100000000', '100000000', '100000000', '100000000', '100000000',
    '100000000', '10000000', '20000000'];
  const data = costs.map((units, i) => ({ bucketStartMs: 1, bucketEndMs: 2, modelId: 'm' + i,
    providerId: 'p', agent: 'a', costUnits: units, costEstUsd: Number(units + 'e-8') }));
  const out = ctx.zuChartGroup(data, 'model', 'cost');
  const html = ctx.zuChartTooltip(out, out.bins[0], { metric: 'cost', split: 'model', cost: true }, undefined, String);
  assert.match(html, /其他<\/span><b>0\.3<\/b>/);
  assert.match(html, /合计<\/span><b>6\.3<\/b>/);
});
test('费用画布的时段总额和纵轴上限使用整数单位', () => {
  const data = ['10000000', '20000000'].map((units, i) => ({ bucketStartMs: 1, bucketEndMs: 2,
    modelId: 'm' + i, costUnits: units, costEstUsd: Number(units + 'e-8') }));
  const labels = [];
  const paint = { clearRect() {}, fillRect() {}, fillText(text) { labels.push(text); } };
  ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, data,
    { metric: 'cost', split: 'model', mode: 'bars', formatAxis: value => String(value) });
  assert.ok(labels.includes('0.3'));
  assert.ok(!labels.includes('0.30000000000000004'));
});
test('费用单位缺失、不匹配、过大及无 BigInt 均不伪造费用', () => {
  for (const item of [{ ...rows[0], costUnits: undefined }, { ...rows[0], costUnits: '100000001' },
    { ...rows[0], costUnits: '-1' }, { ...rows[0], costUnits: '1'.repeat(318) },
    { ...rows[0], costEstUsd: Infinity }]) {
    assert.equal(ctx.zuChartCostsUsable([item]), false);
    assert.equal(ctx.zuChartGroup([item], 'model', 'cost').total, null);
    const html = ctx.zuChartMarkup([item], { metric: 'cost', split: 'model', cost: true });
    assert.match(html, /data-zu-chart-metric="cost"[^>]* disabled/);
  }
  const hugeUnits = '1' + '0'.repeat(108), huge = { ...rows[0], costUnits: hugeUnits, costEstUsd: 1e100 };
  assert.equal(ctx.zuChartCostsUsable([huge]), true);
  assert.equal(ctx.zuChartGroup([huge], 'model', 'cost').total, 1e100);
  const overflow = { ...rows[0], costUnits: '1' + '0'.repeat(316), costEstUsd: 1e308 };
  assert.equal(ctx.zuChartCostsUsable([overflow, overflow]), false);
  assert.equal(ctx.zuChartGroup([overflow, overflow], 'model', 'cost').total, null);
  const old = vm.createContext({ BigInt: undefined });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-core.js'), 'utf8'), old);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-view.js'), 'utf8'), old);
  assert.equal(old.zuChartCostsUsable(rows), false);
  assert.match(old.zuChartMarkup(rows, { metric: 'cost', split: 'model', cost: true }), /data-zu-chart-metric="cost"[^>]* disabled/);
});
test('图表输出控件、排名和柱／线，转义不可信名称', () => {
  const input = [{ ...rows[0], modelId: '<img src=x onerror=1>' }, ...rows.slice(1)];
  const bars = ctx.zuChartMarkup(input, { metric: 'tokens', split: 'model', mode: 'bars', cost: true, agentAvailable: true });
  assert.match(bars, /data-zu-chart-metric="tokens"/);
  assert.match(bars, /<canvas class="zu-chart-svg"/);
  assert.match(bars, /&lt;img src=x onerror=1&gt;/);
  assert.doesNotMatch(bars, /<img src=x/);
  const line = ctx.zuChartMarkup(input, { metric: 'speed', split: 'model', mode: 'line' });
  assert.match(line, /<canvas class="zu-chart-svg"/);
  const calls = [];
  const paint = { clearRect() {}, beginPath() {}, moveTo() {}, lineTo() { calls.push('line'); },
    stroke() {}, fillRect() { calls.push('rect'); } };
  const canvas = { width: 400, height: 182, getContext: () => paint };
  assert.equal(ctx.zuChartPaint(canvas, input, { metric: 'tokens', split: 'model', mode: 'bars' }), true);
  assert.ok(calls.includes('rect'));
});
test('排名颜色不随其它模型增删变化，且与柱图一致', () => {
  const key = JSON.stringify(['m1']);
  const color = ctx.zuChartColor('model', key);
  const markup = ctx.zuChartMarkup(rows, { metric: 'tokens', split: 'model' });
  const expanded = ctx.zuChartMarkup([{ ...rows[0], modelId: 'a-new' }, ...rows], { metric: 'tokens', split: 'model' });
  // 属性里的 JSON 使用双引号转义。
  const getColor = html => Number(html.match(/data-zu-chart-pick="\[&quot;m1&quot;\]"[^]*?zu-chart-color-(\d)/)?.[1]);
  assert.equal(getColor(markup), color);
  assert.equal(getColor(expanded), color);
  const painted = [];
  const context = { clearRect() {}, fillRect() { painted.push(this.fillStyle); } };
  ctx.getComputedStyle = () => ({ getPropertyValue: name => name });
  ctx.zuChartPaint({ width: 400, height: 182, getContext: () => context }, rows, { metric: 'tokens', split: 'model', mode: 'bars' });
  assert.equal(painted[0], '--color-usage-chart-' + (color + 1));
});
test('模型显示名大小写变化不改变颜色，也不改变下钻条件', () => {
  const lower = { ...rows[0], modelId: 'i\u0307model', modelKey: 'i\u0307model', providerId: 'vendor' };
  const upper = { ...lower, modelId: 'İMODEL' };
  for (const split of ['model', 'modelAt']) {
    const before = ctx.zuChartGroup([lower], split, 'tokens');
    const after = ctx.zuChartGroup([upper], split, 'tokens');
    const first = before.groups[0], second = after.groups[0];
    assert.equal(first.colorKey, second.colorKey, split + ' 使用后端归一身份');
    assert.equal(ctx.zuChartColor(split, first.colorKey), ctx.zuChartColor(split, second.colorKey));
    assert.equal(second.parts[0], 'İMODEL', '展示名保留后端选出的写法');
    assert.deepEqual(JSON.parse(second.key), split === 'model' ? ['İMODEL'] : ['İMODEL', 'vendor']);
    const color = ctx.zuChartColor(split, second.colorKey);
    const markup = ctx.zuChartMarkup([upper], { metric: 'tokens', split });
    assert.ok(markup.includes('data-zu-chart-pick="' + second.key.replace(/"/g, '&quot;') + '"'));
    assert.ok(markup.includes('zu-chart-color-' + color));
    const tooltip = ctx.zuChartTooltip(after, after.bins[0], { metric: 'tokens', split });
    assert.ok(tooltip.includes('zu-chart-color-' + color));
    const painted = [];
    const paint = { clearRect() {}, fillRect() { painted.push(this.fillStyle); } };
    ctx.getComputedStyle = () => ({ getPropertyValue: name => name });
    ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, [upper],
      { metric: 'tokens', split, mode: 'bars' });
    assert.equal(painted[0], '--color-usage-chart-' + (color + 1));
  }
  const legacy = ctx.zuChartGroup([{ ...lower, modelKey: undefined }], 'model', 'tokens');
  assert.equal(legacy.groups[0].colorKey, legacy.groups[0].key, '旧数据使用显示名取色');
});
test('v670 模型排行取色：身份色复用图表调色板（dot 与占比条同色、随模型名稳定）', () => {
  const shard = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  function part(start, end) {
    const a = shard.indexOf(start), b = shard.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, '找到分片函数边界');
    return shard.slice(a, b);
  }
  const styleCtx = vm.createContext({});
  vm.runInContext(part('    function statGroupCore(variant) {', '    /* v300：'), styleCtx);
  for (const variant of ['turn', 'session', 'today', 'project']) {
    const css = styleCtx.statGroupCore(variant), root = '.zu-stat-tip--' + variant;
    /* 图表调色板六色类仍在（排行 dot/fill 与图表 rank/柱线共用同一批身份色） */
    for (let i = 0; i < 6; i++) {
      assert.ok(css.includes(root + ' .zu-chart-color-' + i + '{background:var(--zu-ui-c-chart-'), variant + ' 身份色类 ' + i);
    }
    /* 旧表行号着色与图表在场中性色覆盖随模型表退役 */
    assert.doesNotMatch(css, /--zu-rank-color:/, variant + ' 行号着色体系退役');
    assert.doesNotMatch(css, /zu-model-rank/, variant + ' 旧模型表类不回归');
  }
  /* 行级取色：dot 与 fill 挂同一 zu-chart-color-N，同模型恒同色（hash 只依赖模型名） */
  const rankCtx = vm.createContext({
    statRankMetricOf: () => 'total', statRankPick: {}, ttEsc: x => x, escAttr: x => x,
    L: zh => zh, fmt: v => String(v || 0), countFmt: v => String(v || 0),
    modelTpsText: () => '—', fmtMoney: () => '$0', state: { cost: 0 }, fxqIcon: () => '',
    zuChartColor: (split, key) => {
    let h = 2166136261;
    const text = split + ':' + key;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return (h >>> 0) % 6;
  } });
  vm.runInContext(part('    function statRankDen(models, k) {', '    function statRankRows('), rankCtx)
  ;const row = rankCtx.statRankRow('turn', { model: 'GLM-5.3-FlashX', requests: 2, total: 100 }, 100, true);   /* v727：fill 只在有占比时渲染，夹具给真分母 */
  const dot = row.match(/zu-mr-dot (zu-chart-color-\d)/)[1];
  const fill = row.match(/zu-mr-fill (zu-chart-color-\d)/)[1];
  assert.equal(dot, fill, 'dot 与占比条同色');
  const row2 = rankCtx.statRankRow('turn', { model: 'GLM-5.3-FlashX', requests: 2, total: 100 }, null, true);
  assert.equal(row2.match(/zu-mr-dot (zu-chart-color-\d)/)[1], dot, '同模型取色稳定');
  const row3 = rankCtx.statRankRow('turn', { model: 'claude-sonnet-5', requests: 1, total: 50 }, null, true);
  assert.ok(row3.includes('data-zu-rank-pick="claude-sonnet-5"'), '行携带选中锚');
});

test('v638 分析壳视图门控：明细零画布、rank/trend 挂分片、远端/移动端降级', () => {
  const shard = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  function part(start, end) {
    const a = shard.indexOf(start), b = shard.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, '找到分片函数边界');
    return shard.slice(a, b);
  }
  const plot = ctx.zuChartMarkup(rows, { metric: 'tokens', split: 'model' });
  const empty = ctx.zuChartMarkup([], { metric: 'tokens', split: 'model' });
  const unavailable = ctx.zuChartMarkup(rows, { metric: 'traffic', split: 'model' });
  assert.match(plot, /<canvas class="zu-chart-svg"/);
  assert.doesNotMatch(empty, /<canvas class="zu-chart-svg"/);
  assert.doesNotMatch(unavailable, /<canvas class="zu-chart-svg"/);
  /* v638 建 statAnalysisShell；v711 §10.5：页签收敛「模型排行/趋势分析」（rank/modelrank 并入本地
   * models 视图、与图表能力解耦），仅 trend 受 statChartUnavailableReason 门控——T22 同源断言 */
  const shellWindow = {};   // 宿主域持有引用：stub 读宿主闭包而非 VM 全局（realm 陷阱）
  let shellReason = null;   // 能力桩对齐生产判定链：statAnalysisShell 读 statChartUnavailableReason()
  const shellCtx = vm.createContext({ window: shellWindow, mobileMode: false, statDetailRemoteNow: () => false,
    statChartUnavailableReason: () => shellReason,
    /* v716：shell 骨架经统一标记函数（05-view）与条数适配（07 实例域），切片桩同 lifecycle */
    zuChartLoadingMarkup: (tr, ranks) => 'skeleton:ranks' + ranks, statChartSkeletonRanks: () => 3,
    statAnaKind: k => k, zuDensity: () => 'standard', L: zh => zh, ttEsc: s => s, escAttr: s => s, statAnaPrevBodyH: 0 });   // v709：loading 占位 min-height 读前一视图高度，切片沙箱给无前视图默认
  vm.runInContext(part('    function statAnalysisShell(kind, view, detailHtml, headRightHtml, entries) {', '    /* v202 本轮/今日 tooltip 的模型明细块'), shellCtx);   // v661.4 瓦片函数移至 statAnalysisShell 之前，边界锚后移
  const shellOf = (view, entries) => shellCtx.statAnalysisShell('turn', view, '<table class="t"></table>', '', entries);
  /* 无图表能力：本地视图=单标题模型排行 + 静态不可用说明（不放假 Tab、零图表分片） */
  shellReason = { code: 'old_bridge', text: '趋势暂不可用（主桥未声明图表能力）' };
  assert.match(shellOf('models'), /class="zu-ana-detail"/, '本地视图=调用方明细块');
  assert.match(shellOf('models'), /zu-ana-single-title">模型排行/, '无能力=单标题（不渲染假 Tab）');
  assert.match(shellOf('models'), /data-zu-trend-unavail="old_bridge"/, '趋势不可用=静态真实原因');
  assert.doesNotMatch(shellOf('models'), /zu-chart-section|<canvas|data-zu-ana-view=/, '零图表分片零假按钮（T22）');
  /* 有能力：本地视图照旧（零查询），两语义页签（模型排行/趋势分析），无 rank/modelrank 旧页签 */
  shellReason = null;
  const local = shellOf('models');
  assert.match(local, /class="zu-ana-detail"/, '本地视图仍走明细容器');
  assert.doesNotMatch(local, /zu-chart-section/, '本地视图零图表分片（解耦图表能力）');
  assert.match(local, /data-zu-ana-view="models" role="tab" aria-selected="true"/, '模型排行页签选中');
  assert.match(local, /data-zu-ana-view="trend"/, '趋势分析页签在');
  assert.doesNotMatch(local, /data-zu-ana-view="rank"|zu-ana-subtabs|modelrank/, '旧 rank/modelrank 页签不回归');
  const trend = shellOf('trend');
  assert.match(trend, /zu-chart-section[^"]*" data-zu-chart-kind="turn"/, '趋势视图挂 chart 分片');
  assert.doesNotMatch(trend, /<canvas/, '加载态无画布');
  const allShell = shellCtx.statAnalysisShell('project', 'projects', '<table class="t"></table>', '',
    [['projects', '项目排行'], ['models', '模型排行'], ['trend', '趋势分析']]);
  assert.match(allShell, /data-zu-ana-view="projects"/) ;
  assert.doesNotMatch(allShell, /zu-chart-section/, '全部项目默认项目排行零图表分片');
  /* 远端/移动端：不挂图表、不装假 Tab（静态不可用说明承接） */
  shellCtx.statDetailRemoteNow = () => true;
  shellReason = { code: 'remote', text: '远程会话暂不支持趋势' };
  assert.doesNotMatch(shellOf('trend'), /zu-chart-section/, '远端不挂图表');
  assert.match(shellOf('models'), /data-zu-trend-unavail="remote"/, '远端本地视图照常+静态说明');
  shellCtx.mobileMode = true;
  shellReason = { code: 'mobile', text: '移动端远控暂不支持趋势' };
  assert.doesNotMatch(shellOf('trend'), /zu-chart-section/, '移动端不挂载图表');
});
test('身份缺失的排行不伪装成可筛选项', () => {
  const html = ctx.zuChartMarkup([{ ...rows[0], providerId: '' }], { metric: 'tokens', split: 'provider' });
  assert.match(html, /data-zu-chart-pick="\[&quot;&quot;\]"[^>]*disabled/);
  for (const part of [' model', 'model\n', 'm'.repeat(121)]) assert.equal(ctx.zuChartPartsFilterable([part]), false);
  assert.equal(ctx.zuChartPartsFilterable(['model', 'vendor']), true);
});
test('关闭费用时排行不展示费用，缓存命中率按输入计算', () => {
  const render = opts => ctx.zuChartMarkup(rows, opts, undefined, (v, metric) => metric === 'cost' ? 'COST:' + v : String(v));
  const on = render({ metric: 'tokens', split: 'model', cost: true });
  const off = render({ metric: 'tokens', split: 'model', cost: false });
  assert.match(on, /COST:3/);
  assert.doesNotMatch(off, /COST:/);
  assert.doesNotMatch(off, /costUnits|100000000|200000000/);
  assert.match(off, /缓存命中 58%/);
});
test('时间轴保留真实间隔（v715：时段下拉退役，桶边界仍由聚合保留）', () => {
  const input = [1000, 2000, 5000].map(t => ({ ...rows[0], bucketStartMs: t, bucketEndMs: t + 1000 }));
  const bins = ctx.zuChartGroup(input, 'model', 'tokens').bins;
  assert.equal(bins[2].endMs, 6000, '真实桶边界由聚合保留（Hover/选中下钻口径）');
  const markup = ctx.zuChartMarkup(input, { metric: 'tokens', split: 'model', bucket: 'hour' });
  assert.doesNotMatch(markup, /data-zu-chart-bucket-select|zu-chart-bucket-detail|<option/, '时段下拉路径退役');
  const xs = [];
  const paint = { clearRect() {}, fillRect(x) { xs.push(x); } };
  ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, input, { metric: 'tokens', split: 'model', mode: 'bars' });
  assert.ok(Math.abs((xs[2] - xs[1]) / (xs[1] - xs[0]) - 3) < 1e-9);
  assert.equal(ctx.zuChartHitTest(input, { metric: 'tokens', split: 'model', mode: 'bars' }, 400, xs[0] + 14).startMs, 1000);
  assert.equal(ctx.zuChartHitTest(input, { metric: 'tokens', split: 'model', mode: 'bars' }, 400, 250), null);
});
test('纵轴留足文字和柱宽，刻度不重叠且命中与绘制一致', () => {
  const input = Array.from({ length: 8 }, (_, i) => ({ ...rows[0], bucketStartMs: 1700000000000 + i * 86400000,
    bucketEndMs: 1700000000000 + (i + 1) * 86400000 }));
  const bars = [], labels = [];
  const paint = { clearRect() {}, fillRect(x, y, width) { bars.push({ x, width }); },
    measureText(text) { return { width: String(text).length * 8 }; },
    fillText(text, x, y) { labels.push({ text, x, y, align: this.textAlign }); } };
  const canvas = { width: 400, height: 236, getContext: () => paint, getBoundingClientRect: () => ({ width: 280 }) };
  const options = { metric: 'tokens', split: 'model', mode: 'bars', bucket: 'day', formatAxis: () => '123456789' };
  ctx.zuChartPaint(canvas, input, options);
  const axis = labels.filter(label => label.align === 'right');
  const dates = labels.filter(label => label.align === 'center');
  assert.ok(bars[0].x > axis[0].x + 5, '首柱与纵轴文字留有间距');
  assert.ok(axis[0].x - 72 >= 0, '最长纵轴文字在画布内');
  assert.ok(dates.length > 2, '宽度允许时显示中间日期');
  for (let i = 1; i < dates.length; i++) {
    assert.ok(dates[i].x - dates[i].text.length * 4 > dates[i - 1].x + dates[i - 1].text.length * 4, '日期标签不重叠');
  }
  for (let i = 0; i < bars.length; i++) {
    const hit = ctx.zuChartHitTest(input, options, 400, bars[i].x + bars[i].width / 2, null, canvas.__zuChartGeometry);
    assert.equal(hit.startMs, input[i].bucketStartMs);
  }
});
test('图表模式图标与拆分组 aria 提供可访问名称（v715：拆分文字标签退役）', () => {
  ctx.zuIcon = (name) => '<svg aria-hidden="true" data-icon="' + name + '"></svg>';
  const html = ctx.zuChartMarkup(rows, { metric: 'tokens', split: 'model' });
  assert.match(html, /data-zu-chart-mode="bars"[^>]*aria-label="柱状"[^>]*><svg aria-hidden="true" data-icon="chartBars"/);
  assert.match(html, /data-zu-chart-mode="line"[^>]*aria-label="折线"[^>]*><svg aria-hidden="true" data-icon="chartLine"/);
  assert.match(html, /role="group" aria-label="拆分维度"/, '拆分组键盘/读屏能力保留（aria/role）');
  assert.doesNotMatch(html, /zu-chart-split-label|拆分维度</, '拆分维度文字标签退役');
  delete ctx.zuIcon;
});
test('纪元截断时段可查看数值但不可筛选，亚毫秒排行明确禁用', () => {
  const input = [
    { ...rows[0], bucketStartMs: 0, bucketEndMs: 3600000, bucketClipped: true, bucketDrillable: false },
    { ...rows[0], bucketStartMs: 3600000, bucketEndMs: 7200000, bucketClipped: false, bucketDrillable: true }
  ];
  const grouped = ctx.zuChartGroup(input, 'model', 'tokens');
  assert.equal(ctx.zuChartBucketDrillable(grouped.bins[0]), false);
  assert.equal(ctx.zuChartBucketDrillable(grouped.bins[1]), true);
  const html = ctx.zuChartMarkup(input, { metric: 'tokens', split: 'model', bucket: 'hour', rankDrillable: false });
  assert.doesNotMatch(html, /data-zu-chart-bucket|<option/, '时段下拉退役（v715）：桶只经 Hover/选中查看');
  assert.match(html, /部分时段受时间边界限制/);
  assert.match(html, /排行无法查看请求/);
  assert.match(html, /data-zu-chart-pick="\[&quot;m1&quot;\]"[^>]*disabled/);
  assert.match(ctx.zuChartTooltip(grouped, grouped.bins[0], { metric: 'tokens', split: 'model', bucket: 'hour' }), /时段起点受时间范围限制/);
});
test('图表筛选时段使用与查询库一致的跨平台时间上界', () => {
  assert.equal(ctx.ZU_CHART_MS_MAX, 32503680000000);
  assert.equal(ctx.zuChartValidMs(ctx.ZU_CHART_MS_MAX - 1), true);
  assert.equal(ctx.zuChartValidMs(ctx.ZU_CHART_MS_MAX), false);
  assert.equal(ctx.zuChartBucketDrillable({ startMs: 1000, endMs: ctx.ZU_CHART_MS_MAX - 1 }), true);
  assert.equal(ctx.zuChartBucketDrillable({ startMs: 1000, endMs: ctx.ZU_CHART_MS_MAX }), false);
});
test('v640.1 DPR>1：绘制走 CSS 逻辑像素（backing store 放大不改变坐标语义）', () => {
  /* 探针在 VM 上下文内运行（fragment 顶层函数挂 context 全局；-e 模块作用域看不到） */
  const script = `const fs=require('fs'),vm=require('vm'); const c=vm.createContext({ devicePixelRatio: 2 });
    vm.runInContext(fs.readFileSync(process.argv[1],'utf8'),c);
    vm.runInContext(fs.readFileSync(process.argv[2],'utf8'),c);
    vm.runInContext(\`const __t=[], __b=[];
      const paint = { clearRect() {}, fillRect(x, y, w) { __b.push({ x, w }); },
        setTransform(a, b, c2, d) { __t.push([a, b, c2, d]); },
        measureText() { return { width: 10 }; }, fillText() {} };
      const canvas = { width: 400, height: 236, getContext: () => paint, getBoundingClientRect: () => ({ width: 400 }) };
      const items = Array.from({ length: 4 }, (_, i) => ({ bucketStartMs: 1000 + i * 1000, bucketEndMs: 2000 + i * 1000,
        modelId: 'm', total: 10 + i, requests: 1 }));
      zuChartPaint(canvas, items, { metric: 'tokens', split: 'model', mode: 'bars', formatAxis: v => String(Math.round(v)) });
      c__snapshot = { transforms: __t, bars: __b };\`.replace('c__snapshot', '__out'), c);
    process.stdout.write(JSON.stringify(c.__out));`;
  const child = spawnSync(process.execPath, ['-e', script,
    path.join(__dirname, '../src/overlay/05-usage-chart-core.js'), path.join(__dirname, '../src/overlay/05-usage-chart-view.js')],
  { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const out = JSON.parse(child.stdout);
  assert.deepEqual(out.transforms[0], [2, 0, 0, 2], 'backing store 按 dpr=2 setTransform');
  for (const b of out.bars) {
    assert.ok(b.x >= 0 && b.x + b.w <= 400 + 1, '柱坐标留在 CSS 逻辑宽内（v640.1 回归钉：var 遮蔽曾放大 2 倍裁掉右半）: ' + JSON.stringify(b));
  }
});

test('时段选项与夏令时消歧随下拉退役（zuChartBucketOptions 已删除）', () => {
  /* v715：时段下拉与 zuChartBucketOptions 一起退役；跨年带年份由 zuChartTimeLabel(detailed) 承担 */
  assert.ok(!/function zuChartBucketOptions/.test(
    fs.readFileSync(path.join(__dirname, '../src/overlay/05-usage-chart-view.js'), 'utf8')), 'zuChartBucketOptions 定义已删');
  const html = ctx.zuChartMarkup([{ ...rows[0], bucketStartMs: 1000 }], { metric: 'tokens', split: 'model' });
  assert.doesNotMatch(html, /<option|zu-chart-bucket/, '零时段下拉残留');
});
test('可加指标折线将缺席组画为零，未知值与速度缺样本仍断线', () => {
  const data = [
    { ...rows[0], modelId: 'a', bucketStartMs: 1000, total: 10 },
    { ...rows[0], modelId: 'b', bucketStartMs: 2000, total: 10 },
    { ...rows[0], modelId: 'a', bucketStartMs: 3000, total: 10 },
  ];
  function paths(input, metric) {
    let current = [];
    const paths = [];
    const paint = { clearRect() {}, beginPath() { current = []; }, moveTo(x, y) { current.push(['M', x, y]); },
      lineTo(x, y) { current.push(['L', x, y]); }, stroke() { paths.push(current); } };
    ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, input, { metric, split: 'model', mode: 'line' });
    return paths;
  }
  const tokenPath = paths(data, 'tokens')[0];
  assert.deepEqual(tokenPath.map(p => p[0]), ['M', 'L', 'L']);
  assert.equal(tokenPath[1][2], 160, '无该模型请求的中间时段绘到零轴');
  const speedPath = paths(data, 'speed').find(p => p.length === 2 && p[0][0] === 'M' && p[1][0] === 'M');
  assert.deepEqual(speedPath.map(p => p[0]), ['M', 'M'], '速度无样本时断线');
  const unknown = data.map((r, i) => i === 1 ? { ...r, tokensKnown: false } : r);
  assert.deepEqual(paths(unknown, 'tokens')[0].map(p => p[0]), ['M', 'M'], '存在未知用量时整桶不伪装完整');
});
test('单个时段的折线仍绘制数据点', () => {
  let points = 0;
  const paint = { clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() { points++; }, fill() {} };
  ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, [rows[0]], { metric: 'tokens', split: 'model', mode: 'line' });
  assert.equal(points, 1);
});
test('悬停排行时突出其序列，其余分组减弱', () => {
  const alpha = [];
  const paint = { clearRect() {}, fillRect() { alpha.push(this.globalAlpha); } };
  ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, rows,
    { metric: 'tokens', split: 'model', mode: 'bars', highlight: JSON.stringify(['m2']) });
  assert.ok(alpha.includes(1));
  assert.ok(alpha.includes(.2));
});
test('时段提示显示真实分组值、合并图中的其他项并转义名称', () => {
  const data = Array.from({ length: 8 }, (_, i) => ({ ...rows[0], modelId: i ? 'm' + i : '<unsafe>',
    bucketStartMs: 1000, bucketEndMs: 2000, total: 8 - i }));
  const grouped = ctx.zuChartGroup(data, 'model', 'tokens');
  const html = ctx.zuChartTooltip(grouped, grouped.bins[0], { metric: 'tokens', split: 'model', bucket: 'hour' });
  assert.match(html, /&lt;unsafe&gt;/);
  assert.doesNotMatch(html, /<unsafe>/);
  assert.match(html, /其他/);
  assert.match(html, /<b>3<\/b>/, '其余两组之和');
  assert.match(html, /合计<\/span><b>36<\/b>/, '合计包含全部八组');
  assert.doesNotMatch(html, /m6|m7/, '提示与图中合并方式一致');
});
test('多分组的其他项在柱图、折线和提示中使用同一主题颜色', () => {
  const data = Array.from({ length: 8 }, (_, i) => ({ ...rows[0], modelId: 'm' + i, total: 8 - i }));
  const grouped = ctx.zuChartGroup(data, 'model', 'tokens');
  const html = ctx.zuChartTooltip(grouped, grouped.bins[0], { metric: 'tokens', split: 'model' });
  assert.match(html, /zu-chart-other/);
  const css = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  assert.ok(css.includes('.zu-chart-other{background:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad))}'));
  for (const themeColor of ['#123456', '#abcdef', '']) {
    ctx.getComputedStyle = () => ({ getPropertyValue: name => name === '--color-tooltip-tag-foreground' ? themeColor : '' });
    const bars = [], lines = [];
    const paint = { clearRect() {}, fillRect() { bars.push(this.fillStyle); }, beginPath() {},
      moveTo() {}, lineTo() {}, stroke() { lines.push(this.strokeStyle); } };
    const canvas = { width: 400, height: 182, getContext: () => paint };
    ctx.zuChartPaint(canvas, data, { metric: 'tokens', split: 'model', mode: 'bars' });
    ctx.zuChartPaint(canvas, data, { metric: 'tokens', split: 'model', mode: 'line' });
    assert.equal(bars.at(-1), themeColor || '#adadad');
    assert.equal(lines.at(-1), themeColor || '#adadad');
  }
});
test('悬停提示尊重费用开关，未知值不伪造为零', () => {
  const data = [{ ...rows[0], bucketStartMs: 1000, tokensKnown: false }];
  const tokens = ctx.zuChartGroup(data, 'model', 'tokens');
  assert.match(ctx.zuChartTooltip(tokens, tokens.bins[0], { metric: 'tokens', split: 'model' }), /<b>—<\/b>/);
  assert.match(ctx.zuChartTooltip(tokens, tokens.bins[0], { metric: 'tokens', split: 'model' }), /合计<\/span><b>—<\/b>/);
  const cost = ctx.zuChartGroup(data, 'model', 'cost');
  assert.equal(ctx.zuChartTooltip(cost, cost.bins[0], { metric: 'cost', split: 'model', cost: false }), '');
  const markup = ctx.zuChartMarkup(data, { metric: 'cost', split: 'model', cost: false }, undefined,
    (v, metric) => metric === 'cost' ? 'SECRET' : String(v));
  assert.doesNotMatch(markup, /SECRET/);
});

/* ---------- v715 回归 ---------- */

test('v715 Nice Scale 纵轴：步长 1/2/2.5/5×10ⁿ、坐标恒从 0、防御分支（R-M1/R-M2）', () => {
  assert.deepEqual([...ctx.zuChartNiceScale(100, 'tokens', 5).ticks], [0, 20, 40, 60, 80, 100], 'peak=100 → 0..100 步 20');
  const mid = ctx.zuChartNiceScale(13, 'tokens', 5);
  assert.equal(mid.step, 5, 'peak=13 → 步 5（2.5 会产生 7 刻度超出 4–6 约束）');
  assert.deepEqual([...mid.ticks], [0, 5, 10, 15]);
  assert.equal(mid.min, 0, '坐标恒从 0 起');
  const tiny = ctx.zuChartNiceScale(1e-7, 'tokens', 5);
  assert.ok(tiny.ticks.length >= 4 && tiny.ticks.length <= 7 && tiny.ticks.every(t => Number.isFinite(t) && t >= 0), '极小峰值经相对精度清洗（R-M1）');
  const big = ctx.zuChartNiceScale(Number.MAX_VALUE, 'tokens', 5);
  assert.ok(Number.isFinite(big.max) && big.ticks.length < 32 && big.ticks.every(Number.isFinite), 'MAX_VALUE 溢出防御（R-M2：界钳回+长度帽）');
  assert.equal(ctx.zuChartNiceScale(0, 'tokens', 5).max, 0, '非正峰值退空轴');
  const clamped = ctx.zuChartNiceScale(100, 'tokens', 99);
  assert.ok(clamped.ticks.length <= 8, 'targetTicks 钳 2..8');
});

test('v715 指标白名单收敛：扩展指标安全回退 null', () => {
  for (const m of ['input', 'output', 'cache_read', 'cache_write', 'reasoning', 'bare_input', 'cache_hit']) {
    assert.equal(ctx.zuChartGroup(rows, 'model', m), null, m + ' 已退役');
  }
});

test('v715 工具栏单行三组：A 指标+B 拆分靠左、spring、C 类型靠右；删除项不回归', () => {
  const html = ctx.zuChartMarkup(rows, { metric: 'tokens', split: 'model', cost: true, agentAvailable: true, sourceAvailable: true });
  const iMetric = html.indexOf('data-zu-chart-metric='), iSplit = html.indexOf('data-zu-chart-split='),
    iSpring = html.indexOf('zu-chart-spring'), iMode = html.indexOf('data-zu-chart-mode=');
  assert.ok(iMetric >= 0 && iMetric < iSplit && iSplit < iSpring && iSpring < iMode, 'A→B→spring→C 顺序');
  assert.match(html, /role="group" aria-label="图表指标"/);
  assert.match(html, /role="group" aria-label="图表类型"/);
  assert.match(html, /<canvas class="zu-chart-svg"/);
  assert.doesNotMatch(html, /zu-chart-metric-ext|data-zu-chart-metric-select|更多指标/);
  assert.doesNotMatch(html, /zu-chart-split-label|zu-chart-bucket|data-zu-chart-bucket|查看该时段请求/);
  for (const m of ['tokens', 'cost', 'calls', 'speed', 'ttft', 'traffic']) {
    assert.match(html, new RegExp('data-zu-chart-metric="' + m + '"'));
  }
});

test('v715 Y 轴动态宽度：最小 34px、实测刻度+6px、上限 width-70', () => {
  const bins = [{ startMs: 0, endMs: 1 }, { startMs: 1, endMs: 2 }];
  assert.equal(ctx.zuChartGeometry(bins, 400, 0).left, 34, '零刻度宽=最小 34');
  assert.equal(ctx.zuChartGeometry(bins, 400, 28).left, 34, '28+6=34 仍在最小档');
  assert.equal(ctx.zuChartGeometry(bins, 400, 100).left, 106, '实测 100+6=106');
  assert.equal(ctx.zuChartGeometry(bins, 100, 100).left, 30, '窄画布封顶 width-70');
});

test('v715 绘制刻度走 Nice Scale（右对齐轴文本=刻度集，网格同行数）', () => {
  const labels = [], strokes = [];
  const paint = { clearRect() {}, fillRect() {}, fillText(text, x, y) { if (this.textAlign === 'right') labels.push(text); },
    setLineDash() {}, beginPath() {}, moveTo() {}, lineTo(x, y) { if (y === 0 || y === 160) strokes.push(y); }, stroke() { strokes.push('line'); } };
  const items = Array.from({ length: 4 }, (_, i) => ({ ...rows[0], bucketStartMs: 1000 + i * 1000, bucketEndMs: 2000 + i * 1000, total: 100 }));
  ctx.zuChartPaint({ width: 400, height: 182, getContext: () => paint }, items,
    { metric: 'tokens', split: 'model', mode: 'bars', formatAxis: v => String(v) });
  assert.deepEqual(labels, ['0', '20', '40', '60', '80', '100'], 'peak=100 → 0..100 步 20');
});

test('v715 statGroupCore 样式锁：局部变量、svg 轴字号、spring、删除规则不回归', () => {
  const shard = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  const a = shard.indexOf('    function statGroupCore(variant) {'), b = shard.indexOf('    /* v300：', a);
  assert.ok(a >= 0 && b > a);
  const styleCtx = vm.createContext({});
  vm.runInContext(shard.slice(a, b), styleCtx);
  const css = styleCtx.statGroupCore('turn');
  assert.ok(css.includes('--zu-chart-font-control:calc(var(--ui-font-size,14px) - 2px)'), '控制字号变量');
  assert.ok(css.includes('--zu-chart-font-aux:calc(var(--ui-font-size,14px) - 3px)'), '辅助字号变量');
  assert.ok(css.includes('--zu-chart-font-axis:calc(var(--ui-font-size,14px) - 3px)'), '轴字号变量');
  assert.ok(css.includes('--zu-chart-tab-h:24px'), 'Tab 高变量');
  assert.ok(css.includes('.zu-chart-section{margin:6px 0;padding:8px'), '容器 6px 0 / 内边距 8px');
  assert.ok(css.includes('.zu-chart-svg{display:block;width:100%;min-width:280px;height:236px;font-size:var(--zu-chart-font-axis'), 'svg 高 236+轴字号');
  assert.ok(css.includes('.zu-chart-fresh-info{flex:1 1 auto;min-width:0}'), '辅助行左信息吃剩余空间');
  assert.ok(css.includes('.zu-chart-spring{flex:1 1 12px;min-width:12px}'), 'spring 撑开类型组靠右');
  assert.ok(css.includes('min-height:var(--zu-chart-tab-h,24px)'), 'Tab 高 24px');
  assert.doesNotMatch(css, /\.zu-chart-bucket|\.zu-chart-metric-ext|\.zu-chart-split|\.zu-chart-split-label/);
  assert.ok(!/function statChartBucketInfo/.test(shard), 'statChartBucketInfo 定义已删');
  assert.ok(!/addEventListener\("(?:change|focusin)", statChartBucketInfo\)/.test(shard), 'change/focusin 注册已删');
});

/* ---------- v716 Skeleton 加载体验 ---------- */

test('v716 视觉状态推导：六态互斥完备，只读既有字段（变异锁）', () => {
  const V = ctx.zuChartVisualState;
  assert.equal(V(null), 'empty', '空记录=防御空态');
  assert.equal(V({}), 'empty');
  assert.equal(V({ requestId: 'r1' }), 'loading', '在途无数据=骨架');
  assert.equal(V({ waiting: true }), 'loading', '等待在途槽=骨架');
  assert.equal(V({ data: { items: [] } }), 'ready');
  assert.equal(V({ data: {}, requestId: 'r1' }), 'refreshing', '有数据在途=无感刷新');
  assert.equal(V({ data: {}, waiting: true }), 'refreshing');
  assert.equal(V({ error: 'x' }), 'error', '无数据错误=终态错误');
  assert.equal(V({ error: 'x', data: {} }), 'refresh-error', '有数据错误=保留旧图');
  assert.equal(V({ error: '', requestId: '' }), 'empty', '无在途无错无数据=空态');
  assert.equal(V({ requestId: '' }), 'empty', '全空字段=防御空态');
  assert.equal(V({ dirty: true }), 'loading', '限频等待重查=骨架（不伪装空态）');
  assert.equal(V({ data: {}, dirty: true }), 'refreshing', '旧数据待重查=无感刷新');
});

test('v716 骨架标记：结构复用成功态类名、零虚构数据、占位不进读屏、条数钳 2..3', () => {
  const html = ctx.zuChartLoadingMarkup((zh, en) => zh, 3);
  for (const cls of ['zu-chart-loading', 'zu-chart-freshness', 'zu-chart-fresh-info', 'zu-chart-controls',
    'zu-chart-spring', 'zu-chart-body', 'zu-chart-plot', 'zu-chart-ranks', 'zu-chart-skl-line', 'zu-chart-track']) {
    assert.ok(html.includes(cls), '复用成功态类名：' + cls);
  }
  assert.equal((html.match(/zu-chart-skl-line/g) || []).length, 5, '五条网格虚线');
  assert.equal((html.match(/aria-hidden="true"/g) || []).length, 3, '三个区块容器占位不进读屏');
  assert.equal((html.match(/role="status"/g) || []).length, 1, '唯一读屏节点');
  assert.match(html, /正在加载趋势数据/);
  assert.match(html, /正在准备图表/);
  assert.doesNotMatch(html, /<button|<canvas/, '无假按钮零画布、不进焦点序列');
  assert.doesNotMatch(html, /zu-chart-bucket|更多指标|zu-chart-metric-ext|data-zu-chart-metric-select|查看该时段请求|zu-chart-split-label/, '已删除控件不回归');
  assert.doesNotMatch(html, /t\/s|%|¥/, '零虚构统计值/时间戳/费用');
  assert.equal((ctx.zuChartLoadingMarkup(null, 7).match(/zu-chart-skl-rank/g) || []).length, 3);
  assert.equal((ctx.zuChartLoadingMarkup(null, 2).match(/zu-chart-skl-rank/g) || []).length, 2);
  assert.equal((ctx.zuChartLoadingMarkup(null).match(/zu-chart-skl-rank/g) || []).length, 3);
  assert.ok(html.length > 200, '本沙箱无 zuIcon：守卫路径结构仍完整');
});

test('v716 终态标记：错误带真实原因可重试、空态中性无按钮，消息转义', () => {
  const err = ctx.zuChartErrorMarkup(zh => zh, '图表查询超时', true);
  assert.match(err, /zu-chart-terminal/);
  assert.match(err, /图表查询超时/);
  assert.match(err, /请重新加载趋势数据/);
  assert.match(err, /data-zu-chart-refresh/, '重试沿用现有委托与限频');
  assert.ok(!ctx.zuChartErrorMarkup(zh => zh, '图表暂不可用', false).includes('data-zu-chart-refresh'), '无重试开关时零按钮');
  assert.doesNotMatch(ctx.zuChartErrorMarkup(zh => zh, '<img src=x onerror=1>', true), /<img/, '原因文本转义');
  const empty = ctx.zuChartEmptyMarkup(zh => zh);
  assert.match(empty, /zu-chart-terminal/);
  assert.match(empty, /当前范围暂无趋势数据/);
  assert.doesNotMatch(empty, /<button/);
  assert.doesNotMatch(empty, /加载|失败|超时/, '空态不显示失败也不伪装加载');
});

test('v716 statGroupCore 骨架样式锁：动画参数、reduced-motion、236px 等高、Token 作用域', () => {
  const shard = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  const a = shard.indexOf('    function statGroupCore(variant) {'), b = shard.indexOf('    /* v300：', a);
  assert.ok(a >= 0 && b > a);
  const styleCtx = vm.createContext({});
  vm.runInContext(shard.slice(a, b), styleCtx);
  const css = styleCtx.statGroupCore('session');
  assert.ok(css.includes('@keyframes zu-chart-skl-pulse{0%,100%{opacity:.55}50%{opacity:1}}'), '呼吸动画：0.55↔1');
  assert.ok(css.includes('@keyframes zu-chart-skl-spin{to{transform:rotate(360deg)}}'), '转圈动画注册');
  assert.ok(css.includes('zu-chart-skl-pulse 1.65s ease-in-out 150ms infinite'), 'P0 参数：1.65s/ease-in-out/150ms 延迟');
  assert.ok(/@media \(prefers-reduced-motion:reduce\)\{.*animation:none\}\}/.test(css), 'reduced-motion 停全部加载动画');
  assert.ok(css.includes('.zu-chart-skl-plot{position:relative;display:flex;flex-direction:column;justify-content:space-between;height:236px'), '绘图区 236px 与成功态等高');
  assert.ok(css.includes('.zu-chart-loading{position:relative'), '骨架容器定位（status 角标锚）');
  assert.ok(css.includes('.zu-chart-live{display:inline-flex'), '刷新轻提示节点样式');
  assert.ok(css.includes('.zu-chart-terminal{'), '终态容器样式');
  assert.ok(css.includes('.zu-chart-terminal .zu-chart-refresh'), '重试按钮沿用刷新样式');
  for (const r of css.split('}').filter(x => x.includes('zu-chart-skl') || x.includes('zu-chart-live') || x.includes('zu-chart-terminal'))) {
    assert.match(r, /\.zu-stat-tip--session|@keyframes|@media/, '规则限定统计卡作用域：' + r.slice(0, 60));
  }
});

test('v716 三入口统一：生产分片无裸文本 Loading，shell/mount/render 走同一标记', () => {
  const shard = fs.readFileSync(path.join(__dirname, '../src/overlay/07-instance-render-and-tips.js'), 'utf8');
  assert.ok(!shard.includes('正在加载图表'), '裸 Loading 文本三处全退役');
  assert.equal((shard.match(/zuChartLoadingMarkup\(L,/g) || []).length, 3, 'shell/mount/render 三入口调用统一标记');
  assert.ok(shard.includes('function statChartLiveBadge'), '刷新轻提示单点更新函数');
  assert.ok(shard.includes('更新失败，仍显示上次结果'), 'State F 保留旧图文案');
  assert.ok(shard.includes('function statChartSkeletonRanks'), '骨架条数有限适配');
  assert.ok(!/textContent = L\("正在加载/.test(shard), '任何入口不回退 textContent Loading');
});

/* ---------- v717 悬停气泡：智能定位 + 零布局位移 ---------- */

test('v717 定位纯函数：右侧优先/左翻/同桶方向保持/垂直上下翻/边界钳制/非法输入防御', () => {
  const P = ctx.zuChartTooltipPlacement;
  const base = { bubbleWidth: 200, bubbleHeight: 100, boundsWidth: 800, boundsHeight: 236, gap: 12 };
  let r = P({ ...base, pointerX: 100, pointerY: 150 });
  assert.equal(r.left, 112); assert.equal(r.top, 38); assert.equal(r.placement, 'right', '右侧 12px + 鼠标上方 12px');
  r = P({ ...base, pointerX: 700, pointerY: 150 });
  assert.equal(r.placement, 'left', '右侧装不下自动左翻');
  assert.equal(r.left, 488, '左翻 = px-gap-bw');
  r = P({ ...base, pointerX: 700, pointerY: 150, prefer: 'right' });
  assert.equal(r.placement, 'left', 'prefer 右但右侧确实放不下仍左翻');
  r = P({ ...base, pointerX: 700, pointerY: 150, prefer: 'left' });
  assert.equal(r.placement, 'left', '同桶保持已选左方向');
  r = P({ ...base, pointerX: 620, pointerY: 150, prefer: 'left' });
  assert.equal(r.placement, 'left', '左侧仍放得下时 prefer 生效');
  r = P({ ...base, pointerX: 100, pointerY: 8, bubbleHeight: 100 });
  assert.equal(r.top, 20, '顶部放不下翻到鼠标下方');
  r = P({ ...base, pointerX: 100, pointerY: 230 });
  assert.equal(r.top, 118, '上方足够时优先上方');
  r = P({ ...base, pointerX: 100, pointerY: 118 });
  assert.ok(r.top >= 0 && r.top + 100 <= 236, '钳制在可视边界内');
  r = P({ ...base, pointerX: 400, pointerY: 118, bubbleWidth: 700, bubbleHeight: 300 });
  assert.ok(r.left >= 0 && r.left + 700 <= 800, '水平钳回可视边界、不扩展滚动');
  assert.equal(r.top, 0, '气泡高于容器时贴顶钳 0（极端降级不产生负坐标）');
  const bad = P({ ...base, pointerX: NaN, pointerY: undefined });
  assert.equal(bad.top, 12, '非法输入退 0 防御（不产生 NaN，翻到指针下方）');
  assert.ok(Number.isFinite(bad.left) && Number.isFinite(bad.top), '输出恒为有限数');
  const zero = P({ pointerX: 50, pointerY: 50 });
  assert.ok(zero.left >= 0 && zero.top >= 0, '零尺寸气泡不炸');
});

test('v717 气泡 markup：标题行（日期+指标名）、合计分隔行、行结构与转义', () => {
  const grouped = ctx.zuChartGroup(rows, 'model', 'tokens');
  const bin = grouped.bins[0];
  const html = ctx.zuChartTooltip(grouped, bin, { metric: 'tokens', split: 'model' }, zh => zh, v => String(v));
  assert.match(html, /zu-chart-tooltip-title"><b>[^<]+<\/b><span>Token<\/span>/, '标题行：日期左 + 指标名右');
  assert.match(html, /zu-chart-tooltip-row zu-chart-tooltip-total"><span>合计<\/span><b>/, '合计行带分隔类');
  assert.match(html, /zu-chart-color-\d/, '身份色点');
  const evil = ctx.zuChartGroup([{ ...rows[0], modelId: '<img src=x>' }], 'model', 'tokens');
  assert.doesNotMatch(ctx.zuChartTooltip(evil, evil.bins[0], { metric: 'tokens', split: 'model' }, zh => zh, v => String(v)), /<img/, '不可信名称转义');
  for (const [m, name] of [['cost', '费用'], ['calls', '请求'], ['speed', '速度'], ['ttft', '首字耗时']]) {
    const g2 = ctx.zuChartGroup(rows, 'model', m === 'cost' ? 'tokens' : m);
    assert.match(ctx.zuChartTooltip(g2, g2.bins[0], { metric: m, split: 'model', cost: true }, zh => zh, v => String(v)),
      new RegExp('<span>' + name + '</span>'), '指标名随切换变化：' + m);
  }
});

test('v717 markup 结构：plot-wrap 定位层与 plot 滚动层分离，tooltip 挂 wrap 直下', () => {
  const html = ctx.zuChartMarkup(rows, { metric: 'tokens', split: 'model' });
  const iWrap = html.indexOf('<div class="zu-chart-plot-wrap"><div class="zu-chart-plot">');
  const iCanvas = html.indexOf('<canvas class="zu-chart-svg"');
  const iPlotEnd = html.indexOf('</div><div class="zu-chart-tooltip" aria-hidden="true" hidden></div></div>');
  assert.ok(iWrap >= 0, 'wrap 包 plot 结构');
  assert.ok(iWrap < iCanvas, 'canvas 在 plot 内');
  assert.ok(iPlotEnd > iCanvas, 'tooltip 与 plot 平级（wrap 直下），不受 plot overflow-x 裁切');
  assert.ok(html.indexOf('zu-chart-plot-wrap') < html.indexOf('zu-chart-ranks'), 'ranks 在 wrap 之外');
});
