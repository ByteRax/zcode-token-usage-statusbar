/* SnowFX 5.0 · 17-mpm-solver — 局部二维 MLS-MPM CPU 参考求解器（goal 专项十一；Stomakhin et al. 2013
 * "A Material Point Method for Snow" ＋ MLS-MPM/Hu et al. 2018 的网格化应力传递，APIC 仿射 transfer）。
 *
 * 定位：纯算法模块。不知道雪面、不知道铲斗、不知道 DOM——输入材料点与网格参数，输出一步后的材料点状态；
 * 区域生命周期、质量守恒账本、铲斗耦合由 18-mpm-patches 负责。GPU 路径（19）与本文件保持同一算法与单位制，
 * 以本实现为 CPU 参考解。
 *
 * 单位制（不要把论文的米制参数直接搬进来，goal 11.4）：
 *   长度＝CSS px；时间＝秒；质量＝无因次（粒子相对质量，ρ≈1 时 m≈V⁰；密度差异全部折进 Jp 硬化）。
 *   重力 980 px/s²；E 单位＝px²/s²，波速 c≈sqrt(E)：E=9e4 → c≈300 px/s，CFL 子步
 *   dt ≤ 0.4·dx/(c+maxSpeed)，dx≈3px 时典型子步 2–4 ms，一帧 3–6 子步。
 *
 * 离散约定（节点在格点上，权重与 dpos 严格同源）：
 *   节点 i 的物理位置＝i·dx；粒子格坐标 u＝x/dx，base＝floor(u)，f＝u−base∈[0,1)；
 *   邻居节点 base−1..base+2（4 候选），d＝u−node，权重 wN(d)（中心化二次 B-Spline），dpos_px＝−d·dx；
 *   任意 f 下非零权重恰 3 个且 Σw=1 严格成立（P2G 质量守恒的前提）；D⁻¹＝(4/dx²)·I。
 *
 * 网格动量（P2G，APIC＋应力合一）：gridMom += w·( m·v + m·C·dpos_px − dt·m·σ·D⁻¹·dpos_px )；
 * 量纲自检（m 无因次=px²）：m·v=m·px/s ✓；V⁰·σ·D⁻¹·dpos·dt = px²·(px²/s²)·(1/px)·s = px³/s ✓（2D 动量）。
 * G2P：v_p=Σw·v_i；C_p=(4/dx²)·Σw·v_i·dpos_pxᵀ；x+=dt·v；F=(I+dt·C)·F。
 *
 * 材料（goal 11.5 首发两种；Wet/Crust 稳定后再加）：有限应变弹塑性雪——F 的行列式走 log 域塑性
 * （log(Jp) 夹在 [−θc, +θs]，夹紧时 F 各向同性缩放回 Jp_new），硬化 E=E0·Jp^h（Stomakhin 的 ξ=log(Jp)）。
 * 应力用 2D 极分解 F=RS：P=2μ(F−R)Fᵀ+λ·ln(Je)·FFᵀ，Re 牛顿迭代 R←½(R+R⁻ᵀ)（≤3 步，退化兜底单位阵）。
 *
 * 数值防护（goal 11.5 必须处理项）：退化 F／负行列式→重置该粒子（安全岛）并计数；极小网格质量→跳过速度归一；
 *   粒子越界→钳回内域；非有限值→重置。全流程零分配（网格与粒子均为建时定容 TypedArray）。 */

var ZU_MPM_MATERIALS = {
  /* 新雪：松软、易压实、易翻滚——低硬度、宽塑性窗、强硬化。 */
  powder: { E0: 90000, nu: 0.2, thetaC: 0.03, thetaS: 0.009, hardening: 12 },
  /* 压实雪：更硬、屈服窗更窄、弱硬化（初始 Jp 可 <1 表示预压实）。 */
  packed: { E0: 160000, nu: 0.22, thetaC: 0.02, thetaS: 0.012, hardening: 7 }
};
var ZU_MPM_CFL = 0.4;   /* goal 11.8：dt ≤ C·dx/(waveSpeed+maxVelocity)，C=0.4 含二次样条频散余量 */
/* 2D 泊松比→拉梅系数（E、λ、μ 同为 px²/s²）。 */
function zuMpmLame(E, nu) { return { mu: E / (2 * (1 + nu)), lambda: E * nu / ((1 + nu) * (1 - 2 * nu)) }; }

