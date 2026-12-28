"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const PACK_DIR = path.join(ROOT, "src", "theme-pack", "snowtale");
function loadPhysics() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Float64Array, TypeError };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "10-snow-physics.js"), "utf8"), ctx, { filename: "10-snow-physics.js" });
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "17-mpm-solver.js"), "utf8"), ctx, { filename: "17-mpm-solver.js" });
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "18-mpm-patches.js"), "utf8"), ctx, { filename: "18-mpm-patches.js" });
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "16-wind-field.js"), "utf8"), ctx, { filename: "16-wind-field.js" });
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "17-mpm-solver.js"), "utf8"), ctx, { filename: "17-mpm-solver.js" });
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "22-mpm-history.js"), "utf8"), ctx, { filename: "22-mpm-history.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "23-patch-finalize.js"), "utf8"), ctx, { filename: "23-patch-finalize.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "24-mpm-auto-mode.js"), "utf8"), ctx, { filename: "24-mpm-auto-mode.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "48-render-report.js"), "utf8"), ctx, { filename: "48-render-report.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "28-cornice.js"), "utf8"), ctx, { filename: "28-cornice.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "29-avalanche.js"), "utf8"), ctx, { filename: "29-avalanche.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "30-plow-dynamics.js"), "utf8"), ctx, { filename: "30-plow-dynamics.js" });   // SnowFX 5.2 R2：10／18 的新依赖分片
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "18-mpm-patches.js"), "utf8"), ctx, { filename: "18-mpm-patches.js" });
vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "43-decor-layout.js"), "utf8"), ctx, { filename: "43-decor-layout.js" });   // SnowFX v2：分配器与物理同属一个工厂作用域
  return ctx;
}
function loadHost() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, TypeError };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(PACK_DIR, "05-host.js"), "utf8"), ctx, { filename: "05-host.js" });
  return ctx;
}
function rngFactory(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/* G06: rounded-corner helpers */
test("G06 rounded profile and radius normalization follow CSS corner rules", () => {
  const h = loadHost();
  const r = h.zuThemeNormalizeRadii({ tl: 40, tr: 40, br: 0, bl: 0 }, 100, 20);
  assert.ok(r.tl + r.tr <= 100.0001 && r.tl <= 20.0001, "overlapping radii scaled down: " + JSON.stringify(r));
  const rect = { x: 100, y: 200, width: 160, height: 32 };
  const rad = h.zuThemeNormalizeRadii({ tl: 16, tr: 16, br: 16, bl: 16 }, 160, 32);
  assert.equal(h.zuThemeTopProfileY(180, rect, rad), 200);
  assert.equal(h.zuThemeTopProfileY(116, rect, rad), 200);
  const cornerY = h.zuThemeTopProfileY(100, rect, rad);
  assert.ok(cornerY > 200 && cornerY <= 216.0001, "left rounded end curves downward: " + cornerY);
  assert.equal(h.zuThemeBottomProfileY(180, rect, rad), 232);
  assert.ok(h.zuThemeBottomProfileY(260, rect, rad) < 232, "right rounded bottom curves upward");
});

/* S06 + S08 + S10: layered surfaces keep Composer continuous and Capsule independent */
function buildLayeredFixture(ctx, opts = {}) {
  const ground = { id: "p.ground", epoch: 1, paneKey: "main", kind: "floor", role: "ground", layerKey: "ground",
    x0: 0, x1: 1200, top: 0, baseY: 800, legal: true,
    supportSpan: { left: 6, right: 1194 },
    occluders: [{ role: "composer", x: 200, y: 660, width: 800, height: 120, radii: { tl: 32, tr: 32, br: 32, bl: 32 } }] };
  const composer = { id: "p.composer", epoch: 1, paneKey: "main", kind: "ledge", role: "composer", layerKey: "composer",
    x0: 200, x1: 1000, top: 560, baseY: 660, legal: true, radii: { tl: 32, tr: 32, br: 32, bl: 32 },
    supportSpan: { left: 214, right: 986 },
    occluders: [{ role: "capsule.git", x: 500, y: 616, width: 200, height: 32, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }] };
  const capsule = { id: "p.capsule.git", epoch: 2, paneKey: "main", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule",
    x0: 500, x1: 700, top: 568, baseY: 616, legal: true, radii: { tl: 16, tr: 16, br: 16, bl: 16 },
    supportSpan: { left: 516, right: 684 }, maxDepth: 8.96,
    allowed: { snow: true, pet: true, vehicle: true, snowball: false, snowman: false, maxConcurrentActors: 1 } };
  const surfaces = [ground, composer, capsule];
  const sim = ctx.zuSnowCreateSimulation({ width: 1200, height: 800, maxDepth: 24, rng: rngFactory(77),
    buddies: opts.buddies !== false, snowViewport: { x: 0, y: 0, width: 1200, height: 800 }, surfaces });
  sim.configure({ density: opts.density || "medium", flakeSize: 1, wind: 0.1, busy: false });
  return { sim, surfaces, pileIdx: { ground: 0, composer: 1, capsule: 2 } };
}

test("S06 Composer height field stays continuous and is not split by the capsule X projection", () => {
  const ctx = loadPhysics();
  const { sim, pileIdx } = buildLayeredFixture(ctx);
  const snap = sim.snapshot().piles[pileIdx.composer];
  assert.equal(snap.raised, null, "composer no longer carries a merged raised AABB");
  assert.equal(snap.role, "composer");
  assert.equal(snap.x0, 200); assert.equal(snap.x1, 1000);
  /* Occluded interval under the capsule gets a local cap, but columns remain present and continuous. */
  const capAt = x => {
    const lo = snap.binEdges.findIndex(e => x >= e[0] && x < e[1]);
    return snap.capProfile[Math.max(0, lo)];
  };
  /* SnowFX 5.2 R4.1：檐面自由列的容量＝厚度−起伏（只往下走，幅度 zuSnowLedgeAmp）——不再恒等于厚度，但最高处仍可到厚度。 */
  const ledgeAmp = ctx.zuSnowLedgeAmp(24), freeCap = (x) => 24 - ctx.zuSnowLedgeSway("p.composer", 200, 800, x, 24);   /* 起伏按列中心取值 */
  const freeColCap = (x) => freeCap((snap.binEdges[snap.binEdges.findIndex(e => x >= e[0] && x < e[1])][0] + snap.binEdges[snap.binEdges.findIndex(e => x >= e[0] && x < e[1])][1]) * 0.5);
  assert.ok(Math.abs(freeColCap(350) - capAt(350)) < 1e-9 && capAt(350) > 24 - ledgeAmp - 1e-9 && capAt(350) <= 24 + 1e-9, "free composer span keeps full depth cap minus relief: " + capAt(350));
  assert.ok(capAt(600) >= 0 && capAt(600) < capAt(350), "capsule shadow only limits local cap");
  assert.equal(snap.binEdges.length, snap.capProfile.length);
  /* Composer snow capacity tapers to zero at the rounded card edges so the pile contour
   * closes with a soft rounded foot instead of ending in a flat vertical cliff. */
  assert.equal(snap.capProfile[0], 0, "left edge cap tapers to zero: " + snap.capProfile[0]);
  assert.equal(snap.capProfile[snap.capProfile.length - 1], 0, "right edge cap tapers to zero: " + snap.capProfile[snap.capProfile.length - 1]);
  const leftCurveEnd = snap.binEdges.findIndex(e => e[0] >= 232);
  const rightCurveStart = snap.binEdges.findIndex(e => e[1] > 968);
  const cxOf = (edges, i) => (edges[i][0] + edges[i][1]) * 0.5;
  assert.ok(snap.capProfile[leftCurveEnd] > 24 - ledgeAmp && snap.capProfile[leftCurveEnd] <= 24 + 1e-9 && Math.abs(snap.capProfile[leftCurveEnd] - freeCap(cxOf(snap.binEdges, leftCurveEnd))) < 1e-9, "left corner radius restores depth-minus-relief just after the curve: " + snap.capProfile[leftCurveEnd]);
  assert.ok(snap.capProfile[Math.max(0, rightCurveStart - 1)] > 24 - ledgeAmp && Math.abs(snap.capProfile[Math.max(0, rightCurveStart - 1)] - freeCap(cxOf(snap.binEdges, Math.max(0, rightCurveStart - 1)))) < 1e-9, "right corner radius restores depth-minus-relief just after the curve: " + snap.capProfile[Math.max(0, rightCurveStart - 1)]);
  /* Outer corners stay capped at zero even when the mid-span pile is full. SnowFX 5.2 R3：檐面不再长雪丘
   * （ZU_SNOW_LEDGE_MOUND_GROW＝1.0）——正中的列落满后停在基础厚度容量上，不再越过去。 */
  const mound = ctx.zuSnowCreatePile({ id: "mound", epoch: 1, x0: 200, x1: 1000, top: 560, baseY: 660, legal: true,
    role: "composer", radii: { tl: 32, tr: 32, br: 32, bl: 32 } }, 24, 300);
  for (let i = 0; i < 120; i++) mound.deposit(600, 200);
  const grown = mound.snapshot();
  const midIdx = Math.floor(grown.capProfile.length / 2), midCap = 24 - ctx.zuSnowLedgeSway("mound", 200, 800, cxOf(grown.binEdges, midIdx), 24);
  assert.ok(Math.abs(grown.capProfile[midIdx] - midCap) < 1e-9 && midCap <= 24, "mid-span column fills to its own cap (depth minus relief) and stops there—deposit's mound growth is skipped on ledges (R4.1): " + grown.capProfile[midIdx] + " vs " + midCap);
  assert.equal(grown.capProfile[0], 0, "left corner stays zero under a full mid-span pile: " + grown.capProfile[0]);
  assert.equal(grown.capProfile[grown.capProfile.length - 1], 0, "right corner stays zero under a full mid-span pile: " + grown.capProfile[grown.capProfile.length - 1]);
  /* Geometry migration must not restore a grown mound cap past the target corner's taper. */
  let seed = 1;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const surfaceAt = x0 => ({ id: "p.composer", epoch: 1, kind: "ledge", role: "composer", x0, x1: x0 + 800,
    top: 560, baseY: 660, legal: true, radii: { tl: 32, tr: 32, br: 32, bl: 32 } });
  const migrateSim = ctx.zuSnowCreateSimulation({ width: 1200, height: 800, maxDepth: 24, rng, buddies: false, surfaces: [surfaceAt(200)] });
  migrateSim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 300; i++) {
    for (let k = 0; k < 5; k++) migrateSim.spawn({ x: 231.5, y: 400, vx: 0, vy: 600, mass: 40, layer: 1, region: 0 });
    migrateSim.advance(1 / 60);
  }
  /* 前置：雪确实落进了圆角渐缩带里（此前这里断言「迁移前长出超过基础厚度的雪丘」——檐面不再长雪丘，改为断言雪落地且容量 ≤ 厚度）。 */
  const preMigrate = migrateSim.snapshot().piles[0];
  const cornerIdx = preMigrate.binEdges.findIndex(e => 231.5 >= e[0] && 231.5 < e[1]);
  assert.ok(preMigrate.heights[cornerIdx] > 1 && preMigrate.capProfile.slice(0, cornerIdx + 1).every(c => c <= 24 + 1e-9), "pre-migration: snow landed inside the old corner taper, caps at or below base depth");
  assert.equal(migrateSim.setGeometry([surfaceAt(230)], { width: 1200, height: 800 }), true);
  const migrated = migrateSim.snapshot().piles[0];
  assert.ok(migrated.capProfile[0] < 1, "new left corner cap stays near zero after migration: " + migrated.capProfile[0]);
  assert.ok(migrated.heights[0] < 1, "new left corner height stays near zero after migration: " + migrated.heights[0]);
  /* A full-depth cap (24, outside the old corner taper) landing inside the target corner taper is capped by
   * the target corner ceiling（厚度×目标圆角比例，檐面上限＝厚度）, not rescaled twice. */
  const taperSim = ctx.zuSnowCreateSimulation({ width: 1200, height: 800, maxDepth: 24, rng, buddies: false, surfaces: [surfaceAt(200)] });
  taperSim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 200; i++) {
    for (let k = 0; k < 5; k++) taperSim.spawn({ x: 240, y: 400, vx: 0, vy: 600, mass: 40, layer: 1, region: 0 });
    taperSim.advance(1 / 60);
  }
  assert.equal(taperSim.setGeometry([surfaceAt(220)], { width: 1200, height: 800 }), true);
  const tapered = taperSim.snapshot().piles[0];
  const taperIdx = tapered.binEdges.findIndex(e => 240 >= e[0] && 240 < e[1]);
  const taperCeiling = 24 * (0.5 - 0.5 * Math.cos(Math.PI * (tapered.binEdges[taperIdx][0] - 220) / 32));   /* 檐面上限＝厚度（不再乘 1.6） */
  /* R4.1：新几何上这一列的容量＝圆角天花板−起伏；旧几何里 ≤ 厚度的容量不搬（否则换几何会把起伏抹平） */
  const taperCap = taperCeiling - ctx.zuSnowLedgeSway("p.composer", 220, 800, cxOf(tapered.binEdges, taperIdx), taperCeiling);
  assert.ok(Math.abs(tapered.capProfile[taperIdx] - taperCap) < 1e-6,
    "migrated cap equals target corner ceiling minus relief (no double scale): " + tapered.capProfile[taperIdx] + " vs " + taperCap + " (ceiling " + taperCeiling + ")");
  /* Tiny radii share the same curve threshold as topCurveY (0.01). */
  const tiny = ctx.zuSnowCreatePile({ id: "tiny", epoch: 1, x0: 0, x1: 300, top: 560, baseY: 660, legal: true,
    role: "composer", radii: { tl: 1, tr: 1, br: 0, bl: 0 } }, 24, 200).snapshot();
  assert.equal(tiny.capProfile[0], 0, "tiny radius still tapers the outer corner to zero: " + tiny.capProfile[0]);
  assert.equal(tiny.capProfile[tiny.capProfile.length - 1], 0, "tiny radius still tapers the right corner to zero: " + tiny.capProfile[tiny.capProfile.length - 1]);
});

