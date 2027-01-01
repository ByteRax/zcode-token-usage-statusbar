'use strict';
/* tests/overlay-usage-inspector-32.test.cjs —— Usage Inspector 3.2 契约测试（Issue #862，v732）。
 * 覆盖矩阵：
 *   G01 范围裁决器：agentUsage 在场→本轮/会话卡消费 combined（标签三态）；缺块→旧主统计；
 *       legacy+sub.total>0→「仅主」不完整标注（不把旧桥当无子）；turn unavailable→主值+仅主。
 *   G02 主子构成区：children>0 才渲染（3px 轨双段+真实百分比+<1% 规则）；无子/不可用零新增高度、
 *       不伪造分区。
 *   G03 拆分弹层：pointerdown→click 一次激活开层、再点收层；Enter/Space 开；Esc 先收子层并归还
 *       焦点（statScopeEsc 泛化机制）；估价行随费用门控；「查看子代理面板」仅会话弹层。
 *   G04 chip 归属徽标已退役（v735 用户令删除 zu-ua-tag）：各态一律无徽标。
 *   G05 部分归属：已确认标签 + unconfirmed 可证明候选量；evidence 原因换文案。
 *   G06 活动摘要：本轮 uaChildren 子代理项；会话运行数（sub.list active 计数）；combined 工具「（仅主）」。
 *   G07 模型排行 combined 归并行（无主/子重复行）。
 *   G08 费用 fail-closed：combined 缺 cost_usd → 估价 KPI/弹层估价行整体缺席（不回落主费用）。
 *   G09 图表「代理归属」：zuChartGroup agentUa 分组（0 主/1 子/2 混/无字段 unknown+noDrill）；
 *       view 层显示名/色类/choices 门控（meta.ua 才可选）；下钻守卫。
 *   G10 子面板 footer 三态 + 「查看会话累计」入口（无任务不给入口）。
 *   G11 源码锁：Token 登记/06 徽标与窄档规则/STAT_ANA_SPLITS/buildRequest ua/下钻守卫。
 * 装配与 tests/overlay-usage-inspector-31.test.cjs 同族：node:test + node:assert/strict + vm +
 * helpers/overlay-extract.cjs 字节锚切片 + helpers/pc4-dom.cjs 极小 DOM 桩；全部用例同步执行，
 * 零固定 sleep，元素存在性一律 assert.ok 先行。 */

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { sliceOverlay, readOverlayPart } = require('./helpers/overlay-extract.cjs');
const { makeDoc, parseHtml } = require('./helpers/pc4-dom.cjs');
const WIRE = sliceOverlay('    tip.addEventListener("pointerdown", statSortActivate);',
  '    tip.addEventListener("focusout", statChartHighlight);', { includeEnd: true });

/* ---------- 源切片 ---------- */
const BAND = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');
const FORMATTERS = readOverlayPart('00-ui-c-formatters.js');
const BARHELP = (() => { const m = require('./helpers/overlay-extract.cjs'); return m.getNamedSlice('barOrderHelpers'); })();
const SMALL = sliceOverlay('    function fmtStart(', '    function ioc(');
const BIG = sliceOverlay('    function ttEsc(', '    function stubFor(');
const SRC07 = readOverlayPart('07-instance-render-and-tips.js');
const SRC06 = readOverlayPart('06-instance-dom-and-styles.js');
const SRC10 = readOverlayPart('10-instance-subpanel-and-composer.js');
const SRC00 = readOverlayPart('00-ui-a-tokens-and-icons.js');
const SRC05CORE = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-usage-chart-core.js'), 'utf8');
const SRC05VIEW = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-usage-chart-view.js'), 'utf8');
const SRC05UDCORE = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-usage-detail-core.js'), 'utf8');
const SRC05UDDIALOG = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-usage-detail-dialog.js'), 'utf8');

/* ---------- 夹具 ---------- */
const T0 = 1690000000000;
const modelsN = (n, extra) => Array.from({ length: n }, (_, i) => Object.assign({
  model: 'pm-' + i, requests: 2, total: 1000 * (n - i), cost_usd: 0.01 * (n - i),
  cache_write: 0, avg_tps: 10 + i,
}, extra || {}));

function uaPart(over) {
  return Object.assign({
    requests: 0, input: 0, output: 0, total: 0, reasoning: 0, cache_read: 0, cache_write: 0,
    turns: 0, avg_tps: 0, avg_duration_ms: 0, avg_ttft_ms: 0, duration_ms: 0,
    started: T0, ended: T0 + 60000,
    _rated_output: 0, _gen_ms: 0, _dur_pos_ms: 0, _dur_n: 0, _ttft_pos_ms: 0, _ttft_n: 0,
  }, over || {});
}

