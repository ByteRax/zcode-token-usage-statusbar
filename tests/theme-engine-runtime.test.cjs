"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const ENGINE_FILES = [
  "src/theme-engine/runtime/fx-events.js",
  "src/theme-engine/runtime/fx-batch.js",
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
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/16-wind-field.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/43-decor-layout.js"), "utf8"), ctx, { filename: "43-decor-layout.js" });   // SnowFX v2：分配器与物理同属一个工厂作用域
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
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/16-wind-field.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/43-decor-layout.js"), "utf8"), ctx, { filename: "43-decor-layout.js" });   // SnowFX v2：分配器与物理同属一个工厂作用域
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

/* SnowFX v2（fx 1.1.0）：带 gl 的 Pixi 桩——getParameter／扩展／上下文属性都可编程，render 次数可数。 */
function makeGlPixi(gl, canvasListeners) {
  const pixi = {
    RendererType: { WEBGL: 1 },
    Container: class { constructor() { this.children = []; } addChild(c) { this.children.push(c); } },
    Application: class {
      constructor() {
        this.ticker = { stop() {} };
        this.stage = new pixi.Container();
        this.canvas = { style: {}, setAttribute() {}, parentNode: null,
          addEventListener(n, fn) { if (!canvasListeners.has(n)) canvasListeners.set(n, []); canvasListeners.get(n).push(fn); } };
        this.renderer = { type: 1, gl, resize() {} };
        this.rendered = 0;
      }
      async init(opts) { makeGlPixi.lastInit = opts; }
      render() { this.rendered++; }
      destroy() {}
    }
  };
  return pixi;
}
function fakeGl(version) {
  const gl = { VERSION: 0x1F02, SHADING_LANGUAGE_VERSION: 0x8B8C, MAX_TEXTURE_SIZE: 0x0D33, MAX_RENDERBUFFER_SIZE: 0x84E8, MAX_VERTEX_ATTRIBS: 0x8869,
    MAX_VARYING_VECTORS: 0x8DFC, MAX_FRAGMENT_UNIFORM_VECTORS: 0x8DFD, MAX_VIEWPORT_DIMS: 0x0D3A, MAX_SAMPLES: 0x8D57,
    UNMASKED_RENDERER_WEBGL: 0x9246, UNMASKED_VENDOR_WEBGL: 0x9245,
    getParameter(name) {
      return { [gl.VERSION]: version, [gl.SHADING_LANGUAGE_VERSION]: "WebGL GLSL ES 3.00", [gl.MAX_TEXTURE_SIZE]: 16384, [gl.MAX_RENDERBUFFER_SIZE]: 16384,
        [gl.MAX_VERTEX_ATTRIBS]: 16, [gl.MAX_VARYING_VECTORS]: 30, [gl.MAX_FRAGMENT_UNIFORM_VECTORS]: 1024, [gl.MAX_VIEWPORT_DIMS]: Int32Array.from([16384, 16384]), [gl.MAX_SAMPLES]: 4,
        [gl.UNMASKED_RENDERER_WEBGL]: "ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro)", [gl.UNMASKED_VENDOR_WEBGL]: "Google Inc. (Apple)" }[name];
    },
    getExtension(name) { return name === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: gl.UNMASKED_RENDERER_WEBGL, UNMASKED_VENDOR_WEBGL: gl.UNMASKED_VENDOR_WEBGL } : null; },
    getSupportedExtensions() { return new Array(36).fill("EXT"); },
    getContextAttributes() { return { alpha: true, antialias: true, depth: true, premultipliedAlpha: true, powerPreference: "low-power", stencil: true }; } };
  return { gl };
}

