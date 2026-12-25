"use strict";
/* SnowFX 5.2 R2 · P1-04 AUTO 后端决策（24-mpm-auto-mode）。
 *
 * 18 的旧 autoMode 的缺陷（本轮替换的动机）：同一批旧样本反复累计慢速次数；两次判断复用同一个 patch 的
 * 历史样本；GPU 模式没有新 CPU 样本时继续累计 CPU 慢速次数；一次 CPU 探测可能被当成永久切换；每 4 个
 * patch 的探测没有滞回；判据只看 CPU 求解耗时、不含 GPU 的端到端成本（真机回读往返 15–17ms/步，CPU
 * 64–1024 点 p95 ≤1.6ms——拿 CPU 耗时比 GPU 提交耗时必然误判）。
 * 新决策：样本只进它自己 patch 的结论（notePatchEnd 结一次账）；decide 只在 patch 激活时吃结论累计；
 * 端到端判据（CPU p95 须明显高于 GPU 提交＋回读滞后×裕度）；滞回＋驻留＋失败冷却＋有限探测。
 * 红灯证据：24 分片创建前本文件全部用例失败（装载不到 zuMpmCreateAutoMode）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function loadAuto() {
  try {
    const src = pack.fragmentSource("24-mpm-auto-mode");
    const factory = new Function(src + "\nreturn { zuMpmCreateAutoMode: zuMpmCreateAutoMode };");
    const api = factory();
    return api && typeof api.zuMpmCreateAutoMode === "function" ? api : null;
  } catch (e) {
    return null;   /* 分片缺失／装载失败＝红灯证据 */
  }
}
function makeClock(start) {
  const clock = { t: start || 1000 };
  clock.now = () => clock.t;
  clock.advance = (ms) => { clock.t += ms; return clock.t; };
  return clock;
}
/* 驱动一个完整的 patch 生命周期：激活决策 → 注入它自己的样本 → 结束结账。 */
function runPatch(auto, id, o, clock) {
  const input = { gpuReady: o.gpuReady !== false, pointCount: o.points || 1024, substeps: o.substeps || 8,
    massTier: o.massTier || 0, patchId: id };
  const mode = auto.decide(input);
  const scale = { patchId: id, points: input.pointCount, substeps: input.substeps, massTier: input.massTier };
  for (let i = 0; i < (o.cpuN || 0); i++) auto.noteCpuSample(Object.assign({ ms: o.cpuMs !== undefined ? o.cpuMs : 1 }, scale));
  for (let i = 0; i < (o.gpuN || 0); i++) {
    auto.noteGpuSample(Object.assign({ submitMs: o.submitMs !== undefined ? o.submitMs : 0.1,
      readbackMs: o.readbackMs !== undefined ? o.readbackMs : 16, fresh: o.fresh !== false,
      checkpointOk: o.ckpt !== false }, scale));
  }
  auto.notePatchEnd({ patchId: id, mode: mode, outcome: o.outcome || "drained" });
  if (clock) clock.advance(o.gap !== undefined ? o.gap : 16);
  return mode;
}

test("装载：AUTO 分片存在并导出固定 API 面", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片 24-mpm-auto-mode.js 未装载（红灯证据：模块不存在）");
  const clock = makeClock();
  const auto = api.zuMpmCreateAutoMode({ now: clock.now });
  for (const k of ["decide", "noteCpuSample", "noteGpuSample", "notePatchEnd", "noteHostLoad", "onDeviceLost", "reset", "status"]) {
    assert.equal(typeof auto[k], "function", "auto." + k + " 是函数");
  }
  const s = auto.status();
  assert.equal(s.preferredMode, "cpu-only", "初始偏好 cpu-only");
  assert.equal(s.activeMode, "cpu-only");
});

test("本机基准样本下落 cpu-only：CPU p95 1–2ms（M4 Pro／1024 点）连续多个 patch 也不交棒", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  const base = [0.6, 0.9, 1.2, 1.6, 1.4, 1.0, 0.8, 1.6];   /* p50 0.1–1.2、p95 1.6 的量级 */
  for (let i = 0; i < 8; i++) {
    const mode = runPatch(auto, i + 1, { cpuN: 8, cpuMs: base[i % base.length] }, clock);
    assert.equal(mode, "cpu-only", "第 " + (i + 1) + " 个 patch 仍 cpu-only");
  }
  const s = auto.status();
  assert.equal(s.preferredMode, "cpu-only");
  assert.equal(s.pendingMode, null, "从未进入交棒候选");
  assert.equal(s.cooldownRemainingMs, 0);
});

