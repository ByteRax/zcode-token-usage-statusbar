const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v534 统计卡差异化 KPI 与轻量分析（specs/stat-kpi-differentiation.md §2–§4、§7）：
 * 规模行按范围差异化（未知显 —）、范围说明行、耗时行新标签与口径 title、
 * 工具注记与模型明细块解耦、构成条四条门控、Token 格占比提示（分母=卡总量）、
 * fxTip 三行（估算非账单 / 匹配层级 / 多供应商）。 */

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

test('v534 §2 本轮卡规模行：请求次数/本轮模型数/工具调用，未知显 —（tools_source 回退与缺键）', () => {
  const raw = noStyle(renderCard(baseData(), 'turn').tip);
  assert.match(raw, /本轮模型数<\/div><div class="zu-stat-v"[^>]*>2<\/div>/, '模型数=非空数组长度');
  assert.match(raw, /工具调用<\/div><div class="zu-stat-v"[^>]*>0<\/div>/, 'turn_usage 来源下真实 0 显 0');
  const fb = noStyle(renderCard(baseData({ last_turn: { tools_source: 'fallback', tool_calls: 0 } }), 'turn').tip);
  assert.match(fb, /工具调用<\/div><div class="zu-stat-v"[^>]*>—</, '回退帧不冒充 0');
  const missD = baseData();
  delete missD.last_turn.tools_source;
  const missing = noStyle(renderCard(missD, 'turn').tip);
  assert.match(missing, /工具调用<\/div><div class="zu-stat-v"[^>]*>—</, '旧快照缺 tools_source 显 —');
  const noModels = noStyle(renderCard(baseData({ last_turn: { models: [] } }), 'turn').tip);
  assert.match(noModels, /本轮模型数<\/div><div class="zu-stat-v"[^>]*>—</, '空数组（价表降级）显 — 不当 0');
});

test('v534 §2 会话累计卡规模行：请求次数/对话轮数/模型数；今日卡第三格改名活跃会话；项目卡不变', () => {
  const sess = noStyle(renderCard(baseData(), 'session').tip);
  assert.match(sess, /对话轮数<\/div><div class="zu-stat-v"[^>]*>3<\/div>/);
  assert.match(sess, /模型数<\/div><div class="zu-stat-v"[^>]*>2<\/div>/);
  assert.doesNotMatch(sess, /请求轮数|请求会话/, 'v302 跨范围标签已替换');
  const noSessModels = noStyle(renderCard(baseData({ session: { models: undefined } }), 'session').tip);
  assert.match(noSessModels, /模型数<\/div><div class="zu-stat-v"[^>]*>—</, 'models 缺键显 —');
  const today = noStyle(renderCard(baseData(), 'today').tip);
  assert.match(today, /请求轮数<\/div><div class="zu-stat-v"[^>]*>2<\/div>/, '今日轮数沿用现名现口径');
  assert.match(today, /活跃会话<\/div><div class="zu-stat-v"[^>]*>1<\/div>/, '第三格改名活跃会话');
  const proj = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.match(proj, /请求轮数<\/div><div class="zu-stat-v"[^>]*>3<\/div>/, '项目卡行二不变');
  assert.match(proj, /请求会话<\/div><div class="zu-stat-v"[^>]*>2<\/div>/, '项目卡行三格不变');
});

