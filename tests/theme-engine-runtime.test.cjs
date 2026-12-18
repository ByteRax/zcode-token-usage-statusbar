"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const ENGINE_FILES = [
  "src/theme-engine/runtime/fx-events.js",
  "src/theme-engine/runtime/fx-clock.js",
  "src/theme-engine/runtime/fx-quality.js",
  "src/theme-engine/runtime/fx-visibility.js",
  "src/theme-engine/runtime/fx-resize.js",
  "src/theme-engine/motion/rax-motion.js",
  "src/theme-engine/integration/host-surface-adapter.js",
  "src/theme-engine/renderers/pixi-renderer.js",
  "src/theme-engine/renderers/webgl2-renderer.js",
  "src/theme-engine/runtime/fx-runtime.js",
  "src/theme-engine/index.js"
];

function loadEngine(extra) {
  const ctx = Object.assign({ console, Math, JSON, Object, Array, Number, String, Set, Map, Promise, Error, TypeError, setTimeout, clearTimeout }, extra || {});
  vm.createContext(ctx);
  for (const rel of ENGINE_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), ctx, { filename: rel });
  return ctx;
}

function makeMockHost() {
  const listeners = new Map();
  const rafs = new Map();
  let nextRaf = 1;
  const win = {
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2,
    addEventListener(name, fn) { (listeners.get(name) || listeners.set(name, new Set()).get(name)).add(fn); },
    removeEventListener(name, fn) { const s = listeners.get(name); if (s) s.delete(fn); },
    requestAnimationFrame(fn) { const id = nextRaf++; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); }
  };
  const docListeners = new Map();
  const doc = {
    visibilityState: "visible",
    addEventListener(name, fn) { (docListeners.get(name) || docListeners.set(name, new Set()).get(name)).add(fn); },
    removeEventListener(name, fn) { const s = docListeners.get(name); if (s) s.delete(fn); },
    createElement() { return { width: 0, height: 0, style: {}, setAttribute() {}, getContext() { return null; } }; }
  };
  const root = { clientWidth: 1280, clientHeight: 800, children: [], appendChild(c) { this.children.push(c); c.parentNode = this; }, removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); } };
  return { win, doc, root, rafs, listeners, docListeners,
    tick(ts) { const list = Array.from(rafs.entries()); rafs.clear(); for (const [, fn] of list) fn(ts); }
  };
}

test("pixi renderer full-screen canvas does not claim app-region:no-drag", async () => {
  const engine = loadEngine();
  const canvasStyle = { cssText: "" };
  const canvas = { style: canvasStyle, setAttribute() {}, addEventListener() {}, parentNode: null };
  const fakePixi = {
    RendererType: { WEBGL: 1 },
    Container: class { constructor() { this.children = []; } addChild(c) { this.children.push(c); } },
    Application: class {
      constructor() {
        this.ticker = { stop() {} };
        this.stage = new fakePixi.Container();
        this.canvas = canvas;
        this.renderer = { type: 1, gl: { getParameter() { return 1; } }, resize() {} };
      }
      async init() { return this; }
      render() {}
      destroy() {}
    }
  };
  const root = { clientWidth: 1280, clientHeight: 800, children: [], appendChild(c) { this.children.push(c); c.parentNode = this; }, removeChild() {} };
  const renderer = engine.raxCreatePixiRenderer({ window: makeMockHost().win, document: makeMockHost().doc, root,
    Pixi: fakePixi, width: 1280, height: 800, dpr: 2, quality: "adaptive", isCurrent: () => true, onFault() {} });
  assert.equal(await renderer.init(), true);
  assert.ok(root.children.includes(canvas), "Pixi canvas 已挂载");
  assert.match(canvasStyle.cssText, /pointer-events:none/);
  assert.ok(!/app-region\s*:\s*no-drag/.test(canvasStyle.cssText), "全屏 Pixi 画布不得声明 no-drag（会禁用宿主窗口标题栏拖拽）");
  renderer.destroy();
});

test("fx-clock enforces single rAF, fixed-step simulation, bounded catch-up and zero leak on dispose", () => {
  const ctx = loadEngine();
  const h = makeMockHost();
  let simSteps = 0, frames = 0, drifts = 0;
  const clock = ctx.raxCreateClock({ window: h.win, fixedStep: 1 / 60, maxSteps: 4,
    onSim() { simSteps++; }, onFrame() { frames++; }, onDrift() { drifts++; } });
  assert.equal(clock.start(), true);
  assert.equal(clock.start(), false);
  assert.equal(h.rafs.size, 1);
  h.tick(0);
  h.tick(50);   // 3 fixed steps
  assert.equal(simSteps, 3);
  assert.equal(frames, 2);
  // Huge jump (10 seconds): bounded to maxSteps=4, no historical spiral
  h.tick(10050);
  assert.equal(drifts, 1);
  assert.equal(simSteps, 7);
  clock.dispose();
  assert.equal(h.rafs.size, 0);
  assert.equal(clock.running, false);
});

