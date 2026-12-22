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

test('V4.5 最近完成（轮次主图）：主值＝窗口均速、统计行、模型行、所述轮身份进耗时区、耗时＝轮块互斥构成（V4.4「主值＝所选轮」已被替代）', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }], { preview: [prevItem('a', NOW - 30000, 100), prevItem('b', NOW - 20000, 130), prevItem('c', NOW - 10000, 140)] }),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 1 }, { provider_id: 'p', model_id: 'GLM-5.4', n: 1 }]),
  ]);
  const m = c.zuHudModel(doneInput(c, env));
  assert.equal(m.state, 'idle'); assert.equal(m.label, '最近完成');
  assert.equal(m.hero, '100.0', 'V4.5：主值＝窗口均速 2500token/25s（手算），不随所选轮变');
  assert.equal(m.unit, '窗口均速 t/s');
  assert.ok(m.cap && m.capCls, '档位文字走十档色同源');
  assert.equal(m.cap2, '', 'V4.5 验收反馈：会话均速四个档都不再显示');
  assert.deepEqual(plain(m.stats), { avg: 100, latest: 160, hi: 160, lo: 120, reqs: 5, models: 2 }, '统计行：最新/最高/最低轮、请求数、模型数');
  assert.equal(m.statsLabels[0][0], '最新轮', '辅助格按当前图的有效粒度标注');
  assert.equal(m.ct, '最近 2 轮', '右栏标题写最近 N 轮');
  assert.equal(m.time, '', '「本轮 N 次请求」不再占顶部时间行');
  assert.equal(m.bodySub, '2 个模型 · 本轮 2 次请求 · 160.0 t/s', '所述轮的模型构成、请求数、轮均速在标题旁（V4.5 验收反馈：日期时刻前缀已删）；标题不带「耗时」');
  assert.equal(m.bodyTitle, '最近轮次', '底部标题＝最近轮次');
  assert.deepEqual(plain(m.modelsLine.map(x => x.name)), ['GLM-5.3-FlashX', 'GLM-5.4'], '模型行显示完整模型名（截短简称已退役，chips 不再剥共享前缀）');
  const ch = m.chart;
  assert.equal(ch.kind, 'bars', '最近档默认柱状图');
  assert.deepEqual(plain([ch.lo, ch.hi]), [0, 160], '柱状图纵轴从 0 起、按真实峰值封顶（160 已是整档）');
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

test('子代理口径（2026-12-14）：时间行「3+2 次请求」、轮对象带 subReqs；无子时文案不变', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 10000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }],
      { sub_requests: 2, preview: [prevItem('a', NOW - 30000, 100), Object.assign(prevItem('s', NOW - 20000, 90), { sub: true })] }),
  ]);
  const turns = c.zuHudTurnList(env);
  assert.equal(turns[0].subReqs, 2, '轮对象映射 sub_requests');
  assert.equal(turns[0].preview.some(p => p.sub), true, '预览子行带标记');
  const m = c.zuHudModel(doneInput(c, env, { selId: 't1' }));
  assert.match(m.bodySub, /本轮 3\+2 次请求/, 'V4.5：所述轮的请求数（主+子）在耗时区标题旁');
  const envPlain = turnEnvelope([turnBlock('t2', NOW - 10000, 120, 3, [{ provider_id: 'p', model_id: 'M', n: 3 }])]);
  const m2 = c.zuHudModel(doneInput(c, envPlain, { selId: 't2' }));
  assert.match(m2.bodySub, /本轮 3 次请求/, '无子轮不加尾注');
});

test('V4.5 气泡不拦指针：气泡上没有任何指针监听，「进气泡」时所述点不动（指针其实还在绘图区上）；让位／尾巴／可点光标全部退役', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  const input = doneInput(c, turnEnvelope(turnsOf(c, [40, 200])));
  hud.input = input; hud.model = c.zuHudModel(input);
  const dom = mkHudDom();
  c.zuHudPlotSync(dom.plot, hud.model.chart, hud);
  const p1 = c.zuHudPtAt(hud.model.chart, hud.model.chart.pts[1]);
  ptrMove(dom.plot, p1.x / 100 * 200, p1.y / 100 * 100);
  assert.equal(hud.hoverIdx, 1, '前提：绘图区悬停照常换点');
  const lens = c.document.body.children.filter(x => x.classList.contains('zu-hud-lens')).pop();
  assert.ok(lens, '前提：气泡已挂 body');
  const listeners = Object.keys(lens.listeners || {});
  assert.equal(listeners.length, 0, '气泡不挂任何监听（mousedown／click／pointerleave／pointermove 全部退役）');
  const offX = p1.x / 100 * 200 - 150;   // 旧「跟手换点」会在这里换成点 0：现在事件到不了气泡、也不转发
  assert.equal(c.zuHudIndexAt(dom.plot, offX), 0, '前提：落点确在点 0 列');
  ptrMove(lens, offX, Math.max(4, p1.y / 100 * 100 - 30));
  assert.equal(hud.hoverIdx, 1, '气泡上的 pointermove 不改悬停（所述点不动）');
  assert.match(ui, /\.zu-hud-lens\{[^}]*pointer-events:none/, '样式声明气泡不拦指针');
  assert.doesNotMatch(ui, /zu-hud-lens-tail|zu-hud-click|__zuHudSynthAt|__zuHudPtrX|__zuHudLensDodge/, '让位／尾巴／可点光标／合成离开守卫在源码里零实现');
});

test('预览瘦身后旧轮下钻的锁定不被清（2026-12-14 N1）：drillId 仍在池内时，已读下钻全量列表参与查找', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  const turns = turnsOf(c, [100, 110, 120, 130]);
  for (let i = 0; i < 3; i++) { turns[i].preview = []; turns[i].preview_truncated = true; }   // 旧 3 轮瘦身后的池形态
  const env = turnEnvelope(turns);
  hud.selSid = 'sess-slim';   // 钉住会话：首拍不算换代（换代会清下钻与锁定）
  // 预置 enrich 已就绪（同下钻分页用例的既有写法）：否则淘汰判定整段被跳过，测试空转
  hud.enrich = 'ready'; hud.enrichData = env.data; hud.enrichAt = NOW - 100;
  hud.enrichNextAt = NOW + 3600000; hud.enrichSid = 'sess-slim'; hud.enrichPending = false;
  hud.drillId = 't0';
  hud.drills = { t0: { state: 'ready', done: true, items: [prevItem('r-old', NOW - 240000, 100)], cursor: null, pending: false, reqAt: 0 } };
  hud.lockId = 'r-old'; hud.selId = 'r-old';
  const inp = c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-slim', enrichWant: true, drillId: 't0' }));
  assert.equal(inp.enrich.state, 'ready', '前提：淘汰判定真的跑了（enrich 就绪）');
  assert.equal(hud.drillId, 't0', '下钻对象仍在池内');
  assert.equal(hud.lockId, 'r-old', '预览置空轮的下钻请求：凭已读全量列表保持锁定');
  assert.equal(hud.selId, 'r-old', '悬停同理不被清');
  assert.equal(hud.evicted, false, '不弹「超出趋势窗口」');
  // 反向锁：真滑出（drillId 不在池内）仍清；下钻列表里也找不到的请求仍清
  hud.drillId = 'gone'; hud.lockId = 'r-old'; hud.selId = 'r-old';
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-slim', enrichWant: true, drillId: 'gone' }));
  assert.equal(hud.drillId, '', '真滑出池外：下钻照常退出');
  assert.equal(hud.lockId, '', '滑出后锁定照常释放');
  hud.drillId = 't0'; hud.lockId = 'r-x'; hud.selId = 'r-x';
  c.zuHudPrepare(hud, doneInput(c, env, { sid: 'sess-slim', enrichWant: true, drillId: 't0' }));
  assert.equal(hud.lockId, '', '下钻列表与预览都没有的请求：照常判滑出');
});

test('V4.5 G03：池里有轮被读取预算截断时主值单位标注「样本」；所述轮请求数带「≥」（V4.4「最新轮完整就不背样本口径」已被替代）', () => {
  const c = makeCtx();
  const envT = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }]),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 2 }], { reqs_truncated: true }),
  ]);
  const mt = c.zuHudModel(doneInput(c, envT));
  assert.equal(mt.hero, '100.0');
  assert.equal(mt.unit, '样本均速 t/s', '截断轮的加权只覆盖前 1000 次请求：窗口均速不冒充全量');
  // 截断在中间轮：窗口均速同样只覆盖已读样本
  const envM = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 3 }], { reqs_truncated: true }),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 2 }]),
  ]);
  const mm = c.zuHudModel(doneInput(c, envM));
  assert.equal(mm.unit, '样本均速 t/s', '池里任一轮截断：窗口均速就只覆盖已读样本');
  assert.equal(mm.bodySub.includes('≥'), false, '完整轮请求数不加「≥」');
  // 所述轮是截断轮：耗时区标题旁请求数带「≥」（读到 1000 只是下界）
  assert.ok(/≥ 2 次请求/.test(mt.bodySub), '截断轮披露「≥ N 次请求」，实际 ' + mt.bodySub);
});

test('V4.4 单模型轮基准与"须线退役"纵轴钉：单模型显示较同模型历史、混合不比较；纵轴只按显示点、轮内极值不拉轴', () => {
  const c = makeCtx();
  const single = turnEnvelope([turnBlock('t1', NOW - 10000, 120, 1, [{ provider_id: 'p', model_id: 'GLM-5.3-FlashX', n: 1 }])]);
  const ms = c.zuHudModel(doneInput(c, single));
  // V4.4.1 R13：轮均速度不再与请求级历史基准混用——只报身份；V4.5 起身份落在耗时区标题旁（主值区让给统计行）
  assert.match(ms.bodySub, /GLM-5\.3-FlashX · 本轮 1 次请求 · 120\.0 t\/s$/, '单模型轮：模型名＋请求数＋轮均速');
  assert.equal(ms.sideV, '', 'V4.5：最近完成态不再出右侧辅值');
  assert.deepEqual(plain(ms.modelsLine.map(x => x.name)), ['GLM-5.3-FlashX']);
  // 须线退役（§12.2）：轮块带着 ±500 的轮内极值，主图纵轴仍只按显示点（120、160）取整留白
  const wild = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }], { min_tps: 5, max_tps: 900 }),
    turnBlock('t2', NOW - 10000, 160, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }], { min_tps: 8, max_tps: 950 }),
  ]);
  const mw = c.zuHudModel(doneInput(c, wild, { chartKind: 'trend' }));
  assert.deepEqual(plain([mw.chart.lo, mw.chart.hi]), [120, 160], '折线图轴只按显示点（120/160 已是整档），轮内 min/max 5/950 完全不参与');
  const mwBar = c.zuHudModel(doneInput(c, wild));
  assert.deepEqual(plain([mwBar.chart.lo, mwBar.chart.hi]), [0, 160], '柱状图从 0 起、按显示点封顶（160 已是整档），轮内 min/max 5/950 同样不参与');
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
  assert.equal(m.sideV, '', 'V4.5：请求数由统计行「请求数」格唯一承载，主值旁不再重复挂一份');
  assert.ok(m.stats && m.stats.reqs === 18, `统计行请求数＝未读取桶之外各桶的合计 5+6+7（实际 ${m.stats && m.stats.reqs}）`);
  assert.ok(/部分统计/.test(m.scope), '标题行作用域标签如实标注部分统计');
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
  assert.equal(m2.sideV, '', '完整口径同样不挂（请求数在辅助格）');
  assert.equal(m2.chart.partialCov, false);
  // 全部桶都未读取：不说「还没有请求」，说「部分时段尚未统计」
  const days3 = days.map(d => Object.assign({}, d, { requests: 0, eligible: 0, weighted_tps: null, cov: 'uncovered' }));
  const m3 = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days3 }, coverage: { truncated: true } } }));
  assert.match(m3.chart.cap, /部分时段尚未统计/, '扫描范围外不冒充零请求');
});

test('V4.5 聚合桶身份色（12-18 用户反馈：柱子怎么都是灰色）：桶点带「请求最多模型」的身份键、并列取键序小者；聚合档无筛选不给强调集合（每根柱都亮身份色）', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const mkDay = (models) => ({ from_ms: day0, until_ms: day0 + 86400000, requests: 9, eligible: 9, output_tokens: 9000, gen_ms: 90000, weighted_tps: 100, cov: 'complete', models });
  const env = turnEnvelope([turnBlock('t9', NOW - 5000, 150, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }])]);
  const ov = (days) => ({ state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days,
    model_stats: [statsEntry('p', 'A', 5, 5, 5000, 50000), statsEntry('p', 'B', 4, 4, 4000, 40000)] }, coverage: { truncated: false }, asOfMs: NOW });
  const m1 = c.zuHudModel(doneInput(c, env, { range: '7d', overview: ov([mkDay([{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 5 }])]) }));
  assert.equal(m1.chart.pts[0].key, K('p', 'B'), '桶柱身份键＝该桶请求最多的模型（B 5 > A 3）');
  const m2 = c.zuHudModel(doneInput(c, env, { range: '7d', overview: ov([mkDay([{ provider_id: 'p', model_id: 'B', n: 2 }, { provider_id: 'p', model_id: 'A', n: 2 }])]) }));
  assert.equal(m2.chart.pts[0].key, K('p', 'A'), '并列 2:2：取身份键序小者（确定性）');
  assert.equal(m2.chart.emph, null, '聚合档无筛选：不给强调集合（每根柱都按主模型亮色，不按最近使用／请求最多变暗）');
  assert.equal(m2.chart.legend.some(l => l.key === K('p', 'A')) && m2.chart.legend.some(l => l.key === K('p', 'B')), true, '图例仍列各桶出现过的模型');
  const mf = c.zuHudModel(doneInput(c, env, { range: '7d', filterKey: K('p', 'A'), overview: ov([mkDay([{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 5 }])]) }));
  assert.deepEqual(plain(Object.keys(mf.chart.emph)), [K('p', 'A')], '筛选态：强调集合＝所选模型（其余模型的桶变暗）');
});

test('F01+ 聚合档第二行（2026-12-17 用户反馈）：模型图例＝各桶明细并集、时间＝截至窗口末笔请求；旧信封不伪造', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [];
  for (let i = 0; i < 7; i++) days.push({ from_ms: day0 - (6 - i) * 86400000, until_ms: day0 - (5 - i) * 86400000,
    requests: i + 1, eligible: i, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: 100 + i, cov: 'complete',
    models: i % 2 ? [{ provider_id: 'p', model_id: 'B', n: i + 1 }] : [{ provider_id: 'p', model_id: 'A', n: i + 1 }] });
  const env = turnEnvelope([turnBlock('t9', NOW - 5000, 150, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }])]);
  const m = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days },
      coverage: { truncated: false, from_ms: days[0].from_ms, to_ms: day0 + 3600000 }, asOfMs: NOW } }));
  assert.deepEqual(plain(m.modelsLine.map(l => l.name)), ['A', 'B'], '桶模式图例＝各桶模型明细并集（先到先列）');
  assert.match(m.asOf, /\d{4}-\d{2}-\d{2} /, '聚合档截至时间（V4.5 验收反馈：放右栏脚右下角，不再占主值区）');
  assert.equal(m.asOfFull, new Date(day0 + 3600000).toLocaleString(), '截至 title＝窗口内最后一笔请求时刻');
  assert.equal(m.time == null || m.time === '', true, '主值区不再挂截至时间行');
  // 旧信封（桶无 models、coverage 无 to_ms）：图例不伪造，时间退查询时刻 asOfMs
  const mOld = c.zuHudModel(doneInput(c, env, { range: '7d',
    overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days.map(d => Object.assign({}, d, { models: undefined })) },
      coverage: { truncated: false }, asOfMs: NOW } }));
  assert.equal(mOld.modelsLine.length, 0, '旧信封无模型明细：图例空');
  assert.ok(mOld.asOf && mOld.asOf.length > 0, '旧信封截至时间退 asOfMs');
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
  assert.equal(g2.scope, '', '没读到数据不标注作用域');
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

test('V4.5 下钻（逐次请求）：多请求轮点击进下钻、每点一请求、微柱关、主值恒整轮真值、所选请求速度进耗时区、有界预览如实标注；Esc 分层', () => {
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
  assert.equal(m.hero, '100.0', 'V4.5：下钻主值仍是整轮真值（100.0），不随所选请求变（V4.4「单请求 hero」已被替代）');
  assert.match(m.bodySub, /M1 · 单次请求 3\/3 · 110\.0 t\/s$/, '所选请求的模型、序号、请求级速度在耗时区标题旁');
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

test('V4.5 浮层内容串：标题行＋统计行＋双栏（左排行／右图表）＋底部耗时；无 metrics 三列、无请求/轮次 Tab、无经典速度卡、无底部操作行；洞察图标、Lens 容器、转义', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: '<b>A</b>', n: 2 }]),
    turnBlock('t2', NOW - 10000, 140, 1, [{ provider_id: 'p', model_id: 'B', n: 1 }]),
  ]);
  const m = c.zuHudModel(doneInput(c, env, { centerAvail: true, pinned: true }));
  const h = c.zuHudHtml(m);
  assert.doesNotMatch(ui + core, /<svg/i, '两个分片的源码不写 <svg 字面量（UI 棘轮按行计数）：主 SVG、比例环、Lens 迷你图全走 createElementNS');
  assert.doesNotMatch(h, /lgAvg|lgReqs|lgSep/, '图例行相关字段不再出现在内容串里（验收反馈：整行删除）');
  assert.doesNotMatch(h, /经典速度卡|Classic speed card/, '经典速度卡入口退役（§23）');
  assert.doesNotMatch(h, /data-zu-hud-f="m0l"|zu-hud-scope|data-zu-hud-act="classic"|zu-hud-ctls|zu-hud-meta"/, '常驻三列、请求/轮次 Tab、classic 动作、旧趋势控制行与 meta 行全部不存在');
  assert.ok(h.includes('data-zu-hud-act="range-recent"') && h.includes('data-zu-hud-act="range-30d"'), '四档时间尺度 Tab');
  assert.ok(h.includes('zu-hud-insight'), '顶部洞察图标（§22）');
  assert.ok(h.includes('zu-hud-lens'), 'Hover Lens 容器');
  for (const part of ['data-zu-hud-f="stats"', 'data-zu-hud-f="stat-4"', 'data-zu-hud-f="split"', 'data-zu-hud-f="rankList"', 'data-zu-hud-f="search"',
    'data-zu-hud-act="sort-speed"', 'data-zu-hud-act="sort-share"', 'data-zu-hud-act="compare"', 'data-zu-hud-act="kind-bars"', 'data-zu-hud-act="kind-trend"',
    'data-zu-hud-act="gran-request"', 'data-zu-hud-act="rank-toggle"', 'data-zu-hud-act="locate"', 'data-zu-hud-f="ct"', 'data-zu-hud-f="avgLine"',
    'data-zu-hud-f="rangeText"', 'data-zu-hud-f="bodySub"']) assert.ok(h.includes(part), 'V4.5 结构含 ' + part);
  /* 样式表必须闭合且后面紧跟内容：CSS 字符串某一行漏写 +，JavaScript 会把后半段样式当成另一条语句整个丢掉（连 </style>），
     浏览器随后把整份 HUD 内容当成样式文本——DOM 里只剩一个空的 .zu-perf-hud（2026-12-17 实踩；node --check 查不出，语法完全合法） */
  assert.equal(h.split('</style>').length, 2, '样式表只闭合一次');
  assert.ok(h.includes('</style><div class="zu-hud-top">'), '样式表闭合后紧跟标题行');
  /* 渐进收起阈值按 HUD 内容宽分三道（V4.7：650／540／440；V4.6 曾是 680／540，更早是 720／560）——先并计数格、收占比值列，再把左栏变覆盖页，最后只留两格 */
  for (const rule of ['.zu-perf-hud .zu-hud-chip-more{', '@container zuhud (min-width:650px) and (max-width:759px)', '@container zuhud (max-width:649px)', '@container zuhud (max-width:539px)'])
    assert.ok(h.includes(rule), '样式表后段规则在场：' + rule.slice(0, 48));
  assert.ok(!h.includes('@container zuhud (max-width:559px)') && !h.includes('@container zuhud (max-width:719px)') && !h.includes('@container zuhud (max-width:679px)'), '旧的 720／560／680 阈值不残留（V4.7 起收起边界是 650／540／440）');
  /* HUD-09（历史失败的根因与闭环）：v820（4d72af91）起站长裁定「插件所有动画效果不再遵循系统『减少动态效果』」，HUD 里的
   * @media (prefers-reduced-motion) 两段随之删除；本断言原按旧决定要求规则在场，自那之后一直红。现在反过来钉现行决定：
   * HUD 样式表里不再有减少动效的降级块（要恢复遵循，得连同这条断言一起改）。
   * 主线同一处（守卫 tests/ignore-reduced-motion.test.cjs）断言的是「@media (prefers-reduced-motion」整段不在场，被下面这条更严的缺席断言包含。 */
  assert.doesNotMatch(h, /prefers-reduced-motion/, 'v820 裁定：HUD 不再带「减少动态效果」降级块');
  assert.doesNotMatch(h, /class="zu-hud-seg (zu-hud-seg-gran|zu-hud-segc)|class="zu-hud-seg" role="group"/, '图种／粒度按钮组不与耗时进度条共用类名 zu-hud-seg');
  assert.match(core, /模型正在思考，还没有可见输出/, '思考中文案按用户口径（12-18 验收反馈：不再用「宿主已提供推理行」开发腔）');
  assert.match(core, /思考内容不显示，正文还没开始/, '第二行文案同步钉住');
  const chipHtml = c.zuHudChipsHtml(c.zuHudLegend([{ provider: 'p', model: '<b>A</b>' }]));
  assert.ok(chipHtml.includes('&lt;b&gt;A&lt;/b&gt;') && !chipHtml.includes('<b>'), '模型名全程转义（图例 chips 与模型行走同一渲染函数）');
  assert.ok(h.includes('窗口均速 t/s'), '主值单位＝窗口均速（V4.4「轮均 t/s」已被替代）');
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
  const names = ['title', 'scope', 'stateLabel', 'pin', 'insight', 'modelsLine', 'line2', 'time', 'hero', 'unit', 'side', 'sideV', 'sideL', 'cap', 'cap2', 'note',
    'ctls', 'ctlsTitle', 'tabs', 'back', 'tab-recent', 'tab-today', 'tab-7d', 'tab-30d',
    'chart', 'chartCap', 'axMax', 'axMin', 'plot', 'lens', 'wall', 'body'];   // V4.4 验收：底部图例行整体删除（模型信息在 modelsLine）；scope＝标题行聚合作用域标签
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

/* ---------- Adaptive Data Labels：主图与 Hover Lens 迷你图共用的数值标签布局（WP01–WP08） ---------- */
const labelBounds = (w, h) => ({ left: 0, top: 0, right: w, bottom: h });
function labelPoints(values, w, h, lo, hi, extra) {
  const n = values.length;
  return values.map((v, i) => Object.assign({
    id: i,
    x: n > 1 ? 12 + i * ((w - 24) / (n - 1)) : w / 2,
    y: v == null || !isFinite(v) ? h / 2 : h - 8 - ((v - lo) / ((hi - lo) || 1)) * (h - 16),
    value: v, radius: 5,
  }, (extra && extra(i)) || {}));
}
/* 不变量：每个标签的值等于该点自己的速度；可见标签不出界、互不重叠、不压任何圆点（含自己的） */
function assertLabelInvariants(res, pts, bounds, tag) {
  for (const L of res) {
    assert.equal(L.text, pts[L.index].value.toFixed(1), `${tag}：标签值必须等于该点自己的速度`);
    if (!L.visible) continue;
    assert.ok(L.left >= bounds.left - 0.01 && L.right <= bounds.right + 0.01 && L.top >= bounds.top - 0.01 && L.bottom <= bounds.bottom + 0.01,
      `${tag}：标签越界 ${JSON.stringify(L)}`);
    for (const p of pts) {
      const r = p.radius;
      assert.ok(!(L.left < p.x + r && L.right > p.x - r && L.top < p.y + r && L.bottom > p.y - r), `${tag}：标签压到数据点 ${L.text}`);
    }
  }
  const vis = res.filter(L => L.visible);
  for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
    const a = vis[i], b = vis[j];
    assert.ok(!(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top), `${tag}：标签互压 ${a.text}/${b.text}`);
  }
  return vis;
}

test('数据标签：文本与优先级——一位小数不带单位；选中 > 最新 > 最高 > 最低 > 首个 > 波峰波谷 > 其余', () => {
  const c = makeCtx();
  assert.equal(c.zuHudLabelText(132.4), '132.4');
  assert.equal(c.zuHudLabelText(0), '0.0', '合法的 0 值照常标注');
  assert.equal(c.zuHudLabelText(12345.6), '12345.6', '大数值不截断不省略');
  assert.equal(c.zuHudLabelText(null), ''); assert.equal(c.zuHudLabelText(undefined), '');
  assert.equal(c.zuHudLabelText(NaN), ''); assert.equal(c.zuHudLabelText(Infinity), ''); assert.equal(c.zuHudLabelText(-1), '');
  const pts = [
    { value: 100 }, { value: 160 }, { value: 90 }, { value: 140 }, { value: 60 }, { value: 61 }, { value: null },
  ];
  const pr = c.zuHudLabelPriority(pts);
  assert.equal(pr[6], 0, '无有效速度不给优先级');
  assert.equal(pr[1], 80, '全局最高');
  assert.equal(pr[4], 79, '全局最低');
  assert.equal(pr[0], 70, '首个有效');
  assert.equal(pr[5], 90, '最新有效（最后一个有效点）');
  assert.equal(pr[2], 60, '局部波谷（90 在 160 与 140 之间）');
  assert.equal(pr[3], 60, '局部波峰（140 在 90 与 60 之间）');
  const sel = c.zuHudLabelPriority([{ value: 10, selected: true }, { value: 20 }]);
  assert.equal(sel[0], 100, '选中最高');
});

test('数据标签布局：单点/双点/4 点/10 点全部落位、值与点一一对应、同输入同结果、数据点坐标不被改', () => {
  const c = makeCtx();
  const W = 386, H = 70, B = labelBounds(W, H);
  const run = (values, opts) => {
    const pts = labelPoints(values, W, H, Math.min(...values), Math.max(...values));
    const before = plain(pts);
    const res = c.zuHudLayoutDataLabels(pts, B, Object.assign({ fontPx: 10, gap: 4, pad: 2 }, opts || {}));
    assert.deepEqual(plain(pts), before, '布局不改数据点坐标');
    return { pts, res };
  };
  for (const values of [[120], [80, 140], [60, 130, 95, 150], [129.5, 119.2, 129.5, 151.4, 129.5, 139.8, 62.4, 68.9, 62.4, 70.1]]) {
    const { pts, res } = run(values);
    const vis = assertLabelInvariants(res, pts, B, `${values.length} 点`);
    assert.equal(vis.length, values.length, `${values.length} 点：间距够宽时全部标注`);
    assert.deepEqual(plain(c.zuHudLayoutDataLabels(labelPoints(values, W, H, Math.min(...values), Math.max(...values)), B, { fontPx: 10, gap: 4, pad: 2 })), plain(res), '相同输入得到相同布局');
  }
  const one = run([120]).res[0];
  assert.equal(one.visible, true); assert.equal(one.anchor, 'middle'); assert.equal(one.text, '120.0');
});

test('数据标签布局：平坦/极值/四位五位/碰撞/重复横坐标/首尾贴边/窄绘图区/大字号', () => {
  const c = makeCtx();
  const W = 386, H = 70, B = labelBounds(W, H);
  const lay = (values, w, h, opts, extra) => {
    const pts = labelPoints(values, w, h, Math.min(...values.filter(v => v != null)), Math.max(...values.filter(v => v != null)), extra);
    const pr = c.zuHudLabelPriority(pts);   // 与渲染端同一步：先算优先级再布局
    pts.forEach((p, i) => { p.priority = pr[i]; });
    const res = c.zuHudLayoutDataLabels(pts, labelBounds(w, h), Object.assign({ fontPx: 10, gap: 4, pad: 2 }, opts || {}));
    return { pts, res, vis: assertLabelInvariants(res, pts, labelBounds(w, h), `w=${w}`) };
  };
  const flat = lay([100, 100, 100, 100, 100], W, H);
  assert.ok(flat.vis.length >= 2, '全部同速：不堆叠也不全灭');
  const peak = lay([10, 10, 999, 10, 10], W, H);
  assert.equal(peak.vis.length, 5, '极端波峰：其余点照常标注');
  assert.ok(peak.vis.some(L => L.text === '999.0'), '波峰值照常显示');
  const valley = lay([900, 900, 5, 900, 900], W, H);
  assert.equal(valley.vis.length, 5, '极端波谷同理');
  const big = lay([1234.5, 9876.5, 12345.6, 1000], W, H);
  assert.deepEqual(plain(big.res.map(L => L.text)), ['1234.5', '9876.5', '12345.6', '1000.0'], '四位/五位数值完整显示不截断');
  assert.equal(big.vis.length, 4);
  const tight = lay([100, 110], W, H, null, i => ({ x: 100 + i * 4, y: 40 }));   // 横向只差 4px、同一高度
  assert.equal(tight.vis.length, 2, '相邻点几乎重合：一上一下都落位（不叠在一起）');
  assert.equal(new Set(tight.vis.map(L => L.place)).size, 2, '两点用不同候选位，互不遮挡');
  const dup = lay([100, 140], W, H, null, () => ({ x: 120 }));   // 重复时间戳的真实形态：同 x、不同 y
  assert.equal(dup.vis.length, 2, '重复时间戳：各自落位不互压');
  const noRoom = lay([100, 110], W, 20, null, () => ({ x: 100, y: 10 }));
  assert.equal(noRoom.vis.length, 0, '空间不足：标签如实隐藏（不截断、不缩字号、不越界）');
  const oneRoom = lay([100, 110], W, 44, null, () => ({ x: 100, y: 10 }));
  assert.equal(oneRoom.vis.length, 1, '只容得下一个：次要标签隐藏');
  assert.equal(oneRoom.res.filter(L => !L.visible).length, 1, '放不下的那条留 visible:false');
  const edge = lay([100, 110, 120], W, H, null, i => ({ x: i === 0 ? 2 : (i === 2 ? W - 2 : 190) }));
  assert.equal(edge.vis.length, 3, '首尾贴边：靠边标签不出界（横移或换锚点）');
  assert.ok(edge.vis.every(L => L.left >= 0 && L.right <= W));
  const wide = lay([129.5, 119.2, 129.5, 151.4, 129.5, 139.8, 62.4, 68.9, 62.4, 70.1], W, H);
  const narrow = lay([129.5, 119.2, 129.5, 151.4, 129.5, 139.8, 62.4, 68.9, 62.4, 70.1], 200, H);
  assert.equal(wide.vis.length, 10); assert.ok(narrow.vis.length < 10, '窄绘图区：自动减少标签');
  const bigFont = lay([129.5, 119.2, 129.5, 151.4, 129.5, 139.8, 62.4, 68.9, 62.4, 70.1], W, H, { fontPx: 16 });
  assert.ok(bigFont.vis.length <= wide.vis.length, '大字号：不多出标签、不越界');
  const dense = Array.from({ length: 30 }, (_, i) => 100 + 40 * Math.sin(i * 0.7));
  const d30 = lay(dense, W, H, null, () => ({ radius: 3 }));   // 密集档用真实圆点半径（普通点 3px）
  assert.ok(d30.vis.length < 30 && d30.vis.length >= 3, `30 天密集档自动稀疏（实得 ${d30.vis.length}）`);
  /* 优先级真的生效：平时被邻居挤掉的点，一旦成为「选中」就先落位（布局一次算完，悬停不再重排） */
  const hiddenNormally = d30.res.filter(L => !L.visible).map(L => L.index);
  let promoted = 0;
  for (const i of hiddenNormally) {
    const withSel = lay(dense, W, H, null, k => ({ radius: 3, selected: k === i }));
    if (withSel.res[i].visible) promoted++;
  }
  assert.ok(promoted > 0, '选中优先级能把平时挤掉的标签救回来');
  assert.ok(d30.vis.every(L => L.text === dense[L.index].toFixed(1)), '稀疏后留下的仍是各自真实速度');
});

test('数据标签布局：缺失与非法速度不出标签；真实 0 值照常标注', () => {
  const c = makeCtx();
  const W = 386, H = 70, B = labelBounds(W, H);
  const values = [null, 50, NaN, Infinity, -5, 0, undefined];
  const pts = labelPoints(values, W, H, 0, 50);
  const res = c.zuHudLayoutDataLabels(pts, B, { fontPx: 10, gap: 4, pad: 2 });
  assert.deepEqual(plain(res.map(L => L.index)), [1, 5], '只有两个合法速度点进结果');
  assert.deepEqual(plain(res.map(L => L.text)), ['50.0', '0.0']);
  assertLabelInvariants(res, pts, B, '缺失值');
});

/* 带序列化的最小 DOM 桩（innerHTML 读回真实结构，供 Lens 迷你图标签断言） */
const serEl = (e) => {
  const tag = String(e.tagName || 'div').toLowerCase();
  const attrs = Object.keys(e.attrs || {}).map(k => ` ${k}="${e.attrs[k]}"`).join('');
  return `<${tag}${attrs}>${e._t || ''}${(e.children || []).map(serEl).join('')}</${tag}>`;
};
function mkLabelEl(tag, w, h) {
  const set = new Set();
  const e = { tagName: String(tag).toUpperCase(), attrs: {}, children: [], hidden: false, style: {}, listeners: {},
    clientWidth: w || 386, clientHeight: h || 70, offsetWidth: 30, offsetHeight: 17,
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 10 + (w || 386), bottom: 20 + (h || 70), width: w || 386, height: h || 70 }),
    setAttribute(k, v) { this.attrs[k] = v; if (k === 'class') { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => set.add(x)); } },
    getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
    appendChild(x) { this.children.push(x); return x; }, removeChild(x) { const i = this.children.indexOf(x); if (i >= 0) this.children.splice(i, 1); },
    /* 只认类名选择器，但认逗号分隔的列表（产品代码摘旧点用的就是 ".zu-hud-pt,.zu-hud-pring"——不认列表的话，单测里旧点其实没被摘掉） */
    querySelectorAll(sel) { const classes = String(sel).split(',').map(x => x.trim().replace(/^\./, '')); return this.children.filter(x => x.classList && classes.some(c => c && x.classList.contains(c))); },
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); } };
  e.classList = { contains: x => set.has(x), add(x) { set.add(x); }, remove(x) { set.delete(x); },
    toggle(x, on) { if (on === undefined) on = !set.has(x); if (on) set.add(x); else set.delete(x); return on; } };
  Object.defineProperty(e, 'className', { get() { return Array.from(set).join(' '); }, set(v) { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => set.add(x)); } });
  Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = String(v); } });
  Object.defineProperty(e, 'innerHTML', { get() { return serEl(this); }, set(v) { this.children = []; this._h = String(v); } });
  e.closest = () => null;
  return e;
}

