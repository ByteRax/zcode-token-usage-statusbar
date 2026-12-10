'use strict';
/* RaxBox Performance P3 追踪镜像（A04，冻结 §2/§3，T16/T18）。
 * JS 镜像（src/overlay/05-perf-metrics.js 的 ZUsagePerfMetrics.traceKpi /
 * waterfallGeometry）与 Python（tests/test_perf_trace_algo.py）共用
 * tests/helpers/perf_scenarios.json 的 trace_kpi 手算期望逐值对账——两边各自对账，不做
 * 跨语言字符串比较。JS 专属：选区统计（框选重算 KPI 桶）与瀑布几何（x=(ts−root_start)/
 * window_ms，坐标只来自真实时刻，禁止事件索引伪造等时距）。
 * 运行：node --test tests/perf-trace-algo.test.cjs */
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

const plain = x => JSON.parse(JSON.stringify(x));   // VM 域产出的对象换到本域原型再做深比较
const SIX = ['gen_ms', 'wait_ms', 'tool_ms', 'other_ms', 'overlap_ms', 'unknown_ms'];

test('traceKpi：scenarios 手算 golden 逐值（①同类并行 ②mixed 5+4+3+3 ③同边界 peak ⑧partial 不假全量）', () => {
  for (const [key, caseOf] of Object.entries(scn.trace_kpi)) {
    if (key === 'notice') continue;
    const got = M.traceKpi(caseOf.items, caseOf.wall, caseOf.truncated === true);
    const want = caseOf.expected;
    assert.equal(got.wall_ms, want.wall_ms, key);
    assert.equal(got.working_ms, want.working_ms, key);
    assert.equal(got.active_ms, want.active_ms, key);
    assert.equal(got.peak, want.peak, key);
    assert.equal(got.coverage, want.coverage, key);
    for (const b of SIX) assert.equal(got.buckets[b], want.buckets[b], `${key}.${b}`);
    if (want.coverage === 'complete') {
      assert.equal(SIX.reduce((acc, b) => acc + got.buckets[b], 0), got.wall_ms, `六桶和==wall（${key}）`);
    }
  }
});

test('traceKpi：T16 名条 mixed 5+4+3+3=15（不是 8+7 的朴素相加）', () => {
  const got = M.traceKpi([[0, 8000, 'gen', 'g1'], [5000, 12000, 'tool', 't1']], [0, 15000]);
  assert.deepEqual(plain(got.buckets),
    { gen_ms: 5000, wait_ms: 0, tool_ms: 4000, other_ms: 0, overlap_ms: 3000, unknown_ms: 3000 });
  assert.equal(got.peak, 2);
});

test('traceKpi：working 去重（同 id 只认第一条）＋墙钟缺失退叶子包络', () => {
  const dup = M.traceKpi([[0, 5000, 'gen', 'd'], [5000, 10000, 'gen', 'd']]);
  assert.equal(dup.working_ms, 5000, '重复 id 不翻倍');
  assert.equal(dup.coverage, 'partial');
  const env = M.traceKpi([[0, 5000, 'gen']]);
  assert.equal(env.wall_ms, 5000, '无容器取叶子包络');
  const none = M.traceKpi([]);
  assert.equal(none.wall_ms, null, '两皆无 → null');
  assert.equal(none.active_ms, 0);
});

test('traceKpi：partial 时空档不入桶（差值=未覆盖），complete 时空档入 unknown', () => {
  const partial = M.traceKpi([[0, 8000, 'gen', 'g1']], [0, 15000], true);
  assert.equal(partial.coverage, 'partial');
  assert.equal(partial.buckets.unknown_ms, 0, '不假全量');
  const complete = M.traceKpi([[0, 8000, 'gen', 'g1']], [0, 15000]);
  assert.equal(complete.coverage, 'complete');
  assert.equal(complete.buckets.unknown_ms, 7000, '完整知识下的真空闲');
});

test('waterfallGeometry：x=(ts−root_start)/window_ms 的 0..1 分数坐标（真实时刻，非等时距）', () => {
  const almost = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, msg || `${a} != ${b}`);
  const rects = M.waterfallGeometry(
    [{ start: 2000, end: 7000 }, { start: 15000, end: 17000 }, { start: -500, end: 12000 }, { start: 9000 }, {}],
    0, 10000);
  almost(rects[0].x, 0.2);
  almost(rects[0].w, 0.5, 'w=clamp(end)−clamp(start)，真实时间尺度');
  almost(rects[1].x, 1, '越界钳到 [0,1]');
  assert.equal(rects[1].w, 0);
  almost(rects[2].x, 0);
  almost(rects[2].w, 1, '部分越界裁剪');
  almost(rects[3].x, 0.9);
  assert.equal(rects[3].w, 0, '开放端 w=0');
  assert.equal(rects[4], null, '缺起点的跨度无几何');
  // 非均匀时刻给出非均匀坐标——按事件索引伪造等时距会得到 0 与 1/3（变异自检钉住）
  const uneven = M.waterfallGeometry([{ start: 0, end: 1000 }, { start: 9000, end: 10000 }], 0, 10000);
  assert.deepEqual(plain(uneven.map(r => r.x)), [0, 0.9]);
  assert.notDeepEqual(plain(uneven.map(r => r.x)), [0, 0.5]);
});

test('waterfallGeometry：窗口不合法全 null（不修不猜）', () => {
  for (const bad of [0, -1000, NaN, Infinity]) {
    const rects = M.waterfallGeometry([{ start: 0, end: 1 }], 0, bad);
    assert.equal(rects.length, 1);
    assert.equal(rects[0], null, `window_ms=${bad}`);
  }
});