test("rax-motion supports spring, easing, cancellation, squashStretch and reduced-motion", () => {
  const ctx = loadEngine();
  const m = ctx.raxCreateMotion();
  let last = 0, completed = false;
  const id = m.to({ from: 0, to: 100, duration: 0.5, ease: "out", onUpdate(v) { last = v; }, onComplete() { completed = true; } });
  assert.equal(m.active, 1);
  m.step(0.25);
  assert.ok(last > 50 && last < 100);
  m.step(0.30);
  assert.equal(last, 100);
  assert.equal(completed, true);
  assert.equal(m.active, 0);
  assert.equal(m.cancel(id), false);
  let springVal = 0;
  m.spring({ from: 0, to: 10, stiffness: 200, damping: 20, onUpdate(v) { springVal = v; } });
  for (let i = 0; i < 120; i++) m.step(1 / 60);
  assert.ok(Math.abs(springVal - 10) < 0.05);
  const sq = m.squashStretch(0.2, "x");
  assert.ok(Math.abs(sq.x * sq.y - 1) < 1e-9);
  m.setReduced(true);
  let immediate = 0;
  m.to({ from: 0, to: 42, duration: 1, onUpdate(v) { immediate = v; } });
  assert.equal(immediate, 42);
  assert.equal(m.active, 0);
});

test("fx-runtime falls back to Canvas2D when WebGL fails, pauses on hidden and leaks nothing across 50 mount/dispose cycles", async () => {
  const ctx = loadEngine();
  const h = makeMockHost();
  let canvasDisposed = 0;
  const badPixi = { Application: class { async init() { throw new Error("no webgl"); } } };
  for (let i = 0; i < 50; i++) {
    let redraws = 0;
    const rt = ctx.raxCreateThemeFxRuntime({ window: h.win, document: h.doc, root: h.root, Pixi: badPixi, quality: "medium",
      createCanvasRenderer() { return { redraw() { redraws++; }, dispose() { canvasDisposed++; } }; } });
    assert.equal(await rt.mount(), true);
    assert.equal(rt.getStatus().renderer, "canvas2d");
    assert.equal(rt.getStatus().degraded, true);
    assert.equal(h.rafs.size, 1);
    h.tick(i * 100 + 16);
    assert.ok(redraws >= 1);
    rt.dispose();
    assert.equal(h.rafs.size, 0);
  }
  assert.equal(canvasDisposed, 50);
  for (const [, set] of h.listeners) assert.equal(set.size, 0);
  for (const [, set] of h.docListeners) assert.equal(set.size, 0);
});

test("surface registry caches surfaces without layout reads and identifies ledge vs floor", () => {
  const ctx = loadEngine();
  const reg = ctx.raxCreateSurfaceRegistry();
  const v1 = reg.replace([
    { id: "ledge", kind: "ledge", rect: { x: 100, y: 50, width: 600, height: 300 } },
    { id: "left", kind: "floor", rect: { x: 0, y: 50, width: 100, height: 700 } }
  ]);
  assert.equal(v1, 1);
  assert.equal(reg.findLedge(80).id, "ledge");
  assert.equal(reg.floors(50).length, 1);
  reg.dispose();
  assert.equal(reg.list().length, 0);
});

