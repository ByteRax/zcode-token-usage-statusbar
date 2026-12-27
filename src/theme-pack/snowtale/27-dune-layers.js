/* ── SnowFX 5.2 R2 · 两侧雪丘的多层空间结构（27-dune-layers） ──
 * 背景层／前景层是从主体物理高度场**派生**的纯视觉几何：同一份真实地形与质量权威（主体层＝现有
 * 物理高度场，本分片对 physics 只读、不复制质量、不回写），按「面 id＋通道种子」确定性派生——
 * 同输入逐位相同，左右两个面各自独立派生（禁镜像、禁三条平行白线）。
 *   背景层 back：更远、更低（≤ k×窗口主高最大−抬升）、横向错位、宽核平滑；列容量 capProfile 钳制
 *               （尊重遮挡间隙）；主体宽削后随宽核有限同步下降。
 *   前景层 front：短波长（25–60px）的世界锚定雪包与雪脊，≤ min(14, main−1.5)；主体厚度 <2.5px
 *               归零——用户在主体挖坑后前景不得完整覆盖坑洞。
 * GPU 侧复用 41-scene-pile-mesh 的网格工厂（第 5 参 opts.layer／opts.profile：伪 pile 直接引用
 * 派生数组本体，零拷贝），沿用「预分配几何＋前缀上传＋拓扑复用＋GLSL 预编译＋Graphics 回退」；
 * Canvas2D 侧（47）取同一份派生数组——两条后端的层轮廓逐点相同。
 * 分片按文件名序拼进同一 IIFE 作用域：这里只在函数体内引用 39/41/46 的绑定（调用期已在场）。 */

