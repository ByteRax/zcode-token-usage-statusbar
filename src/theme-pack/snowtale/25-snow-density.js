/* SnowFX 5.2 R2 · 25-snow-density — 局部二维密度场（纯 CPU，不依赖 Pixi／DOM）。
 *
 * 把 MPM 材料点（18 的补丁视图，区域局部坐标、y 向下）投影成补丁窗口（96×patchHeight px）内的一张
 * 小密度场，供 26 以等密度轮廓（GPU 阈值面片或 Marching Squares）表达「同一 x 下的多段雪体」：向前
 * 翻卷、悬空雪块、内部空隙、铲斗上方破碎雪舌——一维逐列轮廓（39）表达不了这些。物理网格（17 的
 * 48×24、dx 2.5）与这里的渲染密度网格完全分离；本分片对求解器只读、不回写任何物理量。
 *
 * 投影：双线性 tent 核（支撑＝布点格距 5×3px）。初始密铺（列距 5px、层距 3px、每点 15px² 面积×密度 1）
 * 下 tent 对格点是单位分解——每个采样点 ΣT＝1，ρ≡1 精确成立（不管采样网格怎么错位），压缩 >1、
 * 疏松 <1——这就是「静止密度归一」的解析基础。边界补偿在同一步完成：参考权重
 * W0(cell)=∫核∩域∩非铲面（闭式截断积分，铲面占用按每格被占份额折减），ρ=Σm·T/W0——域边缘核被截断
 * 多少、铲面背后被铲斗占掉多少，参考权重就少多少，剩余材料点不会被读成稀疏。转交铲斗的车后点不投影
 * （与 39／18 同一条铲面线）。纯视觉雪粉（质量 ≤0）不进质量账本。
 *
 * 通道（固定容量 TypedArray，最大档 80×48）：density／smooth（3×3 平滑后）／momX／momY（有 velocities
 * 才填，缺省 0；顺动量方向的核拉伸在投影里做——松散雪「贴着飞散颗粒拉长」进共享的场，两条后端同时
 * 受益）／matW（有 compact／velocities 才填的活动度 0..1，缺省 0）。velocityVariance 不做（可选件；
 * 动量均值已够飞散提亮用，省一遍热路径）。
 *
 * 轮廓：Marching Squares（padded −1 边界 → 贴域边的轮廓自动沿边界闭合），有向段统一方向、
 * 按格边直接寻址链接成闭合环（每条格边对每个阈值至多被穿越一次，无需哈希）；5／10 歧义用四角均值
 * ≥level 判连通，逐帧确定、不随机。小孤立区与数量预算在掩码阶段处理（连通分量面积 ≥3px²、实体层
 * ≤24 环），取轮廓前剔除；环绕序天然统一：外环正（屏幕顺时针）、孔环负——孔洞靠 evenodd／非零绕序。
 *
 * 热路径零分配：全部缓冲挂在 field 上按最大档一次分配，逐帧只写前缀。 */

var RAX_SNOW_DENSITY_TIERS = [
  { name: "low", cols: 32, rows: 20 },
  { name: "balanced", cols: 48, rows: 32 },
  { name: "high", cols: 64, rows: 40 },
  { name: "overload", cols: 80, rows: 48 }
];
var RAX_SNOW_DENSITY_MAX_COLS = 80, RAX_SNOW_DENSITY_MAX_ROWS = 48;
/* 双线性 tent 核（支撑＝布点格距 5×3px）：对密铺格点它是单位分解——初始密铺状态下每个采样点
 * Σ T＝1、ρ≡1（精确，不管格与采样网格怎么错位），压缩 >1、疏松 <1；这是「静止密度归一」的
 * 解析基础，比宽平滑核的连续近似（离散采样误差 O(1)）可靠。 */
var RAX_SNOW_DENSITY_KERNEL_X = 5, RAX_SNOW_DENSITY_KERNEL_Y = 3;
/* 等值线阈值（ρ，密铺=1）：hi 实体主体、mid 翻卷层、lo 松散雪尖；lo 层的独立小连通块＝飞离碎雪。
 * 孤立单点的锥形质量经 3×3 平滑后峰值 ~0.45——落在 mid/lo 带（松散雪尖），不成实体。 */