test("慢 CPU 连续多个 patch 才交棒：2 个慢结论后第 3 次激活才换；单慢被快打断则不换", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  assert.equal(runPatch(auto, 1, { cpuN: 8, cpuMs: 6 }, clock), "cpu-only", "第 1 个慢 patch 不换");
  assert.equal(auto.status().pendingMode, "gpu-primary", "进入交棒候选");
  assert.equal(runPatch(auto, 2, { cpuN: 8, cpuMs: 6 }, clock), "cpu-only", "第 2 次激活仍 cpu-only（只有 1 个结论）");
  assert.equal(runPatch(auto, 3, { cpuN: 8, cpuMs: 6 }, clock), "gpu-primary", "2 个慢结论后交棒");
  assert.equal(auto.status().preferredMode, "gpu-primary");
  assert.equal(auto.status().lastStableMode, "cpu-only", "记录被换下的稳定模式");
  /* 对照：单慢接单快（滞回带内被打断），永远不交棒。 */
  const auto2 = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto2, 1, { cpuN: 8, cpuMs: 6 }, clock);
  runPatch(auto2, 2, { cpuN: 8, cpuMs: 1 }, clock);
  runPatch(auto2, 3, { cpuN: 8, cpuMs: 6 }, clock);
  runPatch(auto2, 4, { cpuN: 8, cpuMs: 1 }, clock);
  runPatch(auto2, 5, { cpuN: 8, cpuMs: 6 }, clock);
  assert.equal(auto2.status().preferredMode, "cpu-only", "不连续的慢结论（1、3、5 慢，中间被快打断）不交棒");
});

test("端到端判据：CPU 慢（10ms）交棒后，GPU e2e 16ms 高于 CPU×裕度 → 两个 costly 结论回 CPU，且不进失败冷却", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 30 }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 30 }, clock);
  assert.equal(runPatch(auto, 3, { gpuN: 8, submitMs: 0.1, readbackMs: 16 }, clock), "gpu-primary", "e2e 16 < 30/1.5：交棒");
  assert.equal(runPatch(auto, 4, { gpuN: 8, submitMs: 0.1, readbackMs: 60 }, clock), "gpu-primary", "回读劣化第 1 个 patch：1 个 costly 结论不回");
  runPatch(auto, 5, { gpuN: 8, submitMs: 0.1, readbackMs: 60 }, clock);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 6 }), "gpu-primary", "costly×2 仍受最小驻留约束（成本型不是失败）");
  runPatch(auto, 6, { gpuN: 8, submitMs: 0.1, readbackMs: 60 }, clock);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 7 }), "cpu-only", "驻留期满：端到端不划算回 CPU");
  const s = auto.status();
  assert.equal(s.preferredMode, "cpu-only");
  assert.equal(s.cooldownRemainingMs, 0, "成本型回退不是失败，不进冷却");
});

test("新鲜度不达标：fresh=false 连续 2 个 GPU patch → 回 CPU 并冷却，冷却期内慢 CPU 也不再交棒", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 30 }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 30 }, clock);
  assert.equal(runPatch(auto, 3, { gpuN: 8, fresh: true }, clock), "gpu-primary");
  assert.equal(runPatch(auto, 4, { gpuN: 8, fresh: false }, clock), "gpu-primary", "1 个坏 patch 不回（滞回）");
  runPatch(auto, 5, { gpuN: 8, fresh: false }, clock);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 6 }), "cpu-only", "新鲜占比不过线回 CPU");
  const s = auto.status();
  assert.equal(s.preferredMode, "cpu-only");
  assert.ok(s.cooldownRemainingMs > 0, "失败冷却启动：" + s.cooldownRemainingMs);
  /* 冷却期内：慢 CPU 结论连续积累也不交棒。 */
  for (let i = 6; i <= 9; i++) {
    assert.equal(runPatch(auto, i, { cpuN: 8, cpuMs: 30 }, clock), "cpu-only", "冷却期内第 " + i + " 个 patch 不交棒");
  }
  assert.ok(auto.status().cooldownRemainingMs > 0 || auto.status().preferredMode === "cpu-only", "冷却尚未放开");
  /* 冷却独自起作用的那一步（终审补钉）：换回 CPU 后已跑满 4 个 patch——最小驻留放开、慢结论也攒够，只差冷却没过期。
   * 上面循环里的每个 patch 都同时被最小驻留挡着：只删掉冷却判定（decide 里的 cooldown 分支）它们照样全绿；这一步会变红。 */
  assert.ok(auto.status().cooldownRemainingMs > 0, "仍在冷却期内：" + auto.status().cooldownRemainingMs.toFixed(0) + "ms");
  assert.equal(runPatch(auto, 10, { cpuN: 8, cpuMs: 30 }, clock), "cpu-only", "最小驻留已满、慢结论够数，只因为还在冷却期就不交棒");
  assert.equal(auto.status().preferredMode, "cpu-only", "偏好仍是 CPU");
  assert.ok(auto.status().cooldownRemainingMs > 0, "冷却仍在计时");
  /* 冷却过期后再连吃 2 个慢结论（驻留满足）才重新交棒。 */
  clock.advance(11000);
  assert.equal(runPatch(auto, 10, { gpuN: 8 }, clock), "gpu-primary", "冷却过期＋冷却期攒下的连续慢结论后重新交棒");
  assert.equal(auto.status().cooldownRemainingMs, 0, "重新交棒后无失败冷却（这次的证据是新鲜的）");
});

