#!/usr/bin/env node
"use strict";
/* theme_r2_perf/selftest_abcd.cjs —— run_abcd.cjs 桩自测（W1；不占设备，不连任何 CDP 端口）。
 *
 * 覆盖（04「量化和优化」工具面）：目标选择（档位/比较对拒绝）、采样窗口（预热→测量→隐藏计数快照→恢复）、
 * 指标汇总（中位数与范围；GPU 共用不重复相加；重复 IPC 不重复计）、范围报告（三轮范围＋波动区间需复测）、
 * 判据数学（主线程 −20%／唤醒 −30%、输入 p95、首帧 p95）、隐藏期纪律（禁止选项即拒）、D vs 默认 A 拒绝。
 * 全部走内存桩驱动（采样即时返回、无真实时延），退出码 0=通过、1=失败。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const abcd = require('./run_abcd.cjs');

const checks = [];
function check(name, fn) { checks.push([name, fn]); }

/* —— 桩驱动：模拟 CDP 驱动的接口形状（launch 校验显式 port/target 且唯一；采样即时返回带轮次抖动的指标）。 */
function makeStubDriver() {
  const calls = { launch: [], states: [], samples: 0, terminated: 0 };
  return {
    calls,
    port: 9405,
    target: 'app.asar/out/renderer',
    declares: () => null,   // 未声明任何禁止能力
    _targets: [{ id: 'T1', url: 'file:///x/app.asar/out/renderer/index.html', type: 'page' }],
    selectTarget(spec) {   // 与探针同语义的独占目标选择（桩）
      const m = this._targets.filter((t) => t.id === spec || t.url.includes(spec));
      if (m.length !== 1) throw new Error('目标必须唯一且匹配（实际 ' + m.length + ' 个）');
      return m[0];
    },
    async launch(profile, combo) {
      this.selectTarget(this.target);   // 每次挂载前重验目标（导航/重载后身份变化即停）
      const handle = { profile, combo, seq: calls.launch.length };
      calls.launch.push(handle);
      return handle;
    },
    async applyState(handle, state) { calls.states.push([handle.profile, handle.combo, state]); },
    async sampleWindow(handle, sec) {
      calls.samples++;
      const roundJitter = (handle.seq % 2) * 0.4 + 0.2;   // 轮次间抖动 → 范围非零
      const gain = handle.profile === 'A' || handle.profile === 'A-heavy' ? 0 : 1;
      return {
        mainThreadCpuMsPerSec: (handle.profile === 'A-heavy' ? 12 : 10) - gain * 3 + roundJitter,
        workers: { horizonWorker: 2 + roundJitter, rippleWorker: 1.5 },
        frame: { p50: 16.7, p95: 33 - gain * 2 + roundJitter, p99: 50 },
        longTasks: 1 + (gain ? 0 : 1),
        inputToDrawP95: 20 + (gain ? 0 : 1) + roundJitter,
        layoutReads: 7, layoutWrites: 3,
        rafWakes: 60 - gain * 25 + roundJitter,
        draws: 58 - gain * 10,
        gpuCompositeCpuMsPerSec: 4,   // GPU 进程共用：不进渲染进程合计
        rssMB: 120 + roundJitter, heapMB: 60, textureMB: 90,
        firstFrameMs: 180 - gain * 10 + roundJitter,
        switchPeakMs: 90,
        ipc: { total: 50, duplicate: 5 },   // 重复 IPC 不重复计
      };
    },
    async counters() { return { ok: 1 }; },
    async terminate() { calls.terminated++; },
  };
}

check('目标选择：合法比较对（A-B／A-C／A-heavy-D）解析为以 A 侧为基线', () => {
  assert.deepEqual(abcd.evaluateComparison('A', 'B'), { base: 'A', cand: 'B' });
  assert.deepEqual(abcd.evaluateComparison('B', 'A'), { base: 'A', cand: 'B' });
  assert.deepEqual(abcd.evaluateComparison('A-heavy', 'D'), { base: 'A-heavy', cand: 'D' });
});

check('目标选择：D vs 默认档 A 直接拒绝；跨支持档拒绝；未知档位拒绝', () => {
  assert.throws(() => abcd.evaluateComparison('A', 'D'), /禁止把 D/);
  assert.throws(() => abcd.evaluateComparison('D', 'A'), /禁止把 D/);
  assert.throws(() => abcd.evaluateComparison('C', 'D'), /跨支持档/);
  assert.throws(() => abcd.evaluateComparison('A', 'X'), /未知档位/);
  assert.throws(() => abcd.evaluateComparison('C', 'B'), /必须含 A 侧基线/);
});

