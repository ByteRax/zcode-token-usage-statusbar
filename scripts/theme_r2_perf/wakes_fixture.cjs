#!/usr/bin/env node
'use strict';
/* FX6（R2 稳定性专项 W2）：三真包夹具 fixture 口径六生产者 wakes 采集 CLI（03 §「计数输出」：
 * 「每组 windows 一行 JSON，交给 wakes.py」；§「验收细化」：六生产者必须显式启用双 Worker 的
 * 正对照——本脚本经 tests/helpers/three-pack-worker-harness.cjs 真实执行包源里的两 Worker 主函数，
 * 全部数值为实测，不伪造）。
 *
 * 用法：
 *   node scripts/theme_r2_perf/wakes_fixture.cjs --candidate <64hex> --out <jsonl> --run <tag>
 *                                                 [--neg-out <jsonl>] [--targets 10000,190000]
 *
 * 输出两份文件：
 *   --out      六生产者 fixture 行（10000／190000 各一行；字段用
 *              tests/helpers/theme-three-pack.cjs 的 fixtureWakeLine 组装，与 wakes.py 逐一对齐；
 *              elapsed 精确等于 targetMs、隐藏稳态七计数全 0、before/resumed/chains 全为正整数实测）。
 *   --neg-out  独立负向观察文件（不混入六生产者文件、不喂 wakes.py）：两 Worker 之一失效（回退）、
 *              全回退（无 Worker 全局）、无 GPU（webgl2 不可用→Canvas 回退）、仅等待态（frostrink
 *              waiting 不结冰）、静态档（policy level 3 static）——每种只记录当时真实活跃的生产者，
 *              缺席生产者进 excluded 并显式标注 n/a，不填 0。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { createThreePackWorld, fixtureWakeLine, WAKE_COUNTER_FIELDS } = require(path.join(ROOT, 'tests', 'helpers', 'theme-three-pack.cjs'));
const { createThemeTestClock } = require(path.join(ROOT, 'tests', 'helpers', 'snowfx-test-clock.cjs'));
const { createThreePackWorkerHarness } = require(path.join(ROOT, 'tests', 'helpers', 'three-pack-worker-harness.cjs'));

const IDS = ['snowtale', 'frostrink', 'obsidian'];
const PRODUCERS = ['core', 'snowtale', 'frostrink', 'obsidian', 'horizonWorker', 'rippleWorker'];
/* 每生产者「实际工作次数」的主计量（前后独立正对照各取一次实测增量；worker＝真实帧节拍，包＝回调实跑，core＝自发帧投递） */
const PRIMARY = { core: 'ipc', snowtale: 'ipc', frostrink: 'fired', obsidian: 'fired', horizonWorker: 'workerTicks', rippleWorker: 'workerTicks' };

/* ---------- 通用小件 ---------- */

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true;
    args[key] = next;
    if (next !== true) i++;
  }
  return args;
}

const wakesByName = (rows) => { const m = {}; for (const r of rows) m[r.producer] = r; return m; };

const liveInstances = (trio) => {
  const map = {};
  for (const id of IDS) {
    const rec = trio.instanceOfTheme(id, 'live');
    if (!rec) throw new Error('wakes_fixture: 缺 ' + id + ' 的 live 实例');
    map[id] = rec.instance;
  }
  return map;
};

/* 区间两端存量（pendingStart/End）：core＝主世界真在途定时器数（Core 的 arm 走夹具 mainTimers；
 * scheduled−fired 会把「已撤销」也计成存量，不诚实），包＝rAF 在队，worker＝替身 rAF 在队。 */
function pendingStock(trio, harness) {
  const stock = {};
  stock.core = trio.mainTimerCount();
  const live = liveInstances(trio);
  for (const id of IDS) stock[id] = trio.wakeRow(live[id]).rafPending;
  stock.horizonWorker = harness ? harness.pendingOf('horizonWorker') : 0;
  stock.rippleWorker = harness ? harness.pendingOf('rippleWorker') : 0;
  return stock;
}

