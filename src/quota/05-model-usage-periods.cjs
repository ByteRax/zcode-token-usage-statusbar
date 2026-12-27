/* ---------- 周期引擎（entry.modelUsage · A03 P1 纯函数） ----------
 * 输入 entryView 形状的额度条目，输出协议 PROTOCOL-FREEZE-v1 §2.1 的 modelUsage 对象。
 * 判定规则严格按 §2.2 A–G：证据不足即降级为本地近似，绝不冒充官方周期。
 * 本分片只含函数声明与常量表（拼接顺序在名字典序上先于 05-quota-detail/05-scheduler，
 * 不得在顶层引用其它分片的 const；函数经全局提升在调用期解析，跨分片安全）。 */
const MU_7D_MS = 7 * 86400 * 1000;
const MU_BUCKET_MS = 300000;   // 滚动实例 5 分钟桶（§2.4）
const MU_ROW_KEYS = ["fiveHour", "daily", "weekly", "monthly", "plan"];
const MU_ROW_NOMINAL_MS = { fiveHour: 5 * 3600 * 1000, daily: 24 * 3600 * 1000, weekly: MU_7D_MS, monthly: 30 * 86400 * 1000, plan: null };
const MU_FALLBACK_ID = { fiveHour: "recent5h", daily: "recent24h", weekly: "recent7d", monthly: "recent30d", plan: "localSince" };
const MU_TAB_ORDER = { fiveHour: 100, recent5h: 100, daily: 150, recent24h: 150, today: 160,
  weekly: 200, recent7d: 200, monthly: 250, recent30d: 250, thisMonth: 260,
  plan: 295, subscription: 300, localSince: 305, keyLifetime: 310, all: 320 };
/* BigModel/Z.ai 家族（含 team 变体）：weekly 7 天周期有官方文档背书（docs.z.ai/devpack/
 * overview「resets every 7 days」），5 小时额度按消耗量滚动恢复、非固定墙钟窗。 */
const MU_BIGMODEL_FAMILY = { bigmodel: true, zai: true, "bigmodel-team": true, "zai-team": true };

/* 时间值解析 → 毫秒：数字秒/毫秒自适应（正有限）；字符串仅收带时刻的日期时间
 * （Date.parse，含时区偏移按偏移算）；日期-only「yyyy-mm-dd」拒绝（不得当本地/UTC 午夜冒充边界）。 */
function muTimeMs(v) {
  if (typeof v === "number" && isFinite(v)) {
    if (v <= 0) return null;
    return v < 1e12 ? v * 1000 : v;
  }
  if (typeof v === "string" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
    const t = Date.parse(v);
    return isFinite(t) ? t : null;
  }
  return null;
}
/* 本机时区自然日/月起点（D 类纯本地 Tab 用；不得用 UTC 硬套） */
function muLocalDayStartMs(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}
function muLocalMonthStartMs(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
}
function muInstanceClosed(id, startMs, endMs) { return id + ":" + startMs + "-" + endMs; }
function muInstanceOpen(id, startMs) { return id + ":" + startMs; }
function muInstanceRolling(id, asOf) { return id + ":" + Math.floor(asOf / MU_BUCKET_MS); }
function muEvidence(method, authority, asOf) { return { method: method, authority: authority, observedAtMs: asOf }; }

