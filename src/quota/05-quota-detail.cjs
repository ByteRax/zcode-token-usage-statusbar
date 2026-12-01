/* ===========================================================================
 * 套餐额度消耗明细（specs/quota-usage-details.md）
 * 「工具调用」「ZCode MCP」两格详情的数据面：当前额度摘要、官方 MCP 日额度、服务端历史
 * 与 MCP 额度观测快照。本分片只有纯函数与一个控制器工厂；装配在
 * createQuotaClient 内（refresh / view / detailRequest 三个入口），不新建常驻轮询。
 *   - 三个账本互相独立：工具额度 = quota/limit 的 TIME_LIMIT(unit 5, number 1)；ZCode MCP =
 *     zcode.z.ai /api/v1/mcp/usage 的 total_usage；本机记录 = zusage.py tool-usage 子命令。
 *     数字不相加，本机记录不标「已扣额度」。
 *   - 缺失 / 失败 / 无权限一律 null + status，不是 0；percentage 是已用占比。
 *   - 凭据只在内存：MCP 日额度用宿主 buildOfficialMcpAuthHeaders 同构的两个令牌
 *     （zcodejwttoken 与 oauth:<fam>:access_token），都经既有解密入口取得，不新增解密链；
 *     回渲染端、日志、快照文件都不含令牌、请求头与原始响应。
 *   - 账号代际（epoch）：套餐源身份或凭据指纹变化即递增，在途结果带旧代际一律丢弃。
 * =========================================================================== */
const QD_MCP_USAGE_URL = "https://zcode.z.ai/api/v1/mcp/usage";
const QD_MCP_TTL_MS = 5 * 60 * 1000;
const QD_HIST_TTL_MS = 10 * 60 * 1000;
const QD_SNAPSHOT_VV = 1;   // 快照行校验版本：读侧只认已知版本的行
const QD_PARSE_RETRY_MS = 30 * 60 * 1000;
const QD_SNAPSHOT_FILE = "quota-mcp-snapshots.json";
const QD_SNAPSHOT_MAX = 2000;
const QD_SNAPSHOT_OBS_MAX = 48;   // 每周期行保留的日内观测点上限（今日累计曲线用）
const QD_EXPORT_MAX_ROWS = 5000;
const QD_PLAN_IDS = ["bigmodel", "zai", "bigmodel-team", "zai-team"];
const QD_PLAN_ORIGIN = { bigmodel: "https://bigmodel.cn", zai: "https://api.z.ai" };
const QD_RANGES = { today: { days: 1, granularity: "hour" }, "7d": { days: 7, granularity: "day" }, "30d": { days: 30, granularity: "day" } };
/* 服务端工具类别展示名：原始 code 原样保留，不在名单里的用服务端 toolName */
const QD_TOOL_LABELS = { "search-prime": ["联网搜索", "Web search"], "web-reader": ["网页读取", "Web reader"], zread: ["开源仓库", "Repo reader"] };
function qdNum(v) { return typeof v === "number" && Number.isFinite(v) ? v : null; }
function qdIsPlanState(st) { return !!(st && st.ctx && QD_PLAN_IDS.indexOf(String(st && st.id).split(":")[0]) >= 0); }
function qdFamilyOf(st) {
  const id = String((st && st.id) || "").split(":")[0];
  if (id === "bigmodel" || id === "bigmodel-team") return "bigmodel";
  if (id === "zai" || id === "zai-team") return "zai";
  return "";
}
function qdIsTeam(st) { return /-team$/.test(String((st && st.id) || "").split(":")[0]) || !!(st && st.ctx && st.ctx.team); }
function qdPad2(n) { return (n < 10 ? "0" : "") + n; }
function qdDayKey(d) { return d.getFullYear() + "-" + qdPad2(d.getMonth() + 1) + "-" + qdPad2(d.getDate()); }

/* 当前额度摘要：只认同一条目内的已确认不变量，不凭字段名把 usage 当总量。
 * usage 作总量须 currentValue + remaining === usage；remaining 缺失但 currentValue 为 0 时，
 * 「未用则剩余即总量」同样成立，按 total − 0 补 remaining（有意启发式，tests/quota-detail.test.cjs 有锁定）；
 * 其它情况总量与补数一律 null，只保留原始 used / remaining。 */
function qdToolSummary(limit) {
  if (!limit || typeof limit !== "object") return null;
  const used = qdNum(limit.currentValue), rawTotal = qdNum(limit.usage), rawRemaining = qdNum(limit.remaining);
  let total = null, remaining = rawRemaining;
  if (rawTotal != null && rawTotal >= 0) {
    const consistent = used != null &&
      ((rawRemaining != null && used + rawRemaining === rawTotal) || (rawRemaining == null && used === 0));
    if (consistent) total = rawTotal;
  }
  if (total != null && remaining == null && used != null) remaining = total - used;
  let usedPct = qdNum(limit.percentage);
  if (usedPct != null && (usedPct < 0 || usedPct > 100) && !(used != null && total > 0 && used > total)) usedPct = null;
  if (usedPct == null && used != null && total != null && total > 0) usedPct = (used / total) * 100;
  const over = !!(used != null && total != null && total > 0 && used > total);
  const ra = resetOf(limit.nextResetTime);
  return { used, limit: total, remaining, usedPct, resetAtMs: typeof ra === "number" ? ra : null,
    details: Array.isArray(limit.details) ? limit.details : usageDetailsOf(limit),   // 归一化条目带 details；原始条目才现算
    over, unit: "calls", period: "month" };
}
/* 从 quota/limit 的 limits 里精确取工具月额度条目（TIME_LIMIT 且 unit 5 / number 1）。
 * 其它 TIME_LIMIT（未知 unit/number）不顶替；多条时取首条并标 ambiguous。 */