test('主图数值标签：标注值＝该轮真实加权 tps；标签层不占布局；悬停只切类名不重排不重建', () => {
  const c = makeCtx();
  c.document = { createElement: t => mkLabelEl(t), createElementNS: (ns, t) => mkLabelEl(t), querySelectorAll: () => [], body: mkLabelEl('body') };
  const speeds = [129.5, 119.2, 129.5, 151.4, 129.5, 139.8, 62.4, 68.9, 62.4];
  const turns = speeds.map((v, i) => turnBlock('t' + i, NOW - (speeds.length - i) * 60000, v, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }]));
  const env = turnEnvelope(turns);
  const hud = c.zuHudState();
  const input = doneInput(c, env);
  hud.input = input; hud.model = c.zuHudModel(input);
  const plot = mkLabelEl('div', 588, 233);   // 真实绘图区尺寸（V4.5 柱状把大柱登记为标签障碍：386x70 的老桩会挤到标签藏匿，量不出「全部标注」）
  const root = mkLabelEl('div', 588, 233); root.classList.add('zu-perf-hud');
  const names = ['plot', 'chart', 'ctls', 'ctlsTitle', 'tabs', 'back', 'axMax', 'axMin', 'chartCap', 'bodyTitle', 'barRow', 'wall', 'body', 'title', 'stateLabel', 'pin', 'insight', 'modelsLine', 'line2', 'time', 'hero', 'unit', 'side', 'sideV', 'sideL', 'cap', 'cap2', 'note'];
  const fields = {};
  for (const f of names) { fields[f] = f === 'plot' ? plot : mkLabelEl('div'); fields[f].setAttribute('data-zu-hud-f', f); }
  root.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? names.map(k => fields[k]) : []);
  root.querySelector = sel => (sel === '.zu-perf-hud' ? root : null);
  plot.closest = sel => (sel === '.zu-perf-hud' ? root : null);
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  const holder = plot.__zuHudDls;
  assert.ok(holder, '标签层在场');
  const labs = holder.querySelectorAll('.zu-hud-dl');
  assert.equal(labs.length, speeds.length, '最近档 9 点全部标注');
  assert.deepEqual(labs.map(l => l.textContent), speeds.map(v => v.toFixed(1)), '标签值＝各轮自己的加权 tps（不是窗口均速）');
  assert.ok(labs.every(l => l.attrs['data-zu-hud-i'] !== undefined), '标签带点序号（悬停/锁定按序号切类名）');
  assert.equal(plot.__zuHudDls.className, 'zu-hud-dl-holder', '标签层是绝对定位的独立层（不占文档流；高度差由浏览器探针实量）');
  const nodesBefore = labs.slice();
  const sigBefore = holder.__zuHudSig;
  hud.hoverIdx = 0; hud.selId = hud.model.chart.pts[0].turn.id;
  hud.model = c.zuHudModel(Object.assign({}, input, { hoverIdx: 0, selId: hud.selId }));
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  const labsAfter = holder.querySelectorAll('.zu-hud-dl');
  assert.equal(labsAfter.length, nodesBefore.length, '悬停不重建标签节点');
  assert.deepEqual(labsAfter.map(l => l.textContent), labs.map(l => l.textContent), '悬停不改变标签内容');
  assert.equal(holder.__zuHudSig, sigBefore, '悬停不重算布局（几何签名不变）');
  assert.ok(labsAfter[0].className.includes('zu-hud-dl-on'), '悬停点标签提亮');
  assert.ok(labsAfter[labsAfter.length - 1].className.includes('zu-hud-dl-last'), '最新点标签加重');
});

test('Lens 迷你图数值标签：每个实际绘制的有效请求点标自己的 tps（不是轮均速、不按请求数伪造）', () => {
  const c = makeCtx();
  c.document = { createElement: t => mkLabelEl(t), createElementNS: (ns, t) => mkLabelEl(t), querySelectorAll: () => [], body: mkLabelEl('body') };
  const plot = mkLabelEl('div');
  const prev = (id, at, tps) => ({ id, at, status: 'completed', provider_id: 'p', model_id: 'M1', tps, ttft_ms: 900, gen_ms: 3000, output_tokens: 300 });
  const turn = { id: 't1', at: NOW, tps: 138.5, reqs: 19, wallMs: 131000, ttftP50: 3400, spdGen: 52000, totalOut: 8129,
    reqsTruncated: false, previewTruncated: false, partial: false, models: [{ provider_id: 'p', model_id: 'M1', n: 19 }],
    preview: [prev('a', NOW - 120000, 146.8), prev('b', NOW - 90000, null), prev('c', NOW - 60000, 114.2), prev('d', NOW - 30000, 282.6), prev('e', NOW, 154.3)] };
  const chart = { mode: 'turns', range: 'recent' };
  const h = c.zuHudLensBuild(chart, { turn }, {}, plot);
  const grp = h.slice(h.indexOf('class="zu-hud-mini-data-labels"'), h.indexOf('</g>'));
  assert.ok(grp, '迷你图标签组在场');
  const texts = (grp.match(/<text[^>]*>([^<]*)<\/text>/g) || []).map(s => s.replace(/<[^>]*>/g, ''));
  assert.deepEqual(texts, ['146.8', '114.2', '282.6', '154.3'], '只给 4 个有效样本出标签，值＝各请求自己的 tps');
  assert.ok(!texts.includes('138.5'), '轮均速不出现在迷你图标签里');
  assert.equal((h.match(/<circle/g) || []).length, 4, '圆点与标签同源：都是实际绘制的有效点');
  const all = h.match(/class="zu-hud-mini-data-label"/g) || [];
  assert.equal(all.length, 4);
  /* 中间请求速度被修订：点签名必须换新（Lens 缓存失效，标签跟着变） */
  const turn2 = Object.assign({}, turn, { preview: turn.preview.map(p => (p.id === 'c' ? Object.assign({}, p, { tps: 131.7 }) : p)) });
  assert.notEqual(c.zuHudLensPointSig({ turn }), c.zuHudLensPointSig({ turn: turn2 }), '中间请求修订 → 缓存键变化');
  const h2 = c.zuHudLensBuild(chart, { turn: turn2 }, {}, plot);
  assert.ok(h2.includes('131.7') && !h2.includes('>114.2<'), '修订后标签值同步更新');
  /* 单位只在纵轴出现一次，不进标签 */
  assert.equal((h.match(/t\/s/g) || []).length >= 1, true);
  assert.ok(!/zu-hud-mini-data-label[^>]*>[\d.]+ t\/s/.test(h), '标签不带单位');
});

test('主图数值标签（桶模式）：跳过未读取桶与无有效速度的桶后，标签序号仍对齐 chart.pts', () => {
  const c = makeCtx();
  c.document = { createElement: t => mkLabelEl(t), createElementNS: (ns, t) => mkLabelEl(t), querySelectorAll: () => [], body: mkLabelEl('body') };
  const plot = mkLabelEl('div');
  const chart = { mode: 'buckets', n: 5, range: 'today', barsOff: false, maxReqs: 4, avg: null, xLabels: [], legend: [], selIdx: 4, hovering: false, locked: false,
    min: 90, max: 140, lo: 90, hi: 140,
    pts: [
      { x: 0, y: 100, t: 1, reqs: 3, bar: 0.75, cov: 'complete' },
      { x: 0.25, y: null, t: 2, reqs: 2, bar: 0.5, cov: 'complete' },      // 有请求无有效速度：不画点也不出标签
      { x: 0.5, y: 140, t: 3, reqs: 4, bar: 1, cov: 'complete' },
      { x: 0.75, y: null, t: 4, reqs: 0, bar: null, cov: 'uncovered' },    // 未读取的桶：留空档
      { x: 1, y: 90, t: 5, reqs: 1, bar: 0.25, cov: 'complete' },
    ] };
  c.zuHudPlotSync(plot, chart, null);
  const labs = plot.__zuHudDls.querySelectorAll('.zu-hud-dl');
  assert.deepEqual(labs.map(l => l.getAttribute('data-zu-hud-i')), ['0', '2', '4'], '标签序号＝chart.pts 下标（跳过的点不让下标错位）');
  assert.deepEqual(labs.map(l => l.textContent), ['100.0', '140.0', '90.0'], '标签值＝各自桶的加权 tps');
  assert.equal(plot.querySelectorAll('.zu-hud-pt').length, 3, '点层同样只画三个');
  chart.selIdx = 2;
  c.zuHudPlotSync(plot, chart, null);
  const again = plot.__zuHudDls.querySelectorAll('.zu-hud-dl');
  assert.equal(again.length, 3, '换选中不重建标签');
  assert.ok(again[1].className.includes('zu-hud-dl-on'), '选中的是 140.0 那条（序号对齐）');
});

test('数据标签：显式传进来的障碍确实参与避让（密图：不看障碍时标签会压住微柱，给了障碍就换位置）', () => {
  const c = makeCtx();
  const B = labelBounds(200, 70);
  /* 一个点贴着图底，正上方的标签位与它自己那根微柱相交（微柱底对齐、占图高 18%：只有贴底的点才碰得到） */
  const pts = [{ id: 0, x: 100, y: 66, value: 100, radius: 4 }];
  const bar = { left: 98, top: 50, right: 102, bottom: 70 };
  const hits = (L, o) => L.left < o.right && L.right > o.left && L.top < o.bottom && L.bottom > o.top;
  const free = c.zuHudLayoutDataLabels(pts, B, { fontPx: 10, gap: 4, pad: 2 });
  assert.equal(free[0].visible, true, '前提：不看障碍时标签落在正上方');
  assert.ok(hits(free[0], bar), '前提：那个位置会压住微柱 ' + JSON.stringify(plain(free[0])));
  const res = c.zuHudLayoutDataLabels(pts, B, { fontPx: 10, gap: 4, pad: 2, obstacles: [bar] });
  assert.equal(res[0].visible, true, '给了障碍：标签仍然出（挪到别的候选位）');
  assert.ok(!hits(res[0], bar), '标签避开了障碍 ' + JSON.stringify(plain(res[0])));
  assert.ok(Math.abs(res[0].left - free[0].left) > 1 || Math.abs(res[0].top - free[0].top) > 1, '位置换了');
  /* 下钻里照画的「—」请求点：主图把它的占位当障碍传进来，标签不许压住它 */
  const trio = [{ id: 0, x: 100, y: 60, value: 100, radius: 4 }, { id: 1, x: 100, y: 66, value: null, radius: 4 }, { id: 2, x: 160, y: 40, value: 120, radius: 4 }];
  const dot = { left: 96, top: 62, right: 104, bottom: 70 };
  const r2 = c.zuHudLayoutDataLabels(trio, B, { fontPx: 10, gap: 4, pad: 2, obstacles: [dot] });
  assert.deepEqual(plain(r2.map(L => L.index)), [0, 2], '没有速度的点不出标签');
  for (const L of r2) assert.ok(!L.visible || !hits(L, dot), '标签 ' + L.text + ' 没压住那个占位点');
});

test('数据标签：骨架/空档态清空标签层；陈旧 chart 的重试链不许把标签画回骨架', () => {
  const c = makeCtx();
  c.document = { createElement: t => mkLabelEl(t), createElementNS: (ns, t) => mkLabelEl(t), querySelectorAll: () => [], body: mkLabelEl('body') };
  const plot = mkLabelEl('div');
  const chart = { mode: 'turns', n: 2, range: 'recent', barsOff: false, maxReqs: 1, avg: null, legend: [], selIdx: 1, hovering: false, locked: false,
    min: 90, max: 140, lo: 90, hi: 140, xLabels: [{ x: 0.03, text: '10:00' }, { x: 0.97, text: '11:00' }],
    pts: [{ x: 0, y: 100, t: 1, reqs: 1, bar: 1, turn: { id: 'a', reqs: 1 } }, { x: 1, y: 140, t: 2, reqs: 1, bar: 1, segs: [{ frac: 1, color: 'x' }], turn: { id: 'b', reqs: 1 } }] };   // 第二轮是混合轮：带比例环
  c.zuHudPlotSync(plot, chart, null);
  c.zuHudXLabelsSync(plot, chart);
  assert.equal(plot.__zuHudDls.querySelectorAll('.zu-hud-dl').length, 2, '有数据时出标签');
  assert.equal(plot.querySelectorAll('.zu-hud-pring').length, 1, '有数据时出比例环');
  assert.equal(plot.__zuHudAxXs.children.length, 2, '有数据时出时间刻度');
  const lens = c.document.body.children.filter(x => x.classList.contains('zu-hud-lens')).pop();
  assert.ok(lens, '气泡已挂在 body 上');
  /* 切档读取中：骨架态必须把标签层一并摘净 */
  assert.equal(plot.__zuHudDls.__zuHudObstacles.length, 2, '有数据时障碍清单在场（这两轮各有标签、各有一根微柱：两根柱是障碍）');
  c.zuHudPlotSync(plot, { mode: 'none', pts: [], xLabels: [], n: 0 }, null);
  assert.equal(plot.__zuHudDls.querySelectorAll('.zu-hud-dl').length, 0, '骨架态标签层为空');
  assert.equal(plot.__zuHudDls.__zuHudObstacles, null, '上一张图的障碍清单一并作废');
  assert.equal(plot.__zuHudDotsSig, null, '骨架态作废点层签名：数据回来时强制重建（旧的点层已摘掉）');
  assert.equal(plot.querySelectorAll('.zu-hud-pt').length, 0, '骨架态把旧圆点从页面里摘掉（不只是作废签名）');
  assert.equal(plot.__zuHudChart, null, '骨架态作废当前图表的引用');
  assert.equal(plot.__zuHudAxXs.children.length, 0, '骨架态把时间刻度摘掉');
  assert.equal(plot.querySelectorAll('.zu-hud-pring').length, 0, '骨架态把比例环摘掉');
  lens.hidden = false;   // 气泡正显示着
  c.zuHudPlotSync(plot, { mode: 'none', pts: [], xLabels: [], n: 0 }, null);
  assert.equal(lens.hidden, true, '进入骨架态：气泡收起（空档分支自己做的，不靠渲染步兜底）');
  /* 同一张图原样回来：点层与刻度都要重建——靠的是骨架态作废了它们的签名 */
  c.zuHudPlotSync(plot, chart, null);
  assert.equal(plot.querySelectorAll('.zu-hud-pt').length, 2, '数据回来：点层重建，恰好两个（旧的已摘掉，不会叠成四个）');
  c.zuHudXLabelsSync(plot, chart);
  assert.equal(plot.__zuHudAxXs.children.length, 2, '数据回来：时间刻度重建');
  assert.equal(plot.querySelectorAll('.zu-hud-pring').length, 1, '数据回来：比例环重建');
  assert.equal(plot.__zuHudDls.__zuHudObstacles.length, 2, '前提：数据回来，障碍清单重建');
  c.zuHudLabelsSync(plot, { mode: 'none', pts: [], xLabels: [], n: 0 });   // 直接走标签层的空档分支（排队中的重试链就是从这里进来的）
  assert.equal(plot.__zuHudDls.__zuHudObstacles, null, '标签层自己的空档分支也作废障碍清单');
  /* 排队中的 rAF 重试链带着旧 chart 回来：mode=none 时不许复活标签 */
  c.zuHudLabelsSync(plot, { mode: 'none', pts: [], xLabels: [], n: 0 });
  assert.equal(plot.__zuHudDls.querySelectorAll('.zu-hud-dl').length, 0, '陈旧重试链不复活标签');
  /* 绘图区还没布局（0 宽）：不画、不抛错 */
  const zero = mkLabelEl('div'); zero.clientWidth = 0; zero.clientHeight = 0;   // 假 DOM 的 0 会被 || 兜底成 386，这里显式置 0
  c.zuHudLabelsSync(zero, chart);
  assert.equal(zero.__zuHudDls.querySelectorAll('.zu-hud-dl').length, 0, '0 宽不落位（等下一帧，≤60 次有界重试）');
});

test('骨架/空档态：作废当前图表引用——排队的两条延迟重绘链回来时，不把上一张图的数值标签与时间刻度画到骨架上', () => {
  /* 真实链路：上一帧绘图区还没量出尺寸（数值标签、X 标签各排一条「等布局」的延迟重绘），这时切档进入骨架，
   * 随后布局量出来了、两条链回流。上一条用例是直接把空档 chart 传进去验的，这里走的是真实入口。 */
  const c = mkDomCtx();
  const raf = [];
  c.requestAnimationFrame = fn => { raf.push(fn); return raf.length; };   // 假的 requestAnimationFrame：只收集，不执行
  const chart = { mode: 'turns', n: 3, range: 'recent', barsOff: false, maxReqs: 1, avg: null, legend: [], selIdx: 2, hovering: false, locked: false,
    min: 90, max: 140, lo: 90, hi: 140,
    pts: [{ x: 0, y: 100 }, { x: 0.5, y: 140 }, { x: 1, y: 90 }].map((p, i) => Object.assign({ t: i + 1, reqs: 1, bar: 1, turn: { id: 't' + i, reqs: 1 } }, p)),
    xLabels: [{ x: 0.03, text: '10:00' }, { x: 0.5, text: '11:00' }, { x: 0.97, text: '12:00' }] };
  const plot = mkLabelEl('div');
  plot.clientWidth = 0; plot.clientHeight = 0;   // 还没布局（假 DOM 的 0 会被 || 兜底成 386，这里显式置 0）
  c.zuHudPlotSync(plot, chart, null);   // 画点；数值标签排进延迟重绘链
  c.zuHudXLabelsSync(plot, chart);      // X 标签也排进延迟重绘链
  assert.ok(raf.length >= 2, '前提：两条延迟重绘链都排上了（' + raf.length + '）');
  assert.equal(plot.__zuHudChart, chart, '前提：当前图表的引用还在');
  c.zuHudPlotSync(plot, { mode: 'none', pts: [], xLabels: [], n: 0 }, null);   // 切档读取中：骨架
  plot.clientWidth = 386; plot.clientHeight = 70;   // 布局量出尺寸
  for (const fn of raf.splice(0)) fn();            // 延迟重绘链回流
  assert.equal(plot.__zuHudDls.querySelectorAll('.zu-hud-dl').length, 0, '骨架上没有数值标签');
  assert.equal(plot.__zuHudAxXs.children.length, 0, '骨架上没有时间刻度');
  assert.equal(plot.querySelectorAll('.zu-hud-pt').length, 0, '骨架上没有圆点');
  /* 数据回来：三条数据面照常重建（延迟重绘链已清空，不会再补画） */
  plot.__zuHudDotsSig = null;
  c.zuHudPlotSync(plot, chart, null);
  assert.equal(plot.querySelectorAll('.zu-hud-pt').length, 3, '圆点重建');
  assert.equal(plot.__zuHudDls.querySelectorAll('.zu-hud-dl').length, 3, '数值标签重建');
  c.zuHudXLabelsSync(plot, chart);
  assert.equal(plot.__zuHudAxXs.children.length, 3, '时间刻度重建');
  assert.equal(raf.length, 0, '布局已有尺寸，不再排延迟重绘');
});

test('数据标签量宽：字号按 px 词元取（字重在前不误取）；无 canvas 降级；缓存按字体串失效', () => {
  const c = makeCtx();
  const m1 = c.zuHudTextMeasurer('600 10px sans-serif');
  assert.equal(m1('132.4'), 4 * 6 + 3, '无 canvas：数字 0.6em、小数点 0.3em（10px）');
  const m2 = c.zuHudTextMeasurer('450 9px sans-serif');
  assert.equal(m2('1.0'), 2 * 5.4 + 2.7, '换字体串即重量（9px）');
  assert.ok(Math.abs(m2('10000.0') - (6 * 5.4 + 2.7)) < 1e-9, '五位数不截断（逐字符累加，浮点末位容差）');
  /* 有 canvas：量 0–9 取最大步进（等宽数字的真实宽度），不是只量 "0" */
  const seen = [];
  c.document = { createElement: () => ({ getContext: () => ({ set font(v) { seen.push('font:' + v); }, measureText: t => { seen.push(t); return { width: t === '1' ? 4 : (t === '8' ? 9 : 6) }; } }) }) };
  const m3 = c.zuHudTextMeasurer('600 11px Inter');
  assert.equal(m3('88'), 18, '取最宽数字步进 9（tabular-nums 口径）');
  assert.equal(seen.filter(x => x.length === 1).length, 11, '每套字体量 0–9 与小数点共 11 次（一次性，不在每次 hover 重量）');
  const m4 = c.zuHudTextMeasurer('600 11px Inter');
  assert.equal(m4('88'), 18);
  assert.equal(seen.length, 12, '同字体串命中缓存：不重复量（只多一次 font 赋值）');
});

test('Lens 迷你图标签：不压左列 Y 轴刻度与单位（布局矩形左边界 ≥ 曲线区起点）', () => {
  const c = makeCtx();
  const pts = [
    { id: 0, x: 34, y: 31.8, value: 146.8, radius: 4.1 },
    { id: 1, x: 139, y: 38, value: 114.2, radius: 4.1 },
    { id: 2, x: 191.5, y: 6, value: 282.6, radius: 4.1 },
    { id: 3, x: 244, y: 30.4, value: 154.3, radius: 4.1 },
  ];
  const pr = c.zuHudLabelPriority(pts);
  pts.forEach((p, i) => { p.priority = pr[i]; });
  const res = c.zuHudLayoutDataLabels(pts, { left: 34, top: 0, right: 248, bottom: 44 }, { fontPx: 9, gap: 3, pad: 2 });
  assert.equal(res.length, 4);
  for (const L of res) {
    if (!L.visible) continue;
    assert.ok(L.left >= 34 - 0.01, `标签 ${L.text} 压进左列刻度区（左 ${L.left}）`);
    assert.ok(L.right <= 248 + 0.01 && L.top >= -0.01 && L.bottom <= 44 + 0.01, `标签 ${L.text} 越出迷你 SVG`);
  }
});

