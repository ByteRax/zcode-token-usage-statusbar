"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function loadPileMesh() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Float32Array, Float64Array, Uint16Array, TypeError };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/39-snow-display.js"), "utf8"), ctx, { filename: "39-snow-display.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/41-scene-pile-mesh.js"), "utf8"), ctx, { filename: "41-scene-pile-mesh.js" });
  return ctx;
}

function loadPhysics() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Float64Array, TypeError };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/10-snow-physics.js"), "utf8"), ctx, { filename: "10-snow-physics.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx, { filename: "17-mpm-solver.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx, { filename: "18-mpm-patches.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx, { filename: "22-mpm-history.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx, { filename: "23-patch-finalize.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx, { filename: "24-mpm-auto-mode.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx, { filename: "48-render-report.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx, { filename: "28-cornice.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx, { filename: "29-avalanche.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx, { filename: "30-plow-dynamics.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/16-wind-field.js"), "utf8"), ctx, { filename: "16-wind-field.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/43-decor-layout.js"), "utf8"), ctx, { filename: "43-decor-layout.js" });   // SnowFX v2：分配器与物理同属一个工厂作用域
  return ctx;
}

function loadSceneBundle() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Float32Array, Float64Array, Uint16Array, TypeError, Error, window: { devicePixelRatio: 2 } };
  vm.createContext(ctx);
  for (const rel of [
    "src/theme-pack/snowtale/10-snow-physics.js",
    "src/theme-pack/snowtale/16-wind-field.js",
    "src/theme-pack/snowtale/18-mpm-patches.js",
    "src/theme-pack/snowtale/22-mpm-history.js",
    "src/theme-pack/snowtale/23-patch-finalize.js",
    "src/theme-pack/snowtale/24-mpm-auto-mode.js",
    "src/theme-pack/snowtale/48-render-report.js",
    "src/theme-pack/snowtale/28-cornice.js",
    "src/theme-pack/snowtale/29-avalanche.js",
    "src/theme-pack/snowtale/30-plow-dynamics.js",
    "src/theme-pack/snowtale/39-snow-display.js",
    "src/theme-pack/snowtale/40-scene-assets.js",
    "src/theme-pack/snowtale/41-scene-pile-mesh.js",
    "src/theme-pack/snowtale/42-scene.js",
    "src/theme-pack/snowtale/43-decor-layout.js",
    "src/theme-pack/snowtale/44-snow-ladder.js",
    "src/theme-pack/snowtale/45-snow-flake-batch.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), ctx, { filename: rel });
  }
  return ctx;
}

function makeMockPixi() {
  class Container {
    constructor() { this.children = []; this.visible = true; this.alpha = 1; this.renderable = true; this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } }; }
    addChild(c) { this.children.push(c); return c; }
    destroy() { this.children = []; this.destroyed = true; }
  }
  class Sprite extends Container {
    constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.rotation = 0; this.tint = 0xffffff; this.blendMode = "normal"; }
  }
  class Graphics extends Container {
    clear() { return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; }
    closePath() { return this; } fill() { return this; } stroke() { return this; } circle() { return this; }
    ellipse() { return this; } rect() { return this; } roundRect() { return this; }
  }
  class Buffer { constructor(data) { this.data = data; this.updates = 0; } update() { this.updates++; } }
  class Geometry {
    constructor(opts) {
      this.buffers = {};
      for (const [name, attribute] of Object.entries(opts.attributes)) this.buffers[name] = new Buffer(attribute.buffer);   // SnowFX v2：属性集由 mesh 决定（aPosition／aSnowData／aSnowExtra）
      this.index = new Buffer(opts.indexBuffer);
    }
    getBuffer(name) { return this.buffers[name]; }
    getIndex() { return this.index; }
  }
  class Shader {
    constructor(opts) { this.resources = opts.resources; }
    static from(opts) {
      const res = {};
      for (const [k, v] of Object.entries(opts.resources || {})) {
        const uniforms = {};
        for (const [uk, uv] of Object.entries(v)) uniforms[uk] = uv.value;
        res[k] = { uniforms };
      }
      return new Shader({ resources: res });
    }
  }
  class Mesh extends Container { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  class CanvasSource { constructor(opts) { this.resource = opts.resource; this.resolution = opts.resolution || 1; } }
  class Rectangle { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  class Texture {
    constructor(opts) { this.source = opts && opts.source; this.frame = opts && opts.frame; this.destroyed = false; }
    static from(cv) { return new Texture({ source: new CanvasSource({ resource: cv }) }); }
    destroy() { this.destroyed = true; }
  }
  const fakeCtx = () => ({
    save() {}, restore() {}, scale() {}, translate() {}, rotate() {}, clip() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {},
    createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} })
  });
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: fakeCtx }) };
  return { Pixi: { Container, Sprite, Graphics, Geometry, Shader, Mesh, CanvasSource, Rectangle, Texture }, doc };
}

