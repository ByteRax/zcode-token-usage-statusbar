const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 统计卡视觉层级契约（specs/stat-inspector-3.md §3/§4 取代 stat-tooltip-visual-hierarchy §2/§3；
 * v711 §10.2 缓存命中率四档语义色取代旧 .zu-ins-hit 单档 color-mix）：
 * 旧四行 KPI 语义组 zu-krow-total/scale/timing/efficiency 退役 → Inspector 四段结构
 * .zu-ins-core/.zu-ins-meta/.zu-ins-ext/.zu-ana；statGroupCore 仅四卡注入（tools 逐字节不变）、
 * statResponsiveCore 源切片指纹不变（不依赖 git 历史：浅克隆与源码包里取不到基线提交）、
 * v638 字号阶梯（.zu-ins-tval +9 / .zu-ins-v +2 / .zu-ins-k −2 / .zu-ins-kvsub −3 等，
 * 全部 calc(var(--ui-font-size,14px)±N) 形态、颜色只在 Token 回退位）、
 * 缓存命中率四档语义色（ZU_TOKENS.cache 登记常量、文本/构成条填充同源、.zu-light 双挂载）、
 * 明细表表头/行/悬停/full 首列规则限定四卡作用域、v638 新块规则锚定卡变体（tools/速度卡零波及）。 */

/* statResponsiveCore 源切片（07 分片 `function statResponsiveCore() {` 到 `function statHead(` 之前）
 * 的 sha256；v533 实测等于基线 7a0c9252 同一切片（6883 字节）。本规格不许动响应式核心：
 * 以后确需改动时同步更新此指纹并在台账写明。 */
const RESPONSIVE_CORE_SHA256 = '8f8a7c9f439ba7a9bc65d714d8ee571182c9fba0e1767ab5f893cc9a2d1fa274';
/* tools 变体（statCompactStyle("tools")）整段 <style> 的 sha256，v533 实测等于 v530 基线同一夹具的渲染结果
 * （6010 字节）。本规格不许改工具卡：以后确需改 tools 时同步更新此指纹。
 * v664 重钉（6010→6050 字节）：五变体共享的 .tbody 规则加 max-height:calc(100vh - 36px)!important——
 * v331 项目卡 36px 帽推广到全部统计卡变体（12-07 用户规格「不超过窗口高度不出滚动条」），
 * tools 卡与四卡同帽，样式结构（选择器 / 作用域 / 不含响应式核心）未变。 */
const TOOLS_STYLE_SHA256 = 'caf2595e66b286d21566fdb35e9c6eebb10a55bf788ba83d2fd391a58f393c5a';   // v670：.zu-pj-mtitle 规则与模型表 100px 帽随模型表退役
const SHARD = '07-instance-render-and-tips.js';

const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');
const shardSrc = readOverlayPart(SHARD);

const RENDER_CTX = {
  state: { lang: 'zh', cost: 1, show: { turn: true, win: true, today: true, proj: true } },
  L: (zh) => zh, fmt: v => String(v || 0), countFmt: v => String(v || 0),
  sec: v => String(v || 0), secLong: v => String(v || 0), cachePct: () => '',
  shrink: false, liveStatsCur: null, bridge: { handle: null }, subRate: { rate: null, at: 0 },
  zuBarSpeedView: () => null, zuIcoThinking: () => '<svg/>',
  lastView: { last: { tps: 0 } }, speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
  FXQ_ICON: '<svg class="tip-fxq"></svg>',
};

function turnFixture(over) {
  return {
    session: {
      turns: 3, total: 500, input: 400, output: 100, cache_read: 300, requests: 4,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200,
    }, last: { tps: 0 },
    last_turn: Object.assign({
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900,
      started: 1, ended: 2,
      avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      models: [
        { model: 'glm-big', requests: 1, total: 1000, cost_usd: 0.5, avg_tps: 66.6 },
        { model: 'glm-small', requests: 1, total: 200 },
      ],
    }, over || {}),
    today: todayData(),
  };
}

function todayData() {
  return {
    total: 4000, input: 3000, output: 1000, cache_read: 2500, requests: 5,
    turns: 2, sessions: 1, started: 1, last_at: 2,
    avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
    models: [{ model: 'glm-big', requests: 5, total: 4000, cost_usd: 1.2, avg_tps: 88.1 }],
  };
}

function projectFixture() {
  const data = turnFixture();
  data.session.project = {
    started: 1, last_at: 2, total: 900, input: 600, output: 300, cache_read: 200,
    sessions: 2, turns: 3, requests: 8, tool_calls: 1, retries: 0,
    avg_duration_ms: 1200, avg_ttft_ms: 500, duration_ms: 4000,
    models: [{ model: 'glm-big', requests: 5, total: 700, cost_usd: 0.7, avg_tps: 55.1 }],
  };
  return data;
}

function toolsPayload() {
  return { tools: { total: 1, errors: 0, list: [{ name: 'Bash', count: 1, duration_ms: 100, errors: 0 }] } };
}

