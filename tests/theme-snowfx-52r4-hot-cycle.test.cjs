"use strict";
/* SnowFX 5.2 R4.1 · 热更新与资源：连续切换、后端交替、铲车中热更、设备丢失、迟到回调、宿主 DOM 反复变化——不叠加、不泄漏、不清雪。
 * SnowFX 5.2 R4.2 · 测试时间系统：本文件的生命周期断言一律跑在确定性测试时钟上（帧时间戳／performance.now()／定时器同一条单调时间轴，
 * 成本按计划注入）——旧夹具用墙钟量每帧耗时，机器一忙 Canvas2D 渲染器就走进 budget_long_frame 降级，同一份用例在不同负载下断言不同的
 * 状态（历史失败「开合 30 次新增 2 个监听」的根因，见 theme-snowfx-52r42-recovery 的逐帧复现）。真实墙钟下只断言与快慢无关的不变量
 * （监听成对、重挂有界、模拟不重建），逐帧耗时作为诊断输出，不当通过条件。
 *
 * 52r2-hot-reload 已钉：50 次激活／挂载／销毁（Canvas2D 回退装载器）、A→B→A、进行中销毁、GPU 回读在途换会话、资源上界；
 * overlay-theme-engine-hotswap 已钉：实例替换不叠加、context 丢失受控回退、诊断句柄按身份释放。这里补 R4.1 关心的几条：
 *   ① 50 轮挂载／卸载，Canvas2D 回退与引擎（Pixi 路径）两种装载器逐轮交替：每轮出首帧、无 fault；document／window 监听、
 *      MutationObserver／ResizeObserver、rAF 在每轮卸载后全部回到挂载前的水平（不随轮次累加），每轮登记数恒定，场景每轮都是 ready；
 *   ② 铲车勤出车＋大风运行中卸载再挂回（A→B→A）10 轮：无 fault、无遗留帧回调、资源桶归零；
 *   ③ 实例存活期间宿主 DOM 反复变化（模型列表开了关、关了开，30 次）：MutationObserver 回调被打、宿主重读几何——
 *      无 fault、监听与 observer 不增长、不重挂 provider／渲染器、模拟对象不变、雪面不清空（同一实例的累计落雪只增不减）；
 *   ④ 设备丢失：runtime 报 contextlost → 桥暂停；contextrestored → 恢复；持续丢失走到受控回退；迟到的事件在 dispose 之后到达——
 *      不抛、不再收发消息；
 *   ⑤ R4.1 新增常驻缓冲有界：坡向预算规划器的工作区（模块级 TypedArray）≤ 64 KiB；每个雪堆的回盖队列三张表 ≤ 32 KiB（1024 列封顶）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { createLifecycleHarness, assertSnowContinuity } = require("./helpers/snowfx-lifecycle-harness.cjs");

const diag = (h) => h.diag();
const faults = (h) => h.faults();
function assertReleased(h, label) {
  const d = diag(h);
  assert.equal(d.instances, 0, label + "：dispose 后 instances=0");
  assert.equal(d.tickers + d.listeners + d.canvases + d.textures + d.audioContexts, 0, label + "：dispose 后资源桶全零：" + JSON.stringify([d.tickers, d.listeners, d.canvases, d.textures, d.audioContexts]));
  assert.equal(h.pendingRaf(), 0, label + "：没有遗留的动画帧回调");
}
const BUSY = { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6, wind: 0.9 };

test("50 轮挂载／卸载，Canvas2D 回退与引擎（Pixi）两种装载器逐轮交替：每轮出首帧、无 fault；监听／observer／rAF 每轮回到挂载前、不随轮次累加", async () => {
  const baseline = {};
  for (let i = 0; i < 50; i++) {
    const loader = i % 2 === 0 ? "canvas2d" : "engine", h = createLifecycleHarness({ loader });
    const r0 = h.resources().listeners;
    assert.equal(h.mount(), true, "第 " + i + " 轮 mount 被接受");
    await h.pump(10);
    assert.equal(faults(h).length, 0, "第 " + i + " 轮（" + loader + "）无 fault：" + JSON.stringify(faults(h).map((m) => [m.code, m.phase]).slice(0, 3)));
    /* Canvas2D 回退装载器出首帧；引擎装载器在桩 Pixi 上到不了首帧（场景挂载需要真渲染器），只钉桥已订阅 context 事件、runtime 没被误释放 */
    if (loader === "canvas2d") assert.equal(h.sent.filter((m) => m.type === "firstFrame").length, 1, "第 " + i + " 轮（" + loader + "）：首帧恰好一次");
    else assert.ok(h.engine.bus.handlers.get("contextlost") && h.engine.bus.handlers.get("contextlost").length >= 1, "第 " + i + " 轮（engine）：桥已建立并订阅 context 事件");
    assert.ok(h.clock.peakPending <= 2, "第 " + i + " 轮：同时挂着的动画帧回调 ≤2（没有重复 RAF）：" + h.clock.peakPending);
    const mountedAdd = h.resources().listeners.adds - r0.adds, mountedObs = h.resources().observers.created - 0;
    const d = diag(h);
    assert.equal(d.scene, "ready", "第 " + i + " 轮（" + loader + "）：场景 ready（确定性时钟下不存在负载降级）：" + JSON.stringify(d));
    assert.equal(d.sceneReason, null, "第 " + i + " 轮：没有被降级");
    if (loader === "engine") assert.equal(h.engine.log.disposed, 0, "第 " + i + " 轮：runtime 在挂载期间没被误释放");
    h.disposeMsg();
    await h.pump(3);
    assertReleased(h, "第 " + i + " 轮（" + loader + "）");
    h.instance.dispose();
    await h.pump(2);
    const r1 = h.resources();
    assert.equal(r1.listeners.active, 0, "第 " + i + " 轮（" + loader + "）：全部释放后 document／window／元素上没有活着的监听：" + r1.listeners.active);
    assert.equal(r1.listeners.invalidRemoves, 0, "第 " + i + " 轮（" + loader + "）：没有释放没登记过的监听");
    assert.equal(r1.observers.active, 0, "第 " + i + " 轮（" + loader + "）：每个 observer 都 disconnect 了：" + JSON.stringify(r1.observers));
    assert.equal(r1.canvases.live, 0, "第 " + i + " 轮：画布都摘了");
    assert.equal(h.dom.docEvents.size + h.dom.winEvents.size, 0, "第 " + i + " 轮：夹具里的监听表清空");
    if (loader === "engine") assert.ok(h.engine.log.disposed >= 1, "第 " + i + " 轮：runtime 在卸载时被释放：" + h.engine.log.disposed);
    const perCycle = { add: mountedAdd, obs: mountedObs, rem: r1.listeners.removes - r0.removes };
    if (!baseline[loader]) baseline[loader] = perCycle;
    else assert.deepEqual(perCycle, baseline[loader], "第 " + i + " 轮（" + loader + "）：每轮登记／注销的监听与 observer 数与第一轮相同（不叠加）");
  }
  assert.ok(baseline.canvas2d && baseline.engine, "两种装载器都跑过");
});

