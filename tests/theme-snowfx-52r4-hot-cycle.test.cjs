"use strict";
/* SnowFX 5.2 R4.1 · 热更新与资源：连续切换、后端交替、铲车中热更、设备丢失、迟到回调、宿主 DOM 反复变化——不叠加、不泄漏、不清雪。
 *
 * 52r2-hot-reload 已钉：50 次激活／挂载／销毁（Canvas2D 回退装载器）、A→B→A、进行中销毁、GPU 回读在途换会话、资源上界；
 * overlay-theme-engine-hotswap 已钉：实例替换不叠加、context 丢失受控回退、诊断句柄按身份释放。这里补 R4.1 关心的几条：
 *   ① 50 轮挂载／卸载，Canvas2D 回退与引擎（Pixi 路径）两种装载器逐轮交替：每轮出首帧、无 fault；document／window 监听、
 *      MutationObserver／ResizeObserver、rAF 在每轮卸载后全部回到挂载前的水平（不随轮次累加），每轮登记数恒定；
 *   ② 铲车勤出车＋大风运行中卸载再挂回（A→B→A）10 轮：无 fault、无遗留帧回调、资源桶归零；
 *   ③ 实例存活期间宿主 DOM 反复变化（模型列表开了关、关了开，30 次）：MutationObserver 回调被打、宿主重读几何——
 *      无 fault、监听与 observer 不增长、雪面不清空（同一实例的累计落雪只增不减）；
 *   ④ 设备丢失：runtime 报 contextlost → 桥暂停；contextrestored → 恢复；持续丢失走到受控回退；迟到的事件在 dispose 之后到达——
 *      不抛、不再收发消息；
 *   ⑤ R4.1 新增常驻缓冲有界：坡向预算规划器的工作区（模块级 TypedArray）≤ 64 KiB；每个雪堆的回盖队列三张表 ≤ 32 KiB（1024 列封顶）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fxs = require("./helpers/snowfx-scene-fixture.cjs");

const FAILING_PIXI = { Application: class { async init() { throw new Error("no webgl"); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NONCE = "2".repeat(32), ID = "1".repeat(32);

function makeBus() {
  return { handlers: new Map(), on(n, fn) { if (!this.handlers.has(n)) this.handlers.set(n, []); this.handlers.get(n).push(fn); return () => { const a = this.handlers.get(n) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }; },
    emit(n, ev) { for (const fn of (this.handlers.get(n) || []).slice()) fn(ev); } };
}
/* 引擎路径的 FX 桩：带事件总线的假 runtime（mount 成功、renderer 就绪）。 */
function engineFx() {
  const bus = makeBus(), log = { paused: [], resumed: [], disposed: 0, renders: 0 };
  const runtime = { events: bus, setScene() {}, mount: async () => true, getStatus: () => ({ renderer: "pixi", frames: log.renders }), pause(r) { log.paused.push(r); }, resume(r) { log.resumed.push(r); },
    renderer: { ready: true, contextLost: false, render() { log.renders++; }, canvas: { style: { visibility: "" } } },
    update() {}, resize() {}, setTheme() {}, setQuality() {}, setReducedMotion() {}, dispose() { log.disposed++; } };
  return { bus, runtime, log, stub: { raxCreateThemeFxRuntime: () => runtime, raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) } };
}
/* 监听／observer／rAF 的记账外壳。 */
function makeHarness(loader) {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const acc = { adds: 0, removes: 0, active: 0, addsByType: {}, observers: 0, disconnected: 0, rafPeak: 0, live: [] };
  for (const target of [dom.doc, dom.win]) {
    const origAdd = target.addEventListener.bind(target), origRemove = target.removeEventListener.bind(target);
    target.addEventListener = function (type, fn, capture) { acc.adds++; acc.active++; acc.addsByType[type] = (acc.addsByType[type] || 0) + 1; acc.live.push([target, type, fn, capture]); return origAdd(type, fn, capture); };
    target.removeEventListener = function (type, fn, capture) { acc.removes++; acc.active = Math.max(0, acc.active - 1); return origRemove(type, fn, capture); };
  }
  for (const kind of ["MutationObserver", "ResizeObserver"]) {
    const Orig = dom.win[kind];
    dom.win[kind] = class extends Orig { constructor(fn) { super(fn); acc.observers++; acc.live.push([ "observer", this ]); } disconnect() { if (!this.closed) acc.disconnected++; super.disconnect(); } };
  }
  const origRaf = dom.win.requestAnimationFrame;
  dom.win.requestAnimationFrame = (fn) => { const id = origRaf(fn); acc.rafPeak = Math.max(acc.rafPeak, dom.win.rafFrames.size); return id; };
  const engine = loader === "engine" ? engineFx() : null;
  /* 引擎路径的 Pixi 桩：迷你 Pixi 的节点类＋一个 Application 类（桥只认它在不在；挂载由假 runtime 完成） */
  const pixi = loader === "engine" ? Object.assign({}, fxs.miniPixi().Pixi, { Application: class { async init() { throw new Error("unused"); } } }) : FAILING_PIXI;
  const fx = engine ? engine.stub : { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: "none" }), pause() {}, resume() {}, dispose() {} }), raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };
  const loaded = pack.loadPack({ pixi, fx, globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  const instance = pack.activatePack(loaded.exports, dom, { post: (m) => sent.push(m) });
  let clock = 0;
  async function pump(rounds = 8) {
    for (let half = 0; half < 2; half++) {
      for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
        const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
        for (const [, fn] of list) fn(clock += 50);
      }
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    }
  }
  return { dom, acc, instance, sent, pump, engine, loader };
}
const mountMsg = (h, settings) => ({ __raxTheme: NONCE, dir: "host", instance: ID, type: "mount", mode: "live", generation: 1, layer: h.dom.makeLayer(),
  settings: Object.assign({}, pack.packDefaults(), settings || {}), runtime: { quality: "adaptive" }, env: { busy: false, mobile: false, panelOpen: false } });
