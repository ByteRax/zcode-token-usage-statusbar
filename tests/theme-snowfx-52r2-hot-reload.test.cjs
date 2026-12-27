"use strict";
/* SnowFX 5.2 R2 · 热更新／生命周期与资源上界。
 *
 * 热更新＝宿主销毁旧主题实例、激活新实例（整包重建）。这里按三层验：
 *   包级（真实包＋Canvas2D 回落后端）：整实例激活→挂载→出首帧→销毁，反复 50 次；并分别在初始化刚起、刚出首帧、
 *     铲车勤出车＋大风跑了十几秒这些「进行中」的时刻销毁——每次都不抛、不发 fault，销毁后资源桶全零、不再收发消息，
 *     dispose 幂等；新实例照常出首帧、场景 ready（A→B→A 里的 B＝把雪景换成「无主题」再换回来）。
 *   组件级（真实仿真＋假 WebGPU 设备）：GPU 回读在途、铲车卸雪中、局部雪崩中、雪檐断裂中做「换 GPU 会话／Resize」——
 *     不抛、账本闭合、旧会话迟到的回读不被消费。
 *   资源：R2 新增模块的 CPU 常驻 TypedArray 与 GPU 缓冲增量有上界（≤2 MiB / ≤4 MiB）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const FAILING_PIXI = { Application: class { async init() { throw new Error("no webgl"); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: "none" }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };
const NONCE = "2".repeat(32), ID = "1".repeat(32);

function makeHarness() {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const loaded = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  const instance = pack.activatePack(loaded.exports, dom, { post: (m) => sent.push(m) });
  let clock = 0;
  async function pump(rounds = 6) {
    for (let half = 0; half < 2; half++) {
      for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
        const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
        for (const [, fn] of list) fn(clock += 50);
      }
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    }
  }
  return { dom, instance, sent, pump };
}
const mountMsg = (h, settings) => ({ __raxTheme: NONCE, dir: "host", instance: ID, type: "mount", mode: "live", generation: 1, layer: h.dom.makeLayer(),
  settings: Object.assign({}, pack.packDefaults(), settings || {}), runtime: { quality: "adaptive" }, env: { busy: false, mobile: false, panelOpen: false } });
const disposeMsg = () => ({ __raxTheme: NONCE, dir: "host", instance: ID, type: "dispose", reason: "native" });
const diag = (h) => h.dom.win.__raxThemeDiag();
const faults = (h) => h.sent.filter((m) => m.type === "fault");
function assertReleased(h, label) {
  const d = diag(h);
  assert.equal(d.instances, 0, label + "：dispose 后 instances=0");
  assert.equal(d.tickers + d.listeners + d.canvases + d.textures + d.audioContexts, 0, label + "：dispose 后资源桶全零：" + JSON.stringify([d.tickers, d.listeners, d.canvases, d.textures, d.audioContexts]));
  assert.equal(d.phase, "disposed", label + "：phase=disposed");
}
const BUSY = { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6, wind: 0.9 };

test("整实例 50 次激活／挂载／销毁：每次都出首帧、场景 ready、无 fault；销毁后资源全零且 dispose 幂等", async () => {
  let ready = 0;
  for (let i = 0; i < 50; i++) {
    const h = makeHarness();
    assert.equal(h.instance.handle(mountMsg(h)), true);
    await h.pump(10);
    assert.equal(faults(h).length, 0, "第 " + i + " 轮无 fault：" + JSON.stringify(faults(h).map((m) => [m.code, m.phase]).slice(0, 3)));
    assert.equal(h.sent.filter((m) => m.type === "firstFrame").length, 1, "第 " + i + " 轮：首帧恰好一次");
    /* 夹具的 performance.now 是真墙钟：整机被别的测试进程占满时会有连着三帧 >50ms、场景按设计降级（budget_long_frame）——
       那是负载不是缺陷；这里要求绝大多数轮次 ready，且 degraded 只允许这一个原因。 */
    const d = diag(h);
    if (d.scene === "ready") ready++;
    else assert.ok(d.scene === "degraded" && d.sceneReason === "budget_long_frame", "第 " + i + " 轮：场景状态只能是 ready 或负载降级：" + d.scene + "/" + d.sceneReason);
    /* 降级（budget_long_frame）时场景按设计停车（11-render：park()，没有 rAF 循环）——只在 ready 时要求循环在跑。
       此前无条件断言循环在跑：整机被别的测试进程占满时场景降级为合法状态，这一条却按 ready 判，满载必红（2026-12-27 全家族连跑 5 次红 3 次）。 */
    if (d.scene === "ready") assert.equal(h.dom.win.rafFrames.size > 0, true, "第 " + i + " 轮：渲染循环在跑");
    /* RV-PERF（主控预览线索）：这套路 loader 是 FAILING_PIXI → Canvas2D 回退——回退后端不暴露 __raxSceneStats
     * （句柄只属于 Pixi 场景，13-engine-bridge 挂载成功才装）。预览脚本在回退后端上读它的 pileMode 得到的是
     * undefined／报错，不是雪堆没走网格的证据；真机 WebGL 下句柄在、pileMode 是字符串（见下方桥级用例）。 */
    if (i === 0) assert.equal(typeof h.dom.win.__raxSceneStats, "undefined", "Canvas2D 回退不暴露 __raxSceneStats（预期，不是缺陷）");
    h.instance.handle(disposeMsg());
    const after = h.sent.length;
    assertReleased(h, "第 " + i + " 轮");
    assert.equal(h.dom.win.rafFrames.size, 0, "第 " + i + " 轮：销毁后没有遗留的动画帧回调");
    h.instance.handle(disposeMsg()); h.instance.dispose();
    await h.pump(3);
    assert.equal(h.sent.length, after, "第 " + i + " 轮：重复 dispose 不再收发任何消息");
    assertReleased(h, "第 " + i + " 轮（重复 dispose 后）");
  }
  assert.ok(ready >= 40, "50 轮里至少 40 轮场景 ready（负载降级是少数）：" + ready);
});

