'use strict';
/* Theme Engine 2.1 · 夹具级三包脚本成本探针（08-VERIFY「无可用现场时补可复跑采集脚本」）。
 *
 * 用三真包并发夹具把 snowtale／frostrink／obsidian 的工厂原文装进同一个 vm 隔离世界，按同一驱动
 * （每拍 pump：64 次 rAF 回调＋定时器放行；驱动时间戳由夹具给定）跑固定拍数，量 process.cpuUsage 的
 * 脚本 CPU 成本。8 种组合（关／单开／双开／三开）各跑若干轮取中位数，并扣掉空载（全关）底噪。
 *
 * 口径与边界（报告时必须一并写明）：
 * - 这是「同一驱动下的 JS 脚本成本」：Pixi 用桩包、FrostRink 画进桩 2D 上下文、Obsidian 的 Worker 是
 *   假 Worker——不含真实 GPU／合成器／Worker 线程时间，不能代替 08 的真机 Electron 轨迹。
 * - 包内时钟用 performance.now／Date.now（夹具假 DOM 的实现），与驱动时间戳不同轴，所以只报「每拍」
 *   与「每千次 rAF 回调」的成本，不换算成「每模拟秒」。
 * - 跨设备不比；同设备 A／B 对照要交错多轮、报中位数与范围。
 *
 * 用法：node tests/perf-theme-bench.cjs [--rounds 5] [--pumps 6] [--json <path>]
 */
const fs = require('node:fs');
const path = require('node:path');
const { createThreePackWorld, THEME_IDS } = require('./helpers/theme-three-pack.cjs');

const argv = process.argv.slice(2);
const num = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && Number.isFinite(+argv[i + 1]) ? +argv[i + 1] : dflt; };
const ROUNDS = num('--rounds', 5), PUMPS = num('--pumps', 6);
const jsonOut = argv.indexOf('--json') >= 0 ? argv[argv.indexOf('--json') + 1] : null;

const COMBOS = [
  { id: 'off', ids: [] },
  { id: 'S', ids: ['snowtale'] }, { id: 'F', ids: ['frostrink'] }, { id: 'O', ids: ['obsidian'] },
  { id: 'SF', ids: ['snowtale', 'frostrink'] }, { id: 'SO', ids: ['snowtale', 'obsidian'] }, { id: 'FO', ids: ['frostrink', 'obsidian'] },
  { id: 'SFO', ids: ['snowtale', 'frostrink', 'obsidian'] },
];

async function measureOnce(ids) {
  const trio = createThreePackWorld();
  try {
    if (ids.length) {
      await trio.mountLiveInOrder(ids);
      /* 只等本次挂载的包出首帧（waitAllReady 等的是全部三包，单开／双开会超时） */
      await trio.waitUntil(() => ids.every((id) => { const rec = trio.instanceOfTheme(id, 'live'); return rec && trio.firstFrames(rec.instance).length >= 1; }), { label: 'mounted packs ready+firstFrame' });
    }
    for (let i = 0; i < 2; i++) await trio.pump(8);   /* 预热两拍 */
    let raf = 0;
    const c0 = process.cpuUsage();
    for (let i = 0; i < PUMPS; i++) { await trio.pump(8); raf += 64; }
    const c1 = process.cpuUsage(c0);
    const st = trio.status();
    return { cpuMs: (c1.user + c1.system) / 1000, raf, instances: st.instances.length };
  } finally { try { trio.disposeSession(); } catch (e) { } }
}

const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

(async () => {
  const head = require('node:child_process').execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  const samples = {};
  for (let r = 0; r < ROUNDS; r++) {
    /* 交错：每轮按轮号轮转组合顺序，抵消机器负载随时间的漂移 */
    const order = COMBOS.slice(r % COMBOS.length).concat(COMBOS.slice(0, r % COMBOS.length));
    for (const combo of order) { (samples[combo.id] = samples[combo.id] || []).push(await measureOnce(combo.ids)); }
  }
  const offCpu = median(samples.off.map((s) => s.cpuMs));
  const rows = COMBOS.map((combo) => {
    const cpus = samples[combo.id].map((s) => s.cpuMs);
    const med = median(cpus);
    return { combo: combo.id, instances: samples[combo.id][0].instances, rounds: cpus.length,
      cpuMsPerPump: +(med / PUMPS).toFixed(3), cpuMsPerPumpMin: +(Math.min(...cpus) / PUMPS).toFixed(3), cpuMsPerPumpMax: +(Math.max(...cpus) / PUMPS).toFixed(3),
      netCpuMsPerPump: combo.id === 'off' ? 0 : +((med - offCpu) / PUMPS).toFixed(3), rafPerPump: 64 };
  });
  const out = { kind: 'fixture-level-script-cost', head, rounds: ROUNDS, pumps: PUMPS, node: process.version,
    note: 'Pixi/Canvas2D/Worker 均为桩；只代表同一驱动下的 JS 脚本 CPU 成本，不是真机帧率或 GPU 时间', rows };
  const table = rows.map((r) => `${r.combo.padEnd(4)} instances=${r.instances} cpu/pump=${r.cpuMsPerPump}ms [${r.cpuMsPerPumpMin}..${r.cpuMsPerPumpMax}] net=${r.netCpuMsPerPump}ms`).join('\n');
  console.log(`head=${head} rounds=${ROUNDS} pumps=${PUMPS} node=${process.version}\n${table}`);
  if (jsonOut) { fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true }); fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2)); console.log('json -> ' + jsonOut); }
})().catch((e) => { console.error(e); process.exit(1); });
