/* ── SnowFX 5.2 R2 · 雪面与丘层的 Canvas2D 画法（47-snow-paint-canvas） ──
 * 与 GPU（41／27）同一份几何与同一组材质常量（46-snow-material）：
 *   raxSnowPaintDuneLayerCanvas：背景／前景丘层（27 的派生轮廓 → raxSnowBuildPileSegments 的同一批节点
 *     ——两条后端的层轮廓逐点相同）。back 在主体雪面之前调、front 在主体与表面效果之后调（11 已预埋）。
 *   raxSnowPaintPilesCanvas：主体雪面的完整画法（11 的 zuThemePaintSnow 内联段的接替者，主代理换线）：
 *     旧画法正确的几何（terrain 列、堤列 fb、薄层、贴地接触带、顶缘亮边）之上加坡向＋曲率明暗、
 *     风纹（有界的路径填充，不做逐像素循环）、坡脚接触／投影带、新鲜断面色。
 * 约束：一帧 0 个逐列渐变；每段填充有界（≈20 次，全场景几十次、不过百）；一帧内世界坐标确定性
 * （风纹／断面位置由种子哈希决定，不逐帧抖动）。物理 Float64Array 只读。 */

/* 颜色小工具：通道数组 → css rgb；按 t 混两色；背景层的大气冷却乘子。 */
function raxSnowPaintRgb(c) { return "rgb(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + ")"; }
function raxSnowPaintMix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function raxSnowPaintMat() { return (typeof RAX_SNOW_MAT === "object" && RAX_SNOW_MAT) ? RAX_SNOW_MAT : null; }
function raxSnowPaintCool(c, cool) { return [c[0] * cool[0], c[1] * cool[1], c[2] * cool[2]]; }
/* 一条带：上缘沿 a→b（高度 topH），下缘沿 b→a 回到支撑线（高度 botH）；fb 在场时下缘落到填充底。 */
function raxSnowPaintBand(ctx, pts, a, b, topH, botH) {
  ctx.beginPath(); ctx.moveTo(pts[a].x, pts[a].base - topH(pts[a].h));
  for (var j = a + 1; j <= b; j++) ctx.lineTo(pts[j].x, pts[j].base - topH(pts[j].h));
  for (var k = b; k >= a; k--) { var p = pts[k]; ctx.lineTo(p.x, (p.fb === undefined ? p.base : p.fb) - botH(p.h)); }
  ctx.closePath(); ctx.fill();
}
function raxSnowPaintSmooth(e0, e1, x) { var u = (x - e0) / (e1 - e0); u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * (3 - 2 * u); }

/* ── 背景／前景丘层 ──
 * back：更远（色向中调靠拢＋大气冷却）、低对比、两个填充一块体一表带；
 * front：亮体＋坡向阴影＋微高光描边＋少量松散雪粒（确定性哈希定位）。 */
