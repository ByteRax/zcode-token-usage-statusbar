const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice, readOverlaySource } = require('./helpers/overlay-extract.cjs');

/* v638 统计卡密度（specs/stat-inspector-3.md §2/§3，取代 usage-detail-export-density §3 的旧四行 KPI 断言）：
 * 枚举不变 compact|standard|detail，非法/缺键回 standard；切片数 compact 3 / standard 基准（项目模型 6、
 * 项目表 5）/ detail 8。compact=元信息只规模段（无缓存/思考段、无范围说明段）+ 构成条与占比收起 +
 * 扩展区 hidden + 分析区恒明细；standard=元信息全段、扩展区默认收起；detail=扩展区默认展开
 * （statExtIsOpen：detail=true，缓存写入/「百分位与分布」入扩展区，turn 卡无 percentiles 指引）。
 * 估价键值随 state.cost 门控（费用关同款：关则核心键值与扩展区费用组整组消失，与密度无关）。
 * 卡内零查询（T22：任何密度概览都不发 usage-detail-chart；趋势按需挂载在分析壳）。 */

const bandHelpers = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const helpers = readOverlayPart('00-ui-c-formatters.js') + getNamedSlice('barOrderHelpers') +
  sliceOverlay('    function fmtStart(', '    function ioc(') +
  sliceOverlay('    function ttEsc(', '    function stubFor(');

