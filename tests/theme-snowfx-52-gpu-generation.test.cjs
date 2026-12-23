"use strict";
/* SnowFX 5.2 · P0-02 —— GPU 回读代际与时间一致性（Mock 层：协议与时序验证；真实 GPU 见 52-gpu-real）。
 *
 * 缺陷：旧实现用 `patch.stepSeq - gPeek.gen <= 2` 判新鲜——stepSeq 每个成功的物理步 +1，gen 每次成功发起
 * 回读 +1；回读在途受限时会跳步，差值只增不减，GPU 结果很快被永久判为过期。
 * 修复：物理时钟只由固定物理步推进（stepSeq），回读请求带上发起时的 { patchId, stepId }，完成时原样带回；
 * 消费前查代际（sessionEpoch／patchId）、点数、步差（不来自未来且 ≤2 步的兼容基线）与墙钟龄。
 * 本文件全部经真实 18 的 patch 管理器驱动，覆盖每步／每两步／延迟／随机跳过／乱序／重建／设备丢失／
 * 卸载后回调／长时间超时／暂停恢复。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const DT = 1 / 60, FRAME_MS = 16.7;
const settle = () => new Promise((r) => setImmediate(r));

/* 就绪的管理器＋手动落地的假设备＋可控时钟。 */
async function setup(overrides) {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  const manager = await fakeGpu.readyManager(m, fake);
  fake.setAutoFlush(false);
  const clock = fakeGpu.makeClock(1000);
  const fx = fakeGpu.makePatchFixture(m, Object.assign({ gpu: manager, now: clock.now }, overrides || {}));
  const plow = fakeGpu.PLOW();
  return { m, fake, restore, manager, clock, fx, plow };
}
function stepOnce(env) {
  env.clock.advance(FRAME_MS);
  return env.fx.manager.step(DT, env.plow);
}
/* 长循环的一拍：patch 到寿命自动排水，排空后把铲车放回厚雪带重新激活（每个循环独立对账）。 */
async function tick(env, onDrain) {
  if (!env.fx.manager.active) { env.plow.front = 200; env.fx.manager.maybeActivate(env.plow); }
  env.clock.advance(FRAME_MS);
  const v = env.fx.manager.step(DT, env.plow);
  if (env.fake.pendingMaps.length) env.fake.flushMaps();
  await settle();
  if (v && v.drained && onDrain) onDrain(v);
  return v && v.drained ? null : v;
}