/* ---------- 挨着折线才显示／空速点的去向（2026-12-13 第一轮审查补）：不依赖浏览器 ----------
 * 规则原本只有 tests/overlay-hud-browser.test.cjs 的真实指针用例在验（docs/rules/tests.md §3：本机依赖测试
 * 不算守卫）。这里用最小 DOM 桩直接驱动绘图区的指针监听（上下文里没有 requestAnimationFrame → 下一帧的
 * 合并当场执行），把门本身与几类「没有速度数值的点」的去向钉住。 */
function mkHudDom(w = 200, h = 100) {
  const plot = mkLabelEl('div', w, h);
  plot.getBoundingClientRect = () => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h });   // 左上角在 (0,0)：clientX/Y 即绘图区局部坐标
  const root = mkLabelEl('div', w, h); root.classList.add('zu-perf-hud');
  const names = ['plot', 'chart', 'lens', 'lgAvgText', 'lgAvg', 'lgSep', 'lgReqs', 'lgReqsText', 'lgModels'];
  const fields = {};
  for (const f of names) { fields[f] = f === 'plot' ? plot : mkLabelEl('div', w, h); fields[f].setAttribute('data-zu-hud-f', f); }
  root.querySelectorAll = sel => (sel === '[data-zu-hud-f]' ? names.map(k => fields[k]) : []);
  root.querySelector = sel => (sel === '.zu-perf-hud' ? root : null);
  plot.closest = sel => (sel === '.zu-perf-hud' ? root : null);
  return { plot, root, fields };
}
const ptrMove = (plot, x, y) => { for (const fn of (plot.listeners.pointermove || []).slice()) fn({ clientX: x, clientY: y, relatedTarget: null }); };
function mkDomCtx() {
  const c = makeCtx();
  c.document = { createElement: t => mkLabelEl(t), createElementNS: (ns, t) => mkLabelEl(t), querySelectorAll: () => [], body: mkLabelEl('body') };
  return c;
}
const POS = { top: 12, mid: 50, bottom: 88 };   // 纵向落位（%）：最高速点贴图顶、最低速点贴图底、没有速度的点落中线（ZU_HUD_YPAD=12）
const turnsOf = (c, speeds) => speeds.map((v, i) => turnBlock('t' + i, NOW - (speeds.length - i) * 60000, v, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }]));

test('贴线门（不依赖浏览器）：指针离折线 16px 内算悬停、17px 不算；按线段插值；没有速度数值的点不算线上的点', () => {
  const c = makeCtx();
  const plot = { __zuHudRect: { left: 0, top: 0, width: 200, height: 100 } };
  const chart = (pts, mode = 'turns') => ({ mode, lo: 50, hi: 150, pts });
  const yPx = pct => pct;   // 绘图区高 100px：百分比即像素
  /* 平线（三点的速度都处在纵轴正中）：线在 50px 高 */
  const flat = chart([{ x: 0, y: 100 }, { x: 0.5, y: 100 }, { x: 1, y: 100 }]);
  assert.equal(c.zuHudNearCurve(plot, flat, 100, 50), true, '压在线上');
  assert.equal(c.zuHudNearCurve(plot, flat, 100, 50 + c.ZU_HUD_HOVER_BAND), true, '带内（下缘）');
  assert.equal(c.zuHudNearCurve(plot, flat, 100, 50 - c.ZU_HUD_HOVER_BAND), true, '带内（上缘）');
  assert.equal(c.zuHudNearCurve(plot, flat, 100, 50 + c.ZU_HUD_HOVER_BAND + 1), false, '带外 1px');
  assert.equal(c.zuHudNearCurve(plot, flat, 100, 5), false, '图里但离线很远');
  assert.equal(c.zuHudNearCurve(plot, flat, 100, 95), false, '图底');
  /* 线段中点按线性插值：两端点一个贴顶一个贴底，中点在两者正中——离中点 16px 内算，离两端点都远 */
  const slope = chart([{ x: 0, y: 150 }, { x: 0.5, y: 50 }, { x: 1, y: 50 }]);
  const mid = (POS.top + POS.bottom) / 2;
  assert.equal(c.zuHudNearCurve(plot, slope, 50, mid), true, '线段中点上');
  assert.equal(c.zuHudNearCurve(plot, slope, 50, POS.top), false, '同一横坐标、左端点的高度：离线 38px');
  /* 中间那个点没有速度：它不在线上，线是两端点连出来的（0.6 处＝从顶往下 60%） */
  const gapped = chart([{ x: 0, y: 150 }, { x: 0.8, y: null }, { x: 1, y: 50 }]);
  const at06 = POS.top + 0.6 * (POS.bottom - POS.top);
  assert.equal(c.zuHudNearCurve(plot, gapped, 120, at06), true, '真实线上的点算带内');
  assert.equal(c.zuHudNearCurve(plot, gapped, 120, POS.top + 0.375 * (POS.mid - POS.top)), false,
    '把空速点也当成线上的点会算出另一条线（这里离真实线约 20px）：不算带内');
  /* 全都没有速度／空图：无处可挨 */
  assert.equal(c.zuHudNearCurve(plot, chart([{ x: 0, y: null }, { x: 1, y: null }]), 100, 50), false);
  assert.equal(c.zuHudNearCurve(plot, { mode: 'none', pts: [] }, 100, 50), false);
});

test('贴线门接进指针监听（不依赖浏览器）：离线远＝没悬停（回到最新一轮）、带内＝悬停；点击不看远近', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  // V4.5：贴线门只管折线图（最近档默认柱状图整列可悬停）——这里显式选折线图：首拍模型直接读输入，之后就地重算从运行态回填
  hud.chartKind = 'trend';
  const input = doneInput(c, turnEnvelope(turnsOf(c, [100, 100, 100])), { chartKind: 'trend' });
  hud.input = input; hud.model = c.zuHudModel(input);
  const { plot } = mkHudDom();
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  assert.equal(hud.hoverIdx, -1, '前提：还没悬停');
  ptrMove(plot, 100, 8);
  assert.equal(hud.hoverIdx, -1, '图里但离线 42px：不悬停');
  assert.equal(hud.model.chart.hovering, false);
  ptrMove(plot, 100, 50 + c.ZU_HUD_HOVER_BAND + 1);
  assert.equal(hud.hoverIdx, -1, '带外 1px：不悬停');
  ptrMove(plot, 100, 50);
  assert.equal(hud.hoverIdx, 1, '压在线上：命中中间那轮');
  assert.equal(hud.model.chart.selIdx, 1, '顶部讲的是悬停的那一轮');
  ptrMove(plot, 100, 90);
  assert.equal(hud.hoverIdx, -1, '离线远：回到没悬停');
  assert.equal(hud.model.chart.selIdx, 2, '顶部回到最新一轮');
  for (const fn of (plot.listeners.click || [])) fn({ clientX: 6 });   // 点击与方向键不走这道门：仍按横坐标
  assert.equal(hud.lockId, 't0', '离线远的位置点击：照旧按横坐标选中并锁定那一轮');
});

test('空速点的去向（不依赖浏览器）：轮与下钻的「—」请求都不画点、悬停让给最近的有效轮（整列悬停保留）；汇总档留了微柱的空速桶照旧可悬停', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  /* 轮：[没有速度, 40, 200] */
  const input = doneInput(c, turnEnvelope(turnsOf(c, [null, 40, 200])));
  hud.input = input; hud.model = c.zuHudModel(input);
  let dom = mkHudDom();
  c.zuHudPlotSync(dom.plot, hud.model.chart, hud);
  assert.deepEqual(dom.plot.querySelectorAll('.zu-hud-pt').map(d => d.getAttribute('data-zu-hud-i')), ['1', '2'], '没有速度的轮不画点');
  const pxOf = i => { const p = c.zuHudPtAt(hud.model.chart, hud.model.chart.pts[i]); return { x: p.x / 100 * 200, y: p.y / 100 * 100 }; };
  assert.equal(c.zuHudIndexAt(dom.plot, pxOf(0).x), 1, '没有速度的那一轮那一列：取横向上最近的有速度的轮');
  ptrMove(dom.plot, pxOf(1).x, pxOf(1).y);
  assert.equal(hud.hoverIdx, 1, '停在有速度的轮的圆点上：命中它');
  ptrMove(dom.plot, pxOf(0).x, pxOf(1).y);   // 同一高度、挪到左边那一列（贴着两轮之间的线）
  assert.equal(hud.hoverIdx, 1, '没有速度的那一轮不出气泡：命中的仍是它旁边的有速度的轮');
  /* 下钻：turn t2 有三次请求 [有速度, —, 有速度]——「—」请求不画点，但整列悬停保留（数据层在） */
  const drillTurns = turnsOf(c, [null, 40, 200]);
  drillTurns[2].requests = 3;
  drillTurns[2].preview = [prevItem('a', NOW - 30000, 100), prevItem('b', NOW - 20000, null), prevItem('c', NOW - 10000, 110)];
  const dInput = doneInput(c, turnEnvelope(drillTurns), { drillId: 't2' });
  hud.drillId = 't2';   // 下钻态挂在 hud 上（就地重算时 hud.drillId 写回输入）：只改输入会被当成「已退出下钻」
  hud.input = dInput; hud.model = c.zuHudModel(dInput);
  assert.equal(hud.model.chart.mode, 'drill', '前提：进了下钻');
  assert.deepEqual(plain(hud.model.chart.pts.map(p => p.y)), [100, null, 110], '下钻点：中间那次请求没有速度（数据层保留）');
  dom = mkHudDom();
  c.zuHudPlotSync(dom.plot, hud.model.chart, hud);
  assert.deepEqual(dom.plot.querySelectorAll('.zu-hud-pt').map(d => d.getAttribute('data-zu-hud-i')), ['0', '2'], '下钻：「—」请求点不画（2026-12-14 同主图口径：中线占位点读着像一个速度）');
  const d = c.zuHudPtAt(hud.model.chart, hud.model.chart.pts[1]);
  assert.equal(c.zuHudIndexAt(dom.plot, d.x / 100 * 200), 1, '下钻：按横坐标命中，空速请求点不让给邻点');
  ptrMove(dom.plot, d.x / 100 * 200, d.y / 100 * 100);
  assert.equal(hud.hoverIdx, 1, '悬停在下钻「—」请求那一列：命中它（数据层保留，只是不画假点）');
  assert.equal(hud.selId, 'b');
  ptrMove(dom.plot, d.x / 100 * 200, 6);   // 同一列、离谁都远
  assert.equal(hud.hoverIdx, 1, '下钻的空速请求点：整列都是它');
  /* 汇总档：留了微柱的空速桶（比如正在进行的这一天）同样是悬停对象，不并给邻桶 */
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [0, 1, 2].map(i => ({ from_ms: day0 - (2 - i) * 86400000, until_ms: day0 - (1 - i) * 86400000,
    requests: i + 1, eligible: i === 1 ? 0 : i + 1, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: i === 1 ? null : 100 + i * 20, ongoing: i === 2 }));
  const bInput = doneInput(c, turnEnvelope(turnsOf(c, [100])), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } });
  hud.drillId = ''; hud.range = '7d';   // 就地重算时 hud.drillId／hud.range 会写回输入：上一段留在下钻态，这里要摆回汇总档
  hud.input = bInput; hud.model = c.zuHudModel(bInput);
  assert.equal(hud.model.chart.mode, 'buckets', '前提：汇总档');
  assert.deepEqual(plain(hud.model.chart.pts.map(p => p.y)), [100, null, 140], '中间那天的桶有请求、没有有效速度');
  dom = mkHudDom();
  c.zuHudPlotSync(dom.plot, hud.model.chart, hud);
  const bx = c.zuHudPtAt(hud.model.chart, hud.model.chart.pts[1]).x / 100 * 200;
  assert.equal(c.zuHudIndexAt(dom.plot, bx), 1, '空速桶不并给邻桶');
  ptrMove(dom.plot, bx, 20);
  assert.equal(hud.hoverIdx, 1, '那一列离线再远也是它（它留着微柱，本身就是悬停对象）');
  assert.equal(hud.model.chart.mode, 'buckets', '命中后就地重算，仍是汇总档');
  assert.equal(hud.model.chart.selIdx, 1, '所述点就是那个空速桶');
  assert.equal(dom.plot.querySelectorAll('.zu-hud-pt').some(x => x.getAttribute('data-zu-hud-i') === '1'), false, '空速桶照旧不画圆点');
});

test('方向键迈过没有速度数值的轮（不依赖浏览器）：Home/End 收到最近的有效轮，那个方向上没有有效轮就不动；下钻与汇总档照旧逐点', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  const { plot } = mkHudDom();
  const use = (input) => { hud.hoverIdx = -1; hud.selId = ''; hud.lockId = ''; hud.drillId = input.drillId || ''; hud.range = input.range; hud.input = input; hud.model = c.zuHudModel(input); c.zuHudPlotSync(plot, hud.model.chart, hud); };;
  use(doneInput(c, turnEnvelope(turnsOf(c, [null, 40, 200]))));
  c.zuHudArrow(hud, plot, -1, true);
  assert.equal(hud.hoverIdx, 1, 'Home：最旧的一轮没有速度 → 停在第一个有速度的轮');
  c.zuHudArrow(hud, plot, -1);
  assert.equal(hud.hoverIdx, 1, '再往左没有有速度的轮：不动');
  c.zuHudArrow(hud, plot, 1, true);
  assert.equal(hud.hoverIdx, 2, 'End：最新一轮有速度 → 就是它');
  c.zuHudArrow(hud, plot, 1);
  assert.equal(hud.hoverIdx, 2, '已在最右：不动');
  use(doneInput(c, turnEnvelope(turnsOf(c, [40, null, 200]))));
  c.zuHudArrow(hud, plot, 1, true);
  c.zuHudArrow(hud, plot, -1);
  assert.equal(hud.hoverIdx, 0, '左移：迈过中间没有速度的轮');
  c.zuHudArrow(hud, plot, 1);
  assert.equal(hud.hoverIdx, 2, '右移：再迈过它');
  use(doneInput(c, turnEnvelope(turnsOf(c, [null, null, 200]))));
  c.zuHudArrow(hud, plot, -1, true);
  assert.equal(hud.hoverIdx, 2, '只有最新一轮有速度：Home 也只能停在它');
  /* 下钻：「—」请求点是实实在在的点，逐点走 */
  const drillTurns = turnsOf(c, [40, null, 200]);
  drillTurns[2].requests = 3;
  drillTurns[2].preview = [prevItem('a', NOW - 30000, 100), prevItem('b', NOW - 20000, null), prevItem('c', NOW - 10000, 110)];
  use(doneInput(c, turnEnvelope(drillTurns), { drillId: 't2' }));
  assert.equal(hud.model.chart.mode, 'drill', '前提：下钻');
  c.zuHudArrow(hud, plot, -1, true);
  c.zuHudArrow(hud, plot, 1);
  assert.equal(hud.hoverIdx, 1, '下钻：「—」请求点照样停');
  /* 汇总档：留了微柱的空速桶逐点走 */
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [0, 1, 2].map(i => ({ from_ms: day0 - (2 - i) * 86400000, until_ms: day0 - (1 - i) * 86400000,
    requests: i + 1, eligible: i === 1 ? 0 : i + 1, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: i === 1 ? null : 100 + i * 20, ongoing: i === 2 }));
  use(doneInput(c, turnEnvelope(turnsOf(c, [100])), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } }));
  assert.equal(hud.model.chart.mode, 'buckets', '前提：汇总档');
  c.zuHudArrow(hud, plot, -1, true);
  c.zuHudArrow(hud, plot, 1);
  assert.equal(hud.hoverIdx, 1, '汇总档：留了微柱的空速桶照样停');
});

test('时间刻度落位（不依赖浏览器）：没有速度的轮不出刻度后，留下的首/尾刻度按自己的位置落，不再拽到图的两边；汇总档全出且首尾照旧贴边', () => {
  const c = mkDomCtx();
  const W = 200;
  const tickLefts = (mode, ys) => {
    const plot = mkLabelEl('div', W, 100);
    const chart = { mode, range: 'recent', lo: 50, hi: 150, min: 50, max: 150, pts: ys.map(y => ({ x: 0, y })),
      xLabels: ys.map((y, i) => ({ x: c.zuHudPtAt({ lo: 50, hi: 150 }, { x: i / (ys.length - 1), y: 100 }).x / 100, text: '1' + i + ':00' })) };   // 刻度横向位置＝各点圆点的横向位置
    c.zuHudXLabelsSync(plot, chart);
    return { lefts: plot.__zuHudAxXs.children.map(sp => parseFloat(sp.style.left)), xs: chart.xLabels.map(l => l.x * W), texts: plot.__zuHudAxXs.children.map(sp => sp.textContent) };
  };
  let r = tickLefts('turns', [null, 100, 100]);   // 最旧一轮没有速度：剩下两枚，首枚对应图中间的点
  assert.deepEqual(r.texts, ['11:00', '12:00'], '没有速度的轮不出刻度');
  assert.ok(Math.abs(r.lefts[0] - r.xs[1]) < 0.6, '留下的首枚刻度落在它自己的圆点上方（' + r.lefts[0] + ' vs ' + r.xs[1] + '），不贴左缘');
  r = tickLefts('turns', [100, 100, null]);       // 最新一轮没有速度
  assert.ok(Math.abs(r.lefts[1] - r.xs[1]) < 0.6, '留下的尾枚刻度落在它自己的圆点上方（' + r.lefts[1] + ' vs ' + r.xs[1] + '），不贴右缘');
  r = tickLefts('turns', [null, 100, null]);      // 只剩中间一枚
  assert.deepEqual(r.texts, ['11:00']);
  assert.ok(Math.abs(r.lefts[0] - r.xs[1]) < 0.6, '只剩中间一枚：落在中间');
  r = tickLefts('turns', [100, 100, 100]);        // 没有被滤掉：与从前一样首尾内移贴边（标签整只留在绘图区里）
  assert.ok(r.lefts[0] > r.xs[0] && r.lefts[2] < r.xs[2], '首枚右移、尾枚左移（内移贴边）');
  r = tickLefts('buckets', [null, 100, 100]);     // 汇总档：空速桶照旧出刻度
  assert.deepEqual(r.texts, ['10:00', '11:00', '12:00']);
  assert.ok(r.lefts[0] > r.xs[0] && r.lefts[2] < r.xs[2], '汇总档首尾照旧内移贴边');
});

test('微柱（不依赖浏览器）：没有速度的轮不画微柱；汇总档里留了请求的空速桶照旧画', () => {
  const c = mkDomCtx();
  const barsOf = (mode) => {
    const box = mkLabelEl('div', 200, 100);
    const ys = [{ y: 100, bar: 0.5 }, { y: null, bar: 0.8 }, { y: 150, bar: 1 }];
    const chart = { mode, range: 'recent', lo: 50, hi: 150, min: 50, max: 150, avg: null, xLabels: [], legend: [], n: 3, barsOff: false,
      pts: ys.map((p, i) => Object.assign({ x: i / 2, t: i + 1, reqs: 2 }, p)) };
    c.zuHudSpark(box, chart);
    const svg = box.children.filter(x => String(x.tagName).toLowerCase() === 'svg').pop();
    return svg.children.filter(x => x.attrs['data-zu-hud-bar'] !== undefined).map(x => x.attrs['data-zu-hud-bar']);
  };
  assert.deepEqual(barsOf('turns'), ['0', '2'], '轮：没有速度的那一轮没有微柱');
  assert.deepEqual(barsOf('buckets'), ['0', '1', '2'], '汇总档：有请求的空速桶保留微柱（基线读法）');
});

/* ---------- 第二轮复审的修补（2026-12-13）：同样不依赖浏览器 ---------- */
test('时间刻度相压（不依赖浏览器）：留下的首尾两枚挤在一个标签宽以内时留最新的那一枚，不叠字；离得远就各留各的', () => {
  const c = mkDomCtx();
  const W = 200;
  const ticks = (ys) => {
    const plot = mkLabelEl('div', W, 100);
    const chart = { mode: 'turns', range: 'recent', lo: 50, hi: 150, min: 50, max: 150, pts: ys.map(y => ({ x: 0, y })),
      xLabels: ys.map((y, i) => ({ x: c.zuHudPtAt({ lo: 50, hi: 150 }, { x: i / (ys.length - 1), y: 100 }).x / 100, text: String(i) })) };
    c.zuHudXLabelsSync(plot, chart);
    return plot.__zuHudAxXs.children.map(sp => ({ text: sp.textContent, left: parseFloat(sp.style.left) }));
  };
  const spread = (keep) => { const ys = new Array(20).fill(null); for (const i of keep) ys[i] = 100; return ys; };
  /* 只有第 18、19 轮有速度：两枚刻度只差十来个像素——首枚不再被拽到左缘之后，它们会直接相压 */
  let r = ticks(spread([18, 19]));
  assert.deepEqual(r.map(t => t.text), ['19'], '相压：留最新的那一枚 ' + JSON.stringify(r));
  r = ticks(spread([0, 19]));   // 一首一尾，离得远
  assert.deepEqual(r.map(t => t.text), ['0', '19'], '离得远：各留各的');
  r = ticks(spread([9, 10, 19]));   // 中间两枚自己相压：贪心留先到的，尾枚照留
  assert.deepEqual(r.map(t => t.text), ['9', '19'], '中间相压：留先到的那枚与尾枚');
  /* 让位要撤到不相压为止：尾枚的标签很宽（带日期的时刻），左边两枚窄标签都已保留、都与它相压 → 两枚都让
   * （三枚刻度各隔约 15px：窄标签是一位数的时刻、半宽 4，宽标签 10 个字符、半宽 31——两枚窄的都在宽尾枚的范围内） */
  {
    const plot = mkLabelEl('div', 300, 100);
    const ys = spread([4, 5, 6]);
    const chart = { mode: 'turns', range: 'recent', lo: 50, hi: 150, min: 50, max: 150, pts: ys.map(y => ({ x: 0, y })),
      xLabels: ys.map((y, i) => ({ x: c.zuHudPtAt({ lo: 50, hi: 150 }, { x: i / 19, y: 100 }).x / 100, text: i === 6 ? 'CCCCCCCCCC' : String(i) })) };
    c.zuHudXLabelsSync(plot, chart);
    const kept = plot.__zuHudAxXs.children.map(sp => sp.textContent);
    const xs = plot.__zuHudAxXs.children.map(sp => parseFloat(sp.style.left));
    assert.deepEqual(kept, ['CCCCCCCCCC'], '两枚窄标签都与宽尾枚相压：都让位 ' + JSON.stringify(xs));
  }
});

test('数值标签的障碍清单（不依赖浏览器）：与点层、微柱层同口径——没有速度的轮既不留点障碍、也不留它并没有画的微柱', () => {
  const c = mkDomCtx();
  const chart = (mode, pts, barsOff) => ({ mode, range: 'recent', lo: 50, hi: 150, min: 50, max: 150, avg: null, xLabels: [], legend: [], n: pts.length, barsOff: !!barsOff, selIdx: 0, hovering: false, locked: false, pts });
  const obstacles = (ch) => { const plot = mkLabelEl('div', 386, 70); c.zuHudPlotSync(plot, ch, null); return plot.__zuHudDls.__zuHudObstacles; };
  const P = [{ x: 0, y: 100, bar: 0.5, t: 1, reqs: 2, turn: { id: 'a', reqs: 1 } }, { x: 0.5, y: null, bar: 0.8, t: 2, reqs: 3, turn: { id: 'b', reqs: 1 } }, { x: 1, y: 150, bar: 1, t: 3, reqs: 4, turn: { id: 'c', reqs: 1 } }];
  /* 轮：中间那轮没有速度 → 不画点、不画微柱；两侧的点各有标签，不是障碍 → 只剩两侧两根微柱 */
  assert.equal(obstacles(chart('turns', P)).length, 2, '轮：空速轮不留障碍（点与微柱都没有画）');
  /* 汇总档：中间那桶没有有效速度但照旧留着微柱 → 三根微柱都是障碍 */
  assert.equal(obstacles(chart('buckets', P)).length, 3, '汇总档：空速桶的微柱照留，也是障碍');
  /* 下钻：「—」请求点不画（2026-12-14 同主图口径）→ 也不留障碍；下钻不画微柱 */
  const D = [{ x: 0, y: 100, req: { id: 'a' } }, { x: 0.5, y: null, req: { id: 'b' } }, { x: 1, y: 150, req: { id: 'c' } }];
  assert.equal(obstacles(chart('drill', D, true)).length, 0, '下钻：「—」请求点不画，也不留障碍');
});

test('方向键无处可去（不依赖浏览器）：整张图都没有有速度的轮时不动；当前所述点是空速的最新一轮时按右键不把它变成悬停', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  const { plot } = mkHudDom();
  const use = (speeds) => { hud.hoverIdx = -1; hud.selId = ''; hud.lockId = ''; hud.range = 'recent'; hud.input = doneInput(c, turnEnvelope(turnsOf(c, speeds))); hud.model = c.zuHudModel(hud.input); c.zuHudPlotSync(plot, hud.model.chart, hud); };
  use([null, null, null]);
  assert.equal(c.zuHudArrow(hud, plot, -1, true), false, 'Home：没有有速度的轮可去');
  assert.equal(hud.hoverIdx, -1, '不动（不把悬停落到看不见的点上）');
  assert.equal(c.zuHudArrow(hud, plot, 1, true), false, 'End：同样不动');
  assert.equal(c.zuHudArrow(hud, plot, 1), false);
  assert.equal(hud.hoverIdx, -1);
  assert.equal(hud.model.chart.hovering, false, '没有出「—」气泡所述的那种悬停');
  use([null, 40, null]);   // 最新一轮没有速度：默认所述点就是它（顶部如实讲这一轮）
  assert.equal(c.zuHudArrow(hud, plot, 1), false, '按右键：右边没有有速度的轮，不动');
  assert.equal(hud.hoverIdx, -1, '不把空速的最新一轮变成悬停');
  c.zuHudArrow(hud, plot, -1);
  assert.equal(hud.hoverIdx, 1, '按左键：迈过去，停在中间那轮');
  assert.equal(c.zuHudArrow(hud, plot, -1), false, '再往左没有有速度的轮：不动');
  assert.equal(hud.hoverIdx, 1);
  c.zuHudArrow(hud, plot, 1, true);
  assert.equal(hud.hoverIdx, 1, 'End：最新一轮没有速度 → 往回收到最近的有效轮');
});

test('V4.5 气泡定位（不依赖浏览器）：按所述点定位——同一个点周期拍重算位置不动，换点跟着走；没有让位、尾巴与停留分支', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  hud.chartKind = 'trend';   // 折线图几何（贴线门只管折线图）；图种来自运行态——就地重算会从运行态回填输入
  const input = doneInput(c, turnEnvelope(turnsOf(c, [100, 110, 120])));
  hud.input = input; hud.model = c.zuHudModel(input);
  const { plot } = mkHudDom();
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  const lens = c.document.body.children.filter(x => x.classList.contains('zu-hud-lens')).pop();
  assert.ok(lens, '气泡已挂在 body 上');
  lens.getBoundingClientRect = () => ({ left: 50, top: 0, right: 150, bottom: 60, width: 100, height: 60 });
  const sync = () => c.zuHudPlotSync(plot, hud.model.chart, hud);
  ptrMove(plot, 100, 50);
  assert.equal(hud.hoverIdx, 1, '前提：停在中间那轮');
  sync();
  assert.equal(lens.hidden, false, '气泡显示');
  const placed = lens.style.top;
  sync();
  assert.equal(lens.style.top, placed, '同一个点周期拍重算：位置不动');
  hud.hoverIdx = 2; hud.selId = 't2';
  hud.model = c.zuHudModel(Object.assign({}, input, { hoverIdx: 2, selId: 't2' }));
  sync();
  assert.notEqual(lens.style.top, placed, '换点：气泡跟着所述点走');
  assert.equal(lens.classList.contains('zu-hud-lens-tail'), false, '没有尾巴');
  assert.equal(lens.classList.contains('zu-hud-click'), false, '没有可点光标');
});

