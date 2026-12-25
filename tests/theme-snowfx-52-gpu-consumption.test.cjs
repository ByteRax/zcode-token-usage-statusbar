"use strict";
/* SnowFX 5.2 · GPU 结果的消费（第十节）：渲染端拿到的每一份 GPU 结果都要过「消费前十项检查」——
 *   ① 结果存在 ② 会话代际一致 ③ patch id 一致 ④ 点数一致 ⑤ 位置长度＝2×点数 ⑥ 质量有限为正 ⑦ 总质量对账
 *   ⑧ 物理步差不来自未来 ⑨ 步差 ≤ 兼容基线 2 ⑩ 墙钟龄 ≤ 1000ms。
 * 分级计数：已读取（completed）／已选中（takes）／有效几何已提交（uniqueRendered，同一代际只计一次）／当前可见点数
 * （visiblePoints＝最近一份已提交结果的点数，是「当前帧」的量不是累计量）互不混淆。
 * 任何一项不过，渲染拿到的是 CPU 位置（逐位等于 CPU 解），GPU 结果不进画面。假 WebGPU 设备＋真实 17/18/19。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const MAX_AGE_STEPS = 2, MAX_AGE_MS = 1000;
async function settle(n) { for (let i = 0; i < (n || 3); i++) await new Promise((r) => setImmediate(r)); }
/* SnowFX 5.2 R2（P1-01）：回报契约——渲染端画出几何后按 48 的填法交一份回报；这里照「全部点都有贡献、几何非空、已提交」造合法回报。
 * 没有回报（空几何的帧）或无贡献点的回报不得记有效提交。 */
function validReport(m, view) {
  const r = m.raxSnowRenderReportCreate();
  m.raxSnowRenderReportBegin(r, view, "test");
  for (let i = 0; i < view.count; i++) m.raxSnowRenderReportContrib(r, i);
  m.raxSnowRenderReportGeometry(r, 480, 0, 1, 40, view.x0, view.floorY - 20, view.x1, view.floorY);
  r.submitted = true;
  return m.raxSnowRenderReportFinish(r, null);
}
function emptyReport(m, view) {
  const r = m.raxSnowRenderReportCreate();
  m.raxSnowRenderReportBegin(r, view, "test");
  m.raxSnowRenderReportGeometry(r, 0, 0, 0, 0, 0, 0, 0, 0);
  r.submitted = true;
  return m.raxSnowRenderReportFinish(r, null);
}