const RENDER_CTX = {
  state: { lang: 'zh', cost: 1, show: { turn: true, win: true, today: true, proj: true }, density: 'standard' },
  L: (zh) => zh, fmt: v => String(v || 0), countFmt: v => String(v || 0),
  sec: v => String(v || 0), secLong: v => String(v || 0), cachePct: () => '',
  shrink: false, liveStatsCur: null, bridge: { handle: null }, subRate: { rate: null, at: 0 },
  zuBarSpeedView: () => null, zuIcoThinking: () => '<svg/>',
  lastView: { last: { tps: 0 } }, speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
  FXQ_ICON: '<svg class="tip-fxq"></svg>', zuIcon: (n, s) => '<svg data-ico="' + n + '"></svg>',
  pickedSid: 's1', REMOTE_IDENTITY_RE: /@ssh:/,
  hideTip: () => { }, api: { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' }) },
};

function modelsN(n) {
  return Array.from({ length: n }, (_, i) => ({ model: 'pm-' + i, requests: 1, total: 1000 - i, cost_usd: 0.1, cache_write: 0 }));
}
function baseData(density, over) {
  const d = {
    session: {
      sid: 's1', turns: 3, total: 500, input: 400, output: 100, cache_read: 300, cache_write: 20, requests: 4,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200, started: 1,
      models: [{ model: 'glm-big', requests: 5, total: 300 }],
    },
    last: { tps: 0 },
    last_turn: {
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900, cache_write: 30, reasoning: 60,
      started: 1, ended: 1690000000000, avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      tools_source: 'turn_usage', tool_calls: 3, retries: 0, tool_errors: 0, cost_usd: 0.25,
      models: [{ model: 'glm-big', requests: 2, total: 1000 }],
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, cache_write: 40, requests: 5,
      turns: 2, sessions: 1, started: 1, last_at: 2, cost_usd: 1.5,
      avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
      models: [{ model: 'glm-big', requests: 5, total: 4000 }],
    },
  };
  if (over && over.session) Object.assign(d.session, over.session);
  if (over && over.project) d.session.project = over.project;
  return d;
}

function mkCtx(density, patch) {
  const seed = Object.assign({}, RENDER_CTX, {
    state: Object.assign({}, RENDER_CTX.state, { density: density || 'standard' }, (patch && patch.state) || {}),
  });
  seed.window = { __zusagePluginRequests: [], __zusageUsageDetail: { opens: [], open() { this.opens.push(arguments); } } };
  if (patch && patch.pre) patch.pre(seed);
  const ctx = vm.createContext(seed);
  vm.runInContext(bandHelpers, ctx);
  vm.runInContext(helpers, ctx);
  if (patch && patch.ctx) patch.ctx(ctx);
  return ctx;
}

const noStyle = s => s.replace(/<style>[\s\S]*?<\/style>/g, '');
function tipOf(ctx, data, variant) {
  const tips = (ctx.html(data).tips || []).filter(Boolean)
    .map(t => (typeof t === 'string' ? t : (t && t.content) || ''));
  const tip = tips.find(t => t.includes('zu-stat-tip--' + variant + '"'));
  assert.ok(tip, variant + ' renders');
  return noStyle(tip);
}
const projFixture = () => baseData('standard', {
  project: {
    started: 1, total: 900, input: 600, output: 300, cache_read: 200, cache_write: 10, cost_usd: 0.8,
    sessions: 2, turns: 3, requests: 8, tool_calls: 1, retries: 0,
    avg_duration_ms: 1200, avg_ttft_ms: 500, duration_ms: 4000,
    models: modelsN(12),
  },
});

const modelRows = tip => (tip.match(/<tr><td class="zu-c-name zu-pj-mname zu-model-fit"/g) || []).length;
const extHiddenOf = kind => new RegExp('<div class="zu-ins-ext" id="zu-ins-ext-' + kind + '" hidden>');

test('v638 compact：元信息只规模段、扩展区 hidden、构成条/占比/范围说明收起；核心与分析区明细保留', () => {
  const ctx = mkCtx('compact');
  const raw = noStyle(tipOf(ctx, baseData(), 'turn'));
  /* 核心摘要 + 元信息行 + 扩展区（hidden）+ 分析壳四段骨架齐全 */
  assert.match(raw, /<div class="zu-ins-core">/, '核心摘要保留');
  assert.match(raw, /<div class="zu-ins-meta">/, '元信息行保留');
  assert.match(raw, extHiddenOf('turn'), '扩展区渲染但 hidden（可经「更多统计」展开）');
  assert.match(raw, /zu-ins-more/, '「更多统计」入口保留');
  /* 元信息只规模段：无缓存/思考段、无范围说明次级段 */
  assert.doesNotMatch(raw, /zu-ins-hit|缓存命中率/, '缓存段收起');
  assert.doesNotMatch(raw, /含思考/, '思考段收起');
  assert.doesNotMatch(raw, /zu-ins-scope|所属会话/, '范围说明次级段收起');
  assert.match(raw, /次请求/, '规模段·请求保留');
  assert.match(raw, /次工具/, '规模段·工具保留（tools_source 门控）');
  /* 构成条与占比收起；占比条 compact 常驻隐藏（statCompBar/statTokCell 密度门控） */
  assert.doesNotMatch(raw, /zu-comp-bar|zu-tok-share|title="占总量/, '构成条与占比文字收起');
  /* 详情入口与分析区明细（compact 恒明细、零图表） */
  assert.match(raw, /zu-detail-btn/, '详情入口保留');
  assert.match(raw, /zu-ana-tab on" data-zu-ana-view="detail"/, '分析区恒明细');
  const sess = noStyle(tipOf(ctx, baseData(), 'session'));
  assert.doesNotMatch(sess, /zu-ins-scope|所属项目/, '会话卡范围说明收起');
  assert.match(sess, /次请求/, '会话卡规模段保留');
});

test('v638 compact：项目卡模型明细前 3（展开按钮=「展开已加载 N 项」）；非法密度值回 standard', () => {
  const ctx = mkCtx('compact');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  assert.equal(modelRows(tip), 3, '模型表默认前 3');
  assert.match(tip, /展开已加载 12 项/, '展开按钮阈值随切片数（D03：不声称已加载总数）');
  assert.match(tip, extHiddenOf('project'), '项目卡扩展区 hidden');
  /* 非法值（残留 garbage）回 standard：切片 6、元信息全段、扩展区默认收起 */
  const bad = mkCtx('garbage');
  const rawBad = noStyle(tipOf(bad, baseData(), 'turn'));
  assert.match(rawBad, /zu-ins-hit/, '非法值回 standard：元信息缓存段在');
  const projBad = noStyle(tipOf(bad, projFixture(), 'project'));
  assert.equal(modelRows(projBad), 6, '非法值回 standard：项目模型表前 6');
  assert.match(projBad, extHiddenOf('project'), '非法值回 standard：扩展区默认收起');
});

test('v638 standard：元信息全段、扩展区默认收起、项目模型表前 6、分析区恒明细零查询', () => {
  const ctx = mkCtx('standard');
  const raw = noStyle(tipOf(ctx, baseData(), 'turn'));
  assert.match(raw, /zu-ins-hit/, '元信息缓存段在');
  assert.match(raw, /含思考/, '元信息思考段在');
  assert.match(raw, /zu-ins-scope|所属会话/, '范围说明次级段在');
  assert.match(raw, extHiddenOf('turn'), '扩展区默认收起（standard 非 detail）');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  assert.equal(modelRows(tip), 6, 'standard 项目模型表前 6');
  assert.match(tip, /zu-ana-tab on" data-zu-ana-view="detail"/, '首次打开恒明细');
  assert.doesNotMatch(tip, /zu-chart-section/, 'T22：概览不挂图表壳');
  assert.equal(ctx.window.__zusagePluginRequests.length, 0, '卡内零查询');
});

test('v638 detail：明细前 8 + 扩展区默认展开（缓存写入、「百分位与分布」链接，turn 卡无）+ 卡内零查询', () => {
  const ctx = mkCtx('detail');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  assert.equal(modelRows(tip), 8, 'detail 项目模型表前 8');
  const sess = noStyle(tipOf(ctx, baseData(), 'session'));
  assert.match(sess, /<div class="zu-ins-ext" id="zu-ins-ext-session">/, '扩展区默认展开（无 hidden）');
  assert.match(sess, /aria-expanded="true"[^>]*>更多统计/, '「更多统计」aria-expanded=true');
  assert.match(sess, /缓存写入<\/span><span class="zu-ins-v" title="20">20</, '扩展区·用量组含缓存写入（cache_write>0）');
  assert.match(sess, /data-zu-detailview="percentiles"/, '扩展区「百分位与分布」链接');
  assert.match(sess, /data-zu-detailview="cost"/, '扩展区「计价覆盖」链接');
  const today = noStyle(tipOf(ctx, baseData(), 'today'));
  assert.match(today, /<div class="zu-ins-ext" id="zu-ins-ext-today">/, '今日卡扩展区默认展开');
  assert.match(today, /缓存写入<\/span><span class="zu-ins-v" title="40">40</, '今日卡缓存写入入扩展区用量组');
  assert.match(today, /data-zu-detailview="percentiles"/, '今日卡「百分位与分布」链接');
  const turn = noStyle(tipOf(ctx, baseData(), 'turn'));
  assert.doesNotMatch(turn, /data-zu-detailview/, 'turn scope 无 percentiles/计价覆盖指引（不支持）');
  assert.match(turn, /平均耗时/, 'turn 扩展区性能组数值行保留（>0 门控）');
  /* 卡内零查询（spec §3.4：重查询字段给「在详情查看」指引；按需查询只在趋势视图挂载后） */
  assert.equal(ctx.window.__zusagePluginRequests.length, 0, '插件请求通道零新增');
  const src07 = readOverlayPart('07-instance-render-and-tips.js');
  assert.ok(src07.indexOf('usage-detail-trend') < 0, '渲染端不发 trend 查询');
});

test('v535 设置页：密度控件注入显示分区（三选一、回填、幂等）与保存链', () => {
  /* 00：归一化 + 定向持久化 */
  const block00 = readOverlayPart('00-boot-state-i18n.js').slice(
    readOverlayPart('00-boot-state-i18n.js').indexOf('function zuDensityNormalize'),
    readOverlayPart('00-boot-state-i18n.js').indexOf('/* ---------- 多实例注册表'));
  const st = { density: 'standard' };
  const writes = [];
  const c00 = vm.createContext({ state: st, LS: { density: 'zusage3.density' }, lsSet: (k, v) => writes.push([k, v]) });
  vm.runInContext(block00, c00);
  assert.equal(c00.zuDensityNormalize('compact'), 'compact');
  assert.equal(c00.zuDensityNormalize('detail'), 'detail');
  assert.equal(c00.zuDensityNormalize('garbage'), 'standard', '非法回 standard');
  assert.equal(c00.zuDensityNormalize(undefined), 'standard', '缺键回 standard');
  assert.equal(c00.setDensity('detail'), 'detail');
  assert.deepEqual(writes, [['zusage3.density', 'detail']], '定向持久化 zusage3.density');
  assert.equal(st.density, 'detail');

  /* 09：控件注入（既有原语、幂等、checked 回填） */
  const src09 = readOverlayPart('09-instance-settings-and-notes.js');
  const block09 = src09.slice(src09.indexOf('function zuDensityEnsure'), src09.indexOf('function syncPanel'));
  const section = {
    _html: [],
    querySelector(sel) {
      if (sel.indexOf('data-sec') >= 0) return this;
      return this._html.join('').indexOf('class="zu-density-choice"') >= 0 ? { found: true } : null;
    },
    insertAdjacentHTML(_pos, html) { this._html.push(html); },
  };
  const panel = { id: 'zu-settings-3', querySelector: sel => section.querySelector(sel) };
  const c09 = vm.createContext({
    state: { density: 'detail' },
    L: (zh) => zh, escAttr: undefined,
  });
  vm.runInContext(block09, c09);
  c09.zuDensityEnsure(panel);
  const html1 = section._html.join('');
  assert.match(html1, /统计卡密度/);
  assert.equal((html1.match(/zu-density-choice/g) || []).length, 3, '三选一');
  assert.match(html1, /value="detail" checked/, '回填当前档');
  assert.match(html1, /name="zu-density-zu-settings-3"/, 'radio 名随 panel.id 隔离');
  c09.zuDensityEnsure(panel);
  assert.equal(section._html.length, 1, '幂等：已注入不重复');
  /* 保存链源锚：change 委托 → setDensity → render 即时生效 */
  assert.match(src09, /zu-density-choice[\s\S]{0,220}setDensity\(t2\.value\); if \(state\.data\) render\(state\.data\)/, 'change 分支=setDensity+render');
});

test('compact 档四卡元信息均无缓存命中段；standard 与 detail 保留（zu-ins-hit）', () => {
  const ctxC = mkCtx('compact');
  for (const v of ['turn', 'session', 'today', 'project']) {
    const html = tipOf(ctxC, projFixture(), v);
    assert.doesNotMatch(html, /zu-ins-hit|缓存命中率/, v + ' compact 档元信息无缓存命中段');
  }
  for (const mode of ['standard', 'detail']) {
    const ctxM = mkCtx(mode);
    for (const v of ['turn', 'session', 'today', 'project']) {
      assert.match(tipOf(ctxM, projFixture(), v), /zu-ins-hit/, v + ' ' + mode + ' 档保留缓存命中段');
    }
    assert.match(tipOf(ctxM, projFixture(), 'today'), /缓存命中率/, 'today ' + mode + ' 档保留命中率文字');
  }
});

test('detail 档今日卡 input=0 且 cache_write>0：元信息无孤立前置分隔符，缓存写入入扩展区用量组', () => {
  const ctx = mkCtx('detail');
  const dZeroIn = baseData();
  dZeroIn.today.input = 0;
  dZeroIn.today.cache_read = 0;
  dZeroIn.today.cache_write = 40;
  const zeroHtml = tipOf(ctx, dZeroIn, 'today');
  assert.doesNotMatch(zeroHtml, /<div class="zu-ins-meta"><i class="zu-turn-sep"/, '元信息行首无孤立分隔符（input=0 缓存段整体省略）');
  assert.match(zeroHtml, /缓存写入<\/span><span class="zu-ins-v" title="40">40</, '缓存写入照常入扩展区用量组（不伪造 0、不丢真实值）');
  const withInHtml = tipOf(ctx, baseData(), 'today');
  assert.match(withInHtml, /缓存命中率 83%<\/span><i class="zu-turn-sep">·<\/i>/, 'input>0 时缓存段照常拼接 · 分隔符');
});

test('估价键值与扩展区费用组随 state.cost 门控（费用关同款），与密度无关', () => {
  /* 费用关：核心无估价键值、扩展区费用组整组不存在、明细表无费用列——compact/standard 同款 */
  for (const mode of ['compact', 'standard', 'detail']) {
    const ctx = mkCtx(mode, { state: { cost: 0 } });
    const raw = tipOf(ctx, baseData(), 'turn');
    assert.doesNotMatch(raw, /title="预估费用"/, mode + ' 费用关：核心无估价键值');
    assert.doesNotMatch(raw, /每请求均价|zu-ins-ghead">费用</, mode + ' 费用关：扩展区费用组整组不存在');
    const proj = tipOf(ctx, projFixture(), 'project');
    assert.doesNotMatch(proj, /zu-c-cost/, mode + ' 费用关：明细表费用列不渲染');
    assert.match(proj, /zu-ins-ghead">用量</, mode + ' 费用关：用量组仍在');
  }
  /* 费用开：估价键值在核心键值组（含 compact；§3 核心摘要=输入/输出/均速/估价，关则移除并重排） */
  const compactOn = tipOf(mkCtx('compact'), baseData(), 'turn');
  assert.match(compactOn, /title="预估费用"/, 'compact 费用开：估价键值随 cost 门控照常渲染');
  const standardOn = tipOf(mkCtx('standard'), baseData(), 'turn');
  assert.match(standardOn, /title="预估费用"/, 'standard 费用开：估价键值在');
  assert.match(standardOn, /zu-ins-ghead">费用</, 'standard 费用开：扩展区费用组在');
});

test('v668 更多统计展开/收起重定位（v331 底边固定模式）：翻 DOM 前采旧底边、翻后向上生长', () => {
  /* 回归锁：此前开关原地翻 ext.hidden 不重算位置，顶边不动、盒形向下生长盖过状态条直至出屏（用户实报）。
   * 锁接线顺序：hasAttribute 分支内先 projTipPrevBottom 采旧底边，翻 hidden 后 projTipPositionGrowUp
   * 重定位（底边固定顶边升降；无基线由其内部 positionTip 的 v214 钳底边兜底）。 */
  const src = readOverlaySource();
  assert.match(src,
    /hasAttribute\("data-zu-ins-more"\)[\s\S]{0,600}projTipPrevBottom\(\)[\s\S]{0,600}ext\.hidden = !open[\s\S]{0,300}projTipPositionGrowUp\(tipFor, prevBottom\)/,
    '「更多统计」开关分支=采旧底边→翻 hidden→projTipPositionGrowUp 重定位');
});