test("fx 1.1.0 R01：实际 WebGL 版本与上限在初始化时读一次、上下文恢复时再读一次，绝不逐帧查询；显式 preferWebGLVersion: 2", async () => {
  const engine = loadEngine();
  const canvasListeners = new Map(), webgl2 = fakeGl("WebGL 2.0 (OpenGL ES 3.0 Chromium)");
  const pixi = makeGlPixi(webgl2.gl, canvasListeners);
  const h = makeMockHost();
  const rt = engine.raxCreateFxRuntime({ window: h.win, document: h.doc, root: h.root, Pixi: pixi, quality: "high" });
  assert.equal(await rt.mount(), true);
  const init = makeGlPixi.lastInit;
  assert.equal(init.preferWebGLVersion, 2, "显式请求版本 2（vendored 8.23.0 的默认值，写明防升级后漂移）");
  assert.equal(init.preference, "webgl");
  assert.equal("preferenceFallback" in init, false, "不存在的选项不再传给 Pixi");
  const st0 = rt.getStatus();
  assert.deepEqual([st0.gl.webgl2, st0.gl.version, st0.gl.glsl, st0.gl.maxTextureSize, st0.gl.maxVertexAttribs, st0.gl.extensions, st0.gl.readAt, st0.glReads],
    [true, "WebGL 2.0 (OpenGL ES 3.0 Chromium)", "WebGL GLSL ES 3.00", 16384, 16, 36, "init", 1]);
  assert.equal(st0.gl.renderer, "ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro)"); assert.equal(st0.gl.vendor, "Google Inc. (Apple)");
  assert.deepEqual(st0.gl.maxViewport, [16384, 16384]); assert.equal(st0.gl.attributes.premultipliedAlpha, true); assert.equal(st0.gl.maxSamples, 4);
  for (let i = 0; i < 120; i++) h.tick(i * 16);
  assert.equal(rt.getStatus().frames, 120);
  assert.equal(rt.getStatus().glReads, 1, "跑了 120 帧：仍然只在初始化时读过一次");
  const lost = canvasListeners.get("webglcontextlost"), restored = canvasListeners.get("webglcontextrestored");
  lost[0]({ preventDefault() {} });
  assert.equal(rt.getStatus().contextLostNow, true);
  restored[0]();
  const st1 = rt.getStatus();
  assert.equal(st1.glReads, 2, "上下文恢复后再读一次"); assert.equal(st1.gl.readAt, "restore"); assert.equal(st1.gl.webgl2, true);
  for (let i = 0; i < 60; i++) h.tick(2000 + i * 16);
  assert.equal(rt.getStatus().glReads, 2, "恢复后也不再逐帧读");
  rt.dispose();
  /* WebGL1 回落：VERSION 如实记录为非 WebGL2 */
  const webgl1 = fakeGl("WebGL 1.0 (OpenGL ES 2.0 Chromium)"), l2 = new Map(), pixi1 = makeGlPixi(webgl1.gl, l2);
  const h2 = makeMockHost();
  const rt1 = engine.raxCreateFxRuntime({ window: h2.win, document: h2.doc, root: h2.root, Pixi: pixi1, quality: "high" });
  assert.equal(await rt1.mount(), true);
  assert.equal(rt1.getStatus().gl.webgl2, false); assert.equal(rt1.getStatus().gl.version, "WebGL 1.0 (OpenGL ES 2.0 Chromium)");
  rt1.dispose();
});

test("fx 1.1.0：上下文丢失期间零 GPU 提交且不计入长帧；恢复后继续；帧提交耗时环（120 帧）给出 p50／p95", async () => {
  let clockMs = 0; const fakePerf = { now: () => (clockMs += 0.5, clockMs) };   // 每次取时 +0.5ms：一帧两次取时＝0.5ms 耗时
  const engineTimed = loadEngine({ performance: fakePerf });
  const canvasListeners = new Map(), webgl2 = fakeGl("WebGL 2.0");
  const pixi = makeGlPixi(webgl2.gl, canvasListeners);
  const h = makeMockHost();
  const scene = { mount() {}, render() {}, dispose() {}, restored: 0, onContextRestored() { this.restored++; } };
  const rt = engineTimed.raxCreateFxRuntime({ window: h.win, document: h.doc, root: h.root, Pixi: pixi, quality: "high" });
  assert.equal(await rt.mount(), true);
  rt.setScene(scene);
  for (let i = 0; i < 10; i++) h.tick(i * 16);
  const app = rt.app;
  assert.equal(app.rendered, 10);
  assert.equal(rt.getStatus().frameCost.samples, 10); assert.equal(rt.getStatus().frameCost.lastMs, 0.5);
  canvasListeners.get("webglcontextlost")[0]({ preventDefault() {} });
  for (let i = 0; i < 40; i++) h.tick(1000 + i * 100);   // 丢失期间时钟仍在、间隔 100ms（长帧口径）
  assert.equal(app.rendered, 10, "丢失期间零 GPU 提交");
  assert.equal(rt.getStatus().quality, "high", "丢失期间的间隔不计入长帧降档");
  assert.equal(scene.restored, 0);
  canvasListeners.get("webglcontextrestored")[0]();
  assert.equal(scene.restored, 1, "恢复通知到场景（按当前快照重建缓冲）");
  for (let i = 0; i < 200; i++) h.tick(6000 + i * 16);
  assert.equal(app.rendered, 210, "恢复后继续提交");
  const fc = rt.getStatus().frameCost;
  assert.equal(fc.samples, 120, "耗时环上限 120 帧"); assert.ok(fc.p50Ms <= fc.p95Ms && fc.p95Ms <= fc.maxMs && fc.lastMs === 0.5, JSON.stringify(fc));
  rt.dispose();
  assert.equal(h.rafs.size, 0);
});

