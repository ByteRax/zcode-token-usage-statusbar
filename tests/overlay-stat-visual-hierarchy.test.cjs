const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

/* 统计卡视觉层级契约（specs/stat-tooltip-visual-hierarchy.md §2–§5）：
 * 语义组类（scale/timing/efficiency，行一 zu-krow-total 既有）、statGroupCore 仅四卡注入
 * （tools 逐字节不变）、statResponsiveCore 源切片指纹不变（不依赖 git 历史：浅克隆与源码包
 * 里取不到基线提交）、字号阶梯
 * 普通 ≥ 长1 ≥ 长2、缓存命中率浅色 color-mix（Token 包装、双挂载形态、两条路径）、
 * 明细表表头/行/悬停/full 首列规则限定四卡作用域、今日卡「输入」标签 .zu-kpi-label 外壳。 */

/* statResponsiveCore 源切片（07 分片 `function statResponsiveCore() {` 到 `function statHead(` 之前）
 * 的 sha256；v533 实测等于基线 7a0c9252 同一切片（6883 字节）。本规格不许动响应式核心：
 * 以后确需改动时同步更新此指纹并在台账写明。 */
const RESPONSIVE_CORE_SHA256 = 'e58a78bea618fbad2d6977cf76156a2e40f466b423ac7869126f3ae3a346bcfc';
/* tools 变体（statCompactStyle("tools")）整段 <style> 的 sha256，v533 实测等于 v530 基线同一夹具的渲染结果
 * （6010 字节）。本规格不许改工具卡：以后确需改 tools 时同步更新此指纹。 */
const TOOLS_STYLE_SHA256 = '1c857bee2abb9294b3970fd2cddb2a31d84b1c925eb61dc3be2c2a93a8e44184';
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

const VARIANTS = ['turn', 'session', 'today', 'project'];
const fixtureFor = v => (v === 'project' ? projectFixture() : turnFixture());

test('v533 四卡行容器带语义组类：scale/timing/efficiency，行一保持 zu-krow-total（§2）', { timeout: 20000 }, () => {
  for (const variant of ['turn', 'session', 'today']) {
    const tip = renderStat(turnFixture(), variant);
    assert.equal((tip.match(/<div class="zu-turn-kpis zu-krow-total">/g) || []).length, 1, variant + ' 行一不动');
    assert.match(tip, /<div class="zu-turn-kpis zu-krow-scale">/);
    assert.match(tip, /<div class="zu-turn-kpis zu-turn-kpis--mid zu-krow-timing">/);
    assert.match(tip, /<div class="zu-turn-kpis zu-turn-kpis--duo zu-krow-efficiency">/);
  }
  const proj = renderStat(projectFixture(), 'project');
  assert.match(proj, /<div class="zu-turn-kpis zu-krow-total">/);
  assert.match(proj, /<div class="zu-turn-kpis zu-krow-scale">/);
  assert.match(proj, /<div class="zu-turn-kpis zu-turn-kpis--mid zu-krow-timing">/);
  assert.match(proj, /<div class="zu-turn-kpis zu-turn-kpis--duo zu-krow-efficiency">/);
  /* tools 卡行容器不打组类（天然隔离） */
  const tools = renderStat(toolsPayload(), 'tools', { show: { tools: true } });
  assert.doesNotMatch(tools, /zu-krow-scale|zu-krow-timing|zu-krow-efficiency/);
});