test("S08/S10 Git Capsule owns a rounded thin height field and independent ledger", () => {
  const ctx = loadPhysics();
  const { sim, pileIdx } = buildLayeredFixture(ctx);
  const cap = sim.snapshot().piles[pileIdx.capsule];
  assert.equal(cap.role, "capsule"); assert.equal(cap.subtype, "git");
  assert.ok(cap.capProfile.length > 8);
  const midCap = cap.capProfile[Math.floor(cap.capProfile.length / 2)];
  const endCap = cap.capProfile[0];
  assert.ok(midCap <= 9.01 && midCap > 4, "capsule max depth is thin: " + midCap);
  assert.ok(endCap < midCap * 0.5, "rounded ends taper capacity: end=" + endCap + " mid=" + midCap);
  /* Deposit on capsule must not change ground/composer heights */
  const before = sim.snapshot().piles.map(p => p.heights.reduce((a, b) => a + b, 0));
  sim.spawn({ x: 600, y: 500, vx: 0, vy: 600, mass: 60, layer: 1, region: pileIdx.capsule });
  for (let i = 0; i < 30; i++) sim.advance(1 / 60);
  const after = sim.snapshot().piles.map(p => p.heights.reduce((a, b) => a + b, 0));
  assert.ok(after[pileIdx.capsule] > before[pileIdx.capsule], "capsule received its own snow");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6, "ledger conserved: " + sim.ledger().error);
});

