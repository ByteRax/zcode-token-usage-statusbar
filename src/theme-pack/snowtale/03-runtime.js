/* Per-document theme transition coordinator. No resources are acquired at load. */
function zuThemeRuntime(opts) {
  var registry = opts.registry, broker = opts.broker, generation = opts.generation;
  var Controller = opts.AbortController, pending = null, active = null, serial = 0, latestRevision = -1, latestConfig = null;
  var state = { requested: null, effective: null, status: "disabled", reason: null };
  var geometryState = null;
  /* 3.0 场景状态迁移：捕获的是带版本的信封 { version, themeId, config, settings, value }。同一主题下设置／运行档位
   * 变了，新 run 照常接手这份状态（高度场、伙伴、铲雪车、进度都是模拟对象里的活状态）并原位套用新设置；换了主题、
   * 版本不认得、或改了只在构造时生效的设置（provider 的 rebuildKeys）才从零重建。坐标变了由 provider 的
   * setGeometry 按列重叠重采样（质量守恒），不在这里做。 */
  var STATE_VERSION = 1;
  function captureGeometry(run) {
    if (!run || run.closed || typeof run.provider.geometryState !== "function") return;
    try { geometryState = { version: STATE_VERSION, themeId: run.themeId, config: run.config, settings: run.settings, value: run.provider.geometryState() }; }
    catch (e) { geometryState = null; }
  }
  function adoptable(retained, themeId, def, settings) {
    if (!retained || retained.version !== STATE_VERSION || retained.themeId !== themeId || !retained.value) return false;
    var keys = def.rebuildKeys || [];
    var prev = retained.settings || {};
    for (var i = 0; i < keys.length; i++) if (JSON.stringify(prev[keys[i]]) !== JSON.stringify(settings[keys[i]])) return false;
    return true;
  }
  function release(run, reason) {
    if (!run || run.closed) return;
    run.closed = true;
    run.controller.abort();
    try { if (run.provider && typeof run.provider.dispose === "function") run.provider.dispose(reason); } catch (e) { /* isolate provider faults */ }
    run.scope.close();
    while (run.leases.length) { try { broker.release(run.leases.pop()); } catch (e) { /* continue releasing */ } }
  }
  function shutdown(reason) {
    captureGeometry(active);
    /* 失焦／隐藏／被遮挡只是"暂时看不见"，几何没有变：保留高度场、雪球、雪人和伙伴状态，
     * 回到窗口时继续同一场雪。只有真正的几何变化或显式拆机才丢弃。 */
    var keepsGeometry = reason === "resize" || reason === "geometry" || reason === "blur" ||
      reason === "focus" || reason === "hidden" || reason === "visibility" || reason === "covered" ||
      /* "structure"/"text"/"scroll"/"work" are host DOM mutations; the next read() re-publishes
       * geometry and setGeometry migrates snow by semantic key. Retiring here would reset snow on
       * every React re-render (Popover, status text, scrolling). */
      reason === "structure" || reason === "text" || reason === "scroll" || reason === "work" || reason === "external" ||
      /* watch_unavailable＝监看失联（宿主换掉工作区根等）：协调器带退避重挂，与 structure 同属暂态，
       * 场景状态跟着走到下一次挂载（换了窗格时由 setGeometry 按列重叠重采样）。这一支是同族防御：
       * 2026-12-24 真机定位到的「打开模型列表雪堆清空」直接原因在 reader（见 05-host.js），不是这里。 */
      reason === "watch_unavailable" || reason === "budget_probe";
    if (!keepsGeometry) geometryState = null;
    serial++;
    release(pending, reason || "shutdown"); pending = null;
    release(active, reason || "shutdown"); active = null;
    state.effective = null; state.status = "disabled"; state.reason = reason || null;
  }
  async function reconcile(config, host) {
    if (!config || !Number.isSafeInteger(config.revision) || config.revision < latestRevision || typeof config.activeThemeId !== "string") return { ok: false, reason: "invalid_config" };
    var themeId = config.activeThemeId;
    state.requested = themeId;   /* 要的是哪个外观先记下：后面哪一步回绝（宿主不可用、主题不认识），状态里都如实显示「要的是它」 */
    if (!host || host.visible !== true || host.focused !== true) {
      /* Covered / hidden / blurred: keep the live scene and only suspend painting. Snow,
       * buddies and the GPU resources survive so uncovering resumes with no blink. */
      if (active && !active.closed) {
        try { if (typeof active.provider.suspend === "function") active.provider.suspend(); } catch (e) { }
        state.effective = themeId; state.status = "suspended"; state.reason = "host_unavailable";
        return { ok: false, reason: "host_unavailable", suspended: true };
      }
      captureGeometry(active);
      serial++; release(pending, "host_unavailable"); pending = null;
      release(active, "host_unavailable"); active = null;
      state.effective = null; state.status = "suspended"; state.reason = "host_unavailable";
      return { ok: false, reason: state.reason };
    }
    var resolved = registry.resolve(themeId, host);
    if (!resolved.ok) {
      serial++; release(pending, resolved.reason); pending = null;
      release(active, resolved.reason); active = null;
      state.effective = null; state.status = "failed"; state.reason = resolved.reason;
      return resolved;
    }
    var def = resolved.provider, signature, configSignature, hostCopy, settingsCopy, runtimeCopy;
    try {
      hostCopy = JSON.parse(JSON.stringify(host));
      settingsCopy = JSON.parse(JSON.stringify(config.settings));
      runtimeCopy = config.runtime === undefined ? { quality: "adaptive" } : JSON.parse(JSON.stringify(config.runtime));
      if (!runtimeCopy || typeof runtimeCopy !== "object" || Array.isArray(runtimeCopy) || Object.keys(runtimeCopy).length !== 1 ||
          ["adaptive", "balanced", "eco"].indexOf(runtimeCopy.quality) < 0) throw new Error("invalid runtime");
      function canonical(value) {
        if (Array.isArray(value)) return value.map(canonical);
        if (value && typeof value === "object") {
          var sorted = Object.create(null);
          Object.keys(value).sort().forEach(function (key) { sorted[key] = canonical(value[key]); });
          return sorted;
        }
        return value;
      }
      configSignature = JSON.stringify([themeId, canonical(settingsCopy), runtimeCopy]);
      signature = JSON.stringify([themeId, canonical(settingsCopy), runtimeCopy, hostCopy]);
    } catch (e) { return { ok: false, reason: "invalid_config" }; }
    function hostOnlyChange() {
      /* Same theme + same settings: only host-derived fields moved. Tear nothing down; migrate
       * geometry in place so transient Popover/dialog/protected-zone changes never reset snow. */
      if (!active || active.closed || active.signature === signature) return false;
      if (active.config !== configSignature) return false;
      /* Lease-affecting fields still need a full reconcile (interaction channel may be acquired
       * or released; the provider must be remounted with the correct leases). */
      /* B6：appearance 不在此列——两个后端都有 setAppearance/updateHost 热换路径，把纯外观变化
       * 打进重挂会重建 simulation（积雪/车辆/伙伴全部重来）。真正的租约字段（交互通道/能力/预算
       * 限制）变化仍然整组重配。 */
      if (active.host.budgetLimited !== hostCopy.budgetLimited || active.host.reduceMotion !== hostCopy.reduceMotion ||
          JSON.stringify(active.host.capabilities) !== JSON.stringify(hostCopy.capabilities) ||
          JSON.stringify(active.host.channels) !== JSON.stringify(hostCopy.channels)) return false;
      if (typeof active.provider.updateHost !== "function") return false;
      try {
        if (active.provider.updateHost(hostCopy) !== true) return false;   /* A02-04：拒绝→hostOnlyChange 为假→落穿整组重挂（C4 既有回落语义） */
      } catch (e) { return false; }
      active.signature = signature;
      active.host = hostCopy;
      if (state.status === "suspended" && typeof active.provider.resume === "function") {
        var resumedOk = true;
        try { resumedOk = active.provider.resume() !== false; } catch (e) { resumedOk = false; }
        if (!resumedOk) { state.status = "degraded"; state.reason = "resume_refused"; return false; }   /* A02-04：resume 被后端拒绝＝后端无法继续服务 */
      }
      if (state.status !== "degraded") { state.status = "ready"; state.reason = null; }
      return true;
    }
    function hostCurrent() {
      try { return typeof opts.isCurrent === "function" && opts.isCurrent(hostCopy, generation) === true; }
      catch (e) { return false; }
    }
    function hostChanged(run) {
      serial++;
      release(run, "host_changed");
      release(pending, "host_changed"); pending = null;
      release(active, "host_changed"); active = null;
      state.effective = null; state.status = "suspended"; state.reason = "host_changed";
      return { ok: false, reason: "host_changed" };
    }
    if (!hostCurrent()) return hostChanged(null);
    try { if (!def.validateSettings(settingsCopy)) throw new Error("invalid settings"); }
    catch (e) { return { ok: false, reason: "invalid_config" }; }
    if (config.revision === latestRevision && configSignature !== latestConfig) return { ok: false, reason: "revision_conflict" };
    /* 在用实例马上要被同主题的新配置替换：先从它身上取最新的状态（比上一次 shutdown／revoke 时留下的新） */
    if (active && !active.closed && active.themeId === themeId) captureGeometry(active);
    var retained = geometryState; geometryState = null;
    var ticket = ++serial;
    release(pending, "superseded"); pending = null;
    state.requested = themeId;
    latestRevision = config.revision; latestConfig = configSignature;
    if (active && active.signature === signature) {
      if (state.status === "suspended" && typeof active.provider.resume === "function") {
        var resumedOk = true;
        try { resumedOk = active.provider.resume() !== false; } catch (e) { resumedOk = false; }
        if (!resumedOk) { state.status = "degraded"; state.reason = "resume_refused"; return { ok: false, reason: "resume_refused" }; }   /* A02-04：拒绝即走失败路径（重挂回落） */
        state.status = "ready"; state.reason = null;
      }
      if (state.status !== "degraded") { state.status = "ready"; state.reason = null; }
      return { ok: true, degraded: state.status === "degraded" };
    }
    if (hostOnlyChange()) return { ok: true, degraded: state.status === "degraded" };
    /* Same signature after a suspend: just resume painting. */
    if (active && !active.closed && active.signature === signature && typeof active.provider.resume === "function") {
      var resumedOk2 = true;
      try { resumedOk2 = active.provider.resume() !== false; } catch (e) { resumedOk2 = false; }
      if (!resumedOk2) { state.status = "degraded"; state.reason = "resume_refused"; return { ok: false, reason: "resume_refused" }; }   /* A02-04 */
      state.status = "ready"; state.reason = null;
      return { ok: true };
    }
    var run = { scope: zuThemeResourceScope(), controller: new Controller(), provider: null, closed: false, leases: [] };
    pending = run;
    function current() { return ticket === serial && !run.closed && !run.controller.signal.aborted; }
    function revoke(reason) {
      if (run.closed) return;
      /* 2.1 R1a-02：engine_hot_swap 的重建同样必须捕获几何——revoke 后 geometryState 已被
         下一轮 reconcile 清空的时序下，不捕获＝积雪/铲车/雪橇从零重播（AD-1 契约）。
         SnowFX 5.2 R4.2（P1-02）：GPU 上下文持续丢失的受控回退（context_lost_timeout → Canvas2D）同属后端更换，
         旧写法不在名单里，回退一次雪景就从零重长；宿主没变、模拟与后端无关，照 AD-1 捕获。 */
      if ((reason === "host_changed" || reason === "engine_hot_swap" || reason === "context_lost_timeout") && active === run && typeof run.provider.geometryState === "function") {
        try { geometryState = { version: STATE_VERSION, themeId: run.themeId, config: run.config, settings: run.settings, value: run.provider.geometryState() }; }
        catch (e) { geometryState = null; }
      }
      serial++;
      if (pending === run) pending = null;
      if (active === run) active = null;
      release(run, reason || "revoked");
      state.effective = null; state.status = "suspended"; state.reason = reason || "revoked";
    }
    function degrade(reason) {
      if (run.closed || active !== run) return false;
      var hasInteraction = run.leases.some(function (token) { return token.channel === "interaction"; });
      if (hasInteraction) {
        try {
          if (typeof run.provider.suspendInteraction !== "function" || run.provider.suspendInteraction() !== true) {
            revoke("interaction_suspend_failed"); return false;
          }
        } catch (e) { revoke("interaction_suspend_failed"); return false; }
      }
      for (var d = run.leases.length - 1; d >= 0; d--) {
        if (run.leases[d].channel === "interaction") {
          var released = false;
          try { released = broker.release(run.leases[d]) === true; } catch (e) { }
          if (!released) { revoke("lease_release_failed"); return false; }
          run.leases.splice(d, 1);
        }
      }
      state.status = "degraded"; state.reason = reason || "degraded";
      return true;
    }
    try {
      run.provider = def.create();
      if (!run.provider || typeof run.provider.prepare !== "function" || typeof run.provider.mount !== "function" || typeof run.provider.dispose !== "function") throw new Error("invalid provider");
      await run.provider.prepare({ scope: run.scope, generation: generation }, settingsCopy, run.controller.signal);
      if (!current()) { release(run, "superseded"); return { ok: false, reason: "superseded" }; }
      var hostValid = hostCurrent();
      if (!current()) { release(run, "superseded"); return { ok: false, reason: "superseded" }; }
      if (!hostValid) return hostChanged(run);
      captureGeometry(active);
      release(active, "replaced"); active = null; state.effective = null;
      for (var i = 0; i < def.manifest.channels.length; i++) {
        if ((hostCopy.budgetLimited === true || hostCopy.reduceMotion === true) && def.manifest.channels[i] === "interaction") continue;   /* 静态画面（预算受限／减少动态效果）不占交互通道 */
        var lease = broker.acquire(def.manifest.channels[i], themeId, generation, revoke);
        if (!lease.ok) throw new Error("lease_busy");
        run.leases.push(lease.token);
      }
      await run.provider.mount({ scope: run.scope, generation: generation, signal: run.controller.signal, host: hostCopy, runtime: runtimeCopy, revoke: revoke, degrade: degrade,
        geometryState: adoptable(retained, themeId, def, settingsCopy) ? retained.value : null });
      if (!current()) { release(run, "superseded"); return { ok: false, reason: "superseded" }; }
      hostValid = hostCurrent();
      if (!current()) { release(run, "superseded"); return { ok: false, reason: "superseded" }; }
      if (!hostValid) return hostChanged(run);
      pending = null; run.signature = signature; run.config = configSignature; run.settings = settingsCopy; run.themeId = themeId; run.host = hostCopy; active = run;
      state.effective = themeId; state.status = "ready"; state.reason = null;
      if (hostCopy.budgetLimited === true) {
        state.status = "degraded"; state.reason = "budget_long_frame";
        return { ok: true, degraded: true };
      }
      return { ok: true };
    } catch (e) {
      release(run, "failed");
      if (!current() && ticket !== serial) return { ok: false, reason: "superseded" };
      if (pending === run) pending = null;
      if (!active) state.effective = "builtin.native";
      state.status = "failed"; state.reason = e && e.message === "lease_busy" ? "lease_busy" : "mount_failed";
      return { ok: false, reason: state.reason };
    }
  }
  function status() {
    var result = { requested: state.requested, effective: state.effective, status: state.status, reason: state.reason };
    if (active && !active.closed && typeof active.provider.diagnostics === "function") {
      try { result.liveBudget = active.provider.diagnostics(); } catch (e) { result.liveBudget = null; }
    }
    return result;
  }
  /* Host mutation (scroll/typing/React re-render): keep the live scene and keep painting.
   * Nothing to do here; the next reconcile() hot-updates geometry via provider.updateHost().
   * Covered (modal) is handled by reconcile()'s host-unavailable branch, which suspends
   * painting without disposing. */
  function park(reason) {
    /* covered/blur/hidden: stop painting but keep textures, height fields and buddies alive. */
    if (reason && ["covered", "blur", "hidden", "visibility"].indexOf(reason) >= 0 &&
        active && !active.closed && typeof active.provider.suspend === "function") {
      var parkedOk = true;
      try { parkedOk = active.provider.suspend() !== false; } catch (e) { parkedOk = false; }
      /* 2.1 A02-04（C4 口径）：后端拒绝暂停＝仍在 paints——状态如实保持非 suspended 并回 false */
      if (!parkedOk) { state.reason = reason + "_refused"; return false; }
      state.status = "suspended"; state.reason = reason;
    }
    return true;
  }
  return { reconcile: reconcile, shutdown: shutdown, park: park, status: status };
}