test('V4.5 键盘换点与锁定（不依赖浏览器）：方向键一步一格、Home／End 到头、空格／回车锁定；已在尽头再按不动；汇总档的桶点没有可点对象（v761 的「合成离开守卫」随气泡不拦指针退役）', () => {
  const c = mkDomCtx();
  const hud = c.zuHudState();
  const input = doneInput(c, turnEnvelope(turnsOf(c, [100, 110, 120])));
  hud.input = input; hud.model = c.zuHudModel(input);
  const { plot } = mkHudDom();
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  const key = (k) => { for (const fn of (plot.listeners.keydown || []).slice()) fn({ key: k, shiftKey: false, preventDefault() {}, stopPropagation() {} }); };
  { const q = c.zuHudPtAt(hud.model.chart, hud.model.chart.pts[0]); ptrMove(plot, q.x / 100 * 200, q.y / 100 * 100); }
  assert.equal(hud.hoverIdx, 0, '前提：停在第一轮');
  key('ArrowRight');
  assert.equal(hud.hoverIdx, 1, '方向键一步一格');
  key('End');
  assert.equal(hud.hoverIdx, 2, 'End 到最新一轮');
  key('ArrowRight');
  assert.equal(hud.hoverIdx, 2, '已在最右：没动');
  c.zuHudClearSel(hud, plot);
  key('Home');
  assert.equal(hud.hoverIdx, 0, 'Home 到最早一轮');
  key('ArrowLeft');
  assert.equal(hud.hoverIdx, 0, '已在最左：没动');
  key('End');
  key(' ');
  assert.equal(hud.lockId, 't2', '轮模式：空格锁定当前所述点');
  assert.equal(c.zuHudLockAt(hud, plot, 2), true, '再按一次解除锁定');
  assert.equal(hud.lockId, '');
  assert.equal(c.zuHudLockAt(hud, plot, 99), false, '没有这个点：没动');
  /* 汇总档：桶点没有可点对象 */
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [0, 1, 2].map(i => ({ from_ms: day0 - (2 - i) * 86400000, until_ms: day0 - (1 - i) * 86400000, requests: i + 1, eligible: i + 1, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000, weighted_tps: 100 + i * 20, ongoing: i === 2 }));
  hud.drillId = ''; hud.range = '7d'; hud.hoverIdx = -1; hud.selId = ''; hud.lockId = '';
  hud.input = doneInput(c, turnEnvelope(turnsOf(c, [100])), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } });
  hud.model = c.zuHudModel(hud.input);
  c.zuHudPlotSync(plot, hud.model.chart, hud);
  assert.equal(hud.model.chart.mode, 'buckets', '前提：汇总档');
  const bpos = c.zuHudPtAt(hud.model.chart, hud.model.chart.pts[1]);
  ptrMove(plot, bpos.x / 100 * 200, bpos.y / 100 * 100);
  assert.equal(hud.hoverIdx, 1, '前提：悬停一个桶');
  key(' ');
  assert.equal(hud.lockId, '', '桶点没有可点对象：什么都没动');
  key('Enter');
  assert.equal(hud.lockId, '', '回车同样');
});

/* ---------- V4.5 双栏：排行、统计行、筛选、比较、模型强调、粒度门、范围指纹 ---------- */
const statsEntry = (p, m, requests, eligible, out, gen) => ({ provider_id: p, model_id: m, requests, eligible, output_tokens: out, gen_ms: gen });
const K = (p, m) => p + '\x1f' + m;
function rankEnv(extra) {   // 两轮：t1＝A 的加权反例（100tok/1s＋900tok/3s），t2＝B 五条请求
  const tA = turnBlock('t1', NOW - 30000, 250, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }], { speed_output_tokens: 1000, speed_gen_ms: 4000, model_stats: [statsEntry('p', 'A', 2, 2, 1000, 4000)] });
  const tB = turnBlock('t2', NOW - 10000, 200, 5, [{ provider_id: 'p', model_id: 'B', n: 5 }], { speed_output_tokens: 2000, speed_gen_ms: 10000, model_stats: [statsEntry('p', 'B', 5, 4, 2000, 10000)] });
  return turnEnvelope([tA, tB], Object.assign({ model_stats: [statsEntry('p', 'B', 5, 4, 2000, 10000), statsEntry('p', 'A', 2, 2, 1000, 4000)],
    last_model: { provider_id: 'p', model_id: 'B' } }, extra || {}));
}

test('V4.5 排行（纯函数）：均速＝Σ输出×1000÷Σ生成毫秒的未舍入值（100tok/1s＋900tok/3s＝250，不是 200）；无速度置底仍计占比；排序、并列稳定键、搜索', () => {
  const c = makeCtx();
  const entries = [statsEntry('p', 'A', 2, 2, 1000, 4000), statsEntry('p', 'B', 5, 4, 2000, 10000), statsEntry('p', 'C', 9, 0, 0, 0), statsEntry('q', 'A', 3, 3, 900, 9000)];
  const r = c.zuHudRank(entries, {});
  assert.equal(r.total, 19, '占比分母＝未过滤范围的总观察请求');
  assert.deepEqual(plain(r.rows.map(x => x.key)), [K('p', 'A'), K('p', 'B'), K('q', 'A'), K('p', 'C')], '均速降序，无速度者置底');
  assert.equal(r.rows[0].tps, 250, '加权反例：未舍入的 250');
  assert.equal(r.rows[2].tps, 100);
  assert.equal(r.rows[3].tps, null, '分母为 0 → null（显示「—」，不补 0）');
  assert.ok(Math.abs(r.rows[3].share - 9 / 19 * 100) < 1e-9, '无速度但有请求仍计占比');
  assert.equal(r.count, 4);
  const byShare = c.zuHudRank(entries, { sort: 'share' });
  assert.deepEqual(plain(byShare.rows.map(x => x.key)), [K('p', 'C'), K('p', 'B'), K('q', 'A'), K('p', 'A')], '占比降序');
  assert.deepEqual(plain(c.zuHudRank(entries, { query: 'a' }).rows.map(x => x.key)), [K('p', 'A'), K('q', 'A')], '搜索匹配模型名（大小写不敏感），不改占比分母');
  assert.deepEqual(plain(c.zuHudRank(entries, { query: ' Q ' }).rows.map(x => x.key)), [K('q', 'A')], '搜索匹配供应商、首尾空白忽略');
  assert.equal(c.zuHudRank(entries, { query: 'zzz' }).rows.length, 0, '空结果');
  const tie = c.zuHudRank([statsEntry('p', 'Z', 2, 2, 1000, 4000), statsEntry('p', 'Y', 2, 2, 1000, 4000), statsEntry('o', 'X', 2, 2, 1000, 4000)], {});
  assert.deepEqual(plain(tie.rows.map(x => x.key)), [K('o', 'X'), K('p', 'Y'), K('p', 'Z')], '均速与请求数都相同：按身份键升序（稳定）');
  const reqTie = c.zuHudRank([statsEntry('p', 'Z', 1, 1, 1000, 4000), statsEntry('p', 'Y', 3, 1, 1000, 4000)], {});
  assert.deepEqual(plain(reqTie.rows.map(x => x.key)), [K('p', 'Y'), K('p', 'Z')], '均速相同：请求数多者在前');
  const other = c.zuHudRank([{ provider_id: null, model_id: 'other', requests: 7, eligible: 7, output_tokens: 700, gen_ms: 7000 }], {});
  assert.equal(other.rows[0].name, '其他', '折并的 other 行显示「其他」');
  assert.equal(other.rows[0].other, true);
  assert.equal(c.zuHudModelTps(statsEntry('p', 'M', 1, 1, 500, 0)), null);
  assert.equal(c.zuHudModelTps(null), null);
});

test('V4.5 模型强调与比较集合（纯函数）：最近使用＋请求最多（相同只算一个）；比较 2–3 个、第四个提示不动、最后一个不移', () => {
  const c = makeCtx();
  const entries = [statsEntry('p', 'A', 2, 2, 1000, 4000), statsEntry('p', 'B', 5, 4, 2000, 10000), statsEntry('p', 'C', 3, 3, 900, 9000)];
  assert.deepEqual(Object.keys(c.zuHudEmphasis(entries, K('p', 'A'))).sort(), [K('p', 'A'), K('p', 'B')], '最近使用 A＋请求最多 B');
  assert.deepEqual(Object.keys(c.zuHudEmphasis(entries, K('p', 'B'))), [K('p', 'B')], '两者相同：只算一个');
  assert.deepEqual(Object.keys(c.zuHudEmphasis([], '')).length === 0 ? [] : ['x'], [], '没有数据：空集合');
  let st = { ids: [], note: '' };
  for (const k of [K('p', 'A'), K('p', 'B'), K('p', 'C')]) st = c.zuHudCompareToggle(st.ids, k);
  assert.deepEqual(plain(st.ids), [K('p', 'A'), K('p', 'B'), K('p', 'C')]);
  st = c.zuHudCompareToggle(st.ids, K('p', 'D'));
  assert.equal(st.note, 'full', '第四个：提示，不动集合'); assert.equal(st.ids.length, 3);
  st = c.zuHudCompareToggle(st.ids, K('p', 'A'));
  assert.deepEqual(plain(st.ids), [K('p', 'B'), K('p', 'C')], '再点已在集合里的：移除');
  st = c.zuHudCompareToggle(st.ids, K('p', 'C'));
  assert.deepEqual(plain(st.ids), [K('p', 'B')], '再移一个');
  st = c.zuHudCompareToggle(st.ids, K('p', 'B'));
  assert.equal(st.note, 'last', '集合里最后一个：不移（至少留一个）'); assert.deepEqual(plain(st.ids), [K('p', 'B')]);
});

test('V4.5 排行进模型：范围级 model_stats → 左栏行（带身份色）、占比分母、最近使用定位、统计行、右栏标题与指纹', () => {
  const c = makeCtx();
  const env = rankEnv();
  const m = c.zuHudModel(doneInput(c, env));
  assert.deepEqual(plain(m.rank.rows.map(r => r.name)), ['A', 'B'], '左栏按均速排序（A 250 > B 200）');
  assert.equal(m.rank.total, 7, '占比分母＝未过滤范围的总观察请求');
  assert.ok(Math.abs(m.rank.rows[1].share - 5 / 7 * 100) < 1e-9);
  assert.ok(m.rank.rows[0].color, '行带身份色');
  assert.equal(m.rank.lastKey, K('p', 'B'), '最近使用＝信封 last_model'); assert.equal(m.rank.lastRank, 1, '它在左栏的位置');
  assert.equal(m.rank.single, false); assert.equal(m.rank.loaded, true); assert.equal(m.rank.truncated, false);
  assert.equal(m.hero, (3000 * 1000 / 14000).toFixed(1), '主值＝窗口均速 3000tok/14s');
  assert.equal(m.filterLost, false);
  assert.deepEqual(plain(Object.keys(m.chart.emph)), [K('p', 'B')], '默认强调：最近使用与请求最多都是 B');
  assert.equal(m.ct, '最近 2 轮'); assert.equal(m.chart.kind, 'bars');
  assert.equal(m.fp, c.zuHudFingerprint('recent', { gen: 0, sid: '', scope: '', gran: 'turns', filter: '', asOf: 0, turns: 't1,t2', rev: '' }), '范围指纹：档位／粒度（不含图种）／轮池成员 id 集');
  assert.notEqual(c.zuHudModel(doneInput(c, Object.assign(rankEnv(), { as_of_ms: 123456 }))).fp, m.fp, '快照截止（as_of_ms）变了：指纹变');
  const single = turnEnvelope([turnBlock('t1', NOW - 10000, 250, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }], { speed_output_tokens: 1000, speed_gen_ms: 4000, model_stats: [statsEntry('p', 'A', 2, 2, 1000, 4000)] })],
    { model_stats: [statsEntry('p', 'A', 2, 2, 1000, 4000)], last_model: { provider_id: 'p', model_id: 'A' } });
  assert.equal(c.zuHudModel(doneInput(c, single)).rank.single, true, '单模型范围');
  const folded = rankEnv({ model_stats: [statsEntry('p', 'B', 5, 4, 2000, 10000), { provider_id: null, model_id: 'other', requests: 40, eligible: 40, output_tokens: 4000, gen_ms: 40000 }], model_stats_truncated: true });
  const mf = c.zuHudModel(doneInput(c, folded));
  assert.equal(mf.rank.truncated, true, '信封标了截断：排行如实带截断位');
  assert.equal(mf.rank.rows.filter(r => r.other).length, 1, 'other 行照常列出');
});

test('V4.5 筛选：点选一个模型后图与统计行只看它（每格取它在该格的分子分母；没有的格是空档不插值）；分母不变；丢失如实标出；悬停不改统计', () => {
  const c = makeCtx();

  const env = rankEnv();
  const mf = c.zuHudModel(doneInput(c, env, { filterKey: K('p', 'A') }));
  assert.deepEqual(plain(mf.chart.pts.map(p => p.y)), [250, null], 'B 的那一轮对 A 是空档');
  assert.deepEqual(plain([mf.chart.pts[0].reqs, mf.chart.pts[1].reqs]), [2, 0]);
  assert.equal(mf.hero, '250.0'); assert.equal(mf.unit, '模型均速 t/s');
  assert.deepEqual(plain([mf.stats.avg, mf.stats.latest, mf.stats.hi, mf.stats.lo, mf.stats.reqs, mf.stats.models]), [250, 250, 250, 250, 2, 1]);
  assert.equal(mf.rank.total, 7, '筛选不改占比分母');
  assert.equal(mf.rank.rows[0].selected, true); assert.equal(mf.rank.rows[1].selected, false);
  assert.deepEqual(plain(Object.keys(mf.chart.emph)), [K('p', 'A')], '筛选态强调所选');
  assert.equal(mf.chart.pts[0].segs, null);
  const mh = c.zuHudModel(doneInput(c, env, { filterKey: K('p', 'A'), hoverIdx: 0, selId: 't1' }));
  assert.equal(mh.hero, mf.hero, '悬停不改主值');
  assert.deepEqual(plain(mh.stats), plain(mf.stats), '悬停不改统计行');
  assert.equal(c.zuHudModel(doneInput(c, env, { filterKey: K('p', 'Zzz') })).filterLost, true, '筛选的模型不在本范围：标丢失（实例侧清筛选并提示）');
  const mixed = turnEnvelope([
    turnBlock('t1', NOW - 30000, 180, 4, [{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 1 }], { model_stats: [statsEntry('p', 'A', 3, 3, 1500, 15000), statsEntry('p', 'B', 1, 1, 600, 2000)] }),
    turnBlock('t2', NOW - 10000, 100, 1, [{ provider_id: 'p', model_id: 'B', n: 1 }], { model_stats: [statsEntry('p', 'B', 1, 1, 500, 5000)] }),
  ], { model_stats: [statsEntry('p', 'A', 3, 3, 1500, 15000), statsEntry('p', 'B', 2, 2, 1100, 7000)], last_model: { provider_id: 'p', model_id: 'B' } });
  const mm = c.zuHudModel(doneInput(c, mixed, { filterKey: K('p', 'B') }));
  assert.deepEqual(plain(mm.chart.pts.map(p => p.y)), [300, 100], '混合轮里取 B 自己的分子分母（600tok/2s＝300），不拿整轮均速');
  assert.equal(mm.stats.avg, 1100 * 1000 / 7000, '模型均速＝它在整个范围的 Σ÷Σ');
  assert.equal(mm.chart.pts[0].segs, null, '筛选态不画比例环');
});

test('V4.5 旧信封兜底：没有 model_stats 时排行只出请求数与占比（取 models[].n）、均速列 null；最近使用退回最新轮最后一条主请求', () => {
  const c = makeCtx();
  const env = turnEnvelope([
    turnBlock('t1', NOW - 30000, 120, 3, [{ provider_id: 'p', model_id: 'A', n: 2 }, { provider_id: 'p', model_id: 'B', n: 1 }]),
    turnBlock('t2', NOW - 10000, 160, 2, [{ provider_id: 'p', model_id: 'B', n: 2 }], { preview: [prevItem('x1', NOW - 15000, 90, 'B'), prevItem('x2', NOW - 10000, 160, 'B')] }),
  ]);
  const m = c.zuHudModel(doneInput(c, env));
  assert.equal(m.rank.loaded, true);
  assert.deepEqual(plain(m.rank.rows.map(r => [r.name, r.requests, r.tps])), [['B', 3, null], ['A', 2, null]], '请求数真实、均速只能 null');
  assert.ok(Math.abs(m.rank.rows[0].share - 60) < 1e-9);
  assert.equal(m.rank.lastKey, K('p', 'B'), '没有 last_model：取最新轮预览里最后一条主请求');
  const mOld = c.zuHudModel(doneInput(c, env, { filterKey: K('p', 'B') }));
  assert.deepEqual(plain(mOld.chart.pts.map(p => p.y)), [null, null], '旧信封没有每模型分子分母：筛选后都是空档（不编数）');
  assert.equal(mOld.filterLost, false, '模型在范围里（只是没有明细）');
  const ovf = doneInput(c, turnEnvelope(turnsOf(c, [100])), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [
    { from_ms: NOW - 2 * 86400000, until_ms: NOW - 86400000, requests: 5, eligible: 5, output_tokens: 5000, gen_ms: 50000, weighted_tps: 100, models: [{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 1 }], models_other_n: 1 }] } } });
  const mo = c.zuHudModel(ovf);
  assert.deepEqual(plain(mo.rank.rows.map(r => [r.name, r.requests])), [['A', 3], ['其他', 1], ['B', 1]], '桶的 models＋models_other_n 兜底（无速度并列按身份键：「其他」在前）');
  assert.equal(mo.stats.models, 3);
  const ovfZ = doneInput(c, turnEnvelope(turnsOf(c, [100])), { range: '7d', filterKey: K('p', 'Zzz'), overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [
    { from_ms: NOW - 2 * 86400000, until_ms: NOW - 86400000, requests: 5, eligible: 5, output_tokens: 5000, gen_ms: 50000, weighted_tps: 100, models: [{ provider_id: 'p', model_id: 'A', n: 3 }, { provider_id: 'p', model_id: 'B', n: 1 }], models_other_n: 2 }] } } });
  assert.equal(c.zuHudModel(ovfZ).filterLost, false, '旧信封名单可能被折并不全：不判「筛选丢失」（新信封才如实判）');
});

test('V4.5 比较模式：集合 2–3 个模型按同一格对齐成序列（缺样本是 null）、图例只列集合、标题、比较均速＝Σ÷Σ；不足两个只引导', () => {
  const c = makeCtx();
  const env = rankEnv();
  const m = c.zuHudModel(doneInput(c, env, { compareOn: true, compareIds: [K('p', 'A'), K('p', 'B')] }));
  assert.equal(m.chart.kind, 'compare'); assert.equal(m.compare.on, true); assert.equal(m.compare.pending, false);
  assert.equal(m.chart.compare.length, 2);
  assert.deepEqual(plain(m.chart.compare[0].pts.map(p => p.y)), [250, null], 'A 只在第一轮有样本');
  assert.deepEqual(plain(m.chart.compare[1].pts.map(p => p.y)), [null, 200], 'B 只在第二轮有样本');
  assert.deepEqual(plain(m.chart.legend.map(l => l.key)), [K('p', 'A'), K('p', 'B')], '比较图例只列集合');
  assert.equal(m.ct, '模型速度对比');
  assert.equal(m.stats.avg, 3000 * 1000 / 14000, '比较均速＝集合内分子分母合计（不是各模型均速的平均）');
  /* 范围故意放 3 个模型：集合 2 成员时「模型数」＝2（比较集合大小），不取全范围模型数 3（复审 12-18：恰 2 模型夹具区分不了两口径） */
  const m3m = c.zuHudModel(doneInput(c, rankEnv({ model_stats: [statsEntry('p', 'B', 5, 4, 2000, 10000), statsEntry('p', 'A', 2, 2, 1000, 4000), statsEntry('p', 'C', 1, 1, 500, 5000)] }), { compareOn: true, compareIds: [K('p', 'A'), K('p', 'B')] }));
  assert.equal(m3m.stats.models, 2, '统计行「模型数」＝比较集合大小（范围 3 个模型也不取全范围数）');
  const mp = c.zuHudModel(doneInput(c, env, { compareOn: true, compareIds: [K('p', 'A')] }));
  assert.equal(mp.compare.pending, true, '只选了一个：引导补选'); assert.equal(mp.chart.kind, 'bars', '图照常');
  assert.equal(mp.chart.compare, null);
});

test('V4.5 比较×聚合桶（B1）：未读取的桶不参与Σ÷Σ也不崩；比较序列在未读取桶上是空档', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const bk = (i, cov) => ({ from_ms: day0 + i * 3600000, until_ms: day0 + (i + 1) * 3600000, requests: 2, eligible: 2, output_tokens: 1000, gen_ms: 4000, weighted_tps: 250, cov, model_stats: [A, B] });
  const A = statsEntry('p', 'A', 2, 2, 1000, 4000), B = statsEntry('p', 'B', 2, 2, 2000, 10000);
  const m = c.zuHudModel(doneInput(c, rankEnv(), { range: 'today', compareOn: true, compareIds: [K('p', 'A'), K('p', 'B')],
    overview: { state: 'ready', data: { bucket: 'hour', scope_effective: 'project', model_stats: [A, B], buckets: [bk(0, 'complete'), bk(1, 'uncovered'), bk(2, 'complete')] }, coverage: { truncated: false }, asOfMs: NOW } }));
  assert.equal(m.chart.kind, 'compare');
  assert.deepEqual(plain(m.chart.compare[0].pts.map(p => p.y)), [250, null, 250], '未读取桶在比较序列里是空档');
  assert.equal(m.stats.avg, (1000 + 1000 + 2000 + 2000) * 1000 / (4000 + 10000 + 4000 + 10000), 'Σ÷Σ 只累计已读桶（未读取桶不崩、也不计进分子分母）');
});

test('V4.5 排行行标记（12-18 用户反馈）：不再有窗口均速参考刻度线；选中／比较成员行带身份色 16% 浅底变量（--zu-rk-tint）', () => {
  const c = makeCtx();
  const m = c.zuHudModel(doneInput(c, rankEnv(), { filterKey: K('p', 'A') }));
  const html = c.zuHudRankRowsHtml(m);
  assert.equal(html.includes('zu-hud-rk-ref'), false, '窗口均速参考刻度线已去除');
  assert.equal(html.includes('--zu-rk-tint'), true, '行内带 tint 变量（身份色 16% 浅底）');
  const on = html.split('aria-pressed="true"').length - 1;
  assert.equal(on, 1, '只有所选行是选中态');
  const mCmp = c.zuHudModel(doneInput(c, rankEnv(), { compareOn: true, compareIds: [K('p', 'A'), K('p', 'B')] }));
  const htmlCmp = c.zuHudRankRowsHtml(mCmp);
  assert.equal(htmlCmp.split('--zu-rk-tint').length - 1 >= 2, true, '比较成员行同样带 tint');
});

test('V4.5 右栏图例行（纯函数 zuHudLegendRow，预览口径）：默认只列强调集合（最近使用＋请求最多）、其余折「其他 N 个」；筛选态只列所选；比较模式列集合；聚合档无筛选＝整行一句', () => {
  const c = makeCtx();
  const lg = names => names.map(n => ({ key: K('p', n), name: n, provider: 'p' }));
  const r0 = c.zuHudLegendRow(lg(['A', 'B', 'C', 'D']), c.zuHudKeySet([K('p', 'C'), K('p', 'A')]), {});
  assert.deepEqual(plain(r0.items.map(l => l.key)), [K('p', 'A'), K('p', 'C')], '只列强调集合里的（按图例自身顺序，最多两枚）');
  assert.deepEqual(plain([r0.rest, r0.all, r0.filtered, r0.compare]), [2, false, false, false], '其余 2 个折并；不是聚合整行');
  const r1 = c.zuHudLegendRow(lg(['A', 'B']), c.zuHudKeySet([K('p', 'A')]), { filterKey: K('p', 'B') });
  assert.deepEqual(plain(r1.items.map(l => l.key)), [K('p', 'B')], '筛选态只列所选的那个（不看强调）');
  assert.deepEqual(plain([r1.rest, r1.filtered]), [1, true]);
  const r2 = c.zuHudLegendRow(lg(['A', 'B', 'C']), {}, { compareOn: true, compareIds: [K('p', 'C'), K('p', 'X'), K('p', 'A')] });
  assert.deepEqual(plain(r2.items.map(l => l.key)), [K('p', 'A'), K('p', 'C')], '比较模式列集合里在图上出现过的（不在图上的不伪造 chip）');
  assert.deepEqual(plain([r2.rest, r2.compare, r2.all]), [1, true, false]);
  const r3 = c.zuHudLegendRow(lg(['A', 'B']), c.zuHudKeySet([K('p', 'A')]), { buckets: true });
  assert.deepEqual(plain([r3.all, r3.items.length, r3.rest]), [true, 0, 2], '聚合档无筛选：不出 chips，整行一句「全部模型 · 加权均速」');
  assert.equal(c.zuHudLegendRow(lg(['A']), {}, { buckets: true, filterKey: K('p', 'A') }).all, false, '聚合档有筛选：照常列所选');
  assert.equal(c.zuHudLegendRow(lg(['A']), {}, { buckets: true, compareOn: true, compareIds: [K('p', 'A')] }).all, false, '聚合档比较模式：照常列集合');
  assert.equal(c.zuHudLegendRow(null, null, {}).items.length, 0, '没有图例：空行');
  /* 进模型：最近档两模型——最近使用 B、请求最多也是 B（同一身份只算一个）→ 图例只列 B，A 折「其他 1 个」 */
  const m = c.zuHudModel(doneInput(c, rankEnv()));
  assert.deepEqual(plain(m.legendRow.items.map(l => l.key)), [K('p', 'B')], '模型行＝图上出现过的全部模型（左栏用）；图例行只列强调的');
  assert.deepEqual(plain(m.modelsLine.map(l => l.key)), [K('p', 'A'), K('p', 'B')]);
  assert.equal(m.legendRow.rest, 1);
  const mf = c.zuHudModel(doneInput(c, rankEnv(), { filterKey: K('p', 'A') }));
  assert.deepEqual(plain(mf.legendRow.items.map(l => l.key)), [K('p', 'A')], '筛选 A：图例只列 A');
  assert.equal(mf.legendRow.filtered, true); assert.equal(mf.legendRow.rest, 1);
  const mc = c.zuHudModel(doneInput(c, rankEnv(), { compareOn: true, compareIds: [K('p', 'A'), K('p', 'B')] }));
  assert.deepEqual(plain(mc.legendRow.items.map(l => l.key)), [K('p', 'A'), K('p', 'B')], '比较模式：图例列集合');
  assert.equal(mc.legendRow.rest, 0); assert.equal(mc.legendRow.compare, true);
  /* 聚合档进模型 */
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const days = [0, 1].map(i => ({ from_ms: day0 - (2 - i) * 86400000, until_ms: day0 - (1 - i) * 86400000, requests: i + 1, eligible: i + 1, output_tokens: (i + 1) * 1000,
    gen_ms: (i + 1) * 10000, weighted_tps: 100 + i, cov: 'complete', models: [{ provider_id: 'p', model_id: i ? 'B' : 'A', n: i + 1 }] }));
  const mo = c.zuHudModel(doneInput(c, rankEnv(), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days, model_stats: [statsEntry('p', 'A', 1, 1, 1000, 10000), statsEntry('p', 'B', 2, 2, 2000, 20000)] },
    coverage: { truncated: false, from_ms: days[0].from_ms, to_ms: day0 + 3600000 }, asOfMs: NOW } }));
  assert.equal(mo.chart.mode, 'buckets', '前提：聚合档');
  assert.deepEqual(plain([mo.legendRow.all, mo.legendRow.items.length]), [true, 0], '聚合档无筛选：图例行整行一句');
  const mov = c.zuHudModel(doneInput(c, rankEnv(), { range: '7d', filterKey: K('p', 'B'), overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days, model_stats: [statsEntry('p', 'A', 1, 1, 1000, 10000), statsEntry('p', 'B', 2, 2, 2000, 20000)] },
    coverage: { truncated: false, from_ms: days[0].from_ms, to_ms: day0 + 3600000 }, asOfMs: NOW } }));
  assert.deepEqual(plain(mov.legendRow.items.map(l => l.key)), [K('p', 'B')], '聚合档筛选：只列所选');
  assert.equal(mov.legendRow.all, false, '聚合档筛选：不是整行一句');
  const mnone = c.zuHudModel(doneInput(c, rankEnv(), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [] }, coverage: { truncated: false }, asOfMs: NOW } }));
  assert.equal(mnone.chart.mode, 'none', '前提：没有可画的桶');
  assert.equal(mnone.legendRow, null, '没有图就没有图例行');
});