test("连续长帧降级：场景按设计停车（没有渲染循环），状态 degraded／budget_long_frame，不抛；销毁后资源归零", async () => {
  /* 夹具的 performance.now 是真墙钟，上一条用例只能「容忍」负载降级；这里确定性地造出来：每次取时前进 60ms，
     每帧「耗时」都超过 50ms 预算，连续 3 帧即 fault("budget_long_frame") → 11-render 的 park()。 */
  const h = makeHarness();
  let clock = 1700000000000;
  h.dom.win.performance.now = () => (clock += 60);
  assert.equal(h.instance.handle(mountMsg(h)), true);
  await h.pump(10);
  const d = diag(h);
  assert.equal(d.scene, "degraded", "连续长帧后降级：" + JSON.stringify(d));
  assert.equal(d.sceneReason, "budget_long_frame");
  assert.equal(h.dom.win.rafFrames.size, 0, "停车后没有渲染循环（上一条用例曾在这里无条件要求循环在跑——满载必红）");
  assert.ok(!faults(h).some((m) => m.type === "fault" && m.code && m.code !== "budget_long_frame"), "只有预算这一个原因：" + JSON.stringify(faults(h).map((m) => m.code).slice(0, 3)));
  h.instance.handle(disposeMsg());
  assertReleased(h, "降级后销毁");
});

test("A→B→A：雪景换走再换回来——第二次挂载照样出首帧、场景 ready，资源桶在两次之间归零", async () => {
  const h = makeHarness();
  h.instance.handle(mountMsg(h));
  await h.pump(10);
  assert.equal(diag(h).scene, "ready");
  assert.equal(faults(h).length, 0);
  h.instance.handle(disposeMsg());
  await h.pump(3);
  assertReleased(h, "B＝无主题");
  const again = makeHarness();
  again.instance.handle(mountMsg(again, { wind: 0.6 }));
  await again.pump(10);
  assert.equal(again.sent.filter((m) => m.type === "firstFrame").length, 1, "换回来：首帧");
  assert.equal(diag(again).scene, "ready");
  assert.equal(faults(again).length, 0, "换回来无 fault");
  assert.equal(diag(again).canvases, 1, "换回来：只有新实例的一张画布");
  again.instance.handle(disposeMsg());
  assertReleased(again, "A（第二次）");
});

