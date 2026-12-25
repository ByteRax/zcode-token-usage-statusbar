/* Dense alphanumeric glyph-matrix wave-ripple field (clean-room MIT).
 * Renders a crisp 10px monospace matrix (0-9, a-z, A-Z; 7x15px cells) modulated
 * by smooth value-noise patches and slow stochastic glyph flips. Pointer motion
 * and clicks launch damped chromatic prism waves (blue/violet/coral/amber).
 * Uses a single-draw-call WebGL2 glyph-atlas shader on GPU for smooth 60fps
 * (~12k cells at 1080p), with a lightweight Canvas2D fallback for unit tests
 * and environments without WebGL2. */
function zuObsidianCreateRippleField(opts) {
  var doc = opts.doc, win = opts.win;
  var onRipple = typeof opts.onRipple === "function" ? opts.onRipple : function () { };
  var DIGITS = "0123456789";
  var LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  var GLYPHS = DIGITS + LETTERS; // 62 chars
  var GLYPH_COUNT = GLYPHS.length;
  var SPECTRA_DARK = [
    [66, 133, 244],   // cobalt blue
    [155, 114, 203],  // iris violet
    [234, 67, 53],    // coral red
    [251, 188, 4]     // amber gold
  ];
  var SPECTRA_LIGHT = [
    [37, 99, 235],
    [124, 58, 237],
    [234, 67, 53],
    [217, 119, 6]
  ];
  var WARM_DARK = [
    [148, 74, 52],
    [217, 119, 87],
    [238, 155, 122],
    [246, 189, 96]
  ];

  var canvas = null, host = null, width = 0, height = 0, dpr = 1;
  var cols = 0, rows = 0, cellW = 7, cellH = 15, fontSize = 10;
  var waves = [], maxWaves = 10, timeSec = 0, frames = 0;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, density = "medium";
  var isHome = true, enabled = true, paused = false, lastMoveAt = 0;

  /* WebGL2 state */
  var mode = "none", gl = null, prog = null, atlasTex = null, cellTex = null;
  var uniforms = {}, cellData = null, baseGlyph = null, baseNoise = null, flipTick = null;

  function densityParams() {
    if (density === "subtle") return { cw: 9, ch: 19, fs: 10, scale: 0.76 };
    if (density === "full") return { cw: 6, ch: 13, fs: 9, scale: 1.12 };
    return { cw: 7, ch: 15, fs: 10, scale: 1.0 };
  }

  function hash2(a, b) {
    var h = (a * 374761393 + b * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function valNoise(x, y) {
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var fx = x - x0, fy = y - y0;
    var sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    var top = hash2(x0, y0) + (hash2(x0 + 1, y0) - hash2(x0, y0)) * sx;
    var bot = hash2(x0, y0 + 1) + (hash2(x0 + 1, y0 + 1) - hash2(x0, y0 + 1)) * sx;
    return top + (bot - top) * sy;
  }

  function fbm(x, y) {
    return (valNoise(x, y) * 4 + valNoise(x * 2.1 + 7, y * 2.1 + 3) * 2 + valNoise(x * 4.3 + 13, y * 4.3 + 11)) / 7;
  }

  function pickGlyph(c, r, tick) {
    var isDigit = hash2(c * 7 + tick * 13, r * 11 + tick * 3) < 0.30;
    var p = hash2(c * 131 + tick, r * 197 + tick * 7);
    return isDigit ? Math.floor(p * DIGITS.length) : DIGITS.length + Math.floor(p * LETTERS.length);
  }

  function spectrumColors() {
    var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
    var list = pal.dark ? (paletteId === "warm" ? WARM_DARK : SPECTRA_DARK) : SPECTRA_LIGHT;
    if (accent && accent !== "follow" && ZU_OBSIDIAN_ACCENTS[accent]) {
      var hexes = pal.dark ? ZU_OBSIDIAN_ACCENTS[accent].rimDark : ZU_OBSIDIAN_ACCENTS[accent].rimLight;
      list = hexes.map(function (hex) {
        var h = String(hex).replace(/^#/, "");
        if (h.length !== 6) return [102, 157, 246];
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
      });
    }
    return { dark: pal.dark, ink: pal.rippleInk, spec: list };
  }

  var VS = [
    "#version 300 es",
    "precision mediump float;",
    "const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));",
    "void main(){ gl_Position = vec4(P[gl_VertexID], 0.0, 1.0); }"
  ].join("\n");

  var FS = [
    "#version 300 es",
    "precision mediump float;",
    "uniform sampler2D uAtlas;",
    "uniform sampler2D uCells;",
    "uniform vec2 uRes;",
    "uniform vec2 uGrid;",
    "uniform vec2 uCellPx;",
    "uniform vec2 uAtlasCell;",
    "uniform float uGlyphCount;",
    "uniform vec3 uInk;",
    "uniform vec3 uSpec0;",
    "uniform vec3 uSpec1;",
    "uniform vec3 uSpec2;",
    "uniform vec3 uSpec3;",
    "out vec4 outColor;",
    "vec3 sampleSpec(float t){",
    "  float x = clamp(t, 0.0, 1.0) * 3.0;",
    "  if (x < 1.0) return mix(uSpec0, uSpec1, x);",
    "  if (x < 2.0) return mix(uSpec1, uSpec2, x - 1.0);",
    "  return mix(uSpec2, uSpec3, x - 2.0);",
    "}",
    "void main(){",
    "  vec2 pos = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);",
    "  vec2 cell = floor(pos / uCellPx);",
    "  if (cell.x < 0.0 || cell.y < 0.0 || cell.x >= uGrid.x || cell.y >= uGrid.y) { outColor = vec4(0.0); return; }",
    "  vec4 data = texelFetch(uCells, ivec2(cell), 0);",
    "  float alpha = data.g;",
    "  if (alpha <= 0.004) { outColor = vec4(0.0); return; }",
    "  float gIdx = floor(data.r * 255.0 + 0.5);",
    "  vec2 local = pos - cell * uCellPx;",
    "  vec2 uv = vec2((gIdx * uAtlasCell.x + local.x * uAtlasCell.x / uCellPx.x) / (uGlyphCount * uAtlasCell.x), local.y / uCellPx.y);",
    "  float cov = texture(uAtlas, uv).a;",
    "  if (cov <= 0.01) { outColor = vec4(0.0); return; }",
    "  vec3 col = mix(uInk, sampleSpec(data.a), data.b);",
    "  float a = alpha * cov;",
    "  outColor = vec4(col * a, a);",
    "}"
  ].join("\n");

  function buildAtlas(g, dp) {
    var aw = Math.max(12, Math.round(dp.cw * 2));
    var ah = Math.max(24, Math.round(dp.ch * 2));
    var atl = doc.createElement("canvas");
    atl.width = aw * GLYPH_COUNT;
    atl.height = ah;
    var c = null;
    try { c = atl.getContext("2d"); } catch (e) { }
    if (!c || typeof c.fillText !== "function") return null;
    c.clearRect(0, 0, atl.width, atl.height);
    c.fillStyle = "#ffffff";
    c.font = "500 " + (dp.fs * 2) + 'px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    c.textAlign = "center";
    c.textBaseline = "middle";
    for (var i = 0; i < GLYPH_COUNT; i++) {
      c.fillText(GLYPHS.charAt(i), i * aw + aw * 0.5, ah * 0.5 + 1);
    }
    var tex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, atl);
    return { tex: tex, aw: aw, ah: ah };
  }

  var atlasAw = 14, atlasAh = 30;

  function disposeGL() {
    if (gl) {
      try {
        if (atlasTex) gl.deleteTexture(atlasTex);
        if (cellTex) gl.deleteTexture(cellTex);
        if (prog) gl.deleteProgram(prog);
        var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
        if (ext && typeof ext.loseContext === "function") ext.loseContext();
      } catch (e) { }
    }
    gl = null; prog = null; atlasTex = null; cellTex = null; uniforms = {};
  }

  function initGL(cv) {
    try {
      var g = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!g || (g.isContextLost && g.isContextLost())) return false;
      function comp(t, s) {
        var sh = g.createShader(t);
        g.shaderSource(sh, s);
        g.compileShader(sh);
        if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) { g.deleteShader(sh); return null; }
        return sh;
      }
      var vs = comp(g.VERTEX_SHADER, VS), fs = comp(g.FRAGMENT_SHADER, FS);
      if (!vs || !fs) return false;
      var p = g.createProgram();
      g.attachShader(p, vs); g.attachShader(p, fs); g.linkProgram(p);
      g.deleteShader(vs); g.deleteShader(fs);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) { g.deleteProgram(p); return false; }
      var atl = buildAtlas(g, densityParams());
      if (!atl) { g.deleteProgram(p); return false; }
      var ct = g.createTexture();
      g.bindTexture(g.TEXTURE_2D, ct);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      gl = g; prog = p; atlasTex = atl.tex; cellTex = ct;
      atlasAw = atl.aw; atlasAh = atl.ah;
      ["uAtlas", "uCells", "uRes", "uGrid", "uCellPx", "uAtlasCell", "uGlyphCount", "uInk", "uSpec0", "uSpec1", "uSpec2", "uSpec3"].forEach(function (n) {
        uniforms[n] = g.getUniformLocation(p, n);
      });
      mode = "webgl2";
      return true;
    } catch (e) {
      disposeGL();
      return false;
    }
  }

  function rebuildGrid() {
    var total = cols * rows;
    if (total <= 0) return;
    cellData = new Uint8Array(total * 4);
    baseGlyph = new Uint8Array(total);
    baseNoise = new Float32Array(total);
    flipTick = new Float32Array(total);
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var idx = r * cols + c;
        var px = c * cellW, py = r * cellH;
        var patch = 0.30 + 0.70 * Math.max(0, Math.min(1, (fbm(px / 72 + 31, py / 72 + 17) - 0.32) / 0.36));
        var cloud = 0.24 + 0.76 * Math.max(0, Math.min(1, (fbm(px / 110, py / 110) - 0.28) / 0.44));
        baseNoise[idx] = patch * cloud;
        baseGlyph[idx] = pickGlyph(c, r, 0);
        flipTick[idx] = hash2(c * 19, r * 37) * 4.0;
      }
    }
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
    if (!initGL(canvas)) mode = "2d";
    return true;
  }

  function resize(w, h) {
    width = Math.max(0, Math.round(w));
    height = Math.max(0, Math.round(h));
    if (!canvas || width <= 0 || height <= 0) return;
    var dp = densityParams();
    cellW = dp.cw; cellH = dp.ch; fontSize = dp.fs;
    var nextCols = Math.max(1, Math.ceil(width / cellW));
    var nextRows = Math.max(1, Math.ceil(height / cellH));
    var gridChanged = nextCols !== cols || nextRows !== rows || !cellData;
    cols = nextCols; rows = nextRows;
    dpr = Math.min(1.5, Math.max(1, Number(win.devicePixelRatio) || 1));
    var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    if (gridChanged) rebuildGrid();
  }

  function disturb(localX, localY, strength, countStat) {
    if (!enabled || paused || ambient <= 0.005) return false;
    var x = Number(localX), y = Number(localY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (waves.length >= maxWaves) waves.shift();
    waves.push({ x: x, y: y, r: 0, v: 225 + Math.random() * 55, amp: Math.min(1.4, Math.max(0.35, Number(strength) || 0.95)), life: 1, hueBase: Math.random() });
    if (countStat) onRipple();
    return true;
  }

  function disturbMove(localX, localY, nowMs) {
    if (nowMs - lastMoveAt < 75) return false;
    lastMoveAt = nowMs;
    return disturb(localX, localY, 0.72, false);
  }

  function clear() {
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;
    if (mode === "webgl2" && gl && !(gl.isContextLost && gl.isContextLost())) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else {
      var ctx = null;
      try { ctx = canvas.getContext("2d"); } catch (e) { }
      if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function stepWaves(dt) {
    for (var i = waves.length - 1; i >= 0; i--) {
      var w = waves[i];
      w.r += w.v * dt;
      w.life -= dt * 0.52;
      if (w.life <= 0) waves.splice(i, 1);
    }
  }

  function fillCellData(cInfo, dp) {
    var modeScale = isHome ? 1.0 : 0.78;
    var idleBase = (cInfo.dark ? 0.28 : 0.26) * ambient * dp.scale * modeScale;
    var wCount = waves.length;
    var tTick = Math.floor(timeSec * 2.0);
    for (var r = 0; r < rows; r++) {
      var py = r * cellH + cellH * 0.5;
      var rowOff = r * cols;
      for (var c = 0; c < cols; c++) {
        var idx = rowOff + c;
        var px = c * cellW + cellW * 0.5;
        /* Slow ambient stochastic flip (~2 flips/sec across ~15% of cells) */
        var phaseBucket = Math.floor((timeSec + flipTick[idx]) * 0.85);
        var gIdx = hash2(c * 29 + phaseBucket, r * 43 + phaseBucket * 3) < 0.16
          ? pickGlyph(c, r, tTick)
          : baseGlyph[idx];
        var breath = 0.76 + 0.24 * Math.sin(timeSec * 0.62 + px * 0.008 - py * 0.006);
        var alpha = idleBase * baseNoise[idx] * breath;
        var prism = 0;
        var hue = 0;

        /* Ambient subtle color nebula shimmer along outer corners/sides */
        var neb = 0.5 + 0.5 * Math.sin(px * 0.006 + timeSec * 0.28) * Math.cos(py * 0.009 - timeSec * 0.22);
        if (neb > 0.48) {
          prism = Math.min(0.82, (neb - 0.48) * 1.45);
          hue = (px / Math.max(1, width) * 0.85 + py / Math.max(1, height) * 0.25 + timeSec * 0.06) % 1;
          alpha += (neb - 0.48) * 0.22 * ambient * modeScale;
        }

        if (wCount > 0) {
          var wSum = 0;
          var hSum = 0;
          for (var i = 0; i < wCount; i++) {
            var w = waves[i];
            var d = Math.hypot(px - w.x, py - w.y);
            var delta = d - w.r;
            var ring = Math.exp(-(delta * delta) / 1450);
            if (ring > 0.015) {
              var sub = Math.cos(delta * 0.11) * 0.35 + 0.65;
              var e = ring * sub * w.amp * w.life;
              wSum += e;
              hSum += e * ((delta * 0.012 + w.hueBase + 10) % 1);
            }
          }
          if (wSum > 0.02) {
            alpha += Math.min(0.68, wSum * 0.62 * ambient);
            prism = Math.min(1, prism + Math.min(0.88, wSum * 0.95));
            hue = (hSum / wSum) % 1;
            if (wSum > 0.22) gIdx = pickGlyph(c, r, tTick + 1);
          }
        }

        var o = idx * 4;
        cellData[o] = gIdx;
        cellData[o + 1] = Math.min(255, Math.max(0, Math.round(Math.min(0.82, alpha) * 255)));
        cellData[o + 2] = Math.min(255, Math.max(0, Math.round(prism * 255)));
        cellData[o + 3] = Math.min(255, Math.max(0, Math.round(((hue % 1) + 1) % 1 * 255)));
      }
    }
  }

  function draw2DFallback(cInfo, dp) {
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.fillText !== "function") return false;
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = fontSize + 'px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    /* Sample coarsely in 2D fallback to keep CPU light */
    var step = width > 500 ? 2 : 1;
    var spec = cInfo.spec;
    for (var r = 0; r < rows; r += step) {
      var py = r * cellH + cellH * 0.5;
      for (var c = 0; c < cols; c += step) {
        var o = (r * cols + c) * 4;
        var a = cellData[o + 1] / 255;
        if (a < 0.025) continue;
        var m = cellData[o + 2] / 255;
        var hi = Math.min(spec.length - 1, Math.floor((cellData[o + 3] / 255) * spec.length));
        var col = m > 0.25 ? spec[hi] : cInfo.ink;
        ctx.fillStyle = "rgba(" + col[0] + "," + col[1] + "," + col[2] + "," + a.toFixed(3) + ")";
        ctx.fillText(GLYPHS.charAt(cellData[o] % GLYPH_COUNT), c * cellW + cellW * 0.5, py);
      }
    }
    return true;
  }

  function draw(dt) {
    if (!canvas || !enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0 || !cellData) {
      clear();
      return false;
    }
    var safeDt = Math.min(0.06, Math.max(0, dt || 0.016));
    timeSec += safeDt;
    stepWaves(safeDt);

    var dp = densityParams();
    var cInfo = spectrumColors();
    fillCellData(cInfo, dp);

    if (mode === "webgl2" && gl && prog && !(gl.isContextLost && gl.isContextLost())) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(uniforms.uAtlas, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, cellTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, cellData);
      gl.uniform1i(uniforms.uCells, 1);
      gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
      gl.uniform2f(uniforms.uGrid, cols, rows);
      gl.uniform2f(uniforms.uCellPx, cellW * dpr, cellH * dpr);
      gl.uniform2f(uniforms.uAtlasCell, atlasAw, atlasAh);
      gl.uniform1f(uniforms.uGlyphCount, GLYPH_COUNT);
      gl.uniform3f(uniforms.uInk, cInfo.ink[0] / 255, cInfo.ink[1] / 255, cInfo.ink[2] / 255);
      var sp = cInfo.spec;
      gl.uniform3f(uniforms.uSpec0, sp[0][0] / 255, sp[0][1] / 255, sp[0][2] / 255);
      gl.uniform3f(uniforms.uSpec1, sp[1][0] / 255, sp[1][1] / 255, sp[1][2] / 255);
      gl.uniform3f(uniforms.uSpec2, sp[2][0] / 255, sp[2][1] / 255, sp[2][2] / 255);
      gl.uniform3f(uniforms.uSpec3, sp[3][0] / 255, sp[3][1] / 255, sp[3][2] / 255);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
      return true;
    }

    if (draw2DFallback(cInfo, dp)) {
      frames++;
      return true;
    }
    return false;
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
    disposeGL();
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
    host = null;
    cellData = null;
    baseGlyph = null;
    baseNoise = null;
    flipTick = null;
    mode = "none";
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
    info: function () { return { mode: mode, frames: frames, waves: waves.length, cols: cols, rows: rows }; }
  };
}
