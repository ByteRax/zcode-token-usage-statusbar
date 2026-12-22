"use strict";
/* SnowFX 5.1 · WebGPU 修复批的行为级回归（goal 专项十二／十三）。
 *
 * Node 无 WebGPU：用「假设备」跑通 JS 侧全链——假设备按调用面实现 WebGPU API、把自检回读做成
 * 「CPU 参考解喂回去」的模拟 GPU，从而验证：①资源纪律（P1-04：整个自检 1 个 bind group、2 次
 * submit、单 encoder 批量编码）；②数值自检判据（P0-12：全零／NaN 输出必须判失败）；③布局统一
 * （P0-09：WGSL 结构体 16 floats 与 JS 常量一致）；④参数环（动态偏移，批量编码不读最后一次参数）；
 * ⑤生产 runner（P0-08）：upload/step/readback/consume 计数与设备丢失回退。真机 dispatch 数值对照
 * 在隔离实例取证（交付报告 NOT VERIFIED 项如实标注）。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pack = require("./helpers/theme-pack-load.cjs");

const GPU_SRC = fs.readFileSync(path.join(__dirname, "..", "src", "theme-pack", "snowtale", "19-gpu-mpm.js"), "utf8");
const GPU_STAGES = { COMPUTE: 0x20 };
const GPU_USAGE = { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x8, COPY_SRC: 0x4, MAP_READ: 0x1 };
function loadGpu(extraGlobals) {
  const source = pack.fragmentSource("19-gpu-mpm") + "\nreturn { zuGpuMpmCreate: zuGpuMpmCreate, ZU_GPU_MPM_WGSL: ZU_GPU_MPM_WGSL, ZU_GPU_MPM_PARTICLE_FLOATS: ZU_GPU_MPM_PARTICLE_FLOATS, ZU_GPU_MPM_PARTICLE_STRIDE: ZU_GPU_MPM_PARTICLE_STRIDE, ZU_GPU_MPM_LAMBDA0: ZU_GPU_MPM_LAMBDA0 };";
  const globals = Object.assign({ GPUShaderStage: GPU_STAGES, GPUBufferUsage: GPU_USAGE, GPUMapMode: { READ: 1 } }, extraGlobals || {});
  const keys = Object.keys(globals);
  return new Function(...keys, source + ";")(...keys.map((k) => globals[k]));
}
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function loadSolver() {
  const source = ["17-mpm-solver"].map((n) => pack.fragmentSource(n)).join("\n");
  return new Function(source + "\nreturn { zuMpmCreateSolver: zuMpmCreateSolver, ZU_MPM_MATERIALS: ZU_MPM_MATERIALS, zuMpmLame: zuMpmLame };")();
}

/* WGSL Particle 结构体成员数（vec2 记 2）：必须等于 16（P0-09）。 */
test("P0-09：WGSL Particle 结构体 16 floats（64B）与 JS 常量一致；全链不再有 ×64／×16 裸乘数", () => {
  const m = GPU_SRC.match(/struct Particle \{([^}]*)\};/);
  assert.ok(m, "Particle 结构体存在");
  let floats = 0;
  for (let seg of m[1].split(",")) {
    seg = seg.trim();
    if (!seg) continue;
    if (/^pos:\s*vec2<f32>/.test(seg) || /vel:\s*vec2<f32>/.test(seg)) floats += 2;
    else if (/: f32$/.test(seg)) floats += 1;
    else if (seg) throw new Error("未知成员：" + seg);
  }
  const api = loadGpu();
  assert.equal(floats, 16, "结构体成员展开 16 floats：" + floats);
  assert.equal(api.ZU_GPU_MPM_PARTICLE_FLOATS, 16);
  assert.equal(api.ZU_GPU_MPM_PARTICLE_STRIDE, 64);
  assert.ok(!/pointCount \* 64/.test(GPU_SRC), "无硬编码 ×64 乘数（统一走常量）");
  assert.ok(/ZU_GPU_MPM_LAMBDA0 = 25000/.test(GPU_SRC), "lambda0 与 CPU Lame(90000,0.2)=25000 对齐（额外1）");
  assert.ok(!/f32\[10\] = 78125/.test(GPU_SRC), "旧错值 78125 不再写进 params");
});

