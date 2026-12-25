"use strict";
/* SnowFX 5.2 · 质量守恒与材料（第十四、十节）：统一质量权威、单次完整铲雪循环相对误差 ≤0.5%、四种材料差异与数值审计。
 * 账本（10 的 ledger）：input＝active＋pile＋balls＋snowmen＋escaped＋capLoss＋retired＋cleared。
 * active 桶含：在途雪片、铲斗实持质量 bladeLoad、MPM patch 内未转交的质量（连续载重已转交的部分不双计）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function load(names, exported, extra) {
  const globals = Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {});
  const keys = Object.keys(globals);
  return new Function(...keys, names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const W = 1000, H = 600;
const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, occluders: [] }];
const SV = { x: 0, y: 0, width: W, height: H };
function duneSim(seed, laneDepth, simOpts, gpu) {
  const sim = load(PHYS, ["zuSnowCreateSimulation"]).zuSnowCreateSimulation(Object.assign({ width: W, height: H, maxDepth: 44, rng: lcg(seed), snowBody: true, surfaces: SURF, snowViewport: SV, gpu: gpu || null }, simOpts || {}));
  sim.setGeometry(SURF, { width: W, height: H }, SV);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  if (laneDepth > 0) for (let x = 380; x < 630; x += 3) sim.spawn({ x, y: 100, vx: 0, vy: 3000, mass: laneDepth * 3, layer: 0, region: 0 });
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  return sim;
}
function trip(sim, watch) {
  assert.equal(sim.requestPlow("manual", 0), true);
  let steps = 0, peak = 0, patchSteps = 0;
  while (sim.snapshot().plow && steps < 60 * 40) {
    sim.advance(1 / 60); steps++;
    const p = sim.snapshot().plow;
    if (!p) break;
    if (p.bladeLoad > peak) peak = p.bladeLoad;
    if (sim.drawSnapshot().patch) patchSteps++;
    if (watch) watch(sim, p, steps);
  }
  assert.equal(sim.snapshot().plow, null, "一趟跑完：" + (steps / 60).toFixed(1) + "s");
  return { steps, peak, patchSteps, ledger: sim.ledger() };
}

test("单次完整铲雪循环：账本相对误差 ≤0.5%，且搬动的雪损耗 ≤0.5%（patch 活动期每一步账本都闭合）", () => {
  const sim = duneSim(5240, 16);
  const before = sim.ledger();
  let maxRelErr = 0, minActiveSeen = Infinity;
  const t = trip(sim, (s) => {
    const l = s.ledger();
    maxRelErr = Math.max(maxRelErr, Math.abs(l.error) / Math.max(1, l.input));
    minActiveSeen = Math.min(minActiveSeen, l.active);
  });
  assert.ok(t.patchSteps > 30, "这一趟里 MPM patch 真实参与：" + t.patchSteps + " 步");
  assert.ok(t.peak > 500, "铲斗载过雪：" + t.peak.toFixed(0));
  /* 0.5% 是规格（SnowFX 5.2 第十四节）给「单次完整铲雪循环」的守恒口径；实测在 1e-12 量级，阈值留足余量。 */
  assert.ok(maxRelErr <= 0.005, "循环中每一步账本相对误差 ≤0.5%（规格口径）：" + maxRelErr.toExponential(2));
  assert.ok(minActiveSeen >= -1e-9, "active 桶不负（连续载重不双计）：" + minActiveSeen);
  const after = t.ledger;
  const lost = (after.cleared - before.cleared) + (after.capLoss - before.capLoss) + (after.retireLoss - before.retireLoss);
  assert.ok(lost <= t.peak * 0.005, "整趟循环的损耗（清除＋容量＋离场）≤ 峰值斗载的 0.5%：" + lost.toExponential(2) + "/" + t.peak.toFixed(0));
  assert.ok(Math.abs(after.pile - before.pile) <= Math.max(1e-6, before.pile * 0.005), "雪留在面上（从车道搬到丘脚）：" + (after.pile - before.pile).toExponential(2));
});

test("连续三趟（方向交替）账本始终闭合，雪面总质量不变", () => {
  const sim = duneSim(5241, 18);
  const l0 = sim.ledger();
  let added = 0;
  for (let k = 0; k < 3; k++) {
    const t = trip(sim);
    assert.ok(Math.abs(t.ledger.error) <= Math.max(1e-6, t.ledger.input * 1e-9), "第 " + (k + 1) + " 趟后账本闭合：" + t.ledger.error.toExponential(2));
    for (let x = 300; x < 700; x += 50) { sim.spawn({ x, y: 100, vx: 0, vy: 3000, mass: 18 * 50, layer: 0, region: 0 }); added += 18 * 50; }   /* 车道再积雪 */
    for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  }
  const l = sim.ledger();
  assert.equal(l.cleared, 0, "三趟没有雪被记为清除");
  assert.ok(Math.abs((l.pile - l0.pile) - (added - (l.capLoss - l0.capLoss) - (l.retireLoss - l0.retireLoss) - (l.escaped - l0.escaped))) <= 1e-6,   /* 雪面增量＝其间新落的雪－损耗：搬动不改变总量 */
    "雪面增量＝新降的雪－损耗：" + (l.pile - l0.pile).toFixed(3) + " vs " + (added - (l.capLoss - l0.capLoss) - (l.retireLoss - l0.retireLoss)).toFixed(3));
  assert.ok(l.capLoss - l0.capLoss <= added * 0.05, "容量损耗 ≤5%：" + (l.capLoss - l0.capLoss).toFixed(2));
});

