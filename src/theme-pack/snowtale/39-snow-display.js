/* SnowTale 显示几何与材质常量（SnowFX v2 · CP2b）——Canvas2D（11-render）与 GPU（41/42）共用：
 * 两条后端取同一条显示轮廓、同一组材质参数与同一份接触点清单。对物理 Float64Array 高度只读。 */

/* Living Snow World（SnowFX 5.1，goal 6.1）：主体以冷白／浅灰白／雾白为主——旧版 bot 的深蓝
 * (#A7BEDB) 铺满整个雪体下半段，在 100px 雪丘上读作「蓝色梯形平台」；新口径深蓝只留在局部
 * 低光（接触带／凹陷），由 41 片元的 ndl 调制把冷色洗染限制在背光处。 */
var RAX_SNOW_PILE_PALETTES = {
  /* SnowFX 5.2 R3 · 纯净新雪调色板（2026-12-27）：bot 从灰蓝 (#C2D2E5／#C9D8E9) 提到冰蓝 (#D0E1F4／#D1E1F3)、contact 提亮——
   * 旧 bot 配随机 AO 与 packDesat 在厚雪下半段读作灰色霉斑／水泥；四层色（顶部新雪／主体粉雪／内部压实／贴地接触）
   * 全部保持「冷白→冰蓝」的单一色相，饱和度不随深度上升。两条后端（41 GLSL、47 Canvas2D、41 Graphics 回退）同读。 */
  light: {
    top: [0.996, 0.999, 1.000],     /* #FEFFFF 顶部新雪 */
    mid: [0.902, 0.937, 0.984],     /* #E6EFFB 主体粉雪 */
    bot: [0.816, 0.882, 0.957],     /* #D0E1F4 内部压实雪（略偏冰蓝） */
    contact: [0.624, 0.725, 0.843], /* #9FB9D7 柔和接触冷影 */
    contactStrength: 0.48,
    grainStrength: 0.022
  },
  dark: {
    top: [0.988, 0.992, 1.000],     /* #FCFDFF 顶部新雪（清亮蓬松） */
    mid: [0.902, 0.937, 0.984],     /* #E6EFFB 主体粉雪（洁净冷白） */
    bot: [0.820, 0.882, 0.953],     /* #D1E1F3 内部压实雪（冰蓝通透） */
    contact: [0.686, 0.773, 0.875], /* #AFC5DF 柔和贴地冷影 */
    contactStrength: 0.30,
    grainStrength: 0.022
  }
};
/* Material look per theme (DESIGN): narrow bright top edge (px, strength), thin-snow alpha floor and
 * an overall glow scale — dark UI glows less, light UI keeps full brightness. */
var RAX_SNOW_MESH_LOOK = {
  dark: { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 },
  light: { edgePx: 1.1, edgeStrength: 0.35, thinAlpha: 0.5, glow: 1.0 }
};

/* ── SnowFX 5.2 R4 · 两条后端共用的材质数学（纯函数）与 Canvas2D 的分带画法 ──
 * 为什么在 39：Canvas2D 的坡向明暗与深度色带要和 41 的 GLSL 走同一条曲线。46 是材质常量的单一来源，但只装 11 的旧夹具不一定装 46，
 * 而 11 画雪必装 39——三个函数都把材质表当入参（46 在场传 46，否则传 41 的回退表），缺键取 GLSL 模板里的兜底字面量
 * （与 46 逐项相同，由 theme-snowfx-52r4-material-parity 对账）。
 *   raxSnowFormLight(mat, slope)：41 片元「坡向明暗」几句的 JS 等价（facing／ndl／light／背光冷色／天光边加色；不含微噪声与曲率项），
 *     返回顶面处（formW＝1）的 { light, tint: [r,g,b], add: [r,g,b] }：雪色 × light × tint ＋ add。
 *   raxSnowFormBands(mat)：formW＝1−smoothstep(fade0, fade1, 距顶深度) 的分带等价 [d0, d1, w, …]——首带 [0, fade0] 权重 1，
 *     其后每 5px 一带、权重取带内均值（各带权重×带宽之和＝连续衰减的积分）。按 (fade0, fade1) 缓存同一份扁平数组。
 *   raxSnowDepthTiers(mat)：深度色带（顶→中 depthTop–depthMid、中→底 depthPack–depthPackFar 两段 smoothstep 的叠加）的分带等价
 *     [d0, d1, s1, s2, …]：带的颜色＝mix(mix(top, mid, s1), bot, s2×packMix)，s1／s2 是两段 smoothstep 在带内的均值；
 *     顶下 depthTop–depthMid 每 2px 一带（这一段单位深度的色差最大，台阶要密），其后每 5px 一带。
 *   raxSnowFormTargets(light, mat, slope, bands)：各深度带的目标色（该带中点深度上的基色 × light × tint ＋ add；按主题＋坡度缓存）。
 *   raxSnowPaintFormBands(ctx, pts, r0, r1, targets, alphaPeak, bands)：一个连段的坡向明暗——沿真实雪面按深度带各填一次，
 *     下缘不超过承载线（薄列的带自然收成零面积）；不足 7px 的薄列按 GLSL 的 faceW（smoothstep(1.5, 7, 厚度)）压低，
 *     1.5px 以下不出笔，不破坏薄雪的透明度。 */
function raxSnowMatPick(mat, path, dflt) {
  var v = mat, parts = String(path).split(".");
  for (var i = 0; v !== null && v !== undefined && i < parts.length; i++) v = v[parts[i]];
  return v === undefined || v === null || (typeof v === "number" && !Number.isFinite(v)) ? dflt : v;
}
/* smoothstep(e0, e1, ·) 在 [a, b] 上的均值：以归一化 t 表示，∫ t²(3−2t) dt ＝ t³ − t⁴/2。 */
function raxSnowSmoothMean(e0, e1, a, b) {
  if (!(e1 > e0) || !(b > a)) return 0;
  var ta = Math.max(0, Math.min(1, (a - e0) / (e1 - e0))), tb = Math.max(0, Math.min(1, (b - e0) / (e1 - e0)));
  if (tb - ta < 1e-12) return tb >= 1 ? 1 : 0;   /* 整段落在区间之外：过了 e1 取 1，没到 e0 取 0 */
  return ((tb * tb * tb - tb * tb * tb * tb / 2) - (ta * ta * ta - ta * ta * ta * ta / 2)) / (tb - ta);
}
var RAX_SNOW_FORM_TINTS = [[0.90, 0.94, 1.06], [0.93, 0.955, 1.03]];   /* 41 片元里的两组背光冷色字面量 */
/* 下面这组等价式只管主体雪面（41 的 uLayer.x＝0）。片元里还有两处只对丘层生效：背景层的受光对比压低与冷色（isBack）、前景丘层的
 * 第三道背光冷色 snow×vec3(0.90, 0.935, 1.02)×(1−facing)×0.55×formW 与更亮的顶缘（isFront）——主体层 isFront＝0，不在这条曲线上；
 * 前景丘层在 Canvas2D 由 47 的丘层画法自己表达。 */
function raxSnowFormLight(mat, slope) {
  var s = slope < -1 ? -1 : slope > 1 ? 1 : slope;
  var nx = -s * 0.75, ny = -1, nz = 0.72, nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
  var d = raxSnowMatPick(mat, "lightDir", [-0.52, -0.62, 0.58]), dl = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  var ndl = (nx * d[0] + ny * d[1] + nz * d[2]) / (nl * dl); ndl = ndl < 0 ? 0 : ndl > 1 ? 1 : ndl;
  var facing = 0.5 + s * raxSnowMatPick(mat, "form.gain", 1.1); facing = facing < 0 ? 0 : facing > 1 ? 1 : facing;
  var light = (raxSnowMatPick(mat, "lightAmbient", 0.70) + raxSnowMatPick(mat, "lightDiffuse", 0.46) * ndl) *
    (raxSnowMatPick(mat, "form.lightLo", 0.88) + raxSnowMatPick(mat, "form.lightGain", 0.24) * facing);
  var w1 = (1 - ndl) * 0.55, w2 = (1 - facing) * raxSnowMatPick(mat, "form.tint", 0.42), t1 = RAX_SNOW_FORM_TINTS[0], t2 = RAX_SNOW_FORM_TINTS[1];
  var lee = nx * 0.9; lee = lee < 0 ? 0 : lee > 1 ? 1 : lee;
  var depthMix = raxSnowMatPick(mat, "form.depthMix", 0.55);
  return { light: 1 + depthMix * (light - 1),
    tint: [(1 + w1 * (t1[0] - 1)) * (1 + w2 * (t2[0] - 1)), (1 + w1 * (t1[1] - 1)) * (1 + w2 * (t2[1] - 1)), (1 + w1 * (t1[2] - 1)) * (1 + w2 * (t2[2] - 1))],
    add: [0.035 * lee, 0.05 * lee, 0.08 * lee] };
}
var RAX_SNOW_FORM_BAND_PX = 5, RAX_SNOW_FORM_BANDS = null;
function raxSnowFormBands(mat) {
  var f0 = raxSnowMatPick(mat, "form.fade0", 6), f1 = raxSnowMatPick(mat, "form.fade1", 26);
  var c = RAX_SNOW_FORM_BANDS;
  if (c && c.f0 === f0 && c.f1 === f1) return c.bands;
  var n = Math.max(1, Math.ceil((f1 - f0) / RAX_SNOW_FORM_BAND_PX)), step = (f1 - f0) / n, out = [0, f0, 1], k;
  for (k = 0; k < n; k++) out.push(f0 + k * step, f0 + (k + 1) * step, 1 - raxSnowSmoothMean(f0, f1, f0 + k * step, f0 + (k + 1) * step));
  RAX_SNOW_FORM_BANDS = { f0: f0, f1: f1, bands: out };
  return out;
}
var RAX_SNOW_TIER_FINE_PX = 2, RAX_SNOW_TIER_COARSE_PX = 5, RAX_SNOW_PACK_MIX = 0.875, RAX_SNOW_DEPTH_TIERS = null;
function raxSnowDepthTiers(mat) {
  var dT = raxSnowMatPick(mat, "depthTop", 5), dM = raxSnowMatPick(mat, "depthMid", 16), dP = raxSnowMatPick(mat, "depthPack", 14), dF = raxSnowMatPick(mat, "depthPackFar", 55);
  var c = RAX_SNOW_DEPTH_TIERS;
  if (c && c.k === dT + "|" + dM + "|" + dP + "|" + dF) return c.tiers;
  var n1 = Math.max(1, Math.ceil((dM - dT) / RAX_SNOW_TIER_FINE_PX)), n2 = Math.max(1, Math.ceil((dF - dM) / RAX_SNOW_TIER_COARSE_PX)), out = [], k;
  for (k = 0; k < n1 + n2; k++) {   /* 两段各自等分（5–16px 六带、16–55px 八带），带界落在两段的交接处 */
    var a = k < n1 ? dT + (dM - dT) * k / n1 : dM + (dF - dM) * (k - n1) / n2, b = k < n1 ? dT + (dM - dT) * (k + 1) / n1 : dM + (dF - dM) * (k + 1 - n1) / n2;
    out.push(a, b, raxSnowSmoothMean(dT, dM, a, b), raxSnowSmoothMean(dP, dF, a, b));
  }
  RAX_SNOW_DEPTH_TIERS = { k: dT + "|" + dM + "|" + dP + "|" + dF, tiers: out };
  return out;
}
/* 深度色带的颜色串（按主题与带的序号缓存，不逐帧拼串）：序号＝带的个数时是「depthPackFar 以深」的那一档（s1＝s2＝1）。
 * 主题调色板是常量，缓存随进程存活；带的序号对不上（材质表换了深度键）就重算。 */
var RAX_SNOW_TIER_COLORS = { dark: null, light: null };
function raxSnowTierColor(light, tiers, index) {
  var key = light ? "light" : "dark", cache = RAX_SNOW_TIER_COLORS[key], pal = RAX_SNOW_PILE_PALETTES[key];
  if (!cache || cache.tiers !== tiers) cache = RAX_SNOW_TIER_COLORS[key] = { tiers: tiers, rgb: [] };
  if (cache.rgb[index]) return cache.rgb[index];
  var last = index * 4 >= tiers.length, s1 = last ? 1 : tiers[index * 4 + 2], s2 = last ? 1 : tiers[index * 4 + 3], k = s2 * RAX_SNOW_PACK_MIX, out = "rgb(", c;
  for (c = 0; c < 3; c++) { var v = pal.top[c] + (pal.mid[c] - pal.top[c]) * s1; v += (pal.bot[c] - v) * k; out += (c ? "," : "") + Math.round(v * 255); }
  return (cache.rgb[index] = out + ")");
}
/* 贴地接触带（GLSL：宽度 clamp(厚度×scale, min, max)×smoothstep(edge0, edge1, 厚度)，遮蔽 1−smoothstep(0, 宽度, 距底距离)）的 Canvas2D 等价：
 * raxSnowContactHeight(mat) 返回「厚度→带宽」；raxSnowPaintContactBands 把带宽三等分、各段按这段遮蔽的均值压低 alpha——
 * 旧写法整带一个 alpha，厚雪底部是一条 9px 宽、硬边的深色横线，WebGL 那边是渐隐。paint(上缘高度函数, 下缘高度函数, 颜色, alpha) 由两条路径各自的带原语提供。
 * 三段的权重＝1−smoothstep 在该段的均值（闭式 t³−t⁴/2），自底向上 0.9074／0.5／0.0926；下标 0＝贴底那段。 */
var RAX_SNOW_CONTACT_WEIGHTS = [0, 1, 2].map(function (k) { return 1 - raxSnowSmoothMean(0, 1, k / 3, (k + 1) / 3); });
function raxSnowContactHeight(mat) {
  var ct = raxSnowMatPick(mat, "contact", null), scale = ct ? ct.scale : 0.14, min = ct ? ct.min : 2.0, max = ct ? ct.max : 9.0, e0 = ct ? ct.edge0 : 0.8, e1 = ct ? ct.edge1 : 3.0;
  return function (h) { var t = (h - e0) / (e1 - e0); t = t < 0 ? 0 : t > 1 ? 1 : t; return Math.min(h, Math.min(Math.max(min, h * scale), max)) * t * t * (3 - 2 * t); };
}
function raxSnowPaintContactBands(paint, contactH, colorCss, alpha) {
  for (var k = 2; k >= 0; k--) paint(function (h) { return contactH(h) * (k + 1) / 3; }, function (h) { return contactH(h) * k / 3; }, colorCss, alpha * RAX_SNOW_CONTACT_WEIGHTS[k]);
}
/* 某一深度上深度色带的基色（浮点 rgb）：落在哪一带就取哪一带（raxSnowDepthTiers），以深取最深一档。 */
function raxSnowTierRgbAt(light, tiers, depth) {
  var pal = RAX_SNOW_PILE_PALETTES[light ? "light" : "dark"], n = tiers.length / 4, k = n, i;
  for (i = 0; i < n; i++) if (depth < tiers[i * 4 + 1]) { k = i; break; }
  var s1 = k === n ? 1 : tiers[k * 4 + 2], s2 = k === n ? 1 : tiers[k * 4 + 3], mixK = s2 * RAX_SNOW_PACK_MIX, out = [0, 0, 0];
  for (i = 0; i < 3; i++) { var v = pal.top[i] + (pal.mid[i] - pal.top[i]) * s1; out[i] = v + (pal.bot[i] - v) * mixK; }
  return out;
}
/* 坡向明暗各深度带的目标色（与 bands 等长的 css 串数组）：GLSL 是把光照系数乘在「该深度上的雪色」上——顶下 8–14px
 * 的基色已经在往中色走，背光坡在那里比顶部更暗；Canvas2D 的目标色也按各带中点深度上的基色 × light × tint ＋ add 来算，
 * 带 alpha＝formW 的带权重叠上去，等效于 GLSL 的 mix(1, 受光项, formW)。按主题＋坡度（0.05 一档）＋档表缓存，不逐帧拼串
 * （R4.1 起同一坡度有 5 张档表，键里带档号；条目上限随之放到 512）。 */
