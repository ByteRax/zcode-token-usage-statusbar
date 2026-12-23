  // ── 从宿主的正常发送发现远控连接；不替换 WebSocket 构造器 ──
  var sendHook = null;
  var NativeWorker = null, PatchedWorker = null, NativeSW = null, PatchedSW = null;
  function safeUrl(value) {
    try {
      var url = new URL(String(value), location.href);
      if (["http:", "https:", "ws:", "wss:"].indexOf(url.protocol) < 0) return "[非网络 URL]";
      return url.protocol + "//" + url.host + url.pathname;
    } catch (e) { return "[URL 不可解析]"; }
  }
  function installSendHook() {
    try {
      var Constructor = window.WebSocket, proto = Constructor.prototype;
      var descriptor = Object.getOwnPropertyDescriptor(proto, "send");
      var urlGetter = Object.getOwnPropertyDescriptor(proto, "url")?.get;
      if (typeof descriptor?.value !== "function" || typeof urlGetter !== "function") return;
      var inspected = new WeakSet();
      var hook = new Proxy(descriptor.value, {
        apply(target, socket, args) {
          var result = Reflect.apply(target, socket, args);
          try {
            if (!active || disposed || sendHook?.hook !== hook || inspected.has(socket)) return result;
            var url = new URL(Reflect.apply(urlGetter, socket, []));
            if (url.origin === "wss://zcode.z.ai" && url.pathname === RELAY_URL_HINT) {
              if (socket.readyState !== Constructor.OPEN) return result;
              attachRelay(socket);
            }
            /* 已接入的连接不能因发送失败被清退后又获得新的顺序代际。 */
            inspected.add(socket);
          } catch (e) { /* 旁路识别失败不能改变宿主 send 的结果。 */ }
          return result;
        },
      });
      Object.defineProperty(proto, "send", { ...descriptor, value: hook });
      sendHook = { proto, descriptor, hook };
    } catch (e) { /* 安装失败由调试面板显示。 */ }
  }
  function installHooks() {
    installSendHook();
    /* Worker 包装仅用于调试诊断，正式版不额外挂钩。 */
    if (DEBUG_BUILD) {
      try {
        var WorkerConstructor = window.Worker;
        NativeWorker = WorkerConstructor;
        if (typeof NativeWorker === "function") {
          PatchedWorker = function (url, opts) {
            stats.workers++; stats.lastWorkerUrl = safeUrl(url);
            return opts === undefined ? new WorkerConstructor(url) : new WorkerConstructor(url, opts);
          };
          PatchedWorker.prototype = NativeWorker.prototype;
          window.Worker = PatchedWorker;
        }
      } catch (e) {}
      try {
        var SharedConstructor = window.SharedWorker;
        NativeSW = SharedConstructor;
        if (typeof NativeSW === "function") {
          PatchedSW = function (url, opts) {
            stats.sharedWorkers++; stats.lastWorkerUrl = safeUrl(url);
            return opts === undefined ? new SharedConstructor(url) : new SharedConstructor(url, opts);
          };
          PatchedSW.prototype = NativeSW.prototype;
          window.SharedWorker = PatchedSW;
        }
      } catch (e) {}
    }
  }
  function removeHooks() {
    var send = sendHook;
    sendHook = null;
    try {
      if (send && Object.getOwnPropertyDescriptor(send.proto, "send")?.value === send.hook) {
        Object.defineProperty(send.proto, "send", send.descriptor);
      }
    } catch (e) {}
    try { if (PatchedWorker && window.Worker === PatchedWorker) window.Worker = NativeWorker; } catch (e) {}
    try { if (PatchedSW && window.SharedWorker === PatchedSW) window.SharedWorker = NativeSW; } catch (e) {}
  }
  try { stats.ranAt = document.readyState + "@" + new Date().toTimeString().slice(0, 8); } catch (e) {}