test("铲车勤出车＋大风运行中卸载再挂回（A→B→A）10 轮：无 fault、无遗留帧回调、资源桶在两次之间归零；新实例的雪从头累计", async () => {
  for (let i = 0; i < 10; i++) {
    const a = createLifecycleHarness({ loader: "canvas2d" });
    a.mount(BUSY);
    await a.pump(60 + i * 20);
    assert.equal(faults(a).length, 0, "第 " + i + " 轮 A：无 fault");
    assert.equal(diag(a).phase, "running", "第 " + i + " 轮 A：在跑：" + JSON.stringify(diag(a)));
    const snowA = a.snow();
    assert.ok(snowA && snowA.landed > 0, "第 " + i + " 轮 A：有雪落下：" + JSON.stringify(snowA && snowA.landed));
    a.disposeMsg();
    await a.pump(3);
    assertReleased(a, "第 " + i + " 轮 B（无主题）");
    const b = createLifecycleHarness({ loader: i % 2 ? "engine" : "canvas2d" });
    b.mount(BUSY);
    await b.pump(40);
    if (i % 2 === 0) {
      assert.equal(b.sent.filter((m) => m.type === "firstFrame").length, 1, "第 " + i + " 轮 A（第二次）：首帧");
      const snowB = b.snow();
      assert.ok(snowB.landed < snowA.landed, "第 " + i + " 轮 A（第二次）：新实例的雪从头累计（" + snowB.landed + " < " + snowA.landed + "）");
    } else assert.ok(b.engine.bus.handlers.get("contextlost") && b.engine.bus.handlers.get("contextlost").length >= 1, "第 " + i + " 轮 A（第二次，engine）：桥已建立");
    assert.equal(faults(b).length, 0, "第 " + i + " 轮 A（第二次）：无 fault");
    assert.equal(diag(b).scene, "ready", "第 " + i + " 轮 A（第二次）：场景 ready");
    assert.equal(diag(b).generation, 1, "第 " + i + " 轮 A（第二次）：新实例从第 1 代起步");
    assert.equal(b.probe.summary().simulationsCreated, 1, "第 " + i + " 轮 A（第二次）：新实例建了恰好一个模拟");
    b.disposeMsg();
    assertReleased(b, "第 " + i + " 轮 A（第二次）");
    a.instance.dispose(); b.instance.dispose();
  }
});