/* E 门：不可用判定（§2.2 E）。返回 reason 字符串或 null（可用）。 */
function muUnavailableReason(input, adapterId, entry) {
  const given = input && typeof input.statsUnavailableReason === "string" ? input.statsUnavailableReason.trim() : "";
  if (given) return given.slice(0, 60);
  if (MU_BIGMODEL_FAMILY[adapterId] && /-team$/.test(adapterId)) return "team";   // 渲染端既有静态提示分支
  const status = entry && typeof entry.status === "string" ? entry.status : "";
  if (!entry || typeof entry !== "object") return "no_entry";
  if (status && status !== "ok" && status !== "idle") return status;   // disabled/not_configured/unsupported/no_plan/auth_failed…
  return null;
}
/* C 回退（§2.2 C）：有官方窗口行但边界不可证 → 按名义时长的本地近似（localSince 无界起点） */
function muFallbackPeriod(rowKey, asOf) {
  const id = MU_FALLBACK_ID[rowKey];
  if (id === "localSince") {
    return { id: id, instanceId: muInstanceOpen(id, null), kind: "localRange", quotaWindowKey: rowKey, link: "approximate",
      startAtMs: null, endAtMs: asOf, exactness: "approximate", available: true,
      evidence: muEvidence("local fallback (boundary unconfirmed)", "plan row present, only expiry semantics", asOf) };
  }
  const span = MU_ROW_NOMINAL_MS[rowKey];
  return { id: id, instanceId: muInstanceRolling(id, asOf), kind: "localRange", quotaWindowKey: rowKey, link: "approximate",
    startAtMs: asOf - span, endAtMs: asOf, durationMs: span, exactness: "approximate", available: true,
    evidence: muEvidence("local fallback (boundary unconfirmed)", "window row present, start unprovable", asOf) };
}
/* v1.2 守卫一（活跃窗，QUI-C-07 对齐）：percent>0 或带金额窗 used>0；零用量（percent=0
 * 且无 used>0）的 reset/startsAt 可能是空闲占位，不制造 confirmed 周期。 */
function muWindowActive(w) {
  return (typeof w.percent === "number" && w.percent > 0) || (typeof w.used === "number" && w.used > 0);
}
/* A 确认固定窗（§2.2 A）：起点三来源（startsAt / resetAt−durationMs / BigModel weekly 文档 7 天），
 * 终点=可信 reset；过期实例走 F（available=false, awaiting_refresh 保留 Tab 位）。 */