test('v533 全部项目行四：--trio 与费用关 --duo 都带 efficiency 组类，无空盒空列（§2）', { timeout: 20000 }, () => {
  const allProjects = {
    projects_total: 3, cost_usd: 0.5, avg_tps: 42.5,
    avg_duration_ms: 1000, avg_ttft_ms: 500, duration_ms: 3000,
    projects: [{
      name: 'p1', directory: '/tmp/p1', total: 100, input: 60, output: 40, cache_read: 10,
      requests: 2, turns: 1, sessions: 1, cost_usd: 0.5, avg_tps: 42.5,
      models: [{ model: 'glm-big', requests: 2, total: 100, cost_usd: 0.5, avg_tps: 42.5 }],
    }],
  };
  const allCtx = ctx => {
    ctx.projTipKey = ':1';   /* pj.started=1 → pjKey=":1"；预置避免 html() 归属键重置回 cur */
    ctx.projTipScope = 'all';
    ctx.state.data = { all_projects: allProjects };
  };
  const trio = renderStat(projectFixture(), 'project', {}, allCtx);
  assert.match(trio, /class="zu-turn-kpis zu-turn-kpis--duo zu-krow-efficiency zu-turn-kpis--trio"/);
  assert.match(trio, /项目数量/);
  const trioContent = noStyle(trio);
  assert.match(trioContent, /zu-krow-efficiency zu-turn-kpis--trio[^]*平均输出速度[^]*预估费用[^]*项目数量/, '速度、费用、项目数按列顺序排列');
  /* 费用关：第三格不渲染、退 --duo，效率区组类仍在 */
  const duo = noStyle(renderStat(projectFixture(), 'project', { cost: 0 }, allCtx));
  assert.match(duo, /class="zu-turn-kpis zu-turn-kpis--duo zu-krow-efficiency">/);
  assert.doesNotMatch(duo, /--trio/);
  /* 费用关：费用 KPI 格与项目表费用列整体不渲染，无空列 */
  assert.doesNotMatch(duo, /预估费用/);
  assert.doesNotMatch(duo, /zu-c-cost/);
});

