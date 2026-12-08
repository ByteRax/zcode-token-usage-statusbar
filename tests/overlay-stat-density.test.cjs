const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');

/* v711 统计卡密度（specs/stat-inspector-3.md §10，supersede v638 §2 compact 隐藏缓存/构成条/Tab 条款）：
 * 枚举不变 compact|standard|detail，非法/缺键回 standard；密度只改排版间距与默认可见行数
 * （模型排行前 3/6/8、项目明细前 3/5/8），根节点携带 data-zu-density。三档能力一致：
 * 缓存命中率恒为扩展区第 1 瓦片（.zu-ext-hit，statCacheEval 四档语义色）、缓存读取第 2 瓦片、
 * 输入缓存构成条（.zu-comp-bar 连续 raw 宽度）与分析页签（模型排行/趋势分析）三档均可见可用。
 * 元信息行=左侧原子活动摘要 + 右侧完整时间（§10.3）；范围说明迁头部 .zu-scope-btn/.zu-scope-pop（§10.4）。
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

const modelRows = tip => (tip.match(/class="zu-mr-row/g) || []).length;   // v670 排行行

test('v711 compact：密度只改排版与切片——扩展区常驻、构成条/页签在、元信息=活动摘要+右侧完整时间（§10.1–10.5）', () => {
  const ctx = mkCtx('compact');
  const raw = noStyle(tipOf(ctx, baseData(), 'turn'));
  /* 核心摘要 + 元信息行 + 扩展区 + 分析壳四段骨架齐全；密度只体现在根属性 */
  assert.match(raw, /<div class="zu-ins-core">/, '核心摘要保留');
  assert.match(raw, /<div class="zu-ins-meta"><div class="zu-ins-activity">/, '元信息行=左侧活动摘要');
  assert.match(raw, /<div class="zu-ins-ext"><div class="zu-ext-grid"><div class="zu-ext-tile zu-ext-hit"/, '扩展区第 1 瓦片=缓存命中率（三档均显，§10.2）');
  assert.match(raw, /data-zu-density="compact"/, '密度属性在根节点');
  assert.doesNotMatch(raw, /zu-ins-more/, '「更多统计」按钮不回归');
  /* 元信息行：活动摘要（请求/工具）+ 右侧完整时间；旧缓存段/思考段/范围说明段已迁出（§10.2/§10.3/§10.4） */
  assert.match(raw, /<div class="zu-ins-activity">.*次请求/, '活动摘要·请求保留');
  assert.match(raw, /次工具/, '活动摘要·工具保留（tools_source 门控）');
  assert.match(raw, /<time class="zu-ins-range-time"/, '右侧完整时间（§10.3）');
  assert.doesNotMatch(raw, /zu-ins-hit|zu-ins-scope|含思考/, '旧缓存段/范围说明/思考段不再回元信息行');
  /* 构成条三档均可见：连续 raw 宽度 + 同档语义色（cache 900/1000=90% high；think 60/200=30%） */
  assert.match(raw, /<div class="zu-comp-bar zu-comp-cache" aria-hidden="true"><span class="zu-comp-fill zu-cache-high" style="width:90%">/, '缓存构成条在（§10.2）');
  assert.match(raw, /zu-comp-think[\s\S]{0,80}style="width:30%"/, '思考构成条在');
  /* 范围说明迁头部可访问按钮+轻弹层（§10.4），独立于放大镜详情入口 */
  assert.match(raw, /<button type="button" class="zu-scope-btn" data-zu-scope-toggle="turn"[^>]*>最近完成轮次<\/button>/, '范围说明按钮在头部');
  assert.match(raw, /<div class="zu-scope-pop" id="zu-scope-pop-turn" data-zu-scope-pop="turn" role="status" aria-live="polite" hidden>所属会话累计 3 轮</, '范围说明轻弹层（默认收起）');
  assert.match(raw, /zu-detail-btn/, '放大镜详情入口保留（独立于范围按钮）');
  /* 分析区默认本地视图=模型排行（解耦图表能力，零查询）；本夹具无图表能力时趋势以
   * 静态真实原因展示、不放假 Tab（§10.5）；有图表能力的三页签形态由 usage-chart-core 守护 */
  assert.match(raw, /<span class="zu-ana-single-title">模型排行<\/span>/, '缺省视图=模型排行（§10.5）');
  assert.match(raw, /data-zu-trend-unavail="old_bridge" title="趋势暂不可用（主桥未声明图表能力）"/, '趋势不可用=静态真实原因，不假装按钮');
  assert.match(raw, /<div class="zu-ana-detail"><div class="zu-mrank">/, '本地视图渲染排行明细');
  const sess = noStyle(tipOf(ctx, baseData(), 'session'));
  assert.match(sess, /class="zu-scope-btn"[^>]*>当前会话</, '会话卡范围按钮');
  assert.match(sess, /当前会话累计统计/, '会话卡范围弹层文本');
  assert.match(sess, /次请求/, '会话卡活动摘要保留');
});

