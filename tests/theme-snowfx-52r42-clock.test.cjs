"use strict";
/* SnowFX 5.2 R4.2 · P1-01A 测试时间系统：createThemeTestClock 的契约、资源台账的浏览器语义、探针注入点的源码契约。
 *
 * 背景：旧夹具 rAF 时间戳人工推进 50ms 一步、performance.now() 却是 Date.now()——Canvas2D 渲染器用后者量每帧真实耗时（连续 3 帧 >50ms 即
 * budget_long_frame 降级），生命周期用例在机器负载不同时走进不同状态。本文件钉住：
 *   ① 时钟：单调不倒退；帧时间戳与 performance.now() 同基准；同一帧所有回调同一时间戳；帧内新登记的 rAF 进下一帧；已取消的不执行；
 *      帧间隔与渲染耗时是两回事（耗时只经成本注入，在模拟边界记账）；定时器在同一时间轴上按到期先后执行；
 *   ② 台账：监听身份＝(target, type, callback, capture)，重复注册／无效移除／capture／once／AbortSignal／对象监听各自按浏览器语义计数；
 *   ③ 注入点：HOOK_SITES 都是包里的函数声明；不给 hooks 时工厂源码字节不变；生产分片里没有任何探针痕迹。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { createThemeTestClock } = require("./helpers/snowfx-test-clock.cjs");
const { createResourceLedger } = require("./helpers/snowfx-resource-ledger.cjs");
const { createLifecycleHarness } = require("./helpers/snowfx-lifecycle-harness.cjs");

test("时钟：单调不倒退；帧时间戳＝回调开始时的 now()；同一帧全部回调同一时间戳；前一回调消耗的成本体现在后一回调读到的 now() 里", () => {
  const clock = createThemeTestClock({ frameMs: 50 });
  assert.equal(clock.now(), 0, "从 0 起");
  const seen = [];
  clock.requestAnimationFrame((time) => { seen.push(["a", time, clock.now()]); clock.consume(7); seen.push(["a-end", time, clock.now()]); });
  clock.requestAnimationFrame((time) => { seen.push(["b", time, clock.now()]); });
  clock.advanceFrame();
  assert.deepEqual(seen, [["a", 50, 50], ["a-end", 50, 57], ["b", 50, 57]], "两个回调的帧时间戳都是 50；a 消耗 7ms 后 b 读到的 now() 是 57（前一个回调的执行时间确实流逝了），时间戳不变");
  clock.advanceTime(10);
  assert.equal(clock.now(), 67);
  clock.consume(3);
  assert.equal(clock.now(), 70);
  clock.setFrameCost(5);
  clock.advanceFrame();
  assert.equal(clock.now(), 120, "advanceFrame(50)：帧从 now+50 开始；这一帧没有任何 advance／drawSnapshot 调用，setFrameCost 的成本不会被凭空记上");
  clock.consume(0); clock.advanceTime(0); clock.advanceFrame(0);
  assert.equal(clock.now(), 120, "零推进不倒退");
});

test("时钟：帧内新登记的 rAF 进下一帧；帧开始前取消、以及被同一帧里更早的回调取消的，都不再执行", () => {
  const clock = createThemeTestClock();
  const ran = [];
  let cancelMe = 0, late = 0;
  cancelMe = clock.requestAnimationFrame(() => ran.push("cancelled-early"));
  clock.requestAnimationFrame((time) => { ran.push("first:" + time); });
  clock.requestAnimationFrame((time) => { ran.push("canceller:" + time); clock.cancelAnimationFrame(late); clock.requestAnimationFrame((t2) => ran.push("next-frame:" + t2)); });
  late = clock.requestAnimationFrame(() => ran.push("cancelled-in-frame"));
  clock.cancelAnimationFrame(cancelMe);
  clock.advanceFrame(16);
  assert.deepEqual(ran, ["first:16", "canceller:16"], "第一帧：帧开始前取消的那个、被更早的回调取消的那个都没有执行；帧内登记的留给下一帧");
  assert.equal(clock.pendingFrames, 1);
  clock.advanceFrame(16);
  assert.deepEqual(ran, ["first:16", "canceller:16", "next-frame:32"]);
  assert.equal(clock.stats.callbacksCancelled, 2, "两次取消各计一次");
  assert.equal(clock.pendingFrames, 0);
});

test("时钟：帧间隔与渲染耗时是两回事——耗时只经成本注入，在模拟边界（advance／drawSnapshot）记账，按帧计划消耗、用完回落默认", async () => {
  const h = createLifecycleHarness({ loader: "canvas2d", clock: "virtual", simulationCostMs: 3, drawCostMs: 4 });
  h.mount();
  await h.pump(3);
  const sim = h.probe.latestSimulation();
  assert.ok(sim && typeof sim.advance === "function", "探针拿到了模拟对象");
  const charged0 = { ...h.clock.stats.chargedBy };
  assert.deepEqual(charged0, { simulation: 3 * 2, draw: 4 * 3 }, "头 4 帧：首帧只画不推进（渲染器的 lastTime 为空），其后每帧一次 advance 3ms＋一次 drawSnapshot 4ms：" + JSON.stringify(charged0));
  /* 按帧排计划：第 1 帧 60ms、第 2 帧 0、之后回落默认 3＋4（量的是记账的成本，帧间隔另算；这里逐帧推进，不用泵） */
  h.clock.setCostSequence([{ simulation: 20, draw: 40 }, { simulation: 0, draw: 0 }]);
  const c0 = { ...h.clock.stats.chargedBy }, charged0Total = h.clock.stats.charged;
  h.clock.advanceFrame();
  assert.equal(h.clock.stats.charged - charged0Total, 60, "计划帧：这一帧渲染器量到的 elapsed 正是 20＋40（帧间隔不计入耗时）");
  h.clock.advanceFrame();
  assert.equal(h.clock.stats.chargedBy.simulation - c0.simulation, 20, "零成本帧不记 advance");
  assert.equal(h.clock.stats.chargedBy.draw - c0.draw, 40);
  h.clock.advanceFrame();
  assert.equal(h.clock.stats.chargedBy.simulation - c0.simulation, 23, "计划用完回落默认 3");
  assert.equal(h.clock.stats.chargedBy.draw - c0.draw, 44, "…与 4");
  /* 被 30fps 间隔门跳过的帧（没有 advance／drawSnapshot）零成本：直接推进一帧不经过渲染器的绘制 */
  const skipped = h.clock.now();
  sim.park();
  assert.equal(h.clock.now() - skipped, 0, "不在帧回调里、不经 advance／drawSnapshot 的调用不记成本");
  h.disposeMsg();
});

