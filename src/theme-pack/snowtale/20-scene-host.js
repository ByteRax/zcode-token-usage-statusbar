/* Bridge endpoint and instance lifecycle (spec §9.2). One activated boot yields one instance:
 * a window message listener that accepts only the whitelisted envelope, the session chain of
 * 07-document, and the settings UI of 21-settings-ui. Unknown message types are dropped and
 * counted; dispose removes every listener, timer, rAF, texture and canvas the pack created.
 * Host messages: hello, mount, env, invalidate, settings, suspend, resume, promote, ui, dispose, event (SnowFX 4.1).
 * A trial mount ignores covers until Core sends promote (07-document readGate), so the hidden
 * trial layer can produce the first frame while the settings panel that started the apply is open. */
function zuThemeCreatePackInstance(boot) {
  var instanceId = String(boot.instance), nonce = String(boot.nonce), post = boot.post;
  var version = String(boot.version);   /* ready 回报的是锁钉住的版本（随热更新变化），不写死 */
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("invalid boot version");
  var contract = zuSnowSettingsContract();
  var disposed = false, phase = "ready", firstFrameSent = false, unknownMessages = 0;
  var session = null, ui = null, generation = 0, mode = null, trial = false;
  var releaseObserver = null;
  /* SnowFX 4.1 离散事件账：seq 取收到的最大单调安全整数，旧代际／重复／乱序／畸形各记一桶（有界计数）。 */
  var EVENT_KINDS = ["success", "error", "retry", "inputPulse", "submitPulse"];
  var eventSeq = 0, eventGen = -1, eventDrops = { stale: 0, seq: 0, shape: 0 };
  var res = zuThemeResCounter();

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function send(type, payload) {
    if (disposed || typeof post !== "function") return;
    var message = { __raxTheme: nonce, dir: "pkg", instance: instanceId, type: type };
    if (payload) Object.keys(payload).forEach(function (key) { message[key] = payload[key]; });
    try { post(message); } catch (e) { /* a dead bridge must not break the instance */ }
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
  function onFirstFrame() {
    if (firstFrameSent || disposed) return;
    firstFrameSent = true;
    if (phase === "mounting") sendStatus("running");
    send("firstFrame", { t: nowMs() });
  }
  /* 跨世界取元素：DOM 节点过不了 postMessage 的结构化克隆（浏览器抛 DataCloneError，mount 根本到不了包）。
   * Core 把实例 id 写在图层／设置槽元素的 data-zu-theme-instance／data-zu-theme-slot 属性上；两个世界共享同一份
   * DOM，这里按 id 查回同一个元素。同世界的调用方（单测）仍可直接给元素。 */
  function byRef(ref, attr) {
    if (!ref) return null;
    if (typeof ref.setAttribute === "function") return ref;
    return /^[0-9a-f]{32}$/.test(String(ref)) ? document.querySelector("[" + attr + '="' + ref + '"]') : null;
  }
  function onMount(msg) {
    if (session) return true;   /* Core 不重复载入：重复 mount 原地吸收 */
    var layer = byRef(msg.layer, "data-zu-theme-instance");
    mode = msg.mode;
    if (mode !== "live" && mode !== "trial" && mode !== "ui") { sendFault("init_failed", "invalid mount mode"); return true; }
    trial = mode === "trial";
    if (!contract.validateSettings(msg.settings) || !msg.runtime ||
        ["adaptive", "balanced", "eco"].indexOf(msg.runtime.quality) < 0 || !Number.isSafeInteger(msg.generation)) {
      sendFault("init_failed", "invalid mount payload");
      return true;
    }
    generation = msg.generation;
    sendStatus("mounting");
    session = zuThemeConnectDocument({ document: document, window: window, generation: generation,
      post: send, layer: layer, settings: msg.settings, runtime: msg.runtime, res: res,
      env: msg.env && typeof msg.env === "object" ? msg.env : null,
      inTrial: function () { return trial; }, onFirstFrame: onFirstFrame });
    if (!session) { sendFault("init_failed", "session unavailable"); return true; }
    /* Core 热换只标记并移除图层，不发 dispose。直接观察本实例的所有权标记，
     * 即使窗口隐藏、图层已离树也能拆掉旧读链。宿主临时摘层不带标记，仍可重挂。 */
    if (layer && typeof layer.hasAttribute === "function" && typeof window.MutationObserver === "function") {
      var onRelease = function () {
        if (layer.hasAttribute("data-zu-theme-released")) dispose("released");
      };
      releaseObserver = new window.MutationObserver(onRelease);
      releaseObserver.observe(layer, { attributes: true, attributeFilter: ["data-zu-theme-released"] });
      onRelease();
    }
    return true;
  }
  function onEnv(msg) {
    if (!session) return true;
    var before = session.env();
    session.setEnv({ busy: msg.busy, mobile: msg.mobile, panelOpen: msg.panelOpen,
      /* SnowFX 4.1：ai 快照只在 Core 能力确认后随 env 到（旧 Core 的 env 没有这个键＝中性）。 */
      ai: msg.ai && typeof msg.ai === "object" && !Array.isArray(msg.ai) ? msg.ai : null });
    var after = session.env();
    if (after.busy !== before.busy) session.workChanged();
    if (after.mobile !== before.mobile) session.invalidate();
    return true;
  }
  /* SnowFX 4.1 离散事件（Core → 包 type "event"）。来源信封已在 handle() 校验；这里校验载荷：
   * version/generation（必须等于 mount 时的当前代）/seq（单调安全整数，重复与乱序丢弃）/kind 白名单，
   * 键数与 kind 长度设上界（载荷大小）。不合格一律丢弃并计数，不重播、不排队。 */
  function onEventMsg(msg) {
    if (!session) { eventDrops.stale++; return true; }   /* 审查 B P3：mount 前到达的事件计入丢弃，不静默吸收 */
    if (msg.version !== 1 || typeof msg.kind !== "string" || EVENT_KINDS.indexOf(msg.kind) < 0 ||
        Object.keys(msg).length > 8 || msg.kind.length > 16) { eventDrops.shape++; return true; }
    if (msg.generation !== generation) { eventDrops.stale++; return true; }
    if (msg.generation !== eventGen) { eventGen = msg.generation; eventSeq = 0; }   /* 审查 A P3-12：换代即重置 seq 基线（Core 侧的 seq 随会话重计） */
    if (!Number.isSafeInteger(msg.seq) || msg.seq < 1 || msg.seq <= eventSeq) { eventDrops.seq++; return true; }
    eventSeq = msg.seq;
    try { session.pushEvent(msg.kind, msg.seq); } catch (e) { }
    return true;
  }
  function onSettings(msg) {
    if (!session) return true;
    if (!contract.validateSettings(msg.settings)) return true;   /* 非法设置丢弃并计数，不动草稿 */
    session.applySettings(msg.settings, msg.runtime);
    return true;
  }
  function onSuspend() {
    if (session) { try { session.suspend(); } catch (e) { } }
    sendStatus("suspended");
    return true;
  }
  function onResume() {
    sendStatus("running");
    if (session) {
      Promise.resolve(session.resume()).then(function (reason) {
        if (!reason) return;
        if (reason === "resume_refused") sendStatus("degraded", reason);
        else { try { session.invalidate(); } catch (e) { } }   /* host_changed 等瞬态：让下一拍重读自愈 */
      }, function () { sendStatus("degraded", "resume_refused"); });
    }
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
      ui = zuThemeCreateSettingsUi({ slot: slot, post: send, contract: contract,
        statsClear: function () { send("statsClear", {}); },
        status: function () { try { return session ? session.status() : null; } catch (e) { return null; } } });
    }
    ui.open({ settings: msg.settings, runtime: msg.runtime, stats: msg.stats });
    return true;
  }
  function handle(data) {
    if (disposed || !data || typeof data !== "object" || Array.isArray(data)) return false;
    if (data.__raxTheme !== nonce || data.dir !== "host" || data.instance !== instanceId) return false;
    data = Object.assign({}, data);   /* 只收纯对象：先浅拷贝再读（spec §9.2） */
    switch (data.type) {
      case "hello": send("ready", { hostApi: 1, version: version }); return true;
      case "mount": return onMount(data);
      case "env": return onEnv(data);
      case "event": return onEventMsg(data);
      case "invalidate": if (session) session.invalidate(); return true;
      case "promote":   /* 试用转正（提交成功）：此后读宿主几何照常尊重遮挡 */
        trial = false; sendStatus("running"); if (session) session.invalidate(); return true;
      case "settings": return onSettings(data);
      case "suspend": return onSuspend();
      case "resume": return onResume();
      case "ui": return onUi(data);
      case "statsView":   /* 统计晚到（Core 先发 ui 再补发）：只回填数字，不重建表单、不动草稿 */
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
  function dispose(reason) {
    if (disposed) return;
    disposed = true;
    phase = "disposed";
    if (releaseObserver) { releaseObserver.disconnect(); releaseObserver = null; }
    if (ui) { try { ui.close(); } catch (e) { } ui = null; }
    if (session) { try { session.dispose(); } catch (e) { } session = null; }
    try {
      window.removeEventListener("message", onMessage);
      if (res) res.add("listeners", -1);
    } catch (e) { }
    /* 诊断钩子按约定保留（本身不算泄漏）：dispose 后 instances=0、其余桶必须全零，供 T24 在
     * 真实宿主里采样拆机后的资源残留。仅在「仍是本实例的钩子」时才允许被卸载路径清场。 */
  }
  try {
    window.addEventListener("message", onMessage);
    if (res) res.add("listeners", 1);
  } catch (e) { sendFault("init_failed", "no window"); }
  /* T24 leak sampling hook: lives only on the isolated world's window, survives dispose and
   * must report all-zero buckets afterwards (the hook itself is not a leak). */
  try {
    var diag = function () {
      var counts = res.all(), st = null;
      try { st = session ? session.status() : null; } catch (e) { st = null; }
      return { instances: disposed ? 0 : 1,
        tickers: counts.tickers || 0, listeners: counts.listeners || 0, textures: counts.textures || 0,
        canvases: counts.canvases || 0, audioContexts: counts.audioContexts || 0, phase: phase,
        scene: st ? st.status : null, sceneReason: st ? st.reason : null, appearance: st ? st.appearance : null,
        dropped: unknownMessages, generation: generation,
        ai: st ? st.ai : null, events: st ? st.events : null,
        eventDrops: { stale: eventDrops.stale, seq: eventDrops.seq, shape: eventDrops.shape } };
    };
    diag.__zuInstance = instanceId;
    window.__raxThemeDiags = window.__raxThemeDiags && typeof window.__raxThemeDiags === "object" ? window.__raxThemeDiags : {};
    window.__raxThemeDiags.snowtale = diag;
    window.__raxThemeDiag = diag;
  } catch (e) { }
  return {
    handle: function (message) {
      try { return handle(message); } catch (e) { sendStatus("degraded", "handler_error"); return false; }
    },
    dispose: function () { dispose("api"); }
  };
}