function renderStat(data, variant, statePatch, ctxPatch) {
  const seed = Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, statePatch || {}),
  });
  const ctx = vm.createContext(seed);
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers, ctx);
  if (ctxPatch) ctxPatch(ctx);
  const needle = variant === 'project' ? 'zu-stat-tip--project"' : 'class="zu-stat-tip zu-stat-tip--' + variant + '"';
  const tip = ctx.html(data).tips.filter(Boolean).find(t => t.includes(needle));
  assert.ok(tip, variant + ' card renders');
  return tip;
}

const styleOf = tip => (tip.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
const noStyle = tip => tip.replace(/<style>[\s\S]*?<\/style>/g, '');

function rules(style) {
  return style.replace(/^<style>/, '').replace(/<\/style>$/, '').split('}')
    .map(r => r.trim()).filter(Boolean)
    .map(r => { const i = r.indexOf('{'); return i < 0 ? null : { sel: r.slice(0, i).trim(), body: r.slice(i + 1) }; })
    .filter(Boolean)
    .map(r => Object.assign(r, { list: r.sel.split(',').map(s => s.trim()) }));
}

/* calc(var(--ui-font-size,14px) ± Npx) 或 var(--ui-font-size,14px) → 相对 14px 基准的 px 偏差 */
function fsDelta(body) {
  const m = body.match(/font-size:(?:calc\()?var\(--ui-font-size,14px\)\s*(?:([+-])\s*(\d+)px\s*\)?)?/);
  if (!m) return null;
  return m[1] === undefined ? 0 : (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10);
}

const classCount = sel => (sel.match(/\./g) || []).length;

function extractSrc(src, startNeedle, endNeedle) {
  const a = src.indexOf(startNeedle);
  assert.ok(a >= 0, '切片起点未找到: ' + startNeedle);
  const b = src.indexOf(endNeedle, a + startNeedle.length);
  assert.ok(b > a, '切片终点未找到: ' + endNeedle);
  return src.slice(a, b);
}

/* statGroupCore 的 v638 Inspector 块（specs/stat-inspector-3.md §3/§4 注释锚 → 块尾 @media 兜底） */
const V638_BLOCK = extractSrc(shardSrc,
  '/* ---------- v638 Inspector 3.0',
  "repeat(2,minmax(0,1fr))!important}}';");

const VARIANTS = ['turn', 'session', 'today', 'project'];
const fixtureFor = v => (v === 'project' ? projectFixture() : turnFixture());

/* 图表能力可用、本地 pane 的全部项目 ctx（分片渲染期才读 window/api——ctxPatch 后注入即可） */
function chartableAllCtx(ctx) {
  ctx.projTipKey = ':1';   /* pj.started=1 → pjKey=":1"；预置避免 html() 归属键重置回 cur */
  ctx.projTipScope = 'all';
  ctx.state.data = { all_projects: chartableAllCtx.fixture };
  ctx.window = Object.assign(ctx.window || {}, { __zusagePluginState: { usageChart: true } });
  ctx.api = { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' }) };
}
chartableAllCtx.fixture = {
  projects_total: 3, cost_usd: 0.5, avg_tps: 42.5, total: 300, input: 200, output: 100, cache_read: 50,
  requests: 6, turns: 4, sessions: 3,
  avg_duration_ms: 1000, avg_ttft_ms: 500, duration_ms: 3000,
  projects: [{
    name: 'p1', directory: '/tmp/p1', total: 100, input: 60, output: 40, cache_read: 10,
    requests: 2, turns: 1, sessions: 1, cost_usd: 0.5, avg_tps: 42.5,
    models: [{ model: 'glm-big', requests: 2, total: 100, cost_usd: 0.5, avg_tps: 42.5 }],
  }],
};

test('v638 四卡四段齐全：.zu-ins-core/.zu-ins-meta/.zu-ins-ext（v661.4 常驻无折叠）/.zu-ana，旧 zu-krow 行组退役；tools 卡零波及（§3）', { timeout: 20000 }, () => {
  for (const variant of VARIANTS) {
    const tip = noStyle(renderStat(fixtureFor(variant), variant));
    assert.match(tip, /<div class="zu-ins-core">/, variant + ' 核心摘要在');
    assert.match(tip, /<div class="zu-ins-meta">/, variant + ' 元信息行在');
    assert.match(tip, /<div class="zu-ins-ext">/, variant + ' v661.4 扩展区常驻（无折叠无按钮）');
    assert.doesNotMatch(tip, /zu-ins-more/, variant + ' 更多统计按钮不回归');
    assert.match(tip, /<div class="zu-ana(?: zu-ana--today)?" data-zu-ana-kind="/, variant + ' 分析壳在');
    /* 旧四行 KPI 容器（语义组类）不再进四卡 DOM */
    assert.doesNotMatch(tip, /zu-turn-kpis|zu-krow-/, variant + ' 旧四行 KPI 容器退役');
  }
  /* tools 卡天然隔离：无 Inspector 四段 */
  const tools = noStyle(renderStat(toolsPayload(), 'tools', { show: { tools: true } }));
  assert.doesNotMatch(tools, /zu-ins-core|zu-ins-meta|zu-ins-ext|class="zu-ana/);
});

test('v638 全部项目：项目桶入元信息规模段、Projects/Models/Trend 三入口；费用关估价键值与费用组整组消失、无空盒（§2/§3）', { timeout: 20000 }, () => {
  const trio = renderStat(projectFixture(), 'project', {}, chartableAllCtx);
  assert.match(noStyle(trio), /个项目桶/, '项目数量入规模段（未归属经 projects_total 明示）');
  assert.deepEqual(noStyle(trio).match(/data-zu-ana-view="(\w+)"/g) || [], ['data-zu-ana-view="projects"', 'data-zu-ana-view="models"', 'data-zu-ana-view="trend"'], '三入口齐备');
  assert.match(noStyle(trio), /zu-ana-tab on" data-zu-ana-view="projects"/, '默认 Projects（项目明细，零查询）');
  assert.match(styleOf(trio), /width:min\(900px,calc\(100vw - 16px\)\)/, 'v661 宽度与视图解耦：有图表能力恒趋势宽档（切换不跳宽）');
  /* 费用关：核心估价键值消失、扩展区费用组整组不存在、明细表费用列不渲染——无空盒空列 */
  const duo = noStyle(renderStat(projectFixture(), 'project', { cost: 0 }, chartableAllCtx));
  assert.doesNotMatch(duo, /title="预估费用"/, '费用关：核心无估价键值');
  assert.doesNotMatch(duo, /平均费用\/次/, '费用关：费用组整组不存在');
  assert.doesNotMatch(duo, /zu-c-cost/, '费用关：明细表费用列不渲染');
  assert.match(duo, /缓存读取/, '费用关：用量瓦片仍在');
  assert.match(duo, /平均耗时/, '费用关：性能瓦片仍在');
});

test('v638 缺数据不留空盒：耗时缺失性能组无对应行（turn 整组消失、session 仅剩指引行）；费用关同款（§3.4）', { timeout: 20000 }, () => {
  /* turn：无百分位指引（不支持）、耗时全缺 → 性能组整组消失 */
  const noTiming = noStyle(renderStat(turnFixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 }), 'turn'));
  assert.doesNotMatch(noTiming, /平均耗时/, '性能组门控收起时不输出组容器');
  assert.doesNotMatch(noTiming, /平均耗时|平均首字延迟|累计请求耗时/, '无耗时行');
  assert.doesNotMatch(noTiming, /zu-ext-see|百分位与分布/, '指引瓦片随扩展区移除');
  assert.match(noTiming, /缓存读取/, '有数据瓦片照常');
  /* session：耗时缺但 percentiles 指引瓦片可达 → 性能仅指引瓦片 */
  const sessData = turnFixture();
  Object.assign(sessData.session, { avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 });
  const noTimingSess = noStyle(renderStat(sessData, 'session'));
  assert.match(noTimingSess, /zu-ext-see/, 'session 指引瓦片撑住性能组');
  assert.match(noTimingSess, /data-zu-detailview="percentiles"/, 'percentiles 指引瓦片在');
  assert.doesNotMatch(noTimingSess, /平均耗时|平均首字延迟|累计请求耗时/, '缺数据的数值瓦片不渲染');
  /* 费用关：费用组整组消失，核心键值与用量组仍在 */
  const noCost = noStyle(renderStat(turnFixture(), 'turn', { cost: 0 }));
  assert.match(noCost, /<div class="zu-ins-core">/, '费用关核心区仍在');
  assert.doesNotMatch(noCost, /title="预估费用"|平均费用\/次/, '费用组整组不存在');
  assert.doesNotMatch(noCost, /zu-ins-v" title="¥/, '无估价键值残留');
  assert.doesNotMatch(noCost, /zu-c-cost/, '明细表费用列不渲染');
  assert.match(noCost, /缓存读取/, '用量瓦片仍在');
});

test('v533 tools 变体样式串与 v530 基线逐字节相同、不含 statGroupCore 注入物（§1、§7）', { timeout: 20000 }, () => {
  const tip = renderStat(toolsPayload(), 'tools', { show: { tools: true } });
  const style = styleOf(tip);
  assert.equal(createHash('sha256').update(style).digest('hex'), TOOLS_STYLE_SHA256, 'tools 变体样式串被改动');
  assert.doesNotMatch(style, /:is\(/);
  assert.doesNotMatch(style, /zu-stat-tip--turn|zu-stat-tip--session|zu-stat-tip--today|zu-stat-tip--project/, 'tools 样式不得含四卡变体前缀规则');
  assert.doesNotMatch(style, /color-mix/);
  assert.doesNotMatch(style, /data-zu-mode/);
  assert.doesNotMatch(style, /max-width:32%|max-width:35%/);
  /* 四卡样式串则必须带 statGroupCore 注入物（v638 起新结构类；v711 §10.2 四档语义色取代旧 color-mix 派生色） */
  const turn = styleOf(renderStat(turnFixture(), 'turn'));
  assert.match(turn, /zu-ins-core/);
  assert.match(turn, /\.zu-cache-high\{color:var\(--zu-cache-high-d,/);
  assert.doesNotMatch(turn, /color-mix/);
});

test('v533 statResponsiveCore 源切片指纹不变；statCompactStyle 只在挂载点一处引用 statGroupCore（DEC-02）', { timeout: 30000 }, () => {
  const curCore = extractSrc(shardSrc, '    function statResponsiveCore() {', '    function statHead(');
  const digest = createHash('sha256').update(curCore).digest('hex');
  assert.equal(digest, RESPONSIVE_CORE_SHA256, 'statResponsiveCore 源切片被改动（narrow/tiny 级联同构纪律）');
  assert.ok(shardSrc.includes('function statGroupCore(variant)'), '当前分片含 statGroupCore');
  const styleFn = extractSrc(shardSrc, '    function statCompactStyle(variant) {', '    function turnVBkt(');
  const mountRe = /\(variant === "tools" \? "" : statResponsiveCore\(\) \+ statGroupCore\(variant\)\)/g;
  assert.equal((styleFn.match(mountRe) || []).length, 1, 'statCompactStyle 恰有一处挂载点');
  assert.equal((styleFn.match(/statGroupCore/g) || []).length, 1, 'statCompactStyle 只在挂载点引用 statGroupCore（骨架段不写组规则）');
  assert.equal((shardSrc.match(/statGroupCore\(/g) || []).length, 2, '全分片只有定义与挂载两处调用');
});

test('v638 字号阶梯：Inspector 键值/元信息/扩展区/分析壳阶梯齐全，全部 calc(var(--ui-font-size,14px)±N) 形态、颜色只在 Token 回退位（§4）', { timeout: 20000 }, () => {
  /* v638 块内逐类取 font-size 偏差（源码切片断言，与旧 krow 阶梯测试同风格） */
  const fsOf = selRe => {
    const m = V638_BLOCK.match(new RegExp(selRe + '\\{[^{}]*?font-size:(?:calc\\()?var\\(--ui-font-size,14px\\)\\s*(?:([+-])\\s*(\\d+)px)?\\)?'));
    assert.ok(m, 'v638 块缺字号规则: ' + selRe);
    return m[1] === undefined ? 0 : (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10);
  };
  const ladder = [
    ['\\.zu-ins-tval', 9, '总用量主数值'],
    ['\\.zu-ins-v', 2, '核心键值'],
    ['\\.zu-ext-tv', 1, '瓦片数值（+1 档）'],
    ['\\.zu-ins-tlabel', -2, '总用量标签'],
    ['\\.zu-ins-k', -2, '键值标签'],
    ['\\.zu-ext-tl', -2, '瓦片标签'],
    ['\\.zu-ana-tab', -2, '分析分段'],
    ['\\.zu-ana-unavail', -2, '趋势不可用说明（v711 §10.5 取代旧 zu-ana-subtab 子分段）'],
    ['\\.zu-ins-kvsub', -3, '键值副行'],
    ['\\.zu-ins-meta', -4, '元信息行（v736 降档：合计后 8 项单行不换行）'],
  ];
  let prev = Infinity;
  for (const [sel, want, name] of ladder) {
    const got = fsOf(sel);
    assert.equal(got, want, name + ' 阶梯值（' + sel + '）');
    assert.ok(got <= prev, '阶梯单调不升：' + name);
    prev = got;
  }
  /* 「在详情查看」指引瓦片 −2（弱化为次级操作文字，弱于键值、强于元信息） */
  assert.equal(fsOf('\\.zu-ext-see \\.zu-ext-tv'), -2, '指引瓦片 −2');
  /* 关键规则体逐字锚定（Token 包装 / 权重 / 防截断承接） */
  assert.ok(V638_BLOCK.includes('.zu-ext-tv{font-size:calc(var(--ui-font-size,14px) + 1px)!important;font-weight:600!important'), '瓦片数值 +1 档 600 字重');
  assert.ok(V638_BLOCK.includes('.zu-ins-tval{font-size:calc(var(--ui-font-size,14px) + 9px)!important;font-weight:700!important'), '总用量 +9px、700 字重');
  assert.ok(V638_BLOCK.includes('font-variant-numeric:tabular-nums'), '数值等宽承接');
  assert.ok(V638_BLOCK.includes('max-width:220px!important'), '总用量窄卡防溢出帽');
  assert.ok(V638_BLOCK.includes('.zu-ins-v{min-width:0!important;font-size:calc(var(--ui-font-size,14px) + 2px)!important;font-weight:600!important'), '键值 +2px、600 字重');
  assert.ok(V638_BLOCK.includes('.zu-ins-k{flex:none!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important'), '标签 −2px、次级文字 Token 色');
  assert.ok(V638_BLOCK.includes('.zu-ins-kvsub{font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important'), '副行 −3px');
  /* v661.4：「更多统计」按钮样式已随折叠逻辑退役，不再锚定 */
  /* 形态纪律：块内每条 font-size 都是 calc(var(--ui-font-size,14px)±Npx) 或裸 var 基准 */
  const total = (V638_BLOCK.match(/font-size:/g) || []).length;
  const wellFormed = (V638_BLOCK.match(/font-size:(?:calc\()?var\(--ui-font-size,14px\)(?:\s*[+-]\s*\d+px\))?/g) || []).length;
  assert.equal(wellFormed, total, '全部 font-size 走 --ui-font-size 阶梯形态');
  /* 颜色纪律：颜色字面量只在 Token 回退位（块内无裸 # 色） */
  assert.doesNotMatch(V638_BLOCK, /color:#/, '无裸颜色字面量');
  assert.doesNotMatch(V638_BLOCK, /background:#/, '无裸背景字面量');
  /* 仍在生效的页脚/表头阶梯（statGroupCore 前段，渲染串上断言）：页脚 −3、表头 −2 */
  const style = styleOf(renderStat(turnFixture(), 'turn'));
  const rs = rules(style);
  const foot = rs.find(r => r.list.includes('.zu-stat-tip--turn .zu-stat-time b'));
  assert.ok(foot && fsDelta(foot.body) === -3, '页脚 -3 规则');
  const th = rs.find(r => r.list.includes('.zu-stat-tip--turn .zu-stat-table th'));
  assert.ok(th && fsDelta(th.body) === -2, '表头 -2 规则');
});

test('v711 缓存命中率四档语义色：登记常量深/浅双挂载、文本与构成条填充同源、中性 muted（§10.2 取代旧 .zu-ins-hit 单档 color-mix）', { timeout: 20000 }, () => {
  /* 四档色=ZU_TOKENS.cache 登记常量（本切片 vm 无 ZU_TOKENS → 规则走 --zu-cache-*-d/-l 回退位）：
   * high ≥.9 / good ≥.7 / low ≥.4 / vlow <.4；无效/缺失走 .zu-cache-muted 中性，不伪造档位 */
  const BANDS = [
    ['high', '#40d19a', '#166534'],
    ['good', '#d9ce76', '#806000'],
    ['low', '#f1b35c', '#985209'],
    ['vlow', '#ed8b81', '#a62b25'],
  ];
  for (const v of VARIANTS) {
    const style = styleOf(renderStat(fixtureFor(v), v));
    const rs = rules(style);
    for (const [band, dark, light] of BANDS) {
      /* 深色基础：命中率文本色 + 构成条填充同档同源 */
      const deep = rs.find(r => r.list.length === 1 && r.list[0] === '.zu-stat-tip--' + v + ' .zu-cache-' + band);
      assert.ok(deep, v + ' 缺 .zu-cache-' + band + ' 深色规则');
      assert.equal(deep.body, 'color:var(--zu-cache-' + band + '-d,' + dark + ')!important', v + ' 深色 ' + band + ' 文本规则体');
      const fill = rs.find(r => r.list.length === 1 && r.list[0] === '.zu-stat-tip--' + v + ' .zu-comp-fill.zu-cache-' + band);
      assert.ok(fill, v + ' 缺构成条 ' + band + ' 档填充规则');
      assert.equal(fill.body, 'background:var(--zu-cache-' + band + '-d,' + dark + ')!important', v + ' 构成条 ' + band + ' 深色填充体');
      /* 浅色双挂载：两种 :has 形态、-l 登记常量，文本与填充成对 */
      for (const form of ['.zusage-tip-root.zu-light:has(.zu-stat-tip--' + v + ')', '.zusage-tip-root:has(.zu-stat-tip--' + v + '.zu-light)']) {
        const sel = form + ' .zu-stat-tip--' + v + ' .zu-cache-' + band;
        const r = rs.find(x => x.list.includes(sel));
        assert.ok(r, v + ' 缺浅色 ' + band + ' 规则: ' + sel);
        assert.equal(r.body, 'color:var(--zu-cache-' + band + '-l,' + light + ')!important', '浅色须为登记常量（' + band + '）');
        const selFill = form + ' .zu-stat-tip--' + v + ' .zu-comp-fill.zu-cache-' + band;
        const rFill = rs.find(x => x.list.includes(selFill));
        assert.ok(rFill, v + ' 缺浅色构成条 ' + band + ' 规则: ' + selFill);
        assert.equal(rFill.body, 'background:var(--zu-cache-' + band + '-l,' + light + ')!important');
      }
    }
    /* 无效/缺失=中性 muted（Token 回退位，不虚构宿主变量、不显档位色） */
    const muted = rs.find(r => r.list.length === 1 && r.list[0] === '.zu-stat-tip--' + v + ' .zu-cache-muted');
    assert.ok(muted, v + ' 缺 .zu-cache-muted 中性规则');
    assert.equal(muted.body, 'color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important', v + ' muted 中性规则体');
    /* 旧单档 .zu-ins-hit 与 color-mix 派生色不回归 */
    assert.doesNotMatch(style, /zu-ins-hit|color-mix/, v + ' 旧 .zu-ins-hit/color-mix 不回归');
  }
});

test('v638 新块规则作用域纪律：zu-ins-*/zu-ana* 规则逐段锚定卡变体（tools/速度卡零波及）', { timeout: 20000 }, () => {
  for (const v of VARIANTS) {
    const style = styleOf(renderStat(fixtureFor(v), v));
    for (const r of rules(style)) {
      if (!/zu-ins-|zu-ana/.test(r.sel)) continue;
      for (const seg of r.list) {
        assert.ok(seg.includes('.zu-stat-tip--' + v), v + ' 新块规则越域: ' + seg);
      }
    }
  }
  /* tools 卡样式无任何 Inspector/分析壳规则（:has 变体锚 + tools 三元豁免双保险） */
  const toolsStyle = styleOf(renderStat(toolsPayload(), 'tools', { show: { tools: true } }));
  assert.doesNotMatch(toolsStyle, /zu-ins-|zu-ana/);
});

test('v533 明细表规则限定四卡作用域：表头/正文行/悬停/full 首列百分比（§5）', { timeout: 20000 }, () => {
  const turnStyle = styleOf(renderStat(turnFixture(), 'turn'));
  const projStyle = styleOf(renderStat(projectFixture(), 'project'));
  const toolsStyle = styleOf(renderStat(toolsPayload(), 'tools', { show: { tools: true } }));
  /* 本规格新增表规则的判定体（body 全等/前缀），避免误伤窄档既有规则 */
  const markBodies = [
    'font-size:calc(var(--ui-font-size,14px) - 2px)!important',
    'height:auto!important;padding-top:3px!important;padding-bottom:3px!important;border-top:0!important',
    'max-width:32%!important',
    'max-width:35%!important',
  ];
  for (const [name, style, marker] of [['turn', turnStyle, '.zu-stat-tip--turn'], ['project', projStyle, '.zu-stat-tip--project']]) {
    for (const r of rules(style)) {
      if (!/\.zu-stat-table|table\.zu-pj-table/.test(r.sel)) continue;
      const isNew = markBodies.includes(r.body) || r.body.startsWith('background:var(--zu-ui-c-surface-hover');
      if (!isNew) continue;
      assert.ok(r.sel.startsWith(marker), name + ' 表规则越域: ' + r.sel);
    }
  }
  assert.match(turnStyle, /\.zu-stat-tip--turn \.zu-stat-table th,\.zu-stat-tip--turn table\.zu-pj-table th\{font-size:calc\(var\(--ui-font-size,14px\) - 2px\)!important\}/);
  assert.match(turnStyle, /\.zu-stat-tip--turn \.zu-stat-table tbody td,[^}]*\{height:auto!important;padding-top:3px!important;padding-bottom:3px!important;border-top:0!important\}/);
  assert.match(turnStyle, /\.zu-stat-tip--turn \.zu-stat-table tbody tr:hover,[^}]*\{background:var\(--zu-ui-c-surface-hover,var\(--color-hover,rgba\(255,255,255,\.05\)\)\)!important\}/);
  /* v670：模型表 32% 首列帽退役；项目明细表 35% 帽保留 */
  assert.doesNotMatch(turnStyle, /max-width:32%!important/);
  assert.match(projStyle, /\.zu-stat-tip--project\[data-zu-mode="full"\] table\.zu-pj-table th:first-child,[^}]*\{max-width:35%!important\}/);
  /* 首列窄链：narrow 170、tiny 解除（项目表）；模型表变体帽 100 随模型表退役，项目表 150 帽保留 */
  assert.doesNotMatch(turnStyle, /max-width:100px!important/);
  assert.match(projStyle, /max-width:150px!important/);
  assert.match(projStyle, /\[data-zu-mode="narrow"\] \.zu-pj-table td:first-child,[^}]*\{max-width:170px!important\}/);
  assert.match(projStyle, /\[data-zu-mode="tiny"\] table\.zu-pj-table tbody td:first-child\{display:block!important;max-width:none!important\}/);
  assert.doesNotMatch(toolsStyle, /max-width:32%|max-width:35%|height:auto!important;padding-top:3px/);
  /* tools 表自有规则原样 */
  assert.match(toolsStyle, /width:43%!important/);
});

test('v638 今日卡「输入」标签带 .zu-kpi-label 外壳，四卡同型（§3）', { timeout: 20000 }, () => {
  for (const v of VARIANTS) {
    const tip = renderStat(fixtureFor(v), v);
    assert.match(tip, /<span class="zu-kpi-label">输入<\/span>/, v + ' 输入标签外壳');
  }
  /* 今日卡趋势入口强调（02 规格矩阵）：zu-ana--today 修饰类 + trend 着色规则随卡注入 */
  const today = renderStat(turnFixture(), 'today');
  assert.match(today, /zu-ana--today/, '今日卡分析壳带趋势强调修饰类');
  assert.match(styleOf(today), /\.zu-stat-tip--today \.zu-ana--today \.zu-ana-tab\[data-zu-ana-view="trend"\]\{color:var\(--zu-ui-c-accent,var\(--color-brand,#a3cfff\)\)!important/);
});

test('v638 核心摘要与元信息行无底色（沿用次级行去底色链），键值标签行内对齐，浅色两种挂载形态一致', { timeout: 20000 }, () => {
  const line = 'background:none!important;border-top:0!important;padding:2px 10px!important';
  for (const v of VARIANTS) {
    const rs = rules(styleOf(renderStat(fixtureFor(v), v)));
    const V = '.zu-stat-tip--' + v;
    /* 旧次级行/效率行去底色规则仍随组样式分发（骨架级 CSS，元素已退役则空操作） */
    const main = rs.find(r => r.list.length === 3 && r.list.includes(V + ' .zu-turn-kpis.zu-krow-scale') && r.list.includes(V + ' .zu-turn-kpis.zu-krow-timing') && r.list.includes(V + ' .zu-turn-kpis.zu-krow-efficiency'));
    assert.ok(main, v + ' 缺次级行/效率行去底色规则');
    assert.equal(main.body, line, v + ' 次级行规则体');
    const base = rs.find(r => r.list.length === 1 && r.list[0] === V + ' .zu-turn-kpis');
    assert.ok(base && /background:rgba\(255,255,255,\.06\)!important/.test(base.body), v + ' 骨架分组底色规则保留（核心区/效率区靠它）');
    assert.ok(classCount(main.list[0]) > classCount(base.sel), '次级行规则特异性须压过骨架底色');
    const baseLite = rs.find(r => r.list.length === 2 && r.list.includes('.zusage-tip-root.zu-light:has(' + V + ') .zu-turn-kpis') && r.list.includes('.zusage-tip-root:has(' + V + '.zu-light) .zu-turn-kpis'));
    assert.ok(baseLite && /background:rgba\(0,0,0,\.045\)!important/.test(baseLite.body), v + ' 骨架浅色底色规则保留');
    for (const form of ['.zusage-tip-root.zu-light:has(' + V + ')', '.zusage-tip-root:has(' + V + '.zu-light)']) {
      const lite = rs.find(r => r.list.length === 6 && r.list.includes(form + ' ' + V + ' .zu-turn-kpis.zu-krow-scale') && r.list.includes(form + ' ' + V + ' .zu-turn-kpis.zu-krow-timing') && r.list.includes(form + ' ' + V + ' .zu-turn-kpis.zu-krow-efficiency'));
      assert.ok(lite, v + ' 缺浅色次级行规则: ' + form);
      assert.equal(lite.body, 'background:none!important');
      assert.ok(classCount(lite.list[0]) > classCount(baseLite.list[0]), '浅色次级行规则特异性须压过骨架浅色底色');
    }
    /* v638 新段不新增底色：核心摘要/元信息/扩展区规则体不含 background 声明 */
    for (const cls of ['zu-ins-core', 'zu-ins-meta']) {   // v661.3 起无 zu-ins-ext
      const r = rs.find(r => r.list.includes(V + ' .' + cls));
      assert.ok(r, v + ' 缺 .' + cls + ' 规则');
      assert.ok(!/background:/.test(r.body), v + ' .' + cls + ' 无底色声明');
    }
    const style = styleOf(renderStat(fixtureFor(v), v));
    assert.match(style, /\.zu-stat-k \.zu-kpi-ico\{display:none!important\}/, v + ' 只隐藏装饰图标');
    assert.match(style, /\.zu-stat-kpi\{display:flex!important;align-items:baseline!important;flex-wrap:wrap!important/, v + ' 标签和值可换行');
    assert.ok(!rs.some(r => r.list.includes(V + ' .zu-turn-kpis.zu-krow-total') && /background:none/.test(r.body)), v + ' 核心区保留背景');
  }
});

test('v550 范围胶囊里的「详情」图标按文字行盒垂直居中：四卡 .zu-stat-scope 规则带 inline-flex + align-items:center（usage-detail-center §8.3）', { timeout: 30000 }, () => {
  /* 真机截图 + 无头实测：原先行内按钮按文字基线对齐，图标中心比文字高 2.5px；改行内容器后相差 <1px（几何证据见探针，这里锁规则） */
  for (const v of VARIANTS) {
    const rs = rules(styleOf(renderStat(fixtureFor(v), v))).filter((x) => x.sel === '.zu-stat-tip--' + v + ' .zu-stat-scope');
    assert.equal(rs.length, 2, v + '：范围胶囊两条规则（骨架字号 + 四卡居中）');
    const center = rs.find((x) => /align-items:center!important/.test(x.body));
    assert.ok(center, v + '：图标与文字垂直居中');
    assert.equal(center.body, 'display:inline-flex!important;align-items:center!important', v + '：居中规则只写对齐，字号仍在骨架行');
    assert.ok(rs.some((x) => x.body === 'font-size:calc(var(--ui-font-size,14px) - 3px)!important'), v + '：骨架字号行逐字节保留（tools 样式串指纹锁着）');
  }
  /* tools 变体不受影响：由上面的逐字节指纹用例锁定 */
});

test('v676 分析壳去圆角边框：四卡 .zu-ana 仅上分隔线、无左右下边、圆角 0、左右 10px 与扩展区同宽', { timeout: 20000 }, () => {
  /* 12-07 用户规格（参考 Magpie 排行设计「去除模型排行边框」）：模型排行不再套独立圆角卡，
   * 改与扩展区同节奏——上方分隔线 + 左右 10px 内边距。渲染级断言（真跑 statCompactStyle 的 style 串），
   * 变异：改回四边 1px / 圆角 10px / 左右内边距 8px 任一项即红。tools 卡不在分析壳范围（零 .zu-ana 规则）。 */
  for (const v of VARIANTS) {
    const style = styleOf(renderStat(fixtureFor(v), v));
    const sel = '.zu-stat-tip--' + v + ' .zu-ana{';
    const i = style.indexOf(sel);
    assert.ok(i >= 0, v + ' 分析壳规则在场');
    const body = style.slice(i + sel.length, style.indexOf('}', i));
    assert.match(body, /(?:^|;)border:0!important/, v + ' 四边无边框');
    assert.match(body, /border-top:1px solid var\(--zu-ui-c-border,var\(--color-border,rgba\(128,128,128,\.25\)\)\)!important/, v + ' 上分隔线走边框 Token');
    assert.match(body, /border-radius:0!important/, v + ' 无圆角');
    assert.match(body, /padding:6px 10px 4px!important/, v + ' 左右内边距 10px（与 .zu-ins-ext 同宽对齐）');
    assert.doesNotMatch(body, /border-radius:10px|border:1px solid/, v + ' 旧圆角卡形态不回归');
  }
  const ext = styleOf(renderStat(turnFixture(), 'turn'));
  assert.match(ext, /\.zu-stat-tip--turn \.zu-ins-ext\{border-top:1px solid[^}]*padding:7px 10px 3px!important/, '扩展区同节奏（分隔线 + 左右 10px）作为对齐基准');
  const tools = styleOf(renderStat(toolsPayload(), 'tools', { show: { tools: true } }));
  assert.doesNotMatch(tools, /zu-ana\{/, 'tools 卡无分析壳规则');
});

test('v664 表体内滚帽：每个统计卡变体渲染出的 .tbody 规则都带 calc(100vh - 36px) 帽，项目卡不再单列', { timeout: 20000 }, () => {
  /* 12-07 用户规格「不超过窗口高度不出滚动条」：v331 项目卡的视口帽推广到全部统计卡变体，压过 06 基础
   * .tbody 规则的 60vh 帽。渲染级断言（真跑 statCompactStyle 的 style 串），不只锁源码。
   * 覆盖 statCompactStyle 的全部五个调用变体（turn / session / today / project，全部项目模式复用项目卡 / tools）。
   * 帽值 36 = 根帽 100vh-24 扣根纵向可达 chrome（上边框 1 + 上内距 10 + 下边框 1）。 */
  const variants = [
    ['turn', turnFixture(), undefined],
    ['session', turnFixture(), undefined],
    ['today', turnFixture(), undefined],
    ['project', projectFixture(), undefined],
    ['tools', toolsPayload(), { show: { tools: true } }],
  ];
  for (const [variant, data, statePatch] of variants) {
    const style = styleOf(renderStat(data, variant, statePatch));
    const sel = '.zusage-tip-root:has(.zu-stat-tip--' + variant + ') .tbody';
    const hit = rules(style).filter(r => r.list.includes(sel));
    assert.equal(hit.length, 1, variant + ': 共享 .tbody 规则恰一条');
    assert.ok(hit[0].body.includes('max-height:calc(100vh - 36px)!important'), variant + ': .tbody 规则带窗口档内滚帽');
    assert.ok(hit[0].body.includes('overflow-y:auto!important'), variant + ': 超窗仍转表体内滚');
    /* 帽不被同一样式串里的别的规则改写（层叠靠后或特异性更高的 .tbody 规则会悄悄把帽改回 60vh） */
    const capSetters = rules(style).filter(r => r.list.some(s => /\.tbody(?![\w-])/.test(s)) && /max-height:/.test(r.body));
    assert.equal(capSetters.length, 1, variant + '：样式里对 .tbody 设 max-height 的规则只有共享规则这一条');
  }
  const projectStyle = styleOf(renderStat(projectFixture(), 'project'));
  assert.ok(!projectStyle.includes('.zusage-tip-root:has(.zu-stat-tip--project) .tbody{max-height'),
    '项目卡旧字面规则退役（帽由共享规则承载）');
});
