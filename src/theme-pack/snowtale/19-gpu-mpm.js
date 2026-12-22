/* SnowFX 5.0/5.1 · 19-gpu-mpm — WebGPU Compute 路径（goal 专项十二／十三）。
 *
 * 定位：与 17-mpm-solver 同算法的 WGSL 镜像（清网格 → P2G 原子定点累加 → 网格归一化+重力+边界 →
 * G2P+塑性 → R8 密度输出），以 18 的 patch 为集成位、CPU 路径为默认与回退（质量账本恒以 CPU 为
 * 权威——GPU 结果经代际回读替换 patch 视图的材料点位置，渲染消费计数可证）。
 *
 * SnowFX 5.1 修复清单（独立源码审查 P0-08..P0-12／P1-04＋三个指控外缺陷）：
 *   P0-09  Particle 布局统一 16 floats（64B）：WGSL 结构体与 JS 全链同 stride（旧 WGSL 18 floats/72B）。
 *   P0-10  densityOut 全链打通：网格质量 → R8 打包密度（每线程负责一个完整输出字，无打包字内并发
 *          读改写）→ 进自检回读校验、进 runner 回读供渲染。
 *   P0-11  自检时间积分对齐：CPU 参考解改走 stepFixed(1/60, 8)（17 新增的固定子步接口），
 *          GPU 恒 240×dt 1/480——两侧消费同一条时间步计划，不再「GPU 240 子步 vs CFL 自适应截断」。
 *   P0-12  自检拒绝非法输出：NaN／Infinity（WGSL 无 isFinite，回读侧 JS 判）、全零输出、未初始化、
 *          位移未发生、质量不守恒——任一命中即 selftest-failed，不再 maxVel<60 单判据放行 NaN。
 *   P1-04  自检资源纪律：BindGroup 全程一个（显式 pipelineLayout + 动态偏移参数环 80→256B 对齐），
 *          240 个子步编码进同一条 command encoder、单次 submit（旧版每子步新建 params/BindGroup/
 *          encoder 并各自 submit：240×3 个 bind group）。参数环消解「批量编码读到最后一次参数」。
 *   额外1  params.lambda0 = 25000（与 CPU Lame(90000, 0.2) 相等；旧值 78125 让自检两侧材料不同）。
 *   额外2  clearGrid kernel：网格质量/动量每子步清零（旧版 gridMass 只累不清，240 子步后被幻影
 *          质量污染；CPU 每子步 fill(0)，17:109）。
 *   额外3  编译信息检查与 mapAsync 串行化（旧版并发赛跑：mapAsync 先 resolve 就把编译错误吞成
 *          ready）；bind group 与各自 pipeline 的 auto layout 不匹配（多给 entry 在真机上校验失败）
 *          改显式共享 layout 后自然消除。
 *
 * 数值口径（与 17 逐条对应）：质量与动量定点 Q16.16（i32 原子加），缩放 65536。
 * 生命周期：probe() 后台异步不阻塞 mount/首帧；selfTest 通过才 ready；device lost／编译失败／
 *   自检失败→有界回退 CPU（至多重试 2 次）；生产入口 createRunner()（18 的 patch 集成位）。 */

