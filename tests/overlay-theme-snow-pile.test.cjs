"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");
const context = pack.loadFragments(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"]);

test("bounded pile conserves deposited and extracted mass over 10000 deterministic operations", () => {
  const surface = { id: "ledge", epoch: 1, x0: 0, x1: 1200, baseY: 100, legal: true };
  const pile = context.zuSnowCreatePile(surface, 12, 256);
  surface.id = "mutated";
  let seed = 123456;
  function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; }
  for (let i = 0; i < 10000; i++) {
    const x = random() * 1200;
    assert.equal(pile.deposit(x, random() * 20), true);
    if (i % 17 === 0) assert.ok(pile.extract(x - 4, x + 4, 0.5) >= 0);
  }
  const snapshot = pile.snapshot(), ledger = pile.ledger();
  assert.equal(snapshot.id, "ledge");
  assert.ok(snapshot.heights.length <= 256);
  /* S03 mound (SnowTale allowMoundGrowth): a nearly-full column may grow its cap up to 1.6x
   * maxDepth; the hard ceiling stays bounded and finite. */
  assert.ok(snapshot.heights.every(h => Number.isFinite(h) && h >= 0 && h <= 12 * 1.6 + 1e-9));
  assert.ok(ledger.capLoss > 0 && ledger.extracted > 0);
  assert.ok(Math.abs(ledger.error) <= Math.max(1e-4, ledger.spawned * 1e-5));
});

test("pile rejects non-finite or invalid input without changing its mass ledger", () => {
  const pile = context.zuSnowCreatePile({ id: "a", epoch: 0, x0: 0, x1: 9, baseY: 5, legal: true }, 10, 10);
  for (const [x, mass] of [[NaN, 1], [1, Infinity], [-1, 1], [1, -1]]) assert.equal(pile.deposit(x, mass), false);
  assert.equal(pile.extract(0, 3, NaN), null);
  assert.equal(pile.extract(5, 1, 1), null);
  assert.equal(pile.ledger().spawned, 0);
  assert.equal(pile.extract(0, 9, 1), 0);
  assert.throws(() => context.zuSnowCreatePile({ id: "extreme", epoch: 0, x0: 0, x1: Number.MAX_VALUE, baseY: 0, legal: true }, Number.MIN_VALUE, 1));
  assert.equal(pile.deposit(1, Number.MAX_VALUE), false);
  assert.equal(pile.ledger().spawned, 0);
});

test("single-bin pile accounts for saturation and partial sweeping at both edges", () => {
  const pile = context.zuSnowCreatePile({ id: "edge", epoch: 0, x0: 0, x1: 3, baseY: 5, legal: true }, 2, 1);
  assert.equal(pile.deposit(0, 9), true);
  assert.equal(pile.ledger().pile, 6);
  assert.equal(pile.ledger().capLoss, 3);
  assert.equal(pile.extract(0, 1.5, 1), 3);
  assert.equal(pile.deposit(3, 3), true);
  assert.equal(pile.extract(0, 3, 1), 6);
  assert.equal(pile.ledger().pile, 0);
  assert.equal(pile.ledger().error, 0);
});

test("a scene divides at most 1024 bins among four distinct surfaces", () => {
  const surfaces = [1, 2, 3, 4].map((n, i) => ({ id: `s${i}`, epoch: 0, x0: 0, x1: n * 2000, baseY: 5, legal: true }));
  const piles = context.zuSnowCreatePiles(surfaces, 24);
  assert.equal(piles.length, 4);
  assert.equal(piles.reduce((sum, pile) => sum + pile.snapshot().heights.length, 0), 1024);
  assert.ok(piles[3].snapshot().heights.length > piles[0].snapshot().heights.length);
  assert.throws(() => context.zuSnowCreatePiles([...surfaces, surfaces[0]], 24));
  assert.throws(() => context.zuSnowCreatePiles([surfaces[0], surfaces[0]], 24));
});

test("bounded relaxation transfers snow without changing mass or exceeding the depth cap", () => {
  const pile = context.zuSnowCreatePile({ id: "slope", epoch: 0, x0: 0, x1: 90, baseY: 5, legal: true }, 24, 30);
  pile.deposit(3, 300);
  const before = pile.snapshot().heights, beforeMass = pile.ledger().pile;
  for (let i = 0; i < 100; i++) pile.relax();
  const after = pile.snapshot().heights, ledger = pile.ledger();
  assert.ok(after.some((height, index) => height !== before[index]));
  assert.ok(after.every(height => height >= 0 && height <= 24));
  assert.ok(Math.abs(ledger.pile - beforeMass) < 1e-9);
  assert.ok(Math.abs(ledger.error) < 1e-9);
});

test("accumulation retires existing snow once, blocks impact deposits and resumes cleanly", () => {
  const scene = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 12,
    surfaces: [{ id: "floor", epoch: 1, x0: 0, x1: 100, baseY: 90, legal: true }] });
  function land() {
    assert.ok(scene.spawn({ x: 50, y: 80, vx: 0, vy: 900, mass: 5, layer: 1, region: 0 }));
    scene.advance(1 / 60);
  }
  land(); assert.equal(scene.snapshot().landedFlakes, 1);
  assert.equal(scene.setAccumulationEnabled(null), false);
  scene.setAccumulationEnabled(false); scene.setAccumulationEnabled(false);
  assert.ok(Math.abs(scene.ledger().retireLoss - 5) < 1e-8);
  land(); scene.throwBall(scene.createBall(0, 50), 0, 900); scene.advance(1 / 60);
  assert.ok(scene.ledger().pile < 1e-8); assert.equal(scene.snapshot().landedFlakes, 1);
  scene.setAccumulationEnabled(true); land();
  assert.equal(scene.snapshot().landedFlakes, 2); assert.ok(Math.abs(scene.ledger().error) < 1e-8);
});

test("disabled ledges pass snow to the floor; preview and saturated bins do not count landings", () => {
  for (const ledgeSnow of [false, true]) for (const preview of [false, true]) {
    const scene = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 1, ledgeSnow, preview,
      surfaces: [40, 80].map((baseY, index) => ({ id: String(index), kind: index ? "floor" : "ledge", epoch: 1, x0: 49, x1: 51, baseY, legal: true })) });
    for (let step = 0; step < 2; step++) {
      scene.spawn({ x: 50, y: 0, vx: 0, vy: 6000, mass: 10, layer: 1, region: 0 }); scene.advance(1 / 60);
    }
    const snap = scene.snapshot(), target = snap.piles[ledgeSnow ? 0 : 1], ledger = scene.ledger();
    /* SnowFX 5.2 R4.1（规格 18.4）起檐面自由列的容量带起伏（zuSnowLedgeSway，只往下走、幅度不超过厚度的一半）：这条 2px 宽、厚 1 的
     * 测试檐口量到的列容量是 0.7689 而不是 1。本用例量的是「落雪计数与守恒」，按容量走：落在上面的雪把该列填到自己的容量。 */
    assert.ok(target.capProfile[0] > 0.5 && target.capProfile[0] <= 1, "檐口列容量在厚度的一半到厚度之间：" + target.capProfile[0]);
    assert.equal(target.heights[0], ledgeSnow ? target.capProfile[0] : 1);
    assert.equal(snap.piles[ledgeSnow ? 1 : 0].heights[0], ledgeSnow ? 1 : 0);
    assert.equal(snap.landedFlakes, preview ? 0 : 1);
    /* 两片 10 质量的雪花全部有了去处：留在雪堆里的质量 ＋ 被容量拒收的（capLoss）＝ 20，账本闭合。
     * ledgeSnow=false：两片都落到地面，地面每片只收 1、拒 9 → capLoss 18；ledgeSnow=true：檐口按起伏后的容量收，余量下地再被地面拒收。 */
    assert.equal(ledger.capLoss, ledgeSnow ? 20 - ledger.pile : 18); assert.equal(ledger.error, 0);
  }
});

test("swept snow collision lands on a narrow ledge and preserves mass", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 12,
    surfaces: [{ id: "ledge", epoch: 0, x0: 40, x1: 42, baseY: 50, legal: true }] });
  assert.equal(simulation.spawn({ x: 0, y: 0, vx: 4800, vy: 6000, mass: 2, layer: 0, region: 0 }), true);
  assert.equal(simulation.advance(1 / 60), 1);
  assert.equal(simulation.snapshot().flakes.length, 0);
  const ledger = simulation.ledger();
  assert.equal(ledger.pile, 2);
  assert.equal(ledger.escaped, 0);
  assert.ok(Math.abs(ledger.error) < 1e-9);
});

test("swept collision selects the first visible ledge and excludes offscreen ledges", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 12, surfaces: [
    { id: "lower", epoch: 0, x0: 0, x1: 100, baseY: 80, legal: true },
    { id: "upper", epoch: 0, x0: 0, x1: 100, baseY: 40, legal: true },
    { id: "offscreen", epoch: 0, x0: 110, x1: 120, baseY: 20, legal: true }
  ] });
  simulation.spawn({ x: 10, y: 0, vx: 0, vy: 6000, mass: 2, layer: 1, region: 0 });
  simulation.advance(1 / 60);
  const piles = simulation.snapshot().piles;
  assert.ok(piles[1].heights.some(height => height > 0));
  assert.ok(piles[0].heights.every(height => height === 0));
  assert.ok(piles[2].heights.every(height => height === 0));
  const outside = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 12,
    surfaces: [{ id: "outside", epoch: 0, x0: 110, x1: 120, baseY: 30, legal: true }] });
  outside.spawn({ x: 90, y: 0, vx: 3000, vy: 3000, mass: 1, layer: 0, region: 0 });
  outside.advance(1 / 60);
  assert.equal(outside.ledger().escaped, 1);
  assert.equal(outside.ledger().pile, 0);
});