test("P0-02 每一步都回读：首帧用 CPU 位置，之后每帧渲染的都是上一步的 GPU 结果", async () => {
  const env = await setup();
  try {
    assert.equal(env.fx.manager.maybeActivate(env.plow), true);
    const sources = [], ages = [];
    for (let i = 0; i < 20; i++) {
      const v = stepOnce(env);
      env.fake.flushMaps();
      await settle();
      sources.push(v.source);
      if (v.source === "gpu") ages.push(env.fx.manager.gpuDiagnostics().gpuResultAgeSteps);
    }
    assert.deepEqual(sources.slice(0, 2), ["cpu", "gpu"], "首步无结果，第二步起渲染上一步的回读：" + sources.join(","));
    assert.ok(sources.slice(1).every((s) => s === "gpu"), "之后每帧都是 GPU：" + sources.join(","));
    assert.ok(ages.every((a) => a === 1), "步差恒为 1（显示上一步的结果）：" + ages.join(","));
    const d = env.fx.manager.gpuDiagnostics();
    assert.equal(d.gpuReadbackCompletedCount, 20, "20 步 20 次回读全部落地");
    assert.equal(d.gpuReadbackSkippedCount, 0, "每步都落地，没有跳过");
    assert.equal(d.solverMode, "gpu");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 每两步回读一次：跳过回读不会累积成永久代际漂移（旧实现第 3 个周期起永远过期）", async () => {
  const env = await setup();
  try {
    let cycles = 0, dep0 = 0;
    const onDrain = (d) => { cycles++; assert.ok(Math.abs((env.fx.state.deposited - dep0) + d.toBlade + d.lost - 500) < 1e-6, "排水对账"); };
    /* 隔步落地：回读隔一步才回来，在途位时常占满。 */
    const run = async (steps, startGpu) => {
      let gpu = 0;
      for (let i = 0; i < steps; i++) {
        env.clock.advance(FRAME_MS);
        if (!env.fx.manager.active) { env.plow.front = 200; env.fx.manager.maybeActivate(env.plow); dep0 = env.fx.state.deposited; }
        const v = env.fx.manager.step(DT, env.plow);
        if (i % 2 === 1) env.fake.flushMaps();
        await settle();
        if (v && v.drained) { onDrain(v); continue; }
        if (v && v.source === "gpu") gpu++;
      }
      return gpu;
    };
    const first = await run(30, 0), second = await run(200, 0);
    assert.ok(first >= 28, "30 步里至少 28 帧渲染 GPU 结果：" + first);
    assert.ok(second >= 190, "再 200 步仍有 ≥190 帧 GPU（代际不漂移；旧实现这里一路掉到 0）：" + second);
    const d = env.fx.manager.gpuDiagnostics();
    assert.ok(env.fx.manager.stats().gpuFallbacks === 0, "没有因代际问题丢弃 runner");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 回读延迟：迟到 2 步仍可用，迟到 3 步超过兼容基线判旧并回退 CPU；节奏恢复后重新消费", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env);                              // 第 1 步：回读 A（stepId 1）在途
    stepOnce(env);                              // 第 2 步：回读 B（stepId 2）在途
    assert.equal(env.fake.pendingMaps.length, 2, "两份在途");
    env.fake.settle(0); await settle();         // A 迟到 2 步落地
    let v = stepOnce(env);                      // 第 3 步：步差 3−1＝2
    assert.equal(v.source, "gpu", "迟到 2 步仍在兼容基线内");
    assert.equal(v.stepId, 1);
    stepOnce(env);                              // 第 4 步：发起 C（stepId 4）；手里的 A 步差 3 → 回退
    stepOnce(env);                              // 第 5 步：在途满（B、C）跳过
    env.fake.settle(0); await settle();         // B（stepId 2）迟到 3 步落地
    v = stepOnce(env);                          // 第 6 步
    assert.equal(v.source, "cpu", "迟到 3 步的结果判旧：不渲染、回退 CPU 位置");
    env.fake.settle(0); await settle();         // C（stepId 4）落地
    stepOnce(env);                              // 第 7 步：C 步差 3 → 仍回退；发起 D（stepId 7）
    env.fake.settle(0); await settle();         // D 落地
    v = stepOnce(env);                          // 第 8 步：最老的那份（第 6 步发起）步差 2
    assert.equal(v.source, "gpu", "节奏恢复后重新消费 GPU 数据");
    assert.equal(v.stepId, 6);
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 固定种子随机跳过回读、连续 10000 个物理步：代际不漂移、质量守恒、无非法值", async () => {
  const env = await setup({ thicknessAt: () => 6 });   // 小 patch（约 36 点）：一万步跑得动
  try {
    const rand = fakeGpu.lcg(5202);
    const sources = { gpu: 0, cpu: 0 };
    let lastId = 0, lastStepId = -1, regress = 0, nonFinite = 0, maxMassErr = 0, dep0 = 0, maxConservationErr = 0, cycles = 0;
    const STEPS = 10000;
    for (let i = 0; i < STEPS; i++) {
      if (!env.fx.manager.active) { env.plow.front = 200; assert.equal(env.fx.manager.maybeActivate(env.plow), true, "第 " + i + " 步重新激活"); dep0 = env.fx.state.deposited; }
      const v = stepOnce(env);
      if (rand() < 0.6) env.fake.flushMaps();   // 随机落地
      await settle();
      if (v.drained) {   // 单次完整循环：提取 500 ＝ 回铺＋转交铲斗＋拒收
        cycles++;
        maxConservationErr = Math.max(maxConservationErr, Math.abs((env.fx.state.deposited - dep0) + v.toBlade + v.lost - 500));
        continue;
      }
      sources[v.source]++;
      if (v.source === "gpu") {
        assert.ok(v.stepId <= env.fx.manager._test.patch().stepSeq, "结果不来自未来");
        if (v.id === lastId && v.stepId < lastStepId) regress++;
        lastId = v.id; lastStepId = v.stepId;
      }
      for (let k = 0; k < v.count * 2; k++) if (!Number.isFinite(v.positions[k])) nonFinite++;
      let sum = 0;
      for (let k = 0; k < v.count; k++) sum += v.masses[k];
      maxMassErr = Math.max(maxMassErr, Math.abs(sum - v.mass) / v.mass);
    }
    assert.equal(regress, 0, "同一 patch 内消费的 GPU 结果物理步号单调不减");
    assert.equal(nonFinite, 0, "一万步里没有任何非法坐标");
    assert.ok(maxMassErr < 1e-5, "每一步视图质量都等于材料点质量（守恒）：" + maxMassErr);
    const s = env.fx.manager.stats(), d = env.fx.manager.gpuDiagnostics();
    assert.equal(d.gpuPhysicsStepCount, STEPS - s.drained, "GPU 每一个物理步都在步进（排水那一步不求解，不计）：" + d.gpuPhysicsStepCount);
    assert.equal(s.activated, Math.ceil(STEPS / 132), "patch 按寿命上界（2.2s＝132 步）重建：" + s.activated + "/" + Math.ceil(STEPS / 132));
    assert.equal(cycles, s.drained, "每个排水的 patch 都对过账：" + cycles);
    assert.ok(maxConservationErr < 1e-6, "每个铲雪循环质量闭合（提取＝回铺＋转交＋拒收），最大误差：" + maxConservationErr);
    assert.ok(sources.gpu >= 2500, "随机跳过下仍有大量帧渲染 GPU 结果（≥25%）：" + JSON.stringify(sources));
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 乱序回调：后发的回读先到成为最新，先发的后到不得覆盖它", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env);                       // 第 1 步：发起回读 A（stepId 1）
    stepOnce(env);                       // 第 2 步：发起回读 B（stepId 2）；此刻 A、B 都在途
    assert.equal(env.fake.pendingMaps.length, 2, "两份回读都在途");
    env.fake.settle(1);                  // B 先到
    await settle();
    let v = stepOnce(env);               // 第 3 步：A 仍在途、在途未满 → 又发起 C；视图用 B
    assert.equal(v.source, "gpu");
    assert.equal(v.stepId, 2, "渲染的是后发先到的第 2 步结果，不是第 1 步：" + v.stepId);
    const rejectedBefore = env.fx.manager.gpuDiagnostics().gpuReadbackRejectedCount;
    env.fake.settle(0);                  // A 后到
    await settle();
    v = stepOnce(env);
    assert.equal(v.stepId, 2, "先发后到的第 1 步结果没有覆盖更新的结果：" + v.stepId);
    assert.equal(env.fx.manager.gpuDiagnostics().gpuReadbackRejectedCount, rejectedBefore + 1, "过期结果被拒收并计数");
    assert.equal(env.fx.manager.gpuDiagnostics().gpuReadbackCompletedCount, 1, "只有 B 计为完成；A 被拒、C 仍在途");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 Patch 重建：旧 patch 的在途回读不会写进新 patch 的视图", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env);                                   // 旧 patch 的回读在途
    const oldId = env.fx.manager.active.id;
    assert.equal(env.fake.pendingMaps.length, 1, "旧 patch 有一份在途回读");
    env.plow.front += 400;                           // 驶出区域 → 排水，旧 runner 释放
    const drained = env.fx.manager.step(DT, env.plow);
    assert.ok(drained && drained.drained, "旧 patch 排水");
    env.plow.front = 500;
    assert.equal(env.fx.manager.maybeActivate(env.plow), true, "新 patch 激活");
    const newId = env.fx.manager.active.id;
    assert.ok(newId !== oldId, "patch id 递增：" + oldId + " → " + newId);
    /* 旧缓冲已销毁：迟到的 mapAsync 被拒，异常被吞掉、不写任何结果。 */
    env.fake.flushMaps();
    await settle();
    let v = stepOnce(env);
    assert.equal(v.id, newId);
    env.fake.flushMaps();
    await settle();
    v = stepOnce(env);
    assert.equal(v.source, "gpu", "新 patch 的回读照常消费");
    assert.equal(v.id, newId, "视图属于新 patch");
    assert.ok(v.stepId >= 1 && v.stepId <= 3, "带的是新 patch 自己的物理步号：" + v.stepId);
    const d = env.fx.manager.gpuDiagnostics();
    assert.equal(d.gpuReadbackRejectedCount, 0, "旧回调没有混进新 patch 的统计");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 设备丢失：在途结果作废、后续步进失败即回退 CPU，管理器回到可重试状态", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env);
    env.fake.lose("destroyed");
    await settle();
    assert.ok(["idle", "failed"].includes(env.manager.state), "管理器离开 ready：" + env.manager.state);
    assert.equal(env.fx.manager.gpuStats.dead, true, "在册 runner 立即作废（结果清空）");
    env.fake.flushMaps();          // 丢失前在途的回调此刻到达
    await settle();
    const v = stepOnce(env);       // 下一步：GPU 步进失败 → 丢弃 runner
    assert.equal(v.source, "cpu", "渲染回退 CPU 位置");
    assert.equal(env.fx.manager.gpuDiagnostics().solverMode, "cpu");
    assert.equal(env.fx.manager._test.patch().runner, null, "runner 被丢弃");
    assert.equal(env.fake.liveBuffers(), 0, "设备丢失后 runner 的缓冲全部销毁");
    env.plow.front += 400; env.fx.manager.step(DT, env.plow);   // 排水不受影响
    assert.equal(env.manager.createRunner({ pointCount: 64 }), null, "非 ready 时不再建 runner");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 主题卸载后回调到达：不回写、不计数、不抛错，缓冲与设备全部释放", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env);
    stepOnce(env);
    assert.equal(env.fake.pendingMaps.length, 2, "两份回读在途时卸载");
    const before = JSON.parse(JSON.stringify(env.fx.manager.gpuStats));
    env.manager.dispose();
    assert.equal(env.manager.disposed, true);
    assert.equal(env.fake.liveBuffers(), 0, "管理器 dispose 释放了在册 runner 的全部缓冲");
    assert.equal(env.fake.counts.devicesDestroyed, 1, "独占设备被销毁");
    env.fake.flushMaps();          // 迟到的回调
    await settle();
    const v = stepOnce(env);       // 卸载后 patch 退回 CPU，不抛错
    assert.equal(v.source, "cpu");
    assert.equal(env.fx.manager._test.patch().runner, null, "runner 已丢弃");
    assert.equal(env.fx.manager.gpuStats, null, "runner 已出册");
    assert.equal(env.manager.stats().gpuReadbackCompletedCount, 0, "迟到回调不计完成");
    env.manager.dispose();         // 重复 dispose：幂等
    assert.equal(env.fake.counts.devicesDestroyed, 1);
  } finally { env.restore(); }
});

test("P0-02 长时间超时后的恢复：卡住的回读被判死并换缓冲，后续回读照常受理与消费", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env);                 // 回读 1 在途
    stepOnce(env);                 // 回读 2 在途
    assert.equal(env.fake.pendingMaps.length, 2);
    const buffersBefore = env.fake.counts.buffersCreated;
    /* 两份回读都不落地（GPU 卡住），连走 130 步（>2s 时限）。 */
    for (let i = 0; i < 130; i++) {   // 两份回读都不落地（GPU 卡住）；patch 到寿命排水后再激活，照旧不落地
      if (!env.fx.manager.active) { env.plow.front = 200; env.fx.manager.maybeActivate(env.plow); }
      stepOnce(env);
    }
    await settle();
    const d1 = env.fx.manager.gpuDiagnostics();
    assert.ok(env.fx.manager.active, "当前有活动 patch");
    assert.ok(d1.gpuReadbackRejectedCount >= 2, "两份超时回读被判死并计数：" + JSON.stringify(d1));
    assert.ok(d1.gpuFallbackReason === "readback-timeout" || d1.gpuFallbackReason === "map-failed", "回退原因可读：" + d1.gpuFallbackReason);
    assert.ok(env.fake.counts.buffersCreated > buffersBefore, "超时的映射缓冲被销毁并换了新的");
    assert.ok(env.fx.manager._test.patch().runner !== null, "runner 仍在（没有因超时被丢弃）");
    /* 恢复：换上的新缓冲可以继续受理回读，结果照常消费。 */
    env.fake.flushMaps();
    await settle();
    let recovered = null;
    for (let i = 0; i < 8; i++) {   // patch 到寿命排水后再激活，照常回读
      if (!env.fx.manager.active) { env.plow.front = 200; env.fx.manager.maybeActivate(env.plow); }
      const v = stepOnce(env);
      env.fake.flushMaps();
      await settle();
      if (v && !v.drained && v.source === "gpu") recovered = v;
    }
    assert.ok(recovered, "超时之后重新渲染到 GPU 结果");
    assert.equal(env.manager.stats().gpuFallbackReason, "readback-timeout", "回退原因留在诊断里（最后一次）");
    env.manager.dispose();
    assert.equal(env.fake.liveBuffers(), 0, "换过的缓冲在 dispose 时一并释放");
  } finally { env.restore(); }
});

