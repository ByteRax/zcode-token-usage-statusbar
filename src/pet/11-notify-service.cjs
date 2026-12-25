/* 11-notify-service.cjs（E）——宠物系统通知服务（Pet 3.0 · 主进程权威）。
 * 自包含分片：零 require、零 06-service 内部引用；顶层只有 const/function 声明，module.exports
 * 仍只在 06 末尾——G 的扩展分发器经 petNotifyCreate(ctx) 装配，inject-main 只注入 deps
 * （windowActivity/Notification/runPython/zusagePy/dbFile/quotaView/focusTrustedWindow/lang/now，
 * 见 roles/E-integration.md §2）。事件源（interfaces §8③）：
 *   ① DB 观察器：inject-main watchDb 去抖回调 → petLibrary.petNotifyOnDbEvent() → 本分片
 *      onDbEvent()——总开关 off 立即返回（零工作）；聚焦只记 focusHint 时间戳不查询；未聚焦且
 *      距上次查询 ≥2s 才 runPython zusage.py pet-events（只读 turn_usage/session_target）。
 *      不恢复 hidden renderer 请求泵（review R02）；不读聊天正文；不新增高频轮询。
 *   ② 渲染端 report 上报 waiting（只在有可见渲染端时有效）。
 *   ③ 额度耗尽：ctx.deps.quotaView()（quota-client.view() 同步只读，不触发网络）。
 * 去重表 TTL 24h / max 2048（LRU）；键 sessionId:turnId:kind / sessionId:goal:<status>:<time_updated>
 * / quota:<sourceId>:<windowKey>:<epoch>:exhausted。全部宠物睡 / 全下场 → 抑制；文案 zh/en 通用
 * （不含路径/代码/正文/error 详情）；点击只 focusTrustedWindow()（无可信会话导航接口，不跳转）；
 * .show() 成功 ≠ OS 送达（UI 如实区分），失败不重试。服务内零定时器：节流/冷却用时间戳对比，
 * 去重清扫在插入路径机会性执行；dispose 后迟到回执按代数丢弃。R01：活跃 goal 会话的
 * completed 轮一律不发 completion（中间轮）；cancelled 不通知；未知 goal 状态值一律忽略。 */

const PET_NOTIFY_PROTOCOL = 1;
const PET_NOTIFY_DEDUP_MAX = 2048;
const PET_NOTIFY_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const PET_NOTIFY_QUERY_MIN_MS = 2000;
const PET_NOTIFY_QUERY_TIMEOUT_MS = 8000;
const PET_NOTIFY_MAX_WAIT_RESOLVED = 256;
const PET_NOTIFY_GOAL_SIDS_MAX = 4096;

/* 动作白名单（键集精确；action/requestId 是泵传输层字段，由 G 的分发器与本表共同把关） */
const PET_NOTIFY_REQ_KEYS = {
  "pet-lib-notify-status": ["action", "requestId"],
  "pet-lib-notify-test": ["action", "requestId", "category"],
  "pet-lib-notify-report": ["action", "requestId", "sessionId", "turnId", "state"],
};
const PET_NOTIFY_ACTIONS = ["pet-lib-notify-status", "pet-lib-notify-test", "pet-lib-notify-report"];

/* 通用文案（interfaces §8：默认文案通用、不含路径/命令/代码/回复/令牌） */
const PET_NOTIFY_TEXTS = {
  completion: { zh: "回复已完成", en: "Reply completed" },
  goal: { zh: "Goal 已完成", en: "Goal completed" },
  goalFailed: { zh: "任务失败", en: "Task failed" },
  waiting: { zh: "等待你的确认", en: "Waiting for your approval" },
  error: { zh: "这一轮出错了", en: "A turn failed" },
  exhausted: { zh: "套餐额度已用完", en: "Plan quota used up" },
};
const PET_NOTIFY_BODY = { zh: "来自桌面伙伴的后台提醒", en: "From your desktop pet" };
/* sidecar notification 缺省值（interfaces §4 冻结默认；bhvStore 缺席时即用此表并在 caps 标注 store:false） */
const PET_NOTIFY_DEFAULTS = {
  enabled: false, whenFocused: false, completion: false,
  goal: true, waiting: true, error: true, exhausted: true,
};

