'use strict';
/* tests/overlay-stat-tooltip-b.test.cjs —— 统计卡主子拆分展示模型（RaxBox-Tooltip-B-R2 方案 B）契约测试。
 * 被测面＝接口冻结的纯展示函数：statUaView/statUaModel/statUaSummaryHtml/statUaDetailHtml/
 * statUaNoteHtml/statUaIdentityOf（statUaDetailHtml 由 SummaryHtml 内部调用，经 parseHtml 后的
 * .zu-ua-pop 形态间接断言）。六态：split/confirmed/compact/incomplete/fallback/warning。
 * 覆盖矩阵（QA.md D1–D5 + I1 静态子集）：
 *   D1 五范围 × 15 场景：M.state 与冻结判定一致；三列 DOM（.zu-ua-sum[data-zu-ua-state] /
 *      三个 .zu-ua-col / .zu-ua-v data-v 原值 / .zu-ua-fee 文本 fmtMoney）；占比文案
 *      （normal 34.6/65.4、visual 34.5/65.5、tiny >99.9/<0.1、zeroTokensActive 100/0、
 *      bothZeroActive 无轨道无占比）；轨道 style width 与 data-main-pct 一致且无 2% 保底；
 *      关闭估价无费用行/轨/标题、无遗留空位；快照输入深冻结后执行不变。
 *   D2 主子同模型/不同模型不影响归属；跨币种显示设置不影响原始值；主价零/子价零/
 *      部分计价/badPrice（合计 — + 待核对 + 两侧保留，Token 区不受牵连）。
 *   D3 turn 双 anchor 身份不同；仅 main 的 partial → incomplete；unconfirmed 与 confirmed
 *      并存文案；session 0/1/57 子（childrenCount 透传「N 个子会话」）；同标题不同 sid；
 *      连续渲染两帧容器无上一帧残留。
 *   D4 scope base.total≠a.total → warning（turn/session 不触发）；project cur/all 身份串
 *      不同；today 身份含本地日期。
 *   D5 null/负/NaN/Infinity/缺键 → fallback 或 warning；HTML 注入全转义；无 NaN/Infinity
 *      文本；子 1 Token、主为零、双零、无请求侧未报价、极大数（1e15）不溢出（title 原值）。
 *   I1 静态：data-zu-ua-toggle/aria-controls/id 对应；aria-expanded/[hidden]/role=dialog/
 *      aria-label 初值；data-zu-ua-close；session 桌面 [data-zu-ua-subopen]、其余无；
 *      mobileMode 无 .zu-ua-sum。
 *   v922.3 收口审查回归：关闭钮键盘可达（原生 click 关层）与鼠标重放吞除；身份门（同身份保持、
 *      换 sid／project cur↔all 关闭）与 statPopReconcile kind 级兜底；子分区负值归因；费用 8 位
 *      精度亚分差；占比阈值 0.05 与补数；partial 仅主带 combined→fallback；费用占比行门控；
 *      partial＋坏价注记并存；partial 不守恒／负值→warning。
 * 装配与 tests/overlay-usage-inspector-32.test.cjs 同族：node:test + node:assert/strict + vm +
 * helpers/overlay-extract.cjs 字节锚切片 + helpers/pc4-dom.cjs 极小 DOM 桩；全部用例同步执行，
 * 零固定 sleep。夹具内联 cases.py 的 28 场景生成器（去 expect/feeRatio 的生产输入形状；
 * expect 表仅作测试断言基准），仓库测试不依赖工作包路径。
 * 注意：M.rows 等 vm 域对象一律先 JSON 落回本 realm 再深比较（跨 realm 原型差）。 */

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { sliceOverlay, readOverlayPart, getNamedSlice } = require('./helpers/overlay-extract.cjs');
const { makeDoc, parseHtml } = require('./helpers/pc4-dom.cjs');

/* ---------- 源切片（锚点＝接口冻结保留/新增的函数名；statUaModel 族落在 ttEsc→stubFor 区间内） ---------- */
const FORMATTERS = readOverlayPart('00-ui-c-formatters.js');            // zuNumTrim2/zuMoney/zuStampValid 等纯函数层
const BAND = sliceOverlay('  var TPS_BANDS = [', '  /* 返回 null = 调用方应把这当成');   // tpsBand（02 分片）
const FMTZONE = sliceOverlay('    /* ---------- 渲染 ---------- */', '    function ttEsc(');   // 07 头部 fmt/countFmt/cnUnit
const BIG = sliceOverlay('    function ttEsc(', '    function stubFor(');   // fxRate/fmtMoney/escAttr/statCompBar/turnVBkt/
                                                                            // statActivityBuild/insKvItem/statInspectorCore/statUa* 族/fxqIcon
const T0 = 1690000000000;

/* ---------- 沙箱（inspector-32 同族；切片零执行副作用，依赖在 seed 预置） ---------- */
function makeSandbox(over) {
  over = over || {};
  const doc = makeDoc().doc;
  const seed = {
    state: Object.assign({
      lang: 'zh', cnNum: false, forceKmb: false, cost: 1, theme: 'dark', density: 'standard',
      data: { fx: { rate: 7.17 } },
    }, over.state || {}),
    L: (zh) => zh,
    cnUnits: () => false,                     // 00-boot 同逻辑的确定性替身（lang!=='en'&&cnNum）
    FATAL: {},
    mobileMode: false,
    statScopeOpenKind: '',
    statPopOpenIdentity: '',
    projTipScope: 'cur',
    FXQ_ICON: '<svg class="tip-fxq"></svg>',
    zuIcon: (n) => '<svg data-ico="' + n + '"></svg>',
    document: doc,
    window: { __zusagePluginRequests: [] },
    main: { querySelectorAll: () => [], querySelector: () => null },
    listenGlobal: (t, ty, f) => { t.addEventListener(ty, f); return () => {}; },
  };
  const ctx = vm.createContext(seed);
  vm.runInContext(FORMATTERS, ctx, { filename: 'statb-formatters.js' });
  vm.runInContext(BAND, ctx, { filename: 'statb-band.js' });
  vm.runInContext(FMTZONE, ctx, { filename: 'statb-fmtzone.js' });
  vm.runInContext(BIG, ctx, { filename: 'statb-big.js' });
  return { ctx, doc, seed };
}

/* ---------- 夹具：cases.py 28 场景生成器的 JS 移植（只产 kind/base/d 生产输入） ---------- */
function part(t, req, cost) {
  const x = {
    total: t, requests: req,
    input: Math.floor((t * 9) / 10), output: t - Math.floor((t * 9) / 10),
    cache_read: Math.floor((t * 8) / 10),
  };
  if (cost !== null) x.cost_usd = cost;
  return x;
}
function add8(a, b) { return Math.round((a + b) * 1e8) / 1e8; }
function deepClone(x) { return x === null || x === undefined ? x : JSON.parse(JSON.stringify(x)); }
function deepFreeze(x) {
  if (x === null || typeof x !== 'object' || Object.isFrozen(x)) return x;
  Object.freeze(x);
  for (const k of Object.keys(x)) deepFreeze(x[k]);
  return x;
}

const KINDS = ['turn', 'session', 'today', 'project', 'all_projects'];
const SCOPE_KIND = { today: 1, project: 1, all_projects: 1 };

/* expect 表（仅测试断言基准；cases.py 的 feeRatio 期望由 D1 费用条用例独立判定） */
const EXPECT_STATE = {
  normal: 'split', noChild: 'compact', partial: 'confirmed', mainOnly: 'incomplete',
  legacy: 'fallback', error: 'fallback', missingMainPrice: 'split', missingChildPrice: 'split',
  free: 'split', tiny: 'split', mismatch: 'warning', zero: 'compact', childOnly: 'split',
  unavailable: 'fallback', missingCombined: 'fallback', unknownChild: 'fallback',
  visual: 'split', freeMain: 'split', freeChild: 'split', badPrice: 'split',
  zeroRequestNoPrice: 'compact', zeroTokensActive: 'split', bothZeroActive: 'split',
  missingCache: 'split', badVersion: 'fallback', negativeChild: 'warning',
  nullChild: 'fallback', missingMain: 'fallback',
};
const D1_SCENARIOS = ['normal', 'visual', 'partial', 'noChild', 'zero', 'childOnly', 'tiny', 'free',
  'missingMainPrice', 'missingChildPrice', 'freeMain', 'freeChild', 'zeroTokensActive', 'bothZeroActive', 'missingCache'];
/* split/confirmed 场景的原始三分区期望（cases.py 生成器手算值；childOnly/zeroTokensActive/bothZeroActive 为真零分区） */
const SPLIT_TOTALS = {
  normal: [425000000, 805000000, 1230000000], visual: [424700000, 805300000, 1230000000],
  partial: [425000000, 805000000, 1230000000], childOnly: [0, 805000000, 805000000],
  tiny: [425000000, 1, 425000001], free: [425000000, 805000000, 1230000000],
  missingMainPrice: [425000000, 805000000, 1230000000], missingChildPrice: [425000000, 805000000, 1230000000],
  freeMain: [425000000, 805000000, 1230000000], freeChild: [425000000, 805000000, 1230000000],
  zeroTokensActive: [425000000, 0, 425000000], bothZeroActive: [0, 0, 0], missingCache: [425000000, 805000000, 1230000000],
};
const SPLIT_REQ_M = { childOnly: 0, bothZeroActive: 1 };   // 主分区请求期望（其余场景恒 1060）
const DEGRADE_SCENARIOS = ['legacy', 'error', 'mismatch', 'unavailable', 'missingCombined',
  'unknownChild', 'badVersion', 'negativeChild', 'nullChild', 'missingMain'];

