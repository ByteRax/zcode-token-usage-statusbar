"use strict";
/* SnowFX 5.2 R2 · P1-03 —— 物理输入历史与精确重放（Mock 层）。
 *
 * 缺陷：GPU 主求解的接管补步用「当前铲刃速度 × 落后步数」估计式回拨——铲车有加减速（PLOW_ACCEL/DECEL）、重载阻力、
 * 抬斗、CFL 自适应子步数与不同步长，落后的每一步真实输入各不相同，估计式还原的状态与真实走过的差几十 px，
 * 收尾分类（车后／车前、deposit 的 8px bin、toBlade）随之整体错位。
 * 修复：22-mpm-history 记录每个成功推进的物理步的真实输入（固定容量 TypedArray 环形缓冲），接管补步与最终收尾
 * 共用 zuMpmReplaySteps 按当时的真实输入逐步重放；17 的 importState 补全材料号与材料参数并新增 exportState／
 * validateState。本文件在「未改的生产代码」上先红（缺 22／23 分片与 17 的新 API 时逐例报红），修后跑绿。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");
const pack = require("./helpers/theme-pack-load.cjs");

const DT = 1 / 60;
const settle = () => new Promise((r) => setImmediate(r));

/* 装载 17+18+19（＋本批新分片 22／23，尚未落盘时跳过——先红阶段按缺名字逐例报红，而不是整文件装载失败）。 */
const EXPORTS = ["zuGpuMpmCreate", "zuMpmCreateSolver", "zuMpmCreatePatchManager", "zuMpmCreateHistory", "zuMpmReplaySteps",
  "zuMpmFinalizePlan", "zuMpmCreateFinalizer", "ZU_MPM_PARTICLE_FLOATS", "ZU_MPM_PATCH_W", "ZU_MPM_PATCH_MAX_DEPTH"];
function loadModules() {
  const shards = ["17-mpm-solver", "18-mpm-patches", "19-gpu-mpm", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "48-render-report"];   /* 24／48：18 的硬依赖（整合修订） */
  const present = [];
  for (const n of shards) { try { pack.fragmentSource(n); present.push(n); } catch (e) { /* 分片未落盘（先红阶段） */ } }
  const source = present.map((n) => pack.fragmentSource(n)).join("\n");
  const factory = new Function("GPUShaderStage", "GPUBufferUsage", "GPUMapMode", source +
    "\nvar __o = {};\n[" + EXPORTS.map((n) => JSON.stringify(n)).join(",") + "].forEach(function (k) { try { __o[k] = eval(k); } catch (e) { __o[k] = undefined; } });\nreturn __o;");
  return factory(fakeGpu.GPU_STAGES, fakeGpu.GPU_USAGE, { READ: 1 });
}

/* 固定初始布点（确定性）：两行 32 点、质量 1（F32 精确，检查点往返无损）。 */
function fillSolver(solver, rows) {
  let k = 0;
  for (let r = 0; r < (rows || 2); r++) {
    for (let c = 0; c < 16; c++) solver.setParticle(k++, 10 + c * 2, 40 - r * 2, 0, 0, 1, 0, 1);
  }
  return k;
}
/* 一段真实感输入：加减速、反向、抬斗（scale 变）、变子步、变步长。 */
function inputSeq() {
  return [
    { vx: 0, scale: 1, dt: DT, sub: 2 }, { vx: 60, scale: 1, dt: DT, sub: 3 }, { vx: 120, scale: 1.4, dt: DT, sub: 4 },
    { vx: 180, scale: 1.4, dt: DT, sub: 5 }, { vx: 240, scale: 1, dt: DT, sub: 6 }, { vx: 180, scale: 1, dt: DT, sub: 6 },
    { vx: 90, scale: 1, dt: 1 / 45, sub: 4 }, { vx: 0, scale: 1, dt: 1 / 45, sub: 3 }, { vx: -70, scale: 1, dt: DT, sub: 3 },
    { vx: -140, scale: 1, dt: DT, sub: 4 }, { vx: -70, scale: 1.3, dt: DT, sub: 5 }, { vx: 0, scale: 1.3, dt: DT, sub: 4 }
  ];
}
/* 把一段输入喂给一个求解器（setBlade＋stepPlan），可选逐步记进 history。返回规划列表。 */
function drive(solver, hist, x0, steps, from) {
  const plans = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], sid = (from || 0) + i + 1;
    solver.setBlade(20 + i * s.vx * s.dt, 50 - 26 * s.scale, s.vx, 0.58, s.vx < 0 ? -1 : 1);
    solver.stepPlan(s.dt / s.sub, s.sub);
    plans.push({ stepId: sid, dt: s.dt, substeps: s.sub, dtSub: s.dt / s.sub, bladeX: 20 + i * s.vx * s.dt, bladeTop: 50 - 26 * s.scale,
      bladeVx: s.vx, bladeTan: 0.58, dir: s.vx < 0 ? -1 : 1, materialId: 0, boundaryState: 0, impulseX: 0, impulseY: 0 });
    if (hist) assert.equal(hist.record(sid, plans[i]), true, "record 第 " + sid + " 步");
  }
  return plans;
}