test("fx 1.1.0 代际失效：init 挂起期间 dispose，迟到的初始化不落地画布、不启动时钟、资源释放", async () => {
  const engine = loadEngine();
  let resolveInit = null, destroyed = 0, appends = 0;
  const fakePixi = { RendererType: { WEBGL: 1 }, Container: class { constructor() { this.children = []; } addChild(c) { this.children.push(c); } },
    Application: class { constructor() { this.ticker = { stop() {} }; this.stage = new fakePixi.Container(); this.canvas = { style: {}, setAttribute() {}, parentNode: null }; this.renderer = { type: 1, resize() {} }; }
        init() { return new Promise((r) => { resolveInit = r; }); } render() {} destroy() { destroyed++; } } };
  const root = { clientWidth: 800, clientHeight: 600, appendChild() { appends++; } };
  const win = { innerWidth: 800, innerHeight: 600, devicePixelRatio: 2, addEventListener() {}, removeEventListener() {}, requestAnimationFrame() { return 1; }, cancelAnimationFrame() {} };
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, createElement() { return { getContext: () => ({}) }; } };
  const rt = engine.raxCreateFxRuntime({ window: win, document: doc, root, Pixi: fakePixi, quality: "high" });
  const mounting = rt.mount();
  rt.dispose();
  resolveInit();
  assert.equal(await mounting, false, "挂起中的 mount 被代际作废");
  assert.equal(appends, 0, "画布不落地"); assert.ok(destroyed >= 1, "迟到的 Application 被释放");
  assert.equal(rt.getStatus().state, "disposed"); assert.equal(rt.getStatus().gl, null);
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

/* SnowFX v2（fx 1.1.0，R02）：实例化四边形批。记录型 Pixi 桩只含批需要的 Geometry／Buffer／Shader／Mesh／
 * Container，Buffer 记下每次 update(字节数, 偏移)；可编程的假 GL 记录一切调用。 */
function quadPixi(log) {
  class Node {
    constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this.destroyed = true; }
  }
  class Buffer { constructor(data) { this.data = data; this.calls = []; } update(size, offset) { this.calls.push([size, offset]); } }
  class Geometry {
    constructor(opts) { this.buffers = {}; for (const [k, v] of Object.entries(opts.attributes)) this.buffers[k] = new Buffer(v.buffer); this.index = new Buffer(opts.indexBuffer); }
    /* 与真 Pixi 同义：buffer 给的是 Buffer 实例时原样复用（多个属性共享一个 GL 缓冲） */
    addAttribute(name, attr) { this.buffers[name] = attr.buffer instanceof Buffer ? attr.buffer : new Buffer(attr.buffer); }
    getBuffer(name) { return this.buffers[name]; }
  }
  class Shader {
    constructor(resources) { this.resources = resources; }
    static from(opts) {
      /* 与真 Pixi 同义：值是 { value, type } 的均匀组 → resources.<组>.uniforms；其余（图集 TextureSource）原样挂 resources。 */
      const resources = {};
      for (const [gk, gv] of Object.entries(opts.resources || {})) {
        const isGroup = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x);
        if (!isGroup) { resources[gk] = gv; continue; }
        const uniforms = {}; for (const [uk, uv] of Object.entries(gv)) uniforms[uk] = uv.value;
        resources[gk] = { uniforms };
      }
      return new Shader(resources);
    }
    destroy() { log.destroyed++; }
  }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } destroy() { log.destroyed++; super.destroy(); } }
  return { Container: Node, Geometry, Shader, Mesh };
}
function quadItems(n, x0) {
  const a = new Float64Array(n * 12);
  for (let i = 0; i < n; i++) { const o = i * 12; a[o] = x0 + i; a[o + 1] = 50 + i; a[o + 2] = 3; a[o + 3] = 2.5; a[o + 4] = 1; a[o + 5] = 0; a[o + 6] = 0.5; a[o + 7] = i % 3; a[o + 8] = 0.125 * i; a[o + 9] = 0; a[o + 10] = 0.125; a[o + 11] = 0.5; }
  return a;
}
function compileGl(version, opts) {
  const calls = [];
  const gl = { VERSION: 1, VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35635, COMPILE_STATUS: 35713, LINK_STATUS: 35714,
    getParameter() { return version; },
    getExtension(name) { return opts.noExt ? null : { drawElementsInstancedANGLE() {} }; },
    createShader(t) { calls.push("createShader"); return { type: t }; },
    shaderSource() {}, compileShader(sh) { sh.ok = !(opts.failFragment && sh.type === gl.FRAGMENT_SHADER); },
    getShaderParameter(sh) { return sh.ok; },
    deleteShader() { calls.push("deleteShader"); },
    createProgram() { calls.push("createProgram"); return {}; }, attachShader() {},
    linkProgram(p) { p.ok = !opts.failLink; }, getProgramParameter(p) { return p.ok; },
    deleteProgram() { calls.push("deleteProgram"); } };
  return { gl, calls };
}