function uaBlock(over) {
  const merged = [
    { model: 'Fix-Main', requests: 10, total: 69900, cost_usd: 0.31848, avg_tps: 120 },
    { model: 'Fix-Sub', requests: 8, total: 54900, cost_usd: 0.1962, avg_tps: 100 },
  ];
  return Object.assign({
    v: 1,
    session: {
      status: 'complete', childrenCount: 3,
      main: uaPart({ requests: 10, input: 63000, output: 6900, total: 69900, reasoning: 2200, cache_read: 61740, turns: 6, avg_tps: 55.5, avg_duration_ms: 3000, avg_ttft_ms: 400, duration_ms: 60000, cost_usd: 0.31848, _rated_output: 3000, _gen_ms: 25000 }),
      children: uaPart({ requests: 8, input: 49000, output: 5900, total: 54900, reasoning: 700, cache_read: 44100, turns: 7, avg_tps: 100, avg_duration_ms: 9000, avg_ttft_ms: 700, duration_ms: 30000, cost_usd: 0.1962, _rated_output: 1500, _gen_ms: 15000 }),
      combined: uaPart({ requests: 18, input: 112000, output: 12800, total: 124800, reasoning: 2900, cache_read: 105840, turns: 6, avg_tps: 120, avg_duration_ms: 5000, avg_ttft_ms: 500, duration_ms: 90000, cost_usd: 0.51468, models: merged, provider_count: 2, started: T0, ended: T0 + 7200000 }),
    },
    turn: {
      status: 'complete', childrenCount: 2,
      anchor: { turnId: 'turn-1', ended: T0 + 60000 },
      main: uaPart({ requests: 4, input: 20000, output: 4000, total: 24000, cache_read: 18000, turns: 1, avg_tps: 60, avg_duration_ms: 3000, avg_ttft_ms: 400, duration_ms: 12000, cost_usd: 0.11, started: T0, ended: T0 + 60000, _rated_output: 900, _gen_ms: 15000 }),
      children: uaPart({ requests: 3, input: 14000, output: 2800, total: 16800, cache_read: 12000, turns: 3, avg_tps: 90, avg_duration_ms: 7000, avg_ttft_ms: 600, duration_ms: 9000, cost_usd: 0.06, _rated_output: 700, _gen_ms: 8000 }),
      combined: uaPart({ requests: 7, input: 34000, output: 6800, total: 40800, cache_read: 30000, turns: 1, avg_tps: 71.4, avg_duration_ms: 5250, avg_ttft_ms: 520, duration_ms: 21000, cost_usd: 0.17, models: merged, started: T0, ended: T0 + 60000 }),
    },
  }, over || {});
}

function baseData(over) {
  const d = {
    session: {
      sid: 's1', turns: 3, requests: 4, total: 5000, input: 4000, output: 1000,
      cache_read: 3000, cache_write: 20, avg_tps: 42.5, cost_usd: 0.8,
      avg_duration_ms: 1100, avg_ttft_ms: 700, duration_ms: 3200,
      started: T0, last_at: T0 + 3600000,
      models: modelsN(6), models_total: 6,
      tools_source: 'aggr', tool_calls: 3, retries: 2, tool_errors: 1,
      tools: { errors: 1 },
    },
    last_turn: {
      requests: 2, total: 1200, input: 1000, output: 200, cache_read: 900, cache_write: 30,
      reasoning: 60, tps: 55.5, cost_usd: 0.25, started: T0, ended: T0 + 60000,
      avg_duration_ms: 1500, avg_ttft_ms: 800, duration_ms: 3000,
      tools_source: 'turn_usage', tool_calls: 3, retries: 2, tool_errors: 1,
      models: modelsN(2), turn_id: 'turn-1',
    },
    today: {
      total: 4000, input: 3000, output: 1000, cache_read: 2500, cache_write: 40, requests: 5,
      turns: 2, sessions: 1, avg_tps: 30, cost_usd: 1.5,
      avg_duration_ms: 900, avg_ttft_ms: 600, duration_ms: 2500,
      started: T0, last_at: T0 + 7200000, models: modelsN(4),
    },
    last: { tps: 0 },
    tools: { total: 5, errors: 1, list: [{ name: 'Bash', count: 3, duration_ms: 1200, errors: 1 }] },
    code: { add: 10, del: 2, files: 3 },
  };
  return Object.assign(d, over || {});
}

/* ---------- 沙箱装配（与 31 同族） ---------- */
const noStyle = s => String(s).replace(/<style>[\s\S]*?<\/style>/g, '');
function mkSandbox(opts) {
  opts = opts || {};
  const calls = { hideTip: 0, drawTip: 0 };
  const doc = makeDoc().doc;
  const seed = {
    state: Object.assign({
      lang: 'zh', cost: opts.cost === false ? 0 : 1, theme: 'dark', density: 'standard',
      show: { turn: true, win: true, today: true, proj: true, tools: true }, data: opts.stateData || {},
    }, opts.state || {}),
    L: (zh) => zh,
    fmt: v => String(v || 0), countFmt: v => String(v || 0),
    sec: v => String(v || 0), secLong: v => String(v || 0), cachePct: () => '',
    shrink: false, liveStatsCur: null, bridge: { handle: null }, subRate: { rate: null, at: 0 },
    zuBarSpeedView: () => null, zuIcoThinking: () => '<svg/>',
    lastView: { last: { tps: 0 } }, speedChartHover: -1, speedTipSess: '', speedTipRebuild: null,
    FXQ_ICON: '<svg class="tip-fxq"></svg>', zuIcon: n => '<svg data-ico="' + n + '"></svg>',
    zuChartLoadingMarkup: (tr, ranks) => 'skeleton:ranks' + ranks,
    pickedSid: 's1', REMOTE_IDENTITY_RE: /@ssh:/,
    api: { getScope: () => ({ sid: 's1', identity: '', workspacePath: '/w', remoteSessionId: '' }) },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: doc,
    window: {
      __zusagePluginRequests: [],
      __zusagePluginState: { usageChart: true },
      __zusageUsageDetail: { opens: [], open() { this.opens.push(arguments); } },
    },
    main: { querySelectorAll: () => [] }, tipFor: null,
    listenGlobal: (t, ty, f) => { t.addEventListener(ty, f); return () => {}; },
    FATAL: {}, mobileMode: false,
    positionTip: () => {}, fitModelNames: () => {},
    hideTip: () => { calls.hideTip++; },
    drawTip: () => { calls.drawTip++; },
    render: () => {},
    projTipRebuildNow: () => {},
  };
  const ctx = vm.createContext(seed);
  vm.runInContext(BAND, ctx, { filename: '32-band.js' });
  vm.runInContext(BARHELP, ctx, { filename: '32-barhelp.js' });
  vm.runInContext(FORMATTERS, ctx, { filename: '32-formatters.js' });
  vm.runInContext(SMALL, ctx, { filename: '32-small.js' });
  vm.runInContext(BIG, ctx, { filename: '32-big.js' });
  ctx.pickedSid = 's1';
  return { ctx, calls, doc, seed, FATAL: seed.FATAL };
}

