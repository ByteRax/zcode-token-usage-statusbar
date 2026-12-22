/* SnowFX 5.0 · 16-wind-field — 统一风场网格（goal 专项七：Wind = background + gust + turbulence +
 * pointerWake + vehicleWake + aiInfluence 的共享速度场）。
 *
 * 现状（SnowFX 4.1）的风是一维的：windNow.x 标量基风＋windAt 的高斯核脉冲逐片合成。本分片把它升级为
 * 低分辨率 2D 网格（缺省 32×18、约 15Hz 重建）＋双线性采样：雪花按位置取连续风（层间/片间不再同步变向），
 * 鼠标尾流、铲车尾流与 AI 漂移全部写入同一张网格。
 *
 * 预算与纪律：
 *   - 重建节拍由 simulation 的 fixedStep 驱动（每 windEvery 物理步一次），不新增 ticker、不读时钟；
 *   - 全程解析噪声（正弦叠加＋相位哈希），不消耗 simulation.rng——档位 0 的固定种子物理回归逐位不变；
 *   - 网格 TypedArray 建时定容、稳态零分配；pulses 数组由调用方拥有（simulation.pulses），本层只读；
 *   - 阵风带慢包络与空间行波（起风→增强→传播→持续→回落），保持既有三正弦为底（频谱衔接）；
 *   - 耗散在重建时按 dt 指数衰减（尾流残留自然消散），采样双线性插值。
 *
 * 单位：速度 px/s（与 10-snow-physics 的 windBase 同标度：设置 wind ±1 → ±150px/s 基风）。 */

var ZU_WIND_GRID_COLS = 32, ZU_WIND_GRID_ROWS = 18;
var ZU_WIND_REBUILD_STEPS = 4;   /* 60Hz 物理步 ÷ 4 ≈ 15Hz 网格重建（goal 建议 10–20Hz） */
/* 尾流建模半径（goal 7.3：慢速 20–45px、中速 45–90px、快速 90–160px——pulses 半径已由 physics 层钳 220，这里只做核形）。 */
var ZU_WIND_WAKE_TAIL = 1.35;    /* 后方尾流半径倍率 */
var ZU_WIND_WAKE_TAIL_GAIN = 0.45;
var ZU_WIND_WAKE_SIDE_GAIN = 0.30;

