"use strict";
/* SnowFX 5.2 R2 · P1-01 渲染回报契约（48-render-report）与 19 侧有效提交计数。
 *
 * 旧病：42／11 在没有画出几何时照发 patch.onRendered，19 把回读点数直接记成「可见点」——
 * 「GPU 算完／回读完／被选中／有贡献／几何非空／已提交」被并成一个数。本轮把判定拆进 48：
 *   finish＝几何级（有贡献点、几何非空、有限 bounds、面积过阈值、与 clip 有交集），
 *   verdict＝代际级（来源 GPU、代际一致、确实已提交），19 的 noteRendered(res, report) 做二道校验后
 *   分别记 geometrySubmissions（逐帧）／uniqueGeometryGenerations（逐代际）等语义独立的计数。
 * 本文件两个装载域：48 单测只装 48；19 集成装 17＋19（＋48 或不装，覆盖无 48 分片时的内联校验回退）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const gpuFake = require("./helpers/snowfx-gpu-fake.cjs");

/* 48 单独装载（契约函数自足，不依赖其他分片）。 */
function loadReport() {
  return pack.loadFragments(["48-render-report"], {});
}
/* 17＋19（可选 48）进同一个 new Function 作用域——与 tests/helpers/snowfx-gpu-fake.cjs 的 loadModules
 * 同型，但不装 18（18 正被并行代理修改；19 的 noteRendered 计数不经过 18）。 */
function loadScope(withReport) {
  const names = ["zuMpmCreateSolver", "zuGpuMpmCreate", "zuGpuMpmPackParticles", "ZU_GPU_MPM_PARTICLE_FLOATS",
    "raxSnowRenderReportCreate", "raxSnowRenderReportBegin", "raxSnowRenderReportContrib", "raxSnowRenderReportGeometry",
    "raxSnowRenderReportFinish", "raxSnowRenderReportVerdict"];
  const shards = ["17-mpm-solver", "19-gpu-mpm"];
  if (withReport) shards.push("48-render-report");
  const source = shards.map((n) => pack.fragmentSource(n)).join("\n");
  const factory = new Function("GPUShaderStage", "GPUBufferUsage", "GPUMapMode",
    source + "\nvar __o = {};\n[" + names.map((n) => JSON.stringify(n)).join(",") +
    "].forEach(function (k) { try { __o[k] = eval(k); } catch (e) { __o[k] = undefined; } });\nreturn __o;");
  return factory({ COMPUTE: 4 }, gpuFake.GPU_USAGE, { READ: 1 });
}

/* ── 48 契约单测 ── */
test("Begin 清点标记：贡献、几何、提交与判定位全部归零，身份字段取自补丁视图", () => {
  const api = loadReport();
  const r = api.raxSnowRenderReportCreate();
  r.contributingPointCount = 99; r.contourCount = 7; r.submitted = true; r.valid = true; r.reason = "solid";
  r._contrib[0] = 1; r._contrib[1] = 1;
  api.raxSnowRenderReportBegin(r, { epoch: 3, id: 9, stepId: 42, count: 128, source: "gpu" }, "pixi");
  assert.equal(r.sessionEpoch, 3); assert.equal(r.patchId, 9); assert.equal(r.physicsStepId, 42);
  assert.equal(r.source, "gpu"); assert.equal(r.backend, "pixi"); assert.equal(r.selectedPointCount, 128);
  assert.equal(r.contributingPointCount, 0, "Begin 清贡献计数");
  assert.equal(r.contourCount, 0); assert.equal(r.submitted, false); assert.equal(r.valid, false); assert.equal(r.reason, "");
  assert.equal(api.raxSnowRenderReportFinish(r, null).valid, false, "清掉的贡献标记让 Finish 立即拒绝");
  assert.equal(r.reason, "no-contributing-points");
});

test("Contrib 去重与越界忽略：同一个点标多次只算一个，负下标与超出 selectedPointCount 的忽略", () => {
  const api = loadReport();
  const r = api.raxSnowRenderReportCreate();
  api.raxSnowRenderReportBegin(r, { epoch: 1, id: 1, stepId: 1, count: 5, source: "cpu" }, "");
  api.raxSnowRenderReportContrib(r, 2); api.raxSnowRenderReportContrib(r, 2); api.raxSnowRenderReportContrib(r, 2);
  api.raxSnowRenderReportContrib(r, -1); api.raxSnowRenderReportContrib(r, 5); api.raxSnowRenderReportContrib(r, 1e9);
  api.raxSnowRenderReportContrib(r, 4);
  api.raxSnowRenderReportGeometry(r, 50, 0, 2, 0, 0, 0, 30, 20);
  const out = api.raxSnowRenderReportFinish(r, null);
  assert.equal(out.valid, true, "几何级判定通过");
  assert.equal(out.contributingPointCount, 2, "点 2 重复三次只算一个，越界不计");
});

