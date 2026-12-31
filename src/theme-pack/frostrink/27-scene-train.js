/* FrostRink Polar Express Loop mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: train 34s/24fps):
 *   - story: 沿冰面边缘行驶 -> 进站 -> 停车卸货 -> 载客装礼物 -> 鸣笛发车（每轮一圈回环）
 *   - proof: 弧长采样保持车厢间距（车厢弧位 = 机车弧位 - k*gap，spacing 事件携带
 *     未回绕弧位数组，差恒等于 gap；弦距 ≤ 弧距且不换位）和到站顺序
 *     （每轮恰好一次 depart->arrive->unload->board->whistle，round 单调）
 *   - setWind(w)（IF-v2 §I）：风向平滑接入，行驶段烟迹随风向漂移（视觉）
 *   - preview action: requestAction("whistle") 鸣笛视觉提示（蒸汽环＋弧光，不出声）
 *   - smoke particles life-capped (<=36, <=2.2s); render 纯读 */
function zuFrostRinkCreateTrainScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 27, SCENE_TAG = "train", TAU = Math.PI * 2;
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
  var phase = "run", phaseT = 0; /* run(0-RUN_T) -> dwell: arrive/unload/board/whistle -> depart=round wrap */
  var RUN_T = 24, DWELL_T = 10;
  /* 弧长参数化闭环轨道：左直线中点为车站，s 从左上角弧起点顺时针累计 */
  var xL = 20, xR = 620, yT = 40, yB = 96, rc = 12, LEN = 700, stationS = 300, gap = 24;
  var segs = [];
  var runU = 0, runVc = 30, runTa = 2, unitsTotal = 3;
  var smoke = [], smokeAcc = 0, windK = 0, windTarget = 0;
  var passengers = [], dwellStep = 0, spacingDone = false;
  /* 预览动作：去抖 + 排到下一个有效时点（进站停靠后即刻）+ 可取消 */
  var ACTION_NAME = "whistle", ACTION_CD = 3, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* —— 造型 —— */
  var LOCO = { id: "tr_loco", aK: 1.25, Dd: { B: "#bf4a3e", D: "#8e2f28", F: "#2e3640", G: "#f0b05a", W: "#eef2f5", E: "#10141c" }, Le: [
    mu("....F...", "...FF...", "...FF..."),
    mu(".BBBBB..", "BBBBBBB.", "BBBBBBB.", "BBBBBBB."),
    mu(".BEEEW..", "BEEEEEB.", "BBBBBBB.", "DDDDDDD."),
    mu(".BBBBB..", "BBBBBBB.", "GG.GG.G.", "DDDDDDD.")
  ], ef: { x: 4, y: 2, z: 0 } };
  var CAR = { id: "tr_car", aK: 1.25, Dd: { B: "#2e5c62", D: "#1d3d42", G: "#f0b05a", R: "#bf4a3e", W: "#eef2f5" }, Le: [
    mu(".BBBBBB.", "BRRGGRB.", "BRGGGRB.", "BRRGGRB.", "BBBBBBBB", "D.D.D.D."),
    mu(".BBBBBB.", "BRRGGRB.", "BRGGGRB.", "BRRGGRB.", "BBBBBBBB", "D.D.D.D.")
  ], ef: { x: 4, y: 2, z: 0 } };
  var PENG = { id: "tr_peng", aK: 1.25, Dd: { K: "#232a36", W: "#eef2f5", O: "#e89236", S: "#bf4a3e", E: "#10141c" }, Le: [
    mu("..OO.OO.", ".KKKKKK.", "KWWWWWWK", "KWWWWWWK", ".SSSSSS.", "KWWOOWWK", "..KKKK..")
  ], ef: { x: 3.5, y: 1, z: 0 } };
  var LAMP = { id: "tr_lamp", aK: 1.0, Dd: { P: "#5d4b3f", L: "#ffe2a6" }, Le: [mu("LL", "LL", ".P.", ".P.", ".P.")], ef: { x: 1, y: 1, z: 0 } };
  var GIFT = { id: "tr_gift", aK: 1.0, Dd: { R: "#bf4a3e", B: "#f0b05a" }, Le: [mu(".RRR.", "RBBBR", "RRRRR")], ef: { x: 2.5, y: 1.5, z: 0 } };

  function buildPath() {
    var mx = Math.max(10, Math.round(w * 0.06));
    xL = mx; xR = w - mx;
    yT = Math.max(24, Math.round(h * 0.4)); yB = h - 8;
    rc = clamp(Math.min(xR - xL, yB - yT) * 0.2, 2, 24);
    rc = Math.min(rc, (xR - xL) * 0.45, (yB - yT) * 0.45);
    var lTop = Math.max(0.5, (xR - rc) - (xL + rc));
    var lSide = Math.max(0.5, (yB - rc) - (yT + rc));
    var lArc = Math.PI * 0.5 * rc;
    segs = [
      { k: "t", x0: xL + rc, y0: yT, x1: xR - rc, y1: yT, len: lTop },                                  /* 顶边 → */
      { k: "a", cx: xR - rc, cy: yT + rc, a0: -Math.PI * 0.5, a1: 0, len: lArc },                        /* 右上 */
      { k: "t", x0: xR, y0: yT + rc, x1: xR, y1: yB - rc, len: lSide },                                  /* 右边 ↓ */
      { k: "a", cx: xR - rc, cy: yB - rc, a0: 0, a1: Math.PI * 0.5, len: lArc },                         /* 右下 */
      { k: "t", x0: xR - rc, y0: yB, x1: xL + rc, y1: yB, len: lTop },                                   /* 底边 ← */
      { k: "a", cx: xL + rc, cy: yB - rc, a0: Math.PI * 0.5, a1: Math.PI, len: lArc },                   /* 左下 */
      { k: "t", x0: xL, y0: yB - rc, x1: xL, y1: yT + rc, len: lSide },                                  /* 左边 ↑（车站） */
      { k: "a", cx: xL + rc, cy: yT + rc, a0: Math.PI, a1: Math.PI * 1.5, len: lArc }                    /* 左上 */
    ];
    LEN = 0;
    for (var i = 0; i < segs.length; i++) { segs[i].s0 = LEN; LEN += segs[i].len; }
    stationS = segs[6].s0 + segs[6].len * 0.5;
    gap = clamp(w * 0.045, 8, 26);
  }
  /* 弧长采样：s ∈ [0,LEN) → 世界坐标＋切线（车厢 = 机车弧位 - k*gap，间距恒定） */
  function pathAt(s) {
    s = ((s % LEN) + LEN) % LEN;
    for (var i = 0; i < segs.length; i++) {
      var g = segs[i];
      if (s <= g.s0 + g.len || i === segs.length - 1) {
        var u = g.len > 0 ? clamp((s - g.s0) / g.len, 0, 1) : 0;
        if (g.k === "t") {
          return { x: lerp(g.x0, g.x1, u), y: lerp(g.y0, g.y1, u), dx: g.x1 - g.x0, dy: g.y1 - g.y0 };
        }
        var ang = lerp(g.a0, g.a1, u);
        return { x: g.cx + rc * Math.cos(ang), y: g.cy + rc * Math.sin(ang), dx: -Math.sin(ang), dy: Math.cos(ang) };
      }
    }
    return { x: xL, y: yT, dx: 1, dy: 0 };
  }
  /* 闭环梯形速度剖面（时间参数化，闭式解）：加速 0.15L + 巡航 0.7L + 减速 0.15L，恰好一圈 */
  function runDist(u) {
    var a = runVc / runTa;
    if (u <= 0) return 0;
    if (u >= RUN_T) return LEN;
    if (u < runTa) return 0.5 * a * u * u;
    if (u < RUN_T - runTa) return 0.15 * LEN + runVc * (u - runTa);
    var rem = RUN_T - u;
    return LEN - 0.5 * a * rem * rem;
  }
  function project() {
    buildPath();
    runVc = 1.3 * LEN / RUN_T;
    runTa = clamp(0.3 * LEN / runVc, 0.5, 6);
    unitsTotal = w < 520 ? 2 : 3;
    var want = w < 520 ? 2 : 3;
    while (passengers.length > want) passengers.pop();
    while (passengers.length < want) {
      passengers.push({ idx: passengers.length, state: "wait", k: 0, ph: rng() * 6.28, scarf: ["#bf4a3e", "#2e5c62", "#cc9d45"][passengers.length % 3] });
    }
  }
  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    project();
  }
  function resize(nextW, nextH) { /* 只重投影：路径重建即重投影，相位/轮次/乘客状态保留 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh; project();
  }

  function puff(x, y, n, big) {
    for (var i = 0; i < n; i++) {
      if (smoke.length >= 36) smoke.shift();
      smoke.push({ x: x + (rng() - 0.5) * 2, y: y, z: 6, vx: windK * 16 + (rng() - 0.5) * 5, vy: (rng() - 0.5) * 3, vz: 9 + rng() * 7, life: big ? 1.4 + rng() * 0.6 : 1.2 + rng() * 0.8, maxLife: 2.2, bt: big ? 2.2 : 1.5 + rng() * 0.7 });
    }
  }
  function setWind(v) {
    if (!Number.isFinite(v)) return;
    windTarget = clamp(v, -1, 1);
  }
  function requestAction(name) { /* 鸣笛视觉提示：去抖、排到下一有效时点、可取消 */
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
  function fireWhistle(reason) {
    var st = pathAt(stationS + (phase === "run" ? Math.max(0, runU - 3) * runVc : 0));
    puff(st.x, st.y - 4, 9, true);
    emitEvent("whistle", { visual: true, reason: reason || "dwell" });
  }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt; phaseT += dt;
    if (actionCd > 0) actionCd -= dt;
    windK += (windTarget - windK) * Math.min(1, dt * 1.5);

    if (phase === "run") {
      runU = phaseT;
      /* 行驶烟：节流生成（寿命与数量双上限） */
      smokeAcc += dt;
      while (smokeAcc > 0.3) {
        smokeAcc -= 0.3;
        var lp = pathAt(stationS + runDist(runU));
        puff(lp.x, lp.y - 3, 1, false);
      }
      if (actionPending && phaseT > 1) { /* 有效时点：行驶中鸣笛 */
        actionPending = false; actionCd = ACTION_CD;
        fireWhistle("action");
      }
      /* 弧长采样证明：每轮中途发一次 spacing（未回绕弧位差恒 = gap，弦距不换位） */
      if (!spacingDone && phaseT >= RUN_T * 0.5) {
        spacingDone = true;
        var arcs = [], chords = [];
        for (var k2 = 0; k2 < (w < 520 ? 2 : 3); k2++) {
          var as = stationS + runDist(runU) - k2 * gap;
          arcs.push(Math.round(as * 1000) / 1000);
          var qp = pathAt(as);
          chords.push({ x: Math.round(qp.x * 100) / 100, y: Math.round(qp.y * 100) / 100 });
        }
        emitEvent("spacing", { gap: Math.round(gap * 1000) / 1000, unitArcs: arcs, chords: chords, speed: Math.round(runVc * 100) / 100 });
      }
      if (phaseT >= RUN_T) {
        phase = "dwell"; phaseT = 0; runU = RUN_T; dwellStep = 0;
        emitEvent("arrive", { station: "west", order: round + 1 });
      }
    } else if (phase === "dwell") {
      if (dwellStep < 1 && phaseT >= 1.2) {
        dwellStep = 1;
        emitEvent("unload", { gifts: passengers.length, station: "west" });
      }
      if (dwellStep < 2 && phaseT >= 4.2) {
        dwellStep = 2;
        emitEvent("board", { passengers: passengers.length, gifts: passengers.length });
        for (var i = 0; i < passengers.length; i++) { passengers[i].state = "boarding"; passengers[i].k = 0; }
      }
      if (dwellStep < 3 && phaseT >= 7.2) {
        dwellStep = 3;
        fireWhistle("dwell");
      }
      if (actionPending && dwellStep >= 2) { /* 有效时点：停站鸣笛 */
        actionPending = false; actionCd = ACTION_CD;
        fireWhistle("action");
      }
      if (phaseT >= DWELL_T) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("depart", { station: "west", round: round });
        emitEvent("roundStart", { round: round });
        phase = "run"; phaseT = 0; runU = 0; spacingDone = false;
        for (var j = 0; j < passengers.length; j++) passengers[j].state = "wait";
      }
    }

    /* 乘客上下车缓动 */
    var stY = pathAt(stationS).y;
    for (var pi = 0; pi < passengers.length; pi++) {
      var p = passengers[pi];
      if (p.state === "boarding") { p.k = clamp(p.k + dt * 0.9, 0, 1); if (p.k >= 1) p.state = "aboard"; }
      else if (p.state === "aboard" && phase === "dwell" && dwellStep >= 1 && dwellStep < 2) p.state = "unboarding";
      if (p.state === "unboarding") { p.k = clamp(p.k - dt * 0.9, 0, 1); if (p.k <= 0) p.state = "wait"; }
    }

    for (var si = smoke.length - 1; si >= 0; si--) {
      var sp = smoke[si];
      sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.z += sp.vz * dt; sp.vz *= Math.pow(0.7, dt); sp.vx += (windK * 20 - sp.vx) * Math.min(1, dt * 0.8);
      sp.life -= dt;
      if (sp.life <= 0) smoke.splice(si, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h);
    var entities = [], pParts = [], glows = [];
    var uScale = clamp(0.5 + cg * 0.35, 0.55, 0.95);
    /* 列车单元：机车 + 车厢，弧位 = stationS + runDist(runU) - k*gap（弧长采样保距） */
    var locoS = stationS + runDist(phase === "run" ? runU : RUN_T);
    var nUnits = w < 520 ? 2 : 3;
    for (var ui = 0; ui < nUnits; ui++) {
      var us = locoS - ui * gap;
      var pp = pathAt(us);
      entities.push({
        id: "train:unit-" + ui, pos: { x: pp.x, y: pp.y, z: 0.3 },
        sd: V.TU(pp.dx, pp.dy), aK: 1.25, scale: uScale,
        parts: [{ id: "body", model: ui === 0 ? LOCO : CAR }]
      });
      if (ui > 0) {
        entities.push({ id: "train:gift-" + ui, pos: { x: pp.x, y: pp.y, z: 2.6 * uScale }, aK: 1.0, scale: uScale * 0.8, parts: [{ id: "gift", model: GIFT }] });
      }
    }
    /* 车站站台：灯柱＋站牌（窄屏省站牌保灯柱） */
    var stp = pathAt(stationS);
    entities.push({ id: "train:lamp", pos: { x: xL + 6, y: stp.y + 10, z: 0 }, aK: 1.0, scale: uScale * 0.9, parts: [{ id: "lamp", model: LAMP }] });
    glows.push({ pos: { x: xL + 6, y: stp.y + 10, z: 4 }, Nja: 10 * cg, color: "rgba(255,226,166,0.4)", opacity: 0.5, space: "air" });
    if (w >= 320) {
      entities.push({ id: "train:sign", pos: { x: xL + 6, y: stp.y - 10, z: 0 }, aK: 1.0, scale: uScale * 0.8, parts: [{ id: "lamp", model: LAMP }] });
    }
    /* 站台乘客（wait 在站台，boarding/unboarding 在车门缓动，aboard 藏进车厢） */
    for (var pi2 = 0; pi2 < passengers.length; pi2++) {
      var p = passengers[pi2];
      if (p.state === "aboard") continue;
      var py = stp.y + 4 + (p.idx - (passengers.length - 1) / 2) * 7;
      var px = xL + 10 + Math.sin(t * 2 + p.ph) * 1.2;
      var mix = p.state === "boarding" || p.state === "unboarding" ? p.k : 0;
      var ex = lerp(px, stp.x, mix), ey = lerp(py, stp.y + 1, mix);
      var peng = { id: "tr_peng_" + p.idx, aK: 1.25, Dd: { K: "#232a36", W: "#eef2f5", O: "#e89236", S: p.scarf, E: "#10141c" }, Le: PENG.Le, ef: PENG.ef };
      entities.push({ id: "train:pax-" + p.idx, pos: { x: ex, y: ey, z: Math.max(0, Math.sin(t * 5 + p.ph)) * 0.3 * (1 - mix) }, sd: V.TU(-1, 0), ig: Math.sin(t * 6 + p.ph) * 0.1 * (1 - mix), aK: 1.25, scale: uScale * 0.55, parts: [{ id: "body", model: peng }] });
    }
    /* 烟迹（寿命＋上限；风向影响漂移） */
    for (var si = 0; si < smoke.length; si++) {
      var sp = smoke[si];
      pParts.push({ pos: { x: sp.x, y: sp.y, z: sp.z }, bt: sp.bt * Math.max(0.8, cg), color: dark ? "rgba(226,240,250,0.5)" : "rgba(250,253,255,0.75)", opacity: clamp(sp.life / sp.maxLife, 0, 1) * 0.75, shape: "circle", layer: "sky" });
    }
    function iceUnderlay(uCtx, isDark) {
      /* 环形轨道（圆角矩形）＋站台线 */
      var line = isDark ? "rgba(176,226,252,0.22)" : "rgba(42,98,142,0.24)";
      uCtx.strokeStyle = line; uCtx.lineWidth = 1.4;
      uCtx.beginPath();
      uCtx.moveTo(xL + rc, yT); uCtx.lineTo(xR - rc, yT);
      uCtx.arc(xR - rc, yT + rc, rc, -Math.PI * 0.5, 0, false);
      uCtx.lineTo(xR, yB - rc);
      uCtx.arc(xR - rc, yB - rc, rc, 0, Math.PI * 0.5, false);
      uCtx.lineTo(xL + rc, yB);
      uCtx.arc(xL + rc, yB - rc, rc, Math.PI * 0.5, Math.PI, false);
      uCtx.lineTo(xL, yT + rc);
      uCtx.arc(xL + rc, yT + rc, rc, Math.PI, Math.PI * 1.5, false);
      uCtx.closePath();
      uCtx.stroke();
      var plY = pathAt(stationS).y;
      uCtx.fillStyle = isDark ? "rgba(255,226,166,0.2)" : "rgba(120,86,40,0.18)";
      uCtx.fillRect(xL + 2, Math.round(plY) - 14, 10, 28);
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, glows: glows, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    smoke = []; passengers = []; segs = [];
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    setWind: setWind,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () { return disposed ? 0 : (w < 520 ? 5 : 7); }
  };
}