function muFixedPeriod(rowKey, w, startMs, endMs, asOf, method, authority) {
  if (!muWindowActive(w)) return muFallbackPeriod(rowKey, asOf);   // 过期实例同理不占 awaiting_refresh 位
  if (!(endMs > startMs)) return muFallbackPeriod(rowKey, asOf);   // end<=start：非法边界不冒充
  /* v1.2 守卫二（时长合理）：派生时长超该行名义时长 2 倍视为字段错配（plan 名义无界不设上限） */
  const nominal = MU_ROW_NOMINAL_MS[rowKey];
  if (nominal != null && endMs - startMs > 2 * nominal) return muFallbackPeriod(rowKey, asOf);
  if (startMs > asOf) return muFallbackPeriod(rowKey, asOf);       // 未来起点：不是当前窗
  const expired = endMs <= asOf;
  const p = { id: rowKey, instanceId: muInstanceClosed(rowKey, startMs, endMs), kind: "fixedWindow",
    quotaWindowKey: rowKey, link: "confirmed", startAtMs: startMs, endAtMs: endMs,
    resetAtMs: endMs, durationMs: endMs - startMs, exactness: "confirmed", available: !expired,
    evidence: muEvidence(method, authority, asOf) };
  if (expired) p.reason = "awaiting_refresh";   // §2.2 F
  const models = muModelsOf(w);
  if (models) p.models = models;
  return p;
}
function muModelsOf(w) {
  if (!Array.isArray(w.models)) return null;
  const list = w.models.filter((m) => typeof m === "string" && m);
  return list.length ? list : null;
}
/* 单窗口行 → 0/1 个 descriptor：confirmed 固定窗或本地回退（同一行只出一个）。 */
function muRowPeriod(adapterId, rowKey, w, asOf) {
  const resetMs = muTimeMs(w.resetsAt);
  const family = MU_BIGMODEL_FAMILY[adapterId];
  /* BigModel/Z.ai 五小时窗：官方文档「按消耗量 5 小时后恢复」，非固定墙钟窗 → 一律本地近似 */
  if (family && rowKey === "fiveHour") return muFallbackPeriod(rowKey, asOf);
  /* BigModel/Z.ai 周窗：unit=6 归类且活跃窗（QUI-C-07：同守卫一析取）才可能 confirmed */
  if (family && rowKey === "weekly") {
    if (w.classified !== true || w.unit !== 6 || resetMs == null) return muFallbackPeriod(rowKey, asOf);
    if (!muWindowActive(w)) return muFallbackPeriod(rowKey, asOf);
    const startMs = resetMs - MU_7D_MS;
    if (startMs > asOf) return muFallbackPeriod(rowKey, asOf);   // reset−7d 晚于 asOf：7 天口径与观测不符
    return muFixedPeriod(rowKey, w, startMs, resetMs, asOf, "resetAt-7d(docs.z.ai/devpack/overview)", "docs.z.ai/devpack/overview: resets every 7 days");
  }
  if (resetMs == null || resetMs <= 0 || resetMs <= asOf) {
    /* 终点不可信或已过：有 startsAt/durationMs 证据时仍可判「过期实例」；否则本地回退 */
    if (resetMs != null && resetMs <= asOf) {
      const pastStart = muPastStartOf(w, resetMs);
      if (pastStart != null) return muFixedPeriod(rowKey, w, pastStart, resetMs, asOf, muStartMethod(w), "response window fields");
    }
    return muFallbackPeriod(rowKey, asOf);
  }
  const start = muStartOf(w, resetMs, asOf);
  if (start == null) return muFallbackPeriod(rowKey, asOf);
  return muFixedPeriod(rowKey, w, start.ms, resetMs, asOf, start.method, "response window fields");
}
function muStartMethod(w) {
  return muTimeMs(w.startsAt) != null ? "startsAt(response)" : "resetAt-durationMs(response)";
}
function muPastStartOf(w, resetMs) {   // 过期实例（F）的起点：与活窗同源，但须落在过去
  const s = muStartOf(w, resetMs, Infinity);
  return s && s.ms <= resetMs ? s.ms : null;
}
/* A.1/A.2 起点证据：响应自带 startsAt，或 resetAt−durationMs（须不晚于 asOf 才是当前窗） */
function muStartOf(w, resetMs, asOf) {
  const wStart = muTimeMs(w.startsAt);
  if (wStart != null) return { ms: wStart, method: "startsAt(response)" };
  const dur = typeof w.durationMs === "number" && isFinite(w.durationMs) && w.durationMs > 0 ? w.durationMs : null;
  if (dur != null) {
    const calc = resetMs - dur;
    if (calc <= asOf) return { ms: calc, method: "resetAt-durationMs(response)" };
  }
  return null;
}
/* B 订阅 Tab（§2.2 B）：两端都来自服务端才出。当前注册表只有 BigModel 经
 * normalizeSubscriptionPlan 透出 validStartMs/renewBoundaryMs（服务端日历 Asia/Shanghai）。 */
