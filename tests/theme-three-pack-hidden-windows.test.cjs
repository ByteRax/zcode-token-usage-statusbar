'use strict';
/* R2-A01（IF-R2.0 §1/§2/§4a）：隐藏窗口计量——03 §「先把测试变红」的三种目标时长。
 *
 * 每个隐藏窗口统一流程：hidden → 等暂停确认（三包 rAF 在队清零）→ t0=clock.now() →
 * `await advance(targetMs)`（唯一推时入口）→ 断言 elapsed 精确等于 targetMs →
 * 三包逐实例 rAF 触发／绘制／定时器 tick／自发 ipc 增量全 0（＋时钟级零定时器触发，拦截未归因残留）
 * → 恢复后每包恰好一条 rAF 链在队。
 *
 * 覆盖：10000ms（10s 常规窗口）、190000ms（跨 180s 用户最长空闲阈值）、反复切换 ≥3 轮 hidden→visible。
 * 已知预期红（包侧，A02/A03 修复范围）：基线 FrostRink 5s interval 隐藏期自续（190s 窗口约 +37 tick）、
 * 闲置边沿在隐藏内推进（ipc／timerTicks>0）；断言不降级，红即包侧缺陷证据。
 * 逐实例实测：夹具 wakeRows()（rAF 登记-触发-撤销、ctx 桩绘制、定时器 tick、traffic 自发 ipc）；
 * 夹具缺计量时报 FIXTURE-DEFECT（不静默跳过、不填 0）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld, hiddenSilence } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

const IDS = ['snowtale', 'frostrink', 'obsidian'];

function wakeRowsOf(trio) {
  if (!trio || typeof trio.wakeRows !== 'function') {
    throw new Error('FIXTURE-DEFECT(R2-A01): 夹具缺 wakeRows() 逐实例唤醒计量，隐藏窗口无法诚实断言');
  }
  return trio.wakeRows();
}
const rowById = (rows, instance) => {
  const row = rows.find((r) => r.instance === instance);
  if (!row) throw new Error('FIXTURE-DEFECT(R2-A01): wakeRows 快照缺实例 ' + instance.slice(0, 8));
  return row;
};

async function mountTrio(trio) {
  /* 各包真实动态路径可实测的设置（同 soak M22 口径）：frostrink hockey＋最短闲置（冻结过渡 60fps rAF）、
   * obsidian rainbow（fx 画布 ctx 桩绘制）、snowtale 夹具内走 DOM 雪 stats 帧（pixi 桩场景静态停放）。 */
  const settings = {
    frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
    obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
  };
  await trio.mountLiveInOrder(IDS, { settings });
  await trio.pump();
  await trio.waitAllReady();
}
/* 可见态正对照：obsidian／frostrink 的 rAF＋绘制、snowtale 的 stats 帧各通道逐包实测前进。 */
async function positiveControl(trio, live) {
  const w0 = wakeRowsOf(trio);
  await trio.advance(13000);   /* 跨 frostrink 10s 闲置边沿：freezing 过渡 60fps rAF 循环真实跑起来 */
  const w1 = wakeRowsOf(trio);
  assert.ok(rowById(w1, live.obsidian).rafFired > rowById(w0, live.obsidian).rafFired, '正对照：obsidian rAF 前进');
  assert.ok(rowById(w1, live.obsidian).draws > rowById(w0, live.obsidian).draws, '正对照：obsidian 绘制前进');
  assert.ok(rowById(w1, live.frostrink).rafFired > rowById(w0, live.frostrink).rafFired, '正对照：frostrink 冻结过渡 rAF 前进');
  assert.ok(rowById(w1, live.frostrink).draws > rowById(w0, live.frostrink).draws, '正对照：frostrink 绘制前进');
  assert.ok(rowById(w1, live.snowtale).ipc > rowById(w0, live.snowtale).ipc, '正对照：snowtale 动态路径（stats 帧）前进');
}
const liveMap = (trio) => {
  const map = {};
  for (const id of IDS) {
    const rec = trio.instanceOfTheme(id, 'live');
    if (!rec) throw new Error('夹具缺 ' + id + ' 的 live 实例');
    map[id] = rec.instance;
  }
  return map;
};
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