test("Finish 的每种拒绝原因：无贡献／无几何／bounds 非有限或退化／面积非法／面积不过阈值／裁剪区外", () => {
  const api = loadReport();
  function make(count, fn) {
    const r = api.raxSnowRenderReportCreate();
    api.raxSnowRenderReportBegin(r, { epoch: 1, id: 1, stepId: 1, count: count, source: "gpu" }, "");
    fn(r);
    return api.raxSnowRenderReportFinish(r, null);   /* 判定本身是被测行为的一部分 */
  }
  function okBody(r) {
    for (let i = 0; i < Math.min(4, r.selectedPointCount); i++) api.raxSnowRenderReportContrib(r, i);
    api.raxSnowRenderReportGeometry(r, 50, 0, 2, 0, 0, 0, 30, 20);
  }
  assert.equal(make(4, () => {}).reason, "no-contributing-points", "没有点进几何");
  assert.equal(make(4, (r) => { for (let i = 0; i < 4; i++) api.raxSnowRenderReportContrib(r, i); }).reason, "no-geometry", "有贡献点但没填几何");
  assert.equal(make(4, (r) => { okBody(r); r.bounds.x1 = NaN; }).reason, "non-finite-bounds", "bounds 带 NaN");
  assert.equal(make(4, (r) => { okBody(r); r.bounds.x1 = r.bounds.x0; }).reason, "non-finite-bounds", "零宽的退化 bounds");
  assert.equal(make(4, (r) => { okBody(r); r.solidArea = NaN; }).reason, "non-finite-area", "面积 NaN");
  assert.equal(make(4, (r) => { okBody(r); r.solidArea = -1; }).reason, "non-finite-area", "负面积");
  assert.equal(make(4, (r) => { okBody(r); r.solidArea = 3.9; }).reason, "area-below-threshold", "实体 3.9px² 低于 4px² 阈值");
  assert.equal(make(4, (r) => { okBody(r); r.solidArea = 4; }).reason, "solid", "实体恰好 4px² 过阈值（边界含等号）");
  assert.equal(make(4, (r) => { okBody(r); r.solidArea = 0; r.crestArea = 2.9; }).reason, "area-below-threshold", "只剩雪尖但 2.9px² 不过");
  assert.equal(make(4, (r) => { okBody(r); r.solidArea = 0; r.crestArea = 3; }).reason, "crest-only", "只剩雪尖 3px² 过阈值");
  const clipped = make(4, (r) => { okBody(r); });
  assert.equal(api.raxSnowRenderReportFinish(clipped, { x0: 40, y0: 0, x1: 80, y1: 100 }).reason, "outside-clip", "bounds 与裁剪区无交集");
  assert.equal(api.raxSnowRenderReportFinish(clipped, { x0: 29, y0: 0, x1: 80, y1: 100 }).valid, true, "1px 交集就算在内");
  assert.equal(api.raxSnowRenderReportFinish(make(4, (r) => { okBody(r); }), null).valid, true, "clip=null 不过这道检查（不等于通过）");
});

function fullReport(api, identity, opts) {
  const r = api.raxSnowRenderReportCreate();
  api.raxSnowRenderReportBegin(r, identity, "test");
  const n = Math.min(opts.contrib === undefined ? 6 : opts.contrib, identity.count);
  for (let i = 0; i < n; i++) api.raxSnowRenderReportContrib(r, i);
  api.raxSnowRenderReportGeometry(r, opts.solid === undefined ? 50 : opts.solid, opts.crest || 0, 3, 0, 0, 0, 30, 20);
  api.raxSnowRenderReportFinish(r, opts.clip || null);
  if (!("submitted" in opts) || opts.submitted) r.submitted = true;
  return r;
}
function gpuIdentity(extra) {
  return Object.assign({ epoch: 7, id: 2, stepId: 11, count: 64, source: "gpu" }, extra || {});
}

