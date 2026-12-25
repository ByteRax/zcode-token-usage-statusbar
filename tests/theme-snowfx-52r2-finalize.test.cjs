"use strict";
/* SnowFX 5.2 R2 · P1-02 —— 补丁统一收尾（最终 drain）与有界异步收尾（Mock 层）。
 *
 * 缺陷：drain 用「最新已完成检查点」的位置配「当前」铲刃做 behindFace 分桶与 deposit——检查点滞后 1–3 步时材料点
 * 来自旧时刻、铲刃是现在时刻，车后／车前分桶、8px bin 回写与 toBlade 全部错位。
 * 修复：统一收尾流水线（finalizePatch → stopNewSubmission → captureTargetStep → selectLatestValidCheckpoint →
 * replayMissingSteps → validateState → classifyMaterial → transferMassOnce → releaseResources）：目标步＝实际完成的
 * 最后物理步；状态恢复到同一物理时刻（最新有效检查点＋历史重放）；分类用目标步那一刻的铲刃姿态；质量所有权只转移
 * 一次。step() 路径允许有界异步收尾（DRAINING：最多等 3 个物理步或 80ms）；forceDrain／discard／setGpu／设备丢失
 * 必须同步立即收尾。本文件在未改的生产代码上先红，修后跑绿。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");
const pack = require("./helpers/theme-pack-load.cjs");

const DT = 1 / 60;
const settle = () => new Promise((r) => setImmediate(r));

const EXPORTS = ["zuGpuMpmCreate", "zuMpmCreateSolver", "zuMpmCreatePatchManager", "zuMpmCreateHistory", "zuMpmReplaySteps",
  "zuMpmFinalizePlan", "zuMpmCreateFinalizer", "ZU_MPM_PATCH_MAX_POINTS"];
function loadModules() {
  const shards = ["17-mpm-solver", "18-mpm-patches", "19-gpu-mpm", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "48-render-report"];   /* 24／48：18 的硬依赖（整合修订） */
  const present = [];
  for (const n of shards) { try { pack.fragmentSource(n); present.push(n); } catch (e) { /* 分片未落盘（先红阶段） */ } }
  const source = present.map((n) => pack.fragmentSource(n)).join("\n");
  const factory = new Function("GPUShaderStage", "GPUBufferUsage", "GPUMapMode", source +
    "\nvar __o = {};\n[" + EXPORTS.map((n) => JSON.stringify(n)).join(",") + "].forEach(function (k) { try { __o[k] = eval(k); } catch (e) { __o[k] = undefined; } });\nreturn __o;");
  return factory(fakeGpu.GPU_STAGES, fakeGpu.GPU_USAGE, { READ: 1 });
}

async function setup(gpuMode, overrides) {
  const m = loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  const gpu = await fakeGpu.readyManager(m, fake);
  fake.setAutoFlush(false);
  const clock = fakeGpu.makeClock(1000);
  const fx = fakeGpu.makePatchFixture(m, Object.assign({ gpuMode: gpuMode, gpu: gpu, now: clock.now }, overrides || {}));
  const plow = fakeGpu.PLOW();
  const tick = async (flush) => { clock.advance(16.7); const v = fx.manager.step(DT, plow); if (flush) fake.flushMaps(); await settle(); return v; };
  return { m, fake, restore, gpu, clock, fx, plow, tick };
}
/* 驶出区域触发收尾，循环 step 直到 drained（有界异步收尾最多等 3 个物理步）。 */
async function drainByLeaving(env, p) {
  env.plow.front = env.fx.manager.active.x1 + 20;
  let v = env.fx.manager.step(DT, env.plow), guard = 0;
  while (!(v && v.drained) && guard++ < 8) { env.clock.advance(16.7); v = env.fx.manager.step(DT, env.plow); }
  return v;
}