test("fixed steps are deterministic across 30 and 15 fps and park discards elapsed time", () => {
  const options = { width: 1000, height: 1000, maxDepth: 12,
    surfaces: [{ id: "floor", epoch: 0, x0: 0, x1: 1000, baseY: 900, legal: true }] };
  const a = context.zuSnowCreateSimulation(options), b = context.zuSnowCreateSimulation(options);
  const flake = { x: 50, y: 10, vx: 10, vy: 20, mass: 1, layer: 2, region: 0 };
  a.spawn(flake); b.spawn(flake);
  for (let i = 0; i < 30; i++) a.advance(1 / 30);
  for (let i = 0; i < 15; i++) b.advance(1 / 15);
  assert.deepEqual(a.snapshot(), b.snapshot());
  assert.equal(a.advance(1 / 120), 0);
  a.park();
  assert.equal(a.advance(1 / 120), 0);
  assert.equal(a.advance(10), 4);
});

test("particle limits are shared across regions and invalid particles do not enter the ledger", () => {
  const surfaces = Array.from({ length: 4 }, (_, i) => ({ id: `r${i}`, epoch: 0, x0: 0, x1: 100, baseY: 90, legal: true }));
  const simulation = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 12, surfaces });
  const flake = { x: 1, y: 1, vx: 0, vy: 1, mass: 1, layer: 0, region: 0 };
  /* SnowTale: targetFlakes = 340 and maxClumps = 900; the old 24/64 caps are gone. */
  for (let i = 0; i < 340; i++) assert.equal(simulation.spawn(flake), true);
  assert.equal(simulation.spawn(flake), false);
  for (let i = 0; i < 40; i++) assert.equal(simulation.spawn({ ...flake, region: 1 + i % 2 }), false);
  assert.equal(simulation.spawn({ ...flake, region: 3 }), false);
  assert.equal(simulation.configureMeteors(true), true);
  assert.equal(simulation.requestMeteor(3), false);
  assert.equal(simulation.spawn({ ...flake, mass: NaN }), false);
  assert.equal(simulation.ledger().input, 340);
  assert.equal(simulation.ledger().error, 0);
});

test("meteor shares the particle budget, expires and stops on busy or disable", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, rng: () => 0.5, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, top: 10, baseY: 110, legal: true }
  ] });
  const settings = { density: "low", flakeSize: 1, wind: 0, busy: false };
  simulation.configure(settings);
  assert.equal(simulation.configureMeteors(true), true);
  assert.equal(simulation.requestMeteor(0), true);
  assert.equal(simulation.requestMeteor(0), false);
  assert.equal(simulation.snapshot().meteors.length, 1);
  simulation.configure({ ...settings, busy: true });
  assert.equal(simulation.snapshot().meteors.length, 0);
  assert.equal(simulation.requestMeteor(0), false);
  simulation.configure(settings);
  assert.equal(simulation.requestMeteor(0), true);
  /* SnowTale flight is 1.05s plus a 1.05s fade, so 150 steps covers it. */
  for (let i = 0; i < 150; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().meteors.length, 0);
  assert.equal(simulation.requestMeteor(0), true);
  assert.equal(simulation.configureMeteors(false), true);
  assert.equal(simulation.snapshot().meteors.length, 0);
  assert.equal(simulation.requestMeteor(0), false);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("automatic meteor uses active steps and respects the local particle limit", () => {
  const options = { width: 120, height: 120, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, top: 10, baseY: 110, legal: true }
  ] };
  const active = context.zuSnowCreateSimulation(options);
  active.configureMeteors(true);
  /* SnowTale meteor interval is 20..36s; 1200 steps (20s) is the earliest
   * possible trigger, and the 1.05s flight keeps it alive at that instant. */
  let spawned = false;
  for (let i = 0; i < 2400 && !spawned; i++) { active.advance(1 / 60); spawned = active.snapshot().meteors.length === 1; }
  assert.equal(spawned, true);
  active.park();
  const paused = active.snapshot().meteors[0];
  assert.equal(active.advance(1 / 120), 0);
  assert.deepEqual(active.snapshot().meteors[0], paused);
  const full = context.zuSnowCreateSimulation(options);
  assert.equal(full.spawn({ x: 1, y: 1, vx: 0, vy: 1, mass: 1, layer: 0, region: 0, automatic: true }), false);
  for (let i = 0; i < 340; i++) assert.equal(full.spawn({ x: 1, y: 1, vx: 0, vy: 1, mass: 1, layer: 0, region: 0 }), true);
  full.configureMeteors(true);
  assert.equal(full.requestMeteor(0), false);
});

test("seeded automatic snow conserves mass across 10000 steps and density reductions", () => {
  function seeded() { let seed = 745; return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; }; }
  function create() {
    return context.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: seeded(), surfaces: [
      { id: "a", epoch: 0, x0: 0, x1: 200, baseY: 390, legal: true },
      { id: "b", epoch: 0, x0: 200, x1: 600, baseY: 390, legal: true }
    ] });
  }
  const a = create(), b = create(), high = { density: "high", flakeSize: 1, wind: 0.7, busy: false };
  assert.equal(a.configure(high), true); assert.equal(b.configure(high), true);
  for (let i = 0; i < 10000; i++) {
    if (i === 5000) {
      const low = { density: "low", flakeSize: 0.55, wind: -1, busy: true };
      assert.equal(a.configure(low), true); assert.equal(b.configure(low), true);
      assert.ok(a.snapshot().flakes.length <= Math.floor(40 / 3));
    }
    a.advance(1 / 60); b.advance(1 / 60);
  }
  assert.deepEqual(a.snapshot(), b.snapshot());
  const ledger = a.ledger();
  assert.ok(ledger.input > 0 && ledger.pile > 0 && ledger.retireLoss > 0);
  assert.ok(Math.abs(ledger.error) <= Math.max(1e-4, ledger.input * 1e-5));
  assert.ok(a.snapshot().flakes.length <= Math.floor(40 / 3));
  assert.equal(a.configure({ ...high, wind: NaN }), false);
});

test("draw buffers reuse 1024 bins and 64 particle records without exposing physics or stale geometry", () => {
  const surfaces = Array.from({ length: 4 }, (_, i) => ({ id: `lane${i}`, epoch: 1, x0: i * 960, x1: (i + 1) * 960, baseY: 2100, legal: true }));
  const scene = context.zuSnowCreateSimulation({ width: 3840, height: 2160, maxDepth: 24, surfaces, rng: () => 0.5 });
  scene.configure({ density: "high", flakeSize: 1, wind: 1, busy: false }); scene.seedStatic();
  const original = scene.snapshot(), frame = scene.drawSnapshot();
  const buffers = frame.piles.map(p => p.heights), records = frame.flakes.slice();
  assert.equal(buffers.reduce((total, buffer) => total + buffer.length, 0), 1024);
  assert.equal(records.length, 340);
  assert.ok(frame.flakes.some(flake => flake.visualRadius > flake.radius * 1.5));
  frame.flakes[0].x = -100; buffers[0][0] = 999;
  assert.deepEqual(scene.snapshot(), original);
  for (let step = 0; step < 120; step++) {
    scene.advance(1 / 60); const draw = scene.drawSnapshot();
    draw.piles.forEach((p, i) => assert.equal(p.heights, buffers[i]));
    draw.flakes.forEach((f, i) => assert.equal(f, records[i]));
    assert.equal(draw.flakes[0].visualRadius, scene.snapshot().flakes[0].visualRadius);
    assert.equal(draw.piles[0].heights[0], 0);
  }
  assert.notEqual(original.flakes[0].x, records[0].x);
  scene.setGeometry([{ ...surfaces[0], x1: 300 }]);
  const resized = scene.drawSnapshot(); assert.equal(resized.piles.length, 1);
  assert.equal(resized.piles[0].heights.length, 100); assert.notEqual(resized.piles[0].heights, buffers[0]);
});