test("Verdict 的每种拒绝条件：未判过／未提交／CPU 来源／代际或点数对不上／面积太小", () => {
  const api = loadReport();
  const res = { sessionEpoch: 7, patchId: 2, physicsStepId: 11, pointCount: 64 };
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity(), { submitted: false }), res), false, "几何有效但未提交");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity(), {}), res), true, "全部条件满足＝有效提交");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity({ source: "cpu" }), {}), res), false, "CPU 来源永不计入");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity({ epoch: 8 }), {}), res), false, "会话代际不符");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity({ id: 3 }), {}), res), false, "补丁号不符");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity({ stepId: 12 }), {}), res), false, "物理步号不符");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity(), { contrib: 0 }), res), false, "零贡献点");
  const tampered2 = fullReport(api, gpuIdentity(), {});
  tampered2.contributingPointCount = tampered2.selectedPointCount + 1;   /* 防御位：计数被改坏时不放行 */
  assert.equal(api.raxSnowRenderReportVerdict(tampered2, res), false, "贡献点数超过 selectedPointCount");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity(), { solid: 0, crest: 2 }), res), false, "总面积低于最小阈值");
  assert.equal(api.raxSnowRenderReportVerdict(null, res), false, "空回报对象");
  assert.equal(api.raxSnowRenderReportVerdict(fullReport(api, gpuIdentity(), {}), null), false, "空回读结果");
  /* verdict 不经过 valid 位的旁路：Finish 没过（零贡献→valid=false）的回报，事后涂上 submitted 也不计数。 */
  const tampered = fullReport(api, gpuIdentity(), { contrib: 0, submitted: false });
  tampered.submitted = true;
  assert.equal(tampered.valid, false, "夹具确认：Finish 没过");
  assert.equal(api.raxSnowRenderReportVerdict(tampered, res), false, "valid=false（Finish 没过）的回报即使涂上 submitted 也不计");
});

test("同一代际多帧：Begin 复用同一份回报对象，重画重判后 verdict 再次成立", () => {
  const api = loadReport();
  const res = { sessionEpoch: 7, patchId: 2, physicsStepId: 11, pointCount: 64 };
  const r = fullReport(api, gpuIdentity(), {});
  assert.equal(api.raxSnowRenderReportVerdict(r, res), true, "第一帧");
  api.raxSnowRenderReportBegin(r, gpuIdentity(), "test");   /* 第二帧：同一对象清点重填 */
  assert.equal(api.raxSnowRenderReportVerdict(r, res), false, "Begin 后未重填＝未提交，不能沿用上一帧的判定");
  for (let i = 0; i < 6; i++) api.raxSnowRenderReportContrib(r, i);
  api.raxSnowRenderReportGeometry(r, 50, 0, 3, 0, 0, 0, 30, 20);
  api.raxSnowRenderReportFinish(r, null);
  r.submitted = true;
  assert.equal(api.raxSnowRenderReportVerdict(r, res), true, "第二帧重填后再次成立");
});

/* ── 19 集成：noteRendered(res, report) 与计数（装 48） ── */
function tickClock(start) {
  const clock = { t: start || 1000 };
  /* 每次 now() 前进 1ms：让「步提交耗时」「回读往返」在手动时钟下为非零的可区分值。 */
  clock.now = () => ++clock.t;
  clock.advance = (ms) => { clock.t += ms; return clock.t; };
  return clock;
}
async function runnerFixture(t, withReport, clock) {
  const api = loadScope(withReport);
  const fake = gpuFake.makeFakeDevice(api);
  const restore = gpuFake.installWebgpu(fake);
  t.after(restore);
  const manager = await gpuFake.readyManager(api, fake);
  const N = 64, pts = [];
  for (let i = 0; i < N; i++) pts.push({ x: 10 + (i % 8) * 5, y: 20 + Math.floor(i / 8) * 3 });
  const runner = manager.createRunner({ pointCount: N, now: clock.now });
  assert.ok(runner, "ready 管理器能建 runner");
  assert.equal(runner.upload(api.zuGpuMpmPackParticles(pts, 1.5)), true, "初始布点上传");
  return { api, fake, manager, runner, N };
}
/* 走一步真实 GPU 步并等回读落地，返回回读结果。 */
async function stepAndRead(fx, patchId, stepId) {
  fx.runner.setBlade(40, 24, 60, 0.58, 1);
  assert.equal(fx.runner.step(1 / 60, 4, 1 / 240), true, "GPU 步提交");
  assert.equal(fx.runner.requestReadback({ patchId: patchId, stepId: stepId }), true, "发起回读");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  return fx.runner.takeForRender();
}
/* 给 res 造一份过检的 48 回报（contrib 个点进几何、实体 50px²、已提交）。 */
function reportFor(fx, res, contrib) {
  return fullReport(fx.api, { epoch: res.sessionEpoch, id: res.patchId, stepId: res.physicsStepId, count: res.pointCount, source: "gpu" },
    { contrib: contrib === undefined ? 10 : contrib });
}

