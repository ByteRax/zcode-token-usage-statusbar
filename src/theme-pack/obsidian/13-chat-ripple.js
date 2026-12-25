/* Chat & home ambient glyph wave-ripple field (clean-room MIT Canvas2D).
 * Simulates expanding damped concentric waves triggered by pointer movement
 * and clicks in empty space, rendering a subtle monospace character grid. */
function zuObsidianCreateRippleField(opts) {
  var doc = opts.doc, win = opts.win;
  var onRipple = typeof opts.onRipple === "function" ? opts.onRipple : function () { };
  var GLYPHS = " .·:+*#%@";
  var canvas = null, host = null, width = 0, height = 0, dpr = 1;
  var cols = 0, rows = 0, cellW = 16, cellH = 22;
  var waves = [], maxWaves = 12, timeSec = 0, frames = 0;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, density = "medium";
  var isHome = true, enabled = true, paused = false, lastMoveAt = 0;

  function densityParams() {
    if (density === "subtle") return { cw: 20, ch: 28, alpha: 0.42 };
    if (density === "full") return { cw: 13, ch: 18, alpha: 0.92 };
    return { cw: 16, ch: 22, alpha: 0.66 };
  }

  function waveColors() {
    var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
    var ink = pal.rippleInk, wave = pal.rippleWave;
    if (accent && accent !== "follow" && ZU_OBSIDIAN_ACCENTS[accent]) {
      var hex = pal.dark ? ZU_OBSIDIAN_ACCENTS[accent].dark : ZU_OBSIDIAN_ACCENTS[accent].light;
      var h = String(hex).replace(/^#/, "");
      if (h.length === 6) wave = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    return { ink: ink, wave: wave, dark: pal.dark };
  }

  function mount(parent) {
    if (!parent) return false;
    if (canvas && host === parent) return true;
    dispose();
    canvas = doc.createElement("canvas");
    canvas.className = "zu-obs-bg-canvas";
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("data-zu-obsidian-ripple", "1");
    parent.appendChild(canvas);
    host = parent;
    return true;
  }

  function resize(w, h) {
    width = Math.max(0, Math.round(w));
    height = Math.max(0, Math.round(h));
    if (!canvas || width <= 0 || height <= 0) return;
    var dp = densityParams();
    cellW = dp.cw;
    cellH = dp.ch;
    cols = Math.max(1, Math.ceil(width / cellW));
    rows = Math.max(1, Math.ceil(height / cellH));
    dpr = Math.min(1.5, Math.max(1, Number(win.devicePixelRatio) || 1));
    var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
  }

  function disturb(localX, localY, strength, countStat) {
    if (!enabled || paused || ambient <= 0.005) return false;
    var x = Number(localX), y = Number(localY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (waves.length >= maxWaves) waves.shift();
    waves.push({ x: x, y: y, r: 0, v: 210 + Math.random() * 45, amp: Math.min(1.4, Math.max(0.25, Number(strength) || 0.9)), life: 1 });
    if (countStat) onRipple();
    return true;
  }

  function disturbMove(localX, localY, nowMs) {
    if (nowMs - lastMoveAt < 110) return false;
    lastMoveAt = nowMs;
    return disturb(localX, localY, 0.42, false);
  }

  function clear() {
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function stepWaves(dt) {
    for (var i = waves.length - 1; i >= 0; i--) {
      var w = waves[i];
      w.r += w.v * dt;
      w.life -= dt * 0.56;
      if (w.life <= 0) waves.splice(i, 1);
    }
  }

  function draw(dt) {
    if (!canvas || !enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0) {
      clear();
      return false;
    }
    var safeDt = Math.min(0.06, Math.max(0, dt || 0.016));
    timeSec += safeDt;
    stepWaves(safeDt);

    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.fillText !== "function") return false;
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    var dp = densityParams();
    var cInfo = waveColors();
    var modeScale = isHome ? 1.0 : 0.72;
    var baseAlpha = dp.alpha * ambient * modeScale * (cInfo.dark ? 0.56 : 0.42);
    ctx.font = Math.max(9, Math.round(cellH * 0.52)) + 'px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    var inkPrefix = "rgba(" + cInfo.ink[0] + "," + cInfo.ink[1] + "," + cInfo.ink[2] + ",";
    var wavePrefix = "rgba(" + cInfo.wave[0] + "," + cInfo.wave[1] + "," + cInfo.wave[2] + ",";
    var gMax = GLYPHS.length - 1;

    for (var r = 0; r < rows; r++) {
      var py = r * cellH + cellH * 0.5;
      for (var c = 0; c < cols; c++) {
        var px = c * cellW + cellW * 0.5;
        var drift = 0.5 + 0.5 * Math.sin(px * 0.012 + timeSec * 0.8) * Math.cos(py * 0.014 - timeSec * 0.55);
        var energy = drift * 0.22;
        var waveEnergy = 0;
        for (var i = 0; i < waves.length; i++) {
          var w = waves[i];
          var d = Math.hypot(px - w.x, py - w.y);
          var ring = Math.exp(-Math.pow((d - w.r) / 34, 2));
          if (ring > 0.01) {
            var contrib = ring * w.amp * w.life;
            waveEnergy += contrib;
            energy += contrib * 0.9;
          }
        }
        if (energy < 0.09) continue;
        var idx = Math.min(gMax, Math.max(1, Math.round(Math.min(1, energy) * gMax)));
        var ch = GLYPHS.charAt(idx);
        var isWave = waveEnergy > 0.14;
        var a = Math.min(0.92, baseAlpha * Math.min(1.4, energy));
        ctx.fillStyle = (isWave ? wavePrefix : inkPrefix) + a.toFixed(3) + ")";
        ctx.fillText(ch, px, py);
      }
    }
    frames++;
    return true;
  }

  function configure(cfg) {
    if (!cfg) return;
    if (cfg.paletteId) paletteId = cfg.paletteId;
    if (cfg.accent) accent = cfg.accent;
    if (typeof cfg.ambient === "number") ambient = cfg.ambient;
    if (typeof cfg.isHome === "boolean") isHome = cfg.isHome;
    if (cfg.density && cfg.density !== density) {
      density = cfg.density;
      if (width > 0 && height > 0) resize(width, height);
    }
    if (typeof cfg.enabled === "boolean") {
      enabled = cfg.enabled;
      if (canvas && canvas.style) canvas.style.display = enabled ? "" : "none";
      if (!enabled) { waves = []; clear(); }
    }
    if (typeof cfg.paused === "boolean") {
      paused = cfg.paused;
      if (paused) clear();
    }
  }

  function dispose() {
    waves = [];
    clear();
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
    host = null;
  }

  return {
    mount: mount,
    resize: resize,
    disturb: disturb,
    disturbMove: disturbMove,
    draw: draw,
    clear: clear,
    configure: configure,
    dispose: dispose,
    info: function () { return { frames: frames, waves: waves.length, cols: cols, rows: rows }; }
  };
}
