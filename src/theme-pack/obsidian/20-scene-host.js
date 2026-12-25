/* Obsidian isolated-world bridge endpoint & lifecycle controller (spec §9.2, MIT).
 * Handles hello/mount/env/invalidate/promote/settings/suspend/resume/ui/statsView/dispose
 * plus window.__raxThemeDiag() for zero-leak diagnostics. */
function zuObsidianResCounter() {
  var counts = { tickers: 0, listeners: 0, textures: 0, canvases: 0, audioContexts: 0 };
  return {
    add: function (k, d) { if (Object.prototype.hasOwnProperty.call(counts, k)) counts[k] = Math.max(0, counts[k] + d); },
    all: function () { return Object.assign({}, counts); }
  };
}

function zuObsidianIsIgnoredPointerTarget(target, isPress) {
  if (!target || typeof target.closest !== "function") return false;
  if (target.closest('[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper],.zu-settings,.zu-theme-cfg')) return true;
  if (!isPress) return false;
  return !!target.closest('button,a,input,textarea,select,label,summary,pre,code,[contenteditable="true"],[data-composer-layout],.chat-composer-input-surface');
}

function zuObsidianCreateInstance(boot) {
  var instanceId = String(boot.instance), nonce = String(boot.nonce), post = boot.post;
  var version = String(boot.version);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("invalid boot version");
  var contract = zuObsidianSettingsContract();
  var res = zuObsidianResCounter();
  var STYLE_ID = "zu-obsidian-theme-style";
  var ATTR_PALETTE = "data-zu-obsidian-palette";

  var disposed = false, phase = "ready", firstFrameSent = false, unknownMessages = 0;
  var generation = 0, mode = null, trial = false, suspended = false;
  var settings = contract.defaults(), runtime = { quality: "adaptive" };
  var env = { busy: false, mobile: false, panelOpen: false, ai: null };
  var hostLayer = null, bgLayer = null, ui = null, uiSlot = null;
  var rimCtrl = null, horizonCtrl = null, rippleCtrl = null;
  var rafId = null, syncTimer = null, lastTs = 0, framesDrawn = 0;
  var activePalette = "obsidian", lastAppearance = "dark", lastIsHome = true, lastReduceMotion = false;
  var blurPaused = false, lastHorizonMs = 0, lastRippleMs = 0, lastAiPhase = "idle";
  var lastFrameEl = null, lastFrameRect = null, lastCompRect = null, observedComp = null, observedFrame = null, listenersBound = false;
  var ro = null, mo = null, wsMo = null, observedRoot = null, wsSyncTimer = null, submitKickTimer = null, pendingKickUntil = 0;

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function send(type, payload) {
    if (disposed || typeof post !== "function") return;
    var msg = { __raxTheme: nonce, dir: "pkg", instance: instanceId, type: type };
    if (payload) Object.keys(payload).forEach(function (k) { msg[k] = payload[k]; });
    try { post(msg); } catch (e) { }
  }
  function sendStatus(next, detail) {
    if (disposed || next === phase) return;
    phase = next;
    var payload = { phase: next };
    if (detail !== undefined) payload.detail = detail;
    send("status", payload);
  }
  function sendFault(code, detail) {
    if (disposed) return;
    phase = "degraded";
    var payload = { code: code };
    if (detail !== undefined) payload.detail = String(detail).slice(0, 200);
    send("fault", payload);
  }
  function recordStat(metric) {
    if (disposed || mode !== "live") return;
    var delta = {};
    delta[metric] = 1;
    send("stats", { delta: delta });
  }
  function byRef(ref, attr) {
    if (!ref) return null;
    if (typeof ref.setAttribute === "function") return ref;
    return /^[0-9a-f]{32}$/.test(String(ref)) ? document.querySelector("[" + attr + '="' + ref + '"]') : null;
  }

  function applyPaletteCss() {
    if (typeof document === "undefined" || !document.documentElement) return;
    var nextPalette = zuObsidianResolvePalette(settings, lastAppearance);
    if (nextPalette !== activePalette && framesDrawn > 0) recordStat("paletteSwitches");
    activePalette = nextPalette;
    document.documentElement.setAttribute(ATTR_PALETTE, activePalette);
    var css = zuObsidianBuildPaletteCss(activePalette, settings);
    zuObsidianEnsureStyle(document, STYLE_ID, css);
  }

  function clearPaletteCss() {
    if (typeof document === "undefined") return;
    zuObsidianRemoveStyle(document, STYLE_ID);
    if (document.documentElement && typeof document.documentElement.removeAttribute === "function") {
      document.documentElement.removeAttribute(ATTR_PALETTE);
    }
  }

  function ensureBgLayer(frame) {
    if (!frame || typeof frame.insertBefore !== "function") return null;
    if (bgLayer && lastFrameEl !== frame) {
      if (typeof bgLayer.remove === "function") bgLayer.remove();
      bgLayer = null;
    }
    if (!bgLayer) {
      bgLayer = document.createElement("div");
      bgLayer.className = "zu-obs-bg-layer";
      bgLayer.setAttribute("aria-hidden", "true");
      bgLayer.setAttribute("data-zu-obsidian-bg", "1");
      frame.insertBefore(bgLayer, frame.firstChild || null);
      lastFrameEl = frame;
    }
    return bgLayer;
  }

  function configureControllers(paused, softPaused) {
    var effAmbient = lastReduceMotion ? Math.min(0.45, settings.ambientIntensity) : settings.ambientIntensity;
    var frostYield = false;
    try { frostYield = !!(document.documentElement && typeof document.documentElement.getAttribute === "function" && document.documentElement.getAttribute("data-zu-frostrink-frozen") === "1"); } catch (e) { }
    if (horizonCtrl) {
      horizonCtrl.configure({
        paletteId: activePalette,
        accent: settings.accent,
        ambient: effAmbient,
        isHome: lastIsHome,
        enabled: settings.enableHorizon,
        paused: paused,
        softPaused: !!softPaused,
        frostTint: frostYield,
        ai: env.ai
      });
    }
    if (rippleCtrl) {
      rippleCtrl.configure({
        paletteId: activePalette,
        accent: settings.accent,
        ambient: effAmbient,
        isHome: lastIsHome,
        density: settings.rippleDensity,
        enabled: settings.enableRipple,
        paused: paused,
        softPaused: !!softPaused,
        frostTint: frostYield
      });
    }
    if (rimCtrl) {
      rimCtrl.configure({
        paletteId: activePalette,
        accent: settings.accent,
        ambient: effAmbient,
        enabled: settings.enableRim,
        paused: paused,
        yieldScale: frostYield ? 0.55 : 1.0
      });
    }
  }

  function measureCalmZones(frame, frameRect, compRect) {
    if (!lastIsHome || !frame || !frameRect || typeof frame.querySelectorAll !== "function") return [];
    var zones = [];
    var limitY = compRect ? compRect.y : frameRect.y + frameRect.height * 0.72;
    try {
      var nodes = frame.querySelectorAll("h1,h2,h3,p,span,div");
      for (var i = 0; i < nodes.length && zones.length < 2; i++) {
        var el = nodes[i];
        if (!el || el.children && el.children.length > 0) continue;
        var txt = el.textContent ? String(el.textContent).trim() : "";
        if (txt.length < 3 || txt.length > 48) continue;
        if (typeof el.closest === "function" && el.closest("button,[data-composer-layout],.zu-settings,.zu-theme-cfg")) continue;
        var cs = typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
        var fs = cs ? parseFloat(cs.fontSize) : 0;
        if (!Number.isFinite(fs) || fs < 20) continue;
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!r || r.width < 80 || r.width > 920 || r.height < 20 || r.height > 120) continue;
        if (r.bottom > limitY + 12 || r.top < frameRect.y) continue;
        zones.push({ x: r.left - frameRect.x - 28, y: r.top - frameRect.y - 14, w: r.width + 56, h: r.height + 28 });
      }
    } catch (e) { }
    return zones;
  }

  function syncScene(forceDraw) {
    if (disposed || typeof document === "undefined" || typeof window === "undefined") return false;
    var gate = zuThemeReadWorkspaceGate(document, window, env.mobile, env.busy);
    if (!gate.verified) return false;
    lastAppearance = gate.appearance || "dark";
    lastReduceMotion = gate.reduceMotion === true;
    lastIsHome = gate.viewKind === "home";
    var paused = suspended || gate.hidden || gate.covered;

    applyPaletteCss();

    var ws = zuObsidianFindWorkspaceFrame(document, window);
    var comp = zuObsidianFindComposer(document, window);
    lastCompRect = comp ? comp.rect : null;
    if (ws) {
      lastFrameRect = ws.rect;
      var layer = ensureBgLayer(ws.frame);
      if (layer) {
        if (!horizonCtrl) horizonCtrl = zuObsidianCreateHorizonGlow({ doc: document, win: window });
        if (!rippleCtrl) rippleCtrl = zuObsidianCreateRippleField({
          doc: document, win: window,
          onRipple: function () { recordStat("rippleCount"); }
        });
        horizonCtrl.mount(layer);
        rippleCtrl.mount(layer);
        horizonCtrl.resize(ws.rect.width, ws.rect.height);
        rippleCtrl.resize(ws.rect.width, ws.rect.height);
      }
    }
    if (!rimCtrl) {
      rimCtrl = zuObsidianCreateRimController({
        doc: document, win: window,
        onHover: function () { recordStat("rimHovers"); }
      });
    }
    configureControllers(paused, blurPaused);
    if (rippleCtrl && typeof rippleCtrl.setCalmZones === "function") {
      rippleCtrl.setCalmZones(ws ? measureCalmZones(ws.frame, ws.rect, lastCompRect) : []);
    }
    rimCtrl.syncGeometry(comp);
    if (ro && typeof ro.observe === "function") {
      try {
        if (ws && ws.frame !== observedFrame) {
          if (observedFrame && typeof ro.unobserve === "function") ro.unobserve(observedFrame);
          observedFrame = ws.frame;
          if (observedFrame) ro.observe(observedFrame);
        }
        var nextComp = comp ? comp.shell : null;
        if (nextComp !== observedComp) {
          if (observedComp && typeof ro.unobserve === "function") ro.unobserve(observedComp);
          observedComp = nextComp;
          if (observedComp) {
            ro.observe(observedComp);
            if (pendingKickUntil > nowMs()) triggerSubmitKick(observedComp);
          }
        }
      } catch (e) { }
    }
    if (ws && ws.root !== observedRoot && typeof window.MutationObserver === "function") {
      try {
        if (wsMo) wsMo.disconnect();
        observedRoot = ws.root;
        if (observedRoot) {
          wsMo = new window.MutationObserver(function () {
            if (disposed || wsSyncTimer !== null) return;
            var disconnected = (bgLayer && bgLayer.isConnected === false) ||
              (observedFrame && observedFrame.isConnected === false) ||
              (observedComp && observedComp.isConnected === false);
            if (!disconnected) return;
            wsSyncTimer = window.setTimeout(function () { wsSyncTimer = null; if (!disposed) syncScene(true); }, 180);
          });
          wsMo.observe(observedRoot, { childList: true, subtree: true });
        }
      } catch (e) { wsMo = null; }
    }

    var horizonOff = horizonCtrl && typeof horizonCtrl.isOffloaded === "function" && horizonCtrl.isOffloaded();
    var rippleOff = rippleCtrl && typeof rippleCtrl.isOffloaded === "function" && rippleCtrl.isOffloaded();
    var shouldLoop = !paused && !blurPaused && !lastReduceMotion && (
      (settings.enableHorizon && !horizonOff) ||
      (settings.enableRipple && !rippleOff) ||
      (rimCtrl && rimCtrl.needsFrame())
    );
    if (forceDraw || (!paused && !firstFrameSent)) {
      var drew = renderFrame(0.016, true);
      if (drew && !firstFrameSent) {
        firstFrameSent = true;
        send("firstFrame", { width: lastFrameRect ? lastFrameRect.width : 0, height: lastFrameRect ? lastFrameRect.height : 0 });
        sendStatus("ready");
      }
    }
    if (shouldLoop) startLoop();
    else stopLoop();
    return true;
  }

  function renderFrame(dt, force) {
    if (disposed) return false;
    var ok = false;
    var t = nowMs();
    var aiPhase = env && env.ai ? env.ai.phase : "idle";
    var horizonInterval = (aiPhase === "generating" || aiPhase === "tool") ? 42 : 33;
    var horizonOffloaded = horizonCtrl && typeof horizonCtrl.isOffloaded === "function" && horizonCtrl.isOffloaded();
    if (horizonCtrl && settings.enableHorizon && !horizonOffloaded && (force || t - lastHorizonMs >= horizonInterval)) {
      var hDt = force || lastHorizonMs <= 0 ? dt : Math.min(0.08, Math.max(0.004, (t - lastHorizonMs) / 1000));
      lastHorizonMs = t;
      ok = horizonCtrl.draw(hDt) || ok;
    }
    var rippleOffloaded = rippleCtrl && typeof rippleCtrl.isOffloaded === "function" && rippleCtrl.isOffloaded();
    if (rippleCtrl && settings.enableRipple && !rippleOffloaded) {
      var rippleBusy = typeof rippleCtrl.isBusy === "function" && rippleCtrl.isBusy();
      var rippleInterval = rippleBusy ? 0 : (lastIsHome ? 32 : 66);
      if (force || t - lastRippleMs >= rippleInterval) {
        var rDt = force || lastRippleMs <= 0 ? dt : Math.min(0.08, Math.max(0.004, (t - lastRippleMs) / 1000));
        lastRippleMs = t;
        ok = rippleCtrl.draw(rDt) || ok;
      }
    }
    if (rimCtrl && settings.enableRim) {
      if (typeof rimCtrl.checkBoundsChanged === "function" && rimCtrl.checkBoundsChanged()) {
        var nextComp = zuObsidianFindComposer(document, window);
        if (nextComp) { lastCompRect = nextComp.rect; rimCtrl.syncGeometry(nextComp); }
      }
      ok = rimCtrl.draw(dt, force) || ok;
    }
    if (settings.enablePalette && !ok) ok = true;
    if (ok) framesDrawn++;
    return ok;
  }

  function stopLoop() {
    if (rafId !== null) {
      try { window.cancelAnimationFrame(rafId); } catch (e) { }
      rafId = null;
      res.add("tickers", -1);
    }
  }

  function startLoop() {
    if (disposed || rafId !== null || suspended || blurPaused || lastReduceMotion) return;
    if (typeof window.requestAnimationFrame !== "function") return;
    lastTs = nowMs();
    res.add("tickers", 1);
    function tick(ts) {
      if (disposed || suspended || blurPaused) { stopLoop(); return; }
      var dt = Math.min(0.08, Math.max(0.004, ((ts || nowMs()) - lastTs) / 1000));
      lastTs = ts || nowMs();
      renderFrame(dt, false);
      var horizonNeedsMainLoop = settings.enableHorizon && !(horizonCtrl && typeof horizonCtrl.isOffloaded === "function" && horizonCtrl.isOffloaded());
      var rippleNeedsMainLoop = settings.enableRipple && !(rippleCtrl && typeof rippleCtrl.isOffloaded === "function" && rippleCtrl.isOffloaded());
      var keepGoing = horizonNeedsMainLoop || rippleNeedsMainLoop || (rimCtrl && rimCtrl.needsFrame());
      if (keepGoing) rafId = window.requestAnimationFrame(tick);
      else stopLoop();
    }
    rafId = window.requestAnimationFrame(tick);
  }

  function onPointerMove(e) {
    if (disposed || suspended || !e) return;
    if (rimCtrl && settings.enableRim) {
      var active = rimCtrl.updatePointer(e.clientX, e.clientY);
      if (active && !lastReduceMotion) startLoop();
    }
    if (lastFrameRect && !zuObsidianIsIgnoredPointerTarget(e.target, false)) {
      var lx = e.clientX - lastFrameRect.x;
      var ly = e.clientY - lastFrameRect.y;
      var nx = lastFrameRect.width > 0 ? lx / lastFrameRect.width : 0.5;
      var ny = lastFrameRect.height > 0 ? ly / lastFrameRect.height : 0.92;
      if (horizonCtrl && settings.enableHorizon && typeof horizonCtrl.setPointer === "function") {
        horizonCtrl.setPointer(nx, ny, true);
      }
      if (rippleCtrl && settings.enableRipple && typeof rippleCtrl.setPointer === "function") {
        rippleCtrl.setPointer(nx, ny, true);
      }
      if (rippleCtrl && settings.enableRipple && rippleCtrl.disturbMove(lx, ly, nowMs()) && !lastReduceMotion) {
        startLoop();
      }
    }
  }

  function pulseHorizon(nx, strength) {
    if (settings.enableHorizon && settings.enableHorizonPulse !== false && horizonCtrl && typeof horizonCtrl.triggerPulse === "function") {
      horizonCtrl.triggerPulse(nx, strength);
    }
  }

  function triggerSubmitKick(compEl) {
    if (disposed || lastReduceMotion) return;
    var el = compEl || observedComp;
    if (!el || typeof el.setAttribute !== "function") return;
    try { el.removeAttribute("data-zu-obs-submit-kick"); } catch (e) { }
    try { void el.offsetWidth; } catch (e) { }
    try { el.setAttribute("data-zu-obs-submit-kick", "1"); } catch (e) { }
    if (submitKickTimer !== null) { try { window.clearTimeout(submitKickTimer); } catch (e) { } submitKickTimer = null; }
    submitKickTimer = window.setTimeout(function () {
      submitKickTimer = null;
      try { if (el && typeof el.removeAttribute === "function") el.removeAttribute("data-zu-obs-submit-kick"); } catch (e) { }
    }, 440);
  }

  function emitLiftoffBurst(compEl) {
    pendingKickUntil = nowMs() + 420;
    triggerSubmitKick(compEl);
    if (rimCtrl && settings.enableRim && typeof rimCtrl.triggerSubmitFlash === "function") {
      rimCtrl.triggerSubmitFlash();
    }
    if (horizonCtrl && settings.enableHorizon && typeof horizonCtrl.setSemanticState === "function") {
      horizonCtrl.setSemanticState("running");
    }
    if (!rippleCtrl || !settings.enableRipple || !lastFrameRect || typeof rippleCtrl.triggerLiftoffBurst !== "function") {
      if (!lastReduceMotion) startLoop();
      return;
    }
    var cx = lastCompRect ? (lastCompRect.x + lastCompRect.width * 0.5 - lastFrameRect.x) / Math.max(1, lastFrameRect.width) : 0.5;
    var cy = lastCompRect ? (lastCompRect.y + lastCompRect.height * 0.45 - lastFrameRect.y) / Math.max(1, lastFrameRect.height) : 0.68;
    rippleCtrl.triggerLiftoffBurst(cx, cy);
    pulseHorizon(cx, 1.35);
    if (!lastReduceMotion) startLoop();
  }

  function onPointerDown(e) {
    if (disposed || suspended || !e) return;
    var t = e.target;
    if (t && typeof t.closest === "function") {
      var sendBtn = t.closest('[data-testid="v4-composer-send"]');
      if (sendBtn && !sendBtn.disabled) {
        emitLiftoffBurst(sendBtn.closest("[data-composer-layout]"));
        return;
      }
    }
    if (rippleCtrl && settings.enableRipple && lastFrameRect && !zuObsidianIsIgnoredPointerTarget(t, true)) {
      var lx = e.clientX - lastFrameRect.x;
      var ly = e.clientY - lastFrameRect.y;
      rippleCtrl.disturb(lx, ly, 1.0, true);
      pulseHorizon(lastFrameRect.width > 0 ? lx / lastFrameRect.width : 0.5, 0.82);
      if (!lastReduceMotion) startLoop();
    }
  }

  function onKeyDown(e) {
    if (disposed || suspended || !e || e.isComposing || e.keyCode === 229) return;
    var compEl = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-composer-layout]") : null;
    if (!compEl) return;
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (typeof document !== "undefined" && typeof document.querySelector === "function" &&
          document.querySelector('[data-radix-popper-content-wrapper] [role="listbox"],[data-radix-popper-content-wrapper] [role="menu"]')) {
        return;
      }
      var sendEl = typeof compEl.querySelector === "function" ? compEl.querySelector('[data-testid="v4-composer-send"]') : null;
      if (sendEl && sendEl.disabled) return;
      emitLiftoffBurst(compEl);
      return;
    }
    if (settings.enableTypingRipple !== false && settings.enableRipple && !e.metaKey && !e.ctrlKey && !e.altKey) {
      var k = String(e.key || "");
      if (k.length === 1 || k === "Backspace") {
        if (rippleCtrl && typeof rippleCtrl.triggerKeyRipple === "function" && lastFrameRect) {
          var baseL = lastCompRect ? (lastCompRect.x - lastFrameRect.x) / Math.max(1, lastFrameRect.width) : 0.25;
          var spanW = lastCompRect ? lastCompRect.width / Math.max(1, lastFrameRect.width) : 0.5;
          var nx = baseL + spanW * (0.12 + Math.random() * 0.76);
          var ny = lastCompRect ? (lastCompRect.y + lastCompRect.height * 0.85 - lastFrameRect.y) / Math.max(1, lastFrameRect.height) : 0.86;
          rippleCtrl.triggerKeyRipple(nx, ny, nowMs());
        }
      }
    }
  }

  function onPointerLeave() {
    if (rimCtrl) rimCtrl.clearPointer();
    if (horizonCtrl && typeof horizonCtrl.setPointer === "function") horizonCtrl.setPointer(0.5, 0.92, false);
    if (rippleCtrl && typeof rippleCtrl.setPointer === "function") rippleCtrl.setPointer(0.5, 0.92, false);
  }

  function onVisibilityChange() {
    if (disposed) return;
    syncScene(false);
  }

  function onWindowBlur() {
    if (disposed) return;
    blurPaused = true;
    stopLoop();
    if (rimCtrl) rimCtrl.clearPointer();
    if (horizonCtrl) horizonCtrl.configure({ softPaused: true });
    if (rippleCtrl) rippleCtrl.configure({ softPaused: true });
  }

  function onWindowFocus() {
    if (disposed) return;
    blurPaused = false;
    if (horizonCtrl && typeof horizonCtrl.setSemanticState === "function") horizonCtrl.setSemanticState("focus-fade");
    syncScene(true);
  }

  function onResize() {
    if (disposed) return;
    syncScene(true);
  }

  function bindListeners() {
    if (listenersBound || typeof document === "undefined" || typeof window === "undefined") return;
    listenersBound = true;
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });
    document.addEventListener("keydown", onKeyDown, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    res.add("listeners", 8);
    if (typeof window.ResizeObserver === "function") {
      try {
        ro = new window.ResizeObserver(function () { if (!disposed) syncScene(true); });
        if (document.documentElement) ro.observe(document.documentElement);
      } catch (e) { ro = null; }
    }
    if (typeof window.MutationObserver === "function" && document.documentElement) {
      try {
        mo = new window.MutationObserver(function () {
          if (disposed || syncTimer !== null) return;
          syncTimer = window.setTimeout(function () { syncTimer = null; if (!disposed) syncScene(false); }, 180);
        });
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-zu-frostrink-frozen"] });
      } catch (e) { mo = null; }
    }
  }

  function unbindListeners() {
    if (!listenersBound) return;
    listenersBound = false;
    try { document.removeEventListener("pointermove", onPointerMove); } catch (e) { }
    try { document.removeEventListener("pointerdown", onPointerDown, true); } catch (e) { }
    try { document.removeEventListener("pointerleave", onPointerLeave); } catch (e) { }
    try { document.removeEventListener("keydown", onKeyDown, true); } catch (e) { }
    try { document.removeEventListener("visibilitychange", onVisibilityChange); } catch (e) { }
    try { window.removeEventListener("resize", onResize); } catch (e) { }
    try { window.removeEventListener("blur", onWindowBlur); } catch (e) { }
    try { window.removeEventListener("focus", onWindowFocus); } catch (e) { }
    res.add("listeners", -8);
    if (ro) { try { ro.disconnect(); } catch (e) { } ro = null; }
    observedComp = null; observedFrame = null;
    if (mo) { try { mo.disconnect(); } catch (e) { } mo = null; }
    if (wsMo) { try { wsMo.disconnect(); } catch (e) { } wsMo = null; }
    observedRoot = null;
    if (syncTimer !== null) { try { window.clearTimeout(syncTimer); } catch (e) { } syncTimer = null; }
    if (wsSyncTimer !== null) { try { window.clearTimeout(wsSyncTimer); } catch (e) { } wsSyncTimer = null; }
    if (submitKickTimer !== null) { try { window.clearTimeout(submitKickTimer); } catch (e) { } submitKickTimer = null; }
  }

  function diag() {
    return {
      id: "obsidian",
      instance: instanceId,
      version: version,
      mode: mode,
      trial: trial,
      phase: phase,
      disposed: disposed,
      suspended: suspended,
      blurPaused: blurPaused,
      palette: activePalette,
      appearance: lastAppearance,
      isHome: lastIsHome,
      frames: framesDrawn,
      horizon: horizonCtrl ? horizonCtrl.info() : null,
      ripple: rippleCtrl ? rippleCtrl.info() : null,
      rim: rimCtrl ? rimCtrl.info() : null,
      resources: res.all(),
      unknownMessages: unknownMessages
    };
  }

  function publishDiag() {
    try {
      if (typeof window !== "undefined") {
        diag.__zuInstance = instanceId;
        window.__raxThemeDiags = window.__raxThemeDiags && typeof window.__raxThemeDiags === "object" ? window.__raxThemeDiags : {};
        window.__raxThemeDiags.obsidian = diag;
        window.__raxThemeDiag = diag;
      }
    } catch (e) { }
  }

  function mount(msg) {
    if (disposed) return;
    generation = Number(msg.generation) || generation;
    mode = msg.mode === "trial" ? "trial" : "live";
    trial = mode === "trial";
    if (msg.settings && contract.validateSettings(msg.settings)) settings = JSON.parse(JSON.stringify(msg.settings));
    if (msg.runtime) runtime = Object.assign({ quality: "adaptive" }, msg.runtime);
    if (msg.env) env = Object.assign(env, msg.env);
    hostLayer = byRef(msg.layer, "data-zu-theme-instance") || byRef(msg.host, "data-zu-theme-host");
    if (hostLayer && typeof hostLayer.setAttribute === "function") hostLayer.setAttribute("data-zu-theme-obsidian", "1");
    publishDiag();
    bindListeners();
    if (!syncScene(true)) {
      /* Retry once if DOM shell settles shortly after mount */
      sendStatus("ready");
      if (!firstFrameSent) {
        firstFrameSent = true;
        applyPaletteCss();
        send("firstFrame", { width: 0, height: 0 });
      }
    }
  }

  function applySettings(nextSettings, nextRuntime, skipRefresh) {
    if (nextSettings && contract.validateSettings(nextSettings)) {
      settings = JSON.parse(JSON.stringify(nextSettings));
    }
    if (nextRuntime) runtime = Object.assign({ quality: "adaptive" }, nextRuntime);
    syncScene(true);
    if (ui && !skipRefresh) ui.refresh({ settings: settings, runtime: runtime });
  }

  function openUi(msg) {
    var slot = byRef(msg.slot, "data-zu-theme-slot");
    if (!slot) return;
    if (ui && uiSlot !== slot) { try { ui.close(); } catch (e) { } ui = null; }
    uiSlot = slot;
    if (!ui && typeof zuObsidianCreateSettingsUi === "function") {
      ui = zuObsidianCreateSettingsUi({
        slot: slot,
        post: function (type, payload) { send(type, payload); },
        contract: contract,
        L: L || function (zh) { return zh; },
        status: function () { return diag(); },
        onPreview: function (nextSettings, nextRuntime) { applySettings(nextSettings, nextRuntime, true); }
      });
    }
    if (ui) ui.open({ settings: settings, runtime: runtime, stats: msg.stats || null });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopLoop();
    unbindListeners();
    if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (rimCtrl) { try { rimCtrl.dispose(); } catch (e) { } rimCtrl = null; }
    if (horizonCtrl) { try { horizonCtrl.dispose(); } catch (e) { } horizonCtrl = null; }
    if (rippleCtrl) { try { rippleCtrl.dispose(); } catch (e) { } rippleCtrl = null; }
    if (bgLayer && typeof bgLayer.remove === "function") bgLayer.remove();
    bgLayer = null;
    lastFrameEl = null;
    clearPaletteCss();
    if (hostLayer && typeof hostLayer.setAttribute === "function") {
      hostLayer.setAttribute("data-zu-theme-released", "1");
    }
    hostLayer = null;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      try { window.removeEventListener("message", onMessage); res.add("listeners", -1); } catch (e) { }
    }
    try {
      if (typeof window !== "undefined") {
        if (window.__raxThemeDiags && window.__raxThemeDiags.obsidian === diag) delete window.__raxThemeDiags.obsidian;
        if (window.__raxThemeDiag === diag) delete window.__raxThemeDiag;
      }
    } catch (e) { }
  }

  function onMessage(ev) {
    if (!ev || typeof ev !== "object") return;
    receive(ev.data);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    try { window.addEventListener("message", onMessage); res.add("listeners", 1); } catch (e) { }
  }

  function receive(msg) {
    if (disposed || !msg || typeof msg !== "object" || msg.__raxTheme !== nonce || msg.dir !== "host") return;
    if (msg.instance !== instanceId) return;
    switch (msg.type) {
      case "hello":
        send("ready", { hostApi: 1, version: version, themeId: "obsidian" });
        break;
      case "mount":
        mount(msg);
        break;
      case "env":
        if (msg.env) {
          var prevPhase = lastAiPhase;
          env = Object.assign(env, msg.env);
          var nextPhase = env.ai && env.ai.phase ? env.ai.phase : "idle";
          lastAiPhase = nextPhase;
          if ((prevPhase === "generating" || prevPhase === "tool") && nextPhase === "idle") {
            if (rippleCtrl && settings.enableRipple && typeof rippleCtrl.triggerTideSwell === "function") rippleCtrl.triggerTideSwell();
            if (horizonCtrl && typeof horizonCtrl.setSemanticState === "function") horizonCtrl.setSemanticState("long-task-complete");
            pulseHorizon(0.5, 0.95);
          }
        }
        syncScene(false);
        break;
      case "invalidate":
        syncScene(true);
        break;
      case "promote":
        mode = "live";
        trial = false;
        sendStatus("ready", "promoted");
        break;
      case "settings":
        applySettings(msg.settings, msg.runtime);
        break;
      case "suspend":
        suspended = true;
        stopLoop();
        configureControllers(true);
        break;
      case "resume":
        suspended = false;
        syncScene(true);
        break;
      case "ui":
        if (msg.open === false) {
          if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
        } else {
          openUi(msg);
        }
        break;
      case "statsView":
        if (ui && typeof ui.setStats === "function") ui.setStats(msg.stats || null);
        break;
      case "dispose":
        dispose();
        break;
      default:
        unknownMessages++;
        break;
    }
  }

  return {
    handle: receive,
    receive: receive,
    dispose: dispose,
    status: diag
  };
}