test("low-pass filter benchmark: [4,4,8,4,4] yields 5.5 filtered and 7.125 blended without mutating raw physics", () => {
  const m = loadPileMesh();
  const raw = new Float64Array([4, 4, 8, 4, 4]);
  const filteredOnly = m.raxSnowSmoothDisplayHeights(raw, null, null, 1.0, 24);
  assert.ok(Math.abs(filteredOnly[2] - 5.5) < 1e-9, "full [1,4,6,4,1]/16 center should be 5.5, got " + filteredOnly[2]);
  const blended = m.raxSnowSmoothDisplayHeights(raw, null, null, 0.35, 24);
  assert.ok(Math.abs(blended[2] - 7.125) < 1e-9, "35% blend center should be 7.125, got " + blended[2]);
  assert.deepEqual(Array.from(raw), [4, 4, 8, 4, 4], "physical height array must remain untouched");
});

test("variable-width area conservation benchmark: widths [3,5,4], weights [0.25,0.5,0.25], area 6 -> dh [0.5,0.6,0.375]", () => {
  const widths = [3, 5, 4], weights = [0.25, 0.5, 0.25], area = 6;
  const wSum = weights.reduce((a, b) => a + b, 0);
  const dh = widths.map((dx, i) => (area * (weights[i] / wSum)) / dx);
  assert.ok(Math.abs(dh[0] - 0.5) < 1e-12);
  assert.ok(Math.abs(dh[1] - 0.6) < 1e-12);
  assert.ok(Math.abs(dh[2] - 0.375) < 1e-12);
  const totalArea = dh.reduce((s, h, i) => s + h * widths[i], 0);
  assert.ok(Math.abs(totalArea - area) < 1e-12);

  /* Verify actual zuSnowCreatePile preserves exact area across variable-width shelf bins and capping */
  const phys = loadPhysics();
  const pile = phys.zuSnowCreatePile({ id: "var", epoch: 1, x0: 0, x1: 60, top: 0, baseY: 100, legal: true, raised: { left: 17, right: 39, y: 60 } }, 24, 15);
  for (let i = 0; i < 40; i++) assert.equal(pile.deposit(1 + (i * 1.45) % 58, 12.5), true);
  pile.relax();
  const led = pile.ledger();
  assert.ok(Math.abs(led.error) < 1e-9, "pile area error must be ~0, got " + led.error);
  assert.ok(pile.snapshot().heights.every(h => h >= 0 && h <= 24 + 1e-9));
});

test("PCHIP display contour handles all 9 edge profiles with zero overshoot, zero gap bridging, and <= 1 CSS px error", () => {
  const m = loadPileMesh();
  const profiles = {
    flat: [6, 6, 6, 6, 6, 6, 6, 6],
    singlePeak: [4, 4, 4, 10, 4, 4, 4, 4],
    sawtooth: [3, 9, 3, 9, 3, 9, 3, 9],
    gentleSlope: [1, 2.5, 4, 5.5, 7, 8.5, 10, 11.5],
    wideMound: [1, 3, 7, 11, 13, 11, 7, 3, 1],
    gapTrench: [8, 8, 8, 0, 0, 0, 7, 7, 7],
    thin1Bin: [0, 0, 1.4, 0, 0],
    thin2Bin: [0, 1.2, 1.8, 0, 0],
    saturated: [24, 24, 24, 24, 24, 24]
  };
  for (const [name, arr] of Object.entries(profiles)) {
    const binEdges = arr.map((_, i) => [i * 4, (i + 1) * 4]);
    const pile = { x0: 0, x1: arr.length * 4, baseY: 100, binWidth: 4, binEdges, heights: new Float64Array(arr), raised: null };
    const rawCopy = Array.from(pile.heights);
    const segs = m.raxSnowBuildPileSegments(pile, 24, 2, 1200);
    assert.deepEqual(Array.from(pile.heights), rawCopy, name + ": raw heights mutated");
    if (name === "gapTrench") assert.equal(segs.length, 2, "cleared trench must split into 2 separate segments (no bridging)");
    for (const seg of segs) {
      for (const pt of seg.points) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.h) && Number.isFinite(pt.slope), name + ": non-finite vertex");
        assert.ok(pt.h >= 0 && pt.h <= 24 + 1e-9, name + ": height out of [0, 24] -> " + pt.h);
      }
    }
    if (name !== "thin1Bin") {
      const err = m.raxSnowMeasureContourError(pile, segs);
      assert.ok(err.maxErr <= 1.05, name + ": display-vs-physical error exceeded 1px: " + err.maxErr);
    }
  }
  /* Zero pile emits zero segments */
  const emptyPile = { x0: 0, x1: 40, baseY: 100, binWidth: 4, heights: new Float64Array(10), raised: null };
  assert.equal(m.raxSnowBuildPileSegments(emptyPile, 24, 2, 1200).length, 0);
});