function mkCase(kind, name, over) {
  let m = part(425000000, 1060, 64), c = part(805000000, 5183, 36);
  if (name === 'noChild' || name === 'zero') c = part(0, 0, 0);
  if (name === 'zero' || name === 'childOnly') m = part(0, 0, 0);
  if (name === 'tiny') c = part(1, 1, 0.01);
  if (name === 'free') { m.cost_usd = 0; c.cost_usd = 0; }
  if (name === 'missingMainPrice') delete m.cost_usd;
  if (name === 'missingChildPrice') delete c.cost_usd;
  if (name === 'visual') { m = part(424700000, 1060, 64); c = part(805300000, 5183, 36); }
  if (name === 'freeMain') m.cost_usd = 0;
  if (name === 'freeChild') c.cost_usd = 0;
  if (name === 'zeroRequestNoPrice') c = part(0, 0, null);
  if (name === 'zeroTokensActive' || name === 'bothZeroActive') c = part(0, 1, 0);
  if (name === 'bothZeroActive') m = part(0, 1, 0);
  const a = {};
  for (const k of Object.keys(m)) if (k in c) a[k] = add8(m[k], c[k]);
  if (name === 'mismatch') a.total += 1;
  if (name === 'badPrice') a.cost_usd += 1;
  if (name === 'zeroRequestNoPrice') a.cost_usd = m.cost_usd;
  if (name === 'missingCache') delete c.cache_read;
  if (name === 'nullChild') c.total = null;
  if (name === 'negativeChild') c.total = -1;
  let b = { status: 'complete', main: m, children: c, combined: a };
  b[SCOPE_KIND[kind] ? 'childrenSessions' : 'childrenCount'] = c.requests > 1 ? 57 : c.requests;
  if (name === 'partial') { b.status = 'partial'; b.reason = 'evidence'; }
  if (name === 'mainOnly') b = { status: 'partial', reason: 'evidence', main: m, coverage: 0 };
  if (name === 'error' || name === 'unavailable') b = { status: name, reason: 'schema', main: m };
  if (name === 'missingCombined') delete b.combined;
  if (name === 'unknownChild') delete b.children.total;
  if (name === 'missingMain') delete b.main;
  if (name === 'legacy') b = null;
  /* 按实际协议补齐外层字段：turn 恒带 anchor（QA「按实际协议补齐必需外层字段」）；
   * turn/session 基座（lt/sess 行）带 sid。不补 cases 刻意缺失的字段。 */
  if (b && kind === 'turn' && !b.anchor) b.anchor = { turnId: 'turn-fix-' + kind, ended: T0 + 60000 };
  const out = { kind, case: name, base: deepClone(SCOPE_KIND[kind] ? a : m), d: {} };
  if (!SCOPE_KIND[kind]) out.base.sid = 'sid-fix';
  if (b) {
    const au = { v: name === 'badVersion' ? 2 : 1 };
    if (SCOPE_KIND[kind]) { au.scope = b; out.base.agentUsage = au; }
    else { au[kind] = b; out.d.agentUsage = au; }
  }
  if (over && over.base) Object.assign(out.base, over.base);
  if (over && over.d) Object.assign(out.d, over.d);
  out.blk = b;
  return out;
}

/* ---------- 取数助手 ---------- */
const OPT_COST_ON = { cost: true, mobile: false };
const OPT_COST_OFF = { cost: false, mobile: false };

function buildUa(sbx, c, opts) {
  const ctx = sbx.ctx;
  const view = ctx.statUaView(c.kind, c.base, c.d);
  const M = ctx.statUaModel(c.kind, view, c.base, c.d, opts || OPT_COST_ON);
  return { view, M };
}
function buildHtml(sbx, c, opts) {
  const { view, M } = buildUa(sbx, c, opts);
  /* 装配契约：底部跳转文案判定所需的标量由装配方填入（实现为 M.subListLen；
   * 接口冻结 §2.2 原文为 d.sub.list.length 直读——两者等价，测试按装配形态喂标量） */
  if (c.kind === 'session' && c.d && c.d.sub && Array.isArray(c.d.sub.list)) M.subListLen = c.d.sub.list.length;
  const sum = sbx.ctx.statUaSummaryHtml(c.kind, M, view.v);
  const note = sbx.ctx.statUaNoteHtml(M);
  assert.ok(typeof sum === 'string' && typeof note === 'string', 'SummaryHtml/NoteHtml 返回字符串');
  const html = sum + note;
  const box = sbx.doc.createElement('div');
  /* parseHtml 返回 root.children 本体：appendChild 摘链会原地消费数组，必须先拷贝 */
  for (const el of parseHtml(sbx.doc, html).slice()) box.appendChild(el);
  return { view, M, sum, note, html, box };
}
function colOf(box, col) { return q1(box, '.zu-ua-col--' + col); }
function pctOf(box, col) { return colOf(box, col).querySelector('.zu-ua-pct'); }
/* 桩不解码实体：DOM 文本断言前先把 ttEsc 的四个实体还原（与实现同一转义集） */
const dec = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function q1(box, sel, msg) {
  const el = box.querySelector(sel);
  assert.ok(el, (msg || sel) + ' 存在');
  return el;
}
const J = (x) => JSON.parse(JSON.stringify(x));
const numOrNull = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;
function rowsOf(M) {   // vm 域 M.rows → 本 realm 纯数据（槽位 undefined/null → null）
  const r = J(M.rows || {});
  const out = {};
  for (const f of ['total', 'requests', 'input', 'output', 'cache_read', 'cost_usd']) {
    const s = r[f] || {};
    out[f] = [numOrNull(s.m), numOrNull(s.c), numOrNull(s.a)];
  }
  return out;
}
function blkOf(c) {   // 分区块对象引用（turn/session 在 d.agentUsage，scope 在 base.agentUsage）
  return SCOPE_KIND[c.kind] ? c.base.agentUsage.scope : c.d.agentUsage[c.kind];
}
function widthPct(el) {
  const m = /width:([0-9.]+)%/.exec(el.getAttribute('style') || '');
  return m ? parseFloat(m[1]) : null;
}

/* ---------- 公共期望表 ---------- */
const LABEL_TOTAL = { turn: '本轮合计', session: '合计消耗', today: '今日合计', project: '项目合计', all_projects: '全部项目合计' };
const PCT_TEXT = {
  normal: { main: '34.6%', child: '65.4%' },
  visual: { main: '34.5%', child: '65.5%' },
  tiny: { main: '>99.9%', child: '<0.1%' },
  childOnly: { main: '0%', child: '100%' },
  zeroTokensActive: { main: '100%', child: '0%' },
};

/* ==================== D1 ==================== */

test('D1 六态判定：五范围 × 15 场景 M.state 与冻结判定一致，M 契约字段在位', () => {
  for (const kind of KINDS) for (const name of D1_SCENARIOS) {
    const sbx = makeSandbox();
    const c = mkCase(kind, name);
    const { view, M } = buildUa(sbx, c);
    const want = EXPECT_STATE[name];
    assert.equal(M.state, want, kind + '/' + name + ' M.state');
    assert.equal(M.kind, kind, kind + '/' + name + ' M.kind');
    assert.equal(M.costOn, true, kind + '/' + name + ' M.costOn 回显');
    assert.equal(M.mobile, false, kind + '/' + name + ' M.mobile 回显');
    assert.equal(M.hasDetail, want === 'split' || want === 'confirmed', kind + '/' + name + ' M.hasDetail');
    assert.equal(M.childCount, name === 'mainOnly' ? null : (blkOf(c) && (SCOPE_KIND[kind] ? blkOf(c).childrenSessions : blkOf(c).childrenCount)),
      kind + '/' + name + ' M.childCount 透传');
    assert.equal(M.labels.total, want === 'confirmed' ? '已确认合计' : LABEL_TOTAL[kind], kind + '/' + name + ' 合计标签');
    if (want === 'split') {
      assert.equal(M.labels.main, '主会话', kind + '/' + name + ' 主标签');
      assert.equal(M.labels.child, '子会话', kind + '/' + name + ' 子标签');
      assert.ok(M.detailTitle.indexOf('消耗明细') > 0, kind + '/' + name + ' detailTitle');
      assert.equal(M.identity, sbx.ctx.statUaIdentityOf(kind, c.base, c.d), kind + '/' + name + ' M.identity 与 statUaIdentityOf 同源');
      // 守恒场景 M.rows 原始三分区
      const rows = rowsOf(M);
      if (SPLIT_TOTALS[name]) {
        assert.deepEqual(rows.total, SPLIT_TOTALS[name], kind + '/' + name + ' rows.total 原始数');
        assert.equal(rows.requests[0], Object.prototype.hasOwnProperty.call(SPLIT_REQ_M, name) ? SPLIT_REQ_M[name] : 1060,
          kind + '/' + name + ' rows.requests 主侧原值');
      }
    }
    if (want === 'confirmed') {
      assert.equal(M.labels.child.indexOf('已确认') >= 0, true, kind + '/' + name + ' 子标签带「已确认」');
    }
    if (want === 'compact') {
      assert.equal(M.note, null, kind + '/' + name + ' compact 无注记');
    }
  }
});

