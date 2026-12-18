/* PixiJS v8 adapter. Prefers WebGL2, caches textures/graphics contexts, survives
 * context loss, and reports failure so the runtime can fall back to Canvas2D. */
function raxCreatePixiRenderer(opts) {
  var Pixi = opts.Pixi, win = opts.window, doc = opts.document, root = opts.root;
  var app = null, stage = null, layers = null, disposed = false, contextLost = false, failed = false;
  var textureCache = Object.create(null), graphicsCache = Object.create(null), stats = { frames: 0, drawCalls: 0 };
  /* SnowFX v2 (fx 1.1.0, R01): the context preference is not proof of the live context. The
   * actual VERSION, limits and capabilities are read once after init and once more after a
   * context restore — never per frame — and reported through stats().gl / getStatus().gl. */
  var glFacts = null, glReads = 0;
  function readGlFacts(gl) {
    if (!gl || typeof gl.getParameter !== "function") return null;
    glReads++;
    /* Int32Array／Float32Array 结果（视口上限等）转成普通数组：跨世界传给诊断时不带类型化视图。 */
    function param(name) {
      try { var v = gl.getParameter(gl[name]); return Array.isArray(v) ? v.slice() : (ArrayBuffer.isView(v) ? Array.prototype.slice.call(v) : v); } catch (e) { return null; }
    }
    var dbg = null, exts = 0, attrs = null;
    try { dbg = gl.getExtension("WEBGL_debug_renderer_info"); } catch (e) { }
    try { exts = (gl.getSupportedExtensions() || []).length; } catch (e) { }
    try { attrs = gl.getContextAttributes(); } catch (e) { }
    var version = String(param("VERSION")), glsl = String(param("SHADING_LANGUAGE_VERSION"));
    return { version: version, glsl: glsl, webgl2: /WebGL 2/i.test(version),
      renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : null,
      vendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : null,
      maxTextureSize: param("MAX_TEXTURE_SIZE"), maxRenderbufferSize: param("MAX_RENDERBUFFER_SIZE"), maxVertexAttribs: param("MAX_VERTEX_ATTRIBS"),
      maxVaryingVectors: param("MAX_VARYING_VECTORS"), maxFragmentUniformVectors: param("MAX_FRAGMENT_UNIFORM_VECTORS"), maxViewport: param("MAX_VIEWPORT_DIMS"),
      maxSamples: gl.MAX_SAMPLES !== undefined ? param("MAX_SAMPLES") : null, extensions: exts,
      attributes: attrs ? { alpha: attrs.alpha, antialias: attrs.antialias, depth: attrs.depth, premultipliedAlpha: attrs.premultipliedAlpha, powerPreference: attrs.powerPreference } : null,
      readAt: glReads === 1 ? "init" : "restore" };
  }
  var onContextLost = opts.onContextLost, onContextRestored = opts.onContextRestored;
  /* Shared pixel budget with the Canvas2D renderer (see 05-theme-render.js): DPR cap 2,
   * 8M total backing pixels, 32767 per dimension. Resolution scales down on huge windows so
   * a 5K/8K workspace can never allocate an unbounded framebuffer; 0.25 is the floor where
   * the scene still renders coherently (snow field reads fine, actors stay recognizable).
   * 8M (was 2M; user report 2026-12-16 "sprites look coarse"): at 2M a 2170×1306 window
   * rendered at 0.83× and upscaled — every sprite went soft. 8M keeps this class of window
   * at ~1.7× (≈4× the pixels) and 4K/dpr2 at 1.0; adaptive particle quality still guards fps. */
  var PIXEL_BUDGET = 8000000, DIMENSION_LIMIT = 32767, RES_FLOOR = 0.25;
  /* 复审 D2/D3：按实际后端取整核算——Pixi 的 CanvasSource 对背板用 **ceil**（w*r 向上取整），
   * 浮点面积解在 4K/8K 上会取整出 2,001,046/2,073,600 这类超标背板。求解校验与后端同口径：
   * ceil(w*r)*ceil(h*r) ≤ 预算，从浮点候选向下细步收敛（步长 ~1%，最多 96 步，兜底 RES_FLOOR）。 */
  function pickResolution(width, height, dpr) {
    var w = Math.max(1, width), h = Math.max(1, height);
    var area = w * h;
    var candidate = Math.max(RES_FLOOR, Math.min(2, dpr || 1,
      Math.sqrt(PIXEL_BUDGET / area), DIMENSION_LIMIT / w, DIMENSION_LIMIT / h));
    var r = candidate;
    /* D3：0.25 的质量下限只是指引——8K 级 CSS 视口在 0.25 仍会取整出 2,073,600 超预算。
     * 预算是硬门：越过下限继续收敛（硬下限 0.1，画面已足够连续），直到第一个合法整数解。 */
    var hardFloor = 0.1;
    for (var step = 0; step < 160; step++) {
      if (Math.ceil(w * r) * Math.ceil(h * r) <= PIXEL_BUDGET && Math.ceil(w * r) <= DIMENSION_LIMIT && Math.ceil(h * r) <= DIMENSION_LIMIT) return r;
      r -= Math.max(candidate * 0.0104, 0.001);
      if (r <= hardFloor) return hardFloor;
    }
    return hardFloor;
  }
  function texture(key, width, height, draw) {
    if (textureCache[key]) return textureCache[key];
    var canvas = doc.createElement("canvas");
    canvas.width = width; canvas.height = height;
    var ctx = canvas.getContext("2d");
    draw(ctx, width, height);
    var tex = Pixi.Texture.from(canvas);
    textureCache[key] = tex;
    return tex;
  }
  async function init() {
    if (typeof Pixi === "undefined" || !Pixi.Application) throw new Error("pixi_unavailable");
    var localApp = new Pixi.Application();
    app = localApp;
    /* preferWebGLVersion: 2 is the vendored 8.23.0 default as well (GlSystem.defaultOptions): the
     * adapter states it so a future Pixi upgrade cannot silently flip it; a WebGL2 request that is
     * refused falls back to a WebGL1 context inside Pixi (createContext). */
    await localApp.init({
      canvas: opts.canvas || undefined, resizeTo: undefined, antialias: true, autoDensity: true,
      resolution: pickResolution(opts.width, opts.height, opts.dpr), width: opts.width, height: opts.height,
      preference: "webgl", preferWebGLVersion: 2, powerPreference: "low-power", backgroundAlpha: 0, clearColor: 0x000000,
      hello: false, sharedTicker: false, autoStart: false
    });
    if (localApp.ticker) { try { localApp.ticker.stop(); } catch (e) { } }
    if (disposed) {
      try { localApp.destroy(true, { children: true, texture: false, textureSource: true }); } catch (e) { }
      app = null; return false;
    }
    var webglType = (Pixi.RendererType && Pixi.RendererType.WEBGL) || 1;
    if (!app.renderer || (app.renderer.type !== webglType && app.renderer.name !== "webgl") || (app.renderer.gl && !app.renderer.gl.getParameter)) {
      /* WebGL unavailable: report so runtime falls back instead of silently using a broken context */
      throw new Error("webgl_unavailable");
    }
    glFacts = readGlFacts(app.renderer.gl);
    stage = app.stage;
    layers = { snowFar: new Pixi.Container(), piles: new Pixi.Container(), snowNear: new Pixi.Container(),
      actors: new Pixi.Container(), festive: new Pixi.Container(), fx: new Pixi.Container() };
    Object.keys(layers).forEach(function (k) { layers[k].label = k; stage.addChild(layers[k]); });
    /* 2.1 A04-01：vendored Pixi（8.23.0，正则核验 rax-pixi.iife.js 与 pixi.min.mjs）从不 emit
     * renderer 级 contextlost/contextrestored——挂在 renderer.on 上是死代码，真实丢上下文时诊断
     * 恒零值。改挂 canvas DOM 的 WebGL 标准事件（webglcontextlost/restored，与上层封装无关），
     * 接进同一条 onContextLost/onContextRestored 回调链（fx-runtime 计数/诊断语义不变）。 */
    var canvasEl = app.canvas || opts.canvas || null;
    if (canvasEl && typeof canvasEl.addEventListener === "function") {
      canvasEl.addEventListener("webglcontextlost", function (e) {
        contextLost = true;
        try { if (e && e.preventDefault) e.preventDefault(); } catch (err) { }   // 阻止浏览器立即重建：由 restored 事件显式接管
        try { canvasEl.style.visibility = "hidden"; } catch (err) { }   // 丢失期间画布内容不可信：隐藏（不画黑遮罩，核心状态条不受影响）
        if (onContextLost) onContextLost();
      });
      canvasEl.addEventListener("webglcontextrestored", function () {
        contextLost = false;
        textureCache = Object.create(null); graphicsCache = Object.create(null);   // 旧 GL 句柄全失效：纹理/网格缓存必须整体重建
        /* Restored context: re-read the live facts once (same canvas, possibly different limits). */
        glFacts = app && app.renderer ? readGlFacts(app.renderer.gl) : glFacts;
        try { canvasEl.style.visibility = ""; } catch (err) { }
        if (onContextRestored) onContextRestored();
      });
    }
    if (opts.canvas && opts.canvas.parentNode !== root) root.appendChild(opts.canvas);
    else if (app.canvas && app.canvas.parentNode !== root) root.appendChild(app.canvas);
    var c = app.canvas;
    if (c) {
      c.setAttribute("data-rax-theme-canvas", "pixi");
      c.setAttribute("data-zu-theme-canvas", "pixi");
      c.style.cssText = "position:fixed;inset:0;pointer-events:none;width:" + opts.width + "px;height:" + opts.height + "px";
    }
    return true;
  }
  return {
    kind: "pixi",
    init: init,
    get ready() { return !!app && !disposed; },
    get contextLost() { return contextLost; },
    get failed() { return failed; },
    get layer() { return layers; },
    get app() { return app; },
    get canvas() { return app && app.canvas; },
    get stage() { return stage; },
    texture: texture,
    /* Context lost: no GPU submission at all (the clock keeps simulating; the canvas is hidden). */
    render: function () { if (app && !contextLost) { app.render(); stats.frames++; } },
    resize: function (w, h, dpr) {
      if (app) {
        app.renderer.resize(w, h, pickResolution(w, h, dpr));
        if (app.canvas) { app.canvas.style.width = w + "px"; app.canvas.style.height = h + "px"; }
      }
    },
    stats: function () {
      var px = 0;
      if (app && app.canvas) px = app.canvas.width * app.canvas.height;
      return Object.assign({}, stats, { textures: Object.keys(textureCache).length, backingPixels: px, resolution: app && app.renderer ? app.renderer.resolution : null,
        gl: glFacts ? Object.assign({}, glFacts) : null, glReads: glReads });
    },
    destroy: function () {
      if (disposed) return;
      disposed = true;
      try { Object.keys(textureCache).forEach(function (k) { if (textureCache[k] && !textureCache[k].destroyed) textureCache[k].destroy(true); }); } catch (e) { }
      textureCache = Object.create(null); graphicsCache = Object.create(null);
      if (app) { try { app.destroy(true, { children: true, texture: false, textureSource: true }); } catch (e) { } }
      app = null; stage = null; layers = null;
    }
  };
}
