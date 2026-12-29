"use strict";
/* SnowFX 5.2 R4.2 · P2-03／§13 生命周期压力（确定性时钟）：实例不无界增长、监听与 observer 不累积、没有多个动画循环、没有重复初始化、
 * 没有铲车被无故重启、没有恢复后的时间追赶风暴；必要的生命周期变化创建与销毁严格配对。
 *   E 快速 Resize ×100（视口与各承载面真的变宽再变回）；F 输入框高度反复变化 ×50；L 铲车作业中宿主布局变化（不重启铲车）；
 *   M 卸雪期间开合菜单；O 真正的 pagehide（撤销并带着几何重挂，雪不丢）与最终销毁；
 *   其余条目（50 次挂卸、Canvas2D↔Pixi 交替、A→B→A、context 丢失恢复、GPU 在途回读换会话、慢帧降级后开合、恢复期开合、隐藏恢复）
 *   分别钉在 theme-snowfx-52r4-hot-cycle、theme-snowfx-52r2-hot-reload、theme-snowfx-52r42-recovery。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLifecycleHarness, assertSnowContinuity, MENU_EVENT_KINDS } = require("./helpers/snowfx-lifecycle-harness.cjs");

const SETTINGS = { autoClear: false };
async function ready(h, settings) {
  h.mount(Object.assign({}, SETTINGS, settings || {}));
  await h.pump(10);
  await h.pump(30);
  assert.equal(h.diag().scene, "ready", "起点 ready：" + JSON.stringify(h.diag()));
  return { snow: h.snow(), resources: h.resources(), providers: h.probe.summary().providersCreated, sim: h.probe.simulationId(h.probe.latestSimulation()) };
}
/* 视口与全部结构元素变宽 dw（再调回 0 复原）：宿主读取器量的是 getBoundingClientRect 与 win.innerWidth。 */
function widen(h, dw) {
  const w = h.dom.win;
  if (w.__innerWidth === undefined) w.__innerWidth = w.innerWidth;
  w.innerWidth = w.__innerWidth + dw;
  for (const el of [h.dom.root, h.dom.shell, h.dom.frame, h.dom.timeline, h.dom.composer, h.dom.card]) {
    if (!el.__rect) el.__rect = el.getBoundingClientRect;
    el.getBoundingClientRect = dw ? () => { const r = el.__rect(); return { left: r.left, top: r.top, width: r.width + dw, height: r.height, right: r.right + dw, bottom: r.bottom }; } : el.__rect;
  }
}
/* 输入卡片（与输入壳）变矮 dh 再复原。 */
function cardHeight(h, dh) {
  for (const el of [h.dom.card, h.dom.composer]) {
    if (!el.__rectH) el.__rectH = el.getBoundingClientRect;
    el.getBoundingClientRect = dh ? () => { const r = el.__rectH(); return { left: r.left, top: r.top + dh, width: r.width, height: r.height - dh, right: r.right, bottom: r.bottom }; } : el.__rectH;
  }
}
function assertNoGrowth(h, base, label, expectChurn) {
  const r = h.resources(), p = h.probe.summary();
  assert.equal(p.providersCreated, base.providers, label + "：没有重挂 provider");
  assert.equal(p.simulationsCreated, 1, label + "：没有重建模拟");
  assert.equal(h.probe.simulationId(h.probe.latestSimulation()), base.sim, label + "：同一个模拟");
  assert.equal(p.inputsCreated, 1, label + "：输入层是同一个实例");
  assert.equal(r.observers.created, base.resources.observers.created, label + "：observer 不累积");
  assert.equal(r.listeners.active, base.resources.listeners.active, label + "：活跃监听回到基线");
  assert.equal(r.listeners.requests - base.resources.listeners.requests, r.listeners.removes - base.resources.listeners.removes, label + "：登记与注销严格配对");
  if (expectChurn) assert.ok(r.listeners.requests > base.resources.listeners.requests, label + "：几何真变确实重建了手柄");
  else assert.equal(r.listeners.requests, base.resources.listeners.requests, label + "：没有任何新登记");
  assert.equal(r.listeners.invalidRemoves, 0, label + "：没有无效移除");
  assert.equal(r.listeners.duplicateRequests, 0, label + "：没有重复登记");
  assert.equal(h.diag().tickers, 1, label + "：动画循环只有一个");
  assert.equal(h.diag().canvases, 1, label + "：画布只有一张");
  assert.equal(h.diag().scene, "ready", label + "：ready：" + JSON.stringify(h.diag()));
  assertSnowContinuity(assert, base.snow, h.snow(), label);
}
const settle = async (h) => { for (let i = 0; i < 3; i++) { h.clock.advanceTime(200); await h.pump(2); } };

