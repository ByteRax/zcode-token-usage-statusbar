/*!
@license Third-party notice (SnowTale winter theme):
the SnowTale shards in this bundle (05-theme-snow-physics / 05-theme-render /
05-theme-snow-pack / 05-theme-snow-input / 05-theme-snow-audio) port algorithms
from zeyu-snowtale/SnowTale @ 55524ebb2b6dee7c82551109753477957b56e139.
Full provenance in THIRD_PARTY_NOTICES.md of the source repository.
This legal comment is preserved verbatim by scripts/js_strip_comments.py so the
license ships with every distributed copy of the product.

MIT License

Copyright (c) 2026 Shi Yike
Copyright (c) 2026 SnowTale Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/

/* SnowFX v2 雪丘坡度上限（px/px）：必须低于 relax 的成对阈值 0.165×(宽_i+宽_j)≈0.33px/px，
 * 这样穹顶容量场本身永远松不出现陡于休止角的侧壁。 */
var ZU_SNOW_MOUND_SLOPE = 0.25, ZU_SNOW_MOUND_FOOT = 1.1;
var ZU_SNOW_DUMP_GROW = 1.6;   /* SnowFX 5.2：铲车卸雪能把雪丘长到规划容量的 1.6 倍（仍受面顶与控件间隙约束） */
/* SnowFX 5.2 R3 · 檐面（输入卡顶这类搁板面）的雪丘生长倍率。以前与地面同用 1.6×厚度：卡片顶上没有车道与丘区，自由列落满后只会
 * 沿抬顶锥一路长到上限——48 厚度时 76.8px，与卡片本身一样高，把状态胶囊夹在两堵雪墙之间（2026-12-27 真机：胶囊行两端各 9 列
 * 容量顶到 76.8、雪高 71px）。檐面按用户设置的「积雪厚度」封顶、不再长雪丘（1.0× 时抬顶锥的峰不超过普通容量，这段自然不生效）；
 * 地面照旧 1.6×（规划丘与卸雪另算）。落雪抬顶（deposit）与容量迁移（growCap）两条路径都认它。 */
var ZU_SNOW_LEDGE_MOUND_GROW = 1.0;
/* SnowFX 5.2 R4 · 长条收脚：宽遮挡物（输入卡片）底下的长条积雪在两端收向车道薄雪层的坡长＝高差×本倍率。
 * 轮廓与丘脚同一条 (1−s)² 过渡（贴车道一侧陡、贴长条一侧缓）：对 d 求导得 12t(1−t)(1−S(t))，峰值 ≈1.98，
 * 最大坡度＝1.98／本倍率 px/px（1.5 时 ≈1.32 px/px、约 53°，列宽 3 时相邻列落差 ≤3.96px）。
 * 此前长条一直满到卡片侧沿、下一列就是车道薄雪层——卡片两侧各立着一面 20px 高的雪壁（自动铲车把雪推到卡片边时更高：
 * 2026-12-28 固定种子 T+1 分钟最大相邻落差 14.3px，原版 7.9px 靠的是三列 7.6px 的放血台阶）。 */
var ZU_SNOW_FOOT_RUN = 1.5;
/* SnowFX 5.2 R4 · 卸雪内坡面（px/px）：卸雪抬起的容量在朝向「上限被控件钉死的列」（卡片底下的长条）那一面，
 * 不得超过那一列的容量＋本坡度×距离。1.0＝45°：堆着的雪能站住的陡坡，但不是墙。 */
var ZU_SNOW_DUMP_FACE_SLOPE = 1.0;
/* 一棵树最多长到基准的 2.26 倍（挂满 9 件礼物）。自动树落位时按这个成熟宽度占预算（或占满该 pane 剩余预算），
 * 成长就不会把 pane 顶过 35%（SnowFX v2.1 R2 · D）。 */
var ZU_SNOW_TREE_MAX_GROWTH = 2.26;
/* 同一排悬浮控件之间算「窄缝」的最大横向距离（状态胶囊行里胶囊之间约 8px）。 */
var ZU_SNOW_OCCLUDER_ROW_GAP = 32;
/* SnowTale layerSpec（emit() 的远／中／近三层参数）：常量表，以前每次 emit() 都重建一遍（每步最多 14 次）。 */
var ZU_SNOW_LAYER_SPEC = [
  { size: [2.0, 3.3], speed: [24, 40], alpha: [0.36, 0.56], sway: [5, 10], wind: 0.5, tau: [0.24, 0.42], share: 0.55 },
  { size: [3.4, 5.2], speed: [44, 70], alpha: [0.65, 0.85], sway: [9, 16], wind: 0.85, tau: [0.42, 0.68], share: 0.90 },
  /* SnowFX 5.0（goal 6.2）注：近层极近景（14px+ 连续 bokeh 带）由渲染侧直径放大承载（42／11 的
   * RAX_FLAKE_NEAR_VIS_BOOST），物理直径与质量序列保持 1.3.2 原值——固定种子的账本回归逐位不变。 */
  { size: [5.2, 8.2], speed: [75, 115], alpha: [0.88, 1.0], sway: [14, 24], wind: 1.15, tau: [0.58, 0.88], share: 1.00 }
];

/* SnowFX 4.1 · F11 雪体（opts.snowBody 开启）：每列增加平均密度（初始＝既有隐含密度 1）与压实度。
 * 质量口径从「面积」升级为「面积×密度」：mass = Σ h_i·ρ_i·w_i。压实只是列内的高度↔密度交换
 * （stampFoot／时间压实），雪体松散与滑落（relax）按质量转移——账本误差保持 ≈0。
 * ρ 上限 3.5 对应真实新雪≈0.05 → 踏实雪≈0.35–0.4 g/cm³ 的量级比例；压实度输出＝(ρ−1)/(ρmax−1) 归一。 */
var ZU_SNOW_DENSITY_MAX = 3.5;

/* Bounded pile primitive. Mass is two-dimensional CSS-pixel area (snowBody: area × per-column density). */
var NO_ZONES = [];   /* SnowFX 5.2 R2：没有雪崩接管区间时 relax 用的空区间（不逐拍建数组） */
function zuSnowCreatePile(surface, maxDepth, binLimit, body, flow) {
  if (!surface || typeof surface.id !== "string" || !surface.id || !Number.isSafeInteger(surface.epoch) || surface.epoch < 0 ||
      !Number.isFinite(surface.x0) || !Number.isFinite(surface.x1) || !(surface.x1 > surface.x0) ||
      !Number.isFinite(surface.baseY) || (surface.top !== undefined && (!Number.isFinite(surface.top) || surface.top > surface.baseY || Math.abs(surface.top) > 1000000)) ||
      Math.abs(surface.x0) > 1000000 || Math.abs(surface.x1) > 1000000 || Math.abs(surface.baseY) > 1000000 ||
      surface.legal !== true || !Number.isFinite(maxDepth) || maxDepth < 0.000001 || maxDepth > 1000 ||
      !Number.isSafeInteger(binLimit) || binLimit < 1 || binLimit > 1024) throw new TypeError("invalid snow surface");
  var x0 = surface.x0, x1 = surface.x1, width = x1 - x0;
  if (!Number.isFinite(width) || width < 0.000001 || !Number.isFinite(width * maxDepth)) throw new TypeError("invalid snow width");
  var id = surface.id, epoch = surface.epoch, baseY = surface.baseY, top = surface.top === undefined ? 0 : surface.top;
  var role = typeof surface.role === "string" ? surface.role : (surface.kind === "capsule" ? "capsule" : (surface.kind === "ledge" ? "composer" : "ground"));
  var subtype = typeof surface.subtype === "string" ? surface.subtype : null;
  var layerKey = typeof surface.layerKey === "string" ? surface.layerKey : role;
  var paneKey = typeof surface.paneKey === "string" ? surface.paneKey : null;
  var rIn = surface.radii || {}, radii = { tl: Math.max(0, rIn.tl || 0), tr: Math.max(0, rIn.tr || 0), br: Math.max(0, rIn.br || 0), bl: Math.max(0, rIn.bl || 0) };
  ["tl", "tr", "br", "bl"].forEach(function (c) { var e = rIn["e" + c]; if (typeof e === "number" && e >= 1 && e <= 256) radii["e" + c] = e; });   /* 超椭圆指数（05-host 同一区间）：带了才随行，圆弧仍是四键对象 */
  radii = Object.freeze(radii);
  var occluders = Array.isArray(surface.occluders) ? surface.occluders.slice() : [];
  var supportSpan = surface.supportSpan && Number.isFinite(surface.supportSpan.left) && Number.isFinite(surface.supportSpan.right)
    ? Object.freeze({ left: Math.max(x0, surface.supportSpan.left), right: Math.min(x1, surface.supportSpan.right) })
    : Object.freeze({ left: x0, right: x1 });
  var allowed = surface.allowed || { snow: true, pet: true, vehicle: true, snowball: role !== "capsule", snowman: role !== "capsule", maxConcurrentActors: role === "capsule" ? 1 : 6 };
  var degradeReason = typeof surface.degradeReason === "string" ? surface.degradeReason : null;
  var surfaceMaxDepth = Number.isFinite(surface.maxDepth) && surface.maxDepth > 0 ? Math.min(maxDepth, surface.maxDepth) : maxDepth;
  var raised = surface.raised ? Object.freeze({ left: surface.raised.left, right: surface.raised.right, y: surface.raised.y }) : null;
  if (raised && (![raised.left, raised.right, raised.y].every(Number.isFinite) || raised.left >= raised.right || raised.y >= baseY)) throw new TypeError("invalid ledge");
  var edges = [x0];
  if (raised && raised.left > x0 && raised.left < x1) edges.push(raised.left);
  if (raised && raised.right > x0 && raised.right < x1) edges.push(raised.right);
  edges.push(x1);
  var spans = [], counts = [], totalBins = 0;
  for (var si = 0; si + 1 < edges.length; si++) { spans.push(edges[si + 1] - edges[si]); counts.push(1); totalBins++; }
  if (totalBins > binLimit) throw new TypeError("insufficient ledge bins");
  var targetBins = Math.min(binLimit, Math.max(totalBins, Math.ceil(width / 3)));
  while (totalBins < targetBins) {
    var best = -1, ratio = -1;
    for (var si = 0; si < spans.length; si++) if (spans[si] / counts[si] > ratio) { best = si; ratio = spans[si] / counts[si]; }
    if (best < 0) break;
    counts[best]++; totalBins++;
  }
  var bins = [];
  counts.forEach(function (number, span) {
    var size = spans[span] / number;
    for (var part = 0; part < number; part++) bins.push({ left: edges[span] + size * part, right: part === number - 1 ? edges[span + 1] : edges[span] + size * (part + 1) });
  });
  var count = bins.length, binWidth = width / count, heights = new Float64Array(count), spawned = 0, capLoss = 0, extracted = 0;
  /* F11：密度场只在 snowBody 时存在；关闭时全部质量路径与旧实现逐位相同。ρ∈[1, ZU_SNOW_DENSITY_MAX]。 */
  var density = body === true ? new Float64Array(count).fill(1) : null;
  var relaxDelta = new Float64Array(count);
  /* SnowFX 5.2 R3 · 窄塔柱放血的接收余量（高度）：relax 的列对循环写、应用循环读完即清零；非塔柱列恒 0。 */
  var relaxRoom = new Float64Array(count);
  /* SnowFX 5.2 R3 · 放血形成的雪裙列：容量曾被塔柱放血抬高（bleedRaised），bleedBase 记抬高之前的容量——现高仍超出它 ≥ DROP 时
   * 这一列继续向外摊（relax 的塔柱判定认它）。质量守恒放血只抬紧邻接收列的容量，3–4 列宽的塔放平后会在雪裙边缘留下台阶。 */
  var bleedRaised = new Uint8Array(count), bleedBase = new Float64Array(count);
  /* SnowFX 5.2 R4.1 · 铲后回盖整平（levelFreshCut）：cutBase＝这一列最近一次被削（markCut）之后的残底厚度，NaN＝不在回盖期；
   * cutAge＝削后经过的秒数（bodyStep 累加，超时出队）；cutLive＝在队列的列数（为 0 时 bodyStep 不扫）；
   * cutLevel＝整平的质量缓冲（写、读完即清零）。只在落到回盖期列上的沉积里用。 */
  /* 几何迁移（setGeometry 重建雪堆）不搬这三张表：新地基新账——迁移后的列从「未削」起算，回盖期最多中断一代（≤60s）。 */
  var cutBase = new Float64Array(count).fill(NaN), cutAge = new Float32Array(count), cutLevel = new Float64Array(count), cutLive = 0;
  var ZU_SNOW_CUT_LEVEL_LAMBDA = 0.5, ZU_SNOW_CUT_LEVEL_RUN = 40, ZU_SNOW_CUT_COVER = 28, ZU_SNOW_CUT_COVER_S = 60;   /* 每次落雪拉向平均厚度的比例；向两侧各扩至多 px；回盖期＝残底之上不足 28px 且削后不到 60s */
  /* SnowFX v2 hot-loop cache (bit-exact): per-bin width / shelf line as typed arrays so relax() and
   * crossing() touch no object properties and run no binary search; relaxActive lets a pile that is
  * not receiving snow skip relaxation entirely (no transfer last pass ⇒ none next pass). */
  var binW = new Float64Array(count), shelf = new Float64Array(count), binFloor = null, relaxActive = false;
  /* SnowFX v2.1 R2 · S02：smoothGapRidge 的暂存场归这个高度场独占（每轮用完即清零、随 pile 生命周期重建），
   * 不再每次调用 new Float64Array(count)；复用前后数值逐位相同，pile 之间互不串扰。 */
  var smoothDelta = new Float64Array(count);
  var baseProfile = new Float64Array(count);
  var capProfile = new Float64Array(count);
  var cornerProfile = new Float64Array(count);
  /* Living Snow World（SnowFX 5.1）：两侧雪丘是真实质量——目标轮廓由 setGeometry 的真实空间规划
   * 生成、逐列存进 heights（与普通积雪同一套质量账本），baseProfile 回归纯承载面（窗口底／输入框实体缘，
   * 不再被堤抬升）。duneZone 标记丘区列：relax 用松散角阈值、自动铲车的翼区门不计丘区（goal 11.5 保留主体积）。
   * 旧 1.3.2 设计（bankLift 抬基线＝地形不进账本、plowErodeBank 推平清零、bankTick 指数回长）整体退役——
   * 雪量守恒由此贯通：挖掉的坑不会凭空回长，铲走的雪在卸载点回来。bankFill 键保留导出（恒 null，
   * 渲染侧的分段器对它判空旁路），快照顶层键集不变。 */
  var duneZone = null, zoneDirty = true, relaxZones = NO_ZONES;
  function topCurveY(cx) {
    if (raised && cx >= raised.left && cx < raised.right) return raised.y;
    if (radii.tl > 0.01 && cx < x0 + radii.tl) {
      var uL = Math.max(-1, Math.min(0, (cx - (x0 + radii.tl)) / radii.tl));
      return baseY + zuSnowCornerDrop(radii.tl, -uL, radii.etl);
    }
    if (radii.tr > 0.01 && cx > x1 - radii.tr) {
      var uR = Math.max(0, Math.min(1, (cx - (x1 - radii.tr)) / radii.tr));
      return baseY + zuSnowCornerDrop(radii.tr, uR, radii.etr);
    }
    return baseY;
  }
  function occBottomY(cx, occ) {
    var oL = occ.x, oR = occ.x + occ.width, oB = occ.y + occ.height;
    var bl = occ.radii ? occ.radii.bl || 0 : 0, br = occ.radii ? occ.radii.br || 0 : 0;
    if (bl > 0.01 && cx < oL + bl) {
      var uL = Math.max(-1, Math.min(0, (cx - (oL + bl)) / bl));
      return oB - zuSnowCornerDrop(bl, -uL, occ.radii.ebl);
    }
    if (br > 0.01 && cx > oR - br) {
      var uR = Math.max(0, Math.min(1, (cx - (oR - br)) / br));
      return oB - zuSnowCornerDrop(br, uR, occ.radii.ebr);
    }
    return oB;
  }
  var safetyInset = 2.5, gapCapped = new Uint8Array(count);   /* gapCapped：这一列的容量被上方控件的真实间隙钉死，雪丘与过渡都不得抬高 */
  /* SnowFX 5.2 R3 · hardCap：容量是「轮廓约束」的列（胶囊圆头锥形、输入卡圆角锥形、贴窗缘的地面锥形——容量在末端收到 0，
   * 雪形必须贴着圆头／在窗缘收成坡脚）。relax 的窄塔柱放血只往软规划容量的列里放，这些列一粒不进。 */
  var hardCap = new Uint8Array(count);
  for (var bi = 0; bi < count; bi++) {
    var bcx = (bins[bi].left + bins[bi].right) * 0.5;
    var by = topCurveY(bcx);
    baseProfile[bi] = by;
    var cap = surfaceMaxDepth, cornerScale = 1, silhouette = 0;
    /* Capsule rounded ends taper capacity smoothly to zero so snow hugs the curved pill
     * silhouette and never overhangs as a flat rectangular strip. */
    if (role === "capsule") {
      var taper = 1;
      if (radii.tl > 0.5 && bcx < x0 + radii.tl) {
        var fracL = Math.max(0, Math.min(1, (bcx - (x0 + radii.tl * 0.18)) / Math.max(1, radii.tl * 0.82)));
        taper = Math.min(taper, 0.5 - 0.5 * Math.cos(Math.PI * fracL));
      }
      if (radii.tr > 0.5 && bcx > x1 - radii.tr) {
        var fracR = Math.max(0, Math.min(1, ((x1 - radii.tr * 0.18) - bcx) / Math.max(1, radii.tr * 0.82)));
        taper = Math.min(taper, 0.5 - 0.5 * Math.cos(Math.PI * fracR));
      }
      cap = surfaceMaxDepth * taper;
      silhouette = taper < 1 ? 1 : 0;
    } else if (role === "ground" && occluders.length > 0 && width >= 120) {
      /* Ground outer edges taper gently so windblown snow settles into soft feet instead of
       * slamming flat at maxDepth into a vertical slab at the left/right viewport edges. */
      var gEdge = Math.min(Math.max(28, surfaceMaxDepth * 2.1), width * 0.16);
      var gScale = 1;
      if (bcx - x0 < gEdge) {
        var gL = Math.max(0, Math.min(1, (bcx - x0) / gEdge));
        gScale = Math.min(gScale, 0.5 - 0.5 * Math.cos(Math.PI * gL));
      }
      if (x1 - bcx < gEdge) {
        var gR = Math.max(0, Math.min(1, (x1 - bcx) / gEdge));
        gScale = Math.min(gScale, 0.5 - 0.5 * Math.cos(Math.PI * gR));
      }
      cap = surfaceMaxDepth * gScale;
      silhouette = gScale < 1 ? 1 : 0;
    } else if (role === "composer") {
      /* Composer snow rests on the input card's rounded top edge. Taper capacity with a cosine
       * across each corner radius, measured from the bin's outer edge so the very first/last
       * bin gets zero capacity. Snow then starts and ends with a zero-height foot instead of a
       * plateau sliced off by a vertical wall at the card edge. */
      if (radii.tl > 0.01 && bins[bi].left < x0 + radii.tl) {
        var cL = Math.max(0, Math.min(1, (bins[bi].left - x0) / radii.tl));
        cornerScale = Math.min(cornerScale, 0.5 - 0.5 * Math.cos(Math.PI * cL));
      }
      if (radii.tr > 0.01 && bins[bi].right > x1 - radii.tr) {
        var cR = Math.max(0, Math.min(1, (x1 - bins[bi].right) / radii.tr));
        cornerScale = Math.min(cornerScale, 0.5 - 0.5 * Math.cos(Math.PI * cR));
      }
      cap = Math.min(cap, surfaceMaxDepth * cornerScale);
      silhouette = cornerScale < 1 ? 1 : 0;
      /* SnowFX 5.2 R4.1 · 檐面自由列的容量起伏：无控件遮挡时檐面自由列的容量恒等于积雪厚度，落满后顶线是一条钉在厚度上的水平长条
       * （三轮／十轮铲后照样回到这条平台）。与卡片底下长条同法：容量＝基准−起伏，起伏只往下走、幅度随这一列的基准厚度自适应
       * （zuSnowLedgeAmp），场沿用 R4 的归一化三尺度值噪声（zuSnowUnderField，按「面 id｜ledge」缓存）。最高处仍可到厚度——
       * 檐面不长雪丘的 R3 契约不变（capMax ≤ 厚度），只是不再是一整条平台。圆角锥形列按锥形后的基准算，圆角里起伏同步收小。 */
      cap = Math.max(0, Math.min(cap, cap - zuSnowLedgeSway(id, x0, width, bcx, cap)));
    }
    /* Local available-height cap beneath solid occluders above this surface (e.g. Composer above
     * Ground bottom gap, or Git Capsule above Composer). Keeps surface continuous without cutting columns. */
    for (var oi = 0; oi < occluders.length; oi++) {
      var occ = occluders[oi];
      if (bcx >= occ.x && bcx <= occ.x + occ.width) {
        var oBot = occBottomY(bcx, occ);
        if (oBot <= by + 1) {
          var gap = Math.max(0, by - oBot);
          /* SnowFX 5.2 R3 · 地面上方宽遮挡物底下的长条积雪（输入卡片与窗口底之间）：容量随一条稳定的地形起伏下降。
           * SnowFX 5.2 R4：顶面基准＝min(间隙−safetyInset, 现有容量)，起伏（幅度随基准自适应）只从基准往下走——
           * 旧写法把起伏减在间隙上，厚间隙场景里容量被厚度封顶、起伏根本不起作用。仍严格 ≤ 间隙−safetyInset，同一个 x 永远同一个值。 */
          if (role === "ground" && occ.width >= 120) {
            /* 基准按卡片平底处的间隙算，不按圆角处上翘后的间隙：圆角（半径 32px、超椭圆）最后十来 px 里间隙从 16px 陡升到 48px，
             * 按间隙填会在卡片两个下角各立起一根 30px 高的尖角（外面车道在同一处被边缘渐变压到长条的高度，尖角孤立）。
             * 长条从一边到另一边连续，圆角缺口留空；仍严格 ≤ 真实间隙−safetyInset。 */
            var underBase = Math.min(cap, Math.max(0, Math.min(gap, by - (occ.y + occ.height)) - safetyInset));
            cap = Math.min(cap, Math.max(0, Math.min(underBase, underBase - zuSnowUnderSway(id, occ.x, occ.width, bcx, underBase))));
          } else cap = Math.min(cap, Math.max(0, gap - safetyInset));
          gapCapped[bi] = 1;   /* 这一列的容量被上方控件的真实间隙钉死：雪丘不得把它抬高 */
        }
      }
    }
    capProfile[bi] = Math.max(0, cap);
    cornerProfile[bi] = cornerScale;
    hardCap[bi] = silhouette;
  }
  /* SnowFX 5.2 R3 · 檐面上被遮挡物边缘渐变压低的列：落雪抬顶与容量迁移都不把它抬回去。不并进 gapCapped——那个标记还管
   * 铲车路线边界与丘区规划，这些列只是矮一截，仍是自由列。 */
  var occEdgeTaper = new Uint8Array(count);
  /* Softly taper ground capacity approaching a low occluder edge (e.g. bottom-docked composer)
   * so snow slopes down cleanly instead of dropping in a vertical cliff from maxDepth to 0.
   * SnowFX 5.2 R3 · 檐面同款：卡片顶上悬着的状态胶囊行，两端的自由列贴着胶囊是一条竖直雪壁（胶囊底下 20px → 自由列 48px），
   * 落满后是一块平顶雪台——以前靠抬顶锥把边界抹开，檐面不再长雪丘（ZU_SNOW_LEDGE_MOUND_GROW）后雪壁就露了出来。
   * 同一套 cosine：靠近胶囊左右边缘 occTaper px 内，容量从那枚胶囊的间隙容量升到自由列容量。地面的数值路径逐位不变。 */
  if (occluders.length > 0 && (role === "ground" || role === "composer") && width >= 120) {
    var occTaper = Math.min(56, Math.max(28, surfaceMaxDepth * 2.1));
    for (var ot = 0; ot < count; ot++) {
      if (gapCapped[ot]) continue;
      var ocx = (bins[ot].left + bins[ot].right) * 0.5;
      for (var ooi = 0; ooi < occluders.length; ooi++) {
        var o2 = occluders[ooi], oL2 = o2.x, oR2 = o2.x + o2.width;
        var edgeDistO = ocx < oL2 ? (oL2 - ocx) : (ocx > oR2 ? (ocx - oR2) : -1);
        if (edgeDistO < 0 || edgeDistO >= occTaper) continue;
        var oBot2 = o2.y + o2.height;
        if (oBot2 > baseProfile[ot] + 1) continue;
        var oGapCap = Math.max(0, baseProfile[ot] - oBot2 - safetyInset);
        if (oGapCap >= capProfile[ot]) continue;
        var ou = Math.max(0, Math.min(1, edgeDistO / occTaper));
        var otCap = oGapCap + (capProfile[ot] - oGapCap) * (0.5 - 0.5 * Math.cos(Math.PI * ou));
        if (otCap < capProfile[ot]) { capProfile[ot] = otCap; if (role === "composer") occEdgeTaper[ot] = 1; }
      }
    }
  }
  /* ADAPTED: SnowTale makeCaps uses cap = maxH*sqrt(edgeDist/(maxH*2.2)) on free edges. B0 keeps
   * its own edge model instead: capsule rounded ends use a cosine taper, Composer tapers its
   * capacity with the card's corner radius (cosine across tl/tr, zero at the outer bin edge),
   * and Ground/Composer under a solid occluder use the real gap cap. Applying the
   * reference sqrt on top collapsed narrow single-bin fixtures and broke the 80%/65% plow
   * thresholds, so it is recorded as an intentional adaptation rather than silently changing
   * the frozen geometry contract. */
  /* SnowFX v2.1 R2（真机视觉融合）：悬在面上方很近的一排控件（输入卡片顶沿上方的状态胶囊行）——相邻两枚之间的
   * 窄缝里（≤ ZU_SNOW_OCCLUDER_ROW_GAP），雪也只长到控件下沿的间隙为止，并且不参与雪丘抬顶。以前缝里的列按自由
   * 雪面算容量（24px＋雪丘），再被下面的边界余弦过渡抬回去，鼓成一个个月牙土丘把胶囊下半截埋掉。 */
  if (occluders.length > 1 && role !== "capsule") {
    for (var ai = 0; ai < occluders.length; ai++) for (var bi = 0; bi < occluders.length; bi++) {
      if (ai === bi) continue;
      var oa = occluders[ai], ob = occluders[bi], aR = oa.x + oa.width;
      if (!(ob.x > aR && ob.x - aR <= ZU_SNOW_OCCLUDER_ROW_GAP && Math.abs((ob.y + ob.height) - (oa.y + oa.height)) <= 2)) continue;
      var rowCap = Math.max(0, (baseY - (oa.y + oa.height)) - safetyInset);   /* 缝里各列共用这一排控件下沿到面基线的间隙 */
      for (var gi = 0; gi < count; gi++) {
        var gcx = (bins[gi].left + bins[gi].right) * 0.5;
        if (gcx > aR && gcx < ob.x && rowCap < capProfile[gi]) { capProfile[gi] = rowCap; gapCapped[gi] = 1; }
      }
    }
  }
  /* （这里曾有一段「遮挡边界余弦过渡」：rawCap 在循环前整份拷贝，循环里 rawCap[sj] > capProfile[sj] 恒假，自 1.2.1
   * 起从未执行；独立审查 r3-fusion F5 指出后删除。遮挡边界两侧的连续性由 deposit 的穹顶与 relax 的转入钳制保证。） */
  for (var bi2 = 0; bi2 < count; bi2++) {
    binW[bi2] = bins[bi2].right - bins[bi2].left;
    shelf[bi2] = raised && bins[bi2].left >= raised.left && bins[bi2].left < raised.right ? raised.y : baseY;
  }
  binFloor = raised ? shelf : baseProfile;
  /* SnowFX（主线程每帧预算）：最高雪沿缓存——雪花触面快判的依据（快判是顶层的 zuSnowCrossingSkips，仿真层的 crossing 调它）。
   * topCache.limit＝本面当前最高雪沿的 y（各列 binFloor−heights 的最小值）；topCache.step＝它对哪个物理步有效，-1＝作废。
   * 雪只会因为「长高」越过缓存（变矮只会让快判更保守）。仿真层每个物理步第一次用到时整面重算，两步之间怎么抬都不碍事；
   * 一个物理步之内落雪循环正在逐片调快判，所以抬雪的路径各自管好缓存：
   *   · deposit 落完顺手把落过雪的列压进限值（缓存有效时）；place／giveMass／receiveDump 都经 deposit，不另管；
   *   · relax／smoothGapRidge 的搬运会把低列抬过原来的最高雪沿（基线落差处）：应用过非零搬运量就作废（step=-1，下一次快判先重算）；
   *   · 不走 deposit 的其余抬雪路径（列间搬运 shiftMass、几何迁移 importSegment、丘区落种 shapeDune）也直接作废——
   *     它们现在都在落雪循环之外调用，作废是为了不依赖这个调用时序。 */
  var topCache = { limit: 0, step: -1, x0: x0, x1: x1 };
  function highestTop() {
    var m = Infinity;
    for (var i = 0; i < count; i++) { var t = binFloor[i] - heights[i]; if (t < m) m = t; }
    return m;
  }
  function capTotal() {
    var sum = 0;
    for (var ci = 0; ci < count; ci++) sum += capProfile[ci] * binW[ci];
    return sum;
  }
  /* Open-wing fill of this pile: mass and capacity of the columns no occluder shadows (the auto-plow
   * ground gate reads this every step; snapshot() allocated three arrays per call before). */
  function openFill() {
    var mass = 0, cap = 0;
    for (var oi = 0; oi < count; oi++) {
      var cx = (bins[oi].left + bins[oi].right) * 0.5, shadowed = false;
      for (var oj = 0; oj < occluders.length; oj++) {
        if (cx >= occluders[oj].x && cx <= occluders[oj].x + occluders[oj].width) { shadowed = true; break; }
      }
      if (shadowed) continue;
      /* 丘区列不进翼区门（goal 11.5：日常清雪保丘）——门衡量的是「车道」的填充率，
       * 丘是积雪的去处不是待清对象；否则丘一成形自动铲车就永远满足触发阈值。 */
      if (duneZone && duneZone[oi]) continue;
      mass += heights[oi] * binW[oi]; cap += capProfile[oi] * binW[oi];
    }
    return { mass: mass, cap: cap };
  }
  function widthOf(index) { return bins[index].right - bins[index].left; }
  function indexAt(x) {
    var low = 0, high = count - 1;
    while (low < high) {
      var middle = (low + high) >>> 1;
      if (x >= bins[middle].right) low = middle + 1; else high = middle;
    }
    return low;
  }
  function floorAt(x) {
    if (raised) return x >= raised.left && x < raised.right ? raised.y : baseY;
    if (!Number.isFinite(x)) return baseY;
    return baseProfile[indexAt(Math.max(x0, Math.min(x1, x)))];
  }
  /* Living Snow World（SnowFX 5.1，goal §5/§7）：两侧自然雪丘的成形入口。目标轮廓由 setGeometry 的
   * 真实空间规划生成，这里只负责落地：targets 与 pile 列一一对齐，capacity 模式（withMass=false）只抬
   * 容量不落质量——几何换代时先于质量迁移调用，旧丘质量才经 importSegment 搬得进来；mass 模式把
   * 缺口补成目标高度（质量入账 spawned，与普通积雪同一套账本）。gapCapped 列（上方控件压住）永远
   * 薄雪、不参与；目标 >0.8px 的列登记 duneZone——relax 的松散角阈值与自动铲车翼区门都认这份登记。
   * 容量＝目标＋增长余量（降雪继续堆积不进 capLoss）。返回落地的质量（capacity 模式恒 0）。 */
  function shapeDune(targets, withMass) {
    if (role !== "ground" || !targets || targets.length !== count) return 0;
    if (!duneZone) duneZone = new Uint8Array(count);
    var mass = 0;
    for (var i = 0; i < count; i++) {
      var target = targets[i];
      if (!Number.isFinite(target) || target <= 0 || gapCapped[i]) continue;
      if (target > 0.8 && !duneZone[i]) zoneDirty = true;
      if (target > 0.8) duneZone[i] = 1;
      /* SnowFX 5.2：增长余量以比例为主（峰顶与坡上同步长高，轮廓不变形），常数项收到 3px——
       * 以前每列都加 0.4×厚度（默认 17.6px）的定额余量，均匀降雪把峰谷一起填到上限，丘被削成平台。 */
      var headroom = target * 0.25 + Math.min(surfaceMaxDepth * 0.4, 3);
      var cap = Math.min(target + headroom, baseY - top);
      if (cap > capProfile[i]) capProfile[i] = cap;
      else if (!withMass && target < surfaceMaxDepth) {
        /* Keep planned dune feet and inner transitions softly contoured under ongoing snowfall
         * without steepening the outer slope beyond ZU_DUNE_SLOPE_MAX. */
        var footCap = Math.max(heights[i], target + 2.5);
        if (footCap < capProfile[i]) capProfile[i] = footCap;
      }
      if (!withMass) continue;
      var add = Math.max(0, target - heights[i]), w = binW[i];
      if (add <= 0) continue;
      if (density) {
        var oldMass = heights[i] * density[i] * w;
        /* 按新雪 ρ=1 落种：雪堆的质量／体积口径是「提取按质量、回铺按 ρ=1 落地」，落成沉实密度会让任何
         * 「铲起再放下」把体积放大 ρ 倍（试过 0.9×上限＝3.15：点一下坑，两侧的高墙立刻把坑填平）。
         * 丘的轮廓稳定性改由 bodyStep 的丘区豁免解决。 */
        heights[i] += add;
        if (heights[i] > 1e-12) density[i] = Math.min(ZU_SNOW_DENSITY_MAX, (oldMass + add * w) / (heights[i] * w));
      } else heights[i] += add;
      mass += add * w;
    }
    if (!withMass) taperUnderFeet();   /* SnowFX 5.2 R4：车道容量定下来之后，长条两端才收得成坡脚（见 taperUnderFeet） */
    capDirty = true;
    if (mass > 0) { spawned += mass; relaxActive = true; topCache.step = -1; }   /* 落种的雪可能成为新的最高雪沿：缓存作废 */
    return mass;
  }
  /* SnowFX 5.2 R4 · 长条收脚：地面上方宽遮挡物（输入卡片）底下的长条积雪，在贴着车道的那一端按车道容量收成坡脚。
   * 长条的容量由卡片与地面的真实间隙钉死（gapCapped），规划把两侧车道压到薄雪层（shapeDune 的 footCap）之后，长条与车道之间
   * 就是一面竖直雪壁：满雪时 20px（间隙 28、厚度 48），厚间隙场景 40px 以上；丘脚与车道的过渡本来就是平滑的，长条却直角收边。
   * 做法：对每段 ≥120px 的 gapCapped 连段，从靠车道的那一列起、按「车道容量＋(本列容量−车道容量)×(1−s)²」只降不升地改容量，
   * s 由 1（贴车道）平滑降到 0（坡长 ZU_SNOW_FOOT_RUN×高差 处）。最大坡度 1.98／ZU_SNOW_FOOT_RUN px/px（1.5 时 ≈1.32 px/px、约 53°），
   * 相邻列落差 ≤ 3.96px（列宽 3），叠上长条自身的起伏 ≤ 4.7px；长条的起伏按比例保留（各列按自己的容量收）。只在容量模式（规划）里跑、每次换几何跑一次；不改 heights、不碰账本；
   * 车道不比长条矮（没有规划的裸地面）、窄遮挡物（胶囊）、坡长不足时原样不动。返回改动的列数。 */
  function taperUnderFeet() {
    if (role !== "ground" || !occluders.length || x1 - x0 < 120) return 0;
    var changed = 0, i = 0;
    while (i < count) {
      if (!gapCapped[i]) { i++; continue; }
      var a = i;
      while (i < count && gapCapped[i]) i++;
      var b = i - 1;
      if (bins[b].right - bins[a].left < 120) continue;
      changed += taperFoot(a, b, -1) + taperFoot(a, b, 1);
    }
    if (changed) capDirty = true;
    return changed;
  }
  function taperFoot(a, b, dir) {
    var edge = dir < 0 ? a : b, out = edge + dir;   /* out＝车道侧紧邻的自由列 */
    if (out < 0 || out >= count || gapCapped[out]) return 0;
    var laneCap = capProfile[out], base = 0, k;
    for (k = a; k <= b; k++) if (capProfile[k] > base) base = capProfile[k];
    var span = base - laneCap;
    if (!(span > 0.5)) return 0;   /* 车道不比长条矮：没有断崖可收 */
    var run = Math.max(18, span * ZU_SNOW_FOOT_RUN);
    var outX = (bins[out].left + bins[out].right) * 0.5, n = 0;
    for (k = edge; k >= a && k <= b; k -= dir) {   /* 从贴车道的一列往长条里走 */
      var s = 1 - Math.abs((bins[k].left + bins[k].right) * 0.5 - outX) / run;
      if (s <= 0) break;
      s = s * s * (3 - 2 * s);
      var target = laneCap + (capProfile[k] - laneCap) * (1 - s) * (1 - s);
      if (target < capProfile[k]) { capProfile[k] = target; n++; }
    }
    return n;
  }
  /* 丘区质量（可按左右半面拆分——调试面 duneMassLeft/Right 的数据源；只读、无分配）。 */
  function duneMass(side) {
    if (!duneZone) return 0;
    var mid = (x0 + x1) * 0.5, sum = 0;
    for (var i = 0; i < count; i++) {
      if (!duneZone[i]) continue;
      var cx5 = (bins[i].left + bins[i].right) * 0.5;
      if (side === "left" && cx5 > mid) continue;
      if (side === "right" && cx5 <= mid) continue;
      sum += heights[i] * (density ? density[i] : 1) * binW[i];
    }
    return sum;
  }
  /* x 是否落在丘区列（滚雪球只认丘坡下滚的依据；普通积雪面维持「放哪儿停哪儿」）。 */
  function duneAt(x) {
    return !!(duneZone && Number.isFinite(x) && x >= x0 && x <= x1 && duneZone[indexAt(x)]);
  }
  /* 这一侧丘区的内缘 x（从外缘向内第一个被控件压住的列中心；整面开阔没有贴面控件时返回 null）。
   * 自动铲车路线与挖雪范围用它把「通行车道」和「雪丘主体」分开（goal 11.5：清雪保丘）。 */
  function duneInnerX(side) {
    if (side !== "left" && side !== "right") return null;
    if (side === "left") { for (var i = 0; i < count; i++) if (gapCapped[i]) return (bins[i].left + bins[i].right) * 0.5; }
    else { for (var j = count - 1; j >= 0; j--) if (gapCapped[j]) return (bins[j].left + bins[j].right) * 0.5; }
    return null;
  }
  /* SnowFX 5.2：该列雪的密度（无密度场时恒 1）——着地下陷量按它判松实：新雪陷、压实雪不陷。只读。 */
  function densityAt(x) {
    if (!density || !Number.isFinite(x)) return 1;
    return density[indexAt(Math.max(x0, Math.min(x1, x)))];
  }
  function sameShelf(a, b) {
    if (!raised) return true;
    var left = Math.min(a, b), right = Math.max(a, b);
    return right < raised.left || left >= raised.right || (left >= raised.left && right < raised.right);
  }
  function total() {
    var sum = 0;
    /* F11：snowBody 下账本口径＝质量（面积×密度）；关闭时 ρ≡1，乘法逐位同旧实现。 */
    if (density) for (var i = 0; i < count; i++) sum += heights[i] * density[i] * binW[i];
    else for (var j = 0; j < count; j++) sum += heights[j] * binW[j];
    return sum;
  }
  function deposit(x, mass, requireTransfer) {
    if (!Number.isFinite(x) || x < x0 || x > x1 || !Number.isFinite(mass) || mass < 0) return false;
    if (!Number.isFinite(spawned + mass) || spawned + mass > Number.MAX_SAFE_INTEGER || (mass > 0 && spawned + mass === spawned)) return false;
    spawned += mass;
    var center = indexAt(x);
    /* Bounded sub-bin raised-cosine kernel (radius ~2.8 bins) strictly within sameShelf;
     * conserves exact 2D snow area A = sum(h_i * dx_i) via dh_i = dA * w_i / dx_i. */
    var radius = Math.max(widthOf(center) * 2.8, 7);
    var targets = [], remaining = mass;
    for (var d = -3; d <= 3; d++) {
      var index = center + d;
      if (index < 0 || index >= count) continue;
      var cx = (bins[index].left + bins[index].right) * 0.5;
      if (!sameShelf(cx, x)) continue;
      var u = Math.abs(cx - x) / radius;
      if (index !== center && u >= 1) continue;
      var w = u >= 1 ? 0.25 : 0.5 * (1 + Math.cos(Math.PI * u));
      if (w > 1e-4) targets.push({ index: index, weight: w });
    }
    /* SnowTale allowMoundGrowth (SnowPhysics.swift:317-328): a column that is nearly full may
     * raise its cap to maxH*(1.75+0.55*wave) so the drift forms a mound instead of a flat
     * plateau. ADAPTED for ZCode: (1) the ceiling is capped at 1.6x maxDepth (the user's
     * "积雪厚度" slider stays the dominant limit), (2) occluded columns (a Composer/Capsule
     * above this surface) keep their fixed gap cap so snow never pushes into the host control,
     * (3) capsule thin snow is excluded, (4) the growth is written to capProfile so the same
     * ledger/relax/import path stays conservative, (5) SnowFX 5.2 R3: ledges (the composer card
     * top) do not grow mounds (ZU_SNOW_LEDGE_MOUND_GROW = 1 caps them at the thickness in growCap).
     * SnowFX 5.2 R4.1：檐面整段跳过——R3 时靠「抬顶＝厚度×圆角 ≥ 现有容量」在数值上恰好不成立来挡，檐面容量有了起伏（≤ 厚度）之后
     * 这一道会满 94% 的列抬回厚度、把起伏抹平，所以在这里显式跳过。 */
    if (role !== "capsule" && role !== "composer" && (!(occluders.length && role === "ground") || duneZone)) {
      var moundCeiling = surfaceMaxDepth * 1.6;
      for (var mi = 0; mi < targets.length; mi++) {
        var mIdx = targets[mi].index;
        if (capProfile[mIdx] <= 0 || heights[mIdx] < capProfile[mIdx] * 0.94 || gapCapped[mIdx] || occEdgeTaper[mIdx]) continue;   /* 渐变列（occEdgeTaper）同 gapCapped：不抬 */
        /* 有遮挡的地面（输入卡片压着中段）：雪丘生长只允许发生在丘区列——车道列保持薄雪封顶（goal 5.1）。 */
        if (occluders.length && role === "ground" && !duneZone[mIdx]) continue;
        /* SnowFX 5.2：丘区列的容量由 shapeDune 按规划轮廓给（目标＋增长余量），不再走这条关于画面中线严格对称的
         * 抬顶锥——它把丘体低坡慢慢填成宽平台，是「人工平台顶」的来源；丘的形状只认规划轮廓与真实降雪。 */
        if (duneZone && duneZone[mIdx]) continue;
        var edgeDist = Math.min(mIdx + 0.5, count - mIdx - 0.5) * binWidth;
        /* 顶高从离面缘 1.1×厚度处起按同一坡度线性升到 1.6×厚度（起坡位置沿用原 sqrt(edgeT) 的 footprint；
         * 原 sqrt 在面缘处斜率 >1px/px，自己就会堆出侧壁）。面缘 1.1×厚度以内不抬：窄条雪面仍严格封顶在
         * 用户设置的厚度上（最大厚度语义不变）。 */
        var peak = Math.min(moundCeiling, surfaceMaxDepth + ZU_SNOW_MOUND_SLOPE * Math.max(0, edgeDist - ZU_SNOW_MOUND_FOOT * surfaceMaxDepth));
        /* 主线 #988：输入框圆角内容量按 cosine 收束到 0（cornerProfile）——雪丘抬顶同样按各列的圆角比例缩放，
         * 圆角里不再被雪丘抬回一条被竖直切掉的台地（峰顶列与其两侧的穹顶都乘各自列的比例）。 */
        var grown = peak * cornerProfile[mIdx];
        if (grown <= capProfile[mIdx]) continue;
        /* SnowFX v2（CP2 S1）：雪丘是坡度受限的穹顶，不是单列抬顶。以前只抬高达到 94% 的那一列
         * （直接跳到 1.6×厚度），邻列仍停在原上限——relax 又受低位容量限制，于是堆出一圈带
         * 垂直侧壁的台地（实测相邻列落差 13.6px，即参考截图里的「锯齿状雪峰」）。现在以该列
         * 为顶、按 ZU_SNOW_MOUND_SLOPE 向两侧线性放低容量上限（取包络、只升不降，低于松弛阈值
         * 0.33px/px），真实起伏保留为宽顶低频雪丘；被上方控件钉死的列不抬，穹顶在那里收住。 */
        var mCx = (bins[mIdx].left + bins[mIdx].right) * 0.5;
        capProfile[mIdx] = grown;
        capDirty = true;
        for (var side = -1; side <= 1; side += 2) {
          for (var mj = mIdx + side; mj >= 0 && mj < count; mj += side) {
            if (gapCapped[mj] || occEdgeTaper[mj]) break;   /* 上方控件钉死／被边缘渐变压低的列不抬：穹顶在这里收住 */
            var jCx = (bins[mj].left + bins[mj].right) * 0.5;
            if (!sameShelf(jCx, mCx)) break;
            var cone = (peak - ZU_SNOW_MOUND_SLOPE * Math.abs(jCx - mCx)) * cornerProfile[mj];
            if (cone <= capProfile[mj]) break;          /* 已低于现有上限：穹顶到此为止 */
            capProfile[mj] = cone;
          }
        }
      }
    }
    var landed = 0, touched = targets;   /* touched＝最初那批落点：pass 循环里 targets 会被换成还有余量的子集 */
    for (var pass = 0; pass < 7 && remaining > 0 && targets.length; pass++) {
      var weightSum = 0, next = [], used = 0;
      targets.forEach(function (bin) { weightSum += bin.weight; });
      targets.forEach(function (bin) {
        var capacity = Math.max(0, (capProfile[bin.index] - heights[bin.index]) * widthOf(bin.index));
        var amount = Math.min(capacity, remaining * bin.weight / weightSum);
        /* F11：新雪以隐含密度 1 落地（高度吃满 mass/w），落列的平均密度按质量混合回推——
         * 列质量严格增加 amount，ρ 被新雪稀释向 1 收敛且有界 ≤ ZU_SNOW_DENSITY_MAX。 */
        if (density) {
          var wNew = widthOf(bin.index), oldMass = heights[bin.index] * density[bin.index] * wNew;
          /* SnowFX 5.2 R3：按容量填满时高度精确落到容量上（见 importSegment 的同款注释：回推差 1ulp 会让满列留下浮点余量）。 */
          heights[bin.index] = amount === capacity && capacity > 0 ? capProfile[bin.index] : heights[bin.index] + amount / wNew;
          /* SnowFX 5.2 R2：新雪落在断面上——盖住多少褪多少（按厚度比例）。 */
          if (freshCut && freshCut[bin.index] > 0) { if (heights[bin.index] > 1e-12) freshCut[bin.index] *= (heights[bin.index] - amount / wNew) / heights[bin.index]; cutVersion++; }
          if (heights[bin.index] > 1e-12) density[bin.index] = Math.min(ZU_SNOW_DENSITY_MAX, (oldMass + amount) / (heights[bin.index] * wNew));
        } else heights[bin.index] = amount === capacity && capacity > 0 ? capProfile[bin.index] : heights[bin.index] + amount / widthOf(bin.index);
        used += amount;
        if (capacity > amount + 1e-12) next.push(bin);
      });
      remaining = Math.max(0, remaining - used);
      landed += used;
      if (!(used > 0)) break;
      targets = next;
    }
    /* 最高雪沿缓存：落过雪的列逐个压进去。只在缓存没作废时维护——作废态的数值没人读，下一次快判会整面重算。 */
    if (landed > 0 && topCache.step >= 0) {
      for (var tci = 0; tci < touched.length; tci++) {
        var tcTop = binFloor[touched[tci].index] - heights[touched[tci].index];
        if (tcTop < topCache.limit) topCache.limit = tcTop;
      }
    }
    capLoss += remaining;
    if (flow) flow("deposit", mass, landed, remaining);   /* SnowFX 5.2 R2：质量追踪（P1-05），见 pileFlow */
    /* SnowFX 5.2 R4.1：落在回盖期列上的雪把整段断面拉平（见 levelFreshCut）——铲后回盖不再是一个个互不相连的小雪块。 */
    if (landed > 0 && cutBase[center] === cutBase[center] && heights[center] - cutBase[center] < ZU_SNOW_CUT_COVER) levelFreshCut(center);
    /* SnowFX v2.1 R2 · S01：只有真实落下的雪才唤醒松弛。列已满（全部进 capLoss）时以前也会置位，
     * 于是每一片落在满列上的雪花都让下一次 relax 白扫一遍。 */
    if (landed > 0) relaxActive = true;
    if (requireTransfer && remaining === mass) return null;
    return true;
  }
  /* SnowFX 5.2 R4.1 · 铲后回盖整平：单片雪花的质量相当于一块 7px 半径、1px 厚的雪饼——落在厚雪上互相叠成整体，落在刚铲过的薄残底上
   * 就是一个个互不相连的小雪块（车辙回盖读作「一排小雪块」）。雪落在「回盖期」的列上时（最近被削过、削后残底之上不足
   * ZU_SNOW_CUT_COVER px、削后不到 ZU_SNOW_CUT_COVER_S 秒），以落点为中心、向两侧扩到回盖期连段的边界（各至多 ZU_SNOW_CUT_LEVEL_RUN px，
   * 不跨承载线），把这一段「残底之上的回盖」朝平均回盖拉 ZU_SNOW_CUT_LEVEL_LAMBDA：高于目标的列按比例给、低于目标的列按比例收，升高的列
   * 不超过自己的容量；两边总量相等，Σh·ρ·w 严格不变。残底（cutBase＝削后的厚度）本身不动——铲车残道、鼠标扫出的沟都原样保留。
   * 回盖超过 28px 或超时后不再整平，之后的落雪照旧（厚底上的自然起伏）。
   * 不借 freshCut 做判据：它是材质的断面强度，落一片雪就按厚度比例衰减（残底 0.3px 的列落一片就掉到 0.03），撑不过回盖期。
   * 只在落到回盖期列上的沉积里跑（回盖期里每片落雪都会进来，高密度时每帧几次；窗口两侧各 ≤40px、三趟短循环），不是每帧全量扫描。 */
  function levelFreshCut(center) {
    var cxC = (bins[center].left + bins[center].right) * 0.5, lo = center, hi = center, i;
    while (lo > 0 && inCutWindow(lo - 1) && cxC - (bins[lo - 1].left + bins[lo - 1].right) * 0.5 <= ZU_SNOW_CUT_LEVEL_RUN && sameShelf(cxC, (bins[lo - 1].left + bins[lo - 1].right) * 0.5)) lo--;
    while (hi < count - 1 && inCutWindow(hi + 1) && (bins[hi + 1].left + bins[hi + 1].right) * 0.5 - cxC <= ZU_SNOW_CUT_LEVEL_RUN && sameShelf(cxC, (bins[hi + 1].left + bins[hi + 1].right) * 0.5)) hi++;
    if (hi - lo < 2) return 0;
    /* 整平的是「削后回盖」这一层的几何，不是质量、也不是整列厚度：目标厚度_i＝残底_i（cutBase）＋连段的平均回盖。只拉平回盖层，
     * 削出来的地形（铲车残道、鼠标扫出的沟、沟底的起伏）原样保留；高于目标的列按本列密度折质量给出（密度不变），低于目标的列以 ρ＝1
     * 收下再混合回推平均密度（与 relax 同口径）；升高的列不超过自己的容量。两边总量取小后按比例缩，Σh·ρ·w 严格不变。
     * （按质量平均会把压实核心的质量搬给松散的邻列——等厚的雪面被搅出高低；按整列厚度平均会把扫沟里的雪搬到沟外。） */
    var coverSum = 0, widthSum = 0;
    for (i = lo; i <= hi; i++) { coverSum += (heights[i] - cutBase[i]) * binW[i]; widthSum += binW[i]; cutLevel[i] = 0; }
    var meanCover = coverSum / widthSum, give = 0, take = 0;
    for (i = lo; i <= hi; i++) {
      var dh = (cutBase[i] + meanCover - heights[i]) * ZU_SNOW_CUT_LEVEL_LAMBDA;
      if (dh > 0) { var room = Math.max(0, capProfile[i] - heights[i]); dh = dh < room ? dh : room; give += dh * binW[i]; }
      else take -= dh * (density ? density[i] : 1) * binW[i];
      cutLevel[i] = dh;
    }
    if (!(give > 0) || !(take > 0)) return 0;
    var kGive = give > take ? take / give : 1, kTake = take > give ? give / take : 1, moved = 0;
    for (i = lo; i <= hi; i++) {
      var d2 = cutLevel[i];
      cutLevel[i] = 0;
      if (!d2) continue;
      if (d2 > 0) {
        d2 *= kGive;
        if (!(d2 > 0)) continue;
        var w2 = binW[i], m2 = colMass(i);
        heights[i] += d2;
        if (density) density[i] = Math.min(ZU_SNOW_DENSITY_MAX, (m2 + d2 * w2) / (heights[i] * w2));
        moved += d2 * w2;
      } else {
        d2 *= kTake;
        moved -= d2 * (density ? density[i] : 1) * binW[i];
        heights[i] += d2;
      }
    }
    /* 断面连段内多列改了高度：最高雪沿缓存按「只降不升」维护（与 deposit 同式），不作废——作废会让同一物理步里后面每片雪花的触面快判
     * 都整面重算（回盖期里每帧都有几次整平，对抗审查实测物理步 +0.5%～4%）。只降不升是安全的：快判要求 limit ≤ 真实最高雪沿，
     * 连段外没动、连段里的列逐个压进去，升高的列一定被看到；窗口里整体变矮时 limit 偏保守到本物理步结束。 */
    if (topCache.step >= 0) {
      var tcTop2 = Infinity;
      for (i = lo; i <= hi; i++) { var ty2 = binFloor[i] - heights[i]; if (ty2 < tcTop2) tcTop2 = ty2; }
      if (tcTop2 < topCache.limit) topCache.limit = tcTop2;
    }
    return moved * 0.5;
  }
  /* 整平窗口里的邻列：回盖不到 1.6 倍回盖期厚度都在——大雪块刚把一列顶过回盖线时它自己不再触发整平，但邻列落雪时仍把它一起拉平。 */
  function inCutWindow(i) { return cutBase[i] === cutBase[i] && heights[i] - cutBase[i] < ZU_SNOW_CUT_COVER * 1.6; }
  function extract(left, right, fraction, limit, wholeBins) {
    if (!Number.isFinite(left) || !Number.isFinite(right) || right < left || !Number.isFinite(fraction) || fraction < 0 || fraction > 1 ||
        (limit !== undefined && (!Number.isFinite(limit) || limit < 0))) return null;
    var first = indexAt(left), last = indexAt(right), available = 0;
    function coveredWidth(index) {
      var bin = bins[index], center = (bin.left + bin.right) / 2;
      if (wholeBins) return center >= left && center < right ? widthOf(index) : 0;
      return Math.max(0, Math.min(bin.right, right) - Math.max(bin.left, left));
    }
    if (limit !== undefined) for (var index = first; index <= last; index++) available += heights[index] * coveredWidth(index) * fraction * (density ? density[index] : 1);
    var scale = limit === undefined || available <= limit || !available ? 1 : limit / available;
    var removed = 0;
    for (var i = first; i <= last; i++) {
      var overlap = coveredWidth(i);
      var amount = heights[i] * overlap * fraction * scale;
      heights[i] = Math.max(0, heights[i] - amount / widthOf(i));
      /* F11：铲/滚/清按深度削，但报出去的账是质量（该列密度加权）；关闭时 ×1 逐位同旧。 */
      removed += density ? amount * density[i] : amount;
      /* SnowFX 5.2 R2：被削过的列留一笔新鲜断面（材质画切面），随落雪与时间褪去。 */
      if (overlap > 0) markCut(i, fraction * scale);
    }
    if (removed > 0) relaxActive = true;
    extracted += removed;
    if (flow) flow("extract", limit === undefined ? removed : Math.min(limit, available), removed, 0);
    return removed;
  }
  /* 不跨列搬运的分界（铲斗线／补丁远端挡墙）：落在 x 上的那一对相邻列。放在雪堆作用域里只建一次——
   * 此前写在 relax() 体内，每个雪堆每个物理步都新建一个闭包（第三轮审查）。 */
  function barrierAt(x) {
    var b = indexAt(x);
    if ((bins[b].left + bins[b].right) / 2 < x) b++;
    return b;
  }
  /* SnowFX 5.2 R2：雪崩接管的列区间（29 的 ranges(region)：平坦数组 [i0,i1,i0,i1,…]，列下标、闭区间）。普通安息角松弛
   * 不在这些区间里搬——否则两遍就抹平，看不见滑移；由雪崩模块带动量的通量自己搬、搬完交还。区间为空时零开销。 */
  function inAvalancheZone(i) {
    /* SnowFX 5.2 R2 复核：按「列对与接管区间相交」判，不是「列对完整落在区间内」——旧判据下边界列对
     * (i1, i1+1)／(i0−1, i0) 不受暂停，relax 一遍遍把窗口边缘列的雪拖出去（雪崩自己把窗外当挡墙、
     * 滑移通量过不去，质量却从 relax 这条缝漏走），边界扰动再经 advanceActive 的动量混合传进窗口内部。 */
    for (var z = 0; z < relaxZones.length; z += 2) if (i + 1 >= relaxZones[z] && i <= relaxZones[z + 1]) return true;
    return false;
  }
  function relax(blade, wall, zones) {
    relaxZones = zones && zones.length ? zones : NO_ZONES;
    var barrier = blade === undefined ? -1 : barrierAt(blade);
    /* SnowFX 5.2：第二道挡墙（活动 MPM 补丁的远端），语义与铲斗线相同——两侧各自安息角松弛，互不越界。 */
    var wallBar = wall === undefined || !Number.isFinite(wall) || wall < x0 || wall > x1 ? -1 : barrierAt(wall);
    /* A pile with no transfer in its last pass and nothing deposited/extracted since cannot
     * produce one now (same heights, same caps): skip. An active blade keeps it live. */
    if (!relaxActive && barrier < 0) return;
    /* Symmetric buffered pair transfer: calibrated slope threshold, order-independent,
     * bounded outflow per bin so heights stay >= 0 and <= maxDepth with exact area conservation. */
    var moved = false, applied = false, pass, lo = count, hi = -1;
    for (pass = 0; pass < 2; pass++) {
      for (var i = 0; i + 1 < count; i++) {
        var hI = heights[i], hJ = heights[i + 1];
        if (hI === 0 && hJ === 0) continue;                       /* empty pair: nothing can move */
        if (i + 1 === barrier || i + 1 === wallBar || (raised && shelf[i] !== shelf[i + 1]) || (relaxZones.length && inAvalancheZone(i))) continue;
        var difference = hI - hJ;
        var wi = binW[i], wj = binW[i + 1];
        var thresh = Math.min(1.0, Math.max(0.45, (wi + wj) * 0.165));
        /* Living Snow World（goal 5.3）：丘区列按松散雪的稳定角松弛（tan 32°≈0.62）——普通薄雪的
         * 0.165px/px 阈值会把雪丘摊成薄饼；挖出的陡壁、卸雪堆起的高坡超过稳定角时才搬运，松弛到
         * 自然坡度为止（转移量仍受每拍流出/流入上限约束，不会一次塌光）。 */
        /* SnowFX 5.2：安息角随压实度——新雪（ρ≈1）tan 32°≈0.62，压实雪（ρ→2.2）tan 38°≈0.78。
         * 被踩过、被铲斗压过或自然沉实的雪更陡才滑；新雪一超过 32° 就向低处转移（有限迭代、稳定后休眠）。 */
        if (duneZone && (duneZone[i] || duneZone[i + 1])) {
          var rho = density ? Math.max(density[i] || 1, density[i + 1] || 1) : 1;
          thresh = Math.max(thresh, (wi + wj) * (0.62 + 0.16 * Math.min(1, Math.max(0, (rho - 1) / 1.2))));
        }
        if (Math.abs(difference) <= thresh) continue;
        var high = difference > 0 ? i : i + 1, low = difference > 0 ? i + 1 : i;
        var wH = binW[high], wL = binW[low];
        var roomCap = capProfile[low];
        /* SnowFX 5.2 R3 · 窄塔柱放血（质量守恒）：高列若是一座窄塔——另一侧在 ZU_SNOW_TOWER_RUN 列内就跌掉
         * ≥ ZU_SNOW_TOWER_DROP px（或到面缘／承载线）——它的邻列即使已经填到自己的容量，也允许接收雪，
         * 接到这对列回到安息角坡度为止。此前流入一律钳在接收列容量上：塔柱两侧的列都满、塔柱自己立着不动，
         * 任何来源（容量迁移的梳齿、块体落点、卸雪堆）堆出的 3px 宽雪柱永远松不掉。宽丘（跑满窗仍是高处）不受影响。 */
        /* 只在地面面上生效：檐口／胶囊的雪薄、每个小雪包都「窄」，放血会抹掉伙伴、梯子、雪檐落脚的微地形（buddy-ladder L02 的
         * 起跳时序随之漂移）；针柱问题本身只出在地面雪丘（窗缘、丘脚）。 */
        if (role === "ground" && Math.abs(difference) >= ZU_SNOW_TOWER_DROP && !gapCapped[low] && !hardCap[low]) {
          var towerTop = heights[high], tk = high, td = high === i ? -1 : 1, tower = false;   /* td＝背向接收列（往塔柱另一侧） */
          /* SnowFX 5.2 R3 · 雪裙传播：高列自己是雪裙列（放血抬过容量、现高仍高出原容量 ≥ DROP）→ 它向外的满列照旧有余量，
           * 塔柱的质量顺着雪裙一层层摊出去，相邻落差降到 DROP 以下为止。 */
          if (bleedRaised[high] && towerTop - bleedBase[high] >= ZU_SNOW_TOWER_DROP) tower = true;
          for (var ts = 0; !tower && ts < ZU_SNOW_TOWER_RUN; ts++) {
            var tnk = tk + td;
            if (tnk < 0 || tnk >= count || (raised && shelf[tnk] !== shelf[tk])) { tower = true; break; }   /* 塔柱贴面缘／承载线：另一侧就是边界 */
            /* 跌掉 ≥ DROP，或撞上雪裙列（近侧雪裙已摊到与塔顶齐平，另一侧的满列也该接收——否则塔只往一侧放平） */
            if (heights[tnk] < towerTop - ZU_SNOW_TOWER_DROP || bleedRaised[tnk]) { tower = true; break; }
            tk = tnk;
          }
          if (tower && towerTop - thresh > roomCap) roomCap = towerTop - thresh;
        }
        var transfer = Math.max(0, Math.min(
          (Math.abs(difference) - thresh) * 0.22 * Math.min(wH, wL),
          heights[high] * (density ? density[high] : 1) * wH * 0.45,   /* F11：按质量限流出（snowBody） */
          Math.max(0, (roomCap - heights[low]) * wL) * 0.45
        ));
        if (roomCap > capProfile[low]) relaxRoom[low] = Math.max(relaxRoom[low], roomCap);
        relaxDelta[high] -= transfer;
        relaxDelta[low] += transfer;
        if (i < lo) lo = i;
        if (i + 1 > hi) hi = i + 1;
        /* Sub-picopixel transfers are float dust: they cannot change a height double, so the pile counts as settled. */
        if (transfer > 1e-12) moved = true;
      }
      if (lo > hi) break;
      /* Apply and clear in one sweep over the touched range only; every entry outside it is zero.
       * F11（snowBody）：缓冲场里装的是质量——流出列按本列密度折成高度，流入列以密度 1 落地
       * 并混合回推平均密度，两侧账目相抵，Σh·ρ·w 不变。关闭时退化为按面积折高度的旧路径。 */
      for (var a = lo; a <= hi; a++) {
        var delta = relaxDelta[a], roomA = relaxRoom[a];
        relaxDelta[a] = 0;
        relaxRoom[a] = 0;
        if (delta !== 0) {
          applied = true;
          /* 塔柱放血的接收列可超过自己的容量（roomA），接到为止；容量随实高跟上（capFollow），下次迁移不把这截雪当超限拒收。 */
          var capA = roomA > capProfile[a] ? roomA : capProfile[a];
          /* SnowFX 5.2 R2 复核：流出列不按容量钳——丘区列本来就立在基础容量之上（规划轮廓播种的 86px 丘、容量 44），
           * 流出只会让高度下降，钳到容量等于把「容量之上的整段雪」凭空抹掉（雪檐从丘肩取雪后丘顶列一流出就丢几十个单位质量）。
           * 流出量上文已限在本列质量的 45% 以内，高度不会为负；容量只约束流入列。 */
          if (density && delta < 0) heights[a] = Math.max(0, heights[a] + delta / (density[a] * binW[a]));
          else if (density) {
            var wLow = binW[a], lowMass = heights[a] * density[a] * wLow;
            heights[a] = Math.max(0, Math.min(capA, heights[a] + delta / wLow));
            if (heights[a] > 1e-12) density[a] = Math.min(ZU_SNOW_DENSITY_MAX, (lowMass + delta) / (heights[a] * wLow));
          } else heights[a] = Math.max(0, Math.min(capA, heights[a] + delta / binW[a]));
          if (delta > 0 && roomA > capProfile[a] && heights[a] > capProfile[a]) {
            if (!bleedRaised[a]) { bleedRaised[a] = 1; bleedBase[a] = capProfile[a]; }   /* 雪裙列：记下被放血抬高之前的容量 */
            capProfile[a] = heights[a]; capDirty = true;
          }
        }
      }
      lo = count; hi = -1;
    }
    relaxActive = moved;
    /* 最高雪沿缓存作废：搬运会把低列抬过原来的最高雪沿（基线落差处）。按「应用循环里出现过非零搬运量」判，不按 moved——
     * moved 的 1e-12 闸值之下高度照样会变一点点（约 1e-13px，比高度的 ULP 大两个数量级）。 */
    if (applied) topCache.step = -1;
  }
  function crossing(x, y, nx, ny, radius) {
    radius = radius || 0;
    var dy = ny - y, dx = nx - x;
    if (Math.max(x, nx) + radius < x0 || Math.min(x, nx) - radius > x1) return null;
    var start = Math.max(0, indexAt(Math.min(x, nx) - radius) - 1);
    var end = Math.min(count - 1, indexAt(Math.max(x, nx) + radius));
    var bestTime = Infinity, bestX = 0, bestTop = 0, bestSide = false;
    if (raised && radius > 0 && dx !== 0) {
      var side = dx > 0 ? raised.left - radius : raised.right + radius;
      var sideTime = (side - x) / dx, sideY = y + dy * Math.max(0, Math.min(1, sideTime));
      /* The wall is a solid vertical face from raised.y to baseY. A ball
       * intersects it whenever its vertical span reaches into that range;
       * requiring sideY >= raised.y + radius let low ledges and large balls
       * pass straight through. */
      var wallHit = sideY + radius > raised.y && sideY - radius < baseY;
      var atWall = dx > 0 ? x <= side && nx >= side : x >= side && nx <= side;
      /* Already overlapping the wall at the start of the step: resolve it now
       * instead of letting the ball travel through the whole shelf. */
      var overlapping = dx > 0 ? x + radius > raised.left && x < raised.left : x - radius < raised.right && x > raised.right;
      if (wallHit && (atWall || overlapping) && sideTime <= 1) {
        bestTime = atWall ? Math.max(0, sideTime) : 0; bestX = side; bestTop = raised.y; bestSide = true;
      }
    }
    for (var i = start; i <= end; i++) {
      var left = bins[i].left, right = bins[i].right;
      var top = binFloor[i] - heights[i];
      /* Allow a ball that is already touching or slightly sunk into snow
       * (SnowTale sinks 1.5pt) to resolve on the very next downward step. */
      if (dy > 0 && y <= top + 2) {
        var t = y >= top ? 0 : (top - y) / dy;
        if (t < 0 || t > 1 || t >= bestTime) continue;
        var hitX = x + dx * t;
        if (hitX + radius < left || hitX - radius > right) continue;
        bestTime = t; bestX = hitX; bestTop = top; bestSide = false;
      }
    }
    return bestTime === Infinity ? null : { t: bestTime, x: bestX, top: bestTop, side: bestSide, raised: raised };
  }
  function topAt(x) {
    if (!Number.isFinite(x) || x < x0 || x > x1) return null;
    return floorAt(x) - heights[indexAt(x)];
  }
  /* Lightweight capacity probe for the landing-gap share: avoids snapshot()'s Array.from
   * allocations on every flake landing (hot path at high fallSpeed). */
  function capAt(x) {
    if (!Number.isFinite(x) || x < x0 || x > x1) return 0;
    return capProfile[indexAt(x)];
  }
  /* Restore a mound cap that was already grown on the previous geometry, so a setGeometry
   * remount/resize does not clip snow that the reference would have kept.
   * SnowFX 5.2 R3 · unbounded（容量迁移专用）：搬的是旧几何里已经合法存在过的容量——规划丘可远超 1.6×厚度、卸雪堆到
   * 2.8×厚度——不再被「标准封顶 1.6×厚度」削平。此前旧规划高于 76.8 的段被削到同一个常数，新规划低于它的地方容量就成了
   * max(76.8, 新规划) 的平带，雪填满即平台（2026-12-27 真机 26 分钟：左丘两翼 18＋38 列、右丘左翼 39 列容量恰为 76.8）。
   * 落雪抬顶路径（deposit 里的抬顶锥）不经过这里，1.6× 的约束照旧（S03）。
   * SnowFX 5.2 R3 · 檐面：卡片顶不吃 unbounded——旧几何里按 1.6× 长过的檐面容量搬过来时，按檐面上限（积雪厚度×
   * ZU_SNOW_LEDGE_MOUND_GROW）重新封顶，热更新／换几何后旧雪丘不会原样回来。 */
  function growCap(x, value, unbounded) {
    if (!Number.isFinite(x) || x < x0 || x > x1 || !Number.isFinite(value) || value <= 0) return false;
    var idx = indexAt(x);
    /* SnowFX v2.1 R2：新几何上这一列头顶有控件（间隙钉死容量）时不再恢复旧雪丘——布局变窄后胶囊挪到此处，
     * 旧几何的 24px 上限会把雪抬回胶囊里（真机：换布局后状态胶囊下半截被埋）。 */
    if (gapCapped[idx] || occEdgeTaper[idx]) return false;
    /* 轮廓约束列（胶囊圆头／输入卡圆角／贴窗缘地面的锥形容量）不吃 unbounded：保持「标准封顶 × 锥形比例」的旧钳制——
     * 旧值被 1.6× 封顶后还要乘锥形比例，结果是沿锥形的平滑曲线（不是平台），雪形继续贴着圆头／在窗缘收成坡脚。 */
    if (hardCap[idx]) unbounded = false;
    /* 雪丘列的容量是 setGeometry 真实空间规划给的（可远超 1.6×厚度）：天花板取「标准封顶」与
     * 「现有容量」的较大者——迁移 carry 旧几何 grown cap 时不得把规划好的丘容量夹回去。 */
    var capCeiling = (unbounded === true && role !== "composer" ? Math.max(capProfile[idx], value)
      : Math.max(surfaceMaxDepth * (role === "composer" ? ZU_SNOW_LEDGE_MOUND_GROW : 1.6), capProfile[idx])) * cornerProfile[idx];
    var nextCap = Math.min(value, capCeiling);
    if (nextCap <= capProfile[idx]) return false;
    capProfile[idx] = nextCap;
    capDirty = true;
    relaxActive = true;
    return true;
  }
  function importSegment(left, right, mass, rho) {
    var span = right - left, transferred = 0, accepted = 0;
    if (!(rho > 0)) rho = 1;   /* F11：迁入雪的密度（缺省 1＝未压实） */
    if (!Number.isFinite(left) || !Number.isFinite(right) || !(span > 0) || !Number.isFinite(mass) || mass < 0) return null;
    if (right <= x0 || left >= x1) return mass;
    var first = indexAt(left), last = indexAt(right);
    for (var i = first; i <= last; i++) {
      var start = bins[i].left, end = bins[i].right;
      var overlap = Math.max(0, Math.min(end, right) - Math.max(start, left));
      if (!overlap) continue;
      /* F11：开启雪体时容量按质量算（列高上限 × 迁入密度）；迁入雪按自己的密度落地并与旧雪按质量混合。关闭时逐位同旧。
       * SnowFX 5.2 R3：按容量填满时高度精确落到容量上（不再 h＋amount/(ρ·w) 回推）——容量不是整值时（遮挡物底下的
       * 低频起伏）回推会差 1ulp，满列留下 1e-15 的「余量」，之后每片落在满列上的雪都落下浮点尘埃并唤醒松弛（S01 守的就是这个）。 */
      var room = Math.max(0, (capProfile[i] - heights[i]) * widthOf(i)), landRho = density ? Math.min(rho, ZU_SNOW_DENSITY_MAX) : 1;
      var part = mass * (overlap / span), amount = Math.min(part, room * landRho);
      if (density) {
        var wImp = widthOf(i), oldMass = heights[i] * density[i] * wImp;
        heights[i] = amount === room * landRho && room > 0 ? capProfile[i] : heights[i] + amount / (landRho * wImp);
        if (heights[i] > 1e-12) density[i] = Math.min(ZU_SNOW_DENSITY_MAX, (oldMass + amount) / (heights[i] * wImp));
      } else heights[i] = amount === room && room > 0 ? capProfile[i] : heights[i] + amount / widthOf(i);
      transferred += part; accepted += amount;
    }
    if (accepted > 0) { relaxActive = true; topCache.step = -1; }   /* 迁入的雪可能成为新的最高雪沿：缓存作废 */
    spawned += transferred;
    capLoss += Math.max(0, transferred - accepted);
    if (flow) flow("import", mass, accepted, Math.max(0, mass - transferred));
    return Math.max(0, mass - transferred);
  }
  /* 铲车卸雪（SnowFX 5.2）：把斗里的雪倒到 x 附近的坡脚并允许雪丘靠卸雪长高。先按落雪量抬容量
   * （硬顶＝max(规划容量, 厚度)×ZU_SNOW_DUMP_GROW 且不出面顶；上方有控件的列不抬；沿安息角坡形向两侧
   * 放低，与抬顶锥同法），再经 deposit 落地——此前卸雪只往现有容量里倒，丘满了就进 capLoss。
   * 返回实际落地的质量。
   * SnowFX 5.2 R4 · 卸雪内坡面：卸雪点两侧若有上限被控件钉死的列（输入卡片底下的长条），朝它那一面的容量不得高于
   * 「那一列的容量＋ZU_SNOW_DUMP_FACE_SLOPE×距离」——卸雪带落在丘脚（＝卡片侧沿）起 2–60px，旧写法在紧贴卡片的头几列
   * 就把容量顶到硬顶 134.4，锥形只往外放低 0.25px/px：厚雪车道连铲几趟后卡片两侧各立起一个平顶方块，贴卡片那面是竖直雪壁
   * （2026-12-28 固定种子 10 趟：最大相邻落差 128–130px；原版 84–111px）。现在贴卡片那面按 45° 收，方块成楔形雪堆。 */
  function receiveDump(x, mass) {
    if (!Number.isFinite(x) || !Number.isFinite(mass) || mass <= 0) return 0;
    var idx = indexAt(Math.max(x0, Math.min(x1, x))), w = widthOf(idx);
    if (!gapCapped[idx]) {
      /* On wide occluded ground, cap dump growth at a bounded non-compounding height so repeated
       * plow cycles cannot blow a side pile up into a viewport-high vertical wall next to the card. */
      var dumpCapMax = (role === "ground" && occluders.length > 0 && width >= 120)
        ? Math.min(baseY - top, Math.max(surfaceMaxDepth * 2.8, 96), (baseY - top) * 0.20)
        : Math.min(baseY - top, Math.max(capProfile[idx], surfaceMaxDepth) * ZU_SNOW_DUMP_GROW);
      var ceiling = Math.max(capProfile[idx], dumpCapMax) * cornerProfile[idx];
      var want = Math.min(ceiling, heights[idx] + mass / w + 2);
      var faceL = dumpFace(idx, -1), faceR = dumpFace(idx, 1);
      if (faceL.on && faceL.cap + ZU_SNOW_DUMP_FACE_SLOPE * faceL.dist < want) want = faceL.cap + ZU_SNOW_DUMP_FACE_SLOPE * faceL.dist;
      if (faceR.on && faceR.cap + ZU_SNOW_DUMP_FACE_SLOPE * faceR.dist < want) want = faceR.cap + ZU_SNOW_DUMP_FACE_SLOPE * faceR.dist;
      if (want > capProfile[idx]) {
        capProfile[idx] = want;
        capDirty = true;
        var cxD = (bins[idx].left + bins[idx].right) * 0.5;
        for (var side = -1; side <= 1; side += 2) {
          var face = side < 0 ? faceL : faceR;
          for (var j = idx + side; j >= 0 && j < count; j += side) {
            if (gapCapped[j]) break;
            var cxJ = (bins[j].left + bins[j].right) * 0.5;
            if (!sameShelf(cxJ, cxD)) break;
            var cone = (want - ZU_SNOW_MOUND_SLOPE * Math.abs(cxJ - cxD)) * cornerProfile[j];
            if (face.on) { var faceJ = face.cap + ZU_SNOW_DUMP_FACE_SLOPE * Math.abs(cxJ - face.cx); if (faceJ < cone) cone = faceJ; }
            if (cone <= capProfile[j]) break;
            capProfile[j] = cone;
          }
        }
      }
    }
    relaxActive = true;
    var before = capLoss, okD = deposit(x, mass, false);
    var gotD = okD === false || okD === null ? 0 : Math.max(0, mass - (capLoss - before));
    if (flow) flow("dump", mass, gotD, mass - gotD);
    return gotD;
  }
  /* SnowFX 5.2 R4 · 卸雪内坡面的量尺：从卸雪列往 dir 方向找第一列上限被控件钉死的列（最多 40 列），记它的列中心与容量。
   * 结果写进预分配的 dumpFaceScratch[dir]（卸雪期每步都调，不建对象）；on＝找到与否。 */
  var dumpFaceScratch = [{ on: false, cx: 0, cap: 0, dist: 0 }, { on: false, cx: 0, cap: 0, dist: 0 }];
  function dumpFace(idx, dir) {
    var out = dumpFaceScratch[dir < 0 ? 0 : 1];
    out.on = false;
    var cxF = (bins[idx].left + bins[idx].right) * 0.5;
    for (var j = idx + dir, n = 0, cxJ; j >= 0 && j < count && n < 40; j += dir, n++) {
      cxJ = (bins[j].left + bins[j].right) * 0.5;
      if (!sameShelf(cxJ, cxF)) break;   /* 与锥形同口径：不跨承载线／抬升檐口找钉死列 */
      if (!gapCapped[j]) continue;
      out.on = true; out.cx = cxJ; out.cap = capProfile[j]; out.dist = Math.abs(cxF - out.cx);
      break;
    }
    return out;
  }
  function snapshot() {
    /* F11：density／compaction 恒有（渲染侧不判空）：snowBody 关闭时 density 全 1、compaction 全 0（脚印记录与 snowBody 无关，由 stampFoot 调用方决定）。
     * 压实度＝(ρ−1)/(ρmax−1) 归一，只读导出；冰棱/水珠等是渲染侧的事，物理只暴露 density。
     * displayCap（SnowFX 5.1）：容量上限的实际最大值——雪丘列的容量远超 1.6×厚度，渲染顶线的显示
     * 封顶改认它（39 分段器），否则 100px 雪丘被削到 70px、角色与轮子悬空。
     * SnowFX 5.2 R3：封顶取「容量最大值」与「实高最大值」的较大者——事件型落雪（雪檐块体落地、雪崩堆积）会把少数列
     * 堆到容量之上，旧写法把这些列在显示时削到 capMax＋1，一排超限列削成同一个高度就是一条尺子般的平台
     * （2026-12-27 真机：左丘 29 列 111–131.7px 全被削到 110.6）。契约不变：封顶 ≥ 实际峰高。 */
    var snapDensity = new Array(count), snapCompaction = new Array(count), capMax = 0, hMax = 0;
    for (var ci = 0; ci < count; ci++) {
      snapDensity[ci] = density ? density[ci] : 1;
      var comp = density ? (density[ci] - 1) * (1 / (ZU_SNOW_DENSITY_MAX - 1)) : 0;
      snapCompaction[ci] = comp < 0 ? 0 : comp > 1 ? 1 : comp;
      if (capProfile[ci] > capMax) capMax = capProfile[ci];
      if (heights[ci] > hMax) hMax = heights[ci];
    }
    var displayTop = Math.max(capMax, hMax);
    return {
      id: id, epoch: epoch, paneKey: paneKey, role: role, subtype: subtype, layerKey: layerKey,
      x0: x0, x1: x1, top: top, baseY: baseY, raised: raised, radii: radii,
      supportSpan: supportSpan, occluders: occluders, allowed: allowed, degradeReason: degradeReason,
      maxDepth: surfaceMaxDepth, binWidth: binWidth,
      binEdges: bins.map(function (bin) { return [bin.left, bin.right]; }),
      baseProfile: Array.from(baseProfile), capProfile: Array.from(capProfile),
      displayCap: displayTop > surfaceMaxDepth ? displayTop : 0,
      bankFill: null,
      heights: Array.from(heights),
      density: snapDensity, compaction: snapCompaction,
      /* SnowFX 5.2 R2：丘区列标记（1＝规划出来的雪丘列）。多层雪丘（27）只给有丘的地面面派生背景／前景层。 */
      duneZone: duneZone ? Array.from(duneZone) : null,
      /* SnowFX 5.2 R2：各列的新鲜断面强度（0..1），没有断面时为 null。 */
      freshCut: freshCut ? Array.from(freshCut) : null
    };
  }
  function copyHeights(target) { Float64Array.prototype.set.call(target, heights); }
  /* SnowFX 5.2 R3 · 借阅视图的容量与显示封顶。drawSnapshot 的 drawPiles 只在几何换代时建一次，之后每帧只刷 heights／
   * density／zone／cut——capProfile 与 displayCap 停在换代那一刻的值：丘体靠卸雪／抬顶继续长高，渲染顶线却按旧封顶把超出的列
   * 削平（2026-12-27 真机：左丘 29 列实高 111–131.7px 全被削到 110.6，一条尺子般的平台顶）；几何查看器报出的「h > cap」也是它。
   * 容量数组只在变过时抄一遍（capDirty）；显示封顶＝max(容量最大值, 实高最大值)，实高每帧都在变，逐帧扫一遍（只比较）。 */
  var capDirty = true, capMaxLive = 0;
  function copyCaps(target) {
    if (capDirty) {
      capMaxLive = 0;
      for (var ci = 0; ci < count; ci++) { target.capProfile[ci] = capProfile[ci]; if (capProfile[ci] > capMaxLive) capMaxLive = capProfile[ci]; }
      capDirty = false;
    }
    var top = capMaxLive;
    for (var hi = 0; hi < count; hi++) if (heights[hi] > top) top = heights[hi];
    target.displayCap = top > surfaceMaxDepth ? top : 0;
  }
  /* SnowFX 5.2 R2：丘区标记的借阅刷新——只在 shapeDune 改过标记后拷一次（静止雪面每帧零拷贝）。 */
  function copyZone(target) {
    if (!target || target.length !== count) return;
    if (!duneZone) { if (zoneDirty) { for (var z = 0; z < count; z++) target[z] = 0; zoneDirty = false; } return; }
    if (!zoneDirty) return;
    for (var i = 0; i < count; i++) target[i] = duneZone[i];
    zoneDirty = false;
  }
  /* SnowFX 4.1 · 审查 A P1-2：渲染借阅快照逐帧刷新密度／压实（否则压实物永不可达）。关闭 snowBody 时两场恒为 1／0，不拷。 */
  function copyBody(targetDensity, targetCompaction) {
    if (!density) return;
    for (var i = 0; i < count; i++) { var rho = density[i]; targetDensity[i] = rho; var c = (rho - 1) * (1 / (ZU_SNOW_DENSITY_MAX - 1)); targetCompaction[i] = c < 0 ? 0 : c > 1 ? 1 : c; }
  }
  /* Mass-conserving pairwise diffusion used only for lateral Ground gap inflow: each step moves an
   * equal area from the higher column to its lower neighbour (buffered, both directions), so the
   * bottom ridge flattens into a soft drift with zero injection and zero loss.
   *
   * SnowFX 5.2 R2（P1-05）：搬运量改按「质量」结算。旧写法把面积（高度×列宽）从高列搬到低列、不看密度——
   * snowBody 开着时卡片缝里的地面列密度并不齐（刚落雪的列被 ρ=1 稀释、没落雪的列被自重压实），每搬一次总质量
   * 就差「搬运量×(ρ收−ρ付)」。它只在檐口／胶囊落雪分 15% 给正下方地面时被调用，所以纯地面场景账本是 1e-10、
   * 一有输入框顶沿就漏（固定布局 2 分钟实测 −283＝−6.0e-4；只在内存里摘掉这一句调用就回到 3e-16）。
   * 现在与 relax 同式：缓冲场里装的是质量，流出列按本列密度折高度（密度不变），流入列以 ρ=1 落地再混合，
   * Σh·ρ·w 不变；关闭 snowBody（density 为 null）时 ρ≡1，逐位同旧实现。 */
  function smoothGapRidge() {
    var delta = smoothDelta, moved = false, applied = false;
    for (var i = 0; i + 1 < count; i++) {
      var diff = heights[i] - heights[i + 1];
      if (Math.abs(diff) <= 0.6) continue;
      /* SnowFX 5.2：丘区不抹——这条车辙扩散（相邻列差 >0.6px 就搬 18%）会把丘体的陡坡和用户挖出的沟一起填平；
       * 丘的稳定只由 relax 的安息角判定管。 */
      if (duneZone && (duneZone[i] || duneZone[i + 1])) continue;
      /* SnowFX 5.2 R2：雪崩接管区间同样不抹（relaxZones 是最近一次 relax 传入的区间；生产里本函数只在
       * depositGapShare 的 relax 之后调用，读到的就是本面刚登记的接管区间）。 */
      if (relaxZones.length && inAvalancheZone(i)) continue;
      var high = diff > 0 ? i : i + 1, low = diff > 0 ? i + 1 : i;
      var wH = widthOf(high), wL = widthOf(low);
      var transfer = Math.min(Math.abs(diff) * 0.18 * Math.min(wH, wL), colMass(high) * 0.25, Math.max(0, (capProfile[low] - heights[low]) * wL) * 0.25);
      delta[high] -= transfer; delta[low] += transfer;
      if (transfer > 1e-12) moved = true;
    }
    for (var j = 0; j < count; j++) {
      var d = delta[j];
      delta[j] = 0;   /* 应用与清零同一趟扫：下一轮拿到的仍是全零暂存场 */
      if (d === 0) continue;
      applied = true;
      if (!density) heights[j] = Math.max(0, Math.min(capProfile[j], heights[j] + d / widthOf(j)));
      else if (d < 0) heights[j] = Math.max(0, heights[j] + d / (density[j] * widthOf(j)));   /* 流出列不按容量钳（同 relax） */
      else {
        var lowMass = heights[j] * density[j] * widthOf(j);
        heights[j] = Math.max(0, Math.min(capProfile[j], heights[j] + d / widthOf(j)));
        if (heights[j] > 1e-12) density[j] = Math.min(ZU_SNOW_DENSITY_MAX, (lowMass + d) / (heights[j] * widthOf(j)));
      }
    }
    if (moved) relaxActive = true;   /* S01：只有真实的高度变化才重新激活松弛；静止的雪堆得以休眠 */
    if (applied) topCache.step = -1;  /* 最高雪沿缓存同 relax：应用过非零搬运量就作废 */
  }
  /* ── SnowFX 5.2 R2 · 雪堆适配层 ──
   * 雪檐（28-cornice）、局部雪崩（29-avalanche）、铲车卸雪整形（30-plow-dynamics）都要按列读写这张高度场。原则不变：
   * 只有本闭包改 heights／density——外部模块经 view() 拿只读引用看地形，一切质量进出走下面的方法，账本
   * （spawned／extracted／capLoss）在这里记：取出的质量由调用方负责安顿（进雪檐、落到别的面、记 retired），
   * 给回的质量经 deposit 正常入账。取走／滑移过的列记一笔「新鲜断面」（freshCut，0..1），供材质画切面；
   * 它随时间衰减、被新落雪盖住，稳定后归零（稳定雪面不为它多拷一个字节）。 */
  var viewObj = null, freshCut = null, cutVersion = 0, cutCopied = 0;
  function colMass(i) { return heights[i] * (density ? density[i] : 1) * binW[i]; }
  function view() {
    if (!viewObj) viewObj = { id: id, role: role, count: count, bins: bins, binW: binW, heights: heights, density: density, cap: capProfile, base: baseProfile, raised: raised };
    viewObj.id = id; viewObj.x0 = x0; viewObj.x1 = x1; viewObj.top = top; viewObj.baseY = baseY; viewObj.zone = duneZone;
    return viewObj;
  }
  function markCut(i, strength) {
    if (!(strength > 0) || i < 0 || i >= count) return;
    if (!freshCut) freshCut = new Float64Array(count);
    if (strength > 1) strength = 1;
    if (freshCut[i] < strength) { freshCut[i] = strength; cutVersion++; }
    /* SnowFX 5.2 R4.1：记下削后的残底厚度、进回盖队列（调用方都在改完 heights 之后才调这里）。 */
    if (!(cutBase[i] === cutBase[i])) cutLive++;
    cutBase[i] = heights[i]; cutAge[i] = 0;
  }
  /* 列区间 [i0,i1) 按各列现有质量成比例取走至多 mass（密度不变）。返回实际取走的质量。 */
  function takeColumns(i0, i1, mass) {
    if (!(mass > 0) || !Number.isFinite(mass)) return 0;
    i0 = i0 < 0 ? 0 : i0 | 0; i1 = i1 > count ? count : i1 | 0;
    if (i1 <= i0) return 0;
    var avail = 0, i;
    for (i = i0; i < i1; i++) avail += colMass(i);
    if (!(avail > 0)) return 0;
    var frac = Math.min(1, mass / avail), taken = 0;
    for (i = i0; i < i1; i++) {
      if (!(heights[i] > 0)) continue;
      var before = heights[i];
      heights[i] = before - before * frac;
      taken += (before - heights[i]) * (density ? density[i] : 1) * binW[i];
      markCut(i, frac);
    }
    if (taken > 0) { extracted += taken; relaxActive = true; }
    if (flow) flow("take", mass, taken, 0);
    return taken;
  }
  /* 以 x 为中心、radius 为半宽的余弦核内取走至多 mass：按核权重分配，列里雪不够的份额按余量重分，至多 3 遍。
   * 冷路径（雪檐生长、断裂），可以用局部数组。返回实际取走的质量。 */
  function takeMass(x, radius, mass) {
    if (!(mass > 0) || !Number.isFinite(mass) || !Number.isFinite(x) || !(radius > 0)) return 0;
    var first = Math.max(0, indexAt(x - radius)), last = Math.min(count - 1, indexAt(x + radius)), idx = [], w = [], i;
    for (i = first; i <= last; i++) {
      var cx = (bins[i].left + bins[i].right) * 0.5, u = Math.abs(cx - x) / radius;
      if (u >= 1) continue;
      var k = 0.5 * (1 + Math.cos(Math.PI * u));
      if (!(k > 1e-4)) continue;
      idx.push(i); w.push(k);
    }
    if (!idx.length) return 0;
    var left = mass, taken = 0;
    for (var pass = 0; pass < 3 && left > 1e-9; pass++) {
      var passSum = 0, q;
      for (q = 0; q < idx.length; q++) if (w[q] > 0) passSum += w[q];
      if (!(passSum > 0)) break;
      var got = 0;
      for (q = 0; q < idx.length; q++) {
        if (!(w[q] > 0)) continue;
        var want = left * w[q] / passSum, ci = idx[q], have = colMass(ci), take = Math.min(want, have * 0.9);
        if (!(take > 0)) continue;
        var h0 = heights[ci], rho = density ? density[ci] : 1;
        heights[ci] = h0 - take / (rho * binW[ci]);
        var real = (h0 - heights[ci]) * rho * binW[ci];
        taken += real; got += real;
        markCut(ci, h0 > 0 ? real / (h0 * rho * binW[ci]) : 0);
        if (have - real < want * 0.05) w[q] = 0;
      }
      left -= got;
      if (!(got > 0)) break;
    }
    if (taken > 0) { extracted += taken; relaxActive = true; }
    if (flow) flow("take", mass, taken, 0);
    return taken;
  }
  /* SnowFX 5.2 R2 复核二：按「高度」等剖面削的宽窗取雪（雪檐生长的风蚀口）。takeMass 按质量等比例取——列密度逐列不均时
   * （ρ 1.5–3 交替），同样的质量在松列上掉三倍高度，坡面被削成 2 列周期的锯齿（2026-12-25 预览实证：丘肩 93/100/81/87/78）。
   * 这里各列按同一条余弦轮廓降高（drop_i＝k·w_i），k 由尚缺的质量反解；单列降幅 ≤ 本列高度的 60%，被钳住的薄列退出，
   * 余下的需求由厚列加大 k 补足（至多 3 轮）。取走的质量逐列按 ρ·列宽折算，账本与 takeMass 同一条路（extracted）。 */
  function skimMass(x, radius, mass) {
    if (!(mass > 0) || !Number.isFinite(mass) || !Number.isFinite(x) || !(radius > 0)) return 0;
    var first = Math.max(0, indexAt(x - radius)), last = Math.min(count - 1, indexAt(x + radius));
    var w = [], idx = [], i;
    for (i = first; i <= last; i++) {
      var cx = (bins[i].left + bins[i].right) * 0.5, u = Math.abs(cx - x) / radius;
      if (u >= 1 || !(heights[i] > 0.05)) continue;
      var kW = 0.5 * (1 + Math.cos(Math.PI * u));
      if (!(kW > 1e-4)) continue;
      idx.push(i); w.push(kW);
    }
    if (!idx.length) return 0;
    var need = mass, taken = 0, live = idx.length;
    for (var pass = 0; pass < 3 && need > 1e-9 && live > 0; pass++) {
      var perPx = 0, q;
      for (q = 0; q < idx.length; q++) if (w[q] > 0) perPx += w[q] * (density ? density[idx[q]] : 1) * binW[idx[q]];
      if (!(perPx > 0)) break;
      var kPx = need / perPx, got = 0;
      for (q = 0; q < idx.length; q++) {
        if (!(w[q] > 0)) continue;
        var ci = idx[q], h0 = heights[ci], drop = kPx * w[q];
        if (drop > h0 * 0.6) { drop = h0 * 0.6; w[q] = 0; live--; }   /* 薄列刮到 60% 就退出 */
        heights[ci] = h0 - drop;
        var real = drop * (density ? density[ci] : 1) * binW[ci];
        taken += real; got += real;
        markCut(ci, drop / h0);
      }
      need -= got;
      if (!(got > 0)) break;
    }
    if (taken > 0) { extracted += taken; relaxActive = true; }
    if (flow) flow("skim", mass, taken, mass - taken);
    return taken;
  }
  /* SnowFX 5.2 R2：只收能收的（雪檐块体落地、落到下面一个面）：收多少返回多少，拒收部分不入 capLoss——这份质量
   * 还在调用方手里（它可以再试别的落点），全部落点都拒收后才由调用方报 lost、场景账本记 retired。
   * giveMass 不同：它把拒收部分当场记进本面 capLoss（调用方就此放手）。两个入口各管一种口径，不双计。 */
  function place(x, mass) {
    if (!(mass > 0) || !Number.isFinite(mass) || !Number.isFinite(x)) return 0;
    var before = capLoss, ok = deposit(x, mass, false);
    if (ok === false || ok === null) return 0;
    var rejected = Math.max(0, capLoss - before);          /* deposit 替调用方记进 capLoss 的拒收量 */
    if (rejected > 0) { spawned -= rejected; capLoss = before; }   /* 撤回：这份质量没离场，还在调用方手里 */
    return mass - rejected;
  }
  /* 列间搬运（雪崩的滑移通量）：i 列 → j 列至多 mass，受 i 列现有质量与 j 列剩余容量（按 j 列密度折）限制。
   * 流出按 i 列密度折高度，流入按 j 列自己的密度落（复核二，见下），两侧密度都不变，Σh·ρ·w 不变。返回实际搬运量。 */
  function shiftMass(i, j, mass) {
    if (!(mass > 0) || !Number.isFinite(mass)) return 0;
    i = i | 0; j = j | 0;
    if (i < 0 || j < 0 || i >= count || j >= count || i === j) return 0;
    var rhoJ = density ? density[j] : 1;
    /* SnowFX 5.2 R2 复核二：流入按接收列自己的密度落（滑动雪成块地整体平移）——旧写法「以 ρ=1 落地再混合」让接收列一步涨
     * move/列宽、给出列按自己的密度掉 move/(ρ·列宽)：压实列（ρ 2–3）给出 10px、松列收到 25px，滑动头 0.1–0.3s 里坡面就是
     * 一排 2 列周期的尖齿（2026-12-25 预览实证，列间锯齿 ±10–15px）。质量守恒照旧逐位成立：Σh·ρ·w 两侧等量增减。 */
    var room = (capProfile[j] - heights[j]) * rhoJ * binW[j];
    var move = Math.min(mass, colMass(i), room);
    if (!(move > 0)) return 0;
    var rhoI = density ? density[i] : 1;
    heights[i] = Math.max(0, heights[i] - move / (rhoI * binW[i]));
    heights[j] = Math.min(capProfile[j], heights[j] + move / (rhoJ * binW[j]));
    relaxActive = true;
    topCache.step = -1;   /* 接收列长高：最高雪沿缓存作废（不走 deposit，得自己作废） */
    if (flow) flow("shift", mass, move, 0);
    return move;
  }
  /* 给回质量（雪块落地、翻卷回填）：与 receiveDump 同口径返回实际落下的质量，接不住的进 capLoss。 */
  function giveMass(x, mass) {
    if (!(mass > 0) || !Number.isFinite(mass)) return 0;
    var before = capLoss, ok = deposit(x, mass, false);
    var got = ok === false || ok === null ? 0 : Math.max(0, mass - (capLoss - before));
    if (flow) flow("give", mass, got, mass - got);
    return got;
  }
  /* 借阅快照的 freshCut 刷新：只在断面标记变过之后拷一次。 */
  function copyCut(target) {
    if (!target || target.length !== count) return;
    if (cutCopied === cutVersion) return;
    for (var i = 0; i < count; i++) target[i] = freshCut ? freshCut[i] : 0;
    cutCopied = cutVersion;
  }
  function ledger() { var pile = total(); return { spawned: spawned, pile: pile, extracted: extracted, capLoss: capLoss, error: spawned - pile - extracted - capLoss }; }
  /* F11 脚印压实：半径内按余弦核把「高度」换成「密度」——列内质量转移，Σh·ρ·w 严格不变
   * （先记列质量，抬密度后按质量回推高度）。只在有密度场（snowBody）的面生效；越界 x 由调用方夹取。
   * 返回是否有列被改变。 */
  function stamp(x, radius, pressure, maxDrop) {
    if (!density || !Number.isFinite(x) || !Number.isFinite(radius) || !(radius > 0) || !Number.isFinite(pressure) || pressure <= 0) return false;
    if (pressure > 1) pressure = 1;
    var changed = false;
    var first = Math.max(0, indexAt(x - radius)), last = Math.min(count - 1, indexAt(x + radius));
    for (var i = first; i <= last; i++) {
      if (heights[i] <= 0 || density[i] >= ZU_SNOW_DENSITY_MAX) continue;
      var cx = (bins[i].left + bins[i].right) * 0.5;
      var u = Math.abs(cx - x) / radius;
      if (u >= 1) continue;
      var kernel = 0.5 * (1 + Math.cos(Math.PI * u));
      var nextRho = density[i] + (ZU_SNOW_DENSITY_MAX - density[i]) * kernel * pressure * 0.6;
      if (!(nextRho > density[i])) continue;
      var columnMass = heights[i] * density[i] * binW[i];
      /* SnowFX 5.2 R2 复核：脚印深度上限（maxDrop，px）——压实按比例折高度，60px 的深雪里一步就陷 16px、步距 12px，
       * 雪面被踩成一排深坑、坑间残留窄脊，relax 之后读作三角尖刺（2026-12-25 预览实证）。脚在画面上最多陷 2.5px
       * （见 buddyFloorY），地形上的坑不该比它深：单次盖章的下陷钳到 maxDrop，密度按钳后的高度回推（质量不变）。 */
      if (maxDrop > 0) {
        var drop0 = heights[i] - columnMass / (nextRho * binW[i]);
        if (drop0 > maxDrop) {
          var cappedH = heights[i] - maxDrop, cappedRho = columnMass / (cappedH * binW[i]);
          if (!(cappedRho > density[i]) || cappedRho > ZU_SNOW_DENSITY_MAX) continue;
          nextRho = cappedRho;
        }
      }
      /* 踩实保底 0.4px（1.3.2 后段，用户：雪堆上的黑色竖纹）：反复踩踏把列高压穿到 ≤0.02 会变成「地形列」，
       * 沿 walk 路径拉出一条条黑色竖纹；低于 0.4px 就不再压实（质量守恒不动，只是这列踩不动了）。 */
      if (columnMass / (nextRho * binW[i]) < 0.4) continue;
      density[i] = nextRho;
      heights[i] = columnMass / (nextRho * binW[i]);
      changed = true;
    }
    return changed;
  }
  /* F11 雪体子步（模拟每 3 个物理步调用一次 ≈20Hz）：时间压实（深雪自重缓慢把高度换成密度，
   * 质量守恒）与可选微融（melt：融化水离开雪面，返回融化质量供模拟计入 retireLoss——单独记账）。
   * 返回本子步融化的质量（melt 关闭时为 0）。 */
  function bodyStep(dt, meltOn) {
    if (!(dt > 0)) return 0;
    /* SnowFX 5.2 R2：新鲜断面随时间重新被雪盖住（时间常数约 30s），全部归零后不再扫。 */
    if (freshCut) {
      var keep = Math.max(0, 1 - dt / 30), cutAny = false;
      for (var fc = 0; fc < count; fc++) {
        var cv = freshCut[fc];
        if (cv <= 0) continue;
        /* SnowFX 5.2 R4.1：NaN 归零——容量为 0 的列上落雪时 deposit 里 (0−0)/0 会把断面强度算成 NaN，NaN 永远比不过 0.02、
         * 这一段就每拍都扫、cutVersion 每拍都变（借阅缓冲每帧重拷）。 */
        cv = cv !== cv || cv < 0.02 ? 0 : cv * keep;
        freshCut[fc] = cv;
        if (cv > 0) cutAny = true;
      }
      cutVersion++;
      if (!cutAny) freshCut = null;   /* 全部归零：借阅缓冲下一拍清零，之后不再进这个循环 */
    }
    /* SnowFX 5.2 R4.1：回盖队列老化——削后超过 ZU_SNOW_CUT_COVER_S 秒的列出队（列数清零后这一段不再扫）。 */
    if (cutLive > 0) {
      for (var cb = 0; cb < count; cb++) {
        if (!(cutBase[cb] === cutBase[cb])) continue;
        cutAge[cb] += dt;
        if (cutAge[cb] >= ZU_SNOW_CUT_COVER_S) { cutBase[cb] = NaN; cutLive--; }
      }
    }
    if (!density) return 0;
    var melted = 0, creep = 0.02 * dt, depthRef = Math.max(6, surfaceMaxDepth * 1.2);
    for (var i = 0; i < count; i++) {
      var h = heights[i];
      if (h <= 0) continue;
      var rho = density[i];
      /* SnowFX 5.2：丘区列不参与沉实蠕变。规划出来的雪丘是稳定的地形——此前按 ρ=1 落种后这道蠕变在 ≈20s 里
       * 把密度压到上限、高度减半（实测峰 71→33px；基线同样），设计好的轮廓挂载半分钟后就不成形。
       * 车道积雪、铲车堆出的雪包、脚印压实（stamp 直接改密度）照旧。 */
      if (h > 10 && rho < ZU_SNOW_DENSITY_MAX && !(duneZone && duneZone[i])) {
        var nextRho = rho + (ZU_SNOW_DENSITY_MAX - rho) * creep * Math.min(1, h / depthRef);
        if (nextRho > rho) {
          var columnMass = h * rho * binW[i];
          density[i] = nextRho;
          heights[i] = columnMass / (nextRho * binW[i]);
        }
      }
      if (meltOn) {
        var mass = heights[i] * density[i] * binW[i], dm = mass * 0.004 * dt;
        if (dm > 0) { heights[i] = (mass - dm) / (density[i] * binW[i]); melted += dm; }
      }
    }
    return melted;
  }
  /* isSettled()：松弛是否在休眠（测试观测点，不进逐帧日志）；span()：支撑区间的零分配读法（热路径不再为读一个
   * 冻结对象去复制整份快照——SnowFX v2.1 R2 资源审计发现胶囊伙伴每个定步复制一次雪面数组）。 */
  return { deposit: deposit, extract: extract, view: view, colMass: colMass, takeColumns: takeColumns, takeMass: takeMass, skimMass: skimMass, shiftMass: shiftMass, place: place,
    giveMass: giveMass, markCut: markCut, copyZone: copyZone, copyCut: copyCut, copyCaps: copyCaps, relax: relax, smoothGapRidge: smoothGapRidge, crossing: crossing, topAt: topAt, capAt: capAt, growCap: growCap, receiveDump: receiveDump, floorAt: floorAt, densityAt: densityAt, shapeDune: shapeDune, taperUnderFeet: taperUnderFeet, duneInnerX: duneInnerX, duneAt: duneAt, duneMass: duneMass, sameShelf: sameShelf, importSegment: importSegment, capTotal: capTotal, openFill: openFill, snapshot: snapshot, copyHeights: copyHeights, copyBody: copyBody, ledger: ledger, stamp: stamp, bodyStep: bodyStep,
    isSettled: function () { return !relaxActive; }, span: function () { return supportSpan; },
    highestTop: highestTop, topCache: topCache,   /* 雪花触面快判（仿真层 crossing）用 */
    allow: function (next) { allowed = next || { snow: true, pet: true, vehicle: true, snowball: role !== "capsule", snowman: role !== "capsule", maxConcurrentActors: role === "capsule" ? 1 : 6 }; } };
}

/* A scene allocates its entire 1024-bin budget across Ground / Composer / Capsule / multi-pane surfaces.
 * body＝F11 雪体密度场（zuSnowCreateSimulation 的 opts.snowBody 透传；缺省关闭）。 */
function zuSnowCreatePiles(surfaces, maxDepth, body, flow) {
  if (!Array.isArray(surfaces) || surfaces.length > 16 || !Number.isFinite(maxDepth) || maxDepth <= 0) throw new TypeError("invalid snow surfaces");
  var ids = Object.create(null), items = [];
  surfaces.forEach(function (surface) {
    if (!surface || typeof surface.id !== "string" || !surface.id || ids[surface.id] ||
        !Number.isFinite(surface.x0) || !Number.isFinite(surface.x1) || !(surface.x1 > surface.x0) ||
        !Number.isFinite(surface.x1 - surface.x0)) throw new TypeError("invalid snow surface");
    ids[surface.id] = true;
    items.push({ surface: surface, width: surface.x1 - surface.x0, count: 1 });
  });
  items.forEach(function(item){item.count=item.surface.raised?3:1;});
  var used = items.reduce(function(sum,item){return sum+item.count;},0);
  if(used>1024) throw new TypeError("ledge bin budget");
  var remaining = 1024 - used;
  while (remaining > 0) {
    var best = null;
    items.forEach(function (item) {
      if (item.count >= Math.ceil(item.width / 3)) return;
      if (!best || item.width / item.count > best.width / best.count) best = item;
    });
    if (!best) break;
    best.count++; remaining--;
  }
  return items.map(function (item) {
    return zuSnowCreatePile(item.surface, maxDepth, item.count, body === true,
      flow ? function (op, req, ok, over) { flow(item.surface.id, op, req, ok, over); } : null);   /* SnowFX 5.2 R2：每个面一份质量流向回调（P1-05 追踪） */
  });
}

/* SnowFX 5.2 R3 · 几何换代的容量迁移：把旧面「超过用户厚度」的那部分容量剖面，按新列中心线性重采样后交给新面的 growCap。
 * 旧写法把每个旧列中心就近推进新列（growCap 只升不降）：列格一错位（列宽／x0 变了零点几列）旧中心就隔列命中——命中的列
 * 被抬回旧容量、跳过的列留在新规划的低容量，窗缘梳出一排方顶竖柱（2026-12-27 真机高度场：56.8, 76.8, 76.8, 44.2, 76.8,
 * 37.1, 33.6, 76.8, 26.6，雪把每个孤立的容量洞填满；76.8＝growCap 的天花板 48×1.6，只有这条路径写得出来）。
 * 现在对每个新列中心取旧容量剖面的线性插值：同一个 x 永远得到同一个值，与列格无关；并且原样搬（growCap 的 unbounded 入口）——
 * 旧写法还把高于 1.6×厚度的旧容量削到同一个常数，新规划低于它的段落容量就成了平带、雪填满即平台（真机 26 分钟实测：
 * 三段共 95 列容量恰为 76.8）。old／next 是迁移前后的快照（setGeometry 已备好），target 是新面的 pile。返回被抬容量的列数。 */
function zuSnowCarryCaps(old, next, target, maxDepth) {
  var caps = old && old.capProfile;
  if (!caps || !caps.length || !next || typeof target.growCap !== "function") return 0;
  var oldN = caps.length, floor = (old.maxDepth || maxDepth) + 1e-9, carried = 0;
  var oldCx = function (k) { return old.binEdges && old.binEdges[k] ? (old.binEdges[k][0] + old.binEdges[k][1]) * 0.5 : old.x0 + (k + 0.5) * old.binWidth; };
  var ok = oldN > 1 ? Math.max(0, Math.min(oldN - 2, Math.floor((next.x0 - old.x0) / old.binWidth))) : 0;
  for (var nc = 0; nc < next.binEdges.length; nc++) {
    var ncx = (next.binEdges[nc][0] + next.binEdges[nc][1]) * 0.5;
    while (ok > 0 && oldCx(ok) > ncx) ok--;
    while (ok + 2 < oldN && oldCx(ok + 1) <= ncx) ok++;
    var cA = oldCx(ok), cB = ok + 1 < oldN ? oldCx(ok + 1) : cA + 1;
    var value = ncx < oldCx(0) || ncx > oldCx(oldN - 1) ? 0
      : ok + 1 < oldN ? caps[ok] + (caps[ok + 1] - caps[ok]) * ((ncx - cA) / (cB - cA)) : caps[ok];
    if (value > floor && target.growCap(ncx, value, true)) carried++;
  }
  return carried;
}

/* 角内下落量（与 05-host 的 zuThemeCornerDrop 同式）：r 半径，u 离切点的距离占半径的比例（0＝切点，1＝角的端点），
 * e 超椭圆指数（corner-shape；缺省圆弧）。宿主输入框卡片是 squircle（指数 4），同半径下比圆弧更贴角——按圆弧建模时
 * 雪的底线整段落进卡片可见边角里侧（2026-12-19 隔离实例）。物理分片的测试单独装载本文件，所以这里自带一份。 */
function zuSnowCornerDrop(r, u, e) {
  u = Math.max(0, Math.min(1, u));
  if (!(typeof e === "number" && e >= 1) || e === 2) return r * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
  return r * (1 - Math.pow(1 - Math.pow(u, e), 1 / e));
}

/* Plow contact pose shared by both renderers (SnowFX v2 · CP1 F2「表面错位」).
 * The plow texture is drawn through box.scale.x = -dir·size, so a tyre at texture-local x sits at
 * screen x = center − dir·local·size — the old sampling used +dir and measured the slope under the
 * mirrored wheel, tilting the body the wrong way on steps (2.5–17px hover on slopes). Solve the
 * two-wheel contact on the tyre positions that actually get drawn: tilt from the support line under
 * each contact x, then re-evaluate once with the tilt's horizontal shift (contact x is rotation
 * invariant for a tyre centred on the chassis line, so two passes converge). `pile` is the pile
 * snapshot the renderer draws (binEdges / baseProfile / heights / supportSpan). */
var ZU_SNOW_PLOW_TYRE_Y = -5.5, ZU_SNOW_PLOW_MAX_TILT = 0.35;
function zuSnowPlowPose(plow, pile, rect) {
  var model = plow && plow.model ? plow.model : { wheelA: -14, wheelB: 20 }, dir = plow && plow.dir === -1 ? -1 : 1;
  var size = Number.isFinite(plow.scale) && plow.scale > 0 ? plow.scale : Math.min(1, rect.width / 80, rect.height / 42);
  var center = plow.x, fallback = rect.y + rect.height;
  function surfaceYAt(x) {
    if (!pile || !pile.binEdges) return fallback;
    if (pile.supportSpan) x = Math.max(pile.supportSpan.left, Math.min(pile.supportSpan.right, x));
    var lo = 0, hi = pile.binEdges.length - 1;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (x >= pile.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
    return (pile.baseProfile ? pile.baseProfile[lo] : pile.baseY) - (pile.heights ? pile.heights[lo] : 0);
  }
  var tilt = 0, ax = 0, bx = 0, ay = fallback, by = fallback, floor = fallback;
  for (var pass = 0; pass < 2; pass++) {
    ax = center - dir * model.wheelA * size * Math.cos(tilt);
    bx = center - dir * model.wheelB * size * Math.cos(tilt);
    ay = surfaceYAt(ax); by = surfaceYAt(bx);
    if (!Number.isFinite(ay) || !Number.isFinite(by)) { ay = by = floor = fallback; tilt = 0; break; }
    /* Body angle = screen slope left→right (the mirrored wheels come out in either x order). */
    tilt = Math.atan2(bx >= ax ? by - ay : ay - by, Math.abs(bx - ax));
    var clamped = Math.max(-ZU_SNOW_PLOW_MAX_TILT, Math.min(ZU_SNOW_PLOW_MAX_TILT, tilt));
    if (clamped !== tilt) { tilt = clamped; ax = center - dir * model.wheelA * size * Math.cos(tilt); bx = center - dir * model.wheelB * size * Math.cos(tilt); ay = surfaceYAt(ax); by = surfaceYAt(bx); }
    /* box origin height so that contactY_i = floor − dir·local_i·size·sin(tilt) meets the snow under tyre i. */
    floor = ((ay + dir * model.wheelA * size * Math.sin(tilt)) + (by + dir * model.wheelB * size * Math.sin(tilt))) * 0.5;
  }
  return { ax: ax, bx: bx, ay: ay, by: by, floor: floor, tilt: tilt, size: size, dir: dir };
}

/* SnowFX 5.2 · 铲车补丁的基材（MPM 四种材料：0 新雪／1 压实雪／2 湿雪／3 冰壳雪）：按铲刀前方雪的密度判——
 * 压实度 (ρ−1)/(ρmax−1) ≥0.7 的老雪是冰壳雪，≥0.25 是压实雪，其余新雪；开融雪时一律湿雪。重载由 18 层再升一级。 */
function zuSnowPlowMaterial(density, melting) {
  var comp = (Number.isFinite(density) ? density : 1) - 1;
  comp /= ZU_SNOW_DENSITY_MAX - 1;
  return melting === true ? 2 : comp >= 0.7 ? 3 : comp >= 0.25 ? 1 : 0;
}

/* ── Living Snow World（SnowFX 5.1 · goal §5）：两侧自然雪丘的真实空间规划 ──
 * 峰高按「本侧可用跨度」连续插值（goal 5.1 分档基准：<80px 只留低矮积雪；80–160→18–42；
 * 160–280→35–70；280–420→55–100；更宽封顶 120 并增多隆起而非无限增高），再乘用户厚度系数、
 * 按雪视口高度封顶。轮廓＝不对称主丘（峰位 22–45%·外缘侧更陡）＋1–2 次级隆起＋低频粉雪＋
 * 风蚀凹坑；左右 seed 独立派生（同 id 同侧形状稳定，不随重排重摇），禁镜像。 */
var ZU_DUNE_SLOPE_MAX = 0.78;   /* 生成钳制角 tan 38°（压实雪上限）：规划轮廓不得出现垂直边 */
/* SnowFX 5.2 R3 · 窄塔柱（relax 的放血判据）：高列另一侧在 ≤ ZU_SNOW_TOWER_RUN 列内跌掉 ≥ ZU_SNOW_TOWER_DROP px 即是塔柱
 * （3px 列宽下 ≈ 15px 宽、高出两侧 8px 以上的针柱——真机窗缘的雪柱是 1–2 列）。放血会把塔顶摊宽，摊到超过跑程就停：
 * 1 列针柱 → 5 列宽的小雪包，2 列 → 6 列宽、台阶 ≤8px 的圆包。丘坡是单调的、整座丘远宽于此；鼠标推出来的脊（指针半径
 * 10–16px ≈ 5 列以上）、铲车卸雪堆（余弦核）也宽于跑程，都不受影响（跑程 5 开始伤 5 列的脊，实测定的 4）。 */
var ZU_SNOW_TOWER_RUN = 4, ZU_SNOW_TOWER_DROP = 8;
/* SnowFX 5.2 R3 · 宽遮挡物底下长条积雪的容量起伏：落雪把整条填到同一个上限时顶线是一条尺子般的直线（用户：「顶部像矩形平台」）。
 * SnowFX 5.2 R4 · 自适应多尺度地形（取代 R3 的「0–3px 固定起伏、137px／61px 两条正弦」）：
 *   · 厚间隙场景里间隙容量远高于用户厚度，容量被厚度封顶——R3 的起伏减在间隙上，根本不起作用，长条落满后是一条钉在厚度上的直线
 *     （实测间隙 96／160px、厚度 48：卡片底下 222 列容量全部恰为 48）。现在顶面基准＝min(间隙−安全留量, 厚度)，起伏从基准往下走，
 *     永远不向上突破输入框底部与控件安全范围；长条的最高处与两侧车道齐平，低处是风积的浅洼。
 *   · 幅度随这一列的积雪厚度（基准）连续自适应（zuSnowUnderAmp）：0–10px 厚 0.5–1.5、10–25px 厚 1–3、25–50px 厚 2–5、更厚 3–8。
 *   · 形状是三个尺度的值噪声叠加（主尺度 140–360px 的平缓雪包与洼地、中尺度 40–110px 的次级雪脊、小尺度 10–30px 的有限细起伏），
 *     尺度随遮挡物宽度自适应、坐标再做一次低频域扭曲——不是固定周期的正弦、不左右镜像、不随时间变；
 *   · 按 (面 id, 遮挡物宽度, 宿主 x) 取值：同一个 x 永远同一个值（布局抖动／重挂不跳变）；容量只在建高度场／换几何时算一次，
 *     不写 heights、不碰账本——它是上限，铲车与鼠标挖出的沟槽照旧由落雪回填、不被重置。 */
var ZU_SNOW_UNDER_SWAY_MAX = 8;   /* 起伏幅度上限（px） */
var ZU_SNOW_UNDER_AMP = [[0, 0.5], [10, 1.5], [25, 3], [50, 5], [80, ZU_SNOW_UNDER_SWAY_MAX]];   /* 厚度（px）→ 幅度（px），折线插值 */
function zuSnowUnderAmp(thick) {
  var t = Number.isFinite(thick) && thick > 0 ? thick : 0, pts = ZU_SNOW_UNDER_AMP;
  if (t >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (var i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) { var a = pts[i - 1], b = pts[i]; return a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0]); }
  }
  return ZU_SNOW_UNDER_SWAY_MAX;
}
/* 一维值噪声：格点值取自确定性哈希（zuSnowDuneRand），格间 smoothstep 插值。 */
function zuSnowValueNoise(seed, t) {
  var i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  return zuSnowDuneRand(seed, i) * (1 - u) + zuSnowDuneRand(seed, i + 1) * u;
}
/* 遮挡物底下 [x0, x0＋width] 这一段的地形场（0…1）：主／中／小三个尺度叠加的原始场按这一段的极小／极大归一——
 * 无论面 id 的随机相位落在哪里，一段长条里一定既有最高的雪包（0）也有最深的洼地（1）；不归一的话原始场在两三个主尺度格里
 * 常常只在中间值附近徘徊，起伏只剩幅度的一半。主尺度按 40px 取整——宽度抖几像素不换形。按 (面 id, 起点, 宽度) 缓存取值函数。 */
var ZU_SNOW_UNDER_FIELDS = {};
function zuSnowUnderField(id, x0, width) {
  var key = String(id) + "|" + x0 + "|" + width, cached = ZU_SNOW_UNDER_FIELDS[key];
  if (cached) return cached;
  var seed = zuSnowDuneSeed(String(id) + "|under");
  var main = Math.round(Math.max(140, Math.min(360, width * 0.36)) / 40) * 40;
  var mid = Math.max(40, Math.min(110, main * 0.27)), fine = Math.max(10, Math.min(30, mid * 0.27));
  function raw(x) {
    var warp = (zuSnowValueNoise(seed + 11, x / (main * 0.5)) - 0.5) * mid * 1.2;   /* 域扭曲：同一尺度的波长随位置伸缩 */
    var xx = x + warp;
    return zuSnowValueNoise(seed + 1, xx / main) + 0.55 * zuSnowValueNoise(seed + 2, xx / mid) + 0.18 * zuSnowValueNoise(seed + 3, x / fine);   /* 主 1 ：中 0.55 ：小 0.18 */
  }
  var lo = Infinity, hi = -Infinity, s, v;
  for (s = 0; s <= 64; s++) { v = raw(x0 + width * s / 64); if (v < lo) lo = v; if (v > hi) hi = v; }
  var span = hi - lo > 1e-9 ? hi - lo : 1;
  var field = function (x) { var n = (raw(x) - lo) / span; return n < 0 ? 0 : n > 1.05 ? 1.05 : n; };   /* 采样点之间可能略过极值：留 5% 余量，调用方按基准封顶 */
  var keys = Object.keys(ZU_SNOW_UNDER_FIELDS);
  if (keys.length >= 32) ZU_SNOW_UNDER_FIELDS = {};
  ZU_SNOW_UNDER_FIELDS[key] = field;
  return field;
}
function zuSnowUnderRelief(id, width, x) { return zuSnowUnderField(id, 0, width)(x); }   /* 相对遮挡物左沿量起伏：测试与诊断用的只读探针（生产建容量走 zuSnowUnderSway） */
function zuSnowUnderSway(id, x0, width, x, thick) {
  return zuSnowUnderAmp(thick) * zuSnowUnderField(id, x0, width)(x);
}
/* SnowFX 5.2 R4.1 · 檐面（输入卡片顶）自由列的容量起伏幅度：厚度的 18%（钳 1–9px——48px 厚 8.6px、24px 厚 4.3px；48px 以上每厚 1px
 * 再加 0.06px：96px 厚 11.9px、160px 厚 15.7px），且不超过这一列基准容量的一半（圆角锥形列里起伏同步收小，容量不会起伏到 0 以下）。
 * 场与卡片底下长条同一套（zuSnowUnderField）。 */
function zuSnowLedgeAmp(thick) {
  var t = Number.isFinite(thick) && thick > 0 ? thick : 0;
  /* 48px 以上继续缓涨：最大容量设置（160px）下卡片顶如果只有 ±9px 的缓波，仍读作平台（R4.1 对抗审查 P2）；
   * 36／24／48px 厚的幅度与首版逐位相同（金值与几何契约不受影响）。 */
  return Math.min(t * 0.5, Math.max(1, Math.min(9, t * 0.18)) + Math.max(0, t - 48) * 0.06);
}
function zuSnowLedgeSway(id, x0, width, x, thick) {
  return zuSnowLedgeAmp(thick) * zuSnowUnderField(String(id) + "|ledge", x0, width)(x);
}
function zuSnowDuneSeed(str) {
  var h = 2166136261;
  for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function zuSnowDuneRand(seed, n) {   /* 确定性派生（mulberry32）：state 由 seed 与通道号合成 */
  var t = (seed + Math.imul(n + 1, 0x9E3779B9)) >>> 0;
  t = (t + 0x6D2B79F5) >>> 0;
  var u = t;
  u = Math.imul(u ^ (u >>> 15), u | 1);
  u ^= u + Math.imul(u ^ (u >>> 7), u | 61);
  return ((u ^ (u >>> 14)) >>> 0) / 4294967296;
}
function zuSnowDunePeak(span, maxDepth, viewportH) {
  var h;
  if (span < 80) h = Math.min(10, 14 * span / 80);
  else if (span < 160) h = 10 + 32 * (span - 80) / 80;   /* SnowFX 5.2：与上一档在 span＝80 处接上（此前 10→18 跳变） */
  else if (span < 280) h = 42 + 28 * (span - 160) / 120;
  else if (span < 420) h = 70 + 30 * (span - 280) / 140;
  else h = 100 + Math.min(20, (span - 420) / 30);
  h *= 0.62 + 0.38 * Math.min(1, maxDepth / 44);   /* 「积雪厚度」仍是主导档杆之一，不再是唯一来源 */
  var cap = viewportH > 0 ? Math.min(120, viewportH * 0.3) : 110;
  return Math.max(3, Math.min(h, cap));
}
/* 返回逐列目标高度函数（x＝列中心）：调用方按 binEdges 采样并做坡度钳制后交给 pile.shapeDune。
 *
 * SnowFX 5.2 · 两侧雪丘视觉重构（第十一节）：此前两侧套同一条公式、坐标都是「离外缘的距离」，只有几个种子标量不同——
 * 输入框居中时两侧跨度相等，看起来就是镜像。现在每侧独立决定**结构**：主峰位、内外坡宽比（一侧可以是朝外的长缓坡，
 * 另一侧是朝车道的长缓坡）、次级雪包个数与位置、风积雪脊（自主峰向车道延伸的窄脊）有无、局部凹陷位置，再叠两层
 * 低频噪声。两侧共享天气（风向、降雪），不共享轮廓。
 * 尺度：主峰、次级雪包、雪脊、凹陷、多尺度噪声；峰不贴边（离外缘 30–57% 跨度），外缘留坡脚。
 * 内缘（靠输入框一侧）平滑降到车道薄雪层，不再用帽线硬压到 0.4px——丘脚与底部积雪连续衔接。
 * 峰顶用 tanh 软钳而不是硬钳：没有「人工平台」。坡度由宽度下限保证 ≤ 松雪安息角（见 wIn／wOut 的 peakH 下限）。 */
var ZU_DUNE_LANE_DUST = 1.2;   /* 车道薄雪层（px）：丘脚向它平滑过渡，与底部积雪衔接 */
var ZU_TREE_ROOT_SINK = 1.5;   /* 树根埋进雪面的深度（px）：树与雪面有接触，不是摆 在雪上 */
function zuSnowDuneProfile(opts) {
  var side = opts.side === "right" ? "right" : "left";
  var span = opts.span, peakH = opts.peak, seed = opts.seed >>> 0, foot = opts.foot;
  var dir = side === "left" ? 1 : -1, origin = opts.edgeX;
  var lane = Number.isFinite(opts.lane) ? opts.lane : ZU_DUNE_LANE_DUST;
  function h(n) { return zuSnowDuneRand(seed, n); }
  function sm(e0, e1, x) { var u = (x - e0) / (e1 - e0); u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * (3 - 2 * u); }
  function bump(t, at, w, amp) { var d = (t - at) / w; return amp * Math.exp(-0.5 * d * d); }
  /* —— 结构（每侧独立派生）—— */
  var p = span * (0.30 + 0.27 * h(1));                                           /* 主峰位：离外缘 30–57% 跨度 */
  var wIn = Math.max(span * (0.24 + 0.16 * h(2)), peakH * 1.15);                 /* 朝车道一侧 */
  var wOut = Math.max(wIn * (0.55 + 0.55 * h(3)), peakH * 1.0);                  /* 朝外缘一侧：0.55–1.1×内侧，长缓坡可能朝外也可能朝内 */
  var bumpCount = span > 300 ? (h(20) < 0.6 ? 2 : 1) : span > 160 ? (h(20) < 0.5 ? 1 : 0) : 0;
  var bumps = [];
  for (var k = 0; k < bumpCount; k++) {
    bumps.push({ at: p + (span - p) * (0.38 + 0.42 * h(4 + k * 3)), amp: peakH * (0.16 + 0.16 * h(5 + k * 3)), w: span * (0.07 + 0.06 * h(6 + k * 3)) });
  }
  var ridge = h(30) < 0.65 ? { at: p + span * (0.10 + 0.10 * h(31)), amp: peakH * (0.22 + 0.14 * h(32)), w: span * (0.035 + 0.025 * h(33)) } : null;   /* 风积雪脊 */
  var dipAt = p + (span - p) * (0.25 + 0.5 * h(10)), dipW = span * (0.04 + 0.04 * h(11)), dipAmp = peakH * (0.08 + 0.07 * h(15));
  var nAmp = peakH * (0.05 + 0.03 * h(12)), nLen = span / (2.2 + 0.8 * h(16)), nPhase = h(13) * 6.283;
  var n2Amp = peakH * 0.025, n2Len = span / (5 + 2 * h(14)), n2Phase = h(17) * 6.283;
  var innerBlend = Math.max(span * 0.2, peakH * 1.8);   /* 内缘过渡带宽：前缓后急，贴卡 15px 内已降到薄雪层（不顶卡片圆角） */
  var softCap = peakH * 1.3;
  return function (x) {
    var t = (x - origin) * dir;
    if (!(t >= 0) || t > span) return 0;
    var edgeTaper = foot > 0 && t < foot ? sm(0, foot, t) : 1;                   /* 外端坡脚：pile 边缘处恰好为 0 */
    var d = (t - p) / (t > p ? wIn : wOut);
    var height = peakH * Math.exp(-0.5 * d * d);
    for (var b = 0; b < bumps.length; b++) height += bump(t, bumps[b].at, bumps[b].w, bumps[b].amp);
    if (ridge && t > p) height += bump(t, ridge.at, ridge.w, ridge.amp);
    height -= bump(t, dipAt, dipW, dipAmp);
    height += nAmp * (Math.sin(t / nLen * 6.283 + nPhase) - 0.5 * Math.cos(t / n2Len * 6.283 + n2Phase)) * 2 + n2Amp * Math.sin(t / n2Len * 2.3 * 6.283 + nPhase);
    if (height < 0) height = 0;
    height = softCap * Math.tanh(height / softCap);                               /* 软钳：没有削平的台地 */
    height *= edgeTaper;
    /* 内缘过渡：丘脚平滑降到车道薄雪层，与底部积雪连续衔接（不再是压到 0.4px 的帽线）。
     * (1−u)²：靠近丘体一侧缓、贴卡一侧快——贴卡 10–15px 内 ≈ 薄雪层，丘体主体不变形。 */
    if (t > span - innerBlend) {
      var u = sm(span - innerBlend, span, t), k = (1 - u) * (1 - u);
      height = lane + (height - lane) * k;
    }
    return height < lane ? lane : height;
  };
}

/* SnowFX（主线程每帧预算）· 雪花触面快判。仿真层的 crossing 每个物理步对每片雪花、每个承雪面调一次本函数；返回 true＝
 * 这片雪花这一步够不着这个面的雪面，不必进 pile.crossing（两次二分查找）。一片雪花从出生到落地只有落地前那几步真的够得着，
 * 其余的都该在这里挡掉。除按物理步号刷新雪堆的「最高雪沿缓存」（pile.topCache，见 zuSnowCreatePile）外无副作用：
 * 不读随机数、不进账本、不改高度场。
 *
 * 快判与 pile.crossing（radius＝0）的命中判据逐条等价——某列命中要求 dy＞0、y ≤ top＋2、t＝(top−y)/dy ≤ 1、落点在该列的
 * 横向范围内，而每个面的 top ≥ limit（limit 是全部列里最高的雪沿）：
 *   · dy ≤ 0：不下落，不可能命中；
 *   · (limit−y)/dy ＞ 1：连本面最高的雪沿都在这一步扫掠段的上方（top−y ≥ limit−y ＞ dy），每列的 t 都 ＞ 1；
 *     除法式与 pile.crossing 里的 t 是同一个浮点算式，商恰好算成 1 的那一步两边同判（都不跳过）；
 *   · x、nx 同在面外：与 pile.crossing 开头的横向范围早退同判据。
 * 雪球（radius＞0，还有侧壁判定）不走这里，仍直接调 pile.crossing。 */
function zuSnowCrossingSkips(pile, step, x, y, nx, ny) {
  var tc = pile.topCache;
  if (tc.step !== step) { tc.limit = pile.highestTop(); tc.step = step; }   /* 每个物理步第一次用到时整面重算 */
  var dy = ny - y;
  return !(dy > 0) || (tc.limit - y) / dy > 1 || (x < tc.x0 && nx < tc.x0) || (x > tc.x1 && nx > tc.x1);
}
/* 几何签名（SnowFX 5.2 R4.2）：hasGeometry 判「模拟已在这份几何上」用——承载面的身份／位置／能力与两套视口逐字段入键，任何一项变了键就变。
   数组顺序与顶层字段的入键顺序固定；嵌套对象（radii／allowed／occluders 等）按宿主读取器给的字面量键序序列化——同一宿主内恒定，
   键序失配的方向是多迁移一次（保守）。只在几何换代（宿主重读、挂载）时算，不进逐帧路径。 */
function zuSnowGeometryKey(surfaces, viewport, snowViewport) {
  if (!Array.isArray(surfaces) || !viewport) return null;
  return JSON.stringify([viewport.width, viewport.height,
    snowViewport ? [snowViewport.x, snowViewport.y, snowViewport.width, snowViewport.height] : null,
    surfaces.map(function (surface) {
      return [surface.id, surface.epoch, surface.x0, surface.x1, surface.top, surface.baseY, surface.kind, surface.role, surface.paneKey, surface.subtype,
        surface.layerKey, surface.raised, surface.radii, surface.occluders, surface.supportSpan, surface.allowed, surface.maxDepth, surface.degradeReason];
    })]);
}
/* Fixed-step scene kernel; the caller controls scheduling and supplies randomness. */
function zuSnowCreateSimulation(opts) {
  if (!opts || !Number.isFinite(opts.width) || !Number.isFinite(opts.height) || opts.width <= 0 || opts.height <= 0 ||
      opts.width > 1000000 || opts.height > 1000000) throw new TypeError("invalid snow viewport");
  var width = opts.width, height = opts.height, maxDepth = opts.maxDepth, preview = opts.preview === true,
    /* F11：snowBody 开启雪体密度场（缺省 false——既有固定种子回归逐位不变）；melt 开启低频微融（缺省关）。 */
    bodyOn = opts.snowBody === true, meltOn = opts.melt === true,
    piles = zuSnowCreatePiles(opts.surfaces, maxDepth, bodyOn, pileFlow);
  var surfaceRoles = opts.surfaces.map(function (surface) {
    return typeof surface.role === "string" ? surface.role : (surface.kind === "capsule" ? "capsule" : (surface.kind === "ledge" ? "composer" : "ground"));
  });
  var surfaceSubtypes = opts.surfaces.map(function (surface) { return typeof surface.subtype === "string" ? surface.subtype : null; });
  var surfaceAllowed = opts.surfaces.map(function (surface) { return surface.allowed || null; });
  var flakes = [], meteors = [], balls = [], snowmen = [], nextBallId = 0, nextSnowmanId = 0, snowmenCreated = 0, cleansCompleted = 0;
  var snowballsEnabled = true, snowmenEnabled = true, accumulationEnabled = true, accumulator = 0, input = 0, escaped = 0, retired = 0, cleared = 0, historicCapLoss = 0, stepSize = 1 / 60, windNow = { x: 0, t: 0 };
  /* SnowFX 5.2 R2（P1-05）：测试级质量追踪——缺省关闭（关闭时每次转移只多一次布尔判断）。打开后每次质量跨账本桶的
   * 转移记一行（复用对象的环形缓冲，容量 1024）：src→dst、requested／accepted／returned／overflow／retired 与原因。
   * 用法：sim.massTrace(true) 打开并清空 → 推进 → sim.massTraceRows() 取行、sim.massTraceSummary() 按原因汇总，
   * 配合 sim.ledger().error 二分「第一处不可解释误差」的调用现场。生产路径不读它。 */
  var traceOn = false, traceBuf = null, traceI = 0, traceN = 0, traceStep = 0, traceDropped = 0;
  function trace(src, dst, req, ok, ret, over, gone, reason) {
    if (!traceOn) return;
    if (!traceBuf) { traceBuf = new Array(1024); for (var k = 0; k < 1024; k++) traceBuf[k] = { t: 0, step: 0, src: "", dst: "", req: 0, ok: 0, ret: 0, over: 0, gone: 0, reason: "" }; }
    var row = traceBuf[traceI];
    traceI = (traceI + 1) % 1024; if (traceN < 1024) traceN++; else traceDropped++;
    row.t = activeClock; row.step = traceStep; row.src = src; row.dst = dst; row.req = req; row.ok = ok; row.ret = ret; row.over = over; row.gone = gone; row.reason = reason;
  }
  /* 账本桶的唯一写入口：离场（retired）／出窗（escaped）／真清除（cleared）／入场（input）。数值语义与旧的 `桶 += 量` 逐位相同。 */
  function retire(amount, reason) { retired += amount; if (traceOn) trace("scene", "retired", amount, amount, 0, 0, amount, reason); return amount; }
  function escape(amount, reason) { escaped += amount; if (traceOn) trace("scene", "escaped", amount, amount, 0, 0, amount, reason); return amount; }
  function clearMass(amount, reason) { cleared += amount; if (traceOn) trace("scene", "cleared", amount, amount, 0, 0, amount, reason); return amount; }
  function feed(amount, reason) { input += amount; if (traceOn) trace(reason, "scene", amount, amount, 0, 0, 0, reason); return amount; }
  function pileFlow(id, op, req, ok, over) { if (!traceOn) return; trace("pile:" + id, op, req, ok, 0, over, 0, "pile"); }
  function traceOut(row) { return { t: row.t, step: row.step, src: row.src, dst: row.dst, req: row.req, ok: row.ok, ret: row.ret, over: row.over, gone: row.gone, reason: row.reason }; }
  /* SnowFX 5.0 · 统一风场网格（16-wind-field）：背景＋阵风包络＋空间行波＋湍流＋鼠标尾流＋AI 漂移一次写满，
   * 雪花与 wind(x,y)（围巾／雪尘／局部风）采样同一张网格。相位从视口尺寸确定性派生，不消耗 rng——
   * 档位 0 的固定种子物理回归在「账本守恒」口径下不变（雪面分布会随新风场自然移动，形状规则类断言不受影响）。 */
  var windField = zuSnowCreateWindField({ width: width, height: height });
  var windTick = 0, windTmp = { x: 0, y: 0 }, patchTick = 0;
  /* SnowFX 5.0 · 局部 MPM 区域事务（18-mpm-patches）：铲斗前方的真实雪体物理。hooks 按当前铲车
   * 的承载面分发；patch 内质量在场景账本的 active 桶（totalMass 聚合），排水时车前回铺、车后转 bladeLoad。 */
  var patchMgr = zuMpmCreatePatchManager({
    gpu: opts.gpu || null,   /* SnowFX 5.1（goal 13）：GPU 工厂实例（15-snow-pack 挂载时异步 probe+selfTest） */
    gpuMode: opts.gpuMode || "auto",   /* SnowFX 5.2：计算模式（auto 按 CPU 步耗时实测决定；见 18 头注释） */
    extract: function (region, l, r, f, lim, w) {
      var gotX = piles[region] ? piles[region].extract(l, r, f, lim, w) : null;
      if (traceOn && gotX > 0) trace("pile:" + region, "patch", gotX, gotX, 0, 0, 0, "patch-activate");
      return gotX;
    },
    deposit: function (region, x, m, req) {
      /* SnowFX 5.1（P0-13）合并口径：拒收量由 drain 计 stats.lost、simulation 侧按 retired 结算
       * （main #1031 复审同通道）——这里保持直通，不双计。 */
      if (!piles[region] || traceOn) {
        var lostD0 = piles[region] ? piles[region].ledger().capLoss : 0, okDp = piles[region] ? piles[region].deposit(x, m, req) : false;
        if (traceOn) trace("patch", "pile:" + region, m, okDp === false || okDp === null ? 0 : m - (piles[region].ledger().capLoss - lostD0), 0, 0, 0, "patch-drain");
        return okDp;
      }
      return piles[region].deposit(x, m, req);
    },
    thicknessAt: function (region, x) {
      if (!piles[region]) return null;
      var top = piles[region].topAt(x);
      return top === null ? null : piles[region].floorAt(x) - top;
    },
    floorAt: function (region, x) { return piles[region] ? piles[region].floorAt(x) : 0; },
    /* SnowFX 5.2：铲刀前方雪的基材（zuSnowPlowMaterial 按压实度／融雪条件判定）。 */
    materialHint: function (region, x) { return piles[region] ? zuSnowPlowMaterial(piles[region].densityAt(x), meltOn === true) : 0; },
    regionBounds: function (region) { return ranges[region] ? { x0: ranges[region].x0, x1: ranges[region].x1 } : null; }
  });
  var patchView = null;   /* 最近一次 step 的 patch 视图（drawSnapshot 借阅给渲染） */
  var geometryKey = null;   /* 最近一次成功换代的几何签名（zuSnowGeometryKey）：hasGeometry 据此判断「保留的模拟是否已在这份几何上」 */
  /* Living Snow World：丘区车道的内缘（每 region 一份，setGeometry 重建）——铲车地面路线在车道内行驶，
   * 不穿越雪丘主体（goal 11.5 清雪保丘）；null 内缘＝该侧无丘。duneSeeded＝已赠种地面身份（初始雪量
   * 每个面身份只播一次：重排不重复生成、挖空不重播）。 */
  var duneLanes = [], duneSeeded = new Set(), dunePlanTargets = [], dunePlanSides = [];
  var plowWake = { wake: 1, x: 0, y: 0, vx: 0, vy: 0, radius: 0, age: 0, life: 1 };   /* SnowFX 5.0 车辆尾流复用对象 */
  /* F11 脚印记录：{region, x, t0, life, dx, dy, rx, ry}（dx／dy 左右脚交替偏移、rx／ry 印面尺寸，
   * 无元数据的盖印全 0＝渲染退回固定小印），上限 64 环形覆盖，经 snapshot().footprints 给两个绘制后端。 */
  var footprints = [];
  var ZU_SNOW_FOOTPRINT_MAX = 64, ZU_SNOW_FOOTPRINT_LIFE = 12;
  /* F12 指针风脉冲：最多同时 4 个（超出丢最老），速度 ≤600px/s、半径 ≤220px、寿命 ≤1.2s，靠近即合并采样。
   * 1.3.2：半径与寿命放大（原 160px／0.9s 只扰动檐口一小片，看不出）。 */
  var pulses = [], PULSE_CAP = 4, PULSE_SPEED_MAX = 600, PULSE_RADIUS_MAX = 220;
  /* F13 雪雾通量：落雪质量的局部指数衰减累积，fogDensity(x) 的唯一输入；不进账本。 */
  var ZU_SNOW_FOG_BINS = 32, ZU_SNOW_FOG_TAU = 2.2, ZU_SNOW_FOG_SCALE = 260;
  var fogFlux = new Float64Array(ZU_SNOW_FOG_BINS);
  var bodyTick = 0, cannonClock = 0;   /* F11 雪体子步（雾衰减同拍）的节拍；F3 大炮冷却（秒，向下计数） */
  var buddiesEnabled = opts.buddies === true;
  var clumps = [], glints = [], sparkles = [], bursts = [], prizes = [], auroras = [], flyingGifts = [];
  /* 渲染档位（SnowFX v2 · CP3 自适应质量阶梯）：0 全量；≥1 飞屑（雪块／迸发／星光）不再出生；≥2 近层大雪不再出生。
   * 只关视觉粒子，不碰雪量账本、不消耗随机数——固定种子的物理回归在档位 0 下逐位不变。 */
  var renderTier = 0;
  var santaWaveId = 0;
  var buddies = [], cannons = [], parachutes = [], draggedBuddy = null, buddyWelcomeClock = 0, welcomeSleighDone = false, welcomeSnowmanDone = false;
  var nextBuddyId = 0, nextCannonId = 0, nextParachuteId = 0;
  /* 伙伴搭在输入卡片侧边的梯子（§12）：每个（地面，檐口，侧）至多一把，最后一个爬完的离开后收起。 */
  var ladders = [], nextLadderId = 0;
  /* SnowTale styles: 0 classic 经典工程黄, 1 christmas 圣诞红快车, 2 gingerbread 姜饼糖果车, 3 ice 冰晶雪橇铲. */
  var plowConfig = { autoClear: false, intervalMin: 3, speed: 1, style: "classic" }, plow = null, plowExit = null,
    /* SnowFX 5.2 R2（30-plow-dynamics）：卸雪曲线与落点、二阶下蹲、重载侧漏、车辙。每趟一个 tripId——落点形态按它派生。 */
    plowDynamics = raxSnowPlowDynamicsCreate({ rng: r2Random }), plowTripSeq = 0,
    /* SnowFX 5.2 R2：雪檐（28）与局部雪崩（29）——固定物理步里推进，质量经雪堆适配层进出（见下面的 R2 接线）。 */
    avalanche = raxSnowAvalancheCreate({ rng: r2Random }), cornice = raxSnowCorniceCreate({ rng: r2Random }), plowClock = 0, activeClock = 0, cleanupGraceUntil = 0;
  /* SnowFX 5.0（goal 九）铲雪车作业状态机动力学：受限加速度/减速度（px/s²）、铲斗姿态时长（s）、
   * 铲斗容量（按尺度的质量上限）、extract 留残雪比例（goal 9.6：原雪层 5%–15% 压实残底）。 */
  var PLOW_ACCEL = 240, PLOW_DECEL = 320, PLOW_LOWER_T = 0.18, PLOW_LIFT_T = 0.22,
    PLOW_UNLOAD_T = 0.62, PLOW_REVERSE_T = 0.55,
    /* 铲斗容量＝车前雪浪的真实持有量级（goal 9.6 BladeLoad：刃前 ~30px 宽 × 十几 px 高的雪浪），
     * 不是小斗——容量太小会让每步 extract 都「挤出回铺」，雪浪在斗与面之间打转。 */
    PLOW_BLADE_CAP_PER_SCALE = 400, PLOW_RESIDUE = 0.9, PLOW_REVERSE_MIN_RUN = 90,
    /* SnowFX 5.2 受力减速：切雪阻力加速度＝PLOW_DRAG ×（本步切入或转入铲斗的质量／步长），px/s²。
     * 驱动力上限 PLOW_ACCEL 240 与阻力平衡处 0.08×厚度×v＝240：10px 厚 ≈300px/s（无感）、20px ≈150px/s、
     * 40px ≈75px/s。试过 0.15——24px 厚的檐口雪把车拖到 10px/s 近乎趴窝（整趟 10.8s→13.1s）。 */
    PLOW_DRAG = 0.08,
    PLOW_EXIT_RATE = 1.2;   /* 驶离速率＝cruise×1.2：抬着斗继续向前开出承载面 */
  var plowStyleSeq = 0, plowGroundSeq = 0, lastPlowWasCapsule = false, lastPlowWasGround = false;
  /* 铲车链：主路线跑完后逐个接力的胶囊微表面（左→右）；用户要求铲雪=所有胶囊都铲。 */
  var plowChain = [], plowChainKind = "manual";
  /* Unified plow route class: ground / composer(window) / capsule micro-surface. */
  function plowSurfacesOf(list, viewWidth) {
    return list.map(function (surface, idx) {
      /* Read the role from the passed surface first so this stays correct during setGeometry(),
       * where it is called before surfaceRoles is rebuilt for the new order. */
      var role = (surface && typeof surface.role === "string") ? surface.role :
        (surfaceRoles[idx] || (surface.kind === "ledge" ? "composer" : "ground"));
      if (role === "capsule") return "capsule";
      if (role === "composer") return "window";
      /* Any explicitly-declared ground surface keeps the hero route (passes behind the native
       * Composer). Requiring x0<=0 && x1>=viewWidth silently degraded every real ZCode pane
       * (Ground x0 = pane left = 268.5) to a compact window route. */
      return "ground";
    });
  }
  var plowSurfaces = plowSurfacesOf(opts.surfaces, width);
  /* SnowTale four-theme plow model: shared local-space anchors (texture 88x44, baseline y=0, nose toward +x).
   * wheelA/wheelB are the two real tyre contact points; blade is the effective leading shovel edge. */
  /* Anchors verified against snow-assets.js: classic/christmas/gingerbread share one chassis with
   * tyre sprites at local -14/+20 and the shovel tip at +39 (faces LEFT after the texture mirror);
   * ice uses steel runners at -20/+14. No fabricated per-style offsets. */
  var PLOW_MODELS = {
    classic:     { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44, minScale: 0.16, maxScale: 1.0 },
    christmas:   { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44, minScale: 0.16, maxScale: 1.0 },
    gingerbread: { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44, minScale: 0.16, maxScale: 1.0 },
    ice:         { wheelA: -20, wheelB: 14, blade: -39, bodyHalf: 44, minScale: 0.16, maxScale: 1.0 }
  };
  function plowModel(style) { return PLOW_MODELS[style] || PLOW_MODELS.classic; }
  var occupancyDirty = true, fullestRegion = -1, fullestRatio = 0;
  var treeConfig = { enabled: false, placement: "edges", gifts: false }, trees = [], gifts = [], treeDrop = null, eventQueue = [], nextGiftId = 0;
  var sleighConfig = { enabled: false, autoRelease: true, intervalMin: 10, santa: true }, sleigh = null, sleighClock = 0;
  var meteorsEnabled = false, meteorClock = 0;
  var automatic = null, quotas = [], emission = 0, seeded = false, nextLayer = 0, emitCounts = new Int32Array(16);
  function makeRanges(list) { return list.map(function (pile) { var s = pile.snapshot(); return { x0: Math.max(0, s.x0), x1: Math.min(width, s.x1), top: Math.max(0, s.top), bottom: Math.min(height, s.baseY), seedHeight: Math.max(0, Math.min(height, s.baseY - maxDepth)) }; }); }
  var ranges = makeRanges(piles);
  /* SnowFX v2 布局分配器：自动装饰（礼物／树／雪人）在哪里落位由它裁决（43-decor-layout.js）——
   * 锚侧（左 30%）承载站立装饰、中区（40%）留给连续雪脊、右侧（30%）留给运动角色；同 pane 可用
   * 区间内扣除文字/热区/已占角色，自动装饰总投影 ≤ 可用宽 35%、间隔 ≥8px；胶囊只做稀疏点缀。
   * 用户摆件（拖放、面板「加树／堆个雪人」、三球滚成）永远有位且不计预算。 */
  var surfacePane = opts.surfaces.map(function (surface) { return surface.paneKey || null; });
  /* 面的稳定身份（SnowFX v2.1 R2 · P）：id＝宿主读取器给的 surface id（同一条边的树 id、礼物意图的来源面都认它），
   * epoch＝宿主节点的代（React 重挂载会换新代）。下标随 setGeometry 的面序更新；geometryGen 每次几何变更递增。 */
  var surfaceIds = opts.surfaces.map(function (surface) { return surface.id; }), surfaceEpochs = opts.surfaces.map(function (surface) { return surface.epoch; }), geometryGen = 0;
  var decor = zuSnowCreateDecorLayout(), decorClock = 0, giftQueue = [];
  /* 各面上方的实体控件（输入卡片、状态胶囊）——真机视觉融合用：卡片背后的角色不画（coveredAt），檐面上的伙伴不走进
   * 胶囊投影（ledgeShelterX）。SnowFX v2.1 R2。 */
  var surfaceOccluders = opts.surfaces.map(function (surface) { return Array.isArray(surface.occluders) ? surface.occluders : []; });
  var ZU_SNOW_COVER_MIN_H = 40, ZU_SNOW_LEDGE_SLOT = 34;
  /* 侧区与梯子（§12）：输入卡片把地面分成两侧可见的条带，条带两端各留 18px（与面上的行走边界同口径）；窄于 44px 的条带
   * 落不下脚（身宽 30＋余量），不往下跳、也不把出生点放进去；掉进窄条带的照样能搭梯子上来。梯脚离卡片侧边 24px、梯顶停在
   * 檐口端部——整把梯子都在卡片侧边之外，不压输入框（H19 当年移除的就是横跨输入框的长梯）。 */
  var ZU_SNOW_ZONE_PAD = 18, ZU_SNOW_ZONE_MIN = 44, ZU_SNOW_EDGE_ALIGN = 28, LADDER_STAND = 24, LADDER_TOP_INSET = 0;
  var LADDER_RAISE_S = 0.5, LADDER_HOLD_S = 2.6, LADDER_FOLD_S = 0.45, LADDER_CLIMB_SPEED = 62, LADDER_FOLLOW_GAP = 0.45;
  var clusterMemo = null;   /* 一步之内同一（面，半宽）的胶囊簇只并一次：伙伴逐帧预检的零分配路径 */
  /* 站在面上的角色（底边 bottom、横坐标 x）是否在一块实体控件背后：控件足够高（≥40px，胶囊这类小件不算）、横向上罩住 x、
   * 且角色底边不高于控件下沿——它其实在控件背后，画出来只会盖住控件上的字与按钮。 */
  function coveredAt(region, x, bottom) {
    var list = surfaceOccluders[region];
    if (!list || !Number.isFinite(x) || !Number.isFinite(bottom)) return false;
    for (var i = 0; i < list.length; i++) { var o = list[i]; if (o.height >= ZU_SNOW_COVER_MIN_H && x >= o.x && x <= o.x + o.width && bottom > o.y + o.height - 1) return true; }
    return false;
  }
  /* 檐面以下就是输入卡片内部：掉进卡片范围的球、礼物不出镜（用户手里正拖着的除外）。 */
  function insideCard(region, x, bottom) {
    return !!ledges[region] && !!piles[region] && Number.isFinite(x) && Number.isFinite(bottom) && x >= ranges[region].x0 && x <= ranges[region].x1 && bottom > piles[region].floorAt(x) + 3;
  }
  /* 檐面上方的胶囊投影：伙伴散步时不走进去（会盖住胶囊文字）。角色从哪侧走进胶囊投影就停在哪一侧的外沿；
   * 本来就在投影里（布局刚变）就去更宽的一侧。不在任何投影里返回 null。 */
  function capsuleClusters(region, pad) {
    var list = surfaceOccluders[region];
    if (!list) return null;
    if (clusterMemo && clusterMemo.region === region && clusterMemo.pad === pad) return clusterMemo.clusters;   /* 同一步内同一档只并一次 */
    /* 按半个身位扩张后连成一片的胶囊算一个簇：胶囊之间 8px 的缝里站不下任何人，要避就整簇避开。 */
    var spans = [];
    for (var i = 0; i < list.length; i++) if (list[i].height < ZU_SNOW_COVER_MIN_H) spans.push([list[i].x - pad, list[i].x + list[i].width + pad]);
    spans.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    spans.forEach(function (s) { var last = merged[merged.length - 1]; if (last && s[0] <= last[1]) { if (s[1] > last[1]) last[1] = s[1]; } else merged.push([s[0], s[1]]); });
    clusterMemo = { region: region, pad: pad, clusters: merged };
    return merged;
  }
  function ledgeShelterX(region, x, prevX, pad) {
    if (!ledges[region]) return null;
    var lane = ranges[region];
    if (!lane || !Number.isFinite(x)) return null;
    var merged = capsuleClusters(region, pad);
    if (!merged || !merged.length) return null;
    var lo = lane.x0 + 18, hi = lane.x1 - 18;
    for (var m = 0; m < merged.length; m++) {
      var l = merged[m][0], r = merged[m][1];
      if (x <= l || x >= r) continue;
      if (prevX <= l) return Math.max(lo, l);
      if (prevX >= r) return Math.min(hi, r);
      /* 本来就在簇里（布局刚变）：去离得近的一侧的外沿；那一侧被面界挤没了（外沿仍在簇里）就去另一侧，两边都站不下就不管。
       * 以前去「更宽的一侧」：刚落在投影边缘的树会被横穿整行挪到对面（独立审查 r3-fusion F7）。 */
      var left = Math.max(lo, l), right = Math.min(hi, r), nearLeft = (x - l) <= (r - x);
      var to = nearLeft ? left : right;
      if (to > l && to < r) to = nearLeft ? right : left;
      return (to > l && to < r) ? null : to;
    }
    return null;
  }
  /* 伙伴的避让半宽：贴图身宽约 30px（半宽 15）乘缩放，再留 3px。 */
  function buddyPad(b) { return 15 * (b.scale || 1) + 3; }
  /* 胶囊行占满檐面时（真机：并入行 8 枚横跨檐面 85%，两端各剩 30 多像素），檐面上胶囊行之外的每个空档按 34px 一个位
   * （身宽 30＋间隔 4；空档两侧各有 3px 让位，所以算 (宽＋6)÷34），站不下的伙伴跳到地面——不然它们全挤在卡片一角
   * 叠成一堆，或者从地面跳上来又被赶下去（SnowFX v2.1 R2）。 */
  function spanRoom(width) { return Math.floor((width + 6) / ZU_SNOW_LEDGE_SLOT); }
  function ledgeSpans(region, clusters, x) {
    /* 胶囊行之外的空档 [左, 右] 列表；给了 x 就只返回 x 所在的那个空档。 */
    var lane = ranges[region], lo = lane.x0 + 8, hi = lane.x1 - 8, spans = [], cursor = lo, i;
    for (i = 0; i < clusters.length; i++) {
      if (clusters[i][0] > cursor) spans.push([cursor, clusters[i][0]]);
      cursor = Math.max(cursor, clusters[i][1]);
    }
    if (hi > cursor) spans.push([cursor, hi]);
    if (x === undefined) return spans;
    for (i = 0; i < spans.length; i++) if (x >= spans[i][0] - 1e-6 && x <= spans[i][1] + 1e-6) return spans[i];
    return null;
  }
  function ledgeSurplus(b, pad) {
    var clusters = capsuleClusters(b.region, pad);
    if (!clusters || !clusters.length) return false;
    var span = ledgeSpans(b.region, clusters, b.x);
    if (!span) return false;
    var room = spanRoom(span[1] - span[0]), total = 0, ahead = 0, i, o;
    for (i = 0; i < buddies.length; i++) {
      o = buddies[i];
      if (o.region !== b.region || o.falling || o.x < span[0] || o.x > span[1]) continue;
      total++;
      if (o !== b && o.idx < b.idx) ahead++;
    }
    return total > room && ahead >= room;   /* 前 room 个位子已被编号更小的伙伴占住 */
  }
  /* 檐面胶囊行之外还剩几个空位；没有胶囊行时不限。给了落点 x 就只算落点所在的那个空档——另一头有空位不算数。 */
  function ledgeRoomLeft(region, x) {
    var clusters = capsuleClusters(region, 18);
    if (!clusters || !clusters.length) return Infinity;
    var spans = ledgeSpans(region, clusters), room = 0, i, o;
    if (x !== undefined) { spans = ledgeSpans(region, clusters, x); spans = spans ? [spans] : []; }
    for (i = 0; i < spans.length; i++) room += spanRoom(spans[i][1] - spans[i][0]);
    for (i = 0; i < buddies.length; i++) {
      o = buddies[i];
      if (o.region === region && !o.falling && spans.some(function (sp) { return o.x >= sp[0] && o.x <= sp[1]; })) room--;
      else if ((o.ladderProgress >= 0 || o.ladderArriving === true) && o.ladderTargetRegion === region && spans.some(function (sp) { return o.ladderArriveX >= sp[0] && o.ladderArriveX <= sp[1]; })) room--;   /* 正爬上来、以及到顶后正往檐口里跨那一步的，已经占了落点的位 */
    }
    return room;
  }
  /* 檐面站不下的伙伴从最近的一侧跳下去，落到檐面范围之外的地面（与檐面边缘的原有跳落同一套飞行与落地）。
   * 直接把 region 改成地面不行：下一帧它还在檐口的高度上，落地判定会先碰到檐面。地面在两侧都伸不出檐面时返回 false。 */
  function leapBuddyToFloor(b, floors) {
    if (!floors || !floors.length) return false;
    var lr = ranges[b.region], targetF = -1, ex = 0, i, fr, leftEx, rightEx;
    for (i = 0; i < floors.length && targetF < 0; i++) {
      fr = ranges[floors[i]];
      leftEx = Math.max(fr.x0 + 16, Math.min(fr.x1 - 24, lr.x0 - 40));
      rightEx = Math.min(fr.x1 - 16, Math.max(fr.x0 + 24, lr.x1 + 40));
      if (leftEx < lr.x0 - 12 && leftEx >= fr.x0 && leftEx <= fr.x1) { targetF = floors[i]; ex = (b.x - lr.x0 <= lr.x1 - b.x || rightEx >= lr.x1 + 12 && rightEx <= fr.x1 && (lr.x1 - b.x) < (b.x - lr.x0)) ? leftEx : leftEx; }
      else if (rightEx > lr.x1 + 12 && rightEx >= fr.x0 && rightEx <= fr.x1) { targetF = floors[i]; ex = rightEx; }
      if (targetF >= 0) {   /* 两侧都伸得出去时跳近的一侧 */
        var wantLeft = (b.x - lr.x0) <= (lr.x1 - b.x);
        if (wantLeft && leftEx < lr.x0 - 12 && leftEx >= fr.x0) ex = leftEx; else if (!wantLeft && rightEx > lr.x1 + 12 && rightEx <= fr.x1) ex = rightEx;
      }
    }
    if (targetF < 0) return false;
    b.vy = -210; b.vx = (ex >= b.x ? 1 : -1) * Math.min(150, Math.max(120, Math.abs(ex - b.x) * 1.6 + 40));
    b.falling = true; b.ladderCooldown = 9; b.dir = ex >= b.x ? 1 : -1;
    b.fallTargetRegion = targetF; b.fallTargetX = ex;
    return true;
  }
  /* 地面侧区（§12）：面上的实体控件（输入卡片）把地面分成几段——控件背后的角色不出镜，伙伴只在这些条带里活动。
   * 每段 [lo, hi] 两端各留 18px；toward＝卡片在条带的哪一侧（+1 右、−1 左），edge＝卡片挨着这一段的侧边；
   * 没有控件的地面是一整段（toward 0、edge null），没有可搭梯子的卡片。 */
  function floorZones(region) {
    var lane = ranges[region], list = surfaceOccluders[region] || [], cuts = [], out = [], i, lo = lane.x0 + ZU_SNOW_ZONE_PAD, hi;
    for (i = 0; i < list.length; i++) if (list[i].height >= ZU_SNOW_COVER_MIN_H) cuts.push([list[i].x, list[i].x + list[i].width]);
    cuts.sort(function (a, b) { return a[0] - b[0]; });
    for (i = 0; i < cuts.length; i++) {
      hi = cuts[i][0] - ZU_SNOW_ZONE_PAD;
      if (hi >= lo) out.push({ lo: lo, hi: hi, toward: 1, edge: cuts[i][0] });
      lo = Math.max(lo, cuts[i][1] + ZU_SNOW_ZONE_PAD);
    }
    hi = lane.x1 - ZU_SNOW_ZONE_PAD;
    if (hi >= lo) out.push(cuts.length ? { lo: lo, hi: hi, toward: -1, edge: cuts[cuts.length - 1][1] } : { lo: lo, hi: hi, toward: 0, edge: null });
    return out;
  }
  /* 伙伴脚下所在的侧区；站在控件背后时给出去向（move）：离得近的那一侧条带挨着卡片的外沿（那一侧站不下就去另一侧）。
   * 没有能站人的条带返回 null。 */
  function floorZoneAt(region, x) {
    var zones = floorZones(region), i, zn, best = null, bestD = Infinity;
    for (i = 0; i < zones.length; i++) {
      zn = zones[i];
      if (x >= zn.lo && x <= zn.hi) return { zone: zn, move: undefined };
      if (zn.hi - zn.lo < 6) continue;
      var d = Math.min(Math.abs(x - zn.lo), Math.abs(x - zn.hi));
      if (d < bestD) { bestD = d; best = zn; }
    }
    return best ? { zone: best, move: best.toward > 0 ? best.hi : best.lo } : null;
  }
  /* 侧区挨着的那条檐口：卡片侧边与檐口端部对齐（容差 28px）、在地面之上、同一个 pane。 */
  function zoneLedge(region, zone) {
    if (!zone || zone.edge === null) return -1;
    var best = -1, bestD = Infinity, pane = surfacePane[region];
    for (var i = 0; i < ranges.length; i++) {
      if (!ledges[i] || ranges[i].x1 - ranges[i].x0 < 80 || (surfaceAllowed[i] && surfaceAllowed[i].pet === false)) continue;
      if (pane !== null && surfacePane[i] !== null && surfacePane[i] !== pane) continue;
      if (!(ranges[i].bottom < ranges[region].bottom - 16)) continue;
      var d = Math.abs((zone.toward > 0 ? ranges[i].x0 : ranges[i].x1) - zone.edge);
      if (d <= ZU_SNOW_EDGE_ALIGN && d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  /* 檐口某一端外侧能落脚的侧区（往下跳的落点）：同 pane 的优先。 */
  function ledgeSideZone(ledgeIdx, atLeft) {
    var lr = ranges[ledgeIdx], edge = atLeft ? lr.x0 : lr.x1, toward = atLeft ? 1 : -1, pane = surfacePane[ledgeIdx], best = null, i, zs, z;
    for (i = 0; i < ranges.length; i++) {
      if (ledges[i] || isCapsuleRegion(i) || ranges[i].x1 - ranges[i].x0 < 32 || (surfaceAllowed[i] && surfaceAllowed[i].pet === false)) continue;
      zs = floorZones(i);
      for (z = 0; z < zs.length; z++) {
        if (zs[z].toward !== toward || Math.abs(zs[z].edge - edge) > ZU_SNOW_EDGE_ALIGN || zs[z].hi - zs[z].lo < ZU_SNOW_ZONE_MIN) continue;
        var same = pane !== null && surfacePane[i] === pane;
        if (!best || (same && !best.same)) best = { region: i, zone: zs[z], same: same };
      }
    }
    return best;
  }
  /* 梯子的两端：梯脚落在侧区里离卡片侧边 24px 的地面雪面上，梯顶停在檐口同一侧的端部（卡片侧边上）；伙伴爬到顶后跨到的 x。 */
  function ladderSpot(floor, ledge, zone) {
    var lr = ranges[ledge], bx = Math.max(zone.lo + 4, Math.min(zone.hi - 4, zone.edge - zone.toward * LADDER_STAND));
    var tx = Math.max(lr.x0, Math.min(lr.x1, zone.edge + zone.toward * LADDER_TOP_INSET));
    return { x0: bx, y0: buddyFloorY(floor, bx), x1: tx, y1: buddyFloorY(ledge, tx), arriveX: zone.toward > 0 ? lr.x0 + 18 : lr.x1 - 18 };
  }
  function ladderOf(id) {
    for (var i = 0; i < ladders.length; i++) if (ladders[i].id === id) return ladders[i];
    return null;
  }
  /* 离开梯子（爬到顶、被用户抓走、几何变更）：最后一个使用者离开后梯子停一会儿再收。 */
  function releaseLadder(b) {
    var lad = b.ladderId === null ? null : ladderOf(b.ladderId);
    b.ladderId = null; b.ladderProgress = -1;
    if (lad && lad.users > 0) { lad.users--; if (!lad.users && lad.state !== "fold") { lad.state = "hold"; lad.t = LADDER_HOLD_S; } }
  }
  /* 檐口端部往外侧跳到卡片旁的侧区：与檐面站不下时的跳落同一套飞行与落地（leapBuddyToFloor），落点取伙伴自己这一侧的
   * 侧区。不开降落伞——这是主动跳下，不是从高处摔下去。侧区太窄（落不下脚）时返回 false。 */
  function leapBuddyToZone(b, ledgeIdx, atLeft) {
    var found = ledgeSideZone(ledgeIdx, atLeft);
    if (!found) return false;
    var zn = found.zone, ex = Math.max(zn.lo + 6, Math.min(zn.hi - 6, zn.edge - zn.toward * 34));
    b.vy = -210; b.vx = -zn.toward * Math.min(150, Math.abs(ex - b.x) * 1.6 + 60);
    b.falling = true; b.noParachute = true; b.ladderCooldown = rand(7, 11); b.dir = -zn.toward;
    b.fallTargetRegion = found.region; b.fallTargetX = ex; b.tripTimer = rand(9, 22);
    return true;
  }
  /* 地面散心结束，走到梯脚搭梯子回檐口。檐口那一头的空档没有位（胶囊行占满）就延长散心、过会儿再来；同一把梯子上前面的人
   * 还没爬过 LADDER_FOLLOW_GAP 就在梯脚等（不改 action）。 */
  function startClimb(b, floor, ledge, zone) {
    var spot = ladderSpot(floor, ledge, zone);
    if (ledgeRoomLeft(ledge, spot.arriveX) <= 0) { b.tripTimer = rand(3, 6); b.action = "stroll"; b.timer = rand(2.0, 4.0); return false; }
    for (var i = 0; i < buddies.length; i++) {
      var o = buddies[i];
      if (o !== b && o.ladderProgress >= 0 && o.region === floor && o.ladderTargetRegion === ledge && o.ladderToward === zone.toward && o.ladderProgress < LADDER_FOLLOW_GAP) return false;
    }
    var lad = null;
    for (i = 0; i < ladders.length; i++) if (ladders[i].region === floor && ladders[i].targetRegion === ledge && ladders[i].toward === zone.toward) lad = ladders[i];
    if (!lad) {
      lad = { id: ++nextLadderId, region: floor, targetRegion: ledge, toward: zone.toward, x0: spot.x0, y0: spot.y0, x1: spot.x1, y1: spot.y1, raise: 0, state: "raise", t: 0, users: 0 };
      ladders.push(lad);
    } else if (lad.state === "hold" || lad.state === "fold") lad.state = lad.raise < 1 ? "raise" : "up";
    lad.users++;
    b.ladderId = lad.id; b.ladderStart = { x: spot.x0, y: spot.y0 }; b.ladderEnd = { x: spot.x1, y: spot.y1 };
    b.ladderTargetRegion = ledge; b.ladderToward = zone.toward; b.ladderArriveX = spot.arriveX; b.ladderProgress = 0; b.dir = zone.toward;
    b.tripTimer = Infinity; b.x = spot.x0; b.y = spot.y0; b.scaleX = 0.84; b.scaleY = 1;
    return true;
  }
  /* 地面上的出生点：有卡片时落在卡片两侧落得下脚的条带里（按种类与序号轮换左右）——出生在卡片背后就一直看不见；
   * 没有卡片的地面照旧按比例取；一条这样的条带都没有返回 null。 */
  function floorSpawnX(floor, frac, nth, kindIdx) {
    var zones = floorZones(floor).filter(function (z) { return z.hi - z.lo >= ZU_SNOW_ZONE_MIN; }), fr = ranges[floor], fw = fr.x1 - fr.x0;
    if (!zones.length) return null;
    if (zones.length === 1 && zones[0].edge === null) return fr.x0 + Math.max(18, Math.min(fw - 18, fw * (0.42 + 0.5 * frac) + nth * 30));
    var z = zones[(kindIdx + nth) % zones.length];
    return Math.max(z.lo + 2, Math.min(z.hi - 2, z.lo + (z.hi - z.lo) * (0.3 + 0.4 * frac) + (nth * 26)));
  }
  function syncDecor() {
    var list = [];
    for (var i = 0; i < piles.length; i++) {
      var snap = piles[i].snapshot();
      list.push({ region: i, role: surfaceRoles[i], kind: ledges[i] ? "ledge" : (isCapsuleRegion(i) ? "capsule" : "floor"),
        paneKey: surfacePane[i] || ("pane-" + i), x0: snap.x0, x1: snap.x1, spanL: snap.supportSpan.left, spanR: snap.supportSpan.right,
        blocked: (snap.occluders || []).map(function (o) { return { x: o.x, width: o.width }; }) });
    }
    decor.setSurfaces(list);
  }
  function reconcileDecor() {
    var list = [], i, item;
    /* 重排后留在状态胶囊投影里的立件（树／雪人）先挪到胶囊行外（SnowFX v2.1 R2）：布局变窄时胶囊会移到它们头顶上。 */
    for (i = 0; i < trees.length; i++) shelterStanding(trees[i], 24 * (trees[i].scale || trees[i].baseScale || 0.84));
    for (i = 0; i < snowmen.length; i++) shelterStanding(snowmen[i], Math.sqrt(snowmen[i].masses[0] / (Math.PI * 0.7)));
    for (i = 0; i < trees.length; i++) {
      item = trees[i];
      if (item.removingT !== undefined) continue;
      list.push({ id: item.id, kind: "tree", region: item.region, x: item.x, half: 24 * (item.scale || item.baseScale || 0.84), auto: !item.user });
    }
    for (i = 0; i < snowmen.length; i++) {
      item = snowmen[i];
      list.push({ id: "snowman." + item.id, kind: "snowman", region: item.region, x: item.x, half: Math.sqrt(item.masses[0] / (Math.PI * 0.7)), auto: !item.user });
    }
    for (i = 0; i < gifts.length; i++) {
      item = gifts[i];
      list.push({ id: "gift." + item.id, kind: "gift", region: item.region, x: item.slotX === undefined ? item.x : item.slotX, half: 9, auto: !item.user });
    }
    /* 路灯／篝火（F15-a）也是分配器里的自动件：对账清单带上它们，否则 reconcile 会把没列出的占位删掉。 */
    for (i = 0; i < lamps.length; i++) list.push({ id: lamps[i].id, kind: "lamp", region: lamps[i].region, x: lamps[i].x, half: 8, auto: true });
    if (campfire) list.push({ id: campfire.id, kind: "campfire", region: campfire.region, x: campfire.x, half: 12, auto: true });
    decor.reconcile(list);
    /* 运动角色（伙伴）作为软阻挡：新装饰不落在它们脚下；它们自己走动不受约束。全量替换（SnowFX v2.1 R2 · P）：
     * 最后一个伙伴离开的 pane 在这里一并解除，别的 pane 不受影响——以前只写仍有伙伴的键，旧脚印会一直留着。 */
    var actors = Object.create(null);
    for (i = 0; i < buddies.length; i++) {
      item = buddies[i];
      var key = giftPane(item.region);
      (actors[key] = actors[key] || []).push({ x: item.x, half: 12 * (item.scale || 1) });
    }
    decor.setActorMap(actors);
    enforceDecorBudget();
  }
  function shelterStanding(item, half) {
    if (!item || item.region < 0 || item.region >= piles.length || item.falling || item.carried || item.dragFall || item.targetBaseY !== undefined) return;   /* 下落中的树等落定 */
    if (draggedTree && draggedTree.id === item.id) return;   /* 手里拖着的树跟指针走（与拖着的伙伴同口径）：对账不把它拽回行外、也不改它的 baseY */
    var to = ledgeShelterX(item.region, item.x, item.x, half + 6);
    if (to === null || to === item.x) { if (to === null) rehomeStanding(item, half); return; }   /* 挪不出去（整行被胶囊占满）：另找落点 */
    item.x = to;
    /* 树与雪人同口径：落在挪过去的雪面上（树根埋 ZU_TREE_ROOT_SINK）。此前树用 floorAt（裸地面），厚雪里只剩树尖。 */
    if (typeof item.baseY === "number") item.baseY = piles[item.region].topAt(to) + ZU_TREE_ROOT_SINK; else item.bottomY = piles[item.region].topAt(to) - half;
  }
  /* 站在檐面上、被状态胶囊罩住、而整行又腾不出空位的立件（布局变窄后并入行排满檐口；伙伴是「站不下就跳到地面」）：
   * 挪不出去就从它现在的位置另找落点（这一行的空位 → 卡片旁的地面），落过去；它本来就站在这一面上，不往上跳到胶囊顶。不在胶囊投影里的不管。 */
  function rehomeStanding(item, half) {
    var clusters = capsuleClusters(item.region, half + 6), isTree = !item.masses, i;
    if (!clusters) return;
    for (i = 0; i < clusters.length; i++) if (item.x > clusters[i][0] && item.x < clusters[i][1]) break;
    if (i >= clusters.length) return;
    var surfaceY = pileSurfaceTop(item.region, item.x);
    var free = isTree
      ? function (region, x) { return !trees.some(function (t) { return t !== item && t.region === region && t.removingT === undefined && Math.abs(t.x - x) < 24; }); }
      : function (region, x) { return !snowmen.some(function (m) { return m !== item && m.region === region && Math.abs(m.x - x) < 30; }); };
    /* 它本来就站在这一面上：只找这一行的空位，找不到就去卡片旁的地面——不往上跳到胶囊顶（不走 fallSpot 的 ②）。
     * 卡片两侧紧贴的位置被同类占住时沿着地面往外找（besideCard），除非整条地面都没有它的位子，不会留在胶囊投影里 */
    var cx = landingX(item.region, item.x, free);
    var spot = cx !== null ? { region: item.region, x: cx, plantY: pileSurfaceTop(item.region, cx) } : besideCard(item.x, surfaceY - 3, free, half);
    if (!spot) return;
    item.region = spot.region; item.x = spot.x;
    if (isTree) { item.fallV = 0; item.targetBaseY = spot.plantY; decor.put({ id: item.id, kind: "tree", region: spot.region, x: spot.x, half: half, auto: false }); }
    else { item.dragFall = { vy: 0, target: spot.plantY }; decor.put({ id: "snowman." + item.id, kind: "snowman", region: spot.region, x: spot.x, half: half, auto: false }); }
  }
  /* 严格预算复核（SnowFX v2.1 R2 · D）：换面／重排／窗口缩小后重新核算。超限 pane 里列出的自动件让位（延迟恢复）：
   * 自动礼物开始淡出，自动雪人归还雪量、稍后由伙伴在有余量时重建；用户摆件与自动树不在此列（树的成长按
   * maxHalfFor 封顶，重排时由 configureTrees 重新落位）。不靠改统计分母或把自动件伪标成用户件达标。 */
  function enforceDecorBudget() {
    var over = decor.overBudget(), i, k, id;
    for (i = 0; i < over.length; i++) for (k = 0; k < over[i].evict.length; k++) {
      id = over[i].evict[k];
      if (id.indexOf("gift.") === 0) {
        var giftId = Number(id.slice(5));
        for (var gi = 0; gi < gifts.length; gi++) if (gifts[gi].id === giftId && !(gifts[gi].fading > 0)) gifts[gi].fading = 0.8;
      } else if (id.indexOf("snowman.") === 0) {
        var manId = Number(id.slice(8));
        if (snowmen.some(function (m) { return m.id === manId && !m.user; })) clearSnowman(manId);
      } else if (id.indexOf("lamp.") === 0) {
        var lampId = id;
        lamps = lamps.filter(function (lamp) { return lamp.id !== lampId; });
      } else if (campfire && id === campfire.id) campfire = null;   /* 篝火超预算：让出占位，syncGroundDecor 下轮有余量再落 */
    }
  }
  /* 自动礼物的落位（DESIGN：胶囊默认仅薄雪和稀疏点缀，阻止每颗同时铺满礼物）。先经分配器拿位：
   * 结构面（檐口／地面）优先，三成机会先问胶囊——胶囊有稀疏配额才给位；没位就排进 giftQueue
   * 延迟（有界、6 秒内有效），不会堆在别的礼物、文字或角色上。拿到位的礼物直线落向 slotX
   * （带风的阻尼弹簧：随风摆但不偏离落点），落地时吸附到位。
   *
   * 来源身份与选面（SnowFX v2.1 R2 · P）：每份礼物意图记住「哪个 pane 的哪个面、在哪一代、面内归一位置」。
   * 选面只在同 pane 的合法面里进行，来源面排第一，再按既有规则（胶囊优先的随机决定＋结构面顺序）挑能承接的面；
   * 承载线必须在起点够得着的下方（起点上抛够不到的悬空胶囊不收）。来源面已换代（epoch 变了）或不在了，
   * 意图作废——不回退到全局第一个面，所以双窗格里同 x 的两个 pane 不会串。
   *
   * 排队与时限（SnowFX v2.1 R2 · Q）：时限按模拟时钟走——入队时固定 expiresAt＝now＋6s，暂停／隐藏／冻结期间
   * 时钟不走，所以不追补墙钟。每轮（15 物理步）先清过期再调度，到期即不得生成，最迟下一轮清理；最多重试
   * GIFT_RETRY_PER_ROUND 次，失败的排到队尾（先来先试，新来的排不到老的前面），同一轮不会重复同一件；队列满
   * GIFT_QUEUE_CAP 件时拒绝新增，不丢已落地的礼物。重试沿用入队时的全部属性（seed／waveId／style／随机决定／
   * 原始期限），不消耗随机数——重试不是新的掉落事件。giftQueueStats 是给测试与诊断看的计数器。 */
  var GIFT_HALF = 9, GIFT_QUEUE_TTL = 6, GIFT_QUEUE_CAP = 24, GIFT_RETRY_PER_ROUND = 2;
  /* spawned 只计「队列重试后生成」的件数：入队时直接命中分配器的意图不计（诊断时别当总数读，独立审查 r2-lifecycle F5）。 */
  var giftIntentSeq = 0, giftQueueStats = { expired: 0, retried: 0, spawned: 0, rejected: 0, dropped: 0 };
  function giftPane(region) { return surfacePane[region] || ("pane-" + region); }
  function giftOrigin(region, x) {
    var r = ranges[region];
    return { paneKey: giftPane(region), id: surfaceIds[region], epoch: surfaceEpochs[region], u: r && r.x1 > r.x0 ? (x - r.x0) / (r.x1 - r.x0) : 0.5 };
  }
  function planGift(x, y, seed, capsuleFirst, origin, reach) {
    var own = [], structuralHits = [], capsuleHits = [], r, cx, top;
    for (r = 0; r < piles.length; r++) {
      if (!acceptsSnow(r) || (origin && giftPane(r) !== origin.paneKey)) continue;
      var cr = ranges[r];
      /* 只按面的横向范围、纵向关系与可见性筛候选（分配器再把落点收进 supportSpan 并避开遮挡）。 */
      if (x < cr.x0 || x > cr.x1) continue;
      cx = Math.max(cr.x0, Math.min(cr.x1, x));
      top = piles[r].topAt(cx);
      if (top === null || top < y - reach) continue;
      if (origin && surfaceIds[r] === origin.id) own.push(r);
      else (isCapsuleRegion(r) ? capsuleHits : structuralHits).push(r);
    }
    var order = own.concat(capsuleFirst && capsuleHits.length ? capsuleHits.concat(structuralHits) : structuralHits.concat(capsuleHits));
    for (var oi = 0; oi < order.length; oi++) {
      var spot = decor.place({ id: "gift." + (nextGiftId + 1), kind: "gift", region: order[oi], x: x, half: GIFT_HALF, seed: seed });
      if (spot.ok) return spot;
    }
    return null;
  }
  function spawnGift(x, y, props, capsuleFirst, origin, reach) {
    var spot = planGift(x, y, props && props.seed !== undefined ? props.seed : Math.floor(visRand() * 1e9), capsuleFirst, origin, reach);
    if (!spot) return null;
    var id = ++nextGiftId;
    var gift = Object.assign({ id: id, region: spot.region, x: spot.x, slotX: spot.x, y: y, vx: 0, vy: 0, rot: 0, rotVel: 0, style: id % 4,
      waveId: 0, bounced: false, resting: false, age: 0, restAge: 0, fading: 0 }, props || {});
    gift.region = spot.region; gift.x = spot.x; gift.slotX = spot.x;
    gifts.push(gift);
    return gift;
  }
  /* 礼物起点上抛能到的高度（重力与下文落地积分同式），再加一点容差：承载线高出起点超过这个距离的面不收。 */
  function giftReach(props) {
    var vy = props && Number.isFinite(props.vy) ? props.vy : 0;
    return (vy < 0 ? Math.min(80, vy * vy / (2 * (buddiesEnabled ? 306 : 180))) : 0) + 4;
  }
  function queueGift(x, y, props, region) {
    /* 胶囊优先的随机决定每份意图只抽一次并随意图保存：重试不再消耗随机数。 */
    if (!treeConfig.gifts) return null;   /* 礼物关闭＝唯一入口的闸：树迸发、雪橇、伙伴都从这里过 */
    var capsuleFirst = visRand() < 0.3, origin = giftOrigin(region, x), reach = giftReach(props);
    var gift = spawnGift(x, y, props, capsuleFirst, origin, reach);
    if (gift) return gift;
    /* 空间不足：先延迟（排队重试）；队列满即放弃这一件——不删除已有摆件与计数。 */
    if (giftQueue.length >= GIFT_QUEUE_CAP) { giftQueueStats.rejected++; return null; }
    giftQueue.push({ qid: ++giftIntentSeq, x: x, y: y, props: props, origin: origin, capsuleFirst: capsuleFirst, reach: reach, gen: geometryGen, expiresAt: activeClock + GIFT_QUEUE_TTL });
    return null;
  }
  /* 一份意图现在的落点 x：几何没变就用原值；同一面改过尺寸（同 id 同代）按面内归一位置重算；来源面换代或不在了返回 null。 */
  function intentX(entry) {
    var o = entry.origin, idx = -1, i, r;
    for (i = 0; i < piles.length; i++) if (surfaceIds[i] === o.id && surfaceEpochs[i] === o.epoch) { idx = i; break; }
    if (idx < 0 || giftPane(idx) !== o.paneKey) return null;
    if (entry.gen === geometryGen) return entry.x;
    r = ranges[idx];
    return r.x1 > r.x0 ? r.x0 + o.u * (r.x1 - r.x0) : entry.x;
  }
  function drainGiftQueue() {
    var n = giftQueue.length, w = 0, i, entry, x;
    /* 1. 过期清理（原地压缩）：到期的意图不得再生成。 */
    for (i = 0; i < n; i++) {
      entry = giftQueue[i];
      if (entry.expiresAt <= activeClock) { giftQueueStats.expired++; continue; }
      giftQueue[w++] = entry;
    }
    giftQueue.length = w;
    /* 2. 重试：从队首取，最多 GIFT_RETRY_PER_ROUND 次；失败的排到队尾（轮转），同一轮不会重复同一件。 */
    var tries = Math.min(GIFT_RETRY_PER_ROUND, giftQueue.length);
    for (i = 0; i < tries; i++) {
      entry = giftQueue.shift();
      x = intentX(entry);
      if (x === null) { giftQueueStats.dropped++; continue; }
      giftQueueStats.retried++;
      entry.attempts = (entry.attempts || 0) + 1;
      if (spawnGift(x, entry.y, entry.props, entry.capsuleFirst, entry.origin, entry.reach)) {
        gifts[gifts.length - 1].qid = entry.qid;
        giftQueueStats.spawned++;
        continue;
      }
      giftQueue.push(entry);
    }
  }
  /* SnowTale Cfg.targetFlakes ranges 40..950; the old hard cap of 340 silently disabled the
   * upper half of the density slider. Budget is now density-driven (busy mode still divides). */
  var scopeLimit = 950, windowLimit = 340, regionLimit = 950;
  var ledges = opts.surfaces.map(function (surface) { return surface.kind === "ledge"; });
  function isCapsuleRegion(i) { return surfaceRoles[i] === "capsule"; }
  /* ledgeSnow＝檐口（ZCode 的输入卡片顶沿，即「Dock 积雪」设置）；dockSnow＝檐口以外的地面面（本窗口
   * 安全区域，即「窗口积雪」设置）。两个变量名沿袭 SnowTale 源码，对应关系见 15-snow-pack 的映射。 */
  var ledgeSnow = opts.ledgeSnow !== false, dockSnow = opts.dockSnow !== false, cornerSnow = opts.cornerSnow !== false, landedFlakes = 0;
  /* 3.0 参数原位更改：三个「哪里积雪」开关原先只在构造时读一次——改设置只能整场景重建（积雪／伙伴／铲车进度全清）。
   * 现在可在活着的模拟上直接切换：关掉只是不再往那类面积新雪，已有的雪照常留在场上（不销毁状态）。 */
  function setSnowToggles(next) {
    if (!next || typeof next !== "object") return false;
    ledgeSnow = next.ledgeSnow !== false;
    dockSnow = next.dockSnow !== false;
    cornerSnow = next.cornerSnow !== false;
    return true;
  }
  var snowViewport = opts.snowViewport && [opts.snowViewport.x, opts.snowViewport.y, opts.snowViewport.width, opts.snowViewport.height].every(Number.isFinite) &&
    opts.snowViewport.width > 0 && opts.snowViewport.height > 0 ? { x: opts.snowViewport.x, y: opts.snowViewport.y, width: opts.snowViewport.width, height: opts.snowViewport.height } : null;
  syncDecor();
  /* SnowFX v2（CP2 S2b）：输入区／阅读区上方降密度。宿主把硬区（输入框、控件）与阅读区交给
   * setQuietZones；出生位置按区权重重新分布——同一次随机数 a 经加权 CDF 反函数映射，物理随机流的
   * 调用数不变；没有静区时不建表，出生位置与原来逐位相同。 */
  var ZU_SNOW_QUIET_WEIGHT = { hard: 0.3, reading: 0.45 };
  var quietZones = [], quietKey = "[]", spawnCdf = null;
  function rebuildSpawnTable() {
    spawnCdf = null;
    if (!quietZones.length || !snowViewport) return;
    var slots = 64, cdf = new Float64Array(slots), total = 0, i, k;
    for (i = 0; i < slots; i++) {
      var cx = snowViewport.x + (i + 0.5) / slots * snowViewport.width, weight = 1;
      for (k = 0; k < quietZones.length; k++) if (cx >= quietZones[k].x && cx <= quietZones[k].x + quietZones[k].width) weight = Math.min(weight, ZU_SNOW_QUIET_WEIGHT[quietZones[k].kind]);
      total += weight; cdf[i] = total;
    }
    for (i = 0; i < slots; i++) cdf[i] /= total;
    spawnCdf = cdf;
  }
  function sampleWeighted(u) {
    var cdf = spawnCdf, lo = 0, hi = cdf.length - 1;
    if (!(u > 0)) return 0;
    if (u >= 1) return 1 - 1e-9;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    var prev = lo > 0 ? cdf[lo - 1] : 0;
    return (lo + (u - prev) / Math.max(1e-12, cdf[lo] - prev)) / cdf.length;
  }
  function setQuietZones(list) {
    if (!Array.isArray(list)) return false;
    var next = [], i, z;
    for (i = 0; i < list.length && next.length < 160; i++) {
      z = list[i];
      if (!z || !Number.isFinite(z.x) || !Number.isFinite(z.width) || !(z.width > 0)) continue;
      next.push({ x: z.x, width: z.width, kind: z.kind === "hard" ? "hard" : "reading" });
    }
    var key = JSON.stringify(next);
    if (key !== quietKey) { quietKey = key; quietZones = next; rebuildSpawnTable(); }
    return true;
  }
  /* Dedicated visual PRNG strictly decoupled from physical `opts.rng`: tuning variants
   * or tumble phase never shifts physical spawn positions or landing trajectories. */
  var visSeed = 20261214;
  function visRand() { visSeed = (Math.imul(visSeed, 1664525) + 1013904223) >>> 0; return visSeed / 4294967296; }
  function metric(name) {
    if (!preview && typeof opts.onMetric === "function") { try { opts.onMetric(name); } catch (error) { } }
  }
  function acceptsSnow(region) {
    if (!accumulationEnabled) return false;
    var allow = surfaceAllowed[region];
    if (allow && allow.snow === false) return false;
    return ledges[region] ? ledgeSnow : dockSnow;
  }
  /* Flakes + meteors currently on a region (the per-region ceiling check in spawn()); counted in place,
   * no filter arrays. */
  function regionLoad(region) {
    var n = 0, i;
    for (i = 0; i < flakes.length; i++) if (flakes[i].region === region) n++;
    for (i = 0; i < meteors.length; i++) if (meteors[i].region === region) n++;
    return n;
  }
  function spawn(flake) {
    if (!flake || flakes.length + meteors.length >= windowLimit || !Number.isInteger(flake.region) || flake.region < 0 || flake.region >= piles.length ||
        !Number.isInteger(flake.layer) || flake.layer < 0 || flake.layer > 2 ||
        !Number.isFinite(flake.x) || !Number.isFinite(flake.y) || flake.x < 0 || flake.x > width || flake.y < 0 || flake.y > height ||
        !Number.isFinite(flake.vx) || !Number.isFinite(flake.vy) || Math.abs(flake.vx) > 9000 || Math.abs(flake.vy) > 9000 ||
        (flake.radius !== undefined && (!Number.isFinite(flake.radius) || flake.radius <= 0 || flake.radius > 10)) ||
        !Number.isFinite(flake.mass) || flake.mass <= 0 || (flake.automatic === true && !automatic) || input + flake.mass > Number.MAX_SAFE_INTEGER || input + flake.mass === input ||
        regionLoad(flake.region) >= regionLimit) return false;
    feed(flake.mass, "flake-spawn");
    flakes.push({ x: flake.x, y: flake.y, vx: flake.vx, vy: flake.vy, mass: flake.mass, layer: flake.layer, region: flake.region,
      radius: flake.radius || 1, sparkle: flake.sparkle === true,
      visualRadius: flake.visualRadius || (flake.radius || 1) * 2.2 * (flake.sparkle ? 1.95 : 1.25),
      rotation: Number.isFinite(flake.rotation) ? flake.rotation : (flake.sparkle ? (random() || 0) * 1.05 : 0),
      phase: Number.isFinite(flake.phase) ? flake.phase : (random() || 0) * 6.28,
      swayAmp: Number.isFinite(flake.swayAmp) ? flake.swayAmp : 0,
      swayFreq: Number.isFinite(flake.swayFreq) ? flake.swayFreq : 1,
      windFactor: Number.isFinite(flake.windFactor) ? flake.windFactor : 1,
      targetVy: Number.isFinite(flake.targetVy) ? flake.targetVy : flake.vy,
      tau: Number.isFinite(flake.tau) ? flake.tau : 0.45,
      vKind: flake.vKind || (flake.sparkle ? "crys" : flake.layer === 0 ? "soft" : "floc"),
      variant: Number.isInteger(flake.variant) ? flake.variant : 0,
      diameter: Number.isFinite(flake.diameter) ? flake.diameter : (flake.radius || 1) * 1.2,
      tumblePhase: Number.isFinite(flake.tumblePhase) ? flake.tumblePhase : 0,
      tumbleSpeed: Number.isFinite(flake.tumbleSpeed) ? flake.tumbleSpeed : 0,
      tumbleQ: Number.isFinite(flake.tumbleQ) ? flake.tumbleQ : 0.6,
      rotSpeed: Number.isFinite(flake.rotSpeed) ? flake.rotSpeed : 0,
      alphaBase: Number.isFinite(flake.alphaBase) ? flake.alphaBase : 0.6,
      automatic: flake.automatic === true, baseVx: flake.automatic === true ? flake.vx : 0 });
    return true;
  }
  function configure(settings) {
    /* SnowTale Cfg: targetFlakes 40..950 (legacy enum values migrate 40/170/340). */
    var legacyDensity = { low: 40, medium: 170, high: 340 };
    var densityValue = typeof settings.density === "number" ? settings.density : legacyDensity[settings.density];
    if (!settings || !Number.isFinite(densityValue) || densityValue < 40 || densityValue > 950 ||
        !Number.isFinite(settings.flakeSize) || settings.flakeSize < 0.55 || settings.flakeSize > 1.65 ||
        !Number.isFinite(settings.wind) || settings.wind < -1 || settings.wind > 1 || typeof settings.busy !== "boolean" ||
        typeof opts.rng !== "function") return false;
    var divisor = settings.busy ? 3 : 1;
    windowLimit = Math.floor(scopeLimit / divisor); regionLimit = Math.floor(scopeLimit / divisor);
    var target = Math.min(windowLimit, Math.floor(densityValue / divisor));
    /* SnowTale Cfg.fallSpeed = 1.15 + 1.95 * intensityFraction (1.15 at 40 flakes .. 3.10 at 950).
     * Every flake's target fall speed is scaled by this factor, and existing flakes are rescaled
     * when the user changes density (SnowTale rescaleFlakeSpeeds). */
    var intensity = Math.max(0, Math.min(1, (densityValue - 40) / 910));
    var nextFallSpeed = 1.15 + intensity * 1.95;
    if (automatic) {
      var rescale = nextFallSpeed / (automatic.fallSpeed || 1);
      if (rescale !== 1) flakes.forEach(function (flake) {
        if (Number.isFinite(flake.targetVy)) flake.targetVy *= rescale;
      });
    }
    quotas = ranges.map(function () { return 0; });
    for (var n = 0; n < target; n++) {
      var best = -1, score = -1;
      for (var r = 0; r < ranges.length; r++) {
        var length = Math.max(0, ranges[r].x1 - ranges[r].x0);
        var area = length * Math.max(0, ranges[r].bottom - ranges[r].top);
        var value = area / (quotas[r] + 1);
        if (area > 0 && quotas[r] < regionLimit && value > score) { best = r; score = value; }
      }
      if (best < 0) break;
      quotas[best]++;
    }
    automatic = { density: densityValue, flakeSize: settings.flakeSize, wind: settings.wind, busy: settings.busy, fallSpeed: nextFallSpeed };
    /* W4：手动值快照（情景模式作为用户偏移的零点锚；legacy 恢复时它们就是目标——值不被情景改写）。 */
    manualSettings = { density: densityValue, flakeSize: settings.flakeSize, wind: settings.wind, busy: settings.busy };
    if (settings.busy) {
      sleighClock = 0;
      if (sleigh && sleigh.kind === "auto") sleigh = null;
      eventQueue = eventQueue.filter(function (event) { return event.type !== "sleigh" || event.kind !== "auto"; });
      meteors = []; meteorClock = 0;
    }
    var counts = quotas.map(function () { return 0; });
    for (var i = flakes.length - 1; i >= 0; i--) {
      var region = flakes[i].region;
      counts[region]++;
      if (counts[region] > quotas[region]) { retire(flakes[i].mass, "flake-quota"); flakes.splice(i, 1); }
    }
    return true;
  }
  /* 渲染档位（自适应质量阶梯）：只关视觉粒子出生，返回是否发生变化。 */
  function setRenderTier(level) {
    if (!Number.isFinite(level)) return false;
    var next = Math.max(0, Math.min(3, Math.round(level)));
    if (next === renderTier) return false;
    renderTier = next;
    return true;
  }
  /* Quality-tier particle ceiling (R04): shrinks only the budget, never the user's density /
   * flakeSize / wind settings. Restoring the tier lifts the ceiling back. */
  function setQualityBudget(particles) {
    if (!Number.isFinite(particles) || particles < 40 || particles > 950) return false;
    var divisor = automatic && automatic.busy ? 3 : 1;
    scopeLimit = Math.round(particles);
    windowLimit = Math.floor(scopeLimit / divisor); regionLimit = windowLimit;
    if (automatic) configure({ density: automatic.density, flakeSize: automatic.flakeSize, wind: automatic.wind, busy: automatic.busy });
    return true;
  }
  /* SnowFX 5.2 R2 模块（雪檐／雪崩／铲车卸雪整形／雪粉）的私有随机流：固定种子、与模拟主随机流（random）互不相干——
   * 主流的序列一点不移，固定种子的既有回归逐位不变；R2 自己的行为照样同种子可复现。 */
  var r2Seed = 0x5A17C0DE;
  function r2Random() {
    r2Seed = (r2Seed + 0x6D2B79F5) | 0;
    var t = Math.imul(r2Seed ^ (r2Seed >>> 15), 1 | r2Seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /* ── RaxBox 2.1 · W4（04-WORLD；IF §7）：天气与伙伴的独立随机流 ──
   * 随机流按用途隔离：主流 random（opts.rng）、视觉 visRand、雪形 r2Random 序列一点不移，固定种子回归
   * 逐位不变；天气（情景轮换／过渡时长）与伙伴（物种脚本选择／打盹错峰）各自吃自己的 xorshift 流，
   * 种子由 opts.weatherSeed／opts.buddySeed 注入（缺省 20261229，与固定常数异或分桶），同种子可复现。 */
  var wxSeed = (Math.imul((opts.weatherSeed >>> 0) || 20261229, 0x9E3779B1) ^ 0x57EA7C0D) | 0;
  function wxRandom() {
    wxSeed = (wxSeed + 0x6D2B79F5) | 0;
    var t = Math.imul(wxSeed ^ (wxSeed >>> 15), 1 | wxSeed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  var bdSeed = (Math.imul((opts.buddySeed >>> 0) || 20261229, 0x85EBCA6B) ^ 0x0B0DD1E5) | 0;
  function bdRandom() {
    bdSeed = (bdSeed + 0x6D2B79F5) | 0;
    var t = Math.imul(bdSeed ^ (bdSeed >>> 15), 1 | bdSeed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /* 天气情景控制层（34 分片）：legacy＝完全手动（目标全零、 emission/wind 管线走既有路径）；
   * 其它情景只改运行时目标，手动值保留在 manualSettings 里可恢复（setScene("legacy") 即回）。
   * summaryGate 是 weatherSummary（IF-v2 §I）的迟滞门；linkBus 未挂发送器时 report 是零操作。 */
  var wxCtl = typeof zuWeatherSceneController === "function" ? zuWeatherSceneController({ rand: wxRandom }) : null;
  var wxGate = typeof zuWeatherSummaryGate === "function" ? zuWeatherSummaryGate() : null;
  var WX_OFF = { active: false, mode: "legacy", scene: "legacy", settled: true, fx: 1, flakes: 0, wind: 0,
    aurora: false, holiday: false, melt: false, bursts: false };
  var wxTargets = WX_OFF, wxSceneKey = "legacy", buddyAutonomy = "legacy", snowDetail = "legacy";
  var sceneQuotaScale = 1;   /* emit() 每步读取：情景模式下按目标/配额比例缩放分区配额（legacy 恒 1） */
  /* 手动值快照（configure 写入）：情景模式下作为「用户偏移」叠加（相对缺省值零点），legacy 时它们就是目标。 */
  var manualSettings = { density: 950, flakeSize: 1.65, wind: 0.7, busy: false };
  function applyWeatherKeys(wx) {
    if (!wxCtl || !wx) return;
    if (wxSceneKey !== wx.scene) { wxSceneKey = wx.scene; wxCtl.setScene(wx.scene); }
    buddyAutonomy = wx.autonomy || "legacy";
    snowDetail = wx.detail || "legacy";
  }
  /* 意图引擎（35 分片）＋物种脚本（36 分片）：两片齐备才启用；autonomy=legacy 时物理层一行守卫跳过。
   * onDrop：引擎每次放弃意图时回调——物理层在这里归还被携带的目标（小精灵掉落礼物还原）。 */
  var bdEng = typeof zuBuddyIntentEngine === "function" ? zuBuddyIntentEngine({ rand: bdRandom,
    onDrop: function (b) { if (b.intentCarry) { b.intentCarry.carried = false; b.intentCarry = null; } } }) : null;
  var bdActive = function () { return bdEng !== null && buddyAutonomy !== "legacy" && typeof zuSpeciesPropose === "function"; };
  function random() {
    try { var value = opts.rng(); return Number.isFinite(value) && value >= 0 && value < 1 ? value : null; }
    catch (e) { return null; }
  }
  function createBall(region, x) {
    if (!snowballsEnabled || !Number.isInteger(region) || region < 0 || region >= piles.length || balls.length >= 20 || !Number.isFinite(x) ||
        x < ranges[region].x0 || x > ranges[region].x1 || x < 0 || x > width) return null;
    var baseY = piles[region].topAt(x), initialMass = Math.PI * 9 * 0.7;
    if (baseY === null || baseY < 3 || baseY > height || input + initialMass > Number.MAX_SAFE_INTEGER || input + initialMass === input) return null;
    feed(initialMass, "ball-create");
    var ball = { id: ++nextBallId, region: region, x: x, y: baseY - 3 + 1.5, vx: 0, vy: 0, grounded: true, supportId: null, stableSteps: 0, mass: initialMass };
    balls.push(ball);
    return ball.id;
  }
  function launchSnowball(x, feet, speed) {
    if (preview || !snowballsEnabled || ![x, feet, speed].every(Number.isFinite)) return false;
    for (var i = 0; i < ranges.length; i++) {
      var lane = ranges[i];
      if (!ledges[i] || x < lane.x0 + 4 || x > lane.x1 - 4 || Math.abs(piles[i].floorAt(x) - feet) > 12 || piles[i].topAt(x) - lane.top < 32) continue;
      var id = createBall(i, x);
      return id !== null && throwBall(id, Math.sign(speed || 1) * Math.max(90, Math.min(360, Math.abs(speed))), -Math.min(260, Math.sqrt(1500 * (piles[i].topAt(x) - lane.top - 6))));
    }
    return false;
  }
  /* SnowTale cannon ballistics: solve the ballistic arc from the muzzle to a
    * chosen target, then spawn a ball with that velocity. Independent of the
    * slingshot ledge rule so a cannon can fire from any legal surface.
    * F3 有界：冷却 0.9s（cannonClock，fixedStep 递减、sceneActionLimits 只读）＋并发上限仍由
    * createBall 的 20 球池承担。伙伴大炮走 createBall（fireBuddyCannon 自带 14–24s 冷却），不经这里。 */
  function cannonFire(x, feet, target) {
    if (preview || !snowballsEnabled || ![x, feet, target.x, target.y].every(Number.isFinite)) return false;
    if (cannonClock > 0) return false;
    var region = -1;
    for (var i = 0; i < ranges.length; i++) if (x >= ranges[i].x0 && x <= ranges[i].x1) { region = i; break; }
    if (region < 0) return false;
    var dx = target.x - x, dy = target.y - feet;
    var flight = Math.max(0.55, Math.min(0.95, Math.abs(dx) / 480 + 0.28));
    var id = createBall(region, x);
    if (id === null) return false;
    var ball = balls.find(function (item) { return item.id === id; });
    if (!ball) return false;
    var targetMass = Math.PI * 10.5 * 10.5 * 0.7;
    feed(targetMass - ball.mass, "cannon-topup");
    ball.y = feet - 3; ball.shot = true; ball.mass = targetMass;
    var vx = dx / flight, vy = (dy + 0.5 * 900 * flight * flight) / flight;
    var fired = throwBall(id, Math.max(-900, Math.min(900, vx)), Math.max(-900, Math.min(900, -vy)));
    if (fired) cannonClock = 0.9;
    return fired;
  }
  function rollSnow(region, from, x, y, id) {
    var lane = ranges[region];
    if (!lane || !snowballsEnabled || !acceptsSnow(region) || ![from, x, y].every(Number.isFinite) ||
        Math.min(from, x) < lane.x0 || Math.max(from, x) > lane.x1 || y < lane.top || y > lane.bottom) return null;
    var pile = piles[region], top = pile.topAt(x);
    if (!pile.sameShelf(from, x) || top === null || y < top - 4 || y >= pile.floorAt(x) || (top >= pile.floorAt(x) && !id)) return null;
    /* SnowTale updateRolling reuses an existing ball on the same surface when
     * the pointer is within r+10 of it, instead of always creating a new one. */
    if (!id) {
      var reusable = balls.filter(function (ball) {
        return ball.grounded && ball.region === region && ball.supportId === null &&
          piles[region].sameShelf(ball.x, x) && Math.abs(ball.x - x) < Math.sqrt(ball.mass / (Math.PI * 0.7)) + 10;
      })[0];
      if (reusable) id = reusable.id;
    }
    if (!id) {
      /* SnowTale: new ball only when the column is taller than 1.5 and the
       * pointer actually moved; start radius is 3 and it sinks 1.5 into snow. */
      if (balls.length >= 20 || Math.abs(x - from) <= 0.2 || pile.topAt(x) === null || pile.floorAt(x) - pile.topAt(x) <= 1.5) return null;
      var available = pile.extract(Math.min(from, x), Math.max(from, x), Math.min(0.6, 0.6 * Math.abs(x - from) / 4.8), Math.PI * 0.7 * 28 * 28);
      if (!(available > 0)) return null;
      var startRadius = 3, startMass = Math.PI * startRadius * startRadius * 0.7;
      if (available < startMass) { retire(available, "roll-short"); occupancyDirty = true; return null; }
      balls.push({ id: ++nextBallId, region: region, x: x, y: pile.topAt(x) + startRadius - 1.5, vx: 0, vy: 0,
        grounded: true, supportId: null, stableSteps: 0, mass: startMass, rotation: 0 });
      retire(available - startMass, "roll-overflow");
      occupancyDirty = true;
      return nextBallId;
    }
    return moveBall(id, x) ? id : null;
  }
  function sweepBall(id, left, right) {
    var ball = balls.find(function (item) { return item.id === id; });
    if (!ball || !ball.grounded || !Number.isFinite(left) || !Number.isFinite(right) || right < left) return null;
    left = Math.max(left, ranges[ball.region].x0);
    right = Math.min(right, ranges[ball.region].x1);
    if (right <= left) return 0;
    /* SnowTale: area = pi*r^2 + collected*colW*0.8, r capped at 28.
     * colW = 3; the 0.7 density factor is our mass-to-area conversion and is
     * kept so the ledger stays balanced. */
    var maxRadius = 28;
    var capacity = Math.max(0, Math.PI * maxRadius * maxRadius * 0.7 - ball.mass);
    if (capacity <= 1e-9) return 0;
    /* SnowTale frac = min(0.6, 0.6*|moved|/(1.6*r)); we mirror it as a
     * per-call fraction so a slow hover gathers less than a fast sweep. */
    var moved = Math.abs(right - left), frac = Math.min(0.6, 0.6 * moved / (1.6 * Math.max(1, Math.sqrt(ball.mass / (Math.PI * 0.7)))));
    var gained = piles[ball.region].extract(left, right, Math.max(0.05, frac), capacity);
    if (gained === null) return null;
    ball.mass += gained;
    ball.rotation = (ball.rotation || 0) - (right >= left ? 1 : -1) * moved / Math.max(1, Math.sqrt(ball.mass / (Math.PI * 0.7)));
    if (gained > 0) occupancyDirty = true;
    if (gained > 0) ball.stableSteps = 0;
    if (ball.grounded) ball.y = piles[ball.region].topAt(ball.x) - Math.sqrt(ball.mass / (Math.PI * 0.7)) + 1.5;
    return gained;
  }
  /* Living Snow World（goal 8.5）：挖雪／推雪——沿拖动段挖起表层雪，向前方与两侧转移成低矮雪垄
   * （质量守恒；容量接不住的走 deposit 内部 capLoss 记账）。由输入层按住拖动时按段调用；
   * 返回本段挖起的质量（0＝这段没有雪可挖）。 */
  function digSnow(region, fromX, toX) {
    if (preview || !Number.isInteger(region) || region < 0 || region >= piles.length ||
        !Number.isFinite(fromX) || !Number.isFinite(toX) || fromX === toX) return 0;
    var range = ranges[region];
    var lo = Math.max(range.x0 + 1, Math.min(fromX, toX)), hi = Math.min(range.x1 - 1, Math.max(fromX, toX));
    if (hi <= lo) return 0;
    var dug = piles[region].extract(lo, hi, 0.4);
    if (!(dug > 0)) return 0;
    var dir = toX > fromX ? 1 : -1;
    var frontX = Math.max(range.x0 + 1, Math.min(range.x1 - 1, (dir > 0 ? hi : lo) + dir * 7));
    var sideL = Math.max(range.x0 + 1, lo - 9), sideR = Math.min(range.x1 - 1, hi + 9);
    piles[region].deposit(frontX, dug * 0.34, false);
    piles[region].deposit(sideL, dug * 0.33, false);
    piles[region].deposit(sideR, dug * 0.33, false);
    occupancyDirty = true;
    return dug;
  }
  /* SnowFX 5.2 · 鼠标扫风侵蚀（第十二节 A）：按横向扫过速度分档，质量守恒——带走的质量一部分堆到下风侧
   * （同面内 deposit；下风侧落不出面范围的记 retired＝明确允许逸出），一部分扬成雪粉（视觉粒子，质量记 retired）。
   *   中速（600–1800px/s）：浅沟——取表层 3%，七成堆到下风侧 11px；慢速（<600）不挖，只由 pointerPulse 扬粉。
   *   快速（>1800）：侵蚀——取表层 6–12%（随速度），半宽 12–20，一半下风侧 18px 堆积、一半扬成 3–6 粒雪粉。
   * 松散新雪（ρ≈1）比压实雪更容易带走（按密度折减取雪比例）；只在雪深 >2px 的列生效；被挖陡的坡交给
   * relax 的安息角判定（小范围滑落、重新稳定）。由输入层 windSample 调用（80ms 节拍天然限频）。
   * 返回 null（没挖）或 { gone, drifted, blown }。 */
  function windScour(region, x, vx, speed) {
    if (preview || !Number.isInteger(region) || region < 0 || region >= piles.length || !Number.isFinite(x) || !Number.isFinite(speed) || speed < 600) return null;
    var pile = piles[region], range = ranges[region];
    var top = pile.topAt(x), floor = pile.floorAt(x);
    if (top === null || !(floor - top > 2)) return null;   /* 薄雪不挖 */
    var fast = speed > 1800, dir = vx >= 0 ? 1 : -1;
    var half = fast ? Math.min(20, 12 + (speed - 1800) / 150) : Math.min(14, 8 + (speed - 600) / 150);
    var loose = 1 - 0.6 * Math.min(1, Math.max(0, (pile.densityAt(x) - 1) / 1.2));
    var fraction = (fast ? 0.06 + 0.06 * Math.min(1, (speed - 1800) / 1200) : 0.03) * loose;
    var lo = Math.max(range.x0 + 1, x - half), hi = Math.min(range.x1 - 1, x + half);
    if (hi <= lo) return null;
    var gone = pile.extract(lo, hi, fraction);
    if (!(gone > 0)) return null;
    occupancyDirty = true;
    /* 堆到沟外的下风侧：落点离沟心至少半宽＋一个落雪核半径（≈8.4px），否则「堆到下风侧」的雪又落回自己刚挖的沟里
     * （第二轮审查：中速 ≥1200、快速 ≥2700 时被自己回填）。 */
    var share = fast ? 0.5 : 0.7, driftX = x + dir * (half + 9), drifted = 0, blown = gone;
    if (driftX > range.x0 && driftX < range.x1 && pile.deposit(driftX, gone * share, false)) { drifted = gone * share; blown = gone - drifted; }
    if (blown > 0) retire(blown, "wind-blown");
    var grains = fast ? 3 + Math.min(3, Math.floor((speed - 1800) / 400)) : 1;
    for (var g = 0; g < grains; g++) {
      var pw = pushClump(x + rand(-half, half), top - 2 - rand(0, 3), dir * (Math.min(320, speed * 0.18) + rand(-40, 40)), -(rand(60, 120)), rand(1.4, 2.6), rand(0.5, 0.9), 0.35);
      if (pw) pw.pw = 1;
    }
    return { gone: gone, drifted: drifted, blown: blown };
  }
  /* SnowFX 5.2 · 点击松雪产生小坑（第十二节 B）：按下没拖动、600ms 内松手——坑里 25% 的雪（半径 7px）堆到两侧
   * 沟沿外（离坑心 16px＝坑半径＋落雪核半径，不回填自己刚挖的坑），质量守恒（侧点落不出面范围的记 retired）。
   * 雪深 >2px 才挖；连续点击同处逐步加深。 */
  function pokeSnow(region, x) {
    if (preview || !Number.isInteger(region) || region < 0 || region >= piles.length || !Number.isFinite(x)) return false;
    var pile = piles[region], range = ranges[region];
    var top = pile.topAt(x), floor = pile.floorAt(x), r = 7;
    if (top === null || !(floor - top > 2)) return false;
    var lo = Math.max(range.x0 + 1, x - r), hi = Math.min(range.x1 - 1, x + r);
    if (hi <= lo) return false;
    var gone = pile.extract(lo, hi, 0.25);
    if (!(gone > 0)) return false;
    [x - r - 9, x + r + 9].forEach(function (dx) {
      if (dx > range.x0 && dx < range.x1) piles[region].deposit(dx, gone / 2, false); else retire(gone / 2, "scour-drift-off-surface");
    });
    occupancyDirty = true;
    for (var k = 0; k < 2; k++) { var pw = pushClump(x + rand(-5, 5), top - 2, rand(-60, 60), -(rand(70, 110)), rand(1.3, 2.2), rand(0.45, 0.7), 0.4); if (pw) pw.pw = 1; }
    return true;
  }
  /* 快速扫风受控侵蚀（goal 8.3，SnowFX 5.2 起由 windScour 取代——保留给旧调用方）：表层薄薄一层被风带走
   * （retired＝吹出场景，账本诚实记账）。返回带走的质量。 */
  function erodeSnow(region, x, halfWidth) {
    if (preview || !Number.isInteger(region) || region < 0 || region >= piles.length || !Number.isFinite(x)) return 0;
    var range = ranges[region], w = Math.max(3, Math.min(24, halfWidth || 10));
    var lo = Math.max(range.x0 + 1, x - w), hi = Math.min(range.x1 - 1, x + w);
    if (hi <= lo) return 0;
    var gone = piles[region].extract(lo, hi, 0.06);
    if (gone > 0) { retire(gone, "erode"); occupancyDirty = true; }
    return gone;
  }
  function moveBall(id, x, lift) {
    var ball = balls.find(function (item) { return item.id === id; });
    if (!ball || (!ball.grounded && !ball.held) || !Number.isFinite(x) || x < ranges[ball.region].x0 || x > ranges[ball.region].x1) return false;
    if (lift !== undefined && !Number.isFinite(lift)) return false;
    /* SnowTale push (SnowScene.swift:1046-1067): a grounded rolling ball shoves connected resting
     * balls along its travel direction. Contact need = x + dir*(r1+r2); the pushed ball rolls
     * (gathering snow) and is dropped off the ledge if it runs past the edge. */
    if (ball.grounded && !ball.held && Math.abs(x - ball.x) > 0.01 && piles[ball.region].sameShelf(ball.x, x)) {
      var dir = x > ball.x ? 1 : -1, moved = Math.abs(x - ball.x);
      var chain = balls.filter(function (other) {
        return other !== ball && other.grounded && !other.held && other.supportId === null && other.region === ball.region;
      }).sort(function (a, b) { return dir > 0 ? a.x - b.x : b.x - a.x; });
      /* SnowTale push: the pusher advances to x, then every contacted ball ahead is displaced to
       * pusher.x + dir*(r1+r2) (chain reaction), gathering snow as it rolls. A ball pushed past
       * the free edge is dropped with throwBall instead of being clamped onto the edge. */
      var pusherX = x, pusherR = radiusOf(ball);
      for (var ci = 0; ci < chain.length; ci++) {
        var other = chain[ci];
        if (balls.indexOf(other) < 0 || other.region !== ball.region) continue;
        if ((other.x - pusherX) * dir < 0) continue;
        var need = pusherX + dir * (pusherR + radiusOf(other));
        if ((need - other.x) * dir <= 0) { pusherX = other.x; pusherR = radiusOf(other); continue; }
        var range = ranges[ball.region];
        if (need < range.x0 || need > range.x1 || piles[ball.region].topAt(need) === null) {
          if (!throwBall(other.id, dir * 140, -25)) continue;
        } else {
          var otherFrom = other.x;
          other.x = need;
          other.y = piles[ball.region].topAt(need) - radiusOf(other) + 1.5;
          other.stableSteps = 0;
          sweepBall(other.id, Math.min(otherFrom, need), Math.max(otherFrom, need));
        }
        pusherX = other.x; pusherR = radiusOf(other);
      }
    }
    var top = piles[ball.region].topAt(x);
    var radius = Math.sqrt(ball.mass / (Math.PI * 0.7));
    if (top === null || top < radius || top > height) return false;
    var offset = Math.max(0, Math.min(lift || 0, top - ranges[ball.region].top - 2 * radius));
    if (!piles[ball.region].sameShelf(ball.x, x)) {
      var origin = piles[ball.region].floorAt(ball.x);
      var destination = piles[ball.region].floorAt(x);
      if (origin === destination || !(lift >= Math.max(1, origin - destination))) return false;
      offset = Math.max(0, Math.min(lift + destination - origin, top - ranges[ball.region].top - 2 * radius));
    } else if (!offset && ball.grounded && top >= 28) sweepBall(id, Math.min(ball.x, x), Math.max(ball.x, x));
    ball.held = offset > 0; ball.grounded = !ball.held;
    ball.x = x;
    ball.y = piles[ball.region].topAt(x) - Math.sqrt(ball.mass / (Math.PI * 0.7)) - offset;
    ball.stableSteps = 0;
    return true;
  }
  function radiusOf(ball) { return Math.sqrt(ball.mass / (Math.PI * 0.7)); }
  function releaseBall(id, cancel) {
    var ball = balls.find(function (item) { return item.id === id; });
    if (!ball || !ball.held) return;
    if (cancel && moveBall(id, ball.x, 0)) return;
    /* 挪位放下（没有甩）：落下途中不打倒别的摞——放下去的球从上方落到顶球上就是叠上去（雪景 1.2.5）。 */
    ball.held = false; ball.placed = true;
  }
  function throwBall(id, vx, vy, thrown) {
    var ball = balls.find(function (item) { return item.id === id; });
    if (!ball || !Number.isFinite(vx) || !Number.isFinite(vy)) return false;
    var speed = Math.hypot(vx, vy);
    if (!Number.isFinite(speed)) return false;
    var scale = speed > 900 ? 900 / speed : 1;
    var wasGrounded = ball.grounded;
    /* thrown＝用户拖着甩出去的球：落到任何雪面都砸散，抛出窗口顶也不算丢（会掉回来）；挪位松手的不带这个标记。 */
    if (thrown === true) ball.thrown = true;
    ball.held = false; ball.vx = vx * scale; ball.vy = vy * scale; ball.grounded = false; ball.supportId = null; ball.stableSteps = 0; ball.airborne = true; ball.fallStartY = ball.y;
    if (wasGrounded && speed > 0 && vy >= 0 && Math.abs(vx) > Math.abs(vy)) ball.y -= 2.5;
    /* 按在雪面上直接甩出去（抓起时球心还陷在雪里 1.5px）：先抬回雪面。否则下一步的落地扫掠看不到「从上方落到雪面」，
     * 贴着视口底的雪面（baseY＝height）上球会穿过雪堆掉出窗口，而不是就地砸散。 */
    if (!wasGrounded && thrown === true) {
      var restTop = piles[ball.region].topAt(ball.x), sunk = restTop === null ? -1 : ball.y + Math.sqrt(ball.mass / (Math.PI * 0.7)) - restTop;
      if (sunk > 0 && sunk <= 2) ball.y = restTop - Math.sqrt(ball.mass / (Math.PI * 0.7));
    }
    /* 不带速度松手（手柄松手、挪位）＝放下去的球：落下途中不打倒别的摞。带了速度就是扔。 */
    ball.placed = speed === 0;
    if (speed === 0) ball.airborne = false;
    return true;
  }
  function stackBall(upperId, lowerId) {
    var upper = balls.find(function (item) { return item.id === upperId; });
    var lower = balls.find(function (item) { return item.id === lowerId; });
    /* 一摞可以接多长（雪景 1.2.5 用户要求「可以无限叠加」）：不再要求「下面那个球上面没压着球」，落在顶球上就接成第 N 个。
     * 仍然一个球只托一个；upper 自己得是自由的（没托着球、没搭在别的球上）——这也挡住了「把一摞垫到它自己的顶球上」：那种时候 upper 正托着这摞的下一个。 */
    if (!snowballsEnabled || !snowmenEnabled || !upper || !lower || upper === lower || !upper.grounded || upper.held || lower.held ||
        !anchored(lower) || upper.region !== lower.region || !piles[upper.region].sameShelf(upper.x, lower.x) ||
        upper.supportId !== null || rider(lower) || rider(upper)) return false;
    var upperRadius = Math.sqrt(upper.mass / (Math.PI * 0.7)), lowerRadius = Math.sqrt(lower.mass / (Math.PI * 0.7));
    /* SnowTale stackTarget: dx < c.r*0.9 + b.r*0.3 and dy in (0, c.r+b.r+30).
     * There is no "must be smaller" rule; any three stacked balls become a
     * snowman. The upper ball sinks 18% into the lower one. */
    /* The upper ball sits above the lower one, so its y is smaller. SnowTale
     * measures the positive gap between the two centres. */
    var gap = upper.y < lower.y ? lower.y - upper.y : upper.y - lower.y;
    if (Math.abs(upper.x - lower.x) > lowerRadius * 0.9 + upperRadius * 0.3 || gap <= 0 ||
        gap > lowerRadius + upperRadius + 30) return false;
    upper.x = lower.x; upper.y = lower.y - lowerRadius - upperRadius * 0.82;
    upper.vx = 0; upper.vy = 0; upper.grounded = false; upper.supportId = lower.id; upper.stableSteps = 0; upper.placed = false;
    return true;
  }
  var pendingStack = null;
  function requestSnowman(region, anchorId) {
    if (!snowballsEnabled || !snowmenEnabled || pendingStack || snowmen.length >= 4 || !ranges[region]) return false;
    var anchor = anchorId === undefined ? null : balls.find(function (ball) { return ball.id === anchorId && ball.region === region && ball.grounded; });
    if (anchorId !== undefined && !anchor) return false;
    var available = balls.filter(function (ball) {
      return ball.grounded && ball.region === region && (!anchor || piles[region].sameShelf(ball.x, anchor.x)) &&
        !balls.some(function (other) { return other.supportId === ball.id; });
    }).sort(function (left, right) { return right.mass - left.mass; });
    if (available.length < 3) return false;
    var bottom, middle, top;
    for (var index = 0; index < available.length && !middle; index++) {
      bottom = available[index];
      var group = available.filter(function (ball) { return piles[region].sameShelf(ball.x, bottom.x); });
      var rest = group.filter(function (ball) { return ball !== bottom; });
      if (rest.length < 2) continue;
      middle = rest[0]; top = rest[1];
    }
    if (!middle) return false;
    var heightNeeded = [bottom, middle, top].reduce(function (sum, ball) { return sum + 2 * Math.sqrt(ball.mass / (Math.PI * 0.7)); }, 0);
    if (piles[region].topAt(bottom.x) - heightNeeded < ranges[region].top) return false;
    var oldMiddle = middle.x, oldTop = top.x;
    middle.x = bottom.x; top.x = bottom.x;
    if (!stackBall(middle.id, bottom.id) || !stackBall(top.id, middle.id)) {
      middle.x = oldMiddle; top.x = oldTop; middle.supportId = null; middle.grounded = true;
      middle.y = piles[region].topAt(oldMiddle) - Math.sqrt(middle.mass / (Math.PI * 0.7));
      return false;
    }
    pendingStack = { bottom: bottom, middle: middle, top: top };
    return true;
  }
  function combineSnowman(bottomId, middleId, topId) {
    if (!snowmenEnabled || snowmen.length >= 4 || new Set([bottomId, middleId, topId]).size !== 3) return null;
    var bottom = balls.find(function (item) { return item.id === bottomId; });
    var middle = balls.find(function (item) { return item.id === middleId; });
    var top = balls.find(function (item) { return item.id === topId; });
    if (!bottom || !middle || !top || !bottom.grounded || middle.supportId !== bottom.id || top.supportId !== middle.id ||
        bottom.region !== middle.region || middle.region !== top.region || !anchored(middle) || !anchored(top) ||
        bottom.stableSteps < 12 || middle.stableSteps < 12 || top.stableSteps < 12 ||
        !(bottom.mass > middle.mass && middle.mass > top.mass)) return null;
    var br = Math.sqrt(bottom.mass / (Math.PI * 0.7)), mr = Math.sqrt(middle.mass / (Math.PI * 0.7)), tr = Math.sqrt(top.mass / (Math.PI * 0.7));
    if (Math.abs(bottom.x - middle.x) > 0.000001 || Math.abs(middle.x - top.x) > 0.000001 ||
        Math.abs(middle.y - (bottom.y - br - mr)) > 0.000001 || Math.abs(top.y - (middle.y - mr - tr)) > 0.000001 ||
        Math.hypot(bottom.vx, bottom.vy) > 1 || Math.hypot(middle.vx, middle.vy) > 1 || Math.hypot(top.vx, top.vy) > 1) return null;
    var snowman = { id: ++nextSnowmanId, region: bottom.region, x: bottom.x, bottomY: bottom.y,
      masses: [bottom.mass, middle.mass, top.mass], mass: bottom.mass + middle.mass + top.mass,
      falling: false, vy: 0, fallStartY: bottom.y, user: true };
    balls = balls.filter(function (item) { return item.id !== bottomId && item.id !== middleId && item.id !== topId; });
    snowmen.push(snowman); if (!preview) { snowmenCreated++; metric("snowmenBuilt"); }
    /* 三球滚成的雪人是用户摆件：永远有位、不占自动预算。 */
    decor.put({ id: "snowman." + snowman.id, kind: "snowman", region: snowman.region, x: snowman.x, half: br, auto: false });
    return snowman.id;
  }
  function clearSnowman(id) {
    var index = snowmen.findIndex(function (item) { return item.id === id; });
    if (index < 0) return false;
    var man = snowmen[index];
    if (!acceptsSnow(man.region) || !piles[man.region].deposit(man.x, man.mass)) retire(man.mass, "snowman-landing-rejected");
    occupancyDirty = true;
    snowmen.splice(index, 1);
    return true;
  }
  function setSnowmenEnabled(enabled) {
    if (typeof enabled !== "boolean") return false;
    snowmenEnabled = enabled;
    if (!enabled) {
      pendingStack = null;
      balls.forEach(function (ball) { if (ball.supportId !== null) { ball.supportId = null; ball.stableSteps = 0; } });
      snowmen.forEach(function (item) { retire(item.mass, "snowmen-cleared"); }); snowmen = [];
    }
    return true;
  }
  function configurePlow(config) {
    if (!config || typeof config.autoClear !== "boolean" || [1, 3, 5, 10].indexOf(config.intervalMin) < 0 ||
        !Number.isFinite(config.speed) || config.speed < 0.5 || config.speed > 2.2 ||
        ["classic", "christmas", "gingerbread", "ice"].indexOf(config.style) < 0) return false;
    var styleChanged = plowConfig.initialized === true && plowConfig.style !== config.style;
    plowConfig = { autoClear: config.autoClear, intervalMin: config.intervalMin, speed: config.speed, style: config.style };
    plowConfig.initialized = true;
    plowClock = 0; occupancyDirty = true;
    /* SnowFX 5.2：关自动清理时在途的自动铲车先结算——斗里的雪与 patch 质量回铺后再离场（此前直接置空，
     * 这部分质量从账本的 active 桶凭空消失）。 */
    if (!config.autoClear && plow && plow.kind === "auto") { settlePlowMass(); plow = null; plowClock = 0; }
    if (!config.autoClear) plowChain = [];
    if (!config.autoClear) eventQueue = eventQueue.filter(function (event) { return event.type !== "plow" || event.kind !== "auto"; });
    if (plow) { plow.speed = config.speed; plow.style = config.style; }
    /* SnowTale previewPlowStyle (Festive.swift:926-961): changing the paint job with no plow on
     * the road immediately sends one out so the user sees the new livery. */
    else if (styleChanged && !preview) {
      var previewRegion = -1;
      for (var pr = 0; pr < ranges.length; pr++) if (ranges[pr].x1 - ranges[pr].x0 > 40) { previewRegion = pr; break; }
      if (previewRegion >= 0) requestPlow("manual", previewRegion);
    }
    return true;
  }
  function eventPriority(event) { return event.type === "plow" ? (event.kind === "manual" ? 0 : 1) : event.type === "sleigh" ? 2 : 3; }
  function enqueueEvent(event) {
    var pending = eventQueue.find(function (item) { return item.type === event.type; });
    if (pending) {
      if (event.type === "plow" && event.kind === "manual" && pending.kind === "auto") { pending.kind = "manual"; pending.region = event.region; return true; }
      return false;
    }
    if (eventQueue.length >= 2) {
      var worst = eventPriority(event), replace = -1;
      for (var i = 0; i < eventQueue.length; i++) if (eventPriority(eventQueue[i]) > worst) { worst = eventPriority(eventQueue[i]); replace = i; }
      if (replace < 0) return false;
      eventQueue.splice(replace, 1);
    }
    eventQueue.push(event); return true;
  }
  function requestPlow(kind, region) {
    if ((kind !== "manual" && kind !== "auto") || (kind === "auto" && !plowConfig.autoClear) || plow ||
        !Number.isInteger(region) || region < 0 || region >= piles.length || !(ranges[region].x1 > ranges[region].x0)) return false;
    var allowPlow = surfaceAllowed[region];
    if (allowPlow && allowPlow.vehicle === false) return false;
    if (eventQueue.some(function (event) { return event.type === "plow"; }) || treeDrop || sleigh) return enqueueEvent({ type: "plow", kind: kind, region: region });
    if (!startPlowRoute(kind, region, false)) return false;
    /* 铲车链：主路线受理后把其余还有积雪的胶囊微表面按左→右排队接力
     * （用户要求：铲雪=所有胶囊都铲，不再只扫一个）。排队时每腿再验一次
     * 车辆许可与积雪量，起步失败的空腿在接力点被跳过。 */
    plowChain = []; plowChainKind = kind;
    for (var cr = 0; cr < piles.length; cr++) {
      if (cr === region || plowSurfaces[cr] !== "capsule" || !(ranges[cr].x1 > ranges[cr].x0)) continue;
      var allowChain = surfaceAllowed[cr];
      if (allowChain && allowChain.vehicle === false) continue;
      if (piles[cr].capTotal() > 0) plowChain.push(cr);
    }
    plowChain.sort(function (a, b) { return ranges[a].x0 - ranges[b].x0; });
    return true;
  }
  function startPlowRoute(kind, region, chained) {
    var range = ranges[region], pileWidth = range.x1 - range.x0, plowClass = plowSurfaces[region];
    var model = plowModel(plowConfig.style);
    /* Scale from real support span: Ground keeps hero scale, Composer fits capsule gap, Capsule uses mini scale. */
    var span = piles[region].span();
    var usableW = Math.max(12, Math.min(range.x1, span.right) - Math.max(range.x0, span.left));
    var scale = plowClass === "ground" ? 1 : plowClass === "capsule" ? Math.min(0.62, usableW / 150) : Math.min(1, usableW / 260);
    scale = Math.max(model.minScale, Math.min(model.maxScale, scale));
    var capMax = piles[region].capTotal();
    if (plowClass === "capsule" && capMax <= 0) return false;
    var bodyHalf = model.bodyHalf * scale, margin = 8 * scale;
    var frontOffset = model.blade * scale; /* negative: blade leads ahead of sprite centre in local +x */
    var frontMag = Math.abs(frontOffset);   /* Blade always leads in the travel direction; frontOffset is stored as a positive magnitude. */
    var startX, endX, dir;
    if (plowClass === "capsule") {
      /* Mini capsule plow sweeps the flat central support interval in an alternating direction.
       * The blade front leads the body by frontMag, so the start offset must include it —
       * otherwise the leading-edge strip of the cap is never crossed and keeps its snow
       * (chip caps must end visually clean; user report 2026-12-16). */
      dir = (plowStyleSeq++ % 2 === 0) ? 1 : -1;
      var entryGap = Math.abs(model.blade) * scale + 2;
      startX = dir > 0 ? Math.max(range.x0, span.left) - entryGap : Math.min(range.x1, span.right) + entryGap;
      endX = dir > 0 ? Math.min(range.x1, span.right) + bodyHalf * 0.2 : Math.max(range.x0, span.left) - bodyHalf * 0.2;
    } else if (plowClass === "ground") {
      /* Living Snow World（goal 11.5/11.6）：地面作业路线钳进丘区车道——从一侧丘的内缘进场、推着车道积雪
       * 横穿车道、在对侧丘的坡脚收斗卸雪，不穿越雪丘主体（保留两侧雪丘的主要体积）。无丘的侧照旧全宽。
       * SnowFX 5.2：方向逐趟交替（与胶囊同理，地面有自己的计数器）——首趟仍是左→右（V05：铲车从输入框
       * 后方驶过的英雄路线），之后右→左的一趟把雪推到左丘坡脚卸掉，左丘同样靠卸雪长高（此前恒为左→右，
       * 左丘只进不出）。有丘的一侧铲刃正好停在丘的内缘（frontMag 提前量），不再切进丘脚再往丘里倒。 */
      dir = (plowGroundSeq++ % 2 === 0) ? 1 : -1;
      var dLane = duneLanes[region];
      var hasL = !!(dLane && dLane.innerL !== null && dLane.innerL !== undefined), hasR = !!(dLane && dLane.innerR !== null && dLane.innerR !== undefined);
      var laneL = hasL ? dLane.innerL : range.x0;
      var laneR = hasR ? dLane.innerR : range.x0 + pileWidth;
      startX = dir > 0 ? Math.max(range.x0, laneL) - bodyHalf - margin : Math.min(range.x0 + pileWidth, laneR) + bodyHalf + margin;
      endX = dir > 0
        ? (hasR ? Math.min(range.x0 + pileWidth, laneR) - frontMag : Math.min(range.x0 + pileWidth, laneR) + bodyHalf * 0.2 + margin)
        : (hasL ? Math.max(range.x0, laneL) + frontMag : Math.max(range.x0, laneL) - bodyHalf * 0.2 - margin);
    } else {
      dir = -1;
      startX = range.x0 + Math.max(20 * scale, pileWidth - 18 * scale);
      /* Keep both wheels solidly on top of the floating card; only the blade tip overhangs the edge. */
      endX = range.x0 + Math.min(Math.max(4 * scale, pileWidth - 22 * scale), Math.max(4 * scale, frontMag - 2 * scale));
    }
    var baseDuration = Math.min(7, Math.max(1.8, 7 * pileWidth / Math.max(1, width)));
    if (plowClass === "capsule") baseDuration = Math.min(6, Math.max(2.2, Math.abs(endX - startX) / (46 * scale + 6)));
    /* SnowFX 5.2：钳进丘区车道的地面路线按实际行程定时长（≈110px/s）——时长一直按整面宽度算，350px 的车道
     * 要开 7 秒（50px/s），卸完再开出画面又是 8 秒。无丘的全宽路线不变（V05）。 */
    else if (plowClass === "ground" && (hasL || hasR)) baseDuration = Math.min(7, Math.max(1.8, Math.abs(endX - startX) / 110));
    plow = { kind: kind, region: region, routeClass: plowClass, dir: dir, x: startX, end: endX, start: startX,
      front: startX + dir * frontMag,
      frontOffset: frontOffset, scale: scale, model: model, chained: chained === true,
      baseSpeed: (endX - startX) / baseDuration, speed: plowConfig.speed, style: plowConfig.style, waveMass: 0,
      /* SnowFX 5.0 作业状态机（goal 9.2）：entering→lowering→accel→plowing⇄heavy→braking(并入
       * plowing 的提前收油)→unloading→lifting→reversing?→exiting。vx 受加速度限幅，bladeLoad 是
       * 铲斗实持质量（账本 active 桶），bladeLift 供渲染抬斗，faceDir 供渲染平滑镜像（禁瞬间 flipX）。 */
      vm: "entering", vmT: 0, vx: 0, bladeLoad: 0, bladeLift: 1, faceDir: dir, tripId: ++plowTripSeq, rutOpen: false,
      drag: 0, unloadTotal: 0, squat: 0,   /* SnowFX 5.2：切雪阻力加速度、卸雪起始斗载、负载下蹲（渲染读） */
      cutFrom: startX + dir * frontMag };
    plowClock = 0;
    return true;
  }
  /* 在途铲斗质量的结算（SnowFX 5.0 取消路径；SnowFX 5.2 抽成公共函数）：MPM patch 同拍排空（审查 P1：
   * 否则 patch 永久 ACTIVE、质量僵死在 active 桶），铲斗实持质量安全回铺到当前承载面（active→pile 直接回流），
   * 接不住的进 capLoss；cleared 统计保持「真离场量」口径，取消不产生清除量。调用后 patchView 清空。 */
  function settlePlowMass() {
    var drainedCancel = patchMgr.forceDrain();
    if (plow) plow.bladeLoad = (plow.bladeLoad || 0) + drainedCancel.toBlade;
    else retire(drainedCancel.toBlade, "plow-cancel-toBlade");
    if (drainedCancel.lost) retire(drainedCancel.lost, "plow-cancel-lost");   /* 复审 P2：lost 与 setGeometry/step 路径同通道记 retired */
    if (plow && plow.bladeLoad > 0.0001 && piles[plow.region]) {
      var cX = Math.max(ranges[plow.region].x0 + 4, Math.min(ranges[plow.region].x1 - 4, plow.x));
      piles[plow.region].deposit(cX, plow.bladeLoad, false);
    }
    patchView = null;
  }
  function cancelPlow() {
    var queued = eventQueue.length;
    eventQueue = eventQueue.filter(function (event) { return event.type !== "plow"; });
    plowChain = [];
    if (!plow && queued === eventQueue.length) return false;
    settlePlowMass();
    plow = null; plowClock = 0; return true;
  }
  /* ── SnowFX 4.1 · F15-a：地面立件（路灯与可点灭的篝火）──
   * schema 不加键：路灯挂在既有「圣诞树」开关（trees）下、篝火挂在既有「雪橇」开关（sleigh）下，关掉即收回。
   * 两族都以「立件」进 43 的自动装饰分配器：与树、自动礼物共用 35% 严格总预算与 pane 间隔规则，不豁免首件；
   * 窄 pane 按优先级「树 > 路灯 > 自动礼物」隐藏——落位顺序树在先（configureTrees 先种树、这里后放灯），
   * 分配器无位时路灯先被延迟；每 pane ≤2 盏路灯，篝火全场面至多 1 处。 */
  var lamps = [], campfire = null;
  var campfireDecorId = null;   /* 篝火在分配器里的 id（面换代时据此摘掉旧位） */
  /* 立件自身的投影门槛（真机复验 SnowFX 4.1，2026-12-21）：灯 16px、火 24px，分配器还要在实体控件
   * 两侧各留 margin（8px）。写死的 48/60 与自身投影无关——被输入卡片切成侧区的地面（§12），条带宽
   * ≥ 投影＋两侧 margin 就该放得下，门槛随件走。 */
  var LAMP_HALF = 8, CAMPFIRE_HALF = 12;
  var LAMP_SPAN_MIN = LAMP_HALF * 2 + ZU_SNOW_DECOR.margin * 2, CAMPFIRE_SPAN_MIN = CAMPFIRE_HALF * 2 + ZU_SNOW_DECOR.margin * 2;
  function forgetGroundDecorAllocations() {
    for (var li = 0; li < lamps.length; li++) decor.remove(lamps[li].id);
    lamps = [];
    if (campfireDecorId) { decor.remove(campfireDecorId); campfireDecorId = null; }
    campfire = null;
  }
  /* 预算让位的最后一档（SnowFX 4.1 真机复验）：pane 的 35% 被自动礼物占满时，同 pane 最新的一件自动
   * 礼物走 §10.1 的既有淡出路径让位（0.8s 后从礼物与分配器里消失，下一轮周期重放落位）。用户摆件不
   * 碰、计数不改、自动树不列（overBudget 的既有豁免）。两道闸让「让位」有界：站立件（树＋雪人＋灯）
   * 自身的余量 ≥ 火堆投影才值得让——否则礼物全让光也放不下（窄 pane 契约：树与礼物不被篝火挤掉），
   * 一件也不淡；同 pane 已有一件在淡就不再追淡（淡出完成、占位释放后再看下一件）。 */
  function fadeAutoGiftForCampfire(pane) {
    var stats = decor.stats().panes[pane];
    if (!stats || stats.available * ZU_SNOW_DECOR.widthShare - stats.standing < CAMPFIRE_HALF * 2 - 1e-9) return false;
    var fading = false;
    for (var gi = gifts.length - 1; gi >= 0; gi--) {
      var gift = gifts[gi];
      if (gift.user === true || giftPane(gift.region) !== pane) continue;
      if (gift.fading > 0) { fading = true; continue; }
    }
    if (fading) return false;
    for (gi = gifts.length - 1; gi >= 0; gi--) {
      gift = gifts[gi];
      if (gift.user === true || gift.fading > 0 || giftPane(gift.region) !== pane) continue;
      gift.fading = 0.8;
      return true;
    }
    return false;
  }
  function placeCampfire(i) {
    var span2 = ranges[i].x1 - ranges[i].x0;
    var cfId = "campfire." + surfaceIds[i];
    var spot2 = decor.place({ id: cfId, kind: "campfire", region: i, x: ranges[i].x0 + span2 * 0.5, half: CAMPFIRE_HALF, seed: 97 + i });
    if (!spot2.ok) return { failed: spot2.reason || "budget" };   /* 审查 C P2：把拒绝原因带回调用方——支撑不够时让位也换不来落位 */
    campfire = { id: cfId, surfaceId: surfaceIds[i], epoch: surfaceEpochs[i], region: i,
      x: Math.max(ranges[i].x0 + CAMPFIRE_HALF, Math.min(ranges[i].x1 - CAMPFIRE_HALF, spot2.x)), lit: false };
    campfireDecorId = cfId;
    return campfire;
  }
  function syncGroundDecor() {
    var i, li;
    syncDecor();
    /* 篝火：自动立件里优先级最高（真机复验 2026-12-21）。sleigh 开才落位；面上最多 1 处，面没了换面
     * 重落（点燃状态随面丢失一并复位）。放不下时按优先级让位：先让同 pane 的一盏路灯、再让一件自动
     * 礼物（§10.1 淡出，本轮让位、淡出完成后的下一轮周期重放落位）；自动树不让（既有契约）。 */
    if (sleighConfig.enabled !== true) {
      if (campfire || campfireDecorId) { if (campfireDecorId) decor.remove(campfireDecorId); campfireDecorId = null; campfire = null; }
    } else {
      if (campfire && (campfire.region < 0 || campfire.region >= piles.length || ledges[campfire.region] || isCapsuleRegion(campfire.region) ||
          surfaceIds[campfire.region] !== campfire.surfaceId)) campfire = null;
      if (!campfire && campfireDecorId) { decor.remove(campfireDecorId); campfireDecorId = null; }
      if (!campfire) {
        for (i = 0; i < piles.length; i++) {
          if (ledges[i] || isCapsuleRegion(i) || ranges[i].x1 - ranges[i].x0 < CAMPFIRE_SPAN_MIN) continue;
          if (surfaceAllowed[i] && surfaceAllowed[i].snow === false) continue;
          var cfTry = placeCampfire(i);
          if (cfTry && !cfTry.failed) break;
          /* 审查 C P2：这块面自己的支撑区间放不下火堆（reason=support）时，让灯、淡出礼物都换不来落位——
           * 否则在「地面宽但可用支撑 < 火堆投影」的 pane 里会让每个落地的自动礼物 1–2s 内被吞，永不收敛。直接看下一块面。 */
          if (cfTry && cfTry.failed === "support") continue;
          /* 让位路灯：篝火每窗至多一处，路灯可以让出同 pane 的一盏（只因预算不够才让）。 */
          var cfPane = giftPane(i), yielded = false;
          for (var ll = lamps.length - 1; ll >= 0; ll--) if (giftPane(lamps[ll].region) === cfPane) { decor.remove(lamps[ll].id); lamps.splice(ll, 1); yielded = true; break; }
          var cfRetry = yielded ? placeCampfire(i) : null;
          if (cfRetry && !cfRetry.failed) break;
          /* 仍放不下：让一件自动礼物淡出（本轮不重试——淡出 0.8s 后的下一轮重放自然落位）。 */
          fadeAutoGiftForCampfire(cfPane);
        }
      }
    }
    /* 路灯：trees 开才在分配器里占位；树关、面消失或改成非地面就收回。id 带面 id＋槽位（与自动树同一稳定身份规则）。 */
    var nextLamps = [];
    if (treeConfig.enabled === true) {
      for (i = 0; i < lamps.length; i++) {
        var keep = lamps[i];
        if (keep.region < 0 || keep.region >= piles.length || ledges[keep.region] || isCapsuleRegion(keep.region)) continue;
        if (surfaceIds[keep.region] !== keep.surfaceId) continue;
        nextLamps.push(keep);
      }
    }
    lamps = nextLamps;
    for (i = 0; i < piles.length; i++) {
      if (treeConfig.enabled !== true || ledges[i] || isCapsuleRegion(i) || ranges[i].x1 - ranges[i].x0 < LAMP_SPAN_MIN) continue;
      if (surfaceAllowed[i] && surfaceAllowed[i].snow === false) continue;
      var pane = giftPane(i), perPane = 0;
      for (li = 0; li < lamps.length; li++) if (giftPane(lamps[li].region) === pane) perPane++;
      /* 路灯让位给自动礼物（pane 内隐藏顺序＝礼物先、路灯次、树永不）：落灯之后 pane 仍要留得下
       * 一件礼物的投影（18px），否则本轮不放灯——礼物落位／树掉落的既有契约不被路灯挤掉。 */
      for (var slot = 0; slot < 2 && perPane < 2; slot++) {
        /* 审查 1 MINOR-3：每盏落位前现取 pane 统计——第一盏占掉的 16px 要从第二盏的护栏里扣掉。 */
        var paneStats = decor.stats().panes[pane];
        if (paneStats && paneStats.gift + paneStats.standing + LAMP_HALF * 2 + GIFT_HALF * 2 > paneStats.available * ZU_SNOW_DECOR.widthShare + 1e-9) break;
        var lampId = "lamp." + surfaceIds[i] + "." + slot, exists = false;
        for (li = 0; li < lamps.length; li++) if (lamps[li].id === lampId) { exists = true; break; }
        if (exists) { perPane++; continue; }
        var span = ranges[i].x1 - ranges[i].x0;
        var spot = decor.place({ id: lampId, kind: "lamp", region: i, x: ranges[i].x0 + span * (slot === 0 ? 0.22 : 0.72), half: LAMP_HALF, seed: 61 + i * 7 + slot });
        if (!spot.ok) break;
        lamps.push({ id: lampId, surfaceId: surfaceIds[i], epoch: surfaceEpochs[i], region: i, x: Math.max(ranges[i].x0 + LAMP_HALF, Math.min(ranges[i].x1 - LAMP_HALF, spot.x)) });
        perPane++;
      }
    }
  }
  /* 点击切换点燃／熄灭：命中半径 ≤22px（纵向放宽到 34px 覆盖火焰高度），只切状态，不做任何其它事。 */
  function campfireAt(x, y) {
    if (!campfire || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    var lane = ranges[campfire.region];
    if (!lane || x < lane.x0 - 24 || x > lane.x1 + 24) return false;
    if (!Number.isFinite(campfire.y)) return false;   /* 审查 A P3-10：首次快照前没有落点高度，不接受点击 */
    if (Math.abs(x - campfire.x) > 22 || Math.abs(y - campfire.y) > 34) return false;
    campfire.lit = !campfire.lit;
    return true;
  }
  /* 檐口静态冰棱（F15-a）：只在「积雪」＋「Dock 积雪」开着（accumulationEnabled && ledgeSnow＝檐口可积雪）时出现；
   * 两端各一串、每端 ≤3 枚，针长按该端（端点 ±12px 内）平均雪面高度 0.3–1.0 倍缩放，端上没雪整串收回；
   * 承载面消失（没有这个檐面）或窄于 48px（挂不下）时随之消失。零交互：由快照派生，纯渲染数据。 */
  function pileBaseAt(pl, x) {
    var lo = 0, hi = pl.binEdges.length - 1;
    if (!pl.binEdges || !pl.binEdges.length) return pl.baseY;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (x >= pl.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
    return pl.baseProfile && pl.baseProfile.length > lo ? pl.baseProfile[lo] : pl.baseY;
  }
  function icicleList(pilesOut) {
    var out = [];
    if (!accumulationEnabled || !ledgeSnow) return out;
    for (var i = 0; i < pilesOut.length; i++) {
      var pl = pilesOut[i];
      if (!ledges[i] || !pl || !(pl.x1 - pl.x0 >= 48)) continue;
      var spanL = Math.max(pl.x0, pl.supportSpan.left), spanR = Math.min(pl.x1, pl.supportSpan.right);
      if (!(spanR - spanL >= 48)) continue;
      var ends = [[spanL + 6, 1], [spanR - 6, -1]];
      for (var e = 0; e < ends.length; e++) {
        var ax = ends[e][0], inward = ends[e][1], hSum = 0, hN = 0;
        for (var c = 0; c < pl.binEdges.length && hN < 3; c++) {
          var cx = (pl.binEdges[c][0] + pl.binEdges[c][1]) * 0.5;
          if (Math.abs(cx - ax) <= 12) { hSum += pl.heights[c]; hN++; }
        }
        var avg = hN ? hSum / hN : 0;
        if (avg <= 0.5) continue;   /* 这一端没雪：整串收回（面变窄／被清掉时自然消失） */
        var scale = Math.max(0.3, Math.min(1, avg / Math.max(1, pl.maxDepth)));
        var baseLen = 22 * scale, lens = [0.55, 1, 0.78];
        for (var k = 0; k < 3; k++) {
          var nx = ax + inward * k * 10;
          out.push({ region: i, x: nx, y: pileBaseAt(pl, nx), len: baseLen * lens[k], k: k });
        }
      }
    }
    return out;
  }
  function configureTrees(config) {
    if (!config || typeof config.enabled !== "boolean" || typeof config.gifts !== "boolean" ||
        ["edges", "floor", "both"].indexOf(config.placement) < 0) return false;
    var changed = treeConfig.enabled !== config.enabled || treeConfig.placement !== config.placement;
    treeConfig = { enabled: config.enabled, placement: config.placement, gifts: config.gifts };
    /* 关掉礼物：落地的礼物、在途的掉落与未决的礼物意图一并撤销——关闭后不得有排队的礼物「延迟复活」。 */
    if (!config.gifts) {
      gifts = []; treeDrop = null; giftQueue = []; eventQueue = eventQueue.filter(function (event) { return event.type !== "tree"; });
      flyingGifts = flyingGifts.filter(function (fg) { return fg.kind !== "tree"; });   /* 在途的挂树礼物不再落树 */
    }
    if (changed) {
      /* 用户树（面板「加树」、拖过的树）是用户摆件：重排自动树时保留，不随自动树一起清空（SnowFX v2.1 R2 · D）。 */
      trees = trees.filter(function (tree) { return tree.user === true && tree.removingT === undefined; });
      /* 重排先让分配器忘掉路灯／篝火的占位（树在先落位，窄 pane 隐藏顺序＝树 > 路灯 > 礼物）：
       * 只清局部数组不摘分配器占位的话，旧占位会一直扣着 pane 预算，重放就永远放不进去（真机复验 4.1）；
       * 树关（enabled=false）不走下面的 reconcileDecor，所以这里必须显式摘。 */
      forgetGroundDecorAllocations();
      gifts = []; treeDrop = null; giftQueue = []; eventQueue = eventQueue.filter(function (event) { return event.type !== "tree"; });
      if (config.enabled) {
        /* 主视觉集中在一侧（SnowFX v2）：自动树只落在本面的锚侧（左 30%，由分配器裁决——贴着支撑
         * 区间、不压遮挡、彼此留 8px），全局 ≤4 棵；胶囊微表面=芯片顶，自动落树会盖住芯片（用户报告
         * 2026-12-16）。位置档位：边缘=檐口贴边一棵、地面=地面锚侧靠内一棵、两者=两类都种；所选类别
         * 没有合格表面时退到另一类，只有一类表面时「两者」在同一面的锚侧落两棵（贴边＋靠内）。 */
        reconcileDecor();   /* 上一轮的树已清空：先让分配器忘掉它们的占位，否则新树会与旧占位冲突 */
        syncDecor();
        var hasLedge = piles.some(function (p, pi) { return ledges[pi] && ranges[pi].x1 - ranges[pi].x0 >= 20 && surfaceRoles[pi] !== "capsule"; });
        var hasFloor = piles.some(function (p, pi) { return !ledges[pi] && surfaceRoles[pi] !== "capsule" && ranges[pi].x1 - ranges[pi].x0 >= 20; });
        var autoTrees = trees.filter(function (tree) { return tree.user !== true; }).length;   /* 全局 ≤4 棵只数自动树 */
        for (var i = 0; i < piles.length && autoTrees < 4; i++) {
          var s = piles[i].snapshot(), r = ranges[i], span = r.x1 - r.x0;
          if (span < 20 || s.baseY < 20 || s.baseY > height) continue;
          if (surfaceRoles[i] === "capsule") continue;
          if (ledges[i] && config.placement === "floor" && hasFloor) continue;
          if (!ledges[i] && config.placement === "edges" && hasLedge) continue;
          var baseScale = ledges[i] ? 0.84 : 1.06;
          var half = Math.min(24 * baseScale, Math.max(4, span / 2 - 1));   /* 窄面：占位收窄，渲染端按面宽缩树 */
          var onLedge = ledges[i], wants = config.placement === "both" && ((onLedge && !hasFloor) || (!onLedge && !hasLedge)) ? ["edge", "inner"] :
            [config.placement === "edges" ? "edge" : "inner"];
          /* 地面两侧都种（1.3.2 后段，用户：雪人只在左侧活动，请随机两侧都活动）：地面横贯全窗、输入框
           * 居中遮挡，左右各有一块空地——以前只种左锚一棵；现在左空地一棵、右空地再一棵（innerR，请求点在
           * 面的右 30% 锚区，分配器按请求点定锚侧）。只有一块空地时第二棵落不下就不种。 */
          if (!onLedge && wants.indexOf("innerR") < 0) wants = wants.concat(["innerR"]);
          for (var wi = 0; wi < wants.length && autoTrees < 4; wi++) {
            /* id 带槽位名而不是序号：地面面出现／消失让 wants 从 1 个变 2 个时，同一条边的树 id 不变，成长与挂着的礼物得以保留。 */
            var treeId = "tree." + s.id + "." + wants[wi];
            var innerRel = wants[wi] === "innerR" ? 1 - 0.3 * 0.55 : 0.3 * 0.55;
            /* 自动树按成熟宽度占预算（reserveHalf）：成长过程不会把 pane 顶过 35%（SnowFX v2.1 R2 · D）。 */
            var spot = decor.place({ id: treeId, kind: "tree", region: i, x: wants[wi] === "edge" ? r.x0 + half : r.x0 + span * innerRel, half: half,
              reserveHalf: half * ZU_SNOW_TREE_MAX_GROWTH, reserveShare: wants.length, seed: 17 + i });
            if (!spot.ok) continue;
            var tx = Math.max(r.x0 + 9, Math.min(r.x1 - 9, spot.x));
            autoTrees++;
            trees.push({ id: treeId, epoch: s.epoch,
              region: i, x: tx, baseY: piles[i].topAt(tx) + ZU_TREE_ROOT_SINK, growth: 0, clock: 0,   /* SnowFX 5.2：种在落位时的雪面上，根埋 1.5px */
              baseScale: baseScale, scale: baseScale, targetScale: baseScale,
              hungGifts: [], lastWaveId: 0, hungInWave: 0, overflowT: 0, shakeT: 0, phase: (trees.length * 1.1) % 6.28, tapCount: 0, lastTapT: -10 });
          }
        }
      }
    }
    /* 迸发倒计时（overflowT）一并清掉：否则关闭后 0.65 秒窗口到点仍会撒下 9 件（独立审查 r2-lifecycle F1）。 */
    if (!config.gifts) trees.forEach(function (tree) { tree.growth = 0; tree.clock = 0; tree.hungGifts = []; tree.targetScale = tree.baseScale; tree.overflowT = 0; });
    syncGroundDecor();   /* 路灯随 trees 开关与几何重排落位（在树之后：分配器预算里树先占位） */
    return true;
  }
  function requestTreeDrop(id) {
    var tree = trees.find(function (item) { return item.id === id; });
    if (!treeConfig.enabled || !treeConfig.gifts || !tree || tree.growth < 3 || treeDrop ||
        eventQueue.some(function (event) { return event.type === "tree"; })) return false;
    if (plow || sleigh) return enqueueEvent({ type: "tree", id: id });
    treeDrop = { id: id, elapsed: 0 }; return true;
  }
  function configureSleigh(config) {
    if (!config || typeof config.enabled !== "boolean" || typeof config.santa !== "boolean" ||
        [1, 5, 10, 30].indexOf(config.intervalMin) < 0) return false;
    sleighConfig = { enabled: config.enabled, autoRelease: config.autoRelease !== false, intervalMin: config.intervalMin, santa: config.santa };
    sleighClock = 0;
    if (!config.enabled) { sleigh = null; eventQueue = eventQueue.filter(function (event) { return event.type !== "sleigh"; }); }
    else if (sleigh) sleigh.santa = config.santa;
    syncGroundDecor();   /* 篝火随 sleigh 开关落位／收回（F15-a：sleigh 是它的既有开关映射） */
    return true;
  }
  function requestSleigh(kind, region) {
    if (!sleighConfig.enabled || (kind !== "manual" && kind !== "auto") || (kind === "auto" && automatic && automatic.busy) || sleigh || !Number.isInteger(region) ||
        region < 0 || region >= ranges.length || ranges[region].x1 - ranges[region].x0 < 40 || ranges[region].bottom - ranges[region].top < 20) return false;
    if (eventQueue.some(function (event) { return event.type === "sleigh"; }) || plow || treeDrop) return enqueueEvent({ type: "sleigh", kind: kind, region: region });
    var lane = ranges[region];
    var dir = buddiesEnabled && random() !== null && random() < 0.5 ? -1 : 1;
    var sy = lane.top + 12;
    var startX = dir > 0 ? lane.x0 : lane.x1, endX = dir > 0 ? lane.x1 : lane.x0;
    if (buddiesEnabled) {
      /* 圣诞老人驯鹿雪橇从窗口最上方飞过（标题栏下方 ~44px / 视口顶部约 9%），
       * 横穿整个工作区顶部并从高空沿途撒礼盒。 */
      var skyTop = 52, minX = lane.x0, maxX = lane.x1;
      for (var ri = 0; ri < ranges.length; ri++) {
        if (Number.isFinite(ranges[ri].top) && ranges[ri].top < lane.top) skyTop = Math.min(skyTop, Math.max(48, ranges[ri].top));
        if (ranges[ri].x0 < minX) minX = ranges[ri].x0;
        if (ranges[ri].x1 > maxX) maxX = ranges[ri].x1;
      }
      sy = Math.min(Math.max(88, skyTop + 44, height * 0.09), Math.max(88, lane.bottom - 60));
      startX = dir > 0 ? minX : maxX;
      endX = dir > 0 ? maxX : minX;
    } else {
      var raisedStep = piles[region] && piles[region].snapshot().raised;
      if (raisedStep && Number.isFinite(raisedStep.y)) sy = Math.max(48, Math.min(sy, raisedStep.y - 48));
    }
    /* SnowTale Festive:1486-1492: santaFlightCount increments only for Santa flights and the
     * drop chance decays with it: 0.50 + 0.48*0.74^(n-1) (n=1 -> 0.98, n=10 -> 0.506). */
    var dropThisFlight = true;
    if (buddiesEnabled) {
      if (sleighConfig.santa) {
        santaWaveId++;
        var chanceRoll = random();
        /* Without a seeded RNG the reference always drops (deterministic fixtures rely on it);
         * with one, honour the decaying drop chance. */
        dropThisFlight = chanceRoll === null ? true : chanceRoll < 0.50 + 0.48 * Math.pow(0.74, santaWaveId - 1);
      }
      else dropThisFlight = false;
    }
    sleigh = { kind: kind, region: region, dir: dir, waveId: santaWaveId,
      x: startX, end: endX,
      y: sy, santa: sleighConfig.santa, dropThisFlight: dropThisFlight, giftClock: buddiesEnabled ? 0.22 : 0, sparkleClock: 0 };
    /* SnowTale Festive.swift:1501-1502: the Santa arrival chime plays unconditionally for a
     * Santa flight (not gated by the jingle toggle); other sleighs keep the bell gate. */
    if (sleighConfig.santa && santaRing) { try { santaRing(); } catch (e) { } }
    else if (bellEnabled && bellRing) { try { bellRing(); } catch (e) { } }
    sleighClock = 0; return true;
  }
  function configureMeteors(enabled) {
    if (typeof enabled !== "boolean") return false;
    meteorsEnabled = enabled;
    if (!enabled) { meteors = []; meteorClock = 0; }
    return true;
  }
  function requestMeteor(region, scheduled) {
    if (!meteorsEnabled || (automatic && automatic.busy) || !Number.isInteger(region) || region < 0 || region >= ranges.length ||
        ranges[region].x1 - ranges[region].x0 < 20 || ranges[region].bottom - ranges[region].top < 16 || meteors.length) return false;
    if (flakes.length >= windowLimit || flakes.filter(function (item) { return item.region === region; }).length >= regionLimit) {
      if (scheduled !== true) return false;
      var replace = flakes.findIndex(function (item) { return item.automatic && item.region === region; });
      if (replace < 0) return false;
      retire(flakes[replace].mass, "flake-budget-evict"); flakes.splice(replace, 1);
    }
    /* SnowTale stepMeteor: random direction, x in 0.06..0.48 or 0.52..0.94 of
     * the lane, y in 0.70..0.95 of the lane height, speed +-320..500 and
     * -115..195, lifetime 1.05s with easeOut. */
    var lane = ranges[region], laneW = lane.x1 - lane.x0, laneH = lane.bottom - lane.top;
    var dir = random() < 0.5 ? -1 : 1, r1 = random(), r2 = random(), r3 = random(), r4 = random();
    var startX = dir > 0 ? 0.06 + r1 * 0.42 : 0.52 + r1 * 0.42;
    meteors.push({ region: region, x: lane.x0 + laneW * startX, y: lane.top + laneH * (0.70 + r2 * 0.25),
      age: 0, life: 1.05, vx: dir * (320 + r3 * 180), vy: -(115 + r4 * 80), ease: true });
    meteorClock = 0;
    return true;
  }
  function collectGift(id) {
    var index = gifts.findIndex(function (gift) { return gift.id === id; });
    if (index < 0) return false;
    gifts.splice(index, 1); return true;
  }
  function collectNearbyGifts(points) {
    if (preview || !Array.isArray(points) || !treeConfig.gifts) return 0;
    var collected = 0;
    for (var index = gifts.length - 1; index >= 0; index--) {
      var gift = gifts[index], bounds = ranges[gift.region];
      /* F3：用户摆件礼物（拖过＝user）与正被手里的礼物（carried）不被伙伴扫走拆掉——
       * 拆礼只走显式入口（点击 openGiftAt 优先，靠近收集只认自动礼物）。 */
      if (gift.user === true || gift.carried === true) continue;
      for (var actor = 0; actor < Math.min(32, points.length); actor++) {
        var point = points[actor];
        if (!point || !Number.isFinite(point.cx) || !Number.isFinite(point.feet) || point.cx < bounds.x0 ||
            point.cx > bounds.x1 || point.feet < bounds.top || point.feet > bounds.bottom) continue;
        if (Math.hypot(point.cx - gift.x, point.feet - gift.y) <= 10) {
          gifts.splice(index, 1); collected++; break;
        }
      }
    }
    return collected;
  }
  function setSnowballsEnabled(enabled) {
    if (typeof enabled !== "boolean") return false;
    snowballsEnabled = enabled;
    if (!enabled) {
      pendingStack = null;
      balls.forEach(function (ball) { retire(ball.mass, "accumulation-off-balls"); });
      balls = [];
    }
    return true;
  }
  function setAccumulationEnabled(enabled) {
    if (typeof enabled !== "boolean") return false;
    if (accumulationEnabled === enabled) return true;
    accumulationEnabled = enabled;
    if (!enabled) {
      piles.forEach(function (pile) {
        var bounds = pile.snapshot(), removed = pile.extract(bounds.x0, bounds.x1, 1);
        if (removed !== null) retire(removed, "accumulation-off-extract");
      });
      occupancyDirty = true;
    }
    return true;
  }
  function breakFallingSnowman(man, foot, targets, bounds, targetLedges) {
    var nearest = null, landing = Infinity;
    for (var i = 0; accumulationEnabled && i < targets.length; i++) {
      var range = bounds[i];
      if ((!ledgeSnow && targetLedges[i]) || man.x < range.x0 || man.x > range.x1 || range.x1 <= range.x0) continue;
      var y = targets[i].topAt(man.x);
      /* A falling stack keeps its shape onto a lower window/composer (SnowScene.swift:1116-1126:
       * window never shatters), but the ground always shatters it. Allow any strictly lower surface
       * whose top is below the stack's current foot. */
      if (y !== null && y >= foot && y >= range.top && y <= range.bottom && y < landing) {
        nearest = targets[i]; landing = y;
      }
    }
    if (!nearest) { retire(man.mass, "snowman-no-surface"); occupancyDirty = true; return null; }
    return nearest;
  }
  function setGeometry(surfaces, viewport, nextSnowViewport) {
    var next;
    /* SnowFX 5.2 R4.2（P1-02）：记下这次换代的几何签名——保留的模拟带着同一份几何再挂载时（hasGeometry）就不必再走一遍迁移：
       同几何迁移不是空操作，在途雪花、雪檐、铲斗内实持质量都会被结算离场，按新面重排的容量还会削掉几列（实测一次同几何重挂
       损失约 1% 质量、单列最多 7.8px）。显式调用 setGeometry 一律照常迁移（补丁排水等结算语义不变）。 */
    var nextKey = zuSnowGeometryKey(surfaces, viewport, nextSnowViewport);
    try { next = zuSnowCreatePiles(surfaces, maxDepth, bodyOn, pileFlow); } catch (e) { return false; }
    /* SnowFX 5.0（审查 B1/B2）：几何换代前结算全部在途质量，且必须在迁移快照（previous/next snapshot）
     * 之前落账——快照后 deposit 进旧 pile 的质量不进搬运、随旧 pile 丢弃。
     * ① patch 排水：车前材料点回写旧 pile（进快照随雪搬迁），刀后质量并入 bladeLoad；
     * ② 斗内实持质量 deposit 回旧 pile（接不住进 capLoss）。 */
    var drained = patchMgr.forceDrain();
    if (plow) plow.bladeLoad = (plow.bladeLoad || 0) + drained.toBlade;
    retire(drained.lost, "geometry-drain-lost");   /* 越承载面界的回铺拒收量按离场结算 */
    if (plow && plow.bladeLoad > 0.0001 && piles[plow.region]) {
      var gX0 = Math.max(ranges[plow.region].x0 + 4, Math.min(ranges[plow.region].x1 - 4, plow.x));
      piles[plow.region].deposit(gX0, plow.bladeLoad, false);
    }
    patchView = null;
    if (viewport) {
      if (![viewport.width, viewport.height].every(function (size) { return Number.isFinite(size) && size > 0 && size <= 1000000; })) return false;
      width = viewport.width; height = viewport.height; plowSurfaces = plowSurfacesOf(surfaces, width);
      windField.resize(width, height);   /* 审查 P2-6：视口变化后网格坐标同步 */
    }
    if (nextSnowViewport !== undefined) {
      snowViewport = nextSnowViewport && [nextSnowViewport.x, nextSnowViewport.y, nextSnowViewport.width, nextSnowViewport.height].every(Number.isFinite) &&
        nextSnowViewport.width > 0 && nextSnowViewport.height > 0 ? { x: nextSnowViewport.x, y: nextSnowViewport.y, width: nextSnowViewport.width, height: nextSnowViewport.height } : null;
    }
    /* Living Snow World（goal §5/§7.2）：两侧自然雪丘的真实空间规划——给「最靠外」的地面两端
     * （单面兼两端时两侧都规划）按本侧可用跨度连续插值峰高，非对称多尺度轮廓由稳定 seed 派生
     * （同 id 同侧布局再变形状不变）。这里只做容量成形（withMass=false）；真正落种在迁移之后——
     * 只有没有任何迁移来源的全新面才播初始雪量，重排／DPR 变化不重复生成初始质量（goal 7.2/7.6）。 */
    var duneSeeds = null;
    if (snowViewport && maxDepth > 0) {
      var leftMost = null, rightMost = null, leftMostS = null, rightMostS = null;
      for (var nb = 0; nb < next.length; nb++) {
        var nq = next[nb].snapshot();
        if (nq.role !== "ground" || nq.x1 - nq.x0 < 120) continue;
        /* 候选必须落在雪视口内：侧栏／停靠区下方被控件全遮的地面（x0 在视口外）不参与
         * 最左／最右争夺——否则它抢走 leftMost 后自身跨度不足被跳过，真正贴视口缘的地面
         * 反而长不出左丘（隔离实例真机：左侧栏布局左丘缺席）。 */
        if (nq.x0 < snowViewport.x - 8 || nq.x1 > snowViewport.x + snowViewport.width + 8) continue;
        if (!leftMostS || nq.x0 < leftMostS.x0) { leftMost = next[nb]; leftMostS = nq; }
        if (!rightMostS || nq.x1 > rightMostS.x1) { rightMost = next[nb]; rightMostS = nq; }   // 比较用快照，别拿 pile 对象
      }
      for (var nb2 = 0; nb2 < next.length; nb2++) {
        var np = next[nb2];
        if (np !== leftMost && np !== rightMost) continue;
        var nps = np.snapshot(), cols = nps.heights.length;
        var dTargets = new Float64Array(cols), bothSides = np === leftMost && np === rightMost;
        var dSides = bothSides ? ["left", "right"] : [np === leftMost ? "left" : "right"];
        for (var sd = 0; sd < dSides.length; sd++) {
          var dSide = dSides[sd], dLeft = dSide === "left";
          /* 本侧可用跨度：外缘→第一个被控件压住的列中心；没有贴面控件的裸地面退化为外侧 35%
           * （雪丘留在窗缘、车道留在中段——自动铲车的翼区门有列可量）。 */
          var dGapInner = np.duneInnerX(dSide), dEdge = dLeft ? nps.x0 : nps.x1;
          var dInner = dGapInner !== null ? dGapInner : (dLeft ? nps.x0 + (nps.x1 - nps.x0) * 0.35 : nps.x1 - (nps.x1 - nps.x0) * 0.35);
          var dSpanAll = Math.abs(dInner - dEdge);
          if (dSpanAll < 24) continue;
          var dFoot = Math.max(0, dLeft ? nps.x0 - snowViewport.x : width - nps.x1);
          var dSeedVal = zuSnowDuneSeed(nps.id + "|" + dSide);
          var dPeak = zuSnowDunePeak(dSpanAll, maxDepth, snowViewport.height);
          /* 结构性左右差（goal 5.2 禁镜像）：峰高 ±18%、跨度 ±12.5% 每侧独立派生——同跨度的两侧
           * 不再是孪生形（平滑与松弛会抹平微小相位差，只有量级差留得下来）。 */
          dPeak = Math.min(dPeak * (0.82 + 0.3 * zuSnowDuneRand(dSeedVal, 0)), Math.min(120, snowViewport.height * 0.3));
          var dSpan = Math.min(dSpanAll, Math.max(150, dPeak * 5) * (0.85 + 0.25 * zuSnowDuneRand(dSeedVal, 14)));
          var dFootBand = Math.min(Math.max(dFoot, dPeak * 0.35), dSpan * 0.5);
          var dProfile = zuSnowDuneProfile({ side: dSide, edgeX: dEdge, span: dSpan, peak: dPeak, foot: dFootBand, seed: dSeedVal, lane: ZU_DUNE_LANE_DUST });
          for (var dci = 0; dci < cols; dci++) {
            var dcx = (nps.binEdges[dci][0] + nps.binEdges[dci][1]) * 0.5;
            var dv = dProfile(dcx);
            if (dv > dTargets[dci]) dTargets[dci] = dv;
            else if (dv === 0 && dTargets[dci] === 0 && ((dLeft && dcx >= dEdge && dcx <= dInner) || (!dLeft && dcx <= dEdge && dcx >= dInner))) {
              /* Keep the apron between a shorter dune and the card as soft lane dust rather than
               * leaving capProfile at a flat maxDepth brick wall right beside the occluder. */
              dTargets[dci] = ZU_DUNE_LANE_DUST;
            }
          }
          /* 生成坡度钳制（≤ tan38°）：双向各扫一遍，相邻列高差不得超坡度上限×列宽——轮廓自身不带垂直边。 */
          for (var dcf = 1; dcf < cols; dcf++) {
            var dbwF = nps.binEdges[dcf][1] - nps.binEdges[dcf][0];
            if (dTargets[dcf] - dTargets[dcf - 1] > ZU_DUNE_SLOPE_MAX * dbwF) dTargets[dcf] = dTargets[dcf - 1] + ZU_DUNE_SLOPE_MAX * dbwF;
          }
          for (var dcb = cols - 2; dcb >= 0; dcb--) {
            var dbwB = nps.binEdges[dcb + 1][1] - nps.binEdges[dcb + 1][0];
            if (dTargets[dcb] - dTargets[dcb + 1] > ZU_DUNE_SLOPE_MAX * dbwB) dTargets[dcb] = dTargets[dcb + 1] + ZU_DUNE_SLOPE_MAX * dbwB;
          }
          /* SnowFX 5.2：落种登记按侧各记一次。此前 push 写在这个循环外面——一块地面同时是最左与最右时，
           * 只记下了循环最后一次（右侧）的 dSide／dInner：左丘的内缘从没进过车道表（duneLanes.innerL 只剩
           * duneInnerX 的值，没有输入框的裸地面就是 null），铲车路线退化成从面左缘出发，把整座左丘当车道
           * 雪铲掉再倒到右丘脚（实测 13824 质量的左丘被铲平、右丘堆到 143px）。质量赠种按语义键只发生一次，不受影响。 */
          if (!duneSeeds) duneSeeds = [];
          duneSeeds.push({ idx: nb2, pile: np, targets: dTargets, side: dSide, inner: dInner });
        }
        np.shapeDune(dTargets, false);   /* 容量先行：迁移的旧丘质量才装得下 */
      }
    }
    var previous = piles.map(function (pile) { return pile.snapshot(); });
    var upcoming = next.map(function (pile) { return pile.snapshot(); });
    var nextRanges = makeRanges(next), mapping = [], oldCapsule = surfaceRoles.map(function (role) { return role === "capsule"; });
    var nextLedges = surfaces.map(function (surface) { return surface.kind === "ledge"; });
    var oldTrees = trees, oldGifts = gifts, oldDrop = treeDrop, oldQueue = eventQueue;
    /* Semantic key: role+subtype+pane+layer. When React remounts a timeline node the host adapter
     * assigns a new DOM-identity id (timeline.N.*); snow must still migrate to the same logical
     * surface instead of being retired (GOAL §3 "stable ID ... not a new surfaceId per DOM update"). */
    function semanticKey(surface) {
      if (!surface) return null;
      return [surface.role || (surface.kind === "capsule" ? "capsule" : surface.kind === "ledge" ? "composer" : "ground"),
        surface.subtype || "", surface.paneKey || "", surface.layerKey || surface.role || ""].join("|");
    }
    /* 两阶段（SnowFX v2.1 R2 · V07）：先给每个旧面保留合法的精确匹配（id＋epoch 相同），再让剩下的旧面按语义键
     * 一对一迁移。以前单遍里边算边占：两个同语义的邻近旧面 A、B，新几何里只剩 B 时，排在前面的 A 会先按语义
     * 抢走 B 的目标，B 随后又精确命中同一个目标——两份雪叠进同一个新面（凭空多出一份）。 */
    var usedTargets = {}, exact = [], i, j, target;
    for (i = 0; i < previous.length; i++) {
      target = -1;
      for (j = 0; j < upcoming.length; j++) {
        if (nextRanges[j].x1 > nextRanges[j].x0 && previous[i].id === upcoming[j].id && previous[i].epoch === upcoming[j].epoch) { target = j; break; }
      }
      exact.push(target);
      if (target >= 0) usedTargets[target] = true;
    }
    for (i = 0; i < previous.length; i++) {
      var old = previous[i];
      target = exact[i];
      if (target < 0) {
        var oldKey = semanticKey(previous[i]);
        for (j = 0; j < upcoming.length; j++) {
          if (usedTargets[j] || nextRanges[j].x1 <= nextRanges[j].x0) continue;
          if (semanticKey(surfaces[j]) !== oldKey) continue;
          /* Only treat as the same logical surface when geometry is close enough to be a remount
           * of the same node (a real layout move > 24px is handled by the spill rule below). */
          if (Math.abs(old.x0 - upcoming[j].x0) > 24 || Math.abs(old.baseY - upcoming[j].baseY) > 24) continue;
          target = j; usedTargets[j] = true; break;
        }
      }
      mapping.push(target);
      historicCapLoss += piles[i].ledger().capLoss;
      /* Carry grown mound caps onto the new geometry before importing snow, otherwise a
       * remount/resize would clip the drift that the reference keeps. */
      if (target >= 0) zuSnowCarryCaps(old, upcoming[target], next[target], maxDepth);
      for (var k = 0; k < old.heights.length; k++) {
        var left = old.binEdges ? old.binEdges[k][0] : old.x0 + k * old.binWidth;
        var right = old.binEdges ? old.binEdges[k][1] : (k === old.heights.length - 1 ? old.x1 : left + old.binWidth);
        /* F11：按质量迁移——压实过的列密度 >1，只按面积搬会凭空丢雪（账本误差）；密度随雪一起带到新面。 */
        var oldRho = old.density && Number.isFinite(old.density[k]) ? old.density[k] : 1;
        var mass = old.heights[k] * (right - left) * (bodyOn ? oldRho : 1);
        if (!mass) continue;
        if (target < 0 || !accumulationEnabled || (!ledgeSnow && nextLedges[target])) { retire(mass, "migrate-no-target"); continue; }
        if (Math.abs(old.x0 - upcoming[target].x0) > 24 || Math.abs(old.baseY - upcoming[target].baseY) > 24) {
          var spill = mass * 0.1;
          /* SnowTale release (SnowScene.swift:414-438): the shaken-off share becomes visible
           * falling clumps instead of vanishing into the ledger. Bounded by the clump budget. */
          if (spill > 0.5 && clumps.length < 64) {
            var clumpX = (left + right) * 0.5, clumpY = old.baseY - old.heights[k];
            pushClump(clumpX, clumpY, (upcoming[target].x0 - old.x0) * 0.4 + rand(-40, 40), rand(40, 140), rand(1.4, Math.min(3.6, 1.4 + spill * 0.04)));
          }
          retire(spill, "migrate-spill"); mass -= spill;
        }
        var clippedLeft = Math.max(left, nextRanges[target].x0), clippedRight = Math.min(right, nextRanges[target].x1);
        if (!(clippedRight > clippedLeft)) { retire(mass, "migrate-empty-clip"); continue; }
        var retained = mass * ((clippedRight - clippedLeft) / (right - left));
        retire(Math.max(0, mass - retained), "migrate-out-of-bounds");
        var loss = next[target].importSegment(clippedLeft, clippedRight, retained, bodyOn ? oldRho : 1);
        if (loss === null) retire(retained, "migrate-import-null");
        else retire(loss, "migrate-import-reject");
      }
    }
    /* 雪丘落种（goal 7.2/7.6）：每个地面身份只赠种一次（duneSeeded 记账）——重排不重复生成初始质量，
     * 旧丘质量经迁移带走；被挖掉的坑不靠重播回填（只能等真实降雪）。首次 setGeometry 与构造同面的
     * 精确映射也覆盖（此时迁移是空搬运，赠种照常发生）。初始质量显式记入 input（pile 侧同步记
     * spawned），账本 error 仍闭合（input＝进入系统的全部雪量，含初始 endowed，等价 initialMass 字段）。
     * 车道内缘一并登记给铲车路线。 */
    duneLanes = []; dunePlanTargets = []; dunePlanSides = [];
    if (duneSeeds) for (var ds = 0; ds < duneSeeds.length; ds++) {
      var dSeed = duneSeeds[ds], dSnap = dSeed.pile.snapshot();
      if (!duneLanes[dSeed.idx]) duneLanes[dSeed.idx] = { innerL: dSeed.pile.duneInnerX("left"), innerR: dSeed.pile.duneInnerX("right") };
      duneLanes[dSeed.idx][dSeed.side === "left" ? "innerL" : "innerR"] = dSeed.inner;   /* 规划的有效内缘（含裸地面退化值） */
      dunePlanTargets[dSeed.idx] = dSeed.targets;
      if (!dunePlanSides[dSeed.idx]) dunePlanSides[dSeed.idx] = [];
      dunePlanSides[dSeed.idx].push(dSeed.side);
      /* SnowFX 5.2：按语义键记账（角色｜子类型｜窗格｜层＋同语义面里按左缘排序的名次），不按 DOM 身份 id——React 重挂
       * timeline 会换 id，以前每次重挂都把被用户挖掉的丘补回设计形状。键里不带坐标：窗口变宽变窄是同一个面、名次不变，
       * 旧丘质量经迁移带走，容量已按新轮廓抬高、缺口交给真实降雪，不再送一份（否则每改一次窗口大小就凭空多出一整座丘）。
       * 名次把同一窗格里的左右两块地面分开（只按语义键会把右丘当成「已赠种」）。 */
      var dSeedKey = semanticKey(surfaces[dSeed.idx]), dRank = 0;
      for (var drk = 0; drk < surfaces.length; drk++) {
        if (drk !== dSeed.idx && semanticKey(surfaces[drk]) === dSeedKey && upcoming[drk].x0 < upcoming[dSeed.idx].x0 - 1e-6) dRank++;
      }
      dSeedKey += "#" + dRank;
      if (duneSeeded.has(dSeedKey)) continue;
      duneSeeded.add(dSeedKey);
      var seededMass = dSeed.pile.shapeDune(dSeed.targets, true);
      if (seededMass > 0) { feed(seededMass, "dune-seed"); occupancyDirty = true; }
    }
    for (var f = flakes.length - 1; f >= 0; f--) {
      var nextRegion = mapping[flakes[f].region];
      if (nextRegion < 0) { retire(flakes[f].mass, "migrate-flake-no-region"); flakes.splice(f, 1); }
      else flakes[f].region = nextRegion;
    }
    for (var b = balls.length - 1; b >= 0; b--) {
      var ball = balls[b], ballRegion = mapping[ball.region], radius = Math.sqrt(ball.mass / (Math.PI * 0.7));
      var attached = ball.grounded || ball.supportId !== null;
      var bx = ballRegion >= 0 && attached ? ball.x + upcoming[ballRegion].x0 - previous[ball.region].x0 : ball.x;
      var top = ballRegion >= 0 ? next[ballRegion].topAt(bx) : null;
      if (ballRegion < 0 || bx < nextRanges[ballRegion].x0 || bx > nextRanges[ballRegion].x1 ||
          top === null || top < radius || top > height) { retire(ball.mass, "migrate-ball-no-spot"); balls.splice(b, 1); }
      else {
        if (attached && !ball.grounded) ball.y += upcoming[ballRegion].baseY - previous[ball.region].baseY;
        ball.region = ballRegion; ball.x = bx; if (ball.grounded) ball.y = top - radius;
        ball.stableSteps = 0;
      }
    }
    var placedSnowmen = [];
    for (var n = snowmen.length - 1; n >= 0; n--) {
      var man = snowmen[n], manRegion = mapping[man.region];
      var radii = man.masses.map(function (mass) { return Math.sqrt(mass / (Math.PI * 0.7)); });
      /* 拖放落下途中的雪人（§13 松手后掉向正下方的面）：自己的面还在就接着落到那个面上（走拖放落地通道，完整保留不碎）；
       * 面没了清掉落下目标，按下面的常规规则重新安顿。 */
      var dropX = manRegion >= 0 ? Math.max(nextRanges[manRegion].x0 + 9, Math.min(nextRanges[manRegion].x1 - 9, man.x + upcoming[manRegion].x0 - previous[man.region].x0)) : man.x;
      var dropTop = manRegion >= 0 ? next[manRegion].topAt(dropX) : null;
      if (man.dragFall && dropTop !== null && nextRanges[manRegion].x1 > nextRanges[manRegion].x0) {
        var dropY = man.bottomY + upcoming[manRegion].baseY - previous[man.region].baseY;
        man.region = manRegion; man.x = dropX;
        if (dropTop >= dropY) man.dragFall = { vy: man.dragFall.vy, target: dropTop }; else man.bottomY = dropTop;
        placedSnowmen.push(man);
        continue;
      }
      man.dragFall = null;
      var foot = man.bottomY + radii[0];
      var manX = manRegion >= 0 ? man.x + upcoming[manRegion].x0 - previous[man.region].x0 : man.x;
      /* SnowTale: when the supporting surface disappears the whole stack drops intact and lands
       * on the nearest legal lower surface (SnowScene.swift:1156-1160 keepStack drop). Pick that
       * surface here instead of retiring the stack outright. */
      if (manRegion < 0 && oldCapsule[man.region]) { man.reland = true; continue; }   /* 站在胶囊上、胶囊被撤掉：换上新几何后从原地重新找落点（见下） */
      if (manRegion < 0) {
        var fallback = -1, fallbackTop = Infinity;
        for (var fr = 0; fr < next.length; fr++) {
          if (!nextLedges[fr] && !accumulationEnabled) continue;
          if (manX < nextRanges[fr].x0 || manX > nextRanges[fr].x1) continue;
          var fTop = next[fr].topAt(manX);
          if (fTop !== null && fTop >= foot && fTop >= nextRanges[fr].top && fTop <= nextRanges[fr].bottom && fTop < fallbackTop) { fallbackTop = fTop; fallback = fr; }
        }
        if (fallback < 0) { retire(man.mass, "migrate-snowman-no-fallback"); snowmen.splice(n, 1); continue; }
        manRegion = fallback;
        man.falling = true; man.vy = 0; man.fallStartY = man.bottomY;
      }
      if (manRegion >= 0 && nextLedges[manRegion]) {
        var shiftedX = safeSnowmanXIn(next[manRegion], nextRanges[manRegion], manX, radii, placedSnowmen.filter(function (m) { return m.region === manRegion; }));
        if (shiftedX === null) { breakFallingSnowman(man, foot, next, nextRanges, nextLedges); snowmen.splice(n, 1); continue; }
        manX = shiftedX;
      }
      var manTop = manRegion >= 0 ? next[manRegion].topAt(manX) : null;
      var liftedOntoStep = manRegion >= 0 && nextLedges[manRegion] && next[manRegion].snapshot().raised &&
        manX >= next[manRegion].snapshot().raised.left && manX <= next[manRegion].snapshot().raised.right && manTop < foot;
      if (manRegion < 0 || manX < nextRanges[manRegion].x0 || manX > nextRanges[manRegion].x1 || manTop === null ||
          manTop > height || (!liftedOntoStep && manTop - foot > radii[0]) || manTop - 2 * (radii[0] + radii[1] + radii[2]) < 0) {
        if (manRegion < 0 || manTop === null) { retire(man.mass, "migrate-snowman-no-region"); snowmen.splice(n, 1); }
        /* Surface moved/sank but a legal lower surface still exists: keep the stack intact and
         * let the fixed-step falling branch carry it down (SnowTale keepStack drop). */
        else { man.region = manRegion; man.x = manX; man.falling = true; man.vy = 0; man.fallStartY = man.bottomY; placedSnowmen.push(man); }
      }
      else { man.region = manRegion; man.x = manX; man.bottomY = manTop - radii[0]; placedSnowmen.push(man); }
    }
    piles = next; ranges = nextRanges; ledges = nextLedges;
    /* SnowFX 5.2 R2：面集合换了一代——雪檐与雪崩记的列下标全部作废：雪檐上的质量落回新雪面的同一位置，雪崩清空
     * （滑移中的雪本来就还在各列里，只是不再推进）。 */
    settleCornice("geometry-cornice"); avalanche.reset(); plowSurfaces = plowSurfacesOf(surfaces, width); plow = null; plowClock = 0; plowChain = []; sleigh = null; sleighClock = 0; meteors = []; meteorClock = 0; cannons = []; occupancyDirty = true;
    /* R2-P1A: roles/allowed/subtypes must follow the NEW surface order, otherwise a capsule that
     * appears/disappears/reorders at runtime is matched against stale indices (auto trigger, buddy
     * eligibility and vehicle gates would all read the wrong surface). */
    surfaceRoles = surfaces.map(function (surface) {
      return typeof surface.role === "string" ? surface.role : (surface.kind === "capsule" ? "capsule" : (surface.kind === "ledge" ? "composer" : "ground"));
    });
    surfaceSubtypes = surfaces.map(function (surface) { return typeof surface.subtype === "string" ? surface.subtype : null; });
    surfaceAllowed = surfaces.map(function (surface) { return surface.allowed || null; });
    surfacePane = surfaces.map(function (surface) { return surface.paneKey || null; });
    surfaceIds = surfaces.map(function (surface) { return surface.id; });
    surfaceEpochs = surfaces.map(function (surface) { return surface.epoch; });
    surfaceOccluders = surfaces.map(function (surface) { return Array.isArray(surface.occluders) ? surface.occluders : []; });
    clusterMemo = null;
    geometryGen++;
    /* 站在胶囊上的雪人遇上胶囊被撤掉：在新几何上从原地按掉落规则重新找落点（fallSpot），走拖放落地通道（完整不碎）。
     * 用户雪人哪儿都站不下也不丢——和用户树一样落到同一个窗格的第一个非胶囊面上；自动雪人才归还雪量 */
    snowmen = snowmen.filter(function (man) {
      if (!man.reland) return true;
      man.reland = false;
      var radii = man.masses.map(function (mass) { return Math.sqrt(mass / (Math.PI * 0.7)); });
      /* 起点取脚底再让 3px：它站在那颗胶囊的雪面上，脚下这一层要算「在下面」；先落位的同类已带着新面号、新位置，照常让位 */
      var free = function (region, x) {
        return !snowmen.some(function (t) { return t !== man && t.region === region && Math.abs(t.x - x) < 30; });
      };
      var spot = fallSpot(man.x, man.bottomY + radii[0] - 3, free, radii[0], 2 * (radii[0] + radii[1] + radii[2]), mapping);
      if (!spot && man.user === true) {
        /* 同窗格重锚：只往下落——还站在原来的横向位置上（夹进那个面的范围），让开同类的其它雪人；让不开这一行的胶囊投影就先待在这儿，对账再处理。
         * 面在它原来站的位置上头就不去（摆件不往上跳） */
        var oldPane = previous[man.region].paneKey || null, foot = man.bottomY + radii[0];
        for (var su = 0; su < upcoming.length && !spot; su++) {
          if (surfaceRoles[su] === "capsule" || ranges[su].x1 <= ranges[su].x0 || (surfaces[su].paneKey || null) !== oldPane) continue;
          var sx = Math.max(ranges[su].x0 + 9, Math.min(ranges[su].x1 - 9, man.x)), fx = landingX(su, sx, free);
          if (fx !== null) sx = fx;
          if (pileSurfaceTop(su, sx) < foot - 2) continue;
          spot = { region: su, x: sx, plantY: pileSurfaceTop(su, sx) };
        }
      }
      if (!spot) { retire(man.mass, "snowman-drop-no-spot"); return false; }
      man.region = spot.region; man.x = spot.x; man.dragFall = { vy: 0, target: spot.plantY };
      return true;
    });
    /* 用户树跟着面走（SnowFX v2.1 R2 · D「用户物件不丢」）：原来的面还在就随面平移、夹进新的支撑区间；面没了只在
     * 同一个 pane 里重锚（与分配器对用户摆件的规则一致），本 pane 没有面了才释放。以前几何一变用户加的树、拖过的树
     * 会随自动树重排一起消失。 */
    var relandedTrees = [];   /* 这一轮已经重新落位的用户树的新位置（旧数组里还是旧面号、旧位置） */
    trees = trees.filter(function (tree) { return tree.user === true && tree.removingT === undefined; }).map(function (old) {
      var region = mapping[old.region], tsc = old.scale || old.baseScale || 0.84;
      var lost = region < 0;                             /* 原来的面没了（胶囊、时间线台阶都算）：要重新找地方站 */
      var gone = lost && oldCapsule[old.region];         /* 站在胶囊上、胶囊被撤掉：先从原地按掉落规则找 */
      /* 让位比对的是新几何的面号与位置（旧数组里的树还带着旧面号、旧位置——面还在的树会跟着窗格平移、再夹进新的面范围，
       * 两步都算上才与它真正的落位一致）；本轮已经重新落位的树在新数组里，另记一份 */
      var treeFree = function (r2, x2) {
        return !trees.some(function (t) {
          if (t.id === old.id || t.user !== true || t.removingT !== undefined || mapping[t.region] !== r2) return false;
          return Math.abs(Math.max(ranges[r2].x0 + 9, Math.min(ranges[r2].x1 - 9, t.x + upcoming[r2].x0 - previous[t.region].x0)) - x2) < 24;
        }) &&
          !relandedTrees.some(function (t) { return t.region === r2 && Math.abs(t.x - x2) < 24; });
      };
      if (gone) {   /* 从原地按掉落规则重新找落点、落过去 */
        var rspot = fallSpot(old.x, old.baseY - 1, treeFree, 24 * tsc, 80 * tsc, mapping);
        if (rspot) { relandedTrees.push({ region: rspot.region, x: rspot.x }); return Object.assign({}, old, { region: rspot.region, x: rspot.x, fallV: 0, targetBaseY: rspot.plantY }); }
        /* 哪儿都站不下：走下面的同窗格重锚，用户树不丢 */
      }
      if (region < 0) {
        for (var u = 0; u < upcoming.length && region < 0; u++) {
          if (nextRanges[u].x1 > nextRanges[u].x0 && (surfaces[u].paneKey || null) === (previous[old.region].paneKey || null)) region = u;
        }
        if (region < 0) return null;
      }
      var tx = Math.max(ranges[region].x0 + 9, Math.min(ranges[region].x1 - 9, gone ? old.x : old.x + upcoming[region].x0 - previous[old.region].x0));
      if (lost) {   /* 重锚到的这一位同样让开本轮已经落位的用户树与胶囊投影：胶囊没了的、台阶没了的，几棵树一起走到这里也不会叠到同一个点 */
        var freeX = landingX(region, tx, treeFree);
        if (freeX !== null) tx = freeX;
        relandedTrees.push({ region: region, x: tx });
      }
      if (draggedTree && draggedTree.id === old.id) { draggedTree.origX = tx; draggedTree.origBaseY = piles[region].topAt(tx) + ZU_TREE_ROOT_SINK; draggedTree.origRegion = region; }
      return Object.assign({}, old, { region: region, x: tx, baseY: piles[region].topAt(tx) + ZU_TREE_ROOT_SINK, fallV: undefined, targetBaseY: undefined });
    }).filter(Boolean);
    syncDecor();
    var treeSettings = treeConfig, oldGiftQueue = giftQueue;
    treeConfig = { enabled: false, placement: treeSettings.placement, gifts: treeSettings.gifts };
    treeDrop = null; eventQueue = []; gifts = [];
    configureTrees(treeSettings);   /* 走「档位变化」分支会清空礼物队列：几何热迁移不是关礼物，下面把未决意图接回来 */
    trees.forEach(function (tree) {
      var oldTree = oldTrees.find(function (item) { return item.id === tree.id && item.epoch === tree.epoch; });
      if (oldTree) {
        tree.growth = oldTree.growth; tree.clock = oldTree.clock; tree.hungGifts = oldTree.hungGifts ? oldTree.hungGifts.slice() : [];
        /* SnowFX v2.1 R2 · D：目标尺寸按新几何重算——面变窄后长成的树不得超过该 pane 给它的余量，变窄时被封顶的树放大后继续长。 */
        tree.targetScale = treeTargetScale(tree);
        tree.scale = Math.min(oldTree.scale || tree.baseScale, tree.targetScale);
      }
    });
    if (treeSettings.gifts) giftQueue = oldGiftQueue;   /* 同代同 pane 的未决意图保留（来源面换了代的，重试时由 intentX 作废） */
    if (treeSettings.gifts) {   /* 礼物不依赖树（雪橇撒礼只看礼物开关）：落地礼物与未决意图同一口径恢复（独立审查 r2-lifecycle F2） */
      oldGifts.forEach(function (gift) {
        var region = mapping[gift.region];
        if (region < 0) return;
        var x = gift.x + upcoming[region].x0 - previous[gift.region].x0;
        var y = gift.y + upcoming[region].baseY - previous[gift.region].baseY;
        /* 用户拖放过的礼物是用户摆件：越出支撑区间就夹回来；自动礼物越界照旧不恢复。 */
        if (gift.user === true) x = Math.max(ranges[region].x0 + 3, Math.min(ranges[region].x1 - 3, x));
        if (x < ranges[region].x0 + 3 || x > ranges[region].x1 - 3 || y < 3 || y > height - 3) return;
        var copy = Object.assign({}, gift, { region: region, x: x, slotX: gift.slotX === undefined ? undefined : x + gift.slotX - gift.x, y: y, carried: false, resting: gift.resting, vy: 0, vx: 0 });
        if (gift.slotX !== undefined) {
          /* 有位的礼物在新几何上重新验位（SnowFX v2.1 R2 · P）：支撑区间、遮挡、间隔与预算都变了，槽位交回分配器
           * 重选；新几何上没有合法槽位就不再恢复（它不是用户摆件）。 */
          decor.remove("gift." + gift.id);
          var spot = decor.place({ id: "gift." + gift.id, kind: "gift", region: region, x: copy.slotX, half: GIFT_HALF, seed: (gift.id * 2654435761) >>> 0 });
          if (!spot.ok) return;
          copy.x = spot.x + (gift.x - gift.slotX); copy.slotX = spot.x;
        }
        gifts.push(copy);
      });
      if (oldDrop && trees.some(function (tree) { return tree.id === oldDrop.id && tree.growth >= 3; })) treeDrop = oldDrop;
      eventQueue = oldQueue.filter(function (event) { return event.type === "tree" && trees.some(function (tree) { return tree.id === event.id && tree.growth >= 3; }); }).slice(0, 2);
    }
    if (buddiesEnabled) syncBuddiesToGeometry(mapping, previous);
    if (automatic) configure(automatic);
    enforceDecorBudget();
    /* 几何重排收尾必定再跑一次地面立件落位：上面 configureTrees 里的那次在礼物恢复与预算复核之前，
     * 恢复的礼物可能把 pane 顶满、复核又可能逐出路灯／篝火——没有这次重放就整轮换代后再也不回来
     * （真机复验 4.1：多次视口切换后 decor.campfire／lamps 恒 0）。 */
    syncGroundDecor();
    geometryKey = nextKey;
    return true;
  }
  /* 只换能力不换几何（SnowFX v2.1 R2 · V08）：面的 id／epoch／矩形与当前一一相同时就地刷新权限，不重建雪面、
   * 不清铲车／雪橇；任何一项对不上返回 false，由调用方走 setGeometry。 */
  function setSurfaceAllowed(surfaces) {
    if (!Array.isArray(surfaces) || surfaces.length !== piles.length) return false;
    for (var i = 0; i < surfaces.length; i++) {
      var s = surfaces[i], role = typeof s.role === "string" ? s.role : (s.kind === "capsule" ? "capsule" : (s.kind === "ledge" ? "composer" : "ground"));
      if (s.id !== surfaceIds[i] || s.epoch !== surfaceEpochs[i] || (s.kind === "ledge") !== ledges[i] || role !== surfaceRoles[i] ||
          (typeof s.subtype === "string" ? s.subtype : null) !== surfaceSubtypes[i] || (s.paneKey || null) !== surfacePane[i]) return false;   /* paneKey 也必须一致（独立审查 r1-geometry P3-5） */
    }
    for (var k = 0; k < surfaces.length; k++) {
      var allowed = surfaces[k].allowed || null;
      surfaceAllowed[k] = allowed;
      piles[k].allow(allowed);
    }
    return true;
  }
  function emit() {
    if (!automatic) return;
    /* A scheduled meteor borrows one global particle slot; do not top the lane back up past it. */
    if (flakes.length + meteors.length >= windowLimit) return false;
    var counts = emitCounts, total = 0;   /* 复用的分区计数（≤16 面），不再每次 map＋forEach 分配 */
    counts.fill(0);
    for (var ci = 0; ci < flakes.length; ci++) counts[flakes[ci].region]++;
    /* W4：情景模式下分区配额按「目标／手动配额和」比例缩放（sceneQuotaScale 每步在 fixedStep 里更新，
     * legacy 恒 1——乘积与旧值逐位相同）；blizzard 临时 ×1.6 的既有节拍保持在其后。 */
    var quotaScale = (blizzardT > 0 ? 1.6 : 1) * sceneQuotaScale;
    var region = -1, fill = Infinity;
    for (var i = 0; i < quotas.length; i++) {
      var q = Math.min(regionLimit, Math.ceil(quotas[i] * quotaScale));
      total += q;
      if (counts[i] < q && counts[i] / q < fill) { region = i; fill = counts[i] / q; }
    }
    if (region < 0) { if (total) seeded = true; return; }
    var a = random(), b = random(), c = random();
    if (a === null || b === null || c === null) return;
    /* SnowTale parity (SnowScene.swift:359-375): crystal roll 75% near / 35% middle / 0% far.
     * Visual node is size*2.2*(crystal 1.95 / grain 1.25) in the reference; B1 keeps the documented
     * H24 adaptation (2.0x, crystal 1.3 / grain 1.0) so the 1.05x default stays readable over text.
     * SnowFX v2（CP2 S2，DESIGN「远雪小慢淡、近雪稀疏有旋转」）：层次配比由参考的 28/34/38%
     * 改为 55/35/10%——大颗近雪从近四成降到一成；中层的晶体抽取相应提到 55%，可见晶体占比
     * 保持在 12–35% 的既定区间（近层变稀后 35% 会掉到 11%）。 */
    var pick = random(), layer = pick === null ? 0 : pick < ZU_SNOW_LAYER_SPEC[0].share ? 0 : pick < ZU_SNOW_LAYER_SPEC[1].share ? 1 : 2;
    if (layer === 2 && renderTier >= 2) layer = 1;   /* 阶梯「近雪」档：近层不再出生，名额让给中层 */
    nextLayer = layer;
    var spec = ZU_SNOW_LAYER_SPEC[layer];
    var radius = (spec.size[0] + (spec.size[1] - spec.size[0]) * c) * automatic.flakeSize;
    var speedRoll = random();
    /* Decoupled visual traits chosen once at birth via visRand() */
    var isCrystal = (layer === 2 && visRand() < 0.75) || (layer === 1 && visRand() < 0.55);
    var vKind = isCrystal ? "crys" : layer === 0 ? "soft" : "floc";
    var variant = vKind === "soft" ? Math.floor(visRand() * 4) : vKind === "floc" ? Math.floor(visRand() * 6) : Math.floor(visRand() * 4);
    /* Visual node (ADAPTED, see layerSpec note): 2.0x base with crystal 1.3 / grain 1.0. */
    var diameter = (spec.size[0] + (spec.size[1] - spec.size[0]) * c) * automatic.flakeSize * 2.0 * (isCrystal ? 1.3 : 1.0);
    var alphaBase = spec.alpha[0] + (spec.alpha[1] - spec.alpha[0]) * visRand();
    var tau = spec.tau[0] + (spec.tau[1] - spec.tau[0]) * visRand();
    var tumbleSpeed = layer === 0 ? 0 : (0.55 + visRand() * 1.15) * (visRand() < 0.5 ? -1 : 1);
    var tumbleQ = 0.42 + visRand() * 0.30;
    var rotSpeed = layer === 0 ? 0 : (0.18 + visRand() * 0.48) * (visRand() < 0.5 ? -1 : 1);
    var lane = ranges[region];
    var cornerBias = cornerSnow && random() < 0.18;
    var xFrac = cornerBias ? (a < 0.5 ? a * 0.24 : 1 - (1 - a) * 0.24) : a;
    if (spawnCdf) xFrac = sampleWeighted(xFrac);
    var x, y;
    if (snowViewport) {
      /* Spawn across the full authorized ZCode content viewport so mid-window gaps
       * receive continuous snowfall while upwind replenishment feeds wind drift. */
      x = snowViewport.x + xFrac * snowViewport.width;
      var svBottom = Math.min(height - 2, snowViewport.y + snowViewport.height);
      var svTop = snowViewport.y;
      if (seeded && Math.abs(automatic.wind) > 0.18 && visRand() < 0.22) {
        x = automatic.wind > 0 ? snowViewport.x + 1 : snowViewport.x + snowViewport.width - 1;
        y = svTop + b * Math.max(1, svBottom - svTop);
      } else {
        y = svTop + (seeded ? 0 : b * Math.max(1, svBottom - svTop));
      }
    } else {
      x = lane.x0 + xFrac * (lane.x1 - lane.x0);
      var seedBottom = Math.min(lane.seedHeight, piles[region].floorAt(x) - maxDepth);
      if (piles[region].floorAt(x) <= lane.top) return;
      y = lane.top + (seeded ? 0 : b * Math.max(0, seedBottom - lane.top));
    }
    var targetVy = (spec.speed[0] + (spec.speed[1] - spec.speed[0]) * (speedRoll === null ? 0.5 : speedRoll)) * (automatic.fallSpeed || 1);
    var massMul = snowViewport ? (ledges[region] ? 2.1 : 0.95) : (ledges[region] ? 1.4 : 0.55);
    return spawn({ x: x, y: y,
      vx: automatic.wind * 150 * spec.wind, vy: targetVy, targetVy: targetVy,
      mass: Math.PI * radius * radius * massMul,
      radius: radius, sparkle: isCrystal, rotation: visRand() * 6.283,
      swayAmp: spec.sway[0] + (spec.sway[1] - spec.sway[0]) * visRand(),
      swayFreq: 0.6 + visRand() * 1.0, phase: visRand() * 6.283, windFactor: spec.wind,
      tau: tau, vKind: vKind, variant: variant, diameter: diameter,
      tumblePhase: visRand() * 6.283, tumbleSpeed: tumbleSpeed, tumbleQ: tumbleQ,
      rotSpeed: rotSpeed, alphaBase: alphaBase,
      visualRadius: Math.max(diameter, radius * 1.6), automatic: true, layer: layer, region: region });
  }
  function seedStatic() {
    if (!automatic || flakes.length) return false;
    var target = quotas.reduce(function (sum, quota) { return sum + quota; }, 0);
    for (var index = 0; index < target; index++) emit();
    seeded = flakes.length === target;
    if (buddiesEnabled && !buddies.length) spawnBuddies();
    return true;
  }
  /* Ground bottom-gap snow source: flakes that already descend inside the Composer's
   * horizontal shadow never reach the Ground ledge by falling straight down (the Composer captures
   * them first). SnowTale SnowScene.swift:1804-1808 deposits f.size*0.15 on the ground column
   * below the Dock *at the moment a flake lands on the Dock*. When a flake lands on
   * a Composer/Capsule surface, a bounded 15% share of its mass is deposited on the Ground column
   * directly below (if that column has real capacity). No timer, no invented snow.
   * （SnowFX 4.1 · F6：按 tick 调用的 depositGroundGap 自 1.2.1 起是空函数——全部逻辑早已落在下面的
   * depositGapShare 里——连同每步一次的空调用一并删除；真实雪源不变。） */
  /* Called from the landing branch: a flake that settles on a Composer/Capsule shares 15% of its
   * mass with the Ground column directly underneath (SnowTale f.size*0.15 on Dock landing). */
  function depositGapShare(landRegion, x, mass) {
    if (!accumulationEnabled || !(mass > 0) || !Number.isFinite(x)) return 0;
    if (isCapsuleRegion(landRegion) || !ledges[landRegion]) return 0;
    var shared = 0;
    for (var gi = 0; gi < piles.length; gi++) {
      if (gi === landRegion) continue;
      if (isCapsuleRegion(gi) || ledges[gi] || !acceptsSnow(gi)) continue;
      if (x < ranges[gi].x0 || x > ranges[gi].x1) continue;
      if (!(piles[gi].capAt(x) > 0.4)) continue;
      var gapMass = mass * 0.15;
      var deposited = piles[gi].deposit(x, gapMass, false);
      /* The flake's mass is already counted in `input` when it spawned; this is an internal
       * split of that same mass (15% to the gap column), not new snow. */
      if (deposited) { shared += gapMass; occupancyDirty = true; }
      if (traceOn) trace("ledge:" + landRegion, "ground:" + gi, gapMass, deposited ? gapMass : 0, 0, 0, 0, "gap-share");   /* SnowFX 5.2 R2：P1-05 的案发地——15% 分给正下方地面列 */
      /* SnowFX 5.2 R2 复核：这里与主循环（fixedStep 尾部）同一套护栏——裸 relax() 会在每次檐口落雪时
       * 越过铲斗线、补丁远端挡墙，并把雪崩正在滑移的接管区间当普通坡面再松弛一遍（接管的目的恰是
       * 不让 relax 两遍抹平、滑移可见）。smoothGapRidge 同理认接管区间（relaxZones 由上一行 relax 传入）。 */
      piles[gi].relax(plow && plow.region === gi ? plow.front : undefined, patchMgr.wallAt(gi), avalanche.ranges(gi));
      piles[gi].smoothGapRidge();
    }
    return shared;
  }
  /* SnowFX（主线程每帧预算）：物理步号——雪堆的最高雪沿缓存（pile.topCache）按它换代。 */
  var physStep = 0;
  /* 雪花触面（radius＝0）：每个面先过 zuSnowCrossingSkips 的快判，够不着这一步扫掠段的雪花不进 pile.crossing。 */
  function crossing(flake, nx, ny) {
    var first = null, x = flake.x, y = flake.y;
    for (var p = 0; p < piles.length; p++) {
      if (ledges[p] ? !ledgeSnow : !dockSnow) continue;
      if (zuSnowCrossingSkips(piles[p], physStep, x, y, nx, ny)) continue;
      var hit = piles[p].crossing(x, y, nx, ny);
      if (hit && (!first || hit.t < first.t)) first = { t: hit.t, x: hit.x, pile: piles[p] };
    }
    return first;
  }
  /* 一摞可以接多长：场景里球的总数上限是 20，32 足够走完最长的一摞（雪景 1.2.5 用户要求「可以无限叠加」——
   * 以前这里只走 12 步，摞到第 13 个就不算有依托了）。 */
  var STACK_CHAIN_MAX = 32;
  function anchored(ball) {
    var cursor = ball, steps = 0;
    while (cursor && !cursor.grounded && cursor.supportId !== null && steps++ < STACK_CHAIN_MAX) {
      cursor = balls.find(function (item) { return item.id === cursor.supportId; });
    }
    return !!cursor && cursor.grounded && steps <= STACK_CHAIN_MAX;
  }
  /* 摞在 ball 上的那个球（一个球只托一个）；没有返回 null。 */
  function rider(ball) {
    for (var ri = 0; ri < balls.length; ri++) if (balls[ri] !== ball && balls[ri].supportId === ball.id) return balls[ri];
    return null;
  }
  /* 摞着的球：搭在别的球上，或者托着别的球。 */
  function inStack(ball) { return ball.supportId !== null || rider(ball) !== null; }
  /* 打倒（雪景 1.2.5，用户要求「其他雪球扔过来可以打倒」）：从被撞的球起，把它和它上面的球一个个摘下来打飞。
   * 被撞的球拿到的速度 (vx, vy) 由撞击算出（tryKnock）。它托在地上或别的球上，所以总是先向上蹦开再横着飞，蹦得高低看撞击的轻重；
   * 越往上的球甩得越开、挑得越高（方向＝撞击推着被撞的球走的横向方向）。不取随机数，同一撞击结果相同。 */
  function topple(ball, vx, vy) {
    var side = Math.sign(vx) || 1, lift = Math.min(vy, 0) - (60 + 0.3 * Math.hypot(vx, vy)), cursor = ball, level = 0;
    while (cursor && level < STACK_CHAIN_MAX) {
      var next = rider(cursor), k = level++;
      cursor.supportId = null; cursor.grounded = false; cursor.airborne = true; cursor.thrown = false; cursor.placed = false; cursor.stableSteps = 0;
      cursor.fallStartY = cursor.y;
      cursor.vx = vx + side * (40 + 50 * k); cursor.vy = lift - 95 * k;
      var launch = Math.hypot(cursor.vx, cursor.vy);
      if (launch > 900) { cursor.vx *= 900 / launch; cursor.vy *= 900 / launch; }
      cursor = next;
    }
  }
  var KNOCK_SPEED = 200;
  /* 飞着的球撞上摞着的球：沿两球连线的撞击速度 ≥ KNOCK_SPEED 就打倒。用户挪位放下的球（placed）不打倒——放下去就是放上去；
   * 用户甩出去的球（thrown）撞上就砸散，其它飞着的球（弹弓／雪炮／被打飞的）带着剩下的速度继续走。
   * a、b 里一个是飞着的（撞的球），另一个是摞着的（被撞的球）；n 从 b 指向 a，relative＜0 是沿 n 靠近的速度。 */
  function tryKnock(a, b, ax, ay, bx, by, nx, ny, avx, avy, bvx, bvy, relative, resolved) {
    var mover = a.moving ? a : b, struck = a.moving ? b : a;
    if (!snowballsEnabled || !snowmenEnabled || !mover.moving || struck.moving || !(relative < -KNOCK_SPEED) ||
        mover.ball.placed === true || struck.ball.held || !inStack(struck.ball)) return false;
    var mvx = a.moving ? avx : bvx, mvy = a.moving ? avy : bvy, lx, ly;
    if ((struck === b ? -ny : ny) > 0.3) {
      /* 被撞的球托在下面，而这一下把它往下推：它钻不下去——往侧面崩开（轻重按它该分到的那一份撞击），撞的球按撞上不动的东西
       * 沿连线反弹（法向留 25%）并往另一侧偏开，两个球不在原地叠成一团。 */
      var share = 1.25 * -relative * mover.ball.mass / (mover.ball.mass + struck.ball.mass), side = Math.sign(mvx) || 1;
      lx = side * Math.max(120, 0.8 * share); ly = 0;
      var mvn = a.moving ? relative : -relative;   /* 撞的球沿 n 指向被撞球的速度分量 */
      mvx -= side * 120; mvx -= 1.25 * mvn * nx; mvy -= 1.25 * mvn * ny;
    } else {
      /* 撞击沿连线分给两个球（动量守恒、恢复系数 0.25）：撞的球反弹着继续走，被撞的球顺着撞击方向飞出去。 */
      var impulse = -1.25 * relative / (1 / a.ball.mass + 1 / b.ball.mass);
      var navx = avx + impulse / a.ball.mass * nx, navy = avy + impulse / a.ball.mass * ny;   /* a、b 各自的新速度（n 从 b 指向 a） */
      var nbvx = bvx - impulse / b.ball.mass * nx, nbvy = bvy - impulse / b.ball.mass * ny;
      mvx = a.moving ? navx : nbvx; mvy = a.moving ? navy : nbvy;      /* a、b 谁是撞的球看角色，不看数组下标 */
      lx = a.moving ? nbvx : navx; ly = a.moving ? nbvy : navy;
    }
    if (a.moving) { a.ball.x = ax; a.ball.y = ay; } else { b.ball.x = bx; b.ball.y = by; }
    topple(struck.ball, lx, ly);
    resolved[a.ball.id] = { remaining: 0 }; resolved[b.ball.id] = { remaining: 0 };   /* 这一步都不再走：下一步起按新速度飞 */
    for (var kc = 0; kc < 6; kc++) pushClump((ax + bx) / 2 + rand(-4, 4), (ay + by) / 2 + rand(-4, 4), rand(-90, 90), -rand(30, 120), rand(1.5, 3));
    /* 用户甩出去的球撞上就砸散（同「落到任何雪面都砸散」）：雪量回到落点的雪堆、出砸散粒子。它要是不散，会带着剩下的速度
     * 追着刚被打飞的球再撞一次，两个都是飞着的球，一挤在一起就会被碰撞解算的保守处理就地按停——真机上打倒就成了原地抖一下。 */
    if (mover.ball.thrown === true) {
      var mx = a.moving ? ax : bx, my = a.moving ? ay : by, mr = Math.sqrt(mover.ball.mass / (Math.PI * 0.7));
      if (!acceptsSnow(mover.ball.region) || !piles[mover.ball.region].deposit(mx, mover.ball.mass)) retire(mover.ball.mass, "ball-move-rejected");
      burstBall(mx, my, mr, mvx, mvy);
      occupancyDirty = true;
      balls.splice(balls.indexOf(mover.ball), 1);
      return true;
    }
    var speed = Math.hypot(mvx, mvy);
    if (speed > 900) { mvx *= 900 / speed; mvy *= 900 / speed; }
    mover.ball.vx = mvx; mover.ball.vy = mvy;
    return true;
  }
  /* Resolve at most one earliest swept contact per ball per fixed step. */
  function collideBalls() {
    if (balls.length < 2) return Object.create(null);
    var states = balls.map(function (ball) {
      var moving = !ball.held && !ball.grounded && ball.supportId === null;
      var vy = moving ? Math.min(900, ball.vy + 900 * stepSize) : 0;
      var dx = moving ? ball.vx * stepSize : 0, dy = moving ? vy * stepSize : 0;
      var radius = Math.sqrt(ball.mass / (Math.PI * 0.7)), floorTime = Infinity;
      if (moving) for (var p = 0; p < piles.length; p++) {
        var hit = piles[p].crossing(ball.x, ball.y + radius, ball.x + dx, ball.y + dy + radius, radius);
        if (hit && hit.x >= 0 && hit.x <= width && hit.top >= radius && hit.top <= height &&
            ball.y + radius + dy * hit.t <= height) floorTime = Math.min(floorTime, hit.t);
      }
      return { ball: ball, moving: moving, x: ball.x, y: ball.y, dx: dx, dy: dy, vy: vy, radius: radius, floorTime: floorTime };
    });
    var contacts = [];
    for (var i = 0; i < states.length; i++) for (var j = i + 1; j < states.length; j++) {
      var a = states[i], b = states[j];
      if ((!a.moving && !b.moving) || a.ball.region !== b.ball.region || a.ball.supportId === b.ball.id || b.ball.supportId === a.ball.id) continue;
      var px = a.x - b.x, py = a.y - b.y, dx = a.dx - b.dx, dy = a.dy - b.dy;
      var sum = a.radius + b.radius, c = px * px + py * py - sum * sum, approach = px * dx + py * dy;
      var squared = dx * dx + dy * dy;
      if (squared <= 1e-12 || approach >= 0 || c < -1e-7) continue;
      var discriminant = approach * approach - squared * c;
      if (discriminant < 0) continue;
      var t = Math.max(0, (-approach - Math.sqrt(discriminant)) / squared);
      if (t > 1 || t >= a.floorTime || t >= b.floorTime) continue;
      contacts.push({ a: a, b: b, t: t });
    }
    contacts.sort(function (a, b) { return a.t - b.t || a.a.ball.id - b.a.ball.id || a.b.ball.id - b.b.ball.id; });
    var resolved = Object.create(null);
    /* 打倒先于其它接触处理，只看最早的那一个接触：处理完就从清单里摘掉，剩下的接触照旧。 */
    if (contacts.length) {
      var c0 = contacts[0], fa = c0.a, fb = c0.b;
      var fax = fa.x + fa.dx * c0.t, fay = fa.y + fa.dy * c0.t, fbx = fb.x + fb.dx * c0.t, fby = fb.y + fb.dy * c0.t;
      var fnx = fax - fbx, fny = fay - fby, fd = Math.hypot(fnx, fny);
      if (fd > 1e-9) {
        fnx /= fd; fny /= fd;
        var favx = fa.moving ? fa.ball.vx : 0, favy = fa.vy, fbvx = fb.moving ? fb.ball.vx : 0, fbvy = fb.vy;
        if (tryKnock(fa, fb, fax, fay, fbx, fby, fnx, fny, favx, favy, fbvx, fbvy, (favx - fbvx) * fnx + (favy - fbvy) * fny, resolved)) contacts.shift();
      }
    }
    /* A shared collision participant makes the precomputed later trajectories
     * invalid. Freeze this step at the first contact instead of tunnelling. */
    var counts = Object.create(null);
    contacts.forEach(function (contact) {
      counts[contact.a.ball.id] = (counts[contact.a.ball.id] || 0) + 1;
      counts[contact.b.ball.id] = (counts[contact.b.ball.id] || 0) + 1;
    });
    if (contacts.length > 1) {
      var earliest = contacts[0].t;
      states.forEach(function (item) {
        if (!item.moving || !counts[item.ball.id]) return;
        item.ball.x = item.x + item.dx * earliest; item.ball.y = item.y + item.dy * earliest;
        item.ball.vx = 0; item.ball.vy = 0; resolved[item.ball.id] = { remaining: 0 };
      });
      return resolved;
    }
    contacts.forEach(function (contact) {
      var a = contact.a, b = contact.b;
      if (resolved[a.ball.id] || resolved[b.ball.id]) return;
      var ax = a.x + a.dx * contact.t, ay = a.y + a.dy * contact.t;
      var bx = b.x + b.dx * contact.t, by = b.y + b.dy * contact.t;
      var nx = ax - bx, ny = ay - by, distance = Math.hypot(nx, ny);
      if (!(distance > 1e-9)) return;
      nx /= distance; ny /= distance;
      var avx = a.moving ? a.ball.vx : 0, avy = a.vy, bvx = b.moving ? b.ball.vx : 0, bvy = b.vy;
      var relative = (avx - bvx) * nx + (avy - bvy) * ny;
      if (!(relative < 0)) return;
      /* SnowTale stackTarget on a ball-to-ball contact (SnowScene.swift:813-826): a falling ball
       * that meets a grounded ball from above (dy in (0, c.r+b.r+30), dx < c.r*0.9+b.r*0.3)
       * snaps onto it instead of bouncing off. Without this the same-axis case never reaches
       * the floor-landing stackTarget branch. */
      if (snowballsEnabled && snowmenEnabled) {
        var falling = a.moving && !a.ball.grounded ? a : (b.moving && !b.ball.grounded ? b : null);
        /* 接得住球的是一摞的顶球（地上单独的球、或者链到第 N 个的顶上那个）；撞在摞中间的球不算从上方来。 */
        var resting = !a.moving && anchored(a.ball) && !rider(a.ball) ? a : (!b.moving && anchored(b.ball) && !rider(b.ball) ? b : null);
        if (falling && resting && falling.ball.region === resting.ball.region &&
            Math.abs(falling.x - resting.x) < resting.radius * 0.9 + falling.radius * 0.3) {
          var sdx = Math.abs(falling.x - resting.x), sdy = Math.abs(falling.y - resting.y);
          if (sdy > 0 && sdy < resting.radius + falling.radius + 30) {
            falling.ball.x = resting.x; falling.ball.y = resting.y - resting.radius - falling.radius * 0.82;
            falling.ball.vx = 0; falling.ball.vy = 0; falling.ball.grounded = true;
            if (stackBall(falling.ball.id, resting.ball.id)) return;
            falling.ball.grounded = false;
          }
        }
      }
      var invA = a.moving ? 1 / a.ball.mass : 0, invB = b.moving ? 1 / b.ball.mass : 0;
      var impulse = -1.25 * relative / (invA + invB);
      if (a.moving) { a.ball.x = ax; a.ball.y = ay; a.ball.vx = avx + impulse * invA * nx; a.ball.vy = avy + impulse * invA * ny; }
      if (b.moving) { b.ball.x = bx; b.ball.y = by; b.ball.vx = bvx - impulse * invB * nx; b.ball.vy = bvy - impulse * invB * ny; }
      [a, b].forEach(function (item) {
        if (!item.moving) return;
        var speed = Math.hypot(item.ball.vx, item.ball.vy);
        if (speed > 900) { item.ball.vx *= 900 / speed; item.ball.vy *= 900 / speed; }
      });
      var unsafe = [a, b].some(function (item) {
        if (!item.moving) return false;
        return states.some(function (other) {
          if (other === a || other === b || other.ball.region !== item.ball.region || other.floorTime <= contact.t) return false;
          var ox = other.x + other.dx * contact.t, oy = other.y + other.dy * contact.t;
          var px = item.ball.x - ox, py = item.ball.y - oy;
          var dx = (item.ball.vx * stepSize - other.dx) * (1 - contact.t);
          var dy = (item.ball.vy * stepSize - other.dy) * (1 - contact.t);
          var radius = item.radius + other.radius, c = px * px + py * py - radius * radius;
          var approach = px * dx + py * dy, squared = dx * dx + dy * dy;
          if (c < -1e-7 || approach >= 0 || squared <= 1e-12) return false;
          var disc = approach * approach - squared * c;
          return disc >= 0 && (-approach - Math.sqrt(disc)) / squared <= 1;
        });
      });
      if (unsafe) {
        states.forEach(function (item) {
          if (!item.moving || item.floorTime <= contact.t) return;
          item.ball.x = item.x + item.dx * contact.t; item.ball.y = item.y + item.dy * contact.t;
          item.ball.vx = 0; item.ball.vy = 0; resolved[item.ball.id] = { remaining: 0 };
        });
        if (!a.moving) resolved[a.ball.id] = { remaining: 0 };
        if (!b.moving) resolved[b.ball.id] = { remaining: 0 };
        return;
      }
      /* Anchored balls remain in place but cannot resolve a second contact this step. */
      resolved[a.ball.id] = { remaining: a.moving ? 1 - contact.t : 0 };
      resolved[b.ball.id] = { remaining: b.moving ? 1 - contact.t : 0 };
    });
    return resolved;
  }
  /* Visual-only particle & SnowTale buddy subsystem (isolated from snow mass ledger). */
  function rand(lo, hi) { var v = random(); return lo + (v === null ? 0.5 : v) * (hi - lo); }
  function pushClump(x, y, vx, vy, r, life, gravity) {
    if (renderTier >= 1) return null;
    if (clumps.length >= 64) clumps.shift();
    var clump = { x: x, y: y, vx: vx, vy: vy, r: r || rand(2.5, 5), age: 0, life: life || rand(0.65, 1.25) };
    if (gravity !== undefined) clump.gravity = gravity;   /* 重力系数（缺省 1）：砸散的雾团与粉末要飘，不吃满 900 */
    clumps.push(clump);
    return clump;   /* 1.3.2：返回新建的雪屑，调用方可打 pw 等标记 */
  }
  function pushGlint(x, y, force) {
    if (glints.length >= 24) { if (!force) return; glints.shift(); }   /* force：风险反馈等「必须出」的微光顶掉最旧的一颗，池仍以 24 为界 */
    glints.push({ x: x, y: y, age: 0, life: 0.68 });
  }
  function pushSparkle(x, y, vx, vy, gold) {
    if (renderTier >= 1) return;
    if (sparkles.length >= 48) sparkles.shift();
    sparkles.push({ x: x, y: y, vx: vx, vy: vy, r: rand(1.4, 3.0), gold: gold, age: 0, life: 0.55 });
  }
  function pushBurst(x, y, hearts, count) {
    if (renderTier >= 1) return;
    var n = count || (hearts ? 6 : 8);
    for (var i = 0; i < n; i++) {
      if (bursts.length >= 48) bursts.shift();
      var ang = rand(0, Math.PI * 2), spd = rand(45, 130);
      bursts.push({ x: x, y: y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 45,
        heart: hearts === true && i % 2 === 0, gold: i % 3 === 0, age: 0, life: rand(0.5, 0.85) });
    }
  }
  function pushPrize(x, y) {
    if (prizes.length >= 10) prizes.shift();
    prizes.push({ x: x, y: y, startY: y, kind: Math.floor(rand(0, 4)) % 4, age: 0, life: 1.8 });
  }
  function findLedgeRegion() {
    for (var i = 0; i < ranges.length; i++) if (ledges[i] && (!surfaceAllowed[i] || surfaceAllowed[i].pet !== false) && ranges[i].x1 - ranges[i].x0 >= 80) return i;
    var best = -1, bestW = 0;
    for (var j = 0; j < ranges.length; j++) {
      if (surfaceAllowed[j] && surfaceAllowed[j].pet === false) continue;
      var w = ranges[j].x1 - ranges[j].x0; if (w > bestW) { bestW = w; best = j; }
    }
    return best;
  }
  function findCapsuleRegion() {
    for (var i = 0; i < ranges.length; i++) {
      if (!isCapsuleRegion(i)) continue;
      var al = surfaceAllowed[i];
      if (al && al.pet === false) continue;
      var sp = piles[i].span();
      if (sp.right - sp.left >= 40) return i;
    }
    return -1;
  }
  function floorRegions() {
    var list = [];
    for (var i = 0; i < ranges.length; i++) if (!ledges[i] && !isCapsuleRegion(i) && ranges[i].x1 - ranges[i].x0 >= 32) list.push(i);
    return list;
  }
  /* SnowFX 5.2 · 着地（第十三节）：伙伴的脚踩在真实雪面顶（topAt）上，不再是承载面的地面线——
   * 以前丘高 100px 时脚在光地线、身体盖在雪上，看着像陷进雪里；雪丘塌落后下一步就重新找到支撑面。
   * 松雪里脚下陷：下陷量随雪深与松散度（新雪 ρ≈1 最多 2.5px，压实雪 ρ→2.2 几乎不陷，薄雪 <3px 不陷）。 */
  function snowSink(region, cx) {
    var pile = piles[region];
    var depth = pile.floorAt(cx) - pile.topAt(cx);
    if (!(depth > 3)) return 0;
    var rho = pile.densityAt(cx), loose = 1 - 0.7 * Math.min(1, Math.max(0, (rho - 1) / 1.2));
    return Math.min(2.5, depth * 0.08) * loose;
  }
  function buddyFloorY(region, x) {
    if (region < 0 || region >= piles.length) return height;
    var cx = Math.max(ranges[region].x0, Math.min(ranges[region].x1, x));
    return piles[region].topAt(cx) + snowSink(region, cx);
  }
  /* Capsule mini-buddy eligibility: uniform footprint-based model (no species blacklist). */
  var BUDDY_FOOT_W = { puppy: 24, penguin: 22, reindeer: 26, gingerbread: 22, polarBear: 26, elf: 22, fox: 24, rabbit: 22 };
  function buddyScaleFor(region) {
    if (!isCapsuleRegion(region)) return 1;
    var sp = piles[region].span();
    var usable = Math.max(0, sp.right - sp.left);
    return Math.max(0.42, Math.min(0.62, usable / 120));
  }
  function buddyRegionEligible(kind, region) {
    var al = surfaceAllowed[region];
    if (al && al.pet === false) return false;
    if (!isCapsuleRegion(region)) return true;
    var sp = piles[region].span();
    var usable = Math.max(0, sp.right - sp.left);
    var scale = buddyScaleFor(region);
    var footW = (BUDDY_FOOT_W[kind] || 24) * scale * 1.24;
    return usable >= footW + 8 && (ranges[region].bottom - ranges[region].top) >= 10;
  }
  /* SnowFX 4.1 · F15-a：fox／rabbit 是「访客」伙伴——不在设置 schema 里（六个 buddy* 键只管既有六种），
   * 任一伙伴计数 > 0 时低频到访（平均 ≥90s 一次、各自至多 1 只），走同一部行为机与资格模型；
   * 追加在六种之后，既有下标（kindIdx 驱动的出生朝向与侧区轮换）不变。 */
  var BUDDY_KINDS = ["puppy", "penguin", "reindeer", "gingerbread", "polarBear", "elf", "fox", "rabbit"];
  var BUDDY_SPEEDS = { puppy: 46, penguin: 38, reindeer: 48, gingerbread: 44, polarBear: 40, elf: 52, fox: 56, rabbit: 50 };
  var buddyCounts = { puppy: 1, penguin: 1, reindeer: 1, gingerbread: 1, polarBear: 1, elf: 1, fox: 0, rabbit: 0 };
  var blizzardEnabled = false, blizzardT = 0, bellEnabled = false, bellRing = null, santaRing = null;
  function spawnBuddy(kind, nth) {
    var ledgeIdx = findLedgeRegion();
    var capsuleIdx = findCapsuleRegion();
    var floors = floorRegions();
    if (ledgeIdx < 0) return null;
    var ledge = ranges[ledgeIdx], ledgeW = ledge.x1 - ledge.x0;
    var kindIdx = BUDDY_KINDS.indexOf(kind);
    var prefersLedge = kind === "puppy" || kind === "penguin" || kind === "elf";
    var region = ledgeIdx, x;
    /* Each eligible capsule hosts one mini buddy (exclusive occupancy) by uniform footprint model. */
    if (capsuleIdx >= 0 && !buddies.some(function (b) { return b.region === capsuleIdx; }) && buddyRegionEligible(kind, capsuleIdx)) {
      region = capsuleIdx;
      var csp = piles[capsuleIdx].span();
      /* Perch on a rounded shoulder instead of the centre so native capsule text stays readable. */
      x = nth ? csp.right - 10 : csp.left + 10;
    } else if (prefersLedge || !floors.length) {
      var frac = kind === "puppy" ? 0.18 : kind === "elf" ? 0.48 : kind === "penguin" ? 0.80 :
        kind === "reindeer" ? 0.32 : kind === "polarBear" ? 0.64 : 0.90;
      /* 运动角色出生在运动侧（右 58%）：左 30% 锚侧留给树与雪人，中区雪脊不被出生点占住。 */
      x = ledge.x0 + Math.max(24, Math.min(ledgeW - 24, ledgeW * (0.42 + 0.5 * frac) + nth * 26));
      /* 出生点落在胶囊投影里（并入的胶囊行横跨檐面）就不上檐面，去地面（SnowFX v2.1 R2）。 */
      if (floors.length && ledgeShelterX(ledgeIdx, x, x, 18) !== null) {
        region = floors[0];
        x = floorSpawnX(floors[0], 0.5, nth, kindIdx);
        if (x === null) { var fr0 = ranges[floors[0]], fw0 = fr0.x1 - fr0.x0; x = fr0.x0 + Math.max(18, Math.min(fw0 - 18, fw0 * (0.42 + 0.5 * 0.5) + nth * 30)); }
      }
    } else {
      var fi = kind === "gingerbread" && floors.length > 1 ? floors[floors.length - 1] : floors[0];
      var ffrac = kind === "reindeer" ? 0.35 : kind === "polarBear" ? 0.68 : 0.5;
      region = fi;
      x = floorSpawnX(fi, ffrac, nth, kindIdx);
      if (x === null) {
        /* 地面被卡片盖满、没有能站人的条带：上檐面；檐面的出生点又落在胶囊投影里，才照老口径落在地面上。 */
        var fr = ranges[fi], fw = fr.x1 - fr.x0;
        x = fr.x0 + Math.max(18, Math.min(fw - 18, fw * (0.42 + 0.5 * ffrac) + nth * 30));
        var lfrac = kind === "puppy" ? 0.18 : kind === "elf" ? 0.48 : kind === "penguin" ? 0.80 : kind === "reindeer" ? 0.32 : kind === "polarBear" ? 0.64 : 0.90;
        var lx = ledge.x0 + Math.max(24, Math.min(ledgeW - 24, ledgeW * (0.42 + 0.5 * lfrac) + nth * 26));
        if (ledgeShelterX(ledgeIdx, lx, lx, 18) === null) { region = ledgeIdx; x = lx; }
      }
    }
    var y = buddyFloorY(region, x);
    var scale = buddyScaleFor(region);
    var b = {
      id: ++nextBuddyId, kind: kind, idx: buddies.length, region: region, x: x, y: y, vx: 0, vy: 0,
      scale: scale, surfaceRole: surfaceRoles[region] || "ground",
      dir: kindIdx % 2 ? -1 : 1, speed: BUDDY_SPEEDS[kind] + rand(-4, 5), action: "stroll",
      timer: rand(2.2, 5.0), falling: false, hasParachute: false, parachuteSway: 0, noParachute: false,
      wallSide: 0, wallTimer: 0, wallCooldown: rand(10, 18),
      ladderId: null, ladderProgress: -1, ladderStart: null, ladderEnd: null, ladderTargetRegion: region, ladderToward: 0, ladderArriveX: 0,
      ladderCooldown: 2.5 + buddies.length * 1.1, ladderAim: 0, ladderWait: 0, ladderArriving: false,
      /* 地面散心还剩多久（秒）：Infinity＝不在散心（不在地面上，或所在的条带没有可搭梯子的卡片）。 */
      tripTimer: Infinity,
      cannonCooldown: 7 + buddies.length * 3.5, cannonActiveUntil: 0, lastShotT: -10,
      snowmanCooldown: 12 + buddies.length * 5, treeCooldown: 4, peerCooldown: 5,
      rushingToGift: false, jellyWobbleT: 0, spinT: 0, spinDur: 0, tapCount: 0, lastTapT: -10, reactionIndex: 0,
      hopY: 0, tilt: 0, pawSwing: 0, stepFrame: 0, scaleX: 1, scaleY: 1, carriedGift: null, carriedT: 0, cheerT: 0
    };
    /* 出生在能搭梯子的侧区里：过一会儿就搭梯子上檐面。 */
    if (!ledges[region] && !isCapsuleRegion(region)) { var z0 = floorZoneAt(region, x); if (z0 && zoneLedge(region, z0.zone) >= 0) b.tripTimer = rand(6, 16); }
    buddies.push(b);
    return b;
  }
  function spawnBuddies() {
    if (!buddiesEnabled || !ranges.length) return;
    buddies = [];
    ladders = [];
    BUDDY_KINDS.forEach(function (kind) {
      for (var n = 0; n < (buddyCounts[kind] || 0); n++) spawnBuddy(kind, n);
    });
  }
  function setBuddyCounts(counts) {
    if (!counts) return false;
    var nextCounts = { puppy: 0, penguin: 0, reindeer: 0, gingerbread: 0, polarBear: 0, elf: 0, fox: 0, rabbit: 0 };   /* 访客不进 buddy* 计数（schema 33 键不含它们），恒 0 */
    var changed = false;
    /* SnowTale adjustBuddyCount (Buddies.swift:74-107): each kind 0..3. RaxBox 2.1（04-WORLD）：并发压测
     * 上限抬到 18（六种 ×3）；溢出裁剪顺序沿 KINDS（先到先得），访客上限随之 18＋2。 */
    var total = BUDDY_KINDS.reduce(function (sum, kind) {
      var n = counts["buddy" + kind[0].toUpperCase() + kind.slice(1)];
      return sum + (Number.isInteger(n) && n >= 0 && n <= 3 ? n : 0);
    }, 0);
    var overflow = Math.max(0, total - 18);
    BUDDY_KINDS.forEach(function (kind) {
      var n = counts["buddy" + kind[0].toUpperCase() + kind.slice(1)];
      var accepted = Number.isInteger(n) && n >= 0 && n <= 3 ? n : 0;
      if (overflow > 0 && accepted > 0) { var cut = Math.min(overflow, accepted); accepted -= cut; overflow -= cut; }
      nextCounts[kind] = accepted;
      if (nextCounts[kind] !== buddyCounts[kind]) changed = true;
    });
    buddyCounts = nextCounts;
    /* 在途交接遇设置改数：先按源方中止恢复（企鹅归零＝no_buddy，其余＝scene_changed），再重建。 */
    if (linkBus && zuTransfer) transferSourceAbort((nextCounts.penguin || 0) > 0 ? "scene_changed" : "no_buddy");
    if (buddiesEnabled && (changed || !buddies.length)) spawnBuddies();
    return true;
  }
  /* SnowFX 4.1 · F15-a：fox／rabbit 访客的到访节拍。任一既有伙伴计数 > 0 才到访；各自至多 1 只；
   * 平均 ≥90s 一次（首访与再访间隔都掷 90–150s）；总在场上限＝既有 14 上限＋2。行为机、资格模型
   * （footprint 资格、胶囊 scale、避让铲车、侧区）全部走 spawnBuddy 既有实现，不新建 ticker。
   * 到访节拍不用任何随机流（物理 opts.rng 与视觉 visRand 都不碰）：间隔按「第几次到访」做确定性抖动
   * 90–150s——礼物意图的胶囊优先决定抽的是 visRand，访客时钟若提前抽签会移位既有固定种子回归。
   * 访客是地面客人：不搭梯子、不跳上檐口、不爬墙（tripTimer／ladderCooldown／wallCooldown 在出生后钉住），
   * 檐口容量与胶囊行的既有回归因此与访客互不干扰。 */
  var VISITOR_KINDS = ["fox", "rabbit"], VISITOR_TOTAL_MAX = 18 + VISITOR_KINDS.length;   /* RaxBox 2.1：伙伴上限 18（见 setBuddyCounts）＋2 访客 */
  var visitorClocks = { fox: 0, rabbit: 0 }, visitorVisits = { fox: 0, rabbit: 0 };
  function visitorInterval(kind) {
    var h = Math.imul((kind === "fox" ? 0x1F123BB5 : 0x27D4EB2F) ^ Math.imul(visitorVisits[kind] + 1, 0x9E3779B1), 1664525) >>> 0;
    return 90 + (h % 61);
  }
  function visitStep() {
    if (!buddiesEnabled) return;
    var want = false, wi;
    for (wi = 0; wi < BUDDY_KINDS.length; wi++) if ((buddyCounts[BUDDY_KINDS[wi]] || 0) > 0) { want = true; break; }
    for (var r = buddies.length - 1; r >= 0; r--) { var rb = buddies[r]; if (rb.leaving && (rb.x < -48 || rb.x > width + 48)) buddies.splice(r, 1); }   /* 离场的走出视口即删 */
    if (!policy.gates.autoVisitors) return;   /* 策略受限：离场清扫照常，新访客不再到访（环境装饰先减） */
    for (var vi = 0; vi < VISITOR_KINDS.length; vi++) {
      var kind = VISITOR_KINDS[vi];
      var here = false;
      for (wi = 0; wi < buddies.length; wi++) if (buddies[wi].kind === kind && !buddies[wi].leaving) { here = true; break; }
      if (here) continue;
      if (!want) { visitorClocks[kind] = 0; continue; }
      if (!(visitorClocks[kind] > 0)) visitorClocks[kind] = visitorInterval(kind);
      visitorClocks[kind] -= stepSize;
      if (visitorClocks[kind] > 0) continue;
      if (!ranges.length || buddies.length >= VISITOR_TOTAL_MAX) { visitorClocks[kind] = 30; continue; }   /* 场上满了：稍后再来 */
      var vb = spawnBuddy(kind, 0);
      if (vb) {
        visitorVisits[kind]++;
        vb.visitor = true; vb.visitT = 18 + visRand() * 18;
        vb.tripTimer = Infinity; vb.ladderCooldown = 1e12; vb.wallCooldown = 1e12;   /* 地面客人：不上檐口、不爬墙 */
        visitorClocks[kind] = visitorInterval(kind);
      } else visitorClocks[kind] = 20;   /* 暂时没有可落脚的面：稍后再试 */
    }
  }
  var blizzardClock = 0;
  function triggerBlizzard() {
    blizzardT = 4.0;
    return true;
  }
  function setBlizzard(enabled) {
    if (typeof enabled !== "boolean") return false;
    var turnedOn = enabled && !blizzardEnabled;
    blizzardEnabled = enabled;
    if (!enabled) { blizzardT = 0; blizzardClock = 0; }
    else if (turnedOn && blizzardT <= 0) { blizzardT = 4.0; blizzardClock = 0; }
    return true;
  }
  /* ── SnowFX 4.1 · F7–F10：AI 联动（Core 归一后的快照与事件经 provider 转来；schema 1.1.1 起默认开） ── */
  var aiOn = false, aiLevel = 0, aiTarget = 0, aiPhase = "unknown", aiSpeedTps = null, aiSeenAt = -1e9, aiRiskLevel = 0, aiRiskAt = -1e9,
    aiSuccessAt = -1e9, aiErrorAt = -1e9, aiPulseAt = -1e9, aiBurstAt = -1e9;
  var AI_CELEBRATE_COOLDOWN = 30, AI_ERROR_COOLDOWN = 10, AI_PULSE_MIN_GAP = 0.2, AI_SPEED_TTL = 3, AI_BURST_COOLDOWN = 12;
  /* 相位基线（1.3.2）：没有速度样本（tps 为 null／过期）时生成／工具也该有看得出的天气——此前目标恒为 0，
   * 速率源一缺整条联动就没动静。思考给小风；空闲／未知恒为 0。（1.3.2 后段：基线再抬到 0.55／0.45——
   * 用户默认暴雪强风下 0.4 的耦合量被基线天气淹没，实测感知不到。） */
  var AI_ACTIVE_BASE = 0.55, AI_THINK_CAP = 0.45;
  function setAiEnabled(enabled) {
    if (typeof enabled !== "boolean") return false;
    aiOn = enabled;
    if (!enabled) { aiLevel = 0; aiTarget = 0; aiPhase = "unknown"; aiSpeedTps = null; aiRiskLevel = 0; }
    return true;
  }
  function setAiState(ai) {
    if (aiOn && ai === null) { aiPhase = "unknown"; aiSpeedTps = null; aiTarget = 0; aiRiskLevel = 0; return true; }   /* Core 撤回 ai：全部回中性 */
    if (!aiOn || !ai || typeof ai !== "object") return false;
    var phases = ["idle", "thinking", "generating", "tool", "unknown"];
    var wasQuiet = aiPhase === "idle" || aiPhase === "unknown" || aiPhase === "thinking";
    aiPhase = phases.indexOf(ai.phase) >= 0 ? ai.phase : "unknown";
    /* 开场爆发（1.3.2 后段）：从安静态踏入生成／工具的一刻来一阵暴雪（12s 冷却）——发送消息的瞬间
     * 天气立刻迎头一变，是整条联动里最可感的一下；只点火 blizzardT，不动粒子预算。
     * IF-v1.1 §C「不因天气强制开启动画」：策略受限（L≥1 或 static）时不再点火。 */
    if (wasQuiet && (aiPhase === "generating" || aiPhase === "tool") && activeClock - aiBurstAt >= AI_BURST_COOLDOWN && policy.gates.aiBurst) {
      aiBurstAt = activeClock; blizzardT = Math.max(blizzardT, 2.2);
    }
    var tps = typeof ai.speedTps === "number" && isFinite(ai.speedTps) ? Math.max(0, Math.min(2000, ai.speedTps)) : null;
    /* 速度过期（Core 的 TTL 到了会送 null）：生成／工具退到相位基线、思考退到小风，其余回中性。
     * 空闲／未知恒为 0；思考有速度时也只到 AI_THINK_CAP。 */
    if (tps === null) { aiSpeedTps = null; aiTarget = aiPhase === "generating" || aiPhase === "tool" ? AI_ACTIVE_BASE : aiPhase === "thinking" ? AI_THINK_CAP : 0; }
    else { aiSpeedTps = tps; aiSeenAt = activeClock; aiTarget = Math.log1p(tps / 40) / Math.log1p(2000 / 40); }
    if (aiPhase === "idle" || aiPhase === "unknown") aiTarget = 0;
    else if (aiPhase === "thinking") aiTarget = Math.min(aiTarget, AI_THINK_CAP);
    aiRiskTick(ai);
    return true;
  }
  /* SnowFX 4.1 · F9：上下文／额度风险的轻反馈——只在风险等级「升级」的那一刻出一次冷色微光（warn 两点、critical 三点＋一抹冷蓝），
   * 回落与 unknown 都不出声。局部、装饰性，不替代真实额度显示；10s 冷却；unknown 永不告警。 */
  function aiRiskRankOf(ai) {
    var rank = { normal: 0, unknown: 0, warn: 1, critical: 2 }, level = 0;
    [ai.contextRisk, ai.quotaRisk].forEach(function (k) { level = Math.max(level, rank[k] === undefined ? 0 : rank[k]); });
    return level;
  }
  function aiRiskTick(ai) {
    var level = aiRiskRankOf(ai);
    if (level <= aiRiskLevel) { aiRiskLevel = level; return; }
    aiRiskLevel = level;
    if (activeClock - aiRiskAt < 10) return;
    aiRiskAt = activeClock;
    var y = Math.max(18, height * 0.12), n = level >= 2 ? 3 : 2, half = 10 + 6 * level;
    for (var i = 0; i < n; i++) pushGlint(width * 0.5 + (i - (n - 1) / 2) * half, y + (i % 2) * 6, true);
  }
  function aiTick(dt) {
    if (!aiOn) return;
    if (aiSpeedTps !== null && activeClock - aiSeenAt > AI_SPEED_TTL) { aiSpeedTps = null; aiTarget = aiPhase === "generating" || aiPhase === "tool" ? Math.max(aiTarget, AI_ACTIVE_BASE) : aiPhase === "thinking" ? Math.min(aiTarget, AI_THINK_CAP) : 0; }
    /* IF-v1.1 §C：策略 L≥2（或 static）时 AI 不再额外加风——目标按 0 收敛，档位恢复后自然回升。 */
    var target = policy.gates.aiWind ? aiTarget : 0;
    var tau = target > aiLevel ? 1.2 : 2.0, k = 1 - Math.exp(-dt / tau);
    aiLevel += (target - aiLevel) * k;
    if (Math.abs(aiLevel) < 1e-4 && target === 0) aiLevel = 0;
  }
  function onSceneEvent(kind) {
    if (!aiOn || typeof kind !== "string") return false;
    if (kind === "success") {
      if (activeClock - aiSuccessAt < AI_CELEBRATE_COOLDOWN) return false;
      aiSuccessAt = activeClock;
      /* 一次克制庆祝：檐口上撒 3 件礼物意图（走既有礼物队列：空间不够就排队、礼物关闭就不出）＋一圈星火。不动账本以外的状态。 */
      var ledge = -1, li, count = 0;
      for (li = 0; li < piles.length; li++) if (ledges[li] && acceptsSnow(li)) { ledge = li; break; }
      if (ledge < 0) for (li = 0; li < piles.length; li++) if (acceptsSnow(li)) { ledge = li; break; }
      if (ledge >= 0) {
        var lr = ranges[ledge];
        for (var g = 0; g < 3; g++) {
          var gx = lr.x0 + (lr.x1 - lr.x0) * (0.3 + 0.2 * g);   /* 审查 A P2-5：x 是横向分位，y 是檐口上方的高度（此前两参写反，三件意图全部落空） */
          if (queueGift(gx, Math.max(10, piles[ledge].floorAt(gx) - 54), { vx: rand(-20, 20), vy: -60 }, ledge)) count++;
        }
        var cx = (lr.x0 + lr.x1) / 2, cy = Math.max(24, piles[ledge].floorAt(cx) - 46);
        for (var s = 0; s < 14; s++) { var a2 = (s / 14) * Math.PI * 2; pushSparkle(cx, cy, Math.cos(a2) * 70, Math.sin(a2) * 50, s % 3 === 0); }
      }
      return true;
    }
    if (kind === "error") {
      if (activeClock - aiErrorAt < AI_ERROR_COOLDOWN) return false;
      aiErrorAt = activeClock;
      /* 轻反馈：窗口上部三点冷色微光，无爆发、无礼物。 */
      pushGlint(width * 0.5, Math.max(18, height * 0.12)); pushGlint(width * 0.5 - 14, Math.max(18, height * 0.12) + 6); pushGlint(width * 0.5 + 14, Math.max(18, height * 0.12) + 6);
      return true;
    }
    if (kind === "submitPulse" || kind === "inputPulse") {
      if (activeClock - aiPulseAt < AI_PULSE_MIN_GAP) return false;
      aiPulseAt = activeClock;
      /* 有界雪屑：≤6 粒贴着檐口扬起（雪块池 64 之内；档位 ≥1 不出生）。 */
      var ri = piles.length ? Math.floor((random() || 0.5) * piles.length) : -1;
      if (ri >= 0 && acceptsSnow(ri)) { var rx = ranges[ri].x0 + (ranges[ri].x1 - ranges[ri].x0) * (0.3 + 0.4 * (random() || 0.5));
        for (var p = 0; p < 6; p++) pushClump(rx + rand(-10, 10), piles[ri].floorAt(rx) - 2, rand(-30, 30), rand(-70, -30), rand(1.2, 2.4), rand(0.3, 0.6), 0.3); }
      return true;
    }
    return false;   /* retry：成功前的中间态，不给正反馈 */
  }
  function setBell(enabled, ring, santaArrival) {
    if (typeof enabled !== "boolean") return false;
    bellEnabled = enabled; bellRing = typeof ring === "function" ? ring : null;
    santaRing = typeof santaArrival === "function" ? santaArrival : null;
    return true;
  }
  /* Pick an X on `pile`/`lane` where a snowman's body and stick arms never
   * intersect a raised composer status capsule (e.g. "1 个文件变更"). Valid
   * positions are either cleanly to the left/right of the capsule or squarely
   * on top of the raised shelf itself (above the capsule). */
  function safeSnowmanXIn(pile, lane, desiredX, radii, existing) {
    if (!pile || !lane) return null;
    var r0 = radii[0] || 15, r1 = radii[1] || r0 * 0.75;
    var armHalf = Math.ceil(Math.max(r0, r1 * 1.75) + 6);
    var stepMargin = Math.ceil(r0 + 4);
    var raised = pile.snapshot().raised;
    var zones = [];
    if (!raised) {
      if (lane.x1 - lane.x0 >= armHalf * 2) zones.push([lane.x0 + armHalf, lane.x1 - armHalf]);
      else zones.push([(lane.x0 + lane.x1) / 2, (lane.x0 + lane.x1) / 2]);
    } else {
      var rLeft = Math.max(lane.x0, Math.min(lane.x1, raised.left));
      var rRight = Math.max(lane.x0, Math.min(lane.x1, raised.right));
      if (rLeft - armHalf >= lane.x0 + armHalf) zones.push([lane.x0 + armHalf, rLeft - armHalf]);
      if (lane.x1 - armHalf >= rRight + armHalf) zones.push([rRight + armHalf, lane.x1 - armHalf]);
      if (rRight - stepMargin >= rLeft + stepMargin) zones.push([rLeft + stepMargin, rRight - stepMargin]);
    }
    if (!zones.length) return null;
    function clampTo(z, x) { return Math.max(z[0], Math.min(z[1], x)); }
    var bestX = null, bestScore = Infinity;
    zones.forEach(function (z) {
      var candidates = [clampTo(z, desiredX), (z[0] + z[1]) / 2, z[0], z[1]];
      candidates.forEach(function (cx) {
        var crowd = 0;
        if (existing) {
          for (var i = 0; i < existing.length; i++) {
            var dx = Math.abs(existing[i].x - cx);
            if (dx < 52) crowd += (52 - dx) * 12;
          }
        }
        var score = Math.abs(cx - desiredX) + crowd;
        if (score < bestScore) { bestScore = score; bestX = cx; }
      });
    });
    return bestX;
  }
  /* SnowTale panel actions: "堆个雪人" / "加树" / "清除树". */
  function spawnSnowmanNow(region) {
    if (!snowmenEnabled || snowmen.length >= 4 || !Number.isInteger(region) || !ranges[region]) return false;
    var lane = ranges[region];
    var radii = ledges[region] ? [17, 12.5, 9] : [22, 16, 11.5];
    var existing = snowmen.filter(function (m) { return m.region === region; });
    /* 面板「堆个雪人」是用户动作：默认落在锚侧（左 15%），与自动树同一侧成组。 */
    var sx = safeSnowmanXIn(piles[region], lane, lane.x0 + (lane.x1 - lane.x0) * 0.15, radii, existing);
    if (sx === null) return false;
    var sheltered = ledgeShelterX(region, sx, sx, radii[0] + 6);   /* 面板堆的雪人也不站在状态胶囊投影里 */
    if (sheltered !== null) sx = sheltered;
    var top = piles[region].topAt(sx);
    var totalH = 2 * (radii[0] + radii[1] + radii[2]);
    var minY = ledges[region] ? 8 : lane.top + 4;
    if (top === null || top - totalH < minY) return false;
    var masses = radii.map(function (r) { return Math.PI * r * r * 0.7; });
    var totalMass = masses[0] + masses[1] + masses[2];
    if (input + totalMass > Number.MAX_SAFE_INTEGER) return false;
    feed(totalMass, "snowman-build");
    snowmen.push({ id: ++nextSnowmanId, region: region, x: sx, bottomY: top - radii[0], masses: masses, mass: totalMass, wobbleT: 0.45, user: true });
    decor.put({ id: "snowman." + nextSnowmanId, kind: "snowman", region: region, x: sx, half: radii[0], auto: false });
    if (!preview) { snowmenCreated++; metric("snowmenBuilt"); }
    pushBurst(sx, top - 30, true, 10);
    if (bellEnabled && bellRing) { try { bellRing(); } catch (e) { } }
    return true;
  }
  function addTree() {
    /* SnowTale addExtraTree (Festive.swift:376-408) has no hard cap and may place several trees
     * on the same surface at random positions. Keep a soft host budget (12 global / 3 per
     * surface) and avoid overlapping trunks so the scene stays readable and bounded. */
    if (!treeConfig.enabled || trees.length >= 12) return false;
    for (var i = 0; i < piles.length && trees.length < 12; i++) {
      var s = piles[i].snapshot(), r = ranges[i], span = r.x1 - r.x0;
      if (span < 44 || s.baseY < 20 || s.baseY > height) continue;
      if (surfaceRoles[i] === "capsule") continue;   /* 同 configureTrees：芯片顶不自动落树 */
      if (trees.filter(function (t) { return t.region === i; }).length >= 3) continue;
      var tx = null;
      for (var attempt = 0; attempt < 8; attempt++) {
        var candidateX = r.x0 + span * (0.2 + random() * 0.6);
        if (!trees.some(function (t) { return t.region === i && Math.abs(t.x - candidateX) < 44; })) { tx = candidateX; break; }
      }
      if (tx === null) continue;
      trees.push({ id: "tree.manual." + i + "." + trees.length, epoch: s.epoch, region: i, x: tx, baseY: piles[i].topAt(tx) + ZU_TREE_ROOT_SINK, growth: 0, clock: 0,
        baseScale: ledges[i] ? 0.84 : 1.06, scale: 0.1, targetScale: ledges[i] ? 0.84 : 1.06,
        hungGifts: [], lastWaveId: 0, hungInWave: 0, overflowT: 0, shakeT: 0, phase: (trees.length * 1.1) % 6.28, tapCount: 0, lastTapT: -10, user: true });
      /* 面板「加树」是用户动作：永远有位、不占自动预算。 */
      decor.put({ id: trees[trees.length - 1].id, kind: "tree", region: i, x: tx, half: 24 * (ledges[i] ? 0.84 : 1.06), auto: false });
      return true;
    }
    return false;
  }
  function clearTrees() {
    if (!trees.length) return false;
    /* SnowTale clearTreesOneByOne (Festive.swift:411-433): each tree fades 0.24s with a 0.18s
     * stagger instead of disappearing on the same frame. */
    var delay = 0;
    trees.forEach(function (tree) {
      if (tree.removingT === undefined) { tree.removingT = -delay; tree.removeDelay = delay; delay += 0.18; }
    });
    treeDrop = null;
    eventQueue = eventQueue.filter(function (event) { return event.type !== "tree"; });
    return true;
  }
  function syncBuddiesToGeometry(mapping, previous) {
    if (!buddiesEnabled) return;
    ladders = [];
    if (!buddies.length) { spawnBuddies(); return; }
    var ledgeIdx = findLedgeRegion();
    if (ledgeIdx < 0) { buddies = []; return; }
    buddies.forEach(function (b) {
      /* 爬到一半几何变了：梯子作废，从梯脚落回地面（下个固定步的落地扫描会把它放回脚下的面）。 */
      if (b.ladderProgress >= 0) { b.x = b.ladderStart.x; releaseLadder(b); b.falling = true; b.vx = 0; b.vy = 0; }
      if (b.action === "toLadder") b.action = "stroll";
      /* 区域是面列表的下标，面序会变（胶囊出现／消失排在檐口与地面之间）：按「旧面→新面」的映射重排。
       * 以前不重排：胶囊一出现，地面上的伙伴下标就指到那颗胶囊上，被摆到胶囊顶上；胶囊消失，胶囊上的伙伴又变成地面上的。
       * 原来的面没了（胶囊被撤掉）：落在同一个 pane 的檐面上，从原地往下掉。 */
      if (mapping) {
        var mapped = mapping[b.region];
        if (!(mapped >= 0 && mapped < ranges.length)) {
          mapped = -1;
          var oldPane = previous && previous[b.region] ? (previous[b.region].paneKey || null) : null;
          for (var mu = 0; mu < ranges.length && mapped < 0; mu++) if (ledges[mu] && (surfacePane[mu] || null) === oldPane) mapped = mu;
          if (mapped < 0) mapped = ledgeIdx;
          if (mapped >= 0) { b.falling = true; b.vx = 0; b.vy = 0; b.noParachute = true; b.fallTargetRegion = mapped; b.fallTargetX = b.x; }
        } else if (b.falling && b.fallTargetRegion >= 0) {
          /* 本来就在下落、带着落点面（失足掉向旁边的面）：目标面跟着映射；目标面没了就改落到自己所在的面 */
          var mt = mapping[b.fallTargetRegion];
          if (mt >= 0 && mt < ranges.length) b.fallTargetRegion = mt; else { b.fallTargetRegion = mapped; b.fallTargetX = b.x; }
        }
        b.region = mapped;
      }
      if (b.region < 0 || b.region >= ranges.length) b.region = ledgeIdx;
      var r = ranges[b.region];
      b.x = Math.max(r.x0 + 18, Math.min(r.x1 - 18, b.x));
      if (!b.falling && b.ladderProgress < 0 && b.wallSide === 0) b.y = buddyFloorY(b.region, b.x);
    });
  }
  function triggerTreeShake(tree, withAurora) {
    if (!tree) return;
    tree.shakeT = 0.36;
    for (var i = 0; i < 8; i++) pushClump(tree.x + rand(-18, 18), tree.baseY - rand(16, 56), rand(-85, 85), rand(-130, -45));
    pushBurst(tree.x, tree.baseY - 40 * (tree.scale || 1), true, 6);
    if (withAurora) auroras.push({ x: tree.x, y: tree.baseY - 44 * (tree.scale || 1), age: 0, life: 0.85 });
  }
  /* tree 可以是场景里的树对象，也可以是它的 id（外部调用方与回归测试只拿得到 id）。 */
  function asTree(tree) { return typeof tree === "string" ? trees.find(function (item) { return item.id === tree; }) || tree : tree; }
  function canTreeAcceptGift(tree, waveId) {
    tree = asTree(tree);
    if (!treeConfig.gifts || !tree || !tree.hungGifts || tree.hungGifts.length >= 9 || tree.overflowT > 0) return false;   /* 礼物关闭后不挂树 */
    if (waveId > 0 && tree.lastWaveId === waveId && tree.hungInWave >= 3) return false;
    return true;
  }
  /* 树的目标尺寸：挂的礼物越多越大（每件 +14%，封顶 2.26 倍）；自动树再受分配器给的成长余量封顶——落位时按成熟宽度
   * 占了预算的树长得到 2.26 倍，窄面上只占得下更少的树就只长到余量为止（SnowFX v2.1 R2 · D）。 */
  function treeTargetScale(tree) {
    return Math.min(tree.baseScale * ZU_SNOW_TREE_MAX_GROWTH, tree.baseScale * (1 + (tree.hungGifts ? tree.hungGifts.length : 0) * 0.14), decor.maxHalfFor(tree.id) / 24);
  }
  function hangGiftOnTree(tree, style, waveId) {
    tree = asTree(tree);
    if (!canTreeAcceptGift(tree, waveId || 0)) return false;
    if (waveId > 0) {
      if (tree.lastWaveId === waveId) tree.hungInWave++;
      else { tree.lastWaveId = waveId; tree.hungInWave = 1; }
    }
    tree.hungGifts.push({ style: style % 4, slot: tree.hungGifts.length, popT: 0.24 });
    tree.growth = Math.min(3, Math.floor(tree.hungGifts.length / 3) + 1);
    tree.targetScale = treeTargetScale(tree);
    triggerTreeShake(tree, false);
    if (tree.hungGifts.length >= 9) {
      /* SnowTale overflow: 0.65s celebration pause, then burst 9 falling gifts and shrink back to baseScale. */
      tree.overflowT = 0.65;
    }
    return true;
  }
  /* 圣诞树拖拽（用户要求 2026-12-16：树有时盖住芯片，要能拖走；2026-12-17 改雪人式 2D——
   * 抓起后跟指针自由移动，松手向下落、种到落点下方最近的非胶囊雪面（可跨表面）；
   * 种不上就按 fallSpot 掉到最先碰到、站得下的地方（状态胶囊顶上也算），只有松手处本身在控件里、
   * 或哪儿都站不下才回到抓起前原位（落点规则见 fallSpot）。命中盒与 tapTree 同款（±28·scale，冠高 80·scale）。 */
  var draggedTree = null;
  function grabTreeAt(x, y) {
    if (!treeConfig.enabled || treeDrop) return null;
    for (var i = 0; i < trees.length; i++) {
      var tr = trees[i], sc = tr.scale || 0.84;
      if (tr.removingT !== undefined) continue;
      if (Math.abs(x - tr.x) <= 28 * sc && y <= tr.baseY + 8 && y >= tr.baseY - 80 * sc) {
        draggedTree = { id: tr.id, origX: tr.x, origBaseY: tr.baseY, origRegion: tr.region };
        return tr.id;
      }
    }
    return null;
  }
  function dragTree(id, x, y) {
    var tr = trees.find(function (item) { return item.id === id; });
    if (!tr || !draggedTree || draggedTree.id !== id || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    /* carried x 用表面坐标全域钳制（ranges 是视口绝对坐标，可能超出 sim width=snowViewport 宽——
     * 右侧输入框两翼因此在 sim width 之外，按 sim width 钳会永远到不了） */
    var maxX = width;
    for (var ri = 0; ri < ranges.length; ri++) if (ranges[ri].x1 > maxX) maxX = ranges[ri].x1;
    tr.x = Math.max(6, Math.min(maxX - 6, x));
    tr.baseY = Math.max(24, Math.min(height - 2, y));
    return true;
  }
  /* 可见雪面顶（baseProfile − heights）：侧翼雪丘的顶远高于堆基线，落点判定必须用雪面而非基线 */
  function pileSurfaceTop(i, x) {
    var s = piles[i].snapshot(), edges = s.binEdges, prof = s.baseProfile, hs = s.heights;
    if (!edges || !prof || !edges.length) return piles[i].floorAt(x);
    var lo = 0, hi = edges.length - 1;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (x >= edges[mid][1]) lo = mid + 1; else hi = mid; }
    return prof[lo] - (hs ? hs[lo] : 0);
  }
  /* 拖放落点候选（树／雪人／礼物共用）：可见雪面顶离落点最近的非胶囊面（上/下都收，≤120px——指针略埋进雪丘也种在丘顶；
   * 从上方下落时最近的＝第一个碰到的面）。遮挡面（芯片/输入框的 occluder ±16px 罩内）不收。
   * 直接种不上去的——落点被罩住、被同类站满了，或近处根本没有雪面——都走 fallSpot：从松手的高度掉到落点。 */
  function dropCandidates(x, bottom) {
    var out = { best: -1, plantY: 0, bestDist: Infinity }, i, cx, occ, oi, top, dist;
    for (i = 0; i < piles.length; i++) {
      if (surfaceRoles[i] === "capsule" || ranges[i].x1 <= ranges[i].x0) continue;
      if (x < ranges[i].x0 + 6 || x > ranges[i].x1 - 6) continue;
      cx = Math.max(ranges[i].x0 + 9, Math.min(ranges[i].x1 - 9, x));
      top = pileSurfaceTop(i, cx);
      dist = Math.abs(top - bottom);
      if (dist > 120) continue;
      occ = piles[i].snapshot().occluders;
      for (oi = 0; occ && oi < occ.length; oi++) if (cx > occ[oi].x - 16 && cx < occ[oi].x + occ[oi].width + 16) { out.sheltered = true; break; }
      if (occ && oi < occ.length) continue;
      if (dist < out.bestDist) { out.bestDist = dist; out.best = i; out.plantY = top; }
    }
    return out;
  }
  /* 掉落的落点（松手处没法直接种上去时用，树／雪人／礼物共用）：从松手处竖直往下，按先后次序找——
   *   ② 最先碰到的是一颗放得下这件摆件的状态胶囊（x 在它含 ±16px 罩沿的横向范围里、它的支撑区间放得下；对话区里悬着的胶囊也在内）：
   *      落在胶囊顶上。真机上并入行 9 枚胶囊排满整条檐口、行里一个空位都没有；伙伴本来就能站在胶囊顶上，站在顶上不挡胶囊的字；
   *   ① 否则落到正下方第一个能站的非胶囊面（x 在支撑区间内、可见雪面顶不高于落点的最高一个）上松手处正下方就站得下的位置；
   *   ③ 那个位置被控件罩住或被同类摆件占了：顺着他滑到这一行最近的空位（两侧交替外推、同距取左侧）；
   *   ④ 还是没有（整行被胶囊占满、胶囊又放不下）：掉到输入卡片旁边的地面上，像站不下的伙伴跳到地面。
   * 落点本身在实体控件里（输入卡片内部、别的 ≥40px 的控件身上）返回 null——不掉进看不见的地方。
   * free(region, x) 给「这个位置收不收」（同类摆件让位），不给就只看控件。 */
  function landingOk(region, free) {
    var occ = piles[region].snapshot().occluders;
    return function (at) {
      if (free && !free(region, at)) return false;
      for (var oi = 0; oi < occ.length; oi++) if (at > occ[oi].x - 16 && at < occ[oi].x + occ[oi].width + 16) return false;
      return true;
    };
  }
  function landingX(region, x, free) {
    var r = ranges[region], lo = r.x0 + 9, hi = r.x1 - 9, ok = landingOk(region, free), cx = Math.max(lo, Math.min(hi, x)), step;
    if (ok(cx)) return cx;
    for (step = 6; step < r.x1 - r.x0; step += 6) {   /* 两侧交替外推，取最近的空位；候选自带边界 */
      if (cx - step >= lo && ok(cx - step)) return cx - step;
      if (cx + step <= hi && ok(cx + step)) return cx + step;
    }
    return null;
  }
  /* 落点横向罩着的胶囊里，从上面掉下来最先碰到、又放得下这件摆件的那一颗（站在顶上不挡胶囊）。
   * 支撑区间是胶囊顶上圆头让开的那一段，再让出半个身位；太窄的（32px 的齿轮钮）不放。 */
  function capsuleTopUnder(x, bottom, free, half, remap) {
    var best = null, i, r, span, lo, hi, top, cx;
    for (i = 0; i < piles.length; i++) {
      if (surfaceRoles[i] !== "capsule" || ranges[i].x1 <= ranges[i].x0) continue;
      r = ranges[i];
      if (x < r.x0 - 16 || x > r.x1 + 16) continue;
      span = piles[i].span();
      lo = span.left + half; hi = span.right - half;
      if (lo > hi) continue;
      cx = Math.max(lo, Math.min(hi, x));
      top = pileSurfaceTop(i, cx);
      if (top < bottom - 2 || (best && top >= best.top)) continue;
      if (free && !free(i, cx)) continue;
      /* 有伙伴站着的胶囊不叠上去。remap：几何变更里重新落位时传「旧面→新面」映射——伙伴的面号要到后面才重排，那一刻还带着旧面号 */
      if (buddies.some(function (b) { return (remap ? remap[b.region] : b.region) === i && !b.falling && Math.abs(b.x - cx) < 26; })) continue;
      best = { region: i, x: cx, plantY: top, top: top };
    }
    return best;
  }
  function insideControl(x, bottom, tall) {
    var i, oi, o;
    for (i = 0; i < ranges.length; i++) {
      if (x < ranges[i].x0 || x > ranges[i].x1) continue;
      /* 输入卡片的檐面：雪面以下就是卡片内部（时间线台阶这类檐面下面是空白，不算） */
      if (ledges[i] && surfaceRoles[i] === "composer" && bottom > pileSurfaceTop(i, Math.max(ranges[i].x0 + 9, Math.min(ranges[i].x1 - 9, x))) - 2) return true;
      for (oi = 0; oi < surfaceOccluders[i].length; oi++) {
        o = surfaceOccluders[i][oi];
        if (o.height >= ZU_SNOW_COVER_MIN_H && x > o.x && x < o.x + o.width && bottom > o.y && bottom - tall < o.y + o.height) return true;
      }
    }
    return false;
  }
  /* 卡片旁的地面：x 正下方的非檐面里，让开输入卡片这类实体控件（含 ±16px 罩沿和半个身位）后离 x 最近的位置。
   * 紧贴卡片的位置站不下（多半是同类已经停在那儿——这个功能自己就会把摆件送到卡片旁）就从那儿起沿着地面往外找最近的空位：
   * 贴卡片那一侧的候选只往外走，正下方的位置两侧交替找。 */
  function besideCard(x, bottom, free, half) {
    var best = null, i, r, ok, cx, c, cand, oi, o;
    for (i = 0; i < piles.length; i++) {
      if (surfaceRoles[i] === "capsule" || ledges[i] || ranges[i].x1 <= ranges[i].x0) continue;
      r = ranges[i];
      if (x < r.x0 + 6 || x > r.x1 - 6) continue;
      if (pileSurfaceTop(i, Math.max(r.x0 + 9, Math.min(r.x1 - 9, x))) < bottom - 2) continue;
      ok = landingOk(i, free);
      cand = [x];
      for (oi = 0; oi < surfaceOccluders[i].length; oi++) {
        o = surfaceOccluders[i][oi];
        if (o.height >= ZU_SNOW_COVER_MIN_H && x > o.x - 16 && x < o.x + o.width + 16) cand = [o.x - 16 - half, o.x + o.width + 16 + half];
      }
      for (c = 0; c < cand.length; c++) {
        cx = Math.max(r.x0 + 9, Math.min(r.x1 - 9, cand[c]));
        if (!ok(cx)) cx = cand.length > 1 ? outwardX(i, cx, c === 0 ? -1 : 1, ok) : landingX(i, x, free);
        if (cx === null || !ok(cx)) continue;
        if (!best || Math.abs(cx - x) < Math.abs(best.x - x)) best = { region: i, x: cx, plantY: pileSurfaceTop(i, cx) };
      }
    }
    return best;
  }
  /* 从 from 起沿这一面朝 dir（−1 左、1 右）一步一步（6px）找最近的空位；走到头没有返回 null。 */
  function outwardX(region, from, dir, ok) {
    var r = ranges[region], step, at;
    for (step = 6, at = from + dir * step; at >= r.x0 + 9 && at <= r.x1 - 9; step += 6, at = from + dir * step) if (ok(at)) return at;
    return null;
  }
  function fallSpot(x, bottom, free, half, tall, remap) {
    if (insideControl(x, bottom, tall)) return null;
    var floor = -1, floorTop = Infinity, i, top, cx;
    for (i = 0; i < piles.length; i++) {
      if (surfaceRoles[i] === "capsule" || ranges[i].x1 <= ranges[i].x0) continue;
      if (x < ranges[i].x0 + 6 || x > ranges[i].x1 - 6) continue;
      top = pileSurfaceTop(i, Math.max(ranges[i].x0 + 9, Math.min(ranges[i].x1 - 9, x)));
      if (top >= bottom - 2 && top < floorTop) { floorTop = top; floor = i; }
    }
    /* 从松手处往下最先碰到的是那颗放得下它的胶囊（对话区里悬着的胶囊也在内）：落在胶囊顶上 */
    var cap = capsuleTopUnder(x, bottom, free, half, remap);
    if (cap && (floor < 0 || cap.top < floorTop)) return cap;                                         /* ② */
    if (floor >= 0) {
      cx = Math.max(ranges[floor].x0 + 9, Math.min(ranges[floor].x1 - 9, x));
      if (landingOk(floor, free)(cx)) return { region: floor, x: cx, plantY: pileSurfaceTop(floor, cx) };   /* ① */
      cx = landingX(floor, x, free);
      if (cx !== null) return { region: floor, x: cx, plantY: pileSurfaceTop(floor, cx) };                  /* ③ */
    }
    return besideCard(x, bottom, free, half);                                                         /* ④ */
  }
  function releaseTree() {
    var tr = draggedTree ? trees.find(function (item) { return item.id === draggedTree.id; }) : null;
    if (!tr) { draggedTree = null; return false; }
    var d = draggedTree; draggedTree = null;
    if (tr.removingT !== undefined) return false;
    /* 落点见 dropCandidates：树不许种到会盖住控件的位置。 */
    var drop = dropCandidates(tr.x, tr.baseY), best = drop.best, plantY = drop.plantY;
    var nx = best >= 0 ? Math.max(ranges[best].x0 + 9, Math.min(ranges[best].x1 - 9, tr.x)) : d.origX;
    /* 树干让位：目标位与其他树太近 → 回原位 */
    if (best >= 0 && trees.some(function (t) { return t !== tr && t.region === best && t.removingT === undefined && Math.abs(t.x - nx) < 24; })) best = -1;
    var tsc = tr.scale || tr.baseScale || 0.84, thalf = 24 * tsc;
    if (best < 0) {
      /* 没法直接种上去（近处有面、只是落点被罩住或被别的树占了；或者近处根本没有雪面）：从松手的高度掉到落点（fallSpot）。
       * 哪儿都站不下、或者松手处就在输入卡片这类控件里面，才回原位。 */
      var fall = fallSpot(tr.x, tr.baseY, function (region, x) {
        return !trees.some(function (t) { return t !== tr && t.region === region && t.removingT === undefined && Math.abs(t.x - x) < 24; });
      }, thalf, 80 * tsc);
      if (!fall) { tr.x = d.origX; tr.baseY = d.origBaseY; return false; }
      tr.region = fall.region; tr.x = fall.x; tr.user = true;
      decor.put({ id: tr.id, kind: "tree", region: fall.region, x: fall.x, half: thalf, auto: false });
      tr.fallV = 0; tr.targetBaseY = fall.plantY;
      return true;
    }
    tr.region = best; tr.x = nx; tr.user = true;
    /* 手动拖放优先：从这一时刻起它是用户摆件（永远有位、不占自动预算）。 */
    decor.put({ id: tr.id, kind: "tree", region: best, x: nx, half: thalf, auto: false });
    tr.fallV = 0; tr.targetBaseY = plantY;   /* 重力落下动画（advance 积分，落到底吸附） */
    return true;
  }
  /* 雪人拖拽（用户要求 2026-12-17：堆出来的雪人也要能拖走）。与树同款 2D 规则：
   * carried 跟指针（bottomY＝底球球心，也就是指针所在处）；松手落到「可见雪面顶在指针下的最近非胶囊面」，遮挡罩 ±16px 拒收，
   * 与其他雪人 <30px 的位置不收；种不上去的就按 fallSpot 从松手的高度掉到落点，哪儿都站不下才回原位
   * （往下找的起点就是指针所在的球心：球心还在这颗胶囊顶上方、球身已经压着它松手的，算落在它顶上）。
   * 落地走独立 dragFall 通道——不可复用 falling
   * 分支（那条路落到 Ground 角色会按 shouldShatter 碎裂归雪，拖放必须完整保留）。 */
  var draggedSnowman = null;
  function snowmanBottomRadius(sm) { return Math.sqrt(sm.masses[0] / (Math.PI * 0.7)); }
  function snowmanTotalHeight(sm) {
    var r0 = snowmanBottomRadius(sm), r1 = Math.sqrt(sm.masses[1] / (Math.PI * 0.7)), r2 = Math.sqrt(sm.masses[2] / (Math.PI * 0.7));
    return 2 * (r0 + r1 + r2);
  }
  function grabSnowmanAt(x, y) {
    if (!snowmenEnabled) return null;
    for (var i = snowmen.length - 1; i >= 0; i--) {
      var sm = snowmen[i], br = snowmanBottomRadius(sm);
      if (Math.abs(x - sm.x) <= Math.max(26, br * 1.5) && y <= sm.bottomY + 8 && y >= sm.bottomY - snowmanTotalHeight(sm) - 10) {
        draggedSnowman = { id: sm.id, origX: sm.x, origBottomY: sm.bottomY, origRegion: sm.region };
        sm.falling = false; sm.vy = 0; sm.carried = true;
        return sm.id;
      }
    }
    return null;
  }
  function dragSnowman(id, x, y) {
    var sm = snowmen.find(function (item) { return item.id === id; });
    if (!sm || !draggedSnowman || draggedSnowman.id !== id || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    var maxX = width;
    for (var ri = 0; ri < ranges.length; ri++) if (ranges[ri].x1 > maxX) maxX = ranges[ri].x1;
    sm.x = Math.max(6, Math.min(maxX - 6, x));
    sm.bottomY = Math.max(24, Math.min(height - 2, y));
    return true;
  }
  function releaseSnowman() {
    var sm = draggedSnowman ? snowmen.find(function (item) { return item.id === draggedSnowman.id; }) : null;
    if (!sm) { draggedSnowman = null; return false; }
    var d = draggedSnowman; draggedSnowman = null; sm.carried = false;
    if (sm.masses.length < 3) return false;
    var sdrop = dropCandidates(sm.x, sm.bottomY), best = sdrop.best, plantY = sdrop.plantY;   /* 距离口径同以前：底球球心到雪面顶 */
    var nx = best >= 0 ? Math.max(ranges[best].x0 + 9, Math.min(ranges[best].x1 - 9, sm.x)) : d.origX;
    if (best >= 0 && snowmen.some(function (t) { return t !== sm && t.region === best && Math.abs(t.x - nx) < 30; })) best = -1;
    if (best < 0) {
      /* 没法直接种上去（落点被别的雪人占了、罩在控件上；或者近处根本没有雪面）：从松手的高度掉到落点（同树，见 fallSpot），
       * 完整落到那儿不碎；哪儿都站不下、或者松手处就在输入卡片这类控件里面，才回原位。 */
      var sbr = snowmanBottomRadius(sm), stot = snowmanTotalHeight(sm);
      var sfall = fallSpot(sm.x, sm.bottomY, function (region, x) {
        return !snowmen.some(function (t) { return t !== sm && t.region === region && Math.abs(t.x - x) < 30; });
      }, sbr, stot);
      if (!sfall) { sm.x = d.origX; sm.bottomY = d.origBottomY; return false; }
      sm.region = sfall.region; sm.x = sfall.x; sm.user = true;
      decor.put({ id: "snowman." + sm.id, kind: "snowman", region: sfall.region, x: sfall.x, half: sbr, auto: false });
      sm.dragFall = { vy: 0, target: sfall.plantY };
      return true;
    }
    sm.region = best; sm.x = nx; sm.user = true;
    decor.put({ id: "snowman." + sm.id, kind: "snowman", region: best, x: nx, half: snowmanBottomRadius(sm), auto: false });
    sm.dragFall = { vy: 0, target: plantY };
    return true;
  }
  function tapTree(x, y) {
    for (var i = 0; i < trees.length; i++) {
      var tr = trees[i], sc = tr.scale || 0.84;
      if (Math.abs(x - tr.x) <= 28 * sc && y <= tr.baseY + 8 && y >= tr.baseY - 80 * sc) {
        tr.tapCount = activeClock - tr.lastTapT < 2.4 ? tr.tapCount + 1 : 1;
        tr.lastTapT = activeClock;
        triggerTreeShake(tr, tr.tapCount >= 3);
        if (tr.tapCount >= 3) { tr.tapCount = 0; pushBurst(tr.x, tr.baseY - 46 * sc, true, 14); }
        return true;
      }
    }
    return false;
  }
  /* 礼物拖拽（雪景 1.2.5，用户要求清点「哪些不能拖拽或者放置到输入框外」）：按住礼物可以拖走，松手与树同一套落点规则
   * （近处有雪面就落到雪面上，没有就掉到正下方第一个能站的雪面）；按住没动就松手＝打开（输入层回放 openGiftAt）。拖过的礼物是用户摆件：
   * 不再 36 秒后淡出，不被分配器改投别的面。 */
  var draggedGift = null;
  function grabGiftAt(x, y) {
    for (var i = gifts.length - 1; i >= 0; i--) {
      var g = gifts[i];
      if (g.fading > 0) continue;
      if (Math.hypot(x - g.x, y - g.y) <= 22) {
        draggedGift = { id: g.id, origX: g.x, origY: g.y, origRegion: g.region, wasResting: g.resting === true };
        g.carried = true;
        return g.id;
      }
    }
    return null;
  }
  function dragGift(id, x, y) {
    var g = gifts.find(function (item) { return item.id === id; });
    if (!g || !draggedGift || draggedGift.id !== id || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    var maxX = width;
    for (var ri = 0; ri < ranges.length; ri++) if (ranges[ri].x1 > maxX) maxX = ranges[ri].x1;
    g.x = Math.max(6, Math.min(maxX - 6, x)); g.y = Math.max(24, Math.min(height - 2, y));
    return true;
  }
  function releaseGift() {
    var g = draggedGift ? gifts.find(function (item) { return item.id === draggedGift.id; }) : null;
    if (!g) { draggedGift = null; return false; }
    var d = draggedGift; draggedGift = null; g.carried = false;
    /* 没挪过就放下（取消、失焦、卸载）：原样放回，不算拖过、不变成用户摆件。 */
    if (Math.abs(g.x - d.origX) < 0.5 && Math.abs(g.y - d.origY) < 0.5) { g.x = d.origX; g.y = d.origY; g.region = d.origRegion; g.resting = d.wasResting; return false; }
    /* 礼物停在雪面时 y＝雪面顶 −3（礼身一半埋在雪里）：落点距离按礼身下沿算。 */
    var gdrop = dropCandidates(g.x, g.y + 9), best = gdrop.best;
    if (best >= 0) {
      g.region = best; g.x = Math.max(ranges[best].x0 + 9, Math.min(ranges[best].x1 - 9, g.x)); g.slotX = undefined;
      g.user = true; g.resting = false; g.vx = 0; g.vy = 0;   /* 从松手处落到雪面上（物理落地，带一次小弹跳） */
      decor.put({ id: "gift." + g.id, kind: "gift", region: best, x: g.x, half: 9, auto: false });
      return true;
    }
    /* 没法直接种上去（落点罩在控件上；或者近处根本没有雪面）：从松手的高度掉到落点（同树，见 fallSpot）；哪儿都站不下才回原处。
     * 礼物之间不查间距（直接落位也不查），只是胶囊顶上已经停着礼物的不再往上叠——叠上去两件完全重合，看不出有两件。 */
    var gfall = fallSpot(g.x, g.y + 9, function (region, x) {
      return surfaceRoles[region] !== "capsule" || !gifts.some(function (t) { return t !== g && t.region === region && Math.abs(t.x - x) < 18; });
    }, 9, 18);
    if (gfall) {
      g.region = gfall.region; g.x = gfall.x; g.slotX = undefined;
      g.user = true; g.resting = false; g.vx = 0; g.vy = 0;
      decor.put({ id: "gift." + g.id, kind: "gift", region: gfall.region, x: gfall.x, half: 9, auto: false });
      return true;
    }
    g.x = d.origX; g.y = d.origY; g.region = d.origRegion; g.resting = d.wasResting;
    return false;
  }
  /* F3 原子领取：礼物按唯一 id 存在、命中即在同一次同步调用里 splice 摘除——同一帧重复调用（点击回放、
   * 靠近/扫过的收集）对同一份礼物至多成功一次，第二次找不到它，天然幂等；手里正拖着的也在此一并释放。
   * 点击优先：靠近收集（collectNearbyGifts）只认自动礼物，不与这里争用户摆件。 */
  function openGiftAt(x, y) {
    for (var i = gifts.length - 1; i >= 0; i--) {
      var g = gifts[i];
      if (Math.hypot(x - g.x, y - g.y) <= 22) {
        if (draggedGift && draggedGift.id === g.id) draggedGift = null;
        gifts.splice(i, 1);
        decor.remove("gift." + g.id);
        pushBurst(g.x, g.y, true, 8);
        pushPrize(g.x, g.y);
        return true;
      }
    }
    return false;
  }
  function spawnBuddySnowman(b) {
    if (!snowmenEnabled || snowmen.length >= 4 || !ranges[b.region]) return false;
    var lane = ranges[b.region];
    /* SnowTale buildSnowman (Buddies.swift:1486-1512): Dock [15,11,8] / ground [19,14,10]. */
    var radii = ledges[b.region] ? [15, 11, 8] : [19, 14, 10];
    /* 自动雪人落在伙伴这一侧的空地（1.3.2 后段，用户：雪人只在左侧活动，请随机两侧都活动）——以前恒落在
     * 面宽 16% 处（左锚），现在按伙伴序号奇偶在左右空地轮换：请求点给左／右 16%，分配器按请求点定锚侧。
     * 落位由分配器裁决，没位就不堆。 */
    var laneW = lane.x1 - lane.x0, smRel = (b.idx % 2 === 0) ? 0.16 : 1 - 0.16;
    var desiredX = Math.max(lane.x0 + 22, Math.min(lane.x1 - 22, lane.x0 + laneW * smRel + (b.idx % 2 === 0 ? 1 : -1) * b.idx * 9));
    var existing = snowmen.filter(function (m) { return m.region === b.region; });
    var sx = safeSnowmanXIn(piles[b.region], lane, desiredX, radii, existing);
    if (sx === null) return false;
    var spot = decor.place({ id: "snowman." + (nextSnowmanId + 1), kind: "snowman", region: b.region, x: sx, half: radii[0], seed: 31 + b.idx });
    if (!spot.ok) return false;
    sx = safeSnowmanXIn(piles[b.region], lane, spot.x, radii, existing);
    if (sx === null) return false;
    var top = piles[b.region].topAt(sx);
    var totalH = 2 * (radii[0] + radii[1] + radii[2]);
    var minY = ledges[b.region] ? 8 : lane.top + 4;
    if (top === null || top - totalH < minY) return false;
    var masses = radii.map(function (r) { return Math.PI * r * r * 0.7; });
    var totalMass = masses[0] + masses[1] + masses[2];
    if (input + totalMass > Number.MAX_SAFE_INTEGER) return false;
    feed(totalMass, "buddy-snowman-build");
    snowmen.push({ id: ++nextSnowmanId, region: b.region, x: sx, bottomY: top - radii[0], masses: masses, mass: totalMass, wobbleT: 0.45 });
    if (!preview) { snowmenCreated++; metric("snowmenBuilt"); }
    pushBurst(sx, top - 28, true, 8);
    return true;
  }
  function fireBuddyCannon(b) {
    var candidates = [];
    for (var ti = 0; ti < trees.length; ti++) {
      var tr = trees[ti], tdx = Math.abs(tr.x - b.x);
      if (tdx > 75 && tdx < 560) candidates.push({ kind: "tree", ref: tr, x: tr.x, y: tr.baseY - 34 * (tr.scale || 1) });
    }
    for (var si = 0; si < snowmen.length; si++) {
      var sm = snowmen[si], sdx = Math.abs(sm.x - b.x);
      if (sdx > 75 && sdx < 560) candidates.push({ kind: "snowman", ref: sm, x: sm.x, y: sm.bottomY - 12 });
    }
    for (var bi = 0; bi < buddies.length; bi++) {
      var ob = buddies[bi], bdx = Math.abs(ob.x - b.x);
      if (ob !== b && !ob.falling && ob.ladderProgress < 0 && bdx > 75 && bdx < 560) candidates.push({ kind: "buddy", ref: ob, x: ob.x, y: ob.y - 20 });
    }
    if (!candidates.length) return false;
    var target = candidates[Math.floor(rand(0, candidates.length)) % candidates.length];
    b.dir = target.x >= b.x ? 1 : -1;
    var cx = Math.max(ranges[b.region].x0 + 18, Math.min(ranges[b.region].x1 - 18, b.x + b.dir * 26));
    var cy = b.y;
    var rawDx = Math.max(60, Math.abs(target.x - cx)), rawDy = (cy - 16) - target.y;
    var aim = Math.max(0.34, Math.min(0.70, Math.atan2(rawDy + rawDx * 0.42, rawDx)));
    cannons.push({ id: ++nextCannonId, buddyId: b.id, region: b.region, x: cx, y: cy, dir: b.dir, aim: aim,
      target: target, age: 0, fired: false, life: 2.6, smokeCount: 0, recoil: 0 });
    b.action = "idle"; b.timer = 2.8; b.cannonActiveUntil = activeClock + 2.8;
    b.cannonCooldown = rand(14, 24); b.lastShotT = activeClock;
    return true;
  }
  function grabBuddy(x, y) {
    if (!buddiesEnabled) return null;
    for (var i = buddies.length - 1; i >= 0; i--) {
      var b = buddies[i];
      if (b.transferHidden) continue;   /* 交接隐藏中：不参与物理与抓取 */
      var hx = b.wallSide !== 0 ? b.x - b.wallSide * 22 : b.x;
      var hy = b.wallSide !== 0 ? b.y : b.y - 24;
      if (Math.hypot(x - hx, y - hy) <= 34) {
        /* 用户拖动已锁定的企鹅：源方主动中止本次交接（IF-v1.1 §B v1.1.1，reason "dragging"）后再正常抓起。
         * W4：拖动立即取消 AI——意图与目标占用释放一次（04-WORLD：拖动立即取消 AI，占用释放一次）。 */
        if (b.transferLock) transferSourceAbort("dragging");
        if (b.intent || b.intentCarry) bdDrop(b);
        if (b.ladderProgress >= 0 || b.ladderId !== null) releaseLadder(b);
        b.ladderArriving = false;
        if (b.action === "toLadder") b.action = "stroll";
        b.hasParachute = false; b.wallSide = 0; b.falling = false; b.vx = 0; b.vy = 0; b.jellyWobbleT = 0.5;
        draggedBuddy = { buddy: b, ox: b.x - x, oy: b.y - y, downX: x, downY: y, vx: 0, vy: 0, lastX: x, lastY: y };
        return b.id;
      }
    }
    return null;
  }
  function dragBuddy(x, y, dt) {
    if (!draggedBuddy) return false;
    var b = draggedBuddy.buddy;
    var ddt = Math.max(0.008, dt || stepSize);
    var vx = (x - draggedBuddy.lastX) / ddt, vy = (y - draggedBuddy.lastY) / ddt;
    var blend = 1 - Math.pow(0.72, ddt * 60);
    draggedBuddy.vx = draggedBuddy.vx * (1 - blend) + vx * blend;
    draggedBuddy.vy = draggedBuddy.vy * (1 - blend) + vy * blend;
    draggedBuddy.lastX = x; draggedBuddy.lastY = y;
    b.x = Math.max(16, Math.min(width - 16, x + draggedBuddy.ox));
    b.y = Math.max(36, Math.min(height - 4, y + draggedBuddy.oy));
    return true;
  }
  function releaseBuddy(x, y) {
    if (!draggedBuddy) return false;
    var drag = draggedBuddy; draggedBuddy = null;
    var b = drag.buddy;
    var dist = Math.hypot((x === undefined ? drag.lastX : x) - drag.downX, (y === undefined ? drag.lastY : y) - drag.downY);
    var spd = Math.hypot(drag.vx, drag.vy);
    if (dist < 8 && spd < 90) {
      b.tapCount = activeClock - b.lastTapT < 2.0 ? b.tapCount + 1 : 1;
      b.lastTapT = activeClock;
      if (b.tapCount >= 3) {
        b.tapCount = 0;
        pushBurst(b.x, b.y - 52, true, 16);
        buddies.forEach(function (ob) { ob.vy = -240; ob.falling = true; pushBurst(ob.x, ob.y - 26, true, 4); });
      } else {
        var mode = b.reactionIndex++ % 3;
        if (mode === 0) { b.vy = -260; b.falling = true; b.spinT = 0.46; b.spinDur = 0.46; pushBurst(b.x, b.y - 28, true, 6); }
        else if (mode === 1) { b.jellyWobbleT = 0.6; for (var k = 0; k < 8; k++) pushClump(b.x + rand(-10, 10), b.y - 8, rand(-90, 90), rand(-120, -40)); }
        else { b.vy = -195; b.falling = true; if (snowballsEnabled) { var bid = createBall(b.region, b.x); if (bid !== null) throwBall(bid, b.dir * rand(130, 240), -rand(190, 260)); } }
      }
      return true;
    }
    if ((b.x <= 68 || b.x >= width - 68) && b.y < height - 60) {
      b.wallSide = b.x <= 68 ? -1 : 1; b.x = b.wallSide < 0 ? 4 : width - 4;
      b.wallTimer = rand(24, 30); b.falling = false;
      return true;
    }
    b.falling = true;
    b.vx = Math.max(-950, Math.min(950, drag.vx * 0.62));
    b.vy = Math.max(-880, Math.min(550, drag.vy * 0.62));
    b.jellyWobbleT = 0.58;
    return true;
  }
  function ballAt(x, y) {
    var best = null;
    for (var i = 0; i < balls.length; i++) {
      var b = balls[i], r = Math.sqrt(b.mass / (Math.PI * 0.7));
      if (Math.hypot(x - b.x, y - b.y) <= r + 8 && (!best || b.y < best.y)) best = b;
    }
    return best ? best.id : null;
  }
  function ballX(id) { var ball = balls.find(function (item) { return item.id === id; }); return ball ? ball.x : null; }
  /* 直接按在雪球上抓起（雪景 1.2.5，用户要求：雪球能拖着走、甩出去）。只排除手里的与不出镜的（判据见下 ballHidden）；
   * 摞着的球也抓得起（用户要求「叠加在一起的时候无法拖动」）：抓上面的只拿走那一个，抓下面的则上面的球失去依托、落回雪面。
   * 命中半径同 ballAt（r+8），重叠时取最上面那个。
   * SnowFX 5.2（真机反馈：球停在输入框下沿、球身压在工具栏按钮上时拖不动）：strict＝只认绘制半径的球身——
   * 指针落在宿主控件上时输入层按这个口径抓球，球身之外的光环与控件其余部分照旧放行给宿主。 */
  /* 球的出镜与可抓（SnowFX 5.2，用户真机反馈：球停在输入框下沿时看得见却拖不动）。此前快照用球对象上不存在的
   * ball.radius 判可见性（恒 NaN → 两个判定恒假），「不出镜」对球从未生效；抓取却按真实半径把停在控件下沿之下的球
   * 判成「控件背后」拒抓——画得出来却抓不到。现在画与抓同一个判据：掉进卡片内部（檐面以下）的球不画也抓不到；
   * 停在雪面上、球身压着控件下沿的球照常出镜、照常抓（球身之外是否让给宿主控件由输入层按 strict 口径决定）。 */
  function ballHidden(ball) { return !ball.held && insideCard(ball.region, ball.x, ball.y + radiusOf(ball)); }
  function grabBallAt(x, y, strict) {
    var best = null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    for (var i = 0; i < balls.length; i++) {
      var b = balls[i], r = radiusOf(b), reach = r + (strict === true ? 0 : 8);
      if (b.held || Math.hypot(x - b.x, y - b.y) > reach || ballHidden(b)) continue;
      if (!best || b.y < best.y) best = b;
    }
    if (!best) return null;
    best.held = true; best.grounded = false; best.airborne = false; best.thrown = false; best.supportId = null;
    best.vx = 0; best.vy = 0; best.stableSteps = 0;
    return best.id;
  }
  /* 手里的球跟指针走（整张视口内自由移动，可以拖到雪面上方的高处）；球所属的面等落地时再定。 */
  function dragBall(id, x, y) {
    var ball = balls.find(function (item) { return item.id === id; });
    if (!ball || !ball.held || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    ball.x = Math.max(0, Math.min(width, x)); ball.y = Math.max(0, Math.min(height, y));
    return true;
  }
  /* 甩出去的雪球砸散：三段粒子——贴地的雾团（大、几乎不动、很快淡掉）、沿上半平面扇形溅出的雪块（吃满重力）、
   * 低重力飘散的粉末。随机数在调用方取，档位 ≥1 只是不出生；三段合计 ≤ 62，在雪块池上限 64 之内。 */
  function burstBall(x, y, radius, vx, vy) {
    var impact = Math.min(1, Math.hypot(vx, vy) / 700);
    var puffs = Math.min(10, Math.round(6 + radius * 0.2)), chunks = Math.min(24, Math.round(10 + radius * 0.9)), powder = Math.min(28, Math.round(16 + radius * 1.4));
    for (var i = 0; i < puffs; i++) {
      var pa = rand(0, Math.PI * 2), pd = rand(0, radius * 0.7), pr = rand(radius * 0.3, radius * 0.5);
      pushClump(x + Math.cos(pa) * pd, y + Math.sin(pa) * pd * 0.6, rand(-30, 30), rand(-60, -10), pr, rand(0.22, 0.4), 0.05);
    }
    for (var c = 0; c < chunks; c++) {
      var ca = rand(-Math.PI * 0.92, -Math.PI * 0.08), cs = rand(120, 300) * (0.6 + 0.4 * impact), cr = rand(1.8, Math.max(2.2, radius * 0.22));
      pushClump(x + rand(-radius, radius) * 0.5, y - rand(0, radius * 0.6), Math.cos(ca) * cs + vx * 0.18, Math.sin(ca) * cs, cr, rand(0.6, 1.0), 1);
    }
    for (var p = 0; p < powder; p++) {
      var qa = rand(-Math.PI, 0), qs = rand(40, 190), qr = rand(1.1, 2.4);
      pushClump(x + rand(-radius, radius) * 0.4, y + rand(-radius, 0) * 0.3, Math.cos(qa) * qs, Math.sin(qa) * qs, qr, rand(0.45, 0.9), 0.25);
    }
  }
  /* F11 的第一个真实消费者：伙伴走过雪面留脚印。每只每步至多一次、步频限 ≥0.25s／只；
   * 半径 6–9（按 idx 轮换）、压力 0.25；stampFoot 是列内质量转移（压实），雪量账本守恒不变。
   * 脚下没有雪（topAt ≤0.5px）不落：裸地不印。 */
  function buddyStepFoot(b, dt) {
    if (b.falling || b.ladderProgress >= 0 || b.region < 0 || b.region >= piles.length) return;
    if (b.footClock === undefined) { b.footClock = 0.2 + 0.1 * (b.idx % 3); b.footX = b.x; }
    b.footClock -= dt;
    if (b.footClock > 0) return;
    /* 站着不动不盖章（1.3.2 后段，用户：雪堆上的黑色东西太丑）——原地每 0.5s 一枚同位印会叠成黑团；
     * 与上次盖印位置相距 ≥5px（真在走）才落印。散步是直接改 x（不走 vx），所以用位置差判定。 */
    var moved = Math.abs(b.x - b.footX);
    b.footX = b.x;
    if (moved < 5) { b.footClock = 0.2; return; }
    var top = piles[b.region].topAt(b.x);
    if (top === null || top <= 0.5) { b.footClock = 0.1; return; }
    b.footClock = 0.5;
    /* 脚印跟着脚走（1.3.2 后段）：左右脚交替（行进方向 ±2×scale、深浅 ±1.3×scale 各错开），印面按物种脚宽
     * 表 BUDDY_FOOT_W×scale 折算——不再全是同一个 4.2×1.7 的中心点（用户：印子和雪人的脚对不上）。 */
    b.footParity = !b.footParity;
    var bs = b.scale || 1, side = b.footParity ? 1 : -1, fw = (BUDDY_FOOT_W[b.kind] || 24) * bs;
    /* SnowFX 5.2 R2 复核：单步下陷钳到 2.5px×体型——与脚的画面下陷同量级（旧写法按列高比例压实，深雪里一步陷十几像素）。 */
    stampFoot(b.region, b.x, 6 + (b.idx % 4), 0.25,
      { dx: side * 2.0 * bs, dy: side * 1.3 * bs, rx: fw / 5.2, ry: fw / 5.2 * 0.45, maxDrop: 2.5 * bs });
  }
  /* ── RaxBox 2.1 · W4（04-WORLD「自主伙伴」）：意图执行层（物理层独占坐标与接触） ──
   * 引擎（35）与物种脚本（36）只提意图；移动／接触／脚印／特效全在这里按原物理步推进。
   * 目标查找只读「每区域可达目标索引」（bdReach，至多每 30 物理步重建一次＝2Hz），决策拍由引擎按
   * (step + id) % 15 分片——任何一步都不做逐帧全局搜索（18 只并发：每步期望 1.2 次决策）。
   * 优先序（04-WORLD）由调用点顺序实现：销毁／安全暂停、拖动、掉落/降落伞、铲车避险、攀爬、冰场交接
   * 停摆门全部在本块之前的 continue 分支里；意图只在漫步／发呆接单（zuBuddyIntentFree）；
   * 铲车 0.6s 预测扫掠区里立即放弃意图优先让道；目标超时／消失／占用被夺 → 放弃回可达状态。 */
  var bdReachCache = null, bdReachStamp = -1;
  function bdReach(region) {
    if (!bdReachCache || bdReachStamp !== physStep - (physStep % 30)) {
      bdReachCache = new Array(piles.length);
      bdReachStamp = physStep - (physStep % 30);
    }
    var idx = bdReachCache[region];
    if (idx) return idx;
    idx = { balls: [], trees: [], gifts: [], fire: null };
    for (var i = 0; i < balls.length; i++) if (balls[i].region === region && !balls[i].held) idx.balls.push({ id: balls[i].id, key: "ball:" + balls[i].id, x: balls[i].x, radius: Math.sqrt(balls[i].mass / (Math.PI * 0.7)) });
    for (var t = 0; t < trees.length; t++) if (trees[t].region === region && trees[t].removingT === undefined && !trees[t].falling) idx.trees.push({ id: trees[t].id, key: "tree:" + trees[t].id, x: trees[t].x });
    for (var g = 0; g < gifts.length; g++) if (gifts[g].region === region && gifts[g].resting && !gifts[g].carried) idx.gifts.push({ id: gifts[g].id, key: "gift:" + gifts[g].id, x: gifts[g].x, style: gifts[g].style });
    if (campfire && campfire.region === region) idx.fire = { key: "fire", x: campfire.x, lit: campfire.lit === true };
    bdReachCache[region] = idx;
    return idx;
  }
  function bdResolveTarget(key) {
    if (typeof key !== "string") return null;
    var sep = key.indexOf(":"), kind = sep < 0 ? key : key.slice(0, sep), id = sep < 0 ? "" : key.slice(sep + 1), i;
    if (kind === "fire") return campfire && campfire.lit === true ? key : null;
    if (kind === "ball") { for (i = 0; i < balls.length; i++) if (String(balls[i].id) === id) return key; return null; }
    if (kind === "tree") { for (i = 0; i < trees.length; i++) if (String(trees[i].id) === id && trees[i].removingT === undefined) return key; return null; }
    if (kind === "gift") { for (i = 0; i < gifts.length; i++) if (String(gifts[i].id) === id) return key; return null; }
    return null;
  }
  /* 意图接单资格描述符（35 的 zuBuddyIntentFree 真值表输入）；plowRisk＝0.6s 预测扫掠区（04-WORLD）。 */
  function bdDescriptor(b) {
    return { leaving: b.leaving === true, dragging: !!(draggedBuddy && draggedBuddy.buddy === b),
      falling: b.falling === true, parachute: b.hasParachute === true,
      plowRisk: !!(plow && plow.region === b.region && Math.abs(plow.x + (plow.vx || 0) * 0.6 - b.x) < 62 * (plow.scale || 1) + 18),
      climbing: b.ladderProgress >= 0, toLadder: b.action === "toLadder", wall: b.wallSide !== 0,
      transferLock: b.transferLock === true, cannon: activeClock < b.cannonActiveUntil,
      carrying: b.carriedGift !== null || b.intentCarry != null, cheering: b.cheerT > 0,
      hidden: b.transferHidden === true, action: b.action };
  }
  /* 每区域可达目标索引喂给 36 的 want()；全部只读、区域范围（18 只并发也不做全局扫描）。 */
  function bdSpeciesCtx(zn) {
    var ledge = -1;
    for (var li = 0; li < piles.length; li++) if (ledges[li]) { ledge = li; break; }
    function hangableTreeOf(region, x) {
      var list = bdReach(region).trees, best = null, bd = 420;
      for (var i = 0; i < list.length; i++) { var d = Math.abs(list[i].x - x); if (d < bd) { bd = d; best = list[i]; } }
      return best;
    }
    return {
      t: activeClock, aiPhase: aiPhase, windNorm: windNow.x / 150,
      stormy: blizzardT > 0 || (wxTargets.active && wxTargets.scene === "storm"),
      rinkFrozen: rinkPhaseNow === "frozen",
      snowmenEnabled: snowmenEnabled, giftsEnabled: treeConfig.gifts === true,
      composerX: ledge >= 0 ? (ranges[ledge].x0 + ranges[ledge].x1) / 2 : width / 2,
      cooldownMul: buddyAutonomy === "active" ? 0.6 : 1,
      reach: bdReach,
      nearestBall: function (region, x, maxDist, maxRadius) {
        var list = bdReach(region).balls, best = null, bd = maxDist || 300;
        for (var i = 0; i < list.length; i++) {
          var d = Math.abs(list[i].x - x);
          if (d < bd && (!maxRadius || list[i].radius <= maxRadius)) { bd = d; best = list[i]; }
        }
        return best;
      },
      nearestTree: function (region, x, maxDist) {
        var list = bdReach(region).trees, best = null, bd = maxDist || 320;
        for (var i = 0; i < list.length; i++) { var d = Math.abs(list[i].x - x); if (d < bd) { bd = d; best = list[i]; } }
        return best;
      },
      nearestGift: function (region, x, maxDist) {
        var list = bdReach(region).gifts, best = null, bd = maxDist || 360;
        for (var i = 0; i < list.length; i++) { var d = Math.abs(list[i].x - x); if (d < bd) { bd = d; best = list[i]; } }
        return best;
      },
      fireIn: function (region) { return bdReach(region).fire; },
      snowmanCount: function (region) { var n = 0; for (var i = 0; i < snowmen.length; i++) if (snowmen[i].region === region) n++; return n; },
      softSpot: function (region, x) {   /* 软雪＝本面雪量足以堆雪人的区域中心近似：取面内离伙伴 ≥60px 的宽开放带中点 */
        if (region < 0 || region >= piles.length || !ranges[region] || ranges[region].x1 - ranges[region].x0 < 120) return null;
        var r = ranges[region], mid = (r.x0 + r.x1) / 2;
        return Math.abs(mid - x) > 40 ? mid : (x < mid ? Math.min(r.x1 - 40, mid + 60) : Math.max(r.x0 + 40, mid - 60));
      },
      shelterX: function (region, x, windNorm) {   /* 背风处：风往正方向吹就去左端，反之右端 */
        var r = ranges[region];
        if (!r || r.x1 - r.x0 < 80) return null;
        return windNorm >= 0 ? r.x0 + 24 : r.x1 - 24;
      },
      anchorOf: function (region, x) {   /* 出发区近似：区域中心（小狗叼回方向） */
        var r = ranges[region];
        return r ? (r.x0 + r.x1) / 2 : x;
      },
      hangableTree: hangableTreeOf,
      giftWithTree: function (region, x) {   /* 小精灵：挑「旁边有树可挂」的最近 resting 礼物（同一区域） */
        var glist = bdReach(region).gifts, best = null, bd = 360;
        for (var i = 0; i < glist.length; i++) {
          var d = Math.abs(glist[i].x - x);
          if (d < bd && hangableTreeOf(region, glist[i].x)) { bd = d; best = glist[i]; }
        }
        return best ? { gift: best, tree: hangableTreeOf(region, best.x) } : null;
      }
    };
  }
  function buddyIntentTick(zn) {
    if (!bdActive() || !buddies.length) return;
    bdEng.sync(buddies);
    var ctx = bdSpeciesCtx(zn);
    bdEng.tick({ t: activeClock, step: physStep, autonomy: buddyAutonomy, buddies: buddies,
      describe: bdDescriptor,
      propose: function (b, engCtx, m) { return zuSpeciesPropose(b, ctx, m, bdEng); },
      resolve: bdResolveTarget });
  }
  /* 放弃意图（物理入口统一走这里）：被携带的礼物就地归还原平台（不再标记 carried， resting 保持 false
   * ——失效目标不再被重复认领），占用由引擎释放一次。 */
  function bdDrop(b) {
    if (b.intentCarry) { b.intentCarry.carried = false; b.intentCarry = null; }
    if (bdEng) bdEng.dropIntent(b);
    else b.intent = null;
  }
  function bdBallById(id) { for (var i = 0; i < balls.length; i++) if (balls[i].id === id) return balls[i]; return null; }
  function bdTreeById(id) { for (var i = 0; i < trees.length; i++) if (trees[i].id === id && trees[i].removingT === undefined && !trees[i].falling) return trees[i]; return null; }
  function bdGiftById(id) { for (var i = 0; i < gifts.length; i++) if (gifts[i].id === id) return gifts[i]; return null; }
  /* 特效分发：全部走既有物理入口（球物理／树抖落／雪人生成／礼物通道），不发明新坐标写入。 */
  function bdApplyEffect(b, it) {
    if (!it || !it.effect) return;
    if (it.effect === "ball-push" && it.effectArg) {
      var ball = bdBallById(it.effectArg.ballId);
      if (ball && ball.grounded && ball.supportId === null) {
        var dir = it.effectArg.deliver ? (it.effectArg.deliverX >= ball.x ? 1 : -1) : (ball.x >= b.x ? 1 : -1);
        ball.rollVx = dir * 130; ball.stableSteps = Math.max(ball.stableSteps, 6);
      }
      return;
    }
    if (it.effect === "tree-shake" && it.effectArg) {
      var tree = bdTreeById(it.effectArg.treeId);
      if (tree) triggerTreeShake(tree, false);
      return;
    }
    if (it.effect === "roll-build") {
      var bid = createBall(b.region, Math.max(ranges[b.region].x0 + 6, Math.min(ranges[b.region].x1 - 6, b.x + b.dir * 20)));
      if (bid !== null) { var nb = bdBallById(bid); if (nb) nb.rollVx = -b.dir * 80; }
      if (snowmenEnabled && snowmen.length < 4) spawnBuddySnowman(b);
      pushBurst(b.x, b.y - 30, true, 8);
      return;
    }
    if (it.effect === "gift-take" && it.effectArg) {
      var gift = bdGiftById(it.effectArg.giftId);
      if (gift && !gift.carried) { gift.carried = true; b.intentCarry = gift; }
      return;
    }
    if (it.effect === "gift-hang" && it.effectArg) {
      var tr2 = bdTreeById(it.effectArg.treeId);
      if (tr2 && b.intentCarry) {
        hangGiftOnTree(tr2, b.intentCarry.style, b.intentCarry.waveId || 0);
        for (var gi = gifts.length - 1; gi >= 0; gi--) if (gifts[gi] === b.intentCarry) gifts.splice(gi, 1);
        pushGlint(tr2.x, tr2.baseY - 40 * (tr2.scale || 0.84));
        b.intentCarry = null;
      }
      return;
    }
  }
  /* 动作相姿态：只写既有 pose 通道（hopY/tilt/pawSwing/scaleX/scaleY）——A04 渲染层按 renderSnapshot 的
   * intentPose 选帧做原创补帧，物理层不发明新骨骼。 */
  function bdPose(b, it) {
    var prog = it.actDur > 0 ? 1 - it.phaseT / it.actDur : 1, w = activeClock;
    switch (it.pose) {
      case "sleep": b.hopY = 0; b.tilt = 0; b.pawSwing = 0; b.scaleY = 0.9 + Math.sin(w * 1.8 + b.idx) * 0.03; b.scaleX = 1.06; return;
      case "push": case "roll": b.hopY = Math.abs(Math.sin(w * 9 + b.idx)) * 2; b.tilt = b.dir * 0.12; b.pawSwing = Math.sin(w * 9) * 0.6; return;
      case "sniff": b.hopY = Math.abs(Math.sin(w * 4 + b.idx)) * 1; b.tilt = 0.22; b.pawSwing = 0; return;
      case "reach": b.hopY = 0; b.tilt = b.dir * 0.18; b.pawSwing = 0.85; return;
      case "curl": b.hopY = 0; b.tilt = 0; b.pawSwing = 0; b.scaleX = 0.86; b.scaleY = 0.8; return;
      case "paws": b.hopY = 0; b.tilt = 0; b.pawSwing = Math.sin(w * 12) * 0.5; b.scaleX = 1; b.scaleY = 1; return;
      case "stretch": b.hopY = 0; b.tilt = 0; b.pawSwing = 0.4; b.scaleY = 1 + Math.sin(prog * Math.PI) * 0.12; b.scaleX = 0.94; return;
      case "wave": b.hopY = 0; b.tilt = 0; b.pawSwing = Math.sin(w * 10) > 0 ? 0.95 : -0.25; b.scaleX = 1; b.scaleY = 1; return;
      case "skate": b.hopY = Math.abs(Math.sin(w * 7 + b.idx)) * 1.5; b.tilt = Math.sin(w * 7) * 0.08; b.pawSwing = Math.sin(w * 7) * 0.3; b.scaleX = 1; b.scaleY = 1; return;
      case "tidy": b.hopY = Math.abs(Math.sin(w * 6 + b.idx)) * 1.2; b.tilt = 0; b.pawSwing = Math.sin(w * 6) * 0.35; b.scaleX = 1; b.scaleY = 1; return;
      case "glance": b.hopY = 0; b.tilt = 0; b.pawSwing = 0; b.scaleX = 1; b.scaleY = 1; return;
      case "take": case "hang": b.hopY = Math.abs(Math.sin(w * 10 + b.idx)) * 2; b.tilt = 0; b.pawSwing = 0.7; b.scaleX = 1; b.scaleY = 1; return;
      default: b.hopY = Math.abs(Math.sin(w * 13 + b.idx)) * 4; b.tilt = 0; b.pawSwing = Math.sin(w * 13) * 0.5; b.scaleX = 1; b.scaleY = 1;
    }
  }
  /* 意图执行（每物理步、每个有意图的伙伴一次）：approach → act → [deliver → act2] → feedback → recover。
   * 移动＝既有漫步机制（檐面硬区让位、脚印、bounds）；接触／特效在 act 中点一次；any abort → bdDrop。
   * 返回 true＝本步已被意图消费（外层 continue，跳过既有玩法分支）。 */
  function intentStep(b, zn) {
    var it = b.intent;
    if (!it) return false;
    /* 铲车 0.6s 预测扫掠区里优先让道：立即放弃意图（安全 ＞ 一切目标动作）。 */
    if (bdDescriptor(b).plowRisk) { bdDrop(b); return false; }
    if (it.phase === "approach") {
      var stop = it.stopAt || 10;
      if (it.targetRegion !== b.region || it.targetKey === null) { it.phase = "act"; it.phaseT = it.actDur || 1; }
      else if (Math.abs(b.x - it.targetX) <= stop) { it.phase = "act"; it.phaseT = it.actDur || 1; }
      else {
        var spd = b.speed * (it.approachSpeed || 1) * (b.scale || 1), fromX = b.x;
        b.dir = it.targetX >= b.x ? 1 : -1;
        b.x += b.dir * spd * stepSize;
        if (b.dir > 0 ? b.x >= it.targetX - stop * 0.5 : b.x <= it.targetX + stop * 0.5) b.x = it.targetX - b.dir * stop * 0.5;
        var shel = ledgeShelterX(b.region, b.x, fromX, buddyPad(b));
        if (shel !== null) b.x = shel;
        if (zn && (b.x < zn.zone.lo || b.x > zn.zone.hi)) { bdDrop(b); return false; }   /* 目标在侧区外：放弃不跨区 */
        b.y = buddyFloorY(b.region, b.x);
        buddyStepFoot(b, stepSize);
        b.hopY = Math.abs(Math.sin(activeClock * 12 + b.idx * 1.4)) * 3.2;
        b.tilt = Math.sin(activeClock * 12 + b.idx * 1.4) * 0.05;
        b.pawSwing = Math.sin(activeClock * 12 + b.idx * 1.4) * 0.3;
        return true;
      }
    }
    if (it.phase === "act") {
      var prevT = it.phaseT;
      it.phaseT = Math.max(0, (it.phaseT || it.actDur || 1) - stepSize);
      bdPose(b, it);
      var mid = (it.actDur || 1) * 0.5;
      if (prevT >= mid && it.phaseT < mid) bdApplyEffect(b, it);
      if (b.intentCarry) { b.intentCarry.x = b.x; b.intentCarry.y = b.y - 30 * (b.scale || 1); }
      if (it.phaseT <= 0) {
        if (it.action === "nap") bdEng.napWake(b, activeClock);
        if (it.effect === "gift-take" && !b.intentCarry) { bdDrop(b); return false; }   /* 礼物没了：放弃 */
        if (it.deliver) {
          /* 小精灵搬运：切换到树旁的子目标（同区域内）。树占用在这里补建（接单时只占礼物）；
           * 树被别人占用＝放弃并归还礼物（占用不抢占）。 */
          var epoch2 = bdEng ? bdEng.claims.claim(it.deliver.targetKey, b.id, activeClock, (it.ttl || 12) + 6) : 1;
          if (!epoch2) { bdDrop(b); return false; }
          b.intent = { action: it.action + "-deliver", species: it.species, priority: it.priority,
            pose: "hang", feedbackPose: it.feedbackPose, feedbackDur: it.feedbackDur, actDur: 0.8,
            phase: "approach", phaseT: 0, targetKey: it.deliver.targetKey, targetX: it.deliver.targetX,
            targetRegion: it.targetRegion, effect: it.deliver.effect, effectArg: it.deliver.effectArg,
            stopAt: it.deliver.stopAt || 12, approachSpeed: 1.2, ttl: it.ttl + 6, expiresAt: it.expiresAt + 6,
            claimEpoch: epoch2, startT: it.startT };
          return true;
        }
        it.phase = "feedback"; it.phaseT = it.feedbackDur || 0.6;
        if (it.feedbackPose) it.pose = it.feedbackPose === "hopBack" ? "cheer" : it.feedbackPose;
      }
      return true;
    }
    if (it.phase === "feedback") {
      it.phaseT -= stepSize;
      if (it.pose) bdPose(b, it); else { b.hopY = 0; b.tilt = 0; b.pawSwing = 0; }
      if (it.phaseT <= 0) { it.phase = "recover"; it.phaseT = 0.5; }
      return true;
    }
    /* 恢复：小跳退开（反馈后有 recoverVx 方向就用它），落回可达状态；冰场冻结在檐面的恢复路径
     * 与既有 frozen 让出门共用（下一拍的 frozen 分支接管）。 */
    if (it.phase === "recover") {
      it.phaseT -= stepSize;
      b.hopY = Math.abs(Math.sin(activeClock * 8 + b.idx)) * 2;
      b.tilt = 0; b.pawSwing = 0;
      if (it.phaseT <= 0) {
        var away = it.pose === "reach" ? -b.dir : b.dir;   /* 小跳退开（麋鹿触枝后离开树） */
        b.intent = null;   /* 目标占用由引擎下拍 sweep／dropIntent 统一收（act 完成即视为履约） */
        if (bdEng && it.targetKey && bdEng.claims.held(it.targetKey, b.id, activeClock)) bdEng.claims.releaseOwner(b.id);
        b.vx = away * 90; b.vy = -150; b.falling = true; b.noParachute = true;
        b.action = "stroll"; b.timer = rand(2.5, 4.5);
        return true;
      }
      return true;
    }
    bdDrop(b);
    return false;
  }
  function stepVisualAndBuddies() {
    /* A10 r2 N6：static＝只按失效重绘——环境视觉粒子（雪屑／晶闪／星火／奖品／极光／降落伞）整场冻结；
     * 伙伴物理与几何安全照常（见 fixedStep 的 staticHold 注）。 */
    var ambientHold = policy.static;
    if (!ambientHold) {
      for (var ci = clumps.length - 1; ci >= 0; ci--) {
        var cl = clumps[ci]; cl.age += stepSize;
        cl.vy += 900 * (cl.gravity === undefined ? 1 : cl.gravity) * stepSize; cl.vx *= Math.max(0, 1 - 1.2 * stepSize);
        cl.x += cl.vx * stepSize; cl.y += cl.vy * stepSize;
        if (cl.age >= cl.life || cl.y > height + 20) clumps.splice(ci, 1);
      }
      for (var gli = glints.length - 1; gli >= 0; gli--) { glints[gli].age += stepSize; if (glints[gli].age >= glints[gli].life) glints.splice(gli, 1); }
      for (var spi = sparkles.length - 1; spi >= 0; spi--) {
        var sp = sparkles[spi]; sp.age += stepSize; sp.x += sp.vx * stepSize; sp.y += sp.vy * stepSize;
        if (sp.age >= sp.life) sparkles.splice(spi, 1);
      }
      for (var bui = bursts.length - 1; bui >= 0; bui--) {
        var bu = bursts[bui]; bu.age += stepSize; bu.vy += 180 * stepSize; bu.x += bu.vx * stepSize; bu.y += bu.vy * stepSize;
        if (bu.age >= bu.life) bursts.splice(bui, 1);
      }
      for (var pri = prizes.length - 1; pri >= 0; pri--) { prizes[pri].age += stepSize; if (prizes[pri].age >= prizes[pri].life) prizes.splice(pri, 1); }
      for (var aui = auroras.length - 1; aui >= 0; aui--) { auroras[aui].age += stepSize; if (auroras[aui].age >= auroras[aui].life) auroras.splice(aui, 1); }
      for (var pi = parachutes.length - 1; pi >= 0; pi--) {
        var pa = parachutes[pi]; pa.age += stepSize; pa.x += pa.vx * stepSize; pa.y += pa.vy * stepSize;
        if (pa.age >= pa.life) parachutes.splice(pi, 1);
      }
    }
    for (var tri = 0; tri < trees.length; tri++) {
      var tr = trees[tri];
      if (tr.removingT !== undefined) {
        tr.removingT += stepSize;
        if (tr.removingT >= 0.24 + (tr.removeDelay || 0)) { trees.splice(tri, 1); tri--; continue; }
      }
      if (tr.shakeT > 0) tr.shakeT = Math.max(0, tr.shakeT - stepSize);
      if (tr.overflowT > 0) {
        tr.overflowT -= stepSize;
        if (tr.overflowT <= 0) {
          tr.overflowT = 0;
          var scO = tr.scale || tr.baseScale || 0.84;
          pushBurst(tr.x, tr.baseY - 62 * scO, true, 18);
          for (var ok = 0; ok < 9 && gifts.length < 72; ok++) {
            /* 随机流与原实现一一对应（x／横速／纵速／转速各取一次）；落位交给分配器，没位即延迟。 */
            var ojit = rand(-18, 18), ovx = rand(-95, 95), ovy = -rand(90, 175), orot = rand(-4.5, 4.5);
            var ox = tr.x + (ok % 2 ? 1 : -1) * (24 * scO + GIFT_HALF + 8 + Math.floor(ok / 2) * 26) + ojit * 0.25;
            queueGift(ox, Math.max(ranges[tr.region].top + 10, tr.baseY - 54 * scO), { vy: ovy, rotVel: orot, style: ok % 4, waveId: 0, seed: Math.floor(visRand() * 1e9), sway: ovx }, tr.region);
          }
          tr.hungGifts = []; tr.hungInWave = 0; tr.growth = 0; tr.targetScale = tr.baseScale || 0.84;
        }
      }
      var scaleBlend = 1 - Math.pow(0.003, stepSize);
      tr.scale = (tr.scale || tr.baseScale || 0.84) + ((tr.targetScale || tr.baseScale || 0.84) - (tr.scale || tr.baseScale || 0.84)) * scaleBlend;
      if (tr.hungGifts) tr.hungGifts.forEach(function (hg) { if (hg.popT > 0) hg.popT = Math.max(0, hg.popT - stepSize); });
    }
    for (var fgi = flyingGifts.length - 1; fgi >= 0; fgi--) {
      var fg = flyingGifts[fgi];
      fg.age += stepSize;
      if (fg.age >= fg.dur) {
        flyingGifts.splice(fgi, 1);
        if (fg.kind === "tree" && fg.target) hangGiftOnTree(fg.target, fg.style, fg.waveId || 0);
        else if (fg.kind === "snowman" && fg.target) { fg.target.wobbleT = 0.55; pushBurst(fg.x1, fg.y1, true, 8); }
      }
    }
    for (var smi = 0; smi < snowmen.length; smi++) if (snowmen[smi].wobbleT > 0) snowmen[smi].wobbleT = Math.max(0, snowmen[smi].wobbleT - stepSize);
    for (var cni = cannons.length - 1; cni >= 0; cni--) {
      var cn = cannons[cni]; cn.age += stepSize;
      if (cn.recoil > 0) cn.recoil = Math.max(0, cn.recoil - stepSize * 18);
      if (!cn.fired && cn.age >= 0.5) {
        cn.fired = true; cn.recoil = 4.5;
        var mx = cn.x + cn.dir * Math.cos(cn.aim) * 22, my = cn.y - 11 - Math.sin(cn.aim) * 22;
        pushBurst(mx, my, false, 6);
        for (var sc = 0; sc < 8; sc++) pushClump(mx, my, cn.dir * rand(70, 160), -rand(40, 130));
        if (snowballsEnabled) {
          var cbid = createBall(cn.region, Math.max(ranges[cn.region].x0 + 4, Math.min(ranges[cn.region].x1 - 4, mx)));
          if (cbid !== null) {
            var cb = balls.find(function (item) { return item.id === cbid; });
            if (cb) {
              var cmass = Math.PI * 10.5 * 10.5 * 0.7; feed(cmass - cb.mass, "buddy-cannon-topup"); cb.mass = cmass;
              cb.x = mx; cb.y = my; cb.shot = true; cb.shooterBuddyId = cn.buddyId;
              var cdx = cn.target.x - mx, cdy = cn.target.y - my;
              var ft = Math.max(0.55, Math.min(0.95, Math.abs(cdx) / 480 + 0.28));
              throwBall(cbid, cdx / ft, (cdy - 0.5 * 900 * ft * ft) / ft);
            }
          }
        }
      }
      if (cn.age >= cn.life) cannons.splice(cni, 1);
    }
    if (!buddiesEnabled) return;
    if (!buddies.length && ranges.length) spawnBuddies();
    /* 梯子的搭起与收起：搭起（从梯脚往上长）→ 用着 → 最后一个人离开（releaseLadder 记下）后停一会儿 → 缩回地面。
     * 中途又有人来用就重新立起来。 */
    for (var lsi = ladders.length - 1; lsi >= 0; lsi--) {
      var lse = ladders[lsi];
      if (lse.state === "raise") { lse.raise = Math.min(1, lse.raise + stepSize / LADDER_RAISE_S); if (lse.raise >= 1) lse.state = "up"; }
      else if (lse.state === "hold") { if (lse.users) lse.state = "up"; else { lse.t -= stepSize; if (lse.t <= 0) lse.state = "fold"; } }
      else if (lse.users) lse.state = lse.raise < 1 ? "raise" : "up";
      else { lse.raise -= stepSize / LADDER_FOLD_S; if (lse.raise <= 0) ladders.splice(lsi, 1); }
    }
    buddyWelcomeClock += stepSize;
    if (!welcomeSnowmanDone && buddyWelcomeClock >= 3.2 && buddies.length && snowmenEnabled && !snowmen.length && policy.gates.buddyGames) {
      welcomeSnowmanDone = true;
      spawnBuddySnowman(buddies[0]);
    }
    if (!welcomeSleighDone && buddyWelcomeClock >= 5.5 && sleighConfig.enabled && sleighConfig.autoRelease !== false && !(automatic && automatic.busy) && policy.gates.autoSleigh && !sleigh && !plow) {
      welcomeSleighDone = true;
      var lr = findLedgeRegion();
      if (lr >= 0) requestSleigh("auto", lr);
    }
    var ledgeIdx = findLedgeRegion(), floors = floorRegions();
    visitStep();   /* F15-a：fox／rabbit 访客的到访节拍（行为机同款，见 visitStep） */
    clusterMemo = null;
    /* W4：意图层决策拍（引擎内部按 (step+id)%15 分片到 4Hz；legacy／分片未装载＝一行守卫跳过）。
     * autonomy 缺省 legacy：既有固定种子回归（不装载 35／36 的夹具、legacy 设置）逐位不变。 */
    if (bdActive()) buddyIntentTick(null);
    for (var bi = 0; bi < buddies.length; bi++) {
      var b = buddies[bi];
      b.stepFrame++;
      /* 状态胶囊投影是硬区：不管伙伴正在做什么（发呆／扔球／堆雪人），落在投影里就先挪到胶囊行外。
       * 挪过去之后那个空档已经站满了（胶囊行占满檐面时两端各只有一个位子），就下到地面去。 */
      if (!b.falling && b.ladderProgress < 0 && b.region < piles.length && !isCapsuleRegion(b.region) && !(draggedBuddy && draggedBuddy.buddy === b)) {
        /* 用户手里拖着的伙伴除外：它得跟指针走，松手后再回到行外（独立审查 r3-fusion F1：逐帧与指针拉锯）。 */
        var pad = buddyPad(b), out = ledgeShelterX(b.region, b.x, b.x, pad);
        if (out !== null && out !== b.x) b.x = out;
        if (ledgeSurplus(b, pad) && leapBuddyToFloor(b, floors)) { /* 已跳下去，飞行中 */ }
        else if (out !== null && out !== b.x) b.y = buddyFloorY(b.region, b.x);
        /* SnowFX 5.2（第十三节）：站在面上的伙伴每步都重新找支撑面——发呆时雪落在脚下把它顶起、雪丘塌落时跟着下沉，
         * 不再只在挪动时才同步（以前发呆的人 y 钉在上一次挪动的雪面顶上，雪一积就盖过脚）。 */
        else if (!b.falling && b.ladderProgress < 0 && b.wallSide === 0) b.y = buddyFloorY(b.region, b.x);
      }
      /* Capsule disappeared or became ineligible -> safely release onto a legal surface. */
      if (b.region >= piles.length || (isCapsuleRegion(b.region) && !buddyRegionEligible(b.kind, b.region))) {
        var safeRegion = findLedgeRegion();
        if (safeRegion < 0) { var sf = floorRegions(); safeRegion = sf.length ? sf[0] : -1; }
        if (safeRegion >= 0) {
          b.region = safeRegion; b.x = Math.max(ranges[safeRegion].x0 + 18, Math.min(ranges[safeRegion].x1 - 18, b.x));
          b.falling = true; b.vy = 40; b.scale = buddyScaleFor(safeRegion); b.surfaceRole = surfaceRoles[safeRegion] || "ground";
        }
      }
      if (b.spinT > 0) b.spinT = Math.max(0, b.spinT - stepSize);
      if (b.jellyWobbleT > 0) b.jellyWobbleT = Math.max(0, b.jellyWobbleT - stepSize);
      if (b.ladderCooldown > 0) b.ladderCooldown -= stepSize;
      if (b.tripTimer > 0) b.tripTimer -= stepSize;
      if (b.wallCooldown > 0) b.wallCooldown -= stepSize;
      if (b.cannonCooldown > 0) b.cannonCooldown -= stepSize;
      if (b.snowmanCooldown > 0) b.snowmanCooldown -= stepSize;
      if (b.treeCooldown > 0) b.treeCooldown -= stepSize;
      if (b.peerCooldown > 0) b.peerCooldown -= stepSize;
      if (b.visitor) {
        /* 访客到点离场：向近侧跳出视口（visitStep 把走出视口的删掉），不带走任何状态。 */
        b.visitT -= stepSize;
        if (b.visitT <= 0 && !b.leaving && !b.falling) {
          b.leaving = true; b.falling = true; b.noParachute = true;
          b.vy = -140; b.vx = (b.x < width / 2 ? -1 : 1) * 320; b.dir = b.vx > 0 ? 1 : -1;
          continue;
        }
      }
      if (b.cheerT > 0) {
        b.cheerT = Math.max(0, b.cheerT - stepSize);
        var ce = 1.65 - b.cheerT;
        /* SnowTale unwrapGift cheer: paw waves 0.95 <-> -0.25 x4 + 3 squash-stretch jumps */
        b.pawSwing = Math.sin(ce * Math.PI / 0.14) > 0 ? 0.95 : -0.25;
        var jCycle = ce < 0.96 ? (ce % 0.32) / 0.32 : 1;
        b.hopY = ce < 0.96 ? Math.sin(jCycle * Math.PI) * 18 : 0;
        b.scaleY = ce < 0.96 ? (jCycle < 0.5 ? 1.12 : 0.90) : 1;
        b.scaleX = 1 / b.scaleY;
        continue;
      }
      if (b.carriedGift !== null) {
        b.carriedT += stepSize;
        b.hopY = Math.abs(Math.sin(b.carriedT * 10)) * 12;
        b.dir = Math.floor(b.carriedT * 4) % 2 ? 1 : -1;
        if (b.carriedT >= 0.85) { pushBurst(b.x, b.y - 44, true, 8); b.carriedGift = null; b.carriedT = 0; }
        continue;
      }
      if (draggedBuddy && draggedBuddy.buddy === b) {
        var dspd = Math.hypot(draggedBuddy.vx, draggedBuddy.vy);
        var stretch = Math.min(0.30, dspd / 1500);
        var dwob = Math.sin(activeClock * 26) * 0.11 * Math.min(1, b.jellyWobbleT * 2.2 + stretch * 2.5);
        b.scaleX = Math.max(0.74, Math.min(1.36, (Math.abs(draggedBuddy.vx) > Math.abs(draggedBuddy.vy) ? 1 + stretch : 1 - stretch * 0.6) + dwob));
        b.scaleY = 1 / b.scaleX;
        b.tilt = Math.max(-0.4, Math.min(0.4, draggedBuddy.vx * 0.00055));
        b.pawSwing = Math.sin(activeClock * 16) * 0.42; b.hopY = 0;
        continue;
      }
      if (b.jellyWobbleT > 0) {
        var jw = Math.sin(activeClock * 30) * 0.18 * (b.jellyWobbleT / 0.6);
        b.scaleX = 1 + jw; b.scaleY = 1 - jw * 0.85;
      } else { b.scaleX = 1; b.scaleY = 1; }
      if (b.ladderProgress >= 0 && b.ladderStart && b.ladderEnd) {
        /* 爬梯（§12）：沿梯子从梯脚匀速爬到檐口端部；身体朝卡片一侧微倾，手脚交替。 */
        var lad = ladderOf(b.ladderId), ldx = b.ladderEnd.x - b.ladderStart.x, ldy = b.ladderEnd.y - b.ladderStart.y, llen = Math.max(1, Math.hypot(ldx, ldy));
        if (!lad) { releaseLadder(b); b.falling = true; b.vx = 0; b.vy = 0; continue; }   /* 梯子没了：从当前高度落下 */
        else {
          b.scaleX = 0.84; b.scaleY = 1;   /* 侧身贴着梯子：看得窄一点 */
          if (lad.state === "raise") {   /* 梯子还在搭：在梯脚等 */
            b.x = b.ladderStart.x; b.y = b.ladderStart.y;
            b.hopY = Math.abs(Math.sin(activeClock * 6)) * 1.4; b.tilt = 0; b.pawSwing = Math.sin(activeClock * 6) * 0.18;
            continue;
          }
          b.ladderProgress = Math.min(1, b.ladderProgress + LADDER_CLIMB_SPEED * stepSize / llen);
          var lp = b.ladderProgress, wig = Math.sin(lp * llen * 0.58);
          b.x = b.ladderStart.x + ldx * lp; b.y = b.ladderStart.y + ldy * lp;
          b.hopY = Math.abs(wig) * 1.8; b.tilt = b.ladderToward * 0.14 + wig * 0.05; b.pawSwing = wig * 0.55;
          if (lp >= 1) {
            /* 到顶：从梯顶往檐口里跨一小步，由落地扫描把它放到檐面雪面上。 */
            releaseLadder(b); b.ladderArriving = true;
            b.region = b.ladderTargetRegion; b.fallTargetRegion = b.ladderTargetRegion; b.fallTargetX = b.ladderArriveX;
            b.vy = -120; b.vx = b.ladderToward * 90; b.falling = true; b.noParachute = true;
            b.action = "stroll"; b.timer = rand(2.5, 5.5); b.ladderCooldown = rand(6, 11); b.tripTimer = Infinity; b.hopY = 0; b.tilt = 0;
            pushBurst(b.x, b.y - 16, false, 6);
            continue;
          }
          continue;
        }
      }
      if (b.wallSide !== 0) {
        /* Climb all the way to the top of the window, then leap off. The old behaviour turned
         * around at y<95 and ran out of a 5.5-9.5s timer at 20px/s, so buddies only ever reached
         * mid-window. Now the climb is faster and the apex itself is the trigger to jump. */
        b.wallTimer -= stepSize;
        b.y -= 60 * stepSize;
        b.pawSwing = Math.sin(activeClock * 10) * 0.45;
        if (b.y <= 52 || b.wallTimer <= 0) {
          /* Apex: push away from the wall and fall. Falling from the very top gives the
           * parachute a long enough drop to open (needs >95px above the surface). */
          var pushDir = -b.wallSide;
          b.wallSide = 0; b.falling = true;
          b.y = Math.max(48, b.y);
          b.vx = pushDir * rand(115, 185); b.vy = -rand(40, 90); b.wallCooldown = rand(14, 24);
        }
        continue;
      }
      if (b.falling) {
        var surfY = buddyFloorY(b.region, b.x);
        /* SnowTale Buddies.swift:1100: vy < -75 (Swift y up) and y > surf.topY + 150. */
        if (!b.hasParachute && !b.noParachute && b.vy > 75 && surfY - b.y > 150) {
          b.hasParachute = true; pushBurst(b.x, b.y - 38, false, 6);
        }
        if (b.hasParachute) {
          b.vy += (72 - b.vy) * Math.min(1, stepSize * 6.5);
          var windB = automatic ? automatic.wind * 44 : 0;
          b.vx += (windB - b.vx * 0.85) * stepSize;
          b.parachuteSway = Math.sin(activeClock * 3.1 + b.idx) * 0.14;
          b.tilt = b.parachuteSway;
        } else {
          b.vy += 900 * stepSize;
          b.tilt = Math.max(-0.36, Math.min(0.36, b.vx * 0.00085));
        }
        var prevY = b.y, prevX = b.x;
        b.x += b.vx * stepSize; b.y += b.vy * stepSize;
        /* Explicit legal transfer target (Composer <-> Capsule): steer only horizontally in flight. */
        if (b.fallTargetRegion >= 0 && b.fallTargetRegion < ranges.length) {
          var tgtX = Math.max(ranges[b.fallTargetRegion].x0 + 14, Math.min(ranges[b.fallTargetRegion].x1 - 14, b.fallTargetX));
          b.vx += Math.max(-220, Math.min(220, (tgtX - b.x) * 3.2 - b.vx)) * stepSize * 3;
          if (b.region !== b.fallTargetRegion && b.vy > 0 && b.y < surfY - 4) b.region = b.fallTargetRegion;
        }
        if (b.leaving) continue;   /* 访客离场：不撞墙、不落地，飞出视口由 visitStep 删除 */
        if (b.y < 52) { b.y = 52; b.vy = Math.abs(b.vy) * 0.45; }
        if (b.x < 16) { b.x = 16; b.vx = Math.abs(b.vx) * 0.45; }
        if (b.x > width - 16) { b.x = width - 16; b.vx = -Math.abs(b.vx) * 0.45; }
        if (b.vy > 0) {
          var landed = -1, landY = Infinity;
          for (var ri = 0; ri < ranges.length; ri++) {
            var rr = ranges[ri];
            if (b.x < rr.x0 + 10 || b.x > rr.x1 - 10) continue;
            if (isCapsuleRegion(ri)) {
              /* Landing on a capsule requires explicit eligibility and an unoccupied slot. */
              var capSlots = (surfaceAllowed[ri] && Number.isInteger(surfaceAllowed[ri].maxConcurrentActors)) ? surfaceAllowed[ri].maxConcurrentActors : 1;
              var capOccupants = buddies.filter(function (ob) { return ob !== b && ob.region === ri; }).length;
              if (!buddyRegionEligible(b.kind, ri) || capOccupants >= capSlots) continue;
              var rsp = piles[ri].span();
              if (b.x < rsp.left + 4 || b.x > rsp.right - 4) continue;
            }
            var fy = piles[ri].topAt(b.x);   /* SnowFX 5.2：落到真实雪面顶（含雪丘） */
            /* 从上方落到雪面顶；或横向跨进一片比脚下更厚的雪（梯顶跨步进檐口厚雪、沿坡走进雪包）——
             * 人在雪面下方不超过一个积雪厚度内也算「进了雪体」，站到雪面顶上，不从厚雪侧面穿过去。 */
            var intoSnow = b.y >= fy && b.y - fy <= maxDepth + 2 && b.x !== prevX;
            if ((prevY <= fy + 6 || intoSnow) && b.y >= fy && fy < landY) { landY = fy; landed = ri; }
          }
          /* 贴着窗口底的地面（baseY＝height）：先落到雪面上，掉出窗口底才算丢。以前提前 4px 就判丢——地面上小跳一次就被送回檐面。 */
          if (landed >= 0 || b.y >= height + 2) {
            b.region = landed >= 0 ? landed : ledgeIdx;
            b.x = Math.max(ranges[b.region].x0 + 14, Math.min(ranges[b.region].x1 - 14, b.x));
            /* 梯顶跨步：落回设计落点（檐口端部里侧一个身位）——雪面顶比基线高，伙伴可能刚跨进厚雪边缘就被接住，
             * 停在圆角里算不得占了空档的位，后面的人会再爬上来（L05）。 */
            if (b.ladderArriving === true && Number.isFinite(b.fallTargetX)) b.x = Math.max(ranges[b.region].x0 + 14, Math.min(ranges[b.region].x1 - 14, b.fallTargetX));
            b.y = buddyFloorY(b.region, b.x);
            b.scale = buddyScaleFor(b.region); b.surfaceRole = surfaceRoles[b.region] || "ground";
            /* SnowFX 5.2：落地压坑＋快速落地的小范围雪粉（质量守恒的压实；粉走视觉粒子池、不进账本）。 */
            if (landed >= 0 && piles[landed].floorAt(b.x) - piles[landed].topAt(b.x) > 3) {
              var landVy = b.vy;
              /* SnowFX 5.2 R2 复核二：落地压坑深度也设上限（同脚印的 2.5px×体型，快速落地最多 2.5 倍）——比例压实会把深雪一刀压掉一半
               * （100px 的雪面落地瞬间凹下去 50px，读作地面塌了一个洞）。质量守恒不变：只换密度。 */
              piles[landed].stamp(b.x, 7 + Math.min(5, landVy / 90), 0.3 + Math.min(0.5, landVy / 700), 2.5 * (b.scale || 1) * (1 + Math.min(1.5, Math.max(0, landVy) / 500)));   /* 只压实，不记步印 */
              if (landVy > 260) for (var pf = 0; pf < 3; pf++) pushClump(b.x + rand(-6, 6), piles[landed].topAt(b.x) - 1, rand(-46, 46), rand(-96, -28), rand(1.3, 2.4), 0.5, 0.55);
            }
            b.vx = 0; b.vy = 0; b.falling = false; b.tilt = 0; b.jellyWobbleT = 0.55;
            b.fallTargetRegion = -1;
            b.noParachute = false; b.ladderArriving = false;
            if (ledges[b.region] || isCapsuleRegion(b.region)) b.tripTimer = Infinity;
            else if (!(b.tripTimer < Infinity)) {
              /* 从别处落到地面：安排一次散心，待够了搭梯子回去（§12）。地面上原地的小跳不续期。 */
              var lz = floorZoneAt(b.region, b.x);
              if (lz && lz.move !== undefined) { b.x = lz.move; b.y = buddyFloorY(b.region, b.x); }   /* 落在控件背后：挪到挨着卡片的侧区外沿，不留在看不见的地方 */
              if (lz && zoneLedge(b.region, lz.zone) >= 0) b.tripTimer = rand(9, 22);
            }
            if (b.hasParachute) {
              b.hasParachute = false;
              parachutes.push({ id: ++nextParachuteId, x: b.x, y: b.y - 40, vx: rand(-20, 20), vy: -52, age: 0, life: 0.45 });
            }
          }
        }
        continue;
      }
      if (activeClock < b.cannonActiveUntil) { b.hopY = 0; b.tilt = 0; b.pawSwing = 0; continue; }
      /* 地面上的伙伴待在自己那一侧的可见条带里（§12）：刚落到控件背后（跳伞飘进去、重排）就挪到挨着卡片的外沿。 */
      var zn = null;
      if (!ledges[b.region] && !isCapsuleRegion(b.region)) {
        zn = floorZoneAt(b.region, b.x);
        if (zn && zn.move !== undefined) { b.x = zn.move; b.y = buddyFloorY(b.region, b.x); zn = floorZoneAt(b.region, b.x); }
      }
      if (plow && plow.region === b.region && Math.abs(plow.x - b.x) < 62) {
        /* R2-P1C: dodge threshold scales with the plow and is rate-limited so a buddy never
        * bounce-loops while the vehicle passes. */
        var dodgeRange = Math.max(24, 62 * (plow.scale || 1));
        if (activeClock >= (b.plowDodgeUntil || 0) && Math.abs(plow.x - b.x) < dodgeRange) {
          b.plowDodgeUntil = activeClock + 1.6;
          b.vy = -280; b.vx = (b.x < plow.x ? -1 : 1) * 90; b.falling = true; continue;
        }
      }
      /* IF-v1.1 §C／§B：铲车避险（上方，安全优先）之后才是 static 停摆与交接锁定——两者都不派新目标、
       * 停自主位移；姿态数字归零，落地扫描与几何安全（胶囊投影让位）照常。 */
      if ((!policy.gates.buddyMotion || b.transferLock) && !b.falling && b.ladderProgress < 0 && b.wallSide === 0) {
        b.hopY = 0; b.tilt = 0; b.pawSwing = 0;
        continue;
      }
      /* 冰场冻结（rinkPhase=frozen）：檐面＝输入框承载面，站上面的伙伴让出（主动跳到卡片旁侧区；
       * 没有侧区就原地收脚下落）。每只限每 2 秒试一次，主随机流只在真正起跳时消耗。 */
      if (rinkPhaseNow === "frozen" && !isCapsuleRegion(b.region) && ledges[b.region]) {
        if (activeClock - (b.rinkLeaveAt || -1e9) > 2) {
          b.rinkLeaveAt = activeClock;
          var rinkAtLeft = b.x < (ranges[b.region].x0 + ranges[b.region].x1) / 2;
          if (!leapBuddyToZone(b, b.region, rinkAtLeft)) { b.vy = -210; b.vx = (rinkAtLeft ? -1 : 1) * 130; b.falling = true; b.noParachute = true; }
        }
        continue;
      }
      /* W4：意图执行（approach→act→deliver→feedback→recover）。排在这个位置＝销毁／安全暂停、用户拖动、
       * 掉落与降落伞、铲车避险（0.6s 预测让道）、攀爬落地、冰场交接（transferLock 停摆门）全部优先于
       * 目标动作（04-WORLD 优先序）；legacy／无意图＝false，照旧走既有玩法分支。 */
      if (intentStep(b, zn)) continue;
      if (b.treeCooldown <= 0) {
        for (var ti2 = 0; ti2 < trees.length; ti2++) {
          var tr2 = trees[ti2];
          if (tr2.region === b.region && Math.abs(tr2.x - b.x) < 30 && Math.abs(tr2.baseY - b.y) < 35) {
            b.treeCooldown = rand(9, 15); b.vy = -150; b.falling = true; triggerTreeShake(tr2, false); break;
          }
        }
      }
      for (var sm2 = 0; sm2 < snowmen.length; sm2++) {
        var man2 = snowmen[sm2];
        if (man2.region === b.region && Math.abs(man2.x - b.x) < 34 && b.peerCooldown <= 0) {
          b.peerCooldown = rand(10, 16); b.vy = -170; b.falling = true; man2.wobbleT = 0.45; pushBurst(man2.x, man2.bottomY - 24, true, 5); break;
        }
      }
      if (b.peerCooldown <= 0) {
        for (var pi2 = 0; pi2 < buddies.length; pi2++) {
          var peer = buddies[pi2];
          if (peer !== b && peer.region === b.region && !peer.falling && Math.abs(peer.x - b.x) < 30) {
            b.peerCooldown = rand(10, 16); peer.peerCooldown = rand(10, 16);
            b.dir = peer.x >= b.x ? 1 : -1; peer.dir = -b.dir;
            b.vy = -140; b.falling = true; peer.vy = -140; peer.falling = true;
            pushBurst((b.x + peer.x) * 0.5, b.y - 32, true, 6); break;
          }
        }
      }
      b.rushingToGift = false;
      if (treeConfig.gifts && gifts.length) {
        var nearestGift = null, nearestDist = 360;
        for (var gi2 = 0; gi2 < gifts.length; gi2++) {
          var gg = gifts[gi2];
          /* W4（X06 同一礼物竞争）：意图层占用表已认领的礼物（owner≠自己）不抢——legacy／引擎不在场
           * 时 bdEng 为空，这条检查整段不存在，行为与 2.0 逐位相同。 */
          if (bdEng && bdEng.claims.ownerOf("gift:" + gg.id) !== 0 && bdEng.claims.ownerOf("gift:" + gg.id) !== b.id) continue;
          if (gg.resting && gg.region === b.region && Math.abs(gg.x - b.x) < nearestDist && !(zn && (gg.x < zn.zone.lo - 4 || gg.x > zn.zone.hi + 4))) { nearestDist = Math.abs(gg.x - b.x); nearestGift = gi2; }   /* 地面上的礼物只认同一侧区里的（§12） */
        }
        if (nearestGift !== null) {
          var targetGift = gifts[nearestGift];
          if (nearestDist < 34) {
            gifts.splice(nearestGift, 1);
            var waveId = targetGift.waveId || 0;
            var nearTree = trees.find(function (t) { return t.region === b.region && Math.abs(t.x - b.x) < 420 && canTreeAcceptGift(t, waveId); });
            if (nearTree && rand(0, 1) < 0.80) {
              var tx = nearTree.x, ty = nearTree.baseY - 38 * (nearTree.scale || 0.84);
              flyingGifts.push({ kind: "tree", target: nearTree, style: targetGift.style || 0, waveId: waveId,
                x0: targetGift.x, y0: targetGift.y, cx: (targetGift.x + tx) * 0.5, cy: Math.min(targetGift.y, ty) - 52, x1: tx, y1: ty,
                age: 0, dur: 0.38, endScale: 0.5 });
              pushBurst(b.x, b.y - 24, true, 5);
              b.vy = -165; b.falling = true;
            } else {
              var gRoll = rand(0, 1);
              var nearMan = snowmen.find(function (m) { return m.region === b.region && Math.abs(m.x - b.x) < 280; });
              if (gRoll < 0.38 && nearMan) {
                var mx = nearMan.x, my = nearMan.bottomY - 18;
                flyingGifts.push({ kind: "snowman", target: nearMan, style: targetGift.style || 0, waveId: 0,
                  x0: targetGift.x, y0: targetGift.y, cx: (targetGift.x + mx) * 0.5, cy: Math.min(targetGift.y, my) - 48, x1: mx, y1: my,
                  age: 0, dur: 0.42, endScale: 0.6 });
                b.vy = -160; b.falling = true;
              } else if (gRoll < 0.70) {
                b.carriedGift = targetGift.style || 0; b.carriedT = 0;
              } else {
                pushBurst(targetGift.x, targetGift.y, true, 8); pushPrize(targetGift.x, targetGift.y);
                b.cheerT = 1.65; b.action = "idle"; b.timer = 1.65;
              }
            }
            continue;
          } else {
            b.action = "stroll"; b.dir = targetGift.x >= b.x ? 1 : -1; b.rushingToGift = true;
          }
        }
      }
      if (snowballsEnabled && !b.rushingToGift && b.cannonCooldown <= 0 && b.action === "stroll" && rand(0, 1) < 0.03) {
        if (fireBuddyCannon(b)) continue;
      }
      var surf = ranges[b.region], minX = surf.x0 + 18, maxX = surf.x1 - 18;
      if (zn) { minX = zn.zone.lo; maxX = zn.zone.hi; }   /* 地面上：只在脚下这一侧的可见条带里走（§12） */
      if (isCapsuleRegion(b.region)) {
        /* Mini buddies pace only inside the stable flat support span, away from rounded ends. */
        var csp2 = piles[b.region].span();
        /* Keep the central label/icon corridor clear: pace only within the two shoulder pockets. */
        var corridorL = csp2.left + (csp2.right - csp2.left) * 0.30, corridorR = csp2.right - (csp2.right - csp2.left) * 0.30;
        var homeSide = (b.idx % 2 === 0);
        minX = homeSide ? csp2.left + 4 : corridorR;
        maxX = homeSide ? corridorL : csp2.right - 4;
        if (b.x < minX || b.x > maxX) b.x = homeSide ? minX : maxX;
        if (b.action === "stroll" && !b.rushingToGift) b.speed = Math.min(b.speed, 26);
      }
      b.timer -= stepSize;
      if (b.action === "stroll") {
        /* 散心时间到了：去梯脚搭梯子回檐口（§12）。冰场冻结时不再去檐面（输入框让空）。 */
        if (zn && zn.zone.edge !== null && b.tripTimer <= 0 && !b.rushingToGift && rinkPhaseNow !== "frozen") {
          var heading = zoneLedge(b.region, zn.zone);
          if (heading < 0) b.tripTimer = Infinity;
          else { b.action = "toLadder"; b.ladderAim = ladderSpot(b.region, heading, zn.zone).x0; b.ladderWait = 0; continue; }
        }
        var moveSpeed = (b.rushingToGift ? Math.max(92, b.speed * 1.9) : b.speed) * (b.scale || 1);
        var fromX = b.x;
        b.x += b.dir * moveSpeed * stepSize;
        /* 檐面上方悬着的状态胶囊是硬区：伙伴走到胶囊投影外沿就回头，不盖住胶囊文字（SnowFX v2.1 R2 真机视觉融合）。 */
        var shelter = ledgeShelterX(b.region, b.x, fromX, buddyPad(b));
        if (shelter !== null) { b.x = shelter; b.dir = -b.dir; }
        b.y = buddyFloorY(b.region, b.x);
        buddyStepFoot(b, stepSize);   /* F11：散步的每一步在雪面上留脚印（步频限 ≥0.25s／只） */
        var hopFreq = b.rushingToGift ? 16.5 : 10.5, dmul = b.rushingToGift ? 1.55 : 1.0;
        b.hopY = Math.abs(Math.sin(activeClock * hopFreq + b.idx * 1.4)) * 3.0 * dmul;
        b.tilt = Math.sin(activeClock * hopFreq + b.idx * 1.4) * 0.05 * dmul;
        b.pawSwing = Math.sin(activeClock * hopFreq + b.idx * 1.4) * 0.3;
        if (b.stepFrame % 18 === 0) {
          var pileTop = piles[b.region].topAt(b.x);
          if (pileTop !== null && b.y - pileTop > 4) pushClump(b.x, b.y - 4, -b.dir * rand(20, 55), -rand(30, 70), rand(2, 3.5));
        }
        if (b.x <= minX || b.x >= maxX) {
          var atLeft = b.x <= minX;
          b.x = atLeft ? minX : maxX;
          if (isCapsuleRegion(b.region)) {
            /* Composer <-> Capsule legal hop: only when the target span really can catch the feet.
             * 冰场冻结时不跳向输入框檐面。 */
            if (b.ladderCooldown <= 0 && ledgeIdx >= 0 && ledgeIdx !== b.region && rinkPhaseNow !== "frozen") {
              var lr = ranges[ledgeIdx], lx = Math.max(lr.x0 + 22, Math.min(lr.x1 - 22, b.x));
              var ly = buddyFloorY(ledgeIdx, lx);
              if (ly >= b.y + 8 && ly - b.y < 160 && Math.abs(lx - b.x) < 120 && ledgeRoomLeft(ledgeIdx, lx) > 0) {
                b.vy = -150; b.falling = true; b.ladderCooldown = 9;
                b.fallTargetRegion = ledgeIdx; b.fallTargetX = lx;
                continue;
              }
            }
            if (rand(0, 1) < 0.5) { b.dir = atLeft ? 1 : -1; b.action = "idle"; b.timer = rand(1.2, 2.4); }
            b.dir = atLeft ? 1 : -1;
            continue;
          }
          if (!b.rushingToGift && b.ladderCooldown <= 0 && rand(0, 1) < 0.5) {
            if (b.region === ledgeIdx) {
              /* 檐口端部：往外侧跳到卡片旁的侧区去散心（§12）；这一侧没有能落脚的侧区就照旧回头。
               * 以前是朝地面的另一头跳：目标点算反了方向，伙伴跳完还落回檐面，从没真的下过地面。 */
              if (leapBuddyToZone(b, ledgeIdx, atLeft)) continue;
            } else if (b.region !== ledgeIdx && ledgeIdx >= 0 && rinkPhaseNow !== "frozen" &&
                !(zn && zn.zone.edge !== null && zoneLedge(b.region, zn.zone) >= 0)) {
              /* 没有卡片可搭梯子的地面（旧回退面）：照旧朝檐口跳；有卡片的地面上来走梯子（§12）。 */
              var lr2 = ranges[ledgeIdx], lex = b.x < lr2.x0 ? lr2.x0 + 22 : lr2.x1 - 22;
              if (ledgeRoomLeft(ledgeIdx, lex) <= 0) { b.dir = atLeft ? 1 : -1; continue; }   /* 落点那头没有空位（胶囊行占满）就不往上跳：跳上来也会被请下去 */
              b.vy = -210; b.vx = (lex >= b.x ? 1 : -1) * Math.min(150, Math.abs(lex - b.x) * 1.6 + 40);
              b.falling = true; b.ladderCooldown = 9;
              b.fallTargetRegion = ledgeIdx; b.fallTargetX = lex;
              continue;
            }
          }
          if (b.wallCooldown <= 0 && (b.x <= 40 || b.x >= width - 40) && rand(0, 1) < 0.45) {
            b.wallSide = b.x <= 40 ? -1 : 1; b.x = b.wallSide < 0 ? 4 : width - 4;
            b.wallTimer = rand(24, 30); continue;
          }
          b.dir = atLeft ? 1 : -1;
        }
        if (b.timer <= 0 && !b.rushingToGift) {
          var roll = rand(0, 1);
          if (roll < 0.25 && snowballsEnabled) { b.action = "throwBall"; b.timer = 0.8; }
          else if (roll < 0.40 && b.snowmanCooldown <= 0 && snowmenEnabled && snowmen.length < 4) { b.action = "buildSnowman"; b.timer = 1.0; b.snowmanCooldown = 34; }
            else { b.action = "idle"; b.timer = rand(1.0, 2.2); }
          }
      } else if (b.action === "toLadder") {
        /* 走到梯脚；到了就搭梯子（见 startClimb）：檐口没位就回去接着散心，前面的人没爬过半程就在梯脚等。 */
        b.y = buddyFloorY(b.region, b.x);
        buddyStepFoot(b, stepSize);   /* F11：去梯脚的路上同样留脚印 */
        var aim = b.ladderAim;
        if (Math.abs(b.x - aim) > 2.5) {
          b.dir = aim > b.x ? 1 : -1;
          b.x += b.dir * b.speed * (b.scale || 1) * stepSize;
          if (b.dir > 0 ? b.x > aim : b.x < aim) b.x = aim;
          b.hopY = Math.abs(Math.sin(activeClock * 10.5 + b.idx * 1.4)) * 3.0; b.tilt = Math.sin(activeClock * 10.5 + b.idx * 1.4) * 0.05; b.pawSwing = Math.sin(activeClock * 10.5 + b.idx * 1.4) * 0.3;
        } else if (b.ladderWait > 0) {
          b.ladderWait -= stepSize;
          b.hopY = Math.abs(Math.sin(activeClock * 6 + b.idx)) * 1.2; b.tilt = 0; b.pawSwing = 0;
        } else {
          var climbLedge = zn ? zoneLedge(b.region, zn.zone) : -1;
          b.dir = zn ? zn.zone.toward : b.dir;
          if (rinkPhaseNow === "frozen") { b.action = "stroll"; b.timer = 3; }   /* 冻结收边：走到一半的不再爬上檐面 */
          else if (climbLedge < 0) { b.action = "stroll"; b.timer = rand(2.5, 4.5); }
          else if (!startClimb(b, b.region, climbLedge, zn.zone) && b.action === "toLadder") b.ladderWait = 0.35;
        }
      } else if (b.action === "idle") {
        b.y = buddyFloorY(b.region, b.x);
        b.hopY = Math.abs(Math.sin(activeClock * 3.2 + b.idx)) * 1.0; b.tilt = 0; b.pawSwing = 0;
        if (b.timer <= 0) { if (rand(0, 1) < 0.5) b.dir = -b.dir; b.action = "stroll"; b.speed = rand(36, 58); b.timer = rand(2.5, 5.5); }
      } else if (b.action === "throwBall") {
        var prevT = b.timer + stepSize;
        b.pawSwing = b.timer > 0.45 ? 0.9 : -0.6;
        if (prevT >= 0.45 && b.timer < 0.45 && snowballsEnabled) {
          var tbid = createBall(b.region, b.x);
          if (tbid !== null) {
            var tb = balls.find(function (item) { return item.id === tbid; });
            /* SnowTale buddyTossSnowball (Buddies.swift:749-768): r = rnd(7, 10.5), not the
             * r=3 rolling seed. Scale the created ball's mass up to that radius. */
            if (tb) {
              var tossR = rand(7, 10.5), tossMass = Math.PI * tossR * tossR * 0.7;
              feed(tossMass - tb.mass, "buddy-toss-topup"); tb.mass = tossMass;
              tb.shot = true; tb.shooterBuddyId = b.id;
            }
            throwBall(tbid, b.dir * rand(150, 240), -rand(190, 270));
          }
        }
        if (b.timer <= 0) { b.action = "stroll"; b.timer = rand(2.5, 4.5); }
      } else if (b.action === "buildSnowman") {
        var prevBT = b.timer + stepSize;
        b.hopY = Math.abs(Math.sin(activeClock * 12)) * 2.5;
        if (prevBT >= 0.4 && b.timer < 0.4) spawnBuddySnowman(b);
        if (b.timer <= 0) { b.action = "stroll"; b.timer = rand(3.0, 5.5); }
      }
    }
  }
  /* ── RaxBox 2.1 · W2（IF-v1.1 §B／§C）：冬日联动消费侧 ──
   * rinkPhase：frozen 只收敛与输入框（composer 檐面）冲突的雪与角色，其它承载面照常；thawing/waiting
   * 恢复自然雪况——不清雪堆、不重置实体（门控全部读当前相位，恢复即生效）。
   * policy：包内实到档 = min(用户上限, 策略上限, 本地安全上限 3)，一次只改一级（每模拟秒至多一步），
   * 先减环境装饰（门控表 L1）再减闲置负载（L2），static 只按失效重绘（自主动画全停）；天气／联动不
   * 强制开启动画——所有「点火」入口都先看门控表。
   * buddyTransfer（源方）：接单资格走 33-link-protocol 的纯资格表；同一 token 幂等、同一时刻只锁一只；
   * 用户拖动／承载面全消／企鹅归零／包停用走源方主动中止（v1.1.1），dispose/fault/suspend 本地按 abort
   * 处理（不发消息）。随机纪律：门控与交接路径不耗主随机流（恢复散步定时用常量），未启用联动时
   * 每固定步只多一次布尔判断，既有固定种子回归逐位不变。 */
  var POLICY_GATES_FULL = { autoBurst: true, autoMeteors: true, autoVisitors: true, autoSleigh: true, aiBurst: true,
    autoPlow: true, aiWind: true, buddyGames: true, buddyMotion: true, emissionScale: 1 };
  var linkBus = typeof zuSnowLinkBus === "function" ? zuSnowLinkBus() : null;
  var rinkPhaseNow = "waiting";
  var policy = { mode: "auto", reason: null, level: 0, target: 0, static: false, settleAt: 0,
    gates: typeof zuLinkPolicyGates === "function" ? zuLinkPolicyGates(0, false) : POLICY_GATES_FULL };
  var zuTransfer = null;   /* 在途交接：{ token, buddyId, state: "locked"|"hidden"|"done" } */
  /* W5-A04 真机回修：static 的 wants-frames 门回调表（11-render／13-engine-bridge 渲染层注册）。
   * 翻转经 linkTick（固定步）与 policyChanged 指令（fixedStep 停摆时的唯一活信号）两个路径通知；
   * 回调异常互不拖累，注销函数交渲染层在 dispose 时调用。 */
  var staticGates = [];
  function notifyStaticGates() {
    for (var gi = 0; gi < staticGates.length; gi++) { try { staticGates[gi](policy.static); } catch (e) { } }
  }
  function refreshPolicyGates() {
    if (typeof zuLinkPolicyGates === "function") policy.gates = zuLinkPolicyGates(policy.level, policy.static);
    if (linkBus) linkBus.setSimInfo({ policyLevel: policy.level, transfer: zuTransfer ? zuTransfer.state : "idle" });
  }
  function linkTick(now) {
    rinkPhaseNow = now.phase;
    /* W4（IF-v2 §G）：天气三键随同一拍到达（20-scene-host 在 mount/settings 写入总线）。 */
    if (now.wx) applyWeatherKeys(now.wx);
    var target = Math.min(3, Math.max(now.policy ? now.policy.level : 0, now.userLevel || 0));
    var still = !!(now.policy && now.policy.mode === "static");
    policy.mode = now.policy ? now.policy.mode : "auto";
    policy.reason = now.policy ? now.policy.reason : null;
    policy.target = target;
    if (still !== policy.static) { policy.static = still; refreshPolicyGates(); notifyStaticGates(); }
    if (policy.level !== policy.target && activeClock >= policy.settleAt) {
      policy.level += policy.level < policy.target ? 1 : -1;   /* 一次只改一级 */
      policy.settleAt = activeClock + 1;
      refreshPolicyGates();
    }
  }
  function buddyById(id) {
    for (var i = 0; i < buddies.length; i++) if (buddies[i].id === id) return buddies[i];
    return null;
  }
  function transferDescriptor(b) {
    return { species: b.kind, leaving: b.leaving === true, falling: b.falling === true, parachute: b.hasParachute === true,
      climbing: b.ladderProgress >= 0, toLadder: b.action === "toLadder", wall: b.wallSide !== 0,
      dragging: !!(draggedBuddy && draggedBuddy.buddy === b), cannon: activeClock < b.cannonActiveUntil,
      carrying: b.carriedGift !== null, cheering: b.cheerT > 0, hidden: b.transferHidden === true, action: b.action };
  }
  function syncTransferInfo() {
    if (linkBus) linkBus.setSimInfo({ policyLevel: policy.level, transfer: zuTransfer ? zuTransfer.state : "idle" });
  }
  /* 接单（IF §B.2 步骤 2–3）：没有合适伙伴／正在拖候选 → 拒绝；自主扩展关闭 → disabled；同一 token 幂等。 */
  function transferOffer(token, scene) {
    if (!linkBus || typeof token !== "string" || !token.length) return false;
    if (zuTransfer && zuTransfer.token === token) { linkBus.report("transferAccepted", { token: token, species: "penguin" }); return true; }
    if (!buddiesEnabled) { linkBus.report("transferRejected", { token: token, reason: "disabled" }); return false; }
    if (zuTransfer || scene !== "penguins") { linkBus.report("transferRejected", { token: token, reason: "no_idle" }); return false; }
    if (draggedBuddy && draggedBuddy.buddy.kind === "penguin") { linkBus.report("transferRejected", { token: token, reason: "dragging" }); return false; }
    var pick = null;
    for (var i = 0; i < buddies.length; i++) {
      var b = buddies[i];
      if (b.kind === "penguin" && !b.transferHidden && zuLinkBuddyTransferable(transferDescriptor(b))) { pick = b; break; }
    }
    if (!pick) { linkBus.report("transferRejected", { token: token, reason: "no_idle" }); return false; }
    pick.transferLock = true;
    zuTransfer = { token: token, buddyId: pick.id, state: "locked" };
    syncTransferInfo();
    linkBus.report("transferAccepted", { token: token, species: "penguin" });
    return true;
  }
  /* 隐藏（步骤 5）：不参与物理、不进渲染快照；重复 hide 幂等回执。 */
  function transferHide(token) {
    if (!linkBus || !zuTransfer || zuTransfer.token !== token) return false;
    var b = buddyById(zuTransfer.buddyId);
    if (b && zuTransfer.state === "locked") { b.transferHidden = true; zuTransfer.state = "hidden"; syncTransferInfo(); }
    linkBus.report("transferHidden", { token: token });
    return true;
  }
  /* 完成（步骤 6）：保持隐藏（替身在场），不回消息；重复 done 幂等忽略。 */
  function transferDone(token) {
    if (!zuTransfer || zuTransfer.token !== token) return false;
    if (zuTransfer.state === "hidden") { zuTransfer.state = "done"; syncTransferInfo(); }
    return true;
  }
  /* 回到当前有效平台：原位置仍有承载面就落回；承载面消失则落到正下方最近可达面（落地扫描接管，
   * 不跨空隙瞬移）；隐藏中先恢复可见再落回。定时用常量，不耗主随机流。 */
  function restoreTransfer() {
    var b = buddyById(zuTransfer.buddyId);
    zuTransfer = null;
    syncTransferInfo();
    if (!b) return;
    b.transferLock = false;
    b.transferHidden = false;
    var region = -1;
    if (b.region >= 0 && b.region < ranges.length && ranges[b.region].x1 > ranges[b.region].x0 &&
        b.x >= ranges[b.region].x0 - 10 && b.x <= ranges[b.region].x1 + 10 && piles[b.region].topAt(b.x) !== null) region = b.region;
    var i;
    if (region < 0) {
      for (i = 0; i < ranges.length; i++) {
        if (ranges[i].x1 <= ranges[i].x0 || piles[i].topAt(b.x) === null) continue;
        if (b.x >= ranges[i].x0 - 10 && b.x <= ranges[i].x1 + 10) { region = i; break; }
      }
    }
    if (region < 0) {
      /* 正下方没有任何面（安全兜底）：夹到中心最近的面边上起落，绝不让伙伴凭空消失。 */
      var bestD = Infinity;
      for (i = 0; i < ranges.length; i++) {
        if (ranges[i].x1 <= ranges[i].x0) continue;
        var d = Math.abs((ranges[i].x0 + ranges[i].x1) / 2 - b.x);
        if (d < bestD) { bestD = d; region = i; }
      }
    }
    if (region < 0) {
      /* 一个承载面都没有（unsafe 的现场）：让伙伴走出视口（访客同款离场），不在空场景里悬空。 */
      b.leaving = true; b.falling = true; b.noParachute = true;
      b.vy = -140; b.vx = (b.x < width / 2 ? -1 : 1) * 320; b.dir = b.vx > 0 ? 1 : -1;
      return;
    }
    b.region = region;
    b.x = Math.max(ranges[region].x0 + 14, Math.min(ranges[region].x1 - 14, b.x));
    var top = piles[region].topAt(b.x);
    if (top !== null && b.y > top - 8) b.y = top - 8;   /* hidden 期间 y 可能已过期：从雪面上方起落 */
    b.scale = buddyScaleFor(region);
    b.surfaceRole = surfaceRoles[region] || "ground";
    b.vx = 0; b.vy = 40; b.falling = true; b.hasParachute = false; b.ladderArriving = false;
    b.wallSide = 0; b.action = "stroll"; b.timer = 3; b.fallTargetRegion = -1;
  }
  /* 源方主动中止（v1.1.1）：恢复现场后回报；本地中止（dispose/fault/suspend）不发消息。 */
  function transferSourceAbort(reason) {
    if (!zuTransfer || !linkBus) return;
    var token = zuTransfer.token;
    restoreTransfer();
    linkBus.report("transferAbort", { token: token, reason: reason });
  }
  function linkCommand(frame) {
    if (!frame || typeof frame.kind !== "string") return;
    if (frame.kind === "transferOffer") transferOffer(frame.token, frame.scene);
    else if (frame.kind === "transferHide") transferHide(frame.token);
    else if (frame.kind === "transferDone") transferDone(frame.token);
    else if (frame.kind === "transferAbort") transferAbort(frame.token);
    else if (frame.kind === "transferAbortLocal" && zuTransfer) restoreTransfer();
    /* W5-A04 真机回修：20-scene-host 的 policy 接线在 setPolicy 后同步发本指令——static 门一旦停了
     * 渲染循环，fixedStep 不再跑、linkTick 没人调，档位回升（static→auto/eco）就永远无人读总线。
     * 这里立即 flush 一次：翻转照常走上面的 notifyStaticGates 唤醒渲染层（恢复循环或停帧）。 */
    else if (frame.kind === "policyChanged" && linkBus) linkTick(linkBus.simState());
  }
  function transferAbort(token) {
    if (!zuTransfer || zuTransfer.token !== token) return false;   /* 未知 token：幂等忽略 */
    restoreTransfer();
    return true;
  }
  /* IF §7 渲染快照最小出口（A03 发布）：物理层独占坐标——这里只投影只读值；渲染层与测试只消费本快照，
   * 不读内部对象。隐藏（交接在途）的伙伴不进快照；hidden 键按规范保留、恒 false。weather 是现有运行时
   * 目标值（automatic／风／暴雪／AI 档／冰场相位），不含坐标与对象引用。 */
  function renderSnapshot() {
    return {
      entities: buddies.filter(function (b) { return !b.transferHidden; }).map(function (b) {
        var state = draggedBuddy && draggedBuddy.buddy === b ? "dragged" :
          b.falling && b.hasParachute ? "parachute" : b.falling ? "falling" :
          b.ladderProgress >= 0 || b.wallSide !== 0 ? "climbing" :
          activeClock < b.cannonActiveUntil ? "cannon" : b.carriedGift !== null || b.intentCarry ? "carry" :
          b.cheerT > 0 ? "cheer" : b.transferLock ? "transfer" :
          b.intent ? "intent" :
          b.action === "stroll" || b.action === "toLadder" ? "walking" :
          b.action === "buildSnowman" ? "building" : b.action === "throwBall" ? "throwing" : "idle";
        return { id: b.id, species: b.kind, x: b.x, y: b.y, vx: b.vx, vy: b.vy, facing: b.dir,
          pose: { hopY: b.hopY, tilt: b.tilt, pawSwing: b.pawSwing, scaleX: b.scaleX, scaleY: b.scaleY },
          state: state, hidden: false,
          /* W4（A04 渲染接线点）：intent.action／intentPose／intentPhase 供物种动作选帧与相位过渡
           * （缺额外骨骼由渲染原创补帧）；intentCarry 布尔供小精灵搬礼的挂件画法。无意图时全 null，键恒在。 */
          intent: b.intent ? b.intent.action : null, intentPose: b.intent ? b.intent.pose || null : null,
          intentPhase: b.intent ? b.intent.phase : null,
          intentCarry: b.intentCarry ? true : false };
      }),
      weather: { density: automatic ? automatic.density : null, flakeSize: automatic ? automatic.flakeSize : null,
        wind: windNow.x, fallSpeed: automatic ? automatic.fallSpeed : null, blizzard: blizzardT > 0,
        aiLevel: aiLevel, rinkPhase: rinkPhaseNow, flakeCount: flakes.length,
        /* W4（A04 渲染接线点）：scene＝当前情景（含 natural 的段内情景）；sceneFx＝过渡进度 0..1（极光／
         * 圣诞灯串按它淡入，白天浅色可读性由渲染层保证）；aurora／holiday＝本地视觉意图（只读标记，
         * 不得反向开启声音／宿主深浅色／已关动画）；melt＝雪后初晴融雪窗；sceneWind＝归一风向 −1..1；
         * snowDetail 透传设置键（rich/simple 材质分级由 A04 的 45–47 消费）。 */
        scene: wxTargets.active ? wxTargets.scene : "legacy", sceneFx: wxTargets.active ? wxTargets.fx : 0,
        aurora: wxTargets.active && wxTargets.aurora, holiday: wxTargets.active && wxTargets.holiday,
        melt: wxTargets.active && wxTargets.melt, sceneWind: wxTargets.active ? Math.max(-1, Math.min(1, wxTargets.wind)) : null,
        snowDetail: snowDetail,
        /* A10 r2 N6（A04 渲染接线点）：static＝零自主动画帧——11-render／13-engine-bridge 的 wants-frames
         * 门按它（与 linkPolicy().static 同源）停排 rAF；环境内容已由 staticHold 冻结，无需出帧。 */
        static: policy.static }
    };
  }
  var linkHandlers = linkBus ? { command: linkCommand } : null;
  if (linkBus && linkHandlers) linkBus.bindSim(linkHandlers);
  function fixedStep() {
    if (traceOn) traceStep++;   /* SnowFX 5.2 R2：质量追踪行的物理步号 */
    physStep++;                 /* SnowFX（主线程每帧预算）：最高雪沿缓存按物理步换代 */
    activeClock += stepSize;
    /* IF-v1.1：每固定步轮询一次包内总线的冰场相位与策略目标（未启用联动＝一次布尔判断，零开销）；
     * 在途交接遇「承载面全部消失」按 unsafe 主动中止。 */
    if (linkBus) {
      linkTick(linkBus.simState());
      if (zuTransfer && !ranges.length) transferSourceAbort("unsafe");
    }
    /* ── RaxBox 2.1 · W4（04-WORLD「天气控制」）：情景时钟只随固定步推进——隐藏／暂停＝fixedStep 不跑＝
     * 冻结（「隐藏、试用取消、暂停不推进时钟」由结构保证）。每次 tick 重算运行时目标：
     * 补发配额按目标缩放（sceneQuotaScale）；雪后初晴过渡结束才缓慢融雪（不被暴风雪爆发重新播种——
     * 情景模式下补发由目标闸门管着，burst 只改风不改量）。weatherSummary（IF-v2 §I）只在变化时发
     * （迟滞 0.08）、≤2Hz；legacy／未挂发送器（trial/ui/未 mount）不发。 */
    if (wxCtl) {
      wxCtl.tick(stepSize);
      wxTargets = wxCtl.targets();
      var wxQuotaSum = 0;
      for (var wq = 0; wq < quotas.length; wq++) wxQuotaSum += quotas[wq];
      /* 配额比例不设上限：storm 950 也要够得着（手动密度只决定分区形状，不裁情景目标）；单区上限
       * 与全局预算仍由 emit() 的 regionLimit／windowLimit 与发射 deficit 裁剪（W07 预算裁剪）。 */
      sceneQuotaScale = wxTargets.active && wxQuotaSum > 0 ? Math.max(0, wxTargets.flakes / wxQuotaSum) : 1;
      if (wxGate && linkBus) {
        var wxSample = wxCtl.summarySample();
        var wxOut = null;
        if (wxSample) wxOut = wxGate.feed(wxSample, activeClock);
        else wxGate.reset();
        if (wxOut) linkBus.report("weatherSummary", wxOut);
      }
    }
    var meltNow = meltOn || (wxTargets.active && wxTargets.melt);
    /* A10 r2 N6：static＝「只按失效重绘」——环境慢动画整场冻结：雪花停在空中（不积分、不落地、账本零
     * 进出）、微融／脚印老化／雾衰减／指针尾流老化全部暂停；恢复即自然续播。几何安全与在途交互
     * （落地扫描、铲车在途一趟、爬梯/掉落的物理收尾）照常——W2 契约「不可中断段允许安全落地」不变。
     * 渲染层的零 rAF（wants-frames 门）由 A04 的 11-render／13-engine-bridge 消费 linkPolicy().static
     * 与 renderSnapshot().weather.static 实现——画面内容冻结后，渲染层没有需要出帧的任何变化。
     * W5-A04 真机回修：门经 addStaticGate 注册、linkTick 翻转时通知；fixedStep 停摆后（循环已停）
     * 的档位回升由 20-scene-host 的 policy 接线发 policyChanged 指令唤醒（见 linkCommand）。 */
    var staticHold = policy.static;
    /* F11／F13 子步：雪体压实（含可选微融）与雾通量衰减都每 3 个物理步一次（≈20Hz，建议区间 15–30Hz）
     * ——不逐物理步扫列、不消耗随机数。 */
    bodyTick++;
    if (bodyTick >= 3) {
      bodyTick = 0;
      if (bodyOn && !staticHold) {
        for (var sb = 0; sb < piles.length; sb++) {
          var meltedMass = piles[sb].bodyStep(3 * stepSize, meltNow);
          if (meltedMass > 0) { retire(meltedMass, "melt"); occupancyDirty = true; }   /* 微融质量进 retireLoss：融化水离开场景，单独记账 */
        }
        if (footprints.length) {
          var keepFp = [];
          for (var fp = 0; fp < footprints.length; fp++) if (activeClock - footprints[fp].t0 < footprints[fp].life) keepFp.push(footprints[fp]);
          footprints = keepFp;
        }
      }
      if (!staticHold) {
        var fogDecay = Math.exp(-3 * stepSize / ZU_SNOW_FOG_TAU);
        for (var fb = 0; fb < fogFlux.length; fb++) fogFlux[fb] *= fogDecay;
      }
    }
    if (cannonClock > 0) cannonClock = Math.max(0, cannonClock - stepSize);
    if (pulses.length && !staticHold) {
      for (var pa = pulses.length - 1; pa >= 0; pa--) {
        pulses[pa].age += stepSize;
        if (pulses[pa].age >= pulses[pa].life) pulses.splice(pa, 1);
      }
    }
    /* 暴雪爆发：4 秒内阵风与 emission 翻倍，结束后自然回落。static 只按失效重绘：把在途爆发直接归零。 */
    if (policy.static && blizzardT > 0) blizzardT = 0;
    if (blizzardT > 0) blizzardT = Math.max(0, blizzardT - stepSize);
    /* 情景模式下的自动爆发只属于暴风雪段（wx.bursts）：雪后初晴绝不自动重新播种，其余段不受 45s 节拍打扰。 */
    else if (blizzardEnabled && !(automatic && automatic.busy) && policy.gates.autoBurst && !(wxTargets.active && !wxTargets.bursts)) {
      blizzardClock += stepSize;
      if (blizzardClock >= 45) { blizzardT = 4.0; blizzardClock = 0; }
    }
    /* SnowFX 4.1 · F7：AI 速度→天气目标。目标 = log1p(tps/40)/log1p(2000/40)（tps 钳 0..2000；null/过期按相位基线，
     * 见 setAiState），上升时间常数 1.2s、回落 2s；放大阵风幅度（×(1+2.4·level)）、加一股慢摆横向推风
     * （≤±150px/s·level，周期约 12.6s）与一股顺向的平均风推升（+130px/s·level），并在逐步积分里抬落速
     * （×(1+0.45·level)，见下方 flake.vy）。（1.3.2 后段：用户默认暴雪＋0.7 强风时屏上雪量已饱和、风场本就
     * 混乱，0.4 基线＋±70 摆动淹没在噪声里——把可感通道换成「平均风＋落速＋开场爆发」，幅度全面加大。）
     * 不改粒子预算、不进账本；关闭或 level=0 时乘数恰为 1、推风恰为 0、落速恰为原值。 */
    aiTick(stepSize);
    /* W4 控制顺序（04-WORLD）：基础目标 → 用户偏移 → 限幅 AI 阵风 → 局部鼠标／铲车尾流（windAt 快场，
     * 不变）→ 预算裁剪（发射端 deficit ＋ ±300px/s 限幅）。
     * 情景模式 AI 只调制一次：aiLevel 只以限幅 aiGust（±160px/s）进 windBase 一次；legacy 的四个消费点
     * （aiDrift／+130／boost 系数／逐片落速）完全保留——固定种子回归逐位不变。TTL 维持 2.0 回落（aiTick）。 */
    var blizzardBoost = (blizzardT > 0 ? 2.2 : 1) * (1 + (wxTargets.active ? 0 : 2.4 * aiLevel));
    var aiDrift = wxTargets.active ? 0 : aiLevel * 150 * Math.sin(activeClock * 0.5);
    if (meteorsEnabled && !(automatic && automatic.busy) && !meteors.length && policy.gates.autoMeteors) {
      meteorClock += stepSize;
      if (meteorClock >= 20 + (random() || 0) * 16) {
        for (var mi = 0; mi < ranges.length; mi++) if (requestMeteor(mi, true)) break;
        meteorClock = 0;
      }
    }
    for (var m = meteors.length - 1; m >= 0; m--) {
      var meteor = meteors[m];
      var prevAge = meteor.age;
      meteor.age += stepSize;
      /* easeOut: integrate a quadratic ease over the 1.05s flight. */
      var a0 = prevAge / meteor.life, a1 = meteor.age / meteor.life;
      var eased = function (t) { return 1 - (1 - t) * (1 - t); };
      meteor.x += meteor.vx * meteor.life * (eased(a1) - eased(a0));
      meteor.y += meteor.vy * meteor.life * (eased(a1) - eased(a0));
      if (meteor.age >= meteor.life + 1.05) meteors.splice(m, 1);
    }
    if (!plow && !treeDrop && !sleigh && eventQueue.length) {
      eventQueue.sort(function (a, b) { return eventPriority(a) - eventPriority(b); });
      var event = eventQueue.shift();
      if (event.type === "plow") requestPlow(event.kind, event.region);
      else if (event.type === "sleigh") requestSleigh(event.kind, event.region);
      else requestTreeDrop(event.id);
    }
    /* SnowTale stepFlakes (SnowScene.swift:1858-1863): top up to min(14, target - normal) flakes
     * per frame. The old 0.1s-per-flake emitter took 34s to refill 340 and could never keep up
     * once fallSpeed made flakes land faster. */
    if (automatic) {
      /* W4：情景模式下补发目标＝情景混合 flakes（只停发／补发，存量自然落地——「粒子自然出场不清屏」）；
       * legacy 目标＝windowLimit（原行为，逐位不变）。雪后初晴目标 0＝生成率为零。 */
      var wxEmitTarget = wxTargets.active ? Math.round(wxTargets.flakes) : windowLimit;
      var deficit = wxEmitTarget - flakes.length - meteors.length;
      /* Top up at the reference rate (<=14 flakes per 60Hz frame) without spinning 14 emit()
       * calls every step once the scene is full: scale the burst by the actual deficit ratio.
       * 策略档裁发射配额（1 → 0.5 → 0）：scale 为 1 时 burst 是同一整数，随机流调用数不变。 */
      var burst = Math.floor(Math.min(14, Math.max(0, deficit)) * policy.gates.emissionScale);
      for (var ei = 0; ei < burst; ei++) { if (!emit()) break; }
    }
    /* Shared coherent wind field + gentle spatial eddy + per-flake lag tau.
     * SnowTale SnowScene.swift:1768-1769: gust = (14 sin(0.11t) + 9 sin(0.37t+1.3) + 6 sin(0.9t+0.4)) * gustScale,
     * wind = windBias*150 + gust, gustScale = 0.75 + intensityFraction*1.10. */
    var intensity = automatic ? Math.max(0, Math.min(1, ((wxTargets.active ? wxTargets.flakes : automatic.density) - 40) / 910)) : 0;
    var gust = (14 * Math.sin(activeClock * 0.11) + 9 * Math.sin(activeClock * 0.37 + 1.3) + 6 * Math.sin(activeClock * 0.9 + 0.4)) * (0.75 + intensity * 1.10) * blizzardBoost;
    var windBase;
    if (wxTargets.active) {
      /* 基础目标（catalog wind ×150）＋ 用户偏移（手动风相对缺省 0.7 的偏移，半幅 ±75）→ 限幅 AI 阵风；
       * 手动值本身不动（legacy 恢复即原样）。 */
      var wxWindPx = wxTargets.wind * 150 + (manualSettings.wind - 0.7) * 75;
      var aiGust = Math.max(-160, Math.min(160, aiLevel * 130));
      windBase = Math.max(-300, Math.min(300, wxWindPx)) + gust + aiGust;
    } else windBase = automatic ? automatic.wind * 150 + gust + aiDrift + aiLevel * 130 : 0;
    /* SnowFX 4.1 · F5：风场是物理层的单一来源，两个绘制后端经 wind() 读同一组数（围巾摆动相位、
     * 雪尘、鼠标局部风都在它上面合成）；不进 snapshot——快照形状与既有固定种子回归逐位不变。 */
    windNow.x = windBase; windNow.t = activeClock;
    /* SnowFX 5.0 · 统一风场网格重建（60Hz 步 ÷ ZU_WIND_REBUILD_STEPS ≈ 15Hz，goal 建议 10–20Hz）：
     * 背景＋阵风＋湍流＋尾流＋AI 一次写满；两次重建之间脉冲按自身 fade 老化，采样侧不重复积分。 */
    windTick++;
    if (windTick % ZU_WIND_REBUILD_STEPS === 0) {
      /* SnowFX 5.0（goal 7.1 vehicleWake）：铲车行进的持续尾流写入网格（复用对象零分配）。
       * W4：情景模式给网格传 aiLevel=0——AI 已在 windBase 单点限幅调制，网格里不再二次相乘。 */
      var wxGridAi = wxTargets.active ? 0 : aiLevel;
      if (plow && piles[plow.region] && Math.abs(plow.vx || 0) > 5) {
        plowWake.x = plow.x; plowWake.y = piles[plow.region].floorAt(plow.x) - 10 * plow.scale;
        plowWake.vx = plow.vx; plowWake.vy = 0; plowWake.radius = 30 * plow.scale;
        windField.rebuild(activeClock, windBase, wxGridAi, blizzardT, pulses, true, plowWake);
      } else windField.rebuild(activeClock, windBase, wxGridAi, blizzardT, pulses, true);
    }
    var kYStep = 1 - Math.exp(-stepSize / 0.65);   /* SnowFX（主线程每帧预算）：落速阻力系数只看步长、与片无关——提出逐片循环（值逐位不变） */
    for (var i = flakes.length - 1; i >= 0; i--) {
      if (staticHold) break;   /* A10 r2 N6：static 冻结慢动画——雪花停在空中（不积分、不落地、账本零进出），恢复即续播 */
      var flake = flakes[i];
      if (flake.automatic) {
        var wf = flake.windFactor || 1;
        var eddy = Math.sin(flake.x * 0.0042 + flake.y * 0.0028 + activeClock * 0.52) * 8 * (0.35 + 0.65 * wf);
        var drift = Math.sin(activeClock * (flake.swayFreq || 0.7) + (flake.phase || 0)) * (flake.swayAmp || 0);
        /* SnowFX 5.0：全层吃统一风场网格（双线性插值——层间/片间不再同步变向，goal 7.1）；中近层
         * 在网格之上叠加指针脉冲快场（F12 原语义：只扰近层约一成雪花——1.3.2 扩到中层）。 */
        windField.sample(flake.x, flake.y, windTmp);
        var flakeWind = pulses.length && flake.layer >= 1 ? windAt(flake.x, flake.y) : windTmp.x;
        var targetVx = flakeWind * wf + eddy + drift;
        /* SnowFX 5.0（goal 7.1）：阻力随翻滚连续变化——片状/聚合雪团翻滚到不同迎风面时横向响应快慢不同。 */
        var tauX = (flake.tau || 0.45) * (1 + 0.22 * Math.sin(flake.tumblePhase || 0));
        var kX = 1 - Math.exp(-stepSize / (tauX < 0.1 ? 0.1 : tauX));
        var kY = kYStep;
        var lift = Math.sin(activeClock * 0.85 + (flake.phase || 0) + flake.x * 0.005) * (flake.layer === 0 ? 1.8 : 3.6)
          + windTmp.y * 0.22 * wf;   /* 垂直气流吃网格 y 分量（升降气流的空间变化） */
        flake.vx += (targetVx - flake.vx) * kX;
        /* F7 落速增益：AI 活跃时雪整体加速下落（×(1+0.45·level)）；W4 情景模式不再逐片乘 AI（已单点调制）。 */
        flake.vy += (Math.max(10, (flake.targetVy || flake.vy) * (1 + (wxTargets.active ? 0 : 0.45 * aiLevel)) + lift) - flake.vy) * kY;
        if (flake.rotSpeed) flake.rotation = ((flake.rotation || 0) + stepSize * flake.rotSpeed) % 6.283185;
        if (flake.tumbleSpeed) flake.tumblePhase = ((flake.tumblePhase || 0) + stepSize * flake.tumbleSpeed) % 6.283185;
      }
      var nx = flake.x + flake.vx * stepSize, ny = flake.y + flake.vy * stepSize;
      /* SnowTale horizontal wrap: x < -40 or x > width+40 wraps by width+80. */
      if (nx < -40) nx += width + 80; else if (nx > width + 40) nx -= width + 80;
      var hit = crossing(flake, nx, ny);
      if (hit && (hit.x < 0 || hit.x > width || flake.y + (ny - flake.y) * hit.t > height)) hit = null;
      if (hit) {
        /* SnowTale SnowScene.swift:1790: no deposition while cleanup is active or during the
         * 1.2s post-cleanup grace; such flakes are discarded (retired) instead of piling up. */
        /* SnowTale SnowScene.swift:1790 is GLOBAL: deposit = canSettle || (!cleanupActive &&
         * t >= cleanupGraceUntil). While a plow is active and for 1.2s after it, every landing
         * flake that is not already a settle-eligible clump is discarded, on every surface. */
        /* ADAPTED: the reference discards every landing flake while cleanupActive; ZCode keeps
         * the user-requested "fresh snow behind the blade survives" behaviour, so only columns
         * the blade has not passed yet are suppressed. The 1.2s post-cleanup grace stays global. */
        var hitRegion = piles.indexOf(hit.pile);
        var clearingHere = plow && plow.region === hitRegion &&
          (plow.dir > 0 ? hit.x >= plow.front : hit.x <= plow.front);
        if (!accumulationEnabled || clearingHere || activeClock < cleanupGraceUntil) retire(flake.mass, "flake-cleared");
        else if (rinkPhaseNow === "frozen" && ledges[hitRegion]) retire(flake.mass, "flake-rink-frozen");   /* 冰场冻结：输入框承载面上的雪停止落入（其它承载面照常） */
        else {
          /* SnowTale: a Dock/Composer landing splits the flake's mass — 85% stays on the ledge,
           * 15% feeds the ground gap column below (SnowScene.swift:1804-1808 f.size*0.15). The
           * ground share is deposited first and only deducted from the ledge if it was accepted. */
          var gapShare = 0;
          if (hitRegion >= 0 && ledges[hitRegion]) gapShare = depositGapShare(hitRegion, hit.x, flake.mass);
          var deposited = hit.pile.deposit(hit.x, flake.mass - gapShare, true);
          if (deposited === false) escape(flake.mass - gapShare, "flake-deposit-rejected");
          else if (deposited) {
            if (!preview) { landedFlakes++; metric("landedFlakes"); }
            /* SnowTale spawnSnowGlint: only sparkle (crystal) flakes emit a warm-gold landing glint. */
            if (flake.sparkle) pushGlint(hit.x, hit.y + 1);
          }
        }
        /* F13：落雪通量进雾密度接口的 32 桶累积（只读 fogDensity 的输入；不改账本、不耗随机数）。 */
        fogFlux[Math.min(ZU_SNOW_FOG_BINS - 1, Math.max(0, Math.floor(hit.x / Math.max(1, width) * ZU_SNOW_FOG_BINS)))] += flake.mass;
        occupancyDirty = true;
        flakes.splice(i, 1);
      } else if (nx < 0 || nx > width || ny < 0 || ny > height) {
        escape(flake.mass, "flake-out-of-window"); flakes.splice(i, 1);
      } else { flake.x = nx; flake.y = ny; }
    }
    var ballContacts = collideBalls();
    for (var b = balls.length - 1; b >= 0; b--) {
      var ball = balls[b], radius = Math.sqrt(ball.mass / (Math.PI * 0.7));
      var contact = ballContacts[ball.id];
      if (ball.held) continue;
      if (ball.supportId !== null) {
        var support = balls.find(function (item) { return item.id === ball.supportId; });
        if (support && anchored(support) && support.region === ball.region) {
          var supportRadius = Math.sqrt(support.mass / (Math.PI * 0.7));
          var supportedY = support.y - supportRadius - radius;
          if (supportedY >= 0) {
            ball.x = support.x; ball.y = supportedY;
            ball.stableSteps = Math.min(support.stableSteps, ball.stableSteps + 1);
            continue;
          }
        }
        ball.supportId = null; ball.stableSteps = 0;
      }
      if (ball.grounded) {
        var restingTop = piles[ball.region].topAt(ball.x);
        if (restingTop !== null) ball.y = restingTop - radius + 1.5;
        /* Living Snow World（goal 8.4）：松开在坡面上的球自然下滚——切向重力＋滚动阻力＋速度限，
         * 沿途 sweepBall 收雪（滚雪球长个、留下浅沟）。起滚门槛 0.6（≈31°，雪丘松弛角 0.62 的下沿）：
         * 雪丘坡与挖出的陡壁够格；自然落雪面的瞬时坡实测最高 ≈0.41、普通积雪面 relax 后 ≤0.165，
         * 都不触发（既有「球放哪儿停哪儿」契约不破）。摞着的球（supportId）与摞底球（托着别人）不滚；
         * 刚放稳的（stableSteps ≤ 5）不动。 */
        var rollSlope = 0;
        if (snowballsEnabled && ball.supportId === null && ball.stableSteps > 5 &&
            typeof piles[ball.region].duneAt === "function" && piles[ball.region].duneAt(ball.x)) {
          var stackedOn = false;
          for (var sc = 0; sc < balls.length; sc++) if (balls[sc] !== ball && balls[sc].supportId === ball.id) { stackedOn = true; break; }
          if (!stackedOn) {
            var rollRange0 = ranges[ball.region];
            var lx = Math.max(rollRange0.x0 + 2, ball.x - 3), rx2 = Math.min(rollRange0.x1 - 2, ball.x + 3);
            var lt = piles[ball.region].topAt(lx), rt2 = piles[ball.region].topAt(rx2);
            if (lt !== null && rt2 !== null) rollSlope = (rt2 - lt) / Math.max(1, rx2 - lx);
          }
        }
        if (Math.abs(rollSlope) >= 0.6 || (ball.rollVx || 0) !== 0) {
          ball.rollVx = (ball.rollVx || 0) + rollSlope * 980 * stepSize * 0.55;
          ball.rollVx *= Math.max(0, 1 - 2.6 * stepSize);
          if (Math.abs(rollSlope) < 0.6 && Math.abs(ball.rollVx) < 60) ball.rollVx = 0;   /* 缓坡不续滚：动量耗尽即停 */
          ball.rollVx = Math.max(-320, Math.min(320, ball.rollVx));
          var rollRange = ranges[ball.region];
          var rollX = ball.x + ball.rollVx * stepSize;
          if (rollX < rollRange.x0 + 1 || rollX > rollRange.x1 - 1) { rollX = Math.max(rollRange.x0 + 1, Math.min(rollRange.x1 - 1, rollX)); ball.rollVx = 0; }
          var rollTop = piles[ball.region].topAt(rollX);
          if (rollTop === null || rollTop < radius + 2) ball.rollVx = 0;
          else if (Math.abs(rollX - ball.x) > 0.01) {
            sweepBall(ball.id, Math.min(ball.x, rollX), Math.max(ball.x, rollX));   /* 沿途收雪长个 */
            ball.x = rollX;
            ball.y = piles[ball.region].topAt(ball.x) - radius + 1.5;
            ball.rotation = (ball.rotation || 0) - (ball.rollVx * stepSize) / Math.max(1, radius);
            occupancyDirty = true;
          }
        }
        ball.placed = false; ball.stableSteps++;
        continue;
      }
      if (!contact) ball.vy = Math.min(900, ball.vy + 900 * stepSize);
      ball.airborne = true;
      /* 球底已经埋在雪里（拖着松手时指针放得低，大球半个身子进了雪堆）：落地扫掠只认「从上方接近雪面」的球，埋着的会一路穿过去、
       * 掉到地上砸散（雪景 1.2.5 摞着的球能拖以后大球被拖来拖去才显出来）。不在往上飞的球先抬回雪面上沿，这一步的扫掠就看得见了。 */
      if (!(ball.vy < 0)) for (var eq = 0; eq < piles.length; eq++) {
        var embedTop = piles[eq].topAt(ball.x);
        /* 球心还在这条面的底线之上、球底却过了雪面 2px 以下＝埋在这条面的雪里（薄檐口下方、地面上的球球心在檐口底线之下，不算）。 */
        if (embedTop !== null && ball.y + radius > embedTop + 2 && ball.y < piles[eq].floorAt(ball.x)) { ball.y = embedTop - radius; break; }
      }
      var remaining = contact ? contact.remaining : 1;
      var bx = ball.x + ball.vx * stepSize * remaining, by = ball.y + ball.vy * stepSize * remaining, first = null;
      ball.rotation = (ball.rotation || 0) - (ball.vx * stepSize * remaining) / Math.max(1, radius);
      for (var p = 0; p < piles.length; p++) {
        var landing = piles[p].crossing(ball.x, ball.y + radius, bx, by + radius, radius);
        if (landing && landing.x >= 0 && landing.x <= width && landing.top >= radius && landing.top <= height &&
            ranges[p].x1 >= ranges[p].x0 && ball.y + radius + (by - ball.y) * landing.t <= height &&
            (!first || landing.t < first.hit.t)) first = { hit: landing, region: p };
      }
      if (first && first.hit.side) {
        var remainingStep = 1 - first.hit.t;
        var impactSpeed = Math.abs(ball.vx);
        ball.x = first.hit.x; ball.vx *= -0.45;
        /* Keep the incoming vertical component and add a bounded upward kick,
         * so a downward diagonal impact still bounces off the wall instead of
         * being pinned to the lower floor. */
        ball.vy = Math.min(ball.vy, -Math.max(45, impactSpeed * 0.18));
        ball.y += ball.vy * stepSize * remainingStep; ball.vy += 900 * stepSize * remainingStep;
        if (Math.abs(ball.vx) < 25) ball.vx = 0;
        continue;
      }
      if (first) {
        var landingX = first.hit.x;
        var landingPile = first.hit;
        /* A landing hit may be reported where the ball's rim just overlaps a
         * raised shelf while its center is still outside. Clamp the center
         * onto that shelf so the next grounded step reads the same top. */
        if (landingPile.raised && first.hit.top === landingPile.raised.y) {
          landingX = Math.max(landingPile.raised.left, Math.min(landingPile.raised.right, landingX));
        }
        ball.x = Math.max(ranges[first.region].x0, Math.min(ranges[first.region].x1, landingX));
        ball.y = first.hit.top - radius; ball.region = first.region;
        if (ball.shot && buddiesEnabled) {
          var hitTree = trees.find(function (tr) { return Math.abs(tr.x - ball.x) < 28 * (tr.scale || 1) && Math.abs((tr.baseY - 30) - ball.y) < 42; });
          if (hitTree) triggerTreeShake(hitTree, false);
          for (var hsi = snowmen.length - 1; hsi >= 0; hsi--) {
            var hsm = snowmen[hsi];
            if (Math.hypot(hsm.x - ball.x, (hsm.bottomY - 12) - ball.y) < 34) {
              clearSnowman(hsm.id);
              for (var hc = 0; hc < 10; hc++) pushClump(hsm.x, hsm.bottomY - 16, rand(-140, 140), rand(-200, -70));
              break;
            }
          }
          for (var hbi = 0; hbi < buddies.length; hbi++) {
            var hb = buddies[hbi];
            if (hb.id !== ball.shooterBuddyId && !hb.falling && hb.wallSide === 0 && Math.abs(hb.x - ball.x) < 26 && Math.abs((hb.y - 20) - ball.y) < 32) {
              hb.vy = -210; hb.falling = true; pushBurst(hb.x, hb.y - 30, false, 6); break;
            }
          }
          for (var sc2 = 0; sc2 < 8; sc2++) pushClump(ball.x, ball.y, rand(-140, 140), rand(-180, -60));
        }
        /* SnowTale shouldShatter (SnowScene.swift:1116-1126): burstOnLand || shooter always
         * shatter; Ground always shatters; Dock (capsule) shatters when fallDist>95 or |vy|>250;
         * window/composer never shatters (the stack survives onto the ledge).
         * 雪景 1.2.5：用户甩出去的球（thrown）落到任何雪面都砸散——这是「从天上扔下来会自动打散」那条。 */
        /* Use the live per-region role (it follows setGeometry reordering). Only an explicitly
         * declared Ground (ZCode bottom ledge) shatters on landing; bare fixtures without a
         * role/kind keep the historical "plain drop settles" behaviour. */
        var liveSurface = opts.surfaces[first.region];
        var explicitRole = liveSurface && (typeof liveSurface.role === "string" || typeof liveSurface.kind === "string");
        var landRole = explicitRole ? (surfaceRoles[first.region] || (liveSurface.kind === "capsule" ? "capsule" : "ground")) : "fixture";
        var fallDist = Number.isFinite(ball.fallStartY) ? Math.max(0, ball.y - ball.fallStartY) : 0;
        var shatter = ball.shot || ball.thrown === true || landRole === "ground" || Math.abs(ball.vy) >= 650 || (landRole === "capsule" && (fallDist > 95 || Math.abs(ball.vy) > 250));
        if (shatter) {
          if (!acceptsSnow(ball.region) || !piles[ball.region].deposit(ball.x, ball.mass)) retire(ball.mass, "ball-landing-rejected");
          if (ball.thrown === true) burstBall(ball.x, ball.y, radius, ball.vx, ball.vy);
          else {
            var poofCount = Math.min(40, Math.floor(radius * 1.6));
            for (var pk = 0; pk < poofCount; pk++) pushClump(ball.x + rand(-radius, radius) * 0.6, ball.y + rand(-radius, radius) * 0.4, rand(-160, 160), -rand(60, 240), rand(1.2, Math.max(1.4, radius * 0.16)));
          }
          occupancyDirty = true;
          balls.splice(b, 1);
          continue;
        }
        ball.fallStartY = ball.y;
        /* SnowTale stackTarget (SnowScene.swift:813-826): a ball landing on top of another
         * grounded ball snaps into a stack (dx < c.r*0.9 + b.r*0.3, dy in (0, c.r+b.r+30)). */
        if (snowballsEnabled && snowmenEnabled) {
          /* 候选是落点附近任何一摞的顶球（单独在地的球也算一摞）；不止一个时取最高的那个（雪景 1.2.5：不再只认地上、上面没压着球的那个）。 */
          var stackOn = null;
          for (var sb = 0; sb < balls.length; sb++) {
            var cand = balls[sb];
            if (cand === ball || cand.held || cand.region !== ball.region || !anchored(cand) || rider(cand)) continue;
            var cr = Math.sqrt(cand.mass / (Math.PI * 0.7));
            var dx = Math.abs(cand.x - ball.x), dy = Math.abs(cand.y - (first.hit.top - radius));
            /* 摞着的顶球只吸落在它脚边的球（顶球离落点不到一个球的高度）：不让落到高摞脚下的球一下跳到顶上去。 */
            if (dx < cr * 0.9 + radius * 0.3 && dy > 0 && dy < cr + radius + (cand.supportId === null ? 30 : 6) && (!stackOn || cand.y < stackOn.y)) stackOn = cand;
          }
          if (stackOn) {
            ball.y = first.hit.top - radius;
            ball.grounded = true; ball.vx = 0; ball.vy = 0;
            if (stackBall(ball.id, stackOn.id)) { ball.airborne = false; continue; }
          }
        }
        /* SnowTale: y = topY + r - 1.5 (sinks into snow), residual slide
         * vx = clamp(vel.dx*0.42, +/-170), no vertical bounce. */
        ball.y = first.hit.top - radius + 1.5;
        ball.vx = Math.max(-170, Math.min(170, ball.vx * 0.42));
        ball.vy = 0; ball.grounded = true;
      } else if (bx < 0 || bx > width || by - radius > height || (by + radius < 0 && ball.thrown !== true)) {
        /* 甩出去的球飞出窗口顶不算丢：重力会把它带回来（雪景 1.2.5）。 */
        escape(ball.mass, "ball-escaped"); balls.splice(b, 1);
      } else { ball.x = bx; ball.y = by; }
      if (ball.grounded) ball.airborne = false;
    }
    if (pendingStack) {
      var stack = pendingStack;
      if (!stack.bottom.grounded || stack.middle.supportId !== stack.bottom.id || stack.top.supportId !== stack.middle.id ||
          !balls.includes(stack.bottom) || !balls.includes(stack.middle) || !balls.includes(stack.top) ||
          combineSnowman(stack.bottom.id, stack.middle.id, stack.top.id) !== null) pendingStack = null;
    }
    if (plowConfig.autoClear && !plow) {
      plowClock++;
      if (occupancyDirty) {
        fullestRegion = -1; fullestRatio = 0;
        var totalPile = 0, totalCapacity = 0, bestRatio = -1, capsulePile = 0, capsuleCap = 0, capsuleRegion = -1, capsuleRatio = 0;
        for (var q = 0; q < piles.length; q++) {
          var capacity = acceptsSnow(q) ? piles[q].capTotal() : 0;
          var pileMass = piles[q].ledger().pile, occupancy = capacity > 0 ? pileMass / capacity : 0;
          if (capacity > 0) { totalPile += pileMass; totalCapacity += capacity; }
          if (capacity > 0 && occupancy > bestRatio) { bestRatio = occupancy; fullestRegion = q; }
          if (isCapsuleRegion(q) && capacity > 0 && occupancy > capsuleRatio) { capsuleRatio = occupancy; capsuleRegion = q; }
        }
        /* R3 fairness: every surface class gets its own independent fill threshold so a slow-filling
         * Ground is never starved by a fast-filling Composer/Capsule (and vice versa). */
        var groundRegion = -1, groundRatio = 0;
        for (var qg = 0; qg < piles.length; qg++) {
          if (!surfaceRoles[qg] || surfaceRoles[qg] !== "ground" || !acceptsSnow(qg)) continue;
          /* Ground fill is measured on its open (unshadowed) columns only: the Composer shadow
           * caps those columns thin by design, so a whole-surface ratio would never reach a
           * meaningful threshold and the hero route would be starved forever. */
          /* SnowFX v2：翼区填充率改读 pile.openFill()（零分配；此前每步 snapshot() 三个数组）。 */
          var wing = piles[qg].openFill();
          var wingRatio = wing.cap > 0 ? wing.mass / wing.cap : 0;
          if (wingRatio > groundRatio) { groundRatio = wingRatio; groundRegion = qg; }
        }
        /* Capsule micro surfaces have independent fill thresholds (0.55) so they never wait for Ground to fill. */
        if (capsuleRegion >= 0 && capsuleRatio >= 0.55) { fullestRegion = capsuleRegion; fullestRatio = capsuleRatio; }
        /* Composer needs its own gate too: its capacity is dwarfed by Ground's, so the global
         * ratio never reached 0.8 and a fully snowed-over Composer (presents + flakes) sat
         * unserviced indefinitely. */
        var composerRegion = -1, composerRatio = 0;
        for (var qc = 0; qc < piles.length; qc++) {
          if (!surfaceRoles[qc] || surfaceRoles[qc] !== "composer" || !acceptsSnow(qc)) continue;
          var cRatio = piles[qc].ledger().pile / Math.max(1e-9, piles[qc].capTotal());
          if (cRatio > composerRatio) { composerRatio = cRatio; composerRegion = qc; }
        }
        if (fullestRegion < 0 || (capsuleRegion < 0 && composerRegion < 0)) fullestRatio = totalCapacity > 0 ? totalPile / totalCapacity : 0;
        /* R2-P2E fairness: after a capsule has been serviced, the next scheduled pass must go to
         * the fullest non-capsule surface so Ground/Composer can never be starved by a capsule
         * that refills quickly. */
        if (lastPlowWasCapsule && isCapsuleRegion(fullestRegion)) {
          var bestNonCap = -1, bestNonCapRatio = -1;
          for (var qn = 0; qn < piles.length; qn++) {
            if (isCapsuleRegion(qn) || !acceptsSnow(qn)) continue;
            var capN = piles[qn].capTotal();
            if (capN <= 0) continue;
            var ratioN = piles[qn].ledger().pile / capN;
            if (ratioN > bestNonCapRatio) { bestNonCapRatio = ratioN; bestNonCap = qn; }
          }
          if (bestNonCap >= 0) { fullestRegion = bestNonCap; fullestRatio = bestNonCapRatio; }
        }
        /* Ground wing threshold 0.60 + post-run cooldown: at 0.35 the wings refilled almost
         * immediately and the hero plow ran back-to-back, permanently starving the Composer. */
        if (groundRegion >= 0 && groundRatio >= 0.60 && !lastPlowWasGround && plowClock >= 240) { fullestRegion = groundRegion; fullestRatio = groundRatio; }
        /* Composer gate runs last so Ground fairness cannot stomp it: a full Composer (presents
         * piled over the whole input ledge) must be cleared regardless of Ground's wing ratio. */
        if (composerRegion >= 0 && composerRatio >= 0.65) { fullestRegion = composerRegion; fullestRatio = composerRatio; }
        if (fullestRegion < 0) { for (var q2 = 0; q2 < ranges.length; q2++) if (ranges[q2].x1 > ranges[q2].x0) { fullestRegion = q2; break; } }
        occupancyDirty = false;
      }
      if (fullestRegion >= 0 && policy.gates.autoPlow && (fullestRatio >= 0.8 || plowClock >= plowConfig.intervalMin * 60 / stepSize)) requestPlow("auto", fullestRegion);
      lastPlowWasCapsule = plow && isCapsuleRegion(plow.region);
      lastPlowWasGround = plow && surfaceRoles[plow.region] === "ground";
    }
    if (plow) {
      /* ── SnowFX 5.0（goal 九）铲雪车真实作业状态机 ──
       * 质量流（goal 9.6）：extract 的雪进 bladeLoad（账本 active 桶）；卸载时车前回铺（active→pile）、
       * 倾出面外（active→retired）、残余记 cleared（active→cleared，真离场量）——cleared 统计与物理
       * 质量语义分离，四条非正常退出路径（cancel/几何换代/preRoll/reset）各自结算闭合。
       * 铲斗已抬（bladeLift>0）或未入作业态（lowering 前）不清雪；倒车不重复清雪。 */
      plow.vmT += stepSize;
      /* SnowFX 5.0 · MPM patch：作业态每 4 步问一次激活；每步推进（车后质量转交 bladeLoad）。 */
      patchTick++;
      if (patchTick % 4 === 0) patchMgr.maybeActivate(plow);
      patchView = patchMgr.step(stepSize, plow);
      var plowGain = 0;   /* 本物理步经 MPM patch 转交铲斗的质量（连续载重），切雪阻力按它计 */
      if (patchView && patchView.drained) {
        if (plow) plow.bladeLoad = (plow.bladeLoad || 0) + patchView.toBlade;
        else retire(patchView.toBlade, "patch-toBlade-plow-gone");   /* 车已不在（几何换代），刀后质量按离场结算 */
        if (patchView.lost) retire(patchView.lost, "patch-lost");   /* 回铺被拒收的越界质量 */
      } else if (patchView && patchView.toBlade > 0 && plow) {
        /* SnowFX 5.2 连续载重：车后材料点的质量每物理步转交铲斗（active→active），不再等排水一次性结算。 */
        plow.bladeLoad = (plow.bladeLoad || 0) + patchView.toBlade;
        plowGain = patchView.toBlade;
      }
      var pScale = plow.scale;
      var cruise = plow.baseSpeed * Math.max(0.45, plow.speed);
      /* 负载感的展示参考量（goal 9.3 负载倍率的归一分母）：非硬容量——bladeLoad 只增不减直到卸载。 */
      var bladeCap = PLOW_BLADE_CAP_PER_SCALE * pScale;
      var load = Math.min(1, (plow.bladeLoad || 0) / (bladeCap * 4));
      /* 负载下蹲（渲染：车身随斗载压低）。SnowFX 5.2 R2：改二阶欠阻尼（30 的 squatStep，状态挂在铲车对象上）——
       * 负载阶跃时下沉、释放时短暂克制的回弹（过冲 ≤12%），渲染侧 clamp 到 [0,1]，不再大幅弹跳。 */
      plow.squat = plowDynamics.squatStep(plow, load, stepSize);
      var loadFactor = 1 - 0.60 * load * load;   /* 空载 1.0／重载 0.40 的平滑版（goal 9.3） */
      var remaining = (plow.end - plow.x) * plow.dir;
      var safeV = Math.sqrt(2 * PLOW_DECEL * Math.max(0, remaining));
      var targetV = 0;
      if (plow.vm === "entering") {
        targetV = cruise * 0.55;
        if (plow.vmT >= 0.25) { plow.vm = "lowering"; plow.vmT = 0; }
      } else if (plow.vm === "lowering") {
        targetV = cruise * 0.55;
        plow.bladeLift = Math.max(0, 1 - plow.vmT / PLOW_LOWER_T);
        if (plow.vmT >= PLOW_LOWER_T) { plow.vm = "accel"; plow.vmT = 0; }
      } else if (plow.vm === "accel" || plow.vm === "plowing" || plow.vm === "heavy") {
        /* targetV 带方向（cruise 与 vx 同号），safeV 是速率——比较与钳制都在速率域做，
         * 否则 dir=−1 路线（targetV<0）的制动分支永远不触发。 */
        var cruiseRate = Math.abs(cruise);
        var targetRate = cruiseRate * loadFactor;
        if (safeV < targetRate) targetRate = safeV;   /* 提前制动（goal 9.7：safeVelocity=√(2·a·剩余)） */
        targetV = (cruise >= 0 ? 1 : -1) * targetRate;
        if (remaining <= 1 && Math.abs(plow.vx) < cruiseRate * 0.15) {
          plow.vm = "unloading"; plow.vmT = 0; plow.vx = 0; targetV = 0;
        } else {
          if (plow.vm === "accel" && Math.abs(plow.vx) >= targetRate * 0.98) plow.vm = "plowing";
          if (plow.vm === "plowing" && load > 0.82) plow.vm = "heavy";
          else if (plow.vm === "heavy" && load < 0.6) plow.vm = "plowing";
        }
      } else if (plow.vm === "unloading") {
        plow.bladeLift = 0.25 + 0.35 * Math.min(1, plow.vmT / PLOW_UNLOAD_T);   /* 卸雪微抬前倾 */
        /* 卸雪（goal 9.7 三类终点）：Ground 长面把斗里的雪倒到同侧雪丘的坡脚（SnowFX 5.2：丘靠卸雪长高，
         * receiveDump 先抬容量再落地；无丘时倒在终点外）；Composer/Capsule 短面把雪倾出承载面外
         * （active→retired 真离场＝「边缘自然滚落」）。接不住的由 deposit 内部进 capLoss。
         * SnowFX 5.2 线性排空：按卸雪开始时的斗载均摊到整个卸雪时段、到点即空——旧版指数排空，到点还剩
         * 29% 记进 cleared（雪凭空离场，单次循环守恒差三成）。 */
        /* SnowFX 5.2 R2（30-plow-dynamics）：排空曲线前重后轻 C(t)＝1−(1−t)²（旧版线性）；落点每趟按 tripId 派生——
         * 有同侧丘时雪块向丘的上坡／坡中／坡脚三段分布并带抖动（每趟形态不同、同种子可复现），无丘时沿终点外一条带。
         * 质量账本不变：portion 仍经 receiveDump／deposit 落地，面外仍记 retired，最后一步补齐余量。 */
        if (!(plow.unloadTotal > 0)) {
          plow.unloadTotal = plow.bladeLoad || 0;
          var uLane0 = plow.routeClass === "ground" ? duneLanes[plow.region] : null;
          var uFoot0 = uLane0 ? (plow.dir > 0 ? uLane0.innerR : uLane0.innerL) : null;
          plowDynamics.dumpBegin(plow.tripId, plow.unloadTotal, plow.dir, uFoot0 !== null && uFoot0 !== undefined);
        }
        var uT = Math.min(1, plow.vmT / PLOW_UNLOAD_T), uLast = plow.vmT + stepSize >= PLOW_UNLOAD_T;
        var portion = plowDynamics.dumpPortion(uLast ? 1 : uT, stepSize);
        if (portion > (plow.bladeLoad || 0)) portion = plow.bladeLoad;   /* 双保险：不超斗载 */
        if (portion > 1e-9 && plow.bladeLoad > 0) {
          var uLane = plow.routeClass === "ground" ? duneLanes[plow.region] : null;
          var uFoot = uLane ? (plow.dir > 0 ? uLane.innerR : uLane.innerL) : null;
          /* 落点（SnowFX 5.2 R2）：有同侧丘→从丘脚往丘里的一段（每趟三段分布＋抖动）；
           * 非地面悬空面从铲尖起算直接倾出边缘外（防止停点内收后前 0.35s 把雪倒回卡片左缘）；地面无丘→终点外一条带。 */
          var uTgt = plowDynamics.dumpTarget(uT);
          var uRaw = uFoot !== null && uFoot !== undefined ? (uFoot + plow.dir * uTgt.offset)
            : (plow.routeClass !== "ground"
              ? plow.end + plow.dir * (Math.abs(plow.frontOffset) + 4 + uTgt.offset)
              : plow.end + plow.dir * uTgt.offset);
          var offSurface = plow.routeClass !== "ground" &&
            (uRaw < ranges[plow.region].x0 + 4 || uRaw > ranges[plow.region].x1 - 4);
          if (offSurface) {
            retire(portion, "plow-dump-off-surface");
            plow.bladeLoad = Math.max(0, plow.bladeLoad - portion);
            occupancyDirty = true;
            if (plow.vmT < PLOW_UNLOAD_T * 0.85) {
              var exitEdge = plow.dir > 0 ? ranges[plow.region].x1 : ranges[plow.region].x0;
              var ef = piles[plow.region].floorAt(exitEdge);
              var burstN = plow.vmT < PLOW_UNLOAD_T * 0.55 ? 2 : 1;
              for (var bci = 0; bci < burstN; bci++) {
                pushClump(exitEdge + plow.dir * rand(1, 10) * pScale, ef - rand(2, 12) * pScale, plow.dir * rand(28, 105) * pScale, rand(-55, 25) * pScale);
              }
            }
            plow.waveMass = (plow.waveMass || 0) * Math.max(0, 1 - stepSize * 4.2);
          } else {
            var uX = Math.max(ranges[plow.region].x0 + 4, Math.min(ranges[plow.region].x1 - 4, uRaw));   /* 两侧对称钳位（旧版右侧多钳 20px） */
            /* SnowFX 5.2 R2：卸雪接受量留给质量追踪（P1-05）——只在追踪开着时读（ledger 要扫全列）。 */
            var uLost0 = traceOn ? piles[plow.region].ledger().capLoss : 0;
            if (plow.routeClass === "ground") piles[plow.region].receiveDump(uX, portion);
            else piles[plow.region].deposit(uX, portion, false);
            if (traceOn) trace("bladeLoad", "pile:" + plow.region, portion, portion - (piles[plow.region].ledger().capLoss - uLost0), 0, 0, 0, "plow-unload");
            plow.bladeLoad = Math.max(0, plow.bladeLoad - portion);
            occupancyDirty = true;
            /* SnowFX 5.2 R2：新雪盖住车辙；落块数随卸雪进程递减（前多后少），每块沿本趟散布带落——质量在上面已经落地，这只是可见的落雪块。 */
            plowDynamics.rutCover(plow.region, uX, portion, 24);
            var uChunks = plow.vmT < PLOW_UNLOAD_T * 0.6 ? plowDynamics.dumpChunks(uT) : 0;
            if (uChunks > 0) {
              var uf = piles[plow.region].floorAt(uX);
              for (var uc = 0; uc < uChunks; uc++) pushClump(uX + rand(-1, 1) * uTgt.spread, uf - rand(2, 10) * pScale, plow.dir * rand(20, 80) * pScale, -rand(40, 130) * pScale);
            }
            /* 卸雪冲击：量大时可能让丘脚的陡坡失稳——前半段每步问一次雪崩模块（29），强度随本步占比，封顶 0.6。 */
            if (avalanche && plow.vmT < PLOW_UNLOAD_T * 0.5) avalanche.notify("plow-dump", plow.region, uX, Math.min(0.6, portion / Math.max(1, plow.unloadTotal / 10)));
          }
        }
        if (plow.vmT >= PLOW_UNLOAD_T) {
          /* 卸载收尾：排空曲线已在最后一步倒空斗载（这里再把浮点余尘清零，不记 cleared）。 */
          if (plow.rutOpen) { plowDynamics.rutEnd(plow.region, plow.x); plow.rutOpen = false; }
          plow.bladeLoad = 0;
          plow.vm = "lifting"; plow.vmT = 0;
        }
      } else if (plow.vm === "lifting") {
        targetV = 0;
        plow.bladeLift = Math.min(1, plow.vmT / PLOW_LIFT_T);
        if (plow.vmT >= PLOW_LIFT_T) {
          plow.vmT = 0;
          /* 先短促倒车离开刚卸的雪堆，只对「雪倒在面上」的地面长路线做（goal 9.7；禁穿透与生硬折返）；
           * 檐口／胶囊把雪倾出了边缘外，脚下没有雪堆，直接向前驶离（SnowFX 5.2：此前 800px 的檐口路线也要先倒
           * 半秒再折回，白费一趟一秒多）。 */
          plow.vm = (plow.routeClass === "ground" && Math.abs(plow.end - plow.start) >= PLOW_REVERSE_MIN_RUN * pScale) ? "reversing" : "exiting";
        }
      } else if (plow.vm === "reversing") {
        /* cruise 本身带行进方向符号（baseSpeed＝(end−start)/时长），倒车＝取反。旧式再乘一次 dir，
         * dir=−1 的路线（胶囊交替方向）算出来还是往前——那时「倒车」只在正向路线上成立。 */
        targetV = -cruise * 0.5;
        plow.bladeLift = 1;
        if (plow.vmT >= PLOW_REVERSE_T) { plow.vm = "exiting"; plow.vmT = 0; }
      } else if (plow.vm === "exiting") {
        /* SnowFX 5.2：先短促倒车（reversing）离开刚卸的雪堆，再抬着斗继续向前开出承载面——地面长车从丘脚
         * 翻过雪丘出画面（铲车画在雪面网格之下，被雪丘自然遮挡），短面（檐口／胶囊）的小车把雪倾出边缘后
         * 顺势开出去。车头朝向全程不变（goal 11.7/P1-02：倒车不掉头、镜像系数不跨零）。
         * 收场条件见下面的驶离判定：车身完全出承载面或被控件盖住，不再按固定距离／固定时长原地消失。 */
        targetV = PLOW_EXIT_RATE * cruise;
        plow.bladeLift = 1;
      }
      /* 速度积分＝受力模型（SnowFX 5.2）：加速度＝驱动力−切雪阻力（jerk 不单控——视觉级平滑已足够）。
       * 沿行进方向的速率 rate：低于目标速率踩油门 PLOW_ACCEL、高于则制动 PLOW_DECEL（目标速率里的 safeV＝√(2a·剩余)
       * 让车按制动距离提前减速，goal 9.7），不冲过目标；阻力与运动反向，来自上一步切进／转入铲斗的雪量，
       * 厚雪把车拖到平衡速度 240/(0.08×厚度)——40px 厚 ≈75px/s、24px ≈125px/s，薄雪无感；阻力随速度归零，
       * 车不会停在半路。旧版是「限幅逼近目标速度」，阻力叠上去成了恒定的速度差：24px 檐口雪里重载车
       * 46−88<0，直接趴窝（实测那趟多走 1.1 秒）。 */
      var fwdAxis = plow.dir, rateNow = plow.vx * fwdAxis, tRateNow = targetV * fwdAxis;
      var cuttingNow = plow.vm === "accel" || plow.vm === "plowing" || plow.vm === "heavy";
      var accelNow = tRateNow > rateNow ? PLOW_ACCEL : (tRateNow < rateNow ? -PLOW_DECEL : 0);
      if (cuttingNow && plow.drag > 0) accelNow -= rateNow > 0 ? plow.drag : (rateNow < 0 ? -plow.drag : 0);
      var nextRate = rateNow + accelNow * stepSize;
      if ((tRateNow > rateNow && nextRate > tRateNow) || (tRateNow < rateNow && nextRate < tRateNow)) nextRate = tRateNow;
      plow.vx = nextRate * fwdAxis;
      var nextX = plow.x + plow.vx * stepSize;
      if (plow.vm === "accel" || plow.vm === "plowing" || plow.vm === "heavy" || plow.vm === "entering" || plow.vm === "lowering") {
        plow.x = plow.dir > 0 ? Math.min(plow.end, nextX) : Math.max(plow.end, nextX);
      } else plow.x = nextX;   /* 倒车/驶离不钳边界 */
      /* 视觉朝向（goal 11.7，P1-02）：倒车／驶离保持车头朝向（真实铲车倒车不掉头，车轮反转即可）——
       * 渲染侧镜像系数不再跨零（旧版换向插值中段把整车水平压扁到 ≈5% 宽）。 */
      plow.faceDir = plow.dir;
      var previousX = plow.front;
      plow.front = plow.x + plow.dir * Math.abs(plow.frontOffset);
      /* accel 也切雪（blade 已放下）：否则 entering/lowering 段走过的雪面成为提取盲区。 */
      var canCut = (plow.vm === "accel" || plow.vm === "plowing" || plow.vm === "heavy") && plow.bladeLift < 0.05;
      /* SnowFX 5.2 R2（30）：车辙——铲刃开始切雪起记一段，随刃前进延长；抬斗／卸完／驶离时收口。 */
      if (canCut && !plow.rutOpen) { plowDynamics.rutBegin(plow.region, plow.front, plow.dir); plow.rutOpen = true; }
      if (canCut) plowDynamics.rutExtend(plow.region, plow.front);
      var removed = null;
      if (canCut && Math.abs(plow.front - previousX) > 0.01) {
        /* capsule 薄帽全清（规格「chip caps must end visually clean」）；ground/composer 留 10% 压实残底
         * （goal 9.6：残雪比例按承载面安全高度调整）。 */
        var sweptLo = Math.min(previousX, plow.front), sweptHi = Math.max(previousX, plow.front);
        /* accel 首步把 swept 回拨到作业起点 cutFrom——entering/lowering 段走过的列不缺席。 */
        if (plow.cutFrom !== undefined) {
          sweptLo = Math.min(sweptLo, plow.cutFrom);
          sweptHi = Math.max(sweptHi, plow.cutFrom);
          plow.cutFrom = undefined;
        }
        removed = piles[plow.region].extract(sweptLo, sweptHi,
          plow.routeClass === "capsule" ? 1 : PLOW_RESIDUE, undefined, true);
        /* Living Snow World：雪丘是真实质量（heights），刀口过境经 extract 自然削进 bladeLoad——
         * 旧 v861-863 的 plowErodeBank「推平清零」随之退役（削落量不再凭空消失）。 */
      }
      /* 切雪阻力（下一步生效）：本步切入的质量＋patch 连续转交的质量，折成加速度，再按 0.25s 平滑——翻过斗顶的雪
       * 是一坨一坨转交的，瞬时值会从 0 跳到上千 px/s²，把车掐得一顿一顿（实测 34px 厚雪里 44→10px/s）。 */
      var dragNow = PLOW_DRAG * ((removed !== null && removed > 0 ? removed : 0) + plowGain) / stepSize;
      plow.drag += (dragNow - plow.drag) * Math.min(1, stepSize / 0.25);
      if (removed !== null) {
        var gathered = removed > 0 ? removed : 0;
        /* SnowFX 5.0：全部进 bladeLoad（pile→active 唯一记账）。真实铲车推着整条雪浪前进，
         * 不设硬容量——负载感（load/heavy 减速）按展示参考量标定。 */
        plow.bladeLoad = (plow.bladeLoad || 0) + gathered;
        if (traceOn) trace("pile:" + plow.region, "bladeLoad", gathered, gathered, 0, 0, 0, "plow-cut");
        /* SnowFX 5.2 R2（30）：重载（load>0.75）时少量积雪从铲斗侧面逃逸，落在铲刃侧后方（车辙两侧的雪堤）——
         * 账本闭合：gathered 已进 active（bladeLoad），漏出量当步从 bladeLoad 扣下、deposit 回这个面（active→pile）。 */
        var spillMass = plowDynamics.spill(load, gathered);
        if (spillMass > 0) {
          var spillX = Math.max(ranges[plow.region].x0 + 4, Math.min(ranges[plow.region].x1 - 4, plow.x - plow.dir * 26 * pScale));
          /* SnowFX 5.2 R2 复核：经 place（只收能收的、拒收不入 capLoss）——旧写法走 deposit：车道雪满（预滚后的厚雪）
           * 时漏出的雪被拒收，先记进本面 capLoss、再记 retired，一段质量双计（账本 −4 到 −17 个单位／趟）。 */
          var spillTaken = piles[plow.region].place(spillX, spillMass);
          plow.bladeLoad -= spillMass;
          /* 接不住的那点从斗载里出去、没落进雪面——按离场记（只记这一次，不吞账）。 */
          if (traceOn) trace("bladeLoad", "pile:" + plow.region, spillMass, spillTaken, 0, 0, spillMass - spillTaken, "plow-spill");
          if (spillMass - spillTaken > 0) retire(spillMass - spillTaken, "plow-spill-rejected");
          occupancyDirty = true;
        }
        /* Living Snow World（goal 11.3，P1-01）：雪浪去饱和——旧 min(32, load×0.45·pScale) 在
         * bladeLoad≈71/pScale 就封顶（负载再翻几十倍浪形不变）。改连续归一：负载比 λ=bladeLoad/
         * (cap×4) 经有界非线性映射，低负载到设计满载全程有可见增长、渐近封顶不硬截。 */
        plow.waveMass = 50 * (1 - Math.exp(-3 * (plow.bladeLoad || 0) / Math.max(1e-9, bladeCap * 4))) * pScale;
        if (gathered > 0) {
          occupancyDirty = true;
          var pFloor = piles[plow.region].floorAt(Math.max(ranges[plow.region].x0, Math.min(ranges[plow.region].x1, plow.front)));
          var sprayCount = Math.min(4, Math.max(1, Math.floor(gathered / 18)));
          /* 飞溅按行进方向镜像：铲刃在行进方向的前方（local -39 经镜像落在 center + 39·dir·scale），雪往前方上扬。 */
          for (var spk = 0; spk < sprayCount; spk++) pushClump(plow.front + rand(-4, 4) * plow.scale, pFloor - rand(2, 12) * plow.scale, plow.dir * rand(140, 320) * plow.scale, -rand(90, 220) * plow.scale);
        }
      } else plow.waveMass = (plow.waveMass || 0) * (1 - stepSize * 1.4);
      /* SnowFX 5.0（审查 M6）：扫实体与切雪同门——斗未放下（entering/lowering）或已抬起（reversing/exiting）
       * 不扫走雪球/雪人；下落中的雪人也不扫（loM/hiM 只该命中站稳的）。 */
      var canSweep = canCut;
      if (canSweep) for (var pb = balls.length - 1; pb >= 0; pb--) {
        var sweptBall = balls[pb];
        var loB = Math.min(previousX, plow.front), hiB = Math.max(previousX, plow.front);
        if (sweptBall.grounded && sweptBall.region === plow.region && sweptBall.x >= loB && sweptBall.x <= hiB) { clearMass(sweptBall.mass, "plow-sweep-ball"); balls.splice(pb, 1); }
      }
      if (canSweep) for (var pm = snowmen.length - 1; pm >= 0; pm--) {
        var sweptMan = snowmen[pm];
        var loM = Math.min(previousX, plow.front), hiM = Math.max(previousX, plow.front);
        if (!sweptMan.falling && sweptMan.region === plow.region && sweptMan.x >= loM && sweptMan.x <= hiM) { clearMass(sweptMan.mass, "plow-sweep-snowman"); snowmen.splice(pm, 1); }
      }
      /* 驶离判定（SnowFX 5.2）：车身完全离开承载面的可视跨度才算驶出（或被控件盖住）——旧版地面路线冲过
       * 终点 40px 就消失（可能还在画面里），其余路线倒车满 0.5s 原地消失。 */
      var exitSpan = piles[plow.region].span();
      var exitHalf = plow.routeClass === "ground"
        ? (plow.model.bodyHalf * pScale * 1.05 + 2)
        : (34 * pScale);
      var exitGone = plow.x + exitHalf < exitSpan.left || plow.x - exitHalf > exitSpan.right;
      if (plow.vm === "exiting" && (exitGone ||
          coveredAt(plow.region, plow.x, piles[plow.region].floorAt(plow.x)))) {
        /* 收尾（goal 11.8，P1-03）：正常作业＝车驶出／倒出画面后自然收场——旧版固定俯冲
         * （非地面 0.72s 二次弧）与原地淡出（地面 0.3s）退役。残影只留给「被实体控件提前
         * 盖住」的退场：用户已看不见它，快照过滤会让外层等待者误判「已结束」，不留隐形
         * 在场的车，0.25s 短淡出兜平滑。
         * 斗内残余（线性排空后只剩浮点余尘）记真清除——车把它带出了承载面。 */
        if (plow.rutOpen) { plowDynamics.rutEnd(plow.region, plow.x); plow.rutOpen = false; }
        clearMass(plow.bladeLoad || 0, "plow-exit-residue");
        plow.bladeLoad = 0;
        var exitY = piles[plow.region].floorAt(plow.front);
        if (coveredAt(plow.region, plow.x, piles[plow.region].floorAt(plow.x))) {
          plowExit = { region: plow.region, x: plow.x, y: exitY, dir: plow.faceDir, scale: plow.scale, style: plow.style, speed: plow.speed, routeClass: plow.routeClass, age: 0, life: 0.25 };
        } else plowExit = null;
        var chainedLeg = plow.chained === true;
        plow = null; plowClock = 0; cleanupGraceUntil = activeClock + 1.2;
        if (!preview && !chainedLeg) { cleansCompleted++; metric("cleansCompleted"); }
        /* 铲车链：还有排队的胶囊腿就接着开（起步失败=该腿雪已被清，继续跳下一条）。 */
        while (!plow && plowChain.length) {
          var nextLeg = plowChain.shift();
          if (ranges[nextLeg].x1 > ranges[nextLeg].x0) startPlowRoute(plowChainKind, nextLeg, true);
        }
      }
    }
    plowDynamics.rutStep(stepSize);   /* SnowFX 5.2 R2：车辙慢衰减（τ=150s，新雪与扰动才会明显减弱） */
    if (plowExit) {
      plowExit.age += stepSize;
      if (plowExit.age >= plowExit.life) plowExit = null;
    }
    if (sleighConfig.enabled && sleighConfig.autoRelease !== false && !sleigh && policy.gates.autoSleigh) {
      if (automatic && automatic.busy) sleighClock = 0;
      else {
        sleighClock++;
        if (sleighClock >= sleighConfig.intervalMin * 60 / stepSize) {
          var sr = -1;
          for (var si = 0; si < ranges.length; si++) if (ranges[si].x1 - ranges[si].x0 >= 40 && ranges[si].bottom - ranges[si].top >= 20) { sr = si; break; }
          if (sr >= 0) requestSleigh("auto", sr);
          sleighClock = 0;
        }
      }
    }
    if (sleigh && !plow && !treeDrop) {
      var sdir = sleigh.dir === -1 ? -1 : 1;
      var sspan = ranges[sleigh.region].x1 - ranges[sleigh.region].x0;
      /* SnowTale reindeerFlightDuration = 9.0s (ConfigAndStats.swift:64). */
      sleigh.x = sdir > 0 ? Math.min(sleigh.end, sleigh.x + sspan * stepSize / 9) : Math.max(sleigh.end, sleigh.x - sspan * stepSize / 9);
      sleigh.giftClock += stepSize;
      if (sleigh.santa) {
        sleigh.sparkleClock = (sleigh.sparkleClock || 0) + stepSize;
        if (sleigh.sparkleClock >= 0.09) {
          sleigh.sparkleClock = 0;
          pushSparkle(sleigh.x - sdir * rand(60, 88), sleigh.y + rand(-14, 18), -sdir * rand(40, 85), rand(-20, 24), rand(0, 1) < 0.5);
        }
      }
      var giftInterval = buddiesEnabled ? 0.28 : 2;
      var giftCap = buddiesEnabled ? 72 : 8;
      if (treeConfig.gifts && sleigh.dropThisFlight !== false && sleigh.giftClock >= giftInterval && gifts.length < giftCap) {
        sleigh.giftClock = 0;
        var dropCount = buddiesEnabled ? (rand(0, 1) < 0.5 ? 2 : 3) : 1, droppedAny = false;
        for (var gd = 0; gd < dropCount && gifts.length < giftCap; gd++) {
          /* Drop gifts around the sleigh's current position so they trail the whole flight
          (start edge -> middle -> far edge) instead of only at the exit. The allocator decides the
          exact resting slot (sparse on capsules, spaced on structural surfaces); no slot → delayed. */
          var laneR = ranges[sleigh.region];
          var sx = Math.max(laneR.x0 + 6, Math.min(laneR.x1 - 6, sleigh.x + rand(-46, 46)));
          /* 横向速度仍取一次随机数以保持物理随机流不变；落点横移改由 slotX 弹簧接管。 */
          var lateral = buddiesEnabled ? rand(-70, 70) : 0;
          var dropped = queueGift(sx, sleigh.y + rand(4, 12), { vy: buddiesEnabled ? rand(-80, -15) : 0, rotVel: buddiesEnabled ? rand(-3.4, 3.4) : 0,
            waveId: sleigh.waveId || 0, seed: Math.floor(visRand() * 1e9), sway: lateral }, sleigh.region);
          if (dropped) droppedAny = true;
        }
        if (buddiesEnabled && droppedAny) pushBurst(sleigh.x - sdir * 38, sleigh.y + 4, true, 4);
      }
      if ((sdir > 0 && sleigh.x >= sleigh.end) || (sdir < 0 && sleigh.x <= sleigh.end)) { sleigh = null; sleighClock = 0; }
    }
    /* In full SnowTale mode (buddiesEnabled), trees grow strictly from hung gifts
     * (3 per wave -> 9-gift overflow burst) instead of being reset by the legacy 15s timer. */
    /* 拖拽松手后的重力落下：积分到 targetBaseY 吸附（雪人式放树的落体感）。
     * SnowFX 5.2：脚下的雪面下降（铲车铲走、扫风、塌落）后树跟着落到新雪面——只降不升（雪涨高时树留在原地、被雪埋一点），
     * 走同一条重力落下。此前树只在种下时贴一次雪面，雪一少就悬在半空（丘区可达几十像素）。 */
    for (var tfi = 0; tfi < trees.length; tfi++) {
      var tft = trees[tfi];
      if (tft.targetBaseY === undefined) {
        if (piles[tft.region] && !(draggedTree && draggedTree.id === tft.id)) {
          /* 只在雪面降到了树脚以下才跟随（树本来就立在雪面上或被雪埋着时不动）；落到新雪面顶，不再额外加埋深——
           * 拖拽放下的树按「松手落在雪面顶」结算，既有契约钉着这个数。 */
          var tTopNow = piles[tft.region].topAt(tft.x);
          if (tTopNow !== null && tTopNow > tft.baseY + 0.75) {
            /* 小幅下降（沉实、融化）直接贴上去；雪被整块铲走／塌落时走重力落下并抖一下。 */
            if (tTopNow > tft.baseY + 4) { tft.targetBaseY = tTopNow; tft.fallV = 0; } else tft.baseY = tTopNow;
          }
        }
        continue;
      }
      tft.fallV += 2600 * stepSize;
      tft.baseY += tft.fallV * stepSize;
      if (tft.baseY >= tft.targetBaseY) {
        tft.baseY = tft.targetBaseY;
        tft.fallV = undefined; tft.targetBaseY = undefined;
        triggerTreeShake(tft, false);
      }
    }
    if (!buddiesEnabled && treeConfig.enabled && treeConfig.gifts) {
      trees.forEach(function (tree) {
        if (tree.growth < 3) {
          tree.clock += stepSize;
          if (tree.clock >= 15) { tree.clock -= 15; tree.growth++; }
        }
        if (tree.growth >= 3) requestTreeDrop(tree.id);
      });
    }
    if (treeDrop && !plow && !sleigh) {
      treeDrop.elapsed += stepSize;
      if (treeDrop.elapsed >= 2) {
        var dropping = trees.find(function (tree) { return tree.id === treeDrop.id; });
        if (dropping && treeConfig.gifts) {
          for (var g = 0; g < dropping.growth && gifts.length < 8; g++) {
            /* 掉落的礼物落在树两侧（先右后左、逐件外推），不压在树干上；随机流与原实现一一对应。 */
            var treeHalf = 24 * (dropping.scale || dropping.baseScale || 0.84);
            var giftX = dropping.x + (g % 2 ? 1 : -1) * (treeHalf + GIFT_HALF + 8 + Math.floor(g / 2) * 26);
            giftX = Math.max(ranges[dropping.region].x0 + 3, Math.min(ranges[dropping.region].x1 - 3, giftX));
            var gvx = rand(-45, 45), gvy = -rand(40, 90), grot = rand(-2.5, 2.5);
            queueGift(giftX, Math.max(0, dropping.baseY - 24), { vy: gvy, rotVel: grot, style: (nextGiftId + g) % 4, seed: Math.floor(visRand() * 1e9), sway: gvx }, dropping.region);
          }
          dropping.growth = 0; dropping.clock = 0;
          if (dropping.hungGifts) dropping.hungGifts = [];
          dropping.targetScale = dropping.baseScale || 0.84;
        }
        treeDrop = null;
      }
    }
    for (var gi = gifts.length - 1; gi >= 0; gi--) {
      var gift = gifts[gi];
      gift.age += stepSize;
      if (gift.carried) continue;   /* 手里拖着跟指针走 */
      var glane = ranges[gift.region];
      if (!gift.resting) {
        var grav = buddiesEnabled ? 306 : 180;
        gift.vy = Math.min(360, gift.vy + grav * stepSize);
        var windPush = automatic && buddiesEnabled ? automatic.wind * 28 * stepSize : 0;
        /* 有位的礼物（分配器给过 slotX）随风摆但被阻尼弹簧拉回落点；没位的旧礼物保持自由横移。 */
        if (gift.slotX !== undefined) {
          gift.vx += ((gift.slotX - gift.x) * 5 - gift.vx * 4) * stepSize + windPush;
          if (Math.abs(gift.vx) < 0.05 && Math.abs(gift.slotX - gift.x) < 0.05) gift.vx = 0;
        } else gift.vx = (gift.vx || 0) + windPush;
        /* Gifts can land on the side Ground wings too (user request): while airborne the gift
         * re-targets whichever surface actually sits below its current X, so presents dropped
         * beyond the Composer's span fall past it onto the bottom ledge. */
        var bestRegion = -1, bestFloor = Infinity;
        for (var gcand = 0; gcand < piles.length; gcand++) {
          if (!acceptsSnow(gcand)) continue;
          var cr = ranges[gcand];
          if (gift.x < cr.x0 + 4 || gift.x > cr.x1 - 4) continue;
          var cf = piles[gcand].topAt(gift.x);
          if (cf === null || cf < 3) continue;
          if (cf < bestFloor) { bestFloor = cf; bestRegion = gcand; }
        }
        /* 有位的礼物留在分配器给它的表面上（位是按该面预留的）；没位的旧礼物照旧改投。 */
        if (gift.slotX === undefined && gift.user !== true && bestRegion >= 0 && bestRegion !== gift.region) {
          var transferred = piles[gift.region].extract(gift.x, gift.x + 0.5, 0);
          gift.region = bestRegion;
        }
        /* Free lateral drift while airborne: clamping to the source lane made it impossible for
         * a gift to ever reach the side Ground wings (its X was pulled back every step). */
        gift.x += gift.vx * stepSize;
        gift.rot = (gift.rot || 0) + (gift.rotVel || 0) * stepSize;
      }
      var floor = piles[gift.region].topAt(gift.x);
      /* SnowTale Festive:1977-1982: a resting gift fades out 0.8s once restAge exceeds 36s
       * (total lifetime 36.8s). Flight time is not part of the 36s rest window. */
      if (gift.fading > 0) {
        gift.fading -= stepSize;
        if (gift.fading <= 0) { gifts.splice(gi, 1); continue; }
      } else if (gift.resting) {
        gift.restAge += stepSize;
        if (gift.restAge >= 36 && gift.user !== true) gift.fading = 0.8;   /* 用户拖放过的礼物不淡出 */
      }
      if (floor === null || floor < 3 || floor > height) { gifts.splice(gi, 1); continue; }
      if (!gift.resting) {
        gift.y += gift.vy * stepSize;
        if (gift.y >= floor - 3) {
          /* 落地吸附到预留位（弹簧已把它带到位旁 ≤ 一个风偏之内，看不出跳动）。 */
          if (gift.slotX !== undefined) { gift.x = gift.slotX; floor = piles[gift.region].topAt(gift.x); if (floor === null || floor < 3 || floor > height) { gifts.splice(gi, 1); continue; } }
          gift.y = floor - 3;
          if (buddiesEnabled && !gift.bounced && Math.abs(gift.vy) > 95) {
            gift.bounced = true; gift.vy = -Math.abs(gift.vy) * 0.28; gift.vx *= 0.45; gift.rotVel *= 0.25;
          } else {
            gift.vy = 0; gift.vx = 0; gift.rotVel = 0; gift.rot = 0; gift.resting = true;
            if (buddiesEnabled) for (var gc = 0; gc < 4; gc++) pushClump(gift.x + rand(-6, 6), floor - 2, rand(-50, 50), -rand(30, 80), rand(2, 3.5));
          }
        }
      } else { gift.y = floor - 3; }
    }
    /* 分配器对账（每 15 物理步，60Hz 下 0.25s）：删掉已消失的实体、跟上树成长/拖放后的占位；再试排队的礼物。 */
    /* 周期轮里补一次地面立件重放（真机复验 4.1：syncGroundDecor 原先只挂在 trees/sleigh 配置开关上，
     * 换代或超支驱逐后立件池永远不再重生）。顺序＝对账（树/礼物的占位与预算先就位）→ 篝火/路灯按
     * 优先级落位（放不下才走让位链）→ 礼物队列；立件不挤掉礼物落位。 */
    if (++decorClock >= 15) { decorClock = 0; reconcileDecor(); syncGroundDecor(); drainGiftQueue(); }
    for (var ri = 0; ri < piles.length; ri++) { piles[ri].relax(plow && plow.region === ri ? plow.front : undefined, patchMgr.wallAt(ri), avalanche.ranges(ri)); }
    /* SnowFX 5.2 R2：雪崩（29）与雪檐（28）在普通松弛之后推进；雪崩报出的接管区间留给下一步的 relax 跳过。 */
    stepR2Terrain(stepSize);
    stepVisualAndBuddies();
    for (var n = snowmen.length - 1; n >= 0; n--) {
      var man = snowmen[n];
      /* 拖放落下通道：重力积分到 target 吸附（完整保留，不走 shouldShatter 碎裂）； carried 跟指针 */
      if (man.dragFall) {
        man.dragFall.vy = Math.min(900, man.dragFall.vy + 900 * stepSize);
        man.bottomY += man.dragFall.vy * stepSize;
        if (man.bottomY >= man.dragFall.target) {
          man.bottomY = man.dragFall.target;
          man.dragFall = null;
          man.wobbleT = 0.45;
        }
        continue;
      }
      if (man.carried) continue;   /* 手里拖着的跟指针走 */
      var top = piles[man.region].topAt(man.x);
      var radii = man.masses.map(function (mass) { return Math.sqrt(mass / (Math.PI * 0.7)); });
      var foot = man.bottomY + radii[0];
      if (man.falling) {
        man.vy = Math.min(900, (man.vy || 0) + 900 * stepSize);
        man.bottomY += man.vy * stepSize;
        var landRegion = -1, landY = Infinity;
        for (var lr = 0; lr < piles.length; lr++) {
          if (!acceptsSnow(lr)) continue;
          var lrRange = ranges[lr];
          if (man.x < lrRange.x0 || man.x > lrRange.x1) continue;
          var ly = piles[lr].topAt(man.x);
          if (ly !== null && ly >= man.fallStartY - 1 && ly >= lrRange.top && ly <= lrRange.bottom && ly < landY) { landY = ly; landRegion = lr; }
        }
        if (landRegion >= 0 && man.bottomY + radii[0] >= landY) {
          man.region = landRegion; man.bottomY = landY - radii[0];
          man.falling = false; man.vy = 0;
          /* shouldShatter: Ground always shatters a landed stack; a window/composer keeps it. */
          var landRole2 = surfaceRoles[landRegion] || "ground";
          if (landRole2 === "ground") {
            if (!piles[landRegion].deposit(man.x, man.mass)) retire(man.mass, "snowman-fall-rejected");
            for (var pk2 = 0; pk2 < 24; pk2++) pushClump(man.x + rand(-18, 18), man.bottomY - rand(0, 36), rand(-160, 160), -rand(80, 240), rand(1.5, 3.5));
            occupancyDirty = true;
            snowmen.splice(n, 1);
            continue;
          }
          man.fallStartY = man.bottomY;
        } else if (man.bottomY > height + 40) { retire(man.mass, "snowman-fell-out"); snowmen.splice(n, 1); continue; }
        continue;
      }
      if (top === null || top > height || top - foot > radii[0] || top - 2 * (radii[0] + radii[1] + radii[2]) < 0) {
        /* The supporting surface moved away or sank: keep the stack intact and let it fall to a
         * lower surface instead of instantly converting it to snow. */
        man.falling = true; man.vy = 0; man.fallStartY = man.bottomY;
        if (top !== null && top <= height) man.bottomY = top - radii[0];
      } else man.bottomY = top - radii[0];
    }
  }
  function advance(dt) {
    if (!Number.isFinite(dt) || dt < 0) return false;
    accumulator = Math.min(0.067, accumulator + dt);
    var steps = 0;
    while (accumulator >= stepSize && steps < 4) { fixedStep(); accumulator -= stepSize; steps++; }
    if (steps === 4 && accumulator >= stepSize) accumulator = 0;
    return steps;
  }
  function park() { accumulator = 0; }
  /* 静态画面（减少动态效果／节能／预算受限）出首帧前的不记账预滚（SnowFX v2 · I03）：把 `seconds` 秒降雪一次
   * 算完，让冻住的那一帧就是成型雪景——雪面有积雪、雪花散布在整段落程——而不是面顶悬着一批刚出生的雪花。
   * 期间不记场景统计（落雪计数只算真实看过的雪）；收尾时清掉还在途的铲车／雪橇，不让它们冻在半路。
   * 返回实际推进的定步数。 */
  function preRoll(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return 0;
    var steps = Math.min(60 * 120, Math.round(seconds / stepSize)), mute = opts.onMetric, done = 0;
    opts.onMetric = null;
    try { for (; done < steps; done++) fixedStep(); } finally { opts.onMetric = mute; }
    accumulator = 0;
    /* SnowFX 5.0（审查 M4）：preRoll 期间自动铲车可能已激活 patch——不排空则 patch 永久 ACTIVE、
     * maybeActivate 从此恒 false（MPM 整场报废）；斗内质量入 retired（预滚不计统计、账本要闭合）。 */
    if (plow) { retire(plow.bladeLoad || 0, "reset-plow-load"); plow = null; plowExit = null; }
    /* forceDrain 的车前回写进雪面（preRoll 后雪景保留，记账走 pile 桶）、车后 toBlade 与回铺被拒的
     * lost 随预滚结束离场——retired 只拿这两项。审查 P0：totalMass 是 patch 全量 M（车前 A＋车后 B），
     * A 已由 forceDrain 回铺进 pile，再叠加进 retired 会把 A 双计（净多记恰好 M，err ≈ −M 永久存留）。 */
    var drainedPreRoll = patchMgr.forceDrain();
    retire(drainedPreRoll.toBlade + drainedPreRoll.lost, "preroll-drain");
    patchMgr.discard(); patchView = null;
    if (sleigh) sleigh = null;
    plowClock = 0; sleighClock = 0;
    return done;
  }
  /* ── SnowFX 5.2 R2 · 雪檐（28-cornice）与局部雪崩（29-avalanche）的接线 ──
   * 两个模块只经「雪堆适配层」（pile.view／takeMass／shiftMass／giveMass…）与下面这几个回调碰世界：
   *   spawnPowder   视觉雪粉（走既有雪块池，档位 ≥1 不出生，不带质量）；
   *   depositBelow  雪檐块体落地：从来源面的 x 处往下找第一个能承接雪的非檐口面（胶囊不算——接不住整块），落到它的雪面上；
   *   impact        落地冲击压实（脚印式，质量不变）；
   *   avalanche     雪檐落地后必要时触发二次小滑落。
   * 质量口径：雪檐上的质量从支撑列经 takeMass 转来（雪堆账本记 extracted），场景账本单列 cornice 桶；落地经
   * giveMass／depositBelow 回到雪面（雪堆账本记 spawned），接不住的按模块报出的 lost 事件记 retired——不凭空消失。 */
  var r2Ctx = null, r2Wind = { x: 0, y: 0 };
  /* SnowFX 5.2 R2 复核：ctx.piles 给的是雪堆适配对象本身（带 view／takeColumns／shiftMass／giveMass 的那个），不是 view() 的
   * 只读数据——28／29 先认 typeof pile.view === "function" 才动土。此前这里给成了数据视图，两片分片把每个面都当
   * 「没有活着的雪堆」跳过：雪檐永远不长、局部雪崩永远不启动（各自的单测喂的是真适配对象，所以一直是绿的）。 */
  function adapters() { return piles; }
  function depositBelow(region, x, mass) {
    if (!(mass > 0) || !Number.isFinite(mass) || !ranges[region] || !Number.isFinite(x)) return 0;
    var best = -1;
    for (var j = 0; j < piles.length; j++) {
      if (j === region || ledges[j] || isCapsuleRegion(j) || !acceptsSnow(j)) continue;
      var r = ranges[j];
      if (x < r.x0 + 4 || x > r.x1 - 4) continue;
      /* SnowFX 5.2 R2 复核：makeRanges 给的对象没有 baseY 键（只有 top／bottom／seedHeight），旧写法
       * ranges[region].baseY 是 undefined，undefined−1＝NaN，`r.top < NaN` 恒假——「必须在来源面之下」
       * 这道闸整个失效，多层布局里上方同 x 的地面也会成为承接面（檐口块体往「上」飞）。改用同一张
       * makeRanges 表里的 bottom（＝min(height, baseY)），语义与注释一致：目标面的顶线不得高于来源面的底线。 */
      if (r.top < ranges[region].bottom - 1) continue;   /* 必须在来源面之下（或齐平）：往「下」落 */
      if (best < 0 || r.top < ranges[best].top) best = j;   /* 几个都接得住时取最上面（离得最近）的那个 */
    }
    return best >= 0 ? piles[best].place(x, mass) : 0;   /* 拒收不入 capLoss：余量由雪檐模块报 lost → retired */
  }
  function impactAt(region, x, depth) {
    if (!piles[region] || !Number.isFinite(x)) return false;
    var d = Math.max(0, Math.min(1, depth || 0));
    /* SnowFX 5.2 R2 复核二：冲击压实的单列下陷上限 3–9px（随冲击强度）——旧写法按比例压实，雪檐块体落在一处就在 24px 宽的核里
     * 把丘肩压掉 50–60px（2026-12-25 预览实证：三块落地三道沟，正是「雪崩起始处一排尖齿」的来源）。 */
    return piles[region].stamp(x, 8 + 6 * d, Math.min(1, 0.3 + 0.7 * d), 3 + 6 * d);
  }
  function spawnPowder(x, y, vx, vy, n) {
    n = Math.max(0, Math.min(6, n | 0));
    for (var k = 0; k < n; k++) pushClump(x + (r2Random() * 8 - 4), y + (r2Random() * 4 - 3), vx * (0.6 + r2Random() * 0.7), vy * (0.6 + r2Random() * 0.7) - r2Random() * 30, 1.2 + r2Random() * 1.4, 0.35 + r2Random() * 0.45, 0.3);
  }
  function avalancheNotify(kind, region, x, strength) {
    if (avalanche && Number.isInteger(region) && ranges[region] && Number.isFinite(x)) avalanche.notify(kind, region, x, Math.max(0, Math.min(1, strength || 0)));
  }
  function corniceNotify(kind, region, x, strength) {
    if (cornice && Number.isInteger(region) && ranges[region] && Number.isFinite(x)) cornice.notify(kind, region, x, Math.max(0, Math.min(1, strength || 0)));
  }
  /* 每个固定物理步在普通松弛之后推进：雪崩先（它报出接管区间给下一步的 relax 跳过）、雪檐后。ctx 复用一个对象。 */
  function stepR2Terrain(dt) {
    if (!r2Ctx) r2Ctx = { time: 0, dt: 0, wind: r2Wind, tier: 0, piles: null, regions: null, spawnPowder: spawnPowder, depositBelow: depositBelow, impact: impactAt, avalanche: avalancheNotify };
    r2Ctx.time = activeClock; r2Ctx.dt = dt; r2Ctx.tier = renderTier; r2Ctx.piles = adapters(); r2Ctx.regions = ranges;
    r2Wind.x = windNow.x;
    avalanche.step(dt, r2Ctx);
    var evs = cornice.step(dt, r2Ctx), k, ev;
    if (evs && evs.length) {
      for (k = 0; k < evs.length; k++) {
        ev = evs[k];
        /* 接不住的雪檐质量（面上部落不下去、找不到承接面）：明确离场。落地事件（land）的质量已由模块经 giveMass／
         * depositBelow 记进雪堆账本，这里不再记；断裂后的二次小雪崩由模块经 ctx.avalanche 发（恰一次），这里不重复。 */
        if (ev.type === "lost" && ev.mass > 0) retire(ev.mass, "cornice-lost");
        else if (ev.type === "break") occupancyDirty = true;
      }
    }
  }
  /* 几何换代前把挂在雪檐上的质量落回雪面（同一面的锚点处——列下标作废，雪不丢）；面没了的、在途块体的余量记离场。
   * 被雪面拒收的部分已由 giveMass 记进该面的 capLoss，这里不重复记。 */
  function settleCornice(reason) {
    var list = cornice.list(), attempted = 0, k, c;
    for (k = 0; k < list.length; k++) {
      c = list[k];
      if (!(c.mass > 0) || !piles[c.region] || !ranges[c.region]) continue;
      attempted += c.mass;
      piles[c.region].giveMass(Math.max(ranges[c.region].x0 + 2, Math.min(ranges[c.region].x1 - 2, c.x)), c.mass);
    }
    var rest = cornice.totalMass() - attempted;
    if (rest > 1e-9) retire(rest, reason);
    cornice.reset();
  }
  function resetScene() {
    /* SnowFX 5.0（审查 B3）：input/retired/cleared 跨 resetScene 延续——在途质量必须入桶，账本才闭合。 */
    if (plow && plow.bladeLoad) retire(plow.bladeLoad, "reset-plow-load");
    /* SnowFX 5.2 R2：挂在雪檐上／在途块体里的质量一并入桶，雪崩与雪檐状态清空（雪面即将清零）。 */
    var corniceMass0 = cornice.totalMass();
    if (corniceMass0 > 0) retire(corniceMass0, "reset-cornice");
    cornice.reset(); avalanche.reset();
    retire(patchMgr.totalMass, "reset-patch");
    patchMgr.discard(); patchView = null; patchTick = 0;
    flakes.forEach(function (flake) { retire(flake.mass, "reset-flakes"); });
    balls.forEach(function (ball) { retire(ball.mass, "reset-balls"); });
    snowmen.forEach(function (man) { retire(man.mass, "reset-snowmen"); });
    piles.forEach(function (pile) {
      var bounds = pile.snapshot();
      retire(pile.extract(bounds.x0, bounds.x1, 1), "reset-piles");
    });
    flakes = []; balls = []; snowmen = []; meteors = []; gifts = []; eventQueue = []; giftQueue = [];
    clumps = []; glints = []; sparkles = []; bursts = []; prizes = []; auroras = []; flyingGifts = []; cannons = []; parachutes = []; draggedBuddy = null;
    trees.forEach(function (tree) { tree.growth = 0; tree.clock = 0; tree.hungGifts = []; tree.scale = tree.baseScale || 0.84; tree.targetScale = tree.baseScale || 0.84; });
    pendingStack = null; plow = null; plowChain = []; sleigh = null; treeDrop = null; draggedTree = null;
    plowClock = 0; sleighClock = 0; meteorClock = 0; emission = 0; accumulator = 0; activeClock = 0;
    nextLayer = 0; seeded = false; occupancyDirty = true; windNow.x = 0; windNow.t = 0;
    footprints = []; pulses = []; fogFlux.fill(0); cannonClock = 0; bodyTick = 0;   /* F3／F11／F12／F13 状态一并清零 */
    if (campfire) campfire.lit = false;   /* F15-a：篝火的点燃状态随 resetScene 复位（落位本身随 sleigh 配置保留） */
    /* Living Snow World：清场后按最近一次的丘规划重新赠种（雪丘随场景重开回来；input 记账、error 闭合；
     * duneSeeded 不清——后续 setGeometry 不会因此二次赠种）。 */
    for (var dr = 0; dr < dunePlanTargets.length; dr++) {
      if (!dunePlanTargets[dr] || !piles[dr]) continue;
      var duneMass = piles[dr].shapeDune(dunePlanTargets[dr], true);
      if (duneMass > 0) { feed(duneMass, "dune-reseed"); occupancyDirty = true; }
    }
    return true;
  }
  // The renderer borrows these buffers for one synchronous draw. Public snapshots stay independent.
  var drawPiles = null, drawGeometry = null, drawFlakes = [];
  /* F15-a：新装饰（冰棱／路灯／篝火）随借阅快照一起给两个绘制后端——它们是纯渲染数据，不进公共
   * snapshot() 的顶层键集（W1 契约钉死 30 键，theme-snowfx-41-phys 的「只增不改」断言）。
   * 路灯／篝火的 y 跟当前雪面（floorAt 现算）；被实体控件罩住的不出镜（与树同一口径）；
   * 冰棱由雪面派生：承载面消失／变窄／清雪时自动收回。 */
  function decorOut() {
    var lampsOut = [], i;
    for (i = 0; i < lamps.length; i++) {
      var lamp = lamps[i];
      if (lamp.region < 0 || lamp.region >= piles.length) continue;
      var lampY = piles[lamp.region].topAt(lamp.x);   /* SnowFX 5.2：灯座踩在雪面上（随雪面起伏） */
      if (coveredAt(lamp.region, lamp.x, lampY)) continue;
      lampsOut.push({ id: lamp.id, region: lamp.region, x: lamp.x, y: lampY });
    }
    var fire = null;
    if (campfire && campfire.region >= 0 && campfire.region < piles.length) {
      var fireY = piles[campfire.region].topAt(campfire.x);
      if (!coveredAt(campfire.region, campfire.x, fireY)) { campfire.y = fireY; fire = { id: campfire.id, region: campfire.region, x: campfire.x, y: fireY, lit: campfire.lit === true }; }
    }
    return { lamps: lampsOut, campfire: fire };
  }
  function drawSnapshot() {
    if (drawGeometry !== piles) {
      drawPiles = piles.map(function (pile) {
        var data = pile.snapshot(), n = data.heights.length;
        data.heights = new Float64Array(n); data.density = new Float64Array(n).fill(1); data.compaction = new Float64Array(n);
        /* SnowFX 5.2 R2：丘区标记改借阅（下一次 drawSnapshot 由 copyZone 填上）。 */
        data.duneZone = new Uint8Array(n);
        data.freshCut = new Float64Array(n);
        return data;
      });
      drawGeometry = piles;
    }
    for (var i = 0; i < piles.length; i++) { piles[i].copyHeights(drawPiles[i].heights); piles[i].copyBody(drawPiles[i].density, drawPiles[i].compaction); piles[i].copyZone(drawPiles[i].duneZone); piles[i].copyCut(drawPiles[i].freshCut); piles[i].copyCaps(drawPiles[i]); }
    for (var j = 0; j < flakes.length; j++) {
      var target = drawFlakes[j] || (drawFlakes[j] = {}), source = flakes[j];
      target.x = source.x; target.y = source.y; target.radius = source.radius; target.visualRadius = source.visualRadius;
      target.layer = source.layer; target.sparkle = source.sparkle; target.rotation = source.rotation; target.phase = source.phase;
      target.vKind = source.vKind; target.variant = source.variant; target.diameter = source.diameter;
      target.tumblePhase = source.tumblePhase; target.tumbleQ = source.tumbleQ; target.alphaBase = source.alphaBase;
    }
    drawFlakes.length = flakes.length;
    var out = snapshot(drawFlakes, drawPiles);
    var ground = decorOut();
    out.lamps = ground.lamps;
    out.campfire = ground.campfire;
    out.icicles = icicleList(drawPiles);
    /* SnowFX 5.2 R2：车辙借阅列表（30）——每帧把该面雪面采样挂到段上，绘制端（30 的两后端画法）据此贴着雪面画。 */
    var rutOut = plowDynamics.rutList();
    for (var rutI = 0; rutI < rutOut.length; rutI++) {
      var rutP = piles[rutOut[rutI].region];
      rutOut[rutI].topAt = rutP ? rutP.topAt : null;
      rutOut[rutI].baseY = rutP ? rutP.baseY : 0;
    }
    out.ruts = rutOut;
    /* SnowFX 5.2 R2：雪檐与雪崩的渲染列表（28／29 的复用对象，两条后端按它画）。 */
    out.cornices = cornice.list();
    out.avalanches = avalanche.list();
    /* SnowFX 5.0：MPM patch 材料点借阅视图（渲染借阅路径追加键——公共 snapshot 的顶层键集不动）。 */
    if (patchView && !patchView.drained) out.patch = patchView;
    return out;
  }
  /* ---- SnowFX 4.1 交互与只读接口（F11／F12／F13／F3）----
   * 都不消耗随机数、不进质量账本（stampFoot 除外——它是列内质量转移）；固定种子下不被既有调用路径触达。 */
  /* F11 脚印：把一次「踩踏」落到某个承载面上——snowBody 面上做余弦核压实（质量不变、密度↑高度↓），
   * 同时追加一条可渲染脚印记录（上限 64，环形覆盖；过期由雪体子步清理）。伙伴／雪人／角色走过、
   * 礼物落地凹陷都走这一个入口；边缘冰棱／水珠是渲染侧的事，物理只暴露 pile.snapshot().density。 */
  function stampFoot(region, x, radius, pressure, foot) {
    if (!Number.isInteger(region) || region < 0 || region >= piles.length || !ranges[region]) return false;
    if (![x, radius, pressure].every(Number.isFinite) || radius <= 0 || pressure <= 0) return false;
    var lane = ranges[region];
    var cx = Math.max(lane.x0, Math.min(lane.x1, x));
    piles[region].stamp(cx, Math.max(2, Math.min(120, radius)), Math.min(1, pressure), foot && Number.isFinite(foot.maxDrop) && foot.maxDrop > 0 ? foot.maxDrop : 0);
    if (!(piles[region].topAt(cx) > 0.5)) return false;   /* 审查 1 MINOR-4：裸地不留脚印条目（渲染侧同样以列内雪高 >0.5 为门槛） */
    if (footprints.length >= ZU_SNOW_FOOTPRINT_MAX) footprints.shift();
    /* foot＝显示元数据（1.3.2 后段）：dx／dy 左右脚交替偏移、rx／ry 印面尺寸——渲染按它画成「这只走兽的脚印」，
     * 不传时全 0，渲染退回固定小印（4.2×1.7 的旧形状语义）。 */
    footprints.push({ region: region, x: cx, t0: activeClock, life: ZU_SNOW_FOOTPRINT_LIFE,
      dx: foot && Number.isFinite(foot.dx) ? foot.dx : 0, dy: foot && Number.isFinite(foot.dy) ? foot.dy : 0,
      rx: foot && Number.isFinite(foot.rx) && foot.rx > 0 ? foot.rx : 0, ry: foot && Number.isFinite(foot.ry) && foot.ry > 0 ? foot.ry : 0 });
    return true;
  }
  /* F12 指针风脉冲：指针速度 → 局部高斯风。能量与寿命有界（速度钳 600、半径钳 160、寿命钳 0.9s）；
   * 靠近既有脉冲（0.75×半径内）时合并采样（位置与速度对半混、寿命重置），最多同时 4 个、超出丢最老。 */
  function pointerPulse(x, y, vx, vy) {
    if (![x, y, vx, vy].every(Number.isFinite)) return false;
    var speed = Math.hypot(vx, vy);
    if (!(speed > 1)) return false;   /* 亚像素抖动不成风 */
    var scale = speed > PULSE_SPEED_MAX ? PULSE_SPEED_MAX / speed : 1;
    vx *= scale; vy *= scale; speed *= scale;
    var radius = Math.max(60, Math.min(PULSE_RADIUS_MAX, 60 + speed * 0.35));
    var life = Math.max(0.45, Math.min(1.2, 0.45 + radius / 300));
    ledgePowder(x, y, vx, speed);
    for (var i = 0; i < pulses.length; i++) {
      var p = pulses[i];
      if (Math.hypot(p.x - x, p.y - y) <= p.radius * 0.75) {
        p.x = p.x * 0.5 + x * 0.5; p.y = p.y * 0.5 + y * 0.5;
        p.vx = p.vx * 0.5 + vx * 0.5; p.vy = p.vy * 0.5 + vy * 0.5;
        p.age = 0;
        return true;
      }
    }
    if (pulses.length >= PULSE_CAP) pulses.shift();
    pulses.push({ x: x, y: y, vx: vx, vy: vy, radius: radius, age: 0, life: life });
    return true;
  }
  /* 1.3.2 檐口扬雪：输入框是硬区——上面不画雪花、雪屑也滤掉，鼠标在框里扫时「无雪可吹」。指针落在某个面（输入框承载面／
   * 雪檐）上方或框内时，顺扫动方向从该面雪顶扬起 1–3 粒雪粉（池 64 之内；档位 ≥1 不出生）。 */
  function ledgePowder(x, y, vx, speed) {
    for (var i = 0; i < piles.length; i++) {
      var pl = piles[i], rg = ranges[i];
      if (!pl || !rg || x < rg.x0 || x > rg.x1) continue;
      var top = pl.floorAt(x);
      if (y < top - 60 || y > pl.baseY + 220) continue;
      var n = 1 + (speed > 250 ? 1 : 0) + (speed > 450 ? 1 : 0);
      /* 飘动范围（用户 2026-12-21：要越过状态胶囊的高度、整体 ×2）：初速向上 100–185px/s、弱重力（0.1×）、
       * 寿命 1.4–2.2s——最高点约 100–190px，横向前冲后缓停。pw 标记：绘制时不按硬区滤掉（小而淡、短命，可越过胶囊）。 */
      for (var k = 0; k < n; k++) {
        var pw = pushClump(x + rand(-10, 10), top - 2 - rand(0, 4), Math.max(-220, Math.min(220, vx * 0.6 + rand(-45, 45))), -(rand(100, 135) + speed * 0.05), rand(1.6, 3.2), rand(1.4, 2.2), 0.1);
        if (pw) pw.pw = 1;
      }
      return;
    }
  }
  /* F12 合成风 → SnowFX 5.0 双层风场：慢场（背景＋阵风包络＋空间行波＋湍流＋AI）在网格里
   * （≈15Hz 重建），快场（指针脉冲，寿命 ≤1.2s）在其上叠加实时高斯核——鼠标划过的即时响应
   * 不等网格重建拍。wind(x,y) 与雪花消费同一组合成（goal 架构红线：一个全局风场）。
   * wind() 不带参数仍返回全局基风标量（W1 契约不变）；wind(x, y) 形状同为 {x, t}。 */
  function windAt(x, y) {
    windField.sample(x, y, windTmp);
    var sum = windTmp.x;
    for (var i = 0; i < pulses.length; i++) {
      var p = pulses[i], fade = 1 - p.age / p.life;
      if (fade <= 0) continue;
      var dx = x - p.x, dy = (y - p.y) * 1.6;
      sum += p.vx * Math.exp(-(dx * dx + dy * dy) / (p.radius * p.radius)) * fade;
    }
    return sum;
  }
  /* F13 雪雾密度（只读，0..1）：局部落雪通量（32 桶、τ=2.2s 指数衰减）×风强耦合（0.55–1.0）。
   * 比 42-scene 的 gridAcc（绘制侧 3×3 可见权重、只有测试消费）更便宜——雾效／景深直接读这里。 */
  function fogDensity(x) {
    if (!Number.isFinite(x)) return 0;
    var u = Math.max(0, Math.min(0.999, x / Math.max(1, width))) * ZU_SNOW_FOG_BINS;
    var i0 = Math.floor(u), frac = u - i0, i1 = Math.min(ZU_SNOW_FOG_BINS - 1, i0 + 1);
    var flux = fogFlux[i0] * (1 - frac) + fogFlux[i1] * frac;
    var windBoost = 0.55 + 0.45 * Math.min(1, Math.abs(windNow.x) / 260);
    return Math.max(0, Math.min(1, flux * windBoost / ZU_SNOW_FOG_SCALE));
  }
  /* F3 菜单动作限频的只读视图：剩余冷却秒数；0＝可用，Infinity＝整体不可用（关／busy／preview）。
   * meteor：并发上限 1（in-flight 寿命 life+1.05s）＋自动节奏 20–36s；cannon：0.9s 冷却＋20 球池。 */
  function sceneActionLimits() {
    var meteorIn = 0;
    for (var i = 0; i < meteors.length; i++) meteorIn = Math.max(meteorIn, meteors[i].life + 1.05 - meteors[i].age);
    return {
      meteor: !meteorsEnabled || (automatic && automatic.busy) || preview ? Infinity : meteorIn,
      cannon: preview || !snowballsEnabled ? Infinity : cannonClock
    };
  }
  /* 出镜规则（§10.3）：控件背后的角色、卡片内部的球与礼物不画；用户手里拖着的、下落中的不在此列（四类实体同一口径，
   * 独立审查 r4-build 2.2／r3：以前只有伙伴整条豁免，雪人／树只豁免卡片内部，手里握着的球在快照副本上根本没有 held 字段）。
   * SnowFX 5.2：球改走 ballHidden（只看卡片内部，不看「控件背后」）——停在输入框下沿雪条上、球身压着卡片下沿的球照常出镜，
   * 抓取与出镜同一个判据；此前快照读的是球对象上不存在的 ball.radius，卡片内部这条对球也从未生效。 */
  function snapshot(renderFlakes, renderPiles) { return { flakes: renderFlakes || flakes.map(function (flake) { return Object.assign({}, flake); }), balls: balls.filter(function (ball) { return !ballHidden(ball); }).map(function (ball) {
    return { id: ball.id, region: ball.region, x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy, grounded: ball.grounded, supportId: ball.supportId,
      mass: ball.mass, radius: Math.sqrt(ball.mass / (Math.PI * 0.7)), rotation: ball.rotation || 0 };
  }),
    snowmen: snowmen.filter(function (man) { var foot = man.bottomY + Math.sqrt(man.masses[0] / (Math.PI * 0.7));   /* bottomY 是底球球心： lowest point 要加回半径 */
      return man.carried || man.dragFall || man.falling || (!coveredAt(man.region, man.x, foot) && !insideCard(man.region, man.x, foot)); }).map(function (man) { return { id: man.id, region: man.region, x: man.x, bottomY: man.bottomY, masses: man.masses.slice(), wobbleT: man.wobbleT || 0, user: man.user === true }; }),
    landedFlakes: landedFlakes, snowmenCreated: snowmenCreated, cleansCompleted: cleansCompleted,
    /* 站在输入卡片背后的角色（窗口地面被贴底的卡片压住）不出镜：它们其实在卡片背后。 */
    plow: plow && !coveredAt(plow.region, plow.x, piles[plow.region] ? piles[plow.region].floorAt(plow.x) : plow.x) ? Object.assign({}, plow) : null,
    plowExit: plowExit && !coveredAt(plowExit.region, plowExit.x, plowExit.y) ? Object.assign({}, plowExit) : null,
    meteors: meteors.map(function (meteor) { return { region: meteor.region, x: meteor.x, y: meteor.y, vx: meteor.vx, vy: meteor.vy, age: meteor.age }; }),
    trees: trees.filter(function (tree) { return (draggedTree && draggedTree.id === tree.id) || tree.targetBaseY !== undefined || (!coveredAt(tree.region, tree.x, tree.baseY) && !insideCard(tree.region, tree.x, tree.baseY)); }).map(function (tree) { return { id: tree.id, region: tree.region, x: tree.x, baseY: tree.baseY, growth: tree.growth,
      scale: tree.scale || tree.baseScale || 0.84, hungGifts: tree.hungGifts ? tree.hungGifts.slice() : [], shakeT: tree.shakeT || 0, phase: tree.phase || 0,
      removingT: tree.removingT !== undefined ? tree.removingT : null, user: tree.user === true }; }),
    gifts: gifts.filter(function (gift) { return gift.carried || (!coveredAt(gift.region, gift.x, gift.y) && !insideCard(gift.region, gift.x, gift.y)); }).map(function (gift) { return { id: gift.id, qid: gift.qid || 0, region: gift.region, x: gift.x, slotX: gift.slotX === undefined ? null : gift.slotX, y: gift.y, rot: gift.rot || 0, style: gift.style || 0,
      waveId: gift.waveId || 0, seed: gift.seed === undefined ? null : gift.seed, resting: gift.resting === true, fading: gift.fading > 0 ? gift.fading / 0.8 : 0,
      user: gift.user === true, carried: gift.carried === true }; }),
    giftQueue: { pending: giftQueue.length, qids: giftQueue.map(function (entry) { return entry.qid; }),
      attempts: giftQueue.map(function (entry) { return entry.attempts || 0; }), expired: giftQueueStats.expired, retried: giftQueueStats.retried, spawned: giftQueueStats.spawned, rejected: giftQueueStats.rejected, dropped: giftQueueStats.dropped },
    treeDrop: treeDrop ? Object.assign({}, treeDrop) : null, sleigh: sleigh ? Object.assign({}, sleigh) : null, queuedEvents: eventQueue.length,
    viewport: { width: width, height: height }, clock: activeClock,
    clumps: clumps.slice(), glints: glints.slice(), sparkles: sparkles.slice(), bursts: bursts.slice(), prizes: prizes.slice(), auroras: auroras.slice(), flyingGifts: flyingGifts.slice(),
    cannons: cannons.slice(), parachutes: parachutes.slice(),
    /* 梯子（§12）：两端坐标、长出来的比例（raise，收起时往回落）与状态，供两个后端绘制与测试断言。 */
    ladders: ladders.map(function (ld) { return { id: ld.id, region: ld.region, targetRegion: ld.targetRegion, toward: ld.toward, x0: ld.x0, y0: ld.y0, x1: ld.x1, y1: ld.y1, raise: ld.raise, state: ld.state }; }),
    /* F11 脚印（SnowFX 4.1）：{region, x, t0, life}，上限 64 环形覆盖；透明度＝1−(clock−t0)/life。
     * 顶层键集只增不改（footprints 排在 ladders 之后），snowBody=false 时不被任何既有路径写入、恒为空数组。 */
    footprints: footprints.map(function (fp) { return { region: fp.region, x: fp.x, t0: fp.t0, life: fp.life,
      dx: fp.dx || 0, dy: fp.dy || 0, rx: fp.rx || 0, ry: fp.ry || 0 }; }),
    buddies: buddies.filter(function (b) { return !b.transferHidden && (b.falling || !coveredAt(b.region, b.x, b.y)); }).map(function (b) { return { id: b.id, kind: b.kind, idx: b.idx, region: b.region, x: b.x, y: b.y, dir: b.dir,
      scale: b.scale || 1, surfaceRole: b.surfaceRole || "ground",
      hopY: b.hopY, tilt: b.tilt, pawSwing: b.pawSwing, scaleX: b.scaleX, scaleY: b.scaleY, wallSide: b.wallSide,
      hasParachute: b.hasParachute, parachuteSway: b.parachuteSway, spinT: b.spinT, spinDur: b.spinDur,
      climbing: b.ladderProgress >= 0, climbingToward: b.ladderToward || 0, walking: b.action === "stroll" || b.action === "toLadder", carriedGift: b.carriedGift }; }),
    /* F15-a 新装饰只走 drawSnapshot（渲染借阅路径）：公共 snapshot() 的顶层键集被 W1 契约钉死
     * （30 键，theme-snowfx-41-phys 的「只增不改」断言），渲染数据不进公共键集。 */
    piles: renderPiles || piles.map(function (pile) { return pile.snapshot(); }) }; }
  function ledger() {
    var pileMass = 0, capLoss = historicCapLoss, active = 0, ballMass = 0, snowmanMass = 0;
    flakes.forEach(function (flake) { active += flake.mass; });
    /* SnowFX 5.0：铲斗实持质量是在途雪（active 桶），卸载/取消时经 deposit/cleared 扣回闭环；
     * MPM patch 的材料点质量同属在途（排水时车前回铺/车后转 bladeLoad）。 */
    if (plow && plow.bladeLoad) active += plow.bladeLoad;
    if (patchMgr) active += patchMgr.totalMass;
    balls.forEach(function (ball) { ballMass += ball.mass; });
    snowmen.forEach(function (man) { snowmanMass += man.mass; });
    piles.forEach(function (pile) { var values = pile.ledger(); pileMass += values.pile; capLoss += values.capLoss; });
    /* SnowFX 5.2 R2：挂在雪檐上与在途块体里的质量单列一桶（从支撑列转来、还没落回雪面）。 */
    var corniceMass = cornice.totalMass();
    return { input: input, active: active, pile: pileMass, balls: ballMass, snowmen: snowmanMass, cornice: corniceMass, escaped: escaped, capLoss: capLoss, retireLoss: retired, cleared: cleared,
      error: input - active - pileMass - ballMass - snowmanMass - corniceMass - escaped - capLoss - retired - cleared };
  }
  return { spawn: spawn, seedStatic: seedStatic, createBall: createBall, launchSnowball: launchSnowball, cannonFire: cannonFire, rollSnow: rollSnow, sweepBall: sweepBall, moveBall: moveBall, releaseBall: releaseBall, throwBall: throwBall, stackBall: stackBall,
    /* Living Snow World（goal 7.4／8）：统一雪面采样（top＝动态雪面含雪丘、floor＝承载面、cap＝列剩余
     * 容量）——输入层命中、挖雪、验收共用同一坐标来源；digSnow／erodeSnow 是雪面直互动的物理入口。 */
    /* Living Snow World 调试面（goal 16）：由 42 在 __raxSnowDebug=true 时透出；这里只读、零副作用。 */
    /* SnowFX 5.2：GPU 链路诊断（低开销——热路径只做加法与固定容量环写入，这里只在读取时排序）。
     * 分级口径：已读取（Completed）／已选中（takes）／有效几何已提交（UniqueRendered）——同一份 GPU 结果重复绘制不重复计。 */
    /* SnowFX 5.2 R2（P1-05）：测试级质量追踪的三个入口（见 trace 头注释）。 */
    /* SnowFX 5.2 R2：雪崩／雪檐的触发入口（输入层的快扫、铲车卸雪、角色落地都走这里——只入队唤醒，搬不搬质量模块自己判）。 */
    avalancheNotify: avalancheNotify, corniceNotify: corniceNotify,
    massTrace: function (on) {
      if (on === undefined) return traceOn;
      traceOn = on === true; traceI = 0; traceN = 0; traceDropped = 0;
      return traceOn;
    },
    massTraceRows: function () {
      var out = [];
      if (!traceBuf) return out;
      var start = traceN < 1024 ? traceI - traceN : traceI, k;
      if (start < 0) start += 1024;
      for (k = 0; k < traceN; k++) out.push(traceOut(traceBuf[(start + k) % 1024]));
      return out;
    },
    /* 按原因汇总：每一类的次数、Σ请求、Σ接受、Σ溢出、Σ离场；另附当前账本，方便对照未解释误差。 */
    massTraceSummary: function () {
      var sum = {}, rows = this.massTraceRows(), r, key, cell, k;
      for (k = 0; k < rows.length; k++) {
        r = rows[k]; key = r.src.split(":")[0] + ">" + r.dst.split(":")[0] + "|" + r.reason;
        cell = sum[key] || (sum[key] = { n: 0, req: 0, ok: 0, over: 0, gone: 0 });
        cell.n++; cell.req += r.req; cell.ok += r.ok; cell.over += r.over; cell.gone += r.gone;
      }
      return { rows: rows.length, dropped: traceDropped, ledger: ledger(), buckets: sum };
    },
    gpuDiagnostics: function () {
      var gpu = opts.gpu || null, state = gpu ? gpu.state : null, gm = gpu && typeof gpu.stats === "function" ? gpu.stats() : null;
      var gd = patchMgr.gpuDiagnostics(), act = patchMgr.active, live = state === "probed" || state === "selftest" || state === "ready";
      return {
        gpuAvailable: !!gpu, adapterReady: state === "probing" || live, deviceReady: live, pipelineReady: state === "selftest" || state === "ready",
        selfTestPassed: state === "ready", gpuState: state, gpuError: gpu ? JSON.stringify(gpu.lastError || "") : null,
        requestedMode: gd.requestedMode, solverMode: gd.solverMode, mode: gd.mode, gpuPrimary: gd.gpuPrimary,
        activePatchCount: gd.activePatchCount, activePointCount: gd.activePointCount,
        mpmPatchId: act ? act.id : 0, checkpointAgeSteps: gd.checkpointAgeSteps,
        gpuDispatchCount: gm ? gm.gpuDispatchCount : 0, gpuPhysicsStepCount: gd.gpuPhysicsStepCount,
        gpuReadbackRequestedCount: gd.gpuReadbackRequestedCount, gpuReadbackSkippedCount: gd.gpuReadbackSkippedCount,
        gpuReadbackCompletedCount: gd.gpuReadbackCompletedCount, gpuReadbackRejectedCount: gd.gpuReadbackRejectedCount,
        gpuUniqueRenderedGenCount: gd.gpuUniqueRenderedGenCount, gpuVisiblePointCount: gd.gpuVisiblePointCount,
        gpuResultAgeSteps: gd.gpuResultAgeSteps, gpuResultAgeMs: gd.gpuResultAgeMs,
        gpuFallbackCount: (gm ? gm.gpuFallbackCount : 0) + gd.gpuFallbackCount, gpuFallbackReason: gd.gpuFallbackReason || (gm ? gm.gpuFallbackReason : null),
        gpuCheckpointImports: gd.gpuCheckpointImports, gpuCheckpointRejects: gd.gpuCheckpointRejects, gpuTakeovers: gd.gpuTakeovers,
        modeActivations: gd.modeActivations,
        /* SnowFX 5.2 R2：分级计数与收尾／AUTO 诊断透传（P1-01 几何提交与贡献帧、回报受理／拒收；P1-02 收尾精确／重放／缺口／
         * 等待／超时、重放接管；P1-04 AUTO 槽位与探测次数）。此前只停在补丁管理器那层，仿真这一层的诊断面读不到。 */
        gpuGeometrySubmissions: gd.gpuGeometrySubmissions, gpuContributingPointFrames: gd.gpuContributingPointFrames,
        gpuRenderAccepted: gd.gpuRenderAccepted, gpuRenderRejected: gd.gpuRenderRejected,
        finalizeExact: gd.finalizeExact, finalizeReplayed: gd.finalizeReplayed, finalizeGapSteps: gd.finalizeGapSteps,
        finalizeWaits: gd.finalizeWaits, finalizeTimeouts: gd.finalizeTimeouts, replayTakeovers: gd.replayTakeovers,
        auto: gd.auto, autoProbes: gd.autoProbes, patchSubsteps: gd.patchSubsteps,
        gpuReadbackLatencyP95: gd.gpuReadbackLatencyP95, cpuSolverTimeP95: gd.cpuSolverTimeP95, gpuSubmissionTimeP95: gd.gpuSubmissionTimeP95,
        allocatedBufferBytes: gm ? gm.allocatedBufferBytes : 0, activeBufferCount: gm ? gm.activeBufferCount : 0, activeRunnerCount: gm ? gm.activeRunnerCount : 0
      };
    },
    /* 运行时切换计算模式（调试／诊断入口；不占设置键、不持久化）：下一个激活的 patch 生效。 */
    setGpuMode: function (mode) { return patchMgr.setGpuMode(mode); },
    /* 几何保留的重挂换了 GPU 管理器（15-snow-pack 挂载时调）：模拟与补丁管理器一起改指新管理器，诊断面随之读新状态。 */
    setGpu: function (gpu) { opts.gpu = gpu || null; return patchMgr.setGpu(gpu); },
    debugStats: function () {
      var led = ledger(), gd = patchMgr.gpuDiagnostics(), act = patchMgr.active;
      var out = { physicsBackend: "heightfield+patch-mpm", computeBackend: gd.solverMode === "cpu" ? "cpu-mpm" : "gpu-mpm",
        /* 兼容旧键：消费次数现在只计「有效几何已提交」的唯一代际；延迟取 p95。 */
        gpuAvailable: !!(opts.gpu && opts.gpu.state === "ready"), gpuSelfTestPassed: !!(opts.gpu && opts.gpu.state === "ready"),
        gpuDispatchCount: gd.gpuPhysicsStepCount * 20,
        gpuResultConsumedCount: gd.gpuUniqueRenderedGenCount, gpuReadbackLatencyMs: Math.round(gd.gpuReadbackLatencyP95 * 100) / 100,
        mpmActive: !!act, mpmParticleCount: act ? act.points : 0, mpmPatchId: act ? act.id : 0,
        mpmMaterial: act ? act.material : null,   /* SnowFX 5.2：本补丁的材料（0 新雪／1 压实雪／2 湿雪／3 冰壳雪） */
        duneMassLeft: 0, duneMassRight: 0, bladeLoad: plow ? (plow.bladeLoad || 0) : 0,
        /* SnowFX 5.2：丘区车道的内缘（每个承载面一份；null＝该侧无丘）——铲车路线与卸雪落点的依据，诊断用。 */
        duneLane: duneLanes.map(function (lane) { return lane ? { innerL: lane.innerL === undefined ? null : lane.innerL, innerR: lane.innerR === undefined ? null : lane.innerR } : null; }),
        waveSaturationRatio: plow ? Math.min(1, (plow.bladeLoad || 0) / Math.max(1e-9, PLOW_BLADE_CAP_PER_SCALE * plow.scale * 4)) : 0,
        massError: led.error, fallbackReason: gd.gpuFallbackReason,
        gpuState: opts.gpu ? opts.gpu.state : null, gpuError: opts.gpu ? JSON.stringify(opts.gpu.lastError || "") : null,
        gpu: gd,   /* 上面已取过一次，不再重建一份诊断对象 */
        ledger: led };
      for (var dq = 0; dq < dunePlanSides.length; dq++) {
        if (!dunePlanSides[dq] || !piles[dq]) continue;
        if (dunePlanSides[dq].indexOf("left") >= 0) out.duneMassLeft += piles[dq].duneMass("left");
        if (dunePlanSides[dq].indexOf("right") >= 0) out.duneMassRight += piles[dq].duneMass("right");
      }
      return out;
    },
    surfaceSample: function (region, x) {
      if (!Number.isInteger(region) || region < 0 || region >= piles.length || !Number.isFinite(x)) return null;
      var top = piles[region].topAt(x);
      return top === null ? null : { top: top, floor: piles[region].floorAt(x), cap: piles[region].capAt(x) };
    },
    /* RaxBox 2.1 W2（IF-v1.1 §B／§C／§7）：联动消费侧的只读观测面——冰场相位、策略实到档与门控表、
     * 交接状态机、渲染快照最小出口（规范见 renderSnapshot 头注释）。测试与渲染层只读，不持内部引用。 */
    rinkPhase: function () { return rinkPhaseNow; },
    linkPolicy: function () { return { mode: policy.mode, reason: policy.reason, level: policy.level, target: policy.target,
      static: policy.static, gates: Object.assign({}, policy.gates) }; },
    /* W5-A04 真机回修：渲染层（13-engine-bridge／11-render）的 wants-frames 门注册口与挂载期惰性同步。
     * policy 状态原本只在 fixedStep 的 linkTick 刷新——门停了循环就再也读不到新档位（死锁）；挂载期
     * （GPU 接管完成的时刻）fixedStep 也未必跑过一拍。flushLinkPolicy 立即轮询一次总线（幂等：静态量
     * 直接赋值，level 阶梯仍受 activeClock≥settleAt 门限，getter 期最多推一级）再返回同 linkPolicy 形状。 */
    addStaticGate: function (fn) {
      if (typeof fn !== "function") return function () { };
      staticGates.push(fn);
      return function () { var gi = staticGates.indexOf(fn); if (gi >= 0) staticGates.splice(gi, 1); };
    },
    flushLinkPolicy: function () {
      if (linkBus) linkTick(linkBus.simState());
      return { mode: policy.mode, reason: policy.reason, level: policy.level, target: policy.target,
        static: policy.static, gates: Object.assign({}, policy.gates) };
    },
    linkTransfer: function () { return zuTransfer ? { token: zuTransfer.token, buddyId: zuTransfer.buddyId, state: zuTransfer.state } : { idle: true }; },
    renderSnapshot: function () { return renderSnapshot(); },
    /* W4：天气三键的直设入口（20-scene-host 走总线转发；这里供直载夹具与诊断）；weatherState／
     * buddyIntentStats 是只读观测面（测试与诊断用，不持内部引用）。 */
    setWeatherScene: function (scene) {
      if (!wxCtl) return false;
      var ok = wxCtl.setScene(scene);
      if (ok) wxSceneKey = scene;
      return ok;
    },
    setBuddyAutonomy: function (mode) { if (["legacy", "quiet", "natural", "active"].indexOf(mode) < 0) return false; buddyAutonomy = mode; return true; },
    setSnowDetail: function (level) { if (["legacy", "rich", "simple"].indexOf(level) < 0) return false; snowDetail = level; return true; },
    weatherState: function () {
      return { targets: Object.assign({}, wxTargets), controller: wxCtl ? wxCtl.state() : null,
        autonomy: buddyAutonomy, detail: snowDetail, sceneKey: wxSceneKey, summary: wxGate ? wxGate.peek() : null };
    },
    buddyIntentStats: function () { return bdEng ? bdEng.stats() : null; },
    createBall: createBall,   /* W4 测试／诊断入口：固定种子的物种动作链需要确定性的球（20 球池与账本同既有路径） */
    digSnow: digSnow, erodeSnow: erodeSnow, windScour: windScour, pokeSnow: pokeSnow,
    activeTime: function () { return activeClock; },
    /* F5／F12：wind() 返回全局基风 {x,t}；wind(x, y) 返回该点的合成风（基风＋指针脉冲高斯核），形状不变。 */
    wind: function (x, y) {
      if (arguments.length >= 2) return { x: windAt(x, y), t: windNow.t };
      return { x: windNow.x, t: windNow.t };
    },
    /* SnowFX 4.1 · F7–F10（AI 联动，schema 1.1.1 起默认开）：见 setAiEnabled。 */
    setAiEnabled: setAiEnabled, setAiState: setAiState, onSceneEvent: onSceneEvent, aiWeather: function () { return { level: aiLevel, phase: aiPhase, successAt: aiSuccessAt, errorAt: aiErrorAt }; },
    stampFoot: stampFoot, pointerPulse: pointerPulse, sceneActionLimits: sceneActionLimits, fogDensity: fogDensity,
    cannonRandom: function () { var v = random(); return v === null ? 0.5 : v; },
    cannonTarget: function (x) {
      var candidates = [];
      for (var t = 0; t < trees.length; t++) {
        var tree = trees[t], dx = Math.abs(tree.x - x);
        if (!tree.falling && !tree.removing && dx > 75 && dx < 560) candidates.push({ x: tree.x, y: tree.baseY - 34 });
      }
      for (var s = 0; s < snowmen.length; s++) {
        var man = snowmen[s], mdx = Math.abs(man.x - x);
        if (mdx > 75 && mdx < 560) candidates.push({ x: man.x, y: man.bottomY - 12 });
      }
      if (!candidates.length) return null;
      var pick = random();
      return candidates[pick === null ? 0 : Math.floor(pick * candidates.length) % candidates.length];
    },
    grabBuddy: grabBuddy, dragBuddy: dragBuddy, releaseBuddy: releaseBuddy, grabGiftAt: grabGiftAt, dragGift: dragGift, releaseGift: releaseGift, ballAt: ballAt, ballX: ballX, grabBallAt: grabBallAt, dragBall: dragBall, tapTree: tapTree, grabTreeAt: grabTreeAt, dragTree: dragTree, releaseTree: releaseTree, openGiftAt: openGiftAt, canTreeAcceptGift: canTreeAcceptGift, hangGiftOnTree: hangGiftOnTree,
    campfireAt: campfireAt,   /* F15-a：可点灭篝火的点击入口（按下链在「点树」之前调用） */
    setBuddyCounts: setBuddyCounts, triggerBlizzard: triggerBlizzard, setBlizzard: setBlizzard, setBell: setBell,
    spawnSnowmanNow: spawnSnowmanNow, addTree: addTree, clearTrees: clearTrees,
    requestSnowman: requestSnowman, combineSnowman: combineSnowman, clearSnowman: clearSnowman, grabSnowmanAt: grabSnowmanAt, dragSnowman: dragSnowman, releaseSnowman: releaseSnowman, setSnowmenEnabled: setSnowmenEnabled, setSnowballsEnabled: setSnowballsEnabled, setGeometry: setGeometry,
    configurePlow: configurePlow, requestPlow: requestPlow, cancelPlow: cancelPlow, configureTrees: configureTrees, requestTreeDrop: requestTreeDrop, collectGift: collectGift,
    hasGifts: function () { return gifts.length > 0; }, collectNearbyGifts: collectNearbyGifts,
    configureSleigh: configureSleigh, requestSleigh: requestSleigh, configureMeteors: configureMeteors, requestMeteor: requestMeteor,
    setAccumulationEnabled: setAccumulationEnabled, setQuietZones: setQuietZones, configure: configure, setQualityBudget: setQualityBudget, setRenderTier: setRenderTier, preRoll: preRoll, advance: advance, park: park, resetScene: resetScene, drawSnapshot: drawSnapshot,
    snapshot: function () { return snapshot(); }, ledger: ledger,
    decorStats: function () { return decor.stats(); }, decorItem: function (id) { return decor.get(id); }, setSurfaceAllowed: setSurfaceAllowed,
    setSnowToggles: setSnowToggles,   /* 3.0：设置变化时原位切换檐口／地面／墙角积雪开关 */
    /* SnowFX 5.2 R4.2：模拟当前是否就在这份几何上（与最近一次成功换代的签名逐字段相同）。给保留的模拟再挂载时省掉一次同几何迁移；
       老代码建的模拟没有这个方法，调用方回退到 setGeometry。 */
    hasGeometry: function (surfaces, viewport, nextSnowViewport) { return geometryKey !== null && zuSnowGeometryKey(surfaces, viewport, nextSnowViewport) === geometryKey; },
    /* 3.0 状态版本：这份模拟对象（高度场、伙伴、铲雪车、进度）的布局版本。运行时只迁移它认得的版本，
       以后改了状态布局就在这里升版并补迁移函数。
       SnowFX 5.2 R2：升到 2——模拟里新增了雪檐／雪崩／卸雪整形／车辙模块与账本的 cornice 桶。旧代码建的模拟对象是旧闭包，
       没有 R2 的接线，无法就地补挂（会把「新代码跑在旧模拟上」当成已生效）；1→2 不做迁移，按既有机制从零重建一次
       （升级后头一次挂载雪景重新长起，之后 R2 内部的热更新照常整只模拟保留：雪丘、压实、雪檐、角色、进度都在）。 */
    stateVersion: 2 };
}