test("P0-02 页面暂停与恢复：墙钟走了很久的结果判陈旧，走一步并新回读后恢复", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env); env.fake.flushMaps(); await settle();
    let v = stepOnce(env); env.fake.flushMaps(); await settle();
    assert.equal(stepOnce(env).source, "gpu", "暂停前正常消费");
    env.clock.advance(5000);       // 页面暂停 5 秒：物理时钟不走
    v = stepOnce(env);
    assert.equal(v.source, "cpu", "暂停前的那份结果不拿来渲染（步差虽小、墙钟龄已 5s）");
    env.fake.flushMaps(); await settle();
    v = stepOnce(env);
    assert.equal(v.source, "gpu", "恢复后第一步的新回读即可消费");
    env.manager.dispose();
  } finally { env.restore(); }
});

test("P0-02 新鲜度真值表：代际、点数、布局、步差、墙钟逐项钉住（含来自未来的结果）", async () => {
  const env = await setup();
  try {
    env.fx.manager.maybeActivate(env.plow);
    stepOnce(env); env.fake.flushMaps(); await settle();
    stepOnce(env); env.fake.flushMaps(); await settle();
    const p = env.fx.manager._test.patch(), fresh = env.fx.manager._test.fresh, now = env.clock.now();
    const good = () => ({ sessionEpoch: p.epoch, patchId: p.id, pointCount: p.solver.count, positions: new Float32Array(p.solver.count * 2),
      physicsStepId: p.stepSeq - 1, completedAt: now - 16 });
    assert.equal(fresh(p, good()), true, "基准：合规结果判新鲜");
    const bad = (mutate, why) => { const r = good(); mutate(r); assert.equal(fresh(p, r), false, why); };
    bad((r) => { r.sessionEpoch += 1; }, "会话代际不符（旧实例的结果）");
    bad((r) => { r.patchId += 1; }, "patch id 不符（旧 patch 的结果）");
    bad((r) => { r.pointCount += 1; }, "点数不符");
    bad((r) => { r.positions = new Float32Array(3); }, "布局不符（长度不是 2×count）");
    bad((r) => { r.positions = null; }, "没有位置");
    bad((r) => { r.physicsStepId = p.stepSeq + 1; }, "结果来自未来");
    bad((r) => { r.physicsStepId = NaN; }, "物理步号是 NaN");
    bad((r) => { r.physicsStepId = p.stepSeq - 3; }, "步差 3 超过兼容基线 2");
    bad((r) => { r.completedAt = now - 1001; }, "墙钟龄超过 1s");
    bad((r) => { r.completedAt = now + 5; }, "完成时间来自未来");
    bad((r) => { r.completedAt = NaN; }, "完成时间是 NaN");
    assert.equal(fresh(p, null), false, "没有结果");
    const edge = good(); edge.physicsStepId = p.stepSeq - 2;
    assert.equal(fresh(p, edge), true, "步差恰好 2 仍算新鲜（「正好」不算超过）");
    env.manager.dispose();
  } finally { env.restore(); }
});
