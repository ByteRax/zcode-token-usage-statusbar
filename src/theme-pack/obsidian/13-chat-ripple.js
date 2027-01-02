/* Dense alphanumeric glyph-matrix wave-ripple field (clean-room MIT).
 * Full parity with Obsidian Prism's visual & physical architecture:
 *   1. Real 2D damped wave equation (5-point Laplacian double-buffer Float32Array)
 *      with spatial fbm turbulence, borderCells=6 damping, wave interference,
 *      TANH_LUT soft limiting, and per-cell gradient-slope prism dispersion.
 *   2. calmZones soft attenuation (alpha * 0.45, 36px feather) around home greeting.
 *   3. Drifting noise clouds (cloudDrift: 8) + 3-period nebula wash (8.4/10.8/12.8s).
 *   4. triggerLiftoffBurst (send double impulse) & triggerTideSwell (bottom 3-wave).
 *   5. Four-edge feathering (edgeFeather: 0.05) + light-mode cool-ink mixing
 *      (lightInkCool [74,90,118], lightCoolMix 0.68, lightAlphaScale 0.72).
 *   6. OffscreenCanvas + Web Worker ("worker-webgl2") with texSubImage2D dirty-row
 *      in-place updates, atlas caching, idle sleep, and main-thread fallback. */