test('V4.5 同一份身份色与同名消歧：下钻／筛选／比较只列子集时，身份色仍按范围级全部身份做一次撞色顺延（左栏排行、图例、点同色）；下钻图例列本轮出现过的模型；两家同名带「供应商 /」；比较模式主值口径＝比较均速', () => {
  const c = makeCtx();
  const seen = {}; let pair = null;
  for (let i = 0; i < 600 && !pair; i++) {   // 找一对撞色身份（V3 十色哈希）
    const k = K('p', 'M' + i), col = c.zuHudModelColor(k);
    if (col && seen[col]) pair = [seen[col], k].sort(); else if (col) seen[col] = k;
  }
  assert.ok(pair, '前提：找到一对撞色身份');
  const [kX, kY] = pair, nm = k => k.split('\x1f')[1];   // kY 按身份键排后：全量里由它顺延
  const st = (k, n) => { const [p, m] = k.split('\x1f'); return statsEntry(p, m, n, n, n * 500, n * 5000); };
  const tX = turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: nm(kX), n: 2 }], { model_stats: [st(kX, 2)], preview: [prevItem('a', NOW - 30000, 100, nm(kX)), prevItem('b', NOW - 29000, 100, nm(kX))] });
  const tY = turnBlock('t2', NOW - 10000, 100, 2, [{ provider_id: 'p', model_id: nm(kY), n: 2 }], { model_stats: [st(kY, 2)], preview: [prevItem('c', NOW - 10000, 100, nm(kY)), prevItem('d', NOW - 9000, 100, nm(kY))] });
  const env = turnEnvelope([tX, tY], { model_stats: [st(kX, 2), st(kY, 2)], last_model: { provider_id: 'p', model_id: nm(kY) } });
  const full = c.zuHudModel(doneInput(c, env));
  const col = {}; full.chart.legend.forEach(l => { col[l.key] = l.color; });
  assert.equal(col[kX], c.zuHudModelColor(kX), '前提：键序在前的保留原色');
  assert.notEqual(col[kY], c.zuHudModelColor(kY), '前提：撞色的后者在全量里顺延到别的色');
  assert.equal(full.rank.rows.find(r => r.key === kY).color, col[kY], '左栏排行的色与图例同一份');
  assert.equal(full.unit, '窗口均速 t/s');
  /* 下钻只列本轮的 kY：若按子集各自顺延，kY 会拿回原色（与 kX 同色，左栏却是另一种）——12-17 实测下钻图 */
  const dr = c.zuHudModel(doneInput(c, env, { drillId: 't2' }));
  assert.deepEqual(plain(dr.chart.legend.map(l => l.key)), [kY], '下钻图例列本轮请求点出现过的模型');
  assert.equal(dr.chart.legend[0].color, col[kY], '下钻图例色＝全量顺延后的色');
  assert.deepEqual(plain([dr.legendRow.items.length, dr.legendRow.items[0].key, dr.legendRow.items[0].color]), [1, kY, col[kY]]);
  const fl = c.zuHudModel(doneInput(c, env, { filterKey: kY }));
  assert.equal(fl.chart.legend.find(l => l.key === kY).color, col[kY], '筛选态图例色同上');
  const cm = c.zuHudModel(doneInput(c, env, { compareOn: true, compareIds: [kX, kY] }));
  assert.deepEqual(plain(cm.chart.legend.map(l => l.color)), [col[kX], col[kY]], '比较模式两条序列色同上');
  assert.equal(cm.unit, '比较均速 t/s', '比较模式主值口径写明是比较均速（值是集合内 Σ÷Σ，不是全窗口）');
  /* 同名不同供应商：两家都有 Same */
  const pS = turnBlock('s1', NOW - 30000, 250, 2, [{ provider_id: 'p', model_id: 'Same', n: 2 }], { preview: [prevItem('a', NOW - 30000, 100, 'Same'), prevItem('b', NOW - 29000, 200, 'Same')] });
  const qS = turnBlock('s2', NOW - 10000, 250, 3, [{ provider_id: 'q', model_id: 'Same', n: 3 }], { preview: [Object.assign(prevItem('e', NOW - 10000, 250, 'Same'), { provider_id: 'q' })] });
  const env2 = turnEnvelope([pS, qS], { model_stats: [statsEntry('p', 'Same', 2, 2, 1000, 4000), statsEntry('q', 'Same', 3, 3, 1500, 6000)], last_model: { provider_id: 'p', model_id: 'Same' } });
  const m2 = c.zuHudModel(doneInput(c, env2));
  assert.equal(m2.rank.rows.filter(r => r.dup).length, 2, '两家同名的两行都要消歧');
  assert.equal(m2.legendRow.items.filter(l => l.dup).length, 2, '图例 chips 同理（最近使用 p/Same＋请求最多 q/Same）');
  assert.equal(c.zuHudModel(doneInput(c, env2, { filterKey: K('q', 'Same') })).legendRow.items[0].dup, true, '筛选到同名模型：仍带前缀');
  assert.equal(c.zuHudModel(doneInput(c, rankEnv())).rank.rows.some(r => r.dup), false, '名字唯一的范围不带前缀');
});

test('V4.5 筛选／比较集合按本范围核对（zuHudValidateSel）：数据到位那一拍就清掉不在本范围的筛选并提示（回包走的 zuHudResync 不经过 zuHudPrepare）；旧信封不核对', () => {
  const c = makeCtx();
  const m = c.zuHudModel(doneInput(c, rankEnv(), { filterKey: K('p', 'A') }));
  assert.equal(m.rank.legacy, false, '新信封：名单来自范围级 model_stats');
  const hud = { filterKey: K('p', 'ZZZ'), compareIds: [K('p', 'A'), K('p', 'Q')], rankNote: '', rankNoteAt: 0 };
  assert.equal(c.zuHudValidateSel(hud, m), true, '有变化');
  assert.equal(hud.filterKey, '', '不在本范围的筛选已清'); assert.deepEqual(plain(hud.compareIds), [K('p', 'A')], '不在本范围的比较成员已移出'); assert.equal(hud.rankNote, 'dropped');
  const ok = { filterKey: K('p', 'A'), compareIds: [K('p', 'B')], rankNote: '', rankNoteAt: 0 };
  assert.equal(c.zuHudValidateSel(ok, m), false, '都在本范围：不动'); assert.equal(ok.filterKey, K('p', 'A'));
  const mo = c.zuHudModel(doneInput(c, turnEnvelope([turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }])]), { filterKey: K('p', 'A') }));
  assert.equal(mo.rank.legacy, true, '旧信封：名单来自 models[].n');
  const old = { filterKey: K('p', 'A'), compareIds: [], rankNote: '', rankNoteAt: 0 };
  assert.equal(c.zuHudValidateSel(old, mo), false, '旧信封不核对（名单可能已被折并）'); assert.equal(old.filterKey, K('p', 'A'));
  assert.equal(c.zuHudValidateSel({ filterKey: 'x' }, null), false, '没有模型：不动');
});

test('V4.5 最近档请求粒度门：轮池每轮逐次明细都完整才可用；不可用时置灰原因如实、图仍是每点一轮', () => {
  const c = makeCtx();
  assert.deepEqual(plain(c.zuHudRequestGranular([])), { ok: false, reason: 'none' });
  const okTurns = [
    turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }], { preview: [prevItem('a', NOW - 30000, 80, 'A'), prevItem('b', NOW - 25000, 120, 'A')] }),
    turnBlock('t2', NOW - 10000, 100, 1, [{ provider_id: 'p', model_id: 'B', n: 1 }], { preview: [prevItem('c', NOW - 10000, 100, 'B')] }),
  ];
  assert.deepEqual(plain(c.zuHudRequestGranular(c.zuHudTurnList(turnEnvelope(okTurns)))), { ok: true, reason: '' });
  assert.deepEqual(plain(c.zuHudRequestGranular(c.zuHudTurnList(turnEnvelope([
    turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }], { preview: [prevItem('a', NOW - 30000, 80, 'A')], reqs_truncated: true }),
  ])))), { ok: false, reason: 'truncated' }, '门条件：请求计数被截断同样拦（三项任一即拦）');
  assert.deepEqual(plain(c.zuHudRequestGranular(c.zuHudTurnList(turnEnvelope([
    turnBlock('t1', NOW - 30000, 100, 2, [{ provider_id: 'p', model_id: 'A', n: 2 }], { preview: [prevItem('a', NOW - 30000, 80, 'A')], sub_truncated: true }),
  ])))), { ok: false, reason: 'truncated' }, '门条件：子请求被截断同样拦（三项任一即拦）');
  const m = c.zuHudModel(doneInput(c, turnEnvelope(okTurns), { gran: 'request' }));
  assert.equal(m.chart.mode, 'requests'); assert.equal(m.chart.gran, 'request'); assert.equal(m.chart.granOk, true);
  assert.equal(m.chart.n, 3, '每点一请求'); assert.equal(m.ct, '最近 3 次请求');
  assert.deepEqual(plain(m.chart.pts.map(p => p.y)), [80, 120, 100]);
  assert.equal(m.statsLabels[0][0], '最新请求', '辅助格按请求粒度标注');
  assert.equal(m.bodySub, 'B · 单次请求 3/3 · 100.0 t/s');
  const bad = c.zuHudModel(doneInput(c, turnEnvelope([
    turnBlock('t1', NOW - 30000, 100, 9, [{ provider_id: 'p', model_id: 'A', n: 9 }], { preview: [prevItem('a', NOW - 30000, 100, 'A')], preview_truncated: true }),
  ]), { gran: 'request' }));
  assert.equal(bad.chart.granOk, false); assert.equal(bad.chart.granReason, 'truncated'); assert.equal(bad.chart.gran, 'turn');
  assert.equal(bad.chart.mode, 'turns', '门不过：仍是每点一轮');
  const mf = c.zuHudModel(doneInput(c, turnEnvelope(okTurns), { gran: 'request', filterKey: K('p', 'A') }));
  assert.deepEqual(plain(mf.chart.pts.map(p => p.y)), [80, 120, null], '请求粒度下筛选只留该模型的请求点');
  /* 比较×请求粒度（M1，审查 12-18）：序列与Σ÷Σ都按请求自身取值，不取轮级合计 */
  const mc = c.zuHudModel(doneInput(c, turnEnvelope(okTurns), { gran: 'request', compareOn: true, compareIds: [K('p', 'A'), K('p', 'B')] }));
  assert.deepEqual(plain(mc.chart.compare[0].pts.map(p => p.y)), [80, 120, null], 'A 的序列只取 A 自己的请求');
  assert.deepEqual(plain(mc.chart.compare[1].pts.map(p => p.y)), [null, null, 100], 'B 的序列只取 B 自己的请求');
  assert.equal(mc.stats.avg, 900 * 1000 / 9000, '比较均速按请求自身分子分母累计（每条 300tok/3s）');
  /* 请求点时刻兜底（m3）：旧信封预览缺 at 时退 completed_at */
  const mt = c.zuHudModel(doneInput(c, turnEnvelope([turnBlock('t1', NOW - 30000, 90, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }], { preview: [Object.assign(prevItem('a', 0, 90, 'A'), { at: undefined, completed_at: NOW - 30000 })] })]), { gran: 'request' }));
  assert.equal(mt.chart.mode, 'requests');
  assert.equal(mt.chart.pts[0].t, NOW - 30000, '请求点时刻：at 缺时退 completed_at');
  /* 请求粒度只在最近档生效：聚合档忽略 gran，照常每点一桶 */
  const tzg = -new Date().getTimezoneOffset() * 60000;
  const day0g = (NOW + tzg) - ((NOW + tzg) % 86400000) - tzg;
  const mag = c.zuHudModel(doneInput(c, turnEnvelope(okTurns), { gran: 'request', range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: [{ from_ms: day0g, until_ms: day0g + 86400000, requests: 4, eligible: 4, output_tokens: 4000, gen_ms: 20000, weighted_tps: 200 }] }, coverage: { truncated: false }, asOfMs: NOW } }));
  assert.equal(mag.chart.mode, 'buckets', '聚合档忽略请求粒度：照常每点一桶');
});

test('V4.5 图种默认与手动：最近档柱状；今天档按密度（有请求的桶 ≤16 柱、否则折线）；7/30 天折线；手动选择优先；柱状图纵轴从 0 起、2000+ 不裁', () => {
  const c = makeCtx();
  const tz = -new Date().getTimezoneOffset() * 60000;
  const day0 = (NOW + tz) - ((NOW + tz) % 86400000) - tz;
  const hours = n => Array.from({ length: n }, (_, i) => ({ from_ms: day0 + i * 3600000, until_ms: day0 + (i + 1) * 3600000, requests: 2, eligible: 2, output_tokens: 2000, gen_ms: 10000, weighted_tps: 200 }));
  const ov = (n, extra) => Object.assign({ range: 'today', overview: { state: 'ready', data: { bucket: 'hour', scope_effective: 'project', buckets: hours(n) } } }, extra || {});
  assert.equal(c.zuHudModel(doneInput(c, env7(), ov(12))).chart.kind, 'bars', '今天 12 个有请求的桶：柱状');
  assert.equal(c.zuHudModel(doneInput(c, env7(), ov(20))).chart.kind, 'trend', '今天 20 个：折线');
  assert.equal(c.zuHudModel(doneInput(c, env7(), ov(12, { chartKind: 'trend' }))).chart.kind, 'trend', '手动选择优先');
  const days = Array.from({ length: 7 }, (_, i) => ({ from_ms: day0 - (6 - i) * 86400000, until_ms: day0 - (5 - i) * 86400000, requests: 1, eligible: 1, output_tokens: 1000, gen_ms: 500, weighted_tps: 2000 }));
  const m7 = c.zuHudModel(doneInput(c, env7(), { range: '7d', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } }));
  assert.equal(m7.chart.kind, 'trend', '7 天默认折线（桶再少也是）');
  const m7b = c.zuHudModel(doneInput(c, env7(), { range: '7d', chartKind: 'bars', overview: { state: 'ready', data: { bucket: 'day', scope_effective: 'all', buckets: days } } }));
  assert.equal(m7b.chart.kind, 'bars'); assert.equal(m7b.chart.barsOff, true, '柱状图不画请求量微柱（柱本身就是主体）');
  assert.deepEqual(plain([m7b.chart.lo, m7b.chart.hi]), [0, 2000], '峰值 2000：零基线、不被裁');
  const span7 = m7b.chart.rangeText.split(' – ');
  assert.equal(span7[0], c.zuHudDayShort(day0 - 6 * 86400000), '时间跨度来自数据（首个有请求的桶；日档首尾都写日期）');
  assert.equal(span7[1], c.zuHudDayShort(day0 + 3600000), '日档末尾写今天的日期（zuHudStamp 对今天只给「00:00」，读不出是哪天）');
  assert.equal(m7.ct, '7 天 · 日均速度');
  const mToday2 = c.zuHudModel(doneInput(c, env7(), ov(12)));
  assert.equal(mToday2.chart.rangeText.split(' – ')[0], c.zuHudClock(day0), '今天档跨度起点＝钟点 HH:mm（小时档首尾都写钟点）');
  const mFast = c.zuHudModel(doneInput(c, turnEnvelope([turnBlock('t1', NOW - 10000, 2345.6, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }], { speed_output_tokens: 23456, speed_gen_ms: 10000 })])));
  assert.deepEqual(plain([mFast.chart.lo, mFast.chart.hi]), [0, 2400], '最近档峰值 2345.6：柱状图封顶到 2400，不裁');
  function env7() { return turnEnvelope(turnsOf(c, [100])); }
});

test('V4.5 范围指纹：档位、会话代次、粒度、筛选、快照截止、数据修订任一不同就不是同一份统计', () => {
  const c = makeCtx();
  const base = { gen: 3, sid: 's1', scope: '', gran: 'turns/bars', filter: '', asOf: 100, turns: 2, rev: '' };
  const fp = c.zuHudFingerprint('recent', base);
  assert.equal(fp, c.zuHudFingerprint('recent', Object.assign({}, base)), '同输入同指纹');
  assert.notEqual(fp, c.zuHudFingerprint('recent', Object.assign({}, base, { turns: 't9,t2' })), '轮池成员 id 集变了：指纹变');
  for (const patch of [{ gen: 4 }, { sid: 's2' }, { gran: 'turns/trend' }, { filter: 'p\x1fA' }, { asOf: 101 }, { turns: 3 }, { rev: '9:1' }]) {
    assert.notEqual(fp, c.zuHudFingerprint('recent', Object.assign({}, base, patch)), JSON.stringify(patch));
  }
  assert.notEqual(fp, c.zuHudFingerprint('7d', base), '档位不同');
});

/* ---------- V4.6 紧凑化：模型名智能中间省略（纯函数，量宽由调用方给） ---------- */
const mono = n => t => t.length * n;   // 等宽量尺：每字符 n px
test('V4.6 模型名智能中间省略：优先完整；放不下留家族＋最长后缀；都放不下才按字符收缩；同输入同结果、缓存有界', () => {
  const c = makeCtx();
  const fitAt = (text, chars) => c.zuHudFitName(mono(7), text, chars * 7);
  assert.equal(fitAt('GLM-5.3-FlashX', 14), 'GLM-5.3-FlashX', '放得下就完整显示');
  assert.equal(fitAt('GLM-5.3-FlashX', 10), 'GLM…FlashX', '家族＋后缀（后缀里的分隔符原样保留）');
  assert.equal(fitAt('deepseek-v4.1-flash', 14), 'deepseek…flash');
  assert.equal(fitAt('deepseek-v4.1-flash', 11), 'deeps…flash', '再窄：末词整词保留，家族按字符收缩');
  assert.equal(fitAt('kimi-k3.1-pro-high', 13), 'kimi…pro-high', '保住的词数打平取只留首词的家族');
  assert.equal(fitAt('kimi-k3.1-pro-high', 11), 'kimi…high', '再窄就只留末词');
  assert.equal(c.zuHudFitName(mono(7), 'kimi-k3.1-pro-high', 7 * 7).length, 7, '刚好占满可用宽度、不越界');
  assert.ok(fitAt('kimi-k3.1-pro-high', 7).length <= 7 && fitAt('kimi-k3.1-pro-high', 7).endsWith('high'), '末词整词保留、家族按字符收缩');
  assert.equal(fitAt('Model-01-very-long-name-x', 12), 'Model…name-x', '带型号的家族要多占一个词：只有不挤掉后缀时才带上');
  assert.equal(fitAt('Model-01-a-b', 13), 'Model-01-a-b', '宽度够时完整显示');
  assert.equal(fitAt('Model-01-abcdefgh-x', 14), 'Model-01…x', '只留首词会丢掉型号、后缀也只能留一个词时：带型号的家族保住的词一样多而信息更关键，取它');
  assert.equal(fitAt('A', 0), '…', '宽度为 0 也只返回省略号，不出空串、不越界');
  assert.equal(fitAt('Model-Fast', 3), 'Mo…', '极窄：末词整词放不下时只留家族开头＋省略号，不越界');
  assert.ok(c.zuHudFitName(mono(7), 'Model-Fast', 3 * 7).length <= 3);
  assert.equal(c.zuHudFitName(mono(7), 'Model-Fast', 40 * 7), 'Model-Fast');
  // 缓存有界：塞过上限后表长不超过上限
  for (let i = 0; i < 1000; i++) c.zuHudFitName(mono(7), 'x'.repeat(60) + i, 20 * 7);
  assert.ok(fitAt('x'.repeat(60) + 'later', 20).length <= 20, '超出上限后仍能算（先进先出丢旧项）');
});

test('V4.6 紧凑样式：外层四档尺寸与内容区高写在浮层自定义属性上；字号 Token 只在 HUD 根上收一档；统计行定高；柱宽与节点同步收小', () => {
  const c = makeCtx();
  const h = c.zuHudCss();
  assert.ok(h.includes('.tip:has(.zu-perf-hud){--zu-hud-w:760px;--zu-hud-split-h:225px;--zu-hud-split-min:150px;'), '默认档 760×400：宽、内容区高与下限都是浮层上的自定义属性（定位函数读同一份）');
  assert.ok(h.includes('@media (min-width:1600px){.tip:has(.zu-perf-hud){--zu-hud-w:800px;--zu-hud-split-h:245px}}'), '≥1600 → 800×420');
  assert.ok(h.includes('@media (max-width:1279px){.tip:has(.zu-perf-hud){--zu-hud-w:720px;--zu-hud-split-h:205px}}'), '1024–1279 → 720×380');
  assert.ok(h.includes('@media (max-width:1023px){.tip:has(.zu-perf-hud){--zu-hud-w:680px;--zu-hud-split-h:185px}}'), '800–1023 → 680×360');
  assert.ok(h.includes('width:min(var(--zu-hud-w),calc(100vw - 24px))!important'), '留视口 24px 边距');
  assert.ok(h.includes('--zu-ui-fs-xs:max(10px,calc(var(--ui-font-size,14px) * 0.75))'), '图表标签 14px 基准下 10.5px、下限 10px：从宿主字号派生（V4.7 可读性下限）');
  assert.ok(h.indexOf('.zu-perf-hud{--zu-ui-fs-2xs') > 0, '字号 Token 只在 HUD 根上重定义');
  assert.equal(h.match(/--zu-ui-fs-xs:/g).length, 1, '每个字号 Token 只重定义一次');
  for (const tok of ['--zu-ui-fs-sm:max(10px,', '--zu-ui-fs-base:max(11px,', '--zu-ui-fs-lg:max(12px,']) assert.ok(h.includes(tok), '字号下限 ' + tok);
  assert.match(h, /--zu-ui-fs-base:max\(11px,calc\(var\(--ui-font-size,14px\) - 2px\)\)/, '正文 14px 基准下 12px、下限 11px');
  assert.ok(!/zoom:|transform:scale\(/.test(h.replace(/translateX\(-50%\)/g, '')), '不用整体缩放');
  assert.ok(h.includes('height:calc(var(--zu-ui-fs-base) * 4.86 + 7.7px)'), '统计行定高且随字号长（12px 正文时恰是 66px；各状态行高一致）');
  assert.match(h, /\.zu-hud-split\{[^}]*height:var\(--zu-hud-split-h,225px\)/, '内容区定高');
  assert.match(h, /\.zu-hud-bar\{[^}]*width:min\(20px,/, '柱宽上限 20px');
  assert.match(ui, /Math\.min\(20, w \/ Math\.max\(1, chart\.n\) \* 0\.63\)/, '标签避让里的柱宽与样式同一上限');
  assert.match(h, /\.zu-hud-rk-nm\{flex:1 1 0;min-width:0;overflow:hidden\}/, '模型名外框按列宽定（适配文本的可用宽度稳定）');
  const m = c.zuHudModel(doneInput(c, turnEnvelope([turnBlock('t1', NOW - 10000, 100, 1, [{ provider_id: 'p', model_id: 'A', n: 1 }])]), { centerAvail: true }));
  assert.ok(c.zuHudRankRowsHtml(m).includes('<span class="zu-hud-rk-nm"><span class="zu-hud-rk-name">A</span><span class="zu-hud-rk-fit" aria-hidden="true"></span></span>'), '榜单行：全名节点常驻，适配文本另放一个 aria-hidden 节点');
});

/* ---------- V4.7 紧凑化二轮：定位几何、字体缓存键、榜单级消歧、Unicode、气泡走廊 ---------- */
/* 合成几何：把 zuHudPlace 放进一个最小的「CSS 仿真」里——档位属性从 window.getComputedStyle 读，浮层高按样式同款规则算
 * （普通＝自然高；低高度＝外框＋clamp(下限, 可用高 − 外框, 本档上限)；极低＝再被限高截断），看它写下的 top 与间距。 */
function placeEnv(c, o) {
  const frame = 24, attrs = {}, vars = {}, writes = [];
  const splitH = o.splitH, splitMin = o.splitMin || 150, lowChrome = o.lowChrome;
  const needH = () => o.needH + (o.fontNeed ? (parseFloat(o.font || '12px') - 12) * o.fontNeed : 0);   // 可选：自然高随字号变（字号每比 12px 大 1px 涨 fontNeed）
  const lowOn = () => attrs['data-zu-hud-low'] === '1';
  const split = { getBoundingClientRect: () => ({ height: lowOn() ? Math.max(splitMin, Math.min(splitH, (parseFloat(vars['--zu-hud-max-h']) || 1e9) - (parseFloat(vars['--zu-hud-chrome']) || lowChrome))) : splitH }) };
  const root = { __zuHudFields: { split }, get scrollHeight() { return (lowOn() ? lowChrome - frame + split.getBoundingClientRect().height : needH() - frame); },   // 内容高＝外框（含内边距与边框）− 边框 ＋ 双栏
    getAttribute: n => (n in attrs ? attrs[n] : null), setAttribute: (n, v) => { attrs[n] = v; }, removeAttribute: n => { delete attrs[n]; } };
  const tipH = () => { if (!lowOn()) return needH(); const h = lowChrome + split.getBoundingClientRect().height; return Math.min(h, parseFloat(vars['--zu-hud-max-h']) || 1e9); };
  const tip = { style: { setProperty: (k, v) => { vars[k] = v; }, getPropertyValue: k => vars[k] || '' }, querySelector: () => root, offsetWidth: o.tipW || 760,
    getBoundingClientRect: () => ({ height: tipH() }) };
  const win = { innerWidth: o.vw || 1440, innerHeight: o.vh, getComputedStyle: () => ({ getPropertyValue: n => ({ '--zu-hud-split-h': splitH + 'px', '--zu-hud-split-min': splitMin + 'px' })[n] || '', fontSize: o.font || '12px', fontFamily: o.family || 'sans',
    paddingTop: '11px', paddingBottom: '11px', borderTopWidth: '1px', borderBottomWidth: '1px' }) };
  Object.defineProperty(tip.style, 'left', { set: v => { writes.push(['left', v]); }, get: () => writes.filter(w => w[0] === 'left').slice(-1)[0]?.[1] });
  Object.defineProperty(tip.style, 'top', { set: v => { writes.push(['top', v]); }, get: () => writes.filter(w => w[0] === 'top').slice(-1)[0]?.[1] });
  const anchor = { isConnected: true, getBoundingClientRect: () => ({ top: o.cellTop, bottom: o.cellTop + (o.cellH || 20), left: o.cellLeft || 40, width: 120 }) };
  c.window = win;
  return { tip, anchor, attrs, vars, writes, root, top: () => parseFloat(tip.style.top), h: tipH, run: (align) => c.zuHudPlace(tip, anchor, align || 'center') };
}
test('V4.7 定位几何（合成几何）：普通上方／下方间距 8px；低高度档按 CSS 同一套档位算高（间距 8px、不再多留空隙）；极低高度只占锚点一侧、不盖锚点；四档上限与下限读样式；跨档与放大后缓存失效重判', () => {
  const c = makeCtx();
  // 普通上方：760 档自然高 399.6、锚点在窗口底部
  { const e = placeEnv(c, { vh: 900, splitH: 225, needH: 399.6, lowChrome: 141, cellTop: 840 }); assert.equal(e.run(), true);
    assert.equal(e.attrs['data-zu-hud-low'], '0'); assert.equal(e.attrs['data-zu-hud-min'], '0');
    assert.ok(Math.abs((e.top() + e.h()) - (840 - 8)) <= 0.6, `上方：浮层底边离锚点 8px（底 ${e.top() + e.h()}）`); }
  // 普通下方：锚点贴窗口顶部、下方放得下
  { const e = placeEnv(c, { vh: 900, splitH: 225, needH: 399.6, lowChrome: 141, cellTop: 100 }); e.run();
    assert.ok(Math.abs(e.top() - (120 + 8)) <= 0.6, `下方：浮层顶边离锚点 8px（顶 ${e.top()}）`); assert.equal(e.attrs['data-zu-hud-low'], '0'); }
  // 四档各自的低高度：上方可用＝自然高 −31 → 低高度；双栏 clamp 到本档上限以内，浮层高＝外框＋双栏，间距恒 8px
  for (const [vw, splitH, needH] of [[1920, 245, 419.6], [1440, 225, 399.6], [1024, 205, 379.6], [800, 185, 359.6]]) {
    const vh = Math.round(needH + 45), cellTop = vh - 60, e = placeEnv(c, { vw, vh, splitH, needH, lowChrome: 141, cellTop });
    e.run();
    assert.equal(e.attrs['data-zu-hud-low'], '1', `视口 ${vw}：进低高度档`); assert.equal(e.attrs['data-zu-hud-min'], '0', `视口 ${vw}：放得下低高度档，不进极低`);
    assert.ok(Math.abs((e.top() + e.h()) - (cellTop - 8)) <= 0.6, `视口 ${vw}：低高度档浮层底边离锚点 8px（底 ${e.top() + e.h()}）`);
    assert.equal(e.vars['--zu-hud-chrome'], '141px'); assert.equal(parseFloat(e.vars['--zu-hud-max-h']), cellTop - 16);
    assert.ok(e.h() < needH - 20, `视口 ${vw}：确实比自然高矮（${e.h()} < ${needH}）`);
    // 放大后回普通档（低高度态下记着的自然高按新的布局环境签名作废、重量）
    e.anchor.getBoundingClientRect = () => ({ top: cellTop + 300, bottom: cellTop + 320, left: 40, width: 120 }); c.window.innerHeight = vh + 300;
    e.run();
    assert.equal(e.attrs['data-zu-hud-low'], '0', `视口 ${vw}：放大后回普通档`); assert.ok(Math.abs((e.top() + e.h()) - (cellTop + 300 - 8)) <= 0.6, `视口 ${vw}：放大后间距仍是 8px`);
  }
  // 极低高度：上方可用放不下「外框＋下限」→ 限高就是这一侧的可用高，不盖锚点
  { const e = placeEnv(c, { vw: 760, vh: 300, splitH: 185, needH: 360, lowChrome: 141, cellTop: 244 }); e.run();
    assert.equal(e.attrs['data-zu-hud-min'], '1'); assert.equal(e.attrs['data-zu-hud-low'], '1');
    assert.equal(parseFloat(e.vars['--zu-hud-max-h']), 228, '限高＝锚点上方可用高（244 − 16）');
    assert.equal(e.h(), 228); assert.equal(e.top(), 8); assert.ok(e.top() + e.h() <= 244 - 8, '不盖锚点'); }
  // 连低高度外框都是兜备值时（首次打开）：按真实浮层高摆位，不靠估算
  { const e = placeEnv(c, { vw: 1440, vh: 440, splitH: 225, needH: 399.6, lowChrome: 150, cellTop: 380 }); e.run();
    assert.equal(e.attrs['data-zu-hud-low'], '1'); assert.ok(Math.abs((e.top() + e.h()) - (380 - 8)) <= 0.6, `外框估错也能摆准（底 ${e.top() + e.h()}）`); }
  // 幂等：同一环境连摆两次，值不变；没有 NaN
  { const e = placeEnv(c, { vw: 1440, vh: 440, splitH: 225, needH: 399.6, lowChrome: 141, cellTop: 380 }); e.run(); const t1 = e.top(), h1 = e.h(); e.run();
    assert.equal(e.top(), t1); assert.equal(e.h(), h1); assert.ok(!/NaN/.test(e.writes.map(w => w[1]).join(' '))); }
});

test('V4.7 模型名缓存键带字体签名（HUD-02）：同一名字同一宽度、换了字体量尺必须重新适配且放得下；同字体命中缓存不重量；换字号同理', () => {
  const c = makeCtx();
  const calls = { a: 0, b: 0 };
  const monoA = n => t => { calls.a++; return t.length * n; }, monoB = n => t => { calls.b++; return t.length * n; };
  const name = 'deepseek-v4.1-flash', avail = 100;
  const f1 = c.zuHudFitName(monoA(7), name, avail, 'fontA|7px');
  assert.equal(f1, 'deepseek…flash', '每字符 7px：家族＋后缀 98px 放得下'); assert.equal(f1.length * 7 <= avail, true);
  const callsA = calls.a; calls.b = 0;
  const again = c.zuHudFitName(monoA(7), name, avail, 'fontA|7px');
  assert.equal(again, f1); assert.equal(calls.a, callsA, '同字体同宽度：直接命中缓存，不再量');
  const f2 = c.zuHudFitName(monoB(9), name, avail, 'fontB|9px');
  assert.notEqual(f2, f1, '换了字体（每字符 9px）：不能沿用旧字体下的结果'); assert.equal(f2.length * 9 <= avail, true, '新结果按新字体量得进 100px');
  // 不传字体签名（旧调用方式）时不同量尺也可能撞同一个键——所以调用方必须传；这里钉住「传了就分得开」
  const f3 = c.zuHudFitName(monoB(9), name, avail, 'fontB|12px');
  assert.equal(f3.length * 9 <= avail, true);
});

test('V4.7 榜单级消歧（HUD-05）：三个只有版本号不同的模型适配后互不相同；方案只由模型集合决定（与行序无关）；都放得下时返回全名', () => {
  const c = makeCtx();
  const measure = t => Array.from(t).length * 7;   // 等宽 7px/字
  const mk = full => ({ full, el: { textContent: '', __zuHudFitDirty: false }, clip: { _c: false, classList: { contains() { return this._c; }, toggle(_, v) { this._c = v; } } } });
  const names = ['deepseek-v4.1-flash-provider-a', 'deepseek-v4.2-flash-provider-a', 'deepseek-v4.3-flash-provider-a'];
  const rows = names.map(mk), fits = c.zuHudFitApply(rows, 'f', measure, 150);
  assert.equal(new Set(Object.values(fits)).size, 3, `三个适配文本互不相同：${JSON.stringify(fits)}`);
  for (const n of names) { assert.ok(Array.from(fits[n]).length * 7 <= 150, `「${fits[n]}」放得进 150px`); assert.ok(/v4\.[123]/.test(fits[n]), `「${fits[n]}」保住了版本号`); }
  const rows2 = names.slice().reverse().map(mk), fits2 = c.zuHudFitApply(rows2, 'f', measure, 150);
  assert.equal(JSON.stringify(fits2), JSON.stringify(fits), '行序反过来（排序变了），每个模型的显示不变');
  const wide = c.zuHudFitApply(['Alpha', 'Beta'].map(mk), 'f', measure, 500);
  assert.equal(JSON.stringify(wide), JSON.stringify({ Alpha: 'Alpha', Beta: 'Beta' }), '都放得下：全名');
  // 两个只是提供商尾部不同的同名模型（Model-01 · …a／Model-01 · …b）：差异在尾部，均衡截断保住尾部
  const dup = c.zuHudFitApply(['Model-01-very-long-name-x', 'Model-01-very-long-name-y'].map(mk), 'f', measure, 12 * 7);
  assert.notEqual(dup['Model-01-very-long-name-x'], dup['Model-01-very-long-name-y'], JSON.stringify(dup));
});

test('V4.7 Unicode 安全截断（HUD-05）：中文、代理对 emoji、组合序列、超长无分隔符名字——不产生替换字符、末词保住、结果放得进', () => {
  const c = makeCtx();
  const measure = t => Array.from(t).length * 10;   // 等宽 10px/字（按字素计）
  const cases = ['星火-认知模型-超长版本号-预览版', '模型👨‍👩‍👧‍👦家庭版-preview', 'e\u0301clipse-café-model', 'a'.repeat(60) + '-flash', 'GPT-5-极速版'];
  for (const name of cases) for (const avail of [0, 5, 30, 60, 120, 400]) {
    const out = c.zuHudFitName(measure, name, avail, 'u');
    assert.ok(!/\uFFFD/.test(out), `「${name}」@${avail}：没有替换字符（${out}）`);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out), `「${name}」@${avail}：没有落单的代理项（${out}）`);
    assert.ok(Array.from(out).length * 10 <= avail || out === '\u2026', `「${name}」@${avail}：「${out}」放得进`);
    if (avail >= 5) assert.ok(out.endsWith('\u2026') || name.includes(out.slice(out.lastIndexOf('\u2026') + 1)) || out === name, `「${name}」@${avail}：后缀取自原名（${out}）`);
  }
  assert.equal(c.zuHudFitName(measure, 'GPT-5-极速版', 400, 'u'), 'GPT-5-极速版');
  assert.equal(c.zuHudFitName(measure, '星火-认知模型-超长版本号-预览版', 0, 'u'), '\u2026', '宽度为 0：只剩省略号');
});

