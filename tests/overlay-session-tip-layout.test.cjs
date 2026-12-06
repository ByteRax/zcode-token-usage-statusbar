const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v638「会话累计」tooltip Inspector 3.0 结构回归：
 * 核心摘要（zu-ins-core 总量+输入/输出/均速/估价键值+构成条）→ 元信息行（zu-ins-meta
 * 缓存/思考/请求·对话轮·模型规模段/所属项目范围说明+更多统计）→ 扩展区（zu-ins-ext
 * 用量/性能/费用/请求四组，含会话卡专属代码变更行）→ 分析壳（zu-ana，首开仅明细）→
 * 页脚。v300 旧三行 KPI 卡退役；「缺失显 — 不伪造 0」与费用门控契约原样保留。 */

// v350：html() 引用 00 分片模块级助手（zuBarSortItems/ZU_BAR_KEYS/ZU_BAR_TITLES），
// VM 切片须前置拼入定义区，否则 ReferenceError（62 例回归根因的统一修法）
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');
const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');

function renderCard(kind, data, lang = 'zh', cost = 1, density = '') {
  const context = vm.createContext({
    state: { lang, cost, density, show: { turn: true, win: true, today: true } },
    L: (zh, en) => lang === 'en' ? en : zh,
    fmt: value => String(value || 0), countFmt: value => String(value || 0), sec: value => String(value || 0), secLong: value => String(value || 0),
    cachePct: () => '', shrink: false, liveStatsCur: null, bridge: { handle: null },
    subRate: { rate: null, at: 0 },
    zuBarSpeedView: value => value, zuIcoThinking: () => '<svg/>',
    lastView: { last: { tps: 102.2 } },
    speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
    FXQ_ICON: '<svg class="tip-fxq"></svg>',
  });
  vm.runInContext(bandHelpers, context);
  vm.runInContext(helpers, context);
  return context.html(data).tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--' + kind + '"'));
}
const render = (data, lang, cost, density) => renderCard('session', data, lang, cost, density);

function sessionFixture(over, dataOver) {
  const start = new Date(2026, 10, 8, 20, 42, 28).getTime();
  const end = new Date(2026, 10, 8, 20, 46, 14).getTime();
  const entry = {
    sid: 'sess_main',
    total: 426000000, input: 425000000, output: 590000, cache_read: 416500000, reasoning: 120000,
    avg_tps: 144.1, avg_duration_ms: 6500, avg_ttft_ms: 3200, duration_ms: 226500,
    started: start, last_at: end, cost_usd: 255.39, turns: 628, requests: 17,
    tool_calls: 16, retries: 1,
    models: [{ model: 'GLM-5.3-FlashX', requests: 17, total: 426000000, cost_usd: 255.39,
      rates: { input: 0.002, output: 0.008 } }],
  };
  if (over) Object.assign(entry, over);
  /* 生产视图：view.session = p = recent[0] 整个会话快照——富字段必须在 session 对象上 */
  /* v534 §2：project 为对象时范围说明可读 sessions（原字符串占位不携带）
   * dataOver：顶层帧级键（如 d.code，会话卡专属代码变更行） */
  return Object.assign({
    session: Object.assign({ project: { name: 'Demo 项目', sessions: 3 } }, entry),
    last: { tps: 156.1, startedAt: start, endedAt: end },
    recent: [entry],
    today: { started: start, last_at: end },
  }, dataOver || {});
}
const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');
const stripAll = s => noStyle(s).replace(/<[^>]+>/g, '');
const ruleBodies = style => style.replace(/^<style>/, '').replace(/<\/style>$/, '').split('}');
/* v638 分段切片：核心摘要 / 元信息行 / 扩展区（style 块含 zu-ins-* 选择器文本，须先剥） */
const seg = (s, a, b) => { const i = s.indexOf(a); const j = i >= 0 ? s.indexOf(b) : -1; return s.slice(i, j >= 0 ? j : undefined); };
const coreOf = s => seg(s, '<div class="zu-ins-core"', '<div class="zu-ins-meta"');
const metaOf = s => seg(s, '<div class="zu-ins-meta"', '<div class="zu-ins-ext"');
/* v661.3 扩展区移除：extOf 退化为 meta→ana 区间（仅供 doesNotMatch 断言） */
const extOf = s => seg(s, '<div class="zu-ins-meta"', '<div class="zu-ana"');

