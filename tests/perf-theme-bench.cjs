'use strict';
/* Theme Engine 2.1 · 夹具级三包脚本成本探针（08-VERIFY「无可用现场时补可复跑采集脚本」；04「修正测量」修订）。
 *
 * 两种口径，同一驱动：
 * - --clock（统一假钟，推荐）：createThreePackWorld({ clock })＋createThemeTestClock，驱动只有 trio.advance(ms)
 *   一个推时入口；分母全部实计——rAF 回调数来自「包装计数 × clock.stats.callbacksRun」双口径互证，
 *   每包归属读 window.__raxThemeDiags[instance]().wakes（IF-R2.0 §4a；A02–A04 落地前 wakesAvailable=false、
 *   未归属计入 otherFired 实计桶，绝不默认 0）。旧代码与新代码必须用同一份驱动对比，禁止两种计量口径。
 * - 兼容模式（无 --clock）：旧相对开销口径——非拨钟世界＋pump 驱动，净开销（减全关底噪）与每拍 CPU 可与历史
 *   数字对齐；rAF 分母同样改为实计（旧版固定 64 次分母是 01-REVIEW P1 可信度反例，禁止回归）。
 *
 * 口径与边界（报告时必须一并写明）：
 * - 这是「同一驱动下的 JS 脚本成本」：Pixi 用桩包、FrostRink 画进桩 2D 上下文、Obsidian 的 Worker 是
 *   假 Worker——不含真实 GPU／合成器／Worker 线程时间，不能代替真机 Electron 轨迹。
 * - --clock 模式时间轴统一后可报「每千次实计回调」与「每模拟秒」（标注 simulated 轴）；停用 0 回调时
 *   每千次耗时不可计算，输出 null、表格显示 N/A。
 * - 跨设备不比；同设备 A／B 对照要交错多轮、报中位数与范围。
 *
 * 用法：
 *   node tests/perf-theme-bench.cjs --clock [--rounds 5] [--pumps 6] [--window-ms 400] [--json <path>]
 *   node tests/perf-theme-bench.cjs [--rounds 5] [--pumps 6] [--json <path>]      （兼容旧相对开销口径）
 */
const fs = require('node:fs');
const path = require('node:path');
const { createThreePackWorld, THEME_IDS } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

const COMBOS = [
  { id: 'off', ids: [] },
  { id: 'S', ids: ['snowtale'] }, { id: 'F', ids: ['frostrink'] }, { id: 'O', ids: ['obsidian'] },
  { id: 'SF', ids: ['snowtale', 'frostrink'] }, { id: 'SO', ids: ['snowtale', 'obsidian'] }, { id: 'FO', ids: ['frostrink', 'obsidian'] },
  { id: 'SFO', ids: ['snowtale', 'frostrink', 'obsidian'] },
];

function parseArgs(argv) {
  const num = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && Number.isFinite(+argv[i + 1]) ? +argv[i + 1] : dflt; };
  const str = (name) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? String(argv[i + 1]) : null; };
  return {
    clock: argv.includes('--clock'),
    rounds: num('--rounds', 5),
    pumps: num('--pumps', 6),
    windowMs: num('--window-ms', 400),
    json: str('--json'),
  };
}

/* rAF 实计包装：登记即包一层「同一 id 只许触发一次」的守卫（旧 pump 式多回调/重复触发当场抛错），
 * 并累计实计触发数。返回计数器 { fired, byId }；幂等（已装则返回既有计数器）。 */
function installRafCounter(domOrWin) {
  const win = domOrWin && domOrWin.win ? domOrWin.win : domOrWin;
  if (!win || typeof win.requestAnimationFrame !== 'function') throw new Error('installRafCounter: 目标没有 requestAnimationFrame');
  if (win.requestAnimationFrame.__rafCounter) return win.requestAnimationFrame.__rafCounter;
  const original = win.requestAnimationFrame;
  const counter = { fired: 0, byId: new Map() };
  const wrapped = function (fn) {
    if (typeof fn !== 'function') return original.call(win, fn);
    let id = 0;
    let done = false;
    const guarded = (t) => {
      if (done) throw new Error('rAF 回调重复触发（multi-fire）：id=' + id + '（旧 pump 式多回调缺陷，禁止用于计量）');
      done = true;
      counter.fired++;
      return fn(t);
    };
    id = original.call(win, guarded);
    counter.byId.set(id, fn);
    return id;
  };
  wrapped.__rafCounter = counter;
  win.requestAnimationFrame = wrapped;
  return counter;
}

