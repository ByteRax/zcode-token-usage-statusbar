'use strict';
/* RaxBox Performance 2.0 · HUD V4 核心投影与浮层内容的切片测试（specs/raxbox-performance.md §7–§8）。
 * 载入 05-perf-hud-core.js / 05-perf-hud-ui.js 两分片 + 00 的 Token／图标注册表、转义层 + 02 的十档色表 + 07 的
 * 真实格式器（zuSpTime／zuSpNum／fmt: fmtOf(c)／countFmt，实例侧 zuHudInput 用的就是这四个），
 * 在 VM 里直测「证据 → 状态 → 模型 → HTML」的确定性投影，以及偏好三态、采样环、报错跟踪、
 * 请求级明细的缓存与回包分类。交互（悬停、固定、键盘、就地刷新的节点身份）在
 * tests/overlay-hud-browser.test.cjs 的真实 Chromium 里验。 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const bands = sliceOverlay('  var TPS_BANDS = [', '  /* tooltip 颜色对照图例');
const registry = readOverlayPart('00-ui-a-tokens-and-icons.js');
const formatters = readOverlayPart('00-ui-c-formatters.js');   // zuEsc（05-perf-hud-ui 的出口转义同源）
const palette = sliceOverlay('  var SPD3_PALETTE = [', '  /* 模型条目的稳定身份键');        // V3 模型身份色（HUD V4.1 的数据点直接复用）
const core = readOverlayPart('05-perf-hud-core.js');
const ui = readOverlayPart('05-perf-hud-ui.js');
const cnUnits = sliceOverlay('  function cnUnits() {', '  function ls(k, d)');
const fmtA = sliceOverlay('    function fmt(n, count) {', '    function sec(ms)');               // fmt: fmtOf(c) / countFmt / cnUnit
const fmtB = sliceOverlay('    function zuSpPad(n)', '    /* 展示模型：{label, value, unit}');   // zuSpPad / zuSpTime / zuSpNum

function makeCtx(opts = {}) {
  const storage = Object.assign({ 'zusage3.hudMode': '"v4"' }, opts.ls || {});
  const requests = [];
  const ctx = vm.createContext({
    L: (zh, en) => (opts.lang || 'zh') === 'en' ? en : zh,
    state: { lang: opts.lang || 'zh', cnNum: !!opts.cnNum },
    Math, JSON, isFinite, parseInt, parseFloat, Object, Array, String, Number, Date,
    localStorage: { getItem: k => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); } },
    pluginRequest: (action, extra, done) => { const id = 'req-' + (requests.length + 1); requests.push({ id, action, extra, done }); return id; },
    requests,
  });
  vm.runInContext(bands + '\n' + palette + '\n' + registry + '\n' + formatters + '\n' + cnUnits + '\n' + fmtA + '\n' + fmtB + '\n' + core + '\n' + ui, ctx);
  return ctx;
}
const plain = x => JSON.parse(JSON.stringify(x));
const NOW = 1766000000000;
function liveInput(extra) {
  return Object.assign({ now: NOW, live: true, hasData: true, speedView: null, stats: null, sess: {}, lt: {},
    subSlots: {}, subList: [], runningSubagents: 0, errCount: 0, enrich: { state: 'none', reason: '', data: null }, fmt: {} }, extra || {});
}
function enrichOf(samples, extra) {
  return { state: 'ready', reason: '', data: Object.assign({ session_id: 's', latest_request: samples.length ? samples[samples.length - 1] : null,
    trend: { n: samples.length, comparable: samples.length >= 2, group: { provider_id: 'p', model_id: 'M', window_from: 'first_token', source: 'main' }, samples },
    turn: null, baseline: null, tools: null, session: { requests: samples.length, turns: 1 } }, extra || {}) };
}
const sample = (id, at, tps, more) => Object.assign({ id, at, tps, ttft_ms: 1000, gen_ms: 5000, output_tokens: 500 }, more || {});
const fmtOf = c => ({ time: c.zuSpTime, num: c.zuSpNum, tok: c.fmt, count: c.countFmt });   // 与 07 zuHudInput 的 fmt: fmtOf(c) 同一组

test('偏好三态：只有逐字等于 JSON 的 "v4" 才启用 HUD；缺键、损坏、裸 v4 一律经典；采样只有字面量 false 才关', () => {
  const c = makeCtx();
  for (const raw of [undefined, null, '', 'v4', '"V4"', '{"mode":"v4"}', '"classic"', 'broken']) assert.equal(c.zuHudReadMode(raw), 'classic', String(raw));
  assert.equal(c.zuHudReadMode('"v4"'), 'v4');
  assert.equal(c.zuHudReadLive(undefined), true);
  assert.equal(c.zuHudReadLive('false'), false);
  for (const raw of ['0', 'true', '"false"', 'no']) assert.equal(c.zuHudReadLive(raw), true, raw);
  // 缺键的经典用户：zuHudOn 为假（老用户默认不变），显式写 "v4" 后才为真，写回经典后再次为假
  const d = makeCtx({ ls: { 'zusage3.hudMode': '' } });
  assert.equal(d.zuHudOn(), false);
  assert.equal(d.zuHudSetMode('v4'), 'v4');
  assert.equal(d.zuHudOn(), true);
  assert.equal(d.localStorage.getItem('zusage3.hudMode'), '"v4"');
  assert.equal(d.zuHudSetMode('anything'), 'classic');
  assert.equal(d.zuHudOn(), false);
  assert.equal(d.localStorage.getItem('zusage3.hudMode'), '"classic"');
  assert.equal(d.zuHudLiveOn(), true);
  d.zuHudSetLive(false);
  assert.equal(d.zuHudLiveOn(), false);
  assert.equal(d.localStorage.getItem('zusage3.hudLive'), 'false');
});

test('状态机只认证据：思考要有推理行，重试要本轮见过报错又续跑，无数据才是空', () => {
  const c = makeCtx();
  const decide = extra => c.zuHudDecide(liveInput(extra));                    // 无 tracker 状态
  const running = extra => decide(Object.assign({ stats: { complete: false } }, extra));   // 轮在跑
  assert.equal(running({ stale: true }), 'stale');
  assert.equal(running({ banner: { code: '1302' } }), 'fail', '横幅在场优先记失败');
  assert.equal(c.zuHudDecide(liveInput({ live: false, hasData: false })), 'empty');
  assert.equal(c.zuHudDecide(liveInput({ live: false, stats: { complete: false }, hasData: false })), 'empty', 'live 为假时轮在跑也不算实时');
  assert.equal(decide({}), 'idle', '没有实时链、有数据 = 最近完成');
  assert.equal(running({}), 'wait', '轮在跑、没有任何更细的证据 = 等待');
  assert.equal(running({ errCount: 1 }), 'retry', '本轮见过报错、现在又在跑 = 重试');
  assert.equal(c.zuHudDecide(liveInput({ errCount: 1, stats: { complete: true, state: 'completedSuccess' } })), 'idle', '报错后轮已正常结束 = 最近完成');
  assert.equal(running({ speedView: { kind: 'subagent' } }), 'agent');
  assert.equal(running({ runningSubagents: 2 }), 'agent');
  assert.equal(running({ errCount: 1, speedView: { kind: 'tool' } }), 'retry', '重试的证据强于工具态');
  assert.equal(running({ errCount: 1, stats: { complete: false, phase: 'thinking' }, hasReasoning: true }), 'retry', '重试的证据强于思考态');
  assert.equal(running({ errCount: 1, runningSubagents: 2 }), 'retry', '重试的证据强于子代理态');
  for (const kind of ['tool', 'toolgroup', 'skill']) assert.equal(running({ speedView: { kind } }), kind);
  // 合成的「思考中」（08 在轮头还没到时合成，没有 kinds）不是证据
  assert.equal(running({ stats: { complete: false, phase: 'thinking' } }), 'wait');
  assert.equal(running({ stats: { complete: false, phase: 'thinking', kinds: ['turnHeader', 'assistantText'] } }), 'wait', '最后活动行不是推理行');
  assert.equal(running({ stats: { complete: false, phase: 'thinking', kinds: ['turnHeader', 'reasoning'] } }), 'think');
  assert.equal(running({ stats: { complete: false, phase: 'thinking' }, hasReasoning: true }), 'think', '实例侧已判定有推理行：不再要求 kinds');
  assert.equal(running({ stats: { complete: false, phase: 'thinking', kinds: ['turnHeader', 'reasoning'] }, hasReasoning: false }), 'wait', '实例侧明确判定没有推理行时以实例侧为准');
  assert.equal(running({ speedView: { kind: 'estimate' } }), 'generate');
  assert.equal(running({ speedView: { kind: 'thinking' } }), 'wait', '没有字符流不等于思考');
  assert.equal(running({ stats: { complete: false, phase: 'streaming', kinds: ['turnHeader', 'reasoning'] } }), 'wait', '只有推理行、没有 thinking 相位：不判思考');
  const done = state => ({ live: true, stats: { complete: true, state } });
  assert.equal(c.zuHudDecide(liveInput(done('completedInterrupted'))), 'cancel');
  assert.equal(c.zuHudDecide(liveInput(done('failed'))), 'fail');
  assert.equal(c.zuHudDecide(liveInput(done('completedSuccess'))), 'idle');
});

test('报错横幅跟踪：出现计一次，消失记「已解除」，同轮持续，换轮清零；错误码只认 1302 为限流', () => {
  const c = makeCtx();
  assert.equal(c.zuHudErrorClass('1302'), 'rate_limited');
  for (const code of ['1301', '500', '', undefined, 'constructor']) assert.equal(c.zuHudErrorClass(code), 'unknown', String(code));
  const hud = c.zuHudState();
  c.zuHudErrorTrack(hud, null, 't1');
  assert.equal(hud.errCount, 0);
  c.zuHudErrorTrack(hud, { code: '1302', cls: 'rate_limited' }, 't1');
  assert.deepEqual(plain([hud.errCount, hud.errOn, hud.errCode, hud.errCls]), [1, true, '1302', 'rate_limited']);
  c.zuHudErrorTrack(hud, { code: '1302', cls: 'rate_limited' }, 't1');
  assert.equal(hud.errCount, 1, '横幅持续在场不重复计数');
  c.zuHudErrorTrack(hud, null, 't1');
  assert.deepEqual(plain([hud.errCount, hud.errOn]), [1, false]);
  c.zuHudErrorTrack(hud, { code: '500', cls: 'unknown' }, 't1');
  assert.equal(hud.errCount, 2, '同一轮里第二次报错');
  assert.deepEqual(plain([hud.errCode, hud.errCls]), ['500', 'unknown'], '类别跟着这次的错误码走，不沿用上一次');
  c.zuHudErrorTrack(hud, null, 't1');
  assert.deepEqual(plain([hud.errCount, hud.errOn, hud.errCode, hud.errCls]), [2, false, '500', 'unknown'], '解除后保留最后一次的错误信息');
  c.zuHudErrorTrack(hud, null, 't2');
  assert.deepEqual(plain([hud.errCount, hud.errOn, hud.errCode, hud.errTurn]), [0, false, '', 't2'], '换轮清零');
});

test('采样环：只记有限非负估值，点间隔不小于 500ms，窗口 120 秒、总量 240 点有界', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  assert.equal(c.zuHudRingPush(hud, NOW, NaN), false);
  assert.equal(c.zuHudRingPush(hud, NOW, -1), false);
  assert.equal(c.zuHudRingPush(hud, NOW, '12'), false);
  assert.equal(c.zuHudRingPush(hud, NOW, 120), true);
  assert.equal(c.zuHudRingPush(hud, NOW + 400, 130), false, '2Hz：400ms 内不记点');
  assert.equal(c.zuHudRingPush(hud, NOW + 500, 130), true);
  // 130 秒 × 2Hz = 260 个点，窗口外与超上限的都丢
  for (let i = 0; i < 260; i++) c.zuHudRingPush(hud, NOW + 1000 + i * 500, 100 + i);
  assert.equal(hud.ring.t.length, 240);
  assert.equal(hud.ring.t[0], NOW + 1000 + 20 * 500, '总量封顶 240：最早 22 个点（前 2 个 + 循环前 20 个）已丢弃');
  assert.equal(hud.ring.v[hud.ring.v.length - 1], 359);
  const s = c.zuHudRingSeries(hud, NOW + 1000 + 259 * 500, 30000);
  assert.equal(s.n, 61, '30 秒窗 × 2Hz（两端都在窗内）');
  assert.equal(s.pts[0].x, 0);
  assert.equal(s.pts[s.pts.length - 1].x, 1);
  assert.equal(s.span, 30000);
  assert.equal(s.max, 359);
  assert.equal(s.min, 299);
  // 窗口外的点不再出现在序列里：再过 31 秒只剩新点
  assert.equal(c.zuHudRingSeries(hud, NOW + 1000 + 259 * 500 + 31000, 30000).n, 0);
  // 低频采样（1 点/秒）：远没到 240 点上限，但 120 秒窗口外的点照样丢
  const hud3 = c.zuHudState();
  for (let i = 0; i < 200; i++) c.zuHudRingPush(hud3, NOW + i * 1000, 1);
  assert.equal(hud3.ring.t.length, 121, '200 个点只剩窗口内的 121 个（两端都算）');
  assert.equal(hud3.ring.t[0], NOW + 79 * 1000);
  // 窗口之前还留着一个旧点（比如工具跑了一阵之后又开始生成）：只画窗口内的点，横轴按窗内的已采跨度铺
  const hud4 = c.zuHudState();
  c.zuHudRingPush(hud4, NOW - 40000, 10); c.zuHudRingPush(hud4, NOW - 5000, 20); c.zuHudRingPush(hud4, NOW - 3000, 30);
  const s4 = c.zuHudRingSeries(hud4, NOW, 30000);
  assert.equal(s4.n, 2, '40 秒前的点在 30 秒窗口外，不画');
  assert.equal(s4.span, 10000, '窗内只采了 3 秒：横轴按最短 10 秒铺');
  assert.deepEqual(plain(s4.pts.map(p => [Math.round(p.x * 100) / 100, p.y])), [[0.5, 20], [0.7, 30]]);
  assert.deepEqual(plain([s4.min, s4.max]), [20, 30], '值域也只算窗内的点');
  // 刚开始采：横轴按已采跨度铺满，但不短于 10 秒
  const hud2 = c.zuHudState();
  c.zuHudRingPush(hud2, NOW, 10); c.zuHudRingPush(hud2, NOW + 2000, 20);
  const s2 = c.zuHudRingSeries(hud2, NOW + 2100, 30000);
  assert.equal(s2.span, 10000);
  assert.equal(c.zuHudRingSeries(hud2, NOW + 2100, 30000).n, 2);
  assert.equal(c.zuHudRingSeries(null, NOW, 30000).n, 0);
  c.zuHudRingClear(hud2);
  assert.equal(hud2.ring.t.length, 0);
});

test('最近完成（旧信封回退到同组 trend）：主值、三项指标出自同一条请求；基准只配给最近一条；耗时构成按互斥分桶', () => {
  const c = makeCtx();
  const samples = [sample('a', NOW - 50000, 100), sample('b', NOW - 40000, 150), sample('c', NOW - 30000, 300), sample('d', NOW - 20000, 160),
    sample('e', NOW - 10000, 122, { ttft_ms: 900, gen_ms: 4100, output_tokens: 500 })];
  const base = { ttft_ms: { p50: 2000, p90: 8000, n: 80 }, tps: { p50: 150, n: 80 } };
  const m = c.zuHudModel(liveInput({
    live: false, sess: { avg_tps: 116.5 }, lt: { tps: 122 }, fmt: fmtOf(c),
    enrich: enrichOf(samples, {
      latest_request: Object.assign({}, samples[4], { status: 'completed', retry_count: 2 }),
      turn: { wall_ms: 15000, composition: { generation: 5000, waiting: 1000, tool: 3000, other: 2000, overlap: 3000, unknown: 1000 }, coverage: { partial: false } },
      baseline: base }),
  }));
  assert.equal(m.state, 'idle');
  assert.equal(m.hero, '122.0');
  assert.equal(m.bandCls, 'ok', '122 t/s 落 70–150 档，类名与条面同源');
  assert.match(m.cap, /^流畅 · 70–150 t\/s$/);
  assert.equal(m.cap2, '会话均速 116.5 t/s', '轮均速留在经典卡，HUD 的辅值只有会话均速');
  assert.deepEqual(plain(m.metrics.map(x => x.value)), ['0.9s', '4.1s', '500'], '首字延迟、生成耗时、有效输出与主值同一条请求；两项时长同一格式（一分钟内一位小数）');
  assert.equal(m.chart.mode, 'trend');
  assert.equal(m.chart.n, 5);
  assert.deepEqual(plain(m.chart.pts.map(p => p.y)), [100, 150, 300, 160, 122]);
  assert.equal(m.chart.src, 'trend', '信封里没有 requests 时回退到同组 trend');
  // 同模型基准（信封顶层 baseline 是「到现在」的，旧信封只能配给最近一条）：(122−150)/150
  assert.equal(m.sideV, '↓18.7%');
  assert.equal(m.sideL, '较同模型中位速度');
  assert.equal(m.sideTone, '');
  const mix = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), sess: { avg_tps: 116.5, last: { tps: 300 } },
    enrich: enrichOf([sample('a', NOW - 50000, 100), sample('b', NOW - 40000, 150), sample('c', NOW - 30000, 300), sample('d', NOW - 20000, 160),
      sample('e', NOW - 10000, 122, { ttft_ms: 900, gen_ms: 4100, output_tokens: 500 })]) }));
  assert.equal(mix.hero, '122.0', '有请求级数据时主值取最近一次有效请求，不取统计帧的 300');
  assert.equal(mix.bandCls, 'ok', '分档跟着主值走');
  assert.match(mix.cap, /^流畅 · 70–150 t\/s$/);
  assert.equal(mix.sideV, '基准建立中', '信封没给基准：如实说在建立，不给百分比');
  assert.equal(mix.sideL, '同模型样本不足');
  assert.equal(mix.sideTone, 'dim');
  const near = tps => c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 50000, 100), sample('b', NOW - 40000, 150), sample('c', NOW - 30000, 160), sample('d', NOW - 20000, 300),
    sample('e', NOW - 10000, tps)], { baseline: { tps: { p50: 150, n: 80 } } }) }));
  assert.equal(near(150.08).sideV, '↑0.1%', '偏差 0.05% 起就给箭头和百分比');
  assert.equal(near(150.04).sideV, '持平', '偏差不足 0.05%（四舍五入是 0.0%）算持平：基准是够的，不能说成「样本不足」');
  assert.equal(near(150.04).sideL, '较同模型中位速度');
  assert.equal(near(150.04).sideTone, 'dim', '持平不是快慢提示，用弱化色');
  assert.equal(near(150).sideV, '持平', '与中位速度完全相同');
  const zeroBase = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 5000, 100)],
    { baseline: { tps: { p50: 0, n: 80 } } }) }));
  assert.equal(zeroBase.sideV, '基准建立中', '基准中位为 0 不算百分比（不出现 Infinity）');
  const zeroHero = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 50000, 100), sample('b', NOW - 40000, 150), sample('c', NOW - 30000, 160), sample('d', NOW - 20000, 300),
    sample('e', NOW - 10000, 0)]) }));
  assert.equal(zeroHero.hero, '—');
  assert.equal(zeroHero.sideV, '', '主值无效就不谈基准');
  assert.equal(m.line2, 'M', '模型行只写模型名（「最近一次请求」的意思由状态标签与右侧的「请求 N/M」表达）');
  assert.match(m.note, /2 次重试/);
  assert.equal(m.body.kind, 'segment');
  assert.deepEqual(plain(m.body.segments.map(x => [x.label, x.ms, x.color])),
    [['生成', 5000, 'success'], ['等待', 1000, 'warning'], ['工具', 3000, 'purple'], ['重叠', 3000, 'info'], ['其他与未知', 3000, 'faint']], '之和＝墙钟 15s');
  assert.deepEqual(plain(m.body.segments.map(x => x.text)), ['5.0s', '1.0s', '3.0s', '3.0s', '3.0s'], '一分钟内的时长保留一位小数（与首字延迟同一格式）');
  assert.equal(m.body.wallText, '15.0s');
  assert.equal(m.body.partial, false);
  assert.equal(m.scope, 'turn', '默认看所属轮次');
  assert.match(m.time, /^\d{2}:\d{2} · 请求 5\/5$/, '右上角：最近一次有效请求的钟点 · 请求 N/M');
  const solo = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 5000, 100), sample('b', NOW - 4000, 110)],
    { turn: { wall_ms: 5000, composition: { generation: 5000, waiting: 0, tool: 0, overlap: 0, other: 0, unknown: 0 }, coverage: { partial: false } } }) }));
  assert.deepEqual(plain(solo.body.segments.map(x => x.label)), ['生成'], '值为 0 的段不画');
  assert.equal(solo.body.wallText, '5.0s');
});

test('最近完成的降级与诚实边界：没有性能域时主值取统计帧的最近有效请求、三项指标留「—」；最近一次不可评时写明', () => {
  const c = makeCtx();
  const deg = c.zuHudModel(liveInput({ live: false, speedView: null, stats: null, enrich: { state: 'unavailable', reason: 'unknown_action', data: null },
    sess: { avg_tps: 116.5, last: { tps: 122, model: 'Model-Fast', endedAt: NOW - 1000 } }, lt: { tps: 122 }, fmt: fmtOf(c) }));
  assert.equal(deg.state, 'idle');
  assert.equal(deg.hero, '122.0');
  assert.deepEqual(plain(deg.metrics.map(x => x.value)), ['—', '—', '—'], '拿不到请求级数据就不编');
  assert.equal(deg.chart.mode, 'none');
  assert.match(deg.body.text, /完全退出并重启 ZCode/);
  assert.equal(deg.note, '');
  assert.equal(deg.time, '', '没有请求级数据就不写「请求 N/M」');
  assert.equal(deg.center, false, '实例侧没说设置中心可用（centerAvail 缺省）就不放「性能洞察」入口');
  assert.equal(c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), centerAvail: true })).center, true, '实例侧说可用才放');
  const none = c.zuHudModel(liveInput({ live: false, enrich: enrichOf([]), sess: {}, fmt: fmtOf(c) }));
  assert.equal(none.hero, '—', '没有任何有效请求时不显示 0');
  assert.equal(none.bandCls, '', '没有速度就没有档位类');
  assert.equal(none.unit, '');
  // 统计帧的最近读数：模型行只写模型名，右侧没有「请求 N/M」、三项指标留「—」、身体说明在读请求级明细——不冒充请求级
  const frameOnly = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([]),
    sess: { avg_tps: 116.5, last: { tps: 122, model: 'Model-Fast' } } }));
  assert.equal(frameOnly.line2, 'Model-Fast');
  assert.equal(frameOnly.hero, '122.0');
  assert.equal(frameOnly.time, '');
  assert.equal(frameOnly.chart.mode, 'none');
  assert.equal(frameOnly.chart.cap, '暂无生成速度记录');
  assert.equal(frameOnly.note, '', '没有请求级数据，就不说「显示的是上一次有效请求」');
  assert.deepEqual(plain(frameOnly.metrics.map(x => x.value)), ['—', '—', '—']);
  assert.match(frameOnly.body.text, /还没有有效的请求，暂无耗时构成/, '耗时构成同样如实说没有');
  const lagFrame = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 5000, 100)], { latest_request: { id: 'y', status: 'cancelled', retry_count: 0 } }),
    sess: { last: { tps: 300 } } }));
  assert.equal(lagFrame.line2, 'M', '有样本时主值取样本的模型');
  assert.equal(lagFrame.hero, '100.0', '主值不取统计帧的 300');
  assert.equal(lagFrame.time, c.zuHudStamp(NOW - 5000, NOW) + ' · 请求 1/1', '单点也是真实的一个请求：请求 1/1');
  assert.equal(none.state, 'idle', '统计帧没有速度但性能域回了信封：仍有会话数据，不算空');
  assert.match(none.cap, /没有有效生成窗口|暂无有效请求/);
  // 最近一次请求不可评：主值显示上一次有效请求并写明
  const lag = c.zuHudModel(liveInput({ live: false, enrich: enrichOf([sample('x', NOW - 5000, 200, { ttft_ms: 1200, gen_ms: 5000, output_tokens: 500 })],
    { latest_request: { id: 'y', status: 'cancelled', retry_count: 1 } }), fmt: fmtOf(c) }));
  assert.equal(lag.hero, '200.0');
  assert.match(lag.note, /上一次有效请求/);
  assert.deepEqual(plain(lag.metrics.map(x => x.value)), ['1.2s', '5.0s', '500'], '三项指标也取上一次有效请求，不取没有速度的那一条');
  assert.doesNotMatch(lag.note, /次重试/, '不是主值那条请求的重试次数，不写进提示');
  // 样本少不再藏趋势：3 个样本照画，基准不够门槛只影响辅值
  const few = c.zuHudModel(liveInput({ live: false, enrich: enrichOf([sample('a', NOW - 5000, 100), sample('b', NOW - 4000, 110), sample('c', NOW - 3000, 120)]), fmt: fmtOf(c) }));
  assert.equal(few.sideV, '基准建立中');
  assert.equal(few.chart.mode, 'trend');
  assert.equal(few.chart.n, 3);
});

test('实时各态：等待不冒充思考；工具只显示类别与历史中位；子代理个数不取 token 合计；失败与重试分开；时长与个数类主值按状态色', () => {
  const c = makeCtx();
  const sess = { avg_tps: 116.5, last: { tps: 122, model: 'M' }, sub: { total: 9600, list: [{ sid: 'x' }, { sid: 'y' }, { sid: 'z' }] } };
  const base = { sess, fmt: fmtOf(c), since: NOW - 3000 };
  const vals = m => plain(m.metrics.map(x => x.value));
  const labels = m => plain(m.metrics.map(x => x.label));
  const p90 = { state: 'ready', reason: '', data: { baseline: { ttft_ms: { p50: 2000, p90: 8000, n: 60 } } } };
  // 等待：主值琥珀色；三项指标是本次等待与同组首字基准；超过 P90 才提示
  const wait = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false, phase: 'thinking' }, speedView: { kind: 'thinking' } })));
  assert.equal(wait.state, 'wait');
  assert.equal(wait.hero, '03s'); assert.equal(wait.unit, ''); assert.equal(wait.heroColor, 'warning');
  assert.equal(wait.line2, 'M · 尚无首字');
  assert.equal(wait.cap, '等待原因无法确定'); assert.equal(wait.capTone, '');
  assert.deepEqual(vals(wait), ['03s', '—', '—'], '没有基准就留「—」，不编历史分位');
  assert.deepEqual(labels(wait), ['本次等待', '历史中位', '历史 P90']);
  assert.equal(wait.sideV, '122.0 t/s'); assert.equal(wait.sideL, '上次结果');
  assert.equal(wait.note, '');
  assert.match(wait.body.text, /等待原因无法确定/);
  assert.doesNotMatch(wait.body.text, /思考中/, '等待不冒充思考');
  const waitLong = c.zuHudModel(liveInput(Object.assign({}, base, { since: NOW - 9000, stats: { complete: false }, speedView: { kind: 'thinking' }, enrich: p90 })));
  assert.equal(waitLong.note, '', '这句已在说明行与正文里各说一次，不再进顶部的提示行（提示行只给没有别的落点的话）');
  assert.equal(waitLong.cap, '超过历史 TTFT P90（8.0s）'); assert.equal(waitLong.capTone, 'warning', '超基线的说明用警示色');
  assert.deepEqual(vals(waitLong), ['09s', '2.0s', '8.0s']);
  const waitWithin = c.zuHudModel(liveInput(Object.assign({}, base, { since: NOW - 3000, stats: { complete: false }, speedView: { kind: 'thinking' }, enrich: p90 })));
  assert.equal(waitWithin.note, '', '没超过 P90 不加提示');
  assert.equal(waitWithin.cap, '等待原因无法确定'); assert.equal(waitWithin.capTone, '');
  assert.deepEqual(vals(waitWithin), ['03s', '2.0s', '8.0s']);
  // 思考：主值蓝色；最近实测进第三项
  const think = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false, phase: 'thinking', kinds: ['turnHeader', 'reasoning'] }, enrich: p90 })));
  assert.equal(think.state, 'think');
  assert.equal(think.hero, '03s'); assert.equal(think.heroColor, 'info');
  assert.equal(think.title, '生成性能');
  assert.equal(think.line2, '宿主已提供推理行'); assert.equal(think.cap, '未收到可见输出');
  assert.deepEqual(vals(think), ['03s', '—', '122.0 t/s']); assert.deepEqual(labels(think), ['思考经过', '首可见字', '最近实测']);
  assert.equal(think.sideV, '122.0 t/s'); assert.equal(think.sideL, '最近实测');
  // 生成中：估算速度沿用十档色，单位写明「估算」
  const gen = c.zuHudModel(liveInput(Object.assign({}, base, { since: NOW - 500, stats: { complete: false, startedAt: NOW - 12000, totalCharacters: 4000, kinds: ['turnHeader', 'assistantText'] },
    speedView: { kind: 'estimate', speedValue: 186.2, cls: 'zu-sky' }, c2t: 2, sameTurn: true, lt: { requests: 17 },
    enrich: { state: 'unavailable', reason: 'restart_required', data: null }, ring: { n: 3, pts: [{ x: 0, y: 100 }, { x: 0.5, y: 150 }, { x: 1, y: 186 }], min: 100, max: 186 } })));
  assert.equal(gen.state, 'generate');
  assert.equal(gen.hero, '186.2'); assert.equal(gen.unit, '估算 t/s');
  assert.equal(gen.title, '实时性能');
  assert.equal(gen.bandCls, 'zu-sky'); assert.equal(gen.heroColor, '', '速度类主值只走十档色，不叠加状态色');
  assert.equal(gen.line2, 'M · 本轮第 18 次请求');
  assert.equal(gen.cap, '实时字符估算 · 非最终实测'); assert.equal(gen.cap2, '');
  assert.equal(gen.sideV, '12s'); assert.equal(gen.sideL, '本轮已运行');
  assert.equal(gen.time, '', '侧栏已有「本轮已运行」，右上角不重复');
  assert.deepEqual(vals(gen), ['≈2.0K', '18', '0'], 'token 数沿用条面缩写格式');
  assert.deepEqual(labels(gen), ['本次已输出', '本轮请求', '活跃子代理']);
  assert.equal(gen.chart.mode, 'live');
  assert.match(gen.chart.cap, /过去 30 秒/);
  assert.equal(gen.body.kind, 'activities'); assert.equal(gen.body.rows[0].label, '主代理'); assert.equal(gen.body.note, '最多显示 4 项');
  // 实时采样关：不画曲线，如实说明
  const off = makeCtx({ ls: { 'zusage3.hudMode': '"v4"', 'zusage3.hudLive': 'false' } });
  const genOff = off.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: { kind: 'estimate', speedValue: 100 }, ring: gen.ring })));
  assert.equal(genOff.chart.mode, 'none');
  assert.equal(genOff.chart.cap, '实时采样已关闭');
  const genFirst = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: { kind: 'estimate', speedValue: 50 }, lt: { requests: 5 } })));
  assert.equal(genFirst.line2, 'M · 本轮进行中', '不知道是不是同一轮，就不报「第 N 次请求」');
  assert.equal(genFirst.sideV, '', '没有轮起点就不显示「本轮已运行」（不冒充 0.0s）');
  const genObserved = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false, observedMs: 4000 }, speedView: { kind: 'estimate', speedValue: 50 } })));
  assert.equal(genObserved.sideV, '04s', '只有观测时长时按观测时长算');
  // 工具：主值紫色；一行说明「工具 · 类别 · 仅显示脱敏类别」；偏长与否看同类历史中位
  const tool = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false, startedAt: NOW - 60000 }, speedView: { kind: 'tool', toolName: 'Bash', elapsedMs: 138000 }, lt: { tool_calls: 46 },
    enrich: { state: 'ready', data: { tools: { terminal: { n: 120, p50_ms: 12800 } } } } })));
  assert.equal(tool.state, 'tool');
  assert.equal(tool.hero, '2:18'); assert.equal(tool.heroColor, 'purple'); assert.equal(tool.unit, '');
  assert.equal(tool.line2, '工具 · 终端 · 仅显示脱敏类别');
  assert.equal(tool.cap, '本次工具运行较长');
  assert.match(tool.cap2, /同类历史中位 12s · 本次偏长/);
  assert.equal(tool.sideV, '', '工具态不用右侧辅值，说明都在左侧两行');
  assert.deepEqual(vals(tool), ['46', '1', '12s']); assert.deepEqual(labels(tool), ['本轮工具', '活动工具', '历史中位']);
  assert.doesNotMatch(JSON.stringify(tool), /Bash/, '工具名不进模型');
  const toolNoTime = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: { kind: 'tool', toolName: 'Read' } })));
  assert.equal(toolNoTime.hero, '—', '工具刚起跑、宿主还没给 startedAt：经过时间留「—」');
  assert.equal(toolNoTime.heroColor, '', '无值的主值不着状态色');
  const waitNoSince = c.zuHudModel(liveInput(Object.assign({}, base, { since: 0, stats: { complete: false }, speedView: { kind: 'thinking' } })));
  assert.equal(waitNoSince.hero, '—', '等待时长未知：留「—」，不显示 0.0s'); assert.equal(waitNoSince.heroColor, '');
  assert.equal(waitNoSince.metrics[0].value, '—');
  const toolShort = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: { kind: 'tool', toolName: 'Read', elapsedMs: 2000 } })));
  assert.equal(toolShort.line2, '工具 · 文件 · 仅显示脱敏类别');
  assert.equal(toolShort.hero, '02s');
  assert.equal(toolShort.cap, '工具在跑不代表卡死');
  assert.equal(toolShort.cap2, '正在读取请求级明细…', '还没问到：说读取中，不说暂不可用，也不给历史中位');
  const toolUnavail = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: { kind: 'tool', toolName: 'Read', elapsedMs: 2000 },
    enrich: { state: 'unavailable', reason: 'restart_required', data: null } })));
  assert.match(toolUnavail.cap2, /完全退出并重启 ZCode/, '性能域不可用：写明原因');
  const group = kind => c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: Object.assign({ kind: 'toolgroup', elapsedMs: 1000 }, kind) })));
  assert.equal(group({ groupKind: 'terminal' }).line2, '工具组 · 终端 · 仅显示脱敏类别');
  assert.equal(group({ groupKind: 'terminal' }).heroColor, 'purple');
  assert.equal(group({}).line2, '工具组 · 搜索 · 仅显示脱敏类别', '工具组默认按搜索类（不猜成终端）');
  const skill = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, speedView: { kind: 'skill', toolName: 'NotARealTool', elapsedMs: 3000 }, lt: { tool_calls: 4 } })));
  assert.equal(skill.line2, '技能 · 仅显示脱敏类别', '技能的类别名就是「技能」，不重复');
  assert.equal(skill.hero, '03s'); assert.equal(skill.heroColor, 'purple');
  assert.doesNotMatch(JSON.stringify(skill), /NotARealTool/, '技能名不进 HUD');
  // 子代理：主值蓝色＝运行中的个数；不拿 token 合计当个数
  const agent = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false, startedAt: NOW - 20000, runningSubagents: ['sx', 'sy'] }, runningSubagents: 2, subList: sess.sub.list })));
  assert.equal(agent.state, 'agent');
  assert.equal(agent.hero, '2'); assert.equal(agent.unit, '活动代理'); assert.equal(agent.heroColor, 'info');
  assert.equal(agent.line2, '主代理与子代理可能同时运行');
  assert.equal(agent.cap, '活动数不是任务完成百分比'); assert.equal(agent.cap2, '');
  assert.equal(agent.sideV, '20s'); assert.equal(agent.sideL, '本轮耗时');
  assert.deepEqual(vals(agent), ['2', '20s', '3'], 'sess.sub.total 是 token 合计，不能当个数用；「有记录的子代理」取明细条数');
  assert.deepEqual(labels(agent), ['运行中', '本轮耗时', '有记录的子代理']);
  assert.equal(agent.body.note, '最多显示 4 项', '规格 §8 与原型：主加子至多 4 项');
  assert.equal(agent.body.rows.length, 3, '主代理 + 2 个子代理');
  assert.equal(agent.title, '生成性能', '标题与原型一致：只有生成中叫「实时性能」（R2 审查 F-4）');
  assert.doesNotMatch(JSON.stringify(agent), /9600/);
  const agentNoStart = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false }, runningSubagents: 1 })));
  assert.equal(agentNoStart.sideV, '—');
  assert.deepEqual(vals(agentNoStart), ['1', '—', '0']);
  const agentMain = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: false, startedAt: NOW - 9000 }, speedView: { kind: 'subagent', speedValue: 150.04 }, runningSubagents: 1 })));
  assert.deepEqual(plain([agentMain.body.rows[0].status, agentMain.body.rows[0].value, agentMain.body.rows[0].color]), ['生成中', '估 150.0 t/s', 'success'], '子代理在跑、主代理也在出字：主代理一行给估算速度');
  assert.deepEqual(plain([agent.body.rows[0].status, agent.body.rows[0].value, agent.body.rows[0].color]), ['子代理并行执行', '20s', 'info']);
  assert.equal(agent.body.rows[1].color, 'warning', '没有新鲜速率的子代理按等待（琥珀）显示');
  // 失败与重试分开：主值「—」不着色；重试主值琥珀色
  const failInput = extra => liveInput(Object.assign({}, base, { stats: { complete: false, startedAt: NOW - 7000 }, banner: { code: '1302' }, errCount: 1, errCls: 'rate_limited', errCode: '1302', lt: { requests: 12 } }, extra));
  const okReq = sample('x', NOW - 60000, 100, { status: 'completed', retry_count: 2 }), errReq = sample('y', NOW - 60000, 100, { status: 'error', retry_count: 3 });
  const fail = c.zuHudModel(failInput({}));
  assert.equal(fail.state, 'fail');
  assert.equal(fail.hero, '—'); assert.equal(fail.heroColor, '');
  assert.equal(fail.line2, '最近错误 · 限流 (1302)');
  assert.equal(fail.cap, '宿主报错横幅在场'); assert.equal(fail.cap2, '不推断服务端原因');
  assert.equal(fail.sideV, '122.0 t/s'); assert.equal(fail.sideL, '最后有效读数');
  assert.equal(fail.time, '07s');
  assert.equal(fail.body.kind, 'activities');
  assert.deepEqual(vals(fail), ['—', '12', '—'], '拿不到就留「—」；没有出错请求就不报重试次数');
  const failOk = c.zuHudModel(failInput({ enrich: enrichOf([okReq]) })), failErr = c.zuHudModel(failInput({ enrich: enrichOf([errReq]) }));
  assert.deepEqual(vals(failOk).slice(0, 2), ['—', '12'], '最近一次请求不是出错态：不拿它的重试次数冒充');
  assert.match(failOk.metrics[2].value, /^\d{2}:\d{2}$/, '「最近成功」取最近一次有效请求的钟点');
  assert.deepEqual(vals(failErr).slice(0, 2), ['3', '12'], '最近一次请求确实是出错态：照给重试次数');
  const retry = c.zuHudModel(liveInput(Object.assign({}, base, { since: NOW - 35800, stats: { complete: false, startedAt: NOW - 90000 }, errCount: 2, errCls: 'rate_limited', errCode: '1302', lt: { requests: 12 } })));
  assert.equal(retry.state, 'retry');
  assert.equal(retry.hero, '2'); assert.equal(retry.unit, '次重试'); assert.equal(retry.heroColor, 'warning');
  assert.equal(retry.line2, '最近错误 · 限流 (1302)');
  assert.equal(retry.cap, '本轮已从报错恢复，继续运行'); assert.equal(retry.cap2, '退避时间未知', '不凭次数造倒计时');
  assert.equal(retry.sideV, '1:30', '满 1 分钟走分:秒');
  assert.deepEqual(vals(retry), ['35s', '12', '—']); assert.deepEqual(labels(retry), ['已等待', '本轮请求', '最近成功']);
  assert.equal(retry.body.rows.length, 1, '没有子代理时只有主代理一行');
  // 取消：独立终态
  const cancel = c.zuHudModel(liveInput(Object.assign({}, base, { stats: { complete: true, state: 'completedInterrupted', durationMs: 32600 }, lt: { retries: 1 } })));
  assert.equal(cancel.state, 'cancel');
  assert.equal(cancel.hero, '—'); assert.equal(cancel.heroColor, '');
  assert.equal(cancel.line2, '当前轮由用户取消');
  assert.equal(cancel.cap, '取消不计服务端失败'); assert.equal(cancel.cap2, '已完成的请求留在历史里');
  assert.equal(cancel.sideV, '', '最近实测进指标，不重复放右侧');
  assert.deepEqual(vals(cancel), ['122.0 t/s', '32s', '取消']); assert.deepEqual(labels(cancel), ['最近实测', '轮耗时', '结果']);
  // 陈旧：主值「—」，最后实测只作辅值；快照钟点写进说明
  const stale = c.zuHudModel(liveInput(Object.assign({}, base, { live: false, stale: true, sess: { remote: true, last: { tps: 170 } } })));
  assert.equal(stale.state, 'stale');
  assert.equal(stale.hero, '—'); assert.equal(stale.heroColor, '');
  assert.equal(stale.line2, '远端连接暂不可用');
  assert.equal(stale.cap, '远端数据暂不可用', '拿不到快照钟点就不编');
  assert.equal(stale.cap2, '不会用旧值冒充实时');
  assert.deepEqual(vals(stale), ['170.0 t/s', '陈旧', '部分']); assert.deepEqual(labels(stale), ['最后实测', '刷新状态', '覆盖']);
  const staleAt = c.zuHudModel(liveInput(Object.assign({}, base, { live: false, stale: true, sess: { remote: true, remote_error: 'boom', last: { tps: 170, endedAt: NOW - 1000 } } })));
  assert.match(staleAt.cap, /^最后一次有效快照 \d{2}:\d{2}$/);
  assert.equal(staleAt.line2, '远端连接报错');
  assert.match(staleAt.body.text, /最后一次有效快照 \d{2}:\d{2}。/);
  assert.doesNotMatch(JSON.stringify(staleAt), /boom/, '远端报错原文不进 HUD');
  // 空：一切留「—」
  const empty = c.zuHudModel(liveInput(Object.assign({}, base, { live: false, hasData: false, sess: {} })));
  assert.equal(empty.state, 'empty');
  assert.equal(empty.hero, '—'); assert.equal(empty.heroColor, '');
  assert.equal(empty.line2, '当前会话还没有可用的计时数据');
  assert.equal(empty.cap, '缺失值不当作 0'); assert.equal(empty.cap2, '历史能力按宿主降级');
  assert.deepEqual(vals(empty), ['—', '—', '—']); assert.deepEqual(labels(empty), ['生成速度', '首字延迟', '有效输出']);
  assert.equal(empty.chart.cap, '');
  assert.equal(c.zuHudModel(liveInput(Object.assign({}, base, { live: false, hasData: false, sess: { remote: true } }))).cap2, '远端会话按宿主能力降级');
  // 速度为 0：显示「—」，不显示 0.0
  const zero = c.zuHudModel(liveInput(Object.assign({}, base, { sess: { last: { tps: 0 } }, stats: { complete: false }, speedView: { kind: 'thinking' } })));
  assert.equal(zero.sideV, '—', '等待态'); assert.equal(zero.metrics[2].value, '—'); assert.equal(zero.hero, '03s');
});

test('工具类别白名单只认自有键：原型链键名与未登记工具归「其他」，技能与终端不混', () => {
  const c = makeCtx();
  assert.equal(c.zuHudToolClassOf('Bash'), 'terminal');
  assert.equal(c.zuHudToolClassOf('Read'), 'file');
  assert.equal(c.zuHudToolClassOf('Grep'), 'search');
  assert.equal(c.zuHudToolClassOf('Skill'), 'skill');
  for (const n of ['Agent', 'TodoWrite', 'mcp__x__y', 'constructor', '__proto__', 'toString', '', undefined]) assert.equal(c.zuHudToolClassOf(n), 'other', String(n));
});

test('子代理活动行：速率新鲜的才算生成中；名称取会话子代理明细，取不到用会话 id 尾号；不显示会话 id 全串', () => {
  const c = makeCtx();
  const sid = 'sess_subagent_0123456789abcdef';
  const input = extra => Object.assign({ now: NOW, stats: { runningSubagents: [sid] }, subSlots: {}, subList: [] }, extra);
  const row = r => plain([r[0].label, r[0].status, r[0].value, r[0].color]);
  assert.deepEqual(row(c.zuHudSubRows(input({}), 5)), ['子代理 …cdef', '等待响应', '—', 'warning']);
  assert.deepEqual(row(c.zuHudSubRows(input({ subSlots: { [sid]: { rate: 12.34, at: NOW - 3000 } } }), 5)), ['子代理 …cdef', '生成中', '估 12.3 t/s', 'success'], '3 秒内的槽位估值算新鲜');
  assert.deepEqual(row(c.zuHudSubRows(input({ subSlots: { [sid]: { rate: 12.34, at: NOW - 3001 } } }), 5)), ['子代理 …cdef', '等待响应', '—', 'warning'], '过期估值不算');
  assert.deepEqual(row(c.zuHudSubRows(input({ subSlots: { [sid]: { rate: 0, at: NOW } } }), 5)), ['子代理 …cdef', '等待响应', '—', 'warning'], '速率为 0 不算生成中');
  assert.deepEqual(row(c.zuHudSubRows(input({ subList: [{ sid: sid, task: '审查性能域的请求级明细缓存与回包分类是否如实、迟到的回包是否丢弃' }] }), 5)),
    ['审查性能域的请求级明细缓存与回包分类是否如实、迟…', '等待响应', '—', 'warning'], '名称超过 24 字截断');
  assert.equal(c.zuHudSubRows(input({ stats: { runningSubagents: ['a', 'b', 'c'] } }), 2).length, 2, '行数有上限');
  assert.equal(c.zuHudSubRows(input({ stats: null }), 5).length, 0);
  assert.deepEqual(row(c.zuHudSubRows(input({ subSlots: { [sid]: { rate: 12.34, at: NOW + 1 } } }), 5)), ['子代理 …cdef', '等待响应', '—', 'warning'], '未来时间戳的槽位不算新鲜');
});

test('浮层内容串：根类、状态与明细标记、两个控件、无裸色与 <svg 字面量；文本全部转义；英文跟随语言', () => {
  const c = makeCtx();
  const m = c.zuHudModel(liveInput({ live: false, sess: { avg_tps: 1, last: { tps: 122, model: '<img src=x onerror=alert(1)>' } }, fmt: fmtOf(c), pinned: true }));
  const html = c.zuHudHtml(m);
  assert.match(html, /<div class="zu-perf-hud" data-zu-hud-state="idle" data-zu-hud-view="state" data-zu-hud-enrich="none" data-zu-hud-pinned="1" role="group"/);
  assert.match(html, /data-zu-hud-act="pin" data-zu-hud-f="pin" aria-pressed="true" aria-label="取消固定性能浮层" title="取消固定性能浮层"/, '图钉是图标按钮，文字在 aria-label 与 title 里');
  assert.doesNotMatch(html, />取消固定<|>固定<\/button>/, '图钉按钮不再显示「固定／取消固定」文字（V4.1 设计）');
  assert.match(html, /data-zu-hud-act="classic">经典速度卡<\/button><button type="button" class="zu-hud-btn zu-hud-link" data-zu-hud-act="center" data-zu-hud-f="center" hidden>性能洞察 ›<\/button><\/div><\/div>$/, '底部操作：左「经典速度卡」、右「性能洞察 ›」（没有设置中心时隐藏）');
  assert.doesNotMatch(html, /最近一次有效请求|最近有效请求 · |按请求顺序|全部请求|当前模型/, '设计上不要的文字一个都不出现');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, '模型名转义');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(ui + core, /<svg/i, '两个分片的源码里不写 <svg 字面量：图标走注册表、折线用 createElementNS');
  assert.equal((html.match(/<svg /g) || []).length, 2, '整张 HUD 只有标题与图钉两个 svg（都来自 ZU_ICONS，没有折线字面量）');
  assert.match(html, /class="zu-ico/, '标题图标来自 ZU_ICONS 注册表');
  // 设计上明确不要的元素：没有图注行占位、没有重复的请求时间行、图例默认隐藏（单模型不显示）
  assert.match(html, /<div class="zu-hud-legend" data-zu-hud-f="legend" hidden><\/div>/);
  // 完成态布局里耗时构成的标题行常驻（读取中也在，切换按钮照常可用）；其它布局才隐藏
  assert.ok(html.includes('<div class="zu-hud-lead zu-hud-scope-row" data-zu-hud-f="lead"><span class="zu-hud-lead-l"><strong>耗时构成</strong><span class="zu-hud-scope">' +
    '<button type="button" class="zu-hud-btn zu-hud-scope-btn" data-zu-hud-act="scope-request" data-zu-hud-f="scopeReq" aria-pressed="false">请求</button>' +
    '<button type="button" class="zu-hud-btn zu-hud-scope-btn" data-zu-hud-act="scope-turn" data-zu-hud-f="scopeTurn" aria-pressed="true">所属轮次</button></span></span>' +
    '<span class="zu-hud-wall" data-zu-hud-f="wall"></span></div>'), '耗时构成的标题行与「请求／所属轮次」切换是固定节点');
  // 颜色字面量只允许出现在 var(--x, 回退) 的回退位
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  const bare = css.replace(/var\(--[a-z0-9-]+,\s*([^()]*(?:\([^()]*\))?[^()]*)\)/g, '').replace(/var\(--[a-z0-9-]+\)/g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/, '样式里没有回退位之外的颜色字面量');
  assert.doesNotMatch(css, /font-size:\s*\d+(px|pt)/, '字号一律 Token 或 --ui-font-size 派生');
  assert.match(css, /\.tip:has\(\.zu-perf-hud\)\{box-sizing:border-box;width:min\(420px,calc\(100vw - 24px\)\)!important;max-width:min\(420px,calc\(100vw - 24px\)\)!important\}/);
  assert.match(css, /data-zu-hud-pinned="1"\]\)\{width:min\(560px,calc\(100vw - 24px\)\)!important;max-width:min\(560px,calc\(100vw - 24px\)\)!important\}/, '固定态放宽到 560，窄屏仍留 12px 边');
  assert.match(html, /role="group" aria-label="生成性能">/, '根节点带可访问名');
  assert.match(html, /data-zu-hud-f="side" hidden>/, '没有辅值时辅值块不占位');
  assert.match(css, /prefers-reduced-motion/);
  assert.ok(css.indexOf('.zu-perf-hud [hidden]{display:none!important}') < css.indexOf('.zu-perf-hud .zu-hud-legend{display:flex'), '「隐藏」规则在前且带 !important：flex 容器（图例、耗时构成标题行）上的 hidden 才真生效');
  const ec = makeCtx({ lang: 'en' });
  const en = ec.zuHudModel(liveInput({ live: false, fmt: fmtOf(ec) }));
  assert.equal(en.title, 'Generation performance');
  assert.equal(en.label, 'Done');
  const enHtml = ec.zuHudHtml(en);
  assert.match(enHtml, />Classic speed card<\/button>/);
  assert.match(enHtml, /data-zu-hud-pinned="0"/, '未固定');
  assert.match(enHtml, /data-zu-hud-act="pin" data-zu-hud-f="pin" aria-pressed="false"/, '未固定时按钮是未按下态');
  assert.match(enHtml, /aria-label="Pin performance panel" title="Pin performance panel"/);
  assert.match(enHtml, />Insights ›<\/button>/, '英文跟随语言');
  assert.match(enHtml, />Its turn<\/button>/, '英文跟随语言');
  assert.match(enHtml, /aria-label="Generation performance"/);
  // 模型字段即使被塞进标记也只当文本：逐字段转义
  const dirty = c.zuHudHtml(Object.assign({}, m, { title: '<i>t</i>', enrich: '"><img src=x>', hero: '<img src=y>', unit: '<b>u</b>', label: '<u>l</u>', cap: '<s>c</s>', cap2: '<em>c2</em>', time: '<q>t</q>', state: '<kbd>s</kbd>' }));
  assert.doesNotMatch(dirty, /<i>t<\/i>|<img src|<b>u<\/b>|<u>l<\/u>|<s>c<\/s>|<em>c2|<q>t<\/q>|<kbd>s/, '所有模型字段都按文本转义');
  assert.match(dirty, /&lt;i&gt;t&lt;\/i&gt;/);
  assert.match(dirty, /data-zu-hud-enrich="&quot;&gt;&lt;img src=x&gt;"/);
  // 指标：标签在上、数值在下
  const richHtml = c.zuHudHtml(c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 5000, 122, { ttft_ms: 900, gen_ms: 4100, output_tokens: 500 })]) })));
  assert.match(richHtml, /zu-hud-ml" data-zu-hud-f="m0l">首字延迟<\/span><span class="zu-hud-mv" data-zu-hud-f="m0v">0\.9s<\/span>/);
  assert.match(richHtml, /data-zu-hud-f="m2l">有效输出<\/span><span class="zu-hud-mv" data-zu-hud-f="m2v">500<\/span>/);
  assert.match(richHtml, /data-zu-hud-f="hero"[^>]*>122\.0<\/span>/, '数值不转成别的');
  // 身体三形态
  assert.match(c.zuHudBodyHtml({ kind: 'segment', lead: 'L', wallText: '15s', partial: true, segments: [{ label: '生成', ms: 5000, color: 'success', text: '5s' }] }), /class="zu-hud-seg" role="img" aria-label="耗时构成"><i class="zu-hud-c-success" style="flex:1000"/);
  const act = c.zuHudBodyHtml({ kind: 'activities', lead: 'A', rows: [{ label: '<b>x</b>', status: '<i>s</i>', value: '<u>v</u>', color: 'info' }], more: 1, note: '<em>n</em>' });
  assert.match(act, /还有 1 个活动分支/);
  assert.match(act, /&lt;b&gt;x&lt;\/b&gt;/, '活动行文本转义');
  assert.match(act, /zu-hud-dim">&lt;i&gt;s&lt;\/i&gt;<\/span><span class="zu-hud-c-info">&lt;u&gt;v&lt;\/u&gt;/, '状态与数值也转义');
  assert.match(act, /zu-hud-dim">&lt;em&gt;n&lt;\/em&gt;/, '说明文字转义');
  assert.doesNotMatch(act, /<b>x<\/b>|<i>s<\/i>|<u>v<\/u>|<em>n<\/em>/, '输入里的标签一个都没原样漏出');
  assert.doesNotMatch(c.zuHudBodyHtml({ kind: 'activities', lead: 'A', rows: [], more: 0 }), /还有/);
  assert.match(c.zuHudBodyHtml({ kind: 'segment', lead: 'L', wallText: '15s', partial: true, segments: [{ label: '生成', ms: 5000, color: 'success', text: '5s' }] }), /构成不完整/);
  assert.doesNotMatch(c.zuHudBodyHtml({ kind: 'segment', lead: 'L', wallText: '15s', partial: false, segments: [{ label: '生成', ms: 5000, color: 'success', text: '5s' }] }), /构成不完整/);
  assert.match(c.zuHudBodyHtml({ kind: 'segment', lead: 'L', wallText: '15s', partial: false, segments: [{ label: '生成', ms: 0, color: 'success', text: '' }] }), /class="zu-hud-notice">没有可画的耗时构成<\/div>$/);
  assert.match(html, /<span class="zu-hud-state zu-hud-c-success" aria-live="polite">/, '完成态的状态点是绿色（原型 hud-idle）');
  const agentHtml = c.zuHudHtml(c.zuHudModel(liveInput({ stats: { complete: false }, runningSubagents: ['s1'], fmt: fmtOf(c) })));
  assert.ok(agentHtml.includes('<div class="zu-hud-chart zu-hud-c-success zu-hud-chart-live" data-zu-hud-f="chart" hidden aria-hidden="true">' +
    '<span class="zu-hud-ax zu-hud-ax-max" data-zu-hud-f="axMax" aria-hidden="true"></span><span class="zu-hud-ax zu-hud-ax-min" data-zu-hud-f="axMin" aria-hidden="true"></span>' +
    '<span class="zu-hud-ax zu-hud-ax-start" data-zu-hud-f="axStart" aria-hidden="true" hidden></span><span class="zu-hud-ax zu-hud-ax-now" aria-hidden="true">最近</span>' +
    '<div class="zu-hud-plot" data-zu-hud-f="plot"></div></div><div class="zu-hud-chart-cap zu-hud-dim" data-zu-hud-f="chartCap" hidden></div>'), '折线图容器里是刻度标注与绘图区；没有图也没有图注时两个都不占位；实时采样图不可聚焦');
  assert.match(c.zuHudHtml(c.zuHudModel(liveInput({ live: false, stale: true, fmt: fmtOf(c) }))), /class="zu-hud-val zu-hud-none" data-zu-hud-f="hero">—<\/span>/, '无值的主值用小号「—」（大号粗体的破折号像一根加载条）');
  assert.match(c.zuHudHtml(c.zuHudModel(liveInput({ live: true, stats: { complete: false }, fmt: fmtOf(c), speedView: { kind: 'tool', toolName: 'Bash', elapsedMs: 5000 } }))), /class="zu-hud-val zu-hud-c-purple" data-zu-hud-f="hero">05s<\/span>/, '工具态的时长主值按状态色（紫）');
  const trendHtml = c.zuHudHtml(c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), enrich: enrichOf([sample('a', NOW - 5000, 100), sample('b', NOW - 4000, 186.2)]) })));
  assert.ok(trendHtml.includes('<div class="zu-hud-chart zu-hud-c-success zu-hud-chart-trend" data-zu-hud-f="chart" tabindex="0" role="slider" ' +
    'aria-label="请求趋势" aria-valuemin="1" aria-valuemax="2" aria-valuenow="2"><span class="zu-hud-ax zu-hud-ax-max" data-zu-hud-f="axMax" aria-hidden="true"></span>'), '有折线时图与刻度都不隐藏；请求趋势图可聚焦，读屏知道一共几条、现在是第几条');
  assert.match(trendHtml, /<span class="zu-hud-ax zu-hud-ax-start" data-zu-hud-f="axStart" aria-hidden="true"><\/span>/, '横轴左端是窗口内最早请求的钟点（随图显示）');
  assert.match(trendHtml, /zu-hud-ax-now" aria-hidden="true">最近<\/span>/, '横轴右端标注「最近」');
  assert.doesNotMatch(trendHtml, /zu-hud-ax-now" hidden/, '「最近」随图一起显隐，不单独隐藏');
  // 超基线的说明带警示色；次级文字色在浅色主题下也要看得清
  const overHtml = c.zuHudHtml(c.zuHudModel(liveInput({ since: NOW - 9000, stats: { complete: false }, speedView: { kind: 'thinking' }, fmt: fmtOf(c),
    enrich: { state: 'ready', data: { baseline: { ttft_ms: { p50: 2000, p90: 8000, n: 60 } } } } })));
  assert.match(overHtml, /<span class="zu-hud-c-warning" data-zu-hud-f="cap">超过历史 TTFT P90（8\.0s）<\/span>/, '说明文字的警示色类随模型进 HTML');
  assert.doesNotMatch(html, /data-zu-hud-f="cap"[^>]* class=/, '没有色调就不加类名');
  assert.match(css, /\.zu-perf-hud \.zu-hud-c-faint\{color:var\(--zu-ui-c-tooltip-tag-text,var\(--color-tooltip-tag-foreground,#a6a6a6\)\)\}/, '「其他与未知」段与取消／陈旧／空的状态色用可读的次级文字色');
  assert.equal(c.zuHudAxText(186.2), '186'); assert.equal(c.zuHudAxText(7.25), '7.3'); assert.equal(c.zuHudAxText(10), '10');
  for (const bad of [NaN, Infinity, -Infinity, '12', null, undefined]) assert.equal(c.zuHudAxText(bad), '', '轴刻度只收有限数值：' + String(bad));
  assert.equal((agentHtml.match(/<svg /g) || []).length, 2, '没有折线时整张 HUD 只有标题与图钉两个 svg');
  assert.match(c.zuHudBodyHtml({ kind: 'notice', tone: 'warning', text: 't' }), /class="zu-hud-notice zu-hud-c-warning">t</);
  assert.equal(c.zuHudBodyHtml({ kind: 'notice', tone: '', text: '<b>t</b>' }), '<div class="zu-hud-notice">&lt;b&gt;t&lt;/b&gt;</div>', '没有色调就不加色类；文本转义');
  assert.equal(c.zuHudBodyHtml({ kind: 'notice', tone: '', text: '' }), '<div class="zu-hud-notice"></div>');
  assert.equal(c.zuHudBodyHtml(null), '');
});

test('就地刷新与控件识别在没有 DOM 时如实返回：容器里没有 HUD 就不刷新', () => {
  const c = makeCtx();
  const m = c.zuHudModel(liveInput({ fmt: fmtOf(c) }));
  assert.equal(c.zuHudSync(null, m), false);
  assert.equal(c.zuHudSync({ querySelector: () => null }, m), false);
  assert.equal(c.zuHudSync({ querySelector: () => ({}) }, null), false);
  const el = { closest: sel => (sel === '[data-zu-hud-act]' ? { getAttribute: () => 'pin' } : null) };
  assert.equal(c.zuHudActName(el), 'pin');
  assert.equal(c.zuHudActName({ closest: sel => (sel === '[data-zu-hud-act]' ? { getAttribute: () => 'classic' } : null) }), 'classic');
  assert.equal(c.zuHudActName({ closest: () => ({ getAttribute: () => null }) }), '');
  assert.equal(c.zuHudActName({ closest: () => null }), '');
  assert.equal(c.zuHudActName(null), '');
  // 可聚焦控件：只要未隐藏、未禁用的按钮
  const btns = [{}, { hidden: true }, { disabled: true }, {}];
  assert.equal(c.zuHudFocusables({ querySelectorAll: sel => (sel === 'button.zu-hud-btn' ? btns : []) }).length, 2);
  assert.equal(c.zuHudFocusables(null).length, 0);
  // 容器里没有 HUD 或目标不在容器里：都不是「HUD 内的点击」
  assert.equal(c.zuHudInTip({ querySelector: () => null, contains: () => true }, {}), false);
  assert.equal(c.zuHudInTip({ querySelector: () => ({}), contains: () => false }, {}), false);
  assert.equal(c.zuHudInTip({ querySelector: () => ({}), contains: () => true }, {}), true);
  // 精简 chip 的浮层定位：贴 chip 左缘、上方 8px；上方放不下改下方；整体钳进视口
  const tipEl = { offsetWidth: 200, offsetHeight: 100, style: {} };
  c.window = { innerWidth: 1000, innerHeight: 600 };
  const place = (r, vh) => { c.window.innerHeight = vh; c.zuHudPlaceTps(tipEl, { getBoundingClientRect: () => r }); return [tipEl.style.left, tipEl.style.top]; };
  assert.deepEqual(place({ left: 900, top: 500, bottom: 520 }, 600), ['792px', '392px']);
  assert.deepEqual(place({ left: 900, top: 50, bottom: 70 }, 600), ['792px', '78px'], '上方放不下改下方（贴 chip 底边 + 8px）');
  assert.deepEqual(place({ left: 900, top: 20, bottom: 40 }, 150), ['792px', '42px'], '下方也放不下：钳到视口底');
  assert.deepEqual(place({ left: 0, top: 500, bottom: 520 }, 600), ['8px', '392px'], '左缘至少留 8px');
  c.zuHudPlaceTps(null, {}); c.zuHudPlaceTps(tipEl, null);
});

test('就地刷新（最小 DOM 桩）：只改变了的文本，不换节点；状态、类名、hidden 与固定态跟着模型走', () => {
  const c = makeCtx();
  const mk = (attrs, tag) => { const e = { tag, tagName: tag, attrs, children: [], textContent: '', hidden: false, className: '', writes: 0,
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, appendChild(x) { this.children.push(x); },
    removeChild(x) { this.children.splice(this.children.indexOf(x), 1); }, get firstChild() { return this.children[0] || null; }, get lastElementChild() { return this.children[this.children.length - 1] || null; } };
    Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; this.writes++; } });
    Object.defineProperty(e, 'innerHTML', { get() { return this._h || ''; }, set(v) { this._h = v; this.hwrites = (this.hwrites || 0) + 1; } }); return e; };
  const fields = {};
  for (const f of ['title', 'stateLabel', 'pin', 'line2', 'time', 'hero', 'unit', 'side', 'sideV', 'sideL', 'cap', 'cap2', 'chart', 'chartCap', 'axMax', 'axMin', 'axStart', 'legend', 'plot',
    'lead', 'scopeReq', 'scopeTurn', 'wall', 'center', 'm0l', 'm0v', 'm1l', 'm1v', 'm2l', 'm2v', 'body']) fields[f] = mk({ 'data-zu-hud-f': f });
  fields.stateLabel.parentNode = mk({}, 'span');
  const root = mk({ 'data-zu-hud-state': 'idle' }, 'div');
  root.querySelector = () => null;
  root.querySelectorAll = () => Object.keys(fields).map(k => fields[k]);
  const container = { querySelector: sel => (sel === '.zu-perf-hud' ? root : null) };
  const m1 = c.zuHudModel(liveInput({ live: false, fmt: fmtOf(c), sess: { last: { tps: 122 } } }));
  assert.equal(c.zuHudSync(container, m1), true);
  assert.equal(fields.hero.textContent, '122.0');
  assert.equal(fields.hero.className, 'zu-hud-val ok', '档位类跟着主值落到数值节点');
  assert.equal(fields.cap.className, 'ok zu-hud-band', '完成态的档位文字与主值同一个速度色（设计图，另加 zu-hud-band 提一档字重），不着警示色');
  assert.equal(fields.title.textContent, '生成性能');
  assert.equal(fields.pin.attrs['aria-label'], '固定性能浮层', '图钉的文字在 aria-label 里');
  assert.equal(fields.pin.attrs.title, '固定性能浮层');
  assert.equal(fields.chart.hidden, true, '没有趋势／采样不占位');
  assert.equal(fields.axMax.hidden, true, '没有图就没有刻度'); assert.equal(fields.axMin.hidden, true);
  assert.equal(fields.chartCap.hidden, false);
  assert.equal(fields.side.hidden, true, '没有辅值不占位');
  assert.equal(fields.body.hwrites, 1, '身体串写一次');
  const before = fields.title.writes;
  assert.equal(c.zuHudSync(container, m1), true);
  assert.equal(fields.title.writes, before, '文本没变不写');
  assert.equal(fields.body.hwrites, 1, '身体串没变不重写');
  const m2 = c.zuHudModel(liveInput({ live: true, fmt: fmtOf(c), speedView: { kind: 'estimate', speedValue: 50 }, stats: { complete: false }, pinned: true }));
  c.zuHudSync(container, m2);
  assert.equal(root.attrs['data-zu-hud-state'], 'generate');
  assert.equal(fields.cap.className, '', '生成态的说明没有色调');
  assert.equal(root.attrs['data-zu-hud-pinned'], '1');
  assert.equal(fields.title.textContent, '实时性能');
  assert.equal(fields.stateLabel.parentNode.className, 'zu-hud-state zu-hud-c-success');
  assert.equal(fields.pin.attrs['aria-label'], '取消固定性能浮层');
  assert.equal(fields.pin.attrs['aria-pressed'], 'true');
  assert.equal(fields.hero.textContent, '50.0');
  assert.equal(fields.hero.className, 'zu-hud-val');
  // 折线：点数 ≥2 才建 svg；签名没变不重建
  assert.equal(fields.plot.children.length, 0, '没有采样不画');
  assert.equal(fields.chart.hidden, true);
  // 折线下限：非 none 但不足 2 个点也不画
  const one = mk({}, 'div');
  c.document = { createElementNS: (ns, tag) => mk({}, tag) };
  c.zuHudSpark(one, { mode: 'trend', n: 1, pts: [{ x: 0, y: 1 }], min: 1, max: 1 });
  assert.equal(one.children.length, 0);
  c.document = { createElementNS: (ns, tag) => mk({}, tag) };   // 折线经 createElementNS 建：沙箱里给个最小工厂
  const m3 = c.zuHudModel(liveInput({ live: true, fmt: fmtOf(c), speedView: { kind: 'estimate', speedValue: 50 }, stats: { complete: false },
    ring: { n: 2, pts: [{ x: 0, y: 10 }, { x: 1, y: 20 }], min: 10, max: 20 } }));
  c.zuHudSync(container, m3);
  assert.equal(fields.plot.children.length, 1);
  assert.equal(fields.plot.children[0].tag, 'svg');
  assert.equal(fields.plot.children[0].children.map(x => x.tag).join(','), 'polygon,polyline');
  assert.equal(fields.chart.hidden, false);
  assert.equal(fields.plot.children[0].children[1].attrs.points, '0.00,83.33 100.00,16.67', '实时图的映射与 V4 原样一致：值域上下各留 10% 再加 10% 内边距，左右不留边（绘图区是 100×100 的等比 viewBox）');
  assert.equal(fields.plot.children[0].attrs['viewBox'], '0 0 100 100');
  assert.equal(fields.axMax.hidden, false); assert.equal(fields.axMin.hidden, false);
  assert.equal(fields.axMax.textContent, '20', '纵轴上限取采样最大值'); assert.equal(fields.axMin.textContent, '10', '下限取最小值');
  const spark = fields.plot.children[0];
  c.zuHudSync(container, m3);
  assert.equal(fields.plot.children[0], spark, '采样签名没变不重建折线');
  // 平线（最小＝最大）：纵轴按上下各 1 铺开，线落在正中
  const flat = mk({}, 'div');
  c.zuHudSpark(flat, { mode: 'live', n: 2, pts: [{ x: 0, y: 5 }, { x: 1, y: 5 }], min: 5, max: 5 });
  assert.equal(flat.children[0].children[1].attrs.points, '0.00,50.00 100.00,50.00', '平线落在绘图区正中');
  // 折线重画只换 svg：容器里已有的刻度标注留着
  const axis = mk({}, 'span');
  const keep = mk({}, 'div'); keep.appendChild(axis);
  c.zuHudSpark(keep, { mode: 'live', n: 2, pts: [{ x: 0, y: 5 }, { x: 1, y: 5 }], min: 5, max: 5 });
  c.zuHudSpark(keep, { mode: 'live', n: 2, pts: [{ x: 0, y: 6 }, { x: 1, y: 8 }], min: 6, max: 8 });
  c.zuHudSpark(keep, { mode: 'none', n: 0, pts: [], min: 0, max: 0 });
  assert.equal(keep.children[0], axis, '刻度标注节点不被折线重画动');
  assert.equal(keep.children.length, 1, 'svg 被撤掉、标注还在');
  // 没有图也没有图注（子代理态）：两个都不占位，状态色跟着模型换
  const m4 = c.zuHudModel(liveInput({ live: true, fmt: fmtOf(c), stats: { complete: false }, runningSubagents: 1 }));
  c.zuHudSync(container, m4);
  assert.equal(root.attrs['data-zu-hud-state'], 'agent');
  assert.equal(fields.stateLabel.parentNode.className, 'zu-hud-state zu-hud-c-info');
  assert.equal(fields.chartCap.hidden, true);
  assert.equal(fields.plot.children.length, 0, '折线随图一起撤掉');
  assert.equal(fields.axMax.hidden, true, '图撤掉时刻度也隐藏');
  // 说明文字的警示色跟着模型走：从无色调到有色调再回去
  const over = c.zuHudModel(liveInput({ since: NOW - 9000, stats: { complete: false }, speedView: { kind: 'thinking' }, fmt: fmtOf(c),
    enrich: { state: 'ready', data: { baseline: { ttft_ms: { p50: 2000, p90: 8000, n: 60 } } } } }));
  c.zuHudSync(container, over);
  assert.equal(fields.cap.className, 'zu-hud-c-warning'); assert.equal(fields.cap.textContent, '超过历史 TTFT P90（8.0s）');
  c.zuHudSync(container, over);
  assert.equal(fields.cap.className, 'zu-hud-c-warning', '类名没变不重写');
  c.zuHudSync(container, m2);
  assert.equal(fields.cap.className, '', '换到无色调的状态：类名撤掉');
});

test('请求级明细：只在被要求时发 perf-snapshot；缓存期内不重发，过期后后台刷新且不闪回；在途 15 秒才超时、失败退避 30 秒；迟到与错会话的回包丢弃；回包分类如实', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  // 没让问（HUD 关着）：不发请求，也不动缓存
  assert.deepEqual(plain(c.zuHudPrepare(hud, { now: NOW, sid: 's1', sess: {}, stats: null }).enrich), { state: 'none', reason: '', data: null });
  assert.equal(c.requests.length, 0);
  let view = c.zuHudEnrich(hud, 's1', NOW, false);
  assert.deepEqual(plain(view), { state: 'loading', reason: '', data: null }, '第一次：没有可显示的数据，进「读取中」');
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].action, 'perf-snapshot');
  assert.deepEqual(plain(c.requests[0].extra), { sessionId: 's1' });
  c.zuHudEnrich(hud, 's1', NOW + 100, false);
  assert.equal(c.requests.length, 1, '在途不重发');
  const data1 = { session_id: 's1', latest_request: null };
  c.requests[0].done({ ok: true, requestId: 'req-1', sessionId: 's1', perf: { v: 1, ok: true, data: data1 } });
  assert.equal(hud.enrich, 'ready');
  assert.equal(c.zuHudEnrich(hud, 's1', NOW + 9000, false).state, 'ready', 'TTL 内复用缓存');
  assert.equal(c.requests.length, 1);
  // 过期：后台刷新；刷新期间继续显示上一次的数据，不闪回「读取中」
  view = c.zuHudEnrich(hud, 's1', NOW + 10000, false);
  assert.equal(c.requests.length, 2, 'TTL 到期就重查');
  assert.deepEqual(plain(view), { state: 'ready', reason: '', data: data1 });
  assert.deepEqual(plain(c.zuHudEnrich(hud, 's1', NOW + 10200, false)), { state: 'ready', reason: '', data: data1 }, '刷新在途不重发');
  assert.equal(c.requests.length, 2);
  const data2 = { session_id: 's1', latest_request: { id: 'n2' } };
  c.requests[1].done({ ok: true, perf: { v: 1, ok: true, data: data2 } });
  assert.equal(hud.enrichData, data2, '刷新回包换上新数据');
  assert.equal(c.zuHudEnrich(hud, 's1', NOW + 19000, false).data, data2, '新的缓存期从请求发出那一拍起算 10 秒');
  assert.equal(c.requests.length, 2);
  // 已有数据时刷新超时：旧数据留着，按失败退避。在途上限 15 秒（真实宿主：窗口可见但失焦时请求通道
  // 5 秒一拍，原 5 秒上限会抢在回包前判超时、谎报「暂不可用」），所以第 5 秒处必须还在等
  c.zuHudEnrich(hud, 's1', NOW + 20000, false);
  assert.equal(c.requests.length, 3);
  assert.equal(c.zuHudEnrich(hud, 's1', NOW + 25000, false).state, 'ready', '第 5 秒：不判超时');
  assert.equal(hud.enrichPending, true, '第 5 秒仍在途（失焦窗口的通道此刻才刚排空）');
  assert.equal(c.zuHudEnrich(hud, 's1', NOW + 34999, false).state, 'ready');
  assert.equal(hud.enrichPending, true, '第 15 秒差 1ms 仍在途');
  assert.equal(c.zuHudEnrich(hud, 's1', NOW + 35000, false).state, 'ready', '刷新超时：不闪回错误，旧数据照常显示');
  assert.equal(c.requests.length, 3, '超时后不立刻重发');
  assert.equal(hud.enrichPending, false, '第 15 秒整判超时');
  c.zuHudEnrich(hud, 's1', NOW + 64999, false);
  assert.equal(c.requests.length, 3, '退避 30 秒');
  c.zuHudEnrich(hud, 's1', NOW + 65000, false);
  assert.equal(c.requests.length, 4, '退避期满再查');
  // 被超时作废的那次请求迟到回包、以及同一会话的重复回包：序号已过期，丢弃，不覆盖数据
  c.requests[2].done({ ok: true, perf: { v: 1, ok: true, data: { session_id: 's1', latest_request: { id: 'late' } } } });
  assert.equal(hud.enrichData, data2, '作废请求的迟到回包不覆盖数据');
  assert.equal(hud.enrichPending, true, '也不把在途的新请求当成已回包');
  c.requests[1].done({ ok: true, perf: { v: 1, ok: true, data: { session_id: 's1', latest_request: { id: 'dup' } } } });
  assert.equal(hud.enrichData, data2, '旧序号的重复回包丢弃');
  assert.equal(hud.enrichPending, true);
  // 刷新回包是失败：数据撤掉、如实降级
  c.requests[3].done({ ok: false, status: 'unavailable', reason: 'restart_required' });
  assert.deepEqual(plain([hud.enrich, hud.enrichReason, hud.enrichData]), ['unavailable', 'restart_required', null]);
  // 切会话：缓存清空、旧回包丢弃
  assert.deepEqual(plain(c.zuHudEnrich(hud, 's2', NOW + 66000, false)), { state: 'loading', reason: '', data: null });
  assert.equal(c.requests.length, 5);
  c.requests[3].done({ ok: true, perf: { v: 1, ok: true, data: { session_id: 's1' } } });
  assert.equal(hud.enrich, 'loading', 's1 的迟到回包不污染 s2');
  // 没有数据的请求超时（15 秒）：记错误 + 退避 30 秒
  assert.equal(c.zuHudEnrich(hud, 's2', NOW + 80999, false).state, 'loading');
  assert.equal(c.zuHudEnrich(hud, 's2', NOW + 81000, false).state, 'error');
  assert.equal(hud.enrichReason, 'timeout');
  assert.equal(c.requests.length, 5, '超时后不立刻重发');
  assert.equal(c.zuHudEnrich(hud, 's2', NOW + 110999, false).state, 'error', '失败退避 30 秒');
  assert.equal(c.zuHudEnrich(hud, 's2', NOW + 111000, false).state, 'loading', '退避期满再查');
  assert.equal(c.requests.length, 6);
  // 回包分类
  const classify = (reply) => { const h = c.zuHudState(); h.enrichSid = 's9'; c.zuHudEnrich(h, 's9', NOW, false); c.requests[c.requests.length - 1].done(reply); return plain([h.enrich, h.enrichReason]); };
  assert.deepEqual(classify({ ok: false, status: 'unavailable', reason: 'restart_required' }), ['unavailable', 'restart_required']);
  assert.deepEqual(classify({ ok: false, status: 'unavailable', reason: 'remote_scope' }), ['unavailable', 'remote_scope']);
  assert.deepEqual(classify({ ok: true, error: 'unknown action: perf-snapshot' }), ['unavailable', 'unknown_action'], '旧主进程的兜底回执＝要重启');
  assert.deepEqual(classify({ ok: true, error: 'boom' }), ['unavailable', 'error']);
  assert.deepEqual(classify({ ok: true, perf: { v: 1, ok: false, error: { code: 'UNSUPPORTED' } } }), ['unsupported', 'UNSUPPORTED']);
  assert.deepEqual(classify({ ok: true, perf: { v: 1, ok: false } }), ['unsupported', 'unsupported']);
  assert.deepEqual(classify({ ok: true, perf: { v: 1, ok: true, data: { session_id: 'other' } } }), ['error', 'bad_reply'], '回包不是本会话的数据不用');
  assert.deepEqual(classify({ ok: true, perf: { v: 1, ok: true } }), ['error', 'bad_reply']);
  assert.deepEqual(classify({ ok: true, perf: { v: 2, ok: true, data: { session_id: 's9' } } }), ['error', 'bad_reply'], '不认识的信封版本不用');
  assert.deepEqual(classify({ ok: false }), ['error', 'bad_reply']);
  assert.deepEqual(classify(null), ['error', 'bad_reply']);
  // 请求通道抛异常：如实记错，不留「读取中」
  c.pluginRequest = () => { throw new Error('boom'); };
  assert.deepEqual(plain(c.zuHudEnrich(c.zuHudState(), 's7', NOW, false)), { state: 'error', reason: 'request_failed', data: null });
  assert.equal(c.zuHudEnrich(c.zuHudState(), 's7', NOW + 100, false).state, 'error', '抛异常也算一次失败：退避期内不再调通道');
  // 远端范围与草稿：不发请求，如实说明
  const before = c.requests.length;
  const r = c.zuHudState();
  assert.equal(c.zuHudEnrich(r, 's3', NOW, true).state, 'unavailable');
  assert.equal(r.enrichReason, 'remote_scope');
  assert.equal(c.zuHudEnrich(c.zuHudState(), 'draft', NOW, false).state, 'unsupported');
  assert.equal(c.zuHudEnrich(c.zuHudState(), '', NOW, false).state, 'unsupported');
  assert.equal(c.zuHudEnrich(null, 's1', NOW, false).state, 'none');
  assert.equal(c.requests.length, before);
});

test('每拍装配：状态计时随状态切换重置、换轮清零采样与报错；HUD 关着时不发请求；横幅按会话认领并有界复询', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  const banners = [];
  c.document = { querySelectorAll: () => banners };
  const input = (now, extra) => c.zuHudPrepare(hud, Object.assign({ now, sid: 'sess_a', sess: { last: { tps: 122 } }, stats: { complete: false, startedAt: now - 1000 },
    speedView: null, live: true, turnKey: 't1', subList: [], subSlots: {} }, extra || {}));
  let i1 = input(NOW);
  assert.equal(i1.state, undefined, '装配只补输入，状态由模型算');
  assert.equal(c.zuHudDecide(i1), 'wait');
  assert.equal(hud.state, 'wait');
  assert.equal(hud.since, NOW);
  assert.equal(i1.since, NOW);
  i1 = input(NOW + 700, { speedView: { kind: 'estimate', speedValue: 100 } });
  assert.equal(hud.state, 'generate');
  assert.equal(hud.since, NOW + 700, '状态切换重新计时');
  assert.equal(hud.ring.t.length, 1);
  assert.equal(input(NOW + 800, { speedView: { kind: 'estimate', speedValue: 100 } }).ring.n, 1, '2Hz');
  assert.equal(input(NOW + 1300, { speedView: { kind: 'estimate', speedValue: 110 } }).ring.n, 2);
  input(NOW + 1400, { turnKey: 't2' });
  assert.equal(hud.ring.t.length, 0, '换轮清采样');
  assert.equal(hud.state, 'wait');
  assert.equal(c.requests.length, 0, 'HUD 没开着就不发请求');
  // 横幅：只认 data-session-id 等于本会话的窗格里的横幅
  const pane = sid => ({ getAttribute: () => sid });
  let polled = 0;
  const poll = () => { polled++; return banners; };
  c.document.querySelectorAll = poll;
  input(NOW + 1999, {});
  assert.equal(polled, 0, '上次（NOW）没见横幅：间隔没满 2 秒不查');
  banners.push({ closest: () => pane('sess_other'), getAttribute: () => '1302' });
  assert.equal(input(NOW + 2100, {}).banner, null, '别的会话的横幅不认');
  assert.equal(polled, 1, '上次没见横幅：2 秒才复询一次');
  assert.equal(hud.banner, null);
  assert.equal(hud.errCount, 0);
  banners.length = 0;
  banners.push({ closest: () => pane('sess_a'), getAttribute: () => '1302' });
  input(NOW + 2200, {});
  assert.equal(polled, 1, '间隔没到不查');
  const b1 = input(NOW + 4200, {});
  assert.equal(polled, 2);
  assert.deepEqual(plain(b1.banner), { code: '1302', cls: 'rate_limited' });
  assert.equal(hud.errCount, 1);
  assert.equal(c.zuHudDecide(input(NOW + 4300, {})), 'fail');
  assert.equal(polled, 2, '横幅在场时 500ms 内不复询（沿用上次结果）');
  assert.equal(hud.banner.cls, 'rate_limited');
  banners.length = 0;
  input(NOW + 4800, {});
  assert.equal(polled, 3);
  assert.equal(hud.banner, null);
  assert.equal(c.zuHudDecide(input(NOW + 4900, {})), 'retry', '横幅消失而轮仍在跑＝重试');
  assert.equal(hud.errCount, 1, '同轮累计，不重复计');
  // 无轮在跑且上次没见横幅：2 秒才复询一次
  polled = 0;
  input(NOW + 5000, { stats: { complete: true, state: 'completedSuccess' } });
  assert.equal(polled, 0);
  input(NOW + 6900, { stats: { complete: true, state: 'completedSuccess' } });
  assert.equal(polled, 1);
  input(NOW + 8899, { stats: { complete: true, state: 'completedSuccess' } });
  assert.equal(polled, 1, '差 1 毫秒也不查');
  input(NOW + 8900, { stats: { complete: true, state: 'completedSuccess' } });
  assert.equal(polled, 2);
  assert.equal(hud.since, 0, '「最近完成」不计时（since 只给实时态）');
  // 草稿会话不认横幅、也不复询
  banners.push({ closest: () => pane('draft'), getAttribute: () => '1302' });
  assert.equal(input(NOW + 10900, { sid: 'draft' }).banner, null);
  assert.equal(polled, 2);
  banners.push({ closest: () => pane('sess_a'), getAttribute: () => '1302' });
  assert.equal(input(NOW + 11000, {}).banner.code, '1302', '真实会话照常认领');
  banners.length = 0;
  // 只有「估算」才记采样；等待／思考不记
  assert.equal(c.zuHudDecide(input(NOW + 11100, { stats: { complete: true, state: 'completedSuccess' } })), 'fail', '横幅还挂着：即使 tracker 已收尾也记失败');
  input(NOW + 11400, { stats: { complete: false }, speedView: { kind: 'thinking' } });
  assert.equal(hud.ring.t.length, 0);
  // 不在跑时按数据判空：有会话数据就不是空
  assert.equal(c.zuHudDecide(input(NOW + 11600, { live: false, stats: { complete: true, state: 'completedSuccess' }, sess: { avg_tps: 1 } })), 'idle', '横幅撤掉后回到最近完成');
  assert.equal(c.zuHudDecide(input(NOW + 11700, { live: false, stats: { complete: true, state: 'completedSuccess' }, sess: {} })), 'empty');
  // 推理行在第一位也算；「思考」视图即使带着数值也不记采样
  const think = input(NOW + 11800, { turnKey: 't2b', stats: { complete: false, phase: 'thinking', kinds: ['reasoning'] } });   // 换轮：上一轮的报错计数清零
  assert.equal(think.hasReasoning, true);
  assert.equal(c.zuHudDecide(think), 'think');
  input(NOW + 12000, { turnKey: 't2b', stats: { complete: false }, speedView: { kind: 'thinking', speedValue: 100 } });
  assert.equal(hud.ring.t.length, 0);
  // 同一状态里换轮：计时也要从新一轮起算
  assert.equal(hud.state, 'wait');
  const same = input(NOW + 12100, { turnKey: 't3' });
  assert.equal(hud.state, 'wait');
  assert.equal(hud.since, NOW + 12100, '换轮即重新计时，哪怕新旧两轮都是等待态');
  assert.equal(same.since, NOW + 12100);
  // 只有估算视图记点；换轮把采样清掉
  assert.equal(input(NOW + 12200, { turnKey: 't3', stats: { complete: false }, speedView: { kind: 'estimate', speedValue: 100 } }).ring.n, 1, '换成估算视图就记点');
  assert.equal(hud.state, 'generate');
  assert.equal(hud.since, NOW + 12200);
  assert.equal(input(NOW + 12300, { turnKey: 't4', stats: { complete: false }, speedView: { kind: 'estimate', speedValue: 100 } }).ring.n, 0, '换轮清采样（估算视图也一样）');
  assert.equal(hud.state, 'generate', '新一轮已有字符流：仍是生成中');
  assert.equal(hud.since, NOW + 12300, '同态换轮：计时从新一轮起算');
  // 非限流码：如实报码，类别是「未知」
  banners.push({ closest: () => pane('sess_a'), getAttribute: () => '500' });
  const b500 = input(NOW + 13600, {});
  assert.deepEqual(plain(b500.banner), { code: '500', cls: 'unknown' });
  assert.equal(hud.errCode, '500');
  banners.length = 0;
  input(NOW + 14200, {});
  // HUD 没开着不发请求；开着才发；回包后再关上，缓存照用（下一次打开第一帧就是完整数据）
  assert.equal(input(NOW + 14300, {}).enrich.state, 'none');
  assert.equal(c.requests.length, 0);
  assert.equal(input(NOW + 14400, { enrichWant: true }).enrich.state, 'loading');
  assert.equal(c.requests.length, 1);
  assert.deepEqual(plain(c.requests[0].extra), { sessionId: 'sess_a' });
  const perfData = { session_id: 'sess_a', latest_request: null, turn: null, session: { requests: 0, turns: 2 } };
  c.requests[0].done({ ok: true, requestId: 'req-1', sessionId: 'sess_a', perf: { v: 1, ok: true, data: perfData } });
  const closed = input(NOW + 14500, {});
  assert.equal(closed.enrich.state, 'ready', '关着的 HUD 也用缓存');
  assert.equal(closed.enrich.data, perfData);
  assert.equal(c.zuHudDecide(input(NOW + 14600, { live: false, stats: { complete: true, state: 'completedSuccess' }, sess: {} })), 'idle', '性能域说这个会话有轮次（哪怕没有有效请求）：不算空');
  // 信封明确说没有任何请求与轮次、统计帧也没有速度：才是空
  assert.equal(input(NOW + 14700, { sid: 'sess_b', sess: {}, enrichWant: true }).enrich.state, 'loading');
  c.requests[c.requests.length - 1].done({ ok: true, perf: { v: 1, ok: true, data: { session_id: 'sess_b', latest_request: null, turn: null, session: { requests: 0, turns: 0 } } } });
  const nothing = input(NOW + 14800, { sid: 'sess_b', sess: {} });
  assert.equal(nothing.enrich.state, 'ready');
  assert.equal(nothing.hasData, false);
  assert.equal(c.zuHudDecide(input(NOW + 14800, { sid: 'sess_b', sess: {}, live: false, stats: { complete: true, state: 'completedSuccess' } })), 'empty');
  // 统计帧自己有速度：性能域说没有也算有数据（两个来源取并集）
  assert.equal(c.zuHudDecide(input(NOW + 14900, { sid: 'sess_b', sess: { avg_tps: 1 }, live: false, stats: { complete: true, state: 'completedSuccess' } })), 'idle');
  assert.equal(c.zuHudDecide(input(NOW + 14950, { sid: 'sess_b', sess: { last: { tps: 1 } }, live: false, stats: { complete: true, state: 'completedSuccess' } })), 'idle');
  // 只有最近一轮的耗时构成（没有有效请求）：也算有数据
  assert.equal(input(NOW + 15000, { sid: 'sess_c', sess: {}, enrichWant: true }).enrich.state, 'loading');
  c.requests[c.requests.length - 1].done({ ok: true, perf: { v: 1, ok: true, data: { session_id: 'sess_c', latest_request: null, turn: { wall_ms: 1000 }, session: { requests: 0, turns: 0 } } } });
  assert.equal(c.zuHudDecide(input(NOW + 15100, { sid: 'sess_c', sess: {}, live: false, stats: { complete: true, state: 'completedSuccess' } })), 'idle');
});

/* ==================== V4.1（Interactive Request Timeline）====================
 * 信封的 requests（趋势数据池）与 turns（耗时构成池）由 zusage.py perf snapshot 给；这里直接喂信封，验「信封 → 选择 → 模型」
 * 与交互状态机。真实链路（真实 zusage.py → 真实性能域 → 页面）在 tests/overlay-hud-browser.test.cjs。 */