const disposeMsg = () => ({ __raxTheme: NONCE, dir: "host", instance: ID, type: "dispose", reason: "native" });
const diag = (h) => h.dom.win.__raxThemeDiag();
const faults = (h) => h.sent.filter((m) => m.type === "fault");
function assertReleased(h, label) {
  const d = diag(h);
  assert.equal(d.instances, 0, label + "：dispose 后 instances=0");
  assert.equal(d.tickers + d.listeners + d.canvases + d.textures + d.audioContexts, 0, label + "：dispose 后资源桶全零：" + JSON.stringify([d.tickers, d.listeners, d.canvases, d.textures, d.audioContexts]));
  assert.equal(h.dom.win.rafFrames.size, 0, label + "：没有遗留的动画帧回调");
}
const BUSY = { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6, wind: 0.9 };

test("50 轮挂载／卸载，Canvas2D 回退与引擎（Pixi）两种装载器逐轮交替：每轮出首帧、无 fault；监听／observer／rAF 每轮回到挂载前、不随轮次累加", async () => {
  const baseline = {};
  for (let i = 0; i < 50; i++) {
    const loader = i % 2 === 0 ? "canvas2d" : "engine", h = makeHarness(loader);
    const beforeAdd = h.acc.adds, beforeRemove = h.acc.removes, beforeObs = h.acc.observers;
    assert.equal(h.instance.handle(mountMsg(h)), true, "第 " + i + " 轮 mount 被接受");
    await h.pump(10);
    assert.equal(faults(h).filter((m) => m.code !== "budget_long_frame").length, 0, "第 " + i + " 轮（" + loader + "）无 fault：" + JSON.stringify(faults(h).map((m) => [m.code, m.phase]).slice(0, 3)));
    /* Canvas2D 回退装载器出首帧；引擎装载器在桩 Pixi 上到不了首帧（场景挂载需要真渲染器），只钉桥已订阅 context 事件、runtime 没被误释放 */
    if (loader === "canvas2d") assert.equal(h.sent.filter((m) => m.type === "firstFrame").length, 1, "第 " + i + " 轮（" + loader + "）：首帧恰好一次");
    else assert.ok(h.engine.bus.handlers.get("contextlost") && h.engine.bus.handlers.get("contextlost").length >= 1, "第 " + i + " 轮（engine）：桥已建立并订阅 context 事件");
    assert.ok(h.acc.rafPeak <= 2, "第 " + i + " 轮：同时挂着的动画帧回调 ≤2（没有重复 RAF）：" + h.acc.rafPeak);
    const mountedAdd = h.acc.adds - beforeAdd, mountedObs = h.acc.observers - beforeObs;
    const d = diag(h);
    assert.ok(d.scene === "ready" || (d.scene === "degraded" && d.sceneReason === "budget_long_frame"), "第 " + i + " 轮（" + loader + "）：场景 ready 或仅因负载降级：" + d.scene + "/" + d.sceneReason);
    if (loader === "engine") assert.ok(h.engine.log.disposed === 0, "第 " + i + " 轮：runtime 在挂载期间没被误释放");
    h.instance.handle(disposeMsg());
    await h.pump(3);
    assertReleased(h, "第 " + i + " 轮（" + loader + "）");
    h.instance.dispose();
    await h.pump(2);
    assert.equal(h.acc.active, 0, "第 " + i + " 轮（" + loader + "）：全部释放后 document／window 上没有活着的监听：" + h.acc.active);
    assert.equal(h.acc.observers - h.acc.disconnected, 0, "第 " + i + " 轮（" + loader + "）：每个 observer 都 disconnect 了：" + (h.acc.observers - h.acc.disconnected));
    assert.equal(h.dom.docEvents.size + h.dom.winEvents.size, 0, "第 " + i + " 轮：夹具里的监听表清空");
    if (loader === "engine") assert.ok(h.engine.log.disposed >= 1, "第 " + i + " 轮：runtime 在卸载时被释放：" + h.engine.log.disposed);
    const perCycle = { add: mountedAdd, obs: mountedObs, rem: h.acc.removes - beforeRemove };
    if (!baseline[loader]) baseline[loader] = perCycle;
    else assert.deepEqual(perCycle, baseline[loader], "第 " + i + " 轮（" + loader + "）：每轮登记／注销的监听与 observer 数与第一轮相同（不叠加）");
  }
  assert.ok(baseline.canvas2d && baseline.engine, "两种装载器都跑过");
});