test("时钟：setFrameCost 两种形态；setCostSequence 的数字条目按 simulation 成本计；负数／NaN 归零", () => {
  const clock = createThemeTestClock();
  assert.deepEqual(clock.setFrameCost(9), { simulation: 9, draw: 0 }, "数字＝全部记在 simulation");
  assert.deepEqual(clock.setFrameCost({ simulation: -5, draw: NaN }), { simulation: 0, draw: 0 }, "负数／NaN 归零");
  assert.deepEqual(clock.setFrameCost({ simulation: 1, draw: 2 }), { simulation: 1, draw: 2 });
  assert.equal(clock.setCostSequence([5, { draw: 6 }, null]), 3);
  assert.deepEqual(clock.peekCost(), { simulation: 5, draw: 0 });
  clock.advanceFrame();
  assert.deepEqual(clock.peekCost(), { simulation: 0, draw: 6 });
  clock.advanceFrame();
  assert.deepEqual(clock.peekCost(), { simulation: 0, draw: 0 }, "null 条目＝零成本帧");
  clock.advanceFrame();
  assert.deepEqual(clock.peekCost(), { simulation: 1, draw: 2 }, "用完回落到 setFrameCost 的默认");
});

test("时钟：定时器在同一时间轴上——按到期先后执行、执行时 now()＝到期时刻、嵌套 0ms 当轮执行、advanceFrame 先烧到期的定时器、清除的不执行", () => {
  const clock = createThemeTestClock();
  const order = [];
  clock.setTimeout(() => order.push("c@" + clock.now()), 100);
  const b = clock.setTimeout(() => order.push("b-removed"), 50);
  clock.setTimeout(() => { order.push("a@" + clock.now()); clock.setTimeout(() => order.push("nested@" + clock.now()), 0); }, 50);
  clock.clearTimeout(b);
  assert.equal(clock.pendingTimers, 2);
  const fired = clock.advanceTime(40);
  assert.equal(fired, 0, "还没到期");
  clock.advanceFrame(20);   /* now=60：50ms 到期的定时器在帧之前烧掉 */
  assert.deepEqual(order, ["a@50", "nested@50"], "到期定时器在帧之前执行，执行时 now()＝到期时刻；嵌套 0ms 当轮立刻执行；被清除的不执行");
  clock.advanceTime(39);
  assert.deepEqual(order, ["a@50", "nested@50"], "99 < 100：还没到");
  clock.advanceTime(1);
  assert.deepEqual(order, ["a@50", "nested@50", "c@100"]);
  assert.equal(clock.stats.timersRun, 3);
  assert.equal(clock.stats.timersCleared, 1);
  /* 死循环守卫 */
  const loop = createThemeTestClock();
  loop.setTimeout(function again() { loop.setTimeout(again, 0); }, 0);
  assert.throws(() => loop.advanceTime(1), /timer loop exceeded/);
});

