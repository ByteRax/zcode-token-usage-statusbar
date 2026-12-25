/* Input box hover rainbow prism rim (clean-room MIT Canvas2D overlay).
 * Draws a razor-sharp 1.35px superellipse-aware (squircle) prism border around
 * [data-composer-layout] with pointer-tracking 4-color spectral gradient,
 * subtle inner glass sheen, tight outer halo, and quiet resting edge contour.
 * Yields automatically when data-highspeed-composer="true", and dims softly
 * via yieldScale while FrostRink is frozen. */
var ZU_OBS_RIM_SPECTRUMS = Object.freeze({
  obsidian: Object.freeze({
    dark: [[0, "rgba(255,255,255,0.96)"], [0.24, "#4285F4"], [0.50, "#9B72CB"], [0.74, "#EA4335"], [0.92, "#FBBC04"], [1, "rgba(251,188,4,0)"]],
    light: [[0, "#0EA5E9"], [0.24, "#2563EB"], [0.50, "#7C3AED"], [0.76, "#E11D48"], [0.92, "#D97706"], [1, "rgba(217,119,6,0)"]]
  }),
  warm: Object.freeze({
    dark: [[0, "rgba(255,246,238,0.95)"], [0.26, "#F6BD60"], [0.54, "#F0A37E"], [0.82, "#D97757"], [1, "rgba(217,119,87,0)"]],
    light: [[0, "#F59E0B"], [0.26, "#D97706"], [0.56, "#EA580C"], [0.84, "#C25934"], [1, "rgba(194,89,52,0)"]]
  }),
  cobalt: Object.freeze({
    dark: [[0, "rgba(240,249,255,0.96)"], [0.26, "#7CE2FF"], [0.56, "#4285F4"], [0.86, "#1B49B2"], [1, "rgba(27,73,178,0)"]],
    light: [[0, "#0EA5E9"], [0.26, "#0284C7"], [0.56, "#2563EB"], [0.86, "#4F46E5"], [1, "rgba(79,70,229,0)"]]
  }),
  iris: Object.freeze({
    dark: [[0, "rgba(245,243,255,0.95)"], [0.26, "#DDD6FE"], [0.56, "#A58AF8"], [0.86, "#6D28D9"], [1, "rgba(109,40,217,0)"]],
    light: [[0, "#8B5CF6"], [0.26, "#7C3AED"], [0.56, "#9333EA"], [0.86, "#DB2777"], [1, "rgba(219,39,119,0)"]]
  }),
  amber: Object.freeze({
    dark: [[0, "rgba(255,251,235,0.95)"], [0.26, "#FDE68A"], [0.56, "#F2B84B"], [0.86, "#D97706"], [1, "rgba(217,119,6,0)"]],
    light: [[0, "#F59E0B"], [0.26, "#D97706"], [0.56, "#EA580C"], [0.86, "#B45309"], [1, "rgba(180,83,9,0)"]]
  }),
  mono: Object.freeze({
    dark: [[0, "rgba(248,250,252,0.92)"], [0.28, "#E2E8F0"], [0.60, "#94A3B8"], [0.88, "#64748B"], [1, "rgba(100,116,139,0)"]],
    light: [[0, "#334155"], [0.28, "#475569"], [0.60, "#64748B"], [0.88, "#94A3B8"], [1, "rgba(148,163,184,0)"]]
  })
});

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

  /* Parametric superellipse corner: |u|^n + |v|^n = 1 where n = 2 * exp. */
  var nPow = 2 / Math.max(1, 2 * exp);
  var steps = 16;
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
  var ptrX = -9999, ptrY = -9999, smoothX = -9999, smoothY = -9999, velBoost = 0, hoverAlpha = 0, targetAlpha = 0, wasActive = false;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, yieldScale = 1.0, enabled = true, paused = false;
  var frames = 0, mounted = false, phase = 0, submitFlash = 0;

  function pickSpectrum() {
    var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
    var key = accent && accent !== "follow" && ZU_OBS_RIM_SPECTRUMS[accent]
      ? accent
      : (paletteId === "warm" || paletteId === "alabaster" ? "warm" : "obsidian");
    var spec = ZU_OBS_RIM_SPECTRUMS[key] || ZU_OBS_RIM_SPECTRUMS.obsidian;
    return { dark: pal.dark, stops: pal.dark ? spec.dark : spec.light };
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
    var refEl = (cv.offsetParent && typeof cv.offsetParent.getBoundingClientRect === "function") ? cv.offsetParent : hostEl;
    var parentRect = refEl.getBoundingClientRect ? refEl.getBoundingClientRect() : comp.rect;
    var pad = 4;
    var left = comp.rect.x - parentRect.x - pad;
    var top = comp.rect.y - parentRect.y - pad;
    var w = comp.rect.width + pad * 2, h = comp.rect.height + pad * 2;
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
      cv.style.right = "auto";
      cv.style.bottom = "auto";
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
    if (ptrX > -5000 && ptrY > -5000) {
      var spd = Math.hypot(clientX - ptrX, clientY - ptrY);
      if (spd > 1) velBoost = Math.min(1, velBoost + Math.min(0.45, spd / 95));
    }
    ptrX = clientX;
    ptrY = clientY;
    if (smoothX < -5000) { smoothX = clientX; smoothY = clientY; }
    if (!enabled || paused || !lastRect) { targetAlpha = 0; return false; }
    var dx = ptrX < lastRect.x ? lastRect.x - ptrX : (ptrX > lastRect.x + lastRect.width ? ptrX - (lastRect.x + lastRect.width) : 0);
    var dy = ptrY < lastRect.y ? lastRect.y - ptrY : (ptrY > lastRect.y + lastRect.height ? ptrY - (lastRect.y + lastRect.height) : 0);
    var dist = Math.hypot(dx, dy);
    var inside = dist === 0;
    var range = 240;
    var nextAlpha = inside ? 1 : (dist < range ? Math.max(0, 1 - dist / range) * 0.85 : 0);
    targetAlpha = nextAlpha;
    if (inside && !wasActive) { wasActive = true; onHover(); }
    else if (dist > 28) wasActive = false;
    return nextAlpha > 0.01;
  }

  function clearPointer() {
    ptrX = -9999;
    ptrY = -9999;
    smoothX = -9999;
    smoothY = -9999;
    velBoost = 0;
    targetAlpha = 0;
    wasActive = false;
  }

  function fillSpectralStops(grad, stops) {
    for (var i = 0; i < stops.length; i++) grad.addColorStop(stops[i][0], stops[i][1]);
    return grad;
  }

  function draw(dt, force) {
    if (!canvas || !lastRect || paused || !enabled || ambient <= 0.005) {
      if (hoverAlpha > 0) { hoverAlpha = 0; clearCanvas(); }
      return false;
    }
    var safeDt = Math.min(0.08, Math.max(0.004, dt || 0.016));
    if (submitFlash > 0) submitFlash = Math.max(0, submitFlash - safeDt * 2.1);
    phase += safeDt * (0.28 + submitFlash * 3.8);
    var step = Math.min(1, Math.max(0.12, safeDt * 12));
    hoverAlpha += (targetAlpha - hoverAlpha) * step;
    if (Math.abs(targetAlpha - hoverAlpha) < 0.008) hoverAlpha = targetAlpha;
    if (smoothX > -5000 && ptrX > -5000) {
      var pStep = Math.min(1, Math.max(0.14, safeDt * 15));
      smoothX += (ptrX - smoothX) * pStep;
      smoothY += (ptrY - smoothY) * pStep;
    }
    velBoost = Math.max(0, velBoost - safeDt * 2.2);

    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.createRadialGradient !== "function") return false;
    var dpr = Math.min(2, Math.max(1, Number(win.devicePixelRatio) || 1));
    var pad = 4;
    var rw = lastRect.width, rh = lastRect.height;
    var w = rw + pad * 2, h = rh + pad * 2;
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var spec = pickSpectrum();
    var dark = spec.dark;
    var stops = spec.stops;
    var effA = yieldScale * Math.min(1, ambient * 1.15);

    /* 1) Crisp resting full-perimeter 1px prism contour (brightens & sweeps on submitFlash) */
    if (typeof ctx.createLinearGradient === "function") {
      var sx = w * (0.5 + 0.42 * Math.sin(phase));
      var idleG = ctx.createLinearGradient(sx - rw * 0.55, 0, sx + rw * 0.55, h);
      idleG.addColorStop(0, dark ? "rgba(66,133,244,0.68)" : "rgba(37,99,235,0.52)");
      idleG.addColorStop(0.45, dark ? "rgba(155,114,203,0.62)" : "rgba(124,58,237,0.48)");
      idleG.addColorStop(0.8, dark ? "rgba(234,67,53,0.42)" : "rgba(225,29,72,0.36)");
      idleG.addColorStop(1, dark ? "rgba(251,188,4,0.34)" : "rgba(217,119,6,0.32)");
      ctx.save();
      ctx.globalAlpha = Math.min(1, effA * ((dark ? 0.78 : 0.68) + submitFlash * 0.65));
      zuObsidianTraceSuperellipseRect(ctx, pad + 0.5, pad + 0.5, rw - 1, rh - 1, lastRadii);
      ctx.lineWidth = 1.15 + submitFlash * 1.45;
      ctx.strokeStyle = idleG;
      ctx.stroke();
      ctx.restore();
    }

    if (hoverAlpha <= 0.008 && submitFlash <= 0.01 && !force) {
      frames++;
      return true;
    }
    if (hoverAlpha <= 0.008 && submitFlash <= 0.01) return false;

    var lx = (smoothX > -5000 ? smoothX : lastRect.x + rw * 0.5) - lastRect.x + pad;
    var ly = (smoothY > -5000 ? smoothY : lastRect.y + rh * 0.5) - lastRect.y + pad;
    var radius = Math.max(200, Math.min(265, Math.max(rw, rh) * 0.34)) + velBoost * 34 + submitFlash * 60;
    var haloR = radius * 1.18;
    var activeA = Math.min(1, Math.max(hoverAlpha, submitFlash * 0.92) * effA * ((dark ? 0.96 : 0.88) + velBoost * 0.16));

    /* 2) Clipped subtle radial inner glass sheen */
    if (typeof ctx.save === "function" && typeof ctx.clip === "function" && typeof ctx.fillRect === "function") {
      ctx.save();
      zuObsidianTraceSuperellipseRect(ctx, pad + 0.5, pad + 0.5, rw - 1, rh - 1, lastRadii);
      ctx.clip();
      var sheenR = dark ? 210 : 200;
      var sheen = ctx.createRadialGradient(lx, ly, 0, lx, ly, sheenR);
      if (dark) {
        sheen.addColorStop(0, "rgba(238,245,255,0.068)");
        sheen.addColorStop(0.42, "rgba(206,224,250,0.026)");
        sheen.addColorStop(0.8, "rgba(180,202,238,0.006)");
        sheen.addColorStop(1, "rgba(180,202,238,0)");
      } else {
        sheen.addColorStop(0, "rgba(59,130,246,0.062)");
        sheen.addColorStop(0.46, "rgba(124,58,237,0.035)");
        sheen.addColorStop(1, "rgba(59,130,246,0)");
      }
      ctx.globalAlpha = activeA;
      ctx.fillStyle = sheen;
      ctx.fillRect(pad, pad, rw, rh);
      ctx.restore();
    }

    /* 3) Tight outer spectral bloom (4.2px @ 0.40 alpha) */
    ctx.save();
    zuObsidianTraceSuperellipseRect(ctx, pad + 0.5, pad + 0.5, rw - 1, rh - 1, lastRadii);
    var haloGrad = fillSpectralStops(ctx.createRadialGradient(lx, ly, 0, lx, ly, haloR), stops);
    ctx.globalAlpha = activeA * 0.40;
    ctx.lineWidth = 4.2;
    ctx.strokeStyle = haloGrad;
    ctx.stroke();

    /* 4) Dual-pass crisp spectral edge (1.85px soft underlay + 1.15px razor-sharp core) */
    var sharpGrad = fillSpectralStops(ctx.createRadialGradient(lx, ly, 0, lx, ly, radius), stops);
    ctx.globalAlpha = activeA * 0.62;
    ctx.lineWidth = dark ? 1.85 : 1.95;
    ctx.strokeStyle = sharpGrad;
    ctx.stroke();
    ctx.globalAlpha = activeA;
    ctx.lineWidth = dark ? 1.15 : 1.25;
    ctx.strokeStyle = sharpGrad;
    ctx.stroke();
    ctx.restore();

    /* 5) Masked mirror specular highlight + 3 async prism glints */
    if (typeof ctx.globalCompositeOperation === "string") {
      ctx.save();
      zuObsidianTraceSuperellipseRect(ctx, pad + 1.0, pad + 1.0, rw - 2, rh - 2, lastRadii);
      var specG = ctx.createRadialGradient(lx, ly, 0, lx, ly, radius * 0.72);
      specG.addColorStop(0, dark ? "rgba(255,255,255,0.68)" : "rgba(255,255,255,0.82)");
      specG.addColorStop(0.5, dark ? "rgba(220,234,255,0.22)" : "rgba(219,234,254,0.32)");
      specG.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalAlpha = activeA * (dark ? 0.52 : 0.40);
      ctx.lineWidth = 0.9;
      ctx.strokeStyle = specG;
      ctx.stroke();
      if (typeof ctx.fillRect === "function") {
        var glints = [
          [0.18, 0, 1.35, 0.2],
          [0.52, rh, 1.72, 1.9],
          [0.84, 0, 1.18, 3.6]
        ];
        for (var gi = 0; gi < glints.length; gi++) {
          var gp = glints[gi];
          var tw = Math.sin(phase * gp[2] * 3.1 + gp[3]);
          if (tw <= 0.15) continue;
          var ga = Math.pow(tw, 6) * activeA * (dark ? 0.78 : 0.52);
          var gx = pad + rw * gp[0], gy = pad + gp[1];
          var gr = 7 + 5 * tw;
          var gg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
          gg.addColorStop(0, "rgba(255,255,255," + ga.toFixed(3) + ")");
          gg.addColorStop(0.45, dark ? "rgba(148,197,255," + (ga * 0.45).toFixed(3) + ")" : "rgba(59,130,246," + (ga * 0.35).toFixed(3) + ")");
          gg.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = gg;
          ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
        }
      }
      ctx.restore();
    }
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
    return enabled && !paused && ambient > 0.005;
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

  function checkBoundsChanged() {
    if (!targetShell || !lastRect) return false;
    if (targetShell.isConnected === false) return true;
    if (typeof targetShell.getBoundingClientRect !== "function") return false;
    var b = targetShell.getBoundingClientRect();
    if (!b || b.width <= 0 || b.height <= 0) return false;
    return Math.abs(b.width - lastRect.width) > 0.5 ||
      Math.abs(b.height - lastRect.height) > 0.5 ||
      Math.abs(b.left - lastRect.x) > 0.5 ||
      Math.abs(b.top - lastRect.y) > 0.5;
  }

  function triggerSubmitFlash() {
    if (!enabled || paused || ambient <= 0.005) return false;
    submitFlash = 1.0;
    return true;
  }

  function isBusy() {
    return submitFlash > 0.01 || Math.abs(targetAlpha - hoverAlpha) > 0.01;
  }

  return {
    syncGeometry: syncGeometry,
    checkBoundsChanged: checkBoundsChanged,
    updatePointer: updatePointer,
    clearPointer: clearPointer,
    triggerSubmitFlash: triggerSubmitFlash,
    isBusy: isBusy,
    draw: draw,
    configure: configure,
    needsFrame: needsFrame,
    dispose: dispose,
    info: function () { return { mounted: mounted, frames: frames, active: hoverAlpha > 0.02 || submitFlash > 0.01, hasTarget: !!targetShell }; }
  };
}
