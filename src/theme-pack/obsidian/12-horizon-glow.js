/* Edge flowing prism horizon glow (clean-room MIT WebGL2 + Canvas2D fallback).
 * Renders a smooth chromatic light wash along the bottom edge of ZCode's
 * [data-workspace-conversation-frame="true"]. Vivid on home (empty draft),
 * calm in active chat, and gently modulated by env.ai phase/risk. */
function zuObsidianCreateHorizonGlow(opts) {
  var doc = opts.doc, win = opts.win;
  var canvas = null, host = null, gl = null, prog = null, uniforms = {}, mode = "none";
  var width = 0, height = 0, dpr = 1, timeSec = 0, frames = 0;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, isHome = true, enabled = true, paused = false;
  var aiPhase = "idle", aiRisk = "normal", aiSpeed = 0;

  var VS_SRC = [
    "#version 300 es",
    "precision mediump float;",
    "const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));",
    "void main(){ gl_Position = vec4(P[gl_VertexID], 0.0, 1.0); }"
  ].join("\n");

  var FS_SRC = [
    "#version 300 es",
    "precision mediump float;",
    "uniform vec2 uRes;",
    "uniform float uTime;",
    "uniform float uStrength;",
    "uniform float uReach;",
    "uniform float uDark;",
    "uniform vec3 uColA;",
    "uniform vec3 uColB;",
    "uniform vec3 uColC;",
    "out vec4 outColor;",
    "float dither(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453) - 0.5; }",
    "void main(){",
    "  vec2 uv = gl_FragCoord.xy / max(uRes, vec2(1.0));",
    "  float y = uv.y;",
    "  float wave1 = 0.5 + 0.5 * sin(uv.x * 3.8 + uTime * 0.55);",
    "  float wave2 = 0.5 + 0.5 * sin(uv.x * 6.4 - uTime * 0.42 + 1.7);",
    "  float crest = 0.06 + 0.09 * sin(uv.x * 2.9 + uTime * 0.31) + 0.03 * cos(uv.x * 7.2 - uTime * 0.5);",
    "  float span = max(0.08, uReach);",
    "  float fall = exp(-max(0.0, y - crest * 0.35) / (span * 0.42));",
    "  float rim = exp(-pow((y - (0.015 + crest * 0.14)) / max(0.02, span * 0.16), 2.0));",
    "  vec3 col = mix(uColA, uColB, wave1);",
    "  col = mix(col, uColC, wave2 * 0.58);",
    "  float breath = 0.86 + 0.14 * sin(uTime * 0.92);",
    "  float edgeL = exp(-uv.x / 0.10);",
    "  float edgeR = exp(-(1.0 - uv.x) / 0.10);",
    "  float edgeT = exp(-(1.0 - y) / 0.08);",
    "  float sideGlow = (edgeL + edgeR) * (0.28 + 0.20 * sin(y * 5.0 - uTime * 0.65)) + edgeT * 0.24;",
    "  float alpha = clamp((fall * 0.56 + rim * 0.52 + sideGlow * 0.46) * uStrength * breath, 0.0, 1.0);",
    "  if (uDark < 0.5) alpha *= 0.62;",
    "  col += dither(gl_FragCoord.xy) / 255.0;",
    "  outColor = vec4(col * alpha, alpha);",
    "}"
  ].join("\n");

  function colorTriplet(rgb) {
    return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
  }

  function hexToRgb01(hex) {
    var h = String(hex || "").replace(/^#/, "");
    if (h.length !== 6) return [0.4, 0.6, 0.96];
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }

  function paletteColors() {
    var pal = ZU_OBSIDIAN_PALETTES[paletteId] || ZU_OBSIDIAN_PALETTES.obsidian;
    var a = colorTriplet(pal.glowRgb), b = colorTriplet(pal.glowAltRgb);
    var c = pal.dark ? [0.96, 0.66, 0.46] : [0.06, 0.65, 0.91];
    if (accent && accent !== "follow" && ZU_OBSIDIAN_ACCENTS[accent]) {
      var list = pal.dark ? ZU_OBSIDIAN_ACCENTS[accent].rimDark : ZU_OBSIDIAN_ACCENTS[accent].rimLight;
      a = hexToRgb01(list[0]);
      b = hexToRgb01(list[1]);
      c = hexToRgb01(list[2] || list[1]);
    }
    if (aiRisk === "critical") c = [0.94, 0.36, 0.34];
    else if (aiRisk === "warn") c = [0.95, 0.72, 0.29];
    return { a: a, b: b, c: c, dark: pal.dark };
  }

  function disposeGL() {
    if (gl) {
      try {
        if (prog) gl.deleteProgram(prog);
        var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
        if (ext && typeof ext.loseContext === "function") ext.loseContext();
      } catch (e) { }
    }
    gl = null;
    prog = null;
    uniforms = {};
  }

  function initGL(cv) {
    try {
      var g = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!g || (g.isContextLost && g.isContextLost())) return false;
      function compile(type, src) {
        var sh = g.createShader(type);
        g.shaderSource(sh, src);
        g.compileShader(sh);
        if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) { g.deleteShader(sh); return null; }
        return sh;
      }
      var vs = compile(g.VERTEX_SHADER, VS_SRC), fs = compile(g.FRAGMENT_SHADER, FS_SRC);
      if (!vs || !fs) return false;
      var p = g.createProgram();
      g.attachShader(p, vs);
      g.attachShader(p, fs);
      g.linkProgram(p);
      g.deleteShader(vs);
      g.deleteShader(fs);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) { g.deleteProgram(p); return false; }
      gl = g;
      prog = p;
      ["uRes", "uTime", "uStrength", "uReach", "uDark", "uColA", "uColB", "uColC"].forEach(function (name) {
        uniforms[name] = g.getUniformLocation(p, name);
      });
      mode = "webgl2";
      return true;
    } catch (e) {
      disposeGL();
      return false;
    }
  }

  function mount(parent) {
    if (!parent) return false;
    if (canvas && host === parent) return true;
    dispose();
    canvas = doc.createElement("canvas");
    canvas.className = "zu-obs-bg-canvas";
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("data-zu-obsidian-horizon", "1");
    parent.appendChild(canvas);
    host = parent;
    if (!initGL(canvas)) mode = "2d";
    return true;
  }

  function resize(w, h) {
    width = Math.max(0, Math.round(w));
    height = Math.max(0, Math.round(h));
    if (!canvas || width <= 0 || height <= 0) return;
    var scale = isHome ? 0.85 : 0.65;
    dpr = Math.min(1.5, Math.max(0.5, (Number(win.devicePixelRatio) || 1) * scale));
    var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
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

  function draw2D(str, reach, cols) {
    var ctx = null;
    try { ctx = canvas.getContext("2d"); } catch (e) { }
    if (!ctx || typeof ctx.createLinearGradient !== "function") return false;
    var pw = canvas.width, ph = canvas.height;
    ctx.clearRect(0, 0, pw, ph);
    var bandH = Math.max(24, ph * reach);
    var shift = (Math.sin(timeSec * 0.45) * 0.5 + 0.5) * pw;
    function rgbStr(c, a) {
      return "rgba(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + "," + a.toFixed(3) + ")";
    }
    var horiz = ctx.createLinearGradient(shift - pw * 0.6, ph, shift + pw * 0.6, ph);
    horiz.addColorStop(0, rgbStr(cols.a, 0));
    horiz.addColorStop(0.28, rgbStr(cols.a, str * 0.52));
    horiz.addColorStop(0.55, rgbStr(cols.b, str * 0.6));
    horiz.addColorStop(0.82, rgbStr(cols.c, str * 0.46));
    horiz.addColorStop(1, rgbStr(cols.c, 0));
    ctx.save();
    ctx.fillStyle = horiz;
    ctx.fillRect(0, ph - bandH, pw, bandH);
    if (typeof ctx.createRadialGradient === "function") {
      var cx = pw * (0.5 + 0.24 * Math.sin(timeSec * 0.35));
      var rg = ctx.createRadialGradient(cx, ph, 0, cx, ph, bandH * 1.15);
      rg.addColorStop(0, rgbStr(cols.a, str * 0.42));
      rg.addColorStop(1, rgbStr(cols.a, 0));
      ctx.fillStyle = rg;
      ctx.fillRect(0, ph - bandH * 1.2, pw, bandH * 1.2);
    }
    /* Match WebGL2 side and top ambient edge glow in Canvas2D fallback */
    var sideW = Math.max(16, pw * 0.14);
    var leftG = ctx.createLinearGradient(0, 0, sideW, 0);
    leftG.addColorStop(0, rgbStr(cols.a, str * 0.26));
    leftG.addColorStop(1, rgbStr(cols.a, 0));
    ctx.fillStyle = leftG;
    ctx.fillRect(0, 0, sideW, ph);
    var rightG = ctx.createLinearGradient(pw, 0, pw - sideW, 0);
    rightG.addColorStop(0, rgbStr(cols.c, str * 0.26));
    rightG.addColorStop(1, rgbStr(cols.c, 0));
    ctx.fillStyle = rightG;
    ctx.fillRect(pw - sideW, 0, sideW, ph);
    var topH = Math.max(16, ph * 0.10);
    var topG = ctx.createLinearGradient(0, 0, 0, topH);
    topG.addColorStop(0, rgbStr(cols.b, str * 0.18));
    topG.addColorStop(1, rgbStr(cols.b, 0));
    ctx.fillStyle = topG;
    ctx.fillRect(0, 0, pw, topH);
    ctx.restore();
    return true;
  }

  function draw(dt) {
    if (!canvas || !enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0) {
      clear();
      return false;
    }
    var busyBoost = aiPhase === "generating" || aiPhase === "tool" ? 1.55 : (aiPhase === "thinking" ? 1.28 : 1.0);
    var speedMul = busyBoost + Math.min(0.6, (aiSpeed || 0) / 300);
    timeSec += Math.min(0.08, Math.max(0, dt || 0.016)) * (isHome ? 1.0 : 0.72) * speedMul;
    var baseStr = (isHome ? 0.96 : 0.62) * ambient * (aiPhase === "idle" ? 1.0 : 1.24);
    var reach = isHome ? 0.58 : 0.44;
    var cols = paletteColors();
    if (!cols.dark) baseStr *= 0.76;

    if (mode === "webgl2" && gl && prog && !(gl.isContextLost && gl.isContextLost())) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
      gl.uniform1f(uniforms.uTime, timeSec);
      gl.uniform1f(uniforms.uStrength, baseStr);
      gl.uniform1f(uniforms.uReach, reach);
      gl.uniform1f(uniforms.uDark, cols.dark ? 1.0 : 0.0);
      gl.uniform3f(uniforms.uColA, cols.a[0], cols.a[1], cols.a[2]);
      gl.uniform3f(uniforms.uColB, cols.b[0], cols.b[1], cols.b[2]);
      gl.uniform3f(uniforms.uColC, cols.c[0], cols.c[1], cols.c[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
      return true;
    }
    if (draw2D(baseStr, reach, cols)) {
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
    if (typeof cfg.enabled === "boolean") {
      enabled = cfg.enabled;
      if (canvas && canvas.style) canvas.style.display = enabled ? "" : "none";
      if (!enabled) clear();
    }
    if (typeof cfg.paused === "boolean") {
      paused = cfg.paused;
      if (paused) clear();
    }
    if (cfg.ai) {
      aiPhase = cfg.ai.phase || "idle";
      aiRisk = cfg.ai.quotaRisk === "critical" || cfg.ai.contextRisk === "critical" ? "critical"
        : (cfg.ai.quotaRisk === "warn" || cfg.ai.contextRisk === "warn" ? "warn" : "normal");
      aiSpeed = typeof cfg.ai.speedTps === "number" ? cfg.ai.speedTps : 0;
    }
  }

  function dispose() {
    clear();
    disposeGL();
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null;
    host = null;
    mode = "none";
  }

  return {
    mount: mount,
    resize: resize,
    draw: draw,
    clear: clear,
    configure: configure,
    dispose: dispose,
    info: function () { return { mode: mode, frames: frames, width: width, height: height }; }
  };
}