test('D1 三列 DOM：split/confirmed 出 .zu-ua-sum[data-zu-ua-state]/三列/data-v 原值/fee 文本 fmtMoney；compact/warning/fallback 无三列无入口', () => {
  for (const kind of KINDS) for (const name of D1_SCENARIOS) {
    const sbx = makeSandbox();
    const c = mkCase(kind, name);
    const { M, html, box } = buildHtml(sbx, c);
    const want = EXPECT_STATE[name];
    if (want === 'split' || want === 'confirmed') {
      const sum = q1(box, '.zu-ua-sum', kind + '/' + name + ' .zu-ua-sum');
      assert.equal(sum.getAttribute('data-zu-ua-state'), want, kind + '/' + name + ' state 属性');
      assert.equal(sum.getAttribute('data-zu-ident'), M.identity, kind + '/' + name + ' data-zu-ident=身份串');
      assert.equal(box.querySelectorAll('.zu-ua-col').length, 3, kind + '/' + name + ' 三列');
      q1(box, '.zu-ua-col--total', kind + '/' + name + ' 合计列');
      q1(box, '.zu-ua-col--main', kind + '/' + name + ' 主列');
      q1(box, '.zu-ua-col--child', kind + '/' + name + ' 子列');
      // data-v 原值（未格式化绑定值）
      const blk = blkOf(c);
      const m = blk.main, ch = blk.children, a = blk.combined;
      assert.equal(q1(box, '.zu-ua-col--total .zu-ua-v', kind + '/' + name + ' 合计值').getAttribute('data-v'),
        String(a.total), kind + '/' + name + ' data-v=原值');
      assert.equal(q1(box, '.zu-ua-col--main .zu-ua-v').getAttribute('data-v'), String(m.total), kind + '/' + name + ' 主 data-v');
      assert.equal(q1(box, '.zu-ua-col--child .zu-ua-v').getAttribute('data-v'), String(ch.total), kind + '/' + name + ' 子 data-v');
      // 合计值 title 给全值
      assert.ok(q1(box, '.zu-ua-col--total .zu-ua-v').getAttribute('title').indexOf(String(a.total)) >= 0,
        kind + '/' + name + ' 合计 title 全值');
      // fee 文本 = fmtMoney（cost 开）
      if (typeof m.cost_usd === 'number') {
        const feeMain = q1(box, '.zu-ua-col--main .zu-ua-fee', kind + '/' + name + ' 主费用行');
        assert.ok(feeMain.textContent.indexOf(sbx.ctx.fmtMoney(m.cost_usd)) >= 0, kind + '/' + name + ' 主费用文本=fmtMoney');
      }
      if (typeof a.cost_usd === 'number' && M.fee.valid) {
        const feeTotal = q1(box, '.zu-ua-col--total .zu-ua-fee', kind + '/' + name + ' 合计费用行');
        assert.ok(feeTotal.textContent.indexOf(sbx.ctx.fmtMoney(M.fee.total)) >= 0, kind + '/' + name + ' 合计费用文本=fmtMoney');
      }
      // KPI 行：输入/输出/均速/请求 四格（insKvItem 复用）
      assert.equal(box.querySelectorAll('.zu-ua-io .zu-ua-ioitem').length, 4, kind + '/' + name + ' KPI 四格');
    } else if (want === 'compact') {
      assert.ok(!box.querySelector('.zu-ua-sum'),  kind + '/' + name + ' compact 无三列组件');
      assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  kind + '/' + name + ' compact 无入口');
      assert.ok(!box.querySelector('.zu-ua-note'),  kind + '/' + name + ' compact 无注记');
    } else {
      assert.ok(!box.querySelector('.zu-ua-sum'),  kind + '/' + name + ' ' + want + ' 无三列组件');
      assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  kind + '/' + name + ' ' + want + ' 无入口');
    }
    assert.ok(!/NaN|Infinity/.test(html), kind + '/' + name + ' 无 NaN/Infinity 文本');
  }
});

test('D1 占比文案：normal 34.6/65.4、visual 34.5/65.5、tiny >99.9/<0.1、zeroTokensActive 100/0、bothZeroActive 无轨道无占比', () => {
  for (const kind of KINDS) {
    for (const name of ['normal', 'visual']) {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, name));
      assert.ok(M.token.hasRatio, kind + '/' + name + ' token.hasRatio');
      const want = PCT_TEXT[name];
      assert.equal(M.token.mainPctText, want.main, kind + '/' + name + ' M.token.mainPctText');
      assert.equal(M.token.childPctText, want.child, kind + '/' + name + ' M.token.childPctText');
      assert.equal(pctOf(box, 'main').textContent, want.main, kind + '/' + name + ' 主占比');
      assert.equal(pctOf(box, 'child').textContent, want.child, kind + '/' + name + ' 子占比');
    }
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'tiny'));
      assert.equal(M.token.mainPctText, '>99.9%', kind + '/tiny 主占比不假 100%');
      assert.equal(M.token.childPctText, '<0.1%', kind + '/tiny 子占比不假 0%');
      assert.equal(dec(pctOf(box, 'main').textContent), '>99.9%', kind + '/tiny DOM 主占比');
      assert.equal(dec(pctOf(box, 'child').textContent), '<0.1%', kind + '/tiny DOM 子占比');
    }
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'zeroTokensActive'));
      assert.equal(M.token.mainPctText, '100%', kind + '/zeroTokensActive 主真 100%');
      assert.equal(M.token.childPctText, '0%', kind + '/zeroTokensActive 子真 0%');
      assert.equal(pctOf(box, 'main').textContent, '100%', kind + '/zeroTokensActive DOM 主占比');
      assert.equal(pctOf(box, 'child').textContent, '0%', kind + '/zeroTokensActive DOM 子占比');
    }
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'bothZeroActive'));
      assert.equal(M.token.hasRatio, false, kind + '/bothZeroActive 双零无占比');
      assert.ok(!box.querySelector('[data-zu-ua-bar="token"]'),  kind + '/bothZeroActive 无 token 轨');
      assert.ok(!box.querySelector('.zu-ua-pct'),  kind + '/bothZeroActive 无占比元素');
      assert.ok(box.querySelector('.zu-ua-sum'), kind + '/bothZeroActive 仍三列（双零有请求保拆分）');
    }
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'childOnly'));
      assert.equal(M.token.mainPctText, '0%', kind + '/childOnly 主真零');
      assert.equal(M.token.childPctText, '100%', kind + '/childOnly 子 100%');
    }
  }
});

test('D1 轨道宽度：style width 与 data-main-pct 一致（无 2% 保底、0 不绘制段）', () => {
  for (const kind of KINDS) for (const name of D1_SCENARIOS) {
    if (EXPECT_STATE[name] !== 'split' && EXPECT_STATE[name] !== 'confirmed') continue;
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase(kind, name));
    if (!M.token.hasRatio) continue;
    const track = q1(box, '[data-zu-ua-bar="token"]', kind + '/' + name + ' token 轨');
    const mp = parseFloat(track.getAttribute('data-main-pct'));
    const cp = parseFloat(track.getAttribute('data-child-pct'));
    assert.ok(isFinite(mp) && isFinite(cp), kind + '/' + name + ' data-*-pct 数值');
    assert.ok(Math.abs(mp + cp - 100) < 1e-6, kind + '/' + name + ' 轨道占比和为 100');
    const segM = track.querySelector('.zu-ua-seg-main');
    const segC = track.querySelector('.zu-ua-seg-child');
    const wM = segM ? widthPct(segM) : 0;
    const wC = segC ? widthPct(segC) : 0;
    assert.ok(Math.abs((wM || 0) - mp) < 1e-6, kind + '/' + name + ' 主段宽=data-main-pct（' + wM + ' vs ' + mp + '）');
    assert.ok(Math.abs((wC || 0) - cp) < 1e-6, kind + '/' + name + ' 子段宽=data-child-pct（' + wC + ' vs ' + cp + '）');
    assert.ok(!(wM > 0 && wM < 2) && !(wC > 0 && wC < 2), kind + '/' + name + ' 无 2% 保底假宽');
  }
});

test('D1 费用构成条：normal 64.0/36.0、freeMain 0.0/100.0、freeChild 100.0/0.0；缺价/双零/开关关无费用条', () => {
  for (const kind of KINDS) {
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'normal'));
      assert.equal(M.fee.hasRatio, true, kind + '/normal fee.hasRatio');
      const row = q1(box, '[data-zu-ua-barrow="fee"]', kind + '/normal 费用构成行');
      assert.equal(row.querySelector('.zu-ua-pct-l').textContent, '64.0%', kind + '/normal 费用左占比');
      assert.equal(row.querySelector('.zu-ua-pct-r').textContent, '36.0%', kind + '/normal 费用右占比');
      assert.ok(Math.abs(parseFloat(row.querySelector('[data-zu-ua-bar="fee"]').getAttribute('data-main-pct')) - 64) < 1e-6,
        kind + '/normal 费用轨 data-main-pct=64');
    }
    for (const name of ['freeMain', 'freeChild']) {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, name));
      assert.equal(M.fee.hasRatio, true, kind + '/' + name + ' 真零价仍有效');
      const row = q1(box, '[data-zu-ua-barrow="fee"]', kind + '/' + name + ' 费用构成行');
      const l = row.querySelector('.zu-ua-pct-l').textContent, r = row.querySelector('.zu-ua-pct-r').textContent;
      /* 冻结 §1.2：一侧为 0 → 真「0%」/「100%」（不写 0.0% 假精度） */
      assert.ok(l === '0%' || l === '100%', kind + '/' + name + ' 费用左占比真值（' + l + '）');
      assert.ok(r === '0%' || r === '100%', kind + '/' + name + ' 费用右占比真值（' + r + '）');
      assert.notEqual(l, r, kind + '/' + name + ' 两侧占比互补');
    }
    for (const name of ['missingMainPrice', 'missingChildPrice', 'bothZeroActive', 'free', 'badPrice']) {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, name));
      const valid = name === 'free';   // free：两侧 0、合计 0 → hasRatio=false 但 valid
      if (valid) assert.equal(M.fee.hasRatio, false, kind + '/' + name + ' 合计 0 无费用条');
      else assert.equal(M.fee.hasRatio, false, kind + '/' + name + ' 无费用条');
      assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'),  kind + '/' + name + ' 无费用构成行');
      assert.ok(!box.querySelector('[data-zu-ua-bar="fee"]'),  kind + '/' + name + ' 无费用轨');
    }
  }
});

test('D1 关闭估价：无 .zu-ua-fee、无 cost/cost_pct 行、无 fee 轨、无遗留空位；token 区不回归', () => {
  for (const kind of KINDS) for (const name of D1_SCENARIOS) {
    if (EXPECT_STATE[name] !== 'split' && EXPECT_STATE[name] !== 'confirmed') continue;
    const sbx = makeSandbox();
    const c = mkCase(kind, name);
    const { M, box } = buildHtml(sbx, c, OPT_COST_OFF);
    assert.equal(M.fee.on, false, kind + '/' + name + ' M.fee.on=false');
    assert.equal(M.fee.hasRatio, false, kind + '/' + name + ' 关估价无费用占比');
    assert.ok(!box.querySelector('.zu-ua-fee'),  kind + '/' + name + ' 无费用行（含遗留空位）');
    assert.ok(!box.querySelector('[data-zu-ua-row="cost"]'),  kind + '/' + name + ' 无费用行');
    assert.ok(!box.querySelector('[data-zu-ua-row="cost_pct"]'),  kind + '/' + name + ' 无费用占比行');
    assert.ok(!box.querySelector('[data-zu-ua-bar="fee"]'),  kind + '/' + name + ' 无费用轨');
    assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'),  kind + '/' + name + ' 无费用构成行');
    if (M.token.hasRatio) assert.ok(box.querySelector('[data-zu-ua-bar="token"]'), kind + '/' + name + ' token 轨不回归');
  }
});