const reqItem = (id, at, tps, more) => Object.assign({ id, at, turn_id: 't1', provider_id: 'p', model_id: 'GLM-5.3-FlashX', window_from: 'first_token',
  tps, ttft_ms: 1000, gen_ms: 5000, output_tokens: 500, e2e_ms: 7000, first_token_at: at - 6000, baseline: null }, more || {});
const reqEnvelope = (items, extra) => ({ state: 'ready', reason: '', data: Object.assign({ session_id: 's',
  latest_request: items.length ? Object.assign({}, items[items.length - 1], { status: 'completed' }) : null,
  trend: null, turn: null, baseline: null, tools: null, session: { requests: items.length, turns: 1 },
  requests: { limit: 10, n: items.length, truncated: false, items }, turns: [] }, extra || {}) });
const doneInput = (c, enrich, extra) => liveInput(Object.assign({ live: false, fmt: fmtOf(c), sess: { avg_tps: 128.8 }, enrich }, extra || {}));

test('V4.1 视图纪律补位：历史请求只认自己的 as-of 基准（不被信封顶层 baseline 顶替）；单模型隐藏图例；没有设置中心就不出「性能洞察」；就地刷新成趋势图后补上可聚焦；速度标签首尾不超出绘图区', () => {
  const c = makeCtx();
  // 真实信封里两样都在：顶层 baseline（最新请求那一组、算到「现在」）与逐条的 as-of 基准。历史请求只认自己那份
  const both = reqEnvelope([
    reqItem('p', NOW - 30000, 100, { baseline: { n: 40, tps_p50: 80, ttft_p50: 900, ttft_p90: 2000 } }),
    reqItem('q', NOW - 10000, 150, { baseline: { n: 40, tps_p50: 200, ttft_p50: 900, ttft_p90: 2000 } })],
    { baseline: { window_days: 7, n: 99, truncated: false, ttft_ms: { p50: 1, p90: 2, n: 99 }, tps: { p50: 300, n: 99 } } });
  assert.equal(c.zuHudModel(doneInput(c, both, { selId: 'p' })).sideV, '↑25.0%', '(100 − 80) / 80：p 自己的 as-of 基准，不是顶层那份「到现在」的 300（否则是 ↓66.7%）');
  assert.equal(c.zuHudModel(doneInput(c, both)).sideV, '↓25.0%', '(150 − 200) / 200：最新一条同样走逐条基准（否则是 ↓50.0%）');
  // DOM 侧
  const mk = (tag) => { const set = new Set(); const e = { tag, tagName: String(tag).toUpperCase(), attrs: {}, children: [], hidden: false, style: {}, listeners: {}, clientWidth: 200, clientHeight: 70, offsetWidth: 30, offsetHeight: 17,
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
    appendChild(x) { this.children.push(x); }, removeChild(x) { this.children.splice(this.children.indexOf(x), 1); },
    querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.children.filter(x => x.classList && x.classList.contains(cls)); },
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); } };
    e.classList = { contains: x => set.has(x), add(x) { set.add(x); }, toggle(x, on) { if (on === undefined) on = !set.has(x); if (on) set.add(x); else set.delete(x); return on; } };
    Object.defineProperty(e, 'className', { get() { return Array.from(set).join(' '); }, set(v) { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => set.add(x)); } });
    Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; } });
    Object.defineProperty(e, 'innerHTML', { get() { return this._h || ''; }, set(v) { this._h = v; } });
    return e; };
  c.document = { createElement: tag => mk(tag), createElementNS: (ns, tag) => mk(tag), querySelectorAll: () => [] };
  const fields = {};
  for (const f of ['title', 'stateLabel', 'pin', 'line2', 'time', 'hero', 'unit', 'side', 'sideV', 'sideL', 'cap', 'cap2', 'chart', 'chartCap', 'axMax', 'axMin', 'axStart', 'legend', 'plot',
    'lead', 'scopeReq', 'scopeTurn', 'wall', 'center', 'note', 'm0l', 'm0v', 'm1l', 'm1v', 'm2l', 'm2v', 'body']) { fields[f] = mk('div'); fields[f].setAttribute('data-zu-hud-f', f); }
  fields.stateLabel.parentNode = mk('span');
  const root = mk('div'); root.classList.add('zu-perf-hud');
  root.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? Object.keys(fields).map(k => fields[k]) : []);
  fields.plot.closest = sel => (sel === '.zu-perf-hud' ? root : null);
  const container = { querySelector: sel => (sel === '.zu-perf-hud' ? root : null) };
  const hud = c.zuHudState();
  // 浮层常是先按「读取中」画出来（没有趋势图、没有入口），回包后就地刷新
  c.zuHudSync(container, c.zuHudModel(doneInput(c, { state: 'none', reason: '', data: null })), hud);
  assert.equal(fields.center.hidden, true, '实例没说设置中心在场：不出「性能洞察 ›」，不留一个点了没反应的按钮');
  assert.equal(fields.legend.hidden, true);
  assert.equal(fields.chart.attrs.tabindex, undefined, '没有趋势图时绘图区不可聚焦');
  const pair = reqEnvelope([reqItem('a', NOW - 20000, 100), reqItem('b', NOW - 10000, 120)]);
  c.zuHudSync(container, c.zuHudModel(doneInput(c, pair, { centerAvail: true })), hud);
  assert.equal(fields.center.hidden, false, '设置中心在场：入口出现');
  assert.equal(fields.legend.hidden, true, '单模型：图例容器整体隐藏（节点还在，但不占位）');
  assert.equal(fields.chart.attrs.tabindex, '0', '就地刷新成趋势图后补上 tabindex（方向键从这里生效）');
  assert.equal(fields.chart.attrs.role, 'slider'); assert.equal(fields.chart.attrs['aria-hidden'], undefined, 'aria-hidden 撤掉');
  assert.equal(fields.chart.attrs['aria-valuemin'], '1'); assert.equal(fields.chart.attrs['aria-valuemax'], '2'); assert.equal(fields.chart.attrs['aria-valuenow'], '2', '读的是最新一条');
  // 速度标签的首尾避让：绘图区宽 200、标签宽 30 → 左缘不小于 17px、右缘不大于 183px
  hud.input = doneInput(c, pair); hud.model = c.zuHudModel(hud.input);
  c.zuHudHover(hud, fields.plot, 0);
  assert.equal(fields.plot.__zuHudVl.hidden, false); assert.equal(fields.plot.__zuHudVl.style.left, '17.0px', '最左的点（3%）：标签左缘不超出绘图区');
  assert.equal(fields.chart.attrs['aria-valuenow'], '1', '悬停同步改读屏的「第几条」');
  c.zuHudHover(hud, fields.plot, 1);
  assert.equal(fields.plot.__zuHudVl.style.left, '183.0px', '最右的点（97%）：标签右缘不超出绘图区');
  c.zuHudSync(container, c.zuHudModel(doneInput(c, reqEnvelope([reqItem('a', NOW - 20000, 100), reqItem('b', NOW - 10000, 120, { model_id: 'GLM-5.4' })]))), hud);
  assert.equal(fields.legend.hidden, false, '两个模型：图例出现');
  // 顶层提示行（V4 以来只写不显示的通道，第二轮审查补上）：固定节点，有话才显示
  const retried = reqEnvelope([reqItem('a', NOW - 20000, 100), reqItem('b', NOW - 10000, 120, { model_id: 'GLM-5.4' })]);
  retried.data.latest_request.retry_count = 2;
  assert.equal(fields.note.hidden, true, '没有话就隐藏，不占位');
  fields.plot.__zuHudRect = { left: 0, width: 200 };
  c.zuHudSync(container, c.zuHudModel(doneInput(c, retried)), hud);
  assert.equal(fields.note.hidden, false); assert.match(fields.note.textContent, /最近一次请求经历 2 次重试/, '提示行真的显示出来');
  assert.equal(fields.plot.__zuHudRect, null, '任何一次同步都可能改了高度或位置：绘图区几何缓存一律作废（下一次指针移动重量）');
  c.zuHudSync(container, c.zuHudModel(doneInput(c, pair)), hud);
  assert.equal(fields.note.hidden, true); assert.equal(fields.note.textContent, '', '话说完了就隐藏');
});