var RAX_SNOW_FORM_TARGETS = {};
function raxSnowFormTargets(light, mat, slope, bands) {
  var q = Math.round(slope * 20) / 20, key = (light ? "l" : "d") + "|" + q + "|" + (bands.lv || 5), hit = RAX_SNOW_FORM_TARGETS[key];
  if (hit && hit.bands === bands && hit.mat === mat) return hit.rgb;   /* 缓存按 bands 与 mat 的对象身份失效：同一进程里换一张材质表（夹具先装 46、再装回退表）不会命中对方的目标色 */
  var tiers = raxSnowDepthTiers(mat), fl = raxSnowFormLight(mat, q), out = [], c, i;
  for (i = 0; i < bands.length; i += 3) {
    var base = raxSnowTierRgbAt(light, tiers, (bands[i] + bands[i + 1]) / 2), css = "rgb(";
    for (c = 0; c < 3; c++) { var v = base[c] * fl.light * fl.tint[c] + fl.add[c]; v = v < 0 ? 0 : v > 1 ? 1 : v; css += (c ? "," : "") + Math.round(v * 255); }
    out.push(css + ")");
  }
  var keys = Object.keys(RAX_SNOW_FORM_TARGETS);
  if (keys.length >= 512) RAX_SNOW_FORM_TARGETS = {};
  RAX_SNOW_FORM_TARGETS[key] = { bands: bands, mat: mat, rgb: out };
  return out;
}
function raxSnowPaintFormBands(ctx, pts, r0, r1, targets, alphaPeak, bands, budget) {
  if (!(alphaPeak > 0) || !(r1 > r0)) return;
  /* 从深带到浅带画，每带的上缘多画 1px 压进上一带：相邻两个多边形共用一条抗锯齿边时各盖一半，会漏出一线底色（亮缝）；
   * 后画的浅带把深带多画的那 1px 整个盖回去，交界行就只是两带颜色的混合。targets[b/3] 是这一带的目标色。 */
  for (var b = bands.length - 3; b >= 0; b -= 3) {
    ctx.fillStyle = targets[(b / 3) | 0];
    var d0 = bands[b], d1 = bands[b + 1], w = bands[b + 2], q = r0;
    while (q <= r1) {
      /* 按「厚度 ≥ 7px」把连段再切成厚／薄两种子段：厚段全额，薄段按 GLSL 的 faceW（smoothstep(1.5, 7, 子段最大厚度)）压低。 */
      var thick = pts[q].h >= 7, q1 = q, hMax = pts[q].h, p;
      while (q1 + 1 <= r1 && (pts[q1 + 1].h >= 7) === thick) { q1++; if (pts[q1].h > hMax) hMax = pts[q1].h; }
      var gate = thick ? 1 : Math.max(0, Math.min(1, (hMax - 1.5) / 5.5));
      gate = gate * gate * (3 - 2 * gate);
      if (gate > 0 && hMax > d0) {
        var qs = q > r0 ? q - 1 : q;   /* 后画的子段从上一子段的最后一列起笔：共用一条竖向抗锯齿边同样会漏出亮缝 */
        ctx.globalAlpha = alphaPeak * w * gate;
        ctx.beginPath();
        for (p = qs; p <= q1; p++) { var yTop = pts[p].base - pts[p].h + Math.min(d0 > 0 ? d0 - 1 : 0, pts[p].h); if (p === qs) ctx.moveTo(pts[p].x, yTop); else ctx.lineTo(pts[p].x, yTop); }
        for (p = q1; p >= qs; p--) ctx.lineTo(pts[p].x, pts[p].base - Math.max(0, pts[p].h - d1));
        ctx.closePath(); ctx.fill();
        if (budget) { budget.left--; if (budget.left <= 0) return; }   /* 出笔硬上限（按连续雪段计）兜底：预算怎么分由 raxSnowFormPlanSegment 事先规划好（各连段的出笔数是按同一条子段切法精确数出来的），
        正常不会在这里被截断；万一估算与实际有出入，被截掉的只是排在后面的连段的深带，顶带永远最先保住（SnowFX 5.2 R4.1）。 */
      }
      q = q1 + 1;
    }
  }
}
/* ── SnowFX 5.2 R4.1（P2-01）· 坡向明暗的预算规划：47（正式路径）与 11（内联路径）共用这一份 ──
 * 旧写法按从左到右的遍历顺序消耗预算（22 连段／110 出笔）：坡段一多，左边的坡段带齐 5 带、右边整片没有坡向明暗；预算将尽时
 * raxSnowPaintFormBands 是从深带到浅带画的，被截掉的是最后画的浅带——权重最强的顶带。现在分三步：
 *   收集（与连段遍历同一次扫描，扁平 TypedArray 工作区、零分配）：每个同向连段是一个候选，记列区间、符号、坡度峰值、
 *     有效面积（宽×min(平均厚度, fade1)）、连段最高厚度，以及按出笔器同一条厚／薄子段切法数出的各深度带出笔数——成本的精确来源；
 *   选档（A＋B＋C）：连续雪段等分 RAX_SNOW_FORM_PARTS 个空间分区，每个有候选的分区先给贡献最大的候选保底第 1 档（顶带，权重 1）；
 *     余下预算按「边际贡献／边际出笔」贪心加档。档（B）＝顶带 → ＋6–16px → ＋16–26px → 细分 16–26 → 细分 6–16（第 5 档＝完整带表）；
 *     合并带的权重＝原始 smoothstep 在合并段上的均值（能量守恒，总体明暗不变）。每个分区只留贡献最大的 RAX_SNOW_FORM_SLOTS 个候选
 *     （C：更细碎的坡段不进规划，候选总数有界 P×S＝96，保底成本 ≤96＜110）。贡献＝有效面积×坡度^0.7×(1＋0.5×连段最高厚度／雪段最高厚度)：
 *     大丘、明显的迎风／背风坡、卸雪坡面与雪峰附近优先，近水平与极短碎坡靠后——不按单一坡度排序，也没有哪个分区会整片失去层次；
 *   出笔：仍从左到右（接缝盖法不变、帧间稳定），按各自的档出笔；110 的硬上限留在出笔器里兜底。
 * 确定性：只依赖几何，并列按列序。预算不紧时所有候选都是第 5 档——与 R4 的画法逐笔相同。 */
var RAX_SNOW_FORM_PARTS = 8, RAX_SNOW_FORM_SLOTS = 12, RAX_SNOW_FORM_MAX = RAX_SNOW_FORM_PARTS * RAX_SNOW_FORM_SLOTS;
var RAX_SNOW_FORM_LEVELS = null;
/* 档表：levels[1..5]＝各档的 [d0, d1, w, …]（第 5 档就是 raxSnowFormBands 的同一份数组）；starts[档]＝各带在完整带表里的起始下标（成本的索引）；
 * value[档]＝这一档保留的明暗能量占比＋细分加成（贪心的边际价值）。按 (fade0, fade1) 缓存。 */
function raxSnowFormLevelTable(mat) {
  var f0 = raxSnowMatPick(mat, "form.fade0", 6), f1 = raxSnowMatPick(mat, "form.fade1", 26), c = RAX_SNOW_FORM_LEVELS;
  if (c && c.f0 === f0 && c.f1 === f1) return c;
  var full = raxSnowFormBands(mat), n = full.length / 3, half = Math.ceil((n - 1) / 2), groups = [null], starts = [null], levels = [null], value = [0], lv, g, k;
  function span(a, b) { return a >= 1 && b <= n - 1 && b >= a ? [[a, b]] : []; }
  groups[1] = [[0, 0]];
  groups[2] = [[0, 0]].concat(span(1, half));
  groups[3] = [[0, 0]].concat(span(1, half), span(half + 1, n - 1));
  groups[4] = [[0, 0]].concat(span(1, half), span(half + 1, n - 2), span(n - 1, n - 1));
  groups[5] = [];
  for (k = 0; k < n; k++) groups[5].push([k, k]);
  var eTotal = 0, eTop = full[2] * (full[1] - full[0]), d0 = [];
  for (k = 0; k < n; k++) { eTotal += full[k * 3 + 2] * (full[k * 3 + 1] - full[k * 3]); d0.push(full[k * 3]); }
  var eRest = Math.max(1e-9, eTotal - eTop);
  /* 价值（贪心的边际价值）：顶带单独占 0.55——它贴着雪面、对比最显眼，且决定「这一坡有没有坡向明暗」；其余带按能量分剩下的 0.45；
   * 每多一个带再加 0.02 的细分加成。这样单位贡献下「给一个还没有明暗的坡段补顶带」稳赢「给已有顶带的坡段加深处带」，
   * 大丘（贡献大）照样先拿到全套深度带。按能量均分会让 6–16px 那一大带（占能量一半）压过新坡段的顶带，空间覆盖又回到偏置。 */
  for (lv = 1; lv <= 5; lv++) {
    var out = [], st = [], e = 0;
    for (g = 0; g < groups[lv].length; g++) {
      var ga = groups[lv][g][0], gb = groups[lv][g][1], gd1 = full[gb * 3 + 1], w = 0;
      for (k = ga; k <= gb; k++) w += full[k * 3 + 2] * (full[k * 3 + 1] - full[k * 3]);
      w /= gd1 - full[ga * 3];
      out.push(full[ga * 3], gd1, w); st.push(ga); e += w * (gd1 - full[ga * 3]);
    }
    levels[lv] = out; starts[lv] = st;
    value[lv] = 0.55 + 0.45 * Math.min(1, (e - eTop) / eRest) + 0.02 * (st.length - 1);
  }
  levels[5] = full;
  for (lv = 1; lv <= 5; lv++) levels[lv].lv = lv;
  c = RAX_SNOW_FORM_LEVELS = { f0: f0, f1: f1, n: n, d0: d0, levels: levels, starts: starts, value: value };
  return c;
}
var RAX_SNOW_FORM_PLAN = {
  pts: null, a: 0, b: 0, x0: 0, partW: 1, segH: 1, budget: 0, table: null, stored: 0, n: 0, painted: 0, planned: 0, t0: 0, ms: 0,
  k0: new Int32Array(RAX_SNOW_FORM_MAX), k1: new Int32Array(RAX_SNOW_FORM_MAX), sign: new Int8Array(RAX_SNOW_FORM_MAX), slope: new Float64Array(RAX_SNOW_FORM_MAX),
  imp: new Float64Array(RAX_SNOW_FORM_MAX), width: new Float64Array(RAX_SNOW_FORM_MAX), part: new Int16Array(RAX_SNOW_FORM_MAX), cost: new Int32Array(RAX_SNOW_FORM_MAX * 6),
  level: new Int8Array(RAX_SNOW_FORM_MAX), slot: new Int32Array(RAX_SNOW_FORM_MAX), slotN: new Int32Array(RAX_SNOW_FORM_PARTS), seen: new Int32Array(RAX_SNOW_FORM_PARTS),
  seenImp: new Float64Array(RAX_SNOW_FORM_PARTS), cnt: new Int32Array(16), order: new Int32Array(RAX_SNOW_FORM_MAX),
  stat: { candidates: 0, invisible: 0, dropped: 0, droppedWidth: 0, impTotal: 0 }
};
/* 一个连续雪段的坡向明暗：收集 → 选档 → 出笔。slopeAt(k) 给第 k 列的坡度（47 用 ±slopePx 宽窗中心差分，11 用节点原始 slope）；
 * maxH＝这段的最高厚度。出笔硬上限 RAX_SNOW_FORM_FILLS（按连续雪段计，复用一个计数对象）。 */
var RAX_SNOW_FORM_FILLS = 110, RAX_SNOW_FORM_BUDGET = { left: 0 };
function raxSnowFormPlanSegment(ctx, pts, a, b, slopeAt, alphaPeak, light, mat, maxH) {
  var P = RAX_SNOW_FORM_PLAN, k, runK = a, runSign = 0, runSlope = 0, budget = RAX_SNOW_FORM_BUDGET;
  P.stat.candidates = 0; P.stat.invisible = 0; P.stat.dropped = 0; P.stat.droppedWidth = 0; P.stat.impTotal = 0;
  P.stored = 0; P.n = 0; P.painted = 0; P.planned = 0; P.ms = 0; budget.left = RAX_SNOW_FORM_FILLS;
  if (!(alphaPeak > 0) || !(b > a)) return;
  P.pts = pts; P.a = a; P.b = b; P.segH = maxH > 1e-6 ? maxH : 1e-6; P.budget = budget.left;
  P.x0 = pts[a].x; P.partW = Math.max(1e-6, (pts[b].x - pts[a].x) / RAX_SNOW_FORM_PARTS);
  P.table = raxSnowFormLevelTable(mat);
  P.slotN.fill(0); P.seen.fill(0); P.seenImp.fill(0);
  P.t0 = typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : 0;
  for (k = a; k < b; k++) {
    var sl = Math.max(-1.2, Math.min(1.2, slopeAt(k)));
    var lit = Math.abs(sl) > 1e-4 && pts[k].h > 1.5 && pts[k + 1].h > 0.02 ? (sl > 0 ? 1 : -1) : 0;   /* 平雪没有坡向：不画 */
    if (lit !== runSign) { if (runSign) raxSnowFormPlanAdd(runK, k - 1 < runK ? runK : k - 1, runSign, runSlope); runSign = lit; runK = k; runSlope = Math.abs(sl); }
    else runSlope = Math.max(runSlope, Math.abs(sl));
  }
  if (runSign) raxSnowFormPlanAdd(runK, b - 1 < runK ? runK : b - 1, runSign, runSlope);
  raxSnowFormPlanEnd();
  var i, r;
  for (i = 0; i < P.n; i++) P.planned += P.cost[P.order[i] * 6 + P.level[P.order[i]]];
  var before = budget.left;
  for (i = 0; i < P.n && budget.left > 0; i++) {
    r = P.order[i];
    var bands = P.table.levels[P.level[r]], r0 = P.k0[r];
    raxSnowPaintFormBands(ctx, pts, r0 > a ? r0 - 1 : r0, P.k1[r], raxSnowFormTargets(light, mat, P.sign[r] * (P.slope[r] < 1 ? P.slope[r] : 1), bands), alphaPeak, bands, budget);
  }
  P.painted = before - budget.left;
  if (P.t0) P.ms = performance.now() - P.t0;
}
/* 候选入表：先按出笔器的切法数出各深度带的出笔数（厚／薄子段：首列 ≥7px 定类，薄段要 >1.5px 才有笔），整段一笔都出不了的（全是薄雪）不算候选。 */
function raxSnowFormPlanAdd(k0, k1, sign, slopeMax) {
  var P = RAX_SNOW_FORM_PLAN, pts = P.pts;
  P.stat.candidates++;
  if (!(k1 > k0) || !(slopeMax > 1e-4)) return;
  var s = k0 > P.a ? k0 - 1 : k0, q = s, nb = P.table.n + 1, cnt = P.cnt, i, hMax;
  for (i = 0; i < nb; i++) cnt[i] = 0;
  while (q <= k1) {
    var thick = pts[q].h >= 7, q1 = q;
    hMax = pts[q].h;
    while (q1 + 1 <= k1 && (pts[q1 + 1].h >= 7) === thick) { q1++; if (pts[q1].h > hMax) hMax = pts[q1].h; }
    if (hMax > 1.5) for (i = 0; i < nb; i++) if (hMax > P.table.d0[i]) cnt[i]++;
    q = q1 + 1;
  }
  if (!cnt[0]) { P.stat.invisible++; return; }
  var hRun = 0, hSum = 0;
  for (q = k0; q <= k1; q++) { hSum += pts[q].h; if (pts[q].h > hRun) hRun = pts[q].h; }
  var width = pts[k1].x - pts[k0].x, sc = slopeMax < 1 ? slopeMax : 1, rel = hRun / P.segH;
  var imp = width * Math.min(hSum / (k1 - k0 + 1), P.table.f1) * Math.pow(sc, 0.7) * (1 + 0.5 * (rel < 1 ? rel : 1));
  var part = Math.floor(((pts[k0].x + pts[k1].x) * 0.5 - P.x0) / P.partW);
  part = part < 0 ? 0 : part >= RAX_SNOW_FORM_PARTS ? RAX_SNOW_FORM_PARTS - 1 : part;
  P.seen[part]++; P.seenImp[part] += imp; P.stat.impTotal += imp;
  /* 分区内按贡献降序插位（并列按列序）；满了且新来的贡献最小就不进规划（细碎坡段的合并上限） */
  var base = part * RAX_SNOW_FORM_SLOTS, m = P.slotN[part], pos = m;
  for (i = 0; i < m; i++) {
    var o = P.slot[base + i], oi = P.imp[o];
    if (imp > oi * (1 + 1e-9) || (imp >= oi * (1 - 1e-9) && k0 < P.k0[o])) { pos = i; break; }
  }
  if (pos >= RAX_SNOW_FORM_SLOTS) { P.stat.dropped++; P.stat.droppedWidth += width; return; }
  /* 分区已满时挤掉末位：新候选**复用被逐者的下标**（不新开）——否则极端锯齿雪面上 stored 会越过槽位总数，越界下标的写入被定型数组静默丢弃、
   * 槽位却指向它（R4.1 对抗审查 P2）。复用后 stored ≤ 进过规划的候选数 ≤ 分区数×槽数。 */
  var reuse = -1;
  if (m < RAX_SNOW_FORM_SLOTS) P.slotN[part] = m + 1;
  else { reuse = P.slot[base + RAX_SNOW_FORM_SLOTS - 1]; P.stat.dropped++; P.stat.droppedWidth += P.width[reuse]; }
  for (i = m < RAX_SNOW_FORM_SLOTS ? m : RAX_SNOW_FORM_SLOTS - 1; i > pos; i--) P.slot[base + i] = P.slot[base + i - 1];
  var idx = reuse >= 0 ? reuse : P.stored++;
  P.cost[idx * 6] = 0;
  P.slot[base + pos] = idx; P.k0[idx] = k0; P.k1[idx] = k1; P.sign[idx] = sign; P.slope[idx] = slopeMax; P.imp[idx] = imp; P.part[idx] = part; P.width[idx] = width;
  for (i = 1; i <= 5; i++) {
    var c = 0, st = P.table.starts[i];
    for (var g = 0; g < st.length; g++) c += cnt[st[g]];
    P.cost[idx * 6 + i] = c;
  }
}
/* 选档：先清上一段留下的档位；保底阶段**按名次轮转**——每个有候选的分区先各拿第 1 名的顶带，再各拿第 2 名、第 3 名
 * （RAX_SNOW_FORM_MIN_PER_PART），保底阶段用掉的钱不超过预算的一半；这样保底不会因为分区次序把一半预算花在前几个区上、让后面的区
 * 一个都拿不到（R4.1 收口审查的变异存活：按分区顺序保底时，前区候选贵就把后区饿死）。再按边际贡献／边际出笔贪心加档（没进规划的
 * 候选从第 1 档起算、零成本的升档先做），并列按列序；最后按列序排好出笔顺序。 */
