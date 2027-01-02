#!/usr/bin/env node
"use strict";
/* theme_r2_perf/run_abcd.cjs —— A/B/C/D 测量编排（04「量化和优化」；A06 独占，W1 只写工具＋桩自测）。
 *
 * 档位（profile）：
 * - A：当前 main（基线）；B：仅修生命周期；C：最终候选·兼容配置；D：同候选·最重支持配置。
 * - 旧 2.0 历史基线如可得另报（不在本编排内）。
 * - 前后同设备同配置、三轮交错 AB/BA、预热 15s 后测 60s。
 * - 【禁止】把 D 和默认档 A 直接比较推断回归：比较层拒绝跨支持档（evaluateComparison 抛错）。
 *
 * 场景轴（每轮每档）：
 * - 八组合联动开关（off/S/F/O/SF/SO/FO/SFO）；
 * - 状态：frozen／active／input／streaming／unfocused-visible；隐藏 10s 与 190s；休眠 300s 恢复。
 *
 * 指标（单列，禁止混计）：主线程与各 Worker 的 CPU ms/s 分列；帧间隔 p50/p95/p99；长任务；输入至绘制；
 * 布局读/写；rAF 唤醒；draw；GPU/合成（GPU 进程共用指标**不重复相加**进渲染进程合计）；RSS；堆；
 * 纹理估算；首帧；切换峰值；重复 IPC（合计时剔除 duplicate，不重复计）。
 *
 * 判据（相对同档 A）：三开可见空闲主线程 −20% 或自主唤醒 −30%，另一项不显著恶化；输入 p95 增幅
 * ≤ max(2ms, 5%)，相对全关差额 ≤ 4ms；首帧 p95 增幅 ≤ 10%。差异落入波动区间 → needsRetest（复测）。
 * 已接近零的指标报绝对值与原因，不承诺实测前收益；不得用默认关特效/缩场景/降画质/限帧伪造收益。
 *
 * 隐藏期纪律（写死在本编排里，违者抛错）：禁截图轮询、禁 CDP Runtime.evaluate 轮询、禁打开监视页签、
 * 禁保持前台的模拟标志。正常测与探针成本对照；性能轨迹与计数快照经 writeSnapshot／writeTrace 落盘。
 *
 * 驱动接口（W3 由 A07 的 scripts/theme_r2_iso 工具链提供实现；本文件只消费）：
 *   driver.launch(profileKey, comboIds) → handle
 *   driver.applyState(handle, state)     // 'frozen'|'active'|'input'|'streaming'|'unfocused'|'hidden'|'sleep'
 *   driver.sampleWindow(handle, sec)     → metrics（真实设备采样，含 mainThread/worker cpu、帧分位、计数差分）
 *   driver.counters(handle)              → 计数快照（落盘用）
 *   driver.terminate(handle)
 *
 * 用法（W3 实测）：node scripts/theme_r2_perf/run_abcd.cjs --driver <path> --out <dir> [--rounds 3]
 */
const fs = require('node:fs');
const path = require('node:path');

const PROFILES = {
  A: { id: 'A', tier: 'default', desc: '当前 main（基线）' },
  B: { id: 'B', tier: 'default', desc: '仅修生命周期（独立补丁重建）' },
  C: { id: 'C', tier: 'default', desc: '最终候选·兼容配置' },
  'A-heavy': { id: 'A-heavy', tier: 'heavy', desc: 'A 在最重支持档下的对照（D 的同档基线）' },
  D: { id: 'D', tier: 'heavy', desc: '同候选·最重支持配置（不与默认档 A 直接比较）' },
};

const COMBOS = ['off', 'S', 'F', 'O', 'SF', 'SO', 'FO', 'SFO'];

const STATES = ['frozen', 'active', 'input', 'streaming', 'unfocused'];

/* 隐藏期纪律：这些选项/驱动能力一经出现即拒绝执行（04：隐藏期禁截图轮询、Runtime.evaluate 轮询、监视页签、保持前台标志）。 */
const FORBIDDEN_OPTIONS = ['screenshotPollSec', 'runtimeEvaluatePollMs', 'monitorTab', 'keepForegroundFlag'];

const WARMUP_SEC = 15;
const MEASURE_SEC = 60;
const HIDDEN_SHORT_SEC = 10;
const HIDDEN_LONG_SEC = 190;
const SLEEP_RESUME_SEC = 300;

/* 目标判据（相对同档 A）。 */
const CRITERIA = {
  idleMainThreadGain: -0.20,        // 三开可见空闲主线程 −20%
  autonomousWakesGain: -0.30,       // 或自主唤醒 −30%
  otherMetricRegressCap: 0.05,      // 另一项不显著恶化（恶化 >5% 即不达标）
  inputP95AbsMs: 2,                 // 输入 p95 增幅 ≤ max(2ms, 5%)
  inputP95Rel: 0.05,
  inputP95VsAllOffMs: 4,            // 相对全关差额 ≤ 4ms
  firstFrameP95Rel: 0.10,           // 首帧 p95 增幅 ≤ 10%
};

