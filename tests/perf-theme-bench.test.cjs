'use strict';
/* A06 · tests/perf-theme-bench.cjs 统一假钟契约钉（04「修正测量」第一条／01-REVIEW「P1 可信度」）。
 *
 * 钉住的契约：
 * - 分母禁止固定（raf += 64 不得回归），必须从 clock.stats 与 rAF 包装计数实计；
 * - --clock 模式走统一假钟（createThreePackWorld({ clock })＋trio.advance 驱动）；
 * - 0 回调时每千次耗时为 null，表格显示 N/A（不可计算，不伪造 0）；
 * - 总和＝各包之和＋未归属桶（未归属必须实计，不许默认 0）；
 * - 时间倒退、夹具提前退出、同一 rAF 回调重复触发都要显式报错。
 *
 * 负向变异纪律：环境变量 A06_BENCH_MODULE 指向临时变异副本时，本文件必须整体转红（拦截回归）。
 * 红测纪律：契约未实现时下列用例显式 assert.fail（红），不许 skip。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH_PATH = process.env.A06_BENCH_MODULE ||
  path.join(__dirname, '..', 'tests', 'perf-theme-bench.cjs');
const SRC = fs.readFileSync(BENCH_PATH, 'utf8');
/* 契约就绪判据：--clock 模式存在、固定分母移除、有 require.main 守卫（可安全 require）。 */
const CONTRACT_READY = SRC.includes("'--clock'") && !/raf \+= 64/.test(SRC) &&
  /require\.main\s*===\s*module/.test(SRC);
const loadBench = () => {
  delete require.cache[require.resolve(BENCH_PATH)];
  return require(BENCH_PATH);
};

test('source: 固定分母 raf += 64 禁止回归；--clock 与 require.main 守卫必须存在', () => {
  assert.ok(!/raf \+= 64/.test(SRC), '固定分母 raf += 64 回归：分母必须按实际 fired 回调实计（04「修正测量」）');
  assert.ok(SRC.includes("'--clock'"), '缺少 --clock 统一假钟模式');
  assert.ok(/require\.main\s*===\s*module/.test(SRC), 'bench 必须有 require.main 守卫，单测才可安全 require');
  assert.ok(/callbacksRun|stats\.fired/.test(SRC), '分母必须读 clock.stats 实计（callbacksRun）');
});

test('exports: 统一假钟契约导出面齐全', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现（--clock／实计分母缺失）');
  const bench = loadBench();
  for (const k of ['parseArgs', 'measureClockWindow', 'aggregateWindow', 'buildClockReport', 'formatTable', 'installRafCounter']) {
    assert.equal(typeof bench[k], 'function', '缺少导出 ' + k);
  }
  assert.ok(Array.isArray(bench.COMBOS) && bench.COMBOS.length === 8, '八组合清单必须保留');
});

test('parseArgs: --clock/--rounds/--pumps/--window-ms/--json 兼容旧命令面', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  const clocked = bench.parseArgs(['--clock', '--rounds', '3', '--pumps', '6', '--json', '/tmp/x.json']);
  assert.equal(clocked.clock, true);
  assert.equal(clocked.rounds, 3);
  assert.equal(clocked.pumps, 6);
  assert.equal(clocked.json, '/tmp/x.json');
  assert.ok(Number.isFinite(clocked.windowMs) && clocked.windowMs > 0, 'clock 模式必须有有限正的默认窗口');
  const legacy = bench.parseArgs(['--rounds', '5', '--pumps', '6']);
  assert.equal(legacy.clock, false, '不带 --clock 保持旧相对开销口径（兼容输出）');
});

test('aggregateWindow: 每千次实计回调耗时——0 回调为 null，非 0 按实计分母', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  const zero = bench.aggregateWindow({ combo: 'off', instances: 0, cpuMs: 12.5, fired: 0, simMs: 400, framesRun: 0, timersRun: 0, perInstance: [] }, { pumps: 1 });
  assert.equal(zero.fired, 0);
  assert.equal(zero.cpuPer1000Fired, null, '0 回调时每千次耗时不可计算，必须为 null（表格 N/A）');
  const some = bench.aggregateWindow({ combo: 'S', instances: 1, cpuMs: 14, fired: 7, simMs: 400, framesRun: 8, timersRun: 3, perInstance: [] }, { pumps: 1 });
  assert.equal(some.cpuPer1000Fired, 2000, 'cpu 14ms / 7 次实计回调 → 每千次 2000ms（分母实计，不是 64）');
  assert.ok(Math.abs(some.firedPerPump - 7) < 1e-9);
});

test('总和＝各包之和＋未归属桶：buildClockReport 的 fired 账目可核对', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  const sample = {
    combo: 'SFO', instances: 3, cpuMs: 10, fired: 30, simMs: 400, framesRun: 10, timersRun: 2,
    perInstance: [
      { themeId: 'snowtale', fired: 10, draw: 10, wakesAvailable: true },
      { themeId: 'frostrink', fired: 8, draw: 8, wakesAvailable: true },
      { themeId: 'obsidian', fired: 6, draw: null, wakesAvailable: false },
    ],
  };
  const rows = bench.buildClockReport([sample], { rounds: 1, pumps: 1, windowMs: 400 });
  const row = rows.find((r) => r.combo === 'SFO');
  assert.ok(row, 'SFO 行存在');
  const sumParts = row.perInstance.reduce((a, p) => a + (p.fired || 0), 0) + row.otherFired;
  assert.equal(sumParts, row.fired, '每包 fired 之和＋未归属桶必须等于总 fired（账目可核对）');
  assert.equal(row.otherFired, 6, '未归属桶必须实计（30−24），不许默认 0');
});