/* 去重表：TTL 24h / max 2048（LRU 驱逐）。零定时器——过期判定与清扫都在 check 插入路径做。 */
function petNotifyDedupCreate(opts) {
  var o = opts || {};
  var max = typeof o.max === "number" && o.max >= 1 ? Math.floor(o.max) : PET_NOTIFY_DEDUP_MAX;
  var ttlMs = typeof o.ttlMs === "number" && o.ttlMs >= 1 ? o.ttlMs : PET_NOTIFY_DEDUP_TTL_MS;
  var nowFn = typeof o.now === "function" ? o.now : Date.now;
  var map = typeof Map === "function" ? new Map() : null;
  function trim(limit) {
    if (!map) return;
    while (map.size > limit) {
      var oldest = null;
      map.forEach(function (v, k) { if (oldest === null) oldest = k; });
      if (oldest === null) break;
      map.delete(oldest);
    }
  }
  return {
    /* true = 命中（24h 内已发过）；false = 放行并登记。 */
    check: function (key, now) {
      if (!map || typeof key !== "string" || !key) return false;
      var ts = typeof now === "number" && isFinite(now) ? now : nowFn();
      if (map.has(key)) {
        var at = map.get(key);
        if (ts - at < ttlMs) {
          map.delete(key);
          map.set(key, at);   // LRU：命中挪到最新
          return true;
        }
        map.delete(key);      // 过期放行
      }
      map.set(key, ts);
      trim(max);
      return false;
    },
    forget: function (key) {
      if (map && typeof key === "string") map.delete(key);
    },
    size: function () { return map ? map.size : 0; },
  };
}

/* 权益纪元（与渲染端 zuPetQuotaEntitlementEpoch 同款拼接；主进程独立实现，无跨端共享）：
 * subscription.validStart > plan.validStart > windows.plan.resetsAt > plan.validEnd。 */
function petNotifyQuotaEpoch(src) {
  if (!src || typeof src !== "object") return "";
  var sub = src.subscription && typeof src.subscription === "object" ? src.subscription : null;
  var plan = src.plan && typeof src.plan === "object" ? src.plan : null;
  var wins = src.windows && typeof src.windows === "object" ? src.windows : null;
  if (sub && typeof sub.validStart === "number" && isFinite(sub.validStart)) return String(sub.validStart);
  if (plan && typeof plan.validStart === "number" && isFinite(plan.validStart)) return String(plan.validStart);
  if (wins && wins.plan && typeof wins.plan.resetsAt === "number" && isFinite(wins.plan.resetsAt)) return String(wins.plan.resetsAt);
  if (plan && typeof plan.validEnd === "number" && isFinite(plan.validEnd)) return String(plan.validEnd);
  return "";
}

/* 服务实例。ctx = { deps:{windowActivity,Notification,runPython,zusagePy,dbFile,quotaView,
 * focusTrustedWindow,lang,now,enabledPetKeys?}, bhvStore?, push?, log? }（§4.1 契约；
 * bhvStore 缺席 = 冻结默认开关 + 无睡眠信息 + caps.store:false）。 */
