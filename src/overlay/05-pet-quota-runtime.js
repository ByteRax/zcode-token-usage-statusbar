/* src/overlay/05-pet-quota-runtime.js —— 额度情绪门面 zuPetQuota（PC4 Beta · 角色 E，specs/smart-pet-quota-notify.md §2）。
 * 文档级单例（仿 05-pet-client.js 形态；顶层零副作用：IIFE 只初始化纯数据）。只消费主 Agent
 * 挂钩传入的 __zusageUpdate 额度帧（onFrame(quota, frame)——08 分片 updateLive 内 zuMascotNotify
 * 调用点旁），零新增定时器零轮询：冷却/磁滞/纪元判定全部在 onFrame 内对 Date.now() 完成。
 * 配置读 V2 权威视图 zuPetClient.pc4View()（balance 段 + companion.workMode 总静音门；缺席按冻结
 * 默认 follow 语义），不替用户切账号。事件出口是 V2 事实通道：zuMascotPc4FactSay（mascot 最小事实
 * 气泡；X14 后 V1 门面 zuPetBhv 已删）+ ZU_MASCOT_PC4_API.playAnim；额度事实不进 V2 冷却/租约
 * （D2 真实类别独立），睡眠中禁自动泡/动画（ZU_MASCOT_PC4_API.getSleepState 自查，缺席=false）。
 * 手动查询复用既有 quota-refresh 动作（不新增 API），睡眠中禁用；v600 起了就看得到——明细泡从缓存
 * 立刻出，缓存不可用则说「暂时查不到」并等刷新后的那一帧补一次（明细文案是 core 的 zuPetQuotaDetailText）；
 * previewSet 供预览 Tab 合成档位视图，事件不外发（预览 scope 隔离）。 */