test("检查点不达标与硬失败：ckpt=false 连续 2 个回 CPU；takeover／device-lost 一个 patch 即回＋冷却", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock();
  let auto = api.zuMpmCreateAutoMode({ now: clock.now });
  let id = 0;
  function handoff() {
    runPatch(auto, ++id, { cpuN: 8, cpuMs: 30 }, clock);
    runPatch(auto, ++id, { cpuN: 8, cpuMs: 30 }, clock);
    assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: id + 1 }), "gpu-primary", "已交棒");
  }
  handoff();
  runPatch(auto, ++id, { gpuN: 8, ckpt: false }, clock);
  runPatch(auto, ++id, { gpuN: 8, ckpt: false }, clock);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: id + 1 }), "cpu-only", "检查点占比不过线回 CPU");
  assert.ok(auto.status().cooldownRemainingMs > 0, "检查点失败同进冷却");
  /* 硬失败：单个 device-lost 结局在下一次激活即回 CPU＋冷却（不等第二个结论、不受最小驻留限制）。 */
  clock.advance(11000);
  auto = api.zuMpmCreateAutoMode({ now: clock.now });
  id = 0;
  handoff();
  runPatch(auto, ++id, { gpuN: 8, outcome: "device-lost" }, clock);
  assert.equal(auto.status().preferredMode, "gpu-primary", "patch 进行中不改模式");
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: id + 1 }), "cpu-only", "device-lost 下一次激活即回 CPU");
  assert.ok(auto.status().cooldownRemainingMs > 0);
  /* takeover 结局同理。 */
  clock.advance(11000);
  auto = api.zuMpmCreateAutoMode({ now: clock.now });
  id = 0;
  handoff();
  runPatch(auto, ++id, { gpuN: 8, outcome: "takeover" }, clock);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: id + 1 }), "cpu-only", "接管下一次激活即回 CPU");
  /* 运行中的设备丢失（onDeviceLost 钩子）：立即回 CPU 并冷却。 */
  clock.advance(11000);
  auto = api.zuMpmCreateAutoMode({ now: clock.now });
  id = 0;
  handoff();
  auto.onDeviceLost();
  const s = auto.status();
  assert.equal(s.preferredMode, "cpu-only", "onDeviceLost 直接交回 CPU");
  assert.ok(s.cooldownRemainingMs > 0, "设备丢失进冷却");
});

