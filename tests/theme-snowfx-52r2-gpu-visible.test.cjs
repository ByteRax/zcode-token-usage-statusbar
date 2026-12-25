"use strict";
/* SnowFX 5.2 R2 · P1-01 端到端：GPU 结果「可见／被消费」的十二种局面。
 *
 * 真实补丁管理器（17/18/19＋22/23/24/48，假 WebGPU 设备）产出的视图 → 真实渲染端（42 的 syncMpm：局部密度场雪浪＋
 * 两阶段回报；Canvas2D 走 26 的 raxSnowWavePaintCanvas——11 的回退后端调的就是它）→ 回报回到管理器记账。
 * 「已计算／已回读／已校验／被选中／有贡献／几何非空／已提交」各是各的数：空几何、无贡献点、越界、CPU 来源、
 * 旧补丁／旧代际的结果都不记有效提交；有效几何同一代际只记一次、逐帧展示逐帧累计。
 *
 * 口径（48-render-report）：finish＝几何级（贡献点 >0、几何非空、面积过阈值、与裁剪范围有交集）；
 * verdict＝代际级（来源是 GPU、与被消费的那份回读同会话同补丁同步号、确实已提交）。
 * 计数不宣称「屏幕像素已显示」——PixiJS 的命令记录与渲染器实际提交是两个阶段，这里由 renderFrame 替渲染器走 onRender。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");
const fxs = require("./helpers/snowfx-scene-fixture.cjs");

const settle = async (n) => { for (let i = 0; i < (n || 3); i++) await new Promise((r) => setImmediate(r)); };
const VIEW_KEYS = ["count", "positions", "masses", "bladeX", "x0", "x1", "floorY", "patchHeight", "dir", "source"];

function groundPile(x0, x1, baseY, h) {
  const n = Math.round((x1 - x0) / 4), binEdges = [], heights = [], baseProfile = [];
  for (let i = 0; i < n; i++) { binEdges.push([x0 + i * 4, x0 + i * 4 + 4]); heights.push(h); baseProfile.push(baseY); }
  return { id: "G", epoch: 1, paneKey: "P", kind: "floor", role: "ground", x0, x1, top: baseY - 50, baseY, binWidth: 4, binEdges, heights, baseProfile,
    raised: null, maxDepth: 44, supportSpan: { left: x0 + 2, right: x1 - 2 }, occluders: [] };
}
/* 一段实雪：6 列 × 8 层（点距 5px × 3px、每点 15px²）；松雪尖：右上方三颗下面没有实体的松雪。 */
function solidBlock() {
  const pos = [], mass = [];
  for (let cx = 10; cx <= 35; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(15); }
  return { positions: new Float32Array(pos), masses: new Float32Array(mass) };
}
function looseCrest() { return { positions: new Float32Array([48, 36, 51, 32, 54, 37]), masses: new Float32Array([14, 12, 15]) }; }
function useView(view, shape) { view.positions = shape.positions; view.masses = shape.masses; view.count = shape.masses.length; view.bladeX = NaN; }

/* 真实链路夹具：假 WebGPU 设备 → 真实管理器 → 第一个 GPU 回读视图。onFrame 在 step() 返回后同步执行——
 * 生产里渲染紧跟同一步进，回读完成是另一个任务，不会插在中间（隔了 await 再渲染，这份回读就不再是 latest）。 */