function qdSelectToolLimit(limits) {
  const all = (Array.isArray(limits) ? limits : []).filter((l) => l && typeof l === "object" && String(l.type || "").toUpperCase() === "TIME_LIMIT");
  const hits = all.filter((l) => l.unit === 5 && l.number === 1);
  if (!hits.length) return { limit: null, ambiguous: false, others: all.length };
  return { limit: hits[0], ambiguous: hits.length > 1, others: all.length - hits.length };
}

/* 官方 MCP 日额度信封：code 0/200（或缺省）且 data.total_usage 三个数有限才算成功。 */
function normalizeMcpUsageBody(body) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  const code = body.code;
  if (code !== undefined && code !== 0 && code !== 200) {
    if (code === 401 || code === 403) throw qErr("auth_failed", "business " + code);
    throw qErr("network_error", "business " + qdNum(code));
  }
  if (body.success === false) throw qErr("network_error", "business error");
  const d = body.data;
  if (!d || typeof d !== "object" || !d.total_usage) throw qErr("parse_error", "missing total_usage");
  const t = d.total_usage;
  const used = qdNum(t.used), limit = qdNum(t.limit), remaining = qdNum(t.remaining);
  if (used == null || limit == null || remaining == null) throw qErr("parse_error", "invalid total_usage");
  const serverTime = qdNum(d.server_time);
  const refresh = qdNum(d.next_refresh_at);
  return {
    used, limit, remaining,
    /* 与宿主 buildMcpQuotaAggregateLimit 同式：used% = 100 − remaining/limit×100 */
    usedPct: limit > 0 ? Math.max(0, Math.min(100, 100 - (Math.min(Math.max(0, remaining), limit) / limit) * 100)) : null,
    resetAtMs: refresh != null && refresh > 0 ? (refresh < 1e12 ? refresh * 1000 : refresh) : null,
    serverTimeMs: serverTime != null && serverTime > 0 ? (serverTime < 1e12 ? serverTime * 1000 : serverTime) : null,
    level: typeof d.level === "string" && d.level.trim() ? d.level.trim().slice(0, 32) : null,
    noQuota: limit <= 0,
    inconsistent: !(Math.abs(used + remaining - limit) < 0.000001),
    unit: "calls", period: "day",
  };
}

/* 服务端历史信封（credit-usage/usage-detail?usageType=MCP）：只取 mcpUsage；序列里的
 * null / 非数 / 长度不齐一律保留为 null（缺失），绝不补 0。 */
function normalizeCreditUsageDetail(body) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  if (body.success === false) {
    if (isNoPlanMessage(String(body.msg || ""))) return { noPlan: true };
    throw qErr("network_error", "business error: " + String(body.msg || "").slice(0, 80));
  }
  const code = body.code;
  if (code !== undefined && code !== 0 && code !== 200) {
    if (code === 401 || code === 403) throw qErr("auth_failed", "business " + code);
    throw qErr("network_error", "business " + qdNum(code));
  }
  const d = body.data;
  const mu = d && typeof d === "object" ? d.mcpUsage : null;
  if (!mu || typeof mu !== "object" || !Array.isArray(mu.xTime)) throw qErr("parse_error", "missing mcpUsage");
  const rows = [];
  for (const r of (Array.isArray(mu.mcpDataList) ? mu.mcpDataList : [])) {
    if (!r || typeof r !== "object") continue;
    const toolCode = typeof r.toolCode === "string" && r.toolCode ? r.toolCode.slice(0, 64) : "";
    const toolName = typeof r.toolName === "string" ? r.toolName.slice(0, 64) : "";
    if (!toolCode && !toolName) continue;
    rows.push({
      toolCode, toolName,
      usageCount: Array.isArray(r.usageCount) ? r.usageCount.map(qdNum) : null,
      totalUsageCount: qdNum(r.totalUsageCount),
    });
  }
  return { xTime: mu.xTime.map((x) => (typeof x === "string" ? x.slice(0, 32) : "")).slice(0, 400), rows };
}
/* 轴标签 → 本地时刻毫秒：日粒度 "YYYY-MM-DD" 取本地零点，小时粒度 "HH:00:00" 配 endKey。 */
function qdAxisMs(labels, win) {
  return labels.map((label) => {
    if (!win || !label) return null;
    if (win.granularity === "hour") {
      const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(label);
      if (!m) return null;
      const p = win.endKey.split("-").map(Number);
      return new Date(p[0], p[1] - 1, p[2], +m[1], +m[2], +m[3], 0).getTime();
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0).getTime() : null;
  });
}

/* 账号标识：JWT 里的用户声明（sub / id / user_id …）→ 截断哈希。取不到返回空串（不落持久历史）。
 * 只在内存里算，不写令牌、不写令牌哈希。 */
