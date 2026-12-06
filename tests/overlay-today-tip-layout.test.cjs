const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v638「今日合计」tooltip Inspector 3.0 结构回归（specs/stat-inspector-3.md §2/§3）：
 * 核心摘要（zu-ins-core 总量+输入/输出/均速/估价键值+构成条）→ 元信息行（zu-ins-meta
 * 缓存命中率/思考/请求·轮请求·活跃会话规模段+更多统计）→ 扩展区（zu-ins-ext 用量/性能/
 * 费用/请求四组）→ 分析壳（zu-ana--today 趋势入口强调，首开仅明细零图表 DOM）→ 页脚。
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
const extOf = s => seg(s, '<div class="zu-ins-ext"', '<div class="zu-ana"');

test('v301 today tip: 600 wide auto-height scoped style, today-specific rules, per-rule hygiene', () => {
  const style = (render(todayFixture()).match(/<style>[\s\S]*?<\/style>/) || [''])[0];
  assert.match(style, /zusage-tip-root:has\(\.zu-stat-tip--today\)\{width:min\(600px,calc\(100vw - 16px\)\)!important/);
  assert.match(style, /max-height:calc\(100vh - 24px\)!important/);
  assert.doesNotMatch(style, /:has\(\.zu-stat-tip--today\)\{[^}]*height:\d/);   // 高度自适应不写定高
  // today 专属规则随 statCompactStyle 变体继续下发（历史副行/占满规则保留）
  assert.match(style, /\.zu-stat-tip--today \.zu-stat-dsub \.hit\{color:#4ade80/);
  assert.match(style, /\.zu-stat-tip--today \.zu-turn-kpis \.zu-stat-kpi:only-child\{grid-column:1\/-1/);
  for (const r of ruleBodies(style)) {
    const sel = r.split('{')[0].trim();
    if (!sel || sel.startsWith('@media')) continue;   // v412：@media 前导片段非选择器，内部规则各自成片段受检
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
  // 构成条门控不变：缓存 99%（613/619）、思考 29%（300000/1044300）
  assert.match(core, /<div class="zu-comp-bar zu-comp-cache" aria-hidden="true" style="width:99%"><\/div>/);
  assert.match(core, /<div class="zu-comp-bar zu-comp-think" aria-hidden="true" style="width:29%"><\/div>/);
  // 元信息规模段（§2 今日=请求·轮请求·活跃会话）
  const meta = metaOf(raw);
  assert.match(meta, /<span class="zu-ins-mp zu-ins-hit">缓存命中率 99%<\/span>/, '今日卡文案=缓存命中率（其余卡=缓存）');
  assert.match(meta, /<span class="zu-ins-mp">含思考 300000<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">1457 次请求<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">631 轮请求<\/span>/, '请求轮数沿用现名与现口径');
  assert.match(meta, /<span class="zu-ins-mp">109 个活跃会话<\/span>/, 'v534 §2 改名活跃会话（元信息段）');
});

test('v638 today tip: shortened labels keep full names; usage group keeps >0 gates', () => {
  const raw = noStyle(render(todayFixture()));
  const core = coreOf(raw);
  // 11 枚 KPI 图标契约退役：核心摘要零图标；缩短标签（均速/估价）经 title 承载完整名
  assert.equal((core.match(/zu-kpi-ico/g) || []).length, 0, '核心摘要不再带 KPI 图标');
  assert.match(core, /<span title="平均输出速度">均速<\/span>/);
  assert.match(core, /<span title="预估费用">估价<\/span>/);
  const ext = extOf(raw);
  assert.match(ext, /<span class="zu-ins-k">缓存读取<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="613000000">613000000<\/span>/);
  assert.doesNotMatch(ext, /缓存写入/, 'cache_write 0 不渲染（>0 门控）');
  const withWrite = noStyle(render(todayFixture({ cache_write: 500000 })));
  assert.match(extOf(withWrite), /<span class="zu-ins-k">缓存写入<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="500000">500000<\/span>/, '缓存写入 >0 才显');
  assert.match(ext, /<span class="zu-ins-k">已上报思考<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="300000">300000<\/span>/);
  assert.match(ext, /非思考输出（按上报）<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="744300">744300<\/span>/, 'output>=reasoning 才显（1044300-300000）');
  assert.match(ext, /平均 Token\/请求<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="425532">425532<\/span>/, '620000000/1457 取整');
});

test('v638 today tip: perf group keeps titles, request group tools/retries, mhead sort filler', () => {
  const raw = noStyle(render(todayFixture()));
  const ext = extOf(raw);
  // VM 桩 sec/secLong 直出：锁定接线（真实 s/m/h 换算由 v300.2 切片验证覆盖）
  assert.match(ext, /<span class="zu-ins-k">平均耗时<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="8700">8700<\/span>/);
  assert.match(ext, /<span class="zu-ins-k">平均首字延迟<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="2100">2100<\/span>/);
  assert.match(ext, /title="各请求耗时之和，并行请求不等于实际经过时间">累计请求耗时<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="12301150">12301150<\/span>/, '累计请求耗时=Σ生成耗时（口径 title 沿用）');
  assert.match(ext, /百分位与分布/, '今日卡性能组带「在详情查看」指引行');
  // 工具调用/重试迁扩展区请求组（>0 才显）
  assert.match(ext, /<span class="zu-ins-k">工具调用<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="1127">1127<\/span>/);
  assert.match(ext, /<span class="zu-ins-k">重试<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="7">7<\/span>/);
  // 表头右侧恒为排序兜底文案（工具注记已迁扩展区，不再抢占）
  const mhead = raw.slice(raw.indexOf('zu-pj-mhead'), raw.indexOf('zu-turn-models'));
  assert.match(mhead, /按用量排序/);
  // 均无时请求组整组省略（>0 门控），兜底文案不受影响
  const noTools = noStyle(render(todayFixture({ tool_calls: 0, retries: 0 })));
  assert.doesNotMatch(extOf(noTools), /<div class="zu-ins-ghead">请求<\/div>/, '请求组无行则整组省略');
  assert.match(noTools, /按用量排序/);
  const oldSnap = noStyle(render(todayFixture({ tool_calls: undefined })));
  assert.match(extOf(oldSnap), /<span class="zu-ins-k">重试<\/span>/, '旧快照缺 tool_calls 只显重试段');
  assert.doesNotMatch(extOf(oldSnap), /<span class="zu-ins-k">工具调用<\/span>/);
  assert.match(raw, /2026-11-08 00:49:45 — 2026-11-08 22:36:40/, '秒级时间范围');
});

test('v638 today tip: honest degradation for missing aggregates, empty models, real-zero sessions', () => {
  const bare = noStyle(render(todayFixture({
    avg_duration_ms: undefined, avg_ttft_ms: undefined, avg_tps: undefined, duration_ms: undefined,
  })));
  const perf = extOf(bare);
  assert.doesNotMatch(perf, /<span class="zu-ins-k">平均耗时|<span class="zu-ins-k">平均首字延迟|累计请求耗时/, '耗时字段缺失=行不渲染不伪造');
  assert.match(perf, /百分位与分布/, '指引行仍在');
  assert.match(metaOf(bare), /109 个活跃会话/, '规模段不随耗时降级');
  assert.match(coreOf(bare), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/, '速度缺失显 —');
  const noModels = noStyle(render(todayFixture({ models: [] })));
  assert.doesNotMatch(noModels, /zu-pj-mhead|zu-turn-models|zu-stat-table/, '无模型不渲染空表');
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
    assert.equal((body.match(/data-zu-ana-view=/g) || []).length, 1, '夹具无图表能力时仅明细一个 tab');
  }
});

test('v301 today tip: cost gating collapses fee; EN locale stable', () => {
  const off = noStyle(render(todayFixture(), 'zh', 0));
  assert.doesNotMatch(off, /预估费用|估价|每请求均价|计价覆盖/, '费用关：估价项/费用组/费用列一并消失');
  assert.doesNotMatch(off, /<div class="zu-ins-ghead">费用<\/div>/, '费用组整组隐藏');
  assert.doesNotMatch(off, /tip-fxq/);
  assert.match(coreOf(off), /title="平均输出速度">均速</, '速度格仍在');
  // 开关开（默认夹具）：费用组含每请求均价 + 计价覆盖指引（非 turn 卡）
  const on = extOf(noStyle(render(todayFixture())));
  assert.match(on, /<div class="zu-ins-ghead">费用<\/div>[\s\S]*?<span class="zu-ins-k">每请求均价<\/span>/);
  assert.match(on, /计价覆盖/);
  const en = noStyle(render(todayFixture(), 'en'));
  assert.match(en, /Today/);
  assert.match(en, /All sessions today/);
  assert.match(en, /<span class="zu-ins-k">Avg time<\/span>/);
  assert.match(en, /<span class="zu-ins-k">Avg TTFT<\/span>/, 'v534 §3 改名（59fc8b78 缩写）');
  assert.match(en, /109 active sessions/, 'v534 §2 改名活跃会话');
  assert.match(en, /<span title="Avg output rate">Rate<\/span>/);   // v302.2 改名（小写 o，非旧 Output rate）
  assert.match(en, /cache hit 99%/);
});

test('review fix: explicit zeros degrade honestly (today avg_tps 0 → —, duration 0 → perf rows collapse)', () => {
  const zeroTps = noStyle(render(todayFixture({ avg_tps: 0 })));
  assert.match(coreOf(zeroTps), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/, 'avg_tps 0 renders — (real zusage zero-rated-segments shape)');
  assert.doesNotMatch(zeroTps, />0(\.0)?<\/b> <small>t\/s</, 'no fake 0 t/s reading');
  const zeroDur = noStyle(render(todayFixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 })));
  const perf = extOf(zeroDur);
  assert.doesNotMatch(perf, /平均耗时|平均首字延迟|累计请求耗时/, 'all-zero durations collapse the perf rows (undefined-only coverage before)');
  assert.match(perf, /百分位与分布/, 'today 性能组保留指引行');
  // 旧远端快照缺轮数/会话数：整段省略（!= null 门控同语义，不伪造 0 也不伪造 —）
  const oldRemote = noStyle(render(todayFixture({ turns: undefined, sessions: undefined })));
  const meta = metaOf(oldRemote);
  assert.match(meta, /1457 次请求/, '请求段仍在');
  assert.doesNotMatch(meta, /轮请求|活跃会话/, '缺字段整段省略');
});
