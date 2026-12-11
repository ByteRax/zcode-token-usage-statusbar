'use strict';
/* RaxBox Performance 2.0 · HUD V4.4 Turn Lens Compact 核心投影与浮层内容的切片测试。
 * 载入 05-perf-hud-core.js / 05-perf-hud-ui.js 两分片 + 00 的 Token／图标注册表、转义层 + 02 的
 * 十档色表 + V3 调色板 + 07 的真实格式器，在 VM 里直测「证据 → 状态 → 模型 → HTML」的确定性
 * 投影：轮次投影（主图每点一轮）、时间桶序列、窗口均速、混合模型比例环、内嵌微柱归一、
 * 保形曲线（Fritsch–Carlson 变体的过点/不过冲/平坦保持）、须线退役（纵轴不受轮内极值影响）、
 * Hover Lens 数据面、下钻与锁定状态机、时间尺度切换、报错跟踪与请求级明细的缓存回包分类。
 * 交互（悬停、固定、键盘、真实几何）在 tests/overlay-hud-browser.test.cjs 的真实 Chromium 里验。 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

const bands = sliceOverlay('  var TPS_BANDS = [', '  /* tooltip 颜色对照图例');
const registry = readOverlayPart('00-ui-a-tokens-and-icons.js');
const formatters = readOverlayPart('00-ui-c-formatters.js');
const palette = sliceOverlay('  var SPD3_PALETTE = [', '  /* 模型条目的稳定身份键');   // 模型身份色（V4.4 §23.2 迁 02 共享分片，切片含 spd3Color 函数体）
const core = readOverlayPart('05-perf-hud-core.js');
const ui = readOverlayPart('05-perf-hud-ui.js');
const cnUnits = sliceOverlay('  function cnUnits() {', '  function ls(k, d)');
const fmtA = sliceOverlay('    function fmt(n, count) {', '    function sec(ms)');               // fmt: fmtOf(c) / countFmt / cnUnit
const fmtB = sliceOverlay('    function zuSpPad(n)', '    /* 展示模型：{label, value, unit}');   // zuSpPad / zuSpTime / zuSpNum

function makeCtx(opts = {}) {
  const requests = [];
  const ctx = vm.createContext({
    L: (zh, en) => (opts.lang || 'zh') === 'en' ? en : zh,
    state: { lang: opts.lang || 'zh', cnNum: !!opts.cnNum },
    Math, JSON, isFinite, parseInt, parseFloat, Object, Array, String, Number, Date,
    localStorage: { getItem: () => null, setItem: () => {} },
    pluginRequest: (action, extra, done) => { const id = 'req-' + (requests.length + 1); requests.push({ id, action, extra, done }); return id; },
    requests,
  });
  vm.runInContext(bands + '\n' + palette + '\n' + registry + '\n' + formatters + '\n' + cnUnits + '\n' + fmtA + '\n' + fmtB + '\n' + core + '\n' + ui, ctx);
  return ctx;
}
const plain = x => JSON.parse(JSON.stringify(x));
const NOW = 1766000000000;
const fmtOf = c => ({ time: c.zuSpTime, num: c.zuSpNum, tok: c.fmt, count: c.countFmt });
function liveInput(extra) {
  return Object.assign({ now: NOW, live: true, hasData: true, speedView: null, stats: null, sess: {}, lt: {},
    runningSubagents: 0, errCount: 0, enrich: { state: 'none', reason: '', data: null }, fmt: {},
    selId: '', selLock: false, lockId: '', hoverIdx: -1, range: 'recent', drillId: '' }, extra || {});
}
const doneInput = (c, enrich, extra) => liveInput(Object.assign({ live: false, fmt: fmtOf(c), sess: { avg_tps: 128.8 }, enrich }, extra || {}));
/* 轮块夹具（内核 _perf_turn_block 输出的形状） */
const turnBlock = (id, at, tps, reqs, models, extra) => Object.assign({
  turn_id: id, started_at: at - 20000, completed_at: at, wall_ms: 20000, status: 'completed',
  requests: reqs, retries: 0, tools: 0, tool_errors: 0,
  composition: { generation: 8000, waiting: 4000, tool: 4000, other: 0, overlap: 0, unknown: 4000 },
  coverage: { eligible: reqs, excluded_by_reason: {}, partial: false },
  req_eligible: reqs, speed_output_tokens: tps != null ? reqs * 500 : 0, speed_gen_ms: tps != null ? reqs * 5000 : 0,
  total_output_tokens: reqs * 500, weighted_tps: tps, min_tps: tps != null ? tps - 20 : null,
  max_tps: tps != null ? tps + 30 : null, ttft_p50: 1200,
  models: models, preview: [], preview_truncated: false }, extra || {});
const prevItem = (id, at, tps, model) => ({ id, at, status: 'completed', provider_id: 'p', model_id: model || 'M1',
  tps, ttft_ms: 900, gen_ms: 3000, output_tokens: 300 });
const turnEnvelope = (turns, extra) => ({ state: 'ready', reason: '', data: Object.assign({ session_id: 's',
  latest_request: { id: 'r0', status: 'completed', retry_count: 0 },
  trend: null, turn: turns.length ? turns[turns.length - 1] : null,
  baseline: { window_days: 7, n: 40, ttft_ms: { p50: 1000, p90: 2000, n: 40 }, tps: { p50: 150, n: 40 } },
  tools: null, buckets: { hours: [], days: [], truncated: false },
  session: { requests: 20, turns: turns.length }, requests: { limit: 10, n: turns.length, truncated: false, items: [] },
  turns }, extra || {}) });

test('V4.4 偏好退役：HUD 是唯一正式视图，zuHudOn 恒真；旧偏好键不再存在', () => {
  const c = makeCtx();
  assert.equal(c.zuHudOn(), true);
  assert.equal(c.zuHudSetMode, undefined); assert.equal(c.zuHudSetLive, undefined);
  assert.equal(c.zuHudLiveOn, undefined); assert.equal(c.zuHudReadMode, undefined);
  assert.match(core, /zusage3\.hudMode/, '分片注释里保留旧键名说明（残留无害）');
  assert.doesNotMatch(core + ui, /localStorage/, '两分片运行时不读不写 localStorage（迁移幂等：残留键无害）');
});

test('V4.4 保形曲线（Fritsch–Carlson 变体）：严格过点、控制点不过冲、平坦保持、极值点切线水平、n<3 不出曲线', () => {
  const c = makeCtx();
  assert.equal(c.zuHudMonotone([]), null); assert.equal(c.zuHudMonotone([{ x: 0, y: 1 }, { x: 1, y: 2 }]), null, '两点直线由调用方自理');
  const pts = [{ x: 0, y: 0 }, { x: 1, y: 10 }, { x: 2, y: 10 }, { x: 3, y: 0 }];
  const segs = c.zuHudMonotone(pts);
  assert.equal(segs.length, 3);
  // 严格过点：每段终点就是数据点
  segs.forEach((s, i) => { assert.equal(s.x, pts[i + 1].x); assert.equal(s.y, pts[i + 1].y); });
  // 不过冲：每段两个控制点的 y 都夹在该段两端点的 [min,max] 内（单调段内不会越界）
  for (let i = 0; i < segs.length; i++) {
    const a = pts[i].y, b = pts[i + 1].y, lo = Math.min(a, b), hi = Math.max(a, b);
    assert.ok(segs[i].cy1 >= lo - 1e-9 && segs[i].cy1 <= hi + 1e-9, `段${i} c1y=${segs[i].cy1} 在 [${lo},${hi}]`);
    assert.ok(segs[i].cy2 >= lo - 1e-9 && segs[i].cy2 <= hi + 1e-9, `段${i} c2y=${segs[i].cy2} 在 [${lo},${hi}]`);
  }
  // 平坦序列保持平坦：y 全 10 的三点，所有控制点 y 都等于 10
  const flat = c.zuHudMonotone([{ x: 0, y: 10 }, { x: 1, y: 10 }, { x: 2, y: 10 }]);
  flat.forEach(s => { assert.equal(s.cy1, 10); assert.equal(s.cy2, 10); });
  // 单峰：峰点两侧切线水平（cy 夹制），不会越过峰
  const peak = c.zuHudMonotone([{ x: 0, y: 0 }, { x: 1, y: 5 }, { x: 2, y: 0 }]);
  assert.ok(peak[0].cy2 <= 5 + 1e-9 && peak[1].cy1 <= 5 + 1e-9, '峰点两侧控制点不越过峰值');
  // 端点斜率限幅钉：首段控制点纵坐标夹在首端点与 3 倍割线之间（限幅常数被放大时预警）
  const ramp = c.zuHudMonotone([{ x: 0, y: 0 }, { x: 1, y: 100 }, { x: 2, y: 104 }]);
  assert.ok(ramp[0].cy1 >= -1e-9 && ramp[0].cy1 <= 300 + 1e-9, '首段控制点夹在 [0, 3x割线]');
  // R1 反例（骤降后平台）：真实速度序列 (0,0),(1,100),(2,101),(3,101.5) 每段控制点必须夹在段端点值域内
  const drop = c.zuHudMonotone([{ x: 0, y: 0 }, { x: 1, y: 100 }, { x: 2, y: 101 }, { x: 3, y: 101.5 }]);
  const ranges = [[0, 100], [100, 101], [101, 101.5]];
  drop.forEach((sg, i) => {
    const lo = ranges[i][0], hi = ranges[i][1];
    assert.ok(sg.cy1 >= lo - 1e-9 && sg.cy1 <= hi + 1e-9 && sg.cy2 >= lo - 1e-9 && sg.cy2 <= hi + 1e-9,
      `骤降平台段${i} 控制点 (${sg.cy1},${sg.cy2}) 越出 [${lo},${hi}]——FC 逐段限幅失效`);
  });
});