check('采样窗口：预热15s→五状态各测→隐藏10/190s与休眠300s只做计数快照→恢复检查', async () => {
  const driver = makeStubDriver();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abcd-selftest-'));
  const windows = await abcd.runProfileComboRound(driver, { profile: 'A', combo: 'SFO', round: 0, outDir: dir, measureSec: 1 });
  const segs = abcd.buildRoundSegments();
  assert.equal(segs[0].kind, 'warmup');
  assert.equal(segs[0].sec, abcd.WARMUP_SEC);
  assert.equal(segs[0].sampled, false, '预热不采样');
  assert.equal(segs.filter((s) => s.sampled).length, abcd.STATES.length + 1, '五状态＋恢复检查被采样');
  assert.equal(windows.length, abcd.STATES.length + 1);
  assert.equal(segs.find((s) => s.kind === 'hidden-short').sec, 10);
  assert.equal(segs.find((s) => s.kind === 'hidden-long').sec, 190);
  assert.equal(segs.find((s) => s.kind === 'sleep-resume').sec, 300);
  const counterFiles = fs.readdirSync(dir).filter((f) => f.startsWith('counters-'));
  assert.ok(counterFiles.length >= 4, '隐藏/休眠段计数快照落盘（探针成本对照接口）');
  fs.rmSync(dir, { recursive: true, force: true });
});

check('指标汇总：GPU 共用不进渲染合计；重复 IPC 不重复计；中位数与范围成立', () => {
  const sum = abcd.summarizeWindows([mk(10, 60), mk(12, 66), mk(8, 54)]);
  assert.equal(sum.samples, 3);
  assert.equal(sum.mainThreadCpuMsPerSec.median, 10);
  assert.equal(sum.mainThreadCpuMsPerSec.min, 8);
  assert.equal(sum.mainThreadCpuMsPerSec.max, 12);
  assert.equal(sum.rendererCpuMsPerSec.median, abcd.rendererCpuMsPerSec(mk(10, 60)), '渲染合计=主线程+Workers');
  const w = mk(10, 60);
  assert.equal(abcd.rendererCpuMsPerSec(w), 10 + 2 + 1.5, 'GPU 4 不重复相加');
  assert.equal(abcd.ipcOnce(w), 45, '重复 IPC 5 被剔除');
  function mk(main, wakes) {
    return stubMetrics(main, wakes);
  }
});

check('范围报告：runExperiment 交错 AB/BA、三轮范围、needsRetest 标记、SFO 判据附上', async () => {
  const driver = makeStubDriver();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abcd-selftest-'));
  const report = await abcd.runExperiment(driver, { pair: ['A', 'B'], rounds: 2, outDir: dir, measureSec: 1 });
  const launched = driver.calls.launch.map((h) => h.profile);
  assert.deepEqual(launched.slice(0, 8), Array(8).fill('A'), '第 0 轮先 A');
  assert.deepEqual(launched.slice(8, 16), Array(8).fill('B'), '第 0 轮后 B');
  assert.deepEqual(launched.slice(16, 24), Array(8).fill('B'), '第 1 轮交错先 B');
  assert.deepEqual(launched.slice(24, 32), Array(8).fill('A'), '第 1 轮交错后 A');
  const key = 'A|SFO|active';
  assert.equal(report.summaries[key].samples, 2);
  assert.ok(report.summaries[key].mainThreadCpuMsPerSec.max >= report.summaries[key].mainThreadCpuMsPerSec.median);
  const sfo = report.comparisons.find((c) => c.combo === 'SFO' && c.state === 'active');
  assert.ok(sfo && sfo.criteria, 'SFO·active 挂判据');
  assert.ok(fs.existsSync(path.join(dir, 'abcd-report.json')), '报告落盘');
  fs.rmSync(dir, { recursive: true, force: true });
});