function muSubscriptionPeriod(entry, asOf) {
  const plan = entry.plan && typeof entry.plan === "object" && !Array.isArray(entry.plan) ? entry.plan : null;
  const s = plan && typeof plan.validStartMs === "number" && isFinite(plan.validStartMs) ? plan.validStartMs : null;
  const e = plan && typeof plan.renewBoundaryMs === "number" && isFinite(plan.renewBoundaryMs) ? plan.renewBoundaryMs : null;
  if (s != null && e != null && e > s && s <= asOf && asOf < e) {
    return { id: "subscription", instanceId: muInstanceClosed("subscription", s, e), kind: "subscription", link: "confirmed",
      startAtMs: s, endAtMs: e, timeZone: "Asia/Shanghai", exactness: "confirmed", available: true,
      evidence: muEvidence("subscription-plan", "server calendar Asia/Shanghai (currentRenewTime/nextRenewTime)", asOf) };
  }
  /* v1.2：OpenCode console access 周期（两端来自服务端且包含 asOf 才出；并存时 BigModel 来源优先） */
  const ap = entry.accessPeriod && typeof entry.accessPeriod === "object" && !Array.isArray(entry.accessPeriod) ? entry.accessPeriod : null;
  const as0 = ap ? muTimeMs(ap.startsAt) : null, ae = ap ? muTimeMs(ap.endsAt) : null;
  if (as0 != null && ae != null && ae > as0 && as0 <= asOf && asOf < ae) {
    return { id: "subscription", instanceId: muInstanceClosed("subscription", as0, ae), kind: "subscription", link: "confirmed",
      startAtMs: as0, endAtMs: ae, exactness: "confirmed", available: true,
      evidence: muEvidence("subscription-plan", "console access window", asOf) };
  }
  return null;
}
/* D 纯本地时间 Tab（§2.2 D）：源没有任何官方窗口行；本机时区自然日/月，all 无界起点。 */
function muLocalTab(id, startMs, endMs, asOf) {
  return { id: id, instanceId: startMs == null ? muInstanceRolling(id, asOf) : muInstanceClosed(id, startMs, endMs),
    kind: "localRange", startAtMs: startMs, endAtMs: endMs, exactness: "approximate", available: true,
    evidence: muEvidence("local calendar", "client local time; no official window row", asOf) };
}
/* §2.3 默认选中：最短 confirmed 可统计窗 → 最短可用窗 → 纯本地 Tab 默认 thisMonth */
function muDefaultOf(periods) {
  const linked = periods.filter((p) => p.link);
  if (!linked.length) {
    const pref = periods.find((p) => p.id === "thisMonth" && p.available);
    return pref ? pref.id : (periods.find((p) => p.available) || {}).id || null;
  }
  const spanOf = (p) => (p.startAtMs != null && p.endAtMs != null ? p.endAtMs - p.startAtMs : Infinity);
  const avail = periods.filter((p) => p.available);
  const confirmed = avail.filter((p) => p.link === "confirmed").sort((a, b) => spanOf(a) - spanOf(b));
  if (confirmed.length) return confirmed[0].id;
  avail.sort((a, b) => spanOf(a) - spanOf(b));
  return avail.length ? avail[0].id : null;
}

/* 能力证据表（23 个 adapter id，供测试与 p1/A03-capability-matrix.json 直接驱动；
 * ids=引擎可产出的 descriptor id，unavailable=源级不可用原因，fixture=A01 矩阵登记的夹具形状）。 */