test('D1 快照深冻结：五范围抽样场景冻结后执行，M 正常且输入不变', () => {
  for (const kind of KINDS) {
    for (const name of ['normal', 'noChild', 'mainOnly', 'mismatch']) {
      const sbx = makeSandbox();
      const c = mkCase(kind, name);
      deepFreeze(c.base); deepFreeze(c.d);
      const before = JSON.stringify([c.base, c.d]);
      const { M } = buildUa(sbx, c);
      assert.equal(M.state, EXPECT_STATE[name], kind + '/' + name + ' 冻结输入下 state 正常');
      assert.equal(JSON.stringify([c.base, c.d]), before, kind + '/' + name + ' 输入未被改写');
    }
  }
});

/* ==================== D2 ==================== */

test('D2 主子同模型/不同模型不影响归属：分区值不按模型排行反推', () => {
  for (const sameModel of [true, false]) {
    const sbx = makeSandbox();
    const c = mkCase('session', 'normal');
    const blk = c.d.agentUsage.session;
    blk.main.models = [{ model: 'Same-M', requests: 1060, total: 425000000, cost_usd: 64, avg_tps: 60 }];
    blk.children.models = sameModel
      ? [{ model: 'Same-M', requests: 5183, total: 805000000, cost_usd: 36, avg_tps: 90 }]
      : [{ model: 'Other-M', requests: 5183, total: 805000000, cost_usd: 36, avg_tps: 90 }];
    blk.combined.models = blk.main.models.concat(blk.children.models);
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'split', (sameModel ? '同模型' : '不同模型') + ' 仍 split');
    assert.deepEqual(rowsOf(M).total, [425000000, 805000000, 1230000000], '分区归属按分区原值');
    assert.equal(q1(box, '.zu-ua-col--main .zu-ua-v').getAttribute('data-v'), '425000000', '主列不因模型排序换位');
    assert.equal(pctOf(box, 'child').textContent, '65.4%', '子占比不因模型排行漂移');
  }
});

test('D2 跨币种显示设置不影响原始值：fx 变化只动金额文本，data-v/rows 原值不变', () => {
  const c = mkCase('session', 'normal');
  const sbx1 = makeSandbox();
  const r1 = buildHtml(sbx1, c);
  const rows1 = rowsOf(r1.M);
  const dv1 = r1.box.querySelector('.zu-ua-col--total .zu-ua-v').getAttribute('data-v');
  const sbx2 = makeSandbox({ state: { data: { fx: { rate: 123.45 } } } });
  const r2 = buildHtml(sbx2, c);
  const rows2 = rowsOf(r2.M);
  assert.deepEqual(rows2, rows1, 'M.rows 原始数与汇率无关');
  assert.equal(r2.box.querySelector('.zu-ua-col--total .zu-ua-v').getAttribute('data-v'), dv1, 'data-v 不变');
  const fee2 = r2.box.querySelector('.zu-ua-col--total .zu-ua-fee').textContent;
  assert.ok(fee2.indexOf(sbx2.ctx.fmtMoney(100)) >= 0, '金额文本随 fx 重算（fmtMoney 同源）');
});

test('D2 主价零/子价零：真零照显、合计有效、费用条真值；不冒充缺价', () => {
  {
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase('turn', 'freeMain'));
    assert.deepEqual(rowsOf(M).cost_usd, [0, 36, 36], '主 0/子 36/合计 36 原值');
    assert.equal(q1(box, '.zu-ua-col--main .zu-ua-fee').textContent.indexOf(sbx.ctx.fmtMoney(0)) >= 0, true, '主价真零显示 0');
    assert.equal(M.fee.valid, true, '合计价有效');
  }
  {
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase('turn', 'freeChild'));
    assert.deepEqual(rowsOf(M).cost_usd, [64, 0, 64], '主 64/子 0/合计 64 原值');
    assert.equal(q1(box, '.zu-ua-col--child .zu-ua-fee').textContent.indexOf(sbx.ctx.fmtMoney(0)) >= 0, true, '子价真零显示 0');
  }
});

test('D2 部分计价：缺一侧价时合计 —、不回退主价、另一侧照显、无费用条', () => {
  for (const kind of KINDS) {
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'missingMainPrice'));
      assert.equal(M.state, 'split', kind + '/missingMainPrice 仍 split');
      assert.deepEqual(rowsOf(M).cost_usd, [null, 36, null], '合计价不可得=null');
      assert.equal(M.fee.valid, false, '费用对账无效');
      assert.equal(q1(box, '.zu-ua-col--main .zu-ua-fee').textContent.indexOf('—') >= 0, true, '主价 —');
      assert.ok(q1(box, '.zu-ua-col--child .zu-ua-fee').textContent.indexOf(sbx.ctx.fmtMoney(36)) >= 0, '子价 36 照显');
      const feeTotal = q1(box, '.zu-ua-col--total .zu-ua-fee', kind + '/missingMainPrice 合计费用行').textContent;
      assert.ok(feeTotal.indexOf('—') >= 0, '合计费用 —，不回退主价');
      assert.ok(feeTotal.indexOf(sbx.ctx.fmtMoney(64)) < 0, '合计不回退主价 64');
      assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'),  '无费用条');
    }
    {
      const sbx = makeSandbox();
      const { M, box } = buildHtml(sbx, mkCase(kind, 'missingChildPrice'));
      assert.deepEqual(rowsOf(M).cost_usd, [64, null, null], '子缺价=null');
      assert.ok(q1(box, '.zu-ua-col--main .zu-ua-fee').textContent.indexOf(sbx.ctx.fmtMoney(64)) >= 0, '主价 64 照显');
      assert.ok(q1(box, '.zu-ua-col--total .zu-ua-fee').textContent.indexOf('—') >= 0, '合计 —');
      assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'),  '无费用条');
    }
  }
});

test('D2 badPrice：合计 — + 待核对小字 + 两侧保留；Token 区不受牵连', () => {
  for (const kind of KINDS) {
    const sbx = makeSandbox();
    const c = mkCase(kind, 'badPrice');
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'split', kind + '/badPrice 仍 split（不牵连 Token 区）');
    assert.equal(M.note && M.note.type, 'badprice', kind + '/badPrice note=badprice');
    assert.equal(M.fee.valid, false, kind + '/badPrice 费用对账无效');
    assert.equal(M.fee.total, null, kind + '/badPrice 展示合计价=null（不收错价）');
    assert.deepEqual(rowsOf(M).cost_usd.slice(0, 2), [64, 36], '两侧价原值保留');
    assert.deepEqual(rowsOf(M).total, [425000000, 805000000, 1230000000], 'Token 三分区不受牵连');
    assert.ok(box.querySelector('[data-zu-ua-bar="token"]'), kind + '/badPrice token 轨照出');
    assert.ok(M.fee.hasRatio === false, '无费用占比');
    assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'),  kind + '/badPrice 无费用条');
    const feeTotal = q1(box, '.zu-ua-col--total .zu-ua-fee', kind + '/badPrice 合计费用行');
    assert.ok(feeTotal.textContent.indexOf('—') >= 0, '合计价 —');
    assert.ok(feeTotal.textContent.indexOf('待核对') >= 0, '合计价待核对小字');
    assert.ok(feeTotal.textContent.indexOf(sbx.ctx.fmtMoney(64)) < 0 && feeTotal.textContent.indexOf(sbx.ctx.fmtMoney(101)) < 0,
      '合计不回退主价/错价');
    assert.ok(q1(box, '.zu-ua-col--main .zu-ua-fee').textContent.indexOf(sbx.ctx.fmtMoney(64)) >= 0, '主价 64 保留');
    assert.ok(q1(box, '.zu-ua-col--child .zu-ua-fee').textContent.indexOf(sbx.ctx.fmtMoney(36)) >= 0, '子价 36 保留');
    assert.ok(M.note && M.note.text && M.note.text.indexOf('待核对') >= 0, 'badPrice 低强调注记文本含「待核对」');
  }
});

/* ==================== D3 ==================== */

test('D3 turn 双 anchor 身份不同；子任务跨轮不串；同标题不同 sid 身份不同', () => {
  const sbx = makeSandbox();
  const c1 = mkCase('turn', 'normal');
  c1.base.sid = 'sess-A';
  c1.d.agentUsage.turn.anchor = { turnId: 't-1', ended: T0 + 60000 };
  const c2 = mkCase('turn', 'normal');
  c2.base.sid = 'sess-A';
  c2.d.agentUsage.turn.anchor = { turnId: 't-2', ended: T0 + 120000 };
  const id1 = sbx.ctx.statUaIdentityOf('turn', c1.base, c1.d);
  const id2 = sbx.ctx.statUaIdentityOf('turn', c2.base, c2.d);
  assert.equal(id1, 'turn|sid=sess-A|anchor=t-1:' + (T0 + 60000), 'anchor1 身份串');
  assert.equal(id2, 'turn|sid=sess-A|anchor=t-2:' + (T0 + 120000), 'anchor2 身份串');
  assert.notEqual(id1, id2, '双 anchor 身份不同');
  // 子任务跨轮：轮 2 无子（compact），轮 1 split，身份互异且 DOM 不互串
  const c3 = mkCase('turn', 'noChild');
  c3.base.sid = 'sess-A';
  c3.d.agentUsage.turn.anchor = { turnId: 't-2', ended: T0 + 120000 };
  const r3 = buildHtml(sbx, c3);
  assert.equal(r3.M.state, 'compact', '轮 2 无子 compact');
  assert.notEqual(r3.M.identity, id1, '轮 2 身份 ≠ 轮 1');
  // 同标题不同 sid
  const s1 = mkCase('session', 'normal'); s1.base.sid = 'sess-A';
  const s2 = mkCase('session', 'normal'); s2.base.sid = 'sess-B';
  const sid1 = sbx.ctx.statUaIdentityOf('session', s1.base, s1.d);
  const sid2 = sbx.ctx.statUaIdentityOf('session', s2.base, s2.d);
  assert.equal(sid1, 'session|sid=sess-A', 'session 身份串');
  assert.notEqual(sid1, sid2, '同标题不同 sid 身份不同');
});

