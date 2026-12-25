"use strict";
/* SnowFX 5.1 · Living Snow World（goal 专项十 §10）：CPU MLS-MPM 的真实渲染消费与排水守恒。
 *
 * P0-07：drawSnapshot().patch 产出后必须被两条渲染路径消费（本文件做物理视图契约＋渲染侧静态守卫；
 * 真实画面证据在隔离实例验收）；P0-13：deposit 拒收不再被无声忽略（stats.lost + 钩子层 historicCapLoss）；
 * P1-05：排水读写缓冲挂 patch 复用。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function loadPhys(exported) {
  const source = PHYS.map((name) => pack.fragmentSource(name)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}
const srcOf = (name) => pack.fragmentSource(name);

test("MPM 视图进 drawSnapshot：铲车作业期间 patch 带真实材料点（位置在局部域内、质量守恒），结束后消失", () => {
  const api = loadPhys(["zuSnowCreateSimulation"]);
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 44, rng: lcg(5150), snowBody: true, surfaces: SURF });
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  /* 造一条厚雪带（96px patch 阈值：前方均厚 ≥5px）：宽 140px、多列喂雪 */
  for (let x = 80; x <= 220; x += 4) for (let r = 0; r < 3; r++) sim.spawn({ x, y: 120, vx: 0, vy: 900, mass: 26, layer: 0, region: 0 });
  for (let i = 0; i < 90; i++) sim.advance(1 / 60);
  const mid = sim.surfaceSample(0, 150);
  assert.ok(mid && mid.floor - mid.top >= 5, "作业带雪厚达标：" + (mid ? (mid.floor - mid.top).toFixed(1) : "null"));
  assert.equal(sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" }), true);
  assert.equal(sim.requestPlow("manual", 0), true, "铲车出发");
  let seen = null, seenPos = null, seenMass = null;
  for (let i = 0; i < 60 * 12 && sim.snapshot().plow; i++) {
    sim.advance(1 / 60);
    const draw = sim.drawSnapshot();
    if (draw.patch && !seen) {
      seen = draw.patch;
      seenPos = Array.from(seen.positions.slice(0, seen.count * 2));
      seenMass = Array.from(seen.masses.slice(0, seen.count));
    }
  }
  assert.ok(seen, "作业期间 drawSnapshot().patch 出现过");
  assert.ok(seen.count >= 8, "材料点数 ≥ 布点下限：" + seen.count);
  assert.ok(seen.x1 - seen.x0 === 96, "patch 域宽 96");
  let posOk = true, massSum = 0, behindSum = 0;
  for (let i = 0; i < seen.count; i++) {
    const px = seenPos[i * 2], py = seenPos[i * 2 + 1];
    if (!(px >= 0 && px <= 96 && py >= 0 && py <= 56 && Number.isFinite(px) && Number.isFinite(py))) posOk = false;
    if (!(seenMass[i] > 0 && Number.isFinite(seenMass[i]))) massSum = NaN;
    else massSum += seenMass[i];
    /* SnowFX 5.2 连续载重：车后（已被铲斗越过）的材料点质量已转交铲斗，不在视图的 active 质量里。 */
    if (Number.isFinite(seen.bladeX) && (seen.dir > 0 ? px < seen.bladeX : px > seen.bladeX)) behindSum += seenMass[i];
  }
  assert.ok(posOk, "材料点位置全部有限且在局部域 96×56 内");
  assert.ok(Math.abs(massSum - behindSum - seen.mass) < Math.max(1e-6, seen.mass * 1e-6), "视图质量＝铲前材料点质量和（车后的已转交铲斗）：" + massSum.toFixed(3) + " - " + behindSum.toFixed(3) + " vs " + seen.mass.toFixed(3));
  assert.ok(!sim.drawSnapshot().patch, "铲车结束后 patch 视图消失");
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= led.input * 0.001, "全程账本闭合：" + led.error.toExponential(2));
});

test("drain 守卫（P0-13／P1-05）：deposit 拒收计入 stats.lost 不再无声消失；缓冲挂 patch 复用", () => {
  const api = loadPhys(["zuMpmCreatePatchManager"]);
  const deposits = [];
  let refuse = false;
  const mgr = api.zuMpmCreatePatchManager({
    extract: function (region, l, r) { return 500; },
    deposit: function (region, x, m, req) { deposits.push({ x, m }); return !refuse; },
    thicknessAt: function () { return 20; },
    floorAt: function () { return 100; }
  });
  const plow = { vm: "plowing", dir: 1, front: 50, region: 0, scale: 1, style: "classic", x: 10 };
  assert.equal(mgr.maybeActivate(plow), true, "patch 激活");
  const bufA = mgr.step(1 / 60, plow);
  const toBladeA = bufA.toBlade;   /* 视图对象跨步复用（P2-8），连续载重的增量要当场记下 */
  assert.ok(bufA && bufA.positions instanceof Float64Array && bufA.masses instanceof Float64Array, "活动视图 positions／masses 是真实缓冲（修：原来存的是 readXxx 的返回值 count）");
  const sameBuf = mgr.step(1 / 60, Object.assign({}, plow, { front: 100 }));
  const toBladeB = sameBuf.toBlade;
  assert.equal(sameBuf.positions, bufA.positions, "positions scratch 缓冲复用（P1-05）");
  assert.equal(sameBuf.masses, bufA.masses, "masses scratch 缓冲复用");
  /* 车头停在域中部（world x=100）：上一步已把车后的质量连续转交铲斗（视图的 toBlade）；排水只补差额，
   * 车前（x≥100）聚合列回写 deposit；全拒收时计入 lost。main #1031 复审后 drain 返回 { toBlade, lost }。 */
  const transferred = toBladeA + toBladeB;
  assert.ok(transferred > 0, "车后质量在物理步里连续转交铲斗：" + transferred.toFixed(2));
  assert.ok(mgr.totalMass < 500, "已转交的部分不在 patch 的 active 质量里：" + mgr.totalMass.toFixed(2));
  refuse = true;
  const drained = mgr._test.drain("timeout");
  assert.ok(drained.toBlade + transferred > 0, "车后质量转交铲斗（连续＋排水补差额）：" + (drained.toBlade + transferred).toFixed(2));
  assert.ok(deposits.length > 0, "车前聚合列回写过 deposit");
  const lost = drained.lost;
  const depositSum = deposits.reduce((s, d) => s + d.m, 0);
  assert.ok(Math.abs(lost - depositSum) < 1e-9, "拒收量＝drain.lost（P0-13）：" + lost.toFixed(3) + " vs " + depositSum.toFixed(3));
  assert.ok(Math.abs(drained.toBlade + transferred + lost - 500) < 0.5, "质量去向闭合（toBlade＋lost ≈ 提取量）");
});