test("历史缓冲：固定容量环形、字段快照、range／coverage／reset 契约", () => {
  const m = loadModules();
  assert.equal(typeof m.zuMpmCreateHistory, "function", "22-mpm-history 未装载");
  const h = m.zuMpmCreateHistory();
  assert.equal(h.capacity, 16, "缺省容量 16＝接管上限 8＋收尾等待 3＋余量");
  assert.deepEqual(h.range(), { oldest: -1, newest: -1, count: 0 }, "空历史");
  assert.deepEqual(h.coverage(0, 5), { replayable: 0, missing: 5 }, "空历史全覆盖缺");
  const inp = { dt: DT, substeps: 4, dtSub: DT / 4, bladeX: 3.5, bladeTop: 24, bladeVx: 90, bladeTan: 0.58, dir: 1, materialId: 2, boundaryState: 0, impulseX: 0, impulseY: 0 };
  assert.equal(h.record(1, inp), true);
  inp.bladeVx = 999; inp.materialId = 3;                                   // 记录后改输入对象：缓冲里必须是快照
  const out = {};
  assert.equal(h.get(1, out), out, "get 返回 out 本体");
  assert.equal(out.bladeVx, 90, "字段是记录时的快照，不持有调用方对象");
  assert.equal(out.materialId, 2);
  assert.equal(out.dtSub, DT / 4);
  assert.equal(h.get(2, out), null, "缺步返回 null");
  for (let s = 2; s <= 16; s++) h.record(s, { dt: DT, substeps: 1, bladeX: s, bladeVx: 10 });
  assert.deepEqual(h.range(), { oldest: 1, newest: 16, count: 16 });
  h.record(17, { dt: DT, substeps: 1, bladeX: 17, bladeVx: 10 });
  assert.deepEqual(h.range(), { oldest: 2, newest: 17, count: 16 }, "满后挤掉最老的");
  assert.deepEqual(h.coverage(1, 17), { replayable: 16, missing: 0 }, "(1,17] 从 2 起连续可重放");
  assert.deepEqual(h.coverage(0, 17), { replayable: 0, missing: 17 }, "起点步（0+1=1）已被挤出：从这里无法重放，全记缺");
  assert.deepEqual(h.coverage(20, 17), { replayable: 0, missing: 0 }, "空区间");
  assert.equal(h.has(17), true); assert.equal(h.has(1), false);
  h.record(17, { dt: DT, substeps: 2, bladeX: 18, bladeVx: 20 });
  assert.equal(h.range().count, 16, "同一步重记录是覆盖不是新增");
  const o2 = {}; h.get(17, o2);
  assert.equal(o2.bladeX, 18, "覆盖生效");
  h.reset();
  assert.deepEqual(h.range(), { oldest: -1, newest: -1, count: 0 });
  assert.equal(h.has(17), false);
  const small = m.zuMpmCreateHistory(4);
  assert.equal(small.capacity, 4);
  assert.equal(m.zuMpmCreateHistory(0).capacity, 16, "非法容量回缺省");
  assert.equal(small.record(1, { dt: 0, substeps: 1 }), false, "dt 非法不记");
  assert.equal(small.record(NaN, { dt: DT }), false, "stepId 非法不记");
});

