'use strict';
/* FX6（R2 稳定性专项 W2）：三真包夹具六生产者 wakes——真实执行 Worker 替身的集成钉。
 *
 * 钉住五件事（03 §「验收细化」：六生产者只适用于显式启用双 Worker 的正对照场景，数值全实测）：
 * ① 可见期六生产者 before 全 >0（Worker 主函数真实执行，workerTicks 经 stats.ct 合并进 wakesWorkers）；
 * ② 隐藏 10s 与 190s：暂停确认（含双 Worker 验停 ack）→ elapsed 精确等于 targetMs → 六生产者稳态全 0；
 * ③ 恢复后 resumed 全 >0、每生产者恰一条链（包 rAF 在队 1／Worker 替身并行链峰值 1）；
 * ④ 负向：workerHarness 开关摘掉一个 Worker 的 ack → 验停协议必须抓到（pauseTimedOut 翻真，
 *    与 ② 的 good-path 断言相冲＝判据红）；Worker 代码里的 ack 分支（非替身自动回）被真实走通；
 * ⑤ 缺省（不传 workerHarness）行为与现在逐字节一致：A01 的 19 用例与消费方文件复跑全绿由
 *    check_all 定向回归承担（本文件只钉不传替身时 tryInitWorker 走不到 Worker 全局＝六生产者
 *    替身面完全缺席），避免在本文件重复整份回归。
 * Worker 执行方式：独立 vm 上下文＋同一测试时钟（IF-R2.0 §1 唯一时钟；真线程见 helper 头注的取舍理由）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld, fixtureWakeLine, WAKE_COUNTER_FIELDS } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');
const { createThreePackWorkerHarness } = require('./helpers/three-pack-worker-harness.cjs');

const IDS = ['snowtale', 'frostrink', 'obsidian'];
const PRODUCERS = ['core', 'snowtale', 'frostrink', 'obsidian', 'horizonWorker', 'rippleWorker'];
const PRIMARY = { core: 'ipc', snowtale: 'ipc', frostrink: 'fired', obsidian: 'fired', horizonWorker: 'workerTicks', rippleWorker: 'workerTicks' };

const wakesByName = (rows) => { const m = {}; for (const r of rows) m[r.producer] = r; return m; };
const liveInstances = (trio) => {
  const map = {};
  for (const id of IDS) {
    const rec = trio.instanceOfTheme(id, 'live');
    if (!rec) throw new Error('夹具缺 ' + id + ' 的 live 实例');
    map[id] = rec.instance;
  }
  return map;
};
async function mountTrio(trio) {
  const settings = {
    frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
    obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
  };
  await trio.mountLiveInOrder(IDS, { settings });
  await trio.pump();
  await trio.waitAllReady();
}
async function setHidden(trio) { trio.dom.doc.visibilityState = 'hidden'; trio.dom.doc.emit('visibilitychange', {}); await trio.pump(); }
async function setVisible(trio) { trio.dom.doc.visibilityState = 'visible'; trio.dom.doc.emit('visibilitychange', {}); await trio.pump(); }

/* 双 Worker 真实启用的自证（mode=worker-webgl2 且 ready）——替身面没装上时在这里先红。 */
function requireRealWorkers(trio, live) {
  const d = trio.diagRow(live.obsidian);
  for (const [name, info] of [['horizon', d && d.horizon], ['ripple', d && d.ripple]]) {
    if (!info || info.mode !== 'worker-webgl2' || !info.workerReady) {
      throw new Error('FX6 集成门：' + name + ' Worker 未真实启用（mode=' + (info && info.mode) + ' ready=' + !!(info && info.workerReady) + '）');
    }
  }
}

/* 可见正对照段：aiUpdate 驱动 Core、advance 驱动三包与两 Worker；返回六生产者主计量实测增量。 */
async function positiveControl(trio, harness, label) {
  const A = wakesByName(trio.wakes());
  let tps = 60;
  const drive = () => {
    trio.session.aiUpdate({ tps: tps, phase: 'generating', contextPct: 40, quotaPct: 20 });
    tps = tps >= 150 ? 60 : tps + 30;
  };
  drive();
  for (let i = 0; i < 24; i++) {
    if (PRODUCERS.every((p) => wakesByName(trio.wakes())[p][PRIMARY[p]] - A[p][PRIMARY[p]] > 0)) break;
    await trio.advance(1000);
    drive();
  }
  const B = wakesByName(trio.wakes());
  const out = {};
  for (const p of PRODUCERS) {
    const d = B[p][PRIMARY[p]] - A[p][PRIMARY[p]];
    assert.ok(d > 0, label + '：' + p + ' 可见正对照 ' + PRIMARY[p] + ' 增量 ' + d + ' 必须 >0（不伪造）');
    out[p] = d;
  }
  return out;
}

