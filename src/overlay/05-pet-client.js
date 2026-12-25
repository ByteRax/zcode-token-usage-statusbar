/* ZCode Pet v2 · 渲染端库客户端单例（specs/pet-library.md，实现合同 §10.1，E）
 * 仿 05-project-icons-store.js：主进程是唯一真值，本单例经 pluginRequest 只做探测与受限动作，
 * 快照经 window.__zusagePetLib 推送更新（12 分片挂载；revision 单调去重，旧代丢弃）。
 * 能力判定：pushPluginState 缺 petLibrary 旗标、unknown action 回执或 kind:"unavailable"
 * 都判 supported=false —— 入口隐藏、不再发请求（单飞 + 缓存，入口打开可 force 重探一次
 * 覆盖「冷文件刚重启」）。图集走 pet-lib-get-asset + kind:"chunk"/"chunk-end" 分块推送，
 * 收齐后重组为 Blob 并按 key:sha256 缓存（≤3 份 LRU）；有 WebCrypto 时复核 sha256，
 * 不符丢弃并回报 hash_mismatch。渲染端不解析命令、不生成 URL、不写 localStorage 第二真值。
 * 顶层零副作用（只有 var/function 声明与文档级单例赋值；推送挂载由 12 分片做）；
 * 动作 30s 超时兜底（resolve/install 由 progress 推送续命；窗口隐藏时挂起计时、恢复可见重计 30s）；探测不带看门定时器（见 probe）；stale() 自卫；
 * 迟到回执、热重载旧代、dispose 后的一切回调一律丢弃。新定时器与临时监听结算即清 + unref。
 * 订阅事件：fn({kind:"view"|"config"|"progress"|"ready"|"suspend"|"pc4-config"|…, ...})。
 * Pet 3.0 追加：`request(action, payload, done, ms)` 供闭包内其它分片发起同前缀受限动作（ms=0 无看门，仅限
 * 开机即发的被动读/上报）；推送 kind "bhv"/"notify" 原样透传为 fn({kind, protocol, …帧内字段})——字段平铺在
 * 顶层、与本客户端其它推送同约定（smart-pet-config.md（git 历史） §3、smart-pet-quota-notify.md（git 历史） §3）。
 * PC4 V2 追加（CONTRACT_LOCK §5，协议握手 D17）：pc4{Handshake,Get,Patch,Sleep,Grant,Ack,Event,State,
 * Weather*,Chat*} 包装器全部走 pet-lib-pc4-* action 名（复用 inject-main 既有 pet-lib 前缀路由）；握手回执
 * protocol!==2 / ok=false 归一成 {ok:false,error:"protocol_mismatch"}（业务错误原样透传）给 runtime 判定
 * 停用态；pc4Get/pc4Patch 成功回执与 protocol:2 "pc4-config" 推送统一吸收进 V2 视图缓存（pc4View()）；
 * 其余 protocol:2 pc4-* 帧原样透传给订阅者；在途回执按 pc4Gen 防重生（dispose 换代后旧回执一律丢弃，
 * 等待者按 disposed 结算）。V1 行为 action（pet-lib-bhv-*）的消费者已随 V1 行为分片删除（X14）。
 */
