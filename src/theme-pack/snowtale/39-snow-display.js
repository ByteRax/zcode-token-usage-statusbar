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

  function processShelf(leftEdge, rightEdge, baseY) {
    if (!(rightEdge > leftEdge)) return;
    var first = 0, end = count;
    while (first < end && binRight(first) <= leftEdge + 1e-6) first++;
    while (end > first && binLeft(end - 1) >= rightEdge - 1e-6) end--;
    if (end <= first) return;
    var i = first;
    while (i < end && usedVerts < vertBudget) {
      while (i < end && !(heights[i] > 0.02)) i++;
      if (i >= end) break;
      var segStart = i;
      while (i < end && heights[i] > 0.02) i++;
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
      var xs = new Float64Array(nodeCount);
      var ys = new Float64Array(nodeCount);
      var bs = Float64Array.from(baseArr);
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
      /* Guard strictly increasing xs */
      var cleanN = 0;
      for (var c = 0; c < nodeCount; c++) {
        if (cleanN === 0 || xs[c] > xs[cleanN - 1] + 1e-4) {
          xs[cleanN] = xs[c]; ys[cleanN] = ys[c]; bs[cleanN] = bs[c];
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
      var baseNodes = bs.subarray(0, cleanN);
      function baseAt(x) {
        if (!baseNodes) return baseY;
        if (x <= xs[0]) return baseNodes[0];
        if (x >= xs[cleanN - 1]) return baseNodes[cleanN - 1];
        var lo = 0, hi = cleanN - 1;
        while (lo + 1 < hi) { var mid = (lo + hi) >>> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
        var t = (x - xs[lo]) / Math.max(1e-6, xs[hi] - xs[lo]);
        return baseNodes[lo] + (baseNodes[hi] - baseNodes[lo]) * t;
      }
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
          pts.push({ x: evalOut.x, h: evalOut.h, slope: evalOut.slope, base: baseAt(evalOut.x) });
          usedVerts++;
        }
      }
      raxSnowEvalPchip(xs[cleanN - 2], ys[cleanN - 2], tangents[cleanN - 2], xs[cleanN - 1], ys[cleanN - 1], tangents[cleanN - 1], 1, evalOut);
      pts.push({ x: evalOut.x, h: evalOut.h, slope: evalOut.slope, base: baseAt(evalOut.x) });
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
  /* 钉在松手处的树（§13）不在自己的面上：画在松手的位置，不夹进面的矩形（夹的话会画回面的角上） */
  var x = tree.pinned === true ? tree.x : Math.max(rect.x + 28 * sc, Math.min(rect.x + rect.width - 28 * sc, tree.x));
  return { x: x, sc: sc };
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
    if (!rect || rect.width < 18 || tree.pinned === true) return;   /* 钉在半空的树脚不落地，不投影 */
    var tp = raxSnowTreePose(tree, rect);
    push(tp.x, tree.baseY, 20 * tp.sc, 4 * tp.sc, tree.removingT > 0 ? Math.max(0, 1 - tree.removingT / 0.24) : 1);
  });
  (snapshot.snowmen || []).forEach(function (man) {
    var r0 = man.masses && man.masses.length ? Math.sqrt(man.masses[0] / (Math.PI * 0.7)) : 0;
    if (man.pinned === true) return;   /* 钉在半空的雪人脚不落地，不投影 */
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