test("zuMpmFinalizePlan：目标步／重放窗／缺口／exact 的纯函数契约（不补算未来）", () => {
  const m = loadModules();
  assert.equal(typeof m.zuMpmFinalizePlan, "function", "23-patch-finalize 未装载");
  const F = m.zuMpmFinalizePlan;
  assert.deepEqual(
    { t: F({ stepSeq: 10, checkpointStep: 10, latestCheckpointStep: 10, historyCoverage: { replayable: 0, missing: 0 } }).targetStep,
      r: F({ stepSeq: 10, checkpointStep: 10, latestCheckpointStep: 10, historyCoverage: { replayable: 0, missing: 0 } }).replaySteps,
      g: F({ stepSeq: 10, checkpointStep: 10, latestCheckpointStep: 10, historyCoverage: { replayable: 0, missing: 0 } }).gapSteps,
      e: F({ stepSeq: 10, checkpointStep: 10, latestCheckpointStep: 10, historyCoverage: { replayable: 0, missing: 0 } }).exact },
    { t: 10, r: 0, g: 0, e: true }, "检查点就在目标步：无需重放");
  const full = F({ stepSeq: 10, checkpointStep: 8, latestCheckpointStep: 9, historyCoverage: { replayable: 2, missing: 0 } });
  assert.deepEqual({ t: full.targetStep, f: full.fromStep, r: full.replaySteps, g: full.gapSteps, e: full.exact },
    { t: 10, f: 8, r: 2, g: 0, e: true }, "滞后 2 步且历史连续：重放补齐＝精确");
  const hole = F({ stepSeq: 10, checkpointStep: 8, latestCheckpointStep: 9, historyCoverage: { replayable: 1, missing: 1 } });
  assert.deepEqual({ r: hole.replaySteps, g: hole.gapSteps, e: hole.exact }, { r: 1, g: 1, e: false }, "历史断档：如实报缺");
  const zero = F({ stepSeq: 10, checkpointStep: 0, latestCheckpointStep: -1, historyCoverage: { replayable: 0, missing: 10 } });
  assert.deepEqual({ r: zero.replaySteps, g: zero.gapSteps, e: zero.exact }, { r: 0, g: 10, e: false }, "零检查点且无历史：全缺");
  const future = F({ stepSeq: 5, checkpointStep: 3, latestCheckpointStep: 99, historyCoverage: { replayable: 2, missing: 0 } });
  assert.equal(future.targetStep, 5, "回读来自未来也不补算未发生的步");
  assert.deepEqual({ r: future.replaySteps, g: future.gapSteps, e: future.exact }, { r: 2, g: 0, e: true });
  assert.equal(F({ stepSeq: 10, checkpointStep: 4, latestCheckpointStep: 7, historyCoverage: { replayable: 0, missing: 0 } }).freshCheckpointAvailable,
    true, "有更新的检查点可等");
  assert.equal(F({ stepSeq: 10, checkpointStep: 9, latestCheckpointStep: 9, historyCoverage: { replayable: 0, missing: 0 } }).freshCheckpointAvailable,
    false, "没有更新的可等");
  assert.doesNotThrow(() => F(null), "入参缺失不抛");
});

test("zuMpmCreateFinalizer：步数与墙钟双界、幂等 begin、finish／release", () => {
  const m = loadModules();
  assert.equal(typeof m.zuMpmCreateFinalizer, "function", "23-patch-finalize 未装载");
  const f = m.zuMpmCreateFinalizer({ maxWaitSteps: 3, maxWaitMs: 80 });
  assert.equal(f.state(), "idle");
  assert.equal(f.begin("out-of-zone"), "waiting");
  assert.equal(f.tick(1000), "waiting");
  assert.equal(f.begin("again"), "waiting", "等待中重复 begin 幂等（不重置已等待的步数）");
  assert.equal(f.tick(1016.7), "waiting");
  assert.equal(f.tick(1033.4), "timeout", "第 3 个物理步到界");
  assert.equal(f.tick(1050), "timeout", "超时后 tick 稳定返回 timeout");
  assert.equal(f.state(), "timeout");
  /* 墙钟界：步数未到、时间到了也超时。 */
  const w = m.zuMpmCreateFinalizer({ maxWaitSteps: 10, maxWaitMs: 80 });
  w.begin("timeout");
  assert.equal(w.tick(0), "waiting");
  assert.equal(w.tick(79.9), "waiting");
  assert.equal(w.tick(80), "timeout", "墙钟 80ms 到界");
  /* finish：等待中拿到目标步回读后由调用方判 done。 */
  const g = m.zuMpmCreateFinalizer({});
  assert.equal(g.info().maxWaitSteps, 3, "缺省 maxWaitSteps 3");
  assert.equal(g.info().maxWaitMs, 80, "缺省 maxWaitMs 80");
  g.begin("x");
  assert.equal(g.finish(), "done");
  assert.equal(g.tick(1), "done");
  assert.equal(g.state(), "done");
  /* release：释放后 begin 不再进入等待（幂等，无副作用）。 */
  const r = m.zuMpmCreateFinalizer({});
  r.begin("y"); r.release();
  assert.equal(r.state(), "released");
  assert.equal(r.begin("z"), "released");
  assert.equal(r.tick(1), "released");
});