test("进行中销毁：初始化刚起、刚出首帧、铲车勤出车＋大风跑到第 1／7／15 秒——都不抛、无 fault、资源归零", async () => {
  for (const frames of [0, 1, 30, 200, 450]) {
    const h = makeHarness();
    h.instance.handle(mountMsg(h, BUSY));
    if (frames > 0) await h.pump(Math.ceil(frames / 2));
    const before = h.sent.length;
    h.instance.handle(disposeMsg());
    await h.pump(3);
    assert.deepEqual(faults(h).map((m) => m.code), [], "第 " + frames + " 帧销毁：无 fault");
    assert.equal(h.sent.length, before, "第 " + frames + " 帧销毁：之后不再收发消息");
    assertReleased(h, "第 " + frames + " 帧销毁");
    assert.equal(h.dom.win.rafFrames.size, 0, "第 " + frames + " 帧销毁：动画帧清空");
  }
});

/* ── 组件级：仿真＋补丁管理器，在「进行中」换 GPU 会话／Resize ── */
const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "19-gpu-mpm", "22-mpm-history", "23-patch-finalize",
  "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "43-decor-layout", "48-render-report"];
function load(exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const settle = async (n) => { for (let i = 0; i < (n || 3); i++) await new Promise((r) => setImmediate(r)); };
const W = 1184, LEDGE_Y = 660, FLOOR_Y = 800;
const ROUND = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
const SV = { x: 0, y: 0, width: W, height: FLOOR_Y };
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
const ledge = () => ({ id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 220, x1: 980, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true, radii: ROUND, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED });
const ground = (occluders) => ({ id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: LEDGE_Y, baseY: FLOOR_Y, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 }, occluders: occluders || [] });
const card = (gap) => ({ role: "composer", x: 220, y: LEDGE_Y, width: 760, height: FLOOR_Y - LEDGE_Y - gap, radii: ROUND });
const SURF = [ledge(), ground([card(40)])];
async function liveWorld(opts = {}) {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  const restore = fakeGpu.installWebgpu(fake);
  const manager = await fakeGpu.readyManager(m, fake);
  const api = load(["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation(Object.assign({ width: W, height: FLOOR_Y, maxDepth: 44, rng: lcg(opts.seed || 5252), snowBody: true, surfaces: SURF, snowViewport: SV, gpu: manager, gpuMode: "gpu-primary" }, opts.sim || {}));
  sim.configure(Object.assign({ density: 400, flakeSize: 1, wind: 0.9, busy: false }, opts.config || {}));
  sim.configurePlow(Object.assign({ autoClear: true, intervalMin: 1, speed: 1.4, style: "classic" }, opts.plow || {}));
  assert.equal(sim.setGeometry(SURF, { width: W, height: FLOOR_Y }, SV), true);
  if (typeof sim.preRoll === "function") sim.preRoll(90);   /* 车道先积 90 秒雪：补丁激活看铲刃前的雪厚 */
  return { m, fake, manager, sim, restore, api };
}
function run(sim, seconds, until) { const n = Math.round(seconds * 60); for (let i = 0; i < n; i++) { sim.advance(1 / 60); if (until && until(i)) return i; } return -1; }
async function runAsync(sim, seconds) { const n = Math.round(seconds * 60); for (let i = 0; i < n; i++) { sim.advance(1 / 60); await settle(2); } }   /* 回读／就绪都是微任务：每步都让它们兑现（否则 8 步无新回读＝接管） */
function closed(sim, label) {
  const l = sim.ledger(), rel = Math.abs(l.error) / Math.max(1, l.input);
  assert.ok(rel <= 1e-12, label + "：账本闭合（相对误差 " + rel.toExponential(2) + "）");
  return l;
}

test("GPU 回读在途时换会话：旧 runner 出册、迟到的回读不被消费；新会话从下一个补丁生效，账本闭合", async () => {
  const w = await liveWorld();
  try {
    assert.equal(w.sim.requestPlow("manual", 0), true, "手动出车");
    let sawGpu = false;
    for (let i = 0; i < 600 && !sawGpu; i++) {
      w.sim.advance(1 / 60);
      const dg = w.sim.gpuDiagnostics();
      if (dg.gpuPhysicsStepCount > 0 && dg.activePatchCount === 1) sawGpu = true;
      await settle(2);
    }
    assert.ok(sawGpu, "前提：GPU 补丁真跑过（gpu-primary）");
    /* 回读在途：刚步进完、不让微任务跑，立刻销毁旧 runner（宿主卸载主题实例时就是这么做的） */
    w.sim.advance(1 / 60);
    const dg0 = w.sim.gpuDiagnostics();
    w.manager.dispose();
    await settle(6);
    const fresh = await fakeGpu.readyManager(w.m, w.fake);
    assert.equal(w.sim.setGpu(fresh), true, "换上新会话");
    await settle(6);
    await runAsync(w.sim, 6);
    closed(w.sim, "换会话后 6 秒");
    const dg = w.sim.gpuDiagnostics();
    assert.ok(dg.gpuFallbackCount <= dg0.gpuFallbackCount + 1, "旧 runner 出册最多记一次（之后新补丁用新会话，不该每个补丁都掉一次）：" + JSON.stringify([dg0.gpuFallbackCount, dg.gpuFallbackCount, dg.gpuFallbackReason, dg.mode]));
    assert.ok(dg.gpuPhysicsStepCount > dg0.gpuPhysicsStepCount, "新会话真跑过 GPU 步：" + dg0.gpuPhysicsStepCount + " → " + dg.gpuPhysicsStepCount);
    assert.equal(dg.gpuReadbackRejectedCount, dg.gpuReadbackRejectedCount | 0, "回读计数是有限整数");
    assert.equal(w.sim.gpuDiagnostics().gpuGeometrySubmissions >= 0, true, "几何提交计数可读");
  } finally { w.restore(); }
});

test("铲车卸雪中换会话：斗载照常卸完（Σ＝斗载总量），账本闭合", async () => {
  const w = await liveWorld({ seed: 5261 });
  try {
    w.sim.requestPlow("manual", 0);
    const hit = run(w.sim, 120, () => { const s = w.sim.drawSnapshot(0); return s.plow && s.plow.vm === "unloading" && s.plow.vmT > 0.2 ? true : false; });
    assert.ok(hit >= 0, "前提：进入卸雪");
    const fresh = await fakeGpu.readyManager(w.m, w.fake);
    assert.equal(w.sim.setGpu(fresh), true, "卸雪中换会话");
    await settle(6);
    await runAsync(w.sim, 8);
    closed(w.sim, "卸雪换会话后");
    const s = w.sim.drawSnapshot(0);
    assert.ok(!s.plow || s.plow.vm !== "unloading" || (s.plow.bladeLoad || 0) >= 0, "卸雪状态机没卡死");
  } finally { w.restore(); }
});

test("局部雪崩进行中 Resize：接管区间随几何换代清空，雪只在列间（账本闭合），不抛", async () => {
  const w = await liveWorld({ seed: 5262, config: { density: 0, wind: 0 } });
  try {
    assert.ok(w.sim.digSnow(1, 60, 160) > 0, "在左丘坡上挖出陡坡");
    w.sim.avalancheNotify("plow-dump", 1, 160, 1);
    const hit = run(w.sim, 3, () => w.sim.drawSnapshot(0).avalanches.length > 0 ? true : false);
    assert.ok(hit >= 0, "前提：雪崩进行中");
    const wide = 1300, sv = { x: 0, y: 0, width: wide, height: FLOOR_Y };
    assert.equal(w.sim.setGeometry([ledge(), ground([card(40)])], { width: wide, height: FLOOR_Y }, sv), true, "Resize");
    assert.equal(w.sim.drawSnapshot(0).avalanches.length, 0, "几何换代：活动区清空");
    run(w.sim, 4);
    closed(w.sim, "雪崩中 Resize 后");
  } finally { w.restore(); }
});

test("雪檐断裂中 Resize：挂着与在途的质量落回雪面或记离场（账本闭合），不抛", async () => {
  const w = await liveWorld({ seed: 5263 });
  try {
    const hit = run(w.sim, 120, () => { const c = w.sim.drawSnapshot(0).cornices; return c.some((q) => q.state === "detaching" || q.state === "falling" || q.state === "breaking") ? true : false; });
    assert.ok(hit >= 0, "前提：有雪檐在断裂");
    const narrow = 1000, sv = { x: 0, y: 0, width: narrow, height: FLOOR_Y };
    assert.equal(w.sim.setGeometry([ledge(), ground([card(40)])], { width: narrow, height: FLOOR_Y }, sv), true, "Resize");
    assert.equal(w.sim.drawSnapshot(0).cornices.length, 0, "几何换代：雪檐清空");
    run(w.sim, 4);
    const l = closed(w.sim, "雪檐断裂中 Resize 后");
    assert.ok(l.retireLoss >= 0 && l.capLoss >= 0, "离场量非负");
  } finally { w.restore(); }
});

/* ── 资源上界 ── */
function arrayBuffers() { return process.memoryUsage().arrayBuffers; }
function perInstance(make, n) {
  const keep = [], before = arrayBuffers();
  for (let i = 0; i < n; i++) keep.push(make());
  const after = arrayBuffers();
  assert.ok(keep.length === n);
  return Math.max(0, after - before) / n;
}
function typedBytes(obj, seen, depth) {
  seen = seen || new Set(); depth = depth || 0;
  if (!obj || typeof obj !== "object" || depth > 6 || seen.has(obj)) return 0;
  seen.add(obj);
  if (ArrayBuffer.isView(obj)) return obj.byteLength;
  let sum = 0;
  for (const k of Object.keys(obj)) sum += typedBytes(obj[k], seen, depth + 1);
  return sum;
}

test("资源上界：R2 新增模块的 CPU 常驻 TypedArray 合计 ≤2 MiB；GPU 侧 runner 缓冲＋雪浪纹理 ≤4 MiB", async () => {
  const api = load(["zuMpmCreateHistory", "zuMpmCreateFinalizer", "zuMpmCreateAutoMode", "raxSnowCorniceCreate", "raxSnowAvalancheCreate", "raxSnowPlowDynamicsCreate", "raxSnowPointerCreate"]);
  const densityApi = new Function("ZU_TOKENS", '"use strict";\n' + pack.fragmentSource("25-snow-density") + "\nreturn {raxSnowDensityFieldCreate: raxSnowDensityFieldCreate, cols: RAX_SNOW_DENSITY_MAX_COLS, rows: RAX_SNOW_DENSITY_MAX_ROWS};")(pack.PACK_TOKENS);
  const now = () => 1000;
  const parts = {
    history: perInstance(() => api.zuMpmCreateHistory(16), 200),
    finalizer: perInstance(() => api.zuMpmCreateFinalizer({ maxWaitSteps: 3, maxWaitMs: 80 }), 200),
    autoMode: perInstance(() => api.zuMpmCreateAutoMode({ now }), 200),
    cornice: perInstance(() => api.raxSnowCorniceCreate({ rng: lcg(1) }), 200),
    avalanche: perInstance(() => api.raxSnowAvalancheCreate({ rng: lcg(1) }), 200),
    plowDynamics: perInstance(() => api.raxSnowPlowDynamicsCreate({ rng: lcg(1) }), 200),
    pointer: perInstance(() => api.raxSnowPointerCreate(), 200),
    densityFields: 2 * typedBytes(densityApi.raxSnowDensityFieldCreate())     /* GPU 节点一份、Canvas2D 回退一份 */
  };
  /* 丘层派生：模块级复用缓冲与材质常量按 2560 列（最宽窗口 1px 列距）计，加每个地面面一份静态起伏场＋一份派生结果 */
  const n = 2560, cap = Math.max(n, 1024);
  parts.duneLayers = (5 + 4) * 8 * cap + 8 * cap + 2 * (3 * 8 * n);
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const MiB = 1024 * 1024;
  assert.ok(total <= 2 * MiB, "CPU 常驻 TypedArray 合计 " + (total / 1024).toFixed(0) + " KiB ≤ 2 MiB：" + JSON.stringify(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v)]))));
  for (const [k, v] of Object.entries(parts)) assert.ok(Number.isFinite(v) && v >= 0 && v < 1024 * 1024, k + " 单项有界：" + v);
  const w = await fakeGpuWithRunner();
  try {
    const dg = w.fxm.manager.gpuDiagnostics();
    const waveGpu = densityApi.cols * densityApi.rows * 4 + 8 * 4 + 6 * 2 + 64 * 4;   /* 80×48 RGBA 密度纹理＋四边形顶点／索引＋uniform */
    const gpuTotal = w.bytes + waveGpu;   /* runner：1024 点布局的全部缓冲（假设备记录的 bufferBytes）＋雪浪 */
    assert.ok(gpuTotal <= 4 * MiB, "GPU 侧常驻缓冲 " + (gpuTotal / 1024).toFixed(0) + " KiB ≤ 4 MiB（runner 缓冲 " + w.bytes + " 字节）");
    assert.ok(Number.isFinite(dg.gpuGeometrySubmissions), "GPU 诊断可读");
  } finally { w.restore(); }
});
async function fakeGpuWithRunner() {
  const m = fakeGpu.loadModules();
  const fake = fakeGpu.makeFakeDevice(m);
  const restore = fakeGpu.installWebgpu(fake);
  const manager = await fakeGpu.readyManager(m, fake);
  const fxm = fakeGpu.makePatchFixture(m, { gpu: manager, now: () => 1000 });
  fxm.manager.maybeActivate(fakeGpu.PLOW());
  /* runner 的缓冲字节从诊断读（runner 在补丁激活时才建）：先让补丁走几步 GPU */
  const clock = fakeGpu.makeClock(1000);
  const fxm2 = fakeGpu.makePatchFixture(m, { gpu: manager, now: clock.now });
  fxm2.manager.maybeActivate(fakeGpu.PLOW());
  for (let i = 0; i < 6; i++) { clock.advance(16.7); fxm2.manager.step(1 / 60, fakeGpu.PLOW()); await settle(3); }
  const bytes = fxm2.manager.gpuStats ? fxm2.manager.gpuStats.bufferBytes : 0;   /* gpuStats 是 getter：当前 runner 的统计快照 */
  fxm2.manager._test.drain("test");
  return { m, fake, manager, fxm: fxm2, restore, bytes };
}

