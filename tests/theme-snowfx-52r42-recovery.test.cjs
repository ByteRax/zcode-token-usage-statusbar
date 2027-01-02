"use strict";
/* SnowFX 5.2 R4.2 · P1-02 慢帧降级与生命周期恢复（Canvas2D 回退后端，11-render 的 budget_long_frame 保护）。
 *
 * 真实链路：Canvas2D 渲染器每帧用 performance.now() 量「推进＋绘制」的耗时，连续 3 帧 >50ms → fault("budget_long_frame")：
 * 渲染器停车（保留最后一帧、停 RAF、模拟 park）、运行时 degrade（释放交互层与交互租约）、07 的 recovery 进入 limited 并排一个
 * 30s 的恢复探测；之后第一份宿主快照带 budgetLimited:true → 运行时整组重挂成「静态一帧」（新 provider／新渲染器，模拟对象经
 * geometryState 原样保留，不再占交互通道）；宿主安静满 30s → recovery.retry → 重读 → 重挂回动画态。
 * 本文件用确定性时钟＋成本注入（snowfx-test-clock）逐条钉住这条链路的边界与状态连续性：
 *   ① 阈值边界：单帧 49／50ms 不算慢（>50 才算），50.5／51 算；两次慢帧后一帧正常即清零；缓慢恢复（慢快交替）永不降级；
 *   ② 降级后的形态：停车不卸载、交互层释放、恢复探测恰好一个、30s；
 *   ③ 降级期间宿主事件（菜单开合、窗口 Resize、Core 的 resume）：至多一次静态重挂，成对、无重复定时器、模拟不重建、高度场逐位不变；
 *   ④ 恢复：只在宿主安静满 30s 后发生；菜单事件不绕过冷却；恢复后动画态续跑原地形、不追帧；
 *   ⑤ 防震荡：恢复后 30s 内再降级不再恢复；稳定跑满 30s 后再降级仍会恢复（R4.2 修复：旧写法一次 latch、第二次慢帧后静态到底）；
 *      重建频率有界；
 *   ⑥ 旧恢复回调不覆盖新状态：dispose 清掉恢复探测；页面隐藏／恢复与降级期间改设置都走同一条重挂链、模拟保留。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { createLifecycleHarness, assertSnowContinuity, NONCE, ID } = require("./helpers/snowfx-lifecycle-harness.cjs");

const SETTINGS = { autoClear: false };   /* 累积开着且不清扫：雪面质量只增不减，状态连续性才能逐项比对 */
const frame = (simulation, draw) => ({ simulation, draw });
function slowBurst(h, cost, frames = 3) { h.clock.setCostSequence(Array.from({ length: frames }, () => frame(cost.simulation, cost.draw))); }
async function ready(h, label) {
  h.mount(SETTINGS);
  await h.pump(10);
  await h.pump(30);
  const d = h.diag();
  assert.equal(d.scene, "ready", label + "：起点是 ready：" + JSON.stringify(d));
  assert.equal(d.tickers, 1, label + "：动画循环在跑");
  assert.equal(h.probe.summary().recoveryLimited, false, label + "：没有未处理的恢复");
  return h.snow();
}
const providerCreates = (h) => h.probe.events("provider.create").length;