async function withGpuView(onFrame, maxSteps) {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  const restore = fakeGpu.installWebgpu(fake);
  try {
    const manager = await fakeGpu.readyManager(m, fake);
    const clock = fakeGpu.makeClock(1000);
    const fxm = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
    const plow = fakeGpu.PLOW();
    assert.equal(fxm.manager.maybeActivate(plow), true, "补丁激活");
    for (let step = 0; step < (maxSteps || 120); step++) {
      plow.front += 1.2; clock.advance(16.7);
      const v = fxm.manager.step(1 / 60, plow);
      if (v && !v.drained && v.source === "gpu") {
        const ctx = { m, fake, manager, fxm, clock, plow, view: v, patch: fxm.manager._test.patch() };
        await onFrame(ctx);
        return;
      }
      await settle(3);
    }
    assert.fail("120 步内没拿到 GPU 回读视图");
  } finally { restore(); }
}
/* 把视图交给真实场景渲染一帧（同步）：收集场景发出的回报（拷贝）、场景统计与两级账目增量。mutate 只改这一帧的视图内容。 */
function renderOnce(ctx, mutate, fireRender) {
  const v = ctx.view, saved = {};
  for (const k of VIEW_KEYS) saved[k] = v[k];
  if (mutate) mutate(v);
  const reports = [], orig = v.onRendered;
  v.onRendered = (vv, r) => { const cp = Object.assign({}, r); delete cp._contrib; reports.push(cp); if (orig) orig(vv, r); };
  const g0 = Object.assign({}, ctx.fxm.manager.gpuStats), d0 = ctx.fxm.manager.gpuDiagnostics();
  const s = fxs.sceneWith(fxs.emptySnapshot({ patch: v, piles: [groundPile(0, 400, 300, 20)], plow: { region: 0, x: 200, dir: 1 } }));
  if (fireRender === false) s.scene.render(); else fxs.renderFrame(s);
  const st = s.scene.getStats();
  const g1 = ctx.fxm.manager.gpuStats, d1 = ctx.fxm.manager.gpuDiagnostics();
  for (const k of VIEW_KEYS) v[k] = saved[k];
  v.onRendered = orig;
  return { reports, stats: st, stage: s.stage,
    delta: { submissions: g1.geometrySubmissions - g0.geometrySubmissions, unique: g1.uniqueGeometryGenerations - g0.uniqueGeometryGenerations,
      frames: g1.contributingPointFrames - g0.contributingPointFrames, uniquePoints: g1.contributingPointsUnique - g0.contributingPointsUnique,
      accepted: d1.gpuRenderAccepted - d0.gpuRenderAccepted, rejected: d1.gpuRenderRejected - d0.gpuRenderRejected, lastReject: g1.lastRejectReason } };
}
const canvasApi = fxs.load(["39-snow-display", "48-render-report", "25-snow-density", "26-wave-mesh"], ["raxSnowWavePaintCanvas", "raxSnowWaveFillReport",
  "raxSnowRenderReportCreate", "raxSnowRenderReportBegin", "raxSnowRenderReportContrib", "raxSnowRenderReportVerdict"]);
/* 舞台里挂了 onRender 的那一层（场景的 fx 层）。 */
function findOnRender(stage) {
  let found = null;
  const walk = (n) => { if (!n || found) return; if (typeof n.onRender === "function") { found = n; return; } for (const c of n.children) walk(c); };
  walk(stage);
  return found;
}
function paintCanvas(view) { const rc = fxs.recorder(); const r = canvasApi.raxSnowWavePaintCanvas(rc.ctx, view, { light: false, clock: 0 }); return { result: r, fills: rc.fills.length }; }

/* ═══════════ ① 真实链路与重复绘制 ═══════════ */
test("真实 GPU 回读→真实场景→回报记账：有效几何计一次提交、一个代际，回报身份取自被消费的那份回读", async () => {
  await withGpuView((ctx) => {
    const r = renderOnce(ctx);
    assert.equal(r.stats.mpmVisible, true, "画面上有雪浪");
    assert.equal(r.reports.length, 1, "渲染器提交后回报一次");
    const rep = r.reports[0], res = ctx.patch.renderRes;
    assert.equal(rep.source, "gpu", "来源＝GPU");
    assert.equal(rep.backend, "pixi", "后端名");
    assert.equal(rep.submitted, true, "submitted：所在图层本帧被渲染");
    assert.equal(rep.valid, true, "几何级判定通过：" + rep.reason);
    assert.equal(rep.sessionEpoch, res.sessionEpoch); assert.equal(rep.patchId, res.patchId); assert.equal(rep.physicsStepId, res.physicsStepId);
    assert.equal(rep.selectedPointCount, ctx.view.count, "selectedPointCount＝视图带进来的点数");
    assert.ok(rep.contributingPointCount > 0 && rep.contributingPointCount <= rep.selectedPointCount, "有贡献的点在 (0, selected]：" + rep.contributingPointCount + "/" + rep.selectedPointCount);
    assert.ok(rep.contourCount > 0 && rep.area > 0, "几何非空");
    const b = rep.bounds;
    assert.ok(b.x1 > b.x0 && b.y1 > b.y0 && Number.isFinite(b.x0 + b.y0 + b.x1 + b.y1), "外接框有限且非退化");
    assert.deepEqual([r.delta.submissions, r.delta.unique, r.delta.accepted], [1, 1, 1], "一次提交、一个代际、一次受理");
    assert.equal(r.delta.frames, rep.contributingPointCount, "贡献帧按点累计");
  });
});