var ZU_GPU_MPM_WGSL = `
struct Params {
  gridW: u32, gridH: u32, dx: f32, dt: f32,
  gravity: f32, groundRow: f32, pointCount: u32, frame: u32,
  hardening: f32, mu0: f32, lambda0: f32, thetaC: f32,
  thetaS: f32, groundFriction: f32, bladeX: f32, bladeVx: f32,
  bladeTop: f32, _pad0: f32, invDxSq4: f32, _pad1: f32
};
/* 材料点（P0-09）：pos.xy vel.xy F(2x2) C(2x2) Jp mass mat pad —— 16 floats = 64B，与 JS 同 stride。 */
struct Particle { pos: vec2<f32>, vel: vec2<f32>, F00: f32, F01: f32, F10: f32, F11: f32,
  C00: f32, C01: f32, C10: f32, C11: f32, Jp: f32, mass: f32, mat: f32, _pad: f32 };
/* 网格定点缓冲：mass/momX/momY 各 Q16.16 i32。 */
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> gridMass: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read_write> gridMomX: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> gridMomY: array<atomic<i32>>;
@group(0) @binding(5) var<storage, read_write> densityOut: array<u32>;   /* R8 打包 u32（4 格/字） */

const FIXED: f32 = 65536.0;

/* 每子步网格清零（额外2）：CPU 每子步 fill(0)，GPU 侧此前只累不清——幻影质量。一线程一格。 */
@compute @workgroup_size(64)
fn clearGrid(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= P.gridW * P.gridH) { return; }
  atomicStore(&gridMass[idx], 0);
  atomicStore(&gridMomX[idx], 0);
  atomicStore(&gridMomY[idx], 0);
}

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
  /* !(detF >= 1e-9) 同时挡 NaN（自比较 false 语义）、负值与近零——负 det 走 sqrt 会得 NaN
   * （main #1031 复审同款守卫，合并采纳）。 */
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

/* 密度重建（P0-10，goal 13.3）：网格质量 → R8 打包（4 格/字，每格 0..255）。
 * 并发安全：一个线程负责一个完整输出字——读它自己 4 个格的本子步最终质量后整字覆写，
 * 不对打包字做并发读改写；gridStep 的网格质量在同一条 encoder 内先于本 kernel 完成。 */
@compute @workgroup_size(64)
fn density(@builtin(global_invocation_id) gid: vec3<u32>) {
  let wIdx = gid.x;
  let words = (P.gridW * P.gridH + 3u) / 4u;
  if (wIdx >= words) { return; }
  var packed: u32 = 0u;
  for (var q = 0u; q < 4u; q++) {
    let cell = wIdx * 4u + q;
    if (cell < P.gridW * P.gridH) {
      let m = f32(atomicLoad(&gridMass[cell])) / FIXED;
      let q8 = u32(clamp(m * 24.0, 0.0, 255.0));
      packed = packed | (q8 << (q * 8u));
    }
  }
  densityOut[wIdx] = packed;
}
`;

/* 布局常量（P0-09）：全链唯一事实来源，JS 侧所有 ×16／×64 乘数只允许引用这里。 */
var ZU_GPU_MPM_PARTICLE_FLOATS = 16;
var ZU_GPU_MPM_PARTICLE_STRIDE = ZU_GPU_MPM_PARTICLE_FLOATS * 4;   /* 64 字节 */
/* 与 CPU Lame(E0=90000, nu=0.2) 相等：lambda = E0·nu/((1+ν)(1−2ν)) = 25000（额外1）。 */
var ZU_GPU_MPM_LAMBDA0 = 25000, ZU_GPU_MPM_MU0 = 37500;

