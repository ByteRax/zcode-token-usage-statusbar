/* The authority stays in the main process; this client starts only on demand. */
function zuThemeCreateClient(opts) {
  var contract = opts.contract, target = opts.target, request = opts.request, forget = opts.forget;
  var setTimer = typeof opts.setTimeout === "function" ? opts.setTimeout : null;
  var clearTimer = typeof opts.clearTimeout === "function" ? opts.clearTimeout : null;
  var current = null, fingerprint = null, loadError = null, disposed = false, started = false, pending = [], subscribers = [];
  var retryTimer = null, retryCount = 0;
  function available() {
    try { return typeof opts.isAvailable === "function" && opts.isAvailable() === true; } catch (e) { return false; }
  }
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      var sorted = Object.create(null);
      Object.keys(value).sort().forEach(function (key) { sorted[key] = canonical(value[key]); });
      return sorted;
    }
    return value;
  }
  function snapshot() { return current ? JSON.parse(JSON.stringify(current)) : null; }
  function accept(doc) {
    if (disposed) return "invalid";
    if (retryTimer !== null) { (clearTimer || function (id) { clearTimeout(id); })(retryTimer); retryTimer = null; }
    try { if (!contract.validate(doc)) return "invalid"; } catch (e) { return "invalid"; }
    var copy, key;
    try { copy = JSON.parse(JSON.stringify(doc)); key = JSON.stringify(canonical(copy)); } catch (e) { return "invalid"; }
    if (current && copy.revision < current.revision) return "stale";
    if (current && copy.revision === current.revision && key !== fingerprint) return "invalid";
    if (current && copy.revision === current.revision) return "accepted";
    /* v802: 首份配置落地是就绪跃迁（雪域从不可应用到可应用）。广播一次能力变化，
     * 让已打开的设置面板重同步 SnowTale 按钮态；后续 revision 只更新数据不广播。 */
    var firstDoc = current === null;
    current = copy; fingerprint = key; loadError = null;
    subscribers.slice().forEach(function (fn) { try { fn(snapshot()); } catch (e) { /* isolate subscribers */ } });
    if (firstDoc && typeof zuThemeNotifyCapability === "function") zuThemeNotifyCapability();
    return "accepted";
  }
  function send(action, payload, done) {
    if (disposed || !started || !available()) { if (done) done({ ok: false, error: "unavailable" }); return; }
    var entry = { id: "", settled: false };
    pending.push(entry);
    /* 2.1 R2-01/R1b-01 统一回执看门狗：传输层回调表（32 FIFO，主进程 1Hz 每拍拉 8 条）满时
     * 回调被逐出——done 永不到达，调用方（统计队列 sending 门/面板 query）永挂。60s 无回执
     * 按不可用裁决并置 settled：迟到真回执被既有 settled 守卫短路（双达安全），计时器一并清除。 */
    var watchdog = setTimer ? setTimer(function () {
      if (entry.settled) return;
      entry.settled = true;
      var index = pending.indexOf(entry); if (index >= 0) pending.splice(index, 1);
      if (done) done({ ok: false, error: "receipt_timeout" });
    }, 60000) : null;
    var disarmWatchdog = function () {
      if (watchdog !== null && clearTimer) { try { clearTimer(watchdog); } catch (e) { } watchdog = null; }
    };
    try {
      entry.id = request(action, payload, function (result) {
        if (entry.settled) return;
        entry.settled = true;
        disarmWatchdog();
        var index = pending.indexOf(entry); if (index >= 0) pending.splice(index, 1);
        if (disposed) return;
        if (!available()) { if (done) done({ ok: false, error: "unavailable" }); scheduleRetry(); return; }
        if (result && result.doc && (result.ok || result.error === "revision_conflict")) {
          var accepted = accept(result.doc);
          if (accepted === "invalid") { if (done) done({ ok: false, error: "invalid_config" }); return; }
          if (accepted === "stale") result = Object.assign({}, result, { doc: snapshot() });
        }
        if (done) done(result || { ok: false, error: "unavailable" });
      });
      if (!entry.id && !entry.settled) {
        entry.settled = true; pending.splice(pending.indexOf(entry), 1);
        if (done) done({ ok: false, error: "unavailable" });
      }
    } catch (e) {
      entry.settled = true;
      var index = pending.indexOf(entry); if (index >= 0) pending.splice(index, 1);
      if (done) done({ ok: false, error: "unavailable" });
    }
  }
  function receive(doc) { if (available()) accept(doc); }
  function scheduleRetry() {
    /* The host's theme domain can be unavailable long after boot (plugin state arrives late),
     * and a failed first theme-get used to leave the client empty forever: the whole theme
     * editor then rendered permanently disabled. Bounded retry until the first doc lands. */
    if (retryTimer === null && setTimer && !disposed && !current && retryCount < 20) {
      retryCount++;
      retryTimer = setTimer(function () { retryTimer = null; if (!disposed && !current) start(); }, 1200);
    }
  }
  function start(done) {
    if (disposed) { if (done) done({ ok: false, error: "unavailable" }); return; }
    if (!available()) { if (done) done({ ok: false, error: "unavailable" }); scheduleRetry(); return; }
    if (!started) { started = true; target.__zusageThemeSnapshot = receive; }
    send("theme-get", { protocol: 1 }, function (result) {
      if (!disposed && !current && !result.ok) {
        loadError = result.error || "unavailable";
        subscribers.slice().forEach(function (fn) { try { fn(null); } catch (e) { } });
        scheduleRetry();
      }
      if (done) done(result);
    });
  }
  function apply(expectedRevision, candidate, done) {
    var payload = { protocol: 1, expectedRevision: expectedRevision, candidate: candidate };
    if (!contract.validateApply(payload)) { if (done) done({ ok: false, error: "invalid_config" }); return; }
    send("theme-apply", payload, done);
  }
  function subscribe(fn) {
    if (disposed || typeof fn !== "function") return function () {};
    subscribers.push(fn);
    return function () { var index = subscribers.indexOf(fn); if (index >= 0) subscribers.splice(index, 1); };
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (retryTimer !== null) { (clearTimer || function (id) { clearTimeout(id); })(retryTimer); retryTimer = null; }
    if (target.__zusageThemeSnapshot === receive) delete target.__zusageThemeSnapshot;
    pending.forEach(function (entry) { entry.settled = true; try { if (entry.id && typeof forget === "function") forget(entry.id); } catch (e) { /* continue cleanup */ } });
    pending = []; subscribers = []; current = null; fingerprint = null;
  }
  var admissions = new WeakMap();
  function stats(action, batch, done) {
    if (action === "add" && batch.seq === 1 && !admissions.has(batch)) {
      send("theme-stats-get", { protocol: 1 }, function (snapshot) {
        if (!snapshot.ok) { done(snapshot); return; }
        // Pin this generation across uncertain delivery. Only an explicit
        // rejection of the very first attempt permits a new admission.
        admissions.set(batch, snapshot.generation || 0);
        stats(action, batch, function (result) {
          if (result.error === "expired_source") admissions.delete(batch);
          done(result);
        });
      });
    } else if (action === "add") {
      var payload = admissions.has(batch) ? Object.assign({}, batch, { generation: admissions.get(batch) }) : batch;
      send("theme-stats-add", { protocol: 1, batch: payload }, function (result) {
        /* 2.1 A06-01：已钉 admission 的重试也走本分支——expired_source 必须删除 admission，
         * 否则 seq=1 批永远携带钉死的旧 generation 重发、clear 后永不重 Pin（管线楔死）。
         * 与 get 分支（:116）同一语义。 */
        if (result && result.error === "expired_source") admissions.delete(batch);
        done(result);
      });
    }
    else if (action === "get") send("theme-stats-get", { protocol: 1 }, done);
    else if (action === "clear" && batch === true) send("theme-stats-clear", { protocol: 1, confirmed: true }, done);
    else done({ ok: false, error: "invalid_request" });
  }
  /* Lazy GPU-runtime asset transport: one bounded request; the main process executes the
   * fixed local theme-engine.js on this verified document or replies {ok:false}. */
  function requestEngine(done) { send("theme-engine-load", { protocol: 1 }, done); }
  return { start: start, apply: apply, stats: stats, requestEngine: requestEngine, subscribe: subscribe, snapshot: snapshot, loadError: function () { return loadError; }, dispose: dispose };
}

