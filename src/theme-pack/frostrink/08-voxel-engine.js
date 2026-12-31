/* FrostRink 3-axis slice-atlas 3D voxel & pixel-grid renderer (pure Canvas2D, zero Pixi).
 * Verbatim port of Google AI Studio ms-frozen-lake-overlay (ZgM5id chunk):
 *   BDe/CDe/DDe/EDe    - exact 3x3 Euler rotation & hierarchical transform
 *   TU/UU/EU/REe/TEe   - exact facing angles, bounds & 56px sky-overhang ceiling
 *   PIe/UIe/QIe/KDe    - exact voxel parser (LDe), gi light overrides & neighbor AO
 *   RIe/SIe/TIe/VIe    - exact 3-axis (z/y/x) padded slice atlas cache
 *   dJe/eJe            - exact depth-sorted affine-transformed slice-stacking
 *                        rasterizer + source-atop warm/cool gradient + emissive
 *   aJe/iJe/jJe/fJe    - exact integer pixel-grid line, ribbon (r4 stripes), ellipse,
 *                        particle & radial glow rasterizer (unified pJ grid)
 *   gJe/hJe/kJe        - exact composer-clipped grounding (e2c + reflection + shadow)
 *                        & overhang-clipped depth-interleaved actors + 4-way outline
 *   sHe                - exact pixel-grid ice fishing hole with water depth & ripples
 *   NDe/ODe            - flowing kite ribbon & knit scarf polyline generators. */