function tipOf(sbx, data, variant) {
  const tips = sbx.ctx.html(data).tips.filter(Boolean)
    .map(t => (typeof t === 'string' ? t : (t && t.content) || ''));
  const tip = tips.find(t => t.indexOf('zu-stat-tip--' + variant + '"') >= 0);
  assert.ok(tip, variant + ' 卡渲染存在（防差分炸弹）');
  return noStyle(tip).replace(/^\x01/, '');
}
function barOf(sbx, data) {
  return sbx.ctx.html(data).s;
}

function mount(sbx, tipHtml) {
  const root = parseHtml(sbx.doc, noStyle(tipHtml).replace(/^\x01/, ''))[0];
  assert.ok(root, '卡根解析成功');
  sbx.doc.body.appendChild(root);
  root.style.display = 'block';
  sbx.ctx.tip = root;
  vm.runInContext(WIRE, sbx.ctx, { filename: '32-wire.js' });
  return root;
}
function press(sbx, el) {   // 真实浏览器一次点击的完整指针序列
  el.fire('pointerdown', { button: 0, pointerId: 1, isPrimary: true });
  el.fire('pointerup', { button: 0, pointerId: 1, isPrimary: true });
  el.fire('click', { button: 0, detail: 1 });
}

/* ---------- G01 范围裁决器 ---------- */
test('G01 combined：会话/本轮卡消费 agentUsage.combined（v737 起标签不再带主+子后缀）', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  const sess = tipOf(sbx, d, 'session');
  assert.ok(sess.includes('>124800<'), '会话卡总用量=combined 124800');
  // v922 方案 B：split 态三列摘要替换旧紧凑头部，总标签由 labels.total 承载（合法契约变更）
  assert.ok(sess.includes('合计消耗'), 'split 三列合计列标签');
  assert.ok(!sess.includes('（主 + 子）'), '会话卡不得恢复（主 + 子）后缀');
  assert.ok(sess.includes('>112000<'), 'combined input');
  assert.ok(sess.includes('zu-ua-split'), '构成区渲染');
  const turn = tipOf(sbx, d, 'turn');
  assert.ok(turn.includes('>40800<'), '本轮卡总用量=turn combined 40800');
  assert.ok(turn.includes('本轮合计'), '本轮三列合计列标签（v922 labels.total）');
  assert.ok(!turn.includes('（主 + 子）'), '本轮卡不得恢复（主 + 子）后缀');
  assert.ok(turn.includes('data-zu-ua-toggle="ua:turn"'), '本轮拆分按钮');
});

test('G01 legacy：缺 agentUsage 回退旧主统计，无构成区无徽标', () => {
  const sbx = mkSandbox({});
  const d = baseData();
  const sess = tipOf(sbx, d, 'session');
  assert.ok(sess.includes('>5000<'), '旧主数值 5000');
  assert.ok(sess.includes('>Token 总用量<'), '原标签');
  assert.ok(!sess.includes('zu-ua-split'), '无构成区');
  assert.ok(!sess.includes('zu-ua-tag'), '无徽标');
  const bar = barOf(sbx, d);
  assert.ok(!bar.includes('zu-ua-tag'), 'chip 无徽标');
});

test('G01 legacy+sub.total>0：「仅主」徽标与旧版注记，不把旧桥当无子', () => {
  const sbx = mkSandbox({});
  const d = baseData({ sub: { total: 3000, list: [{ sid: 'a' }] } });
  const sess = tipOf(sbx, d, 'session');
  assert.ok(sess.includes('>5000<'), '仍显旧主数值');
  assert.ok(sess.includes('Token 用量（仅主，未完整统计）'), '仅主标签');
  assert.ok(sess.includes('当前仅主代理口径，子代理用量未计入（旧版数据）'), 'legacy 注记');
  const bar = barOf(sbx, d);
  assert.ok(!bar.includes('zu-ua-tag'), 'v735 起 chip 不再渲染归属徽标（卡内仅主注记保留）');
});

test('G01 turn unavailable（schema）：主值照常、仅主标注、不伪造分区', () => {
  const sbx = mkSandbox({});
  const blk = uaBlock();
  blk.turn = { status: 'unavailable', reason: 'schema', anchor: { turnId: 'turn-1', ended: T0 + 60000 }, main: blk.turn.main };
  const d = baseData({ agentUsage: blk });
  const turn = tipOf(sbx, d, 'turn');
  assert.ok(turn.includes('>24000<'), 'turn 主值 24000');
  assert.ok(turn.includes('Token 用量（仅主，未完整统计）'), '仅主标签');
  assert.ok(turn.includes('子代理归属数据不可用 · 当前数值仅含主代理，不能视为完整合计'), 'unavailable 注记');
  assert.ok(!turn.includes('zu-ua-split'), '不伪造主子分区');
});

