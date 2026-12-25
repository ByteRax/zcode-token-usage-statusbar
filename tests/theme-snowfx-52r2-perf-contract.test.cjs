"use strict";
/* SnowFX 5.2 R2 · 性能与回报契约回归（RV-PERF 第 3 轮新增）。
 *
 * 回报的裁剪范围缓冲逐帧复用：mpmClipFor 每帧都调（补丁激活期），修成复用缓冲后连续两帧的 report.clip 是
 * 同一个对象（RV-PERF 缺陷3 的确定性外显锚点；其余复用点——pending／选项对象／雪浪适配器——V8 会逃逸
 * 分析掉、堆采样噪声也盖过信号，见报告的探针证据，不入套件）。
 * 注：曾试为 19 加 contributingPoints 累计别名（18 的 handOver 注释期望），但 52-gpu-consumption:158 已把
 * gpuVisiblePointCount 钉死为「最近一帧、不是累计量」——现行契约以它为准，别名撤回（详见审阅报告观察）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");
const fxs = require("./helpers/snowfx-scene-fixture.cjs");

const settle = async (n) => { for (let i = 0; i < (n || 3); i++) await new Promise((r) => setImmediate(r)); };
function groundPile(x0, x1, baseY, h) {
  const n = Math.round((x1 - x0) / 4), binEdges = [], heights = [], baseProfile = [];
  for (let i = 0; i < n; i++) { binEdges.push([x0 + i * 4, x0 + i * 4 + 4]); heights.push(h); baseProfile.push(baseY); }
  return { id: "G", epoch: 1, paneKey: "P", kind: "floor", role: "ground", x0, x1, top: baseY - 50, baseY, binWidth: 4, binEdges, heights, baseProfile,
    raised: null, maxDepth: 44, supportSpan: { left: x0 + 2, right: x1 - 2 }, occluders: [] };
}
/* 真实链路：假 WebGPU 设备 → 真实管理器 → 第一个 GPU 回读视图（与 gpu-visible 用例同构）。 */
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
        await onFrame({ m, fake, manager, fxm, clock, plow, view: v, patch: fxm.manager._test.patch() });
        return;
      }
      await settle(3);
    }
    assert.fail("120 步内没拿到 GPU 回读视图");
  } finally { restore(); }
}

test("回报的裁剪范围缓冲逐帧复用：连续两帧的 report.clip 是同一个对象（不逐帧新建）", async () => {
  await withGpuView(async (ctx) => {
    /* 用与 gpu-visible 相同的收集方式拿回报（拷贝保留 clip 引用）；同一个场景连画两帧——
     * 两个场景实例是两个隔离世界，各自的复用缓冲本来就不同。 */
    const view = ctx.view, reports = [], orig = view.onRendered;
    view.onRendered = (vv, r) => { const cp = Object.assign({}, r); delete cp._contrib; reports.push(cp); if (orig) orig(vv, r); };
    const s = fxs.sceneWith(fxs.emptySnapshot({ patch: view, piles: [groundPile(0, 400, 300, 20)], plow: { region: 0, x: 200, dir: 1 } }));
    for (let f = 0; f < 2; f++) fxs.renderFrame(s);
    view.onRendered = orig;
    assert.equal(reports.length, 2, "两帧各一笔回报");
    assert.ok(reports[0].clip && reports[1].clip, "两帧都带裁剪范围：" + JSON.stringify([reports[0].clip, reports[1].clip]));
    assert.equal(reports[0].clip, reports[1].clip, "clip 缓冲复用（旧写法每帧一个新对象）");
    assert.deepEqual([reports[0].clip.x0, reports[0].clip.y0, reports[0].clip.x1, reports[0].clip.y1],
      [reports[1].clip.x0, reports[1].clip.y0, reports[1].clip.x1, reports[1].clip.y1], "内容一致");
  });
});

test("一维回退路径的贡献点标记逐帧重算：上一帧贡献、本帧被铲走的点不再计数（RV-PERF 缺陷1 回归，主控修复 39）", () => {
  const NAMES = fxs.SCENE_NAMES.filter((n) => n !== "25-snow-density" && n !== "26-wave-mesh");
  const api = fxs.load(NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 1 }, FX: fxs.loadFxBatch() });
  const { Pixi, doc } = fxs.miniPixi();
  let current = null;
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 0, width: 400, height: 340 } }],
    viewport: { width: 400, height: 340 }, snowViewport: { x: 0, y: 0, width: 400, height: 340 }, hardZones: [], readingZones: [] };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => current }, host, now: () => 0 });
  scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage });
  const pile = () => groundPile(0, 400, 300, 20);
  const view = { id: 1, epoch: -1, x0: 0, x1: 96, floorY: 300, patchHeight: 50, dir: 1, count: 2, positions: null,
    masses: new Float32Array([15, 15]), bladeX: 60, bladeTan: 0.58, bladeH: 26, source: "cpu", gpuGen: -1, toBlade: 0 };
  const reports = []; view.onRendered = (vv, r) => { const cp = Object.assign({}, r); delete cp._contrib; reports.push(cp); };
  current = fxs.emptySnapshot({ patch: view, piles: [pile()], plow: { region: 0, x: 200, dir: 1 } });
  const fire = () => { scene.render(); const walk = (n) => { if (!n) return; if (typeof n.onRender === "function") { const f = n.onRender; n.onRender = null; f.call(n); } for (const c of n.children) walk(c); }; walk(stage); };
  view.positions = new Float32Array([100, 45, 20, 45]); fire();          /* 点0 贡献、点1 被铲面剔除 */
  view.positions = new Float32Array([20, 45, 100, 45]); fire();          /* 对调：点0 转到铲后、点1 贡献 */
  assert.ok(reports.length >= 2, "两帧都有回报：" + reports.length);
  assert.equal(reports[0].contributingPointCount, 1, "帧 A：一个贡献点");
  assert.equal(reports[1].contributingPointCount, 1, "帧 B：贡献点逐帧重算，不含上一帧的标记");
});