test("noteRendered：无 report 的回报被拒（rejectedSubmissions 与 lastRejectReason 记账），合法回报逐帧计数", async (t) => {
  const clock = tickClock();
  const fx = await runnerFixture(t, true, clock);
  const res = await stepAndRead(fx, 1, 1);
  assert.ok(res && res.physicsStepId === 1, "回读带回发起时的物理步号");
  const before = fx.runner.stats();
  assert.equal(fx.runner.noteRendered(res), false, "没有回报对象＝未过校验，拒绝");
  assert.equal(fx.runner.stats().rejectedSubmissions, before.rejectedSubmissions + 1, "拒绝计数 +1");
  assert.ok(fx.runner.stats().lastRejectReason, "记下最近拒绝原因：" + fx.runner.stats().lastRejectReason);
  assert.equal(fx.runner.noteRendered(res, reportFor(fx, res)), true, "合法回报通过二道校验");
  const s1 = fx.runner.stats();
  assert.equal(s1.geometrySubmissions, 1, "有效帧 +1");
  assert.equal(s1.uniqueGeometryGenerations, 1, "一个代际只 +1");
  assert.equal(s1.contributingPointFrames, 10, "逐帧贡献点累计");
  assert.equal(s1.contributingPointsUnique, 10, "代际贡献点只计一次");
  assert.equal(s1.visiblePoints, 10, "兼容别名＝最近一帧的贡献点数（不是回读点数 " + res.pointCount + "）");
  assert.equal(s1.uniqueRendered, 1, "兼容别名＝uniqueGeometryGenerations");
  assert.equal(s1.rejectedSubmissions, before.rejectedSubmissions + 1, "合法回报不再加拒绝计数");
});

test("noteRendered：同一份回读被重复展示多帧逐帧累计，代际只计一次；新代际再 +1", async (t) => {
  const clock = tickClock();
  const fx = await runnerFixture(t, true, clock);
  const res1 = await stepAndRead(fx, 1, 1);
  for (let frame = 1; frame <= 3; frame++) {
    assert.equal(fx.runner.noteRendered(res1, reportFor(fx, res1, 10)), true, "同代际第 " + frame + " 帧照常计数");
  }
  let s = fx.runner.stats();
  assert.equal(s.geometrySubmissions, 3, "逐帧累计");
  assert.equal(s.uniqueGeometryGenerations, 1, "代际去重");
  assert.equal(s.contributingPointFrames, 30, "三帧 × 10 点");
  assert.equal(s.contributingPointsUnique, 10, "代际内只累计一次");
  const res2 = await stepAndRead(fx, 1, 2);
  assert.ok(res2 !== res1 && res2.physicsStepId === 2, "新的回读＝新的代际");
  assert.equal(fx.runner.noteRendered(res2, reportFor(fx, res2, 8)), true);
  s = fx.runner.stats();
  assert.equal(s.geometrySubmissions, 4, "新代际的有效帧照常 +1");
  assert.equal(s.uniqueGeometryGenerations, 2, "新代际 +1");
  assert.equal(s.contributingPointFrames, 38, "30＋8");
  assert.equal(s.contributingPointsUnique, 18, "10＋8");
  assert.equal(s.visiblePoints, 8, "别名跟随最近一帧");
});

test("noteRendered：旧结果（非 latest）、校验不过的回报都被拒并计 rejectedSubmissions", async (t) => {
  const clock = tickClock();
  const fx = await runnerFixture(t, true, clock);
  const res1 = await stepAndRead(fx, 1, 1);
  await stepAndRead(fx, 1, 2);
  const res2 = fx.runner.takeForRender();
  assert.equal(fx.runner.noteRendered(res1, reportFor(fx, res1)), false, "非 latest 的旧结果拒绝");
  assert.equal(fx.runner.stats().lastRejectReason, "stale-result", "旧结果的原因");
  const bad = reportFor(fx, res2);
  bad.submitted = false;   /* 后端没真提交 */
  assert.equal(fx.runner.noteRendered(res2, bad), false, "verdict 不过的回报拒绝");
  assert.ok(fx.runner.stats().lastRejectReason.indexOf("verdict") === 0, "原因带 verdict 前缀：" + fx.runner.stats().lastRejectReason);
  assert.equal(fx.runner.stats().geometrySubmissions, 0, "一个都没计进来");
  assert.equal(fx.runner.stats().rejectedSubmissions, 2);
});