test("有限探测：GPU 连跑 4 个 patch 后安排至多一个 CPU 探测；探测结论落滞回带保持原决定；一个快探测即交回但不是永久切换", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 30 }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 30 }, clock);
  for (let i = 3; i <= 6; i++) assert.equal(runPatch(auto, i, { gpuN: 8 }, clock), "gpu-primary", "GPU patch " + i);
  const probe1 = runPatch(auto, 7, { cpuN: 2, cpuMs: 3 }, clock);   /* 第 7 个 patch＝CPU 探测，结论落 2–4ms 滞回带 */
  assert.equal(probe1, "cpu-only", "探测 patch 跑 CPU");
  assert.equal(auto.status().probeMode, null, "探测 patch 结束后 probeMode 清空");
  assert.equal(runPatch(auto, 8, { gpuN: 8 }, clock), "gpu-primary", "滞回带结论保持 GPU");
  for (let i = 9; i <= 11; i++) assert.equal(runPatch(auto, i, { gpuN: 8 }, clock), "gpu-primary");
  assert.equal(runPatch(auto, 12, { cpuN: 2, cpuMs: 1 }, clock), "cpu-only", "第二次探测（快，与上次探测隔 5 个 patch）");
  /* 整合修订：一个快探测 patch（几十个 CPU 样本的 p90）一票即交回——机器变快后多跑 4–8 个 GPU patch 只换来滞后。
   * 「不是永久切换」：交回后仍要连续 2 个慢结论（且过最小驻留）才会再交棒。 */
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 13 }), "cpu-only", "一个快探测即交回 CPU");
  assert.equal(runPatch(auto, 13, { cpuN: 8, cpuMs: 30 }, clock), "cpu-only", "慢结论 1：不交棒");
  assert.equal(runPatch(auto, 14, { cpuN: 8, cpuMs: 30 }, clock), "cpu-only", "慢结论 2：最小驻留（换模式后 4 个 patch）未满，先不切");
  assert.equal(runPatch(auto, 15, { cpuN: 8, cpuMs: 30 }, clock), "cpu-only");
  assert.equal(runPatch(auto, 16, { cpuN: 8, cpuMs: 30 }, clock), "cpu-only", "换回 CPU 后的第 4 个 patch 还没结束：最小驻留未满");
  assert.equal(runPatch(auto, 17, { cpuN: 8, cpuMs: 30 }, clock), "gpu-primary", "慢结论持续且最小驻留（4 个 patch）已满：再次交棒（所以快探测不是永久切换）");
  assert.equal(auto.status().probes, 2, "探测次数计在诊断里");
});

test("同一样本不重复累计：一个 patch 的多步样本只产出一个结论；decide 反复调用不加重累计；旧 patch 的迟到样本被忽略", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 40, cpuMs: 6 }, clock);   /* 40 个样本（旧实现会按样本次数累计） */
  assert.equal(auto.status().streaks.slow, 1, "一个 patch 只产出一个慢结论");
  for (let i = 0; i < 10; i++) {
    assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 99 }), "cpu-only", "反复 decide 不换");
  }
  assert.equal(auto.status().streaks.slow, 1, "decide 不吃样本、不加重累计");
  assert.equal(runPatch(auto, 2, { cpuN: 8, cpuMs: 6 }, clock), "cpu-only", "第 2 个慢 patch 仍不换");
  runPatch(auto, 3, { cpuN: 8, cpuMs: 6 }, clock);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 4 }), "gpu-primary", "第 3 次激活交棒");
  /* 旧 patch 的迟到样本：被记为陈旧并忽略，不影响当前 patch 的结论。 */
  const before = auto.status().staleSamples;
  auto.noteCpuSample({ patchId: 1, points: 1024, substeps: 8, massTier: 0, ms: 6 });
  assert.ok(auto.status().staleSamples > before, "迟到样本计数为陈旧");
  assert.equal(auto.status().streaks.slow, 0, "交棒后慢速计数已随切换归零，迟到样本不加回来");
});

test("GPU 模式不累计 CPU 慢速次数：无 CPU 样本的 GPU patch 结论不碰 slow 计数，探测节拍照常", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 30 }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 30 }, clock);
  /* 手工驱动 patch3：中途注入 30 个慢 CPU 样本（gpu-primary 下 CPU 不求解，正常不会发生）。 */
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 3 }), "gpu-primary");
  for (let i = 0; i < 8; i++) auto.noteGpuSample({ patchId: 3, points: 1024, substeps: 8, massTier: 0, submitMs: 0.1, readbackMs: 16, fresh: true, checkpointOk: true });
  for (let i = 0; i < 30; i++) auto.noteCpuSample({ patchId: 3, points: 1024, substeps: 8, massTier: 0, ms: 30 });
  auto.notePatchEnd({ patchId: 3, mode: "gpu-primary", outcome: "drained" });
  clock.advance(16);
  assert.equal(auto.status().streaks.slow, 0, "GPU patch 的结论不累计 CPU 慢速");
  assert.equal(auto.status().preferredMode, "gpu-primary");
  /* 探测节拍不被打乱：patch3–6 是 4 个 GPU patch，第 7 个是探测。 */
  runPatch(auto, 4, { gpuN: 8 }, clock);
  runPatch(auto, 5, { gpuN: 8 }, clock);
  runPatch(auto, 6, { gpuN: 8 }, clock);
  const mode7 = runPatch(auto, 7, { cpuN: 8, cpuMs: 30 }, clock);
  assert.equal(mode7, "cpu-only", "第 7 个 patch 是 CPU 探测");
  assert.equal(auto.status().streaks.slow, 0, "慢探测结论也不给 slow 计数加码");
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 8 }), "gpu-primary", "探测后回到 GPU");
});