test("E：快速 Resize ×100（每次真的变宽再变回，间隔不到节流窗）——热迁移不重挂、监听成对、动画循环一个、雪面连续", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  /* 几何真变仍走迁移（hasGeometry 只跳过同一份几何） */
  const sim = h.probe.latestSimulation(), setGeometry = sim.setGeometry;
  let migrations = 0;
  sim.setGeometry = function () { migrations++; return setGeometry.apply(this, arguments); };
  for (let i = 0; i < 100; i++) {
    widen(h, i % 2 ? 0 : 40 + (i % 7) * 10);
    h.dom.win.emit("resize", {});
    for (const o of h.observers("resize")) o.fn([]);
    await h.pump(1);
  }
  widen(h, 0);
  await settle(h);
  assertNoGrowth(h, base, "Resize ×100", true);
  assert.ok(migrations >= 1 && migrations <= 100, "几何真变的迁移次数在 1–100 之间（节流合并后每份快照至多一次）：" + migrations);
  assert.ok(h.clock.pendingTimers <= 2, "节流定时器不累积：" + h.clock.pendingTimers);
  assert.ok(h.clock.peakPending <= 2, "没有多个动画循环：" + h.clock.peakPending);
  h.disposeMsg(); await h.pump(3);
  assert.equal(h.resources().listeners.active, 0); assert.equal(h.clock.pendingTimers, 0, "卸载后没有遗留定时器");
  h.instance.dispose();
});

test("F：输入框高度反复变化 ×50——同上", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  for (let i = 0; i < 50; i++) {
    cardHeight(h, i % 2 ? 0 : 24 + (i % 5) * 8);
    for (const o of h.observers("resize")) o.fn([]);
    await h.pump(1);
  }
  cardHeight(h, 0);
  await settle(h);
  assertNoGrowth(h, base, "输入框高度 ×50", true);
  h.disposeMsg(); await h.pump(3);
  assert.equal(h.resources().listeners.active, 0);
  h.instance.dispose();
});

test("L：铲车作业中宿主布局变化——同一趟车继续（不重启、不重复出场、不清账），菜单开合与几何真变都不打断", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  const sim = h.probe.latestSimulation();
  assert.equal(sim.requestPlow("manual", 0), true, "手动出车被接受");
  /* 走到作业阶段（进入→落铲→加速→作业，地面路线要走上几秒虚拟时间） */
  let snow = h.snow(), trip = null, frames = 0;
  while (frames < 600) {
    await h.pump(1); frames += 2;
    snow = h.snow();
    assert.ok(snow.plow, "第 " + frames + " 帧：铲车还在场");
    if (trip === null) trip = snow.plow.tripId;
    assert.equal(snow.plow.tripId, trip, "同一趟车");
    if (snow.plow.phase === "plowing" || snow.plow.phase === "heavy") break;
  }
  assert.ok(snow.plow && (snow.plow.phase === "plowing" || snow.plow.phase === "heavy"), "夹具成立：到了作业阶段：" + JSON.stringify(snow.plow));
  await h.runMenu(1, MENU_EVENT_KINDS, h.shiftCard(12));
  widen(h, 30); h.dom.win.emit("resize", {}); for (const o of h.observers("resize")) o.fn([]); await h.pump(3);
  widen(h, 0); h.dom.win.emit("resize", {}); for (const o of h.observers("resize")) o.fn([]); await h.pump(3);
  for (let i = 0; i < 200 && snow.plow; i++) { await h.pump(2); snow = h.snow(); if (snow.plow) assert.equal(snow.plow.tripId, trip, "布局变化后还是同一趟车：" + JSON.stringify(snow.plow)); }
  assert.ok(!snow.plow, "夹具成立：这趟车走完了");
  await settle(h);
  assertNoGrowth(h, base, "铲车作业中布局变化", true);
  h.disposeMsg(); await h.pump(3);
  assert.equal(h.resources().listeners.active, 0);
  h.instance.dispose();
});