test('V4.1 查看历史时实时态一律让位：重试、工具组、技能不劫持面板（标签如实、内容是完成态）；纵轴小值刻度；at 缺失的时间行；自相矛盾的请求构成标不完整', () => {
  const c = makeCtx();
  const items = [reqItem('a', NOW - 30000, 100), reqItem('b', NOW - 10000, 70.5)];
  const live = extra => Object.assign({ live: true, fmt: fmtOf(c), stats: { complete: false, startedAt: NOW - 9000 }, enrich: reqEnvelope(items), ring: { n: 0, pts: [], min: 0, max: 0 } }, extra);
  for (const [key, extra, stateHero] of [
    ['retry', { errCount: 2 }, '2'],
    ['toolgroup', { speedView: { kind: 'toolgroup', elapsedMs: 3000 } }, '03s'],
    ['skill', { speedView: { kind: 'skill', toolName: 'NotARealTool', elapsedMs: 3000 } }, '03s'],
  ]) {
    const state = c.zuHudModel(liveInput(live(extra)));
    assert.equal(state.state, key, '（前提）没有选择时是实时态'); assert.equal(state.view, 'state'); assert.equal(state.hero, stateHero, '（前提）实时态的主值');
    assert.equal(state.chart.mode, 'none', '（前提）实时态不画请求趋势');
    const hist = c.zuHudModel(liveInput(live(Object.assign({}, extra, { selId: 'a', hoverIdx: 0 }))));
    assert.equal(hist.state, key, '真实状态属性不变'); assert.equal(hist.view, 'history'); assert.equal(hist.label, '历史请求');
    assert.equal(hist.hero, '100.0', `${key}：查看历史时主值是所选请求的速度，不是实时态的「${stateHero}」`);
    assert.equal(hist.unit, ' t/s'); assert.equal(hist.chart.mode, 'trend', '趋势图在'); assert.equal(hist.scope, 'turn');
    assert.deepEqual(plain(hist.metrics.map(x => x.value)), ['1.0s', '5.0s', '500'], '三项指标同取所选请求');
    const locked = c.zuHudModel(liveInput(live(Object.assign({}, extra, { selId: 'a', selLock: true, hoverIdx: -1 }))));
    assert.equal(locked.label, '已锁定请求'); assert.equal(locked.hero, '100.0');
  }
  // 纵轴刻度：小于 1 的值给两位小数（0.29／0.31 不再都显示成 0.3）
  assert.equal(c.zuHudAxText(0.29), '0.29'); assert.equal(c.zuHudAxText(0.31), '0.31'); assert.equal(c.zuHudAxText(0.049), '0.05'); assert.equal(c.zuHudAxText(0.051), '0.05');
  assert.equal(c.zuHudAxText(1.5), '1.5'); assert.equal(c.zuHudAxText(8.3), '8.3'); assert.equal(c.zuHudAxText(135), '135'); assert.equal(c.zuHudAxText(NaN), '');
  const tiny = c.zuHudModel(doneInput(c, reqEnvelope([reqItem('t', NOW - 2000, 0.3)])));
  assert.deepEqual(plain([c.zuHudAxText(tiny.chart.lo), c.zuHudAxText(tiny.chart.hi)]), ['0.29', '0.31']);
  // at 缺失：时间行不留悬空的分隔符
  const noAt = c.zuHudModel(doneInput(c, reqEnvelope([reqItem('a', null, 100), reqItem('b', NOW - 10000, 120)]), { selId: 'a' }));
  assert.equal(noAt.time, '请求 1/2'); assert.equal(noAt.timeFull, '');
  // 自相矛盾的请求：等待＋生成超过端到端 → 标不完整并说明
  const seg = c.zuHudRequestSegments({ e2eMs: 6000, genMs: 5000, ttftMs: 3000, windowFrom: 'first_token' }, ms => (ms / 1000).toFixed(1) + 's');
  assert.equal(seg.partial, true, '等待 3s + 生成 5s > 端到端 6s：标不完整'); assert.deepEqual(plain(seg.segments.map(x => x.label)), ['等待', '生成'], '不出负的「其他」段');
});