function raxSnowPaintDuneLayerCanvas(ctx, piles, light, which) {
  if (!piles || !piles.length || (which !== "back" && which !== "front")) return;
  if (typeof raxSnowDunePseudo !== "function" || typeof raxSnowBuildPileSegments !== "function") return;
  var mat = raxSnowPaintMat(), pal = RAX_SNOW_PILE_PALETTES[light ? "light" : "dark"];
  var la = mat ? mat.layer.backAlpha : 0.92;
  var cool = mat ? mat.layer.backCool : [0.94, 0.97, 1.05];
  var isBack = which === "back";
  var bodyCol, bandCol, shadeCol;
  if (isBack) {
    bodyCol = raxSnowPaintRgb(raxSnowPaintCool(raxSnowPaintMix(pal.bot, pal.mid, 0.55), cool));   /* 远处偏冷、对比低 */
    bandCol = raxSnowPaintRgb(raxSnowPaintCool(raxSnowPaintMix(pal.mid, pal.top, 0.35), cool));
    shadeCol = bodyCol;
  } else {
    bodyCol = raxSnowPaintRgb(raxSnowPaintMix(pal.top, [1, 1, 1], 0.22));                          /* 近处松散新雪更亮 */
    bandCol = raxSnowPaintRgb(pal.top);
    shadeCol = raxSnowPaintRgb(pal.contact);
  }
  for (var p = 0; p < piles.length; p++) {
    var pseudo = raxSnowDunePseudo(piles[p], which);
    if (!pseudo) continue;
    /* 分段按派生条目缓存：条目没换（主体与几何都没变）就不重建分段——静止雪面这两层每帧零工作。 */
    var cacheKey = isBack ? "segsBack" : "segsFront", derived = pseudo.derived;
    var segs = derived && derived[cacheKey] ? derived[cacheKey] : (derived ? (derived[cacheKey] = raxSnowBuildPileSegments(pseudo, 0, 1, 1200)) : raxSnowBuildPileSegments(pseudo, 0, 1, 1200)), s;
    for (s = 0; s < segs.length; s++) {
      var pts = segs[s].points;
      if (pts.length < 2) continue;
      var topOf = function (pt) { return pt.base - pt.h; };
      var h1 = function (h) { return h; }, hSub = function (h) { return Math.max(0, h - (isBack ? 6 : 3)); };
      var hFloor = function () { return 0; };
      ctx.fillStyle = bodyCol; ctx.globalAlpha = (isBack ? 0.9 : 0.96) * la;
      raxSnowPaintBand(ctx, pts, 0, pts.length - 1, h1, hFloor);
      ctx.fillStyle = bandCol; ctx.globalAlpha = (isBack ? 0.75 : 0.85) * la;
      raxSnowPaintBand(ctx, pts, 0, pts.length - 1, h1, hSub);
      if (isBack) continue;
      /* 前景的坡向阴影：下坡（背光）一侧压一条冷灰（≤2 个连段多边形）。 */
      var runA = -1, runW = 0, k, runs = 0;
      function flushLee(endK) {
        if (runA >= 0 && runs < 2) {
          runs++;
          ctx.fillStyle = shadeCol; ctx.globalAlpha = 0.07 * la;
          ctx.beginPath(); ctx.moveTo(pts[runA].x, topOf(pts[runA]));
          for (var q = runA + 1; q <= endK; q++) ctx.lineTo(pts[q].x, topOf(pts[q]));
          for (var q2 = endK; q2 >= runA; q2--) ctx.lineTo(pts[q2].x, topOf(pts[q2]) + Math.min(4, pts[q2].h));
          ctx.closePath(); ctx.fill();
        }
        runA = -1; runW = 0;
      }
      for (k = 0; k < pts.length; k++) {
        var lee = pts[k].h > 1 && (pts[k].slope || 0) < -0.06 ? 1 : 0;
        if (lee) { if (runA < 0) runA = k; runW = Math.max(runW, Math.min(1.2, -(pts[k].slope || 0))); }
        else if (runA >= 0) { flushLee(k - 1); }
        if (runs >= 2) break;
      }
      flushLee(Math.min(pts.length - 1, k - 1));
      /* 顶部微高光：沿前景脊线的细亮描边（一笔）。 */
      ctx.strokeStyle = bandCol; ctx.globalAlpha = 0.4 * la; ctx.lineWidth = 1;
      ctx.beginPath();
      var started = false;
      for (k = 0; k < pts.length; k++) {
        if (pts[k].h >= 1) { if (started) ctx.lineTo(pts[k].x, topOf(pts[k]) + 0.6); else { ctx.moveTo(pts[k].x, topOf(pts[k]) + 0.6); started = true; } }
        else started = false;
      }
      if (started) ctx.stroke();
      /* 少量松散雪粒：种子哈希定位（世界锚定、逐帧稳定），≤3 粒。 */
      var seed = typeof raxSnowDuneSeedOf === "function" ? raxSnowDuneSeedOf(String(pseudo.id || "f") + "|grain") : 17;
      ctx.fillStyle = bandCol;
      for (var g = 0; g < 3; g++) {
        var gi = Math.floor(raxSnowDuneRandOf(seed, g) * (pts.length - 1));
        var gp = pts[gi];
        if (!(gp.h > 1.5)) continue;
        ctx.globalAlpha = 0.4 * la;
        ctx.beginPath(); ctx.arc(gp.x + (raxSnowDuneRandOf(seed, 9 + g) - 0.5) * 6, topOf(gp) + 1.5, 0.9 + raxSnowDuneRandOf(seed, 20 + g) * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
}

/* ── 主体雪面（接替 11 的内联画法）──
 * look＝RAX_SNOW_MESH_LOOK[light?"light":"dark"]（调用方传入；缺省自取）。 */
function raxSnowPaintPilesCanvas(ctx, piles, light, look) {
  if (!piles || !piles.length) return;
  var mat = raxSnowPaintMat(), pal = RAX_SNOW_PILE_PALETTES[light ? "light" : "dark"];
  look = look || RAX_SNOW_MESH_LOOK[light ? "light" : "dark"];
  var DT = mat ? mat.depthTop : 5, DM = mat ? mat.depthMid : 16, DP = mat ? mat.depthPack : 14, DPF = mat ? mat.depthPackFar : 55;
  var THIN = mat ? mat.thin : 1.8, SHADE = mat ? mat.slopeShade : 0.11;
  var ct = mat ? mat.contact : { scale: 0.14, min: 2.0, max: 9.0, edge0: 0.8, edge1: 3.0 };
  var palTop = raxSnowPaintRgb(pal.top), palMid = raxSnowPaintRgb(pal.mid), palBot = raxSnowPaintRgb(pal.bot);
  var contactColor = raxSnowPaintRgb(pal.contact), shadeLight = "rgb(255,255,255)";
  var shadeDark = contactColor, pureWhite = raxSnowPaintRgb(raxSnowPaintMix(pal.top, [1, 1, 1], 0.92));
  /* 压实层的分档深度从 DPF 折算（单一来源：调 DPF 两后端一起动）。 */
  var PACK_TIERS = [[DP, Math.round(DPF * 0.44), 0.18], [Math.round(DPF * 0.44), Math.round(DPF * 0.62), 0.45], [Math.round(DPF * 0.62), 44, 0.73]];
  function depthToHeight(cap) { return function (h) { return Math.max(0, h - cap); }; }
  function thick(h) { return Math.max(THIN, h); }
  function contactH(h) { return Math.min(h, Math.min(Math.max(ct.min, h * ct.scale), ct.max)) * raxSnowPaintSmooth(ct.edge0, ct.edge1, h); }
  for (var pi = 0; pi < piles.length; pi++) {
    var pile = piles[pi];
    if (!pile || !pile.heights || !pile.heights.length) continue;
    var isDuneGround = pile.role === "ground";
    var cutArr = pile.freshCut && pile.freshCut.length === pile.heights.length ? pile.freshCut : null;
    var dzArr = pile.duneZone && pile.duneZone.length === pile.heights.length ? pile.duneZone : null;
    var segs = raxSnowBuildPileSegments(pile, 0, 1, 1200), si;
    for (si = 0; si < segs.length; si++) {
      var pts = segs[si].points, n = pts.length, i = 0;
      var terrain = function (pt) { return pt.h > 0.02 || (pt.fb !== undefined && pt.fb > pt.base); };
      while (i < n - 1) {
        while (i < n && !terrain(pts[i])) i++;
        if (i >= n - 1) break;
        var a = i;
        while (i < n && terrain(pts[i])) i++;
        var b = i - 1, maxH = 0, k;
        if (b <= a) continue;
        for (k = a; k <= b; k++) if (pts[k].h > maxH) maxH = pts[k].h;
        var cov = raxSnowPaintSmooth(0, 0.65, maxH), fade = Math.min(1, maxH / THIN);
        var topOf = function (pt) { return pt.base - pt.h; };
        /* 坡脚接触／投影带：段两端的落地点向内压一条贴地暗带（先画，雪体盖上来只露边缘）。≤2 次。 */
        if (isDuneGround) {
          ctx.fillStyle = contactColor; ctx.globalAlpha = 0.06 * pal.contactStrength;
          for (var side = 0; side < 2; side++) {
            var fe = side === 0 ? a : b, dir = side === 0 ? 1 : -1, span = 0;
            ctx.beginPath();
            ctx.moveTo(pts[fe].x, pts[fe].base + 0.6);
            for (k = fe; k >= a && k <= b; k += dir) {
              ctx.lineTo(pts[k].x, pts[k].base + 0.6);
              span += Math.abs(pts[k].x - (pts[k - dir] ? pts[k - dir].x : pts[k].x));
              if (span > 26) break;
            }
            for (var k2 = k - dir; k2 >= a && k2 <= b; k2 -= dir) ctx.lineTo(pts[k2].x, pts[k2].base + 2.2);
            ctx.closePath(); ctx.fill();
          }
        }
        if (maxH > THIN) {
          /* 厚雪主体与分层色带（与 GLSL 同口径：按「距顶面的绝对深度」）。 */
          ctx.fillStyle = palTop; ctx.globalAlpha = 0.985 * cov;
          raxSnowPaintBand(ctx, pts, a, b, thick, function () { return THIN; });
          ctx.fillStyle = palMid; ctx.globalAlpha = 0.985 * cov * 0.85;
          raxSnowPaintBand(ctx, pts, a, b, depthToHeight(DT), depthToHeight(DM));
          for (var tier = 0; tier < PACK_TIERS.length; tier++) {
            var mixT = raxSnowPaintMix(pal.mid, pal.bot, PACK_TIERS[tier][2]);
            ctx.fillStyle = raxSnowPaintRgb(mixT); ctx.globalAlpha = 0.985 * cov;
            raxSnowPaintBand(ctx, pts, a, b, depthToHeight(PACK_TIERS[tier][0]), depthToHeight(PACK_TIERS[tier][1]));
          }
          ctx.fillStyle = palBot; ctx.globalAlpha = 0.985 * cov;
          raxSnowPaintBand(ctx, pts, a, b, depthToHeight(44), function () { return 0; });
          /* 坡向明暗＋曲率明暗：连续同向并成一个多边形（≤4 次）。
           * SnowFX 5.2 R2 复核二：与 GLSL 的 formW／宽窗坡度同口径——坡向明暗只贴雪面（顶下 fade0 内全强、fade1 处收没），
           * 不再一路刷到承载线（全高色柱读作竖褶）；坡度取 ±slopePx 宽窗中心差分，丘顶拐角的受光→背光过渡是渐变。 */
          var F0 = mat && mat.form && Number.isFinite(mat.form.fade0) ? mat.form.fade0 : 6;
          var F1 = mat && mat.form && Number.isFinite(mat.form.fade1) ? mat.form.fade1 : 26;
          var SR = mat && mat.form && Number.isFinite(mat.form.slopePx) ? mat.form.slopePx : 14;
          var broadSlope = function (k) {
            var ka = k, kb = k;
            while (ka > a && pts[k].x - pts[ka - 1].x <= SR) ka--;
            while (kb < b && pts[kb + 1].x - pts[k].x <= SR) kb++;
            var dxx = pts[kb].x - pts[ka].x;
            return dxx > 1e-4 ? (pts[kb].h - pts[ka].h) / dxx : (pts[k].slope || 0);
          };
          var runs = 0;
          var flushShade = function (r0, r1, sign, wMax) {
            if (runs >= 4 || !(r1 > r0)) return;
            runs++;
            ctx.fillStyle = sign > 0 ? shadeLight : shadeDark;
            ctx.globalAlpha = 0.985 * cov * wMax * (1 + F0 / F1);
            ctx.beginPath(); ctx.moveTo(pts[r0].x, topOf(pts[r0]));
            for (var q = r0 + 1; q <= r1; q++) ctx.lineTo(pts[q].x, topOf(pts[q]));
            for (var q2 = r1; q2 >= r0; q2--) ctx.lineTo(pts[q2].x, topOf(pts[q2]) + Math.min(pts[q2].h, F1));
            ctx.closePath(); ctx.fill();
          };
          var runK = a, runSign = 0, runW = 0;
          for (k = a; k < b; k++) {
            var sl = Math.max(-1.2, Math.min(1.2, broadSlope(k)));
            var lit = Math.abs(sl) > 1e-4 && pts[k].h > 1.5 && pts[k + 1].h > 0.02 ? (sl > 0 ? 1 : -1) : 0;
            var wNow = lit ? Math.min(1.2, Math.abs(sl)) * raxSnowPaintSmooth(1.5, 6, pts[k].h) * SHADE : 0;
            if (lit !== runSign) { flushShade(runK, k - 1 < runK ? runK : k - 1, runSign, runW); runSign = lit; runK = k; runW = wNow; }
            else runW = Math.max(runW, wNow);
          }
          flushShade(runK, b - 1 < runK ? runK : b - 1, runSign, runW);
          /* 曲率：凸脊微亮／凹脚微暗（顶点曲率在 GPU 由 aSnowMat 下传，这里从斜率差分现算）。 */
          if (isDuneGround) {
            var cRun = a, cSign = 0, cW = 0;
            var flushCurv = function (r0, r1, sign, wMax) {
              if (!(r1 > r0) || !(wMax > 0)) return;
              ctx.fillStyle = sign > 0 ? shadeLight : shadeDark;
              ctx.globalAlpha = 0.985 * cov * wMax;
              ctx.beginPath(); ctx.moveTo(pts[r0].x, topOf(pts[r0]));
              for (var q = r0 + 1; q <= r1; q++) ctx.lineTo(pts[q].x, topOf(pts[q]));
              for (var q2 = r1; q2 >= r0; q2--) ctx.lineTo(pts[q2].x, topOf(pts[q2]) + Math.min(7, pts[q2].h * 0.5));
              ctx.closePath(); ctx.fill();
            };
            for (k = a; k <= b; k++) {
              var pa = pts[k > a ? k - 1 : a], pb2 = pts[k < b ? k + 1 : b];
              var dx = pb2.x - pa.x;
              var cv = dx > 1e-4 ? (pb2.slope - pa.slope) / dx : 0;
              var cLit = cv < -0.05 ? 1 : cv > 0.06 ? -1 : 0;
              var cw = cLit !== 0 ? Math.min(0.05, Math.abs(cv) * 0.22) * raxSnowPaintSmooth(2, 6, pts[k].h) : 0;
              if (cLit !== cSign) { flushCurv(cRun, k - 1 < cRun ? cRun : k - 1, cSign, cW); cSign = cLit; cRun = k; cW = cw; }
              else cW = Math.max(cW, cw);
            }
            flushCurv(cRun, b, cSign, cW);
            /* 风纹（sastrugi）：沿风向拉长的低对比细纹，世界锚定＋种子确定（≤3 条）。 */
            var segLen = pts[b].x - pts[a].x;
            if (segLen > 120 && maxH > 5 && dzArr) {
              var seedS = (typeof raxSnowDuneSeedOf === "function" ? raxSnowDuneSeedOf(String(pile.id || "s") + "|" + Math.round(pts[a].x)) : 7);
              for (var st = 0; st < 3; st++) {
                var r0 = typeof raxSnowDuneRandOf === "function" ? raxSnowDuneRandOf(seedS, st) : (st + 1) / 4;
                var sx = pts[a].x + 10 + r0 * Math.max(1, segLen - 60);
                var len = 34 + r0 * 30, i0 = a, i1 = a;
                for (k = a; k <= b; k++) { if (pts[k].x < sx) i0 = k; if (pts[k].x <= sx + len) i1 = k; }
                if (i1 <= i0 || pts[i0].h < 3) continue;
                var dark = r0 < 0.45;
                ctx.fillStyle = dark ? shadeDark : shadeLight;
                ctx.globalAlpha = 0.985 * cov * (dark ? 0.045 : 0.05);
                ctx.beginPath();
                ctx.moveTo(pts[i0].x, topOf(pts[i0]) + 2);
                for (k = i0 + 1; k <= i1; k++) ctx.lineTo(pts[k].x, topOf(pts[k]) + 2);
                for (k = i1; k >= i0; k--) ctx.lineTo(pts[k].x, topOf(pts[k]) + 4.5);
                ctx.closePath(); ctx.fill();
              }
            }
            /* 新鲜断面：细小不规则切面读作「稍深的内部阴影」贴在顶下（≤2 个连段）。 */
            if (cutArr) {
              var cutRun = -1, cutMax = 0, cutRuns = 0;
              var flushCut = function (r0, r1) {
                if (cutRun < 0 || cutRuns >= 2 || !(r1 > r0)) return;
                cutRuns++;
                ctx.fillStyle = raxSnowPaintRgb(raxSnowPaintMix(pal.mid, pal.bot, 0.5));
                ctx.globalAlpha = 0.985 * cov * 0.35 * Math.min(1, cutMax);
                ctx.beginPath(); ctx.moveTo(pts[r0].x, topOf(pts[r0]));
                for (var q = r0 + 1; q <= r1; q++) ctx.lineTo(pts[q].x, topOf(pts[q]));
                for (var q2 = r1; q2 >= r0; q2--) ctx.lineTo(pts[q2].x, topOf(pts[q2]) + Math.min(7, pts[q2].h * 0.6));
                ctx.closePath(); ctx.fill();
              };
              for (k = a; k <= b; k++) {
                var bi = Math.min(cutArr.length - 1, Math.max(0, Math.floor((pts[k].x - pile.x0) / (pile.binWidth || 3))));
                var cv2 = cutArr[bi];
                if (cv2 > 0.15 && pts[k].h > 1) { if (cutRun < 0) cutRun = k; cutMax = Math.max(cutMax, cv2); }
                else if (cutRun >= 0) { flushCut(cutRun, k - 1); cutRun = -1; cutMax = 0; }
              }
              flushCut(cutRun, b);
            }
          }
        }
        /* 薄层：半透明（旧画法几何不动）。 */
        ctx.globalAlpha = (look.thinAlpha + (0.985 - look.thinAlpha) * raxSnowPaintSmooth(0, 2.5, maxH)) * cov;
        ctx.fillStyle = palTop;
        raxSnowPaintBand(ctx, pts, a, b, function (h) { return Math.min(h, THIN); }, contactH);
        /* 贴地接触带。 */
        ctx.fillStyle = contactColor; ctx.globalAlpha = pal.contactStrength * fade * cov;
        raxSnowPaintBand(ctx, pts, a, b, contactH, function () { return 0; });
        /* 顶缘窄亮边：描边中心压在顶线下方 inset 处，整条落在雪内。 */
        var inset = Math.min(0.8, look.edgePx * 0.5);
        ctx.globalAlpha = Math.min(1, look.edgeStrength * look.glow + 0.3) * fade;
        ctx.strokeStyle = pureWhite; ctx.lineWidth = look.edgePx;
        ctx.beginPath();
        for (var r = a; r <= b;) {
          if (pts[r].h < 0.6) { r++; continue; }
          var r0 = r;
          while (r + 1 <= b && pts[r + 1].h >= 0.6) r++;
          if (r > r0) {
            ctx.moveTo(pts[r0].x, pts[r0].base - pts[r0].h + inset);
            for (var t = r0 + 1; t <= r; t++) ctx.lineTo(pts[t].x, pts[t].base - pts[t].h + inset);
          }
          r++;
        }
        ctx.stroke();
      }
    }
  }
  ctx.globalAlpha = 1;
}