function zuObsidianRippleWorkerMain() {
  "use strict";
  var gl = null, prog = null, atlasTex = null, cellTex = null, uniforms = {};
  var atlasKey = "", atlasAw = 14, atlasAh = 30;
  var cellTexW = 0, cellTexH = 0;
  var cellData = null, baseNoise = null;
  var waveCur = null, wavePrev = null, waveNext = null, waveTurb = null, waveBorder = null;
  var fieldActive = false;
  var TANH_LUT = new Float32Array(513);
  for (var ti = 0; ti < 513; ti++) TANH_LUT[ti] = Math.tanh(ti * 0.01);
  function fTanh(x) {
    var a = x < 0 ? -x : x;
    var v = a >= 5.12 ? 1 : TANH_LUT[(a * 100 + 0.5) | 0];
    return x < 0 ? -v : v;
  }
  var cols = 0, rows = 0, width = 0, height = 0, dpr = 1;
  var cellW = 7, cellH = 15, fontSize = 10, densityScale = 1.0;
  var glyphs = "", digitsLen = 10, glyphCount = 62;
  var timeSec = 0, frames = 0, waveAccum = 0, prismBurst = 0;
  var WAVE_STEP = 1 / 600, MAX_SUBSTEPS = 18;
  var dirtyMinRow = -1, dirtyMaxRow = -1, forceFullUpload = true;
  var lastFlipAt = 0, lastDrawMs = 0, lastReportMs = 0;
  var rafId = null, wakeTimer = null, paused = false, slowBreath = false, enabled = true, isHome = true;
  var ambient = 0.75, dark = true, ink = [196, 208, 224];
  var spec = [[66, 133, 244], [155, 114, 203], [234, 67, 53], [251, 188, 4]];
  var ptrX = 0.5, ptrY = 0.92, ptrTX = 0.5, ptrTY = 0.92, ptrS = 0, ptrTS = 0;
  var calmZones = new Float32Array(16), calmCount = 0;
  var fullUploads = 0, subUploads = 0, disposed = false, peakWave = 0;
  var canvas = null, vsSrc = "", fsSrc = "";
  /* R2（IF-R2.0 §4a）：Worker 侧实计——scheduled/fired/draw/ticks/ipc 随 stats 上报宿主合并 */
  var ctS = 0, ctF = 0, ctD = 0, ctT = 0, ctI = 0;
  function post(msg) { ctI++; self.postMessage(msg); }

  function now() {
    return typeof performance === "object" && performance && typeof performance.now === "function"
      ? performance.now() : Date.now();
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
    return isDigit ? Math.floor(p * digitsLen) : digitsLen + Math.floor(p * (glyphCount - digitsLen));
  }
  function markDirtyRow(r) {
    if (r < 0 || r >= rows) return;
    if (dirtyMinRow < 0 || r < dirtyMinRow) dirtyMinRow = r;
    if (dirtyMaxRow < 0 || r > dirtyMaxRow) dirtyMaxRow = r;
  }
  function ensureAtlas() {
    if (!gl || typeof OffscreenCanvas !== "function") return false;
    var aw = Math.max(12, Math.round(cellW * 2));
    var ah = Math.max(24, Math.round(cellH * 2));
    var key = aw + "x" + ah + "|" + fontSize;
    if (atlasTex && atlasKey === key) return true;
    var atl = new OffscreenCanvas(aw * glyphCount, ah);
    var c = atl.getContext("2d");
    if (!c) return false;
    c.clearRect(0, 0, atl.width, atl.height);
    c.fillStyle = "#ffffff";
    c.font = "500 " + (fontSize * 2) + "px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    c.textAlign = "center";
    c.textBaseline = "middle";
    for (var i = 0; i < glyphCount; i++) {
      c.fillText(glyphs.charAt(i), i * aw + aw * 0.5, ah * 0.5 + 1);
    }
    if (!atlasTex) atlasTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atl);
    atlasAw = aw; atlasAh = ah; atlasKey = key;
    return true;
  }
  function rebuildGrid() {
    var total = cols * rows;
    if (total <= 0) return;
    cellData = new Uint8Array(total * 4);
    baseNoise = new Float32Array(total);
    waveCur = new Float32Array(total);
    wavePrev = new Float32Array(total);
    waveNext = new Float32Array(total);
    waveTurb = new Float32Array(total);
    waveBorder = new Float32Array(total);
    fieldActive = false; peakWave = 0;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var idx = r * cols + c;
        var px = c * cellW, py = r * cellH;
        var patch = 0.30 + 0.70 * Math.max(0, Math.min(1, (fbm(px / 60 + 31, py / 60 + 17) - 0.34) / 0.34));
        var cloud = 0.22 + 0.78 * Math.max(0, Math.min(1, (fbm(px / 100, py / 100) - 0.30) / 0.42));
        var n = patch * cloud;
        baseNoise[idx] = n;
        waveTurb[idx] = 0.34 + 0.14 * (fbm(px / 180 + 5, py / 180 + 9) - 0.5) * 2.0; // turbulence=0.45 analog
        var dEdge = Math.min(c, r, cols - 1 - c, rows - 1 - r);
        waveBorder[idx] = dEdge >= 6 ? 1.0 : (0.86 + 0.14 * (dEdge / 6));
        var o = idx * 4;
        cellData[o] = pickGlyph(c, r, 0);
        cellData[o + 1] = Math.round(n * 255);
        cellData[o + 2] = 128; // B: wave height (128 = 0)
        cellData[o + 3] = 128; // A: reserved / calm
      }
    }
    forceFullUpload = true;
    dirtyMinRow = 0; dirtyMaxRow = rows - 1;
    lastFlipAt = timeSec;
  }
  function injectImpulse(cssX, cssY, amp, radCells) {
    if (!waveCur || cols <= 2 || rows <= 2) return;
    var cc = cssX / Math.max(1, cellW), cr = cssY / Math.max(1, cellH);
    var rC = Math.max(1, Math.min(12, radCells || 3.2));
    var c0 = Math.max(1, Math.floor(cc - rC * 1.8));
    var c1 = Math.min(cols - 2, Math.ceil(cc + rC * 1.8));
    var r0 = Math.max(1, Math.floor(cr - rC * 1.8));
    var r1 = Math.min(rows - 2, Math.ceil(cr + rC * 1.8));
    var inv2 = 1 / Math.max(0.5, 2 * rC * rC);
    for (var r = r0; r <= r1; r++) {
      for (var c = c0; c <= c1; c++) {
        var dx = c - cc, dy = r - cr;
        var g = Math.exp(-(dx * dx + dy * dy) * inv2);
        if (g > 0.02) {
          var idx = r * cols + c;
          waveCur[idx] = fTanh(waveCur[idx] + amp * g);
          markDirtyRow(r);
        }
      }
    }
    fieldActive = true;
    peakWave = Math.max(peakWave, Math.abs(amp));
  }
  function stepWaveField(dt) {
    if (!fieldActive || !waveCur || cols <= 2 || rows <= 2) { waveAccum = 0; return; }
    waveAccum = Math.min(waveAccum + dt, WAVE_STEP * MAX_SUBSTEPS);
    var steps = 0;
    while (waveAccum >= WAVE_STEP && steps < MAX_SUBSTEPS) {
      var damp = 0.9905;
      for (var r = 1; r < rows - 1; r++) {
        var ro = r * cols;
        for (var c = 1; c < cols - 1; c++) {
          var i = ro + c;
          var lap = (waveCur[i - 1] + waveCur[i + 1] + waveCur[i - cols] + waveCur[i + cols]) - 4.0 * waveCur[i];
          var k = waveTurb[i];
          var nxt = (2.0 * waveCur[i] - wavePrev[i] + lap * k) * damp * waveBorder[i];
          waveNext[i] = nxt > 1.6 ? 1.6 : (nxt < -1.6 ? -1.6 : nxt);
        }
      }
      var tmp = wavePrev; wavePrev = waveCur; waveCur = waveNext; waveNext = tmp;
      waveAccum -= WAVE_STEP;
      steps++;
    }
    var maxA = 0;
    for (var r2 = 0; r2 < rows; r2++) {
      var ro2 = r2 * cols;
      var rowChanged = false;
      for (var c2 = 0; c2 < cols; c2++) {
        var idx = ro2 + c2;
        var v = waveCur[idx];
        var av = v < 0 ? -v : v;
        if (av > maxA) maxA = av;
        var enc = Math.max(0, Math.min(255, Math.round(128 + fTanh(v * 0.9) * 127)));
        var o = idx * 4 + 2;
        if (cellData[o] !== enc) {
          cellData[o] = enc;
          rowChanged = true;
          if (av > 0.22 && Math.random() < 0.08) cellData[idx * 4] = Math.floor(Math.random() * glyphCount);
        }
      }
      if (rowChanged) markDirtyRow(r2);
    }
    peakWave = maxA;
    if (maxA < 0.004) {
      fieldActive = false;
      waveCur.fill(0); wavePrev.fill(0); waveNext.fill(0);
      for (var k2 = 0; k2 < cols * rows; k2++) cellData[k2 * 4 + 2] = 128;
      dirtyMinRow = 0; dirtyMaxRow = rows - 1;
    }
  }
  function flipSparse() {
    if (!cellData || cols <= 0 || rows <= 0) return;
    var interval = prismBurst > 0.15 ? 0.08 : (fieldActive ? 0.36 : (isHome ? 0.50 : 0.75));
    if (timeSec - lastFlipAt < interval) return;
    lastFlipAt = timeSec;
    var startRow = isHome ? 0 : Math.floor(rows * (prismBurst > 0.1 ? 0.48 : 0.62));
    var spanRows = Math.max(1, rows - startRow);
    var ratio = prismBurst > 0.15 ? 0.045 : 0.016;
    var flips = Math.min(280, Math.max(10, Math.floor(cols * spanRows * ratio)));
    for (var i = 0; i < flips; i++) {
      var r = startRow + Math.floor(Math.random() * spanRows);
      var c = Math.floor(Math.random() * cols);
      cellData[(r * cols + c) * 4] = Math.floor(Math.random() * glyphCount);
      markDirtyRow(r);
    }
  }
  function clearGL() {
    if (!gl || !canvas || canvas.width <= 0 || canvas.height <= 0) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  function uploadCells() {
    if (!cellData || !cellTex) return;
    if (forceFullUpload || cellTexW !== cols || cellTexH !== rows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, cellData);
      cellTexW = cols; cellTexH = rows;
      forceFullUpload = false; dirtyMinRow = -1; dirtyMaxRow = -1;
      fullUploads++;
      return;
    }
    if (dirtyMinRow >= 0 && dirtyMaxRow >= dirtyMinRow) {
      var minR = Math.max(0, dirtyMinRow), maxR = Math.min(rows - 1, dirtyMaxRow);
      var slice = cellData.subarray(minR * cols * 4, (maxR + 1) * cols * 4);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, minR, cols, maxR - minR + 1, gl.RGBA, gl.UNSIGNED_BYTE, slice);
      dirtyMinRow = -1; dirtyMaxRow = -1;
      subUploads++;
    }
  }
  function report(force) {
    var t = now();
    if (!force && t - lastReportMs < 480) return;
    lastReportMs = t;
    /* W2：t＝Worker 累计相位随 stats 下发，主线程回退时采纳，回退／暂停／恢复相位不跳变；
     * R2：ct 随 stats 上报宿主（wakesWorkers 合并） */
    post({ type: "stats", frames: frames, waves: fieldActive ? 1 : 0, peak: peakWave, cols: cols, rows: rows, fullUploads: fullUploads, subUploads: subUploads, t: timeSec, ct: { scheduled: ctS, fired: ctF, draw: ctD, ticks: ctT } });
  }
  function drawFrame(dt) {
    if (disposed || !gl || !prog || !canvas || !cellData || width <= 0 || height <= 0) return;
    if (!enabled || paused || ambient <= 0.005) { clearGL(); return; }
    var safeDt = Math.min(0.05, Math.max(0, dt));
    var pLerp = Math.min(1, Math.max(0.08, safeDt * 7.5));
    ptrX += (ptrTX - ptrX) * pLerp; ptrY += (ptrTY - ptrY) * pLerp;
    ptrS += (ptrTS - ptrS) * Math.min(1, Math.max(0.06, safeDt * 4.5));
    if (prismBurst > 0) {
      prismBurst *= Math.exp(-Math.max(0.016, safeDt) / 0.58);
      if (prismBurst < 0.012) prismBurst = 0;
    }
    timeSec += safeDt;
    stepWaveField(safeDt);
    flipSparse();
    ensureAtlas();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.uniform1i(uniforms.uAtlas, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, cellTex); uploadCells(); gl.uniform1i(uniforms.uCells, 1);
    gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
    gl.uniform2f(uniforms.uGrid, cols, rows);
    gl.uniform2f(uniforms.uCellPx, cellW * dpr, cellH * dpr);
    gl.uniform2f(uniforms.uCssSize, width, height);
    gl.uniform2f(uniforms.uAtlasCell, atlasAw, atlasAh);
    gl.uniform1f(uniforms.uGlyphCount, glyphCount);
    gl.uniform1f(uniforms.uTime, timeSec);
    gl.uniform1f(uniforms.uIdleBase, (dark ? 0.088 : 0.135 * 0.72) * ambient * densityScale);
    gl.uniform1f(uniforms.uAmbient, ambient);
    gl.uniform1f(uniforms.uIsHome, isHome ? 1.0 : 0.0);
    gl.uniform1f(uniforms.uDark, dark ? 1.0 : 0.0);
    gl.uniform3f(uniforms.uInk, ink[0] / 255, ink[1] / 255, ink[2] / 255);
    gl.uniform3f(uniforms.uSpec0, spec[0][0] / 255, spec[0][1] / 255, spec[0][2] / 255);
    gl.uniform3f(uniforms.uSpec1, spec[1][0] / 255, spec[1][1] / 255, spec[1][2] / 255);
    gl.uniform3f(uniforms.uSpec2, spec[2][0] / 255, spec[2][1] / 255, spec[2][2] / 255);
    gl.uniform3f(uniforms.uSpec3, spec[3][0] / 255, spec[3][1] / 255, spec[3][2] / 255);
    if (uniforms.uPointer) gl.uniform3f(uniforms.uPointer, ptrX, ptrY, ptrS);
    if (uniforms.uBurst) gl.uniform1f(uniforms.uBurst, prismBurst);
    if (uniforms.uCalmCount) gl.uniform1i(uniforms.uCalmCount, calmCount);
    if (uniforms.uCalmZones) gl.uniform4fv(uniforms.uCalmZones, calmZones);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    frames++;
    ctD++;
    report(false);
  }
  function stopLoop() {
    if (rafId !== null && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(rafId); rafId = null; }
    if (wakeTimer !== null && typeof clearTimeout === "function") { clearTimeout(wakeTimer); wakeTimer = null; }
  }
  /* W2（S2 / P1）：slowBreath（软暂停）不再用 rAF 空转等待——停 rAF，改单个定时器 140ms 低频
   * 唤醒画一帧环境呼吸；恢复后回 rAF。禁用／暂停／零预算仍完全停止。 */
  function scheduleTick() {
    if (disposed || rafId !== null || wakeTimer !== null || !enabled || paused || ambient <= 0.005 || !gl) return;
    if (slowBreath && typeof setTimeout === "function") {
      ctS++;
      wakeTimer = setTimeout(function () {
        wakeTimer = null;
        ctF++; ctT++;
        if (disposed || !enabled || paused || ambient <= 0.005) { clearGL(); return; }
        var t = now();
        var elapsed = Math.max(100, t - lastDrawMs);
        lastDrawMs = t;
        drawFrame(Math.min(0.05, Math.max(0.004, elapsed / 1000)));
        scheduleTick();
      }, 140);
      return;
    }
    if (typeof requestAnimationFrame !== "function") return;
    lastDrawMs = now();
    function tick(ts) {
      rafId = null;
      ctF++; ctT++;
      if (disposed || !enabled || paused || ambient <= 0.005) { clearGL(); return; }
      var t = typeof ts === "number" ? ts : now();
      var minInterval = (fieldActive || prismBurst > 0.02 || ptrS > 0.04) ? 0 : (isHome ? 28 : 66);
      var elapsed = t - lastDrawMs;
      if (elapsed >= minInterval) {
        lastDrawMs = t;
        drawFrame(Math.min(0.05, Math.max(0.004, elapsed / 1000)));
      }
      ctS++;
      rafId = requestAnimationFrame(tick);
    }
    ctS++; /* 当前这次登记 */
    rafId = requestAnimationFrame(tick);
  }
  function applyCfg(c) {
    if (!c) return;
    if (typeof c.ambient === "number") ambient = c.ambient;
    if (typeof c.isHome === "boolean") isHome = c.isHome;
    if (typeof c.dark === "boolean") dark = c.dark;
    if (c.ink) ink = c.ink;
    if (c.spec) spec = c.spec;
    if (typeof c.enabled === "boolean") { enabled = c.enabled; if (!enabled) { fieldActive = false; clearGL(); stopLoop(); report(true); return; } }
    if (typeof c.paused === "boolean") { paused = c.paused; if (paused) { clearGL(); stopLoop(); report(true); return; } }
    if (typeof c.softPaused === "boolean" && c.softPaused !== slowBreath) { slowBreath = c.softPaused; stopLoop(); }
    if (c.dp && (c.dp.cw !== cellW || c.dp.ch !== cellH || c.dp.fs !== fontSize)) {
      cellW = c.dp.cw; cellH = c.dp.ch; fontSize = c.dp.fs; densityScale = c.dp.scale;
      if (width > 0 && height > 0) applyResize(width, height, dpr);
    } else if (c.dp) densityScale = c.dp.scale;
    if (enabled && !paused && ambient > 0.005) { drawFrame(0.016); scheduleTick(); }
    else { clearGL(); stopLoop(); }
  }
  function applyResize(w, h, nextDpr) {
    width = Math.max(0, Math.round(w)); height = Math.max(0, Math.round(h));
    dpr = Math.min(1.5, Math.max(1, Number(nextDpr) || 1));
    if (!canvas || width <= 0 || height <= 0) return;
    var nc = Math.max(1, Math.ceil(width / cellW)), nr = Math.max(1, Math.ceil(height / cellH));
    var changed = nc !== cols || nr !== rows || !cellData;
    cols = nc; rows = nr;
    var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    if (changed) rebuildGrid();
    drawFrame(0.016); scheduleTick(); report(true);
  }
  function initGL() {
    try {
      var g = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!g || (g.isContextLost && g.isContextLost())) return false;
      function comp(t, s) {
        var sh = g.createShader(t); g.shaderSource(sh, s); g.compileShader(sh);
        if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) { g.deleteShader(sh); return null; }
        return sh;
      }
      var vs = comp(g.VERTEX_SHADER, vsSrc), fs = comp(g.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return false;
      var p = g.createProgram(); g.attachShader(p, vs); g.attachShader(p, fs); g.linkProgram(p);
      g.deleteShader(vs); g.deleteShader(fs);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) { g.deleteProgram(p); return false; }
      gl = g; prog = p;
      if (!ensureAtlas()) { g.deleteProgram(p); gl = null; prog = null; return false; }
      cellTex = g.createTexture();
      g.bindTexture(g.TEXTURE_2D, cellTex);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      [
        "uAtlas", "uCells", "uRes", "uGrid", "uCellPx", "uCssSize", "uAtlasCell",
        "uGlyphCount", "uTime", "uIdleBase", "uAmbient", "uIsHome", "uDark",
        "uInk", "uSpec0", "uSpec1", "uSpec2", "uSpec3", "uPointer", "uBurst", "uCalmCount", "uCalmZones"
      ].forEach(function (n) { uniforms[n] = g.getUniformLocation(p, n); });
      return true;
    } catch (e) { return false; }
  }
  self.onmessage = function (ev) {
    var m = ev && ev.data;
    if (!m || disposed) return;
    if (m.type === "init") {
      canvas = m.canvas; vsSrc = m.vs; fsSrc = m.fs;
      glyphs = m.glyphs; digitsLen = m.digitsLen; glyphCount = glyphs.length;
      if (m.cfg && m.cfg.dp) { cellW = m.cfg.dp.cw; cellH = m.cfg.dp.ch; fontSize = m.cfg.dp.fs; densityScale = m.cfg.dp.scale; }
      var ok = initGL();
      post({ type: "ready", ok: ok });
      if (ok) { applyCfg(m.cfg); if (m.width > 0 && m.height > 0) applyResize(m.width, m.height, m.dpr); }
    } else if (m.type === "resize") {
      applyResize(m.width, m.height, m.dpr);
    } else if (m.type === "cfg") {
      applyCfg(m.cfg);
    } else if (m.type === "impulse") {
      if (!enabled || paused || ambient <= 0.005) return;
      injectImpulse(m.x, m.y, m.amp, m.rad);
      if (m.burst) prismBurst = Math.max(prismBurst, Math.min(1, Number(m.burst) || 1));
      drawFrame(0.016); scheduleTick(); report(true);
    } else if (m.type === "calm") {
      var list = Array.isArray(m.zones) ? m.zones : [];
      calmCount = Math.min(4, list.length);
      calmZones.fill(0);
      for (var zi = 0; zi < calmCount; zi++) {
        calmZones[zi * 4] = list[zi].x; calmZones[zi * 4 + 1] = list[zi].y;
        calmZones[zi * 4 + 2] = list[zi].w; calmZones[zi * 4 + 3] = list[zi].h;
      }
      drawFrame(0.016);
    } else if (m.type === "pointer") {
      if (m.active && Number.isFinite(m.nx) && Number.isFinite(m.ny)) {
        ptrTX = Math.max(0, Math.min(1, m.nx)); ptrTY = Math.max(0, Math.min(1, m.ny)); ptrTS = 1;
        scheduleTick();
      } else { ptrTS = 0; }
    } else if (m.type === "clear") {
      fieldActive = false; if (waveCur) { waveCur.fill(0); wavePrev.fill(0); waveNext.fill(0); } clearGL(); report(true);
    } else if (m.type === "pause") {
      /* R2（IF-R2.0 §5）：隐藏硬停的验停协议——立即停循环＋清屏＋清波场，同代际回 ack */
      paused = true;
      fieldActive = false;
      stopLoop();
      clearGL();
      post({ type: "ack", gen: typeof m.gen === "number" ? m.gen : -1 });
    } else if (m.type === "dispose") {
      disposed = true; stopLoop();
      if (gl) {
        try {
          if (atlasTex) gl.deleteTexture(atlasTex);
          if (cellTex) gl.deleteTexture(cellTex);
          if (prog) gl.deleteProgram(prog);
          var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
          if (ext && typeof ext.loseContext === "function") ext.loseContext();
        } catch (e) { }
      }
      gl = null; prog = null; atlasTex = null; cellTex = null; canvas = null;
      cellData = null; baseNoise = null; waveCur = null; wavePrev = null; waveNext = null;
    }
  };
}