/* 求解器工厂。gridW×gridH 个网格节点（≥8×4、≤256×128），dx＝网格间距 px（>0、≤64），
 * capacity＝材料点容量（8..65536，建后不变），groundY＝内域底部世界坐标（px，默认网格底）。 */
function zuMpmCreateSolver(opts) {
  if (!opts || typeof opts !== "object") throw new TypeError("invalid mpm options");
  var gridW = opts.gridW | 0, gridH = opts.gridH | 0;
  if (gridW < 8 || gridH < 4 || gridW > 256 || gridH > 128) throw new TypeError("invalid mpm grid");
  if (!Number.isFinite(opts.dx) || opts.dx <= 0 || opts.dx > 64) throw new TypeError("invalid mpm dx");
  var capacity = opts.capacity | 0;
  if (!Number.isSafeInteger(capacity) || capacity < 8 || capacity > 65536) throw new TypeError("invalid mpm capacity");
  var dx = opts.dx, invDx = 1 / dx, invDxSq4 = 4 * invDx * invDx;   /* D⁻¹ 的标量因子（各向同性） */
  var gravity = Number.isFinite(opts.gravity) ? opts.gravity : 980;
  var groundY = Number.isFinite(opts.groundY) ? opts.groundY : (gridH - 2) * dx;
  var groundFriction = Number.isFinite(opts.groundFriction) ? Math.max(0, Math.min(1, opts.groundFriction)) : 0.35;
  var Ng = gridW * gridH;
  var gridMass = new Float32Array(Ng), gridMomX = new Float32Array(Ng), gridMomY = new Float32Array(Ng);
  var gridVX = new Float32Array(Ng), gridVY = new Float32Array(Ng);
  /* 铲斗运动学边界（goal 11.6：车辆初始阶段运动学驱动）：竖直推雪线 x=bladeX、顶 y=bladeTop，
   * 以 bladeVx 匀速推进——穿越判据在网格归一化后覆写格点速度。 */
  var bladeX = Infinity, bladeTop = 0, bladeVx = 0;
  /* 材料点 SoA（行主序 2×2：[F00,F01,F10,F11]，与数学公式一一对应）。 */
  var px = new Float32Array(capacity * 2), pv = new Float32Array(capacity * 2);
  var pF = new Float32Array(capacity * 4), pC = new Float32Array(capacity * 4);
  var pJp = new Float32Array(capacity), pMat = new Uint8Array(capacity), pMass = new Float64Array(capacity);
  /* pMass 用 Float64：patch 的提取/回写账本闭环要求材料点质量无 Float32 舍入（V01 的 1e−5 守恒断言）。 */
  var pMu = new Float32Array(capacity), pLam = new Float32Array(capacity);
  var pThetaC = new Float32Array(capacity), pThetaS = new Float32Array(capacity), pHard = new Float32Array(capacity);
  var count = 0;
  var stats = { substeps: 0, resets: 0, maxSpeed: 0, minGridMass: 0, lastDt: 0, lastSubsteps: 0 };

  function refreshParticleLame(i) {
    var m = ZU_MPM_MATERIALS[pMat[i] === 1 ? "packed" : "powder"];
    var lame = zuMpmLame(m.E0, m.nu);
    pMu[i] = lame.mu; pLam[i] = lame.lambda;
    pThetaC[i] = m.thetaC; pThetaS[i] = m.thetaS; pHard[i] = m.hardening;
  }

  function resetParticle(i) {
    var o4 = i * 4;
    pv[i * 2] = 0; pv[i * 2 + 1] = 0;
    pF[o4] = 1; pF[o4 + 1] = 0; pF[o4 + 2] = 0; pF[o4 + 3] = 1;
    pC[o4] = 0; pC[o4 + 1] = 0; pC[o4 + 2] = 0; pC[o4 + 3] = 0;
    pJp[i] = 1;
    stats.resets++;
  }

  /* 2×2 极分解 F = R·S：牛顿迭代 R ← ½(R + R⁻ᵀ)，R⁻ᵀ = [[r11,−r10],[−r01,r00]]/det。 */
  function polarR(a, b, c, d, out) {
    var r0 = a, r1 = b, r2 = c, r3 = d;
    for (var iter = 0; iter < 3; iter++) {
      var det = r0 * r3 - r1 * r2;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-9) { r0 = 1; r1 = 0; r2 = 0; r3 = 1; break; }
      /* RᵀR − I 的偏差（收敛判据：非对角项）。 */
      var off = r0 * r2 + r2 * r0 + r1 * r3 + r3 * r1;
      if (Math.abs(off) < 1e-7) break;
      var h = 0.5;
      var t0 = r0 + r3 / det, t1 = r1 - r2 / det, t2 = r2 - r1 / det, t3 = r3 + r0 / det;
      r0 = h * t0; r1 = h * t1; r2 = h * t2; r3 = h * t3;
    }
    var detF = r0 * r3 - r1 * r2;
    /* !(detF >= 1e-9) 同时挡 NaN、负值与近零——负 det 开平方得 NaN（审查 GPU/CPU 同源发现）。 */
    if (!(detF >= 1e-9)) { out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 1; return; }
    var inv = 1 / Math.sqrt(detF);
    out[0] = r0 * inv; out[1] = r1 * inv; out[2] = r2 * inv; out[3] = r3 * inv;
  }

  var R = new Float32Array(4);

  /* 单个子步（goal 11.4 的 1–14 步；dt 由 suggestDt 按 CFL 选）。 */
  function substep(dt) {
    var i, o2, o4, gxx, gyy, node, w, wx, wy, ox;
    /* 1. 清空局部网格。 */
    gridMass.fill(0); gridMomX.fill(0); gridMomY.fill(0);
    /* 2–6. 应力与仿射动量、P2G（F 的形变更新与塑性在上一子步 G2P 完成）。 */
    for (i = 0; i < count; i++) {
      o2 = i * 2; o4 = i * 4;
      var x = px[o2], y = px[o2 + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) { resetParticle(i); continue; }
      var bx = x * invDx, by = y * invDx;
      var i0 = Math.floor(bx), j0 = Math.floor(by);
      var fx = bx - i0, fy = by - j0;   /* ∈[0,1) */
      if (i0 < 2 || j0 < 2 || i0 > gridW - 4 || j0 > gridH - 4) {
        /* 越界钳回内域（goal 11.5），本子步无贡献。钳到合法格的中心（floor 后恰为边界行），
         * 不能钳到边界值本身——floor(边界) 会再次越界，粒子从此每子步空转。 */
        px[o2] = Math.max(2.5 * dx, Math.min((gridW - 4 + 0.5) * dx, x));
        px[o2 + 1] = Math.max(2.5 * dx, Math.min(Math.min(groundY - 2 * dx, (gridH - 4 + 0.5) * dx), y));
        continue;
      }
      var a = pF[o4], b = pF[o4 + 1], c = pF[o4 + 2], d = pF[o4 + 3];   /* F=[[a,b],[c,d]] */
      polarR(a, b, c, d, R);
      var ra = R[0], rb = R[1], rc = R[2], rd = R[3];
      var J = a * d - b * c;
      if (!Number.isFinite(J) || Math.abs(J) < 1e-6) { resetParticle(i); continue; }
      var lnJ = Math.log(J > 0 ? J : -J);
      var stiff = Math.pow(pJp[i] > 0 ? pJp[i] : 1, pHard[i]);   /* E=E0·Jp^h（ξ=log Jp 的等价形） */
      var mu = pMu[i] * stiff, lambda = pLam[i] * stiff;
      var m = pMass[i];
      var FFt00 = a * a + b * b, FFt01 = a * c + b * d, FFt11 = c * c + d * d;
      /* P = 2μ(F−R)Fᵀ + λ·ln(J)·FFᵀ（行主序展开）。 */
      var P00 = 2 * mu * ((a - ra) * a + (b - rb) * b) + lambda * lnJ * FFt00;
      var P01 = 2 * mu * ((a - ra) * c + (b - rb) * d) + lambda * lnJ * FFt01;
      var P10 = 2 * mu * ((c - rc) * a + (d - rd) * b) + lambda * lnJ * FFt01;
      var P11 = 2 * mu * ((c - rc) * c + (d - rd) * d) + lambda * lnJ * FFt11;
      /* affine = m·C − dt·m·σ·D⁻¹（D⁻¹ 各向同性标量），P2G 时再乘 dpos_px。 */
      var A00 = m * pC[o4] - dt * m * invDxSq4 * P00;
      var A01 = m * pC[o4 + 1] - dt * m * invDxSq4 * P01;
      var A10 = m * pC[o4 + 2] - dt * m * invDxSq4 * P10;
      var A11 = m * pC[o4 + 3] - dt * m * invDxSq4 * P11;
      var mvx = m * pv[o2], mvy = m * pv[o2 + 1];
      for (gyy = -1; gyy <= 2; gyy++) {
        var dy2 = fy - gyy;   /* d＝粒子到节点的格距（节点 j0+gyy，位置 (j0+gyy)·dx） */
        wy = wN(dy2);
        if (wy <= 0) continue;
        var dpy = -dy2 * dx;
        ox = (j0 + gyy) * gridW;
        for (gxx = -1; gxx <= 2; gxx++) {
          var dx2 = fx - gxx;
          wx = wN(dx2);
          if (wx <= 0) continue;
          node = ox + i0 + gxx;
          w = wx * wy;
          var dpx = -dx2 * dx;
          gridMass[node] += w * m;
          gridMomX[node] += w * (mvx + A00 * dpx + A01 * dpy);
          gridMomY[node] += w * (mvy + A10 * dpx + A11 * dpy);
        }
      }
    }
    /* 7–10. 网格归一化、重力、边界与摩擦（地面行按 groundY 动态取——setGround 的 y 是物理地面）。 */
    var groundRow = Math.round(groundY * invDx);
    if (groundRow < 3) groundRow = 3; else if (groundRow > gridH - 1) groundRow = gridH - 1;
    var maxSp2 = 0, minMass = Infinity;
    for (gyy = 0; gyy < gridH; gyy++) {
      for (gxx = 0; gxx < gridW; gxx++) {
        node = gyy * gridW + gxx;
        var gm = gridMass[node];
        if (gm < 1e-9) { gridVX[node] = 0; gridVY[node] = 0; continue; }
        if (gm < minMass) minMass = gm;
        var vx = gridMomX[node] / gm, vy = gridMomY[node] / gm;
        vy += gravity * dt;
        if (gxx <= 1 || gxx >= gridW - 2) vx = 0;                      /* 侧墙 */
        if (gyy <= 1) vy = vy > 0 ? vy : 0;                            /* 顶棚只出不进 */
        /* 铲斗推雪线（运动学耦合）：线前方一格内的格点被钳到铲斗速度——不可穿透、切向随动。 */
        if (bladeVx !== 0 || bladeX !== Infinity) {
          var gxPx = gxx * dx;
          if (bladeVx > 0 ? (gxPx < bladeX && bladeX - gxPx <= 2.5 * dx) : (gxPx > bladeX && gxPx - bladeX <= 2.5 * dx)) {
            var nodeY = gyy * dx;
            if (nodeY >= bladeTop) { vx = bladeVx; vy = Math.min(0, vy * 0.2); }
          }
        }
        if (gyy >= groundRow - 1) {                                    /* 地面：法向不穿透＋库仑摩擦 */
          vy = vy < 0 ? vy : 0;
          vx *= 1 - groundFriction;
        }
        if (!Number.isFinite(vx) || !Number.isFinite(vy)) { vx = 0; vy = 0; }
        var sp2 = vx * vx + vy * vy;
        if (sp2 > maxSp2) maxSp2 = sp2;
        gridVX[node] = vx; gridVY[node] = vy;
      }
    }
    stats.minGridMass = minMass === Infinity ? 0 : minMass;
    /* 11–14. G2P：APIC 速度与仿射、位置积分、F 更新与 log 域塑性。 */
    for (i = 0; i < count; i++) {
      o2 = i * 2; o4 = i * 4;
      var X = px[o2], Y = px[o2 + 1];
      if (!Number.isFinite(X) || !Number.isFinite(Y)) { resetParticle(i); continue; }
      var bX = X * invDx, bY = Y * invDx;
      var ii0 = Math.floor(bX), jj0 = Math.floor(bY);
      var ffx = bX - ii0, ffy = bY - jj0;
      if (ii0 < 2 || jj0 < 2 || ii0 > gridW - 4 || jj0 > gridH - 4) { resetParticle(i); continue; }
      var nvx = 0, nvy = 0, c00 = 0, c01 = 0, c10 = 0, c11 = 0;
      for (gyy = -1; gyy <= 2; gyy++) {
        var dy3 = ffy - gyy;
        wy = wN(dy3);
        if (wy <= 0) continue;
        var dvy = -dy3 * dx;
        ox = (jj0 + gyy) * gridW;
        for (gxx = -1; gxx <= 2; gxx++) {
          var dx3 = ffx - gxx;
          wx = wN(dx3);
          if (wx <= 0) continue;
          node = ox + ii0 + gxx;
          w = wx * wy;
          var dvx = -dx3 * dx;
          var gvx = gridVX[node], gvy = gridVY[node];
          nvx += w * gvx; nvy += w * gvy;
          c00 += w * gvx * dvx; c01 += w * gvx * dvy;
          c10 += w * gvy * dvx; c11 += w * gvy * dvy;
        }
      }
      c00 *= invDxSq4; c01 *= invDxSq4; c10 *= invDxSq4; c11 *= invDxSq4;
      /* 形变梯度显式积分的稳定性限幅：|C|谱半径 ≤ 0.9/dt（I+dt·C 才保持正定）。
       * 堆底挤压点的瞬时速度梯度可远超波速比，不钳则 F 翻转→det 塌缩→安全岛频繁重置。 */
      var cNorm = Math.sqrt(c00 * c00 + c01 * c01 + c10 * c10 + c11 * c11);
      var cCap = 0.9 / dt;
      if (cNorm > cCap) { var cSc = cCap / cNorm; c00 *= cSc; c01 *= cSc; c10 *= cSc; c11 *= cSc; }
      pv[o2] = nvx; pv[o2 + 1] = nvy;
      pC[o4] = c00; pC[o4 + 1] = c01; pC[o4 + 2] = c10; pC[o4 + 3] = c11;
      px[o2] = X + nvx * dt; px[o2 + 1] = Y + nvy * dt;
      /* F = (I + dt·∇v)·F，随后 log 域塑性：Jp_trial = Jp·det(F)，夹紧即各向同性缩放 F。 */
      var g00 = 1 + dt * c00, g01 = dt * c01, g10 = dt * c10, g11 = 1 + dt * c11;
      var nF00 = g00 * pF[o4] + g01 * pF[o4 + 2];
      var nF01 = g00 * pF[o4 + 1] + g01 * pF[o4 + 3];
      var nF10 = g10 * pF[o4] + g11 * pF[o4 + 2];
      var nF11 = g10 * pF[o4 + 1] + g11 * pF[o4 + 3];
      var detT = nF00 * nF11 - nF01 * nF10;
      if (!Number.isFinite(detT) || Math.abs(detT) < 1e-6) { resetParticle(i); continue; }
      var jpTrial = (pJp[i] > 0 ? pJp[i] : 1) * detT;
      var lnJp = Math.log(jpTrial > 1e-9 ? jpTrial : 1e-9);
      var clamped = false;
      if (lnJp < -pThetaC[i]) { lnJp = -pThetaC[i]; clamped = true; }
      else if (lnJp > pThetaS[i]) { lnJp = pThetaS[i]; clamped = true; }
      pJp[i] = Math.exp(lnJp);
      if (clamped) {
        var s0 = Math.sqrt(pJp[i] / jpTrial);
        nF00 *= s0; nF01 *= s0; nF10 *= s0; nF11 *= s0;
      }
      pF[o4] = nF00; pF[o4 + 1] = nF01; pF[o4 + 2] = nF10; pF[o4 + 3] = nF11;
    }
    stats.substeps++; stats.lastDt = dt;
    var ms2 = 0;
    for (i = 0; i < count; i++) {
      o2 = i * 2;
      var s2 = pv[o2] * pv[o2] + pv[o2 + 1] * pv[o2 + 1];
      if (s2 > ms2) ms2 = s2;
    }
    stats.maxSpeed = Math.sqrt(ms2);
    return 0;
  }

  /* 中心化二次 B-Spline（节点在 i·dx；d＝粒子格坐标−节点格坐标）：
   * |d|<0.5 → 0.75−d²；[0.5,1.5) → 0.5(1.5−|d|)²；其余 0。4 节点循环下任意位置 Σw=1 严格成立。 */
  function wN(d) {
    var a = d < 0 ? -d : d;
    if (a < 0.5) return 0.75 - a * a;
    if (a < 1.5) { var t = 1.5 - a; return 0.5 * t * t; }
    return 0;
  }

  /* CFL 子步计划（goal 11.8：不无限追帧，超过 maxSubsteps 就用更大 dt——高负载时由 18 层降档）。
   * 波速上限取最硬材料的 c=sqrt(E0·Jp_max^h)，Jp 夹紧上界 e^{θs}（硬化因子实际只有 ≈1.09–1.11）。 */
  function suggestDt(frameDt, maxSubsteps) {
    var waveMax = 0, key;
    for (key in ZU_MPM_MATERIALS) {
      var mm = ZU_MPM_MATERIALS[key];
      var cE = mm.E0 * Math.exp(mm.hardening * mm.thetaS);
      if (cE > waveMax) waveMax = cE;
    }
    var wave = Math.sqrt(waveMax);
    var dtMax = ZU_MPM_CFL * dx / (wave + stats.maxSpeed);
    var cap = Number.isFinite(maxSubsteps) && maxSubsteps > 0 ? maxSubsteps : 6;
    var n = Math.ceil(frameDt / dtMax);
    if (n < 1) n = 1;
    if (n > cap) n = cap;
    return { substeps: n, dt: Math.min(frameDt / n, dtMax) };
  }

  return {
    get count() { return count; },
    get capacity() { return capacity; },
    get gridW() { return gridW; },
    get gridH() { return gridH; },
    get dx() { return dx; },
    get groundY() { return groundY; },
    stats: function () {
      return { substeps: stats.substeps, lastSubsteps: stats.lastSubsteps, resets: stats.resets, maxSpeed: stats.maxSpeed, minGridMass: stats.minGridMass, lastDt: stats.lastDt, particles: count };
    },
    /* 材料点写入（区域激活一次性灌入；i<count 之外时扩 count）。 */
    setParticle: function (i, x, y, vx, vy, mass, matId, Jp) {
      if (!Number.isSafeInteger(i) || i < 0 || i >= capacity) throw new RangeError("mpm particle index");
      if (![x, y, vx, vy, mass].every(function (v) { return Number.isFinite(v); }) || mass <= 0) throw new TypeError("mpm particle values");
      var o4 = i * 4;
      px[i * 2] = x; px[i * 2 + 1] = y; pv[i * 2] = vx; pv[i * 2 + 1] = vy;
      pF[o4] = 1; pF[o4 + 1] = 0; pF[o4 + 2] = 0; pF[o4 + 3] = 1;
      pC[o4] = 0; pC[o4 + 1] = 0; pC[o4 + 2] = 0; pC[o4 + 3] = 0;
      pJp[i] = Number.isFinite(Jp) && Jp > 0 ? Jp : 1;
      pMat[i] = matId === 1 ? 1 : 0;
      pMass[i] = mass;
      refreshParticleLame(i);
      if (i >= count) count = i + 1;
    },
    /* 交换删除（drain 时的批量出料）；返回被删粒子的快照供质量结算。 */
    removeAt: function (i) {
      if (!Number.isSafeInteger(i) || i < 0 || i >= count) throw new RangeError("mpm particle index");
      var o4 = i * 4;
      var snap = { x: px[i * 2], y: px[i * 2 + 1], vx: pv[i * 2], vy: pv[i * 2 + 1], mass: pMass[i], jp: pJp[i], mat: pMat[i] };
      var last = count - 1;
      if (i !== last) {
        var l2 = last * 2, l4 = last * 4;
        px[i * 2] = px[l2]; px[i * 2 + 1] = px[l2 + 1]; pv[i * 2] = pv[l2]; pv[i * 2 + 1] = pv[l2 + 1];
        pF[o4] = pF[l4]; pF[o4 + 1] = pF[l4 + 1]; pF[o4 + 2] = pF[l4 + 2]; pF[o4 + 3] = pF[l4 + 3];
        pC[o4] = pC[l4]; pC[o4 + 1] = pC[l4 + 1]; pC[o4 + 2] = pC[l4 + 2]; pC[o4 + 3] = pC[l4 + 3];
        pJp[i] = pJp[last]; pMat[i] = pMat[last]; pMass[i] = pMass[last];
        pMu[i] = pMu[last]; pLam[i] = pLam[last]; pThetaC[i] = pThetaC[last]; pThetaS[i] = pThetaS[last]; pHard[i] = pHard[last];
      }
      count--;
      return snap;
    },
    clear: function () { count = 0; },
    /* 紧凑读出（goal 11.4 第 16 步；调用方复用自己的数组）。 */
    readPositions: function (out) { var n = count * 2; for (var k = 0; k < n; k++) out[k] = px[k]; return count; },
    readVelocities: function (out) { var n = count * 2; for (var k = 0; k < n; k++) out[k] = pv[k]; return count; },
    readMasses: function (out) { for (var k = 0; k < count; k++) out[k] = pMass[k]; return count; },
    readDensityJp: function (out) { for (var k = 0; k < count; k++) out[k] = pJp[k]; return count; },
    totalMass: function () { var s = 0; for (var k = 0; k < count; k++) s += pMass[k]; return s; },
    /* 步进：返回本帧实际子步数。 */
    step: function (frameDt, maxSubsteps) {
      if (!Number.isFinite(frameDt) || frameDt <= 0 || frameDt > 0.25) throw new TypeError("invalid mpm frameDt");
      var plan = suggestDt(frameDt, maxSubsteps);
      for (var s = 0; s < plan.substeps; s++) substep(plan.dt);
      stats.lastSubsteps = plan.substeps;
      return plan.substeps;
    },
    /* 固定子步接口（SnowFX 5.1，goal 12.3）：GPU 对照专用——不经过 CFL 建议，frameDt 平分为
     * 恰好 substeps 步，与 GPU 侧自检消费同一条时间步计划（GPU: 8 子步 × dt=1/480）。 */
    stepFixed: function (frameDt, substeps) {
      if (!Number.isFinite(frameDt) || frameDt <= 0 || frameDt > 0.25 ||
          !Number.isSafeInteger(substeps) || substeps < 1 || substeps > 4096) throw new TypeError("invalid mpm fixed step");
      var dt = frameDt / substeps;
      for (var s = 0; s < substeps; s++) substep(dt);
      stats.lastSubsteps = substeps;
      return substeps;
    },
    suggestDt: suggestDt,
    /* 铲斗/地面等外部边界的参数口（18 层每帧更新；本层只消费 groundY/friction）。 */
    setGround: function (y, friction) {
      if (Number.isFinite(y) && y > dx) groundY = y;
      if (Number.isFinite(friction)) groundFriction = Math.max(0, Math.min(1, friction));
    },
    /* 铲斗推雪线（goal 11.6 运动学耦合）：x＝线位置 px、top＝斗顶 y、vx＝推进速度（0 或 Infinity＝撤销）。 */
    setBlade: function (x, top, vx) {
      if (x === Infinity || x === null || (Number.isFinite(x) && Number.isFinite(vx))) {
        bladeX = Number.isFinite(x) ? x : Infinity;
        bladeTop = Number.isFinite(top) ? top : 0;
        bladeVx = Number.isFinite(vx) ? vx : 0;
      }
    },
    /* 调试钩子（goal 十七：显示局部网格用，生产热路径不调用）。 */
    debugGrid: function () { return { mass: gridMass, vx: gridVX, vy: gridVY, w: gridW, h: gridH, dx: dx }; }
  };
}
