/* FrostRink Penguin Belly-Slide Parade mini-scene (Canvas2D, zero Pixi).
 * Original FrostRink voxel scene using zuFrVoxel.drawFrame:
 *   - 4-5 cute voxel penguins with unique colored knit scarves
 *   - Waddle parade -> joyful belly-slide toboggan train -> playful hop
 *   - Twin ice-spray trails, breath puffs, and randomized direction per freeze! */
function zuFrostRinkCreatePenguinsScene(opts) {
  var V = zuFrVoxel, U = V.U, mu = V.mu, lerp = V.lerp, clamp = V.clamp;
  var seed = opts && Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 20261226;
  var rng = V.AU(V.BU(seed, 808));
  var w = 640, h = 104, t = 2.0, dir = (V.BU(seed, 31) & 1) === 0 ? 1 : -1;
  var penguins = [], particles = [], tracks = [];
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

  function setup(nextW, nextH) {
    w = Math.max(160, Math.round(nextW));
    h = Math.max(64, Math.round(nextH));
    var count = w < 360 ? 3 : w < 520 ? 4 : 5;
    if (penguins.length === count) return;
    penguins = [];
    var midY = Math.round(h * 0.64);
    for (var i = 0; i < count; i++) {
      penguins.push({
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
        hopZ: 0, hopV: 0
      });
    }
  }

  function step(dt) {
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt;
    var minY = Math.max(34, Math.round(h * 0.4)), maxY = Math.max(minY + 18, h - 10);
    for (var i = 0; i < penguins.length; i++) {
      var p = penguins[i];
      /* Follow-the-leader wave: leader flips mode every ~3.8s, followers cascade 0.36s behind */
      var waveT = t - i * 0.36;
      var wantMode = (Math.floor(Math.max(0, waveT) / 3.8) % 2 === 0) ? "slide" : "waddle";
      if (p.mode !== wantMode) { p.mode = wantMode; p.modeT = 0; p.hopV = wantMode === "slide" ? 24 : 18; }
      p.modeT += dt;
      var spd = p.mode === "slide" ? 62 : 28;
      p.x += dir * spd * dt;
      p.phase += dt * (p.mode === "slide" ? 5 : 10);
      p.y = clamp(p.baseY + Math.sin(t * 1.6 + i * 1.3) * 6, minY, maxY);
      if (p.hopV !== 0 || p.hopZ > 0) {
        p.hopZ += p.hopV * dt;
        p.hopV -= 68 * dt;
        if (p.hopZ <= 0) {
          p.hopZ = 0; p.hopV = 0;
          for (var sp = 0; sp < 4; sp++) {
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

  return { hiDpi: true, setup: setup, step: step, render: render, actorCount: function () { return penguins.length; } };
}