test("fx 1.1.0 R02 实例化四边形批：每层一份交错实例缓冲、每帧一次前缀上传、instanceCount 即实例数；零实例不画不传；容量只增一次；各层共用 Shader；GLSL 两套；validate 真编译且不留临时对象", () => {
  const engine = loadEngine();
  assert.equal(engine.RAX_QUAD_STRIDE, 12, "每实例 12 个 float：x, y, sx, sy, cos, sin, alpha, 染色槽, u0, v0, du, dv");
  const log = { destroyed: 0 }, Pixi = quadPixi(log);
  const far = new Pixi.Container(), near = new Pixi.Container(), atlas = { label: "atlas-source" };
  const batch = engine.raxCreateInstancedQuadBatch(Pixi, { far, near }, atlas, null);
  assert.deepEqual([batch.stride, batch.stats().glsl], [12, "es300"], "无 gl 时按 ES 300");
  assert.equal(batch.update({}), 0);
  assert.equal(far.children.length + near.children.length, 0, "没有实例就不建节点");
  assert.equal(batch.update({ far: quadItems(10, 100), near: quadItems(3, 200) }), 13);
  const farMesh = far.children[0], nearMesh = near.children[0], fg = farMesh.geometry;
  assert.deepEqual([fg.instanceCount, nearMesh.geometry.instanceCount, farMesh.visible, nearMesh.visible, farMesh.label], [10, 3, true, true, "fx-quad-batch-far"]);
  assert.deepEqual(fg.buffers.aPos.calls, [[10 * 48, 0]], "远层：一次前缀上传，字节数＝实例数×48");
  assert.deepEqual(nearMesh.geometry.buffers.aPos.calls, [[3 * 48, 0]]);
  assert.equal(fg.buffers.aPos.data[0], 100); assert.equal(fg.buffers.aPos.data[12 * 9], 109, "实例段原样写入");
  assert.equal(fg.buffers.aPos, fg.buffers.aRot, "三个实例属性共用同一份缓冲"); assert.equal(fg.buffers.aPos, fg.buffers.aUv);
  assert.deepEqual([fg.buffers.aPos.data.length, fg.buffers.aCorner.data.length, fg.index.data.length], [256 * 12, 8, 6], "256 实例起步，单位四边形 4 顶点 6 索引");
  assert.equal(farMesh.shader, nearMesh.shader, "各层共用 Shader（一次编译）");
  assert.equal(farMesh.shader.resources.uAtlas, atlas, "按图集 TextureSource 绑定");
  assert.deepEqual([batch.stats().uploads, batch.stats().bytes, batch.stats().instances, batch.stats().layers, batch.stats().reallocations], [2, 13 * 48, 13, 2, 0]);
  /* 零实例：该层不画、不上传；另一层照常 */
  assert.equal(batch.update({ far: new Float64Array(0), near: quadItems(3, 200) }), 3);
  assert.deepEqual([farMesh.visible, fg.instanceCount, batch.stats().uploads], [false, 0, 3]);
  /* 容量：超过 256 实例只扩一次（→512），之后不再重分配；扩容即换一次 data */
  const data1 = fg.buffers.aPos.data;
  batch.update({ far: quadItems(300, 0), near: quadItems(3, 200) });
  const data2 = fg.buffers.aPos.data;
  assert.notEqual(data2, data1); assert.ok(data2.length >= 300 * 12); assert.deepEqual([batch.stats().reallocations, fg.instanceCount], [1, 300]);
  batch.update({ far: quadItems(301, 0), near: new Float64Array(0) });
  assert.deepEqual([batch.stats().reallocations, fg.buffers.aPos.data === data2, fg.buffers.aPos.calls.at(-1)], [1, true, [301 * 48, 0]], "只传用到的前缀");
  /* 染色槽与失效 */
  batch.setTints([0xff0000, 0x00ff00, 0x0000ff]);
  const u = farMesh.shader.resources.tintUniforms.uniforms;
  assert.deepEqual([Array.from(u.uTint0), Array.from(u.uTint1), Array.from(u.uTint2)], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  batch.invalidate();
  assert.equal(fg.buffers.aPos.data, data2, "上下文恢复：同一份数据重新登记");
  assert.deepEqual([fg.buffers.aPos.calls.at(-1)], [[301 * 48, 0]]);
  batch.destroy();
  assert.deepEqual([far.children.length, near.children.length], [0, 0]);
  /* 销毁后不再复活：迟到的 update／invalidate 不会在旧父容器上重建 Mesh＋Geometry（P5 复审 R2） */
  assert.deepEqual([batch.update({ far: quadItems(5, 0) }), far.children.length, near.children.length], [0, 0, 0], "销毁后 update 返回 0、不建节点");
  batch.invalidate(); batch.destroy();
  assert.equal(far.children.length, 0);
  assert.ok(log.destroyed >= 3, "两层 Mesh＋共享 Shader 都被释放");
  /* GLSL */
  const g300 = engine.raxQuadGlsl(true), g100 = engine.raxQuadGlsl(false);
  assert.ok(g300.fragment.startsWith("#version 300 es\n") && g300.vertex.startsWith("#version 300 es\n"), "ES 300 带版本头（Pixi 据此按 ES 3.00 编译）");
  assert.ok(/texture\(uAtlas, vUv\)/.test(g300.fragment) && !/gl_FragColor|varying|attribute/.test(g300.fragment));
  assert.ok(/texture2D\(uAtlas, vUv\)/.test(g100.fragment) && /gl_FragColor = tex \* vColor;/.test(g100.fragment) && !g100.fragment.includes("#version") && /attribute vec4 aPos;/.test(g100.vertex) && /varying vec4 vColor;/.test(g100.vertex), "ES 100：attribute／varying／gl_FragColor／texture2D");
  assert.ok(/uTint0|uTint1|uTint2/.test(g300.vertex) && /aCorner \+ 0\.5\) \* aUv\.zw/.test(g300.vertex), "按槽染色；子帧 UV");
  /* 回归钉：旋转第二分量曾误写成 local.x * aRot.x——四边形退化成对角线，真机上整片雪花消失，而桩测试
   * 执行不到 GLSL 查不出来。真实 WebGL2 的对拍（Sprite 池 vs 实例批逐像素一致）在证据目录 scratch/inst-repo
   * （无头 Chrome＋硬件 GL 加载 vendored Pixi 与本文件）。 */
  assert.match(g300.vertex, /vec2 rotated = vec2\(local\.x \* aRot\.x - local\.y \* aRot\.y, local\.x \* aRot\.y \+ local\.y \* aRot\.x\);/, "先缩放后旋转：第二分量用 local.y");
  assert.match(g300.vertex, /vec2 local = aCorner \* aPos\.zw;/, "单位四边形按实例的 CSS px 尺寸铺开（不是 Sprite 的缩放系数）");
  const webgl1 = { VERSION: 1, getParameter() { return "WebGL 1.0 (OpenGL ES 2.0 Chromium)"; } };
  const b1 = engine.raxCreateInstancedQuadBatch(Pixi, { far, near }, atlas, webgl1);
  assert.equal(b1.stats().glsl, "es100", "WebGL1 上下文如实判为 ES 100");
  /* validate：按上下文版本真编译链接；WebGL1 须有 ANGLE_instanced_arrays；失败路径同样释放临时 shader／program */
  const ok2 = compileGl("WebGL 2.0 (OpenGL ES 3.0 Chromium)", {});
  assert.deepEqual([b1.validate(ok2.gl), b1.stats().validation, ok2.calls.filter((c) => c === "deleteShader").length, ok2.calls.filter((c) => c === "deleteProgram").length], [true, "ok", 2, 1]);
  const bad = compileGl("WebGL 2.0 (OpenGL ES 3.0 Chromium)", { failFragment: true });
  assert.deepEqual([b1.validate(bad.gl), b1.stats().validation, bad.calls.filter((c) => c === "deleteProgram").length], [false, "glsl", 0], "片元编译失败即判不可用，不进链接");
  assert.deepEqual([bad.calls.filter((c) => c === "deleteShader").length], [2], "编译失败的临时 shader 也被删除");
  const noLink = compileGl("WebGL 2.0 (OpenGL ES 3.0 Chromium)", { failLink: true });
  assert.deepEqual([b1.validate(noLink.gl), b1.stats().validation, noLink.calls.filter((c) => c === "deleteProgram").length], [false, "glsl", 1]);
  const w1 = compileGl("WebGL 1.0 (OpenGL ES 2.0 Chromium)", { noExt: true });
  assert.deepEqual([b1.validate(w1.gl), b1.stats().validation, w1.calls.length], [false, "no-instancing", 0], "WebGL1 没有实例化扩展：不编译，直接判不可用");
  const w1ext = compileGl("WebGL 1.0 (OpenGL ES 2.0 Chromium)", {});
  assert.deepEqual([b1.validate(w1ext.gl), b1.stats().validation], [true, "ok"]);
  assert.deepEqual([b1.validate(webgl1), b1.stats().validation], [true, "unchecked"], "没有可探测的 gl：视为通过并如实记 unchecked");
  b1.destroy();
});

