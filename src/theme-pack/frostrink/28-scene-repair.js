/* FrostRink Ice Repair Crew mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame (catalog: repair 30s/24fps):
 *   - story: 工人发现裂缝 -> 放路锥 -> 铺冰抛光 -> 撤场 (scan/cone/fill/polish/leave)
 *   - proof: 裂口局部缩小（fill 段 patch 事件携带剩余裂缝长度，轮内严格递减，
 *     末次 ≤ 首测 40%）；禁止修改真实输入框——场景只经 zuFrVoxel.drawFrame 画在
 *     自己的图层上，不触 DOM／输入（结构测试在独占测试里钉）。
 *   - preview action: requestAction("patch") 补冰（fill 段推进 +18%，视觉提示不出声）
 *   - 裂缝存归一化坐标，resize 只重投影；粒子寿命封顶；render 纯读 */
function zuFrostRinkCreateRepairScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W4 场景合同（IF-v1.1 §8 / IF-v2 §J）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一；动作去抖、排到下一个有效时点、可取消；render 纯读。 */
  var SCENE_ID = 28, SCENE_TAG = "repair";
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
  var phase = "scan", phaseT = 0; /* scan(0-4) cone(4-7.5) fill(7.5-20) polish(20-25) leave(25-30) */
  var crack = { pts: [], inten: [], len0: 0, lenPx: 0 }, fillP = 0, lastPatchLen = -1;
  var worker = { x: 0, y: 0, tx: 0, ty: 0, yaw: 0, kneel: 0, wave: 0 };
  var polisher = { x: 0, y: 0, active: false, sweep: 0 };
  var inspector = { x: 0, y: 0, active: false };
  var cones = [], marks = [], sparkles = [];
  var conesPlaced = 0, patchTimer = 0, polishX = 0;
  /* 预览动作：去抖 + 排到下一个有效时点（fill 段）+ 可取消 */
  var ACTION_NAME = "patch", ACTION_CD = 2, actionPending = false, actionCd = 0;
  function emitEvent(kind, extra) {
    if (disposed) return;
    eventSeq++;
    var ev = { kind: kind, id: SCENE_TAG + ":r" + round + "#" + eventSeq, round: round, t: t };
    if (extra) for (var k in extra) ev[k] = extra[k];
    onEvent(ev);
  }

  /* —— 造型 —— */
  var WORKER = { id: "rp_worker", aK: 1.25, Dd: { H: "#f0b05a", V: "#d2703b", B: "#2e3640", E: "#10141c", W: "#eef2f5" }, Le: [
    mu("..HHHH..", ".HHHHHH.", "..VVVV..", ".VBBBBV.", ".VBBBBV.", "..B..B..")
  ], ef: { x: 4, y: 1, z: 0 } };
  var WORKER2 = V.cloneModel(WORKER, "rp_worker2", "Polisher", { V: "#2e5c62" });
  var INSPECTOR = V.cloneModel(WORKER, "rp_inspector", "Inspector", { V: "#5d4b3f", H: "#f3f7fa" });
  var CONE = { id: "rp_cone", aK: 1.0, Dd: { O: "#e8703b", W: "#f7fbfe", B: "#c9541f" }, Le: [
    mu("..OO..", "..OO..", ".OWWO.", ".OOOO.", "BBBBBB")
  ], ef: { x: 3, y: 1, z: 0 } };
  var DETECTOR = { id: "rp_detector", aK: 1.0, Dd: { D: "#2e5c62", G: "#8ec8f0" }, Le: [mu(".GG.", "DDDD", "DDDD")], ef: { x: 2, y: 1, z: 0 } };

  function crackLenPx(pts) {
    var len = 0;
    for (var i = 1; i < pts.length; i++) len += Math.hypot((pts[i].nx - pts[i - 1].nx) * w, (pts[i].ny - pts[i - 1].ny) * h);
    return len;
  }
  function buildCrack() {
    var r = frRng(frHash3(seed, 4021, 0));
    var pts = [];
    var nx = 0.3 + r() * 0.25, ny = 0.55 + r() * 0.2;
    var ang = Math.PI * (0.85 + r() * 0.3); /* 朝右上或左上 */
    var n = 7;
    for (var i = 0; i < n; i++) {
      pts.push({ nx: nx, ny: ny });
      var stepLen = (0.05 + r() * 0.05);
      ang += (r() - 0.5) * 0.9;
      nx += Math.cos(ang) * stepLen;
      ny -= Math.abs(Math.sin(ang)) * stepLen * 0.6 + stepLen * 0.25;
      nx = clamp(nx, 0.08, 0.92); ny = clamp(ny, 0.3, 0.85);
    }
    crack.pts = pts;
    crack.inten = [];
    for (var j = 0; j < n - 1; j++) crack.inten.push(1);
    crack.len0 = 0; crack.lenPx = 0;
    fillP = 0; lastPatchLen = -1;
  }
  function crackPoint(k) { /* 折线上弧长参数 k∈[0,1] → 归一化坐标 */
    var pts = crack.pts;
    var total = 0, lens = [];
    for (var i = 1; i < pts.length; i++) { var l = Math.hypot((pts[i].nx - pts[i - 1].nx), (pts[i].ny - pts[i - 1].ny) * (h / w)); lens.push(l); total += l; }
    var target = clamp(k, 0, 1) * total, acc = 0;
    for (var j = 0; j < lens.length; j++) {
      if (acc + lens[j] >= target) {
        var u = lens[j] > 0 ? (target - acc) / lens[j] : 0;
        return { nx: lerp(pts[j].nx, pts[j + 1].nx, u), ny: lerp(pts[j].ny, pts[j + 1].ny, u) };
      }
      acc += lens[j];
    }
    return { nx: pts[pts.length - 1].nx, ny: pts[pts.length - 1].ny };
  }
  function crackRemainingPx() { return crack.lenPx * (1 - fillP); }

  function project() { /* 裂缝已归一化，无需换算；只更新角色 y 带 */
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);
    worker.y = clamp(worker.y || Math.round(h * 0.6), minY, maxY);
    polisher.y = clamp(polisher.y || Math.round(h * 0.6) + 8, minY, maxY);
    inspector.y = clamp(inspector.y || Math.round(h * 0.6) + 4, minY, maxY);
  }
  function setup(nextW, nextH) {
    var fresh = crack.pts.length === 0;
    w = Math.max(96, Math.round(nextW)); h = Math.max(36, Math.round(nextH));
    if (fresh) { buildCrack(); worker.x = w * 0.12; worker.y = Math.round(h * 0.6); }
    crack.lenPx = crackLenPx(crack.pts);
    if (crack.len0 === 0) crack.len0 = crack.lenPx;
    project();
  }
  function resize(nextW, nextH) { /* 只重投影：裂缝为归一化坐标，进度/相位不动 */
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh;
    crack.lenPx = crackLenPx(crack.pts);
    project();
  }

  function sparkle(x, y, n) {
    for (var i = 0; i < n; i++) {
      if (sparkles.length >= 40) break;
      sparkles.push({ x: x, y: y, vx: (rng() - 0.5) * 26, vy: (rng() - 0.5) * 10, z: 0.6, vz: 8 + rng() * 10, life: 0.4 + rng() * 0.3, maxLife: 0.7, bt: rng() < 0.4 ? 1.7 : 1.2, color: rng() < 0.5 ? "#b8e6ff" : "#f7fbfe" });
    }
  }
  function requestAction(name) { /* 补冰：去抖、fill 段生效、可取消 */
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
    worker.wave += dt;
    var minY = Math.max(24, Math.round(h * 0.42)), maxY = Math.max(minY + 10, h - 8);

    if (phase === "scan") {
      var st = crackPoint(0);
      worker.tx = st.nx * w + 8; worker.ty = clamp(st.ny * h, minY, maxY);
      var d = Math.hypot(worker.tx - worker.x, worker.ty - worker.y);
      if (d > 3) {
        worker.x += (worker.tx - worker.x) * Math.min(1, dt * 1.8);
        worker.y += (worker.ty - worker.y) * Math.min(1, dt * 1.8);
        worker.yaw = V.TU(worker.tx - worker.x, worker.ty - worker.y);
      }
      if (phaseT >= 3.5 && crack.len0 > 0) {
        emitEvent("spot", { len0: Math.round(crack.len0 * 10) / 10, segs: crack.pts.length - 1 });
      }
      if (phaseT >= 4) { phase = "cone"; phaseT = 0; conesPlaced = 0; }
    } else if (phase === "cone") {
      if (conesPlaced === 0 && phaseT >= 0.8) {
        var c0 = crackPoint(0);
        cones.push({ nx: c0.nx, ny: c0.ny, up: 0 });
        conesPlaced++;
        emitEvent("cone", { end: 0 });
      }
      if (conesPlaced === 1 && phaseT >= 1.8) {
        var c1 = crackPoint(1);
        cones.push({ nx: c1.nx, ny: c1.ny, up: 0 });
        conesPlaced++;
        emitEvent("cone", { end: 1 });
      }
      if (conesPlaced === 2 && w >= 520 && phaseT >= 2.6) {
        var cm = crackPoint(0.5);
        cones.push({ nx: cm.nx, ny: cm.ny, up: 0 });
        conesPlaced++;
        emitEvent("cone", { end: 2 });
      }
      if (phaseT >= 3.4) {
        phase = "fill"; phaseT = 0; patchTimer = 0;
      }
    } else if (phase === "fill") {
      patchTimer += dt;
      var rate = 1 / 11.5;
      if (actionPending) { /* 有效时点：补冰推进 */
        actionPending = false; actionCd = ACTION_CD;
        fillP = clamp(fillP + 0.18, 0, 1);
        var cpA = crackPoint(fillP);
        sparkle(cpA.nx * w, cpA.ny * h, 8);
        emitPatchEvent("action");
      }
      fillP = clamp(fillP + rate * dt, 0, 1);
      /* 裂缝强度随铺冰推进衰减（局部缩小：从尾到段逐段淡出） */
      for (var i = 0; i < crack.inten.length; i++) {
        crack.inten[i] = clamp(1 - (fillP * crack.inten.length - i), 0, 1);
      }
      /* 工人跪在补冰前沿 */
      var front = crackPoint(fillP);
      worker.tx = front.nx * w; worker.ty = clamp(front.ny * h + 6, minY, maxY);
      worker.x += (worker.tx - worker.x) * Math.min(1, dt * 2.2);
      worker.y += (worker.ty - worker.y) * Math.min(1, dt * 2.2);
      worker.yaw = V.TU(worker.tx - worker.x, worker.ty - worker.y);
      worker.kneel = 0.8;
      if (rng() < dt * 8) sparkle(worker.x, worker.y - 2, 1);
      if (patchTimer >= 2.1 && fillP < 0.999) {
        patchTimer = 0;
        emitPatchEvent("fill");
      }
      if (phaseT >= 12.5 || fillP >= 0.999) {
        emitPatchEvent("fillFinal");
        phase = "polish"; phaseT = 0; polishX = 0;
        worker.kneel = 0;
        if (w >= 520) { polisher.active = true; }
      }
    } else if (phase === "polish") {
      polishX += dt * w * 0.16;
      worker.kneel = 0;
      if (polisher.active) {
        polisher.x = lerp(crackPoint(0).nx * w, crackPoint(1).nx * w, clamp(polishX / w, 0, 1));
        polisher.y = clamp(crackPoint(clamp(polishX / w, 0, 1)).ny * h + 8, minY, maxY);
        polisher.sweep += dt * 14;
        if (rng() < dt * 6) sparkle(polisher.x, polisher.y, 1);
      }
      if (phaseT >= 2.2 && w >= 520 && !inspector.active) {
        inspector.active = true;
        inspector.x = w + 12; inspector.y = Math.round(h * 0.6);
        emitEvent("inspect", {});
      }
      if (inspector.active) {
        inspector.x += (w * 0.7 - inspector.x) * Math.min(1, dt * 1.2);
        inspector.yaw = V.TU(-1, 0);
      }
      if (phaseT >= 5) {
        emitEvent("polish", { sweep: Math.round(polishX) });
        phase = "leave"; phaseT = 0;
      }
    } else if (phase === "leave") {
      worker.kneel = 0;
      worker.x += w * 0.09 * dt;
      worker.yaw = V.TU(1, 0);
      if (polisher.active) polisher.x += w * 0.085 * dt;
      if (inspector.active) inspector.x += w * 0.08 * dt;
      /* 撤场时收锥 */
      if (cones.length > 0 && phaseT > 0.5 + cones.length * 0.4) {
        cones.pop();
        emitEvent("uncone", { left: cones.length });
      }
      if (phaseT >= 4.6) {
        round++;
        seed = frHash3(sessionSeed, SCENE_ID, round);
        rng = frRng(seed);
        emitEvent("roundStart", { round: round });
        phase = "scan"; phaseT = 0;
        buildCrack();
        crack.lenPx = crackLenPx(crack.pts);
        crack.len0 = crack.lenPx;
        cones = []; marks = [];
        polisher.active = false; inspector.active = false;
        worker.x = w * 0.12;
      }
    }

    for (var ci = 0; ci < cones.length; ci++) cones[ci].up = Math.min(1, cones[ci].up + dt * 3);
    for (var si = sparkles.length - 1; si >= 0; si--) {
      var sp = sparkles[si]; sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.z = Math.max(0, sp.z + sp.vz * dt); sp.vz -= 34 * dt; sp.life -= dt;
      if (sp.life <= 0) sparkles.splice(si, 1);
    }
    for (var mi = marks.length - 1; mi >= 0; mi--) { marks[mi].life -= dt; if (marks[mi].life <= 0) marks.splice(mi, 1); }
  }
  function emitPatchEvent(src) {
    var rem = crackRemainingPx();
    lastPatchLen = rem;
    emitEvent("patch", { len: Math.round(rem * 10) / 10, ratio: Math.round((1 - fillP) * 1000) / 1000, progress: Math.round(fillP * 1000) / 1000, src: src });
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h);
    var entities = [], pParts = [], lines = [], glows = [];
    /* 裂缝：lines 图层（自己场景的图层，不触任何真实输入元素），强度衰减 */
    for (var i = 0; i < crack.pts.length - 1; i++) {
      var op = crack.inten[i];
      if (op <= 0.02) continue;
      var a = crack.pts[i], b = crack.pts[i + 1];
      lines.push({
        from: { x: a.nx * w, y: a.ny * h, z: 0 },
        to: { x: b.nx * w, y: b.ny * h, z: 0 },
        If: 1.2, color: dark ? "#0b2233" : "#1c4a6b", opacity: op * 0.55, layer: "ground", gB: a.ny * h
      });
    }
    /* 补冰亮带（已铺段） */
    if (fillP > 0.02) {
      var tail = crackPoint(0), head = crackPoint(fillP);
      lines.push({
        from: { x: tail.nx * w, y: tail.ny * h, z: 0.1 },
        to: { x: head.nx * w, y: head.ny * h, z: 0.1 },
        If: 2.6, color: dark ? "rgba(184,230,255,0.35)" : "rgba(255,255,255,0.55)", opacity: 0.5, layer: "ground", gB: tail.ny * h
      });
    }
    /* 工人＋探测器（窄屏单人） */
    var scanGlow = phase === "scan" ? (Math.sin(t * 5) * 0.5 + 0.5) : 0;
    entities.push({
      id: "repair:worker", pos: { x: worker.x, y: worker.y, z: 0 },
      sd: worker.yaw, pitch: worker.kneel * 0.5, aK: 1.25, scale: 0.9,
      parts: [
        { id: "body", model: WORKER, children: [] },
        { id: "detector", model: DETECTOR, offset: { x: 3.4, y: 2, z: 2.2 }, ig: phase === "scan" ? Math.sin(t * 6) * 0.3 : 0.2 }
      ]
    });
    if (phase === "scan" && scanGlow > 0.4) {
      glows.push({ pos: { x: worker.x + 6, y: worker.y, z: 0 }, Nja: 9 * cg, color: "rgba(142,200,240,0.5)", opacity: scanGlow * 0.55, space: "air" });
    }
    if (polisher.active) {
      entities.push({
        id: "repair:polisher", pos: { x: polisher.x, y: polisher.y, z: 0 },
        sd: V.TU(1, 0), ig: Math.sin(polisher.sweep) * 0.25, aK: 1.25, scale: 0.85,
        parts: [{ id: "body", model: WORKER2 }]
      });
    }
    if (inspector.active) {
      entities.push({ id: "repair:inspector", pos: { x: inspector.x, y: inspector.y, z: 0 }, sd: inspector.yaw, aK: 1.25, scale: 0.85, parts: [{ id: "body", model: INSPECTOR }] });
    }
    /* 路锥 */
    for (var ci = 0; ci < cones.length; ci++) {
      var cn = cones[ci];
      entities.push({ id: "repair:cone-" + ci, pos: { x: cn.nx * w, y: clamp(cn.ny * h + 8, 20, h - 6), z: 0 }, aK: 1.0, scale: 0.55 + cn.up * 0.25, parts: [{ id: "cone", model: CONE }] });
    }
    /* 抛光高亮扫带 */
    if (phase === "polish" && polishX > 0) {
      var sweepK = clamp(polishX / w, 0, 1);
      var sA = crackPoint(Math.max(0, sweepK - 0.12)), sB = crackPoint(sweepK);
      glows.push({ pos: { x: (sA.nx * w + sB.nx * w) * 0.5, y: (sA.ny * h + sB.ny * h) * 0.5, z: 0 }, Nja: 14 * cg, color: "rgba(255,255,255,0.5)", opacity: 0.5, space: "ice" });
    }
    for (var si = 0; si < sparkles.length; si++) {
      var sp = sparkles[si];
      pParts.push({ pos: { x: sp.x, y: sp.y, z: sp.z }, bt: sp.bt * Math.max(0.8, cg), color: sp.color, opacity: clamp(sp.life / sp.maxLife, 0, 1) * 0.95, shape: "pixel", layer: "actor" });
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, lines: lines, glows: glows }, w, h, dark, dpr || 2, opts2);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cones = []; marks = []; sparkles = [];
    crack.pts = []; crack.inten = [];
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    requestAction: requestAction, cancelAction: cancelAction,
    actorCount: function () {
      if (disposed) return 0;
      /* 名额按档位计（主角＋锥位＋宽屏技师/检查员），与锥是否已摆放无关 */
      return w >= 520 ? 6 : 3;
    }
  };
}