var zuPetQuota = (function () {
  var st = {
    started: false,
    view: null,          // 最后归一视图（真实源）
    sourceKey: "",
    tstate: null,        // zuPetQuotaTransition 的 state（切源/换纪元由 core 静默重建）
    manualAt: 0,         // 手动查询时刻；下一次同源帧消费 manual:true 后清零
    manualSource: "",
    manualPending: false, // 手动查询时缓存不可用：等刷新后的那一帧补一次明细（v600）
    manualPendingAt: 0,   // 挂 pending 的那次点击时刻（manualAt 会被下一帧消费清零，补泡判定不能依赖它）
    previewPct: null,
  };
  var DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;
  var MANUAL_PENDING_MS = 60 * 1000;   // 超过这么久才来的帧不再补明细（判定在 onFrame 内，零定时器）

  function nowMs() { try { return Date.now(); } catch (e) { return 0; } }

  /* V2 权威配置：pc4View().balance（enabled/sourceMode/fixedSourceKey/cooldownMin/lowThreshold）。
   * companion.workMode==="off" 视为陪伴总静音（额度事实也闭嘴）；其余 workMode 不拦事实通道。 */
  function cfgView() {
    try {
      if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function") {
        var doc = zuPetClient.pc4View();
        if (doc && typeof doc === "object") return doc;
      }
    } catch (e) { }
    return null;
  }

  function cfgBalance() {
    var doc = cfgView();
    return doc && doc.balance && typeof doc.balance === "object" ? doc.balance : null;
  }

  function companionMuted() {
    var doc = cfgView();
    return !!(doc && doc.companion && doc.companion.workMode === "off");
  }

  /* 发言目标 petKey：主伙伴在场优先，否则第一只在场者；再回退 V2 roster（与引擎目标一致）。 */
  function stagePetKey() {
    var prim = "";
    try {
      var doc = cfgView();
      prim = doc && doc.roster && typeof doc.roster.primaryPetKey === "string" ? doc.roster.primaryPetKey : "";
    } catch (e0) { }
    try {
      if (typeof ZU_MASCOT_PC4_API !== "undefined" && ZU_MASCOT_PC4_API && typeof ZU_MASCOT_PC4_API.listActors === "function") {
        var acts = ZU_MASCOT_PC4_API.listActors();
        for (var i = 0; i < acts.length; i++) {
          if (acts[i] && acts[i].petKey && acts[i].petKey === prim) return prim;
        }
        if (acts.length && acts[0] && acts[0].petKey) return acts[0].petKey;
      }
    } catch (e1) { }
    return prim;
  }

  /* PC4 睡眠自查（缺席=false）：manual 意图 × 非 awake 相位才算睡着。 */
  function petManualAsleep(petKey) {
    try {
      if (typeof ZU_MASCOT_PC4_API !== "undefined" && ZU_MASCOT_PC4_API && typeof ZU_MASCOT_PC4_API.getSleepState === "function") {
        var s = ZU_MASCOT_PC4_API.getSleepState(petKey);
        return !!(s && s.intent === "manual" && s.phase !== "awake");
      }
    } catch (e) { }
    return false;
  }

  function cooldownMs() {
    var bal = cfgBalance();
    if (bal && typeof bal.cooldownMin === "number" && isFinite(bal.cooldownMin) &&
        bal.cooldownMin >= 5 && bal.cooldownMin <= 240) return bal.cooldownMin * 60000;
    return DEFAULT_COOLDOWN_MS;
  }

  function sleeping() {
    var pk = stagePetKey();
    return !!pk && petManualAsleep(pk);
  }

  function emit(events) {
    if (!events || !events.length || companionMuted()) return;   // workMode off：陪伴总静音
    var pk = stagePetKey();
    if (!pk || petManualAsleep(pk)) return;   // 睡眠禁自动泡/动画（醒后不补播：事件已随基线消费）
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      var text = typeof L === "function" ? L(ev.text.zh, ev.text.en) : ev.text.zh;
      try {
        // V2 事实通道直发（不进 V2 冷却/租约——D2 真实类别独立；mascot 缺席=静默降级）
        if (typeof zuMascotPc4FactSay === "function") zuMascotPc4FactSay(pk, text, 8000);
        if (ev.anim && ev.anim !== "idle" && typeof ZU_MASCOT_PC4_API !== "undefined" &&
            ZU_MASCOT_PC4_API && typeof ZU_MASCOT_PC4_API.playAnim === "function") {
          ZU_MASCOT_PC4_API.playAnim(pk, "q" + (st.evSeq = (st.evSeq || 0) + 1), ev.anim);
        }
      } catch (e) { }
    }
  }

  /* 「查看额度」的明细泡（v600）：manual 事实气泡；点在谁头上就出在谁头上（petKey 可解析时）。 */
  function sayManual(rec, actor, text) {
    if (!text || typeof zuMascotPc4FactSay !== "function") return;
    var pk = (actor && typeof zuMascotActorPetKey === "function") ? zuMascotActorPetKey(actor) : "";
    if (!pk) pk = stagePetKey();
    var s = typeof L === "function" ? L(text.zh, text.en) : text.zh;
    try { zuMascotPc4FactSay(pk, s, 10000); } catch (e) { }
  }

  /* 点击时缓存不可用 → 挂 pending：等刷新之后的那一帧（fetchedAt ≥ 点击时刻）补一次明细；刷新后仍不可用
   * 就不再叠泡；换源或超过 MANUAL_PENDING_MS 作废。全部在 onFrame 内判定。 */
  function manualFollowUp(view, sid, now) {
    if (!st.manualPending) return;
    st.manualPending = false;
    if (sid !== st.manualSource || now - st.manualPendingAt > MANUAL_PENDING_MS) return;
    var fetchedAt = view && typeof view.fetchedAt === "number" && isFinite(view.fetchedAt) ? view.fetchedAt : null;
    if (fetchedAt === null || fetchedAt < st.manualPendingAt) { st.manualPending = true; return; }   // 还没刷新到：继续等
    sayManual(null, null, zuPetQuotaDetailText(view));
  }

  function pickSource(quota, frame) {
    var sources = quota.sources;
    var bal = cfgBalance();
    if (bal && bal.sourceMode === "fixed" && typeof bal.fixedSourceKey === "string" && bal.fixedSourceKey &&
        Object.prototype.hasOwnProperty.call(sources, bal.fixedSourceKey)) {
      return bal.fixedSourceKey;
    }
    var sid = frame && typeof frame.sourceId === "string" && frame.sourceId ? frame.sourceId : "";
    if (!sid || !Object.prototype.hasOwnProperty.call(sources, sid)) {
      sid = typeof quota.active === "string" && quota.active &&
        Object.prototype.hasOwnProperty.call(sources, quota.active) ? quota.active : "";
    }
    return sid;
  }

  function onFrame(quota, frame) {
    if (!st.started || !quota || typeof quota !== "object") return;
    var sources = quota.sources && typeof quota.sources === "object" && !Array.isArray(quota.sources)
      ? quota.sources : null;
    if (!sources) { st.view = null; st.sourceKey = ""; return; }
    var sid = pickSource(quota, frame);
    var src = sid ? sources[sid] : null;
    if (!src || typeof src !== "object") {
      // 来源消失：连记住的主显源一起清掉，否则「查看额度」会对着不存在的源发刷新、报「查不到」而不是「没有来源」（v600）
      st.view = null; st.sourceKey = ""; return;
    }
    var manual = false;
    if (st.manualAt) {
      manual = sid === st.manualSource;   // 换源后手动标记作废
      st.manualAt = 0;
    }
    var now = nowMs();
    var view = zuPetQuotaView(src, { now: now, sourceKey: sid });
    st.view = view;
    st.sourceKey = sid;
    manualFollowUp(view, sid, now);
    var r = zuPetQuotaTransition(st.tstate, view, now,
      { sourceKey: sid, cooldownMs: cooldownMs(), manual: manual });
    st.tstate = r.state;
    emit(r.events);
  }

  function previewView(pct) {
    return {
      sourceKey: "preview", label: "", kind: "windows", usable: true,
      stale: false, status: "ok", fetchedAt: nowMs(), currency: "", amount: null,
      overdrawn: false, unlimited: false, epoch: "preview", expired: false,
      windows: [{ key: "preview", usedPct: pct, remainingPct: Math.max(0, 100 - pct), resetsAt: null, expires: false }],
    };
  }

  return {
    start: function () { st.started = true; },
    stop: function () { st.started = false; st.tstate = null; st.manualPending = false; },   // view 保留只读
    onFrame: onFrame,
    view: function () {
      if (st.previewPct !== null) return previewView(st.previewPct);
      return st.view;
    },
    /* 手动查询（specs/smart-pet-quota-notify.md §2）：睡眠中禁用；复用既有 quota-refresh 动作（缓存优先、
     * 显式刷新走既有 TTL/熔断豁免），结果经下一帧 onFrame 回流并解除一次同档冷却。
     * v600：点了就要看得到——以前只发刷新、不出泡（只有档位刚好变差才说话），用户侧就是「点了没反应」。
     * 缓存里有可用明细就立刻出泡（actor = 点击的宠物）；没有就说「暂时查不到」并挂 pending 等刷新后的那一帧。 */
    manualQuery: function (rec, actor) {
      // 回执：true = 已发出刷新（明细泡已出或已挂 pending）；false = 睡眠 / 无来源 / 发送失败（调用方据此给中性提示）
      var mqPk = (actor && typeof zuMascotActorPetKey === "function") ? zuMascotActorPetKey(actor) : stagePetKey();
      if (mqPk && petManualAsleep(mqPk)) return false;
      var sid = st.sourceKey;
      if (!sid) return false;
      try {
        if (typeof pluginRequest === "function") pluginRequest("quota-refresh", { sourceId: sid }, null);
      } catch (e) { return false; }
      st.manualAt = nowMs();
      st.manualSource = sid;
      var text = zuPetQuotaDetailText(st.view);
      st.manualPending = false;
      if (text) sayManual(rec, actor, text);
      else {
        st.manualPending = true;
        st.manualPendingAt = st.manualAt;
        sayManual(rec, actor, { zh: "额度暂时查不到，稍后再试。", en: "Plan quota is unavailable right now; try again later." });
      }
      return true;
    },
    previewSet: function (pct) {
      st.previewPct = typeof pct === "number" && isFinite(pct) && pct >= 0 ? pct : null;
    },
  };
})();
