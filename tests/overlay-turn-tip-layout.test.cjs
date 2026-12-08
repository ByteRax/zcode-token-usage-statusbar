const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* v638「本轮」tooltip Inspector 3.0 结构回归：
 * 卡内六段——statHead 标题行 → zu-ins-core 核心摘要（总量主数值+输入/输出/均速/估价
 * 键值组+构成条）→ zu-ins-meta 元信息行（缓存/思考/规模段/范围说明）→
 * zu-ana 分析壳（首开仅明细，
 * 零图表 DOM）→ zu-stat-time 页脚。v299 旧四行 KPI 卡与 11 枚图标契约退役；
 * 「缺失显 — 不伪造 0」、tools_source 门控、费用开关、密度门控原样保留。 */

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
  return context.html(data).tips.filter(Boolean).find(t => t.includes('class="zu-stat-tip zu-stat-tip--turn"'));
}

function fixture(over, proj) {
  const start = new Date(2026, 10, 8, 20, 42, 28).getTime();
  const end = new Date(2026, 10, 8, 20, 46, 14).getTime();
  return {
    session: Object.assign({ started: start, last_at: end, turns: 628 },
      proj ? { project: Object.assign({ total: 1, requests: 1 }, proj) } : {}),
    last: { tps: 147.8, startedAt: start, endedAt: end },
    last_turn: Object.assign({
      requests: 17, total: 4601400, input: 4593200, output: 8172, cache_read: 4593200,
      reasoning: 300, tps: 147.8, avg_duration_ms: 6500, avg_ttft_ms: 3200, duration_ms: 226500,
      cost_usd: 2.7, tool_calls: 16, retries: 1, tool_errors: 0, tools_source: 'turn_usage',
      started: start, ended: end,
      models: [{ model: 'GLM-5.3-FlashX', requests: 17, total: 4601400, cost_usd: 2.7, rates: {} }],
    }, over || {}),
    today: { started: start, last_at: end },
  };
}
const stripAll = s => s.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '');
const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');   /* 剥 style 留标签：类名/结构切片用 */
/* v638 分段切片：核心摘要 / 元信息行 / 扩展区（style 块含 zu-ins-* 选择器文本，须先剥） */
const seg = (s, a, b) => { const i = s.indexOf(a); const j = i >= 0 ? s.indexOf(b) : -1; return s.slice(i, j >= 0 ? j : undefined); };
const coreOf = s => seg(s, '<div class="zu-ins-core"', '<div class="zu-ins-meta"');
const metaOf = s => seg(s, '<div class="zu-ins-meta"', '<div class="zu-ins-ext"');
/* v661.3 扩展区移除：extOf 退化为 meta→ana 区间（仅供 doesNotMatch 断言） */
const extOf = s => seg(s, '<div class="zu-ins-meta"', '<div class="zu-ana"');