var RAX_SNOW_DENSITY_HI = 0.62, RAX_SNOW_DENSITY_MID = 0.40, RAX_SNOW_DENSITY_LO = 0.22;
var RAX_SNOW_DENSITY_RHO_MAX = 4;              /* ρ 饱和（重叠／高压实不把场推爆） */
var RAX_SNOW_DENSITY_MOM_CLAMP = 900;          /* 动量通道钳制（px/s）：极端速度不产生 NaN／Inf */
var RAX_SNOW_DENSITY_MIN_RING_AREA = 3;        /* px²：连通区面积下限（面积 <3px² 的小环不成） */
var RAX_SNOW_DENSITY_MAX_SOLID_RINGS = 24;     /* 实体层轮廓预算 */
var RAX_SNOW_DENSITY_MAX_LEVEL_RINGS = 36;     /* mid／lo 层轮廓预算 */
var RAX_SNOW_DENSITY_STRETCH_FROM = 80;        /* px/s：超过它才开始顺动量拉伸核 */
var RAX_SNOW_DENSITY_STRETCH_SPAN = 700;       /* 拉伸量到这个速度差线性封顶 */
var RAX_SNOW_DENSITY_MAX_POINTS = 1024;
var RAX_SNOW_DENSITY_LEVELS = [RAX_SNOW_DENSITY_LO, RAX_SNOW_DENSITY_MID, RAX_SNOW_DENSITY_HI];   /* 模块常量：热路径不建数组 */

/* 档位 → 网格档（RAX_SNOW_DENSITY_TIERS 下标）。quality 是 44 的阶梯（0 full…3 simple-material）；
 * quality 3 时 26 走一维回退、不取这份场，这里回最小档兜底。点数接近上限升「极端重载」档 80×48：
 * 材料点摊得开，更细的格子才分得清多段结构。 */
function raxSnowDensityTier(quality, pointCount) {
  var q = typeof quality === "number" && quality === quality ? Math.max(0, Math.min(3, Math.floor(quality))) : 1;
  if (q === 0) return (pointCount | 0) > 700 ? 3 : 2;
  if (q === 1) return 1;
  return 0;
}

/* 场对象：按最大档一次性分配。 */
function raxSnowDensityFieldCreate() {
  var cells = RAX_SNOW_DENSITY_MAX_COLS * RAX_SNOW_DENSITY_MAX_ROWS;
  var nx = RAX_SNOW_DENSITY_MAX_COLS + 2, ny = RAX_SNOW_DENSITY_MAX_ROWS + 2;
  var field = {
    ok: false, solid: false, cols: 0, rows: 0, cellW: 0, cellH: 0, W: 0, H: 0,
    wx0: 0, wyTop: 0, floorY: 0, patchHeight: 0, dir: 1,
    density: new Float32Array(cells), smooth: new Float32Array(cells), tmp: new Float32Array(cells),
    momX: new Float32Array(cells), momY: new Float32Array(cells), matW: new Float32Array(cells),
    masked: new Uint8Array(cells), kept: new Uint8Array(cells), keptAny: new Uint8Array(cells),
    label: new Int32Array(cells), stack: new Int32Array(cells),
    compArea: new Float32Array(64), compOrder: new Int32Array(64), compKeep: new Uint8Array(64),
    wx: new Float32Array(RAX_SNOW_DENSITY_MAX_COLS), wy: new Float32Array(RAX_SNOW_DENSITY_MAX_ROWS),
    primaryCell: new Int32Array(RAX_SNOW_DENSITY_MAX_POINTS), contrib: new Uint8Array(RAX_SNOW_DENSITY_MAX_POINTS),
    msValue: new Float32Array(nx * ny),
    bounds: { x0: 0, y0: 0, x1: 0, y1: 0 },
    /* Marching Squares 工作区（sink 契约见 raxSnowDensityMarch）。 */
    sink: {
      sx: 1, sy: 1, ox: 0, oy: 0, truncated: false,
      segCap: 2048, segCount: 0, fromEdge: new Int32Array(2048), toEdge: new Int32Array(2048), tStart: new Float32Array(2048),
      consumed: new Uint8Array(2048),
      ptCap: 4096, pointCount: 0, points: new Float32Array(8192),
      ringCap: 96, ringCount: 0, ringStart: new Int32Array(96), ringLen: new Int32Array(96), ringClosed: new Uint8Array(96),
      edgeCap: 16384, edgeNext: new Int32Array(16384)
    },
    /* 轮廓输出：26 的两条绘制路径与回报共读这一份；rings 按 level 升序（lo=0→mid=1→hi=2）。points 与
     * sink.points 是同一块缓冲（零拷贝）。 */
    contours: { count: 0, pointCount: 0, points: null, rings: [], solidArea: 0, crestArea: 0, netL: 0, netM: 0, netH: 0 }
  };
  for (var i = 0; i < 96; i++) field.contours.rings.push({ level: 0, start: 0, n: 0, area: 0, wind: 0, hole: 0, closed: true, x0: 0, y0: 0, x1: 0, y1: 0 });
  field.contours.points = field.sink.points;
  return field;
}