/* ③ 的前置状态（R4.2 · 7.3）：在已经 degraded 的实例上跑「正常生命周期」断言等于什么都没验——开合之前先证明它是 ready 的。 */
function assertReadyForLifecycle(h, label) {
  const d = diag(h), s = h.probe.summary();
  assert.equal(d.scene, "ready", label + "：scene === ready：" + JSON.stringify(d));
  assert.equal(d.sceneReason, null, label + "：没有被降级");
  assert.equal(d.phase, "running", label + "：在跑");
  assert.equal(d.tickers, 1, label + "：动画帧循环挂着（渲染器已挂载并在跑）");
  assert.equal(s.renderersLive.canvas2d, 1, label + "：Canvas2D 渲染器已挂载：" + JSON.stringify(s.renderersLive));
  assert.equal(s.simulationsCreated, 1, label + "：恰好一个模拟");
  assert.equal((h.probe.counters.degrade || 0) + (h.probe.counters.revoke || 0), 0, label + "：没有降级或撤销过");
  assert.equal(s.recoveryLimited, false, label + "：没有未处理的慢帧恢复");
  const snow = h.snow();
  assert.ok(snow && snow.columns > 0 && snow.clock > 0, label + "：积雪快照有效：" + JSON.stringify(snow && [snow.columns, snow.clock]));
  return snow;
}