test("重放器：按记录的真实输入逐步 stepPlan；缺步不伪造、只重放连续后缀并如实报缺", () => {
  const m = loadModules();
  assert.equal(typeof m.zuMpmReplaySteps, "function", "zuMpmReplaySteps 未装载");
  const mk = () => { const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 64, gravity: 980, groundY: 50 }); fillSolver(s); return s; };
  const h = m.zuMpmCreateHistory(16);
  const sub = mk();
  const sub0 = sub.stats().substeps;
  drive(sub, h, 200, inputSeq());               // 被重放解：推进＋记录
  const r = m.zuMpmReplaySteps(sub, h, 0, 0);
  assert.deepEqual({ replayed: r.replayed, missing: r.missing, truncated: r.truncated }, { replayed: 0, missing: 0, truncated: false }, "空区间不重放");
  /* 从头全量重放前 6 步：与只走 6 步的参考解逐位一致（同一起点、同一输入、确定性求解器）。 */
  const ref6 = mk();
  drive(ref6, null, 200, inputSeq().slice(0, 6));
  const fresh = mk();
  const r6 = m.zuMpmReplaySteps(fresh, h, 0, 6);
  assert.equal(r6.replayed, 6); assert.equal(r6.missing, 0); assert.equal(r6.truncated, false);
  for (let i = 0; i < fresh.count; i++) assert.deepEqual(Array.from(fresh.debugParticle(i)), Array.from(ref6.debugParticle(i)), "重放 6 步后与参考解逐位一致（点 " + i + "）");
  assert.equal(fresh.stats().maxSpeed, ref6.stats().maxSpeed, "CFL 速度统计也一致");
  /* 缺步（历史溢出）：容量 8 只留后 8 步——从头重放只走连续后缀，缺失如实上报，绝不伪造输入。 */
  const h8 = m.zuMpmCreateHistory(8);
  const steps = inputSeq();
  drive(mk(), h8, 200, steps);
  const cov = h8.coverage(0, 12);
  assert.deepEqual({ replayable: cov.replayable, missing: cov.missing }, { replayable: 0, missing: 12 }, "起点步（0+1=1）已挤出：从这里一步都续不上");
  const s2 = mk(), before = s2.stats().substeps;
  const r8 = m.zuMpmReplaySteps(s2, h8, 0, 12);
  assert.deepEqual({ replayed: r8.replayed, missing: r8.missing, truncated: r8.truncated }, { replayed: 0, missing: 12, truncated: true }, "第一缺步在最老端：一步都不能重放");
  assert.equal(s2.stats().substeps, before, "缺步段求解器原地不动");
  const rTail = m.zuMpmReplaySteps(s2, h8, 4, 12);
  assert.deepEqual({ replayed: rTail.replayed, missing: rTail.missing, truncated: rTail.truncated }, { replayed: 8, missing: 0, truncated: false }, "(4,12] 连续可重放");
  const rMid = m.zuMpmReplaySteps(s2, h8, 0, 5);
  assert.deepEqual({ replayed: rMid.replayed, missing: rMid.missing, truncated: rMid.truncated }, { replayed: 0, missing: 5, truncated: true }, "起点步缺失：不越缺伪造");
  assert.equal(sub.stats().substeps - sub0, steps.reduce((a, s) => a + s.sub, 0), "重放只经 stepPlan 推进求解器");
});

