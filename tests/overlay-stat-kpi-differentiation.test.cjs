const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v534 统计卡差异化 KPI 与轻量分析：
 * 构成条四条门控、Token 格占比提示（分母=卡总量）、fxTip 三行（估算非账单 / 匹配层级 /
 * 多供应商）继续生效。
 * v638 Usage Inspector 3.0：
 * 规模行三格/范围说明/耗时行/工具注记分别迁元信息行规模段、zu-ins-scope 次级段、
 * 扩展区性能组与请求组；估价迁核心摘要键值（fxqIcon 随行）；趋势/分布直跳迁分析壳
 * 趋势入口与扩展区百分位链接。字段集合、口径、门控、缺失显 — 不伪造 0 不变。
 * v711 Usage Inspector 3.1（specs/stat-inspector-3.md §10，显式 supersede 相冲突条款）：
 * 范围说明再迁头部 .zu-scope-btn/.zu-scope-pop（取代 zu-ins-scope 次级段，§10.4）；
 * 工具/重试/错误改活动摘要原子项、扩展区去重（§10.3）；构成条改 .zu-comp-fill 连续
 * raw 宽度 + 四档语义色（取代旧单档 success 色，§10.2，真实 0 画 0% 在轨）。 */

const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const { getNamedSlice } = require('./helpers/overlay-extract.cjs');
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

const MODELS2 = [
  { model: 'glm-big', requests: 1, total: 1000, cost_usd: 0.5, avg_tps: 66.6 },
  { model: 'glm-small', requests: 1, total: 200 },
];

function baseData(over) {
  const d = {
    session: {
      sid: 's1', turns: 3, total: 500, input: 400, output: 100, cache_read: 300, requests: 4,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200,
      models: MODELS2.map(m => ({ ...m, total: m.total === 1000 ? 300 : m.total })),
    },
    last: { tps: 0 },
    last_turn: {
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900, reasoning: 60,
      started: 1, ended: 2,
      avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      tools_source: 'turn_usage', tool_calls: 0, retries: 1, tool_errors: 0,
      models: MODELS2.map(m => ({ ...m })),
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, requests: 5,
      turns: 2, sessions: 1, started: 1, last_at: 2,
      avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
      models: [{ model: 'glm-big', requests: 5, total: 4000, cost_usd: 1.2, avg_tps: 88.1 }],
    },
  };
  if (over && over.last_turn) Object.assign(d.last_turn, over.last_turn);
  if (over && over.session) Object.assign(d.session, over.session);
  if (over && over.today) Object.assign(d.today, over.today);
  return d;
}

function ctxSeed(patch) {
  const seed = Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, (patch && patch.state) || {}),
  });
  if (patch && patch.ctx) patch.ctx(seed);
  return seed;
}

function renderCard(data, variant, patch) {
  const ctx = vm.createContext(ctxSeed(patch));
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers, ctx);
  const needle = variant === 'project' ? 'zu-stat-tip--project"' : 'class="zu-stat-tip zu-stat-tip--' + variant + '"';
  const tip = ctx.html(data).tips.filter(Boolean).find(t => t.includes(needle));
  assert.ok(tip, variant + ' card renders');
  return { tip, ctx };
}

const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');
function withProject(data) {
  data.session.project = {
    started: 1, last_at: 2, total: 900, input: 600, output: 300, cache_read: 200,
    sessions: 2, turns: 3, requests: 8, tool_calls: 1, retries: 0,
    avg_duration_ms: 1200, avg_ttft_ms: 500, duration_ms: 4000,
    models: [{ model: 'glm-big', requests: 5, total: 700, cost_usd: 0.7, avg_tps: 55.1 }],
  };
  return data;
}