test("P0-10／额外2：densityOut 有真实写入 kernel、clearGrid 每子步清网格；两 kernel 都进编码序列", () => {
  assert.ok(/fn density\(/.test(GPU_SRC), "density kernel 存在");
  assert.ok(/densityOut\[wIdx\] = packed;/.test(GPU_SRC), "densityOut 真实写入");
  assert.ok(/fn clearGrid\(/.test(GPU_SRC), "clearGrid kernel 存在（额外2）");
  assert.ok(GPU_SRC.includes("pipelines: { clearGrid:"), "clearGrid 进管线表");
  assert.ok(GPU_SRC.includes("pass.setPipeline(r.pipelines.density)"), "密度输出进每帧编码（帧末子步）");
  assert.ok(GPU_SRC.indexOf("clearGrid") < GPU_SRC.indexOf("fn p2g"), "先清网格再 P2G");
  /* 打包字并发安全：一个线程负责一个完整输出字（goal 13.3 禁对打包 u32 并发读改写）。 */
  assert.ok(/densityOut\[wIdx\] = packed;/.test(GPU_SRC) && !/atomicAdd\(&densityOut/.test(GPU_SRC), "整字覆写、无打包字内原子读改写");
});

function makeFakeDevice(opts) {
  const counts = { bindGroups: 0, pipelines: 0, submits: 0, writeBuffers: 0, passes: 0, dispatches: 0 };
  let readbackBehavior = opts && opts.readbackBehavior;
  const buffers = [];
  function makeBuffer(size, usage) {
    /* createBuffer 调用序固定：0=params 1=particles 2-4=grid 5=density 6=readback 7=densityReadback */
    const tag = usage & GPU_USAGE.MAP_READ ? (buffers.length === 6 ? "readback" : "densityReadback") : null;
    const b = { size, tag, destroyed: false, mapped: null,
      mapAsync: async function () {
        if (b.tag === "readback") {
          const data = readbackBehavior ? readbackBehavior(b._data, b) : null;
          b.mapped = data || new ArrayBuffer(b.size);
        }
      },
      getMappedRange: function () { return b.mapped || new ArrayBuffer(b.size); },
      unmap: function () { b.mapped = null; },
      destroy: function () { b.destroyed = true; } };
    buffers.push(b);
    return b;
  }
  const device = {
    lost: new Promise(() => { }),
    features: new Set(),
    limits: { maxComputeWorkgroupSizeX: 64 },
    createShaderModule: function ({ code }) { return { code, getCompilationInfo: async () => ({ messages: [] }) }; },
    createBindGroupLayout: function () { return {}; },
    createPipelineLayout: function () { return {}; },
    createComputePipeline: function () { counts.pipelines++; return {}; },
    createBindGroup: function () { counts.bindGroups++; return { id: counts.bindGroups }; },
    createBuffer: function ({ size, usage }) { return makeBuffer(size, usage); },
    createCommandEncoder: function () {
      return {
        beginComputePass: function () {
          counts.passes++;
          return { setPipeline() { }, setBindGroup(l, bg, offsets) { if (offsets) counts.lastOffsets = offsets; }, dispatchWorkgroups() { counts.dispatches++; }, end() { } };
        },
        copyBufferToBuffer: function (src, sOff, dst) {
          if (dst && dst.tag === "readback") { dst._data = src && src._data ? src._data : null; counts.copiedFromParticles = true; }
        },
        finish: function () { return {}; }
      };
    },
    queue: {
      writeBuffer: function (buffer, offset, data) {
        counts.writeBuffers++;
        buffer._data = data && data.slice ? data.slice(0) : data;   /* 按对象身份挂数据 */
      },
      submit: function () { counts.submits++; }
    },
    destroy: function () { }
  };
  return { device, counts, buffers, setReadback(fn) { readbackBehavior = fn; } };
}

function installWebgpu(fake) {
  const nav = { gpu: { requestAdapter: async () => ({ requestDevice: async () => fake.device }) } };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  return () => {
    try { delete globalThis.navigator; } catch (e) { Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true }); }
  };
}

test("P1-04＋P0-12：自检全程 1 个 bind group、2 次 submit；全零输出必须判失败（对抗验证）", async () => {
  const fake = makeFakeDevice();
  fake.setReadback(() => new ArrayBuffer(256 * 64));   /* 全零输出（未初始化显存语义） */
  const restore = installWebgpu(fake);
  try {
    const api = loadGpu();
    const g = api.zuGpuMpmCreate({ onState: () => { } });
    assert.equal(await g.probe(), "probed");
    const solverMod = loadSolver();
    const result = await g.selfTest((o) => solverMod.zuMpmCreateSolver(o));
    assert.equal(result, "selftest-failed", "全零输出不得放行（P0-12）");
    assert.ok(g.lastError && /no motion|mass/.test(JSON.stringify(g.lastError)), "失败原因＝全零输出被拒（质量/位移判据）：" + JSON.stringify(g.lastError));
    assert.equal(fake.counts.bindGroups, 1, "整个自检只建 1 个 bind group（P1-04）：" + fake.counts.bindGroups);
    assert.equal(fake.counts.submits, 2, "整个自检只 2 次 submit（计算批＋回读拷贝，P1-04）：" + fake.counts.submits);
    assert.equal(fake.counts.passes, 240, "240 子步编码进单 encoder（每子步一条 pass）：" + fake.counts.passes);
    assert.ok(fake.counts.lastOffsets && fake.counts.lastOffsets[0] === (239 % 256) * 256, "最后一个子步用参数环槽位 239（动态偏移，不都读第一槽）");
    g.dispose();
    assert.equal(g.state, "idle");
  } finally { restore(); }
});

test("P0-12：NaN 速度必须判失败；P0-11：CPU 参考解走 stepFixed（固定子步）", async () => {
  const fake = makeFakeDevice();
  fake.setReadback((particles) => {
    const out = new Float32Array(particles);   /* 模拟 GPU：喂回初始化数据 */
    out[2] = NaN;                              /* 第 0 个粒子的 vx 是 NaN */
    return out.buffer;
  });
  const restore = installWebgpu(fake);
  try {
    const api = loadGpu();
    const g = api.zuGpuMpmCreate({ onState: () => { } });
    await g.probe();
    const solverMod = loadSolver();
    const result = await g.selfTest((o) => solverMod.zuMpmCreateSolver(o));
    assert.equal(result, "selftest-failed");
    assert.ok(/non-finite/.test(JSON.stringify(g.lastError)), "失败原因＝非有限值（P0-12）：" + JSON.stringify(g.lastError));
    g.dispose();
  } finally { restore(); }
  /* P0-11：17 的 stepFixed 存在且语义＝恰好 substeps 步平分 frameDt；CFL 自适应路径不受影响。 */
  const solverMod = loadSolver();
  const cpu = solverMod.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 16, gravity: 980, groundY: 55 });
  for (let i = 0; i < 16; i++) cpu.setParticle(i, 20 + (i % 4) * 2.2, 20 + Math.floor(i / 4) * 2.2, 0, 0, 1, 0, 1);
  assert.equal(cpu.stepFixed(1 / 60, 8), 8, "stepFixed 返回恰好 substeps");
  assert.throws(() => cpu.stepFixed(1 / 60, 0), "非法子步数拒绝");
  assert.throws(() => cpu.stepFixed(0, 8), "非法 dt 拒绝");
  const a = solverMod.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 16, gravity: 980, groundY: 55 });
  const b = solverMod.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 16, gravity: 980, groundY: 55 });
  for (let i = 0; i < 16; i++) {
    a.setParticle(i, 20 + (i % 4) * 2.2, 20 + Math.floor(i / 4) * 2.2, 0, 0, 1, 0, 1);
    b.setParticle(i, 20 + (i % 4) * 2.2, 20 + Math.floor(i / 4) * 2.2, 0, 0, 1, 0, 1);
  }
  a.stepFixed(1 / 60, 8); a.stepFixed(1 / 60, 8);
  b.stepFixed(2 / 60, 16);
  const pa = new Float64Array(32), pb = new Float64Array(32);
  a.readPositions(pa); b.readPositions(pb);
  for (let i = 0; i < 32; i++) assert.ok(Math.abs(pa[i] - pb[i]) < 1e-9, "相同积分时长不同分段（8+8×1/60 vs 16×1/120）结果逐位一致…容差内：" + Math.abs(pa[i] - pb[i]));
});