var RAX_SNOW_FORM_MIN_PER_PART = 3;
function raxSnowFormPlanEnd() {
  var P = RAX_SNOW_FORM_PLAN, V = P.table.value, S = RAX_SNOW_FORM_SLOTS, PARTS = RAX_SNOW_FORM_PARTS, p, i, r, L, rank, left = P.budget;
  for (i = 0; i < P.stored; i++) P.level[i] = 0;
  for (rank = 0; rank < RAX_SNOW_FORM_MIN_PER_PART; rank++) {
    if (left <= P.budget * 0.5) break;
    for (p = 0; p < PARTS; p++) {
      if (left <= P.budget * 0.5) break;
      if (rank >= P.slotN[p]) continue;
      r = P.slot[p * S + rank];
      /* 可负担闸门是防御性的：顶带出笔数按「厚／薄子段」计，同向连段里跨 7px 厚薄分界的子段只有几个（探针里最多 3），
       * 远小于保底阶段的半预算（55）——它保证的是「保底永不超支」这条不变式，不是靠它做取舍。 */
      if (P.cost[r * 6 + 1] <= left) { P.level[r] = 1; left -= P.cost[r * 6 + 1]; }
    }
  }
  for (;;) {
    var any = false;
    for (p = 0; p < PARTS; p++) for (i = 0; i < P.slotN[p]; i++) {
      r = P.slot[p * S + i]; L = P.level[r];
      if (L >= 1 && L < 5 && P.cost[r * 6 + L + 1] === P.cost[r * 6 + L]) { P.level[r] = L + 1; any = true; }
    }
    if (!any) break;
  }
  for (;;) {
    var pick = -1, ratio = 0, dc = 0;
    for (p = 0; p < PARTS; p++) for (i = 0; i < P.slotN[p]; i++) {
      r = P.slot[p * S + i]; L = P.level[r];
      if (L >= 5) continue;
      var d = P.cost[r * 6 + L + 1] - P.cost[r * 6 + L];
      if (d > left) continue;
      var v = P.imp[r] * (V[L + 1] - V[L]) / d;
      if (v > ratio * (1 + 1e-9) || (pick >= 0 && v >= ratio * (1 - 1e-9) && P.k0[r] < P.k0[pick])) { pick = r; ratio = v; dc = d; }
    }
    if (pick < 0) break;
    P.level[pick]++; left -= dc;
  }
  var n = 0;
  for (p = 0; p < PARTS; p++) for (i = 0; i < P.slotN[p]; i++) {
    r = P.slot[p * S + i];
    if (P.level[r] > 0) { var j = n++; while (j > 0 && P.k0[P.order[j - 1]] > P.k0[r]) { P.order[j] = P.order[j - 1]; j--; } P.order[j] = r; }
  }
  P.n = n;
}
/* 最近一个连续雪段的规划明细（测试与诊断读；每次调用新建小对象，生产路径不调）：
 * candidates＝遍历到的同向连段数（含一笔都出不了的与被合并掉的）、kept＝进了规划的、invisible（全是 <1.5px 的薄雪）、dropped／droppedWidth（分区槽位满而未进规划）、
 * impTotal／impKept（贡献总量／保留的贡献）、topLightRate（拿到顶带的候选的贡献占比）、planned／painted（规划出笔数／实际出笔数）、
 * partitions（每个空间分区的候选数、进规划数、覆盖率＝保留贡献／候选贡献）、levels（各档连段数）、runs（进规划的连段：列区间、x 范围、分区、档、贡献）。 */
function raxSnowFormPlanStats() {
  var P = RAX_SNOW_FORM_PLAN, p, i, r, keptN = new Int32Array(RAX_SNOW_FORM_PARTS), keptImp = new Float64Array(RAX_SNOW_FORM_PARTS);
  var out = { candidates: P.stat.candidates, kept: P.n, invisible: P.stat.invisible, dropped: P.stat.dropped,
    droppedWidth: P.stat.droppedWidth, impTotal: P.stat.impTotal, impKept: 0, topLightRate: 0, planned: P.planned, painted: P.painted, ms: P.ms,
    partitions: [], levels: [0, 0, 0, 0, 0, 0], runs: [], budget: P.budget };
  for (i = 0; i < P.n; i++) {
    r = P.order[i];
    out.impKept += P.imp[r]; keptImp[P.part[r]] += P.imp[r]; keptN[P.part[r]]++; out.levels[P.level[r]]++;
    out.runs.push({ k0: P.k0[r], k1: P.k1[r], x0: P.pts ? P.pts[P.k0[r]].x : 0, x1: P.pts ? P.pts[P.k1[r]].x : 0, part: P.part[r], sign: P.sign[r], level: P.level[r], imp: P.imp[r], slope: P.slope[r], cost: P.cost[r * 6 + 1] });
  }
  for (p = 0; p < RAX_SNOW_FORM_PARTS; p++) out.partitions.push({ seen: P.seen[p], kept: keptN[p], coverage: P.seenImp[p] > 0 ? keptImp[p] / P.seenImp[p] : 1 });
  out.topLightRate = out.impTotal > 0 ? out.impKept / out.impTotal : 1;
  return out;
}

/* Mild low-pass filter [1,4,6,4,1]/16 truncated and normalized at segment edges,
 * blended with raw physical heights at `blend` (default 0.35), and error-clamped
 * so display contour stays within < 1 CSS px of the physical collision surface. */
function raxSnowSmoothDisplayHeights(rawHeights, widths, outBuffer, blend, maxDepth, clampErr) {
  var n = rawHeights.length;
  var b = blend === undefined ? 0.35 : blend;
  var cap = maxDepth === undefined ? 1000 : maxDepth;
  var kernel = [1, 4, 6, 4, 1];
  var out = outBuffer && outBuffer.length >= n ? outBuffer : new Float64Array(n);
  for (var i = 0; i < n; i++) {
    var raw = rawHeights[i];
    if (!(raw > 0)) { out[i] = 0; continue; }
    var wSum = 0, vSum = 0;
    for (var k = -2; k <= 2; k++) {
      var j = i + k;
      if (j < 0 || j >= n) continue;
      var w = kernel[k + 2];
      if (widths && widths.length === n && widths[j] > 0 && widths[i] > 0) {
        w *= Math.min(1.5, Math.max(0.5, widths[j] / widths[i]));
      }
      wSum += w;
      vSum += rawHeights[j] * w;
    }
    var filtered = wSum > 0 ? vSum / wSum : raw;
    var mixed = raw * (1 - b) + filtered * b;
    if (clampErr === true) {
      var maxErr = raw < 3 ? 0.45 : 0.95;
      if (mixed > raw + maxErr) mixed = raw + maxErr;
      else if (mixed < raw - maxErr) mixed = raw - maxErr;
    }
    if (mixed < 0) mixed = 0;
    if (mixed > cap) mixed = cap;
    out[i] = mixed;
  }
  return out;
}

/* Fritsch-Carlson monotone piecewise cubic Hermite (PCHIP) tangents.
 * Guarantees zero overshoot and zero oscillation across flat/peak/trough segments. */
function raxSnowPchipTangents(xs, ys, outM, count) {
  var n = count === undefined ? xs.length : count;
  var m = outM && outM.length >= n ? outM : new Float64Array(n);
  if (n <= 0) return m;
  if (n === 1) { m[0] = 0; return m; }
  if (n === 2) {
    var dx0 = xs[1] - xs[0];
    var s0 = dx0 > 1e-9 ? (ys[1] - ys[0]) / dx0 : 0;
    m[0] = s0; m[1] = s0;
    return m;
  }
  var h = new Float64Array(n - 1);
  var d = new Float64Array(n - 1);
  for (var i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-6, xs[i + 1] - xs[i]);
    d[i] = (ys[i + 1] - ys[i]) / h[i];
  }
  for (var k = 1; k < n - 1; k++) {
    if (d[k - 1] === 0 || d[k] === 0 || (d[k - 1] > 0) !== (d[k] > 0)) {
      m[k] = 0;
    } else {
      var w1 = 2 * h[k] + h[k - 1];
      var w2 = h[k] + 2 * h[k - 1];
      m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k]);
    }
  }
  function endSlope(h0, h1, d0, d1) {
    var s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if ((s > 0) !== (d0 > 0) || d0 === 0) return 0;
    if ((d0 > 0) !== (d1 > 0) && Math.abs(s) > Math.abs(3 * d0)) return 3 * d0;
    return s;
  }
  m[0] = endSlope(h[0], h[1], d[0], d[1]);
  m[n - 1] = endSlope(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
  return m;
}

/* Evaluate cubic Hermite value & analytical first derivative dy/dx on [x0, x1]. */
function raxSnowEvalPchip(x0, y0, m0, x1, y1, m1, t, out) {
  var dx = x1 - x0;
  var t2 = t * t, t3 = t2 * t;
  var h00 = 2 * t3 - 3 * t2 + 1;
  var h10 = t3 - 2 * t2 + t;
  var h01 = -2 * t3 + 3 * t2;
  var h11 = t3 - t2;
  var y = h00 * y0 + h10 * dx * m0 + h01 * y1 + h11 * dx * m1;
  var lo = y0 < y1 ? y0 : y1, hi = y0 > y1 ? y0 : y1;
  if (y < lo) y = lo;
  if (y > hi) y = hi;
  if (y < 0) y = 0;
  var dh00 = 6 * t2 - 6 * t;
  var dh10 = 3 * t2 - 4 * t + 1;
  var dh01 = -6 * t2 + 6 * t;
  var dh11 = 3 * t2 - 2 * t;
  var dydx = dx > 1e-6 ? (dh00 * y0 + dh01 * y1) / dx + dh10 * m0 + dh11 * m1 : 0;
  if (dydx > 2.4) dydx = 2.4;
  else if (dydx < -2.4) dydx = -2.4;
  out.x = x0 + dx * t;
  out.h = y;
  out.slope = dydx;
  return out;
}

/* Extract continuous snow segments from one physical pile (splitting at raised
 * shelf steps and cleared zero-height gaps) and produce PCHIP-subdivided points.
 * Shared by both backends: `dpr` is accepted for call-site symmetry (the subdivision step is a fixed
 * ≤3.5px so the topology never depends on height or density) and is not used for sampling. */