test("重放确定性：检查点＋历史重放与手工续算逐位一致（变 vx／变 top／变子步／变步长）", () => {
  const m = loadModules();
  const probe = m.zuMpmCreateSolver({ gridW: 8, gridH: 4, dx: 2.5, capacity: 8 });
  assert.equal(typeof probe.exportState, "function", "17 缺 exportState");
  assert.equal(typeof probe.validateState, "function", "17 缺 validateState");
  const steps = inputSeq(), K = 5;
  const cfg = { gridW: 48, gridH: 24, dx: 2.5, capacity: 64, gravity: 980, groundY: 50 };
  const hist = m.zuMpmCreateHistory(16);
  /* 全量参考解：先走 K 步导出检查点，再原路走完——它既是参考，也证明检查点确是第 K 步的状态。 */
  const refAll = m.zuMpmCreateSolver(cfg);
  fillSolver(refAll);
  for (let i = 0; i < K; i++) {
    const s = steps[i];
    refAll.setBlade(20 + i * s.vx * s.dt, 50 - 26 * s.scale, s.vx, 0.58, s.vx < 0 ? -1 : 1);
    refAll.stepPlan(s.dt / s.sub, s.sub);
    hist.record(i + 1, { dt: s.dt, substeps: s.sub, dtSub: s.dt / s.sub, bladeX: 20 + i * s.vx * s.dt, bladeTop: 50 - 26 * s.scale,
      bladeVx: s.vx, bladeTan: 0.58, dir: s.vx < 0 ? -1 : 1, materialId: 0, boundaryState: 0, impulseX: 0, impulseY: 0 });
  }
  const raw = new Float32Array(refAll.count * 16);
  assert.equal(refAll.exportState(raw, 16), true, "exportState 成功");
  assert.equal(refAll.exportState(new Float32Array(3), 16), false, "长度不符拒绝");
  assert.equal(refAll.exportState(raw, 8), false, "布局不符拒绝");
  for (let i = K; i < steps.length; i++) {
    const s = steps[i], sid = i + 1;
    refAll.setBlade(20 + i * s.vx * s.dt, 50 - 26 * s.scale, s.vx, 0.58, s.vx < 0 ? -1 : 1);
    refAll.stepPlan(s.dt / s.sub, s.sub);
    assert.equal(hist.record(sid, { dt: s.dt, substeps: s.sub, dtSub: s.dt / s.sub, bladeX: 20 + i * s.vx * s.dt, bladeTop: 50 - 26 * s.scale,
      bladeVx: s.vx, bladeTan: 0.58, dir: s.vx < 0 ? -1 : 1, materialId: 0, boundaryState: 0, impulseX: 0, impulseY: 0 }), true, "record " + sid);
  }
  /* 参考续算：从第 K 步检查点出发，逐个手工 setBlade＋stepPlan。 */
  const manual = m.zuMpmCreateSolver(cfg);
  fillSolver(manual);
  assert.equal(manual.importState(raw, 16), true, "检查点导入");
  const out = {};
  for (let s = K + 1; s <= 12; s++) {
    assert.ok(hist.get(s, out), "历史里有第 " + s + " 步");
    manual.setBlade(out.bladeX, out.bladeTop, out.bladeVx, out.bladeTan, out.dir);
    manual.stepPlan(out.dtSub, out.substeps);
  }
  /* 被测：zuMpmReplaySteps 从同一检查点重放 (K,12]。 */
  const replayed = m.zuMpmCreateSolver(cfg);
  fillSolver(replayed);
  assert.equal(replayed.importState(raw, 16), true);
  const r = m.zuMpmReplaySteps(replayed, hist, K, 12);
  assert.deepEqual({ replayed: r.replayed, missing: r.missing, truncated: r.truncated }, { replayed: 12 - K, missing: 0, truncated: false });
  for (let i = 0; i < replayed.count; i++) {
    assert.deepEqual(Array.from(replayed.debugParticle(i)), Array.from(manual.debugParticle(i)),
      "重放与手工续算逐位一致（位置、速度、F、C、Jp、质量、材料；点 " + i + "）");
  }
  assert.equal(replayed.stats().maxSpeed, manual.stats().maxSpeed, "maxSpeed 一致（CFL 计划可复现）");
  /* 与全量参考解对照：F32 检查点舍入内一致（不是逐位——状态走过 F32）。 */
  let worst = 0;
  for (let i = 0; i < replayed.count; i++) worst = Math.max(worst, Math.abs(replayed.debugParticle(i)[0] - refAll.debugParticle(i)[0]));
  assert.ok(worst < 1e-2, "与全量参考解位置差在 F32 检查点舍入内：" + worst.toExponential(2));
});