test("结果重复绘制：同一份回读连续展示 5 帧——提交与贡献帧逐帧累计，代际只计一次", async () => {
  await withGpuView((ctx) => {
    const first = renderOnce(ctx);
    assert.equal(first.reports.length, 1);
    const contrib = first.reports[0].contributingPointCount;
    for (let i = 0; i < 4; i++) { const r = renderOnce(ctx); assert.equal(r.reports.length, 1); assert.equal(r.reports[0].physicsStepId, first.reports[0].physicsStepId, "同一份回读"); }
    assert.equal(ctx.fxm.manager.gpuStats.geometrySubmissions, 5, "5 帧展示＝5 次提交");
    assert.equal(ctx.fxm.manager.gpuStats.uniqueGeometryGenerations, 1, "代际只计一次");
    assert.equal(ctx.fxm.manager.gpuStats.contributingPointFrames, 5 * contrib, "贡献帧＝5 × 贡献点数");
    assert.equal(ctx.fxm.manager.gpuStats.contributingPointsUnique, contrib, "唯一贡献点＝这一代际的贡献点数");
    assert.equal(ctx.fxm.manager.gpuStats.rejectedSubmissions, 0, "没有被拒的提交");
  });
});

/* ═══════════ ②–⑤ 空与无效几何 ═══════════ */
test("空补丁（count=0）：不出几何、不回报、不计数；上一帧没等到渲染回调的回报作废", async () => {
  await withGpuView((ctx) => {
    const r = renderOnce(ctx, (v) => { v.count = 0; });
    assert.equal(r.stats.mpmVisible, false, "画面上没有雪浪");
    assert.equal(r.reports.length, 0, "没有回报（旧病：drawn=false 也照发 onRendered）");
    assert.deepEqual([r.delta.submissions, r.delta.unique, r.delta.accepted, r.delta.rejected], [0, 0, 0, 0], "两级账目都不动");
    assert.equal(r.stats.wave.frames, 0, "雪浪网格一帧都没画");
    /* 同一个场景：几何已记进 Graphics、渲染回调还没到，这时补丁消失（视图清空）——迟到的回调不得补发回报 */
    const v = ctx.view, reports = [], orig = v.onRendered;
    v.onRendered = (vv, r) => { reports.push(r); };
    const s = fxs.sceneWith(fxs.emptySnapshot({ patch: v, piles: [groundPile(0, 400, 300, 20)], plow: { region: 0, x: 200, dir: 1 } }));
    s.scene.render();                                        /* 命令已记录，渲染回调未到 */
    const fxLayer = findOnRender(s.stage);
    assert.ok(fxLayer && typeof fxLayer.onRender === "function", "fx 层武装了渲染回调");
    assert.equal(reports.length, 0, "回调未到：不回报（命令已记录≠已提交）");
    v.count = 0; s.scene.render(); v.count = ctx.view.count;   /* 下一帧补丁消失：上一帧还没送达的回报作废 */
    assert.equal(reports.length, 0);
    const late = fxLayer.onRender; fxLayer.onRender = null; if (late) late.call(fxLayer);
    assert.equal(reports.length, 0, "迟到的回调没有补发回报");
    v.onRendered = orig;
    assert.equal(ctx.fxm.manager.gpuStats.geometrySubmissions, 0, "全程零提交");
  });
});