for (const targetMs of [10000, 190000]) {
  test('FX6 六生产者（' + targetMs + 'ms）：before 全>0 → 隐藏稳态全 0 且 elapsed 精确 → resumed 全>0 且每生产者单链', async () => {
    const clock = createThemeTestClock();
    const harness = createThreePackWorkerHarness({ clock });
    const trio = createThreePackWorld({ clock, workerHarness: harness });
    try {
      await mountTrio(trio);
      const live = liveInstances(trio);
      requireRealWorkers(trio, live);

      /* ① 可见期正对照：六生产者 before 全 >0（Worker 节拍真实前进并经 stats.ct 合并） */
      const before = await positiveControl(trio, harness, 'FX6(' + targetMs + ')');
      assert.ok(before.horizonWorker > 0 && before.rippleWorker > 0, '两 Worker 的 workerTicks 真实前进');
      const slot0 = trio.diagRow(live.obsidian).wakesWorkers;
      assert.ok(slot0.horizonWorker.workerTicks > 0 && slot0.rippleWorker.workerTicks > 0, 'wakesWorkers 已合并 Worker 实计');

      /* ② 隐藏：暂停确认（rAF 在队清零＋两 Worker 验停 ack 到位）→ t0 → advance → 精确 elapsed → 全 0 */
      await setHidden(trio);
      for (const id of IDS) assert.equal(trio.wakeRow(live[id]).rafPending, 0, '暂停确认：' + id + ' rAF 链已撤销');
      for (const w of ['horizonWorker', 'rippleWorker']) {
        assert.equal(harness.pendingOf(w), 0, '暂停确认：' + w + ' 在队 0');
        const slot = trio.diagRow(live.obsidian).wakesWorkers[w];
        assert.equal(slot.pauseTimedOut, false, w + ' 验停未超时（真实 ack 分支走通）');
        assert.ok(slot.lastPauseAckMs !== null, w + ' 收到同代际 ack（宿主验停账）');
      }
      const start = trio.wakes();
      const t0 = clock.now();
      await trio.advance(targetMs, { step: targetMs > 60000 ? 100 : 50 });
      assert.equal(clock.now() - t0, targetMs, 'elapsed 精确等于 ' + targetMs + 'ms');
      const end = wakesByName(trio.wakes());
      for (const p of PRODUCERS) {
        for (const f of WAKE_COUNTER_FIELDS) {
          const s = wakesByName(start)[p];
          assert.equal(end[p][f] - s[f], 0, '隐藏 ' + targetMs + 'ms 稳态：' + p + '.' + f + ' 增量必须为 0');
        }
      }

      /* ③ 恢复：resumed 全 >0，每生产者并行链峰值恰 1 */
      await setVisible(trio);
      const R0 = wakesByName(trio.wakes());
      harness.resetPeaks();
      let tps = 90;
      for (let i = 0; i < 24; i++) {
        if (PRODUCERS.every((p) => wakesByName(trio.wakes())[p][PRIMARY[p]] - R0[p][PRIMARY[p]] > 0)) break;
        await trio.advance(1000);
        trio.session.aiUpdate({ tps: tps, phase: 'generating', contextPct: 40, quotaPct: 20 });
        tps = tps >= 150 ? 60 : tps + 30;
      }
      const R1 = wakesByName(trio.wakes());
      const resumed = {};
      for (const p of PRODUCERS) {
        resumed[p] = R1[p][PRIMARY[p]] - R0[p][PRIMARY[p]];
        assert.ok(resumed[p] > 0, '恢复后 ' + p + ' 的 ' + PRIMARY[p] + ' 增量 ' + resumed[p] + ' 必须 >0');
      }
      for (const id of IDS) assert.equal(trio.wakeRow(live[id]).rafPending, 1, '恢复后 ' + id + ' 恰一条 rAF 链');
      assert.equal(harness.maxPendingOf('horizonWorker'), 1, '恢复后 horizonWorker 并行链峰值恰 1');
      assert.equal(harness.maxPendingOf('rippleWorker'), 1, '恢复后 rippleWorker 并行链峰值恰 1');

      /* 行形状自检：fixtureWakeLine 全链路可组装（pending 为两端存量实测：此处隐藏窗口两端经
       * 暂停确认后包/Worker 在队全 0、core 无在途定时器，故以 0 组装）。 */
      const pend = { core: 0, snowtale: 0, frostrink: 0, obsidian: 0, horizonWorker: 0, rippleWorker: 0 };
      const line = fixtureWakeLine({
        run: 'fx6-test-t' + targetMs, candidate: '0'.repeat(64), targetMs, elapsedMs: targetMs,
        start, end: trio.wakes(), before, resumed,
        chains: { core: 1, snowtale: 1, frostrink: 1, obsidian: 1, horizonWorker: 1, rippleWorker: 1 },
        pendingStart: pend, pendingEnd: pend,
      });
      assert.equal(line.rows.length, 6);
    } finally { try { trio.disposeSession(); } catch (e) { } }
  });
}

