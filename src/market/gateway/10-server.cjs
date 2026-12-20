// ===== gateway/10-server.cjs · 网关服务端（UDS；引擎本阶段只在 POSIX 上运行，架构分册 §5.8） =====
// 依据：总纲 §4.2、架构分册 §6.3/§6.4。一个连接只处理一次握手和一次请求，应答后关闭；
// 并发 ≤8（第 9 个立即 busy）、每连接空闲 5s 关、快拒计数、优雅关闭排空在途 ≤500ms。
// 关闭后不留下任何句柄与定时器；本片不做 owner 选举，也不 unlink 端点文件（那是 lifecycle 的职责，
// 见架构分册 §5.4：只有选举六步与失去所有权后的自清理允许动端点文件）。

function mktCreateGateway(deps) {
  var net = require("node:net");
  var service = deps.service;
  var endpoint = String(deps.endpoint || "");
  var log = deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var now = typeof deps.now === "function" ? deps.now : Date.now;
  var authMaterial = deps.auth;
  var token = typeof authMaterial === "string" ? authMaterial : authMaterial && authMaterial.token;
  var ownerInstanceId = deps.instanceId != null ? String(deps.instanceId) : (authMaterial && authMaterial.instanceId) || "";
  // 当前代际：lifecycle 传入 getGeneration()；缺省回退 service 上的只读视图
  var getGeneration =
    typeof deps.getGeneration === "function"
      ? deps.getGeneration
      : function () {
          if (service && typeof service.generation === "function") return service.generation();
          if (service && typeof service.generation === "number") return service.generation;
          return 0;
        };
  // 每次 accept 新连接批前的 owner 自证钩子（架构分册 §5.4）：返回 false → 立即停听
  var onAccept = typeof deps.onAccept === "function" ? deps.onAccept : null;
  // 测试可注入更短空闲窗；生产用冻结值
  var idleMs = Number.isFinite(deps.idleMs) && deps.idleMs > 0 ? Math.floor(deps.idleMs) : MKT_GW_IDLE_CLOSE_MS;

  var server = null;
  var listenState = "idle"; // idle | listening | closed
  var closing = false;
  var closeWaiter = null;
  var sockets = new Set();
  var abandoned = false;
  var stats = {
    accepted: 0,
    connections: 0,
    handshakeOk: 0,
    requests: 0,
    busy: 0,
    unauthorized: 0,
    bad_version: 0,
    bad_frame: 0,
    frame_too_large: 0,
    stale_generation: 0,
    response_too_large: 0,
    idle_closed: 0,
    aborted: 0,
    rejected: 0,
  };

  function touchStats(key) {
    stats[key] = (stats[key] || 0) + 1;
  }

  // ---- 单连接状态机 ----
  function armIdle(conn) {
    if (conn.idleTimer) clearTimeout(conn.idleTimer);
    conn.idleTimer = setTimeout(function () {
      conn.idleTimer = null;
      if (conn.done) return;
      touchStats("idle_closed");
      destroyConn(conn);
    }, idleMs);
    if (typeof conn.idleTimer.unref === "function") conn.idleTimer.unref();
  }

  function clearConnTimers(conn) {
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    if (conn.finTimer) { clearTimeout(conn.finTimer); conn.finTimer = null; }
  }

  function detachConn(conn) {
    clearConnTimers(conn);
    if (sockets.has(conn.socket)) {
      sockets.delete(conn.socket);
      stats.connections = sockets.size;
    }
    if (conn.ac) {
      conn.ac.abort();
      conn.ac = null;
      touchStats("aborted");
    }
    if (closeWaiter && closeWaiter.trySettle) closeWaiter.trySettle(); // 排空后结算关停
  }

  function destroyConn(conn) {
    conn.done = true;
    detachConn(conn);
    try { conn.socket.destroy(); } catch (e) { /* 已关 */ }
  }

  // 快拒：计数 + 可选一行应答 + 立即销毁（§6.3）
  function failFast(conn, kind, replyLine) {
    touchStats(kind);
    touchStats("rejected");
    if (replyLine) {
      try { conn.socket.write(replyLine); } catch (e) { /* destroy 兜底 */ }
    }
    destroyConn(conn);
  }

  function replyAndClose(conn, lineBuf) {
    if (conn.done) return;
    conn.done = true;
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    try { conn.socket.end(lineBuf); } catch (e) { destroyConn(conn); return; }
    // 客户端不读时避免悬挂：有限时窗后强拆（unref，结算即清）
    conn.finTimer = setTimeout(function () {
      conn.finTimer = null;
      try { conn.socket.destroy(); } catch (e) { /* 已关 */ }
    }, idleMs);
    if (typeof conn.finTimer.unref === "function") conn.finTimer.unref();
  }

  function handleHandshake(conn, lineBuf) {
    var text;
    try { text = mktGwDecodeUtf8(lineBuf); } catch (e) { return failFast(conn, "bad_frame"); }
    var hs = mktGwParseHandshake(text);
    if (!hs.ok) {
      if (hs.error === "bad_version") return failFast(conn, "bad_version", mktGwEncodeLine(mktGwHandshakeError("bad_version")));
      return failFast(conn, "bad_frame");
    }
    if (!mktGwAuthEqual(hs.auth, token)) {
      // 拒绝时证知自己持有认证材料而不透露它：proof = HMAC(认证材料, 握手里的 instanceId 当 nonce)。
      // 客户端（哑认证握手）据此先核对服务端身份、再决定要不要交出认证材料（00-wire mktGwOwnerProof）
      return failFast(conn, "unauthorized", mktGwEncodeLine(mktGwHandshakeError("unauthorized", { proof: mktGwOwnerProof(token, hs.instanceId) })));
    }
    conn.role = hs.role;
    stats.handshakeOk++;
    conn.phase = "request";
    conn.limit = MKT_GW_REQUEST_MAX_BYTES;
    try { conn.socket.write(mktGwEncodeLine(mktGwHandshakeOk(getGeneration(), ownerInstanceId))); } catch (e) { destroyConn(conn); }
  }

  function sendResult(conn, id, generation, result) {
    var okLine = mktGwEncodeLine(mktGwRequestOk(id, generation, result));
    if (!mktGwLineFits(okLine)) {
      touchStats("response_too_large");
      touchStats("rejected");
      // 应答超 2MB：安全拒绝，回小错误帧（§6.1 应答上限）
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(id, generation, "invalid_data", "response too large")));
    }
    stats.requests++;
    replyAndClose(conn, okLine);
  }

  async function handleRequest(conn, lineBuf) {
    conn.phase = "replying";
    var generation = getGeneration();
    var text;
    try { text = mktGwDecodeUtf8(lineBuf); } catch (e) {
      return failFast(conn, "bad_frame", mktGwEncodeLine(mktGwRequestError("", generation, "invalid_data", "bad_frame")));
    }
    var req = mktGwParseRequest(text);
    if (!req.ok) {
      return failFast(conn, "bad_frame", mktGwEncodeLine(mktGwRequestError(req.id || "", generation, "invalid_data", "bad_frame")));
    }
    if (req.generation !== generation) {
      touchStats("stale_generation");
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, "stale_generation", "generation mismatch")));
    }
    var perm = mktGwCheckPermission(conn.role, req.action, req.query);
    if (perm) {
      touchStats("rejected");
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, perm.code, perm.message)));
    }
    if (req.action === "health") {
      var snap;
      try { snap = await service.health(); } catch (e) {
        return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, (e && e.code) || "unavailable", (e && e.message) || "health failed")));
      }
      // 与 lifecycle 的 health() 同口径：服务层快照的 generation 是服务自己的计数，对外报选举代际
      return sendResult(conn, req.id, generation, mktGwOwnerHealthView(
        Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), ownerInstanceId, statsSnapshot()));
    }
    // query（配置写 / 凭据写 / 订阅 / 通知动作在协议层不存在，§4.2）
    var leaseMs = mktGwEffectiveLeaseMs(conn.role, req.leaseMs);
    conn.ac = new AbortController();
    var result;
    try {
      result = await service.query(req.query, { leaseMs: leaseMs, signal: conn.ac.signal });
    } catch (e) {
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, (e && e.code) || "unavailable", (e && e.message) || "query failed")));
    } finally {
      conn.ac = null;
    }
    if (conn.done) return; // 连接已断（结果按在途中止丢弃）
    sendResult(conn, req.id, generation, result);
  }

  function drain(conn) {
    if (conn.done || conn.processing) return;
    var idx = conn.buf.indexOf(0x0a);
    if (idx === -1) {
      if (conn.buf.length > conn.limit) failFast(conn, "frame_too_large");
      return;
    }
    var line = conn.buf.slice(0, idx);
    conn.buf = conn.buf.slice(idx + 1);
    if (line.length > conn.limit) return failFast(conn, "frame_too_large");
    if (conn.phase === "handshake") {
      handleHandshake(conn, line);
    } else if (conn.phase === "request") {
      conn.processing = true;
      Promise.resolve(handleRequest(conn, line)).catch(function (e) {
        try { if (typeof log.error === "function") log.error(mktScrubText("gateway request handler error: " + ((e && e.message) || e))); } catch (e2) { /* 日志记不下不影响收尾 */ }// 诊断与 listen 的监听器同一口径：按方法验能力、异常就地隔离，收尾不被日志拖住
        destroyConn(conn);
      }).then(function () {
        conn.processing = false;
        if (!conn.done && conn.buf.length > 0) drain(conn); // 请求后多余数据在 onData 拦截，此处兜底
      });
    }
  }

  function onData(conn, chunk) {
    if (conn.done) return;
    // 应答期再收到数据 = 违反一次性协议（§4.2）
    if (conn.phase === "replying") return failFast(conn, "bad_frame");
    armIdle(conn);
    conn.buf = conn.buf.length === 0 ? chunk : Buffer.concat([conn.buf, chunk]);
    drain(conn);
  }

  function attach(socket) {
    var conn = { socket: socket, phase: "handshake", buf: Buffer.alloc(0), limit: MKT_GW_HANDSHAKE_MAX_BYTES, idleTimer: null, finTimer: null, ac: null, role: null, done: false, processing: false };
    sockets.add(socket);
    stats.accepted++;
    stats.connections = sockets.size;
    armIdle(conn);
    socket.on("data", function (chunk) { onData(conn, chunk); });
    socket.on("error", function () { destroyConn(conn); });
    socket.on("close", function () { destroyConn(conn); });
  }

  function onConnection(socket) {
    if (closing) { try { socket.destroy(); } catch (e) { /* 已关 */ } return; }
    if (onAccept) {
      var ok = false;
      try { ok = onAccept() !== false; } catch (e) { ok = false; }
      if (!ok) {
        // owner 自证失败：不再收新连接，进入关停序（§5.4）
        try { socket.destroy(); } catch (e2) { /* 已关 */ }
        startClose(MKT_GW_CLOSE_GRACE_MS);
        return;
      }
    }
    if (sockets.size >= MKT_GW_MAX_CONNECTIONS) {
      touchStats("busy");
      touchStats("rejected");
      socket.on("error", function () {});
      try { socket.end(mktGwEncodeLine(mktGwHandshakeError("busy"))); } catch (e) { try { socket.destroy(); } catch (e2) { /* 已关 */ } }
      // busy 应答后立即关闭：FIN 已发，限时兜底强拆（不进 sockets 集合，无空闲定时器）
      var busyTimer = setTimeout(function () { try { socket.destroy(); } catch (e3) { /* 已关 */ } }, 1000);
      if (typeof busyTimer.unref === "function") busyTimer.unref();
      return;
    }
    attach(socket);
  }

  // ---- 生命周期 ----
  function listen() {
    return new Promise(function (resolve, reject) {
      if (listenState === "listening") return resolve();
      if (!server) {
        server = net.createServer(onConnection);
        server.on("error", function (err) {
          var code = (err && err.code) || "";
          // 端点被占是选举里预期的一步：上一实例退出时留下的 socket 文件还在，先撞上、六步清理后重绑
          // （lifecycle/00-owner §5.5），由下面 once 的 onErr 交给选举处理。每次启动都按 error 报一行是噪声。本监听器先于 once 的 onErr 执行，诊断不得打断选举：
          // （2026-12-19 本机每次启动一条 gateway server error: EADDRINUSE，1ms 后自愈当选）。保留方法接收者（拆出来调会丢 this）、按方法验能力（缺 warn／error 静默跳过）、日志器自身异常就地隔离——否则 emit 把异常抛回 libuv 的 nextTick 发射点（进程级未捕获异常），onErr 收不到原始 listen 错误。
          try {
            if (code === "EADDRINUSE" || code === "EEXIST") {
              if (typeof log.warn === "function") log.warn(mktScrubText("gateway server error: " + (code || err.message || err)));
            } else if (typeof log.error === "function") {
              log.error(mktScrubText("gateway server error: " + (code || err.message || err)));
            }
          } catch (e) { /* 日志记不下不影响错误传递 */ }
        });
      }
      var onErr = function (err) {
        listenState = "idle";
        reject(err);
      };
      server.once("error", onErr);
      server.listen(endpoint, function () {
        server.removeListener("error", onErr);
        listenState = "listening";
        closing = false;
        resolve();
      });
    });
  }

  function destroyAll() {
    var list = Array.from(sockets);
    for (var i = 0; i < list.length; i++) {
      try { list[i].destroy(); } catch (e) { /* 已关 */ }
    }
  }

  // 关停序（§6.4）：停 accept → 等在途应答 ≤grace → 其余 destroy → server.close。
  // 结算条件 = server 句柄已关 且 连接集合已排空（detachConn 里会计数并触发复查），
  // 保证 close() 结算时在途调用已被 abort、'close' 处理已跑完，不留半结算状态。
  function startClose(grace) {
    if (closing && closeWaiter) return closeWaiter.promise;
    closing = true;
    var st = { done: false, serverClosed: false, graceTimer: null };
    var promise = new Promise(function (resolve) {
      st.resolve = resolve;
    });
    closeWaiter = { promise: promise };
    var trySettle = function () {
      if (st.done || !st.serverClosed || sockets.size > 0) return;
      st.done = true;
      if (st.graceTimer) { clearTimeout(st.graceTimer); st.graceTimer = null; }
      closeWaiter = null;
      listenState = "closed";
      st.resolve();
    };
    closeWaiter.trySettle = trySettle;
    if (!server || listenState !== "listening") {
      st.serverClosed = true;
      destroyAll();
      trySettle();
      return promise;
    }
    st.graceTimer = setTimeout(function () { destroyAll(); }, Math.max(0, grace));
    if (typeof st.graceTimer.unref === "function") st.graceTimer.unref();
    try {
      server.close(function () {
        st.serverClosed = true;
        trySettle();
      });
    } catch (e) {
      st.serverClosed = true;
      destroyAll();
      trySettle();
    }
    return promise;
  }

  function close(opts) {
    var grace = opts && Number.isFinite(opts.drainMs) ? Math.max(0, Math.floor(opts.drainMs)) : MKT_GW_CLOSE_GRACE_MS;
    return startClose(grace);
  }

  // 被取代时的退场（架构分册 §5.4）：不调用 server.close()——libuv 会按绑定时的路径名 unlink，删掉继任者
  // 绑在同一路径的 socket。只停止接受连接、拆掉全部连接、unref；监听句柄随进程退出回收（每个网关实例
  // 最多遗留一个）。没在监听的网关照常走关停序。
  function abandon() {
    if (!server || listenState !== "listening") return startClose(0);
    abandoned = true;
    listenState = "abandoned";
    destroyAll();
    try { server.removeAllListeners("connection"); } catch (e) { /* 尽力 */ }
    try { if (typeof server.unref === "function") server.unref(); } catch (e2) { /* 尽力 */ }
    return Promise.resolve();
  }

  function statsSnapshot() {
    var out = {};
    var keys = Object.keys(stats);
    for (var i = 0; i < keys.length; i++) out[keys[i]] = stats[keys[i]];
    out.connections = sockets.size;
    out.listening = listenState === "listening";
    out.abandoned = abandoned;
    return out;
  }

  return {
    listen: listen,
    close: close,
    abandon: abandon,
    stats: statsSnapshot,
    get endpoint() { return endpoint; },
    get listening() { return listenState === "listening"; },
  };
}