/* 拨钟推进唯一入口：重入守卫（上一次未完成即再调＝clock reentry）。A01 的 IF-R2.0 夹具落地后
 * 夹具自身也会抛 clock reentry，本守卫向后兼容、不与之冲突。 */
let advanceInFlight = false;
async function advanceGuarded(trio, ms) {
  if (advanceInFlight) throw new Error('clock reentry: 上一次 advance 未完成即再次推进');
  advanceInFlight = true;
  try { return await trio.advance(ms); } finally { advanceInFlight = false; }
}

/* 统一假钟测一个窗口（pumps 拍 × windowMs 模拟毫秒）。预热由调用方负责；本函数只做计量与核对：
 * - clock.now() 单调（倒退即抛）；
 * - 每拍累计 Δ 必须精确等于 (i+1)*windowMs（夹具提前退出/过冲即抛）；
 * - 包装计数 === clock.stats.callbacksRun 增量（旁路/未记账回调即抛）；
 * - 每包 wakes 增量之和 ≤ 总实计，差额进 otherFired 实计桶（不可归属不许填 0）。 */
async function measureClockWindow(trio, { pumps = 1, windowMs = 400 } = {}) {
  if (!trio || !trio.clock || typeof trio.clock.now !== 'function' || typeof trio.advance !== 'function') {
    throw new Error('measureClockWindow 需要拨钟模式夹具（createThreePackWorld({ clock })）');
  }
  const counter = installRafCounter(trio.dom);
  const liveInstances = () => THEME_IDS.map((id) => trio.instanceOfTheme(id, 'live')).filter(Boolean);
  const snapshotDiags = () => liveInstances().map((rec) => {
    let row = null;
    try { row = trio.diagRow ? trio.diagRow(rec.instance) : null; } catch (e) { row = null; }
    const wakes = row && row.wakes && typeof row.wakes === 'object' ? row.wakes : null;
    return {
      themeId: rec.themeId, instance: rec.instance, wakesAvailable: !!wakes,
      scheduled: wakes ? wakes.scheduled : null, fired: wakes ? wakes.fired : null, draw: wakes ? wakes.draw : null,
      layout: wakes ? wakes.layout : null, workerTicks: wakes ? wakes.workerTicks : null, ipc: wakes ? wakes.ipc : null,
    };
  });
  const statsOf = () => ({
    callbacksRun: trio.clock.stats.callbacksRun,
    framesRun: trio.clock.stats.framesRun,
    timersRun: trio.clock.stats.timersRun,
  });
  const d0 = snapshotDiags();
  const s0 = statsOf();
  const firedAtStart = counter.fired;
  const t0 = trio.clock.now();
  let lastNow = t0;
  const c0 = process.cpuUsage();
  for (let i = 0; i < pumps; i++) {
    await advanceGuarded(trio, windowMs);
    const now = trio.clock.now();
    if (now < lastNow) throw new Error('夹具时钟时间倒退：' + lastNow + ' → ' + now + '（clock.now() 必须单调）');
    lastNow = now;
    if (now - t0 !== (i + 1) * windowMs) {
      throw new Error('夹具提前退出/过冲：第 ' + (i + 1) + ' 拍后累计 Δ=' + (now - t0) + 'ms，期望精确 ' + ((i + 1) * windowMs) + 'ms');
    }
  }
  const c1 = process.cpuUsage(c0);
  const simMs = lastNow - t0;
  const fired = counter.fired - firedAtStart;
  const s1 = statsOf();
  const statsCallbacksRun = s1.callbacksRun - s0.callbacksRun;
  if (statsCallbacksRun !== fired) {
    throw new Error('未记账/旁路 rAF 回调：包装计数 ' + fired + ' ≠ clock.stats.callbacksRun 增量 ' + statsCallbacksRun);
  }
  const d1 = snapshotDiags();
  const perInstance = d1.map((cur, idx) => {
    const prev = d0[idx];
    const delta = (k) => (cur[k] == null || prev[k] == null ? null : cur[k] - prev[k]);
    return {
      themeId: cur.themeId, wakesAvailable: cur.wakesAvailable,
      scheduled: delta('scheduled'), fired: delta('fired'), draw: delta('draw'),
      layout: delta('layout'), workerTicks: delta('workerTicks'), ipc: delta('ipc'),
    };
  });
  const attributedFired = perInstance.reduce((a, p) => a + (p.fired || 0), 0);
  if (attributedFired > fired) throw new Error('每包 fired 之和 ' + attributedFired + ' > 总实计 ' + fired + '（计数口径冲突）');
  return {
    cpuMs: (c1.user + c1.system) / 1000, simMs, fired, statsCallbacksRun,
    framesRun: s1.framesRun - s0.framesRun, timersRun: s1.timersRun - s0.timersRun,
    perInstance, otherFired: fired - attributedFired, instances: liveInstances().length,
  };
}

