'use strict';
/* Theme Engine 2.1 · 三真包长稳硬门（08-VERIFY「硬门」＋ matrix M22／M28；R2-A01 重写，IF-R2.0）。
 *
 * 用三真包并发夹具（tests/helpers/theme-three-pack.cjs）跑真实 snowtale／frostrink／obsidian 工厂原文：
 * 1. 50 轮挂载–销毁：每轮后监听／observer／画布／rAF／定时器台账与第 1 轮后相同（不随轮数增长），
 *    诊断登记表键数归零（M28「50 次切换后监听器、任务、Worker 和 DOM 回到基线」）。
 *    画布口径：「画布回基线」只对夹具实际创建的画布（snowtale／frostrink 场景画布）成立——
 *    obsidian 默认 legacy 光效不创建 fx 画布，其 fx 画布的销毁钉在 theme-pack-obsidian-lights*
 *    （下方 M28 变体以 rainbow 光效补足这一覆盖）。
 * 2. 隐藏稳定 10 秒：hidden → 等暂停确认（三包 rAF 在队清零）→ t0=clock.now() → await advance(10000)
 *    （唯一推时入口）→ elapsed 恰 10000 且三包逐实例 rAF 触发／绘制／定时器 tick／自发 ipc 增量全 0
 *    （M22「隐藏稳定期主题绘制为零」）；恢复可见后每包恰好一条 rAF 链在队（不是「≤3」、不是 some）。
 *    逐实例实测口径：优先 IF-R2.0 §4a diagRow(instance).wakes（包侧 A02/A03/A04 落地前由夹具台账
 *    dom.ledger／clock／traffic 交叉：wakeRows() 的 rAF 登记-触发-撤销、ctx 桩绘制计数、定时器 tick、
 *    自发 ipc 帧数）；夹具缺计量时报 FIXTURE-DEFECT（历史假绿根因之一），绝不 null 跳过、不填 0。
 * 口径：夹具级（Pixi／Canvas2D／Worker 均为桩）——证明的是脚本层的资源配对与隐藏期零自主动画，
 * 不是真机 GPU／合成器行为；真机指标另见 08 的隔离实例采样。
 * 已知预期红（包侧，A02/A03 修复范围，本文件断言不降级）：基线上 FrostRink 的 5s interval 在隐藏期自续
 * （timerTicks／时钟级定时器增量>0）；恢复链与暂停确认的包侧缺陷同样如实红。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld, hiddenSilence } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

const ROUNDS = 50;
const IDS = ['snowtale', 'frostrink', 'obsidian'];

/* 逐实例测量行（夹具台账口径）。夹具没有 R2-A01 计量＝夹具缺陷（历史假绿根因），显式失败不静默跳过。 */
function wakeRowsOf(trio) {
  if (!trio || typeof trio.wakeRows !== 'function') {
    throw new Error('FIXTURE-DEFECT(R2-A01): 夹具缺 wakeRows() 逐实例唤醒计量，M22/M28 无法诚实断言（不得用 null 跳过／some／全局 rAF≤3 代替）');
  }
  return trio.wakeRows();
}
const rowById = (rows, instance) => {
  const row = rows.find((r) => r.instance === instance);
  if (!row) throw new Error('FIXTURE-DEFECT(R2-A01): wakeRows 快照缺实例 ' + instance.slice(0, 8));
  return row;
};
const liveInstances = (trio) => {
  const map = {};
  for (const id of IDS) {
    const rec = trio.instanceOfTheme(id, 'live');
    if (!rec) throw new Error('夹具缺 ' + id + ' 的 live 实例');
    map[id] = rec.instance;
  }
  return map;
};