test('V4.7 缓存有界：塞过上限后表长不超过上限，旧条目按先进先出丢', () => {
  const c = makeCtx();
  const measure = t => t.length * 7;
  for (let i = 0; i < 1000; i++) c.zuHudFitName(measure, 'x'.repeat(60) + '-v' + i, 100, 'f');
  assert.ok(Object.keys(c.ZU_HUD_FIT.map).length <= c.ZU_HUD_FIT_MAX + 1, `表长 ${Object.keys(c.ZU_HUD_FIT.map).length} ≤ ${c.ZU_HUD_FIT_MAX + 1}`);
  assert.equal(c.ZU_HUD_FIT.order.length, c.ZU_HUD_FIT_MAX);
});

test('V4.7 气泡走廊（纯逻辑）：指针在气泡矩形里→登记释放回调并挂临时跟踪；真离开气泡→逐个回调（延到当前调用栈之后，不嵌进同步）；回到绘图区→作废；气泡藏起→兑现回调；跟踪器随释放摘掉', async () => {
  const c = makeCtx();
  const tick = () => new Promise(r => setTimeout(r, 0));   // 释放回调走微任务：等它落地
  const listeners = [];
  c.document = { addEventListener: (t, fn, cap) => listeners.push([t, fn, cap]), removeEventListener: (t, fn) => { const i = listeners.findIndex(x => x[0] === t && x[1] === fn); if (i >= 0) listeners.splice(i, 1); } };
  const lensEl = { hidden: false, getBoundingClientRect: () => ({ left: 100, top: 50, right: 300, bottom: 200 }) };
  const plot = { getBoundingClientRect: () => ({ left: 100, top: 380, right: 500, bottom: 500 }) };
  c.ZU_HUD_LENS = { el: lensEl, plot, hold: null, track: null };
  const fired = [];
  assert.equal(c.zuHudLensAt(150, 100), true); assert.equal(c.zuHudLensAt(50, 100), false, '气泡外');
  assert.equal(c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100), true);
  assert.equal(c.zuHudLensHold('tip', (x, y) => fired.push(['tip', x, y]), 150, 100), true);
  assert.deepEqual(listeners.map(x => x[0] + (x[2] ? ':capture' : '')).sort(), ['mouseleave', 'mousemove:capture', 'mouseover:capture'], '只挂一组：document mousemove 跟踪＋进子文档的 mouseover 哨兵（都走捕获）＋离开窗口的 mouseleave 哨兵');
  c.zuHudLensTrack(160, 120); assert.equal(fired.length, 0, '还在气泡里：不回调');
  c.zuHudLensTrack(250, 450); await tick(); assert.deepEqual(fired, [], '回到绘图区：回调作废'); assert.equal(listeners.length, 0, '跟踪器摘掉');
  assert.equal(c.ZU_HUD_LENS.hold, null);
  c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100); c.zuHudLensHold('tip', (x, y) => fired.push(['tip', x, y]), 150, 100);
  c.zuHudLensTrack(150, 20); assert.deepEqual(fired, [], '回调不在同一步同步触发（延后）'); await tick();
  assert.deepEqual(fired, ['plot', ['tip', 150, 20]], '真离开气泡：逐个回调并带上指针坐标'); assert.equal(listeners.length, 0);
  fired.length = 0;
  // 指针底下是子文档（iframe）：不持住——父文档收不到它的 mousemove，持住了就永远等不到释放
  c.document.elementFromPoint = () => ({ tagName: 'IFRAME' });
  assert.equal(c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100), false, '气泡压在 iframe 上：不持住');
  c.document.elementFromPoint = () => ({ tagName: 'WEBVIEW' });
  assert.equal(c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100), false, '气泡压在 webview 上：同样不持住');
  assert.equal(listeners.length, 0, '不挂跟踪');
  c.document.elementFromPoint = () => ({ tagName: 'DIV' });
  // 持住期间指针进了 iframe（mouseover 的目标是 iframe）或离开了窗口（documentElement 的 mouseleave）：立刻释放
  c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100); c.zuHudLensHold('tip', (x, y) => fired.push(['tip', x, y]), 150, 100);
  const guard = listeners.find(x => x[0] === 'mouseover')[1];
  guard({ type: 'mouseover', target: { tagName: 'DIV' }, clientX: 150, clientY: 100 });
  assert.ok(c.ZU_HUD_LENS.hold, '目标不是 iframe：不放手');
  guard({ type: 'mouseover', target: { tagName: 'IFRAME' }, clientX: 150, clientY: 100 });
  assert.equal(c.ZU_HUD_LENS.hold, null, '进了 iframe：立刻释放'); assert.equal(listeners.length, 0, '哨兵与跟踪一起摘掉');
  await tick(); assert.deepEqual(fired.splice(0), ['plot', ['tip', 150, 100]], '释放回调兑现');
  c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100);
  listeners.find(x => x[0] === 'mouseleave')[1]({ type: 'mouseleave', clientX: 150, clientY: 0 });
  assert.equal(c.ZU_HUD_LENS.hold, null, '离开窗口：立刻释放'); assert.equal(listeners.length, 0);
  await tick(); assert.deepEqual(fired.splice(0), ['plot']);
  // 气泡自己挪了位（键盘换点、数据拍）：指针不动也立刻释放，回调带上最近一次已知的指针坐标
  c.zuHudLensHold('plot', () => fired.push('plot'), 150, 100); c.zuHudLensHold('tip', (x, y) => fired.push(['tip', x, y]), 150, 100);
  lensEl.getBoundingClientRect = () => ({ left: 400, top: 400, right: 600, bottom: 500 });
  c.zuHudLensMoved(); assert.equal(c.ZU_HUD_LENS.hold, null, '气泡挪走：立刻释放'); assert.equal(listeners.length, 0);
  await tick(); assert.deepEqual(fired.splice(0), ['plot', ['tip', 150, 100]], '回调带上最近一次已知的指针坐标');
  lensEl.getBoundingClientRect = () => ({ left: 100, top: 50, right: 300, bottom: 200 });
  // 气泡藏起（不是指针触发的释放）：回调同样拿到指针坐标，浮层照常走离开宽限
  c.zuHudLensHold('tip', (x, y) => fired.push(['tip', x, y]), 150, 100); c.zuHudLensTrack(160, 120); c.zuHudLensHide(); await tick();
  assert.deepEqual(fired.splice(0), [['tip', 160, 120]], '藏起时的释放回调带最近一次跟踪到的坐标');
  assert.equal(lensEl.hidden, true);
  lensEl.hidden = false;
  c.zuHudLensHold('plot', () => fired.push('hide'), 150, 100); c.zuHudLensHide(); await tick();
  assert.equal(fired.slice(-1)[0], 'hide', '气泡藏起：持住的回调兑现'); assert.equal(lensEl.hidden, true); assert.equal(listeners.length, 0);
  assert.equal(c.zuHudLensHold('plot', () => {}, 150, 100), false, '气泡已藏：不再持住');
});

test('V4.7 定位首拍不靠估算（合成几何）：还没量过低高度外框时按估算判档，落盘后立刻按真实外框重判——估大了不白进极低档，估小了不会把放不下的硬塞进低高度档', () => {
  const c = makeCtx();
  // 真实外框只有 120（估算 139.6＋150＝289.6 > 275 会误判成极低档）：应按真值判成低高度档
  { const e = placeEnv(c, { vh: 320, splitH: 225, needH: 399.6, lowChrome: 120, cellTop: 291 }); e.run();   // avail＝291 − 16＝275
    assert.equal(e.attrs['data-zu-hud-low'], '1'); assert.equal(e.attrs['data-zu-hud-min'], '0', '120＋150＝270 ≤ 275：低高度档，不是极低');
    assert.equal(e.vars['--zu-hud-chrome'], '120px', '样式里的外框换成量到的值'); assert.ok(Math.abs((e.top() + e.h()) - (291 - 8)) <= 0.6, '间距 8px'); }
  // 真实外框 160（估算 139.6＋150＝289.6 ≤ 300 会误判成低高度档）：应按真值判成极低档
  { const e = placeEnv(c, { vh: 345, splitH: 225, needH: 399.6, lowChrome: 160, cellTop: 316 }); e.run();   // avail＝300
    assert.equal(e.attrs['data-zu-hud-min'], '1', '160＋150＝310 > 300：极低档'); assert.equal(e.h(), 300, '限高＝可用高'); assert.ok(e.top() + e.h() <= 316 - 8, '不盖锚点'); }
});

test('V4.7 低高度外框缓存随布局环境失效：改字号后重新进低高度档，首拍不沿用旧字号下量到的外框高——先按估算判、落盘后按真值重判', () => {
  const c = makeCtx();
  const e = placeEnv(c, { vh: 420, splitH: 225, needH: 399.6, lowChrome: 120, cellTop: 391 });   // 可用高 375：放不下 399.6、放得下 120＋150 → 低高度档，外框量到 120
  e.run();
  assert.equal(e.attrs['data-zu-hud-low'], '1'); assert.equal(e.tip.__zuHudLowChrome, 120);
  c.zuHudPlace(e.tip, { isConnected: true, getBoundingClientRect: () => ({ top: 700, bottom: 720, left: 40, width: 120 }) }, 'center');   // 窗口放大：回普通档（量测值留着不重量）
  assert.equal(e.attrs['data-zu-hud-low'], '0');
  let chrome = 160;   // 改字号后外框的真值
  const split = e.root.__zuHudFields.split, gcs = c.window.getComputedStyle;
  Object.defineProperty(e.root, 'scrollHeight', { get: () => (e.attrs['data-zu-hud-low'] === '1' ? chrome - 24 + split.getBoundingClientRect().height : 399.6 - 24) });
  c.window.getComputedStyle = () => Object.assign(gcs(), { fontSize: '16px' });
  c.window.innerHeight = 345;
  c.zuHudPlace(e.tip, { isConnected: true, getBoundingClientRect: () => ({ top: 316, bottom: 336, left: 40, width: 120 }) }, 'center');   // 可用高 300：旧值 120＋150 ≤ 300 会判成低高度档，真值 160＋150 > 300 该是极低档
  assert.equal(e.tip.__zuHudLowChrome, 160, '按新字号重量外框');
  assert.equal(e.attrs['data-zu-hud-min'], '1', '不沿用旧字号下的外框高：按真值判成极低档');
});

test('V4.7 收起清档位：zuHudUnplace 把低高度／极低档属性置回 0（极低档靠样式表的 display:flex!important 撑起纵向 flex，压得过内联 display:none——属性残留浮层就收不掉）', () => {
  const c = makeCtx();
  const attrs = { 'data-zu-hud-low': '1', 'data-zu-hud-min': '1' }, root = { getAttribute: k => attrs[k], setAttribute: (k, v) => { attrs[k] = v; } };
  const vars = { '--zu-hud-max-h': '263px', '--zu-hud-chrome': '141px' };
  const tip = { style: { removeProperty: k => { delete vars[k]; } }, querySelector: () => root, __zuHudNeedH: 400, __zuHudLowChrome: 141, __zuHudLowChromeSig: 'x', __zuHudNeedSig: 'x' };
  c.zuHudUnplace(tip);
  assert.equal(attrs['data-zu-hud-min'], '0', '极低档属性清掉'); assert.equal(attrs['data-zu-hud-low'], '0', '低高度档属性清掉');
  assert.equal(vars['--zu-hud-max-h'], undefined, '限高清掉'); assert.equal(tip.__zuHudLowChrome, 0, '外框量测值清掉');
  assert.equal(tip.__zuHudNeedH, 0, '自然高清掉'); assert.equal(tip.__zuHudNeedSig, '', '自然高签名清掉'); assert.equal(tip.__zuHudLowChromeSig, '', '外框签名清掉');
  const bare = { style: { removeProperty: () => {} }, querySelector: () => null };
  assert.equal(c.zuHudUnplace(bare), undefined, '浮层里没有 HUD：不抛');
  assert.equal(c.zuHudUnplace(null), undefined, '空值不抛');
});

test('V4.7 榜单整表查重（HUD-05）：均衡截断退回来的文本撞上别行时后来者让位——同一张表里的适配文本互不相同，且都放得进', () => {
  const c = makeCtx();
  const rows = ['xx-yy-1', 'xx-zz-1', 'xx-1'].map(full => ({ el: { textContent: full }, full, clip: null }));   // 前两个放不下、差异段也放不下（各自退回同一条「xx…-1」）；第三个放得下
  const fits = c.zuHudFitApply(rows, 'k', t => t.length, 5);
  const texts = Object.keys(fits).map(k => fits[k]);
  assert.equal(new Set(texts).size, texts.length, `互不相同：${texts.join(' | ')}`);
  assert.equal(fits['xx-1'], 'xx-1', '放得下的保持全名');
  for (const r of rows.slice(0, 2)) { assert.equal(r.el.textContent, fits[r.full], '写进节点的是方案文本'); assert.ok(r.el.textContent.length <= 5 && r.el.textContent !== r.full, `${r.full}：${r.el.textContent} 放得进且是截短形态`); }
});

test('V4.7 量过低高度外框之后再缩窗：放不下「外框＋双栏下限」时进极低档（判档条件不能只在首拍重判里生效）', () => {
  const c = makeCtx();
  const e = placeEnv(c, { vh: 440, splitH: 225, needH: 399.6, lowChrome: 141, cellTop: 380 });   // 可用高 364：低高度档，外框量到 141
  e.run();
  assert.equal(e.attrs['data-zu-hud-low'], '1'); assert.equal(e.attrs['data-zu-hud-min'], '0'); assert.ok(e.tip.__zuHudLowChrome > 0, '前提：外框已量');
  c.window.innerHeight = 300; e.anchor.getBoundingClientRect = () => ({ top: 244, bottom: 264, left: 40, width: 120 }); e.run();   // 可用高 228 < 141＋150
  assert.equal(e.attrs['data-zu-hud-min'], '1', '外框已量后缩窗：进极低档 ' + JSON.stringify(e.attrs)); assert.equal(e.h(), 228, '限高＝这一侧的可用高');
  assert.ok(e.top() + e.h() <= 244 - 8, '不盖锚点');
});

test('V4.7 低高度态下只改字号或字族：自然高缓存作废、重新判档（内容变矮放得下就回普通档）', () => {
  const c = makeCtx();
  const o = { vh: 440, splitH: 225, needH: 399.6, lowChrome: 141, cellTop: 380, font: '14px', fontNeed: 20 };   // 14px 时自然高 439.6，可用高 364
  const e = placeEnv(c, o); e.run();
  assert.equal(e.attrs['data-zu-hud-low'], '1', '大字号放不下：低高度档 ' + JSON.stringify(e.attrs));
  o.font = '9px'; e.run();   // 自然高 339.6 ≤ 364
  assert.equal(e.attrs['data-zu-hud-low'], '0', '字号变小后放得下：回普通档 ' + JSON.stringify(e.attrs)); assert.ok(Math.abs(e.tip.__zuHudNeedH - 339.6) < 0.01, '自然高按新字号重量 ' + e.tip.__zuHudNeedH);
  o.font = '14px'; e.run();
  assert.equal(e.attrs['data-zu-hud-low'], '1', '字号变回：再进低高度档');
  assert.equal(e.tip.__zuHudNeedSig, '760|225|14px|sans', '签名带字号与字族 ' + e.tip.__zuHudNeedSig);
  o.family = 'serif'; e.run();
  assert.equal(e.tip.__zuHudNeedSig, '760|225|14px|serif', '只换字族：签名也变 ' + e.tip.__zuHudNeedSig);
});

test('V4.7 消歧的边界：恰好两个撞车的模型也消歧；不撞车的名字保留基础适配（混在撞车组旁也不动）；没有差异段返回 null', () => {
  const c = makeCtx();
  const measure = t => Array.from(t).length * 7;
  const mk = full => ({ full, el: { textContent: '', __zuHudFitDirty: false }, clip: { _c: false, classList: { contains() { return this._c; }, toggle(_, v) { this._c = v; } } } });
  const two = c.zuHudFitApply(['deepseek-v4.1-flash', 'deepseek-v4.2-flash'].map(mk), 'f', measure, 100);
  assert.equal(new Set(Object.values(two)).size, 2, `恰好两个撞车：适配文本不同 ${JSON.stringify(two)}`);
  const one = c.zuHudFitApply(['deepseek-v4.1-flash'].map(mk), 'f', measure, 100);
  assert.equal(one['deepseek-v4.1-flash'], 'deepseek…flash', '不撞车的名字保留基础适配 ' + JSON.stringify(one));
  const mixed = c.zuHudFitApply(['deepseek-v4.1-flash', 'deepseek-v4.2-flash', 'kimi-k2-thinking'].map(mk), 'f', measure, 100);
  assert.equal(mixed['kimi-k2-thinking'], 'kimi…thinking', '撞车组旁的不撞车名字也不动 ' + JSON.stringify(mixed)); assert.equal(new Set(Object.values(mixed)).size, 3);
  assert.equal(c.zuHudFitDistinct(measure, 'a-b-c', ['a-b-c-d'], 100, 'f'), null, '对方是自己的加长版、没有差异段：null');
});

test('V4.7 读取纪律第一级缓存（HUD-07）：榜单签名、字体、布局环境都没变时 zuHudFitNames 整段跳过——不读行宽、不量字；布局环境变了重新定方案；行集合签名没变的筛选态复用记住的方案；行集合变了重新定', () => {
  const c = makeCtx(); let cw = 0, mt = 0;
  const ctx = { font: '', letterSpacing: '0px', measureText: t => { mt++; return { width: Array.from(t).length * 7 }; } };
  c.document = { createElement: () => ({ getContext: () => ctx }) };
  c.getComputedStyle = () => ({ fontSize: '12px', fontFamily: 'sans', fontStyle: 'normal', letterSpacing: '0px' });
  const row = full => { const nameEl = { textContent: full }, fitEl = { textContent: '', __zuHudFitDirty: false }; const nm = { querySelector: s => (s === '.zu-hud-rk-name' ? nameEl : fitEl), classList: { contains: () => false, toggle() {} } }; Object.defineProperty(nm, 'clientWidth', { get() { cw++; return 100.5; } }); return { nm, fitEl, full }; };   // 可用宽＝100.5−0.5＝100
  const A = row('deepseek-v4.1-flash'), B = row('deepseek-v4.2-flash');   // 两个撞车的名字：各自带版本号才区分得开，且适配文本不同于各自的基础适配
  let rowsNow = [A, B];
  const list = { querySelector: () => A.nm.querySelector('.zu-hud-rk-name'), querySelectorAll: () => rowsNow.map(r => r.nm) };
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  assert.ok(mt > 0 && A.fitEl.textContent && A.fitEl.textContent !== A.full && B.fitEl.textContent !== A.fitEl.textContent, '首次调用真的量了、落了截短文本且互不相同 ' + JSON.stringify([A.fitEl.textContent, B.fitEl.textContent]));
  const c0 = cw, m0 = mt, tA = A.fitEl.textContent, tB = B.fitEl.textContent;
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  assert.equal(cw, c0, '同签名第二次调用不读行宽'); assert.equal(mt, m0, '不重量'); assert.equal(A.fitEl.textContent, tA, '显示不变');
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env2');   // 布局环境（跨断点）变了：重读宽度、重新定方案
  assert.ok(cw > c0, '布局环境变了就重新读宽度 ' + (cw - c0));
  const plan1 = list.__zuHudFitPlan; assert.ok(plan1 && plan1.width === 100.5 && plan1.fits[A.full] === tA, '重新定过方案并记住');
  rowsNow = [A];   // 行集合签名没变的筛选态（例如图表筛选、搜索命中全部行）：复用记住的方案——A 的显示不因为复用而变
  c.zuHudFitNames(list, 'sigF', 'set1', true, 'env2');
  assert.notEqual(tA, 'deepseek…flash', '前提：A 记住的方案不是它的基础适配（只剩它一行、重新定方案时才会退回基础适配）');
  assert.equal(A.fitEl.textContent, tA, `筛选态复用记住的方案：A 仍显示「${tA}」（实际「${A.fitEl.textContent}」）`); assert.strictEqual(list.__zuHudFitPlan, plan1, '筛选态不重新定方案');
  rowsNow = [A, B];
  c.zuHudFitNames(list, 'sig3', 'set2', false, 'env2');   // 模型集合变了：重新定方案
  assert.notStrictEqual(list.__zuHudFitPlan, plan1, '模型集合变了就重新定方案');
});

