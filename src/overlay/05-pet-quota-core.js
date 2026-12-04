/* src/overlay/05-pet-quota-core.js —— 额度情绪适配纯函数层（Pet 3.0 · 角色 E，specs/smart-pet-quota-notify.md §1）。
 * 顶层零副作用：只有 var/function 声明与纯数据；不触 DOM/window/定时器。数据只来自调用方传入的
 * quota-client entryView——windows.*.percent 统一是已用口径（.zcode/rules/quota.md L30/L64），
 * remaining 只作显示补数；chip 的档位色/主窗逻辑完全不消费本分片（两条刻度并存不互替）。
 * 六档 = [0,20)[20,40)[40,60)[60,80)[80,100)[100,+∞)（interfaces §8 冻结）。NaN/负数/不可用
 * 一律不落 0 或 100 档（工作包 04-SERVICES §1、review R12）。
 * 事件归约（§1.5）：首次基线不误报；只在已用档位上升（跨档/阈值交叉）时发；磁滞 2pp 才落回
 * （100% 耗尽上升不延迟）；同档自动提醒冷却默认 30min（manual 解除一次；耗尽无视冷却）；
 * 抑制期间基线留在旧档（跨档待决，冷却到期或手动查询后放行一次）；epoch（subscription.validStart
 * 等）或源变化即静默重建基线（重置/换计划/切源不补播回升）。 */
var ZU_PET_QUOTA_TIERS = [
  { zh: "钱袋满溢", en: "Purse overflowing", anim: "waving", severity: "high" },
  { zh: "金袋叮当", en: "Coins jingling", anim: "jumping", severity: "high" },
  { zh: "钱袋如常", en: "Purse as usual", anim: "idle", severity: "normal" },
  { zh: "数金皱眉", en: "Frowning at coins", anim: "idle", severity: "normal" },
  { zh: "袋空如洗", en: "Nearly empty", anim: "waiting", severity: "low" },
  { zh: "分文不剩", en: "Nothing left", anim: "failed", severity: "low" },
];

/* 已用% → 档位 0..5；非有限数/负数 → null（不落档）。 */
function zuPetQuotaTier(usedPct) {
  if (typeof usedPct !== "number" || !isFinite(usedPct) || usedPct < 0) return null;
  if (usedPct >= 100) return 5;
  return Math.floor(usedPct / 20);
}

/* 权益纪元：subscription.validStart（当前周期起点）> plan.validStart > windows.plan.resetsAt
 * （周期重置/到期）> plan.validEnd。任一成分变化 = 重置/换计划，事件基线静默重建。 */
function zuPetQuotaEntitlementEpoch(source) {
  if (!source || typeof source !== "object") return "";
  var sub = source.subscription && typeof source.subscription === "object" ? source.subscription : null;
  var plan = source.plan && typeof source.plan === "object" ? source.plan : null;
  var wins = source.windows && typeof source.windows === "object" ? source.windows : null;
  if (sub && typeof sub.validStart === "number" && isFinite(sub.validStart)) return String(sub.validStart);
  if (plan && typeof plan.validStart === "number" && isFinite(plan.validStart)) return String(plan.validStart);
  if (wins && wins.plan && typeof wins.plan.resetsAt === "number" && isFinite(wins.plan.resetsAt)) return String(wins.plan.resetsAt);
  if (plan && typeof plan.validEnd === "number" && isFinite(plan.validEnd)) return String(plan.validEnd);
  return "";
}

