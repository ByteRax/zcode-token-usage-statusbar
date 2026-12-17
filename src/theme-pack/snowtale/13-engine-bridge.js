/* Thin bridge into the Theme FX package (fx@1.0.0) and the in-pack GPU scene (42-scene).
 * Zero raw colors, zero Pixi drawing code here; fails closed to Canvas2D. The renderer
 * dependencies arrive through the package loader (__raxRequire, bound in 90-entry); there
 * is no window.RaxThemeEngine / window.RaxPixi and no engine hot-swap listener — engine
 * updates are delivered as whole-instance replacement by the host. */
var ZU_THEME_ENGINE = { runtime: null, renderer: null, status: "unavailable", failures: 0, contextLostCooldownUntil: 0 };

function zuThemeCreatePixiRenderer(opts) {
  var win = opts.window, doc = opts.document;
  var pixi = PIXI, fx = FX;
  var res = opts.res || null;
  if (!fx || typeof fx.raxCreateThemeFxRuntime !== "function" || !pixi || !pixi.Application) return null;
  var runtime = null, scene = null, bindings = [], disposed = false, mounted = false, hostSnap = null;
  var lostTimer = null;   /* 2.1 A04-02：context 持续丢失的受控回退计时器（dispose 清理） */
  var firstFrameSent = false, counted = false;
  var quality = opts.quality === "eco" ? "low" : "high";
  var tiers = { off: {}, low: { particles: 80 }, medium: { particles: 250 }, high: { particles: 340 }, ultra: { particles: 800 } };
  function onFirstFrameOnce() {
    if (firstFrameSent) return;
    firstFrameSent = true;
    try { if (typeof opts.onFirstFrame === "function") opts.onFirstFrame(); } catch (e) { }
  }
  function unbind() {
    while (bindings.length) {
      var b = bindings.pop();
      try { b[0].removeEventListener(b[1], b[2]); } catch (e) { }
      if (res) res.add("listeners", -1);
    }
  }
  function fault(reason) {
    if (disposed) return;
    try { win.__raxDiag = { stage: "fault", reason: reason, at: Date.now(), previous: win.__raxDiag || null }; } catch (e) { }
    api.dispose();
    try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
  }
  var api = {
    kind: "pixi",
    get ready() { return mounted && !disposed; },
    get status() { return ZU_THEME_ENGINE.status; },
    get canvas() { return runtime && runtime.renderer ? runtime.renderer.canvas : null; },
    mount: async function (host) {
      if (disposed || mounted) return mounted;
      try {
        if (!opts.root || (typeof opts.isCurrent === "function" && opts.isCurrent() !== true)) return false;
        hostSnap = host;
        runtime = fx.raxCreateThemeFxRuntime({
          window: win, document: doc, root: opts.root, Pixi: pixi, quality: quality, tiers: tiers,
          onQualityChange: function (level) {
            /* R04: a quality downgrade must actually shrink the particle budget, not just flip a
             * string. Only the ceiling changes; the user's density/flakeSize/wind are untouched. */
            var tier = tiers[level] || tiers.high, base = tiers.high.particles || 340;
            if (opts.simulation && typeof opts.simulation.setQualityBudget === "function" && tier.particles) {
              try { opts.simulation.setQualityBudget(tier.particles); } catch (err) { }
            }
          },
          onFault: function (reason) { fault(reason); }
        });
        scene = raxCreateSnowTaleScene({ Pixi: pixi, document: doc, simulation: opts.simulation, host: host,
          onFirstFrame: onFirstFrameOnce, res: res });
        runtime.setScene(scene);
        /* 2.1 A02-03：初始化链超时——GPU init 挂起（驱动差异/上下文饥饿）不能让 Application/GPU
         * 永不释放、重复重挂叠加泄漏。15s 无果按失败处置（dispose→Canvas2D 回落）；迟到的 mount
         * 兑现被 disposed 守卫吸收。 */
        var ok = await Promise.race([
          runtime.mount(),
          new Promise(function (resolve) {
            if (typeof opts.window.setTimeout === "function") opts.window.setTimeout(function () { resolve("timeout"); }, 15000);
            else resolve(false);
          }),
        ]);
        if (ok === "timeout" || !ok || runtime.getStatus().renderer !== "pixi" || disposed || (typeof opts.isCurrent === "function" && opts.isCurrent() !== true)) {
          /* 2.1 A02-05：超时/失败/代际失效的接管失败与 throw 同口径计入 failures（诊断可见） */
          ZU_THEME_ENGINE.failures++;
          try { win.__raxDiag = { stage: ok === "timeout" ? "runtime-mount-timeout" : "runtime-mount-failed", ok: ok, status: runtime ? runtime.getStatus() : null, failures: ZU_THEME_ENGINE.failures }; } catch (err) { }
          api.dispose();
          return false;
        }
        /* 复审 C3：单纯 hidden 是「暂停」（保留场景/高度场/纹理），不是 host_changed（销毁）。
         * 真正离开（pagehide/导航/关闭）由 dispose 链处置。 */
        var onVis = function () {
          if (disposed) return;
          if (doc.visibilityState === "visible") { try { runtime.resume("visible"); } catch (e) { } }
          else { try { runtime.pause("hidden"); } catch (e) { } }
        };
        doc.addEventListener("visibilitychange", onVis); bindings.push([doc, "visibilitychange", onVis]);
        if (res) res.add("listeners", 1);
        /* 2.1 A04-02：GPU 上下文丢失的受控行为——丢失即暂停（语义同 hidden：保场景/高度场/纹理，
         * 不推进模拟不提交渲染，RAF 空转消除）；恢复即 resume（纹理/网格缓存已由渲染端整体重建）。
         * 持续 20s 无法恢复：按 onFault 受控回退 Canvas2D（pack revoke→重挂），回退后 60s 冷却内
         * 不再尝试 Pixi（防震荡；冷却到期自然恢复——有界，无永久锁，goal §32）。 */
        var bus = runtime.events && typeof runtime.events.on === "function" ? runtime.events : null;   // 守卫：测试替身的 runtime 可能没有事件总线
        var offContextLost = bus ? bus.on("contextlost", function () {
          if (disposed) return;
          try { runtime.pause("context_lost"); } catch (e) { }
          if (lostTimer === null && typeof opts.window.setTimeout === "function") {
            lostTimer = opts.window.setTimeout(function () {
              lostTimer = null;
              if (disposed) return;
              try { ZU_THEME_ENGINE.contextLostCooldownUntil = Date.now() + 60000; } catch (err) { }
              fault("context_lost_timeout");
            }, 20000);
          }
        }) : null;
        var offContextRestored = bus ? bus.on("contextrestored", function () {
          if (lostTimer !== null) { try { opts.window.clearTimeout(lostTimer); } catch (e) { } lostTimer = null; }
          if (disposed) return;
          try { runtime.resume("context_restored"); } catch (e) { }
        }) : null;
        if (typeof offContextLost === "function") opts.scope && opts.scope.defer && opts.scope.defer(offContextLost);
        if (typeof offContextRestored === "function") opts.scope && opts.scope.defer && opts.scope.defer(offContextRestored);
        if (opts.scope && typeof opts.scope.defer === "function") opts.scope.defer(api.dispose);
        ZU_THEME_ENGINE.runtime = runtime; ZU_THEME_ENGINE.status = "pixi";
        if (res) { res.add("canvases", 1); res.add("tickers", 1); counted = true; }
        try { win.__raxDiag = { stage: "mounted", renderer: "pixi", status: runtime.getStatus() }; } catch (err) { }
        mounted = true;
        /* Expose live scene stats for external verification (read-only). */
        try {
          Object.defineProperty(win, "__raxSceneStats", { configurable: true, get: function () {
            return scene && typeof scene.getStats === "function" ? scene.getStats() : null;
          } });
          Object.defineProperty(win, "__raxTree", { configurable: true, get: function () {
            return scene && typeof scene.getTree === "function" ? scene.getTree() : null;
          } });
          Object.defineProperty(win, "__raxGeometrySnapshot", { configurable: true, get: function () {
            return scene && typeof scene.getGeometry === "function" ? scene.getGeometry() : null;
          } });
          Object.defineProperty(win, "__raxGeometryInspector", { configurable: true, get: function () {
            return !!(scene && typeof scene.getGeometry === "function" && scene._inspectorOn === true);
          }, set: function (v) { if (scene && typeof scene.setInspector === "function") scene.setInspector(v === true); } });
        } catch (err) { }
        return true;
      } catch (e) {
        ZU_THEME_ENGINE.failures++;
        try { win.__raxDiag = { stage: "mount-failed", error: String(e && e.message || e), failures: ZU_THEME_ENGINE.failures }; } catch (err) { }
        api.dispose();
        return false;
      }
    },
    setAppearance: function (value) {
      if (scene && typeof scene.updateHost === "function" && hostSnap) {
        hostSnap.appearance = value === "light" ? "light" : "dark";
        scene.updateHost(hostSnap, null);
      }
      return true;
    },
    /* Hot geometry update without tearing down the Pixi application: the runtime calls this when
     * only host-derived fields changed (Popover/dialog protected zones, surface rects). Keeps the
     * same renderer, canvas and scene so snow is never reset by a transient host mutation. */
    updateHost: function (nextHost) {
      if (!nextHost || !scene || typeof scene.updateHost !== "function") return false;
      hostSnap = nextHost;
      scene.updateHost(nextHost, null);
      return true;
    },
    /* Temporarily hide the scene (modal cover) without destroying the Pixi application: the
     * canvas stays mounted and keeps its textures, so uncovering resumes with zero blink. */
    suspend: function () {
      if (!runtime) return false;
      try { runtime.pause("covered"); } catch (e) { }
      var c = runtime && runtime.renderer ? runtime.renderer.canvas : null;
      if (c) c.style.visibility = "hidden";
      return true;
    },
    resume: function () {
      if (!runtime) return false;
      var c = runtime && runtime.renderer ? runtime.renderer.canvas : null;
      if (c) c.style.visibility = "";
      try { runtime.resume("covered_cleared"); } catch (e) { }
      return true;
    },
    redraw: function () { if (runtime && runtime.renderer) runtime.renderer.render(); return true; },
    diagnostics: function () {
      var st = runtime ? runtime.getStatus() : { frames: 0 };
      var snap = opts.simulation && opts.simulation.snapshot ? opts.simulation.snapshot() : { flakes: [], balls: [], snowmen: [] };
      /* Real resource numbers, never placeholders: backingPixels from the live drawing buffer,
       * regions from the verified host snapshot this scene was last fed. */
      var canvas = runtime && runtime.renderer ? runtime.renderer.canvas : null;
      var regions = 0;
      if (hostSnap && Array.isArray(hostSnap.surfaces)) regions = hostSnap.surfaces.length;
      /* 复审 C2：runtime 的 contextLost 是「累计次数」（数字），不再误读成布尔。
       * contextLost=正在丢失或曾有丢失；contextLostCount/Restored 给精确计数。 */
      var lostNow = st.contextLostNow === true || st.contextLost === true;
      var lostCount = typeof st.contextLost === "number" ? st.contextLost : (st.contextLost === true ? 1 : 0);
      return { kind: "pixi", renderer: "pixi", frames: st.frames || 0, particles: snap.flakes.length,
        objects: snap.balls.length + snap.snowmen.length,
        backingPixels: canvas ? (canvas.width * canvas.height) : 0, regions: regions,
        contextLost: lostNow || lostCount > 0, contextLostNow: lostNow,
        contextLostCount: lostCount, contextRestoredCount: st.contextRestored || 0,
        lastContextReason: st.lastContextReason || null,
        status: ZU_THEME_ENGINE.status, failures: ZU_THEME_ENGINE.failures };
    },
    dispose: function () {
      if (disposed) return;
      disposed = true; mounted = false;
      if (lostTimer !== null) { try { opts.window.clearTimeout(lostTimer); } catch (e) { } lostTimer = null; }
      unbind();
      try { if (runtime) runtime.dispose(); } catch (e) { }
      /* Only the instance that still owns the shared slot may release it. A stale async mount
       * losing the takeover race must not delete a newer instance's diagnostic getters or
       * clobber the shared status (both are keyed to the module-level ZU_THEME_ENGINE). */
      var owns = runtime !== null ? ZU_THEME_ENGINE.runtime === runtime : ZU_THEME_ENGINE.runtime === null;
      if (owns) ZU_THEME_ENGINE.runtime = null;
      if (ZU_THEME_ENGINE.renderer === api) ZU_THEME_ENGINE.renderer = null;
      if (owns) {
        /* Release the read-only verification getters too, otherwise the disposed scene stays
         * reachable through the window closure until the next mount overwrites it. */
        ["__raxSceneStats", "__raxTree", "__raxGeometrySnapshot", "__raxGeometryInspector"].forEach(function (key) {
          try { delete win[key]; } catch (e) { }
        });
        ZU_THEME_ENGINE.status = "disposed";
      }
      if (res && counted) { res.add("canvases", -1); res.add("tickers", -1); counted = false; }
      runtime = null; scene = null;
    }
  };
  return api;
}

function zuThemeCreateEngineRenderer(opts) {
  if (opts.quality === "eco" || opts.preview === true) return null;
  /* 2.1 A04-02 防震荡：context_lost_timeout 受控回退后 60s 冷却内不再创建 Pixi 实例
   * （Canvas2D 服务；冷却到期自然恢复，无永久锁）。 */
  try {
    if (ZU_THEME_ENGINE.contextLostCooldownUntil && Date.now() < ZU_THEME_ENGINE.contextLostCooldownUntil) return null;
  } catch (e) { }
  try {
    var r = zuThemeCreatePixiRenderer(opts);
    if (!r) return null;
    ZU_THEME_ENGINE.renderer = r;
    return r;
  } catch (e) { return null; }
}