test("SnowTale reward chain enforces per-wave cap 3, total cap 9, 0.65s overflow burst and 4-kind blind-box prizes", () => {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Float64Array, TypeError };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/10-snow-physics.js"), "utf8"), ctx);
  let seed = 7;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const sim = ctx.zuSnowCreateSimulation({ width: 1000, height: 600, maxDepth: 24, rng, buddies: true,
    surfaces: [
      { id: "ledge", epoch: 0, kind: "ledge", x0: 200, x1: 800, top: 40, baseY: 420, legal: true },
      { id: "left", epoch: 0, kind: "floor", x0: 0, x1: 200, top: 40, baseY: 590, legal: true }
    ] });
  assert.equal(sim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: true }), true);
  assert.equal(sim.configureSleigh({ enabled: true, intervalMin: 1, santa: true }), true);
  sim.seedStatic();
  const snap0 = sim.snapshot();
  assert.equal(snap0.buddies.length, 6, "all 6 SnowTale buddies spawn on frame 0");
  assert.ok(snap0.trees.length >= 2);
  // Test per-wave cap 3 and total cap 9 -> overflow burst after 0.65s
  const treeRef = { region: 0, x: 260, baseY: 420, baseScale: 0.84, scale: 0.84, targetScale: 0.84, hungGifts: [], lastWaveId: 0, hungInWave: 0, overflowT: 0, growth: 0 };
  assert.equal(sim.hangGiftOnTree(treeRef, 0, 1), true);
  assert.equal(sim.hangGiftOnTree(treeRef, 1, 1), true);
  assert.equal(sim.hangGiftOnTree(treeRef, 2, 1), true);
  assert.equal(sim.hangGiftOnTree(treeRef, 3, 1), false, "4th gift in same Santa wave rejected");
  for (let w = 2; w <= 3; w++) for (let k = 0; k < 3; k++) assert.equal(sim.hangGiftOnTree(treeRef, k, w), true);
  assert.equal(treeRef.hungGifts.length, 9);
  assert.ok(Math.abs(treeRef.targetScale - 0.84 * 2.26) < 1e-6, "tree reaches 2.26x baseScale at 9 gifts");
  assert.equal(treeRef.overflowT, 0.65, "overflow pauses 0.65s before burst");
  // Verify sleigh drops gifts & buddies remain alive with exact mass conservation
  assert.equal(sim.requestSleigh("manual", 0), true);
  assert.ok(sim.snapshot().sleigh.y <= 110, "Santa sleigh flies near the top of the window, not down by the composer");
  for (let i = 0; i < 360; i++) sim.advance(1 / 60);
  assert.ok(Math.abs(sim.ledger().error) < 1e-6, "mass ledger conserved with buddies & reward chain active");
});

test("Pixi renderer disables autoStart ticker and cleans up if disposed mid-init", async () => {
  const engine = loadEngine();
  let initOpts = null, tickerStopped = 0, destroyed = 0, resolveInit = null;
  const fakePixi = {
    RendererType: { WEBGL: 1 },
    Container: class { constructor() { this.children = []; } addChild(c) { this.children.push(c); } },
    Application: class {
      constructor() {
        this.ticker = { stop() { tickerStopped++; } };
        this.stage = new fakePixi.Container();
        this.canvas = { style: {}, setAttribute() {}, parentNode: null };
        this.renderer = { type: 1, on() {}, resize() {} };
      }
      init(opts) { initOpts = opts; return new Promise(r => { resolveInit = r; }); }
      render() {}
      destroy() { destroyed++; }
    }
  };
  const root = { clientWidth: 800, clientHeight: 600, appendChild() {} };
  const win = { innerWidth: 800, innerHeight: 600, devicePixelRatio: 2, addEventListener() {}, removeEventListener() {}, requestAnimationFrame() { return 1; }, cancelAnimationFrame() {} };
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, createElement() { return { getContext: () => ({}) }; } };
  const rt = engine.raxCreateFxRuntime({ window: win, document: doc, root, Pixi: fakePixi, quality: "high" });
  const mountPromise = rt.mount();
  rt.dispose();
  resolveInit();
  const ok = await mountPromise;
  assert.equal(ok, false, "disposed runtime must abort mount cleanly after await");
  assert.equal(initOpts.autoStart, false, "Pixi app must never start a second rAF ticker");
  assert.ok(tickerStopped >= 1, "app.ticker.stop() called defensively");
  assert.ok(destroyed >= 1, "Pixi app destroyed when disposed mid-init");
});

test("dockSnow, sleighRelease, bell, blizzard burst and hung-gift growth without legacy 15s wipe all work end to end", () => {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Float64Array, TypeError };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/10-snow-physics.js"), "utf8"), ctx);
  let seed = 13, bellCount = 0;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const sim = ctx.zuSnowCreateSimulation({ width: 1000, height: 600, maxDepth: 24, rng, buddies: true, dockSnow: false, cornerSnow: true,
    surfaces: [
      { id: "ledge", epoch: 0, kind: "ledge", x0: 200, x1: 800, top: 40, baseY: 420, legal: true },
      { id: "floor", epoch: 0, kind: "floor", x0: 0, x1: 200, top: 40, baseY: 590, legal: true }
    ] });
  sim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: true, placement: "edges", gifts: true });
  sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 1, santa: true });
  sim.setBell(true, () => { bellCount++; });
  sim.seedStatic();
  // dockSnow=false keeps floor pile empty while ledge accumulates
  assert.equal(sim.spawn({ region: 1, x: 100, y: 584, vx: 0, vy: 900, mass: 5, layer: 1 }), true);
  sim.advance(1 / 60);
  assert.equal(sim.snapshot().piles[1].heights.some(h => h > 0), false, "dockSnow=false prevents floor accumulation");
  // sleighRelease=false blocks automatic timer release, but manual release still works & rings bell
  for (let i = 0; i < 60 * 65; i++) sim.advance(1 / 60);
  assert.equal(sim.snapshot().sleigh, null, "autoRelease=false blocks automatic timed sleigh");
  assert.equal(sim.requestSleigh("manual", 0), true);
  assert.equal(bellCount, 1, "bell rings when sleigh launches");
  // Blizzard works manually even when periodic blizzard is off
  assert.equal(sim.triggerBlizzard(), true);
  // setBuddyCounts with identical counts preserves existing buddy positions
  const beforePos = sim.snapshot().buddies.map(b => [b.id, b.x]);
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 });
  assert.deepEqual(sim.snapshot().buddies.map(b => [b.id, b.x]), beforePos, "unchanged buddy counts must not reset buddies");
  // After 65s of running, trees in buddies mode are NOT wiped by legacy 15s treeDrop
  assert.equal(sim.snapshot().treeDrop, null);
});