/* ---------- G02 构成区 ---------- */
test('G02 构成区：双段宽度来自真实比例；<1% 规则；无子零新增', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  const sess = tipOf(sbx, d, 'session');
  const m = sess.match(/zu-ua-seg-main" style="width:([0-9.]+)%/);
  const c = sess.match(/zu-ua-seg-child" style="width:([0-9.]+)%/);
  assert.ok(m && c, '双段都在');
  const mp = parseFloat(m[1]), cp = parseFloat(c[1]);
  assert.ok(Math.abs(mp + cp - 100) < 0.01, '段宽合计 100%');
  assert.ok(sess.includes('56.0%') && sess.includes('44.0%'), '真实百分比 56.0/44.0');
  // v922 方案 B：图例退役，主/子标签迁入三列列头（合法契约变更）
  assert.ok(sess.includes('主会话') && sess.includes('子会话'), '三列双侧标签');
  // 无子：combined==main，不渲染构成区（零新增高度）
  const blk2 = uaBlock();
  blk2.session.childrenCount = 0;
  blk2.session.children = uaPart();
  blk2.session.combined = uaPart(Object.assign({}, blk2.session.main, { models: modelsN(6), provider_count: 1 }));
  const d2 = baseData({ agentUsage: blk2 });
  const sess2 = tipOf(sbx, d2, 'session');
  assert.ok(!sess2.includes('zu-ua-split'), '无子不渲染构成区');
  assert.ok(!sess2.includes('（主 + 子）'), '任何状态都无（主 + 子）后缀');
});

/* ---------- G03 拆分弹层 ---------- */
test('G03 拆分弹层：pointerdown→click 开层一次；再点收层；Esc 先收子层；Enter 开层', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData({ agentUsage: uaBlock() }), 'session'));
  const btn = root.querySelector('[data-zu-ua-toggle="ua:session"]');
  const pop = root.querySelector('[data-zu-ua-pop="ua:session"]');
  assert.ok(btn && pop, '拆分按钮与弹层都在卡内');
  assert.equal(pop.hidden, true, '默认收起');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  press(sbx, btn);
  assert.equal(pop.hidden, false, 'pointerdown→click 开弹层');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  press(sbx, btn);
  assert.equal(pop.hidden, true, '再点收层');
  press(sbx, btn);
  assert.equal(sbx.ctx.statScopeEsc(), true, 'statScopeEsc 消费弹层');
  assert.equal(pop.hidden, true, 'Esc 先收子层');
  assert.ok(sbx.doc.activeElement === btn, '焦点归还触发点');
  btn.fire('keydown', { key: 'Enter' });
  assert.equal(pop.hidden, false, 'Enter 开层');
  btn.fire('keydown', { key: ' ' });
  assert.equal(pop.hidden, true, 'Space 收层');
});

test('G03b 拆分弹层「查看子代理面板」：真实 pointerdown→click 恰执行一次（v659 模板）', () => {
  const sbx = mkSandbox({});
  mount(sbx, tipOf(sbx, baseData({ agentUsage: uaBlock() }), 'session'));
  const btn = sbx.doc.querySelector('[data-zu-ua-subopen]');
  assert.ok(btn, '弹层内子面板入口存在');
  const clicks = [];
  sbx.ctx.main = {
    querySelectorAll: () => [],
    querySelector: () => ({ click() { clicks.push(1); } }),
  };
  btn.fire('pointerdown', { button: 0, pointerId: 1, isPrimary: true });
  btn.fire('pointerup', { button: 0, pointerId: 1, isPrimary: true });
  btn.fire('click', { button: 0 });
  assert.equal(clicks.length, 1, '真实序列（含 pointerdown）恰执行一次');
  btn.fire('pointerdown', { button: 0, pointerId: 1, isPrimary: true });
  btn.fire('pointerup', { button: 0, pointerId: 1, isPrimary: true });
  btn.fire('click', { button: 0 });
  assert.equal(clicks.length, 2, '再次按压再次执行（重放被吞，动作不丢）');
});

/* ---------- G04 chip 徽标 ---------- */
test('G04 chip 徽标已退役：含子/已计入/部分/仅主各态一律不渲染 zu-ua-tag（用户令）', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  const bar = barOf(sbx, d);
  assert.ok(bar.includes('data-zu-key="turn"'), 'turn chip');
  assert.ok(!bar.includes('zu-ua-tag'), '完整态无徽标');
  // partial
  const blk = uaBlock();
  blk.turn.status = 'partial';
  blk.turn.unconfirmed = { requests: 2, total: 5400 };
  const bar2 = barOf(sbx, baseData({ agentUsage: blk }));
  assert.ok(!bar2.includes('zu-ua-tag'), 'partial 态同样无徽标');
  const bar3 = barOf(sbx, baseData());
  assert.ok(!bar3.includes('zu-ua-tag'), '无子/缺块态无徽标');
});