test("夹具：默认是帧锁时钟（performance.now()＝最近一次派发的帧时间戳，帧内恒定）；wallClock:true 才是墙钟；注入时钟后 defaultView.performance 就是测试时钟", () => {
  const wall = pack.makeThemeDom({}, { wallClock: true });
  assert.ok(Math.abs(wall.win.performance.now() - Date.now()) < 50, "wallClock:true 的 performance.now()＝Date.now()");
  const locked = pack.makeThemeDom({});
  assert.equal(locked.win.performance.now(), 0, "默认：没派发过帧时为 0");
  let seen = null;
  locked.win.requestAnimationFrame((time) => { seen = [time, locked.win.performance.now()]; });
  const run = [...locked.win.rafFrames.values()];
  locked.win.rafFrames.clear();
  run[0](1234);
  assert.deepEqual(seen, [1234, 1234], "帧回调里读到的 now() 就是帧时间戳——渲染器量到的帧耗时恒为 0，机器负载再大也不会推进 budget_long_frame");
  locked.win.performance.now();
  assert.equal(locked.win.performance.now(), 1234, "帧间不变");
  const clock = createThemeTestClock();
  const dom = pack.makeThemeDom({}, { clock });
  assert.equal(dom.doc.defaultView, dom.win, "document.defaultView 就是 window（06-host-watch 的 nowMs 走它取 performance）");
  assert.equal(dom.doc.defaultView.performance.now(), 0);
  dom.doc.defaultView.performance.now();
  clock.advanceTime(5);
  assert.equal(dom.win.performance.now(), 5, "宿主监看的节流窗口与渲染器量耗时读的是同一条时间轴");
});

test("台账：监听身份＝(target, type, callback, capture)——重复登记、无效移除、capture、once、AbortSignal、对象监听各按浏览器语义计数", () => {
  const ledger = createResourceLedger();
  const doc = {}, win = {};
  const fn = function () {};
  ledger.listen(doc, "a", fn);
  ledger.listen(doc, "a", fn);
  assert.equal(ledger.stats.listeners.requests, 2);
  assert.equal(ledger.stats.listeners.duplicateRequests, 1, "同一身份重复登记：请求计一次、不新增活跃资源");
  assert.equal(ledger.listeners.size, 1);
  assert.equal(ledger.stats.listeners.adds, 1, "重复登记不计入成功登记数");
  assert.equal(ledger.stats.listeners.byType.a, 1, "重复登记不虚增按类型计数");
  ledger.listen(doc, "a", fn, true);
  ledger.listen(win, "a", fn);
  ledger.listen(doc, "b", fn);
  assert.equal(ledger.listeners.size, 4, "capture 不同、目标不同、事件不同＝不同资源");
  assert.equal(ledger.stats.listeners.peak, 4);
  assert.equal(ledger.unlisten(doc, "zzz", fn), false);
  assert.equal(ledger.stats.listeners.invalidRemoves, 1, "移除没登记过的身份：记一次无效移除，活跃数不动");
  assert.equal(ledger.listeners.size, 4);
  assert.equal(ledger.unlisten(doc, "a", fn, false), true);
  assert.equal(ledger.listeners.size, 3);
  assert.equal(ledger.stats.listeners.removes, 1);
  /* once／对象监听／AbortSignal */
  const handle = { calls: [], handleEvent(e) { this.calls.push(e); } };
  ledger.listen(doc, "once", () => {});
  ledger.listen(doc, "ev", handle);
  const once = () => {};
  ledger.listen(doc, "ev", once, { once: true });
  const ac = new AbortController();
  ledger.listen(doc, "ev", () => {}, { signal: ac.signal });
  assert.equal(ledger.listeners.size, 7);
  assert.equal(ledger.dispatch(doc, "ev", 1), 3, "派发给该类型的全部监听");
  assert.deepEqual(handle.calls, [1], "对象形式监听走 handleEvent");
  assert.equal(ledger.listeners.size, 6);
  ac.abort();
  assert.equal(ledger.listeners.size, 5);
  assert.equal(ledger.stats.listeners.autoRemoved, 2, "once 触发一次、abort 一次：都是自动移除");
  assert.equal(ledger.dispatch(win, "nope", 1), 0);
  const summary = ledger.summary();
  assert.equal(summary.listeners.active, 5);
  assert.equal(summary.listeners.invalidRemoves, 1);
});