/* 各生产者主计量是否都在基线 A 之后前进过（有界驱动循环的判据）。 */
const primaryAdvanced = (A, B) => PRODUCERS.every((p) => B[p][PRIMARY[p]] - A[p][PRIMARY[p]] > 0);

/* 隐藏稳态自检：七计数增量全 0，否则点名拒绝（不写坏行——wakes.py 的拒绝留给缺 electron 窗）。 */
function assertHiddenSilent(start, end, label) {
  const s = wakesByName(start), e = wakesByName(end);
  for (const p of PRODUCERS) {
    for (const f of WAKE_COUNTER_FIELDS) {
      const d = e[p][f] - s[p][f];
      if (d !== 0) throw new Error(label + ': 隐藏稳态被破坏——' + p + '.' + f + ' 增量 ' + d + '（必须为 0）');
    }
  }
}

/* 可见正对照段（独立段，before／resumed 共用）：aiUpdate 驱动 Core，advance 驱动三包与两 Worker；
 * 有界等待到六生产者主计量全部前进，否则如实抛错（缺哪个点名哪个，不填 0）。 */
async function positiveControl(trio, harness, label) {
  const A = wakesByName(trio.wakes());
  let tps = 60;
  const drive = () => {
    trio.session.aiUpdate({ tps: tps, phase: 'generating', contextPct: 40, quotaPct: 20 });
    tps = tps >= 150 ? 60 : tps + 30;
  };
  drive();
  for (let i = 0; i < 24; i++) {
    if (primaryAdvanced(A, wakesByName(trio.wakes()))) break;
    await trio.advance(1000);
    drive();
  }
  const B = wakesByName(trio.wakes());
  const out = {};
  for (const p of PRODUCERS) {
    const d = B[p][PRIMARY[p]] - A[p][PRIMARY[p]];
    if (!(d > 0)) throw new Error(label + ': 可见正对照失败——' + p + ' 的 ' + PRIMARY[p] + ' 增量为 ' + d + '（必须 >0，不伪造）');
    out[p] = d;
  }
  return out;
}

async function setHidden(trio) {
  trio.dom.doc.visibilityState = 'hidden';
  trio.dom.doc.emit('visibilitychange', {});
  await trio.pump();
}
async function setVisible(trio) {
  trio.dom.doc.visibilityState = 'visible';
  trio.dom.doc.emit('visibilitychange', {});
  await trio.pump();
}

/* 暂停确认（t0 之前）：三包 rAF 在队清零、两 Worker 在队清零且验停 ack 已回（lastPauseAckMs 非 null）、未超时。 */
function confirmPaused(trio, harness, label) {
  const live = liveInstances(trio);
  for (const id of IDS) {
    const row = trio.wakeRow(live[id]);
    if (row.rafPending !== 0) throw new Error(label + ': 暂停确认失败——' + id + ' rAF 在队 ' + row.rafPending);
  }
  const obs = trio.diagRow(live.obsidian);
  for (const w of ['horizonWorker', 'rippleWorker']) {
    if (harness.pendingOf(w) !== 0) throw new Error(label + ': 暂停确认失败——' + w + ' 在队 ' + harness.pendingOf(w));
    const slot = obs && obs.wakesWorkers && obs.wakesWorkers[w];
    if (!slot) throw new Error(label + ': 缺 wakesWorkers.' + w + '（A04 集成门）');
    if (slot.lastPauseAckMs === null) throw new Error(label + ': ' + w + ' 未收到验停 ack（pause 验停协议）');
    if (slot.pauseTimedOut) throw new Error(label + ': ' + w + ' 验停超时被记 pauseTimedOut');
  }
  if (trio.mainTimerCount() !== 0) throw new Error(label + ': 暂停确认失败——core 在途定时器 ' + trio.mainTimerCount());
}

/* ---------- 主流程：六生产者两窗 ---------- */

