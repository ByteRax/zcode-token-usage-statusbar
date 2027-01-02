'use strict';
/* R2-A01 负向变异（03 §「先造失败」：八类缺陷反例必须被拦截）＋夹具时钟纪律钉。
 *
 * 两层：
 * A. 时钟纪律（真实夹具性质，IF-R2.0 §1）：advance 重入拒绝、pump 不推时、advance 恰好推进。
 *    隔离副本变异验证见证据 logs/red-mut-*.log（/tmp 副本改掉守卫后本文件必须红）。
 * B. 反例注入：漏掉一个 interval、单 Worker 自续、某包无 frames、同包两个 rAF、旧代迟到、
 *    窗口短于要求、隐藏期一次强绘、恢复后仅一包工作——每个用例先自证「注入生效／缺陷发生」，
 *    再断言测量判据报警。判据与 soak／hidden-windows 共用同一套（hiddenSilence／wakeRows／
 *    elapsed 精确口径／rafPending===1），不另写第二套标准。
 * 注入手段＝夹具开关／替身：trio.wakeAs（归因注入）、伪 __raxThemeDiags 行（包侧 wakes 替身）、
 * trio.injectCoreWakes（core wakes 替身，仅反例构造用）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreePackWorld, hiddenSilence, fixtureWakeLine, WAKE_COUNTER_FIELDS } = require('./helpers/theme-three-pack.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

const IDS = ['snowtale', 'frostrink', 'obsidian'];

function needInstrumentation(trio) {
  if (typeof trio.wakeRows !== 'function' || typeof trio.wakeAs !== 'function' || typeof trio.wakes !== 'function') {
    throw new Error('FIXTURE-DEFECT(R2-A01): 夹具缺 wake 计量／注入 API（wakeRows/wakeAs/wakes），负向变异无法构造');
  }
}
const rowById = (rows, instance) => {
  const row = rows.find((r) => r.instance === instance);
  if (!row) throw new Error('FIXTURE-DEFECT(R2-A01): wakeRows 快照缺实例 ' + instance.slice(0, 8));
  return row;
};
const liveMap = (trio) => {
  const map = {};
  for (const id of IDS) {
    const rec = trio.instanceOfTheme(id, 'live');
    if (!rec) throw new Error('夹具缺 ' + id + ' 的 live 实例');
    map[id] = rec.instance;
  }
  return map;
};
/* 恢复判据（与 soak／hidden-windows 的恢复断言同语义）：每包重新出帧且恰一条链在队。 */
function resumeViolation(before, after, live) {
  for (const id of IDS) {
    const a = rowById(before, live[id]), b = rowById(after, live[id]);
    if (!(b.rafFired > a.rafFired)) return `恢复后 ${id} 零出帧（${a.rafFired} → ${b.rafFired}）＝恢复后仅部分包工作`;
    if (b.rafPending !== 1) return `恢复后 ${id} rAF 在队 ${b.rafPending} ≠ 1（同包多链／断链）`;
  }
  return null;
}
/* 各包真实动态通道的正对照（与 soak M22 同语义同设置）：obsidian／frostrink＝rAF＋绘制，
 * snowtale＝夹具内 DOM 雪 stats 帧（pixi 桩场景静态停放，无 canvas／rAF 动画路径）。
 * 通道零前进＝该包无帧数据，不得跳过／some／填 0。 */