check('判据数学：−20%/−30% 达标线、输入 p95 双上限、首帧 10%、近零指标按绝对值', () => {
  const base = stubMetrics(10, 60, { inputToDrawP95: 20, firstFrameMs: 200 });
  const allOff = stubMetrics(2, 10, { inputToDrawP95: 18, firstFrameMs: 100 });
  const good = stubMetrics(7.5, 40, { inputToDrawP95: 21, firstFrameMs: 205 });   // −25% 主线程，唤醒 −33%，输入 +1ms
  let r = abcd.evaluateCriteria(abcd.summarizeWindows([good]), abcd.summarizeWindows([base]), abcd.summarizeWindows([allOff]));
  assert.equal(r.idleMainThread.goal, true);
  assert.equal(r.autonomousWakes.goal, true);
  assert.equal(r.inputToDrawP95.goal, true, '+1ms ≤ max(2ms, 5%)');
  assert.equal(r.firstFrameP95.goal, true, '+2.5% ≤ 10%');
  assert.equal(r.pass, true);
  const badInput = stubMetrics(7.5, 40, { inputToDrawP95: 26, firstFrameMs: 205 });   // 输入 +6ms > cap 2ms
  r = abcd.evaluateCriteria(abcd.summarizeWindows([badInput]), abcd.summarizeWindows([base]), abcd.summarizeWindows([allOff]));
  assert.equal(r.inputToDrawP95.goal, false);
  assert.equal(r.pass, false);
  const badFirst = stubMetrics(7.5, 40, { inputToDrawP95: 21, firstFrameMs: 240 });   // 首帧 +20% > 10%
  r = abcd.evaluateCriteria(abcd.summarizeWindows([badFirst]), abcd.summarizeWindows([base]), abcd.summarizeWindows([allOff]));
  assert.equal(r.firstFrameP95.goal, false);
  const nearZero = stubMetrics(0.3, 60, { inputToDrawP95: 20, firstFrameMs: 200 });
  const candVsNearZero = stubMetrics(0.4, 40, { inputToDrawP95: 21, firstFrameMs: 205 });
  r = abcd.evaluateCriteria(abcd.summarizeWindows([candVsNearZero]), abcd.summarizeWindows([nearZero]), abcd.summarizeWindows([allOff]));
  assert.equal(r.idleMainThread.nearZero, true, '基线近零→报绝对值不按百分比');
  assert.equal(r.idleMainThread.goal, false);
  assert.equal(r.autonomousWakes.goal, true);
  assert.equal(r.pass, true, '另一项达标即可');
});

check('波动区间：差异落入三轮范围×1.5 → needsRetest', () => {
  const base = abcd.summarizeWindows([stubMetrics(10, 60), stubMetrics(10.6, 61), stubMetrics(9.4, 59)]);
  const close = abcd.summarizeWindows([stubMetrics(10.2, 60)]);
  const far = abcd.summarizeWindows([stubMetrics(6, 60)]);
  assert.equal(abcd.diffNeedsRetest(base, close, 'mainThreadCpuMsPerSec'), true, '0.2 落在 band 内→需复测');
  assert.equal(abcd.diffNeedsRetest(base, far, 'mainThreadCpuMsPerSec'), false, '4 超出 band→结论可用');
});

check('隐藏期纪律：禁止选项与声明能力一律抛错', async () => {
  assert.throws(() => abcd.assertDiscipline({ screenshotPollSec: 2 }), /隐藏期纪律违例/);
  assert.throws(() => abcd.assertDiscipline({ runtimeEvaluatePollMs: 500 }), /隐藏期纪律违例/);
  assert.throws(() => abcd.assertDiscipline({ monitorTab: true }), /隐藏期纪律违例/);
  assert.throws(() => abcd.assertDiscipline({ keepForegroundFlag: true }), /隐藏期纪律违例/);
  const bad = makeStubDriver();
  bad.declares = () => ['screencast'];
  assert.throws(() => abcd.assertDiscipline({ driver: bad }), /隐藏期纪律违例/);
  await assert.rejects(() => abcd.runExperiment(makeStubDriver(), { pair: ['A', 'D'] }), /禁止把 D/, 'runExperiment 也拒绝 D vs 默认 A');
});

check('写前快照接口：writeSnapshot/writeTrace 落盘可读回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abcd-selftest-'));
  const f = abcd.writeSnapshot(dir, 'x.json', { a: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { a: 1 });
  const t = abcd.writeTrace(dir, 't.jsonl', ['line1', 'line2']);
  assert.equal(fs.readFileSync(t, 'utf8'), 'line1\nline2\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

function stubMetrics(main, wakes, over = {}) {
  return Object.assign({
    mainThreadCpuMsPerSec: main,
    workers: { horizonWorker: 2, rippleWorker: 1.5 },
    frame: { p50: 16.7, p95: 33, p99: 50 },
    longTasks: 1,
    inputToDrawP95: 20,
    layoutReads: 7, layoutWrites: 3,
    rafWakes: wakes,
    draws: 58,
    gpuCompositeCpuMsPerSec: 4,
    rssMB: 120, heapMB: 60, textureMB: 90,
    firstFrameMs: 200,
    switchPeakMs: 90,
    ipc: { total: 50, duplicate: 5 },
  }, over);
}

(async () => {
  let failed = 0;
  for (const [name, fn] of checks) {
    try {
      await fn();
      console.log('✔ ' + name);
    } catch (e) {
      failed++;
      console.error('✖ ' + name + '\n  ' + (e && e.message || e));
    }
  }
  console.log(`${checks.length - failed}/${checks.length} passed`);
  process.exit(failed ? 1 : 0);
})();