test('v534 §2 范围说明有值才出现：本轮两片段、会话一片段、缺项目缺失省', () => {
  const raw = noStyle(renderCard(withProject(baseData()), 'turn').tip);
  assert.match(raw, /zu-stat-head[^]*zu-scale-note zu-scope-note">[^]*所属会话累计 3 轮[^]*zu-krow-total/);
  assert.match(raw, /所属项目 2 个会话/);
  const noProj = baseData();
  noProj.session.project = undefined;
  const bareTip = noStyle(renderCard(noProj, 'turn').tip);
  assert.match(bareTip, /所属会话累计 3 轮/, '轮数片段仍在');
  assert.doesNotMatch(bareTip, /所属项目/, '项目缺失时片段省略不伪造');
  const sessTip = noStyle(renderCard(withProject(baseData()), 'session').tip);
  assert.match(sessTip, /所属项目 2 个会话/, '会话卡只有项目片段');
  assert.match(sessTip, /zu-stat-head[^]*zu-scope-note[^]*所属项目 2 个会话[^]*zu-krow-total/, '范围说明位于标题与核心区之间');
  assert.doesNotMatch(sessTip, /所属会话累计/, '会话卡不重复轮数说明');
  const todayTip = noStyle(renderCard(baseData(), 'today').tip);
  assert.doesNotMatch(todayTip, /zu-scale-note/, '今日/项目卡无范围说明');
});

test('v534 §3 耗时行新标签与口径 title（四卡同型）', () => {
  for (const v of ['turn', 'session', 'today']) {
    const raw = noStyle(renderCard(baseData(), v).tip);
    assert.match(raw, /平均首字延迟/, v + ' 平均首字延迟');
    assert.match(raw, /title="各请求耗时之和，并行请求不等于实际经过时间">累计请求耗时</, v + ' 累计请求耗时带 title');
    assert.doesNotMatch(raw, /平均延迟|>总耗时</, v + ' 旧标签替换');
  }
  const proj = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.match(proj, /平均首字延迟/);
  assert.match(proj, /title="各请求耗时之和，并行请求不等于实际经过时间">累计请求耗时</);
  const ctxEn = vm.createContext(Object.assign({}, RENDER_CTX, {
    state: { lang: 'en', cost: 1, show: { turn: true, win: true, today: true, proj: true } },
    L: (zh, en2) => en2,
  }));
  vm.runInContext(bandHelpers, ctxEn);
  vm.runInContext(helpers, ctxEn);
  const enTip = ctxEn.html(baseData()).tips.filter(Boolean).find(t => t.includes('zu-stat-tip--turn'));
  assert.match(enTip, /Avg TTFT/, '59fc8b78：英文窄档溢出修复缩写');
  assert.match(enTip, /Total req\. time/);
  assert.match(enTip, /Sum of per-request durations/);
});

test('v534 §3 工具注记解耦：有模型块在标题右侧、无模型块独立成行（三卡 + 本轮只留重试/错误）', () => {
  const sessData = baseData();
  sessData.session.tool_calls = 2;
  const withBlock = noStyle(renderCard(sessData, 'session').tip);
  assert.match(withBlock, /zu-pj-morder">[^]*工具调用 2 次/, '注记在模型明细标题右侧（>0 段显示）');
  const bare = JSON.parse(JSON.stringify(sessData));
  bare.session.models = undefined;
  const noBlock = noStyle(renderCard(bare, 'session').tip);
  assert.doesNotMatch(noBlock, /zu-pj-mhead/);
  assert.match(noBlock, /zu-scale-note">[^]*工具调用 2 次/, '无模型块时注记独立成行仍在');
  const turnTip = noStyle(renderCard(baseData(), 'turn').tip);
  assert.match(turnTip, /重试 1 次/);
  assert.doesNotMatch(turnTip, /工具调用 0 次[^]*zu-pj-mhead/, '本轮卡注记不含工具调用段（已升规模行）');
  const turnNoBlock = JSON.parse(JSON.stringify(baseData()));
  turnNoBlock.last_turn.models = undefined;
  const turnBare = noStyle(renderCard(turnNoBlock, 'turn').tip);
  assert.doesNotMatch(turnBare, /zu-scale-note">[^]*工具调用/, '本轮卡无模型块时注记仍只有重试/错误（工具调用在规模行）');
  assert.match(turnBare, /zu-scale-note">[^]*重试 1 次/);
  const todayNoBlock = JSON.parse(JSON.stringify(baseData()));
  todayNoBlock.today.models = undefined;
  todayNoBlock.today.retries = 7;
  const todayBare = noStyle(renderCard(todayNoBlock, 'today').tip);
  assert.match(todayBare, /zu-scale-note">[^]*重试 7 次/, '今日卡无块时注记独立成行');
});

test('v534 §4 构成条四条门控逐条反例；通过时输出 width 样式与 Token 包装色类', () => {
  const good = noStyle(renderCard(baseData(), 'turn').tip);
  assert.match(good, /class="zu-comp-bar zu-comp-cache" aria-hidden="true" style="width:90%"/, 'cache_read/input=90%');
  assert.match(good, /class="zu-comp-bar zu-comp-think" aria-hidden="true" style="width:30%"/, 'reasoning/output=30%');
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
  assert.match(style, /\.zu-comp-bar\.zu-comp-cache\{background:var\(--zu-ui-c-success,var\(--color-success,#4ade80\)\)!important/);
  assert.match(style, /\.zu-comp-bar\.zu-comp-think\{background:var\(--zu-ui-c-tooltip-tag-text,var\(--color-tooltip-tag-foreground,#a6a6a6\)\)!important/);
});

test('构成条零值与四舍五入为 0% 不输出占位节点，缺失与真实 0 仍保持各自语义', () => {
  /* cache_read=0 / reasoning=0：不画 0% 构成条（避免白占 4px 高度），但缓存 0% 文本徽标仍按真实 0 显示 */
  const zeroTip = noStyle(renderCard(baseData({ last_turn: { input: 1000, cache_read: 0, output: 200, reasoning: 0 } }), 'turn').tip);
  assert.doesNotMatch(zeroTip, /zu-comp-bar zu-comp-cache/, 'cache_read=0 不画缓存条');
  assert.doesNotMatch(zeroTip, /zu-comp-bar zu-comp-think/, 'reasoning=0 不画思考条');
  assert.match(zeroTip, /zu-turn-hit">缓存0%</, '真实 0 仍显缓存0% 徽标（缺失≠0）');
  /* 四舍五入后为 0%（<0.5%）同样不画条；>=0.5% 进位为 1% 正常画条 */
  const tinyTip = noStyle(renderCard(baseData({ last_turn: { input: 1000, cache_read: 4, output: 300, reasoning: 1 } }), 'turn').tip);
  assert.doesNotMatch(tinyTip, /zu-comp-bar zu-comp-cache/, '4/1000 四舍五入为 0% 不画缓存条');
  assert.doesNotMatch(tinyTip, /zu-comp-bar zu-comp-think/, '1/300 四舍五入为 0% 不画思考条');
  const onePctTip = noStyle(renderCard(baseData({ last_turn: { input: 1000, cache_read: 5, output: 200, reasoning: 1 } }), 'turn').tip);
  assert.match(onePctTip, /class="zu-comp-bar zu-comp-cache" aria-hidden="true" style="width:1%"/, '5/1000→1% 正常画条');
  assert.match(onePctTip, /class="zu-comp-bar zu-comp-think" aria-hidden="true" style="width:1%"/, '1/200→1% 正常画条');
  /* 缺失（null/undefined）行为不变：不画条 */
  const { ctx } = renderCard(baseData(), 'turn');
  assert.equal(ctx.statCompBar(null, 1000, 'cache'), '', 'null 仍返回空串');
  assert.equal(ctx.statCompBar(undefined, 1000, 'think'), '', 'undefined 仍返回空串');
});

test('Token 数值单元格的占比提示以卡总量为分母，保留原有门控', () => {
  /* Σmodels=1200 < 卡总量：占比按卡总量 5000 算。 */
  const d2 = baseData();
  d2.last_turn.total = 5000;
  const raw2 = noStyle(renderCard(d2, 'turn').tip);
  assert.match(raw2, /<td class="zu-c-tok" data-l="Token 用量" title="占总量 20%"><span class="zu-tok-value">1000<span class="zu-tok-share">占总量 20%<\/span><\/span><\/td>/, '1000/5000 按卡总量取分母');
  assert.match(raw2, /<td class="zu-c-tok" data-l="Token 用量" title="占总量 4%"><span class="zu-tok-value">200<span class="zu-tok-share">占总量 4%<\/span><\/span><\/td>/, '200/5000 按卡总量取分母');
  assert.doesNotMatch(raw2, /zu-tok-bar|占总量 83%/, '不画短条，也不以已显示模型之和为分母');
  const d3 = baseData();
  d3.last_turn.models = [{ model: 'x', requests: 1, total: 99999 }];
  const raw3 = noStyle(renderCard(d3, 'turn').tip);
  assert.doesNotMatch(raw3, /title="占总量/, 'model.total>卡总量不生成提示');
  const d4 = baseData();
  d4.last_turn.models = [{ model: 'x', requests: 1, total: 0 }];
  const raw4 = noStyle(renderCard(d4, 'turn').tip);
  assert.doesNotMatch(raw4, /title="占总量/, 'total=0 不生成提示');
  const single = noStyle(renderCard(baseData(), 'today').tip);
  assert.match(single, /<td class="zu-c-tok" data-l="Token 用量" title="占总量 100%"><span class="zu-tok-value">4000<span class="zu-tok-share">占总量 100%<\/span><\/span><\/td>/, '单模型保留占比');
  const project = noStyle(renderCard(withProject(baseData()), 'project').tip);
  assert.match(project, /<td class="zu-c-tok" data-l="Token 用量" title="占总量 78%"><span class="zu-tok-value">700<span class="zu-tok-share">占总量 78%<\/span><\/span><\/td>/, '项目模型仍以项目总量为分母');
  const { ctx } = renderCard(baseData(), 'turn');
  assert.match(ctx.statTokCell(50, 100, 'Tokens'), /title="占总量 50%"[^>]*><span class="zu-tok-value">50<span class="zu-tok-share">占总量 50%<\/span>/);
  ctx.L = (_zh, en) => en;
  assert.match(ctx.statTokCell(50, 100, 'Tokens'), /title="50% of total"[^>]*><span class="zu-tok-value">50<span class="zu-tok-share">50% of total<\/span>/);
  assert.doesNotMatch(ctx.statTokCell(50, 0, 'Tokens'), /zu-tok-share|title=/, '分母为 0 不生成占比');
});

test('模型排名比例条使用卡总量并拒绝无效数值', () => {
  const { ctx } = renderCard(baseData(), 'turn');
  assert.match(ctx.statModelRowStart(50, 200), /--zu-model-share:25%/);
  for (const [value, total] of [[0, 100], [101, 100], [-1, 100], [NaN, 100], [1, 0], [1, 1000]]) {
    assert.equal(ctx.statModelRowStart(value, total), '<tr>');
  }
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