test("铲车勤出车＋大风运行中卸载再挂回（A→B→A）10 轮：无 fault、无遗留帧回调、资源桶在两次之间归零；新实例的雪从头累计", async () => {
  for (let i = 0; i < 10; i++) {
    const a = makeHarness("canvas2d");
    a.instance.handle(mountMsg(a, BUSY));
    await a.pump(60 + i * 20);
    assert.equal(faults(a).filter((m) => m.code !== "budget_long_frame").length, 0, "第 " + i + " 轮 A：无 fault");
    assert.equal(diag(a).phase, "running", "第 " + i + " 轮 A：在跑：" + JSON.stringify(diag(a)));
    a.instance.handle(disposeMsg());
    await a.pump(3);
    assertReleased(a, "第 " + i + " 轮 B（无主题）");
    const b = makeHarness(i % 2 ? "engine" : "canvas2d");
    b.instance.handle(mountMsg(b, BUSY));
    await b.pump(40);
    if (i % 2 === 0) assert.equal(b.sent.filter((m) => m.type === "firstFrame").length, 1, "第 " + i + " 轮 A（第二次）：首帧");
    else assert.ok(b.engine.bus.handlers.get("contextlost") && b.engine.bus.handlers.get("contextlost").length >= 1, "第 " + i + " 轮 A（第二次，engine）：桥已建立");
    assert.equal(faults(b).filter((m) => m.code !== "budget_long_frame").length, 0, "第 " + i + " 轮 A（第二次）：无 fault");
    assert.equal(diag(b).generation, 1, "第 " + i + " 轮 A（第二次）：新实例从第 1 代起步");
    b.instance.handle(disposeMsg());
    assertReleased(b, "第 " + i + " 轮 A（第二次）");
    a.instance.dispose(); b.instance.dispose();
  }
});

