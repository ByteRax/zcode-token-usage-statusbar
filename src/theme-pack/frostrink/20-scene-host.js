/* FrostRink bridge endpoint, idle state machine & lifecycle (spec §9.2).
 * Implements the full isolated-world protocol: hello/mount/env/invalidate/promote/
 * settings/suspend/resume/ui/statsView/dispose, plus window.__raxThemeDiag() for
 * zero-leak verification. Instant thaw on pointerdown/focusin/keydown/input,
 * zero CPU/GPU rAF loop while thawed, and first-frame-before-cover (#30) +
 * data-zu-theme-released (#33) compliance. */
function zuFrostRinkResCounter() {
  var counts = { tickers: 0, listeners: 0, textures: 0, canvases: 0, audioContexts: 0 };
  return {
    add: function (k, d) { if (Object.prototype.hasOwnProperty.call(counts, k)) counts[k] = Math.max(0, counts[k] + d); },
    all: function () { return Object.assign({}, counts); }
  };
}

function zuFrostRinkCreateInstance(boot) {
  var instanceId = String(boot.instance), nonce = String(boot.nonce), post = boot.post;
  var version = String(boot.version);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("invalid boot version");
  var contract = zuFrostRinkSettingsContract();
  var res = zuFrostRinkResCounter();
  var disposed = false, phase = "ready", firstFrameSent = false, unknownMessages = 0;
  var generation = 0, mode = null, trial = false, suspended = false;
  var settings = contract.defaults(), runtime = { quality: "adaptive" };
  var env = { busy: false, mobile: false, panelOpen: false };
  var hostLayer = null, frostLayer = null, ui = null;
  var activeSceneKey = "hockey", sceneEngine = null;
  var rafId = null, idleTimer = null, pollTimer = null, lastTs = 0, framesDrawn = 0;
  var frozen = false, lastActivityAt = 0, lastReason = null, lastAppearance = "dark", lastReduceMotion = false;
  var boundDock = null, ro = null, mo = null;

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function send(type, payload) {
    if (disposed || typeof post !== "function") return;
    var message = { __raxTheme: nonce, dir: "pkg", instance: instanceId, type: type };
    if (payload) Object.keys(payload).forEach(function (key) { message[key] = payload[key]; });
    try { post(message); } catch (e) { }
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
    var delta = {}; delta[metric] = 1;
    send("stats", { delta: delta });
  }
  function byRef(ref, attr) {
    if (!ref) return null;
    if (typeof ref.setAttribute === "function") return ref;
    return /^[0-9a-f]{32}$/.test(String(ref)) ? document.querySelector("[" + attr + '="' + ref + '"]') : null;
  }

  function pickSceneKey() {
    if (settings.scene === "hockey" || settings.scene === "kite") return settings.scene;
    return Math.random() < 0.5 ? "hockey" : "kite";
  }

  function ensureSceneEngine(w, h) {
    var want = settings.scene === "random" ? activeSceneKey : settings.scene;
    if (want !== "hockey" && want !== "kite") want = "hockey";
    var scale = settings.pixelScale === 1 ? 1 : 2;
    var pw = Math.max(96, Math.round(w / scale)), ph = Math.max(36, Math.round(h / scale));
    if (!sceneEngine || activeSceneKey !== want) {
      activeSceneKey = want;
      sceneEngine = want === "kite"
        ? zuFrostRinkCreateKiteScene()
        : zuFrostRinkCreateHockeyScene({ onGoal: function () { recordStat("goalsScored"); } });
      sceneEngine.setup(pw, ph);
    }
    if (frostLayer && frostLayer.canvas) {
      if (frostLayer.canvas.width !== pw || frostLayer.canvas.height !== ph) {
        frostLayer.canvas.width = pw;
        frostLayer.canvas.height = ph;
        sceneEngine.setup(pw, ph);
      }
    }
  }

  function stopLoop() {
    if (rafId !== null) {
      try { window.cancelAnimationFrame(rafId); } catch (e) { }
      rafId = null;
      res.add("tickers", -1);
    }
  }

  function clearIdleTimer() {
    if (idleTimer !== null) {
      try { window.clearTimeout(idleTimer); } catch (e) { }
      idleTimer = null;
    }
  }

  function drawOneFrame(dt) {
    if (!frostLayer || !sceneEngine) return false;
    var ctx = null;
    try { ctx = frostLayer.canvas.getContext("2d"); } catch (e) { }
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;
    if (dt > 0 && !lastReduceMotion) sceneEngine.step(dt);
    sceneEngine.render(ctx, lastAppearance === "dark");
    framesDrawn++;
    return true;
  }

  function startLoop() {
    if (disposed || rafId !== null || !frozen || lastReduceMotion) return;
    lastTs = nowMs();
    res.add("tickers", 1);
    var fpsInterval = runtime.quality === "eco" ? 50 : runtime.quality === "balanced" ? 33 : 16;
    function tick(ts) {
      if (disposed || !frozen) { stopLoop(); return; }
      rafId = window.requestAnimationFrame(tick);
      var elapsed = ts - lastTs;
      if (elapsed < fpsInterval) return;
      lastTs = ts;
      drawOneFrame(elapsed / 1000);
    }
    rafId = window.requestAnimationFrame(tick);
  }

  function thaw(reason) {
    lastActivityAt = nowMs();
    if (frozen) {
      frozen = false;
      if (frostLayer) frostLayer.setFrozen(false);
      stopLoop();
      if (reason === "input") recordStat("thawCount");
    }
    scheduleIdleCheck();
  }

  function onUserActivity() {
    if (disposed) return;
    thaw("input");
  }

  function unbindDock() {
    if (!boundDock) return;
    var events = ["pointerdown", "focusin", "keydown", "input"];
    for (var i = 0; i < events.length; i++) {
      try { boundDock.removeEventListener(events[i], onUserActivity, true); res.add("listeners", -1); } catch (e) { }
    }
    boundDock = null;
  }

  function bindDock(dock) {
    if (boundDock === dock) return;
    unbindDock();
    if (!dock || typeof dock.addEventListener !== "function") return;
    boundDock = dock;
    var events = ["pointerdown", "focusin", "keydown", "input"];
    for (var i = 0; i < events.length; i++) {
      try { dock.addEventListener(events[i], onUserActivity, { capture: true, passive: true }); res.add("listeners", 1); } catch (e) { }
    }
  }

  function emitFirstFrame() {
    if (firstFrameSent || disposed) return;
    firstFrameSent = true;
    if (phase === "mounting") sendStatus("running");
    send("firstFrame", { t: nowMs() });
  }

  function syncScene(forceFrame) {
    if (disposed || !hostLayer || !frostLayer) return;
    if (hostLayer.hasAttribute && hostLayer.hasAttribute("data-zu-theme-released")) { stopLoop(); return; }
    var gate = zuThemeReadWorkspaceGate(document, window, env.mobile === true, env.busy);
    var ignoreCover = !firstFrameSent || trial;
    if (gate.verified && ignoreCover) { gate.covered = false; gate.modal = false; }

    if (!gate.verified) { lastReason = "unverified_view"; thaw("gate"); return; }
    if (gate.external === "possible_conflict" || gate.external === "unknown") { lastReason = "external_owner"; thaw("gate"); return; }
    lastAppearance = gate.appearance;
    lastReduceMotion = gate.reduceMotion === true;

    var comp = zuFrostRinkFindComposer(document, window);
    if (!comp) { lastReason = "no_surface"; thaw("gate"); return; }
    bindDock(comp.dock);

    /* Ensure layer stays attached unless Core explicitly released it (#33) */
    if (!hostLayer.isConnected && !hostLayer.hasAttribute("data-zu-theme-released") && comp.root && comp.root.parentElement) {
      try { comp.root.parentElement.appendChild(hostLayer); } catch (e) { }
    }

    var geom = frostLayer.update(comp.rect, comp.radii, settings, lastAppearance, lastReduceMotion);
    ensureSceneEngine(geom.width, geom.height);

    /* Trial or pre-firstFrame: render one hidden frame immediately so 8s trial always passes (#30) */
    if (!firstFrameSent || forceFrame) {
      drawOneFrame(0.016);
      emitFirstFrame();
      if (trial) { frostLayer.setFrozen(true); return; }
    }

    if (suspended || gate.covered || gate.modal) {
      lastReason = suspended ? "lease_busy" : "covered";
      thaw("covered");
      return;
    }
    if (env.busy) { lastReason = "busy"; thaw("busy"); return; }
    if (settings.onlyWhenEmpty && !zuFrostRinkIsComposerEmpty(comp.dock)) {
      lastReason = "non_empty";
      thaw("non_empty");
      return;
    }

    var idleMs = Math.max(1, Number(settings.idleSeconds) || 30) * 1000;
    var elapsed = nowMs() - lastActivityAt;
    if (elapsed >= idleMs) {
      lastReason = null;
      if (!frozen) {
        if (settings.scene === "random") activeSceneKey = pickSceneKey();
        ensureSceneEngine(geom.width, geom.height);
        frozen = true;
        frostLayer.setFrozen(true);
        drawOneFrame(0);
        recordStat("freezeCount");
        startLoop();
      }
    } else {
      lastReason = "waiting_idle";
      scheduleIdleCheck(idleMs - elapsed);
    }
  }

  function scheduleIdleCheck(delayMs) {
    clearIdleTimer();
    if (disposed || frozen || trial || suspended) return;
    var wait = delayMs !== undefined ? Math.max(50, Math.round(delayMs)) : (Math.max(1, Number(settings.idleSeconds) || 30) * 1000);
    idleTimer = window.setTimeout(function () {
      idleTimer = null;
      syncScene(false);
    }, wait);
  }

  function startObservers() {
    if (typeof window.ResizeObserver === "function" && !ro) {
      try {
        ro = new window.ResizeObserver(function () { syncScene(false); });
        if (document.documentElement) ro.observe(document.documentElement);
        res.add("listeners", 1);
      } catch (e) { ro = null; }
    }
    if (typeof window.MutationObserver === "function" && !mo) {
      try {
        mo = new window.MutationObserver(function () { syncScene(false); });
        if (document.documentElement) mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
        res.add("listeners", 1);
      } catch (e) { mo = null; }
    }
    if (pollTimer === null) {
      pollTimer = window.setInterval(function () { if (!disposed) syncScene(false); }, 1000);
      res.add("tickers", 1);
    }
  }

  function stopObservers() {
    if (ro) { try { ro.disconnect(); } catch (e) { } ro = null; res.add("listeners", -1); }
    if (mo) { try { mo.disconnect(); } catch (e) { } mo = null; res.add("listeners", -1); }
    if (pollTimer !== null) { try { window.clearInterval(pollTimer); } catch (e) { } pollTimer = null; res.add("tickers", -1); }
  }

  function statusInfo() {
    return {
      requested: "frostrink",
      effective: frozen,
      status: disposed ? "disposed" : (frozen ? "ready" : "idle"),
      reason: lastReason,
      appearance: lastAppearance,
      reduceMotion: lastReduceMotion,
      external: typeof zuThemeExternalState === "function" ? zuThemeExternalState(document, window) : "none",
      scene: activeSceneKey,
      generation: generation,
      frames: framesDrawn,
      actors: sceneEngine ? sceneEngine.actorCount() : 0
    };
  }

  function onMount(msg) {
    if (frostLayer) return true;
    var layer = byRef(msg.layer, "data-zu-theme-instance");
    mode = msg.mode;
    if (mode !== "live" && mode !== "trial" && mode !== "ui") { sendFault("init_failed", "invalid mount mode"); return true; }
    trial = mode === "trial";
    if (!contract.validateSettings(msg.settings) || !msg.runtime ||
        ["adaptive", "balanced", "eco"].indexOf(msg.runtime.quality) < 0 || !Number.isSafeInteger(msg.generation)) {
      sendFault("init_failed", "invalid mount payload");
      return true;
    }
    settings = JSON.parse(JSON.stringify(msg.settings));
    runtime = { quality: msg.runtime.quality };
    if (msg.env && typeof msg.env === "object") {
      env.busy = !!msg.env.busy;
      env.mobile = !!msg.env.mobile;
      env.panelOpen = !!msg.env.panelOpen;
    }
    generation = msg.generation;
    hostLayer = layer;
    if (!hostLayer) { sendFault("init_failed", "missing layer"); return true; }
    hostLayer.setAttribute("data-zu-theme-layer", String(generation));
    sendStatus("mounting");
    frostLayer = zuFrostRinkCreateLayer({ document: document, window: window, layer: hostLayer, res: res });
    activeSceneKey = pickSceneKey();
    lastActivityAt = nowMs();
    startObservers();
    syncScene(true);
    return true;
  }

  function onUi(msg) {
    if (msg.open === false) {
      if (ui) { try { ui.close(); } catch (e) { } ui = null; }
      return true;
    }
    var slot = byRef(msg.slot, "data-zu-theme-slot");
    if (!slot) return true;
    if (!ui) {
      ui = zuFrostRinkCreateSettingsUi({
        slot: slot, post: send, contract: contract, L: L,
        statsClear: function () { send("statsClear", {}); },
        status: statusInfo
      });
    }
    ui.open({ settings: msg.settings, runtime: msg.runtime, stats: msg.stats });
    return true;
  }

  function handle(data) {
    if (disposed || !data || typeof data !== "object" || Array.isArray(data)) return false;
    if (data.__raxTheme !== nonce || data.dir !== "host" || data.instance !== instanceId) return false;
    data = Object.assign({}, data);
    switch (data.type) {
      case "hello": send("ready", { hostApi: 1, version: version }); return true;
      case "mount": return onMount(data);
      case "env":
        if (data.busy !== undefined) env.busy = !!data.busy;
        if (data.mobile !== undefined) env.mobile = !!data.mobile;
        if (data.panelOpen !== undefined) env.panelOpen = !!data.panelOpen;
        syncScene(false);
        return true;
      case "invalidate": syncScene(false); return true;
      case "promote":
        trial = false;
        mode = "live";
        frozen = false;
        if (frostLayer) frostLayer.setFrozen(false);
        lastActivityAt = nowMs();
        sendStatus("running");
        syncScene(false);
        return true;
      case "settings":
        if (contract.validateSettings(data.settings)) {
          settings = JSON.parse(JSON.stringify(data.settings));
          if (data.runtime && ["adaptive", "balanced", "eco"].indexOf(data.runtime.quality) >= 0) runtime = { quality: data.runtime.quality };
          if (settings.scene !== "random") activeSceneKey = settings.scene;
          syncScene(false);
        }
        return true;
      case "suspend": suspended = true; thaw("suspend"); sendStatus("suspended"); return true;
      case "resume": suspended = false; sendStatus("running"); syncScene(false); return true;
      case "ui": return onUi(data);
      case "statsView":
        if (ui && data.stats && typeof data.stats === "object" && typeof ui.stats === "function") ui.stats(data.stats);
        return true;
      case "dispose": dispose("host"); return true;
      default: unknownMessages++; return false;
    }
  }

  function onMessage(event) {
    try {
      if (!event || event.source !== window) return;
      var data = event.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      handle(data);
    } catch (e) { sendStatus("degraded", "handler_error"); }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    phase = "disposed";
    frozen = false;
    stopLoop();
    clearIdleTimer();
    stopObservers();
    unbindDock();
    if (ui) { try { ui.close(); } catch (e) { } ui = null; }
    if (frostLayer) { try { frostLayer.dispose(); } catch (e) { } frostLayer = null; }
    try { window.removeEventListener("message", onMessage); res.add("listeners", -1); } catch (e) { }
  }

  try {
    window.addEventListener("message", onMessage);
    res.add("listeners", 1);
  } catch (e) { sendFault("init_failed", "no window"); }

  try {
    var diag = function () {
      var counts = res.all();
      return {
        instances: disposed ? 0 : 1,
        tickers: counts.tickers || 0,
        listeners: counts.listeners || 0,
        textures: counts.textures || 0,
        canvases: counts.canvases || 0,
        audioContexts: counts.audioContexts || 0,
        phase: phase,
        scene: activeSceneKey,
        sceneReason: lastReason,
        appearance: lastAppearance,
        frozen: frozen,
        dropped: unknownMessages,
        generation: generation
      };
    };
    diag.__zuInstance = instanceId;
    window.__raxThemeDiag = diag;
  } catch (e) { }

  return {
    handle: function (message) {
      try { return handle(message); } catch (e) { sendStatus("degraded", "handler_error"); return false; }
    },
    dispose: function () { dispose("api"); }
  };
}
