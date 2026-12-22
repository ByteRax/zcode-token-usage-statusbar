'use strict';
/* RaxBox Performance P2 指标纯函数（A04，冻结 §3 / specs §5，T09）。
 * JS 镜像（src/overlay/05-perf-metrics.js）与 Python（tests/test_perf_metrics.py）共用
 * tests/helpers/perf_scenarios.json 的手算期望逐值对账（1e-9）——两边各自对账，不做跨语言
 * 字符串比较。JS 专属反例钉死健壮性纪律：非有限数不认（isFinite 会把 NaN 之外的都放行，
 * 必须先查 typeof）、字符串数字不认、leaf:false 容器不进任何量。
 * 运行：node --test tests/perf-metrics.test.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const shard = fs.readFileSync(path.join(ROOT, 'src', 'overlay', '05-perf-metrics.js'), 'utf8');
const scn = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'helpers', 'perf_scenarios.json'), 'utf8'));

const ctx = vm.createContext({ Math, JSON, isFinite, parseInt, parseFloat, Object, Array, String, Number });
vm.runInContext(shard, ctx);
const M = ctx.ZUsagePerfMetrics;

const almost = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, msg || `${a} != ${b}`);
const plain = x => JSON.parse(JSON.stringify(x));   // VM 域产出的对象换到本域原型再做深比较（与 overlay-hud-core 同款）
const weightedRows = rows => rows.map(r => ({ eligible: r.eligible, output_tokens: r.out, gen_ms: r.ms,
  ineligible_reason: r.eligible ? null : 'missing_generation_window' }));
const ttftSamples = () => {
  const g = scn.ttft_gradient;
  return Array.from({ length: g.n }, (_, i) => g.first_ms + i * g.step_ms);
};

test('weightedTps：scenarios 手算 Σ分子÷Σ分母（不是各条 tps 的平均）＋覆盖计数', () => {
  const want = scn.weighted.expected;
  const got = M.weightedTps(weightedRows(scn.weighted.requests));
  almost(got.value, want.tps);
  // 2026-12-18 起 weighted 场景第 3 条（300/10s）可评：Σ2300/Σ22s=104.55，各条 tps 平均 210
  assert.ok(Math.abs(got.value - 210) > 100, '加权是 Σ/Σ=104.55，平均各条 tps 才是 210');
  assert.equal(got.eligible, want.eligible);
  assert.equal(got.total, want.total);
  assert.deepEqual(plain(got.excluded_by_reason), want.excluded_by_reason);
  assert.deepEqual({ n: got.n, unit: got.unit, method: got.method, accuracy: got.accuracy, reason: got.reason },
    { n: 3, unit: 'tok/s', method: 'derived_token_window', accuracy: 'derived', reason: null });
  const empty = M.weightedTps([]);
  assert.equal(empty.value, null);
  assert.deepEqual({ reason: empty.reason, accuracy: empty.accuracy, eligible: empty.total && empty.eligible },
    { reason: 'no_samples', accuracy: 'unavailable', eligible: 0 });
});

test('percentiles：nearest_rank 各组逐值（门槛 1 放行）＋ttft_gradient 缺省门槛', () => {
  for (const caseOf of scn.nearest_rank) {
    const gates = {};
    for (const k of Object.keys(caseOf.expected)) gates[k] = 1;
    const got = M.percentiles(caseOf.samples, gates);
    for (const [key, want] of Object.entries(caseOf.expected)) assert.equal(got[key].value, want, key);
    if (!caseOf.samples.length) assert.equal(got.p50.reason, 'no_samples');
  }
  const want = scn.ttft_gradient.expected;
  const got = M.percentiles(ttftSamples());
  almost(got.p50.value, want.p50);
  almost(got.p90.value, want.p90);
  assert.equal(got.p95.value, null);
  assert.equal(got.p95.reason, want.p95_reason);
  // 不排序（按调用方给的序取秩）、不去重、p90 缺省门 30 拦 n=15
  assert.equal(M.percentiles([5, 1, 9], { p50: 1 }).p50.value, 1);
  assert.deepEqual({ v: M.percentiles([1, 1, 2, 2], { p50: 1 }).p50.value,
    n: M.percentiles([1, 1, 2, 2], { p50: 1 }).p50.n }, { v: 1, n: 4 });
  const small = M.percentiles(Array.from({ length: 15 }, (_, i) => i));
  assert.equal(small.p90.value, null);
  assert.equal(small.p90.reason, 'insufficient_samples');
});

test('intervals：parallel／mixed 手算逐值＋九桶之和恒等于墙钟＋覆盖', () => {
  for (const key of ['parallel', 'mixed']) {
    const want = scn[key].expected;
    const got = M.intervals(scn[key].spans, scn[key].wall_ms);
    assert.equal(got.wall_ms, want.wall, key);
    assert.equal(got.working_ms, want.working, key);
    assert.equal(got.active_ms, want.active, key);
    assert.equal(got.overlap_ms, want.overlap, key);
    almost(got.concurrency, want.concurrency, key);
    assert.equal(got.peak_concurrency, want.peak, key);
    for (const [bucket, v] of Object.entries(want.exclusive)) assert.equal(got.exclusive_ms[bucket], v, `${key}.${bucket}`);
    if ('unknown' in want) assert.equal(got.exclusive_ms.unknown, want.unknown, `${key}.unknown`);
    assert.equal(Object.values(got.exclusive_ms).reduce((a, b) => a + b, 0), want.wall, key);
    assert.deepEqual(plain(got.coverage), { eligible: scn[key].spans.length, total: scn[key].spans.length,
      containers: 0, clipped: 0, excluded_by_reason: {}, partial: false, wall_missing: false }, key);
  }
  // wall 缺失：区间量全 null、桶全 0、working 照给、wall_missing/partial 置真
  const noWall = M.intervals([{ id: 'a', category: 'generation', start: 0, end: 8000 }], null);
  assert.deepEqual([noWall.wall_ms, noWall.working_ms, noWall.active_ms, noWall.peak_concurrency],
    [null, 8000, null, null]);
  assert.ok(Object.values(noWall.exclusive_ms).every(v => v === 0));
  assert.equal(noWall.coverage.wall_missing, true);
  assert.equal(noWall.coverage.partial, true);
  // 首尾相接不算重叠、不抬峰值（扫线同一时刻先结束后开始）
  const touch = M.intervals([{ id: 'a', category: 'generation', start: 0, end: 1000 },
    { id: 'b', category: 'waiting', start: 1000, end: 2000 }], [0, 2000]);
  assert.equal(touch.overlap_ms, 0);
  assert.equal(touch.peak_concurrency, 1);
  assert.equal(touch.exclusive_ms.generation, 1000);
  assert.equal(touch.exclusive_ms.waiting, 1000);
  // 反例：负值哨兵、反向、重复 id、缺端点逐因排除；部分越界裁剪并计 clipped
  const bad = M.intervals([{ id: 'n', category: 'tool', start: -1, end: 500 },
    { id: 'v', category: 'tool', start: 900, end: 100 },
    { id: 'm', category: 'tool', start: 0, end: null }], [0, 1000]);
  assert.deepEqual(plain(bad.coverage.excluded_by_reason),
    { negative_span: 1, inverted_span: 1, missing_endpoint: 1 });
  assert.equal(bad.coverage.partial, true);
  const clip = M.intervals([{ id: 'c', category: 'tool', start: 50, end: 150 }], [0, 100]);
  assert.deepEqual([clip.coverage.clipped, clip.coverage.partial, clip.working_ms, clip.active_ms],
    [1, true, 100, 50]);
  assert.deepEqual([clip.exclusive_ms.tool, clip.exclusive_ms.unknown], [50, 50]);
});

test('reliability：分母只认已知终态，running/unknown 只进排除量；分母 0 → no_known_terminal', () => {
  const base = scn.reliability;   // 无运行中行的基础组：分母 10、排除 0（与 Python 同组对账）
  const baseGot = M.reliability({ completed: base.from_db.completed, error: base.from_db.failed,
    cancelled: base.from_db.cancelled, running: 0, unknown: 0 });
  assert.equal(baseGot.denominator, base.expected.denominator);
  almost(baseGot.success, base.expected.success);
  almost(baseGot.failure, base.expected.failure);
  almost(baseGot.cancel, base.expected.cancel);
  assert.equal(baseGot.excluded, 0);
  const want = scn.reliability_with_live;
  const got = M.reliability({ completed: want.completed, error: want.failed, cancelled: want.cancelled,
    running: want.running, unknown: want.unknown });
  assert.equal(got.denominator, want.expected.denominator);
  almost(got.success, want.expected.success);
  almost(got.failure, want.expected.failure);
  almost(got.cancel, want.expected.cancel);
  assert.equal(got.excluded, want.expected.excluded);
  assert.deepEqual(plain(got.excluded_by_reason), { running: 1, unknown: 1 });
  assert.equal(got.attempts, null);
  const none = M.reliability({ running: 3, unknown: 2 });
  assert.deepEqual([none.denominator, none.success, none.failure, none.cancel],
    [0, null, null, null]);
  assert.deepEqual({ accuracy: none.accuracy, reason: none.reason },
    { accuracy: 'unavailable', reason: 'no_known_terminal' });
});

test('retryRatio 与 taskThroughput：未知次数不当 0；墙钟缺失/≤0 不可用', () => {
  const ratio = M.retryRatio([{ retry_count: 0 }, { retry_count: 1 }, { retry_count: 2 }, { retry_count: null }]);
  almost(ratio.value, 2 / 3);
  assert.deepEqual([ratio.with_retries, ratio.known, ratio.unknown, ratio.unit], [2, 3, 1, 'ratio']);
  const unknown = M.retryRatio([{ retry_count: null }, {}]);
  assert.deepEqual([unknown.value, unknown.known, unknown.reason], [null, 0, 'no_samples']);
  const tp = M.taskThroughput(900, 1000, true);
  almost(tp.value, 900.0);
  assert.equal(tp.includes_subagents, true);
  assert.deepEqual({ unit: tp.unit, method: tp.method, accuracy: tp.accuracy },
    { unit: 'tok/s', method: 'derived_token_window', accuracy: 'derived' });
  for (const [out, wall] of [[null, 1000], [900, 0], [900, -5], [900, null]]) {
    const got = M.taskThroughput(out, wall, false);
    assert.deepEqual([got.value, got.reason, got.accuracy], [null, 'no_samples', 'unavailable'],
      `out=${out} wall=${wall}`);
  }
});

test('JS 专属反例：非有限数不认（isFinite 不查 typeof 会放过字符串）', () => {
  const got = M.weightedTps([
    { eligible: true, output_tokens: NaN, gen_ms: 5000 },
    { eligible: true, output_tokens: 1000, gen_ms: Infinity },
    ...weightedRows(scn.weighted.requests)]);
  // 剔 2 条非有限后＝weighted 场景的可评三条：Σ2300/Σ22s = 104.545…
  almost(got.value, 104.54545454545455);
  assert.deepEqual(plain(got.excluded_by_reason), { non_finite: 2, missing_generation_window: 1 });
  const pr = M.percentiles([1, NaN, 3, Infinity], { p50: 1 });   // 剔非有限后 [1,3]，第 ceil(1)=1 个
  assert.deepEqual([pr.p50.value, pr.p50.n], [1, 2]);
  const tp = M.taskThroughput(900, NaN, false);
  assert.equal(tp.value, null);
});

test('JS 专属反例：字符串数字不认（"1000" 不是数）', () => {
  const got = M.weightedTps([{ eligible: true, output_tokens: '1000', gen_ms: 1000 }]);
  assert.deepEqual([got.value, got.eligible, got.excluded_by_reason.non_finite], [null, 0, 1]);
  assert.deepEqual([M.retryRatio([{ retry_count: '1' }]).known,
    M.retryRatio([{ retry_count: '1' }]).unknown], [0, 1]);
  const rel = M.reliability({ completed: '8', error: 1, cancelled: 1 });
  assert.equal(rel.denominator, 2);   // 只有真数进分母，"8" 不冒充 8 个完成
  assert.equal(rel.reason, null);
});

test('JS 专属反例：leaf:false 容器不进任何量（总并入 containers）', () => {
  const got = M.intervals([{ id: 'leaf', category: 'generation', start: 0, end: 1000 },
    { id: 'turn', category: 'turn', start: 0, end: 1000, leaf: false }], [0, 1000]);
  assert.deepEqual([got.coverage.total, got.coverage.containers, got.coverage.eligible], [2, 1, 1]);
  assert.deepEqual([got.working_ms, got.active_ms, got.peak_concurrency], [1000, 1000, 1]);
  assert.equal(got.exclusive_ms.generation, 1000);   // 容器不产生第二路并发
});
