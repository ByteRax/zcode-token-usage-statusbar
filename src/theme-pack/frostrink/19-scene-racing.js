/* FrostRink Ice Racing mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: racing 36s/60fps):
 *   - story: 三辆原创小车发车 -> 椭圆弯道漂移 -> 超车 -> 冲线领奖 (grid/start/race/finish/podium)
 *   - proof: 依检查点顺序计圈（cp1->cp2->cp3->lap 每车独立序，事件流可复算）；
 *     侧滑可回正（drift 后 3.5s 内 grip，径向偏移始终钳在赛道半宽内）
 *   - preview action: requestAction("launch") 发车（绿灯视觉提示 + 全场助推，不出声）
 *   - substep-free time-parametric motion (角度推进)，drift 径向弹簧阻尼回正；
 *     particles life-capped; render 纯读 */
function zuFrostRinkCreateRacingScene(opts) {
  var V = zuFrVoxel, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 19, SCENE_TAG = "racing", CYCLE = 36, TAU = Math.PI * 2;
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
  var sessionSeed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261230;
  var round = opts && Number.isFinite(opts.round) ? (opts.round >>> 0) : 0;
  var seed = frHash3(sessionSeed, SCENE_ID, round);
  var rng = frRng(seed);
  var w = 640, h = 104, t = 0, disposed = false, eventSeq = 0;
  var phase = "grid", phaseT = 0; /* grid(0-3) -> race(3-27) -> finish(27-31) -> podium(31-36) -> wrap */
  var cx = 320, cy = 62, rx = 230, ry = 27, hw = 6;
  var cars = [], confetti = [], leader = -1, lastOvertakeT = -9, boostK = 0, podiumOrder = null;
  /* 预览动作：去抖 + 排到下一个有效时点（race 段）+ 可取消 */
  var ACTION_NAME = "launch", ACTION_CD = 3, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* —— 原创小车（座舱＋车壳＋冰刀），三色 —— */
  var CAR_BASE = { id: "race_car_0", aK: 1.25, Dd: { B: "#bf4a3e", R: "#8e2f28", G: "#2e3640", W: "#eef2f5", E: "#10141c", S: "#9fd0ea" }, Le: [mu("..WWWW..", ".BBBBBB.", "BBRGGRRB", "BBRGGRBB", "BBBBBBBB", ".S....S."), mu("..WWWW..", ".WEEEEW.", "BBRGGRRB", "BBRGGRBB", "BBBBBBBB", ".S....S.")], ef: { x: 4, y: 2.5, z: 0 } };
  /* 两行同形：上行无车窗（车顶），下行带风挡——用 6 行叠出体积 */
  CAR_BASE.Le = [
    mu("..WWWW.."),
    mu(".BBBBBB."),
    mu("BBRGGRRB"),
    mu("BBRGGRBB"),
    mu("BBBBBBBB"),
    mu(".S....S.")
  ];
  var CAR_COLS = [{ B: "#bf4a3e", R: "#8e2f28" }, { B: "#2e5c62", R: "#1d3d42" }, { B: "#cc9d45", R: "#96732f" }];
  var CARS = CAR_COLS.map(function (c, i) {
    return V.cloneModel(CAR_BASE, "race_car_" + i, "Ice racer " + i, c);
  });
  var MARSHAL = { id: "race_marshal", aK: 1.25, Dd: { P: "#d2703b", B: "#2e3640", E: "#10141c" }, Le: [mu("..PP..", ".PPPP.", ".BBBB.", ".BBBB.", "..BB..")], ef: { x: 3, y: 2.5, z: 0 } };
  var CREW = { id: "race_crew", aK: 1.25, Dd: { P: "#cc9d45", B: "#5d4b3f", E: "#10141c" }, Le: [mu("..PP..", ".PPPP.", ".BBBB.", ".BBBB.", "..BB..")], ef: { x: 3, y: 2.5, z: 0 } };

  function makeCar(i) {
    return {
      idx: i, model: CARS[i],
      a: -0.10 - i * 0.035, aPrev: -0.10 - i * 0.035,
      r: 0, rV: 0, laps: 0, cpNext: 1,
      drifting: false, base: 1 + (i === 0 ? 0.045 : i === 1 ? 0 : -0.03),
      ph: frRng(frHash3(seed, 101 + i, 0))() * TAU,
      spd: 0, finishedPos: i
    };
  }
  function resetRace() {
    cars = [];
    for (var i = 0; i < 3; i++) cars.push(makeCar(i));
    leader = -1; lastOvertakeT = -9; confetti = [];
  }
  function project() {
    cx = Math.round(w * 0.52); cy = Math.round(h * 0.60);
    rx = Math.round(w * 0.36); ry = Math.round(Math.min(h * 0.26, rx * 0.45));
    hw = Math.max(3.5, Math.round(h * 0.07));
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    project();
    if (!cars.length) resetRace();
  }
  function resize(nextW, nextH) { /* 只重投影，圈数／检查点序／计时全保留 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh; project();
  }

  function pathAt(a, r) {
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) + (r || 0) };
  }
  function tangentAt(a) {
    var vx = -rx * Math.sin(a), vy = ry * Math.cos(a);
    var sp = Math.hypot(vx, vy) || 1;
    return { x: vx / sp, y: vy / sp, sp: sp };
  }
  function standings() {
    var order = cars.slice().sort(function (p, q) { return (q.laps + q.a / TAU) - (p.laps + p.a / TAU); });
    return order;
  }
  function spray(x, y, n) {
    for (var i = 0; i < n; i++) {
      if (confetti.length >= 40 && phase !== "podium") break;
      if (confetti.length >= 64) break;
      confetti.push({ x: x, y: y, vx: (rng() - 0.5) * 46, vy: (rng() - 0.5) * 14, z: 0.7, vz: 12 + rng() * 16, life: 0.4 + rng() * 0.3, maxLife: 0.7, bt: rng() < 0.5 ? 1.7 : 1.2, color: rng() < 0.5 ? "#e6f2fa" : "#ffe2a6" });
    }
  }

  function requestAction(name) { /* 发车：去抖、排到下一个有效时点（race 段）、可取消 */
    if (disposed || name !== ACTION_NAME) return false;
    if (actionPending || actionCd > 0) return false;
    actionPending = true;
    return true;
  }
  function cancelAction() {
    if (disposed || !actionPending) return false;
    actionPending = false;
    return true;
  }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt; phaseT += dt;
    if (actionCd > 0) actionCd -= dt;
    if (boostK > 0) boostK -= dt;
    var started = phase === "race" || phase === "finish" || phase === "podium";

    if (phase === "grid") {
      if (phaseT >= 3) {
        phase = "race"; phaseT = 0;
        emitEvent("start", { cars: 3 });
        for (var s0 = 0; s0 < 3; s0++) spray(pathAt(cars[s0].a, cars[s0].r).x, pathAt(cars[s0].a, cars[s0].r).y, 4);
      }
    } else if (phase === "race") {
      /* 有效时点执行发车动作（race 段，出发 0.4s 后） */
      if (actionPending && phaseT > 0.4) {
        actionPending = false; actionCd = ACTION_CD; boostK = 2.5;
        emitEvent("action", { action: ACTION_NAME, green: true });
        spray(pathAt(0, 0).x, pathAt(0, 0).y, 10);
      }
      if (phaseT >= 24) {
        phase = "finish"; phaseT = 0;
        var order = standings();
        for (var fi = 0; fi < 3; fi++) cars[order[fi].idx].finishedPos = fi;
        podiumOrder = [order[0].idx, order[1].idx, order[2].idx];
        emitEvent("finish", { order: podiumOrder, laps: [order[0].laps, order[1].laps, order[2].laps] });
      }
    } else if (phase === "finish") {
      if (phaseT >= 2.5) {
        phase = "podium"; phaseT = 0;
        emitEvent("podium", { order: podiumOrder || [0, 1, 2] });
        for (var ci = 0; ci < 26; ci++) {
          if (confetti.length >= 64) break;
          confetti.push({ x: cx + (rng() - 0.5) * rx, y: cy + (rng() - 0.5) * ry * 1.6, vx: (rng() - 0.5) * 30, vy: (rng() - 0.5) * 20, z: 4 + rng() * 8, vz: -6 - rng() * 10, life: 1.2 + rng() * 0.6, maxLife: 1.8, bt: rng() < 0.5 ? 1.8 : 1.2, color: ["#ffe2a6", "#8ec8f0", "#ff8a73"][ci % 3] });
        }
      }
    } else if (phase === "podium") {
      if (phaseT >= 6.5) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("roundStart", { round: round });
        phase = "grid"; phaseT = 0;
        resetRace();
        podiumOrder = null;
      }
    }

    var raceOn = phase === "race";
    for (var i = 0; i < cars.length; i++) {
      var c = cars[i];
      c.aPrev = c.a;
      /* 速度：基础差 + 节奏正弦（不同相位保证超车）+ 橡皮筋 + 发车助推 */
      var pace = 1 + 0.14 * Math.sin(t * 0.55 + c.ph);
      var rubber = raceOn ? (1 - (c.laps + (c.a % TAU) / TAU) / 6) * 0.06 : 0;
      var slowK = phase === "grid" ? 0 : phase === "finish" ? clamp(1 - phaseT / 2, 0.25, 1) : phase === "podium" ? 0 : 1;
      var v = w * 0.155 * c.base * pace * (1 + rubber) * slowK * (boostK > 0 && raceOn ? 1.35 : 1);
      c.spd = v;
      if (v > 0.01) c.a += (v / Math.max(20, tangentAt(c.a).sp)) * dt;
      /* 弯道漂移：曲率大处（长轴端）注入侧向力，弹簧阻尼回正（侧滑可回正） */
      var curve = Math.abs(Math.cos(c.a));
      var gust = Math.sin(t * 1.35 + c.ph * 2.1) * 0.6 + Math.sin(t * 2.9 + c.ph) * 0.4;
      var force = started && slowK > 0.5 ? curve * gust * 9 : 0;
      c.rV += (force - c.rV * 3.1 - c.r * 2.3) * dt;
      c.r = clamp(c.r + c.rV * dt, -hw * 0.95, hw * 0.95);
      /* 检查点按 1->2->3->冲线 序推进；只有整序越过冲线才计圈。
       * finish 段车辆仍在滑行，过线照记（否则压线圈丢失会破坏 cp 序） */
      var stepAng = c.a - c.aPrev;
      if (stepAng > 0 && (raceOn || phase === "finish" || phase === "grid")) {
        var b0 = Math.floor(c.aPrev / (Math.PI / 2)) + 1, b1 = Math.floor(c.a / (Math.PI / 2));
        for (var b = b0; b <= b1; b++) {
          var idx = ((b % 4) + 4) % 4;
          if (idx === 0) {
            if (c.cpNext === 0) {
              c.cpNext = 1; c.laps++;
              emitEvent("lap", { car: c.idx, lap: c.laps, orderOk: true });
            }
          } else if (idx === c.cpNext) {
            c.cpNext = (idx + 1) % 4;
            emitEvent("checkpoint", { car: c.idx, cp: idx });
          }
        }
      }
      /* 侧滑→回正事件对（越阈触发而非时间相等） */
      if (!c.drifting && Math.abs(c.r) > hw * 0.62 && started) {
        c.drifting = true;
        emitEvent("drift", { car: c.idx, off: Math.round(c.r * 100) / 100, hw: hw });
        spray(pathAt(c.a, c.r).x, pathAt(c.a, c.r).y, 5);
      } else if (c.drifting && Math.abs(c.r) < hw * 0.18) {
        c.drifting = false;
        emitEvent("grip", { car: c.idx, off: Math.round(c.r * 100) / 100 });
      }
      if (c.drifting && rng() < dt * 14) spray(pathAt(c.a, c.r).x, pathAt(c.a, c.r).y, 1);
    }
    /* 超车：领头车变化（去抖 1.2s） */
    if (raceOn) {
      var ord = standings(), lead = ord[0].idx;
      if (leader === -1) leader = lead;
      else if (lead !== leader && t - lastOvertakeT > 1.2) {
        emitEvent("overtake", { from: leader, to: lead });
        leader = lead; lastOvertakeT = t;
      }
    }
    for (var pi = confetti.length - 1; pi >= 0; pi--) {
      var pt = confetti[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 30 * dt; pt.life -= dt;
      if (pt.life <= 0) confetti.splice(pi, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h);
    var entities = [], pParts = [], glows = [];
    for (var i = 0; i < cars.length; i++) {
      var c = cars[i], p = pathAt(c.a, c.r), tan = tangentAt(c.a);
      var lean = clamp(-c.rV * 0.05, -0.4, 0.4);
      entities.push({
        id: "racing:car-" + c.idx, pos: { x: p.x, y: p.y, z: 0.4 },
        sd: V.TU(tan.x, tan.y), ig: lean, aK: 1.25, scale: 0.85,
        parts: [{ id: "body", model: c.model }]
      });
    }
    /* 发车旗手（窄屏保留）与维修站技师（宽屏配角） */
    var mPos = pathAt(0, hw + 8);
    entities.push({ id: "racing:marshal", pos: { x: mPos.x + 6, y: mPos.y + 2, z: 0 }, sd: V.TU(1, 0.4), aK: 1.25, scale: 0.7, parts: [{ id: "body", model: MARSHAL }] });
    if (w >= 520) {
      entities.push({ id: "racing:crew-0", pos: { x: cx - rx * 0.3, y: cy - 3, z: 0 }, sd: V.TU(1, 0), aK: 1.25, scale: 0.62, parts: [{ id: "body", model: CREW }] });
      entities.push({ id: "racing:crew-1", pos: { x: cx - rx * 0.3 + 14, y: cy + 3, z: 0 }, sd: V.TU(1, 0), aK: 1.25, scale: 0.62, parts: [{ id: "body", model: CREW }] });
    }
    for (var pi = 0; pi < confetti.length; pi++) {
      var pt = confetti[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pt.color, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.95, shape: "pixel", layer: "actor" });
    }
    if (boostK > 0) glows.push({ pos: { x: pathAt(0, 0).x, y: pathAt(0, 0).y, z: 0 }, Nja: 22 * cg, color: "rgba(120,224,140,0.5)", opacity: clamp(boostK, 0, 1) * 0.8, space: "ice" });
    function iceUnderlay(uCtx, isDark) {
      var line = isDark ? "rgba(176,226,252,0.2)" : "rgba(42,98,142,0.22)";
      uCtx.strokeStyle = line; uCtx.lineWidth = 1.25;
      uCtx.beginPath();
      if (typeof uCtx.ellipse === "function") uCtx.ellipse(cx, cy, rx + hw, ry + hw * 0.8, 0, 0, TAU);
      else uCtx.rect(cx - rx - hw, cy - ry - hw, (rx + hw) * 2, (ry + hw) * 2);
      uCtx.stroke();
      uCtx.beginPath();
      if (typeof uCtx.ellipse === "function") uCtx.ellipse(cx, cy, Math.max(2, rx - hw), Math.max(2, ry - hw * 0.8), 0, 0, TAU);
      uCtx.stroke();
      /* 起终点线 */
      var s0 = pathAt(0, -hw), s1 = pathAt(0, hw);
      uCtx.strokeStyle = isDark ? "rgba(240,248,255,0.4)" : "rgba(255,255,255,0.8)";
      uCtx.beginPath(); uCtx.moveTo(s0.x, s0.y); uCtx.lineTo(s1.x, s1.y); uCtx.stroke();
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, glows: glows, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cars = []; confetti = [];
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : (w >= 520 ? 6 : 4); }
  };
}