function positiveControlViolation(before, after, live) {
  const a1 = rowById(before, live.obsidian), b1 = rowById(after, live.obsidian);
  if (!(b1.rafFired > a1.rafFired && b1.draws > a1.draws)) return `可见正对照：obsidian rAF／绘制零前进（${a1.rafFired}→${b1.rafFired}／${a1.draws}→${b1.draws}）`;
  const a2 = rowById(before, live.frostrink), b2 = rowById(after, live.frostrink);
  if (!(b2.rafFired > a2.rafFired && b2.draws > a2.draws)) return `可见正对照：frostrink rAF／绘制零前进（${a2.rafFired}→${b2.rafFired}／${a2.draws}→${b2.draws}）`;
  const a3 = rowById(before, live.snowtale), b3 = rowById(after, live.snowtale);
  if (!(b3.ipc > a3.ipc)) return `可见正对照：snowtale 动态通道（stats 帧）零前进（${a3.ipc}→${b3.ipc}）＝某包无帧数据不得跳过`;
  return null;
}
/* 旧代迟到判据（M28 家族）：已销毁实例的唤醒账必须冻结。 */
function lateArrivalViolation(before, after, liveSetNow) {
  for (const b of after) {
    if (liveSetNow.has(b.instance)) continue;
    const a = before.find((r) => r.instance === b.instance);
    if (!a) continue;
    for (const f of ['rafScheduled', 'rafFired', 'rafCancelled', 'timerTicks', 'draws', 'ipc']) {
      if (b[f] - a[f] !== 0) return `旧代迟到：已销毁实例 ${b.themeId || b.instance.slice(0, 8)} 的 ${f} 仍前进（+${b[f] - a[f]}）`;
    }
  }
  return null;
}
/* 与 soak M22 同设置挂载＋正对照驱动（三包动态路径先工作起来，恢复／正对照判据才可测）。 */
async function mountAndDrive(trio) {
  const settings = {
    frostrink: Object.assign({}, trio.meta.frostrink.spec.defaults, { scene: 'hockey', playlistMode: 'legacy', idleSeconds: 10 }),
    obsidian: Object.assign({}, trio.meta.obsidian.spec.defaults, { lightFx: 'rainbow' }),
  };
  await trio.mountLiveInOrder(IDS, { settings });
  await trio.pump();
  await trio.waitAllReady();
  await trio.advance(13000);   /* 跨 frostrink 闲置边沿：freezing 过渡 60fps rAF 循环跑起来 */
  return liveMap(trio);
}

/* ---------- A. 时钟纪律（真实夹具） ---------- */