/* entryView → 归一视图模型（specs/smart-pet-quota-notify.md §1.3）。source 非 object → null。 */
function zuPetQuotaView(source, opts) {
  if (!source || typeof source !== "object") return null;
  var o = opts || {};
  var now = typeof o.now === "number" && isFinite(o.now) ? o.now : Date.now();
  var status = typeof source.status === "string" ? source.status : "";
  /* 不可用状态集（quota-client 状态机全集的失败/未配置侧；disabled 是 ⚙ 显式关闭）。 */
  var BAD = { not_configured: 1, unsupported: 1, no_plan: 1, auth_failed: 1, network_error: 1, parse_error: 1, disabled: 1 };
  var wins = source.windows && typeof source.windows === "object" && !Array.isArray(source.windows) ? source.windows : null;
  var windows = [];
  var expired = false;
  if (wins) {
    for (var k in wins) {
      if (!Object.prototype.hasOwnProperty.call(wins, k)) continue;
      var w = wins[k];
      if (!w || typeof w !== "object") continue;
      var pct = typeof w.percent === "number" ? w.percent : NaN;
      if (!isFinite(pct) || pct < 0) continue;   // NaN/负数窗口丢弃，绝不落 0 或 100 档（R12）
      var resetsAt = w.resetsAt;                 // ms 数字或服务端字符串，原样透传
      var exp = w.expires === true;              // one_time 池：resetsAt 是「到期」不是周期重置
      if (exp && typeof resetsAt === "number" && isFinite(resetsAt) && resetsAt < now) expired = true;
      windows.push({ key: k, usedPct: pct, remainingPct: Math.max(0, 100 - pct), resetsAt: resetsAt, expires: exp });
    }
  }
  var bal = source.balance && typeof source.balance === "object" ? source.balance : null;
  var amount = bal && typeof bal.amount === "number" && isFinite(bal.amount) ? bal.amount : null;
  var kind = windows.length >= 1 ? "windows" : (amount !== null ? "balance" : "unknown");
  var usable = kind === "windows" ? !BAD[status] : (kind === "balance" ? !BAD[status] : false);
  if (expired) usable = false;
  var view = {
    sourceKey: typeof o.sourceKey === "string" ? o.sourceKey : (typeof source.id === "string" ? source.id : ""),
    label: typeof source.label === "string" ? source.label : "",
    kind: kind,
    windows: windows,
    usable: usable,
    stale: source.stale === true,
    status: status,
    fetchedAt: typeof source.fetchedAt === "number" ? source.fetchedAt : null,
    currency: bal && typeof bal.currency === "string" ? bal.currency : "",
    amount: amount,
    overdrawn: amount !== null && amount < 0,
    unlimited: false,   // 现协议无可靠「无限」证据字段，恒 false（specs/smart-pet-quota-notify.md §1.3）
    epoch: zuPetQuotaEntitlementEpoch(source),
    expired: expired,
  };
  return view;
}

/* 事件归约（§1.5）：prev 是上一次返回的 state（调用方原样存回；可 null）。
 * opts = { sourceKey, cooldownMs, manual }。返回 { events:[...], state }。 */
function zuPetQuotaTransition(prev, view, now, opts) {
  var events = [];
  var o = opts || {};
  if (!view || typeof view !== "object" || view.kind !== "windows" || view.usable !== true) {
    return { events: events, state: prev || null };
  }
  var sourceKey = typeof o.sourceKey === "string" ? o.sourceKey : "";
  var cooldownMs = typeof o.cooldownMs === "number" && isFinite(o.cooldownMs) && o.cooldownMs >= 0
    ? o.cooldownMs : 30 * 60 * 1000;
  var key = sourceKey + "|" + (view.epoch || "");
  var st = prev && typeof prev === "object" && prev.key === key
    ? prev
    : { key: key, sourceKey: sourceKey, windows: {} };   // 首次/切源/重置换计划：全新基线（静默）
  var ws = view.windows || [];
  for (var i = 0; i < ws.length; i++) {
    var w = ws[i];
    var t = zuPetQuotaTier(w.usedPct);
    if (t === null) continue;
    var cur = st.windows[w.key];
    if (!cur) {
      st.windows[w.key] = { tier: t, lastEventAt: -1, lastEventTier: -1 };   // 首见该窗口：静默建基线
      continue;
    }
    if (t > cur.tier) {
      /* 已用档位上升（变差）：同档自动提醒冷却（manual 解除一次）；耗尽（档 5）无视冷却即时发；
       * 抑制时基线留在旧档——跨档保持待决，冷却到期/手动后放行一次。 */
      var cooling = cur.lastEventAt >= 0 && (now - cur.lastEventAt) < cooldownMs && cur.lastEventTier === t;
      if (o.manual === true) cooling = false;
      if (!cooling) {
        var meta = ZU_PET_QUOTA_TIERS[t];
        events.push({
          windowKey: w.key, tier: t, prevTier: cur.tier, usedPct: w.usedPct,
          remainingPct: w.remainingPct, resetsAt: w.resetsAt,
          text: { zh: meta.zh, en: meta.en }, anim: meta.anim, severity: meta.severity, at: now,
        });
        cur.tier = t;
        cur.lastEventAt = now;
        cur.lastEventTier = t;
      }
    } else if (t < cur.tier) {
      /* 回升不播事件（不反复播余额回升）；磁滞 2pp 才落回基线（19.9 不落回档 0，17.9 才落）。 */
      if (w.usedPct <= (t + 1) * 20 - 2) cur.tier = t;
    }
  }
  return { events: events, state: st };
}

