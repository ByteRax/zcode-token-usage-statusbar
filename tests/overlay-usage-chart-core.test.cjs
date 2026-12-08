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
  ;const row = rankCtx.statRankRow('turn', { model: 'GLM-5.3-FlashX', requests: 2, total: 100 }, null, true);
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
test('时间轴保留真实间隔，时段选择携带真实桶边界', () => {
  const input = [1000, 2000, 5000].map(t => ({ ...rows[0], bucketStartMs: t, bucketEndMs: t + 1000 }));
  const bins = ctx.zuChartGroup(input, 'model', 'tokens').bins;
  assert.equal(bins[2].endMs, 6000);
  const markup = ctx.zuChartMarkup(input, { metric: 'tokens', split: 'model', bucket: 'hour' });
  assert.match(markup, /data-zu-chart-bucket-select/);
  assert.match(markup, /<option value="5000">/);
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
test('图表模式图标与拆分标签提供可访问名称', () => {
  ctx.zuIcon = (name) => '<svg aria-hidden="true" data-icon="' + name + '"></svg>';
  const html = ctx.zuChartMarkup(rows, { metric: 'tokens', split: 'model' });
  assert.match(html, /data-zu-chart-mode="bars"[^>]*aria-label="柱状"[^>]*><svg aria-hidden="true" data-icon="chartBars"/);
  assert.match(html, /data-zu-chart-mode="line"[^>]*aria-label="折线"[^>]*><svg aria-hidden="true" data-icon="chartLine"/);
  assert.match(html, /zu-chart-split-label">拆分维度/);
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
  assert.match(html, /value="0"[^>]*>[^<]*起点受限/);
  assert.match(html, /data-zu-chart-bucket disabled/);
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

test('时段选项显示年份，并区分夏令时回拨中的两个相同小时', () => {
  const script = `const fs=require('fs'),vm=require('vm'); const c=vm.createContext({});
    vm.runInContext(fs.readFileSync(process.argv[1],'utf8'),c);
    vm.runInContext(fs.readFileSync(process.argv[2],'utf8'),c);
    const first=Date.parse('2024-11-03T05:00:00Z'), second=Date.parse('2024-11-03T06:00:00Z');
    const rows=[first,second].map(t=>({bucketStartMs:t,bucketEndMs:t+3600000,modelId:'m',total:1,requests:1}));
    process.stdout.write(c.zuChartMarkup(rows,{metric:'tokens',split:'model',bucket:'hour'}));`;
  const child = spawnSync(process.execPath, ['-e', script,
    path.join(__dirname, '../src/overlay/05-usage-chart-core.js'), path.join(__dirname, '../src/overlay/05-usage-chart-view.js')],
  { encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' } });
  assert.equal(child.status, 0, child.stderr);
  /* v709（原 v664）：UTC 后缀默认去除；仅本地串重复（夏令时回拨同名小时）的选项追回偏移消歧 */
  assert.match(child.stdout, /<option value="1730610000000">2024\/11\/3 01:00 UTC-04:00<\/option>/);
  assert.match(child.stdout, /<option value="1730613600000">2024\/11\/3 01:00 UTC-05:00<\/option>/);
  const year1 = new Date(2024, 0, 1).getTime(), year2 = new Date(2025, 0, 1).getTime();
  const data = [year1, year2].map(t => ({ ...rows[0], bucketStartMs: t, bucketEndMs: t + 86400000 }));
  const html = ctx.zuChartMarkup(data, { metric: 'tokens', split: 'model', bucket: 'day' });
  assert.match(html, /2024\/1\/1/);
  assert.match(html, /2025\/1\/1/);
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