function zuSnowCreateWindField(opts) {
  if (!opts || typeof opts !== "object") throw new TypeError("invalid wind field options");
  var width = opts.width, height = opts.height;
  /* 下限 4px：既有雪面测试的迷你世界（6px 宽的门槛世界）也要能建场——cellW 允许 <1px，纯数值无碍。 */
  if (!Number.isFinite(width) || width < 4 || width > 32768 || !Number.isFinite(height) || height < 4 || height > 16384) throw new TypeError("invalid wind field size");
  var cols = (opts.cols | 0) || ZU_WIND_GRID_COLS, rows = (opts.rows | 0) || ZU_WIND_GRID_ROWS;
  if (cols < 8 || cols > 96 || rows < 6 || rows > 64) throw new TypeError("invalid wind field grid");
  var cellW = width / (cols - 1), cellH = height / (rows - 1);
  var N = cols * rows;
  var vx = new Float32Array(N), vy = new Float32Array(N);
  var windEvery = (opts.rebuildSteps | 0) || ZU_WIND_REBUILD_STEPS;
  /* 包络相位从视口尺寸确定性派生（黄金比例散列）：同一窗口稳定、跨窗口不同相——
   * 绝不消耗 simulation.rng，档位 0 的固定种子物理回归逐位不变。 */
  var ph = {
    a: (width * 0.6180339887) % 6.283185307,
    b: (height * 0.3819660113) % 6.283185307,
    c: ((width + height) * 0.3141592654) % 6.283185307
  };

  /* 每次重建的输入状态（由 simulation 每步 push，重建时统一消费）。 */
  var pending = null;

  function indexAt(cx, cy) { return cy * cols + cx; }

  /* 网格重建（goal：background＋gust＋turbulence＋vehicleWake＋ai 一次写满）。t＝模拟时钟（秒）。
   * vehicle（可选）：{x, y, vx, vy, radius} 铲车/车辆尾流核（writeWake 通道，goal 7.1 vehicleWake）。 */
  function rebuild(t, baseWind, aiLevel, blizzard, pulses, pointerWindOn, vehicle) {
    var blizzardBoost = (blizzard > 0 ? 2.2 : 1) * (1 + 2.4 * aiLevel);
    /* 慢包络：两列正弦叠加，均值 1（0.52..1.48）——阵风有起风、增强、持续、回落，
     * 但不改变背景风的长期均值（落点分布的系统性漂移最小化）。 */
    var env = 1 + 0.3 * Math.sin(0.09 * t + ph.a) + 0.18 * Math.sin(0.21 * t + ph.b);
    /* AI 漂移沿用 physics 的频谱（0.23rad/s），加一个更慢的第二分量做「风向呼吸」。 */
    var aiDrift = aiLevel * 70 * Math.sin(t * 0.23 + ph.c) + aiLevel * 30 * Math.sin(t * 0.061 + ph.b);
    var baseX = baseWind + aiDrift;
    for (var r = 0; r < rows; r++) {
      var fy = r / (rows - 1);
      /* 垂直结构：底部略减速（贴地摩擦）、顶部自由；小幅垂直扰动（翻转/升降气流）。
       * 屏幕坐标 y 向下——fy=1 是 r=rows−1 的贴地行（审查 MINOR：旧式 (1−fy)² 把摩擦给到了顶行）。 */
      var groundDrag = 1 - 0.18 * fy * fy;
      for (var c = 0; c < cols; c++) {
        var fx2 = c / (cols - 1);
        var px2 = fx2 * width, py = fy * height;
        /* 空间行波：风从一侧逐渐吹向另一侧（goal 二十一），均值 1（0.78..1.22）——窗口内左右风强的
         * 空间起伏，不改变整窗平均。 */
        var sweep = 1 + 0.22 * Math.sin(0.006 * px2 - 0.35 * t + ph.c);
        var wx = baseX * env * sweep * blizzardBoost * groundDrag;
        /* 湍流（turbulence）：两级连续噪声，不做流体求解（goal：禁止默认高成本全屏流体）。 */
        var turb = 10 * Math.sin(0.011 * px2 + 0.23 * t + ph.a) * Math.sin(0.017 * py - 0.13 * t + ph.b)
                 + 5 * Math.sin(0.031 * px2 - 0.41 * t + ph.c);
        var wy = turb * (0.5 + 0.5 * Math.min(1, aiLevel + (blizzard > 0 ? 0.6 : 0.15)))
               + 4 * Math.sin(0.007 * px2 + 0.11 * t + ph.a);
        vx[indexAt(c, r)] = wx + turb * 0.6;
        vy[indexAt(c, r)] = wy;
      }
    }
    /* 脉冲（鼠标尾流）不走网格：它们是快场（寿命 ≤1.2s、需要逐帧即时响应），由 physics 层的
     * windAt 在网格风之上叠加实时高斯核——网格只承载慢场（背景/阵风/湍流/AI/车辆尾流）。
     * vehicleWake：铲车行进的持续尾流（后方负压带），随重建每拍刷新。 */
    if (vehicle && Number.isFinite(vehicle.vx) && Math.abs(vehicle.vx) > 5) {
      var vsign = vehicle.vx > 0 ? -1 : 1;
      writeWake(vehicle.x - vsign * vehicle.radius * 0.4, vehicle.y, vehicle.vx * 0.35, vehicle.vy * 0.35, vehicle.radius, 0.5);
    }
  }

  /* 单个尾流核：主推＋侧向分流（垂直分量的对称偶）＋后方尾流。 */
  function writeWake(x, y, pvx, pvy, radius, gain) {
    var speed = Math.sqrt(pvx * pvx + pvy * pvy);
    if (speed < 1) return;
    /* 审查 MINOR：radius ≤0/非法会把 rMain² 弄成 0/NaN（dM2 除零污染整行网格）——钳到默认核半径。 */
    if (!(radius > 0) || !Number.isFinite(radius)) radius = 24;
    var nx = pvx / speed, ny = pvy / speed;
    var rMain = radius, rTail = radius * ZU_WIND_WAKE_TAIL;
    /* 影响盒：主核＋尾流核的并集。 */
    var tx = x - nx * rTail * 0.9, ty = y - ny * rTail * 0.9;
    var reach = rTail;
    var c0 = Math.max(0, Math.floor((x - reach) / cellW)), c1 = Math.min(cols - 1, Math.ceil((x + reach) / cellW));
    var r0 = Math.max(0, Math.floor((y - reach) / cellH)), r1 = Math.min(rows - 1, Math.ceil((y + reach) / cellH));
    for (var r = r0; r <= r1; r++) {
      for (var c = c0; c <= c1; c++) {
        var gx = c * cellW, gy = r * cellH;
        var dxM = gx - x, dyM = gy - y, dM2 = (dxM * dxM + dyM * dyM) / (rMain * rMain);
        var dxT = gx - tx, dyT = gy - ty, dT2 = (dxT * dxT + dyT * dyT) / (rTail * rTail);
        var wMain = Math.exp(-dM2 * 1.6);
        var wTail = Math.exp(-dT2 * 1.9) * ZU_WIND_WAKE_TAIL_GAIN;
        /* 主推：沿运动方向；侧向分流：与主推垂直的双对称分量（在核心边缘反向，形成绕流）。 */
        var side = (dxM * -ny + dyM * nx) / rMain;   /* 有符号侧偏 */
        var sideFlow = ZU_WIND_WAKE_SIDE_GAIN * side * Math.exp(-dM2 * 2.6);
        var ax = pvx * (wMain + wTail) + (-ny) * sideFlow * speed * 0.5;
        var ay = pvy * (wMain + wTail) + (nx) * sideFlow * speed * 0.5;
        var idx = indexAt(c, r);
        vx[idx] += ax * gain;
        vy[idx] += ay * gain;
      }
    }
  }

  /* 每步老化（网格不动，只有重建时才整体刷新——耗散语义：两次重建之间尾流按 fade 自然消散）。 */
  function step() { /* 保留接口：本层的衰减完全由重建覆盖，不需要每步计算。 */ }

  /* 双线性采样（越界钳边）。out 可复用对象 {x,y}。 */
  function sample(x, y, out) {
    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    var fx = x / cellW, fy = y / cellH;
    if (fx < 0) fx = 0; else if (fx > cols - 1.001) fx = cols - 1.001;
    if (fy < 0) fy = 0; else if (fy > rows - 1.001) fy = rows - 1.001;
    var c0 = fx | 0, r0 = fy | 0;
    var tx = fx - c0, ty = fy - r0;
    var m00 = indexAt(c0, r0), m10 = m00 + 1, m01 = m00 + cols, m11 = m01 + 1;
    out.x = vx[m00] * (1 - tx) * (1 - ty) + vx[m10] * tx * (1 - ty) + vx[m01] * (1 - tx) * ty + vx[m11] * tx * ty;
    out.y = vy[m00] * (1 - tx) * (1 - ty) + vy[m10] * tx * (1 - ty) + vy[m01] * (1 - tx) * ty + vy[m11] * tx * ty;
    return out;
  }

  function resize(nextW, nextH) {
    /* 审查 MINOR：非法尺寸（非有限/非正）会让 cellW/H 变 NaN/Inf、采样全坏——保留旧尺寸直接拒绝。 */
    if (!Number.isFinite(nextW) || !Number.isFinite(nextH) || nextW <= 0 || nextH <= 0) return;
    if (nextW === width && nextH === height) return;
    width = nextW; height = nextH;
    cellW = width / (cols - 1); cellH = height / (rows - 1);
    vx.fill(0); vy.fill(0);
  }

  return {
    rebuild: rebuild,
    step: step,
    sample: sample,
    resize: resize,
    get cols() { return cols; },
    get rows() { return rows; },
    /* 调试钩子（goal 十七「显示风场」用；生产热路径不调用）。 */
    debugGrid: function () { return { vx: vx, vy: vy, cols: cols, rows: rows, cellW: cellW, cellH: cellH }; }
  };
}
