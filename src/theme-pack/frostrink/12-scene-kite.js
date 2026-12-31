/* FrostRink Kite Flying mini-scene (Canvas2D, zero Pixi).
 * Verbatim port of Google AI Studio's kite-flying scene (VGe/WGe/XGe/YGe/ZGe/
 * $Ge/NDe/ODe/aHe/NEe/THe/UHe/VHe/LIe) running on zuFrVoxel.drawFrame.
 * Kites launch, soar high ABOVE the composer top border via the -56px sky
 * overhang (TEe), sway in figure-8s, brace against gusts, and reel back in! */
function zuFrostRinkCreateKiteScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, cl = V.cloneModel, lerp = V.lerp, clamp = V.clamp;
  /* W2 场景合同（IF-v1.1 §8）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * story 补口：风向变化（越过阈值翻转风向）＋缠绕解线（线松垂打结→解开后回收）；render 纯读。 */
  var SCENE_ID = 12, SCENE_TAG = "kite", CYCLE = 27;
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
  var t = opts && Number.isFinite(opts.seed) ? (6.2 + (frRng(frHash3(seed, 19, 0))() * 11)) : 8.4;
  var layout = null;
  var disposed = false, eventSeq = 0, tPrev = t, cycles = 0, lastRadius;
  var windFlip = 0, tangled = false;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }
  function crossed(mark) { /* 周期内的阈值越过判定（含回绕） */
    if (t >= tPrev) return tPrev < mark && t >= mark;
    return mark > tPrev || mark <= t;
  }

  var LEG_A = { id: "pond_angler_leg", Dd: { D: U.Wj, B: U.WJ, C: U.Xe, N: U.Wj }, Le: [mu("DDD", "DDD", "DDD", "DDD"), mu("BBB", "BBB", "BCB", "BBB"), mu("CCC", "CCC", "CCC", "..."), mu("NNN", "NNN", "NNN", "...")], ef: { x: 1.5, y: 1.5, z: 4 } };
  var LEG_SLATE = cl(LEG_A, "pond_flyer_slate_leg", "Slate flyer leg", { N: U.ti, B: U.WJ });
  var TORSO_BASE = { id: "pond_angler_torso", Dd: { M: U.dI, G: U.bD, C: U.Xe, K: U.WJ }, gi: { M: U.dI }, Le: [mu(".CCCCCC.", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", ".CCCCCC."), mu(".MMMMMM.", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", ".MMCCMM."), mu(".MMMMMM.", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", ".KKCCKK."), mu(".GGGGGG.", "GMMMMMMG", "GMMMMMMG", "GMMMMMMG", "GMMMMMMG", ".GGKKGG."), mu(".MMMMMM.", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", ".MMCCMM."), mu("..CCCC..", ".CMMMMC.", ".MMMMMM.", ".MMMMMM.", ".MMMMMM.", "..MCCM..")], ef: { x: 4, y: 3, z: 0 } };
  var HOOD_BASE = { id: "pond_angler_hood", Dd: { M: U.dI, C: U.Xe }, gi: { M: U.dI }, Le: [mu(".MMMM.", "MMMMMM", "CMMMMC"), mu(".MMMM.", "CMMMMC", "CCCCCC"), mu("..CC..", ".CCCC.", "CCCCCC")], ef: { x: 3, y: 2.5, z: 0 } };
  var SCARF_BASE = { id: "pond_angler_scarf", Dd: { R: U.Qn, C: U.bD }, gi: { R: "#d3c8b3" }, Le: [mu("..RRRR..", ".RCRRCR.", ".RRRRRR.", ".CRRRRC.", ".RRRRRR.", "..RRCC..")], ef: { x: 4, y: 3, z: 0 } };
  var HEAD_BASE = { id: "pond_angler_head", Dd: { S: U.vDc, H: U.JIb, E: U.eye, R: U.tfa }, Le: [mu("..HH..", ".HSSH.", ".SSSS.", ".SSSS.", ".SSSS.", "..SS.."), mu(".HHHH.", "HHSSHH", "HSSSSH", "SSSSSS", "RSSSSR", ".SSSS."), mu(".HHHH.", "HHHHHH", "HSSSSH", "SSSSSS", "SSSSSS", ".ESSE."), mu(".HHHH.", "HHHHHH", "HHSSHH", "HSSSSH", "SSSSSS", ".SSSS."), mu(".HHHH.", "HHHHHH", "HHHHHH", "HSSSSH", "HSSSSH", ".SSSS.")], ef: { x: 3, y: 3, z: 0 } };
  var BEANIE_BASE = { id: "pond_beanie_teal", Dd: { B: U.uZ, C: U.Xe, W: U.snow }, gi: { W: "#d9dfe3" }, Le: [mu(".CWCW.", "CCCCCC", "WCCCCW", "CCCCCC", "WCCCCW", ".CWCW."), mu(".BBBB.", "BBBBBB", "BBBBBB", "BBBBBB", "BBBBBB", ".BBBB."), mu("..BB..", ".BBBB.", ".BBBB.", ".BBBB.", ".BBBB.", "..BB.."), mu("......", "......", "..CC..", "..CC..", "......", "......")], ef: { x: 3, y: 3, z: 0 } };
  var ARM_BASE = { id: "pond_angler_arm", Dd: { T: U.Wj, C: U.Xe, M: U.dI, G: U.bD }, gi: { M: U.dI }, Le: [mu("TTT", "TTT", "TTT"), mu("CCC", "CCC", "CCC"), mu("MMM", "MMM", "MMM"), mu("GGG", "GMG", "GGG"), mu("MMM", "MMM", "MMM")], ef: { x: 1.5, y: 1.5, z: 4.5 } };
  var SPOOL = { id: "pond_kite_spool", Dd: { W: U.fR, K: U.dI, C: U.Xe }, gi: { C: "#e0d6c4" }, Le: [mu("WWW", "WKW", "WWW"), mu(".C.", "CCC", ".C."), mu("WWW", "WKW", "WWW")], ef: { x: 1.5, y: 1.5, z: 1.5 } };

  var DEe = cl(TORSO_BASE, "pond_flyer_coral_torso", "Taupe duffle coat", { M: U.bD, G: U.YB, C: U.Qn, K: U.fR }, { M: U.bD });
  var MEe = cl(HOOD_BASE, "pond_flyer_coral_hood", "Taupe hood", { M: U.bD, C: U.Qn }, { M: U.bD });
  var FEe = cl(SCARF_BASE, "pond_flyer_coral_scarf", "Oat scarf", { R: U.Qn, C: U.YB }, { R: "#d3c8b3" });
  var HEe = cl(HEAD_BASE, "pond_flyer_coral_head", "Flyer head", { S: U.kXb, H: U.R5, R: U.Jma });
  var LEe = cl(BEANIE_BASE, "pond_flyer_coral_beanie", "Ochre beanie", { B: U.cma, C: U.Qn, W: U.Xe }, { B: "#bf8d32", W: "#e0d6c4" });
  var JEe = cl(ARM_BASE, "pond_flyer_coral_arm", "Taupe arm", { T: U.Qn, C: U.Xe, M: U.bD, G: U.YB }, { M: U.bD });

  var CEe = cl(TORSO_BASE, "pond_flyer_slate_torso", "Slate anorak", { M: U.ti, G: U.Wj, C: U.Xe, K: U.WJ }, { M: U.ti });
  var EEe = cl(SCARF_BASE, "pond_flyer_slate_scarf", "Ochre scarf", { R: U.cma, C: U.Xe }, { R: "#bf8d32" });
  var GEe = cl(HEAD_BASE, "pond_flyer_slate_head", "Flyer head slate", { S: U.wDc, H: U.R5, R: U.Jma });
  var IEe = cl(ARM_BASE, "pond_flyer_slate_arm", "Slate arm", { T: U.Qn, C: U.Xe, M: U.ti, G: U.Wj }, { M: U.ti });
  var KEe = { id: "pond_flyer_trapper_hat", Dd: { B: U.ti, N: U.Wj, C: U.Xe }, Le: [mu("........", "........", "C......C", "C......C", "........", "........"), mu("..CCCC..", ".CCCCCC.", "CB....BC", "CB....BC", "........", "........"), mu("..BBBB..", ".BBBBBB.", "CBBBBBBC", "CBBBBBBC", ".CCCCCC.", "..CCCC.."), mu("..BBBB..", ".BBNNBB.", ".BBBBBB.", ".BBBBBB.", ".BBBBBB.", "..BBBB.."), mu("........", "..BBBB..", "..BNNB..", "..BNNB..", "..BBBB..", "........")], ef: { x: 4, y: 3, z: 2 } };

  var vEe = { id: "pond_kid_flyer_leg", Dd: { D: U.Wj, C: U.Xe, S: U.ti }, Le: [mu("DDD", "DDD", "DDD", "DDD"), mu("CCC", "CCC", "CCC", "..."), mu("SSS", "SSS", "SSS", "...")], ef: { x: 1.5, y: 1.5, z: 3 } };
  var wEe = { id: "pond_kid_flyer_torso", Dd: { P: U.FXb, D: U.Wj, C: U.Xe, M: U.Qn }, Le: [mu(".CCCCCC.", "CPPPPPPC", "CPPPPPPC", "CPPPPPPC", "CPPPPPPC", ".CCCCCC."), mu(".PPPPPP.", "PPPPPPPP", "PPPPPPPP", "PPPPPPPP", "PPPPPPPP", ".PPMMPP."), mu(".DDDDDD.", ".DPPPPD.", ".DPPPPD.", ".DPPPPD.", ".DPPPPD.", ".DDCCDD."), mu(".PPPPPP.", ".PPPPPP.", ".PPPPPP.", ".PPPPPP.", ".PPPPPP.", ".PPMMPP."), mu("..CCCC..", ".CPPPPC.", ".PPPPPP.", ".PPPPPP.", ".PPPPPP.", "..PCCP..")], ef: { x: 4, y: 3, z: 0 } };
  var xEe = { id: "pond_kid_flyer_scarf", Dd: { M: U.cma, C: U.Xe }, gi: { M: "#bf8d32" }, Le: [mu(".MMMMM.", "MCMMMCM", "MMMMMMM", "CMMMMMC", "MMMMMMM", ".MMCMM.")], ef: { x: 3.5, y: 3, z: 0 } };
  var yEe = { id: "pond_kid_flyer_head", Dd: { S: U.atb, H: U.Cic, E: U.eye, R: U.tfa }, Le: [mu("..HH..", ".HSSH.", ".SSSS.", ".SSSS.", ".SSSS.", "..SS.."), mu(".HHHH.", "HHSSHH", "HSSSSH", "SSSSSS", "RSSSSR", ".SSSS."), mu(".HHHH.", "HHHHHH", "HSSSSH", "SSSSSS", "SSSSSS", ".ESSE."), mu(".HHHH.", "HHHHHH", "HHHHHH", "HSSSSH", "SSSSSS", ".SSSS.")], ef: { x: 3, y: 3, z: 0 } };
  var zEe = { id: "pond_kid_flyer_beanie", Dd: { R: U.bD, C: U.Xe, M: U.Qn }, Le: [mu(".CCCC.", "CRRRRC", "CCCCCC", "CCCCCC", "CCCCCC", ".CCCC."), mu("..RR..", ".RRRR.", "RRRRRR", "RRRRRR", ".RRRR.", "..RR.."), mu("......", "......", "..MM..", "..MM..", "......", "......")], ef: { x: 3, y: 3, z: 0 } };
  var AEe = { id: "pond_kid_flyer_arm", Dd: { M: U.Qn, C: U.Xe, P: U.FXb }, Le: [mu("MM", "MM"), mu("CC", "CC"), mu("PP", "PP"), mu("PP", "PP")], ef: { x: 1, y: 1, z: 3.5 } };

  /* Exact THe, UHe, VHe kites & OEe ribbon specs from ZgM5id */
  var THe = {
    id: "pond_kite_diamond", Dd: { V: U.T3, G: U.YB, T: U.teal, C: U.Xe, W: U.fR }, gi: { G: "#a99d8c", C: "#e0d6c4" },
    Le: [
      mu(".....W.....", ".....W.....", ".....W.....", ".....W.....", ".....W.....", ".....W.....", ".....W.....", ".....W.....", ".WWWWCWWWW.", ".....W.....", ".....W.....", ".....W.....", ".....W....."),
      mu(".....C.....", "....TCC....", "....TCC....", "...TTCCC...", "...TTCCC...", "..TTTCCCC..", "..TTTCCCC..", ".TTTGCCCCC.", "VVVVGCGGGGG", ".VVVVGGGGG.", "..VVVGGGC..", "...VVGGG...", "....VCG...."),
      mu("...........", "...........", "...........", "...........", "...........", "...........", "..T.....C..", ".TT..G..CC.", "VV..GCG..GG", ".VV..G..GG.", "...........", "...........", ".....C.....")
    ], ef: { x: 5.5, y: 6.5, z: 1 }, reflect: false
  };
  var UHe = {
    id: "pond_kite_delta", Dd: { T: U.uZ, C: U.Xe, B: U.ti, G: U.YB, W: U.fR }, gi: { C: "#e0d6c4", G: "#a99d8c" },
    Le: [
      mu("...............", "...............", "...............", "......CCC......", "......CCC......", "......CCC......", "...............", "...............", "...............", "..............."),
      mu("...............", "...............", "......CCC......", "......CCC......", "...WWWCCCWWW...", "......CCC......", "......CCC......", ".......C.......", "...............", "..............."),
      mu("BB...........BB", "BBB...CCC...BBB", "BBTT.CCCCC.TTBB", ".BBTTTCCCTTTBB.", "..BTTTGCCGTBB..", "...TTTGCCGTT...", "....TTTCTTT....", ".....TTCTT.....", "......CCC......", ".......C......."),
      mu("BB...........BB", "BB...........BB", "B......C......B", ".......C.......", ".......C.......", ".......C.......", ".......C.......", ".......C.......", "......CCC......", ".......G.......")
    ], ef: { x: 7.5, y: 4.5, z: 2 }, reflect: false
  };
  var VHe = {
    id: "pond_kite_koi", Dd: { M: U.T3, G: U.YB, C: U.Xe, Q: U.bub, E: U.eye }, gi: { G: "#a99d8c", C: "#e0d6c4" },
    Le: [
      mu(".QQQQ.", "..QQ..", "......", "..CC..", "..CC..", ".CCCC.", ".CCCC.", ".CCCC.", ".CCCC.", "..CC..", "..GG..", "..GG.."),
      mu(".Q..Q.", ".QQQQ.", "..MM..", ".MCCM.", ".GCCG.", "MCCCCM", "GCCCCG", "MCCCCM", "CCCCCC", ".CCCC.", ".G..G.", ".G..G."),
      mu("......", "..QQ..", ".MMMM.", ".MGGM.", ".CMMC.", "QMMMMQ", "QGGGGQ", "MMMMMM", "CCCCCC", "CMMMMC", "G....G", "G....G"),
      mu("......", "..QQ..", ".MMMM.", ".CMMC.", ".GMMG.", "MMMMMM", "CMMMMC", "GGGGGG", "ECMMCE", "CMMMMC", "G....G", "G....G"),
      mu(".Q..Q.", ".QQQQ.", "..MM..", ".MMMM.", ".MGGM.", ".MMMM.", ".MCCM.", ".MMMM.", ".MGGM.", ".MMMM.", ".GGGG.", ".GGGG."),
      mu(".QQQQ.", "..QQ..", "......", "......", "..QQ..", "..QQ..", "..QQ..", "..MM..", "..MM..", "......", "......", "......")
    ], ef: { x: 3, y: 6, z: 3 }, reflect: false
  };
  var OEE = {
    diamond: { model: THe, r9b: { x: 0, y: 2, z: -0.9 }, zYb: [{ x: 0, y: -6, z: 0.2 }], NFc: 26, PFc: 1.15, LFc: [U.Xe], MFc: [U.ti], r4: [U.YB, U.T3, U.teal, U.Xe, U.YB], jva: 2.8, OFc: 6 },
    delta: { model: UHe, r9b: { x: 0, y: 0.2, z: -1.8 }, zYb: [{ x: -6.3, y: -4, z: 0.6 }, { x: 6.3, y: -4, z: 0.6 }], NFc: 22, PFc: 1.35, LFc: [U.Xe, U.YB], MFc: [U.ti, "#a99d8c"], OFc: 6 },
    koi: { model: VHe, r9b: { x: 0, y: 5.2, z: -1.8 }, zYb: [{ x: -1.1, y: -5.4, z: 1.1 }, { x: 0, y: -5.6, z: 0 }, { x: 1.1, y: -5.4, z: -1 }], NFc: 20, PFc: 1.45, LFc: [U.T3, U.YB, U.bub], MFc: [U.T3, "#a99d8c", U.bub], OFc: 5 }
  };
  var UGE = ["diamond", "delta", "koi"];

  function SGe(a, b, c, d) { return V.smooth(b, b + d, a) * (1 - V.smooth(c - d, c, a)); }
  function tEe(variant, dark) { return variant === "adult-coral" ? (dark ? U.Qn : "#e0d6c4") : (dark ? U.cma : "#bf8d32"); }

  function buildLayout(nextW, nextH, borderRadius) {
    var bounds = V.REe(nextW, nextH, borderRadius, 56), f = V.TV.Cu, cg = bounds.Cg;
    var Lo = 1.3 * V.TV.G$ * cg, rng = frRng(frHash3(seed, 404, 0));
    var y3 = (V.BU(seed, 13) & 1) === 0 ? -1 : 1; /* random wind direction: blowing left or right */
    var zoneLeft = bounds.Szc, zoneRight = bounds.myd, zoneW = Math.max(1, zoneRight - zoneLeft);
    var count = zoneW >= 180 ? 2 : 1;
    var adultVar = (V.BU(seed, 5) & 1) === 0 ? "adult-coral" : "adult-slate";
    var k0 = Math.floor(rng() * 3) % 3, k1 = (k0 + 1 + Math.floor(rng() * 2)) % 3;
    var picks = [UGE[k0], UGE[k1]];
    var edgeX = y3 < 0 ? bounds.width + 14 : -14;
    var C = Math.max(bounds.Szc + 6, zoneLeft + 8), H = Math.min(bounds.myd - 6, zoneRight - 8);
    var span = Math.min(zoneW * 0.34, 150 * cg + 40), flyers = [];
    for (var i = 0; i < count; i++) {
      var isKid = count === 2 && i === 1, variant = isKid ? "kid-pine" : adultVar;
      var anchorBase = y3 < 0
        ? (zoneRight - (count === 1 ? span * 0.55 : isKid ? span * 0.42 : span * 0.78))
        : (zoneLeft + (count === 1 ? span * 0.55 : isKid ? span * 0.42 : span * 0.78));
      var sx = clamp(anchorBase, C, H);
      var sy = Math.min(lerp(bounds.SP, bounds.l2, isKid ? 0.82 : 0.62), bounds.height - 46 - (isKid ? 0 : 9 * cg));
      if (sx < bounds.Tqa.right + 10) sy = Math.max(sy, bounds.Tqa.bottom + 6);
      var Uka = { x: sx, y: sy / f }, Pkd = { x: clamp(sx + y3 * 26 * cg, C, H), y: Uka.y + (isKid ? 2 : -2) * cg };
      /* Separate kite targets cleanly up-and-left over the open right sky! */
      var m3e = clamp(sx + y3 * (26 + 44 * i) * cg, 44, bounds.width - 44);
      flyers.push({
        variant: variant, mkd: picks[i], Uka: Uka, Pkd: Pkd,
        entry: { x: edgeX, y: Pkd.y }, exit: { x: edgeX, y: Uka.y + 3 * cg },
        m3e: m3e, ec: i * 1.9 + rng() * 0.6, u7c: i * 0.35, Oya: isKid
      });
    }
    return { bounds: bounds, hSa: cg, Lo: Lo, y3: y3, n3e: Math.max(2, bounds.SP * 0.42 / f), h$c: flyers };
  }

  /* Exact WGe / TGe / XGe / YGe / ZGe / $Ge */
  function WGe(L, b) {
    var cg = L.hSa, d = { x: b.Uka.x - L.y3 * 9 * cg, y: b.Uka.y - 3 * cg };
    var a = { x: b.Uka.x + L.y3 * 17 * cg, y: b.Uka.y - 4 * cg };
    var keys = [{ t: 0, p: b.entry }, { t: b.u7c + 0.05, p: b.entry }, { t: 3.2, p: b.Pkd }, { t: 3.3, p: b.Pkd }, { t: 5.7, p: b.Uka }, { t: 9.6, p: b.Uka }, { t: 11, p: d }, { t: 12.6, p: d }, { t: 14, p: b.Uka }];
    if (b.Oya) keys.push({ t: 16, p: b.Uka }, { t: 17.3, p: a }, { t: 21.2, p: a }, { t: 22.6, p: b.Uka });
    keys.push({ t: 23.6 + b.u7c * 0.5, p: b.Uka }, { t: 27, p: b.exit });
    return keys;
  }
  function TGe(keys, ts) {
    var distAcc = 0;
    if (ts <= keys[0].t) return { pos: keys[0].p, Pn: false, dir: { x: 0, y: 1 }, speed: 0, bz: 0 };
    for (var i = 0; i < keys.length - 1; i++) {
      var a = keys[i], b = keys[i + 1], dx = b.p.x - a.p.x, dy = b.p.y - a.p.y, len = Math.hypot(dx, dy);
      if (ts < b.t) {
        var dt = Math.max(0.001, b.t - a.t), u = clamp((ts - a.t) / dt, 0, 1), k = lerp(u, u * u * (3 - 2 * u), 0.5);
        var mv = len > 0.4;
        return { pos: { x: lerp(a.p.x, b.p.x, k), y: lerp(a.p.y, b.p.y, k) }, Pn: mv, dir: mv ? V.XU(dx, dy) : { x: 0, y: 1 }, speed: mv ? (len / dt) * (0.5 + 3 * u * (1 - u)) : 0, bz: distAcc + len * k };
      }
      distAcc += len;
    }
    return { pos: keys[keys.length - 1].p, Pn: false, dir: { x: 0, y: 1 }, speed: 0, bz: distAcc };
  }
  function XGe(L, b, ts, pad) {
    var cg = L.hSa, omg = (Math.PI * 2) / 5.4, h2 = ts - 7;
    var n = V.smooth(6.9, 8.2, ts), q = SGe(ts, 15, 20, 0.8), dip = SGe(ts, 17.2, 18.6, 0.5) * Math.sin(clamp((ts - 17.2) / 1.4, 0, 1) * Math.PI);
    var kx = clamp(b.m3e + n * 15 * cg * Math.sin(omg * h2 + b.ec) + q * L.y3 * 11 * cg, 24, L.bounds.width - 24);
    var ky = L.n3e + n * 3 * cg * Math.cos(omg * h2 + b.ec);
    var ceil = Math.max(12 * cg, V.TEe(kx, ky, L.bounds) - (pad + 4 * cg) / Math.max(0.05, V.TV.aV));
    var kz = clamp(ceil * (b.Oya ? 0.8 : 0.92) + n * 5.5 * cg * Math.sin(2 * omg * h2 + b.ec) + q * 9 * cg - dip * 16 * cg, 12 * cg, ceil);
    return { x: kx, y: ky, z: kz };
  }
  function ZGe(L, b, fPos, dir, ts) {
    var cg = L.hSa, pad = 14 * Math.max(0.9, cg), gust = SGe(ts, 15, 20, 0.8);
    function hold(dv, z) { return { x: clamp(fPos.x - dv.x * 14 * cg + Math.sin(ts * 3.1 + b.ec) * 1.5 * cg, 14, L.bounds.width - 14), y: fPos.y - dv.y * 14 * cg - 3 * cg, z: z + Math.sin(ts * 4.2 + b.ec) * 1.6 * cg }; }
    var res;
    if (ts < 3.2) res = { pos: hold(dir, 9 * cg), xJa: 0.15, Q$a: Math.sin(ts * 3.4 + b.ec) * 0.25 };
    else if (ts < 6.9) {
      var p0 = hold({ x: -L.y3, y: 0 }, 9 * cg), p1 = XGe(L, b, 6.9, pad), u = clamp((ts - 3.3) / 3.6, 0, 1), e = V.easeInOut(u), wv = Math.sin(ts * 7.3 + b.ec) * (1 - u) * 3 * cg;
      res = { pos: { x: lerp(p0.x, p1.x, e) + wv * 0.6, y: lerp(p0.y, p1.y, e), z: Math.max(6 * cg, lerp(p0.z, p1.z, V.easeInOut(clamp(u * 1.08 - 0.04, 0, 1))) + wv) }, xJa: 0.6, Q$a: Math.sin(ts * 6.1 + b.ec) * 0.45 * (1 - u * 0.6) };
    } else if (ts < 20) {
      var cur = XGe(L, b, ts, pad), prv = XGe(L, b, ts - 0.05, pad);
      res = { pos: cur, xJa: 0.35 + gust * 0.65, Q$a: clamp(-((cur.x - prv.x) / 0.05) * 0.035, -0.6, 0.6) };
    } else if (ts < 23.5) {
      var k0 = XGe(L, b, 20, pad), k1 = hold({ x: -L.y3, y: 0 }, 10 * cg), e2 = V.easeInOut((ts - 20) / 3.5);
      res = { pos: { x: clamp(lerp(k0.x, k1.x, e2) + Math.sin((ts - 20) * 5.2 + b.ec) * 7 * cg * (1 - e2), 14, L.bounds.width - 14), y: lerp(k0.y, k1.y, e2), z: Math.max(8 * cg, lerp(k0.z, k1.z, e2)) }, xJa: 0.4, Q$a: clamp(Math.cos((ts - 20) * 5.2 + b.ec) * 0.45 * (1 - e2), -0.6, 0.6) };
    } else {
      var b0 = hold({ x: -L.y3, y: 0 }, 10 * cg), b1 = hold(dir, 8 * cg), e3 = V.smooth(23.5, 24.1, ts);
      res = { pos: { x: lerp(b0.x, b1.x, e3), y: lerp(b0.y, b1.y, e3), z: lerp(b0.z, b1.z, e3) }, xJa: 0.2, Q$a: Math.sin(ts * 3.6 + b.ec) * 0.3 };
    }
    var ceil = V.TEe(res.pos.x, res.pos.y, L.bounds) - 8 * cg;
    if (res.pos.z > ceil) res.pos = { x: res.pos.x, y: res.pos.y, z: Math.max(12 * cg, ceil) };
    return res;
  }
  function makeFlyerPose(b, ts, run, dYaw, Lo) {
    var f = (run.bz / Math.max(1, (b.Oya ? 4.2 : 5.4) * Lo)) * Math.PI, g = Math.sin(f), gust = SGe(ts, 15, 20, 0.6);
    var v = b.variant;
    if (ts < 3.2 || ts >= 23.5) {
      var reel = ts >= 23.5, n = run.Pn ? (reel ? 0.72 : 0.5) : 0;
      return { pose: { variant: v, ih: run.Pn ? (reel ? 0.18 : 0.08) : 0, ik: g * 0.07 * (run.Pn ? 1 : 0), gj: -0.08, Ij: run.Pn ? Math.sin(ts * 1.3 + b.ec) * 0.15 : dYaw * 0.4, pm: g * n, qm: -g * n, cj: -1.25 + g * 0.1, Cj: -0.18, bj: -g * n * 0.85, nj: 0.22, r5a: ts * 2 }, Fla: run.Pn ? Math.abs(Math.cos(f)) * (reel ? 1.8 : 1.1) : 0 };
    }
    if (ts < 5.95) {
      var n2 = run.Pn ? 0.75 : 0;
      return { pose: { variant: v, ih: run.Pn ? 0.22 : 0.05, ik: g * 0.09 + Math.max(0, Math.sin(ts * 5.3 + b.ec)) * 0.045, gj: -0.24, Ij: clamp(dYaw, -0.9, 0.9), pm: g * n2, qm: -g * n2, cj: -2.3 + Math.cos(f) * 0.12, Cj: -0.32, bj: -g * n2 * 0.8 - 0.25, nj: 0.3, r5a: ts * 9 }, Fla: run.Pn ? Math.abs(Math.cos(f)) * 1.7 : 0 };
    }
    if (b.Oya && ts >= 15.9 && ts < 17.9) {
      var jmp = SGe(ts, 15.9, 17.9, 0.25);
      return { pose: { variant: v, gwa: -0.5 * jmp, ih: -0.36 - jmp * 0.14, ik: Math.sin(ts * 17) * 0.09 * jmp, gj: -0.32, Ij: clamp(dYaw, -0.8, 0.8), pm: -0.5 - jmp * 0.12, qm: -0.24 + jmp * 0.1, cj: -2.2 - jmp * 0.12, Cj: -0.12, bj: -1.95 - jmp * 0.1, nj: 0.16, r5a: ts * 14 }, Fla: Math.abs(Math.sin(ts * 11)) * 0.6 * jmp };
    }
    if (ts >= 20) {
      var a = (ts - 20) * Math.PI * 2 * 2.6, n3 = run.Pn ? 0.45 : 0;
      return { pose: { variant: v, ih: -0.06 + Math.sin(a) * 0.04, gj: -0.26, Ij: clamp(dYaw, -0.8, 0.8), pm: run.Pn ? g * n3 : -0.14, qm: run.Pn ? -g * n3 : 0.14, cj: -1.55 + Math.sin(a) * 0.12, Cj: -0.05, bj: -1.45 + Math.cos(a) * 0.34, nj: -0.1 + Math.sin(a) * 0.22, r5a: -ts * 14 }, Fla: run.Pn ? Math.abs(Math.cos(f)) : 0 };
    }
    var a2 = (ts / 2.2) * Math.PI * 2 + b.ec, tug = Math.pow(Math.max(0, Math.sin(a2)), 2), n4 = run.Pn ? 0.42 : 0;
    return { pose: { variant: v, gwa: -0.25 * gust, ih: -0.14 - tug * 0.14 - gust * 0.18, ik: Math.sin(a2 * 0.5) * 0.05 + (run.Pn ? g * 0.06 : 0), gj: -0.28 - tug * 0.06, Ij: clamp(dYaw, -0.85, 0.85), pm: run.Pn ? g * n4 : -0.22 - gust * 0.2, qm: run.Pn ? -g * n4 : 0.2, cj: -2.05 + tug * 0.4 - gust * 0.15, Cj: -0.22, bj: -1.15 + tug * 0.3 - gust * 0.6, nj: 0.32, r5a: ts * 1.6 }, Fla: run.Pn ? Math.abs(Math.cos(f)) * 0.9 : tug * 0.35 };
  }
  function makeFlyerRig(a) {
    var c = a.gwa || 0;
    if (a.variant === "kid-pine") {
      return {
        id: "pond_kite_flyer_kid_rig", aK: 1.3,
        parts: [
          { id: "leg_l", model: vEe, offset: { x: -1.8, y: 0, z: 3 + c * 0.35 }, pitch: a.pm || 0, Bh: -0.1 },
          { id: "leg_r", model: vEe, offset: { x: 1.8, y: 0, z: 3 + c * 0.35 }, pitch: a.qm || 0, Bh: -0.1 },
          {
            id: "torso", model: wEe, offset: { x: 0, y: 0, z: 3 + c }, sd: a.xl || 0, pitch: a.ih || 0, ig: a.ik || 0,
            children: [
              { id: "scarf", model: xEe, offset: { x: 0, y: 0, z: 4.3 }, Bh: 0.2 },
              { id: "head", model: yEe, offset: { x: 0, y: 0.1, z: 5 }, sd: a.Ij || 0, pitch: a.gj || 0, Bh: 0.4, children: [{ id: "beanie", model: zEe, offset: { x: 0, y: 0, z: 3.1 }, scale: { x: 1.07, y: 1.07, z: 1 }, Bh: 0.6 }] },
              { id: "arm_l", model: AEe, offset: { x: -3.7, y: 0, z: 3.9 }, pitch: a.bj || 0, ig: a.nj !== undefined ? a.nj : 0.2, Bh: 0.15 },
              { id: "arm_r", model: AEe, offset: { x: 3.7, y: 0, z: 3.9 }, pitch: a.cj || 0, ig: a.Cj !== undefined ? a.Cj : -0.2, Bh: 0.15, children: [{ id: "spool", model: SPOOL, offset: { x: 0, y: 0.5, z: -3.4 }, sd: a.r5a || 0, ig: 1.2, scale: 0.85, Bh: 0.6 }] }
            ]
          }
        ]
      };
    }
    var slate = a.variant === "adult-slate";
    var children = [
      { id: "scarf", model: slate ? EEe : FEe, offset: { x: 0, y: 0, z: 5.3 }, Bh: 0.2 },
      { id: "head", model: slate ? GEe : HEe, offset: { x: 0, y: 0.1, z: 6 }, sd: a.Ij || 0, pitch: a.gj || 0, Bh: 0.4, children: [slate ? { id: "hat", model: KEe, offset: { x: 0, y: 0, z: 3.9 }, Bh: 0.6 } : { id: "beanie", model: LEe, offset: { x: 0, y: 0, z: 4 }, scale: { x: 1.08, y: 1.08, z: 1 }, Bh: 0.6 }] },
      { id: "arm_l", model: slate ? IEe : JEe, offset: { x: -4.5, y: 0, z: 4.8 }, pitch: a.bj || 0, ig: a.nj !== undefined ? a.nj : 0.16, Bh: 0.15 },
      { id: "arm_r", model: slate ? IEe : JEe, offset: { x: 4.5, y: 0, z: 4.8 }, pitch: a.cj || 0, ig: a.Cj !== undefined ? a.Cj : -0.16, Bh: 0.15, children: [{ id: "spool", model: SPOOL, offset: { x: 0, y: 0.5, z: -4.2 }, sd: a.r5a || 0, ig: 1.2, Bh: 0.6 }] }
    ];
    if (!slate) children.unshift({ id: "hood", model: MEe, offset: { x: 0, y: -2.4, z: 4.1 }, Bh: -0.4 });
    return {
      id: slate ? "pond_kite_flyer_slate_rig" : "pond_kite_flyer_adult_rig", aK: 1.3,
      parts: [
        { id: "leg_l", model: slate ? LEG_SLATE : LEG_A, offset: { x: -2, y: 0, z: 4 + c * 0.35 }, pitch: a.pm || 0, Bh: -0.1 },
        { id: "leg_r", model: slate ? LEG_SLATE : LEG_A, offset: { x: 2, y: 0, z: 4 + c * 0.35 }, pitch: a.qm || 0, Bh: -0.1 },
        { id: "torso", model: slate ? CEe : DEe, offset: { x: 0, y: 0, z: 4 + c }, sd: a.xl || 0, pitch: a.ih || 0, ig: a.ik || 0, children: children }
      ]
    };
  }

  function setup(nextW, nextH, borderRadius) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    lastRadius = borderRadius;
    layout = buildLayout(w, h, borderRadius);
  }
  /* resize：只重投影（layout 按新尺寸重建），t／round／风向／缠绕状态不动 */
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
      /* 回环＝新一轮：round／seed 前进，风向复位，缠绕状态不跨轮残留 */
      cycles++; round++;
      seed = frHash3(sessionSeed, SCENE_ID, round);
      windFlip = 0; tangled = false;
      layout = buildLayout(w, h, lastRadius);
    }
    if (crossed(10.5)) { windFlip ^= 1; emitEvent("windShift", { dir: (layout && layout.y3 || 1) * (windFlip ? -1 : 1) }); }
    if (!tangled && crossed(13.2)) { tangled = true; emitEvent("tangle"); }
    if (tangled && crossed(15.4)) { tangled = false; emitEvent("untangle"); }
    if (crossed(23.5)) emitEvent("retract");
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    layout = null;
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    if (!layout) setup(w, h, opts2 && opts2.borderRadius);
    var L = layout, bounds = L.bounds, cg = L.hSa, pal = V.SV[dark ? "dark" : "light"];
    var gust = SGe(t, 15, 20, 0.6);
    var wDir = (L.y3 || 1) * (windFlip ? -1 : 1); /* 风向变化：越过阈值后全程效果层翻转 */
    var slack = tangled ? SGe(t, 13.2, 15.4, 0.5) : 0; /* 缠绕解线：线松垂打结，风筝被拖低 */
    var entities = [], lines = [], ribbons = [], particles = [];

    for (var i = 0; i < L.h$c.length; i++) {
      var b = L.h$c[i], run = TGe(WGe(L, b), t);
      var kState = ZGe(L, b, run.pos, run.Pn ? run.dir : { x: -L.y3, y: 0 }, t), kw = kState.pos;
      if (slack > 0.001) kw = { x: kw.x, y: kw.y, z: Math.max(9 * cg, kw.z - slack * 14 * cg) };
      var toKite = V.TU(kw.x - run.pos.x, kw.y - run.pos.y);
      var yaw = V.EU(toKite, V.TU(L.y3, 0.4), 0.5);
      if (run.Pn && !(b.Oya && t >= 16 && t < 17.3)) yaw = V.TU(run.dir.x, run.dir.y);
      var dYaw = Math.atan2(Math.sin(toKite - yaw), Math.cos(toKite - yaw));
      var fp = makeFlyerPose(b, t, run, dYaw, L.Lo);
      var fOp = V.JU(run.pos.x, bounds.width, 14);
      var flyer = Object.assign({ id: "kite-flyer-" + i, pos: { x: run.pos.x, y: run.pos.y, z: fp.Fla * L.Lo * 0.5 }, sd: yaw, opacity: fOp }, makeFlyerRig(fp.pose));
      entities.push(flyer);

      /* Kite soaring HIGH into the -56px overhang with exact orientation! */
      var isSky = kw.z > 20 * cg;
      var kYaw = Math.PI + V.TU(run.pos.x - kw.x, run.pos.y - kw.y);
      var kPitch = -(0.95 + Math.sin(t * 2.3 + b.ec) * 0.12 + kState.xJa * 0.12);
      var kOp = Math.min(1, V.JU(kw.x, bounds.width, 14) * 0.5 + 0.5 * fOp + (isSky ? 1 : 0));
      var kiteEnt = {
        id: "kite-body-" + i, pos: kw, sd: kYaw, pitch: kPitch, ig: kState.Q$a, aK: 1.3,
        layer: isSky ? "sky" : "actor", reflect: false, castShadow: false, opacity: isSky ? kOp : kOp * clamp(fOp * 2, 0, 1),
        parts: [{ id: "kite_body", model: OEE[b.mkd].model }]
      };
      entities.push(kiteEnt);

      var spec = OEE[b.mkd];
      var spool3 = V.queryAttach(flyer, "spool", { x: 0, y: 0, z: 0 }, cg);
      var bridle3 = V.queryAttach(kiteEnt, "kite_body", spec.r9b, cg);
      if (spool3 && bridle3) {
        var sx = bridle3.x - spool3.x, sy = bridle3.y - spool3.y, sz = bridle3.z - spool3.z, sLen = Math.hypot(sx, sy, sz);
        lines.push({
          from: spool3, to: bridle3,
          control: { x: spool3.x + sx * 0.5 + wDir * sLen * (0.035 + 0.16 * slack), y: spool3.y + sy * 0.5, z: Math.max(1, spool3.z + sz * 0.5 - sLen * ((0.12 - 0.08 * clamp(0.35 + kState.xJa * 0.6, 0, 1)) + 0.10 * slack)) },
          color: pal.kOb, If: 1, opacity: fOp, layer: isSky ? "sky" : "actor", gB: run.pos.y + 0.3
        });
      }

      /* Exact NDe flowing multicolor striped kite ribbon tails! */
      var tDir = V.XU(kw.x - run.pos.x, kw.y - run.pos.y);
      var windVec = { x: tDir.x * 0.4 + wDir * 0.3, y: tDir.y * 0.25, z: -0.9 };
      var tailCols = dark ? spec.LFc : spec.MFc;
      for (var ti = 0; ti < spec.zYb.length; ti++) {
        var ta = V.queryAttach(kiteEnt, "kite_body", spec.zYb[ti], cg);
        if (!ta) continue;
        var rb = V.NDe({
          anchor: ta, Nxf: windVec, slb: spec.NFc * cg * (isSky ? 1 : 0.7), segments: spec.OFc,
          Pt: t, ec: b.ec + ti * 1.3, xTe: kState.xJa, color: tailCols[ti % tailCols.length], If: spec.PFc,
          r4: spec.r4, jva: spec.jva, opacity: kiteEnt.opacity, layer: isSky ? "sky" : "actor",
          gB: kw.y + 0.2, bAa: 8, DMa: bounds.width - 8
        });
        ribbons.push(rb);
      }

      /* Flyer flowing knit scarf (ODe) */
      var scA = V.queryAttach(flyer, "scarf", { x: 1.6, y: -2.2, z: 0.4 }, cg);
      if (scA) {
        var bw = V.UU(yaw + Math.PI);
        ribbons.push({
          points: V.ODe(scA, bw.x * (1 - gust) + L.y3 * (0.6 + gust), bw.y * (1 - gust) - 0.2, (b.Oya ? 5.5 : 7) * cg, 0.35 + gust * 0.65 + (run.Pn ? 0.25 : 0), t, b.ec),
          color: tEe(b.variant, dark), If: (b.Oya ? 1.6 : 1.9) * Math.max(0.85, cg), opacity: fOp, layer: "actor", gB: run.pos.y - 0.4
        });
      }

      /* Breath puffs (aHe) */
      var headA = V.queryAttach(flyer, "head", { x: 0, y: 3.4, z: 1.4 }, cg);
      if (headA && fOp > 0.05) {
        var qn = Math.floor((t + i * 0.5) / 1.25);
        for (var bn = qn - 1; bn <= qn; bn++) {
          if (bn < 0) continue;
          V.IU({ Pt: t + i * 0.5, JJ: bn * 1.25, eM: 0.9, count: 3, seed: V.BU(seed + i + 1, 8800 + bn), emit: function (q, r, u, rng) {
            var dir2 = V.UU(yaw + dYaw * 0.6), off = (2.2 + q * 1.3 + rng()) * cg;
            particles.push({ pos: { x: headA.x + dir2.x * off, y: headA.y + dir2.y * off, z: headA.z + r * 5 * cg + q * 0.5 }, bt: (1.3 + u * 2 + q * 0.3) * cg, color: pal.xUa, opacity: (1 - u) * (0.85 - q * 0.18), shape: "circle", layer: "actor" });
          } });
        }
      }
      /* Launch / jump snow puffs */
      V.IU({ Pt: t, JJ: b.Oya ? 16.15 : 3.9, eM: 0.6, count: 6, seed: V.BU(seed, 1200 + i), emit: function (idx, age, u, rng) {
        var ang = rng() * Math.PI * 2;
        particles.push({ pos: { x: run.pos.x + Math.cos(ang) * (2 + age * 10) * cg, y: run.pos.y + Math.sin(ang) * (2 + age * 10) * cg, z: Math.max(0, (6 * age - 14 * age * age) * cg) }, bt: (idx % 2 === 0 ? 1.8 : 1.3) * cg, color: pal.fF, opacity: 1 - u, shape: "pixel", layer: "actor" });
      } });
    }

    /* Wind gust pixel streaks (14.8..21.2s) */
    if (t >= 14.8 && t < 21.2) {
      var nMax = Math.floor((Math.min(t, 20) - 15) / 0.32), nMin = Math.max(0, Math.floor((t - 15 - 1.15) / 0.32));
      for (var gn = nMin; gn <= nMax; gn++) {
        V.IU({ Pt: t, JJ: 15 + gn * 0.32, eM: 1.15, count: 2, seed: V.BU(seed, 3000 + gn), emit: function (idx, age, u, rng) {
          var sy = lerp(bounds.SP + 4, bounds.l2 - 4, rng());
          var sx = lerp(bounds.Szc - 20, bounds.myd + 20, rng()) + wDir * 70 * cg * age;
          if (sx >= 2 && sx <= bounds.width - 2) particles.push({ pos: { x: sx, y: sy / V.TV.Cu, z: (1 + idx) * cg }, bt: 1.2, color: pal.uNd, opacity: Math.sin(u * Math.PI) * 0.9, shape: "streak", Zsf: wDir * (7 + rng() * 6) * cg, atf: 0, layer: "actor" });
        } });
      }
    }
    /* Gentle winter snow flurries drifting with wind */
    var flRng = V.AU(V.BU(seed, 6061));
    for (var fli = 0; fli < 12; fli++) {
      var fx0 = flRng() * bounds.width, fy0 = flRng() * bounds.height;
      var fx = ((fx0 + wDir * (18 + fli % 4 * 5) * t) % bounds.width + bounds.width) % bounds.width;
      var fy = ((fy0 + (11 + fli % 3 * 4) * t) % (bounds.height + 40)) - 28;
      particles.push({ pos: { x: fx, y: Math.max(bounds.SP * 0.5, fy) / V.TV.Cu, z: Math.max(1, (28 - fy) * 0.45) }, bt: fli % 3 === 0 ? 1.8 : 1.1, color: pal.fF, opacity: 0.55, shape: "pixel", layer: "sky" });
    }

    V.drawFrame(ctx, { entities: entities, lines: lines, ribbons: ribbons, particles: particles }, w, h, dark, dpr || 2, opts2);
    /* Occasional soaring pixel bird pair & thin sky cloud wisps in -56px overhang */
    var thawFade = opts2 && opts2.thawP > 0.001 ? clamp(1 - opts2.thawP * 1.4, 0, 1) : 1;
    if (thawFade > 0.02) {
      ctx.save();
      ctx.globalAlpha = thawFade;
      ctx.fillStyle = dark ? "rgba(200,232,250,0.12)" : "rgba(255,255,255,0.42)";
      var cRng = V.AU(V.BU(seed, 515));
      for (var ci = 0; ci < 2; ci++) {
        var cw = 26 + Math.round(cRng() * 18);
        var cx = Math.round(((cRng() * w + wDir * (6 + ci * 3) * t) % (w + cw) + (w + cw)) % (w + cw) - cw);
        var cy = -44 + ci * 14;
        ctx.fillRect(cx, cy, cw, 3);
        ctx.fillRect(cx + 5, cy - 2, cw - 10, 2);
      }
      var bPhase = (t + 5) % 16;
      if (bPhase < 10) {
        var bRng = V.AU(V.BU(seed, 717));
        var bCount = bRng() < 0.45 ? 3 : 2;
        var bDir = -wDir, bStart = bDir > 0 ? -18 : w + 18;
        var bBaseY = -36 + Math.round(bRng() * 14);
        ctx.fillStyle = dark ? "rgba(218,240,255,0.72)" : "rgba(38,68,94,0.68)";
        for (var bi = 0; bi < bCount; bi++) {
          var bx = Math.round(bStart + bDir * ((bPhase / 10) * (w + 36) - bi * 14));
          var by = Math.round(bBaseY + bi * 6 + Math.sin(t * 2.2 + bi * 1.4) * 3);
          var flap = Math.sin(t * 9.5 + bi * 1.1) > 0 ? -1 : 1;
          ctx.fillRect(bx - 2, by + flap, 2, 1);
          ctx.fillRect(bx, by, 2, 1);
          ctx.fillRect(bx + 2, by + flap, 2, 1);
        }
      }
      ctx.restore();
    }
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    actorCount: function () { return disposed || !layout ? 0 : layout.h$c.length * 2; }
  };
}
