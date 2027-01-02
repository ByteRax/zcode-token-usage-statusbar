/* Edge flowing prism horizon glow (clean-room MIT).
 * Features:
 *   - Full semantic state machine: idle, running, awaiting-decision,
 *     long-task-complete (1400ms bloom), error (pulse), focus-fade (900ms).
 *   - Pointer-following prism aura hugging composer bottom and side edges.
 *   - OffscreenCanvas + Web Worker ("worker-webgl2") offloaded rendering with
 *     automatic fallback to main-thread "webgl2" then Canvas2D ("2d"). */
function zuObsidianHorizonWorkerMain() {
  "use strict";
  var gl = null, prog = null, uniforms = {}, canvas = null;
  var vsSrc = "", fsSrc = "", width = 0, height = 0, dpr = 1;
  var timeSec = 0, frames = 0, rafId = null, wakeTimer = null, lastDrawMs = 0, lastReportMs = 0;
  var disposed = false, paused = false, slowBreath = false, enabled = true;
  var state = { str: 0.72, reach: 0.58, dark: true, speed: 1, colA: [0.4, 0.6, 0.96], colB: [0.65, 0.54, 0.98], colC: [0.96, 0.66, 0.46], isHome: true, ambient: 0.75 };
  var ptrX = 0.5, ptrY = 0.92, ptrTX = 0.5, ptrTY = 0.92, ptrS = 0, ptrTS = 0;
  var pulseX = 0.5, pulseAmp = 0;
  /* R2（IF-R2.0 §4a）：Worker 侧实计——scheduled＝本 Worker 的 rAF/唤醒定时器登记、fired＝回调实跑、
   * draw＝实际绘制、ticks＝帧节拍、ipc＝自发 postMessage；随 stats 上报宿主合并（按 Worker 实例累计）。 */
  var ctS = 0, ctF = 0, ctD = 0, ctT = 0, ctI = 0;
  function post(msg) { ctI++; self.postMessage(msg); }

  function now() {
    return typeof performance === "object" && performance && typeof performance.now === "function"
      ? performance.now() : Date.now();
  }
  function clearGL() {
    if (!gl || !canvas || canvas.width <= 0 || canvas.height <= 0) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  function report(force) {
    var t = now();
    if (!force && t - lastReportMs < 480) return;
    lastReportMs = t;
    /* W2：t＝Worker 累计相位随 stats 下发——主线程回退时采纳同一相位，回退／暂停／恢复不跳变；
     * R2：ct 随 stats 上报宿主（wakesWorkers 合并） */
    post({ type: "stats", frames: frames, t: timeSec, ct: { scheduled: ctS, fired: ctF, draw: ctD, ticks: ctT } });
  }
  function drawFrame(dt) {
    if (disposed || !gl || !prog || !canvas || width <= 0 || height <= 0) return;
    if (!enabled || paused || state.ambient <= 0.005) { clearGL(); return; }
    var safeDt = Math.min(0.08, Math.max(0, dt));
    var pLerp = Math.min(1, Math.max(0.08, safeDt * 6.5));
    ptrX += (ptrTX - ptrX) * pLerp;
    ptrY += (ptrTY - ptrY) * pLerp;
    ptrS += (ptrTS - ptrS) * Math.min(1, Math.max(0.06, safeDt * 4.5));
    if (pulseAmp > 0.002) pulseAmp = Math.max(0, pulseAmp * Math.exp(-safeDt * 2.2));
    else pulseAmp = 0;
    timeSec += safeDt * (state.isHome ? 1.0 : 0.72) * state.speed;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(prog);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
    gl.uniform1f(uniforms.uTime, timeSec);
    gl.uniform1f(uniforms.uStrength, state.str);
    gl.uniform1f(uniforms.uReach, state.reach);
    gl.uniform1f(uniforms.uDark, state.dark ? 1.0 : 0.0);
    gl.uniform3f(uniforms.uColA, state.colA[0], state.colA[1], state.colA[2]);
    gl.uniform3f(uniforms.uColB, state.colB[0], state.colB[1], state.colB[2]);
    gl.uniform3f(uniforms.uColC, state.colC[0], state.colC[1], state.colC[2]);
    if (uniforms.uPointer) gl.uniform3f(uniforms.uPointer, ptrX, ptrY, ptrS);
    if (uniforms.uPulse) gl.uniform2f(uniforms.uPulse, pulseX, pulseAmp);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    frames++;
    ctD++;
    report(false);
  }
  function stopLoop() {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (wakeTimer !== null && typeof clearTimeout === "function") { clearTimeout(wakeTimer); wakeTimer = null; }
  }
  /* W2（S2 / P1）：slowBreath（软暂停）不再用 rAF 空转等待——停掉 rAF，改单个定时器低频唤醒，
   * 每 140ms 画一帧环境呼吸；恢复后回到 rAF 路径。静态收敛（禁用／暂停／零预算）仍然完全停止。 */
  function scheduleTick() {
    if (disposed || rafId !== null || wakeTimer !== null || !enabled || paused || state.ambient <= 0.005 || !gl) return;
    if (slowBreath && typeof setTimeout === "function") {
      ctS++;
      wakeTimer = setTimeout(function () {
        wakeTimer = null;
        ctF++; ctT++;
        if (disposed || !enabled || paused || state.ambient <= 0.005) { clearGL(); return; }
        var t = now();
        var elapsed = Math.max(100, t - lastDrawMs);
        lastDrawMs = t;
        drawFrame(Math.min(0.08, Math.max(0.004, elapsed / 1000)));
        scheduleTick();
      }, 140);
      return;
    }
    if (typeof requestAnimationFrame !== "function") return;
    lastDrawMs = now();
    function tick(ts) {
      rafId = null;
      ctF++; ctT++;
      if (disposed || !enabled || paused || state.ambient <= 0.005) { clearGL(); return; }
      var t = typeof ts === "number" ? ts : now();
      var minMs = pulseAmp > 0.05 ? 0 : (state.speed > 1.2 ? 32 : 40);
      var elapsed = t - lastDrawMs;
      if (elapsed >= minMs) {
        lastDrawMs = t;
        drawFrame(Math.min(0.08, Math.max(0.004, elapsed / 1000)));
      }
      ctS++;
      rafId = requestAnimationFrame(tick);
    }
    ctS++; /* 当前这次登记 */
    rafId = requestAnimationFrame(tick);
  }
  function initGL() {
    try {
      var g = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!g || (g.isContextLost && g.isContextLost())) return false;
      function comp(type, src) {
        var sh = g.createShader(type);
        g.shaderSource(sh, src);
        g.compileShader(sh);
        if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) { g.deleteShader(sh); return null; }
        return sh;
      }
      var vs = comp(g.VERTEX_SHADER, vsSrc), fs = comp(g.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return false;
      var p = g.createProgram();
      g.attachShader(p, vs); g.attachShader(p, fs); g.linkProgram(p);
      g.deleteShader(vs); g.deleteShader(fs);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) { g.deleteProgram(p); return false; }
      gl = g; prog = p;
      ["uRes", "uTime", "uStrength", "uReach", "uDark", "uColA", "uColB", "uColC", "uPointer", "uPulse"].forEach(function (n) {
        uniforms[n] = g.getUniformLocation(p, n);
      });
      return true;
    } catch (e) { return false; }
  }
  self.onmessage = function (ev) {
    var m = ev && ev.data;
    if (!m || disposed) return;
    if (m.type === "init") {
      canvas = m.canvas; vsSrc = m.vs; fsSrc = m.fs;
      width = m.width || 0; height = m.height || 0; dpr = m.dpr || 1;
      if (m.state) state = m.state;
      var ok = initGL();
      post({ type: "ready", ok: ok });
      if (ok && width > 0 && height > 0) {
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        drawFrame(0.016);
        scheduleTick();
      }
    } else if (m.type === "resize") {
      width = Math.max(0, Math.round(m.width)); height = Math.max(0, Math.round(m.height)); dpr = m.dpr || 1;
      if (canvas && width > 0 && height > 0) {
        var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
        if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      }
      drawFrame(0.016);
      scheduleTick();
    } else if (m.type === "state") {
      if (m.state) state = m.state;
      if (typeof m.enabled === "boolean") enabled = m.enabled;
      if (typeof m.paused === "boolean") paused = m.paused;
      if (typeof m.softPaused === "boolean" && m.softPaused !== slowBreath) { slowBreath = m.softPaused; stopLoop(); }
      if (!enabled || paused || state.ambient <= 0.005) { clearGL(); stopLoop(); report(true); }
      else { drawFrame(0.016); scheduleTick(); }
    } else if (m.type === "pulse") {
      pulseX = Math.max(0, Math.min(1, Number(m.nx) || 0.5));
      pulseAmp = Math.min(1.4, Math.max(pulseAmp, Number(m.strength) || 0.85));
      scheduleTick();
    } else if (m.type === "pointer") {
      if (m.active && Number.isFinite(m.nx) && Number.isFinite(m.ny)) {
        ptrTX = Math.max(0, Math.min(1, m.nx)); ptrTY = Math.max(0, Math.min(1, m.ny)); ptrTS = 1;
      } else { ptrTS = 0; }
    } else if (m.type === "pause") {
      /* R2（IF-R2.0 §5）：隐藏硬停的验停协议——立即停循环＋清屏，同代际回 ack；宿主超时无 ack 即安全销毁 */
      paused = true;
      stopLoop();
      clearGL();
      post({ type: "ack", gen: typeof m.gen === "number" ? m.gen : -1 });
    } else if (m.type === "clear") {
      clearGL();
    } else if (m.type === "dispose") {
      disposed = true;
      stopLoop();
      if (gl) {
        try {
          if (prog) gl.deleteProgram(prog);
          var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
          if (ext && typeof ext.loseContext === "function") ext.loseContext();
        } catch (e) { }
      }
      gl = null; prog = null; canvas = null;
    }
  };
}