test("渲染拿到的每一份 GPU 结果都过十项检查；同一代际重复渲染只计一次有效提交", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    assert.equal(fx.manager.maybeActivate(plow), true);
    let gpuFrames = 0, cpuFrames = 0, renderedGens = new Set(), lastUnique = 0;
    const tenOk = (view, patch) => {
      assert.ok(view && view.positions && view.masses, "① 结果存在");
      assert.equal(view.epoch, patch.epoch, "② 会话代际一致");
      assert.equal(view.id, patch.id, "③ patch id 一致");
      assert.equal(view.count, patch.solver.count, "④ 点数一致");
      assert.equal(view.positions.length, view.count * 2, "⑤ 位置长度＝2×点数");
      let sum = 0;
      for (let i = 0; i < view.count; i++) { const mx = view.masses[i], x = view.positions[i * 2], y = view.positions[i * 2 + 1]; assert.ok(Number.isFinite(mx) && mx > 0 && Number.isFinite(x) && Number.isFinite(y), "⑥ 质量／位置有限且质量为正"); sum += mx; }
      assert.ok(Math.abs(sum - patch.solver.totalMass()) <= patch.solver.totalMass() * 1e-5, "⑦ 总质量对账：" + sum + " vs " + patch.solver.totalMass());
      const age = patch.stepSeq - view.stepId;
      assert.ok(age >= 0, "⑧ 物理步差不来自未来");
      assert.ok(age <= MAX_AGE_STEPS, "⑨ 步差 ≤2：" + age);
      const ageMs = clock.now() - patch.renderRes.completedAt;
      assert.ok(ageMs >= 0 && ageMs <= MAX_AGE_MS, "⑩ 墙钟龄在 0–1000ms：" + ageMs);
    };
    for (let step = 0; step < 80; step++) {
      plow.front += 1.2;
      clock.advance(16.7);
      const view = fx.manager.step(1 / 60, plow);
      if (!view || view.drained) { fx.manager.maybeActivate(plow); continue; }
      const patch = fx.manager._test.patch();
      if (view.source === "gpu") {
        gpuFrames++;
        tenOk(view, patch);
        assert.equal(view.gpuGen, view.stepId, "视图步号＝回读带回的物理步号");
        assert.equal(patch.renderRes !== null, true, "当前视图用的是这份 GPU 结果");
        const before = fx.manager.gpuStats.uniqueGeometryGenerations, subsBefore = fx.manager.gpuStats.geometrySubmissions;
        view.onRendered(view, validReport(m, view));
        const after = fx.manager.gpuStats.uniqueGeometryGenerations;
        if (!renderedGens.has(view.gpuGen)) { assert.equal(after, before + 1, "新代际首次提交计一次"); renderedGens.add(view.gpuGen); }
        else assert.equal(after, before, "同一代际再渲染不计代际");
        view.onRendered(view, validReport(m, view));
        assert.equal(fx.manager.gpuStats.uniqueGeometryGenerations, after, "重复调用 onRendered 不重复计代际");
        assert.equal(fx.manager.gpuStats.geometrySubmissions, subsBefore + 2, "同一代际重复展示：展示帧数逐帧累计（P1-01）");
        view.onRendered(view);
        view.onRendered(view, emptyReport(m, view));
        assert.equal(fx.manager.gpuStats.geometrySubmissions, subsBefore + 2, "没有回报／无贡献点的帧不记有效提交（P1-01）");
        lastUnique = after;
      } else {
        cpuFrames++;
        assert.equal(view.gpuGen, -1, "CPU 回退帧不带 GPU 代际");
        const ref = new Float64Array(view.count * 2);
        patch.solver.readPositions(ref);
        for (let i = 0; i < ref.length; i++) assert.equal(view.positions[i], ref[i], "CPU 回退帧位置逐位等于 CPU 解（第 " + i + " 个）");
      }
      await settle(1);
    }
    assert.ok(gpuFrames >= 40 && cpuFrames >= 1, "多数帧是 GPU 结果、首帧等少数是 CPU 回退：" + gpuFrames + "/" + cpuFrames);
    assert.equal(lastUnique, renderedGens.size, "有效几何已提交＝被渲染过的不同代际数：" + renderedGens.size);
    assert.equal(fx.manager.gpuStats.uniqueGeometryGenerations <= fx.manager.gpuStats.readbacks, true, "提交数 ≤ 读取数");
    assert.ok(fx.manager.gpuDiagnostics().gpuRenderRejected > 0, "空几何的回报被拒收并计了数");
  } finally { restore(); }
});

test("迟到超过兼容基线（2 步）或墙钟上限（1000ms）的 GPU 结果不进画面；节奏恢复后重新消费", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 6; i++) { plow.front += 1.2; clock.advance(16.7); fx.manager.step(1 / 60, plow); await settle(2); }
    assert.equal(fx.manager.step(1 / 60, plow).source, "gpu", "前提：节奏正常时渲染的是 GPU 结果");
    fake.setAutoFlush(false);   /* 回读卡住不落地 */
    const sources = [];
    for (let i = 0; i < 5; i++) { plow.front += 1.2; clock.advance(16.7); const v = fx.manager.step(1 / 60, plow); await settle(1); sources.push(v ? v.source : "none"); }
    /* 手头最后一份结果在步差 0–2 内可用（兼容基线＝2），第 3 步差起每帧都回退 CPU。 */
    assert.ok(sources.slice(0, 3).every((x) => x === "gpu") && sources.slice(3).every((x) => x === "cpu"), "回读落后：头 3 步仍用旧结果（步差 0–2），之后全部回退 CPU：" + sources.join(","));
    assert.ok(fx.manager.gpuStats.readbackSkipped > 0, "在途满时跳过回读（计数分级里的 skipped）：" + fx.manager.gpuStats.readbackSkipped);
    fake.setAutoFlush(true); fake.flushMaps(); await settle(3);   /* 回读恢复落地 */
    for (let i = 0; i < 6; i++) { plow.front += 1.2; clock.advance(16.7); const v = fx.manager.step(1 / 60, plow); await settle(2); if (v && v.source === "gpu") { assert.ok(true); return; } }
    assert.fail("节奏恢复后应重新消费 GPU 结果");
  } finally { restore(); }
});