/* tent（1−|x|/R）的从 0 起的有符号积分：G(x)=x−x|x|/(2R)，G(R)=R/2，全积分＝R。 */
function raxSnowTentInt(x, R) {
  if (x <= -R) return -R / 2;
  if (x >= R) return R / 2;
  return x - x * (x < 0 ? -x : x) / (2 * R);
}
/* 核在 [lo,hi] 上的截断积分（域边缘补偿的闭式解）。 */
function raxSnowKernelSpan(xc, R, lo, hi) {
  var a = Math.max(lo, xc - R), b = Math.min(hi, xc + R);
  if (b <= a) return 0;
  return raxSnowTentInt(b - xc, R) - raxSnowTentInt(a - xc, R);
}

/* 投影：patch 视图 → field。坏视图返回 null（field.ok 置 false），绝不抛。quality＝44 阶梯 0..3。 */
function raxSnowDensityBuild(field, patch, quality) {
  field.ok = false; field.solid = false;
  if (!field || !patch) return null;
  var n = patch.count | 0;
  if (!(n >= 0)) n = 0;
  if (n > RAX_SNOW_DENSITY_MAX_POINTS) n = RAX_SNOW_DENSITY_MAX_POINTS;
  var pos = patch.positions;
  if (!pos || pos.length < n * 2) n = pos ? Math.max(0, Math.floor(pos.length / 2)) : 0;
  var x0 = patch.x0, W = patch.x1 - patch.x0, H = patch.patchHeight, floorY = patch.floorY;
  if (!(W >= 4 && W <= 512 && H >= 4 && H <= 256) || !Number.isFinite(x0) || !Number.isFinite(floorY)) return null;
  var tier = raxSnowDensityTier(quality, n), t = RAX_SNOW_DENSITY_TIERS[tier];
  var cols = t.cols, rows = t.rows, cellW = W / cols, cellH = H / rows, cells = cols * rows;
  var density = field.density, momX = field.momX, momY = field.momY, matW = field.matW, masked = field.masked;
  field.keptAny.fill(0, 0, cells);
  var i, c, r;
  for (i = 0; i < cells; i++) { density[i] = 0; momX[i] = 0; momY[i] = 0; matW[i] = 0; masked[i] = 0; }
  for (i = 0; i < RAX_SNOW_DENSITY_MAX_POINTS; i++) field.contrib[i] = 0;
  field.cols = cols; field.rows = rows; field.cellW = cellW; field.cellH = cellH;
  field.W = W; field.H = H; field.wx0 = x0; field.wyTop = floorY - H; field.floorY = floorY;
  field.dir = patch.dir >= 0 ? 1 : -1;
  /* 参考权重（静止密铺的核截断积分）：只依赖网格几何，闭式解两行。 */
  var wx = field.wx, wy = field.wy;
  for (c = 0; c < cols; c++) wx[c] = raxSnowKernelSpan((c + 0.5) * cellW, RAX_SNOW_DENSITY_KERNEL_X, 0, W);
  for (r = 0; r < rows; r++) wy[r] = raxSnowKernelSpan((r + 0.5) * cellH, RAX_SNOW_DENSITY_KERNEL_Y, 0, H);
  /* 铲面（与 39／18 同一条线：faceX = bladeX − dir·min(max(0,H−ly), bladeH)·tan）。 */
  var bx = patch.bladeX, hasBlade = Number.isFinite(bx);
  var tan = Number.isFinite(patch.bladeTan) && patch.bladeTan > 0 ? patch.bladeTan : 0.58;
  var bh = Number.isFinite(patch.bladeH) && patch.bladeH > 0 ? patch.bladeH : 26;
  var dir = field.dir;
  var primary = field.primaryCell;
  var vel = patch.velocities, hasVel = !!vel && vel.length >= n * 2;
  var comp = patch.compact, hasComp = !!comp && comp.length >= n;
  var KX = RAX_SNOW_DENSITY_KERNEL_X, KY = RAX_SNOW_DENSITY_KERNEL_Y;
  for (i = 0; i < n; i++) {
    primary[i] = -1;
    var lx = pos[i * 2], ly = pos[i * 2 + 1];
    if (!(lx >= -KX && lx <= W + KX && ly >= -KY && ly <= H + KY)) continue;   /* 非有限／越界（核够不到域）不投 */
    if (hasBlade) {
      var faceX = bx - dir * Math.min(Math.max(0, H - ly), bh) * tan;
      if (dir * (lx - faceX) < 0) continue;                                     /* 已转交铲斗的车后点不投影 */
    }
    var m = patch.masses && patch.masses.length > i && Number.isFinite(patch.masses[i]) ? patch.masses[i] : 0;
    if (!(m > 0)) continue;                                                     /* 纯视觉雪粉／坏质量不进账本 */
    var vx = 0, vy = 0, speed = 0;
    if (hasVel) {
      var tvx = vel[i * 2], tvy = vel[i * 2 + 1];
      if (Number.isFinite(tvx) && Number.isFinite(tvy)) { vx = tvx; vy = tvy; speed = Math.sqrt(vx * vx + vy * vy); }
    }
    /* 顺动量拉伸核：松散雪在共享场里被拉长，等值线与阈值面片同时表达「随动量方向拉伸」。 */
    var ax = 0, ay = 0, alongR = KX, perpR = KY, areaK = 1, stretched = speed > RAX_SNOW_DENSITY_STRETCH_FROM;
    if (stretched) {
      var st = Math.min(1, (speed - RAX_SNOW_DENSITY_STRETCH_FROM) / RAX_SNOW_DENSITY_STRETCH_SPAN);
      alongR = KX * (1 + 0.9 * st); perpR = KY * (1 - 0.25 * st);
      ax = vx / speed; ay = vy / speed;
      areaK = (KX * KY) / (alongR * perpR);   /* 保持 ∫∫=1：拉伸不虚增质量 */
    }
    var halfX = stretched ? Math.abs(ax) * alongR + Math.abs(ay) * perpR : alongR;
    var halfY = stretched ? Math.abs(ay) * alongR + Math.abs(ax) * perpR : perpR;
    var gx = lx / cellW - 0.5, gy = ly / cellH - 0.5;
    var c0 = Math.ceil(gx - halfX / cellW), c1 = Math.floor(gx + halfX / cellW);
    var r0 = Math.ceil(gy - halfY / cellH), r1 = Math.floor(gy + halfY / cellH);
    if (c0 < 0) c0 = 0;
    if (c1 > cols - 1) c1 = cols - 1;
    if (r0 < 0) r0 = 0;
    if (r1 > rows - 1) r1 = rows - 1;
    var u = hasComp ? 0.5 + 0.5 * (comp.length > i && Number.isFinite(comp[i]) ? Math.max(0, Math.min(1, comp[i])) : 0.5) : 0.5;
    if (hasVel && speed > 0) u = 0.5 * u + 0.5 * Math.min(1, speed / 450);
    var best = 1e-9, bestCell = -1;
    for (r = r0; r <= r1; r++) {
      var dy = (gy - r) * cellH, rowOff = r * cols;
      for (c = c0; c <= c1; c++) {
        var dx = (gx - c) * cellW, w;
        if (stretched) {
          var al = dx * ax + dy * ay, pe = dy * ax - dx * ay;
          var ua = al / alongR, up = pe / perpR;
          var aAbs = ua < 0 ? -ua : ua, pAbs = up < 0 ? -up : up;
          if (aAbs >= 1 || pAbs >= 1) continue;
          w = (1 - aAbs) * (1 - pAbs) * areaK;
        } else {
          var ux = dx / KX, uy = dy / KY;
          var xAbs = ux < 0 ? -ux : ux, yAbs = uy < 0 ? -uy : uy;
          if (xAbs >= 1 || yAbs >= 1) continue;
          w = (1 - xAbs) * (1 - yAbs);
        }
        var idx = rowOff + c, mw = m * w;
        density[idx] += mw;
        if (hasVel) { momX[idx] += mw * vx; momY[idx] += mw * vy; }
        if (hasComp || hasVel) matW[idx] += mw * u;
        if (w > best) { best = w; bestCell = idx; }
      }
    }
    primary[i] = bestCell;
  }
  /* 归一化：ρ=Σm·K/W0；W0≈0 的格（被铲斗完全占住）记 masked，轮廓视作域外。 */
  for (r = 0; r < rows; r++) {
    var yT = r * cellH;
    var fT = hasBlade ? Math.min(Math.max(0, H - yT), bh) * tan : 0;
    var fB = hasBlade ? Math.min(Math.max(0, H - yT - cellH), bh) * tan : 0;
    for (c = 0; c < cols; c++) {
      var idx2 = r * cols + c, W0 = wx[c] * wy[r];
      if (hasBlade) {
        var xL = c * cellW, xR = xL + cellW;
        var faceT = bx - dir * fT, faceB = bx - dir * fB;
        var spanT = dir > 0 ? faceT - xL : xR - faceT;
        var spanB = dir > 0 ? faceB - xL : xR - faceB;
        if (spanT < 0) spanT = 0; else if (spanT > cellW) spanT = cellW;
        if (spanB < 0) spanB = 0; else if (spanB > cellW) spanB = cellW;
        W0 *= 1 - 0.5 * (spanT + spanB) / cellW;
      }
      if (W0 < 1e-4) { density[idx2] = 0; momX[idx2] = 0; momY[idx2] = 0; matW[idx2] = 0; masked[idx2] = 1; continue; }
      var rho = density[idx2] / W0;
      if (!(rho > 0)) rho = 0; else if (rho > RAX_SNOW_DENSITY_RHO_MAX) rho = RAX_SNOW_DENSITY_RHO_MAX;
      density[idx2] = rho;
      /* 动量／活动度是「按质量加权的均值」：除以这一格的原始质量（ρ·W0），不是 ρ——否则域边缘
       * （W0<1）的速度会被同比例低估，飞散提亮在补丁边上一圈失效。 */
      var rawMass = rho * W0;
      if (momX[idx2] !== 0) momX[idx2] = Math.max(-RAX_SNOW_DENSITY_MOM_CLAMP, Math.min(RAX_SNOW_DENSITY_MOM_CLAMP, momX[idx2] / rawMass));
      if (momY[idx2] !== 0) momY[idx2] = Math.max(-RAX_SNOW_DENSITY_MOM_CLAMP, Math.min(RAX_SNOW_DENSITY_MOM_CLAMP, momY[idx2] / rawMass));
      if (matW[idx2] !== 0) matW[idx2] = Math.max(0, Math.min(1, matW[idx2] / rawMass));
    }
  }
  /* 3×3 [1 2 1]²/16 两趟可分离平滑（抑制核采样的格间条纹与逐帧拓扑闪烁），边缘钳位。
   * 必须先完整做水平趟再走垂直趟——单缓冲逐行融合会把「下一行还没写」的旧值读进结果。 */
  var smooth = field.smooth, tmp = field.tmp;
  for (r = 0; r < rows; r++) {
    var off = r * cols;
    for (c = 0; c < cols; c++) {
      var cl = c > 0 ? c - 1 : 0, cr = c < cols - 1 ? c + 1 : cols - 1;
      tmp[off + c] = 0.25 * density[off + cl] + 0.5 * density[off + c] + 0.25 * density[off + cr];
    }
  }
  for (r = 0; r < rows; r++) {
    var off2 = r * cols, offL = r > 0 ? off2 - cols : off2, offR = r < rows - 1 ? off2 + cols : off2;
    for (c = 0; c < cols; c++) smooth[off2 + c] = 0.25 * tmp[offL + c] + 0.5 * tmp[off2 + c] + 0.25 * tmp[offR + c];
  }
  /* 包络（局部 px）与「有实体」（实体净面积过 48 的 P1 阈值才算；build 里先给一次初判，
   * 轮廓阶段用保留区净面积覆写）。 */
  var bMinX = 1e9, bMinY = 1e9, bMaxX = -1e9, bMaxY = -1e9, hiCells = 0;
  for (r = 0; r < rows; r++) for (c = 0; c < cols; c++) {
    var idx3 = r * cols + c;
    if (density[idx3] >= RAX_SNOW_DENSITY_HI) hiCells++;
    if (smooth[idx3] >= RAX_SNOW_DENSITY_LO) {
      var px0 = c * cellW, py0 = r * cellH;
      if (px0 < bMinX) bMinX = px0;
      if (px0 + cellW > bMaxX) bMaxX = px0 + cellW;
      if (py0 < bMinY) bMinY = py0;
      if (py0 + cellH > bMaxY) bMaxY = py0 + cellH;
    }
  }
  field.solid = hiCells * cellW * cellH >= 4;
  field.bounds.x0 = bMinX <= bMaxX ? bMinX : 0; field.bounds.y0 = bMinY <= bMaxY ? bMinY : 0;
  field.bounds.x1 = bMinX <= bMaxX ? bMaxX : 0; field.bounds.y1 = bMinY <= bMaxY ? bMaxY : 0;
  field.ok = true;
  return field;
}