test("实例存活期间宿主 DOM 反复变化（模型列表开了关、关了开，30 次）：无 fault、不重挂、监听与 observer 不增长、雪面不清空", async () => {
  const h = createLifecycleHarness({ loader: "canvas2d" });
  /* 关掉自动清扫：累积开着时雪面质量只增不减，「不清空」才能逐项比对 */
  h.mount({ autoClear: false });
  await h.pump(40);
  const snow0 = assertReadyForLifecycle(h, "开合之前");
  const r0 = h.resources(), p0 = h.probe.summary(), simId0 = h.probe.simulationId(h.probe.latestSimulation()), listeners0 = diag(h).listeners;
  const rendererIds0 = h.probe.events("renderer.create").map((e) => e.id);
  assert.ok(h.observers().length >= 1, "夹具成立：实例至少建了一个 observer：" + h.observers().length);
  await h.runMenu(30);
  assert.equal(faults(h).length, 0, "30 次开合无 fault：" + JSON.stringify(faults(h).map((m) => m.code).slice(0, 3)));
  const r1 = h.resources(), p1 = h.probe.summary();
  assert.equal(r1.listeners.requests - r0.listeners.requests, 0, "开合 30 次没有新增任何监听登记请求（document／window／元素）：" + (r1.listeners.requests - r0.listeners.requests));
  assert.equal(r1.listeners.removeRequests - r0.listeners.removeRequests, 0, "开合 30 次没有注销任何监听：" + (r1.listeners.removeRequests - r0.listeners.removeRequests));
  assert.equal(r1.listeners.invalidRemoves, 0, "没有释放没登记过的监听");
  assert.equal(r1.listeners.duplicateRequests, 0, "没有重复登记同一身份的监听");
  assert.equal(r1.observers.created, r0.observers.created, "开合 30 次没有新建 observer：" + (r1.observers.created - r0.observers.created));
  assert.equal(diag(h).listeners, listeners0, "诊断的监听计数不变：" + diag(h).listeners + " vs " + listeners0);
  assert.equal(p1.providersCreated, p0.providersCreated, "没有重挂 provider：" + (p1.providersCreated - p0.providersCreated));
  assert.deepEqual(h.probe.events("renderer.create").map((e) => e.id), rendererIds0, "没有新建渲染器");
  assert.equal(p1.simulationsCreated, 1, "没有重建模拟");
  assert.equal(h.probe.simulationId(h.probe.latestSimulation()), simId0, "还是同一个模拟对象");
  assert.equal(p1.reconciles > p0.reconciles, true, "宿主重读确实发生了（reconcile 次数增加）：" + (p1.reconciles - p0.reconciles));
  assert.equal(diag(h).scene, "ready", "场景仍 ready（没有因结构变化停车）：" + JSON.stringify(diag(h)));
  assert.equal(diag(h).sceneReason, null, "没有被降级：" + diag(h).sceneReason);
  assert.equal(diag(h).generation, 1, "实例还是同一个（没有换代重挂＝雪没有被清掉重来）");
  assert.equal(diag(h).phase, "running");
  assert.equal(diag(h).tickers, 1, "动画帧循环仍在跑");
  assertSnowContinuity(assert, snow0, h.snow(), "开合 30 次前后");
  h.disposeMsg();
  assertReleased(h, "DOM 反复变化后卸载");
});

test("真实墙钟下开合 30 次：无论机器快慢、是否触发慢帧保护，监听成对、重挂有界、模拟不重建；逐帧耗时只作诊断", async (t) => {
  const h = createLifecycleHarness({ loader: "canvas2d", clock: "real" });
  h.mount({ autoClear: false });
  await h.pump(40);
  const r0 = h.resources(), simId0 = h.probe.simulationId(h.probe.latestSimulation()), snow0 = h.snow();
  const d0 = diag(h);
  await h.runMenu(30);
  const r1 = h.resources(), p1 = h.probe.summary(), d1 = diag(h);
  const ms = h.frames.map((f) => f.ms).sort((a, b) => a - b);
  const q = (p) => ms.length ? +ms[Math.min(ms.length - 1, Math.floor(p * ms.length))].toFixed(2) : 0;
  let longest = 0, run = 0;
  for (const f of h.frames) { run = f.ms > 50 ? run + 1 : 0; if (run > longest) longest = run; }
  t.diagnostic("真实墙钟逐帧耗时（Node VM＋桩 2D 上下文，只作诊断，不是真机帧耗）：" + JSON.stringify({ frames: ms.length, p50: q(0.5), p90: q(0.9), max: q(1), over50: ms.filter((v) => v > 50).length, longestRunOver50: longest,
    sceneBefore: d0.scene + "/" + d0.sceneReason, sceneAfter: d1.scene + "/" + d1.sceneReason, providers: p1.providersCreated }));
  /* 与快慢无关的不变量 */
  assert.equal(r1.listeners.invalidRemoves, 0, "没有释放没登记过的监听");
  assert.equal(r1.listeners.duplicateRequests, 0, "没有重复登记同一身份的监听");
  assert.equal(r1.listeners.active, r1.listeners.adds - r1.listeners.removes, "活跃监听＝登记成功数−实际移除数（每一步都成对）");
  assert.equal(r1.observers.created, r0.observers.created, "没有新建 observer");
  assert.equal(p1.simulationsCreated, 1, "没有重建模拟");
  assert.equal(h.probe.simulationId(h.probe.latestSimulation()), simId0, "还是同一个模拟对象");
  assert.ok(p1.providersCreated <= 2, "重挂 provider 至多一次（慢帧保护的一次静态重挂）：" + p1.providersCreated);
  assert.equal(faults(h).length, 0, "无 fault");
  assertSnowContinuity(assert, snow0, h.snow(), "真实墙钟开合 30 次前后");
  /* 没降级就是完整的正常生命周期：一个监听都不许多 */
  if (d0.scene === "ready" && d1.scene === "ready") {
    assert.equal(p1.providersCreated, 1, "两段都 ready 时没有重挂 provider：" + p1.providersCreated);
    assert.equal(r1.listeners.requests - r0.listeners.requests, 0, "两段都 ready 时没有新增监听登记：" + (r1.listeners.requests - r0.listeners.requests));
  }
  h.disposeMsg();
  await h.pump(3);
  assertReleased(h, "真实墙钟开合后卸载");
});