function raxSnowBuildPileSegments(pile, maxDepth, dpr, maxVerts) {
  var heights = pile && pile.heights;
  if (!heights || !heights.length) return [];
  var count = heights.length;
  /* 显示高度的上限取雪面自己的物理封顶（用户厚度 × 雪丘 1.6 倍＋1px 余量；SnowFX 5.1 起丘区列的
   * 容量由真实空间规划给出、经 snapshot.displayCap 外露——有值时优先）。调用方传的 maxDepth 只在
   * 雪面没带 maxDepth 时兜底。写死 48 会在厚度 >30 时把雪丘顶削平，角色与轮子悬在画面雪面之上（P5 复审 R4）。 */
  var base = pile && Number.isFinite(pile.maxDepth) && pile.maxDepth > 0 ? pile.maxDepth : (maxDepth || 24);
  var cap = pile && Number.isFinite(pile.displayCap) && pile.displayCap > base ? pile.displayCap + 1 : base * 1.6 + 1;
  var vertBudget = maxVerts || 1200;
  var usedVerts = 0;
  var segments = [];

  function binLeft(i) { return pile.binEdges ? pile.binEdges[i][0] : pile.x0 + i * pile.binWidth; }
  function binRight(i) { return pile.binEdges ? pile.binEdges[i][1] : (i === count - 1 ? pile.x1 : pile.x0 + (i + 1) * pile.binWidth); }
  /* 雪堤是地形不是质量（1.3.2）：堤列的雪被清零（滚雪球压出的窄道、铲车过境）后按 h>0.02 分段会把堤体整段跳过，
   * 地面到堤顶之间透出一条通底竖缝。堤列＝bankFill 抬到平地面（lift＞0.5px），没雪也要把堤体画出来。 */
  function terrainBin(i) {
    return !!(pile.bankFill && pile.baseProfile) && pile.bankFill[i] - pile.baseProfile[i] > 0.5;
  }

  function processShelf(leftEdge, rightEdge, baseY) {
    if (!(rightEdge > leftEdge)) return;
    var first = 0, end = count;
    while (first < end && binRight(first) <= leftEdge + 1e-6) first++;
    while (end > first && binLeft(end - 1) >= rightEdge - 1e-6) end--;
    if (end <= first) return;
    var i = first;
    while (i < end && usedVerts < vertBudget) {
      while (i < end && !(heights[i] > 0.02) && !terrainBin(i)) i++;
      if (i >= end) break;
      var segStart = i;
      while (i < end && (heights[i] > 0.02 || terrainBin(i))) i++;
      /* 堤坡脚闭合（1.3.2 后段，2026-12-22 真机：右端坡脚在 pile 边界留方角）：堤的落地坡在边缘处 lift→0，
       * 那几列既无雪也不是地形列、会被上面的谓词剔掉，段就在 lift≈1.7px 处垂直截止。段尾若是堤列，就
       * 把紧随其后的落地列（bankFill 在场、lift=0）也纳入段内，坡脚一路画到 0。 */
      if (i > segStart && i < end && pile.bankFill && terrainBin(i - 1)) {
        /* 坡脚列＝紧邻堤列、填充底仍是平地面（bankFill＝baseY）、无雪；且不能是控件正下方的列——
         * 卡下列的 bankFill 同样是 baseY，用 occluders 的 x 投影把它排除（朝卡片一侧由内侧收口负责闭合）。 */
        var footN = 0, occ = pile.occluders || [];
        while (i < end && footN < 4 && pile.bankFill[i] === pile.baseY && !(heights[i] > 0.02)) {
          var fcx = (binLeft(i) + binRight(i)) * 0.5, under = false;
          for (var oi = 0; oi < occ.length; oi++) if (fcx >= occ[oi].x && fcx <= occ[oi].x + occ[oi].width) { under = true; break; }
          if (under) break;
          i++; footN++;
        }
      }
      var segEnd = i; /* exclusive */
      var rawLen = segEnd - segStart;
      var rawH = new Float64Array(rawLen);
      var rawW = new Float64Array(rawLen);
      for (var r = 0; r < rawLen; r++) {
        rawH[r] = heights[segStart + r];
        rawW[r] = Math.max(1e-4, Math.min(rightEdge, binRight(segStart + r)) - Math.max(leftEdge, binLeft(segStart + r)));
      }
      var smoothH = raxSnowSmoothDisplayHeights(rawH, rawW, null, 0.35, cap, true);
      /* Per-bin base profile keeps the snow bottom glued to the real curved/stepped surface
       * (rounded capsule/composer, occluded ground gap) instead of a flat shelf line. */
      var baseArr = new Float64Array(rawLen + 2);
      for (var bb = 0; bb < rawLen + 2; bb++) baseArr[bb] = baseY;
      if (pile.baseProfile) {
        /* Keep the exact per-bin base value: feet/wheels sample floorAt() from the same bin-centre
         * values, so smoothing here would push the snow bottom off the physical support by >1px
         * on steep rounded ends. Foot endpoints reuse the adjacent bin value (no extrapolation). */
        for (var bb2 = 0; bb2 < rawLen; bb2++) baseArr[bb2 + 1] = pile.baseProfile[segStart + bb2];
        baseArr[0] = baseArr[1]; baseArr[rawLen + 1] = baseArr[rawLen];
      }
      /* Include tapered zero-height foot endpoints at the outer edges of the run
       * unless the run touches a solid shelf boundary where height continues. */
      var taperL = segStart > first;
      var taperR = segEnd < end;
      var leftFoot = Math.max(leftEdge, binLeft(segStart));
      var rightFoot = Math.min(rightEdge, binRight(segEnd - 1));
      var nodeCount = rawLen + 2;
      /* 雪堤列的填充底（bankFill）：带体要一路画到平地面，否则抬升的堤线下面镂空。未建堤（bankFill 缺）时不出 fb。 */
      var fillArr = null;
      if (pile.bankFill) {
        fillArr = new Float64Array(rawLen + 2);
        for (var fb0 = 0; fb0 < rawLen + 2; fb0++) fillArr[fb0] = baseY;
        for (var fb1 = 0; fb1 < rawLen; fb1++) { var fv = pile.bankFill[segStart + fb1]; fillArr[fb1 + 1] = Number.isFinite(fv) ? fv : baseArr[fb1 + 1]; }
        fillArr[0] = fillArr[1]; fillArr[rawLen + 1] = fillArr[rawLen];
      }
      var xs = new Float64Array(nodeCount);
      var ys = new Float64Array(nodeCount);
      var bs = Float64Array.from(baseArr);
      var fs = fillArr ? Float64Array.from(fillArr) : null;
      var idx = 0;
      xs[idx] = leftFoot; ys[idx] = taperL ? 0 : smoothH[0]; idx++;
      for (var r2 = 0; r2 < rawLen; r2++) {
        var bl = Math.max(leftEdge, binLeft(segStart + r2));
        var br = Math.min(rightEdge, binRight(segStart + r2));
        xs[idx] = (bl + br) * 0.5;
        ys[idx] = smoothH[r2];
        idx++;
      }
      xs[idx] = rightFoot; ys[idx] = taperR ? 0 : smoothH[rawLen - 1]; idx++;
      /* Guard strictly increasing xs（idx＝实际节点数：含上面可能追加的两个封口裙节点） */
      var cleanN = 0;
      for (var c = 0; c < idx; c++) {
        if (cleanN === 0 || xs[c] > xs[cleanN - 1] + 1e-4) {
          xs[cleanN] = xs[c]; ys[cleanN] = ys[c]; bs[cleanN] = bs[c]; if (fs) fs[cleanN] = fs[c];
          cleanN++;
        } else {
          ys[cleanN - 1] = Math.max(ys[cleanN - 1], ys[c]);
        }
      }
      if (cleanN < 2) continue;
      var tangents = raxSnowPchipTangents(xs, ys, null, cleanN);
      var pts = [];
      var evalOut = { x: 0, h: 0, slope: 0 };
      /* Node-aligned base lookup (piecewise-linear over surviving nodes).
       * SnowFX（主线程每帧预算）：采样点的 x 单调不减（每段按 k/sub 递增、段间 x 递增），二分查找换成只向前走的游标——
       * 停在同一个区间 [cursor, cursor+1]（xs[cursor] ≤ x ＜ xs[cursor+1]，xs 严格递增故区间唯一），插值式逐位不变。
       * 游标越过了 x（调用顺序不是递增时）就从头上重走，结果不变。 */
      var baseNodes = bs.subarray(0, cleanN), fillNodes = fs ? fs.subarray(0, cleanN) : null, cursor = 0;
      function nodeAt(nodes, x) {
        if (!nodes) return baseY;
        if (x <= xs[0]) return nodes[0];
        if (x >= xs[cleanN - 1]) return nodes[cleanN - 1];
        if (x < xs[cursor]) cursor = 0;
        while (cursor + 2 < cleanN && xs[cursor + 1] <= x) cursor++;
        var lo = cursor, hi = cursor + 1;
        var t = (x - xs[lo]) / Math.max(1e-6, xs[hi] - xs[lo]);
        return nodes[lo] + (nodes[hi] - nodes[lo]) * t;
      }
      function baseAt(x) { return nodeAt(baseNodes, x); }
      function fillAt(x) { return nodeAt(fillNodes, x); }
      for (var s = 0; s < cleanN - 1; s++) {
        var x0 = xs[s], y0 = ys[s], m0 = tangents[s];
        var x1 = xs[s + 1], y1 = ys[s + 1], m1 = tangents[s + 1];
        var dx = x1 - x0;
        /* Estimate cubic midpoint chord error vs linear segment to pick subdivision count */
        /* SnowFX v2：细分只由节点间距决定（≤3.5px 一段，与高度无关）——PCHIP 是 C1 连续的，这个步长下
         * 线性插值误差远小于 1px；拓扑因此不随高度起伏变化，索引缓冲可以按拓扑版本复用（见 mesh）。 */
        var sub = Math.min(6, Math.max(1, Math.ceil(dx / 3.5)));
        if (usedVerts + sub + 2 > vertBudget) sub = 1;
        for (var k = 0; k < sub; k++) {
          raxSnowEvalPchip(x0, y0, m0, x1, y1, m1, k / sub, evalOut);
          pts.push({ x: evalOut.x, h: evalOut.h, slope: evalOut.slope, base: baseAt(evalOut.x), fb: fillNodes ? fillAt(evalOut.x) : undefined });
          usedVerts++;
        }
      }
      raxSnowEvalPchip(xs[cleanN - 2], ys[cleanN - 2], tangents[cleanN - 2], xs[cleanN - 1], ys[cleanN - 1], tangents[cleanN - 1], 1, evalOut);
      pts.push({ x: evalOut.x, h: evalOut.h, slope: evalOut.slope, base: baseAt(evalOut.x), fb: fillNodes ? fillAt(evalOut.x) : undefined });
      usedVerts++;
      segments.push({ baseY: baseY, originX: pile.x0, points: pts, role: pile.role || null });
    }
  }

  if (pile.baseProfile && !pile.raised) {
    processShelf(pile.x0, pile.x1, pile.baseY);
  } else if (!pile.raised) {
    processShelf(pile.x0, pile.x1, pile.baseY);
  } else {
    var l = Math.max(pile.x0, Math.min(pile.x1, pile.raised.left));
    var r = Math.max(pile.x0, Math.min(pile.x1, pile.raised.right));
    processShelf(pile.x0, l, pile.baseY);
    processShelf(l, r, pile.raised.y);
    processShelf(r, pile.x1, pile.baseY);
  }
  return segments;
}

/* Diagnostic helper for regression tests: compute max |displayH - physicalLinearH| across all samples. */
function raxSnowMeasureContourError(pile, segments) {
  var maxErr = 0, worstX = 0;
  var heights = pile.heights, count = heights.length;
  var centers = new Float64Array(count);
  for (var i = 0; i < count; i++) {
    var l = pile.binEdges ? pile.binEdges[i][0] : pile.x0 + i * pile.binWidth;
    var r = pile.binEdges ? pile.binEdges[i][1] : (i === count - 1 ? pile.x1 : pile.x0 + (i + 1) * pile.binWidth);
    centers[i] = (l + r) * 0.5;
  }
  function physAt(x) {
    if (x <= centers[0]) return heights[0];
    if (x >= centers[count - 1]) return heights[count - 1];
    var lo = 0, hi = count - 1;
    while (lo + 1 < hi) {
      var mid = (lo + hi) >>> 1;
      if (centers[mid] <= x) lo = mid; else hi = mid;
    }
    var t = (x - centers[lo]) / Math.max(1e-6, centers[hi] - centers[lo]);
    return heights[lo] + (heights[hi] - heights[lo]) * t;
  }
  for (var s = 0; s < segments.length; s++) {
    var pts = segments[s].points;
    for (var i = 1; i < pts.length - 1; i++) {
      var px = pts[i].x;
      /* Skip decorative outer foot taper bridging into an empty/cleared bin */
      var hiIdx = 0;
      while (hiIdx < count && centers[hiIdx] < px) hiIdx++;
      if ((hiIdx < count && heights[hiIdx] <= 0.02) || (hiIdx > 0 && heights[hiIdx - 1] <= 0.02)) continue;
      var err = Math.abs(pts[i].h - physAt(px));
      if (err > maxErr) { maxErr = err; worstX = px; }
    }
  }
  return { maxErr: maxErr, worstX: worstX };
}

/* ---- 铲车前的程序化卷浪（SnowFX 5.2 R2 复核）----
 * MPM 补丁不在画面上时（卸雪、抬斗、补丁之间的空档）铲斗前的雪浪由程序化几何顶上。旧写法是一块纯白楔形
 * （后坡一段二次曲线、前坡一段二次曲线），负载满时 93×53px，读作一张白纸。改成「卷浪」：后坡贴铲斗陡升 →
 * 波峰靠后 → 唇部向前下方卷（悬挑）→ 前坡凹着落地；再叠三层明暗（前坡背光面冷灰、铲斗接触处更暗、波峰亮边）
 * 与两道层理。卸雪时 pour→1：唇部再往前伸、往下压（雪从斗口往前泻）。
 * 这里只给控制点与一个后端无关的画法（适配器出 mv／q／l／close／fill／stroke／dot），两条后端（42 的 Pixi、
 * 11 的 Canvas2D）喂各自的适配器——同一份几何、同一组颜色。坐标：u＝铲刃前方的距离、h＝离地高度（向上为正）。 */
var RAX_SNOW_PLOW_WAVE_LOOK = { top: 0xfcfcfc, mid: 0xd8e3ef, contact: 0x6f86a5, edge: 0xc7d9f5,
  topCss: "rgb(252,252,252)", midCss: "rgb(216,227,239)", contactCss: "rgb(111,134,165)", edgeCss: "rgb(199,217,245)" };
function raxSnowPlowWaveShape(wm, pour, t) {
  var w = Math.max(0, Number.isFinite(wm) ? wm : 0), p = Math.max(0, Math.min(1, Number.isFinite(pour) ? pour : 0)), tt = Number.isFinite(t) ? t : 0;
  var ww = 18 + w * 1.5, wh = (5 + w * 0.72) * (0.8 + 0.5 * Math.min(1, w / 24));   /* 宽高随负载（与 R2 之前同式） */
  var x0 = 37, reach = ww * (1 + 0.22 * p);
  /* SnowFX 5.2 R4.1 · 自然雪峰：R2 的卷浪是一段光滑的穹顶——波峰之后控制点几乎水平，重载时（93×53px）顶上是一段平台、贴铲斗一面
   * 是直壁，读作「平顶整块」。现在轮廓是「铲斗 → 背肩鼓包 → 波峰 → 前鼓包 → 唇部（悬挑）→ 前坡脚」，并叠三个慢变频的起伏
   * （互质频率、固定相位，只依赖 t）：波峰高度与位置、唇部伸缩、背肩鼓包各自摆动，幅度随负载从 1% 升到 8%（轻载时几乎不动）。
   * 同一 t 形状唯一（确定）；相邻两帧连续（没有跳变）。t 缺省 0＝不带起伏的静态轮廓。 */
  var heavy = Math.min(1, w / 30), amp = 0.01 + 0.07 * heavy;
  var k1 = 0.6 * Math.sin(tt * 2.1) + 0.4 * Math.sin(tt * 3.7 + 1.3), k2 = Math.sin(tt * 2.9 + 0.7), k3 = Math.sin(tt * 1.7 + 2.1);
  return { ww: ww, wh: wh, x0: x0, mass: w, pour: p, t: tt, amp: amp,
    sx: x0 + (0.09 + k3 * amp * 0.5) * ww, sy: wh * (0.70 + k3 * amp),               /* 背肩：贴铲斗陡升之后的第一个鼓包（低于波峰，顶不成平台） */
    cx: x0 + (0.32 + k1 * amp * 0.6) * ww, cy: wh * (1 + k1 * amp * 0.8),            /* 波峰：靠铲斗一侧，前后摆、高低起伏 */
    lx: x0 + (0.60 + k2 * amp * 0.5) * ww, ly: wh * (0.74 + k2 * amp * 0.9) * (1 - 0.10 * p),   /* 前鼓包 */
    tipX: x0 + reach * (1 + k2 * amp * 0.8), tipY: wh * (0.40 - 0.16 * p) * (1 + k2 * amp * 1.5), /* 唇部：卸雪时更远更低 */
    footX: x0 + reach + 0.04 * ww };
}
/* 画法：a＝适配器。固定 ≤11 次绘制调用（体 1 填 1 描、前坡阴影 1 填、铲斗接触 1 填、波峰亮边 1 描、层理 2 描、雪雾 ≤3 点）。
 * 体的路径签名 m q q q q q l z（铲斗→背肩→波峰→前鼓包→唇部→前坡脚→回铲斗）。 */
function raxSnowPlowWaveDraw(a, s, fade) {
  var f = Math.max(0, Math.min(1, Number.isFinite(fade) ? fade : 1)), x0 = s.x0, ww = s.ww, wh = s.wh;
  var cx = s.cx, cy = s.cy, sx = s.sx, sy = s.sy, lx = s.lx, ly = s.ly, tx = s.tipX, ty = s.tipY, fx = s.footX;
  function back() { a.begin(); a.mv(x0, 0); a.q(x0 + 0.01 * ww, 0.45 * wh, sx, sy); a.q(sx + 0.06 * ww, sy + 0.20 * wh, cx, cy); }   /* 铲斗 → 背肩 → 波峰 */
  function crest() { a.q(cx + 0.15 * ww, (cy + ly) * 0.5 - 0.10 * wh, lx, ly); a.q(lx + 0.12 * ww, ly - 0.02 * wh, tx, ty); }   /* 波峰 → 鞍部 → 前鼓包 → 唇部（悬挑）：两个峰、中间凹下去，不成平台 */
  function under() { a.q(tx - 0.10 * ww, ty * 0.35, fx, 0); }                                                                        /* 唇部 → 前坡脚（凹） */
  /* 体 */
  back(); crest(); under(); a.l(x0, 0); a.close();
  a.fill("top", 0.97 * f);
  /* 前坡背光面：从波峰前下方起、沿唇部到底 */
  a.begin(); a.mv(cx + 0.10 * ww, 0.52 * wh); a.q(cx + 0.34 * ww, 0.70 * wh, tx, ty); under(); a.l(cx + 0.10 * ww, 0); a.close();
  a.fill("mid", 0.62 * f);
  /* 铲斗接触处：斗壁前的雪被压实，压一道更深 */
  a.begin(); a.mv(x0, 0); a.q(x0 + 0.01 * ww, 0.36 * wh, x0 + 0.06 * ww, 0.64 * wh); a.q(x0 + 0.16 * ww, 0.30 * wh, x0 + 0.18 * ww, 0); a.close();
  a.fill("contact", 0.36 * f);
  /* 层理：两道极淡的沉积线 */
  a.begin(); a.mv(x0 + 0.14 * ww, 0.30 * wh); a.q(x0 + 0.45 * ww, 0.36 * wh, x0 + 0.78 * ww, 0.22 * wh); a.stroke("mid", 0.16 * f, 0.6);
  a.begin(); a.mv(x0 + 0.12 * ww, 0.52 * wh); a.q(x0 + 0.40 * ww, 0.60 * wh, x0 + 0.60 * ww, 0.50 * wh); a.stroke("mid", 0.16 * f, 0.6);
  /* 波峰亮边＋整体冷色描边 */
  back(); crest(); a.stroke("top", 0.85 * f, 1.1);
  back(); crest(); under(); a.l(x0, 0); a.close(); a.stroke("edge", 0.7 * f, 0.6);
  /* 雪雾：唇外三粒（负载大时才有） */
  if (s.mass > 14) {
    a.dot(tx + 0.05 * ww, ty + 0.10 * wh, 1.4, "top", 0.55 * f);
    a.dot(tx + 0.105 * ww, ty + 0.03 * wh, 1.15, "top", 0.45 * f);
    a.dot(tx + 0.16 * ww, ty - 0.04 * wh, 0.9, "top", 0.35 * f);
  }
}
/* 卸雪进度 → 卷浪前倾度：卸雪时随 vmT 升到 1，抬斗时随抬升回落。 */
function raxSnowPlowWavePour(plow) {
  if (!plow) return 0;
  var t = Number.isFinite(plow.vmT) ? Math.max(0, Math.min(1, plow.vmT)) : 0;
  if (plow.vm === "unloading") return Math.min(1, t * 1.6);
  if (plow.vm === "lifting") return Math.max(0, 1 - t * 2);
  return 0;
}

