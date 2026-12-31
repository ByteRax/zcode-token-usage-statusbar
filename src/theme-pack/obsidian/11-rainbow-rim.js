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

/* W2（IF-v1.1 B.1）：静止棱镜轮廓的四段渐变（rgba 数组便于与冰蓝做数值插值）。
 * FrostRink 冻结（link rinkPhase=frozen）时彩边在数百毫秒内平滑收为冰蓝，解冻／等待恢复原配色；
 * 悬停高光与提交闪光光谱不参与混合——输入反馈与风险提示保持可辨。 */
var ZU_OBS_RIM_IDLE_STOPS = {
  dark: [[66, 133, 244, 0.68], [155, 114, 203, 0.62], [234, 67, 53, 0.42], [251, 188, 4, 0.34]],
  light: [[37, 99, 235, 0.52], [124, 58, 237, 0.48], [225, 29, 72, 0.36], [217, 119, 6, 0.32]]
};
var ZU_OBS_RIM_ICE_STOPS = {
  dark: [[150, 200, 255, 0.66], [188, 224, 255, 0.60], [210, 238, 255, 0.44], [234, 247, 255, 0.34]],
  light: [[14, 110, 180, 0.50], [8, 140, 198, 0.46], [64, 168, 222, 0.36], [140, 205, 242, 0.32]]
};

/* W4（IF-v2 §I）：weatherSummary.light 的光边色调外部偏移（legacy rim 同步响应）。
 * 只染静止轮廓，悬停／闪光光谱不混——输入反馈与风险提示保持可辨；neutral＝无偏移。 */
var ZU_OBS_RIM_WEATHER_STOPS = {
  warm: [[255, 190, 128, 0.60], [255, 178, 102, 0.54], [250, 158, 92, 0.40], [244, 142, 84, 0.30]],
  cool: [[168, 214, 255, 0.60], [130, 190, 255, 0.54], [108, 172, 246, 0.40], [96, 158, 238, 0.30]],
  aurora: [[160, 245, 210, 0.60], [96, 235, 190, 0.54], [78, 214, 208, 0.40], [64, 196, 196, 0.30]],
  holiday: [[250, 140, 160, 0.60], [245, 100, 120, 0.54], [232, 88, 140, 0.40], [214, 78, 130, 0.30]]
};

function zuObsidianRimBlendStops(base, ice, k) {
  var out = [];
  for (var i = 0; i < base.length; i++) {
    out.push([
      Math.round(base[i][0] + (ice[i][0] - base[i][0]) * k),
      Math.round(base[i][1] + (ice[i][1] - base[i][1]) * k),
      Math.round(base[i][2] + (ice[i][2] - base[i][2]) * k),
      Math.round((base[i][3] + (ice[i][3] - base[i][3]) * k) * 1000) / 1000
    ]);
  }
  return out;
}

