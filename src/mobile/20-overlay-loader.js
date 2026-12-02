  /* 分片、顺序与能力均属于同一 socket，不跨连接拼接或继承。 */
  var fragMap = new Map();
  var relaySockets = [], relayStates = new Map();
  var overlayReady = false, overlayDispose = null;
  var activeSource = null, activeSourceEpoch = 0, nextSourceEpoch = 0;
  var readyUntil = 0, DATA_TTL_MS = 30000;
  var pendingFrame = emptyFrame("waiting");
  var OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;

  function emptyFrame(state, body) {
    var target = body && body.target && body.target.taskId || "";
    return { session: {}, recent: [], mine: validId(target) ? target : "", mobile: {
      taskId: validId(target) ? target : "", binding: body && validBinding(body.binding) ? body.binding : "",
      scopeKind: body && (body.scopeKind === "local" || body.scopeKind === "remote") ? body.scopeKind : "", state: state,
    } };
  }
  function fragSweep(now) {
    fragMap.forEach(function (parts, ws) {
      parts.forEach(function (entry, key) { if (now - entry.t > 60000) parts.delete(key); });
      if (!parts.size) fragMap.delete(ws);
    });
    /* 沿用既有 heartbeat，不额外注册计时器；公告与无效帧均不能续数据寿命。 */
    if (expireReady(now) && active && !disposed) deliverFrame();
  }
  /* ready 帧过期降级与交付复检共用的不可用空帧：按目标三元组现算，换键清缓存与
   * 空态渲染由 __zusageUpdate/render 的既有链承接。 */
  function unavailableFrame(mobile) {
    return emptyFrame("unavailable", { target: { taskId: mobile.taskId },
      binding: mobile.binding, scopeKind: mobile.scopeKind });
  }
  function expireReady(now) {
    if (pendingFrame.mobile.state !== "ready" || !readyUntil || now <= readyUntil) return false;
    pendingFrame = unavailableFrame(pendingFrame.mobile);
    readyUntil = 0;
    return true;
  }
  function record(value) { return !!value && typeof value === "object" && !Array.isArray(value); }
  function validId(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value); }
  function validBinding(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value); }
  /* wire 不得包含真实工作区身份或远端目标；空兼容字段不构成身份。深度超限拒绝。 */
  function hasPrivateIdentity(value, depth) {
    if (!value || typeof value !== "object") return false;
    if (depth > 32) return true;
    return Object.keys(value).some(function (key) {
      if ((key === "workspace_identity" || key === "workspaceIdentity" || key === "remote_target" || key === "remoteTarget") &&
          value[key] !== undefined && value[key] !== null && value[key] !== "") return true;
      return hasPrivateIdentity(value[key], depth + 1);
    });
  }
  function validTarget(body) {
    return record(body.target) && validId(body.target.taskId) && body.mine === body.target.taskId &&
      validBinding(body.binding) && (body.scopeKind === "local" || body.scopeKind === "remote");
  }
  function frameKind(body) {
    if (hasPrivateIdentity(body, 0)) return "";
    if (body.state === "unavailable") {
      return validTarget(body) && body.snap === undefined && body.chips === undefined && body.bySession === undefined ? "unavailable" : "";
    }
    if (body.state !== undefined && body.state !== "ready") return "";
    /* 旧版只有 chips；不从格式化字符串倒推假统计。 */
    if (body.snap === undefined && (Array.isArray(body.chips) || record(body.bySession))) {
      if (body.target !== undefined && (!record(body.target) || !validId(body.target.taskId) ||
          (body.mine !== undefined && body.mine !== body.target.taskId))) return "";
      if (body.scopeKind !== undefined && body.scopeKind !== "local" && body.scopeKind !== "remote") return "";
      return "upgrade";
    }
    if (!validTarget(body) || !record(body.snap)) return "";
    var snap = body.snap, target = body.target.taskId;
    if (!record(snap.session) || snap.session.sid !== target || !Array.isArray(snap.recent) || snap.recent.length !== 1 ||
        !record(snap.recent[0]) || snap.recent[0].sid !== target || (snap.mine !== undefined && snap.mine !== target)) return "";
    if (body.scopeKind === "remote") {
      if (snap.session.remote !== true || snap.recent[0].remote !== true) return "";
    } else if (snap.remote || snap.session.remote || snap.recent[0].remote) return "";
    return "ready";
  }
  function handleFrameBytes(bytes, ws, order) {
    if (!active || disposed) return;
    try {
      var reader = new Reader(bytes), header = reader.deserialize();
      if (!Array.isArray(header) || header[0] !== 204) return;
      stats.decoded++;
      if (header[1] !== MAGIC_ID) return;
      var body = reader.deserialize();
      if (!record(body) || body.zm !== 1) return;
      stats.magicFrames++;
      /* 公告不推进数据水位，也不刷新有效数据时间。 */
      if (typeof body.zuUpCap === "number" || typeof body.cfgGen === "number") noteDownlink(body, ws);
      var kind = frameKind(body), now = Date.now();
      if (!kind || (kind === "ready" && (!Number.isFinite(body.ts) || body.ts <= 0 || now - body.ts > DATA_TTL_MS)) ||
          !acceptDataOrder(ws, order)) return;
      stats.lastTs = now;
      readyUntil = kind === "ready" ? Math.min(now, body.ts) + DATA_TTL_MS : 0;
      if (kind === "ready") {
        pendingFrame = Object.assign({}, body.snap, { mine: body.target.taskId, mobile: {
          taskId: body.target.taskId, binding: body.binding, scopeKind: body.scopeKind, state: body.state || "ready",
        } });
      } else pendingFrame = emptyFrame(kind, body);
      deliverFrame();
      renderDebug();
    } catch (e) {
      stats.errors++; stats.lastError = "frame: " + e.message;
      renderDebug();
    }
  }
  function handleWsMessage(ev) {
    if (!active || disposed || typeof ev.data !== "string") return;
    var env;
    try { env = JSON.parse(ev.data); } catch (e) { return; }
    var payload = env && env.type === "data" && env.payload;
    if (!payload || payload.zcode_type !== "rpc-frame") return;
    var ws = ev.currentTarget || ev.target;
    if (!relayStates.has(ws)) return;
    stats.relayFrames++;
    var now = Date.now();
    if (fragMap.size) fragSweep(now);
    var order = { bridge: typeof payload.bridgeSessionId === "string" ? payload.bridgeSessionId : "",
      seq: Number.isSafeInteger(payload.messageSeq) && payload.messageSeq >= 0 ? payload.messageSeq :
        (Number.isSafeInteger(payload.seq) && payload.seq >= 0 ? payload.seq : null) };
    var state = relayStates.get(ws);
    /* 已被有效数据替代的连接或桥不再积累残片；纯公告从不推进这些水位。 */
    if (state.sourceEpoch < activeSourceEpoch || state.retiredBridges.has(order.bridge)) return;
    var count = payload.fragmentCount, index = payload.fragmentIndex;
    if (!Number.isInteger(count) || count < 1 || count > 256 || !Number.isInteger(index) || index < 0 || index >= count ||
        typeof payload.dataBase64 !== "string" || !payload.dataBase64) return;
    if (count > 1) {
      if (order.seq === null) return;
      var key = order.bridge + ":" + order.seq;
      var parts = fragMap.get(ws);
      if (!parts) { parts = new Map(); fragMap.set(ws, parts); }
      var entry = parts.get(key);
      if (!entry) { entry = { n: count, parts: new Array(count), t: now }; parts.set(key, entry); }
      if (entry.n !== count) return;
      if (!entry.parts[index]) {
        try { entry.parts[index] = base64ToBytes(payload.dataBase64); } catch (e) { parts.delete(key); return; }
      }
      var got = 0, total = 0;
      for (var q = 0; q < entry.parts.length; q++) {
        if (entry.parts[q]) { got++; total += entry.parts[q].length; }
      }
      if (total > 4 * 1024 * 1024) { parts.delete(key); return; }
      if (got === count) {
        parts.delete(key);
        if (!parts.size) fragMap.delete(ws);
        var all = new Uint8Array(total), off = 0;
        for (var i = 0; i < entry.parts.length; i++) { all.set(entry.parts[i], off); off += entry.parts[i].length; }
        handleFrameBytes(all, ws, order);
      }
      return;
    }
    try { handleFrameBytes(base64ToBytes(payload.dataBase64), ws, order); }
    catch (e) { stats.errors++; stats.lastError = "base64 decode failed"; renderDebug(); }
  }
  function acceptDataOrder(ws, order) {
    var state = relayStates.get(ws);
    if (!state || state.sourceEpoch < activeSourceEpoch || state.retiredBridges.has(order.bridge)) return false;
    var previous = state.dataSeq.get(order.bridge);
    if (order.seq === null ? previous !== undefined : previous !== undefined && order.seq <= previous) return false;
    /* 只有完整、有效且新鲜的数据能切换桥，seq 从新桥自己的起点重新计。 */
    if (state.currentBridge !== order.bridge) {
      if (state.currentBridge !== null) state.retiredBridges.add(state.currentBridge);
      state.currentBridge = order.bridge;
      state.dataSeq.clear();
      fragMap.delete(ws);
    }
    if (state.sourceEpoch > activeSourceEpoch) {
      activeSourceEpoch = state.sourceEpoch;
      relayStates.forEach(function (other, socket) {
        if (other.sourceEpoch < activeSourceEpoch) fragMap.delete(socket);
      });
    }
    activeSource = ws;
    if (order.seq !== null) state.dataSeq.set(order.bridge, order.seq);
    return true;
  }

  /* ---------- v497 平台适配交付（specs/statusbar-cross-platform-architecture.md A 阶段） ----------
   * 远控页面已实现的功能清单；未登记的 ID 按 overlay 侧注册表判定后恒为不支持（隐藏）。
   * 本端 functions 与桌面 overlay 经脚本节点临时属性交付：appendChild 同步执行 overlay，
   * 启动时从 document.currentScript 取走并校验，本函数在 finally 移除临时属性与节点。
   * 依赖脚本管理器的执行环境——真实远控页面验收前，该接线按待验证处理（构建回归只锁
   * 源码形态）；若页面隔离导致节点属性不可读，回退方案见规格 A 阶段接线条款。 */
  var ZU_MOBILE_FEATURES = ["mobileScriptLink"];   /* B 阶段：推送管理（manageRelayPush）未在本端实现 */
  function zuMobileSupportsFeature(id) { return ZU_MOBILE_FEATURES.indexOf(id) >= 0; }

  /* ---------- v498 C 阶段平台函数（specs/statusbar-cross-platform-architecture.md） ----------
   * 四个接口的手机实现，与 supportsFeature 一起经 loadOverlay 的 functions 对象交付；
   * 缺失任一按 A 阶段 fail-closed 处理（overlay 侧必需清单校验）。 */

  /* prepareFrame(frame) → frame|null：交付前帧复检。只取中继接收器已验收且仍有效的帧——
   * handleFrameBytes 已按 frameKind/acceptDataOrder/数据 TTL 验收并写入 pendingFrame，
   * expireReady 到期即降级为不可用帧；这里防御非 deliverFrame 链路的畸形结构（无效返回
   * null，overlay 丢弃本帧、保持既有等待/不可用口径），交付时已过有效窗口的 ready 帧
   * 不再丢帧：先 expireReady(Date.now()) 同步登记态（真实链路里 pendingFrame 一并降级），
   * 再置 readyUntil=0，按本帧 mobile 三元组现算 unavailable 空帧交付（与 expireReady 共用
   * unavailableFrame；直注入链 pendingFrame 与入参可能不同步，故不读 pendingFrame）——
   * __zusageUpdate 换键清上一目标缓存、render 走既有 scopeKey 清理，条面立即转不可用
   * 空态。换目标（taskId/binding/scopeKind）的缓存清理分工：本端登记的接收资源（残片表、
   * 桥水位、有效窗口）在帧验收链 acceptDataOrder/removeRelay 收敛；overlay 闭包内的远端
   * 缓存由 __zusageUpdate 移动分支按 mobileContext 键自行执行，本函数不重复清理。历史
   * 明细缺失时保持缺失：移动帧永不粘性回填 speed_history/speed_days（粘性变量在 overlay
   * 启动时已按移动模式置空，移动路径不写），有效帧原样返回。 */
  function zuMobilePrepareFrame(d) {
    if (!record(d) || !record(d.mobile)) return null;
    if (d.mobile.state === "ready") {
      if (!record(d.session) || !Array.isArray(d.recent)) return null;
      if (readyUntil && Date.now() > readyUntil) {
        expireReady(Date.now());
        readyUntil = 0;
        return unavailableFrame(d.mobile);
      }
    }
    return d;
  }

  /* selectView(frame, pane) → view：目标核对与选数。pane 是这条状态条当前所属的聊天上下文
   * （{sid, pid}）。沿用原 mobileContext 的目标核对规则（taskId/binding/scopeKind 格式
   * 校验、页面聊天已切换立即转等待、ready 帧唯一目标行完整性 fail-closed），从已验证的
   * 中继帧选唯一目标行和投影里的今日量；同帧可供多次渲染。返回 {state, scopeKey, session,
   * today, mobile, pickedSid}：空态 session/today 为 null（数值 0 原样保留在 session 内），
   * scopeKey 供界面在换聊天或换绑定时清理旧明细，mobile 供既有空态/精简判断消费。 */
  function zuMobileSelectView(d, pane) {
    var sid = pane && typeof pane.sid === "string" ? pane.sid : "";
    var m = d && d.mobile, out = { taskId: "", binding: "", scopeKind: "", state: "waiting", row: null };
    function miss() {
      return { state: out.state,
        scopeKey: JSON.stringify([sid || out.taskId, out.taskId, out.binding, out.scopeKind, out.state]),
        session: null, today: null, mobile: out, pickedSid: sid || out.taskId };
    }
    if (!m || typeof m !== "object" || Array.isArray(m)) return miss();
    var id = /^[A-Za-z0-9_-]{1,128}$/;
    out.taskId = typeof m.taskId === "string" && id.test(m.taskId) ? m.taskId : "";
    out.binding = typeof m.binding === "string" && id.test(m.binding) ? m.binding : "";
    out.scopeKind = m.scopeKind === "local" || m.scopeKind === "remote" ? m.scopeKind : "";
    out.state = ["ready", "waiting", "unavailable", "upgrade"].indexOf(m.state) >= 0 ? m.state : "unavailable";
    /* 页面聊天已切换：立即转等待，绝不借上一目标的数据。 */
    if (sid && sid !== out.taskId && !(out.state === "upgrade" && m.taskId === "")) {
      out.state = "waiting";
      return miss();
    }
    if (out.state !== "ready") return miss();
    var rows = d.recent, row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (d.error || !out.taskId || !out.binding || !out.scopeKind || d.mine !== out.taskId ||
        !d.session || d.session.sid !== out.taskId || !row || row.sid !== out.taskId ||
        row.workspace_identity !== undefined || row.remote_target !== undefined ||
        (out.scopeKind === "remote" ? row.remote !== true : !!row.remote) || row.remote_error || row.remote_missing) {
      out.state = "unavailable";
      return miss();
    }
    out.row = row;
    var picked = sid || out.taskId;
    return { state: "ready",
      scopeKey: JSON.stringify([picked, out.taskId, out.binding, out.scopeKind, out.state]),
      session: row, today: d.today, mobile: out, pickedSid: picked };
  }

  /* publishPaneDemand(panes)：手机实现留空——查询目标由可信桌面窗口和 live 桥决定，
   * 聊天切换只影响本页对收到数据的选择，不向任何桌面泵发布关注集合。 */
  function zuMobilePublishPaneDemand() {}

  /* startLiveSpeed(pane, onChange) → stop：流式估速入口的手机实现。中继投影帧的 avg_tps
   * 等可用数据走普通快照路径显示，本端不绑页面 store、不启动桌面心跳，返回空清理函数；
   * 桌面桥绑定数与新增心跳数应为零（tests/overlay-mobile-context.test.cjs）。 */
  function zuMobileStartLiveSpeed() { return function zuMobileStopLiveSpeed() {}; }
  /* 唯一 UI 的源码随油猴脚本构建固定；激活前显式启用远控快照上下文。 */
  function loadOverlay() {
    if (overlayReady || !active || disposed || !document.body) return;
    var host = document.head || document.documentElement;
    if (!host) return;
    var script = document.createElement("script");
    try {
      window.__zusageMobileMode = true;
      /* 远控页面只读取统计；即使页面残留桌面状态，也不授予配置推送的能力。 */
      window.__zusagePluginState = Object.assign({}, window.__zusagePluginState, {
        mobileRelayEnabled: false, mobileRelaySupported: false,
      });
      script.textContent = OVERLAY_CODE;
      /* 本代平台函数先于执行挂载；overlay 取走后此处的引用即失效，改清单只影响新代。
       * C 阶段起 functions 含四个取数/速度接口（overlay 侧必需清单校验，见 00 分片 zuPlat）。 */
      script.__zusagePlatformApi = { apiVersion: 1, functions: {
        supportsFeature: zuMobileSupportsFeature,
        prepareFrame: zuMobilePrepareFrame,
        selectView: zuMobileSelectView,
        publishPaneDemand: zuMobilePublishPaneDemand,
        startLiveSpeed: zuMobileStartLiveSpeed,
        onDisplayPrefsChanged: zuMobileDisplayPrefsChanged,
      } };
      host.appendChild(script);
      if (!(window.__zusageOverlay && typeof window.__zusageUpdate === "function")) throw new Error("overlay not active");
      overlayReady = true;
      overlayDispose = window.__zusageDispose;
    } catch (e) {
      stats.errors++; stats.lastError = "overlay: " + e.message;
    } finally {
      try { if (script.__zusagePlatformApi) delete script.__zusagePlatformApi; } catch (eDel) { }
      if (script.parentNode) script.parentNode.removeChild(script);
    }
  }
  function deliverFrame() {
    expireReady(Date.now());
    loadOverlay();
    if (!overlayReady) return;
    try { window.__zusageUpdate(pendingFrame); }
    catch (e) { stats.errors++; stats.lastError = "overlay update: " + e.message; }
  }
  function stopDesktopOverlay() {
    if (overlayReady && window.__zusageDispose === overlayDispose && typeof overlayDispose === "function") {
      try { overlayDispose(); } catch (e) {}
    }
    overlayReady = false;
    overlayDispose = null;
  }
  function readOverlayPrefs() {
    function get(key, fallback) { try { var value = localStorage.getItem(key); return value === null ? fallback : value; } catch (e) { return fallback; } }
    var show = {};
    try { show = JSON.parse(get("zusage3.show", "{}")); } catch (eShow) { show = {}; }
    if (!show || typeof show !== "object" || Array.isArray(show)) show = {};
    if (!zuMobileSupportsFeature("gitStatus")) delete show.git;
    if (!zuMobileSupportsFeature("systemStatus")) delete show.sysmon;
    return { show: JSON.stringify(show), theme: get("zusage3.theme", "default"), just: get("zusage3.barJust", "between"),
      lang: get("zusage3.lang", "zh"), cnNum: get("zusage3.cnNum", "1"), forceKmb: get("zusage3.forceKmb", "0") };
  }
  function syncDisplayPrefs(retry) {
    if (!active || disposed || !relayStates.size) return;
    var snapshot = JSON.stringify(readOverlayPrefs()), now = Date.now();
    relayStates.forEach(function (state, ws) {
      if (state.sentPrefs !== snapshot) sendConfig(0, ws);
      else if (retry && state.sent > state.ack && now - state.sentAt > 30000) sendConfig(state.sent, ws);
    });
  }
  function zuMobileDisplayPrefsChanged() { syncDisplayPrefs(false); }
  function noteDownlink(body, ws) {
    var state = relayStates.get(ws);
    if (!state) return;
    var serverGen = Number.isSafeInteger(body.cfgGen) && body.cfgGen >= 0 ? body.cfgGen : null;
    if (typeof body.zuUpCap === "number" && isFinite(body.zuUpCap) && body.zuUpCap >= 2) {
      var firstCap = !state.capAt || Date.now() - state.capAt > 45000;
      state.capAt = Date.now();
      if (firstCap) {
        if (serverGen !== null) state.ack = serverGen;
        sendConfig(0, ws);
        return;
      }
    }
    if (!state.capAt || serverGen === null) return;
    if (serverGen < state.ack) {
      state.ack = serverGen;
      sendConfig(0, ws);
    } else if (serverGen > state.ack) { state.ack = serverGen; renderDebug(); }
  }
  function sendConfig(gen, onlyWs) {
    if (!active || disposed) return false;
    var sent = 0;
    for (var i = relaySockets.length - 1; i >= 0; i--) {
      var ws = relaySockets[i], state = relayStates.get(ws);
      if (onlyWs && ws !== onlyWs) continue;
      if (!state || !state.capAt || Date.now() - state.capAt > 45000) continue;
      var nextGen = gen > 0 ? gen : Math.max(state.sent, state.ack) + 1;
      var currentPrefs = readOverlayPrefs();
      var frame = JSON.stringify({ type: "data", payload: {
        zcode_type: "rpc-frame", zuUp: 2, bridgeSessionId: "zusage-uplink", zuCfg: { gen: nextGen, prefs: currentPrefs },
      } });
      try {
        if (ws.readyState === 1) {
          ws.send(frame); sent++; state.sent = Math.max(state.sent, nextGen); state.sentAt = Date.now();
          state.sentPrefs = JSON.stringify(currentPrefs);
        } else if (ws.readyState > 1) removeRelay(ws);
      } catch (e) { removeRelay(ws); }
    }
    if (sent) renderDebug();
    return sent > 0;
  }
  function attachRelay(ws) {
    if (!active || disposed || !ws || ws.readyState > 1 || relayStates.has(ws)) return;
    var state = { capAt: 0, sent: 0, ack: 0, sentAt: 0, dataSeq: new Map(),
      currentBridge: null, retiredBridges: new Set(), sourceEpoch: ++nextSourceEpoch,
      onClose: function () { removeRelay(ws); } };
    relaySockets.push(ws);
    relayStates.set(ws, state);
    ws.addEventListener("close", state.onClose);
    ws.addEventListener("message", handleWsMessage);
    stats.wsOpened++;
  }
  function removeRelay(ws, preserveSocket) {
    var state = relayStates.get(ws);
    var index = relaySockets.indexOf(ws); if (index >= 0) relaySockets.splice(index, 1);
    relayStates.delete(ws);
    fragMap.delete(ws);
    try {
      ws.removeEventListener("message", handleWsMessage);
      if (state) ws.removeEventListener("close", state.onClose);
      var list = window.__zmWSList;
      if (!preserveSocket && Array.isArray(list)) {
        var position = list.indexOf(ws); if (position >= 0) list.splice(position, 1);
      }
    } catch (e) {}
    if (activeSource === ws) {
      activeSource = null;
      readyUntil = 0;
      pendingFrame = emptyFrame("waiting");
      if (active) deliverFrame();
    }
  }
  function lateAttachRelays() {
    var list = window.__zmWSList;
    if (!Array.isArray(list)) return;
    list.slice().forEach(function (ws) {
      try {
        if (ws && ws.readyState <= 1) attachRelay(ws);
        else removeRelay(ws);
      } catch (e) {}
    });
  }