/* ── Marching Squares（可独立测试）：values 是 nx×ny 节点网格（行主序），level 阈值，sink 承载输入输出。
 * 有向段「内部在左」（外环走成屏幕顺时针＝正绕序）；环按起点边直接寻址链接。5／10 歧义按四角均值
 * ≥level 判连通。sink.sx/sy/ox/oy 把节点坐标 (c+t, r) 线性换算到输出坐标系。返回环数。 */
function raxSnowDensityMarch(values, nx, ny, level, sink) {
  sink.segCount = 0; sink.pointCount = 0; sink.ringCount = 0; sink.truncated = false;
  var hCount = (nx - 1) * ny, eCap = hCount + (ny - 1) * nx, edgeNext = sink.edgeNext;
  if (eCap > sink.edgeCap) { sink.truncated = true; return 0; }
  for (var e = 0; e < eCap; e++) edgeNext[e] = -1;
  var fromEdge = sink.fromEdge, toEdge = sink.toEdge, tStart = sink.tStart, consumed = sink.consumed;
  var segCount = 0, segCap = sink.segCap;
  /* 热路径零分配：不用闭包 helper，直接内联写段（segCount 只增；超容量时写入越界为 no-op，
   * 出循环后钳回容量并记 truncated——容量 2048 远高于真实雪浪的段数，纯防御）。 */
  var c, r;
  for (r = 0; r < ny - 1; r++) {
    var hRow = r * (nx - 1), vRow = hCount + r * nx;
    for (c = 0; c < nx - 1; c++) {
      var a = values[r * nx + c], b = values[r * nx + c + 1], cc = values[(r + 1) * nx + c + 1], d = values[(r + 1) * nx + c];
      var kase = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (cc >= level ? 4 : 0) | (d >= level ? 8 : 0);
      if (kase === 0 || kase === 15) continue;
      /* 四条格边的穿越参数；分母 0（平台值恰在阈值上）取 0.5 防御。 */
      var tT = b !== a ? (level - a) / (b - a) : 0.5;
      var tB = cc !== d ? (level - d) / (cc - d) : 0.5;
      var tL = d !== a ? (level - a) / (d - a) : 0.5;
      var tR = cc !== b ? (level - b) / (cc - b) : 0.5;
      /* 段端点的边 id：TOP=hRow+c、BOTTOM=hRow+(nx−1)+c、LEFT=vRow+c、RIGHT=vRow+c+1。 */
      var top = hRow + c, bot = hRow + (nx - 1) + c, left = vRow + c, right = vRow + c + 1;
      switch (kase) {
        case 1: fromEdge[segCount] = top; tStart[segCount] = tT; toEdge[segCount] = left; segCount++; break;            /* TOP→LEFT */
        case 2: fromEdge[segCount] = right; tStart[segCount] = tR; toEdge[segCount] = top; segCount++; break;           /* RIGHT→TOP */
        case 3: fromEdge[segCount] = right; tStart[segCount] = tR; toEdge[segCount] = left; segCount++; break;          /* RIGHT→LEFT */
        case 4: fromEdge[segCount] = bot; tStart[segCount] = tB; toEdge[segCount] = right; segCount++; break;           /* BOTTOM→RIGHT */
        case 5:   /* 鞍点 a,c 高：四角均值判连通 */
          if (a + b + cc + d >= level * 4) {
            fromEdge[segCount] = top; tStart[segCount] = tT; toEdge[segCount] = right; segCount++;
            fromEdge[segCount] = bot; tStart[segCount] = tB; toEdge[segCount] = left; segCount++;
          } else {
            fromEdge[segCount] = top; tStart[segCount] = tT; toEdge[segCount] = left; segCount++;
            fromEdge[segCount] = bot; tStart[segCount] = tB; toEdge[segCount] = right; segCount++;
          }
          break;
        case 6: fromEdge[segCount] = bot; tStart[segCount] = tB; toEdge[segCount] = top; segCount++; break;             /* BOTTOM→TOP */
        case 7: fromEdge[segCount] = bot; tStart[segCount] = tB; toEdge[segCount] = left; segCount++; break;            /* BOTTOM→LEFT（补 of 8） */
        case 8: fromEdge[segCount] = left; tStart[segCount] = tL; toEdge[segCount] = bot; segCount++; break;            /* LEFT→BOTTOM */
        case 9: fromEdge[segCount] = top; tStart[segCount] = tT; toEdge[segCount] = bot; segCount++; break;             /* TOP→BOTTOM */
        case 10:  /* 鞍点 b,d 高 */
          if (a + b + cc + d >= level * 4) {
            fromEdge[segCount] = left; tStart[segCount] = tL; toEdge[segCount] = top; segCount++;
            fromEdge[segCount] = right; tStart[segCount] = tR; toEdge[segCount] = bot; segCount++;
          } else {
            fromEdge[segCount] = right; tStart[segCount] = tR; toEdge[segCount] = top; segCount++;
            fromEdge[segCount] = left; tStart[segCount] = tL; toEdge[segCount] = bot; segCount++;
          }
          break;
        case 11: fromEdge[segCount] = right; tStart[segCount] = tR; toEdge[segCount] = bot; segCount++; break;          /* RIGHT→BOTTOM（补 of 4） */
        case 12: fromEdge[segCount] = left; tStart[segCount] = tL; toEdge[segCount] = right; segCount++; break;         /* LEFT→RIGHT */
        case 13: fromEdge[segCount] = top; tStart[segCount] = tT; toEdge[segCount] = right; segCount++; break;          /* TOP→RIGHT（补 of 2） */
        case 14: fromEdge[segCount] = left; tStart[segCount] = tL; toEdge[segCount] = top; segCount++; break;           /* LEFT→TOP（补 of 1） */
      }
    }
  }
  if (segCount > segCap) { segCount = segCap; sink.truncated = true; }
  sink.segCount = segCount;
  for (var s = 0; s < segCount; s++) { edgeNext[fromEdge[s]] = s; consumed[s] = 0; }
  /* 逐环走链：每段贡献它的起点；终点边上的下一段接上，回到首段即闭合。 */
  var points = sink.points, ptCap = sink.ptCap;
  var ringStartArr = sink.ringStart, ringLenArr = sink.ringLen, ringCount = 0, ringCap = sink.ringCap;
  for (var s0 = 0; s0 < segCount; s0++) {
    if (consumed[s0]) continue;
    var cur = s0, len = 0, startPt = sink.pointCount, closedLoop = 0;
    while (len <= segCount) {
      if (sink.pointCount + 1 > ptCap || ringCount >= ringCap) { sink.truncated = true; break; }
      var fe = fromEdge[cur], ft = tStart[cur], px, py;
      if (fe < hCount) {
        var hc = fe % (nx - 1), hr = (fe - hc) / (nx - 1);
        px = (hc + ft) * sink.sx + sink.ox; py = hr * sink.sy + sink.oy;
      } else {
        var ve = fe - hCount, vc = ve % nx, vr = (ve - vc) / nx;
        px = vc * sink.sx + sink.ox; py = (vr + ft) * sink.sy + sink.oy;
      }
      points[sink.pointCount * 2] = px; points[sink.pointCount * 2 + 1] = py;
      sink.pointCount++; len++;
      consumed[cur] = 1;
      var next = edgeNext[toEdge[cur]];
      if (next < 0 || consumed[next]) { closedLoop = next === s0 ? 1 : 0; break; }   /* next===s0：闭环；针尖相接则开环收口 */
      cur = next;
    }
    if (len >= 3 && !sink.truncated) {
      ringStartArr[ringCount] = startPt; ringLenArr[ringCount] = len; sink.ringClosed[ringCount] = closedLoop; ringCount++;
    } else {
      sink.pointCount = startPt;   /* 退化环／容量截断：回滚点，环不记录 */
    }
  }
  sink.ringCount = ringCount;
  return ringCount;
}