function zuObsidianRimRgba(c) {
  return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + c[3] + ")";
}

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
  /* 冰场联动（W2）：iceTarget∈{0,1}，iceMix 向目标按帧缓动（~2.6/s，全程约 380ms）。
   * boundsDirty：外部失效信号（滚动／过渡／父容器移动／重挂由宿主监听转交）——没有信号时
   * checkBoundsChanged 不做任何布局读（P1：消除每帧 getBoundingClientRect）。
   * W4：weatherTint（IF-v2 §I）同机制——weatherKind≠neutral 时 weatherMix→1 平滑染色。 */
  var iceTarget = 0, iceMix = 0, boundsDirty = false;
  var weatherKind = "neutral", weatherMix = 0, weatherTarget = 0;

  function pickSpectrum() {
    var pal = (typeof zuObsidianGetPalette === "function" && zuObsidianGetPalette(paletteId)) || ZU_OBSIDIAN_PALETTES.obsidian;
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
      /* 静止／零预算／暂停：冰蓝混合直接贴合目标（无动画帧可跑，不留缓动悬账） */
      if (iceMix !== iceTarget) iceMix = iceTarget;
      if (weatherMix !== weatherTarget) weatherMix = weatherTarget;
      return false;
    }
    var safeDt = Math.min(0.08, Math.max(0.004, dt || 0.016));
    if (iceMix !== iceTarget) {
      var iceDir = iceTarget > iceMix ? 1 : -1;
      iceMix += iceDir * Math.min(Math.abs(iceTarget - iceMix), safeDt * 2.6);
      if ((iceDir > 0 && iceMix > iceTarget) || (iceDir < 0 && iceMix < iceTarget)) iceMix = iceTarget;
    }
    if (weatherMix !== weatherTarget) {
      var wDir = weatherTarget > weatherMix ? 1 : -1;
      weatherMix += wDir * Math.min(Math.abs(weatherTarget - weatherMix), safeDt * 2.4);
      if ((wDir > 0 && weatherMix > weatherTarget) || (wDir < 0 && weatherMix < weatherTarget)) weatherMix = weatherTarget;
    }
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

    /* 1) Crisp resting full-perimeter 1px prism contour (brightens & sweeps on submitFlash).
     *    冰场冻结时按 iceMix 向冰蓝插值（悬停／闪光光谱不混合，风险与输入反馈保持可辨）。 */
    if (typeof ctx.createLinearGradient === "function") {
      var sx = w * (0.5 + 0.42 * Math.sin(phase));
      var baseStops = dark ? ZU_OBS_RIM_IDLE_STOPS.dark : ZU_OBS_RIM_IDLE_STOPS.light;
      var iceStops = dark ? ZU_OBS_RIM_ICE_STOPS.dark : ZU_OBS_RIM_ICE_STOPS.light;
      var idleStops = iceMix > 0.001 ? zuObsidianRimBlendStops(baseStops, iceStops, iceMix) : baseStops;
      /* 天气外部偏移（warm/cool/aurora/holiday）叠在冰蓝混合之后；风险／输入态不混 */
      if (weatherMix > 0.001 && weatherKind !== "neutral" && ZU_OBS_RIM_WEATHER_STOPS[weatherKind]) {
        idleStops = zuObsidianRimBlendStops(idleStops, ZU_OBS_RIM_WEATHER_STOPS[weatherKind], weatherMix);
      }
      var idleG = ctx.createLinearGradient(sx - rw * 0.55, 0, sx + rw * 0.55, h);
      idleG.addColorStop(0, zuObsidianRimRgba(idleStops[0]));
      idleG.addColorStop(0.45, zuObsidianRimRgba(idleStops[1]));
      idleG.addColorStop(0.8, zuObsidianRimRgba(idleStops[2]));
      idleG.addColorStop(1, zuObsidianRimRgba(idleStops[3]));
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
    if (typeof cfg.ambient === "number") {
      var wasLive = ambient > 0.005;
      ambient = cfg.ambient;
      /* 预算归零（policy static／ambient 0）：静止轮廓立即清除，不留最后一帧的彩边残影 */
      if (wasLive && ambient <= 0.005) { clearCanvas(); iceMix = iceTarget; weatherMix = weatherTarget; }
    }
    if (typeof cfg.yieldScale === "number") yieldScale = Math.max(0.2, Math.min(1, cfg.yieldScale));
    if (typeof cfg.enabled === "boolean") {
      enabled = cfg.enabled;
      if (!enabled) { clearPointer(); hoverAlpha = 0; clearCanvas(); if (canvas && canvas.style) canvas.style.display = "none"; }
    }
    if (typeof cfg.paused === "boolean") {
      paused = cfg.paused;
      if (paused) { clearCanvas(); iceMix = iceTarget; weatherMix = weatherTarget; }
    }
  }

  /* W2：冰蓝收边目标。animate=false（静态策略／零预算／禁用／暂停）就地上色不缓动；
   * 返回 true 表示需要动画帧完成过渡（宿主据此决定是否继续 rAF）。 */
  function setIceMix(target, opts) {
    var t = target ? 1 : 0;
    if (iceTarget === t) return false;
    iceTarget = t;
    if (!opts || !opts.animate || !enabled || paused || ambient <= 0.005) { iceMix = t; return false; }
    return true;
  }

  /* W4（IF-v2 §I）：光边色调随 weatherSummary.light 平滑响应；neutral 只撤外部偏移。
   * animate=false（静态策略／零预算）就地贴色，不因天气强制开启动画。 */
  function setWeatherTint(kind, opts) {
    var next = kind && ZU_OBS_RIM_WEATHER_STOPS[kind] ? kind : "neutral";
    var t = next === "neutral" ? 0 : 1;
    if (weatherKind === next && weatherTarget === t) return false;
    weatherKind = next;
    weatherTarget = t;
    if (!opts || !opts.animate || !enabled || paused || ambient <= 0.005) { weatherMix = t; return false; }
    return weatherMix !== weatherTarget;
  }

  function invalidateBounds() { boundsDirty = true; }
  function clearBoundsDirty() { boundsDirty = false; }

  function needsFrame() {
    if (!enabled || paused) return false;
    if (iceMix !== iceTarget) return true;
    if (weatherMix !== weatherTarget) return true;
    return ambient > 0.005;
  }

  function dispose() {
    clearPointer();
    hoverAlpha = 0;
    clearCanvas();
    iceTarget = 0; iceMix = 0; boundsDirty = false;
    weatherKind = "neutral"; weatherMix = 0; weatherTarget = 0;
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
    hostEl = null;
    targetShell = null;
    mounted = false;
  }

  /* W2（P1）：布局读只在有失效信号时发生（滚动／过渡／mutation 由宿主转交 invalidateBounds），
   * 不再有每帧兜底 getBoundingClientRect；断连（节点重挂）用 isConnected 属性即可判定，不读布局。 */
  function checkBoundsChanged() {
    if (!targetShell || !lastRect) return false;
    if (targetShell.isConnected === false) return true;
    if (!boundsDirty) return false;
    boundsDirty = false;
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
    invalidateBounds: invalidateBounds,
    clearBoundsDirty: clearBoundsDirty,
    setIceMix: setIceMix,
    setWeatherTint: setWeatherTint,
    updatePointer: updatePointer,
    clearPointer: clearPointer,
    triggerSubmitFlash: triggerSubmitFlash,
    isBusy: isBusy,
    draw: draw,
    configure: configure,
    needsFrame: needsFrame,
    dispose: dispose,
    info: function () { return { mounted: mounted, frames: frames, active: hoverAlpha > 0.02 || submitFlash > 0.01, hasTarget: !!targetShell, iceMix: iceMix, iceTarget: iceTarget, weatherKind: weatherKind, weatherMix: Math.round(weatherMix * 1000) / 1000 }; }
  };
}