var zuFrVoxel = (function () {
  var U = {
    snow: "#eef1f2", k5a: "#f5f9fc", ctb: "#e3eff7", NDc: "#cde1ef", l5a: "#8eb1cc",
    Xe: "#efe7d7", Qn: "#e2d9c6", YB: "#b8ad9d", bD: "#8e8173", dI: "#b08a65", WJ: "#5d4b3f",
    vI: "#c8d1d7", IZ: "#8b98a4", yQa: "#7b8ea2", ti: "#5a6977", Wj: "#2e3640",
    JBa: "#9aab97", Rqb: "#6d8470", FXb: "#3e594f", teal: "#2e5c62", bub: "#78999a",
    uZ: "#d2703b", T3: "#bf4a3e", cma: "#cc9d45", wK: "#a44c42",
    xIb: "#f0b05a", yIb: "#ffe2a6", atb: "#ecc9ae", vDc: "#d8ab89", kXb: "#b8875f",
    lXb: "#8b5e41", wDc: "#6b4732", eye: "#1f2630", tfa: "#d99a90", Jma: "#b67a70",
    R5: "#2e2a2c", JIb: "#5a4334", Cic: "#87503a", ATe: "#c9a96e",
    fR: "#c8b393", p9b: "#b8924a", Xgc: "#6f7f86", qfb: "#d5dadb", YGb: "#c39a98", SXa: "#a9b2a6"
  };

  /* Exact _.sV theme colors from ZgM5id */
  var SV = {
    dark: {
      gXe: "#112233", hXe: "#183047", hKb: "#8ec8f0", MWe: "#07131f", NWe: "#0e2438",
      KWe: "#7ec4e8", LWe: "rgba(184, 230, 255, 0.55)", JWe: "rgba(4, 10, 18, 0.72)",
      fF: "#e6f2fa", m5a: "#8cb6d4", hJc: "#b8e6ff", xUa: "rgba(224, 240, 252, 0.42)",
      WDd: "rgba(205, 234, 255, 0.34)", LBc: "#06101c", e2c: "rgba(5, 12, 22, 0.52)",
      xvc: "rgba(7, 15, 26, 0.80)", yvc: "rgba(186, 226, 255, 0.30)",
      hkd: "rgba(255, 246, 226, 0.10)", gkd: "rgba(14, 28, 56, 0.16)",
      kOb: "rgba(236, 245, 252, 0.60)", UNb: "rgba(255, 184, 92, 0.38)",
      hMa: "#ffe394", uNd: "rgba(216, 238, 255, 0.38)"
    },
    light: {
      gXe: "#c8e4f5", hXe: "#e1f0f8", hKb: "#f4fafe", MWe: "#1c4a6b", NWe: "#2a648a",
      KWe: "#9ed2ed", LWe: "rgba(236, 248, 255, 0.72)", JWe: "rgba(12, 34, 52, 0.60)",
      fF: "#f7fbfe", m5a: "#9bc0d9", hJc: "#5faed9", xUa: "rgba(255, 255, 255, 0.72)",
      WDd: "rgba(76, 132, 174, 0.30)", LBc: "#2b5578", e2c: "rgba(34, 68, 98, 0.28)",
      xvc: "rgba(22, 42, 68, 0.62)", yvc: "rgba(22, 42, 68, 0.62)",
      hkd: "rgba(255, 250, 238, 0.12)", gkd: "rgba(28, 54, 92, 0.14)",
      kOb: "rgba(36, 62, 92, 0.52)", UNb: "rgba(245, 162, 56, 0.24)",
      hMa: "#ffd470", uNd: "rgba(255, 255, 255, 0.62)"
    }
  };

  /* Exact rHe / qHe pixel ice-hole palettes */
  var RHE = {
    gNd: "#031019", iNd: "#082638", jNd: "#11405a", hNd: "#5aa6cc", YMd: "#79c0e2",
    ZMd: "#2f7398", Hld: "#a9d7ef", ctb: "#c9e4f3", l5a: "#7fa9c2", rEd: "#0a1f30",
    tzc: "#8ccfee", c$c: "#010811", dEd: "#4f8fb2"
  };
  var QHE = {
    gNd: "#0b2d44", iNd: "#174c6c", jNd: "#2a6d94", hNd: "#a6daf2", YMd: "#d2effc",
    ZMd: "#76b4d8", Hld: "#ffffff", ctb: "#ffffff", l5a: "#b4d9ee", rEd: "#7db3d4",
    tzc: "#c3e9fa", c$c: "#04131f", dEd: "#9fd0ea"
  };
  var MHE = [
    0.03125, 0.53125, 0.15625, 0.65625, 0.78125, 0.28125, 0.90625, 0.40625,
    0.21875, 0.71875, 0.09375, 0.59375, 0.96875, 0.46875, 0.84375, 0.34375
  ];

  /* Exact tV hybrid projection constants */
  var TV = {
    mode: "hybrid", Cu: 0.95, lQ: 0.577, aV: 0.88, EBb: 0.816, FBb: 0.577,
    G$: 1, xud: 0.68, cjf: 0, p4a: { x: 0.95, y: 0.48 }, nmf: 0.44, omf: 0.25, uvd: 0.58,
    Dgf: 0.16, Egf: 0.11, ZVc: 0.0012
  };
  var ADe = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  var OIe = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var WIE = { ground: 0, actor: 1, sky: 2 };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a || 1), 0, 1); return t * t * (3 - 2 * t); }
  function easeOut(x) { var t = 1 - clamp(x, 0, 1); return 1 - t * t * t; }
  function easeInOut(x) { var t = clamp(x, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function vDe(a, ov) { var t = clamp(a, 0, 1) - 1; return 1 + (ov + 1) * t * t * t + ov * t * t; }
  function wDe(a) { var t = clamp(a, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function ZU(t, a, b, f) { return smooth(a, a + f, t) * (1 - smooth(b - f, b, t)); }
  function dV(t, w) {
    var fi = w.fadeIn !== undefined ? w.fadeIn : 0.12, fo = w.fadeOut !== undefined ? w.fadeOut : 0.12;
    if (t <= w.Bf || t >= w.Bg) return 0;
    return Math.min(fi > 0 ? smooth(w.Bf, w.Bf + fi, t) : 1, fo > 0 ? 1 - smooth(w.Bg - fo, w.Bg, t) : 1);
  }
  function EU(a, b, k) {
    var d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * k;
  }
  function TU(dx, dy) { return dx === 0 && dy === 0 ? 0 : Math.atan2(-dx, dy); }
  function UU(a) { return { x: -Math.sin(a), y: Math.cos(a) }; }
  function WU(a, b, c) { var k = c === undefined ? 1 : c; return { x: a.x + b.x * k, y: a.y + b.y * k }; }
  function XU(dx, dy) { var d = Math.hypot(dx, dy); return d > 1e-6 ? { x: dx / d, y: dy / d } : { x: 0, y: 1 }; }
  function VEe(a, b, k) { return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) }; }
  function YU(a, b) { return TU(b.x - a.x, b.y - a.y); }
  function mu() { return Array.prototype.join.call(arguments, "\n"); }
  function nu(s, n) { var out = []; for (var i = 0; i < n; i++) out.push(s); return out; }
  function pu(a, b, c, d) { return a <= c && b <= c && a + b <= 2 * c - d; }
  function AU(seed) {
    var b = seed >>> 0;
    return function () {
      b = (b + 1831565813) >>> 0;
      var c = Math.imul(b ^ (b >>> 15), 1 | b);
      c ^= c + Math.imul(c ^ (c >>> 7), 61 | c);
      return ((c ^ (c >>> 14)) >>> 0) / 4294967296;
    };
  }
  function BU(a, b) {
    var h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
    h = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }
  function mV(x, y, s) {
    var a = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
    a = Math.imul((a ^ (a >>> 13)) >>> 0, 1274126177) >>> 0;
    return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
  }
  function rV(x, y) { return MHE[((y % 4) + 4) % 4 * 4 + ((x % 4) + 4) % 4]; }
  function IU(opts) {
    var dur = opts.eM, count = opts.count, age = opts.Pt - opts.JJ;
    if (age < 0 || age >= dur || dur <= 0 || count <= 0) return;
    var u = age / dur;
    for (var i = 0; i < count; i++) opts.emit(i, age, u, AU(BU(opts.seed, i + 1)));
  }
  function JU(x, w, edge) { var e = edge === undefined ? 14 : edge; return e <= 0 ? 1 : Math.min(smooth(-2, e, x), smooth(-2, e, w - x)); }
  function XFe(x, sy, bounds) { return Math.min(JU(x, bounds.width, 14), smooth(bounds.SP - 13, bounds.SP - 1, sy)); }
  /* CSS Borders 4 corner-shape -> superellipse exponent (squircle=4, round=2, bevel=1) */
  function cornerExp(text) {
    var t = String(text === undefined || text === null ? "" : text).trim().toLowerCase();
    if (t === "squircle") return 4;
    if (t === "bevel") return 1;
    if (t === "square" || t === "superellipse(infinity)") return 256;
    var m = /^superellipse\((-?\d+(?:\.\d+)?)\)$/.exec(t);
    if (!m) return 2;
    var n = Math.pow(2, parseFloat(m[1]));
    return n >= 256 ? 256 : n >= 1 ? n : 2;
  }
  function cornerDrop(r, u, e) {
    u = clamp(u, 0, 1);
    if (!(typeof e === "number" && e >= 1) || e === 2) return r * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
    return r * (1 - Math.pow(1 - Math.pow(u, e), 1 / e));
  }
  function KU(ctx, x, y, w, h, r, exp) {
    r = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    var e = typeof exp === "number" && exp >= 1 ? exp : 2;
    ctx.beginPath();
    if (r <= 0 || (e === 2 && typeof ctx.arcTo !== "function")) {
      if (typeof ctx.rect === "function") ctx.rect(x, y, w, h);
      return;
    }
    if (e === 2) {
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
      ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
      ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
      ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
      ctx.closePath();
      return;
    }
    if (e >= 256) {
      ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); ctx.closePath();
      return;
    }
    var segs = 12, i, u, d;
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    for (i = 1; i <= segs; i++) { u = i / segs; d = cornerDrop(r, u, e); ctx.lineTo(x + w - r + u * r, y + d); }
    ctx.lineTo(x + w, y + h - r);
    for (i = 1; i <= segs; i++) { u = i / segs; d = cornerDrop(r, u, e); ctx.lineTo(x + w - d, y + h - r + u * r); }
    ctx.lineTo(x + r, y + h);
    for (i = 1; i <= segs; i++) { u = i / segs; d = cornerDrop(r, u, e); ctx.lineTo(x + r - u * r, y + h - d); }
    ctx.lineTo(x, y + r);
    for (i = 1; i <= segs; i++) { u = i / segs; d = cornerDrop(r, u, e); ctx.lineTo(x + d, y + r - u * r); }
    ctx.closePath();
  }
  function meltMaxRadius(ox, oy, w, h) {
    return Math.max(Math.hypot(ox, oy), Math.hypot(w - ox, oy), Math.hypot(ox, h - oy), Math.hypot(w - ox, h - oy)) + 8;
  }
  function meltWaveRadius(thawP, ox, oy, w, h) {
    var a = clamp((thawP - 0.06) / 0.74, 0, 1);
    return meltMaxRadius(ox, oy, w, h) * (1 - (1 - a) * (1 - a));
  }
  /* Exact LJe actor/particle/line/ribbon melt reaction during 0.8s radial thaw */
  function applyThawToScene(sceneOut, thawP, origin, w, h, dark, cg) {
    if (!(thawP > 0.001) || !origin) return sceneOut;
    var maxR = meltMaxRadius(origin.x, origin.y, w, h), shardCol = SV[dark ? "dark" : "light"].hJc;
    function waveAt(wx, wy, span) {
      var sp = SU({ x: wx, y: wy, z: 0 });
      var q = 0.06 + 0.74 * (1 - Math.sqrt(1 - clamp(Math.hypot(sp.x - origin.x, sp.y - origin.y) / maxR, 0, 1)));
      return clamp((thawP - q) / Math.max(0.08, Math.min(span, 0.98 - q)), 0, 1);
    }
    var srcEnts = sceneOut.entities || [], ents = [];
    var srcParts = sceneOut.particles || [], parts = [];
    for (var pi = 0; pi < srcParts.length; pi++) {
      var pt = srcParts[pi], pu = waveAt(pt.pos.x, pt.pos.y, 0.25);
      if (pu < 1) parts.push(pu > 0 ? Object.assign({}, pt, { opacity: (pt.opacity !== undefined ? pt.opacity : 1) * (1 - pu) }) : pt);
    }
    var srcTracks = sceneOut.tracks || [], tracks = [];
    for (var ti = 0; ti < srcTracks.length; ti++) {
      var tr = srcTracks[ti], tu = waveAt(tr.x0, tr.y0, 0.25);
      if (tu < 1) tracks.push(Object.assign({}, tr, { opacity: tr.opacity * (1 - tu) }));
    }
    for (var ei = 0; ei < srcEnts.length; ei++) {
      var q = srcEnts[ei], isSky = q.layer === "sky" || q.pos.z > 18;
      var u = waveAt(q.pos.x, q.pos.y, isSky ? 0.35 : 0.25);
      if (u <= 0) { ents.push(q); continue; }
      var op = q.opacity !== undefined ? q.opacity : 1;
      if (isSky) {
        ents.push(Object.assign({}, q, {
          pos: { x: q.pos.x + u * 10 * cg, y: q.pos.y, z: q.pos.z + u * u * 26 * cg },
          ig: (q.ig || 0) + u * 0.35, opacity: op * (1 - smooth(0.15, 1, u)),
          castShadow: u < 0.6 ? q.castShadow : false
        }));
        continue;
      }
      var waterY = q.pos.y * TV.Cu;
      if (u < 0.35) {
        ents.push(Object.assign({}, q, { pos: { x: q.pos.x, y: q.pos.y, z: q.pos.z + Math.sin((u / 0.35) * Math.PI) * 2.5 * cg } }));
        continue;
      }
      var su = (u - 0.35) / 0.65;
      ents.push(Object.assign({}, q, {
        pos: { x: q.pos.x, y: q.pos.y, z: Math.min(q.pos.z, 0) - su * su * (3 - 2 * su) * 5 * cg },
        opacity: op * (1 - smooth(0.15, 1, su)),
        sbb: Math.min(q.sbb !== undefined ? q.sbb : Infinity, waterY + 0.5),
        castShadow: false, reflect: false
      }));
      if (su < 0.7 && op > 0.05) {
        var rng = AU(BU(ei + 1, String(q.id || "e").length * 131 + 7));
        for (var si = 0; si < 3; si++) {
          var ang = (si / 3) * Math.PI * 2 + rng() * 1.2, rad2 = (2 + su * 6) * cg * (0.7 + rng() * 0.5);
          parts.push({ pos: { x: q.pos.x + Math.cos(ang) * rad2, y: q.pos.y + Math.sin(ang) * rad2 * 0.8, z: Math.sin(su * Math.PI) * (1.5 + rng() * 1.5) * cg }, bt: 1.3 * cg, color: shardCol, opacity: op * (1 - su), shape: "pixel", layer: "actor" });
        }
      }
    }
    var srcLines = sceneOut.lines || [], lines = [];
    for (var li = 0; li < srcLines.length; li++) {
      var ln = srcLines[li], lu = waveAt(ln.from.x, ln.from.y, 0.35);
      if (lu < 1) lines.push(lu > 0 ? Object.assign({}, ln, { opacity: (ln.opacity !== undefined ? ln.opacity : 1) * (1 - lu) }) : ln);
    }
    var srcRibs = sceneOut.ribbons || [], ribs = [];
    for (var rbi = 0; rbi < srcRibs.length; rbi++) {
      var rb = srcRibs[rbi]; if (!rb.points || !rb.points.length) continue;
      var ru = waveAt(rb.points[0].x, rb.points[0].y, rb.points[0].z > 18 ? 0.35 : 0.25);
      if (ru < 1) ribs.push(ru > 0 ? Object.assign({}, rb, { opacity: (rb.opacity !== undefined ? rb.opacity : 1) * (1 - ru) }) : rb);
    }
    var srcGlows = sceneOut.glows || [], glows = [];
    for (var gi = 0; gi < srcGlows.length; gi++) {
      var gl = srcGlows[gi], gu = waveAt(gl.pos.x, gl.pos.y, 0.25);
      if (gu < 1) glows.push(gu > 0 ? Object.assign({}, gl, { opacity: (gl.opacity !== undefined ? gl.opacity : 1) * (1 - gu) }) : gl);
    }
    var srcHoles = sceneOut.holes || [], holes = [];
    var mRad = meltWaveRadius(thawP, origin.x, origin.y, w, h);
    for (var hi = 0; hi < srcHoles.length; hi++) {
      var hl = srcHoles[hi], hr = hl.radius || 8;
      var hDist = Math.hypot(hl.x - origin.x, hl.y * TV.Cu - origin.y);
      var hu = clamp((mRad - (hDist - hr * 1.4)) / (hr * 2.8), 0, 1);
      if (hu >= 1) continue;
      holes.push(Object.assign({}, hl, { opacity: (hl.opacity !== undefined ? hl.opacity : 1) * (hu < 0.33 ? 1 : hu < 0.66 ? 0.62 : 0.3) }));
    }
    return { entities: ents, lines: lines, ribbons: ribs, particles: parts, glows: glows, tracks: tracks, holes: holes };
  }
  function cloneModel(a, id, label, dd, gi) {
    var mg = a.gi || gi ? Object.assign({}, a.gi || {}, gi || {}) : undefined;
    var out = Object.assign({}, a, { id: id, label: label, Dd: Object.assign({}, a.Dd, dd) });
    if (mg !== undefined) out.gi = mg;
    return out;
  }
  function cloneUnlit(a, id, label, dd, gi) {
    var out = cloneModel(a, id, label, dd, gi);
    out.heb = [];
    return out;
  }

  function hexRgb(hex) {
    var s = String(hex || "#888888").trim();
    var m = /^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)$/i.exec(s);
    if (m) return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a: m[4] !== undefined ? Math.round(+m[4] * 255) : 255 };
    var h = s.replace("#", "");
    if (h.length === 3 || h.length === 4) {
      h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + (h.length === 4 ? h[3] + h[3] : "");
    }
    return {
      r: parseInt(h.slice(0, 2), 16) || 0,
      g: parseInt(h.slice(2, 4), 16) || 0,
      b: parseInt(h.slice(4, 6), 16) || 0,
      a: h.length >= 8 ? parseInt(h.slice(6, 8), 16) : 255
    };
  }
  var colorCache = new Map();
  function parseColor(str) {
    var hit = colorCache.get(str);
    if (hit) return hit;
    var b = String(str || "#000").trim(), res;
    if (b.indexOf("rgba(") === 0 && b.charAt(b.length - 1) === ")") {
      var parts = b.slice(5, -1).split(",");
      if (parts.length === 4) {
        var al = Number(parts[3].trim());
        res = { Fsa: "rgb(" + parts[0].trim() + "," + parts[1].trim() + "," + parts[2].trim() + ")", alpha: isNaN(al) ? 1 : clamp(al, 0, 1) };
      }
    }
    if (!res) {
      var rgb = hexRgb(b);
      res = { Fsa: "rgb(" + rgb.r + "," + rgb.g + "," + rgb.b + ")", alpha: rgb.a / 255 };
    }
    colorCache.set(str, res);
    return res;
  }

  /* Exact BDe/CDe/DDe/EDe rotation & scale math */
  function BDe(a, b, c) {
    if (a === 0 && b === 0 && c === 0) return ADe;
    var d = Math.cos(a), sa = Math.sin(a), e = Math.cos(b), sb = Math.sin(b), f = Math.cos(c), sc = Math.sin(c);
    return [
      d * f + sa * sb * sc, -sa * e, d * sc - sa * sb * f,
      sa * f - d * sb * sc, d * e, sa * sc + d * sb * f,
      -e * sc, -sb, e * f
    ];
  }
  function CDe(a, b) {
    return [
      a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
      a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
      a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
    ];
  }
  function DDe(a, b) {
    return {
      x: a[0] * b.x + a[1] * b.y + a[2] * b.z,
      y: a[3] * b.x + a[4] * b.y + a[5] * b.z,
      z: a[6] * b.x + a[7] * b.y + a[8] * b.z
    };
  }
  function EDe(a) { return a === undefined ? { x: 1, y: 1, z: 1 } : typeof a === "number" ? { x: a, y: a, z: a } : a; }
  function SU(pos) { return { x: pos.x, y: pos.y * TV.Cu - pos.z * TV.aV }; }
  function eHe(cg, dpr) { var c = clamp(dpr || 1, 1, 2); return Math.max(1, Math.round(1.3 * TV.G$ * cg * c)) / c; }
  function nHe(dpr) { var c = clamp(dpr || 1, 1, 3); return Math.max(1, Math.round(1.534 * c)) / c; }
  function jV(v, dpr) { return Math.round(v * dpr) / dpr; }
  function computeCg(w, h) {
    return 0.76 + 0.24 * Math.min(clamp((h - 76) / 40, 0, 1), clamp((w - 260) / 220, 0, 1)) +
      (h > 150 ? clamp((h - 150) / 110, 0, 1) * 0.12 : 0);
  }

  /* Exact REe / SEe / TEe bounds & sky-overhang ceiling */
  function REe(w, h, borderRadius, hH) {
    var a = Math.max(1, w), ch = Math.max(1, h);
    var rad = Math.max(0, Math.min(borderRadius !== undefined ? borderRadius : 24, a * 0.5, ch * 0.5));
    var oh = Math.max(0, hH !== undefined ? hH : 56);
    var cg = computeCg(a, ch);
    var u = Math.min(a * 0.2, Math.max(18, rad * 0.85)), wm = Math.max(u + 1, a - u);
    var sp = 24 * cg; if (oh <= 0) sp += 10 * cg;
    var l2 = Math.max(sp + 16, ch - 10); sp = Math.min(sp, l2 - 12);
    var uTb = Math.min(l2 - 10, sp + 6);
    var xxc = ch >= 96 ? Math.max(uTb + 14, Math.min(l2 - 8, ch - 44)) : Math.max(uTb + 8, (sp + l2) * 0.52);
    return {
      width: a, height: ch, borderRadius: rad, hH: oh, taa: true,
      Cg: cg, Szc: u, myd: wm, SP: sp, l2: l2, uTb: uTb, xxc: xxc, Ri: a <= 600,
      Tqa: { left: 0, top: 0, right: a > 600 ? Math.min(a - 24, 300) : a * 0.85, bottom: Math.min(40, ch * 0.42) }
    };
  }
  function SEe(bounds, x, pad) {
    var p = pad || 0, d = bounds.Tqa;
    return (x + p >= d.left && x - p <= d.right) ? Math.min(bounds.xxc, Math.max(bounds.uTb, d.bottom + 6)) : bounds.uTb;
  }
  function TEe(x, y, bounds) {
    var e = bounds.hH;
    if (e <= 0) e = 12;
    else {
      var f = -Math.max(0, e - 8);
      if (bounds.taa) {
        var u = clamp(x / Math.max(1, bounds.width), 0, 1);
        e = lerp(f, -Math.min(Math.max(0, e - 8), bounds.Ri ? 8 : 22), smooth(0.16, 0.24, u) * (1 - smooth(0.76, 0.84, u)));
      } else e = f;
    }
    return clamp((y * TV.Cu - e) / Math.max(0.05, TV.aV), 12 * bounds.Cg, 85 * bounds.Cg);
  }

  /* Exact canvas allocator with safe Node fake-DOM fallback */
  function mkCanvas(w, h) {
    try {
      if (typeof document !== "object" || !document || typeof document.createElement !== "function") return null;
      var c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w));
      c.height = Math.max(1, Math.round(h));
      return c;
    } catch (e) { return null; }
  }
  function dHe(a) { return Math.min(1024, Math.ceil(Math.min(1024, Math.max(16, Math.ceil(a))) / 32) * 32); }
  function mkBuf(w, h) {
    var c = mkCanvas(w, h);
    if (!c) return null;
    var ctx = c.getContext && c.getContext("2d");
    if (!ctx || typeof ctx.drawImage !== "function") {
      /* 上下文不可用（无 2d／缺 drawImage 的假 DOM）：画布已领走，先 remove 再放弃，不留台账残活 */
      try { if (typeof c.remove === "function") c.remove(); } catch (e) { }
      return null;
    }
    return { canvas: c, Ea: ctx };
  }
  function fHe(buf, w, h) {
    if (!buf) return;
    if (buf.canvas.width < w || buf.canvas.height < h) {
      buf.canvas.width = dHe(Math.max(buf.canvas.width, w));
      buf.canvas.height = dHe(Math.max(buf.canvas.height, h));
      buf.Ea = buf.canvas.getContext("2d");
    }
  }

  /* Shared atlas cache, static sprite LRU cache & scratch buffers */
  var parsedMap = new Map();
  var atlasMap = new Map();
  var spriteCache = new Map();
  var scratchPools = null;
  function getScratch() {
    if (scratchPools) return scratchPools;
    var ea = mkBuf(64, 64), na = mkBuf(64, 64);
    if (!ea || !na) return null;
    scratchPools = { ea: ea, na: na, la: [], grid: new PixelGrid() };
    return scratchPools;
  }
  function getWorkBuf(pool, idx, w, h) {
    while (pool.length <= idx) {
      var nb = mkBuf(w, h);
      if (!nb) return null;
      pool.push(nb);
    }
    return pool[idx];
  }
  /* 缓存画布释放（08 硬门「销毁后残留活动资源为零」）：remove 幂等（离屏画布本就不在文档里，
   * remove 只记账＋置空引用）；并发复用安全——持有方自持引用，画布脱离文档后仍可绘制，只是
   * 缓存条目失效、下次按需重建。 */
  function releaseBuf(buf) {
    if (!buf || !buf.canvas) return;
    try { if (typeof buf.canvas.remove === "function") buf.canvas.remove(); } catch (e) { }
    buf.canvas = null; buf.Ea = null;
  }
  function clearScratch() {
    if (scratchPools) {
      releaseBuf(scratchPools.ea); releaseBuf(scratchPools.na);
      if (scratchPools.la) for (var i = 0; i < scratchPools.la.length; i++) releaseBuf(scratchPools.la[i]);
    }
    scratchPools = null;
    spriteCache.forEach(releaseBuf);
    spriteCache.clear();
    atlasMap.forEach(function (entry) { releaseBuf(entry.fOd); releaseBuf(entry.S0b); releaseBuf(entry.P0b); });
    atlasMap.clear();
  }

  /* Exact aJe integer pixel-grid rasterizer (lines, quadratics, ellipses, pixels) */
  function PixelGrid() {
    this.cells = new Set();
    this.u = 1;
  }
  PixelGrid.prototype.begin = function (u) { this.cells.clear(); this.u = Math.max(0.25, u || 1); };
  PixelGrid.prototype.dot = function (x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    var gx = Math.floor(x / this.u) + 32768, gy = Math.floor(y / this.u) + 32768;
    if (gx >= 0 && gy >= 0 && gx < 65536 && gy < 65536) this.cells.add(gx * 65536 + gy);
  };
  PixelGrid.prototype.block = function (x, y, sz) {
    var d = Math.max(1, Math.round(sz)), e = (d - 1) * 0.5;
    for (var i = 0; i < d; i++) for (var j = 0; j < d; j++) this.dot(x + (i - e) * this.u, y + (j - e) * this.u);
  };
  PixelGrid.prototype.line = function (x0, y0, x1, y1, sz) {
    var dx = x1 - x0, dy = y1 - y0, w = sz === undefined ? 1 : sz;
    var n = Math.min(4096, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / this.u)));
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      if (w <= 1) this.dot(x0 + dx * t, y0 + dy * t);
      else this.block(x0 + dx * t, y0 + dy * t, w);
    }
  };
  PixelGrid.prototype.quad = function (x0, y0, cx, cy, x1, y1, sz) {
    var w = sz === undefined ? 1 : sz;
    var n = Math.min(64, Math.max(2, Math.ceil((Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy)) / (this.u * 3))));
    var px = x0, py = y0;
    for (var i = 1; i <= n; i++) {
      var u = i / n, m = 1 - u;
      var nx = m * m * x0 + 2 * m * u * cx + u * u * x1;
      var ny = m * m * y0 + 2 * m * u * cy + u * u * y1;
      this.line(px, py, nx, ny, w);
      px = nx; py = ny;
    }
  };
  PixelGrid.prototype.ellipse = function (cx, cy, rx, ry) {
    var u = this.u, a = Math.max(u * 0.5, rx), b = Math.max(u * 0.5, ry);
    var r0 = Math.floor((cy - b) / u), r1 = Math.floor((cy + b) / u);
    for (var r = r0; r <= r1; r++) {
      var dy = (r + 0.5) * u - cy, s = 1 - (dy * dy) / (b * b);
      if (s < 0) continue;
      var hw = a * Math.sqrt(s), c0 = Math.round((cx - hw) / u), c1 = Math.round((cx + hw) / u) - 1;
      for (var c = c0; c <= c1; c++) this.dot((c + 0.5) * u, (r + 0.5) * u);
    }
    if (r0 === r1 || a <= u) this.dot(cx, cy);
  };
  PixelGrid.prototype.flush = function (ctx, color) {
    if (this.cells.size === 0) return;
    var u = this.u, arr = Array.from(this.cells);
    arr.sort(function (a, b) { var ay = a % 65536, by = b % 65536; return ay !== by ? ay - by : a - b; });
    ctx.fillStyle = color;
    ctx.beginPath();
    var row = -1, xStart = 0, xPrev = -2;
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i], gx = Math.floor(v / 65536), gy = v % 65536;
      if (gy !== row || gx !== xPrev + 1) {
        if (row >= 0) {
          if (typeof ctx.rect === "function") ctx.rect((xStart - 32768) * u, (row - 32768) * u, (xPrev - xStart + 1) * u, u);
          else ctx.fillRect((xStart - 32768) * u, (row - 32768) * u, (xPrev - xStart + 1) * u, u);
        }
        row = gy; xStart = gx;
      }
      xPrev = gx;
    }
    if (row >= 0) {
      if (typeof ctx.rect === "function") ctx.rect((xStart - 32768) * u, (row - 32768) * u, (xPrev - xStart + 1) * u, u);
      else ctx.fillRect((xStart - 32768) * u, (row - 32768) * u, (xPrev - xStart + 1) * u, u);
    }
    if (typeof ctx.rect === "function" && typeof ctx.fill === "function") ctx.fill();
    this.cells.clear();
  };

  /* Exact LDe / KDe / PIe / UIe / QIe / RIe / SIe / TIe */
  function LDe(str) {
    var lines = str.split("\n").map(function (d) { return d.trim(); });
    var a = 0, b = lines.length;
    while (a < b && lines[a].length === 0) a++;
    while (b > a && lines[b - 1].length === 0) b--;
    return lines.slice(a, b);
  }
  function KDe(r, g, b, amt) {
    if (amt >= 0) {
      var d = Math.min(0.35, amt);
      return [Math.round(r + (252 - r) * d), Math.round(g + (247 - g) * d), Math.round(b + (238 - b) * d)];
    }
    var d2 = Math.min(0.45, -amt);
    var warm = r > 150 && g > 90 && r > b * 1.25;
    return [
      Math.round(r + ((warm ? 74 : 34) - r) * d2),
      Math.round(g + ((warm ? 50 : 42) - g) * d2),
      Math.round(b + ((warm ? 40 : 60) - b) * d2)
    ];
  }
  function PIe(model) {
    var cached = parsedMap.get(model.id);
    if (cached) return cached;
    var slices = model.Le.map(LDe);
    var h = slices.length, maxW = 0, maxD = 0;
    for (var z = 0; z < h; z++) {
      var sl = slices[z];
      if (sl.length > maxD) maxD = sl.length;
      for (var y = 0; y < sl.length; y++) if (sl[y].length > maxW) maxW = sl[y].length;
    }
    var width = Math.max(1, maxW), depth = Math.max(1, maxD), height = Math.max(1, h);
    var keys = new Array(width * depth * height), count = 0;
    for (var i = 0; i < keys.length; i++) keys[i] = "";
    for (var rz = 0; rz < h; rz++) {
      var sl2 = slices[rz];
      for (var ry = 0; ry < sl2.length; ry++) {
        var row = sl2[ry];
        for (var rx = 0; rx < row.length; rx++) {
          var ch = row.charAt(rx);
          if (ch !== "." && ch !== " " && model.Dd[ch] !== undefined) {
            keys[(rz * depth + ry) * width + rx] = ch;
            count++;
          }
        }
      }
    }
    var ef = model.ef || { x: width * 0.5, y: depth * 0.5, z: 0 };
    var out = { model: model, width: width, depth: depth, height: height, ef: ef, keys: keys, irf: count };
    parsedMap.set(model.id, out);
    return out;
  }
  function UIe(parsed, theme) {
    var m = parsed.model, keys = parsed.keys, total = parsed.width * parsed.depth * parsed.height;
    var buf = new Uint8ClampedArray(total * 4), cmap = new Map();
    for (var i = 0; i < total; i++) {
      var k = keys[i];
      if (!k) continue;
      var rgba = cmap.get(k);
      if (!rgba) {
        var hex = (theme === "light" && m.gi && m.gi[k] !== undefined) ? m.gi[k] : m.Dd[k];
        if (!hex) continue;
        rgba = hexRgb(hex);
        cmap.set(k, rgba);
      }
      var o = i * 4;
      buf[o] = rgba.r; buf[o + 1] = rgba.g; buf[o + 2] = rgba.b; buf[o + 3] = rgba.a;
    }
    return buf;
  }
  function QIe(parsed, theme) {
    var w = parsed.width, d = parsed.depth, h = parsed.height, keys = parsed.keys;
    var src = UIe(parsed, theme), dst = new Uint8ClampedArray(src.length);
    var emis = Object.create(null);
    if (Array.isArray(parsed.model.heb)) {
      for (var ei = 0; ei < parsed.model.heb.length; ei++) emis[parsed.model.heb[ei]] = true;
    }
    function occ(rx, ry, rz) {
      if (rx < 0 || rx >= w || ry < 0 || ry >= d || rz < 0 || rz >= h) return false;
      return src[((rz * d + ry) * w + rx) * 4 + 3] > 48;
    }
    for (var rz = 0; rz < h; rz++) {
      var uGrad = h <= 1 ? 0 : lerp(-0.14, 0.04, rz / (h - 1));
      for (var ry = 0; ry < d; ry++) {
        for (var rx = 0; rx < w; rx++) {
          var q = (rz * d + ry) * w + rx, o = q * 4, a = src[o + 3];
          if (a === 0) continue;
          if (emis[keys[q]]) {
            dst[o] = src[o]; dst[o + 1] = src[o + 1]; dst[o + 2] = src[o + 2]; dst[o + 3] = a;
            continue;
          }
          var hasTop = occ(rx, ry, rz + 1), topLit = hasTop ? 0 : 0.11;
          var edgeOcc = 0, cornerAO = 0, aboveN = 0;
          for (var oi = 0; oi < 4; oi++) {
            var ha = OIe[oi][0], ma = OIe[oi][1];
            var sa = rx + ha, ta = ry + ma;
            var qa = occ(sa, ta, rz), wa = occ(sa, ta, rz + 1);
            if (wa) aboveN++;
            if (!qa) {
              if (wa) edgeOcc = -0.12;
              if (occ(sa - ma, ta + ha, rz)) cornerAO -= 0.035;
              if (occ(sa + ma, ta - ha, rz)) cornerAO -= 0.035;
            }
          }
          if (hasTop && edgeOcc === 0 && aboveN >= 3) edgeOcc = -0.04;
          cornerAO = Math.max(-0.12, cornerAO);
          var rgb = KDe(src[o], src[o + 1], src[o + 2], clamp(uGrad + topLit + edgeOcc + cornerAO, -0.28, 0.18));
          dst[o] = rgb[0]; dst[o + 1] = rgb[1]; dst[o + 2] = rgb[2]; dst[o + 3] = a;
        }
      }
    }
    return dst;
  }
  function RIe(dWb, w, d, h, axis) {
    var count, sw, sh;
    if (axis === "z") { count = h; sw = w; sh = d; }
    else if (axis === "y") { count = d; sw = w; sh = h; }
    else { count = w; sw = d; sh = h; }
    var stride = sw + 2, aw = Math.max(1, count * stride), ah = Math.max(1, sh + 2);
    var c = mkCanvas(aw, ah);
    if (!c) return null;
    var ctx = c.getContext && c.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return null;
    var img = ctx.createImageData(aw, ah), out = img.data, hasSlice = new Array(count);
    for (var s = 0; s < count; s++) {
      var sx0 = s * stride + 1, nonEmpty = false;
      for (var t = 0; t < sh; t++) {
        var dy = t + 1;
        for (var u = 0; u < sw; u++) {
          var vx, vy, vz;
          if (axis === "z") { vx = u; vy = t; vz = s; }
          else if (axis === "y") { vx = u; vy = s; vz = t; }
          else { vx = s; vy = u; vz = t; }
          var si = ((vz * d + vy) * w + vx) * 4, alpha = dWb[si + 3];
          if (alpha === 0) continue;
          nonEmpty = true;
          var di = (dy * aw + sx0 + u) * 4;
          out[di] = dWb[si]; out[di + 1] = dWb[si + 1]; out[di + 2] = dWb[si + 2]; out[di + 3] = alpha;
        }
      }
      hasSlice[s] = nonEmpty;
    }
    ctx.putImageData(img, 0, 0);
    return { axis: axis, canvas: c, mla: sw, lla: sh, count: count, Joa: 1, stride: stride, Jsc: hasSlice };
  }
  function SIe(model, theme) {
    var key = model.id + "|" + theme, entry = atlasMap.get(key);
    if (entry) return entry;
    var parsed = PIe(model), dWb = QIe(parsed, theme);
    var zAtlas = RIe(dWb, parsed.width, parsed.depth, parsed.height, "z");
    if (!zAtlas) return null;
    entry = { parsed: parsed, theme: theme, dWb: dWb, fOd: zAtlas, S0b: null, P0b: null };
    atlasMap.set(key, entry);
    return entry;
  }
  function TIe(model, theme, axis) {
    var entry = SIe(model, theme);
    if (!entry) return null;
    if (axis === "z") return entry.fOd;
    var p = entry.parsed;
    if (axis === "y") {
      if (!entry.S0b) entry.S0b = RIe(entry.dWb, p.width, p.depth, p.height, "y");
      return entry.S0b;
    }
    if (!entry.P0b) entry.P0b = RIe(entry.dWb, p.width, p.depth, p.height, "x");
    return entry.P0b;
  }

  /* Exact dJe hierarchical part expander & depth sorter */
  function dJe(entity, cg, zScale) {
    var out = [], baseAk = entity.aK !== undefined ? entity.aK : 1.3;
    var q = TV.G$ * cg * zScale * (entity.scale !== undefined ? entity.scale : 1), r = baseAk * q;
    var rootRot = BDe(entity.sd || 0, entity.pitch || 0, entity.ig || 0);
    function walk(list, pos, rot, sc, op) {
      for (var i = 0; i < list.length; i++) {
        var part = list[i];
        if (part.visible === false) continue;
        var pOp = op * clamp(part.opacity !== undefined ? part.opacity : 1, 0, 1);
        if (pOp <= 0.004) continue;
        var off = part.offset
          ? DDe(rot, { x: part.offset.x * sc.x * r, y: part.offset.y * sc.y * r, z: part.offset.z * sc.z * r })
          : { x: 0, y: 0, z: 0 };
        var wp = { x: pos.x + off.x, y: pos.y + off.y, z: pos.z + off.z };
        var pr = CDe(rot, BDe(part.sd || 0, part.pitch || 0, part.ig || 0));
        var ps = EDe(part.scale);
        var ws = { x: sc.x * ps.x, y: sc.y * ps.y, z: sc.z * ps.z };
        if (part.model) {
          var parsed = PIe(part.model);
          if (parsed.irf > 0) {
            var wa = (part.model.aK !== undefined ? part.model.aK : baseAk) * q;
            var center = DDe(pr, {
              x: (parsed.width * 0.5 - parsed.ef.x) * ws.x * wa,
              y: (parsed.depth * 0.5 - parsed.ef.y) * ws.y * wa,
              z: (parsed.height * 0.5 - parsed.ef.z) * ws.z * wa
            });
            var depth = (wp.y + center.y) * TV.EBb + (wp.z + center.z) * TV.FBb + (part.Bh || 0) * r;
            out.push({
              model: part.model, parsed: parsed, e2: wp, DC: pr, scale: ws,
              XMa: wa, opacity: pOp, emissive: clamp(part.emissive || 0, 0, 1), xEd: depth
            });
          }
        }
        if (part.children && part.children.length > 0) walk(part.children, wp, pr, ws, pOp);
      }
    }
    walk(entity.parts, { x: 0, y: 0, z: 0 }, rootRot, { x: 1, y: 1, z: 1 }, 1);
    out.sort(function (a, b) { return a.xEd - b.xEd; });
    return out;
  }

  /* Exact UEe / _.VU world attachment query (kite strings, fishing line, scarves) */
  function queryAttach(entity, partId, localPt, cg) {
    var baseAk = entity.aK !== undefined ? entity.aK : 1.3;
    var zScale = 1 + Math.max(0, entity.pos.z) * TV.ZVc;
    var e = TV.G$ * cg * zScale * (entity.scale !== undefined ? entity.scale : 1);
    var rootRot = BDe(entity.sd || 0, entity.pitch || 0, entity.ig || 0);
    function search(list, pos, rot, sc) {
      for (var i = 0; i < list.length; i++) {
        var u = list[i];
        var off = u.offset
          ? DDe(rot, { x: u.offset.x * sc.x * baseAk * e, y: u.offset.y * sc.y * baseAk * e, z: u.offset.z * sc.z * baseAk * e })
          : { x: 0, y: 0, z: 0 };
        var wp = { x: pos.x + off.x, y: pos.y + off.y, z: pos.z + off.z };
        var pr = CDe(rot, BDe(u.sd || 0, u.pitch || 0, u.ig || 0));
        var ps = EDe(u.scale);
        var ws = { x: sc.x * ps.x, y: sc.y * ps.y, z: sc.z * ps.z };
        if (u.id === partId) {
          var ak = (u.model && u.model.aK !== undefined ? u.model.aK : baseAk) * e;
          var lp = DDe(pr, { x: localPt.x * ws.x * ak, y: localPt.y * ws.y * ak, z: localPt.z * ws.z * ak });
          return { x: wp.x + lp.x, y: wp.y + lp.y, z: wp.z + lp.z };
        }
        if (u.children && u.children.length > 0) {
          var hit = search(u.children, wp, pr, ws);
          if (hit !== null) return hit;
        }
      }
      return null;
    }
    var res = search(entity.parts, entity.pos, rootRot, { x: 1, y: 1, z: 1 });
    if (!res) return null;
    return { x: res.x, y: entity.pos.y + (TV.lQ / TV.Cu) * (res.y - entity.pos.y), z: res.z };
  }

  /* Exact eJe affine-transformed stacked slice rasterizer */
  function rasterEntity(buf, parts, theme, pal, dpr, entOutline, entCast, entReflect, zScale) {
    if (!parts.length) return null;
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, radX = 2, radY = 1.5;
    for (var i = 0; i < parts.length; i++) {
      var pc = parts[i], pr = pc.parsed, ef = pr.ef;
      var xs = [-ef.x, pr.width - ef.x], ys = [-ef.y, pr.depth - ef.y], zs = [-ef.z, pr.height - ef.z];
      for (var xi = 0; xi < 2; xi++) for (var yi = 0; yi < 2; yi++) for (var zi = 0; zi < 2; zi++) {
        var vc = DDe(pc.DC, { x: xs[xi] * pc.scale.x * pc.XMa, y: ys[yi] * pc.scale.y * pc.XMa, z: zs[zi] * pc.scale.z * pc.XMa });
        var fx = pc.e2.x + vc.x, fy = pc.e2.y + vc.y, py = fy * TV.lQ - (pc.e2.z + vc.z) * TV.aV;
        if (fx < minX) minX = fx; if (fx > maxX) maxX = fx;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
        if (pc.e2.z + vc.z <= pc.XMa * 6) {
          var ax = Math.abs(fx), ay = Math.abs(fy * TV.lQ);
          if (ax > radX) radX = ax; if (ay > radY) radY = ay;
        }
      }
    }
    if (!isFinite(minX)) return null;
    var R = Math.max(2, Math.ceil(maxX - minX + 6)), T = Math.max(2, Math.ceil(maxY - minY + 6));
    var W = -minX + 3, X = -minY + 3, aa = Math.min(dpr, 1024 / R, 1024 / T);
    var ba = Math.max(1, Math.min(1024, Math.ceil(R * aa))), ha = Math.max(1, Math.min(1024, Math.ceil(T * aa)));
    var ma = ba / R, sa = ha / T;
    fHe(buf, ba, ha);
    var ta = buf.Ea;
    if (!ta) return null;
    ta.setTransform(1, 0, 0, 1, 0, 0);
    ta.globalCompositeOperation = "source-over";
    ta.globalAlpha = 1;
    ta.clearRect(0, 0, ba, ha);
    ta.imageSmoothingEnabled = false;

    var hasOutline = false, hasCast = false, hasReflect = false, maxEmis = 0;
    for (var pi = 0; pi < parts.length; pi++) {
      var cc = parts[pi];
      if (cc.model.outline !== false) hasOutline = true;
      if (cc.model.castShadow !== false) hasCast = true;
      if (cc.model.reflect !== false) hasReflect = true;
      if (cc.emissive > maxEmis) maxEmis = cc.emissive;
      var fe = cc.DC;
      var ng = fe[3] * TV.EBb + fe[6] * TV.FBb;
      var hg = fe[4] * TV.EBb + fe[7] * TV.FBb;
      var dd = fe[5] * TV.EBb + fe[8] * TV.FBb;
      var axis = "z", dot = dd;
      if (Math.abs(dd) < 0.42) {
        if (Math.abs(hg) >= Math.abs(ng)) { axis = "y"; dot = hg; }
        else { axis = "x"; dot = ng; }
      }
      var atlas = TIe(cc.model, theme, axis);
      if (!atlas) continue;
      var ef2 = cc.parsed.ef, Be, cd, Vc, qd, Od, Qd, Gb, Rb, Ic, tg, og, Bf;
      if (axis === "z") {
        Be = fe[0] * cc.scale.x; cd = fe[3] * cc.scale.x; Vc = fe[6] * cc.scale.x;
        qd = fe[1] * cc.scale.y; Od = fe[4] * cc.scale.y; Qd = fe[7] * cc.scale.y;
        Gb = fe[2] * cc.scale.z; Rb = fe[5] * cc.scale.z; Ic = fe[8] * cc.scale.z;
        tg = ef2.x; og = ef2.y; Bf = ef2.z;
      } else if (axis === "y") {
        Be = fe[0] * cc.scale.x; cd = fe[3] * cc.scale.x; Vc = fe[6] * cc.scale.x;
        qd = fe[2] * cc.scale.z; Od = fe[5] * cc.scale.z; Qd = fe[8] * cc.scale.z;
        Gb = fe[1] * cc.scale.y; Rb = fe[4] * cc.scale.y; Ic = fe[7] * cc.scale.y;
        tg = ef2.x; og = ef2.z; Bf = ef2.y;
      } else {
        Be = fe[1] * cc.scale.y; cd = fe[4] * cc.scale.y; Vc = fe[7] * cc.scale.y;
        qd = fe[2] * cc.scale.z; Od = fe[5] * cc.scale.z; Qd = fe[8] * cc.scale.z;
        Gb = fe[0] * cc.scale.x; Rb = fe[3] * cc.scale.x; Ic = fe[6] * cc.scale.x;
        tg = ef2.y; og = ef2.z; Bf = ef2.x;
      }
      var pg = cc.XMa;
      var Zh = Be * pg * ma, Xb = (cd * TV.lQ - Vc * TV.aV) * pg * sa;
      var Vd = qd * pg * ma, gf = (Od * TV.lQ - Qd * TV.aV) * pg * sa;
      var Th = Gb * pg * ma, xg = (Rb * TV.lQ - Ic * TV.aV) * pg * sa;
      var jg = (W + cc.e2.x) * ma, ze = (X + cc.e2.y * TV.lQ - cc.e2.z * TV.aV) * sa;
      var yf = Math.min(10, Math.max(1, Math.ceil(Math.hypot(Th, xg) / 1.4)));
      var fwd = dot >= 0;
      var s0 = fwd ? 0 : atlas.count - 1, sEnd = fwd ? atlas.count : -1, step = fwd ? 1 : -1;
      var f0 = fwd ? 0 : yf - 1, fEnd = fwd ? yf : -1;
      ta.globalAlpha = cc.opacity;
      for (var wn = s0; wn !== sEnd; wn += step) {
        if (!atlas.Jsc[wn]) continue;
        var srcX = wn * atlas.stride + atlas.Joa;
        for (var sn = f0; sn !== fEnd; sn += step) {
          var kw = wn + sn / yf - Bf;
          ta.setTransform(Zh, Xb, Vd, gf, jg + kw * Th, ze + kw * xg);
          ta.drawImage(atlas.canvas, srcX, atlas.Joa, atlas.mla, atlas.lla, -tg, -og, atlas.mla, atlas.lla);
        }
      }
    }
    ta.setTransform(1, 0, 0, 1, 0, 0);
    ta.globalAlpha = 1;
    ta.globalCompositeOperation = "source-atop";
    var grad = ta.createLinearGradient(0, 0, ba, ha);
    grad.addColorStop(0, pal.hkd);
    grad.addColorStop(0.46, "rgba(255, 248, 232, 0)");
    grad.addColorStop(0.54, "rgba(18, 36, 68, 0)");
    grad.addColorStop(1, pal.gkd);
    ta.fillStyle = grad;
    ta.fillRect(0, 0, ba, ha);
    if (maxEmis > 0.01) {
      ta.globalAlpha = maxEmis * 0.14;
      ta.fillStyle = pal.hMa;
      ta.fillRect(0, 0, ba, ha);
      ta.globalAlpha = 1;
    }
    ta.globalCompositeOperation = "source-over";
    return {
      canvas: buf.canvas, Xw: ba, Ww: ha, Tfa: R, dna: T, WTa: W, MFa: X,
      RUe: (entOutline !== undefined ? entOutline : true) && hasOutline,
      Zcd: (entCast !== undefined ? entCast : true) && hasCast,
      iVe: (entReflect !== undefined ? entReflect : true) && hasReflect,
      hHb: Math.min(radX, (maxX - minX) * 0.5),
      iHb: Math.min(radY, Math.max(2, radX * TV.lQ)),
      zScale: zScale
    };
  }

  /* Exact fJe pixel-grid radial glow */
  function drawPixelGlow(grid, ctx, glow, dark, pJ) {
    var col = parseColor(glow.color), isIce = glow.space === "ice";
    var alpha = clamp((glow.opacity !== undefined ? glow.opacity : 1) * col.alpha * (isIce ? 0.7 : 1), 0, 1);
    if (alpha <= 0.004 || glow.Nja <= 0.5) return;
    var sp = SU(glow.pos), ryK = isIce ? TV.Cu : 1, radBase = isIce ? glow.Nja * 0.6 : glow.Nja;
    ctx.save();
    if (glow.space === "air" && dark) ctx.globalCompositeOperation = "lighter";
    var rings = [[1, 0.34], [0.68, 0.36], [0.38, 0.42]];
    for (var i = 0; i < rings.length; i++) {
      var r = radBase * rings[i][0];
      if (r < pJ * 0.75) continue;
      grid.begin(pJ);
      grid.ellipse(sp.x, sp.y, r, Math.max(pJ * 0.5, r * ryK));
      ctx.globalAlpha = clamp(alpha * rings[i][1], 0, 1);
      grid.flush(ctx, col.Fsa);
    }
    ctx.restore();
  }

  /* Exact hJe whole-silhouette 4-way directional outline + sprite blit */
  function blitEntity(pools, ctx, spr, sx, sy, op, pal, outlineStep, rDpr) {
    var dx = jV(sx - spr.WTa, rDpr), dy = jV(sy - spr.MFa, rDpr);
    if (spr.RUe && outlineStep > 0) {
      fHe(pools.ea, spr.Xw, spr.Ww);
      var eCtx = pools.ea.Ea;
      var sideO = parseColor(pal.xvc), topO = parseColor(pal.yvc);
      eCtx.setTransform(1, 0, 0, 1, 0, 0);
      eCtx.globalCompositeOperation = "source-over";
      eCtx.globalAlpha = 1;
      eCtx.clearRect(0, 0, spr.Xw, spr.Ww);
      eCtx.drawImage(spr.canvas, 0, 0, spr.Xw, spr.Ww, 0, 0, spr.Xw, spr.Ww);
      eCtx.globalCompositeOperation = "source-in";
      eCtx.fillStyle = sideO.Fsa;
      eCtx.fillRect(0, 0, spr.Xw, spr.Ww);
      ctx.globalAlpha = op * sideO.alpha;
      ctx.drawImage(pools.ea.canvas, 0, 0, spr.Xw, spr.Ww, dx - outlineStep, dy, spr.Tfa, spr.dna);
      ctx.drawImage(pools.ea.canvas, 0, 0, spr.Xw, spr.Ww, dx + outlineStep, dy, spr.Tfa, spr.dna);
      ctx.drawImage(pools.ea.canvas, 0, 0, spr.Xw, spr.Ww, dx, dy + outlineStep, spr.Tfa, spr.dna);
      if (pal.yvc !== pal.xvc) {
        eCtx.fillStyle = topO.Fsa;
        eCtx.fillRect(0, 0, spr.Xw, spr.Ww);
        ctx.globalAlpha = op * topO.alpha;
      }
      ctx.drawImage(pools.ea.canvas, 0, 0, spr.Xw, spr.Ww, dx, dy - outlineStep, spr.Tfa, spr.dna);
      eCtx.globalCompositeOperation = "source-over";
    }
    ctx.globalAlpha = op;
    ctx.drawImage(spr.canvas, 0, 0, spr.Xw, spr.Ww, dx, dy, spr.Tfa, spr.dna);
  }

  /* Exact iJe pixel-grid ribbon with r4 cross-stripes */
  function drawRibbon(grid, ctx, rb, pJ) {
    var op = clamp(rb.opacity !== undefined ? rb.opacity : 1, 0, 1);
    if (op <= 0.004 || !rb.points || rb.points.length < 2) return;
    var pts = [];
    for (var i = 0; i < rb.points.length; i++) pts.push(SU(rb.points[i]));
    var lw = clamp(Math.round((rb.If || 1.2) / 1.3), 1, 3);
    grid.begin(pJ);
    for (var n = 1; n < pts.length; n++) grid.line(pts[n - 1].x, pts[n - 1].y, pts[n].x, pts[n].y, lw);
    var baseCol = parseColor(rb.color);
    ctx.save();
    ctx.globalAlpha = clamp(op * baseCol.alpha, 0, 1);
    grid.flush(ctx, baseCol.Fsa);
    if (rb.r4 && rb.r4.length > 0) {
      var jw = clamp(Math.round((rb.jva !== undefined ? rb.jva : (rb.If || 1.2) * 2.2) / 1.3), 1, 3);
      for (var q = 0; q < rb.r4.length; q++) {
        grid.begin(pJ);
        for (var m = 1 + q; m < pts.length; m += rb.r4.length) {
          var p0 = pts[m - 1], p1 = pts[m], dx = p1.x - p0.x, dy = p1.y - p0.y;
          var len = Math.hypot(dx, dy) || 1, nx = (-dy / len) * pJ * jw, ny = (dx / len) * pJ * jw;
          grid.line(p1.x - nx, p1.y - ny, p1.x + nx, p1.y + ny, 1);
        }
        var sc = parseColor(rb.r4[q]);
        ctx.globalAlpha = clamp(op * sc.alpha, 0, 1);
        grid.flush(ctx, sc.Fsa);
      }
    }
    ctx.restore();
  }

  /* Exact jJe pixel-grid particle (pixel / circle / streak) */
  function drawParticle(grid, ctx, pt, pJ) {
    var op = Math.round(clamp(pt.opacity !== undefined ? pt.opacity : 1, 0, 1) * 4) / 4;
    if (op <= 0) return;
    var sp = SU(pt.pos), sz = Math.max(1, Math.round((pt.bt || 1.3) / pJ));
    grid.begin(pJ);
    if (pt.shape === "pixel") grid.block(sp.x, sp.y, sz);
    else if (pt.shape === "circle") {
      if (sz <= 2) grid.block(sp.x, sp.y, sz);
      else grid.ellipse(sp.x, sp.y, sz * pJ * 0.5, sz * pJ * 0.5);
    } else {
      grid.line(sp.x, sp.y, sp.x + (pt.Zsf !== undefined ? pt.Zsf : 10), sp.y + (pt.atf !== undefined ? pt.atf : 0), 1);
    }
    var col = parseColor(pt.color);
    ctx.save();
    ctx.globalAlpha = clamp(op * col.alpha, 0, 1);
    grid.flush(ctx, col.Fsa);
    ctx.restore();
  }

  /* Exact sHe pixel-grid ice fishing hole (frost rim, water depths, sheen, ripples) */
  function drawIceHole(ctx, hole, dark, dpr, timeSec, hH) {
    var qaf = clamp(hole.progress !== undefined ? hole.progress : 1, 0, 1);
    var ryc = clamp(hole.ryc !== undefined ? hole.ryc : 0, 0, 1);
    var op = clamp(hole.opacity !== undefined ? hole.opacity : 1, 0, 1);
    if (qaf <= 0.01 || op <= 0.01 || ryc >= 0.999 || hole.radius <= 0.5) return;
    var pal = dark ? RHE : QHE, rDpr = clamp(dpr || 1, 1, 2);
    var step = Math.max(1, Math.round(nHe(rDpr) * rDpr));
    var fAe = clamp(hole.fAe !== undefined ? hole.fAe : TV.Cu, 0.35, 1);
    var offY = hH !== undefined ? hH : 56;
    var cx = Math.round((hole.x * rDpr) / step) * step;
    var cy = Math.round((hole.y * TV.Cu * rDpr + offY * rDpr) / step) * step;
    var A = Math.max(2.5, (hole.radius * rDpr) / step * (0.3 + 0.7 * easeOut(qaf)));
    var q = Math.max(1.5, A * fAe);
    var xmf = smooth(0.05, 0.6, qaf), g = smooth(0.32, 0.82, qaf);
    var seed = (hole.seed !== undefined ? hole.seed : Math.round(hole.x * 31 + hole.y * 137)) >>> 0;
    var rng = AU(seed ^ 5370531), baseAng = (rng() - 0.5) * 1.2 - Math.PI * 0.75;
    var jitter = [];
    for (var m = 0; m < 16; m++) jitter.push(rng());
    var K = Math.max(1.5, A - 1), M = Math.max(1, q - 0.6), Q = 1.15 / Math.min(A, q * 1.4);
    var R = Math.floor((timeSec || 0) * 1.6) % 2;
    var rips = [];
    if (Array.isArray(hole.ripples)) {
      for (var ri = 0; ri < hole.ripples.length; ri++) {
        var rp = hole.ripples[ri], pr = clamp(rp.progress, 0, 1);
        if (pr > 0 && pr < 1) rips.push({ r: 0.18 + 0.78 * easeOut(pr), s: Math.sin(pr * Math.PI) * (1 - pr * 0.45) * clamp(rp.strength !== undefined ? rp.strength : 1, 0, 1) });
      }
    }
    var fsh = hole.rfb && hole.rfb.opacity > 0.05 ? hole.rfb : null;
    var fx0 = fsh ? Math.cos(fsh.angle) * K * 0.38 : 0, fy0 = fsh ? Math.sin(fsh.angle) * M * 0.38 + 0.5 : 0;
    var fa = fsh ? Math.cos(fsh.angle + Math.PI * 0.5) : 1, fb = fsh ? Math.sin(fsh.angle + Math.PI * 0.5) : 0;
    var frx = Math.max(1.6, K * 0.34), fry = Math.max(0.7, K * 0.13);
    var buckets = new Map();
    function plot(col, px, py) { var a = buckets.get(col); if (!a) { a = []; buckets.set(col, a); } a.push(px, py); }
    var ta = Math.ceil(A * 2.05) + 2, qa = Math.ceil(q * 2.05) + 2, wa = Math.PI * 0.25;
    for (var jy = -qa; jy <= qa; jy++) {
      var oy = jy + 0.5;
      for (var ix = -ta; ix <= ta; ix++) {
        var ox = ix + 0.5, d = Math.hypot(ox / A, oy / q), ang = Math.atan2(oy / q, ox / A);
        if (d <= 1) {
          var wd = Math.hypot(ox / K, (oy - 1) / M), col;
          if (wd <= 1 && rV(ix, jy) < g) {
            col = wd < 0.5 ? pal.gNd : wd < 0.82 ? pal.iNd : pal.jNd;
            var sh = ox / K + 0.42 - (1 / K) * R;
            if (Math.abs((oy - 1) / M + 0.34) < 0.5 / M + 0.05 && sh > -0.18 && sh < 0.16) col = pal.hNd;
            if (fsh) {
              var dx = ox - fx0, dy = oy - 0.5 - fy0;
              var rx = (dx * fa + dy * fb) / frx, ry = (-dx * fb + dy * fa) / fry;
              if (rx * rx + ry * ry <= 1 && rV(ix, jy) < fsh.opacity * 1.15) col = pal.c$c;
            }
            for (var rpi = 0; rpi < rips.length; rpi++) {
              if (Math.abs(wd - rips[rpi].r) < 0.62 / K && rV(ix + 1, jy) < rips[rpi].s * 1.25) col = pal.tzc;
            }
          } else {
            col = (ox < -A * 0.38 || ox > A * 0.62) ? pal.ZMd : pal.YMd;
          }
          if (ryc > 0 && rV(ix, jy + 2) < ryc) col = pal.dEd;
          plot(col, ix, jy);
        } else if (d <= 1 + Q) {
          plot(pal.Hld, ix, jy);
        } else if (xmf > 0.02) {
          var bb = 0.5 + 0.5 * Math.cos(ang - baseAng);
          var rim = xmf * (0.1 + 0.26 * bb + 0.1 * jitter[Math.floor((ang + Math.PI) / (Math.PI * 2) * 16) % 16]);
          var fc = 1 + Q + rim;
          if (d <= fc) {
            var wl = Math.cos(ang - wa);
            plot(((d - 1 - Q) / Math.max(0.001, rim) > 0.45 || wl > 0.55) ? pal.l5a : pal.ctb, ix, jy);
          } else if (d <= fc + 1.05 / A && Math.cos(ang - wa) > 0.35) {
            plot(pal.rEd, ix, jy);
          } else if (d <= fc + 0.5 && mV(ix, jy, seed) < 0.035 * xmf * (0.4 + bb)) {
            plot(pal.ctb, ix, jy);
          }
        }
      }
    }
    ctx.save();
    ctx.globalAlpha = op;
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    buckets.forEach(function (pts, cStr) {
      ctx.fillStyle = cStr;
      ctx.beginPath();
      for (var i = 0; i < pts.length; i += 2) {
        if (typeof ctx.rect === "function") ctx.rect(cx + pts[i] * step, cy + pts[i + 1] * step, step, step);
        else ctx.fillRect(cx + pts[i] * step, cy + pts[i + 1] * step, step, step);
      }
      if (typeof ctx.rect === "function" && typeof ctx.fill === "function") ctx.fill();
    });
    ctx.restore();
  }

  /* Exact NDe flowing kite tail ribbon generator */
  function NDe(opts) {
    var b = opts.anchor, c = opts.Nxf, d = opts.slb, e = opts.segments || 5;
    var f = opts.Pt, g = opts.ec || 0, h = opts.xTe || 0.35;
    var n = Math.hypot(c.x, c.y, c.z) || 1, q = c.x / n, r = c.y / n, cz = c.z / n;
    var u = Math.hypot(q, r) || 1, nx = -r / u, ny = q / u;
    var w = 6.2 + h * 4.2, A = (d / 24) * (2.6 + h * 2.2), C = (d / 24) * (2.2 + h * 1.8);
    var drop = (1 - 0.55 * h) * 4.5 * (d / 24), pts = [];
    for (var k = 0; k <= e; k++) {
      var M = k / e, Q = Math.pow(M, 1.15);
      var R = Math.sin(f * w - M * 4.4 + g), T = Math.cos(w * 0.78 * f - M * 3.6 + g * 1.3);
      var wx = b.x + q * d * M + nx * R * A * Q;
      if (opts.bAa !== undefined && opts.DMa !== undefined) wx = clamp(wx, opts.bAa, opts.DMa);
      pts.push({
        x: wx,
        y: b.y + r * d * M + ny * R * A * Q,
        z: Math.max(1, b.z + cz * d * M - drop * M * M + T * C * Q)
      });
    }
    var out = { points: pts, color: opts.color, If: opts.If || 1.2, opacity: opts.opacity !== undefined ? opts.opacity : 1, layer: opts.layer || "actor" };
    if (opts.r4 !== undefined) out.r4 = opts.r4;
    if (opts.jva !== undefined) out.jva = opts.jva;
    if (opts.gB !== undefined) out.gB = opts.gB;
    return out;
  }

  /* Exact ODe flowing knit scarf polyline generator */
  function ODe(anchor, dirX, dirY, len, wind, t, phase) {
    var d = Math.hypot(dirX, dirY) || 1, cx = dirX / d, cy = dirY / d, nx = -cy;
    var pts = [];
    for (var i = 0; i <= 4; i++) {
      var g = i / 4;
      var wave = Math.sin(t * (5.5 + wind * 5) - g * 3.1 + phase) * (0.9 + wind * 1.4) * g;
      pts.push({
        x: anchor.x + cx * len * g + nx * wave,
        y: anchor.y + cy * len * g + cx * wave,
        z: Math.max(0.8, anchor.z - (1 - clamp(wind, 0, 1) * 0.72) * 3.2 * g * g + Math.cos(t * (4.4 + wind * 3.8) - g * 2.5 + phase) * (0.6 + wind * 0.9) * g)
      });
    }
    return pts;
  }

  /* Full MJe / gJe / kJe scene compositor:
   * - Clips ground scars, holes, contact ellipses, reflections, shadows & ice glows to composer rounded rect
   * - Clips actors (with sbb waterline), lines, striped ribbons, particles & air glows to -56px sky overhang */
  function drawFrame(ctx, sceneOut, w, h, dark, dpr, opts) {
    var theme = dark ? "dark" : "light", pal = SV[theme], cg = computeCg(w, h);
    var rDpr = clamp(dpr || 1, 1, 2), pxScale = opts && opts.pixelScale === 1 ? 1 : 2;
    var pJ = pxScale === 1 ? Math.max(0.5, Math.round(0.85 * TV.G$ * cg * rDpr) / rDpr) : eHe(cg, rDpr);
    var outlineStep = Math.max(1, Math.round(pJ * rDpr * 0.5)) / rDpr;
    var rad = opts && opts.borderRadius !== undefined ? opts.borderRadius : 24;
    var cExp = opts && opts.cornerExp !== undefined ? opts.cornerExp : 2;
    var hH = opts && opts.hH !== undefined ? opts.hH : 56;
    var timeSec = opts && opts.timeSec ? opts.timeSec : 0;
    if (opts && opts.thawP > 0.001 && opts.thawOrigin) {
      sceneOut = applyThawToScene(sceneOut, opts.thawP, opts.thawOrigin, w, h, dark, cg);
    }
    var entities = sceneOut.entities || [], lines = sceneOut.lines || [];
    var ribbons = sceneOut.ribbons || [], particles = sceneOut.particles || [];
    var glows = sceneOut.glows || [], tracks = sceneOut.tracks || [], holes = sceneOut.holes || [];
    var pools = getScratch();

    if (!pools) {
      for (var fi = 0; fi < entities.length; fi++) {
        var fe = entities[fi], sp = SU(fe.pos);
        ctx.fillStyle = pal.e2c;
        ctx.fillRect(Math.round(sp.x) - 4, Math.round(sp.y) - 1, 8, 3);
      }
      return;
    }
    var grid = pools.grid;
    var sprites = [], uIdx = 0;
    for (var i = 0; i < entities.length; i++) {
      var ent = entities[i], op = clamp(ent.opacity !== undefined ? ent.opacity : 1, 0, 1);
      if (op <= 0.004) continue;
      var zScale = 1 + Math.max(0, ent.pos.z) * TV.ZVc;
      var spr = null;
      if (ent.Q2) {
        var cKey = ent.Q2 + "|" + theme + "|" + rDpr + "|" + cg.toFixed(3) + "|" + (ent.sd || 0).toFixed(3) + "|" + (ent.pitch || 0).toFixed(3) + "|" + (ent.ig || 0).toFixed(3) + "|" + (ent.scale || 1).toFixed(3);
        var hit = spriteCache.get(cKey);
        if (hit) { spriteCache.delete(cKey); spriteCache.set(cKey, hit); spr = hit; }
        else {
          var cParts = dJe(ent, cg, zScale), cBuf = mkBuf(32, 32);
          if (cBuf) {
            spr = rasterEntity(cBuf, cParts, theme, pal, rDpr, ent.outline, ent.castShadow, ent.reflect, zScale);
            if (spr) {
              if (spriteCache.size >= 24) { var first = spriteCache.keys().next(); if (!first.done) spriteCache.delete(first.value); }
              spriteCache.set(cKey, spr);
            }
          }
        }
      } else {
        var parts = dJe(ent, cg, zScale), buf = getWorkBuf(pools.la, uIdx++, 128, 128);
        if (buf) spr = rasterEntity(buf, parts, theme, pal, rDpr, ent.outline, ent.castShadow, ent.reflect, zScale);
      }
      if (!spr) continue;
      var scr = SU(ent.pos), ground = SU({ x: ent.pos.x, y: ent.pos.y, z: 0 });
      sprites.push({ ent: ent, spr: spr, sx: scr.x, sy: scr.y, gx: ground.x, gy: ground.y, op: op });
    }

    var prevSm = ctx.imageSmoothingEnabled;
    /* Pass 1: composer superellipse/rounded-rect clip (ice holes, tracks, contact, reflection, shadows, ice glows) */
    ctx.save();
    KU(ctx, 0, 0, w, h, rad, cExp);
    if (typeof ctx.clip === "function") ctx.clip();

    /* 1a0. Clipped ice-surface markings underlay (rink lines, curling house, skating ring) */
    if (typeof sceneOut.iceUnderlay === "function") {
      var uFade = opts && opts.thawP > 0.001 ? clamp(1 - opts.thawP * 1.35, 0, 1) : 1;
      if (uFade > 0.01) {
        ctx.save();
        ctx.globalAlpha = uFade;
        sceneOut.iceUnderlay(ctx, dark);
        ctx.restore();
      }
    }

    /* 1a. Dynamic fishing ice holes (sHe) */
    for (var hi = 0; hi < holes.length; hi++) {
      drawIceHole(ctx, holes[hi], dark, rDpr, timeSec, hH);
      if (typeof ctx.setTransform === "function") ctx.setTransform(rDpr, 0, 0, rDpr, 0, hH * rDpr);
    }

    /* 1b. Quantized 8-step pixel-grid skate blade tracks (MJe Sna) */
    if (tracks.length > 0) {
      var buckets = new Map();
      for (var ti = 0; ti < tracks.length; ti++) {
        var tr = tracks[ti], top = clamp(tr.opacity, 0, 1);
        if (top <= 0.01) continue;
        var qOp = Math.round(top * 8);
        var arr = buckets.get(qOp);
        if (!arr) { arr = []; buckets.set(qOp, arr); }
        arr.push(tr);
      }
      ctx.save();
      buckets.forEach(function (list, qv) {
        grid.begin(pJ);
        for (var j = 0; j < list.length; j++) {
          var sg = list[j];
          grid.line(sg.x0, sg.y0 * TV.Cu, sg.x1, sg.y1 * TV.Cu, sg.If !== undefined ? clamp(Math.round(sg.If / 1.3), 1, 3) : 1);
        }
        ctx.globalAlpha = qv / 8;
        grid.flush(ctx, pal.WDd);
      });
      ctx.restore();
    }

    /* 1c. Pixel-grid contact ellipses ($Ie e2c) */
    for (var ci = 0; ci < sprites.length; ci++) {
      var cs = sprites[ci];
      if (!cs.spr.Zcd || cs.ent.pos.z >= 12 || cs.ent.pos.z < -2) continue;
      ctx.save();
      ctx.globalAlpha = cs.op * (1 - Math.max(0, cs.ent.pos.z) / 12);
      grid.begin(pJ);
      grid.ellipse(cs.gx, cs.gy + pJ * 0.5, Math.max(pJ * 1.5, cs.spr.hHb * 0.82), Math.max(pJ, cs.spr.iHb * 0.82));
      grid.flush(ctx, pal.e2c);
      ctx.restore();
    }

    /* 1d. Inverted ice reflections (uvd = 0.58) */
    var reflAlpha = dark ? TV.Dgf : TV.Egf;
    ctx.imageSmoothingEnabled = false;
    for (var ri = 0; ri < sprites.length; ri++) {
      var rs = sprites[ri];
      if (!rs.spr.iVe || rs.ent.pos.z >= 28 || rs.ent.pos.z < -2) continue;
      var rz = Math.max(0, rs.ent.pos.z), ra = rs.op * reflAlpha * (1 - rz / 28);
      if (ra <= 0.004) continue;
      var sp2 = rs.spr;
      ctx.save();
      ctx.translate(jV(rs.gx, rDpr), jV(rs.gy + rz * TV.aV * TV.uvd, rDpr));
      ctx.scale(1, -TV.uvd);
      ctx.globalAlpha = ra;
      ctx.drawImage(sp2.canvas, 0, 0, sp2.Xw, sp2.Ww, -sp2.WTa, -sp2.MFa, sp2.Tfa, sp2.dna);
      ctx.restore();
    }

    /* 1e. Skewed silhouette cast shadows (LBc source-in) */
    var shAlpha = dark ? TV.nmf : TV.omf, invA = 1 / Math.max(0.05, TV.aV);
    var skewX = -TV.p4a.x * invA, scaleY = -TV.p4a.y * TV.lQ * invA;
    for (var si = 0; si < sprites.length; si++) {
      var ss = sprites[si];
      if (!ss.spr.Zcd || ss.ent.pos.z < -2) continue;
      var sz = Math.max(0, ss.ent.pos.z), sa = ss.op * shAlpha * clamp(1 - sz * 0.006, 0.38, 1);
      if (sa <= 0.004) continue;
      var sg2 = SU({ x: ss.ent.pos.x + sz * TV.p4a.x, y: ss.ent.pos.y + sz * TV.p4a.y, z: 0 }), sp3 = ss.spr;
      fHe(pools.na, sp3.Xw, sp3.Ww);
      var nCtx = pools.na.Ea;
      nCtx.setTransform(1, 0, 0, 1, 0, 0);
      nCtx.globalCompositeOperation = "source-over";
      nCtx.globalAlpha = 1;
      nCtx.clearRect(0, 0, sp3.Xw, sp3.Ww);
      nCtx.drawImage(sp3.canvas, 0, 0, sp3.Xw, sp3.Ww, 0, 0, sp3.Xw, sp3.Ww);
      nCtx.globalCompositeOperation = "source-in";
      nCtx.fillStyle = pal.LBc;
      nCtx.fillRect(0, 0, sp3.Xw, sp3.Ww);
      nCtx.globalCompositeOperation = "source-over";
      ctx.save();
      ctx.globalAlpha = sa;
      ctx.imageSmoothingEnabled = false;
      ctx.transform(1, 0, skewX, scaleY, jV(sg2.x, rDpr), jV(sg2.y, rDpr));
      ctx.drawImage(pools.na.canvas, 0, 0, sp3.Xw, sp3.Ww, -sp3.WTa, -sp3.MFa, sp3.Tfa, sp3.dna);
      ctx.restore();
    }

    /* 1f. Ice-surface glows (lantern/tent warm halos) */
    for (var gi = 0; gi < glows.length; gi++) if (glows[gi].space === "ice") drawPixelGlow(grid, ctx, glows[gi], dark, pJ);
    ctx.restore();

    /* Pass 2: overhang sky clip (0, -hH, w, h + hH, bottom superellipse corners only) */
    ctx.save();
    if (hH <= 0) KU(ctx, 0, 0, w, h, rad, cExp);
    else {
      var br = Math.max(0, Math.min(rad, w * 0.5, h * 0.5)), topY = -hH;
      ctx.beginPath();
      ctx.moveTo(0, topY); ctx.lineTo(w, topY); ctx.lineTo(w, h - br);
      if (br > 0) {
        if (cExp === 2 && typeof ctx.arcTo === "function") {
          ctx.arcTo(w, h, w - br, h, br); ctx.lineTo(br, h); ctx.arcTo(0, h, 0, h - br, br);
        } else if (cExp >= 256) {
          ctx.lineTo(w, h); ctx.lineTo(0, h);
        } else {
          var bs = 12, bi, bu, bd;
          for (bi = 1; bi <= bs; bi++) { bu = bi / bs; bd = cornerDrop(br, bu, cExp); ctx.lineTo(w - bd, h - br + bu * br); }
          ctx.lineTo(br, h);
          for (bi = 1; bi <= bs; bi++) { bu = bi / bs; bd = cornerDrop(br, bu, cExp); ctx.lineTo(br - bu * br, h - bd); }
        }
      } else { ctx.lineTo(w, h); ctx.lineTo(0, h); }
      ctx.closePath();
    }
    if (typeof ctx.clip === "function") ctx.clip();

    /* Exact kJe depth-interleaved queue: entities + lines + ribbons + particles */
    function layerOf(name) { var v = WIE[name || "actor"]; return v === undefined ? 1 : v; }
    var queue = [];
    for (var ei = 0; ei < sprites.length; ei++) {
      var it = sprites[ei];
      queue.push({ kind: "entity", layer: layerOf(it.ent.layer), gB: it.ent.pos.y + (it.ent.Bh || it.ent.depthBias || 0), z: it.ent.pos.z, id: it.ent.id || ("e" + ei), item: it });
    }
    for (var li = 0; li < lines.length; li++) {
      var ln = lines[li];
      queue.push({ kind: "line", layer: layerOf(ln.layer), gB: ln.gB !== undefined ? ln.gB : Math.max(ln.from.y, ln.to.y), z: Math.max(ln.from.z, ln.to.z), id: "l" + li, item: ln });
    }
    for (var rbi = 0; rbi < ribbons.length; rbi++) {
      var rb = ribbons[rbi];
      if (!rb.points || rb.points.length < 2) continue;
      queue.push({ kind: "ribbon", layer: layerOf(rb.layer), gB: rb.gB !== undefined ? rb.gB : rb.points[0].y, z: rb.points[0].z, id: "r" + rbi, item: rb });
    }
    for (var pti = 0; pti < particles.length; pti++) {
      var pt = particles[pti];
      if ((pt.opacity !== undefined ? pt.opacity : 1) <= 0.005) continue;
      queue.push({ kind: "particle", layer: layerOf(pt.layer), gB: pt.pos.y, z: pt.pos.z, id: "p" + pti, item: pt });
    }
    queue.sort(function (a, b) {
      return a.layer !== b.layer ? a.layer - b.layer
        : a.gB !== b.gB ? a.gB - b.gB
        : a.z !== b.z ? a.z - b.z
        : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    for (var qi = 0; qi < queue.length; qi++) {
      var q = queue[qi];
      if (q.kind === "entity") {
        var es = q.item, clipY = es.ent.sbb;
        if (clipY !== undefined) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(es.sx - es.spr.WTa - 8, es.sy - es.spr.MFa - 8, es.spr.Tfa + 16, Math.max(0, clipY - (es.sy - es.spr.MFa - 8)));
          if (typeof ctx.clip === "function") ctx.clip();
        }
        blitEntity(pools, ctx, es.spr, es.sx, es.sy, es.op, pal, outlineStep, rDpr);
        if (clipY !== undefined) ctx.restore();
      } else if (q.kind === "line") {
        var lo = q.item, lop = clamp(lo.opacity !== undefined ? lo.opacity : 1, 0, 1);
        if (lop <= 0.004) continue;
        var p0 = SU(lo.from), p1 = SU(lo.to), lsz = clamp(Math.round((lo.If || 1) / 1.3), 1, 3);
        grid.begin(pJ);
        if (lo.control) { var pc = SU(lo.control); grid.quad(p0.x, p0.y, pc.x, pc.y, p1.x, p1.y, lsz); }
        else grid.line(p0.x, p0.y, p1.x, p1.y, lsz);
        var lc = parseColor(lo.color);
        ctx.save(); ctx.globalAlpha = clamp(lop * lc.alpha, 0, 1); grid.flush(ctx, lc.Fsa); ctx.restore();
      } else if (q.kind === "ribbon") {
        drawRibbon(grid, ctx, q.item, pJ);
      } else {
        drawParticle(grid, ctx, q.item, pJ);
      }
    }
    for (var ai = 0; ai < glows.length; ai++) if (glows[ai].space === "air") drawPixelGlow(grid, ctx, glows[ai], dark, pJ);
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = prevSm;
  }

  /* Tiny crisp 3x5 pixel digits helper for compact scene scoreboards / "+1" popups */
  var PIXEL_DIGITS = {
    "0": ["111", "101", "101", "101", "111"],
    "1": ["010", "110", "010", "010", "111"],
    "2": ["111", "001", "111", "100", "111"],
    "3": ["111", "001", "111", "001", "111"],
    "4": ["101", "101", "111", "001", "001"],
    "5": ["111", "100", "111", "001", "111"],
    "6": ["111", "100", "111", "101", "111"],
    "7": ["111", "001", "001", "010", "010"],
    "8": ["111", "101", "111", "101", "111"],
    "9": ["111", "101", "111", "001", "111"],
    "+": ["000", "010", "111", "010", "000"],
    "!": ["010", "010", "010", "000", "010"],
    "?": ["111", "001", "011", "000", "010"],
    "-": ["000", "000", "111", "000", "000"],
    ":": ["000", "010", "000", "010", "000"]
  };
  function drawPixelText(ctx, text, x, y, step, color, alpha) {
    var s = String(text || ""), u = Math.max(1, Number(step) || 1);
    var totalW = s.length ? s.length * 4 * u - u : 0;
    var sx = Math.round(x - totalW * 0.5), sy = Math.round(y);
    ctx.save();
    if (alpha !== undefined) ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.fillStyle = color;
    for (var i = 0; i < s.length; i++) {
      var gl = PIXEL_DIGITS[s.charAt(i)];
      if (!gl) continue;
      for (var r = 0; r < gl.length; r++) {
        var row = gl[r];
        for (var c = 0; c < row.length; c++) {
          if (row.charAt(c) === "1") ctx.fillRect(sx + (i * 4 + c) * u, sy + r * u, u, u);
        }
      }
    }
    ctx.restore();
  }

  function drawScene(ctx, entities, w, h, dark, dpr) {
    drawFrame(ctx, { entities: entities }, w, h, dark, dpr);
  }

  return {
    U: U, SV: SV, TV: TV,
    clamp: clamp, lerp: lerp, smooth: smooth, easeOut: easeOut, easeInOut: easeInOut,
    vDe: vDe, wDe: wDe, ZU: ZU, dV: dV, EU: EU, TU: TU, UU: UU, WU: WU, XU: XU, VEe: VEe, YU: YU,
    AU: AU, BU: BU, IU: IU, JU: JU, XFe: XFe, KU: KU, cornerExp: cornerExp,
    meltMaxRadius: meltMaxRadius, meltWaveRadius: meltWaveRadius, applyThawToScene: applyThawToScene,
    mu: mu, nu: nu, pu: pu, cloneModel: cloneModel, cloneUnlit: cloneUnlit,
    SU: SU, computeCg: computeCg, REe: REe, SEe: SEe, TEe: TEe,
    queryAttach: queryAttach, drawFrame: drawFrame, drawScene: drawScene, drawPixelText: drawPixelText,
    NDe: NDe, ODe: ODe, drawIceHole: drawIceHole, clearScratch: clearScratch
  };
})();
