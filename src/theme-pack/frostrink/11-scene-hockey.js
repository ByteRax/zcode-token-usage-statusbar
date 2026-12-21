/* FrostRink pixel-art Ice Hockey mini-scene (Canvas2D, zero Pixi).
 * Mirrors the Google AI Studio winter prompt-box easter egg: left/right red-net
 * goals, two goalies tracking the puck, red/white vs dark-teal pixel skaters
 * with stride frames, skate trails, shadows, passing/shooting AI and goal flash. */
function zuFrostRinkCreateHockeyScene(opts) {
  var onGoal = typeof opts.onGoal === "function" ? opts.onGoal : function () { };
  var w = 260, h = 60;
  var trails = [];
  var celebration = 0, celebrationTeam = 0;
  var puck = { x: 130, y: 30, vx: 38, vy: 12, owner: null, cooldown: 0 };
  var skaters = [];
  var goalies = [];
  var t = 0;

  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW));
    h = Math.max(36, Math.round(nextH));
    var rinkSpan = Math.min(w - 28, Math.max(120, Math.round(w * 0.56)));
    var leftGoalX = Math.round((w - rinkSpan) * 0.5);
    var rightGoalX = Math.round((w + rinkSpan) * 0.5);
    var midY = Math.round(h * 0.52);
    goalies = [
      { x: leftGoalX + 8, y: midY, team: 0, dir: 1, goalX: leftGoalX },
      { x: rightGoalX - 8, y: midY, team: 1, dir: -1, goalX: rightGoalX }
    ];
    var compact = w < 220;
    skaters = compact ? [
      { x: w * 0.42, y: midY - 6, vx: 0, vy: 0, team: 0, role: 0, dir: 1, phase: 0 },
      { x: w * 0.58, y: midY + 6, vx: 0, vy: 0, team: 1, role: 0, dir: -1, phase: 1.8 }
    ] : [
      { x: w * 0.44, y: midY - 9, vx: 0, vy: 0, team: 0, role: 0, dir: 1, phase: 0.2 },
      { x: w * 0.52, y: midY + 11, vx: 0, vy: 0, team: 0, role: 1, dir: 1, phase: 2.1 },
      { x: w * 0.48, y: midY + 2, vx: 0, vy: 0, team: 1, role: 0, dir: -1, phase: 1.1 },
      { x: w * 0.54, y: midY - 7, vx: 0, vy: 0, team: 1, role: 1, dir: -1, phase: 3.4 }
    ];
    resetPuck(1);
    trails = [];
  }

  function resetPuck(dir) {
    puck.x = w * 0.5;
    puck.y = h * 0.52 + (Math.random() - 0.5) * 8;
    puck.vx = (dir >= 0 ? 1 : -1) * (26 + Math.random() * 18);
    puck.vy = (Math.random() - 0.5) * 18;
    puck.owner = null;
    puck.cooldown = 0.25;
  }

  function step(dt) {
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt;
    var leftGoalX = goalies[0].goalX, rightGoalX = goalies[1].goalX;
    var minY = 12, maxY = Math.max(22, h - 10);
    if (celebration > 0) celebration = Math.max(0, celebration - dt);
    if (puck.cooldown > 0) puck.cooldown = Math.max(0, puck.cooldown - dt);

    /* Goalies track puck vertically within crease */
    var creaseTop = Math.max(minY + 2, h * 0.52 - 7);
    var creaseBot = Math.min(maxY - 2, h * 0.52 + 7);
    for (var g = 0; g < goalies.length; g++) {
      var gl = goalies[g];
      var targetY = Math.max(creaseTop, Math.min(creaseBot, puck.y));
      gl.y += (targetY - gl.y) * Math.min(1, dt * 6);
    }

    /* Update skaters */
    for (var i = 0; i < skaters.length; i++) {
      var s = skaters[i];
      var tx = puck.x, ty = puck.y;
      var atkGoalX = s.team === 0 ? rightGoalX - 6 : leftGoalX + 6;
      if (puck.owner === s) {
        tx = atkGoalX;
        ty = h * 0.52 + Math.sin(t * 2.4 + s.role * 2) * Math.min(12, h * 0.22);
      } else if (s.role === 1) {
        /* Support wing spreads out slightly */
        tx = puck.x + (s.team === 0 ? -16 : 16);
        ty = puck.y + (puck.y > h * 0.5 ? -11 : 11);
      }
      var dx = tx - s.x, dy = ty - s.y;
      var dist = Math.hypot(dx, dy) || 1;
      var maxSpeed = puck.owner === s ? 34 : 39;
      var ax = (dx / dist) * maxSpeed, ay = (dy / dist) * maxSpeed;
      /* Soft separation between skaters */
      for (var j = 0; j < skaters.length; j++) {
        if (i === j) continue;
        var ox = s.x - skaters[j].x, oy = s.y - skaters[j].y;
        var od = Math.hypot(ox, oy);
        if (od > 0.1 && od < 12) {
          ax += (ox / od) * 26;
          ay += (oy / od) * 26;
        }
      }
      s.vx += (ax - s.vx) * Math.min(1, dt * 4.5);
      s.vy += (ay - s.vy) * Math.min(1, dt * 4.5);
      s.x = Math.max(leftGoalX + 10, Math.min(rightGoalX - 10, s.x + s.vx * dt));
      s.y = Math.max(minY, Math.min(maxY, s.y + s.vy * dt));
      if (Math.abs(s.vx) > 2) s.dir = s.vx >= 0 ? 1 : -1;
      s.phase += dt * (4 + Math.hypot(s.vx, s.vy) * 0.15);

      if (Math.random() < dt * 9 && trails.length < 40) {
        trails.push({ x: s.x, y: s.y + 4, life: 1 });
      }

      /* Take possession or shoot */
      var pd = Math.hypot(puck.x - s.x, puck.y - s.y);
      if (puck.owner === null && puck.cooldown <= 0 && pd < 8) {
        puck.owner = s;
      } else if (puck.owner === s) {
        puck.x = s.x + s.dir * 5;
        puck.y = s.y + 3;
        var distGoal = Math.abs(atkGoalX - s.x);
        if (distGoal < Math.max(36, (rightGoalX - leftGoalX) * 0.34) && Math.random() < dt * 2.2) {
          /* Shoot toward goal */
          var sdx = atkGoalX - puck.x, sdy = (h * 0.52 + (Math.random() - 0.5) * 10) - puck.y;
          var sd = Math.hypot(sdx, sdy) || 1;
          puck.vx = (sdx / sd) * 92;
          puck.vy = (sdy / sd) * 92;
          puck.owner = null;
          puck.cooldown = 0.28;
        }
      }
    }

    /* Free puck physics */
    if (puck.owner === null) {
      puck.x += puck.vx * dt;
      puck.y += puck.vy * dt;
      puck.vx *= Math.pow(0.45, dt);
      puck.vy *= Math.pow(0.45, dt);
      if (puck.y < minY) { puck.y = minY; puck.vy = Math.abs(puck.vy) * 0.8; }
      if (puck.y > maxY) { puck.y = maxY; puck.vy = -Math.abs(puck.vy) * 0.8; }
      /* Goalie save check */
      for (var k = 0; k < goalies.length; k++) {
        var gk = goalies[k];
        if (Math.hypot(puck.x - gk.x, puck.y - gk.y) < 6) {
          puck.vx = gk.dir * (48 + Math.random() * 22);
          puck.vy = (Math.random() - 0.5) * 44;
          puck.cooldown = 0.18;
        }
      }
      /* Goal or board bounce */
      var inGoalMouth = Math.abs(puck.y - h * 0.52) <= 7;
      if (puck.x <= leftGoalX + 2) {
        if (inGoalMouth) { celebration = 1.1; celebrationTeam = 1; onGoal(); resetPuck(1); }
        else { puck.x = leftGoalX + 3; puck.vx = Math.abs(puck.vx) * 0.8; }
      } else if (puck.x >= rightGoalX - 2) {
        if (inGoalMouth) { celebration = 1.1; celebrationTeam = 0; onGoal(); resetPuck(-1); }
        else { puck.x = rightGoalX - 3; puck.vx = -Math.abs(puck.vx) * 0.8; }
      }
    }

    for (var tr = trails.length - 1; tr >= 0; tr--) {
      trails[tr].life -= dt * 0.85;
      if (trails[tr].life <= 0) trails.splice(tr, 1);
    }
  }

  function drawGoal(ctx, x, cy, isRight, dark) {
    var gx = Math.round(isRight ? x - 2 : x - 5);
    var gy = Math.round(cy - 7);
    ctx.fillStyle = dark ? "rgba(180,220,248,0.22)" : "rgba(190,220,240,0.45)";
    ctx.fillRect(gx, gy, 7, 14);
    /* Net mesh */
    ctx.fillStyle = dark ? "rgba(160,196,224,0.45)" : "rgba(128,158,184,0.58)";
    for (var ny = gy + 2; ny < gy + 13; ny += 3) ctx.fillRect(gx + 1, ny, 5, 1);
    for (var nx = gx + 2; nx < gx + 6; nx += 2) ctx.fillRect(nx, gy + 1, 1, 12);
    /* Red frame */
    ctx.fillStyle = "#c43d36";
    ctx.fillRect(gx, gy, 7, 1);
    ctx.fillRect(gx, gy + 13, 7, 1);
    ctx.fillRect(isRight ? gx + 6 : gx, gy, 1, 14);
  }

  function drawSkater(ctx, x, y, team, dir, phase, isGoalie, dark) {
    var px = Math.round(x), py = Math.round(y);
    /* Shadow on ice */
    ctx.fillStyle = dark ? "rgba(12,26,42,0.34)" : "rgba(116,162,196,0.38)";
    ctx.fillRect(px - 3, py + 4, 6, 2);
    /* Stick */
    ctx.fillStyle = dark ? "#8d7460" : "#5e4a3d";
    var sx = px + dir * 3;
    ctx.fillRect(sx, py + 1, 1, 3);
    ctx.fillRect(sx + (dir > 0 ? 0 : -2), py + 4, 3, 1);
    /* Legs / skates */
    var stride = isGoalie ? 0 : (Math.sin(phase) > 0 ? 1 : 0);
    ctx.fillStyle = "#263240";
    ctx.fillRect(px - 2, py + 2 + stride, 2, 2);
    ctx.fillRect(px + 1, py + 2 + (1 - stride), 2, 2);
    /* Jersey (Team 0: red/cream, Team 1: dark teal) */
    ctx.fillStyle = team === 0 ? "#c8463e" : "#245f66";
    ctx.fillRect(px - 2, py - 2, 5, 4);
    ctx.fillStyle = team === 0 ? "#f2ebe4" : "#8ac4c8";
    ctx.fillRect(px - 2, py, 5, 1);
    /* Head + knit beanie */
    ctx.fillStyle = "#f2cfb4";
    ctx.fillRect(px - 1, py - 5, 3, 3);
    ctx.fillStyle = team === 0 ? "#e8eef5" : "#2f787e";
    ctx.fillRect(px - 2, py - 6, 5, 2);
    ctx.fillStyle = team === 0 ? "#c8463e" : "#d8eef0";
    ctx.fillRect(px - 1, py - 7, 3, 1);
  }

  function render(ctx, dark) {
    ctx.clearRect(0, 0, w, h);
    /* Skate trails */
    for (var i = 0; i < trails.length; i++) {
      var tr = trails[i];
      ctx.fillStyle = dark ? "rgba(220,244,255," + (tr.life * 0.28).toFixed(2) + ")" : "rgba(255,255,255," + (tr.life * 0.65).toFixed(2) + ")";
      ctx.fillRect(Math.round(tr.x), Math.round(tr.y), 2, 1);
    }
    /* Goals */
    if (goalies.length === 2) {
      drawGoal(ctx, goalies[0].goalX, h * 0.52, false, dark);
      drawGoal(ctx, goalies[1].goalX, h * 0.52, true, dark);
    }
    /* Depth-sort skaters & goalies by Y */
    var actors = goalies.map(function (g) { return { x: g.x, y: g.y, team: g.team, dir: g.dir, phase: 0, goalie: true }; })
      .concat(skaters.map(function (s) { return { x: s.x, y: s.y, team: s.team, dir: s.dir, phase: s.phase, goalie: false }; }));
    actors.sort(function (a, b) { return a.y - b.y; });
    for (var a = 0; a < actors.length; a++) {
      var act = actors[a];
      drawSkater(ctx, act.x, act.y, act.team, act.dir, act.phase, act.goalie, dark);
    }
    /* Puck */
    ctx.fillStyle = dark ? "#d8ecff" : "#1d2a38";
    ctx.fillRect(Math.round(puck.x) - 1, Math.round(puck.y) - 1, 3, 2);
    /* Subtle goal celebration sparkle */
    if (celebration > 0) {
      var gx = celebrationTeam === 0 ? goalies[1].goalX - 4 : goalies[0].goalX + 4;
      ctx.fillStyle = celebrationTeam === 0 ? "rgba(235,96,82," + (celebration * 0.7).toFixed(2) + ")" : "rgba(72,196,198," + (celebration * 0.7).toFixed(2) + ")";
      ctx.fillRect(Math.round(gx) - 2, Math.round(h * 0.52 - 11 - (1.1 - celebration) * 6), 4, 2);
    }
  }

  return { setup: setup, step: step, render: render, actorCount: function () { return skaters.length + goalies.length + 1; } };
}