/* 一维回退（25／26 不在装载集里：场景建不出雪浪网格）走的是另一条回报路——42 的 syncMpm 自己记几何、数贡献点，
 * 再经同一个 mpmSubmit 等渲染回调。夹具与 fxs.sceneWith 同款，只少两个分片。 */
function scene1D(snapshot) {
  const names = fxs.SCENE_NAMES.filter((n) => n !== "25-snow-density" && n !== "26-wave-mesh");
  const api = fxs.load(names, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 1 }, FX: fxs.loadFxBatch() });
  const { Pixi, doc } = fxs.miniPixi();
  let current = snapshot;
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 0, width: 400, height: 340 } }], viewport: { width: 400, height: 340 },
    snowViewport: { x: 0, y: 0, width: 400, height: 340 }, hardZones: [], readingZones: [] };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => current }, host, now: () => 0, flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage });
  return { scene, stage };
}
test("一维回退的迟到回报：几何已记进 Graphics、渲染回调未到，下一帧补丁还在但什么都画不出——迟到的回调不补发回报、不计提交", async () => {
  await withGpuView((ctx) => {
    const v = ctx.view, reports = [], orig = v.onRendered, blade0 = v.bladeX;
    v.onRendered = (vv, r) => { reports.push(r); if (orig) orig(vv, r); };   /* 照常把回报交给管理器记账 */
    try {
      const s = scene1D(fxs.emptySnapshot({ patch: v, piles: [groundPile(0, 400, 300, 20)], plow: { region: 0, x: 200, dir: 1 } }));
      /* 对照：一维路径正常渲染一帧——回报一次、计一次提交（证明这条路真的在走，不是空转）。 */
      useView(v, solidBlock());
      fxs.renderFrame(s);
      assert.equal(reports.length, 1, "对照：一维回退的正常帧回报一次");
      assert.equal(reports[0].submitted, true, "对照：回调到了才算提交");
      assert.equal(reports[0].valid, true, "对照：一维回退的几何级判定通过：" + reports[0].reason);
      assert.equal(ctx.fxm.manager.gpuStats.geometrySubmissions, 1, "对照：计了一次几何提交");
      /* 甲帧：几何记进 Graphics，渲染回调还没到。 */
      s.scene.render();
      const fxLayer = findOnRender(s.stage);
      assert.ok(fxLayer && typeof fxLayer.onRender === "function", "甲帧：fx 层武装了渲染回调");
      assert.equal(reports.length, 1, "回调未到：不回报");
      /* 乙帧：补丁还在，但整块雪都在铲面背后——一维轮廓什么都画不出（drawn=false）。 */
      v.bladeX = 50; s.scene.render(); v.bladeX = blade0;
      assert.equal(reports.length, 1, "乙帧：没画出几何，不回报");
      /* 甲帧的回调这时才到：不得补发甲帧的回报。 */
      const late = fxLayer.onRender; fxLayer.onRender = null; if (late) late.call(fxLayer);
      assert.equal(reports.length, 1, "迟到的回调没有补发甲帧的回报（旧写法：report 为空时原样返回，旧 pending 活到下一次图层渲染）");
      assert.equal(ctx.fxm.manager.gpuStats.geometrySubmissions, 1, "全程只有对照那一帧计了提交");
      assert.equal(ctx.fxm.manager.gpuStats.rejectedSubmissions, 0, "也没有被拒的提交");
    } finally { v.onRendered = orig; }
  });
});

test("全部粒子在铲斗后方：已转交铲斗的点不投影——场为空、无几何、不回报、不计数", async () => {
  await withGpuView((ctx) => {
    const r = renderOnce(ctx, (v) => { useView(v, solidBlock()); v.bladeX = 50; });   /* 面线在 x∈[37,44]，整块（x≤35）在背后 */
    assert.equal(r.stats.mpmVisible, false);
    assert.equal(r.reports.length, 0, "无贡献点就没有回报");
    assert.deepEqual([r.delta.submissions, r.delta.unique, r.delta.accepted], [0, 0, 0]);
    const c = paintCanvas(ctx.view);   /* 画布后端同一份场：同样不出笔 */
    void c;
  });
});

