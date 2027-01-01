const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart, stripKeyframes } = require('./helpers/overlay-extract.cjs');

/* v638「今日合计」tooltip Inspector 3.0 结构回归（v711 3.1 增量 supersede specs/stat-inspector-3.md §10）：
 * 核心摘要（zu-ins-core 总量+输入/输出/均速/估价键值+构成条）→ 元信息行（zu-ins-meta
 * 左侧活动摘要：请求·轮请求·活跃会话，右侧完整时间）→ 扩展区（zu-ins-ext，缓存命中率
 * 恒第 1 瓦片、缓存读取第 2，§10.2；工具/重试=活动摘要并在扩展区去重，§10.3）→
 * 分析壳（zu-ana--today，缺省模型排行，§10.5，首开仅本地视图零图表 DOM）。
 * v301 旧四行 KPI 卡与 11 枚图标契约退役；「缺失显 — 不伪造 0」、缓存写入 >0 门控、
 * 轮数/会话数 != null 门控、费用开关原样保留。 */

// v350：html() 引用 00 分片模块级助手（zuBarSortItems/ZU_BAR_KEYS/ZU_BAR_TITLES），
// VM 切片须前置拼入定义区，否则 ReferenceError（62 例回归根因的统一修法）
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');
const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');

function render(data, lang = 'zh', cost = 1, density = '') {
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
  return context.html(data).tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--today"'));
}

