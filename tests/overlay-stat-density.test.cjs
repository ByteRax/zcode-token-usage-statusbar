const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');

/* v535 统计卡密度（specs/usage-detail-export-density.md §3 + §6）：
 * compact = 隐藏规模行/耗时行/范围说明行/输入输出副行（缓存命中率·含思考·构成条）+ 占比条，
 *           项目卡两表明细默认前 3（有「查看全部」展开链，独立展开仍可看全量；三卡模型表
 *           无展开链、区内滚承载全量，不切片——数据可达性优先）；
 * standard = 现状逐字节不变；detail = standard 全部 + 明细前 8 + 输入副行增显「含缓存写入」
 *           + 规模行下「趋势 · 分布」直跳链接（turn scope 不渲染）。
 * 非法值回 standard；卡内零查询（不发 usage-detail-trend，spec §3.2 ③ 按需查询在弹框侧）。 */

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
      tools_source: 'turn_usage', tool_calls: 3, retries: 0, tool_errors: 0,
      models: [{ model: 'glm-big', requests: 2, total: 1000 }],
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, cache_write: 40, requests: 5,
      turns: 2, sessions: 1, started: 1, last_at: 2,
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
    started: 1, total: 900, input: 600, output: 300, cache_read: 200, cache_write: 10,
    sessions: 2, turns: 3, requests: 8, tool_calls: 1, retries: 0,
    avg_duration_ms: 1200, avg_ttft_ms: 500, duration_ms: 4000,
    models: modelsN(12),
  },
});

test('v535 compact：规模/耗时/范围说明行与输入输出副行、构成条、占比条收起；核心/效率区与入口保留', () => {
  const ctx = mkCtx('compact');
  const raw = noStyle(tipOf(ctx, baseData(), 'turn'));
  assert.doesNotMatch(raw, /zu-krow-scale/, '规模行收起');
  assert.doesNotMatch(raw, /zu-krow-timing/, '耗时行收起');
  assert.doesNotMatch(raw, /zu-scale-note/, '范围说明行收起');
  assert.doesNotMatch(raw, /含思考|zu-comp-bar|zu-stat-dsub|zu-turn-hit/, '输入输出副行、命中率徽标与构成条收起');
  assert.doesNotMatch(raw, /zu-tok-share|title="占总量/, '紧凑档不显示占比文字或提示');
  assert.match(raw, /zu-krow-total/, '核心区保留');
  assert.match(raw, /zu-krow-efficiency/, '效率区保留');
  assert.match(raw, /zu-detail-btn/, '详情入口保留');
  const sess = noStyle(tipOf(ctx, baseData(), 'session').replace(/<style>[\s\S]*?<\/style>/g, ''));
  assert.doesNotMatch(sess, /zu-krow-scale|所属项目/, '会话卡规模行与范围说明收起');
});

test('v535 compact：项目卡两表明细默认前 3（展开仍看全量）；非法密度值回 standard', () => {
  const ctx = mkCtx('compact');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  const rows = (tip.match(/<tr><td class="zu-c-name zu-pj-mname zu-model-fit"/g) || []).length;
  assert.equal(rows, 3, '模型表默认前 3');
  assert.match(tip, /查看全部 12 个模型/, '展开按钮阈值随切片数');
  /* 非法值（残留 garbage）回 standard=现状 */
  const bad = mkCtx('garbage');
  const rawBad = noStyle(tipOf(bad, baseData(), 'turn'));
  assert.match(rawBad, /zu-krow-scale/, '非法值回 standard：规模行在');
  assert.match(rawBad, /本轮模型数/, '非法值回 standard：v534 差异化 KPI 在');
});

test('v535 standard：现状形态不变（规模行在、项目模型表前 6、无趋势链接与缓存写入副行）', () => {
  const ctx = mkCtx('standard');
  const raw = noStyle(tipOf(ctx, baseData(), 'turn'));
  assert.match(raw, /zu-krow-scale/, '规模行在');
  assert.match(raw, /本轮模型数/, '差异化 KPI 在');
  assert.doesNotMatch(raw, /含缓存写入|data-zu-detailview/, 'standard 无 detail 增项');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  const rows = (tip.match(/<tr><td class="zu-c-name zu-pj-mname zu-model-fit"/g) || []).length;
  assert.equal(rows, 6, 'standard 项目模型表前 6（现状）');
  assert.doesNotMatch(tip, /趋势|分布/);
});

test('v535 detail：明细前 8 + 含缓存写入副行 + 趋势·分布链接（turn 不渲染）+ 卡内零查询', () => {
  const ctx = mkCtx('detail');
  const tip = noStyle(tipOf(ctx, projFixture(), 'project'));
  const rows = (tip.match(/<tr><td class="zu-c-name zu-pj-mname zu-model-fit"/g) || []).length;
  assert.equal(rows, 8, 'detail 项目模型表前 8');
  const sess = noStyle(tipOf(ctx, baseData(), 'session'));
  assert.match(sess, /含缓存写入 20/, '输入副行增显缓存写入（cache_write>0）');
  assert.match(sess, /data-zu-detailview="trend"/, '趋势链接');
  assert.match(sess, /data-zu-detailview="percentiles"/, '分布链接');
  const today = noStyle(tipOf(ctx, baseData(), 'today'));
  assert.match(today, /含缓存写入 40/, '今日卡缓存写入并入命中率副行');
  const turn = noStyle(tipOf(ctx, baseData(), 'turn'));
  assert.doesNotMatch(turn, /data-zu-detailview/, 'turn scope 无 trend/percentiles 链接（不支持）');
  /* 卡内零查询（spec §3.2 ③：按需查询在弹框侧；渲染不发任何 usage-detail 查询） */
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

test('compact 档四卡均隐藏缓存命中徽标；standard 与 detail 保留', () => {
  const ctxC = mkCtx('compact');
  for (const v of ['turn', 'session', 'today', 'project']) {
    const html = tipOf(ctxC, projFixture(), v);
    assert.doesNotMatch(html, /zu-turn-hit|缓存命中率|缓存\d+%/, v + ' compact 档隐藏缓存命中徽标');
  }
  for (const mode of ['standard', 'detail']) {
    const ctxM = mkCtx(mode);
    for (const v of ['turn', 'session', 'project']) {
      assert.match(tipOf(ctxM, projFixture(), v), /zu-turn-hit/, v + ' ' + mode + ' 档保留缓存命中徽标');
    }
    assert.match(tipOf(ctxM, projFixture(), 'today'), /缓存命中率/, 'today ' + mode + ' 档保留缓存命中率');
  }
});

test('detail 档今日卡 input=0 且 cache_write>0 时不前置孤立分隔符', () => {
  const ctx = mkCtx('detail');
  const dZeroIn = baseData();
  dZeroIn.today.input = 0;
  dZeroIn.today.cache_read = 0;
  dZeroIn.today.cache_write = 40;
  const zeroHtml = tipOf(ctx, dZeroIn, 'today');
  assert.match(zeroHtml, /<div class="zu-stat-dsub">含缓存写入 40<\/div>/, 'input=0 时直接显示缓存写入，不前置 ·');
  assert.doesNotMatch(zeroHtml, /zu-stat-dsub">\s*·/, '无孤立前置分隔符');
  const withInHtml = tipOf(ctx, baseData(), 'today');
  assert.match(withInHtml, /缓存命中率 83%<\/span> · 含缓存写入 40/, 'input>0 时正常拼接 · 分隔符');
});
