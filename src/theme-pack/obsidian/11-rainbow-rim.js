/* Input box hover rainbow prism rim (clean-room MIT Canvas2D overlay).
 * Draws a superellipse-aware (squircle) rounded border around ZCode's
 * [data-composer-layout] that tracks the pointer with a smooth radial prism glow.
 * Yields automatically when data-highspeed-composer="true" or pointer leaves. */
function zuObsidianTraceSuperellipseRect(ctx, x, y, w, h, radii) {
  var r = radii || { tl: 16, tr: 16, br: 16, bl: 16, cornerExp: 1 };
  var exp = Number(r.cornerExp) > 1.05 ? Number(r.cornerExp) : 1;
  ctx.beginPath();
  if (exp <= 1.05) {
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, [r.tl || 0, r.tr || 0, r.br || 0, r.bl || 0]);
      return;
    }
    var tl = Math.max(0, Math.min(r.tl || 0, w * 0.5, h * 0.5));
    var tr = Math.max(0, Math.min(r.tr || 0, w * 0.5, h * 0.5));
    var br = Math.max(0, Math.min(r.br || 0, w * 0.5, h * 0.5));
    var bl = Math.max(0, Math.min(r.bl || 0, w * 0.5, h * 0.5));
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    ctx.arcTo(x + w, y, x + w, y + tr, tr);
    ctx.lineTo(x + w, y + h - br);
    ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
    ctx.lineTo(x + bl, y + h);
    ctx.arcTo(x, y + h, x, y + h - bl, bl);
    ctx.lineTo(x, y + tl);
    ctx.arcTo(x, y, x + tl, y, tl);
    ctx.closePath();
    return;
  }

  /* Parametric superellipse corner: |u|^n + |v|^n = 1 where n = 2 * exp (squircle => exp=2 => n=4). */
  var nPow = 2 / Math.max(1, 2 * exp);
  var steps = 14;
  function cornerPts(cx, cy, rx, ry, a0, a1, first) {
    var rrX = Math.max(0, rx), rrY = Math.max(0, ry);
    if (rrX < 0.5 || rrY < 0.5) {
      if (first) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
      return;
    }
    for (var i = 0; i <= steps; i++) {
      var a = a0 + (a1 - a0) * (i / steps);
      var ca = Math.cos(a), sa = Math.sin(a);
      var px = cx + Math.sign(ca) * Math.pow(Math.abs(ca), nPow) * rrX;
      var py = cy + Math.sign(sa) * Math.pow(Math.abs(sa), nPow) * rrY;
      if (first && i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
  }
  var rtl = Math.max(0, Math.min(r.tl || 0, w * 0.5, h * 0.5));
  var rtr = Math.max(0, Math.min(r.tr || 0, w * 0.5, h * 0.5));
  var rbr = Math.max(0, Math.min(r.br || 0, w * 0.5, h * 0.5));
  var rbl = Math.max(0, Math.min(r.bl || 0, w * 0.5, h * 0.5));
  cornerPts(x + rtl, y + rtl, rtl, rtl, Math.PI, Math.PI * 1.5, true);
  cornerPts(x + w - rtr, y + rtr, rtr, rtr, Math.PI * 1.5, Math.PI * 2, false);
  cornerPts(x + w - rbr, y + h - rbr, rbr, rbr, 0, Math.PI * 0.5, false);
  cornerPts(x + rbl, y + h - rbl, rbl, rbl, Math.PI * 0.5, Math.PI, false);
  ctx.closePath();
}

function zuObsidianCreateRimController(opts) {
  var doc = opts.doc, win = opts.win;
  var onHover = typeof opts.onHover === "function" ? opts.onHover : function () { };
  var canvas = null, hostEl = null, targetShell = null, lastRect = null, lastRadii = null;
  var ptrX = -9999, ptrY = -9999, hoverAlpha = 0, targetAlpha = 0, wasActive = false;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, yieldScale = 1.0, enabled = true, paused = false;
  var frames = 0, mounted = false;

  function rimStops() {
    var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
    if (accent && accent !== "follow" && ZU_OBSIDIAN_ACCENTS[accent]) {
      return pal.dark ? ZU_OBSIDIAN_ACCENTS[accent].rimDark : ZU_OBSIDIAN_ACCENTS[accent].rimLight;
    }
    return pal.rimStops;
  }

  function ensureCanvas(shell) {
    var parent = shell && shell.parentElement ? shell.parentElement : null;
    if (!parent) return null;
    if (canvas && hostEl !== parent) {
      if (typeof canvas.remove === "function") canvas.remove();
      canvas = null;
    }
    if (!canvas) {
      canvas = doc.createElement("canvas");
      canvas.className = "zu-obs-rim-canvas";
      canvas.setAttribute("aria-hidden", "true");
      canvas.setAttribute("data-zu-obsidian-rim", "1");
      if (canvas.style) {
        canvas.style.position = "absolute";
        canvas.style.pointerEvents = "none";
      }
      parent.appendChild(canvas);
      hostEl = parent;
    }
    return canvas;
  }

  function syncGeometry(comp) {
    if (!enabled || !comp || comp.isHighspeed || !comp.shell) {
      if (canvas && canvas.style) canvas.style.display = "none";
      targetShell = null;
      return false;
    }
    var cv = ensureCanvas(comp.shell);
    if (!cv) return false;
    targetShell = comp.shell;
    lastRect = comp.rect;
    lastRadii = comp.radii;
    var parentRect = hostEl.getBoundingClientRect ? hostEl.getBoundingClientRect() : comp.rect;
    var left = comp.rect.x - parentRect.x - 1;
    var top = comp.rect.y - parentRect.y - 1;
    var w = comp.rect.width + 2, h = comp.rect.height + 2;
    var dpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
    var pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
    if (cv.width !== pw || cv.height !== ph) {
      cv.width = pw;
      cv.height = ph;
    }
    if (cv.style) {
      cv.style.display = "";
      cv.style.left = left + "px";
      cv.style.top = top + "px";
      cv.style.width = w + "px";
      cv.style.height = h + "px";
    }
    mounted = true;
    return true;
  }

  function clearCanvas() {
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function updatePointer(clientX, clientY) {
    ptrX = clientX;
    ptrY = clientY;
    if (!enabled || paused || !lastRect) { targetAlpha = 0; return false; }
    var dx = ptrX < lastRect.x ? lastRect.x - ptrX : (ptrX > lastRect.x + lastRect.width ? ptrX - (lastRect.x + lastRect.width) : 0);
    var dy = ptrY < lastRect.y ? lastRect.y - ptrY : (ptrY > lastRect.y + lastRect.height ? ptrY - (lastRect.y + lastRect.height) : 0);
    var dist = Math.hypot(dx, dy);
    var inside = dist === 0;
    var range = 160;
    var nextAlpha = inside ? 1 : (dist < range ? Math.max(0, 1 - dist / range) * 0.78 : 0);
    targetAlpha = nextAlpha;
    if (inside && !wasActive) { wasActive = true; onHover(); }
    else if (dist > 28) wasActive = false;
    return nextAlpha > 0.01;
  }

  function clearPointer() {
    ptrX = -9999;
    ptrY = -9999;
    targetAlpha = 0;
    wasActive = false;
  }

  function draw(dt, force) {
    if (!canvas || !lastRect || paused || !enabled || ambient <= 0.005) {
      if (hoverAlpha > 0) { hoverAlpha = 0; clearCanvas(); }
      return false;
    }
    var step = Math.min(1, Math.max(0.08, (dt || 0.016) * 10));
    hoverAlpha += (targetAlpha - hoverAlpha) * step;
    if (Math.abs(targetAlpha - hoverAlpha) < 0.008) hoverAlpha = targetAlpha;
    if (hoverAlpha <= 0.008 && !force) {
      clearCanvas();
      return false;
    }
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.createRadialGradient !== "function") return false;
    var dpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
    var w = lastRect.width + 2, h = lastRect.height + 2;
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (hoverAlpha <= 0.008) return false;

    var lx = ptrX - lastRect.x + 1, ly = ptrY - lastRect.y + 1;
    var radius = Math.max(200, Math.min(360, Math.max(w, h) * 0.44));
    var stops = rimStops();
    var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
    var alpha = hoverAlpha * yieldScale * Math.min(1, ambient * 1.15) * (pal.dark ? 0.98 : 0.86);

    ctx.save();
    ctx.globalAlpha = alpha;
    zuObsidianTraceSuperellipseRect(ctx, 1, 1, lastRect.width, lastRect.height, lastRadii);
    var grad = ctx.createRadialGradient(lx, ly, 0, lx, ly, radius);
    grad.addColorStop(0, pal.dark ? "rgba(255,255,255,1.0)" : stops[0]);
    var seg = stops.length;
    for (var i = 0; i < seg; i++) {
      var pos = Math.min(0.96, 0.16 + (i / seg) * 0.76);
      grad.addColorStop(pos, stops[i]);
    }
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = grad;
    ctx.stroke();

    /* Subtle outer halo along the same edge */
    ctx.globalAlpha = alpha * 0.56;
    ctx.lineWidth = 6.0;
    ctx.stroke();
    ctx.restore();
    frames++;
    return true;
  }

  function configure(cfg) {
    if (!cfg) return;
    if (cfg.paletteId) paletteId = cfg.paletteId;
    if (cfg.accent) accent = cfg.accent;
    if (typeof cfg.ambient === "number") ambient = cfg.ambient;
    if (typeof cfg.yieldScale === "number") yieldScale = Math.max(0.2, Math.min(1, cfg.yieldScale));
    if (typeof cfg.enabled === "boolean") {
      enabled = cfg.enabled;
      if (!enabled) { clearPointer(); hoverAlpha = 0; clearCanvas(); if (canvas && canvas.style) canvas.style.display = "none"; }
    }
    if (typeof cfg.paused === "boolean") {
      paused = cfg.paused;
      if (paused) clearCanvas();
    }
  }

  function needsFrame() {
    return enabled && !paused && ambient > 0.005 && (hoverAlpha > 0.008 || targetAlpha > 0.008);
  }

  function dispose() {
    clearPointer();
    hoverAlpha = 0;
    clearCanvas();
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
    hostEl = null;
    targetShell = null;
    mounted = false;
  }

  return {
    syncGeometry: syncGeometry,
    updatePointer: updatePointer,
    clearPointer: clearPointer,
    draw: draw,
    configure: configure,
    needsFrame: needsFrame,
    dispose: dispose,
    info: function () { return { mounted: mounted, frames: frames, active: hoverAlpha > 0.02, hasTarget: !!targetShell }; }
  };
}