function qdJwtClaims(token) {
  const part = String(token || "").split(".")[1];
  if (!part || part.length > 8192) return null;
  try {
    const b = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const o = JSON.parse(b);
    return o && typeof o === "object" ? o : null;
  } catch (e) { return null; }
}
function qdAccountKeyOf(fam, cred) {
  const claims = qdJwtClaims(cred && cred.token);
  let id = "";
  for (const k of ["zcode_user_id", "zcodeUserId", "user_id", "userId", "customer_id", "customerId", "sub", "uid", "id"]) {
    const v = claims ? claims[k] : undefined;
    if ((typeof v === "string" && v) || typeof v === "number") { id = String(v); break; }
  }
  if (!fam || !id) return "";
  const team = cred && cred.team ? "|" + cred.team.org + "|" + cred.team.project : "";
  return "acct:" + sha16(fam + team + "|" + id);
}

/* 控制器：deps = { j, states, now, quotaOn, prefs(), primaryId(), fetchTimeoutMs } */
function createQuotaDetailController(deps) {
  const j = deps.j, states = deps.states, now = deps.now;
  const mcp = { status: "idle", reason: "", value: null, fetchedAt: 0, nextAt: 0, backoffIdx: 0, inFlight: null,
    fingerprint: "", scopeStamp: "", observed: 0 };
  const hist = new Map();
  const inflight = new Set();   // 在途请求的 AbortController：dispose 时统一中止
  let scopeStamp = "", epoch = 1, accountKey = "";
  let snap = { path: "", loaded: false, data: { v: 1, days: {} } };

  function prefs() {
    try { return deps.prefs() || {}; } catch (e) { return {}; }
  }
  function quotaOn() { try { return !!deps.quotaOn(); } catch (e) { return false; } }
  /* 详情所依附的套餐源：chip 主源是套餐源就用它；否则取首个成功的 BigModel / Z.ai 套餐源 */
  function planState() {
    const prim = (() => { try { return deps.primaryId(); } catch (e) { return ""; } })();
    const ps = prim ? states.get(prim) : null;
    if (qdIsPlanState(ps)) return ps;
    let first = null;
    for (const id of QD_PLAN_IDS) {
      for (const st of states.values()) {
        if (String(st.id).split(":")[0] !== id || !qdIsPlanState(st)) continue;
        if (!first) first = st;
        if (st.status === "ok" && st.cred) return st;
      }
    }
    return first && first.cred ? first : null;
  }
  /* 账号身份戳：凭据文件 mtime+size（读不到就退回内容哈希；再不行用源状态里的凭据指纹）。
     身份戳一变即代际递增、清缓存，并直接重解析一次凭据得到新的账号标识——不等下一拍调度。 */
  function credStamp() {
    try { const st = fs.statSync(j.credsPath); if (st) return st.mtimeMs + ":" + st.size; } catch (e) { }
    try { return "c:" + sha16(JSON.stringify(j.readFile(j.credsPath) || null)); } catch (e) { return ""; }
  }
  function resetAccountState() {
    /* 账号 / 凭据切换：旧账号的值立刻退出当前视图 */
    mcp.value = null; mcp.fetchedAt = 0; mcp.nextAt = 0; mcp.backoffIdx = 0; mcp.inFlight = null;
    mcp.status = "idle"; mcp.reason = ""; mcp.fingerprint = ""; mcp.scopeStamp = "";
  }
  function reScope() {
    const st = planState();
    if (!st) {
      if (scopeStamp) { scopeStamp = ""; epoch += 1; accountKey = ""; hist.clear(); resetAccountState(); }
      return epoch;
    }
    const cs = credStamp();
    const stamp = st.id + "|" + (cs || ((st.cred && st.cred.fingerprint) || ""));
    if (stamp !== scopeStamp) {
      scopeStamp = stamp;
      epoch += 1;
      let cred = st.cred || null;
      if (cs && st.ctx) {
        try {
          const a = ADAPTER_BY_ID.get(String(st.id).split(":")[0]);
          const c = a && typeof a.resolveCred === "function" ? a.resolveCred(j, st.ctx) : null;
          if (c && c.token) cred = c;
        } catch (e) { }
      }
      accountKey = qdAccountKeyOf(qdFamilyOf(st), cred);
      hist.clear();
      resetAccountState();
    }
    return epoch;
  }
  /* 缓存时长设置（§8）：5 / 10 / 30 分钟按比例缩放两处 TTL（10 = 现状）；只管新鲜度，退避 / retry-after / 冻结不经过这里 */
  function ttlScale() { const m = qdNum(prefs().cacheMinutes); return m === 5 ? 0.5 : m === 30 ? 3 : 1; }
  function mcpTtl() { return QD_MCP_TTL_MS * ttlScale(); }
  function histTtl() { return QD_HIST_TTL_MS * ttlScale(); }
  function staleAt(fetchedAt) { return !!(fetchedAt && now() - fetchedAt > Math.max(mcpTtl(), histTtl())); }

  /* ---- 官方 MCP 日额度 ---- */
  function mcpView() {
    const v = mcp.value;
    const stale = !!(v && mcp.fetchedAt && now() - mcp.fetchedAt > mcpTtl());
    const status = mcp.status === "ready"
      ? (v.noQuota ? "no_quota" : (stale ? "stale" : "ready"))
      : (mcp.status === "error" && v ? "stale" : mcp.status);
    return { status, reason: mcp.reason || null, fetchedAt: mcp.fetchedAt || null, stale,
      summary: v ? Object.assign({}, v, { stale }) : null, pending: !!mcp.inFlight };
  }
  function mcpCredOf(st) {
    if (!st || !st.cred) return { ok: false, reason: "not_configured" };
    const fam = qdFamilyOf(st), team = qdIsTeam(st);
    let raw;
    try { raw = j.readFile(j.credsPath); } catch (e) { raw = null; }
    const enc = raw && typeof raw === "object" ? raw.zcodejwttoken : null;
    const jwt = typeof enc === "string" && enc ? decryptValue(enc, deriveCipherKey(j.env)) : "";
    if (!jwt) return { ok: false, reason: "decrypt" };
    const jwtExp = jwtExpMs(jwt);
    if (jwtExp && jwtExp - now() < EXP_SOON_MS) return { ok: false, reason: "jwt_expiring" };
    if (!team && st.cred.source !== "host") return { ok: false, reason: "unsupported_auth" };   // API Key / env 模式没有 MaaS 登录令牌
    const planToken = String(st.cred.token || "").trim();
    if (!planToken) return { ok: false, reason: "not_configured" };
    const headers = { authorization: "Bearer " + jwt, "X-Bigmodel-Authorization": "Bearer " + planToken };
    if (team) {
      headers["Bigmodel-Target-Type"] = "TEAM";
      headers["Bigmodel-Organization"] = st.cred.team.org;
      headers["Bigmodel-Project"] = st.cred.team.project;
    } else {
      headers["Bigmodel-Target-Type"] = "PERSONAL";
    }
    return { ok: true, headers, fam, team, fingerprint: st.cred.fingerprint };
  }
  function settleMcpError(e, fp) {
    const code = (e && e.code) || "network_error";
    const t = now();
    mcp.fingerprint = fp;
    mcp.reason = code;
    if (code === "auth_failed" || code === "parse_error") {
      /* fail-closed：鉴权失败冻结到凭据指纹变化；结构不符 30 分钟后重试——两者都不留旧值 */
      mcp.status = code === "auth_failed" ? "auth_failed" : "error";
      mcp.value = null; mcp.fetchedAt = 0; mcp.backoffIdx = 0;
      mcp.nextAt = code === "auth_failed" ? Infinity : t + QD_PARSE_RETRY_MS;
      if (code === "parse_error") mcp.reason = "parse_error";
      return;
    }
    mcp.status = "error";
    mcp.nextAt = code === "rate_limited" ? t + (qdNum(e.retryAfterMs) || 60 * 1000) : t + BACKOFF_MS[Math.min(mcp.backoffIdx++, BACKOFF_MS.length - 1)];
  }
  /* mode：demand=弹框打开/刷新（TTL 内复用不发请求）；manual=chip 立即刷新顺带；settle=套餐源结算后（仅在开启快照记录时） */
  async function refreshMcpUsage(mode, force) {
    reScope();
    if (!quotaOn()) return Object.assign(mcpView(), { status: "disabled", reason: "quota_disabled" });
    const st = planState();
    if (!st) return Object.assign(mcpView(), { status: "unavailable", reason: "not_configured" });
    const t = now();
    if (mcp.inFlight) { await mcp.inFlight; return mcpView(); }
    if (mcp.status === "auth_failed" && mcp.fingerprint === (st.cred && st.cred.fingerprint)) return mcpView();
    /* 显式刷新只越过 TTL，不越过退避 / retry-after / 冻结 */
    if (t < mcp.nextAt) return mcpView();
    if (mode === "demand" && !force && mcp.value && mcp.fetchedAt && t - mcp.fetchedAt < mcpTtl() && mcp.scopeStamp === scopeStamp) return mcpView();
    const cred = mcpCredOf(st);
    if (!cred.ok) {
      mcp.status = "unavailable"; mcp.reason = cred.reason; mcp.value = null; mcp.fetchedAt = 0;
      mcp.nextAt = t + QD_MCP_TTL_MS; mcp.fingerprint = "";
      return mcpView();
    }
    const ep = epoch;
    const ctl = new AbortController();
    inflight.add(ctl);
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, deps.fetchTimeoutMs || FETCH_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    if (ctl.signal && typeof ctl.signal.addEventListener === "function") ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
    const fp = st.cred.fingerprint;
    const me = (async () => {
      try {
        const body = await j.http.getJson(QD_MCP_USAGE_URL, cred.headers, ctl);
        const value = normalizeMcpUsageBody(body);
        if (ep !== epoch) return;
        mcp.value = value; mcp.status = "ready"; mcp.reason = ""; mcp.fetchedAt = now();
        mcp.nextAt = 0; mcp.backoffIdx = 0; mcp.fingerprint = fp; mcp.scopeStamp = scopeStamp;
        mcp.observed += 1;
        if (prefs().snapshot) recordSnapshot(value, mcp.fetchedAt);
      } catch (e) {
        if (ep !== epoch) return;
        settleMcpError(e, fp);
      } finally { clearTimeout(kill); inflight.delete(ctl); if (mcp.inFlight === me) mcp.inFlight = null; }
    })();
    mcp.inFlight = me;
    await me;
    return mcpView();
  }

  /* ---- 服务端历史（工具调用） ---- */
  function rangeWindow(rangeKey, t) {
    const spec = QD_RANGES[rangeKey];
    if (!spec) return null;
    const end = new Date(t), start = new Date(t);
    start.setDate(start.getDate() - (spec.days - 1));
    const sp = [start.getFullYear(), start.getMonth(), start.getDate()];
    return { startKey: qdDayKey(start), endKey: qdDayKey(end), granularity: spec.granularity,
      fromMs: new Date(sp[0], sp[1], sp[2], 0, 0, 0, 0).getTime(),
      toMsExclusive: new Date(sp[0], sp[1], sp[2] + spec.days, 0, 0, 0, 0).getTime(), rangeKey };
  }
  /* 自定义范围（§4）：渲染端给的边界不可信，按本机自然日重新对齐；超过 30 天保留最近 30 天并标 clamped；
     恰好 1 天按小时。返回 null = 非法（缺失 / 非有限数 / fromMs >= toMs），调用方回 bad_range、不发请求。 */
  function qdCustomWindow(fromMs, toMs) {
    const f = qdNum(fromMs), e = qdNum(toMs);
    if (!(f > 0) || !(e > f)) return null;
    const fd = new Date(f), ed = new Date(e - 1);
    if (isNaN(fd.getTime()) || isNaN(ed.getTime())) return null;
    const y = ed.getFullYear(), m = ed.getMonth(), d = ed.getDate();
    const fy = fd.getFullYear(), fm = fd.getMonth(), fday = fd.getDate();
    const days = Math.round((Date.UTC(y, m, d) - Date.UTC(fy, fm, fday)) / 86400000) + 1;   // 用日历日数判跨度，夏令时日不多不少
    const start = days > 30 ? new Date(y, m, d + 1 - 30) : new Date(fy, fm, fday);
    return { startKey: qdDayKey(start), endKey: qdDayKey(ed), granularity: days === 1 ? "hour" : "day",
      fromMs: start.getTime(), toMsExclusive: new Date(y, m, d + 1).getTime(), rangeKey: "custom", clamped: days > 30 };
  }
  function histView(h, win) {
    const v = h.value;
    const stale = !!(v && h.fetchedAt && now() - h.fetchedAt > histTtl());
    return { status: h.status === "ok" ? (stale ? "stale" : (v && v.series.length ? "ready" : "empty")) : (h.status === "error" && v ? "stale" : h.status),
      reason: h.reason || null, fetchedAtMs: h.fetchedAt || null, stale,
      coverage: v ? { fromMs: win.fromMs, toMsExclusive: win.toMsExclusive, granularity: win.granularity, coverage: "complete", source: "server" } : null,
      granularity: win.granularity, xTime: v ? v.xTime : [], xStartMs: v ? v.xStartMs : [],
      series: v ? v.series : [], pending: !!h.inFlight };
  }
  async function fetchHistory(rangeKey, force, customWin) {
    reScope();
    if (!quotaOn()) return { status: "disabled", reason: "quota_disabled", series: [], xTime: [], xStartMs: [] };
    const st = planState();
    const win = rangeKey === "custom" ? customWin : rangeWindow(rangeKey, now());   // custom 的窗口只认调用方校验过的 qdCustomWindow 结果
    if (!st || !st.cred) return { status: "unavailable", reason: "not_configured", series: [], xTime: [], xStartMs: [] };   // 凭据尚未解析不当 internal
    if (!win) return { status: "unavailable", reason: "bad_range", series: [], xTime: [], xStartMs: [] };
    const key = scopeStamp + "|" + (rangeKey === "custom" ? "custom:" + win.startKey + ":" + win.endKey : rangeKey + "|" + win.endKey);
    let h = hist.get(key);
    if (!h) {
      h = { value: null, status: "idle", reason: "", fetchedAt: 0, nextAt: 0, backoffIdx: 0, inFlight: null, fingerprint: "" };
      hist.set(key, h);
      while (hist.size > 8) hist.delete(hist.keys().next().value);
    }
    const t = now();
    if (h.inFlight) { await h.inFlight; return histView(h, win); }
    if (h.status === "auth_failed" && h.fingerprint === st.cred.fingerprint) return histView(h, win);
    if (t < h.nextAt) return histView(h, win);
    if (!force && h.value && h.fetchedAt && t - h.fetchedAt < histTtl()) return histView(h, win);
    const fam = qdFamilyOf(st), team = qdIsTeam(st);
    const ep = epoch, fp = st.cred.fingerprint;
    const ctl = new AbortController();
    inflight.add(ctl);
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, deps.fetchTimeoutMs || FETCH_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    if (ctl.signal && typeof ctl.signal.addEventListener === "function") ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
    const me = (async () => {
      try {
        /* 环境变量只在仍是 quota/limit 端点时采纳，否则回落官方域 */
        const envUrl = fam === "bigmodel" ? String(j.env.ZCODE_BIGMODEL_USAGE_QUOTA_URL || "") : "";
        const base = /\/usage\/quota\/limit$/.test(envUrl) ? envUrl : QD_PLAN_ORIGIN[fam] + QUOTA_PATH;
        const url = base.replace(/\/usage\/quota\/limit$/, "/credit-usage/usage-detail") +
          "?type=" + (team ? "3" : "1") + "&startTime=" + encodeURIComponent(win.startKey + " 00:00:00") +
          "&endTime=" + encodeURIComponent(win.endKey + " 23:59:59") + "&usageType=MCP";
        let headers;
        if (team) {
          const pat = await ensureTeamPat(j, fam, st.cred.team, st.cred.token, ctl);
          if (ep !== epoch) return;
          headers = { authorization: pat, "Bigmodel-Organization": st.cred.team.org, "Bigmodel-Project": st.cred.team.project, "set-language": "zh" };
        } else {
          headers = { authorization: (fam === "zai" ? "Bearer " : "") + st.cred.token, "set-language": "zh" };
        }
        const body = await j.http.getJson(url, headers, ctl);
        const norm = normalizeCreditUsageDetail(body);
        if (ep !== epoch) return;
        if (norm.noPlan) { h.status = "no_plan"; h.reason = "no_plan"; h.value = null; h.nextAt = Infinity; return; }
        const n = norm.xTime.length;
        const map = new Map();
        for (const row of norm.rows) {
          const id = row.toolCode || row.toolName || "unknown";
          if (map.has(id)) throw qErr("parse_error", "duplicate toolCode");
          let s = map.get(id);
          if (!s) { s = { id, zh: (QD_TOOL_LABELS[id] || [row.toolName || id, row.toolName || id])[0], en: (QD_TOOL_LABELS[id] || [row.toolName || id, row.toolName || id])[1], unit: "calls", values: [], totalUsageCount: row.totalUsageCount }; map.set(id, s); }
          const src = row.usageCount || [];
          for (let i = 0; i < n; i++) s.values.push(i < src.length ? src[i] : null);
          if (!s.values.length && n) s.values = new Array(n).fill(null);
        }
        h.value = { xTime: norm.xTime, xStartMs: qdAxisMs(norm.xTime, win), series: Array.from(map.values()), unverified: team };
        h.status = "ok"; h.reason = ""; h.fetchedAt = now(); h.backoffIdx = 0; h.fingerprint = fp;
        h.nextAt = 0;
      } catch (e) {
        if (ep !== epoch) return;
        const code = (e && e.code) || "network_error";
        h.fingerprint = fp; h.reason = code;
        if (code === "auth_failed" || code === "no_plan") { h.status = code; h.value = null; h.nextAt = Infinity; h.backoffIdx = 0; return; }
        if (code === "parse_error") { h.status = "error"; h.value = null; h.nextAt = now() + QD_PARSE_RETRY_MS; return; }
        h.status = "error";
        h.nextAt = now() + (code === "rate_limited" ? (qdNum(e.retryAfterMs) || 60 * 1000) : BACKOFF_MS[Math.min(h.backoffIdx++, BACKOFF_MS.length - 1)]);
      } finally { clearTimeout(kill); inflight.delete(ctl); if (h.inFlight === me) h.inFlight = null; }
    })();
    h.inFlight = me;
    await me;
    return histView(h, win);
  }

  /* ---- MCP 额度观测快照（只写插件自己的文件） ---- */
  function snapshotPath() { try { return deps.runtimeDir ? path.join(String(deps.runtimeDir()), QD_SNAPSHOT_FILE) : ""; } catch (e) { return ""; } }
  function loadSnapshots() {
    const p = snapshotPath();
    if (!p) return null;
    if (!snap.loaded || snap.path !== p) {
      let data = { v: 1, days: {} };
      try {
        const raw = JSON.parse(fs.readFileSync(p, "utf8"));
        if (raw && raw.v === 1 && raw.days && typeof raw.days === "object" && !Array.isArray(raw.days)) data = { v: 1, days: raw.days };
      } catch (e) { }
      snap = { path: p, loaded: true, data };
      pruneSnapshots(prefs().retentionDays);
    }
    return snap.data;
  }
  function pruneSnapshots(retentionDays) {
    const days = Math.min(365, Math.max(7, qdNum(retentionDays) || 90));
    const cutoff = now() - days * 24 * 3600 * 1000;
    const keys = Object.keys(snap.data.days);
    for (const k of keys) {
      const row = snap.data.days[k];
      if (!row || typeof row !== "object" || !(qdNum(row.fetchedAtMs) > cutoff)) delete snap.data.days[k];
    }
    const keep = Object.keys(snap.data.days).sort((a, b) => (snap.data.days[a].fetchedAtMs || 0) - (snap.data.days[b].fetchedAtMs || 0));
    while (keep.length > QD_SNAPSHOT_MAX) delete snap.data.days[keep.shift()];
    return keys.length !== Object.keys(snap.data.days).length;
  }
  function saveSnapshots() {
    if (!snap.path) return false;
    let tmp = "";
    try {
      pruneSnapshots(prefs().retentionDays);
      tmp = snap.path + ".tmp." + process.pid + "." + now();
      fs.writeFileSync(tmp, JSON.stringify(snap.data), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, snap.path);
      return true;
    } catch (e) {
      /* 临时文件已经写出但没换上名（Windows 上目标被杀软 / 索引瞬时占用时 renameSync 报 EBUSY / EPERM）：
       * 删掉它，否则每次刷新都在运行目录残留一个 .tmp.<pid>.<ms>；没写出来时 unlink 报 ENOENT，同样吞掉。 */
      if (tmp) { try { fs.unlinkSync(tmp); } catch (e2) { } }
      return false;
    }
  }
  /* 日格每周期只留最后成功观测；同周期 used 下降或 limit 变化标 anomaly（不取最大、不算负增量）。
     行内另记日内观测点 obs（[fetchedAtMs, used]，升序）：满了删第二个点——留住所内起点与最近一段，形状不失真。 */
  function recordSnapshot(value, fetchedAt) {
    if (!accountKey || !value || value.noQuota) return false;
    loadSnapshots();
    if (!snap.path) return false;
    const periodKey = value.resetAtMs ? String(value.resetAtMs) : "day:" + qdDayKey(new Date(fetchedAt));
    const key = accountKey + "|" + periodKey;
    const prev = snap.data.days[key];
    const row = { used: value.used, limit: value.limit, remaining: value.remaining, resetAtMs: value.resetAtMs || null,
      serverTimeMs: value.serverTimeMs || null, fetchedAtMs: fetchedAt, level: value.level,
      samples: prev ? Math.min(9999, (qdNum(prev.samples) || 0) + 1) : 1, anomaly: false, vv: QD_SNAPSHOT_VV,
      obs: Array.isArray(prev && prev.obs) ? prev.obs.filter((p) => Array.isArray(p) && qdNum(p[0]) != null && qdNum(p[1]) != null).slice(-QD_SNAPSHOT_OBS_MAX) : [] };
    if (qdNum(value.used) != null) {
      row.obs.push([fetchedAt, value.used]);
      if (row.obs.length > QD_SNAPSHOT_OBS_MAX) row.obs.splice(1, 1);
    }
    if (prev && qdNum(prev.used) != null && (value.used < prev.used || value.limit !== prev.limit)) row.anomaly = true;
    snap.data.days[key] = row;
    return saveSnapshots();
  }
  /* 线上 periodKey 一律折算成本地日历日（渲染端 dayKeyOf 只认 "YYYY-MM-DD"）：落盘键是周期终点 resetAtMs，
     官方 MCP 日额度的终点在次日零点，所以取终点前 1ms 所在日——今天用的额度记在今天，不记在重置日。 */
  function qdPeriodDayKey(pk, row, fetchedAt) {
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(pk)) return pk;
    const resetAt = qdNum(row.resetAtMs);
    if (resetAt > 0) return qdDayKey(new Date(resetAt - 1));
    const m = /^day:(\d{4}-\d{1,2}-\d{1,2})$/.exec(pk);
    return m ? m[1] : qdDayKey(new Date(fetchedAt || now()));
  }
  function snapshotsList(fromMs, toMs) {
    const data = loadSnapshots();
    if (!data) return [];
    const days = [];
    for (const key of Object.keys(data.days)) {
      const r = data.days[key];
      if (!r || typeof r !== "object" || key.indexOf(accountKey + "|") !== 0) continue;   // 账号隔离：只列当前账号
      if (r.vv !== QD_SNAPSHOT_VV) continue;                                              // 校验版本不符（未来格式）的行不展示，不当成 0
      const f = qdNum(r.fetchedAtMs) || 0;
      if ((fromMs && f < fromMs) || (toMs && f >= toMs)) continue;
      days.push({ periodKey: qdPeriodDayKey(key.slice(accountKey.length + 1), r, f), used: qdNum(r.used), limit: qdNum(r.limit), remaining: qdNum(r.remaining),
        resetAtMs: qdNum(r.resetAtMs), serverTimeMs: qdNum(r.serverTimeMs), fetchedAtMs: f, level: typeof r.level === "string" ? r.level : null,
        samples: qdNum(r.samples) || 1, anomaly: !!r.anomaly, vv: QD_SNAPSHOT_VV,
        obs: (Array.isArray(r.obs) ? r.obs : []).filter((p) => Array.isArray(p) && qdNum(p[0]) != null && qdNum(p[1]) != null).map((p) => ({ t: p[0], used: p[1] })) });
    }
    days.sort((a, b) => a.fetchedAtMs - b.fetchedAtMs);
    return days;
  }

  /* ---- 入口 ---- */
  function toolDetailView() {
    if (!quotaOn()) return { status: "disabled", reason: "quota_disabled", summary: null };
    reScope();
    const st = planState();
    if (!st) return { status: "unavailable", reason: "not_configured", summary: null };
    const base = { fetchedAt: st.fetchedAt || null, level: st.value && typeof st.value.level === "string" ? st.value.level : null,
      plan: st.value && st.value.plan ? { productName: st.value.plan.productName || null, version: st.value.plan.version || null } : null,
      unverified: qdIsTeam(st) };
    if (st.status !== "ok" || !st.value) return Object.assign(base, { status: st.status === "no_plan" || st.status === "auth_failed" ? st.status : (st.status === "not_configured" ? "not_configured" : (st.value ? "stale" : "unavailable")), reason: st.reason || null, summary: null });
    const sel = qdSelectToolLimit(st.value.toolLimits);
    const summary = qdToolSummary(sel.limit);
    return Object.assign(base, { status: summary ? (staleAt(st.fetchedAt) ? "stale" : "ready") : "unavailable",
      reason: summary ? null : "no_tool_limit", ambiguous: sel.ambiguous, others: sel.others, summary });
  }

  async function detailRequest(req, io) {
    try { deps.tick(); } catch (e) { }   // 常规一拍（非强制）：套餐源尚未解析凭据时先就绪，仍受 TTL / 退避约束
    const action = String((req && req.action) || "").slice("quota-detail-".length);
    const ep = reScope();
    const p = prefs();
    const caps = { v: 1, tool: p.tool !== false, mcp: p.mcp !== false, local: p.local !== false, compare: p.compare !== false,
      snapshot: p.snapshot === true, retentionDays: qdNum(p.retentionDays) || 90, cacheMinutes: qdNum(p.cacheMinutes) || 10, quotaEnabled: quotaOn(),
      locate: false, locateReason: "no_verified_navigation" };
    try {
      if (action === "caps") return { ok: true, v: 1, epoch: ep, caps, prefs: Object.assign({}, p) };
      if (action === "summary") {
        const kind = req.kind === "mcp" ? "mcp" : req.kind === "tool" ? "tool" : null;
        if (!kind) return { ok: false, status: "bad_request", reason: "bad_kind", epoch: ep };
        if (kind === "tool") {
          if (p.tool === false) return { ok: true, epoch: ep, kind, status: "disabled", reason: "entry_disabled", summary: null };
          const v = toolDetailView(); return { ok: true, epoch: ep, kind, status: v.status, reason: v.reason || null, summary: v.summary, meta: { fetchedAt: v.fetchedAt, level: v.level, plan: v.plan, unverified: v.unverified, ambiguous: !!v.ambiguous } }; }
        if (p.mcp === false) return { ok: true, epoch: ep, kind, status: "disabled", reason: "entry_disabled", summary: null };
        const v = await refreshMcpUsage("demand", req.force === true);
        return { ok: true, epoch: ep, kind, status: v.status, reason: v.reason, summary: v.summary, fetchedAt: v.fetchedAt, stale: v.stale };
      }
      if (action === "mcp-usage") {
        if (p.mcp === false) return { ok: true, epoch: ep, mcpUsage: { status: "disabled", reason: "entry_disabled", summary: null, stale: false, fetchedAt: null, pending: false } };
        const v = await refreshMcpUsage("demand", req.force === true);
        return { ok: true, epoch: ep, mcpUsage: v };
      }
      if (action === "history") {
        let winArg = null;
        if (req.range === "custom") {
          winArg = qdCustomWindow(req.fromMs, req.toMs);
          if (!winArg) return { ok: false, status: "bad_request", reason: "bad_range", epoch: ep };
        } else if (!QD_RANGES[req.range]) return { ok: false, status: "bad_request", reason: "bad_range", epoch: ep };
        if (p.tool === false) return { ok: true, epoch: ep, status: "disabled", reason: "entry_disabled", series: [], xTime: [], xStartMs: [] };
        const v = await fetchHistory(req.range, req.force === true, winArg);
        return Object.assign({ ok: true, epoch: ep, range: req.range }, winArg ? { clamped: winArg.clamped } : null, v);
      }
      if (action === "snapshots") {
        const op = req.op === "clear" ? "clear" : req.op === "export" ? "export" : "list";
        const fromMs = qdNum(req.fromMs), toMs = qdNum(req.toMs);
        if (op === "list") {
          const days = snapshotsList(fromMs, toMs);
          return { ok: true, epoch: ep, days, recording: p.snapshot === true, retentionDays: caps.retentionDays,
            persistent: !!accountKey, scopeKnown: !!accountKey };
        }
        if (op === "export") {
          const days = snapshotsList(fromMs, toMs).slice(0, QD_EXPORT_MAX_ROWS);
          return { ok: true, epoch: ep, name: "zcode-mcp-quota-snapshots.json", text: JSON.stringify({ v: 1, unit: "calls", note: "Last observed value per period; cumulative snapshots, do not sum.", days }, null, 2) };
        }
        /* 清理只动插件自己的快照文件，且只清当前账号的条目 */
        loadSnapshots();
        let removed = 0;
        if (snap.path && accountKey) {
          for (const k of Object.keys(snap.data.days)) if (k.indexOf(accountKey + "|") === 0) { delete snap.data.days[k]; removed += 1; }
          saveSnapshots();
        }
        return { ok: true, epoch: ep, removed };
      }
      return { ok: false, status: "bad_request", reason: "unknown_action", epoch: ep };
    } catch (e) {
      const code = (e && e.code) === "bad_request" ? "bad_request" : "internal";
      return { ok: code === "bad_request", status: code === "bad_request" ? "bad_request" : "unavailable", reason: code, epoch: ep };
    }
  }

  return {
    detailRequest, refreshMcpUsage, fetchHistory,
    epochValue() { return reScope(); },   // 主桥给本机查询回包盖同一个账号代际（规格 §6）
    toolDetailView,
    mcpUsageView() { reScope(); return quotaOn() ? mcpView() : { status: "disabled", reason: "quota_disabled", summary: null }; },
    /* 套餐源成功结算后：仅在用户开启快照记录时顺带取一次日额度（沿用既有节奏，不新建轮询） */
    noteSettle(st) {
      if (!qdIsPlanState(st) || st.status !== "ok" || !prefs().snapshot || !quotaOn()) return;
      if (st !== planState()) return;   // 只认详情当前依附的那个套餐源
      try { const p = refreshMcpUsage("settle", false); if (p && typeof p.catch === "function") p.catch(() => { }); } catch (e) { }
    },
    credentialsChanged() {   // 凭据文件 / 配置变更：代际立即递增，在途结果按旧代际丢弃；缓存与冻结一并复位
      epoch += 1;
      resetAccountState();
      for (const h of hist.values()) { h.fingerprint = ""; h.nextAt = 0; }
      reScope();
    },
    dispose() {   // 热换 / 卸载：旧实例的在途结果按代际丢弃，在途请求立即中止，不等超时
      epoch += 1;
      for (const c of inflight) { try { c.abort(); } catch (e) { } }
      inflight.clear();
      mcp.inFlight = null; for (const h of hist.values()) h.inFlight = null;
    },
  };
}