/* ---------- G05 部分归属 ---------- */
test('G05 部分归属：已确认标签 + unconfirmed 候选量；evidence 换文案', () => {
  const sbx = mkSandbox({});
  const blk = uaBlock();
  blk.turn.status = 'partial';
  blk.turn.unconfirmed = { requests: 2, total: 5400 };
  // v922 契约：partial 三分区齐须守恒才出 confirmed（原夹具 combined=35400 与 m+c=40800
  // 不符，属防御性注入；按冻结 §1.1.3 不可核对→fallback，故改守恒夹具锁 confirmed 路径）
  const d = baseData({ agentUsage: blk });
  const turn = tipOf(sbx, d, 'turn');
  assert.ok(turn.includes('>40800<'), '已确认合计 40800（m+c 守恒）');
  // v922 契约：confirmed 三列摘要替换旧头部，已确认语义由 labels.total「已确认合计」承载
  assert.ok(turn.includes('已确认合计'), '三列合计列「已确认合计」标签');
  assert.ok(turn.includes('部分归属 · 仅计入已确认子代理用量'), 'partial 注记');
  assert.ok(turn.includes('5400'), '可证明候选量展示');
  // evidence 原因：无 part 证据 → 不臆测候选量
  const blk2 = uaBlock();
  blk2.turn.status = 'partial';
  blk2.turn.reason = 'evidence';
  blk2.turn.coverage = 0;
  const turn2 = tipOf(sbx, baseData({ agentUsage: blk2 }), 'turn');
  assert.ok(turn2.includes('部分子代理请求归属未确认 · 已确认部分已计入'), 'evidence 注记');
  assert.ok(!turn2.includes('另有'), '无证据不显候选量');
});

/* ---------- G06 活动摘要 ---------- */
test('G06 活动摘要：本轮子代理项；会话运行数；combined 工具（仅主）', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  d.session.sub = { total: 54900, list: [{ sid: 'a', active: true }, { sid: 'b', active: true }, { sid: 'c', active: false }] };
  const turn = tipOf(sbx, d, 'turn');
  assert.ok(turn.includes('2 个子代理'), '本轮已确认子代理数');
  assert.ok(turn.includes('次工具（仅主）'), 'combined 工具仅主标注');
  const sess = tipOf(sbx, d, 'session');
  assert.ok(sess.includes('3 个子代理'), '会话子代理项');
  assert.ok(sess.includes('当前 2 个运行中'), '运行数=active 计数');
});

/* ---------- G07 模型排行 combined ---------- */
test('G07 模型排行：消费 combined.models 归并行（无主/子重复）', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  const sess = tipOf(sbx, d, 'session');
  assert.ok(sess.includes('Fix-Main'), '合并行 Fix-Main');
  assert.ok(sess.includes('Fix-Sub'), '合并行 Fix-Sub');
  assert.ok(!sess.includes('pm-0'), 'legacy 模型行不再出现');
});

/* ---------- G08 费用 fail-closed ---------- */
test('G08 combined 缺价：估价 KPI 缺席且不回落主费用', () => {
  const sbx = mkSandbox({});
  const blk = uaBlock();
  delete blk.session.combined.cost_usd;   // 任一侧未定价 → combined 无费用键
  const d = baseData({ agentUsage: blk });
  const sess = tipOf(sbx, d, 'session');
  // v922 方案 B：split 态三列摘要替换旧紧凑头部（无 zu-ins-core 路径）；估价迁入
  // 三列 .zu-ua-fee（合计缺价=「—」，不回落主费用；两侧各自有价照显）——合法契约变更
  assert.ok(!sess.includes('zu-ins-core'), 'split 态替换旧紧凑头部');
  assert.ok(!sess.includes('>0.8<'), '不回落主费用 0.8');
  const sumPart = sess.slice(sess.indexOf('data-zu-ua-state'));
  assert.ok(sumPart.includes('估价'), '三列费用行在场');
  const popPart = sess.slice(sess.indexOf('data-zu-ua-pop'));
  assert.ok(popPart.includes('预估费用'), '浮层费用行在场（主/子各自有价照显）');
});

/* ---------- G09 图表「代理归属」拆分 ---------- */
test('G09 zuChartGroup agentUa：主/子/unknown 分组 + noDrill；无 ua 字段不冒充', () => {
  const ctx = vm.createContext({ JSON: JSON, Math: Math, isFinite: isFinite });
  vm.runInContext(SRC05CORE, ctx, { filename: '32-chart-core.js' });
  const items = [
    { bucketStartMs: T0, bucketEndMs: T0 + 3600000, modelId: 'A', modelKey: 'a', providerId: 'p', agent: 'ag', sourceKey: 'main_turn', ua: 0, total: 100, requests: 1, input: 80, cacheRead: 60, ratedOutput: 10, ratedGenMs: 1000, ttftSumMs: 100, ttftSamples: 1 },
    { bucketStartMs: T0, bucketEndMs: T0 + 3600000, modelId: 'B', modelKey: 'b', providerId: 'p', agent: 'ag', sourceKey: 'subagent', ua: 1, total: 200, requests: 2, input: 160, cacheRead: 100, ratedOutput: 20, ratedGenMs: 2000, ttftSumMs: 200, ttftSamples: 1 },
    { bucketStartMs: T0 + 3600000, bucketEndMs: T0 + 7200000, modelId: 'A', modelKey: 'a', providerId: 'p', agent: 'ag', sourceKey: 'subagent', ua: 2, total: 50, requests: 1, input: 40, cacheRead: 10, ratedOutput: 5, ratedGenMs: 500, ttftSumMs: 50, ttftSamples: 1 },
    { bucketStartMs: T0 + 3600000, bucketEndMs: T0 + 7200000, modelId: 'C', modelKey: 'c', providerId: 'p', agent: 'ag', sourceKey: 'main_turn', total: 30, requests: 1, input: 20, cacheRead: 5, ratedOutput: 3, ratedGenMs: 300, ttftSumMs: 30, ttftSamples: 1 },
  ];
  const g = ctx.zuChartGroup(items, 'agentUa', 'tokens');
  assert.ok(g, 'agentUa 合法拆分');
  const keys = g.groups.map(x => x.parts[0]).sort();
  assert.equal(keys.join(','), 'main,mixed,sub,unknown', '四桶：主/混/子/未知');   // 跨 realm 数组用 join 比较
  assert.ok(g.groups.every(x => x.noDrill === true), '归属组全部 noDrill');
  const mains = g.groups.filter(x => x.parts[0] === 'main')[0];
  assert.equal(mains.total, 100, '主桶只含 ua=0 行');
  const subs = g.groups.filter(x => x.parts[0] === 'sub')[0];
  assert.equal(subs.total, 200, '子桶只含 ua=1 行');
  const unk = g.groups.filter(x => x.parts[0] === 'unknown')[0];
  assert.equal(unk.total, 30, '无 ua 字段→unknown，不冒充主');
  assert.equal(ctx.zuChartGroup(items, 'bogus', 'tokens'), null, '非法拆分仍拒绝');
});