test('FX6 负向：摘掉 rippleWorker 的 ack（workerHarness 开关）→ 验停协议必须抓到 pauseTimedOut，good-path 断言翻红', async () => {
  const clock = createThemeTestClock();
  const harness = createThreePackWorkerHarness({ clock, suppressAck: { rippleWorker: true } });
  const trio = createThreePackWorld({ clock, workerHarness: harness });
  try {
    await mountTrio(trio);
    const live = liveInstances(trio);
    requireRealWorkers(trio, live);
    await setHidden(trio);
    /* 宿主 400ms 验停超时（WORKER_ACK_TIMEOUT_MS）到期：无 ack → 安全销毁＋pauseTimedOut 记账 */
    await trio.advance(600);
    const slot = trio.diagRow(live.obsidian).wakesWorkers.rippleWorker;
    assert.equal(slot.pauseTimedOut, true, '无 ack 必须被抓（pauseTimedOut 翻真——good-path 的 equal(false) 断言因此红）');
    assert.equal(harness.pendingOf('rippleWorker'), 0, '验停超时后安全销毁：ripple Worker 在队 0');
    assert.ok(harness.stats().find((s) => s.name === 'rippleWorker').ackSuppressed > 0, '自证：ack 由 Worker 代码真实发出、被替身开关从回程摘下（非自动回）');
    assert.ok(harness.stats().find((s) => s.name === 'rippleWorker').received >= 1, 'pause 消息确实派发进真实执行的 Worker 代码');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('FX6 缺省（不传 workerHarness／workerSurface）：包世界无 Worker 全局、无背景层——与既有行为逐字节一致', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });   /* 不传任何 FX6 开关 */
  try {
    await mountTrio(trio);
    const live = liveInstances(trio);
    assert.equal(trio.packWorldWindow.Worker, undefined, '包世界没有 Worker 全局');
    assert.equal(trio.packWorldWindow.Blob, undefined, '包世界没有 Blob 全局');
    const d = trio.diagRow(live.obsidian);
    assert.equal(d.horizon, null, 'horizon 未挂载（夹具无背景层＝既有行为）');
    assert.equal(d.ripple, null, 'ripple 未挂载（夹具无背景层＝既有行为）');
    /* 加法面（workerSurface）单独开启时才挂载为全回退（CLI 负向观察文件覆盖 mode=2d）。 */
    const clock2 = createThemeTestClock();
    const trio2 = createThreePackWorld({ clock: clock2, workerSurface: true });
    try {
      await mountTrio(trio2);
      const live2 = trio2.instanceOfTheme('obsidian', 'live');
      assert.equal(trio2.packWorldWindow.Worker, undefined, 'workerSurface 不引入 Worker 全局（全回退口径）');
      const d2 = trio2.diagRow(live2.instance);
      assert.equal(d2.horizon.mode, '2d', 'horizon 挂载并主线程回退（无 Worker 全局）');
      assert.equal(d2.ripple.mode, '2d', 'ripple 挂载并主线程回退（无 Worker 全局）');
    } finally { try { trio2.disposeSession(); } catch (e) { } }
  } finally { try { trio.disposeSession(); } catch (e) { } }
});