/* ---- 接触阴影（SnowFX v2 · CP2b · S5）----
 * 轮、树根、雪人底球、滚球、伙伴的脚压在它们真实的支撑线上：坐标直接取自快照与 zuSnowPlowPose，
 * 不另做一套着地推算。所有落点共用一张 32×16 的软椭圆小纹理（GPU 侧由 40-scene-assets 烘焙成
 * "shadow.soft"，Canvas2D 侧用同一个绘制函数画进一张复用的小画布）。 */
var RAX_SNOW_CONTACT_LOOK = {
  dark: { tint: 0x1b2b4a, rgb: "27,43,74", alpha: 0.30 },
  light: { tint: 0x6f87a6, rgb: "111,135,166", alpha: 0.22 }
};

/* 树的落点与缩放：Canvas2D、GPU 与接触清单三处原本各写一份，收成一处。 */
function raxSnowTreePose(tree, rect) {
  var wantScale = tree.scale || (0.84 * (1 + (tree.growth || 0) * 0.14));
  var sc = Math.min(wantScale, Math.max(0.28, (rect.height - 6) / 86), Math.max(0.28, (rect.width - 4) / 58));
  return { x: Math.max(rect.x + 28 * sc, Math.min(rect.x + rect.width - 28 * sc, tree.x)), sc: sc };
}

/* 落点清单：往复用的 `out` 里写 [x, y, 半宽, 半高, 强度] 并返回它（零每帧分配）。 */
function raxSnowContactList(snapshot, host, out) {
  out.length = 0;
  var surfaces = (host && host.surfaces) || [];
  function rectOf(region) { var s = surfaces[region]; return s ? s.rect : null; }
  function push(x, y, hw, hh, k) {
    if (Number.isFinite(x) && Number.isFinite(y) && hw > 0.5 && hh > 0.25 && k > 0.01) out.push([x, y, hw, hh, k]);
  }
  var plow = snapshot.plow;
  if (plow && rectOf(plow.region)) {
    var pose = zuSnowPlowPose(plow, (snapshot.piles && snapshot.piles[plow.region]) || null, rectOf(plow.region));
    push(pose.ax, pose.ay, 8 * pose.size, 2.2 * pose.size, 1);
    push(pose.bx, pose.by, 8 * pose.size, 2.2 * pose.size, 1);
  }
  (snapshot.trees || []).forEach(function (tree) {
    var rect = rectOf(tree.region);
    if (!rect || rect.width < 18) return;
    var tp = raxSnowTreePose(tree, rect);
    push(tp.x, tree.baseY, 20 * tp.sc, 4 * tp.sc, tree.removingT > 0 ? Math.max(0, 1 - tree.removingT / 0.24) : 1);
  });
  (snapshot.snowmen || []).forEach(function (man) {
    var r0 = man.masses && man.masses.length ? Math.sqrt(man.masses[0] / (Math.PI * 0.7)) : 0;
    push(man.x, man.bottomY + r0, r0 * 0.95, r0 * 0.26, 1);
  });
  (snapshot.balls || []).forEach(function (ball) { push(ball.x, ball.y + ball.radius, ball.radius * 0.95, ball.radius * 0.26, 1); });
  (snapshot.buddies || []).forEach(function (b) {
    if (b.falling || b.climbing || (b.wallSide || 0) !== 0) return;   /* 爬梯的人脚不落地，不投影 */
    var hop = b.hopY || 0, sc = Number.isFinite(b.scale) && b.scale > 0 ? b.scale : 1;
    var lift = Math.max(0, Math.min(1, 1 - hop / 48));
    push(b.x, b.y, (13 + (1 - lift) * 5) * sc, 3.2 * sc, lift * lift);
  });
  return out;
}

/* 软椭圆本体（白色，GPU 用 tint 上色；Canvas2D 传 rgb 串直接烘进小画布）。 */
function raxSnowPaintShadowSprite(c, w, h, rgb) {
  var solid = "rgba(" + (rgb || "255,255,255") + ",";
  c.save();
  c.translate(w * 0.5, h * 0.5);
  c.scale(1, h / w);
  c.beginPath();
  c.arc(0, 0, w * 0.5, 0, Math.PI * 2);
  if (typeof c.createRadialGradient === "function") {
    var g = c.createRadialGradient(0, 0, 0, 0, 0, w * 0.5);
    g.addColorStop(0, solid + "1)");
    g.addColorStop(0.55, solid + "0.72)");
    g.addColorStop(1, solid + "0)");
    c.fillStyle = g;
  } else c.fillStyle = solid + "0.5)";
  c.fill();
  c.restore();
}

/* Canvas2D 侧的共用小画布：同一文档、同一颜色只建一次。 */
var raxSnowShadowCanvases = typeof WeakMap === "function" ? new WeakMap() : null;
var raxSnowShadowCanvasFallback = null;
function raxSnowShadowCanvas(doc, appearance) {
  var look = RAX_SNOW_CONTACT_LOOK[appearance === "light" ? "light" : "dark"];
  var key = look.rgb, entry = raxSnowShadowCanvases ? raxSnowShadowCanvases.get(doc) : raxSnowShadowCanvasFallback;
  if (entry && entry[key]) return entry[key];
  var cv = doc.createElement("canvas"), res = 2;
  cv.width = 32 * res; cv.height = 16 * res;
  var c = cv.getContext("2d");
  c.scale(res, res);
  raxSnowPaintShadowSprite(c, 32, 16, key);
  entry = entry || {};
  entry[key] = cv;
  if (raxSnowShadowCanvases) raxSnowShadowCanvases.set(doc, entry); else raxSnowShadowCanvasFallback = entry;
  return cv;
}

/* SnowFX 4.1 · 照片级降雪配色（真机复看后的修正）：粉雪是冷白，不是 SnowTale 参考实现的「暖白芯＋金色光晕」——
 * 后者在深色主题上就是一片发黄的光点（用户基线截图里的样子）。两个后端同取这组值。 */
/* SnowFX 5.2 R3：外圈 halo／edge 从蓝灰 (205,226,250)／(214,234,252) 提到近白 (224,237,252)／(234,243,254)——雪片贴图 0.85R 处
 * 只剩三成 alpha 的那一圈是蓝灰，与远层灰 tint 相乘后在暗底上就是灰絮的边。两个后端同取这组值。 */
var RAX_SNOW_POWDER = { core: [252, 253, 255], mid: [240, 247, 255], halo: [224, 237, 252], edge: [234, 243, 254] };
function raxSnowPowderRgba(key, alpha) { var c = RAX_SNOW_POWDER[key]; return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + Math.max(0, Math.min(1, alpha)).toFixed(3) + ")"; }

/* SnowFX 4.1 · F11：脚印清单——与接触阴影同形 [x, y, rx, ry, alpha]，两个后端追加进同一张阴影缓冲后画
 * （共用 shadow.soft 纹理，零新增资源）。寿命内 alpha 线性淡出；面不在快照里或该列无雪则不出。 */
function raxSnowFootprintList(snapshot, out) {
  var marks = snapshot && snapshot.footprints, clock = snapshot && snapshot.clock, piles = snapshot && snapshot.piles;
  if (!marks || !marks.length || !piles) return 0;
  var n0 = out.length;
  for (var i = 0; i < marks.length; i++) {
    var m = marks[i], pile = piles[m.region];
    if (!pile || !pile.heights || !pile.binEdges) continue;
    var age = Math.max(0, clock - m.t0), fade = 1 - age / m.life;
    if (!(fade > 0)) continue;
    /* binEdges 有序：二分找落点所在列（旧版逐列线性扫，64 印 × 600 列＝每帧上万次比较）。 */
    var edges = pile.binEdges, lo = 0, hi = edges.length - 1, b = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >>> 1;
      if (m.x < edges[mid][0]) hi = mid - 1;
      else if (m.x >= edges[mid][1]) lo = mid + 1;
      else { b = mid; break; }
    }
    if (b < 0) continue;
    var h = pile.heights[b];
    if (!(h > 0.5)) continue;
    /* 1.3.2 后段：dx／dy＝左右脚交替偏移、rx／ry＝按物种脚宽折算的印面（0 退回 4.2×1.7 旧印）——
     * 印子跟脚走，不再全是同一个中心点（用户：印子和雪人的脚对不上）。
     * 1.3.2 后段再软化：alpha 0.55→0.24——印迹是浅灰压痕，几枚交叠也不再发黑成泥点（用户：黑色的东西太丑）。 */
    out.push([m.x + (Number.isFinite(m.dx) ? m.dx : 0), pile.baseY - h + 0.6 + (Number.isFinite(m.dy) ? m.dy : 0),
      Number.isFinite(m.rx) && m.rx > 0.5 ? m.rx : 4.2, Number.isFinite(m.ry) && m.ry > 0.5 ? m.ry : 1.7, 0.24 * fade]);
  }
  return out.length - n0;
}

/* ── SnowFX 5.2（P0-01）：MPM patch 局部坐标 → 世界坐标，两条渲染后端的唯一换算入口 ──
 * positions 是紧凑 [x0,y0,x1,y1,…]（CPU 与 GPU 回读同格式）；域高读视图自带的 patchHeight（求解器地面），
 * 任何后端不得再硬编码 56。往 out 里写 [x, y] 并返回它；两条后端同步画完即弃，共用下面这一份暂存。 */
var RAX_SNOW_PATCH_WORLD = [0, 0];
function raxSnowPatchToWorld(patch, i, out) {
  out[0] = patch.x0 + patch.positions[i * 2];
  out[1] = patch.floorY - patch.patchHeight + patch.positions[i * 2 + 1];
  return out;
}

/* ── SnowFX 5.2 · 连续雪浪：MPM 材料点 → 逐列连续轮廓（两条绘制后端共用同一份几何）──
 * 旧画法是「每个材料点一个小方块」：点距 5px、每列 1–8 层，看上去是一把散点。这里按 5px 列（＝布点间距）分箱：
 *   · body＝实体轮廓：列高按质量折算（雪堆的质量单位是 CSS 像素面积×密度，新雪 ρ=1 → 高＝质量/列宽），
 *     再用「列内最高点＋2px」封顶——实体不会高于真实材料点；
 *   · crest＝雪尖：列内最高点（相邻三列取最高）到实体面之间的松散部分，最多高出实体 10px，孤立的飞点立不起高塔；
 *   · loose＝实体高/雪尖高：点比质量摊得更高（飞溅、松散）→ 小于 1。
 * 每个点代表一列宽 bin 的雪：质量按与相邻列的重叠长度摊开——列与点错位时不会一行高一行低。
 * 输出全部是世界（承载面局部）坐标：xs 列中心、body／crest 顶线 y、ground 地面。没有材料的列高度为 0。
 * 复用同一份输出对象，不逐帧分配。 */
var RAX_SNOW_WAVE_BIN = 5, RAX_SNOW_WAVE_COLS = 40;
var RAX_SNOW_WAVE_COLM = new Float64Array(RAX_SNOW_WAVE_COLS), RAX_SNOW_WAVE_COLHI = new Float64Array(RAX_SNOW_WAVE_COLS);
var RAX_SNOW_WAVE = { n: 0, bin: RAX_SNOW_WAVE_BIN, xs: new Float32Array(RAX_SNOW_WAVE_COLS), body: new Float32Array(RAX_SNOW_WAVE_COLS),
  crest: new Float32Array(RAX_SNOW_WAVE_COLS), loose: new Float32Array(RAX_SNOW_WAVE_COLS), ground: 0, solid: false };
/* 轮廓里「有实体」的判据：至少一列的实体高过这个值（px）。渲染端只在有实体时才算雪浪在画面上——补丁尾部
 * 所有点都已转交铲斗时轮廓是空的，这时程序化雪浪必须顶上（第二轮审查：每个补丁末尾有 15–24 帧空轮廓）。 */
var RAX_SNOW_WAVE_SOLID_PX = 0.75;
/* SnowFX 5.2 R2（P1-01）：调用方在 out.contrib 里给一个 Uint8Array(count) 时，逐点标记「这个材料点进入了最终几何」
 * ——实体列里的点，以及立起雪尖的那个列内最高点；车后的、越界的、落在空列里的点不标。回报契约（48）据此数
 * contributingPointCount。不给 contrib 时这段零开销，轮廓逐位同旧实现。 */
var RAX_SNOW_WAVE_COLOF = new Int16Array(1024), RAX_SNOW_WAVE_TOPIDX = new Int16Array(RAX_SNOW_WAVE_COLS);
function raxSnowWaveOutline(patch, out) {
  out = out || RAX_SNOW_WAVE;
  out.solid = false;
  var pos = patch.positions, mass = patch.masses, n = Math.min(patch.count | 0, 1024);
  var bin = RAX_SNOW_WAVE_BIN, cols = Math.min(RAX_SNOW_WAVE_COLS, Math.ceil((patch.x1 - patch.x0) / bin)), half = bin / 2;
  /* 防御：窗口不是有限数（坏视图）时给空轮廓——否则 n＝NaN，路径函数的列循环永远到不了终点。 */
  if (!(cols >= 2) || !Number.isFinite(patch.floorY) || !Number.isFinite(patch.x0) || !pos) { out.n = 0; out.bin = bin; return out; }
  /* 局部 y 向下、地面在 ly＝patchHeight（世界 y＝floorY）；域顶（ly＝0）的世界 y＝floorY−patchHeight——
   * 与 raxSnowPatchToWorld 同一换算，域高只读视图自带的 patchHeight。 */
  var ground = patch.floorY, top = patch.floorY - patch.patchHeight, bladeX = patch.bladeX, bladeTan = patch.bladeTan || 0, bladeH = patch.bladeH || 26;
  var colM = RAX_SNOW_WAVE_COLM, colHi = RAX_SNOW_WAVE_COLHI, i, k, b;
  var contrib = out.contrib || null, colOf = RAX_SNOW_WAVE_COLOF, topIdx = RAX_SNOW_WAVE_TOPIDX;
  for (k = 0; k < cols; k++) { colM[k] = 0; colHi[k] = Infinity; }
  if (contrib) for (k = 0; k < cols; k++) topIdx[k] = -1;
  for (i = 0; i < n; i++) {
    var lx = pos[i * 2], ly = pos[i * 2 + 1];
    /* SnowFX 5.2 R2 对抗审阅（性能轮缺陷 1）：贡献点标记逐帧重算——只置位不清零时，上一帧贡献、本帧被铲面剔除或移出窗口的点
     * 会把旧标记带进本帧回报（一维回退三条路径的 contributingPointCount 偏高，P1-01「进入最终几何的点数」口径不成立）。 */
    if (contrib) { colOf[i] = -1; contrib[i] = 0; }
    if (!(lx >= -half && lx < cols * bin + half) || !Number.isFinite(ly)) continue;
    /* 车后（铲面背后）的材料点已转交铲斗，不再画成落在地上的雪——与 18 的记账同一条铲面线：沿斜面爬升的点
     * x 虽然小于铲刃，仍在雪浪里，照画（否则贴着铲斗的那一段雪浪缺一块）。 */
    if (Number.isFinite(bladeX)) {
      var faceX = bladeX - patch.dir * Math.min(Math.max(0, patch.patchHeight - ly), bladeH) * bladeTan;
      if (patch.dir * (lx - faceX) < 0) continue;
    }
    var c = Math.min(cols - 1, Math.max(0, (lx / bin) | 0)), wy = top + ly;   /* wy 越小越高 */
    if (contrib) colOf[i] = c;
    var mi = mass && Number.isFinite(mass[i]) ? mass[i] : 1;
    for (b = c - 1; b <= c + 1; b++) {
      if (b < 0 || b >= cols) continue;
      var overlap = Math.min(lx + half, (b + 1) * bin) - Math.max(lx - half, b * bin);
      if (overlap > 0) colM[b] += mi * overlap / bin;
    }
    if (wy < colHi[c]) { colHi[c] = wy; if (contrib) topIdx[c] = i; }
  }
  out.ground = ground; out.n = cols; out.bin = bin;
  for (k = 0; k < cols; k++) {
    var m = colM[k] * 0.5;   /* 三点 [1 2 1] 平滑：抹掉列间残余的锯齿，总质量不变 */
    if (k > 0) m += colM[k - 1] * 0.25;
    if (k + 1 < cols) m += colM[k + 1] * 0.25;
    var bodyH = m / bin, hi = Infinity;
    for (var s = -1; s <= 1; s++) { var ks = k + s; if (ks >= 0 && ks < cols && colHi[ks] < hi) hi = colHi[ks]; }
    var crestH = hi === Infinity ? 0 : Math.max(0, ground - hi);
    if (bodyH > crestH + 2) bodyH = crestH + 2;
    if (crestH > bodyH + 10) crestH = bodyH + 10;
    if (!(bodyH > 0.15)) { bodyH = 0; crestH = Math.min(crestH, 1.5); }   /* 没有质量的列：只剩一点雪尖 */
    out.xs[k] = patch.x0 + (k + 0.5) * bin;
    out.body[k] = ground - bodyH; out.crest[k] = ground - crestH;
    out.loose[k] = bodyH > 0.5 ? Math.max(0, Math.min(1, bodyH / Math.max(crestH, 0.5))) : 0;
    if (bodyH > RAX_SNOW_WAVE_SOLID_PX) out.solid = true;
  }
  if (contrib) {
    /* SnowFX 5.2 R2（P1-01）：实体列里的点都算；空列里只有立起雪尖的那个最高点算（雪尖取相邻三列的最高点）。 */
    for (i = 0; i < n; i++) {
      var ci = colOf[i];
      if (ci < 0) continue;
      var bHc = ground - out.body[ci], cHc = ground - out.crest[ci];
      if (bHc > 0.15) contrib[i] = 1;
      else if (cHc - bHc > 0.3 && (topIdx[ci] === i || (ci > 0 && topIdx[ci - 1] === i) || (ci + 1 < cols && topIdx[ci + 1] === i))) contrib[i] = 1;
    }
  }
  return out;
}
/* SnowFX 5.2 R2（P1-01）：一维轮廓的几何量——实体／雪尖的有效面积、实体段数、外接框。两条后端把这几个数连同
 * out.contrib 的点标记交给回报契约（48）：没有贡献的点、零面积、坐标不有限的帧不计有效提交。 */
