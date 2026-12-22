/* SnowFX 5.0 · 19-gpu-mpm — WebGPU Compute 实验路径（goal 专项十二）。
 *
 * 定位：与 17-mpm-solver 同算法的 WGSL 镜像（P2G 原子定点累加 → 网格归一化+重力+边界 → G2P+塑性 →
 * 紧凑密度输出），以 18 的 patch 为集成位、CPU 路径为默认与回退（goal 12.2：跨后端传输若抵消计算
 * 收益，保留 GPU 实验路径、运行时选择更优后端；goal 16.3 的默认启用标准未满足前不默认开）。
 *
 * 激活协议（goal 12.1：不阻塞 mount/首帧/theme-ready）：
 *   probe()（后台异步：adapter/device/能力）→ selfTest()（256 粒子小规模 dispatch、与 CPU 参考解
 *   对照、误差超容差即拒绝）→ 可用后由 QualityController 按实测收益决定切换。
 *   审查 M7 声明：当前运行链未消费本工厂——10/18 只接 CPU solver，zuGpuMpmCreate 是独立的实验
 *   入口（真机取证脚本 snowfx5_gpu3.mjs 用），接线等 selfTest 数值对照达标后随 QualityController 一起落。
 *
 * 数值口径（与 17 逐条对应，goal 12.4 定点压缩）：
 *   质量与动量定点化 Q16.16（i32 原子加），缩放系数 65536；最坏单格聚集 4 粒 × 每粒 mass 3 →
 *   12×65536 ≈ 7.9e5 ≪ i32 上限 2.1e9，动量同理（速度 ≤2000px/s × 质量 12 × 65536 ≈ 1.6e9，安全）。
 *
 * 生命周期（goal 12.5/12.7）：device/buffer/pipeline 全复用；mapAsync 异步、在途 ≤1、代际校验、
 *   过期丢弃；device lost/编译失败/自检失败→有界回退 CPU（冷却后至多重试 2 次）。 */