test('V4.1 趋势池：跨模型取窗口内全部有效请求（A → B → A 不清空）；点等距铺开；图例按首次出现排序、用简称、取 V3 调色板的色且撞色顺延；纵轴取整留白', () => {
  const c = makeCtx();
  const at = k => NOW - (14 - k) * 60000;
  const items = [];
  for (let k = 1; k <= 14; k++) items.push(reqItem('mx' + k, at(k), 100 + 2.5 * k, { turn_id: 't' + Math.ceil(k / 4), model_id: k <= 5 || k >= 10 ? 'Mix-A' : 'Mix-B' }));
  const win = items.slice(4);   // 查询层只给窗口：mx5 … mx14（A、B×4、A×5）
  const m = c.zuHudModel(doneInput(c, reqEnvelope(win)));
  assert.equal(m.chart.mode, 'trend');
  assert.equal(m.chart.n, 10);
  assert.equal(m.chart.src, 'requests');
  assert.deepEqual(plain(m.chart.pts.map(p => p.y)), [112.5, 115, 117.5, 120, 122.5, 125, 127.5, 130, 132.5, 135]);
  assert.deepEqual(plain(m.chart.pts.map(p => p.x.toFixed(3))), ['0.000', '0.111', '0.222', '0.333', '0.444', '0.556', '0.667', '0.778', '0.889', '1.000'], '按请求顺序等距，不按时间间距');
  assert.deepEqual(plain(m.chart.pts.map(p => p.key)), ['p\x1fMix-A', 'p\x1fMix-B', 'p\x1fMix-B', 'p\x1fMix-B', 'p\x1fMix-B', 'p\x1fMix-A', 'p\x1fMix-A', 'p\x1fMix-A', 'p\x1fMix-A', 'p\x1fMix-A']);
  assert.deepEqual(plain(m.chart.legend.map(l => [l.name, l.short, l.provider])), [['Mix-A', 'Mix-A', 'p'], ['Mix-B', 'Mix-B', 'p']], '只列窗口里出现的模型，按首次出现（旧 → 新）排序；只共享「Mix」太短不缩写');
  assert.deepEqual(plain(m.chart.legend.map(l => l.color)), [c.spd3Color('p\x1fMix-A'), c.spd3Color('p\x1fMix-B')], '数据点与图例的颜色直接取 V3 的固定映射');
  assert.deepEqual(plain(m.chart.legend.map(l => l.color)), ['#22d3ee', '#34d399']);
  assert.equal(m.hero, '135.0', '默认讲最新那条');
  assert.equal(m.line2, 'Mix-A');
  assert.equal(m.time, c.zuHudStamp(at(14), NOW) + ' · 请求 10/10');
  assert.equal(m.chart.xStart, c.zuHudStamp(at(5), NOW), '横轴左端是窗口内最早一条的钟点');
  assert.equal(m.chart.selIdx, 9); assert.equal(m.chart.hovering, false); assert.equal(m.chart.locked, false);
  assert.deepEqual(plain([m.chart.lo, m.chart.hi]), [110, 140], '最低 112.5 向下取整到 110、最高 135 向上取整到 140');
  assert.equal(m.sideV, '基准建立中', '信封没给基准：如实说在建立，趋势照画');
  assert.equal(m.sideTone, 'dim');
  win[9].baseline = { n: 10, tps_p50: 112.5, ttft_p50: 1000, ttft_p90: null };
  const m2 = c.zuHudModel(doneInput(c, reqEnvelope(win)));
  assert.equal(m2.sideV, '↑20.0%', '同模型基准 112.5：(135 − 112.5) / 112.5');
  assert.equal(m2.sideL, '较同模型中位速度');
  assert.equal(m2.sideTone, '');
  // 三个模型：FlashX 与 Flash 在 V3 的 10 色哈希里撞色（都是 #a3e635）——按身份键排序，后者顺延到调色板里下一个没用过的颜色
  const tri = c.zuHudModel(doneInput(c, reqEnvelope([
    reqItem('a', NOW - 30000, 120, { model_id: 'GLM-5.3-FlashX' }), reqItem('b', NOW - 20000, 205, { model_id: 'GLM-5.4' }), reqItem('c', NOW - 10000, 70.5, { model_id: 'GLM-5.3-Flash' })])));
  assert.deepEqual(plain(tri.chart.legend.map(l => [l.short, l.color])), [['FlashX', '#fb923c'], ['GLM-5.4', '#a78bfa'], ['Flash', '#a3e635']]);
  assert.equal(c.spd3Color('p\x1fGLM-5.3-FlashX'), '#a3e635', '（对照：不处理就会撞色）');
  assert.deepEqual(plain([tri.chart.lo, tri.chart.hi]), [70, 210]);
  // 不按模型过滤：最新模型只有 1 条有效请求，此前的历史照常在
  const single = c.zuHudModel(doneInput(c, reqEnvelope([reqItem('x1', NOW - 30000, 100, { model_id: 'Old' }), reqItem('x2', NOW - 20000, 110, { model_id: 'Old' }),
    reqItem('y1', NOW - 10000, 90, { model_id: 'New', baseline: { n: 1, tps_p50: null } })])));
  assert.equal(single.chart.n, 3);
  assert.equal(single.hero, '90.0');
  assert.equal(single.sideV, '基准建立中', '当前模型只有 1 个样本：基准降级，趋势不藏');
  assert.deepEqual(plain(single.chart.legend.map(l => l.name)), ['Old', 'New']);
});

