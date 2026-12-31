/* FrostRink Penguin Belly-Slide Parade mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame:
 *   - 3-5 cute voxel penguins with unique colored knit scarves
 *   - W2 story (catalog): 列队 parade -> 追逐 chase -> 滑倒连锁 slip chain -> 跳水返回 dive & return
 *   - Buddy-transfer hooks (IF-v1.1 §B.2): transferPoint / prepareStandIn / showStandIn /
 *     releaseStandIn——替身不可见优先、不计入 actorCount、同刻 ≤1、token 幂等
 *   - Splash particles life-capped & recycled; penguin count conserved during play */
function zuFrostRinkCreatePenguinsScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  /* W2 场景合同（IF-v1.1 §8）：场景内自建小 PRNG，seed = hash(sessionSeed, sceneId, round)；
   * round／event 标识唯一（slip／dive／return 各自带 who）；render 纯读。 */
  var SCENE_ID = 16, SCENE_TAG = "penguins", PENG_CYCLE = 28;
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
  var sessionSeed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261226;
  var round = opts && Number.isFinite(opts.round) ? (opts.round >>> 0) : 0;
  var seed = frHash3(sessionSeed, SCENE_ID, round);
  var rng = frRng(seed);
  var w = 640, h = 104, t = 2.0, dir = (frHash3(seed, 31, 0) & 1) === 0 ? 1 : -1;
  var penguins = [], particles = [], tracks = [];
  var disposed = false, eventSeq = 0, tPrev = t, lastPhase = "parade";
  /* 阶段表：列队 0-6.5 / 追逐 6.5-13 / 滑倒连锁 13-18.5 / 跳水返回 18.5-26 / 归队 26-28 */
  var SLIP_T0 = 13.4, SLIP_GAP = 0.45, DIVE_T0 = 19.0, DIVE_GAP = 0.55, DIVE_DUR = 1.4;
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
  function phaseAt(ts) {
    if (ts < 6.5) return "parade";
    if (ts < 13) return "chase";
    if (ts < 18.5) return "slip";
    if (ts < 26) return "dive";
    return "settle";
  }

  var SCARF_COLS = ["#bf4a3e", "#2e5c62", "#cc9d45", "#d2703b", "#78999a"];

  var BODY_BASE = {
    id: "peng_body_0", aK: 1.25,
    Dd: { K: "#232a36", W: "#eef2f5", O: "#e89236", S: "#bf4a3e", E: "#10141c" },
    Le: [
      mu("..OO.OO.", "..OO.OO."),
      mu(".KKKKKK.", "KWWWWWWK", "KWWWWWWK", "KWWWWWWK", ".KKKKKK."),
      mu(".KKKKKK.", "KWWWWWWK", "KWWWWWWK", "KWWWWWWK", ".KKKKKK."),
      mu(".KKKKKK.", "KWWWWWWK", "KWWWWWWK", "KWWWWWWK", ".KKKKKK."),
      mu(".SSSSSS.", "SSSSSSSS", "SSSSSSSS", ".SSSSSS."),
      mu(".KKKKKK.", "KWWWWWWK", "KEWWWEWK", "KWWOOWWK", ".KKKKKK."),
      mu("..KKKK..", ".KKKKKK.", ".KKKKKK.", "..KKKK..")
    ],
    ef: { x: 4, y: 2.5, z: 0 }
  };
  var FLIPPER = { id: "peng_flipper", aK: 1.25, Dd: { K: "#232a36", W: "#dce4ea" }, Le: [mu("KW", "KK"), mu("KK", "KK"), mu("KK", "KK"), mu("KK", "K.")], ef: { x: 1, y: 1, z: 3 } };
  var BODIES = SCARF_COLS.map(function (col, idx) {
    return idx === 0 ? BODY_BASE : V.cloneModel(BODY_BASE, "peng_body_" + idx, "Penguin " + idx, { S: col });
  });

  function bandCount(width) { return width < 360 ? 3 : width < 520 ? 4 : 5; }

  function makePenguin(i, midY) {
    var count = Math.max(bandCount(w), i + 1);
    return {
      id: i,
      body: BODIES[i % BODIES.length],
      scarfCol: SCARF_COLS[i % SCARF_COLS.length],
      scale: i === count - 1 ? 0.78 : (0.94 + (i % 2) * 0.08),
      x: (dir > 0 ? 1 : -1) * (-30 - i * 44) + (dir > 0 ? 80 : w - 80),
      y: midY + ((i % 3) - 1) * 11,
      baseY: midY + ((i % 3) - 1) * 11,
      mode: i % 2 === 0 ? "slide" : "waddle",
      modeT: rng() * 3.5,
      phase: i * 1.1,
      hopZ: 0, hopV: 0,
      slipT: 0, diving: false, diveT: 0, diveDone: -1
    };
  }

  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW));
    h = Math.max(36, Math.round(nextH));
    var count = bandCount(w);
    if (penguins.length === count) { reproject(); return; }
    penguins = [];
    var midY = Math.round(h * 0.64);
    for (var i = 0; i < count; i++) penguins.push(makePenguin(i, midY));
  }
  function reproject() {
    var minY = Math.max(24, Math.round(h * 0.4)), maxY = Math.max(minY + 14, h - 8);
    for (var i = 0; i < penguins.length; i++) {
      penguins[i].baseY = clamp(penguins[i].baseY, minY, maxY);
      penguins[i].y = clamp(penguins[i].y, minY, maxY);
      penguins[i].x = clamp(penguins[i].x, -60, w + 60);
    }
    if (standIn) standIn.y = clamp(standIn.y, minY, maxY);
  }
  /* resize：只重投影；宽度分档跨档只增删配角，不重置计时／round */
  function resize(nextW, nextH) {
    if (disposed) return;
    var nw = Math.max(96, Math.round(nextW)), nh = Math.max(36, Math.round(nextH));
    if (nw === w && nh === h) return;
    w = nw; h = nh;
    if (!penguins.length) return;
    var want = bandCount(w), midY = Math.round(h * 0.64);
    while (penguins.length > want) penguins.pop();
    while (penguins.length < want) penguins.push(makePenguin(penguins.length, midY));
    reproject();
  }

  /* —— buddyTransfer 场景侧钩子（IF-v1.1 §B.2；宿主 A05 直接调用）——
   * transferPoint：处于有明确落点的阶段（列队完成后的追逐／归队段）返回落点，否则 null。 */
  var standIn = null; /* 同一刻 ≤1；替身不计入 actorCount */
  function transferPoint() {
    if (disposed || !penguins.length) return null;
    var ph = phaseAt(t);
    if (ph !== "chase" && ph !== "settle") return null;
    var lead = penguins[0];
    return { x: Math.round(lead.x - dir * 14), y: Math.round(lead.y), phase: ph, round: round };
  }
  function prepareStandIn(token) {
    if (disposed || typeof token !== "string" || !token) return false;
    if (standIn) return standIn.token === token; /* 幂等：同 token 重复 prepare 不重建 */
    var pt = transferPoint();
    if (!pt) return false;
    standIn = { token: token, x: pt.x, y: pt.y, visible: false };
    return true;
  }
  function showStandIn(token) {
    if (disposed || !standIn || standIn.token !== token) return false;
    standIn.visible = true;
    return true;
  }
  function releaseStandIn(token) {
    if (disposed || !standIn) return false;
    if (token !== undefined && token !== null && standIn.token !== token) return false;
    standIn = null;
    return true;
  }

  function step(dt) {
    if (disposed) return;
    dt = Math.min(0.05, Math.max(0.001, dt));
    tPrev = t;
    t = (t + dt) % PENG_CYCLE;
    if (t < tPrev) {
      /* 回环＝新一轮：round／seed 前进，滑倒／跳水瞬态清零（人数不变） */
      round++;
      seed = frHash3(sessionSeed, SCENE_ID, round);
      rng = frRng(seed);
      emitEvent("roundStart", { round: round });
      for (var rr = 0; rr < penguins.length; rr++) {
        penguins[rr].slipT = 0; penguins[rr].diving = false; penguins[rr].diveT = 0; penguins[rr].diveDone = -1;
      }
    }
    var ph = phaseAt(t);
    if (ph !== lastPhase) {
      if (ph === "chase") emitEvent("chaseBegin");
      else if (ph === "slip") emitEvent("slipChainBegin");
      else if (ph === "dive") emitEvent("diveBegin");
      else if (ph === "settle") emitEvent("settleBegin");
      else if (ph === "parade" && eventSeq > 0) emitEvent("paradeBegin");
      lastPhase = ph;
    }
    var minY = Math.max(24, Math.round(h * 0.4)), maxY = Math.max(minY + 14, h - 8);
    for (var i = 0; i < penguins.length; i++) {
      var p = penguins[i];
      /* 滑倒连锁：各成员越过自己的 slip 时刻触发一次，向后连锁 */
      if (ph === "slip" && p.slipT <= 0 && !p.diving && crossed(SLIP_T0 + i * SLIP_GAP)) {
        p.slipT = 0.9;
        emitEvent("slip", { who: i });
        for (var sp = 0; sp < 6; sp++) {
          if (particles.length >= 64) break;
          particles.push({ x: p.x, y: p.y, vx: (rng() - 0.5) * 40 - dir * 12, vy: (rng() - 0.5) * 18, z: 1, vz: 14 + rng() * 14, life: 0.4, maxLife: 0.4, bt: 1.4 });
        }
      }
      /* 跳水返回：越过各自 dive 时刻俯冲入水，DIVE_DUR 后从对侧回场（人数守恒） */
      if (ph === "dive" && !p.diving && p.diveDone !== round && crossed(DIVE_T0 + i * DIVE_GAP)) {
        p.diving = true; p.diveT = 0;
        emitEvent("dive", { who: i });
      }
      if (p.diving) {
        p.diveT += dt;
        p.x += dir * 150 * dt;
        p.phase += dt * 14;
        if (p.diveT >= DIVE_DUR) {
          p.diving = false; p.diveDone = round;
          p.x = dir > 0 ? -24 : w + 24;
          p.baseY = clamp(Math.round(h * 0.56) + rng() * Math.max(10, h * 0.2), minY, maxY);
          emitEvent("return", { who: i });
          for (var sp2 = 0; sp2 < 8; sp2++) {
            if (particles.length >= 64) break;
            particles.push({ x: p.x + dir * 10, y: p.baseY, vx: -dir * (14 + rng() * 20), vy: (rng() - 0.5) * 16, z: 1, vz: 12 + rng() * 14, life: 0.42, maxLife: 0.42, bt: 1.5 });
          }
        }
        continue; /* 跳水期间不走常规行进／不采样冰痕 */
      }
      if (p.slipT > 0) p.slipT = Math.max(0, p.slipT - dt);
      /* 队形：列队／归队为整齐摇摆行进；追逐为跟随波（切换更快） */
      var wantMode;
      if (ph === "parade" || ph === "settle") wantMode = "waddle";
      else {
        var waveT = t - i * 0.36;
        wantMode = (Math.floor(Math.max(0, waveT) / (ph === "chase" ? 2.2 : 3.8)) % 2 === 0) ? "slide" : "waddle";
      }
      if (p.mode !== wantMode) { p.mode = wantMode; p.modeT = 0; p.hopV = wantMode === "slide" ? 24 : 18; }
      p.modeT += dt;
      var spd = p.mode === "slide" ? 62 : 28;
      if (ph === "parade") spd = 34; else if (ph === "settle") spd = 26;
      if (p.slipT > 0) spd *= 0.3;
      p.x += dir * spd * dt;
      p.phase += dt * (p.mode === "slide" ? 5 : 10);
      p.y = clamp(p.baseY + Math.sin(t * 1.6 + i * 1.3) * 6, minY, maxY);
      if (p.hopV !== 0 || p.hopZ > 0) {
        p.hopZ += p.hopV * dt;
        p.hopV -= 68 * dt;
        if (p.hopZ <= 0) {
          p.hopZ = 0; p.hopV = 0;
          for (var sp3 = 0; sp3 < 4; sp3++) {
            if (particles.length >= 64) break;
            particles.push({ x: p.x + (rng() - 0.5) * 8, y: p.y, vx: (rng() - 0.5) * 26 - dir * 10, vy: (rng() - 0.5) * 14, z: 0.8, vz: 10 + rng() * 10, life: 0.4, maxLife: 0.4, bt: 1.5 });
          }
        }
      }
      if (p.mode === "slide" && p.hopZ <= 0.2) {
        if (rng() < dt * 16 && particles.length < 64) {
          particles.push({ x: p.x - dir * 5, y: p.y + (rng() - 0.5) * 4, vx: -dir * (10 + rng() * 14), vy: (rng() - 0.5) * 12, z: 0.6, vz: 6 + rng() * 8, life: 0.35, maxLife: 0.35, bt: 1.2 });
        }
        tracks.push({ x0: p.x - dir * 4, y0: p.y - 2, x1: p.x, y1: p.y - 2, opacity: 0.48, If: 0.9 });
        tracks.push({ x0: p.x - dir * 4, y0: p.y + 2, x1: p.x, y1: p.y + 2, opacity: 0.48, If: 0.9 });
        if (tracks.length > 56) tracks.splice(0, 2);
      }
      /* Wrap cleanly across opposite edge */
      if (dir > 0 && p.x > w + 28) { p.x = -28; p.baseY = clamp(Math.round(h * 0.56) + rng() * Math.max(12, h * 0.22), minY, maxY); }
      else if (dir < 0 && p.x < -28) { p.x = w + 28; p.baseY = clamp(Math.round(h * 0.56) + rng() * Math.max(12, h * 0.22), minY, maxY); }
    }
    for (var ti = tracks.length - 1; ti >= 0; ti--) { tracks[ti].opacity -= dt * 0.35; if (tracks[ti].opacity <= 0.02) tracks.splice(ti, 1); }
    for (var pi = particles.length - 1; pi >= 0; pi--) {
      var pt = particles[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 42 * dt; pt.life -= dt;
      if (pt.life <= 0) particles.splice(pi, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    if (disposed) return;
    var cg = V.computeCg(w, h), pal = V.SV[dark ? "dark" : "light"];
    var entities = [], ribbons = [], pParts = [];
    for (var i = 0; i < penguins.length; i++) {
      var p = penguins[i];
      var isSlide = p.mode === "slide";
      var yaw = dir > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      var waddleRoll = isSlide ? 0 : Math.sin(p.phase) * 0.24;
      var pitch = isSlide ? 1.38 : 0.06;
      var zOff = (isSlide ? 2.4 : 0) + p.hopZ;
      var flAng = isSlide ? -0.9 + Math.sin(p.phase) * 0.16 : 0.25 + Math.sin(p.phase) * 0.35;
      /* 滑倒连锁：仰面打滑（驼峰包络 0→1→0）＋扑腾 */
      var slipK = p.slipT > 0 ? Math.sin((0.9 - p.slipT) / 0.9 * Math.PI) : 0;
      if (slipK > 0) { pitch += slipK * 1.2; waddleRoll += Math.sin(t * 18) * 0.42 * slipK; zOff += slipK * 1.6; }
      /* 跳水返回：俯冲弧线＋入水前低头 */
      if (p.diving) {
        var diveK = clamp(p.diveT / DIVE_DUR, 0, 1);
        zOff += Math.sin(diveK * Math.PI) * 9;
        pitch = lerp(pitch, 1.5, diveK);
        waddleRoll = Math.sin(diveK * Math.PI * 3) * 0.2;
      }
      var ent = {
        id: "penguins:p-" + i,
        pos: { x: p.x, y: p.y, z: zOff },
        sd: yaw, pitch: pitch, ig: waddleRoll, aK: 1.25, scale: p.scale,
        parts: [
          { id: "body", model: p.body, children: [
            { id: "flipL", model: FLIPPER, offset: { x: -4.1, y: 0, z: 4.5 }, ig: flAng },
            { id: "flipR", model: FLIPPER, offset: { x: 4.1, y: 0, z: 4.5 }, ig: -flAng }
          ] }
        ]
      };
      entities.push(ent);
      var scPt = { x: p.x - dir * 3 * cg, y: p.y, z: zOff + (isSlide ? 2 : 5) * cg };
      ribbons.push({ points: V.ODe(scPt, -dir, 0.08, 6 * cg, isSlide ? 0.95 : 0.35, t, i * 1.2), color: p.scarfCol, If: 1.6 * cg, opacity: 0.95, layer: "actor", gB: p.y - 0.5 });
      if (i % 2 === 0 && (Math.sin(t * 2 + i) > 0.72)) {
        pParts.push({ pos: { x: p.x + dir * 4 * cg, y: p.y, z: zOff + 6 * cg }, bt: 1.4 * cg, color: pal.xUa, opacity: 0.7, shape: "circle", layer: "actor" });
      }
    }
    /* 交接替身（可见时才渲染；不可见阶段零绘制） */
    if (standIn && standIn.visible) {
      entities.push({
        id: "penguins:stand-in",
        pos: { x: standIn.x, y: standIn.y, z: Math.max(0, Math.sin(t * 1.7)) * 0.8 },
        sd: dir > 0 ? -Math.PI * 0.5 : Math.PI * 0.5, pitch: 0.06, ig: Math.sin(t * 2.2) * 0.1, aK: 1.25, scale: 0.9,
        parts: [{ id: "body", model: BODIES[0] }]
      });
    }
    /* Gentle drifting snowflakes */
    var sRng = V.AU(V.BU(seed, 919));
    for (var sf = 0; sf < 10; sf++) {
      var sfx = ((sRng() * w + dir * (12 + sf % 3 * 5) * t) % w + w) % w;
      var sfy = ((sRng() * h + (10 + sf % 3 * 4) * t) % (h + 24)) - 12;
      pParts.push({ pos: { x: sfx, y: Math.max(12, sfy) / V.TV.Cu, z: Math.max(1, 10 - sf % 4 * 2) }, bt: sf % 3 === 0 ? 1.7 : 1.1, color: pal.fF, opacity: 0.55, shape: "pixel", layer: "sky" });
    }
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pal.fF, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.92, shape: "pixel", layer: "actor" });
    }
    V.drawFrame(ctx, { entities: entities, ribbons: ribbons, particles: pParts, tracks: tracks }, w, h, dark, dpr || 2, opts2);
  }

  /* dispose：清空企鹅／水花／冰痕数组，释放替身与对 ctx 的引用；场景内无全局计时器 */
  function dispose() {
    if (disposed) return;
    disposed = true;
    penguins = []; particles = []; tracks = [];
    standIn = null;
  }

  return {
    hiDpi: true, setup: setup, step: step, render: render,
    resize: resize, dispose: dispose,
    transferPoint: transferPoint, prepareStandIn: prepareStandIn, showStandIn: showStandIn, releaseStandIn: releaseStandIn,
    actorCount: function () { return disposed ? 0 : penguins.length; }
  };
}