var zuPetClient = (function () {
  var st = {
    supported: null,        // true/false/null（null=尚未探测成功或超时未定）
    probed: false, probing: false, probeAt: 0,
    packages: [],           // pkg 快照（合同 §5 形状，主进程权威）
    libRevision: 0, cfgRevision: 0, totalBytes: 0, libState: "ok",
    config: null,           // config 快照（合同 §5）
    caps: null,             // {maxVisible,maxPackages,maxTotalBytes}
    tasks: {},              // taskId -> {phase, received, total, at}（≤16，最旧驱逐）
    subs: [], waits: [],    // waits: 在途请求的超时看门（progress 推送统一续命）
    pendingAssets: {},      // "key:sha256" -> {ck, key, sha256, mime, total, received, parts, timer, waiters, ready, paused}
    assetCache: {},         // "key:sha256" -> {blob, at}
    disposed: false, readyNotified: false, suspended: false,
    /* PC4 V2：握手/视图缓存与在途回执记账（pc4Gen 换代防重生；dispose 全清） */
    pc4Gen: 0, pc4Pending: [],
    pc4View: null, pc4Revision: -1, pc4Caps: null, pc4HandshakeOk: false, pc4BootGreetDone: false,
  };
  var ASSET_CACHE_MAX = 3;
  var TASKS_MAX = 16;
  var visHandler = null;

  function nowMs() { try { return Date.now(); } catch (e) { return 0; } }

  function isHidden() {
    try {
      if (typeof document === "undefined" || !document) return false;
      if (document.hidden === true) return true;
      if (typeof document.visibilityState === "string" && document.visibilityState !== "visible") return true;
    } catch (e) { }
    return false;
  }

  function canWatchVis() {
    return typeof document !== "undefined" && !!document &&
      typeof document.addEventListener === "function" &&
      typeof document.removeEventListener === "function";
  }

  function detachVis() {
    if (!visHandler) return;
    var fn = visHandler;
    visHandler = null;
    try { if (typeof document !== "undefined" && document && typeof document.removeEventListener === "function") document.removeEventListener("visibilitychange", fn); } catch (e) { }
  }

  function anyPaused() {
    for (var i = 0; i < st.waits.length; i++) if (st.waits[i].paused && !st.waits[i].settled) return true;
    var ids = Object.keys(st.pendingAssets);
    for (var j = 0; j < ids.length; j++) if (st.pendingAssets[ids[j]].paused) return true;
    return false;
  }

  function attachVis() {
    if (visHandler || !canWatchVis()) return;
    visHandler = function () {
      if (dead()) { detachVis(); return; }
      if (isHidden()) return;
      detachVis();
      var ws = st.waits.slice();
      for (var i = 0; i < ws.length; i++) {
        if (ws[i].paused && !ws[i].settled) { ws[i].paused = false; ws[i].bump(); }
      }
      var ids = Object.keys(st.pendingAssets);
      for (var j = 0; j < ids.length; j++) {
        var p = st.pendingAssets[ids[j]];
        if (p && p.paused) { p.paused = false; armAssetTimer(p); }
      }
      syncSuspended();
    };
    try { document.addEventListener("visibilitychange", visHandler); } catch (e) { visHandler = null; }
  }

  function syncSuspended() {
    var on = !st.disposed && anyPaused();
    if (on) attachVis();
    else detachVis();
    if (on !== st.suspended) {
      st.suspended = on;
      if (!dead()) notify("suspend", { on: on });
    }
  }

  function notify(kind, extra) {
    var msg = { kind: kind };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) msg[k] = extra[k];
    for (var i = 0; i < st.subs.length; i++) {
      try { st.subs[i](msg); } catch (e) { }
    }
  }

  function dead() { return st.disposed || (typeof stale === "function" && stale()); }

  /* 超时看门：结算即清 timer；progress 推送对全部在途看门 bump（续命）。窗口隐藏时挂起不判
   * 失败，监听一次 visibilitychange 并在恢复可见后重新计满 ms；超时/回执只结算一次。 */
  function startWait(done, ms) {
    var w = { timer: null, settled: false, paused: false };
    function detach() {
      var at = st.waits.indexOf(w);
      if (at >= 0) st.waits.splice(at, 1);
    }
    function arm() {
      if (w.timer && typeof clearTimeout === "function") clearTimeout(w.timer);
      w.timer = null;
      if (w.settled || dead()) return;
      if (isHidden() && canWatchVis()) {
        w.paused = true;
        syncSuspended();
        return;
      }
      w.paused = false;
      w.timer = setTimeout(function () {
        if (w.settled) return;
        w.timer = null;
        if (dead()) { w.settle(); return; }
        if (isHidden() && canWatchVis()) {
          w.paused = true;
          syncSuspended();
          return;
        }
        w.settled = true;
        w.paused = false;
        detach();
        syncSuspended();
        done({ ok: false, error: "timeout" });
      }, ms);
      if (w.timer && typeof w.timer.unref === "function") w.timer.unref();
    }
    w.settle = function () {
      if (w.settled) return false;
      w.settled = true;
      w.paused = false;
      detach();
      if (w.timer && typeof clearTimeout === "function") clearTimeout(w.timer);
      w.timer = null;
      syncSuspended();
      return true;
    };
    w.bump = function () { if (!w.settled) { arm(); syncSuspended(); } };
    st.waits.push(w);
    arm();
    return w;
  }

  function request(action, payload, done, ms) {
    /* ms === 0：无看门——给「开机即发、无人等回执」的被动读/上报用（行为配置首读、通知状态首查、等待确认上报）。
     * 带看门的请求会在浮层 dispose 后留下最长 30s 的定时器，违反「dispose 后零残留」的生命周期契约
     * （v554 开机探测同款先例）；代价是主进程不回时不下结论，由各门面按自己的拍判定重发。 */
    /* PC4 V2 协议门（D17）：pet-lib-pc4-* 一律由本客户端盖 protocol:2（协调器对缺失/不一致的帧
     * 回 protocol_mismatch 并停用表现；V1 动作不带此字段，键白名单也不含它）。调用方显式带
     * protocol 时不覆盖（聊天载荷构造层已盖的以它为准）。 */
    var reqBody = payload;
    if (typeof action === "string" && action.indexOf("pet-lib-pc4-") === 0 &&
        !(reqBody && reqBody.protocol !== undefined)) {
      reqBody = Object.assign({ protocol: 2 }, reqBody || {});
    }
    if (ms === 0) { requestNoWait(action, reqBody, done); return; }
    var w = startWait(done, ms || 30000);
    try {
      pluginRequest(action, reqBody, function (res) {
        if (!w.settle()) return;   // 已超时/已结算/旧代/dispose：迟到回执丢弃
        if (dead()) return;
        done(res || { ok: false, error: "bad-reply" });
      });
    } catch (e) {
      if (w.settle() && !dead()) done({ ok: false, error: "timeout" });
    }
  }

  /* 无看门请求：只给开机探测用。客户端是文档级单例，浮层实例的 __zusageDispose 不会清它的
   * 定时器——开机探测若带 8s 看门，实例销毁后就留下 2 个定时器，违反「dispose 后零残留」的
   * 生命周期契约（v554 实测 22 个生命周期用例转红）。代价是探测没有超时：主进程不回时
   * 不下结论（supported 保持 null），被动探测每文档只发一次，由设置卡打开时的强制重探与
   * 主进程推送兜底。 */
  function requestNoWait(action, payload, done) {
    try {
      pluginRequest(action, payload, function (res) {
        if (dead()) { st.probing = false; return; }
        done(res || { ok: false, error: "bad-reply" });
      });
    } catch (e) {
      done({ ok: false, error: "timeout" });
    }
  }

  /* 能力判定：ok=true → 支持；unknown action / unavailable → 不支持；其余（超时等）不
   * 下结论，保留 null 允许下次再探。 */
  function applySupport(res) {
    if (!res || typeof res !== "object") return null;
    if (res.ok === true) { st.supported = true; st.probed = true; return true; }
    if (res.kind === "unavailable") { st.supported = false; st.probed = true; return false; }
    if (typeof res.error === "string" && res.error.indexOf("unknown action") === 0) {
      st.supported = false; st.probed = true; return false;
    }
    return null;
  }

  function absorbView(d) {
    var rev = typeof d.revision === "number" ? d.revision : -1;
    if (rev >= 0 && rev < st.libRevision) return;   // 旧代推送丢弃
    st.libRevision = rev >= 0 ? rev : st.libRevision;
    if (Array.isArray(d.packages)) st.packages = d.packages;
    if (typeof d.totalBytes === "number") st.totalBytes = d.totalBytes;
    if (d.caps && typeof d.caps === "object") st.caps = d.caps;
    if (typeof d.state === "string") st.libState = d.state;
    notify("view", { revision: st.libRevision });
  }

  function absorbConfig(d) {
    var rev = typeof d.revision === "number" ? d.revision : -1;
    if (rev >= 0 && rev < st.cfgRevision) return;
    st.cfgRevision = rev >= 0 ? rev : st.cfgRevision;
    if (d.config && typeof d.config === "object") st.config = d.config;
    notify("config", { revision: st.cfgRevision });
  }

  function evictTasks() {
    var ids = Object.keys(st.tasks);
    while (ids.length > TASKS_MAX) {
      var oldest = null;
      for (var i = 0; i < ids.length; i++) {
        if (oldest === null || st.tasks[ids[i]].at < st.tasks[oldest].at) oldest = ids[i];
      }
      if (oldest === null) break;
      delete st.tasks[oldest];
      ids = Object.keys(st.tasks);
    }
  }

  function absorbProgress(d) {
    if (typeof d.taskId !== "string" || !d.taskId) return;
    st.tasks[d.taskId] = {
      phase: typeof d.phase === "string" ? d.phase : "",
      received: typeof d.received === "number" ? d.received : 0,
      total: d.total === null || d.total === undefined ? null : d.total,
      at: nowMs(),
    };
    evictTasks();
    for (var i = 0; i < st.waits.length; i++) { try { st.waits[i].bump(); } catch (e) { } }   // progress 续命
    notify("progress", { taskId: d.taskId, phase: st.tasks[d.taskId].phase, received: st.tasks[d.taskId].received, total: st.tasks[d.taskId].total });
  }

  /* 单飞探测：pet-lib-list + pet-config-get 并发；主进程旗标已明说没有 → 零请求直接降级。 */
  function probe(force) {
    if (st.disposed) return;
    if (st.probing && nowMs() - st.probeAt < 8000) return;   // 单飞；只回了一路的探测 8s 后可再发
    if (!force && (st.supported !== null || st.probed)) return;
    var ps = (typeof window !== "undefined" && window && window.__zusagePluginState) || null;
    if (!force && ps && ps.petLibrary === false) {
      st.supported = false; st.probed = true;
      if (!st.readyNotified) { st.readyNotified = true; notify("ready", {}); }
      return;
    }
    st.probing = true; st.probeAt = nowMs();
    st.probed = true;   // 发出即记：没有看门就没有「超时落定」这一刻，被动探测每文档只发一次
    var gotList = null, gotCfg = null;
    function finish() {
      st.probing = false;
      st.probed = true;
      if (applySupport(gotList) === false || applySupport(gotCfg) === false) st.supported = false;
      else if ((gotList && gotList.ok === true) || (gotCfg && gotCfg.ok === true)) st.supported = true;
      /* 双超时（两个都不是 ok 也不是 unknown）：不下能力结论，保 null 允许下次再探。 */
      if (st.supported === true) {
        if (gotList && gotList.ok === true) absorbView(gotList);
        if (gotCfg && gotCfg.ok === true) absorbConfig(gotCfg);
        if (!st.readyNotified) { st.readyNotified = true; notify("ready", {}); }
      }
      notify("view", { revision: st.libRevision });
    }
    /* 两路探测都不带看门：两个都落定才判定，先到者不抢跑；旧代/dispose 后的回执直接丢。 */
    function settleOne() {
      if (gotList !== null && gotCfg !== null && !st.disposed && !stale()) finish();
      else if (st.disposed || stale()) st.probing = false;
    }
    requestNoWait("pet-lib-list", {}, function (res) { gotList = res || { ok: false, error: "bad-reply" }; settleOne(); });
    requestNoWait("pet-config-get", {}, function (res) { gotCfg = res || { ok: false, error: "bad-reply" }; settleOne(); });
  }

  /* 动作回执共性：unknown action / unavailable 即降级；成功不增量改本地快照，
   * 等 __zusagePetLib 广播统一换代（多窗一致；广播丢失由下次探测带回真值）。 */
  function applyReply(res, done) {
    applySupport(res);
    done(res);
  }

  function setConfig(patch, done) {
    request("pet-config-set", { expectedRevision: st.cfgRevision, patch: patch || {} }, function (res) { applyReply(res, done); });
  }

  function resolve(text, provider, done) {
    if (typeof text !== "string") { done({ ok: false, error: "invalid" }); return; }
    var payload = { text: text };
    if (typeof provider === "string" && provider) payload.provider = provider;   // 裸 slug 二次确认时带
    request("pet-lib-resolve", payload, function (res) { applyReply(res, done); });
  }

  function importLocal(done) {
    request("pet-lib-import-local", {}, function (res) { applyReply(res, done); });
  }

  function install(token, replaceApproved, done) {
    if (typeof token !== "string" || !token) { done({ ok: false, error: "invalid" }); return; }
    var payload = { token: token };
    if (replaceApproved === true) payload.replaceApproved = true;
    request("pet-lib-install", payload, function (res) { applyReply(res, done); });
  }

  function cancel(taskId, done) {
    if (typeof taskId !== "string" || !taskId) { done({ ok: false, error: "invalid" }); return; }
    request("pet-lib-cancel", { taskId: taskId }, function (res) { applyReply(res, done); });
  }

  /* v613：撤回仍排在渲染端发送队列里的弹框请求（specs/pet-library.md「中止在途任务」）。
   * 弹框关闭/取消时调用：失焦窗口的请求泵可能数秒才取一拍，不撤回会出现「Esc 关了弹窗、
   * 安装仍装完」。只按 action 精确匹配本窗口队列（quota-providers 同款先例，01 分片）；
   * 已被泵取走的请求撤不回，由 taskId 的 pet-lib-cancel 兜底。 */
  function withdrawQueued() {
    var q = typeof window !== "undefined" ? window.__zusagePluginRequests : null;
    if (!q || typeof q.splice !== "function") return 0;
    var n = 0;
    for (var i = q.length - 1; i >= 0; i--) {
      if (q[i] && (q[i].action === "pet-lib-resolve" || q[i].action === "pet-lib-import-local" || q[i].action === "pet-lib-install")) { q.splice(i, 1); n++; }
    }
    return n;
  }

  function remove(key, expectedRevision, done) {
    if (typeof key !== "string" || !key) { done({ ok: false, error: "invalid" }); return; }
    request("pet-lib-remove", { key: key, expectedRevision: expectedRevision }, function (res) { applyReply(res, done); });
  }

  function evictAssetCache() {
    var keys = Object.keys(st.assetCache);
    while (keys.length > ASSET_CACHE_MAX) {
      var oldest = null;
      for (var i = 0; i < keys.length; i++) {
        if (oldest === null || st.assetCache[keys[i]].at < st.assetCache[oldest].at) oldest = keys[i];
      }
      if (oldest === null) break;
      delete st.assetCache[oldest];
      keys = Object.keys(st.assetCache);
    }
  }

  function b64Bytes(b64) {
    if (typeof atob !== "function") return null;
    try {
      var raw = atob(b64);
      var out = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 0xff;
      return out;
    } catch (e) { return null; }
  }

  function sha256Hex(u8) {
    try {
      var subtle = (typeof crypto !== "undefined" && crypto && crypto.subtle) ? crypto.subtle : null;
      if (!subtle || typeof subtle.digest !== "function") return null;   // 无 WebCrypto：跳过复核
      return subtle.digest("SHA-256", u8).then(function (dig) {
        var arr = new Uint8Array(dig), out = "";
        for (var i = 0; i < arr.length; i++) out += (arr[i] < 16 ? "0" : "") + arr[i].toString(16);
        return out;
      });
    } catch (e) { return null; }
  }

  function finishAsset(pending, ok, res) {
    pending.paused = false;
    if (pending.timer) {
      if (typeof clearTimeout === "function") clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (st.pendingAssets[pending.ck] === pending) delete st.pendingAssets[pending.ck];
    syncSuspended();
    var waiters = pending.waiters || [];
    pending.waiters = [];
    if (dead()) return;
    var payload = ok ? { ok: true, blob: res.blob, sha256: pending.sha256 } : res;
    for (var i = 0; i < waiters.length; i++) {
      try { waiters[i](payload); } catch (e) { }
    }
  }

  function armAssetTimer(pending) {
    if (pending.timer && typeof clearTimeout === "function") clearTimeout(pending.timer);
    pending.timer = null;
    if (dead() || st.pendingAssets[pending.ck] !== pending) return;
    if (isHidden() && canWatchVis()) {
      pending.paused = true;
      syncSuspended();
      return;
    }
    pending.paused = false;
    pending.timer = setTimeout(function () {
      pending.timer = null;
      if (dead() || st.pendingAssets[pending.ck] !== pending) return;
      if (isHidden() && canWatchVis()) {
        pending.paused = true;
        syncSuspended();
        return;
      }
      finishAsset(pending, false, { ok: false, error: "timeout" });
    }, 30000);
    if (pending.timer && typeof pending.timer.unref === "function") pending.timer.unref();
  }

  /* 图集加载：缓存命中直接回；否则发 IPC 前即按 key:sha256 登记 pending + waiters 队列合并并发，
   * get-asset 回执启动分块会话，chunk/chunk-end 推送逐块累积，重组后统一广播全部 waiter。 */
  function loadAsset(key, sha256, done) {
    if (dead() || typeof done !== "function") return;
    if (typeof key !== "string" || !key || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      done({ ok: false, error: "invalid" });
      return;
    }
    var ck = key + ":" + sha256;
    var hit = st.assetCache[ck];
    if (hit) { hit.at = nowMs(); done({ ok: true, blob: hit.blob, cached: true }); return; }
    if (st.supported === false) { done({ ok: false, error: "unsupported" }); return; }
    var existing = st.pendingAssets[ck];
    if (existing) { existing.waiters.push(done); return; }
    var pending = {
      ck: ck, key: key, sha256: sha256,
      mime: "application/octet-stream",
      total: 0, received: 0, parts: {}, timer: null,
      waiters: [done], ready: false, paused: false,
    };
    st.pendingAssets[ck] = pending;
    request("pet-lib-get-asset", { key: key, sha256: sha256 }, function (res) {
      if (dead() || st.pendingAssets[ck] !== pending) return;
      applySupport(res);   // unknown action / unavailable → 降级（下次入口不再发）
      if (!res || res.ok !== true || !res.protocol) {
        finishAsset(pending, false, res || { ok: false, error: "bad-reply" });
        return;
      }
      pending.mime = typeof res.mime === "string" && res.mime ? res.mime : "application/octet-stream";
      pending.total = typeof res.chunks === "number" && res.chunks > 0 ? res.chunks : 0;
      if (!pending.total) { finishAsset(pending, false, { ok: false, error: "bad-reply" }); return; }
      pending.ready = true;
      armAssetTimer(pending);
    });
  }

  function absorbChunk(d) {
    var pending = st.pendingAssets[d.key + ":" + d.sha256];
    if (!pending || !pending.ready || pending.key !== d.key) return;   // 迟到/野块丢弃
    var seq = typeof d.seq === "number" ? d.seq : -1;
    if (seq < 0 || seq >= pending.total || typeof d.b64 !== "string") return;
    if (pending.parts[seq]) return;
    pending.parts[seq] = d.b64;
    pending.received++;
    armAssetTimer(pending);   // 分块续命
  }

  function absorbChunkEnd(d) {
    var pending = st.pendingAssets[d.key + ":" + d.sha256];
    if (!pending || !pending.ready || pending.key !== d.key) return;
    if (pending.received < pending.total) { finishAsset(pending, false, { ok: false, error: "bad-reply" }); return; }
    var chunks = [];
    var bad = false;
    for (var i = 0; i < pending.total; i++) {
      var u8 = pending.parts[i] ? b64Bytes(pending.parts[i]) : null;
      if (!u8) { bad = true; break; }
      chunks.push(u8);
    }
    pending.parts = {};
    if (bad) { finishAsset(pending, false, { ok: false, error: "bad-reply" }); return; }
    var totalLen = 0;
    for (var j = 0; j < chunks.length; j++) totalLen += chunks[j].length;
    var all = new Uint8Array(totalLen);
    var off = 0;
    for (var k = 0; k < chunks.length; k++) { all.set(chunks[k], off); off += chunks[k].length; }
    /* 进入异步哈希复核前先关闭接收并清掉分块看门，避免重复 chunk-end 误杀 waiter 或看门并发超时。 */
    pending.ready = false;
    pending.paused = false;
    if (pending.timer) {
      if (typeof clearTimeout === "function") clearTimeout(pending.timer);
      pending.timer = null;
    }
    syncSuspended();
    var verified = sha256Hex(all);
    if (!verified) {   // 无 WebCrypto：按主进程校验过的字节直接收
      cacheAsset(pending, all);
      return;
    }
    verified.then(function (hex) {
      if (dead() || st.pendingAssets[pending.ck] !== pending) return;
      if (hex !== pending.sha256) { finishAsset(pending, false, { ok: false, error: "hash_mismatch" }); return; }
      cacheAsset(pending, all);
    }, function () {
      if (dead() || st.pendingAssets[pending.ck] !== pending) return;
      cacheAsset(pending, all);   // 复核器异常不拦正常数据（主进程已校验过）
    });
  }

  function cacheAsset(pending, u8) {
    try {
      var blob = new Blob([u8], { type: pending.mime });
      st.assetCache[pending.key + ":" + pending.sha256] = { blob: blob, at: nowMs() };
      evictAssetCache();
      finishAsset(pending, true, { blob: blob });
    } catch (e) {
      finishAsset(pending, false, { ok: false, error: "bad-reply" });
    }
  }

  /* ---------- PC4 V2（协议 2）：握手 + pet-lib-pc4-* 包装器（CONTRACT_LOCK §5，握手 D17） ----------
   * V2 动作一律 ms=0 无看门（开机即发的被动读/上报同款先例）：回执丢失不下结论，由 runtime 门面
   * 按自己的拍/重启恢复，不留在途定时器。在途回执带 pc4Gen：dispose 换代后旧回执不结算新回调，
   * 等待者按 {ok:false,error:"disposed"} 收口；视图（rendererView）经 pc4Get/pc4Patch 成功回执与
   * "pc4-config" 推送统一吸收，runtime 经 pc4View() 读，主进程已裁掉天气坐标等私有字段。 */
  function pc4Request(action, payload, done) {
    var gen = st.pc4Gen;
    var entry = { gen: gen, settled: false, done: typeof done === "function" ? done : null };
    st.pc4Pending.push(entry);
    function settle(res) {
      if (entry.settled) return;
      entry.settled = true;
      var at = st.pc4Pending.indexOf(entry);
      if (at >= 0) st.pc4Pending.splice(at, 1);
      if (gen !== st.pc4Gen || dead() || !entry.done) return;
      try { entry.done(res || { ok: false, error: "bad-reply" }); } catch (e) { }
    }
    request(action, payload || {}, settle, 0);
  }
  function pc4Absorb(d) {
    if (typeof d.revision === "number") st.pc4Revision = d.revision;
    if (d.view && typeof d.view === "object") st.pc4View = d.view;
  }
  function pc4Handshake(done) {
    pc4Request("pet-lib-pc4-state", {}, function (res) {
      if (res && res.ok === true && res.protocol === 2) {
        st.pc4HandshakeOk = true;
        if (res.caps && typeof res.caps === "object") st.pc4Caps = res.caps;
        st.pc4BootGreetDone = res.bootGreetDone === true;
        /* R1-2 根因链收口：state 回执不含视图——握手后跟一次 pc4Get 吸收 rendererView，
         * 否则 pc4View() 恒 null、引擎 cfgView 全空（work/idle/care 门全哑）。 */
        pc4Get(function (getRes) {
          if (getRes && getRes.ok !== true) {
            /* get 失败（corrupt 等）：视图保持空，runtime 仍激活（无配置=默认全哑，fail-closed）。 */
          }
          if (done) done({ ok: true, protocol: 2, caps: st.pc4Caps, bootGreetDone: st.pc4BootGreetDone, revision: st.pc4Revision, view: st.pc4View });
        });
        return;
      }
      /* protocol!==2（V1 主进程 / unknown action / unavailable）→ 停用态判定；protocol:2 的业务
       * 错误（io_error 等）原样透传，runtime 只认 error==="protocol_mismatch" 为握手失败。 */
      var err = res && typeof res.error === "string" ? res.error : "bad-reply";
      if (done) done({ ok: false, error: (res && res.protocol === 2) ? err : "protocol_mismatch" });
    });
  }
  function pc4Get(done) {
    pc4Request("pet-lib-pc4-get", {}, function (res) {
      /* 协调器回执字段是 doc（rendererView）；client 缓存键名是 view——适配吸收（R1-2 根因链：
       * 此前 state/get 回执无 view 键 → pc4View() 恒 null → 引擎配置全空，work/idle/care 门全哑）。 */
      if (res && res.ok === true) pc4Absorb({ revision: res.revision, view: res.doc });
      if (done) done(res);
    });
  }
  function pc4Patch(expectedRevision, patch, done) {
    pc4Request("pet-lib-pc4-patch", { expectedRevision: typeof expectedRevision === "number" ? expectedRevision : st.pc4Revision, patch: patch || {} }, function (res) {
      if (res && res.ok === true) pc4Absorb({ revision: res.revision, view: res.doc });
      if (done) done(res);
    });
  }
  function pc4Sleep(payload, done) { pc4Request("pet-lib-pc4-sleep", payload, done); }
  function pc4Grant(payload, done) { pc4Request("pet-lib-pc4-grant", payload, done); }
  function pc4Ack(payload, done) { pc4Request("pet-lib-pc4-ack", payload, done); }
  function pc4Event(payload, done) { pc4Request("pet-lib-pc4-event", payload, done); }
  function pc4State(payload, done) { pc4Request("pet-lib-pc4-state", payload, done); }
  function pc4WeatherGet(payload, done) { pc4Request("pet-lib-pc4-weather-get", payload, done); }
  function pc4WeatherSearch(payload, done) { pc4Request("pet-lib-pc4-weather-search", payload, done); }
  function pc4WeatherSelect(payload, done) { pc4Request("pet-lib-pc4-weather-select", payload, done); }
  function pc4WeatherRefresh(payload, done) { pc4Request("pet-lib-pc4-weather-refresh", payload, done); }
  function pc4WeatherCancel(payload, done) { pc4Request("pet-lib-pc4-weather-cancel", payload, done); }
  function pc4ChatHistory(payload, done) { pc4Request("pet-lib-pc4-chat-history", payload, done); }
  function pc4ChatSend(payload, done) { pc4Request("pet-lib-pc4-chat-send", payload, done); }
  function pc4ChatCancel(payload, done) { pc4Request("pet-lib-pc4-chat-cancel", payload, done); }
  function pc4ChatDelete(payload, done) { pc4Request("pet-lib-pc4-chat-delete", payload, done); }
  function pc4ChatModels(payload, done) { pc4Request("pet-lib-pc4-chat-models", payload, done); }
  function pc4ViewData() { return st.pc4View; }

  /* protocol:2 帧分发：pc4-config 吸收视图缓存并通知（runtime 收到即刷引擎窗）；其余 pc4-* 帧
   * 原样透传给订阅者；非 pc4-* 的 V2 帧静默丢弃（不把未知帧解释成新语义）。 */
  function absorbPc4Push(msg) {
    if (msg.kind === "pc4-config") {
      pc4Absorb(msg);
      notify("pc4-config", { revision: st.pc4Revision });
      return;
    }
    if (msg.kind === "pc4-evt" && msg.event && msg.event.type === "config.changed") {
      var rev = typeof msg.event.revision === "number" && isFinite(msg.event.revision) ? msg.event.revision : null;
      if (rev !== null && rev !== st.pc4Revision && st.pc4InFlightRev !== rev) {
        st.pc4InFlightRev = rev;
        try {
          pc4Get(function (r) {
            if (st.pc4InFlightRev === rev) st.pc4InFlightRev = null;
            if (r && r.ok === true) notify("pc4-config", { revision: st.pc4Revision });
          });
        } catch (e0) { st.pc4InFlightRev = null; }
      }
    }
    if (typeof msg.kind === "string" && msg.kind.indexOf("pc4-") === 0) { notify(msg.kind, msg); return; }
  }

  /* 主进程推送入口（12 分片挂 window.__zusagePetLib = zuPetClient.onPush）。 */
  function onPush(msg) {
    if (dead() || !msg || typeof msg !== "object") return;
    if (msg.protocol === 2) { absorbPc4Push(msg); return; }
    if (msg.protocol !== 1) return;
    if (st.supported !== true) { st.supported = true; st.probed = true; }   // 推送即能力证据
    if (msg.kind === "view") { absorbView(msg); return; }
    if (msg.kind === "config") { absorbConfig(msg); return; }
    if (msg.kind === "progress") { absorbProgress(msg); return; }
    if (msg.kind === "chunk") { absorbChunk(msg); return; }
    if (msg.kind === "chunk-end") { absorbChunkEnd(msg); return; }
    /* Pet 3.0（PC4 Beta）：通知帧只做透传——帧的字段平铺在订阅消息顶层（{kind, protocol, event, at}），
     * 与本客户端其它推送同一约定；字段解析与信任判定在订阅门面（zuPetNotify 按顶层字段读，包
     * {kind,data} 外壳它会整帧丢弃）。V1 行为帧（kind:"bhv"）的生产者已随 V1 行为分片删除（X14），
     * 不再透传；其它未知 kind 仍静默丢弃。 */
    if (msg.kind === "notify") { notify(msg.kind, msg); return; }
  }

  return {
    probe: probe,
    get: function () { return st; },
    enabledKeys: function () {
      var out = [];
      var cfg = st.config;
      if (!cfg || !Array.isArray(cfg.enabledCustomIds)) return out;
      var have = {};
      for (var i = 0; i < st.packages.length; i++) have[st.packages[i].key] = true;
      for (var j = 0; j < cfg.enabledCustomIds.length; j++) {
        var k = cfg.enabledCustomIds[j];
        if (have[k] && out.indexOf(k) < 0) out.push(k);
      }
      return out;
    },
    subscribe: function (fn) {
      if (typeof fn !== "function") return function () { };
      st.subs.push(fn);
      return function () {
        var at = st.subs.indexOf(fn);
        if (at >= 0) st.subs.splice(at, 1);
      };
    },
    setConfig: setConfig,
    resolve: resolve,
    importLocal: importLocal,
    install: install,
    cancel: cancel,
    withdrawQueued: withdrawQueued,
    remove: remove,
    loadAsset: loadAsset,
    onPush: onPush,
    /* Pet 3.0：行为/额度/通知/环境/聊天子系统复用同一请求通道（同一看门、隐藏挂起、旧代丢弃与
     * 迟到回执规则）。动作名与键集白名单在主进程 pet-library.cjs 的扩展分发器，这里不做语义解析；
     * 调用方是闭包内的其它分片，不暴露到 window。 */
    request: request,
    /* PC4 V2 包装器（ZU_PC4_RUNTIME 消费；动作名与回执契约见文件头注释） */
    pc4Handshake: pc4Handshake,
    pc4Get: pc4Get,
    pc4Patch: pc4Patch,
    pc4Sleep: pc4Sleep,
    pc4Grant: pc4Grant,
    pc4Ack: pc4Ack,
    pc4Event: pc4Event,
    pc4State: pc4State,
    pc4WeatherGet: pc4WeatherGet,
    pc4WeatherSearch: pc4WeatherSearch,
    pc4WeatherSelect: pc4WeatherSelect,
    pc4WeatherRefresh: pc4WeatherRefresh,
    pc4WeatherCancel: pc4WeatherCancel,
    pc4ChatHistory: pc4ChatHistory,
    pc4ChatSend: pc4ChatSend,
    pc4ChatCancel: pc4ChatCancel,
    pc4ChatDelete: pc4ChatDelete,
    pc4ChatModels: pc4ChatModels,
    pc4View: pc4ViewData,
    /* 内部卫生方法（合同 §10.1 之外的唯一额外方法，H/G 不调用）：窗口关闭/热重载旧代
     * 由 12 分片或 GC 触发；清订阅、看门与在途分块，已发请求的回执按 dead() 丢弃。 */
    dispose: function () {
      st.disposed = true;
      st.subs.length = 0;
      /* PC4 V2 在途请求：换代（pc4Gen++）后旧回执一律丢弃，等待者按 disposed 收口、视图缓存清空 */
      st.pc4Gen++;
      var pc4Waiters = st.pc4Pending;
      st.pc4Pending = [];
      for (var pi = 0; pi < pc4Waiters.length; pi++) {
        var w4 = pc4Waiters[pi];
        if (w4.settled || !w4.done) continue;
        w4.settled = true;
        try { w4.done({ ok: false, error: "disposed" }); } catch (e) { }
      }
      st.pc4View = null; st.pc4Caps = null;
      st.pc4HandshakeOk = false; st.pc4BootGreetDone = false;
      while (st.waits.length) {
        var curW = st.waits[0];
        try { curW.settle(); } catch (e) { }
        if (st.waits[0] === curW) st.waits.shift();
      }
      var ids = Object.keys(st.pendingAssets);
      for (var j = 0; j < ids.length; j++) {
        var pending = st.pendingAssets[ids[j]];
        pending.paused = false;
        if (pending.timer) {
          if (typeof clearTimeout === "function") clearTimeout(pending.timer);
          pending.timer = null;
        }
        var waiters = pending.waiters || [];
        pending.waiters = [];
        for (var k = 0; k < waiters.length; k++) {
          try { waiters[k]({ ok: false, error: "cancelled" }); } catch (e) { }
        }
      }
      st.pendingAssets = {};
      st.assetCache = {};
      detachVis();
      st.suspended = false;
    },
  };
})();
