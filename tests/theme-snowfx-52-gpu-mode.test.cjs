"use strict";
/* SnowFX 5.2 · 计算模式（十六节）：CPU_ONLY／GPU_PRIMARY／MIRROR_VALIDATE／AUTO（Mock 层：协议与记账）。
 *
 * 真机基准（Chromium 159／Apple Metal，见 evidence/snowfx52）：64–1024 点按生产子步上限 8，CPU 约 0.1–1.3 ms/步（p50），
 * GPU 提交 ≤0.2 ms 但回读往返约 15–18 ms/步——这个规模上 GPU 主求解没有收益，AUTO 落在 cpu-only。
 * GPU_PRIMARY 的质量权威：CPU 求解器是 GPU 状态的检查点（每份新回读导入、质量逐点对账），drain 用检查点；
 * GPU 连续 8 步给不出新检查点即从检查点补步接管。全部经真实 18 的 patch 管理器与 10 的诊断面。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const DT = 1 / 60;
const settle = () => new Promise((r) => setImmediate(r));

async function setup(overrides, fixtureOverrides) {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  const manager = await fakeGpu.readyManager(m, fake);
  fake.setAutoFlush(false);
  const clock = fakeGpu.makeClock(1000);
  const fx = fakeGpu.makePatchFixture(m, Object.assign({ gpu: manager, now: () => clock.now() }, overrides || {}, fixtureOverrides || {}));   // 包一层：用例可替换 clock.now 伪造耗时   // overrides 里的 gpuMode 覆盖夹具缺省的 mirror-validate
  const plow = fakeGpu.PLOW();
  const tick = async (flush) => {
    clock.advance(16.7);
    const v = fx.manager.step(DT, plow);
    if (flush) fake.flushMaps();
    await settle();
    return v;
  };
  return { m, fake, restore, manager, clock, fx, plow, tick };
}

test("模式 AUTO：CPU 步耗时在毫秒级以下时判 cpu-only——不建 GPU runner，GPU 一次都不 dispatch", async () => {
  const env = await setup({ gpuMode: "auto" });
  try {
    assert.equal(env.fx.manager.gpuMode, "auto");
    assert.equal(env.fx.manager.maybeActivate(env.plow), true);
    const d = env.fx.manager.gpuDiagnostics();
    assert.equal(d.mode, "cpu-only", "快速 CPU：AUTO 选 CPU");
    assert.equal(d.solverMode, "cpu");
    assert.equal(env.manager.stats().gpuDispatchCount, 0, "没有 GPU dispatch");
    assert.equal(env.fx.manager.stats().gpuActivations, 0, "没有建 runner");
    assert.equal(env.fake.counts.devicesDestroyed, 0, "自检通过的设备仍在册（留给弱机或诊断模式）");
    const v = await env.tick(true);
    assert.equal(v.source, "cpu");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("模式 MIRROR_VALIDATE：CPU 是质量权威（每步步进），渲染用新鲜的 GPU 回读", async () => {
  const env = await setup({ gpuMode: "mirror-validate" });
  try {
    env.fx.manager.maybeActivate(env.plow);
    for (let i = 0; i < 4; i++) await env.tick(true);
    const p = env.fx.manager._test.patch(), v = await env.tick(true);
    assert.equal(p.mode, "mirror-validate");
    assert.ok(p.solver.stats().substeps >= 16, "CPU 每步都在求解（质量权威）");
    assert.equal(v.source, "gpu", "渲染用 GPU 回读");
    assert.equal(env.fx.manager.gpuDiagnostics().gpuPrimary, false);
    /* 镜像模式的回读不带原始状态：排水前不导入检查点，也就不白记一次「检查点拒收」（收口审查第二轮 R2）。 */
    const beforeDrain = env.fx.manager.gpuDiagnostics();
    env.fx.manager.forceDrain();
    const afterDrain = env.fx.manager.gpuDiagnostics();
    assert.equal(afterDrain.gpuCheckpointImports, beforeDrain.gpuCheckpointImports, "镜像模式排水不导入检查点");
    assert.equal(afterDrain.gpuCheckpointRejects, beforeDrain.gpuCheckpointRejects, "镜像模式排水不记检查点拒收：" + afterDrain.gpuCheckpointRejects);
    env.manager.dispose();
  } finally { env.restore(); }
});

