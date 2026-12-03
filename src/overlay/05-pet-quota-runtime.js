/* src/overlay/05-pet-quota-runtime.js —— 额度情绪门面 zuPetQuota（Pet 3.0 · 角色 E，specs/smart-pet-quota-notify.md §2）。
 * 文档级单例（仿 05-pet-client.js 形态；顶层零副作用：IIFE 只初始化纯数据）。只消费主 Agent
 * 挂钩传入的 __zusageUpdate 额度帧（onFrame(quota, frame)——08 分片 updateLive 内 zuMascotNotify
 * 调用点旁，见 roles/E-integration.md §1），零新增定时器零轮询：冷却/磁滞/纪元判定全部在
 * onFrame 内对 Date.now() 完成。主显源跟随 chip 同款 frame.sourceId 或行为配置 balance.fixedSourceKey
 * （zuPetBhv.cfg() 守卫，缺席用冻结默认 follow），不替用户切账号。事件经 zuPetBhv.say/requestAnim
 * 守卫外发（对方分片未合并时静默）；睡眠禁自动泡/动画的最终裁决在 C 的 say/requestAnim gating
 * （睡眠期间只 dream/wake，interfaces §7），本分片在 isManualAsleep 可确认时再自查一道。
 * 手动查询复用既有 quota-refresh 动作（不新增 API），睡眠中禁用；previewSet 供预览 Tab 合成
 * 档位视图，事件不外发（预览 scope 隔离，interfaces §0/§2）。 */
/* 主舞台解析钩子：由 05-pixel-mascot 的 zuMascotBoot 登记为 zuMascotQuotaStageOfImpl、dispose 归还 null。
 * 必须在这里声明——Boot 的登记条件带 typeof 守卫（变量得先存在），以前没人声明，真机上永远登记不上：
 * 余额气泡与「发送测试通知」的伙伴演出都找不到舞台（单测夹具预置了 null，所以一直是绿的；v587 实机发现）。 */
var zuPetQuotaStageOf = null;
var zuPetQuota = (function () {
  var st = {
    started: false,
    view: null,          // 最后归一视图（真实源）
    sourceKey: "",
    tstate: null,        // zuPetQuotaTransition 的 state（切源/换纪元由 core 静默重建）
    manualAt: 0,         // 手动查询时刻；下一次同源帧消费 manual:true 后清零
    manualSource: "",
    previewPct: null,
  };
  var DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;

  function nowMs() { try { return Date.now(); } catch (e) { return 0; } }

  function cfgBalance() {
    try {
      if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.cfg === "function") {
        var doc = zuPetBhv.cfg();
        if (doc && doc.balance && typeof doc.balance === "object") return doc.balance;
      }
    } catch (e) { }
    return null;
  }

  function cooldownMs() {
    var bal = cfgBalance();
    if (bal && typeof bal.cooldownMin === "number" && isFinite(bal.cooldownMin) &&
        bal.cooldownMin >= 5 && bal.cooldownMin <= 240) return bal.cooldownMin * 60000;
    return DEFAULT_COOLDOWN_MS;
  }

  /* E 拥有的可选钩子（var，缺省不存在即 null）：主 Agent/C2 接线可赋
   * zuPetQuotaStageOf = function () { return <主舞台 rec>; }；解析不到传 null，
   * C 的 say/requestAnim 对 null rec 的容忍是 C 侧契约（roles/E-integration.md §4）。 */
  function stageRec() {
    try { if (typeof zuPetQuotaStageOf === "function") return zuPetQuotaStageOf(); } catch (e) { }
    return null;
  }

  function sleeping(rec) {
    try {
      if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.isManualAsleep === "function") {
        return zuPetBhv.isManualAsleep(rec || null) === true;
      }
    } catch (e) { }
    return false;
  }

  function emit(events) {
    if (!events || !events.length) return;
    var rec = stageRec();
    if (sleeping(rec)) return;   // 睡眠禁自动泡/动画（醒后不补播：事件已随基线消费）
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      var text = typeof L === "function" ? L(ev.text.zh, ev.text.en) : ev.text.zh;
      if (typeof zuPetBhv !== "undefined" && zuPetBhv) {
        try {
          if (typeof zuPetBhv.say === "function") {
            zuPetBhv.say(rec, null, "lowQuota", text, { ttlMs: 8000, windowKey: ev.windowKey, tier: ev.tier });
          }
          if (ev.anim && ev.anim !== "idle" && typeof zuPetBhv.requestAnim === "function") {
            zuPetBhv.requestAnim(rec, null, ev.anim, 4000);
          }
        } catch (e) { }
      }
    }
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
    if (!sources) { st.view = null; return; }
    var sid = pickSource(quota, frame);
    var src = sid ? sources[sid] : null;
    if (!src || typeof src !== "object") { st.view = null; return; }
    var manual = false;
    if (st.manualAt) {
      manual = sid === st.manualSource;   // 换源后手动标记作废
      st.manualAt = 0;
    }
    var view = zuPetQuotaView(src, { now: nowMs(), sourceKey: sid });
    st.view = view;
    st.sourceKey = sid;
    var r = zuPetQuotaTransition(st.tstate, view, nowMs(),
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
    stop: function () { st.started = false; st.tstate = null; },   // view 保留只读
    onFrame: onFrame,
    view: function () {
      if (st.previewPct !== null) return previewView(st.previewPct);
      return st.view;
    },
    /* 手动查询：睡眠中禁用（specs/smart-pet-quota-notify.md §2）；复用既有 quota-refresh
     * 动作（缓存优先、显式刷新走既有 TTL/熔断豁免），结果经下一帧 onFrame 回流并解除一次
     * 同档冷却。 */
    manualQuery: function (rec) {
      // 回执：true = 已发出刷新；false = 睡眠 / 无来源 / 发送失败（调用方据此给中性提示）
      if (sleeping(rec)) return false;
      var sid = st.sourceKey;
      if (!sid) return false;
      try {
        if (typeof pluginRequest === "function") pluginRequest("quota-refresh", { sourceId: sid }, null);
      } catch (e) { return false; }
      st.manualAt = nowMs();
      st.manualSource = sid;
      return true;
    },
    previewSet: function (pct) {
      st.previewPct = typeof pct === "number" && isFinite(pct) && pct >= 0 ? pct : null;
    },
  };
})();