function assertDiscipline(opts = {}) {
  for (const k of FORBIDDEN_OPTIONS) {
    if (opts[k] != null && opts[k] !== false) {
      throw new Error('隐藏期纪律违例：实验选项含 ' + k + '（禁截图轮询／Runtime.evaluate 轮询／监视页签／保持前台标志）');
    }
  }
  if (opts.driver && opts.driver.declares && opts.driver.declares()) {
    throw new Error('隐藏期纪律违例：驱动声明了禁止能力 ' + JSON.stringify(opts.driver.declares()));
  }
}

/* 一轮实验的段表：每档每组合 → 预热15s → 五状态各测 60s → 隐藏10s → 隐藏190s → 休眠300s恢复。
 * 隐藏/休眠段默认只做计数快照对照（探针成本对照由 probeCost 段标注），不采帧指标。 */
function buildRoundSegments({ measureSec = MEASURE_SEC, hiddenShortSec = HIDDEN_SHORT_SEC, hiddenLongSec = HIDDEN_LONG_SEC, sleepSec = SLEEP_RESUME_SEC } = {}) {
  const segments = [];
  segments.push({ kind: 'warmup', state: 'active', sec: WARMUP_SEC, sampled: false });
  for (const state of STATES) segments.push({ kind: 'measure', state, sec: measureSec, sampled: true });
  segments.push({ kind: 'hidden-short', state: 'hidden', sec: hiddenShortSec, sampled: false, countersOnly: true });
  segments.push({ kind: 'hidden-long', state: 'hidden', sec: hiddenLongSec, sampled: false, countersOnly: true });
  segments.push({ kind: 'sleep-resume', state: 'sleep', sec: sleepSec, sampled: false, countersOnly: true });
  segments.push({ kind: 'resume-check', state: 'active', sec: Math.min(10, measureSec), sampled: true });
  return segments;
}

/* 三轮交错：偶数轮 A→B，奇数轮 B→A（每档对内交错，抵消时序漂移）。 */
function interleaveOrder(pair, round) {
  return round % 2 === 0 ? pair.slice() : pair.slice().reverse();
}

/* 合法比较：仅同支持档，且必须含 A 侧基线（默认档 A 或 heavy 档 A-heavy）；
 * D 只与 A-heavy 比，默认档 A 与 D 的比较一律拒绝。 */
function evaluateComparison(aKey, bKey) {
  const a = PROFILES[aKey], b = PROFILES[bKey];
  if (!a || !b) throw new Error('未知档位：' + JSON.stringify([aKey, bKey]));
  if (aKey === bKey) throw new Error('同档无比较意义：' + aKey);
  if ((aKey === 'D' && bKey === 'A') || (aKey === 'A' && bKey === 'D')) {
    throw new Error('禁止把 D（最重支持档）和默认档 A 直接比较推断回归：需在同档（A-heavy vs D）下对比');
  }
  if (a.tier !== b.tier) throw new Error('跨支持档比较被拒绝：' + aKey + '(' + a.tier + ') vs ' + bKey + '(' + b.tier + ')');
  const base = [aKey, bKey].find((k) => k === 'A' || k === 'A-heavy');
  if (!base) throw new Error('比较对必须含 A 侧基线（A 或 A-heavy）：' + [aKey, bKey].join(' vs '));
  return { base, cand: [aKey, bKey].find((k) => k !== base) };
}

/* 指标合计：渲染进程 CPU＝主线程＋各 Worker；GPU 进程共用指标单列不重复相加；重复 IPC 剔除。 */
function rendererCpuMsPerSec(metrics) {
  const workers = metrics.workers || {};
  let sum = metrics.mainThreadCpuMsPerSec || 0;
  for (const k of Object.keys(workers)) sum += workers[k] || 0;
  return sum;   /* gpuCompositeCpuMsPerSec 刻意不进合计（GPU 进程共用，避免重复相加） */
}
function ipcOnce(metrics) {
  const ipc = metrics.ipc || {};
  return (ipc.total || 0) - (ipc.duplicate || 0);   /* 重复 IPC 不重复计 */
}

function median(xs) { const s = xs.slice().sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; }

/* 路径取值／赋值（扁平 'frame.p95' 形式）。 */
function pick(obj, path) {
  let cur = obj;
  for (const k of path.split('.')) { if (cur == null) return undefined; cur = cur[k]; }
  return cur;
}