test('V4.7 图例 chip 整行消歧（HUD-05）：同家族多版本放不下时不出现两枚同文 chip——与榜单同一套适配，每枚都放得进', () => {
  const c = makeCtx();
  const ctx = { font: '', letterSpacing: '0px', measureText: t => ({ width: Array.from(t).length * 12 }) };
  c.document = { createElement: () => ({ getContext: () => ctx }) };
  c.getComputedStyle = () => ({ fontSize: '12px', fontFamily: 'sans', fontStyle: 'normal', letterSpacing: '0px' });
  /* 色点与内边距的占位（chrome）按 chip 与文字两处 clientWidth 之差算，桩里都给 0 */
  const mkChip = full => { const sp = { textContent: full, clientWidth: 0 }; return { clientWidth: 0, querySelector: s => (s === 'span' ? sp : null), sp }; };
  const chips = ['deepseek-v4.1-flash', 'deepseek-v4.2-flash'].map(mkChip);
  let rw = 0;
  const row = { querySelector: s => (s === '.zu-hud-chip span' ? chips[0].sp : null), querySelectorAll: s => (s === '.zu-hud-chip' ? chips : []) };
  Object.defineProperty(row, 'clientWidth', { get() { rw++; return 600; } });
  c.zuHudFitChips(row, 'sig1', 'env1');   // 可用宽＝min(230, 600×32%)−0.5＝191.5 → 每枚最多 15 个字符
  const texts = chips.map(x => x.sp.textContent);
  assert.equal(new Set(texts).size, 2, `两枚 chip 文本不同：${texts.join('｜')}`);
  for (const x of chips) { assert.notEqual(x.sp.textContent, 'deepseek…flash', '不再是各管各的基础适配'); assert.ok(Array.from(x.sp.textContent).length <= 15 && x.sp.textContent !== x.sp.__zuHudFull, `「${x.sp.textContent}」放得进且带省略`); }
  const rw0 = rw; c.zuHudFitChips(row, 'sig1', 'env1'); assert.equal(rw, rw0, '同签名：整段跳过，不读行宽');
  c.zuHudFitChips(row, 'sig1', 'env2'); assert.equal(rw, rw0 + 1, '布局环境（跨断点）变了：重新读宽度、重新适配');
});

test('V4.7 zuHudAria：值没变不写属性（每拍的属性同步不制造无谓的 DOM 写）', () => {
  const c = makeCtx(); let writes = 0;
  c.zuHudAria({ getAttribute: () => 'x', setAttribute: () => { writes++; } }, 'a', 'x'); assert.equal(writes, 0, '值没变不写');
  const el = { attrs: {}, getAttribute: k => el.attrs[k], setAttribute: (k, v) => { el.attrs[k] = v; } };
  c.zuHudAria(el, 'a', '1'); assert.equal(el.attrs.a, '1'); c.zuHudAria(el, 'a', '0'); assert.equal(el.attrs.a, '0', '值变了就写');
  c.zuHudAria(null, 'a', '1');
});

/* ---------- v874 量尺字体状态一致性（HUD-FONT-01～05）：共享 canvas 的字体激活签名、字体签名完整性、降级路径、宽度量化 ---------- */
/* 模拟 canvas：宽度按「此刻 ctx.font 的字号／字重／字族」与 ctx.letterSpacing 现算——量尺用错字体、字距没恢复，数字立刻不对。
 * 每字符宽＝字号×字族系数×字重系数；fonts[字族]＝字族系数（数字与其它同宽给一个数；{ d, o } 分开给，d 可按数字字符给系数的函数），缺省 1；
 * 字重系数＝1＋(字重−400)÷2000。
 * 记录：建了几块 canvas、取了几次 context、ctx.font／letterSpacing 各被赋值几次、每次量宽时的文本与当时的字体。 */
function fakeCanvas(c, o = {}) {
  const log = { created: 0, got: 0, fontSets: 0, lsSets: 0, texts: [], fontAt: [] };
  const widths = o.fonts || {};
  let font = '10px sans-serif', ls = '0px';
  const ctx = {
    measureText(t) {
      log.texts.push(t); log.fontAt.push(this.font);
      const m = /(\S+) (\d+(?:\.\d+)?)px (.+)$/.exec(this.font) || [], px = +m[2] || 10, wt = +m[1] || 400, fam = m[3] || 'sans-serif';
      const w = widths[fam] || 1, dw = typeof w === 'number' ? w : w.d, ow = typeof w === 'number' ? w : w.o, k = px * (1 + (wt - 400) / 2000), lsNow = parseFloat(this.letterSpacing) || 0;
      let out = 0; for (const ch of String(t)) out += (ch >= '0' && ch <= '9' ? (typeof dw === 'function' ? dw(ch) : dw) : ow) * k;
      return { width: out + lsNow * Array.from(String(t)).length };
    },
  };
  Object.defineProperty(ctx, 'font', { configurable: true, get: () => font, set: v => { log.fontSets++; if (o.failFont && o.failFont(v)) throw new Error('font rejected'); if (!(o.ignoreFont && o.ignoreFont(v, log.fontSets))) font = v; } });
  if (!o.noLs) Object.defineProperty(ctx, 'letterSpacing', { configurable: true, get: () => ls, set: v => { log.lsSets++; if (!(o.ignoreLs && o.ignoreLs(v))) ls = v; } });
  c.document = { createElement: () => { log.created++; if (o.noCreate) throw new Error('no canvas'); return { getContext: () => { log.got++; return o.getContext ? o.getContext(log) : ctx; } }; } };
  return { ctx, log, o, digitInits: () => log.texts.filter(t => t === '0').length };
}
const mkFont = (px, o = {}) => {   // 与 zuHudFitFont 同形的字体签名
  const weight = o.weight || 400, fam = o.fam || 'sans-serif', style = o.style || 'normal';   // 默认 400：字重系数 1，每字符宽＝字号
  return { px, letterSpacing: o.ls || '0px', css: style + ' ' + weight + ' ' + px + 'px ' + fam, key: [style, weight, px, fam, o.ls || '0px', o.epoch || 0].join('|') };
};
const styled = (c, cs) => { c.getComputedStyle = () => cs; };   // 计算样式桩：改 cs 的字段即换字体
const refWidth = (t, px, weight = 400, fam = 1) => {   // 独立参考：不经生产量尺，直接按上面的字宽定义算
  const k = px * (1 + (weight - 400) / 2000); let out = 0; for (const ch of t) out += (typeof fam === 'number' ? fam : ch >= '0' && ch <= '9' ? fam.d : fam.o) * k; return out;
};

test('v874 量尺字体状态（HUD-FONT-01／TEST-01、02）：A(12px)→B(16px)→A——缓存命中后再拿到的仍是同一个量尺、同一块 canvas，且按 A 的字体量', () => {
  const c = makeCtx(), cv = fakeCanvas(c), A = mkFont(12), B = mkFont(16);
  const a1 = c.zuHudFitMeasurer(A);
  assert.equal(a1('abcd'), 48, '字体 A 首次：12×4');
  assert.equal(c.zuHudFitMeasurer(B)('abcd'), 64, '字体 B：16×4');
  const a2 = c.zuHudFitMeasurer(A);
  assert.strictEqual(a2, a1, '再次取 A：命中量尺缓存，拿到同一个函数');
  assert.equal(a2('abcd'), 48, '再次用 A：仍是 12×4（不是上一个字体 B 留在 context 里的 16px）');
  assert.equal(a1('abcd'), 48, '早先拿到的旧量尺同样正确');
  assert.equal(cv.log.created, 1, '全程只有一块 canvas'); assert.equal(cv.log.got, 1, '只取过一次 context');
});

test('v874 量尺字体状态（HUD-FONT-01／TEST-03）：先拿齐三套量尺再任意交叉调用——每一次都按自己的字体量', () => {
  const c = makeCtx(), cv = fakeCanvas(c), a = mkFont(10), b = mkFont(14), d = mkFont(18);
  const ma = c.zuHudFitMeasurer(a), mb = c.zuHudFitMeasurer(b), md = c.zuHudFitMeasurer(d), T = 'GLM-5.3-FlashX', n = T.length;
  assert.deepEqual([ma(T), mb(T), ma(T), md(T), mb(T), md(T), ma(T)], [10, 14, 10, 18, 14, 18, 10].map(px => px * n));
  assert.deepEqual([mb(T), ma(T), md(T), ma(T)], [14, 10, 18, 10].map(px => px * n));
  assert.equal(cv.log.created, 1, '还是那一块 canvas');
});

test('v874 字体签名完整性（HUD-FONT-02／TEST-04）：字重取元素的真实计算值，不拿调用方的兜底字重量——400／500／600／700 各成一套量尺、交叉量各自正确', () => {
  const c = makeCtx(), cv = fakeCanvas(c), cs = { fontSize: '12px', fontFamily: 'sans-serif', fontStyle: 'normal', letterSpacing: 'normal', fontWeight: '400' };
  styled(c, cs);
  const fonts = [400, 500, 600, 700].map(w => { cs.fontWeight = String(w); return c.zuHudFitFont({}, 500); });   // 调用方照旧传 500 兜底
  assert.equal(new Set(fonts.map(f => f.key)).size, 4, `四个字重是四套签名：${fonts.map(f => f.key).join(' ／ ')}`);
  for (const f of fonts) assert.equal(f.css, 'normal ' + f.key.split('|')[1] + ' 12px sans-serif', `量尺用的字重＝元素的真实字重（${f.css}）`);
  const ms = fonts.map(f => c.zuHudFitMeasurer(f)), want = w => refWidth('abcd', 12, w);   // 12px：48×字重系数
  assert.deepEqual([0, 1, 0, 2, 3, 2, 1, 3, 0].map(i => ms[i]('abcd')), [0, 1, 0, 2, 3, 2, 1, 3, 0].map(i => want([400, 500, 600, 700][i])));
  assert.equal(c.zuHudFitFont({}, 500).key, fonts[3].key, '同签名再取命中同一套量尺');
  // 样式也进签名：斜体另成一套
  cs.fontStyle = 'italic'; assert.notEqual(c.zuHudFitFont({}, 500).key, fonts[3].key, '字体样式变了键就变');
});

test('v874 字距（HUD-FONT-01／TEST-05）：0→1→0、0.5→−0.5→0.5 都恢复到位；normal 当 0px 落到 context；引擎没有 letterSpacing 时不建属性也不抛', () => {
  const c = makeCtx(), cv = fakeCanvas(c), cs = { fontSize: '10px', fontFamily: 'sans-serif', fontStyle: 'normal', fontWeight: '500', letterSpacing: '0px' };   // 10px／500：每字符 10.5
  styled(c, cs);
  const f = v => { cs.letterSpacing = v; return c.zuHudFitFont({}, 500); };
  const m0 = c.zuHudFitMeasurer(f('0px')), m1 = c.zuHudFitMeasurer(f('1px')), mp = c.zuHudFitMeasurer(f('0.5px')), mn = c.zuHudFitMeasurer(f('-0.5px'));
  assert.deepEqual([m0('abcd'), m1('abcd'), m0('abcd')], [42, 46, 42], '0 → 1 → 0：最后回到 0px');
  assert.equal(cv.ctx.letterSpacing, '0px', 'context 里的字距确实回到了 0px');
  assert.deepEqual([mp('abcd'), mn('abcd'), mp('abcd')], [44, 40, 44], '0.5 → −0.5 → 0.5');
  assert.equal(cv.ctx.letterSpacing, '0.5px');
  assert.deepEqual([...new Set([f('0px').key, f('1px').key, f('0.5px').key, f('-0.5px').key, f('normal').key, f('').key])].map(k => k.split('|')[4]).sort(), ['-0.5px', '0.5px', '0px', '1px'], '四套字距签名（normal 与空串都当 0px，与 0px 同键）');
  const mn2 = c.zuHudFitMeasurer(f('normal'));
  assert.deepEqual([m1('abcd'), mn2('abcd'), m1('abcd')], [46, 42, 46], '1 → normal → 1：normal 落到 context 的是 0px（Chromium 对 letterSpacing="normal" 静默忽略，不归一就带着上一套字距）');
  assert.equal(cv.ctx.letterSpacing, '1px');
  // 引擎不支持 letterSpacing：不建属性、不抛，量宽照常
  const c2 = makeCtx(), cv2 = fakeCanvas(c2, { noLs: true }), A = mkFont(12), B = mkFont(16);
  const a = c2.zuHudFitMeasurer(A); assert.equal(c2.zuHudFitMeasurer(B)('abcd'), 64); assert.equal(a('abcd'), 48);
  assert.equal('letterSpacing' in cv2.ctx, false, '没有给 context 凭空造出 letterSpacing 属性');
});

test('v874 字族（HUD-FONT-02／TEST-06）：同一串名字换字族各按各的量，交叉后不串', () => {
  const specs = { 'system-ui': 1, 'sans-serif': 1.1, monospace: 1.6, 'PingFang SC': 1.7, 'Microsoft YaHei': 1.5 };
  const c = makeCtx(), cv = fakeCanvas(c, { fonts: specs }), cs = { fontSize: '12px', fontFamily: 'sans-serif', fontStyle: 'normal', fontWeight: '500', letterSpacing: 'normal' };
  styled(c, cs);
  const fams = Object.keys(specs), fonts = fams.map(x => { cs.fontFamily = x; return c.zuHudFitFont({}, 500); }), ms = fonts.map(f => c.zuHudFitMeasurer(f));
  assert.equal(new Set(fonts.map(f => f.key)).size, fams.length, '五个字族五套签名');
  const T = 'GLM-5.3-FlashX', order = [0, 1, 2, 3, 4, 0, 2, 4, 1, 3, 0, 4, 0];
  assert.deepEqual(order.map(i => ms[i](T)), order.map(i => refWidth(T, 12, 500, specs[fams[i]])));
  assert.equal(cv.log.created, 1);
});

test('v874 等宽数字补偿（HUD-FONT-01／TEST-07）：数字步进跟着量尺的字体走，不跨字体复用', () => {
  const specs = { Alpha: { d: 0.6, o: 0.7 }, Beta: { d: 0.9, o: 0.5 }, Gamma: { d: 1.1, o: 0.5 }, Delta: { d: n => (n === '1' ? 0.4 : 1), o: 0.7 }, Epsilon: { d: n => (n === '9' ? 0.4 : 1), o: 0.7 } };   // 10px 下：数字／其它字符各宽 6·7／9·5／11·5／（1 → 4，其余 10）·7／（9 → 4，其余 10）·7
  const c = makeCtx(), cv = fakeCanvas(c, { fonts: specs }), cs = { fontSize: '10px', fontFamily: 'Alpha', fontStyle: 'normal', fontWeight: '400', letterSpacing: 'normal' };
  styled(c, cs);
  const fonts = Object.keys(specs).map(x => { cs.fontFamily = x; return c.zuHudFitFont({}, 500); }), [mA, mB, mC, mD, mE] = fonts.map(f => c.zuHudFitMeasurer(f));
  /* 期望：每个数字按该字体「最宽的数字」补差（DOM 是 tabular-nums），其它字符按原宽 */
  const exp = (t, s) => { let w = 0; for (const ch of t) { if (ch >= '0' && ch <= '9') { let mx = 0; for (let d = 0; d < 10; d++) mx = Math.max(mx, typeof s.d === 'function' ? s.d(String(d)) : s.d); w += mx * 10; } else w += s.o * 10; } return w; };
  const names = ['Model-111111', 'Model-888888', 'Model-101010', 'GLM-5.3-FlashX', 'GLM-5.4', 'deepseek-v4.1-flash', 'MiniMax-M4', 'kimi-k3.1-pro-high', 'Model-01', 'Model-11', 'Model-88', 'Model-99', 'Model-999', 'Model-999999'];
  for (const [m, fam] of [[mA, 'Alpha'], [mB, 'Beta'], [mC, 'Gamma'], [mD, 'Delta'], [mE, 'Epsilon']]) for (const n of names) assert.equal(m(n), exp(n, specs[fam]), `${fam} × ${n}`);
  // 两套字体交替量同一个带版本号的名字：各自的数字步进各归各
  assert.deepEqual([mA('Model-11'), mB('Model-11'), mC('Model-11'), mD('Model-11'), mA('Model-11'), mB('Model-11')], [54, 48, 52, 62, 54, 48]);
  assert.equal(mD('Model-88'), 62, 'Delta：数字 1 与 8 在 DOM 里同宽，量尺补到一致');
  assert.equal(mE('Model-99'), 62, 'Epsilon：只有 9 窄——0–9 每个数字都量到、9 也补到最宽（漏量 9 或不给 9 补差都会量成 50）');
  assert.equal(cv.digitInits(), 5, '五套字体各量过一次数字步进，交叉调用不重量');
});

test('v874 量尺缓存淘汰（TEST-08）：8／9／20／100 套字体——表长不超上限、淘汰后能重建、全程只有一块 canvas，早先拿到的量尺照常正确', () => {
  for (const n of [8, 9, 20, 100]) {
    const c = makeCtx(), cv = fakeCanvas(c), fs = Array.from({ length: n }, (_, i) => mkFont(12 + i)), ms = fs.map(f => c.zuHudFitMeasurer(f));
    assert.equal(Object.keys(c.ZU_HUD_FIT.fonts).length, Math.min(n, 8), `${n} 套字体：量尺表长 ${Object.keys(c.ZU_HUD_FIT.fonts).length}`);
    for (let i = 0; i < n; i++) assert.equal(ms[i]('abcd'), 4 * (12 + i), `${n} 套：第 ${i} 套（已不在表里）再量仍正确`);
    const again = c.zuHudFitMeasurer(fs[0]);
    if (n > 8) assert.notStrictEqual(again, ms[0], `${n} 套：最早的一套被淘汰后重新建立`);
    assert.equal(again('abcd'), 48, `${n} 套：淘汰后重建的量尺正确`);
    assert.equal(c.zuHudFitMeasurer(fs[n - 1])('abcd'), 4 * (11 + n), `${n} 套：最后一套仍可取`);
    assert.equal(cv.log.created, 1, `${n} 套：没有为哪套字体另建 canvas`); assert.equal(cv.log.got, 1);
  }
});

test('v874 字体资源变化（HUD-FONT-01／TEST-09）：zuHudFontsChanged 推进纪元——量尺、适配结果、激活签名一并作废；旧量尺再被用到时按新纪元的字体重量数字步进', () => {
  const specs = { Custom: { d: 0.6, o: 0.7 } };   // 10px 下数字 6、其它 7；到位后都是 9
  const c = makeCtx(), cv = fakeCanvas(c, { fonts: specs }), cs = { fontSize: '10px', fontFamily: 'Custom', fontStyle: 'normal', fontWeight: '400', letterSpacing: 'normal' };
  styled(c, cs);
  const A = c.zuHudFitFont({}, 500), mA = c.zuHudFitMeasurer(A), NAME = 'deepseek-v4.1-flash-provider-x';
  assert.equal(mA('Model-1'), 48, '字体资源到位前：按当时的字宽（6×7＋6）');
  const before = c.zuHudFitName(mA, NAME, 60, A.key);
  assert.equal(before, 'deepse…x', '前提：旧字宽下的适配结果（8 字符×7＝56）');
  specs.Custom = { d: n => (n === '1' ? 0.4 : 0.9), o: 0.9 };              // 字体资源到位：同一字族名字变宽了，且只有「1」窄——数字步进按哪套字体量，从结果分得出（按别人的字体量会得到 58）
  c.zuHudFontsChanged();
  assert.equal(c.ZU_HUD_FIT.epoch, 1, '纪元推进');
  assert.equal(Object.keys(c.ZU_HUD_FIT.fonts).length, 0, '量尺作废'); assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 0, '适配结果作废');
  assert.equal(c.ZU_HUD_FIT.act, null, '当前激活签名作废');
  const A2 = c.zuHudFitFont({}, 500);
  assert.notEqual(A2.key, A.key, '同一元素的字体签名换了纪元');
  const mA2 = c.zuHudFitMeasurer(A2);
  assert.equal(mA2('Model-1'), 63, '新量尺按新字宽量（6×9＋9）');
  assert.notStrictEqual(mA2, mA, '拿到的是新纪元的量尺');
  assert.equal(c.zuHudFitName(mA2, NAME, 60, A2.key), 'deep…x', '旧纪元的适配结果不再冒头：新结果按新字宽（9px／字符，6 字符 54px）重新算、放得进 60（退化成「…」或沿用旧纪元的 deepse…x 都会红）');
  // 旧纪元的量尺被别处攥着、在新纪元里又被调到：字体照旧激活成它自己，数字步进按新字体重量
  assert.equal(c.zuHudFitMeasurer(mkFont(20))('abcd'), 80, '先量一套别的字体，把 context 切走');
  assert.equal(mA('Model-1'), 63, '旧量尺：不沿用旧纪元的数字步进');
  assert.equal(cv.ctx.font, A.css, '旧量尺被调到时 context 激活的是它自己的字体');
  assert.equal(cv.digitInits(), 4, '数字步进：首套、新纪元那套、20px 那套、旧量尺按新纪元重量——各一次');
  mA('Model-1'); assert.equal(cv.digitInits(), 4, '旧量尺重量一次就够，不每次重量');
  // 主题换了字距／字重（不经 document.fonts）：签名直接变，不需要纪元
  cs.fontWeight = '600'; assert.notEqual(c.zuHudFitFont({}, 500).key, A2.key, '字重变了键就变');
});

test('v874 同一字体连续测量（TEST-10）：1000 次只有建档时的一次激活——不重复设字体、不重复量数字；换字体只恢复字体本身', () => {
  const c = makeCtx(), cv = fakeCanvas(c), A = mkFont(12), B = mkFont(16), m = c.zuHudFitMeasurer(A), T = 'GLM-5.3-FlashX';
  const base = { font: cv.log.fontSets, ls: cv.log.lsSets, dig: cv.digitInits() };
  assert.equal(base.dig, 1, '建档时量过一次数字步进');
  for (let i = 0; i < 1000; i++) assert.equal(m(T), 168);
  for (let i = 0; i < 1000; i++) assert.equal(c.zuHudFitMeasurer(A)('x'), 12);
  assert.equal(cv.log.fontSets, base.font, `1000＋1000 次同一字体：ctx.font 赋值停在建档时的 ${base.font} 次`);
  assert.equal(cv.log.lsSets, base.ls, 'letterSpacing 同样不再赋值'); assert.equal(cv.digitInits(), 1, '不重复量数字步进');
  assert.equal(cv.log.created, 1); assert.equal(cv.log.got, 1);
  const mb = c.zuHudFitMeasurer(B), f0 = cv.log.fontSets, d0 = cv.digitInits();
  for (let i = 0; i < 100; i++) { assert.equal(m(T), 168); assert.equal(mb(T), 224); }
  assert.ok(cv.log.fontSets - f0 >= 200 && cv.log.fontSets - f0 <= 204, `交替 200 次：每次切换只赋一次字体（实际 ${cv.log.fontSets - f0} 次）`);
  assert.equal(cv.digitInits(), d0, '切来切去不重量数字步进'); assert.equal(cv.log.created, 1, '不另建 canvas');
});

test('v874 降级路径（HUD-FONT-05）：没有 document、建不了 canvas、取不到 context、设字体抛异常或被忽略、没有 measureText——都返回 null、不缓存失败、不连带别的字体', () => {
  const A = mkFont(12), Bogus = mkFont(16, { fam: 'Bogus' }), B = mkFont(16);
  { const c = makeCtx(); assert.equal(c.zuHudFitMeasurer(A), null, '没有 document：null'); }
  { const c = makeCtx(), cv = fakeCanvas(c, { noCreate: true });   // 建不了 canvas：null；环境恢复后能重试
    assert.equal(c.zuHudFitMeasurer(A), null); cv.o.noCreate = false; assert.equal(c.zuHudFitMeasurer(A)('abcd'), 48); }
  { const c = makeCtx(), cv = fakeCanvas(c); cv.o.getContext = l => (l.got === 1 ? null : cv.ctx);   // getContext 第一次给 null
    assert.equal(c.zuHudFitMeasurer(A), null, '取不到 context：null'); assert.equal(c.zuHudFitMeasurer(A)('abcd'), 48, '下一次再取：恢复可用'); assert.equal(cv.log.created, 1, 'canvas 只建一次（取不到 context 不丢 canvas）'); assert.equal(cv.log.got, 2, '只重试了取 context'); }
  { const c = makeCtx(), cv = fakeCanvas(c, { failFont: v => /Bogus/.test(v) }), a = c.zuHudFitMeasurer(A);   // 设字体抛异常
    assert.equal(a('abcd'), 48); assert.equal(c.zuHudFitMeasurer(Bogus), null, '抛异常：null'); assert.equal(c.ZU_HUD_FIT.fonts[Bogus.key], undefined, '失败不进缓存');
    assert.equal(c.ZU_HUD_FIT.act, null, '激活签名清空'); assert.equal(a('abcd'), 48, '不连带别的字体'); assert.equal(c.ZU_HUD_FIT.fonts[A.key] ? 1 : 0, 1, '别的字体的量尺还在'); }
  { const c = makeCtx(), cv = fakeCanvas(c, { ignoreFont: v => /Bogus/.test(v) }), a = c.zuHudFitMeasurer(A);   // 赋值被引擎静默忽略：context 还停在上一套字体
    assert.equal(c.zuHudFitMeasurer(Bogus), null, '回读对不上：不当成已激活'); assert.equal(c.ZU_HUD_FIT.fonts[Bogus.key], undefined, '失败不进缓存');
    assert.equal(c.ZU_HUD_FIT.act, null, '激活签名清空'); assert.equal(a('abcd'), 48, '下一套字体照常激活'); }
  { const c = makeCtx(), cv = fakeCanvas(c); cv.o.getContext = () => ({}); assert.equal(c.zuHudFitMeasurer(A), null, '没有 measureText：null');
    cv.o.getContext = () => cv.ctx; assert.equal(c.zuHudFitMeasurer(A)('abcd'), 48, '之后取到能用的 context：恢复可用（不把没有 measureText 的对象留着）'); assert.equal(cv.log.created, 1, 'canvas 只建一次'); assert.equal(cv.log.got, 2, '只重试了取 context'); }
  // 数字步进量到一半抛异常：交回 null、不进缓存，下一次照常
  { const c = makeCtx(), cv = fakeCanvas(c), orig = cv.ctx.measureText.bind(cv.ctx); let k = 0;
    cv.ctx.measureText = t => { if (t === '3' && k++ === 0) throw new Error('boom'); return orig(t); };
    assert.equal(c.zuHudFitMeasurer(mkFont(12)), null, '数字步进中途抛异常：null'); assert.equal(Object.keys(c.ZU_HUD_FIT.fonts).length, 0, '不进缓存');
    assert.equal(c.zuHudFitMeasurer(mkFont(12))('abcd'), 48, '下一次正常'); }
  // 直接调早先拿到的量尺、这一次切不过去：交回 NaN（不拿别人的字体量出一个像样的数）
  { const c = makeCtx(), cv = fakeCanvas(c), A = mkFont(12), B = mkFont(16); cv.o.ignoreFont = (v, k) => k >= 9 && /12px/.test(v);   // 前 8 次赋值（两套各建档 2 次＋四次切换）正常，之后 12px 的赋值被忽略
    const ma = c.zuHudFitMeasurer(A), mb = c.zuHudFitMeasurer(B); assert.equal(ma('abcd'), 48); assert.equal(mb('abcd'), 64);
    assert.equal(c.zuHudFitMeasurer(A)('abcd'), 48, '切回 A：正常'); assert.equal(mb('abcd'), 64, '切到 B：正常');
    assert.ok(Number.isNaN(ma('abcd')), '再调 A、这次切不过去：交回 NaN'); assert.equal(c.ZU_HUD_FIT.act, null, '激活签名清空'); }
  // 字距赋值被引擎忽略（context 还停在上一套字距）：交回 null
  { const c = makeCtx(), cv = fakeCanvas(c), L0 = mkFont(12, { ls: '0px' }), L1 = mkFont(16, { ls: '1px' });
    const m0 = c.zuHudFitMeasurer(L0), m1 = c.zuHudFitMeasurer(L1); assert.equal(m0('abcd'), 48); assert.equal(m1('abcd'), 68, '16px＋1px 字距');
    cv.o.ignoreLs = v => v === '1px';   // 之后 1px 的字距赋值被忽略
    assert.equal(m0('abcd'), 48, '切回 0px：正常');
    assert.equal(c.zuHudFitMeasurer(L1), null, '再切 1px 时字距赋值被忽略、context 还停在 0px：交回 null'); assert.equal(c.ZU_HUD_FIT.act, null, '激活签名清空'); }
  // 已建好的量尺：别的字体先上，轮到它时赋值被引擎忽略（context 还停在上一套）——切不过去就交回 null，不拿别人的字体量、不把量不了的结果带进适配
  { const c = makeCtx(), cv = fakeCanvas(c), A = mkFont(12), B = mkFont(16); cv.o.ignoreFont = (v, k) => k >= 7 && /16px/.test(v);   // 前 6 次赋值（两套各建档 2 次＋各切换一次）都正常，之后 16px 的赋值被忽略
    const ma = c.zuHudFitMeasurer(A), mb = c.zuHudFitMeasurer(B); assert.equal(ma('abcd'), 48); assert.equal(mb('abcd'), 64);
    assert.equal(c.zuHudFitMeasurer(A)('abcd'), 48, '切回 A：正常');
    assert.equal(c.zuHudFitMeasurer(B), null, '再切 B 时赋值被忽略：context 还停在 A 上，交回 null（不交出一个会按 A 的字体量的量尺）');
    assert.equal(c.ZU_HUD_FIT.act, null, '激活签名清空'); assert.equal(c.ZU_HUD_FIT.fonts[B.key] ? 1 : 0, 1, 'B 的量尺本身还在缓存里（只是这次切不过去）');
    assert.equal(c.zuHudFitMeasurer(A)('abcd'), 48, '下一套字体照常'); }
});