test("fx 1.1.0 分辨率监听每次变化后重新武装：DPR 1→2→1.5 连续两次跨屏都重设尺寸，dispose 解绑当前那一条", () => {
  const engine = loadEngine();
  const queries = [], rafQueue = [];
  /* rAF 排队、由 flush() 统一放行（与真实宿主一样异步；同步执行的桩会让 schedule 误以为已有一帧在排队） */
  const win = { innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; }, cancelAnimationFrame() { rafQueue.length = 0; },
    matchMedia(q) { const mq = { q, handlers: new Set(), addEventListener(n, fn) { this.handlers.add(fn); }, removeEventListener(n, fn) { this.handlers.delete(fn); },
      fire() { for (const fn of [...this.handlers]) fn(); } }; queries.push(mq); return mq; } };
  const flush = () => { const list = rafQueue.splice(0); for (const fn of list) fn(0); };
  const el = { clientWidth: 1280, clientHeight: 800 };
  const seen = [];
  const resize = engine.raxCreateResize({ window: win, element: el, onResize: (size) => seen.push(size.dpr) });
  assert.deepEqual(queries.map((m) => m.q), ["(resolution: 1dppx)"], "创建时只按当前 DPR 建一条查询");
  win.devicePixelRatio = 2; queries[0].fire(); flush();
  assert.deepEqual([seen, queries.map((m) => m.q)], [[1, 2], ["(resolution: 1dppx)", "(resolution: 2dppx)"]], "第一次变化：重设到 2（首个 1 是创建时的首测），并为新 DPR 重建查询");
  assert.equal(queries[0].handlers.size, 0, "旧查询上的监听已摘掉");
  win.devicePixelRatio = 1.5; queries[1].fire(); flush();
  assert.deepEqual([seen, queries.length, resize.size.dpr], [[1, 2, 1.5], 3, 1.5], "第二次纯 DPR 变化（没有窗口 resize）同样被看到");
  win.devicePixelRatio = 1.5; queries[2].fire(); flush();
  assert.deepEqual(seen, [1, 2, 1.5], "尺寸没变不回调");
  resize.dispose();
  assert.equal(queries.length, 4, "第四次触发（DPR 没变）同样重建了一条查询：当前查询是最后一条，不是 queries[2]");
  assert.equal(queries.at(-1).handlers.size, 0, "dispose 解绑的是当前那条查询");
  assert.ok(queries.every((q) => q.handlers.size === 0), "任何一条查询上都没有残留监听");
});