test("S01/S11 Ground bottom gap accumulates real snow under Composer within a declared time", () => {
  const ctx = loadPhysics();
  const { sim, pileIdx } = buildLayeredFixture(ctx);
  const gap = sim.snapshot().piles[pileIdx.ground];
  const midIdx = gap.binEdges.findIndex(e => 600 >= e[0] && 600 < e[1]);
  assert.ok(gap.capProfile[midIdx] > 0, "positive gap under composer has positive cap: " + gap.capProfile[midIdx]);
  assert.ok(gap.capProfile[midIdx] <= 24);
  sim.seedStatic();
  for (let i = 0; i < 60 * 20; i++) sim.advance(1 / 60);
  const after = sim.snapshot().piles[pileIdx.ground];
  const shadowHeights = [];
  for (let i = 0; i < after.binEdges.length; i++) if (after.binEdges[i][0] >= 250 && after.binEdges[i][1] <= 950) shadowHeights.push(after.heights[i]);
  assert.ok(shadowHeights.length > 10);
  assert.ok(shadowHeights.some(v => v > 0.05), "central gap columns receive snow within 20s: " + shadowHeights.filter(v => v > 0.05).length);
  assert.ok(sim.ledger().error < 1e-6 && sim.ledger().error > -1e-6, "ledger conserved with gap source");
});

test("S02 zero gap yields zero cap and no overflow", () => {
  const ctx = loadPhysics();
  const sim = ctx.zuSnowCreateSimulation({ width: 400, height: 300, maxDepth: 24, rng: rngFactory(5), surfaces: [
    { id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 400, top: 0, baseY: 300, legal: true,
      occluders: [{ role: "composer", x: 100, y: 200, width: 200, height: 100, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }] }
  ] });
  const snap = sim.snapshot().piles[0];
  const mid = snap.binEdges.findIndex(e => 200 >= e[0] && 200 < e[1]);
  assert.equal(snap.capProfile[mid], 0, "composer flush to the bottom -> cap 0");
  for (let i = 0; i < 600; i++) sim.advance(1 / 60);
  assert.equal(sim.snapshot().piles[0].heights[mid], 0, "no snow in a zero gap");
});

/* P01/P02/P04: capsule buddy eligibility and legal transfer */
test("P01/P02 capsule hosts one mini buddy by uniform footprint eligibility across six species", () => {
  const ctx = loadPhysics();
  const { sim, pileIdx } = buildLayeredFixture(ctx);
  sim.seedStatic();
  for (let i = 0; i < 120; i++) sim.advance(1 / 60);
  const snap = sim.snapshot();
  const capsuleBuddies = snap.buddies.filter(b => b.region === pileIdx.capsule);
  assert.equal(capsuleBuddies.length, 1, "exactly one mini buddy occupies the capsule");
  assert.ok(capsuleBuddies[0].scale >= 0.42 && capsuleBuddies[0].scale <= 0.62, "mini scale applied: " + capsuleBuddies[0].scale);
  assert.equal(capsuleBuddies[0].surfaceRole, "capsule");
  const capPile = snap.piles[pileIdx.capsule];
  assert.ok(capPile.supportSpan.right - capPile.supportSpan.left >= 40);
  /* Feet stay inside the flat support span */
  const b = capsuleBuddies[0];
  assert.ok(b.x >= capPile.supportSpan.left && b.x <= capPile.supportSpan.right, "feet within stable support span");
});

test("P03 narrow capsule degrades with an explicit reason instead of overflowing", () => {
  const ctx = loadPhysics();
  const sim = ctx.zuSnowCreateSimulation({ width: 300, height: 200, maxDepth: 24, rng: rngFactory(9), buddies: true, surfaces: [
    { id: "c", epoch: 1, kind: "capsule", role: "capsule", subtype: "git", x0: 100, x1: 124, top: 100, baseY: 132, legal: true,
      radii: { tl: 12, tr: 12, br: 12, bl: 12 }, supportSpan: { left: 112, right: 112 }, maxDepth: 8,
      allowed: { snow: true, pet: false, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 0 }, degradeReason: "insufficient-support" }
  ] });
  sim.configure({ density: "low", flakeSize: 1, wind: 0, busy: false });
  sim.seedStatic();
  for (let i = 0; i < 120; i++) sim.advance(1 / 60);
  assert.equal(sim.snapshot().buddies.some(b => b.region === 0), false, "no buddy on an ineligible narrow capsule");
  assert.equal(sim.snapshot().piles[0].degradeReason, "insufficient-support");
  assert.equal(sim.requestPlow("manual", 0), false, "no vehicle on ineligible capsule");
});