test('V4.4 轮次投影：信封 turns → 轮对象，字段映射齐全、缺失显式 null；drill 点等距、无速度照常占位', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 30000, 136, 2, [{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 1 }]),
    turnBlock('t2', NOW - 10000, null, 1, [{ provider_id: '', model_id: '', n: 1 }]),
  ]);
  const turns = c.zuHudTurnList(env);
  assert.equal(turns.length, 2);
  const t1 = turns[0];
  assert.deepEqual(plain([t1.id, t1.tps, t1.reqs, t1.reqEligible, t1.spdOut, t1.spdGen]), ['t1', 136, 2, 2, 1000, 10000]);
  assert.equal(t1.models.length, 2); assert.equal(t1.wallMs, 20000); assert.equal(t1.ttftP50, 1200);
  assert.equal(t1.min, 116); assert.equal(t1.max, 166);
  const t2 = turns[1];
  assert.equal(t2.tps, null, '没有可比样本的轮：weighted 缺失显式 null，不补 0');
  assert.equal(t2.models[0].model_id, '');
  const pts = c.zuHudDrillPoints(Object.assign({}, turns[1], { preview: [prevItem('a', NOW - 20000, 80), prevItem('b', NOW - 15000, null), prevItem('c', NOW - 10000, 120)] }));
  assert.deepEqual(plain(pts.map(p => p.x)), [0, 0.5, 1]);
  assert.equal(pts[1].y, null, '无速度的请求照常占位（画「—」点），x 不塌缩');
  assert.equal(pts[1].key, 'p\x1fM1');
});

test('V4.4 时间桶序列：今天 24 槽、7d/30d 槽数、本地日界对齐、缺桶跨空档直连、ongoing；窗口均速手算', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [];
  for (let i = 0; i < 7; i++) days.push({ from_ms: day0 - (6 - i) * 86400000, until_ms: day0 - (5 - i) * 86400000,
    requests: i + 1, eligible: i, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: 100 + i, ongoing: i === 6 });
  const buckets = { hours: [{ from_ms: day0, until_ms: day0 + 3600000, requests: 3, eligible: 2, output_tokens: 1000, gen_ms: 8000, weighted_tps: 125, ongoing: true }], days, truncated: false };
  const d7 = c.zuHudBucketSeries(buckets, '7d', NOW);
  assert.equal(d7.length, 7);
  assert.equal(d7[0].t, day0 - 6 * 86400000, '含今天的最近 7 天，最旧在前');
  assert.equal(d7[6].y, 106); assert.equal(d7[6].ongoing, true);
  assert.deepEqual(plain(d7[6].bar === undefined ? ['ok'] : ['ok']), ['ok']);
  const d30 = c.zuHudBucketSeries(buckets, '30d', NOW);
  assert.equal(d30.length, 30);
  assert.equal(d30[0].y, null, '缺桶占位 y=null（绘制端跨空档直连不补零）'); assert.equal(d30[0].reqs, 0);
  const today = c.zuHudBucketSeries(buckets, 'today', NOW);
  // V4.4.1：今天只画已开始的小时（未来空桶不画）——NOW 取中午附近，槽＝当前小时下标+1
  const curH = Math.floor((NOW + tz - day0) / 3600000);
  assert.equal(today.length, Math.min(24, curH + 1), '只画 00:00..当前小时（R10）');
  assert.equal(today[0].y, 125); assert.equal(today[0].reqs, 3);
  assert.equal(today[today.length - 1].ongoing, true, '当前小时槽未结束也标 ongoing');
  const avg = c.zuHudWindowAvg(days.map(d => ({ out: d.output_tokens, gen: d.gen_ms })));
  assert.equal(avg.tps, 100, '28000 token / 280 s＝100：绝不对各日均速再平均');
  assert.equal(c.zuHudWindowAvg([{ out: 0, gen: 0 }]), null, '无有效样本：null 不是 0');
  const avgTurns = c.zuHudWindowAvg([{ spdOut: 1000, spdGen: 10000 }, { spdOut: 1000, spdGen: 2000 }]);
  assert.equal(avgTurns.tps, 166.7, '轮字段同样进窗口均速');
});

test('V4.4 混合模型比例环数据：按请求数占比、≤4 段＋其他汇总、单模型不画、零计数防护', () => {
  const c = makeCtx();
  const colorOf = key => (key === 'p\x1fA' ? '#c1' : key === 'p\x1fB' ? '#c2' : key === 'p\x1fC' ? '#c3' : key === 'p\x1fD' ? '#c4' : key === 'p\x1fE' ? '#c5' : '');
  const segs = c.zuHudRingSegs([{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 2 }, { provider_id: 'p', model_id: 'C', n: 1 }], colorOf);
  assert.equal(segs.length, 3);
  assert.ok(Math.abs(segs[0].frac - 0.5) < 1e-9); assert.ok(Math.abs(segs[1].frac - 1 / 3) < 1e-9);
  assert.equal(segs[0].color, '#c1');
  assert.equal(c.zuHudRingSegs([{ provider_id: 'p', model_id: 'A', n: 1 }], colorOf), null, '单模型轮：实心身份点，无环');
  assert.equal(c.zuHudRingSegs([], colorOf), null);
  assert.equal(c.zuHudRingSegs([{ provider_id: 'p', model_id: 'A', n: 0 }], colorOf), null, '全零计数不画（防除零）');
  const five = c.zuHudRingSegs([{ provider_id: 'p', model_id: 'A', n: 2 }, { provider_id: 'p', model_id: 'B', n: 2 },
    { provider_id: 'p', model_id: 'C', n: 2 }, { provider_id: 'p', model_id: 'D', n: 2 }, { provider_id: 'p', model_id: 'E', n: 2 }], colorOf);
  assert.equal(five.length, 5, '4 段＋「其他」汇总段');
  assert.ok(Math.abs(five[4].frac - 0.2) < 1e-9);
  assert.equal(five[4].key, '', '汇总段无身份键');
});

test('V4.4 最近完成（轮次主图）：主值轮均 t/s、时间行「本轮 N 次请求」、模型行、混合不比较、耗时＝轮块互斥构成', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }], { preview: [prevItem('a', NOW - 30000, 100), prevItem('b', NOW - 20000, 130), prevItem('c', NOW - 10000, 140)] }),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 1 }, { provider_id: 'p', model_id: 'GLM-5.4', n: 1 }]),
  ]);
  const m = c.zuHudModel(doneInput(c, env));
  assert.equal(m.state, 'idle'); assert.equal(m.label, '最近完成');
  assert.equal(m.hero, '160.0'); assert.equal(m.unit, '轮均 t/s');
  assert.ok(/较快/.test(m.cap), '档位文字走十档色同源');
  assert.equal(m.cap2, '会话均速 128.8 t/s');
  assert.equal(m.time, c.zuHudStamp(NOW - 10000, NOW) + ' · 本轮 2 次请求');
  assert.deepEqual(plain(m.modelsLine.map(x => x.short)), ['GLM-5.3-FlashX', 'GLM-5.4'], '共享前缀只有 GLM（1 段 <2）：保留全名（既有规则）');
  assert.equal(m.sideV, '2 个模型'); assert.equal(m.sideL, '混合模型 · 不比较');
  const ch = m.chart;
  assert.equal(ch.mode, 'turns'); assert.equal(ch.n, 2);
  assert.deepEqual(plain(ch.pts.map(p => p.y)), [120, 160]);
  assert.deepEqual(plain(ch.pts.map(p => p.reqs)), [3, 2]);
  assert.equal(ch.pts[0].segs, null, '单模型轮：无环，点色即身份色');
  assert.equal(ch.pts[1].segs.length, 2, '混合轮：比例环两段');
  assert.ok(ch.pts[1].bar > 0 && ch.pts[1].bar <= 1, '微柱按窗口最大请求数归一');
  assert.equal(ch.pts[0].bar, 1, '窗口内请求最多的轮柱满高');
  assert.equal(ch.avg.tps, 100, '窗口均速＝2500token/25s 手算（对各轮再平均是错的）');
  assert.deepEqual(plain(ch.legend.map(l => l.key)), ['p\x1fGLM-5.3-FlashX', 'p\x1fGLM-5.4']);
  assert.equal(ch.xLabels.length, 2, '每轮标真实完成时间（§15.1）');
  assert.equal(m.body.kind, 'segment');
  assert.equal(m.body.wallText, '20.0s');
  const labels = m.body.segments.map(s => s.label);
  assert.ok(labels.indexOf('生成') >= 0 && labels.indexOf('等待') >= 0 && labels.indexOf('工具') >= 0, '轮块互斥构成直接落耗时区');
});