test("模式只在 patch 边界变化：patch 进行中的任何 note 都不改 preferred／active", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 6 }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 6 }, clock);
  const mode3 = auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 3 });
  assert.equal(mode3, "gpu-primary");
  const before = auto.status();
  for (let i = 0; i < 50; i++) {
    auto.noteGpuSample({ patchId: 3, points: 1024, substeps: 8, massTier: 0, submitMs: 0.1, readbackMs: 16, fresh: false, checkpointOk: false });
    auto.noteCpuSample({ patchId: 3, points: 1024, substeps: 8, massTier: 0, ms: 20 });
    auto.noteHostLoad(1);
  }
  const after = auto.status();
  assert.equal(after.preferredMode, before.preferredMode, "样本不切换模式");
  assert.equal(after.activeMode, before.activeMode);
  assert.equal(after.probeMode, before.probeMode);
  auto.notePatchEnd({ patchId: 3, mode: "gpu-primary", outcome: "drained" });
  clock.advance(16);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 4 }), "gpu-primary", "单个坏 patch 的样本不改模式（结论要凑滞回）");
});

test("gpuReady=false 恒 cpu-only：无论历史结论与偏好", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 6, gpuReady: false }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 6, gpuReady: false }, clock);
  for (let i = 3; i <= 8; i++) {
    assert.equal(runPatch(auto, i, { cpuN: 8, cpuMs: 6, gpuReady: false }, clock), "cpu-only", "无 GPU 恒 cpu-only");
  }
  assert.equal(auto.status().preferredMode, "cpu-only");
  assert.equal(auto.status().cooldownRemainingMs, 0, "无 GPU 不是失败，不进冷却");
});

test("宿主负载：高负载时不交棒；noteHostLoad 缺省未知不拦", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  runPatch(auto, 1, { cpuN: 8, cpuMs: 6 }, clock);
  runPatch(auto, 2, { cpuN: 8, cpuMs: 6 }, clock);
  auto.noteHostLoad(0.95);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 3 }), "cpu-only", "高宿主负载不交棒");
  assert.equal(auto.status().preferredMode, "cpu-only");
  auto.noteHostLoad(0.2);
  assert.equal(auto.decide({ gpuReady: true, pointCount: 1024, substeps: 8, massTier: 0, patchId: 4 }), "gpu-primary", "负载回落后交棒");
});

test("状态有界：10000 个 patch 后样本窗口、理由环形、桶数都不增长", () => {
  const api = loadAuto();
  assert.ok(api, "AUTO 分片未装载");
  const clock = makeClock(), auto = api.zuMpmCreateAutoMode({ now: clock.now });
  const pattern = [
    { cpuN: 8, cpuMs: 6 }, { cpuN: 8, cpuMs: 6 },
    { gpuN: 8, submitMs: 0.1, readbackMs: 16 }, { gpuN: 8, submitMs: 0.1, readbackMs: 16, fresh: false },
    { gpuN: 8, submitMs: 0.1, readbackMs: 30, fresh: false }, { cpuN: 8, cpuMs: 0.8 },
    { gpuN: 8, submitMs: 0.1, readbackMs: 16 }, { cpuN: 8, cpuMs: 3 }
  ];
  for (let i = 1; i <= 10000; i++) {
    runPatch(auto, i, pattern[i % pattern.length], clock);
    if (i % 5000 === 0) auto.reset();
  }
  const s = auto.status();
  assert.ok(s.sampleWindow.buckets.length <= 48, "桶数不超过 48（4 点数档 × 3 子步档 × 4 质量档）：" + s.sampleWindow.buckets.length);
  for (const b of s.sampleWindow.buckets) {
    assert.ok(b.cpuN <= 16 && b.gpuSubmitN <= 16 && b.gpuReadbackN <= 16 && b.gpuE2eN <= 16, "每桶每指标样本 ≤ 环容量 16");
  }
  assert.ok(s.reasons.length <= 8, "理由环形 ≤8：" + s.reasons.length);
  assert.ok(s.staleSamples < 100000, "陈旧样本计数有界增长（每 patch 至多 1）");
  assert.equal(typeof s.cooldownRemainingMs, "number");
  /* reset 后窗口清空。 */
  auto.reset();
  const r = auto.status();
  assert.equal(r.sampleWindow.buckets.length, 0, "reset 清空样本窗口");
  assert.equal(r.preferredMode, "cpu-only", "reset 回初始偏好");
  assert.equal(r.reasons.length, 0, "reset 清空理由");
});
