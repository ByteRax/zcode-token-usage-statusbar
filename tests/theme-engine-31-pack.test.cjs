"use strict";
/* Theme Engine 3.1 R10：WebGPU 资源生命周期（审计 07 实跑复现：provider 的每个 run 建一份 GPU 工厂却从不 dispose，
 * 改设置／几何重挂／热更每开一个新 run 就多留一个 GPU 设备；探测的异步续体在 run 释放后还会自检、建缓冲）。
 * Node 无 WebGPU：用可编程的假 adapter／device 记录申请、销毁与建缓冲次数。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const GPU_STAGES = { COMPUTE: 0x20 }, GPU_USAGE = { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x8, COPY_SRC: 0x4, MAP_READ: 0x1 };
function fakeDevice(log) {
  return {
    lost: new Promise(() => { }), features: new Set(["a"]), limits: { maxComputeWorkgroupSizeX: 64 },
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createComputePipeline: () => ({}), createBindGroup: () => ({}), createCommandEncoder: () => ({ beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }), finish: () => ({}) }),
    createBuffer: ({ size }) => { log.buffers++; return { size, destroyed: false, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() { this.destroyed = true; } }; },
    queue: { writeBuffer() {}, submit() {} },
    destroy() { log.destroyed++; },
  };
}
function loadGpu(navigator) {
  /* SnowFX 5.2（P0-01）：材料点的 16 浮点字段表挪到 CPU 参考侧（17 的 ZU_MPM_PARTICLE_F／ZU_MPM_PARTICLE_FLOATS），
   * 19 与 17 共用同一份——单独装载 19 会缺常量，这里把 17 一并装上。 */
  const source = pack.fragmentSource("17-mpm-solver") + "\n" + pack.fragmentSource("19-gpu-mpm") + "\nreturn zuGpuMpmCreate;";
  return new Function("navigator", "GPUShaderStage", "GPUBufferUsage", "GPUMapMode", source)(navigator, GPU_STAGES, GPU_USAGE, { READ: 1 });
}
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test("工厂：探测期间实例被释放——迟到的设备申请立即销毁、不再报 probed、不建任何缓冲", async () => {
  const log = { destroyed: 0, buffers: 0 };
  let release = null;
  const navigator = { gpu: { requestAdapter: async () => ({ requestDevice: () => new Promise((r) => { release = r; }) }) } };
  const g = loadGpu(navigator)({ onState() { } });
  const probing = g.probe();
  await flush();
  assert.ok(release, "设备申请已发出、悬挂中");
  g.dispose();
  const dev = fakeDevice(log);
  release(dev);
  assert.equal(await probing, "failed", "释放后的探测按失败收场");
  assert.equal(log.destroyed, 1, "迟到的设备立即销毁");
  assert.equal(log.buffers, 0, "不建缓冲");
  assert.equal(g.createRunner({ pointCount: 64 }), null);
});

test("工厂：已就绪的实例 dispose 时销毁缓冲与设备，状态回 idle", async () => {
  const log = { destroyed: 0, buffers: 0 };
  const dev = fakeDevice(log);
  const states = [];
  const g = loadGpu({ gpu: { requestAdapter: async () => ({ requestDevice: async () => dev }) } })({ onState: (s) => states.push(s) });
  assert.equal(await g.probe(), "probed");
  g.dispose();
  assert.equal(log.destroyed, 1);
  assert.equal(states[states.length - 1], "idle");
});

/* ---------- provider（15-snow-pack）：run 释放时销毁它的 GPU 工厂 ---------- */
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function target() { const events = new Map(); return { events, addEventListener(n, f) { events.set(n, f); }, removeEventListener(n) { events.delete(n); } }; }
const ctx2d = new Proxy({}, { get: (_t, k) => (typeof k === "string" && /^(globalAlpha|fillStyle|strokeStyle|lineWidth|font|textAlign|textBaseline)$/.test(k) ? (k === "globalAlpha" || k === "lineWidth" ? 1 : "") : () => ({})) });
function makeDom() {
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true, body: Object.assign(target(), { appendChild() {} }),
    createElement: () => Object.assign(target(), { style: {}, isConnected: true, setAttribute() {}, getAttribute() { return null; }, getContext: () => ctx2d, remove() {}, querySelectorAll: () => [],
      setPointerCapture() {}, hasPointerCapture() { return false; }, releasePointerCapture() {}, focus() {} }),
    querySelector: () => null, querySelectorAll: () => [], documentElement: Object.assign(target(), { style: {} }) });
  const win = Object.assign(target(), { devicePixelRatio: 1, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, AudioContext: class { }, innerWidth: 400, innerHeight: 200 });
  const root = { children: [], appendChild(n) { this.children.push(n); }, querySelectorAll: () => [] };
  return { doc, win, root };
}
test("provider：run 的 dispose 销毁它的 GPU 工厂——设备销毁、探测续体不再自检建缓冲；释放后不再新建工厂", async () => {
  const log = { destroyed: 0, buffers: 0, requested: 0 };
  let release = null;
  const navigator = { gpu: { requestAdapter: async () => { log.requested++; return { requestDevice: () => new Promise((r) => { release = r; }) }; } } };
  const context = pack.loadFragments(["02-core", "01-config", "03-runtime", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "19-gpu-mpm", "11-render", "12-snow-audio", "14-snow-input", "15-snow-pack", "39-snow-display", "43-decor-layout"], {
    navigator, GPUShaderStage: GPU_STAGES, GPUBufferUsage: GPU_USAGE, GPUMapMode: { READ: 1 }, PIXI: { Application: class { async init() { throw new Error("no webgl in fixture"); } } }, FX: null, ZU_DEBUG: [], ZU_TOKENS: pack.PACK_TOKENS });
  const dom = makeDom();
  const provider = context.zuThemeSnowProvider({ document: dom.doc, window: dom.win, root: dom.root, rng: lcg(963), now: () => 0, isCurrent: () => true,
    subscribeInteractionInvalidation: () => () => { } });
  const run0 = provider.create(), controller = new AbortController();
  const host = { visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark", viewport: { width: 400, height: 200 },
    surfaces: [{ id: "floor.l", epoch: 1, kind: "floor", rect: { x: 0, y: 0, width: 24, height: 200 } }, { id: "composer", epoch: 1, kind: "ledge", rect: { x: 40, y: 176, width: 340, height: 24 }, raised: { left: 60, right: 340, y: 160 } }],
    capabilities: provider.manifest.capabilities.slice() };
  const ctx = { scope: context.zuThemeResourceScope(), generation: 1, signal: controller.signal, host, runtime: { quality: "adaptive" }, revoke() { }, degrade() { }, geometryState: null };
  const settings = context.zuSnowSettingsContract().defaults();
  run0.prepare(ctx, settings, controller.signal);
  run0.mount(ctx);
  await flush();
  assert.equal(log.requested, 1, "挂载时建了一份 GPU 工厂、开始探测");
  run0.dispose();   // 实例释放（改设置／热更／回默认都会走到）
  const dev = fakeDevice(log);
  release(dev);     // 设备申请这时才回
  await flush();
  assert.equal(log.destroyed, 1, "run 释放后工厂 dispose：迟到的设备被销毁");
  assert.equal(log.buffers, 0, "不再自检、不建缓冲");
  /* 释放后的 run 再走一遍会申请工厂的路径：不再新建 */
  run0.prepare(ctx, settings, controller.signal);
  try { run0.mount(ctx); } catch (e) { /* 已释放的 run 再挂载允许被拒 */ }
  await flush();
  assert.equal(log.requested, 1, "释放后不再申请新的 GPU 设备");
});