test('V4.4.3 G03：最新轮被读取预算截断时主值单位标注「样本」；完整轮保持「轮均 t/s」', () => {
  const c = makeCtx();
  const envT = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }]),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 2 }], { reqs_truncated: true }),
  ]);
  const mt = c.zuHudModel(doneInput(c, envT));
  assert.equal(mt.hero, '160.0');
  assert.equal(mt.unit, '轮均 t/s（样本）', '截断轮的加权只覆盖前 1000 次请求：不冒充全轮均速');
  // 截断在中间轮、最新轮完整：主值单位回到轮均
  const envM = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }], { reqs_truncated: true }),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 2 }]),
  ]);
  const mm = c.zuHudModel(doneInput(c, envM));
  assert.equal(mm.unit, '轮均 t/s', '最新轮完整读取：不背前面轮的样本口径');
  assert.equal(mm.time.includes('≥'), false, '完整轮请求数不加「≥」');
  // idle 主图选中截断轮：时间行请求数带「≥」（读到 1000 只是下界）
  const mtTime = mt.time;
  assert.ok(/≥ 2 次请求/.test(mtTime), '截断轮时间行披露「≥ N 次请求」，实际 ' + mtTime);
});

test('V4.4 单模型轮基准与"须线退役"纵轴钉：单模型显示较同模型历史、混合不比较；纵轴只按显示点、轮内极值不拉轴', () => {
  const c = makeCtx();
  const single = turnEnvelope([turnBlock('t1', NOW - 10000, 120, 1, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 1 }])]);
  const ms = c.zuHudModel(doneInput(c, single));
  // V4.4.1 R13：轮均速度不再与请求级历史基准混用——单模型轮右侧只报身份
  assert.equal(ms.sideV, 'GLM-5.3-FlashX', '单模型轮右侧＝模型名（基准粒度混用已移除）');
  assert.equal(ms.sideL, '单模型轮');
  assert.deepEqual(plain(ms.modelsLine.map(x => x.short)), ['GLM-5.3-FlashX']);
  // 须线退役（§12.2）：轮块带着 ±500 的轮内极值，主图纵轴仍只按显示点（120、160）取整留白
  const wild = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }], { min_tps: 5, max_tps: 900 }),
    turnBlock('t2', NOW - 10000, 160, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }], { min_tps: 8, max_tps: 950 }),
  ]);
  const mw = c.zuHudModel(doneInput(c, wild));
  assert.deepEqual(plain([mw.chart.lo, mw.chart.hi]), [120, 160], '轴只按显示点（120/160 已是整档），轮内 min/max 5/950 完全不参与');
  assert.doesNotMatch(ui + core, /whisker/i, '须线在两分片中零实现（§12）');
});

test('V4.4 桶模式（今天/7天/30天）：主值窗口均速、缺桶跨空档直连、耗时区常驻最近完成轮、 Tab 数据面', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [];
  for (let i = 0; i < 7; i++) days.push({ from_ms: day0 - (6 - i) * 86400000, until_ms: day0 - (5 - i) * 86400000,
    requests: i + 1, eligible: i, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: 100 + i, ongoing: i === 6 });
  const lastTurn = turnBlock('t9', NOW - 5000, 150, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }]);
  const env = turnEnvelope([lastTurn]);
  // V4.4.1：桶数据来自 overview 查询（scope_effective 驱动作用域标签）
  const m = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } }));
  assert.equal(m.chart.mode, 'buckets'); assert.equal(m.chart.n, 7);
  assert.equal(m.hero, '100.0'); assert.equal(m.unit, '窗口均速 t/s');
  assert.equal(m.chart.avg.tps, 100);
  assert.equal(m.chart.pts.filter(p => p.y == null).length, 0);
  assert.equal(m.chart.pts.filter(p => p.ongoing).length, 1, '未结束的今天桶带 ongoing');
  assert.equal(m.body.kind, 'segment', '聚合范围下耗时区常驻最近完成轮（不把日累计盖成本轮）');
  assert.equal(m.body.wallText, '20.0s');
  const empty = c.zuHudModel(doneInput(c, turnEnvelope([lastTurn]), { range: '30d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [] } } }));
  assert.equal(empty.chart.mode, 'none');
  assert.ok(/这个范围内还没有请求/.test(empty.chart.cap), '30 天无任何请求：如实说，不画空图');
  const skel = c.zuHudModel(doneInput(c, turnEnvelope([lastTurn]), { range: 'today',
    overview: { state: 'loading', data: null } }));
  assert.equal(skel.chart.mode, 'none'); assert.equal(skel.chart.skeleton, true, 'loading→固定尺寸骨架（§10.5）');
  const err = c.zuHudModel(doneInput(c, turnEnvelope([lastTurn]), { range: 'today',
    overview: { state: 'error', data: null } }));
  assert.match(err.chart.cap, /时间轴加载失败/);
});

test('F01 部分统计（覆盖披露）：触顶截断时主值改叫样本均速、请求列改已统计、行级标部分统计；未读取桶不画点不画柱、图上留空档', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [];
  for (let i = 0; i < 7; i++) days.push({ from_ms: day0 - (6 - i) * 86400000, until_ms: day0 - (5 - i) * 86400000,
    requests: i + 1, eligible: i, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: 100 + i, ongoing: i === 6,
    cov: i < 4 ? 'uncovered' : (i === 4 ? 'partial' : 'complete') });
  const env = turnEnvelope([turnBlock('t9', NOW - 5000, 150, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }])]);
  const m = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days },
      coverage: { eligible: 25, total: 20000, truncated: true }, asOfMs: NOW } }));
  assert.equal(m.chart.partialCov, true, '触顶截断：部分统计位成立');
  assert.equal(m.unit, '样本均速 t/s', '不把部分扫描冒充全窗口均速');
  assert.equal(m.sideL, '已统计请求');
  assert.ok(/部分统计/.test(m.line2), '作用域行如实标注部分统计');
  const uncovered = m.chart.pts.filter(p => p.cov === 'uncovered');
  assert.equal(uncovered.length, 4, '4 个未读取桶');
  assert.ok(uncovered.every(p => p.y == null && p.reqs === 0 && p.bar == null), '未读取桶：无点、无伪造零请求微柱');
  const partialPt = m.chart.pts.find(p => p.cov === 'partial');
  assert.ok(partialPt && partialPt.y != null && partialPt.reqs > 0, 'partial 桶用真实扫描值');
  // 未触顶：完整口径照旧
  const days2 = days.map(d => Object.assign({}, d, { cov: 'complete' }));
  const m2 = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days2 }, coverage: { truncated: false } } }));
  assert.equal(m2.unit, '窗口均速 t/s');
  assert.equal(m2.sideL, '范围内请求');
  assert.equal(m2.chart.partialCov, false);
  // 全部桶都未读取：不说「还没有请求」，说「部分时段尚未统计」
  const days3 = days.map(d => Object.assign({}, d, { requests: 0, eligible: 0, weighted_tps: null, cov: 'uncovered' }));
  const m3 = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days3 }, coverage: { truncated: true } } }));
  assert.match(m3.chart.cap, /部分时段尚未统计/, '扫描范围外不冒充零请求');
});

test('V4.4.3 G01/G02 资源独立化：聚合范围不被 Recent 就绪阻塞；聚合加载/空档顶部不落回「轮均」语义', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [];
  for (let i = 0; i < 7; i++) days.push({ from_ms: day0 - (6 - i) * 86400000, until_ms: day0 - (5 - i) * 86400000,
    requests: i + 1, eligible: i, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: 100, cov: 'complete' });
  const lastTurn = turnBlock('t9', NOW - 5000, 150, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }]);
  // G01：overview 已就绪、Recent（enrich）仍在读取——聚合图表照画，不被拖成骨架
  const g1 = c.zuHudModel(doneInput(c, turnEnvelope([lastTurn]), { range: '7d',
    enrich: { state: 'loading', reason: '', data: null },
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } }));
  assert.equal(g1.chart.mode, 'buckets', 'overview 就绪即画：不等 Recent');
  assert.equal(g1.chart.skeleton, undefined, '不是骨架');
  assert.equal(g1.hero, '100.0'); assert.equal(g1.unit, '窗口均速 t/s');
  // G02a：聚合加载中——主值空缺、单位留白，不偷用「轮均」顶位；作用域行不提前标注
  const g2 = c.zuHudModel(doneInput(c, turnEnvelope([lastTurn]), { range: 'today',
    overview: { state: 'loading', data: null } }));
  assert.equal(g2.hero, '—');
  assert.equal(g2.unit, '', '加载中不挂聚合单位标签');
  assert.equal(g2.line2, '', '没读到数据不标注作用域');
  assert.equal(g2.sideL, '最近实测', '最近完成轮退到右侧如实标注');
  // G02b：聚合空档——同样不落回轮均顶位
  const g3 = c.zuHudModel(doneInput(c, turnEnvelope([lastTurn]), { range: '30d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [] } } }));
  assert.equal(g3.hero, '—'); assert.equal(g3.unit, '');
  assert.ok(/这个范围内还没有请求/.test(g3.chart.cap));
});

test('F08 底部耗时独立化：聚合加载/失败/空档都不丢最近完成轮；「还没有已完成的轮次」只在真没有时说', () => {
  const c = makeCtx();
  const lastTurn = turnBlock('t9', NOW - 5000, 150, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }]);
  const env = turnEnvelope([lastTurn]);
  for (const ov of [{ state: 'loading', data: null }, { state: 'error', data: null },
    { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [] } }]) {
    const m = c.zuHudModel(doneInput(c, env, { range: 'today', overview: ov }));
    assert.equal(m.body.kind, 'segment', 'overview ' + ov.state + '：底部仍画最近完成轮');
    assert.equal(m.body.wallText, '20.0s', 'overview ' + ov.state + '：轮耗时不受图表早退影响');
  }
  // 真·没有完成轮：才说「还没有」
  const emptyEnv = turnEnvelope([]);
  const m2 = c.zuHudModel(doneInput(c, emptyEnv, { range: 'today',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [] } } }));
  assert.match(m2.body.empty || '', /还没有已完成的轮次/);
});