test("lastSubmitMs／lastReadbackMs：随注入时钟记录最近一次提交耗时与回读往返", async (t) => {
  const clock = tickClock();
  const fx = await runnerFixture(t, true, clock);
  let s = fx.runner.stats();
  assert.equal(s.lastSubmitMs, 0, "没有 GPU 步时为 0");
  assert.equal(s.lastReadbackMs, 0, "没有回读时为 0");
  fx.runner.setBlade(40, 24, 60, 0.58, 1);
  fx.runner.step(1 / 60, 4, 1 / 240);
  s = fx.runner.stats();
  assert.ok(s.lastSubmitMs > 0, "步提交后非零：" + s.lastSubmitMs);
  assert.equal(s.lastReadbackMs, 0, "回读未完成仍为 0");
  fx.runner.requestReadback({ patchId: 1, stepId: 1 });
  clock.advance(15);   /* 回读在途的墙钟时间 */
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  s = fx.runner.stats();
  assert.ok(s.lastReadbackMs >= 15, "回读往返 ≥ 在途墙钟时间：" + s.lastReadbackMs);
  assert.ok(s.readbackLatencyP95 >= s.lastReadbackMs - 2, "诊断环的分位数与最近值同量级");
  assert.ok(fx.runner.lastSubmitMs > 0 && fx.runner.lastReadbackMs >= 15, "runner 本体也直接暴露两个数值字段（18 的 AUTO 采样面）");
  /* 管理器聚合带出新名并保留旧名。 */
  const agg = fx.manager.stats();
  assert.equal(agg.gpuGeometrySubmissions, 0, "聚合：尚无有效提交");
  assert.ok("gpuUniqueRenderedGenCount" in agg, "聚合保留旧名");
  assert.equal(fx.runner.noteRendered(fx.runner.takeForRender(), reportFor(fx, fx.runner.peek(), 10)), true);
  const agg2 = fx.manager.stats();
  assert.equal(agg2.gpuGeometrySubmissions, 1, "聚合新名＝各 runner 之和");
  assert.equal(agg2.gpuUniqueGeometryGenerations, 1, "聚合唯一代际");
  assert.equal(agg2.gpuContributingPointFrames, 10, "聚合逐帧贡献点");
  assert.equal(agg2.gpuContributingPointsUnique, 10, "聚合代际贡献点");
  assert.equal(agg2.gpuUniqueRenderedGenCount, 1, "聚合旧名与新名同值");
  assert.equal(agg2.gpuRejectedSubmissions, 0);
  assert.ok(agg2.gpuLastSubmitMs >= s.lastSubmitMs - 1 && agg2.gpuLastSubmitMs > 0, "聚合带提交耗时");
  assert.ok(agg2.gpuLastReadbackMs >= 15, "聚合带回读往返");
});

test("noteRendered：没有 48 分片时退回最小内联校验（submitted／valid／source=gpu／代际步号一致）", async (t) => {
  const clock = tickClock();
  const fx = await runnerFixture(t, false, clock);   /* 作用域里没有 48，verdict 函数不存在 */
  assert.equal(fx.api.raxSnowRenderReportVerdict, undefined, "夹具确认：该作用域无 48 契约");
  const res = await stepAndRead(fx, 1, 1);
  assert.equal(fx.runner.noteRendered(res), false, "无 report 仍然拒绝");
  const ok = { submitted: true, valid: true, source: "gpu", physicsStepId: res.physicsStepId, contributingPointCount: 12 };
  assert.equal(fx.runner.noteRendered(res, ok), true, "内联最小校验通过");
  let s = fx.runner.stats();
  assert.equal(s.geometrySubmissions, 1); assert.equal(s.uniqueGeometryGenerations, 1);
  assert.equal(s.contributingPointFrames, 12); assert.equal(s.contributingPointsUnique, 12);
  const wrongStep = { submitted: true, valid: true, source: "gpu", physicsStepId: res.physicsStepId + 1, contributingPointCount: 12 };
  assert.equal(fx.runner.noteRendered(res, wrongStep), false, "步号对不上拒绝");
  const cpuSrc = { submitted: true, valid: true, source: "cpu", physicsStepId: res.physicsStepId, contributingPointCount: 12 };
  assert.equal(fx.runner.noteRendered(res, cpuSrc), false, "CPU 来源拒绝");
  const notSubmitted = { submitted: false, valid: true, source: "gpu", physicsStepId: res.physicsStepId, contributingPointCount: 12 };
  assert.equal(fx.runner.noteRendered(res, notSubmitted), false, "未提交拒绝");
  assert.equal(fx.runner.stats().rejectedSubmissions, 4, "无 report 一次＋三条内联校验各拒一次");
  assert.equal(fx.runner.stats().uniqueGeometryGenerations, 1, "被拒的回报不进唯一代际");
});