test('D3 仅 main 的 partial → incomplete：合计 —、主有值、子 —、无轨道无入口无浮层', () => {
  for (const kind of KINDS) {
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase(kind, 'mainOnly'));
    assert.equal(M.state, 'incomplete', kind + '/mainOnly → incomplete');
    assert.equal(M.labels.main, '主会话（仅主）', kind + '/mainOnly 主标签「仅主」');
    assert.equal(M.hasDetail, false, kind + '/mainOnly 无详情');
    const sum = q1(box, '.zu-ua-sum', kind + '/mainOnly 三列组件在');
    assert.equal(sum.getAttribute('data-zu-ua-state'), 'incomplete', kind + '/mainOnly state 属性');
    assert.equal(q1(box, '.zu-ua-col--total .zu-ua-v').textContent, '—', kind + '/mainOnly 合计 —');
    assert.equal(q1(box, '.zu-ua-col--main .zu-ua-v').getAttribute('data-v'), '425000000', kind + '/mainOnly 主有值');
    assert.equal(q1(box, '.zu-ua-col--child .zu-ua-v').textContent, '—', kind + '/mainOnly 子 —');
    assert.ok(!box.querySelector('[data-zu-ua-bar]'),  kind + '/mainOnly 无轨道');
    assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  kind + '/mainOnly 无入口');
    assert.ok(!box.querySelector('.zu-ua-pop'),  kind + '/mainOnly 无浮层');
    assert.ok(q1(box, '.zu-ua-note', kind + '/mainOnly 注记保留').textContent.length > 0, '注记保留原因');
  }
});

test('D3 unconfirmed 与 confirmed 并存：confirmed 态注记含待确认量', () => {
  const sbx = makeSandbox();
  const c = mkCase('turn', 'partial');
  /* 链式 partial 形状（field-matrix §1：链内 partial 不带 reason 键；unconfirmed 为
   * anchor 轮冲突候选）——与 unconfirmed 并存的生产配对 */
  delete c.d.agentUsage.turn.reason;
  c.d.agentUsage.turn.unconfirmed = { requests: 2, total: 5400 };
  const { M, box } = buildHtml(sbx, c);
  assert.equal(M.state, 'confirmed', '三分区齐 + unconfirmed → confirmed');
  const note = q1(box, '.zu-ua-note', 'partial 注记在').textContent;
  assert.ok(note.indexOf(sbx.ctx.fmt(5400)) >= 0, '注记含待确认量（fmt 缩写形 ' + sbx.ctx.fmt(5400) + '）');
  assert.ok(note.indexOf('待确认') >= 0 || note.indexOf('归属') >= 0, '注记含待确认语义');
  assert.equal(q1(box, '.zu-ua-col--total .zu-ua-v').getAttribute('data-v'), '1230000000', '占比分母=已确认合计');
  assert.equal(dec(pctOf(box, 'main').textContent), '34.6%', '已确认占比按原始数');
});

test('D3 session 0/1/57 子：childrenCount 透传「N 个子会话」文案条件；口径不符沿用通用文案', () => {
  const mkN = (fixture, n, listLen) => {
    const sbx = makeSandbox();
    const c = mkCase('session', fixture);
    if (n !== null) c.d.agentUsage.session.childrenCount = n;
    if (listLen !== null) c.d.sub = { total: 805000000, list: Array.from({ length: listLen }, (_, i) => ({ sid: 'sub-' + i })) };
    const { M, box } = buildHtml(sbx, c);
    return { M, box };
  };
  {
    /* 0 子＝显式零分区（noChild 夹具，childrenCount=0）：compact 无组件。
     * normal 夹具子分区有量，仅改 childrenCount 不构成 compact。 */
    const { box } = mkN('noChild', null, null);
    assert.ok(!box.querySelector('.zu-ua-sum'),  '0 子 → compact 无组件');
    assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  '0 子无入口');
  }
  {
    const { M, box } = mkN('normal', 1, 1);
    const pop = q1(box, '.zu-ua-pop', '1 子浮层在');
    assert.ok(pop.textContent.indexOf('查看 1 个子会话') >= 0, 'd.sub.list.length===childCount → 「查看 1 个子会话」');
  }
  {
    const { M, box } = mkN('normal', 57, 57);
    assert.equal(M.childCount, 57, 'childrenCount 透传');
    const pop = q1(box, '.zu-ua-pop', '57 子浮层在');
    assert.ok(pop.textContent.indexOf('查看 57 个子会话') >= 0, '「查看 57 个子会话」');
  }
  {
    const { box } = mkN('normal', 57, 3);
    const pop = q1(box, '.zu-ua-pop', '口径不符浮层仍在');
    assert.ok(pop.textContent.indexOf('查看子代理面板') >= 0, '长度不符 → 通用「查看子代理面板」');
    assert.ok(pop.textContent.indexOf('查看 57 个子会话') < 0, '不冒称 57 个子会话');
  }
});

test('D3 连续渲染两帧（split→fallback、project→all）同一容器无上一帧残留节点', () => {
  const sbx = makeSandbox();
  const container = sbx.doc.createElement('div');
  const render = (html) => {
    container.innerHTML = '';
    for (const el of parseHtml(sbx.doc, html).slice()) container.appendChild(el);
  };
  // 帧 1：session split（带浮层）
  const f1 = buildHtml(sbx, mkCase('session', 'normal'));
  render(f1.html);
  assert.ok(container.querySelector('.zu-ua-sum') && container.querySelector('.zu-ua-pop'), '帧 1 split 组件在');
  // 帧 2：同容器切 fallback（legacy）——上一帧三列/浮层/按钮不得残留
  const f2 = buildHtml(sbx, mkCase('session', 'legacy'));
  render(f2.html);
  assert.ok(!container.querySelector('.zu-ua-sum'),  'fallback 帧无 .zu-ua-sum 残留');
  assert.ok(!container.querySelector('.zu-ua-pop'),  'fallback 帧无 .zu-ua-pop 残留');
  assert.ok(!container.querySelector('[data-zu-ua-toggle]'),  'fallback 帧无入口残留');
  // 帧 3：project split → 帧 4：all_projects fallback（哨兵值不跨帧）
  const f3 = buildHtml(sbx, mkCase('project', 'normal'));
  render(f3.html);
  assert.ok(container.querySelector('[data-zu-ua-bar="token"]'), 'project 帧 token 轨在');
  const f4 = buildHtml(sbx, mkCase('all_projects', 'legacy'));
  render(f4.html);
  assert.ok(!container.querySelector('[data-zu-ua-bar="token"]'),  'all 帧无上一帧 token 轨');
  assert.ok(!container.querySelector('.zu-ua-sum'),  'all 帧无 .zu-ua-sum 残留');
  assert.ok(f4.html.indexOf('1230000000') < 0, 'all fallback 帧不含 project 帧哨兵原值');
});

/* ==================== D4 ==================== */

test('D4 scope base.total≠combined.total → warning：注记「统计待核对」、无三列无入口；turn/session 同差值不触发', () => {
  for (const kind of ['today', 'project', 'all_projects']) {
    const sbx = makeSandbox();
    const c = mkCase(kind, 'normal');
    c.base.total = c.base.total + 1;   // 仅改同范围 base.total 的冲突注入
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'warning', kind + ' 合计与视图冲突 → warning');
    assert.ok(!box.querySelector('.zu-ua-sum'),  kind + ' warning 无三列');
    assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  kind + ' warning 无入口');
    const note = q1(box, '.zu-ua-note', kind + ' warning 注记在').textContent;
    assert.ok(note.indexOf('统计待核对') >= 0, kind + ' 注记含「统计待核对」');
  }
  for (const kind of ['turn', 'session']) {
    const sbx = makeSandbox();
    const c = mkCase(kind, 'normal');
    c.base.total = 999;   // turn/session 基础值本就可能只代表主，不与 combined 对账
    const { M } = buildUa(sbx, c);
    assert.equal(M.state, 'split', kind + ' base.total 差不触发 warning');
  }
});

test('D4 project cur/all 身份串不同；today 身份含本地日期；all_projects 数据源常量', () => {
  const sbx = makeSandbox();
  const pj = mkCase('project', 'normal');
  pj.base.directory = '/w/proj-a';
  pj.base.project_id = 'pid-1';
  const idCur = sbx.ctx.statUaIdentityOf('project', pj.base, pj.d);
  assert.equal(idCur, 'project|pid=pid-1|tab=cur', 'project cur 身份串');
  const all = mkCase('all_projects', 'normal');
  const idAll = sbx.ctx.statUaIdentityOf('all_projects', all.base, all.d);
  assert.equal(idAll, 'all|src=all_projects', 'all_projects 数据源常量身份');
  assert.notEqual(idCur, idAll, 'project cur/all 身份串不同');
  // all 快照走 all_projects 键：all Tab 的 project 视图（projTipScope=all）身份带 tab=all 且与 cur 不同
  sbx.ctx.projTipScope = 'all';
  const idAllTab = sbx.ctx.statUaIdentityOf('project', pj.base, pj.d);
  sbx.ctx.projTipScope = 'cur';
  assert.notEqual(idAllTab, idCur, '同 project 基座 tab 切换身份不同');
  // today：本地 YYYY-MM-DD
  const today = mkCase('today', 'normal');
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  const now = new Date();
  const day = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
  assert.equal(sbx.ctx.statUaIdentityOf('today', today.base, today.d), 'today|day=' + day, 'today 身份含本地日期');
});

/* ==================== D5 ==================== */