test('v300 session tip: 600 wide auto-height scoped style, per-rule hygiene', () => {
  const style = (render(sessionFixture()).match(/<style>[\s\S]*?<\/style>/) || [''])[0];
  assert.match(style, /zusage-tip-root:has\(\.zu-stat-tip--session\)\{width:min\(600px,calc\(100vw - 16px\)\)!important/);
  assert.match(style, /max-height:calc\(100vh - 24px\)!important/);
  assert.doesNotMatch(style, /:has\(\.zu-stat-tip--session\)\{[^}]*height:\d/);   // 高度自适应不写定高
  for (const r of ruleBodies(style)) {
    const sel = r.split('{')[0].trim();
    if (!sel || sel.startsWith('@media')) continue;   // v412：@media 前导片段非选择器，内部规则各自成片段受检
    assert.ok(/zu-turn-|^\.zu-stat-tip--session|:has\(\.zu-stat-tip--session\)|:is\(\.zu-stat-tip--(turn|session|today|project)/.test(sel), '越域选择器: ' + sel);
    if (/^\.zusage-tip-root:has\(\.zu-stat-tip--session\)\{/.test(sel) ||
        /^\.zusage-tip-root:has\(\.zu-stat-tip--session\) \.tbody\{/.test(sel)) {
      assert.doesNotMatch(r, /display/, 'tip/tbody 禁注入 display');
    }
  }
});

test('v638 session tip: core summary order and session-level values with meta scale trio', () => {
  const raw = noStyle(render(sessionFixture()));
  const core = coreOf(raw);
  // 渲染顺序：输入 → 输出 → 均速 → 估价（旧三行 KPI 卡退役，同行键值组承接）
  const order = ['>输入<', '>输出<', 'title="平均输出速度"', 'title="预估费用"'].map(k => core.indexOf(k));
  for (let i = 0; i < order.length - 1; i++) assert.ok(order[i] >= 0 && order[i] < order[i + 1], '核心键值序错: ' + i);
  assert.match(core, /<div class="zu-ins-tval">426000000<\/div>/, '会话级数值（VM 桩 fmt 直出）');
  assert.match(core, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="425000000">425000000<\/span>/);
  assert.match(core, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="590000">590000<\/span>/);
  assert.match(core, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="144\.1 t\/s"><b class="ok">144\.1<\/b>/, '会话均 avg_tps 档色');
  // 构成条门控不变：缓存 98%、思考 20%（120000/590000）
  assert.match(core, /<div class="zu-comp-bar zu-comp-cache" aria-hidden="true" style="width:98%"><\/div>/);
  assert.match(core, /<div class="zu-comp-bar zu-comp-think" aria-hidden="true" style="width:20%"><\/div>/);
  // 元信息规模段（§2 会话=请求·对话轮·模型）且按序
  const meta = metaOf(raw);
  const seq = ['17 次请求', '628 轮对话', '1 个模型'].map(k => meta.indexOf(k));
  for (let i = 0; i < seq.length - 1; i++) assert.ok(seq[i] >= 0 && seq[i] < seq[i + 1], '规模段序错: ' + i);
  assert.match(meta, /<span class="zu-ins-mp">17 次请求<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">628 轮对话<\/span>/, '对话轮数（distinct turn_id）进元信息段');
  assert.match(meta, /<span class="zu-ins-mp">1 个模型<\/span>/);
  // 所属项目会话数（被替换的跨范围值）由元信息行次级段承载
  assert.match(meta, /<span class="zu-ins-scope">所属项目 3 个会话<\/span>/);
});

test('v638 session tip: shortened labels keep full names in title; ext groups carry full labels', () => {
  const raw = noStyle(render(sessionFixture()));
  const core = coreOf(raw);
  // 11 枚 KPI 图标契约退役：核心摘要零图标；缩短标签（均速/估价）经 title 承载完整名
  assert.equal((core.match(/zu-kpi-ico/g) || []).length, 0, '核心摘要不再带 KPI 图标');
  assert.match(core, /<span title="平均输出速度">均速<\/span>/);
  assert.match(core, /<span title="预估费用">估价<\/span>/);
  /* v661.4 扩展区常驻瓦片：用量/性能指标与重查询指引恢复展示（按钮/折叠不恢复） */
  const ext = extOf(raw);
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">缓存读取<\/div><div class="zu-ext-tv">416500000<\/div><\/div>/, '缓存命中原值进用量瓦片');
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">已上报思考<\/div><div class="zu-ext-tv">120000<\/div><\/div>/);
  assert.match(ext, /非思考输出（按上报）<\/div><div class="zu-ext-tv">470000<\/div><\/div>/, 'output>=reasoning 才显（590000-120000）');
  assert.match(ext, /平均 Token\/次<\/div><div class="zu-ext-tv">25058824<\/div><\/div>/, '426000000/17 取整');
  assert.match(ext, /百分位与分布/, '「在详情查看」指引瓦片保留');
  assert.match(ext, /title="各请求耗时之和，并行请求不等于实际经过时间"[^>]*><div class="zu-ext-tl">累计请求耗时</, '累计耗时口径 title 移瓦片根');
  // 门控防守（变异 M1）：零值/缺失字段不出瓦片，不显假 0
  const zeroUsage = noStyle(render(sessionFixture({
    cache_read: 0, cache_write: 0, reasoning: 0, avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0, retries: 0,
  })));
  const zeroExt = extOf(zeroUsage);
  assert.doesNotMatch(zeroExt, /缓存读取|缓存写入|已上报思考|平均耗时|平均首字延迟|累计请求耗时|重试/, '零值字段不出瓦片');
});

test('v638 session tip: cache pct moves to meta hit segment, reasoning to meta + ext', () => {
  const raw = noStyle(render(sessionFixture()));
  const meta = metaOf(raw);
  // 缓存命中改元信息段（输入标签行内联徽标退役）
  assert.match(meta, /<span class="zu-ins-mp zu-ins-hit">缓存98%<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">含思考 120000<\/span>/);
  // 核心键值不再带徽标；命中原值进扩展区用量组
  assert.doesNotMatch(coreOf(raw), /zu-ins-hit|class="hit"/, '核心键值无徽标');
  assert.match(extOf(raw), /缓存读取/, '命中原值进用量瓦片');
});

test('v300 session tip: avg output speed banded (session avg, not last turn)', () => {
  const raw = noStyle(render(sessionFixture()));
  assert.match(coreOf(raw), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="144\.1 t\/s"><b class="ok">144\.1<\/b> <small>t\/s<\/small><\/span>/);
});

test('v638 session tip: request group rows (tools/retries/code changes), models honest, timing degradation', () => {
  const raw = noStyle(render(sessionFixture()));
  const ext = extOf(raw);
  // 工具调用/重试瓦片（>0 才显）；错误缺键不渲染
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">工具调用<\/div><div class="zu-ext-tv">16<\/div><\/div>/);
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">重试<\/div><div class="zu-ext-tv">1<\/div><\/div>/);
  assert.doesNotMatch(ext, /<div class="zu-ext-tl">错误</, '缺键不渲染错误瓦片');
  // 代码变更瓦片（会话卡专属）：d.code 有值才进请求组，无值整块省略
  assert.doesNotMatch(ext, /代码变更/, '无 d.code 不渲染');
  const withCode = noStyle(render(sessionFixture({}, { code: { add: 120, del: 30, files: 4 } })));
  assert.match(extOf(withCode), /<div class="zu-ext-tile" title="\+120 \/ -30"><div class="zu-ext-tl">代码变更<\/div><div class="zu-ext-tv">\+120 \/ -30（4 文件）<\/div><\/div>/);
  assert.match(raw, /zu-turn-models/, '模型表在独立滚动区');
  const noModels = noStyle(render(sessionFixture({ models: [] })));
  /* v661 扩展区表格复用 zu-stat-table 基类——空表断言改钉模型区独有类 */
assert.doesNotMatch(noModels, /zu-pj-mhead|zu-turn-models|zu-model-rank/, '无模型不渲染空表');
  assert.match(noModels, /暂无模型明细/, '空态由分析壳占位说明承载');
  assert.doesNotMatch(metaOf(noModels), /个模型/, '空数组不当 0（价表失败降级形态）');
  // 旧快照耗时字段缺失：性能组只剩重查询指引行（不伪造 0s），速度仍显 —
  const oldSnap = noStyle(render(sessionFixture({
    avg_duration_ms: undefined, avg_ttft_ms: undefined, duration_ms: undefined, avg_tps: undefined,
  })));
  const perf = extOf(oldSnap);
  assert.doesNotMatch(perf, /<div class="zu-ext-tl">平均耗时<|<div class="zu-ext-tl">平均首字延迟<|累计请求耗时/, '耗时字段缺失=行不渲染');
  assert.match(perf, /百分位与分布/, '重查询字段给「在详情查看」指引瓦片');
  assert.match(coreOf(oldSnap), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/);
  assert.match(raw, /2026-11-08 20:42:28 — 2026-11-08 20:46:14/, '秒级时间范围');
});

test('v638 session tip: first open is detail-only analysis with zero chart DOM (T22)', () => {
  const body = noStyle(render(sessionFixture()));
  assert.doesNotMatch(body, /<canvas/, 'T22: 首次打开零 canvas');
  assert.doesNotMatch(body, /zu-chart-section/, 'rank/trend 未选时不挂 chart 分片');
  assert.match(body, /<span class="zu-ana-title">模型分析<\/span>/);
  assert.equal((body.match(/data-zu-ana-view=/g) || []).length, 1, '夹具无图表能力时仅明细一个 tab');
});

test('v300 session tip: cost gating collapses fee everywhere; locale stable', () => {
  const off = noStyle(render(sessionFixture(), 'zh', 0));
  assert.doesNotMatch(off, /预估费用|估价|平均费用\/次|计价覆盖/, '费用关：估价项/费用组/费用列一并消失');
  assert.doesNotMatch(off, /平均费用\/次/, '费用组整组隐藏');
  assert.doesNotMatch(off, /tip-fxq/);
  assert.match(coreOf(off), /title="平均输出速度">均速</, '速度格仍在');
  // 费用瓦片 + 计价覆盖指引（非 turn 卡）
  const on = extOf(noStyle(render(sessionFixture())));
  assert.match(on, /<div class="zu-ext-tl">平均费用\/次</);
  assert.match(on, /计价覆盖/);
  const en = noStyle(render(sessionFixture(), 'en'));
  assert.match(en, /Session total/);
  assert.match(en, /<span title="Avg output rate">Rate<\/span>/, '缩短标签 title 承载完整名');
  assert.match(en, /<span title="Estimated cost">Est\.<\/span>/);
  assert.match(en, /cache 98%/, 'en 文案带尾随空格');
});

test('review fix: explicit zeros degrade honestly (session avg_tps 0 → —, duration 0 → perf rows collapse)', () => {
  const zeroTps = noStyle(render(sessionFixture({ avg_tps: 0 })));
  assert.match(coreOf(zeroTps), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/, 'avg_tps 0 renders — (real zusage zero-rated-segments shape)');
  assert.doesNotMatch(zeroTps, />0(\.0)?<\/b> <small>t\/s</, 'no fake 0 t/s reading');
  const zeroDur = noStyle(render(sessionFixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 })));
  const perf = extOf(zeroDur);
  assert.doesNotMatch(perf, /平均耗时|平均首字延迟|累计请求耗时/, 'all-zero durations collapse the perf rows (undefined-only coverage before)');
  assert.match(perf, /zu-ext-see/, 'session 性能指引瓦片照常');
});
