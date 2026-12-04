// ===== gateway/20-client.cjs · 一次性网关客户端 =====
// 依据：总纲 §4.2（一次性请求：连接 → 握手 → 请求 → 应答 → 关闭）、§4.1b（connectGateway 签名）、
// 架构分册 §5.7（peer 在途请求得 ECONNRESET → 按 no_owner 处理）。
// 失败映射（任务冻结）：no_owner（连接被拒 / 端点不存在 / 提前关闭）、unauthorized、bad_version、
// busy、stale_generation、timeout。服务级错误（result.error）不抛，随应答对象返回给调用方解释。

function connectGateway(endpoint, opts) {
  var net = require("node:net");
  var endpointStr = String(endpoint || "");
  var auth = typeof opts.auth === "string" ? opts.auth : opts.auth && opts.auth.token;
  var role = opts && opts.role === "mcp" ? "mcp" : "peer";
  var instanceId = String((opts && opts.instanceId) || "mkt-gw-client");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 10000;

  var socket = null;
  var closed = false; // 终态：出错或已 close()
  var used = false; // 一次性：首个 request 结算后即关闭
  var helloResult = null;
  var helloPromise = null;
  var deadlineTimer = null;
  var startedAt = Date.now();
  var buf = Buffer.alloc(0);
  var phase = "connecting"; // connecting | handshake | request | done
  var pendingRequest = null;
  var reqCounter = 0;

  function gwFail(code, message) {
    return mktGwProtocolError(code, message || code);
  }

  function clearDeadline() {
    if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
  }

  function armDeadline() {
    clearDeadline();
    var remain = timeoutMs - (Date.now() - startedAt);
    if (remain <= 0) remain = 1;
    deadlineTimer = setTimeout(function () {
      deadlineTimer = null;
      terminate(gwFail("timeout", "gateway deadline exceeded"));
    }, remain);
    if (typeof deadlineTimer.unref === "function") deadlineTimer.unref();
  }

  function terminate(err) {
    if (closed) return;
    closed = true;
    phase = "done";
    clearDeadline();
    if (socket) {
      socket.removeAllListeners("data");
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      try { socket.destroy(); } catch (e) { /* 已关 */ }
      socket = null;
    }
    if (pendingRequest) {
      var p = pendingRequest;
      pendingRequest = null;
      p.reject(err);
    }
    if (pendingHelloReject && !helloResult) {
      var hr = pendingHelloReject;
      pendingHelloReject = null;
      hr(err);
    }
  }

  function mapConnectError(err) {
    // macOS 实测：残留 socket → ECONNREFUSED；普通文件/目录 → ENOTSOCK；不存在 → ENOENT。
    // 这些都是「明确的网关不可达」→ no_owner；ECONNRESET/EPIPE（owner 中途死亡）同族（§5.7）。
    var code = err && err.code;
    return gwFail("no_owner", "gateway endpoint unavailable (" + String(code || "unknown") + ")");
  }

  function parseServerLine(lineStr, kind) {
    var obj;
    try { obj = JSON.parse(lineStr); } catch (e) { return { __bad: true }; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { __bad: true };
    return obj;
  }

  function onData(chunk) {
    if (closed || phase === "done") return;
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    var idx = buf.indexOf(0x0a);
    if (idx === -1) {
      var limit = phase === "handshake" || phase === "connecting" ? MKT_GW_HANDSHAKE_MAX_BYTES : MKT_GW_RESPONSE_MAX_BYTES;
      if (buf.length > limit) terminate(gwFail("no_owner", "gateway sent an oversized frame"));
      return;
    }
    var line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    var text;
    try { text = mktGwDecodeUtf8(line); } catch (e) { return terminate(gwFail("no_owner", "gateway sent a non-utf8 frame")); }
    var msg = parseServerLine(text);
    if (msg.__bad) return terminate(gwFail("no_owner", "gateway sent a malformed frame"));
    if (phase === "handshake") {
      if (msg.ok === true && typeof msg.generation === "number") {
        helloResult = { ok: true, generation: msg.generation, instanceId: typeof msg.instanceId === "string" ? msg.instanceId : "" };
        phase = "request";
        if (pendingHelloResolve) {
          var r = pendingHelloResolve;
          pendingHelloResolve = null;
          r(helloResult);
        }
        return;
      }
      var hsErr = typeof msg.error === "string" && (msg.error === "unauthorized" || msg.error === "bad_version" || msg.error === "busy") ? msg.error : "no_owner";
      return terminate(gwFail(hsErr, "gateway handshake rejected: " + String(msg.error || "unknown")));
    }
    if (phase === "request" && pendingRequest) {
      var p = pendingRequest;
      pendingRequest = null;
      phase = "done";
      if (msg.error && msg.error.code === "stale_generation") {
        var se = gwFail("stale_generation", "owner generation changed");
        p.reject(se);
      } else {
        p.resolve({ id: msg.id, generation: msg.generation, result: mktGwHasOwn(msg, "result") ? msg.result : undefined, error: mktGwHasOwn(msg, "error") ? msg.error : null });
      }
      close();
      return;
    }
    // 未预期的行：忽略（一次性协议不应出现）
  }

  var pendingHelloResolve = null;
  var pendingHelloReject = null;

  function hello() {
    if (helloResult) return Promise.resolve(helloResult);
    if (helloPromise) return helloPromise;
    helloPromise = new Promise(function (resolve, reject) {
      if (typeof auth !== "string" || auth.length === 0) return reject(gwFail("unauthorized", "no auth material"));
      var s;
      try { s = net.connect(endpointStr); } catch (e) { return reject(mapConnectError(e)); }
      socket = s;
      phase = "handshake";
      armDeadline();
      s.on("error", function (err) {
        if (helloResult) return;
        reject(mapConnectError(err));
        terminate(mapConnectError(err));
      });
      s.on("connect", function () {
        try {
          s.write(mktGwEncodeLine({ v: MKT_GW_PROTOCOL_V, auth: auth, role: role, instanceId: instanceId }));
        } catch (e) {
          reject(mapConnectError(e));
          terminate(mapConnectError(e));
        }
      });
      s.on("data", onData);
      s.on("close", function () {
        if (!helloResult && !closed) {
          var err = gwFail("no_owner", "gateway closed before handshake reply");
          reject(err);
          terminate(err);
        }
      });
      pendingHelloResolve = resolve;
      pendingHelloReject = reject;
    });
    helloPromise.then(function () {}, function () {});
    return helloPromise;
  }

  function request(req) {
    if (used) return Promise.reject(gwFail("cancelled", "one-shot client already used"));
    used = true;
    return hello().then(function (hs) {
      return new Promise(function (resolve, reject) {
        if (closed || !socket) return reject(gwFail("no_owner", "connection closed"));
        var action = req && req.action === "health" ? "health" : "query";
        var line = {
          id: req && typeof req.id === "string" && req.id.length <= 128 ? req.id : "r" + ++reqCounter,
          generation: typeof req.generation === "number" ? req.generation : hs.generation,
          action: action,
        };
        if (action === "query") line.query = req && req.query;
        if (role !== "mcp" && req && Number.isFinite(req.leaseMs)) line.leaseMs = req.leaseMs;
        pendingRequest = { resolve: resolve, reject: reject };
        armDeadline();
        try { socket.write(mktGwEncodeLine(line)); } catch (e) {
          pendingRequest = null;
          reject(mapConnectError(e));
          close();
        }
      });
    });
  }

  function close() {
    if (closed) return;
    if (pendingRequest) {
      var p = pendingRequest;
      pendingRequest = null;
      phase = "done";
      p.reject(gwFail("cancelled", "client closed before reply"));
    }
    terminate(gwFail("cancelled", "client closed"));
  }

  return {
    hello: hello,
    request: request,
    close: close,
    get closed() { return closed; },
  };
}