test('formatTable: null 计量显示 N/A', () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  const table = bench.formatTable([{ combo: 'off', instances: 0, cpuMsPerPump: 1, cpuMsPerPumpMin: 1, cpuMsPerPumpMax: 1, netCpuMsPerPump: 0, firedPerPump: 0, cpuPer1000Fired: null }]);
  assert.ok(table.includes('N/A'), '0 回调组合的每千次耗时必须显示 N/A');
});

test('measureClockWindow: 时间倒退必须显式报错', async () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  let step = 0;
  const trio = stubTrio({ now: () => (step++ === 0 ? 1000 : 500), advance: async () => { } });
  await assert.rejects(bench.measureClockWindow(trio, { pumps: 1, windowMs: 400 }), /倒退|backwards/i);
});

test('measureClockWindow: 夹具提前退出（advance 未到达目标时刻）必须显式报错', async () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  let step = 0;
  const trio = stubTrio({ now: () => (step++ === 0 ? 0 : 100), advance: async () => { } });
  await assert.rejects(bench.measureClockWindow(trio, { pumps: 1, windowMs: 400 }), /提前退出|early exit/i);
});

test('measureClockWindow: 同一 rAF 回调重复触发（multi-fire）必须显式报错', async () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  const registered = [];
  let now = 0;
  const trio = stubTrio({
    now: () => now,
    advance: async (ms) => {
      now += ms;
      /* 经被包装的 rAF 注册一拍回调，再在同一拍触发两次＝旧 pump 式多回调缺陷 */
      trio.dom.win.requestAnimationFrame(function tick() { });
      for (const fn of registered.slice()) { fn(now); fn(now); }
    },
  });
  trio.dom.win.requestAnimationFrame = (fn) => { registered.push(fn); return registered.length; };
  await assert.rejects(bench.measureClockWindow(trio, { pumps: 1, windowMs: 400 }), /重复|multi-fire/i);
});

test('clock 模式实跑：分母＝实计（包装计数与 clock.stats 一致），0 回调组合出 N/A', async () => {
  if (!CONTRACT_READY) assert.fail('A06 红：perf-theme-bench 统一假钟契约未实现');
  const bench = loadBench();
  const { createThreePackWorld } = require('./helpers/theme-three-pack.cjs');
  const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    bench.installRafCounter(trio.dom);   /* 挂载前安装实计包装（与 bench 主流程 createClockWorld 一致） */
    await trio.mountLiveInOrder(['snowtale']);
    await trio.waitUntil(() => {
      const rec = trio.instanceOfTheme('snowtale', 'live');
      return rec && trio.firstFrames(rec.instance).length >= 1;
    }, { label: 'snowtale ready+firstFrame' });
    const raw = await bench.measureClockWindow(trio, { pumps: 2, windowMs: 400 });
    assert.ok(raw.fired > 0, 'snowtale 单开窗口内必须有实计 rAF 回调');
    assert.equal(raw.fired, raw.statsCallbacksRun, '包装计数必须与 clock.stats.callbacksRun 实计一致（分母＝实计，双口径互证）');
    const row = bench.aggregateWindow(raw, { pumps: 2 });
    assert.equal(typeof row.cpuPer1000Fired, 'number', '有实计回调时每千次耗时必须可计算');
  } finally { trio.disposeSession(); }

  const offClock = createThemeTestClock();
  const offTrio = createThreePackWorld({ clock: offClock });
  try {
    const raw = await bench.measureClockWindow(offTrio, { pumps: 1, windowMs: 400 });
    assert.equal(raw.fired, 0, '全关组合窗口内无 rAF 回调');
    assert.equal(raw.statsCallbacksRun, 0);
    const row = bench.aggregateWindow(raw, { pumps: 1 });
    assert.equal(row.cpuPer1000Fired, null, '0 回调 → null');
    assert.ok(bench.formatTable([{ combo: 'off', instances: 0, cpuMsPerPump: 1, cpuMsPerPumpMin: 1, cpuMsPerPumpMax: 1, netCpuMsPerPump: 0, firedPerPump: 0, cpuPer1000Fired: row.cpuPer1000Fired }]).includes('N/A'));
  } finally { offTrio.disposeSession(); }
});

/* —— 桩夹具：只实现 measureClockWindow 所需面（clock.now／advance／dom.win／instanceOfTheme／diagRow）。 */
function stubTrio({ now, advance }) {
  return {
    clock: { now, stats: { callbacksRun: 0, framesRun: 0, timersRun: 0 } },
    dom: { win: { requestAnimationFrame: () => 0, cancelAnimationFrame: () => { } } },
    advance,
    instanceOfTheme: () => null,
    diagRow: () => null,
  };
}
