const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v412 统计 Tooltip 响应式布局（specs/stat-tooltip-responsive.md §1–§3 + stat-inspector-3.md §4）回归：
 * 每卡理想宽度（概览恒定；v638 起趋势宽档按分析面状态取值——rank/trend/modelrank 视图才用
 * STAT_TIP_W_TREND，不再「有图表能力一律 900」）、data-zu-mode 模式映射、:is 四卡作用域
 * （tools/速度卡豁免）、模型明细三模式 DOM 支撑（zu-md-sub 常驻副行 / data-l 字段名 / zu-c-* 列类）、
 * 核心键值 title 完整值兜底（v638 Inspector 键值组 insKvItem 承接，statKpi 单元逻辑保留）、
 * .tbody 滚动条可见化、@media 视口兜底、Inspector 核心段标记、narrow/tiny 对 zu-ins-core 的
 * v638 新规则（statGroupCore 块，statResponsiveCore 本体不变）。 */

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
  pickedSid: 's1', REMOTE_IDENTITY_RE: /@ssh:/,
  /* v716：趋势视图骨架走统一标记（05-view 真实实现不在本切片），桩同 lifecycle 套件 */
  zuChartLoadingMarkup: (tr, ranks) => 'skeleton:ranks' + ranks,
  api: { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' }) },
};

function renderStat(data, variant, statePatch, opts) {
  const seed = Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, statePatch || {}),
  });
  seed.window = { __zusagePluginRequests: [], __zusageUsageDetail: { opens: [], open() { this.opens.push(arguments); } } };
  if (opts && opts.pre) opts.pre(seed);
  const ctx = vm.createContext(seed);
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers, ctx);
  if (opts && opts.ctx) opts.ctx(ctx);
  // 项目卡根类串是 class="zu-project-tip zu-stat-tip zu-stat-tip--project"——用尾引号锚定；
  // 其余卡根类串恰为 class="zu-stat-tip zu-stat-tip--<variant>"
  const needle = variant === 'project' ? 'zu-stat-tip--project"' : 'class="zu-stat-tip zu-stat-tip--' + variant + '"';
  const tip = ctx.html(data).tips.filter(Boolean).find(t => t.includes(needle));
  assert.ok(tip, variant + ' card renders');
  lastRenderRequests = ctx.window.__zusagePluginRequests;
  return tip;
}
let lastRenderRequests = [];
const noStyle = tip => tip.replace(/<style>[\s\S]*?<\/style>/g, '');

function turnFixture(over) {
  return {
    session: { turns: 3 }, last: { tps: 0 },
    last_turn: Object.assign({
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900,
      started: 1, ended: 2,
      models: [
        { model: 'glm-big', requests: 1, total: 1000, cost_usd: 0.5, avg_tps: 66.6 },
        { model: 'glm-small', requests: 1, total: 200 },
      ],
    }, over || {}),
    today: { started: 1, last_at: 2 },
  };
}

function projData() {
  const data = turnFixture();
  data.session.project = { started: 1, last_at: 2, total: 1, input: 1, output: 1, cache_read: 1, sessions: 1, turns: 1, requests: 1, tool_calls: 1, retries: 1 };
  return data;
}
function toolsPayload() {
  return { tools: { total: 1, errors: 0, list: [{ name: 'Bash', count: 1, duration_ms: 100, errors: 0 }] } };
}
const styleOf = tip => (tip.match(/<style>[\s\S]*?<\/style>/) || [''])[0];

test('v412 每卡理想宽度：turn 540 / session 600 / today 600 / project 760 / tools 450，恒 min(理想, vw-16)', () => {
  const want = { turn: 540, session: 600, today: 600, project: 760, tools: 450 };
  const data = projData();
  for (const variant of Object.keys(want)) {
    let tip;
    if (variant === 'tools') {
      const ctx = vm.createContext(Object.assign({}, RENDER_CTX, {
        state: Object.assign({}, RENDER_CTX.state, { show: { tools: true } }),
      }));
      vm.runInContext(bandHelpers, ctx); vm.runInContext(helpers, ctx);
      tip = ctx.html({ tools: { total: 1, errors: 0, list: [{ name: 'Bash', count: 1, duration_ms: 100, errors: 0 }] } })
        .tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--tools"'));
      assert.ok(tip, 'tools card renders');
    } else {
      tip = renderStat(data, variant);
    }
    const style = styleOf(tip);
    const w = want[variant];
    assert.match(style,
      new RegExp('width:min\\(' + w + 'px,calc\\(100vw - 16px\\)\\)!important;max-width:min\\(' + w + 'px'),
      variant + ' 理想宽 ' + w);
    assert.match(style, /max-height:calc\(100vh - 24px\)!important/, variant + ' 视口钳高保留');
  }
});