/* 单窗口 → 汇报行：0 回调时每千次耗时为 null（不可计算），每模拟秒与每拍照常输出。 */
function aggregateWindow(raw, { pumps = 1 } = {}) {
  const attributed = (raw.perInstance || []).reduce((a, p) => a + (p.fired || 0), 0);
  return {
    combo: raw.combo, instances: raw.instances, pumps,
    cpuMs: +raw.cpuMs.toFixed(3), cpuMsPerPump: +(raw.cpuMs / pumps).toFixed(3),
    simMs: raw.simMs, simMsPerPump: +(raw.simMs / pumps).toFixed(1),
    fired: raw.fired, firedPerPump: +(raw.fired / pumps).toFixed(2),
    timersRunPerPump: +((raw.timersRun || 0) / pumps).toFixed(2),
    cpuPer1000Fired: raw.fired > 0 ? +((raw.cpuMs * 1000) / raw.fired).toFixed(3) : null,
    cpuPerSimSecond: raw.simMs > 0 ? +((raw.cpuMs * 1000) / raw.simMs).toFixed(3) : null,
    perInstance: raw.perInstance || [],
    otherFired: raw.otherFired != null ? raw.otherFired : raw.fired - attributed,
  };
}

const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const med2 = (xs) => (xs.length ? +median(xs).toFixed(3) : null);
const nonNull = (xs) => xs.filter((v) => v != null);

/* rawList（跨轮的原始窗口）→ 每组合一行：中位数＋范围；账目恒等式 fired = Σ每包 + otherFired 逐轮成立。 */
function buildClockReport(rawList, { rounds, pumps, windowMs }) {
  const byCombo = new Map();
  for (const raw of rawList) {
    if (!byCombo.has(raw.combo)) byCombo.set(raw.combo, []);
    byCombo.get(raw.combo).push(aggregateWindow(raw, { pumps }));
  }
  const off = byCombo.get('off') || [];
  const offMed = off.length ? median(off.map((w) => w.cpuMsPerPump)) : 0;
  const rows = [];
  for (const [combo, wins] of byCombo) {
    const perInstance = (wins[0].perInstance || []).map((p, idx) => ({
      themeId: p.themeId,
      wakesAvailable: wins.every((w) => w.perInstance[idx] && w.perInstance[idx].wakesAvailable),
      scheduled: med2(nonNull(wins.map((w) => w.perInstance[idx] && w.perInstance[idx].scheduled))),
      fired: med2(nonNull(wins.map((w) => w.perInstance[idx] && w.perInstance[idx].fired))),
      draw: med2(nonNull(wins.map((w) => w.perInstance[idx] && w.perInstance[idx].draw))),
      ipc: med2(nonNull(wins.map((w) => w.perInstance[idx] && w.perInstance[idx].ipc))),
    }));
    rows.push({
      combo, instances: wins[0].instances, rounds: wins.length,
      cpuMsPerPump: med2(wins.map((w) => w.cpuMsPerPump)),
      cpuMsPerPumpMin: Math.min(...wins.map((w) => w.cpuMsPerPump)),
      cpuMsPerPumpMax: Math.max(...wins.map((w) => w.cpuMsPerPump)),
      netCpuMsPerPump: combo === 'off' ? 0 : +((median(wins.map((w) => w.cpuMsPerPump)) - offMed)).toFixed(3),
      simMsPerWindow: windowMs * pumps,
      fired: med2(wins.map((w) => w.fired)),
      firedPerPump: med2(wins.map((w) => w.firedPerPump)),
      timersRunPerPump: med2(wins.map((w) => w.timersRunPerPump)),
      cpuPer1000Fired: med2(nonNull(wins.map((w) => w.cpuPer1000Fired))),
      cpuPerSimSecond: med2(wins.map((w) => w.cpuPerSimSecond)),
      perInstance,
      otherFired: med2(wins.map((w) => w.otherFired != null ? w.otherFired : w.fired - w.perInstance.reduce((a, p) => a + (p.fired || 0), 0))),
    });
  }
  return rows;
}