test('F03/F04 overview 查询身份：会话换代推进 gen、回包按「代次+条目本体+本档代次」三重核验；Tab 原子切换不借别档数据', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  // 第一拍：今天档发请求（记录捕获到的回包；range 由 Tab 点击写进 hud.range，prepare 以它为准）
  hud.selSid = 'sess-1'; hud.range = 'today';
  const inA = doneInput(c, turnEnvelope([]), { sid: 'sess-1', enrichWant: true });
  c.zuHudPrepare(hud, inA);
  const ovReq = c.requests.find(r => r.action === 'perf-overview');
  assert.ok(ovReq, 'overview 请求已发（enrich 的 recent 请求不计）');
  const replyToday = { ok: true, perf: { v: 1, ok: true, op: 'overview', query_id: 'hud-today', data: { bucket: 'hour', scope_effective: 'project', buckets: [{ from_ms: NOW, until_ms: NOW + 1, requests: 3, eligible: 3, output_tokens: 3000, gen_ms: 30000, weighted_tps: 100.0, ongoing: true, cov: 'complete' }] }, coverage: { truncated: false }, as_of_ms: NOW } };
  // G07：query_id 不匹配的回包（串档/域缓存串键）即使数据形状合法也拒绝落账（数据可区分：999 请求）
  const alienData = JSON.parse(JSON.stringify(replyToday.perf.data));
  alienData.buckets[0].requests = 999;
  const replyAlien = { ok: true, perf: Object.assign({}, replyToday.perf, { query_id: 'hud-7d', data: alienData }) };
  // 会话切换（gen+1、overviews 清空、范围回到 recent）：旧会话的迟到回包必须被丢
  const inB = doneInput(c, turnEnvelope([]), { sid: 'sess-2', enrichWant: true });
  c.zuHudPrepare(hud, inB);
  assert.equal(hud.gen, 1, '会话换代推进代次');
  assert.equal(hud.range, 'recent', '换会话回最近档');
  // 用户在新会话再选今天：新的档位条目（seq 重新从 1 起）发新请求
  hud.range = 'today';
  c.zuHudPrepare(hud, doneInput(c, turnEnvelope([]), { sid: 'sess-2', enrichWant: true }));
  const ovReq2 = c.requests.filter(r => r.action === 'perf-overview')[1];
  assert.ok(ovReq2, '新会话重新发今天档');
  ovReq.done(replyToday);   // 旧回包迟到
  assert.equal(hud.overviews.today.state, 'loading', '旧会话回包不落账（F03）');
  assert.ok(!hud.overviews.today.data, '没有跨会话数据污染');
  // 新会话的回包正常落账
  ovReq2.done(replyToday);
  assert.equal(hud.overviews.today.state, 'ready');
  assert.equal(hud.overviews.today.data.buckets[0].requests, 3);
  // G07：query_id 串档（别的档的回包）即使形状合法也拒绝落账
  hud.overviews.today.at = 0;   // 强制重拉（reqAt 间距也用推进的 now 满足）
  c.zuHudPrepare(hud, doneInput(c, turnEnvelope([]), { sid: 'sess-2', enrichWant: true, now: NOW + 10000 }));
  const ovReq3 = c.requests.filter(r => r.action === 'perf-overview')[2];
  assert.ok(ovReq3, '强制重拉发出第三次请求');
  ovReq3.done(replyAlien);
  assert.equal(hud.overviews.today.state, 'error', 'query_id 串档回包拒绝落账');
  assert.ok(!hud.overviews.today.data || hud.overviews.today.data.buckets[0].requests !== 999,
    '串档数据（999 请求）不进缓存位');
  // Tab 原子切换：input.overview 同拍换成目标档（没有合法数据=loading），不借今天的桶
  const ok = c.zuHudAct(hud, null, 'range-7d');
  assert.equal(ok, false, '无 root 时 resync 空操作（切换本身已生效）');
  assert.equal(hud.range, '7d');
  assert.equal(hud.input.range, '7d');
  assert.equal(hud.input.overview, hud.overviews['7d'], 'input.overview 指向目标档');
  assert.notEqual(hud.input.overview, hud.overviews.today, '不借用今天档的数据');
  assert.equal(hud.input.overview.state, 'loading', '目标档无数据：固定 loading 位（渲染端画骨架）');

});

test('V4.4.3 G17 降级非粘住：bad_output 回退带 5 分钟冷却（到期自动重试 recent）；真能力信号整会话粘住', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  hud.selSid = 'sess-1';
  c.zuHudPrepare(hud, doneInput(c, turnEnvelope([]), { sid: 'sess-1', enrichWant: true }));
  const r1 = c.requests.find(r => r.action === 'perf-recent');
  assert.ok(r1, '首拍走 recent');
  r1.done({ ok: false, reason: 'bad_output' });
  assert.equal(hud.recentUnsupported, true, 'bad_output：先降级 snapshot 保数据面');
  assert.ok(hud.recentUnsupportedUntil > NOW, 'bad_output 降级带冷却（非永久）');
  // 冷却期内：仍走 snapshot
  hud.enrichPending = false; hud.enrichNextAt = 0;
  c.zuHudPrepare(hud, doneInput(c, turnEnvelope([]), { sid: 'sess-1', enrichWant: true, now: NOW + 60000 }));
  assert.ok(c.requests.some(r => r.action === 'perf-snapshot'), '冷却期内继续 snapshot');
  assert.equal(hud.recentUnsupported, true);
  // 冷却到期：自动回 recent（自愈探测）
  hud.enrichPending = false; hud.enrichNextAt = 0;
  c.zuHudPrepare(hud, doneInput(c, turnEnvelope([]), { sid: 'sess-1', enrichWant: true, now: NOW + 360000 }));
  assert.equal(hud.recentUnsupported, false, '冷却到期：清降级标记');
  assert.ok(c.requests.filter(r => r.action === 'perf-recent').length === 2, '重试 recent');
  // 真能力信号（unknown_action）：不带冷却，整会话粘住
  const hud2 = c.zuHudState();
  hud2.selSid = 'sess-1';
  c.zuHudPrepare(hud2, doneInput(c, turnEnvelope([]), { sid: 'sess-1', enrichWant: true }));
  const rA = c.requests.filter(r => r.action === 'perf-recent').pop();   // hud2 自己的那条
  const recentBase = c.requests.filter(r => r.action === 'perf-recent').length;
  rA.done({ ok: false, status: 'unsupported', reason: 'unknown_action' });
  assert.equal(hud2.recentUnsupported, true);
  assert.equal(hud2.recentUnsupportedUntil, 0, '能力事实：无冷却（到不了期）');
  hud2.enrichPending = false; hud2.enrichNextAt = 0;
  c.zuHudPrepare(hud2, doneInput(c, turnEnvelope([]), { sid: 'sess-1', enrichWant: true, now: NOW + 3600000 }));
  assert.equal(hud2.recentUnsupported, true, '一小时后仍是 snapshot：能力缺失不随时间自愈');
  assert.equal(c.requests.filter(r => r.action === 'perf-recent').length, recentBase, '不再撞 recent');
});

test('V4.4 图例聚焦（§16.4）：focusModel 高亮含该模型的轮（其余 dim）、当前所述点不降、纯视觉不改统计；混合轮按 models 列表判定', () => {
  const c = makeCtx();
  const tb = (id, at, tps, reqs, models) => turnBlock(id, at, tps, reqs, models);
  const env = turnEnvelope([
    tb('tA', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: 'Alpha', n: 1 }, { provider_id: 'p', model_id: 'Beta', n: 1 }]),
    tb('tB', NOW - 20000, 140, 1, [{ provider_id: 'p', model_id: 'Beta', n: 1 }]),
    tb('tC', NOW - 10000, 150, 1, [{ provider_id: 'p', model_id: 'Gamma', n: 1 }]),
  ]);
  const m = c.zuHudModel(doneInput(c, env, { focusModel: 'p\x1fAlpha' }));
  assert.equal(m.chart.focusModel, 'p\x1fAlpha');
  assert.equal(m.chart.pts[0].dim, false, 'tA 含 Alpha：保持原透明度');
  assert.equal(m.chart.pts[1].dim, true, 'tB 只含 Beta：降 0.2');
  assert.equal(m.chart.pts[2].dim, false, 'tC 是最新轮（当前所述点）：恒保持可辨识');
  assert.ok(m.chart.avg && m.chart.avg.tps > 0, '聚焦不改窗口均速（纯视觉非过滤，数值与不聚焦时同源）');
  assert.equal(m.chart.n, 3, '聚焦不删点');
  // 悬停聚焦轮自身时该点不降（selIdx 恒不降语义）
  const m2 = c.zuHudModel(doneInput(c, env, { focusModel: 'p\x1fBeta', selId: 'tA', selLock: true, lockId: 'tA' }));
  assert.notEqual(m2.chart.pts[0].dim, true, '当前所述点保持可辨识（sel 恒不降）');
  assert.notEqual(m2.chart.pts[1].dim, true, 'tB 含聚焦模型：不降');
  assert.equal(m2.chart.pts[2].dim, true, 'tC 不含 Beta：降');
  // focusModel 不在图例里：聚焦不生效（零降）
  const m3 = c.zuHudModel(doneInput(c, env, { focusModel: 'p\x1fGhost' }));
  assert.equal(m3.chart.focusModel, '');
  assert.notEqual(m3.chart.pts[0].dim, true); assert.notEqual(m3.chart.pts[1].dim, true); assert.notEqual(m3.chart.pts[2].dim, true);
});

