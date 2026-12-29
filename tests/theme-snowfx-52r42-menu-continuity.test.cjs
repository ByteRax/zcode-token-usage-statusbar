"use strict";
/* SnowFX 5.2 R4.2 · P1-01 实验矩阵（§6.1 A–N）：模型菜单开合期间「新监听登记」的最小触发集。
 *
 * 结论（逐帧证据见 theme-snowfx-52r42-recovery 与仓外证据 p1-01/matrix）：没有慢帧降级时，任何宿主事件集合（结构记录、几何槽、
 * window.resize、DOM 真变化、几何真变、aria-hidden 祖先、页面隐藏恢复、同帧多事件）都不会让运行时重挂 provider／渲染器，
 * 监听一个不多；唯一会多出两个登记（visibilitychange＋pagehide）的路径是「Canvas2D 连续 3 帧慢帧 → 降级 → 第一份宿主快照
 * 带budgetLimited:true → 设计中的一次静态重挂」，且旧的成对释放、模拟保留。本文件把矩阵逐格钉死：
 *   C/D 可控时钟零成本；E/F 可控时钟＋连续慢帧（不开菜单／随后开菜单）；G–J 四种事件各自单独触发；K 几何真变；L Radix 的 aria-hidden；
 *   M 页面隐藏恢复；N 同帧多事件；引擎（Pixi）装载器；100 次开合；parked（被面板盖住）期间开合。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLifecycleHarness, assertSnowContinuity, NONCE, ID, MENU_EVENT_KINDS } = require("./helpers/snowfx-lifecycle-harness.cjs");

const SETTINGS = { autoClear: false };
async function ready(h) {
  h.mount(SETTINGS);
  await h.pump(10);
  await h.pump(30);
  assert.equal(h.diag().scene, "ready", "起点 ready：" + JSON.stringify(h.diag()));
  return { snow: h.snow(), resources: h.resources(), providers: h.probe.summary().providersCreated, renderers: h.probe.events("renderer.create").length,
    sim: h.probe.simulationId(h.probe.latestSimulation()), inputs: h.probe.summary().inputsCreated };
}
function assertUntouched(h, base, label) {
  const r = h.resources(), p = h.probe.summary();
  assert.equal(p.providersCreated, base.providers, label + "：没有重挂 provider");
  assert.equal(h.probe.events("renderer.create").length, base.renderers, label + "：没有新建渲染器");
  assert.equal(p.simulationsCreated, 1, label + "：没有重建模拟");
  assert.equal(h.probe.simulationId(h.probe.latestSimulation()), base.sim, label + "：还是同一个模拟对象");
  assert.equal(r.listeners.requests - base.resources.listeners.requests, 0, label + "：没有任何新的监听登记请求：" + (r.listeners.requests - base.resources.listeners.requests));
  assert.equal(r.listeners.removeRequests - base.resources.listeners.removeRequests, 0, label + "：没有注销任何监听");
  assert.equal(r.observers.created, base.resources.observers.created, label + "：没有新建 observer");
  assert.equal(r.listeners.invalidRemoves, 0, label + "：没有无效移除");
  assert.equal(r.listeners.duplicateRequests, 0, label + "：没有重复登记");
  const d = h.diag();
  assert.equal(d.scene, "ready", label + "：场景 ready：" + JSON.stringify(d));
  assert.equal(d.sceneReason, null, label + "：没有降级");
  assert.equal(d.tickers, 1, label + "：动画循环仍在跑");
  assert.equal(d.canvases, 1, label + "：画布只有一张");
  assertSnowContinuity(assert, base.snow, h.snow(), label);
}
const quiet = async (h) => { h.clock.advanceTime(300); await h.pump(2); h.clock.advanceTime(300); await h.pump(2); };
const finish = async (h) => { h.disposeMsg(); await h.pump(3); const r = h.resources(); assert.equal(r.listeners.active, 0, "卸载后监听归零"); assert.equal(r.observers.active, 0); assert.equal(r.canvases.live, 0); h.instance.dispose(); };

test("C／D：可控时钟下不开菜单、开合 30 次——监听、observer、provider、渲染器、模拟一个不变", async () => {
  for (const withMenu of [false, true]) {
    const h = createLifecycleHarness();
    const base = await ready(h);
    if (withMenu) await h.runMenu(30); else for (let k = 0; k < 30; k++) await h.pump(4);
    assertUntouched(h, base, withMenu ? "D 开合 30 次" : "C 不开菜单");
    assert.ok(h.probe.summary().reconciles >= 2, "宿主重读确实发生过");
    await finish(h);
  }
});

test("E／F：连续慢帧后——不开菜单只降级不重挂（交互层成对释放）；随后开菜单恰好一次静态重挂（＋2 监听＝历史失败的 17≠15），模拟保留", async () => {
  for (const withMenu of [false, true]) {
    const h = createLifecycleHarness();
    const base = await ready(h);
    h.clock.setCostSequence([{ simulation: 30, draw: 30 }, { simulation: 30, draw: 30 }, { simulation: 30, draw: 30 }]);
    await h.pump(3);
    const afterSlow = h.resources(), snow = h.snow();
    assert.equal(h.diag().sceneReason, "budget_long_frame", "三帧慢帧：降级");
    assert.equal(h.probe.summary().providersCreated, 1, "降级本身不重挂");
    assert.equal(afterSlow.listeners.adds, base.resources.listeners.adds, "降级本身不登记任何监听");
    assert.equal(afterSlow.listeners.removeRequests - base.resources.listeners.removeRequests, afterSlow.listeners.removes - base.resources.listeners.removes, "交互层的释放成对");
    assert.ok(afterSlow.listeners.removes > base.resources.listeners.removes, "交互层确实释放了");
    if (withMenu) {
      await h.runMenu(30);
      const r = h.resources();
      assert.equal(h.probe.summary().providersCreated, 2, "开合 30 次只重挂一次");
      assert.equal(r.listeners.adds - afterSlow.listeners.adds, r.listeners.removes - afterSlow.listeners.removes, "重挂前后成对");
      /* 历史失败的那两个登记：旧 Canvas2D 渲染器的 visibilitychange＋pagehide 摘了，新渲染器又挂了同样两个 */
      assert.equal(r.listeners.byType.visibilitychange - afterSlow.listeners.byType.visibilitychange, 1, "visibilitychange：新渲染器挂了一个");
      assert.equal(r.listeners.byType.pagehide - afterSlow.listeners.byType.pagehide, 1, "pagehide：新渲染器挂了一个");
      assert.equal(r.listeners.active, afterSlow.listeners.active, "活跃数回到降级后的水平");
      assert.equal(h.probe.simulationId(h.probe.latestSimulation()), base.sim, "模拟保留");
      assert.equal(h.diag().sceneReason, "budget_long_frame", "仍是静态画面");
    } else {
      for (let k = 0; k < 30; k++) await h.pump(4);
      assert.equal(h.probe.summary().providersCreated, 1, "不开菜单：降级后没有任何重挂");
      assert.equal(h.resources().listeners.adds, afterSlow.listeners.adds, "不开菜单：没有任何新登记");
    }
    assertSnowContinuity(assert, snow, h.snow(), "慢帧之后");
    await finish(h);
  }
});