test("A04-01 contextlost 经 canvas DOM 事件接线：计数与事件真实（旧实现 renderer.on 死代码）", async () => {
  const engine = loadEngine();
  const canvasListeners = new Map();
  const fakePixi = {
    RendererType: { WEBGL: 1 },
    Container: class { constructor() { this.children = []; } addChild(c) { this.children.push(c); } },
    Application: class {
      constructor() {
        this.ticker = { stop() {} };
        this.stage = new fakePixi.Container();
        this.canvas = { style: {}, setAttribute() {}, parentNode: null,
          addEventListener(n, fn) { if (!canvasListeners.has(n)) canvasListeners.set(n, []); canvasListeners.get(n).push(fn); } };
        this.renderer = { type: 1, on() {}, resize() {} };
      }
      async init() {}
      render() {}
      destroy() {}
    }
  };
  const root = { clientWidth: 800, clientHeight: 600, appendChild() {} };
  const win = { innerWidth: 800, innerHeight: 600, devicePixelRatio: 2, addEventListener() {}, removeEventListener() {}, requestAnimationFrame() { return 1; }, cancelAnimationFrame() {} };
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, createElement() { return { getContext: () => ({}) }; } };
  const rt = engine.raxCreateFxRuntime({ window: win, document: doc, root, Pixi: fakePixi, quality: "high" });
  assert.equal(await rt.mount(), true);
  assert.equal(rt.getStatus().contextLost, 0);
  const lost = canvasListeners.get("webglcontextlost") || [], restored = canvasListeners.get("webglcontextrestored") || [];
  assert.ok(lost.length >= 1 && restored.length >= 1, "canvas DOM webglcontextlost/restored 已接线");
  let lostEvents = 0, restoredEvents = 0;
  rt.events.on("contextlost", () => lostEvents++);
  rt.events.on("contextrestored", () => restoredEvents++);
  lost[0]({ preventDefault() {} });
  assert.equal(rt.getStatus().contextLost, 1, "丢失计数真实（诊断不再恒零）");
  assert.equal(rt.getStatus().contextLostNow, true);
  assert.equal(lostEvents, 1);
  restored[0]();
  assert.equal(rt.getStatus().contextLostNow, false);
  assert.equal(rt.getStatus().contextRestored, 1, "恢复计数真实");
  assert.equal(restoredEvents, 1);
  rt.dispose();
});

test("A04-03 地板档长帧积压清零：恢复爬档后不再被积压计数立即打回", () => {
  const engine = loadEngine();
  const q = engine.raxCreateQuality({ level: "high" });
  /* 压力压到地板 low：每 3 长帧降一档，high→medium→low 后长帧继续来 */
  for (let i = 0; i < 9; i++) q.observe(80);   // 9 长帧：降到 low（消耗 3+3）
  assert.equal(q.level, "low");
  for (let i = 0; i < 200; i++) q.observe(80);  // 地板档持续压力：旧实现长帧无界累积（~206）
  assert.equal(q.level, "low", "地板档不再下降");
  /* 压力结束：180 好帧爬回 medium；旧实现此时 longFrames 仍 ≈33，medium 的首个长帧立即打回 low */
  for (let i = 0; i < 180; i++) q.observe(16);
  assert.equal(q.level, "medium", "恢复爬档到 medium");
  q.observe(60);   // 恢复期单个长帧（爬档瞬时抖动）
  assert.notEqual(q.level, "low", "积压已清零：单长帧不弹回低档");
  /* 真实持续压力仍会正常降档（迟滞语义不变） */
  for (let i = 0; i < 3; i++) q.observe(80);
  assert.equal(q.level, "low", "3 连长帧照常降档");
});