/* 确定性哈希（与 10 的 zuSnowDuneSeed／zuSnowDuneRand 同款思路、本分片自有实现：不依赖物理分片）。 */
function raxSnowDuneSeedOf(str) {
  var s = String(str), h = 2166136261;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function raxSnowDuneRandOf(seed, n) {
  var t = (seed + Math.imul(n + 1, 0x9E3779B9)) >>> 0;
  t = (t + 0x6D2B79F5) >>> 0;
  var u = t;
  u = Math.imul(u ^ (u >>> 15), u | 1);
  u ^= u + Math.imul(u ^ (u >>> 7), u | 61);
  return ((u ^ (u >>> 14)) >>> 0) / 4294967296;
}
function raxSnowDuneSmooth(e0, e1, x) { var u = (x - e0) / (e1 - e0); u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * (3 - 2 * u); }
/* 粗晶格值噪声（世界 x 锚定；晶格索引带大偏移避免与其它通道的种子撞号）。 */
function raxSnowDuneLattice(seed, x, cell, ch) {
  var t = x / cell, i = Math.floor(t), f = t - i;
  f = f * f * (3 - 2 * f);
  var a = raxSnowDuneRandOf(seed, 4096 + ch + i * 2), b = raxSnowDuneRandOf(seed, 4097 + ch + i * 2);
  return a + (b - a) * f;
}
function raxSnowDuneSampleCol(arr, bw, x) {   /* 逐列数组的世界 x 线性插值 */
  var n = arr.length, t = x / bw - 0.5, i = Math.floor(t), f = t - i;
  if (t <= 0) return arr[0];
  if (i >= n - 1) return arr[n - 1];
  return arr[i] * (1 - f) + arr[i + 1] * f;
}
function raxSnowDuneBlur3(arr, passes) {   /* 原地 [1 2 1] 低通：让层轮廓比主体更平滑（远景大气感） */
  var n = arr.length, want = Math.max(1024, n);
  var tmp = raxSnowDuneBlur3._t && raxSnowDuneBlur3._t.length >= want ? raxSnowDuneBlur3._t : (raxSnowDuneBlur3._t = new Float64Array(want));
  for (var p = 0; p < passes; p++) {
    for (var i = 0; i < n; i++) {
      var a = arr[i > 0 ? i - 1 : 0], b = arr[i], c = arr[i < n - 1 ? i + 1 : n - 1];
      tmp[i] = a * 0.25 + b * 0.5 + c * 0.25;
    }
    for (var j = 0; j < n; j++) arr[j] = tmp[j];
  }
  return arr;
}

/* 派生核心：一次算出 back／front 两份逐列高度（含派生层的密度／压实材质场），按内容签名缓存。
 * 缓存键＝pile 对象（WeakMap）＋ heights 内容指纹：主体没变（42 的内容签名没判脏）时派生层零重算。
 * SnowFX 5.2 R2 复核：降雪中主体每帧都在变，派生实际是每帧路径——这里按线性复杂度写：
 *   · 只跟几何（x0／x1／列宽／面 id）有关的部分（前景雪包原始起伏场、横向错位／峰比／抬升）按几何签名
 *     另缓存，几何不变就不再算（旧写法每帧「列数 × 雪包数」次 exp＋哈希，Canvas2D 夹具单帧 14→25ms）；
 *   · 背景层的窗口最大值用分块前后缀最值、丘区包络用前缀和，都是 O(列数)；
 *   · 中间量用模块级复用缓冲，材质场是常量填充的共享数组；每次重算只新分配对外暴露的 back／front 两份结果。 */
var raxSnowDuneCache = typeof WeakMap === "function" ? new WeakMap() : null;
var raxSnowDuneStatic = typeof WeakMap === "function" ? new WeakMap() : null;
var RAX_SNOW_DUNE_MIN_INTERVAL = 0.1;   /* 主体连续变化时派生层的最小重建间隔（秒，场景钟） */
var RAX_SNOW_DUNE_SCRATCH = { n: 0, M: null, pre: null, suf: null, env: null, ps: null };
var RAX_SNOW_DUNE_MAT = { n: 0, densB: null, compB: null, densF: null, compF: null };
function raxSnowDuneScratch(n) {
  var s = RAX_SNOW_DUNE_SCRATCH;
  if (s.n < n) {
    var cap = Math.max(n, 1024);
    s.M = new Float64Array(cap); s.pre = new Float64Array(cap); s.suf = new Float64Array(cap);
    s.env = new Float64Array(cap); s.ps = new Float64Array(cap + 1);
    s.n = cap;
  }
  return s;
}
function raxSnowDuneMaterial(n) {
  var m = RAX_SNOW_DUNE_MAT;
  if (m.n < n) {
    var cap = Math.max(n, 1024);
    m.densB = new Float64Array(cap).fill(1.9); m.compB = new Float64Array(cap).fill(0.55);   /* 背景更压实（冷、低对比） */
    m.densF = new Float64Array(cap).fill(1.05); m.compF = new Float64Array(cap).fill(0.05);   /* 前景是松散新雪 */
    m.n = cap;
  }
  return m;
}
/* 窗口［i−half, i＋half］（边界钳到 0..n−1）内的最大值：整窗列按 w＝2·half＋1 分块，pre＝块首到本列、suf＝本列到块尾，
 * 宽恰为 w 的窗口落在同块（即整块）或相邻两块内 → max(suf[窗首], pre[窗尾])；两端不足 w 的截短窗口逐列扫（各 half 列）。
 * 与逐列扫窗逐位相同（max 无舍入）。 */
function raxSnowDuneWindowMax(h, n, half, M, pre, suf) {
  var w = 2 * half + 1, i, a, b, m, k;
  for (i = 0; i < n; i++) pre[i] = (i % w === 0 || h[i] > pre[i - 1]) ? h[i] : pre[i - 1];
  for (i = n - 1; i >= 0; i--) suf[i] = (i === n - 1 || (i + 1) % w === 0 || h[i] > suf[i + 1]) ? h[i] : suf[i + 1];
  for (i = 0; i < n; i++) {
    a = i - half; b = i + half;
    if (a >= 0 && b <= n - 1) M[i] = suf[a] > pre[b] ? suf[a] : pre[b];
    else { m = 0; for (k = a < 0 ? 0 : a; k <= (b > n - 1 ? n - 1 : b); k++) if (h[k] > m) m = h[k]; M[i] = m; }
  }
}
/* 几何静态部分：键＝列数｜列宽｜x0｜x1｜面 id。前景原始起伏场只跟世界 x 有关（雪包逐个沿 x 戳进 ±5σ 的列窗，
 * 尾量 ≤ 峰高·e^−12.5≈2e-5px；雪舌一笔；细晶格逐列），主体高度只在派生时经钳制进入。 */
function raxSnowDuneStaticOf(pile, n, bw, span) {
  var key = n + "|" + bw + "|" + pile.x0 + "|" + pile.x1 + "|" + String(pile.id || "");
  var st = raxSnowDuneStatic ? raxSnowDuneStatic.get(pile) : null;
  if (st && st.key === key) return st;
  var seedB = raxSnowDuneSeedOf(String(pile.id || "dune") + "|back");
  var offDir = raxSnowDuneRandOf(seedB, 1) < 0.5 ? -1 : 1;
  var off = offDir * (18 + raxSnowDuneRandOf(seedB, 2) * 26);   /* 峰位横向错开 ±18–44px：不与主体平行 */
  var kBack = RAX_SNOW_MAT.dune.k * (0.92 + 0.12 * raxSnowDuneRandOf(seedB, 3));   /* ≈0.64–0.72：峰更低 */
  var lift = RAX_SNOW_MAT.dune.lift * (0.8 + 0.5 * raxSnowDuneRandOf(seedB, 4));
  var seedF = raxSnowDuneSeedOf(String(pile.id || "dune") + "|front");
  var spacing = 34 + raxSnowDuneRandOf(seedF, 1) * 16;   /* 波长 34–50px（规范 25–60） */
  var bumpCount = Math.ceil(span / spacing) + 1;
  var frontRaw = new Float64Array(n), i, j;
  for (j = 0; j <= bumpCount; j++) {
    var cx = pile.x0 + j * spacing + (raxSnowDuneRandOf(seedF, 10 + j) * 2 - 1) * spacing * 0.35;
    var amp = 2.2 + raxSnowDuneRandOf(seedF, 40 + j) * 4.2;
    var wd = 9 + raxSnowDuneRandOf(seedF, 70 + j) * 8;
    var i0 = Math.floor((cx - 5 * wd) / bw), i1 = Math.ceil((cx + 5 * wd) / bw);   /* 列心 fx＝(i＋0.5)·bw 与 cx 同一坐标系 */
    if (i0 < 0) i0 = 0;
    if (i1 > n - 1) i1 = n - 1;
    for (i = i0; i <= i1; i++) { var d = ((i + 0.5) * bw - cx) / wd; frontRaw[i] += amp * Math.exp(-0.5 * d * d); }
  }
  /* 雪舌／小雪檐：一条更宽更矮的窄脊（位置与朝向随种子——左右各自独立，不镜像）。 */
  var tcx = pile.x0 + span * (0.25 + 0.5 * raxSnowDuneRandOf(seedF, 5));
  var tw = 24 + 16 * raxSnowDuneRandOf(seedF, 6), tamp = 2.2 + 2.2 * raxSnowDuneRandOf(seedF, 7);
  for (i = 0; i < n; i++) { var td = ((i + 0.5) * bw - tcx) / tw; frontRaw[i] += tamp * Math.exp(-0.5 * td * td); }
  for (i = 0; i < n; i++) { var fz = frontRaw[i] + (raxSnowDuneLattice(seedF, (i + 0.5) * bw, 9, 1) - 0.5) * 2.2; frontRaw[i] = fz < 0 ? 0 : fz; }   /* 松散新雪的细碎起伏；负值归零 */
  st = { key: key, seedB: seedB, off: off, kBack: kBack, lift: lift, frontRaw: frontRaw };
  if (raxSnowDuneStatic) raxSnowDuneStatic.set(pile, st);
  return st;
}
function raxSnowDuneDerived(pile) {
  /* 46 缺席（理论上只在被单独装载的夹具里发生）时直接不派生：没有共享常量就不该有半套口径。 */
  if (typeof RAX_SNOW_MAT !== "object" || !RAX_SNOW_MAT || !RAX_SNOW_MAT.dune) return null;
  if (!pile || pile.role !== "ground" || !pile.heights || !pile.heights.length || !(pile.binWidth > 0)) return null;
  var h = pile.heights, n = h.length, i;
  var sum = 0, mx = 0;
  for (i = 0; i < n; i++) { var v = h[i]; sum += v; if (v > mx) mx = v; }
  var dz = pile.duneZone && pile.duneZone.length === n ? pile.duneZone : null;
  var cap = pile.capProfile && pile.capProfile.length === n ? pile.capProfile : null;
  var sig = n + "|" + Math.round(sum * 100) + "|" + Math.round(mx * 100) + "|" + Math.round(pile.x0) + "," + Math.round(pile.x1) + "," +
    Math.round(pile.baseY) + "|" + (pile.maxDepth || 0) + "|" + String(pile.id || "");
  var step = Math.max(1, n >> 4);
  if (dz) for (i = 0; i < n; i += step) sig += "|" + dz[i];
  /* 列容量进签名：菜单／弹层开合改了遮挡间隙（capProfile 变、高度没变）时层轮廓要跟着让位——高度静止时也要重算。 */
  if (cap) for (i = 0; i < n; i += step) sig += "|" + Math.round(cap[i] * 10);
  var entry = raxSnowDuneCache ? raxSnowDuneCache.get(pile) : null;
  if (entry && entry.sig === sig) return entry;

  var bw = pile.binWidth, span = pile.x1 - pile.x0;
  var winBins = Math.max(2, Math.round((RAX_SNOW_MAT.dune.windowPx * 0.5) / bw));
  var st = raxSnowDuneStaticOf(pile, n, bw, span);
  var sc = raxSnowDuneScratch(n), M = sc.M, env = sc.env, ps = sc.ps;
  /* —— 背景层：窗口主高最大 M（±windowPx/2）→ 横向错位采样 ×k −抬升 → 宽核平滑 → 不变量钳回 —— */
  raxSnowDuneWindowMax(h, n, winBins, M, sc.pre, sc.suf);
  /* 丘区包络：固定像素宽（±30px）的盒平均——宽度以 px 计，Resize 换列宽后包络不漂移（前缀和，0/1 值累加无舍入）。 */
  var envBins = Math.max(2, Math.round(30 / bw));
  ps[0] = 0;
  for (i = 0; i < n; i++) ps[i + 1] = ps[i] + ((dz ? dz[i] === 1 : h[i] >= 3) ? 1 : 0);
  for (i = 0; i < n; i++) {
    var ea = i - envBins < 0 ? 0 : i - envBins, eb = i + envBins > n - 1 ? n - 1 : i + envBins;
    env[i] = (ps[eb + 1] - ps[ea]) / (eb - ea + 1);
  }
  var seedB = st.seedB, off = st.off, kBack = st.kBack, lift = st.lift;
  var back = new Float64Array(n);
  for (i = 0; i < n; i++) {
    var x = (i + 0.5) * bw;
    var t = (x - off) / bw - 0.5, ci = Math.floor(t), cf = t - ci, ms;   /* ＝raxSnowDuneSampleCol(M, bw, x−off)（M 是容量缓冲，手写带 n 的取列） */
    if (t <= 0) ms = M[0]; else if (ci >= n - 1) ms = M[n - 1]; else ms = M[ci] * (1 - cf) + M[ci + 1] * cf;
    var b = kBack * ms - lift;
    if (b < 0) b = 0;
    if (b > kBack * M[i]) b = kBack * M[i];                         /* 不变量：back ≤ k×本列窗口最大 */
    b *= raxSnowDuneSmooth(0.12, 0.65, env[i]);                     /* 只在有丘的地方出现 */
    b *= 0.88 + 0.24 * raxSnowDuneLattice(seedB, x, 90, 0);         /* 低频起伏：不是主体的等距拷贝 */
    back[i] = b < 0 ? 0 : b;
  }
  raxSnowDuneBlur3(back, 3);
  for (i = 0; i < n; i++) {
    var b2 = Math.min(back[i], kBack * M[i]);
    if (cap && b2 > cap[i] - 0.5) b2 = Math.max(0, cap[i] - 0.5);   /* 尊重列容量（遮挡间隙） */
    if (!(M[i] > 0.01)) b2 = 0;                                     /* 窗口内主体无雪 → 背景为 0 */
    back[i] = b2;
  }
  /* —— 前景层：静态原始起伏场逐列钳进 main−1.5／14／2.5 门 —— */
  var frontRaw = st.frontRaw, front = new Float64Array(n);
  var capF = RAX_SNOW_MAT.frontCap.maxPx, gapF = RAX_SNOW_MAT.frontCap.gap, minMain = RAX_SNOW_MAT.frontCap.minMain;
  for (i = 0; i < n; i++) {
    var f = frontRaw[i], mainH = h[i];
    if (f > capF) f = capF;
    if (f > mainH - gapF) f = Math.max(0, mainH - gapF);
    if (mainH < minMain) f = 0;                                     /* 主体薄雪／挖坑处前景归零 */
    if (cap && f > cap[i] - 0.5) f = Math.max(0, cap[i] - 0.5);
    front[i] = f;
  }
  /* 派生层的材质场：只进顶点属性，不是物理质量（常量填充，共享数组按列数取视图）。 */
  var mat = raxSnowDuneMaterial(n);
  entry = { sig: sig, back: back, front: front, densB: mat.densB.subarray(0, n), compB: mat.compB.subarray(0, n),
    densF: mat.densF.subarray(0, n), compF: mat.compF.subarray(0, n) };
  if (raxSnowDuneCache) raxSnowDuneCache.set(pile, entry);
  return entry;
}
/* 两条后端共用的派生入口：返回与主高度同长的 Float64Array（无丘内容时逐列为 0）。 */
function raxSnowDuneBackHeights(pile) { var d = raxSnowDuneDerived(pile); return d ? d.back : null; }
function raxSnowDuneFrontHeights(pile) { var d = raxSnowDuneDerived(pile); return d ? d.front : null; }

/* 伪 pile：把派生数组包装成 39 的 raxSnowBuildPileSegments／41 网格可直接消费的雪面视图。
 * heights 就是派生数组本体（零拷贝）；只在有丘内容（任一列 >0.02px）时返回非 null。 */
function raxSnowDunePseudo(pile, which) {
  var d = raxSnowDuneDerived(pile);
  if (!d) return null;
  var hs = which === "front" ? d.front : d.back, any = false, i;
  for (i = 0; i < hs.length; i++) if (hs[i] > 0.02) { any = true; break; }
  if (!any) return null;
  return {
    derived: d,   /* 派生条目本体：Canvas2D 侧按条目缓存分段（条目没换＝轮廓没变，不重建分段） */
    id: pile.id, epoch: pile.epoch, paneKey: pile.paneKey, role: pile.role, subtype: pile.subtype, layerKey: pile.layerKey,
    x0: pile.x0, x1: pile.x1, top: pile.top, baseY: pile.baseY, raised: pile.raised || null, radii: pile.radii,
    supportSpan: pile.supportSpan, occluders: pile.occluders, allowed: pile.allowed, maxDepth: pile.maxDepth,
    binWidth: pile.binWidth, binEdges: pile.binEdges, baseProfile: pile.baseProfile, capProfile: pile.capProfile,
    /* SnowFX 5.2 R3：显示封顶跟主体走（主体 displayCap ≥ 实际峰高）。此前恒 0 → 分段器按 maxDepth×1.6＋1 兜底（48 厚度时 77.8px），
     * 背景层＝k×窗口主高（130px 的丘 → ≈90px）被削成一条 77.8 的平顶，从主体外侧探出来就是一条尺子般的台地。 */
    displayCap: pile.displayCap || 0, bankFill: null, heights: hs,
    density: which === "front" ? d.densF : d.densB, compaction: which === "front" ? d.compF : d.compB,
    freshCut: null, duneZone: null
  };
}

/* ── GPU 侧：背景／前景各一个网格节点（41 工厂的 layer 模式），挂在 42 预埋的两个容器里。
 * 质量阶梯（0–3，与 42 的 applyTier 对齐）：level≥2 先关微晶闪光与远景层材质细节（uLayer.w 统一旗），
 * level≥3 层网格退成 Graphics 简单平涂（41 的既有回退画法）。 */
function raxSnowDuneLayersCreate(opts) {
  var Pixi = opts && opts.Pixi;
  if (!Pixi || typeof raxCreateSnowPileMesh !== "function") return null;
  var destroyed = false, simple = 0;
  /* SnowFX 5.2 R2 复核（性能对照）：派生层是慢变的纯视觉几何——主体连续变化时（降雪）原先每个场景帧都重建并重传两层
   * （实测每帧多 2 次上传、约 24KB，场景帧耗时 p50 0.4→0.6ms）。setTime 给了场景钟就在这里节流：主体连续脏时最多
   * 每 RAX_SNOW_DUNE_MIN_INTERVAL 秒重建一次，期间积下的脏面合并到下一次；外观／DPR／换画法／失效（几何换代）不受节流。
   * 没接场景钟的调用方（单测、旧夹具）行为不变。 */
  var curT = null, lastRebuildT = null, pendingDirty = undefined, forceNext = false, lastDpr = null, curAppearance = opts.appearance === "light" ? "light" : "dark";
  var back = raxCreateSnowPileMesh(Pixi, opts.backParent, opts.appearance, opts.gl, { layer: "back", profile: function (p) { return raxSnowDunePseudo(p, "back"); } });
  var front = raxCreateSnowPileMesh(Pixi, opts.frontParent, opts.appearance, opts.gl, { layer: "front", profile: function (p) { return raxSnowDunePseudo(p, "front"); } });
  function applyDetail() {
    var detail = simple >= 2 ? false : true;
    if (typeof back.setDetail === "function") back.setDetail(detail);
    if (typeof front.setDetail === "function") front.setDetail(detail);
  }
  applyDetail();
  function mergeDirty(a, b) {   /* undefined＝还没有积压（原样返回 b）；null＝全部脏（一旦出现就是 null）；数组＝逐面取或 */
    if (a === undefined) return b;
    if (b === undefined) return a;
    if (!a || !b) return null;
    var out = a.slice(), i;
    for (i = 0; i < b.length; i++) out[i] = out[i] || b[i] ? true : false;
    return out;
  }
  return {
    update: function (piles, appearance, dpr, dirty) {
      if (destroyed) return;
      var any = !dirty, i0;
      for (i0 = 0; !any && dirty && i0 < dirty.length; i0++) if (dirty[i0]) any = true;
      var forced = forceNext || (appearance && appearance !== curAppearance) || (lastDpr !== null && dpr !== lastDpr);
      /* 节流只限「连续脏」：上一次真重建还在间隔内、这一帧又有脏面 → 先积着；一帧性的脏（上一次重建早已过了间隔）照常立即重建。 */
      if (!forced && any && curT !== null && lastRebuildT !== null && curT - lastRebuildT < RAX_SNOW_DUNE_MIN_INTERVAL) {
        pendingDirty = mergeDirty(pendingDirty, dirty || null);
        return;
      }
      if (any) lastRebuildT = curT;
      forceNext = false; curAppearance = appearance && (appearance === "light" ? "light" : "dark") || curAppearance; lastDpr = dpr;
      var use = pendingDirty === undefined ? (dirty || null) : mergeDirty(pendingDirty, dirty || null);
      pendingDirty = undefined;
      back.update(piles, appearance, dpr, 0, use);
      front.update(piles, appearance, dpr, 0, use);
    },
    setSimple: function (level) {
      forceNext = true;   /* 换画法：下一帧必须重画 */
      simple = level | 0;
      back.setSimple(simple >= 3);
      front.setSimple(simple >= 3);
      applyDetail();
    },
    /* 每帧只写 uniform（uTime 相位＋uWind 横向风）：风纹慢移，静态层网格零上传。
     * 场景钟回拨（挂起恢复／重挂载）时节流间隔作废：curT<lastRebuildT 会让「不足 0.1s」的判断
     * 在整个回拨幅度内恒真，派生层在连续脏下冻住不放——回拨即重置，下一次 update 立即重建。 */
    setTime: function (t, windX) {
      if (Number.isFinite(t)) {
        if (lastRebuildT !== null && t < lastRebuildT) lastRebuildT = null;
        curT = t;
      }
      back.setTime(t, windX); front.setTime(t, windX);
    },
    invalidate: function () { forceNext = true; lastRebuildT = null; back.invalidate(); front.invalidate(); },
    stats: function () {
      var bs = back.stats(), fs = front.stats();
      return {
        mode: bs.mode, glsl: bs.glsl,
        uploads: bs.uploads + fs.uploads, uploadBytes: bs.uploadBytes + fs.uploadBytes,
        indexUploads: bs.indexUploads + fs.indexUploads, vertexUploads: bs.vertexUploads + fs.vertexUploads,
        vertices: bs.vertices + fs.vertices, triangles: bs.triangles + fs.triangles,
        backCount: bs.nodes, frontCount: fs.nodes,
        detail: simple >= 2 ? 0 : 1
      };
    },
    destroy: function () {
      if (destroyed) return;
      destroyed = true;
      back.destroy(); front.destroy();
    }
  };
}