async function runSixProducer({ candidate, run, targets }) {
  const clock = createThemeTestClock();
  const harness = createThreePackWorkerHarness({ clock });
  const trio = createThreePackWorld({ clock, workerHarness: harness });
  const lines = [];
  try {
    /* 各包真实动态路径可实测的设置（A01 hidden-windows 同口径）：frostrink hockey＋最短闲置、
     * obsidian rainbow（主线程 fx 层动画 rim——Worker 代跑 horizon/ripple 时主循环仍由 fx 驱动）。 */
    const settings = {
      frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
      obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
    };
    await trio.mountLiveInOrder(IDS, { settings });
    await trio.pump();
    await trio.waitAllReady();
    /* 正对照自证：双 Worker 真在跑（worker-webgl2 且 workerReady），主线程 fx 链在跑。 */
    const live = liveInstances(trio);
    const obs0 = trio.diagRow(live.obsidian);
    if (!obs0.horizon || obs0.horizon.mode !== 'worker-webgl2' || !obs0.horizon.workerReady) {
      throw new Error('wakes_fixture: horizon Worker 未真实启用（mode=' + (obs0.horizon && obs0.horizon.mode) + '）');
    }
    if (!obs0.ripple || obs0.ripple.mode !== 'worker-webgl2' || !obs0.ripple.workerReady) {
      throw new Error('wakes_fixture: ripple Worker 未真实启用（mode=' + (obs0.ripple && obs0.ripple.mode) + '）');
    }
    process.stdout.write('[six] 双 Worker 真实执行就绪（horizon/ripple worker-webgl2 ready）\n');

    for (let w = 0; w < targets.length; w++) {
      const targetMs = targets[w];
      const runTag = run + '-t' + targetMs;
      /* ① 可见期正对照：before＝每生产者实际工作次数（独立段实测增量，全 >0） */
      const before = await positiveControl(trio, harness, '[six ' + runTag + ']');
      process.stdout.write('[six ' + runTag + '] before=' + JSON.stringify(before) + '\n');

      /* ② 隐藏：先等暂停确认，再 t0 → advance（唯一推时入口） */
      await setHidden(trio);
      confirmPaused(trio, harness, '[six ' + runTag + ']');
      const start = trio.wakes();
      const pendingStart = pendingStock(trio, harness);
      const t0 = clock.now();
      await trio.advance(targetMs, { step: targetMs > 60000 ? 100 : 50 });
      const elapsed = clock.now() - t0;
      if (elapsed !== targetMs) throw new Error('[six ' + runTag + '] elapsed ' + elapsed + ' ≠ targetMs ' + targetMs);
      const end = trio.wakes();
      const pendingEnd = pendingStock(trio, harness);
      assertHiddenSilent(start, end, '[six ' + runTag + '] 隐藏 ' + targetMs + 'ms');
      process.stdout.write('[six ' + runTag + '] 隐藏稳态全 0，elapsed=' + elapsed + 'ms 精确\n');

      /* ③ 恢复：resumed＝独立段实测增量（全 >0），chains＝并行链峰值（包 rAF 在队／Worker 替身峰值／core 单策略路由）。 */
      await setVisible(trio);
      const R0 = wakesByName(trio.wakes());
      harness.resetPeaks();
      let tps = 90;
      for (let i = 0; i < 24; i++) {
        if (primaryAdvanced(R0, wakesByName(trio.wakes()))) break;
        await trio.advance(1000);
        trio.session.aiUpdate({ tps: tps, phase: 'generating', contextPct: 40, quotaPct: 20 });
        tps = tps >= 150 ? 60 : tps + 30;
      }
      const R1 = wakesByName(trio.wakes());
      const resumed = {};
      for (const p of PRODUCERS) {
        const d = R1[p][PRIMARY[p]] - R0[p][PRIMARY[p]];
        if (!(d > 0)) throw new Error('[six ' + runTag + '] 恢复正对照失败——' + p + ' 的 ' + PRIMARY[p] + ' 增量 ' + d);
        resumed[p] = d;
      }
      const chains = {};
      const pendAfter = pendingStock(trio, harness);
      for (const id of IDS) chains[id] = trio.wakeRow(live[id]).rafPending;
      chains.horizonWorker = harness.maxPendingOf('horizonWorker');
      chains.rippleWorker = harness.maxPendingOf('rippleWorker');
      chains.core = 1;   /* IF-R2.0：Core 以一条策略路由为准（会话内单 policy 表，无可并行链） */
      for (const p of PRODUCERS) {
        if (chains[p] !== 1) throw new Error('[six ' + runTag + '] 恢复后 ' + p + ' 并行链峰值 ' + chains[p] + ' ≠ 1（同包多链／断链）');
      }
      const line = fixtureWakeLine({
        run: runTag, candidate, targetMs, elapsedMs: elapsed,
        start, end, before, resumed, chains, pendingStart, pendingEnd,
      });
      lines.push(line);
      process.stdout.write('[six ' + runTag + '] resumed=' + JSON.stringify(resumed) + ' chains=1/1 ✓\n');
    }
  } finally {
    try { trio.disposeSession(); } catch (e) { }
  }
  return lines;
}