var ZU_GPU_MPM_WGSL = `
struct Params {
  gridW: u32, gridH: u32, dx: f32, dt: f32,
  gravity: f32, groundRow: f32, pointCount: u32, frame: u32,
  hardening: f32, mu0: f32, lambda0: f32, thetaC: f32,
  thetaS: f32, groundFriction: f32, bladeX: f32, bladeVx: f32,
  bladeTop: f32, _pad0: f32, invDxSq4: f32, _pad1: f32
};
/* 材料点：pos.xy vel.xy F(row-major 2x2) C(2x2) Jp mass mat —— 16 floats 对齐。 */
struct Particle { pos: vec2<f32>, vel: vec2<f32>, F00: f32, F01: f32, F10: f32, F11: f32,
  C00: f32, C01: f32, C10: f32, C11: f32, Jp: f32, mass: f32, mat: f32, _p0: f32, _p1: f32, _p2: f32 };
/* 网格定点缓冲：mass/momX/momY 各 Q16.16 i32。 */
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> gridMass: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read_write> gridMomX: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> gridMomY: array<atomic<i32>>;
/* 审查渲染路 BLOCKER：densityOut（binding 5）曾有声明无写入方——auto layout 会把它从 pipeline
 * 布局剔除，setBindGroup 传第 6 项即验证错误、selfTest 必败。当前无密度可视化消费者，整链删除
 * （WGSL 声明、buffers.density、三处 bind group 条目）；将来做网格密度借读时随消费者一起回加。 */

const FIXED: f32 = 65536.0;

fn wq(d: f32) -> f32 {
  let a = abs(d);
  if (a < 0.5) { return 0.75 - a * a; }
  if (a < 1.5) { let t = 1.5 - a; return 0.5 * t * t; }
  return 0.0;
}
fn polarR(a: f32, b: f32, c: f32, d: f32) -> mat2x2<f32> {
  var r = mat2x2<f32>(a, b, c, d);
  for (var it = 0; it < 3; it++) {
    let det = r[0][0] * r[1][1] - r[0][1] * r[1][0];
    if (abs(det) < 1e-9) { return mat2x2<f32>(1.0, 0.0, 0.0, 1.0); }
    let off = r[0][0] * r[1][0] + r[1][0] * r[0][0] + r[0][1] * r[1][1] + r[1][1] * r[0][1];
    if (abs(off) < 1e-7) { break; }
    let h = 0.5;
    let t0 = r[0][0] + r[1][1] / det; let t1 = r[0][1] - r[1][0] / det;
    let t2 = r[1][0] - r[0][1] / det; let t3 = r[1][1] + r[0][0] / det;
    r = mat2x2<f32>(h * t0, h * t1, h * t2, h * t3);
  }
  let detF = r[0][0] * r[1][1] - r[0][1] * r[1][0];
  /* !(detF >= 1e-9) 同时挡 NaN（自比较 false 语义）、负值与近零——负 det 走 sqrt 会得 NaN。 */
  if (!(detF >= 1e-9)) { return mat2x2<f32>(1.0, 0.0, 0.0, 1.0); }
  let inv = 1.0 / sqrt(detF);
  return mat2x2<f32>(r[0][0] * inv, r[0][1] * inv, r[1][0] * inv, r[1][1] * inv);
}

@compute @workgroup_size(64)
fn p2g(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= P.pointCount) { return; }
  let pt = particles[i];
  let bx = pt.pos.x / P.dx; let by = pt.pos.y / P.dx;
  let base = vec2<i32>(i32(floor(bx)), i32(floor(by)));
  let fx = bx - f32(base.x); let fy = by - f32(base.y);
  /* 应力全标量展开（审查 P1-3 续：WGSL mat2x2 列主序与 CPU 行主序公式的转置错位——标量无歧义）。
   * F=[[a,b],[c,d]]（行主序 a=F00 b=F01 c=F10 d=F11），R 同布局。 */
  let aF = pt.F00; let bF = pt.F01; let cF = pt.F10; let dF = pt.F11;
  let Rv = polarR(aF, bF, cF, dF);
  /* WGSL mat2x2 列主序：m[col][row]——polarR 在列主序语义下算出正确的 R，读回时转成行主序命名。 */
  let ra = Rv[0][0]; let rb = Rv[1][0]; let rc = Rv[0][1]; let rd = Rv[1][1];
  let J = aF * dF - bF * cF;
  if (abs(J) < 1e-6) { return; }
  let lnJ = log(abs(J));
  let stiff = exp(P.hardening * log(max(pt.Jp, 1e-6)));
  let mu = P.mu0 * stiff; let lam = P.lambda0 * stiff;
  let FFt00 = aF * aF + bF * bF; let FFt01 = aF * cF + bF * dF; let FFt11 = cF * cF + dF * dF;
  let P00 = 2.0 * mu * ((aF - ra) * aF + (bF - rb) * bF) + lam * lnJ * FFt00;
  let P01 = 2.0 * mu * ((aF - ra) * cF + (bF - rb) * dF) + lam * lnJ * FFt01;
  let P10 = 2.0 * mu * ((cF - rc) * aF + (dF - rd) * bF) + lam * lnJ * FFt01;
  let P11 = 2.0 * mu * ((cF - rc) * cF + (dF - rd) * dF) + lam * lnJ * FFt11;
  let A00 = pt.mass * pt.C00 - P.dt * pt.mass * P.invDxSq4 * P00;
  let A01 = pt.mass * pt.C01 - P.dt * pt.mass * P.invDxSq4 * P01;
  let A10 = pt.mass * pt.C10 - P.dt * pt.mass * P.invDxSq4 * P10;
  let A11 = pt.mass * pt.C11 - P.dt * pt.mass * P.invDxSq4 * P11;
  for (var gy = -1; gy <= 2; gy++) {
    let dy = fy - f32(gy);
    let wy = wq(dy);
    if (wy <= 0.0) { continue; }
    for (var gx = -1; gx <= 2; gx++) {
      let dxg = fx - f32(gx);
      let wx = wq(dxg);
      if (wx <= 0.0) { continue; }
      let w = wx * wy;
      let node = vec2<i32>(base.x + gx, base.y + gy);
      if (node.x < 0 || node.y < 0 || node.x >= i32(P.gridW) || node.y >= i32(P.gridH)) { continue; }
      let idx = u32(node.y * i32(P.gridW) + node.x);
      let dpx = -dxg * P.dx; let dpy = -dy * P.dx;
      atomicAdd(&gridMass[idx], i32(w * pt.mass * FIXED));
      let mx = w * (pt.mass * pt.vel.x + A00 * dpx + A01 * dpy);
      let my = w * (pt.mass * pt.vel.y + A10 * dpx + A11 * dpy);
      atomicAdd(&gridMomX[idx], i32(clamp(mx, -3.0e4, 3.0e4) * FIXED));
      atomicAdd(&gridMomY[idx], i32(clamp(my, -3.0e4, 3.0e4) * FIXED));
    }
  }
}

@compute @workgroup_size(64)
fn gridStep(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= P.gridW * P.gridH) { return; }
  let m = f32(atomicLoad(&gridMass[idx])) / FIXED;
  if (m < 1e-9) { atomicStore(&gridMomX[idx], 0); atomicStore(&gridMomY[idx], 0); return; }
  var vx = f32(atomicLoad(&gridMomX[idx])) / FIXED / m;
  var vy = f32(atomicLoad(&gridMomY[idx])) / FIXED / m;
  vy += P.gravity * P.dt;
  let cx = i32(idx % P.gridW); let cy = i32(idx / P.gridW);
  if (cx <= 1 || cx >= i32(P.gridW) - 2) { vx = 0.0; }
  if (cy <= 1) { vy = max(vy, 0.0); }
  let gxPx = f32(cx) * P.dx;
  if ((P.bladeVx > 0.0 && gxPx < P.bladeX && P.bladeX - gxPx <= 2.5 * P.dx) ||
      (P.bladeVx < 0.0 && gxPx > P.bladeX && gxPx - P.bladeX <= 2.5 * P.dx)) {
    if (f32(cy) * P.dx >= P.bladeTop) { vx = P.bladeVx; vy = min(vy * 0.2, 0.0); }
  }
  if (f32(cy) >= P.groundRow - 1.0) { vy = min(vy, 0.0); vx *= 1.0 - P.groundFriction; }
  atomicStore(&gridMomX[idx], i32(vx * m * FIXED));
  atomicStore(&gridMomY[idx], i32(vy * m * FIXED));
}

@compute @workgroup_size(64)
fn g2p(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= P.pointCount) { return; }
  var pt = particles[i];
  let bx = pt.pos.x / P.dx; let by = pt.pos.y / P.dx;
  let base = vec2<i32>(i32(floor(bx)), i32(floor(by)));
  let fx = bx - f32(base.x); let fy = by - f32(base.y);
  var nvx = 0.0; var nvy = 0.0;
  var c00 = 0.0; var c01 = 0.0; var c10 = 0.0; var c11 = 0.0;
  for (var gy = -1; gy <= 2; gy++) {
    let dy = fy - f32(gy);
    let wy = wq(dy);
    if (wy <= 0.0) { continue; }
    for (var gx = -1; gx <= 2; gx++) {
      let dxg = fx - f32(gx);
      let wx = wq(dxg);
      if (wx <= 0.0) { continue; }
      let node = vec2<i32>(base.x + gx, base.y + gy);
      if (node.x < 0 || node.y < 0 || node.x >= i32(P.gridW) || node.y >= i32(P.gridH)) { continue; }
      let idx = u32(node.y * i32(P.gridW) + node.x);
      let w = wx * wy;
      let m = f32(atomicLoad(&gridMass[idx])) / FIXED;
      if (m < 1e-9) { continue; }
      let gvx = f32(atomicLoad(&gridMomX[idx])) / FIXED / m;
      let gvy = f32(atomicLoad(&gridMomY[idx])) / FIXED / m;
      nvx += w * gvx; nvy += w * gvy;
      let dpx = -dxg * P.dx; let dpy = -dy * P.dx;
      c00 += w * gvx * dpx; c01 += w * gvx * dpy;
      c10 += w * gvy * dpx; c11 += w * gvy * dpy;
    }
  }
  let inv4 = P.invDxSq4;
  c00 *= inv4; c01 *= inv4; c10 *= inv4; c11 *= inv4;
  let cNorm = sqrt(c00*c00 + c01*c01 + c10*c10 + c11*c11);
  let cCap = 0.9 / P.dt;
  if (cNorm > cCap) { let sc = cCap / cNorm; c00 *= sc; c01 *= sc; c10 *= sc; c11 *= sc; }
  pt.vel = vec2<f32>(nvx, nvy);
  pt.C00 = c00; pt.C01 = c01; pt.C10 = c10; pt.C11 = c11;
  pt.pos += pt.vel * P.dt;
  let g = mat2x2<f32>(1.0 + P.dt*c00, P.dt*c01, P.dt*c10, 1.0 + P.dt*c11);
  let F = mat2x2<f32>(pt.F00, pt.F01, pt.F10, pt.F11);
  var nF = g * F;
  var detT = nF[0][0]*nF[1][1] - nF[0][1]*nF[1][0];
  if (!(detT == detT) || abs(detT) < 1e-6) {   /* WGSL 无 isFinite：NaN 自不等 */
    pt.vel = vec2<f32>(0.0, 0.0); pt.F00 = 1.0; pt.F01 = 0.0; pt.F10 = 0.0; pt.F11 = 1.0;
    pt.C00 = 0.0; pt.C01 = 0.0; pt.C10 = 0.0; pt.C11 = 0.0; pt.Jp = 1.0;
    particles[i] = pt; return;
  }
  let jpTrial = max(pt.Jp * detT, 1e-9);
  var lnJp = log(jpTrial);
  if (lnJp < -P.thetaC) { lnJp = -P.thetaC; }
  else if (lnJp > P.thetaS) { lnJp = P.thetaS; }
  let jpNew = exp(lnJp);
  if (abs(jpNew - jpTrial) > 1e-9) {
    let s0 = sqrt(jpNew / jpTrial);
    nF = nF * s0;
  }
  pt.Jp = jpNew;
  pt.F00 = nF[0][0]; pt.F01 = nF[0][1]; pt.F10 = nF[1][0]; pt.F11 = nF[1][1];
  particles[i] = pt;
}
`;