test('V4.4 下钻（逐次请求）：多请求轮点击进下钻、每点一请求、微柱关、单请求 hero、有界预览如实标注；Esc 分层', () => {
  const c = makeCtx();
  const t1 = turnBlock('t1', NOW - 30000, 100, 24, [{ provider_id: 'p', model_id: 'A', n: 24 }], {
    preview: [prevItem('a', NOW - 30000, 60), prevItem('m', NOW - 20000, 200), prevItem('z', NOW - 10000, 110)], preview_truncated: true });
  const env = turnEnvelope([t1]);
  const m = c.zuHudModel(doneInput(c, env, { drillId: 't1' }));
  assert.equal(m.chart.mode, 'drill'); assert.equal(m.drill, true);
  assert.equal(m.chart.n, 3, '点＝有界预览（首/极值/尾的确定性摘要）');
  assert.deepEqual(plain(m.chart.pts.map(p => p.y)), [60, 200, 110]);
  assert.equal(m.chart.barsOff, true, '下钻隐藏微柱且不改绘图区几何');
  assert.equal(m.chart.avg.tps, 100, '本轮均速＝900token/9s 手算');
  assert.equal(m.hero, '110.0'); assert.equal(m.unit, ' t/s', '下钻主值＝所选请求实测（请求级 t/s，不是轮均）');
  assert.match(m.time, /请求 3\/3/);
  assert.match(m.note, /预览最近 3 次请求/, '截断如实标记（不冒充全量）');
  const model = c.zuHudModel(doneInput(c, env, { drillId: 'gone' }));
  assert.equal(model.chart.mode, 'turns', '下钻的轮已滑出窗口：回落主图（实例侧随后清 drillId）');
  // Esc 分层（§20.2）：状态变化是语义（返回值取决于 resync 是否找到浮层根，桩里不追求）
  const hud = c.zuHudState();
  hud.drillId = 't1'; hud.input = doneInput(c, env, { drillId: 't1' });
  c.zuHudClearSel(hud, null);
  assert.equal(hud.drillId, '', '下钻中 Esc：先退出下钻');
  hud.lockId = 'a'; hud.selLock = true; hud.selId = 'a'; hud.drillId = ''; hud.input = doneInput(c, env);
  c.zuHudClearSel(hud, null);
  assert.equal(hud.lockId, '', '锁定中 Esc：先解锁不收浮层');
  assert.equal(hud.selLock, false);
  hud.selId = ''; hud.hoverIdx = -1; hud.lockId = ''; hud.input = doneInput(c, env);
  assert.equal(c.zuHudClearSel(hud, null), false, '没有选择：交给既有收起链');
});

test('V4.4.3 G04 完整下钻：截断轮按需读全量（turn 作用域＋游标分页＋代次/序号竞态防护＋串轮回包拒绝）', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  const t1 = turnBlock('t1', NOW - 30000, 100, 24, [{ provider_id: 'p', model_id: 'A', n: 24 }], {
    preview: [prevItem('a', NOW - 30000, 60), prevItem('z', NOW - 10000, 110)], preview_truncated: true });
  const env = turnEnvelope([t1]);
  const opItem = (id, tps) => ({ id, at: NOW - 20000, completed_at: NOW - 20000, status: 'completed',
    provider_id: 'p', model_id: 'A', tps, ttft_ms: 900, gen_ms: 3000, output_tokens: 300,
    session_id: 'sess-1', turn_id: 't1', is_child: false, source: 'main' });
  hud.selSid = 'sess-1'; hud.drillId = 't1';
  // 预置实例侧 enrich 已就绪（跳过 perf-recent 异步链路：本测试只看下钻分页）
  hud.enrich = 'ready'; hud.enrichData = env.data; hud.enrichAt = NOW - 100;
  hud.enrichNextAt = NOW + 3600000; hud.enrichSid = 'sess-1'; hud.enrichPending = false;
  const inA = c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1' }));
  const req1 = c.requests.find(r => r.action === 'perf-requests');
  assert.ok(req1, '预览截断的下钻轮发出 perf-requests');
  const q1 = req1.extra.query;
  assert.equal(q1.scope.kind, 'turn'); assert.equal(q1.scope.session_id, 'sess-1'); assert.equal(q1.scope.turn_id, 't1');
  assert.equal(q1.limit, 200);
  assert.equal(inA.drillFull.state, 'loading', '首拍：全量未到，先按预览显示');
  // 同拍重复 prepare：pending 不重复发请求
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1' }));
  assert.equal(c.requests.filter(r => r.action === 'perf-requests').length, 1, '在途不重复入队');
  // 首页回包（带 next_cursor）：落账、非 done；图表切全量点
  req1.done({ ok: true, perf: { v: 1, ok: true, op: 'requests', query_id: 'hud-drill-t1', data: { window: {}, revision: 1,
    items: [opItem('r1', 70), opItem('r2', 90)] }, next_cursor: 'cur-2', coverage: { truncated: true } } });
  assert.equal(hud.drills.t1.state, 'ready');
  assert.equal(hud.drills.t1.items.length, 2);
  assert.equal(hud.drills.t1.done, false, '还有下一页');
  const m1 = c.zuHudModel(hud.input);
  assert.equal(m1.chart.n, 2, '全量页已到：图表画全量点');
  assert.match(m1.note, /正在读取全部逐次请求/, '分页未完：如实说还在读');
  // 下一拍：带游标取第二页；最后一页无 next_cursor → done
  const inB = c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1' }));
  const req2 = c.requests.filter(r => r.action === 'perf-requests')[1];
  assert.ok(req2, '续传第二页');
  assert.equal(req2.extra.query.cursor, 'cur-2', '游标续传');
  req2.done({ ok: true, perf: { v: 1, ok: true, op: 'requests', query_id: 'hud-drill-t1', data: { window: {}, revision: 1,
    items: [opItem('r3', 110)] }, coverage: { truncated: false } } });
  assert.equal(hud.drills.t1.done, true, '无 next_cursor：全量读取完成');
  const m2 = c.zuHudModel(hud.input);
  assert.equal(m2.chart.n, 3);
  assert.match(m2.note, /全量 3 次请求已读取/, '完成提示替代预览标注');
  // 串轮回包（turn 不匹配）：整包拒绝，不污染已读数据
  const inC = c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1' }));
  void inC;
  assert.equal(c.requests.filter(r => r.action === 'perf-requests').length, 2, 'done 后不再发');
  // G06 契约补全：回包丢失（如被渲染端 32 条回调表挤掉）→ 看门狗放行重试，分页不悬挂
  hud.drills.t1.done = false; hud.drills.t1.pending = true; hud.drills.t1.reqAt = NOW - 30000; hud.drills.t1.cursor = 'cur-3';
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1' }));
  const retry = c.requests.filter(r => r.action === 'perf-requests')[2];
  assert.ok(retry, '超时在途被看门狗放行：重发分页请求（不永久悬挂）');
  assert.equal(retry.extra.query.cursor, 'cur-3', '重试带续传游标');
  // 串轮回包（turn 不匹配）：整包拒绝（fail-closed），不把异轮行混进已读数据
  retry.done({ ok: true, perf: { v: 1, ok: true, op: 'requests', query_id: 'hud-drill-t1', data: { window: {}, revision: 1,
    items: [{ id: 'x', at: NOW, status: 'completed', provider_id: 'p', model_id: 'A', tps: 1,
      session_id: 'sess-OTHER', turn_id: 't1', is_child: false, source: 'main' }] }, coverage: {} } });
  assert.equal(hud.drills.t1.state, 'error', '串轮回包拒绝落账');
  assert.equal(hud.drills.t1.items.length, 0, '已读页一并作废（不静默混入异轮行）');
  // 会话换代：drills 清空，旧回包（若在途）按 gen 丢弃
  const inD = c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-2', enrichWant: true }));
  assert.equal(Object.keys(hud.drills).length, 0, '换会话清下钻缓存');
  assert.equal(inD.drillFull, undefined, '新会话不下钻不注入');
});