test('V4.1 请求选择：悬停或锁定某条请求后，模型、主值与档位、请求 N/M、三项指标、基准、耗时构成同取该请求；会话均速不变；标签如实', () => {
  const c = makeCtx();
  const items = [
    reqItem('r1', NOW - 50000, 40, { model_id: 'Model-Slow', ttft_ms: null, gen_ms: 1000, output_tokens: 40, e2e_ms: 3000, first_token_at: null }),
    reqItem('r2', NOW - 40000, 175.5, { model_id: 'Model-Fast', ttft_ms: 5900, gen_ms: 46400, output_tokens: 3269, e2e_ms: 52600, first_token_at: NOW - 40000 - 46400,
      baseline: { n: 12, tps_p50: 200, ttft_p50: 1000, ttft_p90: null } }),
    reqItem('r3', NOW - 10000, 126.5, { model_id: 'Model-Fast', ttft_ms: 6400, gen_ms: 1000, output_tokens: 175, e2e_ms: 7400, baseline: { n: 30, tps_p50: 172.3, ttft_p50: 1000, ttft_p90: null } }),
  ];
  const view = extra => c.zuHudModel(doneInput(c, reqEnvelope(items), extra));
  const d = view();
  assert.equal(d.hero, '126.5');
  assert.equal(d.time, c.zuHudStamp(NOW - 10000, NOW) + ' · 请求 3/3');
  assert.equal(d.sideV, '↓26.6%', '(126.5 − 172.3) / 172.3');
  assert.equal(d.label, '最近完成'); assert.equal(d.view, 'state'); assert.equal(d.color, 'success');
  const h = view({ selId: 'r2', hoverIdx: 1 });
  assert.equal(h.hero, '175.5');
  assert.equal(h.bandCls, c.tpsBand(175.5).cls, '档位跟着所选请求重算');
  assert.notEqual(h.bandCls, d.bandCls);
  assert.equal(h.heroColor, '', '速度主值只走十档色，不叠状态色');
  assert.equal(h.cap, c.tpsBandText(c.tpsBand(175.5)));
  assert.equal(h.line2, 'Model-Fast');
  assert.equal(h.time, c.zuHudStamp(NOW - 40000, NOW) + ' · 请求 2/3');
  assert.match(h.timeFull, /\d{4}/, '完整时间留给 title 与读屏');
  assert.deepEqual(plain(h.metrics.map(x => x.value)), ['5.9s', '46.4s', '3,269'], '首字延迟、生成耗时、有效输出（千位分隔）同取 r2');
  assert.equal(h.sideV, '↓12.3%', '(175.5 − 200) / 200：r2 自己的基准');
  assert.equal(h.label, '历史请求'); assert.equal(h.view, 'history'); assert.equal(h.state, 'idle'); assert.equal(h.color, 'info');
  assert.equal(h.chart.selIdx, 1); assert.equal(h.chart.hovering, true); assert.equal(h.chart.locked, false);
  assert.equal(h.cap2, '会话均速 128.8 t/s'); assert.equal(d.cap2, h.cap2, '会话均速是会话的，不随选择变化');
  const last = view({ selId: 'r3', hoverIdx: 2 });
  assert.equal(last.label, '最近完成', '悬停最新那条不算「历史」'); assert.equal(last.view, 'history'); assert.equal(last.color, 'success');
  const k = view({ selId: 'r3', selLock: true, hoverIdx: -1 });
  assert.equal(k.label, '已锁定请求'); assert.equal(k.color, 'info'); assert.equal(k.chart.locked, true); assert.equal(k.chart.hovering, false); assert.equal(k.hero, '126.5');
  const s = view({ selId: 'r1', hoverIdx: 0 });
  assert.equal(s.hero, '40.0'); assert.equal(s.line2, 'Model-Slow');
  assert.deepEqual(plain(s.metrics.map(x => x.value)), ['—', '1.0s', '40'], '没有首字延迟就留「—」，不当作 0');
  assert.equal(s.sideV, '基准建立中'); assert.equal(s.sideTone, 'dim');
  assert.equal(view({ selId: 'not-in-window' }).hero, '126.5', '选择不在窗口里：回到最新');
  assert.equal(view({ selId: 'not-in-window' }).view, 'state');
});

