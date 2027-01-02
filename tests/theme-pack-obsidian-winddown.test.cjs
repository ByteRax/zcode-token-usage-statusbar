"use strict";
/* FIXOBS（R2 稳定性专项 W3 回归轮）R4：隐藏稳态 workerTicks +2/+2（真机两窗复现，10s 与 190s）。
 * 真机对账（A07W3 wakes-raw-iso-w3-candidate-*.json）：实例行的 +2 全部来自 hide→+1.5s 的验停
 * 尾流量——Worker 每帧画、stats 上报按 480ms 节流，hide 边沿 hardStop 后，Worker 对暂停期
 * state/cfg 的最后一次强制 stats 上报把可见期残余 ticks 并进槽值（10s 窗 horizon+1／ripple+1，
 * 190s 窗 horizon+2）；+1.5s 之后两 Worker 真零（worker 行稳态两窗全 0、ack=2ms、无超时）。
 * 修法（任务口径②，可证明有界：暂停后 tick 回调全部撤销、ct.ticks 不可能再增长，尾报在
 * 1.5s 内必然完成、此后真零——FX6 真实 Worker 替身两窗稳态全 0 在案）：暂停窗口内到达的
 * stats 只记不并（差额暂记 pauseTrail 诊断字段），回前台后的下一份 stats 按原始差值一次并回。
 * 红测口径（对应 collect.mjs 实例行 hideSnap→endSnap 窗口）：hide 边沿取起点 → 注入尾报 →
 * advance(1500) 取稳态起点 → advance(10000)：实例行与两 Worker 槽的 workerTicks 相对 hide
 * 边沿增量都必须 0；窗口内宿主零消息、零驻留定时器（Worker 自身 tick 无唤醒源）；回前台
 * 补账不丢（无损、单调）。断言纪律：绝不含 DOM 节点。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fx = require("./helpers/obsidian-hidden-fixture.cjs");

const { loadObsidianSandbox, buildStage, activate, mountLive, makeScriptedWorkerHarness } = fx;

function enterHidden(doc) {
  doc.visibilityState = "hidden";
  doc.emit("visibilitychange");
}
function exitHidden(doc) {
  doc.visibilityState = "visible";
  doc.emit("visibilitychange");
}

test("winddown①: 隐藏窗口 workerTicks 严格 0——hide 边沿起尾报不推进槽值；+1.5s 起点后双 Worker 零计数零出站；回前台补账不丢", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  const hz = harness.created[0], rp = harness.created[1];
  for (const w of harness.created) { w.onmessage({ data: { type: "ready", ok: true } }); w.autoAck = true; }
  clock.pumpFrames(2, 16);
  assert.ok(api.status().frames >= 1, "前台真实活跃（正对照）");

  /* 可见期基线：两 Worker 各自上报累计 ct（480ms 节流后宿主已并走的部分） */
  hz.onmessage({ data: { type: "stats", frames: 10, t: 1.0, ct: { scheduled: 10, fired: 10, draw: 9, ticks: 10 } } });
  rp.onmessage({ data: { type: "stats", frames: 20, t: 1.0, ct: { scheduled: 20, fired: 20, draw: 18, ticks: 20 } } });
  const row0 = api.status();
  assert.equal(row0.wakesWorkers.horizonWorker.workerTicks, 10, "horizon 槽基线");
  assert.equal(row0.wakesWorkers.rippleWorker.workerTicks, 20, "ripple 槽基线");
  assert.equal(row0.wakes.workerTicks, 30, "实例行基线＝两槽之和");

  /* 隐藏边沿：硬停＋验停（ack 微任务回程）。hide 边沿快照＝collect.mjs 的 hideSnap 口径 */
  enterHidden(doc);
  await new Promise((r) => setImmediate(r));
  const hideEdge = api.status();
  assert.equal(hideEdge.wakes.workerTicks, 30, "hide 边沿：槽值尚未被尾报推进（ack/stats 异步在后）");

  /* 验停尾流量：pause 后 Worker 对暂停期 state/cfg 的最后一次强制 stats（可见期残余 ticks）。
   * 真机两窗实测的形状：horizon 残余 +2（190s 窗）/ +1（10s 窗）、ripple 残余 +1——这里取
   * horizon +3（两条尾报，等价 190s 窗的更差分位）、ripple +1。 */
  const sentBeforeTail = [hz.sent.length, rp.sent.length];
  hz.onmessage({ data: { type: "stats", frames: 12, t: 1.1, ct: { scheduled: 12, fired: 12, draw: 11, ticks: 12 } } });
  hz.onmessage({ data: { type: "stats", frames: 13, t: 1.2, ct: { scheduled: 13, fired: 13, draw: 11, ticks: 13 } } });
  rp.onmessage({ data: { type: "stats", frames: 21, t: 1.1, ct: { scheduled: 21, fired: 21, draw: 19, ticks: 21 } } });

  /* 稳态起点（+1.5s）与终点（+11.5s）：相对 hide 边沿的增量都必须为 0 */
  clock.advance(1500);
  const steadyStart = api.status();
  const hzSentAtStart = hz.sent.length, rpSentAtStart = rp.sent.length;
  clock.advance(10000);
  const steadyEnd = api.status();

  assert.equal(steadyEnd.wakes.workerTicks - hideEdge.wakes.workerTicks, 0,
    "实例行（hide 边沿口径，即真机 collect 实例行）workerTicks 增量必须为 0");
  assert.equal(steadyEnd.wakesWorkers.horizonWorker.workerTicks - hideEdge.wakesWorkers.horizonWorker.workerTicks, 0,
    "horizon 槽 workerTicks 相对 hide 边沿增量必须为 0（尾报只记不并）");
  assert.equal(steadyEnd.wakesWorkers.rippleWorker.workerTicks - hideEdge.wakesWorkers.rippleWorker.workerTicks, 0,
    "ripple 槽 workerTicks 相对 hide 边沿增量必须为 0（尾报只记不并）");
  assert.equal(steadyEnd.wakes.workerTicks - steadyStart.wakes.workerTicks, 0,
    "稳态窗口（+1.5s 起）实例行 workerTicks 增量必须为 0");
  assert.equal(steadyEnd.wakesWorkers.horizonWorker.pauseTrailTicks, 3,
    "horizon 尾账剥离进 pauseTrail 诊断（10→13，暂记不丢）");
  assert.equal(steadyEnd.wakesWorkers.rippleWorker.pauseTrailTicks, 1,
    "ripple 尾账剥离进 pauseTrail 诊断（20→21）");
  assert.equal(hz.sent.length, hzSentAtStart, "稳态窗口宿主零消息下发（无唤醒源）");
  assert.equal(rp.sent.length, rpSentAtStart, "稳态窗口宿主零消息下发（无唤醒源）");
  assert.equal(harness.terminated(), 0, "验停成功路径无 terminate");
  assert.equal(clock.pendingTimers(), 0, "无驻留定时器（Worker 自身 tick 无唤醒源＝此后真零）");

  /* 回前台：恢复读遮挡；下一份 stats 把暂记的残余按原始差值一次并回（无损、单调） */
  exitHidden(doc);
  hz.onmessage({ data: { type: "stats", frames: 15, t: 2.0, ct: { scheduled: 15, fired: 15, draw: 12, ticks: 15 } } });
  rp.onmessage({ data: { type: "stats", frames: 21, t: 2.0, ct: { scheduled: 21, fired: 21, draw: 19, ticks: 21 } } });
  const resumed = api.status();
  assert.equal(resumed.wakesWorkers.horizonWorker.workerTicks, 15, "horizon 补账：残余 3＋新 2 一次并回（无损）");
  assert.equal(resumed.wakesWorkers.rippleWorker.workerTicks, 21, "ripple 补账：残余 1 并回（无损）");
  assert.equal(resumed.wakesWorkers.horizonWorker.pauseTrailTicks, 0, "补账后尾账清零");
  assert.equal(resumed.wakesWorkers.rippleWorker.pauseTrailTicks, 0, "补账后尾账清零");
  api.dispose();
});