test("M：卸雪期间开合菜单 10 次——不重挂、卸雪照常收尾、账本闭合", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  const sim = h.probe.latestSimulation();
  sim.requestPlow("manual", 0);
  let snow = h.snow(), unloading = false;
  for (let i = 0; i < 120 && snow.plow; i++) {
    if (snow.plow.phase === "unloading") { unloading = true; await h.runMenu(1); }
    await h.pump(1);
    snow = h.snow();
  }
  assert.ok(unloading, "夹具成立：经历了卸雪阶段");
  await settle(h);
  assertNoGrowth(h, base, "卸雪期间开合", false);
  h.disposeMsg(); await h.pump(3);
  assert.equal(h.resources().listeners.active, 0);
  h.instance.dispose();
});

test("O：真正的 pagehide——渲染器整组撤销（带着几何），下一份宿主快照重挂时模拟原样保留；最终销毁全部归零", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  /* 带着同一份几何重挂：保留的模拟一次 setGeometry 都不该走（与 recovery 的静态重挂同强度；≈1% 的迁移损失落在连续性宽容带内，
     这里直接数迁移次数） */
  const sim = h.probe.latestSimulation(), setGeometry = sim.setGeometry;
  let migrations = 0;
  sim.setGeometry = function () { migrations++; return setGeometry.apply(this, arguments); };
  h.dom.win.emit("pagehide", {});
  await h.pump(2);
  assert.equal(h.probe.counters.revoke || 0, 1, "pagehide：撤销一次");
  assert.equal(h.diag().scene, "suspended", "撤销后挂起：" + JSON.stringify(h.diag()));
  assert.equal(h.diag().tickers, 0);
  await h.runMenu(1);
  await h.pump(6);
  const p = h.probe.summary();
  assert.equal(p.providersCreated, 2, "重挂一次");
  assert.equal(h.lastMount().retained, base.sim, "模拟原样保留（积雪、铲车、雪橇不从零重播）");
  assert.equal(p.simulationsCreated, 1);
  assert.equal(h.diag().scene, "ready", "重挂后 ready：" + JSON.stringify(h.diag()));
  assert.equal(migrations, 0, "pagehide 后带着同一份几何重挂，保留的模拟没有走过一次 setGeometry 迁移：" + migrations);
  assertSnowContinuity(assert, base.snow, h.snow(), "pagehide 前后");
  await settle(h);
  assert.equal(h.resources().listeners.invalidRemoves, 0);
  h.disposeMsg(); await h.pump(3);
  const r = h.resources();
  assert.equal(r.listeners.active, 0); assert.equal(r.observers.active, 0); assert.equal(r.canvases.live, 0);
  assert.equal(h.clock.pendingTimers, 0, "没有遗留定时器"); assert.equal(h.clock.pendingFrames, 0, "没有遗留帧回调");
  assert.equal(h.diag().tickers + h.diag().listeners + h.diag().canvases, 0);
  h.instance.dispose();
  void MENU_EVENT_KINDS;
});