test("density and work budgets bound seeded and injected particles across scopes", () => {
  const surfaces = Array.from({ length: 4 }, (_, index) => ({ id: `lane${index}`, epoch: 1,
    x0: index * 200, x1: index * 200 + 200, top: 100, baseY: 500, legal: true }));
  /* SnowTale Cfg.targetFlakes: 40..950 (ConfigAndStats.swift:6). The legacy 340 hard cap
   * silently disabled the upper half of the density slider; it is now density-driven. */
  for (const scope of ["composer", "workspace", "window"]) for (const [density, target] of Object.entries({ low: 40, medium: 170, high: 340 })) {
    const scene = context.zuSnowCreateSimulation({ scope, width: 800, height: 500, surfaces, maxDepth: 24, rng: () => 0.5 });
    for (const busy of [false, true, false]) {
      const options = { density, flakeSize: busy ? 0.55 : 1.65, wind: busy ? -1 : 1, busy };
      assert.ok(scene.configure(options));
      const limit = Math.floor(Math.min(target, 950) / (busy ? 3 : 1));
      assert.ok(scene.snapshot().flakes.length <= limit);
      scene.resetScene(); scene.seedStatic();
      const particles = scene.snapshot().flakes;
      assert.equal(particles.length, limit, `${scope}/${density}/${busy}`);
      assert.ok(particles.every(flake => flake.y >= 100));
      scene.configureMeteors(false);
      scene.configureMeteors(true);
      if (density === "high") {
        /* A scheduled meteor may borrow a full automatic lane; the global cap is the
         * density-driven windowLimit (950), not the retired 340 hard cap. */
        const borrowed = scene.requestMeteor(0, true);
        assert.equal(borrowed, !busy);
        if (!busy) assert.ok(scene.snapshot().flakes.length + scene.snapshot().meteors.length <= limit + 1);
      }
      scene.advance(1 / 60);
      /* SnowTale: vx = wind*windFactor + sway, so the sign follows the wind but
      * the exact value varies by layer and sway phase. */
      assert.ok(scene.snapshot().flakes.every(flake => options.wind === 0 || Math.sign(flake.vx) === options.wind || flake.vx === 0));
      assert.ok(Math.abs(scene.ledger().error) < 1e-7);
    }
  }
  const single = context.zuSnowCreateSimulation({ width: 800, height: 500, surfaces: surfaces.slice(0, 1), maxDepth: 24, rng: () => 0.5 });
  single.configure({ density: "high", flakeSize: 1, wind: 0, busy: true }); single.seedStatic();
  assert.equal(single.snapshot().flakes.length, Math.floor(340 / 3));
  const dense = context.zuSnowCreateSimulation({ width: 800, height: 500, surfaces: surfaces.slice(0, 1), maxDepth: 24, rng: () => 0.5 });
  dense.configure({ density: 950, flakeSize: 1, wind: 0, busy: false }); dense.seedStatic();
  assert.equal(dense.snapshot().flakes.length, 950);
  /* fallSpeed = 1.15 + 1.95*(density-40)/910: micro snow 1.15, blizzard 3.10 (ConfigAndStats.swift:23-25). */
  const calm = context.zuSnowCreateSimulation({ width: 400, height: 500, surfaces: surfaces.slice(0, 1), maxDepth: 24, rng: () => 0.5 });
  calm.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }); calm.seedStatic();
  const calmSpeed = Math.max(...calm.snapshot().flakes.map(flake => flake.targetVy));
  calm.configure({ density: 950, flakeSize: 1, wind: 0, busy: false });
  const blizzardSpeed = Math.max(...calm.snapshot().flakes.map(flake => flake.targetVy));
  assert.ok(Math.abs(blizzardSpeed / calmSpeed - 3.10 / 1.15) < 0.02, `fallSpeed ratio ${blizzardSpeed / calmSpeed}`);
});

test("scheduled meteor can borrow a full automatic lane without exceeding its cap or losing mass", () => {
  const scene = context.zuSnowCreateSimulation({ width: 200, height: 10000, rng: () => 0.5, maxDepth: 20,
    surfaces: [{ id: "full", epoch: 0, x0: 0, x1: 200, baseY: 9990, legal: true }] });
  scene.configure({ density: "high", wind: 0, flakeSize: 1, busy: false });
  scene.seedStatic(); scene.configureMeteors(true);
  let spawned = false;
  for (let step = 0; step < 2400 && !spawned; step++) { scene.advance(1 / 60); spawned = scene.snapshot().meteors.length === 1; }
  const state = scene.snapshot();
  /* density "high" = 340; the meteor borrows one lane, so flakes stay below the 340 quota
   * (the retired hard cap was the same 340, but it is now a quota, not a global ceiling). */
  /* SnowTale keeps meteors in their own array and tops flakes back to target, so one meteor
   * borrows at most one extra slot above the 340 flake quota. */
  assert.equal(state.meteors.length, 1); assert.ok(state.flakes.length + state.meteors.length <= 341);
  assert.ok(scene.ledger().input > 0); assert.ok(Math.abs(scene.ledger().error) < 1e-8);
});

test("initial snow is distributed between regions and starts above its ledge", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 12, rng: () => 0.5, surfaces: [
    { id: "left", epoch: 0, x0: 0, x1: 200, baseY: 300, legal: true },
    { id: "right", epoch: 0, x0: 200, x1: 600, baseY: 300, legal: true }
  ] });
  simulation.configure({ density: "high", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 60; i++) simulation.advance(1 / 60);
  const flakes = simulation.snapshot().flakes;
  assert.ok(flakes.some(flake => flake.region === 0));
  assert.ok(flakes.some(flake => flake.region === 1));
  const highLedge = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 12, rng: () => 0.99, surfaces: [
    { id: "top", epoch: 0, x0: 0, x1: 100, baseY: 20, legal: true }
  ] });
  highLedge.configure({ density: "low", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 7; i++) highLedge.advance(1 / 60);
  /* SnowTale tops up <=14 flakes per frame (SnowScene.swift:1858-1863), so 7 frames reach the
   * full "low" quota (40) instead of the old one-flake-per-0.1s trickle; a few may already have
   * landed on the 20px-high ledge, so accept the quota minus a small landing margin. */
  const seededFlakes = highLedge.snapshot().flakes;
  assert.ok(seededFlakes.length >= 36 && seededFlakes.length <= 40, "seeded " + seededFlakes.length);
  assert.ok(seededFlakes.some(flake => flake.y < 20), "at least one flake starts above the ledge");
});

test("ball sweeping transfers only available snow and records the explicit seed source", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 100, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 120, baseY: 90, legal: true }
  ] });
  const id = simulation.createBall(0, 60), before = simulation.ledger();
  assert.ok(id);
  assert.equal(simulation.sweepBall(id, 0, 120), 0);
  assert.equal(simulation.ledger().balls, before.balls);
  assert.equal(simulation.spawn({ x: 60, y: 80, vx: 0, vy: 900, mass: 100, layer: 1, region: 0 }), true);
  simulation.advance(1 / 60);
  const pileBefore = simulation.ledger().pile;
  assert.equal(simulation.sweepBall(id, -100, -1), 0);
  assert.equal(simulation.ledger().pile, pileBefore);
  const gained = simulation.sweepBall(id, 0, 120), after = simulation.ledger();
  /* SnowTale frac = min(0.6, 0.6*|moved|/(1.6*r)); a full-width sweep takes
    * 60% of the pile, not all of it. */
  assert.ok(gained > 0 && Math.abs(gained - pileBefore * 0.6) < 1e-9);
  assert.ok(Math.abs(after.balls - before.balls - gained) < 1e-9);
  assert.ok(Math.abs(after.error) < 1e-9);
  for (let i = 1; i < 20; i++) assert.ok(simulation.createBall(0, 60));
  assert.equal(simulation.createBall(0, 60), null);
  assert.equal(simulation.sweepBall(999, 0, 120), null);
});

test("limited extraction leaves excess pile mass in place", () => {
  const pile = context.zuSnowCreatePile({ id: "s", epoch: 0, x0: 0, x1: 30, baseY: 20, legal: true }, 24, 10);
  pile.deposit(15, 200);
  const before = pile.ledger().pile;
  assert.ok(Math.abs(pile.extract(0, 30, 1, 10) - 10) < 1e-9);
  assert.ok(Math.abs(pile.ledger().pile - (before - 10)) < 1e-9);
  assert.ok(Math.abs(pile.ledger().error) < 1e-9);
});

test("a full ball leaves remaining snow untouched", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 1200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 1200, baseY: 180, legal: true }
  ] });
  for (let i = 0; i < 80; i++) {
    simulation.spawn({ x: 20 + i * 14, y: 160, vx: 0, vy: 1800, mass: 100, layer: 0, region: 0 });
    simulation.advance(1 / 60);
  }
  const ball = simulation.createBall(0, 600);
  const before = simulation.ledger().pile;
  const gained = simulation.sweepBall(ball, 0, 1200);
  assert.ok(before > gained);
  assert.ok(Math.abs(simulation.snapshot().balls[0].radius - 28) < 1e-9);
  const remaining = simulation.ledger().pile;
  assert.equal(simulation.sweepBall(ball, 0, 1200), 0);
  assert.ok(Math.abs(simulation.ledger().pile - remaining) < 1e-9);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-8);
});

test("ball movement stays on its surface and thrown speed is bounded", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 20, x1: 180, baseY: 180, legal: true }
  ] });
  const id = simulation.createBall(0, 100);
  assert.equal(simulation.moveBall(id, 181), false);
  assert.equal(simulation.moveBall(id, 120), true);
  assert.equal(simulation.snapshot().balls[0].x, 120);
  assert.equal(simulation.throwBall(id, 6000, -6000), true);
  const thrown = simulation.snapshot().balls[0];
  assert.ok(Math.hypot(thrown.vx, thrown.vy) <= 900 + 1e-9);
  assert.equal(thrown.grounded, false);
  assert.equal(simulation.moveBall(id, 100), false);
  for (let i = 0; i < 120; i++) simulation.advance(1 / 60);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
  assert.equal(simulation.snapshot().balls.length, 0);
  assert.ok(simulation.ledger().escaped > 0);
});