test('G09 view 层：显示名/色类映射 + choices 门控 + 下钻守卫源码锁', () => {
  const ctx = vm.createContext({ JSON: JSON, Math: Math });
  vm.runInContext(SRC05VIEW, ctx, { filename: '32-chart-view.js' });
  const label = (zh) => zh;
  assert.equal(ctx.zuChartUaGroupName('agentUa', { parts: ['main'] }, label), '主代理');
  assert.equal(ctx.zuChartUaGroupName('agentUa', { parts: ['sub'] }, label), '子代理');
  assert.equal(ctx.zuChartUaGroupName('agentUa', { parts: ['mixed'] }, label), '主 + 子混合');
  assert.equal(ctx.zuChartUaGroupName('agentUa', { parts: ['unknown'] }, label), '未知归属');
  assert.equal(ctx.zuChartUaGroupName('model', { parts: ['x'] }, label), null, '非 agentUa 走原路径');
  assert.equal(ctx.zuChartUaColorCls('agentUa', { parts: ['main'] }), 'zu-ua-color-main');
  assert.equal(ctx.zuChartUaColorCls('agentUa', { parts: ['sub'] }), 'zu-ua-color-child');
  assert.equal(ctx.zuChartUaColorCls('agentUa', { parts: ['mixed'] }), 'zu-ua-mixed');
  assert.equal(ctx.zuChartUaColorCls('model', { parts: ['x'] }), null);
  // 拆分按钮与门控（meta.ua 才可选）
  assert.ok(SRC05VIEW.includes('["agentUa", "代理归属", "Agent attribution", !options.agentUaAvailable]'), 'choices 含代理归属且按 agentUaAvailable 禁用');
  assert.ok(SRC07.includes('opts.agentUaAvailable = !!(frame.meta && frame.meta.ua === true)'), '可用性=meta.ua===true');
  assert.ok(SRC07.includes('if (!opts.agentUaAvailable && opts.split === "agentUa") opts.split = "model";'), 'legacy 回包诚实回退');
  assert.ok(SRC07.includes('if (opts.split === "agentUa") return;'), '归属不下钻守卫');
});

/* ---------- G10 子面板 footer ---------- */
test('G10 子面板 footer：三态文案 + 查看会话累计入口（无任务不给入口）', () => {
  const slice = sliceOverlay('    function subPopFooterHtml(', '    function positionSubPop(');
  const mk = (auSession) => {
    // footer 读渲染视图 lastView.agentUsage（08 透传 p.agentUsage），不是顶层 state.data
    const seed = {
      lastView: auSession === undefined ? undefined : { agentUsage: { session: auSession } },
      L: (zh) => zh,
      subPopIco: () => '<svg/>',
      ttEsc: (v) => String(v == null ? '' : v),
    };
    const doc = makeDoc().doc;
    seed.document = doc;
    const ctx = vm.createContext(seed);
    vm.runInContext(slice, ctx, { filename: '32-subfooter.js' });
    return ctx;
  };
  const au = (status, childrenCount) => ({ status, childrenCount });
  const c1 = mk(au('complete', 3));
  const h1 = c1.subPopFooterHtml({ list: [{ sid: 'a' }] }, 1);
  assert.ok(h1.includes('子代理用量已计入会话累计；此处为拆分明细，不重复相加。'), 'complete 文案');
  assert.ok(h1.includes('data-zu-ua-sessopen="1"'), '查看会话累计入口');
  const c2 = mk(au('partial', 2));
  assert.ok(c2.subPopFooterHtml({ list: [{ sid: 'a' }] }, 1).includes('已确认的子代理用量已计入会话累计，部分归属待确认。'), 'partial 文案');
  const c3 = mk(au('unavailable', 0));
  assert.ok(c3.subPopFooterHtml({ list: [{ sid: 'a' }] }, 1).includes('统一统计暂不可用，当前会话累计未完整计入子代理。'), 'unavailable 文案');
  const c4 = mk(undefined);   // 缺 lastView（旧端/沙箱守卫）→ 按不可用口径
  assert.ok(c4.subPopFooterHtml({ list: [{ sid: 'a' }] }, 1).includes('统一统计暂不可用'), '缺块（旧宿主）按不可用口径');
  const c5 = mk(au('complete', 0));
  const h5 = c5.subPopFooterHtml({ list: [] }, 0);
  assert.ok(h5.includes('暂无子代理用量。'), '空态文案');
  assert.ok(!h5.includes('data-zu-ua-sessopen'), '空态无入口');
});

