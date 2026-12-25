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
  var hostLayer = null, frostLayer = null, ui = null, uiSlot = null;
  var activeSceneKey = "hockey", sceneEngine = null;
  /* 3.0 场景状态连续性（U04）：场景引擎每建一次记一笔、场景进度按秒累计，都进诊断——设置变化时「状态可恢复」
     （同场景不重建、进度不归零）靠这两项对账，换场景才重建并从头计时。 */
  var sceneBuilds = 0;
  var rafId = null, idleTimer = null, pollTimer = null, lastTs = 0, framesDrawn = 0, sceneElapsed = 0, ambientClock = 0;
  var frozen = false, thawing = false, freezeProgress = 0, thawProgress = 0, thawOrigin = null;
  var wipeActive = false, wipeProgress = 0, wipeSwapped = false;
  var currentSeed = 20261221, totalGoals = 0, hoverPt = null, freezeCycles = 0;
  var lastActivityAt = 0, lastReason = null, lastAppearance = "dark", lastReduceMotion = false;
  var boundDock = null, lastBlurredTarget = null, docVisBound = false, winBlurBound = false;
  var lastCompRect = null, lastBorderRadius = 24, lastCornerExp = 2, ro = null, mo = null;
  var FREEZE_MS = 5500, THAW_MS = 800, WIPE_MS = 700;

  function freshSeed() { return (Math.floor(Math.random() * 2147483000) + 1) >>> 0; }
  function nightAuroraLevel() {
    if (lastReduceMotion) return 0;
    try {
      var hr = new Date().getHours();
      if (hr >= 22 || hr < 5) return lastAppearance === "dark" ? 1 : 0.35;
    } catch (e) { }
    return 0;
  }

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

  var RANDOM_SCENES = ["hockey", "fishing", "kite", "skating", "curling", "penguins"];

  function pickSceneKey(avoid) {
    if (RANDOM_SCENES.indexOf(settings.scene) >= 0) return settings.scene;
    var pool = avoid ? RANDOM_SCENES.filter(function (k) { return k !== avoid; }) : RANDOM_SCENES;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function createSceneByKey(key) {
    var sOpts = { seed: currentSeed, isNight: nightAuroraLevel() > 0 };
    if (key === "kite") return zuFrostRinkCreateKiteScene(sOpts);
    if (key === "fishing" && typeof zuFrostRinkCreateFishingScene === "function") return zuFrostRinkCreateFishingScene(sOpts);
    if (key === "skating" && typeof zuFrostRinkCreateSkatingScene === "function") return zuFrostRinkCreateSkatingScene(sOpts);
    if (key === "curling" && typeof zuFrostRinkCreateCurlingScene === "function") return zuFrostRinkCreateCurlingScene(sOpts);
    if (key === "penguins" && typeof zuFrostRinkCreatePenguinsScene === "function") return zuFrostRinkCreatePenguinsScene(sOpts);
    return zuFrostRinkCreateHockeyScene({
      seed: currentSeed,
      isNight: nightAuroraLevel() > 0,
      getTotalGoals: function () { return totalGoals; },
      onGoal: function () { totalGoals++; recordStat("goalsScored"); }
    });
  }

  function ensureSceneEngine(w, h) {
    var want = settings.scene === "random" ? activeSceneKey : settings.scene;
    if (RANDOM_SCENES.indexOf(want) < 0) want = "hockey";
    var created = false;
    if (!sceneEngine || activeSceneKey !== want) {
      activeSceneKey = want;
      sceneElapsed = 0;
      sceneEngine = createSceneByKey(want);
      sceneBuilds++;
      created = true;
    }
    var dpr = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
    var lw = Math.max(96, Math.round(w)), lh = Math.max(36, Math.round(h));
    var skyH = lh + 56; /* 56px top sky overhang matching Google AI Studio */
    var pw = Math.round(lw * dpr), ph = Math.round(skyH * dpr);
    if (frostLayer && frostLayer.canvas) {
      if (frostLayer.canvas.width !== pw || frostLayer.canvas.height !== ph) {
        frostLayer.canvas.width = pw;
        frostLayer.canvas.height = ph;
        created = true;
      }
    }
    if (created) sceneEngine.setup(lw, lh, lastBorderRadius);
    return created;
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
    var lw = lastCompRect ? lastCompRect.width : 640, lh = lastCompRect ? lastCompRect.height : 104;
    var ox = thawOrigin || { x: lw * 0.5, y: lh * 0.4 };
    var dimmed = !thawing && frostLayer && typeof frostLayer.isDimmed === "function" && frostLayer.isDimmed();
    if (typeof frostLayer.renderFrame === "function") {
      frostLayer.renderFrame(freezeProgress, thawing ? thawProgress : 0, ox, {
        clockSec: ambientClock,
        dt: dt,
        aurora: nightAuroraLevel(),
        wipeP: wipeActive ? wipeProgress : 0,
        hoverPt: dimmed ? hoverPt : null
      });
    }
    var ctx = null;
    try { ctx = frostLayer.canvas.getContext("2d"); } catch (e) { }
    if (!ctx) return false;
    var dpr = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
    if (typeof ctx.setTransform === "function") ctx.setTransform(dpr, 0, 0, dpr, 0, 56 * dpr);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, -56, frostLayer.canvas.width / dpr, frostLayer.canvas.height / dpr);
    /* Match ZgM5id MJe: actors appear once freezeProgress >= 0.99 (or keep rendering while thawing via LJe) */
    var showActors = freezeProgress >= 0.99 || thawing;
    if (!showActors) { framesDrawn++; return true; }
    if (dimmed && !hoverPt) return true;
    if (dt > 0 && !lastReduceMotion && !dimmed) sceneEngine.step(dt);
    sceneEngine.render(ctx, lastAppearance === "dark", dpr, {
      borderRadius: lastBorderRadius, cornerExp: lastCornerExp, hH: 56,
      pixelScale: settings.pixelScale === 1 ? 1 : 2,
      thawP: thawing ? thawProgress : 0, thawOrigin: ox
    });
    framesDrawn++;
    return true;
  }

  function startLoop() {
    if (disposed || rafId !== null || (!frozen && !thawing) || lastReduceMotion) return;
    lastTs = nowMs();
    res.add("tickers", 1);
    var fpsInterval = 16; /* forced high-performance 60fps */
    function tick(ts) {
      if (disposed || (!frozen && !thawing)) { stopLoop(); return; }
      rafId = window.requestAnimationFrame(tick);
      var elapsed = ts - lastTs;
      if (elapsed < fpsInterval) return;
      lastTs = ts;
      var dt = Math.min(0.05, Math.max(0, elapsed / 1000));
      var animMs = Math.min(100, Math.max(0, elapsed));
      ambientClock += dt;
      if (thawing) {
        thawProgress = Math.min(1, thawProgress + animMs / THAW_MS);
        if (thawProgress >= 1) {
          thawing = false; thawProgress = 0; thawOrigin = null;
          wipeActive = false; wipeProgress = 0; wipeSwapped = false;
          if (frostLayer) {
            if (typeof frostLayer.renderFrame === "function") frostLayer.renderFrame(0, 1, null);
            frostLayer.setFrozen(false);
          }
          stopLoop();
          if (!idleTimer) {
            var _idleMs = Math.max(1, Number(settings.idleSeconds) || 30) * 1000;
            scheduleIdleCheck(Math.max(50, _idleMs - (nowMs() - lastActivityAt)));
          }
          return;
        }
      } else if (frozen) {
        if (freezeProgress < 1) freezeProgress = Math.min(1, freezeProgress + animMs / FREEZE_MS);
        if (wipeActive) {
          wipeProgress = Math.min(1, wipeProgress + animMs / WIPE_MS);
          if (!wipeSwapped && wipeProgress >= 0.5 && frostLayer) {
            wipeSwapped = true;
            currentSeed = freshSeed();
            activeSceneKey = pickSceneKey(activeSceneKey);
            sceneEngine = null;
            ensureSceneEngine(lastCompRect ? lastCompRect.width : 640, lastCompRect ? lastCompRect.height : 104);
          }
          if (wipeProgress >= 1) { wipeActive = false; wipeProgress = 0; wipeSwapped = false; }
        } else if (settings.scene === "random" && freezeProgress >= 1) {
          sceneElapsed += dt;
          var rotSec = activeSceneKey === "fishing" ? 34 : activeSceneKey === "curling" ? 32 : 28;
          if (sceneElapsed >= rotSec && frostLayer) {
            sceneElapsed = 0;
            if (lastReduceMotion) {
              currentSeed = freshSeed();
              activeSceneKey = pickSceneKey(activeSceneKey);
              sceneEngine = null;
              ensureSceneEngine(lastCompRect ? lastCompRect.width : 640, lastCompRect ? lastCompRect.height : 104);
            } else {
              wipeActive = true; wipeProgress = 0; wipeSwapped = false;
            }
          }
        }
      }
      drawOneFrame(dt);
    }
    rafId = window.requestAnimationFrame(tick);
  }

  function thaw(reason, origin) {
    lastActivityAt = nowMs();
    wipeActive = false; wipeProgress = 0; wipeSwapped = false; hoverPt = null;
    var instant = lastReduceMotion || reason === "suspend" || reason === "gate" || reason === "covered";
    if (frozen) {
      frozen = false;
      if (reason === "input") recordStat("thawCount");
      if (instant || freezeProgress <= 0.05) {
        thawing = false; thawProgress = 0; freezeProgress = 0; thawOrigin = null;
        if (frostLayer) {
          if (typeof frostLayer.renderFrame === "function") frostLayer.renderFrame(0, 0, null);
          frostLayer.setFrozen(false);
        }
        stopLoop();
      } else {
        thawing = true; thawProgress = 0;
        thawOrigin = origin || (lastCompRect ? { x: lastCompRect.width * 0.5, y: lastCompRect.height * 0.4 } : { x: 320, y: 40 });
        if (frostLayer && typeof frostLayer.setDimmed === "function") frostLayer.setDimmed(false);
        drawOneFrame(0);
        startLoop();
      }
    } else if (thawing && instant) {
      thawing = false; thawProgress = 0; freezeProgress = 0; thawOrigin = null;
      if (frostLayer) {
        if (typeof frostLayer.renderFrame === "function") frostLayer.renderFrame(0, 0, null);
        frostLayer.setFrozen(false);
      }
      stopLoop();
    }
    scheduleIdleCheck();
  }

  function onUserActivity(ev) {
    if (disposed) return;
    /* Match Google AI Studio: clicks strictly outside the composer rect must NOT thaw */
    var origin = null;
    if (ev && ev.type === "pointerdown" && lastCompRect && typeof ev.clientX === "number" && typeof ev.clientY === "number") {
      if (ev.clientX < lastCompRect.x || ev.clientX > lastCompRect.x + lastCompRect.width ||
          ev.clientY < lastCompRect.y || ev.clientY > lastCompRect.y + lastCompRect.height) {
        return;
      }
      origin = { x: ev.clientX - lastCompRect.x, y: ev.clientY - lastCompRect.y };
    }
    /* Ignore focusin fired solely when OS/window returns from background to the already-focused composer */
    if (ev && ev.type === "focusin") {
      var isRestore = ev.relatedTarget == null && lastBlurredTarget && ev.target === lastBlurredTarget;
      lastBlurredTarget = null;
      if (isRestore) return;
    } else {
      lastBlurredTarget = null;
    }
    thaw("input", origin);
  }

  function onWinBlur() {
    if (disposed || !boundDock) { lastBlurredTarget = null; return; }
    try {
      var ae = document.activeElement;
      lastBlurredTarget = ae && typeof boundDock.contains === "function" && boundDock.contains(ae) ? ae : null;
    } catch (e) { lastBlurredTarget = null; }
  }

  function onVisibilityChange() {
    if (disposed) return;
    syncScene(false);
  }

  function onDockEnter(ev) {
    if (disposed || !frozen || !frostLayer || typeof frostLayer.setDimmed !== "function") return;
    hoverPt = (ev && lastCompRect && typeof ev.clientX === "number" && typeof ev.clientY === "number")
      ? { x: ev.clientX - lastCompRect.x, y: ev.clientY - lastCompRect.y }
      : null;
    frostLayer.setDimmed(true, hoverPt);
  }

  function onDockMove(ev) {
    if (disposed || !frozen || !frostLayer || !lastCompRect || typeof ev.clientX !== "number" || typeof ev.clientY !== "number") return;
    hoverPt = { x: ev.clientX - lastCompRect.x, y: ev.clientY - lastCompRect.y };
    if (typeof frostLayer.pushHoverPoint === "function") frostLayer.pushHoverPoint(hoverPt);
  }

  function onDockLeave() {
    hoverPt = null;
    if (disposed || !frostLayer || typeof frostLayer.setDimmed !== "function") return;
    frostLayer.setDimmed(false);
  }

  function unbindDock() {
    if (!boundDock) return;
    var events = ["pointerdown", "focusin", "keydown", "input"];
    for (var i = 0; i < events.length; i++) {
      try { boundDock.removeEventListener(events[i], onUserActivity, true); res.add("listeners", -1); } catch (e) { }
    }
    try { boundDock.removeEventListener("pointerenter", onDockEnter, false); res.add("listeners", -1); } catch (e) { }
    try { boundDock.removeEventListener("pointermove", onDockMove, false); res.add("listeners", -1); } catch (e) { }
    try { boundDock.removeEventListener("pointerleave", onDockLeave, false); res.add("listeners", -1); } catch (e) { }
    boundDock = null;
  }

  function bindDock(dock) {
    if (boundDock === dock) return;
    unbindDock();
    lastBlurredTarget = null;
    if (!dock || typeof dock.addEventListener !== "function") return;
    boundDock = dock;
    var events = ["pointerdown", "focusin", "keydown", "input"];
    for (var i = 0; i < events.length; i++) {
      try { dock.addEventListener(events[i], onUserActivity, { capture: true, passive: true }); res.add("listeners", 1); } catch (e) { }
    }
    try { dock.addEventListener("pointerenter", onDockEnter, { passive: true }); res.add("listeners", 1); } catch (e) { }
    try { dock.addEventListener("pointermove", onDockMove, { passive: true }); res.add("listeners", 1); } catch (e) { }
    try { dock.addEventListener("pointerleave", onDockLeave, { passive: true }); res.add("listeners", 1); } catch (e) { }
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
    if (gate.hidden && firstFrameSent) {
      /* Page moved to background: keep frozen ice intact, only pause rAF until foreground returns */
      lastReason = "hidden";
      stopLoop();
      return;
    }
    if (gate.external === "possible_conflict" || gate.external === "unknown") { lastReason = "external_owner"; thaw("gate"); return; }
    lastAppearance = gate.appearance;
    lastReduceMotion = gate.reduceMotion === true;
    if (lastReduceMotion && thawing) { thaw("gate"); return; }

    var comp = zuFrostRinkFindComposer(document, window);
    if (!comp) { lastReason = "no_surface"; lastCompRect = null; thaw("gate"); return; }
    lastCompRect = comp.rect;
    bindDock(comp.shell || comp.dock);

    /* Ensure layer stays attached unless Core explicitly released it (#33) */
    if (!hostLayer.isConnected && !hostLayer.hasAttribute("data-zu-theme-released") && comp.root && comp.root.parentElement) {
      try { comp.root.parentElement.appendChild(hostLayer); } catch (e) { }
    }

    var geom = frostLayer.update(comp.rect, comp.radii, settings, lastAppearance, lastReduceMotion);
    if (geom.borderRadius !== undefined) lastBorderRadius = geom.borderRadius;
    if (geom.cornerExp !== undefined) lastCornerExp = geom.cornerExp;
    var canvasRebuilt = ensureSceneEngine(geom.width, geom.height);

    /* Trial or pre-firstFrame: render one frame immediately so 8s trial always passes (#30) */
    if (!firstFrameSent || forceFrame) {
      if (!firstFrameSent || trial) freezeProgress = 1;
      if (drawOneFrame(0.016)) emitFirstFrame();   /* 首帧只认真正画出来的一帧（拿不到 2d 上下文就不报首帧） */
      if (trial) { frostLayer.setFrozen(true); return; }
    } else if (lastReduceMotion && (frozen || thawing) && canvasRebuilt) {
      drawOneFrame(0);
    }

    if (suspended || gate.covered || gate.modal) {
      lastReason = suspended ? "lease_busy" : "covered";
      thaw("covered");
      return;
    }
    if (settings.onlyWhenEmpty && !zuFrostRinkIsComposerEmpty(comp.dock)) {
      lastReason = "non_empty";
      thaw("non_empty");
      return;
    }

    /* Resume interrupted thaw/freeze loop right after returning from background hidden */
    if (thawing && rafId === null && !lastReduceMotion) {
      startLoop();
      return;
    }
    var idleMs = Math.max(1, Number(settings.idleSeconds) || 30) * 1000;
    var elapsed = nowMs() - lastActivityAt;
    if (elapsed >= idleMs) {
      lastReason = null;
      if (!frozen) {
        if (freezeCycles > 0) {
          currentSeed = freshSeed();
          if (frostLayer && typeof frostLayer.reseed === "function") frostLayer.reseed(currentSeed);
          sceneEngine = null;
        }
        freezeCycles++;
        if (settings.scene === "random") activeSceneKey = pickSceneKey();
        ensureSceneEngine(geom.width, geom.height);
        thawing = false; thawProgress = 0; thawOrigin = null;
        wipeActive = false; wipeProgress = 0; wipeSwapped = false;
        hoverPt = null;
        freezeProgress = lastReduceMotion ? 1 : 0;
        frozen = true;
        if (typeof frostLayer.renderFrame === "function") frostLayer.renderFrame(freezeProgress, 0, null);
        frostLayer.setFrozen(true);
        drawOneFrame(0);
        recordStat("freezeCount");
        startLoop();
      } else if (rafId === null && !lastReduceMotion) {
        startLoop();
      }
    } else {
      if (frozen && rafId === null && !lastReduceMotion) startLoop();
      lastReason = frozen ? null : "waiting_idle";
      if (!frozen) scheduleIdleCheck(idleMs - elapsed);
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
    if (!docVisBound && typeof document.addEventListener === "function") {
      try { document.addEventListener("visibilitychange", onVisibilityChange, false); docVisBound = true; res.add("listeners", 1); } catch (e) { }
    }
    if (!winBlurBound && typeof window.addEventListener === "function") {
      try { window.addEventListener("blur", onWinBlur, false); winBlurBound = true; res.add("listeners", 1); } catch (e) { }
    }
  }

  function stopObservers() {
    if (ro) { try { ro.disconnect(); } catch (e) { } ro = null; res.add("listeners", -1); }
    if (mo) { try { mo.disconnect(); } catch (e) { } mo = null; res.add("listeners", -1); }
    if (pollTimer !== null) { try { window.clearInterval(pollTimer); } catch (e) { } pollTimer = null; res.add("tickers", -1); }
    if (docVisBound) { try { document.removeEventListener("visibilitychange", onVisibilityChange, false); } catch (e) { } docVisBound = false; res.add("listeners", -1); }
    if (winBlurBound) { try { window.removeEventListener("blur", onWinBlur, false); } catch (e) { } winBlurBound = false; res.add("listeners", -1); }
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
    currentSeed = freshSeed();
    if (typeof frostLayer.reseed === "function") frostLayer.reseed(currentSeed);
    activeSceneKey = pickSceneKey();
    lastActivityAt = nowMs();
    startObservers();
    syncScene(true);
    return true;
  }

  function onUi(msg) {
    if (msg.open === false) {
      if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
      return true;
    }
    var slot = byRef(msg.slot, "data-zu-theme-slot");
    if (!slot) return true;
    if (ui && uiSlot !== slot) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (!ui) {
      uiSlot = slot;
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
        frozen = false; thawing = false; thawProgress = 0; freezeProgress = 0; thawOrigin = null;
        if (frostLayer) {
          if (typeof frostLayer.renderFrame === "function") frostLayer.renderFrame(0, 0, null);
          frostLayer.setFrozen(false);
        }
        lastActivityAt = nowMs();
        sendStatus("running");
        syncScene(false);
        return true;
      case "settings":
        if (contract.validateSettings(data.settings)) {
          settings = JSON.parse(JSON.stringify(data.settings));
          if (data.runtime && ["adaptive", "balanced", "eco"].indexOf(data.runtime.quality) >= 0) runtime = { quality: data.runtime.quality };
          syncScene(frozen);
        }
        return true;
      case "suspend": suspended = true; thaw("suspend"); sendStatus("suspended"); return true;
      case "resume": suspended = false; sendStatus("running"); syncScene(false); return true;
      case "ui": return onUi(data);
      case "statsView":
        if (data.stats && data.stats.total && typeof data.stats.total.goalsScored === "number") totalGoals = data.stats.total.goalsScored;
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
    frozen = false; thawing = false; freezeProgress = 0; thawProgress = 0; thawOrigin = null;
    wipeActive = false; wipeProgress = 0; wipeSwapped = false; hoverPt = null;
    stopLoop();
    clearIdleTimer();
    stopObservers();
    unbindDock();
    lastBlurredTarget = null;
    if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (frostLayer) { try { frostLayer.dispose(); } catch (e) { } frostLayer = null; }
    sceneEngine = null; hostLayer = null;   // 最后一实例经 __raxThemeDiag 闭包可达：体素场景与宿主图层随实例释放
    if (typeof zuFrVoxel === "object" && zuFrVoxel && typeof zuFrVoxel.clearScratch === "function") {
      try { zuFrVoxel.clearScratch(); } catch (e) { }
    }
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
        sceneBuilds: sceneBuilds,
        sceneElapsed: sceneElapsed,
        sceneReason: lastReason,
        appearance: lastAppearance,
        frozen: frozen,
        animPhase: thawing ? "thawing" : (frozen ? (freezeProgress >= 0.99 ? "frozen" : "freezing") : "waiting"),
        dropped: unknownMessages,
        generation: generation
      };
    };
    diag.__zuInstance = instanceId;
    window.__raxThemeDiags = window.__raxThemeDiags && typeof window.__raxThemeDiags === "object" ? window.__raxThemeDiags : {};
    window.__raxThemeDiags.frostrink = diag;
    window.__raxThemeDiag = diag;
  } catch (e) { }

  return {
    handle: function (message) {
      try { return handle(message); } catch (e) { sendStatus("degraded", "handler_error"); return false; }
    },
    dispose: function () { dispose("api"); }
  };
}