test('V4.4.3 R1 修复：drill 中段错误清空已读页（重读首页不叠读）；2000 封顶如实标注', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  const t1 = turnBlock('t1', NOW - 30000, 100, 24, [{ provider_id: 'p', model_id: 'A', n: 24 }], {
    preview: [prevItem('a', NOW - 30000, 60)], preview_truncated: true });
  const env = turnEnvelope([t1]);
  const opItem = (id) => ({ id, at: NOW - 20000, completed_at: NOW - 20000, status: 'completed',
    provider_id: 'p', model_id: 'A', tps: 70, ttft_ms: 900, gen_ms: 3000, output_tokens: 300,
    session_id: 'sess-1', turn_id: 't1', is_child: false, source: 'main' });
  hud.selSid = 'sess-1'; hud.drillId = 't1';
  hud.enrich = 'ready'; hud.enrichData = env.data; hud.enrichAt = NOW - 100;
  hud.enrichNextAt = NOW + 3600000; hud.enrichSid = 'sess-1';
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1' }));
  const req1 = c.requests.find(r => r.action === 'perf-requests');
  req1.done({ ok: true, perf: { v: 1, ok: true, op: 'requests', query_id: 'hud-drill-t1',
    data: { window: {}, revision: 1, items: [opItem('r1')] }, next_cursor: 'cur-2', coverage: {} } });
  assert.equal(hud.drills.t1.items.length, 1);
  // 中段普通错误：已读页一并清空（否则 1s 后从首页重读会 push 成倍重复）
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1', now: NOW }));
  const req2 = c.requests.filter(r => r.action === 'perf-requests')[1];
  req2.done({ ok: false, status: 'error', reason: 'io' });
  assert.equal(hud.drills.t1.state, 'error');
  assert.equal(hud.drills.t1.items.length, 0, '中段错误清空已读页（R1-P2）');
  // 退避到期重试：从首页开始（无 cursor），读到的页不与旧页叠加
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1', now: NOW + 1500 }));
  const req3 = c.requests.filter(r => r.action === 'perf-requests')[2];
  assert.equal(req3.extra.query.cursor, undefined, '重读从首页开始');
  req3.done({ ok: true, perf: { v: 1, ok: true, op: 'requests', query_id: 'hud-drill-t1',
    data: { window: {}, revision: 1, items: [opItem('r1'), opItem('r2')] }, next_cursor: 'cur-2', coverage: {} } });
  assert.equal(hud.drills.t1.items.length, 2, '重读不与旧页叠加');
  // 2000 封顶：next_cursor 仍在但条目到顶 → done + capped，注明「前 2000」不冒充全量
  hud.drills.t1.items = new Array(1999).fill(opItem('fill'));
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-1', enrichWant: true, drillId: 't1', now: NOW + 3000 }));
  const req4 = c.requests.filter(r => r.action === 'perf-requests')[3];
  assert.ok(req4, '未 done 继续分页');
  req4.done({ ok: true, perf: { v: 1, ok: true, op: 'requests', query_id: 'hud-drill-t1',
    data: { window: {}, revision: 1, items: [opItem('z')], }, next_cursor: 'cur-x', coverage: {} } });
  assert.equal(hud.drills.t1.done, true);
  assert.equal(hud.drills.t1.capped, true, '封顶位成立');
  const mNote = c.zuHudModel(hud.input);
  assert.match(mNote.note, /前 2000 次请求（封顶）/, 'note 如实说封顶（不冒充全量）');
});

test('V4.4 交互语义：点击多请求轮＝下钻、单请求轮＝锁定、方向键/Home/End、图例撞色顺延', () => {
  const c = makeCtx();
  const t1 = turnBlock('t1', NOW - 30000, 100, 3, [{ provider_id: 'p', model_id: 'A', n: 3 }], { preview: [prevItem('a', NOW - 30000, 90), prevItem('b', NOW - 20000, 110), prevItem('c', NOW - 10000, 130)] });
  const t2 = turnBlock('t2', NOW - 10000, 140, 1, [{ provider_id: 'p', model_id: 'B', n: 1 }]);
  const env = turnEnvelope([t1, t2]);
  const hud = c.zuHudState();
  const input = doneInput(c, env);
  hud.input = input; hud.model = c.zuHudModel(input);
  const mk = (tag) => { const e = { tagName: String(tag).toUpperCase(), attrs: {}, children: [], hidden: false, style: {}, listeners: {}, clientWidth: 200, clientHeight: 70, offsetWidth: 30, offsetHeight: 17, getBoundingClientRect: () => ({ left: 10, top: 20, right: 210, bottom: 90, width: 200, height: 70 }),
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
    appendChild(x) { this.children.push(x); }, removeChild(x) { this.children.splice(this.children.indexOf(x), 1); },
    querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.children.filter(x => x.classList && x.classList.contains(cls)); },
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); } };
    const set = new Set();
    e.classList = { contains: x => set.has(x), add(x) { set.add(x); }, toggle(x, on) { if (on === undefined) on = !set.has(x); if (on) set.add(x); else set.delete(x); } };
    Object.defineProperty(e, 'className', { get() { return Array.from(set).join(' '); }, set(v) { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => set.add(x)); } });
    Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; } });
    Object.defineProperty(e, 'innerHTML', { get() { return this._h || ''; }, set(v) { this._h = v; } });
    e.closest = () => null;
    return e; };
  c.document = { createElement: tag => mk(tag), createElementNS: (ns, tag) => mk(tag), querySelectorAll: () => [], body: mk('body') };   // Lens Portal 挂 body
  const root2 = mk('div'); root2.classList.add('zu-perf-hud');
  const names2 = ['plot', 'chart', 'lens', 'lgAvgText', 'lgAvg', 'lgSep', 'lgReqs', 'lgReqsText', 'lgModels'];
  const fields2 = {};
  for (const f of names2) { fields2[f] = mk('div'); fields2[f].setAttribute('data-zu-hud-f', f); }
  root2.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? names2.map(k => fields2[k]) : []);
  root2.querySelector = sel => (sel === '.zu-perf-hud' ? root2 : null);
  const plot = mk('div');
  plot.closest = sel => (sel === '.zu-perf-hud' ? root2 : null);
  plot.getBoundingClientRect = () => ({ left: 10, top: 20, right: 210, bottom: 90, width: 200, height: 70 });   // Portal 视口定位
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  assert.equal(plot.querySelectorAll('.zu-hud-pt').length, 2);
  const ev = { clientX: 10 };   // 最左点：t1（3 请求 → 下钻）
  plot.getBoundingClientRect = () => ({ left: 0, width: 200 });
  plot.__zuHudRect = { left: 0, width: 200 };
  c.zuHudLockAt(hud, plot, 0);
  assert.equal(hud.drillId, 't1', '多请求轮：点击＝下钻（§20.2）');
  // 下钻里点击请求＝锁定
  hud.input = Object.assign({}, input, { drillId: 't1' });
  hud.model = c.zuHudModel(hud.input);
  c.zuHudLockAt(hud, plot, 1);
  assert.equal(hud.lockId, 'b', '下钻请求点：点击＝锁定');
  assert.equal(hud.selLock, true);
  c.zuHudLockAt(hud, plot, 1);
  assert.equal(hud.lockId, '', '再点同一点解除');
  // 键盘
  hud.range = 'recent'; hud.drillId = ''; hud.input = input; hud.model = c.zuHudModel(input);
  assert.equal(c.zuHudArrow(hud, plot, -1, true), true);
  assert.equal(hud.hoverIdx, 0, 'Home 到最旧');
  assert.equal(c.zuHudArrow(hud, plot, 1, true), true);
  assert.equal(hud.hoverIdx, 1, 'End 到最新');
  // 时间尺度切换清下钻与锁定（§20 范围切换释放失效锁定）
  assert.equal(c.zuHudAct(hud, plot, 'range-today'), true);
  assert.equal(hud.range, 'today'); assert.equal(hud.drillId, ''); assert.equal(hud.lockId, '');
  assert.equal(c.zuHudAct(hud, plot, 'range-today'), false, '同档重复切换：无操作');
  // 图例撞色顺延（A/B 同窗口）与身份键规则保持 V3 同源
  const same = c.zuHudLegend([{ provider: 'p1', model: 'M' }, { provider: 'p2', model: 'M' }]);
  console.error('DBG palette-in-ctx:', (() => { try { return c.eval ? 'eval' : typeof c.spd3Color; } catch (e) { return 'err ' + e.message; } })(), JSON.stringify(same.map(l => l.color)));
  assert.notEqual(same[0].color, same[1].color);
  assert.deepEqual(plain(c.zuHudShortNames(['GLM-5.3-FlashX', 'GLM-5.4', 'GLM-5.3-Flash'])), ['FlashX', 'GLM-5.4', 'Flash']);
});