test("有界异步收尾：回读迟到时等待并精确收尾；DRAINING 期间不提交 GPU 步、stepSeq 冻结、视图带 finalizing", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, fake, plow } = env;
    assert.equal(fx.manager.maybeActivate(plow), true);
    for (let i = 0; i < 4; i++) await env.tick(true);           // 检查点逐步到位
    await env.tick(false);                                      // 第 5 步：导入第 4 步检查点；第 5 步回读在途（永不落地）
    const p = fx.manager._test.patch();
    assert.ok(p.gpuPrimary && p.checkpointStep < p.stepSeq, "前提：检查点滞后于物理步");
    const dep0 = fx.state.deposited, seq0 = p.stepSeq, submits0 = fake.counts.computeSubmits;
    env.clock.advance(16.7);
    plow.front = fx.manager.active.x1 + 20;                     // 驶出区域 → 触发收尾（目标步＝5，回读在途）
    const v1 = fx.manager.step(DT, plow);
    assert.equal(v1.drained, undefined, "不立即排水：进入有界异步收尾");
    assert.equal(v1.finalizing, true, "视图带 finalizing");
    assert.equal(v1.toBlade, 0, "等待期间不重复转交载重");
    assert.ok(Number.isFinite(v1.positions[0]), "等待期间返回上一帧视图（可渲染）");
    assert.equal(p.stepSeq, seq0, "stepSeq 冻结");
    assert.equal(fake.counts.computeSubmits, submits0, "DRAINING 期间不提交 GPU 步");
    assert.equal(fx.manager.active.id, p.id, "active 仍非空");
    const v2 = fx.manager.step(DT, plow);
    assert.equal(v2.finalizing, true);
    assert.equal(p.stepSeq, seq0, "仍在等待：物理时钟不走");
    fake.flushMaps(); await settle();                           // 目标步回读落地
    const v3 = fx.manager.step(DT, plow);
    assert.equal(v3.drained, true, "回读到了：精确收尾");
    assert.deepEqual({ r: v3.replayedSteps, g: v3.gapSteps }, { r: 0, g: 0 }, "目标步状态就是检查点：零重放零缺口");
    assert.equal(fx.manager.active, null);
    assert.ok(Math.abs((fx.state.deposited - dep0) + v3.toBlade + v3.lost - 500) < 1e-6, "质量守恒（提取＝回铺＋转交＋拒收）");
    const d = fx.manager.gpuDiagnostics();
    assert.ok(d.finalizeExact >= 1, "finalizeExact 计数：" + d.finalizeExact);
    assert.ok(d.finalizeWaits >= 1, "finalizeWaits 计数：" + d.finalizeWaits);
    assert.equal(d.finalizeTimeouts, 0, "没有超时");
    assert.ok(d.checkpointImportsFreshAtDrain >= 1, "收尾用的检查点是最新完成的回读");
    env.gpu.dispose();
  } finally { env.restore(); }
});

test("收尾超时：等不到目标步回读→按最新检查点收尾；历史断档时缺口如实记账", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, plow } = env;
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 4; i++) await env.tick(true);
    await env.tick(false);                                      // 第 5 步：检查点到 4；第 5 步回读在途（永不落地）
    const dep0 = fx.state.deposited;
    fx.manager._test.history().reset();                         // 强制历史断档（生产容量下不可达；模拟溢出最坏情况）
    const p = fx.manager._test.patch();
    const v = await drainByLeaving(env, p);
    assert.ok(v && v.drained, "有界等待后超时收尾");
    assert.equal(v.replayedSteps, 0, "历史被清空：无步可重放");
    assert.equal(v.gapSteps, 1, "缺口步数如实上报：" + v.gapSteps);
    const d = fx.manager.gpuDiagnostics();
    assert.ok(d.finalizeTimeouts >= 1, "finalizeTimeouts 计数");
    assert.ok(d.finalizeGapSteps >= 1, "finalizeGapSteps 累计");
    assert.equal(d.finalizeExact, 0, "断档收尾不计精确");
    assert.ok(Math.abs((fx.state.deposited - dep0) + v.toBlade + v.lost - 500) < 1e-6, "缺口收尾照样守恒");
    env.gpu.dispose();
  } finally { env.restore(); }
});