function petNotifyCreate(ctx) {
  var deps = (ctx && typeof ctx === "object" && ctx.deps && typeof ctx.deps === "object") ? ctx.deps : {};
  var push = ctx && typeof ctx.push === "function" ? ctx.push : null;
  var broadcastAll = ctx && typeof ctx.broadcast === "function" ? ctx.broadcast : null;
  var log = ctx && typeof ctx.log === "function" ? ctx.log : function () { };
  var st = {
    disposed: false, gen: 0, inFlight: false,
    turnRowid: 0, goalTs: 0,
    focusHintAt: 0,          // 聚焦期发生过 DB 事件的时刻：期间的终态在下次查询按时间丢弃
    lastQueryAt: 0,
    goalStatus: Object.create(null),          // sid -> {status, timeUpdated}（上次见到的 goal 状态）
    waiting: null,           // renderer 上报的在途 waiting {key, at}
    resolvedKeys: [],        // resolved 记录（有界；防 resolved 后立刻重复 open 的旧帧）
    dedup: petNotifyDedupCreate({
      max: PET_NOTIFY_DEDUP_MAX, ttlMs: PET_NOTIFY_DEDUP_TTL_MS,
      now: typeof deps.now === "function" ? deps.now : Date.now,
    }),
    unsupported: "",         // pet-events 报 unsupported（schema 漂移）后停用 DB 观察器
  };

  function nowMs() { try { return typeof deps.now === "function" ? deps.now() : Date.now(); } catch (e) { return 0; } }

  /* ---------- 行为配置（G 的 sidecar store）与睡眠 ---------- */

  function storeGet() {
    try {
      if (typeof ctx.bhvStore !== "undefined" && ctx.bhvStore && typeof ctx.bhvStore.get === "function") {
        var snap = ctx.bhvStore.get();
        if (snap && typeof snap === "object") return snap;
      }
    } catch (e) { }
    return null;
  }

  function notifCfg() {
    var snap = storeGet();
    var doc = snap && snap.doc && typeof snap.doc === "object" ? snap.doc : null;
    var n = doc && doc.notification && typeof doc.notification === "object" ? doc.notification : null;
    var out = {};
    for (var k in PET_NOTIFY_DEFAULTS) {
      if (!Object.prototype.hasOwnProperty.call(PET_NOTIFY_DEFAULTS, k)) continue;
      out[k] = n && typeof n[k] === "boolean" ? n[k] : PET_NOTIFY_DEFAULTS[k];
    }
    return out;
  }

  function sleepMap() {
    var snap = storeGet();
    var s = snap && snap.sleep && typeof snap.sleep === "object" && !Array.isArray(snap.sleep) ? snap.sleep : null;
    return s;
  }

  /* 全部已启用宠物睡 → true；sleep 表空 = 重启默认全醒 → false（缺席不猜睡）。 */
  function allAsleep() {
    var s = sleepMap();
    var any = false;
    for (var k in s) {
      if (!Object.prototype.hasOwnProperty.call(s, k)) continue;
      any = true;
      var e = s[k];
      var state = e && typeof e === "object" ? e.state : null;
      if (state !== "asleep") return false;
    }
    return any;
  }

  /* 全下场（无启用宠物）→ true；deps 未提供 enabledPetKeys 时无法判定 → false（不静音）。 */
  function rosterEmpty() {
    try {
      if (typeof deps.enabledPetKeys === "function") {
        var keys = deps.enabledPetKeys();
        return Array.isArray(keys) && keys.length === 0;
      }
    } catch (e) { }
    return false;
  }

  /* ---------- 能力面 ---------- */

  function notifSupported() {
    try {
      return !!(deps.Notification && typeof deps.Notification.isSupported === "function" && deps.Notification.isSupported());
    } catch (e) { return false; }
  }
  function hasWindowActivity() { return typeof deps.windowActivity === "function"; }
  function supportedFlag() { return notifSupported() && hasWindowActivity(); }
  function permissionOf() { return notifSupported() ? "granted" : "unsupported"; }
  function eventSourceOf() { return hasWindowActivity() && !st.unsupported ? "db-observer" : "none"; }
  function caps() {
    var ok = supportedFlag();
    var c = {
      supported: ok,
      permission: permissionOf(),
      eventSource: eventSourceOf(),
      store: storeGet() !== null,
    };
    if (!ok) c.reason = "restart-required";
    return c;
  }

  /* ---------- 通知出口 ---------- */

  function lang() {
    try { return typeof deps.lang === "function" && deps.lang() === "en" ? "en" : "zh"; } catch (e) { return "zh"; }
  }

  function broadcast(type, category, reason) {
    if (!broadcastAll && !push) return;
    var ev = { type: type, category: category };
    if (reason) ev.reason = reason;
    var frame = { protocol: PET_NOTIFY_PROTOCOL, kind: "notify", event: ev, at: nowMs() };
    try {
      if (broadcastAll) broadcastAll(frame);
      else push(null, frame);
    } catch (e) { }
  }

  /* 创建并 .show()。返回 true = show() 未抛错（≠ OS 送达）；false = 失败（不重试）。
   * textKey 与 frame category 解耦：goal 失败播 error 类别但用独立标题「任务失败」。 */
  function showNow(textKey) {
    var texts = PET_NOTIFY_TEXTS[textKey] || PET_NOTIFY_TEXTS.completion;
    if (!notifSupported() || typeof deps.Notification !== "function") return false;
    var n = null;
    try {
      n = new deps.Notification({ title: texts[lang()], body: PET_NOTIFY_BODY[lang()] });
    } catch (e) {
      log("pet notify create failed:", e && e.message);
      return false;
    }
    try {
      if (typeof n.on === "function") {
        n.on("click", function () {
          /* 只恢复可信窗口：无可信会话导航接口，不跳转（interfaces §8）。 */
          try { if (typeof deps.focusTrustedWindow === "function") deps.focusTrustedWindow(); } catch (e2) { }
        });
      }
    } catch (e) { }
    try {
      n.show();
      return true;
    } catch (e) {
      log("pet notify show failed:", e && e.message);
      return false;
    }
  }

  /* 统一出口：类别开关 → 睡眠/全下场抑制 → 去重 → show → 广播 notify 帧。 */
  function emit(category, dedupKey, textKey) {
    if (st.disposed || typeof dedupKey !== "string" || !dedupKey) return;
    var cfg = notifCfg();
    var on = category === "goal" ? cfg.goal : category === "waiting" ? cfg.waiting :
      category === "error" ? cfg.error : category === "exhausted" ? cfg.exhausted : cfg.completion;
    if (!cfg.enabled || !on) return;
    var suppress = allAsleep() ? "sleeping" : (rosterEmpty() ? "empty" : "");
    if (suppress) { broadcast("suppressed", category, suppress); return; }
    if (st.dedup.check(dedupKey, nowMs())) { broadcast("suppressed", category, "duplicate"); return; }
    if (showNow(textKey || category)) broadcast("shown", category, "");
    else broadcast("failed", category, "show-failed");
  }

  /* ---------- 额度耗尽（事件源③） ---------- */

  function checkQuotaExhausted(cfg) {
    if (!cfg.exhausted || typeof deps.quotaView !== "function") return;
    var view = null;
    try { view = deps.quotaView(); } catch (e) { return; }
    if (!view || typeof view !== "object" || !view.sources || typeof view.sources !== "object") return;
    for (var sid in view.sources) {
      if (!Object.prototype.hasOwnProperty.call(view.sources, sid)) continue;
      var src = view.sources[sid];
      if (!src || typeof src !== "object") continue;
      var wins = src.windows && typeof src.windows === "object" && !Array.isArray(src.windows) ? src.windows : null;
      if (!wins) continue;
      var epoch = petNotifyQuotaEpoch(src);
      for (var wk in wins) {
        if (!Object.prototype.hasOwnProperty.call(wins, wk)) continue;
        var w = wins[wk];
        var pct = w && typeof w === "object" && typeof w.percent === "number" && isFinite(w.percent) ? w.percent : NaN;
        if (!(pct >= 100)) continue;   // 窗口已用% 到 100（每窗口纪元一次）
        emit("exhausted", "quota:" + sid + ":" + wk + ":" + epoch + ":exhausted");
      }
    }
  }

  /* ---------- DB 观察器（事件源①） ---------- */

  function trimGoalSids() {
    var keys = Object.keys(st.goalStatus);
    if (keys.length <= PET_NOTIFY_GOAL_SIDS_MAX) return;
    for (var i = 0; i < keys.length - PET_NOTIFY_GOAL_SIDS_MAX; i++) delete st.goalStatus[keys[i]];
  }

  function absorb(data, queryAt) {
    var cfg = notifCfg();   // 查询期间配置可能变化：以通知时点的开关为准
    var goals = data && Array.isArray(data.goals) ? data.goals : [];
    var turns = data && Array.isArray(data.turns) ? data.turns : [];
    var activeGoal = Object.create(null);
    var newGoalTs = st.goalTs;
    for (var g = 0; g < goals.length; g++) {
      var gr = goals[g];
      if (!gr || typeof gr !== "object") continue;
      var sid = typeof gr.session_id === "string" ? gr.session_id : "";
      var status = typeof gr.status === "string" ? gr.status : "";
      var ts = typeof gr.time_updated === "number" && isFinite(gr.time_updated) && gr.time_updated > 0 ? gr.time_updated : 0;
      if (!sid || !status || !ts) continue;
      if (ts > newGoalTs) newGoalTs = ts;
      if (status === "active" || status === "verifying") activeGoal[sid] = true;
      var prev = st.goalStatus[sid];
      var prevStatus = prev ? prev.status : "";
      st.goalStatus[sid] = { status: status, timeUpdated: ts };
      if (prev && prevStatus === status) continue;        // 同状态重放不重发
      if (ts <= st.focusHintAt) continue;                 // 聚焦期发生：只记录不补发
      /* DB session_target.status 实际只有 active/paused/budget_limited/complete（CHECK 约束，
       * audit-host-signals 口径）：complete→verified 发 goal 庆祝；budget_limited→paused 只记录
       * 不通知（额度暂停不是任务失败，额度耗尽另有 exhausted 类别经 quotaView 发声）——旧
       * 「verified/failed」过滤在 DB CHECK 下永不成立（smart-pet-quota-notify.md（git 历史） §口径修正，
       * P7/X11 不继承死分支）；其余（active/paused/未知值）一律只记录不通知。 */
      if (status === "complete") emit("goal", sid + ":goal:verified:" + ts);
    }
    st.goalTs = newGoalTs;
    trimGoalSids();
    var newRowid = st.turnRowid;
    for (var i = 0; i < turns.length; i++) {
      var r = turns[i];
      if (!r || typeof r !== "object") continue;
      var rowid = typeof r.rowid === "number" && isFinite(r.rowid) ? r.rowid : 0;
      if (rowid > newRowid) newRowid = rowid;
      var sid2 = typeof r.session_id === "string" ? r.session_id : "";
      var tid = typeof r.turn_id === "string" ? r.turn_id : "";
      var status2 = typeof r.status === "string" ? r.status : "";
      if (!sid2 || !tid) continue;                        // 缺身份不通知（水位照推进，§02 缺 ID 不发）
      if (status2 === "cancelled") continue;              // 取消不通知
      var finishedAt = typeof r.completed_at === "number" && isFinite(r.completed_at) && r.completed_at > 0
        ? r.completed_at
        : (typeof r.started_at === "number" && isFinite(r.started_at) && r.started_at > 0 ? r.started_at : 0);
      if (finishedAt && finishedAt <= st.focusHintAt) continue;   // 聚焦期终态不补发（清醒后不补旧通知）
      if (status2 === "completed") {
        var gs = Object.prototype.hasOwnProperty.call(st.goalStatus, sid2) ? st.goalStatus[sid2] : null;
        if (activeGoal[sid2] || (gs && (gs.status === "active" || gs.status === "verifying"))) continue;   // R01：goal 活跃会话中间轮一律不发 completion（含增量未返回的持久活跃态）
        emit("completion", sid2 + ":" + tid + ":completion");
      } else if (status2 === "error") {
        emit("error", sid2 + ":" + tid + ":error");
      }
    }
    st.turnRowid = newRowid;
    /* waiting 在途：失焦后补弹（聚焦期间 report 的保持在途）。先 check 登记、命中即弃；
     * 未命中 forget 后交 emit 统一出口（emit 内部还会查一次，避免这里双登记吃掉通知）。 */
    if (st.waiting && st.waiting.key) {
      var dup = st.dedup.check(st.waiting.key, nowMs());
      if (!dup) {
        st.dedup.forget(st.waiting.key);
        emit("waiting", st.waiting.key);
      }
      st.waiting = null;
    }
    checkQuotaExhausted(cfg);
  }

  function onDbEvent() {
    if (st.disposed) return null;
    var cfg = notifCfg();
    if (!cfg.enabled) return null;                 // 总开关 off：零工作（默认 off）
    if (!hasWindowActivity()) return null;
    var activity = "";
    try { activity = deps.windowActivity(); } catch (e) { return null; }
    var now = nowMs();
    if (activity === "focused") { st.focusHintAt = now; return null; }   // 聚焦只推进水位（时间化）不查询
    if (st.inFlight) return null;                  // 单飞
    if (st.lastQueryAt && now - st.lastQueryAt < PET_NOTIFY_QUERY_MIN_MS) return null;   // 节流 ≥2s
    if (st.unsupported) return null;               // schema 漂移后停用
    var zusagePy = typeof deps.zusagePy === "string" ? deps.zusagePy : "";
    var dbFile = typeof deps.dbFile === "function" ? deps.dbFile() : "";
    if (!zusagePy || !dbFile || typeof deps.runPython !== "function") { st.unsupported = "deps-missing"; return null; }
    st.inFlight = true;
    st.lastQueryAt = now;
    var gen = ++st.gen;
    var args = [zusagePy, "pet-events", "--db", String(dbFile),
      "--since-turn-rowid", String(st.turnRowid), "--since-target-ts", String(st.goalTs)];
    var p;
    try { p = deps.runPython(args, PET_NOTIFY_QUERY_TIMEOUT_MS); } catch (e) {
      st.inFlight = false;
      log("pet notify spawn failed:", e && e.message);
      return null;
    }
    /* 返回链永不 reject（spawn 失败已在 reject 分支吸收）：调用方 await 本返回值即可与
     * absorb 完成同步，且不会有 unhandled rejection。 */
    var settled = Promise.resolve(p).then(function (out) {
      if (gen !== st.gen || st.disposed) return;   // dispose/换代：迟到回执丢弃
      st.inFlight = false;
      if (typeof out !== "string" || !out) return; // 失败静默保留水位（下次重查）
      var data = null;
      try { data = JSON.parse(out); } catch (e) { return; }
      if (!data || typeof data !== "object") return;
      if (data.unsupported) { st.unsupported = String(data.unsupported); return; }
      absorb(data, now);
    }, function () {
      if (gen !== st.gen || st.disposed) return;
      st.inFlight = false;
    });
    return settled;
  }

  /* ---------- 协议动作 ---------- */

  function handle(action, req, wc, reply) {
    var respond = typeof reply === "function" ? reply : function () { };
    if (!req || typeof req !== "object") { respond({ ok: false, error: "invalid" }); return; }
    var allowed = Object.prototype.hasOwnProperty.call(PET_NOTIFY_REQ_KEYS, action) ? PET_NOTIFY_REQ_KEYS[action] : null;
    if (!allowed) { respond({ ok: false, kind: "unsupported", error: "unsupported" }); return; }
    var keys = Object.keys(req);
    for (var i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { respond({ ok: false, error: "invalid" }); return; }
    }
    if (st.disposed) { respond({ ok: false, error: "unsupported" }); return; }
    if (action === "pet-lib-notify-status") {
      var c = caps();
      var cfg = notifCfg();
      var out = {
        ok: true, protocol: PET_NOTIFY_PROTOCOL,
        supported: c.supported, permission: c.permission,
        source: { turn: cfg.completion, goal: cfg.goal, waiting: cfg.waiting },
        eventSource: c.eventSource, store: c.store,
      };
      if (c.reason) out.reason = c.reason;
      respond(out);
      return;
    }
    if (action === "pet-lib-notify-test") {
      /* 测试通知是用户显式点击：直发、绕过总开关与焦点门、不进去重表、不广播帧。 */
      if (!supportedFlag()) { respond({ ok: false, error: "unsupported" }); return; }
      var cat = req.category;
      if (cat !== "goal" && cat !== "waiting" && cat !== "error" && cat !== "exhausted") {
        respond({ ok: false, error: "invalid" });
        return;
      }
      if (showNow(cat)) respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL, shown: true, supported: true });
      else respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL, shown: false, supported: true, reason: "show-failed" });
      return;
    }
    /* pet-lib-notify-report */
    var sid = req.sessionId;
    var tid = req.turnId;
    var state = req.state;
    if (typeof sid !== "string" || !sid || typeof tid !== "string" || !tid ||
        (state !== "open" && state !== "resolved")) {
      respond({ ok: false, error: "invalid" });
      return;
    }
    var key = sid + ":" + tid + ":waiting";
    if (state === "open") {
      st.waiting = { key: key, at: nowMs() };
      onDbEvent();   // 失焦即弹；聚焦则保持在途（失焦后的 onDbEvent 补弹）
    } else {
      st.waiting = null;
      st.dedup.forget(key);   // resolved 后允许再次 open
      st.resolvedKeys.push(key);
      if (st.resolvedKeys.length > PET_NOTIFY_MAX_WAIT_RESOLVED) st.resolvedKeys.shift();
    }
    respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL });
  }

  function dispose() {
    st.disposed = true;
    st.gen++;                 // 迟到的 runPython 回执按代数丢弃
    st.inFlight = false;
    st.waiting = null;
    st.goalStatus = {};
    st.resolvedKeys.length = 0;
    st.dedup = petNotifyDedupCreate({
      max: PET_NOTIFY_DEDUP_MAX, ttlMs: PET_NOTIFY_DEDUP_TTL_MS,
      now: typeof deps.now === "function" ? deps.now : Date.now,
    });
  }

  return {
    handle: handle,
    onDbEvent: onDbEvent,
    dispose: dispose,
    caps: caps,
    /* PC4 只读镜像：goal 终态最新值（absorb 表，trimGoalSids 有界）。协调器的 pc4NotifySource
     * 复核链消费（complete→verified 映射在 10-companion-coordinator，audit-host-signals 口径）。 */
    goalStatusOf: function (sid) {
      var g = sid && st.goalStatus ? st.goalStatus[sid] : null;
      return g ? { status: g.status, timeUpdated: g.timeUpdated } : null;
    },
  };
}