/* ── 分层＋轮廓：三个等值线层级（lo→mid→hi）各走一遍「连通分量预算 → 掩码 → MS」。
 * kept 掩码同时回答「哪些材料点进入了最终几何」（回报契约的 contributing）。 */
function raxSnowDensityContours(field) {
  var cont = field.contours;
  cont.count = 0; cont.pointCount = 0; cont.solidArea = 0; cont.crestArea = 0; cont.netL = 0; cont.netM = 0; cont.netH = 0;
  if (!field || !field.ok) return cont;
  var c, r;
  var cols = field.cols, rows = field.rows, cells = cols * rows, cellArea = field.cellW * field.cellH;
  var smooth = field.smooth, masked = field.masked, label = field.label, stack = field.stack;
  var kept = field.kept, keptAny = field.keptAny;
  var levels = RAX_SNOW_DENSITY_LEVELS;
  var netL = 0, netM = 0, netH = 0;
  var lv;
  for (lv = 0; lv < 3; lv++) {
    var level = levels[lv];
    /* 连通分量（4 连通洪泛，固定栈）：面积预算在这里做——小孤立区在取轮廓之前就被剔除。 */
    label.fill(0, 0, cells);
    var compCount = 0, compArea = field.compArea, compOrder = field.compOrder, compKeep = field.compKeep;
    var cell;
    for (cell = 0; cell < cells; cell++) {
      if (label[cell] !== 0 || masked[cell] !== 0 || !(smooth[cell] >= level)) continue;
      if (compCount >= 63) break;   /* 分量数封顶：剩下的当作噪声丢弃（上限远高于真实雪浪的段数） */
      compCount++;
      var sp = 0, area = 0;
      stack[sp++] = cell; label[cell] = compCount;
      while (sp > 0) {
        var cur = stack[--sp]; area++;
        var cu = cur % cols;
        if (cu > 0 && label[cur - 1] === 0 && masked[cur - 1] === 0 && smooth[cur - 1] >= level) { label[cur - 1] = compCount; stack[sp++] = cur - 1; }
        if (cu < cols - 1 && label[cur + 1] === 0 && masked[cur + 1] === 0 && smooth[cur + 1] >= level) { label[cur + 1] = compCount; stack[sp++] = cur + 1; }
        if (cur >= cols && label[cur - cols] === 0 && masked[cur - cols] === 0 && smooth[cur - cols] >= level) { label[cur - cols] = compCount; stack[sp++] = cur - cols; }
        if (cur + cols < cells && label[cur + cols] === 0 && masked[cur + cols] === 0 && smooth[cur + cols] >= level) { label[cur + cols] = compCount; stack[sp++] = cur + cols; }
      }
      compArea[compCount] = area * cellArea;
    }
    /* 预算：面积 ≥3px²，实体层 ≤24 环、其余层 ≤36；按面积降序取前 K（插入排序，分量数很小）。 */
    var cap = lv === 2 ? RAX_SNOW_DENSITY_MAX_SOLID_RINGS : RAX_SNOW_DENSITY_MAX_LEVEL_RINGS;
    var k;
    for (k = 1; k <= compCount; k++) compKeep[k] = 0;
    for (k = 1; k <= compCount; k++) compOrder[k] = k;
    for (k = 2; k <= compCount; k++) {   /* 小数组插入排序（降序） */
      var kv = compOrder[k], j = k - 1;
      while (j >= 1 && compArea[compOrder[j]] < compArea[kv]) { compOrder[j + 1] = compOrder[j]; j--; }
      compOrder[j + 1] = kv;
    }
    var keptN = 0;
    for (k = 1; k <= compCount && keptN < cap; k++) {
      if (compArea[compOrder[k]] >= RAX_SNOW_DENSITY_MIN_RING_AREA) { compKeep[compOrder[k]] = 1; keptN++; }
    }
    kept.fill(0, 0, cells);
    for (cell = 0; cell < cells; cell++) {
      var L = label[cell];
      if (L > 0 && compKeep[L]) { kept[cell] = 1; keptAny[cell] = 1; if (lv === 0) netL += cellArea; else if (lv === 1) netM += cellArea; else netH += cellArea; }
    }
    /* MS 采样：padded −1 边界（贴域边的轮廓沿边界闭合）；kept 之外的过阈格强制 −1（预算外区域被裁掉），
     * 低于阈值的格保留真值（内部孔洞的等值线保持真实形状）；masked（铲斗占用）格 −1。 */
    var ms = field.msValue, nx = cols + 2, ny = rows + 2;
    for (var m0 = 0; m0 < ny; m0++) ms.fill(-1, m0 * nx, m0 * nx + nx);
    for (r = 0; r < rows; r++) {
      var off = r * cols;
      for (c = 0; c < cols; c++) {
        var v = smooth[off + c];
        if (masked[off + c]) continue;                     /* 保持 −1 */
        if (v >= level && !kept[off + c]) continue;        /* 预算外：裁掉 */
        ms[(r + 1) * nx + (c + 1)] = v;
      }
    }
    var sink = field.sink;
    sink.sx = field.cellW; sink.sy = field.cellH; sink.ox = -field.cellW * 0.5; sink.oy = -field.cellH * 0.5;
    raxSnowDensityMarch(ms, nx, ny, level, sink);
    /* 环 → 轮廓集：有向面积定绕序（外正孔负）、丢零面积、记包围盒。 */
    var pts = sink.points;
    for (var ri = 0; ri < sink.ringCount; ri++) {
      var start = sink.ringStart[ri], n2 = sink.ringLen[ri], wind = 0;
      var rx0 = 1e9, ry0 = 1e9, rx1 = -1e9, ry1 = -1e9, pk;
      for (pk = 0; pk < n2; pk++) {
        var ax = pts[(start + pk) * 2], ay = pts[(start + pk) * 2 + 1];
        var bx2 = pts[(start + (pk + 1 === n2 ? 0 : pk + 1)) * 2], by2 = pts[(start + (pk + 1 === n2 ? 0 : pk + 1)) * 2 + 1];
        wind += ax * by2 - bx2 * ay;
        if (ax < rx0) rx0 = ax; if (ax > rx1) rx1 = ax;
        if (ay < ry0) ry0 = ay; if (ay > ry1) ry1 = ay;
      }
      wind *= 0.5;
      var areaAbs = wind < 0 ? -wind : wind;
      if (areaAbs < 0.05) continue;   /* 零面积轮廓丢弃 */
      if (cont.count >= cont.rings.length) break;   /* 环目录满（容量远高于预算） */
      var ring = cont.rings[cont.count];
      ring.level = lv; ring.start = start; ring.n = n2; ring.wind = wind; ring.area = areaAbs;
      ring.hole = wind < 0 ? 1 : 0; ring.closed = sink.ringClosed[ri] === 1;
      ring.x0 = rx0; ring.y0 = ry0; ring.x1 = rx1; ring.y1 = ry1;
      cont.count++;
    }
  }
  /* 报告用面积：实体＝hi 净面积；crest＝mid−hi ＋ lo−mid（松散层与飞离碎雪）。 */
  cont.netL = netL; cont.netM = netM; cont.netH = netH;
  cont.solidArea = netH;
  var crest = 0;
  if (netM > netH) crest += netM - netH;
  if (netL > netM) crest += netL - netM;
  cont.crestArea = crest;
  cont.pointCount = field.sink.pointCount;
  /* 回报契约的 contributing：主格落在任一层保留区里的材料点。 */
  var n = Math.min(RAX_SNOW_DENSITY_MAX_POINTS, field.primaryCell.length);
  for (var i = 0; i < n; i++) {
    var pc = field.primaryCell[i];
    field.contrib[i] = pc >= 0 && pc < cells && keptAny[pc] ? 1 : 0;
  }
  field.solid = cont.solidArea >= 4;   /* 与 48 的 RAX_SNOW_RENDER_MIN_SOLID_AREA 同一口径 */
  return cont;
}
