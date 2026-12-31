/* FrostRink Ice Fishing mini-scene (Canvas2D, zero Pixi).
 * Verbatim port of Google AI Studio's ice-fishing scene (WEe/XEe/YEe/ZEe/aFe/
 * bFe/cFe/dFe/eEe/fEe/jEe/nEe/sEe/ZHe) running on zuFrVoxel.drawFrame:
 *   - Walk-in pulling loaded gear sled (nEe) with tow rope (pHc)
 *   - Tent duffel drop -> elastic pop-up (eEe) -> lit warm glow (QEe flicker)
 *   - Chair unfold (jEe), lantern/bucket placement, spinning hand-auger (cFe chips)
 *   - Pixel-grid ice fishing hole (sHe) with water depths, ripples & fish shadow
 *   - Sitting angler with rod butt/tip, casting, bobber dips, 3 leaping trout/char
 *     with head tracking, celebration, pack-up (fEe deflate) & exit walk! */
function zuFrostRinkCreateFishingScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, nu = V.nu, pu = V.pu, cl = V.cloneModel;
  var lerp = V.lerp, clamp = V.clamp, WU = V.WU, XU = V.XU, YU = V.YU, VEe = V.VEe, ZU = V.ZU;
  /* W2 场景合同（IF-v1.1 §8）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * 掉落／咬钩事件有唯一 id（onEvent 可选只读回调）；render 纯读。 */
  var SCENE_ID = 13, SCENE_TAG = "fishing", CYCLE = 34;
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
  var w = 640, h = 104, t = 14.8, cycleIdx = 0;
  var customSeed = !!(opts && Number.isFinite(opts.seed));
  var layout = null;
  var disposed = false, eventSeq = 0, leapFired = [false, false, false];
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* Exact 20x20x20 octagonal pop-up fishing tent PHe */
  var PHe = [];
  for (var a = 0; a < 20; a++) {
    var bRows = [];
    for (var c = 0; c < 20; c++) {
      var d = "", e = Math.abs(c - 9.5);
      for (var f = 0; f < 20; f++) {
        var g = Math.abs(f - 9.5), ch = ".";
        if (a === 0) {
          if (pu(g, e, 9.5, 3)) ch = c > 9.5 && g <= 2.5 && c >= 15 ? (c === 19 ? "." : c >= 17 ? "G" : "Y") : pu(g, e, 6.5, 1.5) ? (g <= 3.5 && e <= 4.5 ? "Y" : "G") : pu(g, e, 8.5, 2.5) ? "S" : ((f + c) % 2 === 0 || (g >= 7.5 && e >= 7.5) ? "W" : "S");
        } else if (a === 1) {
          if (pu(g, e, 8.5, 2)) ch = c > 9.5 && g <= 2.5 && c >= 15 ? (c >= 17 ? "." : "Y") : pu(g, e, 6.5, 1.5) ? (g <= 3 && c >= 10 ? "Y" : "G") : (g >= 7.5 && e >= 6.5 || e >= 7.5 && g >= 6.5 ? "C" : "S");
        } else if (a <= 11) {
          var n = a >= 4 && a <= 9, q = n ? 8.5 : 7.5, r = n ? 2 : 1;
          if (pu(g, e, q, r)) {
            var u = g + e >= 2 * q - r - 0.5 && g >= q - 1.5 && e >= q - 1.5;
            var front = c > 9.5 && e >= q - 1, back = c < 9.5 && e >= q - 1, side = g >= q - 1;
            var H = a <= 7 ? 2.5 : a === 8 ? 1.5 : a === 9 ? 0.5 : -1;
            ch = pu(g, e, q - 2, Math.max(0, r - 1))
              ? (a <= 8 && c >= 11 && g <= 2.5 ? (a <= 6 && g <= 1.5 ? "Y" : "G") : a === 11 ? "D" : pu(g, e, q - 3, Math.max(0, r - 1)) ? (a === 2 ? "G" : ".") : "G")
              : c > 9.5 && H >= 0 && g <= H && e >= q - 1 ? "."
              : front && H >= 0 && g === H + 1 ? "C"
              : front && a <= 7 && g === H + 2 && e === q ? "D"
              : front && a === 10 && g <= 1.5 && e === q ? "C"
              : side && a >= 5 && a <= 8 && e <= 2.5 ? (a === 5 || a === 8 || e === 2.5 ? (a === 5 ? "S" : "C") : e <= 0.5 && a === 6 ? "Y" : "G")
              : back && a >= 5 && a <= 8 && g <= 2.5 ? (a === 5 || a === 8 || g === 2.5 ? (a === 5 ? "S" : "C") : g <= 0.5 && a === 6 ? "Y" : "G")
              : u ? "C" : a === 9 ? "C" : (a <= 3 || a === 11) ? "D" : (g === 4.5 && back) ? "D" : "R";
          }
        } else if (a <= 17) {
          var n2 = a - 12, q2 = 7.5 - n2, r2 = n2 <= 2 ? 1 : 0;
          if (pu(g, e, q2, r2)) {
            var rim = !pu(g, e, q2 - 1, Math.max(0, r2 - 0.5));
            ch = Math.abs(g - e) < 0.01 ? "C" : a === 12 && rim ? (g >= 5.5 && e >= 5.5 ? "W" : "S") : (a === 14 || a === 15) && rim && g > e && e <= 0.5 ? "S" : a === 13 && rim && e > g && g <= 1.5 && c < 9.5 ? "W" : e > g ? "R" : "D";
          }
        } else if (a === 18) { if (g <= 1.5 && e <= 1.5 && g + e <= 2) ch = "S"; }
        else { if (g <= 1.5 && e <= 1.5) ch = g <= 0.5 && e <= 0.5 ? "C" : "S"; }
        d += ch;
      }
      bRows.push(d);
    }
    PHe.push(bRows.join("\n"));
  }
  var TENT_LIT = { id: "pond_fishing_tent", Dd: { R: U.Qn, D: U.YB, C: U.Xe, S: U.ti, W: U.snow, G: U.xIb, Y: U.yIb }, gi: { W: "#d9dfe3", G: "#e89a3c", Y: "#ffd470" }, heb: ["G", "Y"], Le: PHe, ef: { x: 10, y: 10, z: 0 } };
  var TENT_UNLIT = V.cloneUnlit(TENT_LIT, "pond_fishing_tent_unlit", "Tent unlit", { G: U.ti, Y: U.Wj }, { G: U.IZ, Y: U.ti });

  var DUFFEL = { id: "pond_tent_bundle", Dd: { R: U.Qn, D: U.YB, C: U.Xe, S: U.ti }, Le: [mu(".........", "DRCRRRCRD", "DRCRRRCRD", "........."), mu("DRCRRRCRD", "DRCRRRCRD", "DRCRRRCRD", "DRCRRRCRD"), mu("DRCRRRCRD", "DRCRRRCRD", "DRCRRRCRD", "DRCRRRCRD"), mu(".........", "DRCRSRCRD", "DRCRSRCRD", ".........")], ef: { x: 4.5, y: 2, z: 0 } };
  var CHAIR = { id: "pond_folding_chair", Dd: { D: U.Wj, S: U.IZ, L: U.vI, G: U.ti, C: U.Xe }, gi: { L: "#a9b5be" }, Le: [mu("DD....DD", "DD....DD", "........", "........", "........", "........", "DD....DD", "DD....DD"), mu("........", "SS....SS", "SS....SS", "........", "........", "SS....SS", "SS....SS", "........"), mu("........", "........", "........", "LL....LL", "LL....LL", "........", "........", "........"), mu("........", "SS....SS", "SS....SS", "........", "........", "SS....SS", "SS....SS", "........"), mu(".SGGGGS.", "SGGGGGGS", "GGGGGGGG", "GGGGGGGG", "GGGGGGGG", "GGGGGGGG", "SGGGGGGS", ".CCCCCC."), mu("........", "SS....SS", "SS....SS", "........", "........", "........", "........", "........"), mu("........", "SGGGGGGS", "SGGGGGGS", "........", "........", "........", "........", "........"), mu("SGGGGGGS", "SGGGGGGS", "........", "........", "........", "........", "........", "........"), mu("SCCCCCCS", "SGGGGGGS", "........", "........", "........", "........", "........", "........"), mu("LGGGGGGL", ".GGGGGG.", "........", "........", "........", "........", "........", "........")], ef: { x: 4, y: 4, z: 0 } };
  var AUGER = { id: "pond_ice_auger", Dd: { B: U.ti, S: U.IZ, L: U.vI, H: U.YB, D: U.Wj }, gi: { L: "#a9b5be" }, Le: [mu("..LL.", ".LLL.", ".LSL.", ".LLL.", ".LL..")].concat(nu(mu(".....", "...BB", "BBSBB", "BB...", "....."), 2)).concat(nu(mu(".BB..", ".BB..", "..S..", "..BB.", "..BB."), 2)).concat(nu(mu(".....", "BB...", "BBSBB", "...BB", "....."), 2)).concat(nu(mu("..BB.", "..BB.", "..S..", ".BB..", ".BB.."), 2)).concat(nu(mu(".....", "...BL", "LBSBL", "LB...", "....."), 2)).concat([mu(".....", "..S..", ".BSB.", "..S..", "....."), mu(".....", "..B..", ".BBB.", "..B..", "....."), mu(".....", "..SS.", "..SSB", "..S..", "....."), mu(".....", "DHHHD", "DHHHD", ".....", ".....")]), ef: { x: 2.5, y: 2.5, z: 0 } };
  var LANTERN_LIT = { id: "pond_lantern", Dd: { B: U.p9b, K: U.dI, G: U.xIb, Y: U.yIb }, gi: { B: U.dI, K: U.WJ, G: "#e89a3c", Y: "#ffd470" }, heb: ["G", "Y"], Le: [mu("KBBK", "BBBB", "BBBB", "KBBK"), mu(".BB.", "BBBB", "BBBB", ".BB.")].concat(nu(mu(".GG.", "GYYG", "GYYG", ".GG."), 2)).concat([mu("KBBK", "BBBB", "BBBB", "KBBK"), mu("....", ".BB.", ".BB.", "....")]), ef: { x: 2, y: 2, z: 0 } };
  var LANTERN_UNLIT = V.cloneUnlit(LANTERN_LIT, "pond_lantern_unlit", "Lantern unlit", { G: U.vI, Y: U.IZ }, { G: "#a9b5be", Y: U.ti });
  var BUCKET = { id: "pond_tackle_bucket", Dd: { S: U.IZ, L: U.vI, D: U.ti, R: U.T3, M: U.dI, W: U.fR }, gi: { L: "#a9b5be", M: U.dI }, Le: [mu("......", ".SSSS.", ".SSSS.", ".SSSS.", ".SSSS.", "......"), mu("......", ".LLLL.", ".LSSL.", ".LSSL.", ".LLLL.", "......"), mu(".SSSS.", "SSSSSS", "SSDDSS", "SSDDSS", "SSSSSS", ".SSSS."), mu(".SSSS.", "SDDDDS", "SDRDDS", "SDDMDS", "SDDDDS", ".SSSS."), mu(".LLLL.", "LDDDDL", "LDRDDL", "LDDMDL", "LDDDDL", ".LLLL."), mu("......", "......", "S.WW.S", "SSWWSS", "......", "......")], ef: { x: 3, y: 3, z: 0 } };
  var SLED = { id: "pond_gear_sled", Dd: { S: U.IZ, W: U.fR, K: U.dI, D: U.YB }, Le: [mu(".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", ".SS..SS.", "..SSSS..", "........"), mu("DWWWWWWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWKWWKWD", "DWWWWWWD", ".DWWWWD.", "..WWWW.."), mu("DD....DD", "D......D", "D......D", "D......D", "D......D", "D......D", "D......D", "D......D", "D......D", "D......D", "DD....DD", ".DD..DD.", "..WWWW.."), mu("........", "........", "........", "........", "........", "........", "........", "........", "........", "........", "........", "..KKKK..", "..WWWW..")], ef: { x: 4, y: 6.5, z: 0 } };

  var ROD_BUTT = { id: "pond_rod_butt", Dd: { K: U.dI, G: U.p9b, W: U.fR, S: U.ti }, Le: [mu("...", "...", ".GG", ".GG", "...", "..."), mu(".KK", ".KK", ".KK", ".SS", ".WW", ".WW"), mu(".KK", ".KK", ".K.", ".S.", ".W.", ".W.")], ef: { x: 1.5, y: 0.8, z: 1.2 } };
  var ROD_TIP = { id: "pond_rod_tip", Dd: { W: U.fR, L: U.vI, R: U.T3 }, gi: { L: "#a9b5be" }, Le: [mu("WW", "WW", "LL", "WW", "RR", "RR"), mu("WW", "WW", "WW", "..", "..", "..")], ef: { x: 1, y: 0, z: 0.5 } };
  var BOBBER = { id: "pond_bobber", aK: 1, Dd: { C: U.Xe, R: U.T3 }, Le: [mu(".C.", "CCC", ".C."), mu("RRR", "RRR", "RRR"), mu(".R.", "RRR", ".R.")], ef: { x: 1.5, y: 1.5, z: 1 }, reflect: false, castShadow: false };
  var QHe = { x: 0, y: 5.8, z: 0.2 };
  var TROUT_B = { id: "pond_trout_body", Dd: { B: U.Xgc, D: U.ti, S: U.qfb, C: U.Xe, P: U.YGb, F: U.SXa, E: U.eye }, gi: { S: "#b4bdc0", C: "#e0d6c4" }, Le: [mu("....", ".CC.", ".CC.", "FCCF", ".CC.", ".CC.", "...."), mu(".SS.", ".SS.", "SSSS", "SSSS", "SSSS", ".SS.", ".SS."), mu(".PP.", ".PP.", "PSSP", "PSSP", "ESSE", ".SS.", ".SS."), mu(".BB.", ".DB.", "BBDB", "BDBB", "BBBB", ".BB.", "...."), mu("....", ".FF.", ".FF.", ".BF.", ".BB.", "....", "....")], ef: { x: 2, y: 3, z: 2.5 } };
  var TROUT_T = { id: "pond_trout_tail", Dd: { B: U.Xgc, S: U.qfb, P: U.YGb, F: U.SXa }, gi: { S: "#b4bdc0" }, Le: [mu("FF", "FF", "..", ".."), mu("FF", "FF", "FF", "SS"), mu("..", "FF", "BB", "PP"), mu("FF", "FF", "FF", "BB"), mu("FF", "FF", "..", "..")], ef: { x: 1, y: 4, z: 2.5 } };
  var CHAR_B = cl(TROUT_B, "pond_arctic_char_body", "Char body", { B: U.teal, D: U.ti, S: U.qfb, C: U.uZ, P: U.SXa, F: U.uZ }, { S: "#b4bdc0" });
  var CHAR_T = cl(TROUT_T, "pond_arctic_char_tail", "Char tail", { B: U.teal, S: U.qfb, P: U.SXa, F: U.uZ }, { S: "#b4bdc0" });
  var GOLD_B = cl(TROUT_B, "pond_golden_fish_body", "Golden fish body", { B: "#f0b05a", D: "#bf8d32", S: "#ffe2a6", C: "#fff6d8", P: "#d2703b", F: "#ffd470" }, { S: "#ffe2a6", C: "#fff6d8" });
  var GOLD_T = cl(TROUT_T, "pond_golden_fish_tail", "Golden fish tail", { B: "#f0b05a", S: "#ffe2a6", P: "#d2703b", F: "#ffd470" }, { S: "#ffe2a6" });
  var BOOT_B = { id: "pond_old_boot", Dd: { D: U.WJ, L: U.dI, S: U.Wj }, Le: [mu("SSSS", "SSSS", "SSSS", "SSSS", "SSSS"), mu("DDDD", "DDLD", "DDDD", "DDDD", "...."), mu("DDDD", "DDDD", "....", "....", "...."), mu("DDDD", "DDDD", "....", "....", "...."), mu("LLLL", "LLLL", "....", "....", "....")], ef: { x: 2, y: 2.5, z: 2.5 } };

  var LEG = { id: "pond_angler_leg", Dd: { D: U.Wj, B: U.WJ, C: U.Xe, N: U.Wj }, Le: [mu("DDD", "DDD", "DDD", "DDD"), mu("BBB", "BBB", "BCB", "BBB"), mu("CCC", "CCC", "CCC", "..."), mu("NNN", "NNN", "NNN", "...")], ef: { x: 1.5, y: 1.5, z: 4 } };
  var THIGH = { id: "pond_angler_thigh", Dd: { N: U.Wj }, Le: nu(mu("NNN", "NNN", "NNN", "NNN"), 2), ef: { x: 1.5, y: 0.5, z: 1 } };
  var TORSO = { id: "pond_angler_torso", Dd: { M: U.dI, G: U.bD, C: U.Xe, K: U.WJ }, gi: { M: U.dI }, Le: [mu(".CCCCCC.", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", "CCCCCCCC", ".CCCCCC."), mu(".MMMMMM.", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", ".MMCCMM."), mu(".MMMMMM.", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", ".KKCCKK."), mu(".GGGGGG.", "GMMMMMMG", "GMMMMMMG", "GMMMMMMG", "GMMMMMMG", ".GGKKGG."), mu(".MMMMMM.", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", "MMMMMMMM", ".MMCCMM."), mu("..CCCC..", ".CMMMMC.", ".MMMMMM.", ".MMMMMM.", ".MMMMMM.", "..MCCM..")], ef: { x: 4, y: 3, z: 0 } };
  var HOOD = { id: "pond_angler_hood", Dd: { M: U.dI, C: U.Xe }, gi: { M: U.dI }, Le: [mu(".MMMM.", "MMMMMM", "CMMMMC"), mu(".MMMM.", "CMMMMC", "CCCCCC"), mu("..CC..", ".CCCC.", "CCCCCC")], ef: { x: 3, y: 2.5, z: 0 } };
  var SCARF = { id: "pond_angler_scarf", Dd: { R: U.Qn, C: U.bD }, gi: { R: "#d3c8b3" }, Le: [mu("..RRRR..", ".RCRRCR.", ".RRRRRR.", ".CRRRRC.", ".RRRRRR.", "..RRCC..")], ef: { x: 4, y: 3, z: 0 } };
  var HEAD = { id: "pond_angler_head", Dd: { S: U.vDc, H: U.JIb, E: U.eye, R: U.tfa }, Le: [mu("..HH..", ".HSSH.", ".SSSS.", ".SSSS.", ".SSSS.", "..SS.."), mu(".HHHH.", "HHSSHH", "HSSSSH", "SSSSSS", "RSSSSR", ".SSSS."), mu(".HHHH.", "HHHHHH", "HSSSSH", "SSSSSS", "SSSSSS", ".ESSE."), mu(".HHHH.", "HHHHHH", "HHSSHH", "HSSSSH", "SSSSSS", ".SSSS."), mu(".HHHH.", "HHHHHH", "HHHHHH", "HSSSSH", "HSSSSH", ".SSSS.")], ef: { x: 3, y: 3, z: 0 } };
  var BEANIE = { id: "pond_beanie_teal", Dd: { B: U.uZ, C: U.Xe, W: U.snow }, gi: { W: "#d9dfe3" }, Le: [mu(".CWCW.", "CCCCCC", "WCCCCW", "CCCCCC", "WCCCCW", ".CWCW."), mu(".BBBB.", "BBBBBB", "BBBBBB", "BBBBBB", "BBBBBB", ".BBBB."), mu("..BB..", ".BBBB.", ".BBBB.", ".BBBB.", ".BBBB.", "..BB.."), mu("......", "......", "..CC..", "..CC..", "......", "......")], ef: { x: 3, y: 3, z: 0 } };
  var ARM = { id: "pond_angler_arm", Dd: { T: U.Wj, C: U.Xe, M: U.dI, G: U.bD }, gi: { M: U.dI }, Le: [mu("TTT", "TTT", "TTT"), mu("CCC", "CCC", "CCC"), mu("MMM", "MMM", "MMM"), mu("GGG", "GMG", "GGG"), mu("MMM", "MMM", "MMM")], ef: { x: 1.5, y: 1.5, z: 4.5 } };
  var PACK = { id: "pond_angler_backpack", Dd: { S: U.ti, B: U.WJ, K: U.dI, G: U.p9b, C: U.Xe }, Le: [mu(".BBBB.", "BBBBBB", "BBBBBB"), mu(".KSSK.", "SSSSSS", "SSSSSS"), mu(".GSSG.", "SSSSSS", "SSSSSS"), mu(".KSSK.", "KSSSSK", "SSSSSS"), mu(".KKKK.", "KKKKKK", "KKKKKK"), mu(".CKKC.", "CCKKCC", ".CCCC.")], ef: { x: 3, y: 3, z: 0 } };

  var RIPPLES_EV = [{ t: 12.6, s: 0.9 }, { t: 14.4, s: 0.8 }, { t: 15.6, s: 0.32 }, { t: 17.2, s: 0.3 }, { t: 18.55, s: 0.55 }, { t: 18.9, s: 0.75 }, { t: 19.23, s: 1 }, { t: 20.5, s: 1 }, { t: 20.83, s: 1 }, { t: 22, s: 1 }, { t: 22.32, s: 0.55 }, { t: 23.1, s: 0.65 }, { t: 25.8, s: 0.38 }];
  var BASE_LEAPS = [{ species: "trout", start: 19.2, end: 20.5, S1: 34, G9a: 1, l6b: 5.5, G9b: 22 }, { species: "char", start: 20.8, end: 22, S1: 36, G9a: -1, l6b: 5.5, G9b: 18 }, { species: "trout", start: 22.3, end: 23.1, S1: 12, G9a: 1, l6b: 2.6, G9b: 6 }];
  function rollLeaps(cy) {
    var leapRng = frRng(frHash3(seed, 4242 + cy * 97, 0));
    return BASE_LEAPS.map(function (ev, idx) {
      if (!customSeed && cy === 0) return ev;
      var r = leapRng();
      if (idx === 1 && r < 0.3) return Object.assign({}, ev, { species: "gold", S1: 38 });
      if (idx === 2 && r < 0.38) return Object.assign({}, ev, { species: "boot", S1: 22 });
      return ev;
    });
  }
  var LEAPS = rollLeaps(0);
  var lastRadius;

  function buildLayout(nextW, nextH, borderRadius) {
    var bounds = V.REe(nextW, nextH, borderRadius, 56), cg = bounds.Cg, f = V.TV.Cu, lQ = V.TV.lQ, n = 1.3 * V.TV.G$ * cg;
    var s = -1; /* Camp on right facing left, matching AI Studio composition */
    var r = clamp((bounds.height - 70) / 60, 0.8, 1), u = 10 * n * r, sledLen = 13 * n, A = 7 * cg + 3 * n, C = A + sledLen * 0.5;
    var H = Math.max(44, bounds.borderRadius + 22), K = bounds.width < 340 ? 72 : 108;
    var M = Math.min(bounds.myd, bounds.width - 20);
    var Q = Math.max(bounds.Szc + u + 30 * cg, Math.min(M - sledLen - A - 14 * cg - u, bounds.width - H - u, bounds.width - K - u));
    var eRad = 7.5 * cg, R = bounds.uTb, T = bounds.xxc, tw = bounds.Tqa.right + 4, ta = bounds.Tqa.bottom;
    var W = Math.min(T + 2, Q - u < tw ? Math.max(R + u * lQ * 0.35, ta + 2 + 23 * cg * r) : R + u * lQ * 0.35);
    var X = Math.max(W, R + u * lQ * 0.6), gDa = 0, H2 = { x: 0, y: 1 }, chairPos = { x: 0, y: 0 }, holePos = { x: 0, y: 0 };
    for (var aa = 0; aa < 9; aa++) {
      var off = aa * 0.45;
      gDa = -s * clamp(V.TV.xud + aa * 0.1, 0, 1.25);
      H2 = V.UU(gDa);
      chairPos = WU({ x: Q, y: X / f }, XU(H2.x + s * (0.3 + off), H2.y), u + 19 * cg);
      holePos = WU(chairPos, XU(H2.x + s * (0.9 + off), H2.y), 22 * cg);
      var ba = (holePos.y + eRad) * f - (T + 3 + (holePos.x - eRad > 96 && holePos.x + eRad < bounds.width * 0.5 ? 9 : 0));
      if (ba <= 0) break;
      X = Math.max(W, X - ba * 0.6);
    }
    var Z5a = { x: Q, y: X / f };
    var g4 = { x: Q - s * (u + 9 * cg), y: clamp(Math.max(X + u * lQ * 0.85 + 5, 44), R + 4, Math.max(R + 4, T)) / f };
    var ex = bounds.width + 14, entry = { x: ex, y: g4.y }, exit = { x: ex, y: g4.y + 3 * cg / f };
    var fJc = XU(g4.x - entry.x, g4.y - entry.y), jEd = WU(g4, fJc, -C), Neb = XU(exit.x - jEd.x, exit.y - jEd.y);
    var GWe = WU(jEd, Neb, C), nRe = WU(jEd, { x: 0, y: 1 }, 8 * n), Gdb = WU(Z5a, H2, u + 5 * cg);
    var ha = { x: H2.y, y: -H2.x }; if (ha.x * s > 0) ha = { x: -ha.x, y: -ha.y };
    var bucket = WU(WU(Z5a, H2, u + 2 * cg), ha, -7 * cg), gMa = WU(WU(Z5a, H2, u + 4.5 * cg), ha, -12.5 * cg);
    var I$b = YU(chairPos, holePos), bbb = WU(chairPos, XU(chairPos.x - g4.x, chairPos.y - g4.y), -6 * n);
    var out = XU(holePos.x - chairPos.x, holePos.y - chairPos.y), wa = { x: -out.y, y: out.x }; if (wa.y > 0) wa = { x: -wa.x, y: -wa.y };
    if (holePos.x < tw && (holePos.y + wa.y * (eRad + 6 * n + 5 * cg)) * f - 6 < ta) wa = { x: -wa.x, y: -wa.y };
    var Udb = WU(holePos, wa, eRad + 6 * n), o8b = WU(WU(Udb, out, -9 * cg), wa, 2 * cg);
    var p8b = WU(o8b, XU(chairPos.x - o8b.x, chairPos.y - o8b.y), 4 * n), rab = WU(Z5a, { x: -s, y: 0.35 }, 5 * n);
    var g = {
      bounds: bounds, hSa: cg, Lo: n, s: s, entry: entry, exit: exit, fJc: fJc, Neb: Neb,
      Z5a: Z5a, fub: r, gDa: gDa, X5c: H2, eub: u, g4: g4, Gdb: Gdb, jEd: jEd, lEd: V.TU(fJc.x, fJc.y), kEd: C,
      GWe: GWe, nRe: nRe, abb: chairPos, I$b: I$b, bbb: bbb, j0: holePos, bkc: eRad, Udb: Udb, o8b: o8b, p8b: p8b,
      gMa: gMa, bucket: bucket, rab: rab, Bua: { x: -out.y * s, y: out.x * s }, out: out, Udd: holePos.y * f, Tdd: eRad * f
    };
    return g;
  }

  function YEe(g) {
    var b = YU(g.g4, g.Z5a), c = YU(g.g4, g.jEd), d = YU(g.Gdb, VEe(g.gMa, g.bucket, 0.5)), e = YU(g.bbb, g.abb);
    var f = YU(g.Udb, g.j0), gp = YU(g.p8b, g.o8b), h2 = V.TU(g.Neb.x, g.Neb.y), n = V.EU(YU(g.rab, g.j0), 0, 0.5);
    return [
      { t: 0, p: g.entry, face: V.TU(g.fJc.x, g.fJc.y) }, { t: 3.35, p: g.g4, face: b }, { t: 5.8, p: g.g4, face: b },
      { t: 5.95, p: g.g4, face: c }, { t: 6.3, p: g.g4, face: c }, { t: 6.95, p: g.Gdb, face: d }, { t: 7.3, p: g.Gdb, face: d },
      { t: 7.85, p: g.g4, face: c }, { t: 8.1, p: g.g4, face: c }, { t: 8.75, p: g.bbb, face: e }, { t: 9.25, p: g.bbb, face: e },
      { t: 9.6, p: g.Udb, face: f }, { t: 12.95, p: g.Udb, face: f }, { t: 13.2, p: g.Udb, face: YU(g.Udb, g.o8b) },
      { t: 13.65, p: g.abb, face: g.I$b }, { t: 27.2, p: g.abb, face: g.I$b }, { t: 27.45, p: g.p8b, face: gp },
      { t: 27.6, p: g.p8b, face: gp }, { t: 27.8, p: g.bbb, face: e }, { t: 28.1, p: g.bbb, face: e },
      { t: 28.6, p: g.g4, face: c }, { t: 28.8, p: g.g4, face: c }, { t: 29.25, p: g.Gdb, face: d }, { t: 29.5, p: g.Gdb, face: d },
      { t: 29.95, p: g.g4, face: c }, { t: 30.12, p: g.g4, face: c }, { t: 30.38, p: g.rab, face: YU(g.rab, g.Z5a) },
      { t: 30.55, p: g.rab, face: n }, { t: 31, p: g.rab, face: n }, { t: 31.45, p: g.nRe, face: h2 }, { t: 31.85, p: g.GWe, face: h2 }, { t: 34, p: g.exit, face: h2 }
    ];
  }
  function XEe(keys, ts) {
    var dAcc = 0, d0 = keys[0];
    if (ts <= d0.t) return { pos: d0.p, sd: d0.face, Pn: false, speed: 0, bz: 0 };
    for (var i = 0; i < keys.length - 1; i++) {
      var a = keys[i], b = keys[i + 1], len = Math.hypot(b.p.x - a.p.x, b.p.y - a.p.y);
      if (ts < b.t) {
        var dt = Math.max(0.001, b.t - a.t), u = clamp((ts - a.t) / dt, 0, 1);
        var k = i === 0 ? 1 - Math.pow(1 - u, 1.8) : lerp(u, u * u * (3 - 2 * u), 0.55);
        if (len < 0.4) return { pos: VEe(a.p, b.p, k), sd: V.EU(a.face, b.face, u), Pn: false, speed: 0, bz: dAcc };
        var sd = V.EU(V.EU(a.face, V.TU(b.p.x - a.p.x, b.p.y - a.p.y), V.smooth(0, 0.22, u)), b.face, V.smooth(0.8, 1, u));
        return { pos: VEe(a.p, b.p, k), sd: sd, Pn: true, speed: (len / dt) * (0.45 + 0.55 * 6 * u * (1 - u)), bz: dAcc + len * k };
      }
      dAcc += len;
    }
    var dl = keys[keys.length - 1];
    return { pos: dl.p, sd: dl.face, Pn: false, speed: 0, bz: dAcc };
  }
  function eEe(a) {
    a = clamp(a, 0, 1);
    if (a < 0.32) { var u = V.easeOut(a / 0.32); return { x: lerp(0.45, 0.88, u), y: lerp(0.45, 0.88, u), z: lerp(0.18, 0.28, u) }; }
    if (a < 0.64) { var u2 = V.easeOut((a - 0.32) / 0.32); return { x: lerp(0.88, 1.12, u2), y: lerp(0.88, 1.12, u2), z: lerp(0.28, 0.88, u2) }; }
    if (a < 0.84) { var u3 = V.wDe((a - 0.64) / 0.2); return { x: lerp(1.12, 0.96, u3), y: lerp(1.12, 0.96, u3), z: lerp(0.88, 1.06, u3) }; }
    var u4 = V.easeOut((a - 0.84) / 0.16); return { x: lerp(0.96, 1, u4), y: lerp(0.96, 1, u4), z: lerp(1.06, 1, u4) };
  }
  function fEe(a) {
    a = clamp(a, 0, 1);
    if (a < 0.28) { var u = V.wDe(a / 0.28); return { x: lerp(1, 1.09, u), y: lerp(1, 1.09, u), z: lerp(1, 0.68, u) }; }
    if (a < 0.72) { var u2 = V.easeInOut((a - 0.28) / 0.44); return { x: lerp(1.09, 0.62, u2), y: lerp(1.09, 0.62, u2), z: lerp(0.68, 0.24, u2) }; }
    var u3 = V.easeOut((a - 0.72) / 0.28); return { x: lerp(0.62, 0.45, u3), y: lerp(0.62, 0.36, u3), z: lerp(0.24, 0.18, u3) };
  }
  function bFe(g, ev, ts) {
    if (ts < ev.start - 0.06 || ts > ev.end + 0.12) return null;
    var u = clamp((ts - ev.start) / (ev.end - ev.start), 0, 1), cg = g.hSa;
    var bx = g.Bua.x * ev.G9a, by = g.Bua.y * ev.G9a, l = ev.l6b * cg, o = ev.G9b * cg;
    var sq = Math.sin(Math.PI * u), dq = Math.PI * Math.cos(Math.PI * u) * o;
    return {
      x: g.j0.x + bx * (-l + 2 * l * u) + g.out.x * o * sq, y: g.j0.y + by * (-l + 2 * l * u) + g.out.y * o * sq,
      z: (-5 + (ev.S1 + 5) * 4 * u * (1 - u)) * cg - (ts < ev.start ? (ev.start - ts) / 0.06 : 0) * 2 * cg - (ts > ev.end ? (ts - ev.end) / 0.12 : 0) * 4 * cg,
      sd: V.TU(bx * 2 * l + g.out.x * dq, by * 2 * l + g.out.y * dq), pitch: lerp(-Math.PI * 0.46, Math.PI * 0.46, V.wDe(u)), ig: sq * 0.42 * ev.G9a, u: u
    };
  }
  function dFe(g, b, run, headLook) {
    var e = run.Pn, ang = (run.bz / Math.max(1, 5.6 * g.Lo)) * Math.PI, f = e ? 0.55 : 0, s = Math.sin(ang), g2 = s * f, h2 = -s * f;
    var base = { mQa: b < 3.55 || b > 30.45, pm: g2, qm: h2, ik: s * 0.07, ih: e ? 0.1 : 0, bj: e ? -g2 * 0.7 : 0, cj: e ? -h2 * 0.7 : 0 };
    var out = { pose: base, Fla: e ? Math.abs(Math.cos(ang)) * 1.5 : 0, u$b: "none", s$b: false, t$b: false, r$b: false, pHc: false };
    if (b < 3.6) return Object.assign({}, out, { pose: Object.assign({}, base, { mQa: true, v$b: true, bj: -1.12, nj: -0.22, cj: -1.12, Cj: 0.22, ih: e ? 0.14 : 0.04, Ij: e ? Math.sin(b * 1.7) * 0.12 : 0 }), pHc: true });
    if (b < 4) { var p = Math.sin(((b - 3.6) / 0.4) * Math.PI); return Object.assign({}, out, { pose: Object.assign({}, base, { mQa: true, ih: 0.25 - p * 0.35, bj: -1 - p * 1.1, nj: -0.15, cj: -1 - p * 1.1, Cj: 0.15, gj: -0.12 * p }) }); }
    if (b < 4.6) { var p2 = Math.max(0, Math.sin(((b - 4) / 0.6) * Math.PI * 4)); return Object.assign({}, out, { pose: Object.assign({}, base, { mQa: true, gwa: -0.7, ih: 0.38 - p2 * 0.3, bj: -1.35 + p2 * 0.5, cj: -1.35 + p2 * 0.5, nj: -0.12, Cj: 0.12, pm: -0.32, qm: 0.24, gj: 0.2 }) }); }
    if (b < 5.8) { var u = (b - 4.6) / 1.2, d = ZU(u, 0.05, 0.75, 0.12); return Object.assign({}, out, { pose: Object.assign({}, base, { mQa: true, ih: -0.12 * d, gj: -0.2 * d, nj: 0.2 + d * 1.9, bj: -0.3 * d, Cj: -0.2 - d * 1.9, cj: -0.3 * d }), Fla: Math.max(0, Math.sin(clamp((u - 0.1) / 0.32, 0, 1) * Math.PI)) * 2 }); }
    if (b < 7.25) { var d2 = ZU(b, 5.95, 6.25, 0.12) + ZU(b, 6.95, 7.25, 0.1), hld = b >= 6.05 && b < 7.1; return Object.assign({}, out, { pose: Object.assign({}, base, { ih: (e ? 0.1 : 0) + d2 * 0.42, gwa: -d2 * 0.6, bj: hld ? -1.05 : -0.9 * d2, cj: hld ? -1.05 : -0.9 * d2, nj: hld ? 0.12 : 0.1, Cj: hld ? -0.12 : -0.1 }), u$b: hld ? "unlit" : "none", s$b: hld }); }
    if (b < 9.65) { var hc = b >= 7.95 && b < 8.8, ha = b >= 7.95 && b < 9.65, d3 = ZU(b, 7.85, 8.1, 0.1) + ZU(b, 8.7, 9.15, 0.1); return Object.assign({}, out, { pose: Object.assign({}, base, { ih: (e ? 0.1 : 0) + d3 * 0.45, gwa: -d3 * 0.65, bj: hc ? -1.2 : -d3, nj: hc ? -0.3 : 0.12, cj: ha ? -0.95 : -0.9 * d3, Cj: ha ? 0.05 : -0.1 }), t$b: hc, r$b: ha }); }
    if (b < 13.2) { var dr = b >= 9.9 && b < 12.7, ph = b * Math.PI * 2 * 2.2, g3 = dr ? 1 : ZU(b, 9.65, 12.95, 0.15), lift = V.smooth(12.7, 12.95, b); return Object.assign({}, out, { pose: Object.assign({}, base, { gwa: -0.5 * g3 + Math.sin(ph * 2) * 0.12 * (dr ? 1 : 0) + lift * 0.3, ih: 0.3 * g3 + (dr ? Math.sin(ph * 2) * 0.05 : 0) - lift * 0.12, ik: dr ? Math.sin(ph) * 0.07 : 0, gj: 0.26 * g3, pm: -0.22 * g3, qm: 0.22 * g3, bj: -1.48 * g3 + (dr ? Math.sin(ph) * 0.2 : 0) - lift * 0.3, nj: -0.18 + (dr ? Math.cos(ph) * 0.2 : 0), cj: -1.48 * g3 - (dr ? Math.sin(ph) * 0.2 : 0) - lift * 0.3, Cj: 0.18 - (dr ? Math.cos(ph) * 0.2 : 0) }) }); }
    if (b < 13.7) return out;
    if (b < 27.2) {
      var sit = V.smooth(13.7, 14.1, b) * (1 - V.smooth(26.8, 27.2, b)), hasRod = b >= 13.9 && b < 27;
      var ih = 0.06, gj = 0.16, Ij = 0, fjf = -0.34, ejf = 0.08, cj = -1.18, bj = -0.95, nj = -0.22, Fla = 0;
      if (b < 14.65) { var u2 = clamp((b - 13.9) / 0.75, 0, 1), q1 = Math.sin(clamp(u2 / 0.55, 0, 1) * Math.PI * 0.5), C1 = V.smooth(0.45, 0.75, u2); fjf = lerp(-0.34 - q1 * 0.75, -0.34, C1); cj = lerp(-1.18 - q1 * 0.5, -1.18, C1); ejf = 0.08 + Math.sin(C1 * Math.PI) * 0.35; }
      var jig = Math.sin(b * 2.6) * 0.07 + Math.sin(b * 0.9) * 0.03;
      if (b >= 14.65 && b < 18.5) { fjf = -0.34 - jig; ejf = 0.09 + Math.max(0, jig) * 0.6; cj = -1.18 - jig * 0.8; Ij = Math.sin(b * 0.55) * 0.35; gj = 0.16 + Math.sin(b * 0.8) * 0.05; }
      if (b >= 18.5 && b < 19.15) { var q2 = ZU(b, 18.55, 18.8, 0.08), r2 = ZU(b, 18.9, 19.2, 0.08), C2 = V.smooth(19.08, 19.2, b); ih = 0.2; gj = 0.3; fjf = -0.3 + q2 * 0.08 + r2 * 0.14 + C2 * 0.1; ejf = 0.12 + q2 * 0.28 + r2 * 0.42 + C2 * 0.5; cj = -1.1; }
      if (b >= 19.15 && b < 23.5) {
        var lk = ZU(b, 19.15, 21, 0.18), cel = ZU(b, 20.55, 21.35, 0.12), ch2 = Math.max(0, Math.sin((b - 20.55) * Math.PI * 4.5)), sh = Math.sin(b * 38) * 0.05 * lk;
        ih = lerp(0.04, -0.3, lk) + sh * 0.5; gj = lerp(0.1, -0.24, lk) - cel * 0.1; fjf = lerp(-0.42, -0.95, lk) - cel * 0.1;
        ejf = lerp(0.12, 0.82, lk) + sh + cel * 0.2; cj = lerp(-1.15, -1.9, lk); bj = lerp(-0.95, -1.6, lk) * (1 - cel) - cel * 0.25;
        nj = lerp(-0.22, -0.26, lk) * (1 - cel) + cel * (2.3 + ch2 * 0.4); Ij = headLook;
        Fla = cel * ch2 * 0.9 + ZU(b, 22.3, 23.1, 0.1) * Math.max(0, Math.sin((b - 22.3) * 8)) * 0.5;
      }
      if (b >= 23.5) {
        var u3 = ZU(b, 24.45, 25.15, 0.18), d4 = ZU(b, 25.75, 26.8, 0.1), rn = (b - 25.8) * Math.PI * 2 * 3;
        gj = 0.1 + ZU(b, 23.6, 24.45, 0.1) * Math.sin((b - 23.6) * Math.PI * 4.6) * 0.22 - u3 * 0.18;
        Ij = Math.sin(b * 0.6) * 0.18 * (1 - d4); fjf = -0.34 - u3 * 0.62 - d4 * 0.18; ejf = 0.1 + u3 * 0.12;
        cj = -1.18 - u3 * 0.55 - d4 * 0.1; bj = lerp(-0.95, -1.35 + Math.sin(rn) * 0.28, d4); nj = lerp(-0.22, -0.42 + Math.cos(rn) * 0.22, d4); ih = 0.04 + d4 * 0.08;
      }
      return Object.assign({}, out, { pose: { kqf: sit, ih: ih, gj: gj, Ij: Ij, HWe: hasRod, fjf: fjf, ejf: ejf, cj: hasRod ? cj : -0.2, Cj: 0.22, a8b: hasRod ? 0.22 : 0, bj: bj, nj: nj }, Fla: Fla });
    }
    if (b < 30.55) {
      var hc2 = b >= 27.6 && b < 28.75, ha2 = b >= 28.1 && b < 28.75, pl = b >= 29.5 && b < 30.1;
      var w2 = Math.min(1, ZU(b, 27.42, 27.68, 0.08) + ZU(b, 27.75, 28.1, 0.08) + ZU(b, 28.62, 28.85, 0.08) + ZU(b, 29.25, 29.55, 0.08) + ZU(b, 29.95, 30.15, 0.06) + ZU(b, 30.33, 30.55, 0.06));
      return Object.assign({}, out, { pose: Object.assign({}, base, { mQa: true, v$b: b >= 30.45, ih: (e ? 0.1 : 0) + w2 * 0.45, gwa: -w2 * 0.62, bj: ha2 || pl ? -1.15 : -0.95 * w2, nj: ha2 ? -0.3 : 0.1, cj: hc2 || pl ? -1 : -0.95 * w2, Cj: -0.1 }), r$b: hc2, t$b: ha2, u$b: pl ? "unlit" : "none", s$b: pl });
    }
    var wv = ZU(b, 30.55, 31, 0.1);
    return Object.assign({}, out, { pose: Object.assign({}, base, { mQa: true, v$b: true, bj: -1.12, nj: -0.22, cj: lerp(-1.12, -0.35, wv), Cj: lerp(0.22, -2.35 + Math.sin((b - 30.55) * Math.PI * 7) * 0.35, wv), gj: -0.08 * wv, ih: e ? 0.14 : 0.02 }), pHc: b >= 31.85 });
  }
  function makeAnglerRig(a) {
    var c = clamp(a.kqf || 0, 0, 1), gwa = a.gwa || 0, d = lerp(4 + gwa, 4.9, c), e = lerp(0, -0.3, c);
    var cj = a.cj || 0, Cj = a.Cj !== undefined ? a.Cj : -0.14, a8b = a.a8b || 0, rod = [];
    if (a.HWe) rod.push({ id: "rod_butt", model: ROD_BUTT, offset: { x: 0, y: 0.3, z: -4.1 }, sd: -a8b * 0.65, pitch: (a.fjf !== undefined ? a.fjf : -0.32) - cj, ig: -Cj * 0.7, Bh: 0.8, children: [{ id: "rod_tip", model: ROD_TIP, offset: { x: 0, y: 5, z: 0.2 }, pitch: a.ejf !== undefined ? a.ejf : 0.08, scale: { x: 0.72, y: 1, z: 0.72 }, Bh: 0.9 }] });
    var tc = [
      { id: "hood", model: HOOD, offset: { x: 0, y: -2.4, z: 4.1 }, Bh: -0.4 },
      { id: "scarf", model: SCARF, offset: { x: 0, y: 0, z: 5.3 }, Bh: 0.2 },
      { id: "head", model: HEAD, offset: { x: 0, y: 0.1, z: 6 }, sd: a.Ij || 0, pitch: a.gj || 0, Bh: 0.4, children: [{ id: "beanie", model: BEANIE, offset: { x: 0, y: 0, z: 4 }, scale: { x: 1.08, y: 1.08, z: 1 }, Bh: 0.6 }] },
      { id: "arm_l", model: ARM, offset: { x: -4.5, y: 0, z: 4.8 }, pitch: a.bj || 0, ig: a.nj !== undefined ? a.nj : 0.14, Bh: 0.1 },
      Object.assign({ id: "arm_r", model: ARM, offset: { x: 4.5, y: 0, z: 4.8 }, sd: a8b, pitch: cj, ig: Cj, Bh: 0.1 }, rod.length ? { children: rod } : {})
    ];
    if (a.mQa) tc.push({ id: "backpack", model: PACK, offset: { x: 0, y: -2.8, z: 0.4 }, Bh: -0.6 });
    if (a.v$b) tc.push({ id: "tent_bundle", model: DUFFEL, offset: { x: 0, y: 4.2, z: 1.2 }, pitch: 0.08, Bh: 0.7 });
    var p = [];
    if (c > 0.35) { var th = V.smooth(0.35, 1, c); p.push({ id: "thigh_l", model: THIGH, offset: { x: -2, y: 0.2, z: lerp(3.6, 4.9, c) }, scale: { x: 1, y: Math.max(0.4, th), z: 1 }, Bh: 0.15 }, { id: "thigh_r", model: THIGH, offset: { x: 2, y: 0.2, z: lerp(3.6, 4.9, c) }, scale: { x: 1, y: Math.max(0.4, th), z: 1 }, Bh: 0.15 }); }
    p.push(
      { id: "leg_l", model: LEG, offset: { x: -2, y: lerp(0, 3.2, c), z: lerp(4 + gwa * 0.35, 4.2, c) }, pitch: lerp(a.pm || 0, -0.22, c), Bh: c > 0.3 ? 0.25 : -0.1 },
      { id: "leg_r", model: LEG, offset: { x: 2, y: lerp(0, 3.2, c), z: lerp(4 + gwa * 0.35, 4.2, c) }, pitch: lerp(a.qm || 0, -0.18, c), Bh: c > 0.3 ? 0.25 : -0.1 },
      { id: "torso", model: TORSO, offset: { x: 0, y: e, z: d }, pitch: a.ih || 0, ig: a.ik || 0, children: tc }
    );
    return { id: "pond_angler_rig", aK: 1.3, parts: p };
  }
  function makeSledRig(hasChair, hasAuger, hasBucket, hasLantern) {
    var p = [{ id: "sled", model: SLED }], c = hasChair ? 2 : 0;
    if (hasChair) p.push({ id: "sled_chair", model: CHAIR, offset: { x: -0.6, y: 2.6, z: 1.7 }, pitch: -Math.PI / 2, scale: { x: 0.82, y: 0.24, z: 0.9 }, Bh: 0.2 });
    if (hasAuger) p.push({ id: "sled_auger", model: AUGER, offset: { x: 2.6, y: 4.8, z: 2 }, pitch: -Math.PI / 2, scale: 0.66, Bh: 0.25 });
    if (hasBucket) p.push({ id: "sled_bucket", model: BUCKET, offset: { x: -1.4, y: 3.4, z: 1.8 + c }, scale: 0.78, Bh: 0.35 });
    if (hasLantern) p.push({ id: "sled_lantern", model: LANTERN_UNLIT, offset: { x: 0.9, y: 0.6, z: 1.8 + c }, scale: 0.82, Bh: 0.4 });
    return { id: "pond_gear_sled_rig", aK: 1.3, parts: p };
  }
  function makeChairRig(open) {
    open = clamp(open, 0, 1);
    if (open >= 0.999) return { id: "pond_chair_rig", aK: 1.3, parts: [{ id: "chair", model: CHAIR }] };
    var b = V.vDe(open, 1.35);
    return { id: "pond_chair_rig", aK: 1.3, parts: [{ id: "chair", model: CHAIR, scale: { x: lerp(0.88, 1, V.easeOut(open)), y: clamp(lerp(0.24, 1, b), 0.22, 1.12), z: clamp(lerp(1.18, 1, b), 0.92, 1.2) } }] };
  }
  function emitSplash(particles, ts, hitT, pt, pal, sBase, cg, scale) {
    V.IU({ Pt: ts, JJ: hitT, eM: 0.78, count: Math.round(12 * scale) + 2, seed: sBase, emit: function (idx, age, u, rng) {
      var ang = rng() * Math.PI * 2, rad = (9 + rng() * 15) * cg * scale, z = (16 + rng() * 20) * cg * scale * age - 34 * cg * age * age;
      if (z >= -0.5) particles.push({ pos: { x: pt.x + Math.cos(ang) * (1.5 * cg + rad * age), y: pt.y + Math.sin(ang) * (1.5 * cg + rad * age), z: Math.max(0, z) }, bt: (idx % 4 === 0 ? 1.9 : 1.35) * Math.max(0.8, cg), color: idx % 5 === 0 ? pal.fF : pal.hJc, opacity: clamp(1.15 - u, 0, 1), shape: "pixel", layer: "actor" });
    } });
  }

  function setup(nextW, nextH, borderRadius) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    lastRadius = borderRadius;
    layout = buildLayout(w, h, borderRadius);
  }
  /* resize：只重投影（layout 重建），t／round／掉落序列不动 */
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
    var prevT = t;
    t += dt;
    if (t >= CYCLE) {
      t = t % CYCLE; cycleIdx++;
      LEAPS = rollLeaps(cycleIdx);
      leapFired = [false, false, false];
      round++;
      seed = frHash3(sessionSeed, SCENE_ID, round);
    }
    /* 掉落／咬钩事件：越过阈值触发一次，id 唯一 */
    function crossed(mark) { return prevT < t ? (prevT < mark && t >= mark) : (mark > prevT || mark <= t); }
    if (crossed(18.9)) emitEvent("bite", {});
    for (var li = 0; li < LEAPS.length; li++) {
      if (leapFired[li]) continue;
      if (crossed(LEAPS[li].start)) {
        leapFired[li] = true;
        emitEvent("drop", { species: LEAPS[li].species, slot: li, rare: LEAPS[li].species === "gold" || LEAPS[li].species === "boot" });
      }
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    layout = null;
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    if (!layout) setup(w, h, opts2 && opts2.borderRadius);
    var g = layout, cg = g.hSa, Lo = g.Lo, pal = V.SV[dark ? "dark" : "light"];
    var entities = [], lines = [], ribbons = [], particles = [], glows = [], holes = [];
    var run = XEe(YEe(g), t), leapNow = null;
    for (var li = 0; li < LEAPS.length; li++) { var lp = bFe(g, LEAPS[li], t); if (lp) leapNow = lp; }
    var hLook = 0;
    if (leapNow) { var wa = YU(run.pos, leapNow); hLook = clamp(Math.atan2(Math.sin(wa - run.sd), Math.cos(wa - run.sd)), -0.95, 0.95); }
    var st = dFe(g, t, run, hLook), angOp = V.JU(run.pos.x, w, 14);
    var angler = Object.assign({ id: "fish-angler", pos: { x: run.pos.x, y: run.pos.y, z: st.Fla * Lo * 0.55 }, sd: run.sd, opacity: angOp, Bh: t >= 13.7 && t < 27.2 ? 2.2 : 0 }, makeAnglerRig(st.pose));
    entities.push(angler);

    var handR = V.queryAttach(angler, "arm_r", { x: 0, y: 0, z: -4.6 }, cg);
    var handL = V.queryAttach(angler, "arm_l", { x: 0, y: 0, z: -4.6 }, cg);
    var scarfA = V.queryAttach(angler, "scarf", { x: 1.8, y: -2.2, z: 0.5 }, cg);
    var headA = V.queryAttach(angler, "head", { x: 0, y: 3.4, z: 1.6 }, cg);
    if (scarfA) {
      var back = V.UU(run.sd + Math.PI + 0.35);
      ribbons.push({ points: V.ODe(scarfA, back.x - 0.25, back.y, 6.5 * cg, run.Pn ? 0.6 : 0.25, t, 0.7), color: U.Qn, If: 1.9 * Math.max(0.85, cg), opacity: angOp, layer: "actor", gB: run.pos.y - 0.4 });
    }
    if (headA && angOp > 0.05) {
      var qn = Math.floor(t / 1.1);
      for (var bn = qn - 1; bn <= qn; bn++) {
        if (bn < 0) continue;
        V.IU({ Pt: t, JJ: bn * 1.1, eM: 0.95, count: 3, seed: V.BU(seed, 9100 + bn), emit: function (q, r, u, rng) {
          var dr = V.UU(run.sd), off = (2.5 + q * 1.4 + rng() * 1.5) * cg;
          particles.push({ pos: { x: headA.x + dr.x * off + (rng() - 0.5) * 1.5, y: headA.y + dr.y * off, z: headA.z + r * 5.5 * cg + q * 0.6 }, bt: (1.4 + u * 2.2 + q * 0.3) * cg, color: pal.xUa, opacity: (1 - u) * (0.9 - q * 0.18), shape: "circle", layer: "actor" });
        } });
      }
    }

    /* Loaded gear sled (nEe) & tow rope (pHc) */
    var sPos = g.jEd, sYaw = g.lEd;
    if (t < 3.4) sPos = WU(run.pos, g.fJc, -g.kEd);
    else if (t >= 31.85) { var eu = V.smooth(31.85, 32.4, t); sPos = WU(run.pos, g.Neb, -g.kEd); sYaw = V.EU(g.lEd, V.TU(g.Neb.x, g.Neb.y), eu); }
    var chS = t < 7.95 || t >= 28.75, laS = t < 6.05 || t >= 30.1, mv = t < 3.4 || t >= 31.85;
    var sledEnt = Object.assign({ id: "fish-sled", pos: { x: sPos.x, y: sPos.y, z: 0 }, sd: sYaw, opacity: V.JU(sPos.x, w, 14) }, !mv ? { Q2: "pond-sled-" + (chS ? 1 : 0) + (laS ? 1 : 0) } : {}, makeSledRig(chS, chS, laS, laS));
    entities.push(sledEnt);
    if (st.pHc) {
      var rA = V.queryAttach(angler, "torso", { x: 0, y: -3.2, z: 1.6 }, cg);
      var rB = V.queryAttach(sledEnt, "sled", { x: 0, y: 6.4, z: 2.2 }, cg);
      if (rA && rB) lines.push({ from: rA, to: rB, control: { x: (rA.x + rB.x) * 0.5, y: (rA.y + rB.y) * 0.5, z: Math.max(0.4, (rA.z + rB.z) * 0.5 - 1.6 * cg) }, color: dark ? U.fR : U.WJ, If: 1, opacity: Math.min(angOp, sledEnt.opacity) });
    }

    /* Tent bundle -> elastic pop-up (eEe) -> lit warm tent -> deflate (fEe) */
    var tPos = { x: g.Z5a.x, y: g.Z5a.y, z: 0 }, lit = t >= 7.2 && t < 29.4;
    var flick = 0.94 + 0.06 * (Math.sin(t * 5.3) * 0.5 + Math.sin(t * 11.7) * 0.3 + Math.cos(t * 3.1) * 0.2);
    if (t >= 3.6 && t < 4) {
      var u = (t - 3.6) / 0.4, M = handR || { x: run.pos.x, y: run.pos.y, z: 8 * Lo }, q = V.easeOut(u) * 0.35 + u * 0.65;
      entities.push({ id: "fish-bundle", pos: { x: lerp(M.x, tPos.x, q), y: lerp(M.y, tPos.y, q), z: Math.max(0, lerp(M.z, 0, u) + Math.sin(u * Math.PI) * 9 * cg) }, sd: g.gDa + u * 2.4, pitch: Math.sin(u * Math.PI * 2) * 0.3, aK: 1.3, parts: [{ id: "bundle", model: DUFFEL }] });
    } else if (t >= 4 && t < 4.6) {
      entities.push({ id: "fish-bundle", pos: tPos, sd: g.gDa + 2.4, scale: g.fub, ig: Math.max(0, Math.sin(((t - 4) / 0.6) * Math.PI * 4)) * 0.12, aK: 1.3, parts: [{ id: "bundle", model: DUFFEL }] });
    } else if (t >= 4.6 && t < 5.8) {
      entities.push({ id: "fish-tent", pos: tPos, sd: g.gDa, scale: g.fub, aK: 1.3, parts: [{ id: "tent", model: TENT_UNLIT, scale: eEe((t - 4.6) / 1.2) }] });
    } else if (t >= 5.8 && t < 29.5) {
      entities.push({ id: "fish-tent", pos: tPos, sd: g.gDa, scale: g.fub, aK: 1.3, Q2: lit ? "pond-tent-lit" : "pond-tent-unlit", parts: [{ id: "tent", model: lit ? TENT_LIT : TENT_UNLIT, emissive: lit ? 0.35 : 0 }] });
    } else if (t >= 29.5 && t < 30.2) {
      entities.push({ id: "fish-tent", pos: tPos, sd: g.gDa, scale: g.fub, aK: 1.3, parts: [{ id: "tent", model: TENT_UNLIT, scale: fEe((t - 29.5) / 0.7) }] });
    } else if (t >= 30.2 && t < 30.45) {
      entities.push({ id: "fish-bundle", pos: tPos, sd: g.gDa + Math.PI * 0.5, scale: g.fub, aK: 1.3, Q2: "pond-bundle-ground", parts: [{ id: "bundle", model: DUFFEL }] });
    }
    var puff = function (hitT, cnt, rad, sb) {
      V.IU({ Pt: t, JJ: hitT, eM: 0.75, count: cnt, seed: V.BU(seed, sb), emit: function (idx, age, u, rng) {
        var ang = (idx / cnt) * Math.PI * 2 + rng() * 0.4, rr = rad + (6 + rng() * 6) * cg * V.easeOut(u);
        particles.push({ pos: { x: tPos.x + Math.cos(ang) * rr, y: tPos.y + Math.sin(ang) * rr, z: (1 + rng() * 2) * cg + age * 3 * cg }, bt: (1.8 + rng() * 1.6) * cg, color: pal.fF, opacity: (1 - u) * 0.9, shape: "circle", layer: "actor" });
      } });
    };
    puff(3.98, 7, 3 * cg, 301); puff(4.98, 12, g.eub * 0.75, 302); puff(5.38, 14, g.eub * 0.95, 303); puff(30, 12, g.eub * 0.7, 304);

    /* Warm radial halos (tent & brass camp lantern) + gentle warm vent steam wisps */
    var glowA = V.smooth(7.2, 7.55, t) * (1 - V.smooth(29.35, 29.5, t));
    if (glowA > 0.01) {
      var tp1 = WU(g.Z5a, g.X5c, g.eub + 4 * cg), tp2 = WU(g.Z5a, g.X5c, g.eub);
      glows.push({ pos: { x: tp1.x, y: tp1.y, z: 0 }, Nja: 27 * cg, color: pal.UNb, opacity: (dark ? 0.95 : 0.7) * glowA * flick, space: "ice" });
      glows.push({ pos: { x: tp2.x, y: tp2.y, z: 5 * Lo }, Nja: 11 * cg, color: pal.hMa, opacity: (dark ? 0.32 : 0.16) * glowA * flick, space: "air" });
      var qSteam = Math.floor(t / 0.85);
      for (var sm = qSteam - 2; sm <= qSteam; sm++) {
        if (sm < 0) continue;
        V.IU({ Pt: t, JJ: sm * 0.85, eM: 2.2, count: 1, seed: V.BU(seed, 3100 + sm), emit: function (idx, age, u, rng) {
          particles.push({ pos: { x: g.Z5a.x + Math.sin(age * 2.2 + sm) * 2.4 * cg + age * 2.2, y: g.Z5a.y, z: 22 * g.fub * cg + age * 7.5 * cg }, bt: (1.6 + u * 1.4) * cg, color: pal.xUa, opacity: (1 - u) * glowA * 0.65, shape: "circle", layer: "actor" });
        } });
      }
    }
    if (st.u$b !== "none" && handL) {
      entities.push({ id: "fish-lantern", pos: { x: handL.x, y: handL.y, z: Math.max(0, handL.z - 5.4 * Lo) }, sd: run.sd, ig: Math.sin(t * 9) * 0.12, aK: 1.3, scale: 0.9, opacity: angOp, Bh: 0.6, parts: [{ id: "lantern", model: LANTERN_UNLIT }] });
    } else if (t >= 7.1 && t < 29.5) {
      entities.push({ id: "fish-lantern", pos: { x: g.gMa.x, y: g.gMa.y, z: 0 }, sd: g.gDa, aK: 1.3, scale: 0.9, Q2: lit ? "pond-lantern-lit" : "pond-lantern-unlit", parts: [{ id: "lantern", model: lit ? LANTERN_LIT : LANTERN_UNLIT, emissive: lit ? 0.35 : 0 }] });
      if (glowA > 0.01) {
        glows.push({ pos: { x: g.gMa.x, y: g.gMa.y, z: 0 }, Nja: 15 * cg * flick, color: pal.UNb, opacity: (dark ? 0.9 : 0.62) * glowA * flick, space: "ice" });
        glows.push({ pos: { x: g.gMa.x, y: g.gMa.y, z: 3.6 * Lo }, Nja: 7 * cg * flick, color: pal.hMa, opacity: (dark ? 0.42 : 0.22) * glowA * flick, space: "air" });
      }
    }
    if (st.s$b && handR) entities.push({ id: "fish-bucket", pos: { x: handR.x, y: handR.y, z: Math.max(0, handR.z - 5.4 * Lo) }, sd: run.sd, ig: Math.sin(t * 8 + 1) * 0.1, aK: 1.3, scale: 0.9, opacity: angOp, Bh: 0.6, parts: [{ id: "bucket", model: BUCKET }] });
    else if (t >= 7.1 && t < 29.5) entities.push({ id: "fish-bucket", pos: { x: g.bucket.x, y: g.bucket.y, z: 0 }, sd: g.gDa + 0.4, aK: 1.3, scale: 0.9, Q2: "pond-bucket", parts: [{ id: "bucket", model: BUCKET }] });
    if (st.t$b) { var fw = V.UU(run.sd); entities.push(Object.assign({ id: "fish-chair", pos: { x: run.pos.x + fw.x * 4.5 * Lo, y: run.pos.y + fw.y * 4.5 * Lo, z: (1.8 + st.Fla * 0.5) * Lo }, sd: run.sd + Math.PI * 0.5, opacity: angOp, Bh: 0.5 }, makeChairRig(0))); }
    else if (t >= 8.8 && t < 28.1) { var co = t < 9.15 ? (t - 8.8) / 0.35 : t >= 27.8 ? 1 - (t - 27.8) / 0.3 : 1; entities.push(Object.assign({ id: "fish-chair", pos: { x: g.abb.x, y: g.abb.y, z: 0 }, sd: g.I$b }, co >= 0.999 ? { Q2: "pond-chair-open" } : {}, makeChairRig(co))); }

    /* Pixel-grid ice fishing hole (sHe) with water depths, sheen, shadow & ripples */
    var hp = V.smooth(10, 12.6, t), rfz = V.smooth(29.5, 33.95, t);
    if (hp > 0.001 && rfz < 0.999) {
      var rips = [];
      for (var ri = 0; ri < RIPPLES_EV.length; ri++) {
        for (var rr = 0; rr < 2; rr++) {
          var ag = t - RIPPLES_EV[ri].t - rr * 0.28;
          if (ag >= 0 && ag < 1.8) rips.push({ progress: clamp((0.2 + (ag / 1.8) * 1.45 - 0.12) / 0.84, 0, 1), strength: RIPPLES_EV[ri].s * (rr === 0 ? 0.78 : 0.5) * Math.pow(1 - ag / 1.8, 1.4) });
        }
      }
      var shOp = Math.max(ZU(t, 17, 19.22, 0.45) * 0.85, ZU(t, 22.02, 22.32, 0.1) * 0.6, ZU(t, 23.1, 23.8, 0.25) * 0.6);
      holes.push({ x: g.j0.x, y: g.j0.y, radius: g.bkc, progress: hp, ryc: rfz, seed: V.BU(seed, 77), ripples: rips, rfb: shOp > 0.01 ? { angle: t * 2.3, opacity: shOp } : null });
    }

    /* Auger drilling + lying flat on ice */
    var waterLine = g.Udd + g.Tdd * 0.65;
    if (st.r$b && handR) entities.push({ id: "fish-auger", pos: { x: handR.x, y: handR.y, z: Math.max(0.5, handR.z - 2 * Lo) }, sd: run.sd, pitch: -1.25, aK: 1.3, scale: 0.85, opacity: angOp, Bh: -0.3, parts: [{ id: "auger", model: AUGER }] });
    else if (t >= 9.65 && t < 12.95) {
      var dr = t >= 9.9 && t < 12.7, az = -(V.smooth(9.9, 12.5, t) * 4 * Lo) + V.smooth(12.7, 12.95, t) * 6 * Lo;
      entities.push(Object.assign({ id: "fish-auger", pos: { x: g.j0.x, y: g.j0.y, z: az }, sd: (clamp(t, 9.9, 12.7) - 9.9) * 14 + (dr ? 0 : 0.3), ig: dr ? Math.sin(t * 31) * 0.03 : 0, aK: 1.3, parts: [{ id: "auger", model: AUGER }] }, az < 1 ? { sbb: waterLine } : {}));
    } else if (t >= 12.95 && t < 27.6) {
      var u4 = V.easeOut(clamp((t - 12.95) / 0.25, 0, 1)), ap = VEe(g.j0, g.o8b, u4);
      entities.push({ id: "fish-auger", pos: { x: ap.x, y: ap.y, z: lerp(6 * Lo, 1.3 * Lo, u4) }, sd: Math.atan2(-g.out.y, -g.out.x), ig: lerp(0, 1.48, u4), aK: 1.3, scale: 0.8, Q2: u4 >= 0.999 ? "pond-auger-lying" : undefined, parts: [{ id: "auger", model: AUGER }] });
    }
    if (t >= 9.9 && t < 13.3) {
      var nMax = Math.floor((Math.min(t, 12.7) - 9.9) / 0.1), nMin = Math.max(0, Math.floor((t - 9.9 - 0.6) / 0.1));
      for (var bn2 = nMin; bn2 <= nMax; bn2++) V.IU({ Pt: t, JJ: 9.9 + bn2 * 0.1, eM: 0.6, count: 3, seed: V.BU(seed, 5000 + bn2), emit: function (idx, age, u, rng) {
        var ang = rng() * Math.PI * 2, vr = (13 + rng() * 17) * cg, vz = (9 + rng() * 12) * cg, rr = g.bkc * 0.55 + vr * age, k = (idx + bn2) % 3;
        particles.push({ pos: { x: g.j0.x + Math.cos(ang) * rr, y: g.j0.y + Math.sin(ang) * rr, z: Math.max(0, vz * age - 27.5 * cg * age * age) }, bt: (k === 0 ? 1.8 : 1.3) * Math.max(0.85, cg), color: k === 1 ? pal.m5a : k === 2 ? pal.hKb : pal.fF, opacity: clamp(1.1 - u * u, 0, 1), shape: "pixel", layer: "actor" });
      } });
    }
    emitSplash(particles, t, 12.6, g.j0, pal, V.BU(seed, 601), cg, 0.75);

    /* Fishing line + bobber */
    var tip3 = t >= 13.9 && t < 27 ? V.queryAttach(angler, "rod_tip", QHe, cg) : null;
    if (tip3 && t >= 14 && t < 26.8) {
      var bz = (0.55 + Math.sin(t * 2.4) * 0.3) * cg, bp = WU(g.j0, g.out, -g.bkc * 0.22), bob;
      if (t < 14.4) { var u5 = (t - 14) / 0.4; bob = { x: lerp(tip3.x, bp.x, u5), y: lerp(tip3.y, bp.y, u5), z: lerp(tip3.z, bz, u5 * u5) + Math.sin(u5 * Math.PI) * 3 * cg }; }
      else if (t >= 25.8) { var u6 = V.wDe(t - 25.8); bob = { x: lerp(bp.x, tip3.x, u6), y: lerp(bp.y, tip3.y, u6), z: lerp(bz, tip3.z - 1.5 * cg, u6) + Math.sin(u6 * Math.PI * 3) * 0.6 * cg }; }
      else bob = { x: bp.x, y: bp.y, z: bz - (ZU(t, 18.55, 18.8, 0.07) * 1.2 + ZU(t, 18.9, 19.2, 0.07) * 1.9 + ZU(t, 19.08, 19.7, 0.08) * 2.6) * cg + ZU(t, 20.5, 23.5, 0.3) * Math.sin(t * 9) * 0.5 * cg };
      entities.push(Object.assign({ id: "fish-bobber", pos: bob, sd: 0.3, ig: Math.sin(t * 3.1) * 0.12, aK: 1, castShadow: false, reflect: false, parts: [{ id: "bobber", model: BOBBER }] }, bob.z < 1.2 * cg ? { sbb: g.Udd + g.Tdd * 0.55 } : {}));
      var bTop = { x: bob.x, y: bob.y, z: bob.z + 1.2 * cg };
      lines.push({ from: tip3, to: bTop, control: { x: lerp(tip3.x, bTop.x, 0.55), y: lerp(tip3.y, bTop.y, 0.55), z: lerp(tip3.z, bTop.z, 0.55) - (1 - ZU(t, 18.5, 20.8, 0.12)) * 1.8 * cg }, color: pal.kOb, If: 1, gB: Math.max(tip3.y, bTop.y) + 0.5 });
    }

    /* 3 articulated leaping trout / arctic char / rare golden fish / old boot + entry/exit water splashes */
    for (var fi = 0; fi < LEAPS.length; fi++) {
      var ev = LEAPS[fi], fSt = bFe(g, ev, t);
      if (fSt) {
        var fParts = ev.species === "boot"
          ? [{ id: "fish_boot", model: BOOT_B }]
          : [{ id: "fish_body", model: ev.species === "gold" ? GOLD_B : ev.species === "trout" ? TROUT_B : CHAR_B, emissive: ev.species === "gold" ? 0.5 : 0, children: [{ id: "fish_tail", model: ev.species === "gold" ? GOLD_T : ev.species === "trout" ? TROUT_T : CHAR_T, offset: { x: 0, y: -2.6, z: 0 }, sd: Math.sin(t * 27 + fi) * 0.5 * (1 - 0.45 * Math.sin(Math.PI * fSt.u)), pitch: -Math.sin(Math.PI * fSt.u) * 0.15 }] }];
        entities.push(Object.assign({
          id: "fish-leap-" + fi, pos: { x: fSt.x, y: fSt.y, z: fSt.z }, sd: fSt.sd, pitch: fSt.pitch, ig: fSt.ig,
          aK: 1.3, scale: ev.species === "gold" ? 1.24 : 1.15, layer: "actor", reflect: false, Bh: 1.5,
          parts: fParts
        }, fSt.z < 2 * cg ? { sbb: waterLine } : {}));
        if (ev.species === "gold" && fSt.z > 2 * cg) {
          glows.push({ pos: { x: fSt.x, y: fSt.y, z: fSt.z }, Nja: 14 * cg, color: "#ffd470", opacity: 0.48 * Math.sin(Math.PI * fSt.u), space: "air" });
          particles.push({ pos: { x: fSt.x + Math.sin(t * 17) * 5 * cg, y: fSt.y, z: fSt.z + 3 * cg }, bt: 1.6, color: "#ffe2a6", opacity: 0.9 * Math.sin(Math.PI * fSt.u), shape: "pixel", layer: "actor" });
        } else if (fSt.z > 6 * cg) {
          particles.push({ pos: { x: fSt.x, y: fSt.y, z: fSt.z + 2 * cg }, bt: 1.2, color: pal.fF, opacity: 0.55 * Math.sin(Math.PI * fSt.u), shape: "pixel", layer: "actor" });
        }
      }
      var e0 = bFe(g, ev, ev.start), e1 = bFe(g, ev, ev.end), sc = ev.S1 > 12 ? 1 : 0.6;
      if (e0) emitSplash(particles, t, ev.start + 0.03, e0, pal, V.BU(seed, 700 + fi * 2), cg, sc);
      if (e1) emitSplash(particles, t, ev.end, e1, pal, V.BU(seed, 701 + fi * 2), cg, sc);
    }

    V.drawFrame(ctx, { entities: entities, lines: lines, ribbons: ribbons, particles: particles, glows: glows, holes: holes }, w, h, dark, dpr || 2, Object.assign({ timeSec: t }, opts2));
    /* Crisp pixel alerts fading cleanly with thawP ("!" bite, "?" old boot) */
    var thawFade = opts2 && opts2.thawP > 0.001 ? clamp(1 - opts2.thawP * 1.4, 0, 1) : 1;
    if (thawFade > 0.02 && typeof V.drawPixelText === "function" && headA) {
      var alP = V.SU({ x: headA.x, y: headA.y, z: headA.z + 8 * cg });
      if (t >= 18.55 && t < 19.35) {
        V.drawPixelText(ctx, "!", alP.x, alP.y - 6, 1.8, "#ffd470", 0.95 * thawFade);
      } else if (LEAPS[2] && LEAPS[2].species === "boot" && t >= 22.45 && t < 23.35) {
        V.drawPixelText(ctx, "?", alP.x, alP.y - 6, 1.8, dark ? "#b8e6ff" : "#3a6b8c", 0.95 * thawFade);
      }
    }
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    actorCount: function () { return disposed ? 0 : 6; }
  };
}