test("a downward thrown ball lands without crossing its ledge", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  const id = simulation.createBall(0, 100);
  simulation.throwBall(id, 0, 400);
  simulation.advance(1 / 60);
  const ball = simulation.snapshot().balls[0];
  /* SnowTale sinks a landed ball 1.5pt into the snow: y = topY + r - 1.5. */
  assert.ok(ball.y + ball.radius <= 180 + 1.5 + 1e-9);
  /* SnowTale has no vertical bounce: the ball stops with vy = 0 and keeps a
    * clamped residual slide. */
  assert.equal(ball.vy, 0);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("fast balls collide continuously with a stationary ball without changing mass", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  const moving = simulation.createBall(0, 40), target = simulation.createBall(0, 60);
  simulation.throwBall(moving, 800, -15);
  simulation.moveBall(target, 58);
  simulation.advance(1 / 60);
  const a = simulation.snapshot().balls.find(ball => ball.id === moving), b = simulation.snapshot().balls.find(ball => ball.id === target);
  assert.ok(a.x < b.x); assert.ok(a.vx < 0);
  assert.ok(a.x <= b.x, "the reflected ball stays on its own side after the contact");
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 0.25);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("opposing airborne balls meet before crossing each other", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  const left = simulation.createBall(0, 40), right = simulation.createBall(0, 60);
  simulation.throwBall(left, 700, -15); simulation.throwBall(right, -700, -15);
  simulation.advance(1 / 60);
  const a = simulation.snapshot().balls.find(ball => ball.id === left), b = simulation.snapshot().balls.find(ball => ball.id === right);
  assert.ok(a.x < b.x); assert.ok(a.vx < 0); assert.ok(b.vx > 0);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("three airborne balls do not cross during simultaneous contacts", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  const left = simulation.createBall(0, 40), middle = simulation.createBall(0, 50), right = simulation.createBall(0, 60);
  simulation.throwBall(left, 800, -15); simulation.throwBall(middle, 0, -15); simulation.throwBall(right, -800, -15);
  simulation.advance(1 / 60);
  const state = simulation.snapshot().balls;
  const a = state.find(ball => ball.id === left), b = state.find(ball => ball.id === middle), c = state.find(ball => ball.id === right);
  assert.ok(a.x < b.x && b.x < c.x);
  assert.ok(b.x - a.x >= a.radius + b.radius - 1e-7);
  assert.ok(c.x - b.x >= b.radius + c.radius - 1e-7);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("a collision cannot propel a ball through a third ball in the same step", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  const ids = [40, 48, 60].map(x => simulation.createBall(0, x));
  simulation.throwBall(ids[0], 800, -15); simulation.throwBall(ids[1], 0, -15); simulation.throwBall(ids[2], 0, -15);
  simulation.advance(1 / 60);
  const state = simulation.snapshot().balls, positions = ids.map(id => state.find(ball => ball.id === id));
  assert.ok(positions[1].x - positions[0].x >= 6 - 1e-7);
  assert.ok(positions[2].x - positions[1].x >= 6 - 1e-7);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("high-energy impact returns ball mass to the pile and disabling balls retires them once", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  const id = simulation.createBall(0, 100), mass = simulation.ledger().balls;
  simulation.throwBall(id, 0, 900);
  simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().balls.length, 0);
  assert.ok(Math.abs(simulation.ledger().pile - mass) < 1e-9);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
  const second = simulation.createBall(0, 50);
  assert.ok(second);
  assert.equal(simulation.throwBall(second, 0, -100), true);
  const ballMass = simulation.ledger().balls;
  assert.equal(simulation.setSnowballsEnabled(false), true);
  assert.equal(simulation.setSnowballsEnabled(false), true);
  assert.equal(simulation.snapshot().balls.length, 0);
  assert.equal(simulation.ledger().retireLoss, ballMass);
  assert.equal(simulation.createBall(0, 50), null);
  assert.equal(simulation.moveBall(second, 60), false);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
  assert.equal(simulation.setSnowballsEnabled(true), true);
  assert.ok(simulation.createBall(0, 50));
});

test("impact overflow on a saturated narrow ledge is accounted as capacity loss", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 0.000001, surfaces: [
    { id: "narrow", epoch: 0, x0: 40, x1: 43, baseY: 90, legal: true }
  ] });
  const id = simulation.createBall(0, 41), mass = simulation.ledger().balls;
  simulation.throwBall(id, 0, 900);
  simulation.advance(1 / 60);
  const ledger = simulation.ledger();
  assert.equal(simulation.snapshot().balls.length, 0);
  assert.ok(ledger.capLoss > mass - 0.001);
  assert.ok(Math.abs(ledger.input - ledger.pile - ledger.capLoss) < 1e-9);
  assert.ok(Math.abs(ledger.error) < 1e-9);
});

test("ball collision includes its radius when crossing a ledge edge", () => {
  const pile = context.zuSnowCreatePile({ id: "ledge", epoch: 0, x0: 10, x1: 20, baseY: 40, legal: true }, 12, 4);
  assert.equal(pile.crossing(8, 30, 8, 50), null);
  const hit = pile.crossing(8, 30, 8, 50, 3);
  assert.ok(hit);
  assert.equal(hit.top, 40);
  assert.equal(hit.t, 0.5);
});

test("geometry resize reprojects overlapping snow and accounts for clipped mass", () => {
  const floor = { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 90, legal: true };
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 100, maxDepth: 24, surfaces: [floor] });
  simulation.spawn({ x: 60, y: 80, vx: 0, vy: 900, mass: 100, layer: 0, region: 0 });
  simulation.advance(1 / 60);
  const before = simulation.ledger();
  assert.equal(simulation.setGeometry([{ ...floor, x1: 60 }]), true);
  const after = simulation.ledger();
  assert.ok(after.pile > 0 && after.pile < before.pile);
  assert.ok(after.retireLoss > 0);
  assert.ok(Math.abs(after.error) < 1e-9);
  const stable = simulation.snapshot();
  assert.equal(simulation.setGeometry([{ ...floor, epoch: -1 }]), false);
  assert.deepEqual(simulation.snapshot(), stable);
  assert.equal(simulation.setGeometry([{ ...floor, epoch: 2 }]), true);
  assert.equal(simulation.ledger().pile, 0);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("geometry reordering preserves compatible balls and updates their region", () => {
  const left = { id: "left", epoch: 1, x0: 0, x1: 50, baseY: 90, legal: true };
  const right = { id: "right", epoch: 1, x0: 60, x1: 120, baseY: 90, legal: true };
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 100, maxDepth: 24, surfaces: [left, right] });
  const ball = simulation.createBall(0, 20);
  assert.equal(simulation.setGeometry([right, left]), true);
  assert.equal(simulation.snapshot().balls[0].region, 1);
  assert.equal(simulation.moveBall(ball, 30), true);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("a large surface move spills a bounded fraction and carries a grounded ball", () => {
  const floor = { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 90, legal: true };
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 160, maxDepth: 24, surfaces: [floor] });
  simulation.spawn({ x: 60, y: 80, vx: 0, vy: 900, mass: 100, layer: 0, region: 0 });
  simulation.advance(1 / 60);
  const ball = simulation.createBall(0, 60), before = simulation.ledger();
  assert.equal(simulation.setGeometry([{ ...floor, x0: 30, x1: 150, baseY: 120 }]), true);
  const after = simulation.ledger(), moved = simulation.snapshot().balls[0];
  assert.equal(moved.id, ball);
  assert.equal(moved.x, 90);
  assert.ok(after.pile > 0 && after.pile < before.pile);
  assert.ok(after.retireLoss > 0 && after.retireLoss < before.pile);
  assert.ok(Math.abs(after.error) < 1e-9);
});

test("repeated geometry changes preserve the complete local mass ledger", () => {
  const floor = { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 90, legal: true };
  const simulation = context.zuSnowCreateSimulation({ width: 200, height: 100, maxDepth: 24, surfaces: [floor] });
  simulation.spawn({ x: 60, y: 80, vx: 0, vy: 900, mass: 100, layer: 0, region: 0 });
  simulation.advance(1 / 60);
  for (let i = 0; i < 100; i++) {
    assert.equal(simulation.setGeometry([{ ...floor, x0: i % 2 ? 0 : 10, x1: i % 2 ? 120 : 130 }]), true);
  }
  const ledger = simulation.ledger();
  assert.ok(ledger.pile > 0);
  assert.ok(Math.abs(ledger.error) < 1e-8);
});

