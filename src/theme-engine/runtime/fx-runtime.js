/* Theme FX Runtime — one clock, one renderer, one lifecycle per window. */
function raxCreateFxRuntime(opts) {
  var win = opts.window, doc = opts.document, root = opts.root;
  var Pixi = opts.Pixi, quality = raxCreateQuality({ level: opts.quality || "medium", tiers: opts.tiers,
    onChange: function (level, previous, reason) { if (typeof opts.onQualityChange === "function") { try { opts.onQualityChange(level, previous, reason); } catch (e) { } } } }),
    motion = raxCreateMotion(), events = raxCreateEventBus();
  var renderer = null, canvasFallback = null, resize = null, visibility = null, clock = null;
  var state = "created", paused = false, hidden = false, disposed = false, scene = null, theme = null;
  var status = { renderer: "none", frames: 0, degraded: false, contextLost: 0, contextLostNow: false, contextRestored: 0, lastContextReason: null };
  function makeClock() {
    return raxCreateClock({ window: win, fixedStep: opts.fixedStep || 1 / 60, maxSteps: 4,
      onSim: function (dt, t) {
        try { if (scene && scene.step) scene.step(dt, t); motion.step(dt); }
        catch (e) { try { win.__raxDiag = { stage: "scene-step-threw", error: String(e && e.message || e), stack: String(e && e.stack || "").slice(0, 600) }; } catch (err) { } throw e; }
      },
      onFrame: function (dt, t, sim) {
        try {
          if (renderer && renderer.ready) { if (scene && scene.render) scene.render(renderer, sim); renderer.render(); status.frames++; }
          else if (canvasFallback && canvasFallback.redraw) canvasFallback.redraw();
          quality.observe(dt * 1000);
        } catch (e) {
          try { win.__raxDiag = { stage: "scene-render-threw", error: String(e && e.message || e), stack: String(e && e.stack || "").slice(0, 600) }; } catch (err) { }
          throw e;
        }
      },
      onFault: function (reason) { events.emit("fault", reason); if (opts.onFault) opts.onFault(reason); } });
  }
  async function mount() {
    if (disposed || state !== "created") return false;
    state = "mounting";
    if (quality.level === "off") { state = "ready"; return true; }
    /* Preferred: PixiJS WebGL2. */
    if (Pixi) {
      renderer = raxCreatePixiRenderer({ Pixi: Pixi, window: win, document: doc, root: root,
        dpr: win.devicePixelRatio || 1, width: root.clientWidth || win.innerWidth, height: root.clientHeight || win.innerHeight,
        onContextLost: function () { status.contextLost++; status.contextLostNow = true; status.lastContextReason = "webglcontextlost"; events.emit("contextlost"); },
        onContextRestored: function () {
          status.contextLostNow = false; status.contextRestored = (status.contextRestored || 0) + 1; status.lastContextReason = "webglcontextrestored";
          if (scene && typeof scene.onContextRestored === "function") scene.onContextRestored();
          events.emit("contextrestored");
        } });
      try { await renderer.init(); status.renderer = "pixi"; }
      catch (e) {
        status.lastError = String(e && e.message || e);
        try { if (win && win.__raxRuntimeErrors) win.__raxRuntimeErrors.push(status.lastError); } catch (err) { }
        try { renderer.destroy(); } catch (err) { } renderer = null;
      }
      if (disposed) {
        if (renderer) { try { renderer.destroy(); } catch (err) { } renderer = null; }
        return false;
      }
    }
    if (!renderer) {
      /* Fallback: the existing Canvas2D renderer, reused verbatim. */
      if (typeof opts.createCanvasRenderer === "function") {
        try { canvasFallback = opts.createCanvasRenderer(); } catch (e) { canvasFallback = null; }
      }
      status.renderer = canvasFallback ? "canvas2d" : "none";
    }
    if (!renderer && !canvasFallback) { state = "failed"; status.lastError = status.lastError || "no_renderer"; return false; }
    status.degraded = status.renderer === "canvas2d";
    resize = raxCreateResize({ window: win, element: root, onResize: function (size) {
      if (renderer) renderer.resize(size.width, size.height, size.dpr);
      if (scene && scene.resize) scene.resize(size);
    } });
    visibility = raxCreateVisibility(win, doc, function () { hidden = true; if (clock) clock.stop(); }, function () { hidden = false; if (!paused && clock) { clock.park(); clock.start(); } });
    hidden = !!doc && doc.visibilityState !== "visible";
    clock = makeClock();
    if (scene && scene.mount) scene.mount(renderer || canvasFallback);
    state = "ready";
    if (!paused && !hidden) clock.start();
    return true;
  }
  return {
    mount: mount,
    update: function (snapshot) { if (scene && scene.update) scene.update(snapshot); },
    resize: function (w, h, dpr) { if (renderer) renderer.resize(w, h, dpr); if (scene && scene.resize) scene.resize({ width: w, height: h, dpr: dpr }); },
    setTheme: function (next) { theme = next; if (scene && scene.setTheme) scene.setTheme(next); },
    setQuality: function (level) { quality.set(level, "user"); if (level === "off") this.pause(); else if (!paused) this.resume(); },
    setScene: function (next) { if (scene && scene.dispose) scene.dispose(); scene = next; if (state === "ready" && scene && scene.mount) scene.mount(renderer || canvasFallback); },
    setReducedMotion: function (v) { motion.setReduced(v); if (scene && scene.setReducedMotion) scene.setReducedMotion(v); },
    pause: function (reason) { paused = true; if (clock) clock.stop(); events.emit("pause", reason || "user"); },
    resume: function (reason) { paused = false; if (clock && !hidden && state === "ready") { clock.park(); clock.start(); } events.emit("resume", reason || "user"); },
    getStatus: function () { return { state: state, renderer: status.renderer, quality: quality.level, paused: paused, hidden: hidden, frames: status.frames, lastError: status.lastError || null,
      degraded: status.degraded, contextLost: status.contextLost, contextLostNow: status.contextLostNow === true,
        contextRestored: status.contextRestored || 0, lastContextReason: status.lastContextReason || null,
        activeTracks: motion.active, budget: quality.budget("particles", 0) }; },
    get events() { return events; },
    get motion() { return motion; },
    get quality() { return quality; },
    get renderer() { return renderer; },
    get app() { return renderer ? renderer.app : null; },
    get rendererKind() { return status.renderer; },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      if (clock) clock.dispose();
      if (resize) resize.dispose();
      if (visibility) visibility.dispose();
      if (scene && scene.dispose) scene.dispose();
      if (renderer) renderer.destroy();
      if (canvasFallback && canvasFallback.dispose) canvasFallback.dispose();
      motion.dispose(); events.dispose();
      state = "disposed";
    }
  };
}