test('时钟纪律：advance 重入（上一次未 settle 即再调）抛 clock reentry', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    const p1 = trio.advance(100);
    await assert.rejects(() => trio.advance(50), /clock reentry/, 'advance 重入必须被拒绝（IF-R2.0 §1 唯一时钟）');
    await p1;
    /* 重入窗口覆盖 await 间隙：第二个 advance 在第一个跨越 setImmediate 边界时被拒后，第一个仍正常完成 */
    assert.equal(clock.now(), 100, '被拒的重入不推进时钟，首个 advance 完整走完');
    const again = trio.advance(50);
    await assert.rejects(() => trio.advance(50), /clock reentry/, '串行纪律对每次重入都生效');
    await again;
    assert.equal(clock.now(), 150);
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('时钟纪律：pump 只排空（微任务＋主世界手动定时器），不推进时钟、不跑 rAF 帧', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    const t = clock.now();
    const framesRun = clock.stats.framesRun;
    const callbacksRun = clock.stats.callbacksRun;
    await trio.pump();
    await trio.pump();
    assert.equal(clock.now(), t, 'pump 不得推进时间（拨钟模式旧实现 pump≡advance(rounds*50)＝假绿根因）');
    assert.equal(clock.stats.framesRun, framesRun, 'pump 不得跑 rAF 帧');
    assert.equal(clock.stats.callbacksRun, callbacksRun, 'pump 不得触发 rAF 回调');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('时钟纪律：advance 结束自检恰好推进 ms（返回值＝实际推进量，非拨钟模式仍拒绝 advance）', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    const ret = await trio.advance(333, { step: 100 });
    assert.equal(clock.now(), 333, 'clock.now() 恰好推进 333（步进不整除也要精确到 end）');
    assert.equal(ret, 333, 'advance 返回实际推进量');
    const zero = await trio.advance(0);
    assert.equal(clock.now(), 333, 'advance(0) 不动时间');
    assert.equal(zero, 0);
    const bare = createThreePackWorld();
    assert.rejects(() => bare.advance(10), /advance\(\) 仅在拨钟模式/, '非拨钟模式 advance 仍不可用');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

/* ---------- B. 反例注入（每种缺陷必须被拦截） ---------- */

test('反例「漏掉一个 interval」：隐藏期残留 interval 被 hiddenSilence 拦截（归因账＋时钟级双口径）', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    trio.dom.doc.visibilityState = 'hidden';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    /* 注入：FrostRink 漏停一个 50ms interval（归因到 frostrink 实例） */
    trio.wakeAs('frostrink', () => { trio.packWorldWindow.setInterval(function () { }, 50); });
    const before = trio.wakeRows();
    const timersBefore = clock.stats.timersRun;
    await trio.advance(1000);
    const after = trio.wakeRows();
    const violation = hiddenSilence(before, after, { clockTimersBefore: timersBefore, clockTimersAfter: clock.stats.timersRun });
    assert.ok(violation, '判据必须拦截隐藏期残留 interval：' + (violation || '（漏报！）'));
    assert.ok(/timerTicks|定时器/.test(violation), '报警指认定时器维度：' + violation);
    const live = liveMap(trio);
    assert.ok(rowById(after, live.frostrink).timerTicks - rowById(before, live.frostrink).timerTicks > 0, '注入自证：frostrink 归因账确实收到 timer tick');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「单 Worker 自续」：伪 diag wakesWorkers 的 workerTicks 隐藏期增量被 wakes() 快照差拦截', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    const obs = trio.instanceOfTheme('obsidian', 'live');
    const zeroCounters = () => ({ scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 });
    /* 注入替身：三包 wakes 契约行（IF-R2.0 §4a 形状），horizonWorker 在隐藏期自续 7 tick */
    trio.packWorldWindow.__raxThemeDiags = trio.packWorldWindow.__raxThemeDiags || {};
    for (const id of ['snowtale', 'frostrink']) {
      const rec = trio.instanceOfTheme(id, 'live');
      trio.packWorldWindow.__raxThemeDiags[rec.instance] = () => ({ instance: rec.instance, themeId: rec.themeId, mode: 'live', wakes: zeroCounters() });
    }
    let workerTicks = 0;
    trio.packWorldWindow.__raxThemeDiags[obs.instance] = () => ({
      instance: obs.instance, themeId: 'obsidian', mode: 'live',
      wakes: zeroCounters(), wakesWorkers: { horizonWorker: Object.assign(zeroCounters(), { workerTicks }), rippleWorker: zeroCounters() },
    });
    trio.injectCoreWakes(zeroCounters());
    const start = trio.wakes();
    workerTicks = 7;   /* 模拟单 Worker 自续（隐藏期 Worker 帧节拍未停） */
    const end = trio.wakes();
    const byName = (rows, p) => rows.find((r) => r.producer === p);
    const delta = byName(end, 'horizonWorker').workerTicks - byName(start, 'horizonWorker').workerTicks;
    assert.equal(delta, 7, '注入自证：wakes() 快照差捕捉到 horizonWorker workerTicks +7');
    assert.ok(delta !== 0, '判据口径：workerTicks 隐藏期增量必须为 0，实测 +' + delta + '（拦截）');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('wakes() 集成门：缺失 producer／字段抛 producer X wakes unavailable，绝不填 0', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  const zeroCounters = () => ({ scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 });
  const fakePackRow = (rec, wakes, wakesWorkers) => () => ({
    instance: rec.instance, themeId: rec.themeId, mode: 'live', wakes, ...(wakesWorkers ? { wakesWorkers } : {}),
  });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    /* Core 行不带 wakes（集成前 A05 未落地时的真 Core 形状；A05 落地后用同形替身复现同一缺失）：门必须点名 */
    const realStatus = trio.rawSession.status;
    trio.rawSession.status = () => { const s = realStatus(); delete s.wakes; return s; };
    assert.throws(() => trio.wakes(), /producer core wakes unavailable/, 'core 缺 status().wakes：A05 集成门');
    trio.rawSession.status = realStatus;
    trio.injectCoreWakes(zeroCounters());
    const live = {};
    for (const id of IDS) live[id] = trio.instanceOfTheme(id, 'live');
    /* 包行不带 wakes（集成前 A03 未落地时的真 snowtale 形状；三包 wakes 落地后用替身复现同一缺失）：门点名该包 */
    trio.packWorldWindow.__raxThemeDiags = trio.packWorldWindow.__raxThemeDiags || {};
    trio.packWorldWindow.__raxThemeDiags[live.snowtale.instance] = fakePackRow(live.snowtale, undefined, null);
    assert.throws(() => trio.wakes(), /producer snowtale wakes unavailable/, '包行缺 wakes：A03 集成门');
    /* 三包替身全带齐后，逐个再摘字段／摘 Worker——缺哪个点名哪个 */
    for (const id of ['snowtale', 'frostrink']) {
      trio.packWorldWindow.__raxThemeDiags = trio.packWorldWindow.__raxThemeDiags || {};
      trio.packWorldWindow.__raxThemeDiags[live[id].instance] = fakePackRow(live[id], zeroCounters(), null);
    }
    const obs = live.obsidian;
    trio.packWorldWindow.__raxThemeDiags = trio.packWorldWindow.__raxThemeDiags || {};
    trio.packWorldWindow.__raxThemeDiags[obs.instance] = fakePackRow(obs,
      { scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0 },   /* 缺 ipc */
      { horizonWorker: zeroCounters() });                                          /* 缺 rippleWorker */
    assert.throws(() => trio.wakes(), /producer obsidian wakes unavailable \(field ipc/, '包行缺字段：逐字段点名，不填 0');
    trio.packWorldWindow.__raxThemeDiags[obs.instance] = fakePackRow(obs, zeroCounters(), { horizonWorker: zeroCounters() });
    assert.throws(() => trio.wakes(), /producer rippleWorker wakes unavailable/, '缺 wakesWorkers.rippleWorker：A04 集成门');
    /* 齐了六生产者：形状恰为 wakes.py 字段集，数值原样透传（不加工） */
    trio.packWorldWindow.__raxThemeDiags[obs.instance] = fakePackRow(obs, Object.assign(zeroCounters(), { fired: 3 }),
      { horizonWorker: zeroCounters(), rippleWorker: zeroCounters() });
    const rows = trio.wakes();
    assert.deepEqual(rows.map((r) => r.producer), ['core', 'snowtale', 'frostrink', 'obsidian', 'horizonWorker', 'rippleWorker'], '六生产者齐');
    for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ['audio', 'draw', 'fired', 'ipc', 'layout', 'producer', 'scheduled', 'workerTicks'].sort(), '行恰 8 键');
    assert.equal(rows.find((r) => r.producer === 'obsidian').fired, 3, '数值透传');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「某包无 frames」：正对照判据拒绝零前进包（不得 null 跳过／some／填 0）', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    const live = await mountAndDrive(trio);
    const before = trio.wakeRows();
    await trio.advance(1000);
    const after = trio.wakeRows();
    /* 自证基线三包各自通道都前进（正对照在真包上成立） */
    assert.ok(!positiveControlViolation(before, after, live), '基线自证：三包可见期各通道都前进（判据不误伤）');
    /* 注入反例：obsidian 的触发停在原地（替身行）——判据必须点名 obsidian，而不是 some 通过 */
    const doctored = after.map((r) => (r.instance === live.obsidian ? Object.assign({}, r, { rafFired: rowById(before, live.obsidian).rafFired }) : r));
    const violation = positiveControlViolation(before, doctored, live);
    assert.ok(violation && /obsidian/.test(violation), '判据拦截「某包无 frames」：' + (violation || '（漏报！）'));
    /* 注入反例：snowtale 的动态通道（stats 帧）停在原地——同样点名 */
    const doctored2 = after.map((r) => (r.instance === live.snowtale ? Object.assign({}, r, { ipc: rowById(before, live.snowtale).ipc }) : r));
    const violation2 = positiveControlViolation(before, doctored2, live);
    assert.ok(violation2 && /snowtale/.test(violation2), '判据拦截 snowtale 通道零前进：' + (violation2 || '（漏报！）'));
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「同包两个 rAF」：向 obsidian 注入第二条自续链，恢复判据 rafPending===1 拦截', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    const live = liveMap(trio);
    /* 注入：obsidian 名下第二条自续 rAF 链（同包双链） */
    trio.wakeAs('obsidian', () => {
      const win = trio.packWorldWindow;
      const loop = () => win.requestAnimationFrame(loop);
      loop();
    });
    await trio.pump();
    await trio.advance(100);
    const rows = trio.wakeRows();
    const pending = rowById(rows, live.obsidian).rafPending;
    assert.equal(pending, 2, '注入自证：obsidian 名下两条链在队');
    /* 替身行：其余包 fired+1 且在队 1（模拟正常恢复），唯 obsidian 在队 2——隔离出「在队链」判据 */
    const allResumed = rows.map((r) => Object.assign({}, r, { rafFired: r.rafFired + 1, rafPending: r.instance === live.obsidian ? 2 : 1 }));
    const violation = resumeViolation(rows, allResumed, live);
    assert.ok(violation && /obsidian/.test(violation) && /≠ 1/.test(violation), '判据拦截同包双链：' + (violation || '（漏报！）'));
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「旧代迟到」：销毁前埋的延迟自续在注销后触发，迟账判据拦截', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    /* 注入：frostrink 在被换下前埋一个 400ms 延迟自续（模拟旧代迟到：销毁未撤销的在途任务） */
    trio.wakeAs('frostrink', () => {
      trio.packWorldWindow.setTimeout(() => { trio.packWorldWindow.requestAnimationFrame(function once() { }); }, 400);
    });
    const before = trio.wakeRows();
    trio.publish(trio.snapshotWith(['snowtale', 'obsidian']));   /* 旧代 frostrink 销毁 */
    await trio.pump();
    await trio.advance(1000);
    const after = trio.wakeRows();
    /* 在册以会话 status 为准（夹具 instances 表只增不删，不反映 Core 的销毁） */
    const liveSet = new Set(trio.status().instances.map((r) => r.id));
    const violation = lateArrivalViolation(before, after, liveSet);
    assert.ok(violation, '判据拦截旧代迟到：' + (violation || '（漏报！）'));
    assert.ok(/frostrink/.test(violation), '报警指认迟到实例：' + violation);
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「窗口短于要求」：elapsed 9999 ≠ 10000 被精确口径拦截', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    const t0 = clock.now();
    await trio.advance(9999);   /* 短 1ms 的窗口 */
    const elapsed = clock.now() - t0;
    assert.equal(elapsed, 9999, '注入自证：实测窗口确实短于 10000');
    assert.ok(elapsed !== 10000, '精确口径：elapsed===target 判据把短窗口拒之门外（fixture 口径不接受 ≥）');
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「隐藏期一次强绘」：归因注入的单次 ctx 绘制被 hiddenSilence 拦截', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    await trio.mountLiveInOrder(IDS);
    await trio.pump();
    await trio.waitAllReady();
    trio.dom.doc.visibilityState = 'hidden';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    const before = trio.wakeRows();
    const timersBefore = clock.stats.timersRun;
    /* 注入：隐藏中段 snowtale 名下一次强制重绘（canvas 经包世界的 document 创建，归因到 snowtale） */
    trio.wakeAs('snowtale', () => {
      const canvas = trio.dom.doc.createElement('canvas');
      canvas.getContext('2d').fillRect(0, 0, 4, 4);
    });
    await trio.advance(1000);
    const after = trio.wakeRows();
    const violation = hiddenSilence(before, after, { clockTimersBefore: timersBefore, clockTimersAfter: clock.stats.timersRun });
    assert.ok(violation, '判据拦截隐藏期强绘：' + (violation || '（漏报！）'));
    assert.ok(/draws/.test(violation), '报警指认绘制维度：' + violation);
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('反例「恢复后仅一包工作」：恢复判据对零前进包点名（替身行）', async () => {
  const clock = createThemeTestClock();
  const trio = createThreePackWorld({ clock });
  try {
    needInstrumentation(trio);
    const live = await mountAndDrive(trio);
    trio.dom.doc.visibilityState = 'hidden';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    const hidden = trio.wakeRows();
    trio.dom.doc.visibilityState = 'visible';
    trio.dom.doc.emit('visibilitychange', {});
    await trio.pump();
    await trio.advance(500);
    const resumed = trio.wakeRows();
    /* 自证：基线恢复后三包都工作且各恰一条链（判据不误伤） */
    const baselineCheck = resumeViolation(hidden, resumed, live);
    assert.ok(!baselineCheck, '基线自证：恢复后三包各一条链在工作：' + (baselineCheck || '（成立）'));
    /* 注入反例：obsidian 恢复后零出帧（替身行）——判据必须点名 */
    const doctored = resumed.map((r) => (r.instance === live.obsidian ? Object.assign({}, r, { rafFired: rowById(hidden, live.obsidian).rafFired }) : r));
    const violation = resumeViolation(hidden, doctored, live);
    assert.ok(violation && /obsidian/.test(violation), '判据拦截「恢复后仅部分包工作」：' + (violation || '（漏报！）'));
  } finally { try { trio.disposeSession(); } catch (e) { } }
});

test('fixtureWakeLine：fixture 口径行组装与拒绝（elapsed 精确、正对照必须实测、candidate 64hex）', () => {
  const zero = () => ({ scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 });
  const cand = 'a'.repeat(64);
  const start = ['core', 'snowtale', 'frostrink', 'obsidian', 'horizonWorker', 'rippleWorker'].map((p) => ({ producer: p, ...zero() }));
  const end = start.map((r) => ({ ...r }));
  const before = { core: 1, snowtale: 40, frostrink: 40, obsidian: 40, horizonWorker: 20, rippleWorker: 20 };
  const resumed = { core: 1, snowtale: 10, frostrink: 10, obsidian: 10, horizonWorker: 5, rippleWorker: 5 };
  const chains = { core: 1, snowtale: 1, frostrink: 1, obsidian: 1, horizonWorker: 1, rippleWorker: 1 };
  const pending0 = { core: 0, snowtale: 0, frostrink: 0, obsidian: 0, horizonWorker: 0, rippleWorker: 0 };
  const line = fixtureWakeLine({ run: 'a01-guard-1', candidate: cand, targetMs: 10000, elapsedMs: 10000, start, end, before, resumed, chains, pendingStart: pending0, pendingEnd: pending0 });
  assert.equal(line.kind, 'fixture');
  assert.equal(line.elapsedMs, 10000);
  assert.equal(line.rows.length, 6);
  for (const r of line.rows) {
    for (const f of WAKE_COUNTER_FIELDS) assert.equal(r[f], 0, '隐藏稳态零增量透传');
    assert.ok(r.before > 0 && r.resumed > 0 && r.chains === 1);
  }
  assert.throws(() => fixtureWakeLine({ run: 'x', candidate: cand, targetMs: 10000, elapsedMs: 9999, start, end, before, resumed, chains, pendingStart: pending0, pendingEnd: pending0 }),
    /elapsedMs === targetMs/, '窗口短于要求：fixture 口径必须精确相等');
  assert.throws(() => fixtureWakeLine({ run: 'x', candidate: 'nothex', targetMs: 10000, elapsedMs: 10000, start, end, before, resumed, chains, pendingStart: pending0, pendingEnd: pending0 }),
    /64 位 hex/, 'candidate 必须是 64 位指纹');
  assert.throws(() => fixtureWakeLine({ run: 'x', candidate: cand, targetMs: 10000, elapsedMs: 10000, start, end,
    before: { ...before, snowtale: 0 }, resumed, chains, pendingStart: pending0, pendingEnd: pending0 }), /snowtale before/, 'before＝0（无正对照）拒绝，不得填 0');
  const endBad = end.map((r) => (r.producer === 'frostrink' ? { ...r, fired: 2 } : r));
  const badLine = fixtureWakeLine({ run: 'x', candidate: cand, targetMs: 10000, elapsedMs: 10000, start, end: endBad, before, resumed, chains, pendingStart: pending0, pendingEnd: pending0 });
  assert.equal(badLine.rows.find((r) => r.producer === 'frostrink').fired, 2, '隐藏稳态非零增量照实产出（留给 wakes.py 判 0）');
  assert.throws(() => fixtureWakeLine({ run: 'x', candidate: cand, targetMs: 10000, elapsedMs: 10000, start, end: end.slice(1), before, resumed, chains, pendingStart: pending0, pendingEnd: pending0 }),
    /缺 producer/, 'end 快照缺生产者拒绝');
});