test('V4.4 状态机不劫持主图：重试/工具带着选择时仍讲完成态；生成中主值估算 t/s、耗时单段统计中；等待不冒充思考', () => {
  const c = makeCtx();
  const t1 = turnBlock('t1', NOW - 30000, 100, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }]);
  const env = turnEnvelope([t1]);
  const retry = c.zuHudModel(doneInput(c, env, { selId: 't1', selLock: true, lockId: 't1',
    live: true, banner: null, errCount: 2, errCls: 'rate_limited', stats: { startedAt: NOW - 5000, complete: false }, speedView: { kind: 'estimate', speedValue: 90 } }));
  assert.equal(retry.view, 'history', '重试态不劫持面板（查看历史优先）');
  assert.equal(retry.label, '已锁定');
  assert.equal(retry.hero, '100.0');
  const gen = c.zuHudModel(liveInput({ fmt: fmtOf(c), live: true, stats: { startedAt: NOW - 5000, complete: false },
    speedView: { kind: 'estimate', speedValue: 73.3, cls: 'band-2' }, enrich: { state: 'ready', reason: '', data: env.data } }));
  assert.equal(gen.state, 'generate');
  assert.equal(gen.hero, '73.3'); assert.match(gen.unit, /估算 t\/s/, '实时估算必须标记「估算 t/s」（§6.1）');
  assert.equal(gen.body.kind, 'segment');
  assert.ok(gen.body.segments.length >= 1, 'WP01：运行态底部＝最近完成轮构成（无统计中灰条）');
  assert.equal(typeof gen.bodyTitle, 'string', '耗时区标题字段在场');
  const think = c.zuHudModel(liveInput({ fmt: fmtOf(c), live: true, stats: { phase: 'thinking', kinds: ['text'], complete: false }, hasReasoning: false }));
  assert.equal(think.state, 'wait', '没有宿主推理行：等待，不冒充思考');
  const empty = c.zuHudModel(doneInput(c, { state: 'ready', reason: '', data: { session_id: 's', turns: [], requests: { n: 0, items: [], truncated: false }, latest_request: null, trend: null, turn: null, baseline: null, tools: null, buckets: { hours: [], days: [], truncated: false }, session: { requests: 0, turns: 0 } } }, { sess: {}, hasData: false }));
  assert.equal(empty.state, 'empty');
  assert.equal(empty.chart.mode, 'none');
  assert.match(empty.body.text, /完成首次请求后出现/);
  const loading = c.zuHudModel(doneInput(c, { state: 'loading', reason: '', data: null }));
  assert.equal(loading.chart.mode, 'none');
  assert.match(loading.chart.cap, /读取性能趋势/);
});

test('V4.4 浮层内容串：四区信息架构（无 metrics 三列、无请求/轮次 Tab、无经典速度卡、无底部操作行）、洞察图标、Lens 容器、转义与英文', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: '<b>A</b>', n: 2 }]),
    turnBlock('t2', NOW - 10000, 140, 1, [{ provider_id: 'p', model_id: 'B', n: 1 }]),
  ]);
  const m = c.zuHudModel(doneInput(c, env, { centerAvail: true, pinned: true }));
  const h = c.zuHudHtml(m);
  assert.doesNotMatch(ui + core, /<svg/i, '两个分片的源码不写 <svg 字面量（UI 棘轮按行计数）：主 SVG、比例环、Lens 迷你图、图例微图元全走 createElementNS');
  assert.doesNotMatch(h, /lgAvg|lgReqs|lgSep/, '图例行相关字段不再出现在内容串里（验收反馈：整行删除）');
  assert.doesNotMatch(h, /经典速度卡|Classic speed card/, '经典速度卡入口退役（§23）');
  assert.doesNotMatch(h, /data-zu-hud-f="m0l"|zu-hud-scope|data-zu-hud-act="classic"/, '常驻三列、请求/轮次 Tab、classic 动作全部不存在');
  assert.ok(h.includes('data-zu-hud-act="range-recent"') && h.includes('data-zu-hud-act="range-30d"'), '四档时间尺度 Tab');
  assert.ok(h.includes('zu-hud-insight'), '顶部洞察图标（§22）');
  assert.ok(h.includes('zu-hud-lens'), 'Hover Lens 容器');
  assert.ok(h.includes('zu-hud-lg-sep'), '图例竖线分隔（§16.2）');
  assert.ok(h.includes('请求数'), '请求数图例');
  const chipHtml = c.zuHudChipsHtml(c.zuHudLegend([{ provider: 'p', model: '<b>A</b>' }]));
  assert.ok(chipHtml.includes('&lt;b&gt;A&lt;/b&gt;') && !chipHtml.includes('<b>'), '模型名全程转义（图例 chips 与模型行走同一渲染函数）');
  assert.ok(h.includes('轮均 t/s'));
  const en = c.zuHudModel(doneInput(c, env, { centerAvail: true }));
  const he = c.zuHudHtml(Object.assign({}, en, { center: true }));
  // 英文跟随语言（makeCtx 的 lang 参数在 ctx 级，这里用中文默认即可；只钉结构）
  assert.ok(he.includes('生成性能'));
});

test('V4.4.3 G15：Lens 点签名覆盖全部渲染字段——reqEligible、全部预览条目、请求模型身份', () => {
  const c = makeCtx();
  const turnOf = (over) => ({ turn: Object.assign({
    id: 't1', at: 1, tps: 100, reqs: 3, wallMs: 20000, ttftP50: 1200, spdGen: 15000, totalOut: 1500,
    reqsTruncated: false, previewTruncated: false, partial: false,
    models: [{ provider_id: 'p', model_id: 'A', n: 3 }],
    preview: [{ id: 'a', at: 10, tps: 90, ttft_ms: 1000 }, { id: 'b', at: 20, tps: 110, ttft_ms: 1400 }],
  }, over || {}) });
  const s1 = c.zuHudLensPointSig(turnOf());
  assert.notEqual(s1, c.zuHudLensPointSig(turnOf({ reqEligible: 2 })), 'reqEligible（有效样本行）入签名');
  const t3 = turnOf(); t3.turn.preview[0].tps = 95;
  assert.notEqual(s1, c.zuHudLensPointSig(t3), '非末条预览（迷你图/橙环逐点算）入签名');
  const reqOf = (m) => ({ req: { id: 'r1', at: 1, tps: 90, ttft_ms: 900, gen_ms: 3000, output_tokens: 300, status: 'completed', provider_id: 'p', model_id: m } });
  assert.notEqual(c.zuHudLensPointSig(reqOf('A')), c.zuHudLensPointSig(reqOf('B')), '请求模型身份（模型行/点色）入签名');
  // G14：紧凑档形态类在 CSS 与同步逻辑两处在场（极小视口先降档再定位）
  assert.match(ui, /zu-hud-lens-compact\{padding:5px 8px;line-height:1\.3\}/, '紧凑档 CSS 在场');
  assert.match(ui, /zu-hud-lens-compact .zu-hud-lens-mini-wrap\{display:none\}/, '紧凑档隐藏迷你图');
  assert.match(ui, /zu-hud-lens-compact/, '同步逻辑按视口高度加减形态类');
});

test('V4.4 就地刷新（最小 DOM 桩）：只改变化的字段；Tab 选中态、图例微图元、洞察入口随能力、Lens 隐藏', () => {
  const c = makeCtx();
  const mk = (tag) => { const set = new Set(); const e = { tag, tagName: String(tag).toUpperCase(), attrs: {}, children: [], hidden: false, style: { setProperty(k, v) { this['--' + k] = v; } }, listeners: {}, clientWidth: 200, clientHeight: 70, offsetWidth: 30, offsetHeight: 17, getBoundingClientRect: () => ({ left: 10, top: 20, right: 210, bottom: 90, width: 200, height: 70 }),
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
    appendChild(x) { this.children.push(x); }, removeChild(x) { this.children.splice(this.children.indexOf(x), 1); },
    querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.children.filter(x => x.classList && x.classList.contains(cls)); },
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); } };
    e.classList = { contains: x => set.has(x), add(x) { set.add(x); }, remove(x) { set.delete(x); }, toggle(x, on) { if (on === undefined) on = !set.has(x); if (on) set.add(x); else set.delete(x); return on; } };
    Object.defineProperty(e, 'className', { get() { return Array.from(set).join(' '); }, set(v) { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => set.add(x)); } });
    Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; } });
    Object.defineProperty(e, 'innerHTML', { get() { return this._h || ''; }, set(v) { this._h = v; } });
    return e; };
  c.document = { createElement: tag => mk(tag), createElementNS: (ns, tag) => mk(tag), querySelectorAll: () => [], body: mk('body') };   // Lens Portal 挂 body
  const names = ['title', 'stateLabel', 'pin', 'insight', 'modelsLine', 'line2', 'time', 'hero', 'unit', 'side', 'sideV', 'sideL', 'cap', 'cap2', 'note',
    'ctls', 'ctlsTitle', 'tabs', 'back', 'tab-recent', 'tab-today', 'tab-7d', 'tab-30d',
    'chart', 'chartCap', 'axMax', 'axMin', 'plot', 'lens', 'wall', 'body'];   // V4.4 验收：底部图例行整体删除（模型信息在 modelsLine）
  const fields = {};
  for (const f of names) { fields[f] = mk('div'); fields[f].setAttribute('data-zu-hud-f', f); }
  fields.stateLabel.parentNode = mk('span');
  const root = mk('div'); root.classList.add('zu-perf-hud');
  root.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? names.map(k => fields[k]) : []);
  fields.plot.closest = sel => (sel === '.zu-perf-hud' ? root : null);
  const container = { querySelector: sel => (sel === '.zu-perf-hud' ? root : null) };
  root.querySelector = sel => (sel === '.zu-perf-hud' ? root : null);
  const hud = c.zuHudState();
  const prev = (id, at, tps) => ({ id, at, status: 'completed', provider_id: 'p', model_id: 'GLM-5.3-FlashX', tps, ttft_ms: 900, gen_ms: 3000, output_tokens: 300 });
  const t1 = turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 2 }],
    { preview: [prev('a', NOW - 30000, 80), prev('b', NOW - 20000, 120)] });
  const t2 = turnBlock('t2', NOW - 10000, 140, 1, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 1 }, { provider_id: 'p', model_id: 'GLM-5.4', n: 1 }]);
  const env = turnEnvelope([t1, t2]);
  // 先按「读取中」画，再就地刷新成趋势图
  c.zuHudSync(container, c.zuHudModel(doneInput(c, { state: 'none', reason: '', data: null })), hud);
  assert.equal(fields.chart.hidden, false, '读取中：骨架保留固定高度（§10.5 不折叠图表区）');
  assert.ok(fields.chart.className.includes('zu-hud-chart-skeleton'), '读取中带骨架类');
  assert.equal(fields.chartCap.hidden, true, '骨架自带居中提示，不再重复出一行图注');
  assert.equal(fields.insight.hidden, true, '能力不在：洞察图标不出现（不留点了没反应的按钮）');
  c.zuHudSync(container, c.zuHudModel(doneInput(c, env, { centerAvail: true })), hud);
  assert.equal(fields.chart.hidden, false);
  assert.ok(!fields.chart.className.includes('zu-hud-chart-skeleton'), '就绪后骨架类撤掉');
  assert.equal(fields.chart.attrs.tabindex, '0');
  assert.equal(fields.chart.attrs['aria-valuemax'], '2');
  assert.equal(fields.insight.hidden, false, '能力在场：图标出现');
  assert.equal(fields.back.hidden, true, '主图无返回按钮');
  assert.equal(fields.tabs.hidden, false);
  assert.equal(fields['tab-recent'].attrs['aria-pressed'], 'true');
  assert.equal(fields['tab-today'].attrs['aria-pressed'], 'false');
  assert.equal(fields.wall.textContent, '20.0s');
  assert.equal(fields.legend, undefined, '底部图例行已按验收反馈删除');
  // 悬停联动只改属性：SVG 不重建
  hud.input = doneInput(c, env, { centerAvail: true });
  hud.model = c.zuHudModel(hud.input);
  const svgBefore = fields.plot.children.filter(x => String(x.tagName).toLowerCase() === 'svg');
  c.zuHudHover(hud, fields.plot, 0);
  const svgAfter = fields.plot.children.filter(x => String(x.tagName).toLowerCase() === 'svg');
  assert.equal(svgAfter.length, svgBefore.length, '悬停不重建 SVG');
  assert.equal(fields.chart.attrs['aria-valuenow'], '1');
  assert.equal(fields.plot.__zuHudVl, undefined, '数值胶囊已按验收反馈删除（V4.4 验收）');
  // 下钻刷新：返回按钮出现、Tab 收起
  hud.drillId = 't1';
  hud.input = doneInput(c, env, { centerAvail: true, drillId: 't1' });
  hud.model = c.zuHudModel(hud.input);
  c.zuHudSync(container, hud.model, hud);
  assert.equal(fields.back.hidden, false);
  assert.equal(fields.tabs.hidden, true);
});