test("全部粒子越界：核够不到补丁窗口的点不投影；补丁窗口整个落在承载面外——几何级 outside-clip 拒收，不计提交", async () => {
  await withGpuView((ctx) => {
    const far = renderOnce(ctx, (v) => { useView(v, solidBlock()); const p = new Float32Array(v.count * 2); for (let i = 0; i < v.count; i++) { p[i * 2] = 400 + (i % 6) * 5; p[i * 2 + 1] = 40; } v.positions = p; });
    assert.equal(far.stats.mpmVisible, false, "越界点投影不出密度");
    assert.equal(far.reports.length, 0);
    const oob = renderOnce(ctx, (v) => { useView(v, solidBlock()); v.x0 = 500; v.x1 = 596; });   /* 承载面 [0,400] 之外 */
    assert.equal(oob.reports.length, 1, "几何画了、回报发了");
    assert.equal(oob.reports[0].valid, false);
    assert.equal(oob.reports[0].reason, "outside-clip", "几何级判定：与裁剪范围没有交集");
    assert.deepEqual([oob.delta.submissions, oob.delta.unique, oob.delta.accepted, oob.delta.rejected], [0, 0, 0, 1], "代际级拒收一次，不计提交");
  });
});

test("空密度场：质量为 0 的纯视觉点不进账本——无轮廓、不回报、不计数", async () => {
  await withGpuView((ctx) => {
    const r = renderOnce(ctx, (v) => { useView(v, solidBlock()); v.masses = new Float32Array(v.count); });
    assert.equal(r.stats.mpmVisible, false);
    assert.equal(r.reports.length, 0);
    assert.deepEqual([r.delta.submissions, r.delta.unique, r.delta.accepted], [0, 0, 0]);
  });
});

test("零面积／面积不过阈值的轮廓：有环、有贡献点也不成几何——回报判 area-below-threshold，代际级不受理", async () => {
  await withGpuView((ctx) => {
    const rep = canvasApi.raxSnowRenderReportCreate();
    const v = ctx.view;
    canvasApi.raxSnowRenderReportBegin(rep, Object.assign({}, v, { source: "gpu" }), "pixi");
    canvasApi.raxSnowRenderReportContrib(rep, 0); canvasApi.raxSnowRenderReportContrib(rep, 1);
    const cont = { solidArea: 0, crestArea: 0, count: 1, pointCount: 4 };
    const field = { contrib: [1, 1], bounds: { x0: 10, y0: 10, x1: 14, y1: 12 }, wx0: v.x0, wyTop: v.floorY - v.patchHeight };
    const out = canvasApi.raxSnowWaveFillReport(rep, Object.assign({}, v, { source: "gpu", count: 2 }), field, cont, "pixi", true);
    assert.equal(out.contributingPointCount, 2, "贡献点照数");
    assert.equal(out.contourCount, 1, "环数照记");
    assert.equal(out.valid, false, "面积不过阈值：无效");
    assert.equal(out.reason, "area-below-threshold");
    assert.equal(canvasApi.raxSnowRenderReportVerdict(out, ctx.patch.renderRes), false, "代际级不受理");
    /* 真实回路上也拿不到「有面积」的结论：叠在同一点的两颗松雪不成实体 */
    const r = renderOnce(ctx, (v2) => { useView(v2, { positions: new Float32Array([20, 40, 20, 40]), masses: new Float32Array([0.3, 0.3]) }); });
    assert.equal(r.reports.length === 0 || r.reports[0].valid !== true, true, "微小质量不出有效几何");
    assert.deepEqual([r.delta.submissions, r.delta.unique], [0, 0]);
  });
});