test("模式 GPU_PRIMARY：CPU 不做全量求解，回读导入检查点，渲染与排水都以检查点为准、质量守恒", async () => {
  const env = await setup({ gpuMode: "gpu-primary" });
  try {
    env.fx.manager.maybeActivate(env.plow);
    const first = await env.tick(true);       // 第 1 步：还没有回读，视图是初始检查点
    assert.equal(first.source, "cpu");
    const p = env.fx.manager._test.patch();
    assert.equal(p.mode, "gpu-primary");
    assert.equal(p.gpuPrimary, true);
    const sub0 = p.solver.stats().substeps;
    assert.equal(sub0, 0, "GPU 主求解下 CPU 没有步进过");
    let gpuFrames = 0;
    for (let i = 0; i < 20; i++) { const v = await env.tick(true); if (v.source === "gpu") gpuFrames++; }
    assert.equal(p.solver.stats().substeps, 0, "20 步后 CPU 仍未做全量求解（只做检查点导入）");
    assert.ok(p.solver.stats().imports >= 15, "每份新回读都导入检查点：" + p.solver.stats().imports);
    assert.ok(gpuFrames >= 18, "渲染基本都用 GPU 回读：" + gpuFrames);
    const d = env.fx.manager.gpuDiagnostics();
    assert.equal(d.gpuCheckpointRejects, 0, "质量对账全部通过");
    assert.ok(d.checkpointAgeSteps <= 2, "检查点滞后不超过 2 步：" + d.checkpointAgeSteps);
    assert.equal(d.solverMode, "gpu");
    /* 检查点＝最近一份回读：CPU 求解器里的位置就是 GPU 算出来的位置（导入发生在物理步，所以再走一步不落地新回读）。 */
    await env.tick(false);
    const cpuPos = new Float64Array(p.solver.count * 2);
    p.solver.readPositions(cpuPos);
    const res = p.runner.peek();
    for (let i = 0; i < p.solver.count; i++) assert.equal(cpuPos[i * 2], res.raw[i * 16], "检查点 x＝回读的 x（单精度）");
    /* 排水用检查点位置：提取 500 ＝ 回铺＋转交＋拒收。 */
    const dep0 = env.fx.state.deposited;
    const drained = env.fx.manager._test.drain("timeout");
    assert.ok(Math.abs((env.fx.state.deposited - dep0) + drained.toBlade + drained.lost - 500) < 1e-6, "GPU 主求解下排水守恒");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("模式 GPU_PRIMARY 的接管：GPU 连续 8 步给不出新检查点，从检查点补步交回 CPU，账本不破", async () => {
  const env = await setup({ gpuMode: "gpu-primary" });
  try {
    env.fx.manager.maybeActivate(env.plow);
    for (let i = 0; i < 6; i++) await env.tick(true);      // 正常跑 6 步，检查点到位
    const p = env.fx.manager._test.patch();
    assert.ok(p.checkpointStep >= 4, "接管前检查点已到位：" + p.checkpointStep);
    let tookOver = false;
    for (let i = 0; i < 12; i++) {                          // GPU 停摆：回读不再落地
      const v = await env.tick(false);
      if (!p.gpuPrimary && !tookOver) { tookOver = true; assert.ok(p.stepSeq - p.checkpointStep <= 8 + 1, "超过 8 步没新检查点即接管：" + (p.stepSeq - p.checkpointStep)); }
      assert.ok(Number.isFinite(v.positions[0]));
    }
    assert.ok(tookOver, "发生了接管");
    assert.equal(p.runner, null, "接管后 runner 释放");
    assert.equal(env.fx.manager.gpuDiagnostics().gpuTakeovers, 1);
    assert.ok(p.solver.stats().substeps > 0, "接管后 CPU 从检查点补步并继续求解：" + p.solver.stats().substeps);
    assert.ok(Math.abs(env.fx.manager._test.patch().solver.totalMass() - 500) < 1e-9, "接管不丢质量");
    const v = await env.tick(true);
    assert.equal(v.source, "cpu", "接管后渲染 CPU 位置");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("质量对账双重防线：runner 层拒收总质量不符的回读；检查点层逐点对账拒收被改过的状态——都不会带着错账排水", async () => {
  const env = await setup({ gpuMode: "gpu-primary" });
  try {
    let tamper = false;
    env.fake.setReadback((data) => { const out = new Float32Array(data); if (tamper) out[13] += 0.5; return out.buffer; });
    env.fx.manager.maybeActivate(env.plow);
    for (let i = 0; i < 4; i++) await env.tick(true);      // 正常 4 步
    const p = env.fx.manager._test.patch();
    assert.ok(p.solver.stats().imports >= 3, "正常回读导入了检查点");
    /* 第一道：回读总质量与上传不符 → runner 直接拒收，根本不会成为可消费的结果。 */
    tamper = true;
    for (let i = 0; i < 12; i++) await env.tick(true);
    const d = env.fx.manager.gpuDiagnostics();
    assert.ok(d.gpuReadbackRejectedCount >= 6, "runner 层拒收了被篡改的回读：" + d.gpuReadbackRejectedCount);
    assert.ok(d.gpuTakeovers === 1, "迟迟没有合法检查点 → 接管：" + d.gpuTakeovers);
    assert.ok(Math.abs(p.solver.totalMass() - 500) < 1e-9, "CPU 侧质量从未被污染");
    /* 第二道：绕过 runner 直接喂检查点——逐点对账，任何一点质量对不上整份拒绝且状态不变。 */
    const good = p.solver.debugParticle(0), full = new Float32Array(p.solver.count * 16);
    for (let i = 0; i < p.solver.count; i++) full.set(p.solver.debugParticle(i), i * 16);
    assert.equal(p.solver.importState(full, 16), true, "合法状态导入成功");
    const before = p.solver.debugParticle(1);
    const bad1 = full.slice(); bad1[1 * 16 + 13] += 1e-3;                 // 一点质量偏 0.001
    const bad2 = full.slice(); bad2[2 * 16 + 2] = NaN;                    // 一点速度是 NaN
    const bad3 = full.slice(); bad3[3 * 16 + 12] = 0;                     // 一点塑性非正
    const bad4 = full.slice(); bad4[4 * 16 + 4] = Infinity;               // 一点形变非有限
    assert.equal(p.solver.importState(bad1, 16), false, "质量对不上拒绝");
    assert.equal(p.solver.importState(bad2, 16), false, "NaN 拒绝");
    assert.equal(p.solver.importState(bad3, 16), false, "非正塑性拒绝");
    assert.equal(p.solver.importState(bad4, 16), false, "Infinity 拒绝");
    assert.equal(p.solver.importState(full.subarray(0, 16), 16), false, "长度不符拒绝");
    assert.equal(p.solver.importState(full, 8), false, "布局不符拒绝");
    assert.deepEqual(Array.from(p.solver.debugParticle(1)), Array.from(before), "被拒的导入不改动任何状态");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("模式 AUTO 的滞回：CPU 步 p90 连续两个 patch 超过 4 ms 才交给 GPU（单个慢 patch 不交棒）；GPU 连续 4 个 patch 后回 CPU 探测，快了就留下", async () => {
  const env = await setup({ gpuMode: "auto" });
  try {
    /* 用时钟伪造 CPU 步耗时：`step` 是每次读数的增量（慢 5 ms／快 0.01 ms／滞回区 3 ms）。
     * 每个 patch 走 40 步 > 32 格环：下一个 patch 激活时环里正好是上一个 patch 的样本，streak 按 patch 数。 */
    let step = 5;
    env.clock.now = () => { env.clock.advance(step); return env.clock.t; };
    /* spikes＝每个 patch 末尾插入 3 个慢样本（环只留最近 32 格：p90 取第 4 大＝快，p95 取第 2 大＝慢）——
     * 判据若是 p95，两个这样的 patch 就会误判成慢机。 */
    const cycle = async (spikes) => {                       // 一个完整的 patch 生命周期（采样后排水）
      env.plow.front = 200;
      assert.equal(env.fx.manager.maybeActivate(env.plow), true);
      const mode = env.fx.manager._test.patch().mode;
      for (let i = 0; i < 40; i++) {
        if (spikes) step = i >= 30 && i <= 32 ? 5 : 0.01;
        env.clock.advance(16.7); const v = env.fx.manager.step(DT, env.plow); if (v && v.drained) break; env.fake.flushMaps(); await settle();
      }
      env.plow.front = 900; env.fx.manager.step(DT, env.plow);
      /* SnowFX 5.2 R2（P1-02）：补丁离场走「有界异步收尾」——GPU 主求解且检查点落后时等最后一两份回读（至多 3 物理步／80ms），
       * 期间不激活新补丁；这里把收尾等完（回读落地＋再推几步），下一个 patch 才能激活。 */
      for (let w = 0; w < 8 && env.fx.manager.active; w++) { env.fake.flushMaps(); await settle(); env.clock.advance(16.7); env.fx.manager.step(DT, env.plow); }
      assert.equal(env.fx.manager.active, null, "补丁收尾完成（有界）");
      return mode;
    };
    /* 慢／快交替：每个慢 patch 之后都跟一个快 patch，连续慢 streak 永远到不了 2——一次偶发尖峰（激活那一步的布点、GC）不交棒。 */
    step = 5;    assert.equal(await cycle(), "cpu-only", "还没有样本：CPU");
    step = 0.01; assert.equal(await cycle(), "cpu-only");
    step = 5;    assert.equal(await cycle(), "cpu-only", "上一个 patch 快");
    step = 0.01; assert.equal(await cycle(), "cpu-only", "一个慢 patch（streak 1）：不交棒");
    step = 5;    assert.equal(await cycle(), "cpu-only", "慢 streak 被快样本打断");
    /* 偶发尖峰（第三轮审查的触发场景）：每个 patch 里有 3 个尖峰样本，连续两个 patch 也不交棒——判据是 p90 不是 p95。 */
    assert.equal(await cycle(true), "cpu-only", "尖峰 patch 1");
    assert.equal(await cycle(true), "cpu-only", "尖峰 patch 2：p90 仍是快样本");
    /* 连续两个慢 patch：第二个慢 patch 之后的那个交给 GPU。 */
    step = 5;
    assert.equal(await cycle(), "cpu-only", "尖峰 patch 按快计：慢 streak 从 0 起");
    assert.equal(await cycle(), "cpu-only", "连续慢 1");
    assert.equal(await cycle(), "gpu-primary", "连续慢 2：交棒");
    /* GPU 主求解连续 4 个 patch 后回 CPU 探测一次；此时机器已变快，探测后留在 CPU。 */
    step = 0.01;
    const fast = [];
    for (let i = 0; i < 8; i++) fast.push(await cycle());
    assert.deepEqual(fast.slice(0, 3), ["gpu-primary", "gpu-primary", "gpu-primary"], "探测前继续用 GPU：" + fast);
    assert.equal(fast[3], "cpu-only", "第 4 个 GPU patch 之后回 CPU 探测一次：" + fast);
    assert.ok(fast.slice(4).every((x) => x === "cpu-only"), "探测到快样本后留在 CPU：" + fast);
    assert.equal(env.fx.manager.gpuDiagnostics().autoProbes, 1);
    /* 滞回区（2–4 ms 之间）：连续多个 patch 都不交棒。 */
    step = 3;
    const hold = [];
    for (let i = 0; i < 4; i++) hold.push(await cycle());
    assert.ok(hold.every((x) => x === "cpu-only"), "滞回区内保持 CPU：" + hold);
    /* 慢机一直慢：每次探测后都重新交棒（探测的两个 CPU patch 是慢机上要付的代价）。 */
    step = 5;
    const slowAgain = [];
    for (let i = 0; i < 7; i++) slowAgain.push(await cycle());
    assert.deepEqual(slowAgain, ["cpu-only", "cpu-only", "gpu-primary", "gpu-primary", "gpu-primary", "gpu-primary", "cpu-only"],
      "滞回后又是连续两个慢 patch 才重新交给 GPU，4 个 GPU patch 后再探测：" + slowAgain);
    assert.equal(env.fx.manager.gpuDiagnostics().autoProbes, 2);
    env.manager.dispose();
  } finally { env.restore(); }
});

test("模式回退与切换：GPU 不可用时 gpu-primary 退回 cpu-only；setGpuMode 校验并从下一个 patch 生效", async () => {
  const m = fakeGpu.loadModules();
  const noGpu = fakeGpu.makePatchFixture(m, { gpuMode: "gpu-primary" });
  assert.equal(noGpu.manager.maybeActivate(fakeGpu.PLOW()), true);
  assert.equal(noGpu.manager.gpuDiagnostics().mode, "cpu-only", "没有 GPU：gpu-primary 退回 cpu-only");
  assert.equal(noGpu.manager.setGpuMode("turbo"), false, "未知模式拒绝");
  assert.equal(noGpu.manager.gpuMode, "gpu-primary", "拒绝后不变");
  const env = await setup({ gpuMode: "cpu-only" });
  try {
    env.fx.manager.maybeActivate(env.plow);
    assert.equal(env.fx.manager._test.patch().mode, "cpu-only");
    assert.equal(env.fx.manager.setGpuMode("mirror-validate"), true);
    assert.equal(env.fx.manager._test.patch().mode, "cpu-only", "切换不打断在途 patch");
    env.plow.front = 900; env.fx.manager.step(DT, env.plow);   // 排水
    env.plow.front = 200; env.fx.manager.maybeActivate(env.plow);
    assert.equal(env.fx.manager._test.patch().mode, "mirror-validate", "下一个 patch 用新模式");
    assert.equal(env.fx.manager.stats().gpuActivations, 1);
    env.manager.dispose();
  } finally { env.restore(); }
});

test("诊断面：simulation.gpuDiagnostics() 给出 GPU 链路的分级计数与资源占用（零 GPU 时全为零且不抛）", () => {
  const m = fakeGpu.loadModules();
  const phys = new Function(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"].map((n) => require("./helpers/theme-pack-load.cjs").fragmentSource(n)).join("\n") +
    "\nreturn { zuSnowCreateSimulation };")();
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }];
  const sim = phys.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 44, rng: fakeGpu.lcg(5252), snowBody: true, surfaces: SURF });
  const d = sim.gpuDiagnostics();
  const keys = ["gpuAvailable", "adapterReady", "deviceReady", "pipelineReady", "selfTestPassed", "solverMode", "requestedMode", "mode", "gpuPrimary",
    "activePatchCount", "activePointCount", "gpuDispatchCount", "gpuPhysicsStepCount", "gpuReadbackRequestedCount", "gpuReadbackSkippedCount",
    "gpuReadbackCompletedCount", "gpuReadbackRejectedCount", "gpuUniqueRenderedGenCount", "gpuVisiblePointCount", "gpuResultAgeSteps", "gpuResultAgeMs",
    "gpuFallbackCount", "gpuFallbackReason", "gpuReadbackLatencyP95", "cpuSolverTimeP95", "gpuSubmissionTimeP95",
    "allocatedBufferBytes", "activeBufferCount", "activeRunnerCount",
    /* SnowFX 5.2 R2：分级计数、收尾与 AUTO 诊断从补丁管理器透传到仿真这一层 */
    "gpuGeometrySubmissions", "gpuContributingPointFrames", "gpuRenderAccepted", "gpuRenderRejected",
    "finalizeExact", "finalizeReplayed", "finalizeGapSteps", "finalizeWaits", "finalizeTimeouts", "replayTakeovers", "auto", "autoProbes", "patchSubsteps"];
  for (const k of keys) assert.ok(k in d, "诊断缺字段 " + k);
  assert.equal(d.gpuGeometrySubmissions, 0); assert.equal(d.gpuRenderAccepted, 0); assert.equal(d.gpuRenderRejected, 0);
  assert.equal(d.finalizeGapSteps, 0); assert.equal(d.replayTakeovers, 0);
  assert.equal(d.gpuAvailable, false);
  assert.equal(d.requestedMode, "auto");
  assert.equal(d.activePatchCount, 0);
  const dbg = sim.debugStats();
  assert.equal(dbg.gpuResultConsumedCount, 0, "旧键兼容：消费只计有效几何已提交");
  assert.ok(dbg.gpu && "solverMode" in dbg.gpu, "debugStats 带完整诊断");
  assert.equal(sim.setGpuMode("gpu-primary"), true);
  assert.equal(sim.gpuDiagnostics().requestedMode, "gpu-primary");
});

test("导入检查点刷新 CFL 速度：GPU 主求解下 CPU 不步进，suggestDt 仍按导入的速度排时间步（此前恒按 0 排，与 CPU 路径不是同一条计划）", () => {
  const m = fakeGpu.loadModules();
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 64, gravity: 0, groundY: 50 });
  for (let k = 0; k < 64; k++) s.setParticle(k, 10 + (k % 16) * 2, 30 - Math.floor(k / 16) * 2, 0, 0, 1, 0, 1);
  assert.equal(s.stats().maxSpeed, 0, "前提：还没有速度");
  const slowDt = s.suggestDt(1 / 60, 8).dt;   /* 计划对象复用，取值不留引用 */
  /* 模拟一份 GPU 回读的检查点：第 0 个点以 300 px/s 运动，其余静止。 */
  const raw = new Float32Array(64 * 16);
  for (let k = 0; k < 64; k++) {
    const o = k * 16;
    raw[o] = 10 + (k % 16) * 2; raw[o + 1] = 30 - Math.floor(k / 16) * 2; raw[o + 2] = k === 0 ? 300 : 0;
    raw[o + 4] = 1; raw[o + 7] = 1; raw[o + 12] = 1; raw[o + 13] = 1;
  }
  assert.equal(s.importState(raw, 16), true, "导入检查点");
  assert.equal(s.stats().maxSpeed, 300, "maxSpeed 取导入速度的最大值");
  const fastDt = s.suggestDt(1 / 60, 8).dt;
  assert.ok(fastDt < slowDt, "同样的帧时间下，带速度的检查点需要更短的时间步：" + slowDt.toExponential(3) + " → " + fastDt.toExponential(3));
});