/* 三轮 → 中位数与范围；波动区间＝max(同档三轮极差×1.5, 绝对地板)。 */
function summarizeWindows(windows) {
  const fields = ['mainThreadCpuMsPerSec', 'frame.p50', 'frame.p95', 'frame.p99', 'longTasks', 'inputToDrawP95',
    'layoutReads', 'layoutWrites', 'rafWakes', 'draws', 'gpuCompositeCpuMsPerSec', 'rssMB', 'heapMB', 'textureMB',
    'firstFrameMs', 'switchPeakMs', 'rendererCpuMsPerSec', 'ipcOnce'];
  const withDerived = windows.map((w) => Object.assign({}, w, {
    rendererCpuMsPerSec: rendererCpuMsPerSec(w),
    ipcOnce: ipcOnce(w),
  }));
  const out = {};
  for (const f of fields) {
    const xs = withDerived.map((w) => pick(w, f)).filter((v) => typeof v === 'number');
    if (!xs.length) { out[f] = null; continue; }
    out[f] = { median: median(xs), min: Math.min(...xs), max: Math.max(...xs) };
  }
  out.samples = windows.length;
  return out;
}

function noiseBand(baseSummary, field) {
  const s = baseSummary[field];
  if (!s) return null;
  const floor = field.includes('Cpu') || field === 'longTasks' || field === 'rafWakes' || field === 'draws' ? 0.05 : 0.5;
  return Math.max((s.max - s.min) * 1.5, floor);
}

/* 三开可见空闲（active 态、SFO 组合窗口）相对同档 A 的判据评估。 */
function evaluateCriteria(cand, base, allOff, { band = null } = {}) {
  const idleMain = { cand: cand.mainThreadCpuMsPerSec.median, base: base.mainThreadCpuMsPerSec.median };
  const wakes = { cand: cand.rafWakes.median, base: base.rafWakes.median };
  const nearZero = (v) => v <= 0.5;   // 已接近零：报绝对值，不再按百分比要求
  const idleGain = nearZero(idleMain.base) ? null : (idleMain.cand - idleMain.base) / idleMain.base;
  const wakesGain = nearZero(wakes.base) ? null : (wakes.cand - wakes.base) / wakes.base;
  const idleGoal = idleGain != null && idleGain <= CRITERIA.idleMainThreadGain;
  const wakesGoal = wakesGain != null && wakesGain <= CRITERIA.autonomousWakesGain;
  const otherRegressed = (idleGoal ? (wakesGain != null && wakesGain > CRITERIA.otherMetricRegressCap && !nearZero(wakes.base))
    : (idleGain != null && idleGain > CRITERIA.otherMetricRegressCap && !nearZero(idleMain.base)));
  const inputCap = Math.max(CRITERIA.inputP95AbsMs, CRITERIA.inputP95Rel * base.inputToDrawP95.median);
  const inputDelta = cand.inputToDrawP95.median - base.inputToDrawP95.median;
  const inputOk = inputDelta <= inputCap;
  const vsAllOff = allOff ? cand.inputToDrawP95.median - allOff.inputToDrawP95.median : null;
  const inputAllOffOk = vsAllOff == null ? null : vsAllOff <= CRITERIA.inputP95VsAllOffMs;
  const firstDelta = cand.firstFrameMs.median - base.firstFrameMs.median;
  const firstOk = firstDelta <= CRITERIA.firstFrameP95Rel * base.firstFrameMs.median;
  return {
    idleMainThread: { base: idleMain.base, cand: idleMain.cand, gain: idleGain, goal: idleGoal, nearZero: nearZero(idleMain.base) },
    autonomousWakes: { base: wakes.base, cand: wakes.cand, gain: wakesGain, goal: wakesGoal, nearZero: nearZero(wakes.base) },
    otherNotSignificantlyWorse: !otherRegressed,
    inputToDrawP95: { base: base.inputToDrawP95.median, cand: cand.inputToDrawP95.median, delta: inputDelta, cap: inputCap, goal: inputOk },
    inputVsAllOff: { delta: vsAllOff, cap: CRITERIA.inputP95VsAllOffMs, goal: inputAllOffOk },
    firstFrameP95: { base: base.firstFrameMs.median, cand: cand.firstFrameMs.median, delta: firstDelta, goal: firstOk },
    pass: (idleGoal || wakesGoal) && !otherRegressed && inputOk && (inputAllOffOk !== false) && firstOk,
    needsRetest: band == null ? null : band,
  };
}

/* 差异是否落入波动区间（需复测）。 */
function diffNeedsRetest(baseSummary, candSummary, field) {
  const a = baseSummary[field], b = candSummary[field];
  if (!a || !b) return false;
  const band = noiseBand(baseSummary, field);
  if (band == null) return false;
  return Math.abs(b.median - a.median) <= band;
}