test('v711 compact：项目卡模型排行前 3（展开按钮=「查看全部 N 个模型」）；非法密度值回 standard', () => {
  const ctx = mkCtx('compact');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  assert.equal(modelRows(tip), 3, '模型排行默认前 3');
  assert.match(tip, /查看全部 12 个模型/, '展开按钮阈值随切片数（v670 排行文案）');
  assert.match(tip, /<div class="zu-ins-ext"><div class="zu-ext-grid"><div class="zu-ext-tile zu-ext-hit"/, '项目卡扩展区第 1 瓦片=缓存命中率');
  /* 非法值（残留 garbage）回 standard：切片 6、根属性=standard；瓦片与页签能力三档一致（§10.1） */
  const bad = mkCtx('garbage');
  const rawBad = noStyle(tipOf(bad, baseData(), 'turn'));
  assert.match(rawBad, /data-zu-density="standard"/, '非法值回 standard：根属性');
  assert.match(rawBad, /zu-ext-hit/, '非法值回 standard：缓存命中率瓦片在');
  assert.match(rawBad, /zu-ana-single-title|data-zu-ana-view="models"/, '非法值回 standard：分析区照常（本夹具=单标题模型排行）');
  const projBad = noStyle(tipOf(bad, projFixture(), 'project'));
  assert.equal(modelRows(projBad), 6, '非法值回 standard：项目模型排行前 6');
  assert.match(projBad, /<div class="zu-ins-ext">/, '非法值回 standard：扩展区常驻');
});

test('v711 standard：命中率/缓存读取/思考=扩展区瓦片、范围说明在头部、项目排行前 6、页签在、零查询', () => {
  const ctx = mkCtx('standard');
  const raw = noStyle(tipOf(ctx, baseData(), 'turn'));
  /* 缓存命中率=扩展区第 1 瓦片（900/1000=90%→high 档），缓存读取紧邻第 2（§10.2） */
  assert.match(raw, /<div class="zu-ext-tile zu-ext-hit" tabindex="0" title="缓存命中率 90%（缓存读取 900 \/ 输入 1000；低于预期不必然表示故障）"/, '第 1 瓦片口径文案（分子分母同集合）');
  assert.match(raw, /<div class="zu-ext-tv zu-cache-high" data-zu-cache-state="valid" data-zu-cache-band="high">90%<\/div>/, '四档语义色与带');
  assert.match(raw, /zu-ext-hit[\s\S]{0,400}?<div class="zu-ext-tl">缓存读取<\/div><div class="zu-ext-tv">900<\/div>/, '第 2 瓦片=缓存读取（独立原始值）');
  assert.match(raw, /<div class="zu-ext-tl">已上报思考<\/div><div class="zu-ext-tv">60<\/div>/, '思考段=扩展区用量瓦片');
  assert.match(raw, /<div class="zu-ins-ext">/, 'standard 档扩展区常驻');
  /* 范围说明在头部弹层，不再回元信息行（§10.4） */
  assert.match(raw, /class="zu-scope-btn" data-zu-scope-toggle="turn"/, '范围说明按钮在');
  assert.doesNotMatch(raw, /zu-ins-scope/, '旧元信息行范围说明次级段不回归');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  assert.equal(modelRows(tip), 6, 'standard 项目模型排行前 6');
  assert.match(tip, /<span class="zu-ana-single-title">模型排行<\/span>/, '缺省视图=模型排行（三档一致，§10.5）');
  assert.match(tip, /data-zu-trend-unavail="old_bridge"/, '趋势不可用=静态真实原因（本夹具无图表能力）');
  assert.doesNotMatch(tip, /zu-chart-section/, 'T22：概览不挂图表壳');
  assert.equal(ctx.window.__zusagePluginRequests.length, 0, '卡内零查询');
});