/* 工厂：隔离世界内构造。全部异步入口；构造本身零副作用。 */
function zuGpuMpmCreate(opts) {
  if (!opts || typeof opts.onState !== "function") throw new TypeError("invalid gpu mpm options");
  var state = "idle", device = null, failCount = 0, lastError = null, gen = 0;
  var MAX_FAIL = 2;
  var resources = null;

  function report(s, detail) { state = s; lastError = detail || null; opts.onState(s, detail); }

  /* 能力探测（goal 12.1：后台异步，绝不阻塞 mount）；failed 且重试计满后不再自动探测。 */
  function probe() {
    if (state !== "idle" && !(state === "failed" && failCount < MAX_FAIL)) return Promise.resolve(state);
    report("probing");
    return new Promise(function (resolve) {
      if (typeof navigator === "undefined" || !navigator.gpu) { fail("no-webgpu"); return resolve("failed"); }
      navigator.gpu.requestAdapter().then(function (adapter) {
        if (!adapter) { fail("adapter-rejected"); return resolve("failed"); }
        return adapter.requestDevice().then(function (dev) {
          device = dev;
          dev.lost.then(function () { fail("device-lost"); });
          report("probed", { features: Array.from(dev.features).slice(0, 8), limits: { maxComputeWorkgroupSizeX: dev.limits.maxComputeWorkgroupSizeX } });
          resolve("probed");
        });
      }).catch(function (e) { fail("device-error: " + e); resolve("failed"); });
    });
  }

  function fail(reason) {
    failCount++;
    device = null; resources = null;
    report(failCount >= MAX_FAIL ? "failed" : "idle", reason);   /* 有界重试：失败两次不再自动探测 */
  }

  /* 管线与缓冲（首次 selfTest 时惰性建）。 */
  function buildResources(pointCount) {
    var d = device;
    var module = d.createShaderModule({ code: ZU_GPU_MPM_WGSL });
    function pipe(entry) { return d.createComputePipeline({ layout: "auto", compute: { module: module, entryPoint: entry } }); }
    var particleBytes = pointCount * 64;
    var gridN = 48 * 24;
    var buffers = {
      params: d.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      particles: d.createBuffer({ size: particleBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }),
      gridMass: d.createBuffer({ size: gridN * 4, usage: GPUBufferUsage.STORAGE }),
      gridMomX: d.createBuffer({ size: gridN * 4, usage: GPUBufferUsage.STORAGE }),
      gridMomY: d.createBuffer({ size: gridN * 4, usage: GPUBufferUsage.STORAGE }),
      readback: d.createBuffer({ size: particleBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    };
    resources = { module: module, pointCount: pointCount, buffers: buffers,
      pipelines: { p2g: pipe("p2g"), gridStep: pipe("gridStep"), g2p: pipe("g2p") }, inFlight: false };
    return resources;
  }

  /* 小规模自检（goal 12.8）：真实 dispatch、输出随输入变化、与 CPU 参考解（17）对照误差在容差内。 */
  function selfTest(cpuSolver) {
    if (state !== "probed" || !device) return Promise.reject(new Error("not probed"));
    report("selftest");
    return new Promise(function (resolve, reject) {
      try {
        var r = buildResources(256);
        var d = device;
        /* 初始材料点：与 CPU 相同的块状雪（确定性）。Particle 布局：pos0-1 vel2-3 F4-7 C8-11 Jp12 mass13。 */
        var init = new Float32Array(256 * 16);
        var k = 0;
        for (var py = 0; py < 16; py++) for (var px = 0; px < 16; px++, k++) {
          var o = k * 16;
          init[o] = 20 + px * 2.2; init[o + 1] = 20 + py * 2.2;
          init[o + 4] = 1; init[o + 7] = 1;   /* F = I */
          init[o + 12] = 1; init[o + 13] = 1;   /* Jp=1 mass=1 */
        }
        d.queue.writeBuffer(r.buffers.particles, 0, init);
        for (var f = 0; f < 30 * 8; f++) {   /* 与 CPU 参考解同子步（每帧 8 子步、dt=1/480） */
          var params = new ArrayBuffer(80);
          var u32 = new Uint32Array(params), f32 = new Float32Array(params);
          u32[0] = 48; u32[1] = 24; f32[2] = 2.5; f32[3] = 1 / 480;
          f32[4] = 980; f32[5] = 22; u32[6] = 256; u32[7] = f;
          f32[8] = 12; f32[9] = 37500; f32[10] = 25000; f32[11] = 0.03;   /* λ0=25000 对齐 17 matId 0（E0=90000/ν=0.2 的 Lame λ）；78125 是审查定案的错误值 */
          f32[12] = 0.009; f32[13] = 0.35; f32[14] = 1e9; f32[15] = 0;
          f32[16] = 0; f32[18] = 4 / 6.25;
          d.queue.writeBuffer(r.buffers.params, 0, params);
          var enc = d.createCommandEncoder();
          var pass = enc.beginComputePass();
          pass.setPipeline(r.pipelines.p2g);
          pass.setBindGroup(0, d.createBindGroup({ layout: r.pipelines.p2g.getBindGroupLayout(0), entries: [
            { binding: 0, resource: { buffer: r.buffers.params } }, { binding: 1, resource: { buffer: r.buffers.particles } },
            { binding: 2, resource: { buffer: r.buffers.gridMass } }, { binding: 3, resource: { buffer: r.buffers.gridMomX } },
            { binding: 4, resource: { buffer: r.buffers.gridMomY } }] }));
          pass.dispatchWorkgroups(Math.ceil(256 / 64));
          pass.setPipeline(r.pipelines.gridStep);
          pass.setBindGroup(0, d.createBindGroup({ layout: r.pipelines.gridStep.getBindGroupLayout(0), entries: [
            { binding: 0, resource: { buffer: r.buffers.params } }, { binding: 1, resource: { buffer: r.buffers.particles } },
            { binding: 2, resource: { buffer: r.buffers.gridMass } }, { binding: 3, resource: { buffer: r.buffers.gridMomX } },
            { binding: 4, resource: { buffer: r.buffers.gridMomY } }] }));
          pass.dispatchWorkgroups(Math.ceil(48 * 24 / 64));
          pass.setPipeline(r.pipelines.g2p);
          pass.setBindGroup(0, d.createBindGroup({ layout: r.pipelines.g2p.getBindGroupLayout(0), entries: [
            { binding: 0, resource: { buffer: r.buffers.params } }, { binding: 1, resource: { buffer: r.buffers.particles } },
            { binding: 2, resource: { buffer: r.buffers.gridMass } }, { binding: 3, resource: { buffer: r.buffers.gridMomX } },
            { binding: 4, resource: { buffer: r.buffers.gridMomY } }] }));
          pass.dispatchWorkgroups(Math.ceil(256 / 64));
          pass.end();
          d.queue.submit([enc.finish()]);
        }
        var enc2 = d.createCommandEncoder();
        enc2.copyBufferToBuffer(r.buffers.particles, 0, r.buffers.readback, 0, 256 * 16 * 4);
        d.queue.submit([enc2.finish()]);
        /* WGSL 编译错误是静默的（dispatch 变空转）——自检前显式查编译信息（goal 12.8：不得只看 enabled）。 */
        r.module.getCompilationInfo().then(function (info) {
          var errs = (info.messages || []).filter(function (m) { return m.type === "error"; });
          if (errs.length) { fail("wgsl: " + errs[0].message + " @" + errs[0].lineNum); return reject(new Error("wgsl compile")); }
        }).catch(function () { /* 编译信息通道不可用不阻断（dispatch 行为仍是最终判据） */ });
        r.buffers.readback.mapAsync(GPUMapMode.READ).then(function () {
          var out = new Float32Array(r.buffers.readback.getMappedRange().slice(0));
          r.buffers.readback.unmap();
          /* 对照 CPU 参考解（同初始条件、同帧数）。 */
          var ok = false, maxVel = 0;
          if (typeof zuMpmCreateSolver === "function") {
            var cpu = zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: 55 });
            for (var py2 = 0; py2 < 16; py2++) for (var px2 = 0; px2 < 16; px2++) cpu.setParticle(py2 * 16 + px2, 20 + px2 * 2.2, 20 + py2 * 2.2, 0, 0, 1, 0, 1);
            for (var f2 = 0; f2 < 30; f2++) cpu.step(1 / 60, 8);
            var cv = new Float64Array(512);
            cpu.readVelocities(cv);
            maxVel = 0;
            for (var q = 0; q < 256; q++) {
              var dvx = out[q * 16 + 2] - cv[q * 2], dvy = out[q * 16 + 3] - cv[q * 2 + 1];
              var dv = Math.sqrt(dvx * dvx + dvy * dvy);
              if (dv > maxVel) maxVel = dv;
            }
            ok = maxVel < 60;   /* 容差：30 帧自由沉降的离散差（定点化+子步策略差） */
          }
          report(ok ? "ready" : "selftest-failed", { maxVelDiff: maxVel });
          resolve(ok ? "ready" : "selftest-failed");
        }).catch(function (e) { fail("mapAsync: " + e); reject(e); });
      } catch (e) { fail("build: " + e); reject(e); }
    });
  }

  function dispose() {
    if (resources && device) { Object.keys(resources.buffers).forEach(function (key) { try { resources.buffers[key].destroy(); } catch (e) { } }); }
    if (device) { try { device.destroy(); } catch (e) { } }
    device = null; resources = null;
    report("idle");
  }

  return {
    probe: probe, selfTest: selfTest, dispose: dispose,
    get state() { return state; },
    get lastError() { return lastError; },
    get failCount() { return failCount; }
  };
}