test("G／H／I／J：只触发 ResizeObserver／只触发结构记录／只触发 window.resize／只真的改 DOM——都不重挂、不登记", async () => {
  for (const [name, kinds] of [["G", ["resizeObserver"]], ["H", ["mutation"]], ["I", ["winResize"]], ["J", ["menu"]]]) {
    const h = createLifecycleHarness();
    const base = await ready(h);
    await h.runMenu(30, kinds);
    await quiet(h);
    assertUntouched(h, base, name + " " + kinds.join("+"));
    await finish(h);
  }
});

test("K：菜单打开期间承载面几何真的变了（输入卡片挪 12px 再挪回）——不重挂 provider／渲染器，模拟原地迁移，输入层按新矩形成对重建手柄", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  await h.runMenu(30, MENU_EVENT_KINDS, h.shiftCard(12));
  const r = h.resources(), p = h.probe.summary();
  assert.equal(p.providersCreated, 1, "没有重挂 provider（hostOnlyChange 热迁移）");
  assert.equal(h.probe.events("renderer.create").length, base.renderers, "没有新建渲染器");
  assert.equal(p.simulationsCreated, 1, "没有重建模拟");
  assert.equal(p.inputsCreated, base.inputs, "输入层是同一个实例（原地重建手柄，不是新建）");
  assert.ok(r.listeners.requests - base.resources.listeners.requests > 0, "几何真变：输入层确实重建了手柄监听");
  assert.equal(r.listeners.requests - base.resources.listeners.requests, r.listeners.removes - base.resources.listeners.removes, "每次重建成对（挂几个摘几个）");
  assert.equal(r.listeners.active, base.resources.listeners.active, "活跃数回到基线");
  assert.equal(r.listeners.invalidRemoves, 0); assert.equal(r.listeners.duplicateRequests, 0);
  assert.equal(h.diag().scene, "ready", JSON.stringify(h.diag()));
  assert.equal(h.probe.counters.degrade || 0, 0, "没有降级");
  assertSnowContinuity(assert, base.snow, h.snow(), "几何真变前后");
  await finish(h);
});