test('V4.1 基准与趋势解耦：基准只按所选请求自己的（同模型、as-of）；别的模型有基准也不顶替', () => {
  const c = makeCtx();
  const m = c.zuHudModel(doneInput(c, reqEnvelope([
    reqItem('a', NOW - 20000, 100, { model_id: 'A', baseline: { n: 3, tps_p50: null, ttft_p50: null, ttft_p90: null } }),
    reqItem('b', NOW - 10000, 150, { model_id: 'B', baseline: { n: 40, tps_p50: 120, ttft_p50: 900, ttft_p90: 2000 } })]), { selId: 'a' }));
  assert.equal(m.hero, '100.0');
  assert.equal(m.chart.mode, 'trend', 'a 的同模型样本不足：趋势照画');
  assert.equal(m.sideV, '基准建立中', '不拿 B 的基准给 A 用');
  const b = c.zuHudModel(doneInput(c, reqEnvelope([
    reqItem('a', NOW - 20000, 100, { model_id: 'A' }), reqItem('b', NOW - 10000, 150, { model_id: 'B', baseline: { n: 40, tps_p50: 120, ttft_p50: 900, ttft_p90: 2000 } })]), { selId: 'b' }));
  assert.equal(b.sideV, '↑25.0%', '(150 − 120) / 120');
});

test('V4.1 查看历史：实时态带着请求选择才切到完成态布局（真实状态属性不变、标题与标签如实）；没有选择时实时态原样', () => {
  const c = makeCtx();
  const items = [reqItem('a', NOW - 30000, 100, { model_id: 'M1' }), reqItem('b', NOW - 20000, 180, { model_id: 'M2' })];
  const base = { live: true, stats: { complete: false, startedAt: NOW - 5000 }, speedView: { kind: 'estimate', speedValue: 60, cls: c.tpsBand(60).cls }, fmt: fmtOf(c),
    enrich: reqEnvelope(items), ring: { n: 0, pts: [], min: 0, max: 0 } };
  const live = c.zuHudModel(liveInput(base));
  assert.equal(live.state, 'generate'); assert.equal(live.view, 'state'); assert.equal(live.title, '实时性能'); assert.equal(live.label, '生成中');
  assert.equal(live.chart.mode, 'none', '没有采样就不画图（原样）'); assert.equal(live.scope, ''); assert.equal(live.hero, '60.0'); assert.equal(live.unit, '估算 t/s');
  const hist = c.zuHudModel(liveInput(Object.assign({}, base, { selId: 'a', hoverIdx: 0 })));
  assert.equal(hist.state, 'generate', '真实状态不变');
  assert.equal(hist.view, 'history'); assert.equal(hist.title, '生成性能'); assert.equal(hist.label, '历史请求');
  assert.equal(hist.chart.mode, 'trend'); assert.equal(hist.chart.n, 2); assert.equal(hist.scope, 'turn');
  assert.equal(hist.hero, '100.0'); assert.equal(hist.heroColor, '', '所选请求的速度不叠「生成中」的状态色'); assert.equal(hist.unit, ' t/s');
  assert.deepEqual(plain(hist.metrics.map(x => x.label)), ['首字延迟', '生成耗时', '有效输出']);
  const lock = c.zuHudModel(liveInput(Object.assign({}, base, { selId: 'b', selLock: true, hoverIdx: -1 })));
  assert.equal(lock.label, '已锁定请求'); assert.equal(lock.hero, '180.0'); assert.equal(lock.state, 'generate');
});

