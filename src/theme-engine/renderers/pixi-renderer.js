/* PixiJS v8 adapter. Prefers WebGL2, caches textures/graphics contexts, survives
 * context loss, and reports failure so the runtime can fall back to Canvas2D. */
function raxCreatePixiRenderer(opts) {
  var Pixi = opts.Pixi, win = opts.window, doc = opts.document, root = opts.root;
  var app = null, stage = null, layers = null, disposed = false, contextLost = false, failed = false;
  var textureCache = Object.create(null), graphicsCache = Object.create(null), stats = { frames: 0, drawCalls: 0 };
  var onContextLost = opts.onContextLost, onContextRestored = opts.onContextRestored;
  /* Shared pixel budget with the Canvas2D renderer (see 05-theme-render.js): DPR cap 2,
   * 2M total backing pixels, 32767 per dimension. Resolution scales down on huge windows so
   * a 4K/5K workspace can never allocate an unbounded framebuffer; 0.25 is the floor where
   * the scene still renders coherently (snow field reads fine, actors stay recognizable). */
  var PIXEL_BUDGET = 2000000, DIMENSION_LIMIT = 32767, RES_FLOOR = 0.25;
  function pickResolution(width, height, dpr) {
    var area = Math.max(1, width * height);
    return Math.max(RES_FLOOR, Math.min(2, dpr || 1,
      Math.sqrt(PIXEL_BUDGET / area), DIMENSION_LIMIT / Math.max(1, width), DIMENSION_LIMIT / Math.max(1, height)));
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
    await localApp.init({
      canvas: opts.canvas || undefined, resizeTo: undefined, antialias: true, autoDensity: true,
      resolution: pickResolution(opts.width, opts.height, opts.dpr), width: opts.width, height: opts.height,
      preference: "webgl", powerPreference: "low-power", backgroundAlpha: 0, clearColor: 0x000000,
      hello: false, sharedTicker: false, autoStart: false, preferenceFallback: true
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
    stage = app.stage;
    layers = { snowFar: new Pixi.Container(), piles: new Pixi.Container(), snowNear: new Pixi.Container(),
      actors: new Pixi.Container(), festive: new Pixi.Container(), fx: new Pixi.Container() };
    Object.keys(layers).forEach(function (k) { layers[k].label = k; stage.addChild(layers[k]); });
    app.renderer.on("contextlost", function (e) { contextLost = true; try { e.preventDefault(); } catch (err) { } if (onContextLost) onContextLost(); });
    app.renderer.on("contextrestored", function () { contextLost = false; textureCache = Object.create(null); graphicsCache = Object.create(null); if (onContextRestored) onContextRestored(); });
    if (opts.canvas && opts.canvas.parentNode !== root) root.appendChild(opts.canvas);
    else if (app.canvas && app.canvas.parentNode !== root) root.appendChild(app.canvas);
    var c = app.canvas;
    if (c) {
      c.setAttribute("data-rax-theme-canvas", "pixi");
      c.setAttribute("data-zu-theme-canvas", "pixi");
      c.style.cssText = "position:fixed;inset:0;pointer-events:none;app-region:no-drag;-webkit-app-region:no-drag;width:" + opts.width + "px;height:" + opts.height + "px";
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
      return Object.assign({}, stats, { textures: Object.keys(textureCache).length, backingPixels: px, resolution: app && app.renderer ? app.renderer.resolution : null });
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