test('v638 趋势宽档：分析面 rank/trend/modelrank 时 turn 680 / session 760 / today 820 / project 900（有图表能力但未开趋势仍概览宽）', () => {
  const TREND_W = { turn: 680, session: 820, today: 820, project: 900 };   /* v714：会话累计对齐今日合计宽 */
  const data = projData();
  data.session.project.models = [
    { model: 'glm-big', requests: 1, total: 1, cost_usd: 0.1 },
  ];
  for (const variant of Object.keys(TREND_W)) {
    const tip = renderStat(data, variant, {}, {
      pre: seed => {
        /* 偏好在分片求值期读取（statAnaPrefs IIFE）——localStorage 桩必须先于 helpers 注入 */
        seed.localStorage = { getItem: () => JSON.stringify({ [variant]: { view: 'trend' } }), setItem() { } };
        seed.window.__zusagePluginState = { usageChart: true };
      },
    });
    const style = styleOf(tip);
    const w = TREND_W[variant];
    assert.match(style,
      new RegExp('width:min\\(' + w + 'px,calc\\(100vw - 16px\\)\\)!important;max-width:min\\(' + w + 'px'),
      variant + ' 趋势宽档 ' + w);
    assert.match(tip, /zu-chart-section zu-ana--trendpane/, variant + ' 趋势视图挂图表壳');
    assert.equal(lastRenderRequests.length, 0, variant + ' 挂壳零查询（显式查询在挂载回调）');
  }
  /* v711 §10.5：旧 modelrank 偏好幂等归一为本地 models 视图（排行解耦图表能力）。
   * 宽度沿 #834 的「有图表能力恒趋势宽档」（data-zu-w 不随视图变），内容仍为本地排行明细 */
  const allTip = renderStat(projData(), 'project', {}, {
    pre: seed => {
      seed.localStorage = { getItem: () => JSON.stringify({ all_projects: { view: 'modelrank' } }), setItem() { } };
      seed.window.__zusagePluginState = { usageChart: true };
    },
    ctx: c => {
      c.projTipKey = ':1';
      c.projTipScope = 'all';
      c.state.data = { all_projects: { projects_total: 2, total: 100, input: 60, output: 40, cache_read: 10, requests: 2, turns: 1, sessions: 1, projects: [{ name: 'p1', directory: '/tmp/p1', total: 100, input: 60, output: 40, cache_read: 10, requests: 2, turns: 1, sessions: 1, models: [] }] } };
    },
  });
  assert.match(styleOf(allTip), /width:min\(900px,calc\(100vw - 16px\)\)!important;max-width:min\(900px/, '有图表能力恒趋势宽档 900（#834 宽度策略，宽度不随视图变）');
  assert.match(allTip, /data-zu-ana-view="models" role="tab" aria-selected="true">模型排行/, '归一视图=模型排行页签');
  assert.match(allTip, /<div class="zu-ana-detail">/, '本地视图渲染明细容器（零查询）');
  assert.doesNotMatch(noStyle(allTip), /zu-chart-section|zu-ana--rankpane/, '本地视图不挂图表窗格');
  /* 不再有「有图表能力一律 900」：能力可用但无已存偏好（或视图=明细/项目）时恒概览宽 */
  /* v661 宽度与视图解耦（用户实报三视图切换窗体宽度来回跳）：有图表能力恒趋势宽档，
   * 明细/无偏好视图不再回概览档——data-zu-w 恒定，切换不重定位 */
  const chartable = { pre: seed => { seed.window.__zusagePluginState = { usageChart: true }; } };
  const turn = styleOf(renderStat(projData(), 'turn', {}, chartable));
  assert.match(turn, /width:min\(680px,calc\(100vw - 16px\)\)!important/, 'v661 图表能力可用：turn 恒趋势宽档 680（明细视图同宽不跳）');
  const proj = styleOf(renderStat(projData(), 'project', {}, chartable));
  assert.match(proj, /width:min\(900px,calc\(100vw - 16px\)\)!important/, 'v661 图表能力可用：project 恒趋势宽档 900');
  /* 无图表能力（含远端）恒明细视图不存在切换，仍概览档 */
  const noChart = styleOf(renderStat(projData(), 'turn', {}, { pre: seed => { seed.window.__zusagePluginState = {}; } }));
  assert.match(noChart, /width:min\(540px,calc\(100vw - 16px\)\)!important/, 'v661 无图表能力：turn 回概览档 540');
});

test('v412 共享响应式核心只注入四卡：tools 卡无 :is 核心，四卡有且不含 --tools 字样', () => {
  const data = turnFixture();
  const turn = renderStat(data, 'turn');
  assert.match(turn, /:is\(\.zu-stat-tip--turn,\.zu-stat-tip--session,\.zu-stat-tip--today,\.zu-stat-tip--project\)/, '四卡 :is 核心');
  const ctx = vm.createContext(Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, { show: { tools: true } }),
  }));
  vm.runInContext(bandHelpers, ctx); vm.runInContext(helpers, ctx);
  const tools = ctx.html({ tools: { total: 1, errors: 0, list: [{ name: 'Bash', count: 1, duration_ms: 100, errors: 0 }] } })
    .tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--tools"'));
  const style = styleOf(tools);
  assert.doesNotMatch(style, /:is\(/, 'tools 卡不注入共享核心');
  assert.doesNotMatch(style, /data-zu-mode/, 'tools 卡无模式规则');
});