test('v533 耗时缺失整行收起、费用关效率区仍成组：不留空盒（§2）', { timeout: 20000 }, () => {
  const noTiming = noStyle(renderStat(turnFixture({ avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0 }), 'turn'));
  assert.doesNotMatch(noTiming, /zu-krow-timing/, '行三门控收起时不输出组容器');
  const noCost = noStyle(renderStat(turnFixture(), 'turn', { cost: 0 }));
  assert.match(noCost, /class="zu-turn-kpis zu-turn-kpis--duo zu-krow-efficiency">/);
  assert.doesNotMatch(noCost, /预估费用/);
  assert.doesNotMatch(noCost, /zu-c-cost/);
  assert.doesNotMatch(noCost, /class="zu-stat-v"[^>]*>¥/);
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
  /* 四卡样式串则必须带 statGroupCore 注入物 */
  const turn = styleOf(renderStat(turnFixture(), 'turn'));
  assert.match(turn, /zu-krow-scale/);
  assert.match(turn, /color-mix\(in srgb/);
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

test('v533 字号阶梯：每组 普通 ≥ 长1 ≥ 长2 且数值与规格表一致（§3、DEC-03）', { timeout: 20000 }, () => {
  const style = styleOf(renderStat(turnFixture(), 'turn'));
  const rs = rules(style);
  const pick = re => rs.filter(r => re.test(r.sel)).map(r => fsDelta(r.body)).filter(v => v !== null);
  const groups = {
    总量首格: [/^\.zu-stat-tip--turn \.zu-krow-total \.zu-stat-kpi:first-child \.zu-stat-v$/, /^\.zu-stat-tip--turn \.zu-krow-total \.zu-stat-kpi:first-child \.zu-stat-v\.zu-turn-l1$/, /^\.zu-stat-tip--turn \.zu-krow-total \.zu-stat-kpi:first-child \.zu-stat-v\.zu-turn-l2$/],
    核心区其余: [/^\.zu-stat-tip--turn \.zu-krow-total \.zu-stat-kpi:nth-child\(n\+2\) \.zu-stat-v$/, /^\.zu-stat-tip--turn \.zu-krow-total \.zu-stat-kpi:nth-child\(n\+2\) \.zu-stat-v\.zu-turn-l1$/, /^\.zu-stat-tip--turn \.zu-krow-total \.zu-stat-kpi:nth-child\(n\+2\) \.zu-stat-v\.zu-turn-l2$/],
    规模行: [/\.zu-krow-scale \.zu-stat-v$/, /\.zu-krow-scale .*\.zu-stat-v\.zu-turn-l1$/, /\.zu-krow-scale .*\.zu-stat-v\.zu-turn-l2$/],
    耗时行: [/\.zu-krow-timing \.zu-stat-v$/, /\.zu-krow-timing .*\.zu-stat-v\.zu-turn-l1$/, /\.zu-krow-timing .*\.zu-stat-v\.zu-turn-l2$/],
    效率区: [/\.zu-krow-efficiency \.zu-stat-v$/, /\.zu-krow-efficiency .*\.zu-stat-v\.zu-turn-l1$/, /\.zu-krow-efficiency .*\.zu-stat-v\.zu-turn-l2$/],
  };
  const want = { 总量首格: [9, 5, 3], 核心区其余: [3, 2, 1], 规模行: [0, 0, -1], 耗时行: [0, 0, -1], 效率区: [2, 1, 0] };
  for (const g of Object.keys(groups)) {
    const deltas = groups[g].map(re => pick(re));
    assert.equal(deltas.filter(a => a.length !== 1).length, 0, g + ' 每档应恰有一条规则: ' + JSON.stringify(deltas));
    const got = deltas.map(a => a[0]);
    assert.deepEqual(got, want[g], g + ' 阶梯值');
    assert.ok(got[0] >= got[1] && got[1] >= got[2], g + ' 组内单调 普通 ≥ 长1 ≥ 长2');
  }
  /* 标签 -2：组规则特异性必须压过骨架 -3 基准规则 */
  const labelNew = rs.find(r => r.sel === '.zu-stat-tip--turn .zu-turn-kpis .zu-stat-kpi .zu-stat-k');
  const labelBase = rs.find(r => r.sel === '.zu-stat-tip--turn .zu-stat-kpi .zu-stat-k');
  assert.ok(labelNew && fsDelta(labelNew.body) === -2, '标签组规则 -2');
  assert.ok(labelBase && fsDelta(labelBase.body) === -3, '骨架标签基准 -3 保留');
  assert.ok(classCount(labelNew.sel) > classCount(labelBase.sel), '标签组规则特异性更高才可生效');
  /* 副行 -3：组规则特异性压过骨架 -4 基准 */
  const dsubNew = rs.find(r => r.sel === '.zu-stat-tip--turn .zu-stat-kpi .zu-stat-dsub');
  const dsubBase = rs.find(r => r.sel === '.zu-stat-tip--turn .zu-stat-dsub');
  assert.ok(dsubNew && fsDelta(dsubNew.body) === -3, '副行组规则 -3');
  assert.ok(dsubBase && fsDelta(dsubBase.body) === -4, '骨架副行基准 -4 保留');
  assert.ok(classCount(dsubNew.sel) > classCount(dsubBase.sel), '副行组规则特异性更高');
  /* 页脚 -3：直接命中 b/span，压过容器的 -4 继承 */
  const foot = rs.find(r => r.list.includes('.zu-stat-tip--turn .zu-stat-time b'));
  assert.ok(foot && fsDelta(foot.body) === -3, '页脚 -3 规则');
  /* 表头 -2 */
  const th = rs.find(r => r.list.includes('.zu-stat-tip--turn .zu-stat-table th'));
  assert.ok(th && fsDelta(th.body) === -2, '表头 -2 规则');
});

test('v533 缓存命中率浅色规则：Token 包装 color-mix、四卡与 .zu-light 双形态、两条路径（§4、DEC-01）', { timeout: 20000 }, () => {
  const mix = 'color-mix(in srgb, var(--zu-ui-c-success,var(--color-success,#4ade80)) 49%, var(--zu-ui-c-text,var(--color-foreground,#f8f8f8)))';
  for (const v of VARIANTS) {
    const style = styleOf(renderStat(fixtureFor(v), v));
    for (const form of ['.zusage-tip-root.zu-light:has(.zu-stat-tip--' + v + ')', '.zusage-tip-root:has(.zu-stat-tip--' + v + '.zu-light)']) {
      for (const path of [' .zu-stat-k .hit', ' .zu-stat-dsub .hit']) {
        const sel = form + ' .zu-stat-tip--' + v + ' .zu-turn-kpis' + path;
        const r = rules(style).find(r => r.list.includes(sel));
        assert.ok(r, v + ' 缺浅色命中规则: ' + sel);
        assert.ok(r.body.includes('color:' + mix + '!important'), 'color-mix 须为 Token 包装派生色');
        assert.match(r.body, /font-weight:600!important/, '字重保持 600');
      }
    }
    /* 深色基础规则不动 */
    assert.match(style, new RegExp('\\.zu-stat-tip--' + v + ' \\.zu-stat-k \\.hit\\{[^}]*color:#4ade80!important'));
    if (v === 'today') assert.match(style, /\.zu-stat-tip--today \.zu-stat-dsub \.hit\{color:#4ade80/);
  }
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
  assert.match(turnStyle, /\.zu-stat-tip--turn\[data-zu-mode="full"\] \.zu-turn-models \.zu-stat-table th:first-child,[^}]*\{max-width:32%!important\}/);
  assert.match(projStyle, /\.zu-stat-tip--project\[data-zu-mode="full"\] table\.zu-pj-table th:first-child,[^}]*\{max-width:35%!important\}/);
  /* 既有四档首列链不动：变体帽 100/150、narrow 170、tiny 解除 */
  assert.match(turnStyle, /max-width:100px!important/);
  assert.match(projStyle, /max-width:150px!important/);
  assert.match(turnStyle, /\[data-zu-mode="narrow"\] \.zu-turn-models \.zu-stat-table td:first-child,[^}]*\{max-width:170px!important\}/);
  assert.match(turnStyle, /\[data-zu-mode="tiny"\] \.zu-turn-models \.zu-stat-table tbody td:first-child,/);
  assert.doesNotMatch(toolsStyle, /max-width:32%|max-width:35%|height:auto!important;padding-top:3px/);
  /* tools 表自有规则原样 */
  assert.match(toolsStyle, /width:43%!important/);
});

test('v533 今日卡「输入」标签带 .zu-kpi-label 外壳，四卡同型（§3）', { timeout: 20000 }, () => {
  for (const v of VARIANTS) {
    const tip = renderStat(fixtureFor(v), v);
    assert.match(tip, /<span class="zu-kpi-label">输入<\/span>/, v + ' 输入标签外壳');
  }
  /* 今日卡缓存命中率副行仍走 dsub（不带 zu-turn-hit 徽标类） */
  const today = renderStat(turnFixture(), 'today');
  assert.doesNotMatch(today, /<div class="zu-stat-dsub"><span class="hit zu-turn-hit">/);
});

test('四卡次级行和效率行去底色，标签和值可换行，浅色两种挂载形态一致', { timeout: 20000 }, () => {
  const line = 'background:none!important;border-top:0!important;padding:2px 10px!important';
  for (const v of VARIANTS) {
    const rs = rules(styleOf(renderStat(fixtureFor(v), v)));
    const V = '.zu-stat-tip--' + v;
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
    const style = styleOf(renderStat(fixtureFor(v), v));
    assert.match(style, /\.zu-stat-k \.zu-kpi-ico\{display:none!important\}/, v + ' 只隐藏装饰图标');
    assert.match(style, /\.zu-stat-kpi \+ \.zu-stat-kpi\{border-left:0!important;padding-left:0!important\}/, v + ' 去重复竖线');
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