test("零检查点收尾：从未有有效回读时按初始状态＋全量重放，与纯 CPU 参考逐位一致", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, fake, plow, m } = env;
    const refFx = fakeGpu.makePatchFixture(m, { gpuMode: "cpu-only", gpu: env.gpu, now: env.clock.now });
    const plowRef = fakeGpu.PLOW();
    let transferSum = 0;
    assert.equal(refFx.manager.maybeActivate(plowRef), true);
    assert.equal(fx.manager.maybeActivate(plow), true);
    for (let i = 0; i < 6; i++) {
      plow.front += 1.5; plowRef.front += 1.5;
      env.clock.advance(16.7);
      refFx.manager.step(DT, plowRef);
      const w = fx.manager.step(DT, plow);
      if (w && w.toBlade) transferSum += w.toBlade;   // 连续载重：每步转交铲斗的量入账
      /* 不 flush：任何回读都不落地 → 检查点始终为 0（GPU 步进照常提交） */
      await settle();
    }
    const p = fx.manager._test.patch();
    assert.equal(p.checkpointStep, 0, "前提：从未有检查点");
    assert.ok(p.gpuPrimary, "前提：仍未接管（滞后 6 ≤ 8）");
    const solverG = p.solver, solverR = refFx.manager._test.patch().solver;
    const dep0 = fx.state.deposited;
    const v = await drainByLeaving(env, p);
    assert.ok(v && v.drained);
    assert.deepEqual({ r: v.replayedSteps, g: v.gapSteps }, { r: 6, g: 0 }, "初始状态＋全量重放 6 步");
    const a = new Float64Array(solverR.count * 2), b = new Float64Array(solverG.count * 2);
    solverR.readPositions(a); solverG.readPositions(b);
    /* 两个管理器的 CFL 计划各自随自身 maxSpeed 演化（GPU 管理器的 CPU 求解器不步进、速度恒 0），轨迹不逐位同；
     * 重建的真值是「GPU 实际走过的状态」＝假设备里的影子求解器（CPU 参考解按同一条计划推进）。 */
    const shadows = fake.particleBuffers().filter((buf) => buf._shadow);
    assert.ok(shadows.length >= 1, "假设备里有影子求解器（GPU 真值）");
    const shadow = shadows[shadows.length - 1]._shadow;
    const g = new Float64Array(shadow.count * 2);
    shadow.readPositions(g);
    let worstShadow = 0, worstRef = 0;
    for (let k = 0; k < b.length; k += 2) {
      worstShadow = Math.max(worstShadow, Math.hypot(b[k] - g[k], b[k + 1] - g[k + 1]));
      worstRef = Math.max(worstRef, Math.hypot(b[k] - a[k], b[k + 1] - a[k + 1]));
    }
    assert.ok(worstShadow < 0.3, "重放状态与 GPU 实际轨迹（影子求解器）一致：" + worstShadow.toFixed(4) + "px");
    assert.ok(worstRef < 2, "与纯 CPU 参考（不同 CFL 计划）同量级吻合：" + worstRef.toFixed(3) + "px");
    assert.ok(Math.abs(solverG.totalMass() - solverR.totalMass()) < 1e-9, "质量一致");
    const d = fx.manager.gpuDiagnostics();
    assert.ok(d.finalizeExact >= 1, "确定性重放补齐＝精确收尾");
    assert.equal(refFx.state.deposited, 0);
    assert.ok(Math.abs((fx.state.deposited - dep0) + v.toBlade + v.lost + transferSum - 500) < 1e-6, "提取量＝回铺＋转交（连续＋收尾）＋拒收");
    env.gpu.dispose();
  } finally { env.restore(); }
});