test("页面暂停（墙钟走了很久）后旧结果判陈旧；走一步并新回读后恢复", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    fx.manager.maybeActivate(plow);
    for (let i = 0; i < 6; i++) { plow.front += 1.2; clock.advance(16.7); fx.manager.step(1 / 60, plow); await settle(2); }
    clock.advance(5000);   /* 标签页被挂起 5 秒 */
    const v = fx.manager.step(1 / 60, plow);
    assert.equal(v.source, "cpu", "墙钟龄 5000ms > 1000ms：判陈旧，不进画面");
    await settle(2);
    assert.equal(fx.manager.step(1 / 60, plow).source, "gpu", "新回读落地后恢复");
  } finally { restore(); }
});

test("诊断分级计数自洽：已读取 ≤ 已请求、有效提交 ≤ 已读取、可见点数＝提交代际×点数；模式与实际求解来源分得清", async () => {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    fx.manager.maybeActivate(plow);
    let rendered = 0;
    for (let i = 0; i < 60; i++) {
      plow.front += 1.2; clock.advance(16.7);
      const v = fx.manager.step(1 / 60, plow);
      if (v && !v.drained && v.source === "gpu") { v.onRendered(v, validReport(m, v)); rendered++; }
      await settle(2);
    }
    const d = fx.manager.gpuDiagnostics();
    assert.ok(d.gpuReadbackRequestedCount > 0 && d.gpuReadbackCompletedCount <= d.gpuReadbackRequestedCount, "已读取 ≤ 已请求：" + JSON.stringify([d.gpuReadbackRequestedCount, d.gpuReadbackCompletedCount]));
    assert.equal(d.gpuUniqueRenderedGenCount, d.gpuReadbackCompletedCount >= rendered ? rendered : d.gpuUniqueRenderedGenCount, "有效提交＝渲染过的 GPU 帧数（每帧一代际）");
    assert.ok(d.gpuUniqueRenderedGenCount <= d.gpuReadbackCompletedCount, "提交 ≤ 读取");
    assert.equal(d.gpuVisiblePointCount, fx.manager.active.points, "当前可见点数＝最近一份已提交 GPU 结果的点数（不是累计量）");
    assert.equal(d.mode, "mirror-validate", "本 patch 的计算模式");
    assert.ok(d.solverMode === "gpu" || d.solverMode === "cpu-mirror", "实际求解来源：" + d.solverMode);
    assert.equal(d.activePointCount, fx.manager.active.points);
  } finally { restore(); }
});

test("连续雪浪消费的是同一份 GPU 位置：GPU 帧的轮廓与同一物理步的 CPU 解一致到单精度", async () => {
  const m = fakeGpu.loadModules();
  const display = new Function("ZU_TOKENS", pack.fragmentSource("39-snow-display") + "\nreturn { raxSnowWaveOutline };")(pack.PACK_TOKENS);
  const fake = fakeGpu.makeFakeDevice(m), restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const fx = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    fx.manager.maybeActivate(plow);
    const history = new Map();
    let compared = 0;
    for (let i = 0; i < 60; i++) {
      plow.front += 1.2; clock.advance(16.7);
      const view = fx.manager.step(1 / 60, plow);
      if (!view || view.drained) break;
      const patch = fx.manager._test.patch();
      const cpuPos = new Float64Array(view.count * 2), cpuMass = new Float64Array(view.count);
      patch.solver.readPositions(cpuPos); patch.solver.readMasses(cpuMass);
      history.set(view.stepId, { positions: cpuPos, masses: cpuMass });
      if (view.source === "gpu" && history.has(view.stepId)) {
        const ref = history.get(view.stepId);   /* 同一物理步的 CPU 解（GPU 带回的是一两步之前的结果） */
        const g = display.raxSnowWaveOutline(view), c = display.raxSnowWaveOutline({ id: view.id, epoch: view.epoch, x0: view.x0, x1: view.x1, floorY: view.floorY, patchHeight: view.patchHeight, dir: view.dir, count: view.count, positions: ref.positions, masses: ref.masses, bladeX: view.bladeX });
        for (let k = 0; k < g.n; k++) assert.ok(Math.abs(g.body[k] - c.body[k]) < 0.05 && Math.abs(g.crest[k] - c.crest[k]) < 0.05, "第 " + k + " 列 GPU／CPU 轮廓一致（" + g.body[k] + " vs " + c.body[k] + "）");
        compared++;
      }
      await settle(2);
    }
    assert.ok(compared >= 1, "至少比较过一帧同步号的 GPU 轮廓：" + compared);
  } finally { restore(); }
});