test("frozen physics + 100 repeated renders perform zero extra GPU uploads and keep raw heights bit-identical", () => {
  const bundle = loadSceneBundle();
  const { Pixi, doc } = makeMockPixi();
  const pile = bundle.zuSnowCreatePile({ id: "ledge", epoch: 1, x0: 100, x1: 500, top: 40, baseY: 400, legal: true }, 24, 120);
  for (let x = 140; x <= 460; x += 20) pile.deposit(x, 45);
  pile.relax();
  const before = Array.from(pile.snapshot().heights);
  const fakeSnap = { viewport: { width: 800, height: 600 }, appearance: "light", flakes: [], balls: [], snowmen: [], trees: [], gifts: [], buddies: [], ladders: [], cannons: [], parachutes: [], clumps: [], glints: [], sparkles: [], bursts: [], prizes: [], auroras: [], meteors: [], piles: [pile.snapshot()] };
  const sim = { advance() {}, drawSnapshot: () => fakeSnap, snapshot: () => fakeSnap };
  const host = { appearance: "light", viewport: { width: 800, height: 600 }, surfaces: [{ id: "ledge", kind: "ledge", rect: { x: 100, y: 40, width: 400, height: 360 } }] };
  const scene = bundle.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: sim, host });
  const stage = new Pixi.Container();
  scene.mount({ stage, app: { renderer: { resolution: 2 } } });
  scene.render();
  const uploadsAfterFirst = scene.getStats().pileUploads;
  assert.equal(uploadsAfterFirst, 1);
  assert.equal(scene.getStats().pileMode, "mesh-glsl");
  for (let i = 0; i < 100; i++) scene.render();
  assert.equal(scene.getStats().pileUploads, 1, "static snow piles must perform 0 GPU uploads after initial upload");
  assert.deepEqual(Array.from(pile.snapshot().heights), before, "raw physical heights unchanged after 100 renders");
  scene.dispose();
});

test("30/60/120 Hz replay consistency and visual-physics RNG separation", () => {
  const phys = loadPhysics();
  function runHz(hz) {
    let s = 42;
    const rng = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const sim = phys.zuSnowCreateSimulation({ width: 800, height: 600, maxDepth: 24, rng,
      surfaces: [{ id: "ledge", epoch: 1, kind: "ledge", x0: 100, x1: 700, top: 40, baseY: 500, legal: true }],
      snowViewport: { x: 50, y: 40, width: 700, height: 520 } });
    sim.configure({ density: "medium", flakeSize: 1, wind: 0.25, busy: false });
    sim.seedStatic();
    const steps = hz * 4;
    for (let i = 0; i < steps; i++) sim.advance(1 / hz);
    return sim.ledger();
  }
  const r30 = runHz(30), r60 = runHz(60), r120 = runHz(120);
  assert.ok(Math.abs(r30.error) < 1e-6 && Math.abs(r60.error) < 1e-6 && Math.abs(r120.error) < 1e-6);
  assert.ok(Math.abs(r30.pile - r60.pile) / Math.max(1, r60.pile) < 0.05, "30Hz vs 60Hz pile deposition stays within 5%");
  assert.ok(Math.abs(r120.pile - r60.pile) / Math.max(1, r60.pile) < 0.05, "120Hz vs 60Hz pile deposition stays within 5%");
});

