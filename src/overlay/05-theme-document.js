function zuThemeRecovery(win, eligible, retry) {
  var limited = false, attempted = false, timer = null, epoch = 0, stableSince = null;
  function park() {
    epoch++; stableSince = null;
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
  }
  function resume() {
    if (!limited || attempted || timer !== null || !eligible()) return;
    var ticket = ++epoch;
    stableSince = win.performance.now();
    function probe() {
      if (ticket !== epoch) return;
      timer = null;
      if (!eligible()) { park(); return; }
      var remaining = 30000 - (win.performance.now() - stableSince);
      if (remaining > 0) { timer = win.setTimeout(probe, remaining); return; }
      attempted = true; limited = false; retry();
    }
    timer = win.setTimeout(probe, 30000);
  }
  function degrade() { limited = true; park(); resume(); }
  function reset() { park(); limited = false; attempted = false; }
  return { park: park, resume: resume, degrade: degrade, reset: reset, limited: function () { return limited; } };
}

function zuThemeWorkActive(panes) {
  if (!Array.isArray(panes) || !panes.length) return true;
  try { return panes.some(function (pane) { return !pane || typeof pane.themeBusy !== "function" || pane.themeBusy() !== false; }); }
  catch (error) { return true; }
}

function zuThemeConnectDocument(client, doc, win, generation) {
  var registry = zuThemeRegistry(), contract = zuThemeConfigContract(), closed = false, layer = null, invalidation = null;
  var activeWatch = null, verifiedHost = null, lastBudget = null;
  function current(value) { return !closed && value === generation && !stale() && mobileMode === false; }
  function gate() {
    if (!current(generation)) return { verified: false };
    var observation = zuThemeReadWorkspaceGate(doc, win, mobileMode, zuThemeWorkActive(typeof instances === "undefined" ? null : instances));
    if (observation.verified) {
      var config = client.snapshot();
      if (!config || !contract.validate(config)) return { verified: false };
      observation.scope = config.packSettings["builtin.snowtale"].scope;
    }
    return observation;
  }
  var reader = zuThemeCreateHostReader({ document: doc, window: win, readGate: gate });
  var recovery = zuThemeRecovery(win, function () {
    return current(generation) && !!activeWatch && !!verifiedHost &&
      doc.visibilityState === "visible" && reader.isCurrent(verifiedHost);
  }, function () { activeWatch.invalidate("budget_probe", false); });
  var statistics = typeof zuThemeStatsQueue === "function" ? zuThemeStatsQueue(client, win.crypto, null,
    { setTimeout: function (fn, ms) { return win.setTimeout(fn, ms); }, clearTimeout: function (id) { win.clearTimeout(id); } }) : null;
  var snow = zuThemeSnowProvider({ document: doc, window: win, rng: Math.random,
    statistics: statistics,
    onBudget: function (budget) { if (budget.frames > 0) lastBudget = budget; },
    onFault: function (reason) { if (reason === "budget_long_frame") recovery.degrade(); },
    get root() { return layer; }, now: function () { return win.performance.now(); }, isCurrent: current,
    enableInteraction: true, snowballLabel: L("生成雪球，按左右方向键滚动", "Create a snowball, then roll with left or right arrow"),
    stackLabel: L("按 Shift+Enter 将三个大小不同的雪球堆成雪人", "Press Shift+Enter to stack three different-sized snowballs"),
    sceneLabels: { toggle: L("雪景操作", "Scene actions"), snowman: L("堆个雪人", "Build a snowman"), blizzard: L("暴雪爆发", "Blizzard burst"),
        "tree-add": L("加树", "Add tree"), "tree-clear": L("清除树", "Clear trees"),
        plow: L("立即铲雪", "Clear snow now"), sleigh: L("放飞雪橇", "Release sleigh"), reset: L("重置场景", "Reset scene") },
    subscribeInteractionInvalidation: function (callback) {
      if (invalidation) throw new Error("duplicate interaction owner");
      invalidation = callback;
      return function () { if (invalidation === callback) invalidation = null; };
    },
    /* Lazy GPU runtime fetch (single attempt per provider instance; Canvas2D keeps serving
     * if the main process cannot deliver). */
    requestThemeEngine: function (done) {
      if (!client || typeof client.requestEngine !== "function") { done({ ok: false, error: "unavailable" }); return; }
      client.requestEngine(done);
    } });
  if (!registry.register(zuThemeNativeProvider()).ok || !registry.register(snow).ok) return null;
  registry.freeze();
  var runtime = zuThemeRuntime({ registry: registry, broker: zuThemeProductionBroker(), generation: generation,
    AbortController: win.AbortController, isCurrent: function (snapshot, value) {
      return current(value) && !!layer && layer.isConnected && reader.isCurrent(snapshot);
    } });
  function createWatch(callbacks) {
    var root = doc.querySelector('[data-root-workspace-surface="interactive"]');
    if (!root || !root.isConnected || !root.parentElement || !current(generation)) return null;
    var owned = doc.createElement("div");
    owned.setAttribute("data-zu-theme-layer", String(generation));
    owned.style.cssText = "position:fixed;inset:0;z-index:30;pointer-events:none";
    var watch = zuThemeCreateHostWatch({ document: doc, window: win, reader: reader, roots: [root],
      MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver,
      onUnsafe: function (reason) {
        verifiedHost = null; recovery.park();
        /* 交互手柄只在宿主根失联时收回。滚动／缩放／结构变更／外部主题变化只是几何过期：场景照常，
         * 下一拍 onSnapshot 若宿主几何变了就走 provider.updateHost 热迁移，interaction.updateSurfaces
         * 按新矩形重建手柄；几何没变则手柄原地不动。以前不问原因一律销毁，而输入层 dispose 后无法
         * 重挂：首次滚动后 ❄ 与场景菜单永久消失（每日巡检 2026-12-16 WDA-273，与 PR #960 同语义）。 */
        if (invalidation && reason === "detached") invalidation();
        callbacks.onUnsafe(reason);
        if (activeWatch === watch && current(generation) && doc.visibilityState !== "visible") {
          zuThemeEnvSetCovered(generation, true);
        }
      },
      onStopped: callbacks.onStopped, onSnapshot: function (result) {
        if (activeWatch !== watch || !current(generation)) return;
        var covered = !!result && !result.ok && ["covered", "blur", "hidden"].indexOf(result.reason) >= 0;
        var editor = covered && result.editorVisible === true && doc.visibilityState === "visible";
        zuThemeEnvSetCovered(generation, covered, editor);
        var previous = verifiedHost;
        verifiedHost = result && result.ok ? result.snapshot : null;
        if (!verifiedHost || (previous && previous.rev !== verifiedHost.rev)) recovery.park();
        if (verifiedHost && recovery.limited()) {
          recovery.resume();
          result = { ok: true, snapshot: Object.assign({}, verifiedHost, { budgetLimited: true }) };
        }
        if (result && result.ok && !owned.isConnected && current(generation) && root.isConnected) {
          var config = client.snapshot();
          if (config && registry.resolve(config.activeThemeId, result.snapshot).ok) root.parentElement.appendChild(owned);
        }
        callbacks.onSnapshot(result);
      } });
    return {
      start: function () {
        if (!current(generation) || !root.isConnected || layer) return false;
        layer = owned; activeWatch = watch;
        return watch.start();
      },
      invalidate: watch.invalidate,
      dispose: function () {
        if (activeWatch === watch) {
          activeWatch = null; verifiedHost = null; recovery.reset();
          zuThemeEnvSetCovered(generation, false);
        }
        watch.dispose();
        if (layer === owned) layer = null;
        owned.remove();
      }
    };
  }
  var coordinator = zuThemeCreateCoordinator({ client: client, registry: registry, runtime: runtime, contract: contract, createWatch: createWatch,
    setTimeout: function (fn, ms) { return win.setTimeout(fn, ms); }, clearTimeout: function (id) { win.clearTimeout(id); } });
  if (!coordinator.start()) { coordinator.dispose(); return null; }
  function canSelectSnow() {
    var observation = gate();
    return observation.verified === true && (observation.external === "none" || observation.external === "detected") && typeof win.AbortController === "function" &&
      typeof win.ResizeObserver === "function" && typeof win.MutationObserver === "function" &&
      typeof PC4_ENV_FX_SLOT !== "undefined" && !!PC4_ENV_FX_SLOT &&
      registry.resolve(snow.manifest.id, { hostId: "zcode", channels: observation.channels, capabilities: observation.capabilities }).ok;
  }
  function status() {
    var result = runtime.status(), config = client.snapshot();
    result.requested = config ? config.activeThemeId : null;
    result.revision = config ? config.revision : null;
    result.buildGen = generation;
    result.capabilities = { sound: typeof win.AudioContext === "function" };
    if (result.requested === "builtin.native" && !result.effective) {
      result.effective = "builtin.native"; result.reason = "native";
    }
    result.lastBudget = lastBudget ? Object.assign({}, lastBudget) : null;
    /* Soft reading-protection degradation (Theme Engine 2.0 R10): true when the verified
     * snapshot had to stop collecting low-priority protected rects at the soft cap — the
     * scene keeps running, but the degradation must be visible in diagnostics, not silent. */
    result.protectedTruncated = verifiedHost ? verifiedHost.protectedTruncated === true : null;
    result.external = zuThemeExternalState(doc, win);
    result.owner = "none";
    if (typeof PC4_ENV_FX_SLOT !== "undefined" && PC4_ENV_FX_SLOT && PC4_ENV_FX_SLOT.holder) {
      var holder = PC4_ENV_FX_SLOT.holder;
      if (typeof ZU_THEME_ENV_GUARD !== "undefined" && holder === ZU_THEME_ENV_GUARD.lease) result.owner = holder.owner === "theme.preview" ? "preview" : "theme";
      else result.owner = typeof zuMascotEnvFx !== "undefined" && holder === zuMascotEnvFx ? "pc4" : "other";
    }
    result.reduceMotion = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)").matches : null;
    if (recovery.limited() && result.status === "ready") { result.status = "degraded"; result.reason = "budget_long_frame"; }
    return result;
  }
  function workChanged() {
    if (closed || !activeWatch || !verifiedHost) return;
    var busy = zuThemeWorkActive(typeof instances === "undefined" ? null : instances);
    if (verifiedHost.busy !== busy) activeWatch.invalidate("work", false);
  }
  return { status: status, statistics: statistics, workChanged: workChanged, canSelectSnow: canSelectSnow, dispose: function () { closed = true; recovery.reset(); coordinator.dispose(); } };
}