/* ---------- 「查看额度」明细文案（v600） ---------- */
/* 窗口键 → 句子里用的名字；键的书写顺序就是 chip 的窗口顺序（今日 / 5 小时 / 7 天 / 月 / 套餐），未知键排在最后、键名原样。
 * 顺序表从名字表派生、不另写一遍字符串：daily 等退役词包 id 是词包测试的保留字面量（tests/overlay-status-rotator 的
 * RETIRED_PACK_IDS——退役词包 id 不得以双引号字面量出现在轮播分片范围内，注释里也不行；v600 全量回归实证），
 * 在这里只能以对象键的形式出现。 */
var ZU_PET_QUOTA_WIN_NAMES = {
  daily: { zh: "今日", en: "today" }, fiveHour: { zh: "5 小时窗", en: "5-hour" }, weekly: { zh: "7 天窗", en: "weekly" },
  monthly: { zh: "本月", en: "monthly" }, plan: { zh: "套餐", en: "plan" }
};
var ZU_PET_QUOTA_WIN_ORDER = Object.keys(ZU_PET_QUOTA_WIN_NAMES);
var ZU_PET_QUOTA_DETAIL_MAX_WINDOWS = 3;

function zuPetQuotaWinRank(key) {
  var i = ZU_PET_QUOTA_WIN_ORDER.indexOf(key);
  return i < 0 ? ZU_PET_QUOTA_WIN_ORDER.length : i;
}

/* 已用% → 文案里的数字：最多一位小数（23 → "23"，40.34 → "40.3"） */
function zuPetQuotaPctLabel(pct) {
  return String(Math.round(pct * 10) / 10);
}

/* 归一视图 → 「查看额度」明细文案 { zh, en }（specs/smart-pet-quota-notify.md §1.6）。
 * 窗口类型：「<最高档短语>：<方案名> · <窗口>已用 x%，<窗口>已用 y%…。」，最多列 3 个窗口；stale 加标注。
 * 余额类型：「<方案名> 余额 <币种> <金额>。」（负数标「已透支」）。视图不可用 / 未知类型 / 没有窗口或金额 → null。 */
function zuPetQuotaDetailText(view) {
  if (!view || typeof view !== "object" || view.usable !== true) return null;
  var label = typeof view.label === "string" ? view.label : "";
  if (view.kind === "balance") {
    if (typeof view.amount !== "number" || !isFinite(view.amount)) return null;
    var money = (typeof view.currency === "string" && view.currency ? view.currency + " " : "") + view.amount.toFixed(2);
    return {
      zh: (label ? label + " " : "") + (view.overdrawn === true ? "余额已透支 " : "余额 ") + money + "。",
      en: (label ? label + " " : "") + (view.overdrawn === true ? "balance overdrawn " : "balance ") + money + ".",
    };
  }
  if (view.kind !== "windows" || !Array.isArray(view.windows) || !view.windows.length) return null;
  var ws = view.windows.slice().sort(function (a, b) { return zuPetQuotaWinRank(a.key) - zuPetQuotaWinRank(b.key); });
  var maxTier = 0, zh = [], en = [];
  var n = Math.min(ws.length, ZU_PET_QUOTA_DETAIL_MAX_WINDOWS);
  for (var i = 0; i < n; i++) {
    var w = ws[i];
    var nm = Object.prototype.hasOwnProperty.call(ZU_PET_QUOTA_WIN_NAMES, w.key) ? ZU_PET_QUOTA_WIN_NAMES[w.key] : null;
    var key = String(w.key);
    var pct = zuPetQuotaPctLabel(w.usedPct);
    zh.push((nm ? nm.zh + "已用 " : key + " 已用 ") + pct + "%");
    en.push((nm ? nm.en : key) + " " + pct + "% used");
    var t = zuPetQuotaTier(w.usedPct);
    if (t !== null && t > maxTier) maxTier = t;
  }
  var meta = ZU_PET_QUOTA_TIERS[maxTier];
  var more = ws.length > n ? "…" : "";
  var staleZh = view.stale === true ? "（数据可能过期）" : "", staleEn = view.stale === true ? " (may be stale)" : "";
  return {
    zh: meta.zh + "：" + (label ? label + " · " : "") + zh.join("，") + more + staleZh + "。",
    en: meta.en + ": " + (label ? label + " · " : "") + en.join(", ") + more + staleEn + ".",
  };
}