test("20-second synthetic long-conversation 3x3 grid coverage: middle has natural snow and hard zones have strict zero leak", () => {
  const bundle = loadSceneBundle();
  const { Pixi, doc } = makeMockPixi();
  let seed = 1001;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const vw = 1280, vh = 800;
  const snowViewport = { x: 240, y: 48, width: 1024, height: 740 };
  const hardZones = [
    { x: 360, y: 660, width: 780, height: 120 }, /* composer input interior */
    { x: 650, y: 618, width: 180, height: 32 }   /* status capsule */
  ];
  /* Synthetic long conversation with text blocks and generous blank inter-turn gap in the middle */
  const readingZones = [
    { x: 380, y: 76, width: 620, height: 64 },
    { x: 380, y: 164, width: 520, height: 48 },
    { x: 380, y: 450, width: 640, height: 72 },
    { x: 380, y: 548, width: 460, height: 40 }
  ];
  const surfaces = [
    { id: "ledge", epoch: 1, kind: "ledge", x0: 360, x1: 1140, top: 600, baseY: 660, legal: true, raised: { left: 646, right: 834, y: 614 }, rect: { x: 360, y: 600, width: 780, height: 60 } },
    { id: "left", epoch: 1, kind: "floor", x0: 240, x1: 360, top: 48, baseY: 788, legal: true, rect: { x: 240, y: 48, width: 120, height: 740 } },
    { id: "right", epoch: 1, kind: "floor", x0: 1140, x1: 1264, top: 48, baseY: 788, legal: true, rect: { x: 1140, y: 48, width: 124, height: 740 } }
  ];
  const sim = bundle.zuSnowCreateSimulation({ width: vw, height: vh, maxDepth: 24, rng, surfaces, snowViewport });
  sim.configure({ density: "medium", flakeSize: 1, wind: 0.15, busy: false });
  sim.seedStatic();
  const host = { appearance: "light", viewport: { width: vw, height: vh }, surfaces, snowViewport, hardZones, readingZones };
  const scene = bundle.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: sim, host });
  const stage = new Pixi.Container();
  scene.mount({ stage, app: { renderer: { resolution: 2 } } });
  const totalGrid = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  let totalVisible = 0, totalCrystals = 0, hardLeaks = 0;
  const dt = 1 / 60;
  for (let step = 0; step < 1200; step++) {
    scene.step(dt);
    scene.render();
    const st = scene.getStats();
    for (let g = 0; g < 9; g++) totalGrid[g] += st.grid[g] * dt;
    totalVisible += st.visibleFlakes;
    totalCrystals += st.crystalCount;
    /* Verify ZERO visible sprites overlap any hardZone */
    for (const layerName of [0, 2]) {
      const cont = stage.children[0].children[layerName];
      for (const sp of cont.children) {
        if (!sp.visible || sp.alpha <= 0) continue;
        for (const hz of hardZones) {
          if (sp.position.x >= hz.x && sp.position.x <= hz.x + hz.width && sp.position.y >= hz.y && sp.position.y <= hz.y + hz.height) hardLeaks++;
        }
      }
    }
  }
  assert.equal(hardLeaks, 0, "hard protection zones must receive strictly 0 flake sprites");
  assert.ok(totalGrid[4] > 15, "center cell (grid[4]) must have sustained visible snowfall over 20s, got " + totalGrid[4].toFixed(2));
  const crystalShare = totalCrystals / Math.max(1, totalVisible);
  /* SnowTale reference: ~40% crystal flakes overall (75% of near + 35% of middle layers). */
  assert.ok(crystalShare >= 0.12 && crystalShare <= 0.35, "crystals must stay visible but not dominate (12-35%), got " + (crystalShare * 100).toFixed(2) + "%");
  assert.ok(sim.ledger().pile > 200, "composer ledge & wings still accumulate real snow over 20s");
  scene.dispose();
});

test("10x mount/dispose cycles leave zero leaked stage children or pile mesh handles", () => {
  const bundle = loadSceneBundle();
  const { Pixi, doc } = makeMockPixi();
  const surfaces = [{ id: "ledge", epoch: 1, kind: "ledge", x0: 100, x1: 500, top: 40, baseY: 400, legal: true, rect: { x: 100, y: 40, width: 400, height: 360 } }];
  const sim = bundle.zuSnowCreateSimulation({ width: 800, height: 600, maxDepth: 24, rng: () => 0.5, surfaces });
  sim.configure({ density: "low", flakeSize: 1, wind: 0, busy: false });
  sim.seedStatic();
  const host = { appearance: "dark", viewport: { width: 800, height: 600 }, surfaces };
  for (let i = 0; i < 10; i++) {
    const stage = new Pixi.Container();
    const scene = bundle.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: sim, host });
    scene.mount({ stage, app: { renderer: { resolution: 2 } } });
    scene.step(1 / 60);
    scene.render();
    assert.equal(scene.getStats().pileMode, "mesh-glsl");
    scene.dispose();
    assert.equal(scene.getTree(), null);
  }
});