test('V4.1 耗时构成：默认所属轮次，按所选请求的轮取（同一轮的请求看到同一份整轮构成）；请求模式取自身时间线，start 窗不重复计等待、缺首字不出等待段', () => {
  const c = makeCtx();
  const t1 = { turn_id: 't1', wall_ms: 52600, composition: { generation: 46400, waiting: 5900, tool: 0, other: 300, overlap: 0, unknown: 0 }, coverage: { partial: false } };
  const t2 = { turn_id: 't2', wall_ms: 90000, composition: { generation: 60000, waiting: 0, tool: 30000, other: 0, overlap: 0, unknown: 0 }, coverage: { partial: true } };
  const items = [reqItem('a', NOW - 50000, 100, { turn_id: 't1', ttft_ms: 5900, gen_ms: 46400, output_tokens: 3269, e2e_ms: 52600, first_token_at: NOW - 50000 - 46400 }),
    reqItem('b', NOW - 40000, 110, { turn_id: 't1' }), reqItem('c', NOW - 10000, 120, { turn_id: 't2', window_from: 'start', ttft_ms: 3000, gen_ms: 20000, e2e_ms: 21000 }),
    reqItem('d', NOW - 5000, 130, { turn_id: 't9' }), reqItem('e', NOW - 1000, 140, { turn_id: null, ttft_ms: null, first_token_at: null })];
  const env = () => reqEnvelope(items, { turns: [t1, t2], turn: t2 });
  const turn = selId => c.zuHudModel(doneInput(c, env(), { selId }));
  const a = turn('a'), b = turn('b'), cc = turn('c');
  assert.equal(a.scope, 'turn', '默认看所属轮次');
  assert.equal(a.body.kind, 'segment');
  assert.deepEqual(plain(a.body.segments.map(x => [x.label, x.ms, x.color])), [['生成', 46400, 'success'], ['等待', 5900, 'warning'], ['其他与未知', 300, 'faint']], '整轮的互斥分桶，不是单条请求的');
  assert.deepEqual(plain(a.body.segments.map(x => x.text)), ['46.4s', '5.9s', '0.3s'], '整轮各段与请求模式同一个时长格式');
  assert.equal(a.body.wallText, '52.6s', '整轮耗时与各段同一格式');
  assert.equal(a.body.partial, false);
  assert.deepEqual(plain(b.body), plain(a.body), '同一轮的另一条请求：整轮构成一致');
  assert.deepEqual(plain(cc.body.segments.map(x => x.label)), ['生成', '工具'], '换到别的轮：构成跟着换');
  assert.equal(cc.body.wallText, '1:30');
  assert.equal(cc.body.partial, true, '轮的覆盖不完整照样标出');
  assert.match(turn('d').body.text, /所属轮次还没有耗时构成/, '轮未结束或宿主没有记录：如实说');
  assert.match(turn('e').body.text, /没有所属轮次的记录/);
  const req = selId => c.zuHudModel(doneInput(c, env(), { selId, segMode: 'request' }));
  const ra = req('a');
  assert.equal(ra.scope, 'request');
  assert.deepEqual(plain(ra.body.segments.map(x => [x.label, x.ms, x.text])), [['等待', 5900, '5.9s'], ['生成', 46400, '46.4s'], ['其他', 300, '0.3s']], '之和＝请求端到端 52.6s；时长与「首字延迟」同一格式');
  assert.equal(ra.body.wallText, '52.6s');
  assert.equal(ra.body.partial, false);
  const rb = req('b');
  assert.deepEqual(plain(rb.body.segments.map(x => [x.label, x.ms, x.text])), [['等待', 1000, '1.0s'], ['生成', 5000, '5.0s'], ['其他', 1000, '1.0s']]);
  assert.equal(rb.body.wallText, '7.0s');
  assert.deepEqual(plain(req('c').body.segments.map(x => [x.label, x.ms])), [['生成', 20000], ['其他与未知', 1000]], 'start 窗（思考前置）：等待落在生成窗口之内，不另计');
  assert.equal(req('c').body.wallText, '21.0s');
  assert.equal(req('c').body.partial, false, 'start 窗的请求各段之和＝端到端：构成是完整的，不标「不完整」（推理模型的常态）');
  assert.deepEqual(plain(req('e').body.segments.map(x => [x.label, x.ms])), [['生成', 5000], ['其他与未知', 2000]], '首字时刻拿不到：不出「等待」段，余量记「其他与未知」');
  assert.equal(req('e').body.partial, true);
  assert.match(req('e').body.note, /^这条请求缺首字或起止时刻/, '请求范围的提示说的是这一条请求，不是「部分请求或工具」');
});

test('V4.1 空态表：0 个样本「暂无生成速度记录」不画图；1 个样本画真实单点；2 个样本两点一线；读取中与降级沿用原文案', () => {
  const c = makeCtx();
  const zero = c.zuHudModel(doneInput(c, reqEnvelope([])));
  assert.equal(zero.chart.mode, 'none'); assert.equal(zero.chart.cap, '暂无生成速度记录');
  assert.equal(zero.hero, '—'); assert.equal(zero.time, ''); assert.equal(zero.sideV, ''); assert.equal(zero.label, '最近完成');
  assert.deepEqual(plain(zero.metrics.map(x => x.value)), ['—', '—', '—']);
  assert.match(zero.body.text, /还没有有效的请求，暂无耗时构成/);
  const one = c.zuHudModel(doneInput(c, reqEnvelope([reqItem('solo', NOW - 20000, 100, { model_id: 'Solo' })])));
  assert.equal(one.chart.mode, 'trend'); assert.equal(one.chart.n, 1);
  assert.deepEqual(plain(one.chart.pts.map(p => [p.x, p.y])), [[1, 100]], '单点落在最右（它就是「最近」），不造第二个点');
  assert.deepEqual(plain([one.chart.lo, one.chart.hi]), [90, 110], '单点：上下各让一档');
  assert.equal(one.time, c.zuHudStamp(NOW - 20000, NOW) + ' · 请求 1/1');
  assert.equal(one.chart.legend.length, 1);
  const two = c.zuHudModel(doneInput(c, reqEnvelope([reqItem('p', NOW - 20000, 100), reqItem('q', NOW - 10000, 120)])));
  assert.equal(two.chart.n, 2); assert.deepEqual(plain(two.chart.pts.map(p => p.x)), [0, 1]);
  const loading = c.zuHudModel(doneInput(c, { state: 'loading', reason: '', data: null }));
  assert.equal(loading.chart.cap, '读取请求级趋势…'); assert.equal(loading.body.text, '正在读取请求级明细…');
  const off = c.zuHudModel(doneInput(c, { state: 'unavailable', reason: 'restart_required', data: null }));
  assert.equal(off.chart.cap, '趋势需要性能域的请求级数据'); assert.match(off.body.text, /完全退出并重启 ZCode/);
});

test('V4.1 纯函数：模型简称、纵轴上下界、请求钟点、横坐标取最近请求、有效输出千位分隔、旧信封回退', () => {
  const c = makeCtx();
  assert.deepEqual(plain(c.zuHudShortNames(['GLM-5.3-FlashX', 'GLM-5.4', 'GLM-5.3-Flash'])), ['FlashX', 'GLM-5.4', 'Flash']);
  assert.deepEqual(plain(c.zuHudShortNames(['claude-3-5-sonnet', 'claude-3-5-haiku', 'gpt-4o'])), ['sonnet', 'haiku', 'gpt-4o']);
  assert.deepEqual(plain(c.zuHudShortNames(['x-longprefix-one', 'x-longprefix-two'])), ['one', 'two']);
  assert.deepEqual(plain(c.zuHudShortNames(['a-b-c', 'a-b-c'])), ['a-b-c', 'a-b-c'], '完全同名就不缩写');
  assert.deepEqual(plain(c.zuHudShortNames(['Model-Fast'])), ['Model-Fast']);
  // 模型身份键与 V3 同规则：provider 在场是 provider\x1fmodel，缺失是空段 \x1fmodel（经典速度卡的 mkeys 同键），同一身份跨面板同色
  assert.equal(c.zuHudModelKey({ provider: 'p', model: 'M' }), 'p\x1fM');
  assert.equal(c.zuHudModelKey({ provider: '', model: 'M' }), '\x1fM');
  assert.equal(c.zuHudModelKey({ provider: '', model: '' }), '\x1f', '供应商与模型都缺：退化键 \x1f，与 Python 侧 mkeys 对双空行的产出同键（图例显示「模型未知」）');
  const unknown = c.zuHudLegend([{ provider: '', model: '' }, { provider: '', model: '' }]);
  assert.deepEqual(plain(unknown.map(l => [l.key, l.name])), [['\x1f', '模型未知']], '双空行共享同一个身份、图例只一项');
  // 同名不同供应商：是两个身份（复合键），图例两项、各有各的颜色；A → B → A 里 A 只占一项
  const sameName = c.zuHudLegend([{ provider: 'p1', model: 'M' }, { provider: 'p2', model: 'M' }, { provider: 'p1', model: 'M' }]);
  assert.deepEqual(plain(sameName.map(l => l.key)), ['p1\x1fM', 'p2\x1fM'], '按复合身份键区分，不按显示名合并');
  assert.deepEqual(plain(sameName.map(l => l.name)), ['M', 'M'], '显示名照旧是模型名（供应商在 title 里）');
  assert.notEqual(sameName[0].color, sameName[1].color, '两个身份在窗口里必不同色（撞色顺延）');
  assert.equal(sameName[0].short, 'M', '撞名的简称退回全名');
  const noProv = c.zuHudModel(doneInput(c, reqEnvelope([reqItem('a', NOW - 20000, 100, { provider_id: null }), reqItem('b', NOW - 10000, 120, { provider_id: '', model_id: 'Solo' })])));
  assert.deepEqual(plain(noProv.chart.pts.map(p => p.key)), ['\x1fGLM-5.3-FlashX', '\x1fSolo']);
  assert.deepEqual(plain(noProv.chart.legend.map(l => l.color)), [c.spd3Color('\x1fGLM-5.3-FlashX'), c.spd3Color('\x1fSolo')], 'provider 缺失的身份取色与经典速度卡的 mkeys 键一致');
  assert.notEqual(c.spd3Color('\x1fGLM-5.3-FlashX'), c.spd3Color('n\x1fGLM-5.3-FlashX'), '（对照）按名称退化的键是另一种颜色——所以不能用它');
  const b = (lo, hi) => { const r = c.zuHudBounds(lo, hi); return [r.lo, r.hi]; };
  assert.deepEqual(b(70.5, 205), [70, 210]);
  assert.deepEqual(b(120, 120), [110, 130], '全部同速：线落在正中');
  assert.deepEqual(b(1265, 9800), [1200, 9800]);
  assert.deepEqual(b(8.3, 205), [8.3, 210], '两端各自取整，小值保留一位小数');
  assert.deepEqual(b(0, 0), [0, 0.1], '全部为 0：上下各让一档后下界不落到负数');
  assert.deepEqual(b(0, 0.3), [0, 0.3]); assert.deepEqual(b(0.5, 0.5), [0.49, 0.51]);
  assert.deepEqual(b(1e6, 1e6), [9e5, 11e5]); assert.deepEqual(b(100.04, 100.04), [90.04, 110.04], '全部同速且不在整档上：靠取整并不对称（100 → 110），所以同样上下各让一档、线居中');
  assert.equal(c.zuHudStamp(NOW - 60000, NOW), c.zuHudClock(NOW - 60000), '当天只给时分');
  assert.match(c.zuHudStamp(NOW - 2 * 86400000, NOW), /^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/, '跨日补月日');
  assert.match(c.zuHudStamp(NOW - 400 * 86400000, NOW), /^\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}$/, '跨年补年');
  assert.equal(c.zuHudStamp(null, NOW), ''); assert.equal(c.zuHudStamp(-1, NOW), '');
  const ten = { n: 10 };
  assert.equal(c.zuHudNearest(ten, 0), 0); assert.equal(c.zuHudNearest(ten, 1), 9); assert.equal(c.zuHudNearest(ten, -1), 0); assert.equal(c.zuHudNearest(ten, 2), 9);
  assert.equal(c.zuHudNearest(ten, 0.04), 0); assert.equal(c.zuHudNearest(ten, 0.96), 9, '两端留白之内也算首尾');
  assert.equal(c.zuHudNearest(ten, 0.5), 5); assert.equal(c.zuHudNearest(ten, 0.2), 2, '不要求点中圆点：落在两点之间取近的');
  assert.equal(c.zuHudNearest({ n: 1 }, 0.37), 0); assert.equal(c.zuHudNearest({ n: 0 }, 0.5), -1); assert.equal(c.zuHudNearest(null, 0.5), -1);
  assert.equal(c.zuHudTokText(3269, c.fmt), '3,269'); assert.equal(c.zuHudTokText(500, c.fmt), '500'); assert.equal(c.zuHudTokText(23456, c.fmt), '23,456'); assert.equal(c.zuHudTokText(0, c.fmt), '0');
  assert.equal(c.zuHudTokText(100000, c.fmt), c.fmt(100000), '十万以上交给统一格式器压缩');
  assert.equal(c.zuHudTokText(175.5, c.fmt), c.fmt(175.5)); assert.equal(c.zuHudTokText(null, c.fmt), c.fmt(null));
  // 旧信封（没有 requests）：退回同组 trend，只有最近一条配顶层 baseline，顶层 turn 进耗时构成池
  const legacy = { state: 'ready', reason: '', data: { trend: { group: { provider_id: 'p', model_id: 'M' }, samples: [sample('a', NOW - 5000, 100), sample('b', NOW - 4000, 110)] },
    baseline: { tps: { p50: 105, n: 20 } }, turn: { turn_id: 'tt', wall_ms: 1 } } };
  const pool = c.zuHudPool(legacy);
  assert.equal(pool.src, 'trend');
  assert.deepEqual(plain(pool.items.map(x => [x.id, x.model, x.baseline ? x.baseline.tps_p50 : null])), [['a', 'M', null], ['b', 'M', 105]]);
  assert.deepEqual(Object.keys(pool.turns), ['tt']);
  assert.equal(c.zuHudPool({ state: 'loading', data: null }).items.length, 0);
  assert.equal(c.zuHudPool(null).src, 'none');
});

test('V4.1 选择的装配：换会话清选择；锁定的请求滑出窗口即释放，提示保持 8 秒；轮跑完时让请求级明细立刻过期；范围记住用户的选择', () => {
  const c = makeCtx();
  c.document = { querySelectorAll: () => [] };
  const hud = c.zuHudState();
  const items = [reqItem('a', NOW - 30000, 100), reqItem('b', NOW - 20000, 110), reqItem('c', NOW - 10000, 120)];
  const feed = data => { hud.enrich = 'ready'; hud.enrichData = data; hud.enrichSid = 's1'; hud.enrichPending = false; hud.enrichNextAt = NOW + 100000; };
  feed(reqEnvelope(items).data);
  const run = extra => c.zuHudPrepare(hud, liveInput(Object.assign({ now: NOW, sid: 's1', live: false, fmt: fmtOf(c), sess: {}, stats: null }, extra || {})));
  let input = run();
  assert.equal(input.enrich.state, 'ready');
  assert.equal(input.selId, ''); assert.equal(input.selLock, false); assert.equal(input.segMode, 'turn'); assert.equal(input.evicted, false);
  assert.equal(hud.input, input, '记住最近一次装配好的输入，供悬停时就地重算');
  hud.selId = 'b'; hud.lockId = 'b'; hud.selLock = true; hud.segMode = 'request';
  input = run();
  assert.equal(input.selId, 'b'); assert.equal(input.selLock, true); assert.equal(input.segMode, 'request');
  // 窗口滑动：b 不在了
  feed(reqEnvelope([reqItem('c', NOW - 10000, 120), reqItem('d', NOW - 5000, 130)]).data);
  input = run();
  assert.equal(hud.lockId, ''); assert.equal(hud.selLock, false); assert.equal(hud.selId, '', '释放并回到最新');
  assert.equal(input.evicted, true, '当拍置一次');
  assert.equal(input.evictedAt, NOW, '记下淘汰时刻');
  assert.match(c.zuHudModel(input).note, /已锁定的请求超出趋势窗口/);
  const later = run();
  assert.equal(later.evicted, false, '一次性标志只在那一拍');
  assert.match(c.zuHudModel(later).note, /已锁定的请求超出趋势窗口/, '提示行保持 8 秒：下一拍仍在，不是一闪而过');
  assert.notEqual(c.zuHudModel(run({ now: NOW + 7999 })).note, '');
  assert.equal(c.zuHudModel(run({ now: NOW + 8000 })).note, '', '到点撤下');
  // 最新请求带重试次数：那句写在最后，不能盖掉「为什么回到了最新请求」的解释
  {
    const again = reqEnvelope([reqItem('c', NOW - 10000, 120), reqItem('d', NOW - 5000, 130)]);
    again.data.latest_request.retry_count = 3;
    hud.lockId = 'c'; hud.selLock = true; hud.selId = 'c';
    feed(again.data);
    const slid = reqEnvelope([reqItem('e', NOW - 4000, 125)]);
    slid.data.latest_request.retry_count = 3;   // 窗口滑掉 c 的同时，最新请求带着重试次数
    feed(slid.data);
    const atEvict = run();
    assert.match(c.zuHudModel(atEvict).note, /已锁定的请求超出趋势窗口/);
    assert.match(c.zuHudModel(run()).note, /已锁定的请求超出趋势窗口/);
    assert.match(c.zuHudModel(run({ now: NOW + 8000 })).note, /最近一次请求经历 3 次重试/, '到点之后才轮到重试那句');
  }
  // 明细没到位（读取中）时不判淘汰
  hud.lockId = 'c'; hud.selLock = true; hud.selId = 'c';
  feed(reqEnvelope([reqItem('c', NOW - 10000, 120)]).data);
  c.zuHudPrepare(hud, liveInput({ now: NOW, sid: 's1', live: false, fmt: fmtOf(c), enrichWant: true, enrich: { state: 'none', data: null } }));   // 发出请求 → 读取中
  assert.equal(hud.lockId, 'c', '读取中窗口未知，不释放');
  // 换会话：清选择
  hud.enrich = 'ready'; hud.enrichPending = false;
  feed(reqEnvelope([reqItem('c', NOW - 10000, 120)]).data);
  input = run({ sid: 's2' });
  assert.equal(hud.selId, ''); assert.equal(hud.lockId, ''); assert.equal(input.selId, '');
  assert.equal(input.evictedAt, 0, '换会话：淘汰提示一并清掉');
  // 轮跑完回到最近完成：缓存立刻过期（下一次装配就去拿新完成的请求）
  hud.enrich = 'ready'; hud.state = 'generate'; hud.enrichNextAt = NOW + 100000;
  feed(reqEnvelope([reqItem('c', NOW - 10000, 120)]).data);
  c.zuHudPrepare(hud, liveInput({ now: NOW, sid: 's2', live: false, fmt: fmtOf(c), sess: {}, stats: null }));
  assert.equal(hud.state, 'idle');
  assert.equal(hud.enrichNextAt, 0);
});