test('v412 模式映射与幂等：理想宽 540 时 540→full 500→compact 430→narrow 359→tiny；同宽不重写、零宽保持现值', () => {
  const src = sliceOverlay('    function positionTip(el, keepTop) {', '    /* 实时速度 chip tooltip 的懒构建补建');
  function run(width) {
    let writes = 0, attr = null;
    const statRoot = {
      getBoundingClientRect: () => ({ width }),
      getAttribute: k => (k === 'data-zu-w' ? 540 : attr),
      setAttribute: (_, v) => { writes++; attr = v; },
    };
    const tip = {
      __zuSpeedSize: null, __zuModelFitWidth: 1280, __zuAlignLeft: false,
      style: { display: 'block', top: '' },
      querySelector: sel => sel === '.zu-stat-tip[data-zu-w]' ? statRoot : null,
      getBoundingClientRect: () => ({ width: width + 28, height: 300, left: 0, top: 0 }),
    };
    const ctx = vm.createContext({
      tip, innerWidth: 1280, innerHeight: 900,
      spdFitTip: () => {}, fitModelNames: () => {},
    });
    vm.runInContext(src + '\npositionTip({ getBoundingClientRect: () => ({ left: 0, width: 40, top: 0 }) }, true);', ctx);
    return { attr, writes };
  }
  assert.equal(run(540).attr, 'full');
  // v416 容差 24px 提到 32px：真实 DOM 卡根外层 .tip 有 28px padding+border chrome，
  // 24px 容差使 full 档在满宽窗口恒不可达（边界随批顺延：508 全含 / 507.4 落 compact）
  assert.equal(run(508).attr, 'full');
  assert.equal(run(507.4).attr, 'compact');
  assert.equal(run(440).attr, 'compact');
  assert.equal(run(439.6).attr, 'narrow');
  assert.equal(run(360).attr, 'narrow');
  assert.equal(run(359.6).attr, 'tiny');
  // 幂等：连续两次同宽只写一次
  {
    let writes = 0, attr = null;
    const statRoot = {
      getBoundingClientRect: () => ({ width: 540 }),
      getAttribute: k => (k === 'data-zu-w' ? 540 : attr),
      setAttribute: (_, v) => { writes++; attr = v; },
    };
    const tip = {
      __zuSpeedSize: null, __zuModelFitWidth: 1280, __zuAlignLeft: false,
      style: { display: 'block', top: '' },
      querySelector: sel => sel === '.zu-stat-tip[data-zu-w]' ? statRoot : null,
      getBoundingClientRect: () => ({ width: 728, height: 300, left: 0, top: 0 }),
    };
    const ctx = vm.createContext({
      tip, innerWidth: 1280, innerHeight: 900,
      spdFitTip: () => {}, fitModelNames: () => {},
    });
    const anchor = '{ getBoundingClientRect: () => ({ left: 0, width: 40, top: 0 }) }';
    vm.runInContext(src + `\npositionTip(${anchor}, true);\npositionTip(${anchor}, true);`, ctx);
    assert.equal(writes, 1, '同宽第二次不重写 DOM');
    assert.equal(attr, 'full');
  }
  // 档位变化一律重跑 fit（含升到 full）：首帧 fitModelNames 量宽度时模式属性还没写，
  // 首列吃的是变体 100px 帽，模型名被缩到 10px 并写成行内 !important；只在降窄档时重量
  // 会让字号一直小着（2026-12-07 用户报告）
  {
    let fits = 0, attr = null;
    const statRoot = {
      getBoundingClientRect: () => ({ width: 540 }),
      getAttribute: k => (k === 'data-zu-w' ? 540 : attr),
      setAttribute: (_, v) => { attr = v; },
    };
    const tip = {
      __zuSpeedSize: null, __zuModelFitWidth: 1280, __zuAlignLeft: false,
      style: { display: 'block', top: '' },
      querySelector: sel => sel === '.zu-stat-tip[data-zu-w]' ? statRoot : null,
      getBoundingClientRect: () => ({ width: 728, height: 300, left: 0, top: 0 }),
    };
    const ctx = vm.createContext({
      tip, innerWidth: 1280, innerHeight: 900,
      spdFitTip: () => {}, fitModelNames: () => { fits++; },
    });
    vm.runInContext(src + '\npositionTip({ getBoundingClientRect: () => ({ left: 0, width: 40, top: 0 }) }, true);', ctx);
    assert.equal(attr, 'full');
    assert.equal(fits, 1, '升到 full 也重跑 fit（首帧按旧帽量过）');
  }
  // 隐藏态（display none）与零宽：不写模式（保持现值，不误降档）
  {
    let writes = 0;
    const statRoot = {
      getBoundingClientRect: () => ({ width: 0 }),
      getAttribute: () => 'narrow',
      setAttribute: () => { writes++; },
    };
    const tip = {
      __zuSpeedSize: null, __zuModelFitWidth: 1280, __zuAlignLeft: false,
      style: { display: 'none', top: '' },
      querySelector: sel => sel === '.zu-stat-tip[data-zu-w]' ? statRoot : null,
      getBoundingClientRect: () => ({ width: 100, height: 300, left: 0, top: 0 }),
    };
    const ctx = vm.createContext({
      tip, innerWidth: 1280, innerHeight: 900,
      spdFitTip: () => {}, fitModelNames: () => {},
    });
    vm.runInContext(src + '\npositionTip({ getBoundingClientRect: () => ({ left: 0, width: 40, top: 0 }) }, true);', ctx);
    assert.equal(writes, 0, 'display:none 时跳过（rect 不可信）');
  }
});