test("winddown②: 暂停窗口内反复 configure 重放（state/cfg 尾报）不放大尾账——workerTicks 仍严格 0", async () => {
  const harness = makeScriptedWorkerHarness();
  const { ctx, doc, clock } = loadObsidianSandbox({ workerHarness: harness, offscreenCanvas: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  const hz = harness.created[0], rp = harness.created[1];
  for (const w of harness.created) { w.onmessage({ data: { type: "ready", ok: true } }); w.autoAck = true; }
  hz.onmessage({ data: { type: "stats", frames: 5, t: 0.5, ct: { scheduled: 5, fired: 5, draw: 5, ticks: 5 } } });

  enterHidden(doc);
  await new Promise((r) => setImmediate(r));
  /* 隐藏期 env/policy 驱动 syncScene 隐藏分支 → configureControllers 每次都重发 state/cfg，
   * Worker 每次都强制回一份 stats——多份尾报不得累计推进槽值 */
  for (let i = 0; i < 3; i++) {
    api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "env", busy: false, mobile: false, panelOpen: true });
    hz.onmessage({ data: { type: "stats", frames: 6 + i, t: 0.6 + i, ct: { scheduled: 6 + i, fired: 6 + i, draw: 5, ticks: 6 + i } } });
  }
  clock.advance(1500);
  clock.advance(10000);
  const end = api.status();
  assert.equal(end.wakesWorkers.horizonWorker.workerTicks, 5, "多份尾报后槽值仍冻结在 hide 边沿值");
  assert.equal(end.wakes.workerTicks - api.status().wakes.workerTicks, 0, "实例行自洽");
  assert.equal(end.wakesWorkers.horizonWorker.pauseTrailTicks, 3, "尾账 gauge＝未并差值（hide 边沿 5→末份尾报 8）");
  api.dispose();
});