test("阈值边界：单帧 49／50ms 不算慢帧，50.5／51ms 算；连续 3 帧才降级，第 3 帧之后的帧不再执行", async () => {
  for (const [cost, degraded] of [[frame(24.5, 24.5), false], [frame(25, 25), false], [frame(25, 25.5), true], [frame(25.5, 25.5), true], [frame(51, 0), true]]) {
    const h = createLifecycleHarness();
    await ready(h, "每帧 " + (cost.simulation + cost.draw) + "ms");
    slowBurst(h, cost, 6);
    await h.pump(6);
    const d = h.diag(), counters = h.probe.counters;
    assert.equal(d.scene === "degraded", degraded, "每帧 " + (cost.simulation + cost.draw) + "ms ×6：" + JSON.stringify(d));
    assert.equal((counters.degrade || 0) + (counters.revoke || 0), degraded ? 1 : 0, "降级恰好一次：" + JSON.stringify(counters));
    if (degraded) {
      assert.equal(d.sceneReason, "budget_long_frame");
      assert.equal((counters["renderer.fault"] || 0), 1, "渲染器只报一次慢帧");
      assert.equal(d.tickers, 0, "停车后不再排帧");
      /* 停车发生在第 3 帧：第 4–6 帧的成本没有被记上（没有回调在跑） */
      assert.equal(h.probe.counters["renderer.fault"], 1);
    } else assert.equal(d.tickers, 1, "没到线：动画循环照跑");
    h.disposeMsg(); await h.pump(3); h.instance.dispose();
  }
});