test('v670 模型排行 DOM：三层行结构、身份色、占比条；narrow/tiny 规则改排行辅助行与项目表', () => {
  const tip = renderStat(turnFixture(), 'turn');
  // 排行行：名称+主指标 / 3px 身份色占比条 / 辅助行（速度·费用），无表头无 data-l
  assert.match(tip, /<div class="zu-mr-row[^"]*"[^>]*data-zu-rank-src="turn"><div class="zu-mr-l1"><i class="zu-mr-dot zu-chart-color-\d"><\/i><span class="zu-mr-name zu-model-fit" title="glm-big">glm-big<\/span><span class="zu-mr-val" title="\d+">1000<\/span><\/div>/);
  assert.match(tip, /<div class="zu-mr-bar" aria-hidden="true"><i class="zu-mr-fill zu-chart-color-\d" style="width:\d+%"><\/i><\/div>/);
  /* v719b：t/s 数值按均速同款档位色（tpsBand 十档 <b class>），单位保持轻量 */
  assert.match(tip, /<div class="zu-mr-l2"><span class="zu-mr-l">1 次请求 · <b class="[a-z-]+">66\.6<\/b> t\/s<\/span>/);
  assert.doesNotMatch(tip, /data-l=|<thead/, '排行无字段名无表头');
  assert.match(tip, /zu-md-sub/, '项目明细表行仍带副行常驻 HTML（窄档费用承接）');
  // 费用开关关：行内费用段与费用排序选项不渲染
  const noCost = renderStat(turnFixture(), 'turn', { cost: 0 });
  assert.doesNotMatch(noCost.replace(/<style>[\s\S]*?<\/style>/g, ''), /<option value="cost"|tip-fxq/);
  // 模式 CSS：narrow 费用列隐藏只指向项目表；tiny 表格卡片化同；排行辅助行窄档换行
  const style = styleOf(tip);
  assert.match(style, /\[data-zu-mode="narrow"\] table\.zu-pj-table td\.zu-c-cost\{display:none!important\}/);
  assert.doesNotMatch(style, /\[data-zu-mode="narrow"\] \.zu-c-spd,/, '模型表速度列规则随模型表退役');
  assert.match(style, /\[data-zu-mode="tiny"\] table\.zu-pj-table thead\{display:none!important\}/);
  assert.match(style, /\[data-zu-mode="tiny"\] table\.zu-pj-table tbody td\.zu-c-cost\{display:none!important\}/);
  assert.match(style, /\[data-zu-mode="tiny"\] table\.zu-pj-table tbody td:first-child\{display:block!important;max-width:none!important\}/);
  assert.match(style, /\[data-zu-mode="narrow"\] \.zu-mr-l2,(\[data-zu-mode="tiny"\])?[^\{]*\.zu-mr-l2\{flex-wrap:wrap;row-gap:1px\}/, '排行辅助行窄档自然换行');
  assert.match(style, /td\[data-l\]::before\{content:attr\(data-l\)/);
  assert.match(style, /@media \(max-width:375px\)\{/, '视口兜底档存在');
});
test('v638 核心键值 title 完整值兜底：insKvItem 标签剥除+实体还原；&lt;¥0.01 不双重转义（statKpi 同链保留）', () => {
  const tip = renderStat(turnFixture(), 'turn');
  /* 总用量主数值走 .zu-ins-tval（单位不拆分）；键值组逐项带 plain→title 完整值兜底 */
  assert.match(tip, /<div class="zu-ins-tval">1200<\/div><div class="zu-ins-tlabel">Token 总用量<\/div>/);
  assert.match(tip, /<span class="zu-ins-v" title="1000">1000<\/span>/);
  // 均速键值：值含 <b>/<small> 标签，title 拼纯文本
  const withTps = renderStat(turnFixture({ tps: 143.7 }), 'turn');
  assert.match(withTps, /<span class="zu-ins-v" title="143\.7 t\/s"><b class="[^"]*">143\.7<\/b> <small>t\/s<\/small><\/span>/);
  // 微小费用 &lt;¥0.01：title 还原为字面 <¥0.01 而非 &amp;lt;（statKpi/insKvItem 同一剥除实现）
  const ctx = vm.createContext(Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, { cost: 1 }),
    fxp: 1,
  }));
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers +
    '\nstate.data = { fx: { rate: 7 } };' +
    '\n__out = statKpi("k", ttEsc(fmtMoney(0.001)));', ctx);
  assert.match(String(ctx.__out), /title="&lt;¥0\.01">&lt;¥0\.01</, '实体还原后一次转义');
});

