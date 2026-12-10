const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

// v350：html() 引用 00 分片模块级助手（zuBarSortItems/ZU_BAR_KEYS/ZU_BAR_TITLES），
// VM 切片须前置拼入定义区，否则 ReferenceError（62 例回归根因的统一修法）
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');
// v127：DB 回退分支的档位行动态调用 tpsBand/tpsBandText——注入真实分档表（不含
// zuBarSpeedView，它仍由各用例的桩覆盖），保证 tooltip 内容按真实档位生成。
const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');

function render(data, lang = 'zh', live = null, show = null) {
  const context = vm.createContext({
    state: { lang, cost: 1, show: { turn: true, win: true, today: true, ...(show || {}) } },   // cost:1 = 真实默认开（buildProjectTipHTML/costTipRow 门控读它）
    L: (zh, en) => lang === 'en' ? en : zh,
    fmt: value => String(value || 0), countFmt: value => String(value || 0), sec: value => String(value || 0), secLong: value => String(value || 0),
    cachePct: () => '', shrink: false, liveStatsCur: live, bridge: { handle: null },
    subRate: { rate: null, at: 0 },   // v97：html 里子代理估算桥引用（值本身被 zuBarSpeedView stub 吞掉）
    zuBarSpeedView: value => value, zuIcoThinking: () => '<svg/>',
    /* v218：buildLiveTip 右格改读泵快照最近一段（lastView.last.tps）——切片注入 */
    lastView: { last: { tps: 102.2 } },
    /* v232：html() 读写实例闭包的速度柱状图悬停状态——切片沙箱按初值注入同形种子 */
    speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
    FXQ_ICON: '<svg class="tip-fxq"></svg>',   // v214 模块级常量不在切片内，行为测试用桩
  });
  vm.runInContext(bandHelpers, context);
  vm.runInContext(helpers, context);
  return context.html(data).tips.filter(Boolean);
}

function fixture() {
  const start = new Date(2026, 9, 19, 13, 42).getTime();
  const end = new Date(2026, 9, 19, 13, 43).getTime();
  return {
    session: { started: start, last_at: end },
    last: { tps: 102.2, startedAt: start, endedAt: end },
    last_turn: { requests: 2, output: 452, duration_ms: 16173, tps: 102.2, unrated_output: 11, started: start, ended: end },
    today: { started: start, last_at: end },
  };
}

/* v670：模型明细为排行行（三层结构），按字段提取文本 */
function modelRows(tip) {
  const rows = tip.match(/<div class="zu-mr-row[^"]*"[^>]*>[\s\S]*?<\/div>\s*<div class="zu-mr-l2">[\s\S]*?<\/div>\s*<\/div>/g) || [];
  assert.ok(rows.length, 'model rank rows exist');
  return rows;
}