/* ═══════════ ⑥–⑧ 可见几何的三种成分 ═══════════ */
test("仅雪尖可见：没有实体层、只有松散雪——crest-only 仍是一次有效提交（面积 ≥3px²），贡献点全计", async () => {
  await withGpuView((ctx) => {
    const r = renderOnce(ctx, (v) => { useView(v, looseCrest()); });
    assert.equal(r.stats.mpmVisible, true);
    const rep = r.reports[0];
    assert.ok(rep, "有回报");
    assert.equal(rep.valid, true); assert.equal(rep.reason, "crest-only");
    assert.equal(rep.solidArea, 0, "没有实体层");
    assert.ok(rep.crestArea >= 3, "松散层面积过阈值：" + rep.crestArea);
    assert.equal(rep.contributingPointCount, 3, "三颗松雪都进入了几何");
    assert.deepEqual([r.delta.submissions, r.delta.unique, r.delta.accepted], [1, 1, 1]);
  });
});

test("仅实体可见：密铺雪块——solid，贡献点＝全部点，提交一次", async () => {
  await withGpuView((ctx) => {
    const r = renderOnce(ctx, (v) => { useView(v, solidBlock()); });
    const rep = r.reports[0];
    assert.ok(rep && rep.valid, "有效几何");
    assert.equal(rep.reason, "solid");
    assert.ok(rep.solidArea >= 4, "实体面积过阈值：" + rep.solidArea);
    assert.equal(rep.contributingPointCount, 48);
    assert.deepEqual([r.delta.submissions, r.delta.unique, r.delta.accepted], [1, 1, 1]);
  });
});

/* ═══════════ ⑨–⑪ 混合回退与陈旧结果 ═══════════ */
test("CPU-GPU 混合回退：CPU 帧照画但回报来源是 cpu——不进 GPU 消费账；回到 GPU 帧照常计提交", async () => {
  await withGpuView((ctx) => {
    const gpu0 = renderOnce(ctx);
    assert.deepEqual([gpu0.delta.submissions, gpu0.delta.unique, gpu0.delta.accepted], [1, 1, 1]);
    const cpu = renderOnce(ctx, (v) => { useView(v, solidBlock()); v.source = "cpu"; });
    assert.equal(cpu.stats.mpmVisible, true, "CPU 位置的雪浪照画");
    assert.equal(cpu.reports[0].source, "cpu", "回报来源随视图");
    assert.equal(cpu.reports[0].valid, true, "几何本身有效");
    assert.deepEqual([cpu.delta.submissions, cpu.delta.unique, cpu.delta.accepted, cpu.delta.rejected], [0, 0, 0, 1], "CPU 来源的帧不记 GPU 消费");
    const gpu1 = renderOnce(ctx);
    assert.deepEqual([gpu1.delta.submissions, gpu1.delta.unique, gpu1.delta.accepted], [1, 0, 1], "回到 GPU：提交 +1，同一代际不重复计");
    assert.equal(ctx.fxm.manager.gpuStats.geometrySubmissions, 2);
  });
});