test('M28：三真包 50 轮挂载–销毁后监听／observer／画布／rAF／定时器回基线，诊断登记表清空', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const sum = () => JSON.parse(JSON.stringify(trio.dom.ledger.summary(clock)));
  const diagKeys = () => Object.keys(trio.packWorldWindow.__raxThemeDiags || {}).length;
  let firstAfter = null;
  try {
    for (let r = 1; r <= ROUNDS; r++) {
      await trio.mountLiveInOrder(['snowtale', 'frostrink', 'obsidian']);
      await trio.pump();
      await trio.waitAllReady();
      trio.publish(trio.snapshotWith([]));
      await trio.pump();
      await trio.advance(60);   /* R2：唯一推时入口，严格 await（旧代码漏 await＝并发拨钟） */
      await trio.pump();
      const after = sum();
      if (r === 1) firstAfter = after;
      else {
        assert.equal(after.listeners.active, firstAfter.listeners.active, `第 ${r} 轮：监听器回基线`);
        assert.equal(after.observers.active, firstAfter.observers.active, `第 ${r} 轮：observer 回基线`);
        assert.equal(after.canvases.live, firstAfter.canvases.live, `第 ${r} 轮：画布回基线`);
        assert.equal(after.raf.pending, firstAfter.raf.pending, `第 ${r} 轮：rAF 排队回基线`);
        assert.equal(after.timers.pending, firstAfter.timers.pending, `第 ${r} 轮：定时器排队回基线`);
      }
      assert.equal(diagKeys(), 0, `第 ${r} 轮：__raxThemeDiags 键数归零`);
    }
    /* 会话销毁后也不留悬挂：再量一次，台账与第一轮后相同 */
    trio.disposeSession();
    await trio.pump(2);
    const last = sum();
    assert.ok(last.listeners.active <= firstAfter.listeners.active, '销毁会话后监听器不多于基线');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('M28 变体：obsidian 光效非 legacy（rainbow）下 50 轮挂载–销毁后画布（含 fx 画布）回基线，诊断登记表清空', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const sum = () => JSON.parse(JSON.stringify(trio.dom.ledger.summary(clock)));
  const diagKeys = () => Object.keys(trio.packWorldWindow.__raxThemeDiags || {}).length;
  /* 仅覆盖 obsidian 的 lightFx（真 spec defaults 打底，validateSettings 不缺键）；rainbow 是持续动画
   * 模式，fx painter 每轮创建 zu-obs-fx-canvas、销毁时 remove——本变体钉的就是这块画布的配对。 */
  const settings = { obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }) };
  let firstAfter = null;
  try {
    for (let r = 1; r <= ROUNDS; r++) {
      await trio.mountLiveInOrder(['snowtale', 'frostrink', 'obsidian'], { settings });
      await trio.pump();
      await trio.waitAllReady();
      trio.publish(trio.snapshotWith([]));
      await trio.pump();
      await trio.advance(60);
      await trio.pump();
      const after = sum();
      if (r === 1) firstAfter = after;
      else {
        assert.equal(after.listeners.active, firstAfter.listeners.active, `第 ${r} 轮：监听器回基线`);
        assert.equal(after.observers.active, firstAfter.observers.active, `第 ${r} 轮：observer 回基线`);
        assert.equal(after.canvases.live, firstAfter.canvases.live, `第 ${r} 轮：画布（含 obsidian fx 画布）回基线`);
        assert.equal(after.raf.pending, firstAfter.raf.pending, `第 ${r} 轮：rAF 排队回基线`);
        assert.equal(after.timers.pending, firstAfter.timers.pending, `第 ${r} 轮：定时器排队回基线`);
      }
      assert.equal(diagKeys(), 0, `第 ${r} 轮：__raxThemeDiags 键数归零`);
    }
    trio.disposeSession();
    await trio.pump(2);
    const last = sum();
    assert.ok(last.listeners.active <= firstAfter.listeners.active, '销毁会话后监听器不多于基线');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('M22：文档隐藏稳定 10 秒三包逐实例零自主工作；恢复可见后每包恰好一条 rAF 链', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    /* 各包真实动态路径在夹具里可实测的正对照设置：
     * frostrink＝hockey＋legacy 选场＋最短 10s 闲置（闲置→freezing 过渡期 60fps rAF 循环）；
     * obsidian＝rainbow（fx 画布 ctx 桩绘制可实测；legacy 不建 fx 画布）；
     * snowtale＝夹具内 pixi 走桩、场景静态门停放（无 canvas／rAF 动画路径），其夹具可见动态路径
     * 是 DOM 雪的 stats 帧上报（ipc 实测）。三包各自通道逐包断言，不用 null 跳过／some／全局总量。 */
    const settings = {
      frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
      obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
    };
    await trio.mountLiveInOrder(IDS, { settings });
    await trio.pump();
    await trio.waitAllReady();
    const live = liveInstances(trio);

    /* 可见态正对照（独立段，逐包实测各自通道前进） */
    const w0 = wakeRowsOf(trio);
    await trio.advance(13000);   /* 跨 frostrink 10s 闲置边沿：freezing 过渡 60fps rAF 循环真实跑起来 */
    const w1 = wakeRowsOf(trio);
    assert.ok(rowById(w1, live.obsidian).rafFired - rowById(w0, live.obsidian).rafFired > 0, '正对照：obsidian rAF 实际触发前进');
    assert.ok(rowById(w1, live.obsidian).draws - rowById(w0, live.obsidian).draws > 0, '正对照：obsidian 实际绘制前进（ctx 桩计数）');
    assert.ok(rowById(w1, live.frostrink).rafFired - rowById(w0, live.frostrink).rafFired > 0, '正对照：frostrink 冻结过渡 rAF 前进');
    assert.ok(rowById(w1, live.frostrink).draws - rowById(w0, live.frostrink).draws > 0, '正对照：frostrink 实际绘制前进（ctx 桩计数）');
    assert.ok(rowById(w1, live.snowtale).ipc - rowById(w0, live.snowtale).ipc > 0, '正对照：snowtale 动态路径（DOM 雪 stats 帧）前进');

    /* 隐藏：等暂停确认（三包 rAF 在队清零），再记 t0，唯一入口推 10 秒 */
    trio.dom.doc.visibilityState = 'hidden';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    const paused = wakeRowsOf(trio);
    for (const id of IDS) {
      assert.equal(rowById(paused, live[id]).rafPending, 0, `暂停确认：hidden 后 ${id} 的 rAF 链已撤销（在队 ${rowById(paused, live[id]).rafPending}）`);
    }
    const t0 = clock.now();
    const timersAtPause = clock.stats.timersRun;
    await trio.advance(10000);
    const elapsed = clock.now() - t0;
    assert.equal(elapsed, 10000, `隐藏窗口计量恰 10000ms（实测 ${elapsed}）`);

    /* 隐藏期逐实例零自主工作（rafFired／draws／timerTicks／ipc 增量全 0）＋时钟级零定时器触发 */
    const hidden = wakeRowsOf(trio);
    const violation = hiddenSilence(paused, hidden, { clockTimersBefore: timersAtPause, clockTimersAfter: clock.stats.timersRun });
    assert.ok(!violation, '隐藏 10 秒三包零自主工作：' + (violation || '（静默）'));
    /* 显式逐包再断言一遍（不依赖聚合消息，逐包独立成句） */
    for (const id of IDS) {
      const a = rowById(paused, live[id]), b = rowById(hidden, live[id]);
      assert.equal(b.rafFired - a.rafFired, 0, `隐藏 10 秒 ${id} 零 rAF 触发`);
      assert.equal(b.draws - a.draws, 0, `隐藏 10 秒 ${id} 零绘制`);
      assert.equal(b.timerTicks - a.timerTicks, 0, `隐藏 10 秒 ${id} 零定时器自唤醒（基线预期红：FrostRink 5s interval 自续＋obsidian 120ms policy 阶梯，A02/A04 修复范围）`);
      assert.equal(b.ipc - a.ipc, 0, `隐藏 10 秒 ${id} 零自发 ipc`);
    }

    /* 恢复可见：每包重新出帧，且每包恰好一条 rAF 链在队（不是 ≤3、不是 some） */
    trio.dom.doc.visibilityState = 'visible';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    await trio.advance(500);
    const resumed = wakeRowsOf(trio);
    for (const id of IDS) {
      const a = rowById(hidden, live[id]), b = rowById(resumed, live[id]);
      assert.ok(b.rafFired > a.rafFired, `恢复后 ${id} 重新出帧（${a.rafFired} → ${b.rafFired}）`);
      assert.equal(b.rafPending, 1, `恢复后 ${id} 恰一条 rAF 链在队（实测 ${b.rafPending}）`);
    }
  } finally { try { trio.disposeSession(); } catch (e) { } }
});