test('v638 §2 本轮卡元信息规模段：请求次数/本轮模型数/工具调用（tools_source 证据门控）', () => {
  const raw = noStyle(renderCard(baseData(), 'turn').tip);
  assert.match(raw, /zu-ins-mp">2 次请求/);
  assert.match(raw, /zu-ins-mp">2 个模型/, '模型数=非空数组长度');
  assert.match(raw, /zu-ins-mp">0 次工具/, 'turn_usage 来源下真实 0 显 0');
  /* v638：估价从「四格费用行」迁为核心摘要键值，费用 ? 图标（fxqIcon）随键值标签在场 */
  const costRaw = noStyle(renderCard(baseData({ last_turn: { cost_usd: 0.5 } }), 'turn').tip);
  assert.match(costRaw, /<span title="预估费用">估价<\/span><svg class="tip-fxq"[^]*data-mscope="本轮"/, '估价键值带计价范围 ? 图标');
  const fb = noStyle(renderCard(baseData({ last_turn: { tools_source: 'fallback', tool_calls: 0 } }), 'turn').tip);
  assert.doesNotMatch(fb, /次工具/, '回退帧无证据省段不冒充 0');
  const missD = baseData();
  delete missD.last_turn.tools_source;
  const missing = noStyle(renderCard(missD, 'turn').tip);
  assert.doesNotMatch(missing, /次工具/, '旧快照缺 tools_source 省段');
  const noModels = noStyle(renderCard(baseData({ last_turn: { models: [] } }), 'turn').tip);
  assert.doesNotMatch(noModels, /个模型/, '空数组（价表降级）省段不当 0');
});

test('v638 §2 会话/今日/项目元信息规模段（活跃会话 != null 门控不变）', () => {
  const sess = noStyle(renderCard(baseData(), 'session').tip);
  assert.match(sess, /zu-ins-mp">4 次请求/);
  assert.match(sess, /zu-ins-mp">3 轮对话/);
  assert.match(sess, /zu-ins-mp">2 个模型/);
  assert.doesNotMatch(sess, /请求轮数|请求会话/, 'v302 跨范围标签已替换');
  const noSessModels = noStyle(renderCard(baseData({ session: { models: undefined } }), 'session').tip);
  assert.doesNotMatch(noSessModels, /个模型/, 'models 缺键省段不伪造');
  const today = noStyle(renderCard(baseData(), 'today').tip);
  assert.match(today, /zu-ins-mp">2 轮请求/, '今日轮数沿用现名现口径');
  assert.match(today, /zu-ins-mp">1 个活跃会话/, '活跃会话 != null 才显');
  const bareToday = noStyle(renderCard(baseData({ today: { turns: null, sessions: null } }), 'today').tip);
  assert.doesNotMatch(bareToday, /轮请求|活跃会话/, '旧远端快照缺轮数/会话数省段不伪造 0');
  const proj = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.match(proj, /zu-ins-mp">3 轮请求/);
  assert.match(proj, /zu-ins-mp">2 个会话/);
});

test('v711 §10.4 范围说明迁头部可访问按钮+轻弹层：本轮两片段、会话一片段、独立于放大镜详情入口', () => {
  const raw = noStyle(renderCard(withProject(baseData()), 'turn').tip);
  /* 范围说明在 .zu-scope-btn/.zu-scope-pop（头部、独立于 .zu-detail-btn），不再占元信息行次级段 */
  // v922：按钮追加 data-zu-ident 身份属性（范围弹层与拆分浮层共用身份门）——合法契约变更；
  // v922.2（J F-5）：agentUsage.turn.anchor 缺失时以本轮基座 lt 的 turn_id/ended 兜底（本夹具 lt.ended=2 → anchor=:2）
  assert.match(raw, /<button type="button" class="zu-scope-btn" data-zu-scope-toggle="turn" data-zu-ident="turn\|sid=s1\|anchor=:2" aria-expanded="false" aria-controls="zu-scope-pop-turn" title="所属会话累计 3 轮 · 所属项目 2 个会话">最近完成轮次<\/button>/, '范围按钮=状态徽标文字，title=完整说明');
  assert.match(raw, /<div class="zu-scope-pop" id="zu-scope-pop-turn" data-zu-scope-pop="turn" role="status" aria-live="polite" hidden>所属会话累计 3 轮 · 所属项目 2 个会话<\/div>/, '弹层文本=两片段 · 连接（默认收起）');
  assert.doesNotMatch(raw, /zu-ins-scope/, '旧元信息行范围次级段不回归');
  assert.match(raw, /zu-detail-btn/, '放大镜详情入口保留（不被范围说明劫持）');
  const noProj = baseData();
  noProj.session.project = undefined;
  const bareTip = noStyle(renderCard(noProj, 'turn').tip);
  assert.match(bareTip, /所属会话累计 3 轮/, '轮数片段仍在');
  assert.doesNotMatch(bareTip, /所属项目/, '项目缺失时片段省略不伪造');
  const sessTip = noStyle(renderCard(withProject(baseData()), 'session').tip);
  assert.match(sessTip, /data-zu-scope-pop="session" role="status" aria-live="polite" hidden>所属项目 2 个会话</, '会话卡只有项目片段');
  assert.doesNotMatch(sessTip, /所属会话累计/, '会话卡不重复轮数说明');
  const todayTip = noStyle(renderCard(baseData(), 'today').tip);
  assert.match(todayTip, /data-zu-scope-pop="today" role="status" aria-live="polite" hidden>本地今日自然日内全部已完成请求合计</, '今日卡弹层=本地自然日说明');
  const projTip = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.doesNotMatch(projTip, /zu-scope-btn/, '项目卡范围=头部双 Tab，无范围说明按钮');
});

test('v534 §3 耗时行新标签与口径 title（四卡同型）', () => {
  for (const v of ['turn', 'session', 'today']) {
    const raw = noStyle(renderCard(baseData(), v).tip);
    assert.match(raw, /平均首字延迟/, v + ' 平均首字延迟瓦片');
    assert.match(raw, /累计请求耗时/, v + ' 累计请求耗时瓦片');
    assert.doesNotMatch(raw, /平均延迟|>总耗时</, v + ' 旧标签替换');
  }
  const proj = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.match(proj, /平均首字延迟/, 'project 性能瓦片照常');
  assert.match(proj, /累计请求耗时/, 'project 累计耗时瓦片照常');
  const ctxEn = vm.createContext(Object.assign({}, RENDER_CTX, {
    state: { lang: 'en', cost: 1, show: { turn: true, win: true, today: true, proj: true } },
    L: (zh, en2) => en2,
  }));
  vm.runInContext(bandHelpers, ctxEn);
  vm.runInContext(helpers, ctxEn);
  const enTip = ctxEn.html(baseData()).tips.filter(Boolean).find(t => t.includes('zu-stat-tip--turn'));
  assert.match(enTip, /Avg TTFT/, '59fc8b78：英文窄档溢出修复缩写');
  assert.match(enTip, /Total req\. time/);
  assert.match(enTip, /Sum of per-request durations/, '口径 title 在瓦片根');
});

test('v711 §10.3 工具/重试/错误=活动摘要原子项，扩展区同义指标去重（representedMetricIds）', () => {
  const sessData = baseData();
  sessData.session.tool_calls = 2;
  sessData.session.retries = 3;
  const withBlock = noStyle(renderCard(sessData, 'session').tip);
  /* 活动摘要承载（数字+单位不可拆原子项；重试带语义类，>0 才显示） */
  assert.match(withBlock, /zu-ins-mp">2 次工具</, '工具在活动摘要');
  assert.match(withBlock, /zu-ins-mp zu-ins-act-retry">3 次重试</, '重试在活动摘要');
  /* 同义指标已由活动摘要呈现 → 扩展区自动去重（不重复瓦片） */
  assert.doesNotMatch(withBlock, /<div class="zu-ext-tl">工具调用</, '扩展区不再重复工具调用瓦片');
  assert.doesNotMatch(withBlock, /<div class="zu-ext-tl">重试</, '扩展区不再重复重试瓦片');
  /* 用户规格（2026-12-07）：「按用量排序」行删除，注记在活动摘要不受影响 */
  assert.doesNotMatch(withBlock, /data-zu-sortfiller|按用量排序/, '不再渲染排序兜底文案');
  const bare = JSON.parse(JSON.stringify(sessData));
  bare.session.models = undefined;
  const noBlock = noStyle(renderCard(bare, 'session').tip);
  assert.doesNotMatch(noBlock, /zu-pj-mhead/);
  assert.match(noBlock, /zu-ins-mp">2 次工具</, '无模型块时活动摘要工具项仍在');
  const turnTip = noStyle(renderCard(baseData(), 'turn').tip);
  assert.match(turnTip, /zu-ins-mp">0 次工具</, 'turn_usage 来源下真实 0 显 0');
  assert.match(turnTip, /zu-ins-mp zu-ins-act-retry">1 次重试</, '本轮卡重试在活动摘要');
  assert.doesNotMatch(turnTip, /<div class="zu-ext-tl">重试</, '扩展区去重：重试瓦片不回归');
  assert.doesNotMatch(turnTip, /工具调用/, '本轮卡扩展区不含工具调用段（0 不显，活动摘要才承载）');
  const turnNoBlock = JSON.parse(JSON.stringify(baseData()));
  turnNoBlock.last_turn.models = undefined;
  const turnBare = noStyle(renderCard(turnNoBlock, 'turn').tip);
  assert.doesNotMatch(turnBare, /工具调用/, '本轮卡无模型块时扩展区仍无工具段');
  assert.match(turnBare, /zu-ins-mp zu-ins-act-retry">1 次重试</);
  const todayNoBlock = JSON.parse(JSON.stringify(baseData()));
  todayNoBlock.today.models = undefined;
  todayNoBlock.today.retries = 7;
  const todayBare = noStyle(renderCard(todayNoBlock, 'today').tip);
  assert.match(todayBare, /zu-ins-mp zu-ins-act-retry">7 次重试</, '今日卡重试独立入活动摘要');
  assert.doesNotMatch(todayBare, /<div class="zu-ext-tl">重试</, '今日卡扩展区去重');
});

test('v711 §10.2 构成条：.zu-comp-fill 连续 raw 宽度 + 四档语义色；四条门控反例继续有效', () => {
  const good = noStyle(renderCard(baseData(), 'turn').tip);
  assert.match(good, /<div class="zu-comp-bar zu-comp-cache" aria-hidden="true"><span class="zu-comp-fill zu-cache-high" style="width:90%">/, 'cache_read/input=90%（raw 连续宽度 + high 档色）');
  assert.match(good, /<div class="zu-comp-bar zu-comp-think" aria-hidden="true"><span class="zu-comp-fill" style="width:30%">/, 'reasoning/output=30%（连续比例）');
  const cases = [
    ['分母 0', { input: 0, cache_read: 100 }],
    ['分子缺失', { input: 1000, cache_read: undefined }],
    ['分子非有限', { input: 1000, cache_read: NaN }],
    ['分子为负', { input: 1000, cache_read: -5 }],
    ['分子超分母', { input: 1000, cache_read: 2000 }],
  ];
  for (const [name, over] of cases) {
    const raw = noStyle(renderCard(baseData({ last_turn: over }), 'turn').tip);
    assert.doesNotMatch(raw, /zu-comp-bar zu-comp-cache/, name + ' 不画缓存条');
  }
  const thinkNeg = noStyle(renderCard(baseData({ last_turn: { output: 200, reasoning: -1 } }), 'turn').tip);
  assert.doesNotMatch(thinkNeg, /zu-comp-bar zu-comp-think/, '负思考分子不画条');
  const style = renderCard(baseData(), 'turn').tip.match(/<style>[\s\S]*?<\/style>/)[0];
  /* 四档语义色取代旧单档 success 色：深/浅双挂载（本夹具 vm 无 ZU_TOKENS → 常量回退位） */
  assert.match(style, /\.zu-comp-fill\.zu-cache-high\{background:var\(--zu-cache-high-d,#40d19a\)!important\}/, 'high 档深色');
  assert.match(style, /\.zu-cache-high\{color:var\(--zu-cache-high-d,#40d19a\)!important\}/, '命中率文本同档');
  assert.match(style, /\.zusage-tip-root\.zu-light:has\(\.zu-stat-tip--turn\) \.zu-stat-tip--turn \.zu-comp-fill\.zu-cache-high,\.zusage-tip-root:has\(\.zu-stat-tip--turn\.zu-light\) \.zu-stat-tip--turn \.zu-comp-fill\.zu-cache-high\{background:var\(--zu-cache-high-l,#166534\)!important\}/, '浅色双挂载（两种 :has 形态并联）');
  assert.match(style, /\.zu-comp-bar\.zu-comp-think \.zu-comp-fill\{background:var\(--zu-ui-c-tooltip-tag-text,var\(--color-tooltip-tag-foreground,#a6a6a6\)\)!important\}/, '思考条保持中性色');
  assert.doesNotMatch(style, /zu-comp-cache\{background:var\(--zu-ui-c-success/, '旧单档 success 色不回归');
});

test('v711 §10.2 构成条零值语义：真实 0 画 0% 在轨、微小值连续宽度不吞、缺失不画条', () => {
  /* cache_read=0（input>0）是真实 0：画 width:0% 在轨 + vlow 档；命中率瓦片显 0%（缺失≠0 语义不变） */
  const zeroTip = noStyle(renderCard(baseData({ last_turn: { input: 1000, cache_read: 0, output: 200, reasoning: 0 } }), 'turn').tip);
  assert.match(zeroTip, /<span class="zu-comp-fill zu-cache-vlow" style="width:0%">/, '真实 0 画 0% 在轨条（vlow 档）');
  assert.doesNotMatch(zeroTip, /zu-comp-bar zu-comp-think/, 'reasoning=0 不画思考条（有效性与 >0 门控不变）');
  assert.match(zeroTip, /data-zu-cache-state="valid" data-zu-cache-band="very-low">0%<\/div>/, '命中率瓦片真实 0 显 0%（缺失显 — 不变）');
  /* 微小值按连续 raw 宽度呈现（不再按四舍五入 0% 吞条）；命中率文本不把正值舍成 0% */
  const tinyTip = noStyle(renderCard(baseData({ last_turn: { input: 1000, cache_read: 4, output: 300, reasoning: 1 } }), 'turn').tip);
  assert.match(tinyTip, /<span class="zu-comp-fill zu-cache-vlow" style="width:0\.4%">/, '4/1000 连续宽度 0.4%（不按舍入 0% 吞）');
  assert.match(tinyTip, /<span class="zu-comp-fill" style="width:0\.3333%">/, '1/300 连续宽度 0.3333%');
  assert.match(tinyTip, /data-zu-cache-band="very-low">0\.40%<\/div>/, '命中率文本显 0.40%（v712 展示实际：两位截断不把正值舍成 0%，也不用 <1%）');
  const onePctTip = noStyle(renderCard(baseData({ last_turn: { input: 1000, cache_read: 5, output: 200, reasoning: 1 } }), 'turn').tip);
  assert.match(onePctTip, /<span class="zu-comp-fill zu-cache-vlow" style="width:0\.5%">/, '5/1000 连续宽度 0.5%');
  assert.match(onePctTip, /<span class="zu-comp-fill" style="width:0\.5%">/, '1/200 连续宽度 0.5%');
  assert.match(onePctTip, /data-zu-cache-band="very-low">1%<\/div>/, '命中率文本 1%（band 比较不跨档）');
  /* 缺失（null/undefined）行为不变：不画条 */
  const { ctx } = renderCard(baseData(), 'turn');
  assert.equal(ctx.statCompBar(null, 1000, 'cache'), '', 'null 仍返回空串');
  assert.equal(ctx.statCompBar(undefined, 1000, 'think'), '', 'undefined 仍返回空串');
});

test('v670 排行占比：模型行以全模型合计为分母（原始数值），项目表仍以卡总量为分母', () => {
  /* Σmodels=1200：排行行占比按全模型合计（20%→1200 的 83%），折叠/排序不改分母 */
  const d2 = baseData();
  d2.last_turn.total = 5000;
  const raw2 = noStyle(renderCard(d2, 'turn').tip);
  assert.match(raw2, /<span class="zu-mr-val" title="1000">1000<\/span>/, '主数值=格式化值');
  const shares = (raw2.match(/<span class="zu-mr-r"><span>(\d+)%<\/span>/g) || []).map(x => parseInt(x.replace(/^<span class="zu-mr-r"><span>/, '')));
  assert.deepEqual(shares, [83, 17], '1000/1200=83%、200/1200=17%（全模型合计为分母）');
  assert.doesNotMatch(raw2, /占总量 20%|占总量 4%/, '不再以卡总量 5000 为分母');
  const d4 = baseData();
  d4.last_turn.models = [{ model: 'x', requests: 1, total: 0 }];
  const raw4 = noStyle(renderCard(d4, 'turn').tip);
  assert.doesNotMatch(raw4, /zu-mr-bar"[^]*?width/, 'total=0 不出占比条');
  const single = noStyle(renderCard(baseData(), 'today').tip);
  assert.match(single, /<span class="zu-mr-val" title="4000">4000<\/span>/, '单模型保留主数值');
  assert.match(single, /<span class="zu-mr-r"><span>100%<\/span>/, '单模型占比 100%');
  const project = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.match(project, /<span class="zu-mr-r"><span>100%<\/span>/, '项目模型排行同以全模型合计为分母（单模型=100%）');
  // 项目明细表（pj-table）仍走 statTokCell：卡总量分母、原有门控不变
  const { ctx } = renderCard(baseData(), 'turn');
  assert.match(ctx.statTokCell(50, 100, 'Tokens'), /title="占总量 50%"[^>]*><span class="zu-tok-value">50<span class="zu-tok-share">占总量 50%<\/span>/);
  ctx.L = (_zh, en) => en;
  assert.match(ctx.statTokCell(50, 100, 'Tokens'), /title="50% of total"[^>]*><span class="zu-tok-value">50<span class="zu-tok-share">50% of total<\/span>/);
  assert.doesNotMatch(ctx.statTokCell(50, 0, 'Tokens'), /zu-tok-share|title=/, '分母为 0 不生成占比');
});
test('v670 排行分母与占比守卫：无效数值不出条不出占比', () => {
  const { ctx } = renderCard(baseData(), 'turn');
  assert.equal(ctx.statRankDen([{ total: 50 }, { total: 150 }], 'total'), 200, '可加指标=原始数值合计');
  assert.equal(ctx.statRankDen([{ requests: 3 }, { requests: 5 }], 'requests'), 8);
  assert.equal(ctx.statRankDen([{ avg_tps: 40 }, { avg_tps: 80 }, { avg_tps: 0 }], 'avg_tps'), 80, '速度=有效最大值');
  assert.equal(ctx.statRankDen([{ avg_tps: 0 }, { avg_tps: -1 }], 'avg_tps'), null, '无有效速度=无分母');
  assert.equal(ctx.statRankDen([{ total: NaN }, {}], 'total'), null, '无有效数值=无分母');
  assert.equal(ctx.statRankShareText(50, 200), '25%');
  assert.equal(ctx.statRankShareText(50, 0), '', '分母 0 不出占比');
  assert.equal(ctx.statRankShareText(-1, 200), '', '负值不出占比');
  assert.equal(ctx.statRankShareText(NaN, 200), '', 'NaN 不出占比');
  /* 变异补杀（M4）：0 值模型不出「0%」占比文字（空段整体不渲染） */
  assert.equal(ctx.statRankShareText(0, 200), '', '0 值不出占比文字');
  /* 变异补杀（复审 m-4）：avg_tps 不可加指标=有效最大值相对比较（markup 级） */
  const { ctx: ctxTps } = renderCard(baseData(), 'turn');
  ctxTps.statSortSt.turn = { k: 'avg_tps', dir: 'desc' };
  const dTps = baseData();
  dTps.last_turn.models = [
    { model: 'fast', requests: 1, total: 300, avg_tps: 120 },
    { model: 'slow', requests: 1, total: 900, avg_tps: 30 },
  ];
  const tpsTip = noStyle(ctxTps.html(dTps).tips.filter(Boolean).find(t => t.includes('zu-stat-tip--turn')));
  const tpsWidths = (tpsTip.match(/zu-mr-fill zu-chart-color-\d" style="width:(\d+)%"/g) || []).map(x => parseInt(x.match(/width:(\d+)%/)[1]));
  assert.deepEqual(tpsWidths, [100, 25], 'avg_tps 条=各值/有效最大值（120 与 30/120），与用量占比无关');
  assert.doesNotMatch(tpsTip, /<span class="zu-mr-r"><span>/, '速度指标右侧不出占比文字（不误导总量）');
  /* 变异补杀（M5）：占比条宽度=各自真实占比（不是恒 100%） */
  const dBar = baseData();
  const barTip = noStyle(renderCard(dBar, 'turn').tip);
  const barWidths = (barTip.match(/zu-mr-fill zu-chart-color-\d" style="width:(\d+)%"/g) || []).map(x => parseInt(x.match(/width:(\d+)%/)[1]));
  assert.deepEqual(barWidths, [83, 17], '1000/1200=83%、200/1200=17%（原始数值占比，非恒 100%）');
  /* 变异补杀（M19）：缺 cost_usd 模型按费用排序时主数值显 —（不显假 0/undefined） */
  const { ctx: ctxCost } = renderCard(baseData(), 'turn');
  ctxCost.statSortSt.turn = { k: 'cost', dir: 'desc' };
  const dCost = baseData();
  dCost.last_turn.models = [{ model: 'priced', requests: 1, total: 400, cost_usd: 0.5 }, { model: 'unpriced', requests: 1, total: 600 }];
  const costTip = noStyle(ctxCost.html(dCost).tips.filter(Boolean).find(t => t.includes('zu-stat-tip--turn')));
  const unpricedSeg = costTip.slice(costTip.indexOf('title="unpriced"'));
  assert.match(unpricedSeg, /<span class="zu-mr-val">—<\/span>/, '缺价主数值显 —（raw 空不带 title）');
  const pricedSeg = costTip.slice(costTip.indexOf('title="priced"'), costTip.indexOf('title="unpriced"'));
  assert.match(pricedSeg, /<span class="zu-mr-val" title="0\.5">\$0\.50<\/span>/, '有价主数值=费用');
});
test('v534 §7 fxTip 三行：估算声明恒显、tier 缺省省行、providers>1 才显示', () => {
  const fxHelpers = sliceOverlay('  function fxTipHTML(info) {', '  function showFxTip(el, info) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
  function fxTip(info) {
    const ctx = vm.createContext({
      state: { data: { fx: { rate: 7.25, source: 'er-api.com' } } },
      L: (zh) => zh, zuMoney: (n) => '$' + n,
    });
    vm.runInContext(fxHelpers, ctx);
    return ctx.fxTipHTML(info);
  }
  const base = fxTip({ type: 'default' });
  assert.match(base, /按当前牌价估算，非账单/, '声明行恒显');
  assert.doesNotMatch(base, /匹配层级|计价供应商/, '无模型上下文不带层级/供应商行');
  const r1 = { input: 1, output: 2, cache_read: 0.1, cache_write: 1, tier: 'exact' };
  const t1 = fxTip({ type: 'model', model: 'm1', rates: r1 });
  assert.match(t1, /匹配层级<\/b><span>精确牌价/, 'exact→精确牌价');
  const t2 = fxTip({ type: 'model', model: 'm1', rates: { ...r1, tier: 'fuzzy' } });
  assert.match(t2, /近似牌价/);
  const t3 = fxTip({ type: 'model', model: 'm1', rates: { ...r1, tier: 'default' } });
  assert.match(t3, /默认牌价/);
  const t4 = fxTip({ type: 'model', model: 'm1', rates: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 } });
  assert.doesNotMatch(t4, /匹配层级/, '旧快照缺 tier 省行');
  const p1 = fxTip({ type: 'model', model: 'm1', rates: { ...r1, providers: 3 } });
  assert.match(p1, /该模型在本范围对应 3 个供应商，显示价为首个供应商的牌价/);
  const p2 = fxTip({ type: 'model', model: 'm1', rates: { ...r1, providers: 1 } });
  assert.doesNotMatch(p2, /计价供应商/, '单一 provider 不显示');
});

test('v534 §7 fxTip scope 型（多模型卡）同样可达层级/供应商两行；06 分派器透传 rates', () => {
  const fxHelpers = sliceOverlay('  function fxTipHTML(info) {', '  function showFxTip(el, info) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
  function fxTip(info) {
    const ctx = vm.createContext({
      state: { data: { fx: { rate: 7.25, source: 'er-api.com' } } },
      L: (zh) => zh, zuMoney: (n) => '$' + n,
    });
    vm.runInContext(fxHelpers, ctx);
    return ctx.fxTipHTML(info);
  }
  const scope = fxTip({ type: 'scope', count: 2, scope: '本会话', rates: { input: 1, output: 2, cache_read: 0.1, cache_write: 1, tier: 'fuzzy', providers: 3 } });
  assert.match(scope, /计价范围/, 'scope 型仍显示计价范围行');
  assert.match(scope, /匹配层级<\/b><span>近似牌价/, 'scope 型层级行（用量最多模型）');
  assert.match(scope, /该模型在本范围对应 3 个供应商/, 'scope 型供应商行');
  assert.doesNotMatch(scope, /class="zu-model-fit"/, 'scope 型不出单模型牌价行');
  const scopeBare = fxTip({ type: 'scope', count: 2, scope: '本会话', rates: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 } });
  assert.doesNotMatch(scopeBare, /匹配层级|计价供应商/, '旧快照缺键仍省行');
  const scopeNoRates = fxTip({ type: 'scope', count: 2, scope: '本会话' });
  assert.match(scopeNoRates, /按当前牌价估算，非账单/);
  assert.doesNotMatch(scopeNoRates, /匹配层级|计价供应商/, '无 rates 不出两行');
  /* 06 分派器两处副本（tip/subPanel）scope 分支透传 rates——fxqIcon 已随 data-rates 带用量最多模型上下文。
   * v535：修 A10-r2 N-1 无效转义（'\$&' 是元字符序列等于整匹配，断言恒真）——改字面串计数 + 端到端探针用例 */
  const disp = readOverlayPart('06-instance-dom-and-styles.js');
  const branch = '{ type: "scope", count: mc, scope: q.getAttribute("data-mscope") || "", rates: parsed }';
  assert.equal(disp.split(branch).length - 1, 2, '两处分派器（tip/subPanel）都透传 rates（字面计数，无正则歧义）');
});

test('v535 端到端探针：icon 属性 → 06 分派 → 01 fxTipHTML，多模型卡两行齐出且取用量最多模型', () => {
  const fxHelpers = sliceOverlay('  function fxTipHTML(info) {', '  function showFxTip(el, info) {', { file: 'src/overlay/01-git-and-doc-tooltips.js' });
  const { ctx } = renderCard(baseData(), 'turn');
  /* 生成端：fxqIcon 带双模型（用量最多者携 tier=exact 与 providers=5） */
  const icon = ctx.fxqIcon([
    { model: 'glm-top', total: 900, rates: { input: 1, output: 2, cache_read: 0.1, cache_write: 1, tier: 'exact' }, providers: 5 },
    { model: 'glm-small', total: 100, rates: { input: 9, output: 9, cache_read: 9, cache_write: 9, tier: 'default' } },
  ], '本轮');
  /* 分派端：按 06 分派器同一路径读属性（mc>1 → scope 型 + 透传 rates） */
  const attr = (name) => { const m = icon.match(new RegExp(name + '="([^"]*)"')); return m ? m[1] : ''; };
  const mc = parseInt(attr('data-mcount') || '1', 10) || 1;
  assert.ok(mc > 1, '双模型 → scope 型');
  const dr = attr('data-rates');
  const parsed = JSON.parse(dr.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  const info = { type: 'scope', count: mc, scope: '本轮', rates: parsed };
  /* 消费端：fxTipHTML 对 scope 型渲染两行，取的是用量最多模型的 tier/providers */
  const fxCtx = vm.createContext({
    state: { data: { fx: { rate: 7.25, source: 'er-api.com' } } },
    L: (zh) => zh, zuMoney: (n) => '$' + n,
  });
  vm.runInContext(fxHelpers, fxCtx);
  const html = fxCtx.fxTipHTML(info);
  assert.match(html, /计价范围/, 'scope 型计价范围行');
  assert.match(html, /匹配层级<\/b><span>精确牌价/, '层级=用量最多模型的 exact（非 second 的 default）');
  assert.match(html, /该模型在本范围对应 5 个供应商/, '供应商数=用量最多模型');
  assert.doesNotMatch(html, /class="zu-model-fit"/, '不渲染单模型牌价行');
});

test('v534 modelsBlock 行内 ? 复用 fxqIcon：providers 随 data-rates 捎带', () => {
  const { ctx } = renderCard(baseData(), 'turn');
  const html = ctx.modelsBlock([{ model: 'm1', total: 10, requests: 1, cost_usd: 0.5, rates: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 }, providers: 4 }]);
  const m = html.match(/data-rates="([^"]*)"/);
  assert.ok(m, 'icon 带 data-rates');
  assert.equal(JSON.parse(m[1].replace(/&quot;/g, '"')).providers, 4, 'providers 捎带与主路径对齐');
  assert.match(html, /data-mcount="1"/, '单模型语境不变（气泡仍走模型牌价行）');
});

test('占比四舍五入为 0% 不生成提示，tiny 档无短条', () => {
  const d = baseData();
  d.last_turn.total = 5000;
  d.last_turn.models = [{ model: 'tiny-model', requests: 1, total: 4 }];
  const raw = noStyle(renderCard(d, 'turn').tip);
  assert.doesNotMatch(raw, /title="占总量|zu-tok-share/, '4/5000→0% 不生成提示');
  const style = renderCard(baseData(), 'turn').tip.match(/<style>[\s\S]*?<\/style>/)[0];
  assert.doesNotMatch(style, /zu-tok-bar/, '所有宽度都不再绘制短条');
});

test('全部项目只为当前可见的同名项目显示可区分的短目录，不改数据', () => {
  const { ctx } = renderCard(withProject(baseData()), 'project');
  const rows = Object.freeze([
    Object.freeze({ name: 'repo', directory: '/fixture/team-a/repo', total: 70, requests: 1 }),
    Object.freeze({ name: 'repo', directory: 'C:\\fixture\\team-b\\repo', total: 30, requests: 2 }),
    Object.freeze({ name: 'solo', directory: '/fixture/team-c/solo', total: 10, requests: 3 }),
    Object.freeze({ name: 'unsafe', directory: '/fixture/<team>/unsafe', total: 5, requests: 4 }),
    Object.freeze({ name: 'unsafe', directory: '/fixture/other/unsafe', total: 5, requests: 5 }),
  ]);
  const html = ctx.pjProjRowsHTML(rows, 'pj:all:proj', 120);
  assert.match(html, /title="\/fixture\/team-a\/repo">repo<span class="zu-pj-path"> · team-a<\/span>/);
  assert.match(html, /title="C:\\fixture\\team-b\\repo">repo<span class="zu-pj-path"> · team-b<\/span>/);
  assert.match(html, /title="\/fixture\/team-c\/solo">solo<\/td>/, '单名项目不显示目录');
  assert.match(html, /title="\/fixture\/&lt;team&gt;\/unsafe">unsafe<span class="zu-pj-path"> · &lt;team&gt;<\/span>/, '名称与目录均转义');
  assert.doesNotMatch(ctx.pjProjRowsHTML(rows.slice(0, 1), 'pj:all:proj', 120), /zu-pj-path/, '隐藏的同名行不改变当前显示');

  const ambiguous = [
    { name: 'repo', directory: '/one/a/b/c/repo' },
    { name: 'repo', directory: '/two/a/b/c/repo' },
    { name: 'repo' },
  ];
  assert.doesNotMatch(ctx.pjProjRowsHTML(ambiguous, 'pj:all:proj', 120), /zu-pj-path/, '三级父目录仍相同或缺目录时不虚构区分');
});

test('v534 fxqIcon：providers>1 随 data-rates 副本捎带，快照行不改写', () => {
  const { tip, ctx } = renderCard(withProject(baseData()), 'project');
  assert.ok(tip);
  const out = ctx.fxqIcon([{ model: 'm1', total: 10, rates: { input: 1 }, providers: 3 }, { model: 'm2', total: 5 }], '本轮');
  const m = out.match(/data-rates="([^"]*)"/);
  assert.ok(m, 'icon 带 data-rates');
  const rates = JSON.parse(m[1].replace(/&quot;/g, '"'));
  assert.equal(rates.providers, 3, 'providers 随牌价副本进传输通道');
  const out1 = ctx.fxqIcon([{ model: 'm1', total: 10, rates: { input: 1 } }], '本轮');
  assert.equal(JSON.parse(out1.match(/data-rates="([^"]*)"/)[1].replace(/&quot;/g, '"')).providers, undefined, '单一 provider 不捎带');
});

test('v638 detail 档「趋势 · 分布」直跳迁移：趋势=分析壳 tab、分布=扩展区百分位链接（turn 卡无分布）', () => {
  /* 图表能力可用（window.__zusagePluginState.usageChart=true）且本地（remote_evidence=false）时
   * 分析壳渲染 明细/排行/趋势 三入口；无能力环境（本文件其余用例的 slice VM 无 window）
   * tabs 收敛为仅明细——两态都锁住。 */
  const chartCtx = vm.createContext(ctxSeed({ ctx: s => {
    s.window = { __zusagePluginState: { usageChart: true } };
    s.state.data = { remote_evidence: false };
  } }));
  vm.runInContext(bandHelpers, chartCtx);
  vm.runInContext(helpers, chartCtx);
  /* needle 带 class=" 前缀：内联 <style> 文本含其它卡类名，裸类名会错配到别卡 */
  const turnChart = noStyle(chartCtx.html(baseData()).tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--turn"')));
  assert.match(turnChart, /data-zu-ana-view="trend"/, '趋势=分析壳入口（不再有独立直跳链接）');
  assert.doesNotMatch(turnChart, /data-zu-detailview="percentiles"/, 'turn 卡无百分位分布链接');
  const sessChart = noStyle(chartCtx.html(baseData()).tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--session"')));
  assert.match(sessChart, /data-zu-ana-view="trend"/);
  assert.match(sessChart, /data-zu-detailview="percentiles"/, '分布=「百分位与分布」指引瓦片');
  const projChart = noStyle(chartCtx.html(withProject(baseData())).tips.filter(Boolean).find(t => t.includes('zu-stat-tip--project"')));
  assert.match(projChart, /data-zu-detailview="percentiles"/);
  /* 无图表能力：趋势入口不渲染假按钮（旧端/远端降级显式不可用） */
  const bareSess = noStyle(renderCard(baseData(), 'session').tip);
  assert.doesNotMatch(bareSess, /data-zu-ana-view="trend"/, '无图表能力不渲染趋势假按钮');
  assert.match(bareSess, /data-zu-detailview="percentiles"/, '分布链接不依赖图表能力');
});

/* v724（每日巡检 2026-12-09 R1，WDA-152）：.zu-scope-pop 是 content-box，max-width:100% 只约束内容盒——说明换行时
 * 总宽度比标题行多 22px（20px 内边距 + 2px 边框），左缘伸出卡片 8px 被 overflow:hidden 裁掉边框与圆角
 * （实测 540/380 两档、深浅色均复现）。 */
test('scope popover caps its border box so a wrapped note stays inside the head', () => {
  const css = readOverlayPart('07-instance-render-and-tips.js');
  assert.match(css, / \.zu-scope-pop\{box-sizing:border-box!important;position:absolute!important;right:0!important;top:calc\(100% \+ 4px\)!important;max-width:100%!important;width:max-content!important/, 'border-box comes first: max-width must include padding and border');
});