/* 快照／轨迹落盘接口（性能轨迹与计数快照；探针成本对照文件同样走这里）。 */
function writeSnapshot(dir, name, obj) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  return file;
}
function writeTrace(dir, name, chunks) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, chunks.join('\n') + '\n', 'utf8');
  return file;
}

/* 单轮单档单组合执行：段表驱动（driver 注入；W3 接 A07 的 theme_r2_iso）。 */
async function runProfileComboRound(driver, { profile, combo, round, outDir, measureSec } = {}) {
  assertDiscipline({ driver });
  const handle = await driver.launch(profile, combo);
  const windows = [];
  try {
    for (const seg of buildRoundSegments({ measureSec })) {
      await driver.applyState(handle, seg.state);
      if (seg.sampled) {
        const metrics = await driver.sampleWindow(handle, seg.sec);
        /* 恢复检查段单列 state（不与 active 测量段混计） */
        windows.push(Object.assign({ combo, state: seg.kind === 'resume-check' ? 'resume-check' : seg.state, profile, round }, metrics));
      } else {
        const counters = await driver.counters(handle);
        writeSnapshot(outDir, `counters-${profile}-${combo}-r${round}-${seg.kind}.json`, { seg: seg.kind, sec: seg.sec, counters });
      }
    }
  } finally {
    await driver.terminate(handle);
  }
  return windows;
}

/* 完整实验：pair（如 ['A','B']）× 8 组合 × rounds 轮交错；汇总范围报告＋判据。 */
async function runExperiment(driver, { pair = ['A', 'B'], combos = COMBOS, rounds = 3, outDir = null, measureSec = MEASURE_SEC } = {}) {
  assertDiscipline({ driver });
  const { base, cand } = evaluateComparison(pair[0], pair[1]);   // 档位合法性前置校验（D vs 默认 A 直接拒绝）
  const byKey = {};   // 'A|SFO|active' → [windows]
  for (let r = 0; r < rounds; r++) {
    for (const profile of interleaveOrder(pair, r)) {
      for (const combo of combos) {
        const windows = await runProfileComboRound(driver, { profile, combo, round: r, outDir: outDir || ('.'), measureSec });
        for (const w of windows) { (byKey[profile + '|' + combo + '|' + w.state] = byKey[profile + '|' + combo + '|' + w.state] || []).push(w); }
      }
    }
  }
  const summaries = {};
  for (const [key, wins] of Object.entries(byKey)) summaries[key] = summarizeWindows(wins);
  const report = { pair, rounds, combos, measureSec, generatedAt: new Date().toISOString(), summaries, comparisons: [] };
  for (const combo of combos) {
    for (const state of STATES) {
      const baseKey = base + '|' + combo + '|' + state;
      const candKey = cand + '|' + combo + '|' + state;
      if (!summaries[baseKey] || !summaries[candKey]) continue;
      const retestFields = ['mainThreadCpuMsPerSec', 'frame.p95', 'rafWakes', 'rendererCpuMsPerSec']
        .filter((f) => diffNeedsRetest(summaries[baseKey], summaries[candKey], f));
      const cmp = { combo, state, base: baseKey, cand: candKey, needsRetest: retestFields };
      if (combo === 'SFO' && state === 'active') {
        cmp.criteria = evaluateCriteria(summaries[candKey], summaries[baseKey], summaries[base + '|off|active'], { band: retestFields.length ? retestFields : null });
      }
      report.comparisons.push(cmp);
    }
  }
  if (outDir) writeSnapshot(outDir, 'abcd-report.json', report);
  return report;
}

module.exports = {
  PROFILES, COMBOS, STATES, FORBIDDEN_OPTIONS, CRITERIA,
  WARMUP_SEC, MEASURE_SEC, HIDDEN_SHORT_SEC, HIDDEN_LONG_SEC, SLEEP_RESUME_SEC,
  assertDiscipline, buildRoundSegments, interleaveOrder, evaluateComparison,
  rendererCpuMsPerSec, ipcOnce, summarizeWindows, noiseBand, evaluateCriteria, diffNeedsRetest,
  writeSnapshot, writeTrace, runProfileComboRound, runExperiment, median, pick,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || !args.includes('--driver')) {
    console.log('Usage: node scripts/theme_r2_perf/run_abcd.cjs --driver <path> --out <dir> [--rounds 3]\n（W1 无驱动实现：仅库＋桩自测；W3 由 A07 的 theme_r2_iso 工具链提供 driver）');
    process.exit(args.includes('--driver') ? 0 : 2);
  }
  console.error('run_abcd: W1 未接设备驱动；W3 在隔离实例上执行（主代理通知后）。');
  process.exit(2);
}