function formatTable(rows) {
  const fmt = (v) => (v == null ? 'N/A' : String(v));
  return rows.map((r) => `${String(r.combo).padEnd(4)} instances=${r.instances} cpu/pump=${r.cpuMsPerPump}ms [${r.cpuMsPerPumpMin}..${r.cpuMsPerPumpMax}] net=${r.netCpuMsPerPump}ms fired/pump=${fmt(r.firedPerPump)} cpu/1k-fired=${fmt(r.cpuPer1000Fired)}ms cpu/sim-s=${fmt(r.cpuPerSimSecond)}ms`).join('\n');
}

/* 统一假钟世界：时钟在挂载前就位、rAF 实计包装在挂载前安装（挂载期回调也计入账目）。 */
function createClockWorld() {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  installRafCounter(trio.dom);
  return trio;
}

async function mountAndWarmup(trio, ids, { windowMs } = {}) {
  if (ids.length) {
    await trio.mountLiveInOrder(ids);
    /* 只等本次挂载的包出首帧（waitAllReady 等的是全部三包，单开／双开会超时） */
    await trio.waitUntil(() => ids.every((id) => { const rec = trio.instanceOfTheme(id, 'live'); return rec && trio.firstFrames(rec.instance).length >= 1; }), { label: 'mounted packs ready+firstFrame' });
  }
  if (trio.clock) {
    for (let i = 0; i < 2; i++) await advanceGuarded(trio, windowMs);   /* 预热两拍（不计入测量） */
  } else {
    for (let i = 0; i < 2; i++) await trio.pump(8);   /* 兼容模式：旧预热语义 */
  }
}

async function measureOnceClock(combo, { pumps, windowMs }) {
  const trio = createClockWorld();
  try {
    await mountAndWarmup(trio, combo.ids, { windowMs });
    const raw = await measureClockWindow(trio, { pumps, windowMs });
    return Object.assign(raw, { combo: combo.id });
  } finally { try { trio.disposeSession(); } catch (e) { } }
}

/* 兼容模式（旧相对开销口径）：非拨钟世界＋pump 驱动；rAF 分母同样实计。 */
async function measureOnceCompat(combo, { pumps }) {
  const trio = createThreePackWorld();
  try {
    const counter = installRafCounter(trio.dom);
    await mountAndWarmup(trio, combo.ids, {});
    const firedAtStart = counter.fired;
    const c0 = process.cpuUsage();
    for (let i = 0; i < pumps; i++) await trio.pump(8);
    const c1 = process.cpuUsage(c0);
    return { combo: combo.id, instances: trio.status().instances.length, cpuMs: (c1.user + c1.system) / 1000, fired: counter.fired - firedAtStart };
  } finally { try { trio.disposeSession(); } catch (e) { } }
}

async function runRounds(measureOnce, { rounds, combos }) {
  const raws = [];
  for (let r = 0; r < rounds; r++) {
    /* 交错：每轮按轮号轮转组合顺序，抵消机器负载随时间的漂移 */
    const order = combos.slice(r % combos.length).concat(combos.slice(0, r % combos.length));
    for (const combo of order) raws.push(await measureOnce(combo));
  }
  return raws;
}