var RAX_SNOW_WAVE_STATS = { solidArea: 0, crestArea: 0, contours: 0, points: 0, x0: 0, y0: 0, x1: 0, y1: 0 };
function raxSnowWaveOutlineStats(wave, out) {
  out = out || RAX_SNOW_WAVE_STATS;
  var n = wave.n, bin = wave.bin, solidArea = 0, crestArea = 0, contours = 0, inRun = false, k;
  var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (k = 0; k < n; k++) {
    var left = wave.xs[k] - bin / 2, bH = Math.max(0, wave.ground - wave.body[k]), cH = Math.max(bH, wave.ground - wave.crest[k]);
    if (bH > 0.15) { solidArea += bH * bin; if (!inRun) contours++; inRun = true; } else inRun = false;
    if (cH - bH > 0.3) crestArea += (cH - bH) * bin;
    if (bH > 0.15 || cH - bH > 0.3) {
      if (left < x0) x0 = left;
      if (left + bin > x1) x1 = left + bin;
      if (wave.ground - cH < y0) y0 = wave.ground - cH;
      if (wave.ground > y1) y1 = wave.ground;
    }
  }
  out.solidArea = solidArea; out.crestArea = crestArea; out.contours = contours; out.points = n;
  out.x0 = x0; out.y0 = y0; out.x1 = x1; out.y1 = y1;
  return out;
}
/* 轮廓 → 路径。path 是任意带 moveTo／lineTo／quadraticCurveTo／closePath 的对象（Pixi Graphics 与
 * CanvasRenderingContext2D 同签名），填充方式由各后端自己决定。part＝0 实体带（地面到实体顶线的闭合多边形），
 * part＝1 雪尖带（实体顶线与雪尖顶线之间的环带；两线贴合处零厚度）。 */
function raxSnowWavePath(path, wave, part) {
  var n = wave.n, bin = wave.bin, xs = wave.xs, left = xs[0] - bin / 2, right = xs[n - 1] + bin / 2;
  /* 沿顶线从 k0 列走到 k1 列（两个方向都行）：列间中点二次贝塞尔。循环按步数计——k !== k1 在 k1 非有限时永不成立。 */
  function edge(top, k0, k1) {
    var step = k1 > k0 ? 1 : -1, k, steps = Math.abs(k1 - k0);
    for (var t = 0; t < steps; t++) { k = k0 + t * step; path.quadraticCurveTo(xs[k], top[k], (xs[k] + xs[k + step]) / 2, (top[k] + top[k + step]) / 2); }
    path.quadraticCurveTo(xs[k1], top[k1], xs[k1] + step * bin / 2, top[k1]);
  }
  if (!(n >= 2) || !(Number.isFinite(left) && Number.isFinite(right) && Number.isFinite(wave.ground))) return path;
  /* 逐句调用、不链式：Pixi Graphics 的 moveTo 返回自身，CanvasRenderingContext2D 的返回 undefined。 */
  if (part === 1) {
    path.moveTo(left, wave.body[0]);
    edge(wave.crest, 0, n - 1);
    path.lineTo(right, wave.body[n - 1]);
    edge(wave.body, n - 1, 0);
    path.closePath();
  } else {
    path.moveTo(left, wave.ground);
    path.lineTo(left, wave.body[0]);
    edge(wave.body, 0, n - 1);
    path.lineTo(right, wave.ground);
    path.closePath();
  }
  return path;
}
/* 雪浪配色（两条后端同一组数值）：实体带取雪堆调色板的表层色（与雪堆网格同源，不再另写一组数），
 * 松散（loose 小）略透；雪尖带比表层再亮一档、更透；描边取冷蓝。颜色与 CSS 写法按外观缓存——活动期每帧都来问一次，
 * 不逐帧做 toString(16)（第三轮审查）；返回对象里的透明度随 loose 逐帧变，仍每帧新建。 */
var RAX_SNOW_WAVE_CREST_LIFT = 0.6, RAX_SNOW_WAVE_EDGE = 0xc7d9f5, RAX_SNOW_WAVE_COLORS = {};
function raxSnowWaveColor(light) {
  var key = light ? "light" : "dark";
  if (!RAX_SNOW_WAVE_COLORS[key]) {
    var top = RAX_SNOW_PILE_PALETTES[key].top, channel = function (v) { return Math.round(255 * Math.max(0, Math.min(1, v))); };
    var lift = function (v) { return channel(v + (1 - v) * RAX_SNOW_WAVE_CREST_LIFT); };
    var body = (channel(top[0]) << 16) | (channel(top[1]) << 8) | channel(top[2]);
    var crest = (lift(top[0]) << 16) | (lift(top[1]) << 8) | lift(top[2]);
    RAX_SNOW_WAVE_COLORS[key] = { body: body, bodyCss: "#" + body.toString(16), crest: crest, crestCss: "#" + crest.toString(16),
      edge: RAX_SNOW_WAVE_EDGE, edgeCss: "#" + RAX_SNOW_WAVE_EDGE.toString(16) };
  }
  return RAX_SNOW_WAVE_COLORS[key];
}
function raxSnowWavePaint(wave, light) {
  var looseSum = 0, looseN = 0, hasCrest = false, k;
  for (k = 0; k < wave.n; k++) {
    if (wave.loose[k] > 0) { looseSum += wave.loose[k]; looseN++; }
    if (wave.crest[k] < wave.body[k] - 0.3) hasCrest = true;
  }
  var c = raxSnowWaveColor(light);
  return { hasCrest: hasCrest, solid: wave.solid !== false, body: c.body, bodyCss: c.bodyCss, bodyAlpha: 0.80 + 0.16 * (looseN ? looseSum / looseN : 1),
    crest: c.crest, crestCss: c.crestCss, crestAlpha: 0.5, edge: c.edge, edgeCss: c.edgeCss, edgeAlpha: 0.55 };
}

/* ── SnowFX 4.1 · F5：两个绘制后端共用的风场衍生量（风本身来自模拟的 wind()，这里只做映射） ── */
/* 围巾尾摆：自身摆动＋随风偏（px）。GPU（42）与 Canvas2D（11）同式，同一时刻相位一致。 */
function raxSnowScarfSwing(wind, t, id) {
  var bias = wind && Number.isFinite(wind.x) ? Math.max(-5, Math.min(5, wind.x * 0.035)) : 0;
  return Math.sin(t * 3.5 + id) * 1.2 + bias;
}
/* ── SnowFX 4.1 · F2：降雪景深的共享映射（两条后端同一组数值，只允许光栅差异） ── */
/* 连续归一化深度 z：三段折线（远 0.5–8px 渐暗带轻虚焦、中 8–16px 清晰、近 16–28px 大颗明显虚焦），
 * 节点 (0.5,0) (8,0.35) (16,0.65) (28,1)——逐片连续、单调不减，无档位开关。 */
var RAX_SNOW_FLAKE_Z_NODES = [[0.5, 0], [8, 0.35], [16, 0.65], [28, 1]];
function raxSnowFlakeZ(diam) {
  var d = Number.isFinite(diam) ? diam : 0, nodes = RAX_SNOW_FLAKE_Z_NODES, i;
  if (d <= nodes[0][0]) return 0;
  for (i = 1; i < nodes.length; i++) {
    if (d <= nodes[i][0]) {
      var t = (d - nodes[i - 1][0]) / (nodes[i][0] - nodes[i - 1][0]);
      return nodes[i - 1][1] + (nodes[i][1] - nodes[i - 1][1]) * t;
    }
  }
  return 1;
}
/* 近层虚焦量（0..1）：直径 ≥14px 起连续过渡、22px 完全虚焦（旧阈值 22 一刀切，改 smoothstep 连续带；
 * alpha 与柔度都乘它，不是开关）。两条后端同式（39 的 smoothstep 语义：t²(3−2t)）。 */
var RAX_SNOW_BOKEH_START = 14, RAX_SNOW_BOKEH_FULL = 22;
function raxSnowBokehAmount(diam) {
  var d = Number.isFinite(diam) ? diam : 0;
  if (d <= RAX_SNOW_BOKEH_START) return 0;
  if (d >= RAX_SNOW_BOKEH_FULL) return 1;
  var t = (d - RAX_SNOW_BOKEH_START) / (RAX_SNOW_BOKEH_FULL - RAX_SNOW_BOKEH_START);
  return t * t * (3 - 2 * t);
}
/* 虚焦子帧档位：变体 0＝最虚（柔盘＋亮环最重）、3＝最轻——大直径落 0，逐档过渡到 3。
 * GPU 用它选 bokeh 子帧；Canvas2D 用 raxSnowBokehAmount 缩放柔盘半径与 alpha（光栅差异允许）。 */
function raxSnowBokehTier(amount) {
  return 3 - Math.max(0, Math.min(3, Math.floor((Number.isFinite(amount) ? amount : 0) * 4)));
}
/* 拖影长度档：速度 ≥330 px/s 用长档（tier 0）、否则短档（tier 1）。两条后端同一分档。 */
var RAX_SNOW_STREAK_SPEED = 170, RAX_SNOW_STREAK_LONG = 330;
function raxSnowStreakTier(speed) {
  return (Number.isFinite(speed) ? speed : 0) >= RAX_SNOW_STREAK_LONG ? 0 : 1;
}
/* 近层拖影的拉伸倍数：速度 ≥170 px/s 才拖影，随速度连续加长（GPU 实例批拉伸 scaleX 即可，零额外成本）。 */
function raxSnowStreakStretch(speed) {
  return 1 + Math.max(0, Math.min(1.2, ((Number.isFinite(speed) ? speed : 0) - 170) / 380));
}
/* 相邻帧位移 → 每片雪花的实际速度估计（GPU 与 Canvas2D 共用；track 是调用方持有的复用状态）。
 * 下标对齐快照：数量变了或测出的速度不合理（横速超摆动范围、竖速不在下落区间）就保留上次速度，
 * 不让换下标的那一帧产生错误方向的拖影闪烁。返回复用的 [vx0, vy0, vx1, …] 扁平数组。 */
function raxSnowFlakeMotion(track, flakes, dt) {
  var n = flakes.length, i;
  if (!(dt > 0) || !n) { track.seen = false; return track.out && track.out.length >= 2 ? track.out : (track.out = new Float64Array(2)); }
  if (!track.x || track.x.length < n) {
    var cap = Math.max(64, n * 2);
    track.x = new Float64Array(cap); track.y = new Float64Array(cap);
    track.vx = new Float64Array(cap); track.vy = new Float64Array(cap);
    track.out = new Float64Array(cap * 2); track.n = 0; track.seen = false;
  }
  for (i = 0; i < n; i++) {
    var f = flakes[i], ok = track.seen && track.n === n;
    if (ok) {
      var mvx = (f.x - track.x[i]) / dt, mvy = (f.y - track.y[i]) / dt;
      if (Number.isFinite(mvx) && Number.isFinite(mvy) && Math.abs(mvx) <= 350 && mvy >= -60 && mvy <= 800) {
        track.vx[i] = track.vx[i] * 0.5 + mvx * 0.5;
        track.vy[i] = track.vy[i] * 0.5 + mvy * 0.5;
      }
    }
    track.out[i * 2] = track.vx[i]; track.out[i * 2 + 1] = track.vy[i];
    track.x[i] = f.x; track.y[i] = f.y;
  }
  track.n = n; track.seen = true;
  return track.out;
}
/* ── SnowFX 4.1 · F4：极光带（预烘焙小纹理＋≤3 层缓慢横移，参数由 age/seed 决定，两条后端共用） ── */
function raxSnowPaintAuroraBand(c, w, h) {
  var seed = 90210;
  function rnd() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
  var stripes = [], n = 7, i;
  for (i = 0; i <= n; i++) stripes.push(0.35 + rnd() * 0.65);
  function stripeAt(x) {
    var t = (x / w) * n, i0 = Math.floor(t), f = t - i0;
    f = f * f * (3 - 2 * f);
    var a = stripes[Math.min(n, i0)], b = stripes[Math.min(n, i0 + 1)];
    return a + (b - a) * f;
  }
  for (var x = 0; x < w; x += 2) {
    var g = c.createLinearGradient(0, 0, 0, h), s = stripeAt(x + 1);
    g.addColorStop(0, "rgba(92,245,199,0)");
    g.addColorStop(0.45, "rgba(92,235,205," + (0.34 * s).toFixed(3) + ")");
    g.addColorStop(0.75, "rgba(58,196,178," + (0.16 * s).toFixed(3) + ")");
    g.addColorStop(1, "rgba(46,160,170,0)");
    c.fillStyle = g;
    c.fillRect(x, 0, 2, h);
  }
  var rim = c.createLinearGradient(0, h * 0.28, 0, h * 0.5);
  rim.addColorStop(0, "rgba(180,255,225,0)");
  rim.addColorStop(0.5, "rgba(180,255,225,0.12)");
  rim.addColorStop(1, "rgba(180,255,225,0)");
  c.fillStyle = rim;
  c.fillRect(0, h * 0.28, w, h * 0.22);
}
/* 极光带第 b 层（0..2）的位姿：横移随 age 循环、alpha 随寿命渐隐；seed 缺失时用 region+age 推。
 * GPU（42）与 Canvas2D（11）画同一个矩形。 */
function raxSnowAuroraBandPose(au, b) {
  var sd = Number.isFinite(au.seed) ? au.seed : (au.region || 0) * 7.3 + au.age * 1.7 + 3.1;
  var dir = raxSnowHash(sd) < 0.5 ? -1 : 1;
  return {
    drift: ((au.age * (7 + b * 3.5) * dir) % 46 + 46) % 46 - 23,
    w: 96 + b * 26, h: 40 + b * 8, dy: -26 + b * 9,
    tilt: (raxSnowHash(sd + b * 1.37) - 0.5) * 0.24,
    alpha: Math.max(0, 0.30 * (1 - au.age / au.life) * (1 - b * 0.22))
  };
}
function raxSnowAuroraCanvas(doc) {
  var entry = raxSnowShadowCanvases ? raxSnowShadowCanvases.get(doc) : raxSnowShadowCanvasFallback;
  if (entry && entry.__aurora) return entry.__aurora;
  var cv = doc.createElement("canvas");
  cv.width = 256; cv.height = 128;
  raxSnowPaintAuroraBand(cv.getContext("2d"), 256, 128);
  entry = entry || {};
  entry.__aurora = cv;
  if (raxSnowShadowCanvases) raxSnowShadowCanvases.set(doc, entry); else raxSnowShadowCanvasFallback = entry;
  return cv;
}
/* ── SnowFX 4.1 · F13：低层局部雪雾的共享强度（0..1）与雾条位图 ── */
/* 共享密度：优先 simulation.fogDensity(x)（缺失时用 pile 高度归一化），再按 readingZones 落进
 * 底部雾条带的比例压低（阅读区上方不降清晰度）。两条后端同一份强度。 */