const MODEL_USAGE_CAPABILITIES = [
  { id: "bigmodel", runtimeKind: "plan", ids: ["recent5h", "weekly", "recent7d", "subscription"], confirmed: ["weekly", "subscription"],
    note: "5h 按消耗量滚动恢复（docs.z.ai）不 confirmed；weekly unit=6 文档 7 天；tools 永不出 Tab", fixture: "tests/quota-client.test.cjs:170 形状" },
  { id: "zai", runtimeKind: "plan", ids: ["recent5h", "weekly", "recent7d"], confirmed: ["weekly"],
    note: "同 bigmodel（不查订阅端点）", fixture: "tests/quota-client.test.cjs:627 形状" },
  { id: "bigmodel-team", runtimeKind: "plan", ids: [], confirmed: [], unavailable: "team",
    note: "渲染端既有静态提示分支（§2.2 E）", fixture: "tests/quota-team-plan.test.cjs:134 形状" },
  { id: "zai-team", runtimeKind: "plan", ids: [], confirmed: [], unavailable: "team",
    note: "同 bigmodel-team", fixture: "tests/quota-team-plan.test.cjs:178 形状" },
  { id: "zcode-start", runtimeKind: "plan", ids: ["localSince"], confirmed: [],
    note: "权益池只有到期时刻（expires:true）→ plan 行 approximate 回退，不叫本套餐", fixture: "tests/quota-zcode-start.test.cjs:89 形状" },
  { id: "minimax", runtimeKind: "plan", ids: ["recent5h", "recent7d"], confirmed: [],
    note: "窗长不在响应", fixture: "tests/quota-client.test.cjs:788 形状" },
  { id: "kimi", runtimeKind: "plan（PAYG 回落 balance）", ids: ["fiveHour", "weekly", "recent30d", "recent5h", "recent7d", "today", "thisMonth", "all"], confirmed: ["fiveHour", "weekly"],
    note: "limits 链 duration+timeUnit 协议确认窗长 → resetAt−durationMs confirmed；usages 占比窗/月窗与 PAYG 回退近似；恒 0 占比改取同键计数后沿用计数窗的窗长", fixture: "tests/quota-client.test.cjs「kimi: subscription shape (remaining 制)…」形状" },
  { id: "commandcode", runtimeKind: "plan", ids: ["recent5h", "recent7d", "recent30d", "monthly"], confirmed: ["monthly"],
    note: "月窗 currentPeriodStart 可解析时透传 startsAt 走 A.1（v1.2）；格式未验证的值不给键", fixture: "tests/quota-client.test.cjs:926 形状" },
  { id: "cline", runtimeKind: "plan", ids: ["recent5h", "recent7d", "recent30d"], confirmed: [],
    note: "只有 resetAt", fixture: "tests/quota-client.test.cjs:999 形状" },
  { id: "anthropic", runtimeKind: "plan", ids: ["recent5h", "recent7d"], confirmed: [],
    note: "seven_day 命名≠7d 硬窗", fixture: "tests/quota-client.test.cjs:1015 形状" },
  { id: "qianwen", runtimeKind: "plan", ids: ["recent24h", "recent7d", "recent30d", "recent5h"], confirmed: [],
    note: "窗长在键名，reset 单位未验证", fixture: "tests/quota-client.test.cjs:3112 形状" },
  { id: "deepseek", runtimeKind: "balance", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "余额无周期 → 纯本地 Tab", fixture: "tests/quota-client.test.cjs:671 形状" },
  { id: "openrouter", runtimeKind: "balance", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "total_usage 为累计非窗口", fixture: "tests/quota-client.test.cjs:1865 形状" },
  { id: "siliconflow", runtimeKind: "balance", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "余额无周期", fixture: "tests/quota-client.test.cjs:1865 形状" },
  { id: "mimo", runtimeKind: "plan", ids: ["recent30d"], confirmed: [],
    note: "月历 +08:00 仅终点；compensation 无 reset 不出 Tab", fixture: "tests/quota-client.test.cjs:1072 形状" },
  { id: "volcano", runtimeKind: "plan", ids: ["recent5h", "recent7d", "recent30d"], confirmed: [],
    note: "ResetTime 格式未验证", fixture: "tests/quota-client.test.cjs:1097 形状" },
  { id: "scnet", runtimeKind: "ledger", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "本地估算非官方账单 → 本地 Tab，不当官方周期", fixture: "tests/quota-client.test.cjs:1199 形状" },
  { id: "opencode", runtimeKind: "plan", ids: ["fiveHour", "weekly", "recent30d", "recent5h", "recent7d", "subscription"], confirmed: ["fiveHour", "weekly", "subscription"],
    note: "console meters startsAt 起止俱备 + accessPeriod 订阅周期（v1.2）；月无 startsAt 回退；public percent=0 占位不造窗", fixture: "tests/opencode-quota.test.cjs:178 形状" },
  { id: "r4", runtimeKind: "plan（钱包兜底 balance）", ids: ["localSince", "fiveHour", "daily", "weekly", "monthly"], confirmed: ["fiveHour", "daily", "weekly", "monthly"],
    note: "limit_windows duration_seconds 协议给出 → confirmed；plan expires:true → localSince；quotaSummary（keyLifetime）不产 Tab", fixture: "tests/quota-r4.test.cjs:83 形状" },
  { id: "ollama", runtimeKind: "plan（purchased 兜底 balance）", ids: ["recent5h", "recent7d", "recent30d", "localSince", "today", "thisMonth", "all"], confirmed: [],
    note: "session→fiveHour 映射自认近似", fixture: "tests/quota-ollama.test.cjs:58 形状" },
  { id: "magpie", runtimeKind: "plan（余额兜底 balance）", ids: ["recent5h", "recent7d", "recent30d", "localSince", "today", "thisMonth", "all"], confirmed: [],
    note: "magpie 窗口名（5 hours/7 days/30 days）只用于归类，无协议窗长 → 本地近似；余额卡纯本地 Tab", fixture: "tests/quota-magpie.test.cjs:57 形状" },
  { id: "stepfun", runtimeKind: "plan", ids: ["recent30d"], confirmed: [],
    note: "validEnd（到期）与 resets_at_ms（重置）互斥，缺失不拿到期冒充", fixture: "tests/quota-stepfun.test.cjs:76 形状" },
  { id: "custom", runtimeKind: "balance（运行时按 mode: plan/balance）", ids: ["recent5h", "recent24h", "recent7d", "recent30d", "today", "thisMonth", "all"], confirmed: [],
    note: "sub2api 五 mode 按响应形态；*_reset_at 缺省 null 不推断", fixture: "tests/quota-client.test.cjs:1355 形状" },
];
function modelUsageCapabilities() { return MODEL_USAGE_CAPABILITIES.map((c) => Object.assign({}, c)); }