function writeJson(jsonPath, out) {
  fs.mkdirSync(path.dirname(path.resolve(jsonPath)), { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify(out, null, 2));
  console.log('json -> ' + jsonPath);
}

async function mainClock(args) {
  if (!(args.rounds >= 1) || !(args.pumps >= 1) || !(args.windowMs >= 50)) throw new Error('usage: --rounds/--pumps ≥1、--window-ms ≥50');
  const head = require('node:child_process').execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  const raws = await runRounds((combo) => measureOnceClock(combo, { pumps: args.pumps, windowMs: args.windowMs }), { rounds: args.rounds, combos: COMBOS });
  const rows = buildClockReport(raws, { rounds: args.rounds, pumps: args.pumps, windowMs: args.windowMs });
  const out = {
    kind: 'fixture-level-script-cost', mode: 'clock', head, rounds: args.rounds, pumps: args.pumps, windowMs: args.windowMs,
    node: process.version,
    note: '统一假钟（trio.advance 唯一推时）；分母实计（包装计数×clock.stats 双口径互证）；每包 wakes 读 __raxThemeDiags（A02–A04 落地前未归属计 otherFired）。Pixi/Canvas2D/Worker 均为桩；不代表真机帧率或 GPU 时间。同一驱动用于新旧代码对比。',
    rows,
  };
  console.log(`head=${head} mode=clock rounds=${args.rounds} pumps=${args.pumps} windowMs=${args.windowMs} node=${process.version}\n${formatTable(rows)}`);
  if (args.json) writeJson(args.json, out);
  return out;
}

async function mainCompat(args) {
  if (!(args.rounds >= 1) || !(args.pumps >= 1)) throw new Error('usage: --rounds/--pumps ≥1');
  const head = require('node:child_process').execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  const raws = await runRounds((combo) => measureOnceCompat(combo, { pumps: args.pumps }), { rounds: args.rounds, combos: COMBOS });
  const byCombo = new Map();
  for (const raw of raws) { if (!byCombo.has(raw.combo)) byCombo.set(raw.combo, []); byCombo.get(raw.combo).push(raw); }
  const offCpu = median((byCombo.get('off') || []).map((s) => s.cpuMs));
  const rows = COMBOS.filter((c) => byCombo.has(c.id)).map((c) => {
    const wins = byCombo.get(c.id).map((s) => aggregateWindow(s, { pumps: args.pumps }));
    const cpus = wins.map((w) => w.cpuMsPerPump);
    const med = median(cpus);
    return {
      combo: c.id, instances: wins[0].instances, rounds: cpus.length,
      cpuMsPerPump: +med.toFixed(3), cpuMsPerPumpMin: Math.min(...cpus), cpuMsPerPumpMax: Math.max(...cpus),
      netCpuMsPerPump: c.id === 'off' ? 0 : +((med - offCpu)).toFixed(3),
      rafPerPump: +median(wins.map((w) => w.firedPerPump)).toFixed(1),
    };
  });
  const out = {
    kind: 'fixture-level-script-cost', mode: 'compat', head, rounds: args.rounds, pumps: args.pumps, node: process.version,
    note: '兼容旧相对开销口径（净开销＝减全关底噪）；rAF 分母为实计（旧版固定 64 已废）。Pixi/Canvas2D/Worker 均为桩；不代表真机帧率或 GPU 时间。',
    rows,
  };
  const table = rows.map((r) => `${r.combo.padEnd(4)} instances=${r.instances} cpu/pump=${r.cpuMsPerPump}ms [${r.cpuMsPerPumpMin}..${r.cpuMsPerPumpMax}] net=${r.netCpuMsPerPump}ms raf/pump=${r.rafPerPump}`).join('\n');
  console.log(`head=${head} mode=compat rounds=${args.rounds} pumps=${args.pumps} node=${process.version}\n${table}`);
  if (args.json) writeJson(args.json, out);
  return out;
}

async function main(argv) {
  const args = parseArgs(argv || []);
  return args.clock ? mainClock(args) : mainCompat(args);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(e && (e.stack || e.message) || e); process.exit(1); });
}

module.exports = { parseArgs, COMBOS, installRafCounter, measureClockWindow, aggregateWindow, buildClockReport, formatTable, main };