function raxSnowFogStrength(simulation, host, snapshot, vw, vh) {
  var strength = 0;
  var fogFn = simulation && typeof simulation.fogDensity === "function" ? simulation.fogDensity : null;
  if (fogFn) {
    for (var sx = 1; sx <= 3; sx++) {
      var v = fogFn((sx / 4) * vw);
      strength += Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
    strength /= 3;
  } else if (snapshot && snapshot.piles && snapshot.piles.length) {
    var sum = 0, wsum = 0;
    for (var pi = 0; pi < snapshot.piles.length; pi++) {
      var pl = snapshot.piles[pi], hs = pl && pl.heights;
      if (!hs || !hs.length) continue;
      var local = 0;
      for (var hi = 0; hi < hs.length; hi++) local += hs[hi];
      local /= hs.length;
      var depth = Number.isFinite(pl.maxDepth) && pl.maxDepth > 0 ? pl.maxDepth : 24;
      var wgt = Math.min(1, (pl.x1 - pl.x0) / Math.max(1, vw));
      sum += Math.min(1, local / Math.max(1, depth)) * 1.6 * wgt; wsum += wgt;
    }
    strength = wsum > 0 ? Math.min(1, sum / wsum) : 0;
  }
  var covered = 0;
  var zones = (host && host.readingZones) || [];
  var bandTop = vh - 52;
  for (var rz = 0; rz < zones.length; rz++) {
    var q = zones[rz];
    if (q.y + q.height > bandTop) covered += Math.min(q.width || 0, vw);
  }
  if (covered > 0) strength *= Math.max(0, 1 - Math.min(1, covered / Math.max(1, vw)) * 0.8);
  return Math.max(0, Math.min(1, strength));
}
function raxSnowPaintFogBar(c, w, h) {
  /* 雾体色取 39 调色板的中段色（浅色主题的 pal.mid），上限 alpha 由调用方控制 */
  var seed = 47571;
  function rnd() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
  var mid = RAX_SNOW_PILE_PALETTES.light.mid;
  var rgb = Math.round(mid[0] * 255) + "," + Math.round(mid[1] * 255) + "," + Math.round(mid[2] * 255);
  var g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "rgba(" + rgb + ",0)");
  g.addColorStop(0.6, "rgba(" + rgb + ",0.5)");
  g.addColorStop(1, "rgba(" + rgb + ",0.78)");
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  for (var i = 0; i < 9; i++) {
    var cx = w * (i + 0.2 + rnd() * 0.6) / 9, r = h * (0.5 + rnd() * 0.5);
    var lobe = c.createRadialGradient(cx, h, 0, cx, h, r);
    lobe.addColorStop(0, "rgba(" + rgb + ",0.30)");
    lobe.addColorStop(1, "rgba(" + rgb + ",0)");
    c.fillStyle = lobe;
    c.fillRect(cx - r, h - r, r * 2, r);
  }
}
function raxSnowFogCanvas(doc) {
  var entry = raxSnowShadowCanvases ? raxSnowShadowCanvases.get(doc) : raxSnowShadowCanvasFallback;
  if (entry && entry.__fog) return entry.__fog;
  var cv = doc.createElement("canvas");
  cv.width = 256; cv.height = 36;
  raxSnowPaintFogBar(cv.getContext("2d"), 256, 36);
  entry = entry || {};
  entry.__fog = cv;
  if (raxSnowShadowCanvases) raxSnowShadowCanvases.set(doc, entry); else raxSnowShadowCanvasFallback = entry;
  return cv;
}
/* 流星尘埃：每 0.06s 一颗、共 14 颗、各 0.5s 淡出缩小；抖动用首见位置做种子的确定性哈希，逐帧稳定。
 * 第 k 颗还没出生或已死返回 null。GPU 与 Canvas2D 同一份数值。 */
function raxSnowHash(seed) { var v = Math.sin(seed * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); }
function raxSnowMeteorDustAt(meteor, origin, vel, k) {
  var life = meteor.age - 0.06 * (k + 1);
  if (!(life >= 0) || life >= 0.5) return null;
  var s = origin.x * 7.13 + origin.y * 3.71 + k * 1.618, gone = life / 0.5;
  return { x: meteor.x - vel.x * life + (raxSnowHash(s + 0.31) - 0.5) * 8, y: meteor.y - vel.y * life + (raxSnowHash(s + 0.57) - 0.5) * 8,
    r: (1.4 + raxSnowHash(s + 0.83) * 1.4) * (1 - 0.8 * gone), alpha: (1 - gone), golden: raxSnowHash(s) < 0.5 };
}

/* ── SnowFX 4.1 · F15-a：新装饰（冰棱／路灯／篝火）两条后端共享的位图与位姿 ──
 * GPU 侧用 40-scene-assets 烘的同名贴图（lamp.post／icicle.edge／fire.pit，几何在此逐字镜像）；
 * Canvas2D 侧用同一套绘制函数烘进小画布（与接触阴影／极光带同一模式：WeakMap 按 doc 缓存）。
 * 冰棱的裁剪窗：整条 icicle.edge（48×22）挂七枚，取三枚相互分开的针（逻辑 x 11／25／39、半宽 5，
 * 2x 图集里是像素中心 22／50／78）——两端各至多 3 枚，长度由物理按该端雪面高度 0.3–1.0 倍给出。 */
var RAX_SNOW_ICICLE_NEEDLE_PX = [22, 50, 78];   /* 2x 图集里的针中心像素；裁剪窗 ±10px、全高 44px */
function raxSnowPaintLampPost(c, w, h) {
  c.translate(13, 62);
  c.fillStyle = "rgba(38,44,54,1)"; c.fillRect(-2, -58, 4, 58);
  c.fillStyle = "rgba(56,64,78,1)"; c.fillRect(-2, -58, 1.6, 58);
  c.beginPath(); c.ellipse(0, 0, 7, 2.6, 0, 0, Math.PI * 2); c.fillStyle = "rgba(30,35,44,1)"; c.fill();
  c.beginPath(); c.moveTo(-6.5, -58); c.quadraticCurveTo(0, -66, 6.5, -58); c.closePath(); c.fillStyle = "rgba(38,44,54,1)"; c.fill();
  c.beginPath(); c.arc(0, -56.5, 4.6, 0, Math.PI * 2); c.fillStyle = "rgba(255,214,120,1)"; c.fill();
  c.fillStyle = "rgba(255,244,205,1)"; c.beginPath(); c.arc(-1.2, -57.6, 1.8, 0, Math.PI * 2); c.fill();
  /* Fluffy rounded snow cap resting on the lamp hood */
  c.fillStyle = "rgba(246,250,255,0.96)";
  c.beginPath(); c.moveTo(-6.2, -59.0); c.quadraticCurveTo(-2.5, -66.0, 1.2, -64.8); c.quadraticCurveTo(4.2, -65.2, 6.2, -59.0);
  c.quadraticCurveTo(0, -61.2, -6.2, -59.0); c.closePath(); c.fill();
  c.strokeStyle = "rgba(220,234,248,0.65)"; c.lineWidth = 0.6; c.stroke();
}
function raxSnowPaintIcicleStrip(c, w, h) {
  c.translate(24, 0);
  function icicle(x, len, wd) {
    var g = c.createLinearGradient(0, 0, 0, len);
    g.addColorStop(0, "rgba(214,234,248,0.95)");
    g.addColorStop(0.55, "rgba(168,206,232,0.8)");
    g.addColorStop(1, "rgba(196,228,246,0.05)");
    c.fillStyle = g;
    c.beginPath(); c.moveTo(x - wd, 0); c.quadraticCurveTo(x - wd * 0.4, len * 0.55, x, len);
    c.quadraticCurveTo(x + wd * 0.4, len * 0.55, x + wd, 0); c.closePath(); c.fill();
    c.strokeStyle = "rgba(240,250,255,0.7)"; c.lineWidth = 0.7;
    c.beginPath(); c.moveTo(x - wd * 0.55, 0.5); c.quadraticCurveTo(x - wd * 0.2, len * 0.45, x - 0.4, len - 1.2); c.stroke();
  }
  [-19, -13, -6, 1, 8, 15, 20].forEach(function (x, i) { icicle(x, 7 + ((i * 5) % 4) * 3.2 + (i % 3) * 1.4, 2.1 + (i % 2) * 0.8); });
}
function raxSnowPaintFirePit(c, w, h) {
  c.translate(15, 16);
  for (var s = 0; s < 7; s++) {
    var a = (s / 7) * Math.PI * 2;
    c.fillStyle = s % 2 ? "rgba(96,102,116,1)" : "rgba(118,124,138,1)";
    c.beginPath(); c.arc(Math.cos(a) * 10.5, Math.sin(a) * 3.4 - 1.5, 2.6, 0, Math.PI * 2); c.fill();
  }
  c.strokeStyle = "rgba(112,64,33,1)"; c.lineWidth = 3; c.lineCap = "round";
  c.beginPath(); c.moveTo(-6.5, -1); c.lineTo(6.5, -3.5); c.moveTo(-6, -4); c.lineTo(6, -0.8); c.stroke();
  c.fillStyle = "rgba(255,158,64,0.9)"; c.beginPath(); c.arc(0, -3, 2.6, 0, Math.PI * 2); c.fill();
}
/* Canvas2D 侧的装饰位图缓存：与接触阴影共用 raxSnowShadowCanvases 的 WeakMap（2x Retina）。 */
function raxSnowDecorCanvas(doc, key, w, h, paint) {
  var entry = raxSnowShadowCanvases ? raxSnowShadowCanvases.get(doc) : raxSnowShadowCanvasFallback;
  if (entry && entry[key]) return entry[key];
  var cv = doc.createElement("canvas"), res = 2;
  cv.width = Math.max(1, w * res); cv.height = Math.max(1, h * res);
  var c = cv.getContext("2d");
  c.scale(res, res);
  paint(c, w, h);
  entry = entry || {};
  entry[key] = cv;
  if (raxSnowShadowCanvases) raxSnowShadowCanvases.set(doc, entry); else raxSnowShadowCanvasFallback = entry;
  return cv;
}
function raxSnowLampCanvas(doc) { return raxSnowDecorCanvas(doc, "__lamp", 26, 64, raxSnowPaintLampPost); }
function raxSnowIcicleCanvas(doc) { return raxSnowDecorCanvas(doc, "__icicle", 48, 22, raxSnowPaintIcicleStrip); }
function raxSnowFireCanvas(doc) { return raxSnowDecorCanvas(doc, "__fire", 30, 18, raxSnowPaintFirePit); }
/* 篝火的火光明暗与烟：两条后端同一份数值，时钟取快照自带的模拟钟（snapshot.clock），不新建 ticker。
 * flicker ∈ [0.78, 1.0]；烟 3 粒循环上升（先起后灭），熄灭时调用方直接不画。 */
function raxSnowFireFlicker(clock) { return 0.78 + 0.22 * (0.5 + 0.5 * Math.sin(clock * 2.1)); }
function raxSnowCampfireSmoke(cf, clock, k) {
  var phase = ((clock * 0.22 + k / 3) % 1 + 1) % 1;
  var ramp = phase < 0.08 ? phase / 0.08 : 1;
  return { x: cf.x + Math.sin(phase * 6.6 + k * 2.1) * 3.5, y: cf.y - 10 - phase * 30, r: 2.6 + phase * 4.6, alpha: (1 - phase) * ramp * 0.4 };
}
/* SnowFX 4.1 · F15-a：fox／rabbit 的 Canvas2D 图纸（格式同 00-winter-shapes：origin 在脚底、y 向上；
 * 部件坐标取自 40-scene-assets 的 buddyDefs 逐字换算——tail 的 tailAt 偏移折进 back，feet/身体/前腿
 * 按「低位椭圆＝feet、大椭圆＝body、围巾与腿＝front」拆分）。00-winter-shapes 不在包内可改清单里，
 * GPU 侧直接用 buddyDefs，Canvas2D 侧经 11-render 的回退读这张表。 */
var RAX_SNOW_BUDDY_SHAPES_EXTRA = {
  fox: {
    back: [["e", -14, 5, 10, 13, "O", 0.5], ["e", -16.5, 1.5, 5, 7, "F", 0.5]],
    feet: [["e", -6, 3, 8, 5.5, "O"], ["e", 6, 3, 8, 5.5, "O"]],
    body: [["e", 0, 10, 21, 16, "O"], ["e", 1.5, 13, 10, 9, "F"]],
    front: [["r", 2, 17, 16, 4.5, 2.2, "K"], ["r", -4, 13, 4.2, 8.5, 2, "K", 0.2]],
    paw: { at: [7, 11], parts: [["e", 3, -2, 7.5, 5, "O"]] },
    head: { at: [2, 25], parts: [["e", -8, 9, 5, 9, "O", 0.5], ["e", 10.5, 9, 4.4, 8, "O", -0.6], ["e", 0, 0, 20, 17.5, "O"], ["e", 3, 2.5, 11, 7.5, "F"],
      ["c", -3.4, -2.4, 2.3, "K"], ["c", 7.2, -2.4, 2.3, "K"], ["c", 0.2, 1.2, 1.4, "K"], ["c", 6.4, 1.2, 1.4, "K"],
      ["p", "F", ["m", 7.5, 3.4], ["l", 11, 5.6], ["l", 7.2, 6.2]]] }
  },
  rabbit: {
    back: [],
    feet: [["e", -5.5, 3.5, 8, 5.5, "F"], ["e", 6, 3.5, 8, 5.5, "F"]],
    body: [["e", 0, 11, 20, 17, "F"], ["e", 1.5, 14, 9, 8, "S"]],
    front: [["r", 2, 18, 16, 4.5, 2.2, "R"], ["r", -4, 14, 4.2, 8.5, 2, "S", 0.2]],
    paw: { at: [6, 13], parts: [["e", 3, -2, 7.5, 5, "F"]] },
    head: { at: [1, 26], parts: [["e", -7.5, 12, 4.2, 11, "F", 0.35], ["e", 8, 12.5, 4, 10.5, "F", -0.5], ["e", -7.2, 12.6, 2.2, 6.5, "C", 0.35], ["e", 7.8, 13, 2, 6.2, "C", -0.5], ["e", 0, 0, 19, 17.5, "F"], ["e", 3.5, 2.5, 10.5, 7, "S"],
      ["c", -3.2, -2.2, 2.2, "K"], ["c", 7, -2.2, 2.2, "K"], ["c", 0.2, 1.4, 1.3, "K"], ["c", 6.2, 1.4, 1.3, "K"],
      ["p", "C", ["m", -6.5, 6.5], ["q", -4, 9.5, -2.5, 6.8]], ["p", "C", ["m", 8.5, 6.5], ["q", 6.5, 9.5, 5, 6.8]]] }
  }
};

/* W2·A04（02-S2「削减不可见飞屑」）：承载面完全遮挡判定。返回与 surfaces 对齐的布尔数组——该面的矩形被
 * 它自带的 occluders 完全盖住（区域削减后无剩余）→ true：落在这种面上的飞屑不可见，不进绘制批次
 * （物理计数保留，遮挡撤掉即自动回来）。削减遍历与 05-host 的 subtract 同型；片数超 128 视为无法判定，
 * 一律 false（宁可多画，不用遮挡猜错去减可见性）。纯函数：只读输入，每帧每后端各算一次。 */
function raxSnowSurfaceOcclusion(surfaces) {
  var flags = [], list = surfaces || [];
  for (var i = 0; i < list.length; i++) {
    var s = list[i], r = s && s.rect, occ = s && s.occluders;
    if (!r || !occ || !occ.length) { flags.push(false); continue; }
    var pieces = [{ x: r.x, y: r.y, right: r.x + r.width, bottom: r.y + r.height }], bail = false;
    for (var k = 0; k < occ.length && pieces.length && !bail; k++) {
      var o = occ[k], next = [];
      for (var n = 0; n < pieces.length; n++) {
        var box = pieces[n];
        var left = Math.max(box.x, o.x), top = Math.max(box.y, o.y);
        var right = Math.min(box.right, o.x + o.width), bottom = Math.min(box.bottom, o.y + o.height);
        if (!(right > left && bottom > top)) { next.push(box); continue; }
        if (top > box.y) next.push({ x: box.x, y: box.y, right: box.right, bottom: top });
        if (bottom < box.bottom) next.push({ x: box.x, y: bottom, right: box.right, bottom: box.bottom });
        if (left > box.x) next.push({ x: box.x, y: top, right: left, bottom: bottom });
        if (right < box.right) next.push({ x: right, y: top, right: box.right, bottom: bottom });
        if (next.length > 128) { bail = true; break; }
      }
      pieces = next;
    }
    flags.push(!bail && pieces.length === 0);
  }
  return flags;
}

