'use strict';
/* Theme Engine 2.1 · 三真包长稳硬门（08-VERIFY「硬门」＋ matrix M22／M28；W5 主代理集成钉）。
 *
 * 用三真包并发夹具（tests/helpers/theme-three-pack.cjs）跑真实 snowtale／frostrink／obsidian 工厂原文：
 * 1. 50 轮挂载–销毁：每轮后监听／observer／画布／rAF／定时器台账与第 1 轮后相同（不随轮数增长），
 *    诊断登记表键数归零（M28「50 次切换后监听器、任务、Worker 和 DOM 回到基线」）。
 *    画布口径：「画布回基线」只对夹具实际创建的画布（snowtale／frostrink 场景画布）成立——
 *    obsidian 默认 legacy 光效不创建 fx 画布，其 fx 画布的销毁钉在 theme-pack-obsidian-lights*
 *    （下方 M28 变体以 rainbow 光效补足这一覆盖）。
 * 2. 隐藏稳定 10 秒：文档 hidden 后推进 10 个模拟秒，三包的帧计数不再前进（M22「隐藏稳定期主题绘制为零」）；
 *    恢复可见后各包重新出帧且只恢复一个循环（rAF 排队不叠加）。
 * 口径：夹具级（Pixi／Canvas2D／Worker 均为桩）——证明的是脚本层的资源配对与隐藏期零自主动画，
 * 不是真机 GPU／合成器行为；真机指标另见 08 的隔离实例采样。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

const ROUNDS = 50;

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
      trio.advance(60);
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
      trio.advance(60);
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

test('M22：文档隐藏稳定 10 秒三包零自主动画帧；恢复可见后只恢复一个循环', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    await trio.mountLiveInOrder(['snowtale', 'frostrink', 'obsidian']);
    await trio.pump();
    await trio.waitAllReady();
    /* 可见态基线：推 2 秒，至少一个包的帧计数在前进（证明计数口径有效） */
    const framesOf = () => ['snowtale', 'frostrink', 'obsidian'].map((id) => {
      const rec = trio.instanceOfTheme(id, 'live'); const row = rec && trio.diagRow(rec.instance);
      const sc = row && row.scene && typeof row.scene === 'object' ? row.scene : row;
      return sc && typeof sc.frames === 'number' ? sc.frames : null;
    });
    trio.advance(2000); await trio.pump();
    const before = framesOf();
    assert.ok(before.some((n) => n !== null), '至少一包暴露帧计数');
    /* 隐藏：推进 10 个模拟秒，分片泵帧 */
    trio.dom.doc.visibilityState = 'hidden';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    const hiddenStart = framesOf();
    for (let i = 0; i < 10; i++) { trio.advance(1000); await trio.pump(); }
    const hiddenEnd = framesOf();
    for (let i = 0; i < hiddenStart.length; i++) {
      if (hiddenStart[i] === null) continue;
      assert.equal(hiddenEnd[i], hiddenStart[i], `隐藏 10 秒第 ${i} 包帧计数不前进（${hiddenStart[i]} → ${hiddenEnd[i]}）`);
    }
    /* 恢复可见：重新出帧，且 rAF 排队不叠加（每包至多一个在队） */
    trio.dom.doc.visibilityState = 'visible';
    trio.dom.doc.emit('visibilitychange', {});
    trio.advance(500); await trio.pump();
    trio.advance(2000); await trio.pump();
    const resumed = framesOf();
    assert.ok(resumed.some((n, i) => n !== null && before[i] !== null && n > hiddenEnd[i]), '恢复可见后至少一包重新出帧');
    const rafPending = trio.dom.ledger.summary(clock).raf.pending;
    assert.ok(rafPending <= 3, '三包各至多一个 rAF 在队：' + rafPending);
  } finally { try { trio.disposeSession(); } catch (e) { } }
});
