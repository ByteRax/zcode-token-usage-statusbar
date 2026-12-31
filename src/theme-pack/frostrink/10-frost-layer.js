/* FrostRink frosted glass overlay & crystalline 7-layer ice surface renderer.
 * Verbatim port of Google AI Studio ms-frozen-lake-overlay (ZgM5id chunk):
 *   - 10-primitive SVG chromatic dispersion refraction filter (wHe / lHe / uJe)
 *     using 3-octave fBM + superellipse-aware SDF bevel + primary crack ripples
 *   - CSS Borders 4 corner-shape: squircle (superellipse n=4) matched identically
 *     across box, refractLayer, frostCanvas clip, SDF glow/bevel, cracks & borders
 *   - Full nJe 6-buffer decomposition + yJe 5.5s crystalline freeze growth mask
 *     (Hb + sparkling front Za + Me corner-inward ferns reveal)
 *   - Full wJe/xJe 0.8s radial Bayer 4x4 melt punch-out + wet rim + frost crystals
 *   - 56px top sky overhang for soaring kites. */
function zuFrostRinkCreateLayer(opts) {
  var doc = opts.document, win = opts.window, hostLayer = opts.layer, res = opts.res || null;
  var uid = "zu-fr-refract-" + Math.floor(Math.random() * 1e9);

  /* 实例级画布登记（08 硬门「销毁后残留活动资源为零」）：本实例创建的每块画布（含冰面缓存／
   * 位移图／融雪掩码等离屏画布）入册，dispose 逐块 remove() 并置空缓存引用；重复登记与重复
   * remove 均幂等，正在复用的画布（场景/wipe 共用的 sceneCanvas）也只在 dispose 这一条路径释放。 */
  var ownedCanvases = [];
  function trackCanvas(c) {
    if (c && ownedCanvases.indexOf(c) < 0) ownedCanvases.push(c);
    return c;
  }
  function releaseOwnedCanvases() {
    for (var i = 0; i < ownedCanvases.length; i++) {
      var c = ownedCanvases[i];
      try { if (c && typeof c.remove === "function") c.remove(); } catch (e) { }
    }
    ownedCanvases.length = 0;
  }

  /* Exact hHe / gHe palettes from ZgM5id */
  var HHE = {
    Abd: [6, 26, 42], uic: [14, 48, 72], tic: [30, 82, 114], ybd: 0.48, zbd: 0.16,
    WLd: [162, 222, 248], VLd: 0.11, F8c: [182, 232, 252], E8c: [3, 14, 24],
    x_c: [164, 228, 252], w_c: 0.048, Ybc: [224, 246, 255], Xbc: 0.68,
    G2c: [4, 18, 30], F2c: 0.36, CYc: "rgba(104, 186, 224, 0.13)",
    DYc: "rgba(150, 218, 246, 0.22)", FYc: "rgba(164, 224, 248, 0.18)",
    GYc: "rgba(212, 242, 255, 0.38)", HYc: "rgba(218, 244, 255, 0.34)",
    EYc: "rgba(246, 252, 255, 0.82)", fad: [174, 224, 248], ead: 0.46,
    vdc: [212, 242, 255], C4c: 0.76, D4c: [8, 32, 50], wdc: 0.18,
    wNd: [204, 238, 255], vNd: 0.065, aBd: [196, 235, 255], ZAd: 0.125, RBc: 0.06,
    Pxd: "rgba(196, 234, 255, 0.44)", szc: "rgba(116, 188, 228, 0.24)",
    Oxd: "rgba(96, 182, 226, 0.1)", Nxd: "rgba(138, 206, 240, 0.2)",
    aad: [210, 242, 255], Z$c: 0.62
  };
  var GHE = {
    Abd: [92, 170, 222], uic: [126, 194, 236], tic: [168, 220, 246], ybd: 0.4, zbd: 0.11,
    WLd: [248, 253, 255], VLd: 0.11, F8c: [255, 255, 255], E8c: [72, 166, 224],
    x_c: [255, 255, 255], w_c: 0.07, Ybc: [255, 255, 255], Xbc: 0.92,
    G2c: [46, 124, 174], F2c: 0.4, CYc: "rgba(238, 250, 255, 0.32)",
    DYc: "rgba(60, 138, 188, 0.24)", FYc: "rgba(248, 253, 255, 0.52)",
    GYc: "rgba(64, 144, 194, 0.3)", HYc: "rgba(255, 255, 255, 0.78)",
    EYc: "rgba(255, 255, 255, 0.96)", fad: [244, 252, 255], ead: 0.42,
    vdc: [226, 242, 253], C4c: 0.9, D4c: [70, 146, 204], wdc: 0.42,
    wNd: [255, 255, 255], vNd: 0.1, aBd: [255, 255, 255], ZAd: 0.2, RBc: 0.1,
    Pxd: "rgba(255, 255, 255, 0.85)", szc: "rgba(92, 166, 214, 0.56)",
    Oxd: "rgba(84, 164, 216, 0.18)", Nxd: "rgba(116, 182, 224, 0.42)",
    aad: [92, 172, 222], Z$c: 0.58
  };
  var MHE = [
    0.03125, 0.53125, 0.15625, 0.65625, 0.78125, 0.28125, 0.90625, 0.40625,
    0.21875, 0.71875, 0.09375, 0.59375, 0.96875, 0.46875, 0.84375, 0.34375
  ];

  function rgbaStr(rgb, a) { return "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + clamp(a, 0, 1).toFixed(4) + ")"; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a || 1), 0, 1); return t * t * (3 - 2 * t); }
  function easeOut(x) { var t = 1 - clamp(x, 0, 1); return 1 - t * t * t; }
  function rV(x, y) { return MHE[((y % 4) + 4) % 4 * 4 + ((x % 4) + 4) % 4]; }
  function nHe(a) { var c = clamp(a || 1, 1, 3); return Math.max(1, Math.round(1.534 * c)) / c; }
  function cornerExp(text) {
    if (typeof zuFrVoxel === "object" && zuFrVoxel && typeof zuFrVoxel.cornerExp === "function") return zuFrVoxel.cornerExp(text);
    var t = String(text || "").trim().toLowerCase();
    return t === "squircle" ? 4 : t === "bevel" ? 1 : 2;
  }
  function makeRng(seed) {
    var b = seed >>> 0;
    return function () {
      b = (b + 1831565813) >>> 0;
      var c = Math.imul(b ^ (b >>> 15), 1 | b);
      c ^= c + Math.imul(c ^ (c >>> 7), 61 | c);
      return ((c ^ (c >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash2(x, y, s) {
    var a = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
    a = Math.imul((a ^ (a >>> 13)) >>> 0, 1274126177) >>> 0;
    return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
  }
  function vNoise(x, y, s) {
    var ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    var u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    var v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    return lerp(lerp(hash2(ix, iy, s), hash2(ix + 1, iy, s), u), lerp(hash2(ix, iy + 1, s), hash2(ix + 1, iy + 1, s), u), v);
  }
  function fbm(x, y, s, oct) {
    var e = 0, f = 0.5, g = 1, h = 0;
    for (var i = 0; i < oct; i++) { e += f * vNoise(x * g, y * g, s + i * 97); h += f; f *= 0.5; g *= 2.03; }
    return e / h;
  }
  /* Exact superellipse-aware SDF (squircle n=4 matches CSS Borders 4 corner-shape: squircle) */
  function sdfRoundRect(x, y, w, h, r, exp) {
    r = Math.min(r, w * 0.5, h * 0.5);
    var dx = Math.abs(x - w * 0.5) - (w * 0.5 - r);
    var dy = Math.abs(y - h * 0.5) - (h * 0.5 - r);
    var e = typeof exp === "number" && exp >= 1 ? exp : 2;
    if (e === 2) return r - (Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0));
    if (dx <= 0 || dy <= 0) return r - Math.max(dx, dy);
    if (e >= 256) return r - Math.max(dx, dy);
    var f = Math.pow(Math.pow(dx, e) + Math.pow(dy, e), 1 / e);
    if (f <= 1e-6) return r;
    var gx = Math.pow(dx / f, e - 1), gy = Math.pow(dy / f, e - 1);
    return (r - f) / Math.max(0.5, Math.hypot(gx, gy));
  }
  function roundRectPath(ctx, x, y, w, h, r, exp) {
    if (typeof zuFrVoxel === "object" && zuFrVoxel && typeof zuFrVoxel.KU === "function") {
      zuFrVoxel.KU(ctx, x, y, w, h, r, exp);
      return;
    }
    r = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    ctx.beginPath();
    if (r <= 0 || typeof ctx.arcTo !== "function") { if (typeof ctx.rect === "function") ctx.rect(x, y, w, h); return; }
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r); ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r); ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r); ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r); ctx.closePath();
  }
  function jHe(x, y, s) {
    var d = fbm(x * 0.011, y * 0.017, s + 11, 2) * 2 - 1;
    return d * 0.58 + (fbm(x * 0.028 + d * 0.55, y * 0.038 - d * 0.4, s + 53, 2) * 2 - 1) * 0.32 + (vNoise(x * 0.075, y * 0.09, s + 131) * 2 - 1) * 0.1;
  }
  function genCracks(w, h, seed) {
    var rng = makeRng(seed + 1237), out = [];
    function walk(u, y, ang, totalLen, seg, turn) {
      var pts = [{ x: u, y: y }], q = 0;
      while (q < totalLen) {
        var step = seg * (0.62 + rng() * 0.85);
        ang += rng() < 0.24 ? (rng() - 0.5) * turn * 2.1 : (rng() - 0.5) * turn;
        u += Math.cos(ang) * step; y += Math.sin(ang) * step;
        pts.push({ x: u, y: y }); q += step;
        if (u < -8 || u > w + 8 || y < -8 || y > h + 8) break;
      }
      return pts;
    }
    var maxSpan = Math.min(w * 0.27, 190);
    var anchors = [
      { x: w * (0.88 + rng() * 0.05), y: -2, ang: 2.7 + (rng() - 0.5) * 0.2, len: Math.min(maxSpan * 0.75, h * 0.9) },
      { x: -2, y: h * (0.5 + rng() * 0.05), ang: (rng() - 0.5) * 0.12, len: Math.min(maxSpan * 0.7, 110) },
      { x: w * (0.36 + rng() * 0.08), y: h + 2, ang: -1.95 + (rng() - 0.5) * 0.35, len: Math.min(h * 0.55, 60) },
      { x: w * (0.52 + rng() * 0.08), y: -2, ang: 1.45 + (rng() - 0.5) * 0.35, len: Math.min(h * 0.45, 48) },
      { x: w + 2, y: h * (0.3 + rng() * 0.08), ang: Math.PI - 0.06 + (rng() - 0.5) * 0.16, len: Math.min(maxSpan * 0.55, 80) }
    ];
    var count = w < 420 ? 3 : w < 640 ? 4 : anchors.length;
    for (var i = 0; i < count; i++) {
      var n = anchors[i], raw = walk(n.x, n.y, n.ang, n.len, 9 + rng() * 6, 0.24), pts = [];
      for (var p = 0; p < raw.length; p++) { if (Math.abs(raw[p].x - n.x) > maxSpan) break; pts.push(raw[p]); }
      if (pts.length < 3) continue;
      out.push({ points: pts, isPrimary: true, alpha: 0.72 + rng() * 0.18 });
      if (i < 2 && pts.length >= 4) {
        var idx = 1 + Math.floor(rng() * (pts.length - 2)), p0 = pts[idx - 1], p1 = pts[idx];
        var ba = Math.atan2(p1.y - p0.y, p1.x - p0.x) + (rng() < 0.5 ? -1 : 1) * (0.7 + rng() * 0.5);
        var branch = walk(p1.x, p1.y, ba, 8 + rng() * 12, 5 + rng() * 3, 0.3);
        if (branch.length >= 2) out.push({ points: branch, isPrimary: false, alpha: 0.5 + rng() * 0.2 });
      }
    }
    return out;
  }

  /* Exact lHe dynamic SVG refraction filter parameters driven by freezeP (XD), thawP (cD), dimmed (iS) */
  function calcRefract(dark, blurPx, dimmed, freezeP, thawP) {
    var fP = clamp(freezeP !== undefined ? freezeP : 1, 0, 1);
    var tP = clamp(thawP !== undefined ? thawP : 0, 0, 1);
    var u = 1 - easeOut(clamp(tP / 0.22, 0, 1));
    var b = smooth(0.42, 0.96, fP) * u;
    if (b <= 0.004) return { active: false, erb: 0, arb: 0, Zqb: 0, hfa: 0, Wzc: 1, Z0c: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0" };
    var dispMul = smooth(0.6, 1, fP) * u * (dimmed ? 0 : 1);
    var blurMul = smooth(0.6, 1, fP) * u * (dimmed ? 0 : 1);
    var d = Number((2.8 * 0.75 * dispMul).toFixed(2));
    var e = Number((0.12 * 0.5 * dispMul).toFixed(2));
    var erb = Number((d + e).toFixed(2)), zqb = Number(Math.max(0, d - e).toFixed(2));
    var hfa = Number((Math.max(0.8, Math.min(2.6, blurPx * 0.28)) * blurMul).toFixed(2));
    var A = b * (dimmed ? 0 : 0.78), c, C, g, n, a, r, sat;
    if (dark) {
      c = lerp(1, 0.88, A); C = lerp(1, 1.08, A); g = lerp(1, 1.18, A);
      n = lerp(0, -0.102, A); a = lerp(0, -0.04, A); r = lerp(0, 0.02, A); sat = lerp(1, 1.05, A);
    } else {
      c = lerp(1, 0.86, A); C = lerp(1, 0.96, A); g = lerp(1, 0.98, A);
      n = lerp(0, -0.105, A); a = lerp(0, -0.055, A); r = lerp(0, -0.002, A); sat = lerp(1, 1.04, A);
    }
    var mat = c.toFixed(4) + " 0 0 0 " + n.toFixed(4) + "  0 " + C.toFixed(4) + " 0 0 " + a.toFixed(4) + "  0 0 " + g.toFixed(4) + " 0 " + r.toFixed(4) + "  0 0 0 1 0";
    return { active: !dimmed && hfa > 0, erb: erb, arb: d, Zqb: zqb, hfa: hfa, Wzc: Number(sat.toFixed(3)), Z0c: mat };
  }

  var box = doc.createElement("div");
  box.setAttribute("data-zu-frostrink-box", "1");
  box.style.cssText =
    "position:fixed;pointer-events:none;overflow:visible;box-sizing:border-box;" +
    "opacity:0;transform:scale(0.996);will-change:opacity,transform;" +
    "transition:opacity 180ms cubic-bezier(.23,1,.32,1),transform 180ms cubic-bezier(.23,1,.32,1);z-index:2;";

  /* Exact 10-primitive SVG chromatic dispersion refraction filter (wHe) */
  var svgEl = null, filterEl = null, feImageEl = null, dispR = null, dispG = null, dispB = null, finalMat = null;
  var hasSvgRefract = false;
  try {
    if (typeof doc.createElementNS === "function") {
      var SVG_NS = "http://www.w3.org/2000/svg";
      svgEl = doc.createElementNS(SVG_NS, "svg");
      svgEl.setAttribute("aria-hidden", "true"); svgEl.setAttribute("focusable", "false");
      svgEl.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;";
      var defs = doc.createElementNS(SVG_NS, "defs");
      filterEl = doc.createElementNS(SVG_NS, "filter");
      filterEl.setAttribute("id", uid); filterEl.setAttribute("x", "0"); filterEl.setAttribute("y", "0");
      filterEl.setAttribute("filterUnits", "userSpaceOnUse");
      filterEl.setAttribute("color-interpolation-filters", "sRGB");
      feImageEl = doc.createElementNS(SVG_NS, "feImage");
      feImageEl.setAttribute("x", "0"); feImageEl.setAttribute("y", "0");
      feImageEl.setAttribute("preserveAspectRatio", "none"); feImageEl.setAttribute("result", "map");
      function mkDisp(result) {
        var el = doc.createElementNS(SVG_NS, "feDisplacementMap");
        el.setAttribute("in", "SourceGraphic"); el.setAttribute("in2", "map");
        el.setAttribute("xChannelSelector", "R"); el.setAttribute("yChannelSelector", "G");
        el.setAttribute("result", result); return el;
      }
      function mkMat(inName, vals, result) {
        var el = doc.createElementNS(SVG_NS, "feColorMatrix");
        el.setAttribute("in", inName); el.setAttribute("type", "matrix");
        if (vals) el.setAttribute("values", vals); if (result) el.setAttribute("result", result); return el;
      }
      function mkBlend(in1, in2, result) {
        var el = doc.createElementNS(SVG_NS, "feBlend");
        el.setAttribute("in", in1); el.setAttribute("in2", in2);
        el.setAttribute("mode", "screen"); el.setAttribute("result", result); return el;
      }
      dispR = mkDisp("dispR"); var chR = mkMat("dispR", "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", "chanR");
      dispG = mkDisp("dispG"); var chG = mkMat("dispG", "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0", "chanG");
      dispB = mkDisp("dispB"); var chB = mkMat("dispB", "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0", "chanB");
      var blRG = mkBlend("chanR", "chanG", "chanRG"), blRGB = mkBlend("chanRG", "chanB", "chanRGB");
      finalMat = mkMat("chanRGB", "", "");
      filterEl.appendChild(feImageEl);
      filterEl.appendChild(dispR); filterEl.appendChild(chR);
      filterEl.appendChild(dispG); filterEl.appendChild(chG);
      filterEl.appendChild(dispB); filterEl.appendChild(chB);
      filterEl.appendChild(blRG); filterEl.appendChild(blRGB);
      filterEl.appendChild(finalMat);
      defs.appendChild(filterEl); svgEl.appendChild(defs); box.appendChild(svgEl);
      hasSvgRefract = true;
    }
  } catch (e) { svgEl = null; hasSvgRefract = false; }

  var refractLayer = doc.createElement("div");
  refractLayer.setAttribute("aria-hidden", "true");
  refractLayer.style.cssText =
    "position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;" +
    "transition:backdrop-filter 180ms cubic-bezier(.23,1,.32,1),opacity 180ms cubic-bezier(.23,1,.32,1);";

  var frostCanvas = trackCanvas(doc.createElement("canvas"));
  frostCanvas.setAttribute("aria-hidden", "true");
  frostCanvas.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;border-radius:inherit;pointer-events:none;display:block;" +
    "transition:opacity 220ms cubic-bezier(.23,1,.32,1);";

  var sceneCanvas = trackCanvas(doc.createElement("canvas"));
  sceneCanvas.setAttribute("aria-hidden", "true");
  sceneCanvas.style.cssText =
    "position:absolute;left:0;top:-56px;width:100%;height:calc(100% + 56px);pointer-events:none;display:block;" +
    "image-rendering:pixelated;transition:opacity 220ms cubic-bezier(.23,1,.32,1);";

  box.appendChild(refractLayer);
  box.appendChild(frostCanvas);
  box.appendChild(sceneCanvas);
  if (hostLayer && typeof hostLayer.appendChild === "function") hostLayer.appendChild(box);
  if (res) res.add("canvases", 2);

  var lastGeomSig = "", lastFrostSig = "";
  var width = 0, height = 0, dpr = 1, borderRadius = 24, curCornerExp = 2;
  var curBlur = 5, curAlpha = 0.8, curPixelScale = 2, curDark = true, curFrozen = false, curDimmed = false;
  var curFreezeP = 0, curThawP = 0, curThawOrigin = null, curHoverPt = null, curSparkles = [];
  var dispReady = false, cachedCracks = [], seed = 20261221;
  var preludeFlakes = null;
  /* W4 点击短裂纹（05-RINK 冰霜）：点击附近长出 2–3 条短裂线＋碎冰屑，碎冰消散再整组淡出
   * （寿命 0.9s；并发 ≤3 组、每组 ≤3 线 ×5 点＋8 屑＝数量上限）；减少动态偏好下不播动效
   * （即刻恢复）。occlLifted＝输入首事件当下撤除遮挡（毛玻璃/折射即刻退出，融冰动画继续）。 */
  var impacts = [], occlLifted = false, reduceMotionCached = null;

  function reducedMotion() {
    if (reduceMotionCached !== null) return reduceMotionCached;
    try { reduceMotionCached = !!(win && typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches); }
    catch (e) { reduceMotionCached = false; }
    return reduceMotionCached;
  }
  function pushImpact(x, y) {
    if (reducedMotion()) return false;  /* 减少动态走即刻恢复：不产生裂纹动效 */
    if (!(typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y))) return false;
    if (impacts.length >= 3) impacts.shift();
    var rng = makeRng((seed ^ (Math.round(x * 7) * 31 + Math.round(y * 13) * 17) ^ 9029) >>> 0);
    var lines = [], count = 2 + Math.floor(rng() * 2);
    for (var i = 0; i < count; i++) {
      var ang = (i / count) * Math.PI * 2 + rng() * 0.9, px = x, py = y;
      var pts = [{ x: px, y: py }], len = 7 + rng() * 15, segs = 2 + Math.floor(rng() * 2);
      for (var s2 = 0; s2 < segs; s2++) {
        ang += (rng() - 0.5) * 0.9;
        var step = (len / segs) * (0.7 + rng() * 0.6);
        px += Math.cos(ang) * step; py += Math.sin(ang) * step;
        pts.push({ x: px, y: py });
      }
      lines.push(pts);
    }
    var shards = [], sc = 4 + Math.floor(rng() * 4);
    for (var s3 = 0; s3 < sc; s3++) {
      var a3 = rng() * Math.PI * 2, v3 = 12 + rng() * 30;
      shards.push({ x: x + (rng() - 0.5) * 4, y: y + (rng() - 0.5) * 4, vx: Math.cos(a3) * v3, vy: Math.sin(a3) * v3 - 6, sz: rng() < 0.4 ? 2 : 1 });
    }
    impacts.push({ x: x, y: y, age: 0, lines: lines, shards: shards });
    return true;
  }
  function clearImpacts() { impacts = []; }
  function liftOcclusion() {
    if (occlLifted) return;
    occlLifted = true;
    applyVisualState();
  }

  function ensurePreludeFlakes(w, h, s) {
    var rng = makeRng(s + 9731), out = [];
    var cnt = clamp(Math.round(w / 24), 10, 28);
    for (var i = 0; i < cnt; i++) {
      out.push({
        x: rng() * w, y: rng() * h,
        vx: (rng() - 0.5) * 14, vy: 12 + rng() * 18,
        sz: rng() < 0.35 ? 2 : 1, ph: rng() * Math.PI * 2
      });
    }
    return out;
  }

  function stepSizeFor(curDpr) {
    var base = Math.max(1, Math.round(nHe(curDpr) * curDpr));
    return curPixelScale === 1 ? Math.max(1, Math.round(base * 0.55)) : base;
  }

  /* Exact nJe / yJe / wJe cached buffers */
  var B = {
    full: null, base: null, detail: null, fern: null, edgeGlow: null, bevel: null,
    work: null, fernWork: null, meltMask: null,
    fw: 0, fh: 0, ub: null, Id: null, ee: null, re: null, Tc: null,
    Hb: null, Pb: null, zd: null, Za: null, kb: null, Ac: null, eg: -1,
    Me: null, yb: null, Fb: null, kd: null, ff: -1,
    meltField: null, meltSig: "", meltC: null, meltCtx: null, meltImg: null
  };

  function mkLayer(cw, ch, scaleDpr) {
    var c = trackCanvas(doc.createElement("canvas"));
    c.width = Math.max(1, Math.round(cw)); c.height = Math.max(1, Math.round(ch));
    var ctx = c.getContext && c.getContext("2d");
    if (ctx && scaleDpr) ctx.setTransform(scaleDpr, 0, 0, scaleDpr, 0, 0);
    return { canvas: c, ctx: ctx };
  }
  function mkOff(cw, ch) {
    var c = trackCanvas(doc.createElement("canvas"));
    c.width = Math.max(1, Math.round(cw)); c.height = Math.max(1, Math.round(ch));
    var o = c.getContext && c.getContext("2d");
    return (o && typeof o.createImageData === "function") ? { canvas: c, ctx: o } : null;
  }

  /* Exact uJe displacement map with fBM + superellipse SDF bevel + crack ripples */
  function buildDisplacementMap(w, h, rad, exp, cracks) {
    if (!hasSvgRefract || !feImageEl || !filterEl) return;
    try {
      var mw = clamp(Math.round(w * 0.5), 64, 512), mh = clamp(Math.round(h * 0.5), 32, 256);
      var off = mkOff(mw, mh);
      if (!off || typeof off.canvas.toDataURL !== "function") { hasSvgRefract = false; return; }
      var q = mw + 2, r = mh + 2, field = new Float32Array(q * r), sx = w / mw, sy = h / mh;
      for (var y = 0; y < r; y++) {
        var wy = (y - 0.5) * sy, rowOff = y * q;
        for (var x = 0; x < q; x++) field[rowOff + x] = jHe((x - 0.5) * sx, wy, seed);
      }
      var segs = [];
      for (var ci = 0; ci < cracks.length; ci++) {
        if (!cracks[ci].isPrimary) continue;
        var pts = cracks[ci].points;
        for (var pi = 0; pi < pts.length - 1; pi++) {
          var a = pts[pi], b = pts[pi + 1];
          segs.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, minX: Math.min(a.x, b.x) - 6.5, maxX: Math.max(a.x, b.x) + 6.5, minY: Math.min(a.y, b.y) - 6.5, maxY: Math.max(a.y, b.y) + 6.5 });
        }
      }
      var img = off.ctx.createImageData(mw, mh), data = img.data;
      var gradX = 5 / (2 * sx) * 3.9, gradY = 5 / (2 * sy) * 3.9;
      for (var ky = 0; ky < mh; ky++) {
        var my = (ky + 0.5) * sy, ta = (ky + 1) * q;
        for (var kx = 0; kx < mw; kx++) {
          var mx = (kx + 0.5) * sx, sdf = sdfRoundRect(mx, my, w, h, rad, exp), edgeW = smooth(1, 8, sdf), W = kx + 1;
          var gx = (field[ta + W + 1] - field[ta + W - 1]) * gradX;
          var gy = (field[ta + q + W] - field[ta - q + W]) * gradY;
          if (sdf > 0 && sdf < 24) {
            var bev = Math.sin(clamp((sdf - 1) / 23, 0, 1) * Math.PI) * 0.08;
            gx -= (sdfRoundRect(mx + 1.5, my, w, h, rad, exp) - sdf) / 1.5 * bev;
            gy -= (sdfRoundRect(mx, my + 1.5, w, h, rad, exp) - sdf) / 1.5 * bev;
          }
          for (var si = 0; si < segs.length; si++) {
            var sg = segs[si];
            if (mx < sg.minX || mx > sg.maxX || my < sg.minY || my > sg.maxY) continue;
            var vx = sg.bx - sg.ax, vy = sg.by - sg.ay, l2 = vx * vx + vy * vy;
            if (l2 < 1e-6) continue;
            var u2 = clamp(((mx - sg.ax) * vx + (my - sg.ay) * vy) / l2, 0, 1);
            var dx2 = mx - (sg.ax + vx * u2), dy2 = my - (sg.ay + vy * u2), d2 = dx2 * dx2 + dy2 * dy2;
            if (d2 < 36) {
              var len = Math.sqrt(l2), nx = -vy / len, ny = vx / len, side = dx2 * nx + dy2 * ny;
              var rip = Math.sin((side / 6) * Math.PI) * (1 - Math.sqrt(d2) / 6);
              gx += nx * rip * 0.42; gy += ny * rip * 0.42;
            }
          }
          gx = clamp(gx * edgeW, -1, 1); gy = clamp(gy * edgeW, -1, 1);
          var idx = (ky * mw + kx) * 4;
          data[idx] = clamp(Math.round(128 + gx * 127), 1, 255);
          data[idx + 1] = clamp(Math.round(128 + gy * 127), 1, 255);
          data[idx + 2] = 128; data[idx + 3] = 255;
        }
      }
      off.ctx.putImageData(img, 0, 0);
      var url = off.canvas.toDataURL("image/png");
      if (url && url.indexOf("data:image/") === 0) {
        filterEl.setAttribute("width", String(w)); filterEl.setAttribute("height", String(h));
        feImageEl.setAttribute("width", String(w)); feImageEl.setAttribute("height", String(h));
        feImageEl.setAttribute("href", url);
        try { feImageEl.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", url); } catch (e2) { }
        dispReady = true;
      } else hasSvgRefract = false;
    } catch (e) { hasSvgRefract = false; }
  }

  /* Exact yJe freeze-growth SDF field + Me corner-inward reveal mask */
  function buildFreezeFields(w, h, rad, exp) {
    var fw = clamp(Math.round(w * 0.5), 64, 480), fh = clamp(Math.round(h * 0.5), 32, 200);
    B.fw = fw; B.fh = fh; B.eg = -1; B.ff = -1;
    var ub = new Float32Array(fw * fh), Id = new Float32Array(fw * fh), ee = new Float32Array(fw * fh);
    var half = Math.max(1, Math.min(w, h) * 0.5);
    for (var y = 0; y < fh; y++) {
      var wy = (y + 0.5) / fh * h, ny = wy / h * 2 - 1;
      for (var x = 0; x < fw; x++) {
        var wx = (x + 0.5) / fw * w, nx = wx / w * 2 - 1, sdf = sdfRoundRect(wx, wy, w, h, rad, exp);
        var H = clamp(Math.max(0, sdf) / half, 0, 1), K = fbm(wx * 0.009, wy * 0.015, seed + 211, 2) - 0.5, M = y * fw + x;
        ub[M] = clamp(clamp(H * 0.42 + clamp(1 - Math.hypot(nx * 0.92, ny * 0.96) * 0.95, 0, 1) * 0.66 - Math.pow(Math.abs(nx), 1.4) * Math.pow(Math.abs(ny), 1.2) * 0.24, 0, 1) * 0.9 + (fbm(wx * 0.016 + K * 1.15, wy * 0.024 - K * 0.95, seed + 307, 3) - 0.5) * 0.34 * (0.22 + 0.78 * smooth(0, 0.18, H)), 0, 0.92);
        var A = smooth(-0.5, 2, sdf);
        Id[M] = A * (0.55 + 0.45 * smooth(0.28, 0.78, fbm(wx * 0.03, wy * 0.04, seed + 461, 2)));
        var c1 = 1 - Math.abs(vNoise(wx * 0.034, wy * 0.085, seed + 521) * 2 - 1);
        var c2 = 1 - Math.abs(vNoise(wx * 0.06 + 7.3, wy * 0.055, seed + 557) * 2 - 1);
        ee[M] = A * Math.max(c1 * c1 * Math.sqrt(c1), c2 * c2 * Math.sqrt(c2) * 0.75);
      }
    }
    var vals = [];
    for (var sy = 0; sy < fh; sy++) {
      var wy2 = (sy + 0.5) / fh * h;
      for (var sx = 0; sx < fw; sx++) if (sdfRoundRect((sx + 0.5) / fw * w, wy2, w, h, rad, exp) >= 0) vals.push(ub[sy * fw + sx]);
    }
    vals.sort(function (a, b) { return a - b; });
    var Tc = new Float32Array(101);
    for (var i = 0; i <= 100; i++) Tc[i] = vals.length ? vals[Math.min(vals.length - 1, Math.floor(i / 100 * (vals.length - 1)))] : i / 100;
    var re = new Float32Array(fw * fh), cw = w / fw, ch = h / fh;
    for (var ry = 0; ry < fh; ry++) {
      var ym = ry > 0 ? ry - 1 : ry, yp = ry < fh - 1 ? ry + 1 : ry;
      for (var rx = 0; rx < fw; rx++) {
        var xm = rx > 0 ? rx - 1 : rx, xp = rx < fw - 1 ? rx + 1 : rx;
        re[ry * fw + rx] = 1 / Math.max(0.0012, Math.hypot((ub[ry * fw + xp] - ub[ry * fw + xm]) / Math.max(1, xp - xm) / cw, (ub[yp * fw + rx] - ub[ym * fw + rx]) / Math.max(1, yp - ym) / ch));
      }
    }
    var Me = new Float32Array(fw * fh), span = Math.max(120, Math.min(w, 520));
    for (var my = 0; my < fh; my++) {
      var yw = (my + 0.5) / fh * h;
      for (var mx = 0; mx < fw; mx++) {
        var xw = (mx + 0.5) / fw * w;
        Me[my * fw + mx] = Math.min(0.22 + Math.max(0, sdfRoundRect(xw, yw, w, h, rad, exp)) / 55, Math.hypot(w - xw, yw * 1.4) / (span * 0.55), 0.12 + Math.hypot(xw, (h - yw) * 1.4) / (span * 0.5), 0.3 + Math.hypot(xw, yw * 1.4) / (span * 0.45), 0.34 + Math.hypot(w - xw, (h - yw) * 1.4) / (span * 0.45)) + (fbm(xw * 0.03, yw * 0.04, seed + 811, 2) - 0.5) * 0.2;
      }
    }
    B.ub = ub; B.Id = Id; B.ee = ee; B.re = re; B.Tc = Tc; B.Me = Me;
    B.Hb = mkOff(fw, fh); B.zd = B.Hb ? B.Hb.ctx.createImageData(fw, fh) : null;
    B.Za = mkOff(fw, fh); B.Ac = B.Za ? B.Za.ctx.createImageData(fw, fh) : null;
    B.yb = mkOff(fw, fh); B.kd = B.yb ? B.yb.ctx.createImageData(fw, fh) : null;
  }

  /* Build all 6 cached nJe layers using exact superellipse corner exp */
  function buildStaticLayers(w, h, rad, exp, dark, enabled, alpha) {
    var k = dark ? HHE : GHE, opacityScale = clamp(alpha / 0.8, 0.45, 1.25);
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    var canPix = false;
    try {
      var probe = frostCanvas.getContext && frostCanvas.getContext("2d");
      canPix = !!(probe && typeof probe.createImageData === "function" && typeof probe.drawImage === "function");
    } catch (e) { canPix = false; }

    var baseBody = mkLayer(pw, ph, dpr), bt = baseBody.ctx;
    if (bt) {
      bt.save(); roundRectPath(bt, 0, 0, w, h, rad, exp); if (typeof bt.clip === "function") bt.clip();
      var bodyAlpha = clamp((hasSvgRefract && dispReady ? k.zbd : k.ybd) * opacityScale * (dark ? 1.35 : 1.85), 0.12, 0.72);
      var bg = bt.createLinearGradient(0, 0, w * 0.25, h);
      bg.addColorStop(0, rgbaStr(k.uic, bodyAlpha * 0.88)); bg.addColorStop(0.55, rgbaStr(k.Abd, bodyAlpha * 0.92)); bg.addColorStop(1, rgbaStr(k.uic, bodyAlpha * 0.85));
      bt.fillStyle = bg; bt.fillRect(0, 0, w, h);
      if (typeof bt.createRadialGradient === "function") {
        var rg = bt.createRadialGradient(w * 0.5, h * 0.52, Math.min(w, h) * 0.22, w * 0.5, h * 0.5, w * 0.6);
        rg.addColorStop(0, rgbaStr(k.tic, 0)); rg.addColorStop(1, rgbaStr(k.tic, bodyAlpha * 0.52));
        bt.fillStyle = rg; bt.fillRect(0, 0, w, h);
      }
      if (canPix) {
        var vw = clamp(Math.round(w / 2), 80, 420), vh = clamp(Math.round(h / 2), 32, 180), vorOff = mkOff(vw, vh);
        if (vorOff) {
          var rngV = makeRng(seed + 701), plates = clamp(Math.round((w * h) / 4600), 12, 30);
          var px = new Float32Array(plates), py = new Float32Array(plates), ptint = new Float32Array(plates);
          for (var pi = 0; pi < plates; pi++) { px[pi] = rngV() * w; py[pi] = rngV() * h; ptint[pi] = (rngV() - 0.5) * 2; }
          var vImg = vorOff.ctx.createImageData(vw, vh), vD = vImg.data, wld = k.WLd, x_c = k.x_c, f8 = k.F8c, e8 = k.E8c;
          for (var by = 0; by < vh; by++) {
            var wy = (by + 0.5) / vh * h;
            for (var bx = 0; bx < vw; bx++) {
              var wx = (bx + 0.5) / vw * w, edgeFade = 1 - 0.85 * smooth(10, 42, sdfRoundRect(wx, wy, w, h, rad, exp));
              var milk = smooth(0.54, 0.84, fbm(wx * 0.0095 + (fbm(wx * 0.006, wy * 0.011, seed + 601, 2) - 0.5) * 2.1, wy * 0.02 + (fbm(wx * 0.006 + 5.2, wy * 0.011 + 1.3, seed + 643, 2) - 0.5) * 1.9, seed + 677, 3)) * k.VLd * edgeFade;
              var caus = Math.pow(clamp(1 - Math.abs(jHe(wx * 0.8, wy * 0.8, seed)) * 4.2, 0, 1), 3.6) * k.w_c * (0.35 + 0.65 * edgeFade);
              var d1 = 1e12, d2 = 1e12, tVal = 0;
              for (var qi = 0; qi < plates; qi++) { var dx = wx - px[qi], dy = wy - py[qi], dd = dx * dx + dy * dy; if (dd < d1) { d2 = d1; d1 = dd; tVal = ptint[qi]; } else if (dd < d2) d2 = dd; }
              var seam = Math.sqrt(d2) - Math.sqrt(d1), seamA = seam < 1.3 ? (1 - seam / 1.3) * (dark ? 0.032 : 0.055) : 0;
              var pA = Math.abs(tVal) * (dark ? 0.02 : 0.028), grn = (hash2(bx, by, seed + 991) - 0.5) * (dark ? 0.016 : 0.02);
              var rr = wld[0] * milk + x_c[0] * caus + f8[0] * seamA, gg = wld[1] * milk + x_c[1] * caus + f8[1] * seamA, bb = wld[2] * milk + x_c[2] * caus + f8[2] * seamA, aa = milk + caus + seamA;
              if (tVal >= 0) { rr += f8[0] * pA; gg += f8[1] * pA; bb += f8[2] * pA; } else { rr += e8[0] * pA; gg += e8[1] * pA; bb += e8[2] * pA; }
              aa += pA; if (grn > 0) { rr += f8[0] * grn; gg += f8[1] * grn; bb += f8[2] * grn; aa += grn; }
              if (aa > 0.002) { var di = (by * vw + bx) * 4, inv = 1 / aa; vD[di] = clamp(Math.round(rr * inv), 0, 255); vD[di + 1] = clamp(Math.round(gg * inv), 0, 255); vD[di + 2] = clamp(Math.round(bb * inv), 0, 255); vD[di + 3] = clamp(Math.round(aa * 255), 0, 255); }
            }
          }
          vorOff.ctx.putImageData(vImg, 0, 0); bt.drawImage(vorOff.canvas, 0, 0, w, h);
        }
      }
      bt.restore();
    }

    var sheenL = mkLayer(pw, ph, dpr), st = sheenL.ctx;
    if (st && canPix) {
      st.save(); roundRectPath(st, 0, 0, w, h, rad, exp); if (typeof st.clip === "function") st.clip();
      var sw = clamp(Math.round(w / 3), 64, 280), sh = clamp(Math.round(h / 3), 24, 120), sheenOff = mkOff(sw, sh);
      if (sheenOff) {
        var sImg = sheenOff.ctx.createImageData(sw, sh), sD = sImg.data, ab = k.aBd;
        for (var sy = 0; sy < sh; sy++) {
          var syW = (sy + 0.5) / sh * h, fd = syW / h;
          for (var sx = 0; sx < sw; sx++) {
            var sxW = (sx + 0.5) / sw * w, jn = jHe(sxW, syW, seed), pos = sxW / w * 0.88 + fd * 0.42 + jn * 0.045;
            var sA = (Math.exp(-Math.pow((pos - 0.36) / 0.12, 2)) * k.ZAd + Math.exp(-Math.pow((pos - 0.56) / 0.038, 2)) * k.RBc + Math.exp(-Math.pow((pos - 0.92) / 0.09, 2)) * k.RBc * 0.75) * (0.76 + 0.38 * clamp(jn + 0.25, -0.5, 1)) + (1 - fd) * (dark ? 0.025 : 0.08);
            sA = clamp(sA * (enabled ? 1 - 0.5 * smooth(h - 58, h - 40, syW) : 1), 0, 1);
            var si = (sy * sw + sx) * 4; sD[si] = ab[0]; sD[si + 1] = ab[1]; sD[si + 2] = ab[2]; sD[si + 3] = Math.round(sA * 255);
          }
        }
        sheenOff.ctx.putImageData(sImg, 0, 0); st.drawImage(sheenOff.canvas, 0, 0, w, h);
      }
      st.restore();
    }

    var fernL = mkLayer(pw, ph, dpr), shelfL = mkLayer(pw, ph, dpr), fc = fernL.ctx, sc = shelfL.ctx;
    if (fc && sc) {
      fc.save(); roundRectPath(fc, 0, 0, w, h, rad, exp); if (typeof fc.clip === "function") fc.clip();
      sc.save(); roundRectPath(sc, 0, 0, w, h, rad, exp); if (typeof sc.clip === "function") sc.clip();
      if (canPix) {
        var cw = clamp(Math.round(w * 0.55), 88, 520), ch = clamp(Math.round(h * 0.55), 36, 176), hOff = mkOff(cw, ch), kOff = mkOff(cw, ch);
        if (hOff && kOff) {
          var hImg = hOff.ctx.createImageData(cw, ch), hD = hImg.data, kImg = kOff.ctx.createImageData(cw, ch), kD = kImg.data;
          var La = k.fad[0], Ja = k.fad[1], Oa = k.fad[2], Ua = k.wNd[0], Bb = k.wNd[1], fc2 = k.wNd[2];
          var yc = dark ? 216 : 255, Ub = dark ? 240 : 255, Sb = dark ? 252 : 255, Yc = dark ? 108 : 152, Kc = dark ? 164 : 204, Bc = dark ? 200 : 234;
          var Hc = dark ? 2 : 44, wd = dark ? 12 : 116, Db = dark ? 22 : 166, Yb = dark ? 0.5 : 0.72;
          for (var mc = 0; mc < ch; mc++) {
            var Ec = (mc + 0.5) / ch * h, fd2 = Ec / h;
            for (var cc = 0; cc < cw; cc++) {
              var R = (cc + 0.5) / cw * w, T = R / w, W = sdfRoundRect(R, Ec, w, h, rad, exp);
              if (W < -1.5) continue;
              var aa = 0, Cc = 0, Gb = 0, Rb = 0, Ic = 0, qd = 0, Od = 0, Qd = 0;
              var ba = Math.pow(Math.abs(T * 2 - 1), 2.1), ha = smooth(0.65, 0, fd2), ma = smooth(0.35, 1, fd2);
              var sa = Math.exp(-Math.hypot(w - R, Ec * 1.5) / 70) + 0.72 * Math.exp(-Math.hypot(R, (h - Ec) * 1.5) / 58) + 0.42 * Math.exp(-Math.hypot(R, Ec * 1.5) / 48);
              if (W < 64) {
                var ta = vNoise(R * 0.19, Ec * 0.19, seed + 3691);
                sa = (4 + sa * 60) * (0.3 + 1.1 * fbm(R * 0.028, Ec * 0.038, seed + 3607, 3));
                if (W < sa) {
                  var Be = Math.pow(1 - Math.max(0, W) / Math.max(1, sa), 1.85), sA2 = clamp(Be * (0.52 + 0.68 * ta) * k.ead * opacityScale, 0, 0.75);
                  if (!dark) { var lt = Be * 0.3 * (0.55 + 0.45 * ta); aa += 118 * lt; Cc += 192 * lt; Gb += 234 * lt; Rb += lt; }
                  aa += La * sA2; Cc += Ja * sA2; Gb += Oa * sA2; Rb += sA2;
                }
                if (W < 16) {
                  ba = smooth(0.48, 0.82, fbm(R * 0.015 + 3.1, Ec * 0.022 + 1.7, seed + 4111, 3) + ba * ha * 0.42);
                  var lim = lerp(0.45, 0.85, ha) * (1 - ma * 0.52) * 6.2 * ba * (0.78 + 0.34 * vNoise(R * 0.09, Ec * 0.09, seed + 4219));
                  if (lim > 0.6 && W < lim + 1.6) {
                    if (W > lim * 0.65) { var sh2 = 1 - Math.abs(W - lim) / 1.6; if (sh2 > 0) { sh2 = sh2 * sh2 * (dark ? 0.28 : 0.16) * ba; Ic += Hc * sh2; qd += wd * sh2; Od += Db * sh2; Qd += sh2; } }
                    if (W < lim) { var u = clamp(W / lim, 0, 1), w1 = 1 - smooth(0, 0.72, u), xA = clamp((1 - smooth(0.42, 1, u)) * Yb * (0.86 + 0.18 * (hash2(cc, mc, seed + 4337) - 0.5)) * (0.55 + 0.45 * ba), 0, 0.92); Ic = lerp(Yc, yc, w1) * xA + Ic * (1 - xA); qd = lerp(Kc, Ub, w1) * xA + qd * (1 - xA); Od = lerp(Bc, Sb, w1) * xA + Od * (1 - xA); Qd = xA + Qd * (1 - xA); }
                  }
                }
              }
              if (T > 0.08 && T < 0.92 && fd2 > 0.1 && fd2 < 0.82) {
                var shn = fbm((R * 0.98 - Ec * 0.18) * 0.008, (R * 0.18 + Ec * 0.98) * 0.065, seed + 4507, 2);
                if (shn > 0.68) { var s2 = smooth(0.68, 0.86, shn) * smooth(0.08, 0.35, T) * smooth(0.92, 0.65, T) * smooth(0.1, 0.35, fd2) * smooth(0.82, 0.55, fd2) * k.vNd; if (s2 > 0.002) { Ic += Ua * s2; qd += Bb * s2; Od += fc2 * s2; Qd += s2; } }
              }
              var oi = (mc * cw + cc) * 4;
              if (Rb > 0.003) { var inv1 = 1 / Rb; hD[oi] = clamp(Math.round(aa * inv1), 0, 255); hD[oi + 1] = clamp(Math.round(Cc * inv1), 0, 255); hD[oi + 2] = clamp(Math.round(Gb * inv1), 0, 255); hD[oi + 3] = clamp(Math.round(Rb * 255), 0, 255); }
              if (Qd > 0.003) { var inv2 = 1 / Qd; kD[oi] = clamp(Math.round(Ic * inv2), 0, 255); kD[oi + 1] = clamp(Math.round(qd * inv2), 0, 255); kD[oi + 2] = clamp(Math.round(Od * inv2), 0, 255); kD[oi + 3] = clamp(Math.round(Qd * 255), 0, 255); }
            }
          }
          hOff.ctx.putImageData(hImg, 0, 0); fc.drawImage(hOff.canvas, 0, 0, w, h);
          kOff.ctx.putImageData(kImg, 0, 0); sc.drawImage(kOff.canvas, 0, 0, w, h);
        }
      }
      if (enabled) {
        var rng = makeRng(seed + 3571); fc.lineCap = "round";
        var fern = function (x, y, ang, len, lw, ja, depth) {
          if (len < 2.2 || ja < 0.04) return;
          var bend = (rng() - 0.5) * 0.14, bx = x + Math.cos(ang + bend * 0.5) * len * 0.5, by = y + Math.sin(ang + bend * 0.5) * len * 0.5;
          var ex = x + Math.cos(ang + bend) * len, ey = y + Math.sin(ang + bend) * len;
          if (k.wdc > 0.05 && depth <= 1) { fc.strokeStyle = rgbaStr(k.D4c, ja * k.wdc); fc.lineWidth = lw + 0.35; fc.beginPath(); fc.moveTo(x + 0.4, y + 0.5); if (typeof fc.quadraticCurveTo === "function") fc.quadraticCurveTo(bx + 0.4, by + 0.5, ex + 0.4, ey + 0.5); else fc.lineTo(ex + 0.4, ey + 0.5); fc.stroke(); }
          var fg = fc.createLinearGradient(x, y, ex, ey); fg.addColorStop(0, rgbaStr(k.vdc, ja)); fg.addColorStop(1, rgbaStr(k.vdc, ja * 0.12));
          fc.strokeStyle = fg; fc.lineWidth = lw; fc.beginPath(); fc.moveTo(x, y); if (typeof fc.quadraticCurveTo === "function") fc.quadraticCurveTo(bx, by, ex, ey); else fc.lineTo(ex, ey); fc.stroke();
          if (depth >= 2) return;
          var cnt = depth === 0 ? 4 : 2;
          for (var i = 1; i <= cnt; i++) { var frac = 0.22 + (i / (cnt + 0.6)) * 0.68, nx = lerp(x, ex, frac), ny = lerp(y, ey, frac), cl = len * (1 - frac * 0.55) * (depth === 0 ? 0.44 : 0.48) * (0.75 + rng() * 0.45), sp = 0.96 + (rng() - 0.5) * 0.22; if (rng() < 0.88) fern(nx, ny, ang + bend * frac + sp, cl, lw * 0.68, ja * 0.72, depth + 1); if (rng() < 0.88) fern(nx, ny, ang + bend * frac - sp, cl, lw * 0.68, ja * 0.72, depth + 1); }
        };
        var clusters = [{ x: w - 4, y: 4, ang: Math.PI * 0.74, sc: 1.25, cnt: 6 }, { x: w - 2, y: h * 0.32, ang: Math.PI * 0.92, sc: 0.7, cnt: 2 }, { x: w * 0.9, y: 0, ang: Math.PI * 0.6, sc: 0.75, cnt: 2 }, { x: 3, y: h - 3, ang: -Math.PI * 0.26, sc: 0.8, cnt: 3 }, { x: 0, y: h * 0.7, ang: -Math.PI * 0.05, sc: 0.5, cnt: 1 }, { x: 4, y: 4, ang: Math.PI * 0.26, sc: 0.55, cnt: 2 }];
        for (var ci2 = 0; ci2 < clusters.length; ci2++) { var cl2 = clusters[ci2]; for (var fi = 0; fi < cl2.cnt; fi++) { var fa = cl2.ang + (fi - (cl2.cnt - 1) * 0.5) * 0.42 + (rng() - 0.5) * 0.18; fern(cl2.x + (rng() - 0.5) * 6, cl2.y + (rng() - 0.5) * 4, fa, (18 + rng() * 20) * cl2.sc, 0.62, k.C4c * opacityScale * (0.68 + rng() * 0.32), 0); } }
      }
      fc.restore(); sc.restore();
    }

    var detailL = mkLayer(pw, ph, dpr), dc = detailL.ctx;
    if (dc && enabled) {
      dc.save(); roundRectPath(dc, 0, 0, w, h, rad, exp); if (typeof dc.clip === "function") dc.clip();
      var bRng = makeRng(seed + 2311);
      var drawBubble = function (bx, by, br, tier) {
        bx += 0.5 * tier * 0.9; by += 0.7 * tier * 0.9; var ry = br * 0.94;
        if (tier > 0.66) { dc.fillStyle = k.CYc; dc.beginPath(); if (typeof dc.ellipse === "function") dc.ellipse(bx, by, br, ry, 0, 0, Math.PI * 2); else dc.arc(bx, by, br, 0, Math.PI * 2); dc.fill(); dc.strokeStyle = k.DYc; dc.lineWidth = 0.45; dc.stroke(); }
        else if (tier > 0.32) { dc.fillStyle = k.FYc; dc.beginPath(); if (typeof dc.ellipse === "function") dc.ellipse(bx, by, br, ry, 0, 0, Math.PI * 2); else dc.arc(bx, by, br, 0, Math.PI * 2); dc.fill(); dc.strokeStyle = k.GYc; dc.lineWidth = 0.5; dc.stroke(); }
        else { dc.fillStyle = k.HYc; dc.beginPath(); if (typeof dc.ellipse === "function") dc.ellipse(bx, by, br, ry, 0, 0, Math.PI * 2); else dc.arc(bx, by, br, 0, Math.PI * 2); dc.fill(); if (br >= 0.85) { dc.fillStyle = k.EYc; dc.beginPath(); dc.arc(bx - br * 0.28, by - ry * 0.28, Math.max(0.32, br * 0.28), 0, Math.PI * 2); dc.fill(); } }
      };
      var bClusters = clamp(Math.round(w / 300), 1, 3);
      for (var bc = 0; bc < bClusters; bc++) { var cx2 = (0.1 + bRng() * 0.8) * w, cy2 = (0.18 + bRng() * 0.64) * h; if (cx2 < 220 && cy2 < 42) cy2 += 30; var rx = 14 + bRng() * 24, ry2 = 8 + bRng() * 13, cnt2 = 6 + Math.floor(bRng() * 8); for (var bi = 0; bi < cnt2; bi++) { var ba2 = bRng() * Math.PI * 2, bu = Math.pow(bRng(), 0.75), bt2 = bRng(); drawBubble(cx2 + Math.cos(ba2) * rx * bu, cy2 + Math.sin(ba2) * ry2 * bu, bt2 > 0.66 ? 0.9 + bRng() * 1.35 : bt2 > 0.32 ? 0.65 + bRng() : 0.4 + bRng() * 0.72, bt2); } }
      for (var ci3 = 0; ci3 < cachedCracks.length; ci3++) { if (!cachedCracks[ci3].isPrimary) continue; var cPts = cachedCracks[ci3].points; for (var cp = 1; cp < cPts.length - 1; cp++) { if (bRng() > 0.42) continue; drawBubble(cPts[cp].x + (bRng() - 0.5) * 9, cPts[cp].y + (bRng() - 0.5) * 9, 0.45 + bRng() * 0.95, 0.15 + bRng() * 0.65); } }
      var ambCount = clamp(Math.round((w * h) / 9000), 5, 14);
      for (var ab2 = 0; ab2 < ambCount; ab2++) drawBubble(10 + bRng() * (w - 20), 8 + bRng() * (h - 16), 0.4 + bRng() * 0.95, bRng());

      var pStep = stepSizeFor(dpr), qSize = pStep / dpr, cols = Math.ceil((w * dpr) / pStep), rows = Math.ceil((h * dpr) / pStep);
      var crackBuckets = new Map();
      var cPlot = function (colStr, gx, gy) {
        if (gx < 0 || gy < 0 || gx >= cols || gy >= rows) return;
        if (sdfRoundRect((gx + 0.5) * qSize, (gy + 0.5) * qSize, w, h, rad, exp) < 0.5) return;
        var a = crackBuckets.get(colStr); if (!a) { a = []; crackBuckets.set(colStr, a); } a.push(gx, gy);
      };
      for (var ki = 0; ki < cachedCracks.length; ki++) {
        var ck = cachedCracks[ki], pts = ck.points; if (pts.length < 2) continue;
        var tot = 0, cells = [], prevX = NaN, prevY = NaN, acc = 0;
        for (var t0 = 0; t0 < pts.length - 1; t0++) tot += Math.hypot(pts[t0 + 1].x - pts[t0].x, pts[t0 + 1].y - pts[t0].y);
        for (var t1 = 0; t1 < pts.length - 1; t1++) {
          var pa = pts[t1], pb = pts[t1 + 1], slen = Math.hypot(pb.x - pa.x, pb.y - pa.y), nStep = Math.max(1, Math.ceil(slen / (qSize * 0.5)));
          for (var s = 0; s <= nStep; s++) {
            var frac = s / nStep, gx = Math.floor((pa.x + (pb.x - pa.x) * frac) / qSize), gy = Math.floor((pa.y + (pb.y - pa.y) * frac) / qSize);
            if (gx !== prevX || gy !== prevY) { var prg = (acc + slen * frac) / Math.max(1, tot); if (!isNaN(prevX) && gx !== prevX && gy !== prevY) cells.push(gx, prevY, prg); cells.push(gx, gy, prg); prevX = gx; prevY = gy; }
          }
          acc += slen;
        }
        var last = pts[pts.length - 1], fades = !ck.isPrimary || (last.x > 4 && last.x < w - 4 && last.y > 4 && last.y < h - 4);
        var cHi = rgbaStr(k.Ybc, Math.round(clamp(k.Xbc * ck.alpha * opacityScale, 0, 1) * 20) / 20);
        var cLo = rgbaStr(k.Ybc, Math.round(clamp(k.Xbc * ck.alpha * 0.55 * opacityScale, 0, 1) * 20) / 20);
        var cSh = rgbaStr(k.G2c, Math.round(clamp(k.F2c * ck.alpha * opacityScale, 0, 1) * 20) / 20);
        for (var ci4 = 0; ci4 < cells.length; ci4 += 3) {
          var cx0 = cells[ci4], cy0 = cells[ci4 + 1], pf = cells[ci4 + 2];
          if (fades && pf > 0.55 && rV(cx0, cy0) < (pf - 0.55) / 0.45) continue;
          cPlot(cSh, cx0, cy0 + 1); cPlot(fades && pf > 0.4 ? cLo : cHi, cx0, cy0);
        }
      }
      dc.save(); dc.setTransform(1, 0, 0, 1, 0, 0); dc.imageSmoothingEnabled = false;
      crackBuckets.forEach(function (pts2, cStr) {
        dc.fillStyle = cStr; dc.beginPath();
        for (var ii = 0; ii < pts2.length; ii += 2) {
          if (typeof dc.rect === "function") dc.rect(pts2[ii] * pStep, pts2[ii + 1] * pStep, pStep, pStep);
          else dc.fillRect(pts2[ii] * pStep, pts2[ii + 1] * pStep, pStep, pStep);
        }
        if (typeof dc.rect === "function" && typeof dc.fill === "function") dc.fill();
      });
      dc.restore(); dc.restore();
    }

    var edgeL = mkLayer(pw, ph, dpr), ec = edgeL.ctx;
    if (ec && canPix) {
      var ew = clamp(Math.round(w * 0.75), 96, 720), eh = clamp(Math.round(h * 0.75), 40, 240), edgeOff = mkOff(ew, eh);
      if (edgeOff) {
        var eImg = edgeOff.ctx.createImageData(ew, eh), eD = eImg.data;
        var er = dark ? 116 : 86, eg = dark ? 198 : 164, eb = dark ? 242 : 228, eBase = (dark ? 0.6 : 0.52) * opacityScale;
        for (var ey = 0; ey < eh; ey++) {
          var eyW = (ey + 0.5) / eh * h, topBoost = 1 + 0.35 * smooth(0.5, 0, eyW / h);
          for (var ex = 0; ex < ew; ex++) {
            var sd = sdfRoundRect((ex + 0.5) / ew * w, eyW, w, h, rad, exp);
            if (sd < -0.5 || sd > 18) continue;
            var d0 = Math.max(0, sd), ea = eBase * topBoost * (0.72 * Math.exp(-d0 / 2.4) + 0.28 * Math.exp(-d0 / 7.5));
            var ei = (ey * ew + ex) * 4; eD[ei] = er; eD[ei + 1] = eg; eD[ei + 2] = eb; eD[ei + 3] = clamp(Math.round(ea * 255), 0, 255);
          }
        }
        edgeOff.ctx.putImageData(eImg, 0, 0);
        ec.save(); roundRectPath(ec, 0, 0, w, h, rad, exp); if (typeof ec.clip === "function") ec.clip(); ec.drawImage(edgeOff.canvas, 0, 0, w, h); ec.restore();
      }
    }

    var bevelL = mkLayer(pw, ph, dpr), bc2 = bevelL.ctx;
    if (bc2) {
      bc2.save(); bc2.globalAlpha = clamp(opacityScale, 0.35, 1); roundRectPath(bc2, 0, 0, w, h, rad, exp); if (typeof bc2.clip === "function") bc2.clip();
      bc2.strokeStyle = k.Oxd; bc2.lineWidth = 2.5; roundRectPath(bc2, 1.25, 1.25, w - 2.5, h - 2.5, Math.max(0, rad - 1.25), exp); bc2.stroke();
      var brd = bc2.createLinearGradient(0, 0, w * 0.25, h); brd.addColorStop(0, k.Pxd); brd.addColorStop(0.45, k.szc); brd.addColorStop(1, k.Nxd);
      bc2.strokeStyle = brd; bc2.lineWidth = 1; roundRectPath(bc2, 0.5, 0.5, w - 1, h - 1, Math.max(0, rad - 0.5), exp); bc2.stroke();
      if (!dark) {
        bc2.strokeStyle = "rgba(255, 255, 255, 0.78)"; bc2.lineWidth = 1; roundRectPath(bc2, 1.5, 1.5, w - 3, h - 3, Math.max(0, rad - 1.5), exp); bc2.stroke();
        bc2.strokeStyle = k.szc; bc2.lineWidth = 1; roundRectPath(bc2, 0.5, 0.5, w - 1, h - 1, Math.max(0, rad - 0.5), exp); bc2.stroke();
      }
      bc2.restore();
    }

    var Wa = mkLayer(pw, ph, dpr), full = mkLayer(pw, ph, dpr);
    if (canPix && Wa.ctx && full.ctx) {
      Wa.ctx.drawImage(baseBody.canvas, 0, 0, w, h);
      Wa.ctx.drawImage(sheenL.canvas, 0, 0, w, h);
      Wa.ctx.drawImage(shelfL.canvas, 0, 0, w, h);

      full.ctx.drawImage(baseBody.canvas, 0, 0, w, h);
      full.ctx.drawImage(shelfL.canvas, 0, 0, w, h);
      full.ctx.save(); full.ctx.globalAlpha = clamp(opacityScale, 0.35, 1); full.ctx.drawImage(detailL.canvas, 0, 0, w, h); full.ctx.restore();
      full.ctx.drawImage(sheenL.canvas, 0, 0, w, h);
      full.ctx.drawImage(fernL.canvas, 0, 0, w, h);
      full.ctx.drawImage(edgeL.canvas, 0, 0, w, h);
      full.ctx.drawImage(bevelL.canvas, 0, 0, w, h);
    }
    B.base = Wa; B.detail = detailL; B.fern = fernL; B.edgeGlow = edgeL; B.bevel = bevelL; B.full = full;
    B.work = mkLayer(pw, ph, dpr); B.fernWork = mkLayer(pw, ph, dpr);
    if (canPix) buildFreezeFields(w, h, rad, exp);
  }

  /* Exact wJe organic multi-sine radial melt distance field */
  function computeMeltField(thawP, ox, oy, cols, rows, qSize) {
    var sig = thawP.toFixed(5) + "|" + ox.toFixed(2) + "|" + oy.toFixed(2) + "|" + cols + "|" + rows + "|" + qSize.toFixed(4);
    if (B.meltField && B.meltSig === sig) return B.meltField;
    var n = cols * rows; if (!B.meltField || B.meltField.length !== n) B.meltField = new Float32Array(n);
    B.meltSig = sig; var h = B.meltField;
    var maxR = Math.max(Math.hypot(ox, oy), Math.hypot(width - ox, oy), Math.hypot(ox, height - oy), Math.hypot(width - ox, height - oy)) + 8;
    var a = clamp((thawP - 0.06) / 0.74, 0, 1), g = maxR * (1 - (1 - a) * (1 - a));
    if (g <= 0.25) { h.fill(-1e4); return h; }
    var amp = (0.12 * g + Math.min(5, g * 0.35)) * (1 - smooth(0.62, 0.98, g / Math.max(1, maxR)));
    var rng = makeRng((seed ^ Math.round(ox * 31 + oy * 17) ^ 24301) >>> 0);
    var p1 = rng() * Math.PI * 2, p2 = rng() * Math.PI * 2, p3 = rng() * Math.PI * 2;
    var tp = thawP * 1.6, ns = (seed + 7331) >>> 0, hi = g + amp + qSize, lo = g - amp - 24 - qSize * 4;
    for (var y = 0; y < rows; y++) {
      var my = (y + 0.5) * qSize, dy = my - oy;
      for (var x = 0; x < cols; x++) {
        var mx = (x + 0.5) * qSize, dx = mx - ox, dist = Math.sqrt(dx * dx + dy * dy), idx = y * cols + x;
        if (dist > hi + 24) { h[idx] = g - dist - amp; continue; }
        if (dist < lo) { h[idx] = g - dist + amp; continue; }
        var ang = Math.atan2(dy, dx);
        h[idx] = g + amp * ((0.55 * Math.sin(2 * ang + p1 + tp) + 0.3 * Math.sin(3 * ang + p2 - tp * 0.7) + 0.15 * Math.sin(5 * ang + p3)) * 0.7 + (vNoise(mx / 38 + tp, my / 38, ns) * 2 - 1) * 0.3) - dist;
      }
    }
    return h;
  }

  /* Exact xJe wet rim + frost highlight along melting frontier */
  function drawMeltRim(ctx, field, thawP, freezeP, cols, rows, pStep, qSize) {
    var q = smooth(0.3, 0.9, freezeP);
    if (q <= 0.01) return;
    var e = (1 - smooth(0.7, 0.86, thawP)) * q, K = (1 - smooth(0.45, 0.85, thawP)) * q;
    if (e <= 0.01 && K <= 0.01) return;
    var dark = curDark, qRgb = dark ? [6, 22, 36] : [62, 120, 168], mRgb = dark ? [120, 186, 220] : [255, 255, 255];
    var fRgb = dark ? [122, 192, 228] : [146, 204, 240], rRgb = dark ? [200, 236, 252] : [255, 255, 255];
    var qt = function (v) { return Math.round(clamp(v, 0, 1) * 4) / 4; };
    var c1 = rgbaStr(qRgb, (dark ? 0.62 : 0.4) * qt(e)), c2 = rgbaStr(qRgb, (dark ? 0.34 : 0.22) * qt(e));
    var cM = rgbaStr(mRgb, (dark ? 0.38 : 0.6) * qt(e)), cR = rgbaStr(rRgb, (dark ? 0.55 : 0.75) * qt(K));
    var cW = [dark ? 0.17 : 0.26, dark ? 0.09 : 0.14, dark ? 0.04 : 0.06].map(function (v) { return rgbaStr(fRgb, v * qt(K)); });
    var hSeed = (seed + 4409) >>> 0, buckets = new Map();
    var plot = function (col, gx, gy) { var a = buckets.get(col); if (!a) { a = []; buckets.set(col, a); } a.push(gx, gy); };
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var aa = field[y * cols + x]; if (aa < -qSize * 2 || aa > 24) continue;
        var ma = aa / qSize;
        if (e > 0.01 && ma < -0.5) { if (rV(x, y) < 0.5) plot(c2, x, y); }
        else if (e > 0.01 && ma < 0.6) plot(c1, x, y);
        else if (e > 0.01 && ma < 1.6) { if (rV(x, y) < 0.55) plot(cM, x, y); }
        else if (K > 0.01) {
          var tier = aa < 8 ? 0 : aa < 16 ? 1 : 2;
          if (tier < 2 || rV(x, y) < 0.5) plot(cW[tier], x, y);
          if (ma < 7 && hash2(x, y, hSeed) < 0.018) plot(cR, x, y);
        }
      }
    }
    ctx.save(); roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp); if (typeof ctx.clip === "function") ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = false;
    buckets.forEach(function (pts, col) {
      ctx.fillStyle = col; ctx.beginPath();
      for (var i = 0; i < pts.length; i += 2) {
        if (typeof ctx.rect === "function") ctx.rect(pts[i] * pStep, pts[i + 1] * pStep, pStep, pStep);
        else ctx.fillRect(pts[i] * pStep, pts[i + 1] * pStep, pStep, pStep);
      }
      if (typeof ctx.rect === "function" && typeof ctx.fill === "function") ctx.fill();
    });
    ctx.restore();
  }

  function setFrozenAttr(on) {
    try {
      var el = doc && doc.documentElement;
      if (!el) return;
      if (on && typeof el.setAttribute === "function") el.setAttribute("data-zu-frostrink-frozen", "1");
      else if (!on && typeof el.removeAttribute === "function") el.removeAttribute("data-zu-frostrink-frozen");
    } catch (e) { }
  }

  /* Update SVG refraction filter + CSS visibility */
  function applyVisualState() {
    var active = curFrozen || curThawP > 0.001;
    /* 输入首事件当下撤除遮挡：occlLifted 期间折射/毛玻璃一律退出（backdropFilter→none），
     * 融冰画布动画继续走完（不阻塞命中，pointer-events 恒 none） */
    var rf = occlLifted
      ? { active: false, erb: 0, arb: 0, Zqb: 0, hfa: 0, Wzc: 1, Z0c: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0" }
      : calcRefract(curDark, curBlur, curDimmed, curFreezeP, curThawP);
    if (!active || curThawP >= 0.999) {
      setFrozenAttr(false);
      box.style.opacity = "0"; box.style.transform = "scale(0.996)";
      refractLayer.style.backdropFilter = "none"; refractLayer.style.webkitBackdropFilter = "none";
      try { refractLayer.style.removeProperty("mask-image"); refractLayer.style.removeProperty("-webkit-mask-image"); } catch (e) { }
      frostCanvas.style.opacity = "1"; sceneCanvas.style.opacity = "1"; refractLayer.style.opacity = "1";
      return;
    }
    setFrozenAttr(!curDimmed);
    box.style.opacity = "1"; box.style.transform = "scale(1)";
    if (curDimmed) {
      if (curHoverPt) {
        var mRad = Math.round(Math.min(82, Math.max(46, Math.min(width, height) * 0.72)));
        var mCss = "radial-gradient(circle " + mRad + "px at " + Math.round(curHoverPt.x) + "px " + Math.round(curHoverPt.y) + "px, transparent 0%, rgba(0,0,0,0.45) 62%, black 100%)";
        refractLayer.style.opacity = "0.85";
        refractLayer.style.backdropFilter = curBlur > 0 ? "blur(" + Math.max(0.6, curBlur * 0.28).toFixed(1) + "px)" : "none";
        refractLayer.style.webkitBackdropFilter = refractLayer.style.backdropFilter;
        try { refractLayer.style.setProperty("mask-image", mCss); refractLayer.style.setProperty("-webkit-mask-image", mCss); } catch (e) { }
        frostCanvas.style.opacity = "0.78";
        sceneCanvas.style.opacity = "0.45";
      } else {
        refractLayer.style.opacity = "0";
        refractLayer.style.backdropFilter = "none"; refractLayer.style.webkitBackdropFilter = "none";
        try { refractLayer.style.removeProperty("mask-image"); refractLayer.style.removeProperty("-webkit-mask-image"); } catch (e) { }
        frostCanvas.style.opacity = "0.22"; sceneCanvas.style.opacity = "0";
      }
      return;
    }
    try { refractLayer.style.removeProperty("mask-image"); refractLayer.style.removeProperty("-webkit-mask-image"); } catch (e) { }
    refractLayer.style.opacity = "1";
    var bf = "none";
    if (hasSvgRefract && dispReady && curBlur > 0 && rf.active) {
      dispR.setAttribute("scale", String(rf.erb));
      dispG.setAttribute("scale", String(rf.arb));
      dispB.setAttribute("scale", String(rf.Zqb));
      finalMat.setAttribute("values", rf.Z0c);
      bf = 'url("#' + uid + '") blur(' + rf.hfa.toFixed(2) + "px) saturate(" + rf.Wzc + ")";
    } else if (curBlur > 0 && rf.active) {
      bf = "blur(" + Math.max(0.8, curBlur * 0.35 * smooth(0.42, 0.96, curFreezeP)).toFixed(1) + "px) saturate(1.06)";
    }
    refractLayer.style.backdropFilter = bf;
    refractLayer.style.webkitBackdropFilter = bf;
    frostCanvas.style.opacity = "1";
    sceneCanvas.style.opacity = "1";
  }

  /* Render exact nJe frame at arbitrary freezeP (0..1) and thawP (0..1) from origin,
   * plus optional ambient fxState: { clockSec, aurora, wipeP, hoverPt } */
  function renderFrame(freezeP, thawP, origin, fxState) {
    curFreezeP = clamp(freezeP !== undefined ? freezeP : 1, 0, 1);
    curThawP = clamp(thawP !== undefined ? thawP : 0, 0, 1);
    curThawOrigin = origin || { x: width * 0.5, y: height * 0.4 };
    var fx = fxState && typeof fxState === "object" ? fxState : null;
    if (fx && fx.hoverPt !== undefined) curHoverPt = fx.hoverPt;
    applyVisualState();
    var ctx = null;
    try { ctx = frostCanvas.getContext("2d"); } catch (e) { }
    if (!ctx || width <= 0 || height <= 0) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (curFreezeP <= 0.002 || curThawP >= 0.999) return;
    if (typeof ctx.drawImage !== "function" || !B.full || !B.work || !B.work.ctx) {
      roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp);
      ctx.fillStyle = curDark ? "rgba(14,48,72,0.4)" : "rgba(126,194,236,0.4)";
      if (typeof ctx.fill === "function") ctx.fill();
      return;
    }
    function drawAmbientOverlays() {
      var clockSec = fx && typeof fx.clockSec === "number" ? fx.clockSec : 0;
      var aurora = fx && typeof fx.aurora === "number" ? clamp(fx.aurora, 0, 1) : 0;
      var wipeP = fx && typeof fx.wipeP === "number" ? clamp(fx.wipeP, 0, 1) : 0;
      var pStep2 = curPixelScale === 1 ? 1.5 : 2;
      if (aurora > 0.01 && curFreezeP > 0.5 && curThawP <= 0.01) {
        ctx.save();
        roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp);
        if (typeof ctx.clip === "function") ctx.clip();
        var stepX = 16, bandH = Math.min(38, Math.max(20, height * 0.38));
        for (var ax = 0; ax < width; ax += stepX) {
          var wave = Math.sin(ax * 0.02 + clockSec * 0.85) * 0.5 + 0.5;
          var wave2 = Math.cos(ax * 0.014 - clockSec * 0.6) * 0.5 + 0.5;
          var colA = (0.04 + 0.14 * wave * wave2) * aurora * curFreezeP;
          var rr = Math.round(lerp(56, 148, wave2)), gg = Math.round(lerp(228, 174, wave)), bb = Math.round(lerp(212, 250, wave));
          var hTop = Math.round((bandH * (0.48 + 0.52 * wave)) / pStep2) * pStep2;
          var b1 = Math.round(hTop * 0.35), b2 = Math.round(hTop * 0.68);
          ctx.fillStyle = "rgba(" + rr + "," + gg + "," + bb + "," + (colA * 0.45).toFixed(3) + ")";
          ctx.fillRect(ax, 0, stepX, b1);
          ctx.fillStyle = "rgba(" + rr + "," + gg + "," + bb + "," + colA.toFixed(3) + ")";
          ctx.fillRect(ax, b1, stepX, Math.max(1, b2 - b1));
          ctx.fillStyle = "rgba(" + rr + "," + gg + "," + bb + "," + (colA * 0.35).toFixed(3) + ")";
          ctx.fillRect(ax, b2, stepX, Math.max(1, hTop - b2));
        }
        ctx.restore();
      }
      if (curDimmed && curHoverPt && typeof ctx.save === "function") {
        ctx.save();
        roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp);
        if (typeof ctx.clip === "function") ctx.clip();
        if (typeof ctx.createRadialGradient === "function") {
          var rad = Math.min(82, Math.max(46, Math.min(width, height) * 0.72));
          var holeG = ctx.createRadialGradient(curHoverPt.x, curHoverPt.y, rad * 0.16, curHoverPt.x, curHoverPt.y, rad);
          holeG.addColorStop(0, "rgba(0,0,0,0.92)");
          holeG.addColorStop(0.62, "rgba(0,0,0,0.52)");
          holeG.addColorStop(1, "rgba(0,0,0,0)");
          ctx.globalCompositeOperation = "destination-out";
          ctx.fillStyle = holeG;
          ctx.fillRect(curHoverPt.x - rad, curHoverPt.y - rad, rad * 2, rad * 2);
        }
        ctx.globalCompositeOperation = "source-over";
        var spDecay = clamp((fx && typeof fx.dt === "number" ? fx.dt : 0.016) * 2.2, 0.005, 0.18);
        for (var si = curSparkles.length - 1; si >= 0; si--) {
          var sp = curSparkles[si];
          sp.life -= spDecay;
          if (sp.life <= 0) { curSparkles.splice(si, 1); continue; }
          ctx.fillStyle = curDark ? "rgba(218,246,255," + clamp(sp.life * 0.7, 0, 0.7).toFixed(2) + ")" : "rgba(255,255,255," + clamp(sp.life * 0.85, 0, 0.85).toFixed(2) + ")";
          ctx.fillRect(Math.round(sp.x), Math.round(sp.y - (1 - sp.life) * 8), sp.sz, sp.sz);
        }
        ctx.restore();
      }
      if (curFreezeP < 0.99) {
        if (!preludeFlakes) preludeFlakes = ensurePreludeFlakes(width, height, seed);
        ctx.save();
        roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp);
        if (typeof ctx.clip === "function") ctx.clip();
        var fFade = clamp(curFreezeP / 0.15, 0, 1) * (1 - smooth(0.84, 0.99, curFreezeP));
        ctx.fillStyle = curDark ? "rgba(220,244,255," + (0.65 * fFade).toFixed(2) + ")" : "rgba(255,255,255," + (0.8 * fFade).toFixed(2) + ")";
        for (var fi = 0; fi < preludeFlakes.length; fi++) {
          var fl = preludeFlakes[fi];
          var fx2 = ((fl.x + fl.vx * clockSec + Math.sin(clockSec * 1.9 + fl.ph) * 8) % width + width) % width;
          var fy2 = ((fl.y + fl.vy * clockSec) % height + height) % height;
          ctx.fillRect(Math.round(fx2), Math.round(fy2), fl.sz, fl.sz);
        }
        ctx.restore();
      }
      if (impacts.length) {
        ctx.save();
        roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp);
        if (typeof ctx.clip === "function") ctx.clip();
        var dtI = fx && typeof fx.dt === "number" ? clamp(fx.dt, 0, 0.05) : 0.016;
        for (var ii = impacts.length - 1; ii >= 0; ii--) {
          var im = impacts[ii];
          im.age += dtI;
          if (im.age >= 0.9) { impacts.splice(ii, 1); continue; }  /* 寿命截止：整组消散完毕 */
          var fade = im.age < 0.5 ? 1 : 1 - (im.age - 0.5) / 0.4;  /* 前半程常亮，后半程淡出 */
          ctx.strokeStyle = rgbaStr(curDark ? [206, 236, 252] : [255, 255, 255], clamp(0.5 * fade, 0, 1));
          ctx.lineWidth = 1;
          for (var li = 0; li < im.lines.length; li++) {
            var ptsI = im.lines[li];
            ctx.beginPath(); ctx.moveTo(ptsI[0].x, ptsI[0].y);
            for (var pi2 = 1; pi2 < ptsI.length; pi2++) ctx.lineTo(ptsI[pi2].x, ptsI[pi2].y);
            ctx.stroke();
          }
          for (var si3 = 0; si3 < im.shards.length; si3++) {
            var sh3 = im.shards[si3];
            sh3.x += sh3.vx * dtI; sh3.y += sh3.vy * dtI; sh3.vy += 26 * dtI;  /* 碎冰外抛坠落消散 */
            ctx.fillStyle = rgbaStr(curDark ? [218, 244, 255] : [255, 255, 255], clamp(0.75 * fade, 0, 1));
            ctx.fillRect(Math.round(sh3.x), Math.round(sh3.y), sh3.sz, sh3.sz);
          }
        }
        ctx.restore();
      }
      if (wipeP > 0.005 && wipeP < 0.995) {
        ctx.save();
        roundRectPath(ctx, 0, 0, width, height, borderRadius, curCornerExp);
        if (typeof ctx.clip === "function") ctx.clip();
        var wX = lerp(-width * 0.24, width * 1.24, wipeP);
        var rngW = makeRng((seed + Math.floor(wipeP * 97) * 31) >>> 0);
        var cntW = clamp(Math.round((width * height) / 380), 28, 120);
        var envW = Math.sin(wipeP * Math.PI);
        for (var wi = 0; wi < cntW; wi++) {
          var px = wX + (rngW() - 0.5) * width * 0.28;
          var py = rngW() * height;
          var sz = rngW() < 0.4 ? 3 : 2;
          ctx.fillStyle = curDark ? "rgba(218,244,255," + clamp(envW * (0.35 + rngW() * 0.55), 0, 0.9).toFixed(2) + ")" : "rgba(255,255,255," + clamp(envW * (0.45 + rngW() * 0.5), 0, 0.95).toFixed(2) + ")";
          ctx.fillRect(Math.round(px), Math.round(py), sz, sz);
        }
        ctx.restore();
      }
    }
    /* Fast path: fully frozen, not thawing */
    if (curFreezeP >= 0.998 && curThawP <= 0.001) {
      ctx.drawImage(B.full.canvas, 0, 0, width, height);
      drawAmbientOverlays();
      return;
    }
    var n = B.work.ctx;
    n.save(); n.setTransform(dpr, 0, 0, dpr, 0, 0); n.clearRect(0, 0, width, height);
    if (curFreezeP >= 0.998) {
      n.drawImage(B.full.canvas, 0, 0, width, height);
    } else {
      var r = clamp((curFreezeP - 0.45) / 0.55, 0, 1), q = clamp(curFreezeP / 0.5, 0, 1);
      if (r > 0.001) {
        n.globalCompositeOperation = "source-over"; n.globalAlpha = 1;
        n.drawImage(B.base.canvas, 0, 0, width, height);
        var du = clamp((curFreezeP - 0.6) / 0.38, 0, 1);
        if (du > 0.01) { n.globalAlpha = du; n.drawImage(B.detail.canvas, 0, 0, width, height); }
        if (B.Hb && B.zd && B.Za && B.Ac && Math.abs(r - B.eg) >= 0.002) {
          B.eg = r;
          var pal = curDark ? HHE : GHE, ar = pal.aad[0], ag = pal.aad[1], ab = pal.aad[2], am = pal.Z$c * 255;
          var C = r >= 1 || B.Tc.length < 101 ? 0.97 : (function () { var idx = r * 100, fl = Math.floor(idx); return lerp(B.Tc[fl], B.Tc[Math.min(100, fl + 1)], idx - fl) + 0.004; })();
          var hD = B.zd.data, aD = B.Ac.data, ub = B.ub, Id = B.Id, ee = B.ee, re = B.re, len = ub.length;
          for (var i = 0; i < len; i++) {
            var X = ee[i], val = (C - ub[i]) * re[i] + (X - 0.2) * 6, o = i * 4, ba = 0, ha = 0;
            if (val >= 7) ba = 255; else if (val > 0) { var t2 = val / 7; ba = (t2 * t2 * (3 - 2 * t2) * 255 + 0.5) | 0; }
            if (val > -3 && val < 15) { var g2 = (val - 1.4) / 1.75, g3 = val > 0 ? 1 - val / 15 : 0; var e2 = Math.exp(-g2 * g2) * Id[i] + g3 * g3 * X * 0.75; if (e2 > 1) e2 = 1; ha = (e2 * am + 0.5) | 0; }
            hD[o] = 255; hD[o + 1] = 255; hD[o + 2] = 255; hD[o + 3] = ba;
            aD[o] = ar; aD[o + 1] = ag; aD[o + 2] = ab; aD[o + 3] = ha;
          }
          B.Hb.ctx.putImageData(B.zd, 0, 0); B.Za.ctx.putImageData(B.Ac, 0, 0);
        }
        if (B.Hb) { n.globalAlpha = 1; n.globalCompositeOperation = "destination-in"; n.imageSmoothingEnabled = true; n.drawImage(B.Hb.canvas, 0, 0, width, height); }
        if (B.Za && r > 0.03 && r < 0.96) { n.globalCompositeOperation = "source-over"; n.globalAlpha = smooth(0.03, 0.12, r) * (1 - smooth(0.85, 0.96, r)); n.drawImage(B.Za.canvas, 0, 0, width, height); }
      }
      if (q > 0.001) {
        n.globalCompositeOperation = "source-over"; n.globalAlpha = 1;
        if (q >= 0.999) n.drawImage(B.fern.canvas, 0, 0, width, height);
        else if (B.fernWork && B.fernWork.ctx && B.yb && B.kd) {
          var fc = B.fernWork.ctx; fc.save(); fc.setTransform(dpr, 0, 0, dpr, 0, 0); fc.clearRect(0, 0, width, height);
          fc.globalCompositeOperation = "source-over"; fc.drawImage(B.fern.canvas, 0, 0, width, height);
          if (Math.abs(q - B.ff) >= 0.002) {
            B.ff = q; var lim = lerp(-0.05, 1.12, q), qD = B.kd.data, Me = B.Me;
            for (var mi = 0; mi < Me.length; mi++) {
              var df = lim - Me[mi], al = 0;
              if (df >= 0.16) al = 255; else if (df > 0) { var u3 = df / 0.16; al = (u3 * u3 * (3 - 2 * u3) * 255 + 0.5) | 0; }
              var mo = mi * 4; qD[mo] = 255; qD[mo + 1] = 255; qD[mo + 2] = 255; qD[mo + 3] = al;
            }
            B.yb.ctx.putImageData(B.kd, 0, 0);
          }
          fc.globalCompositeOperation = "destination-in"; fc.drawImage(B.yb.canvas, 0, 0, width, height); fc.restore();
          n.drawImage(B.fernWork.canvas, 0, 0, width, height);
        }
      }
      n.globalCompositeOperation = "source-over"; n.globalAlpha = clamp(curFreezeP / 0.45, 0, 1); n.drawImage(B.edgeGlow.canvas, 0, 0, width, height);
      n.globalAlpha = clamp((curFreezeP - 0.05) / 0.5, 0, 1); n.drawImage(B.bevel.canvas, 0, 0, width, height);
    }
    var pStep = stepSizeFor(dpr), qSize = pStep / dpr;
    var cols = Math.ceil((width * dpr) / pStep), rows = Math.ceil((height * dpr) / pStep), mField = null;
    if (curThawP > 0.001) {
      mField = computeMeltField(curThawP, curThawOrigin.x, curThawOrigin.y, cols, rows, qSize);
      if (!B.meltC || !B.meltImg || B.meltImg.width !== cols || B.meltImg.height !== rows) {
        var mc = mkOff(cols, rows);
        B.meltC = mc; B.meltImg = mc ? mc.ctx.createImageData(cols, rows) : null;
      }
      if (B.meltC && B.meltImg) {
        var mD = B.meltImg.data, band = qSize * 2.2;
        for (var ry = 0; ry < rows; ry++) for (var rx = 0; rx < cols; rx++) {
          var v = mField[ry * cols + rx], a = 0;
          if (v >= band) a = 255; else if (v > 0 && rV(rx, ry) < v / band) a = 255;
          mD[(ry * cols + rx) * 4 + 3] = a;
        }
        B.meltC.ctx.putImageData(B.meltImg, 0, 0);
        n.save(); n.setTransform(1, 0, 0, 1, 0, 0); n.globalCompositeOperation = "destination-out"; n.globalAlpha = 1; n.imageSmoothingEnabled = false;
        n.drawImage(B.meltC.canvas, 0, 0, cols, rows, 0, 0, cols * pStep, rows * pStep); n.restore();
      }
    }
    n.restore();
    ctx.drawImage(B.work.canvas, 0, 0, width, height);
    if (mField) drawMeltRim(ctx, mField, curThawP, curFreezeP, cols, rows, pStep, qSize);
    drawAmbientOverlays();
  }

  function update(rect, radii, settings, appearance) {
    var w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
    var r = radii || { tl: 24, tr: 24, br: 24, bl: 24 };
    var dark = appearance === "dark", blur = clamp(Math.round(settings.blurPx), 0, 10);
    var alpha = clamp(Number(settings.frostOpacity) || 0.8, 0.35, 0.95);
    var pxScale = settings.pixelScale === 1 ? 1 : 2;
    var prevBlur = curBlur;
    curBlur = blur; curAlpha = alpha; curPixelScale = pxScale; curDark = dark;
    borderRadius = Math.max(0, Math.round(r.tl !== undefined && r.tl !== null ? r.tl : 24));
    var cs = typeof r.cornerShape === "string" ? r.cornerShape : "";
    curCornerExp = cornerExp(cs);
    var nextDpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
    var geomSig = [Math.round(rect.x), Math.round(rect.y), w, h, Math.round(r.tl), Math.round(r.tr), Math.round(r.br), Math.round(r.bl), cs, nextDpr.toFixed(2)].join(",");
    if (geomSig !== lastGeomSig) {
      lastGeomSig = geomSig; width = w; height = h;
      dpr = nextDpr;
      box.style.left = Math.round(rect.x) + "px"; box.style.top = Math.round(rect.y) + "px";
      box.style.width = w + "px"; box.style.height = h + "px";
      box.style.borderRadius = [r.tl, r.tr, r.br, r.bl].map(function (v) { return Math.round(v) + "px"; }).join(" ");
      try {
        if (cs && cs !== "round") {
          box.style.setProperty("corner-shape", cs);
          refractLayer.style.setProperty("corner-shape", cs);
          frostCanvas.style.setProperty("corner-shape", cs);
        } else {
          box.style.removeProperty("corner-shape");
          refractLayer.style.removeProperty("corner-shape");
          frostCanvas.style.removeProperty("corner-shape");
        }
      } catch (e) { }
      frostCanvas.width = Math.round(w * dpr); frostCanvas.height = Math.round(h * dpr);
      cachedCracks = genCracks(w, h, seed);
      clearImpacts();  /* 冰面重建：点击裂纹随旧冰面失效（缓存按尺寸/DPR/圆角失效） */
      dispReady = false;
      buildDisplacementMap(w, h, borderRadius, curCornerExp, cachedCracks);
      lastFrostSig = "";
    }
    var frostSig = [dark ? "d" : "l", alpha.toFixed(2), pxScale, seed, settings.frostCracks ? "1" : "0", curCornerExp].join("|");
    if (frostSig !== lastFrostSig) {
      lastFrostSig = frostSig;
      var tr = "opacity 220ms cubic-bezier(.23,1,.32,1)";
      box.style.transition = "opacity 180ms cubic-bezier(.23,1,.32,1),transform 180ms cubic-bezier(.23,1,.32,1)";
      refractLayer.style.transition = "backdrop-filter 180ms cubic-bezier(.23,1,.32,1),opacity 180ms cubic-bezier(.23,1,.32,1)";
      frostCanvas.style.transition = tr; sceneCanvas.style.transition = tr;
      box.style.background = "transparent"; box.style.border = "none"; box.style.boxShadow = "none";
      buildStaticLayers(w, h, borderRadius, curCornerExp, dark, settings.frostCracks !== false, alpha);
      if (curFrozen || curThawP > 0.001) renderFrame(curFreezeP, curThawP, curThawOrigin);
    } else if (blur !== prevBlur) {
      applyVisualState();
    }
    return { width: width, height: height, canvas: sceneCanvas, borderRadius: borderRadius, cornerExp: curCornerExp };
  }

  function reseed(nextSeed) {
    var s = Number(nextSeed);
    if (!Number.isFinite(s)) return;
    seed = (Math.floor(Math.abs(s)) || 1) >>> 0;
    preludeFlakes = null;
    clearImpacts();  /* 种子失效：冰面纹理与点击裂纹全部换血（缓存按种子失效） */
    if (width > 0 && height > 0) {
      cachedCracks = genCracks(width, height, seed);
      dispReady = false;
      buildDisplacementMap(width, height, borderRadius, curCornerExp, cachedCracks);
      lastFrostSig = "";
    }
  }
  function setFrozen(frozen) {
    curFrozen = !!frozen; curThawP = 0;
    if (curFrozen) occlLifted = false;  /* 重新冻结：遮挡恢复（上一轮输入撤除只管一轮） */
    if (!curFrozen) { curDimmed = false; curHoverPt = null; curSparkles = []; clearImpacts(); }
    applyVisualState();
  }
  function setDimmed(dimmed, pt) {
    var next = !!dimmed;
    var nextPt = next && pt && typeof pt.x === "number" && typeof pt.y === "number" ? { x: pt.x, y: pt.y } : null;
    var sameState = curDimmed === next;
    curDimmed = next;
    curHoverPt = nextPt;
    if (!next) curSparkles = [];
    if (!sameState || nextPt) applyVisualState();
  }
  function pushHoverPoint(pt) {
    if (!curDimmed || !pt || typeof pt.x !== "number" || typeof pt.y !== "number") return;
    curHoverPt = { x: pt.x, y: pt.y };
    if (curSparkles.length < 18 && Math.random() < 0.65) {
      curSparkles.push({ x: pt.x + (Math.random() - 0.5) * 14, y: pt.y + (Math.random() - 0.5) * 14, sz: Math.random() < 0.4 ? 2 : 1, life: 0.7 + Math.random() * 0.35 });
    }
  }
  function isDimmed() { return curDimmed; }
  /* 释放冰面缓存引用：B 里所有持画布／像素缓冲的字段置空（画布本体由 releaseOwnedCanvases 统一 remove），
   * 重建判别用的 sig/尺寸/惰性标记一并复位，dispose 后不留任何指向已释放画布的引用。 */
  function releaseBuffers() {
    B.full = null; B.base = null; B.detail = null; B.fern = null; B.edgeGlow = null; B.bevel = null;
    B.work = null; B.fernWork = null; B.meltMask = null;
    B.fw = 0; B.fh = 0; B.ub = null; B.Id = null; B.ee = null; B.re = null; B.Tc = null;
    B.Hb = null; B.Pb = null; B.zd = null; B.Za = null; B.kb = null; B.Ac = null; B.eg = -1;
    B.Me = null; B.yb = null; B.Fb = null; B.kd = null; B.ff = -1;
    B.meltField = null; B.meltSig = ""; B.meltC = null; B.meltCtx = null; B.meltImg = null;
  }
  function dispose() {
    clearImpacts(); setFrozenAttr(false);
    try { if (box.parentNode) box.parentNode.removeChild(box); } catch (e) { }
    releaseOwnedCanvases();
    frostCanvas = null; sceneCanvas = null;
    releaseBuffers();
    if (res) res.add("canvases", -2);
  }

  return {
    update: update, reseed: reseed, renderFrame: renderFrame, setFrozen: setFrozen, setDimmed: setDimmed,
    pushHoverPoint: pushHoverPoint, isDimmed: isDimmed,
    pushImpact: pushImpact, impactCount: function () { return impacts.length; }, liftOcclusion: liftOcclusion,
    dispose: dispose, element: box, canvas: sceneCanvas
  };
}