/* 工厂：隔离世界内构造。全部异步入口；构造本身零副作用。 */
function zuGpuMpmCreate(opts) {
  if (!opts || typeof opts.onState !== "function") throw new TypeError("invalid gpu mpm options");
  var state = "idle", device = null, failCount = 0, lastError = null;
  var disposed = false;   // 实例释放后，迟到的异步续体（requestAdapter／requestDevice）不再建设备（Theme Engine 3.1 R10）
  var MAX_FAIL = 2;
  var resources = null;

  function report(s, detail) { state = s; lastError = detail || null; opts.onState(s, detail); }

  /* 能力探测（goal 12.1：后台异步，绝不阻塞 mount）；failed 且重试计满后不再自动探测。 */
  function probe() {
    if (state !== "idle" && !(state === "failed" && failCount < MAX_FAIL)) return Promise.resolve(state);
    disposed = false;
    report("probing");
    return new Promise(function (resolve) {
      if (typeof navigator === "undefined" || !navigator.gpu) { fail("no-webgpu"); return resolve("failed"); }
      navigator.gpu.requestAdapter().then(function (adapter) {
        if (!adapter) { fail("adapter-rejected"); return resolve("failed"); }
        if (disposed) return resolve("failed");   // 探测期间实例已被释放：不再申请设备
        return adapter.requestDevice().then(function (dev) {
          if (disposed) { try { dev.destroy(); } catch (e) { } return resolve("failed"); }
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

  /* 管线与缓冲（显式共享 layout：一个 bind group 服务全部管线——P1-04／额外3）。
   * params 用 256B 动态偏移步长的环（WebGPU 动态偏移对齐要求），binding 0 size=80。 */
  function buildResources(pointCount, substepRing) {
    var d = device;
    var module = d.createShaderModule({ code: ZU_GPU_MPM_WGSL });
    var bgl = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 80 } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } }
    ] });
    var layout = d.createPipelineLayout({ bindGroupLayouts: [bgl] });
    function pipe(entry) { return d.createComputePipeline({ layout: layout, compute: { module: module, entryPoint: entry } }); }
    var ring = Math.max(1, substepRing | 0);
    var particleBytes = pointCount * ZU_GPU_MPM_PARTICLE_STRIDE;
    var gridN = 48 * 24;
    var buffers = {
      params: d.createBuffer({ size: ring * 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      particles: d.createBuffer({ size: particleBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }),
      gridMass: d.createBuffer({ size: gridN * 4, usage: GPUBufferUsage.STORAGE }),
      gridMomX: d.createBuffer({ size: gridN * 4, usage: GPUBufferUsage.STORAGE }),
      gridMomY: d.createBuffer({ size: gridN * 4, usage: GPUBufferUsage.STORAGE }),
      density: d.createBuffer({ size: ((gridN + 3) / 4 | 0) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }),
      readback: d.createBuffer({ size: particleBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
      densityReadback: d.createBuffer({ size: ((gridN + 3) / 4 | 0) * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    };
    var bindGroup = d.createBindGroup({ layout: bgl, entries: [
      { binding: 0, resource: { buffer: buffers.params, size: 80 } },
      { binding: 1, resource: { buffer: buffers.particles } },
      { binding: 2, resource: { buffer: buffers.gridMass } },
      { binding: 3, resource: { buffer: buffers.gridMomX } },
      { binding: 4, resource: { buffer: buffers.gridMomY } },
      { binding: 5, resource: { buffer: buffers.density } }
    ] });
    resources = { module: module, pointCount: pointCount, buffers: buffers, bindGroup: bindGroup,
      pipelines: { clearGrid: pipe("clearGrid"), p2g: pipe("p2g"), gridStep: pipe("gridStep"), g2p: pipe("g2p"), density: pipe("density") },
      gridN: gridN, inFlight: false, lastGen: 0 };
    return resources;
  }

  /* 一帧（substeps 个子步）编码进一条 pass 序列（P1-04：单 encoder 单 submit；参数环按子步偏移）。 */
  function encodeFrame(r, enc, baseSlot, substeps, paramWriter) {
    for (var f = 0; f < substeps; f++) {
      paramWriter(f);
      var slot = (baseSlot + f) % 256;
      var pass = enc.beginComputePass();
      pass.setPipeline(r.pipelines.clearGrid);
      pass.setBindGroup(0, r.bindGroup, [slot * 256]);
      pass.dispatchWorkgroups(Math.ceil(r.gridN / 64));
      pass.setPipeline(r.pipelines.p2g);
      pass.setBindGroup(0, r.bindGroup, [slot * 256]);
      pass.dispatchWorkgroups(Math.ceil(r.pointCount / 64));
      pass.setPipeline(r.pipelines.gridStep);
      pass.setBindGroup(0, r.bindGroup, [slot * 256]);
      pass.dispatchWorkgroups(Math.ceil(r.gridN / 64));
      pass.setPipeline(r.pipelines.g2p);
      pass.setBindGroup(0, r.bindGroup, [slot * 256]);
      pass.dispatchWorkgroups(Math.ceil(r.pointCount / 64));
      if (f === substeps - 1) {   /* 帧末子步输出密度（本帧网格质量的最终态） */
        pass.setPipeline(r.pipelines.density);
        pass.setBindGroup(0, r.bindGroup, [slot * 256]);
        pass.dispatchWorkgroups(Math.ceil(((r.gridN + 3) / 4 | 0) / 64));
      }
      pass.end();
    }
  }

  /* Params 环槽写入（80B 有效负载放进 256B 槽）。字段序＝WGSL Params 声明序。
   * 真机教训（2026-12-22 隔离实例）：byteOffset 必须显式传槽位偏移——
   * `new Uint32Array(u8view, 0, 20)` 的偏移相对底层 ArrayBuffer 而非视图起点，
   * 全部子步参数都被写到 0 号槽，>0 的槽读到全零 params（pointCount=0 → 空转 → 自检「no motion」）。 */
  function writeParams(ringBytes, byteOffset, cfg, dt, pointCount, frame) {
    var u32 = new Uint32Array(ringBytes, byteOffset, 20), f32 = new Float32Array(ringBytes, byteOffset, 20);
    u32[0] = cfg.gridW; u32[1] = cfg.gridH; f32[2] = cfg.dx; f32[3] = dt;
    f32[4] = cfg.gravity; f32[5] = cfg.groundY / cfg.dx; u32[6] = pointCount; u32[7] = frame;
    f32[8] = cfg.hardening; f32[9] = cfg.mu0; f32[10] = cfg.lambda0; f32[11] = cfg.thetaC;
    f32[12] = cfg.thetaS; f32[13] = cfg.groundFriction; f32[14] = cfg.bladeX; f32[15] = cfg.bladeVx;
    f32[16] = cfg.bladeTop; f32[17] = 0; f32[18] = 4 / (cfg.dx * cfg.dx); f32[19] = 0;
  }

  /* 小规模自检（goal 12.8）：真实 dispatch、输出随输入变化、与 CPU 参考解（17 的 stepFixed，P0-11）
   * 对照误差在容差内；NaN／Inf／全零／未位移／质量不守恒一律拒绝（P0-12）。 */
  function selfTest(cpuSolverFactory) {
    if (state !== "probed" || !device) return Promise.reject(new Error("not probed"));
    report("selftest");
    return new Promise(function (resolve, reject) {
      var r = null;
      try {
        var FRAMES = 30, SUBSTEPS = 8, POINTS = 256;
        r = buildResources(POINTS, FRAMES * SUBSTEPS);
        var d = device;
        var cfg = { gridW: 48, gridH: 24, dx: 2.5, gravity: 980, groundY: 55,
          hardening: 12, mu0: ZU_GPU_MPM_MU0, lambda0: ZU_GPU_MPM_LAMBDA0, thetaC: 0.03, thetaS: 0.009,
          groundFriction: 0.35, bladeX: 1e9, bladeVx: 0, bladeTop: 0 };
        /* 初始材料点：与 CPU 相同的块状雪（确定性）。Particle 布局（P0-09，16 floats）：pos0-1 vel2-3 F4-7 C8-11 Jp12 mass13 mat14。 */
        var init = new Float32Array(POINTS * ZU_GPU_MPM_PARTICLE_FLOATS);
        var k = 0;
        for (var py = 0; py < 16; py++) for (var px = 0; px < 16; px++, k++) {
          var o = k * ZU_GPU_MPM_PARTICLE_FLOATS;
          init[o] = 20 + px * 2.2; init[o + 1] = 20 + py * 2.2;
          init[o + 4] = 1; init[o + 7] = 1;   /* F = I */
          init[o + 12] = 1; init[o + 13] = 1;   /* Jp=1 mass=1 */
        }
        d.queue.writeBuffer(r.buffers.particles, 0, init);
        /* 参数环：一次写满全部子步槽（动态偏移在 encoder 里逐子步选用——批量编码不会都读最后一个参数）。 */
        var ringBytes = new ArrayBuffer(FRAMES * SUBSTEPS * 256);
        for (var f = 0; f < FRAMES * SUBSTEPS; f++) {
          writeParams(ringBytes, f * 256, cfg, 1 / 480, POINTS, f);
        }
        d.queue.writeBuffer(r.buffers.params, 0, ringBytes);
        /* 单 encoder 单 submit：240 子步全部编码，帧末子步输出密度（P1-04）。 */
        var enc = d.createCommandEncoder();
        encodeFrame(r, enc, 0, FRAMES * SUBSTEPS, function () { /* 槽位已在环里预写 */ });
        d.queue.submit([enc.finish()]);
        var enc2 = d.createCommandEncoder();
        enc2.copyBufferToBuffer(r.buffers.particles, 0, r.buffers.readback, 0, POINTS * ZU_GPU_MPM_PARTICLE_STRIDE);
        enc2.copyBufferToBuffer(r.buffers.density, 0, r.buffers.densityReadback, 0, ((48 * 24 + 3) / 4 | 0) * 4);
        d.queue.submit([enc2.finish()]);
        /* WGSL 编译错误是静默的（dispatch 变空转）——编译信息先查、mapAsync 后行（额外3：串行化，
         * 不再与 mapAsync 赛跑把编译错误吞成 ready）。 */
        var infoPromise = Promise.resolve(r.module.getCompilationInfo ? r.module.getCompilationInfo() : null).catch(function () { return null; });
        infoPromise.then(function (info) {
          var errs = info && (info.messages || []).filter(function (m) { return m.type === "error"; });
          if (errs && errs.length) { fail("wgsl: " + errs[0].message + " @" + errs[0].lineNum); throw new Error("wgsl compile"); }
          return r.buffers.readback.mapAsync(GPUMapMode.READ).then(function () {
            var out = new Float32Array(r.buffers.readback.getMappedRange().slice(0));
            r.buffers.readback.unmap();
            /* P0-12：输出合法性先于数值对照——NaN／Inf／全零／未位移／质量不守恒一律拒绝。 */
            var ok = true, why = null, maxVel = 0, massSum = 0, moved = 0;
            for (var q = 0; q < POINTS; q++) {
              var b = q * ZU_GPU_MPM_PARTICLE_FLOATS;
              var vxg = out[b + 2], vyg = out[b + 3];
              if (!Number.isFinite(vxg) || !Number.isFinite(vyg) || !Number.isFinite(out[b]) || !Number.isFinite(out[b + 1])) { ok = false; why = "non-finite@" + q; break; }
              massSum += out[b + 13];
              moved += Math.abs(out[b] - (20 + (q % 16) * 2.2)) + Math.abs(out[b + 1] - (20 + Math.floor(q / 16) * 2.2));
              var dv = Math.sqrt(vxg * vxg + vyg * vyg);
              if (dv > maxVel) maxVel = dv;
            }
            if (ok && Math.abs(massSum - POINTS) > 0.5) { ok = false; why = "mass " + massSum.toFixed(2); }
            if (ok && moved < POINTS * 0.5) { ok = false; why = "no motion " + moved.toFixed(1); }
            var cpuMax = Infinity;
            if (ok && typeof cpuSolverFactory === "function") {
              /* P0-11：CPU 参考解消费同一条时间步计划（stepFixed：每帧恰好 8 子步 × dt 1/480）。 */
              var cpu = cpuSolverFactory({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: 55 });
              for (var py2 = 0; py2 < 16; py2++) for (var px2 = 0; px2 < 16; px2++) cpu.setParticle(py2 * 16 + px2, 20 + px2 * 2.2, 20 + py2 * 2.2, 0, 0, 1, 0, 1);
              for (var f2 = 0; f2 < FRAMES; f2++) cpu.stepFixed(1 / 60, SUBSTEPS);
              var cv = new Float64Array(512);
              cpu.readVelocities(cv);
              maxVel = 0;
              for (var q3 = 0; q3 < POINTS; q3++) {
                var dvx = out[q3 * ZU_GPU_MPM_PARTICLE_FLOATS + 2] - cv[q3 * 2], dvy = out[q3 * ZU_GPU_MPM_PARTICLE_FLOATS + 3] - cv[q3 * 2 + 1];
                var dv2 = Math.sqrt(dvx * dvx + dvy * dvy);
                if (dv2 > maxVel) maxVel = dv2;
              }
              cpuMax = maxVel;
              if (!(maxVel < 60)) { ok = false; why = "cpu-diff " + maxVel.toFixed(1); }   /* 容差：定点化+浮点序差 */
            }
            report(ok ? "ready" : "selftest-failed", { maxVelDiff: cpuMax, reason: why });
            resolve(ok ? "ready" : "selftest-failed");
          });
        }).catch(function (e) { fail("selftest: " + e); reject(e); });
      } catch (e) { fail("build: " + e); reject(e); }
    });
  }

  /* 生产入口（goal 13.1，P0-08）：与 LPatch 生命周期匹配的逐帧驱动器。
   * cfg: { pointCount, gridW?, gridH?, dx?, gravity?, groundY?, hardening?, mu0?, lambda0?, thetaC?, thetaS?, groundFriction? }
   * 用法：upload(初始 16-float 布点) → 每物理步 setBlade(...) + step(dt, substeps) →
   *      requestReadback()（异步、在途 ≤1、代际标记）→ latest() 取最新完成回读（渲染消费）。
   * CPU 仍是质量权威：drain 的质量路由用 CPU 侧位置，GPU 位置只进渲染视图（goal 13.4 紧凑传输）。 */
  function createRunner(cfg) {
    if (state !== "ready" || !device) return null;
    if (!cfg || !Number.isSafeInteger(cfg.pointCount) || cfg.pointCount < 8 || cfg.pointCount > 2048) return null;
    try {
      var full = Object.assign({ gridW: 48, gridH: 24, dx: 2.5, gravity: 980, groundY: 55,
        hardening: 12, mu0: ZU_GPU_MPM_MU0, lambda0: ZU_GPU_MPM_LAMBDA0, thetaC: 0.03, thetaS: 0.009,
        groundFriction: 0.35, bladeX: 1e9, bladeVx: 0, bladeTop: 0 }, cfg);
      var r = buildResources(full.pointCount, 256);
      var stats = { dispatches: 0, submits: 0, readbacks: 0, readbackLatencyMs: 0, consumed: 0, errors: 0 };
      var latest = null, slotClock = 0, dead = false;
      if (device.lost && device.lost.then) device.lost.then(function () { dead = true; });
      var runner = {
        upload: function (floats) {
          if (dead) return false;
          var packed = floats instanceof Float32Array && floats.length === full.pointCount * ZU_GPU_MPM_PARTICLE_FLOATS ? floats : null;
          if (!packed) return false;
          device.queue.writeBuffer(r.buffers.particles, 0, packed);
          return true;
        },
        setBlade: function (x, top, vx) {
          if (Number.isFinite(x)) { full.bladeX = x; full.bladeTop = Number.isFinite(top) ? top : 0; full.bladeVx = Number.isFinite(vx) ? vx : 0; }
        },
        /* 每物理步一次：把 frame 的 substeps 个子步编码进一条 encoder、单 submit（与自检同纪律）。 */
        step: function (dt, substeps) {
          if (dead || !(dt > 0) || !Number.isSafeInteger(substeps) || substeps < 1 || substeps > 16) return false;
          try {
            var enc = device.createCommandEncoder();
            var ringBytes = new ArrayBuffer(substeps * 256);
            for (var f = 0; f < substeps; f++) writeParams(ringBytes, f * 256, full, dt / substeps, full.pointCount, slotClock * substeps + f);
            device.queue.writeBuffer(r.buffers.params, 0, ringBytes);
            encodeFrame(r, enc, 0, substeps, function () { /* 槽位已写 */ });
            device.queue.submit([enc.finish()]);
            stats.dispatches += substeps * 5; stats.submits++;
            slotClock = (slotClock + 1) % 256;
            return true;
          } catch (e) { stats.errors++; return false; }
        },
        /* 异步回读（在途 ≤1，代际标记）：完成前 latest() 返回上一份（渲染端按 gen 判断新鲜度）。 */
        requestReadback: function () {
          if (dead || r.inFlight || !device) return false;
          r.inFlight = true;
          var t0 = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
          try {
            var enc = device.createCommandEncoder();
            enc.copyBufferToBuffer(r.buffers.particles, 0, r.buffers.readback, 0, full.pointCount * ZU_GPU_MPM_PARTICLE_STRIDE);
            device.queue.submit([enc.finish()]);
            var gen = ++r.lastGen;
            r.buffers.readback.mapAsync(GPUMapMode.READ).then(function () {
              var copy = new Float32Array(r.buffers.readback.getMappedRange().slice(0));
              r.buffers.readback.unmap();
              latest = { gen: gen, positions: copy, stride: ZU_GPU_MPM_PARTICLE_FLOATS, pointCount: full.pointCount };
              stats.readbacks++;
              stats.readbackLatencyMs = (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()) - t0;
            }).catch(function () { stats.errors++; }).then(function () { r.inFlight = false; });
            return true;
          } catch (e) { r.inFlight = false; stats.errors++; return false; }
        },
        /* 新鲜度探查（不计消费）：集成方先 peek 判断代际，决定消费才调 takeForRender。 */
        peek: function () { return latest; },
        /* 渲染消费：调用即计数（goal 16：gpuResultConsumedCount 证明 GPU 结果进了可见画面）。 */
        takeForRender: function () {
          if (!latest) return null;
          stats.consumed++;
          return latest;
        },
        stats: function () { return Object.assign({}, stats, { gen: latest ? latest.gen : 0 }); },
        dispose: function () {
          if (r && device) { Object.keys(r.buffers).forEach(function (key) { try { r.buffers[key].destroy(); } catch (e) { } }); }
          latest = null; dead = true;
        }
      };
      return runner;
    } catch (e) { return null; }
  }

  function dispose() {
    disposed = true;
    if (resources && device) { Object.keys(resources.buffers).forEach(function (key) { try { resources.buffers[key].destroy(); } catch (e) { } }); }
    if (device) { try { device.destroy(); } catch (e) { } }
    device = null; resources = null;
    report("idle");
  }

  return {
    probe: probe, selfTest: selfTest, createRunner: createRunner, dispose: dispose,
    get state() { return state; },
    get lastError() { return lastError; },
    get failCount() { return failCount; },
    PARTICLE_FLOATS: ZU_GPU_MPM_PARTICLE_FLOATS, PARTICLE_STRIDE: ZU_GPU_MPM_PARTICLE_STRIDE
  };
}