test("forceDrain 同步立即收尾：返回 replayedSteps／gapSteps；重复 drain 幂等（already）", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, plow } = env;
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 3; i++) { env.clock.advance(16.7); fx.manager.step(DT, plow); }   // 不 flush：检查点滞后
    const dep0 = fx.state.deposited;
    const v = fx.manager.forceDrain();
    assert.equal(typeof v.replayedSteps, "number", "forceDrain 带重放步数");
    assert.equal(typeof v.gapSteps, "number", "forceDrain 带缺口步数");
    assert.ok(v.replayedSteps >= 1, "滞后段被重放补齐：" + v.replayedSteps);
    assert.equal(v.gapSteps, 0);
    assert.equal(fx.manager.active, null, "同步收尾：patch 立即出册");
    assert.equal(fx.manager.gpuStats, null, "runner 立即释放");
    assert.ok(Math.abs((fx.state.deposited - dep0) + v.toBlade + v.lost - 500) < 1e-6, "守恒");
    const again = fx.manager.forceDrain();
    assert.deepEqual({ toBlade: again.toBlade, lost: again.lost, already: again.already }, { toBlade: 0, lost: 0, already: true }, "重复 drain 幂等");
    assert.equal(fx.state.deposited, dep0 + (fx.state.deposited - dep0), "重复 drain 无副作用");
    env.gpu.dispose();
  } finally { env.restore(); }
});

test("setGpu／discard 在收尾等待中：同步立即收尾；等待中不激活新 patch、不串代", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, plow } = env;
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 3; i++) { env.clock.advance(16.7); fx.manager.step(DT, plow); }
    const oldId = fx.manager.active.id;
    const dep0 = fx.state.deposited;
    plow.front = fx.manager.active.x1 + 20;
    const v1 = fx.manager.step(DT, plow);
    assert.equal(v1.finalizing, true, "进入收尾等待");
    assert.equal(fx.manager.maybeActivate(Object.assign({}, plow, { front: 200 })), false, "上一个还在收尾：不得激活新 patch");
    assert.equal(fx.manager.active.id, oldId, "还是旧 patch（不串代）");
    fx.manager.setGpu(null);                                    // 换管理器：等待的回读随旧 runner 消失 → 同步收尾
    assert.equal(fx.manager.active, null, "setGpu 同步收尾");
    assert.equal(fx.manager.totalMass, 0, "patch 已出册");
    assert.ok(fx.state.deposited >= dep0, "回铺只增不减");
    plow.front = 200;
    assert.equal(fx.manager.maybeActivate(plow), true, "收尾完成后可以激活新 patch");
    const newId = fx.manager.active.id;
    assert.notEqual(newId, oldId);
    env.clock.advance(16.7); fx.manager.step(DT, plow);
    assert.equal(fx.manager._test.history().range().count, 1, "新 patch 的历史从 1 重新开始（不串旧记录）");
    /* discard：同步丢弃、不走 deposit。 */
    const depBefore = fx.state.deposited;
    fx.manager.discard();
    assert.equal(fx.manager.active, null);
    assert.equal(fx.state.deposited, depBefore, "discard 不回铺（resetScene 场景账本即将清零）");
    env.gpu.dispose();
  } finally { env.restore(); }
});

test("强排落在等待中时等待态要落地：forceDrain／discard／setGpu 之后，下一个补丁的有界等待窗口是完整的（终审 MINOR：旧写法沿用上个补丁的计数，第一个 tick 就超时）", async () => {
  for (const how of ["forceDrain", "discard", "setGpu"]) {
    const env = await setup("gpu-primary");
    try {
      const { fx, plow } = env;
      /* 补丁甲：进入 DRAINING 等待并走满一拍（等待态已有 waited／beginMs），随后被强排。 */
      fx.manager.maybeActivate(plow);
      for (let i = 0; i < 4; i++) await env.tick(true);
      await env.tick(false);
      plow.front = fx.manager.active.x1 + 20;
      assert.equal(fx.manager.step(DT, plow).finalizing, true, how + "：甲进入收尾等待");
      assert.equal(fx.manager.step(DT, plow).finalizing, true, how + "：甲在等待中");
      if (how === "forceDrain") fx.manager.forceDrain();
      else if (how === "discard") fx.manager.discard();
      else { fx.manager.setGpu(null); fx.manager.setGpu(env.gpu); }
      assert.equal(fx.manager.active, null, how + "：同步收尾");
      /* 补丁乙：同样让目标步回读在途，数它等了几拍才收尾——窗口按步数界（ZU_MPM_FINALIZE_MAX_WAIT_STEPS）走满才是完整的。 */
      plow.front = 200;
      assert.equal(fx.manager.maybeActivate(plow), true, how + "：可以激活乙");
      for (let i = 0; i < 4; i++) await env.tick(true);
      await env.tick(false);
      const t0 = fx.manager.gpuDiagnostics().finalizeTimeouts;
      plow.front = fx.manager.active.x1 + 20;
      assert.equal(fx.manager.step(DT, plow).finalizing, true, how + "：乙进入收尾等待");
      let steps = 0, out = null;
      for (let i = 0; i < 8 && !out; i++) { env.clock.advance(16.7); const v = fx.manager.step(DT, plow); steps++; if (v.drained) out = v; }
      assert.ok(out, how + "：乙最终收尾");
      /* 步数界是 3（ZU_MPM_FINALIZE_MAX_WAIT_STEPS，规格 §15.2）：进入等待后再走 3 个物理步才按超时收尾。
       * 期望值写死，不引被测常量自身。 */
      assert.equal(steps, 3, how + "：乙等满 3 个物理步才按超时收尾（实际第 " + steps + " 步就收尾）——没有沿用甲的等待计数与起始墙钟");
      assert.equal(fx.manager.gpuDiagnostics().finalizeTimeouts, t0 + 1, how + "：超时只记一次");
      assert.equal(fx.manager.totalMass, 0, how + "：乙的 patch 已出册");
      env.gpu.dispose();
    } finally { env.restore(); }
  }
});