test("设备丢失：contextlost → 桥暂停；contextrestored → 恢复；持续丢失走到受控回退；dispose 之后迟到的 context 事件与帧回调不抛、不再收发", async () => {
  const h = createLifecycleHarness({ loader: "engine" });
  h.mount();
  await h.pump(10);
  assert.ok(diag(h) && diag(h).scene === "ready", "挂载：" + JSON.stringify(diag(h)));
  const bus = h.engine.bus, lost = bus.handlers.get("contextlost") || [], restored = bus.handlers.get("contextrestored") || [];
  assert.ok(lost.length >= 1 && restored.length >= 1, "桥订阅了 runtime 的 context 事件：" + [lost.length, restored.length]);
  for (const fn of lost.slice()) fn();
  assert.deepEqual(h.engine.log.paused, ["context_lost"], "丢失即暂停");
  for (const fn of restored.slice()) fn();
  assert.deepEqual(h.engine.log.resumed, ["context_restored"], "恢复即续跑");
  await h.pump(4);
  assert.equal(faults(h).length, 0, "快速恢复不算 fault");
  const before = h.sent.length;
  h.disposeMsg();
  await h.pump(3);
  assertReleased(h, "设备丢失后卸载");
  /* 迟到：旧 runtime 上的 context 事件、还挂着的帧回调 */
  for (const fn of lost.slice()) fn();
  for (const fn of restored.slice()) fn();
  const stale = [...h.dom.win.rafFrames.values()]; h.dom.win.rafFrames.clear();
  for (const fn of stale) fn(99999);
  await h.pump(3);
  assert.equal(h.sent.length, before, "dispose 之后迟到的 context 事件与帧回调不再收发任何消息");
  assert.equal(h.clock.pendingFrames, 0, "没有新的帧回调被排上");
  h.instance.dispose();
});

test("R4.1 新增常驻缓冲有界：坡向预算规划器工作区（模块级）≤64 KiB；每个雪堆的回盖队列三张表 ≤32 KiB", () => {
  const api = new Function('"use strict";\n' + pack.fragmentSource("39-snow-display") + "\nreturn { RAX_SNOW_FORM_PLAN };")();
  let bytes = 0;
  for (const v of Object.values(api.RAX_SNOW_FORM_PLAN)) if (ArrayBuffer.isView(v)) bytes += v.byteLength;
  assert.ok(bytes > 0 && bytes <= 64 * 1024, "规划器工作区 " + bytes + " B（≤64 KiB，模块级固定容量、不随帧分配）");
  const pile = new Function('"use strict";\n' + ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "48-render-report"].map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn { zuSnowCreatePile };")().zuSnowCreatePile({ id: "W", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 4000, top: 0, baseY: 100, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 } }, 48, 1024, true);
  const n = pile.view().count;
  assert.ok(n <= 1024, "列数封顶 1024：" + n);
  assert.ok(n * (8 + 4 + 8) <= 32 * 1024, "回盖队列 cutBase(8B)＋cutAge(4B)＋cutLevel(8B)×" + n + " 列＝" + n * 20 + " B（≤32 KiB，随雪堆释放）");
});