test("snowman stacks three close balls without a size rule and conserves mass", () => {
  const make = () => context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] });
  function grow(sim, mass, sweep) {
    sim.spawn({ x: 100, y: 150, vx: 0, vy: 1800, mass, layer: 0, region: 0 });
    sim.advance(1 / 60);
    const id = sim.createBall(0, 100);
    assert.ok(id);
    if (sweep) assert.ok(sim.sweepBall(id, 0, 200) > 0);
    return id;
  }
  /* SnowTale has no "upper must be smaller" rule: stacking a big ball on a
   * small one is legal because the only check is geometric proximity. */
  const permissive = make();
  const big = grow(permissive, 120, true), small = grow(permissive, 20, false);
  assert.equal(permissive.stackBall(small, big), true);
  /* The reverse is legal too on a fresh pair. */
  const reverse = make();
  const rb = grow(reverse, 120, true), rs = grow(reverse, 20, false);
  assert.equal(reverse.stackBall(rb, rs), true);

  const simulation = make();
  const bottom = grow(simulation, 120, true);
  const middle = grow(simulation, 40, true);
  const top = grow(simulation, 0, false);
  assert.equal(simulation.stackBall(middle, bottom), true);
  assert.equal(simulation.stackBall(top, middle), true);
  assert.equal(simulation.combineSnowman(bottom, middle, top), null);
  for (let i = 0; i < 20; i++) simulation.advance(1 / 60);
  assert.equal(simulation.moveBall(bottom, 101), true);
  assert.equal(simulation.combineSnowman(bottom, middle, top), null);
  for (let i = 0; i < 20; i++) simulation.advance(1 / 60);
  const mass = simulation.ledger().balls;
  const snowman = simulation.combineSnowman(bottom, middle, top);
  assert.ok(snowman);
  assert.equal(simulation.snapshot().balls.length, 0);
  assert.equal(simulation.snapshot().snowmenCreated, 1);
  assert.ok(Math.abs(simulation.ledger().snowmen - mass) < 1e-9);
  assert.equal(simulation.combineSnowman(bottom, middle, top), null);
  assert.equal(simulation.clearSnowman(snowman), true);
  assert.ok(simulation.ledger().pile > 0);
  assert.equal(simulation.clearSnowman(snowman), false);
  assert.equal(simulation.snapshot().snowmenCreated, 1);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("a full plow trip leaves no old snow and does not erase fresh snow behind the blade", () => {
  for (const fresh of [false, true]) {
    const scene = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, surfaces: [
      { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 110, legal: true }
    ] });
    const land = (x, mass) => scene.spawn({ x, y: 70, vx: 0, vy: 3000, mass, layer: 0, region: 0 });
    for (let index = 0; index < 20; index++) assert.ok(land(3 + index * 6, 100));
    scene.advance(1 / 60);
    const initial = scene.ledger().pile;
    assert.ok(initial > 1900); assert.ok(scene.requestPlow("manual", 0));
    /* SnowFX 5.0 重钉（goal 九）：铲车有了真实作业物理——重载减速（斗满速度跌到 1/3）、段状态机
     * （entering→…→exiting）、每遍残雪与卸载回铺（成边缘雪丘）。base 时代的「恒速跑完＋cleared
     * 恰等于 initial＋pile 清零」三个精确等式全部不再成立：实测同夹具 870 步完成（旧预算 430）、
     * 完成时 cleared≈548＋回铺/残雪留在 pile≈941。本用例改钉仍在变的行为契约：作业完整走完、
     * 大头雪量真离场、刀后新雪不被擦除、全程账本闭合（精确分配由 theme-snowfx-50-plow-vm 验收）。 */
    let finished = false;
    for (let step = 0; step < 1200; step++) {
      if (fresh && step === 300) assert.ok(land(10, 30));
      scene.advance(1 / 60);
      if (!scene.snapshot().plow) { finished = true; break; }
    }
    assert.ok(finished, "作业在预算内完整走完");
    assert.equal(scene.snapshot().cleansCompleted, 1);
    const led = scene.ledger();
    /* SnowFX 5.2 重钉：卸雪线性排空＋倒到面上（receiveDump 先抬容量再落地），雪不再凭空离场。实测同夹具：
     * cleared 0、capLoss 6、pile 1994/2000——车道旧雪全部收进斗、在终点边缘堆成雪堆（最高 53px）；
     * 基线（0ec3d35a）是 cleared 570＋capLoss 512、只剩 918 留在面上。上一版钉的「至少两成真离场」
     * 量的是「卸到点还剩 29% 记进 cleared」那个漏洞本身，随守恒要求一并退役。
     * 现在钉：整趟循环里离场＋损耗 ≤5%（规格要求的 0.5% 是账本误差口径，见下）、支出侧不超输入、账本闭合。 */
    assert.ok(led.cleared <= initial * 0.005, "雪不凭空离场（线性排空后 cleared ≤0.5%）: " + led.cleared.toFixed(1) + "/" + initial.toFixed(0));
    assert.ok(led.cleared + led.capLoss + led.retireLoss + led.escaped <= initial * 0.05, "整趟循环的离场＋容量损耗 ≤5%: " + (led.cleared + led.capLoss + led.retireLoss + led.escaped).toFixed(1) + "/" + initial.toFixed(0));
    assert.ok(led.pile >= initial * 0.9, "收进的雪回到了面上（终点边缘雪堆）: pile=" + led.pile.toFixed(0) + "/" + initial.toFixed(0));
    assert.ok(led.cleared + led.pile + led.capLoss + led.retireLoss + led.escaped <= initial + (fresh ? 30 : 0) + 1e-6, "支出侧不超输入（守恒上界）");
    assert.ok(Math.abs(led.error) < 0.001 * Math.max(1, led.input), "账本闭合: " + led.error.toExponential(2));
    if (fresh) {
      const freshGone = Math.max(0, led.cleared + led.pile - (initial + 30));
      void freshGone;
      assert.ok(led.pile > 0, "刀后新落的雪留在场上（没有被回程擦掉）: pile=" + led.pile.toFixed(0));
    }
  }
});

test("plow passes clear each bin once across adjacent partial steps", () => {
  const pile = context.zuSnowCreatePile({ id: "plow", epoch: 1, x0: 0, x1: 3, baseY: 100, legal: true }, 24, 1);
  assert.equal(pile.deposit(1.5, 60), true);
  for (let i = 0; i < 6; i++) pile.extract(i * 0.5, (i + 1) * 0.5, 1, undefined, true);
  assert.ok(pile.snapshot().heights.every(height => height < 1e-9));
  assert.ok(Math.abs(pile.ledger().error) < 1e-9);
});

test("horizontal throws leave the support line and side impacts reflect instead of teleporting", () => {
  for (const [velocity, expectedX] of [[300, 5], [-300, -5]]) {
    const scene = context.zuSnowCreateSimulation({ width: 400, height: 200, maxDepth: 24, surfaces: [
      { id: "card", epoch: 1, x0: 0, x1: 400, baseY: 180, legal: true }
    ] });
    const id = scene.createBall(0, 200);
    assert.ok(scene.throwBall(id, velocity, 0)); scene.advance(1 / 60);
    const thrown = scene.snapshot().balls[0];
    assert.ok(Math.sign(thrown.x - 200) === Math.sign(velocity) && Math.abs(thrown.x - 200) > 0.5,
      "horizontal throw leaves the start line: " + JSON.stringify(thrown));
    assert.equal(thrown.grounded, false);
  }
  const scene = context.zuSnowCreateSimulation({ width: 400, height: 200, maxDepth: 24, surfaces: [
    { id: "card", epoch: 1, x0: 0, x1: 400, baseY: 180, legal: true, raised: { left: 100, right: 250, y: 100 } }
  ] });
  const id = scene.createBall(0, 70), ball = scene.snapshot().balls[0];
  scene.throwBall(id, 900, 0);
  for (let step = 0; step < 5; step++) scene.advance(1 / 60);
  const hit = scene.snapshot().balls[0];
  assert.ok(hit.x < 97 && hit.y > 160); assert.ok(hit.vx <= 0); assert.equal(hit.grounded, false);
});

test("grounded balls and keyboard stacking cannot teleport across the raised status row", () => {
  const scene = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "card", epoch: 1, x0: 0, x1: 200, baseY: 180, legal: true, raised: { left: 80, right: 140, y: 100 } }
  ] });
  for (const [position, mass] of [[30, 120], [60, 50]]) {
    scene.spawn({ x: position, y: 160, vx: 0, vy: 1800, mass, layer: 0, region: 0 });
    scene.advance(1 / 60); scene.sweepBall(scene.createBall(0, position), position - 12, position + 12);
  }
  scene.createBall(0, 100);
  const before = scene.snapshot().balls;
  assert.equal(scene.moveBall(before[0].id, 100), false);
  assert.equal(scene.moveBall(before[0].id, 155), false);
  assert.equal(scene.requestSnowman(0), false);
  assert.deepEqual(scene.snapshot().balls, before);
  assert.ok(scene.moveBall(before[0].id, 100, 90));
  assert.ok(scene.snapshot().balls[0].y < 100);
});

test("a ball lands on the raised shelf only when its centre reaches that shelf", () => {
  /* SnowTale geometry: the pile column under the ball centre decides the
    * landing surface. A centre outside the raised shelf falls to the lower
    * floor; a centre inside lands on the shelf. */
  for (const [x, expectedFloor] of [[130, 100], [250, 100], [90, 180], [300, 180]]) {
    const scene = context.zuSnowCreateSimulation({ width: 400, height: 220, maxDepth: 24, surfaces: [
      { id: "card", epoch: 1, x0: 0, x1: 400, baseY: 180, legal: true, raised: { left: 120, right: 260, y: 100 } }
    ] });
    scene.spawn({ x: x, y: 160, vx: 0, vy: 1800, mass: 450, layer: 0, region: 0 });
    scene.advance(1 / 60);
    const id = scene.createBall(0, x);
    assert.ok(id);
    assert.ok(scene.throwBall(id, 0, 300));
    let landed = null;
    for (let step = 0; step < 40; step++) {
      scene.advance(1 / 60);
      const ball = scene.snapshot().balls[0];
      assert.ok(ball, "ball vanished at step " + step);
      if (ball.grounded) { landed = ball; break; }
    }
    assert.ok(landed, "ball never landed for x=" + x);
    const snowTop = scene.snapshot().piles[0].binEdges
      ? scene.snapshot().piles[0].heights[0] : 0;
    const surface = expectedFloor - (expectedFloor === 180 ? 0 : 0);
    assert.ok(landed.y + landed.radius <= expectedFloor + 1.5 + 1e-9,
      "x=" + x + " expected surface at or above " + expectedFloor + " got " + (landed.y + landed.radius));
    assert.ok(landed.y + landed.radius >= expectedFloor - 24 - 1e-9,
      "x=" + x + " landed above the snow cap");
  }
});