test("台账：observer 建立即活跃、断开即释放、重复断开另计；画布建立／摘除成对", () => {
  const dom = pack.makeThemeDom({});
  const s0 = dom.ledger.summary();
  assert.equal(s0.observers.active, 0);
  /* 夹具的 Observer 类已经接了台账 */
  const mo = new dom.win.MutationObserver(() => {}), ro = new dom.win.ResizeObserver(() => {});
  const node = dom.doc.createElement("div");
  mo.observe(node, { childList: true }); ro.observe(node);
  let s = dom.ledger.summary();
  assert.equal(s.observers.created - s0.observers.created, 2);
  assert.equal(s.observers.observe, 2);
  assert.equal(s.observers.active, 2);
  mo.disconnect(); mo.disconnect();
  s = dom.ledger.summary();
  assert.equal(s.observers.disconnected, 1, "第一次断开释放");
  assert.equal(s.observers.repeatedDisconnect, 1, "已断开再断开：另计，不重复计入释放");
  assert.equal(s.observers.active, 1);
  const canvas = dom.doc.createElement("canvas");
  s = dom.ledger.summary();
  assert.equal(s.canvases.live, 1);
  canvas.remove();
  assert.equal(dom.ledger.summary().canvases.live, 0, "摘画布成对");
});

test("夹具：document／window／元素的监听都经台账；同一类型多个监听时 emit 派发给全部，docEvents／winEvents 视图显示最后一个", () => {
  const dom = pack.makeThemeDom({});
  const calls = [];
  dom.doc.addEventListener("visibilitychange", () => calls.push("doc-1"));
  dom.doc.addEventListener("visibilitychange", () => calls.push("doc-2"));
  dom.win.addEventListener("resize", () => calls.push("win"));
  const el = dom.doc.createElement("div");
  el.addEventListener("pointerdown", () => calls.push("el-1"));
  el.addEventListener("pointerdown", () => calls.push("el-2"));
  assert.equal(dom.docEvents.size, 1, "视图：每个 (类型, 捕获) 键一条");
  assert.equal(dom.winEvents.get("resize") instanceof Function, true);
  dom.doc.emit("visibilitychange"); dom.win.emit("resize"); el.emit("pointerdown");
  assert.deepEqual(calls, ["doc-1", "doc-2", "win", "el-1", "el-2"], "宿主监看、Canvas2D 渲染器、输入层同听 document 的 visibilitychange——派发给全部（旧夹具只留最后一个）");
  const first = dom.docEvents.get("visibilitychange");
  dom.doc.removeEventListener("visibilitychange", first);
  assert.equal(dom.docEvents.size, 1, "移除一个后视图还显示剩下的那个");
  assert.equal(dom.ledger.summary().listeners.invalidRemoves, 0);
  dom.doc.removeEventListener("visibilitychange", () => {});
  assert.equal(dom.ledger.summary().listeners.invalidRemoves, 1);
});

test("注入点：HOOK_SITES 都是包里的函数声明；不给 hooks 时工厂源码字节不变；生产分片里没有任何探针痕迹", () => {
  const body = pack.buildPackFactorySource();
  for (const name of pack.HOOK_SITES) {
    assert.equal(new RegExp("^function " + name + "\\(", "m").test(body), true, name + " 必须是包里的函数声明（改名会让探针静默失效）");
  }
  assert.equal(body.includes("__raxRequire.hooks"), false, "不给 hooks 的工厂源码没有注入行");
  assert.equal(pack.buildPackFactorySource(null), body, "hooks 为空值时字节不变");
  assert.equal(pack.buildPackFactorySource(false), body);
  const hooked = pack.buildPackFactorySource(() => {});
  const tail = /\n;if \(__raxRequire\.hooks\) __raxRequire\.hooks\(\{[^\n]*\}\);/;
  assert.equal((hooked.match(tail) || []).length, 1, "给了 hooks 恰好追加一行");
  assert.equal(hooked.replace(tail, ""), body, "只在工厂体末尾追加一行，前后字节不变");
  for (const file of pack.packFileNames()) {
    const src = pack.fragmentSource(file);
    assert.equal(src.includes("__raxRequire.hooks"), false, file + "：生产分片里不得有探针注入点");
    assert.equal(/\.charge\(|__probe|lifecycle-probe/.test(src), false, file + "：生产分片里不得有测试时钟／探针痕迹");
  }
});