test("L：Radix 模态弹层的 aria-hidden 包裹＋弹层壳在文档里（模型列表打开时的真实形态）——读取器豁免，不重挂、不登记", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  await h.runMenu(30, MENU_EVENT_KINDS, h.radixModal());
  await quiet(h);
  assertUntouched(h, base, "L");
  await finish(h);
});

test("M：菜单开着时页面隐藏再恢复——隐藏即停车（suspended），恢复后同一实例续跑；不重挂、不登记", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  for (let k = 0; k < 30; k++) {
    const t = h.toggle(MENU_EVENT_KINDS);
    await h.pump(2);
    h.hide();
    await h.pump(1);
    assert.equal(h.diag().tickers, 0, "隐藏：动画停");
    h.show();
    await h.pump(1);
    t.close();
    await h.pump(2);
  }
  assertUntouched(h, base, "M");
  await finish(h);
});

test("N：同一帧里四种事件一起来（打开立刻关闭、不等帧）——合并成一次重读，不重挂、不登记", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  const reconciles0 = h.probe.summary().reconciles;
  for (let k = 0; k < 30; k++) { const t = h.toggle(MENU_EVENT_KINDS); t.close(); await h.pump(2); }
  await quiet(h);
  assertUntouched(h, base, "N");
  /* 06-host-watch 把结构记录与几何事件分在两个节流窗里（各 100ms），一次开合最多两三份快照——有界、不逐事件重读 */
  assert.ok(h.probe.summary().reconciles - reconciles0 <= 30 * 4, "同帧事件按节流窗合并（每次开合 ≤4 份快照）：" + (h.probe.summary().reconciles - reconciles0));
  await finish(h);
});

test("引擎（Pixi）装载器开合 30 次：桥在、不重挂、监听不增长", async () => {
  const h = createLifecycleHarness({ loader: "engine" });
  h.mount(SETTINGS);
  await h.pump(10);
  await h.pump(10);
  assert.equal(h.diag().scene, "ready");
  assert.ok(h.engine.bus.handlers.get("contextlost") && h.engine.bus.handlers.get("contextlost").length >= 1, "桥已建立");
  const base = { resources: h.resources(), providers: h.probe.summary().providersCreated };
  await h.runMenu(30);
  await quiet(h);
  const r = h.resources();
  assert.equal(h.probe.summary().providersCreated, base.providers, "没有重挂 provider");
  assert.equal(r.listeners.requests - base.resources.listeners.requests, 0, "没有任何新的监听登记");
  assert.equal(r.listeners.invalidRemoves, 0);
  assert.equal(h.engine.log.disposed, 0, "runtime 没被释放");
  assert.equal(h.engine.bus.handlers.get("contextlost").length, 1, "context 订阅没有叠加");
  await finish(h);
});

test("100 次开合：仍然一个不多、不重挂、模拟不变、雪面连续", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  await h.runMenu(100);
  await quiet(h);
  assertUntouched(h, base, "100 次开合");
  await finish(h);
});

test("parked（被面板盖住）期间开合 30 次：保持挂起、不重挂、不登记；揭开后同一实例续跑", async () => {
  const h = createLifecycleHarness();
  const base = await ready(h);
  h.instance.handle({ __raxTheme: NONCE, dir: "host", instance: ID, type: "suspend" });
  await h.pump(2);
  assert.equal(h.diag().scene, "suspended", "挂起：" + JSON.stringify(h.diag()));
  assert.equal(h.diag().tickers, 0, "动画停");
  await h.runMenu(30);
  assert.equal(h.probe.summary().providersCreated, base.providers, "挂起期间没有重挂");
  assert.equal(h.resources().listeners.requests - base.resources.listeners.requests, 0, "挂起期间没有登记");
  h.instance.handle({ __raxTheme: NONCE, dir: "host", instance: ID, type: "resume" });
  await h.pump(6);
  assertUntouched(h, base, "揭开之后");
  await finish(h);
});
