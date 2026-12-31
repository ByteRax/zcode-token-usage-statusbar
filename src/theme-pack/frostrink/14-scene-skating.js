/* FrostRink Figure Skating mini-scene (Canvas2D, zero Pixi).
 * Verbatim port of Google AI Studio's ice-skating scene (DGe/IGe/MGe/NGe/OGe/
 * QGe/QFe/RFe/SFe/GFe/AGe/JIe) running on zuFrVoxel.drawFrame:
 *   - 4 kids (berry, tangerine, clover w/ earmuffs, sunflower)
 *   - Exact figure-8 Lissajous curves + twirler double-spin & jump burst
 *   - Exact pair lift/bow & hand-in-hand orbit + circler wave + circle finale
 *   - Exact two-tone striped knit scarves (iJe r4) + breath puffs ($Fe)
 *   - Exact quantized twin-blade pixel-grid skate tracks (Sna)! */
function zuFrostRinkCreateSkatingScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, nu = V.nu, lerp = V.lerp, clamp = V.clamp, dV = V.dV;
  /* W2 场景合同（IF-v1.1 §8）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * proof 修复（W0-C2）：跳跃腾空期间不再采样冰痕（离冰不留轨迹），落冰后恢复；render 纯读。 */
  var SCENE_ID = 14, SCENE_TAG = "skating", CYCLE = 26.5, hV = Math.PI * 2;
  function frHash3(a, b, c) {
    var h = 2166136261 >>> 0;
    h = Math.imul(h ^ (a | 0), 16777619) >>> 0;
    h = Math.imul(h ^ (b | 0), 16777619) >>> 0;
    h = Math.imul(h ^ (c | 0), 16777619) >>> 0;
    return (h ^ (h >>> 13)) >>> 0;
  }
  function frRng(s) {
    var b = s >>> 0;
    return function () {
      b = (b + 0x6D2B79F5) >>> 0;
      var c = Math.imul(b ^ (b >>> 15), 1 | b);
      c ^= c + Math.imul(c ^ (c >>> 7), 61 | c);
      return ((c ^ (c >>> 14)) >>> 0) / 4294967296;
    };
  }
  var onEvent = opts && typeof opts.onEvent === "function" ? opts.onEvent : function () { };
  var sessionSeed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261215;
  var round = opts && Number.isFinite(opts.round) ? (opts.round >>> 0) : 0;
  var seed = frHash3(sessionSeed, SCENE_ID, round);
  var w = 640, h = 104;
  var t = opts && Number.isFinite(opts.seed) ? (3.2 + frRng(frHash3(seed, 77, 0))() * 10) : 4.2;
  var layout = null;
  var disposed = false, eventSeq = 0, tPrev = t, cycles = 0, lastRadius;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }
  function crossed(mark) { /* 周期内阈值越过判定（含回绕） */
    if (t >= tPrev) return tPrev < mark && t >= mark;
    return mark > tPrev || mark <= t;
  }
  /* 旋转跳腾空曲线（与 RFe/jump 窗口一致）：13.5 起跳，13.644–14.14 离冰 */
  function airAt(sk, ts) {
    if (!sk || sk.role !== "twirler") return 0;
    var ju = (ts - 13.5) / 0.8;
    if (ju <= 0.18 || ju >= 0.8) return 0;
    return Math.sin(((ju - 0.18) / 0.62) * Math.PI);
  }

  var eFe = [mu(".S.", ".B.", ".B.", ".S."), mu(".K.", "KKK", "KLK", ".K."), mu(".P.", "PPP", "PPP", "...")];
  var vIe = [mu(".HHHHHH.", "HHHHHHHH", "HHHHHHHH", "HHHHHHHH", "HHHHHHHH", ".HHHHHH."), mu(".CCCCCC.", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", ".CCBBCC."), mu("..CCCC..", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", "..CBBC.."), mu(".CFFFFC.", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", ".CCBBCC."), mu("..FFFF..", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", "..CCCC..")];
  var wIe = [mu(".HHHHHH.", "HHHHHHHH", "HHHHHHHH", "HHHHHHHH", "HHHHHHHH", ".HHHHHH."), mu(".CCCCCC.", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", ".CCBBCC."), mu("..CCCC..", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", "..CCCC.."), mu("..FFFF..", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", "..CBBC.."), mu("..FFFF..", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", ".CCCCCC.", "..CCCC..")];
  var hFe = [mu(".SSKSS.", "SSSSSSS", "SSSSSSS", "SSSSSSS", "SSSSSSS", ".SSKSS.")];
  var jFe = nu(mu("MM", "MM"), 2).concat(nu(mu("CC", "CC"), 2));
  var cIe = [mu(".HHHH.", "HSSSSH", "SSSSSS", "SSSSSS", "SSSSSS", ".RSSR."), mu(".HHHH.", "HHHHHH", "HSSSSH", "SSSSSS", "SSSSSS", ".ESSE."), mu(".HHHH.", "HHHHHH", "HHSSHH", "HSSSSH", "HSSSSH", ".SSSS."), mu("......", "..HH..", ".HHHH.", ".HHHH.", "..HH..", "......")];

  function fFe(id, k, l, p, gk) { return { id: id, Dd: { B: U.vI, S: U.IZ, K: k, L: l, P: p }, gi: gk ? { B: "#a9b5be", K: gk } : { B: "#a9b5be" }, Le: eFe, ef: { x: 1.5, y: 1.8, z: 3 } }; }
  function gFe(id, sl, c, h2, b, f, gc, gh) { var gi = {}; if (gc) gi.C = gc; if (gh) gi.H = gh; return { id: id, Dd: { C: c, H: h2, B: b, F: f }, gi: gi, Le: sl, ef: { x: 4, y: 3, z: 0 } }; }
  function iFe(id, s, k, gs) { return { id: id, Dd: { S: s, K: k }, gi: gs ? { S: gs } : undefined, Le: hFe, ef: { x: 3.5, y: 3, z: 0 } }; }
  function kFe(id, c, m, gc, gm) { var gi = {}; if (gc) gi.C = gc; if (gm) gi.M = gm; return { id: id, Dd: { C: c, M: m }, gi: gi, Le: jFe, ef: { x: 1, y: 1, z: 3.6 } }; }
  function mkH(id, s, h2, r2) { return { id: id, Dd: { S: s, H: h2, E: U.eye, R: r2 }, Le: cIe, ef: { x: 3, y: 3, z: 0 } }; }

  var xIe = { id: "rink_kid_hat_berry", Dd: { U: U.Qn, B: U.ti, P: U.Xe }, gi: { U: "#d3c8b3", P: "#e0d6c4" }, Le: [mu(".UUUU.", "UUUUUU", "UUUUUU", "UUUUUU", "UUUUUU", ".UUUU."), mu(".BBBB.", "BBBBBB", "BBBBBB", "BBBBBB", "BBBBBB", ".BBBB."), mu("......", ".BBBB.", ".BPPB.", ".BPPB.", ".BBBB.", "......"), mu("......", "..PP..", ".PPPP.", ".PPPP.", "..PP..", "......")], ef: { x: 3, y: 3, z: 0 } };
  var yIe = { id: "rink_kid_hat_tangerine", Dd: { M: U.JBa, O: U.bD, P: U.Xe }, gi: { P: "#e0d6c4" }, Le: [mu("..MMMM..", ".MMMMMM.", ".MMMMMM.", ".MMMMMM.", ".MMMMMM.", "..MMMM.."), mu("..OOOO..", ".OOOOOO.", ".OOOOOO.", ".OOOOOO.", ".OOOOOO.", "..OOOO.."), mu("........", "..PPPP..", "..POOP..", "..POOP..", "..PPPP..", "........"), mu("........", "........", ".PP..PP.", ".PP..PP.", "........", "........")], ef: { x: 4, y: 3, z: 0 } };
  var zIe = { id: "rink_kid_hat_clover_band", Dd: { H: U.R5, B: U.Xe, C: U.uZ }, gi: { B: "#e0d6c4" }, Le: [mu(".HHHH.", "HHHHHH", "BHHHHB", "CHHHHC", "HHHHHH", ".HHHH."), mu("......", ".HHHH.", ".BBBB.", ".CCCC.", ".HHHH.", "......"), mu("......", "..HH..", "..BB..", "......", "......", "......")], ef: { x: 3, y: 3, z: 0 } };
  var AIe = { id: "rink_kid_earmuff_puff", Dd: { C: U.uZ, F: U.Xe }, gi: { F: "#e0d6c4" }, Le: [mu("CC", "CC", ".C"), mu("CC", "CF", "CC"), mu(".C", "CC", "CC")], ef: { x: 1, y: 1.5, z: 1.5 } };
  var BIe = { id: "rink_kid_hat_sunflower", Dd: { B: U.ti, C: U.Xe, Y: U.Qn }, gi: { C: "#e0d6c4", Y: "#d3c8b3" }, Le: [mu(".BBBB.", "BBBBBB", "BBBBBB", "BBBBBB", "BBBBBB", ".BBBB."), mu(".CCCC.", "CCCCCC", "CCCCCC", "CCCCCC", "CCCCCC", ".CCCC."), mu("......", ".BBBB.", ".BBBB.", ".BBBB.", ".BBBB.", "......"), mu("......", "......", "..YY..", "..YY..", "......", "......")], ef: { x: 3, y: 3, z: 0 } };

  var PGe = { x: 0.7, y: -2.6, z: 0.5 }, aIe = { x: 0, y: 3.3, z: 0.9 };
  var KIDS = [
    { id: "berry", scale: 1, O3a: U.cma, P3a: "#bf8d32", dVb: U.Xe, eVb: U.WJ, dM: fFe("rk_leg_berry", U.Xe, U.ti, U.Wj, "#e0d6c4"), WV: gFe("rk_coat_berry", vIe, U.yQa, U.yQa, U.Xe, U.Xe), eU: iFe("rk_sc_berry", U.cma, U.Xe, "#bf8d32"), head: mkH("rk_hd_berry", U.atb, U.JIb, U.tfa), eG: xIe, Yk: kFe("rk_arm_berry", U.yQa, U.Qn, undefined, "#d3c8b3"), Aaa: 2.6 },
    { id: "tangerine", scale: 0.94, O3a: U.JBa, P3a: U.Rqb, dVb: U.Qn, eVb: U.bD, dM: fFe("rk_leg_tang", U.Xe, U.ti, U.ti, "#e0d6c4"), WV: gFe("rk_coat_tang", vIe, U.YB, U.Qn, U.Xe, U.bD, "#a99d8c", "#d3c8b3"), eU: iFe("rk_sc_tang", U.JBa, U.Qn, U.Rqb), head: mkH("rk_hd_tang", U.kXb, U.R5, U.tfa), eG: yIe, Yk: kFe("rk_arm_tang", U.YB, U.JBa, "#a99d8c", U.Rqb), Aaa: 2.6 },
    { id: "clover", scale: 1.05, O3a: U.Qn, P3a: "#d3c8b3", dVb: U.bD, eVb: U.bD, dM: fFe("rk_leg_clover", U.WJ, U.Xe, U.Wj), WV: gFe("rk_coat_clover", wIe, U.JBa, U.Xe, U.Xe, U.Rqb, undefined, "#e0d6c4"), eU: iFe("rk_sc_clover", U.Qn, U.bD, "#d3c8b3"), head: mkH("rk_hd_clover", U.lXb, U.R5, U.Jma), eG: zIe, Wdb: AIe, Yk: kFe("rk_arm_clover", U.JBa, U.bD), Aaa: 2.7 },
    { id: "sunflower", scale: 0.97, O3a: U.ti, P3a: U.ti, dVb: U.vI, eVb: U.Xe, dM: fFe("rk_leg_sun", U.Qn, U.WJ, U.ti, "#d3c8b3"), WV: gFe("rk_coat_sun", wIe, U.Qn, U.Qn, U.WJ, U.Xe, "#d3c8b3", "#d3c8b3"), eU: iFe("rk_sc_sun", U.ti, U.vI), head: mkH("rk_hd_sun", U.wDc, U.R5, U.Jma), eG: BIe, Yk: kFe("rk_arm_sun", U.Qn, U.ti, "#d3c8b3"), Aaa: 2.6 }
  ];

  function buildLayout(nextW, nextH, borderRadius) {
    var bounds = V.REe(nextW, nextH, borderRadius, 56), f = V.TV.Cu, rng = frRng(frHash3(seed, 20903, 0));
    var Lo = 1.3 * V.TV.G$ * bounds.Cg, zoneW = Math.max(1, bounds.myd - bounds.Szc), count = zoneW >= 300 ? 4 : 3;
    var r = (bounds.Szc + bounds.myd) * 0.5, u = Math.max(40, zoneW * 0.5 - 7 * Lo);
    var aTop = Math.min(bounds.l2 - 24, bounds.Tqa.bottom + Math.max(18.2 * bounds.Cg * V.TV.aV + 2 * bounds.Cg, 11 * bounds.Cg));
    var sp = (bounds.Ri ? aTop : bounds.SP) / f, l2 = bounds.l2 / f;
    var cy = (sp + l2) * 0.5, ampY = Math.max(10, (l2 - sp) * 0.5 - (bounds.Ri ? 2 : 3) * Lo);
    var roles = count === 4 ? ["twirler", "pairA", "circler", "pairB"] : ["twirler", "pairA", "pairB"];
    var W = hV / 7.6, fig8 = [];
    if (count === 4) {
      fig8.push({ cx: r - u * 0.47, wq: 1, a: u * 0.4, b: ampY * 0.82, ec: 0 });
      fig8.push({ cx: r + u * 0.47, wq: -1, a: u * 0.4, b: ampY * 0.82, ec: Math.PI });
      fig8.push({ cx: r - u * 0.47, wq: 1, a: u * 0.4, b: ampY * 0.82, ec: Math.PI * 0.5 });
      fig8.push({ cx: r + u * 0.47, wq: -1, a: u * 0.4, b: ampY * 0.82, ec: Math.PI * 1.5 });
    } else {
      fig8.push({ cx: r, wq: 1, a: u * 0.84, b: ampY * 0.82, ec: 0 });
      fig8.push({ cx: r, wq: 1, a: u * 0.84, b: ampY * 0.82, ec: Math.PI * 0.62 });
      fig8.push({ cx: r, wq: 1, a: u * 0.84, b: ampY * 0.82, ec: Math.PI * 1.3 });
    }
    var twX = r - u * 0.46, twY = cy, rx = Math.min(28 * Lo, u * 0.34), ry = Math.max(7, ampY * 0.68);
    var pX = r + u * 0.38, pOrbitR = Math.min(20 * Lo, u * 0.25), pSpread = 6.2 * Lo;
    var exitDir = rng() < 0.5 ? -1 : 1, cRadX = u * 0.66, cRadY = ampY * 0.72;
    var cOm = hV / 6.2, cGap = hV / count, skaters = [];
    for (var i = 0; i < count; i++) {
      var sx = fig8[i].cx + fig8[i].wq * fig8[i].a * Math.sin(W * 3 + fig8[i].ec);
      var ex = sx < r ? -16 : bounds.width + 16;
      skaters.push({
        index: i, spec: KIDS[i % KIDS.length], role: roles[i],
        f8: fig8[i], y7c: ex, z7c: clamp(cy + fig8[i].b * Math.sin(2 * (W * 3 + fig8[i].ec)), sp, l2),
        Gma: i, wIb: i * 1.7 + rng() * 0.6, lva: 1.7 + i * 0.23, kva: i * 0.41
      });
    }
    return { bounds: bounds, Lo: Lo, cx: r, cy: cy, sp: sp, l2: l2, twX: twX, twY: twY, twRx: rx, twRy: ry, pX: pX, pOrbitR: pOrbitR, pSpread: pSpread, exitDir: exitDir, cRadX: cRadX, cRadY: cRadY, cOm: cOm, cGap: cGap, PNb: skaters };
  }

  function posAt(L, sk, ts) {
    var x, y, omg = hV / 7.6;
    if (ts >= 18.8) {
      var b = hV - L.cOm * (21.6 - ts) - sk.Gma * L.cGap;
      if (b <= hV) { x = L.cx + L.exitDir * L.cRadX * Math.sin(b); y = L.cy + L.cRadY * Math.cos(b); }
      else { var d = b - hV; x = L.cx + L.exitDir * (L.cRadX * d + 12 * d * d); y = L.cy + L.cRadY - L.cRadY * 0.72 * (1 - Math.cos(Math.min(d * 1.15, Math.PI * 0.85))); }
    } else if ((sk.role === "pairA" || sk.role === "pairB") && ts >= 12.6) {
      var th = Math.PI - (hV / 4.4) * (ts - 12.6), sgn = sk.role === "pairA" ? 1 : -1;
      x = L.pX + L.pOrbitR * Math.cos(th) - Math.sin(th) * L.pSpread * sgn;
      y = L.cy + L.pOrbitR * 0.65 * Math.sin(th) + Math.cos(th) * L.pSpread * 0.55 * sgn;
    } else {
      var ang = omg * ts + sk.f8.ec;
      x = sk.f8.cx + sk.f8.wq * sk.f8.a * Math.sin(ang);
      y = L.cy + sk.f8.b * Math.sin(2 * ang);
      if (ts < 3) { var e = 1 - V.easeOut(ts / 3); x += (sk.y7c - x) * e; y += (sk.z7c - y) * e; }
      if (sk.role === "twirler" && ts >= 9.4) { var m = V.smooth(9.4, 10.8, ts); x = lerp(x, L.twX, m); y = lerp(y, L.twY, m); }
      else if (sk.role === "circler" && ts >= 9.4) { var m2 = V.smooth(9.4, 10.8, ts), a2 = -(hV / 3.8) * (ts - 9.4); x = lerp(x, L.twX + L.twRx * Math.cos(a2), m2); y = lerp(y, L.twY + L.twRy * Math.sin(a2), m2); }
      else if ((sk.role === "pairA" || sk.role === "pairB") && ts >= 9.4) {
        var m3 = V.smooth(9.4, 11.4, ts), sgn2 = sk.role === "pairA" ? -1 : 1;
        x = lerp(x, L.pX + sgn2 * L.pSpread, m3); y = lerp(y, L.cy, m3);
      }
      if (ts >= 17.6) {
        var mf = V.smooth(17.6, 18.8, ts), bf = hV - L.cOm * (21.6 - ts) - sk.Gma * L.cGap;
        x = lerp(x, L.cx + L.exitDir * L.cRadX * Math.sin(bf), mf);
        y = lerp(y, L.cy + L.cRadY * Math.cos(bf), mf);
      }
    }
    return { x: x, y: clamp(y, L.sp, L.l2) };
  }
  function sampleKin(L, sk, ts) {
    var p0 = posAt(L, sk, ts - 0.04), p1 = posAt(L, sk, ts), p2 = posAt(L, sk, ts + 0.04);
    var vx = (p2.x - p0.x) / 0.08, vy = (p2.y - p0.y) / 0.08, spd = Math.hypot(vx, vy);
    var ax = (p2.x - 2 * p1.x + p0.x) / 0.0016, ay = (p2.y - 2 * p1.y + p0.y) / 0.0016;
    return { x: p1.x, y: p1.y, vx: vx, vy: vy, speed: spd, Kkd: spd > 0.001 ? (vx * ay - vy * ax) / Math.max(spd, 6 * L.Lo) : 0 };
  }
  function QFe(b, inten, rqd) {
    var e = Math.sin(b), f = Math.max(0, e) * inten, g = Math.max(0, -e) * inten;
    return {
      Hm: -Math.abs(Math.cos(b)) * 0.25 * inten * (1 - rqd), xl: -e * 0.16 * inten * (1 - rqd * 0.6),
      ih: lerp(0.16 * inten, 0.28, rqd), ik: e * 0.12 * inten * (1 - rqd * 0.5), Ij: e * 0.1 * inten, gj: lerp(-0.1 * inten, -0.22, rqd), f0: -e * 0.06 * inten,
      qm: lerp(f * 0.72 - g * 0.16, 0.98, rqd), zA: lerp(0.06 + f * 0.28, 0.22, rqd), pm: lerp(g * 0.72 - f * 0.16, -0.05, rqd), yA: lerp(-0.06 - g * 0.28, 0, rqd),
      cj: lerp(-0.22 - e * 0.38 * inten, -0.35, rqd), Cj: lerp(0.58 + g * 0.28, 1.28, rqd), bj: lerp(-0.22 + e * 0.38 * inten, -0.35, rqd), nj: lerp(-0.58 - f * 0.28, -1.28, rqd)
    };
  }
  function RFe(u) {
    u = clamp(u, 0, 1); var b = u < 0.24 ? V.smooth(0, 0.24, u) : u < 0.72 ? 1 : 1 - V.easeOut((u - 0.72) / 0.28);
    return { cEc: V.easeInOut(u) * Math.PI * 4, pose: { Hm: 0.15 * b, xl: 0, ih: lerp(0.08, -0.04, b), ik: 0, Ij: 0, gj: lerp(-0.08, -0.16, b), f0: 0, qm: lerp(0.18, 0.45, b), zA: lerp(0.18, 0.32, b), pm: 0, yA: 0, cj: lerp(-0.25, -1.15, b), Cj: lerp(1.38, -0.35, b), bj: lerp(-0.25, -1.15, b), nj: lerp(-1.38, 0.35, b) } };
  }
  function SFe(ts) {
    var b = Math.sin(ts * 9.5);
    return { Hm: Math.max(0, Math.sin(ts * 4.75)) * 0.18, xl: b * 0.08, ih: 0.04, ik: -0.06, Ij: 0, gj: -0.08, f0: b * 0.08, qm: 0, zA: 0.08, pm: 0, yA: -0.08, cj: -2.45, Cj: 0.55 + b * 0.42, bj: -0.18, nj: -0.58 };
  }
  function cV(a, b, k) {
    return { Hm: lerp(a.Hm, b.Hm, k), xl: lerp(a.xl, b.xl, k), ih: lerp(a.ih, b.ih, k), ik: lerp(a.ik, b.ik, k), Ij: lerp(a.Ij, b.Ij, k), gj: lerp(a.gj, b.gj, k), f0: lerp(a.f0, b.f0, k), qm: lerp(a.qm, b.qm, k), zA: lerp(a.zA, b.zA, k), pm: lerp(a.pm, b.pm, k), yA: lerp(a.yA, b.yA, k), cj: lerp(a.cj, b.cj, k), Cj: lerp(a.Cj, b.Cj, k), bj: lerp(a.bj, b.bj, k), nj: lerp(a.nj, b.nj, k) };
  }
  function makeKidEntity(sk, p, pos, sd, ig, op) {
    var k = sk.spec, d = 3 + p.Hm, hc = [{ id: "hat", model: k.eG, offset: { x: 0, y: 0, z: k.Aaa }, Bh: 0.35 }];
    if (k.Wdb) hc.push({ id: "earmuffR", model: k.Wdb, offset: { x: -3.1, y: 0, z: 1.5 } }, { id: "earmuffL", model: k.Wdb, offset: { x: 3.1, y: 0, z: 1.5 }, sd: Math.PI });
    return {
      id: "ice-skating:" + k.id, pos: pos, sd: sd, pitch: p.f0 || 0, ig: ig, aK: 1.3, scale: k.scale, opacity: op,
      parts: [
        { id: "legR", model: k.dM, offset: { x: -1.7, y: 0, z: d }, pitch: p.qm, ig: p.zA },
        { id: "legL", model: k.dM, offset: { x: 1.7, y: 0, z: d }, pitch: p.pm, ig: p.yA },
        {
          id: "torso", model: k.WV, offset: { x: 0, y: 0, z: d }, sd: p.xl, pitch: p.ih, ig: p.ik,
          children: [
            { id: "armR", model: k.Yk, offset: { x: -3.8, y: 0, z: 4 }, pitch: p.cj, ig: p.Cj },
            { id: "armL", model: k.Yk, offset: { x: 3.8, y: 0, z: 4 }, pitch: p.bj, ig: p.nj },
            { id: "scarf", model: k.eU, offset: { x: 0, y: 0, z: 4.4 }, Bh: 0.15 },
            { id: "head", model: k.head, offset: { x: 0, y: 0.05, z: 5 }, sd: p.Ij, pitch: p.gj, ig: p.f0, Bh: 0.25, children: hc }
          ]
        }
      ]
    };
  }

  function setup(nextW, nextH, borderRadius) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    lastRadius = borderRadius;
    layout = buildLayout(w, h, borderRadius);
  }
  /* resize：只重投影（layout 重建），t／round 不动 */
  function resize(nextW, nextH, borderRadius) {
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h && layout) return;
    w = nw; h = nh;
    if (borderRadius !== undefined) lastRadius = borderRadius;
    layout = buildLayout(w, h, lastRadius);
  }
  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    tPrev = t;
    t = (t + dt) % CYCLE;
    if (t < tPrev) {
      cycles++; round++;
      seed = frHash3(sessionSeed, SCENE_ID, round);
      layout = buildLayout(w, h, lastRadius);
    }
    if (crossed(11.2)) emitEvent("spin");
    if (crossed(13.5)) emitEvent("jump");
    if (crossed(14.14)) emitEvent("land");
    if (crossed(18.8)) emitEvent("finale");
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    layout = null;
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    if (!layout) setup(w, h, opts2 && opts2.borderRadius);
    var L = layout, bounds = L.bounds, cg = bounds.Cg, Lo = L.Lo, pal = V.SV[dark ? "dark" : "light"];
    var entities = [], ribbons = [], particles = [], tracks = [], glows = [];

    for (var i = 0; i < L.PNb.length; i++) {
      var sk = L.PNb[i], kin = sampleKin(L, sk, t), lean = clamp(-kin.Kkd * 0.003 / Lo, -0.36, 0.36);
      var yaw = V.EU(sk.role === "twirler" ? 0.25 : V.TU(L.cx - kin.x, L.cy - kin.y), V.TU(kin.vx, kin.vy), V.smooth(2 * Lo, 9 * Lo, kin.speed));
      var p = QFe(t * hV * 1.1 + sk.wIb, V.smooth(2 * Lo, 30 * Lo, kin.speed), V.smooth(0.16, 0.32, Math.abs(lean)) * 0.85);
      var spin = 0, spinRate = 0, pz = 0;
      if (sk.role === "twirler") {
        var sw = dV(t, { Bf: 11.2, Bg: 13.5, fadeIn: 0.15, fadeOut: 0.08 });
        if (sw > 0) { var su = (t - 11.2) / 2.3, rf = RFe(su); p = cV(p, rf.pose, sw); spin = rf.cEc; lean *= 1 - sw; spinRate = (RFe(Math.min(1, su + 0.01)).cEc - rf.cEc) / 0.023; }
        var jw = dV(t, { Bf: 13.5, Bg: 14.3, fadeIn: 0.06, fadeOut: 0.1 });
        if (jw > 0) {
          var ju = clamp((t - 13.5) / 0.8, 0, 1), air = ju >= 0.18 && ju <= 0.8 ? Math.sin(((ju - 0.18) / 0.62) * Math.PI) : 0;
          var jp = { Hm: 0, xl: 0, ih: -air * 0.08, ik: 0, Ij: 0, gj: -air * 0.18, f0: 0, qm: air * 0.55, zA: 0.1 + air * 0.25, pm: -air * 0.32, yA: -0.1 - air * 0.25, cj: lerp(-0.3, -2.25, air), Cj: lerp(0.7, 0.65, air), bj: lerp(-0.3, -2.25, air), nj: lerp(-0.7, -0.65, air) };
          p = cV(p, jp, jw); pz = air * 6 * cg * jw;
        }
      } else if (sk.role === "circler") {
        var cw = dV(t, { Bf: 12.9, Bg: 13.9, fadeIn: 0.2, fadeOut: 0.25 });
        if (cw > 0) p = cV(p, SFe(t), cw * 0.85);
      } else if (sk.role === "pairA" || sk.role === "pairB") {
        var hw = dV(t, { Bf: 12.45, Bg: 17.95, fadeIn: 0.35, fadeOut: 0.4 });
        if (hw > 0) {
          var hp = QFe(t * hV * 1.1 + sk.wIb, 0.72, 0), sgn = sk.role === "pairA" ? 1 : -1;
          hp.Ij = -0.28 * sgn; if (sgn > 0) { hp.bj = -0.55; hp.nj = -1.38; hp.cj = -0.2; hp.Cj = 1.05; } else { hp.cj = -0.55; hp.Cj = 1.38; hp.bj = -0.2; hp.nj = -1.05; }
          p = cV(p, hp, hw);
        }
      }
      var op = V.XFe(kin.x, kin.y * V.TV.Cu, bounds);
      if (op <= 0.01) continue;
      var ent = makeKidEntity(sk, p, { x: kin.x, y: kin.y, z: pz }, yaw + spin, lean, op);
      entities.push(ent);

      /* Exact QGe two-tone r4 striped knit scarf */
      var scA = V.queryAttach(ent, "scarf", PGe, cg);
      if (scA) {
        var nSp = clamp(kin.speed / (34 * Lo), 0, 1), qSp = clamp(Math.abs(spinRate) / 14, 0, 1), qM = Math.max(nSp, qSp);
        var dx, dy;
        if (kin.speed > 3 * Lo && qSp < 0.2) { dx = -kin.vx / kin.speed; dy = -kin.vy / kin.speed; }
        else { var u0 = V.UU(ent.sd - Math.sign(spinRate || 1) * 0.9 * qSp); dx = -u0.x; dy = -u0.y; }
        var nx = -dy, ny = dx, segL = (1.6 + 0.9 * qM) * cg * sk.spec.scale, pts = [scA];
        for (var sp2 = 1; sp2 <= 5; sp2++) {
          var wv = Math.sin(t * (9 + 4 * qM) - sp2 * 0.95 + sk.wIb) * 0.5 * sp2 * cg * (0.35 + 0.65 * qM);
          pts.push({ x: scA.x + dx * segL * sp2 + nx * wv, y: scA.y + dy * segL * sp2 + ny * wv, z: Math.max(0.6 * cg, scA.z - sp2 * (0.25 + 0.95 * (1 - qM)) * cg) });
        }
        ribbons.push({ points: pts, color: dark ? sk.spec.O3a : sk.spec.P3a, If: 2 * cg * sk.spec.scale, opacity: op * 0.97, r4: [dark ? sk.spec.dVb : sk.spec.eVb], jva: 1, layer: "actor", gB: lerp(scA.y, pts[pts.length - 1].y, 0.6) });
      }

      /* Breath puffs ($Fe) */
      if (op >= 0.3) {
        var qn = Math.floor((t - sk.kva) / sk.lva), f0 = qn * sk.lva + sk.kva;
        if (t - f0 >= 0 && t - f0 < 1.05) {
          var hA = V.queryAttach(ent, "head", aIe, cg);
          if (hA) V.IU({ Pt: t, JJ: f0, eM: 1.05, count: 2, seed: V.BU(seed, 200 + sk.index * 17) + qn * 7919, emit: function (u, age, pr, rng) {
            var dr = 2.4 + rng() * 1.6;
            particles.push({ pos: { x: hA.x + (rng() - 0.3) * 1.6 * cg + age * dr * 0.8, y: hA.y + (rng() - 0.5) * 1.2 * cg, z: hA.z + age * (3.2 + u * 1.1) * cg }, bt: (1.3 + pr * 1.7 + u * 0.3) * cg * 0.9, color: pal.xUa, opacity: (1 - pr) * (1 - pr) * 0.95, shape: "circle", layer: "actor" });
          } });
        }
      }

      /* Exact ZFe twin-blade pixel-grid skate tracks（腾空期间不采样：离冰不留轨迹，落冰恢复） */
      var t0 = Math.max(0, t - 1.5), steps = Math.max(1, Math.round((t - t0) / 0.1));
      for (var foot = 0; foot < 2; foot++) {
        var prev = null;
        for (var st = 0; st <= steps; st++) {
          var ts = t0 + (t - t0) * (st / steps), k2 = sampleKin(L, sk, ts), spd2 = V.smooth(2 * Lo, 30 * Lo, k2.speed);
          if (spd2 < 0.05 || airAt(sk, ts) > 0) { prev = null; continue; }
          var yd = V.TU(k2.vx, k2.vy), ph = Math.sin(ts * hV * 1.1 + sk.wIb), fm = foot === 0 ? Math.max(0, ph) : Math.max(0, -ph);
          var off = (1.6 + 1.1 * fm) * Lo * sk.spec.scale * (foot === 0 ? -1 : 1);
          var cur = { x: k2.x + Math.cos(yd) * off, y: k2.y + Math.sin(yd) * off, a: spd2 * (0.6 + 0.4 * fm) };
          if (prev) {
            var age = t - ts, fade = age >= 1.5 ? 0 : Math.ceil((1 - age / 1.5) * 4) / 4 * 0.9;
            var al = Math.min(prev.a, cur.a) * fade;
            if (al > 0.03) tracks.push({ x0: prev.x, y0: prev.y, x1: cur.x, y1: cur.y, opacity: al, If: 0.8 });
          }
          prev = cur;
        }
      }

      /* Twirler jump snow burst & sparkling spin aura */
      if (sk.role === "twirler") {
        if (t >= 11.2 && t <= 14.3) {
          var auraR = 11 * cg;
          glows.push({ pos: { x: kin.x, y: kin.y, z: 0 }, Nja: 18 * cg, color: dark ? "rgba(150,226,255,0.48)" : "rgba(255,255,255,0.58)", opacity: 0.72, space: "ice" });
          for (var spk = 0; spk < 4; spk++) {
            var sa = t * 6.5 + spk * (Math.PI * 0.5);
            particles.push({ pos: { x: kin.x + Math.cos(sa) * auraR, y: kin.y + Math.sin(sa) * auraR * 0.5, z: (3 + spk * 3 + Math.sin(t * 9 + spk) * 2) * cg }, bt: spk % 2 === 0 ? 1.8 : 1.2, color: spk % 2 === 0 ? "#ffe2a6" : "#b8e6ff", opacity: 0.85, shape: "pixel", layer: "actor" });
          }
        }
        V.IU({ Pt: t, JJ: 13.45, eM: 0.85, count: 16, seed: V.BU(seed, 71), emit: function (idx, age, u, rng) {
          var ang = (idx / 16) * hV + rng() * 0.2, rr = (3 + 13 * V.easeOut(u)) * Lo;
          particles.push({ pos: { x: kin.x + Math.cos(ang) * rr, y: kin.y + Math.sin(ang) * rr, z: (0.6 + Math.sin(u * Math.PI) * 2.4) * Lo }, bt: (idx % 3 === 0 ? 1.6 : 1.1) * Math.max(0.8, Lo / 1.4), color: idx % 2 === 0 ? pal.fF : pal.hKb, opacity: (1 - u) * (idx % 3 === 0 ? 1 : 0.85), shape: "pixel", layer: "actor" });
        } });
        /* 落冰雪雾（14.14 触地瞬间），收尾干净不残留 */
        V.IU({ Pt: t, JJ: 14.14, eM: 0.55, count: 8, seed: V.BU(seed, 7100), emit: function (idx, age, u, rng) {
          var ang = rng() * hV, rr = (2 + 8 * V.easeOut(u)) * Lo;
          particles.push({ pos: { x: kin.x + Math.cos(ang) * rr, y: kin.y + Math.sin(ang) * rr * 0.5, z: Math.max(0, (5 * age - 16 * age * age)) * Lo }, bt: (idx % 2 === 0 ? 1.5 : 1.1) * Math.max(0.8, Lo / 1.4), color: pal.fF, opacity: (1 - u) * 0.9, shape: "pixel", layer: "actor" });
        } });
      }
    }

    /* Subtle center stage medallion ring + gentle drifting snowflakes */
    function iceUnderlay(uCtx, isDark) {
      if (typeof uCtx.ellipse !== "function" || typeof uCtx.stroke !== "function") return;
      var sc = V.SU({ x: L.cx, y: L.cy, z: 0 });
      uCtx.strokeStyle = isDark ? "rgba(176,226,252,0.16)" : "rgba(62,130,184,0.16)";
      uCtx.lineWidth = 1.25;
      uCtx.beginPath(); uCtx.ellipse(Math.round(sc.x), Math.round(sc.y), 24, 15, 0, 0, Math.PI * 2); uCtx.stroke();
      uCtx.beginPath(); uCtx.ellipse(Math.round(sc.x), Math.round(sc.y), 8, 5, 0, 0, Math.PI * 2); uCtx.stroke();
    }
    var sfRng = V.AU(V.BU(seed, 412));
    for (var sf = 0; sf < 10; sf++) {
      var sfx = ((sfRng() * w + (sf % 2 === 0 ? 1 : -1) * (8 + sf % 3 * 4) * t) % w + w) % w;
      var sfy = ((sfRng() * h + (10 + sf % 3 * 3) * t) % (h + 24)) - 12;
      particles.push({ pos: { x: sfx, y: Math.max(12, sfy) / V.TV.Cu, z: Math.max(1, 10 - sf % 4 * 2) }, bt: sf % 3 === 0 ? 1.6 : 1.1, color: pal.fF, opacity: 0.48, shape: "pixel", layer: "sky" });
    }
    V.drawFrame(ctx, { entities: entities, ribbons: ribbons, particles: particles, tracks: tracks, glows: glows, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    actorCount: function () { return disposed || !layout ? 0 : layout.PNb.length; }
  };
}