/* V01/V02/V03/V07/V08: four plow styles x two directions x three surfaces, independent sweep */
test("V01-V03,V07,V08 four plow styles sweep ground/composer/capsule in both directions with independent ledgers", () => {
  for (const style of ["classic", "christmas", "gingerbread", "ice"]) {
    for (const dirExpect of [1, -1]) {
      const ctx = loadPhysics();
      const { sim, pileIdx } = buildLayeredFixture(ctx, { buddies: false });
      sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 1, style });
      sim.seedStatic();
      /* Pre-fill all three surfaces so every route has something to clear. */
      for (const idx of [pileIdx.ground, pileIdx.composer, pileIdx.capsule]) {
        const p = sim.snapshot().piles[idx];
        for (let x = p.x0 + 4; x < p.x1 - 4; x += 12) sim.spawn({ x, y: p.top + 4, vx: 0, vy: 4000, mass: 90, layer: 0, region: idx });
      }
      for (let i = 0; i < 30; i++) sim.advance(1 / 60);
      const before = sim.snapshot().piles.map(p => p.heights.reduce((a, b) => a + b, 0));
      for (const idx of [pileIdx.capsule, pileIdx.composer, pileIdx.ground]) {
        assert.equal(sim.requestPlow("manual", idx), true, style + " request on region " + idx);
        const targetBefore = sim.snapshot().piles.map(p => p.heights.reduce((a, b) => a + b, 0));
        /* 25s→40s：这是防死循环的保险丝，不是时延断言。SnowFX 5.2 起铲车驶离要等「车身完全出承载面」
         * （旧版冲 40px／倒 0.5s 就原地消失），檐口厚雪里还多一道切雪阻力——檐口路线接力胶囊那趟实测 23.6s→24.9s。 */
        let steps = 0;
        while (sim.snapshot().plow && steps < 60 * 40) { sim.advance(1 / 60); steps++; }
        const targetAfter = sim.snapshot().piles.map(p => p.heights.reduce((a, b) => a + b, 0));
        assert.ok(targetAfter[idx] < targetBefore[idx], style + " cleared its own surface region " + idx);
        if (idx === pileIdx.capsule) {
          /* Other surfaces may still receive independent atmospheric deposits during the sweep,
           * but the capsule plow must never REMOVE snow from them (no cross-surface clearing). */
          assert.ok(targetAfter[pileIdx.composer] >= targetBefore[pileIdx.composer] - 1e-6, "capsule plow never removes composer snow");
          assert.ok(targetAfter[pileIdx.ground] >= targetBefore[pileIdx.ground] - 1e-6, "capsule plow never removes ground snow");
        }
        assert.ok(Math.abs(sim.ledger().error) < 1e-5, style + " ledger conserved: " + sim.ledger().error);
      }
      assert.ok(before.length === 3);
    }
  }
});

test("V04 capsule plow scale fits the rounded support span and both wheels stay on the profile", () => {
  const ctx = loadPhysics();
  const { sim, pileIdx } = buildLayeredFixture(ctx, { buddies: false });
  sim.configurePlow({ autoClear: true, intervalMin: 1, speed: 1, style: "ice" });
  sim.seedStatic();
  assert.equal(sim.requestPlow("manual", pileIdx.capsule), true);
  const plow = sim.snapshot().plow;
  assert.equal(plow.routeClass, "capsule");
  assert.ok(plow.scale >= 0.15 && plow.scale <= 0.62, "mini scale: " + plow.scale);
  assert.ok(plow.model.wheelA < plow.model.wheelB);
  const wheelSpan = (plow.model.wheelB - plow.model.wheelA) * plow.scale;
  const cap = sim.snapshot().piles[pileIdx.capsule];
  assert.ok(wheelSpan <= (cap.supportSpan.right - cap.supportSpan.left), "wheelbase fits stable span: " + wheelSpan);
});

test("V08 capsule local fill threshold triggers its own auto plow without waiting for ground", () => {
  const ctx = loadPhysics();
  const { sim, pileIdx } = buildLayeredFixture(ctx, { buddies: false });
  sim.configurePlow({ autoClear: true, intervalMin: 10, speed: 1, style: "classic" });
  sim.seedStatic();
  /* Fill only the capsule past 55% */
  const capPile = sim.snapshot().piles[pileIdx.capsule];
  const capMass = capPile.capProfile.reduce((a, v, i) => a + v * (capPile.binEdges[i][1] - capPile.binEdges[i][0]), 0);
  for (let x = capPile.x0 + 4; x < capPile.x1 - 4; x += 6) sim.spawn({ x, y: capPile.top + 2, vx: 0, vy: 4000, mass: (capMass * 0.9) / 30, layer: 0, region: pileIdx.capsule });
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  let sawCapsulePlow = false;
  for (let i = 0; i < 60 * 6 && !sawCapsulePlow; i++) { sim.advance(1 / 60); const p = sim.snapshot().plow; if (p && p.region === pileIdx.capsule) sawCapsulePlow = true; }
  assert.equal(sawCapsulePlow, true, "capsule fill ratio independently triggers the mini plow");
});

/* R1-P0 regression: a real ZCode pane has Ground x0 > 0 (pane left = 268.5); the hero route must
 * still be selected so the plow passes behind the native Composer instead of being degraded to a
 * compact window route that renders in the foreground. */
test("V05/R1-P0 real pane-offset Ground keeps the hero behind-composer route", () => {
  const ctx = loadPhysics();
  const sim = ctx.zuSnowCreateSimulation({ width: 1908, height: 1197, maxDepth: 24, rng: rngFactory(11), buddies: false,
    snowViewport: { x: 268.5, y: 52.5, width: 1619, height: 1140 },
    surfaces: [
      { id: "p.ground", epoch: 1, paneKey: "main", kind: "floor", role: "ground", layerKey: "ground",
        x0: 268.5, x1: 1887.5, top: 52.5, baseY: 1192.5, legal: true, supportSpan: { left: 274.5, right: 1881.5 },
        occluders: [{ role: "composer", x: 510, y: 1032.5, width: 1152, height: 144, radii: { tl: 32, tr: 32, br: 32, bl: 32 } }] }
    ] });
  sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 1, style: "classic" });
  assert.equal(sim.requestPlow("manual", 0), true);
  const p = sim.snapshot().plow;
  assert.equal(p.routeClass, "ground", "pane-offset ground must keep the hero route");
  assert.equal(p.dir, 1);
  assert.equal(p.scale, 1);
  assert.ok(p.x < 268.5, "enters from the left of the pane: " + p.x);
  assert.ok(p.end > 1887.5, "exits past the right of the pane: " + p.end);
});