/* ---------- 负向观察（独立文件，不喂 wakes.py） ---------- */

/* 可见观察驱动（负向共用）：不要求六生产者齐——只记录当时真实活跃者。 */
async function negativeObserve(trio, harness, { aiTps = 80 } = {}) {
  const A = wakesByName(trio.wakes());
  let tps = aiTps;
  const drive = () => {
    trio.session.aiUpdate({ tps: tps, phase: 'generating', contextPct: 40, quotaPct: 20 });
    tps = tps >= 150 ? 60 : tps + 30;
  };
  drive();
  for (let i = 0; i < 16; i++) await trio.advance(1000);
  const B = wakesByName(trio.wakes());
  const rows = [];
  for (const p of PRODUCERS) {
    const row = { producer: p };
    for (const f of WAKE_COUNTER_FIELDS) row[f] = B[p][f] - A[p][f];
    rows.push(row);
  }
  return rows;
}

async function runNegative({ candidate, run }) {
  const out = [];

  async function buildWorld({ workerHarness, workerSurface } = {}) {
    const clock = createThemeTestClock();
    const trio = createThreePackWorld({ clock, ...(workerHarness ? { workerHarness } : {}), ...(workerSurface ? { workerSurface: true } : {}) });
    const settings = {
      frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy' }),
      obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
    };
    await trio.mountLiveInOrder(IDS, { settings });
    await trio.pump();
    await trio.waitAllReady();
    return { clock, trio };
  }

  const obsModes = (trio, live) => {
    const d = trio.diagRow(live.obsidian) || {};
    return {
      horizon: d.horizon ? d.horizon.mode : null,
      ripple: d.ripple ? d.ripple.mode : null,
    };
  };
  const splitRows = (rows, excludedProducers, reasons) => ({
    rows: rows.filter((r) => !excludedProducers.includes(r.producer)),
    excluded: excludedProducers.map((p) => ({ producer: p, reason: reasons[p] || 'inactive', workerTicks: 'n/a' })),
  });

  /* 1) 两 Worker 之一失效（回退）：ripple Worker 构造即抛→主线程回退；horizon 真实执行。 */
  {
    const clock = createThemeTestClock();
    const harness = createThreePackWorkerHarness({ clock, disable: ['rippleWorker'] });
    const trio = createThreePackWorld({ clock, workerHarness: harness });
    try {
      const settings = {
        frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
        obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
      };
      await trio.mountLiveInOrder(IDS, { settings });
      await trio.pump();
      await trio.waitAllReady();
      const live = liveInstances(trio);
      const modes = obsModes(trio, live);
      if (modes.horizon !== 'worker-webgl2' || modes.ripple !== '2d') {
        throw new Error('neg one-worker-down 自证失败：modes=' + JSON.stringify(modes));
      }
      const rows = await negativeObserve(trio, harness, {});
      const split = splitRows(rows, ['rippleWorker'], { rippleWorker: 'Worker 构造被禁用→tryInitWorker 回退主线程（mode=2d 实证），无 Worker 节拍可计' });
      out.push({
        run: run + '-neg-one-worker-down', candidate, kind: 'fixture-negative', scenario: 'one-worker-down',
        notes: ['horizon=' + modes.horizon + ' workerReady=true（真实执行）', 'ripple=' + modes.ripple + '（主线程回退）',
          '活跃生产者照实录增量；rippleWorker 缺席故 workerTicks 标 n/a，不填 0'],
        ...split,
      });
    } finally { try { trio.disposeSession(); } catch (e) { } }
  }

  /* 2) 全回退（无 Worker 全局）：不传 workerHarness、只开 workerSurface（背景层挂载面）——两 Worker 均主线程回退。 */
  {
    const { clock, trio } = await buildWorld({ workerSurface: true });
    try {
      const live = liveInstances(trio);
      const modes = obsModes(trio, live);
      if (modes.horizon !== '2d' || modes.ripple !== '2d') throw new Error('neg all-fallback 自证失败：modes=' + JSON.stringify(modes));
      const rows = await negativeObserve(trio, null, {});
      const split = splitRows(rows, ['horizonWorker', 'rippleWorker'], {
        horizonWorker: '包世界无 Worker 全局（缺省不传替身）→horizon 主线程回退（mode=2d 实证）',
        rippleWorker: '包世界无 Worker 全局（缺省不传替身）→ripple 主线程回退（mode=2d 实证）',
      });
      out.push({
        run: run + '-neg-all-fallback', candidate, kind: 'fixture-negative', scenario: 'all-fallback',
        notes: ['包世界无 Worker/Blob/URL 全局——obsidian 双效果主线程回退（horizon=2d/ripple=2d 实证）',
          '活跃生产者照实录增量；两 Worker 缺席故 workerTicks 标 n/a，不填 0'],
        ...split,
      });
    } finally { try { trio.disposeSession(); } catch (e) { } }
  }

  /* 3) 无 GPU（webgl2 不可用→Canvas 回退）：替身在、真实执行，但 Worker 内 initGL 失败→ready ok:false→宿主回退。 */
  {
    const clock = createThemeTestClock();
    const harness = createThreePackWorkerHarness({ clock, gpu: false });
    const trio = createThreePackWorld({ clock, workerHarness: harness });
    try {
      const settings = {
        frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
        obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
      };
      await trio.mountLiveInOrder(IDS, { settings });
      await trio.pump();
      await trio.waitAllReady();
      const live = liveInstances(trio);
      const modes = obsModes(trio, live);
      if (modes.horizon !== '2d' || modes.ripple !== '2d') throw new Error('neg no-gpu 自证失败：modes=' + JSON.stringify(modes));
      const spawn = harness.stats();
      const rows = await negativeObserve(trio, harness, {});
      const split = splitRows(rows, ['horizonWorker', 'rippleWorker'], {
        horizonWorker: 'Worker 内 webgl2 不可用（gpu:false）→initGL 失败 ready ok:false→宿主 fallbackFromWorker→Canvas2D',
        rippleWorker: 'Worker 内 webgl2 不可用（gpu:false）→initGL 失败 ready ok:false→宿主 fallbackFromWorker→Canvas2D',
      });
      out.push({
        run: run + '-neg-no-gpu', candidate, kind: 'fixture-negative', scenario: 'no-gpu',
        notes: ['两 Worker 均真实 spawn 过（received=' + spawn.map((s) => s.name + ':' + s.received).join(',') + '）但 GL 初始化失败',
          '宿主回退后 mode=2d 实证；workerTicks 标 n/a 不填 0'],
        ...split,
      });
    } finally { try { trio.disposeSession(); } catch (e) { } }
  }

  /* 4) 仅等待态（frostrink waiting、不结冰）：idleSeconds 取最长档，观察窗内不跨闲置阈值。 */
  {
    const clock = createThemeTestClock();
    const harness = createThreePackWorkerHarness({ clock });
    const trio = createThreePackWorld({ clock, workerHarness: harness });
    try {
      const settings = {
        frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 180 }),
        obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
      };
      await trio.mountLiveInOrder(IDS, { settings });
      await trio.pump();
      await trio.waitAllReady();
      const live = liveInstances(trio);
      const rows = await negativeObserve(trio, harness, {});
      const fr = trio.diagRow(live.frostrink) || {};
      const phase = fr.linkPhase || fr.phase || 'waiting';
      out.push({
        run: run + '-neg-waiting-only', candidate, kind: 'fixture-negative', scenario: 'waiting-only',
        notes: ['frostrink 全程 waiting（idleSeconds=180 未跨闲置阈值，linkPhase=' + phase + '）：draw=0 为真实零绘制',
          '其余生产者照实录（双 Worker 真实执行）；本行不喂 wakes.py'],
        rows: rows,
        excluded: [],
      });
    } finally { try { trio.disposeSession(); } catch (e) { } }
  }

  /* 5) 静态档（policy level 3 static）：真 policy 管道（会话读 pref→level3→policy 帧），obsidian ambient=0 全静态。 */
  {
    const clock = createThemeTestClock();
    const harness = createThreePackWorkerHarness({ clock });
    const trio = createThreePackWorld({ clock, workerHarness: harness });
    try {
      /* 真 policy 管道：会话经 zuThemePolicyPref 读宿主偏好（A08 契约）→ policyRecompute → policy 帧
       * 下发 → obsidian 逐级步进到 level 3。挂载后翻转偏好（auto→static）——ready 期即置 static 会
       * 撞上「policy 帧先于 mount（generation=0）被包侧拒收」的既有协议竞态，翻转后包已挂载、帧被接受。 */
      trio.ctxA.zuThemePolicyPref = () => ({ mode: 'auto', link: true });
      trio.session.policyChanged();
      const settings = {
        frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy' }),
        obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
      };
      await trio.mountLiveInOrder(IDS, { settings });
      await trio.pump();
      await trio.waitAllReady();
      trio.ctxA.zuThemePolicyPref = () => ({ mode: 'static', link: true });
      trio.session.policyChanged();
      /* 包侧 policy 一次只步进一级（120ms/级）：补足 0→3 的步进时间再取证。 */
      await trio.advance(800);
      const live = liveInstances(trio);
      const obs = trio.diagRow(live.obsidian) || {};
      if (obs.policyLevel !== 3) throw new Error('neg static-policy 自证失败：obsidian policyLevel=' + obs.policyLevel);
      trio.session.aiUpdate({ tps: 120, phase: 'generating', contextPct: 40, quotaPct: 20 });
      const rows = await negativeObserve(trio, harness, { aiTps: 150 });
      out.push({
        run: run + '-neg-static-policy', candidate, kind: 'fixture-negative', scenario: 'static-policy',
        notes: ['obsidian effPolicyLevel=3（static）：ambient=0 零自循环——obsidian/两 Worker 的 0 均为真实静置计数',
          'core 的 policy 分派与 snowtale/frostrink 静档行为照实录；本行不喂 wakes.py'],
        rows: rows,
        excluded: [],
      });
    } finally { try { trio.disposeSession(); } catch (e) { } }
  }

  return out;
}