test('D5 畸形值矩阵：null/负/NaN/Infinity/缺键/缺分区/未知版本 → fallback 或 warning', () => {
  const WANT = { negativeChild: 'warning', mismatch: 'warning' };   // 其余全 fallback
  for (const kind of KINDS) {
    for (const name of DEGRADE_SCENARIOS) {
      const sbx = makeSandbox();
      const c = mkCase(kind, name);
      const { M, box, html } = buildHtml(sbx, c);
      const want = WANT[name] || 'fallback';
      assert.equal(M.state, want, kind + '/' + name + ' → ' + want);
      assert.ok(!box.querySelector('.zu-ua-sum'),  kind + '/' + name + ' 不出三列');
      assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  kind + '/' + name + ' 不出入口');
      assert.ok(!/NaN|Infinity/.test(html), kind + '/' + name + ' 无 NaN/Infinity 文本');
    }
    // NaN / Infinity 注入（子分区 total 非有限 → fallback；负 → warning）
    for (const [label, val, want] of [['NaN', NaN, 'fallback'], ['Infinity', Infinity, 'fallback'], ['-3', -3, 'warning']]) {
      const sbx = makeSandbox();
      const c = mkCase(kind, 'normal');
      const blk = SCOPE_KIND[kind] ? c.base.agentUsage.scope : c.d.agentUsage[kind];
      blk.children = part(0, 0, 0);
      blk.children.total = val;
      blk.combined = Object.assign({}, blk.combined, { total: 425000000 });
      const { M, box, html } = buildHtml(sbx, c);
      assert.equal(M.state, want, kind + '/子 total=' + label + ' → ' + want);
      assert.ok(!/NaN|Infinity/.test(html), kind + '/' + label + ' 无非有限文本');
      assert.ok(!box.querySelector('.zu-ua-col--child'),  kind + '/' + label + ' 不渲染三列');
    }
  }
});

test('D5 注入：HTML/引号串进 sid/anchor/模型名，身份与 title 全被转义、无新元素', () => {
  const sbx = makeSandbox();
  const c = mkCase('session', 'normal');
  const evil = '<img src=x onerror=alert(1)>"><script>1</script>';
  c.base.sid = evil;
  c.d.agentUsage.session.models = [{ model: evil, requests: 1, total: 1, cost_usd: 0 }];
  const { M, box, html } = buildHtml(sbx, c);
  assert.ok(!box.querySelector('img'),  '无 img 元素被解析出来');
  assert.ok(!box.querySelector('script'),  '无 script 元素');
  const ident = M.identity;
  assert.ok(ident.indexOf(evil) >= 0 || ident.length > 0, '身份串本身承载 sid 原文（不含显示文本）');
  assert.equal(q1(box, '.zu-ua-sum').getAttribute('data-zu-ident').indexOf('<'), -1, 'data-zu-ident 无裸 <');
  assert.ok(html.indexOf('<img') < 0 && html.indexOf('<script') < 0, 'html 无未转义注入串');
  assert.ok(!/NaN|Infinity/.test(html), '无 NaN/Infinity 文本');
});

test('D5 极值：子 1 Token、主为零、双零、无请求侧未报价 → compact、极大数 1e15 不溢出（title 原值）', () => {
  {
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase('turn', 'tiny'));
    assert.equal(M.state, 'split', '子 1 Token → split');
    assert.equal(q1(box, '.zu-ua-col--child .zu-ua-v').getAttribute('data-v'), '1', '子原值 1');
  }
  {
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase('turn', 'zeroRequestNoPrice'));
    assert.equal(M.state, 'compact', '无请求侧未报价 → compact');
    assert.ok(!box.querySelector('.zu-ua-sum'),  '无三列');
  }
  {
    const sbx = makeSandbox();
    const c = mkCase('session', 'normal');
    c.d.agentUsage.session.main.total = 1e15;
    c.d.agentUsage.session.main.input = 9e14;
    c.d.agentUsage.session.main.output = 1e14;
    c.d.agentUsage.session.combined.total = 1e15 + 805000000;
    c.d.agentUsage.session.combined.input = 9e14 + Math.floor(805000000 * 0.9);
    c.d.agentUsage.session.combined.output = 1e14 + 80500000;
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'split', '极大数守恒仍 split');
    const totalEl = q1(box, '.zu-ua-col--total .zu-ua-v', '1e15 合计值');
    assert.equal(totalEl.getAttribute('data-v'), String(1e15 + 805000000), 'data-v 原值不缩写');
    assert.ok(totalEl.getAttribute('title').indexOf(String(1e15 + 805000000)) >= 0, 'title 给全值');
    assert.notEqual(totalEl.textContent, String(1e15 + 805000000), '显示文本缩写不溢出');
    assert.ok(totalEl.textContent.length < String(1e15 + 805000000).length, '缩写短于原值');
  }
});

/* ==================== I1（静态子集） ==================== */

test('I1 静态钩子：toggle/aria-controls/id 对应、aria-expanded 初值、[hidden]、role=dialog、aria-label=detailTitle、关闭按钮', () => {
  const sbx = makeSandbox();
  const { M, box } = buildHtml(sbx, mkCase('session', 'normal'));
  const btn = q1(box, '[data-zu-ua-toggle="ua:session"]', '拆分按钮');
  const pop = q1(box, '[data-zu-ua-pop="ua:session"]', '浮层');
  assert.equal(btn.getAttribute('aria-controls'), 'zu-ua-pop-session', 'aria-controls 对应 id');
  assert.equal(pop.getAttribute('id'), 'zu-ua-pop-session', '浮层 id');
  assert.equal(btn.getAttribute('data-zu-ident'), M.identity, '按钮带身份');
  assert.equal(btn.getAttribute('aria-expanded'), 'false', 'aria-expanded 初值 false');
  assert.equal(pop.getAttribute('hidden'), '', '浮层默认 [hidden]');
  assert.equal(pop.getAttribute('role'), 'dialog', 'role=dialog');
  assert.equal(pop.getAttribute('aria-label'), M.detailTitle, 'aria-label=detailTitle');
  assert.ok(q1(box, '[data-zu-ua-close]', '关闭按钮在'), 'data-zu-ua-close 存在');
  assert.equal(pop.querySelector('.zu-ua-pop-t').textContent, M.detailTitle, '浮层标题=detailTitle');
  // 弹层表格行存在性与 token 底部轨
  assert.ok(pop.querySelector('[data-zu-ua-row="total"]'), 'Token 行');
  assert.ok(pop.querySelector('[data-zu-ua-row="input"]'), '输入行');
  assert.ok(pop.querySelector('[data-zu-ua-row="output"]'), '输出行');
  assert.ok(pop.querySelector('[data-zu-ua-row="cache_read"]'), '缓存读取行');
  assert.ok(pop.querySelector('[data-zu-ua-row="requests"]'), '请求行');
  assert.ok(pop.querySelector('[data-zu-ua-row="cost"]'), '估价行（cost 开）');
  assert.ok(pop.querySelector('[data-zu-ua-bar="pop-token"]') || pop.querySelector('[data-zu-ua-bar="token"]'),
    '弹层 token 底轨（pop-token 专名或 token 复名）');
});

test('I1 子会话入口与范围差异：session 桌面有 [data-zu-ua-subopen]，turn/today/project/all 无', () => {
  {
    const sbx = makeSandbox();
    const { box } = buildHtml(sbx, mkCase('session', 'normal'));
    assert.ok(q1(box, '[data-zu-ua-subopen]', 'session 桌面子会话入口'), 'session 有 subopen');
  }
  for (const kind of ['turn', 'today', 'project', 'all_projects']) {
    const sbx = makeSandbox();
    const { box } = buildHtml(sbx, mkCase(kind, 'normal'));
    assert.ok(!box.querySelector('[data-zu-ua-subopen]'),  kind + ' 无 subopen');
  }
});

test('I1 mobileMode：state=fallback、无 .zu-ua-sum、M.mobile/M.costOn 回显', () => {
  const sbx = makeSandbox();
  const c = mkCase('session', 'normal');
  const { M, box } = buildHtml(sbx, c, { cost: true, mobile: true });
  assert.equal(M.state, 'fallback', 'mobile → fallback');
  assert.equal(M.mobile, true, 'M.mobile 回显');
  assert.ok(!box.querySelector('.zu-ua-sum'),  'mobile 无三列组件');
  assert.ok(!box.querySelector('[data-zu-ua-toggle]'),  'mobile 无入口');
  assert.equal(sbx.ctx.statUaNoteHtml(M), '', 'mobile 注记为空');
});

test('I1 装配依赖在位：statActivityBuild 支持 skipRequests、insKvItem/turnVBkt/statCompBar/tpsBand/fxqIcon 可用', () => {
  const sbx = makeSandbox();
  const ctx = sbx.ctx;
  const c = mkCase('turn', 'normal');
  const view = ctx.statUaView(c.kind, c.base, c.d);
  const act = ctx.statActivityBuild(c.kind, view.v, { skipRequests: true });
  assert.ok(act && typeof act.itemsHtml === 'string', 'statActivityBuild 返回 itemsHtml');
  assert.ok(act.itemsHtml.indexOf('次请求') < 0, 'skipRequests 时无请求段');
  assert.ok(act.interval, 'statActivityBuild 返回 interval');
  const kv = ctx.insKvItem('K', '<b>1.2万</b>', 'sub');
  assert.ok(kv.indexOf('zu-ins-kvitem') > 0 && kv.indexOf('title=') > 0, 'insKvItem 产出带 title');
  assert.equal(ctx.turnVBkt('123456789012345'), ' zu-turn-l2', 'turnVBkt 长值分桶');
  assert.ok(ctx.statCompBar(1, 4, 'x').indexOf('width:25%') > 0, 'statCompBar 连续比例');
  assert.ok(ctx.tpsBand(85).cls === 'ok', 'tpsBand 档位');
  assert.ok(ctx.fxqIcon(null, '').indexOf('tip-fxq') > 0, 'fxqIcon 裸图标回退');
  assert.equal(ctx.ttEsc('<b>'), '&lt;b&gt;', 'ttEsc 转义');
  assert.equal(ctx.escAttr('a"b'), 'a&quot;b', 'escAttr 转义引号');
});