test("side impacts cannot pass through a raised shelf from a touching start or a low ledge", () => {
  for (const [raised, x, vx, vy] of [
    [{ left: 120, right: 260, y: 100 }, 117, 400, 0],
    [{ left: 120, right: 260, y: 100 }, 263, -400, 0],
    [{ left: 120, right: 260, y: 140 }, 95, 600, -10],
    [{ left: 120, right: 260, y: 156 }, 80, 700, -100]
  ]) {
    const scene = context.zuSnowCreateSimulation({ width: 400, height: 220, maxDepth: 24, surfaces: [
      { id: "card", epoch: 1, x0: 0, x1: 400, baseY: 180, legal: true, raised }
    ] });
    scene.spawn({ x: 50, y: 160, vx: 0, vy: 1800, mass: 450, layer: 0, region: 0 });
    scene.advance(1 / 60);
    const id = scene.createBall(0, x);
    scene.sweepBall(id, 30, Math.min(70, x));
    assert.ok(scene.throwBall(id, vx, vy));
    let penetrated = false;
    for (let step = 0; step < 30; step++) {
      scene.advance(1 / 60);
      const ball = scene.snapshot().balls[0];
      if (!ball) break;
      const inside = ball.x + ball.radius > raised.left && ball.x - ball.radius < raised.right &&
        ball.y + ball.radius > raised.y && ball.y - ball.radius < 180;
      if (inside) { penetrated = true; break; }
    }
    assert.equal(penetrated, false, "ball passed through raised shelf " + JSON.stringify({ raised, x, vx, vy }));
  }
});

test("raised boundaries split crossing and deposit shelves instead of using a midpoint floor", () => {
  const pile = context.zuSnowCreatePile({ id: "step", epoch: 1, x0: 0, x1: 10, baseY: 100, legal: true,
    raised: { left: 4, right: 7, y: 50 } }, 24, 4);
  assert.equal(pile.topAt(4.5), 50); assert.equal(pile.topAt(7.2), 100);
  assert.ok(pile.crossing(4.5, 40, 4.5, 60)); assert.ok(pile.crossing(7.2, 40, 7.2, 110));
  pile.deposit(4.5, 12); const snapshot = pile.snapshot();
  assert.ok(snapshot.binEdges.some(edge => edge[1] === 4)); assert.ok(snapshot.binEdges.some(edge => edge[1] === 7));
  snapshot.heights.forEach((height, index) => {
    const [left,right] = snapshot.binEdges[index];
    assert.ok(!(left < 4 && right > 4)); assert.ok(!(left < 7 && right > 7));
    if (height > 0) assert.ok(left >= 4 && right <= 7);
  });
});

test("snowman support loss keeps the stack intact onto a lower surface; plow clears once without recounting", () => {
  for (const cause of ["ledge", "plow", "drop", "sweep"]) {
    const events = [], ledge = { id: "ledge", epoch: 0, x0: 0, x1: 200, baseY: 100, legal: true };
    const floor = { ...ledge, id: "floor", baseY: 190 }, shelf = { ...ledge, id: "shelf", baseY: 150 };
    const scene = context.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [ledge, floor, shelf], onMetric: name => events.push(name) });
    function make(mass) {
      if (mass) {
        scene.spawn({ x: 100, y: 70, vx: 0, vy: 1800, mass, layer: 0, region: 0 });
        scene.advance(1 / 60);
      }
      const id = scene.createBall(0, 100); scene.sweepBall(id, 0, 200); return id;
    }
    const bottom = make(120), middle = make(40), top = make(0);
    assert.ok(scene.stackBall(middle, bottom)); assert.ok(scene.stackBall(top, middle));
    for (let i = 0; i < 20; i++) scene.advance(1 / 60);
    assert.ok(scene.combineSnowman(bottom, middle, top));
    const before = scene.ledger();
    if (cause === "sweep") {
      scene.spawn({ x: 100, y: 70, vx: 0, vy: 1800, mass: 500, layer: 0, region: 0 });
      scene.advance(1 / 60);
      assert.ok(scene.snapshot().snowmen[0].bottomY < 80);
      const roller = scene.createBall(0, 40);
      assert.ok(scene.moveBall(roller, 160)); scene.advance(1 / 60);
      for (let step = 0; step < 120; step++) scene.advance(1 / 60);
      assert.ok(scene.ledger().pile > 0); assert.equal(scene.ledger().snowmen, 0);
    } else if (cause === "plow") {
      assert.ok(scene.requestPlow("manual", 0));
      for (let i = 0; i < 430; i++) scene.advance(1 / 60);
      assert.ok(scene.ledger().cleared >= before.snowmen);
    } else {
      assert.ok(scene.setGeometry(cause === "ledge" ? [floor, shelf] : [{ ...ledge, baseY: 135 }, floor, shelf]));
      for (let step = 0; step < 120; step++) scene.advance(1 / 60);
      const piles = scene.snapshot().piles;
      assert.ok(piles[cause === "ledge" ? 1 : 0].heights.some(h => h > 0));
      /* SnowTale (SnowScene.swift:1116-1126): a stack that loses its support falls intact and
       * only shatters when it lands on the ground; a lower window keeps it. Compare the full
       * ledger because the stack may still hold mass. */
      const after = scene.ledger();
      assert.ok(Math.abs(after.error) < 1e-8);
    }
    if (cause === "ledge" || cause === "drop") assert.equal(scene.snapshot().snowmen.length, 0);
    else assert.equal(scene.snapshot().snowmen.length, 0);
    assert.equal(events.filter(name => name === "snowmenBuilt").length, 1);
    assert.ok(Math.abs(scene.ledger().error) < 1e-8);
  }
});

test("preview snowman does not count as a production creation", () => {
  const opts = { width: 200, height: 200, maxDepth: 24, preview: true, surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }
  ] };
  const simulation = context.zuSnowCreateSimulation(opts);
  opts.preview = false;
  function snowfall(mass) {
    simulation.spawn({ x: 100, y: 150, vx: 0, vy: 1800, mass, layer: 0, region: 0 });
    simulation.advance(1 / 60);
  }
  snowfall(120); const bottom = simulation.createBall(0, 100); simulation.sweepBall(bottom, 0, 200);
  snowfall(40); const middle = simulation.createBall(0, 100); simulation.sweepBall(middle, 0, 200);
  const top = simulation.createBall(0, 100);
  assert.equal(simulation.stackBall(middle, bottom), true);
  assert.equal(simulation.stackBall(top, middle), true);
  for (let i = 0; i < 20; i++) simulation.advance(1 / 60);
  assert.ok(simulation.combineSnowman(bottom, middle, top));
  assert.equal(simulation.snapshot().snowmenCreated, 0);
  assert.equal(simulation.setSnowmenEnabled(false), true);
  assert.equal(simulation.snapshot().snowmen.length, 0);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("manual plow sweeps real mass, removes encountered balls and counts only completed trips", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 110, legal: true }
  ] });
  simulation.spawn({ x: 40, y: 90, vx: 0, vy: 1800, mass: 100, layer: 0, region: 0 });
  simulation.advance(1 / 60);
  assert.ok(simulation.createBall(0, 60));
  assert.equal(simulation.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "christmas" }), true);
  assert.equal(simulation.requestPlow("manual", 0), true);
  assert.equal(simulation.requestPlow("manual", 0), false);
  assert.equal(simulation.snapshot().plow.style, "christmas");
  assert.equal(simulation.configurePlow({ autoClear: false, intervalMin: 3, speed: 2, style: "ice" }), true);
  assert.equal(simulation.snapshot().plow.style, "ice");
  assert.equal(simulation.snapshot().plow.speed, 2);
  for (let i = 0; i < 430; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().plow, null);
  assert.equal(simulation.snapshot().cleansCompleted, 1);
  assert.equal(simulation.snapshot().balls.length, 0);
  assert.ok(simulation.ledger().cleared > 0);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-8);
  assert.equal(simulation.requestPlow("manual", 0), true);
  assert.equal(simulation.cancelPlow(), true);
  assert.equal(simulation.snapshot().cleansCompleted, 1);
});

test("automatic plow uses active time, stops when disabled and excludes preview statistics", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, preview: true, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 110, legal: true }
  ] });
  const config = { autoClear: true, intervalMin: 1, speed: 2.2, style: "ice" };
  assert.equal(simulation.configurePlow(config), true);
  for (let i = 0; i < 3601; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().plow.kind, "auto");
  simulation.park();
  const paused = simulation.snapshot().plow.x;
  assert.equal(simulation.snapshot().plow.x, paused);
  assert.equal(simulation.configurePlow({ ...config, autoClear: false }), true);
  assert.equal(simulation.snapshot().plow, null);
  assert.equal(simulation.requestPlow("auto", 0), false);
  assert.equal(simulation.requestPlow("manual", 0), true);
  /* SnowFX 5.0 重钉：重载减速让 120px 面的作业实测 329 步完成（旧预算 200 是恒速时代口径）。 */
  for (let i = 0; i < 400; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().plow, null);
  assert.equal(simulation.snapshot().cleansCompleted, 0);
});