var zuThemeClient = null;
var zuThemeSession = null;
function zuThemeNotifyCapability() {
  try { if (typeof instances !== "undefined" && Array.isArray(instances)) instances.forEach(function (instance) {
    if (instance && typeof instance.themeCapabilityChanged === "function") instance.themeCapabilityChanged();
  }); } catch (e) { }
}
function zuThemeStop() {
  /* The settings center captures `client` at creation. A disposed client keeps
   * returning a null snapshot, so the center must be rebuilt with the next client. */
  if (typeof zuThemeCenterStop === "function") { try { zuThemeCenterStop(); } catch (e) { } }
  if (zuThemeSession) { try { zuThemeSession.dispose(); } catch (error) { } zuThemeSession = null; }
  if (zuThemeClient) zuThemeClient.dispose();
  zuThemeClient = null;
  try { if (window.__zusageThemeDiag) delete window.__zusageThemeDiag; } catch (e) { }
  zuThemeNotifyCapability();
}
function zuThemeBoot() {
  if (typeof stale !== "function" || stale() || typeof mobileMode === "undefined" || mobileMode ||
      typeof state === "undefined" || !state.pluginUpdate || !state.pluginUpdate.themeEngine ||
      state.pluginUpdate.themeEngine.protocol !== 1) { zuThemeStop(); return; }
  if (zuThemeClient || typeof window === "undefined" || typeof pluginRequest !== "function" || typeof zuThemeConfigContract !== "function") return;
  zuThemeClient = zuThemeCreateClient({ target: window, contract: zuThemeConfigContract(), request: pluginRequest,
    forget: typeof forgetPluginRequest === "function" ? forgetPluginRequest : null,
    setTimeout: function (fn, ms) { return typeof window.setTimeout === "function" ? window.setTimeout(fn, ms) : null; },
    clearTimeout: function (id) { if (typeof window.clearTimeout === "function") window.clearTimeout(id); },
    isAvailable: function () { return !stale() && !!(state.pluginUpdate && state.pluginUpdate.themeEngine && state.pluginUpdate.themeEngine.protocol === 1); } });
  zuThemeClient.start();
  if (typeof zuThemeConnectDocument === "function" && typeof document !== "undefined") {
    try { zuThemeSession = zuThemeConnectDocument(zuThemeClient, document, window, MY_GEN); } catch (error) { zuThemeSession = null; }
  }
  zuThemeNotifyCapability();
  /* Read-only diagnostics on the live generation (CDP acceptance; no mutation path). */
  try { window.__zusageThemeDiag = function () {
    var out = { client: !!zuThemeClient, revision: null, loadError: null };
    if (zuThemeClient) { var snap = zuThemeClient.snapshot(); out.revision = snap && snap.revision; out.loadError = zuThemeClient.loadError(); }
    if (zuThemeSession) { out.canSelectSnow = zuThemeSession.canSelectSnow(); out.status = zuThemeSession.status(); }
    return out;
  }; } catch (e) { }
}
/* Read-only: returns the live client identity so callers can verify a center is bound to it. */
function zuThemeClientRef() { return zuThemeClient; }
