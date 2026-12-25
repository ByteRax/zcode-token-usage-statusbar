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

/* 材料点速度上限（与 17 的 ZU_MPM_VMAX 同一个数，模板插进 WGSL——此前两边各写一份 480／230400，改了一处另一处不跟）。 */
var ZU_GPU_MPM_VMAX = typeof ZU_MPM_VMAX === "number" && ZU_MPM_VMAX > 0 ? ZU_MPM_VMAX : 480;
var ZU_GPU_MPM_VMAX2 = ZU_GPU_MPM_VMAX * ZU_GPU_MPM_VMAX;

var ZU_GPU_MPM_WGSL = `
struct Params {
  gridW: u32, gridH: u32, dx: f32, dt: f32,
  gravity: f32, groundRow: f32, pointCount: u32, frame: u32,
  hardening: f32, mu0: f32, lambda0: f32, thetaC: f32,
  thetaS: f32, groundFriction: f32, bladeX: f32, bladeVx: f32,
  bladeTop: f32, bladeTan: f32, invDxSq4: f32, groundY: f32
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
/* 非有限值判定：WGSL 没有 isFinite／isNan／isInf（真机编译实证），NaN 自不等、无穷大超过 f32 的有限上限。 */
fn badFloat(x: f32) -> bool { return (x != x) || abs(x) > 3.4e38; }

/* 安全岛重置（与 17 的 resetParticle 同口径）：清速度、形变回单位阵、清 C、Jp 回 1；位置不动。
 * SnowFX 5.2 收口审查（第一轮 R2）：此前 p2g 对退化 F 只 return 不重置，g2p 才重置且把位置留在原地——
 * CPU 在 p2g 就重置、g2p 照常推进，两侧对同一个退化材料点走出不同状态；非有限位置此前完全没有守卫，
 * floor(NaN) 与 NaN 权重会以未定义的整数写进网格。 */
fn resetPt(p: Particle) -> Particle {
  var q = p;
  q.vel = vec2<f32>(0.0, 0.0);
  q.F00 = 1.0; q.F01 = 0.0; q.F10 = 0.0; q.F11 = 1.0;
  q.C00 = 0.0; q.C01 = 0.0; q.C10 = 0.0; q.C11 = 0.0;
  q.Jp = 1.0;
  return q;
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
  var pt = particles[i];
  /* 非有限位置（NaN／Inf）：重置后本子步无贡献，位置原样保留（与 17 的 P2G 同口径）。 */
  if (badFloat(pt.pos.x) || badFloat(pt.pos.y)) { particles[i] = resetPt(pt); return; }
  let bx = pt.pos.x / P.dx; let by = pt.pos.y / P.dx;
  let base = vec2<i32>(i32(floor(bx)), i32(floor(by)));
  /* 越出内域（base 行超出 [2, N−4]）的粒子本子步无贡献——与 CPU（17 的 P2G 阶段）同口径。
   * SnowFX 5.2 真机逐子步对照定因：此前 GPU 对这类粒子照常求值，自检布点压在边界上，第 1 子步就差 3px。 */
  if (base.x < 2 || base.y < 2 || base.x > i32(P.gridW) - 4 || base.y > i32(P.gridH) - 4) {
    pt.pos = clamp(pt.pos, vec2<f32>(2.5 * P.dx, 2.5 * P.dx), vec2<f32>((f32(P.gridW) - 3.5) * P.dx, min(P.groundRow * P.dx - 2.0 * P.dx, (f32(P.gridH) - 3.5) * P.dx)));
    particles[i] = pt;
    return;
  }
  let fx = bx - f32(base.x); let fy = by - f32(base.y);
  /* 应力全标量展开（审查 P1-3 续：WGSL mat2x2 列主序与 CPU 行主序公式的转置错位——标量无歧义）。
   * F=[[a,b],[c,d]]（行主序 a=F00 b=F01 c=F10 d=F11），R 同布局。 */
  let aF = pt.F00; let bF = pt.F01; let cF = pt.F10; let dF = pt.F11;
  let Rv = polarR(aF, bF, cF, dF);
  /* 列主序读回（SnowFX 5.2 真机自检定因）：mat2x2(a,b,c,d) 构造的是 F 的转置，polarR 吐出来的也是 R 的转置；
   * m[col][row]——R01 在 [0][1]、R10 在 [1][0]。此前两个下标写反，偏应力的非对角项一直在用转置的 R。 */
  let ra = Rv[0][0]; let rb = Rv[0][1]; let rc = Rv[1][0]; let rd = Rv[1][1];
  let J = aF * dF - bF * cF;
  /* 退化／非有限的形变：当场重置并不贡献网格（与 17 的 P2G 同口径；此前只 return，留给 g2p 重置）。 */
  if (badFloat(J) || abs(J) < 1e-6) { particles[i] = resetPt(pt); return; }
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
  /* 铲斗铲面（SnowFX 5.2，与 17 同式）：格点在铲面「雪侧」2.5 格内、且不高于斗顶时，法向速度不低于铲面
   * 自己的法向速度（不可穿透），切向自由——雪被推着向前上方爬升、翻卷。bladeTan＝铲面后倾角正切（0＝竖直墙）。 */
  if (f32(cy) >= P.groundRow - 1.0) { vy = min(vy, 0.0); vx *= 1.0 - P.groundFriction; }
  atomicStore(&gridMomX[idx], i32(vx * m * FIXED));
  atomicStore(&gridMomY[idx], i32(vy * m * FIXED));
}

@compute @workgroup_size(64)
fn g2p(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= P.pointCount) { return; }
  var pt = particles[i];
  /* 非有限位置：重置后不动（与 17 的 G2P 同口径）。 */
  if (badFloat(pt.pos.x) || badFloat(pt.pos.y)) { particles[i] = resetPt(pt); return; }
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
  /* 速度上限第一道（SnowFX 5.2，与 17 同序）：截断 → 积分位置 → 铲面投回抬速 → 再截断。上限只削「被挤飞」的伪影。 */
  let spP = nvx * nvx + nvy * nvy;
  if (spP > ${ZU_GPU_MPM_VMAX2.toFixed(1)}) { let scP = ${ZU_GPU_MPM_VMAX.toFixed(1)} / sqrt(spP); nvx *= scP; nvy *= scP; }
  pt.C00 = c00; pt.C01 = c01; pt.C10 = c10; pt.C11 = c11;
  pt.pos += vec2<f32>(nvx, nvy) * P.dt;
  /* 铲斗扫掠碰撞（SnowFX 5.2，与 17 同式）：只在真穿进铲面时才作用——投回雪侧、法向速度抬到铲面速度（切向不动）。
   * 旧的网格速度带退役（带缘不连续，GPU 与 CPU 的单精度舍入会在同一子步走进不同分支）。 */
  if (P.bladeX < 1e8) {
    let pH = P.groundY - pt.pos.y;
    if (pH >= -P.dx && pH <= P.groundY - P.bladeTop + P.dx) {
      /* 行进方向由带符号的 bladeTan 携带（写入时乘了 dir；竖直铲面写 ±极小值），不再从速度符号猜——
       * dir=−1 的路线在 vx＝0／−0 的那一步，按速度猜会把斗前的雪投到铲面另一侧（第一轮审查，与 17 同口径）。 */
      /* WGSL 没有三元运算符，一律用 select（真机冒烟用例实证：写成 ?: 是编译错误，Node 的假设备发现不了）。 */
      let faceDir = select(select(-1.0, 1.0, P.bladeVx >= 0.0), sign(P.bladeTan), P.bladeTan != 0.0);
      let tanAbs = abs(P.bladeTan);
      let face = P.bladeX - faceDir * max(pH, 0.0) * tanAbs;
      if (faceDir * (pt.pos.x - face) < 0.0) {
        let inv = inverseSqrt(1.0 + tanAbs * tanAbs);
        let bc = inv; let bs = tanAbs * inv;
        let need = abs(P.bladeVx) * bc;
        let have = nvx * faceDir * bc - nvy * bs;
        if (have < need) {
          let push = need - have; nvx += push * faceDir * bc; nvy -= push * bs;
          /* 抬速后再截断一次（与 17 同式）。 */
          let spB = nvx * nvx + nvy * nvy;
          if (spB > ${ZU_GPU_MPM_VMAX2.toFixed(1)}) { let scB = ${ZU_GPU_MPM_VMAX.toFixed(1)} / sqrt(spB); nvx *= scB; nvy *= scB; }
        }
        pt.pos.x = face + faceDir * 0.05;
      }
    }
  }
  pt.vel = vec2<f32>(nvx, nvy);
  /* 两个矩阵都按列主序构造（各是自己的转置）：(G·F)ᵀ＝Fᵀ·Gᵀ，乘法写成 F*g 才是 CPU 的 F ← (I+dt·C)·F。
   * 此前写成 g*F（等于 F·G），与 CPU 不是同一个更新。 */
  let g = mat2x2<f32>(1.0 + P.dt*c00, P.dt*c01, P.dt*c10, 1.0 + P.dt*c11);
  let F = mat2x2<f32>(pt.F00, pt.F01, pt.F10, pt.F11);
  var nF = F * g;
  var detT = nF[0][0]*nF[1][1] - nF[0][1]*nF[1][0];
  if (badFloat(detT) || abs(detT) < 1e-6) {   /* 非有限（NaN／±Inf）或退化：与 CPU 同口径重置 */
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
  /* 偏应变上限（SnowFX 5.2，与 17 同式）：F 的迹低于 1 时按连续权重拉回同体积的各向同性，再归一 det(F)＝Jp。 */
  let trF = nF[0][0] + nF[1][1];
  if (trF < 1.0) {
    let iso = sqrt(max(jpNew, 1e-9));
    let back = min(1.0, (1.0 - trF) * 1.5);
    nF[0][0] += (iso - nF[0][0]) * back; nF[1][1] += (iso - nF[1][1]) * back;
    nF[0][1] *= 1.0 - back; nF[1][0] *= 1.0 - back;
    let detB = nF[0][0] * nF[1][1] - nF[0][1] * nF[1][0];
    if (detB > 1e-9) { nF = nF * sqrt(jpNew / detB); }
  }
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

/* 布局常量（P0-09）：全链唯一事实来源，JS 侧所有 ×16／×64 乘数只允许引用这里。
 * SnowFX 5.2：字段表与浮点数挪到 CPU 参考侧（17 的 ZU_MPM_PARTICLE_F／ZU_MPM_PARTICLE_FLOATS），两侧共用一份；
 * 这里的名字保留为别名（WGSL struct Particle 的成员序由回归测试对着字段表逐项核对）。 */
var ZU_GPU_MPM_PARTICLE_FLOATS = ZU_MPM_PARTICLE_FLOATS;
var ZU_GPU_MPM_PARTICLE_STRIDE = ZU_GPU_MPM_PARTICLE_FLOATS * 4;   /* 64 字节 */
var ZU_GPU_MPM_F = ZU_MPM_PARTICLE_F;
/* 与 CPU Lame(E0=90000, nu=0.2) 相等：lambda = E0·nu/((1+ν)(1−2ν)) = 25000（额外1）。 */
var ZU_GPU_MPM_LAMBDA0 = 25000, ZU_GPU_MPM_MU0 = 37500;
var ZU_GPU_MPM_SESSION_SEQ = 0;   /* 会话代际发号器（每个 zuGpuMpmCreate 实例递增） */
/* 渲染契约：positions ＝ [x0,y0,x1,y1,…]（每点恰好 2 个浮点）、masses ＝ 每点 1 个。CPU 求解器与
 * GPU 回读两条路径向渲染端交的都是这个格式（P0-01）。 */
var ZU_GPU_MPM_XY_FLOATS = 2;
/* 回读在途上限（两块 MAP_READ 缓冲轮转）与单次回读的时限：超时的回读判死、迟到即丢，
 * 一次卡住的 mapAsync 不会永久占住在途位（P0-02）。 */
var ZU_GPU_MPM_READBACK_INFLIGHT = 2, ZU_GPU_MPM_READBACK_TIMEOUT_MS = 2000;
/* 回读缓冲块数＝在途上限＋1：最新结果占着的那一块不复用，渲染快照的内容在它被换下之前不会变。 */
var ZU_GPU_MPM_READBACK_BUFFERS = 3;

/* 回读边界解包（P0-01）：raw 是 count×floatsPerPoint 的原始粒子数据，只把 xy 写进紧凑 outXy
 * （2×count）、质量写进 outMass（count，可省）。长度、有限值都显式校验——布局不对、count 不对、
 * 出现 NaN／Infinity 一律整份拒收（返回 false），调用方回退 CPU 位置。零分配，输出缓冲由调用方预分配。 */
function zuGpuMpmUnpackPositions(raw, floatsPerPoint, count, outXy, outMass) {
  if (!(raw instanceof Float32Array) || !Number.isSafeInteger(floatsPerPoint) || floatsPerPoint < ZU_GPU_MPM_XY_FLOATS ||
      !Number.isSafeInteger(count) || count < 0 || raw.length < count * floatsPerPoint || raw.length % floatsPerPoint !== 0) return false;
  if (!(outXy instanceof Float32Array) || outXy.length < count * ZU_GPU_MPM_XY_FLOATS) return false;
  if (outMass !== undefined && outMass !== null && (!(outMass instanceof Float32Array) || outMass.length < count)) return false;
  for (var i = 0; i < count; i++) {
    var s = i * floatsPerPoint, x = raw[s + ZU_GPU_MPM_F.px], y = raw[s + ZU_GPU_MPM_F.py], m = raw[s + ZU_GPU_MPM_F.mass];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(m)) return false;
    outXy[i * 2] = x; outXy[i * 2 + 1] = y;
    if (outMass) outMass[i] = m;
  }
  return true;
}

/* 初始布点打包：points＝[{ x, y }]（区域局部坐标），全部材料点同一质量、F＝I、Jp＝1。18 只经此上传。 */
function zuGpuMpmPackParticles(points, perMass) {
  if (!(points && points.length) || !Number.isFinite(perMass) || perMass <= 0) return null;
  var out = new Float32Array(points.length * ZU_GPU_MPM_PARTICLE_FLOATS);
  for (var i = 0; i < points.length; i++) {
    var p = points[i], o = i * ZU_GPU_MPM_PARTICLE_FLOATS;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    out[o + ZU_GPU_MPM_F.px] = p.x; out[o + ZU_GPU_MPM_F.py] = p.y;
    out[o + ZU_GPU_MPM_F.F00] = 1; out[o + ZU_GPU_MPM_F.F11] = 1;
    out[o + ZU_GPU_MPM_F.Jp] = 1; out[o + ZU_GPU_MPM_F.mass] = perMass;
  }
  return out;
}

/* 工厂：隔离世界内构造。全部异步入口；构造本身零副作用。 */
function zuGpuMpmCreate(opts) {
  if (!opts || typeof opts.onState !== "function") throw new TypeError("invalid gpu mpm options");
  var state = "idle", device = null, failCount = 0, lastError = null;
  var MAX_FAIL = 2;
  var resources = null;
  /* 会话代际（P0-02）：每个管理器实例一个，写进它产出的每一份回读结果；主题实例持有的期望代际与之比对，
 * 旧实例（已卸载）迟到的回调、新实例的回调互相认不出来。 */
  var epoch = ++ZU_GPU_MPM_SESSION_SEQ;
  var disposed = false, runners = [];
  /* 已出册 runner 上交的回退计数与最后一次原因（诊断跨 patch 生命周期不丢）。 */
  var handed = { fallbackCount: 0, fallbackReason: null };
  function handOff(st) {
    handed.fallbackCount += st.fallbackCount;
    if (st.fallbackReason) handed.fallbackReason = st.fallbackReason;
    st.fallbackCount = 0; st.fallbackReason = null;
  }

  function report(s, detail) { state = s; lastError = detail || null; opts.onState(s, detail); }

  /* 能力探测（goal 12.1：后台异步，绝不阻塞 mount）；failed 且重试计满后不再自动探测。 */
  function probe() {
    if (disposed) return Promise.resolve("failed");
    if (state !== "idle" && !(state === "failed" && failCount < MAX_FAIL)) return Promise.resolve(state);
    report("probing");
    return new Promise(function (resolve) {
      if (typeof navigator === "undefined" || !navigator.gpu) { fail("no-webgpu"); return resolve("failed"); }
      navigator.gpu.requestAdapter().then(function (adapter) {
        if (!adapter) { fail("adapter-rejected"); return resolve("failed"); }
        /* 适配器回来时实例已被释放：不再申请设备（Theme Engine 3.1 R10 的意图，变基时找回）。 */
        if (disposed) return resolve("failed");
        return adapter.requestDevice().then(function (dev) {
          /* probe 在途时主题已卸载：迟到的设备立刻销毁，不进自检、不留资源（生命周期审计）。 */
          if (disposed) { try { dev.destroy(); } catch (e) { } return resolve("failed"); }
          device = dev;
          /* 只认「它仍是当前设备」的丢失：fail()／dispose() 自己销毁设备也会让 lost 兑现，若不核对设备代，
           * 一次失败会被记成两次（上限 2，一次失败即终态），真实原因（如 wgsl 编译错误）还会被 device-lost 盖掉
           * （收口审查第一轮 R2）。 */
          dev.lost.then(function () { if (device === dev) fail("device-lost"); });
          report("probed", { features: Array.from(dev.features).slice(0, 8), limits: { maxComputeWorkgroupSizeX: dev.limits.maxComputeWorkgroupSizeX } });
          resolve("probed");
        });
      }).catch(function (e) { fail("device-error: " + e); resolve("failed"); });
    });
  }

  function fail(reason) {
    if (disposed) return;   /* dispose 自己销毁设备也会让 dev.lost 兑现——卸载后不再计失败、不再回调 onState */
    failCount++;
    /* 设备已失：在册 runner 的结果全部作废（缓冲随设备销毁），旧 Promise 不得再回写。 */
    runners.slice().forEach(function (rn) { rn._kill(); });
    /* 失效的设备当场销毁（SnowFX 5.2）：此前只把引用置空——编译／自检失败后重试会再申请一个，
     * 旧设备一直活着没人释放。设备丢失时 destroy 是合法空操作。 */
    var lost = device;
    device = null; resources = null; sharedGlue = null;
    if (lost) { try { lost.destroy(); } catch (e) { } }
    report(failCount >= MAX_FAIL ? "failed" : "idle", reason);   /* 有界重试：失败两次不再自动探测 */
  }

  function destroyBuffers(res) {
    if (!res || !res.buffers) return;
    Object.keys(res.buffers).forEach(function (key) { try { res.buffers[key].destroy(); } catch (e) { } });
  }
  function defaultNow() { return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now(); }
  /* 固定容量环形缓冲（诊断用）：热路径只写一格，分位数只在读诊断时排序。 */
  function makeRing() { return { buf: new Float32Array(32), i: 0, n: 0 }; }
  function ringPush(ring, v) { if (!(v >= 0)) return; ring.buf[ring.i] = v; ring.i = (ring.i + 1) % ring.buf.length; if (ring.n < ring.buf.length) ring.n++; }
  function ringP95(ring) {
    if (!ring.n) return 0;
    var a = Array.prototype.slice.call(ring.buf, 0, ring.n).sort(function (p, q) { return p - q; });
    return a[Math.min(ring.n - 1, Math.floor(ring.n * 0.95))];
  }

  /* 管线与缓冲（显式共享 layout：一个 bind group 服务全部管线——P1-04／额外3）。
   * params 用 256B 动态偏移步长的环（WebGPU 动态偏移对齐要求），binding 0 size=80。 */
  /* 与点数无关的着色器对象（模块／绑定组布局／管线布局／5 条计算管线）每个设备只建一次、各 runner 共用——
   * 此前每次 buildResources（自检一次＋每个 patch 激活一次，最短每 2.2s）都重建一遍（第三轮审查）。设备丢失或
   * 失败时随设备清空。 */
  var sharedGlue = null;
  function glueOf(d) {
    if (sharedGlue) return sharedGlue;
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
    sharedGlue = { module: module, bgl: bgl, layout: layout,
      pipelines: { clearGrid: pipe("clearGrid"), p2g: pipe("p2g"), gridStep: pipe("gridStep"), g2p: pipe("g2p"), density: pipe("density") } };
    return sharedGlue;
  }
  function buildResources(pointCount, substepRing) {
    var d = device, glue = glueOf(d), module = glue.module, bgl = glue.bgl;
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
      readback2: d.createBuffer({ size: particleBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
      readback3: d.createBuffer({ size: particleBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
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
    resources = { module: module, pointCount: pointCount, buffers: buffers, bindGroup: bindGroup, pipelines: glue.pipelines,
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
  function writeParams(ringBytes, byteOffset, cfg, dt, pointCount, frame, sub) {
    var u32 = new Uint32Array(ringBytes, byteOffset, 20), f32 = new Float32Array(ringBytes, byteOffset, 20);
    u32[0] = cfg.gridW; u32[1] = cfg.gridH; f32[2] = cfg.dx; f32[3] = dt;
    f32[4] = cfg.gravity; f32[5] = cfg.groundY / cfg.dx; u32[6] = pointCount; u32[7] = frame;
    f32[8] = cfg.hardening; f32[9] = cfg.mu0; f32[10] = cfg.lambda0; f32[11] = cfg.thetaC;
    f32[12] = cfg.thetaS; f32[13] = cfg.groundFriction;
    /* 铲斗在子步内连续推进（SnowFX 5.2，与 17 的逐子步 bladeX += bladeVx·dt 同序列）：sub＝本物理步内的子步序号。 */
    f32[14] = cfg.bladeX + (sub && cfg.bladeVx ? cfg.bladeVx * dt * sub : 0); f32[15] = cfg.bladeVx;
    f32[16] = cfg.bladeTop; f32[17] = cfg.bladeTan; f32[18] = 4 / (cfg.dx * cfg.dx); f32[19] = cfg.groundY;
  }

  /* 小规模自检（goal 12.8）：真实 dispatch、输出随输入变化、与 CPU 参考解（17 的 stepFixed，P0-11）
   * 对照误差在容差内；NaN／Inf／全零／未位移／质量不守恒一律拒绝（P0-12）。 */
  function selfTest(cpuSolverFactory) {
    if (disposed || state !== "probed" || !device) return Promise.reject(new Error("not probed"));
    report("selftest");
    /* 自检缓冲用完即释（此前要等到整个管理器 dispose 才销毁——自检通过的整个会话期间白占一份显存）。 */
    function releaseSelfTest(r) { destroyBuffers(r); if (resources === r) resources = null; }
    return new Promise(function (resolve, reject) {
      var r = null;
      try {
        var FRAMES = 30, SUBSTEPS = 8, POINTS = 256;
        r = buildResources(POINTS, FRAMES * SUBSTEPS);
        var d = device;
        /* 回读被拒的收尾（主段、铲斗段两处 catch 共用）。设备丢失时「在途映射被拒」与 lost 兑现是同一次丢失的两次通知，
         * 到达先后由实现定（收口审查终审）：按当下的设备代判——lost 回调已落地（记下 device-lost、设备置空）就按中止收尾，
         * 不记第二次失败、不盖掉真实原因；设备还在才是真的自检失败。卸载中途的回读同理（dispose 同样把设备置空）。
         * 同一个任务里兑现的 lost 总先于这条 catch 落地（中间隔着 promise 链的几个微任务），按中止收尾——夹具的两种到达顺序
         * 都有用例。若实现把 lost 拖到下一个宏任务之后，这里只能记成 selftest 失败；晚到的 lost 回调看到设备已换代会跳过，
         * 仍只记一次（也有用例）。 */
        function readbackFailed(e) {
          if (device !== d) { releaseSelfTest(r); resolve("aborted"); return; }
          releaseSelfTest(r); fail("selftest: " + e); reject(e);
        }
        var cfg = { gridW: 48, gridH: 24, dx: 2.5, gravity: 980, groundY: 55,
          hardening: 12, mu0: ZU_GPU_MPM_MU0, lambda0: ZU_GPU_MPM_LAMBDA0, thetaC: 0.03, thetaS: 0.009,
          groundFriction: 0.35, bladeX: 1e9, bladeVx: 0, bladeTop: 0, bladeTan: 0 };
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
          /* 自检在途时主题已卸载：缓冲已被 dispose 销毁，不再碰映射、不报状态。 */
          if (disposed) { resolve("aborted"); return; }
          var errs = info && (info.messages || []).filter(function (m) { return m.type === "error"; });
          if (errs && errs.length) {
            /* 编译错误判死一次（此前 throw 进 catch 再 fail 一回，一次编译错误被计成两次失败）。 */
            releaseSelfTest(r); fail("wgsl: " + errs[0].message + " @" + errs[0].lineNum);
            resolve("selftest-failed");
            return;
          }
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
            /* 与 CPU 参考解对照（P0-11：同一条时间步计划）。判据是鲁棒统计（SnowFX 5.2 真机对照定因）：
             *   此前只看「全部粒子的最大速度差 < 60」——它量的是 240 子步落地碰撞后的混沌轨迹，公式全对也过不了
             *   （真机实测：逐点一致到 1e−5 之后，个别粒子在第 200 子步后分叉，最大差 67、90 分位只有 0.17）。
             *   main 基线 WGSL 的三处矩阵错误（极分解读回转置、F 更新乘法序、越界未对齐）在同一组统计量上是：
             *   位置差 RMS 67 px、速度差 RMS 2009 px/s、质心差 23.6 px、动能 5e8（CPU 2.9e4）——每项都超阈值 30 倍以上。
             * 阈值按修复后的实测留 ≥30 倍余量：位置差 RMS ≤2 px、中位数 ≤0.1 px、速度差 RMS ≤60 px/s、
             *   塑性差 ≤0.005、质心差 ≤0.1 px、动能比在 [0.5, 2]。NaN／Inf／全零／无位移／质量不守恒的判据原样保留。 */
            var cpuMax = 0, detail = null;
            if (ok && typeof cpuSolverFactory === "function") {
              var cpu = cpuSolverFactory({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: 55 });
              for (var py2 = 0; py2 < 16; py2++) for (var px2 = 0; px2 < 16; px2++) cpu.setParticle(py2 * 16 + px2, 20 + px2 * 2.2, 20 + py2 * 2.2, 0, 0, 1, 0, 1);
              for (var f2 = 0; f2 < FRAMES; f2++) cpu.stepFixed(1 / 60, SUBSTEPS);
              var cv = new Float64Array(512), cp = new Float64Array(512), cj = new Float64Array(256);
              cpu.readVelocities(cv); cpu.readPositions(cp); cpu.readDensityJp(cj);
              var dPos = new Float64Array(256), dVel = new Float64Array(256), maxJp = 0, cgx = 0, cgy = 0, kGpu = 0, kCpu = 0;
              for (var q3 = 0; q3 < POINTS; q3++) {
                var b3 = q3 * ZU_GPU_MPM_PARTICLE_FLOATS;
                var dpx = out[b3] - cp[q3 * 2], dpy = out[b3 + 1] - cp[q3 * 2 + 1];
                var dvx = out[b3 + 2] - cv[q3 * 2], dvy = out[b3 + 3] - cv[q3 * 2 + 1];
                dPos[q3] = Math.sqrt(dpx * dpx + dpy * dpy); dVel[q3] = Math.sqrt(dvx * dvx + dvy * dvy);
                if (dvx * dvx + dvy * dvy > cpuMax * cpuMax) cpuMax = dVel[q3];
                var dj = Math.abs(out[b3 + 12] - cj[q3]); if (dj > maxJp) maxJp = dj;
                cgx += dpx; cgy += dpy;
                kGpu += out[b3 + 2] * out[b3 + 2] + out[b3 + 3] * out[b3 + 3];
                kCpu += cv[q3 * 2] * cv[q3 * 2] + cv[q3 * 2 + 1] * cv[q3 * 2 + 1];
              }
              var rms = function (a) { var t = 0; for (var k = 0; k < a.length; k++) t += a[k] * a[k]; return Math.sqrt(t / a.length); };
              var median = function (a) { var s = Array.prototype.slice.call(a).sort(function (p, q) { return p - q; }); return s[s.length >> 1]; };
              detail = { maxVelDiff: cpuMax, posDiffRms: rms(dPos), posDiffMedian: median(dPos), velDiffRms: rms(dVel), jpDiff: maxJp,
                centroidDiff: Math.sqrt(cgx * cgx + cgy * cgy) / POINTS, kineticRatio: kCpu > 0 ? kGpu / kCpu : 0 };
              var fails = [];
              if (!(detail.posDiffRms <= 2)) fails.push("pos-rms " + detail.posDiffRms.toFixed(3));
              if (!(detail.posDiffMedian <= 0.1)) fails.push("pos-median " + detail.posDiffMedian.toFixed(4));
              if (!(detail.velDiffRms <= 60)) fails.push("vel-rms " + detail.velDiffRms.toFixed(1));
              if (!(detail.jpDiff <= 0.005)) fails.push("jp " + detail.jpDiff.toExponential(2));
              if (!(detail.centroidDiff <= 0.1)) fails.push("centroid " + detail.centroidDiff.toFixed(3));
              if (!(detail.kineticRatio >= 0.5 && detail.kineticRatio <= 2)) fails.push("kinetic " + detail.kineticRatio.toFixed(3));
              if (fails.length) { ok = false; why = "cpu-diff " + fails.join(","); }
            }
            /* 铲斗扫掠段（SnowFX 5.2）：同一组缓冲再跑一遍——一块 35px 高的雪（高于斗顶 26px）被 90px/s 的斜铲面
             * 从左往右推 0.5s。这是生产里 patch 的真实工况（推雪＋翻卷），公式只在 WGSL 里有一份，必须真机过。
             * 判据：输出有限、质量守恒、材料点不穿铲面、铲斗确实把雪推走（质心右移）、与 CPU 参考解质心一致。 */
            function bladePass() {
              if (!ok || typeof cpuSolverFactory !== "function") return Promise.resolve(null);
              /* 铲刃在子步末尾才前进（17 同）：最后一个子步的碰撞按 X0＋VX·dt·(STEPS−1) 处的铲面判定，不是再往前一格。 */
              var TAN = 0.58, VX = 90, X0 = 10, TOP = 55 - 26, SUBDT = 1 / 480, STEPS = FRAMES * SUBSTEPS, endX = X0 + VX * SUBDT * (STEPS - 1);
              var cfgB = Object.assign({}, cfg, { bladeX: X0, bladeVx: VX, bladeTop: TOP, bladeTan: TAN });
              var initB = new Float32Array(POINTS * ZU_GPU_MPM_PARTICLE_FLOATS);
              for (var b1 = 0; b1 < POINTS; b1++) {
                var ob = b1 * ZU_GPU_MPM_PARTICLE_FLOATS;
                initB[ob] = 20 + (b1 % 16) * 2.2; initB[ob + 1] = 53 - Math.floor(b1 / 16) * 2.2;
                initB[ob + 4] = 1; initB[ob + 7] = 1; initB[ob + 12] = 1; initB[ob + 13] = 1;
              }
              d.queue.writeBuffer(r.buffers.particles, 0, initB);
              var ringB = new ArrayBuffer(STEPS * 256);
              for (var fb = 0; fb < STEPS; fb++) writeParams(ringB, fb * 256, cfgB, SUBDT, POINTS, fb, fb);
              d.queue.writeBuffer(r.buffers.params, 0, ringB);
              var encB = d.createCommandEncoder();
              encodeFrame(r, encB, 0, STEPS, function () { /* 槽位已写 */ });
              d.queue.submit([encB.finish()]);
              var encB2 = d.createCommandEncoder();
              encB2.copyBufferToBuffer(r.buffers.particles, 0, r.buffers.readback, 0, POINTS * ZU_GPU_MPM_PARTICLE_STRIDE);
              d.queue.submit([encB2.finish()]);
              return r.buffers.readback.mapAsync(GPUMapMode.READ).then(function () {
                var outB = new Float32Array(r.buffers.readback.getMappedRange().slice(0));
                r.buffers.readback.unmap();
                var cpuB = cpuSolverFactory({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: 55 });
                for (var b2 = 0; b2 < POINTS; b2++) cpuB.setParticle(b2, 20 + (b2 % 16) * 2.2, 53 - Math.floor(b2 / 16) * 2.2, 0, 0, 1, 0, 1);
                cpuB.setBlade(X0, TOP, VX, TAN);
                for (var f3 = 0; f3 < FRAMES; f3++) cpuB.stepFixed(1 / 60, SUBSTEPS);
                var cpB = new Float64Array(512);
                cpuB.readPositions(cpB);
                var okB = true, whyB = null, penetrate = 0, massB = 0, gx = 0, gy = 0, cx = 0, cy = 0, sq = 0;
                for (var q4 = 0; q4 < POINTS; q4++) {
                  var b4 = q4 * ZU_GPU_MPM_PARTICLE_FLOATS;
                  var gxB = outB[b4], gyB = outB[b4 + 1];
                  if (!Number.isFinite(gxB) || !Number.isFinite(gyB)) { okB = false; whyB = "non-finite@" + q4; break; }
                  massB += outB[b4 + 13];
                  gx += gxB; gy += gyB; cx += cpB[q4 * 2]; cy += cpB[q4 * 2 + 1];
                  var dd = gxB - (cpB[q4 * 2]), dyB = gyB - (cpB[q4 * 2 + 1]);
                  sq += dd * dd + dyB * dyB;
                  /* 只查斗顶以下的点（斗顶以上的雪翻卷过顶是允许的）；容差＝投影留的 0.05px 余量。 */
                  if (gyB >= TOP - cfg.dx && gyB <= cfg.groundY + cfg.dx) penetrate = Math.min(penetrate, gxB - (endX - Math.max(0, cfg.groundY - gyB) * TAN));
                }
                var cd = Math.sqrt(Math.pow((gx - cx) / POINTS, 2) + Math.pow((gy - cy) / POINTS, 2));
                var res = { penetration: penetrate, pushPx: gx / POINTS - 36.5, centroidDiff: cd, posDiffRms: Math.sqrt(sq / POINTS) };
                if (okB && Math.abs(massB - POINTS) > 0.5) { okB = false; whyB = "mass " + massB.toFixed(2); }
                if (okB && penetrate < -0.06) { okB = false; whyB = "penetration " + penetrate.toFixed(2); }
                if (okB && res.pushPx < 4) { okB = false; whyB = "no push " + res.pushPx.toFixed(2); }
                if (okB && !(cd <= 0.5)) { okB = false; whyB = "centroid " + cd.toFixed(3); }
                res.ok = okB; res.why = whyB;
                return res;
              });
            }
            /* 回读在途时已卸载、或设备已丢失（不是自检开头那一台了）：不报状态；丢失时不再起铲斗段（在失效的设备上提交只会再被拒）。
             * 设备丢失这一半是纵深防御：真机上设备一丢，在途的回读只会被拒、不会成功，走到这里时设备仍是开头那一台。 */
            if (disposed || device !== d) { releaseSelfTest(r); resolve("aborted"); return; }
            bladePass().then(function (resB) {
              if (disposed) { resolve("aborted"); return; }
              if (resB) {
                detail = Object.assign(detail || {}, { bladePenetration: resB.penetration, bladePushPx: resB.pushPx, bladeCentroidDiff: resB.centroidDiff, bladePosDiffRms: resB.posDiffRms });
                if (!resB.ok) { ok = false; why = "blade " + resB.why; }
              }
              releaseSelfTest(r);
              report(ok ? "ready" : "selftest-failed", Object.assign({ reason: why }, detail || { maxVelDiff: cpuMax }));
              resolve(ok ? "ready" : "selftest-failed");
            }).catch(function (e) {
              /* 自检途中设备丢失（不是主动销毁）：lost 已记过 device-lost，回读随后被拒是同一件事的余波——按中止收尾
               * （收口审查第二轮 R2；先后顺序不依赖实现，见 readbackFailed）。 */
              readbackFailed(e);
            });
          });
        }).catch(function (e) {
          /* 自检在途时已卸载：dispose 销毁了映射缓冲、mapAsync 被拒——这是正常收尾，不报状态、不计失败。
           * 卸载后 device 已置空，同一个判据（设备已不是自检开头那一台）一并覆盖。 */
          readbackFailed(e);
        });
      } catch (e) { fail("build: " + e); reject(e); }
    });
  }

  /* 生产入口（goal 13.1，P0-08）：与 patch 生命周期匹配的逐帧驱动器。
   * cfg: { pointCount, gridW?, gridH?, dx?, gravity?, groundY?, hardening?, mu0?, lambda0?, thetaC?, thetaS?,
   *        groundFriction?, now?（时钟，测试注入）, keepRaw?（回读保留完整粒子状态，GPU_PRIMARY 导入检查点用） }
   * 用法：upload(初始布点，经 zuGpuMpmPackParticles) → 每物理步 setBlade(...) + step(dt, substeps, dtSub) →
 *      requestReadback({ patchId, stepId })（异步、在途 ≤2）→ peek()/takeForRender() 取最新完成回读 →
 *      渲染端提交几何后 noteRendered(结果, report) 计有效提交（48 契约二道校验；逐帧与逐代际两套计数）。
   * SnowFX 5.2（P0-01／P0-02）：回读在边界解包成紧凑 xy（渲染契约与 CPU 路径相同，16-float 数据不出本文件）；
   * 结果带发起回读时的物理步号（stepId 由调用方给，不由回读次数推），消费方按物理步差判新鲜度。 */
  function createRunner(cfg) {
    if (disposed || state !== "ready" || !device) return null;
    if (!cfg || !Number.isSafeInteger(cfg.pointCount) || cfg.pointCount < 8 || cfg.pointCount > 2048) return null;
    try {
      var full = Object.assign({ gridW: 48, gridH: 24, dx: 2.5, gravity: 980, groundY: 55,
        hardening: 12, mu0: ZU_GPU_MPM_MU0, lambda0: ZU_GPU_MPM_LAMBDA0, thetaC: 0.03, thetaS: 0.009,
        groundFriction: 0.35, bladeX: 1e9, bladeVx: 0, bladeTop: 0, bladeTan: 0 }, cfg);
      var r = buildResources(full.pointCount, 16);
      var n = full.pointCount, rawBytes = n * ZU_GPU_MPM_PARTICLE_STRIDE;
      var now = typeof cfg.now === "function" ? cfg.now : defaultNow;
      var bufferBytes = 0, bufferKeys = Object.keys(r.buffers);
      bufferKeys.forEach(function (key) { bufferBytes += r.buffers[key].size; });
      /* 回读环：MAP_READ 缓冲轮转（在途 ≤ ZU_GPU_MPM_READBACK_INFLIGHT），每块各绑一份预分配的紧凑输出。
       * 最新结果占着的那一块不参与下一次回读——渲染快照（positions／masses 引用）的内容在它被换下之前稳定。 */
      /* keepRaw（GPU_PRIMARY）：回读时把完整的 16-float 粒子状态留一份在 JS 侧，供 CPU 求解器导入检查点。
       * 必须先于下面的回读环定义——每块回读缓冲按它决定是否带 raw 槽。 */
      var rawKeep = cfg.keepRaw === true;
      var rbs = [], ri, rbBuffers = [r.buffers.readback, r.buffers.readback2, r.buffers.readback3];
      for (ri = 0; ri < ZU_GPU_MPM_READBACK_BUFFERS; ri++) {
        rbs.push({ buffer: rbBuffers[ri % rbBuffers.length], state: "free", stale: false, t0: 0, meta: { patchId: null, stepId: -1, requestId: 0, submittedAt: 0 },
          xy: new Float32Array(n * ZU_GPU_MPM_XY_FLOATS), mass: new Float32Array(n), raw: rawKeep ? new Float32Array(n * ZU_GPU_MPM_PARTICLE_FLOATS) : null });
      }
      var paramsRing = new ArrayBuffer(16 * 256);   /* 每物理步 ≤16 子步的参数槽，建时一次分配 */
      /* SnowFX 5.2 R2（P1-01）：消费计数拆开——「GPU 算完／回读完／被选中／有贡献／几何非空／已提交」不再是
       * 一个数。geometrySubmissions＝有效提交的帧数（同一份回读被重复展示多帧时逐帧累计）；
       * uniqueGeometryGenerations＝已进入有效提交的回读代际数（一个 physicsStepId 代际只在首帧 +1）；
       * contributingPointFrames／contributingPointsUnique＝对应两条口径的贡献点累计；
       * rejectedSubmissions＝没过校验的回报次数（lastRejectReason＝最近原因）。
       * uniqueRendered／visiblePoints 是兼容别名（前者＝uniqueGeometryGenerations，后者＝最近一帧贡献点数），
       * 语义已换：不再宣称「屏幕像素已显示」。lastSubmitMs／lastReadbackMs 供 AUTO（24）采样端到端成本。 */
      var stats = { dispatches: 0, submits: 0, physicsSteps: 0, readbackRequested: 0, readbacks: 0, readbackSkipped: 0,
        readbackRejected: 0, timeouts: 0, uniqueRendered: 0, takes: 0, visiblePoints: 0, fallbackCount: 0, fallbackReason: null, errors: 0,
        geometrySubmissions: 0, uniqueGeometryGenerations: 0, contributingPointFrames: 0, contributingPointsUnique: 0,
        rejectedSubmissions: 0, lastRejectReason: null, lastSubmitMs: 0, lastReadbackMs: 0 };
      var lat = makeRing(), sub = makeRing();
      var latest = null, latestRb = null, reqSeq = 0, slotClock = 0, dead = false, released = false, massSum = 0;
      function fallback(reason) { stats.fallbackCount++; stats.fallbackReason = reason; }
      var runner = {
        epoch: epoch,
        upload: function (floats) {
          if (dead) return false;
          if (!(floats instanceof Float32Array) || floats.length !== n * ZU_GPU_MPM_PARTICLE_FLOATS) return false;
          /* 上传即记总质量：回读按它对账——质量不符（未初始化的全零、坏读、NaN）一律拒收。 */
          var sum = 0, k;
          for (k = 0; k < n; k++) { var m0 = floats[k * ZU_GPU_MPM_PARTICLE_FLOATS + ZU_GPU_MPM_F.mass]; if (!Number.isFinite(m0)) return false; sum += m0; }
          if (!(sum > 0)) return false;
          device.queue.writeBuffer(r.buffers.particles, 0, floats);
          massSum = sum;
          return true;
        },
        setBlade: function (x, top, vx, tan, dir) {
          if (Number.isFinite(x)) {
            full.bladeX = x; full.bladeTop = Number.isFinite(top) ? top : 0; full.bladeVx = Number.isFinite(vx) ? vx : 0;
            /* SnowFX 5.2：斜铲面，与 CPU 求解器同值。方向并进 bladeTan 的符号（WGSL 取 sign）：
             * 显式 dir ＞ 速度符号 ＞ 沿用上一次（vx＝0 时铲面不掉头）；竖直铲面（tan＝0）写 ±1e−6 携带方向。 */
            var tanAbs = Number.isFinite(tan) && tan >= 0 && tan < 4 ? tan : 0, faceDir = full.bladeTan < 0 ? -1 : 1;
            if (dir === 1 || dir === -1) faceDir = dir; else if (full.bladeVx > 0) faceDir = 1; else if (full.bladeVx < 0) faceDir = -1;
            full.bladeTan = faceDir * (tanAbs > 0 ? tanAbs : 1e-6);
          }
        },
        /* 每物理步一次：substeps 个子步编码进一条 encoder、单 submit（与自检同纪律）。
         * dtSub 缺省＝dt/substeps；CPU 与 GPU 共用同一条时间步计划时由调用方显式给（两侧逐子步同 dt）。 */
        step: function (dt, substeps, dtSub) {
          if (dead || disposed || !(dt > 0) || !Number.isSafeInteger(substeps) || substeps < 1 || substeps > 16) return false;
          var h = Number.isFinite(dtSub) && dtSub > 0 ? dtSub : dt / substeps;
          if (h * substeps > dt * 1.5 + 1e-9) return false;   /* 计划步长不得超出本物理步 */
          var t0 = now();
          try {
            var enc = device.createCommandEncoder(), f;
            for (f = 0; f < substeps; f++) writeParams(paramsRing, f * 256, full, h, n, slotClock * substeps + f, f);
            device.queue.writeBuffer(r.buffers.params, 0, paramsRing, 0, substeps * 256);
            encodeFrame(r, enc, 0, substeps, function () { /* 槽位已写 */ });
            device.queue.submit([enc.finish()]);
            stats.dispatches += substeps * 5; stats.submits++; stats.physicsSteps++;
            stats.lastSubmitMs = now() - t0;   /* SnowFX 5.2 R2：最近一次 GPU 步的提交耗时（AUTO 采样） */
            ringPush(sub, now() - t0);
            slotClock = (slotClock + 1) % 256;
            return true;
          } catch (e) { stats.errors++; fallback("submit-failed"); return false; }
        },
        /* 异步回读：meta＝{ patchId, stepId }（发起时的物理步号），完成时原样带回——物理时钟由调用方的固定物理步推进，
         * 回读次数不参与代际。在途满、已失效、设备已失时返回 false（跳过不影响代际）。 */
        requestReadback: function (meta) {
          if (dead || disposed || !device) { stats.readbackRejected++; return false; }
          var t = now(), free = null, i, rb, inflight = 0;
          for (i = 0; i < rbs.length; i++) {
            rb = rbs[i];
            /* 超时看门狗：在途超过时限的回读判死——销毁卡住的映射缓冲、原地换一块新的，旧回调迟到时按请求号对不上丢弃。
             * 一次卡住的 mapAsync 不会永久占住在途位（P0-02「长时间超时后的恢复」）。 */
            if (rb.state === "pending") {
              if (t - rb.t0 > ZU_GPU_MPM_READBACK_TIMEOUT_MS) {
                stats.timeouts++; fallback("readback-timeout");
                try { rb.buffer.destroy(); } catch (e) { }
                try { rb.buffer = device.createBuffer({ size: rawBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); rb.state = "free"; }
                catch (e) { rb.buffer = null; rb.state = "dead"; fallback("rebuffer-failed"); return false; }   /* 换不出新缓冲：这一槽永久停用，不再当空闲槽去拷贝 */
              } else { inflight++; }
            }
            if (rb.state === "free" && rb !== latestRb && !free) free = rb;
          }
          if (inflight >= ZU_GPU_MPM_READBACK_INFLIGHT) free = null;   /* 在途满：跳过不影响代际 */
          if (!free) { stats.readbackSkipped++; return false; }
          var has = !!(meta && Number.isSafeInteger(meta.stepId)), reqId = ++reqSeq, buf = free.buffer;
          free.meta.patchId = has ? meta.patchId : null; free.meta.stepId = has ? meta.stepId : -1;   /* 原地更新：meta 对象在调用方复用 */
          free.meta.requestId = reqId; free.meta.submittedAt = t;
          try {
            var enc = device.createCommandEncoder();
            enc.copyBufferToBuffer(r.buffers.particles, 0, buf, 0, rawBytes);
            device.queue.submit([enc.finish()]);
            free.state = "pending"; free.t0 = t;
            stats.readbackRequested++;
            buf.mapAsync(GPUMapMode.READ).then(function () {
              /* 这一次回读是否仍是这块缓冲上的当前请求（超时换缓冲后旧回调会迟到）。 */
              var mine = free.meta.requestId === reqId && free.buffer === buf, ok = false, k, sum = 0;
              if (mine && !dead && !disposed) {
                try {
                  var view = new Float32Array(buf.getMappedRange(0, rawBytes));
                  ok = zuGpuMpmUnpackPositions(view, ZU_GPU_MPM_PARTICLE_FLOATS, n, free.xy, free.mass);
                  if (ok && rawKeep) free.raw.set(view);
                } catch (e) { ok = false; }
                try { buf.unmap(); } catch (e) { }
                free.state = "free";
              }
              if (!mine) { stats.readbackRejected++; return; }   /* 迟到的旧回调／已卸载／设备已失：不读值 */
              if (ok) {   /* 质量对账：回读总质量必须等于上传总质量（GPU 不改质量；不符＝坏读或未初始化） */
                for (k = 0; k < n; k++) sum += free.mass[k];
                if (!(Math.abs(sum - massSum) <= 1e-5 * massSum)) ok = false;   /* GPU 不改质量，只容单精度往返误差 */
              }
              if (!ok) { stats.readbackRejected++; fallback("bad-readback"); return; }
              /* 不覆盖更新的已完成结果（乱序回调）。 */
              if (latest && latest.requestId > reqId) { stats.readbackRejected++; return; }
              var tDone = now();
              latest = { sessionEpoch: epoch, patchId: free.meta.patchId, physicsStepId: free.meta.stepId, requestId: reqId,
                submittedAt: free.meta.submittedAt, completedAt: tDone, pointCount: n, floatsPerPoint: ZU_GPU_MPM_XY_FLOATS,
                positions: free.xy, masses: free.mass, raw: rawKeep ? free.raw : null, rendered: false };
              latestRb = free;
              stats.readbacks++;
              stats.lastReadbackMs = tDone - free.t0;   /* SnowFX 5.2 R2：最近一次完成回读的往返延迟（AUTO 采样） */
              ringPush(lat, tDone - free.t0);
            }).catch(function () {
              /* 超时换缓冲后旧缓冲的回调、已释放／设备已失之后的 mapAsync 被拒，都是正常收尾，不算故障。 */
              var mine = free.meta.requestId === reqId && free.buffer === buf;
              if (mine) free.state = "free";
              if (!mine || released || dead || disposed) return;
              stats.errors++; fallback("map-failed");
            });
            return true;
          } catch (e) { free.state = "free"; stats.errors++; fallback("copy-failed"); return false; }
        },
        /* 新鲜度探查（不计任何消费）：集成方先判代际与新鲜度，决定用才取。 */
        peek: function () { return latest; },
        /* SnowFX 5.2 R2：最近一次 GPU 步提交耗时／完成回读往返（AUTO 采样；stats() 里同名镜像）。 */
        get lastSubmitMs() { return stats.lastSubmitMs; },
        get lastReadbackMs() { return stats.lastReadbackMs; },
        /* 取结果交给渲染（只代表「已选中」）；有效几何已提交由 noteRendered 另计，同一份结果只计一次。 */
        takeForRender: function () { if (latest) stats.takes++; return latest; },
        /* SnowFX 5.2 R2（P1-01）：渲染端提交几何后的回报记账。res 必须仍是当前 latest；report（48 的契约对象）
         * 再过一次 raxSnowRenderReportVerdict——防御性二道校验（第一道在 18），没有 48 分片的装载域退回最小
         * 内联校验。通过：geometrySubmissions 逐帧 +1、uniqueGeometryGenerations 按代际一次性 +1（genCounted
         * 一次性标记在 res 上）；不过：rejectedSubmissions +1 并记原因。返回是否被记为一次有效提交。 */
        noteRendered: function (res, report) {
          if (!res || res !== latest) { stats.rejectedSubmissions++; stats.lastRejectReason = "stale-result"; return false; }
          var ok = false, why = "no-report";
          if (!report) { ok = false; }
          else if (typeof raxSnowRenderReportVerdict === "function") {
            ok = raxSnowRenderReportVerdict(report, res) === true;
            why = ok ? "" : "verdict:" + (report.reason || "invalid");
          } else {   /* 无 48 分片：最小内联校验（与 Verdict 的核心条件对齐） */
            ok = report.submitted === true && report.valid === true && report.source === "gpu" && report.physicsStepId === res.physicsStepId;
            why = ok ? "" : "inline-check";
          }
          if (!ok) { stats.rejectedSubmissions++; stats.lastRejectReason = why; return false; }
          var contrib = report.contributingPointCount > 0 ? report.contributingPointCount : 0;
          stats.geometrySubmissions++;
          stats.contributingPointFrames += contrib;
          stats.visiblePoints = contrib;   /* 兼容别名，语义已换：最近一帧的贡献点数（不是回读点数） */
          if (!res.genCounted) {   /* 一个 physicsStepId 代际只在首帧进唯一计数 */
            res.genCounted = true; res.rendered = true;
            stats.uniqueGeometryGenerations++; stats.uniqueRendered++;
            stats.contributingPointsUnique += contrib;
          }
          return true;
        },
        stats: function () {
          return Object.assign({}, stats, { epoch: epoch, requestId: latest ? latest.requestId : 0,
            patchId: latest ? latest.patchId : null, physicsStepId: latest ? latest.physicsStepId : -1,
            ageMs: latest ? Math.max(0, now() - latest.completedAt) : null,
            readbackLatencyP95: ringP95(lat), submissionTimeP95: ringP95(sub),
            bufferBytes: bufferBytes, bufferCount: bufferKeys.length, inflight: rbs.filter(function (b) { return b.state === "pending"; }).length,
            dead: dead });
        },
        /* 设备丢失／自检失败（管理器 fail）：结果全部作废、缓冲随设备销毁——直接走完整释放，登记与诊断当场归零。
         * SnowFX 5.2（第三轮审查）：此前只标记失活，要等补丁管理器下一步调 dispose 才出册，中间 activeRunnerCount
         * ／activeBufferCount 还把一个已死 runner 记在账上。dispose 幂等，补丁管理器稍后再调是空操作。 */
        _kill: function () { runner.dispose(); },
        dispose: function () {
          if (released) return;
          released = true; dead = true; latest = null; latestRb = null;
          handOff(stats);
          var at = runners.indexOf(runner); if (at >= 0) runners.splice(at, 1);
          destroyBuffers(r);
          /* 超时换过的回读缓冲不在建时的表里，逐块销毁（destroy 幂等）。 */
          rbs.forEach(function (rb) { if (rb.buffer) { try { rb.buffer.destroy(); } catch (e) { } } });
        }
      };
      runners.push(runner);
      return runner;
    } catch (e) { return null; }
  }

  function dispose() {
    disposed = true;
    /* 释放顺序：先让在册 runner 作废并释放各自的缓冲，再销毁自检残留与独占设备。幂等；重复调用无副作用。 */
    runners.slice().forEach(function (rn) { try { rn.dispose(); } catch (e) { } });
    runners.length = 0;
    destroyBuffers(resources); resources = null;
    if (device) { try { device.destroy(); } catch (e) { } }
    device = null;
    report("idle");
  }

  /* 聚合诊断（低频读取；统计本体在热路径只做加法与固定容量环写入）。
   * SnowFX 5.2 R2（P1-01）：带出 19 侧新计数（新名），保留旧名 gpuUniqueRenderedGenCount（口径已换＝唯一代际）。 */
  function stats() {
    var out = { state: state, epoch: epoch, activeRunnerCount: runners.length, allocatedBufferBytes: 0, activeBufferCount: 0,
      gpuDispatchCount: 0, gpuPhysicsStepCount: 0, gpuReadbackRequestedCount: 0, gpuReadbackCompletedCount: 0,
      gpuReadbackSkippedCount: 0, gpuReadbackRejectedCount: 0, gpuUniqueRenderedGenCount: 0, gpuFallbackCount: 0, gpuFallbackReason: null,
      gpuGeometrySubmissions: 0, gpuUniqueGeometryGenerations: 0, gpuContributingPointFrames: 0, gpuContributingPointsUnique: 0,
      gpuRejectedSubmissions: 0, gpuLastSubmitMs: 0, gpuLastReadbackMs: 0 };
    out.gpuFallbackCount = handed.fallbackCount; out.gpuFallbackReason = handed.fallbackReason;
    runners.forEach(function (rn) {
      var s = rn.stats();
      out.allocatedBufferBytes += s.bufferBytes; out.activeBufferCount += s.bufferCount;
      out.gpuDispatchCount += s.dispatches; out.gpuPhysicsStepCount += s.physicsSteps;
      out.gpuReadbackRequestedCount += s.readbackRequested; out.gpuReadbackCompletedCount += s.readbacks;
      out.gpuReadbackSkippedCount += s.readbackSkipped; out.gpuReadbackRejectedCount += s.readbackRejected + s.timeouts;
      out.gpuUniqueRenderedGenCount += s.uniqueRendered; out.gpuFallbackCount += s.fallbackCount;
      out.gpuGeometrySubmissions += s.geometrySubmissions; out.gpuUniqueGeometryGenerations += s.uniqueGeometryGenerations;
      out.gpuContributingPointFrames += s.contributingPointFrames; out.gpuContributingPointsUnique += s.contributingPointsUnique;
      out.gpuRejectedSubmissions += s.rejectedSubmissions;
      if (s.lastSubmitMs > out.gpuLastSubmitMs) out.gpuLastSubmitMs = s.lastSubmitMs;         /* 活动runner的最近耗时取最大 */
      if (s.lastReadbackMs > out.gpuLastReadbackMs) out.gpuLastReadbackMs = s.lastReadbackMs;
      if (s.fallbackReason) out.gpuFallbackReason = s.fallbackReason;
    });
    return out;
  }

  return {
    probe: probe, selfTest: selfTest, createRunner: createRunner, dispose: dispose, stats: stats,
    get state() { return state; },
    get lastError() { return lastError; },
    get failCount() { return failCount; },
    get epoch() { return epoch; },
    get disposed() { return disposed; },
    PARTICLE_FLOATS: ZU_GPU_MPM_PARTICLE_FLOATS, PARTICLE_STRIDE: ZU_GPU_MPM_PARTICLE_STRIDE
  };
}
