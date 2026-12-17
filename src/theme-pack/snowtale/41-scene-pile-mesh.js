/* Volume-shaded GPU snow pile mesh with shape-preserving PCHIP display contour.
 * Strictly read-only on physical Float64Array heights; never mutates physics. */

var RAX_SNOW_PILE_PALETTES = {
  light: {
    top: [0.968, 0.984, 0.996],     /* #F7FBFE cool highlight */
    mid: [0.894, 0.933, 0.968],     /* #E4EEF7 readable snow body on white UI */
    bot: [0.768, 0.835, 0.902],     /* #C4D5E6 cool shadow volume */
    contact: [0.585, 0.690, 0.805], /* crisp cool contact separation on white UI */
    contactStrength: 0.42,
    grainStrength: 0.026
  },
  dark: {
    top: [0.933, 0.965, 0.988],     /* #EEF6FC */
    mid: [0.863, 0.918, 0.961],     /* #DCEAF5 */
    bot: [0.690, 0.776, 0.855],     /* #B0C6DA */
    contact: [0.470, 0.585, 0.715], /* cool underside shadow on dark UI */
    contactStrength: 0.30,
    grainStrength: 0.024
  }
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
 * shelf steps and cleared zero-height gaps) and produce PCHIP-subdivided points. */
function raxSnowBuildPileSegments(pile, maxDepth, dpr, maxVerts) {
  var heights = pile && pile.heights;
  if (!heights || !heights.length) return [];
  var count = heights.length;
  var cap = maxDepth || 48;
  var scale = Math.max(1, Math.min(2, dpr || 1));
  var tol = 0.35 / scale;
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
        raxSnowEvalPchip(x0, y0, m0, x1, y1, m1, 0.5, evalOut);
        var chordErr = Math.abs(evalOut.h - (y0 + y1) * 0.5);
        var sub = chordErr <= tol ? 1 : Math.min(5, Math.max(2, Math.ceil(Math.sqrt(chordErr / tol))));
        if (dx > 16 && sub < 2) sub = 2;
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

var RAX_SNOW_MESH_VERT = [
  "precision highp float;",
  "in vec2 aPosition;",
  "in vec4 aSnowData;",
  "uniform mat3 uProjectionMatrix;",
  "uniform mat3 uWorldTransformMatrix;",
  "uniform mat3 uTransformMatrix;",
  "out float vTopY;",
  "out float vBaseY;",
  "out float vSlope;",
  "out float vLocalX;",
  "out float vWorldY;",
  "void main() {",
  "  vTopY = aSnowData.x;",
  "  vBaseY = aSnowData.y;",
  "  vSlope = aSnowData.z;",
  "  vLocalX = aSnowData.w;",
  "  vWorldY = aPosition.y;",
  "  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;",
  "  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);",
  "}"
].join("\n");

var RAX_SNOW_MESH_FRAG = [
  "precision highp float;",
  "in float vTopY;",
  "in float vBaseY;",
  "in float vSlope;",
  "in float vLocalX;",
  "in float vWorldY;",
  "uniform vec3 uTopColor;",
  "uniform vec3 uMidColor;",
  "uniform vec3 uBotColor;",
  "uniform vec3 uContactColor;",
  "uniform vec4 uParams;", /* (aaPx, contactStrength, grainStrength, isLight) */
  "out vec4 finalColor;",
  "float hash21(vec2 p) {",
  "  p = fract(p * vec2(123.34, 456.21));",
  "  p += dot(p, p + 45.32);",
  "  return fract(p.x * p.y);",
  "}",
  "float vnoise(vec2 p) {",
  "  vec2 i = floor(p), f = fract(p);",
  "  vec2 u = f * f * (3.0 - 2.0 * f);",
  "  float a = hash21(i);",
  "  float b = hash21(i + vec2(1.0, 0.0));",
  "  float c = hash21(i + vec2(0.0, 1.0));",
  "  float d = hash21(i + vec2(1.0, 1.0));",
  "  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);",
  "}",
  "void main() {",
  "  float thick = max(0.0, vBaseY - vTopY);",
  "  if (thick <= 0.01) discard;",
  "  float aa = max(0.35, uParams.x);",
  "  float topCov = smoothstep(-aa, aa, vWorldY - vTopY);",
  "  float botCov = 1.0 - smoothstep(-aa * 0.4, aa * 0.8, vWorldY - vBaseY);",
  "  float thinFade = clamp(thick / 1.8, 0.0, 1.0);",
  "  float cov = topCov * botCov * smoothstep(0.0, 0.65, thick);",
  "  if (cov <= 0.002) discard;",
  "  float v = clamp((vWorldY - vTopY) / max(thick, 0.5), 0.0, 1.0);",
  "  /* Diffuse skylight from upper-left modulated by local snow slope */",
  "  vec2 normal2 = normalize(vec2(-vSlope, -1.0));",
  "  float ndl = clamp(dot(normal2, normalize(vec2(-0.55, -0.83))), 0.0, 1.0);",
  "  float shadeBias = mix(0.14, -0.06, ndl);",
  "  float vLit = clamp(v + shadeBias * (1.0 - 0.5 * v), 0.0, 1.0);",
  "  vec3 col = vLit < 0.42",
  "    ? mix(uTopColor, uMidColor, smoothstep(0.0, 0.42, vLit))",
  "    : mix(uMidColor, uBotColor, smoothstep(0.42, 1.0, vLit));",
  "  /* Subtle sunlit upper-left crest lift */",
  "  float crest = (1.0 - smoothstep(0.0, 0.24, v)) * (0.4 + 0.6 * ndl) * thinFade;",
  "  col = mix(col, min(vec3(1.0), uTopColor + vec3(0.015)), crest * 0.25);",
  "  float distTop = max(0.0, vWorldY - vTopY);",
  "  /* SnowTale Pile.redraw (SnowPhysics.swift:364-395): warm-gold rim stroke along the top edge",
  "     (1,0.86,0.52,0.72 additive, lineWidth 2.2, only where h>0.6). */",
  "  float goldRim = (1.0 - smoothstep(0.0, 2.2, distTop)) * smoothstep(0.6, 1.4, thick) * (1.0 - uParams.w * 0.78);",
  "  col = mix(col, vec3(1.0, 0.86, 0.52), goldRim * 0.65);",
  "  /* Light-UI top silhouette separation: ultra-thin cool skylight rim so white snow reads cleanly on white background */",
  "  float lightRim = uParams.w * (1.0 - smoothstep(0.0, 1.35, distTop)) * thinFade;",
  "  col = mix(col, uContactColor, lightRim * 0.32);",
  "  /* Soft interior contact shadow along the support edge, bounded by thickness */",
  "  float contactW = min(thick * 0.28, 3.0);",
  "  float distBot = max(0.0, vBaseY - vWorldY);",
  "  float contactMask = (1.0 - smoothstep(0.0, max(0.6, contactW), distBot)) * thinFade;",
  "  col = mix(col, uContactColor, contactMask * uParams.y);",
  "  /* SnowTale shade layer (0.52,0.62,0.86,0.9) offset y-1.5 below the body. */",
  "  float nightShade = (1.0 - smoothstep(0.0, 1.8, distBot)) * smoothstep(0.8, 2.0, thick);",
  "  col = mix(col, vec3(0.52, 0.62, 0.86), nightShade * 0.28 * (1.0 - uParams.w));",
  "  /* Stable surface-bound fine snow grain + gentle macro mottling (zero frame jitter) */",
  "  vec2 surfUV = vec2(vLocalX, vWorldY - vBaseY);",
  "  float fine = (vnoise(surfUV * 0.42) - 0.5) * 2.0;",
  "  float macro = (vnoise(surfUV * 0.075 + vec2(17.3, 9.1)) - 0.5) * 2.0;",
  "  float grain = (fine * 0.55 + macro * 0.45) * uParams.z * thinFade * (0.35 + 0.65 * v);",
  "  col = clamp(col + vec3(grain * 0.85, grain * 0.92, grain), 0.0, 1.0);",
  "  float alpha = cov * mix(0.82, 0.985, thinFade);",
  "  finalColor = vec4(col * alpha, alpha);",
  "}"
].join("\n");

function raxCreateSnowPileMesh(Pixi, parent, appearance) {
  var mode = "graphics-fallback";
  var currentAppearance = appearance === "light" ? "light" : "dark";
  var mesh = null, geometry = null, shader = null, gfx = null;
  var posCap = 2048, idxCap = 6144;
  var posArr = new Float32Array(posCap * 2);
  var dataArr = new Float32Array(posCap * 4);
  var idxArr = new Uint16Array(idxCap);
  var stats = { mode: mode, uploads: 0, vertices: 0, triangles: 0 };

  function ensureCap(verts, indices) {
    if (verts > posCap) {
      while (posCap < verts) posCap *= 2;
      posArr = new Float32Array(posCap * 2);
      dataArr = new Float32Array(posCap * 4);
    }
    if (indices > idxCap) {
      while (idxCap < indices) idxCap *= 2;
      idxArr = new Uint16Array(idxCap);
    }
  }

  function applyPalette(app, dpr) {
    currentAppearance = app === "light" ? "light" : "dark";
    if (!shader || !shader.resources || !shader.resources.snowUniforms) return;
    var pal = RAX_SNOW_PILE_PALETTES[currentAppearance] || RAX_SNOW_PILE_PALETTES.dark;
    var u = shader.resources.snowUniforms.uniforms;
    u.uTopColor[0] = pal.top[0]; u.uTopColor[1] = pal.top[1]; u.uTopColor[2] = pal.top[2];
    u.uMidColor[0] = pal.mid[0]; u.uMidColor[1] = pal.mid[1]; u.uMidColor[2] = pal.mid[2];
    u.uBotColor[0] = pal.bot[0]; u.uBotColor[1] = pal.bot[1]; u.uBotColor[2] = pal.bot[2];
    u.uContactColor[0] = pal.contact[0]; u.uContactColor[1] = pal.contact[1]; u.uContactColor[2] = pal.contact[2];
    u.uParams[0] = 1.0 / Math.max(1, Math.min(2, dpr || 1));
    u.uParams[1] = pal.contactStrength;
    u.uParams[2] = pal.grainStrength;
    u.uParams[3] = currentAppearance === "light" ? 1 : 0;
  }

  if (Pixi && typeof Pixi.Mesh === "function" && typeof Pixi.Geometry === "function" && typeof Pixi.Shader === "function" && typeof Pixi.Shader.from === "function") {
    try {
      var pal0 = RAX_SNOW_PILE_PALETTES[currentAppearance] || RAX_SNOW_PILE_PALETTES.dark;
      geometry = new Pixi.Geometry({
        attributes: {
          aPosition: { buffer: posArr, format: "float32x2", stride: 8 },
          aSnowData: { buffer: dataArr, format: "float32x4", stride: 16 }
        },
        indexBuffer: idxArr
      });
      shader = Pixi.Shader.from({
        gl: { vertex: RAX_SNOW_MESH_VERT, fragment: RAX_SNOW_MESH_FRAG },
        resources: {
          snowUniforms: {
            uTopColor: { value: new Float32Array(pal0.top), type: "vec3<f32>" },
            uMidColor: { value: new Float32Array(pal0.mid), type: "vec3<f32>" },
            uBotColor: { value: new Float32Array(pal0.bot), type: "vec3<f32>" },
            uContactColor: { value: new Float32Array(pal0.contact), type: "vec3<f32>" },
            uParams: { value: new Float32Array([0.5, pal0.contactStrength, pal0.grainStrength, currentAppearance === "light" ? 1 : 0]), type: "vec4<f32>" }
          }
        }
      });
      mesh = new Pixi.Mesh({ geometry: geometry, shader: shader });
      mesh.visible = false;
      parent.addChild(mesh);
      mode = "mesh-glsl";
      stats.mode = mode;
    } catch (e) {
      if (mesh) { try { mesh.destroy(); } catch (err) { } mesh = null; }
      geometry = null; shader = null;
      mode = "graphics-fallback";
      stats.mode = mode;
    }
  }
  if (!mesh && Pixi && typeof Pixi.Graphics === "function") {
    gfx = new Pixi.Graphics();
    parent.addChild(gfx);
  }

  function rgbInt(arr) {
    return (Math.round(arr[0] * 255) << 16) | (Math.round(arr[1] * 255) << 8) | Math.round(arr[2] * 255);
  }

  function update(piles, appearanceNext, dpr, maxDepth) {
    var scale = Math.max(1, Math.min(2, dpr || 1));
    applyPalette(appearanceNext || currentAppearance, scale);
    var allSegs = [];
    var totalPts = 0, totalQuads = 0;
    for (var p = 0; p < piles.length; p++) {
      var segs = raxSnowBuildPileSegments(piles[p], maxDepth || 48, scale, 1200);
      for (var s = 0; s < segs.length; s++) {
        if (segs[s].points.length >= 2) {
          allSegs.push(segs[s]);
          totalPts += segs[s].points.length;
          totalQuads += segs[s].points.length - 1;
        }
      }
    }
    if (!totalQuads) {
      if (mesh) mesh.visible = false;
      if (gfx) gfx.clear();
      stats.vertices = 0; stats.triangles = 0;
      return;
    }
    if (mesh && geometry) {
      var vCount = totalPts * 2, iCount = totalQuads * 6;
      ensureCap(vCount, iCount);
      var padTop = 1.4 / scale, padBot = 0.8 / scale;
      var vo = 0, io = 0;
      for (var si = 0; si < allSegs.length; si++) {
        var seg = allSegs[si], pts = seg.points, baseY = seg.baseY, ox = seg.originX;
        var segVertBase = vo;
        for (var k = 0; k < pts.length; k++) {
          var pt = pts[k], ptBase = Number.isFinite(pt.base) ? pt.base : baseY, topY = ptBase - pt.h, lx = pt.x - ox;
          /* Top vertex (slightly extended upward for analytical AA) */
          var p0 = vo * 2, d0 = vo * 4;
          posArr[p0] = pt.x; posArr[p0 + 1] = topY - padTop;
          dataArr[d0] = topY; dataArr[d0 + 1] = ptBase; dataArr[d0 + 2] = pt.slope; dataArr[d0 + 3] = lx;
          vo++;
          /* Bottom vertex (slightly extended below baseY for clean contact seating) */
          var p1 = vo * 2, d1 = vo * 4;
          posArr[p1] = pt.x; posArr[p1 + 1] = ptBase + padBot;
          dataArr[d1] = topY; dataArr[d1 + 1] = ptBase; dataArr[d1 + 2] = pt.slope; dataArr[d1 + 3] = lx;
          vo++;
        }
        for (var q = 0; q < pts.length - 1; q++) {
          var a = segVertBase + q * 2, b = a + 1, c = a + 2, d = a + 3;
          idxArr[io++] = a; idxArr[io++] = b; idxArr[io++] = c;
          idxArr[io++] = c; idxArr[io++] = b; idxArr[io++] = d;
        }
      }
      /* Zero out unused tail indices if reusing larger buffer */
      var posBuf = geometry.getBuffer("aPosition");
      var dataBuf = geometry.getBuffer("aSnowData");
      var indexBuf = geometry.getIndex();
      posBuf.data = posArr.subarray(0, vCount * 2);
      dataBuf.data = dataArr.subarray(0, vCount * 4);
      indexBuf.data = idxArr.subarray(0, iCount);
      posBuf.update(); dataBuf.update(); indexBuf.update();
      mesh.visible = true;
      stats.uploads++; stats.vertices = vCount; stats.triangles = totalQuads * 2;
    } else if (gfx) {
      /* Clean PCHIP multi-band fallback when Mesh/Shader is unavailable */
      var pal = RAX_SNOW_PILE_PALETTES[currentAppearance] || RAX_SNOW_PILE_PALETTES.dark;
      var colTop = rgbInt(pal.top), colMid = rgbInt(pal.mid), colBot = rgbInt(pal.bot);
      gfx.clear();
      for (var gi = 0; gi < allSegs.length; gi++) {
        var gseg = allSegs[gi], gpts = gseg.points, gBase = gseg.baseY;
        gfx.moveTo(gpts[0].x, gBase);
        for (var j = 0; j < gpts.length; j++) gfx.lineTo(gpts[j].x, gBase - gpts[j].h);
        gfx.lineTo(gpts[gpts.length - 1].x, gBase).closePath().fill({ color: colTop, alpha: 0.96 });
        gfx.moveTo(gpts[0].x, gBase);
        for (var j2 = 0; j2 < gpts.length; j2++) gfx.lineTo(gpts[j2].x, gBase - gpts[j2].h * 0.56);
        gfx.lineTo(gpts[gpts.length - 1].x, gBase).closePath().fill({ color: colMid, alpha: 0.72 });
        gfx.moveTo(gpts[0].x, gBase);
        for (var j3 = 0; j3 < gpts.length; j3++) gfx.lineTo(gpts[j3].x, gBase - Math.min(gpts[j3].h * 0.26, 3.2));
        gfx.lineTo(gpts[gpts.length - 1].x, gBase).closePath().fill({ color: colBot, alpha: 0.65 });
      }
      stats.uploads++; stats.vertices = totalPts * 2; stats.triangles = totalQuads * 2;
    }
  }

  function setAppearance(app, dpr) { applyPalette(app, dpr); }
  function destroy() {
    if (mesh) { try { mesh.destroy({ geometry: true, shader: true }); } catch (e) { } mesh = null; }
    if (gfx) { try { gfx.destroy(); } catch (e) { } gfx = null; }
    geometry = null; shader = null;
  }
  return { update: update, setAppearance: setAppearance, stats: function () { return Object.assign({}, stats); }, destroy: destroy };
}