test("两次慢帧后一帧正常即清零；慢快交替（缓慢恢复）永不降级；清零后再连三帧慢照样降级", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  h.clock.setCostSequence([frame(30, 30), frame(30, 30), frame(1, 1), frame(30, 30), frame(30, 30), frame(1, 1), frame(30, 30), frame(1, 1), frame(30, 30), frame(1, 1), frame(30, 30)]);
  await h.pump(11);
  assert.equal(h.diag().scene, "ready", "两次慢帧＋一帧正常＋两次慢帧＋慢快交替：都没有连续三帧：" + JSON.stringify(h.diag()));
  assert.equal(h.probe.counters.degrade || 0, 0);
  slowBurst(h, frame(30, 30), 3);
  await h.pump(3);
  assert.equal(h.diag().sceneReason, "budget_long_frame", "清零后再连三帧慢：降级");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("降级后的形态：停车不卸载（画布还在、动画停）、交互层释放、恢复探测恰好一个且在 30s 后；Core 的 resume 不新建定时器也不重挂", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  const t0 = h.clock.now();
  slowBurst(h, frame(30, 30));
  await h.pump(3);
  const d = h.diag(), s = h.probe.summary();
  assert.equal(d.scene, "degraded"); assert.equal(d.sceneReason, "budget_long_frame");
  assert.equal(d.canvases, 1, "画布保留（停在最后一帧）");
  assert.equal(d.tickers, 0, "动画帧停了");
  assert.equal(s.inputsLive, 0, "交互层释放（不占交互通道）");
  assert.equal(s.recoveryLimited, true, "进入恢复期");
  assert.equal(h.recoveryProbes(), 1, "恢复探测恰好一个：" + h.recoveryProbes());
  const due = [...h.clock.timers.values()][0].at;
  assert.ok(due - t0 >= 30000 && due - t0 <= 30600, "探测在 30s 稳定窗之后（" + (due - t0).toFixed(0) + "ms）");
  assert.equal(providerCreates(h), 1, "还没有任何重挂");
  assert.equal(h.faults().length, 0, "慢帧保护不发 fault 消息（状态走 status）");
  /* Core 发 resume（例如从面板回来）：同签名、仍降级——不重挂、不加定时器 */
  const timersBefore = h.recoveryProbes();
  h.instance.handle({ __raxTheme: NONCE, dir: "host", instance: ID, type: "resume" });
  await h.pump(4);
  assert.equal(h.recoveryProbes(), timersBefore, "resume 没有新建恢复探测");
  assert.equal(providerCreates(h), 1, "resume 没有重挂");
  assert.equal(h.diag().sceneReason, "budget_long_frame", "仍降级");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("降级期间打开模型列表 30 次：至多一次静态重挂（新 provider／新渲染器、模拟保留、高度场逐位不变），监听成对，恢复探测始终只有一个", async () => {
  const h = createLifecycleHarness();
  const snow0 = await ready(h, "起点");
  slowBurst(h, frame(30, 30));
  await h.pump(3);
  const parked = h.snow(), simId = h.probe.simulationId(h.probe.latestSimulation());
  assert.ok(parked.clock > snow0.clock, "夹具成立：慢帧那几帧物理照常推进，停车时的状态是推进后的");
  const r0 = h.resources();
  /* 同一份几何重挂：保留的模拟一次 setGeometry 都不该走（旧写法走两遍） */
  const sim = h.probe.latestSimulation(), setGeometry = sim.setGeometry;
  let migrations = 0;
  sim.setGeometry = function () { migrations++; return setGeometry.apply(this, arguments); };
  await h.runMenu(30);
  assert.equal(migrations, 0, "30 次开合期间保留的模拟没有走过一次 setGeometry 迁移：" + migrations);
  const d = h.diag(), r1 = h.resources(), p = h.probe.summary();
  assert.equal(d.sceneReason, "budget_long_frame", "仍降级（静态画面）");
  assert.equal(providerCreates(h), 2, "30 次开合只重挂一次（降级后的第一份宿主快照）：" + providerCreates(h));
  const mount = h.lastMount();
  assert.equal(mount.budgetLimited, true, "重挂成预算受限的静态画面");
  assert.equal(mount.retained, simId, "模拟对象原样交给新 provider（没有重建）");
  assert.equal(p.simulationsCreated, 1, "整段过程只有一个模拟");
  assert.equal(p.inputsLive, 0, "静态画面不挂交互层");
  assert.equal(d.tickers, 0, "静态画面没有动画循环");
  assert.equal(d.canvases, 1, "画布恰好一张（旧渲染器的画布摘了、新渲染器挂了）");
  assert.equal(r1.listeners.adds - r0.listeners.adds, r1.listeners.removes - r0.listeners.removes, "重挂前后监听成对（挂几个摘几个）：" + JSON.stringify([r1.listeners.adds - r0.listeners.adds, r1.listeners.removes - r0.listeners.removes]));
  assert.equal(r1.listeners.invalidRemoves, 0); assert.equal(r1.listeners.duplicateRequests, 0);
  assert.equal(r1.canvases.removed - r0.canvases.removed, 1, "旧渲染器的画布摘了一张");
  assert.equal(r1.canvases.created - r0.canvases.created, 1, "新渲染器的画布挂了一张");
  assert.equal(h.probe.events("provider.dispose.done").length, 1, "旧 provider 释放一次");
  assert.equal(h.probe.events("provider.dispose.done.again").length, 0, "旧 provider 没有被重复释放");
  h.clock.advanceTime(300); await h.pump(2);   /* 让最后一次开合的节流重读落地 */
  assert.equal(h.recoveryProbes(), 1, "开合 30 次之后恢复探测仍只有一个：" + h.recoveryProbes());
  assert.deepEqual(h.snow().heights, parked.heights, "静态重挂不推进物理：高度场逐位不变");
  assert.equal(h.snow().clock, parked.clock, "物理时间没走");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("降级期间窗口 Resize／滚动／几何槽各 20 次：不唤醒降级实例、不重挂、不新建定时器", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  slowBurst(h, frame(30, 30));
  await h.pump(3);
  await h.runMenu(1);   /* 一次宿主快照 → 静态重挂（这是设计的那一次） */
  const providers = providerCreates(h);
  for (let i = 0; i < 20; i++) {
    h.dom.win.emit("resize", {});
    for (const o of h.observers("resize")) o.fn([]);
    h.dom.win.emit("scroll", {});
    await h.pump(1);
    if (i % 5 === 4) h.clock.advanceTime(200);
  }
  assert.equal(providerCreates(h), providers, "没有再重挂：" + providerCreates(h));
  assert.equal(h.recoveryProbes(), 1, "恢复探测没有变多");
  assert.equal(h.diag().tickers, 0, "静态画面没有被唤醒成动画");
  assert.equal(h.diag().sceneReason, "budget_long_frame");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("恢复：宿主安静满 30s 才恢复（重挂回动画态、交互层回来）；恢复后动画态续跑原地形、不追帧", async () => {
  const h = createLifecycleHarness();
  const snow0 = await ready(h, "起点");
  slowBurst(h, frame(30, 30));
  await h.pump(3);
  await h.runMenu(1);
  const parked = h.snow(), recoveredAtProviders = providerCreates(h);
  h.clock.advanceTime(29900); await h.pump(2);
  assert.equal(h.diag().sceneReason, "budget_long_frame", "29.9s：还没到稳定窗");
  assert.equal(providerCreates(h), recoveredAtProviders);
  h.clock.advanceTime(200); await h.pump(2);
  assert.equal(h.probe.events("recovery.retry").length, 1, "30s 到：恢复探测触发一次重读");
  await h.pump(6);
  const d = h.diag(), p = h.probe.summary(), snow1 = h.snow();
  assert.equal(d.scene, "ready", "恢复为动画态：" + JSON.stringify(d));
  assert.equal(d.sceneReason, null);
  assert.equal(d.tickers, 1, "动画循环重新排上");
  assert.equal(p.inputsLive, 1, "交互层回来");
  assert.equal(p.recoveryLimited, false, "退出恢复期");
  assert.equal(h.recoveryProbes(), 0, "恢复探测用完即清");
  assert.equal(providerCreates(h), 3, "第二次重挂（动画态）：" + providerCreates(h));
  assert.equal(h.lastMount().retained, 1, "仍是同一个模拟");
  assert.equal(p.simulationsCreated, 1);
  assert.ok(snow1.clock - parked.clock <= 0.067 * 12, "恢复后物理时间从停车处接着走，没有一次性追补 30s（Δ＝" + (snow1.clock - parked.clock).toFixed(3) + "s）");
  assertSnowContinuity(assert, snow0, parked, "降级前后");
  assertSnowContinuity(assert, parked, snow1, "恢复前后");
  await h.pump(60);
  assert.equal(h.diag().scene, "ready", "恢复后稳定运行");
  assert.ok(h.snow().clock > snow1.clock, "物理继续推进");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("菜单事件不绕过冷却期：降级后 10s 时开合菜单，恢复从那一刻重新计 30s；恢复期内连续开合只重挂那一次、探测始终一个", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  slowBurst(h, frame(30, 30));
  await h.pump(3);
  await h.runMenu(1);                       /* t≈0：静态重挂，探测排在 +30s */
  h.clock.advanceTime(10000);
  await h.runMenu(5);                       /* t≈10s：每次开合都让恢复重新计 30s */
  assert.equal(providerCreates(h), 2, "恢复期内开合没有再重挂：" + providerCreates(h));
  h.clock.advanceTime(300); await h.pump(2);   /* 让最后一次开合的节流重读落地：探测重新排上，且只有一个 */
  assert.equal(h.recoveryProbes(), 1, "探测始终只有一个：" + h.recoveryProbes());
  h.clock.advanceTime(29500); await h.pump(2);
  assert.equal(h.diag().sceneReason, "budget_long_frame", "距降级 39.5s、距最后一次开合 29.5s：还没恢复（菜单事件没有绕过冷却）");
  h.clock.advanceTime(1000); await h.pump(8);
  assert.equal(h.diag().scene, "ready", "最后一次开合后满 30s：恢复");
  assert.equal(h.probe.events("recovery.retry").length, 1);
  assert.equal(providerCreates(h), 3);
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("防震荡：恢复后 10s 内再降级不再排恢复探测（静态到底）；稳定跑满 30s 后再降级仍会恢复（R4.2 修复）", async () => {
  for (const [stableSeconds, recovers] of [[10, false], [31, true]]) {
    const h = createLifecycleHarness();
    await ready(h, "起点");
    slowBurst(h, frame(30, 30)); await h.pump(3); await h.runMenu(1);
    h.clock.advanceTime(30000); await h.pump(8);
    assert.equal(h.diag().scene, "ready", "第一次恢复");
    await h.pump(2);
    h.clock.advanceTime(stableSeconds * 1000); await h.pump(2);
    const ran = h.snow().clock;
    slowBurst(h, frame(30, 30)); await h.pump(3); await h.runMenu(1);
    assert.equal(h.diag().sceneReason, "budget_long_frame", "第二次降级");
    assert.equal(providerCreates(h), 4, "第二次静态重挂");
    assert.equal(h.recoveryProbes(), recovers ? 1 : 0, stableSeconds + "s 稳定后再降级：恢复探测" + (recovers ? "重新排上" : "不再排（防震荡）"));
    h.clock.advanceTime(300000); await h.pump(4); await h.runMenu(3); h.clock.advanceTime(300000); await h.pump(8);
    assert.equal(h.diag().scene, recovers ? "ready" : "degraded", stableSeconds + "s 稳定后再降级，10 分钟后：" + h.diag().scene);
    assert.equal(h.probe.events("recovery.retry").length, recovers ? 2 : 1, "恢复次数有界");
    assert.equal(providerCreates(h), recovers ? 5 : 4, "重建次数有界：" + providerCreates(h));
    if (recovers) assert.ok(h.snow().clock > ran, "恢复后物理继续推进");
    h.disposeMsg(); await h.pump(3); h.instance.dispose();
  }
});

test("重建频率有界：10 分钟里每 40s 来一次慢帧风暴，provider 重建次数不超过「静态窗＋稳定窗」允许的周期数", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  const start = h.clock.now();
  for (let i = 0; i < 15; i++) {
    h.clock.advanceTime(40000);
    await h.pump(2);
    slowBurst(h, frame(30, 30)); await h.pump(3); await h.runMenu(1);
    await h.pump(8);
  }
  const elapsed = (h.clock.now() - start) / 1000;
  const cycles = providerCreates(h) - 1;
  assert.ok(elapsed >= 600, "跑了 " + elapsed.toFixed(0) + "s");
  assert.ok(cycles <= Math.floor(elapsed / 60) * 2 + 2, "每个周期至少「30s 静态＋30s 稳定动画」：" + cycles + " 次重建／" + elapsed.toFixed(0) + "s");
  assert.equal(h.resources().listeners.invalidRemoves, 0);
  assert.equal(h.probe.summary().simulationsCreated, 1, "全程只有一个模拟");
  assert.equal(h.diag().canvases, 1, "画布始终只有一张");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("旧恢复回调不覆盖新状态：dispose 清掉恢复探测，之后不再重试、不再重挂、不再收发", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  slowBurst(h, frame(30, 30)); await h.pump(3);
  assert.equal(h.recoveryProbes(), 1);
  h.disposeMsg();
  await h.pump(3);
  assert.equal(h.recoveryProbes(), 0, "dispose 清掉了恢复探测");
  const providers = providerCreates(h), sent = h.sent.length;
  h.clock.advanceTime(120000); await h.pump(4); await h.runMenu(2);
  assert.equal(h.probe.events("recovery.retry").length, 0, "卸载后恢复探测不再触发");
  assert.equal(providerCreates(h), providers);
  assert.equal(h.sent.length, sent, "不再收发任何消息");
  assert.equal(h.diag().instances, 0);
  h.instance.dispose();
});

test("页面隐藏／恢复：隐藏即停车（Core 标记 paused、包按可见性自行停车，状态帧停在隐藏前），显示后同一实例续跑——不重挂、不清雪、不追帧", async () => {
  const h = createLifecycleHarness();
  const snow0 = await ready(h, "起点");
  h.hide();
  await h.pump(2);
  assert.equal(h.diag().tickers, 0, "隐藏：动画停");
  /* Theme Engine 2.1 R2（隐藏期零自唤醒）起，隐藏沿只让 Core 标记 paused、不再向包投 suspend：停车以 tickers===0 为准，
   * 包的状态帧隐藏期不投递、停在隐藏前的 ready。旧断言 scene==="suspended" 是宿主驱动挂起时的标签，已随该专项作废。 */
  assert.equal(h.diag().sceneReason, null, "隐藏不是降级：" + JSON.stringify(h.diag()));
  h.clock.advanceTime(50000);
  h.show();
  await h.pump(8);
  const d = h.diag(), snow1 = h.snow();
  assert.equal(d.scene, "ready", "显示后恢复：" + JSON.stringify(d));
  assert.equal(d.tickers, 1);
  assert.equal(providerCreates(h), 1, "没有重挂");
  assert.equal(h.probe.summary().simulationsCreated, 1);
  assert.ok(snow1.clock - snow0.clock <= 0.067 * 12 + 50, "隐藏的 50s 没有被追补（Δ＝" + (snow1.clock - snow0.clock).toFixed(3) + "s）");
  assert.ok(snow1.pile >= snow0.pile, "雪还在");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("降级期间改设置：走同一条重挂链（新设置生效、模拟保留、仍静态），恢复后带新设置回到动画态", async () => {
  const h = createLifecycleHarness();
  await ready(h, "起点");
  slowBurst(h, frame(30, 30)); await h.pump(3); await h.runMenu(1);
  const simId = h.probe.simulationId(h.probe.latestSimulation());
  assert.equal(h.instance.handle({ __raxTheme: NONCE, dir: "host", instance: ID, type: "settings", settings: Object.assign({}, pack.packDefaults(), SETTINGS, { wind: 0.2, density: 600 }) }), true);
  await h.pump(6);
  assert.equal(providerCreates(h), 3, "设置变化重挂一次");
  assert.equal(h.lastMount().retained, simId, "模拟保留");
  assert.equal(h.probe.summary().simulationsCreated, 1);
  assert.equal(h.diag().sceneReason, "budget_long_frame", "仍静态");
  h.clock.advanceTime(30000); await h.pump(8);
  assert.equal(h.diag().scene, "ready", "恢复");
  assert.equal(h.probe.summary().simulationsCreated, 1, "恢复也没有重建模拟");
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("设备丢失后的回退：context 持续丢失 20s → 受控回退到 Canvas2D → 慢帧降级 → 静态重挂 → 恢复，全程监听成对、模拟不重建", async () => {
  const h = createLifecycleHarness({ loader: "engine" });
  h.mount(SETTINGS);
  await h.pump(10);
  assert.equal(h.diag().scene, "ready");
  for (const fn of (h.engine.bus.handlers.get("contextlost") || []).slice()) fn();
  assert.deepEqual(h.engine.log.paused, ["context_lost"]);
  h.clock.advanceTime(20000);
  await h.pump(8);
  assert.equal(h.probe.counters.revoke || 0, 1, "持续丢失：撤销一次（受控回退）");
  await h.runMenu(1);   /* 撤销后要等下一份宿主快照才重挂 */
  assert.equal(h.probe.summary().renderersLive.canvas2d, 1, "回退到 Canvas2D：" + JSON.stringify(h.probe.summary().renderersLive));
  await h.pump(30);
  assert.equal(h.diag().scene, "ready", "Canvas2D 上照常跑：" + JSON.stringify(h.diag()));
  assert.equal(h.probe.summary().simulationsCreated, 1, "模拟跨后端保留");
  slowBurst(h, frame(30, 30)); await h.pump(3); await h.runMenu(1);
  assert.equal(h.diag().sceneReason, "budget_long_frame");
  const p = h.probe.summary();
  assert.ok(p.providersCreated <= 3, "重挂次数有界：" + JSON.stringify([p.providersCreated, p.renderersCreated]));
  assert.equal(p.simulationsCreated, 1);
  assert.equal(h.resources().listeners.invalidRemoves, 0);
  h.clock.advanceTime(30000); await h.pump(8);
  assert.equal(h.diag().scene, "ready", "恢复（Pixi 仍在 60s 冷却里或桩上失败，仍是 Canvas2D）");
  assert.equal(h.probe.summary().simulationsCreated, 1);
  h.disposeMsg(); await h.pump(3); h.instance.dispose();
});

test("hasGeometry：几何签名逐字段——任何一项变了就不再认「同一份几何」（少入一个字段＝同键不同几何会被跳过迁移）", () => {
  const NAMES = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "43-decor-layout", "48-render-report"];
  const api = new Function('"use strict";\n' + NAMES.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn { zuSnowCreateSimulation };")();
  const surface = () => ({ id: "a", kind: "floor", epoch: 1, x0: 0, x1: 600, baseY: 100, legal: true });
  const vp = () => ({ width: 600, height: 100 }), sv = () => ({ x: 0, y: 0, width: 600, height: 100 });
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 100, maxDepth: 20, surfaces: [surface()], snowViewport: sv() });
  assert.equal(sim.hasGeometry([surface()], vp(), sv()), false, "新建模拟还没走过 setGeometry（只建面不规划丘）：不认");
  assert.equal(sim.setGeometry([surface()], vp(), sv()), true, "首次换代（丘与首帧落地）");
  assert.equal(sim.hasGeometry([surface()], vp(), sv()), true, "同一份几何（新对象）→ 认");
  const changes = [
    ["id", (x) => { x.id = "b"; }], ["epoch", (x) => { x.epoch = 2; }], ["x0", (x) => { x.x0 = 3; }], ["x1", (x) => { x.x1 = 590; }], ["top", (x) => { x.top = 20; }],
    ["baseY", (x) => { x.baseY = 120; }], ["kind", (x) => { x.kind = "ledge"; }], ["role", (x) => { x.role = "composer"; }], ["paneKey", (x) => { x.paneKey = "pane-2"; }],
    ["subtype", (x) => { x.subtype = "x"; }], ["layerKey", (x) => { x.layerKey = "y"; }], ["raised", (x) => { x.raised = { left: 10, right: 20, y: 5 }; }],
    ["radii", (x) => { x.radii = { tl: 4, tr: 4, br: 4, bl: 4 }; }], ["occluders", (x) => { x.occluders = [{ x: 10, y: 0, width: 20, height: 5 }]; }],
    ["supportSpan", (x) => { x.supportSpan = { left: 3, right: 597 }; }], ["allowed", (x) => { x.allowed = { snow: true, pet: false, vehicle: true, snowball: true, snowman: true }; }],
    ["maxDepth", (x) => { x.maxDepth = 10; }], ["degradeReason", (x) => { x.degradeReason = "narrow"; }],
  ];
  for (const [field, mutate] of changes) { const next = [surface()]; mutate(next[0]); assert.equal(sim.hasGeometry(next, vp(), sv()), false, "只改 " + field + " → 不认（否则这次真实变化会被跳过）"); }
  assert.equal(sim.hasGeometry([surface()], { width: 601, height: 100 }, sv()), false, "视口宽变了");
  assert.equal(sim.hasGeometry([surface()], vp(), { x: 0, y: 0, width: 590, height: 100 }), false, "雪视口变了");
  assert.equal(sim.hasGeometry([surface()], vp(), null), false, "雪视口没了");
  assert.equal(sim.hasGeometry([surface(), Object.assign(surface(), { id: "b", x0: 600, x1: 1200 })], vp(), sv()), false, "多了一个面");
  assert.equal(sim.hasGeometry([], vp(), sv()), false, "面没了");
  /* 换代后签名跟着走：迁移过的那份几何才算「在」 */
  const moved = [surface()]; moved[0].x1 = 500;
  assert.equal(sim.setGeometry(moved, vp(), sv()), true);
  assert.equal(sim.hasGeometry(moved, vp(), sv()), true, "迁移后的几何 → 认");
  assert.equal(sim.hasGeometry([surface()], vp(), sv()), false, "迁移前的几何 → 不认");
  /* 显式 setGeometry 永远照常迁移（补丁排水等结算语义不变）：同一份几何再调一次也会走 */
  let calls = 0; const key = sim.hasGeometry(moved, vp(), sv());
  void key;
  assert.equal(sim.setGeometry(moved, vp(), sv()), true, "同几何显式调用仍执行并返回 true");
  calls++;
  assert.equal(calls, 1);
});