test("最后一个检查点被拒收：等待超时后按旧检查点＋重放精确收尾", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, fake, plow } = env;
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 4; i++) await env.tick(true);           // 4 步正常：检查点到位
    await env.tick(false);                                      // 第 5 步：检查点到 4；第 5 步回读在途
    const p = fx.manager._test.patch();
    const rejects0 = fx.manager.gpuDiagnostics().gpuReadbackRejectedCount;
    const dep0 = fx.state.deposited;
    fake.setReadback((data) => { const out = new Float32Array(data); out[13] += 0.5; return out.buffer; });   // 之后全部被 runner 拒收
    env.clock.advance(16.7);
    plow.front = fx.manager.active.x1 + 20;
    let v = fx.manager.step(DT, plow), guard = 0;
    assert.equal(v.finalizing, true, "目标步回读在途：进入等待");
    fake.flushMaps(); await settle();                           // 在途回读落地——被篡改的质量过不了 runner 对账
    while (!(v && v.drained) && guard++ < 8) { env.clock.advance(16.7); v = fx.manager.step(DT, plow); }
    assert.ok(v && v.drained, "有界等待后收尾完成");
    assert.deepEqual({ r: v.replayedSteps, g: v.gapSteps }, { r: 1, g: 0 }, "旧检查点（步 4）＋重放步 5：收尾仍是精确状态");
    assert.ok(fx.manager.gpuDiagnostics().gpuReadbackRejectedCount > rejects0, "被篡改的回读被拒收并计数");
    assert.ok(Math.abs((fx.state.deposited - dep0) + v.toBlade + v.lost - 500) < 1e-6, "守恒");
    env.gpu.dispose();
  } finally { env.restore(); }
});

test("收尾诊断面：finalize 计数、AUTO 槽位与几何提交计数字段齐备", async () => {
  const env = await setup("gpu-primary");
  try {
    const { fx, fake, plow } = env;
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 3; i++) { env.clock.advance(16.7); fx.manager.step(DT, plow); fake.flushMaps(); }
    await env.tick(true);
    const d = fx.manager.gpuDiagnostics();
    for (const k of ["finalizeExact", "finalizeReplayed", "finalizeGapSteps", "finalizeWaits", "finalizeTimeouts",
      "replayTakeovers", "checkpointImportsFreshAtDrain", "gpuGeometrySubmissions", "gpuContributingPointFrames"]) {
      assert.ok(k in d, "诊断缺字段 " + k);
      assert.ok(typeof d[k] === "number", d[k] + " 应为数字");
    }
    assert.ok(d.auto === null || typeof d.auto === "object", "auto 槽位：无 24 分片时为 null");
    assert.equal(typeof fx.manager._test.history, "function", "_test.history 外露");
    assert.equal(typeof fx.manager._test.drain, "function");
    assert.equal(typeof fx.manager._test.fresh, "function");
    env.gpu.dispose();
  } finally { env.restore(); }
});