test("importState 补全：材料号与材料参数被导入并刷新 CFL 波速；质量逐点对账；validateState 契约", () => {
  const m = loadModules();
  const mk = (mat) => {
    const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 32, gravity: 0, groundY: 50 });
    for (let k = 0; k < 32; k++) s.setParticle(k, 10 + (k % 16) * 2, 30 - Math.floor(k / 16) * 2, 0, 0, 2, mat, 1);
    return s;
  };
  const rawOf = (solver, matFn) => {
    const raw = new Float32Array(solver.count * 16);
    assert.equal(solver.exportState(raw, 16), true);
    if (matFn) for (let k = 0; k < solver.count; k++) raw[k * 16 + 14] = matFn(k);
    return raw;
  };
  const powder = mk(0), crust = mk(0);
  const slowDt = powder.suggestDt(DT, 8).dt;
  /* 材料号随检查点导入（改坏即红：旧实现完全不导入 mat）。 */
  const rawCrust = rawOf(crust, () => 3);
  assert.equal(crust.importState(rawCrust, 16), true);
  assert.equal(crust.debugParticle(0)[14], 3, "材料号被导入");
  assert.ok(crust.suggestDt(DT, 8).dt < slowDt, "材料参数刷新后波速集重算：冰壳雪的时间步更短");
  assert.equal(crust.stats().maxSpeed, 0);
  /* 导出→导入往返：材料号、质量、Jp 逐字段保真。 */
  const back = new Float32Array(crust.count * 16);
  assert.equal(crust.exportState(back, 16), true);
  assert.deepEqual(Array.from(back), Array.from(rawCrust), "exportState 是 importState 的精确逆");
  /* 质量对账仍在：改一点质量整份拒绝，且状态不被污染。 */
  const bad = back.slice(); bad[5 * 16 + 13] += 1e-3;
  const before = crust.debugParticle(5);
  assert.equal(crust.importState(bad, 16), false, "质量对不上拒绝");
  assert.deepEqual(Array.from(crust.debugParticle(5)), Array.from(before), "被拒的导入不改动状态");
  /* validateState：合法状态 ok；带一份坏检查点能逐字段拒收（NaN／负质量／非正 Jp／布局）。 */
  const okv = crust.validateState();
  assert.equal(okv.ok, true, "健康状态 ok");
  assert.equal(okv.count, crust.count);
  assert.ok(Math.abs(okv.mass - crust.totalMass()) < 1e-12, "mass＝总质量");
  assert.equal(crust.validateState().reason, "");
  assert.deepEqual(crust.validateState(back), { ok: true, reason: "", count: crust.count, mass: crust.totalMass() }, "合法 raw 校验通过");
  const nanRaw = back.slice(); nanRaw[2 * 16 + 2] = NaN;
  assert.equal(crust.validateState(nanRaw, 16).ok, false, "NaN 拒收");
  assert.equal(crust.validateState(nanRaw, 16).reason, "non-finite");
  const negRaw = back.slice(); negRaw[1 * 16 + 13] = -1;
  assert.equal(crust.validateState(negRaw, 16).ok, false, "负质量拒收");
  assert.equal(crust.validateState(negRaw, 16).reason, "non-positive-mass");
  const jpRaw = back.slice(); jpRaw[3 * 16 + 12] = 0;
  assert.equal(crust.validateState(jpRaw, 16).ok, false, "非正 Jp 拒收");
  assert.equal(crust.validateState(new Float32Array(4), 16).ok, false, "布局不符拒收");
  /* 内部状态路径（纵深防御）：健康求解器 ok；空求解器 ok 且 mass 0。 */
  const empty = m.zuMpmCreateSolver({ gridW: 8, gridH: 4, dx: 2.5, capacity: 8 });
  assert.deepEqual(empty.validateState(), { ok: true, reason: "", count: 0, mass: 0 });
});

/* 管理器级：两个同夹具管理器（cpu-only 参考 vs gpu-primary），同一段加减速／反向／抬斗输入；
 * GPU 停摆接管后，重放出的 CPU 状态必须与纯 CPU 参考一致——旧估计式（拿当前 vx 补全部落后步）误差数十 px。 */