test('v874 宽度量化（HUD-FONT-04）：可用宽度按 0.5px 向下取整——不落同一格的相近宽度各算各的、窄的那份不超出自己；同一格共用一份结果，窄的也放得进', () => {
  const c = makeCtx(), w = t => t.length * 7.17, NAME = 'Model-01-abcdefgh-flash';   // 「Model-01…flash」14 字符＝100.38px
  const wide = c.zuHudFitName(w, NAME, 100.74, 'f'); assert.equal(wide, 'Model-01…flash', '可用 100.74：带型号的家族＋后缀放得下');
  const narrow = c.zuHudFitName(w, NAME, 100.26, 'f');
  assert.ok(narrow.length * 7.17 <= 100.26 + 1e-9, `可用 100.26：不能沿用 100.74 那份（100.38px 会超出 0.12px）——实际「${narrow}」`);
  assert.equal(narrow, 'Model…flash');
  // 同一格（向下取整后同一个键）里先宽后窄：窄的那份命中宽的那份算出的结果，也放得进——量化只进键、不进适配宽度时会沿用 100.38px 的那份、超出 0.37px
  const cg = makeCtx();
  assert.equal(cg.zuHudFitName(w, NAME, 100.49, 'f'), 'Model…flash', '可用 100.49 落在 100 的格（floor(200.98)＝200）：按 100 量');   // 命题里 100.38 > 100，所以是 Model…flash
  const g2 = cg.zuHudFitName(w, NAME, 100.01, 'f'); assert.equal(g2, 'Model…flash', '同一格的 100.01 命中同一份结果：78.87px ≤ 100.01'); assert.ok(g2.length * 7.17 <= 100.01 + 1e-9);
  let mc = 0; const cc = makeCtx(), wc = t => { mc++; return t.length * 7.17; };
  cc.zuHudFitName(wc, NAME, 100.49, 'f'); const mc0 = mc; cc.zuHudFitName(wc, NAME, 100.01, 'f'); assert.equal(mc, mc0, '同一格的另一个宽度直接命中缓存，不再量');
  const c2 = makeCtx();
  assert.equal(c2.zuHudFitName(w, NAME, 100.26, 'f'), 'Model…flash'); assert.equal(c2.zuHudFitName(w, NAME, 100.74, 'f'), 'Model-01…flash', '反过来：先窄后宽，宽的那份按自己的宽度重算');
  const c3 = makeCtx(), seen = [];
  for (let i = 0; i < 400; i++) seen.push(c3.zuHudFitName(w, NAME, 60 + i * 0.497, 'f'));   // 宽度一路微变：缓存条数有界、每份都放得进
  seen.forEach((t, i) => assert.ok(t.length * 7.17 <= 60 + i * 0.497 + 1e-9, `第 ${i + 1} 份「${t}」放得进自己的可用宽度 ${60 + i * 0.497}`));
  assert.ok(Object.keys(c3.ZU_HUD_FIT.map).length <= c3.ZU_HUD_FIT_MAX, '宽度维度不把缓存撑爆');
  // 整表适配里差异段、均衡截断按未量化的宽度量（它们不进名称缓存）：结果也都不超出
  const mk = full => ({ full, el: { textContent: '', __zuHudFitDirty: false }, clip: { _c: false, classList: { contains() { return this._c; }, toggle(_, v) { this._c = v; } } } });
  const fits = c3.zuHudFitApply(['deepseek-v4.1-flash-provider-a', 'deepseek-v4.2-flash-provider-a'].map(mk), 'f', w, 100.26);
  for (const t of Object.values(fits)) assert.ok(t.length * 7.17 <= 100.26 + 1e-9, `「${t}」放得进 100.26`);
});

test('v874 生产路径（HUD-FONT-01／03）：图例 chip 与榜单两套字体交替适配（chips→榜单→chips→榜单）——量谁的名字时 context 里就是谁的字体，每份都放得进', () => {
  const c = makeCtx(), cv = fakeCanvas(c);
  const CHIP = { fontSize: '11px', fontWeight: '400', fontFamily: 'sans-serif', fontStyle: 'normal', letterSpacing: 'normal' }, RANK = { fontSize: '12px', fontWeight: '500', fontFamily: 'sans-serif', fontStyle: 'normal', letterSpacing: 'normal' };
  c.getComputedStyle = el => (el && el.__cs) || RANK;   // 实测：chip 11px／400，榜单名 12px／500
  /* 榜单桩：行宽 100.5 → 可用 100；图例桩：行宽可换、chip 与文字的 clientWidth 之差＝0 */
  let rankW = 100.5, rankRows = [];
  const rankRow = full => { const nameEl = { textContent: full, __cs: RANK }, fitEl = { textContent: '', __zuHudFitDirty: false }; const nm = { querySelector: s => (s === '.zu-hud-rk-name' ? nameEl : fitEl), classList: { contains: () => false, toggle() {} } }; Object.defineProperty(nm, 'clientWidth', { get: () => rankW }); return { nm, fitEl, full, nameEl }; };
  const list = { querySelector: () => (rankRows[0] ? rankRows[0].nm.querySelector('.zu-hud-rk-name') : null), querySelectorAll: () => rankRows.map(r => r.nm) };
  const chipRow = names => { const sps = names.map(full => ({ textContent: full, clientWidth: 0, __cs: CHIP })); const chips = sps.map(sp => ({ clientWidth: 0, querySelector: s => (s === 'span' ? sp : null), sp })); const row = { chips, querySelector: () => chips[0].querySelector('span'), querySelectorAll: () => chips }; let w = 600; Object.defineProperty(row, 'clientWidth', { get: () => w }); row.setW = v => { w = v; }; return row; };
  const NAMES = ['deepseek-v4.1-flash-provider-a', 'deepseek-v4.2-flash-provider-a', 'GLM-5.3-FlashX', 'kimi-k3.1-pro-high'], WS = [600, 580, 560, 540], RS = [100.5, 110.5, 120.5, 96.5];   // 每轮图例行宽与榜单行宽都换：每一轮都有不命中缓存的量
  const fontsSeen = (from) => [...new Set(cv.log.fontAt.slice(from))];
  let mark = cv.log.fontAt.length;
  for (const round of [0, 1, 2, 3]) {
    // 每轮：图例集合换一批（新名字不命中缓存）、榜单签名换一次——顺序同 zuHudSync：先 chips 后榜单
    const row = chipRow(NAMES.slice(round % 2, round % 2 + 2)); row.setW(WS[round]); rankRows = NAMES.map(rankRow); rankW = RS[round];
    const cAvail = Math.floor((Math.min(230, WS[round] * 0.32) - 0.5) * 2) / 2, rAvail = rankW - 0.5;
    mark = cv.log.fontAt.length; c.zuHudFitChips(row, 'chip-sig-' + round, 'env');
    const chipFonts = fontsSeen(mark);
    assert.ok(chipFonts.length > 0 && chipFonts.every(f => f === 'normal 400 11px sans-serif'), `第 ${round + 1} 轮：量 chip 名字时 context 里是 chip 自己的字体（实际 ${chipFonts.join(' ／ ')}）`);
    /* 等价性：同一套适配算法（含消歧）喂「按 chip 字体独立算的量尺」，结果应与生产量尺逐枚相同——不同即说明生产量尺量 chip 时用了别的字体 */
    const stub = full => ({ full, el: { textContent: '', __zuHudFitDirty: false }, clip: null }), refChip = x => refWidth(x, 11, 400);
    const refFits = c.zuHudFitApply(row.chips.map(ch => stub(ch.sp.__zuHudFull)), 'ref-chip', refChip, cAvail);
    for (const ch of row.chips) { const t = ch.sp.textContent; assert.ok(refWidth(t, 11, 400) <= cAvail + 1e-9, `chip「${t}」按 chip 字体放得进`); assert.equal(t, refFits[ch.sp.__zuHudFull], `chip「${t}」＝按 chip 字体独立跑同一套适配的结果`); }
    mark = cv.log.fontAt.length; c.zuHudFitNames(list, 'rank-sig-' + round, 'set-' + round, false, 'env');
    const rankFonts = fontsSeen(mark);
    assert.ok(rankFonts.every(f => f === 'normal 500 12px sans-serif'), `第 ${round + 1} 轮：量榜单名字时 context 里是榜单的字体（实际 ${rankFonts.join(' ／ ')}）`);
    const refRank = c.zuHudFitApply(rankRows.map(r => stub(r.full)), 'ref-rank', x => refWidth(x, 12, 500), rAvail);
    for (const r of rankRows) { const t = r.fitEl.textContent || r.full; assert.ok(refWidth(t, 12, 500) <= rAvail + 1e-9, `榜单「${t}」按榜单字体放得进`); assert.equal(t, refRank[r.full], `榜单「${t}」＝按榜单字体独立跑同一套适配的结果`); }
  }
  assert.equal(cv.log.created, 1, '两套字体共用一块 canvas');
});

test('v874 榜单重建后缓存的行节点已脱离文档（同一次同步里重入重建、签名相同）：不能只看签名跳过——重收新节点、把适配文本落上去，且不重量', () => {
  const c = makeCtx(); let mt = 0, cw = 0;
  const ctx = { font: '', letterSpacing: '0px', measureText: t => { mt++; return { width: Array.from(t).length * 7 }; } };
  c.document = { createElement: () => ({ getContext: () => ctx }) };
  c.getComputedStyle = () => ({ fontSize: '12px', fontFamily: 'sans', fontStyle: 'normal', letterSpacing: '0px', fontWeight: '500' });
  let dom = [];
  const mkRow = full => { const nameEl = { textContent: full }, fitEl = { textContent: '', __zuHudFitDirty: false }; const row = { full, nameEl, fitEl };
    row.nm = { querySelector: s => (s === '.zu-hud-rk-name' ? nameEl : fitEl), classList: { _c: false, contains() { return this._c; }, toggle(_, v) { this._c = v; } } };
    Object.defineProperty(row.nm, 'clientWidth', { get() { cw++; return 60; } });   // 可用 59.5：每字符 7px 放 8 个字符，两个 deepseek 都得适配
    Object.defineProperty(row.nm, 'isConnected', { get() { return dom.indexOf(row) >= 0; } });
    return row; };
  const A = mkRow('deepseek-v4.1-flash'), B = mkRow('deepseek-v4.2-flash'); dom = [A, B];
  const list = { querySelector: () => dom[0].nm.querySelector('.zu-hud-rk-name'), querySelectorAll: () => dom.map(r => r.nm) };
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  const tA = A.fitEl.textContent, tB = B.fitEl.textContent, m0 = mt;
  assert.ok(tA && tA !== A.full && tB !== tA, `前提：两个 deepseek 都被适配且互不相同（${tA}｜${tB}）`);
  const w0 = cw; c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  assert.equal(cw, w0, '前提：同签名、节点没换——不读行宽'); assert.equal(mt, m0, '前提：不重量');
  // 重建：同一次同步里重入重建，外层又换了一批节点；签名没变
  const A2 = mkRow('deepseek-v4.1-flash'), B2 = mkRow('deepseek-v4.2-flash'); dom = [A2, B2];
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  assert.deepEqual([A2.fitEl.textContent, B2.fitEl.textContent], [tA, tB], '新节点得到同一份适配文本（不是空着留给样式硬裁）');
  assert.equal(list.__zuHudFitRows[0].nm, A2.nm, '行节点缓存指向新节点');
  assert.equal(mt, m0, '复用记住的方案落字，不重量');
});

test('v874 共享 canvas 被外部重置、context 被换成新实例（HUD-FONT-03）：激活签名不能跟着脱节——量之前回读发现字体或字距变了就重新激活，context 换了也跟着走', () => {
  const c = makeCtx(), cv = fakeCanvas(c), A = mkFont(12), B = mkFont(16), m = c.zuHudFitMeasurer(A), n = c.zuHudFitMeasurer(B);
  assert.equal(n('abcd'), 64);
  // 模拟 canvas 被外部重置（此刻激活签名仍记着 B）：两种动法分开验，免得一种核对替另一种挡住
  cv.ctx.font = '10px sans-serif';   // 只有字体被动了（字距没动）
  assert.equal(n('abcd'), 64, '字体被动：量之前回读发现就切回自己的字体'); assert.equal(cv.ctx.font, B.css, 'context 重新激活成 B');
  cv.ctx.letterSpacing = '3px';   // 只有字距被动了（字体没动）
  assert.equal(n('abcd'), 64, '字距被动了：同样发现并恢复'); assert.equal(cv.ctx.letterSpacing, '0px');
  const f0 = cv.log.fontSets, l0 = cv.log.lsSets;
  for (let i = 0; i < 50; i++) assert.equal(n('abcd'), 64);
  assert.equal(cv.log.fontSets, f0, '回读核对不产生赋值：没被外部动过时连续量 50 次零赋值'); assert.equal(cv.log.lsSets, l0);
  // context 被换成新实例（旧闭包跟着当前 context 走）
  const cv2 = fakeCanvas(c); c.ZU_HUD_FIT.ctx = cv2.ctx;
  assert.equal(m('abcd'), 48, '旧量尺在新 context 上照常按自己的字体量'); assert.equal(cv2.ctx.font, A.css, '新 context 被激活成 A 的字体');
  assert.equal(c.zuHudFitMeasurer(B)('abcd'), 64, '从入口再取 B 的量尺：切到 B'); assert.equal(cv2.ctx.font, B.css);
});

test('v874 榜单序号列各档字号下同宽（HUD-FONT-04 可用宽度口径）：.zu-hud-rk-em 的宽度取「14px 与两位数字宽」的较大者，不随序号位数变（VM 层钉样式串；真实布局行为由 overlay-hud-browser 的「v874 」用例验：默认档 14px、大字号 17px、各行同宽）', () => {
  const c = makeCtx();
  assert.match(c.zuHudCss(), /\.zu-perf-hud \.zu-hud-rk-em\{[^}]*flex:0 0 max\(14px,2ch\)[^}]*\}/, '序号格：max(14px, 2ch)——默认档仍是 14px，大字号下跟着两位数变宽、所有行一致（写死 14px 时两位数会把这一行撑宽，名字格比别的行窄）');
});

test('v874 量尺切不过去的那一次（量回 NaN）名称不适配、返回全名交给样式兜底，结果不进缓存——量尺恢复后同一个键重新算出正确结果', () => {
  const c = makeCtx(); let nan = true;
  const flaky = t => (nan ? NaN : t.length * 7);
  const out1 = c.zuHudFitName(flaky, 'deepseek-v4.1-flash', 60, 'k');
  assert.equal(out1, 'deepseek-v4.1-flash', '量不了：不适配，返回全名（显示交给样式的尾部省略号兜底）');
  assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 0, '失败结果不进缓存（否则「…」会被当成正常结果一直复用）');
  nan = false;
  const out2 = c.zuHudFitName(flaky, 'deepseek-v4.1-flash', 60, 'k');
  assert.notEqual(out2, '\u2026', '量尺恢复后同一个键重新算'); assert.ok(out2.length * 7 <= 60, `「${out2}」放得进`);
  assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 1, '这次的结果正常进缓存');
});

test('v874 图例行换节点后作废适配签名（与榜单的行节点守卫同源）：innerHTML 换节点之后紧跟清空适配签名，重入返回后外层的新 chip 不会被跳过（VM 层钉源码顺序；重入的真实行为由 overlay-hud-browser 的「v874 」用例「点图例 chip」一步验）', () => {
  assert.match(ui, /f\.modelsLine\.innerHTML = zuHudLegendHtml\(m\);\s*\n\s*f\.modelsLine\.__zuHudFitSig = "";/, '换节点之后紧跟作废适配签名（行为由 overlay-hud-browser 的「v874 」用例「点图例 chip」一步验）');
});

test('v874 量回非有限值（NaN／undefined／Infinity）一律不适配、返回全名且不进缓存；整表适配量到非有限值时不记方案、不记签名，量尺恢复后重新定方案', () => {
  for (const val of [NaN, undefined, Infinity, -Infinity, '12']) {
    const c = makeCtx(); let bad = true;
    const flaky = t => (bad ? val : t.length * 7);
    assert.equal(c.zuHudFitName(flaky, 'deepseek-v4.1-flash', 60, 'k'), 'deepseek-v4.1-flash', `量回 ${String(val)}：不适配、返回全名`);
    assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 0, `量回 ${String(val)}：不进缓存`);
  }
  // 整表：量到非有限值的那一拍不把「全名」记成方案；量尺恢复后同一个行集合重新定方案（不是按旧方案落全名）
  const c = makeCtx(); let mt = 0, bad = true;
  const ctx = { font: '', letterSpacing: '0px', measureText: t => { mt++; return { width: bad ? NaN : Array.from(t).length * 7 }; } };
  c.document = { createElement: () => ({ getContext: () => ctx }) };
  c.getComputedStyle = () => ({ fontSize: '12px', fontFamily: 'sans', fontStyle: 'normal', letterSpacing: '0px', fontWeight: '500' });
  const mkRow = full => { const nameEl = { textContent: full }, fitEl = { textContent: '', __zuHudFitDirty: false }; const row = { full, nameEl, fitEl };
    row.nm = { isConnected: true, querySelector: s => (s === '.zu-hud-rk-name' ? nameEl : fitEl), classList: { _c: false, contains() { return this._c; }, toggle(_, v) { this._c = v; } } };
    Object.defineProperty(row.nm, 'clientWidth', { get: () => 60 }); return row; };
  const rows = ['deepseek-v4.1-flash', 'deepseek-v4.2-flash'].map(mkRow);
  const list = { querySelector: () => rows[0].nm.querySelector('.zu-hud-rk-name'), querySelectorAll: () => rows.map(r => r.nm) };
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  assert.equal(list.__zuHudFitPlan, undefined, '量到非有限值：不记方案'); assert.equal(list.__zuHudFitSig, '', '不记签名');
  assert.equal(rows[0].fitEl.textContent, '', '这一拍留给样式的尾部省略号兜底（不写适配文本）');
  const m0 = mt; bad = false;
  c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
  assert.ok(mt > m0, '量尺恢复后重新量'); assert.ok(rows[0].fitEl.textContent && rows[0].fitEl.textContent !== rows[0].full && rows[0].fitEl.textContent.length * 7 <= 59.5, `落了适配文本（${rows[0].fitEl.textContent}）`);
  assert.ok(list.__zuHudFitPlan && list.__zuHudFitPlan.fits[rows[0].full] === rows[0].fitEl.textContent, '方案记住了');
  // 图例同理：量到非有限值的那一拍不记签名、不写适配文本；量尺恢复后重新适配并记签名
  const FULL = 'deepseek-v4.2-flash-provider-a', sp = { __zuHudFull: FULL, textContent: FULL, clientWidth: 0 }, chip = { clientWidth: 0, querySelector: s => (s === 'span' ? sp : null) };
  const line = { clientWidth: 600, querySelector: s => (s === '.zu-hud-chip span' ? sp : null), querySelectorAll: s => (s === '.zu-hud-chip' ? [chip] : []) };
  bad = true; c.zuHudFitChips(line, 'csig1', 'env1');
  assert.equal(sp.textContent, FULL, '图例：量到非有限值的那一拍不写适配文本'); assert.equal(line.__zuHudFitSig, '', '图例：不记签名');
  bad = false; c.zuHudFitChips(line, 'csig1', 'env1');
  assert.ok(sp.textContent !== FULL && sp.textContent.length * 7 <= Math.floor((Math.min(230, 600 * 0.32) - 0.5) * 2) / 2, `图例：量尺恢复后落了适配文本（${sp.textContent}）`); assert.ok(line.__zuHudFitSig, '图例：记签名');
});

test('v874 量尺取不到的那一拍不记适配签名、行宽为 0 时清签名、连置位都被忽略时不建档——恢复后同一个签名重做', () => {
  // 连置位都被引擎忽略：不建档、不进缓存、不把停在上一套字体的回读当成成功
  { const c = makeCtx(), cv = fakeCanvas(c); cv.o.ignoreFont = () => true;
    assert.equal(c.zuHudFitMeasurer(mkFont(12)), null, '置位没生效：null'); assert.equal(Object.keys(c.ZU_HUD_FIT.fonts).length, 0, '不进缓存'); assert.equal(c.ZU_HUD_FIT.act, null); }
  // 榜单：量尺取不到（这一拍切不过去）→ 签名不记；量尺恢复后同一个签名重做
  { const c = makeCtx(), cv = fakeCanvas(c), cs = { fontSize: '12px', fontFamily: 'sans', fontStyle: 'normal', letterSpacing: '0px', fontWeight: '500' }; styled(c, cs);
    const row = full => { const nameEl = { textContent: full }, fitEl = { textContent: '', __zuHudFitDirty: false }; const nm = { isConnected: true, querySelector: s => (s === '.zu-hud-rk-name' ? nameEl : fitEl), classList: { _c: false, contains() { return this._c; }, toggle(_, v) { this._c = v; } } }; Object.defineProperty(nm, 'clientWidth', { configurable: true, get: () => 60 }); return { nm, fitEl, full }; };
    const hiddenRow = full => { const r = row(full); let w = 0; Object.defineProperty(r.nm, 'clientWidth', { configurable: true, get: () => w }); r.show = () => { w = 60; }; return r; };   // 起初藏着（行宽 0）
    const A = row('deepseek-v4.1-flash'), B = row('deepseek-v4.2-flash'), rows = [A, B];
    const list = { querySelector: () => A.nm.querySelector('.zu-hud-rk-name'), querySelectorAll: () => rows.map(r => r.nm) };
    cs.fontSize = '16px'; c.zuHudFitMeasurer(c.zuHudFitFont({}, 500)); cs.fontSize = '12px';   // 先建一套别的字体，让 context 停在它上
    cv.o.ignoreFont = (v, k) => k >= 4 && /12px/.test(v);   // 榜单量尺还没建档：建档的置位是第 3 次、正式赋值是第 4 次——第 4 次被忽略，回读停在置位值上
    c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
    assert.equal(list.__zuHudFitSig, undefined, '量尺取不到：签名不记'); assert.equal(A.fitEl.textContent, '', '不写适配文本（样式兜底）');
    cv.o.ignoreFont = null; c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
    assert.ok(list.__zuHudFitSig && A.fitEl.textContent && A.fitEl.textContent !== A.full, `量尺恢复后同一个签名重做（${A.fitEl.textContent}）`);
    // 图例同理：量尺取不到的那一拍不记签名，恢复后同一个签名重做
    { const FULL = 'deepseek-v4.2-flash-provider-a', sp = { __zuHudFull: FULL, textContent: FULL, clientWidth: 0 }, chip = { clientWidth: 0, querySelector: q => (q === 'span' ? sp : null) };
      const line = { clientWidth: 600, querySelector: q => (q === '.zu-hud-chip span' ? sp : null), querySelectorAll: q => (q === '.zu-hud-chip' ? [chip] : []) };
      cs.fontSize = '11px'; cs.fontWeight = '400';   // chip 字体与榜单不同：另建一套量尺（置位是第 7 次、正式赋值是第 8 次）
      cv.o.ignoreFont = (v, k) => k >= 8 && /11px/.test(v);
      c.zuHudFitChips(line, 'csig1', 'env1');
      assert.equal(line.__zuHudFitSig, undefined, '图例：量尺取不到的那一拍签名不记'); assert.equal(sp.textContent, FULL, '不写适配文本');
      cv.o.ignoreFont = null; c.zuHudFitChips(line, 'csig1', 'env1');
      assert.ok(line.__zuHudFitSig && sp.textContent !== FULL, `图例：恢复后同一个签名重做（${sp.textContent}）`); }
    // 行节点被换过、签名没变、而那一刻榜单还藏着（行宽 0）：签名清空，显示后才适配
    const A2 = hiddenRow('deepseek-v4.1-flash'), B2 = hiddenRow('deepseek-v4.2-flash'); rows.splice(0, 2, A2, B2); A.nm.isConnected = false; B.nm.isConnected = false;
    c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
    assert.equal(list.__zuHudFitSig, '', '藏着的那一拍：签名清空'); assert.equal(list.__zuHudFitRows[0].nm, A2.nm, '行节点已重收成新节点');
    A2.show(); B2.show();
    c.zuHudFitNames(list, 'sig1', 'set1', false, 'env1');
    assert.ok(A2.fitEl.textContent && A2.fitEl.textContent !== A2.full, `显示后重新适配（${A2.fitEl.textContent}）`);
  }
});

test('v874 中途才量回 NaN（前几次量得数、之后非有限）：无论从第几次开始量不了，都不适配、不进缓存——含只有家族收缩的二分探针量到非有限值的情形', () => {
  const NAME = 'deepseek-v4.1-flash';
  for (const avail of [200, 60, 45, 30, 20]) {
    const c0 = makeCtx(); let total = 0; c0.zuHudFitName(t => { total++; return t.length * 7; }, NAME, avail, 'k');   // 正常量尺下这次适配一共量几次
    assert.ok(total >= 1, '前提：至少量一次');
    for (let upto = 0; upto < total; upto++) {   // 第 upto＋1 次起量不了
      const c = makeCtx(); let n = 0;
      const flaky = t => (++n <= upto ? t.length * 7 : NaN);
      const out = c.zuHudFitName(flaky, NAME, avail, 'k');
      assert.ok(n > upto, `可用 ${avail}、第 ${upto + 1} 次起量不了：确实量到了（共 ${n} 次）`);
      assert.equal(out, NAME, `可用 ${avail}、第 ${upto + 1} 次起量不了：返回全名（实际「${out}」）`);
      assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 0, `可用 ${avail}、第 ${upto + 1} 次起量不了：不进缓存`);
    }
    for (let a = 0; a < total; a++) for (let b = a; b < total; b++) {   // 任意一段（第 a＋1 到 b＋1 次）量不了、其余正常：量到过非有限值就不算数
      const c = makeCtx(); let n = 0;
      const flaky = t => { const i = n++; return (i >= a && i <= b) ? NaN : t.length * 7; };
      const out = c.zuHudFitName(flaky, NAME, avail, 'k');
      assert.equal(out, NAME, `可用 ${avail}、第 ${a + 1}–${b + 1} 次量不了：返回全名（实际「${out}」）`);
      assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 0, `可用 ${avail}、第 ${a + 1}–${b + 1} 次量不了：不进缓存`);
    }
  }
});

test('v874 量尺量的时候抛异常（建档之后）：闭包交回 NaN、不适配不缓存、不往上冒；图例「空签名」「没有 chip」两条提前返回分支照样清签名', () => {
  // 建档之后 measureText 抛：闭包交回 NaN → 名称不适配、返回全名、不进缓存；抛完恢复后照常
  { const c = makeCtx(), cv = fakeCanvas(c), orig = cv.ctx.measureText.bind(cv.ctx); let boom = false;
    cv.ctx.measureText = t => { if (boom) throw new Error('boom'); return orig(t); };
    const m = c.zuHudFitMeasurer(mkFont(12)); assert.equal(typeof m, 'function'); assert.equal(m('abcd'), 48);
    boom = true; assert.ok(Number.isNaN(m('abcd')), '量的时候抛了：交回 NaN');
    assert.equal(c.zuHudFitName(m, 'deepseek-v4.1-flash', 60, 'k'), 'deepseek-v4.1-flash', '不适配、返回全名'); assert.equal(Object.keys(c.ZU_HUD_FIT.map).length, 0, '不进缓存');
    boom = false; assert.equal(m('abcd'), 48, '恢复后照常'); assert.ok(c.zuHudFitName(m, 'deepseek-v4.1-flash', 60, 'k') !== 'deepseek-v4.1-flash', '恢复后正常适配'); }
  // 图例：空签名、没有 chip——两条提前返回分支都清签名（否则之后同一个签名会被当成已适配）
  { const c = makeCtx(); const line = { __zuHudFitSig: 'old', querySelector: () => null, querySelectorAll: () => [] };
    c.zuHudFitChips(line, 'sig', 'env'); assert.equal(line.__zuHudFitSig, '', '没有 chip：清签名');
    line.__zuHudFitSig = 'old'; c.zuHudFitChips(line, '', 'env'); assert.equal(line.__zuHudFitSig, '', '空签名：清签名'); }
});