test('v299 turn tip: 540 wide auto-height scoped style with hygiene guards', () => {
  const tip = render(fixture());
  const style = (tip.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
  assert.match(style, /zusage-tip-root:has\(\.zu-stat-tip--turn\)\{width:min\(540px,calc\(100vw - 16px\)\)!important/);
  assert.match(style, /max-height:calc\(100vh - 24px\)!important/);
  assert.doesNotMatch(style, /\.zusage-tip-root:has\(\.zu-stat-tip--turn\)\{[^}]*height:\d/);   // 高度自适应：不写定高
  assert.match(style, /box-sizing:border-box!important/);
  // 作用域隔离：每条规则的选择器都必须锚定本轮卡（zu-turn-* 自有类或 --turn/:has 作用域），
  // 裸 .zu-stat-* / .tip / .tbody 选择器会波及其余五张统计卡=红
  for (const rule of style.replace(/^<style>/, '').replace(/<\/style>$/, '').split('}')) {
    const sel = rule.split('{')[0].trim();
    if (!sel || sel.startsWith('@media')) continue;   // v412：@media 前导片段非选择器，内部规则各自成片段受检
    assert.ok(
      /zu-turn-|^\.zu-stat-tip--turn|:has\(\.zu-stat-tip--turn\)|:is\(\.zu-stat-tip--(turn|session|today|project)/.test(sel),
      '越域选择器: ' + sel);
  }
  // tip 本体/滚动层禁注入 display（inline display:none 被压死=永不消失的既有事故形态）。
  // v299.1：逐规则匹配（[^{] 可跨 }，宽泛形态会误命中后续 ::-webkit-scrollbar 的 display）
  const ruleBodies = style.replace(/^<style>/, '').replace(/<\/style>$/, '').split('}');
  for (const r of ruleBodies) {
    if (/^\.zusage-tip-root:has\(\.zu-stat-tip--turn\)\{/.test(r.trim()) ||
        /^\.zusage-tip-root:has\(\.zu-stat-tip--turn\) \.tbody\{/.test(r.trim())) {
      assert.doesNotMatch(r, /display/, 'tip/tbody 禁注入 display: ' + r.trim().slice(0, 60));
    }
  }
});

test('v638 turn tip: core summary = total headline + input/output/rate/cost kv in order', () => {
  const raw = noStyle(render(fixture()));
  const core = coreOf(raw);
  // 渲染顺序：输入 → 输出 → 均速 → 估价（旧四行 KPI 卡退役，同行键值组承接）
  const order = ['>输入<', '>输出<', 'title="平均输出速度"', 'title="预估费用"'].map(k => core.indexOf(k));
  for (let i = 0; i < order.length - 1; i++) assert.ok(order[i] >= 0 && order[i] < order[i + 1], '核心键值序错: ' + i);
  // 总量主数值 + 「Token 总用量」标签；键值直出（VM 桩 fmt）且完整值进 title
  assert.match(core, /<div class="zu-ins-tval">4601400<\/div><div class="zu-ins-tlabel">Token 总用量<\/div>/);
  assert.match(core, /<span class="zu-ins-k"><span class="zu-kpi-label">输入<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="4593200">4593200<\/span>/);
  assert.match(core, /<span class="zu-ins-k">输出<\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="8172">8172<\/span>/);
  // 构成条（statCompBar 门控不变）：缓存条 100%、思考条 4%（300/8172）
  assert.match(core, /<div class="zu-comp-bar zu-comp-cache" aria-hidden="true" style="width:100%"><\/div>/);
  assert.match(core, /<div class="zu-comp-bar zu-comp-think" aria-hidden="true" style="width:4%"><\/div>/);
});

test('v638 turn tip: meta row carries hit/reasoning segments, scale trio, scope note, more button', () => {
  const raw = noStyle(render(fixture()));
  const meta = metaOf(raw);
  // 缓存命中改元信息段（v299.1 输入格内联徽标与「缓存命中」长文案退役）
  assert.match(meta, /<span class="zu-ins-mp zu-ins-hit">缓存100%<\/span>/);
  assert.doesNotMatch(meta, /缓存命中/);
  // 含思考段（原值 300 进扩展区·用量组，用例 4 钉扩展值）
  assert.match(meta, /<span class="zu-ins-mp">含思考 300<\/span>/);
  // 规模段（§2 本轮=请求·模型·工具）
  assert.match(meta, /<span class="zu-ins-mp">17 次请求<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">1 个模型<\/span>/);
  assert.match(meta, /<span class="zu-ins-mp">16 次工具<\/span>/);
  // 被替换的跨范围值进元信息行次级段（有值才显示对应片段）
  assert.match(meta, /<span class="zu-ins-scope">所属会话累计 628 轮<\/span>/);
  assert.doesNotMatch(meta, /所属项目/, '项目缺失时片段省略');
  const withProj = noStyle(render(fixture({}, { sessions: 24 })));
  assert.match(withProj, /所属项目 24 个会话/, '项目会话数可用时真实显示');
  // v661.3：「更多统计」开关已整体移除
  assert.doesNotMatch(meta, /zu-ins-more|更多统计/);
});

test('v638 turn tip: shortened labels keep full names in title; ext groups carry full labels', () => {
  const raw = noStyle(render(fixture()));
  const core = coreOf(raw);
  // 11 枚 KPI 图标契约退役：核心摘要零图标；缩短标签（均速/估价）经 title 承载完整名
  assert.equal((core.match(/zu-kpi-ico/g) || []).length, 0, '核心摘要不再带 KPI 图标');
  assert.match(core, /<span title="平均输出速度">均速<\/span>/);
  assert.match(core, /<span title="预估费用">估价<\/span>/);
  /* v661.4 扩展区常驻瓦片：用量指标恢复展示 */
  const ext = extOf(raw);
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">缓存读取<\/div><div class="zu-ext-tv">4593200<\/div><\/div>/, '缓存命中原值进用量瓦片');
  assert.match(ext, /<div class="zu-ext-tile"(?: title="[^"]*")?><div class="zu-ext-tl">已上报思考<\/div><div class="zu-ext-tv">300<\/div><\/div>/);
  assert.match(ext, /非思考输出（按上报）<\/div><div class="zu-ext-tv">7872<\/div><\/div>/, 'output>=reasoning 才显（8172-300）');
  assert.match(ext, /平均 Token\/次<\/div><div class="zu-ext-tv">270671<\/div><\/div>/, '4601400/17 取整');
  assert.match(ext, /title="各请求耗时之和，并行请求不等于实际经过时间"[^>]*><div class="zu-ext-tl">累计请求耗时</, '累计耗时口径 title 移瓦片根');
});

test('v299 turn tip: speed value banded by TPS_BANDS, plain text emphasis only', () => {
  const raw = noStyle(render(fixture()));
  // 147.8 t/s ∈ 流畅档 70–150 → cls "ok"（全局 .ok{color} 文字色，无背景）
  assert.match(raw, /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="147\.8 t\/s"><b class="ok">147\.8<\/b> <small>t\/s<\/small><\/span>/);
  assert.doesNotMatch(raw, /zu-speed-bandtag/, '不使用速度胶囊');
});

test('v534 turn tip: tool calls gated by tools_source in meta segment and request group', () => {
  const raw = noStyle(render(fixture()));
  // 元信息规模段第三格：tools_source="turn_usage" 才显数值（真实 0 显 0）
  assert.match(metaOf(raw), /<span class="zu-ins-mp">16 次工具<\/span>/);
  const zero = noStyle(render(fixture({ tool_calls: 0, retries: 0, tool_errors: 0 })));
  assert.match(metaOf(zero), /<span class="zu-ins-mp">0 次工具<\/span>/, 'turn_usage + 真实 0 显 0');
  // 扩展区请求组：工具调用/重试/错误均 >0 才显 → 全 0 时整组省略（不显空盒）
  assert.doesNotMatch(extOf(zero), /工具调用|重试|错误/, '请求瓦片 >0 门控（全 0 省略）');
  // 回退帧（tools_source!=="turn_usage"）：规模段与请求组都不显工具数值
  const fb = noStyle(render(fixture({ tools_source: 'fallback' })));
  assert.doesNotMatch(metaOf(fb), /次工具/, '回退帧不显工具数值');
  assert.doesNotMatch(extOf(fb), /工具调用/);
  // 分析壳头部整行不渲染（单页签 + 排序兜底文案已删）；标题文字也已删；旧 scale 行容器不回归
  assert.doesNotMatch(raw, /zu-ana-head|按用量排序|data-zu-sortfiller/, '头部整行不渲染、无排序兜底文案');
  assert.doesNotMatch(raw, /模型分析|模型明细/, '不含标题文字');
  assert.doesNotMatch(raw, /zu-stat-scale/, '旧 scale 行容器不回归');
});

test('v299 turn tip: cost gating leaves no empty card', () => {
  const off = noStyle(render(fixture(), 'zh', 0));
  assert.doesNotMatch(off, /预估费用|估价/, '费用关：核心估价项与模型表费用列一并消失');
  assert.doesNotMatch(off, /tip-fxq/);
  assert.doesNotMatch(off, /平均费用\/次/, '费用组整组不存在');
  assert.match(coreOf(off), /title="平均输出速度">均速</, '均速键值仍在（重排而非留空）');
  // 费用瓦片（turn 卡无计价覆盖指引）
  assert.match(extOf(noStyle(render(fixture()))), /<div class="zu-ext-tl">平均费用\/次</);
  assert.doesNotMatch(extOf(noStyle(render(fixture()))), /计价覆盖/, 'turn 卡不带计价覆盖指引');
  // 快照缺 cost_usd：核心估价项不渲染（不显假 0）；turn 卡无计价覆盖指引，费用组随之收起
  const noFee = noStyle(render(fixture({ cost_usd: undefined })));
  assert.doesNotMatch(coreOf(noFee), /估价|tip-fxq/, '缺 cost_usd 不渲染估价');
  assert.doesNotMatch(noFee, /平均费用\/次/);
  assert.match(noFee, /<span class="zu-mr-r"><span>\d+%<\/span><i class="zu-turn-sep">·<\/i><span>\$2\.70<\/span>/, '开关开时排行行费用段保留（模型自带 cost_usd，随 fx 折算）');
});

test('v670 turn tip: multi-model rank list sorted desc, full list rendered, long names titled', () => {
  const many = Array.from({ length: 10 }, (_, i) => (
    { model: 'model-' + i, requests: 1, total: 1000 - i, cost_usd: 0.1 }));
  const raw = noStyle(render(fixture({ models: many })));
  assert.match(raw, /zu-mrank/, '排行容器');
  assert.equal((raw.match(/class="zu-mr-row/g) || []).length, 6, 'standard 档默认前 6 行 + 展开按钮');
  assert.match(raw, /查看全部 10 个模型/, '更多按钮');
  const names = [...raw.matchAll(/zu-mr-name zu-model-fit" title="(model-\d)"/g)].map(m => m[1]);
  assert.deepEqual(names.slice(0, 3), ['model-0', 'model-1', 'model-2'], '按 Token 用量降序');
  // 长模型名：title 属性完整名可访问
  const longRaw = render(fixture({ models: [{ model: 'x'.repeat(80), requests: 1, total: 5, cost_usd: 0.01 }] }));
  assert.match(longRaw, /title="x{20}/, '完整名进 title');
});

test('v299 turn tip: honest degradation without fake zeros', () => {
  const noTps = noStyle(render(fixture({ tps: undefined })));
  assert.match(coreOf(noTps), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/);
  // 耗时全缺：turn 卡性能组无重查询指引行 → 整组不渲染（不伪造 0s）
  const noTiming = noStyle(render(fixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 })));
  const extN = extOf(noTiming);
  assert.doesNotMatch(extN, /平均耗时/, '性能组整组收起');
  assert.doesNotMatch(extN, /平均耗时|平均首字延迟|累计请求耗时/);
  const partial = noStyle(render(fixture({ avg_duration_ms: 0 })));
  const perf = extOf(partial);
  assert.doesNotMatch(perf, /<div class="zu-ext-tl">平均耗时</, '缺失格不渲染');
  assert.match(perf, /<div class="zu-ext-tl">平均首字延迟</, '存在瓦片照常');
  assert.match(partial, /2026-11-08 20:42:28 — 2026-11-08 20:46:14/, '秒级时间范围');
});

test('v638 turn tip: full value preserved in title fallback (per-value shrink buckets retired)', () => {
  /* SOURCE_ISSUE（仅记录，不改源码）：specs/stat-inspector-3.md §4「长度分桶 turnVBkt 沿用」
   * 未在 zu-ins-core 值节点落实——insKvItem 无长度分桶形参，turnVBkt 现仅剩工具卡消费
   * （07-instance-render-and-tips.js:2779）。长值当前只靠 title 兜底，本用例钉住该兜底契约。 */
  const raw = noStyle(render(fixture({ total: 123456789012, input: 123456789012 })));
  assert.match(raw, /<span class="zu-ins-v(?: zu-turn-l[12])?" title="123456789012">123456789012<\/span>/, '完整值进 title 兜底');
  const mid = noStyle(render(fixture({ total: 1234567890 })));
  assert.match(mid, /<div class="zu-ins-tval">1234567890<\/div>/);
});

test('v638 turn tip: compact shows scale-only meta with collapsed ext; detail expands ext', () => {
  const cmp = noStyle(render(fixture(), 'zh', 1, 'compact'));
  const meta = metaOf(cmp);
  assert.match(meta, /17 次请求/);
  assert.match(meta, /1 个模型/);
  assert.match(meta, /16 次工具/);
  assert.doesNotMatch(meta, /缓存|含思考|所属会话/, 'compact 元信息只规模段（缓存/思考/范围说明不渲染）');
  assert.match(cmp, /<div class="zu-ins-ext">/, 'v661.4 扩展区常驻（compact 亦显，无折叠）');
  assert.doesNotMatch(cmp, /zu-comp-bar/, '构成条 compact 不画');
  const det = noStyle(render(fixture(), 'zh', 1, 'detail'));
  assert.match(det, /<div class="zu-ins-ext">/, 'detail 档常驻');
  /* v661 默认展开：standard 缺省即开（此前默认收起），仅显式收起才关 */
  const std = noStyle(render(fixture(), 'zh', 1, ''));
  assert.match(std, /<div class="zu-ins-ext">/, 'standard 档常驻');
});

test('v638 turn tip: first open is detail-only analysis with zero chart DOM (T22)', () => {
  for (const density of ['', 'compact', 'detail']) {
    const body = noStyle(render(fixture(), 'zh', 1, density));
    assert.doesNotMatch(body, /<canvas/, 'T22: 首次打开零 canvas（' + (density || 'standard') + '）');
    assert.doesNotMatch(body, /zu-chart-section/, 'rank/trend 未选时不挂 chart 分片');
    assert.match(body, /<div class="zu-ana" data-zu-ana-kind="turn">/);
    assert.doesNotMatch(body, /zu-ana-title|模型分析/, '分析壳头部不渲染标题文字');
    assert.equal((body.match(/data-zu-ana-view=/g) || []).length, 0, '夹具无图表能力：单页签按钮不渲染（点了也不会变的死按钮）');
    assert.doesNotMatch(body, /zu-ana-tab/, '无页签按钮');
  }
});

test('v299 turn tip: english locale', () => {
  const en = render(fixture(), 'en');
  assert.match(en, /Latest turn/);
  assert.match(en, /Total tokens/);
  assert.match(en, /cache 100%/);   // 元信息段内联短文案（en 键带尾随空格）
  // 工具段 EN 标签 Tool calls（规模段+扩展区），耗时行新标签迁扩展区
  assert.match(en, /Tool calls/, '工具瓦片 EN 标签');
  assert.match(en, /Avg TTFT/);
  assert.match(en, /Total req\. time/);
  assert.doesNotMatch(en, /tools 16 calls/, '旧注记文案不回归');
});

test('review fix: explicit zeros degrade honestly (turn avg_tps/duration 0 → — or collapse, never fake 0)', () => {
  const zeroTps = noStyle(render(fixture({ tps: 0 })));
  assert.match(coreOf(zeroTps), /<span title="平均输出速度">均速<\/span><\/span><span class="zu-ins-v(?: zu-turn-l[12])?" title="—">—<\/span>/, 'avg_tps 0 renders — (real zusage zero-rated-segments shape)');
  assert.doesNotMatch(zeroTps, />0(\.0)?<\/b> <small>t\/s</, 'no fake 0 t/s reading');
  const zeroDur = noStyle(render(fixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 })));
  assert.doesNotMatch(extOf(zeroDur), /平均耗时/, 'all-zero durations collapse the perf group (turn has no see-details row)');
  assert.match(extOf(noStyle(render(fixture({ avg_duration_ms: 0 })))), /平均首字延迟/, 'partial zero keeps remaining perf tiles');
});