test("渲染消费静态守卫（P0-07／SnowFX 5.2）：两条后端都把 snapshot.patch 的 positions／masses 投影成连续雪浪，几何、路径、配色只来自 39", () => {
  const canvasSrc = srcOf("11-render"), gpuSrc = srcOf("42-scene"), displaySrc = srcOf("39-snow-display");
  for (const [name, src] of [["11-render (Canvas2D)", canvasSrc], ["42-scene (GPU)", gpuSrc]]) {
    assert.ok(src.includes("snapshot.patch") || src.includes("snapshot && snapshot.patch"), name + " 读取 drawSnapshot().patch");
    assert.ok(/raxSnowWaveOutline\((patch|pv)\)/.test(src), name + " 经共享几何 raxSnowWaveOutline 消费材料点位置与质量（禁均一白点）");
    assert.ok(src.includes("raxSnowWavePath("), name + " 路径只经共享 raxSnowWavePath");
    assert.ok(src.includes("raxSnowWavePaint("), name + " 配色只经共享 raxSnowWavePaint");
    assert.ok(!/fillRect\(pworld|mpmGfx\.rect\(/.test(src), name + " 不再逐点画小方块");
    assert.ok(!src.includes("floorY - (56 -"), name + " 不再硬编码 patch 域高 56");
    assert.ok(src.includes("onRendered("), name + " 提交几何后回报有效消费");
  }
  assert.ok(displaySrc.includes("patch.floorY - patch.patchHeight"), "共享几何读 patchHeight（紧凑 positions、不硬编码域高）");
  assert.ok(displaySrc.includes("patch.positions[i * 2") && displaySrc.includes("mass[i]"), "共享几何读紧凑 positions 与 masses");
  assert.ok(displaySrc.includes("patch.floorY - patch.patchHeight + patch.positions[i * 2 + 1]"), "逐点换算 raxSnowPatchToWorld 仍读 patchHeight 与紧凑 positions");
  assert.ok(gpuSrc.includes("syncMpm(snap)"), "GPU render 序列接入 syncMpm");
});
test("P1-01／P1-02／P1-03：雪浪随负载连续增长（去 32 封顶）；faceDir 全程恒等行进方向；自然驶离不留残影", () => {
  const api = loadPhys(["zuSnowCreateSimulation"]);
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 44, rng: lcg(5151), snowBody: true, surfaces: SURF });
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  for (let x = 80; x <= 260; x += 4) for (let r = 0; r < 3; r++) sim.spawn({ x, y: 120, vx: 0, vy: 900, mass: 26, layer: 0, region: 0 });
  for (let i = 0; i < 90; i++) sim.advance(1 / 60);
  assert.equal(sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" }), true);
  assert.equal(sim.requestPlow("manual", 0), true, "铲车出发");
  let maxWave = 0, faceOk = true, waveSamples = [];
  for (let i = 0; i < 60 * 15 && sim.snapshot().plow; i++) {
    sim.advance(1 / 60);
    const plow = sim.snapshot().plow;
    if (!plow) break;
    if (plow.faceDir !== plow.dir) faceOk = false;
    if (plow.waveMass > maxWave) maxWave = plow.waveMass;
    if (i % 30 === 0) waveSamples.push(plow.waveMass);
  }
  assert.ok(faceOk, "faceDir 全程恒等行进方向（倒车不掉头，P1-02）");
  assert.ok(maxWave > 32, "雪浪突破旧 32 封顶随负载连续增长（P1-01）：" + maxWave.toFixed(1));
  const uniq = waveSamples.filter((v, i) => i > 0 && v > waveSamples[i - 1]).length;
  assert.ok(uniq > 0, "负载爬升段浪量单调有增长：" + waveSamples.map((v) => v.toFixed(1)).join("→"));
  for (let i = 0; i < 60 * 8 && sim.snapshot().plow; i++) sim.advance(1 / 60);
  assert.ok(!sim.snapshot().plow, "作业结束");
  for (let i = 0; i < 30; i++) sim.advance(1 / 60);
  assert.equal(sim.snapshot().plowExit, null, "自然驶离不留残影（旧 0.72s 俯冲／0.3s 淡出退役，P1-03）");
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= led.input * 0.001, "账本闭合：" + led.error.toExponential(2));
});