/* R1-P1 regression: 4 panes x 3 surfaces + optional sidebar must not silently drop a pane surface. */
test("G03/R1-P1 four panes keep all 12 surfaces and only append sidebar when there is room", () => {
  const h = loadHost();
  const mk = (pane, role, x0) => ({ id: `p${pane}.${role}`, epoch: 1, connected: true, visible: true, inert: false, legal: true,
    layered: true, kind: role === "capsule" ? "capsule" : (role === "composer" ? "ledge" : "floor"), role,
    rect: { x: x0, y: 100, width: 300, height: 60 }, radii: { tl: 8, tr: 8, br: 8, bl: 8 } });
  const surfaces = [];
  for (let p = 0; p < 4; p++) { surfaces.push(mk(p, "ground", p * 400)); surfaces.push(mk(p, "composer", p * 400)); surfaces.push(mk(p, "capsule", p * 400)); }
  const res = h.zuThemeHostSnapshot({ hostId: "zcode", mobile: false, visible: true, focused: true, covered: false, modal: false,
    viewKind: "workspace", rev: 1, appearance: "dark", viewport: { width: 1600, height: 900 },
    protectedRects: [], capabilities: [], channels: [], surfaces });
  assert.equal(res.ok, true);
  assert.equal(res.snapshot.surfaces.length, 12, "all four panes keep all three surfaces");
  assert.equal(res.snapshot.truncated, false);
  assert.equal(res.snapshot.surfaces.filter(s => s.role === "ground").length, 4);
  assert.equal(res.snapshot.surfaces.filter(s => s.role === "capsule").length, 4);
});

/* R2-P1A regression: a capsule that appears at runtime (after the first setGeometry) must be
 * recognised by the physics layer, otherwise auto trigger / buddy eligibility / vehicle gates all
 * read stale indices and the capsule is silently treated as a plain composer. */
test("G08/S09/R2-P1A runtime capsule appearance rebuilds roles and keeps ledgers independent", () => {
  const ctx = loadPhysics();
  const composerOnly = [
    { id: "p.composer", epoch: 1, kind: "ledge", role: "composer", x0: 200, x1: 1000, top: 560, baseY: 660, legal: true },
    { id: "p.ground", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 1200, top: 0, baseY: 800, legal: true }
  ];
  const sim = ctx.zuSnowCreateSimulation({ width: 1200, height: 800, maxDepth: 24, rng: rngFactory(3), buddies: false, surfaces: composerOnly });
  sim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false });
  sim.seedStatic();
  /* Geometry gains a capsule at runtime: roles/allowed must follow the new order. */
  const withCapsule = composerOnly.concat([
    { id: "p.capsule.git", epoch: 2, kind: "capsule", role: "capsule", subtype: "git", x0: 500, x1: 700, top: 568, baseY: 616, legal: true,
      radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 516, right: 684 }, maxDepth: 8.96,
      allowed: { snow: true, pet: true, vehicle: true, snowball: false, snowman: false, maxConcurrentActors: 1 } }
  ]);
  assert.equal(sim.setGeometry(withCapsule, { width: 1200, height: 800 }), true);
  const snap = sim.snapshot();
  assert.equal(snap.piles.length, 3);
  assert.equal(snap.piles[2].role, "capsule");
  assert.equal(snap.piles[2].subtype, "git");
  /* The new capsule must accept a manual mini plow (vehicle gate reads the rebuilt allowed). */
  assert.equal(sim.requestPlow("manual", 2), true);
  assert.equal(sim.snapshot().plow.routeClass, "capsule");
  /* Removing the capsule must not corrupt the remaining surfaces or the ledger. */
  let steps = 0;
  while (sim.snapshot().plow && steps < 600) { sim.advance(1 / 60); steps++; }
  assert.equal(sim.setGeometry(composerOnly, { width: 1200, height: 800 }), true);
  assert.equal(sim.snapshot().piles.length, 2);
  assert.ok(["composer", "ground"].includes(sim.snapshot().piles[0].role));
  assert.ok(Math.abs(sim.ledger().error) < 1e-5, "ledger conserved across runtime geometry change: " + sim.ledger().error);
});

/* G08b: React remounts the timeline node while a Popover opens/closes. The host adapter hands out a
 * new DOM-identity id (timeline.N.*) but the logical surface is unchanged: snow must migrate by
 * semantic key (role|subtype|pane|layer) instead of being retired (GOAL §3 stable ID, §6 no reset). */
test("G08b/P06 timeline remount keeps snow via semantic-key migration", () => {
  const ctx = loadPhysics();
  const f = buildLayeredFixture(ctx);
  f.sim.seedStatic();
  for (let i = 0; i < 240; i++) f.sim.advance(1 / 60);
  const before = f.sim.snapshot();
  const beforeMass = before.piles.map((p) => p.heights.reduce((a, h, k) => a + h * (p.binEdges[k][1] - p.binEdges[k][0]), 0));
  assert.ok(beforeMass.every((m) => m > 0), "fixture must have snow on all three surfaces: " + beforeMass.map((m) => m.toFixed(1)));
  /* Same geometry, same pane, but every id gets a new DOM-identity generation. */
  const remounted = f.surfaces.map((s) => Object.assign({}, s, { id: s.id.replace(/^p\./, "timeline.107."), epoch: 107 }));
  assert.equal(f.sim.setGeometry(remounted, { width: 1200, height: 800 }), true);
  const after = f.sim.snapshot();
  const afterMass = after.piles.map((p) => p.heights.reduce((a, h, k) => a + h * (p.binEdges[k][1] - p.binEdges[k][0]), 0));
  assert.equal(after.piles.map((p) => p.role).join(","), "ground,composer,capsule");
  for (let i = 0; i < afterMass.length; i++) {
    assert.ok(afterMass[i] >= beforeMass[i] * 0.9,
      `snow migrated to remounted ${after.piles[i].role}: ${beforeMass[i].toFixed(1)} -> ${afterMass[i].toFixed(1)}`);
  }
  assert.ok(Math.abs(f.sim.ledger().error) < 1e-5, "ledger conserved across remount: " + f.sim.ledger().error);
});

/* Z10/Z13: split-view panes own independent height fields. Resizing one pane must migrate its
 * snow proportionally and must never leak mass into the neighbouring pane (no cross-pane blur). */
