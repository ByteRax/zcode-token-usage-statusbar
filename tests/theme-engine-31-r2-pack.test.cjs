"use strict";
/* Theme Engine 3.1 R2（P2-07／T57）：主题包资源生命周期的 100 次创建／销毁配对。Node 没有 WebGPU，也没有真画布——
 * 用可编程的假 GPU（记录申请、销毁、建缓冲）与事件目标桩（记录监听的增减）驱动真包源码（15-snow-pack 的 provider 与 19-gpu-mpm）。
 * 真实 GPU 上的 100 次切换不在 Node 用例里（SnowFX 5.2 线另有真机 GPU 证据）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const GPU_STAGES = { COMPUTE: 0x20 }, GPU_USAGE = { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x8, COPY_SRC: 0x4, MAP_READ: 0x1 };
/* 假设备：建过的缓冲都记在这份设备名下，destroy() 时连同缓冲一起销毁（与 WebGPU 语义一致：设备销毁后它的资源全部作废） */
function fakeDevice(log) {
  const dev = {
    lost: new Promise(() => { }), features: new Set(["a"]), limits: { maxComputeWorkgroupSizeX: 64 }, bufs: [],
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createComputePipeline: () => ({}), createBindGroup: () => ({}), createCommandEncoder: () => ({ beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }), finish: () => ({}) }),
    createBuffer: ({ size }) => { log.buffers++; const b = { size, destroyed: false, mapAsync: async () => { }, getMappedRange: () => new ArrayBuffer(size), unmap() { }, destroy() { this.destroyed = true; } }; dev.bufs.push(b); log.bufferList.push(b); return b; },
    queue: { writeBuffer() { }, submit() { } },
    destroy() { log.destroyed++; for (const b of dev.bufs) b.destroyed = true; },
  };
  return dev;
}
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/* 事件目标桩：按「名字＋函数」记监听，addEventListener／removeEventListener 可计数 */
function target(events) {
  return { addEventListener(n, f) { events.push([this, n, f]); }, removeEventListener(n, f) { const i = events.findIndex((e) => e[0] === this && e[1] === n && e[2] === f); if (i >= 0) events.splice(i, 1); } };
}
const ctx2d = new Proxy({}, { get: (_t, k) => (typeof k === "string" && /^(globalAlpha|fillStyle|strokeStyle|lineWidth|font|textAlign|textBaseline)$/.test(k) ? (k === "globalAlpha" || k === "lineWidth" ? 1 : "") : () => ({})) });
function makeDom(events) {
  const doc = Object.assign(target(events), { visibilityState: "visible", hasFocus: () => true, body: Object.assign(target(events), { appendChild() { } }),
    createElement: () => Object.assign(target(events), { style: {}, isConnected: true, setAttribute() { }, getAttribute() { return null; }, getContext: () => ctx2d, remove() { }, querySelectorAll: () => [],
      setPointerCapture() { }, hasPointerCapture() { return false; }, releasePointerCapture() { }, focus() { } }),
    querySelector: () => null, querySelectorAll: () => [], documentElement: Object.assign(target(events), { style: {} }) });
  const win = Object.assign(target(events), { devicePixelRatio: 1, requestAnimationFrame: () => 1, cancelAnimationFrame() { }, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() { }, AudioContext: class { }, innerWidth: 400, innerHeight: 200 });
  const root = { children: [], appendChild(n) { this.children.push(n); }, querySelectorAll: () => [] };
  return { doc, win, root };
}

/* 这一轮里假设备的自检读回全是 0：自检途中抛错走 fail()——此前 fail() 直接丢掉设备引用、不 destroy，
 * run 释放时已找不到它（Theme Engine 3.1 R2 实测；修复后 fail() 与 dispose() 共用 releaseDevice） */
test("T57 SnowTale 场景 run 连续创建／挂载／释放 100 次：每个 WebGPU 设备都被销毁、缓冲全部 destroy、事件监听回到基线", async () => {
  const log = { destroyed: 0, buffers: 0, requested: 0, bufferList: [] };
  const navigator = { gpu: { requestAdapter: async () => { log.requested++; return { requestDevice: async () => fakeDevice(log) }; } } };
  const FRAGS = ["02-core", "01-config", "03-runtime", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "19-gpu-mpm", "11-render", "12-snow-audio", "14-snow-input", "15-snow-pack", "39-snow-display", "43-decor-layout"];   // 与 tests/theme-engine-31-pack.test.cjs 同一份
  const context = pack.loadFragments(FRAGS, { navigator, GPUShaderStage: GPU_STAGES, GPUBufferUsage: GPU_USAGE, GPUMapMode: { READ: 1 }, PIXI: { Application: class { async init() { throw new Error("no webgl in fixture"); } } }, FX: null, ZU_DEBUG: [], ZU_TOKENS: pack.PACK_TOKENS });
  const events = [];
  const dom = makeDom(events);
  const provider = context.zuThemeSnowProvider({ document: dom.doc, window: dom.win, root: dom.root, rng: lcg(963), now: () => 0, isCurrent: () => true, subscribeInteractionInvalidation: () => () => { } });
  const baseline = events.length;
  const settings = context.zuSnowSettingsContract().defaults();
  const samples = [];
  for (let i = 0; i < 100; i++) {
    const controller = new AbortController();
    const host = { visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark", viewport: { width: 400, height: 200 },
      surfaces: [{ id: "floor.l", epoch: 1, kind: "floor", rect: { x: 0, y: 0, width: 24, height: 200 } }, { id: "composer", epoch: 1, kind: "ledge", rect: { x: 40, y: 176, width: 340, height: 24 }, raised: { left: 60, right: 340, y: 160 } }],
      capabilities: provider.manifest.capabilities.slice() };
    const ctx = { scope: context.zuThemeResourceScope(), generation: i + 1, signal: controller.signal, host, runtime: { quality: "adaptive" }, revoke() { }, degrade() { }, geometryState: null };
    const run = provider.create();
    run.prepare(ctx, settings, controller.signal);
    run.mount(ctx);
    await flush(40);   // 等探测链走完（设备申请→自检→就绪）
    run.dispose();
    await flush(40);
    assert.equal(log.requested, i + 1, "每次挂载申请一份 GPU 设备（第 " + (i + 1) + " 次）");
    assert.equal(log.destroyed, i + 1, "每次释放销毁这一份设备——创建与销毁逐一配对（第 " + (i + 1) + " 次）");
    assert.equal(events.length, baseline, "释放后事件监听回到基线（第 " + (i + 1) + " 次：" + events.length + "）");
    if ((i + 1) % 10 === 0) samples.push([i + 1, log.requested, log.destroyed, log.bufferList.filter((b) => !b.destroyed).length, events.length].join("/"));
  }
  assert.ok(log.bufferList.length > 0, "探测成功后确实建过 GPU 缓冲");
  assert.equal(log.bufferList.filter((b) => !b.destroyed).length, 0, "100 轮之后没有未销毁的缓冲");
  assert.equal(samples.length, 10);   /* 每 10 次一采：轮数/设备申请/设备销毁/未销毁缓冲/监听数 */
});