for (const targetMs of [10000, 190000]) {
  test(`隐藏窗口 ${targetMs}ms：暂停确认→elapsed 精确→零自主工作→恢复每包单链`, async () => {
    const clock = createThemeTestClock();
    const trio = createThreePackWorld({ clock });
    try {
      await mountTrio(trio);
      const live = liveMap(trio);

      /* 可见态正对照（独立段）：逐包实测各自动态通道前进，证明计量口径有效 */
      await positiveControl(trio, live);

      await setHidden(trio);
      const paused = wakeRowsOf(trio);
      for (const id of IDS) {
        assert.equal(rowById(paused, live[id]).rafPending, 0, `暂停确认：${id} 的 rAF 链已撤销`);
      }
      const t0 = clock.now();
      const timersAtPause = clock.stats.timersRun;
      await trio.advance(targetMs, { step: targetMs > 60000 ? 100 : 50 });
      const elapsed = clock.now() - t0;
      assert.equal(elapsed, targetMs, `隐藏窗口 elapsed 精确等于 ${targetMs}ms（实测 ${elapsed}）`);

      const afterHidden = wakeRowsOf(trio);
      const violation = hiddenSilence(paused, afterHidden, { clockTimersBefore: timersAtPause, clockTimersAfter: clock.stats.timersRun });
      assert.ok(!violation, `隐藏 ${targetMs}ms 三包零自主工作：` + (violation || '（静默）'));
      for (const id of IDS) {
        const a = rowById(paused, live[id]), b = rowById(afterHidden, live[id]);
        assert.equal(b.rafFired - a.rafFired, 0, `隐藏 ${targetMs}ms ${id} 零 rAF 触发`);
        assert.equal(b.draws - a.draws, 0, `隐藏 ${targetMs}ms ${id} 零绘制`);
        assert.equal(b.timerTicks - a.timerTicks, 0, `隐藏 ${targetMs}ms ${id} 零定时器自唤醒（基线预期红：FrostRink interval，A02 修复范围）`);
        assert.equal(b.ipc - a.ipc, 0, `隐藏 ${targetMs}ms ${id} 零自发 ipc`);
      }

      setVisible(trio);
      await trio.pump();
      await trio.advance(500);
      const resumed = wakeRowsOf(trio);
      for (const id of IDS) {
        const a = rowById(afterHidden, live[id]), b = rowById(resumed, live[id]);
        assert.ok(b.rafFired > a.rafFired, `恢复后 ${id} 重新出帧（${a.rafFired} → ${b.rafFired}）`);
        assert.equal(b.rafPending, 1, `恢复后 ${id} 恰一条 rAF 链在队（实测 ${b.rafPending}）`);
      }
    } finally { try { trio.disposeSession(); } catch (e) { } }
  });
}

test('反复切换 hidden→visible ≥3 轮：每窗口 elapsed 精确等于 2000ms、暂停确认、恢复每包单链', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    await mountTrio(trio);
    const live = liveMap(trio);
    await positiveControl(trio, live);   /* 先使三包动态路径工作（frostrink 入冻结态，恢复语义才可测） */
    for (let round = 1; round <= 3; round++) {
      const windowStart = wakeRowsOf(trio);
      await setHidden(trio);
      const paused = wakeRowsOf(trio);
      for (const id of IDS) {
        assert.equal(rowById(paused, live[id]).rafPending, 0, `第 ${round} 轮暂停确认：${id} rAF 链已撤销`);
      }
      const t0 = clock.now();
      const timersAtPause = clock.stats.timersRun;
      await trio.advance(2000);
      assert.equal(clock.now() - t0, 2000, `第 ${round} 轮隐藏窗口 elapsed 恰 2000ms（实测 ${clock.now() - t0}）`);
      const windowEnd = wakeRowsOf(trio);
      const violation = hiddenSilence(windowStart, windowEnd, { clockTimersBefore: timersAtPause, clockTimersAfter: clock.stats.timersRun });
      assert.ok(!violation, `第 ${round} 轮隐藏期零自主工作：` + (violation || '（静默）'));
      setVisible(trio);
      await trio.pump();
      await trio.advance(500);
      const resumed = wakeRowsOf(trio);
      for (const id of IDS) {
        assert.ok(rowById(resumed, live[id]).rafFired > rowById(windowEnd, live[id]).rafFired, `第 ${round} 轮恢复：${id} 重新出帧`);
        assert.equal(rowById(resumed, live[id]).rafPending, 1, `第 ${round} 轮恢复：${id} 恰一条 rAF 链在队（实测 ${rowById(resumed, live[id]).rafPending}）`);
      }
    }
  } finally { try { trio.disposeSession(); } catch (e) { } }
});