test('v638 detail：明细前 8 + 扩展区默认展开（缓存写入、「百分位与分布」链接，turn 卡无）+ 卡内零查询', () => {
  const ctx = mkCtx('detail');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  assert.equal(modelRows(tip), 8, 'detail 项目模型表前 8');
  const sess = noStyle(tipOf(ctx, baseData(), 'session'));
  assert.match(sess, /<div class="zu-ins-ext">/, '扩展区常驻（无 hidden）');
  assert.doesNotMatch(sess, /zu-ins-more/, '无「更多统计」按钮');
  assert.match(sess, /缓存写入<\/div><div class="zu-ext-tv">20</, '扩展区·用量瓦片含缓存写入（cache_write>0）');
  assert.match(sess, /data-zu-detailview="percentiles"/, '「百分位与分布」指引瓦片');
  assert.match(sess, /data-zu-detailview="cost"/, '「计价覆盖」指引瓦片');
  const today = noStyle(tipOf(ctx, baseData(), 'today'));
  assert.match(today, /<div class="zu-ins-ext">/, '今日卡扩展区常驻');
  assert.match(today, /缓存写入<\/div><div class="zu-ext-tv">40</, '今日卡缓存写入入用量瓦片');
  assert.match(today, /data-zu-detailview="percentiles"/, '今日卡「百分位与分布」指引瓦片');
  const turn = noStyle(tipOf(ctx, baseData(), 'turn'));
  assert.doesNotMatch(turn, /data-zu-detailview/, 'turn scope 无 percentiles/计价覆盖指引（不支持）');
  assert.match(turn, /平均耗时/, 'turn 性能瓦片照常（>0 门控）');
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

test('v711 三档密度×四卡：命中率恒为扩展区第 1 瓦片、缓存读取第 2（§10.2 取代旧 compact 隐藏/standard-detail 元信息保留锁）', () => {
  /* projFixture 各卡 raw ratio：turn 900/1000=90%→high；session 300/400=75%→good；
   * today 2500/3000≈83%→good；project 200/600≈33%→very-low（<0.4） */
  const BAND = { turn: 'high', session: 'good', today: 'good', project: 'very-low' };
  for (const mode of ['compact', 'standard', 'detail']) {
    const ctx = mkCtx(mode);
    for (const v of ['turn', 'session', 'today', 'project']) {
      const html = tipOf(ctx, projFixture(), v);
      assert.match(html, /<div class="zu-ins-ext"><div class="zu-ext-grid"><div class="zu-ext-tile zu-ext-hit"/, v + ' ' + mode + ' 第 1 瓦片=缓存命中率');
      assert.match(html, new RegExp('data-zu-cache-state="valid" data-zu-cache-band="' + BAND[v] + '"'), v + ' ' + mode + ' 四档语义带=' + BAND[v]);
      assert.match(html, /<div class="zu-ext-tl">缓存读取<\/div><div class="zu-ext-tv">/, v + ' ' + mode + ' 第 2 瓦片=缓存读取');
      assert.doesNotMatch(html, /zu-ins-hit/, v + ' ' + mode + ' 旧元信息缓存段不回归');
    }
    assert.match(tipOf(ctx, projFixture(), 'turn'), /缓存命中率 90%（缓存读取 900 \/ 输入 1000/, mode + ' 命中率口径文案（分子分母同集合）');
  }
});

test('v711 detail 档今日卡 input=0 且 cache_write>0：命中率显不适用（中性无带），缓存写入照常入用量瓦片', () => {
  const ctx = mkCtx('detail');
  const dZeroIn = baseData();
  dZeroIn.today.input = 0;
  dZeroIn.today.cache_read = 0;
  dZeroIn.today.cache_write = 40;
  const zeroHtml = tipOf(ctx, dZeroIn, 'today');
  /* input=0：命中率不适用→中性 —（不伪造 0、不出四档带）；元信息行首=活动摘要，无孤立分隔符 */
  assert.match(zeroHtml, /data-zu-cache-state="not_applicable"[^>]*>—<\/div>/, '命中率不适用显 —');
  assert.doesNotMatch(zeroHtml, /data-zu-cache-band=/, '不适用无四档带（中性色）');
  assert.doesNotMatch(zeroHtml, /<div class="zu-ins-meta"><i class="zu-turn-sep"/, '元信息行首无孤立前置分隔符');
  assert.match(zeroHtml, /<div class="zu-ins-meta"><div class="zu-ins-activity">/, '元信息行首=活动摘要');
  assert.match(zeroHtml, /缓存写入<\/div><div class="zu-ext-tv">40</, '缓存写入照常入用量瓦片（不伪造 0、不丢真实值）');
  assert.doesNotMatch(zeroHtml, /zu-comp-cache/, 'input=0 无缓存构成条（不适用不出轨）');
  const withInHtml = tipOf(ctx, baseData(), 'today');
  /* input>0：2500/3000≈83.33%→good 档；构成条用连续 raw 宽度，不用格式化百分比反推（§10.2） */
  assert.match(withInHtml, /<div class="zu-ext-tv zu-cache-good" data-zu-cache-state="valid" data-zu-cache-band="good">83%<\/div>/, '命中率 83% 四档 good');
  assert.match(withInHtml, /<span class="zu-comp-fill zu-cache-good" style="width:83\.3333%">/, '构成条连续 raw 宽度');
});

test('估价键值与扩展区费用组随 state.cost 门控（费用关同款），与密度无关', () => {
  /* 费用关：核心无估价键值、扩展区费用组整组不存在、明细表无费用列——compact/standard 同款 */
  for (const mode of ['compact', 'standard', 'detail']) {
    const ctx = mkCtx(mode, { state: { cost: 0 } });
    const raw = tipOf(ctx, baseData(), 'turn');
    assert.doesNotMatch(raw, /title="预估费用"/, mode + ' 费用关：核心无估价键值');
    assert.doesNotMatch(raw, /平均费用\/次/, mode + ' 费用关：扩展区费用组整组不存在');
    const proj = tipOf(ctx, projFixture(), 'project');
    assert.doesNotMatch(proj, /zu-c-cost/, mode + ' 费用关：明细表费用列不渲染');
    assert.match(proj, /缓存读取/, mode + ' 费用关：用量瓦片仍在');
  }
  /* 费用开：估价键值在核心键值组（含 compact；§3 核心摘要=输入/输出/均速/估价，关则移除并重排） */
  const compactOn = tipOf(mkCtx('compact'), baseData(), 'turn');
  assert.match(compactOn, /title="预估费用"/, 'compact 费用开：估价键值随 cost 门控照常渲染');
  const standardOn = tipOf(mkCtx('standard'), baseData(), 'turn');
  assert.match(standardOn, /title="预估费用"/, 'standard 费用开：估价键值在');
  assert.match(standardOn, /平均费用\/次/, 'standard 费用开：费用瓦片在');
});