/* ---------- G13 scope 扩展（今日/项目/全部项目）---------- */
test('G13 今日卡 scope：combined 守恒标注 + 构成区 + chip 含子；缺块回退旧口径', () => {
  const sbx = mkSandbox({});
  const blk = uaBlock();
  const d = baseData({
    today: { total: 124800, input: 112000, output: 12800, cache_read: 105840, requests: 18,
      turns: 9, sessions: 3, avg_tps: 120, cost_usd: 0.51, avg_duration_ms: 5000,
      avg_ttft_ms: 500, duration_ms: 90000, started: T0, last_at: T0 + 7200000,
      models: [{ model: 'Fix-Main', requests: 10, total: 69900, cost_usd: 0.31, avg_tps: 120 }],
      models_total: 1,
      agentUsage: { v: 1, scope: { status: 'complete', childrenSessions: 3,
        main: uaPart({ requests: 10, input: 63000, output: 6900, total: 69900, cache_read: 61740, turns: 6 }),
        children: uaPart({ requests: 8, input: 49000, output: 5900, total: 54900, cache_read: 44100, turns: 7 }),
        combined: uaPart({ requests: 18, input: 112000, output: 12800, total: 124800, cache_read: 105840, turns: 9,
          models: [{ model: 'Fix-Main', requests: 18, total: 124800, avg_tps: 120 }], started: T0, ended: T0 + 7200000 }) } } },
  });
  const sess = tipOf(sbx, d, 'today');
  assert.ok(sess.includes('>124800<'), '今日 combined 124800（守恒）');
  // v922 方案 B：split 三列摘要，总标签由 labels.total 承载（合法契约变更）
  assert.ok(sess.includes('今日合计'), '三列合计列标签');
  assert.ok(!sess.includes('（主 + 子）'), '今日卡不得恢复（主 + 子）后缀');
  assert.ok(sess.includes('zu-ua-split'), '构成区渲染');
  const bar = barOf(sbx, d);
  assert.ok(!bar.includes('zu-ua-tag'), 'v735 今日 chip 不再渲染含子徽标（卡内构成区保留）');
  // 缺块回退：无 agentUsage.scope → 旧标注无构成区
  const d2 = baseData();
  const sess2 = tipOf(sbx, d2, 'today');
  assert.ok(!sess2.includes('zu-ua-split'), '缺块无构成区');
  assert.ok(sess2.includes('>Token 总用量<'), '原标注');
});

test('G13 项目卡 scope：双 Tab combined 标注 + 构成区（buildProjectTipHTML）', () => {
  const sbx = mkSandbox({});
  const pj = {
    name: 'P', total: 124800, input: 112000, output: 12800, cache_read: 105840,
    requests: 18, sessions: 4, turns: 9, avg_tps: 120, cost_usd: 0.51,
    avg_duration_ms: 5000, avg_ttft_ms: 500, duration_ms: 90000,
    started: T0, last_at: T0 + 7200000,
    models: [{ model: 'Fix-Main', requests: 18, total: 124800, cost_usd: 0.51, avg_tps: 120 }],
    models_total: 1, tool_calls: 21,
    agentUsage: { v: 1, scope: { status: 'complete', childrenSessions: 3,
      main: uaPart({ requests: 10, input: 63000, output: 6900, total: 69900, cache_read: 61740, turns: 6 }),
      children: uaPart({ requests: 8, input: 49000, output: 5900, total: 54900, cache_read: 44100, turns: 7 }),
      combined: uaPart({ requests: 18, input: 112000, output: 12800, total: 124800, cache_read: 105840, turns: 9,
        models: [{ model: 'Fix-Main', requests: 18, total: 124800, avg_tps: 120 }], started: T0, ended: T0 + 7200000 }) } },
  };
  const tip = sbx.ctx.buildProjectTipHTML(pj, 'proj-test');
  const noStyleTip = noStyle(tip).replace(/^\x01/, '');
  assert.ok(noStyleTip.includes('>124800<'), '项目 combined 124800');
  // v922 方案 B：split 三列摘要，总标签由 labels.total 承载（合法契约变更）
  assert.ok(noStyleTip.includes('项目合计'), '三列合计列标签');
  assert.ok(!noStyleTip.includes('（主 + 子）'), '项目卡不得恢复（主 + 子）后缀');
  assert.ok(noStyleTip.includes('zu-ua-split'), '项目卡构成区');
  assert.ok(noStyleTip.includes('拆分明细'), '拆分入口');
});

/* ---------- G14 工具/重试/错误主+子合计（v734）---------- */
test('G14 combined 带工具三键：活动摘要与扩展格用合计值、不再标（仅主）；旧块无字段保留标注', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  // v734 起生产分区带合计字段（主+子同源合并）
  Object.assign(d.agentUsage.session.combined, { tool_calls: 41, retries: 3, tool_errors: 2 });
  Object.assign(d.agentUsage.turn.combined, { tool_calls: 9, retries: 1, tool_errors: 1 });
  const sess = tipOf(sbx, d, 'session');
  assert.ok(sess.includes('41 次工具'), '会话工具=主+子合计 41');
  assert.ok(sess.includes('3 次重试'), '会话重试=合计 3');
  assert.ok(sess.includes('2 次工具错误'), '会话错误=合计 2');
  assert.ok(!sess.includes('（仅主）'), '合计字段在场时不再出现（仅主）');
  const turn = tipOf(sbx, d, 'turn');
  assert.ok(turn.includes('9 次工具'), '本轮工具=合计 9');
  assert.ok(turn.includes('1 次重试'), '本轮重试=合计 1');
  assert.ok(!turn.includes('（仅主）'), '本轮同样无（仅主）');
  // 旧 Python 块（无工具字段）：保留基座值与（仅主）标注（G06 同款语义不回归）
  const d2 = baseData({ agentUsage: uaBlock() });
  const sess2 = tipOf(sbx, d2, 'session');
  assert.ok(sess2.includes('3 次工具（仅主）'), '旧块保留基座值与标注');
});

