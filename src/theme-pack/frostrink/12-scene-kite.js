/* FrostRink pixel-art Kite Flying mini-scene (Canvas2D, zero Pixi).
 * Two winter-clad pixel figures running across the frosted composer surface,
 * tugging curved kite strings tied to diamond pixel kites with fluttering
 * ribbon tails bobbing in the breeze, plus faint ice-sparkle particles. */
function zuFrostRinkCreateKiteScene() {
  var w = 260, h = 60, t = 0;
  var runners = [];
  var sparkles = [];

  function setup(nextW, nextH) {
    w = Math.max(96, Math.round(nextW));
    h = Math.max(36, Math.round(nextH));
    var groundY = Math.round(h * 0.72);
    var compact = w < 210;
    runners = compact ? [
      { x: w * 0.34, y: groundY, vx: 22, dir: 1, phase: 0, coat: "#c8463e", scarf: "#f2c14e", kite: "#e85d4a", tail: "#f6d365" }
    ] : [
      { x: w * 0.28, y: groundY, vx: 21, dir: 1, phase: 0, coat: "#c8463e", scarf: "#f2c14e", kite: "#e85d4a", tail: "#f6d365" },
      { x: w * 0.68, y: groundY - 3, vx: -19, dir: -1, phase: 1.9, coat: "#245f66", scarf: "#e88b5a", kite: "#3fa7b0", tail: "#f2e8cf" }
    ];
    sparkles = [];
    for (var i = 0; i < 12; i++) {
      sparkles.push({ x: Math.random() * w, y: Math.random() * h, vx: 6 + Math.random() * 8, phase: Math.random() * 6.28 });
    }
  }

  function step(dt) {
    dt = Math.min(0.05, Math.max(0.001, dt));
    t += dt;
    var leftBound = Math.max(24, w * 0.14), rightBound = Math.min(w - 24, w * 0.86);
    for (var i = 0; i < runners.length; i++) {
      var r = runners[i];
      r.x += r.vx * dt;
      if (r.x < leftBound) { r.x = leftBound; r.vx = Math.abs(r.vx); r.dir = 1; }
      if (r.x > rightBound) { r.x = rightBound; r.vx = -Math.abs(r.vx); r.dir = -1; }
      r.phase += dt * 7.2;
    }
    for (var s = 0; s < sparkles.length; s++) {
      var sp = sparkles[s];
      sp.x += sp.vx * dt;
      sp.y += Math.sin(t * 2 + sp.phase) * dt * 3;
      if (sp.x > w + 2) { sp.x = -2; sp.y = Math.random() * h; }
    }
  }

  function drawRunner(ctx, r, dark) {
    var px = Math.round(r.x), py = Math.round(r.y);
    /* Ground shadow */
    ctx.fillStyle = dark ? "rgba(12,26,42,0.32)" : "rgba(116,162,196,0.36)";
    ctx.fillRect(px - 3, py + 4, 6, 2);
    /* Running legs */
    var stride = Math.sin(r.phase) > 0 ? 1 : 0;
    ctx.fillStyle = "#263240";
    ctx.fillRect(px - 2 + stride, py + 2, 2, 2);
    ctx.fillRect(px + 1 - stride, py + 2, 2, 2);
    /* Winter coat */
    ctx.fillStyle = r.coat;
    ctx.fillRect(px - 2, py - 2, 5, 4);
    /* Trailing scarf */
    ctx.fillStyle = r.scarf;
    ctx.fillRect(px - r.dir * 3, py - 2, 3, 1);
    ctx.fillRect(px - r.dir * 5, py - 1 + (stride ? 0 : 1), 2, 1);
    /* Head + hat */
    ctx.fillStyle = "#f2cfb4";
    ctx.fillRect(px - 1, py - 5, 3, 3);
    ctx.fillStyle = "#eef4fa";
    ctx.fillRect(px - 2, py - 6, 5, 2);
    /* Raised hand holding string */
    var handX = px + r.dir * 3, handY = py - 2;
    var kiteX = Math.round(r.x - r.dir * 20 + Math.sin(t * 2.1 + r.phase * 0.2) * 5);
    var kiteY = Math.round(Math.max(9, h * 0.22 + Math.cos(t * 2.7 + r.phase * 0.2) * 3.5));

    /* Pixel-stepped catenary kite string */
    ctx.fillStyle = dark ? "rgba(218,240,255,0.55)" : "rgba(92,126,158,0.62)";
    var steps = 12;
    for (var k = 1; k < steps; k++) {
      var u = k / steps;
      var sx = handX + (kiteX - handX) * u;
      var sy = handY + (kiteY - handY) * u + Math.sin(u * Math.PI) * 3.5;
      ctx.fillRect(Math.round(sx), Math.round(sy), 1, 1);
    }

    /* Diamond pixel kite */
    ctx.fillStyle = r.kite;
    ctx.fillRect(kiteX, kiteY - 3, 1, 7);
    ctx.fillRect(kiteX - 1, kiteY - 2, 3, 5);
    ctx.fillRect(kiteX - 2, kiteY - 1, 5, 3);
    ctx.fillRect(kiteX - 3, kiteY, 7, 1);
    /* Kite cross rib */
    ctx.fillStyle = "rgba(255,250,240,0.85)";
    ctx.fillRect(kiteX, kiteY - 2, 1, 5);
    ctx.fillRect(kiteX - 2, kiteY, 5, 1);

    /* Fluttering ribbon tail */
    ctx.fillStyle = r.tail;
    for (var tb = 1; tb <= 4; tb++) {
      var tx = kiteX - r.dir * (tb * 3);
      var ty = kiteY + tb + Math.round(Math.sin(t * 6 - tb * 1.1 + r.phase) * 1.6);
      ctx.fillRect(tx, ty, 2, 1);
    }
  }

  function render(ctx, dark) {
    ctx.clearRect(0, 0, w, h);
    /* Drifting winter sparkles */
    ctx.fillStyle = dark ? "rgba(225,244,255,0.45)" : "rgba(255,255,255,0.78)";
    for (var s = 0; s < sparkles.length; s++) {
      ctx.fillRect(Math.round(sparkles[s].x), Math.round(sparkles[s].y), 1, 1);
    }
    for (var i = 0; i < runners.length; i++) drawRunner(ctx, runners[i], dark);
  }

  return { setup: setup, step: step, render: render, actorCount: function () { return runners.length * 2; } };
}