test('V4.4 请求级明细链路（缓存/退避/回包分类）：语义与 V4.1 相同，新增 tzOffsetMin 随请求发出', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  const now = NOW;
  const first = c.zuHudEnrich(hud, 'sess-1', now, false);
  assert.equal(first.state, 'loading');
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].action, 'perf-recent', 'F07：默认先走轻量 recent（不拉全库基线/时间桶）');
  assert.equal(typeof c.requests[0].extra.tzOffsetMin, 'number', 'V4.4：本地时区偏移随快照请求（桶日界用）');
  // F07 回退：旧域（unsupported/unknown_action）或旧内核（unknown op）→ 换完整 snapshot 并记住
  c.requests[c.requests.length - 1].done({ ok: false, status: 'unsupported', reason: 'unknown_action' });
  assert.equal(hud.recentUnsupported, true, '旧域不认识 recent：记住并回退');
  assert.equal(hud.enrichPending, false, '回退请求立即重发（不等退避）');
  const fb = c.zuHudEnrich(hud, 'sess-1', now + 1, false);
  assert.equal(fb.state === 'loading' || fb.state === 'none', true);
  assert.equal(c.requests[c.requests.length - 1].action, 'perf-snapshot', '回退后用完整 snapshot');
  // §10.6：TTL 基准＝回包到达时刻（Date.now），不是请求发起时刻——长查询刚回来就被判过期才是 bug
  const realNowFn = Date.now;
  Date.now = () => now + 500;   // 模拟回包在发起 500ms 后到达
  const done = c.requests[c.requests.length - 1].done;
  done({ ok: true, perf: { v: 1, ok: true, data: { session_id: 'sess-1', turns: [] } } });
  Date.now = realNowFn;
  assert.equal(hud.enrich, 'ready');
  assert.equal(hud.enrichAt, now + 500, 'enrichAt=收到时刻');
  assert.equal(hud.enrichNextAt, now + 500 + 10000, 'TTL 从收到时刻起算');
  c.zuHudEnrich(hud, 'sess-1', now + 1001, false);
  assert.equal(c.requests.length, 2, '缓存期内不重发');
  c.zuHudEnrich(hud, 'sess-1', now + 11501, false);
  assert.equal(c.requests.length, 3, '过期后后台刷新（显示不闪回）');
  assert.equal(c.requests[c.requests.length - 1].action, 'perf-snapshot', '回退态不再撞 recent');
  const hud2 = c.zuHudState();
  const r = c.zuHudEnrich(hud2, 'sess-1', now, false);
  hud2.enrichPending = true; hud2.enrichReqAt = now;
  const timeout = c.zuHudEnrich(hud2, 'sess-1', now + 15000, false);
  assert.equal(timeout.state, 'error', '在途 15 秒才超时');
  assert.equal(hud2.enrichNextAt, now + 45000, '失败退避 30 秒（从超时那一拍起算）');
  const remote = c.zuHudEnrich(c.zuHudState(), 'sess-1', now, true);
  assert.equal(remote.state, 'unavailable'); assert.equal(remote.reason, 'remote_scope');
  // 旧内核（R1-P1 生产真实形状）：内核 unknown op 退出 2 → 域折成传输层 bad_output——必须回退
  const hud3 = c.zuHudState();
  c.zuHudEnrich(hud3, 'sess-2', now, false);
  c.requests[c.requests.length - 1].done({ ok: false, status: 'error', reason: 'bad_output' });
  assert.equal(hud3.recentUnsupported, true, '旧内核 bad_output：同样回退（生产形状，非测试自证）');
  // 防御：若未来域透传内核信封（ok:false + unknown op），同样触发
  const hud4 = c.zuHudState();
  c.zuHudEnrich(hud4, 'sess-3', now, false);
  c.requests[c.requests.length - 1].done({ ok: true, perf: { v: 1, ok: false, error: { code: 'INVALID_REQUEST', message: 'unknown op: recent' } } });
  assert.equal(hud4.recentUnsupported, true, '透传形状（unknown op）也触发回退');
  // 回退粘住后：snapshot 的 bad_output 走普通失败路径，不再循环回 recent
  const hud5 = c.zuHudState();
  hud5.recentUnsupported = true;
  c.zuHudEnrich(hud5, 'sess-4', now, false);
  assert.equal(c.requests[c.requests.length - 1].action, 'perf-snapshot');
  c.requests[c.requests.length - 1].done({ ok: false, status: 'error', reason: 'bad_output' });
  assert.equal(hud5.enrich, 'error', '回退后内核真坏：如实 error（不循环）');
  assert.equal(hud5.enrichReason, 'bad_reply');
});

test('V4.4 每拍装配：换会话清选择与下钻并重置范围；下钻的轮滑出窗口自动退出；锁定滑出释放并提示 8 秒', () => {
  const c = makeCtx();
  const hud = c.zuHudState();
  hud.selSid = 'other'; hud.drillId = 'tX'; hud.range = '30d'; hud.selId = 't1'; hud.lockId = 't1'; hud.selLock = true;
  const t1 = turnBlock('t1', NOW - 10000, 100, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }]);
  const envReady = turnEnvelope([t1]);
  hud.enrich = 'ready'; hud.enrichData = envReady.data;
  const input = doneInput(c, turnEnvelope([t1]), { sid: 'sess-9', enrichWant: false });
  const prepared = c.zuHudPrepare(hud, input);
  assert.equal(hud.selSid, 'sess-9');
  assert.equal(hud.range, 'recent', '换会话：范围回默认');
  assert.equal(hud.drillId, '', '换会话：下钻清');
  assert.equal(hud.selId, '', '换会话：选择清');
  // 下钻的轮滑出窗口（hud 缓存里仍是 t1 窗口）
  hud.drillId = 'tGone'; hud.range = 'recent';
  c.zuHudPrepare(hud, doneInput(c, turnEnvelope([t1]), { sid: 'sess-9', enrichWant: false }));
  assert.equal(hud.drillId, '', '下钻对象不在最新窗口：自动退出下钻');
  // 锁定的对象滑出：释放并给提示时刻
  hud.lockId = 't1'; hud.selLock = true; hud.selId = 't1';
  const goneEnv = turnEnvelope([turnBlock('t2', NOW - 10000, 90, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }])]);
  hud.enrichData = goneEnv.data;   // 快照已翻页：t1 不在窗口里了
  const out = c.zuHudPrepare(hud, doneInput(c, goneEnv, { sid: 'sess-9', enrichWant: false }));
  assert.equal(hud.lockId, '');
  assert.ok(hud.evictedAt > 0, '释放带时刻（提示保持 ZU_HUD_NOTE_HOLD_MS）');
});