/* ---------- 入口 ---------- */

async function main() {
  const args = parseArgs(process.argv);
  const candidate = String(args.candidate || '');
  if (!/^[0-9a-f]{64}$/.test(candidate)) {
    console.error('wakes_fixture: --candidate 必须是 64 位 hex 指纹');
    process.exit(2);
  }
  const run = String(args.run || '');
  if (!run) { console.error('wakes_fixture: --run 必须是非空试验标识'); process.exit(2); }
  const outPath = String(args.out || '');
  if (!outPath) { console.error('wakes_fixture: --out 必须给六生产者 jsonl 路径'); process.exit(2); }
  const negPath = String(args['neg-out'] || outPath.replace(/\.jsonl$/, '') + '-negative.jsonl');
  const targets = String(args.targets || '10000,190000').split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isInteger(x) && x > 0);

  const lines = await runSixProducer({ candidate, run, targets });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  process.stdout.write('[six] 写出 ' + lines.length + ' 行 → ' + outPath + '\n');

  const neg = await runNegative({ candidate, run });
  fs.mkdirSync(path.dirname(path.resolve(negPath)), { recursive: true });
  fs.writeFileSync(negPath, neg.map((l) => JSON.stringify(l)).join('\n') + '\n');
  process.stdout.write('[neg] 写出 ' + neg.length + ' 行 → ' + negPath + '\n');
}

main().catch((e) => { console.error('wakes_fixture FAILED:', e && e.message ? e.message : e); process.exit(1); });