test("Z10/Z13 split-view panes keep independent snow across a pane resize", () => {
  const ctx = loadPhysics();
  const rng = rngFactory(21);
  const mk = (pane, x0, x1) => ([
    { id: `p${pane}.ground`, epoch: 1, kind: "floor", role: "ground", paneKey: `pane${pane}`, layerKey: `ground${pane}`,
      x0, x1, top: 0, baseY: 800, legal: true },
    { id: `p${pane}.composer`, epoch: 1, kind: "ledge", role: "composer", paneKey: `pane${pane}`, layerKey: `composer${pane}`,
      x0: x0 + 20, x1: x1 - 20, top: 600, baseY: 700, legal: true }
  ]);
  const surfaces = mk(0, 0, 600).concat(mk(1, 600, 1200));
  const sim = ctx.zuSnowCreateSimulation({ width: 1200, height: 800, maxDepth: 24, rng, buddies: false, surfaces });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.seedStatic();
  for (let i = 0; i < 600; i++) sim.advance(1 / 60);
  const massOf = (p) => p.heights.reduce((a, h, k) => a + h * (p.binEdges[k][1] - p.binEdges[k][0]), 0);
  const before = sim.snapshot().piles.map(massOf);
  assert.equal(before.length, 4);
  assert.ok(before.every((m) => m > 0), "both panes accumulated snow: " + before.map((m) => m.toFixed(1)));
  const pane0Before = before[0] + before[1], pane1Before = before[2] + before[3];
  /* Resize pane 0 from 600 to 400 and pane 1 from 600 to 800; ids stay stable. */
  const resized = mk(0, 0, 400).concat(mk(1, 400, 1200));
  assert.equal(sim.setGeometry(resized, { width: 1200, height: 800 }), true);
  const after = sim.snapshot().piles.map(massOf);
  const pane0After = after[0] + after[1], pane1After = after[2] + after[3];
  /* Pane 0 shrinks: some mass is clipped (retired), never transferred to pane 1. */
  assert.ok(pane0After <= pane0Before * 0.75, `pane0 clipped on shrink: ${pane0Before.toFixed(1)} -> ${pane0After.toFixed(1)}`);
  assert.ok(pane1After >= pane1Before * 0.85, `pane1 keeps its own snow (10% resample spill allowed): ${pane1Before.toFixed(1)} -> ${pane1After.toFixed(1)}`);
  assert.ok(pane1After <= pane1Before * 1.1 + 1e-6, "pane1 must not absorb pane0 mass: " + pane1After.toFixed(1));
  assert.ok(Math.abs(sim.ledger().error) < 1e-5, "ledger conserved across split resize: " + sim.ledger().error);
  assert.ok(sim.snapshot().piles.every((p) => p.heights.every((h) => Number.isFinite(h) && h >= 0)));
});