/* 导出内部装配供采集器/探针复用（node --test 执行不受影响） */
/* ---------- v922.2：J 终审 MINOR 回归（F-3 游离引用 / F-4 负价文案 / F-5 anchor 兜底） ---------- */
test('D2 负价（守恒但出现负值）：合计 —、待核对、文案归因「负值」而非「不一致」（J F-4）', () => {
  const sbx = makeSandbox();
  for (const kind of ['turn', 'session']) {
    const c = mkCase(kind, 'normal');
    const blk = c.d.agentUsage[kind];
    blk.main.cost_usd = -5; blk.children.cost_usd = 36; blk.combined.cost_usd = 31;
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'split', kind + ' Token 区不受牵连');
    assert.equal(M.fee.valid, false, '负价 → 费用对账无效');
    assert.equal(M.fee.total, null, '合计价置空');
    assert.equal(M.fee.conflict, true, 'conflict 标志');
    assert.ok(M.fee.conflictText.indexOf('负值') >= 0, '文案归因负值');
    assert.ok(M.fee.conflictText.indexOf('不一致') < 0, '不误报求和不符');
    assert.equal(M.fee.hasRatio, false, '无费用占比');
    assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'), '无费用条');
  }
});
test('D3 turn anchor 缺失（防御路径）以本轮基座 turn_id/ended 兜底：两轮身份不同（J F-5）', () => {
  const sbx = makeSandbox();
  const c1 = mkCase('turn', 'normal');
  c1.base.sid = 'sess-A'; c1.base.turn_id = 'lt-1'; c1.base.ended = T0 + 60000;
  delete c1.d.agentUsage.turn.anchor;
  const c2 = mkCase('turn', 'normal');
  c2.base.sid = 'sess-A'; c2.base.turn_id = 'lt-2'; c2.base.ended = T0 + 120000;
  delete c2.d.agentUsage.turn.anchor;
  const id1 = sbx.ctx.statUaIdentityOf('turn', c1.base, c1.d);
  const id2 = sbx.ctx.statUaIdentityOf('turn', c2.base, c2.d);
  assert.equal(id1, 'turn|sid=sess-A|anchor=lt-1:' + (T0 + 60000), '轮 1 以 lt 兜底');
  assert.equal(id2, 'turn|sid=sess-A|anchor=lt-2:' + (T0 + 120000), '轮 2 以 lt 兜底');
  assert.ok(id1 !== id2, '双轮身份不同（切轮关旧浮层）');
});
test('I 浮层随新内容消失时释放预置引用并清开启态（J F-3）', () => {
  const sbx = makeSandbox();
  sbx.ctx.tip = { querySelector: () => null };
  sbx.ctx.statScopeOpenKind = 'ua:turn';
  sbx.ctx.statPopOpenIdentity = 'turn|sid=a|anchor=';
  sbx.ctx.statPopPlaced = { stale: true };
  sbx.ctx.statPopReconcile();
  assert.equal(sbx.ctx.statPopPlaced, null, '游离引用已释放');
  assert.equal(sbx.ctx.statScopeOpenKind, '', '开启态已清');
  assert.equal(sbx.ctx.statPopOpenIdentity, '', '身份已清');
});

/* ==================== v922.3：收口审查（zcode-review-fix-merge 第一轮）回归 ==================== */
/* 处理器与提交函数切片：statInspectorActivate 与 tests/overlay-inspector-activate.test.cjs 同锚
 * （含 lastInspectorId 槽位与 statPopOpenIdentity 声明）；statScopeQSA/statScopeCommit 取到
 * statScopeToggleOf 之前。statScopeActivate（范围说明弹层）并入同一委托，本节桩放行。 */
const ACTIVATE = sliceOverlay('    var lastInspectorId = "", lastInspectorDownAt = 0;',
  '    /* ---------- v202 预估费用（USD 快照原值 × 快照 fx 汇率）----------');
const COMMIT = sliceOverlay('    function statScopeQSA(name) {', '    function statScopeToggleOf(e) {');
function loadActivate(sbx) {
  vm.runInContext(ACTIVATE, sbx.ctx, { filename: 'statb-activate.js' });
  vm.runInContext(COMMIT, sbx.ctx, { filename: 'statb-commit.js' });
  sbx.ctx.statScopeActivate = () => false;
  return sbx.ctx;
}
function mountTip(sbx, box) {   // 摘要 HTML 挂成 tip 根（委托与 querySelector 的宿主）
  const tip = sbx.doc.createElement('div');
  for (const el of Array.from(box.children)) tip.appendChild(el);
  sbx.ctx.tip = tip;
  return tip;
}
const ev = (type, target, extra) => Object.assign({ type, button: 0, target, stopPropagation() {}, preventDefault() {} }, extra || {});
function openUa(ctx, tip, kind) {
  const btn = q1(tip, '[data-zu-ua-toggle="ua:' + kind + '"]', '拆分按钮');
  const pop = q1(tip, '[data-zu-ua-pop="ua:' + kind + '"]', '拆分浮层');
  ctx.statPopPlaced = pop;                       // drawTip 尾已预置定位 → 打开零量测
  assert.equal(ctx.statScopeCommit(btn, false), true, '打开提交成功');
  assert.equal(pop.hidden, false, '浮层已展开');
  return { btn, pop, x: q1(pop, '[data-zu-ua-close]', '关闭按钮') };
}
const POP_HIDDEN = /<div class="zu-ua-pop"[^>]* hidden>/;

test('I 关闭按钮键盘可达：Enter/Space 的原生 click（无 pointerdown 前置）关层、aria-expanded=false、回焦触发钮并清状态', () => {
  const sbx = makeSandbox();
  const ctx = loadActivate(sbx);
  const { box } = buildHtml(sbx, mkCase('session', 'normal'));
  const tip = mountTip(sbx, box);
  const { btn, pop, x } = openUa(ctx, tip, 'session');
  x.focus();
  assert.equal(sbx.doc.activeElement, x, '关闭钮可聚焦');
  assert.equal(ctx.statInspectorActivate(ev('click', x)), true, '键盘 click 被认领');
  assert.equal(pop.hidden, true, '浮层已关（键盘路径不得是死键）');
  assert.equal(btn.getAttribute('aria-expanded'), 'false', 'aria-expanded 回落');
  assert.equal(sbx.doc.activeElement, btn, '焦点回到触发按钮');
  assert.equal(ctx.statScopeOpenKind, '', '开启态已清');
  assert.equal(ctx.statPopOpenIdentity, '', '身份已清');
});

test('I 关闭按钮真实鼠标：pointerdown 关层并记账，1s 内的 click 重放被吞不重复执行；非左键不关', () => {
  const sbx = makeSandbox();
  const ctx = loadActivate(sbx);
  const { box } = buildHtml(sbx, mkCase('session', 'normal'));
  const tip = mountTip(sbx, box);
  let o = openUa(ctx, tip, 'session');
  assert.equal(ctx.statInspectorActivate(ev('pointerdown', o.x)), true, 'pointerdown 认领');
  assert.equal(o.pop.hidden, true, 'pointerdown 即关层');
  assert.equal(o.btn.focusCount, 1, '回焦一次');
  assert.equal(ctx.statInspectorActivate(ev('click', o.x)), true, '紧随的 click 被认领');
  assert.equal(o.btn.focusCount, 1, '重放被吞：不重复执行关闭/回焦');
  assert.equal(ctx.statScopeOpenKind, '', '状态保持已清');
  o = openUa(ctx, tip, 'session');
  assert.equal(ctx.statInspectorActivate(ev('pointerdown', o.x, { button: 2 })), true, '右键认领');
  assert.equal(o.pop.hidden, false, '右键不关层');
  assert.equal(ctx.statScopeOpenKind, 'ua:session', '右键不改开启态');
});

test('I 身份门：开启态下同身份重渲染保持开启；换身份（换 sid／project cur↔all）重渲染即关层并清状态', () => {
  const sbx = makeSandbox();
  const ctx = loadActivate(sbx);
  const cA = mkCase('session', 'normal'); cA.base.sid = 'sid-A';
  const cB = mkCase('session', 'normal'); cB.base.sid = 'sid-B';
  const A = buildHtml(sbx, cA);
  const tip = mountTip(sbx, A.box);
  const { btn } = openUa(ctx, tip, 'session');
  assert.equal(ctx.statPopOpenIdentity, btn.getAttribute('data-zu-ident'), '打开时记录按钮身份');
  const again = buildHtml(sbx, cA);
  assert.ok(again.sum.indexOf('aria-expanded="true"') >= 0, '同身份重渲染保持开启');
  assert.ok(!POP_HIDDEN.test(again.sum), '同身份浮层不 hidden');
  assert.equal(ctx.statScopeOpenKind, 'ua:session', '同身份不清开启态');
  const switched = buildHtml(sbx, cB);
  assert.ok(switched.sum.indexOf('aria-expanded="false"') >= 0, '换身份重渲染关闭');
  assert.ok(POP_HIDDEN.test(switched.sum), '换身份浮层 hidden');
  assert.equal(ctx.statScopeOpenKind, '', '换身份清开启态');
  assert.equal(ctx.statPopOpenIdentity, '', '换身份清身份');
  // project cur↔all：kind 同、身份串 tab= 不同 → 同样关闭
  const P = buildHtml(sbx, mkCase('project', 'normal'));
  mountTip(sbx, P.box);
  openUa(ctx, sbx.ctx.tip, 'project');
  ctx.projTipScope = 'all';
  const Pall = buildHtml(sbx, mkCase('project', 'normal'));
  assert.ok(Pall.sum.indexOf('aria-expanded="false"') >= 0, '切 Tab 后重渲染关闭');
  assert.equal(ctx.statScopeOpenKind, '', '切 Tab 清开启态');
});