test('v412 .tbody 滚动条可见化 + Inspector 核心段标记 + 页脚窄档换行', () => {
  const tip = renderStat(turnFixture(), 'turn');
  const style = styleOf(tip);
  assert.match(style, /\.tbody\{[^}]*scrollbar-width:thin!important/, 'tbody 滚动条可见');
  assert.doesNotMatch(style, /scrollbar-width:none/, '隐藏滚动条形态废除');
  assert.doesNotMatch(style, /has\(\.zu-stat-tip--turn\) \.tbody::\S+\{display:none/, 'webkit 隐藏废除');
  assert.match(style, /\[data-zu-mode="narrow"\] \.zu-stat-time span\{flex:0 0 100%!important\}/);
  assert.match(style, /\[data-zu-mode="tiny"\] \.zu-stat-time span\{flex:0 0 100%!important;white-space:normal!important\}/);
  /* v638：行一 KPI 容器（zu-turn-kpis/zu-krow-total）退役 → 核心摘要段 .zu-ins-core 承接 */
  assert.match(tip, /<div class="zu-ins-core"><div class="zu-ins-total">/);
  assert.doesNotMatch(noStyle(tip), /zu-turn-kpis|zu-krow-/, '旧四行 KPI 容器不再进四卡 DOM');
  const sess = renderStat(Object.assign(turnFixture(), { session: { turns: 3, total: 1, input: 1, output: 1, cache_read: 1, requests: 1 } }), 'session');
  assert.match(sess, /<div class="zu-ins-core"><div class="zu-ins-total">/);
  const today = renderStat(Object.assign(turnFixture(), { today: { total: 1, input: 1, output: 1, cache_read: 1, requests: 1, started: 1, last_at: 2 } }), 'today');
  assert.match(today, /<div class="zu-ins-core"><div class="zu-ins-total">/);
});

test('v412 narrow/tiny 降列规则：旧 KPI 链不变；v638 对 zu-ins-core/键值组的窄档新规则（statGroupCore 块）', () => {
  const tip = renderStat(turnFixture(), 'turn');
  const style = styleOf(tip);
  assert.match(style, /\[data-zu-mode="narrow"\] \.zu-krow-total\{grid-template-columns:repeat\(2,1fr\)!important\}/);
  assert.match(style, /\[data-zu-mode="narrow"\] \.zu-krow-total \.zu-stat-kpi:first-child\{grid-column:1\/-1!important\}/);
  assert.match(style, /\[data-zu-mode="narrow"\] \.zu-krow-total \.zu-stat-kpi:nth-child\(2\)\{border-left:0!important;padding-left:0!important\}/);
  assert.match(style, /\[data-zu-mode="tiny"\] \.zu-turn-kpis\.zu-turn-kpis\{grid-template-columns:repeat\(2,1fr\)!important\}/);
  assert.match(style, /\[data-zu-mode="tiny"\] \.zu-turn-kpis--trio \.zu-stat-kpi:nth-child\(3\)\{grid-column:1\/-1!important\}/);
  assert.match(style, /\[data-zu-mode="narrow"\] \.zu-pj-title,\.zu-stat-tip--project\[data-zu-mode="tiny"\] \.zu-pj-title\{flex-wrap:wrap!important\}/);
  /* v638：窄档核心摘要纵排、键值保持两列；tval 解除 220px 帽；
   * @media 兜底与模式属性双路径同构 */
  assert.match(style, /(\.zu-stat-tip--turn|:is\([^)]*\))\[data-zu-mode="narrow"\] \.zu-ins-core,\1?\[data-zu-mode="tiny"\] \.zu-ins-core\{grid-template-columns:minmax\(0,1fr\)!important;row-gap:4px!important\}/);
  assert.match(style, /(\.zu-stat-tip--turn|:is\([^)]*\))\[data-zu-mode="narrow"\] \.zu-ins-tval,\1?\[data-zu-mode="tiny"\] \.zu-ins-tval\{max-width:none!important\}/);
  /* v661 扩展区表格化：zu-ins-gkv 选择器退役，tiny 列距规则只剩核心键值组 */
assert.match(style, /(\.zu-stat-tip--turn|:is\([^)]*\))\[data-zu-mode="tiny"\] \.zu-ins-kv\{column-gap:10px!important\}/);
  /* v662 防守（变异 M5）：扩展区瓦片栅格 narrow/tiny 档必须降 2 列 */
  assert.match(style, /(\.zu-stat-tip--turn|:is\([^)]*\))\[data-zu-mode="narrow"\] \.zu-ext-grid,\1?\[data-zu-mode="tiny"\] \.zu-ext-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)!important\}/);
  assert.ok(style.includes('@media (max-width:375px){.zu-stat-tip--turn .zu-ins-core{grid-template-columns:minmax(0,1fr)!important;row-gap:4px!important}'), '视口兜底：zu-ins-core 纵排（v661.2 媒体段尾部追加瓦片栅格 2 列降级）');
  // @media 兜底段：四卡作用域、KPI 两列、表格卡片化
  const media = style.slice(style.indexOf('@media'));
  assert.ok(media.includes('@media (max-width:375px){'), '兜底断点 375');
  assert.ok(/:is\(\.zu-stat-tip--turn,\.zu-stat-tip--session,\.zu-stat-tip--today,\.zu-stat-tip--project\) \.zu-turn-kpis\.zu-turn-kpis\{grid-template-columns:repeat\(2,1fr\)/.test(media), '兜底 KPI 两列（双类特异体）');
  assert.ok(/\.zu-md-sub\{display:block!important\}/.test(media), '兜底副行显示');
  assert.ok(/table\.zu-pj-table thead\{display:none!important\}/.test(media), '兜底项目表表头收起');
  assert.ok(/table\.zu-pj-table tbody td\.zu-c-cost\{display:none!important\}/.test(media), '兜底项目表费用列隐藏');
  assert.ok(/table\.zu-pj-table tbody td:first-child\{display:block!important;max-width:none!important\}/.test(media), '兜底首列帽解除');
  assert.ok(media.includes('.zu-mr-l2{flex-wrap:wrap;row-gap:1px}'), '兜底排行辅助行换行');
  assert.ok(media.includes('td[data-l]::before'), '兜底卡片化字段名');
});
