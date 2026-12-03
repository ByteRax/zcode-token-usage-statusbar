/* src/overlay/05-pet-notify-ui.js —— 系统通知数据门面 zuPetNotify（Pet 3.0 · 角色 E，specs/smart-pet-quota-notify.md §3）。
 * 冻结门面 { status, refresh, test, report }（interfaces §5）：全部经 zuPetClient.request 守卫发
 * pet-lib-notify-status/-test/-report（30s 看门内建，多余键/未知动作由主进程白名单拒绝）；
 * 客户端缺席/非函数时静默降级为 {ok:false,error:"unavailable"}，不报错。主进程 kind:"notify"
 * 推送经 zuPetClient.subscribe 消费为 lastEvent（透传由主 Agent 第二轮在 onPush 接线，旧主进程
 * 无帧是常态）。本分片不建 DOM（通知设置 UI 归 B/G 的设置分区，E 只供数据门面）；订阅懒启动
 * （首次 status/refresh 才挂，幂等），顶层零副作用、零定时器。 */
var zuPetNotify = (function () {
  var st = {
    cache: null,        // 最近一次成功 status 回执（失败不缓存旧值，null/error 不冒充成功）
    lastEvent: null,    // 主进程 notify 帧消费（{type, category, reason, at}）
    inflight: false,    // 单飞：status 首查触发一次，在途不重发（回执丢失超时放行，见 INFLIGHT_LOST_MS）
    inflightAt: 0,
    subArmed: false,
  };

  function client() {
    return typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.request === "function"
      ? zuPetClient : null;
  }

  function armSub() {
    if (st.subArmed) return;
    st.subArmed = true;
    try {
      var c = client();
      if (c && typeof c.subscribe === "function") {
        c.subscribe(function (msg) {
          if (!msg || typeof msg !== "object" || msg.protocol !== 1 || msg.kind !== "notify") return;
          var ev = msg.event && typeof msg.event === "object" ? msg.event : null;
          if (!ev || typeof ev.type !== "string") return;
          st.lastEvent = {
            type: ev.type,
            category: typeof ev.category === "string" ? ev.category : "",
            reason: typeof ev.reason === "string" ? ev.reason : "",
            at: typeof msg.at === "number" ? msg.at : 0,
          };
        });
      }
    } catch (e) { st.subArmed = false; }
  }

  /* ms=0：无看门（被动首查与上报；v554 生命周期先例——开机即发、无人等回执的请求不留定时器）。 */
  function request(action, payload, done, ms) {
    var c = client();
    if (!c) {
      if (typeof done === "function") done({ ok: false, error: "unavailable" });
      return;
    }
    try {
      c.request(action, payload || {}, function (res) {
        if (typeof done === "function") done(res || { ok: false, error: "bad-reply" });
      }, ms);
    } catch (e) {
      if (typeof done === "function") done({ ok: false, error: "unavailable" });
    }
  }
  function nowMs() { try { return Date.now(); } catch (e) { return 0; } }
  var INFLIGHT_LOST_MS = 15000;   // 无看门首查的回执丢失判定：超时即放行单飞，下次 status() 重发

  function apply(res, done) {
    st.inflight = false;
    if (res && typeof res === "object" && res.ok === true) {
      st.cache = {
        supported: res.supported === true,
        permission: typeof res.permission === "string" ? res.permission : "unknown",
        source: res.source && typeof res.source === "object" ? res.source : { turn: false, goal: false, waiting: false },
        eventSource: typeof res.eventSource === "string" ? res.eventSource : "none",
        store: res.store === true,
        reason: typeof res.reason === "string" ? res.reason : "",
      };
    } else {
      st.cache = null;
    }
    if (typeof done === "function") done(res);
  }

  function snapshot() {
    if (st.cache) {
      var s = {
        supported: st.cache.supported,
        permission: st.cache.permission,
        source: st.cache.source,
        eventSource: st.cache.eventSource,
        store: st.cache.store,
        reason: st.cache.reason,
        lastEvent: st.lastEvent,
      };
      return s;
    }
    return st.lastEvent ? { lastEvent: st.lastEvent } : null;
  }

  return {
    /* 缓存状态（首查前 null）并触发一次单飞 refresh；失败回执不缓存（下次再查）。 */
    status: function () {
      armSub();
      if (st.inflight && nowMs() - st.inflightAt > INFLIGHT_LOST_MS) st.inflight = false;
      if (!st.cache && !st.inflight) {
        st.inflight = true;
        st.inflightAt = nowMs();
        request("pet-lib-notify-status", {}, function (res) { apply(res, null); }, 0);
      }
      return snapshot();
    },
    refresh: function (done) {
      armSub();
      request("pet-lib-notify-status", {}, function (res) { apply(res, done); });
    },
    test: function (category, done) {
      request("pet-lib-notify-test", { category: typeof category === "string" ? category : "" }, done);
    },
    /* 渲染端上报 waiting（pendingApproval 出现/解除；调用点见 roles/E-integration.md §5）。
     * fire-and-forget：主进程再过焦点门与类别开关。 */
    report: function (sessionId, turnId, state) {
      request("pet-lib-notify-report", {
        sessionId: typeof sessionId === "string" ? sessionId : "",
        turnId: typeof turnId === "string" ? turnId : "",
        state: state === "resolved" ? "resolved" : "open",
      }, null, 0);
    },
  };
})();
