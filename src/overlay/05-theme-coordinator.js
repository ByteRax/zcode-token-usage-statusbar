/* Connect verified configuration and host events without creating native resources. */
function zuThemeCreateCoordinator(opts) {
  var client = opts.client, registry = opts.registry, runtime = opts.runtime, contract = opts.contract;
  var setTimer = typeof opts.setTimeout === "function" ? opts.setTimeout : null;
  var clearTimer = typeof opts.clearTimeout === "function" ? opts.clearTimeout : null;
  var current = null, watch = null, unsubscribe = null, disposed = false, epoch = 0, serial = 0;
  var retryTimer = null, retryAttempts = 0;
  var MAX_HOST_RETRIES = 12, HOST_RETRY_MS = 250, HOST_RETRY_SLOW_MS = 5000;
  function stop(reason) {
    epoch++;
    serial++;
    if (retryTimer !== null) { try { clearTimer(retryTimer); } catch (e) { /* already fired */ } retryTimer = null; }
    try { runtime.shutdown(reason); } catch (e) { /* continue releasing the watcher */ }
    if (watch) { var old = watch; watch = null; try { old.dispose(); } catch (e) { /* cleanup is best effort */ } }
  }
  /* React may replace the observed workspace root. The old watcher then stops
   * even though the theme config is still valid. Re-resolve the root with
   * bounded backoff instead of waiting for an unrelated config write. */
  function retryHost(ticket) {
    if (disposed || ticket !== epoch || !current || current.activeThemeId === "builtin.native") return;
    if (!setTimer) { stop("watch_unavailable"); return; }
    if (retryTimer !== null) return;
    retryAttempts++;
    /* After the fast burst, keep probing at 5s instead of giving up forever: React may remount
     * the workspace root much later (route switch, split view, long streaming answer). */
    var delay = retryAttempts > MAX_HOST_RETRIES ? HOST_RETRY_SLOW_MS : HOST_RETRY_MS;
    var handle = setTimer(function () {
      if (retryTimer === handle) retryTimer = null;
      if (disposed || ticket !== epoch || watch) return;
      update(current);
    }, delay);
    retryTimer = handle;
  }
  function scheduleRetry(ticket) {
    if (disposed || ticket !== epoch) return;
    try { runtime.shutdown("watch_unavailable"); } catch (e) { /* continue */ }
    if (watch) { var old = watch; watch = null; try { old.dispose(); } catch (e) { /* continue */ } }
    /* B5：旧 epoch 遗留的 timer 不能占住新失败的重试槽位——清掉再排，保证当前代总有且只有一个有效 timer。 */
    if (retryTimer !== null) { try { clearTimer(retryTimer); } catch (e) { } retryTimer = null; }
    retryAttempts = Math.max(0, retryAttempts - 0);   // 计数沿用：快速/慢速档按累计次数推进
    retryHost(ticket);
  }
  function update(doc) {
    if (disposed) return;
    var externalUpdate = doc !== current;
    if (!contract.validate(doc)) { current = null; stop("invalid_config"); return; }
    current = JSON.parse(JSON.stringify(doc));
    serial++;
    if (current.activeThemeId === "builtin.native") { stop("native"); return; }
    if (watch) {
      try { watch.invalidate("config", false); } catch (e) { stop("watch_unavailable"); }
      return;
    }
    var ticket = ++epoch;
    var candidate;
    if (externalUpdate) retryAttempts = 0;
    try {
      candidate = opts.createWatch({
        onStopped: function () {
          if (disposed || ticket !== epoch) return;
          scheduleRetry(ticket);
        },
        onUnsafe: function (reason) {
          if (!disposed && ticket === epoch) {
            serial++;
            /* Scrolling, typing, React re-render and dialog open/close all arrive here as
             * "structure"/"text"/"scroll". Tearing the runtime down on every DOM mutation makes
             * the canvas blink on each keystroke and each scroll tick. Keep the live scene and
             * let the next onSnapshot() hot-migrate geometry via provider.updateHost(); the rAF
             * in the host watch is already scheduled. Only an actually unsafe watcher (root
             * detached / read failure) stops through onStopped(). */
            try { if (typeof runtime.park === "function") runtime.park(reason); } catch (e) { }
          }
        },
        onSnapshot: function (result) {
          if (disposed || ticket !== epoch || !current) return;
          try {
            if (!result || !result.ok || !result.snapshot) {
              var why = result && result.reason || "no_surface";
              /* covered/blur/hidden are transient: keep the live scene and only suspend painting.
               * Tearing it down here made the canvas blink on every dialog open/close. */
              if (["covered", "blur", "hidden", "visibility"].indexOf(why) >= 0) {
                if (typeof runtime.park === "function") { try { runtime.park(why); } catch (e) { } }
                return;
              }
              runtime.shutdown(why); return;
            }
            var resolved = registry.resolve(current.activeThemeId, result.snapshot);
            if (!resolved.ok) { runtime.shutdown(resolved.reason); return; }
            var key = resolved.provider.manifest.settingsKey;
            var settings = key === null ? {} : current.packSettings[key];
            var attempt = ++serial;
            Promise.resolve(runtime.reconcile({ revision: current.revision, activeThemeId: current.activeThemeId, settings: settings, runtime: current.runtime }, result.snapshot))
              .catch(function () { if (!disposed && ticket === epoch && attempt === serial) stop("mount_failed"); });
          } catch (e) { if (ticket === epoch) stop("runtime_error"); }
        }
      });
      if (!candidate || typeof candidate.start !== "function" || typeof candidate.invalidate !== "function" || typeof candidate.dispose !== "function") throw new Error("invalid watcher");
      watch = candidate;
      /* 新 watch 建立即作废旧代遗留的重试 timer：其闭包 ticket 已过期，留着只会占住
       * scheduleRetry 的单 timer 槽位（B5）。 */
      if (retryTimer !== null) { try { clearTimer(retryTimer); } catch (e) { } retryTimer = null; }
      /* A synchronous start() failure (bad roots argument) must enter the same bounded retry
       * path as a thrown construction failure; a bare stop() left the theme dead until the
       * next unrelated config write. */
      if (!watch.start()) { scheduleRetry(ticket); }
    } catch (e) {
      if (candidate && candidate !== watch && typeof candidate.dispose === "function") { try { candidate.dispose(); } catch (ignored) { } }
      scheduleRetry(ticket);
    }
  }
  function start() {
    if (disposed || unsubscribe) return false;
    try {
      unsubscribe = client.subscribe(update);
      if (typeof unsubscribe !== "function") throw new Error("invalid subscription");
      var initial = client.snapshot();
      if (initial) update(initial);
      return true;
    } catch (e) {
      if (typeof unsubscribe === "function") { try { unsubscribe(); } catch (ignored) { } }
      unsubscribe = null; current = null; stop("client_unavailable");
      return false;
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (retryTimer !== null) { try { clearTimer(retryTimer); } catch (e) { /* already fired */ } retryTimer = null; }
    if (unsubscribe) { try { unsubscribe(); } catch (e) { /* continue cleanup */ } }
    unsubscribe = null; current = null;
    stop("dispose");
  }
  return { start: start, dispose: dispose };
}