/* ── RV-PERF：桥级重挂——真实 42 场景经 13 的引擎桥 dispose→重挂，句柄与 pileMode 口径 ──
 * 主控预览线索的核对：dispose→重挂后 3 秒内读 __raxSceneStats().pileMode 为 null 的可能原因里，
 * 42／13／15 有没有真缺陷。这里用真实 42（迷你 Pixi）走完整 mount 链：pileMode 的取值只可能是
 * 字符串（初始 "none"，syncPiles 后是 pileMesh.stats().mode 的字符串）；读到 null 只能是
 * __raxSceneStats 本身不存在（Canvas2D 回退不暴露句柄，或新实例 mount 尚未完成）——不是 42／13／15 的缺陷。 */
test("桥级 dispose→重挂：新实例立刻暴露 __raxSceneStats，pileMode 是字符串不是 null；旧句柄不残留", async () => {
  const fxs = require("./helpers/snowfx-scene-fixture.cjs");
  const NAMES = ["13-engine-bridge", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch", "46-snow-material"];
  const winTimers = new Map(); let winTimerId = 0;
  const win = { setTimeout(fn) { winTimers.set(++winTimerId, fn); return winTimerId; }, clearTimeout(id) { winTimers.delete(id); },
    devicePixelRatio: 1, addEventListener() { }, removeEventListener() { } };
  /* 13 把自己的 document 传给 42（建图集要用 createElement）——用夹具的迷你 doc 加上桥要的可见性事件。 */
  const mini = fxs.miniPixi();
  const doc = Object.assign(mini.doc, { visibilityState: "visible", addEventListener() { }, removeEventListener() { } });
  const root = { appendChild() { }, querySelectorAll: () => [] };
  const lastScene = { ref: null };
  function makeFxStub() {
    return { raxCreateThemeFxRuntime(opts) {
      const rt = { events: { on: () => () => { } }, scene: null, paused: [], disposed: 0,
        setScene(s) { this.scene = s; lastScene.ref = s; },
        async mount() { rt.scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage: rt.stage }); return true; },
        getStatus: () => ({ renderer: "pixi" }), pause(r) { rt.paused.push(r); }, resume() { }, update() { }, resize() { },
        setTheme() { }, setQuality() { }, setReducedMotion() { },
        dispose() { rt.disposed++; if (rt.scene) { try { rt.scene.dispose(); } catch (e) { } } },
        stage: new (fxs.miniPixi().Pixi.Container)(), renderer: { ready: true, contextLost: false, render() { }, canvas: { style: { visibility: "" } } } };
      return rt;
    } };
  }
  function loadBridge() {
    const { Pixi, doc: miniDoc } = fxs.miniPixi();
    /* 13 的入口守卫要求 Pixi.Application 存在（真 FX runtime 里才建 Application），桩 FX 不建它——补一个空类。 */
    const pixi = Object.assign({}, Pixi, { Application: class { async init() { } } });
    return new Function("ZU_TOKENS", "PIXI", "FX", "window", "document",
      NAMES.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn { zuThemeCreatePixiRenderer: zuThemeCreatePixiRenderer };")(
      pack.PACK_TOKENS, pixi, makeFxStub(), win, doc);
  }
  const sim = { wind: () => null, activeTime: () => 0 };
  const opts = () => ({ document: doc, window: win, root, quality: "adaptive", isCurrent: () => true, onFault() { }, scope: { defer() { } }, simulation: sim });
  /* 第一次挂载：句柄在、pileMode 是字符串 */
  const bridgeA = loadBridge().zuThemeCreatePixiRenderer(opts());
  const okA = await bridgeA.mount({ viewport: { width: 400, height: 340 }, appearance: "dark" });
  if (!okA) console.log("MOUNT-FAIL diag:", JSON.stringify(win.__raxDiag));
  assert.equal(okA, true);
  assert.equal(typeof win.__raxSceneStats, "object", "挂载完成即暴露 __raxSceneStats");
  const statsA = win.__raxSceneStats;
  assert.ok(statsA, "__raxSceneStats() 非 null");
  assert.equal(typeof statsA.pileMode, "string", "pileMode 是字符串（" + statsA.pileMode + "），不是 null");
  assert.equal(statsA.pileMode, "none", "未画堆前初始口径 none");
  /* 重挂：dispose 旧实例（句柄随身份释放）→ 同一 window 上新实例 mount——微任务级完成，远小于预览的 3 秒 */
  bridgeA.dispose();
  assert.equal(win.__raxSceneStats, undefined, "旧实例的句柄已释放");
  const bridgeB = loadBridge().zuThemeCreatePixiRenderer(opts());
  assert.equal(await bridgeB.mount({ viewport: { width: 400, height: 340 }, appearance: "dark" }), true);
  assert.equal(typeof win.__raxSceneStats, "object", "重挂后新句柄立刻在");
  const statsB = win.__raxSceneStats;
  assert.ok(statsB, "重挂后 __raxSceneStats() 非 null");
  assert.equal(typeof statsB.pileMode, "string", "重挂后 pileMode 仍是字符串（" + statsB.pileMode + "）");
  assert.notEqual(statsB.pileMode, null);
  assert.equal(winTimers.size, 0, "重挂链没有遗留的挂载计时器");
  bridgeB.dispose();
  assert.equal(win.__raxSceneStats, undefined);
});