test("管理器接管：加减速／反向／抬斗下从检查点精确重放，与纯 CPU 参考一致；重放不触发回铺", async () => {
  const m = loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const gpu = await fakeGpu.readyManager(m, fake);
    fake.setAutoFlush(false);
    const clock = fakeGpu.makeClock(1000);
    const refFx = fakeGpu.makePatchFixture(m, { gpuMode: "cpu-only", gpu: gpu, now: clock.now });
    const gFx = fakeGpu.makePatchFixture(m, { gpuMode: "gpu-primary", gpu: gpu, now: clock.now });
    const plowRef = fakeGpu.PLOW(), plowG = fakeGpu.PLOW();
    assert.equal(refFx.manager.maybeActivate(plowRef), true);
    assert.equal(gFx.manager.maybeActivate(plowG), true);
    const vxs = [60, 90, 120, 150, 180, 210, 240, 180, 120, 60, 0, -60, -120, -60, 0, 60, 120, 60];
    let tookOverAt = -1, drainedRef = null, drainedG = null;
    for (let i = 0; i < vxs.length; i++) {
      for (const plow of [plowRef, plowG]) { plow.vx = vxs[i]; plow.front += plow.vx * DT; plow.scale = i % 5 === 3 ? 1.4 : 1; }
      refFx.manager.step(DT, plowRef);
      const v = gFx.manager.step(DT, plowG);
      if (i < 6) { fake.flushMaps(); await settle(); }       // 前 6 步检查点落地，之后停摆
      const p = gFx.manager._test.patch();
      if (p && !p.gpuPrimary && tookOverAt < 0) tookOverAt = i;
      if (v && v.drained) drainedG = v;
    }
    assert.ok(tookOverAt >= 0, "发生了接管");
    const d = gFx.manager.gpuDiagnostics();
    assert.ok(d.replayTakeovers >= 1, "接管重放计数外露（旧实现无此字段）：" + d.replayTakeovers);
    const pRef = refFx.manager._test.patch(), pG = gFx.manager._test.patch();
    assert.ok(Math.abs(pRef.solver.totalMass() - pG.solver.totalMass()) < 1e-9, "重放不丢质量");
    const a = new Float64Array(pRef.solver.count * 2), b = new Float64Array(pG.solver.count * 2);
    assert.equal(pRef.solver.count, pG.solver.count, "两个夹具布点一致");
    pRef.solver.readPositions(a); pG.solver.readPositions(b);
    let worst = 0, sum = 0;
    for (let k = 0; k < a.length; k++) { worst = Math.max(worst, Math.abs(a[k] - b[k])); sum += Math.abs(a[k] - b[k]); }
    assert.ok(worst < 4, "接管重放与纯 CPU 参考逐点一致（估计式在变 vx 下误差数十 px）：worst=" + worst.toFixed(3) + " sum=" + sum.toFixed(2));
    assert.equal(refFx.state.deposited, 0, "重放路径不触发回铺／提取（特效与账本不参与）");
    assert.equal(gFx.state.deposited, 0);
    assert.ok(drainedG === null, "短跑不排水");
    gpu.dispose();
  } finally { restore(); }
});

test("管理器：每个物理步记录真实输入；重激活重置历史（同 stepId 不串 patch）", () => {
  const m = loadModules();
  assert.equal(typeof m.zuMpmCreatePatchManager, "function");
  const fx = fakeGpu.makePatchFixture(m, { gpuMode: "cpu-only" });
  assert.equal(typeof fx.manager._test.history, "function", "_test.history 未外露");
  const h = fx.manager._test.history();
  const plow = fakeGpu.PLOW();
  assert.equal(fx.manager.maybeActivate(plow), true);
  const x0 = fx.manager.active.x0;
  fx.manager.step(DT, plow);
  plow.front += 10; plow.vx = 100;
  fx.manager.step(DT, plow);
  assert.deepEqual(h.range(), { oldest: 1, newest: 2, count: 2 });
  const o = {};
  assert.ok(h.get(2, o));
  assert.equal(o.stepId, 2);
  assert.equal(o.bladeX, plow.front - x0, "bladeX＝区域局部铲刃");
  assert.equal(o.bladeVx, 100, "记录当步真实速度");
  assert.equal(o.dt, DT);
  assert.equal(o.bladeTan, 0.58);
  assert.equal(o.dir, 1);
  assert.equal(o.materialId, 0);
  assert.equal(o.boundaryState, 0, "边界态槽位（当前恒 0）");
  assert.equal(o.impulseX, 0, "外脉冲槽位（当前恒 0）");
  assert.equal(o.impulseY, 0);
  assert.ok(o.substeps >= 1 && o.substeps <= 8, "子步数在计划范围内");
  assert.ok(o.dtSub > 0 && o.dtSub <= DT + 1e-12);
  /* 排水后重激活：历史必须重置——新 patch 的步 1 不得看到旧 patch 的记录。 */
  plow.front = fx.manager.active.x1 + 20;
  fx.manager.step(DT, plow);
  assert.equal(fx.manager.active, null);
  plow.front = 200; plow.vx = 60;
  assert.equal(fx.manager.maybeActivate(plow), true);
  fx.manager.step(DT, plow);
  assert.deepEqual(h.range(), { oldest: 1, newest: 1, count: 1 }, "重激活后历史从新 patch 的步 1 重新开始");
});