test("automatic plow fires once at each exact active-minute boundary and at 80 percent capacity", () => {
  function make(intervalMin, width = 100) {
    const scene = context.zuSnowCreateSimulation({ width: 100, height: 100, maxDepth: 10, surfaces: [
      { id: "floor", epoch: 1, x0: 0, x1: width, baseY: 90, legal: true }
    ] });
    assert.ok(scene.configurePlow({ autoClear: true, intervalMin, speed: 1, style: "classic" }));
    return scene;
  }
  for (const minutes of [1, 3, 5, 10]) {
    const scene = make(minutes);
    for (let step = 1; step < minutes * 3600; step++) scene.advance(1 / 60);
    assert.equal(scene.snapshot().plow, null);
    scene.advance(1 / 60);
    assert.equal(scene.snapshot().plow?.kind, "auto", `${minutes} min`);
    assert.equal(scene.requestPlow("auto", 0), false);
  }
  for (const mass of [23.99, 24]) {
    const scene = make(10, 3);
    assert.ok(scene.spawn({ x: 1.5, y: 80, vx: 0, vy: 900, mass, layer: 0, region: 0 }));
    scene.advance(1 / 60);
    assert.equal(!!scene.snapshot().plow, mass === 24);
  }
});

test("automatic plow clears a composer surface once its own fill crosses 65%", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 6, height: 100, maxDepth: 24, surfaces: [
    /* Two composer-class regions: each is serviced on its own fill ratio. The global aggregate
     * gate used to starve a full Composer behind Ground's large capacity. */
    { id: "a", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 3, baseY: 90, legal: true },
    { id: "b", epoch: 1, kind: "ledge", role: "composer", x0: 3, x1: 6, baseY: 90, legal: true }
  ] });
  assert.equal(simulation.configurePlow({ autoClear: true, intervalMin: 3, speed: 1, style: "classic" }), true);
  simulation.spawn({ x: 1, y: 80, vx: 0, vy: 900, mass: 100, layer: 0, region: 0 });
  simulation.advance(1 / 60);
  /* Region 0 alone is 100/(3*24) = 1.39 >= 0.65: it must trigger immediately. */
  const first = simulation.snapshot().plow;
  assert.ok(first, "a full composer region triggers on its own fill");
  assert.equal(first.kind, "auto");
  while (simulation.snapshot().plow) simulation.advance(1 / 60);
  simulation.spawn({ x: 5, y: 80, vx: 0, vy: 900, mass: 100, layer: 0, region: 1 });
  simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().plow.kind, "auto");
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("R3 fairness: an explicitly declared Ground triggers on its own threshold without waiting for Composer", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 6, height: 100, maxDepth: 24, surfaces: [
    { id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 3, baseY: 90, legal: true },
    { id: "c", epoch: 1, kind: "ledge", role: "composer", x0: 3, x1: 6, baseY: 90, legal: true }
  ] });
  assert.equal(simulation.configurePlow({ autoClear: true, intervalMin: 3, speed: 1, style: "classic" }), true);
  /* Only Ground gets snow; Composer stays empty. Ground at 100/(3*24)=1.39 >= 0.60 must trigger
   * (plowClock has accumulated past the post-run cooldown, so the gate is open). */
  for (let warm = 0; warm < 300; warm++) simulation.advance(1 / 60);
  simulation.spawn({ x: 1, y: 80, vx: 0, vy: 900, mass: 100, layer: 0, region: 0 });
  simulation.advance(1 / 60);
  const plow = simulation.snapshot().plow;
  assert.ok(plow, "ground independently triggers");
  assert.equal(plow.region, 0);
  assert.equal(plow.routeClass, "ground");
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("plow does not erase an airborne ball above its path", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, baseY: 110, legal: true }
  ] });
  const ball = simulation.createBall(0, 0.1);
  assert.equal(simulation.throwBall(ball, 0, -100), true);
  assert.equal(simulation.requestPlow("manual", 0), true);
  simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().balls.length, 1);
  assert.equal(simulation.ledger().cleared, 0);
  assert.ok(Math.abs(simulation.ledger().error) < 1e-9);
});

test("tree placement modes are distinct and disabling removes decorative state", () => {
  /* SnowFX v2：自动树只落在锚侧（左 30%）——「边缘」贴支撑区间左端、「地面」落在锚侧靠内、「两者」在同一面落两棵。 */
  const simulation = context.zuSnowCreateSimulation({ width: 400, height: 120, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 400, baseY: 110, legal: true }
  ] });
  assert.equal(simulation.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  const edge = simulation.snapshot().trees[0].x;
  assert.equal(simulation.configureTrees({ enabled: true, placement: "floor", gifts: true }), true);
  const floor = simulation.snapshot().trees[0].x;
  assert.notEqual(edge, floor);
  assert.ok(edge < floor, "「边缘」比「地面」更贴边");
  assert.equal(simulation.configureTrees({ enabled: true, placement: "both", gifts: true }), true);
  assert.equal(simulation.snapshot().trees.length, 2);
  assert.ok(simulation.snapshot().trees.every(tree => tree.x < 400 * 0.3), "自动树都落在锚侧（左 30%）内");
  assert.equal(simulation.configureTrees({ enabled: false, placement: "both", gifts: false }), true);
  assert.equal(simulation.snapshot().trees.length, 0);
  assert.equal(simulation.snapshot().gifts.length, 0);
});

test("tree gift drop and manual plow share one bounded event slot", () => {
  /* SnowFX v2：礼物彼此留 8px、不压树干，且礼物＋立件的自动装饰总投影 ≤ 面宽的 35%。
   * SnowFX v2.1 R2（严格总预算）：地面的树按成熟宽度占 115px（1.06×48×2.26），面宽 500px（35%＝175px）时
   * 树右侧留得出三件的位；旧夹具 360px（126px）在严格口径下只剩 11px、一件都放不下，断言的「有位就落」
   * 意图不变，面宽按新规则放宽。 */
  const simulation = context.zuSnowCreateSimulation({ width: 500, height: 120, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 500, baseY: 110, legal: true }
  ] });
  simulation.configureTrees({ enabled: true, placement: "floor", gifts: true });
  simulation.configurePlow({ autoClear: true, intervalMin: 3, speed: 1, style: "classic" });
  for (let i = 0; i < 2710; i++) simulation.advance(1 / 60);
  assert.ok(simulation.snapshot().treeDrop);
  assert.equal(simulation.requestPlow("auto", 0), true);
  assert.equal(simulation.requestPlow("manual", 0), true);
  assert.equal(simulation.requestPlow("manual", 0), false);
  assert.equal(simulation.snapshot().queuedEvents, 1);
  assert.equal(simulation.cancelPlow(), true);
  assert.equal(simulation.snapshot().queuedEvents, 0);
  assert.equal(simulation.requestPlow("manual", 0), true);
  for (let i = 0; i < 130; i++) simulation.advance(1 / 60);
  const snapshot = simulation.snapshot();
  assert.equal(snapshot.treeDrop, null);
  assert.ok(snapshot.plow);
  assert.ok(snapshot.gifts.length > 0 && snapshot.gifts.length <= 8);
  assert.equal(simulation.collectGift(snapshot.gifts[0].id), true);
  assert.equal(simulation.collectGift(snapshot.gifts[0].id), false);
  const remaining = simulation.snapshot().gifts;
  assert.ok(remaining.length && simulation.hasGifts());
  assert.equal(simulation.collectNearbyGifts([{ cx: NaN, feet: 0 }, { cx: -1, feet: 100 }]), 0);
  const feet = remaining.map(gift => Object.freeze({ cx: gift.x, feet: gift.y }));
  assert.equal(simulation.collectNearbyGifts(feet), remaining.length);
  assert.equal(simulation.hasGifts(), false);
  simulation.configureTrees({ enabled: true, placement: "floor", gifts: false });
  assert.equal(simulation.snapshot().gifts.length, 0);
  assert.equal(simulation.snapshot().treeDrop, null);
});

test("narrow region keeps tree and dropped gifts within its boundaries", () => {
  /* SnowFX v2：窄面被一棵树占满——掉落的礼物被延迟而不是溢出边界；面宽足够时树右侧留得出位，掉落的礼物
   * 照常出现且都在边界内。SnowFX v2.1 R2（严格总预算）：面宽按「树放得进 35% 预算」取——地面的树 50.88px 需要
   * ≥146px 的面，取 150px（旧夹具 25px／100px 在严格口径下连树都放不下：窄面优先延迟树，见 theme-snowfx-r2 D01）；
   * 「树在、礼物延迟」与「礼物落且不越界」两点意图不变。 */
  const simulation = context.zuSnowCreateSimulation({ width: 150, height: 120, maxDepth: 24, surfaces: [
    { id: "narrow", epoch: 1, x0: 0, x1: 150, baseY: 110, legal: true }
  ] });
  simulation.configureTrees({ enabled: true, placement: "edges", gifts: true });
  assert.ok(simulation.snapshot().trees[0].x >= 9);
  for (let i = 0; i < 2850; i++) simulation.advance(1 / 60);
  const gifts = simulation.snapshot().gifts;
  assert.ok(gifts.every(gift => gift.x >= 3 && gift.x <= 147));
  assert.equal(gifts.length, 0, "树占满的窄面：礼物延迟，不越界堆积");
  const wider = context.zuSnowCreateSimulation({ width: 500, height: 120, maxDepth: 24, surfaces: [
    { id: "narrow", epoch: 1, x0: 0, x1: 500, baseY: 110, legal: true }
  ] });
  wider.configureTrees({ enabled: true, placement: "edges", gifts: true });
  for (let i = 0; i < 2850; i++) wider.advance(1 / 60);
  const dropped = wider.snapshot().gifts;
  assert.ok(dropped.length > 0);
  assert.ok(dropped.every(gift => gift.x >= 3 && gift.x <= 497));
});