function zuObsidianCreateRippleField(opts) {
  var doc = opts.doc, win = opts.win;
  var onRipple = typeof opts.onRipple === "function" ? opts.onRipple : function () { };
  var DIGITS = "0123456789";
  var LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  var GLYPHS = DIGITS + LETTERS;
  var GLYPH_COUNT = GLYPHS.length;
  var WAVE_STEP = 1 / 600, MAX_SUBSTEPS = 18;
  var SPECTRA_DARK = [[66, 133, 244], [155, 114, 203], [234, 67, 53], [251, 188, 4]];
  var SPECTRA_LIGHT = [[37, 99, 235], [124, 58, 237], [234, 67, 53], [217, 119, 6]];
  var WARM_DARK = [[148, 74, 52], [217, 119, 87], [238, 155, 122], [246, 189, 96]];
  var LIGHT_INK_COOL = [74, 90, 118], LIGHT_COOL_MIX = 0.68, LIGHT_ALPHA_SCALE = 0.72;
  var TANH_LUT = new Float32Array(513);
  for (var ti = 0; ti < 513; ti++) TANH_LUT[ti] = Math.tanh(ti * 0.01);
  function fTanh(x) {
    var a = x < 0 ? -x : x;
    var v = a >= 5.12 ? 1 : TANH_LUT[(a * 100 + 0.5) | 0];
    return x < 0 ? -v : v;
  }

  var canvas = null, host = null, width = 0, height = 0, dpr = 1;
  var cols = 0, rows = 0, cellW = 7, cellH = 15, fontSize = 10;
  var timeSec = 0, frames = 0, waveAccum = 0, prismBurst = 0;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, density = "medium";
  var isHome = true, enabled = true, paused = false, softPaused = false, frostTint = false, lastMoveAt = 0, lastKeyAt = 0;
  var ptrX = 0.5, ptrY = 0.92, ptrTargetX = 0.5, ptrTargetY = 0.92, ptrStr = 0, ptrTargetStr = 0;
  var calmZones = new Float32Array(16), calmCount = 0;
  var pendingTimers = [];

  /* Worker state */
  var worker = null, workerUrl = null, workerReady = false, workerErrors = 0;
  var workerFrames = 0, workerWaves = 0, workerFullUploads = 0, workerSubUploads = 0, workerTimeSec = 0, lastPtrPostAt = 0;
  /* R2（IF-R2.0 §5/§4a）：隐藏硬停验停账与 Worker 计数合并（同 12-horizon-glow） */
  var WORKER_ACK_TIMEOUT_MS = 400;
  var hardStopState = null, rebuildPending = false;
  var workerCt = { scheduled: 0, fired: 0, draw: 0, ticks: 0 }, workerCtRaw = null, workerIpc = 0;
  /* FIXOBS（R2 W3 回归 R4）：暂停窗口内的 Worker 尾报（对 cfg/calm 的强制 stats flush）携带的
   * 只是 pause 前可见期残余 ticks——暂记于此、不推进 workerCt（隐藏稳态 workerTicks 严格 0）；
   * 回前台后的下一份 stats 按原始差值一次并回（无损、单调），随后归零。 */
  var pauseTrailTicks = 0;
  var onWake = typeof opts.onWake === "function" ? opts.onWake : function () { };

  /* Main-thread state */
  var mode = "none", gl = null, prog = null, atlasTex = null, cellTex = null;
  var uniforms = {}, cellData = null, baseNoise = null;
  var waveCur = null, wavePrev = null, waveNext = null, waveTurb = null, waveBorder = null;
  var fieldActive = false, peakWave = 0;
  var atlasAw = 14, atlasAh = 30, atlasKey = "";
  var cellTexW = 0, cellTexH = 0, dirtyMinRow = -1, dirtyMaxRow = -1, forceFullUpload = true;
  var fullUploads = 0, subUploads = 0, lastFlipAt = 0;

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
    if (frostTint && pal.dark) {
      list = list.map(function (c) {
        return [Math.round(c[0] * 0.62 + 132 * 0.38), Math.round(c[1] * 0.62 + 206 * 0.38), Math.round(c[2] * 0.62 + 255 * 0.38)];
      });
    }
    var ink = pal.rippleInk;
    if (!pal.dark) {
      ink = [
        Math.round(ink[0] * (1 - LIGHT_COOL_MIX) + LIGHT_INK_COOL[0] * LIGHT_COOL_MIX),
        Math.round(ink[1] * (1 - LIGHT_COOL_MIX) + LIGHT_INK_COOL[1] * LIGHT_COOL_MIX),
        Math.round(ink[2] * (1 - LIGHT_COOL_MIX) + LIGHT_INK_COOL[2] * LIGHT_COOL_MIX)
      ];
    }
    return { dark: pal.dark, ink: ink, spec: list };
  }
  function buildWorkerCfg() {
    var cInfo = spectrumColors();
    return { ambient: ambient, isHome: isHome, enabled: enabled, paused: paused, softPaused: softPaused, dark: cInfo.dark, ink: cInfo.ink, spec: cInfo.spec, dp: densityParams() };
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
    "uniform vec2 uCssSize;",
    "uniform vec2 uAtlasCell;",
    "uniform float uGlyphCount;",
    "uniform float uTime;",
    "uniform float uIdleBase;",
    "uniform float uAmbient;",
    "uniform float uIsHome;",
    "uniform float uDark;",
    "uniform vec3 uInk;",
    "uniform vec3 uSpec0;",
    "uniform vec3 uSpec1;",
    "uniform vec3 uSpec2;",
    "uniform vec3 uSpec3;",
    "uniform vec3 uPointer;",
    "uniform float uBurst;",
    "uniform int uCalmCount;",
    "uniform vec4 uCalmZones[4];",
    "out vec4 outColor;",
    "float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }",
    "vec3 sampleSpec(float t){",
    "  float x = clamp(fract(t), 0.0, 1.0) * 3.0;",
    "  if (x < 1.0) return mix(uSpec0, uSpec1, x);",
    "  if (x < 2.0) return mix(uSpec1, uSpec2, x - 1.0);",
    "  return mix(uSpec2, uSpec3, x - 2.0);",
    "}",
    "float calmAtten(vec2 p){",
    "  float att = 1.0;",
    "  for (int i = 0; i < 4; i++) {",
    "    if (i >= uCalmCount) break;",
    "    vec4 z = uCalmZones[i];",
    "    float dx = max(0.0, max(z.x - p.x, p.x - (z.x + z.z)));",
    "    float dy = max(0.0, max(z.y - p.y, p.y - (z.y + z.w)));",
    "    float d = sqrt(dx * dx + dy * dy);",
    "    float k = smoothstep(0.0, 36.0, d);",
    "    att = min(att, mix(0.45, 1.0, k));",
    "  }",
    "  return att;",
    "}",
    "void main(){",
    "  vec2 pos = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);",
    "  vec2 cell = floor(pos / uCellPx);",
    "  if (cell.x < 0.0 || cell.y < 0.0 || cell.x >= uGrid.x || cell.y >= uGrid.y) { outColor = vec4(0.0); return; }",
    "  vec2 cellCenter = (cell + 0.5) / uGrid * uCssSize;",
    "  float nx = cellCenter.x / max(1.0, uCssSize.x);",
    "  float ny = cellCenter.y / max(1.0, uCssSize.y);",
    "  /* Four-edge feathering (edgeFeather = 0.05) */",
    "  float edgeX = smoothstep(0.0, 0.05, nx) * smoothstep(0.0, 0.05, 1.0 - nx);",
    "  float edgeY = smoothstep(0.0, 0.05, ny) * smoothstep(0.0, 0.05, 1.0 - ny);",
    "  float chatFloor = mix(0.76, 0.34, clamp(uBurst, 0.0, 1.0));",
    "  float zoneMask = (uIsHome > 0.5 ? 1.0 : smoothstep(chatFloor, 0.94, ny)) * edgeX * edgeY;",
    "  if (zoneMask <= 0.005) { outColor = vec4(0.0); return; }",
    "  ivec2 ic = ivec2(cell);",
    "  vec4 data = texelFetch(uCells, ic, 0);",
    "  /* Drifting noise cloud (cloudDrift: 8) */",
    "  vec2 driftUv = mod(cell + vec2(uTime * 0.14, -uTime * 0.08), uGrid);",
    "  float driftNoise = mix(data.g, texelFetch(uCells, ivec2(driftUv), 0).g, 0.45);",
    "  float breath = 0.76 + 0.24 * sin(uTime * 0.598 + cellCenter.x * 0.007 - cellCenter.y * 0.005);",
    "  float calm = uIsHome > 0.5 ? calmAtten(cellCenter) : 1.0;",
    "  float alpha = uIdleBase * driftNoise * breath * zoneMask * calm;",
    "  float prism = 0.0;",
    "  float hue = fract(nx * 0.9 + uTime * 0.05);",
    "  /* Subtle 3-period nebula wash (8.4s / 10.8s / 12.8s) on home */",
    "  if (uIsHome > 0.5) {",
    "    float n1 = 0.5 + 0.5 * sin(uTime * 0.748 + nx * 4.2 + ny * 2.6);",
    "    float n2 = 0.5 + 0.5 * sin(uTime * 0.582 - nx * 3.1 + ny * 4.5 + 1.4);",
    "    float n3 = 0.5 + 0.5 * sin(uTime * 0.491 + nx * 2.3 - ny * 3.4 + 2.9);",
    "    float neb = (n1 * 0.4 + n2 * 0.35 + n3 * 0.25) * smoothstep(0.35, 0.9, driftNoise);",
    "    prism = max(prism, neb * (uDark > 0.5 ? 0.34 : 0.42));",
    "    alpha += neb * (uDark > 0.5 ? 0.032 : 0.024) * uAmbient * calm;",
    "    hue = fract(hue + n2 * 0.35);",
    "  } else {",
    "    float edgeBoost = smoothstep(0.78, 1.0, ny);",
    "    prism = edgeBoost * 0.52;",
    "  }",
    "  /* Real 2D wave height + adjacent-cell slope prism dispersion */",
    "  float hC = (data.b - 0.5) * 2.0;",
    "  float hL = (texelFetch(uCells, ivec2(max(0, ic.x - 1), ic.y), 0).b - 0.5) * 2.0;",
    "  float hR = (texelFetch(uCells, ivec2(min(int(uGrid.x) - 1, ic.x + 1), ic.y), 0).b - 0.5) * 2.0;",
    "  float hU = (texelFetch(uCells, ivec2(ic.x, max(0, ic.y - 1)), 0).b - 0.5) * 2.0;",
    "  float hD = (texelFetch(uCells, ivec2(ic.x, min(int(uGrid.y) - 1, ic.y + 1)), 0).b - 0.5) * 2.0;",
    "  float slope = length(vec2(hR - hL, hD - hU));",
    "  float waveMag = abs(hC);",
    "  float wEnergy = clamp(waveMag * 0.95 + slope * 1.15, 0.0, 1.8);",
    "  if (wEnergy > 0.02) {",
    "    alpha += min(0.70, wEnergy * 0.58 * uAmbient) * zoneMask * calm;",
    "    prism = min(1.0, prism + min(0.92, slope * 1.45 + waveMag * 0.65));",
    "    hue = fract(hue + atan(hD - hU, hR - hL) * 0.159 + waveMag * 0.45);",
    "  }",
    "  /* Pointer-following glyph reveal & prism shift around composer */",
    "  vec2 pCss = uPointer.xy * uCssSize;",
    "  float pD = length(cellCenter - pCss);",
    "  float pGlow = exp(-(pD * pD) / (2.0 * 135.0 * 135.0)) * uPointer.z * zoneMask;",
    "  if (pGlow > 0.01) {",
    "    alpha += pGlow * (uIsHome > 0.5 ? 0.10 : 0.16) * uAmbient;",
    "    prism = min(1.0, prism + pGlow * (uIsHome > 0.5 ? 0.45 : 0.72));",
    "    hue = fract(hue + (pCss.x - cellCenter.x) * 0.0018 + pD * 0.0014);",
    "  }",
    "  if (uBurst > 0.012) {",
    "    float bProg = 1.0 - clamp(uBurst, 0.0, 1.0);",
    "    vec2 bOrg = vec2(0.5, uIsHome > 0.5 ? 0.58 : 0.86) * uCssSize;",
    "    float bRad = bProg * max(uCssSize.x, uCssSize.y) * 0.72;",
    "    float bRing = exp(-pow((length(cellCenter - bOrg) * 0.85 - bRad) / 95.0, 2.0)) * smoothstep(0.0, 0.14, bProg) * uBurst;",
    "    alpha += (uBurst * (0.26 * driftNoise + 0.10) + bRing * 0.42) * uAmbient * zoneMask * calm;",
    "    prism = min(1.0, prism + uBurst * 0.65 + bRing * 0.90);",
    "    hue = fract(hue + bProg * 0.65 + ny * 0.28);",
    "  }",
    "  float gIdx = floor(data.r * 255.0 + 0.5);",
    "  if (waveMag > 0.30 || (uBurst > 0.25 && h2(cell + floor(uTime * 18.0)) > 0.72)) {",
    "    gIdx = floor(h2(cell + floor(uTime * 14.0) * 0.41) * uGlyphCount);",
    "  }",
    "  alpha = min(0.56, alpha);",
    "  if (alpha <= 0.004) { outColor = vec4(0.0); return; }",
    "  vec2 local = pos - cell * uCellPx;",
    "  vec2 uv = vec2((gIdx * uAtlasCell.x + local.x * uAtlasCell.x / uCellPx.x) / (uGlyphCount * uAtlasCell.x), local.y / uCellPx.y);",
    "  float cov = texture(uAtlas, uv).a;",
    "  if (cov <= 0.01) { outColor = vec4(0.0); return; }",
    "  vec3 col = mix(uInk, sampleSpec(hue), prism);",
    "  float a = alpha * cov;",
    "  outColor = vec4(col * a, a);",
    "}"
  ].join("\n");

  function markDirtyRow(r) {
    if (r < 0 || r >= rows) return;
    if (dirtyMinRow < 0 || r < dirtyMinRow) dirtyMinRow = r;
    if (dirtyMaxRow < 0 || r > dirtyMaxRow) dirtyMaxRow = r;
  }
  function buildAtlas(g, dp) {
    var aw = Math.max(12, Math.round(dp.cw * 2)), ah = Math.max(24, Math.round(dp.ch * 2));
    var key = aw + "x" + ah + "|" + dp.fs;
    if (atlasTex && atlasKey === key) return true;
    var atl = doc.createElement("canvas");
    atl.width = aw * GLYPH_COUNT; atl.height = ah;
    var c = null;
    try { c = atl.getContext("2d"); } catch (e) { }
    if (!c || typeof c.fillText !== "function") { if (typeof atl.remove === "function") atl.remove(); return false; }
    c.clearRect(0, 0, atl.width, atl.height);
    c.fillStyle = "#ffffff";
    c.font = "500 " + (dp.fs * 2) + "px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    c.textAlign = "center"; c.textBaseline = "middle";
    for (var i = 0; i < GLYPH_COUNT; i++) c.fillText(GLYPHS.charAt(i), i * aw + aw * 0.5, ah * 0.5 + 1);
    if (!atlasTex) atlasTex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, atlasTex);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, atl);
    if (typeof atl.remove === "function") atl.remove(); /* 纹理已上传，临时图集画布立即释放 */
    atlasAw = aw; atlasAh = ah; atlasKey = key;
    return true;
  }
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
    atlasKey = ""; cellTexW = 0; cellTexH = 0; dirtyMinRow = -1; dirtyMaxRow = -1; forceFullUpload = true;
  }
  function disposeWorker() {
    if (worker) { try { worker.postMessage({ type: "dispose" }); } catch (e) { } try { worker.terminate(); } catch (e) { } }
    if (workerUrl) { try { win.URL.revokeObjectURL(workerUrl); } catch (e) { } }
    worker = null; workerUrl = null; workerReady = false;
  }
  function clearAckTimer() {
    if (hardStopState && hardStopState.timer !== null) {
      try { win.clearTimeout(hardStopState.timer); } catch (e) { }
      hardStopState.timer = null;
    }
  }
  function removeCanvasOnly() {
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
  }
  /* R2：隐藏硬停——Worker 路径发带代际的 pause 等验停（ack），超时 terminate＋摘画布、回前台重建；
   * 主线程回退路径就地 pause＋清屏＋清延迟脉冲账。调用方保证这是隐藏处理的第一批动作。 */
  function hardStop(gen) {
    paused = true;
    fieldActive = false;
    clearTimers();
    clearAckTimer();
    if (mode === "worker-webgl2" && worker) {
      hardStopState = { gen: gen, sentAt: nowMsOf(), timer: null, acked: false, ackMs: null, timedOut: false };
      try { worker.postMessage({ type: "pause", gen: gen }); } catch (e) { }
      if (typeof win.setTimeout === "function") {
        hardStopState.timer = win.setTimeout(function () {
          hardStopState.timer = null;
          if (!hardStopState || hardStopState.acked || !worker) return;
          hardStopState.timedOut = true;
          workerErrors++;
          rebuildPending = true;
          disposeWorker();
          removeCanvasOnly();
        }, WORKER_ACK_TIMEOUT_MS);
      }
    } else {
      hardStopState = { gen: gen, sentAt: nowMsOf(), timer: null, acked: true, ackMs: 0, timedOut: false };
      rebuildPending = false;
      clear();
    }
  }
  function nowMsOf() {
    return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now();
  }
  function resumeFromHidden() {
    paused = false;
    clearAckTimer();
    if (hardStopState && hardStopState.timedOut) rebuildPending = true;
    if (rebuildPending && host) {
      rebuildPending = false;
      removeCanvasOnly();
      canvas = createCanvasElement();
      host.appendChild(canvas);
      if (!tryInitWorker(canvas)) { if (!initGL(canvas)) mode = "2d"; }
      if (width > 0 && height > 0) resize(width, height);
    }
  }
  function clearTimers() {
    while (pendingTimers.length > 0) {
      try { win.clearTimeout(pendingTimers.pop()); } catch (e) { }
    }
  }
  function createCanvasElement() {
    var cv = doc.createElement("canvas");
    cv.className = "zu-obs-bg-canvas";
    cv.setAttribute("aria-hidden", "true");
    cv.setAttribute("data-zu-obsidian-ripple", "1");
    if (!enabled && cv.style) cv.style.display = "none";
    return cv;
  }
  function fallbackFromWorker() {
    if (!host) return;
    disposeWorker();
    /* 统一时钟（W2）：采纳 Worker 累计相位再重建后端，回退瞬间波场相位不跳回起点 */
    timeSec = workerTimeSec;
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = createCanvasElement(); host.appendChild(canvas);
    if (!initGL(canvas)) mode = "2d";
    if (width > 0 && height > 0) resize(width, height);
    /* Worker 死亡后主循环不会自己醒（W0 缺口）：通知宿主按需恢复帧；旧 Worker 已 terminate、
     * 旧画布已移除，画布后端只剩新建的一个（无孤儿 Worker／无双后端） */
    onWake();
  }
  function tryInitWorker(cv) {
    if (!win || typeof win.Worker !== "function" || typeof win.Blob !== "function") return false;
    if (!win.URL || typeof win.URL.createObjectURL !== "function") return false;
    if (typeof cv.transferControlToOffscreen !== "function") return false;
    var url = null, w = null;
    try {
      var blob = new win.Blob(["(" + zuObsidianRippleWorkerMain.toString() + ")();"], { type: "text/javascript" });
      url = win.URL.createObjectURL(blob);
      w = new win.Worker(url);
      var off = cv.transferControlToOffscreen();
      worker = w; workerUrl = url; workerReady = false; mode = "worker-webgl2";
      w.onmessage = function (ev) {
        var m = ev && ev.data;
        if (!m || worker !== w) return;
        workerIpc++;
        if (m.type === "ready") {
          if (m.ok) workerReady = true;
          else { workerErrors++; fallbackFromWorker(); }
        } else if (m.type === "ack") {
          /* R2：验停回执——记录暂停至 ACK 毫秒数并撤超时定时器 */
          if (hardStopState && !hardStopState.acked && m.gen === hardStopState.gen) {
            hardStopState.acked = true;
            hardStopState.ackMs = Math.max(0, Math.round(nowMsOf() - hardStopState.sentAt));
            clearAckTimer();
          }
        } else if (m.type === "stats") {
          workerFrames = m.frames || workerFrames;
          workerWaves = m.waves || 0;
          if (typeof m.peak === "number") peakWave = m.peak;
          if (typeof m.cols === "number") cols = m.cols;
          if (typeof m.rows === "number") rows = m.rows;
          if (typeof m.t === "number" && isFinite(m.t)) workerTimeSec = m.t;
          workerFullUploads = m.fullUploads || workerFullUploads;
          workerSubUploads = m.subUploads || workerSubUploads;
          if (m.ct) {
            if (paused) {
              /* FIXOBS（R2 W3 回归 R4）：暂停窗口内的尾报只记不并——pause 前可见期残余 ticks 的
               * 强制 flush 不得推进 workerCt（真机 collect 实例行 hideSnap→endSnap 口径下就是
               * 这部分把隐藏稳态 workerTicks 顶成 +2）；差额暂记 pauseTrail，回前台后的下一份
               * stats 按原始差值一次并回（workerCtRaw 保持 hide 边沿值，账目无损、单调）。 */
              pauseTrailTicks = Math.max(0, (m.ct.ticks | 0) - (workerCtRaw ? workerCtRaw.ticks : 0));
            } else {
              /* 累计合并：Worker 重建后按差值续加（负差即重建，取全量） */
              var raw = workerCtRaw || { scheduled: 0, fired: 0, draw: 0, ticks: 0 };
              var dS = (m.ct.scheduled | 0) - raw.scheduled; if (dS < 0) dS = m.ct.scheduled | 0;
              var dF = (m.ct.fired | 0) - raw.fired; if (dF < 0) dF = m.ct.fired | 0;
              var dD = (m.ct.draw | 0) - raw.draw; if (dD < 0) dD = m.ct.draw | 0;
              var dT = (m.ct.ticks | 0) - raw.ticks; if (dT < 0) dT = m.ct.ticks | 0;
              workerCt.scheduled += dS; workerCt.fired += dF; workerCt.draw += dD; workerCt.ticks += dT;
              workerCtRaw = { scheduled: m.ct.scheduled | 0, fired: m.ct.fired | 0, draw: m.ct.draw | 0, ticks: m.ct.ticks | 0 };
              pauseTrailTicks = 0;
            }
          }
        }
      };
      w.onerror = function () { if (worker !== w) return; workerErrors++; fallbackFromWorker(); };
      w.onmessageerror = function () { if (worker !== w) return; workerErrors++; fallbackFromWorker(); };
      w.postMessage({ type: "init", canvas: off, vs: VS, fs: FS, glyphs: GLYPHS, digitsLen: DIGITS.length, width: width, height: height, dpr: dpr, cfg: buildWorkerCfg() }, [off]);
      return true;
    } catch (e) {
      if (w) { try { w.terminate(); } catch (e2) { } }
      if (url) { try { win.URL.revokeObjectURL(url); } catch (e2) { } }
      worker = null; workerUrl = null; workerReady = false;
      return false;
    }
  }
  function initGL(cv) {
    try {
      var g = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!g || (g.isContextLost && g.isContextLost())) return false;
      function comp(t, s) {
        var sh = g.createShader(t); g.shaderSource(sh, s); g.compileShader(sh);
        if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) { g.deleteShader(sh); return null; }
        return sh;
      }
      var vs = comp(g.VERTEX_SHADER, VS), fs = comp(g.FRAGMENT_SHADER, FS);
      if (!vs || !fs) return false;
      var p = g.createProgram(); g.attachShader(p, vs); g.attachShader(p, fs); g.linkProgram(p);
      g.deleteShader(vs); g.deleteShader(fs);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) { g.deleteProgram(p); return false; }
      gl = g; prog = p;
      if (!buildAtlas(g, densityParams())) { g.deleteProgram(p); gl = null; prog = null; return false; }
      cellTex = g.createTexture();
      g.bindTexture(g.TEXTURE_2D, cellTex);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      cellTexW = 0; cellTexH = 0; forceFullUpload = true;
      [
        "uAtlas", "uCells", "uRes", "uGrid", "uCellPx", "uCssSize", "uAtlasCell",
        "uGlyphCount", "uTime", "uIdleBase", "uAmbient", "uIsHome", "uDark",
        "uInk", "uSpec0", "uSpec1", "uSpec2", "uSpec3", "uPointer", "uBurst", "uCalmCount", "uCalmZones"
      ].forEach(function (n) { uniforms[n] = g.getUniformLocation(p, n); });
      mode = "webgl2";
      return true;
    } catch (e) { disposeGL(); return false; }
  }
  function rebuildGrid() {
    var total = cols * rows;
    if (total <= 0) return;
    cellData = new Uint8Array(total * 4);
    baseNoise = new Float32Array(total);
    waveCur = new Float32Array(total);
    wavePrev = new Float32Array(total);
    waveNext = new Float32Array(total);
    waveTurb = new Float32Array(total);
    waveBorder = new Float32Array(total);
    fieldActive = false; peakWave = 0;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var idx = r * cols + c;
        var px = c * cellW, py = r * cellH;
        var patch = 0.30 + 0.70 * Math.max(0, Math.min(1, (fbm(px / 60 + 31, py / 60 + 17) - 0.34) / 0.34));
        var cloud = 0.22 + 0.78 * Math.max(0, Math.min(1, (fbm(px / 100, py / 100) - 0.30) / 0.42));
        var n = patch * cloud;
        baseNoise[idx] = n;
        waveTurb[idx] = 0.34 + 0.14 * (fbm(px / 180 + 5, py / 180 + 9) - 0.5) * 2.0;
        var dEdge = Math.min(c, r, cols - 1 - c, rows - 1 - r);
        waveBorder[idx] = dEdge >= 6 ? 1.0 : (0.86 + 0.14 * (dEdge / 6));
        var o = idx * 4;
        cellData[o] = pickGlyph(c, r, 0);
        cellData[o + 1] = Math.round(n * 255);
        cellData[o + 2] = 128;
        cellData[o + 3] = 128;
      }
    }
    forceFullUpload = true; dirtyMinRow = 0; dirtyMaxRow = rows - 1; lastFlipAt = timeSec;
  }
  function injectImpulse(cssX, cssY, amp, radCells, burstVal) {
    /* W2（S2）：主线程注入与 Worker 同一守卫——禁用／暂停／零预算时迟到的延迟脉冲不得再注入 */
    if (!enabled || paused || ambient <= 0.005) return;
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "impulse", x: cssX, y: cssY, amp: amp, rad: radCells, burst: burstVal || 0 }); } catch (e) { }
      return;
    }
    if (burstVal) prismBurst = Math.max(prismBurst, Math.min(1, Number(burstVal) || 1));
    if (!waveCur || cols <= 2 || rows <= 2) return;
    var cc = cssX / Math.max(1, cellW), cr = cssY / Math.max(1, cellH);
    var rC = Math.max(1, Math.min(12, radCells || 3.2));
    var c0 = Math.max(1, Math.floor(cc - rC * 1.8)), c1 = Math.min(cols - 2, Math.ceil(cc + rC * 1.8));
    var r0 = Math.max(1, Math.floor(cr - rC * 1.8)), r1 = Math.min(rows - 2, Math.ceil(cr + rC * 1.8));
    var inv2 = 1 / Math.max(0.5, 2 * rC * rC);
    for (var r = r0; r <= r1; r++) {
      for (var c = c0; c <= c1; c++) {
        var dx = c - cc, dy = r - cr;
        var g = Math.exp(-(dx * dx + dy * dy) * inv2);
        if (g > 0.02) {
          var idx = r * cols + c;
          waveCur[idx] = fTanh(waveCur[idx] + amp * g);
          markDirtyRow(r);
        }
      }
    }
    fieldActive = true; peakWave = Math.max(peakWave, Math.abs(amp));
  }
  function stepWaveField(dt) {
    if (!fieldActive || !waveCur || cols <= 2 || rows <= 2) { waveAccum = 0; return; }
    waveAccum = Math.min(waveAccum + dt, WAVE_STEP * MAX_SUBSTEPS);
    var steps = 0;
    while (waveAccum >= WAVE_STEP && steps < MAX_SUBSTEPS) {
      var damp = 0.9905;
      for (var r = 1; r < rows - 1; r++) {
        var ro = r * cols;
        for (var c = 1; c < cols - 1; c++) {
          var i = ro + c;
          var lap = (waveCur[i - 1] + waveCur[i + 1] + waveCur[i - cols] + waveCur[i + cols]) - 4.0 * waveCur[i];
          var nxt = (2.0 * waveCur[i] - wavePrev[i] + lap * waveTurb[i]) * damp * waveBorder[i];
          waveNext[i] = nxt > 1.6 ? 1.6 : (nxt < -1.6 ? -1.6 : nxt);
        }
      }
      var tmp = wavePrev; wavePrev = waveCur; waveCur = waveNext; waveNext = tmp;
      waveAccum -= WAVE_STEP; steps++;
    }
    var maxA = 0;
    for (var r2 = 0; r2 < rows; r2++) {
      var ro2 = r2 * cols, changed = false;
      for (var c2 = 0; c2 < cols; c2++) {
        var idx = ro2 + c2, v = waveCur[idx], av = v < 0 ? -v : v;
        if (av > maxA) maxA = av;
        var enc = Math.max(0, Math.min(255, Math.round(128 + fTanh(v * 0.9) * 127)));
        if (cellData[idx * 4 + 2] !== enc) { cellData[idx * 4 + 2] = enc; changed = true; }
      }
      if (changed) markDirtyRow(r2);
    }
    peakWave = maxA;
    if (maxA < 0.004) {
      fieldActive = false;
      waveCur.fill(0); wavePrev.fill(0); waveNext.fill(0);
      for (var k2 = 0; k2 < cols * rows; k2++) cellData[k2 * 4 + 2] = 128;
      dirtyMinRow = 0; dirtyMaxRow = rows - 1;
    }
  }
  function flipSparseGlyphs() {
    if (!cellData || cols <= 0 || rows <= 0) return;
    var interval = prismBurst > 0.15 ? 0.08 : (fieldActive ? 0.36 : (isHome ? 0.50 : 0.75));
    if (timeSec - lastFlipAt < interval) return;
    lastFlipAt = timeSec;
    var startRow = isHome ? 0 : Math.floor(rows * (prismBurst > 0.1 ? 0.48 : 0.62));
    var spanRows = Math.max(1, rows - startRow);
    var ratio = prismBurst > 0.15 ? 0.045 : 0.016;
    var flips = Math.min(280, Math.max(10, Math.floor(cols * spanRows * ratio)));
    for (var i = 0; i < flips; i++) {
      var r = startRow + Math.floor(Math.random() * spanRows);
      var c = Math.floor(Math.random() * cols);
      cellData[(r * cols + c) * 4] = Math.floor(Math.random() * GLYPH_COUNT);
      markDirtyRow(r);
    }
  }
  function uploadCellsGL() {
    if (!gl || !cellData || !cellTex) return;
    if (forceFullUpload || cellTexW !== cols || cellTexH !== rows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, cellData);
      cellTexW = cols; cellTexH = rows; forceFullUpload = false; dirtyMinRow = -1; dirtyMaxRow = -1;
      fullUploads++;
      return;
    }
    if (dirtyMinRow >= 0 && dirtyMaxRow >= dirtyMinRow && typeof gl.texSubImage2D === "function") {
      var minR = Math.max(0, dirtyMinRow), maxR = Math.min(rows - 1, dirtyMaxRow);
      var slice = cellData.subarray(minR * cols * 4, (maxR + 1) * cols * 4);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, minR, cols, maxR - minR + 1, gl.RGBA, gl.UNSIGNED_BYTE, slice);
      dirtyMinRow = -1; dirtyMaxRow = -1;
      subUploads++;
    } else if (dirtyMinRow >= 0) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, cellData);
      dirtyMinRow = -1; dirtyMaxRow = -1; fullUploads++;
    }
  }
  function mount(parent) {
    if (!parent) return false;
    if (canvas && host === parent) return true;
    dispose();
    canvas = createCanvasElement(); parent.appendChild(canvas); host = parent;
    if (tryInitWorker(canvas)) return true;
    if (!initGL(canvas)) mode = "2d";
    return true;
  }
  function resize(w, h) {
    width = Math.max(0, Math.round(w)); height = Math.max(0, Math.round(h));
    if (!canvas || width <= 0 || height <= 0) return;
    var dp = densityParams(); cellW = dp.cw; cellH = dp.ch; fontSize = dp.fs;
    dpr = Math.min(1.5, Math.max(1, Number(win.devicePixelRatio) || 1));
    if (mode === "worker-webgl2" && worker) {
      cols = Math.max(1, Math.ceil(width / cellW)); rows = Math.max(1, Math.ceil(height / cellH));
      try { worker.postMessage({ type: "resize", width: width, height: height, dpr: dpr }); } catch (e) { }
      return;
    }
    var nc = Math.max(1, Math.ceil(width / cellW)), nr = Math.max(1, Math.ceil(height / cellH));
    var changed = nc !== cols || nr !== rows || !cellData;
    cols = nc; rows = nr;
    var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    if (changed) rebuildGrid();
    if (mode === "webgl2" && gl) buildAtlas(gl, dp);
  }
  function disturb(localX, localY, strength, countStat) {
    if (!enabled || paused || ambient <= 0.005) return false;
    var x = Number(localX), y = Number(localY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    injectImpulse(x, y, Math.min(1.6, Math.max(0.7, (Number(strength) || 1.25) * 1.25)), 4.2);
    if (countStat) onRipple();
    return true;
  }
  function disturbMove(localX, localY, nowMs) {
    if (!enabled || paused || ambient <= 0.005) return false;
    var x = Number(localX), y = Number(localY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (!isHome && height > 0 && y < height * 0.56) return false;
    if (nowMs - lastMoveAt < 65) return false;
    lastMoveAt = nowMs;
    injectImpulse(x, y, isHome ? 0.42 : 0.34, isHome ? 1.8 : 2.3);
    return true;
  }
  function triggerKeyRipple(normX, normY, nowMs) {
    if (!enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0) return false;
    var t = typeof nowMs === "number" ? nowMs : Date.now();
    if (t - lastKeyAt < 55) return false;
    lastKeyAt = t;
    var x = Math.max(0.05, Math.min(0.95, Number(normX) || 0.5)) * width;
    var y = Math.max(0.05, Math.min(0.95, Number(normY) || 0.85)) * height;
    injectImpulse(x, y, 0.22, 1.55);
    return true;
  }
  function triggerLiftoffBurst(normX, normY) {
    if (!enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0) return false;
    var cx = Math.max(0.15, Math.min(0.85, Number(normX) || 0.5));
    var cy = Math.max(0.15, Math.min(0.95, Number(normY) || 0.62));
    var x = cx * width, y = cy * height;
    var span = Math.max(120, width * 0.22);
    injectImpulse(x, y, 1.65, 4.2, 1.0);
    injectImpulse(Math.max(0, x - span), y, 1.35, 3.6, 0);
    injectImpulse(Math.min(width, x + span), y, 1.35, 3.6, 0);
    if (win && typeof win.setTimeout === "function") {
      var tid1 = win.setTimeout(function () {
        injectImpulse(Math.max(0, x - span * 0.5), Math.max(0, y - cellH * 2.2), 1.40, 4.8, 0);
        injectImpulse(Math.min(width, x + span * 0.5), Math.max(0, y - cellH * 2.2), 1.40, 4.8, 0);
      }, 40);
      var tid2 = win.setTimeout(function () {
        injectImpulse(x, Math.max(0, y - cellH * 4.0), 1.45, 5.4, 0);
      }, 90);
      pendingTimers.push(tid1, tid2);
    }
    onRipple();
    return true;
  }
  function triggerTideSwell() {
    if (!enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0) return false;
    var y = Math.max(0, height - Math.max(cellH * 2, height * 0.06));
    var pts = [[0.5, 0, 0.92, 3.6], [0.22, 70, 0.78, 3.2], [0.78, 140, 0.78, 3.2]];
    pts.forEach(function (p) {
      var px = p[0] * width;
      if (p[1] === 0 || !win || typeof win.setTimeout !== "function") injectImpulse(px, y, p[2], p[3]);
      else pendingTimers.push(win.setTimeout(function () { injectImpulse(px, y, p[2], p[3]); }, p[1]));
    });
    return true;
  }
  function setCalmZones(zones) {
    var list = Array.isArray(zones) ? zones : [];
    calmCount = Math.min(4, list.length);
    calmZones.fill(0);
    for (var i = 0; i < calmCount; i++) {
      calmZones[i * 4] = Number(list[i].x) || 0;
      calmZones[i * 4 + 1] = Number(list[i].y) || 0;
      calmZones[i * 4 + 2] = Math.max(0, Number(list[i].w) || 0);
      calmZones[i * 4 + 3] = Math.max(0, Number(list[i].h) || 0);
    }
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "calm", zones: list.slice(0, 4) }); } catch (e) { }
    }
  }
  function setPointer(nx, ny, active) {
    if (active && Number.isFinite(nx) && Number.isFinite(ny)) {
      ptrTargetX = Math.max(0, Math.min(1, nx)); ptrTargetY = Math.max(0, Math.min(1, ny)); ptrTargetStr = 1;
    } else { ptrTargetStr = 0; }
    if (mode === "worker-webgl2" && worker) {
      var now = typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now();
      if (!active || now - lastPtrPostAt >= 16) {
        lastPtrPostAt = now;
        try { worker.postMessage({ type: "pointer", nx: ptrTargetX, ny: ptrTargetY, active: !!active }); } catch (e) { }
      }
    }
  }
  function clear() {
    if (mode === "worker-webgl2" && worker) { try { worker.postMessage({ type: "clear" }); } catch (e) { } return; }
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;
    if (mode === "webgl2" && gl && !(gl.isContextLost && gl.isContextLost())) {
      gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    } else {
      var ctx = null; try { ctx = canvas.getContext("2d"); } catch (e) { }
      if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }
  function draw2DFallback(cInfo, dp) {
    var ctx = null; try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.fillText !== "function") return false;
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = fontSize + "px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    var idleBase = (cInfo.dark ? 0.088 : 0.135 * LIGHT_ALPHA_SCALE) * ambient * dp.scale;
    var spec = cInfo.spec, step = width > 500 ? 2 : 1;
    var startRow = isHome ? 0 : Math.floor(rows * 0.62);
    for (var r = startRow; r < rows; r += step) {
      var py = r * cellH + cellH * 0.5;
      var zoneMask = isHome ? 1 : Math.max(0, Math.min(1, ((py / Math.max(1, height)) - 0.62) / 0.32));
      for (var c = 0; c < cols; c += step) {
        var idx = r * cols + c;
        var px = c * cellW + cellW * 0.5;
        var wv = waveCur ? Math.abs(waveCur[idx]) : 0;
        var a = (idleBase * baseNoise[idx] + wv * 0.55 * ambient) * zoneMask;
        if (a < 0.02) continue;
        var col = wv > 0.18 ? spec[Math.min(spec.length - 1, Math.floor((wv * 3) % spec.length))] : cInfo.ink;
        ctx.fillStyle = "rgba(" + col[0] + "," + col[1] + "," + col[2] + "," + Math.min(0.82, a).toFixed(3) + ")";
        ctx.fillText(GLYPHS.charAt(cellData[idx * 4] % GLYPH_COUNT), px, py);
      }
    }
    return true;
  }
  function draw(dt) {
    if (mode === "worker-webgl2" && worker) return enabled && !paused && ambient > 0.005;
    if (!canvas || !enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0 || !cellData) { clear(); return false; }
    var safeDt = Math.min(0.05, Math.max(0, dt || 0.016));
    var pLerp = Math.min(1, Math.max(0.08, safeDt * 7.5));
    ptrX += (ptrTargetX - ptrX) * pLerp; ptrY += (ptrTargetY - ptrY) * pLerp;
    ptrStr += (ptrTargetStr - ptrStr) * Math.min(1, Math.max(0.06, safeDt * 4.5));
    if (prismBurst > 0) {
      prismBurst *= Math.exp(-Math.max(0.016, safeDt) / 0.58);
      if (prismBurst < 0.012) prismBurst = 0;
    }
    timeSec += safeDt;
    stepWaveField(safeDt);
    flipSparseGlyphs();
    var dp = densityParams(), cInfo = spectrumColors();
    var idleBase = (cInfo.dark ? 0.088 : 0.135 * LIGHT_ALPHA_SCALE) * ambient * dp.scale;
    if (mode === "webgl2" && gl && prog && !(gl.isContextLost && gl.isContextLost())) {
      buildAtlas(gl, dp);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.uniform1i(uniforms.uAtlas, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, cellTex); uploadCellsGL(); gl.uniform1i(uniforms.uCells, 1);
      gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
      gl.uniform2f(uniforms.uGrid, cols, rows);
      gl.uniform2f(uniforms.uCellPx, cellW * dpr, cellH * dpr);
      gl.uniform2f(uniforms.uCssSize, width, height);
      gl.uniform2f(uniforms.uAtlasCell, atlasAw, atlasAh);
      gl.uniform1f(uniforms.uGlyphCount, GLYPH_COUNT);
      gl.uniform1f(uniforms.uTime, timeSec);
      gl.uniform1f(uniforms.uIdleBase, idleBase);
      gl.uniform1f(uniforms.uAmbient, ambient);
      gl.uniform1f(uniforms.uIsHome, isHome ? 1.0 : 0.0);
      gl.uniform1f(uniforms.uDark, cInfo.dark ? 1.0 : 0.0);
      gl.uniform3f(uniforms.uInk, cInfo.ink[0] / 255, cInfo.ink[1] / 255, cInfo.ink[2] / 255);
      var sp = cInfo.spec;
      gl.uniform3f(uniforms.uSpec0, sp[0][0] / 255, sp[0][1] / 255, sp[0][2] / 255);
      gl.uniform3f(uniforms.uSpec1, sp[1][0] / 255, sp[1][1] / 255, sp[1][2] / 255);
      gl.uniform3f(uniforms.uSpec2, sp[2][0] / 255, sp[2][1] / 255, sp[2][2] / 255);
      gl.uniform3f(uniforms.uSpec3, sp[3][0] / 255, sp[3][1] / 255, sp[3][2] / 255);
      if (uniforms.uPointer) gl.uniform3f(uniforms.uPointer, ptrX, ptrY, ptrStr);
      if (uniforms.uCalmCount) gl.uniform1i(uniforms.uCalmCount, calmCount);
      if (uniforms.uCalmZones) gl.uniform4fv(uniforms.uCalmZones, calmZones);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
      return true;
    }
    if (draw2DFallback(cInfo, dp)) { frames++; return true; }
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
      if (width > 0 && height > 0 && mode !== "worker-webgl2") resize(width, height);
    }
    if (typeof cfg.enabled === "boolean") {
      enabled = cfg.enabled;
      if (canvas && canvas.style) canvas.style.display = enabled ? "" : "none";
      /* W2（S2）：禁用即清延迟脉冲账——liftoff/tide 的迟到定时器不得在禁用后仍注入脉冲 */
      if (!enabled) { fieldActive = false; clearTimers(); clear(); }
    }
    if (typeof cfg.paused === "boolean") { paused = cfg.paused; if (paused) { clearTimers(); clear(); } }
    if (typeof cfg.softPaused === "boolean") softPaused = cfg.softPaused;
    if (typeof cfg.frostTint === "boolean") frostTint = cfg.frostTint;
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "cfg", cfg: buildWorkerCfg() }); } catch (e) { }
    }
  }
  function dispose() {
    clearTimers();
    fieldActive = false;
    clearAckTimer();
    hardStopState = null;
    rebuildPending = false;
    if (mode === "worker-webgl2") disposeWorker();
    else { clear(); disposeGL(); }
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null; host = null; cellData = null; baseNoise = null;
    waveCur = null; wavePrev = null; waveNext = null; waveTurb = null; waveBorder = null;
    mode = "none";
  }
  function isOffloaded() { return mode === "worker-webgl2" && !!worker; }
  function isBusy() { return isOffloaded() ? workerWaves > 0 : fieldActive; }
  /* W2：主线程 rAF 休眠判据——启用且有预算才需要帧（Worker 代跑时由 Worker 自己的循环负责） */
  function needsFrame() { return enabled && !paused && ambient > 0.005; }
  return {
    mount: mount,
    resize: resize,
    disturb: disturb,
    disturbMove: disturbMove,
    triggerKeyRipple: triggerKeyRipple,
    triggerLiftoffBurst: triggerLiftoffBurst,
    triggerTideSwell: triggerTideSwell,
    setCalmZones: setCalmZones,
    setPointer: setPointer,
    draw: draw,
    clear: clear,
    configure: configure,
    dispose: dispose,
    isOffloaded: isOffloaded,
    isBusy: isBusy,
    needsFrame: needsFrame,
    hardStop: hardStop,
    resumeFromHidden: resumeFromHidden,
    info: function () {
      var off = isOffloaded();
      return {
        mode: mode,
        workerReady: off ? workerReady : false,
        workerErrors: workerErrors,
        frames: off ? workerFrames : frames,
        waves: off ? workerWaves : (fieldActive ? 1 : 0),
        burst: prismBurst,
        peak: peakWave,
      calmZones: calmCount,
      cols: cols,
      rows: rows,
      t: off ? workerTimeSec : timeSec,
      uploads: { full: off ? workerFullUploads : fullUploads, sub: off ? workerSubUploads : subUploads },
      /* R2（IF-R2.0 §4a/§5）：Worker 槽计数与验停诊断（layout/audio 在 Worker 内不存在，恒 0） */
      workerCt: { scheduled: workerCt.scheduled, fired: workerCt.fired, draw: workerCt.draw, layout: 0, workerTicks: workerCt.ticks, audio: 0, ipc: workerIpc },
      pauseTrailTicks: pauseTrailTicks,
      lastPauseAckMs: hardStopState && hardStopState.ackMs !== null ? hardStopState.ackMs : null,
      pauseTimedOut: !!(hardStopState && hardStopState.timedOut),
      hardStopGen: hardStopState ? hardStopState.gen : null
      };
    }
  };
}
