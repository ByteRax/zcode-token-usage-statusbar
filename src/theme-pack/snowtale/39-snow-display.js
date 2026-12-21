/* SnowTale 显示几何与材质常量（SnowFX v2 · CP2b）——Canvas2D（11-render）与 GPU（41/42）共用：
 * 两条后端取同一条显示轮廓、同一组材质参数与同一份接触点清单。对物理 Float64Array 高度只读。 */

var RAX_SNOW_PILE_PALETTES = {
  light: {
    top: [0.968, 0.984, 0.996],     /* #F7FBFE cool highlight */
    mid: [0.894, 0.933, 0.968],     /* #E4EEF7 readable snow body on white UI */
    bot: [0.735, 0.805, 0.890],     /* thicker snow reads colder toward its base (SnowFX v2) */
    contact: [0.545, 0.655, 0.790], /* stronger separation along the bottom edge on white UI */
    contactStrength: 0.60,
    grainStrength: 0.026
  },
  dark: {
    top: [0.933, 0.965, 0.988],     /* #EEF6FC */
    mid: [0.863, 0.918, 0.961],     /* #DCEAF5 */
    bot: [0.655, 0.745, 0.860],     /* colder base; the theme also glows less (RAX_SNOW_MESH_LOOK) */
    contact: [0.470, 0.585, 0.715], /* cool underside shadow on dark UI */
    contactStrength: 0.34,
    grainStrength: 0.024
  }
};
/* Material look per theme (DESIGN): narrow bright top edge (px, strength), thin-snow alpha floor and
 * an overall glow scale — dark UI glows less, light UI keeps full brightness. */
var RAX_SNOW_MESH_LOOK = {
  dark: { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 },
  light: { edgePx: 1.1, edgeStrength: 0.35, thinAlpha: 0.5, glow: 1.0 }
};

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
  /* 显示高度的上限取雪面自己的物理封顶（用户厚度 × 雪丘 1.6 倍＋1px 余量）：调用方传的 maxDepth 只在雪面没带
   * maxDepth 时兜底。写死 48 会在厚度 >30 时把雪丘顶削平，角色与轮子悬在画面雪面之上（P5 复审 R4）。 */
  var base = pile && Number.isFinite(pile.maxDepth) && pile.maxDepth > 0 ? pile.maxDepth : (maxDepth || 24), cap = base * 1.6 + 1;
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
      /* 封口裙（1.3.2 后段，用户：除雪后雪堆右侧出现黑色竖条）：地面 pile 右端比窗格右缘内缩 16px，
       * 堤峰外推到雪视口缘后，pile 边缘→视口缘这段没有列——在外端再补一个「外推节点」（x 伸出 pile
       * bankExtendL/R，高度／基线／填充底都取最外一列），带体把空隙填满、不再留黑缝。 */
      var extL = Number.isFinite(pile.bankExtendL) && pile.bankExtendL > 0.5 && segStart === first ? Math.min(pile.bankExtendL, 40) : 0;
      var extR = Number.isFinite(pile.bankExtendR) && pile.bankExtendR > 0.5 && segEnd === end ? Math.min(pile.bankExtendR, 40) : 0;
      if (extL > 0 && !taperL) {
        var ins = new Float64Array(xs.length + 1), insY = new Float64Array(ys.length + 1), insB = new Float64Array(bs.length + 1), insF = fs ? new Float64Array(fs.length + 1) : null;
        ins[0] = xs[0] - extL; ins.set(xs, 1); insY[0] = ys[0]; insY.set(ys, 1); insB[0] = bs[0]; insB.set(bs, 1); if (fs) { insF[0] = fs[0]; insF.set(fs, 1); }
        xs = ins; ys = insY; bs = insB; fs = insF; idx++;
      }
      if (extR > 0 && !taperR) {
        var ins2 = new Float64Array(idx + 1), ins2Y = new Float64Array(idx + 1), ins2B = new Float64Array(idx + 1), ins2F = fs ? new Float64Array(idx + 1) : null;
        ins2.set(xs.subarray(0, idx)); ins2[idx] = xs[idx - 1] + extR; ins2Y.set(ys.subarray(0, idx)); ins2Y[idx] = ys[idx - 1];
        ins2B.set(bs.subarray(0, idx)); ins2B[idx] = bs[idx - 1]; if (fs) { ins2F.set(fs.subarray(0, idx)); ins2F[idx] = fs[idx - 1]; }
        xs = ins2; ys = ins2Y; bs = ins2B; fs = ins2F; idx++;
      }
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
      /* Node-aligned base lookup (piecewise-linear over surviving nodes). */
      var baseNodes = bs.subarray(0, cleanN), fillNodes = fs ? fs.subarray(0, cleanN) : null;
      function nodeAt(nodes, x) {
        if (!nodes) return baseY;
        if (x <= xs[0]) return nodes[0];
        if (x >= xs[cleanN - 1]) return nodes[cleanN - 1];
        var lo = 0, hi = cleanN - 1;
        while (lo + 1 < hi) { var mid = (lo + hi) >>> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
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
var RAX_SNOW_POWDER = { core: [252, 253, 255], mid: [240, 247, 255], halo: [205, 226, 250], edge: [214, 234, 252] };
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
  c.strokeStyle = "rgba(240,247,253,0.9)"; c.lineWidth = 2; c.lineCap = "round";
  c.beginPath(); c.moveTo(-5.5, -59.5); c.quadraticCurveTo(0, -63.5, 5.5, -59.5); c.stroke();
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
