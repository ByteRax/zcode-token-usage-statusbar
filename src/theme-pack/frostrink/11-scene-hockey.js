/* FrostRink Ice Hockey mini-scene (Canvas2D, zero Pixi).
 * Verbatim port of Google AI Studio's ice-hockey scene (EFe/uIe/mFe/oFe/DFe/FFe/
 * HFe..PFe/bV/WFe/xGe/$Fe) running on the exact 3-axis slice-atlas voxel engine
 * and unified pixel-grid compositor (zuFrVoxel.drawFrame). */
function zuFrostRinkCreateHockeyScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, cl = V.cloneModel, lerp = V.lerp, clamp = V.clamp;
  /* W2 场景合同（IF-v1.1 §8）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；onEvent 为可选只读观测回调（宿主可接边沿上报，不传则零行为）。
   * render 纯读：比分、事件只发生在 step。 */
  var SCENE_ID = 11, SCENE_TAG = "hockey";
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
  var onGoal = opts && typeof opts.onGoal === "function" ? opts.onGoal : function () { };
  var getTotalGoals = opts && typeof opts.getTotalGoals === "function" ? opts.getTotalGoals : function () { return 0; };
  var onEvent = opts && typeof opts.onEvent === "function" ? opts.onEvent : function () { };
  var sessionSeed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261215;
  var round = opts && Number.isFinite(opts.round) ? (opts.round >>> 0) : 0;
  var w = 640, h = 104, t = 0, seed = frHash3(sessionSeed, SCENE_ID, round);
  var rng = frRng(seed);
  var disposed = false, eventSeq = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }
  var puck = { x: 320, y: 58, vx: 60, vy: 16, owner: null, cooldown: 0 };
  var skaters = [], goalies = [], tracks = [], particles = [], shotLines = [], popups = [];
  var celebration = 0, celebrationTeam = -1, goalHit = [0, 0], goalieSave = [0, 0];
  var scores = [0, 0], goalFlash = [0, 0], milestoneFlash = 0, faceoffPending = false, faceoffDir = 1;
  /* 平局加时：有效比赛 14s 后若平局进入加时（金球制），加时最长 6s 有截止——绝不卡住下一场 */
  var SERIES_LEN = 14, OT_LEN = 6;
  var seriesClock = 0, overtime = 0, otClock = 0, pendingSeriesEnd = null; /* null 无；否则胜队 0/1，-1 平局截止 */
  var geo = { leftGoalX: 192, rightGoalX: 448, midY: 64, minY: 35, maxY: 96 };
  function computeGeometry() {
    var rinkSpan = Math.max(64, Math.min(w - 48, Math.round(w * 0.40)));
    geo.leftGoalX = Math.round((w - rinkSpan) * 0.5);
    geo.rightGoalX = Math.round((w + rinkSpan) * 0.5);
    geo.midY = Math.round(h * 0.62);
    geo.minY = Math.max(14, Math.round(h * 0.34));
    geo.maxY = Math.max(geo.minY + 12, h - 8);
  }

  /* Exact EFe/tIe 16x8x10 pond hockey goal */
  var tIe = [];
  for (var gz = 0; gz < 10; gz++) {
    var bStep = gz <= 2 ? 0 : gz <= 4 ? 1 : gz <= 6 ? 2 : 3, gRows = [];
    for (var gy = 0; gy < 8; gy++) {
      var row = "";
      for (var gx = 0; gx < 16; gx++) {
        var ch = ".", edgeX = gx === 0 || gx === 15, back = gy === 7;
        if (gz === 0) {
          ch = gy === 0 ? (edgeX ? "S" : gx === 1 || gx === 14 ? "D" : "R")
            : edgeX ? (gy === 1 ? "D" : "R")
            : (gy !== 1 || (gx !== 1 && gx !== 14 && gx !== 5 && gx !== 10)) ? "." : "S";
        } else if (gz === 9) {
          ch = back ? (edgeX ? "D" : "R")
            : gy === bStep ? (gx === 1 || gx === 14 ? "D" : edgeX ? "." : "R")
            : gy > bStep && edgeX ? "R"
            : gy > bStep && gy < 7 ? (((gx + gy) & 1) === 0 ? "M" : ".") : ".";
        } else {
          ch = (back && edgeX) ? "R"
            : gy === bStep ? (gx === 1 || gx === 14 ? "D" : (gx === 7 && gz % 2 === 0 ? "M" : (gx > 1 && gx < 14 ? (((gx + gz) & 1) === 0 ? "M" : ".") : ".")))
            : gy === bStep + 1 && edgeX ? (gz === 1 ? "R" : "D")
            : gy > bStep + 1 && gy < 7 && edgeX ? (((gy + gz) & 1) === 0 ? "M" : ".") : ".";
        }
        row += ch;
      }
      gRows.push(row);
    }
    tIe.push(gRows.join("\n"));
  }
  var EFe = { id: "rink_hockey_goal", label: "Pond hockey goal", Dd: { R: U.T3, D: U.wK, M: U.snow, S: U.snow }, gi: { S: "#d9dfe3", M: U.IZ }, Le: tIe, ef: { x: 8, y: 4, z: 0 } };

  var bIe = [mu("..HH..", ".HSSH.", ".SSSS.", ".SSSS.", ".SSSS.", "..SS.."), mu(".HHHH.", "HSSSSH", "HSSSSH", "SSSSSS", "SSSSSS", ".RSSR."), mu(".HHHH.", "HHHHHH", "HSSSSH", "SSSSSS", "SSSSSS", ".ESSE."), mu(".HHHH.", "HHHHHH", "HHSSHH", "HSSSSH", "SSSSSS", ".SSSS."), mu("......", "..HH..", ".HHHH.", ".HHHH.", "..HH..", "......")];
  var cIe = [mu(".HHHH.", "HSSSSH", "SSSSSS", "SSSSSS", "SSSSSS", ".RSSR."), mu(".HHHH.", "HHHHHH", "HSSSSH", "SSSSSS", "SSSSSS", ".ESSE."), mu(".HHHH.", "HHHHHH", "HHSSHH", "HSSSSH", "HSSSSH", ".SSSS."), mu("......", "..HH..", ".HHHH.", ".HHHH.", "..HH..", "......")];
  function mkH(id, slices, s, h2, r2) { return { id: id, Dd: { S: s, H: h2, E: U.eye, R: r2 }, Le: slices, ef: { x: 3, y: 3, z: 0 } }; }
  var nIe = mkH("rink_hockey_head_a1", bIe, U.vDc, U.JIb, U.tfa), oIe = mkH("rink_hockey_head_a2", bIe, U.wDc, U.R5, U.Jma);
  var pIe = mkH("rink_hockey_head_b1", bIe, U.lXb, U.R5, U.Jma), qIe = mkH("rink_hockey_head_b2", bIe, U.atb, U.Cic, U.tfa);
  var xFe = mkH("rink_goalie_head_a", cIe, U.atb, U.ATe, U.tfa), yFe = mkH("rink_goalie_head_b", cIe, U.kXb, U.R5, U.tfa);

  var dIe = { id: "rink_hockey_leg_a", Dd: { B: U.vI, S: U.IZ, D: U.Wj, L: U.wK, T: U.Xe, P: U.ti }, gi: { B: "#a9b5be", T: "#e0d6c4" }, Le: [mu(".S.", ".B.", ".B.", ".B.", ".S."), mu(".D.", "DDD", "DDD", "DLD", ".D."), mu("...", "TLT", "LLL", "LLL", "..."), mu("...", "PPP", "PPP", "PPP", "...")], ef: { x: 1.5, y: 2, z: 4 } };
  var eIe = cl(dIe, "rink_hockey_leg_b", "Team B skate leg", { L: U.teal, T: U.Xe, P: U.Wj }, { B: "#a9b5be", S: U.IZ, D: U.Wj, L: U.teal, T: "#e0d6c4", P: U.Wj });
  var fIe = { id: "rink_hockey_torso_a", Dd: { P: U.ti, T: U.Xe, S: U.wK, Y: U.wK, C: U.wK }, gi: { T: "#e0d6c4" }, Le: [mu("..PPPPP..", ".PPPPPPP.", ".CPPPPPC.", ".CPPPPPC.", ".PPPPPPP.", "..PPPPP.."), mu("..TTTTT..", ".TTTTTTT.", "TTTTTTTTT", "TTTTTTTTT", ".TTTTTTT.", "..TTTTT.."), mu("..SSSSS..", ".SSSSSSS.", "SSSSSSSSS", "SSSSSSSSS", ".SSSSSSS.", "..SSSSS.."), mu("..TTCTT..", ".TTTTTTT.", "TTTTTTTTT", "TTTTTTTTT", ".TTTTTTT.", "..TCCCT.."), mu(".TTTCTTT.", "TTTTTTTTT", "TTTTTTTTT", "TTTTTTTTT", "TTTTTTTTT", ".TTTCTTT."), mu("..YYYYY..", ".TTYYYTT.", ".TTPPPTT.", ".TTPPPTT.", ".TTYYYTT.", "..YYCYY..")], ef: { x: 4.5, y: 3, z: 0 } };
  var gIe = cl(fIe, "rink_hockey_torso_b", "Team B sweater", { P: U.Wj, T: U.teal, S: U.Xe, Y: U.Xe, C: U.Xe }, { P: U.Wj, T: U.teal, S: "#e0d6c4", Y: "#e0d6c4", C: "#e0d6c4" });
  var hIe = { id: "rink_hockey_arm_a", Dd: { G: U.ti, C: U.wK, S: U.wK, T: U.Xe }, gi: { T: "#e0d6c4" }, Le: [mu(".G.", "GGG", "GGG"), mu("GGG", "GGG", "GCG"), mu("SSS", "SSS", "SSS"), mu("TTT", "TTT", "TTT"), mu(".T.", "TTT", ".T.")], ef: { x: 1.5, y: 1.5, z: 4.5 } };
  var iIe = cl(hIe, "rink_hockey_arm_b", "Team B arm", { G: U.Wj, C: U.Xe, S: U.Xe, T: U.teal }, { G: U.Wj, C: "#e0d6c4", S: "#e0d6c4", T: U.teal });
  var jIe = { id: "rink_hockey_helmet_a", Dd: { H: U.Xe, T: U.wK, C: U.Xe, V: U.vI }, gi: { H: "#e0d6c4", C: "#e0d6c4", V: "#a9b5be" }, Le: [mu("..HHH..", ".HHTHH.", "HHHHHHH", "HHHHHHH", "HHHHHHH", ".HVVVH.", "..VVV.."), mu("..HTH..", ".HTCTH.", "HHTCTHH", "HHTCTHH", "HHTCTHH", ".HTCTH.", "..HHH.."), mu(".......", "..TTT..", ".HTCTH.", ".HTCTH.", ".HTCTH.", "..TTT..", ".......")], ef: { x: 3.5, y: 3.5, z: 0 } };
  var kIe = cl(jIe, "rink_hockey_helmet_b", "Team B helmet", { H: U.Wj, T: U.teal, C: U.Xe }, { H: U.Wj, T: U.teal, C: "#e0d6c4", V: "#a9b5be" });
  var lIe = { id: "rink_hockey_beanie_a", Dd: { C: U.Xe, T: U.wK, P: U.ti }, gi: { C: "#e0d6c4" }, Le: [mu(".CCCC.", "CCCCCC", "CCCCCC", "CCCCCC", "CCCCCC", ".CCCC."), mu(".TTTT.", "TTTTTT", "TTTTTT", "TTTTTT", "TTTTTT", ".TTTT."), mu("......", "..TT..", ".TPPT.", ".TPPT.", "..TT..", "......"), mu("......", "......", "..CC..", "..CC..", "......", "......")], ef: { x: 3, y: 3, z: 0 } };
  var mIe = cl(lIe, "rink_hockey_beanie_b", "Team B beanie", { C: U.Xe, T: U.teal, P: U.Wj }, { C: "#e0d6c4", T: U.teal, P: U.Wj });

  var nFe = { id: "rink_hockey_stick", Dd: { W: U.fR, C: U.dI, K: U.Wj, T: U.snow }, gi: { T: U.Wj }, Le: [mu("...", "...", "...", "...", "...", "...", "...", ".W.", ".K.", ".T.", ".TT", "..T"), mu("...", "...", "...", "...", "...", "...", ".W.", ".W.", ".K.", ".T.", "..T", "..."), mu("...", "...", "...", "...", "...", ".W.", ".W.", "...", "...", "...", "...", "..."), mu("...", "...", "...", "...", ".W.", ".W.", "...", "...", "...", "...", "...", "..."), mu("...", "...", "...", ".W.", ".W.", "...", "...", "...", "...", "...", "...", "..."), mu("...", "...", ".C.", ".W.", "...", "...", "...", "...", "...", "...", "...", "..."), mu("...", ".W.", ".W.", "...", "...", "...", "...", "...", "...", "...", "...", "..."), mu(".T.", ".K.", "...", "...", "...", "...", "...", "...", "...", "...", "...", "...")], ef: { x: 1.5, y: 1.5, z: 6 } };
  var CFe = { id: "rink_hockey_goalie_stick", Dd: { W: U.fR, P: U.Xe, K: U.Wj, R: U.WJ }, gi: { P: "#e0d6c4" }, Le: [mu("...", "...", "...", "...", "...", "...", ".P.", ".K.", ".K.", ".KK", "..K"), mu("...", "...", "...", "...", "...", ".P.", ".P.", ".P.", ".K.", ".K.", "..."), mu("...", "...", "...", "...", ".P.", ".R.", ".P.", "...", "...", "...", "..."), mu("...", "...", "...", ".P.", ".P.", ".P.", "...", "...", "...", "...", "..."), mu("...", "...", ".W.", ".P.", "...", "...", "...", "...", "...", "...", "..."), mu("...", ".W.", ".W.", "...", "...", "...", "...", "...", "...", "...", "..."), mu(".W.", ".W.", "...", "...", "...", "...", "...", "...", "...", "...", "..."), mu(".K.", "...", "...", "...", "...", "...", "...", "...", "...", "...", "...")], ef: { x: 1.5, y: 1.5, z: 5.5 } };
  var pFe = { id: "rink_goalie_pad_a", Dd: { B: U.vI, D: U.Wj, C: U.Xe, T: U.wK, P: U.ti }, gi: { B: "#a9b5be", C: "#e0d6c4" }, Le: [mu(".BB.", ".DD.", "CCCC", "CCCC"), mu(".DD.", "PDDP", "CCCC", "CCCC"), mu(".DD.", "PPPP", "TTTT", "TTTT"), mu(".PP.", "PPPP", "CCCC", "CCCC"), mu("....", ".PP.", "CTTC", ".TT.")], ef: { x: 2, y: 2, z: 4.5 } };
  var qFe = cl(pFe, "rink_goalie_pad_b", "Team B pad", { C: U.Qn, T: U.teal, P: U.Wj }, { B: "#a9b5be", D: U.Wj, C: "#d3c8b3", T: U.teal, P: U.Wj });
  var rFe = { id: "rink_goalie_torso_a", Dd: { P: U.ti, T: U.Xe, S: U.wK, C: U.wK }, gi: { T: "#e0d6c4" }, Le: [mu("..PPPPPP..", ".PPPPPPPP.", ".CPPPPPPC.", ".PPPPPPPP.", ".CPPPPPPC.", ".PPPPPPPP.", "..PPPPPP.."), mu("..TTTTTT..", ".TTTTTTTT.", "TTTTTTTTTT", "TTTTTTTTTT", "TTTTTTTTTT", ".TTTTTTTT.", "..TTTTTT.."), mu("..SSSSSS..", ".SSSSSSSS.", "SSSSSSSSSS", "SSSSSSSSSS", "SSSSSSSSSS", ".SSSSSSSS.", "..SSSSSS.."), mu("..TTCCTT..", ".TTTTTTTT.", "TTTTTTTTTT", "TTTTTTTTTT", "TTTTTTTTTT", ".TTTTTTTT.", "..TCCCCT.."), mu(".TTTTTTTT.", "TTTTTTTTTT", "TTTTTTTTTT", "TTTTTTTTTT", "TTTTTTTTTT", "TTTTTTTTTT", ".TTTCCTTT."), mu("..SSSSSS..", ".TTSSSSTT.", ".TTPPPPTT.", ".TTPPPPTT.", ".TTPPPPTT.", ".TTSSSSTT.", "..SSCCSS..")], ef: { x: 5, y: 3.5, z: 0 } };
  var sFe = cl(rFe, "rink_goalie_torso_b", "Team B goalie jersey", { P: U.Wj, T: U.teal, S: U.Xe, C: U.Xe }, { P: U.Wj, T: U.teal, S: "#e0d6c4", C: "#e0d6c4" });
  var AFe = { id: "rink_goalie_mask_a", Dd: { C: U.Xe, T: U.wK, P: U.ti }, gi: { C: "#e0d6c4" }, Le: [mu("..PPP..", ".PCCCP.", "PCCCCCP", "PCCCCCP", "PCCCCCP", ".CTTTC.", "..CCC.."), mu("..CCC..", ".CTTTC.", "CCTTTCC", "CCTTTCC", "CCTTTCC", ".CTTTC.", "..CCC.."), mu(".......", "..TTT..", ".CTCTC.", ".CTCTC.", ".CTCTC.", "..TTT..", ".......")], ef: { x: 3.5, y: 3.5, z: 0 } };
  var BFe = cl(AFe, "rink_goalie_mask_b", "Team B mask", { C: U.Xe, T: U.teal, P: U.Wj }, { C: "#e0d6c4", T: U.teal, P: U.Wj });
  var zFe = { id: "rink_goalie_cage", Dd: { C: U.Xe, S: U.vI }, gi: { C: "#e0d6c4", S: "#a9b5be" }, Le: [mu("C...C", ".CCC."), mu("C...C", "S.S.S"), mu("C...C", ".SSS.")], ef: { x: 2.5, y: 0.5, z: 0 } };
  var tFe = { id: "rink_goalie_blocker_a", Dd: { C: U.Xe, T: U.wK, P: U.ti }, gi: { C: "#e0d6c4" }, Le: [mu("CC..", "CCP.", "CCCC", "CCCC"), mu("TT..", "TTP.", "TTTT", "TTTT"), mu("CC..", "CCP.", "CCCC", "CCCC"), mu(".TT.", "TTTT", "TTTT", ".TT."), mu("....", ".TT.", ".TT.", "....")], ef: { x: 2.2, y: 2, z: 4.5 } };
  var uFe = cl(tFe, "rink_goalie_blocker_b", "Team B blocker", { C: U.Qn, T: U.teal, P: U.Wj }, { C: "#d3c8b3", T: U.teal, P: U.Wj });
  var vFe = { id: "rink_goalie_catcher_a", Dd: { C: U.Xe, T: U.wK, P: U.ti }, gi: { C: "#e0d6c4" }, Le: [mu(".CC.", "CCCC", "CPPC", ".CC."), mu(".CC.", "CPPC", "CPPC", "C..C"), mu(".TT.", "TTTT", "TCCC", ".CC."), mu(".TT.", "TTTT", "TTTT", ".TT."), mu("....", ".TT.", ".TT.", "....")], ef: { x: 1.8, y: 2, z: 4.5 } };
  var wFe = cl(vFe, "rink_goalie_catcher_b", "Team B catcher", { C: U.Qn, T: U.teal, P: U.Wj }, { C: "#d3c8b3", T: U.teal, P: U.Wj });

  /* Exact uIe 4x4x2 rounded hockey puck from ZgM5id */
  var PUCK = { id: "rink_hockey_puck", label: "Hockey puck", aK: 1.05, Dd: { B: U.Wj, T: U.ti, H: U.vI }, gi: { T: U.Wj, H: U.ti }, Le: [mu(".BB.", "BBBB", "BBBB", ".BB."), mu(".HT.", "HTTB", "TTBB", ".TB.")], ef: { x: 2, y: 2, z: 0 } };
  var BREATH_ANCH = { x: 0, y: 3.4, z: 1.4 };

  var KITS = {
    "a-helmet": { dM: dIe, Iub: fIe, Yk: hIe, head: nIe, eG: jIe, Aaa: 3.7 },
    "a-beanie": { dM: dIe, Iub: fIe, Yk: hIe, head: oIe, eG: lIe, Aaa: 3.5 },
    "b-helmet": { dM: eIe, Iub: gIe, Yk: iIe, head: pIe, eG: kIe, Aaa: 3.7 },
    "b-beanie": { dM: eIe, Iub: gIe, Yk: iIe, head: qIe, eG: mIe, Aaa: 3.5 }
  };

  /* Exact bV / WFe pose blenders + IFe slapshot + MFe pad save + LFe goalie crouch + PFe celebrate */
  function poseLerp(a, b, k) {
    if (k <= 0) return a; if (k >= 1) return b;
    return {
      Hm: lerp(a.Hm, b.Hm, k), xl: lerp(a.xl, b.xl, k), ih: lerp(a.ih, b.ih, k), ik: lerp(a.ik, b.ik, k),
      Ij: lerp(a.Ij, b.Ij, k), gj: lerp(a.gj, b.gj, k), qm: lerp(a.qm, b.qm, k), zA: lerp(a.zA, b.zA, k),
      pm: lerp(a.pm, b.pm, k), yA: lerp(a.yA, b.yA, k), cj: lerp(a.cj, b.cj, k), Cj: lerp(a.Cj, b.Cj, k),
      bj: lerp(a.bj, b.bj, k), nj: lerp(a.nj, b.nj, k),
      UC: { x: lerp(a.UC.x, b.UC.x, k), y: lerp(a.UC.y, b.UC.y, k), z: lerp(a.UC.z, b.UC.z, k) },
      Kz: lerp(a.Kz, b.Kz, k), WC: lerp(a.WC, b.WC, k), XC: lerp(a.XC, b.XC, k)
    };
  }
  function slapPose(u) {
    u = clamp(u, 0, 1);
    if (u < 0.42) {
      var a = V.easeOut(u / 0.42);
      return { Hm: lerp(-0.2, -0.45, a), xl: lerp(0, 0.72, a), ih: lerp(0.22, 0.16, a), ik: lerp(0, -0.16, a), Ij: lerp(0, -0.48, a), gj: -0.12, qm: lerp(0, 0.25, a), zA: lerp(0.08, 0.24, a), pm: lerp(0, -0.24, a), yA: lerp(-0.08, -0.2, a), cj: lerp(-0.62, -1.65, a), Cj: lerp(-0.22, 0.72, a), bj: lerp(-0.72, -1.05, a), nj: lerp(0.38, 0.75, a), UC: { x: lerp(-3, -4.4, a), y: lerp(2.1, 0.2, a), z: lerp(6, 8.2, a) }, Kz: lerp(-0.3, 1.95, a), WC: lerp(0, -1.25, a), XC: lerp(0, -0.22, a) };
    }
    if (u < 0.56) {
      var b = V.wDe((u - 0.42) / 0.14);
      return { Hm: lerp(-0.45, -0.6, b), xl: lerp(0.72, -0.12, b), ih: lerp(0.16, 0.36, b), ik: lerp(-0.16, 0.08, b), Ij: lerp(-0.48, 0.05, b), gj: -0.2, qm: lerp(0.25, 0.32, b), zA: 0.22, pm: lerp(-0.24, -0.28, b), yA: -0.22, cj: lerp(-1.65, -0.78, b), Cj: lerp(0.72, -0.28, b), bj: lerp(-1.05, -0.86, b), nj: lerp(0.75, 0.38, b), UC: { x: lerp(-4.4, -2.9, b), y: lerp(0.2, 2.3, b), z: lerp(8.2, 6, b) }, Kz: lerp(1.95, -0.32, b), WC: lerp(-1.25, 0, b), XC: lerp(-0.22, 0.08, b) };
    }
    var c = V.smooth(0.56, 1, u);
    return { Hm: lerp(-0.6, -0.2, c), xl: lerp(-0.12, 0, c), ih: lerp(0.36, 0.2, c), ik: lerp(0.08, 0, c), Ij: lerp(0.05, 0, c), gj: -0.14, qm: lerp(0.32, 0, c), zA: lerp(0.22, 0.08, c), pm: lerp(-0.28, 0, c), yA: lerp(-0.18, -0.08, c), cj: lerp(-0.78, -0.62, c), Cj: lerp(-0.28, -0.22, c), bj: lerp(-0.86, -0.72, c), nj: lerp(0.38, 0.38, c), UC: { x: lerp(-2.9, -3, c), y: lerp(2.3, 2.1, c), z: lerp(6, 6, c) }, Kz: lerp(-0.32, -0.3, c), WC: 0, XC: 0 };
  }
  function makeSkater(s, carry, idx) {
    var k = KITS[s.kit] || KITS["a-helmet"];
    var speed = Math.hypot(s.vx, s.vy), inten = V.smooth(2.5, 26, speed);
    var sw = Math.sin(s.phase), p1 = Math.max(0, sw) * inten, p2 = Math.max(0, -sw) * inten;
    var lean = lerp(0.14, 0.28, inten), drb = carry ? Math.sin(t * 12.5 + s.role) : 0;
    var p = {
      Hm: -0.15 - Math.abs(Math.cos(s.phase)) * 0.35 * inten, xl: -sw * 0.14 * inten + drb * 0.1,
      ih: lean, ik: sw * 0.08 * inten, Ij: sw * 0.08 * inten, gj: -lean * 0.65,
      qm: p1 * 0.68 - Math.max(0, -sw) * inten * 0.18, zA: 0.06 + p1 * 0.32,
      pm: p2 * 0.68 - Math.max(0, sw) * inten * 0.18, yA: -0.06 - p2 * 0.32,
      cj: carry ? -0.68 + drb * 0.12 : -0.58 - sw * 0.18 * inten, Cj: carry ? -0.24 - drb * 0.1 : -0.2,
      bj: carry ? -0.78 - drb * 0.14 : -0.46 + sw * 0.32 * inten, nj: carry ? 0.42 - drb * 0.12 : 0.22 - Math.abs(sw) * 0.12 * inten,
      UC: { x: -3 - drb * 0.45, y: 2 + inten * 0.35, z: 6 }, Kz: -0.3 + (carry ? drb * 0.34 : sw * 0.08 * inten), WC: 0, XC: drb * 0.14
    };
    if (s.shotTimer > 0) p = poseLerp(p, slapPose(1 - s.shotTimer / 0.65), 1);
    var jumpZ = 0;
    if (celebration > 0 && s.team === celebrationTeam) {
      var u = Math.sin((t + idx * 0.9) * 10.5), q = Math.sin((t + idx * 0.9) * 5.25);
      p = poseLerp(p, { Hm: Math.max(0, u) * 0.4, xl: q * 0.22, ih: -0.12, ik: q * 0.12, Ij: -q * 0.12, gj: -0.22, qm: -0.12 * Math.max(0, u), zA: 0.18 + Math.max(0, u) * 0.12, pm: -0.12 * Math.max(0, u), yA: -0.18 - Math.max(0, u) * 0.12, cj: -2.48 - u * 0.2, Cj: 0.44 + u * 0.1, bj: -2.48 + u * 0.16, nj: -0.44 - u * 0.1, UC: { x: -5.6, y: 1.6, z: 11.4 + u * 0.45 }, Kz: 0.58 + q * 0.2, WC: -1.32 - u * 0.14, XC: -0.15 }, Math.min(1, celebration * 1.6));
      jumpZ = Math.max(0, u) * 4.2 * Math.min(1, celebration);
    }
    var d = 4 + p.Hm;
    return {
      id: "ice-hockey:skater-" + idx, pos: { x: s.x, y: s.y, z: jumpZ }, sd: s.yaw, pitch: 0, ig: clamp(-s.turn * 0.0022, -0.34, 0.34), aK: 1.3,
      parts: [
        { id: "legR", model: k.dM, offset: { x: -2, y: 0, z: d }, pitch: p.qm, ig: p.zA },
        { id: "legL", model: k.dM, offset: { x: 2, y: 0, z: d }, pitch: p.pm, ig: p.yA },
        {
          id: "torso", model: k.Iub, offset: { x: 0, y: 0, z: d }, sd: p.xl, pitch: p.ih, ig: p.ik,
          children: [
            { id: "armR", model: k.Yk, offset: { x: -4.4, y: 0.2, z: 4.7 }, pitch: p.cj, ig: p.Cj },
            { id: "armL", model: k.Yk, offset: { x: 4.4, y: 0.2, z: 4.7 }, pitch: p.bj, ig: p.nj },
            { id: "head", model: k.head, offset: { x: 0, y: 0.1, z: 5.7 }, sd: p.Ij, pitch: p.gj, Bh: 0.2, children: [{ id: "hat", model: k.eG, offset: { x: 0, y: 0, z: k.Aaa }, Bh: 0.4 }] }
          ]
        },
        { id: "stick", model: nFe, offset: p.UC, sd: p.Kz, pitch: p.WC, ig: p.XC, Bh: 0.1 }
      ]
    };
  }
  function makeGoalie(gl, idx) {
    var a = gl.team === 0, c = Math.sin(gl.phase * 2.2), sw2 = Math.sin(gl.phase * 1.1);
    var p = { Hm: -0.55 + c * 0.14, xl: sw2 * 0.08, ih: 0.28, ik: sw2 * 0.05, Ij: clamp((puck.y - gl.y) * 0.02, -0.45, 0.45), gj: -0.2, Qqa: 2.35, wja: -0.06, JAa: 0.1, vja: -0.06, IAa: -0.1, gva: -0.78 + c * 0.06, hva: 0.28, Ava: -0.92 - c * 0.08, Bva: -0.42, UC: { x: -4.2, y: 2.4, z: 5.5 }, Kz: -0.48 + sw2 * 0.08, WC: 0, XC: 0 };
    if (goalieSave[idx] > 0) {
      var sa = Math.sin(Math.min(1, goalieSave[idx]) * Math.PI);
      p.Hm = lerp(-0.55, -2.05, sa); p.Qqa = lerp(2.35, 1.85, sa); p.JAa = lerp(0.1, 0.96, sa); p.IAa = lerp(-0.1, -0.96, sa);
      p.gva = lerp(-0.78, -1.05, sa); p.Ava = lerp(-0.92, -1.28, sa); p.UC = { x: -3.6, y: 3, z: 4.9 };
    } else if (celebration > 0 && gl.team === celebrationTeam) {
      var cb = Math.sin(t * 8.8);
      p.Hm = -0.2 + Math.max(0, cb) * 0.35; p.gva = -2.2 - cb * 0.18; p.hva = 0.5; p.Ava = -2.25 + cb * 0.18; p.Bva = -0.55;
      p.UC = { x: -5.8, y: 1.8, z: 10.6 + cb * 0.35 }; p.Kz = 0.45; p.WC = -1.15;
    } else if (celebration > 0 && gl.team !== celebrationTeam) {
      p.Hm = -0.85; p.ih = 0.44; p.Ij = Math.sin(t * 4.2) * 0.28; p.gj = 0.34; p.gva = -0.18; p.Ava = -0.16; p.UC = { x: -4.5, y: 2, z: 5.4 };
    }
    return {
      id: "ice-hockey:goalie-" + idx, pos: { x: gl.x, y: gl.y, z: 0 }, sd: gl.yaw, pitch: 0, ig: 0, aK: 1.3,
      parts: [
        { id: "padR", model: a ? pFe : qFe, offset: { x: -p.Qqa, y: 0.4, z: 4.3 + p.Hm }, pitch: p.wja, ig: p.JAa },
        { id: "padL", model: a ? pFe : qFe, offset: { x: p.Qqa, y: 0.4, z: 4.3 + p.Hm }, pitch: p.vja, ig: p.IAa },
        {
          id: "torso", model: a ? rFe : sFe, offset: { x: 0, y: 0, z: 4 + p.Hm }, sd: p.xl, pitch: p.ih, ig: p.ik,
          children: [
            { id: "blocker", model: a ? tFe : uFe, offset: { x: -5.1, y: 0.4, z: 4.5 }, pitch: p.gva, ig: p.hva },
            { id: "catcher", model: a ? vFe : wFe, offset: { x: 5.1, y: 0.4, z: 4.5 }, pitch: p.Ava, ig: p.Bva },
            { id: "head", model: a ? xFe : yFe, offset: { x: 0, y: 0.2, z: 5.6 }, sd: p.Ij, pitch: p.gj, Bh: 0.2, children: [{ id: "cage", model: zFe, offset: { x: 0, y: 2.5, z: 0.2 } }, { id: "mask", model: a ? AFe : BFe, offset: { x: 0, y: 0, z: 2.9 }, Bh: 0.4 }] }
          ]
        },
        { id: "stick", model: CFe, offset: p.UC, sd: p.Kz, pitch: p.WC, ig: p.XC, Bh: 0.15 }
      ]
    };
  }

  function reproject() {
    var minY = geo.minY, maxY = geo.maxY;
    goalies[0].goalX = geo.leftGoalX; goalies[0].x = geo.leftGoalX + 20; goalies[0].y = clamp(goalies[0].y, minY, maxY);
    goalies[1].goalX = geo.rightGoalX; goalies[1].x = geo.rightGoalX - 20; goalies[1].y = clamp(goalies[1].y, minY, maxY);
    for (var si = 0; si < skaters.length; si++) {
      skaters[si].x = clamp(skaters[si].x, geo.leftGoalX + 26, geo.rightGoalX - 26);
      skaters[si].y = clamp(skaters[si].y, minY, maxY);
    }
    puck.x = clamp(puck.x, geo.leftGoalX + 10, geo.rightGoalX - 10);
    puck.y = clamp(puck.y, minY, maxY);
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW));
    h = Math.max(36, Math.round(nextH));
    computeGeometry();
    var midY = geo.midY, compact = w < 380, wantSkaters = compact ? 2 : 4;
    if (goalies.length === 2 && skaters.length === wantSkaters) {
      reproject();
      return;
    }
    /* FIX: local +y is FRONT -> facing RIGHT (+x) is -PI/2, facing LEFT (-x) is +PI/2! */
    goalies = [
      { x: geo.leftGoalX + 20, y: midY, team: 0, yaw: -Math.PI * 0.5, goalX: geo.leftGoalX, phase: 0, commitT: 0, commitY: midY },
      { x: geo.rightGoalX - 20, y: midY, team: 1, yaw: Math.PI * 0.5, goalX: geo.rightGoalX, phase: 1.4, commitT: 0, commitY: midY }
    ];
    skaters = compact ? [
      { x: w * 0.43, y: midY - 12, vx: 0, vy: 0, turn: 0, team: 0, role: 0, yaw: -Math.PI * 0.5, phase: 0, kit: "a-helmet", trailL: [], trailR: [], shotTimer: 0 },
      { x: w * 0.57, y: midY + 12, vx: 0, vy: 0, turn: 0, team: 1, role: 0, yaw: Math.PI * 0.5, phase: 1.8, kit: "b-beanie", trailL: [], trailR: [], shotTimer: 0 }
    ] : [
      { x: w * 0.43, y: midY - 16, vx: 0, vy: 0, turn: 0, team: 0, role: 0, yaw: -Math.PI * 0.5, phase: 0.2, kit: "a-helmet", trailL: [], trailR: [], shotTimer: 0 },
      { x: w * 0.49, y: midY + 16, vx: 0, vy: 0, turn: 0, team: 0, role: 1, yaw: -Math.PI * 0.4, phase: 2.1, kit: "a-beanie", trailL: [], trailR: [], shotTimer: 0 },
      { x: w * 0.51, y: midY - 10, vx: 0, vy: 0, turn: 0, team: 1, role: 0, yaw: Math.PI * 0.5, phase: 1.1, kit: "b-helmet", trailL: [], trailR: [], shotTimer: 0 },
      { x: w * 0.57, y: midY + 12, vx: 0, vy: 0, turn: 0, team: 1, role: 1, yaw: Math.PI * 0.6, phase: 3.4, kit: "b-beanie", trailL: [], trailR: [], shotTimer: 0 }
    ];
    resetPuck(1); particles = []; goalHit = [0, 0]; goalieSave = [0, 0];
  }
  /* resize：只重投影坐标、更新内部尺寸；不重置计时／比分／round。宽度跨档只增删配角。 */
  function resize(nextW, nextH) {
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh;
    computeGeometry();
    if (goalies.length !== 2) return; /* setup 之前 resize 只更新尺寸 */
    reproject();
    var want = w < 380 ? 2 : 4, midY = geo.midY;
    while (skaters.length > want) skaters.pop();
    while (skaters.length < want) {
      var idx = skaters.length, team = idx % 2, role = idx >= 2 ? 1 : 0;
      skaters.push({
        x: clamp(w * (0.43 + 0.06 * (idx & 1)), geo.leftGoalX + 26, geo.rightGoalX - 26),
        y: clamp(midY + (idx % 2 === 0 ? -14 : 12), geo.minY, geo.maxY),
        vx: 0, vy: 0, turn: 0, team: team, role: role, yaw: team === 0 ? -Math.PI * 0.5 : Math.PI * 0.5,
        phase: idx * 1.3, kit: team === 0 ? (role === 0 ? "a-helmet" : "a-beanie") : (role === 0 ? "b-helmet" : "b-beanie"),
        trailL: [], trailR: [], shotTimer: 0
      });
    }
  }
  function resetPuck(dir) {
    puck.x = w * 0.5; puck.y = h * 0.62 + (rng() - 0.5) * 12;
    puck.vx = (dir >= 0 ? 1 : -1) * (54 + rng() * 32);
    puck.vy = (rng() - 0.5) * 30;
    puck.owner = null; puck.cooldown = 0.24;
  }
  function spawnConfetti(x, y, team) {
    var cols = team === 0 ? ["#bf4a3e", "#f0b05a", "#eef1f2", "#ffe2a6"] : ["#2e5c62", "#79c0e2", "#eef1f2", "#f0b05a"];
    for (var i = 0; i < 18; i++) {
      if (particles.length >= 96) break;
      var ang = rng() * Math.PI * 2, spd = 18 + rng() * 44;
      particles.push({
        x: x, y: y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd * 0.65,
        z: 4 + rng() * 6, vz: 22 + rng() * 24, life: 0.8 + rng() * 0.65, maxLife: 1.45,
        bt: rng() < 0.45 ? 1.9 : 1.35, color: cols[i % cols.length]
      });
    }
  }
  function endSeries(winner) {
    pendingSeriesEnd = null;
    emitEvent("seriesEnd", { winner: winner, score: [scores[0], scores[1]], overtime: overtime === 1 });
    round++;
    seed = frHash3(sessionSeed, SCENE_ID, round);
    rng = frRng(seed);
    scores = [0, 0]; seriesClock = 0; overtime = 0; otClock = 0;
    celebration = 0; celebrationTeam = -1; milestoneFlash = 0;
    goalHit = [0, 0]; goalFlash = [0, 0]; faceoffPending = false;
    resetPuck(1);
    emitEvent("roundStart", { round: round });
  }
  function triggerGoal(side, goalX, midY) {
    var scorer = side === 0 ? 1 : 0;
    scores[scorer]++;
    emitEvent("goal", { scorer: scorer, score: [scores[0], scores[1]], overtime: overtime === 1 });
    if (overtime && pendingSeriesEnd === null) pendingSeriesEnd = scorer; /* 加时金球：庆祝完直接结束本轮 */
    celebration = 1.45; celebrationTeam = scorer;
    goalHit[side] = 1; goalFlash[side] = 1.45;
    faceoffPending = true; faceoffDir = side === 0 ? 1 : -1;
    puck.vx = 0; puck.vy = 0; puck.owner = null; puck.x = goalX + (side === 0 ? -2 : 2); puck.y = midY;
    onGoal();
    var tot = getTotalGoals();
    if (tot > 0 && tot % 5 === 0) milestoneFlash = 1.8;
    spawnSpray(goalX + (side === 0 ? 8 : -8), midY, side === 0 ? 36 : -36, 0, 12);
    spawnConfetti(goalX + (side === 0 ? 4 : -4), midY, scorer);
    popups.push({ x: goalX + (side === 0 ? 12 : -12), y: midY - 14, life: 1.2, maxLife: 1.2, color: scorer === 0 ? "#ff8a73" : "#7ee0e8" });
  }
  function spawnSpray(x, y, vx, vy, count) {
    var d = Math.hypot(vx, vy) || 1, fx = vx / d, fy = vy / d;
    for (var i = 0; i < count; i++) {
      if (particles.length >= 96) break;
      var sgn = i % 2 === 0 ? 1 : -1, lat = 0.35 + rng() * 0.9;
      particles.push({
        x: x, y: y, vx: (-fx * 0.25 - fy * sgn * lat) * (20 + rng() * 24),
        vy: (-fy * 0.25 + fx * sgn * lat) * (16 + rng() * 20),
        z: 0.6, vz: 10 + rng() * 14, life: 0.42 + rng() * 0.22, maxLife: 0.64, bt: 0.9 + rng() * 0.9
      });
    }
  }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt;
    var leftGoalX = goalies[0].goalX, rightGoalX = goalies[1].goalX;
    var minY = geo.minY, maxY = geo.maxY, midY = h * 0.62;
    if (celebration > 0) {
      celebration = Math.max(0, celebration - dt);
      if (celebration <= 0) {
        if (pendingSeriesEnd !== null) endSeries(pendingSeriesEnd);
        else if (faceoffPending) { faceoffPending = false; celebrationTeam = -1; emitEvent("faceoff", { dir: faceoffDir }); resetPuck(faceoffDir); }
      }
    }
    /* 平局加时（越过阈值判，不按时间相等）：有效比赛 SERIES_LEN 秒后平局进加时，加时 OT_LEN 秒有截止；
     * 比赛钟只在庆祝／争球时暂停（射门冷却不打断比赛计时）。 */
    var inPlay = !faceoffPending && celebration <= 0;
    if (inPlay) {
      seriesClock += dt;
      if (overtime) {
        otClock += dt;
        if (otClock >= OT_LEN && pendingSeriesEnd === null) { emitEvent("overtimeTimeout"); pendingSeriesEnd = -1; }
      } else if (seriesClock >= SERIES_LEN && scores[0] === scores[1]) {
        overtime = 1; otClock = 0;
        emitEvent("overtimeBegin");
      } else if (seriesClock >= SERIES_LEN && pendingSeriesEnd === null && celebration <= 0 && !faceoffPending) {
        pendingSeriesEnd = scores[0] > scores[1] ? 0 : 1;
      }
      if (pendingSeriesEnd !== null && celebration <= 0 && !faceoffPending) endSeries(pendingSeriesEnd);
    }
    if (milestoneFlash > 0) milestoneFlash = Math.max(0, milestoneFlash - dt);
    for (var hi = 0; hi < 2; hi++) {
      if (goalHit[hi] > 0) goalHit[hi] = Math.max(0, goalHit[hi] - dt * 2.6);
      if (goalFlash[hi] > 0) goalFlash[hi] = Math.max(0, goalFlash[hi] - dt);
      if (goalieSave[hi] > 0) goalieSave[hi] = Math.max(0, goalieSave[hi] - dt * 1.4);
    }
    for (var pui = popups.length - 1; pui >= 0; pui--) {
      popups[pui].life -= dt; popups[pui].y -= dt * 14;
      if (popups[pui].life <= 0) popups.splice(pui, 1);
    }
    if (puck.cooldown > 0) puck.cooldown = Math.max(0, puck.cooldown - dt);

    var creaseTop = Math.max(minY, midY - 12), creaseBot = Math.min(maxY, midY + 12);
    for (var g = 0; g < goalies.length; g++) {
      var gl = goalies[g];
      /* 门将反应延迟：跟踪 ~0.22s 前的冰球 y（采样保持），横传死角可以被打进 */
      gl.memoT = (gl.memoT || 0) + dt;
      if (gl.memoT >= 0.3) { gl.memoT = 0; gl.memoY = puck.y; }
      if (!faceoffPending) gl.y += (clamp(gl.memoY === undefined ? puck.y : gl.memoY, creaseTop, creaseBot) - gl.y) * Math.min(1, dt * 3.2);
      gl.phase += dt * 1.8;
    }

    for (var i = 0; i < skaters.length; i++) {
      var s = skaters[i], tx = puck.x, ty = puck.y;
      var atkGoalX = s.team === 0 ? rightGoalX - 20 : leftGoalX + 20;
      if (s.shotTimer > 0) s.shotTimer = Math.max(0, s.shotTimer - dt);
      if (faceoffPending) {
        if (s.team === celebrationTeam) {
          tx = puck.x + (celebrationTeam === 0 ? -24 : 24);
          ty = midY + (s.role === 0 ? -12 : 12);
        } else {
          tx = w * 0.5 + (s.team === 0 ? -24 : 24);
          ty = midY + (s.role === 0 ? -14 : 14);
        }
      } else if (puck.owner === s) { tx = atkGoalX; ty = midY + Math.sin(t * 2.4 + s.role * 1.9) * Math.min(18, (maxY - minY) * 0.34); }
      else if (s.role === 1) { tx = puck.x + (s.team === 0 ? -36 : 36); ty = puck.y + (puck.y > midY ? -18 : 18); }
      var dx = tx - s.x, dy = ty - s.y, dist = Math.hypot(dx, dy) || 1;
      var maxSpd = faceoffPending ? 36 : (puck.owner === s ? 64 : 76), ax = (dx / dist) * maxSpd, ay = (dy / dist) * maxSpd;
      for (var j = 0; j < skaters.length; j++) {
        if (i === j) continue;
        var ox = s.x - skaters[j].x, oy = s.y - skaters[j].y, od = Math.hypot(ox, oy);
        if (od > 0.2 && od < 42) { ax += (ox / od) * 72; ay += (oy / od) * 72; }
      }
      var pvx = s.vx, pvy = s.vy;
      s.vx += (ax - s.vx) * Math.min(1, dt * 4.2); s.vy += (ay - s.vy) * Math.min(1, dt * 4.2);
      s.x = clamp(s.x + s.vx * dt, leftGoalX + 26, rightGoalX - 26);
      s.y = clamp(s.y + s.vy * dt, minY, maxY);
      var spd = Math.hypot(s.vx, s.vy);
      s.turn = spd > 1 ? ((s.vx * (s.vy - pvy) - s.vy * (s.vx - pvx)) / Math.max(spd, 6) / dt) : 0;
      if (spd > 4) s.yaw = V.EU(s.yaw, V.TU(s.vx, s.vy), Math.min(1, dt * 8));
      s.phase += dt * (2 * Math.PI * 1.45);
      if (spd > 10) {
        var nx = Math.cos(s.yaw), ny = Math.sin(s.yaw), fs = Math.sin(s.phase);
        var oL = 2 + 1.3 * Math.max(0, fs), oR = 2 + 1.3 * Math.max(0, -fs);
        var lp = s.trailL.length ? s.trailL[s.trailL.length - 1] : null;
        if (!lp || Math.hypot(s.x - lp.x, s.y - lp.y) >= 3.2) {
          s.trailL.push({ x: s.x - nx * oL, y: s.y - ny * oL, life: 1.0, alpha: 0.55 + 0.45 * Math.max(0, fs) });
          s.trailR.push({ x: s.x + nx * oR, y: s.y + ny * oR, life: 1.0, alpha: 0.55 + 0.45 * Math.max(0, -fs) });
          if (s.trailL.length > 22) s.trailL.shift();
          if (s.trailR.length > 22) s.trailR.shift();
        }
      }
      if (Math.hypot(s.vx - pvx, s.vy - pvy) > Math.max(1.8, dt * 130) && rng() < 0.58) spawnSpray(s.x, s.y, s.vx, s.vy, 2);
      for (var tl = s.trailL.length - 1; tl >= 0; tl--) { s.trailL[tl].life -= dt * (1 / 1.5); if (s.trailL[tl].life <= 0) s.trailL.splice(tl, 1); }
      for (var tr = s.trailR.length - 1; tr >= 0; tr--) { s.trailR[tr].life -= dt * (1 / 1.5); if (s.trailR[tr].life <= 0) s.trailR.splice(tr, 1); }

      if (!faceoffPending) {
        if (puck.owner === null && puck.cooldown <= 0 && Math.hypot(puck.x - s.x, puck.y - s.y) < 16) puck.owner = s;
        else if (puck.owner === s) {
          puck.x = s.x - Math.sin(s.yaw) * 10; puck.y = s.y + Math.cos(s.yaw) * 8;
          if (Math.abs(atkGoalX - s.x) < Math.max(76, (rightGoalX - leftGoalX) * 0.36) && rng() < dt * (overtime ? 2.6 : 2.1)) {
            /* 射门瞄准门内 ±20（门嘴 ±12），配合门将 dt*3.6 的跟踪延迟，死角球可破门 */
            var sdx = atkGoalX - puck.x, sdy = (midY + (rng() - 0.5) * 48) - puck.y, sd = Math.hypot(sdx, sdy) || 1;
            puck.vx = (sdx / sd) * 195; puck.vy = (sdy / sd) * 195; puck.owner = null; puck.cooldown = 0.6; s.shotTimer = 0.65; /* 射门热球 0.6s 内不可被中途抢断，由门将决定扑救或进球 */
            emitEvent("shot", { team: s.team, overtime: overtime === 1 });
            spawnSpray(puck.x, puck.y, puck.vx, puck.vy, 6);
          }
        }
      }
    }

    if (!faceoffPending && puck.owner === null) {
      puck.vx *= Math.pow(0.42, dt); puck.vy *= Math.pow(0.42, dt);
      /* 快物体分步：每子步 ≤4px，慢帧不穿门柱／不穿守门员 */
      var sp0 = Math.hypot(puck.vx, puck.vy), nSub = Math.max(1, Math.min(6, Math.ceil((sp0 * dt) / 4))), sdt = dt / nSub;
      for (var sub = 0; sub < nSub && !faceoffPending; sub++) {
        puck.x += puck.vx * sdt; puck.y += puck.vy * sdt;
        if (puck.y < minY) { puck.y = minY; puck.vy = Math.abs(puck.vy) * 0.8; }
        if (puck.y > maxY) { puck.y = maxY; puck.vy = -Math.abs(puck.vy) * 0.8; }
        for (var k = 0; k < goalies.length; k++) {
          var gk = goalies[k];
          if (Math.hypot(puck.x - gk.x, puck.y - gk.y) < 8) {
            puck.vx = (gk.team === 0 ? 1 : -1) * (96 + rng() * 44);
            puck.vy = (rng() - 0.5) * 84; puck.cooldown = 0.20; goalieSave[k] = 1.0;
            emitEvent("save", { team: gk.team });
            spawnSpray(puck.x, puck.y, puck.vx, puck.vy, 6);
          }
        }
        var inMouth = Math.abs(puck.y - midY) <= 14;
        if (puck.x <= leftGoalX + 6) {
          if (inMouth) triggerGoal(0, leftGoalX, midY);
          else { puck.x = leftGoalX + 8; puck.vx = Math.abs(puck.vx) * 0.8; }
        } else if (puck.x >= rightGoalX - 6) {
          if (inMouth) triggerGoal(1, rightGoalX, midY);
          else { puck.x = rightGoalX - 8; puck.vx = -Math.abs(puck.vx) * 0.8; }
        }
      }
    }
    for (var pi = particles.length - 1; pi >= 0; pi--) {
      var pt = particles[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 52 * dt; pt.life -= dt;
      if (pt.life <= 0) particles.splice(pi, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var pal = V.SV[dark ? "dark" : "light"], cg = V.computeCg(w, h);
    tracks.length = 0; shotLines.length = 0;
    for (var s = 0; s < skaters.length; s++) {
      var sk = skaters[s];
      for (var i = 1; i < sk.trailL.length; i++) tracks.push({ x0: sk.trailL[i - 1].x, y0: sk.trailL[i - 1].y, x1: sk.trailL[i].x, y1: sk.trailL[i].y, opacity: sk.trailL[i].alpha * Math.ceil(sk.trailL[i].life * 4) / 4 * 0.95, If: 0.85 });
      for (var j = 1; j < sk.trailR.length; j++) tracks.push({ x0: sk.trailR[j - 1].x, y0: sk.trailR[j - 1].y, x1: sk.trailR[j].x, y1: sk.trailR[j].y, opacity: sk.trailR[j].alpha * Math.ceil(sk.trailR[j].life * 4) / 4 * 0.95, If: 0.85 });
    }
    var entities = [], pParts = [], glows = [];
    if (goalies.length === 2) {
      var lh = goalHit[0], rh = goalHit[1];
      for (var gf = 0; gf < 2; gf++) {
        if (goalFlash[gf] > 0) {
          var pulse = 0.45 + 0.55 * Math.abs(Math.sin(t * 16));
          glows.push({ pos: { x: goalies[gf].goalX, y: h * 0.62, z: 0 }, Nja: 28 * cg, color: milestoneFlash > 0 ? "rgba(255,212,92,0.72)" : "rgba(255,78,66,0.68)", opacity: clamp(goalFlash[gf], 0, 1) * pulse, space: "ice" });
          glows.push({ pos: { x: goalies[gf].goalX, y: h * 0.62, z: 14 * cg }, Nja: 15 * cg, color: milestoneFlash > 0 ? "#ffd45c" : "#ff5a4c", opacity: clamp(goalFlash[gf], 0, 1) * pulse * 0.75, space: "air" });
        }
      }
      entities.push({
        id: "ice-hockey:net-P", pos: { x: goalies[0].goalX, y: h * 0.62, z: 0 }, sd: Math.PI * 0.5, aK: 1.3, Bh: -1,
        Q2: Math.abs(lh) <= 0.001 ? "rink-goal-L" : undefined,
        parts: [{ id: "goal", model: EFe, scale: Math.abs(lh) > 0.001 ? { x: 1 + lh * 0.04, y: 1 + lh * 0.26, z: 1 - lh * 0.05 } : undefined, pitch: -lh * 0.08 }]
      });
      entities.push({
        id: "ice-hockey:net-Q", pos: { x: goalies[1].goalX, y: h * 0.62, z: 0 }, sd: -Math.PI * 0.5, aK: 1.3, Bh: -1,
        Q2: Math.abs(rh) <= 0.001 ? "rink-goal-R" : undefined,
        parts: [{ id: "goal", model: EFe, scale: Math.abs(rh) > 0.001 ? { x: 1 + rh * 0.04, y: 1 + rh * 0.26, z: 1 - rh * 0.05 } : undefined, pitch: -rh * 0.08 }]
      });
      for (var gi = 0; gi < goalies.length; gi++) entities.push(makeGoalie(goalies[gi], gi));
    }
    for (var si = 0; si < skaters.length; si++) entities.push(makeSkater(skaters[si], puck.owner === skaters[si], si));
    var pSpd = Math.hypot(puck.vx, puck.vy);
    entities.push({ id: "ice-hockey:puck", pos: { x: puck.x, y: puck.y, z: 0 }, sd: t * 5.2, aK: 1.05, layer: "ground", parts: [{ id: "puck", model: PUCK }] });
    if (puck.owner === null && pSpd > 110) {
      var tl2 = clamp(pSpd * 0.055, 6, 16) * cg, dx = puck.vx / pSpd, dy = puck.vy / pSpd;
      shotLines.push({ from: { x: puck.x - dx * tl2, y: puck.y - dy * tl2, z: 0.4 }, to: { x: puck.x - dx * 1.5, y: puck.y - dy * 1.5, z: 0.4 }, color: pal.kOb, If: 1.3, opacity: clamp((pSpd - 110) / 160, 0.25, 0.75), layer: "ground" });
    }
    /* Breath puffs ($Fe) on skaters */
    var thawFade = opts2 && opts2.thawP > 0.001 ? clamp(1 - opts2.thawP * 1.4, 0, 1) : 1;
    function iceUnderlay(uCtx, isDark) {
      var cx = Math.round(w * 0.5), cy = Math.round(h * 0.62 * V.TV.Cu);
      var lGx = goalies.length === 2 ? goalies[0].goalX : cx - 120;
      var rGx = goalies.length === 2 ? goalies[1].goalX : cx + 120;
      var bOff = Math.round((rGx - lGx) * 0.22);
      uCtx.fillStyle = isDark ? "rgba(214,82,70,0.20)" : "rgba(198,64,54,0.18)";
      uCtx.fillRect(cx - 1, 18, 2, h - 24);
      uCtx.fillStyle = isDark ? "rgba(86,162,226,0.18)" : "rgba(48,122,190,0.18)";
      uCtx.fillRect(cx - bOff, 18, 2, h - 24);
      uCtx.fillRect(cx + bOff, 18, 2, h - 24);
      if (typeof uCtx.ellipse === "function" && typeof uCtx.stroke === "function") {
        uCtx.strokeStyle = isDark ? "rgba(130,196,236,0.18)" : "rgba(56,126,184,0.18)";
        uCtx.lineWidth = 1.5;
        uCtx.beginPath(); uCtx.ellipse(cx, cy, 20, 14, 0, 0, Math.PI * 2); uCtx.stroke();
        uCtx.strokeStyle = isDark ? "rgba(214,82,70,0.22)" : "rgba(198,64,54,0.2)";
        uCtx.beginPath(); uCtx.ellipse(lGx + 4, cy, 12, 11, 0, -Math.PI * 0.5, Math.PI * 0.5); uCtx.stroke();
        uCtx.beginPath(); uCtx.ellipse(rGx - 4, cy, 12, 11, 0, Math.PI * 0.5, Math.PI * 1.5); uCtx.stroke();
      }
    }
    var out = { entities: entities, lines: shotLines, tracks: tracks, particles: pParts, glows: glows, iceUnderlay: iceUnderlay };
    for (var bi = 0; bi < entities.length; bi++) {
      var ent = entities[bi];
      if (ent.id.indexOf("skater-") < 0 && ent.id.indexOf("goalie-") < 0) continue;
      var period = 2.0 + (bi % 3) * 0.3, phase = bi * 0.65, q = Math.floor((t - phase) / period), f0 = q * period + phase;
      if (t - f0 >= 0 && t - f0 < 0.95) {
        var hp = V.queryAttach(ent, "head", BREATH_ANCH, cg);
        if (hp) V.IU({ Pt: t, JJ: f0, eM: 0.95, count: 2, seed: V.BU(seed, bi * 7919 + q), emit: function (u, age, pr, rng2) {
          var dr = 2.4 + rng2() * 1.6;
          pParts.push({ pos: { x: hp.x + (rng2() - 0.3) * 1.6 * cg + age * dr * 0.8, y: hp.y + (rng2() - 0.5) * 1.2 * cg, z: hp.z + age * (3.2 + u * 1.1) * cg }, bt: (1.3 + pr * 1.7 + u * 0.3) * cg, color: pal.xUa, opacity: (1 - pr) * (1 - pr) * 0.95, shape: "circle", layer: "actor" });
        } });
      }
    }
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pt.color || pal.fF, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.95, shape: "pixel", layer: "actor" });
    }
    V.drawFrame(ctx, out, w, h, dark, dpr || 2, opts2);
    if (thawFade > 0.02 && typeof V.drawPixelText === "function") {
      var sbX = Math.round(w * 0.5), sbY = 6;
      ctx.save();
      ctx.globalAlpha = thawFade;
      ctx.fillStyle = dark ? "rgba(6,18,30,0.62)" : "rgba(255,255,255,0.68)";
      V.KU(ctx, sbX - 21, sbY - 2, 42, 11, 3, 2);
      if (typeof ctx.fill === "function") ctx.fill();
      ctx.restore();
      V.drawPixelText(ctx, String(Math.min(99, scores[0])), sbX - 10, sbY + 1, 1.35, "#ff7a64", 0.95 * thawFade);
      V.drawPixelText(ctx, ":", sbX, sbY + 1, 1.35, dark ? "#cde6f5" : "#244763", 0.85 * thawFade);
      V.drawPixelText(ctx, String(Math.min(99, scores[1])), sbX + 10, sbY + 1, 1.35, "#59c4cb", 0.95 * thawFade);
      for (var pi2 = 0; pi2 < popups.length; pi2++) {
        var pop = popups[pi2];
        V.drawPixelText(ctx, "+1", pop.x, pop.y, 1.5, pop.color, clamp(pop.life / pop.maxLife, 0, 1) * thawFade);
      }
    }
  }

  /* dispose：释放尾迹／粒子／弹幕等数组与对 ctx 的引用；场景内无全局计时器，直接清账即可 */
  function dispose() {
    if (disposed) return;
    disposed = true;
    skaters = []; goalies = []; particles = []; popups = []; shotLines = []; tracks = [];
    puck.owner = null; puck.vx = 0; puck.vy = 0;
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    actorCount: function () { return disposed ? 0 : skaters.length + goalies.length + 1; }
  };
}