test('I statPopReconcile：ua: 开启中而新 DOM 的浮层 kind 不符 → 清开启态（kind 级兜底）；kind 相符保持并预置定位', () => {
  const sbx = makeSandbox();
  const ctx = loadActivate(sbx);
  const { box } = buildHtml(sbx, mkCase('today', 'normal'));
  mountTip(sbx, box);
  ctx.statScopeOpenKind = 'ua:session';
  ctx.statPopOpenIdentity = 'session|sid=x';
  ctx.statPopReconcile();
  assert.equal(ctx.statScopeOpenKind, '', 'kind 不符 → 清开启态');
  assert.equal(ctx.statPopOpenIdentity, '', '身份同清');
  ctx.statScopeOpenKind = 'ua:today';
  ctx.statPopOpenIdentity = 'today|day=2027-01-01';
  ctx.statPopReconcile();
  assert.equal(ctx.statScopeOpenKind, 'ua:today', 'kind 相符不清');
  assert.ok(ctx.statPopPlaced && ctx.statPopPlaced.getAttribute('data-zu-ua-pop') === 'ua:today', '预置定位指向浮层');
});

test('D5 子分区负值：守恒的负子值 → warning 且注记归因「负值」；不守恒的负子值注记同样归因「负值」', () => {
  for (const kind of ['turn', 'session']) {
    {
      const sbx = makeSandbox();
      const c = mkCase(kind, 'normal');
      const blk = c.d.agentUsage[kind];
      blk.children.total = -1;
      blk.combined.total = blk.main.total - 1;      // m + c === a：只能靠负值判定拦下
      const { M, box } = buildHtml(sbx, c);
      assert.equal(M.state, 'warning', kind + ' 守恒负值 → warning');
      assert.ok(M.note && M.note.text.indexOf('负值') >= 0, kind + ' 注记归因负值');
      assert.ok(!box.querySelector('.zu-ua-sum'), '不出三列');
    }
    {
      const sbx = makeSandbox();
      const { M } = buildHtml(sbx, mkCase(kind, 'negativeChild'));
      assert.equal(M.state, 'warning', kind + ' 不守恒负值 → warning');
      assert.ok(M.note && M.note.text.indexOf('负值') >= 0, kind + ' 注记归因负值而非「不一致」');
    }
  }
});

test('D2 费用对账按 8 位精度：两侧之和与合计差 1e-6 仍判不一致（合计 —、待核对、归因「不一致」）；0.1+0.2=0.3 判有效', () => {
  const sbx = makeSandbox();
  const c = mkCase('turn', 'normal');
  const blk = c.d.agentUsage.turn;
  blk.main.cost_usd = 0.1; blk.children.cost_usd = 0.2;
  blk.combined.cost_usd = 0.3 + 1e-6;
  let r = buildHtml(sbx, c);
  assert.equal(r.M.fee.valid, false, '亚分差 → 无效');
  assert.equal(r.M.fee.total, null, '合计价 —');
  assert.equal(r.M.fee.conflict, true, 'conflict 标志');
  assert.ok(r.M.fee.conflictText.indexOf('不一致') >= 0 && r.M.fee.conflictText.indexOf('负值') < 0, '归因「不一致」');
  assert.ok(q1(r.box, '.zu-ua-col--total .zu-ua-fee').textContent.indexOf('待核对') >= 0, '合计格待核对');
  blk.combined.cost_usd = 0.3;
  r = buildHtml(sbx, c);
  assert.equal(r.M.fee.valid, true, '8 位内相等 → 有效（浮点 0.30000000000000004 不误判）');
  assert.equal(r.M.fee.total, 0.3, '合计价照显');
  assert.equal(r.M.fee.hasRatio, true, '费用占比可用');
});

test('D1 占比阈值与补数：0.04%→<0.1/>99.9、0.05%→0.1/99.9、0.2%→0.2/99.8；12.25%→12.3/87.7（子取补数，不独立舍入）', () => {
  for (const [mTotal, pct, mt, ct] of [[400, '0.040', '<0.1%', '>99.9%'], [500, '0.050', '0.1%', '99.9%'], [2000, '0.200', '0.2%', '99.8%']]) {
    const sbx = makeSandbox();
    const c = mkCase('turn', 'normal');
    const a = 1000000;
    const blk = c.d.agentUsage.turn;
    blk.main = { total: mTotal, requests: 1, input: Math.floor(mTotal * 0.9), output: mTotal - Math.floor(mTotal * 0.9), cache_read: 0, cost_usd: 0 };
    const cT = a - mTotal;
    blk.children = { total: cT, requests: 1, input: Math.floor(cT * 0.9), output: cT - Math.floor(cT * 0.9), cache_read: 0, cost_usd: 0 };
    blk.combined = { total: a, requests: 2, input: blk.main.input + blk.children.input, output: blk.main.output + blk.children.output, cache_read: 0, cost_usd: 0 };
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'split', mTotal + '/1e6 → split');
    assert.equal(M.token.mainPctText, mt, mTotal + ' 主占比文案');
    assert.equal(M.token.childPctText, ct, mTotal + ' 子占比文案');
    assert.equal(q1(box, '[data-zu-ua-bar="token"]').getAttribute('data-main-pct'), pct, '轨道 data-main-pct 真实比例');
    assert.equal(dec(pctOf(box, 'main').textContent), mt, '主列头文案');
    assert.equal(dec(pctOf(box, 'child').textContent), ct, '子列头文案');
  }
  const sbx = makeSandbox();
  const c = mkCase('turn', 'normal');
  const blk = c.d.agentUsage.turn;
  blk.main = { total: 49, requests: 1, input: 40, output: 9, cache_read: 0, cost_usd: 0 };
  blk.children = { total: 351, requests: 1, input: 300, output: 51, cache_read: 0, cost_usd: 0 };
  blk.combined = { total: 400, requests: 2, input: 340, output: 60, cache_read: 0, cost_usd: 0 };
  const { M } = buildHtml(sbx, c);
  assert.equal(M.token.mainPctText, '12.3%', '主 12.25% → 12.3%');
  assert.equal(M.token.childPctText, '87.7%', '子取补数 87.7%（独立舍入会得 87.8%，两项和为 100.1%）');
});

test('D3 partial 仅 main 且带 combined（children 缺）→ fallback＋partial 注记，不是 incomplete', () => {
  for (const kind of ['turn', 'session']) {
    const sbx = makeSandbox();
    const c = mkCase(kind, 'mainOnly');
    c.d.agentUsage[kind].combined = part(1230000000, 6243, 100);
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'fallback', kind + ' 形状残缺 → fallback');
    assert.equal(M.note && M.note.type, 'partial', 'partial 注记保留');
    assert.ok(!box.querySelector('.zu-ua-sum'), '不出三列');
    assert.ok(!box.querySelector('[data-zu-ua-toggle]'), '不出入口');
  }
});

test('D1 费用占比行与费用轨只在费用比例可靠时出现：缺价／总价为零／badPrice 不出 cost_pct 行', () => {
  for (const name of ['missingMainPrice', 'missingChildPrice', 'free', 'badPrice']) {
    const sbx = makeSandbox();
    const { M, box } = buildHtml(sbx, mkCase('turn', name));
    assert.equal(M.fee.on, true, name + ' 估价开');
    assert.equal(M.fee.hasRatio, false, name + ' 无费用比例');
    assert.ok(!box.querySelector('[data-zu-ua-row="cost_pct"]'), name + ' 无费用占比行');
    assert.ok(!box.querySelector('[data-zu-ua-barrow="fee"]'), name + ' 无费用轨');
  }
  const sbx = makeSandbox();
  const { box } = buildHtml(sbx, mkCase('turn', 'normal'));
  assert.ok(q1(box, '[data-zu-ua-row="cost_pct"]'), 'normal 有费用占比行');
});

test('D3 partial＋坏价：confirmed 不变，注记同时含 partial 文案与「预估费用待核对」，合计格待核对', () => {
  for (const kind of ['turn', 'session']) {
    const sbx = makeSandbox();
    const c = mkCase(kind, 'partial');
    c.d.agentUsage[kind].combined.cost_usd += 1;
    const { M, box } = buildHtml(sbx, c);
    assert.equal(M.state, 'confirmed', kind + ' 坏价不牵联 Token 区');
    assert.equal(M.note && M.note.type, 'partial', '注记类型保留 partial');
    assert.ok(M.note.text.indexOf('部分') >= 0, '含 partial 文案');
    assert.ok(M.note.text.indexOf('预估费用待核对') >= 0, '含坏价注记（不被 partial 注记覆盖）');
    assert.equal(M.fee.valid, false, '费用对账无效');
    assert.equal(M.fee.total, null, '合计价 —');
    assert.ok(q1(box, '.zu-ua-fee-warn'), '合计格待核对小字');
    const note = sbx.ctx.statUaNoteHtml(M);
    assert.ok(note.indexOf('部分') >= 0 && note.indexOf('待核对') >= 0, '注记 HTML 同含两段');
  }
});

test('D3 partial 不守恒／负值 → warning「统计待核对」并保留 partial 原因（规格 §12.1 行 3\'\' 修正）', () => {
  for (const kind of ['turn', 'session']) {
    {
      const sbx = makeSandbox();
      const c = mkCase(kind, 'partial');
      c.d.agentUsage[kind].combined.total += 1;
      const { M, box } = buildHtml(sbx, c);
      assert.equal(M.state, 'warning', kind + ' partial 不守恒 → warning');
      assert.equal(M.note.type, 'conflict');
      assert.ok(M.note.text.indexOf('统计待核对') >= 0 && M.note.text.indexOf('部分') >= 0, '待核对＋partial 原因');
      assert.ok(!box.querySelector('.zu-ua-sum'), '不出三列');
    }
    {
      const sbx = makeSandbox();
      const c = mkCase(kind, 'partial');
      c.d.agentUsage[kind].children.total = -5;
      const { M } = buildHtml(sbx, c);
      assert.equal(M.state, 'warning', kind + ' partial 负值 → warning');
      assert.ok(M.note.text.indexOf('统计待核对') >= 0, '负值同样标待核对');
    }
  }
});

module.exports = { mkCase, EXPECT_STATE, makeSandbox, buildUa, buildHtml, KINDS, SCOPE_KIND, rowsOf };