/* ---------- 2026-12-19：宿主输入框卡片的角是 squircle（corner-shape），不是圆弧 ---------- */
function loadPhysicsAndDisplay() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Float64Array, Uint8Array, TypeError };
  vm.createContext(ctx);
  for (const f of ["10-snow-physics.js", "43-decor-layout.js", "39-snow-display.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  for (const f of ["17-mpm-solver.js", "43-decor-layout.js", "39-snow-display.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  for (const f of ["18-mpm-patches.js", "43-decor-layout.js", "39-snow-display.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  for (const f of ["16-wind-field.js", "43-decor-layout.js", "39-snow-display.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  for (const f of ["17-mpm-solver.js", "43-decor-layout.js", "39-snow-display.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  for (const f of ["18-mpm-patches.js", "43-decor-layout.js", "39-snow-display.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  for (const f of ["22-mpm-history.js", "23-patch-finalize.js", "28-cornice.js", "29-avalanche.js", "30-plow-dynamics.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });   // SnowFX 5.2 R2：10／18 的新依赖分片
  for (const f of ["22-mpm-history.js", "24-mpm-auto-mode.js", "28-cornice.js", "29-avalanche.js", "30-plow-dynamics.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });   // SnowFX 5.2 R2：10／18 的新依赖分片
  for (const f of ["22-mpm-history.js", "48-render-report.js", "28-cornice.js", "29-avalanche.js", "30-plow-dynamics.js"]) vm.runInContext(fs.readFileSync(path.join(PACK_DIR, f), "utf8"), ctx, { filename: f });   // SnowFX 5.2 R2：10／18 的新依赖分片
  return ctx;
}
/* 角内下落量：u 是离切点的距离占半径的比例（0＝切点，1＝角的端点）；超椭圆 (1−u)^n + (1−v)^n = 1，n＝2 即圆弧 */
const superDrop = (r, u, n) => r * (1 - Math.pow(1 - Math.pow(u, n), 1 / n));
const plain = (v) => JSON.parse(JSON.stringify(v));

test("corner-shape：squircle／superellipse(k)／bevel 记成超椭圆指数 n＝2^k，圆弧、凹角与认不出的一律 2，直角与超出上限的指数夹到 256；指数随 radii 归一化传递，圆弧仍是四键对象", () => {
  const h = loadHost();
  const exp = h.zuThemeCornerExp;
  assert.equal(exp("squircle"), 4);
  assert.equal(exp("superellipse(2)"), 4, "Chromium 把 squircle 的计算值序列化成 superellipse(2)（隔离实例实测指数 4）");
  assert.equal(exp("superellipse(1)"), 2, "round 的计算值");
  assert.ok(Math.abs(exp("superellipse(1.5)") - 2.8284271247461903) < 1e-9);
  assert.equal(exp("bevel"), 1);
  assert.equal(exp("square"), 256, "直角：底线贴着方角走，不按圆弧往里收");
  assert.equal(exp("superellipse(infinity)"), 256, "square 的计算值形态");
  assert.equal(exp("superellipse(9)"), 256, "超出上限的指数夹到 256（近似直角），不回落圆弧");
  for (const v of ["round", "scoop", "notch", "superellipse(-1)", "superellipse(-infinity)", "lobster", "", undefined, null]) assert.equal(exp(v), 2, String(v));
  const four = { borderTopLeftRadius: "32px", borderTopRightRadius: "32px", borderBottomRightRadius: "32px", borderBottomLeftRadius: "32px" };
  assert.deepEqual(plain(h.zuThemeParseRadii(Object.assign({}, four, { cornerTopLeftShape: "superellipse(2)", cornerTopRightShape: "superellipse(2)", cornerBottomRightShape: "superellipse(1)", cornerBottomLeftShape: "superellipse(1)" }), 1152, 144)),
    { tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4 });
  assert.deepEqual(plain(h.zuThemeParseRadii(four, 1152, 144)), { tl: 32, tr: 32, br: 32, bl: 32 }, "引擎没有 corner-shape（长属性缺席）：圆弧，不多出指数键");
  assert.deepEqual(plain(h.zuThemeNormalizeRadii({ tl: 40, tr: 40, br: 0, bl: 0, etl: 4, etr: 2, ebr: 4, ebl: NaN }, 100, 20)), { tl: 20, tr: 20, br: 0, bl: 0, etl: 4 }, "指数只在半径 > 0 且不是 2 时随行");
  assert.deepEqual(plain(h.zuThemeNormalizeRadii({ tl: 8, etl: 0.5 }, 0, 0)), { tl: 0, tr: 0, br: 0, bl: 0 });
});

test("squircle 角的轮廓线：同半径（32px）下比圆弧更贴角（宿主 [data-composer-layout] 在隔离实例上命中测试量出的形状）；圆弧不变", () => {
  const h = loadHost();
  const rect = { x: 100, y: 200, width: 1152, height: 144 };
  const sq = h.zuThemeNormalizeRadii({ tl: 32, tr: 32, br: 32, bl: 32, etl: 4, etr: 4, ebr: 4, ebl: 4 }, rect.width, rect.height);
  const circle = h.zuThemeNormalizeRadii({ tl: 32, tr: 32, br: 32, bl: 32 }, rect.width, rect.height);
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, what + "：" + a + " vs " + b);
  for (const dx of [1, 4, 8, 12, 16, 24, 31]) {
    const drop = superDrop(32, 1 - dx / 32, 4), arc = superDrop(32, 1 - dx / 32, 2);
    near(h.zuThemeTopProfileY(100 + dx, rect, sq), 200 + drop, "左上 squircle dx=" + dx);
    near(h.zuThemeTopProfileY(100 + rect.width - dx, rect, sq), 200 + drop, "右上 squircle dx=" + dx);
    near(h.zuThemeBottomProfileY(100 + dx, rect, sq), 344 - drop, "左下 squircle dx=" + dx);
    near(h.zuThemeTopProfileY(100 + dx, rect, circle), 200 + arc, "圆弧 dx=" + dx);
    near(h.zuThemeBottomProfileY(100 + dx, rect, circle), 344 - arc, "圆弧（下）dx=" + dx);
  }
  assert.equal(h.zuThemeTopProfileY(132, rect, sq), 200);
  assert.ok(h.zuThemeTopProfileY(108, rect, sq) - 200 < 3 && h.zuThemeTopProfileY(108, rect, circle) - 200 > 10, "离边 8px：squircle 落 2.9px，圆弧落 10.7px");
  assert.equal(h.zuThemeTopProfileY(108, rect, { tl: 32, etl: 2 }), h.zuThemeTopProfileY(108, rect, circle), "指数明写 2 就是圆弧");
  assert.equal(h.zuThemeTopProfileY(108, rect, null), 200, "不传 radii：直角");
  /* 四个角的形状各不相同：指数键与角的配对不能接反（左右互换、上下互换都在这里红） */
  const mix = h.zuThemeNormalizeRadii({ tl: 32, tr: 32, br: 32, bl: 32, etl: 4, ebr: 4 }, rect.width, rect.height);   // 左上、右下 squircle；右上、左下圆弧
  for (const dx of [4, 8, 16]) {
    const sq = superDrop(32, 1 - dx / 32, 4), arc = superDrop(32, 1 - dx / 32, 2);
    near(h.zuThemeTopProfileY(100 + dx, rect, mix), 200 + sq, "左上 squircle dx=" + dx);
    near(h.zuThemeTopProfileY(100 + rect.width - dx, rect, mix), 200 + arc, "右上圆弧 dx=" + dx);
    near(h.zuThemeBottomProfileY(100 + dx, rect, mix), 344 - arc, "左下圆弧 dx=" + dx);
    near(h.zuThemeBottomProfileY(100 + rect.width - dx, rect, mix), 344 - sq, "右下 squircle dx=" + dx);
  }
  /* 直角（square，指数 256）：离边 8px 处几乎不落，圆弧在同一处要落 10.7px */
  assert.ok(h.zuThemeTopProfileY(108, rect, { tl: 32, etl: 256 }) - 200 < 0.01, "square 角不按圆弧内收");
  assert.equal(h.zuThemeTopProfileY(132, rect, { tl: 32, etl: 256 }), 200, "square：切点仍在半径处");
});

test("雪面底线跟随 squircle 角：雪帽不再压进卡片可见边角（按圆弧建模时底线落在角内 3–11px，压出「圆角细尖角」；2026-12-19 隔离实例）", () => {
  const ctx = loadPhysicsAndDisplay();
  const x0 = 200, x1 = 1000, baseY = 660, R = 32;
  const surface = { id: "c", epoch: 1, kind: "ledge", role: "composer", x0, x1, top: baseY - 64, baseY, legal: true,
    radii: { tl: R, tr: R, br: 0, bl: 0, etl: 4 }, supportSpan: { left: x0 + 14, right: x1 - 14 } };   // 左角 squircle、右角圆弧：角与指数键的配对不能串
  const pile = ctx.zuSnowCreatePiles([surface], 24)[0];
  for (let i = 0; i < 400; i++) { pile.deposit(x0 + R + 6, 60); pile.relax(); }   // 雪丘贴着左角
  const snap = pile.snapshot();
  const centre = (edges, i) => (edges[i][0] + edges[i][1]) / 2;
  assert.ok(snap.heights.some((v, i) => v > 0.02 && centre(snap.binEdges, i) < x0 + R), "前置：左角上有雪");
  const edge = (x) => baseY + superDrop(R, Math.max(0, Math.min(1, 1 - (x - x0) / R)), 4);   // 卡片左上角的真实边
  const arcR = (x) => baseY + superDrop(R, Math.max(0, Math.min(1, 1 - (x1 - x) / R)), 2);   // 右上角仍是圆弧
  for (let i = 0; i < snap.binEdges.length; i++) {
    const cx = centre(snap.binEdges, i);
    if (cx < x0 + R) assert.ok(Math.abs(snap.baseProfile[i] - edge(cx)) < 1e-6, "列 " + i + " 的底线在 squircle 边上：" + snap.baseProfile[i] + " vs " + edge(cx));
    if (cx > x1 - R) assert.ok(Math.abs(snap.baseProfile[i] - arcR(cx)) < 1e-6, "列 " + i + "（右角）的底线在圆弧上：" + snap.baseProfile[i] + " vs " + arcR(cx));
  }
  assert.deepEqual(plain(snap.radii), { tl: R, tr: R, br: 0, bl: 0, etl: 4 });
  /* 显示轮廓（Canvas2D 与 GPU 共用）：角内采样点的底线不得落到卡片边角里侧超过 0.25px */
  let deepest = -Infinity, at = null, covered = 0, chord = 0;
  for (const seg of ctx.raxSnowBuildPileSegments(snap, 0, 1, 1200)) {
    const pts = seg.points;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      if (p.x >= x0 + R) continue;
      covered++;
      if (p.base - edge(p.x) > deepest) { deepest = p.base - edge(p.x); at = p; }
      if (k) {   // 节点之间是直线弦：高曲率处弦会落进卡片一点，量出来、钉住上限
        const q = pts[k - 1];
        if (q.x >= x0 + R || p.x >= x0 + R) continue;
        chord = Math.max(chord, (p.base + q.base) / 2 - edge((p.x + q.x) / 2));
      }
    }
  }
  assert.ok(covered >= 8, "前置：显示轮廓覆盖到角内（" + covered + " 个采样点）");
  assert.ok(deepest <= 0.25, "雪的底线压进卡片可见边角 " + deepest.toFixed(2) + "px @x=" + at.x.toFixed(1));
  assert.ok(chord <= 0.25, "节点之间的弦最多压进 " + chord.toFixed(3) + "px（不足半个设备像素）");
  /* 对照：宿主没写 corner-shape（或引擎不支持）时仍是圆弧，落点不变 */
  const circ = ctx.zuSnowCreatePiles([Object.assign({}, surface, { id: "c2", radii: { tl: R, tr: R, br: 0, bl: 0 } })], 24)[0];
  for (let i = 0; i < 400; i++) { circ.deposit(x0 + R + 6, 60); circ.relax(); }
  const cs = circ.snapshot();
  assert.deepEqual(plain(cs.radii), { tl: R, tr: R, br: 0, bl: 0 });
  for (let i = 0; i < cs.binEdges.length; i++) {
    const cx = centre(cs.binEdges, i);
    if (cx < x0 + R) assert.ok(Math.abs(cs.baseProfile[i] - (baseY + superDrop(R, 1 - (cx - x0) / R, 2))) < 1e-6, "圆弧列 " + i);
  }
  /* 遮挡物下沿（输入框卡片压在地面雪面上）：底角的 squircle 同样生效 */
  const ground = { id: "g", epoch: 1, kind: "floor", role: "ground", x0: 100, x1: 1100, top: 0, baseY: 664, legal: true,
    occluders: [{ role: "composer", x: 200, y: 600, width: 800, height: 60, radii: { tl: 0, tr: 0, br: 32, bl: 32, ebl: 4 } }] };   // 左下 squircle、右下圆弧
  const gs = ctx.zuSnowCreatePiles([ground], 24)[0].snapshot();
  const gi = gs.binEdges.findIndex((e) => e[0] <= 204.5 && e[1] > 204.5);
  const gap = 664 - (660 - superDrop(32, 1 - (centre(gs.binEdges, gi) - 200) / 32, 4));
  /* SnowFX 5.2 R4：宽遮挡物（输入卡片）底下的地面积雪容量＝基准−起伏——基准＝min(该列真实间隙, 卡片平底间隙)−2.5（再与厚度取小），
   * 起伏＝zuSnowUnderSway(面 id, 卡片 x, 卡片宽, 列中心, 基准)（幅度随基准自适应，只往下走）。卡片下角（squircle／圆弧）的真实间隙
   * 比平底大，基准取平底——圆角缺口留空，不再在两个下角各立一根尖角（R3 写法按上撬后的间隙填，真机形态下是 30px 的孤立尖角）。
   * 本夹具平底间隙 4px → 基准 1.5；左右两个下角同一口径，squircle 与圆弧在这里不再有差别。 */
  const flatGap = 664 - (600 + 60);
  const underCap = (snap, i, gapI) => { const base = Math.min(24, Math.max(0, Math.min(gapI, flatGap) - 2.5)); return Math.max(0, Math.min(base, base - ctx.zuSnowUnderSway(ground.id, 200, 800, centre(snap.binEdges, i), base))); };
  const swayL = ctx.zuSnowUnderSway(ground.id, 200, 800, centre(gs.binEdges, gi), 1.5);
  assert.ok(swayL >= 0 && swayL <= 1.5, "卡片底下的容量起伏在 0–1.5px（基准 1.5 的 0.5–1.5 幅度×场）：" + swayL);
  assert.ok(Math.abs(gs.capProfile[gi] - underCap(gs, gi, gap)) < 1e-6, "卡片左下角按平底间隙的基准减起伏（squircle 上撬的缺口留空）：" + gs.capProfile[gi]);
  const gri = gs.binEdges.findIndex((e) => e[0] <= 995.5 && e[1] > 995.5), gapR = 664 - (660 - superDrop(32, 1 - (1000 - centre(gs.binEdges, gri)) / 32, 2));
  assert.ok(Math.abs(gs.capProfile[gri] - underCap(gs, gri, gapR)) < 1e-6, "卡片右下角同一口径（圆弧缺口同样留空）：" + gs.capProfile[gri]);
  /* 遮挡物下沿的 squircle 本身仍生效：窄遮挡物（<120px，不走长条起伏）底下的容量＝真实间隙−2.5——左下 squircle 与左下圆弧
   * 在同一 x 上给出不同的间隙，容量随之不同。 */
  const narrowAt = (x0, n) => ctx.zuSnowCreatePiles([Object.assign({}, ground, { id: "gn" + x0 + n, occluders: [{ role: "composer", x: x0, y: 600, width: 80, height: 60, radii: { tl: 0, tr: 0, br: 32, bl: 32, ebl: n } }] })], 24)[0].snapshot();   /* n：左下角的超椭圆指数（4＝squircle，2＝圆弧） */
  const sq = narrowAt(460, 4), ar = narrowAt(460, 2), ni = (snap) => snap.binEdges.findIndex((e) => e[0] <= 464.5 && e[1] > 464.5);
  const gapSq = 664 - (660 - superDrop(32, 1 - (centre(sq.binEdges, ni(sq)) - 460) / 32, 4)), gapAr = 664 - (660 - superDrop(32, 1 - (centre(ar.binEdges, ni(ar)) - 460) / 32, 2));
  assert.ok(Math.abs(sq.capProfile[ni(sq)] - Math.max(0, gapSq - 2.5)) < 1e-6, "窄遮挡物左下 squircle：容量＝间隙−2.5：" + sq.capProfile[ni(sq)]);
  assert.ok(Math.abs(ar.capProfile[ni(ar)] - Math.max(0, gapAr - 2.5)) < 1e-6, "窄遮挡物左下圆弧：容量＝间隙−2.5：" + ar.capProfile[ni(ar)]);
  assert.ok(Math.abs(sq.capProfile[ni(sq)] - ar.capProfile[ni(ar)]) > 0.5, "squircle 与圆弧在同一列给出不同容量（" + sq.capProfile[ni(sq)].toFixed(2) + " vs " + ar.capProfile[ni(ar)].toFixed(2) + "）");
  /* 越界的指数不随行（与 05-host 的区间一致）；drop 对越界的 u 夹取 */
  const bad = ctx.zuSnowCreatePiles([Object.assign({}, surface, { id: "bad", radii: { tl: R, tr: R, br: 0, bl: 0, etl: 1e300, etr: 0.5 } })], 24)[0].snapshot();
  assert.deepEqual(plain(bad.radii), { tl: R, tr: R, br: 0, bl: 0 });
  for (const u of [-1, 0, 0.5, 1, 1.5]) assert.equal(ctx.zuSnowCornerDrop(32, u, 4), ctx.zuSnowCornerDrop(32, Math.max(0, Math.min(1, u)), 4), "u=" + u);
});