/* 主入口：input = { sourceId, adapterId, providerId, entry, now, statsUnavailableReason?, generation? }
 * entry 为 entryView 形状（windows/plan/balance/quotaSummary/subscription/ledger/tools/models/kind/status）。 */
function buildModelUsagePeriods(input) {
  const asOf = typeof (input && input.now) === "number" && isFinite(input.now) ? input.now : Date.now();
  const adapterId = String((input && input.adapterId) || "").split(":")[0];
  const entry = input && typeof input.entry === "object" ? input.entry : null;
  const generation = input && typeof input.generation === "string" && input.generation ? input.generation : "g0";
  const mu = { v: 1, asOfMs: asOf, generation: generation, statsAvailable: false, statsUnavailableReason: null,
    defaultId: null, periods: [] };
  const reason = muUnavailableReason(input, adapterId, entry);
  if (reason) { mu.statsUnavailableReason = reason; return mu; }
  mu.statsAvailable = true;
  try {
    const periods = muPeriodsOf(adapterId, entry, asOf);
    periods.sort((a, b) => (MU_TAB_ORDER[a.id] || 400) - (MU_TAB_ORDER[b.id] || 400));   // 稳定排序：同秩保持短→长插入序
    mu.periods = periods;
    mu.defaultId = muDefaultOf(periods);
  } catch (e) { mu.periods = []; mu.defaultId = null; }   // 引擎永不拖垮额度帧
  return mu;
}
function muPeriodsOf(adapterId, entry, asOf) {
  const periods = [];
  const windows = entry.windows && typeof entry.windows === "object" && !Array.isArray(entry.windows) ? entry.windows : null;
  const rows = [];
  if (windows) for (const key of MU_ROW_KEYS) {
    const w = windows[key];
    if (w && typeof w === "object" && !Array.isArray(w)) rows.push([key, w]);
  }
  /* G：entry.tools（MCP 工具窗）永不生成 Tab——只消费 MU_ROW_KEYS，天然忽略。
   * scnet 的 monthly 是本地账本估算（非官方周期），不当官方窗：走纯本地 Tab。 */
  if (rows.length && adapterId !== "scnet") {
    for (const [key, w] of rows) periods.push(muRowPeriod(adapterId, key, w, asOf));
    const sub = muSubscriptionPeriod(entry, asOf);
    if (sub) periods.push(sub);
  } else {
    const dayStart = muLocalDayStartMs(asOf), monthStart = muLocalMonthStartMs(asOf);
    const day = new Date(asOf);
    const nextDayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 0, 0, 0, 0).getTime();
    const nextMonthStart = new Date(day.getFullYear(), day.getMonth() + 1, 1, 0, 0, 0, 0).getTime();
    periods.push(muLocalTab("today", dayStart, nextDayStart, asOf));
    periods.push(muLocalTab("thisMonth", monthStart, nextMonthStart, asOf));
    periods.push(muLocalTab("all", null, asOf, asOf));
  }
  return periods;
}