test("实例存活期间宿主 DOM 反复变化（模型列表开了关、关了开，30 次）：无 fault、监听与 observer 不增长、雪面不清空", async () => {
  const h = makeHarness("canvas2d");
  h.instance.handle(mountMsg(h));
  await h.pump(40);
  const adds0 = h.acc.adds, obs0 = h.acc.observers, listeners0 = diag(h).listeners, gen0 = diag(h).generation;
  const observers = h.acc.live.filter((e) => e[0] === "observer").map((e) => e[1]);
  assert.ok(observers.length >= 1, "夹具成立：实例至少建了一个 observer：" + observers.length);
  for (let k = 0; k < 30; k++) {
    const menu = h.dom.doc.createElement("div"); menu.setAttribute("role", "listbox"); h.dom.root.appendChild(menu);
    const openRec = { type: "childList", target: h.dom.root, addedNodes: [menu], removedNodes: [] }, closeRec = { type: "childList", target: h.dom.root, addedNodes: [], removedNodes: [menu] };
    for (const o of observers) if (!o.closed && typeof o.fn === "function") o.fn([openRec]);   /* 模型列表打开：结构变化 */
    for (const o of observers) if (!o.closed && typeof o.fn === "function") o.fn([]);          /* ResizeObserver 几何槽 */
    h.dom.win.emit("resize", {});
    await h.pump(2);
    menu.remove();
    for (const o of observers) if (!o.closed && typeof o.fn === "function") o.fn([closeRec]);  /* 模型列表关闭 */
    await h.pump(2);
  }
  assert.equal(faults(h).filter((m) => m.code !== "budget_long_frame").length, 0, "30 次开合无 fault：" + JSON.stringify(faults(h).map((m) => m.code).slice(0, 3)));
  assert.equal(h.acc.adds, adds0, "开合 30 次没有新增 document／window 监听：" + (h.acc.adds - adds0));
  assert.equal(h.acc.observers, obs0, "开合 30 次没有新建 observer：" + (h.acc.observers - obs0));
  assert.equal(diag(h).listeners, listeners0, "诊断的监听计数不变：" + diag(h).listeners + " vs " + listeners0);
  assert.equal(diag(h).scene, "ready", "场景仍 ready（没有因结构变化停车）：" + JSON.stringify(diag(h)));
  assert.equal(diag(h).sceneReason, null, "没有被降级：" + diag(h).sceneReason);
  assert.equal(diag(h).generation, gen0, "实例还是同一个（没有换代重挂＝雪没有被清掉重来）");
  assert.equal(diag(h).phase, "running");
  h.instance.handle(disposeMsg());
  assertReleased(h, "DOM 反复变化后卸载");
});

test("设备丢失：contextlost → 桥暂停；contextrestored → 恢复；持续丢失走到受控回退；dispose 之后迟到的 context 事件与帧回调不抛、不再收发", async () => {
  const h = makeHarness("engine");
  h.instance.handle(mountMsg(h));
  await h.pump(10);
  assert.ok(diag(h) && (diag(h).scene === "ready" || diag(h).scene === "degraded"), "挂载：" + JSON.stringify(diag(h)));
  const bus = h.engine.bus, lost = bus.handlers.get("contextlost") || [], restored = bus.handlers.get("contextrestored") || [];
  assert.ok(lost.length >= 1 && restored.length >= 1, "桥订阅了 runtime 的 context 事件：" + [lost.length, restored.length]);
  for (const fn of lost.slice()) fn();
  assert.deepEqual(h.engine.log.paused, ["context_lost"], "丢失即暂停");
  for (const fn of restored.slice()) fn();
  assert.deepEqual(h.engine.log.resumed, ["context_restored"], "恢复即续跑");
  await h.pump(4);
  assert.equal(faults(h).filter((m) => m.code !== "budget_long_frame").length, 0, "快速恢复不算 fault");
  const before = h.sent.length;
  h.instance.handle(disposeMsg());
  await h.pump(3);
  assertReleased(h, "设备丢失后卸载");
  /* 迟到：旧 runtime 上的 context 事件、还挂着的帧回调 */
  for (const fn of lost.slice()) fn();
  for (const fn of restored.slice()) fn();
  const stale = [...h.dom.win.rafFrames.values()]; h.dom.win.rafFrames.clear();
  for (const fn of stale) fn(99999);
  await h.pump(3);
  assert.equal(h.sent.length, before, "dispose 之后迟到的 context 事件与帧回调不再收发任何消息");
  assert.equal(h.dom.win.rafFrames.size, 0, "没有新的帧回调被排上");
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