/* ---------- G15 协议健壮性（v321/F12）---------- */
test('G15 畸形 agentUsage：未知版本/负数/未知枚举 fail-closed，不崩溃不误导', () => {
  const sbx = mkSandbox({});
  const d = baseData({ agentUsage: uaBlock() });
  d.agentUsage.v = 99;                       // 未知版本 → 整块 legacy
  const legacySess = tipOf(sbx, d, 'session');
  assert.ok(legacySess.includes('>5000<'), '未知版本回退基座数值');
  assert.ok(!legacySess.includes('zu-ua-split'), '未知版本不渲染构成区');
  const sbx2 = mkSandbox({});
  const d2 = baseData({ agentUsage: uaBlock() });
  d2.agentUsage.session.combined.total = -500;   // 非法负数 → 回退基座
  const sess2 = tipOf(sbx2, d2, 'session');
  assert.ok(sess2.includes('>5000<'), '负 total 回退基座 5000');
  assert.ok(!sess2.includes('-500'), '负数不进 KPI');
  const sbx3 = mkSandbox({});
  const d3 = baseData({ agentUsage: uaBlock() });
  d3.agentUsage.session.status = 'weird';    // 未知枚举 → 按不可用降级
  const sess3 = tipOf(sbx3, d3, 'session');
  assert.ok(sess3.includes('仅主'), '未知枚举降级为仅主观感');
  assert.ok(sess3.includes('子代理归属数据不可用'), '未知枚举按 unavailable 注记（不冒充 complete）');
});

/* ---------- G11 源码锁 ---------- */
test('G11 源码锁：Token 登记/06 徽标窄档规则/请求 ua/构建产物一致性', () => {
  assert.ok(SRC00.includes('agent: {'), 'ZU_TOKENS.agent 登记在案');
  assert.ok(SRC00.includes('main: { light: "#71869e", dark: "#93a5ba" }'), '主色深浅双值');
  assert.ok(SRC00.includes('child: { light: "#7864c4", dark: "#a99bf0" }'), '子色深浅双值');
  assert.ok(!SRC06.includes('zu-ua-tag'), 'v735 chip 徽标 CSS 已随元素一并退役');
  assert.ok(SRC06.includes('.zu-spf .zu-ua-sessopen{'), '子面板返回会话入口规则');
  assert.ok(SRC07.includes('var STAT_ANA_SPLITS = ["model", "modelAt", "provider", "agent", "source", "agentUa"]'), '拆分白名单含 agentUa');
  // v922 方案 B：装配串由 statUaSplitHtml(view) 换为 statUaSummaryHtml(kind, M, v)（合法契约变更）
  assert.ok(SRC07.includes('statUaSummaryHtml("turn", turnM, tv)') && SRC07.includes('statUaSummaryHtml("session", sessM, sv)'), '两卡三列摘要装配');
  assert.ok(SRC07.includes('statUaNoteHtml(turnM)') && SRC07.includes('statUaNoteHtml(sessM)'), '两卡注记装配');
  assert.ok(SRC05UDCORE.includes('if (scopeNorm.kind === "session" || scopeNorm.kind === "turn") out.ua = true;'), 'session/turn 请求带 ua');
  assert.ok(SRC05UDDIALOG.includes('uaCapable'), 'v738 详情按页签统一能力区分设计 legacy');
  assert.ok(SRC05UDDIALOG.includes('zuUdL("范围：仅主代理", "Scope: main agent only")'), '设计 legacy 页签中性仅主文案（不给重启误导）');
  assert.ok(SRC07.includes('chartReq.ua = true'), 'v738 图表请求 session/turn 带 ua');
  assert.ok(SRC07.includes('record.manualRefresh = !!manual'), '手动刷新记账不被计时器吞掉');
  assert.ok(SRC07.includes('statChartStampUA("turn"') && SRC07.includes('statChartStampUA("session"'), 'v321/F03 趋势指纹并入 combined 修订');
  assert.ok(SRC07.includes('function statChartStampUA'), 'F03 指纹助手在案');
  // 构成区样式在 statGroupCore（四卡作用域），tools 变体零波及由既有逐字节基线测试钉住
  assert.ok(SRC07.includes(".zu-ua-track{"), '构成轨样式');
});

/* ---------- G12 交互零查询 ---------- */
test('G12 构成区/弹层/徽标零插件请求（打开与切换不触发历史查询）', () => {
  const sbx = mkSandbox({});
  const root = mount(sbx, tipOf(sbx, baseData({ agentUsage: uaBlock() }), 'session'));
  const btn = root.querySelector('[data-zu-ua-toggle="ua:session"]');
  assert.ok(btn, '按钮在');
  const before = sbx.seed.window.__zusagePluginRequests.length;
  press(sbx, btn);
  press(sbx, btn);
  sbx.ctx.statScopeEsc();
  assert.equal(sbx.seed.window.__zusagePluginRequests.length, before, '全程零请求');
});