test('V4.1 浮层内容：趋势图是可聚焦的滑块（共几条、现在第几条）；图例容器在绘图区上方；「性能洞察 ›」有设置中心才出现、点击由实例侧处理（外层不碰闭包内的设置中心）；设计上不要的元素不存在', () => {
  const c = makeCtx();
  const items = [reqItem('a', NOW - 30000, 120, { model_id: 'GLM-5.3-FlashX' }), reqItem('b', NOW - 20000, 205, { model_id: 'GLM-5.4' }), reqItem('c', NOW - 10000, 70.5, { model_id: 'GLM-5.3-Flash' })];
  const html = c.zuHudHtml(c.zuHudModel(doneInput(c, reqEnvelope(items))));
  assert.match(html, /class="zu-hud-chart zu-hud-c-success zu-hud-chart-trend" data-zu-hud-f="chart" tabindex="0" role="slider" aria-label="请求趋势" aria-valuemin="1" aria-valuemax="3" aria-valuenow="3"/);
  assert.match(html, /<div class="zu-hud-legend" data-zu-hud-f="legend"><\/div><div class="zu-hud-chart/, '图例容器紧挨在绘图区上面');
  assert.match(html, /<div class="zu-hud-plot" data-zu-hud-f="plot"><\/div><\/div>/, '折线与数据点都画在绘图区里');
  assert.match(html, /data-zu-hud-f="center" hidden>性能洞察 ›<\/button>/, '沙箱里没有设置中心：入口隐藏，不留占位');
  for (const bad of ['请求 #', '全部请求', '当前模型', '按请求顺序', '同方法请求', '最近一次有效请求', '最近有效请求', 'stroke-dasharray', 'zu-hud-tab']) {
    assert.equal(html.includes(bad), false, '设计上不要的元素或文字：' + bad);
  }
  const c2 = makeCtx();
  vm.runInContext('var __opened = []; function openSettings(o) { __opened.push(o); return true; }', c2);
  const html2 = c2.zuHudHtml(c2.zuHudModel(doneInput(c2, reqEnvelope(items), { centerAvail: true })));
  assert.doesNotMatch(html2, /data-zu-hud-f="center" hidden/);
  assert.match(html2, />性能洞察 ›<\/button><\/div><\/div>$/);
  const hud = c2.zuHudState();
  /* 「性能洞察 ›」不归外层分片开：真实产物里 openSettings 在实例闭包内（09），05 外层分片词法上看不到它。
   * 第一轮审查（A10）的阻断项正是这里——旧用例把 openSettings 当全局桩喂给沙箱，把作用域断裂测成了绿，
   * 真实产物里按钮可见、点了没反应。现在外层即使碰巧有同名函数也不调，点击由实例侧处理（08 的点击分发、
   * 11 的 act 钩子），真实行为在浏览器用例里点真按钮验。 */
  assert.equal(c2.zuHudAct(hud, null, 'center'), false, '外层分片不处理这个入口');
  assert.deepEqual(plain(c2.__opened), [], '外层分片不调 openSettings——它在实例闭包里，外层调不到');
  assert.equal(c.zuHudAct(c.zuHudState(), null, 'center'), false);
  assert.equal(c.zuHudAct(null, null, 'scope-request'), false);
  const s08 = readOverlayPart('08-instance-bridge-and-subrate.js'), s11 = readOverlayPart('11-instance-toolbar-chips.js');
  assert.match(s08, /if \(act === "center"\) \{ if \(typeof openSettings === "function"\) openSettings\(\{ section: "resmon", focusOrigin: tipFor \|\| document\.activeElement \}\); \}/,
    '主浮层：点击在实例闭包里直达「资源与性能中心」分区，关面板时焦点回速度格');
  assert.match(s11, /if \(name === "center"\) \{\s*if \(typeof openSettings !== "function"\) return false;\s*if \(typeof hideTpsTip === "function"\) hideTpsTip\(\);[^\n]*\n\s*openSettings\(\{ section: "resmon", focusOrigin: chip \|\| document\.activeElement \}\);/,
    '精简 chip 的浮层：同一个入口（先收浮层再开面板），焦点回 chip');
  const s07 = readOverlayPart('07-instance-render-and-tips.js');
  assert.match(s07, /centerAvail: typeof openSettings === "function" \}/, '入口显示与否也在实例闭包里判定（与点击同一处的可见性）');
});

test('V4.1 交互与渲染纪律（最小 DOM 桩）：命中序号变了才重算；悬停只改属性，不重建数据点与折线；移出回到锁定或最新；点击锁定与解除；方向键；Esc 清选择；范围切换不换按钮节点', () => {
  const c = makeCtx();
  const mk = (tag) => { const set = new Set(); const e = { tag, tagName: tag.toUpperCase(), attrs: {}, children: [], hidden: false, className: '', style: {}, listeners: {}, writes: 0, hwrites: 0, clientWidth: 200, offsetWidth: 30,
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, appendChild(x) { this.children.push(x); }, removeChild(x) { this.children.splice(this.children.indexOf(x), 1); },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.children.filter(x => x.classList && x.classList.contains(cls)); },
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 70 }; } };
    e.classList = { contains: x => set.has(x), add(x) { set.add(x); }, toggle(x, on) { if (on === undefined) on = !set.has(x); if (on) set.add(x); else set.delete(x); return on; } };
    Object.defineProperty(e, 'className', { get() { return Array.from(set).join(' '); }, set(v) { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => set.add(x)); } });   // 真实 DOM 里改 className 就是改 classList
    Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; this.writes++; } });
    Object.defineProperty(e, 'innerHTML', { get() { return this._h || ''; }, set(v) { this._h = v; this.hwrites++; } });
    return e; };
  vm.runInContext('Date.now = function () { return ' + NOW + '; };', c);   // 悬停重算会取「现在」，把时钟钉住
  let made = 0;
  c.document = { createElement: tag => { made++; return mk(tag); }, createElementNS: (ns, tag) => mk(tag), querySelectorAll: () => [] };
  const fields = {};
  for (const f of ['title', 'stateLabel', 'pin', 'line2', 'time', 'hero', 'unit', 'side', 'sideV', 'sideL', 'cap', 'cap2', 'chart', 'chartCap', 'axMax', 'axMin', 'axStart', 'legend', 'plot',
    'lead', 'scopeReq', 'scopeTurn', 'wall', 'center', 'note', 'm0l', 'm0v', 'm1l', 'm1v', 'm2l', 'm2v', 'body']) { fields[f] = mk('div'); fields[f].setAttribute('data-zu-hud-f', f); }
  fields.stateLabel.parentNode = mk('span');
  const root = mk('div');
  root.classList.add('zu-perf-hud');
  root.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? Object.keys(fields).map(k => fields[k]) : []);
  fields.plot.closest = sel => (sel === '.zu-perf-hud' ? root : null);   // 真实 DOM：绘图区往上能找到浮层根
  const container = { querySelector: sel => (sel === '.zu-perf-hud' ? root : null) };
  const tps = [100, 150, 180, 130, 120];
  const items = tps.map((v, i) => reqItem('r' + (i + 1), NOW - (5 - i) * 10000, v, { model_id: i < 2 ? 'A-Model' : 'B-Model', e2e_ms: 7000 }));
  const hud = c.zuHudState();
  const input = liveInput({ now: NOW, live: false, fmt: fmtOf(c), sess: { avg_tps: 100 }, enrich: reqEnvelope(items) });
  hud.input = input;
  const t = v => v.toFixed(1);
  hud.model = c.zuHudModel(input);
  assert.equal(c.zuHudSync(container, hud.model, hud), true);
  const plot = fields.plot, dots = () => plot.children.filter(x => x.classList.contains('zu-hud-pt')), svg = () => plot.children.filter(x => x.tag === 'svg')[0];
  assert.equal(dots().length, 5); assert.equal(svg().children.length, 2);
  assert.equal(made, 7, '5 个数据点 + 准线 + 数值标签；折线走 createElementNS');
  assert.deepEqual(dots().map(x => x.style.left), ['3.00%', '26.50%', '50.00%', '73.50%', '97.00%'], '等距铺开，两端各留 3%');
  assert.equal(dots()[0].style.background, c.spd3Color('p\x1fA-Model')); assert.equal(dots()[4].style.background, c.spd3Color('p\x1fB-Model'), '数据点的颜色来自图例（V3 映射）');
  assert.equal(fields.legend.hwrites, 1); assert.equal(fields.legend.hidden, false); assert.match(fields.legend.innerHTML, /A-Model/);
  assert.equal(fields.stateLabel.textContent, '最近完成'); assert.equal(fields.hero.textContent, '120.0'); assert.equal(fields.time.textContent, c.zuHudStamp(NOW - 10000, NOW) + ' · 请求 5/5');
  assert.equal(dots()[4].classList.contains('zu-hud-pt-sel'), true, '面板讲的那条始终高亮');
  assert.equal(plot.__zuHudXh.hidden, true); assert.equal(plot.__zuHudVl.hidden, true, '没悬停就没有准线与数值标签');
  assert.equal(fields.chart.attrs['aria-valuenow'], '5'); assert.equal(fields.axStart.textContent, c.zuHudStamp(NOW - 50000, NOW));
  const made0 = made, spark0 = svg(), legendWrites = fields.legend.hwrites;
  // 指针命中第 2 条
  c.zuHudHover(hud, plot, 1);
  assert.equal(hud.selId, 'r2'); assert.equal(hud.hoverIdx, 1);
  assert.equal(fields.hero.textContent, '150.0'); assert.equal(fields.line2.textContent, 'A-Model');
  assert.equal(fields.time.textContent, c.zuHudStamp(NOW - 40000, NOW) + ' · 请求 2/5');
  assert.equal(fields.stateLabel.textContent, '历史请求'); assert.equal(root.attrs['data-zu-hud-view'], 'history');
  assert.equal(made, made0, '悬停不新建任何元素'); assert.equal(svg(), spark0, '折线不重建'); assert.equal(fields.legend.hwrites, legendWrites, '图例不重画');
  assert.deepEqual(dots().map(x => x.classList.contains('zu-hud-pt-sel')), [false, true, false, false, false]);
  assert.equal(plot.__zuHudXh.hidden, false); assert.equal(plot.__zuHudXh.style.left, '26.50%', '准线落在所指请求的点上');
  assert.equal(plot.__zuHudVl.hidden, false); assert.equal(plot.__zuHudVl.textContent, '150.0', '速度标签与主值同一个格式（一位小数）'); assert.equal(plot.__zuHudVl.style.left, '53.0px', '数值标签居中压在点上（绘图区宽 200 的 26.5%）'); assert.equal(plot.__zuHudVl.style.top, '40.50%', '150 落在 100–180 的纵轴上：12% + (1 − 0.625) × 76%');
  assert.equal(plot.__zuHudVl.classList.contains('zu-hud-vlabel-below'), false, '点在绘图区上半部、上方放得下：标签在点的上方');
  assert.equal(fields.chart.attrs['aria-valuenow'], '2'); assert.match(fields.chart.attrs['aria-valuetext'], /请求 2\/5，A-Model，150\.0 t\/s/);
  const writes0 = fields.hero.writes;
  c.zuHudHover(hud, plot, 1);
  assert.equal(fields.hero.writes, writes0, '同一个请求重复命中不重画');
  // 移出：没有锁定就回到最新
  c.zuHudHover(hud, plot, -1);
  assert.equal(hud.selId, ''); assert.equal(hud.hoverIdx, -1); assert.equal(fields.hero.textContent, '120.0'); assert.equal(fields.stateLabel.textContent, '最近完成');
  assert.equal(plot.__zuHudXh.hidden, true); assert.equal(plot.__zuHudVl.hidden, true);
  assert.equal(dots()[4].classList.contains('zu-hud-pt-sel'), true);
  // 贴近顶部的点（上方放不下）：速度标签放到点的下方；点在下方时标签回到上方
  plot.clientHeight = 70; plot.__zuHudVl.offsetHeight = 17;
  c.zuHudHover(hud, plot, 2);
  assert.equal(plot.__zuHudVl.classList.contains('zu-hud-vlabel-below'), true, '最高点贴近绘图区顶部：标签放下方');
  c.zuHudHover(hud, plot, 3);
  assert.equal(plot.__zuHudVl.classList.contains('zu-hud-vlabel-below'), false, '点离顶部够远：标签在点的上方');
  c.zuHudHover(hud, plot, -1);
  assert.equal(dots()[4].classList.contains('zu-hud-pt-sel'), true);
  // 锁定第 3 条
  c.zuHudLockAt(hud, plot, 2);
  assert.equal(hud.lockId, 'r3'); assert.equal(hud.selLock, true); assert.equal(hud.selId, 'r3');
  assert.equal(fields.stateLabel.textContent, '已锁定请求'); assert.equal(fields.hero.textContent, '180.0'); assert.equal(root.attrs['data-zu-hud-state'], 'idle', '固定与请求锁定互不相干，状态不变');
  // 锁定着悬停别的，再移出：回到锁定的那条
  c.zuHudHover(hud, plot, 0);
  assert.equal(fields.hero.textContent, '100.0'); assert.equal(fields.stateLabel.textContent, '历史请求');
  c.zuHudHover(hud, plot, -1);
  assert.equal(fields.hero.textContent, '180.0'); assert.equal(fields.stateLabel.textContent, '已锁定请求');
  // 再点同一条解除；点别的换锁定
  c.zuHudLockAt(hud, plot, 2);
  assert.equal(hud.lockId, ''); assert.equal(hud.selLock, false); assert.equal(fields.stateLabel.textContent, '历史请求');
  c.zuHudLockAt(hud, plot, 3);
  assert.equal(hud.lockId, 'r4'); assert.equal(hud.selId, 'r4');
  // 方向键：锁定着移动的是锁定，到头就停
  c.zuHudArrow(hud, plot, 1); assert.equal(hud.selId, 'r5'); assert.equal(hud.lockId, 'r5');
  c.zuHudArrow(hud, plot, 1); assert.equal(hud.selId, 'r5');
  c.zuHudArrow(hud, plot, -1); assert.equal(hud.selId, 'r4'); assert.equal(hud.lockId, 'r4');
  // Esc：有选择先清选择
  assert.equal(c.zuHudClearSel(hud, plot), true);
  assert.equal(hud.selId, ''); assert.equal(hud.lockId, ''); assert.equal(fields.stateLabel.textContent, '最近完成');
  assert.equal(c.zuHudClearSel(hud, plot), false, '没有选择就交还给既有的收起链');
  // 未锁定时方向键只是预览
  c.zuHudArrow(hud, plot, -1); assert.equal(hud.selId, 'r4'); assert.equal(hud.lockId, ''); assert.equal(fields.stateLabel.textContent, '历史请求');
  // 绘图区自己的监听：指针移动合并成一次、移出、方向键、Esc
  plot.__zuHudRect = null;
  plot.listeners.pointermove[0]({ clientX: 96 });
  assert.equal(hud.hoverIdx, 2, 'clientX 96 / 200 → 落在第 3 条');
  plot.listeners.pointerleave[0]();
  assert.equal(hud.hoverIdx, -1);
  // 排队中的那一帧悬停（rAF 还没执行）赶上前浮层收起：这一帧作废，不在已收起的浮层上留下选择；没收起就照常生效
  let queued = null;
  c.requestAnimationFrame = fn => { queued = fn; return 1; };
  plot.__zuHudRect = null;
  plot.listeners.pointermove[0]({ clientX: 96 });
  assert.equal(hud.hoverIdx, -1, 'rAF 排队中：这一帧还没生效');
  c.zuHudResetSel(hud);
  queued();
  assert.equal(hud.hoverIdx, -1); assert.equal(hud.selId, '', '收起过：这一帧作废，下一次打开回到最新');
  plot.listeners.pointermove[0]({ clientX: 96 });
  assert.equal(typeof queued, 'function');
  queued();
  assert.equal(hud.hoverIdx, 2, '没收起：照常落到第 3 条');
  plot.listeners.pointerleave[0]();
  c.requestAnimationFrame = undefined;
  let prevented = 0;
  const ev = key => ({ key, preventDefault() { prevented++; }, stopPropagation() { prevented++; } });
  plot.listeners.keydown[0](ev('ArrowLeft')); assert.equal(hud.selId, 'r4'); assert.equal(prevented, 2);
  plot.listeners.click[0]({ clientX: 4 }); assert.equal(hud.lockId, 'r1', '触屏点选也走 click');
  plot.listeners.keydown[0](ev('Escape')); assert.equal(hud.lockId, ''); assert.equal(prevented, 4, 'Esc 被绘图区接住：不传给收起浮层的那条链');
  // 空格／回车锁定的是「当前所述那条」：没悬停、没选择时是最新一条（不是第 1 条），方向键预览后是预览的那条
  assert.equal(hud.hoverIdx, -1); assert.equal(hud.selId, '');
  plot.listeners.keydown[0](ev(' ')); assert.equal(hud.lockId, 'r5', '没悬停没选择：空格锁定最新一条');
  assert.equal(fields.stateLabel.textContent, '已锁定请求'); assert.equal(fields.hero.textContent, '120.0', '面板讲的是锁定的最新一条');
  plot.listeners.keydown[0](ev('Enter')); assert.equal(hud.lockId, '', '再按回车解除');
  plot.listeners.keydown[0](ev('ArrowLeft')); assert.equal(hud.selId, 'r4'); assert.equal(hud.lockId, '');
  plot.listeners.keydown[0](ev(' ')); assert.equal(hud.lockId, 'r4', '方向键预览后：空格锁定预览的那条');
  assert.equal(fields.stateLabel.textContent, '已锁定请求');
  plot.listeners.keydown[0](ev('Escape')); assert.equal(hud.lockId, ''); assert.equal(hud.selId, '');
  // 范围切换：按钮节点不换、aria-pressed 翻转、身体重画、重定位钩子被叫
  const reqBtn = fields.scopeReq, turnBtn = fields.scopeTurn, bodyWrites = fields.body.hwrites;
  let repos = 0; hud.reposition = () => { repos++; };
  plot.__zuHudRect = { left: 0, width: 200 };
  c.zuHudAct(hud, root, 'scope-request');
  assert.equal(plot.__zuHudRect, null, '浮层重定位过：绘图区的几何缓存作废（下一次指针移动重量，不在 pointermove 里量）');
  assert.equal(hud.model.scope, 'request'); assert.equal(reqBtn.attrs['aria-pressed'], 'true'); assert.equal(turnBtn.attrs['aria-pressed'], 'false');
  assert.equal(fields.body.hwrites, bodyWrites + 1); assert.match(fields.body.innerHTML, /等待 1\.0s/); assert.equal(fields.wall.textContent, '7.0s'); assert.equal(fields.lead.hidden, false);
  c.zuHudAct(hud, root, 'scope-turn');
  assert.equal(hud.model.scope, 'turn'); assert.equal(reqBtn.attrs['aria-pressed'], 'false'); assert.equal(turnBtn.attrs['aria-pressed'], 'true'); assert.equal(repos, 2);
  // 实例侧点切换按钮时传进来的是浮层容器（HUD 根在它里面）：同样要能就地重算
  c.zuHudAct(hud, container, 'scope-request');
  assert.equal(hud.model.scope, 'request'); assert.equal(reqBtn.attrs['aria-pressed'], 'true'); assert.equal(repos, 3);
  c.zuHudAct(hud, container, 'scope-turn');
  assert.equal(hud.model.scope, 'turn');
  // 键盘监听挂在可聚焦的外层容器上（焦点在那里，键盘事件从它往上冒，到不了内层绘图区）
  const hud2 = c.zuHudState();
  hud2.input = liveInput({ now: NOW, live: false, fmt: fmtOf(c), sess: {}, enrich: reqEnvelope(items) });
  const root2 = mk('div'); root2.classList.add('zu-perf-hud');
  const f2 = {};
  for (const f of Object.keys(fields)) { f2[f] = mk('div'); f2[f].setAttribute('data-zu-hud-f', f); }
  f2.stateLabel.parentNode = mk('span');
  root2.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? Object.keys(f2).map(k => f2[k]) : []);
  f2.plot.closest = sel => (sel === '.zu-perf-hud' ? root2 : null);
  const chartBox = mk('div'); chartBox.appendChild(f2.plot); f2.plot.parentNode = chartBox;   // 全新的绘图区（外层是可聚焦的图表容器；桩里 appendChild 不设 parentNode）
  hud2.model = c.zuHudModel(hud2.input);
  c.zuHudSync({ querySelector: sel => (sel === '.zu-perf-hud' ? root2 : null) }, hud2.model, hud2);
  assert.equal((chartBox.listeners.keydown || []).length, 1, 'keydown 监听在绘图区的外层容器上');
  assert.equal(f2.plot.listeners.keydown, undefined, '内层绘图区不挂 keydown');
  chartBox.listeners.keydown[0]({ key: 'ArrowLeft', preventDefault() {}, stopPropagation() {} });
  assert.equal(hud2.selId, 'r4', '方向键在外层容器上生效');
  chartBox.listeners.keydown[0]({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(hud2.selId, '', 'Esc 清选择');
  assert.equal(fields.lead.hidden, false);
  // 数据变了（新完成的请求进来）：数据点重建、折线重画，图例多了一个模型才重画
  const items2 = items.concat([reqItem('r6', NOW - 500, 160, { model_id: 'GLM-5.4' })]);
  input.enrich = reqEnvelope(items2);
  c.zuHudSync(container, c.zuHudModel(input), hud);
  assert.equal(dots().length, 6); assert.notEqual(svg(), spark0); assert.equal(fields.legend.hwrites, legendWrites + 1);
  assert.match(fields.legend.innerHTML, /GLM-5\.4/);
  // 图例超过上限：「+N」两套（宽屏列 4 个、窄屏列 2 个），title 给完整模型名
  const many = 'abcdefghij'.split('').map((ch, i) => reqItem(ch, NOW - (10 - i) * 1000, 100 + i, { model_id: 'm-' + ch }));
  input.enrich = reqEnvelope(many);
  c.zuHudSync(container, c.zuHudModel(input), hud);
  assert.equal((fields.legend.innerHTML.match(/zu-hud-lg-i/g) || []).length, 4);
  assert.match(fields.legend.innerHTML, /zu-hud-lg-more-wide" title="[^"]*">\+6</);
  assert.match(fields.legend.innerHTML, /zu-hud-lg-more-narrow" title="[^"]*">\+8</);
  assert.match(fields.legend.innerHTML, /title="p \/ m-a"/, '图例项的 title 给完整模型名与供应商');
  assert.equal(dots().length, 10, '窗口上限 10 个点');
});
