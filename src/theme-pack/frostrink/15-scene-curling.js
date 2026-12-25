/* FrostRink Pond Curling mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame:
 *   - Concentric pixel-grid curling house target on the far right (or left)
 *   - Thrower slides out of the hack and releases a spinning granite stone
 *   - Sweeper frantically brushes ahead of the stone kicking up frost puffs
 *   - Real 2D elastic stone-to-stone collisions with clack sparks & scoring
 *   - Compact pixel scoreboard showing Red vs Teal end score! */
function zuFrostRinkCreateCurlingScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  var seed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261225;
  var rng = V.AU(V.BU(seed, 505));
  var w = 640, h = 104, t = 0;
  var flip = (V.BU(seed, 29) & 1) === 1;
  var houseX = 480, houseY = 64, hackX = 120, midY = 64;
  var stones = [], particles = [], glows = [], tracks = [], popups = [];
  var scores = [0, 0], turn = 0, shotsInEnd = 0, phase = "windup", phaseT = 0;
  var activeStone = null, endFlash = 0, winTeam = -1;

  var STONE_R = {
    id: "curl_stone_red", aK: 1.0,
    Dd: { G: "#6f7f86", D: "#4f5a63", R: "#bf4a3e", H: "#f0b05a" },
    Le: [
      mu(".DDDD.", "DGGGGD", "GGGGGG", "GGGGGG", "DGGGGD", ".DDDD."),
      mu(".RRRR.", "RRRRRR", "RRRRRR", "RRRRRR", "RRRRRR", ".RRRR."),
      mu("..GG..", ".GGGG.", "GGHHGG", "GGGGGG", ".GGGG.", "..GG..")
    ],
    ef: { x: 3, y: 3, z: 0 }
  };
  var STONE_T = V.cloneModel(STONE_R, "curl_stone_teal", "Teal curling stone", { R: "#2e5c62", H: "#9ed2ed" });

  var HEAD_R = { id: "curl_head_r", Dd: { S: U.vDc, H: U.R5, E: U.eye, C: "#bf4a3e" }, Le: [mu("..CC..", ".CSSC.", ".SSSS.", ".SSSS.", "..SS.."), mu(".CCCC.", "CSSSSC", "SSSSSS", "SSSSSS", ".ESSE."), mu(".CCCC.", "CCCCCC", "CSSSSC", "CCCCCC", ".CCCC.")], ef: { x: 3, y: 2.5, z: 0 } };
  var HEAD_T = V.cloneModel(HEAD_R, "curl_head_t", "Teal curler head", { C: "#2e5c62", S: U.kXb, H: U.JIb });
  var TORSO_R = { id: "curl_torso_r", Dd: { C: "#bf4a3e", W: U.Xe, D: U.Wj }, Le: [mu(".DDDD.", "DDDDDD", "DDDDDD", ".DDDD."), mu(".CCCC.", "CWCCWC", "CCCCCC", ".CCCC."), mu(".WWWW.", "WCCCCW", "CCCCCC", ".CCCC."), mu(".CCCC.", "CCCCCC", "CCCCCC", ".CCCC.")], ef: { x: 3, y: 2, z: 0 } };
  var TORSO_T = V.cloneModel(TORSO_R, "curl_torso_t", "Teal curler torso", { C: "#2e5c62" });
  var LEG = { id: "curl_leg", Dd: { B: U.Wj, D: U.ti }, Le: [mu("BB", "BB"), mu("DD", "DD"), mu("DD", "DD")], ef: { x: 1, y: 1, z: 3 } };
  var BROOM = { id: "curl_broom", Dd: { W: U.fR, B: "#d2703b" }, Le: [mu("BBB", "BBB"), mu(".W.", "..."), mu(".W.", "..."), mu(".W.", "..."), mu(".W.", "..."), mu(".W.", "...")], ef: { x: 1.5, y: 1, z: 0 } };

  var thrower = { x: 120, y: 64, team: 0, yaw: -Math.PI * 0.5, crouch: 0 };
  var sweeper = { x: 170, y: 54, team: 0, yaw: -Math.PI * 0.5, sweepPhase: 0 };

  function makeCurler(actor, isSweeper, idx) {
    var team = actor.team;
    var torso = team === 0 ? TORSO_R : TORSO_T;
    var head = team === 0 ? HEAD_R : HEAD_T;
    var lean = isSweeper ? 0.28 : lerp(0.1, 0.48, actor.crouch || 0);
    var br = isSweeper ? Math.sin(actor.sweepPhase) * 0.45 : 0;
    var parts = [
      { id: "legL", model: LEG, offset: { x: -1.6, y: 0, z: 3 }, pitch: isSweeper ? br * 0.5 : -actor.crouch * 0.5 },
      { id: "legR", model: LEG, offset: { x: 1.6, y: 0, z: 3 }, pitch: isSweeper ? -br * 0.5 : actor.crouch * 0.45 },
      {
        id: "torso", model: torso, offset: { x: 0, y: 0, z: 3 - (actor.crouch || 0) * 0.9 }, pitch: lean,
        children: [
          { id: "head", model: head, offset: { x: 0, y: 0.1, z: 4.1 }, pitch: -lean * 0.5, Bh: 0.2 }
        ]
      }
    ];
    if (isSweeper) parts.push({ id: "broom", model: BROOM, offset: { x: 2.8 + br * 1.4, y: 2.6, z: 0.4 }, pitch: 0.72, ig: br * 0.45 });
    return { id: "curling:actor-" + idx, pos: { x: actor.x, y: actor.y, z: 0 }, sd: actor.yaw, aK: 1.3, parts: parts };
  }

  function setup(nextW, nextH) {
    var prevHouseX = houseX, prevMidY = midY, hadStones = stones.length > 0;
    w = Math.max(160, Math.round(nextW));
    h = Math.max(64, Math.round(nextH));
    midY = Math.round(h * 0.62);
    houseY = midY;
    var margin = Math.max(46, Math.round(w * 0.14));
    if (flip) { houseX = margin + 12; hackX = w - margin; }
    else { hackX = margin; houseX = w - margin - 12; }
    if (!hadStones) {
      /* Pre-place one stone near the house so the very first frame looks alive */
      stones.push({ x: houseX + (flip ? 14 : -14), y: houseY + 5, vx: 0, vy: 0, team: 1, spin: 0, angle: 0 });
      stones.push({ x: houseX + (flip ? 4 : -4), y: houseY - 6, vx: 0, vy: 0, team: 0, spin: 0, angle: 0 });
      thrower.x = hackX; thrower.y = midY;
      sweeper.x = hackX + (flip ? -38 : 38); sweeper.y = midY - 12;
      thrower.yaw = flip ? Math.PI * 0.5 : -Math.PI * 0.5;
      sweeper.yaw = thrower.yaw;
    } else if (houseX !== prevHouseX || midY !== prevMidY) {
      var dx = houseX - prevHouseX, dy = midY - prevMidY;
      var minY = Math.max(30, Math.round(h * 0.36)), maxY = Math.max(minY + 20, h - 10);
      for (var i = 0; i < stones.length; i++) {
        stones[i].x = clamp(stones[i].x + dx, 10, w - 10);
        stones[i].y = clamp(stones[i].y + dy, minY, maxY);
      }
      thrower.x = clamp(thrower.x + dx, 10, w - 10);
      thrower.y = clamp(thrower.y + dy, minY, maxY);
      sweeper.x = clamp(sweeper.x + dx, 10, w - 10);
      sweeper.y = clamp(sweeper.y + dy, minY, maxY);
    }
  }

  function spawnPuff(x, y, col, count, zV) {
    for (var i = 0; i < count; i++) {
      if (particles.length >= 64) break;
      var a = rng() * Math.PI * 2, spd = 8 + rng() * 18;
      particles.push({
        x: x, y: y, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd * 0.5,
        z: 0.8, vz: (zV || 9) + rng() * 10, life: 0.35 + rng() * 0.3, maxLife: 0.65,
        bt: rng() < 0.4 ? 1.8 : 1.2, color: col
      });
    }
  }

  function scoreEnd() {
    var best = null;
    for (var i = 0; i < stones.length; i++) {
      var d = Math.hypot(stones[i].x - houseX, stones[i].y - houseY);
      if (d <= 28 && (!best || d < best.d)) best = { d: d, team: stones[i].team };
    }
    if (best) {
      scores[best.team]++;
      winTeam = best.team;
      endFlash = 1.6;
      popups.push({ x: houseX, y: houseY - 16, life: 1.3, maxLife: 1.3, color: best.team === 0 ? "#ff8a73" : "#7ee0e8" });
      spawnPuff(houseX, houseY, best.team === 0 ? "#ff8a73" : "#7ee0e8", 12, 16);
    } else {
      winTeam = -1;
      endFlash = 0.6;
    }
  }

  function step(dt) {
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt;
    phaseT += dt;
    var dir = flip ? -1 : 1;
    var minY = Math.max(30, Math.round(h * 0.36)), maxY = Math.max(minY + 20, h - 10);
    if (endFlash > 0) endFlash = Math.max(0, endFlash - dt);
    for (var pui = popups.length - 1; pui >= 0; pui--) {
      popups[pui].life -= dt; popups[pui].y -= dt * 12;
      if (popups[pui].life <= 0) popups.splice(pui, 1);
    }

    if (phase === "windup") {
      thrower.team = turn; sweeper.team = turn;
      thrower.crouch = clamp(phaseT / 0.9, 0, 1);
      thrower.x = lerp(thrower.x, hackX, Math.min(1, dt * 6));
      thrower.y = lerp(thrower.y, midY, Math.min(1, dt * 6));
      sweeper.x = lerp(sweeper.x, hackX + dir * 36, Math.min(1, dt * 5));
      sweeper.y = lerp(sweeper.y, midY - 12, Math.min(1, dt * 5));
      if (phaseT >= 1.1) {
        var span = Math.abs(houseX - hackX);
        var targetVx = dir * Math.sqrt(Math.max(400, 2 * 38 * (span + (rng() - 0.5) * 44)));
        var aimY = (rng() - 0.5) * 18;
        activeStone = { x: hackX + dir * 10, y: midY + (rng() - 0.5) * 4, vx: targetVx, vy: aimY, team: turn, spin: (rng() < 0.5 ? -1 : 1) * 3.8, angle: 0 };
        stones.push(activeStone);
        spawnPuff(activeStone.x, activeStone.y, "#e6f2fa", 5, 7);
        phase = "sliding"; phaseT = 0;
      }
    } else if (phase === "sliding") {
      thrower.crouch = Math.max(0, thrower.crouch - dt * 1.15);
      /* Thrower lunge follow-through glide after release */
      if (phaseT < 0.8) thrower.x = hackX + dir * (V.easeOut(phaseT / 0.8) * 18);
      else thrower.x = lerp(thrower.x, hackX, Math.min(1, dt * 3));
      var allStill = true;
      for (var i = 0; i < stones.length; i++) {
        var st = stones[i], spd = Math.hypot(st.vx, st.vy);
        if (spd > 1.5) {
          allStill = false;
          var friction = (st === activeStone && Math.abs(st.x - houseX) > 40) ? 28 : 42;
          var dec = Math.min(spd, friction * dt);
          /* Real curling lateral curl (stronger as stone slows near house) */
          var curlK = st.spin * (1.2 + (1 - clamp(spd / 140, 0, 1)) * 2.2) * dt;
          var nxDir = -st.vy / spd, nyDir = st.vx / spd;
          st.vx -= (st.vx / spd) * dec; st.vy -= (st.vy / spd) * dec;
          st.vx += nxDir * curlK; st.vy += nyDir * curlK;
          st.x += st.vx * dt; st.y += st.vy * dt;
          st.angle += st.spin * dt;
          st.spin *= Math.pow(0.85, dt);
          if (st.y < minY) { st.y = minY; st.vy = Math.abs(st.vy) * 0.6; }
          if (st.y > maxY) { st.y = maxY; st.vy = -Math.abs(st.vy) * 0.6; }
          if (st.x < 10) { st.x = 10; st.vx = Math.abs(st.vx) * 0.4; }
          if (st.x > w - 10) { st.x = w - 10; st.vx = -Math.abs(st.vx) * 0.4; }
          tracks.push({ x0: st.x - st.vx * dt, y0: st.y - st.vy * dt, x1: st.x, y1: st.y, opacity: 0.45, If: 0.9 });
          if (tracks.length > 48) tracks.shift();
        } else { st.vx = 0; st.vy = 0; }
      }
      /* 2D elastic stone-to-stone collisions */
      for (var a = 0; a < stones.length; a++) {
        for (var b = a + 1; b < stones.length; b++) {
          var s1 = stones[a], s2 = stones[b];
          var dx = s2.x - s1.x, dy = s2.y - s1.y, dist = Math.hypot(dx, dy);
          if (dist > 0.01 && dist < 11) {
            var nx = dx / dist, ny = dy / dist, ov = (11 - dist) * 0.5;
            s1.x -= nx * ov; s1.y -= ny * ov; s2.x += nx * ov; s2.y += ny * ov;
            var rvx = s2.vx - s1.vx, rvy = s2.vy - s1.vy, vn = rvx * nx + rvy * ny;
            if (vn < 0) {
              var imp = -0.92 * vn;
              s1.vx -= imp * nx; s1.vy -= imp * ny;
              s2.vx += imp * nx; s2.vy += imp * ny;
              spawnPuff((s1.x + s2.x) * 0.5, (s1.y + s2.y) * 0.5, "#ffe2a6", 6, 12);
            }
          }
        }
      }
      if (activeStone && Math.hypot(activeStone.vx, activeStone.vy) > 12) {
        sweeper.sweepPhase += dt * 18;
        var sxT = activeStone.x + dir * 16;
        sweeper.x += (sxT - sweeper.x) * Math.min(1, dt * 8);
        sweeper.y += ((activeStone.y - 9) - sweeper.y) * Math.min(1, dt * 8);
        if (rng() < dt * 12) spawnPuff(activeStone.x + dir * 10, activeStone.y, "#e6f2fa", 1, 5);
      }
      if (allStill || phaseT > 6.5) {
        shotsInEnd++; activeStone = null;
        if (shotsInEnd >= 4) { scoreEnd(); phase = "endPause"; phaseT = 0; }
        else { turn = turn === 0 ? 1 : 0; phase = "windup"; phaseT = 0; }
      }
    } else if (phase === "endPause") {
      if (phaseT >= 2.2) {
        stones = []; shotsInEnd = 0; turn = 0; tracks = [];
        phase = "windup"; phaseT = 0;
      }
    }

    for (var ti = tracks.length - 1; ti >= 0; ti--) { tracks[ti].opacity -= dt * 0.2; if (tracks[ti].opacity <= 0.02) tracks.splice(ti, 1); }
    for (var pi = particles.length - 1; pi >= 0; pi--) {
      var pt = particles[pi]; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.z = Math.max(0, pt.z + pt.vz * dt); pt.vz -= 46 * dt; pt.life -= dt;
      if (pt.life <= 0) particles.splice(pi, 1);
    }
  }

  function render(ctx, dark, dpr, opts2) {
    var cg = V.computeCg(w, h);
    var thawFade = opts2 && opts2.thawP > 0.001 ? clamp(1 - opts2.thawP * 1.4, 0, 1) : 1;
    var stoneEndFade = phase === "endPause" ? clamp(1 - Math.max(0, phaseT - 1.3) / 0.9, 0, 1) : 1;

    function iceUnderlay(uCtx, isDark) {
      /* Center line + hog line + concentric pixel curling house clipped inside squircle */
      var hScr = V.SU({ x: houseX, y: houseY, z: 0 });
      var hogX = Math.round(lerp(hackX, houseX, 0.36));
      uCtx.fillStyle = isDark ? "rgba(180,224,250,0.14)" : "rgba(42,98,142,0.14)";
      uCtx.fillRect(0, Math.round(hScr.y), w, 1);
      uCtx.fillStyle = isDark ? "rgba(218,86,74,0.22)" : "rgba(196,68,58,0.20)";
      uCtx.fillRect(hogX, 18, 2, h - 24);
      var rings = [[26, isDark ? "rgba(62,130,196,0.34)" : "rgba(54,126,192,0.36)"], [18, isDark ? "rgba(220,242,255,0.28)" : "rgba(255,255,255,0.68)"], [10, isDark ? "rgba(202,78,66,0.48)" : "rgba(198,68,58,0.46)"], [4, isDark ? "rgba(235,248,255,0.72)" : "rgba(255,255,255,0.88)"]];
      for (var ri = 0; ri < rings.length; ri++) {
        uCtx.fillStyle = rings[ri][1];
        uCtx.beginPath();
        if (typeof uCtx.ellipse === "function") uCtx.ellipse(Math.round(hScr.x), Math.round(hScr.y), rings[ri][0], Math.round(rings[ri][0] * 0.72), 0, 0, Math.PI * 2);
        else uCtx.rect(hScr.x - rings[ri][0], hScr.y - rings[ri][0] * 0.7, rings[ri][0] * 2, rings[ri][0] * 1.4);
        if (typeof uCtx.fill === "function") uCtx.fill();
      }
    }

    var entities = [makeCurler(thrower, false, 0), makeCurler(sweeper, true, 1)];
    for (var i = 0; i < stones.length; i++) {
      var st = stones[i];
      entities.push({ id: "curling:stone-" + i, pos: { x: st.x, y: st.y, z: 0 }, sd: st.angle || 0, opacity: stoneEndFade, aK: 1.0, parts: [{ id: "st", model: st.team === 0 ? STONE_R : STONE_T }] });
    }
    var pParts = [];
    for (var pi = 0; pi < particles.length; pi++) {
      var pt = particles[pi];
      pParts.push({ pos: { x: pt.x, y: pt.y, z: pt.z }, bt: pt.bt * Math.max(0.8, cg), color: pt.color, opacity: clamp(pt.life / pt.maxLife, 0, 1) * 0.92, shape: "pixel", layer: "actor" });
    }
    var outGlows = [];
    if (endFlash > 0 && winTeam >= 0) {
      outGlows.push({ pos: { x: houseX, y: houseY, z: 0 }, Nja: 30 * cg, color: winTeam === 0 ? "rgba(255,104,84,0.58)" : "rgba(92,206,216,0.58)", opacity: clamp(endFlash, 0, 1), space: "ice" });
    }
    V.drawFrame(ctx, { entities: entities, particles: pParts, tracks: tracks, glows: outGlows, iceUnderlay: iceUnderlay }, w, h, dark, dpr || 2, opts2);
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

  return { hiDpi: true, setup: setup, step: step, render: render, actorCount: function () { return 2 + stones.length; } };
}