test("P0-08：生产 runner——CPU 参考解喂回的模拟 GPU 全链跑通（ready→runner→消费计数），失败回退 CPU", async () => {
  const solverMod = loadSolver();
  const fake = makeFakeDevice();
  /* 模拟 GPU：读回时用同一 CPU 参考解推进 0.5s（与自检同时间步计划），真实喂回位置与速度。 */
  fake.setReadback((particles) => {
    const out = new Float32Array(particles);
    const cpu = solverMod.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: 55 });
    for (let q = 0; q < 256; q++) {
      const b = q * 16;
      cpu.setParticle(q, out[b], out[b + 1], out[b + 2], out[b + 3], out[b + 13], 0, out[b + 12] || 1);
    }
    for (let f = 0; f < 30; f++) cpu.stepFixed(1 / 60, 8);
    const pos = new Float64Array(512), vel = new Float64Array(512);
    cpu.readPositions(pos); cpu.readVelocities(vel);
    for (let q = 0; q < 256; q++) {
      out[q * 16] = pos[q * 2]; out[q * 16 + 1] = pos[q * 2 + 1];
      out[q * 16 + 2] = vel[q * 2]; out[q * 16 + 3] = vel[q * 2 + 1];
    }
    return out.buffer;
  });
  const restore = installWebgpu(fake);
  try {
    const api = loadGpu();
    const g = api.zuGpuMpmCreate({ onState: () => { } });
    assert.equal(await g.probe(), "probed");
    const result = await g.selfTest((o) => solverMod.zuMpmCreateSolver(o));
    assert.equal(result, "ready", "模拟 GPU（CPU 参考解喂回）下自检通过");
    const runner = g.createRunner({ pointCount: 256, gravity: 980, groundY: 55 });
    assert.ok(runner, "ready 状态下生产 runner 创建成功（P0-08：不再只有 probe/selfTest/dispose）");
    const init = new Float32Array(256 * 16);
    for (let q = 0; q < 256; q++) { const b = q * 16; init[b] = 20 + (q % 16) * 2.2; init[b + 1] = 20 + Math.floor(q / 16) * 2.2; init[b + 4] = 1; init[b + 7] = 1; init[b + 12] = 1; init[b + 13] = 1; }
    assert.equal(runner.upload(init), true, "upload 接受 16-float 布点");
    assert.equal(runner.upload(new Float32Array(10)), false, "尺寸不符拒绝");
    for (let f = 0; f < 6; f++) {
      runner.setBlade(40, 30, 60);
      assert.equal(runner.step(1 / 60, 4), true, "每物理步单 encoder 单 submit");
      runner.requestReadback();
    }
    await new Promise((r) => setImmediate(r));   /* 异步回读落地 */
    const st = runner.stats();
    assert.equal(st.submits, 6, "6 帧恰好 6 次 submit：" + st.submits);
    assert.equal(st.dispatches, 6 * 4 * 5, "每帧 4 子步 × 5 kernel 计数");
    assert.ok(st.readbacks >= 1, "回读完成过：" + st.readbacks);
    const latest = runner.peek();
    assert.ok(latest && latest.gen >= 1, "peek 给出最新代际");
    const consumed = runner.takeForRender();
    assert.ok(consumed && consumed.positions instanceof Float32Array, "渲染消费拿到位移缓冲");
    assert.equal(runner.stats().consumed, 1, "takeForRender 计消费（goal 16 gpuResultConsumedCount）");
    runner.dispose();
    /* 设备丢失（device-lost → fail → 非 ready）：createRunner 返回 null、集成侧静默回退 CPU。 */
    const g2 = api.zuGpuMpmCreate({ onState: () => { } });
    assert.equal(g2.createRunner({ pointCount: 64 }), null, "未 ready 时 runner 拒建");
    g.dispose(); g2.dispose();
  } finally { restore(); }
});