test("求解器数值审计：随机受力 2000 子步——质量精确守恒、无 NaN、速度有界、形变不翻面", () => {
  const m = load(["02-core", "17-mpm-solver"], ["zuMpmCreateSolver"]);
  const rnd = lcg(5242);
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 1024, gravity: 980, groundY: 50 });
  for (let k = 0; k < 1024; k++) s.setParticle(k, 8 + (k % 64) * 1.6, 46 - Math.floor(k / 64) * 2.2, (rnd() - 0.5) * 40, -rnd() * 30, 1, k & 1, 1);
  const mass0 = s.totalMass();
  const pos = new Float64Array(2048), vel = new Float64Array(2048);
  let minTrace = Infinity, maxSpeed = 0, bad = 0;
  for (let sub = 0; sub < 2000; sub++) {
    if (sub % 97 === 0) s.setBlade(sub % 194 === 0 ? 10 : 100, 24, (sub % 194 === 0 ? 1 : -1) * (40 + rnd() * 200), rnd() * 0.9);
    const plan = s.suggestDt(1 / 60, 4);
    s.stepPlan(plan.dt, plan.substeps);
    s.readPositions(pos); s.readVelocities(vel);
    for (let k = 0; k < 1024; k++) {
      if (!Number.isFinite(pos[k * 2]) || !Number.isFinite(pos[k * 2 + 1]) || !Number.isFinite(vel[k * 2]) || !Number.isFinite(vel[k * 2 + 1])) bad++;
      maxSpeed = Math.max(maxSpeed, Math.hypot(vel[k * 2], vel[k * 2 + 1]));
    }
    if (sub % 50 === 0) for (let k = 0; k < 1024; k += 7) { const f = s.debugParticle(k); minTrace = Math.min(minTrace, f[4] + f[7]); }
  }
  assert.equal(bad, 0, "没有非有限值");
  assert.ok(Math.abs(s.totalMass() - mass0) < 1e-6, "质量精确守恒：" + (s.totalMass() - mass0).toExponential(2));
  assert.ok(maxSpeed <= 480.001, "速度不超过上限：" + maxSpeed.toFixed(1));
  assert.ok(minTrace > 0.3, "抽样粒子的形变迹全程为正：" + minTrace.toFixed(2));
  assert.equal(s.stats().resets, 0, "没有被安全岛重置的粒子");
});

/* ── 四种材料 ── */
function materialResponse(mat) {
  const m = load(["02-core", "17-mpm-solver"], ["zuMpmCreateSolver"]);
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: 50 });
  for (let k = 0; k < 256; k++) s.setParticle(k, 24 + (k % 16) * 1.5, 14 + Math.floor(k / 16) * 1.5, 0, 0, 1, mat, 1);
  const plan = s.suggestDt(1 / 60, 4);
  const pos = new Float64Array(512), vel = new Float64Array(512);
  let jpAbs = 0, maxSpeed = 0, minTrace = Infinity;
  for (let i = 0; i < 60; i++) {
    s.stepPlan(plan.dt, plan.substeps);
    s.readVelocities(vel);
    for (let k = 0; k < 256; k++) { maxSpeed = Math.max(maxSpeed, Math.hypot(vel[k * 2], vel[k * 2 + 1])); const f = s.debugParticle(k); jpAbs += Math.abs(f[12] - 1); minTrace = Math.min(minTrace, f[4] + f[7]); }
  }
  s.readPositions(pos);
  let minX = Infinity, maxX = -Infinity, maxH = 0;
  for (let k = 0; k < 256; k++) { minX = Math.min(minX, pos[k * 2]); maxX = Math.max(maxX, pos[k * 2]); maxH = Math.max(maxH, 50 - pos[k * 2 + 1]); }
  return { plan, jpAbs, maxSpeed, minTrace, spread: maxX - minX, maxH, mass: s.totalMass(), mat: s.debugParticle(0)[14], resets: s.stats().resets };
}