/* W2·A04（IF §7 渲染快照；A03 发布、本侧消费）：实体意图快照 → 绘制清单。entities 缺席＝返回 null
 * （两个后端都走既有路径，行为一个字节不变）。在场时：hidden 的实体不进清单（渲染层只消费快照）；
 * 其余实体的 species／x／y／facing 覆盖物理快照同 id 项，其余姿态字段沿物理值；A03 未列出的物理伙伴
 * 照旧画（快照允许不完整，不丢实体）；物理缺席的实体按缺省姿态入列（交接替身也能画）。纯函数、每帧一次。
 * W4·A04：pose（{hopY,tilt,pawSwing,scaleX,scaleY}，A03 快照规范）有限值时逐字段覆盖物理姿态；
 * state（意图态枚举）原样带出——两个后端用它做「接近→动作→反馈→恢复」的可见姿态（原创补帧在渲染层）。 */
function raxSnowEntityDrawList(snapshot) {
  var entities = snapshot && Array.isArray(snapshot.entities) ? snapshot.entities : null;
  if (!entities || !entities.length) return null;
  var phys = snapshot.buddies || [], overlay = Object.create(null), hidden = Object.create(null), i;
  for (i = 0; i < entities.length; i++) {
    var en = entities[i];
    if (!en || (typeof en.id !== "string" && typeof en.id !== "number")) continue;
    if (en.hidden === true) hidden[en.id] = true; else overlay[en.id] = en;
  }
  var list = [], claimed = Object.create(null);
  for (i = 0; i < phys.length; i++) {
    var b = phys[i], en2 = overlay[b.id];
    claimed[b.id] = true;
    if (hidden[b.id] === true) continue;   /* hidden 优先：物理还在也不画 */
    if (en2) {
      var pose = en2.pose && typeof en2.pose === "object" ? en2.pose : null;
      list.push({
        id: b.id, kind: typeof en2.species === "string" ? en2.species : b.kind,
        x: Number.isFinite(en2.x) ? en2.x : b.x, y: Number.isFinite(en2.y) ? en2.y : b.y,
        dir: Number.isFinite(en2.facing) ? (en2.facing < 0 ? -1 : 1) : b.dir,
        idx: b.idx, region: b.region, scale: b.scale,
        hopY: pose && Number.isFinite(pose.hopY) ? pose.hopY : b.hopY,
        tilt: pose && Number.isFinite(pose.tilt) ? pose.tilt : b.tilt,
        pawSwing: pose && Number.isFinite(pose.pawSwing) ? pose.pawSwing : b.pawSwing,
        scaleX: pose && Number.isFinite(pose.scaleX) ? pose.scaleX : b.scaleX,
        scaleY: pose && Number.isFinite(pose.scaleY) ? pose.scaleY : b.scaleY,
        wallSide: b.wallSide, hasParachute: b.hasParachute,
        spinT: b.spinT, spinDur: b.spinDur, falling: b.falling, climbing: b.climbing, walking: b.walking, carriedGift: b.carriedGift,
        state: typeof en2.state === "string" ? en2.state : null
      });
    } else list.push(b);
  }
  for (i = 0; i < entities.length; i++) {
    var en3 = entities[i];
    if (!en3 || en3.hidden === true || claimed[en3.id] === true) continue;
    if (typeof en3.id !== "string" && typeof en3.id !== "number") continue;
    var pose3 = en3.pose && typeof en3.pose === "object" ? en3.pose : null;
    list.push({ id: en3.id, kind: typeof en3.species === "string" ? en3.species : null,
      x: Number.isFinite(en3.x) ? en3.x : 0, y: Number.isFinite(en3.y) ? en3.y : 0,
      dir: Number.isFinite(en3.facing) ? (en3.facing < 0 ? -1 : 1) : 1,
      idx: 0, region: -1, scale: 1,
      hopY: pose3 && Number.isFinite(pose3.hopY) ? pose3.hopY : 0,
      tilt: pose3 && Number.isFinite(pose3.tilt) ? pose3.tilt : 0,
      pawSwing: pose3 && Number.isFinite(pose3.pawSwing) ? pose3.pawSwing : 0,
      scaleX: pose3 && Number.isFinite(pose3.scaleX) ? pose3.scaleX : 1,
      scaleY: pose3 && Number.isFinite(pose3.scaleY) ? pose3.scaleY : 1,
      wallSide: 0, hasParachute: false, spinT: 0, spinDur: 0, falling: false, climbing: false, walking: false, carriedGift: null,
      state: typeof en3.state === "string" ? en3.state : null });
  }
  return { list: list, hidden: hidden };
}

/* ── 2.1 W4·A04「雪景细节与交互」表现层共享件（IF-v2 §G 的 snowDetail；A03 加键、本侧消费） ──
 * 全部是加法件：legacy（缺键／未知值）一个字节都不改变既有表现；rich 叠加本波细节；
 * simple 只保留远／中两层与基础材质。纯函数＋调用方持有状态，无模块态、无副作用。 */

/* snowDetail 设置键的渲染侧解析：只有 "rich"／"simple" 识别为自身，其余（缺键、legacy、旧包未迁移）
 * 一律回 legacy＝现行材质与表现。两条后端与 15 的接线同一份判定。 */
function raxSnowDetailLevel(value) {
  return value === "rich" || value === "simple" ? value : "legacy";
}

/* ── 前景层（第四层）：偶发大虚焦雪片，限制在视口边缘、同时最多 2 片 ──
 * 纯表现层：不进物理、不进质量账本、不写快照；风取模拟 wind()，落地只出几粒碎雪点。
 * 状态机确定性（LCG 种子固定），两条后端同一份推进，测试可用假时钟逐步喂。 */
var RAX_SNOW_FG_MAX = 2;
var RAX_SNOW_FG_MARGIN = 0.15;        /* 只在左右 15% 边缘带出片 */
var RAX_SNOW_FG_DIAM = [24, 34];      /* 完全虚焦带（≥22px），再大超出 RAX_FLAKE_Z 归一范围 */
var RAX_SNOW_FG_ALPHA = 0.30;         /* 大虚焦的能量上限（bokeh 压制后仍要淡） */
var RAX_SNOW_FG_CRUMBS = 3;
/* 前景层状态：调用方每后端持有一份（42 的场景闭包／11 的渲染器闭包）。 */
function raxSnowForegroundCreate() {
  return { flakes: [], crumbs: [], seed: 0x51ed270b, nextAt: 2.2, clock: 0 };
}
function raxSnowFgRand(st) {
  st.seed = (Math.imul(st.seed, 1664525) + 1013904223) >>> 0;
  return st.seed / 4294967296;
}
/* 区域淡出权重：与既有飞屑的 hardZones 剔除／readingZones 羽化同一套几何口径——
 * 只消费矩形数组（host.hardZones／host.readingZones），绝不读文本内容。 */
function raxSnowFgZoneFade(zones, x, y, feather) {
  if (!zones || !zones.length) return 1;
  var minD = Infinity;
  for (var i = 0; i < zones.length; i++) {
    var q = zones[i];
    if (!q || !Number.isFinite(q.x)) continue;
    var dx = Math.max(q.x - x, x - (q.x + (q.width || 0)));
    var dy = Math.max(q.y - y, y - (q.y + (q.height || 0)));
    minD = Math.min(minD, dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy));
  }
  var t = Math.max(0, Math.min(1, minD / feather));
  return t * t * (3 - 2 * t);
}
/* 推进一步（dt 秒）。env：{ width, height, wind, tops: [{x0, x1, topAt(x)}], hard, reading, lights: [{x, y, r}] }。
 * 返回复用数组 st.flakes（每片 {x, y, diam, alpha, warm}）；落地写出 st.crumbs（寿命内点列），调用方画完即弃。 */
function raxSnowForegroundStep(st, dt, env) {
  st.clock += dt;
  var w = env && Number.isFinite(env.width) ? env.width : 1280, h = env && Number.isFinite(env.height) ? env.height : 745;
  var wind = env && Number.isFinite(env.wind) ? env.wind : 0;
  var i, f;
  /* 生成：最多 2 片；冷却 5.5–9.5s；只在左右边缘带顶部入画，直径、横速、相位各自独立。 */
  if (st.flakes.length < RAX_SNOW_FG_MAX && st.clock >= st.nextAt) {
    var side = raxSnowFgRand(st) < 0.5 ? 0 : 1;
    st.flakes.push({
      x: side === 0 ? w * RAX_SNOW_FG_MARGIN * (0.25 + raxSnowFgRand(st) * 0.75) : w - w * RAX_SNOW_FG_MARGIN * (0.25 + raxSnowFgRand(st) * 0.75),
      y: -RAX_SNOW_FG_DIAM[1],
      diam: RAX_SNOW_FG_DIAM[0] + raxSnowFgRand(st) * (RAX_SNOW_FG_DIAM[1] - RAX_SNOW_FG_DIAM[0]),
      vy: Math.max(18, h * (0.055 + raxSnowFgRand(st) * 0.035)),   /* 视口高度成比例的慢雪（高视口也能在寿命内落地） */
      drift: (raxSnowFgRand(st) - 0.5) * 16,
      phase: raxSnowFgRand(st) * 6.2832,
      born: st.clock
    });
    st.nextAt = st.clock + 5.5 + raxSnowFgRand(st) * 4;
  }
  var crumbs = st.crumbs; crumbs.length = 0;
  /* 边缘带：片只能在左右 15%（含 20% 余量的淡出带）内存活——被风带进画面中部就在 0.6s 内淡出离场
   * （「前景限制在边缘」是硬约束，不靠运气）；26s 寿命上限兜底。 */
  var band = w * RAX_SNOW_FG_MARGIN * 1.7, bandL = band, bandR = w - band;   /* 淡出带内缘 ≈25%W：给风漂留出可感寿命 */
  for (i = st.flakes.length - 1; i >= 0; i--) {
    f = st.flakes[i];
    f.y += f.vy * dt;
    f.x += (wind * 0.14 + f.drift + Math.sin(st.clock * 0.9 + f.phase) * 7) * dt;
    var age = st.clock - f.born, fadeIn = Math.min(1, age / 1.1);
    if (!(f.x <= bandL || f.x >= bandR)) { if (f.leaving === undefined) f.leaving = st.clock; }
    else if (f.leaving !== undefined && (f.x <= bandL || f.x >= bandR)) f.leaving = undefined;   /* 风把它送回带内：撤销离场 */
    if (age > 26) { st.flakes.splice(i, 1); continue; }
    /* 落地：撞到任一承载面的雪面（topAt）就碎成雪屑并离场；出视口下沿同弃。 */
    var ground = Infinity;
    if (env && env.tops) for (var tp = 0; tp < env.tops.length; tp++) {
      var t0 = env.tops[tp];
      if (t0 && f.x >= t0.x0 && f.x <= t0.x1 && typeof t0.topAt === "function") {
        var ty = t0.topAt(f.x);
        if (Number.isFinite(ty)) ground = Math.min(ground, ty);
      }
    }
    var landed = f.y >= ground - f.diam * 0.18;
    var alpha = RAX_SNOW_FG_ALPHA * fadeIn;
    if (f.leaving !== undefined) alpha *= Math.max(0, 1 - (st.clock - f.leaving) / 0.6);
    alpha *= raxSnowFgZoneFade(env && env.reading, f.x, f.y, 16);
    if (env && env.hard && env.hard.length && raxSnowFgZoneFade(env.hard, f.x, f.y, 10) <= 0) alpha = 0;
    var warm = 0;
    if (env && env.lights) for (var li = 0; li < env.lights.length; li++) {
      var L = env.lights[li], ddx = f.x - L.x, ddy = f.y - L.y;
      var d2 = ddx * ddx + ddy * ddy, r = (L.r || 46) * (L.r || 46);
      if (d2 < r) warm = Math.max(warm, 1 - d2 / r);
    }
    f.alpha = alpha; f.warm = warm;
    if (landed) {
      if (alpha > 0.02 && env && env.tops) for (var c = 0; c < RAX_SNOW_FG_CRUMBS; c++) {
        crumbs.push({ x: f.x + (c - (RAX_SNOW_FG_CRUMBS - 1) / 2) * (f.diam * 0.16), y: ground - 2 - (c % 2) * 2.5, r: 1.1 + (c % 2) * 0.7 });
      }
      st.flakes.splice(i, 1);
      if (st.flakes.length === 0) st.nextAt = Math.min(st.nextAt, st.clock + 3.5 + raxSnowFgRand(st) * 3);
      continue;
    }
    if (f.y > h + f.diam || f.x < -f.diam * 2 || f.x > w + f.diam * 2) { st.flakes.splice(i, 1); continue; }
  }
  return st.flakes;
}
/* 雪面顶层细节点缀（rich 档）：稀疏晶闪＋顶部蓬松微起伏的高光点。世界锚定确定性哈希——
 * 同一雪面同一 x 的点不逐帧跳动（禁贴图漂移）；只读快照 heights（渲染借阅数组），不写。 */
var RAX_SNOW_ACCENT_SPACING = 96;   /* 每约 96px 一枚候选点，先 hash 再按高度门槛保留（稀疏） */
function raxSnowAccentRand(id, i, k) {   /* 世界锚定确定性哈希（本分片自有，不依赖 27 的种子族） */
  return raxSnowHash(id * 3.217 + i * 7.31 + k * 13.77);
}
function raxSnowSurfaceAccents(pile, out) {
  out.length = 0;
  if (!pile || !pile.heights || !pile.heights.length || !Number.isFinite(pile.x0) || !(pile.binWidth > 0)) return out;
  var n = pile.heights.length, id = pile.id !== undefined ? Math.abs(pile.id | 0) : Math.round(pile.x0);
  for (var i = 0; i < n; i++) {
    var h = pile.heights[i];
    if (!(h >= 7)) continue;
    var r1 = raxSnowAccentRand(id, i, 1);
    if (r1 > 0.22) continue;                       /* 约 22% 列保留：稀疏 */
    var x = pile.x0 + (i + r1) * pile.binWidth;
    var topY = (pile.baseProfile && Number.isFinite(pile.baseProfile[i]) ? pile.baseProfile[i] : pile.baseY) - h;
    var r2 = raxSnowAccentRand(id, i, 2);
    out.push({ x: x, y: topY + 1.2 + r2 * 2.4, kind: r2 < 0.34 ? "glint" : "fluff", ph: r1 * 6.2832, a: 0.16 + r2 * 0.22 });
  }
  return out;
}
/* ── 雪人闲置小动作（rich 档）：挥手／整理围巾／眨眼的有界相位（两条后端同一份数值） ──
 * 全部是「周期短窗」：窗口外严格回零（legacy 静止基线不受影响），窗口内幅度有界——测试可逐样本断言。 */
var RAX_SNOW_MAN_WAVE_PERIOD = 9.5, RAX_SNOW_MAN_WAVE_LEN = 1.6;
var RAX_SNOW_MAN_SCARF_PERIOD = 13.7, RAX_SNOW_MAN_SCARF_LEN = 1.25;
var RAX_SNOW_MAN_WAVE_AMP = 0.9;      /* 挥手臂的最大摆角（rad） */
var RAX_SNOW_MAN_SCARF_LIFT = 0.14;   /* 整理围巾时围巾尾的抬升（×R） */
function raxSnowManIdle(clock, id) {
  var wp = (clock + (id || 0) * 3.7) % RAX_SNOW_MAN_WAVE_PERIOD;
  var wave = wp < RAX_SNOW_MAN_WAVE_LEN ? Math.sin(wp / RAX_SNOW_MAN_WAVE_LEN * Math.PI) : 0;
  var sp = (clock + (id || 0) * 5.3) % RAX_SNOW_MAN_SCARF_PERIOD;
  var scarf = sp < RAX_SNOW_MAN_SCARF_LEN ? Math.sin(sp / RAX_SNOW_MAN_SCARF_LEN * Math.PI) : 0;
  return { wave: wave, waveSwing: wave * Math.sin(wp * 17), scarf: scarf };
}