function zuObsidianCreateHorizonGlow(opts) {
  var doc = opts.doc, win = opts.win;
  var canvas = null, host = null, gl = null, prog = null, uniforms = {}, mode = "none";
  var width = 0, height = 0, dpr = 1, timeSec = 0, frames = 0;
  var paletteId = "obsidian", accent = "follow", ambient = 0.75, isHome = true, enabled = true, paused = false, softPaused = false, frostTint = false;
  var aiPhase = "idle", aiRisk = "normal", aiSpeed = 0;
  var semantic = "idle", semanticAt = 0, lastSemantic = "idle";
  var ptrX = 0.5, ptrY = 0.92, ptrTargetX = 0.5, ptrTargetY = 0.92, ptrStr = 0, ptrTargetStr = 0;
  var pulseX = 0.5, pulseAmp = 0;
  var worker = null, workerUrl = null, workerReady = false, workerErrors = 0, workerFrames = 0, workerTimeSec = 0, lastPtrPostAt = 0;
  /* R2（IF-R2.0 §5/§4a）：隐藏硬停验停账——pause 发出后等 ack（同代际），超时安全销毁、回前台重建；
   * workerCt 合并 Worker 自报的 scheduled/fired/draw/ticks 累计（Worker 重建后按差值续加，不清零）。 */
  var WORKER_ACK_TIMEOUT_MS = 400;
  var hardStopState = null, rebuildPending = false;
  var workerCt = { scheduled: 0, fired: 0, draw: 0, ticks: 0 }, workerCtRaw = null, workerIpc = 0;
  /* FIXOBS（R2 W3 回归 R4）：暂停窗口内的 Worker 尾报（对 state/cfg 的强制 stats flush）携带的
   * 只是 pause 前可见期残余 ticks——暂记于此、不推进 workerCt（隐藏稳态 workerTicks 严格 0）；
   * 回前台后的下一份 stats 按原始差值一次并回（无损、单调），随后归零。 */
  var pauseTrailTicks = 0;
  var onWake = typeof opts.onWake === "function" ? opts.onWake : function () { };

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
    "uniform vec3 uPointer;",
    "uniform vec2 uPulse;",
    "out vec4 outColor;",
    "float dither(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453) - 0.5; }",
    "void main(){",
    "  vec2 uv = gl_FragCoord.xy / max(uRes, vec2(1.0));",
    "  float y = uv.y;",
    "  float pShift = (uPointer.x - 0.5) * 1.45 * uPointer.z;",
    "  float wave1 = 0.5 + 0.5 * sin(uv.x * 3.8 + uTime * 0.55 - pShift);",
    "  float wave2 = 0.5 + 0.5 * sin(uv.x * 6.4 - uTime * 0.42 + 1.7 + pShift * 1.2);",
    "  float crest = 0.06 + 0.09 * sin(uv.x * 2.9 + uTime * 0.31 - pShift * 0.8) + 0.03 * cos(uv.x * 7.2 - uTime * 0.5);",
    "  float span = max(0.08, uReach);",
    "  float fall = exp(-max(0.0, y - crest * 0.35) / (span * 0.42));",
    "  float rim = exp(-pow((y - (0.015 + crest * 0.14)) / max(0.02, span * 0.16), 2.0));",
    "  vec3 col = mix(uColA, uColB, wave1);",
    "  col = mix(col, uColC, wave2 * 0.58);",
    "  float breath = 0.86 + 0.14 * sin(uTime * 0.92);",
    "  vec2 pUv = vec2(uPointer.x, 1.0 - uPointer.y);",
    "  float pDist = length((uv - pUv) * vec2(1.0, 1.35));",
    "  float pBand = smoothstep(0.42, 0.0, y);",
    "  float pHalo = exp(-(pDist * pDist) / 0.11) * uPointer.z * (0.35 + 0.65 * pBand);",
    "  vec3 pCol = mix(uColA, mix(uColB, uColC, clamp(uv.x + sin(uTime * 0.4) * 0.2, 0.0, 1.0)), clamp(pDist * 1.8, 0.0, 1.0));",
    "  col = mix(col, pCol, clamp(pHalo * 0.72, 0.0, 0.78));",
    "  float edgeL = exp(-uv.x / 0.10);",
    "  float edgeR = exp(-(1.0 - uv.x) / 0.10);",
    "  float sideBoost = 1.0 + uPointer.z * (0.55 * exp(-pow(uv.x - pUv.x, 2.0) / 0.16));",
    "  float sideGlow = (edgeL + edgeR) * (0.22 + 0.14 * sin(y * 5.0 - uTime * 0.65)) * sideBoost * smoothstep(0.55, 0.0, y);",
    "  float cornerBand = smoothstep(0.32, 0.0, y) * (exp(-uv.x / 0.18) + exp(-(1.0 - uv.x) / 0.18));",
    "  float pulseWave = exp(-pow((uv.x - uPulse.x) / 0.22, 2.0)) * exp(-y / 0.34) * uPulse.y;",
    "  col = mix(col, mix(uColB, vec3(0.95, 0.97, 1.0), 0.35), clamp(pulseWave * 0.55, 0.0, 0.65));",
    "  float alpha = clamp((fall * 0.42 + rim * 0.44 + sideGlow * 0.14 + cornerBand * 0.16 + pHalo * 0.26 + pulseWave * 0.56) * uStrength * breath, 0.0, 1.0);",
    "  if (uDark < 0.5) alpha *= 0.62;",
    "  col += dither(gl_FragCoord.xy) / 255.0;",
    "  outColor = vec4(col * alpha, alpha);",
    "}"
  ].join("\n");

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function colorTriplet(rgb) { return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255]; }
  function hexToRgb01(hex) {
    var h = String(hex || "").replace(/^#/, "");
    if (h.length !== 6) return [0.4, 0.6, 0.96];
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }

  function resolveSemanticOptics() {
    var age = Math.max(0, nowMs() - semanticAt);
    var cur = semantic;
    if (cur === "long-task-complete" && age > 1400) { cur = semantic = "idle"; }
    else if (cur === "error" && age > 1500) { cur = semantic = "idle"; }
    else if (cur === "focus-fade" && age > 900) { cur = semantic = (aiPhase === "generating" || aiPhase === "tool" ? "running" : "idle"); }
    else if (cur === "input-flash" && age > 420) { cur = semantic = (aiPhase === "generating" || aiPhase === "tool" ? "running" : "idle"); }
    var strBoost = 1.0, reachBoost = 0.0, speedBoost = 1.0;
    if (cur === "running") { strBoost = 1.24; reachBoost = 0.06; speedBoost = 1.48; }
    else if (cur === "awaiting-decision") { strBoost = 1.22 + 0.16 * Math.sin(age * 0.004); reachBoost = 0.05; speedBoost = 1.15; }
    else if (cur === "long-task-complete") {
      var u = 1 - Math.min(1, age / 1400);
      strBoost = 1.0 + 0.42 * u * u; reachBoost = 0.10 * u; speedBoost = 1.0 + 0.65 * u;
    } else if (cur === "error") {
      var e = 1 - Math.min(1, age / 1500);
      strBoost = 1.0 + 0.36 * e * (0.65 + 0.35 * Math.cos(age * 0.016)); reachBoost = 0.04 * e; speedBoost = 1.3;
    } else if (cur === "focus-fade") {
      var f = 1 - Math.min(1, age / 900);
      strBoost = 1.0 + 0.22 * f; speedBoost = 1.15;
    } else if (cur === "input-flash") {
      /* 输入局部亮（IF-v1.1 D）：短促轻度增亮，不动色相与扩散，不抢风险提示 */
      strBoost = 1.0 + 0.14 * (1 - Math.min(1, age / 420));
    }
    return { name: cur, strBoost: strBoost, reachBoost: reachBoost, speedBoost: speedBoost };
  }

  function paletteColors(semName) {
    var pal = (typeof zuObsidianGetPalette === "function" && zuObsidianGetPalette(paletteId)) || ZU_OBSIDIAN_PALETTES.obsidian;
    var a = colorTriplet(pal.glowRgb), b = colorTriplet(pal.glowAltRgb);
    var c = pal.dark ? [0.96, 0.66, 0.46] : [0.06, 0.65, 0.91];
    if (accent && accent !== "follow" && ZU_OBSIDIAN_ACCENTS[accent]) {
      var list = pal.dark ? ZU_OBSIDIAN_ACCENTS[accent].rimDark : ZU_OBSIDIAN_ACCENTS[accent].rimLight;
      a = hexToRgb01(list[0]); b = hexToRgb01(list[1]); c = hexToRgb01(list[2] || list[1]);
    }
    if (semName === "long-task-complete") { b = [0.24, 0.81, 0.56]; c = [0.36, 0.78, 0.98]; }
    else if (semName === "awaiting-decision") { b = [0.96, 0.74, 0.29]; c = [0.95, 0.62, 0.32]; }
    else if (semName === "error" || aiRisk === "critical") { c = [0.94, 0.36, 0.34]; }
    else if (aiRisk === "warn") { c = [0.95, 0.72, 0.29]; }
    /* 语义状态光相位色（W2 S3／06-ART）：思考紫、生成蓝、工具青；风险色优先级更高（上面已覆盖） */
    else if (aiPhase === "thinking") { b = [0.60, 0.46, 0.95]; c = [0.72, 0.58, 0.99]; }
    else if (aiPhase === "generating") { b = [0.22, 0.49, 0.98]; c = [0.36, 0.62, 1.0]; }
    else if (aiPhase === "tool") { b = [0.12, 0.68, 0.80]; c = [0.28, 0.83, 0.90]; }
    /* Ice-crystal tint coordination when FrostRink is frozen */
    if (frostTint && semName !== "error" && aiRisk !== "critical") {
      a = [a[0] * 0.62 + 0.48 * 0.38, a[1] * 0.62 + 0.80 * 0.38, a[2] * 0.62 + 1.0 * 0.38];
      b = [b[0] * 0.68 + 0.80 * 0.32, b[1] * 0.68 + 0.92 * 0.32, b[2] * 0.68 + 1.0 * 0.32];
    }
    return { a: a, b: b, c: c, dark: pal.dark };
  }

  function buildRenderState() {
    var sem = resolveSemanticOptics();
    var busyBoost = aiPhase === "generating" || aiPhase === "tool" ? 1.55 : (aiPhase === "thinking" ? 1.28 : 1.0);
    var speed = Math.max(busyBoost, sem.speedBoost) + Math.min(0.6, (aiSpeed || 0) / 300);
    var cols = paletteColors(sem.name);
    /* 空闲低亮（06-ART）：无任务时整体亮度压低，忙时抬升 */
    var str = (isHome ? 0.66 : 0.46) * ambient * sem.strBoost * (aiPhase === "idle" ? 0.9 : 1.08);
    if (!cols.dark) str *= 0.76;
    var reach = (isHome ? 0.40 : 0.24) + sem.reachBoost * 0.7;
    return { str: str, reach: reach, dark: cols.dark, speed: speed, colA: cols.a, colB: cols.b, colC: cols.c, isHome: isHome, ambient: ambient };
  }

  function setSemanticState(next) {
    if (!next || next === semantic) return;
    semantic = next;
    semanticAt = nowMs();
    pushWorkerState();
  }

  function disposeGL() {
    if (gl) {
      try {
        if (prog) gl.deleteProgram(prog);
        var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
        if (ext && typeof ext.loseContext === "function") ext.loseContext();
      } catch (e) { }
    }
    gl = null; prog = null; uniforms = {};
  }
  function disposeWorker() {
    if (worker) {
      try { worker.postMessage({ type: "dispose" }); } catch (e) { }
      try { worker.terminate(); } catch (e) { }
    }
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
   * 主线程回退路径就地 pause＋清屏。调用方保证这是隐藏处理的第一批动作（先于 DOM／gate 扫描）。 */
  function hardStop(gen) {
    paused = true;
    clearAckTimer();
    if (mode === "worker-webgl2" && worker) {
      hardStopState = { gen: gen, sentAt: nowMs(), timer: null, acked: false, ackMs: null, timedOut: false };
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
      hardStopState = { gen: gen, sentAt: nowMs(), timer: null, acked: true, ackMs: 0, timedOut: false };
      rebuildPending = false;
      clear();
    }
  }
  function resumeFromHidden() {
    paused = false;
    clearAckTimer();
    if (hardStopState && hardStopState.timedOut) rebuildPending = true;
    if (rebuildPending && host) {
      rebuildPending = false;
      removeCanvasOnly();
      canvas = createCanvasEl();
      host.appendChild(canvas);
      if (!tryInitWorker(canvas)) { if (!initGL(canvas)) mode = "2d"; }
      if (width > 0 && height > 0) resize(width, height);
    }
    /* 过期语义光按到期时间回落——回前台不补过期成功光（IF-R2.0 §5） */
    resolveSemanticOptics();
  }
  function createCanvasEl() {
    var cv = doc.createElement("canvas");
    cv.className = "zu-obs-bg-canvas";
    cv.setAttribute("aria-hidden", "true");
    cv.setAttribute("data-zu-obsidian-horizon", "1");
    if (!enabled && cv.style) cv.style.display = "none";
    return cv;
  }
  function pushWorkerState() {
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "state", state: buildRenderState(), enabled: enabled, paused: paused, softPaused: softPaused }); } catch (e) { }
    }
  }
  function fallbackFromWorker() {
    if (!host) return;
    disposeWorker();
    /* 统一时钟（W2）：采纳 Worker 累计相位再重建后端，回退瞬间画面相位不跳回起点 */
    timeSec = workerTimeSec;
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = createCanvasEl();
    host.appendChild(canvas);
    if (!initGL(canvas)) mode = "2d";
    if (width > 0 && height > 0) resize(width, height);
    /* Worker 死亡后主循环不会自己醒（W0 缺口）：通知宿主按需恢复帧（无孤儿 Worker／双后端——旧 Worker
     * 已 terminate，旧 canvas 已移除，画布后端只剩新建的一个） */
    onWake();
  }
  function tryInitWorker(cv) {
    if (!win || typeof win.Worker !== "function" || typeof win.Blob !== "function") return false;
    if (!win.URL || typeof win.URL.createObjectURL !== "function") return false;
    if (typeof cv.transferControlToOffscreen !== "function") return false;
    var url = null, w = null;
    try {
      var blob = new win.Blob(["(" + zuObsidianHorizonWorkerMain.toString() + ")();"], { type: "text/javascript" });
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
            hardStopState.ackMs = Math.max(0, Math.round(nowMs() - hardStopState.sentAt));
            clearAckTimer();
          }
        } else if (m.type === "stats") {
          workerFrames = m.frames || workerFrames;
          if (typeof m.t === "number" && isFinite(m.t)) workerTimeSec = m.t;
          if (m.ct) {
            if (paused) {
              /* FIXOBS（R2 W3 回归 R4）：暂停窗口内的尾报只记不并——pause 前可见期残余 ticks 的
               * 强制 flush 不得推进 workerCt（真机 collect 实例行 hideSnap→endSnap 口径下就是
               * 这部分把隐藏稳态 workerTicks 顶成 +2）；差额暂记 pauseTrail，回前台后的下一份
               * stats 按原始差值一次并回（workerCtRaw 保持 hide 边沿值，账目无损、单调）。 */
              pauseTrailTicks = Math.max(0, (m.ct.ticks | 0) - (workerCtRaw ? workerCtRaw.ticks : 0));
            } else {
              /* 累计合并：Worker 重建后其计数从 0 重启，按差值续加（负差即重建，取全量） */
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
      w.postMessage({ type: "init", canvas: off, vs: VS_SRC, fs: FS_SRC, width: width, height: height, dpr: dpr, state: buildRenderState() }, [off]);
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
      g.attachShader(p, vs); g.attachShader(p, fs); g.linkProgram(p);
      g.deleteShader(vs); g.deleteShader(fs);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) { g.deleteProgram(p); return false; }
      gl = g; prog = p;
      ["uRes", "uTime", "uStrength", "uReach", "uDark", "uColA", "uColB", "uColC", "uPointer", "uPulse"].forEach(function (name) {
        uniforms[name] = g.getUniformLocation(p, name);
      });
      mode = "webgl2";
      return true;
    } catch (e) { disposeGL(); return false; }
  }

  function mount(parent) {
    if (!parent) return false;
    if (canvas && host === parent) return true;
    dispose();
    canvas = createCanvasEl();
    parent.appendChild(canvas);
    host = parent;
    if (tryInitWorker(canvas)) return true;
    if (!initGL(canvas)) mode = "2d";
    return true;
  }

  function resize(w, h) {
    width = Math.max(0, Math.round(w));
    height = Math.max(0, Math.round(h));
    if (!canvas || width <= 0 || height <= 0) return;
    var scale = isHome ? 0.8 : 0.55;
    dpr = Math.min(1.5, Math.max(0.5, (Number(win.devicePixelRatio) || 1) * scale));
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "resize", width: width, height: height, dpr: dpr }); } catch (e) { }
      return;
    }
    var pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  }

  function clear() {
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "clear" }); } catch (e) { }
      return;
    }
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
      var idleCx = pw * (0.5 + 0.24 * Math.sin(timeSec * 0.35));
      var cx = idleCx + (ptrX * pw - idleCx) * ptrStr;
      var cy = ph - (ph - ptrY * ph) * ptrStr * 0.35;
      var rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, bandH * (1.15 + ptrStr * 0.28));
      rg.addColorStop(0, rgbStr(cols.a, str * (0.42 + ptrStr * 0.24)));
      rg.addColorStop(1, rgbStr(cols.a, 0));
      ctx.fillStyle = rg;
      ctx.fillRect(0, ph - bandH * 1.25, pw, bandH * 1.25);
    }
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
    if (mode === "worker-webgl2" && worker) return enabled && !paused && ambient > 0.005;
    if (!canvas || !enabled || paused || ambient <= 0.005 || width <= 0 || height <= 0) {
      clear();
      return false;
    }
    var safeDt = Math.min(0.08, Math.max(0, dt || 0.016));
    var pLerp = Math.min(1, Math.max(0.08, safeDt * 6.5));
    ptrX += (ptrTargetX - ptrX) * pLerp;
    ptrY += (ptrTargetY - ptrY) * pLerp;
    ptrStr += (ptrTargetStr - ptrStr) * Math.min(1, Math.max(0.06, safeDt * 4.5));
    if (pulseAmp > 0.002) pulseAmp = Math.max(0, pulseAmp * Math.exp(-safeDt * 2.2));
    else pulseAmp = 0;
    var st = buildRenderState();
    timeSec += safeDt * (isHome ? 1.0 : 0.72) * st.speed;

    if (mode === "webgl2" && gl && prog && !(gl.isContextLost && gl.isContextLost())) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
      gl.uniform1f(uniforms.uTime, timeSec);
      gl.uniform1f(uniforms.uStrength, st.str);
      gl.uniform1f(uniforms.uReach, st.reach);
      gl.uniform1f(uniforms.uDark, st.dark ? 1.0 : 0.0);
      gl.uniform3f(uniforms.uColA, st.colA[0], st.colA[1], st.colA[2]);
      gl.uniform3f(uniforms.uColB, st.colB[0], st.colB[1], st.colB[2]);
      gl.uniform3f(uniforms.uColC, st.colC[0], st.colC[1], st.colC[2]);
      if (uniforms.uPointer) gl.uniform3f(uniforms.uPointer, ptrX, ptrY, ptrStr);
      if (uniforms.uPulse) gl.uniform2f(uniforms.uPulse, pulseX, pulseAmp);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
      return true;
    }
    if (draw2D(st.str, st.reach, { a: st.colA, b: st.colB, c: st.colC, dark: st.dark })) {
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
    if (typeof cfg.softPaused === "boolean") softPaused = cfg.softPaused;
    if (typeof cfg.frostTint === "boolean") frostTint = cfg.frostTint;
    if (cfg.semantic) setSemanticState(cfg.semantic);
    if (cfg.ai) {
      aiPhase = cfg.ai.phase || "idle";
      aiRisk = cfg.ai.quotaRisk === "critical" || cfg.ai.contextRisk === "critical" ? "critical"
        : (cfg.ai.quotaRisk === "warn" || cfg.ai.contextRisk === "warn" ? "warn" : "normal");
      aiSpeed = typeof cfg.ai.speedTps === "number" ? cfg.ai.speedTps : 0;
      if (cfg.ai.awaitingDecision) setSemanticState("awaiting-decision");
      else if (aiRisk === "critical") setSemanticState("error");
      else if (aiPhase === "generating" || aiPhase === "tool") setSemanticState("running");
      /* 相位回 idle 不再触发庆祝（W2 S3：取消不庆祝——completedInterrupted 不产 success；
       * 绿色完成光改由 Core 离散 success 事件驱动，失败后 10s 内的 success 被包侧抑制） */
      else if (aiPhase === "idle" && semantic === "running") setSemanticState("idle");
      lastSemantic = semantic;
    }
    pushWorkerState();
  }

  function setPointer(nx, ny, active) {
    if (active && Number.isFinite(nx) && Number.isFinite(ny)) {
      ptrTargetX = Math.max(0, Math.min(1, nx));
      ptrTargetY = Math.max(0, Math.min(1, ny));
      ptrTargetStr = 1;
    } else {
      ptrTargetStr = 0;
    }
    if (mode === "worker-webgl2" && worker) {
      var t = nowMs();
      if (!active || t - lastPtrPostAt >= 16) {
        lastPtrPostAt = t;
        try { worker.postMessage({ type: "pointer", nx: ptrTargetX, ny: ptrTargetY, active: !!active }); } catch (e) { }
      }
    }
  }

  function triggerPulse(nx, strength) {
    if (!enabled || paused || ambient <= 0.005) return false;
    pulseX = Math.max(0, Math.min(1, Number(nx) || 0.5));
    pulseAmp = Math.min(1.4, Math.max(pulseAmp, Number(strength) || 0.85));
    if (mode === "worker-webgl2" && worker) {
      try { worker.postMessage({ type: "pulse", nx: pulseX, strength: pulseAmp }); } catch (e) { }
    }
    return true;
  }

  function isOffloaded() { return mode === "worker-webgl2" && !!worker; }

  /* W2：主线程 rAF 休眠判据——启用且有预算才需要帧（Worker 代跑时由 Worker 自己的循环负责） */
  function needsFrame() { return enabled && !paused && ambient > 0.005; }

  function dispose() {
    clearAckTimer();
    hardStopState = null;
    rebuildPending = false;
    if (mode === "worker-webgl2") disposeWorker();
    else { clear(); disposeGL(); }
    if (canvas && typeof canvas.remove === "function") canvas.remove();
    canvas = null; host = null; mode = "none";
  }

  return {
    mount: mount,
    resize: resize,
    setPointer: setPointer,
    setSemanticState: setSemanticState,
    triggerPulse: triggerPulse,
    draw: draw,
    clear: clear,
    configure: configure,
    isOffloaded: isOffloaded,
    needsFrame: needsFrame,
    hardStop: hardStop,
    resumeFromHidden: resumeFromHidden,
    dispose: dispose,
    info: function () {
      var off = isOffloaded();
      return {
        mode: mode,
        workerReady: off ? workerReady : false,
        workerErrors: workerErrors,
        semantic: semantic || lastSemantic,
        frames: off ? workerFrames : frames,
        t: off ? workerTimeSec : timeSec,
        width: width,
        height: height,
        frostTint: frostTint,
        pulse: { x: pulseX, amp: pulseAmp },
        pointer: { x: ptrX, y: ptrY, s: ptrStr },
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