test("四种材料：同一块雪落地，新雪／压实雪／湿雪／冰壳雪的塑性功、摊开程度、时间步各不相同；每一种都数值稳定", () => {
  const api = load(["02-core", "17-mpm-solver"], ["ZU_MPM_MATERIALS", "ZU_MPM_MATERIAL_ORDER"]);
  assert.deepEqual(api.ZU_MPM_MATERIAL_ORDER, ["powder", "packed", "wet", "crust"], "材料序＝材料点 mat 字段取值");
  for (const name of api.ZU_MPM_MATERIAL_ORDER) {
    const mm = api.ZU_MPM_MATERIALS[name];
    for (const key of ["E0", "nu", "thetaC", "thetaS", "hardening"]) assert.ok(Number.isFinite(mm[key]) && mm[key] > 0, name + "." + key);
    assert.ok(mm.thetaS > 0 && mm.thetaS < mm.thetaC, name + " 塑性窗合理（膨胀窗不大于压缩窗）");
  }
  const r = [0, 1, 2, 3].map(materialResponse);
  for (let i = 0; i < 4; i++) {
    assert.equal(r[i].mat, i, "材料号落在材料点上");
    assert.ok(Math.abs(r[i].mass - 256) < 1e-6 && r[i].resets === 0 && r[i].maxSpeed <= 480.001 && r[i].minTrace > 0.3, "材料 " + i + " 稳定：质量守恒、无重置、速度有界、不翻面");
    assert.ok(Number.isFinite(r[i].jpAbs) && Number.isFinite(r[i].spread));
  }
  const works = r.map((x) => x.jpAbs);
  assert.ok(new Set(works.map((w) => w.toFixed(0))).size === 4, "四种材料的塑性功两两不同：" + works.map((w) => w.toFixed(0)).join(" / "));
  assert.ok(r[3].jpAbs < r[2].jpAbs && r[2].jpAbs < r[1].jpAbs && r[1].jpAbs < r[0].jpAbs, "越硬的材料塑性功越小（新雪 > 压实雪 > 湿雪 > 冰壳雪）");
  assert.ok(r[3].spread > r[0].spread + 1 && r[3].maxH > r[0].maxH, "冰壳雪落地更「脆」：摊得更开、弹得更高");
  assert.ok(r[0].plan.dt === r[1].plan.dt, "新雪与压实雪的时间步与旧实现相同（压实雪恒在 CFL 集合里）");
  assert.ok(r[2].plan.dt < r[1].plan.dt && r[3].plan.dt < r[2].plan.dt, "湿雪、冰壳雪的时间步更小（波速更快）");
  /* 非法材料号按新雪。 */
  const m = load(["02-core", "17-mpm-solver"], ["zuMpmCreateSolver"]);
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 8, gravity: 0, groundY: 50 });
  s.setParticle(0, 30, 30, 0, 0, 1, 9, 1); s.setParticle(1, 31, 30, 0, 0, 1, -1, 1); s.setParticle(2, 32, 30, 0, 0, 1, undefined, 1);
  assert.deepEqual([0, 1, 2].map((i) => s.debugParticle(i)[14]), [0, 0, 0], "越界／负数／缺省材料号都落回新雪");
});

test("补丁按铲刀前雪的真实状态选材：新雪车道→新雪（重载升为压实雪）；融雪条件→湿雪；判据按压实度分档", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation", "zuSnowPlowMaterial", "ZU_SNOW_DENSITY_MAX"]);
  const MAX = api.ZU_SNOW_DENSITY_MAX;
  assert.deepEqual([1, 1 + 0.2 * (MAX - 1), 1 + 0.3 * (MAX - 1), 1 + 0.8 * (MAX - 1), NaN, undefined].map((d) => api.zuSnowPlowMaterial(d, false)), [0, 0, 1, 3, 0, 0], "压实度 <0.25 新雪、0.25–0.7 压实雪、≥0.7 冰壳雪；无效密度按新雪");
  assert.equal(api.zuSnowPlowMaterial(1, true), 2, "融雪条件下一律湿雪");
  const fresh = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 44, rng: lcg(5243), snowBody: true, surfaces: SURF, snowViewport: SV });
  fresh.setGeometry(SURF, { width: W, height: H }, SV);
  fresh.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  fresh.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  for (let x = 380; x < 630; x += 3) fresh.spawn({ x, y: 100, vx: 0, vy: 3000, mass: 14 * 3, layer: 0, region: 0 });
  for (let i = 0; i < 40; i++) fresh.advance(1 / 60);
  const seen = new Set();
  /* 补丁在作业态激活；卸雪／抬斗时它可能还活着（材料是激活时定的），只在作业态核对。 */
  const working = (p) => p.vm === "accel" || p.vm === "plowing" || p.vm === "heavy";
  trip(fresh, (sim, p) => { const d = sim.debugStats(); if (d.mpmActive && working(p)) { seen.add(d.mpmMaterial); assert.ok(d.mpmMaterial === 0 || (d.mpmMaterial === 1 && p.vm === "heavy"), "新雪车道：材料＝新雪，重载时才升为压实雪（状态 " + p.vm + " 材料 " + d.mpmMaterial + "）"); } });
  assert.ok(seen.has(0), "新雪车道的补丁用过新雪材料：" + [...seen].join(","));
  const wet = duneSim(5243, 14, { melt: true });
  let sawWet = false;
  trip(wet, (sim) => { const d = sim.debugStats(); if (d.mpmActive && d.mpmMaterial === 2) sawWet = true; });
  assert.ok(sawWet, "融雪条件下补丁材料＝湿雪");
});