function modelCell(row, name) {
  let m;
  if (name === 'name') m = row.match(/zu-mr-name zu-model-fit" title="[^"]*">([^<]*)</);
  else if (name === 'tok') m = row.match(/zu-mr-val" title="[^"]*">([^<]*)</);
  else if (name === 'req') m = row.match(/zu-mr-l">([\d.,万亿]+) 次请求/);
  /* v719b（#849）：排行辅助行 t/s 数值带档位色 <b class="档位类">66.6</b> t/s（与均速 KPI 同形态）；
   * 无速率时仍是 modelTpsText 的「—」纯文本。提取值统一成「数值 t/s」。 */
  else if (name === 'spd') {
    const band = row.match(/次请求 · <b class="[^"]*">([^<]+)<\/b> t\/s/);
    m = band ? [, band[1] + ' t/s'] : row.match(/次请求 · ([^<]+)</);
  }
  else if (name === 'cost') {
    if (/tip-fxq/.test(row)) m = row.match(/zu-turn-sep">·<\/i><span>([^<]+)<\/span><svg/);
    else m = [''];
  }
  assert.ok(m, `model ${name} cell exists`);
  return (m[1] || '').trim();
}

test('tooltip uses supplied weighted rate and complete local date ranges in both languages', () => {
  for (const lang of ['zh', 'en']) {
    const tips = render(fixture(), lang);
    const turn = tips.find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--turn"'));
    // v299：速度值经 TPS_BANDS 档位色强调（<b class="ok"> 文字色，无背景胶囊）
    assert.match(turn, /<b class="ok">102\.2<\/b> <small>t\/s<\/small>/);
    assert.doesNotMatch(turn, /27\.9 (?:tok|t)\/s/);
    // v253 口径行已删（unrated_output 字段照旧生产，仅不再展示）：基础句与「未参与测速」后缀都不出现
    assert.doesNotMatch(turn.replace(/<[^>]+>/g, ''), /未参与测速|excluded from rate|速度＝|Rate = Σ/);
    // v253 review：夹具 last_turn/today 均无 models（旧快照形态）→ 模型明细表整块不渲染（空态守卫；
    // v638 分析壳以「暂无模型明细」空态承接，不渲染表格骨架）
    // v299：本轮 tip 内联 <style> 含 .zu-pj-mhead 选择器文本——断言先剥 style 块（既有反污染模式）
    const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');
    const emptyNote = lang === 'en' ? /No model details/ : /暂无模型明细/;
    /* v661 扩展区表格复用 zu-stat-table 基类——骨架缺席断言改钉模型表独有类 */
assert.doesNotMatch(noStyle(turn), /zu-model-rank|zu-pj-mhead/);
    assert.match(noStyle(turn), emptyNote);
    const todayTip = tips.find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--today"'));
    assert.doesNotMatch(noStyle(todayTip), /zu-model-rank|zu-pj-mhead/);
    assert.match(noStyle(todayTip), emptyNote);
    // v210：全部时间范围行精确到秒（v166 先行会话/项目累计，本轮/今日合计/速率最近一段跟进；
    // 本用例未开 proj 开关，项目累计 tip 不渲染，共 4 处）
    assert.equal(tips.filter(tip => tip.includes('2026-10-19 13:42:00 — 2026-10-19 13:43:00')).length, 4);
    assert.equal(tips.filter(tip => /2026-10-19 13:4[23][^:]/.test(tip)).length, 0);   // 到分旧格式清零
  }
});

test('old remote payloads and unavailable rates do not fall back to total duration', () => {
  for (const tps of [undefined, null, 0, NaN, Infinity, '102.2']) {
    const data = fixture();
    data.last_turn.tps = tps;
    const turn = render(data).find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--turn"'));
    assert.doesNotMatch(turn, /27\.9 tok\/s/);
    assert.match(turn, /zu-stat-tip--turn/);
    assert.match(turn, /时间范围/);
  }
});

test('missing endpoints remain unavailable and live speed does not borrow a DB sample range', () => {
  const data = fixture();
  data.last.endedAt = 0;
  const db = render(data, 'zh').find(tip => tip.includes('zu-stat-tip--speed'));
  assert.match(db, /2026-10-19 13:42:00 — —/);
  const live = render(data, 'zh', { phase: 'writing', text: '12 t/s', cls: 'dim' })[0];
  assert.match(live, /renderer/);
  assert.doesNotMatch(live, /2026-10-19 13:42/);   // live 态不得借用 DB 采样时间/范围
});

test('v214 project total card: KPI/details/scale/models table/time, bilingual', () => {
  const data = fixture();
  data.session.project = {
    sessions: 3, turns: 12, requests: 45, input: 6000, output: 700, reasoning: 200,
    cache_read: 5000, cache_write: 30, total: 6700, tool_calls: 9, retries: 2,
    started: data.session.started, last_at: data.session.last_at,
    cost_usd: 12.5,
    models: [{ model: 'GLM-5.3', requests: 40, total: 6000, cost_usd: 12, avg_tps: 66.6 }, { model: 'gpt-6.1-sol', requests: 5, total: 700, cost_usd: 0.5, avg_tps: 44.4 }],
  };
  const zh = render(data, 'zh', null, { proj: true }).find(tip => tip.includes('zu-project-tip'));
  const strip = s => s.replace(/<div class="zu-md-sub"[\s\S]*?<\/div>/g, '').replace(/<[^>]+>/g, '');
  // 标题与统计范围（v331：范围胶囊由右上双范围 Tab 替代，默认选中当前项目）
  assert.match(zh, /zu-pj-title">项目累计</);
  assert.match(zh, /zu-pj-tabs/);
  assert.match(zh, /aria-selected="true"[^>]*>当前项目</);
  assert.match(zh, /aria-selected="false"[^>]*>全部项目</);
  assert.doesNotMatch(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /zu-pj-scope/, 'v331 范围胶囊已删除');
  // v638 Inspector 核心摘要：总量主数值（Token 总用量）+ 同行键值；估价 kvitem（完整语义 title=预估费用）
  assert.match(strip(zh), /6700\s*Token 总用量/);
  assert.match(zh, /title="预估费用">估价</);
  assert.match(strip(zh), /估价\s*\$12\.50/);
  // v711 §10.2：命中率=扩展区第 1 瓦片（5000/6000→83% good）、思考=用量瓦片；元信息行不再承载
  assert.match(zh, /<div class="zu-ext-tv zu-cache-good" data-zu-cache-state="valid" data-zu-cache-band="good">83%<\/div>/);
  assert.doesNotMatch(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /zu-ins-hit|含思考/, '旧元信息缓存/思考段不回归');
  assert.match(strip(zh), /输入\s*6000/);
  assert.match(strip(zh), /输出\s*700/);
  assert.match(zh, /<div class="zu-ext-tl">已上报思考<\/div><div class="zu-ext-tv">200</);
  // v638 缓存写入迁扩展区·用量瓦片（不再占核心键值行）
  assert.match(zh, /zu-ins-ext[\s\S]*缓存写入/);
  // v711 §10.3：规模段=活动摘要（请求/轮/会话）；工具/重试=活动摘要原子项（扩展区去重）
  assert.match(strip(zh), /45 次请求·12 轮请求·3 个会话/);
  assert.match(zh, /<span class="zu-ins-mp">9 次工具</, '工具在活动摘要');
  assert.match(zh, /<span class="zu-ins-mp zu-ins-act-retry">2 次重试</, '重试在活动摘要');
  assert.doesNotMatch(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /<div class="zu-ext-tl">工具调用|<div class="zu-ext-tl">重试</, '扩展区去重');
  assert.equal((zh.match(/zu-pj-tabs/g) || []).length, 1, 'v331 范围 Tab 仅头部一份');
  // v711 §10.5：当前项目=模型排行列表（2 模型 ≤6 全显，无展开按钮）；本夹具无图表能力：
  // 页签收敛为单标题+静态不可用说明（不放假 Tab），计数随 headRight 不渲染
  // v321/8.2：单页签视图壳层已有单标题——体层不再重复「模型排行」（双标题去重）
  assert.match(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /<span class="zu-ana-single-title">模型排行<\/span>/, '缺省视图=模型排行单标题（本地视图解耦图表能力）');
  assert.doesNotMatch(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /zu-mr-title/, '体层标题已去重（排序工具栏保留）');
  assert.match(zh, /zu-mr-tools/, '排序工具栏仍在');
  assert.match(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /data-zu-trend-unavail=/, '趋势不可用=静态真实原因说明');
  const projectRows = modelRows(zh);
  assert.deepEqual(projectRows.map(row => ['name', 'tok', 'req', 'spd', 'cost'].map(key => modelCell(row, key))), [
    ['GLM-5.3', '6000', '40', '66.6 t/s', '$12.00'],
    ['gpt-6.1-sol', '700', '5', '44.4 t/s', '$0.50'],
  ]);
  assert.doesNotMatch(zh.replace(/<style>[\s\S]*?<\/style>/g, ''), /zu-mr-more/);   // N<=6 无展开按钮（v303 剥内联 style）
  // 时间范围：em dash、精确到秒
  assert.match(zh, /2026-10-19 13:42:00 — 2026-10-19 13:43:00/);
  const en = render(data, 'en', null, { proj: true }).find(tip => tip.includes('zu-project-tip'));
  assert.match(en, /zu-pj-title">Project total</);
  assert.match(en, /aria-selected="true"[^>]*>Current</);   // v331 双范围 Tab 英文同链
  assert.match(strip(en), /6700\s*Total tokens/);
  // v711：思考=扩展区用量瓦片（EN 标签，取代旧「incl. reasoning」元信息段）
  assert.match(en, /<div class="zu-ext-tl">Reported reasoning<\/div><div class="zu-ext-tv">200</);
  // v638 规模段迁元信息行（en 同链）
  assert.match(strip(en), /45 requests·12 turns·3 sessions/);
  assert.doesNotMatch(en.replace(/<style>[\s\S]*?<\/style>/g, ''), /Show all/);   // N<=6 无展开按钮（英文同链）
});

test('v163 session total card: per-model table rows from snapshot models', () => {
  const data = fixture();
  data.session.total = 1250300;
  data.session.models = [{ model: 'GLM-5.3', requests: 180, total: 1200000 }, { model: '', requests: 7, total: 300 }];
  const zh = render(data, 'zh', null, { proj: false }).find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--session"'));
  const strip = s => s.replace(/<[^>]+>/g, '');
  assert.match(strip(zh), /1250300\s*Token 总用量/);   // v638 核心摘要总量主数值
  assert.match(zh, /zu-stat-time/);
  assert.match(zh, /2026-10-19 13:42:00 — 2026-10-19 13:43:00/);   // v166 精确到秒 + em dash
  const sessionRows = modelRows(zh);
  assert.deepEqual(sessionRows.map(row => ['name', 'tok', 'req', 'spd', 'cost'].map(key => modelCell(row, key))), [
    ['GLM-5.3', '1200000', '180', '—', ''],
    ['未知模型', '300', '7', '—', ''],
  ]);
  // 无 models 字段（轻量行/旧快照）：模型明细块降级但不报错
  const bare = render(fixture(), 'zh', null, { proj: false }).find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--session"'));
  assert.ok(bare, 'session card renders');
  assert.doesNotMatch(bare, /未知模型/);
});

test('v159 project cell hidden without toggle or without snapshot field', () => {
  const data = fixture();
  data.session.project = { sessions: 3, requests: 45, total: 6700 };
  assert.equal(render(data, 'zh', null, {}).find(tip => tip.includes('项目累计')), undefined);
  assert.equal(render(fixture(), 'zh', null, { proj: true }).find(tip => tip.includes('项目累计')), undefined);
});

test('v246 turn/today cards lead with total tokens and the tools table dims sub-0.1s durations', () => {
  const data = fixture();
  Object.assign(data.last_turn, { total: 752, input: 300, cache_read: 250 });
  Object.assign(data.today, { total: 900, input: 600, cache_read: 450, output: 300, reasoning: 50, retries: 1, requests: 5 });
  data.tools = { total: 3, errors: 0, list: [
    { name: 'Bash', count: 2, duration_ms: 20, errors: 0 },
    { name: 'Read', count: 1, duration_ms: 1500, errors: 0 },
  ] };
  const strip = s => s.replace(/<[^>]+>/g, '');
  const turn = render(data).find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--turn"'));
  assert.match(strip(turn), /752\s*Token 总用量/, '本轮核心摘要以总用量主数值打头（v638）');
  // v711 §10.2：命中率=扩展区第 1 瓦片（250/300→83% good），元信息行不再带徽标
  assert.match(turn, /<div class="zu-ext-tv zu-cache-good" data-zu-cache-state="valid" data-zu-cache-band="good">83%<\/div>/, '本轮命中率瓦片 83%（good）');
  assert.doesNotMatch(turn.replace(/<style>[\s\S]*?<\/style>/g, ''), /zu-ins-hit/, '旧命中率徽标不回归');
  // v638 规模段迁元信息行：请求次数仍为规模段首格（夹具无 models/tools_source 段省略）
  assert.match(strip(turn), /2 次请求/);
  const today = render(data).find(tip => tip.includes('class="zu-stat-tip zu-stat-tip--today"'));
  assert.match(strip(today), /900\s*Token 总用量/, '今日核心摘要以总用量主数值打头（v638）');
  assert.match(today, /<div class="zu-ext-tv zu-cache-good" data-zu-cache-state="valid" data-zu-cache-band="good">75%<\/div>/, '今日命中率=扩展区第 1 瓦片（450/600=75% good，§10.2）');
  const tools = render(data, 'zh', null, { tools: true }).find(tip => tip.includes('zu-stat-tip--tools'));
  assert.match(tools, /<td class="dim0">&lt;0\.1s<\/td>/, '工具表 <50ms 显「<0.1s」并弱化');
  // v304：≥50ms 耗时走 secLong（桩直出）+ title 保留完整秒数
  assert.match(tools, /<td title="1500">1500<\/td>/, '正常耗时不带弱化（secLong 桩直出 + title 全值）');
});