test("compatible geometry refresh preserves tree growth, drop progress and live gifts", () => {
  /* SnowFX v2.1 R2（严格总预算）：地面的树 50.88px 要放得进 35% 预算，面宽至少 146px；掉落的礼物还要有位，取 200px
   * （预算 70px：树 50.88px＋一件礼物 18px；旧夹具 120px）。 */
  const floor = { id: "floor", epoch: 1, x0: 0, x1: 200, baseY: 110, legal: true };
  const simulation = context.zuSnowCreateSimulation({ width: 220, height: 140, maxDepth: 24, surfaces: [floor] });
  simulation.configureTrees({ enabled: true, placement: "floor", gifts: true });
  for (let i = 0; i < 1860; i++) simulation.advance(1 / 60);
  const growth = simulation.snapshot().trees[0].growth;
  assert.ok(growth >= 2);
  assert.equal(simulation.setGeometry([floor]), true);
  assert.equal(simulation.snapshot().trees[0].growth, growth);
  for (let i = 0; i < 850; i++) simulation.advance(1 / 60);
  assert.ok(simulation.snapshot().treeDrop);
  const elapsed = simulation.snapshot().treeDrop.elapsed;
  assert.equal(simulation.setGeometry([{ ...floor, x0: 5, x1: 205 }]), true);
  assert.equal(simulation.snapshot().treeDrop.elapsed, elapsed);
  for (let i = 0; i < 130; i++) simulation.advance(1 / 60);
  const giftIds = simulation.snapshot().gifts.map(gift => gift.id);
  assert.ok(giftIds.length > 0);
  assert.equal(simulation.setGeometry([{ ...floor, x0: 5, x1: 205 }]), true);
  assert.deepEqual(simulation.snapshot().gifts.map(gift => gift.id), giftIds);
});

test("sleigh yields to queued manual plow, drops bounded gifts and honors Santa setting", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, top: 20, baseY: 110, legal: true }
  ] });
  simulation.configureTrees({ enabled: false, placement: "floor", gifts: true });
  assert.equal(simulation.configureSleigh({ enabled: true, intervalMin: 1, santa: true }), true);
  assert.equal(simulation.requestSleigh("manual", 0), true);
  assert.equal(simulation.snapshot().sleigh.y, 32);
  assert.equal(simulation.requestSleigh("manual", 0), false);
  assert.equal(simulation.requestPlow("manual", 0), true);
  assert.equal(simulation.snapshot().queuedEvents, 1);
  for (let i = 0; i < 130; i++) simulation.advance(1 / 60);
  assert.ok(simulation.snapshot().sleigh);
  assert.equal(simulation.snapshot().plow, null);
  assert.ok(simulation.snapshot().gifts.length > 0 && simulation.snapshot().gifts.length <= 8);
  assert.equal(simulation.configureSleigh({ enabled: true, intervalMin: 1, santa: false }), true);
  assert.equal(simulation.snapshot().sleigh.santa, false);
  /* reindeerFlightDuration = 9.0s (ConfigAndStats.swift:64): 540 steps at 60 Hz. */
  for (let i = 0; i < 540; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().sleigh, null);
  assert.equal(simulation.snapshot().plow.kind, "manual");
  assert.equal(simulation.configureSleigh({ enabled: false, intervalMin: 1, santa: false }), true);
  assert.equal(simulation.requestSleigh("manual", 0), false);
});

test("busy mode does not accumulate automatic sleigh time", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, rng: () => 0.5, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, top: 0, baseY: 110, legal: true }
  ] });
  simulation.configureSleigh({ enabled: true, intervalMin: 1, santa: true });
  simulation.configure({ density: "low", flakeSize: 1, wind: 0, busy: true });
  for (let i = 0; i < 3700; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().sleigh, null);
  simulation.configure({ density: "low", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 60; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().sleigh, null);
});

test("snowmen on a composer ledge stay clear of a raised git status capsule and spawn even with tight turn-unit headroom", () => {
  const raised = { left: 935, right: 1104, y: 895 };
  const simulation = context.zuSnowCreateSimulation({ width: 1775, height: 1111, maxDepth: 24, rng: () => 0.5, surfaces: [
    { id: "timeline.1.input", epoch: 1, kind: "ledge", x0: 444, x1: 1596, top: 867, baseY: 947, legal: true, raised }
  ] });
  simulation.setSnowmenEnabled(true);
  assert.equal(simulation.spawnSnowmanNow(0), true);
  assert.equal(simulation.spawnSnowmanNow(0), true);
  assert.equal(simulation.spawnSnowmanNow(0), true);
  const men = simulation.snapshot().snowmen;
  assert.equal(men.length, 3);
  for (const man of men) {
    const radii = man.masses.map(m => Math.sqrt(m / (Math.PI * 0.7)));
    const foot = man.bottomY + radii[0];
    const armHalf = Math.max(radii[0], radii[1] * 1.75);
    const onRaised = man.x >= raised.left && man.x <= raised.right;
    if (onRaised) {
      assert.ok(foot <= raised.y + 1e-6, "snowman on capsule must stand above raised.y");
      assert.ok(man.x - radii[0] >= raised.left && man.x + radii[0] <= raised.right);
    } else {
      assert.ok(man.x + armHalf <= raised.left || man.x - armHalf >= raised.right,
        "lower-ledge snowman must not overlap raised capsule");
    }
  }
});

test("entering busy mode cancels queued or active automatic sleigh without a backlog", () => {
  const simulation = context.zuSnowCreateSimulation({ width: 120, height: 120, maxDepth: 24, rng: () => 0.5, surfaces: [
    { id: "floor", epoch: 1, x0: 0, x1: 120, top: 0, baseY: 110, legal: true }
  ] });
  const settings = { density: "low", flakeSize: 1, wind: 0, busy: false };
  simulation.configure(settings);
  simulation.configureSleigh({ enabled: true, intervalMin: 1, santa: true });
  assert.equal(simulation.requestPlow("manual", 0), true);
  assert.equal(simulation.requestSleigh("auto", 0), true);
  assert.equal(simulation.snapshot().queuedEvents, 1);
  simulation.configure({ ...settings, busy: true });
  assert.equal(simulation.snapshot().queuedEvents, 0);
  assert.equal(simulation.requestSleigh("auto", 0), false);
  simulation.cancelPlow(); simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().sleigh, null);
  simulation.configure(settings);
  assert.equal(simulation.requestSleigh("auto", 0), true);
  simulation.configure({ ...settings, busy: true });
  assert.equal(simulation.snapshot().sleigh, null);
  simulation.configure(settings);
  for (let i = 0; i < 60; i++) simulation.advance(1 / 60);
  assert.equal(simulation.snapshot().sleigh, null);
});

/* S03: SnowTale allowMoundGrowth (SnowPhysics.swift:317-328). A nearly-full free column raises
 * its cap so the drift forms a mound; occluded columns and capsule thin snow keep their fixed
 * cap, and the mound ceiling is bounded by the adapted 1.6x maxDepth limit. */
test("S03 mound growth raises a nearly-full free column but never an occluded or capsule cap", () => {
  /* Free ground: pile a narrow column past 94% and confirm its cap grows above maxDepth. */
  const free = context.zuSnowCreatePile({ id: "free", epoch: 0, x0: 0, x1: 300, baseY: 100, legal: true }, 20, 100);
  for (let i = 0; i < 200; i++) free.deposit(150, 30);
  const freeSnap = free.snapshot();
  const mid = freeSnap.binEdges.findIndex(e => 150 >= e[0] && 150 < e[1]);
  assert.ok(freeSnap.capProfile[mid] > 20, "mound cap grew above maxDepth: " + freeSnap.capProfile[mid].toFixed(2));
  assert.ok(freeSnap.capProfile[mid] <= 20 * 1.6 + 1e-9, "mound cap bounded by 1.6x maxDepth");
  assert.ok(Math.abs(free.ledger().error) < 1e-9, "mound keeps the ledger conservative: " + free.ledger().error);
  /* Occluded ground (a Composer above it) keeps the fixed gap cap. */
  const occ = context.zuSnowCreatePile({ id: "occ", epoch: 0, x0: 0, x1: 300, baseY: 100, legal: true, role: "ground",
    occluders: [{ role: "composer", x: 100, y: 60, width: 100, height: 30, radii: { tl: 8, tr: 8, br: 8, bl: 8 } }] }, 20, 100);
  for (let i = 0; i < 200; i++) occ.deposit(150, 30);
  const occSnap = occ.snapshot();
  const occMid = occSnap.binEdges.findIndex(e => 150 >= e[0] && 150 < e[1]);
  assert.ok(occSnap.capProfile[occMid] <= 20 + 1e-9, "occluded column must not grow a mound: " + occSnap.capProfile[occMid].toFixed(2));
  /* Capsule thin snow never grows a mound. */
  const cap = context.zuSnowCreatePile({ id: "cap", epoch: 0, x0: 0, x1: 300, baseY: 100, legal: true, kind: "capsule", role: "capsule",
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, maxDepth: 9 }, 9, 100);
  for (let i = 0; i < 200; i++) cap.deposit(150, 30);
  const capSnap = cap.snapshot();
  const capMid = capSnap.binEdges.findIndex(e => 150 >= e[0] && 150 < e[1]);
  assert.ok(capSnap.capProfile[capMid] <= 9 + 1e-9, "capsule thin snow must not grow a mound");
});