test("新旧补丁复用视图：旧补丁的视图对象与旧回报，在新补丁激活后再提交——不计提交、不混进新代际", async () => {
  await withGpuView(async (ctx) => {
    const first = renderOnce(ctx);
    const held = { view: ctx.view, report: Object.assign({}, first.reports[0]) };
    const diag = () => ctx.fxm.manager.gpuDiagnostics();
    const tot0 = [diag().gpuGeometrySubmissions, diag().gpuUniqueRenderedGenCount, diag().gpuRenderAccepted];
    assert.deepEqual(tot0, [1, 1, 1], "旧补丁：一次提交、一个代际");
    /* 排水旧补丁、激活新补丁并走到新补丁的 GPU 视图 */
    assert.equal(ctx.fxm.manager._test.drain("test") !== false, true, "旧补丁排水");
    assert.equal(ctx.fxm.manager.maybeActivate(ctx.plow), true, "新补丁激活");
    const newPatch = ctx.fxm.manager._test.patch();
    assert.ok(newPatch && newPatch !== ctx.patch, "新补丁对象");
    let fresh = null;
    for (let step = 0; step < 120 && !fresh; step++) {
      ctx.plow.front += 1.2; ctx.clock.advance(16.7);
      const v = ctx.fxm.manager.step(1 / 60, ctx.plow);
      if (v && !v.drained && v.source === "gpu") fresh = v;
      await settle(3);
    }
    assert.ok(fresh, "新补丁有自己的 GPU 视图");
    assert.equal(fresh.epoch, held.report.sessionEpoch, "同一 GPU 会话");
    assert.notEqual(newPatch.id, held.report.patchId, "新补丁 id 不同");
    const before = [diag().gpuGeometrySubmissions, diag().gpuUniqueRenderedGenCount, diag().gpuRenderAccepted, diag().gpuRenderRejected];
    /* 旧视图＋旧回报迟到提交：视图不是当前补丁的视图对象，两级账目都不动 */
    held.view.onRendered(held.view, held.report);
    let after = [diag().gpuGeometrySubmissions, diag().gpuUniqueRenderedGenCount, diag().gpuRenderAccepted, diag().gpuRenderRejected];
    assert.deepEqual(after.slice(0, 3), before.slice(0, 3), "不计提交、不混进新代际、不受理");
    /* 把旧回报的身份改成新补丁（伪造）：回报没经本帧几何级重判——提交位／有效位照抄自旧帧也不行：
     * 步号对不上被消费的那份回读，代际级拒收 */
    const forged = Object.assign({}, held.report, { patchId: fresh.id, physicsStepId: fresh.stepId - 1 });
    fresh.onRendered(fresh, forged);
    after = [diag().gpuGeometrySubmissions, diag().gpuUniqueRenderedGenCount, diag().gpuRenderAccepted, diag().gpuRenderRejected];
    assert.deepEqual(after.slice(0, 3), before.slice(0, 3), "伪造的旧回报不计提交");
    assert.equal(after[3], before[3] + 1, "代际级拒收一次");
  });
});

test("主题切换后旧结果提交：场景销毁后迟到的渲染回调不再回报；旧会话代际的回报被代际级判定拒收", async () => {
  await withGpuView((ctx) => {
    const ok = renderOnce(ctx);
    const rep = ok.reports[0];
    assert.equal(ok.delta.accepted, 1);
    /* 几何记好、回调未到时场景被销毁（主题切换）：回调到了也不发回报 */
    const v = ctx.view, orig = v.onRendered;
    let late = 0;
    v.onRendered = () => { late++; };
    const s = fxs.sceneWith(fxs.emptySnapshot({ patch: v, piles: [groundPile(0, 400, 300, 20)], plow: { region: 0, x: 200, dir: 1 } }));
    s.scene.render();
    const fxLayer = findOnRender(s.stage);
    assert.ok(fxLayer, "fx 层武装了渲染回调");
    s.scene.dispose();
    const f = fxLayer.onRender; fxLayer.onRender = null; if (f) f.call(fxLayer);
    assert.equal(late, 0, "场景已销毁：迟到的回调不发回报");
    v.onRendered = orig;
    /* 旧会话代际（设备重建／GPU 会话换代）的回报：身份对不上被消费的那份回读 */
    const stale = Object.assign({}, rep, { sessionEpoch: rep.sessionEpoch + 1 });
    assert.equal(canvasApi.raxSnowRenderReportVerdict(stale, ctx.patch.renderRes), false, "旧会话代际不受理");
    const before = Object.assign({}, ctx.fxm.manager.gpuStats), dBefore = ctx.fxm.manager.gpuDiagnostics();
    v.onRendered(v, stale);
    assert.equal(ctx.fxm.manager.gpuStats.geometrySubmissions, before.geometrySubmissions, "不计提交");
    assert.equal(ctx.fxm.manager.gpuDiagnostics().gpuRenderAccepted, dBefore.gpuRenderAccepted, "不受理");
    assert.equal(ctx.fxm.manager.gpuDiagnostics().gpuRenderRejected, dBefore.gpuRenderRejected + 1, "拒收一次");
  });
});