function todayFixture(over) {
  const start = new Date(2026, 10, 8, 0, 49, 45).getTime();
  const end = new Date(2026, 10, 8, 22, 36, 40).getTime();
  const today = {
    requests: 1457, input: 619000000, output: 1044300, cache_read: 613000000, total: 620000000,
    reasoning: 300000, retries: 7, cache_write: 0, turns: 631, sessions: 109, tool_calls: 1127,
    avg_duration_ms: 8700, avg_ttft_ms: 2100, avg_tps: 151.6, duration_ms: 12301150,
    started: start, last_at: end, cost_usd: 52.3,
    models: [{ model: 'GLM-5.3-FlashX', requests: 1457, total: 620000000, cost_usd: 52.3,
      rates: { input: 0.002, output: 0.008 } }],
  };
  if (over) Object.assign(today, over);
  return {
    session: { project: 'Demo 项目', total: 1, started: start, last_at: end },
    last: { tps: 156.1, startedAt: start, endedAt: end },
    recent: [{ sid: 'sess_main', total: 1, started: start, last_at: end }],
    today,
  };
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

test('v301 today tip: 600 wide auto-height scoped style, today-specific rules, per-rule hygiene', () => {
  const style = (render(todayFixture()).match(/<style>[\s\S]*?<\/style>/) || [''])[0];
  assert.match(style, /zusage-tip-root:has\(\.zu-stat-tip--today\)\{width:min\(600px,calc\(100vw - 16px\)\)!important/);
  assert.match(style, /max-height:calc\(100vh - 24px\)!important/);
  assert.doesNotMatch(style, /:has\(\.zu-stat-tip--today\)\{[^}]*height:\d/);   // 高度自适应不写定高
  // today 专属规则随 statCompactStyle 变体继续下发（历史副行/占满规则保留）
  assert.match(style, /\.zu-stat-tip--today \.zu-stat-dsub \.hit\{color:#4ade80/);
  assert.match(style, /\.zu-stat-tip--today \.zu-turn-kpis \.zu-stat-kpi:only-child\{grid-column:1\/-1/);
  // v715 起样式串带骨架动画：@keyframes 是全局命名定义而非选择器规则，按 zu 命名空间与「被本卡引用」受检后再逐条查越域
  const { css: kfFree, names: kfNames } = stripKeyframes(style);
  for (const name of kfNames) assert.match(name, /^zu/, 'keyframes 须走 zu 命名空间: ' + name);
  for (const name of kfNames) assert.match(kfFree, new RegExp('(?:^|[^\\w-])' + name + '(?![\\w-])'), 'keyframes 未被本卡样式引用: ' + name);
  for (const r of ruleBodies(kfFree)) {
    const sel = r.split('{')[0].trim();
    if (!sel || sel.startsWith('@media') || sel.startsWith('@container')) continue;   // v412：@media/@container 前导片段非选择器（v921 起容器查询同语义），内部规则各自成片段受检
    assert.ok(/zu-turn-|^\.zu-stat-tip--today|:has\(\.zu-stat-tip--today\)|:is\(\.zu-stat-tip--(turn|session|today|project)/.test(sel), '越域选择器: ' + sel);
    if (/^\.zusage-tip-root:has\(\.zu-stat-tip--today\)\{/.test(sel) ||
        /^\.zusage-tip-root:has\(\.zu-stat-tip--today\) \.tbody\{/.test(sel)) {
      assert.doesNotMatch(r, /display/, 'tip/tbody 禁注入 display');
    }
  }
});

test('v638 today tip: core summary order, meta scale trio (requests/turns/active sessions)', () => {
  const raw = noStyle(render(todayFixture()));
  const core = coreOf(raw);
  // 渲染顺序：输入 → 输出 → 均速 → 估价（旧四行 KPI 卡退役，同行键值组承接）
  const order = ['>输入<', '>输出<', 'title="平均输出速度"', 'title="预估费用"'].map(k => core.indexOf(k));
  for (let i = 0; i < order.length - 1; i++) assert.ok(order[i] >= 0 && order[i] < order[i + 1], '核心键值序错: ' + i);
  assert.match(core, /<div class="zu-ins-tval">620000000<\/div>/);
  assert.match(core, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="619000000">619000000<\/span>/);
  assert.match(core, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="1044300">1044300<\/span>/);
  assert.match(core, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="151\.6 t\/s"><b class="zu-teal">151\.6<\/b>/, '今日加权速度档色（151.6∈较快档 zu-teal）');
  // 构成条门控不变（v711 连续 raw 宽度 + 同档语义色）：缓存 99.0309%（613/619）→high、思考 28.7273%（300000/1044300）
  assert.match(core, /<div class="zu-comp-bar zu-comp-cache" aria-hidden="true"><span class="zu-comp-fill zu-cache-high" style="width:99\.0307%">/);
  assert.match(core, /<div class="zu-comp-bar zu-comp-think" aria-hidden="true"><span class="zu-comp-fill" style="width:28\.7274%">/);
  // 元信息规模段（§2 今日=请求·轮请求·活跃会话）=原子活动项；命中率/思考不再进元信息行（§10.2）
  const meta = metaOf(raw);
  assert.doesNotMatch(meta, /zu-ins-hit|含思考/, '元信息行无缓存/思考段');
  assert.match(meta, /<span class="zu-ins-mp">1457 次请求<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">631 轮请求<\/span>/, '请求轮数沿用现名与现口径');
  assert.match(meta, /<span class="zu-ins-mp">109 个活跃会话<\/span>/, 'v534 §2 改名活跃会话（元信息段）');
  // 命中率=扩展区第 1 瓦片（99%→high）
  assert.match(extOf(raw), /<div class="zu-ext-tv zu-cache-high" data-zu-cache-state="valid" data-zu-cache-band="high">99%<\/div>/, '命中率瓦片 99%（high）');
});

test('v638 today tip: shortened labels keep full names; usage group keeps >0 gates', () => {
  const raw = noStyle(render(todayFixture()));
  const core = coreOf(raw);
  // 11 枚 KPI 图标契约退役：核心摘要零图标；缩短标签（均速/估价）经 title 承载完整名
  assert.equal((core.match(/zu-kpi-ico/g) || []).length, 0, '核心摘要不再带 KPI 图标');
  assert.match(core, /<span title="平均输出速度">均速<\/span>/);
  assert.match(core, /<span title="预估费用">估价<\/span>/);
  /* v661.4 扩展区常驻瓦片：用量指标恢复展示（cache_write >0 门控保留） */
  const ext = extOf(raw);
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">缓存读取<\/div><div class="zu-ext-tv">613000000<\/div><\/div>/);
  assert.doesNotMatch(ext, /缓存写入/, 'cache_write 0 不渲染（>0 门控）');
  const withWrite = noStyle(render(todayFixture({ cache_write: 500000 })));
  assert.match(extOf(withWrite), /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">缓存写入<\/div><div class="zu-ext-tv">500000<\/div><\/div>/, '缓存写入 >0 才显');
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">已上报思考<\/div><div class="zu-ext-tv">300000<\/div><\/div>/);
  assert.match(ext, /非思考输出（按上报）<\/div><div class="zu-ext-tv">744300<\/div><\/div>/, 'output>=reasoning 才显（1044300-300000）');
  assert.match(ext, /平均 Token\/次<\/div><div class="zu-ext-tv">425532<\/div><\/div>/, '620000000/1457 取整');
});

test('v711 today tip: perf group keeps titles, tools/retries in activity summary (ext dedup), ana single title', () => {
  const raw = noStyle(render(todayFixture()));
  const ext0 = extOf(raw);
  // VM 桩 sec/secLong 直出：锁定接线；口径 title 移瓦片根（v661.4）
  assert.match(ext0, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">平均耗时<\/div><div class="zu-ext-tv">8700<\/div><\/div>/);
  assert.match(ext0, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">平均首字延迟<\/div><div class="zu-ext-tv">2100<\/div><\/div>/);
  assert.match(ext0, /title="各请求耗时之和，并行请求不等于实际经过时间"[^>]*><div class="zu-ext-tl">累计请求耗时<\/div><div class="zu-ext-tv">12301150<\/div><\/div>/, '累计请求耗时=Σ生成耗时（口径 title 在瓦片根）');
  assert.match(ext0, /百分位与分布/, '今日卡「在详情查看」指引瓦片');
  // v711 §10.3：工具/重试=活动摘要原子项；已呈现后扩展区去重
  assert.match(metaOf(raw), /<span class="zu-ins-mp">1127 次工具<\/span>/, '工具在活动摘要');
  assert.match(metaOf(raw), /<span class="zu-ins-mp zu-ins-act-retry">7 次重试<\/span>/, '重试在活动摘要');
  assert.doesNotMatch(ext0, /<div class="zu-ext-tl">工具调用</, '扩展区去重：工具瓦片不重复');
  assert.doesNotMatch(ext0, /<div class="zu-ext-tl">重试</, '扩展区去重：重试瓦片不重复');
  // v711 §10.5：分析壳头部=单标题「模型排行」；无排序兜底文案
  assert.match(raw, /<div class="zu-ana-head"><span class="zu-ana-single-title">模型排行<\/span>/, '分析壳单标题头部');
  assert.doesNotMatch(raw, /按用量排序|data-zu-sortfiller/, '无排序兜底文案');
  // 均无时活动摘要不显（>0 门控）、扩展区无瓦片
  const noTools = noStyle(render(todayFixture({ tool_calls: 0, retries: 0 })));
  assert.doesNotMatch(extOf(noTools), /工具调用|次重试|<div class="zu-ext-tl">重试/, '请求项无值不显（>0 门控）');
  const oldSnap = noStyle(render(todayFixture({ tool_calls: undefined })));
  assert.match(metaOf(oldSnap), /<span class="zu-ins-mp zu-ins-act-retry">7 次重试<\/span>/, '旧快照缺 tool_calls 只显重试活动项');
  assert.doesNotMatch(extOf(oldSnap), /<div class="zu-ext-tl">工具调用|<div class="zu-ext-tl">重试</, '扩展区去重');
  assert.match(raw, /<time class="zu-ins-range-time"[\s\S]*?2026-11-08 00:49:45[\s\S]*?2026-11-08 22:36:40/, '秒级时间范围');
});

test('v638 today tip: honest degradation for missing aggregates, empty models, real-zero sessions', () => {
  const bare = noStyle(render(todayFixture({
    avg_duration_ms: undefined, avg_ttft_ms: undefined, avg_tps: undefined, duration_ms: undefined,
  })));
  const perf = extOf(bare);
  assert.doesNotMatch(perf, /<div class="zu-ext-tl">平均耗时|<div class="zu-ext-tl">平均首字延迟|累计请求耗时/, '耗时字段缺失=行不渲染不伪造');
  assert.match(perf, /百分位与分布/, '指引瓦片仍在');
  assert.match(metaOf(bare), /109 个活跃会话/, '规模段不随耗时降级');
  assert.match(coreOf(bare), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/, '速度缺失显 —');
  const noModels = noStyle(render(todayFixture({ models: [] })));
  assert.doesNotMatch(noModels, /zu-mrank|zu-mr-row/, '无模型不渲染空排行');
  assert.match(noModels, /暂无模型明细/, '空态由分析壳占位说明承载');
  const noData = noStyle(render(todayFixture({ sessions: 0 })));
  assert.match(metaOf(noData), /<span class="zu-ins-mp">0 个活跃会话<\/span>/, '0 会话=真实计数非伪造');
});

test('v638 today tip: first open is detail-only analysis with zero chart DOM (T22)', () => {
  assert.match(noStyle(render(todayFixture())), /zu-ana--today/, '今日卡趋势入口强调修饰类');
  for (const density of ['', 'compact', 'detail']) {
    const body = noStyle(render(todayFixture(), 'zh', 1, density));
    assert.doesNotMatch(body, /<canvas/, 'T22: 首次打开零 canvas（' + (density || 'standard') + '）');
    assert.doesNotMatch(body, /zu-chart-section/, 'rank/trend 未选时不挂 chart 分片');
    assert.equal((body.match(/data-zu-ana-view=/g) || []).length, 0, '夹具无图表能力：单页签按钮不渲染（死按钮）');
  }
});

test('v301 today tip: cost gating collapses fee; EN locale stable', () => {
  const off = noStyle(render(todayFixture(), 'zh', 0));
  assert.doesNotMatch(off, /预估费用|估价|平均费用\/次|计价覆盖/, '费用关：估价项/费用组/费用列一并消失');
  assert.doesNotMatch(off, /平均费用\/次/, '费用组整组隐藏');
  assert.doesNotMatch(off, /tip-fxq/);
  assert.match(coreOf(off), /title="平均输出速度">均速</, '速度格仍在');
  // 费用瓦片 + 计价覆盖指引（非 turn 卡）
  const on = extOf(noStyle(render(todayFixture())));
  assert.match(on, /<div class="zu-ext-tl">平均费用\/次</);
  assert.match(on, /计价覆盖/);
  const en = noStyle(render(todayFixture(), 'en'));
  assert.match(en, /Today/);
  assert.match(en, /All sessions today/);
  assert.match(en, /<div class="zu-ext-tl">Avg time</);
  assert.match(en, /<div class="zu-ext-tl">Avg TTFT</, 'v534 §3 改名（59fc8b78 缩写）');
  assert.match(en, /109 active sessions/, 'v534 §2 改名活跃会话');
  assert.match(en, /<span title="Avg output rate">Rate<\/span>/);   // v302.2 改名（小写 o，非旧 Output rate）
  // v711：en 命中率=扩展区瓦片（取代旧元信息「cache hit 99% 」短文案）
  assert.match(en, /<div class="zu-ext-tl">Cache hit rate<\/div><div class="zu-ext-tv zu-cache-high" data-zu-cache-state="valid" data-zu-cache-band="high">99%<\/div>/);
});

test('review fix: explicit zeros degrade honestly (today avg_tps 0 → —, duration 0 → perf rows collapse)', () => {
  const zeroTps = noStyle(render(todayFixture({ avg_tps: 0 })));
  assert.match(coreOf(zeroTps), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/, 'avg_tps 0 renders — (real zusage zero-rated-segments shape)');
  assert.doesNotMatch(zeroTps, />0(\.0)?<\/b> <small>t\/s</, 'no fake 0 t/s reading');
  const zeroDur = noStyle(render(todayFixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 })));
  const perf = extOf(zeroDur);
  assert.doesNotMatch(perf, /平均耗时|平均首字延迟|累计请求耗时/, 'all-zero durations collapse the perf rows (undefined-only coverage before)');
  assert.match(perf, /zu-ext-see/, 'today 性能指引瓦片照常');
  // 旧远端快照缺轮数/会话数：整段省略（!= null 门控同语义，不伪造 0 也不伪造 —）
  const oldRemote = noStyle(render(todayFixture({ turns: undefined, sessions: undefined })));
  const meta = metaOf(oldRemote);
  assert.match(meta, /1457 次请求/, '请求段仍在');
  assert.doesNotMatch(meta, /轮请求|活跃会话/, '缺字段整段省略');
});