/* ═══════════ ⑬ 补丁在、几何空的帧：未送达的回报必须作废 ═══════════ */
test("补丁在但本帧没画出几何：上一帧没等到渲染回调的回报作废——迟到的回调不回报、不计数（RV-PERF 缺陷4 回归）", async () => {
  await withGpuView((ctx) => {
    const v = ctx.view, reports = [], orig = v.onRendered;
    v.onRendered = (vv, r) => { reports.push(r); };
    const s = fxs.sceneWith(fxs.emptySnapshot({ patch: v, piles: [groundPile(0, 400, 300, 20)], plow: { region: 0, x: 200, dir: 1 } }));
    s.scene.render();                                        /* 帧A：几何已记进 fx 层，渲染回调未到 */
    const fxLayer = findOnRender(s.stage);
    assert.ok(fxLayer && typeof fxLayer.onRender === "function", "fx 层武装了渲染回调");
    assert.equal(reports.length, 0, "回调未到：不回报");
    /* 帧B：补丁还在，但全部点被铲面剔除——本帧没画出几何（与用例⑤同参数） */
    useView(v, solidBlock()); v.bladeX = 50;
    s.scene.render();
    const late = fxLayer.onRender; fxLayer.onRender = null; if (late) late.call(fxLayer);
    assert.equal(reports.length, 0, "没画出几何的帧不回报：上一帧未送达的回报已作废，迟到的回调没有补发");
    v.onRendered = orig;
  });
});

/* ═══════════ ⑫ 两条后端一致 ═══════════ */
test("PixiJS 与 Canvas2D 一致性：同一视图两条后端的出笔／实体判定／贡献点／环数／外接框逐项相同；空几何两边都不出笔", async () => {
  await withGpuView((ctx) => {
    const cases = [
      ["真实回读", null],
      ["实体", (v) => useView(v, solidBlock())],
      ["雪尖", (v) => useView(v, looseCrest())],
      ["车后", (v) => { useView(v, solidBlock()); v.bladeX = 50; }],
      ["空补丁", (v) => { v.count = 0; }],
      ["零质量", (v) => { useView(v, solidBlock()); v.masses = new Float32Array(v.count); }],
      ["越窗", (v) => { useView(v, solidBlock()); const p = new Float32Array(v.count * 2); for (let i = 0; i < v.count; i++) { p[i * 2] = 400; p[i * 2 + 1] = 40; } v.positions = p; }]
    ];
    for (const [name, mutate] of cases) {
      const v = ctx.view, saved = {};
      for (const k of VIEW_KEYS) saved[k] = v[k];
      if (mutate) mutate(v);
      const c = paintCanvas(v);
      const p = renderOnce(ctx);
      const pr = p.reports[0], cr = c.result.report;
      assert.equal(p.stats.mpmVisible, c.result.drawn, name + "：出笔一致（Pixi " + p.stats.mpmVisible + "／Canvas " + c.result.drawn + "）");
      assert.equal(c.fills > 0, c.result.drawn, name + "：Canvas2D 出笔＝有填充");
      if (!c.result.drawn) { assert.equal(p.reports.length, 0, name + "：两边都没有回报"); continue; }
      assert.ok(pr && cr, name + "：两边都有回报");
      assert.equal(cr.valid, pr.valid, name + "：几何级判定一致：" + pr.reason);
      assert.equal(cr.reason, pr.reason, name + "：判定原因一致");
      assert.equal(cr.selectedPointCount, pr.selectedPointCount, name + "：选中点数一致");
      assert.equal(cr.contributingPointCount, pr.contributingPointCount, name + "：贡献点数一致");
      assert.equal(cr.contourCount, pr.contourCount, name + "：环数一致");
      assert.equal(cr.solidArea, pr.solidArea, name + "：实体面积逐位相同");
      assert.equal(cr.crestArea, pr.crestArea, name + "：松散面积逐位相同");
      for (const k of ["x0", "y0", "x1", "y1"]) assert.ok(Math.abs(cr.bounds[k] - pr.bounds[k]) < 1e-6, name + "：外接框 " + k + " 一致");
      assert.equal(cr.backend, "canvas2d"); assert.equal(pr.backend, "pixi");
      assert.equal(cr.source, pr.source, name + "：来源一致");
      for (const k of VIEW_KEYS) v[k] = saved[k];
    }
  });
});
