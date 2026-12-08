/* core/00-const.cjs —— 常量与限额。
 * 加载期零 I/O、零网络、零定时器；全部只读常量。 */
"use strict";

/* 网关协议版本（总纲 §4.2 的 "v":1） */
const MKT_PROTOCOL_VERSION = 1;

/* 出站主机白名单：四个候选源的端点主机，且仅此七个。
 * 其余主机一律拒绝（network + detail="host-not-allowed"），不发请求。
 * 无原型宿主：查表只认自有属性，"__proto__"/"constructor" 穿透不了。 */
const MKT_HOSTS = [
  "hq.sinajs.cn",
  "stock2.finance.sina.com.cn",
  "quotes.sina.cn",
  "qt.gtimg.cn",
  "web.ifzq.gtimg.cn",
  "ifzq.gtimg.cn",
  "np-listapi.eastmoney.com",
  "mcp.jin10.com",
];
const MKT_HOST_SET = Object.create(null);
for (const h of MKT_HOSTS) MKT_HOST_SET[h] = true;

/* 只认自有属性的查表（总纲 §4.1 冻结符号）：品种表/主机表/限额表都是普通对象，
 * 查表必须过 hasOwnProperty，否则 "constructor"、"toString"、"__proto__" 会被当成已知键。 */
function mktIsOwn(table, key) {
  return table && typeof table === "object" && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}

/* 金十 MCP 端点（协议未真实验证，待准入后校准） */
const MARKET_JIN10_URL = "https://mcp.jin10.com/mcp";

/* 限额（总纲 §6 表逐项） */
const MKT_LIMITS = {
  queryTotalMs: 10 * 1000,            // 单次查询总 deadline（含排队与解析）
  requestMs: 5 * 1000,                // 单请求超时 = min(5000, 剩余预算)
  idleMs: 5 * 1000,                   // 单跳空闲兜底
  maxHops: 2,                         // 重定向最多跳数
  urlMax: 512,
  maxBodyBytes: 2 * 1024 * 1024,      // 最大响应体；manifest 更严者从其值
  memoryBudgetBytes: 5 * 1024 * 1024, // L2 + last-good 合计（序列化字节记账）
  l2Max: { quote: 128, intraday: 32, ohlc: 32, calendar: 4, news: 4, newsPageItems: 200 },
  concurrency: { global: 4, perProvider: 2 },
  queueMax: 64,                       // 并发闸排队硬上限（ADR D22）：满即 unavailable+queue-full，不入队无限等
  candidatesMax: 3,
  batchMax: 32,
  subscriptionsMax: 64,
  watchlistMax: 50,
  highFreqMax: 12,
  overviewMax: 12,
  // probeLeaseMs：半开探针的租期。路由器在 gate 放行探针之后、回写结果之前退出（又不归还槽位）时，
  // 探针位会一直被占着；租期远大于单请求总 deadline，超期按「探针丢失」重新放行（不计失败、不升冷却）。
  breaker: { failureThreshold: 3, cooldownBaseMs: 60 * 1000, cooldownMaxMs: 30 * 60 * 1000, jitterFraction: 0.1, probeLeaseMs: 30 * 1000 },
  rateLimitDefaultMs: 60 * 1000,      // 429 缺 Retry-After 时的缺省冻结
  latencySamples: 256,                // P50/P95 环形样本容量
  freshness: { liveMs: 120 * 1000, delayedMs: 10 * 60 * 1000 },
  backoff: { stallThreshold: 3, factor: 2, maxIntervalMs: 15 * 60 * 1000 },
  sleepJumpMs: 60 * 1000,             // 时钟跳变超过该值按睡眠恢复合并排程
  futureSkewMs: 5 * 60 * 1000,        // 上游时间超前容忍
  intradayMaxAgeMs: 48 * 3600 * 1000, // 1h 分时窗内各点相对最新点的跨度上限
  intradaySeriesMaxAgeMs: 16 * 24 * 3600 * 1000, // 分时序列「已死」判定：最新一点距现在的上限（周末与长假休市不算死，照常返回）
  intradayDepthSpanMs: 16 * 24 * 3600 * 1000, // 分时深度窗（4h/1d：240–320 根 m5 ≈ 5–7 个 A 股交易日）的自然日跨度上限（含周末与长假）
  // 单点报价的离群守卫：16 个自然日，与分时/日K 序列守卫（intradaySeriesMaxAgeMs）同口径（ADR D30）——
  // 超长假（春节 8 天等）尾段上游返回的最近收盘报价是合法降级数据，旧 7 日口径会把整行丢弃呈错误态
  quoteMaxAgeMs: 16 * 24 * 3600 * 1000,
  requestIdMax: 64,
  newsCursorMax: 64,
};

/* TTL 默认值（总纲 §6；数据源准入条款更严时从其值；没有条款的源按默认值执行）。
 * 芯片 = refreshBaseSeconds（配置，30–120s，默认 30）；后台（background）TTL × 4。 */
const MKT_TTL = {
  chipMs: 30 * 1000,
  watchlistMs: 120 * 1000,
  intradayMs: 30 * 1000,
  calendarMs: 6 * 3600 * 1000,
  newsMs: 5 * 60 * 1000,
  newsSearchMs: 10 * 60 * 1000,
  ohlcMs: 10 * 60 * 1000,
  backgroundMultiplier: 4,
};

/* 本地日预算（发起即计；UTC+8 自然日 0 点换日；只是本地让位预算，不代表服务端余额）。
 * 金十：报价 50 / 分时 30 / 搜索 30；免费源每能力 3000；全局 5000。 */
const MKT_DAILY_BUDGET = {
  global: 5000,
  freePerCapability: 3000,
  jin10: { "quote.latest": 50, "chart.intraday": 30, "news.search": 30 },
};

/* 能力集合（契约分册 §1）：A 阶段可路由的 9 个（chart.ohlc 自 2026-12-05 起引擎可答——只有数据侧，视图暂不消费（原注的 MCP 消费方已移除））。 */
const MKT_CAPABILITIES_STAGE_A = [
  "instrument.search", "quote.latest", "quote.batch", "chart.intraday",
  "chart.sparkline", "calendar.economic", "news.feed", "news.search", "chart.ohlc",
];

/* MarketQuery 的 params 白名单（契约分册 §1）；未列字段一律拒绝（invalid_data）。 */
const MKT_QUERY_PARAMS = {
  "instrument.search": {
    // keyword 可省略（契约分册 §1）：省略或为空 = 不按关键字过滤，列出目录
    keyword: { type: "string", min: 0, max: 64 },
    market: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
  },
  "quote.latest": {},
  "quote.batch": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "chart.intraday": {
    range: { type: "enum", values: ["1h", "4h", "1d"] },
    points: { type: "int", min: 60, max: 480 },
  },
  "chart.sparkline": {
    range: { type: "enum", values: ["1h", "4h", "1d"] },
    buckets: { type: "int", min: 12, max: 120 },
  },
  "chart.ohlc": {
    limit: { type: "int", min: 1, max: 320 },   // 日线条数，缺省 120
  },
  "calendar.economic": {
    range: { type: "enum", values: ["today", "tomorrow", "week"] },
    minImportance: { type: "int", min: 1, max: 5 },
    keyword: { type: "string", min: 0, max: 32 },
  },
  "news.feed": {
    cursor: { type: "opaque", min: 0, max: 64 },
    limit: { type: "int", min: 1, max: 50 },
  },
  "news.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    range: { type: "enum", values: ["24h", "week"] },
    cursor: { type: "opaque", min: 0, max: 64 },
  },
};

/* 凭据档：金十是唯一用户档；免费源一律 "anon"（引擎分册 §2.4）。 */
const MKT_CREDENTIAL_PROFILES = { jin10: "jin10", sina: "anon", tencent: "anon", eastmoney: "anon" };
/* core/01-errors.cjs —— 16 个统一错误码与 mktErr、清洗（总纲 §7、契约分册 §7）。
 * 旧草案的 unsupported_host / unsafe_url / redirect_rejected / too_large / no_source /
 * all_failed / upstream 等 16+1 旧码全部归并：传输层策略拒绝归 network，细节以脱敏
 * detail 附带；错误消息不含凭据、原始请求头、URL 查询串与响应体原文。 */
"use strict";

const MKT_ERRORS = [
  "disabled", "no_owner", "unconfigured", "unsupported", "auth", "quota",
  "rate_limit", "timeout", "network", "http", "parse", "invalid_data",
  "stale", "budget", "cancelled", "unavailable",
];

class MarketError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MarketError";
    this.code = code;
  }
}

function mktErr(code, message, extra) {
  const safeCode = MKT_ERRORS.indexOf(code) >= 0 ? code : "unavailable";
  const e = new MarketError(message == null ? safeCode : String(message), safeCode);
  if (extra && typeof extra === "object") {
    for (const k of Object.keys(extra)) {
      if (k === "code" || k === "message") continue;
      try { e[k] = extra[k]; } catch (err) { /* 只读属性放弃 */ }
    }
  }
  return e;
}

/* 通用脱敏（core 层）：控制字符清理、Bearer/Authorization 头、查询串里的 token 类参数、
 * 长 hex 串（可能是凭据指纹）一律替换为 "sk-…"，长度截断。金十客户端与源另按
 * Token 原文精确替换（两层独立清洗，见 providers/05-jin10.cjs）。 */
function mktScrubText(text) {
  let s = String(text == null ? "" : text);
  s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ");
  s = s.replace(/(Bearer\s+)[^\s"',;\\]{4,}/gi, "$1sk-\u2026");
  s = s.replace(/(Basic\s+)[A-Za-z0-9+/=_-]{8,}/gi, "$1sk-\u2026");
  s = s.replace(/(authorization\s*[:=]\s*)(?:\S{1,10}\s+)?[^\s"',;\\]{4,}/gi, "$1sk-\u2026");
  s = s.replace(/([?&](?:token|apikey|api_key|access_token|key|secret|signature|sign)=)[^&\s"']+/gi, "$1sk-\u2026");
  s = s.replace(/\b[0-9a-fA-F]{32,}\b/g, "sk-\u2026");
  if (s.length > 200) s = s.slice(0, 200) + "\u2026";
  return s;
}

/* 错误出口统一过这里：code 收敛到 16 码，message/detail 脱敏，保留 retryAt。 */
function mktScrubErr(err) {
  const code = err && err.code != null && MKT_ERRORS.indexOf(err.code) >= 0 ? err.code : "unavailable";
  const out = mktErr(code, mktScrubText(err && err.message));
  if (err && err.detail != null) out.detail = mktScrubText(err.detail);
  if (err && err.retryAt != null) out.retryAt = err.retryAt;
  if (err && err.httpStatus != null) out.httpStatus = err.httpStatus;
  if (err && err.retryAfterMs != null) out.retryAfterMs = err.retryAfterMs;
  return out;
}
/* core/02-types.cjs —— 类型归一与查询校验（契约分册 §1/§3）。
 * 数值字段缺失、不可解析、非有限数一律 null，绝不伪造 0（M10 语义）；
 * 0 只在上游真实返回 0 且该字段 0 合法时出现。 */
"use strict";

/* 宽松数值：null / undefined / 空串与纯空白 / NaN / Infinity / 非数值串 → null */
function mktNum(v) {
  if (v == null) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mktRound(v, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(d));
}

/* Quote（契约 §3）：currency / quoteUnit 取自资产目录，不由 provider 填；
 * changePercent 是百分数（-0.17 = 跌 0.17%），数据层不写颜色。 */
function mktNormalizeQuote(q) {
  const o = q == null ? {} : q;
  return {
    instrumentId: o.instrumentId == null ? null : String(o.instrumentId),
    name: o.name == null ? null : String(o.name),
    price: mktNum(o.price),
    change: mktNum(o.change),
    changePercent: mktNum(o.changePercent),
    open: mktNum(o.open),
    high: mktNum(o.high),
    low: mktNum(o.low),
    previousClose: mktNum(o.previousClose),
    volume: mktNum(o.volume),
    currency: o.currency == null ? null : String(o.currency),
    quoteUnit: o.quoteUnit == null ? null : String(o.quoteUnit),
  };
}

/* IntradayPoint（A 阶段分时唯一类型）：{timestamp, price, volume}，没有 open/high/low/close。 */
function mktNormalizePoint(p) {
  const o = p == null ? {} : p;
  const ts = mktNum(o.timestamp);
  return {
    timestamp: ts == null ? null : Math.floor(ts),
    price: mktNum(o.price),
    volume: mktNum(o.volume),
  };
}

/* CalendarEvent（契约 §3）：importance 不用「【」启发式；status 由 actual/updatedAt 推导；
 * affect 只收方向码（bullish/bearish），上游原文文案由各源在适配层翻译。 */
function mktNormalizeEvent(e) {
  const o = e == null ? {} : e;
  const ts = mktNum(o.scheduledAt);
  const status = o.status == null ? null : String(o.status);
  const affect = o.affect == null ? null : String(o.affect);
  const valid = ["scheduled", "awaiting", "released", "revised"];
  return {
    id: o.id == null ? null : String(o.id),
    sourceId: o.sourceId == null ? null : String(o.sourceId),
    scheduledAt: ts == null ? null : Math.floor(ts),
    timezone: o.timezone == null ? null : String(o.timezone),
    title: o.title == null ? null : String(o.title),
    importance: mktNum(o.importance),
    actual: o.actual == null ? null : String(o.actual),
    forecast: o.forecast == null ? null : String(o.forecast),
    previous: o.previous == null ? null : String(o.previous),
    unit: o.unit == null ? null : String(o.unit),
    status: valid.indexOf(status) >= 0 ? status : null,
    affect: ["bullish", "bearish"].indexOf(affect) >= 0 ? affect : null,
    updatedAt: o.updatedAt == null ? null : String(o.updatedAt),
  };
}

/* NewsItem（契约 §3）：文本是不可信数据；真实时间未知不伪造。 */
function mktNormalizeNewsItem(n) {
  const o = n == null ? {} : n;
  const ts = mktNum(o.publishedAt);
  return {
    id: o.id == null ? null : String(o.id),
    providerId: o.providerId == null ? null : String(o.providerId),
    publishedAt: ts == null ? null : Math.floor(ts),
    title: o.title == null ? null : String(o.title),
    summary: o.summary == null ? null : String(o.summary),
    url: o.url == null ? null : String(o.url),
    importance: mktNum(o.importance),
    tags: Array.isArray(o.tags) ? o.tags.map(String) : null,
  };
}

/* freshness（契约分册 §8）：Δ = fetchedAt − providerTimestamp；
 * Δ≤120s → live，Δ>120s → delayed（Δ>10min 的成功结果仍是 delayed，由调用方补警告
 * "old-provider-time"）；providerTimestamp 缺失 → unknown，绝不用 fetchedAt 冒充。 */
function mktFreshnessOf(providerTimestamp, fetchedAt) {
  if (providerTimestamp == null || fetchedAt == null) return "unknown";
  const delta = fetchedAt - providerTimestamp;
  if (delta <= MKT_LIMITS.freshness.liveMs) return "live";
  return "delayed";
}

/* MarketResult 骨架（契约分册 §3）。A 阶段 marketStatus 恒 "unknown"（无交易时钟）。 */
function mktMakeResult(data, fields) {
  const o = fields == null ? {} : fields;
  const src = o.source == null ? {} : o.source;
  const timing = o.timing == null ? {} : o.timing;
  const quality = o.quality == null ? {} : o.quality;
  const error = o.error == null ? null : o.error;
  return {
    data: data === undefined ? null : data,
    source: {
      providerId: src.providerId == null ? null : String(src.providerId),
      fallbackFrom: Array.isArray(src.fallbackFrom) ? src.fallbackFrom.map(String) : [],
      fieldSources: src.fieldSources == null ? null : src.fieldSources,
    },
    timing: {
      fetchedAt: timing.fetchedAt == null ? null : timing.fetchedAt,
      providerTimestamp: timing.providerTimestamp == null ? null : timing.providerTimestamp,
      tradingDate: timing.tradingDate == null ? null : String(timing.tradingDate),
    },
    quality: {
      status: quality.status == null ? "unavailable" : String(quality.status),
      freshness: quality.freshness == null ? "unknown" : String(quality.freshness),
      marketStatus: "unknown",
      missingFields: Array.isArray(quality.missingFields) ? quality.missingFields.map(String) : [],
      warnings: Array.isArray(quality.warnings) ? quality.warnings.map(String) : [],
    },
    error: error == null ? null : {
      code: error.code == null ? "unavailable" : String(error.code),
      message: error.message == null ? "" : String(error.message),
      retryAt: error.retryAt == null ? null : error.retryAt,
    },
    generation: o.generation == null ? null : o.generation,
  };
}

/* MarketQuery 参数白名单校验：未列字段拒绝；required 缺失拒绝；类型/边界超限拒绝。
 * 返回 { ok:true, normalized } 或 { ok:false, reason }。instrumentIds 去重保序（保留首次出现
 * 顺序，ADR D20：批量输出按输入序逐项交付）；缓存/合并键用排序副本（facade cacheKeyOf/fkey）。 */
function mktValidateQueryParams(capability, params) {
  const spec = mktIsOwn(MKT_QUERY_PARAMS, capability);
  if (spec == null) return { ok: false, reason: "unknown-capability" };
  const p = params == null ? {} : params;
  if (typeof p !== "object" || Array.isArray(p)) return { ok: false, reason: "params-not-object" };
  const out = {};
  for (const key of Object.keys(p)) {
    if (!mktIsOwn(spec, key)) return { ok: false, reason: "field-not-allowed:" + mktScrubText(key).slice(0, 40) };
  }
  for (const key of Object.keys(spec)) {
    const rule = spec[key];
    const v = p[key];
    if (v == null || v === "") {
      if (rule.required) return { ok: false, reason: "missing:" + key };
      continue;
    }
    if (rule.type === "string" || rule.type === "opaque") {
      if (typeof v !== "string") return { ok: false, reason: "type:" + key };
      if (v.length < rule.min || v.length > rule.max) return { ok: false, reason: "range:" + key };
      if (rule.type === "opaque" && !/^[0-9A-Za-z ._,:+-]{1,64}$/.test(v)) {
        return { ok: false, reason: "charset:" + key };
      }
      out[key] = v;
    } else if (rule.type === "int") {
      const n = Number(v);
      if (!Number.isSafeInteger(n) || n < rule.min || n > rule.max) return { ok: false, reason: "range:" + key };
      out[key] = n;
    } else if (rule.type === "enum") {
      if (rule.values.indexOf(v) < 0) return { ok: false, reason: "enum:" + key };
      out[key] = v;
    } else if (rule.type === "ids") {
      if (!Array.isArray(v)) return { ok: false, reason: "type:" + key };
      if (v.length < rule.min || v.length > rule.max) return { ok: false, reason: "range:" + key };
      const ids = [];
      const seen = Object.create(null);
      for (const raw of v) {
        if (typeof raw !== "string" || raw.length === 0 || raw.length > 96) return { ok: false, reason: "type:" + key };
        if (!seen[raw]) { seen[raw] = true; ids.push(raw); }   // 去重保首现位：交付序=输入序（ADR D20）
      }
      out[key] = ids;
    }
  }
  return { ok: true, normalized: out };
}

/* requestId（契约分册 §1）：≤64，[0-9A-Za-z._-]。缺省生成一个。 */
function mktValidateRequestId(id) {
  if (id == null || id === "") return "req" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const s = String(id);
  return s.length <= MKT_LIMITS.requestIdMax && /^[0-9A-Za-z._-]{1,64}$/.test(s) ? s : null;
}
/* core/03-time.cjs —— 时间工具：引擎内部一律 epoch ms UTC；交易日按资产目录声明的
 * 市场时区（OTC 按 UTC 日切）；日预算换日锚点是 UTC+8 自然日 0 点。 */
"use strict";

/* 北京时间 0 点的毫秒数（日预算换日用；熔断不再依赖它——quota 暂停到明确恢复）。 */
function mktNextBjMidnight(now) {
  const ms = now == null ? Date.now() : now;
  return Math.floor((ms + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}

/* 北京时间 "YYYY-MM-DD HH:mm" / "YYYY-MM-DD" */
function mktBjStamp(ms) {
  return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}
function mktBjDay(ms) {
  return mktBjStamp(ms).slice(0, 10);
}

/* 北京时间日期串 + 时刻串 → epoch ms；"2026-12-04" / "2026/12/04" + "HH:mm[:ss]"。
 * 解析失败返回 null，绝不猜。 */
function mktParseBeijingTime(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

/* 腾讯 qt[30] 形如 YYYYMMDDHHMMSS → epoch ms（北京时间）。 */
function mktParseBeijingCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

let mktTzFormatters = null;   // 懒建 Intl.DateTimeFormat 缓存（加载期零副作用）
function mktTimezoneDate(epochMs, timezone) {
  if (epochMs == null) return null;
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  try {
    if (!mktTzFormatters) mktTzFormatters = Object.create(null);
    let fmt = mktTzFormatters[tz];
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
      mktTzFormatters[tz] = fmt;
    }
    return fmt.format(new Date(epochMs));   // en-CA → "YYYY-MM-DD"
  } catch (e) {
    /* 时区不存在或 ICU 缺席：OTC/UTC 语义回退 UTC 日切，绝不抛未捕获异常 */
    return new Date(epochMs).toISOString().slice(0, 10);
  }
}

/* tradingDate：按资产目录声明的市场时区日切；OTC（timezone=UTC）按 UTC。 */
function mktTradingDate(timezone, epochMs) {
  return mktTimezoneDate(epochMs, timezone);
}
/* core/04-instruments.cjs —— 资产目录（契约分册 §2，A 阶段登记表 37 项）。
 * 2026-12-05 扩充（联网实测后登记，原始样本见运行现场 probe-20261205.log / probe2-20261205.log）：新增恒生科技、
 * 国企指数、科创50、中证500、美铜连续；钯金补两家代码；黄金 / 白银 / 铂金 / 三只能源与 8 个货币对补腾讯为第二来源
 * （腾讯 hf_ 与 wh 两族）；A 股 6 只指数补新浪为第二来源（新浪 sh/sz 族）。美元指数、VIX、int_ 全球指数、
 * DAX / CAC / KOSPI / ASX / Bovespa 的候选代码要么取不到、要么字段含义无法核实，未登记。
 * ID 规则 assetType:market:symbol（期货连续合约追加 :continuous 段）。
 * providerSymbols 只列已核过字段序的符号；未核实的映射不得进表，也不得路由（fail-closed）。
 * 等价性：只有同一 instrumentId 的结果可互相回退；跨 ID 一律不可（即使 symbol 相同）——
 * index:SSE:000001 ≠ equity:SZSE:000001（后者不在 A 阶段目录），USD ≠ USDT，
 * future_continuous 与 spot 永不等价。金十列来自参考实现代码表，未经真实 tools/list
 * 校准，准入前一律按未确认处理。 */
"use strict";

/* 默认自选 6 个标 defaultWatch:true；WTI 为可添加候选标 candidate:true。 */
const MKT_INSTRUMENTS = [
  { id: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: { zh: "现货黄金", en: "Spot Gold" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XAU", tencent: "hf_XAU", jin10: "XAUUSD" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "commodity:spot:XAGUSD", symbol: "XAGUSD", name: { zh: "现货白银", en: "Spot Silver" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XAG", tencent: "hf_XAG", jin10: "XAGUSD" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "commodity:spot:XPTUSD", symbol: "XPTUSD", name: { zh: "现货铂金", en: "Spot Platinum" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XPT", tencent: "hf_XPT", jin10: "XPTUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "commodity:spot:XPDUSD", symbol: "XPDUSD", name: { zh: "现货钯金", en: "Spot Palladium" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XPD", tencent: "hf_XPD", jin10: "XPDUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "commodity:spot:COPPER", symbol: "COPPER", name: { zh: "现货铜", en: "Spot Copper" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: null, kind: "spot", providerSymbols: { sina: null, tencent: null, jin10: "COPPER" }, defaultWatch: false, candidate: false, unitUnverified: true },
  { id: "futures:NYMEX:CL:continuous", symbol: "CL", name: { zh: "WTI原油连续", en: "WTI Crude" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", providerSymbols: { sina: "hf_CL", tencent: "hf_CL", jin10: "USOIL" }, defaultWatch: false, candidate: true, unitUnverified: false },
  { id: "futures:ICE:BRN:continuous", symbol: "BRN", name: { zh: "布伦特原油连续", en: "Brent" }, exchange: "ICE", timezone: "Europe/London", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", providerSymbols: { sina: "hf_OIL", tencent: "hf_OIL", jin10: "UKOIL" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "futures:NYMEX:NG:continuous", symbol: "NG", name: { zh: "天然气连续", en: "Nat Gas" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/MMBtu", kind: "future_continuous", providerSymbols: { sina: "hf_NG", tencent: "hf_NG", jin10: "NGAS" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "futures:COMEX:HG:continuous", symbol: "HG", name: { zh: "美铜连续", en: "COMEX Copper" }, exchange: "COMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USc/lb", kind: "future_continuous", providerSymbols: { sina: "hf_HG", tencent: "hf_HG", jin10: null }, defaultWatch: false, candidate: true, unitUnverified: true },
  { id: "fx:EUR:USD", symbol: "EURUSD", name: { zh: "欧元/美元", en: "EUR/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_seurusd", tencent: "whEURUSD", jin10: "EURUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:JPY", symbol: "USDJPY", name: { zh: "美元/日元", en: "USD/JPY" }, exchange: "OTC", timezone: "UTC", currency: "JPY", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdjpy", tencent: "whUSDJPY", jin10: "USDJPY" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "fx:GBP:USD", symbol: "GBPUSD", name: { zh: "英镑/美元", en: "GBP/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_sgbpusd", tencent: "whGBPUSD", jin10: "GBPUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:CNH", symbol: "USDCNH", name: { zh: "美元/离岸人民币", en: "USD/CNH" }, exchange: "OTC", timezone: "UTC", currency: "CNH", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdcnh", tencent: null, jin10: "USDCNH" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "fx:USD:CHF", symbol: "USDCHF", name: { zh: "美元/瑞郎", en: "USD/CHF" }, exchange: "OTC", timezone: "UTC", currency: "CHF", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdchf", tencent: "whUSDCHF", jin10: "USDCHF" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:AUD:USD", symbol: "AUDUSD", name: { zh: "澳元/美元", en: "AUD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_saudusd", tencent: "whAUDUSD", jin10: "AUDUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:CAD", symbol: "USDCAD", name: { zh: "美元/加元", en: "USD/CAD" }, exchange: "OTC", timezone: "UTC", currency: "CAD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdcad", tencent: "whUSDCAD", jin10: "USDCAD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:NZD:USD", symbol: "NZDUSD", name: { zh: "纽元/美元", en: "NZD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_snzdusd", tencent: "whNZDUSD", jin10: "NZDUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:HKD", symbol: "USDHKD", name: { zh: "美元/港元", en: "USD/HKD" }, exchange: "OTC", timezone: "UTC", currency: "HKD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdhkd", tencent: "whUSDHKD", jin10: "USDHKD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SSE:000001", symbol: "000001.SH", name: { zh: "上证指数", en: "SSE Composite" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000001", tencent: "sh000001", jin10: "000001" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "index:CSI:000300", symbol: "000300.SH", name: { zh: "沪深300", en: "CSI 300" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000300", tencent: "sh000300", jin10: "000300" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:CSI:000905", symbol: "000905.SH", name: { zh: "中证500", en: "CSI 500" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000905", tencent: "sh000905", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SSE:000688", symbol: "000688.SH", name: { zh: "科创50", en: "STAR 50" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000688", tencent: "sh000688", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SZSE:399001", symbol: "399001.SZ", name: { zh: "深证成指", en: "SZSE Comp" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sz399001", tencent: "sz399001", jin10: "399001" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SZSE:399006", symbol: "399006.SZ", name: { zh: "创业板指", en: "ChiNext" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sz399006", tencent: "sz399006", jin10: "399006" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:HKEX:HSI", symbol: "HSI", name: { zh: "恒生指数", en: "Hang Seng" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", providerSymbols: { sina: "rt_hkHSI", tencent: "hkHSI", jin10: "HSI" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "index:HKEX:HSTECH", symbol: "HSTECH", name: { zh: "恒生科技", en: "Hang Seng Tech" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", providerSymbols: { sina: "rt_hkHSTECH", tencent: "hkHSTECH", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:HKEX:HSCEI", symbol: "HSCEI", name: { zh: "国企指数", en: "Hang Seng CEI" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", providerSymbols: { sina: "rt_hkHSCEI", tencent: "hkHSCEI", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:JP:N225", symbol: "N225", name: { zh: "日经225", en: "Nikkei 225" }, exchange: "TSE", timezone: "Asia/Tokyo", currency: "JPY", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "N225" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:US:DJI", symbol: "DJI", name: { zh: "道琼斯", en: "Dow Jones" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: "usDJI", jin10: "DJI" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:US:SPX", symbol: "SPX", name: { zh: "标普500", en: "S&P 500" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: "usINX", jin10: "SPX" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:US:NDX", symbol: "NDX", name: { zh: "纳斯达克100", en: "Nasdaq 100" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: "usNDX", jin10: "NDX" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:UK:FTSE", symbol: "FTSE", name: { zh: "富时100", en: "FTSE 100" }, exchange: "LSE", timezone: "Europe/London", currency: "GBp", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "FTSE" }, defaultWatch: false, candidate: false, unitUnverified: true },
  { id: "index:DE:GDAXI", symbol: "GDAXI", name: { zh: "德国DAX", en: "DAX" }, exchange: "XETR", timezone: "Europe/Berlin", currency: "EUR", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "GDAXI" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:FR:FCHI", symbol: "FCHI", name: { zh: "法国CAC40", en: "CAC40" }, exchange: "EURONEXT", timezone: "Europe/Paris", currency: "EUR", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "FCHI" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:KR:KS11", symbol: "KS11", name: { zh: "韩国KOSPI", en: "KOSPI" }, exchange: "KRX", timezone: "Asia/Seoul", currency: "KRW", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "KS11" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:AU:AXJO", symbol: "AXJO", name: { zh: "澳洲ASX200", en: "ASX 200" }, exchange: "ASX", timezone: "Australia/Sydney", currency: "AUD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "AXJO" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:BR:BVSP", symbol: "BVSP", name: { zh: "巴西Bovespa", en: "Bovespa" }, exchange: "B3", timezone: "America/Sao_Paulo", currency: "BRL", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "BVSP" }, defaultWatch: false, candidate: false, unitUnverified: false },
];

/* 索引：无原型宿主查表，继承属性名穿透不了（MC-CORE-02）。 */
const MKT_INSTRUMENT_BY_ID = Object.create(null);
for (const ins of MKT_INSTRUMENTS) MKT_INSTRUMENT_BY_ID[ins.id] = ins;

const MKT_INSTRUMENT_BY_PROVIDER = Object.create(null);
for (const pid of ["sina", "tencent", "jin10"]) {
  const m = Object.create(null);
  for (const ins of MKT_INSTRUMENTS) {
    const sym = ins.providerSymbols[pid];
    if (sym) m[sym] = ins.id;
  }
  MKT_INSTRUMENT_BY_PROVIDER[pid] = m;
}

/* 查目录：未登记 → undefined（fail-closed，调用方回 unsupported 零请求）。 */
function mktInstrumentOf(id) {
  if (typeof id !== "string" || id === "") return undefined;
  return mktIsOwn(MKT_INSTRUMENT_BY_ID, id);
}

/* provider 符号 → instrumentId（quote.batch 逐项归一用）；未登记符号 → undefined。 */
function mktInstrumentIdByProviderSymbol(providerId, symbol) {
  const table = MKT_INSTRUMENT_BY_PROVIDER[providerId];
  if (!table || typeof symbol !== "string" || symbol === "") return undefined;
  return mktIsOwn(table, symbol);
}

/* 熔断键的 market 维（引擎分册 §2.4 四元键）：取资产目录的 exchange（OTC / NYMEX / SSE …，与 MC-SVC-11 的键形
 * 一致）。目录没有单独的 market 字段，此前恒为 "global"，单市场失败会连带冻结同一数据源的其它市场。 */
function mktInstrumentMarket(ins) {
  if (!ins || typeof ins.exchange !== "string" || !ins.exchange) return "global";
  return ins.exchange;
}

/* 等价性判定唯一入口：只有同一 instrumentId 等价（契约分册 §2 规则 1–3）。 */
function mktSameInstrument(a, b) {
  return typeof a === "string" && a === b;
}

/* 默认自选（ID 形态）＝目录里标 defaultWatch 的行（M09 对齐，2026-12-06）：直接从同一份表派生，永不漂移；
 * 增删默认品种只改上面的 defaultWatch 标志。芯片默认品种。 */
const MKT_DEFAULT_WATCHLIST = MKT_INSTRUMENTS.filter((ins) => ins.defaultWatch === true).map((ins) => ins.id);
const MKT_DEFAULT_CHIP_INSTRUMENT = "commodity:spot:XAUUSD";

/* instrument.search 的本地检索：keyword 命中 symbol / 中文名 / 英文名 / id（大小写不敏感）。
   keyword 省略或为空 = 不过滤，列出目录（仍受 market 与 limit 约束）——自选页「添加资产」的目录这样取全表（MCP market_list_instruments 已随服务移除）。 */
function mktSearchInstruments(keyword, market, limit) {
  const kw = String(keyword == null ? "" : keyword).trim().toLowerCase();
  const cap = limit == null ? 20 : limit;
  const out = [];
  for (const ins of MKT_INSTRUMENTS) {
    if (market && String(market).toLowerCase() !== String(ins.exchange).toLowerCase() &&
      String(market).toLowerCase() !== String(ins.kind).toLowerCase()) continue;
    const hay = (ins.symbol + " " + ins.name.zh + " " + ins.name.en + " " + ins.id).toLowerCase();
    if (!kw || hay.indexOf(kw) >= 0) {
      out.push({
        instrumentId: ins.id, symbol: ins.symbol, name: ins.name, exchange: ins.exchange,
        currency: ins.currency, quoteUnit: ins.quoteUnit, kind: ins.kind,
      });
      if (out.length >= cap) break;
    }
  }
  return out;
}
/* transport/00-url.cjs —— URL 路由校验（整仓白名单，无路径规则）。
 * 策略拒绝统一 mktErr("network", …, {detail})（总纲 §7），detail 是脱敏码。
 * 从旧 02-market-transport.cjs 保留：原始串预检 → new URL 归一 → 协议/白名单/路径段。 */
"use strict";

/* new URL() 会把 /a/../b 归一、抹掉 :443、把 %2e 当成 .，归一化之后查不出来，先查原始串。 */
function mktRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control-char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded-separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot-segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit-port";
  return null;
}

/* 校验并返回 URL 对象；违规抛 network + 脱敏 detail。 */
function mktAssertAllowedUrl(raw, isRedirect) {
  const bad = (detail) => mktErr("network", "url policy rejected", { detail: isRedirect ? "redirect-rejected:" + detail : detail });
  if (typeof raw !== "string" || raw === "") throw bad("empty-url");
  if (raw.length > MKT_LIMITS.urlMax) throw bad("url-too-long");
  const problem = mktRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("url-parse"); }
  if (u.protocol !== "https:") throw bad("non-https");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (mktNetIsIP(host)) throw bad("ip-literal");
  if (!mktIsOwn(MKT_HOST_SET, host)) throw bad("host-not-allowed");
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot-segment");
  }
  return u;
}
/* transport/01-dns.cjs —— DNS 公网守卫：解析全部地址 → 逐个过公网判定 → 只回合规地址，
 * 直连时钉住已校验的地址（连接用的 lookup 就是本函数，每次连接都重验）。
 * fake-ip 198.18.0.0/15（本机 TUN 代理）单独放行；TLS 校验不关闭。 */
"use strict";

function mktIpParseV4(str) {
  if (typeof str !== "string") return null;
  const parts = str.split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/* 返回 8 组 16 位字或 null（非法/带 scope）。支持 :: 缩写与尾部嵌入 IPv4。 */
function mktIpParseV6(input) {
  let s = String(input).toLowerCase();
  if (s.indexOf("%") >= 0) return null;
  const lastColon = s.lastIndexOf(":");
  if (s.lastIndexOf(".") > lastColon) {
    const v4 = mktIpParseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const dc = s.indexOf("::");
  let head, tailParts;
  if (dc >= 0) {
    if (s.indexOf("::", dc + 2) >= 0) return null;
    head = s.slice(0, dc) ? s.slice(0, dc).split(":") : [];
    tailParts = s.slice(dc + 2) ? s.slice(dc + 2).split(":") : [];
  } else {
    head = s.split(":");
    tailParts = [];
  }
  const fill = 8 - head.length - tailParts.length;
  if (fill < 0) return null;
  if (dc < 0 && fill !== 0) return null;
  const words = [];
  for (let i = 0; i < head.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(head[i])) return null;
    words.push(parseInt(head[i], 16));
  }
  for (let i = 0; i < fill; i++) words.push(0);
  for (let i = 0; i < tailParts.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(tailParts[i])) return null;
    words.push(parseInt(tailParts[i], 16));
  }
  return words.length === 8 ? words : null;
}

function mktIpV4Public(p) {
  const a = p[0], b = p[1], c = p[2];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;           // CGNAT
  if (a === 169 && b === 254) return false;                     // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       // 192.0.0/24 + TEST-NET-1
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        // benchmark（fake-ip 例外另行放行）
  if (a === 198 && b === 51 && c === 100) return false;         // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;          // TEST-NET-3
  if (a >= 224) return false;                                   // 组播 + 保留
  return true;
}

/* 只允许明确公网地址；保留/私网/环回/链路本地/组播/映射与 NAT64 嵌入私网都拒绝。
 * IPv6 只认 2000::/3 再排除 IANA 特殊段；v4 嵌入形只认 ::ffff:0:0/96 与 64:ff9b::/96。 */
function mktIsPublicIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  const v4 = mktIpParseV4(ip);
  if (v4) return mktIpV4Public(v4);
  const w = mktIpParseV6(ip);
  if (!w) return false;
  const v4FromTail = [(w[6] >> 8) & 255, w[6] & 255, (w[7] >> 8) & 255, w[7] & 255];
  const v4Embedded = (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xFFFF) ||
    (w[0] === 0x64 && w[1] === 0xFF9B && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0);
  if (v4Embedded) return mktIpV4Public(v4FromTail);
  if ((w[0] & 0xE000) !== 0x2000) return false;
  if (w[0] === 0x2001 && (w[1] & 0xFE00) === 0) return false;
  if (w[0] === 0x2001 && w[1] === 0x0DB8) return false;
  if (w[0] === 0x2002) return false;
  if (w[0] === 0x3FFF && (w[1] & 0xF000) === 0) return false;
  return true;
}

/* fake-ip 兼容：Clash / Mihomo / sing-box 等本机 TUN 的 fake-ip 模式把域名解析到
 * 198.18.0.0/15（RFC 2544 基准段，公网不可路由），连接由本机 TUN 按域名截走。
 * 只放行这一个段；其余私网/回环/链路本地照旧拒绝。 */
function mktIsFakeIpV4(addr) {
  const v4 = mktIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   // 198.18.0.0/15
}

function mktMakeGuardedLookup(lookupImpl) {
  const impl = lookupImpl || mktDnsLookup;
  return function mktGuardedLookup(host, opts, cb) {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    opts = opts || {};
    impl(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) { cb(err); return; }
      if (!Array.isArray(addrs) || addrs.length === 0) {
        const empty = new Error("empty dns result");
        empty.code = "EMKTDNS";
        cb(empty);
        return;
      }
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] && addrs[i].address;
        if (!mktIsPublicIp(addr) && !mktIsFakeIpV4(addr)) {
          const e = new Error("dns policy blocked");
          e.code = "EMKTDNS";
          cb(e);
          return;
        }
      }
      /* Node ≥20 autoSelectFamily 默认开，net 连接带 all:true 来要整个数组；旧二元形状照旧支持 */
      const list = [];
      for (let j = 0; j < addrs.length; j++) {
        const a = addrs[j] && typeof addrs[j].address === "string" ? addrs[j].address : "";
        if (a) list.push({ address: a, family: addrs[j].family || (a.indexOf(":") >= 0 ? 6 : 4) });
      }
      if (!list.length) { const e = new Error("empty dns result"); e.code = "EMKTDNS"; cb(e); return; }
      if (opts.all === true) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}
/* transport/02-http.cjs —— 受控单跳传输与有界请求。
 * 单跳：Node https + 守卫 lookup（直连时钉住已校验地址）、agent:false、TLS 校验不关闭。
 * 有界请求：每跳重验白名单；301/302/303/307/308 手动跟随 ≤maxHops 跳；303（及 POST 的
 * 301/302）转 GET 丢 body；重定向之后的跳一律剥离凭据类请求头；deadline = min(5000,
 * call.deadlineMs)（MC-XPORT-05）；429 采集 Retry-After（MC-XPORT-06）；响应体流式
 * 累计超限即断（too_large detail）；定时器结算后一律 clearTimeout + unref。
 * D13：A 不自建代理；opts.proxy（{host,port}）存在时走 CONNECT 隧道，目标守卫不放松
 * （隧道靠专属 agent 的 createConnection 接进 https.request——agent:false 不认 options.createConnection）。 */
"use strict";

const mktHttps = require("node:https");
const mktDns = require("node:dns");
const mktNet = require("node:net");
const mktTls = require("node:tls");

function mktNetIsIP(s) { return mktNet.isIP(s); }
function mktDnsLookup(host, opts, cb) { return mktDns.lookup(host, opts, cb); }

/* CONNECT 隧道（D13）：向代理发 CONNECT host:port，拿到 200 后把 socket 交给 TLS。
 * 只在显式传入 opts.proxy 时启用；代理地址不守卫（用户显式配置的出口），目标地址守卫照常。 */
function mktConnectViaProxy(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = mktNet.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    const finish = (err, sock) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { socket.destroy(); } catch (e) { /* 已毁 */ } reject(err); return; }
      resolve(sock);
    };
    const timer = setTimeout(() => finish(mktErr("timeout", "proxy connect")), timeoutMs == null ? MKT_LIMITS.requestMs : timeoutMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    socket.setTimeout(timeoutMs == null ? MKT_LIMITS.requestMs : timeoutMs, () => finish(mktErr("timeout", "proxy connect")));
    socket.once("error", (e) => finish(mktErr("network", "proxy error")));
    socket.once("connect", () => {
      socket.write("CONNECT " + host + ":" + port + " HTTP/1.1\r\nHost: " + host + ":" + port + "\r\n\r\n");
    });
    let head = "";
    const onData = (chunk) => {
      head += chunk.toString("latin1");
      const idx = head.indexOf("\r\n\r\n");
      if (idx < 0) return;
      socket.removeListener("data", onData);
      const statusOk = /^HTTP\/1\.[01] 200\b/.test(head);
      const rest = head.slice(idx + 4);
      if (!statusOk) { finish(mktErr("network", "proxy refused")); return; }
      socket.setTimeout(0);
      socket.pause();
      if (rest.length) socket.unshift(Buffer.from(rest, "latin1"));
      finish(null, socket);
    };
    socket.on("data", onData);
  });
}

/* 默认单跳传输：→ {statusCode, headers, stream, abort} */
function mktHttpsRequest(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) { /* 旧宿主 signal */ }
      }
    };
    try {
      const u = new URL(urlStr);
      const headers = Object.assign({}, reqOpts.headers);
      if (reqOpts.body != null && headers["Content-Length"] == null) {
        headers["Content-Length"] = String(Buffer.byteLength(reqOpts.body));
      }
      const options = {
        method: reqOpts.method || "GET",
        headers,
        lookup: reqOpts.lookup,
        agent: false,   // 不复用连接：免代理环境变量、单请求自灭
      };
      const issue = (createConnection) => {
        if (createConnection) {
          // agent:false 时 Node 不看 options.createConnection（实测调用 0 次）：请求会绕开代理直连，隧道 socket
          // 被晾着直到超时。要让这一跳走 CONNECT 隧道，只能给它一个 createConnection 返回 TLS 套接字的专属 agent。
          const agent = new mktHttps.Agent({ keepAlive: false });
          agent.createConnection = createConnection;
          options.agent = agent;
        }
        req = mktHttps.request(u, options, (res) => {
          if (settled) { res.destroy(); return; }
          settled = true;
          cleanupSignal();
          resolve({
            statusCode: res.statusCode,
            headers: res.headers || {},
            stream: res,
            abort: () => { try { res.destroy(); } catch (e) { /* 已毁 */ } },
          });
        });
        req.on("error", (e) => {
          if (settled) return;
          settled = true;
          cleanupSignal();
          reject(e);
        });
        req.setTimeout(reqOpts.idleMs || MKT_LIMITS.idleMs, () => {
          req.destroy(mktErr("timeout", "idle socket"));
        });
        if (reqOpts.signal) {
          onAbort = () => { try { req.destroy(mktErr("cancelled")); } catch (e) { /* 已毁 */ } };
          if (reqOpts.signal.aborted) onAbort();
          else reqOpts.signal.addEventListener("abort", onAbort);
        }
        if (reqOpts.body != null) req.end(String(reqOpts.body));
        else req.end();
      };
      if (reqOpts.proxy && reqOpts.proxy.host) {
        const proxy = reqOpts.proxy;
        mktConnectViaProxy(proxy, u.hostname, Number(u.port) || 443, reqOpts.idleMs || MKT_LIMITS.idleMs)
          .then((socket) => {
            issue(() => mktTls.connect({ socket, servername: u.hostname, rejectUnauthorized: true }));
          })
          .catch((e) => {
            if (settled) return;
            settled = true;
            cleanupSignal();
            reject(e);
          });
        return;
      }
      issue(null);
    } catch (e) { reject(e); return; }
  });
}

/* 读响应体：流式累计上限、signal 检查；超限断开（network + detail="too_large"）。 */
function mktReadBody(res, limitBytes, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const stream = res.stream;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      try { stream.destroy(); } catch (e) { /* 已毁 */ }
      if (err) reject(err);
      else resolve(buf);
    };
    stream.on("data", (c) => {
      if (done) return;
      if (signal && signal.aborted) { finish(mktErr("cancelled")); return; }
      received += c.length;
      if (received > limitBytes) { finish(mktErr("network", "body over limit", { detail: "too_large" })); return; }
      chunks.push(c);
    });
    stream.on("end", () => { if (!done) finish(null, Buffer.concat(chunks)); });
    stream.on("aborted", () => finish(mktErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(mktErr("network", "closed-before-end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EMKTDNS" ? mktErr("network", "dns policy", { detail: "private-address" }) : mktErr("network", "read error"));
    });
  });
}

/* Retry-After 头解析：秒数或 HTTP 日期 → 相对毫秒；缺失/非法 → null。 */
function mktParseRetryAfterMs(value, nowMs) {
  if (value == null) return null;
  const s = String(value).trim();
  if (/^\d{1,6}$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  if (Number.isFinite(t)) return Math.max(0, t - (nowMs == null ? Date.now() : nowMs));
  return null;
}

/* 有界请求：mktFetchBounded(url, {method?, headers?, body?, limitBytes?, maxHops?, idleMs?}, call)。
 * call = {signal?, deadlineMs?, beforeHttp?}；单请求总时限 = min(MKT_LIMITS.requestMs, call.deadlineMs)。
 * beforeHttp（ADR D22，2026-12-06）：每次真实 HTTP（含重定向跳、数据源内部翻页、协议握手请求）
 * 发起前调用一次；返回 false 则该 HTTP 不发起，按 budget 拒绝——本地日预算在 transport 层逐
 * HTTP 计数（检查+占用同一段同步代码，无跨 await 窗口）。
 * 401/403 → auth；429 → rate_limit（带 retryAfterMs/retryAt）；其余非 2xx → http。
 * 策略拒绝（白名单外/私网/重定向被拒/超限）→ network + 脱敏 detail。 */
function mktFetchBounded(urlStr, opts, call) {
  opts = opts || {};
  const call_ = call == null ? {} : call;
  const transport = opts.transport || mktHttpsRequest;
  const maxHops = opts.maxHops != null ? opts.maxHops : MKT_LIMITS.maxHops;
  const idleMs = opts.idleMs != null ? opts.idleMs : MKT_LIMITS.idleMs;
  const limitBytes = opts.limitBytes || MKT_LIMITS.maxBodyBytes;
  const proxy = opts.proxy || null;
  const totalMs = Math.min(MKT_LIMITS.requestMs, call_.deadlineMs != null ? Math.max(1, call_.deadlineMs) : MKT_LIMITS.requestMs);
  let totalTimer = null;
  let idleTimer = null;
  let abortCurrent = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
      reject(err);
    };
    const clearTimers = () => {
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(mktErr("timeout", "idle")), Math.min(idleMs, totalMs));
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    totalTimer = setTimeout(() => fail(mktErr("timeout", "request deadline")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    (async () => {
      try {
        let current = String(urlStr || "");
        let hopMethod = opts.method || "GET";
        let hopHeaders = opts.headers || {};
        let hopBody = opts.body;
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw mktErr("cancelled");
          if (call_.signal && call_.signal.aborted) throw mktErr("cancelled");
          const u = mktAssertAllowedUrl(current, hop > 0);
          if (hop > maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
          /* 逐 HTTP 预算闸（ADR D22）：URL 校验通过、即将发起前检查+占用；被拒则本跳不发。 */
          if (typeof call_.beforeHttp === "function" && !call_.beforeHttp()) {
            throw mktErr("budget", "local daily budget reached");
          }
          bumpIdle();
          let res;
          try {
            res = await transport(u.href, {
              method: hopMethod,
              headers: hopHeaders,
              body: hopBody,
              lookup: mktMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal || call_.signal,
              idleMs: Math.min(idleMs, totalMs),
              proxy,
            });
          } catch (e) {
            if (e instanceof MarketError) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted) || (call_.signal && call_.signal.aborted)) {
              throw mktErr("cancelled");
            }
            throw mktErr("network", "transport error");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && (res.headers.location != null ? res.headers.location : null);
            if (!loc) throw mktErr("http", "redirect without location", { httpStatus: status });
            if (hop === maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
            const locRaw = String(loc);
            const locProblem = mktRawUrlProblem(locRaw);
            if (locProblem) throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:" + locProblem });
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:bad-location" }); }
            /* RFC 7231：303 一律转 GET 并丢 body；301/302 惯例上对 POST 同样转 GET（307/308 保持原样） */
            if (status === 303 || ((status === 301 || status === 302) && hopMethod === "POST")) {
              hopMethod = "GET";
              hopBody = null;
            }
            /* 重定向之后一律不带凭据类请求头（无论目标是否同主机） */
            if (hopHeaders && typeof hopHeaders === "object") {
              const stripped = {};
              for (const k of Object.keys(hopHeaders)) {
                if (/^authorization$|^cookie$|^proxy-authorization$|^proxy-cookie$/i.test(k)) continue;
                stripped[k] = hopHeaders[k];
              }
              hopHeaders = stripped;
            }
            continue;
          }
          if (status === 401 || status === 403) {
            throw mktErr("auth", "upstream rejected credentials", { httpStatus: status });
          }
          if (status === 429) {
            const wait = mktParseRetryAfterMs(res.headers && res.headers["retry-after"], Date.now());
            const err = mktErr("rate_limit", "rate limited", { httpStatus: 429 });
            if (wait != null) {
              err.retryAfterMs = wait;
              err.retryAt = Date.now() + wait;
            }
            throw err;
          }
          if (!(status >= 200 && status < 300)) {
            throw mktErr("http", "upstream status", { httpStatus: status });
          }
          const declaredRaw = Number(res.headers && (res.headers["content-length"] != null ? res.headers["content-length"] : 0));
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > limitBytes) {
            throw mktErr("network", "body over limit", { detail: "too_large" });
          }
          bumpIdle();
          const bytes = await mktReadBody(res, limitBytes, opts.signal || call_.signal);
          settled = true;
          clearTimers();
          abortCurrent = null;
          resolve({ statusCode: status, headers: res.headers || {}, bytes });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
/* transport/03-decode.cjs —— GBK 解码与 JSON 解析（旧 00 分片迁移，parse 脱敏收紧：
 * 不回显响应体原文，只带长度信息）。 */
"use strict";

/* GBK 解码：Node/Electron 官方构建带 full-icu；小 icu 环境回退 latin1（ASCII 数值不受影响，
 * 名称可能乱码——解析以数值字段为主，不因解码器缺席而抛未捕获异常，MC-XPORT-07）。 */
let mktGbkDecoder;   // undefined=未探测, null=不可用, TextDecoder=可用
function mktDecodeGbk(buf) {
  if (buf == null) return "";
  if (mktGbkDecoder === undefined) {
    try { mktGbkDecoder = new TextDecoder("gbk"); } catch (e) { mktGbkDecoder = null; }
  }
  if (mktGbkDecoder) {
    try { return mktGbkDecoder.decode(buf); } catch (e) { /* 落到 latin1 */ }
  }
  return Buffer.from(buf).toString("latin1");
}

/* JSON 解析：异常一律转 SourceError(parse)，消息不含响应体原文（只带长度）。 */
function mktParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}
/* transport/04-factory.cjs —— mktCreateTransport（总纲 §4.1 冻结签名）。
 * 返回可调用对象：t(url, opts, call) → {statusCode, headers, stream, abort}（单跳），
 * 同时挂运行时 API（对象属性，非跨层作用域符号）：
 *   t.fetch(url, opts, call) → {statusCode, headers, bytes}——白名单/逐跳重验/DNS 守卫/
 *     大小上限/deadline/Retry-After 全套（providers 层经 call.transport.fetch 出网）。
 *   t.decodeGbk(buf) / t.decodeText(buf) —— GBK 与 UTF-8 解码（迁移自旧 core 分片）。
 * opts = { lookupImpl?, proxy? }；加载期零副作用。 */
"use strict";

function mktCreateTransport(opts) {
  const o = opts == null ? {} : opts;
  const lookup = mktMakeGuardedLookup(o.lookupImpl);
  const proxy = o.proxy && o.proxy.host ? o.proxy : null;

  function request(urlStr, reqOpts, call) {
    const c = call == null ? {} : call;
    return mktHttpsRequest(urlStr, {
      method: reqOpts == null ? null : reqOpts.method,
      headers: reqOpts == null ? null : reqOpts.headers,
      body: reqOpts == null ? null : reqOpts.body,
      lookup,
      proxy,
      signal: c.signal,
      idleMs: reqOpts && reqOpts.idleMs != null ? reqOpts.idleMs : MKT_LIMITS.idleMs,
    });
  }

  function fetch(urlStr, reqOpts, call) {
    return mktFetchBounded(urlStr, {
      method: reqOpts == null ? null : reqOpts.method,
      headers: reqOpts == null ? null : reqOpts.headers,
      body: reqOpts == null ? null : reqOpts.body,
      limitBytes: reqOpts == null ? null : reqOpts.limitBytes,
      lookupImpl: o.lookupImpl,
      proxy,
      signal: c_signal(call),
    }, call);
  }
  function c_signal(call) { return call == null ? null : call.signal; }

  function decodeGbk(buf) { return mktDecodeGbk(buf); }
  function decodeText(buf) { return buf == null ? "" : Buffer.from(buf).toString("utf8"); }

  const t = request;
  t.request = request;
  t.fetch = fetch;
  t.decodeGbk = decodeGbk;
  t.decodeText = decodeText;
  return t;
}
/* providers/00-shared.cjs —— providers 层私有助手（不跨层；与 core 同语义的小副本，
 * 因跨层符号表只冻结 6 个 core 对外符号，层内自足）。
 * 数值缺失/非有限数一律 null；北京/UTC 时间解析失败返回 null，绝不猜。 */
"use strict";

const PROV_TRANSIENT_CODES = ["timeout", "network", "http", "parse", "invalid_data"];
const PROV_FUTURE_SKEW_MS = 5 * 60 * 1000;

function provNum(v) {
  if (v == null) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function provRound(v, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(d));
}

/* 稳定哈希（FNV-1a 32 位，hex 8 位）：NewsItem/CalendarEvent 的去重 id 用。 */
function provStableHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? "" : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}

/* 北京时间日期串 + 时刻串 → epoch ms。 */
function provParseBj(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

/* YYYYMMDDHHMMSS（腾讯 qt[30]）→ epoch ms。 */
function provParseBjCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

/* 上游时间守卫：未来时间 / 离群过期 → invalid_data（契约分册 §3）。 */
function provCheckTimestamp(ts, nowMs, maxAgeMs) {
  if (ts == null) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  if (ts > now + PROV_FUTURE_SKEW_MS) {
    return mktErr("invalid_data", "provider time in future", { detail: "future-time" });
  }
  if (maxAgeMs != null && ts < now - maxAgeMs) {
    return mktErr("invalid_data", "provider time out of range", { detail: "stale-time" });
  }
  return null;
}

/* 分时序列时间守卫（数据契约分册「时间、单位、涨跌幅总口径」）。全量：升序、不在未来。
 * 窗口 = 最后 windowCount 个点（缺省全量）：
 *   - 最新一点距今超过 intradaySeriesMaxAgeMs（16 个自然日）才算「序列已死」——A 股周末与长假休市时上游
 *     返回的仍是最近一个交易日的序列，照常返回，实时性由服务层的 freshness 标；
 *   - 窗口内最老一点不早于「最新 − windowSpanMs」（null 不限）。
 * 过期只针对窗口：深度窗 / 翻页并入的历史点跨多个自然日，不能逐点卡年龄。返回 null 或 MarketError。 */
function provCheckIntradaySeries(points, nowMs, windowSpanMs, windowCount) {
  let last = -Infinity;
  for (const p of points) {
    if (p.timestamp <= last) return mktErr("invalid_data", "provider time not ascending", { detail: "time-order" });
    const bad = provCheckTimestamp(p.timestamp, nowMs, null);
    if (bad) return bad;
    last = p.timestamp;
  }
  const win = windowCount != null ? points.slice(-windowCount) : points;
  if (!win.length) return null;
  const badEnd = provCheckTimestamp(last, nowMs, MKT_LIMITS.intradaySeriesMaxAgeMs);
  if (badEnd) return badEnd;
  if (windowSpanMs != null && win[0].timestamp < last - windowSpanMs) {
    return mktErr("invalid_data", "provider time out of range", { detail: "stale-time" });
  }
  return null;
}

/* provider 输出的 Quote 形状（服务层再补 currency/quoteUnit 并整体校验）。 */
function provQuote(o) {
  const q = o == null ? {} : o;
  return {
    instrumentId: q.instrumentId == null ? null : String(q.instrumentId),
    name: q.name == null ? null : String(q.name),
    price: provNum(q.price),
    change: provNum(q.change),
    changePercent: provNum(q.changePercent),
    open: provNum(q.open),
    high: provNum(q.high),
    low: provNum(q.low),
    previousClose: provNum(q.previousClose),
    volume: provNum(q.volume),
    providerTimestamp: q.providerTimestamp == null ? null : Math.floor(provNum(q.providerTimestamp)),
  };
}

/* 日 K 序列守卫（两家共用）：末根交易日的 UTC 零点距 now 超过 16 个自然日 → 序列已死（stale-time），
 * 末根在未来 → future-time。周末与长假休市不算死（同分时的 intradaySeriesMaxAgeMs 口径）。 */
function provCheckOhlcSeries(bars, nowMs) {
  if (!bars.length) return null;
  return provCheckTimestamp(bars[bars.length - 1].timestamp, nowMs, MKT_LIMITS.intradaySeriesMaxAgeMs);
}

/* 日 K 行 → OHLCBar（契约分册 §3）：pick(row) 给出 [日期, 开, 高, 低, 收, 量]；日期取交易日的 UTC 零点
 * （只表示日期，不是交易时刻）。升序去重；任一价格缺失或非有限数的行丢弃，不伪造。volumeScale 把源的
 * 量单位乘成目录口径（腾讯 A 股是手，×100 成股；其余 1）。指数无复权 → adjustment 恒 "none"。 */
function provBars(rows, pick, volumeScale) {
  const out = [];
  const seen = Object.create(null);
  for (const r of rows == null ? [] : rows) {
    const c = typeof pick === "function" ? pick(r) : r;
    if (!Array.isArray(c)) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(c[0] == null ? "" : c[0]));
    const open = provNum(c[1]), high = provNum(c[2]), low = provNum(c[3]), close = provNum(c[4]);
    if (!m || open == null || high == null || low == null || close == null) continue;
    const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (new Date(ts).toISOString().slice(0, 10) !== m[1] + "-" + m[2] + "-" + m[3]) continue;   // 2026-02-30 这类假日期会被 Date.UTC 悄悄滚成别的日子
    if (seen[ts]) continue;
    seen[ts] = true;
    const vol = provNum(c[5]);
    // 负成交量不是真数据 → 未知
    out.push({ timestamp: ts, open, high, low, close, volume: vol == null || vol < 0 ? null : vol * volumeScale, adjustment: "none", interval: "1d", session: "regular" });
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  return out;
}

/* provider 输出的分时点（IntradayPoint，无 OHLC）。 */
function provPoint(o) {
  const p = o == null ? {} : o;
  const ts = provNum(p.timestamp);
  return {
    timestamp: ts == null ? null : Math.floor(ts),
    price: provNum(p.price),
    volume: provNum(p.volume),
  };
}

/* 传输/解析错误归一：SourceError 原样；免 Key 源的 401/403 是反爬（无凭据可换，
 * 按引擎分册 MC-PROV-05 计 http 瞬败，不冻结无凭据档）；其余归 network。 */
function provWrapErr(e, providerId, capability) {
  if (e instanceof MarketError) {
    if (e.code === "auth" && (e.httpStatus === 401 || e.httpStatus === 403)) {
      return mktErr("http", "upstream status", { httpStatus: e.httpStatus });
    }
    return e;
  }
  if (e && e.code === "cancelled") return mktErr("cancelled");
  return mktErr("network", providerId + " " + capability + " request failed");
}

/* 新浪/腾讯共用解码：优先 transport.decodeGbk（迁移自旧 core 分片），缺席回退 utf8。 */
function provDecode(buf, call) {
  const t = call && call.transport;
  if (t && typeof t.decodeGbk === "function") return t.decodeGbk(buf);
  return buf == null ? "" : Buffer.from(buf).toString("utf8");
}

function provDecodeUtf8(buf) {
  return buf == null ? "" : Buffer.from(buf).toString("utf8");
}

/* JSON 解析（providers 侧）：异常转 parse，不带原文。 */
function provParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}

/* manifest 能力声明匹配（纯查表）：instrumentIds:null 表示全局能力（无 instrument）。 */
function provDeclares(manifest, capability, instrumentId) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (!c || c.capability !== capability) continue;
    if (c.instrumentIds == null) return instrumentId == null;
    if (instrumentId != null && c.instrumentIds.indexOf(instrumentId) >= 0) return true;
  }
  return false;
}

function provCapabilityEntry(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability) return c;
  }
  return null;
}
/* providers/01-admission.cjs —— 准入登记表（契约分册 §6）与登记门。
 * 原则：代码 MIT 不等于数据权利。状态只允许 APPROVED | BLOCKED，只由受审登记表写入；
 * 配置（market_providers）没有准入字段，用户不能覆盖（总纲 D08）。
 * mktBuildRegistry({config, admission, credentialGet})：只有 admission === "APPROVED"、配置
 * providers[id].enabled === true、且 needsCredential 的源已带凭据（credentialGet(id) 真值）才登记；
 * 传输层白名单再拦一道（host 白名单）。
 * 现状（2026-12-07）：新浪 / 腾讯 / 东财 APPROVED——维护者决定，没有供应方书面许可（契约分册 §6.0）；
 * 金十 APPROVED（needsCredential）——用户自备 Token 的官方客户端模式，未设 Token 时登记门挡住，
 * 扩展状态文件也按生效准入降回 BLOCKED。2026-12-07 起已准入源默认开启（维护者决定）：
 * 全新安装开总开关即三源在册；金十仍需设 Token 后显式开启（计费源不静默启用）。 */
"use strict";

const MARKET_PROVIDER_ADMISSION = [
  {
    id: "sina", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#sina_hq", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#sina_quote_intraday", date: "2026-12-04" },
      { kind: "terms-missing", note: "无官方接口条款；强制 Referer 证明存在主动反爬", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走新浪 25/25 个品种成功；日 K 上证 10 根、中证500 5 根", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: [],
    maintainerNeeds: ["准入后仍待补：新浪官方授权，或改走智研平台授权 API 并留存证据"],
  },
  {
    id: "tencent", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#tencent_qt", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#tencent_minute_mkline", date: "2026-12-04" },
      { kind: "terms-missing", note: "网页自用接口，社区整理字段表，无行情接口开放授权", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走腾讯 25/25 个品种成功；日 K 上证 / 恒生科技 / 道琼斯 / 标普成功", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: [],
    maintainerNeeds: ["准入后仍待补：腾讯官方书面许可，或改用合规行情产品并留存授权证据；补齐量单位与字段表的官方出处"],
  },
  {
    id: "eastmoney", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#eastmoney_fastnews", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#eastmoney_paging", date: "2026-12-04" },
      { kind: "terms-missing", note: "存在一般条款但均未授权程序化调用内部接口；快讯文本版权归东财", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：快讯 pageSize 5 / 20 / 50 各如数返回", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: [],
    maintainerNeeds: ["准入后仍待补：东财官方授权或改走 Choice 接口并留存证据"],
  },
  {
    id: "jin10", admission: "APPROVED", approvedAt: "2026-12-07", updatedAt: "2026-12-07", needsCredential: true,
    evidence: [
      { kind: "terms-missing", note: "mcp.jin10.com/app 条款正文未取得；上游对数据权利有明确主张，客户端模式是官方预期用法", date: "2026-12-04" },
      { kind: "smoke-missing", note: "无合法 Token，未做真实 smoke；协议按规范与参考实现离线验证", date: "2026-12-04" },
      { kind: "maintainer-decision", note: "维护者决定准入：金十 MCP 是官方客户端模式，没有供应方书面许可，凭用户自备 Token 按其开通协议运行，每个用户只动自己账号的额度；登记门按 needsCredential 挡住未设 Token 的源（不登记、零请求），扩展状态文件同步按生效准入降回 BLOCKED。条款归档与真实 smoke 仍是待补项", date: "2026-12-07" },
    ],
    conditions: ["凭用户自备 Token 按其开通协议；不再分发；署名「金十数据」；缓存条款未取得按最严执行"],
    maintainerNeeds: [
      "准入后仍待补：归档 mcp.jin10.com/app 用户协议/条款正文（含允许用途、缓存、地域）",
      "用合法账号实测 tools/list、各工具 schema、延迟与字段",
      "记录真实额度数值与 reset 规则",
      "以上补齐后写入本登记表 evidence（admission 已是 APPROVED，2026-12-07 维护者决定）",
    ],
  },
];

/* 默认路由优先级（契约分册 §5）：轻量免费源优先，金十备用；东财快讯兜底。 */
const PROV_DEFAULT_PRIORITY = { sina: 1, tencent: 2, jin10: 9, eastmoney: 10 };

/* 登记门：admission 表 × 配置（× 凭据）→ { instruments, providers, routes }。
 * admission 参数允许测试注入等效形状的表；没传才用受审登记表。
 * credentialGet(profile) 可选：needsCredential 的源（金十）没有可用凭据就不登记——不进路由链，
 * 查询直接落到其它源，而不是每笔查询先在金十上空转一轮失败。 */
function mktBuildRegistry(opts) {
  const o = opts == null ? {} : opts;
  // 传了但不是非空数组（空数组、null、字符串）→ 一个都不登记：畸形入参不得静默换成生产登记表（fail-closed）
  const table = o.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(o.admission) ? o.admission : []);
  const config = o.config == null ? {} : o.config;
  const providersCfg = config.providers == null ? {} : config.providers;
  const routesCfg = config.routes == null ? {} : config.routes;
  const credentialGet = typeof o.credentialGet === "function" ? o.credentialGet : null;
  const factories = {
    sina: mktSinaCreate,
    tencent: mktTencentCreate,
    eastmoney: mktEastmoneyCreate,
    jin10: mktJin10SourceCreate,
  };
  const providers = [];
  for (const rec of table) {
    if (!rec || typeof rec.id !== "string") continue;
    if (rec.admission !== "APPROVED") continue;               // 准入门（双层 fail-closed 的第一层）
    const cfg = mktIsOwn(providersCfg, rec.id);
    if (!cfg || cfg.enabled !== true) continue;               // 配置里显式启用才登记
    if (rec.needsCredential === true && (!(credentialGet && credentialGet(rec.id)))) continue;   // 需凭据的源无凭据不登记（金十：用户自备 Token）
    const factory = mktIsOwn(factories, rec.id);
    if (typeof factory !== "function") continue;
    let adapter = null;
    try { adapter = factory(MKT_INSTRUMENTS); } catch (e) { adapter = null; }
    if (!adapter || adapter.id !== rec.id) continue;
    providers.push(adapter);
  }
  providers.sort((a, b) => {
    const pa = a.manifest && a.manifest.priority != null ? a.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, a.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, a.id));
    const pb = b.manifest && b.manifest.priority != null ? b.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, b.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, b.id));
    return pa - pb;
  });
  /* 路由：按能力列已登记源；config.routes 只能重排已登记且声明该能力的源（fail-closed 过滤）。 */
  const routes = Object.create(null);
  for (const cap of MKT_CAPABILITIES_STAGE_A) {
    const declaring = [];
    for (const p of providers) {
      if (provDeclares(p.manifest, cap, null) || provCapabilityHasAny(p.manifest, cap)) declaring.push(p.id);
    }
    if (!declaring.length) continue;
    const ordered = [];
    const override = mktIsOwn(routesCfg, cap);
    if (Array.isArray(override)) {
      for (const pid of override) {
        if (declaring.indexOf(pid) >= 0 && ordered.indexOf(pid) < 0) ordered.push(pid);
      }
    }
    for (const pid of declaring) {
      if (ordered.indexOf(pid) < 0) ordered.push(pid);
    }
    routes[cap] = ordered;
  }
  return { instruments: MKT_INSTRUMENTS, providers, routes };
}

/* 该 provider 是否为某能力声明了至少一个 instrument。 */
function provCapabilityHasAny(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability && Array.isArray(c.instrumentIds) && c.instrumentIds.length) return true;
  }
  return false;
}
/* providers/02-sina.cjs —— 新浪源适配器（契约分册 §4.1）。
 * 字段序与坑点（实测核对，参考实现 c8e2f0bd；hf_ 今开位 2026-12-05 连续取样更正）：
 *   hf_：[0]现价 [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间 [7]昨收（涨跌用它） [8]今开 [12]日期 [13]名称
 *        （[1] 黄金白银重复昨收，其余品种为空）。[3] 不是今开：它随现价同步移动、与 [2] 恒差一个买卖
 *        价差；[8] 全天不变才是今开。误用 [3] 算涨跌会把 +2% 算成 -0.01%（MC-PROV-01）。
 *   fx_s：[0]时间 [5]昨收（唯一全品种稳定） [6]最高 [7]最低 [8]现价 [9]名称 [17]日期；
 *        [10] 涨跌「点」与 [11] 涨跌幅单位不统一，禁用；无今开 → null 不拿昨收顶替。
 *   rt_：[1]名称 [2]今开 [3]昨收 [4]最高 [5]最低 [6]现价 [7]涨跌 [8]涨跌% [17]日期 [18]时间。
 *   sh/sz 指数（2026-12-05 实测）：[0]名称 [1]今开 [2]昨收 [3]现价 [4]最高 [5]最低 [30]日期 [31]时间；
 *        [8] 成交量上证按手、深证按股（与腾讯手数对照：上证相等、深证差 100 倍），口径不一致 → 不取。
 *   分时 minLine_1d：价格取 [1]、完整时间戳取末列（北京时间串）；JSONP 需正则提取 =({…})。
 * 日K kline（quotes.sina.cn，仅 sh/sz 指数，2026-12-05 实测）：行 {day, open, high, low, close, volume}，量为股；
 * 上证 10 根与腾讯逐根一致（腾讯量是手，×100 后等于这里）。
 * 必须带 Referer: https://finance.sina.com.cn，缺失一律 403。分时只产 IntradayPoint，
 * 没有 open/high/low/close（D09）；外汇与恒指无新浪分时，不声明（堵回退漏洞）。 */
"use strict";

const PROV_SINA_REFERER = "https://finance.sina.com.cn";
const PROV_SINA_BATCH_MAX = 8;       // 与 manifest limits.batchMax 一致

function mktSinaParseHf(f, instrumentId, nowMs) {
  const price = provNum(f[0]);
  if (price == null) throw mktErr("parse", "sina hf: no price");
  const prev = provNum(f[7]) != null ? provNum(f[7]) : provNum(f[1]);
  const ts = provParseBj(f[12], f[6]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[13] == null || f[13] === "" ? null : f[13],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[8]),                            // 今开是 [8]；[3] 是卖价（随现价移动），不进 open
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,                                   // 新浪报价无量
    providerTimestamp: ts,
  });
}

function mktSinaParseFx(f, instrumentId, nowMs) {
  const price = provNum(f[8]);
  if (price == null) throw mktErr("parse", "sina fx: no price");
  const prev = provNum(f[5]);
  const ts = provParseBj(f[17], f[0]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[9] == null || f[9] === "" ? null : f[9],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: null,                                     // fx_s 无今开：保持 null
    high: provNum(f[6]),
    low: provNum(f[7]),
    volume: null,
    providerTimestamp: ts,
  });
}

function mktSinaParseRt(f, instrumentId, nowMs) {
  const price = provNum(f[6]);
  if (price == null) throw mktErr("parse", "sina rt: no price");
  const prev = provNum(f[3]);
  const ts = provParseBj(f[17], f[18]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[7]) != null ? provNum(f[7]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[8]) != null ? provNum(f[8]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[2]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,
    providerTimestamp: ts,
  });
}

function mktSinaParseStock(f, instrumentId, nowMs) {
  const price = provNum(f[3]);
  if (price == null) throw mktErr("parse", "sina stock: no price");
  const prev = provNum(f[2]);
  const ts = provParseBj(f[30], f[31]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[0] == null || f[0] === "" ? null : f[0],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[1]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,                                   // [8] 上证手 / 深证股口径不一，不取
    providerTimestamp: ts,
  });
}

function mktSinaCreate(instruments) {
  const byId = Object.create(null);
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.sina) byId[ins.id] = ins;
  }
  const quoteIds = [];
  const intradayIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols) continue;
    const s = ins.providerSymbols.sina;
    if (!s) continue;
    quoteIds.push(ins.id);
    if (s.indexOf("hf_") === 0) intradayIds.push(ins.id);   // 仅 hf_ 系有分时；fx/rt 不声明
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.sina ? ins.providerSymbols.sina : null;
  }
  /* 日K：新浪现成接口只覆盖 A 股指数（sh/sz）。 */
  const ohlcIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && /^(sh|sz)\d{6}$/.test(String(ins.providerSymbols.sina || ""))) ohlcIds.push(ins.id);
  }

  function intradaySymbolFor(instrumentId) {
    const s = symbolFor(instrumentId);
    if (!s || s.indexOf("hf_") !== 0) return null;
    return s.slice(3);
  }

  const manifest = {
    id: "sina",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.sina,
    attribution: "新浪财经",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: quoteIds, quality: "live", limits: { batchMax: 8, maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: quoteIds.slice(), quality: "live", limits: { batchMax: 8, maxBodyBytes: 256 * 1024 } },
      { capability: "chart.intraday", instrumentIds: intradayIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: ohlcIds, quality: "live", limits: { maxBars: 320, maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function fetchQuoteText(symbols, capability, call) {
    let res;
    try {
      res = await call.transport.fetch("https://hq.sinajs.cn/list=" + symbols.map(encodeURIComponent).join(","), {
        method: "GET",
        headers: { "Referer": PROV_SINA_REFERER },
        limitBytes: 256 * 1024,
      }, call);
    } catch (e) { throw provWrapErr(e, "sina", capability); }
    return provDecode(res.bytes, call);
  }

  function parseBySymbol(sym, fields, instrumentId, call) {
    return sym.indexOf("hf_") === 0 ? mktSinaParseHf(fields, instrumentId, call.now)
      : sym.indexOf("fx_s") === 0 ? mktSinaParseFx(fields, instrumentId, call.now)
        : /^(sh|sz)\d{6}$/.test(sym) ? mktSinaParseStock(fields, instrumentId, call.now)
          : mktSinaParseRt(fields, instrumentId, call.now);
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "sina: no symbol for instrument");
    const text = await fetchQuoteText([sym], "quote.latest", call);
    const m = text.match(/="([^"]*)"/);
    if (!m || !m[1]) throw mktErr("parse", "sina quote: empty payload");
    const q = parseBySymbol(sym, m[1].split(","), id, call);
    return { quotes: [q], providerTimestamp: q.providerTimestamp };
  }

  /* 批量：list= 支持逗号多码；单请求至多 batchMax（8）个代码，更多则顺序分批。
   * 每行独立解析：空串（停牌 / 代码无数据）与单项时间离群只丢该项，不让一行拖垮整批；
   * 缺失项由服务层标 missing（partial），不留伪造行。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > 32) throw mktErr("invalid_data", "sina: batch size out of range");
    const idBySymbol = Object.create(null);
    for (const id of ids) {
      const s = symbolFor(id);
      if (!s) throw mktErr("unsupported", "sina: no symbol for instrument");
      idBySymbol[s] = id;
    }
    const quotes = [];
    let latest = null;
    for (let i = 0; i < ids.length; i += PROV_SINA_BATCH_MAX) {
      const syms = ids.slice(i, i + PROV_SINA_BATCH_MAX).map((id) => symbolFor(id));
      const lines = (await fetchQuoteText(syms, "quote.batch", call)).split("\n");
      for (const rawLine of lines) {
        const m = /^var hq_str_([^="]+)="([^"]*)";?\s*$/.exec(rawLine.trim());
        if (!m || !m[2]) continue;
        const id = mktIsOwn(idBySymbol, m[1]);
        if (!id) continue;                      // 上游多回的代码不认
        let q;
        try {
          q = parseBySymbol(m[1], m[2].split(","), id, call);
        } catch (e) {
          if (e instanceof MarketError && (e.code === "parse" || e.code === "invalid_data")) continue;
          throw e;
        }
        quotes.push(q);
        if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
      }
    }
    if (!quotes.length) throw mktErr("parse", "sina batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const sym = intradaySymbolFor(id);
    if (!sym) throw mktErr("unsupported", "sina: no intraday for instrument");
    const url = "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_" + encodeURIComponent(sym) +
      "=/GlobalFuturesService.getGlobalFuturesMinLine?symbol=" + encodeURIComponent(sym);
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", headers: { "Referer": PROV_SINA_REFERER }, limitBytes: 1024 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "sina", "chart.intraday"); }
    const text = provDecode(res.bytes, call);
    const m = text.match(/=\((\{[\s\S]*\})\)/);
    if (!m) throw mktErr("parse", "sina intraday: jsonp wrapper missing");
    const parsed = provParseJson(m[1], "sina intraday JSON 解析失败");
    const rows = Array.isArray(parsed.minLine_1d) ? parsed.minLine_1d : [];
    if (!rows.length) throw mktErr("unavailable", "sina intraday: empty series", { detail: "empty-series" });
    const points = [];
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const stamp = r[r.length - 1];
      const ts = typeof stamp === "string" && stamp.length > 10 ? provParseBj(stamp.slice(0, 10), stamp.slice(11, 16)) : null;
      const price = provNum(r[1]);
      if (ts == null || price == null) continue;
      const last = points[points.length - 1];
      if (last && ts === last.timestamp) { last.price = price; continue; }   // 新浪开盘快照会重发同一分钟（2026-12-07 实测 07:01 两行）：后值覆盖；真倒挂仍交时间守卫拒绝
      points.push({ timestamp: ts, price, volume: null });   // IntradayPoint：无 OHLC
    }
    if (!points.length) throw mktErr("parse", "sina intraday: no usable rows");
    /* 时间守卫（provCheckIntradaySeries）：升序、不在未来；最新一点距今 ≤16 个自然日（序列没死）——
     * min_line_1d 是单日分时，周末与长假休市时返回的仍是最近一个交易日，照常返回。 */
    const bad = provCheckIntradaySeries(points, call.now, null);
    if (bad) throw bad;
    const want = request.params && request.params.points != null ? request.params.points : 240;
    return { points: points.slice(-want), providerTimestamp: points[points.length - 1].timestamp, warnings: [] };
  }

  /* 日K（scale=240 即日线）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym || !/^(sh|sz)\d{6}$/.test(sym)) throw mktErr("unsupported", "sina: no daily kline for instrument");
    const limit = request.params && request.params.limit != null ? request.params.limit : 120;
    const url = "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=" + encodeURIComponent(sym) +
      "&scale=240&ma=no&datalen=" + String(limit);
    let rows;
    try {
      const res = await call.transport.fetch(url, { method: "GET", headers: { "Referer": PROV_SINA_REFERER }, limitBytes: 1024 * 1024 }, call);
      rows = provParseJson(provDecodeUtf8(res.bytes), "新浪日K JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "sina", "chart.ohlc"); }
    if (!Array.isArray(rows)) throw mktErr("invalid_data", "sina kline: unexpected shape");
    const bars = provBars(rows, (r) => (r && typeof r === "object" ? [r.day, r.open, r.high, r.low, r.close, r.volume] : null), 1);
    if (!bars.length) throw mktErr("unavailable", "sina kline: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "sina: capability not declared");
  }

  return {
    id: "sina",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/03-tencent.cjs —— 腾讯源适配器（契约分册 §4.2）。
 * qt 以 ~ 分隔（实测 A 股行 381 字段）：
 *   [1]名称 [2]代码（回校验） [3]现价 [4]昨收 [5]今开 [6]成交量 [30]时间 [31]涨跌额 [32]涨跌%
 *   [30] 按家族分（2026-12-05 实测）：sh/sz 是 YYYYMMDDHHMMSS（北京时间）；hk 是 "YYYY/MM/DD HH:MM:SS"
 *   （港铁时间，与北京时间同为 UTC+8，照常解析）；us 是 "YYYY-MM-DD HH:MM:SS" 且为美东时间——不能当
 *   北京时间解，保持 null（数据时间未知，不猜）。
 *   [33]最高 [34]最低；none_match 占位行跳过。另有两族布局不同，按代码前缀分派（见下方两个解析器）：
 *   hf_ 外盘期货（逗号分隔）、wh 外汇（22 字段）。
 * 分时行 "HHMM 价格 量 额"；date 字段 YYYYMMDD 或空（盘中美股），空时兜底 qt[30] 前 10 位。
 * m5 行 [YYYYMMDDHHMM, open, close, high, low, volume, {}, 涨跌%]——close 是 [2]、
 * high 是 [3]、low 是 [4]。m5 仅 sh/sz（A 股指数 4 只）；close/volume 转 IntradayPoint +
 * mixed-interval 警告（D09：分时不是 K 线）；固定窗口 320 根，240 根窗口不被 100 截断。
 * 量单位：A 股口径=手。恒指/美指无 4h 深度窗口 → unavailable。
 * 日K fqkline/get（2026-12-05 实测）：行 [日期, 开, 收, 高, 低, 量]——第 2 位是收盘不是最高；键 day（指数无复权）。
 * 覆盖 sh/sz、hk 与美股（美股必须用带点的代码 us.DJI，不带点只给当天 1 根）；hf_ / wh 报 param error。
 * 量：A 股是手（×100 成股，与新浪同日逐根核对一致）、港股是港元成交额、美股是股。 */
"use strict";

/* 代码位回校验（防串号）：返回行的 [2] 必须与请求代码对应——sh/sz/bj、hk 去市场前缀，us 前加「.」
 * （usDJI → .DJI，2026-12-05 实测）。对不上就当这一行不是我们要的，不拿别的资产行顶替。 */
function mktTencentExpectedQtCode(sym) {
  const s = String(sym == null ? "" : sym);
  if (/^(sh|sz|bj|hk)/.test(s)) return s.slice(2);
  if (/^us/.test(s)) return "." + s.slice(2);
  return null;
}

function mktTencentParseQtTime(raw, sym) {
  const s = String(raw == null ? "" : raw).trim();
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (m) return /^hk/.test(String(sym == null ? "" : sym)) ? provParseBj(m[1] + "-" + m[2] + "-" + m[3], m[4] + ":" + m[5] + ":" + m[6]) : null;
  return provParseBjCompact(s);
}

function mktTencentParseQt(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  const expected = mktTencentExpectedQtCode(sym);
  if (expected != null && String(f[2] == null ? "" : f[2]) !== expected) return null;
  const price = provNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[4]);
  const ts = mktTencentParseQtTime(f[30], sym);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[31]) != null ? provNum(f[31]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[32]) != null ? provNum(f[32]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[5]),
    high: provNum(f[33]),
    low: provNum(f[34]),
    volume: provNum(f[6]),                          // A 股口径=手（manifest 声明）
    providerTimestamp: ts,
  });
}

/* 分时行 "0930 3657.99 3744124 6233609466.50" → 点；day 为空时由调用方兜底。 */
function mktTencentParseMinRow(row, day) {
  const parts = String(row).trim().split(/\s+/);
  if (parts.length < 2) return null;
  const hhmm = parts[0], price = provNum(parts[1]);
  if (!/^\d{4}$/.test(hhmm) || price == null) return null;
  if (!day) return null;
  const ts = provParseBj(day, hhmm.slice(0, 2) + ":" + hhmm.slice(2));
  if (ts == null) return null;
  return { timestamp: ts, price, volume: provNum(parts[2]) };
}

/* 外盘期货 hf_（逗号分隔，2026-12-05 实测）：[0]现价 [1]涨跌% [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间
 * [7]昨收 [8]今开 [12]日期 [13]名称——与新浪 hf_ 同构，只是 [1] 是涨跌% 而非昨收；[3] 同样是卖价不是今开。 */
function mktTencentParseHf(raw, instrumentId, nowMs) {
  const m = /="([^"]*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split(",");
  const price = provNum(f[0]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[7]);
  const ts = provParseBj(f[12], f[6]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[13] == null || f[13] === "" ? null : f[13],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[8]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,
    providerTimestamp: ts,
  });
}

/* 外汇 wh（~ 分隔 22 字段，2026-12-05 实测）：[1]名称 [2]代码 [3]现价 [5]时间（YYYYMMDDHHMMSS） [6]昨收
 * [7]今开 [8]最高 [9]最低 [12]涨跌额 [13]涨跌%；[4] 恒为 0 不用。比新浪 fx_s 多今开与可信的涨跌幅。 */
function mktTencentParseWh(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  if (f.length < 22) return null;
  if (String(f[2] == null ? "" : f[2]) !== String(sym == null ? "" : sym).slice(2)) return null;   // 代码位回校验
  const price = provNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[6]);
  const ts = provParseBjCompact(f[5]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[12]) != null ? provNum(f[12]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[13]) != null ? provNum(f[13]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[7]),
    high: provNum(f[8]),
    low: provNum(f[9]),
    volume: null,
    providerTimestamp: ts,
  });
}

/* 按代码族分派：hf_ 外盘期货、wh 外汇走各自的布局，其余（sh/sz/hk/us）走通用 qt。 */
function mktTencentParseRow(raw, sym, instrumentId, nowMs) {
  if (/^hf_/.test(sym)) return mktTencentParseHf(raw, instrumentId, nowMs);
  if (/^wh/.test(sym)) return mktTencentParseWh(raw, instrumentId, nowMs, sym);
  return mktTencentParseQt(raw, instrumentId, nowMs, sym);
}

function mktTencentCreate(instruments) {
  const byId = Object.create(null);
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.tencent) byId[ins.id] = ins;
  }
  const capIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.tencent) capIds.push(ins.id);
  }
  /* 日K：sh/sz/hk/us 有（fqkline/get 不认 hf_ / wh）。 */
  const ohlcIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) ohlcIds.push(id);
  }

  /* 分时只有 sh/sz/hk/us 有（minute/query 不认 hf_ / wh，2026-12-05 实测）：这两族不声明 chart.intraday，
   * 免得每问一次都打一枪空请求再回退。 */
  const minuteIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) minuteIds.push(id);
  }
  /* m5 深度窗口仅 sh/sz（A 股指数 4 只）；恒指/美指无 → 4h unavailable。 */
  const deep4h = [];
  for (const id of capIds) {
    const ins = mktIsOwn(byId, id);
    if (ins && ins.providerSymbols.tencent && /^(sh|sz)/.test(ins.providerSymbols.tencent)) deep4h.push(id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.tencent ? ins.providerSymbols.tencent : null;
  }

  const manifest = {
    id: "tencent",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.tencent,
    attribution: "腾讯财经",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, volumeUnit: { "CN": "手" } },
    capabilities: [
      { capability: "quote.latest", instrumentIds: capIds, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: capIds, quality: "live", limits: { batchMax: 32, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.intraday", instrumentIds: minuteIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"], deep4hInstrumentIds: deep4h } },
      { capability: "chart.ohlc", instrumentIds: ohlcIds, quality: "live", limits: { maxBars: 320, maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function fetchQt(symbols, call) {
    let res;
    try {
      res = await call.transport.fetch("https://qt.gtimg.cn/q=" + symbols.map(encodeURIComponent).join(","), {
        method: "GET", limitBytes: 512 * 1024,
      }, call);
    } catch (e) { throw provWrapErr(e, "tencent", "quote"); }
    return provDecode(res.bytes, call);
  }

  function parseQtBlock(text) {
    const out = [];
    for (const line of text.split(";")) {
      const codeMatch = /v_(\w+)=/.exec(line);
      if (!codeMatch) continue;
      const raw = line.trim();
      if (raw.indexOf("none_match") >= 0) continue;   // 无匹配代码的占位行跳过
      out.push({ tencentCode: codeMatch[1], raw });
    }
    return out;
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "tencent: no symbol for instrument");
    const text = await fetchQt([sym], call);
    const rows = parseQtBlock(text);
    for (const r of rows) {
      if (r.tencentCode.toLowerCase() !== sym.toLowerCase()) continue;
      const q = mktTencentParseRow(r.raw, sym, id, call.now);
      if (!q) throw mktErr("parse", "tencent quote: unparsable row");
      return { quotes: [q], providerTimestamp: q.providerTimestamp };
    }
    throw mktErr("parse", "tencent quote: row missing");
  }

  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
    if (!ids.length || ids.length > 32) throw mktErr("invalid_data", "tencent: batch size out of range");
    const symbols = [];
    for (const id of ids) {
      const s = symbolFor(id);
      if (!s) throw mktErr("unsupported", "tencent: no symbol for instrument");
      symbols.push(s);
    }
    const text = await fetchQt(symbols, call);
    const rows = parseQtBlock(text);
    const byCode = Object.create(null);
    for (const r of rows) byCode[r.tencentCode.toLowerCase()] = r.raw;
    const quotes = [];
    let latest = null;
    for (let i = 0; i < ids.length; i++) {
      const s = symbols[i].toLowerCase();
      const raw = mktIsOwn(byCode, s);
      if (!raw) continue;                            // none_match 已跳过；缺失项不留伪造行
      const q = mktTencentParseRow(raw, symbols[i], ids[i], call.now);
      if (!q) continue;
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (!quotes.length) throw mktErr("parse", "tencent batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  /* 分时 + （A 股 4h 深度）m5 close/volume 转点序列。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "tencent: no symbol for instrument");
    const range = request.params && request.params.range != null ? request.params.range : "1h";
    const want = request.params && request.params.points != null ? request.params.points : (range === "1h" ? 60 : range === "4h" ? 240 : 240);
    if (range === "4h" && deep4h.indexOf(id) < 0) {
      throw mktErr("unavailable", "tencent: 4h depth only for sh/sz", { detail: "range-unsupported" });
    }
    let body;
    try {
      const res = await call.transport.fetch("https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=" + encodeURIComponent(sym), {
        method: "GET", limitBytes: 1024 * 1024,
      }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "腾讯分时 JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "tencent", "chart.intraday"); }
    const node = body && body.data ? mktIsOwn(body.data, sym) : null;
    const rows = node && node.data && Array.isArray(node.data.data) ? node.data.data : [];
    if (!rows.length) throw mktErr("unavailable", "tencent intraday: empty series", { detail: "empty-series" });

    /* date 双形态：YYYYMMDD（A股）或空（盘中美股）；空时兜底 qt[30] 前 10 位。 */
    let day = (node.data && node.data.date != null ? String(node.data.date) : "").replace(/\//g, "-");
    if (/^\d{8}$/.test(day)) day = day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
    if (!day) {
      const qtArr = node.qt && mktIsOwn(node.qt, sym) ? node.qt[sym] : null;
      const t30 = qtArr && qtArr[30] ? String(qtArr[30]).replace(/\D/g, "").slice(0, 8) : "";
      day = t30.length === 8 ? t30.slice(0, 4) + "-" + t30.slice(4, 6) + "-" + t30.slice(6) : "";
    }
    const warnings = [];
    const points = [];
    for (const r of rows) {
      const p = mktTencentParseMinRow(r, day);
      if (p) points.push(p);
    }
    points.sort((a, b) => a.timestamp - b.timestamp);

    /* A 股 4h：用 5 分钟 K 线补深度（320 根 ≈ 11 个交易日）；close/volume 转 IntradayPoint。 */
    if (range === "4h" || range === "1d") {
      if (deep4h.indexOf(id) >= 0) {
        let m5 = null;
        try {
          const kres = await call.transport.fetch("https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=" + encodeURIComponent(sym) + ",m5,,320,1", {
            method: "GET", limitBytes: 1024 * 1024,
          }, call);
          m5 = provParseJson(provDecodeUtf8(kres.bytes), "腾讯五分钟线 JSON 解析失败");
        } catch (e) { m5 = null; }   // 分时已可用；m5 失败不致命
        if (m5) {
          const arr = m5 && m5.data && mktIsOwn(m5.data, sym) && Array.isArray(m5.data[sym].m5) ? m5.data[sym].m5 : [];
          for (const k of arr) {
            const iso = String(k[0]).replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/, "$1-$2-$3T$4:$5:00+08:00");
            const ts = Date.parse(iso);
            if (!Number.isFinite(ts)) continue;
            points.push({ timestamp: ts, price: provNum(k[2]), volume: provNum(k[5]) });   // close→price；high=[3]/low=[4] 不冒充
          }
          points.sort((a, b) => a.timestamp - b.timestamp);
          /* m5 与当日分时重叠时段去重（保留先到的分时精度） */
          const seen = Object.create(null);
          const deduped = [];
          for (const p of points) {
            if (seen[p.timestamp]) continue;
            seen[p.timestamp] = true;
            deduped.push(p);
          }
          points.length = 0;
          for (const p of deduped) points.push(p);
          warnings.push("mixed-interval");
        }
      }
    }
    if (!points.length) throw mktErr("unavailable", "tencent intraday: no usable rows", { detail: "empty-series" });
    /* 时间守卫（provCheckIntradaySeries）：全量查升序与未来；过期只针对最终返回的窗口（先截窗口再守卫）。
     * 深度窗（4h/1d）会把 320 根 m5（≈ 5–7 个 A 股交易日，跨 7–9 个自然日）并进来，逐点卡年龄会把整次
     * 查询判成 invalid_data。窗口内：最新一根距今 ≤16 个自然日（序列没死；周末与长假休市照常返回，
     * 实时性由服务层 freshness 标）；最老一根不早于「最新 − 跨度上限」（1h 窗 48h；深度窗 16 个自然日）。 */
    const out = points.slice(-want);
    const bad = provCheckIntradaySeries(points, call.now, range === "1h" ? MKT_LIMITS.intradayMaxAgeMs : MKT_LIMITS.intradayDepthSpanMs, want);
    if (bad) throw bad;
    return { points: out, providerTimestamp: points[points.length - 1].timestamp, warnings };
  }

  /* 日K（指数无复权：param 末段留空，不带 qfq）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym || !/^(sh|sz|hk|us)/.test(sym)) throw mktErr("unsupported", "tencent: no daily kline for instrument");
    const code = /^us/.test(sym) ? "us." + sym.slice(2) : sym;
    const limit = request.params && request.params.limit != null ? request.params.limit : 120;
    const url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" + encodeURIComponent(code + ",day,,," + limit + ",");
    let body;
    try {
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 1024 * 1024 }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "腾讯日K JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "tencent", "chart.ohlc"); }
    const node = body && body.data ? mktIsOwn(body.data, code) : null;
    const key = node && Array.isArray(mktIsOwn(node, "day")) ? "day" : null;   // 只认实测过的 day（指数无复权）
    if (!key) throw mktErr("unavailable", "tencent kline: empty series", { detail: "empty-series" });
    const scale = /^(sh|sz)/.test(sym) ? 100 : 1;   // A 股手 → 股
    const bars = provBars(node[key], (r) => (Array.isArray(r) ? [r[0], r[1], r[3], r[4], r[2], r[5]] : null), scale);
    if (!bars.length) throw mktErr("unavailable", "tencent kline: no usable rows", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "tencent: capability not declared");
  }

  return {
    id: "tencent",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/04-eastmoney.cjs —— 东方财富快讯源适配器（契约分册 §4.3）。
 * code !== "1" 即业务错误（带 message）；data.fastNewsList[]：summary/title、showTime
 * （北京时间串）；data.sortEnd 是下一页游标（实测 16 位纯数字），拼 URL 前先限字符集
 * （fail-closed，非法游标零请求）。无关键词搜索接口，不声明 news.search。
 * 「【」开头的重要性是启发式，importance 一律 null（不猜方向）。
 * 单页条数 = 请求的 limit（1..50，缺省 20）：上游按 pageSize 返回（2026-12-05 实测 5 / 20 / 50 条各如数），
 * 游标 sortEnd 即本页末条的 code，所以按 limit 取页后游标天然对齐，服务层不必裁。 */
"use strict";

const PROV_EM_CURSOR_RE = /^[0-9A-Za-z ._,:+-]{1,64}$/;

function mktEastmoneyCreate(instruments) {
  const manifest = {
    id: "eastmoney",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.eastmoney,
    attribution: "东方财富",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { pageSize: 20, pageSizeMax: 50, maxBodyBytes: 512 * 1024 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "news.feed") throw mktErr("unsupported", "eastmoney: capability not declared");
    /* 游标字符集白名单 fail-closed：真实 sortEnd 是纯数字串，其它字符或超长一律拒绝零请求。 */
    const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : "";
    if (cur !== "" && !PROV_EM_CURSOR_RE.test(cur)) {
      throw mktErr("invalid_data", "eastmoney: bad cursor", { detail: "bad-cursor" });
    }
    const nowMs = call.now != null ? call.now : Date.now();
    const pageSize = request.params && request.params.limit != null ? request.params.limit : 20;   // 参数已由 core 校验为 1..50
    const url = "https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=" +
      encodeURIComponent(cur) + "&pageSize=" + String(pageSize) + "&req_trace=" + String(Math.floor(nowMs));
    let body;
    try {
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 512 * 1024 }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "东财快讯 JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "eastmoney", "news.feed"); }
    if (!body || body.code !== "1" || !body.data || !Array.isArray(body.data.fastNewsList)) {
      const biz = body && body.message != null ? "：" + mktScrubText(body.message) : "";
      throw mktErr("invalid_data", "eastmoney: business error" + biz);
    }
    const items = [];
    let latest = null;
    for (const x of body.data.fastNewsList) {
      const o = x == null ? {} : x;
      const showTime = String(o.showTime == null ? "" : o.showTime);
      const ts = showTime ? provParseBj(showTime.slice(0, 10), showTime.slice(11, 16)) : null;
      const title = o.title != null ? String(o.title) : (o.summary != null ? String(o.summary) : null);
      const summary = o.summary != null ? String(o.summary) : null;
      const upstreamCode = o.code != null ? String(o.code) : null;
      const id = "eastmoney:" + (upstreamCode != null && upstreamCode !== "" ? upstreamCode : provStableHash(showTime + "|" + title));
      items.push({
        id,
        providerId: "eastmoney",
        publishedAt: ts,
        title,
        summary,
        url: null,                       // 东财接口未给外链；渲染层禁用跳转
        importance: null,                // 「【」启发式不进 importance
        tags: [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    const nextCursor = body.data.sortEnd != null ? String(body.data.sortEnd) : null;
    return {
      items,
      cursor: nextCursor,
      hasMore: items.length >= pageSize && nextCursor != null && nextCursor !== "",   // 没取满一页 = 已经到头
      providerTimestamp: latest,
    };
  }

  return {
    id: "eastmoney",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
/* providers/05-jin10.cjs —— 金十源：Streamable HTTP MCP 客户端（两层 Token 清洗保留）+
 * 数据整理 + 适配器。协议：POST initialize → 取 Mcp-Session-Id → POST
 * notifications/initialized（失败不阻塞）→ POST tools/call（回带 Session-Id）；
 * JSON-RPC 2.0；响应可能是 JSON 或 SSE（逐行 data: 前缀抽 JSON-RPC）。
 * 【未验证，待准入后真实账号校准】——测试用注入传输的合成响应覆盖 JSON/SSE 双形态。
 * 首次 tools/call 前做一次 tools/list 比对：缺工具 → unsupported + detail="tool-missing"。
 * 错误特征：额度文案 /上限|额度|调用次数/ → quota；HTTP 401/403 → auth。
 * Token 只作为 Authorization 头存在于内存；错误/日志/导出一律不含 Token。 */
"use strict";

const PROV_JIN10_REQUIRED_TOOLS = ["get_quote", "get_kline", "list_calendar", "list_flash", "search_flash"];

/* 金十每日额度用尽的报错特征（照金十参考 isQuotaError）。 */
function provIsQuotaText(msg) {
  return /上限|额度|调用次数/.test(String(msg == null ? "" : msg));
}

/* SSE 响应里抽 JSON-RPC 消息：逐行取 data: 前缀，JSON.parse 直到拿到带 result/error 的消息。 */
function provSseExtract(text) {
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^data:/.test(line)) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      const msg = JSON.parse(payload);
      if (msg && (msg.result !== undefined || msg.error !== undefined || msg.method !== undefined)) return msg;
    } catch (e) { /* 非 JSON data 行跳过 */ }
  }
  throw mktErr("parse", "jin10 SSE 响应中没有可解析的 JSON-RPC 消息");
}

/* 从响应字节抽 JSON-RPC 消息：整体是 JSON 或 SSE 两种形态。 */
function provRpcFromBytes(bytes) {
  const text = bytes == null ? "" : Buffer.from(bytes).toString("utf8");
  if (text.slice(0, 1) === "{") return provParseJson(text, "jin10 响应 JSON 解析失败");
  return provSseExtract(text);
}

/* ---------- 金十 MCP 客户端（懒连接，失败后 reset 以便下次重试） ----------
 * 第一层 Token 清洗在客户端出口：所有对外错误消息里 apiKey 原文一律替换为 "sk-…"；
 * 第二层在源适配器（两层独立，MC-PROV-14）。 */
function provJin10ClientCreate(opts) {
  const apiKey = String((opts && opts.apiKey) || "");
  const transport = opts && opts.transport;
  let sid = null;
  let ready = false;
  let toolsChecked = false;
  let connecting = null;
  let nextId = 1;

  function scrubText(text) {
    const s = String(text == null ? "" : text);
    if (!apiKey || s.indexOf(apiKey) < 0) return s;
    return s.split(apiKey).join("sk-\u2026");
  }
  function scrubErr(e) {
    if (e && typeof e.message === "string") {
      const s = scrubText(e.message);
      if (s !== e.message) { try { e.message = s; } catch (err) { /* message 只读时放弃 */ } }
    }
    return e;
  }

  function reset() { sid = null; ready = false; toolsChecked = false; connecting = null; }

  function post(body, call) {
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "Authorization": "Bearer " + apiKey,
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    return transport.fetch(MARKET_JIN10_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      limitBytes: 1024 * 1024,
    }, call);
  }

  function rpcErrMessage(err) {
    const m = scrubText(err && err.message ? String(err.message) : String(err));
    return m.length > 120 ? m.slice(0, 120) + "\u2026" : m;
  }

  async function ensureSession(call) {
    if (ready) return;
    if (!apiKey) throw mktErr("unconfigured", "未配置 jin10 Token");
    if (!connecting) {
      connecting = (async () => {
        const res = await post({
          jsonrpc: "2.0", id: nextId++, method: "initialize",
          params: {
            protocolVersion: "2025-03-26", capabilities: {},
            clientInfo: { name: "zcode-market-engine", version: "1.0.0" },
          },
        }, call).catch((e) => { throw scrubErr(e); });
        let msg;
        try { msg = provRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
        if (msg.error) throw mktErr("invalid_data", "jin10 initialize 失败: " + rpcErrMessage(msg.error));
        const sidHeader = res.headers && (res.headers["mcp-session-id"] != null ? res.headers["mcp-session-id"] : res.headers["Mcp-Session-Id"]);
        sid = sidHeader != null ? String(sidHeader) : null;
        /* notifications/initialized：无 id 通知；202/200 即可，失败不阻塞 */
        try { await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, call); } catch (e) { /* 忽略 */ }
        ready = true;
      })().catch((e) => { reset(); throw e; });
    }
    try { await connecting; connecting = null; } catch (e) { connecting = null; throw e; }
  }

  /* 首次 tools/call 前做一次 tools/list 比对：README/参考实现的工具名不作权威。 */
  async function ensureTools(call) {
    if (toolsChecked) return;
    const res = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} }, call).catch((e) => { throw scrubErr(e); });
    let msg;
    try { msg = provRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
    if (msg.error) throw mktErr("invalid_data", "jin10 tools/list 失败: " + rpcErrMessage(msg.error));
    const tools = msg.result && Array.isArray(msg.result.tools) ? msg.result.tools : [];
    const names = [];
    for (const t of tools) if (t && typeof t.name === "string") names.push(t.name);
    for (const required of PROV_JIN10_REQUIRED_TOOLS) {
      if (names.indexOf(required) < 0) {
        throw mktErr("unsupported", "jin10 tool missing: " + required, { detail: "tool-missing" });
      }
    }
    toolsChecked = true;
  }

  async function call(tool, args, call) {
    await ensureSession(call);
    await ensureTools(call);
    
    let res;
    try {
      res = await post({
        jsonrpc: "2.0", id: nextId++, method: "tools/call",
        params: { name: tool, arguments: args || {} },
      }, call);
    } catch (e) {
      reset();   // 连接可能已失效，下次重连
      throw scrubErr(e);
    }
    let msg;
    try { msg = provRpcFromBytes(res.bytes); } catch (e) { reset(); throw scrubErr(e); }
    if (msg.error) { reset(); throw mktErr("invalid_data", "jin10 " + tool + " 调用失败: " + rpcErrMessage(msg.error)); }
    const result = msg.result || {};
    const content = Array.isArray(result.content) ? result.content : [];
    let text = "";
    for (const c of content) {
      if (c && c.type === "text" && typeof c.text === "string") { text = c.text; break; }
    }
    if (result.isError) throw mktErr("invalid_data", "jin10 " + tool + " 返回错误: " + scrubText(text.slice(0, 120) || "unknown"));
    let payload;
    try { payload = provParseJson(text, "jin10 " + tool + " 返回异常"); } catch (e) { throw scrubErr(e); }
    if (payload.status !== 200) throw mktErr("invalid_data", "jin10 " + tool + " 上游错误: " + scrubText(payload.message != null ? payload.message : payload.status));
    return payload.data;
  }

  return {
    call,
    reset,
    close: async () => { reset(); },
    /* 测试钩子：探测 tools/list 是否已通过（不外发任何数据） */
    isReady() { return ready && toolsChecked; },
  };
}

/* ---------- 金十源适配器（manifest 声明 + execute 统一签名） ---------- */

function mktJin10SourceCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.jin10) byId[ins.id] = ins;
  }
  const allIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.jin10) allIds.push(ins.id);
  }
  /* 每实例唯一用户档 Token（setCredential 注入；替换即整体重建客户端） */
  let client = null;
  let clientKey = "";

  function clientFor(call) {
    const key = String((call && call.credential) || "");
    if (!client || clientKey !== key) {
      client = provJin10ClientCreate({ apiKey: key, transport: call.transport });
      clientKey = key;
    }
    return client;
  }

  const manifest = {
    id: "jin10",
    version: "2026.12",
    authType: "bearer",
    priority: PROV_DEFAULT_PRIORITY.jin10,
    attribution: "金十数据",
    admission: "APPROVED",   /* 2026-12-07 用户自备 Token 模式准入（登记表 01-admission.cjs 同步；needsCredential 挡未设 Token 的源） */
    rateLimit: { kind: "daily-tool-quota", verified: false },
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "chart.intraday", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
    ],
  };

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.jin10 ? ins.providerSymbols.jin10 : null;
  }

  function toQuote(id, d, nowMs) {
    const o = d == null ? {} : d;
    const price = provNum(o.close);
    if (price == null) throw mktErr("invalid_data", "jin10 quote: no close");
    const ts = provParseBj(String(o.time == null ? "" : o.time).slice(0, 10), String(o.time == null ? "" : o.time).slice(11, 16));
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    return provQuote({
      instrumentId: id,
      name: o.name == null ? null : String(o.name),
      price,
      change: provNum(o.ups_price),
      changePercent: provNum(o.ups_percent),
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: null,            // 上游无昨收字段：null，不由 change 反推
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
  }

  /* get_kline：time 是终点、往前取、降序返回；引擎归一为升序。count 合法域 1–100，
   * 自源内钳位；翻页按 100 根/页由服务层调度。 */
  function toPoints(d) {
    const rows = d && Array.isArray(d.klines) ? d.klines : [];
    if (!rows.length) throw mktErr("unavailable", "jin10 kline: empty", { detail: "empty-series" });
    const points = [];
    for (const r of rows) {
      const o = r == null ? {} : r;
      let ts = provNum(o.time);
      if (ts != null && ts < 1e12) ts = ts * 1000;   // 金十 time 秒级 → 引擎内部 ms
      ts = ts == null ? null : Math.floor(ts);
      const price = provNum(o.close);
      if (ts == null || price == null) continue;
      points.push({ timestamp: ts, price, volume: provNum(o.volume) });
    }
    points.sort((a, b) => a.timestamp - b.timestamp);
    return points;
  }

  function toEvents(rows) {
    const events = [];
    let latest = null;
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const pubTime = String(o.pub_time == null ? "" : o.pub_time);
      const ts = pubTime ? provParseBj(pubTime.slice(0, 10), pubTime.slice(11, 16)) : null;
      const title = o.title == null ? null : String(o.title);
      const star = provNum(o.star);
      const affectTxt = o.affect_txt == null ? null : String(o.affect_txt);   // 上游方向文案：利多/利好 → bullish，利空 → bearish，其余不猜
      const affect = affectTxt === "利多" || affectTxt === "利好" ? "bullish"
        : (affectTxt === "利空" ? "bearish" : null);
      events.push({
        id: "jin10:" + provStableHash(pubTime + "|" + title),   // 上游无 id：稳定哈希
        sourceId: "jin10",
        scheduledAt: ts,
        timezone: "Asia/Shanghai",
        title,
        importance: star != null && star >= 1 && star <= 5 ? star : null,   // 金十 star 1–5 直通
        actual: o.actual == null ? null : String(o.actual),
        forecast: o.consensus == null ? null : String(o.consensus),
        previous: o.previous == null ? null : String(o.previous),
        unit: null,
        status: o.actual != null ? "released" : "scheduled",
        affect,
        updatedAt: null,
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    return { events, providerTimestamp: latest };
  }

  function toFlashItems(rows, keyword) {
    const items = [];
    let latest = null;
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const time = String(o.time == null ? "" : o.time);
      let ts = Date.parse(time);
      if (!Number.isFinite(ts)) ts = provParseBj(time.slice(0, 10), time.slice(11, 16));
      if (!Number.isFinite(ts)) ts = null;
      const content = o.content == null ? "" : String(o.content);
      const title = o.title != null ? String(o.title) : (content.length > 60 ? content.slice(0, 60) : content);
      items.push({
        id: "jin10:" + provStableHash(time + "|" + content),
        providerId: "jin10",
        publishedAt: ts,               // 真实时间未知不伪造（null）
        title,
        summary: content,
        url: o.url != null && o.url !== "" ? String(o.url) : null,
        importance: provNum(o.star),
        tags: keyword != null ? ["search"] : [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    return { items, providerTimestamp: latest };
  }

  async function execute(request, call) {
    const cap = request.capability;
    const c = clientFor(call);
    const mapErr = (e) => {
      /* 第二层 Token 清洗（源适配器出口；与客户端出口相互独立） */
      if (e && typeof e.message === "string") {
        const key = String(call.credential || "");
        if (key && e.message.indexOf(key) >= 0) {
          try { e.message = e.message.split(key).join("sk-\u2026"); } catch (err) { /* 只读放弃 */ }
        }
      }
      if (e instanceof MarketError) {
        if (e.httpStatus === 401 || e.httpStatus === 403) return mktErr("auth", "jin10 认证失败：Token 无效或无权限", { httpStatus: e.httpStatus });
        if (provIsQuotaText(e.message)) return mktErr("quota", "jin10 额度用尽");
        return e;
      }
      if (e && e.code === "cancelled") return mktErr("cancelled");
      return mktErr("network", "jin10 " + cap + " request failed");
    };
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const code = symbolFor(id);
        if (!code) throw mktErr("unsupported", "jin10: no symbol for instrument");
        const d = await c.call("get_quote", { code }, call);
        const q = toQuote(id, d, call.now);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "chart.intraday") {
        const id = request.instrumentId;
        const code = symbolFor(id);
        if (!code) throw mktErr("unsupported", "jin10: no symbol for instrument");
        /* get_kline 的 count 合法域是 1–100（超出自源内钳位）；time 是终点、往前取、降序
         * 返回——引擎归一为升序并按 100 根/页翻页补齐（MC-PROV-13）。 */
        const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
        let collected = [];
        let timeCursor;
        const maxPages = Math.min(5, Math.ceil(want / 100));
        for (let page = 0; page < maxPages; page++) {
          const args = page === 0 ? { code, count: Math.min(100, want) } : { code, count: 100, time: timeCursor };
          const d = await c.call("get_kline", args, call);
          const pagePoints = toPoints(d);
          for (const p of pagePoints) collected.push(p);
          collected.sort((a, b) => a.timestamp - b.timestamp);
          const deduped = [];
          const seen = Object.create(null);
          for (const p of collected) {
            if (seen[p.timestamp]) continue;
            seen[p.timestamp] = true;
            deduped.push(p);
          }
          collected = deduped;
          if (collected.length >= want) break;
          /* get_kline 的 time 参数是秒级终点：翻页游标 = 上一页最旧点（ms）换算秒 − 1 */
          timeCursor = Math.floor(collected[0].timestamp / 1000) - 1;
        }
        const points = collected.slice(-want);
        /* 时间守卫（provCheckIntradaySeries）：升序、不在未来；最新一点距今 ≤16 个自然日（序列没死）；
         * 返回窗口内最老一点不早于「最新 − 16 个自然日」。翻页并入的历史点不逐点卡年龄。 */
        const bad = provCheckIntradaySeries(collected, call.now, MKT_LIMITS.intradayDepthSpanMs, want);
        if (bad) throw bad;
        return { points, providerTimestamp: points.length ? points[points.length - 1].timestamp : null, warnings: [] };
      }
      if (cap === "calendar.economic") {
        const d = await c.call("list_calendar", {}, call);
        const out = toEvents(d);
        return { events: out.events, providerTimestamp: out.providerTimestamp };
      }
      if (cap === "news.feed") {
        const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : null;
        const d = await c.call("list_flash", cur ? { cursor: cur } : {}, call);
        const o = d == null ? {} : d;
        const out = toFlashItems(Array.isArray(o.items) ? o.items : [], null);
        return {
          items: out.items,
          cursor: o.next_cursor != null && o.next_cursor !== "" ? String(o.next_cursor) : null,
          hasMore: !!(o.has_more),
          providerTimestamp: out.providerTimestamp,
        };
      }
      if (cap === "news.search") {
        const kw = request.params && request.params.keyword != null ? String(request.params.keyword) : "";
        if (!kw) throw mktErr("invalid_data", "jin10 search: empty keyword");
        const d = await c.call("search_flash", { keyword: kw }, call);
        const rows = Array.isArray(d) ? d : (d && Array.isArray(d.items) ? d.items : []);
        const out = toFlashItems(rows, kw);
        return { items: out.items, cursor: null, hasMore: false, providerTimestamp: out.providerTimestamp };
      }
      throw mktErr("unsupported", "jin10: capability not declared");
    } catch (e) {
      throw mapErr(e);
    }
  }

  return {
    id: "jin10",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* services/00-cache.cjs —— L1 SingleFlight、L2 TTL+LRU（字节记账）、last-good 双桶。
 * 不发请求、不定时清理（过期在读路径惰性淘汰）。
 * L2 三桶上限来自总纲 §6；字节记账按 Buffer.byteLength(JSON.stringify(entry))；
 * L2 + last-good 合计 > 5MB 时先驱 L2（最久未触达），仍超限再驱 last-good——
 * 保底数据比可再取的新鲜缓存更该留（引擎分册 §2.2）。 */
"use strict";

function mktCreateFlights() {
  const inflight = new Map();
  function merge(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try { return await fn(); } finally {
        /* 只清自己：代际 fence 后新请求的合并键不被旧代结算误删（M17g 语义） */
        if (inflight.get(key) === p) inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }
  return {
    merge,
    has(key) { return inflight.has(key); },
    size() { return inflight.size; },
    clear() { inflight.clear(); },
  };
}

function mktCreateCache(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const buckets = { quote: new Map(), intraday: new Map(), ohlc: new Map(), calendar: new Map(), news: new Map() };   // 日 K 独立成桶（2026-12-05）：键含 limit、档位多，不挤占分时
  const lastGood = new Map();   // "capability|instrumentId" → {data, timing, generation, lastTouch, bytes}
  let totalBytes = 0;

  function bucketMax(name) {
    const v = mktIsOwn(MKT_LIMITS.l2Max, name);
    return v == null ? 4 : v;
  }

  function get(bucket, key, ttlMs) {
    const b = buckets[bucket];
    if (!b) return null;
    const e = b.get(key);
    if (!e) return null;
    const t = now();
    if (t - e.fetchedAt >= ttlMs) { b.delete(key); totalBytes -= e.bytes; return null; }   // 惰性淘汰
    e.lastTouch = t;   // LRU：读命中触达
    return e;
  }

  function set(bucket, key, value, fetchedAt) {
    const b = buckets[bucket];
    if (!b) return;
    const old = b.get(key);
    if (old) { totalBytes -= old.bytes; b.delete(key); }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(value)); } catch (e) { bytes = 0; }
    const entry = { key, value, fetchedAt, bytes, lastTouch: now() };
    b.set(key, entry);
    totalBytes += bytes;
    /* 桶内 LRU：驱逐最久未触达（区别旧草案的「最旧 at」） */
    while (b.size > bucketMax(bucket)) {
      let oldestKey = null, oldestTouch = Infinity;
      for (const [k, e] of b) { if (e.lastTouch < oldestTouch) { oldestTouch = e.lastTouch; oldestKey = k; } }
      if (oldestKey == null) break;
      totalBytes -= b.get(oldestKey).bytes;
      b.delete(oldestKey);
    }
    enforceBudget();
  }

  function getLastGood(key) {
    return lastGood.get(key) || null;
  }

  function setLastGood(key, payload) {
    const old = lastGood.get(key);
    if (old) { totalBytes -= old.bytes; lastGood.delete(key); }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(payload)); } catch (e) { bytes = 0; }
    lastGood.set(key, { data: payload.data, timing: payload.timing, generation: payload.generation, providerId: payload.providerId || null, lastTouch: now(), bytes });
    totalBytes += bytes;
    enforceBudget();
  }

  function clearLastGoodKey(key) {
    const e = lastGood.get(key);
    if (e) { totalBytes -= e.bytes; lastGood.delete(key); }
  }

  /* 字节记账超限：先淘汰 L2（最久未触达），再淘汰 last-good（最久未触达）。 */
  function enforceBudget() {
    if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) return;
    const l2 = [];
    for (const name of Object.keys(buckets)) {
      for (const [k, e] of buckets[name]) l2.push({ name, k, e });
    }
    l2.sort((a, b) => a.e.lastTouch - b.e.lastTouch);
    for (const item of l2) {
      if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) break;
      totalBytes -= item.e.bytes;
      buckets[item.name].delete(item.k);
    }
    if (totalBytes > MKT_LIMITS.memoryBudgetBytes) {
      const lg = [];
      for (const [k, e] of lastGood) lg.push({ k, e });
      lg.sort((a, b) => a.e.lastTouch - b.e.lastTouch);
      for (const item of lg) {
        if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) break;
        totalBytes -= item.e.bytes;
        lastGood.delete(item.k);
      }
    }
  }

  function clear() {
    for (const name of Object.keys(buckets)) buckets[name].clear();
    lastGood.clear();
    totalBytes = 0;
  }

  return {
    get, set,
    getLastGood, setLastGood, clearLastGoodKey,
    clear,
    bytesUsed() { return totalBytes; },
    sizes() {
      const out = {};
      for (const name of Object.keys(buckets)) out[name] = buckets[name].size;
      out.lastGood = lastGood.size;
      return out;
    },
  };
}
/* services/01-breaker.cjs —— 三态熔断（移植 DSA CircuitBreaker，键扩维）。
 * 键 = (providerId, capability, market, credentialProfile)。
 * 状态机：CLOSED --连续 3 次瞬时失败--> OPEN --冷却到期--> 放行单探针 --探针成功(计第 1 次
 * 有效结果)--> PROBING --再 1 次有效结果（稳定期共 2 次）--> CLOSED；探针或 PROBING 任何
 * 失败/超时/取消 --> OPEN（冷却继续按阶梯增长）。
 * 瞬时失败 = timeout/network/http/parse/invalid_data；unsupported/unconfigured/budget/
 * cancelled 不计；auth/quota/rate_limit 走各自冻结。
 * 冷却 60s 起，每次开闸 ×2 上限 30min，加有界抖动 jitter()×0.1×cooldown（测试注入 0 复现）。
 * 半开探针有租期（probeLeaseMs）：gate 放行探针后路由器提前退出又不回写时，超期重新放行探针——
 * 不计失败、不升冷却（那不是数据源的错）；路由器在 gate 之后的提前退出路径另会主动 releaseProbe。
 * auth 冻结到凭据变更；quota 暂停到明确恢复（无自动换日解锁）；rate_limit 冻结到
 * Retry-After（缺省 60s），到期自动回 CLOSED 并清计数。 */
"use strict";

const SVC_TRANSIENT_CODES = ["timeout", "network", "http", "parse", "invalid_data"];

function mktBreakerKey(providerId, capability, market, profile) {
  return providerId + "|" + capability + "|" + (market || "global") + "|" + (profile || "anon");
}

function mktCreateBreaker(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const jitter = opts && typeof opts.jitter === "function" ? opts.jitter : Math.random;
  const states = new Map();

  function st(key) {
    let v = states.get(key);
    if (!v) {
      v = { state: "closed", failures: 0, cooldownMs: 0, openUntil: 0, probe: false, probeAt: 0, stable: 0, freeze: null, freezeUntil: 0 };
      states.set(key, v);
    }
    return v;
  }

  function resetToClosed(v) {
    v.state = "closed"; v.failures = 0; v.stable = 0; v.probe = false; v.probeAt = 0; v.openUntil = 0;
    v.cooldownMs = 0;
  }

  function toOpen(v) {
    v.cooldownMs = v.cooldownMs
      ? Math.min(MKT_LIMITS.breaker.cooldownMaxMs, v.cooldownMs * 2)
      : MKT_LIMITS.breaker.cooldownBaseMs;
    let cd = v.cooldownMs;
    const j = jitter();
    if (j > 0) cd = Math.round(cd * (1 + j * MKT_LIMITS.breaker.jitterFraction));
    v.state = "open";
    v.openUntil = now() + cd;
    v.probe = false;
    v.stable = 0;
    v.failures = 0;
  }

  /* 请求闸门：返回 {allowed:true, probe?} 或 {allowed:false, detail, openUntil?, retryAt?} */
  function gate(key) {
    const v = st(key);
    const t = now();
    if (v.freeze === "auth") return { allowed: false, detail: "auth-frozen" };
    if (v.freeze === "quota") return { allowed: false, detail: "quota-paused" };
    if (v.freeze === "rate") {
      if (t < v.freezeUntil) return { allowed: false, detail: "rate-limit", retryAt: v.freezeUntil };
      v.freeze = null; v.freezeUntil = 0; v.failures = 0;   // 到期自动回 CLOSED 计数清零
    }
    if (v.state === "open") {
      if (t < v.openUntil) return { allowed: false, detail: "circuit-open", openUntil: v.openUntil };
      v.state = "probing"; v.probe = true; v.probeAt = t; v.stable = 0;   // HALF_OPEN 只放行一个探针
      return { allowed: true, probe: true };
    }
    if (v.state === "probing") {
      if (v.probe) {
        /* 探针在途 → 其余请求不并发探测。探针租期：放行后超过 probeLeaseMs 仍没有回写，说明路由器在 gate 与
         * record 之间提前退出且没归还槽位（实测会永久 probeBusy）——按「探针丢失」处理：不计失败、不升冷却，
         * 直接重新放行一个探针。 */
        if (t - v.probeAt < MKT_LIMITS.breaker.probeLeaseMs) return { allowed: false, detail: "circuit-open", probeBusy: true };
        v.probeAt = t; v.stable = 0;
        return { allowed: true, probe: true, probeLost: true };
      }
      /* 探针已成功（稳定期）→ 放行常规请求（其结果计第 2 次有效结果，成功即 CLOSED、失败回 OPEN）。 */
      return { allowed: true };
    }
    return { allowed: true };
  }

  /* 路由器在 gate 放行探针之后、发起之前就退出（凭据缺失 / 预算 / deadline / 取消 / 所有权自证不过）：把探针
   * 槽位还回去——不计失败、不升冷却，回到「冷却已到期的 OPEN」，下一次 gate 重新放行一个探针。 */
  function releaseProbe(key) {
    const v = st(key);
    if (v.state !== "probing" || !v.probe) return false;
    v.state = "open"; v.openUntil = now(); v.probe = false; v.stable = 0;
    return true;
  }

  function recordSuccess(key) {
    const v = st(key);
    if (v.state === "probing") {
      v.stable++;          // 探针成功计第 1 次有效结果
      v.probe = false;     // 稳定期放行常规请求
      if (v.stable >= 2) resetToClosed(v);   // 再 1 次有效结果（共 2 次）→ CLOSED
      return;
    }
    resetToClosed(v);
  }

  function recordFailure(key, code, extra) {
    const v = st(key);
    if (code === "auth") { v.freeze = "auth"; v.probe = false; v.state = "closed"; v.failures = 0; return; }
    if (code === "quota") { v.freeze = "quota"; v.probe = false; v.state = "closed"; v.failures = 0; return; }
    if (code === "rate_limit") {
      const wait = extra && extra.retryAfterMs != null ? Math.max(0, extra.retryAfterMs) : MKT_LIMITS.rateLimitDefaultMs;
      v.freeze = "rate"; v.freezeUntil = now() + wait; v.probe = false;
      return;
    }
    if (SVC_TRANSIENT_CODES.indexOf(code) < 0) return;   // unsupported/unconfigured/budget/cancelled 不计
    if (v.state === "probing") { toOpen(v); return; }    // 稳定期失败 → OPEN（冷却阶梯继续）
    v.failures++;
    if (v.failures >= MKT_LIMITS.breaker.failureThreshold) toOpen(v);
  }

  /* 超时/取消在稳定期的转回 OPEN（DSA record_inconclusive 语义）。 */
  function recordInconclusive(key) {
    const v = st(key);
    if (v.state === "probing") toOpen(v);
  }

  /* 凭据变更 / probe 动作：解除该凭据档的 auth/quota 冻结。 */
  function resumeProfile(profile) {
    const suffix = "|" + (profile || "anon");
    for (const [key, v] of states) {
      if (key.endsWith(suffix) && (v.freeze === "auth" || v.freeze === "quota")) {
        v.freeze = null; v.freezeUntil = 0;
      }
    }
  }

  function clear() { states.clear(); }

  function snapshotFor(key) {
    const v = states.get(key);
    if (!v) return { state: "closed", openUntil: null, halfOpenProbe: false, freeze: null };
    return {
      state: v.freeze === "auth" ? "frozen-auth" : v.freeze === "quota" ? "frozen-quota" : v.freeze === "rate" ? "frozen-rate" : v.state,
      openUntil: v.state === "open" && v.openUntil > now() ? v.openUntil : null,
      halfOpenProbe: v.probe,
      freeze: v.freeze,
    };
  }

  /* 键以 prefix 开头的全部状态快照（只读，不建状态）。熔断键带 market 维之后，健康快照按
   * (providerId, capability) 聚合要跨市场看。 */
  function snapshotsWithPrefix(prefix) {
    const out = [];
    for (const key of states.keys()) if (key.indexOf(prefix) === 0) out.push(snapshotFor(key));
    return out;
  }

  return { gate, recordSuccess, recordFailure, recordInconclusive, releaseProbe, resumeProfile, clear, snapshotFor, snapshotsWithPrefix };
}
/* services/02-budget.cjs —— 本地日预算：按真实出网 HTTP 计（ADR D22，2026-12-06 修订——
 * 每次真实 HTTP 发起前经 charge() 检查+占用，含重定向跳与数据源内部翻页；count() 保留供
 * 快照恢复与测试灌数）。键 = (provider × capability × UTC+8 日)；换日锚点 UTC+8 自然日 0 点
 * （旧实现语义保留；金十真实 reset 规则取得后以准入记录更新）。超限静默让位（budget 错误
 * 不外显为失败）。换凭据不清零；持久化 deps.budgetStore 可选 {load, save}（A 阶段默认内存，
 * 不落盘）。不查询服务端余额。 */
"use strict";

function mktCreateBudget(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const store = opts && opts.budgetStore && typeof opts.budgetStore === "object" ? opts.budgetStore : null;
  const counts = new Map();   // "provider|capability|day" → n
  let globalDay = null;
  let globalCount = 0;
  let loaded = false;

  function bjDayOf(ms) {
    return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 10);
  }

  /* 换日锚点只前进不后退：系统时钟回拨到前一天时继续按已记的那一天计数，否则当日预算会被清零重计。 */
  function day() {
    const d = bjDayOf(now());
    if (globalDay != null && d < globalDay) return globalDay;
    if (d !== globalDay) { globalDay = d; globalCount = 0; prune(d); }
    return d;
  }

  function prune(today) {
    if (counts.size < 256) return;
    for (const k of Array.from(counts.keys())) {
      if (k.slice(k.length - 10) !== today) counts.delete(k);
    }
  }

  /* 金十按工具日额度（报价 50 / 分时 30 / 搜索 30；日历与快讯无可替代能力不设预算）；
   * 免费源每能力 3000。返回 null 表示该能力不设本地预算。 */
  function limitOf(providerId, capability) {
    if (providerId === "jin10") return mktIsOwn(MKT_DAILY_BUDGET.jin10, capability);
    return MKT_DAILY_BUDGET.freePerCapability;
  }

  function hasHeadroom(providerId, capability) {
    const d = day();
    if (globalCount >= MKT_DAILY_BUDGET.global) return false;
    const limit = limitOf(providerId, capability);
    if (limit == null) return true;
    return (counts.get(providerId + "|" + capability + "|" + d) || 0) < limit;
  }

  /* 发起即计：进入候选链的实际请求（含注定失败的）。 */
  function count(providerId, capability) {
    const d = day();
    globalCount++;
    const limit = limitOf(providerId, capability);
    if (limit != null) {
      const k = providerId + "|" + capability + "|" + d;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    persist();
    return { day: d };
  }

  /* 检查+占用同一段同步代码（ADR D22 §2.8）：每次真实 HTTP 发起前调用；
   * 有余量才计数并返回 true，无余量不计数返回 false（该 HTTP 不发起）。
   * 与「先看余量、发起才计数」的两段式不同，这里没有跨 await 的窗口，无并发超发。 */
  function charge(providerId, capability) {
    if (!hasHeadroom(providerId, capability)) return false;
    count(providerId, capability);
    return true;
  }

  function usageOf(providerId) {
    const d = day();
    const out = {};
    let used = 0;
    for (const [k, n] of counts) {
      const parts = k.split("|");
      if (parts[0] === providerId && parts[2] === d) { out[parts[1]] = n; used += n; }
    }
    return { day: d, counts: out, used };
  }

  function totalUsed() {
    day();
    return globalCount;
  }

  function snapshot() {
    const providers = {};
    for (const [k, n] of counts) providers[k] = n;
    return { day: globalDay, global: globalCount, providers };
  }

  function apply(s) {
    if (!s || typeof s !== "object") return;
    if (typeof s.day !== "string" || s.day !== bjDayOf(now())) return;   // 旧日计数直接作废
    globalDay = s.day;
    globalCount = typeof s.global === "number" && Number.isSafeInteger(s.global) && s.global >= 0 ? s.global : 0;
    if (s.providers && typeof s.providers === "object") {
      for (const k of Object.keys(s.providers)) {
        const n = Number(s.providers[k]);
        if (Number.isSafeInteger(n) && n >= 0 && /^[A-Za-z0-9_.:-]+\|[A-Za-z0-9_.:-]+\|\d{4}-\d{2}-\d{2}$/.test(k)) {
          counts.set(k, n);
        }
      }
    }
  }

  function load() {
    if (loaded || !store || typeof store.load !== "function") return;
    loaded = true;
    try {
      const r = store.load();
      if (r && typeof r.then === "function") r.then(apply).catch(() => { /* 持久化失败不阻塞 */ });
      else apply(r);
    } catch (e) { /* 自吞 */ }
  }

  function persist() {
    if (!store || typeof store.save !== "function") return;
    try {
      const r = store.save(snapshot());
      if (r && typeof r.catch === "function") r.catch(() => { /* 自吞 */ });
    } catch (e) { /* 自吞 */ }
  }

  return { limitOf, hasHeadroom, charge, count, usageOf, totalUsed, load, snapshot };
}
/* services/03-scheduler.cjs —— 需求租约、自续约定时器、优先级、并发闸、deadline、降频。
 * - 自续约定时器：所有周期行为在 tick 结算后 setTimeout 续约；没有 per-subscriber
 *   setInterval（D15）；disable()/dispose() 同步清空待触发定时器。
 * - 需求租约：demand.expiresAt 过期即回收；unsubscribe 立即回收；订阅数 ≤64。
 * - 优先级：priority=0（前台）先于 1（后台）；并发闸内交替放行避免后台饥饿。
 * - 并发闸：全局 4、单源 2，覆盖 UI / 手动刷新（MCP 消费方已移除）。
 * - 降频：hidden 暂停；background TTL×4；同一资产连续 3 次刷新 providerTimestamp 无前进
 *   → 间隔 ×2，上限 15min，恢复前进立即还原。
 * - 睡眠恢复：时钟跳变 >60s 后合并到期排程为一次，不补发积压。 */
"use strict";

/* 并发闸（全局 4 / 单源 2）：acquire 返回 Promise<{ok:true} | {ok:false, reason}>；
 * release 唤醒下一个等待者。优先级：前台优先，但每两次放行至少让一次给后台（避免饥饿）。
 * ADR D22（2026-12-06）：
 * - 队列硬上限 MKT_LIMITS.queueMax（64）：满时新请求即时 {ok:false, reason:"queue-full"}，不入队无限等；
 * - waiter 可取消、有绝对到期：携带 deadlineAt 与 AbortSignal，等待期间取消/到点即从队列移除并
 *   即时结算（reason "cancelled" / "deadline"），不得等闸位腾出才结算；
 * - 到期定时器结算后一律清理并 unref，不留挂起句柄。 */
function mktCreateGates(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const globalLimit = MKT_LIMITS.concurrency.global;
  const perProviderLimit = MKT_LIMITS.concurrency.perProvider;
  let globalUsed = 0;
  const perProvider = new Map();
  const waiters = [];
  let lastWakeWasForeground = false;

  /* 从队列移除一个 waiter：清到期定时器与取消监听；返回 false 表示已不在队列（已结算/已放行）。 */
  function dropWaiter(w) {
    const i = waiters.indexOf(w);
    if (i < 0) return false;
    waiters.splice(i, 1);
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (w.signal && w.onAbort) {
      try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
      w.onAbort = null;
    }
    return true;
  }

  function settleWaiter(w, result) {
    if (!dropWaiter(w)) return;
    try { w.resolve(result); } catch (e) { /* 自吞 */ }
  }

  function pump() {
    while (globalUsed < globalLimit && waiters.length) {
      /* 只考虑「该源还有空位」的等待者；优先级：前台优先，但每两次放行至少让一次给后台。 */
      const eligible = [];
      for (let i = 0; i < waiters.length; i++) {
        if ((perProvider.get(waiters[i].providerId) || 0) < perProviderLimit) eligible.push(i);
      }
      if (!eligible.length) break;
      const hiList = eligible.filter((i) => waiters[i].priority === 0);
      const bgList = eligible.filter((i) => waiters[i].priority === 1);
      let idx;
      if (hiList.length && bgList.length) idx = lastWakeWasForeground ? bgList[0] : hiList[0];
      else if (hiList.length) idx = hiList[0];
      else idx = bgList[0];
      lastWakeWasForeground = waiters[idx].priority === 0;
      const w = waiters.splice(idx, 1)[0];
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
        w.onAbort = null;
      }
      globalUsed++;
      perProvider.set(w.providerId, (perProvider.get(w.providerId) || 0) + 1);
      try { w.resolve({ ok: true }); } catch (e) { /* 自吞 */ }
    }
  }

  function acquire(providerId, priority, waiterOpts) {
    const wo = waiterOpts == null ? {} : waiterOpts;
    return new Promise((resolve) => {
      /* 已取消的 signal：不入队，立即结算。 */
      if (wo.signal && wo.signal.aborted) { resolve({ ok: false, reason: "cancelled" }); return; }
      /* 队列硬上限（ADR D22）：满即拒，不计诊断以外的代价。 */
      if (waiters.length >= MKT_LIMITS.queueMax) { resolve({ ok: false, reason: "queue-full" }); return; }
      const w = { providerId, priority: priority === 1 ? 1 : 0, resolve, signal: wo.signal || null, deadlineAt: wo.deadlineAt != null ? wo.deadlineAt : null, timer: null, onAbort: null };
      waiters.push(w);
      if (wo.signal) {
        w.onAbort = () => settleWaiter(w, { ok: false, reason: "cancelled" });
        wo.signal.addEventListener("abort", w.onAbort, { once: true });
      }
      if (w.deadlineAt != null) {
        /* 绝对到期：到点即从队列移除并结算，不等闸位；结算后定时器清理。 */
        w.timer = setTimeout(() => settleWaiter(w, { ok: false, reason: "deadline" }), Math.max(0, w.deadlineAt - now()));
        if (w.timer && typeof w.timer.unref === "function") w.timer.unref();
      }
      pump();
    });
  }

  function release(providerId) {
    const n = perProvider.get(providerId) || 0;
    if (n > 0) perProvider.set(providerId, n - 1); else perProvider.set(providerId, 0);
    if (globalUsed > 0) globalUsed--;
    pump();
  }

  /* 停用：放行全部等待者（它们过代际检查后自行以 cancelled 收场），不留挂起句柄。 */
  function cancelAll() {
    const list = waiters.splice(0, waiters.length);
    for (const w of list) {
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
        w.onAbort = null;
      }
      try { w.resolve({ ok: false, reason: "cancelled" }); } catch (e) { /* 自吞 */ }
    }
    lastWakeWasForeground = false;
  }

  /* 单源中止（ADR D24）：移除该源的全部排队 waiter 并按 provider 级取消结算（其它源不动）。
   * reason="provider-cancelled"：路由器把它映射为「该候选跳过换下一候选」——不是管线级取消；
   * 旧实现按 "cancelled" 结算会被当成整批/整链收场（兄弟组孤儿请求、白耗预算）。 */
  function cancelProvider(providerId) {
    for (const w of waiters.slice()) {
      if (w.providerId === providerId) settleWaiter(w, { ok: false, reason: "provider-cancelled" });
    }
  }

  function stats() {
    const providers = {};
    for (const [k, v] of perProvider) if (v > 0) providers[k] = v;
    return { global: globalUsed, providers };
  }
  function waiting() { return waiters.length; }

  return { acquire, release, cancelAll, cancelProvider, stats, waiting };
}

function mktCreateScheduler(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const collectDue = opts && typeof opts.collectDue === "function" ? opts.collectDue : null;
  const intervalFor = opts && typeof opts.intervalFor === "function" ? opts.intervalFor : () => MKT_TTL.chipMs;
  let timer = null;
  let disposed = false;
  let lastTickAt = now();
  const demands = new Map();   // subscriberId → demand
  const nextAt = new Map();    // "capability|instrumentId" → epoch ms（发出后置为将来）
  const stalls = new Map();    // "capability|instrumentId" → {lastTs, missed}

  function setDemands(map) {
    demands.clear();
    for (const [k, v] of map) demands.set(k, v);
    scheduleNext();
  }

  function clearDemands() {
    demands.clear();
    nextAt.clear();
    stalls.clear();
    if (timer) { clearTimeout(timer); timer = null; }
  }

  function stallFactor(capability, missedCount) {
    if (missedCount < MKT_LIMITS.backoff.stallThreshold) return 1;
    const doublings = Math.floor(missedCount / MKT_LIMITS.backoff.stallThreshold);
    const base = Math.max(1000, intervalFor(capability));
    return Math.min(MKT_LIMITS.backoff.maxIntervalMs / base, Math.pow(MKT_LIMITS.backoff.factor, doublings));
  }

  function intervalForKey(capability, id) {
    const base = Math.max(1000, intervalFor(capability));
    const s = stalls.get(capability + "|" + id);
    const missed = s ? s.missed : 0;
    return Math.min(MKT_LIMITS.backoff.maxIntervalMs, base * stallFactor(capability, missed));
  }

  /* tick：收集到期工作并逐项发出（collectDue 回调 facade）；发出即把 nextAt 推到下一周期，
   * 不等结算——在途由并发闸与 SingleFlight 兜住。睡眠恢复（时钟大步进）天然合并为一次。 */
  function tick() {
    if (disposed) return;
    const t = now();
    const jumped = t - lastTickAt > MKT_LIMITS.sleepJumpMs;   // 合并到期排程，不补发积压
    lastTickAt = t;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!collectDue) return;
    /* 过期租约回收 */
    for (const [sid, d] of demands) {
      if (d.expiresAt != null && d.expiresAt <= t) demands.delete(sid);
    }
    const due = [];
    for (const d of demands.values()) {
      if (disposed) break;
      if (d.visibility === "hidden") continue;               // hidden 暂停采集
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          let at = nextAt.get(key);
          if (at === undefined) at = 0;                      // 新订阅：首个周期立即
          if (at <= t) {
            const interval = intervalForKey(cap, id == null ? "" : id) * (d.visibility === "background" ? MKT_TTL.backgroundMultiplier : 1);
            nextAt.set(key, t + interval);
            due.push({ demand: d, capability: cap, instrumentId: id });
          }
        }
      }
    }
    if (due.length) {
      try { collectDue(due); } catch (e) { /* 回调自吞，排程继续 */ }
    }
    scheduleNext();
  }

  function scheduleNext() {
    if (disposed) return;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!demands.size) return;
    const t = now();
    let minAt = Infinity;
    for (const d of demands.values()) {
      if (d.visibility === "hidden") continue;
      if (d.expiresAt != null && d.expiresAt <= t) continue;
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          const at = nextAt.has(key) ? nextAt.get(key) : t;
          if (at < minAt) minAt = at;
        }
      }
    }
    if (!Number.isFinite(minAt)) return;
    const delay = Math.max(1, minAt - t);
    timer = setTimeout(tick, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  /* 结算回填：providerTimestamp 前进 → 立即还原降频；停滞 → 连续计数
   * （每满 3 次后续周期的间隔 ×2，上限 15min，由 intervalForKey 在下次排程时生效）。 */
  function noteResult(capability, instrumentId, providerTimestamp) {
    const key = capability + "|" + (instrumentId == null ? "" : instrumentId);
    const s = stalls.get(key) || { lastTs: null, missed: 0 };
    if (providerTimestamp != null && (s.lastTs == null || providerTimestamp > s.lastTs)) {
      s.lastTs = providerTimestamp;
      s.missed = 0;
    } else {
      s.missed++;
    }
    stalls.set(key, s);
  }

  function dispose() {
    disposed = true;
    clearDemands();
  }

  /* 只读观察面（测试/诊断，非冻结接口）：某键当前的停滞计数与最后时间戳。 */
  function stallOf(capability, instrumentId) {
    const s = stalls.get(capability + "|" + (instrumentId == null ? "" : instrumentId));
    return s ? { lastTs: s.lastTs, missed: s.missed } : null;
  }

  return {
    setDemands, clearDemands, tick, noteResult, stallOf, dispose,
    demandCount() { return demands.size; },
    nextDueAt() {
      const t = now();
      let minAt = Infinity;
      for (const d of demands.values()) {
        if (d.visibility === "hidden") continue;
        if (!Array.isArray(d.capabilities)) continue;
        for (const cap of d.capabilities) {
          const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
          for (const id of ids) {
            const key = cap + "|" + (id == null ? "" : id);
            const at = nextAt.has(key) ? nextAt.get(key) : t;
            if (at < minAt) minAt = at;
          }
        }
      }
      return Number.isFinite(minAt) ? minAt : null;
    },
  };
}
/* services/04-router.cjs —— 路由与回退。
 * 候选链 = registry 中声明了 (capability × 资产) ∧ 已启用 ∧ 未熔断/冻结 ∧ 预算未超 ∧
 * 并发闸有位的源；截断到前 3 个。逐个尝试：成功 → 校验归一 → 返回；瞬时失败 → 记熔断、
 * 试下一候选；budget 静默让位；auth/quota/rate_limit 冻结后下一候选；unconfigured 跳过。
 * fallbackFrom 按顺序记录「尝试过且失败」或「因熔断/预算被跳过」的 providerId（一轮内不重复）。
 * 不绕过熔断/预算/并发；deadline 剩余不足一个最小请求直接 deadline-exhausted，不超发。
 * quote.batch 走 BatchPlanner（ADR D20）：按「声明 batch ∧ 覆盖该资产 ∧ 已启用」把 ids 分组到源，
 * 每组 ≤ 源上限一次批量请求；组间在并发预算内并行，组失败只让该组走下一候选（候选上限 3 按
 * 组独立计），单项缺失只回退该项；输出按输入首次出现顺序逐项。 */
"use strict";

const SVC_MIN_REQUEST_MS = 500;   // 剩余预算低于该值视为无法完成一个最小请求

function mktCreateRouter(env) {
  const now = env.now;
  const registryGet = env.registryGet;         // () → {providers, routes, instruments}
  const enabledGet = env.enabledGet;           // () → {providerId:true}
  const breaker = env.breaker;
  const budget = env.budget;
  const gates = env.gates;
  const metrics = env.metrics;
  const validate = env.validate;               // (capability, payload, request) → throws invalid_data
  const credentialGet = env.credentialGet;     // (profile) → string|null
  const profileFor = env.profileFor;           // (providerId) → "jin10"|"anon"

  /* 候选链（单资产能力）：声明该 (capability, 资产) ∧ 已启用，截到前 3。 */
  function chainFor(capability, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    /* 诊断探测（service.probe）：链只含指定的那一个源；仍须已启用且声明了该能力。 */
    const order = request.probe
      ? (byId.get(request.probe.providerId) ? [request.probe.providerId] : [])
      : (registry.routes && registry.routes[capability] ? registry.routes[capability] : []);
    const chain = [];
    for (const pid of order) {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true) continue;
      if (!p.declares(capability, request.instrumentId || null)) {
        continue;                              // 未声明的 (capability, 资产) 不路由（不计全源故障）
      }
      chain.push(p);
      if (chain.length >= MKT_LIMITS.candidatesMax) break;   // 候选上限 3
    }
    return chain;
  }

  /* quote.batch 的逐 id 候选链（ADR D20）：声明 batch ∧ 覆盖该资产 ∧ 已启用，候选上限按 id 独立计。 */
  function batchChains(request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    const order = registry.routes && registry.routes["quote.batch"] ? registry.routes["quote.batch"] : [];
    const chains = new Map();
    for (const id of request.instrumentIds || []) {
      const chain = [];
      for (const pid of order) {
        const p = byId.get(pid);
        if (!p || enabled[p.id] !== true) continue;
        if (!p.declares("quote.batch", id)) continue;
        chain.push(p);
        if (chain.length >= MKT_LIMITS.candidatesMax) break;
      }
      chains.set(id, chain);
    }
    return chains;
  }

  /* 一次候选尝试：熔断闸门→凭据→预算余量→deadline→并发闸→执行→校验→熔断记分。
   * attemptReq 是本次尝试的请求形态（单资产或批子集），validate 的资产核对也按它。
   * ADR D24：每个候选发起前记录「实际源 + 实际凭据档」的 epoch 快照（fenceCapture），结算
   * （熔断记分）前校验（fenceValid）——混档候选链逐候选记录，不再把链上多档坍缩成一个键；
   * 旧代成功照常交付调用方但不记熔断成功（stale 标记交给 facade 抑制缓存/事件），旧代失败
   * 不推进熔断。另为本候选建独立中止句柄并按源登记（tagInflight）：applyConfig 禁用单源时
   * 只中止该源的在途，其它源不动。
   * 返回 {state:"ok", payload, profile, token, stale?} | {state:"err", err, skip, stale?}（skip=true
   * 记 fallbackFrom 并换下一候选；provider 级取消——单源禁用放行排队 waiter、候选代际失效——也走
   * 这条：外部码仍 cancelled（16 码表「停用中止」），detail="provider-cancelled" 供链上识别）|
   * {state:"stop", err, skip?}（收口路径分两条：deadline-exhausted 无 skip——单链整链停、批量按该错
   * 收口未结算项；queue-full 带 skip——单链同样整链停，批量按组换下一候选逐项推进，不整批停）|
   * {state:"cancelled", err?}（用户取消 / 停用全线中止 / 所有权自证不过——管线级）。 */
  async function attemptOn(p, request, attemptReq) {
    const profile = profileFor(p.id);
    const token = typeof env.fenceCapture === "function" ? env.fenceCapture(p.id, profile) : null;
    /* 熔断闸门（market 维：批量候选显式带组市场，单资产取资产目录 exchange——D20 逐市场记分） */
    const market = attemptReq.market != null ? attemptReq.market : mktInstrumentMarket(attemptReq.instrument);
    const bkey = mktBreakerKey(p.id, request.capability, market, profile);
    const g = breaker.gate(bkey);
    /* gate 放行的是半开探针、而本候选在发起前就退出时，把探针槽位还回去（不计失败、不升冷却）；
     * 否则该键会一直停在 probeBusy，直到熔断器的探针租期兜底（services/01）。 */
    const dropProbe = () => { if (g.probe) breaker.releaseProbe(bkey); };
    /* 诊断探测绕过熔断 OPEN 与 quota 暂停（这正是它的用途）；auth 冻结与限流冻结不绕过。 */
    const probeBypass = !!request.probe && (g.detail === "circuit-open" || g.detail === "quota-paused");
    if (!g.allowed && !probeBypass) {
      const err = mktErr("unavailable", "provider unavailable", { detail: g.detail || "circuit-open" });
      if (g.retryAt != null) err.retryAt = g.retryAt;
      return { state: "err", err, skip: true };
    }
    /* 凭据 */
    const needsCred = !!(p.manifest && p.manifest.authType && p.manifest.authType !== "none");
    const cred = needsCred ? credentialGet(profile) : null;
    if (needsCred && !cred) {
      dropProbe();
      return { state: "err", err: mktErr("unconfigured", "credential missing for " + profile), skip: true };
    }
    /* 预算（先看余量；真实占用在每次 HTTP 发起前的同步临界区内，见 chargeHttp） */
    if (!budget.hasHeadroom(p.id, request.capability)) {
      dropProbe();
      return { state: "err", err: mktErr("budget", "local daily budget reached"), skip: true };
    }
    /* deadline：剩余不足以完成一个最小请求 → 不超发 */
    const remaining = request.deadlineAt - now();
    if (remaining < SVC_MIN_REQUEST_MS) {
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
    }
    /* 并发闸（全局 4 / 单源 2；ADR D22：队列硬上限 64、waiter 可取消、有绝对到期）。
     * 排队中取消/到点即时结算，不等闸位；queue-full 即时拒绝（不入队无限等，计诊断）。 */
    const slot = await gates.acquire(p.id, request.priority, { deadlineAt: request.deadlineAt, signal: request.signal });
    if (!slot.ok) {
      dropProbe();
      if (slot.reason === "queue-full") {
        metrics.counters.queueFull++;
        return { state: "stop", err: mktErr("unavailable", "queue full", { detail: "queue-full" }), skip: true };
      }
      if (slot.reason === "deadline") {
        return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
      }
      if (slot.reason === "provider-cancelled") {
        /* provider 级取消（单源禁用放行排队 waiter，ADR D24）：该候选跳过换下一候选、按项正常
         * 结算，不发请求——不把整链/整批拖成 cancelled（旧实现的兄弟组孤儿请求与白耗预算）。 */
        return { state: "err", err: mktErr("cancelled", "provider cancelled while queued", { detail: "provider-cancelled" }), skip: true };
      }
      return { state: "cancelled" };             // 用户取消 / 停用放行（管线级）
    }
    const afterWait = request.deadlineAt - now();
    if (request.signal && request.signal.aborted) {
      gates.release(p.id);
      dropProbe();
      return { state: "cancelled" };             // 管线级取消（用户/停用全线中止）
    }
    if (token && typeof env.fenceValid === "function" && !env.fenceValid(token)) {
      /* 候选代际在排队/放行间隙失效（单源禁用、换凭据）：provider 级取消——跳过本候选换下一候选，
       * 不发请求；管线级取消（signal 已中止）在上一分支已收场。 */
      gates.release(p.id);
      dropProbe();
      return { state: "err", err: mktErr("cancelled", "provider superseded", { detail: "provider-cancelled" }), skip: true };
    }
    if (afterWait < SVC_MIN_REQUEST_MS) {
      gates.release(p.id);
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }), skip: true };
    }
    /* 本候选的在途中止句柄：链到管线 signal（用户取消/停用全线中止），并按源登记——
     * 单源禁用只中止该源（attemptCtrl 收到 abort 后 execute 按本候选失败收场，管线继续）。 */
    const attemptCtrl = typeof AbortController === "function" ? new AbortController() : null;
    let onPipelineAbort = null;
    if (attemptCtrl) {
      if (request.signal) {
        if (request.signal.aborted) { try { attemptCtrl.abort(); } catch (e) { /* 已毁 */ } }
        else {
          onPipelineAbort = () => { try { attemptCtrl.abort(); } catch (e) { /* 已毁 */ } };
          request.signal.addEventListener("abort", onPipelineAbort, { once: true });
        }
      }
      if (typeof env.tagInflight === "function") env.tagInflight(p.id, attemptCtrl);
    }
    const settleAttempt = () => {
      if (attemptCtrl && typeof env.untagInflight === "function") env.untagInflight(p.id, attemptCtrl);
      if (onPipelineAbort && request.signal) {
        try { request.signal.removeEventListener("abort", onPipelineAbort); } catch (e) { /* 旧宿主 signal */ }
      }
    };
    /* 游标绑定：news 游标只回给绑定的 provider；绑定缺失（跨源/跨代/跨 feed）一律首屏
     * （契约分册 §3：旧草案把金十游标喂给东财 sortEnd 是真 bug，类型上禁止）。 */
    const cursorBound = !!(request.cursorBinding && request.cursorBinding.providerId === p.id);
    const reqParams = attemptReq.params && attemptReq.params.cursor != null && !cursorBound
      ? Object.assign({}, attemptReq.params, { cursor: null })
      : attemptReq.params;
    /* 所有权自证（架构分册 §5.4）：被取代的旧 owner 不再发请求——按 cancelled 结算（与 fence 同一条出口），
     * 不计预算、不计熔断。 */
    if (typeof env.upstreamAllowed === "function" && !env.upstreamAllowed()) {
      gates.release(p.id);
      dropProbe();
      settleAttempt();
      return { state: "cancelled" };
    }
    /* ADR D22：预算按真实出网 HTTP 计——execute 不再占预算，providerExecutions 单独只进诊断；
     * chargeHttp 在每次真实 HTTP 发起前的同步临界区内检查+占用（transport/02 的 beforeHttp）。 */
    metrics.counters.upstreamRequests++;
    metrics.counters.providerExecutions++;
    const chargeHttp = () => {
      if (!budget.charge(p.id, request.capability)) return false;   // 检查+占用同一段同步代码，无并发超发
      metrics.counters.httpAttempts++;                              // 被拒的 HTTP 没发起，不计
      return true;
    };
    const call = {
      transport: env.transportGet(),
      /* 本候选的 signal：管线中止（用户取消/停用）与单源禁用（abortProviderInflight）都经它中止 execute；
       * 排队等待仍用管线 signal（gates waiter，见上）。 */
      signal: attemptCtrl ? attemptCtrl.signal : (request.signal || null),
      deadlineMs: Math.min(MKT_LIMITS.requestMs, afterWait),
      now: now(),
      credential: cred,
      profile,
      beforeHttp: chargeHttp,
    };
    const t0 = now();
    try {
      const payload = await p.execute({
        capability: attemptReq.capability,
        instrumentId: attemptReq.instrumentId || null,
        instrument: attemptReq.instrument || null,
        instrumentIds: attemptReq.instrumentIds || null,
        params: reqParams || {},
      }, call);
      metrics.recordLatency(Math.max(0, now() - t0));
      if (validate) validate(attemptReq.capability, payload, attemptReq);   // 漂移 → invalid_data（瞬败）
      gates.release(p.id);
      settleAttempt();
      /* ADR D24：结算前校验快照——旧代成功交付调用方（调用方拿到自己那代的结果，MC-SVC-02），
       * 但不记熔断成功、不写缓存不发事件（stale 标记交给 facade）。 */
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      if (!stale) breaker.recordSuccess(bkey);
      return { state: "ok", payload, profile, token, stale };
    } catch (e) {
      gates.release(p.id);
      settleAttempt();
      const err = e instanceof MarketError ? e : mktErr("network", "provider failed");
      if (err.code === "cancelled" || (request.signal && request.signal.aborted)) {
        breaker.recordInconclusive(bkey);
        /* 管线级取消（用户/停用）→ 整链收场；只有本候选被中止（单源禁用）→ 按本候选失败换下一候选。 */
        if (request.signal && request.signal.aborted) {
          return { state: "cancelled", err: err.code === "cancelled" ? err : mktErr("cancelled") };
        }
        return { state: "err", err, skip: true };
      }
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      /* ADR D21：到达上游的真实 timeout 是瞬时失败，CLOSED 态按瞬败计数（连续 3 次 OPEN）；
       * recordInconclusive 只留给「没到上游」的结算（排队取消、deadline-exhausted、半开态本地取消）。
       * recordFailure 对 probing 态的任何瞬败（含 timeout）转回 OPEN——半开探针超时语义不变（MC-SVC-11）。 */
      if (!stale) breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });   // 旧代失败不推进熔断（D24）
      if (err.code === "rate_limit" && err.retryAt == null && err.retryAfterMs != null) {
        err.retryAt = now() + err.retryAfterMs;   // 结果里的 retryAt 回传（总纲 §7）
      }
      if (!stale && SVC_TRANSIENT_CODES.indexOf(err.code) >= 0) metrics.counters.failures++;
      return { state: "err", err, skip: true, stale };   // stale 上浮：facade 据此抑制旧代失败的系统事件（D24 结算面）
    }
  }

  function chainTail(lastErr, fallbackFrom, cancelled, stale) {
    /* 链尾：budget 静默让位不可用时并入 unavailable（契约分册 §7），detail 保留区分。
     * stale：最后一个失败候选的代际已失效（旧代失败）——facade 据此不发系统事件（D24 结算面）。 */
    let finalErr = lastErr || mktErr("unavailable", "all candidates failed");
    if (finalErr.code === "budget") finalErr = mktErr("unavailable", "local budget exhausted", { detail: "budget" });
    return { ok: false, cancelled, fallbackFrom, error: finalErr, stale: stale === true };
  }

  async function run(request) {
    /* BatchPlanner（ADR D20）：quote.batch 按「声明 ∧ 覆盖」分组拆批，不再要求单源覆盖全部 ids。 */
    if (request.capability === "quote.batch" && !request.probe) return runBatch(request);
    const chain = chainFor(request.capability, request);
    if (!chain.length) {
      return { ok: false, fallbackFrom: [], error: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }) };
    }
    const fallbackFrom = [];
    let lastErr = null;
    let lastErrStale = false;
    let cancelled = false;
    for (const p of chain) {
      const r = await attemptOn(p, request, {
        capability: request.capability,
        instrumentId: request.instrumentId || null,
        instrument: request.instrument || null,
        instrumentIds: null,
        params: request.params,
      });
      if (r.state === "ok") return { ok: true, payload: r.payload, providerId: p.id, fallbackFrom, fenceToken: r.token, stale: !!r.stale };
      if (r.state === "cancelled") {
        cancelled = true;
        lastErr = r.err || lastErr;
        break;
      }
      if (r.err) { lastErr = r.err; lastErrStale = r.stale === true; }
      if (r.skip && fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
      if (r.state === "stop") break;             // deadline-exhausted / queue-full：整链停
    }
    return chainTail(lastErr, fallbackFrom, cancelled, lastErrStale);
  }

  /* BatchPlanner（ADR D20）：输入 ids（已去重保输入序、≤32）+ 总 deadline。每轮把未结算 ids 按
   * 「各自当前候选」分组（同源同市场一组 ≤ 一次批量请求，熔断键的 market 维随组），组间并行；
   * 组内成功保留、组失败只让该组走下一候选（候选上限 3 按 id 独立计），响应里缺失的单项也只回退
   * 该项。输出按输入首次出现顺序逐项信封数据（facade 组装）；unknown id 由 facade 标 unsupported，
   * 到不了这里。 */
  async function runBatch(request) {
    const ids = request.instrumentIds || [];
    const chains = batchChains(request);
    const cursor = new Map();
    const settled = new Map();                 // id → {item, providerId} | {err, providerId}
    const perFallback = new Map();             // id → [providerId...]（按尝试顺序）
    let pending = [];
    for (const id of ids) {
      cursor.set(id, 0);
      perFallback.set(id, []);
      if ((chains.get(id) || []).length) pending.push(id);
      else settled.set(id, { err: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }), providerId: null });
    }
    const fallbackFrom = [];
    let lastErr = null;
    let lastErrStale = false;
    let cancelled = false;
    let stopErr = null;
    let guard = 0;
    while (pending.length && !cancelled && !stopErr && guard++ <= MKT_LIMITS.candidatesMax + 1) {
      /* 按各 id 当前候选分组：同源同市场一组，组内一次批量请求（≤ 该源上限，输入本身 ≤32）。
       * 分组键含 market 维（D20：熔断按 (provider,capability,market,profile) 逐市场记分）——
       * 同源同能力跨市场的资产不并组，否则组级失败/熔断会跨市场牵连。 */
      const groups = new Map();
      for (const id of pending) {
        const p = chains.get(id)[cursor.get(id)];
        const market = mktInstrumentMarket(mktInstrumentOf(id));
        const gk = p.id + "|" + market;
        if (!groups.has(gk)) groups.set(gk, { provider: p, market, ids: [] });
        groups.get(gk).ids.push(id);
      }
      const outcomes = await Promise.all(Array.from(groups.values()).map((grp) =>
        attemptOn(grp.provider, request, {
          capability: "quote.batch",
          instrumentId: null,
          instrument: null,
          instrumentIds: grp.ids,
          market: grp.market,
          params: request.params,
        }).then((r) => ({ grp, r })).catch((e) => ({
          grp,
          r: { state: "err", err: e instanceof MarketError ? e : mktErr("network", "provider failed"), skip: true },
        })),
      ));
      const nextPending = [];
      for (const { grp, r } of outcomes) {
        const p = grp.provider;
        if (r.state === "ok") {
          /* 响应按 id 归位：请求子集之外的多余行已由 validate 拒（asset-mismatch → 整组瞬败）。 */
          const got = new Map();
          const rows = r.payload && Array.isArray(r.payload.quotes) ? r.payload.quotes : [];
          for (const item of rows) {
            if (item && item.instrumentId != null && grp.ids.indexOf(item.instrumentId) >= 0) got.set(item.instrumentId, item);
          }
          for (const id of grp.ids) {
            const item = got.get(id);
            if (item) {
              settled.set(id, { item, providerId: p.id, token: r.token });
            } else {
              /* 单项缺失只回退该项（ADR D20：单项失败不拖垮其它项）。 */
              const fb = perFallback.get(id);
              if (fb.indexOf(p.id) < 0) fb.push(p.id);
              if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
              const ci = cursor.get(id);
              if (ci + 1 < chains.get(id).length) { cursor.set(id, ci + 1); nextPending.push(id); }
              else settled.set(id, { err: mktErr("unavailable", "no data"), providerId: p.id });
            }
          }
          continue;
        }
        if (r.state === "cancelled") {
          cancelled = true;
          lastErr = r.err || lastErr;
          break;
        }
        if (r.err) { lastErr = r.err; lastErrStale = r.stale === true; }
        if (r.skip && fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        for (const id of grp.ids) {
          const fb = perFallback.get(id);
          if (fb.indexOf(p.id) < 0) fb.push(p.id);
          const ci = cursor.get(id);
          if (r.state === "stop" && !r.skip) {   // deadline-exhausted：整批收口，未结算项按该错结算（queue-full 带 skip 走下一候选）
            stopErr = r.err;
          } else if (ci + 1 < chains.get(id).length) {
            cursor.set(id, ci + 1);
            nextPending.push(id);
          } else {
            settled.set(id, { err: r.err || mktErr("unavailable", "all candidates failed"), providerId: p.id });
          }
        }
        if (stopErr) break;
      }
      pending = nextPending;
    }
    if (cancelled) {
      return { ok: false, cancelled: true, fallbackFrom, error: lastErr && lastErr.code === "cancelled" ? lastErr : mktErr("cancelled") };
    }
    for (const id of pending) {                  // stop 退出时的残留（组内未结算项）
      if (!settled.has(id)) settled.set(id, { err: stopErr || mktErr("unavailable", "all candidates failed"), providerId: chains.get(id)[cursor.get(id)] ? chains.get(id)[cursor.get(id)].id : null });
    }
    const items = [];
    let anyOk = false;
    let firstErr = null;
    for (const id of ids) {
      const s = settled.get(id);
      if (!s) break;                             // 不会发生：上面的残留循环保证全覆盖
      /* 成功项也带逐项 fallback（契约分册 §5：尝试过且失败者写入 source.fallbackFrom——回退成功项同样尝试过失败源）。 */
      if (s.item) { anyOk = true; items.push({ instrumentId: id, item: s.item, providerId: s.providerId, fenceToken: s.token, fallback: perFallback.get(id) || [] }); }
      else {
        if (!firstErr) firstErr = s.err;
        items.push({ instrumentId: id, err: s.err, providerId: s.providerId, fallback: perFallback.get(id) || [] });
      }
    }
    if (!anyOk) {
      /* 全部项失败 → 走链尾语义（facade 按 last-good / unavailable 收口）。 */
      return chainTail(lastErr || firstErr || mktErr("unavailable", "all candidates failed"), fallbackFrom, false, lastErrStale);
    }
    return { ok: true, batch: true, items, fallbackFrom };
  }

  return { run, chainFor };
}
/* services/05-facade.cjs —— 服务门面 mktCreateService(deps)（总纲 §4.1 冻结签名）。
 * deps 全部可注入：now / transport / lookupImpl / registry / budgetStore / jitter / log /
 * onEvent（另有 admission/config：登记表归服务所有，按这两项装配，routes 或启用状态变了就重建；
 * 注入了 registry 的夹具不重建）。硬规则：
 * - disable()/dispose() 返回时不留定时器、socket、句柄、在途请求；
 * - 旧 generation 的迟到结果既不写缓存也不发事件；
 * - 凭据撤销只重置对应凭据档的代际，不重置本地预算；
 * - refresh() 绕过 L2 TTL，不绕过熔断/预算/并发。 */
"use strict";

function mktCreateService(deps) {
  const d = deps == null ? {} : deps;
  const now = typeof d.now === "function" ? d.now : Date.now;
  const jitter = typeof d.jitter === "function" ? d.jitter : Math.random;
  const log = d.log && typeof d.log === "object" ? d.log : { info() {}, warn() {}, error() {} };
  const onEvent = typeof d.onEvent === "function" ? d.onEvent : null;
  const mktCrypto = require("node:crypto");
  // admission 没传才用受审登记表；传了但不是非空数组 → 一个都不登记（与 mktBuildRegistry 同口径，MC-SVC-54）
  const admissionTable = d.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(d.admission) ? d.admission : []);
  const transportRef = d.transport || null;

  /* ---------- ADR D27（V3.1 E06；2026-12-07 修订）：逐源同意记录第三道门（登记装配的单一执行点） ----------
   * cfg.market_provider_consents 存在（键在）即进入三道门：有记录时 admission 必须等于该源**当前**登记状态
   * 才登记（准入状态变化后旧记录不再联网，fail-closed）；**记录缺失**的 APPROVED 源放行——2026-12-07
   * 维护者决定「已准入的数据源默认开启」，默认启用不经显式开关、没有记录，不能再当未同意挡掉；
   * 显式开关仍照旧写记录。BLOCKED 源缺记录照旧挡（本就被第一道门拦）。
   * cfg 不带 consents 键 → 旧行为（登记 × 启用两道门，旧调用方/测试兼容；生产链 applyConfig 必带）。
   * 登记表归服务所有：两处装配点都传过滤后的准入表。 */
  let consentMap = null;             // null = 调用方没带 consents 键（两道门）；对象 = 三道门生效
  function consentsInto(cfg) {
    if (cfg == null || mktIsOwn(cfg, "market_provider_consents") === undefined) { consentMap = null; return; }
    const c = mktIsOwn(cfg, "market_provider_consents");
    consentMap = c && typeof c === "object" && !Array.isArray(c) ? c : Object.create(null);
  }
  function consentAllows(rec) {
    if (consentMap === null) return true;                       // 两道门（兼容）
    const recCfg = mktIsOwn(consentMap, rec.id);
    if (!recCfg || typeof recCfg !== "object") return rec.admission === "APPROVED";   // 缺记录：已准入源默认开启放行；BLOCKED 照挡
    return recCfg.admission === rec.admission;                  // 有记录：必须与当前登记状态一致（含「曾经 enabled 后被改判」的恢复路径）
  }
  function consentedAdmissionTable() {
    if (consentMap === null) return admissionTable;
    const out = [];
    for (const rec of admissionTable) {
      if (rec && consentAllows(rec)) out.push(rec);
    }
    return out;
  }
  let lastConsentSig = null;         // 各源「记录匹配当前登记状态」的指纹：applyConfig 只改 consent 也触发重建
  function consentSignature() {
    if (consentMap === null) return "-";
    const parts = [];
    for (const rec of admissionTable) parts.push(rec && rec.id ? (consentAllows(rec) ? "1" : "0") : ".");
    return parts.join("");
  }

  let disposed = false;
  let enabled = false;
  let generation = 1;
  const startedAt = now();
  const epochs = new Map();          // credentialProfile → epoch（凭据档代际）
  const sourceEpochs = new Map();    // providerId → epoch（源配置代际：单源禁用 bump，ADR D24）
  const credentials = new Map();     // profile → token string|null
  const enabledSet = Object.create(null);   // providerId → true
  let refreshBaseSeconds = 30;
  let routeOverride = null;
  const initialConfig = d.config == null ? {} : d.config;
  consentsInto(initialConfig);   // 先吸收同意记录：登记表装配就要过第三道门（ADR D27）
  lastConsentSig = consentSignature();
  /* needsCredential 源（金十）的凭据门：登记装配时没有可用凭据就不登记（2026-12-07 用户自备 Token 模式）；
   * setCredential 变更凭据档后按指纹变化重建登记表（见 rebuildRegistry / setCredential）。 */
  function credentialPresent(profile) {
    const v = credentials.has(profile) ? credentials.get(profile) : null;
    return typeof v === "string" && v.length > 0;
  }
  function credentialSignature() {
    const parts = [];
    for (const rec of admissionTable) parts.push(rec && rec.needsCredential === true ? (credentialPresent(rec.id) ? "1" : "0") : ".");
    return parts.join("");
  }
  let lastCredSig = credentialSignature();
  let registry = d.registry || mktBuildRegistry({ config: initialConfig, admission: consentedAdmissionTable(), credentialGet: credentialPresent });
  configProvidersInto(initialConfig);

  const cache = mktCreateCache({ now });
  const flights = mktCreateFlights();
  const breaker = mktCreateBreaker({ now, jitter });
  const budget = mktCreateBudget({ now, budgetStore: d.budgetStore });
  const gates = mktCreateGates({ now });
  const metrics = mktCreateMetrics({ now });
  const demands = new Map();         // subscriberId → demand
  // 快讯续页句柄注册表（D17，2026-12-06）：句柄 → {providerId, queryHash, generation, expiresAt, 上游真实游标}。
  // ≤128 条 LRU、单条 TTL 30 分钟（取用时惰性检查）、clearCache/dispose 同步清空；上游 token 只存在这里，不出引擎。
  const newsHandles = new Map();
  let subSeq = 0;
  let probeNotBefore = 0;           // 诊断探测冷却到期时刻（service.probe）

  const SVC_PROBE_CAPABILITIES = ["quote.latest", "chart.intraday", "calendar.economic", "news.feed", "news.search"];
  const SVC_PROBE_COOLDOWN_MS = 60 * 1000;
  const SVC_NEWS_HANDLE_MAX = 128;
  const SVC_NEWS_HANDLE_TTL_MS = 30 * 60 * 1000;

  const router = mktCreateRouter({
    now,
    registryGet: () => registry,
    enabledGet: () => enabledSet,
    breaker,
    budget,
    gates,
    metrics,
    validate: validatePayload,
    credentialGet: (profile) => (credentials.has(profile) ? credentials.get(profile) : null),
    profileFor,
    /* ADR D24：逐候选 epoch fence——每个候选发起前记录「实际源 + 实际凭据档」快照，
     * 结算前校验。凭据档代际管换凭据；源配置代际管单源禁用（互不牵连其它源）。 */
    fenceCapture: fenceTokenCapture,
    fenceValid: fenceTokenValid,
    tagInflight(providerId, ctrl) {
      let set = inflightByProvider.get(providerId);
      if (!set) { set = new Set(); inflightByProvider.set(providerId, set); }
      set.add(ctrl);
    },
    untagInflight(providerId, ctrl) {
      const set = inflightByProvider.get(providerId);
      if (set) { set.delete(ctrl); if (!set.size) inflightByProvider.delete(providerId); }
    },
    transportGet: () => transportRef,
    // 引擎注入的所有权自证钩子（架构分册 §5.4）：排程 / 订阅路径发起每一笔上游请求前先问一次
    upstreamAllowed: typeof d.upstreamAllowed === "function" ? d.upstreamAllowed : null,
  });

  function profileFor(providerId) {
    const p = mktIsOwn(MKT_CREDENTIAL_PROFILES, providerId);
    return p || "anon";
  }
  function epochOf(profile) {
    return epochs.has(profile) ? epochs.get(profile) : 0;
  }
  /* ADR D24：逐候选 epoch fence 快照与校验（facade 作用域；router env 与结算路径共用）。
   * credEpoch 管换凭据（setCredential bump），srcEpoch 管单源禁用（applyConfig bump）。 */
  function fenceTokenCapture(providerId, profile) {
    return {
      providerId,
      profile,
      credEpoch: disposed ? -1 : epochOf(profile),
      srcEpoch: disposed ? -1 : (sourceEpochs.get(providerId) || 0),
    };
  }
  function fenceTokenValid(token) {
    if (disposed || !token) return false;
    return token.credEpoch === epochOf(token.profile) && token.srcEpoch === (sourceEpochs.get(token.providerId) || 0);
  }
  function bumpEpoch(profile) {
    epochs.set(profile, (epochs.get(profile) || 0) + 1);
    generation++;
    for (const dm of demands.values()) dm.generation = generation;
  }

  function configProvidersInto(cfg) {
    const providers = cfg && cfg.providers && typeof cfg.providers === "object" ? cfg.providers : {};
    consentsInto(cfg);
    for (const key of Object.keys(enabledSet)) delete enabledSet[key];
    for (const rec of admissionTable) {
      if (!rec || rec.admission !== "APPROVED") continue;
      const c = mktIsOwn(providers, rec.id);
      if (c && c.enabled === true) enabledSet[rec.id] = true;
    }
    if (typeof cfg.refreshBaseSeconds === "number" && Number.isFinite(cfg.refreshBaseSeconds)) {
      refreshBaseSeconds = Math.min(120, Math.max(30, Math.floor(cfg.refreshBaseSeconds)));
    }
    if (cfg.routes && typeof cfg.routes === "object") routeOverride = cfg.routes;
  }


  /* ---------- 事件 ---------- */

  function emitUpdate(evtBase) {
    if (disposed || !onEvent || !enabled) return;
    const evt = {
      type: "update",
      at: now(),
      generation,
      capability: evtBase.capability || null,
      instrumentIds: evtBase.instrumentIds || [],
      providerId: evtBase.providerId || null,
    };
    for (const dm of demands.values()) {
      if (dm.generation !== generation) continue;                    // 旧代需求不投递
      if (Array.isArray(dm.capabilities) && dm.capabilities.indexOf(evt.capability) < 0) continue;
      if (Array.isArray(dm.ids) && dm.ids.length && evt.instrumentIds.length &&
        !evt.instrumentIds.some((id) => dm.ids.indexOf(id) >= 0)) continue;
      try { onEvent(Object.assign({}, evt, { subscriberId: dm.subscriberId })); } catch (e) { /* 回调自吞 */ }
    }
  }

  function emitSystem(type, providerId) {
    if (disposed || !onEvent) return;
    try {
      onEvent({ type, at: now(), generation, providerId: providerId || null, capability: null, instrumentIds: [] });
    } catch (e) { /* 自吞 */ }
  }

  /* ---------- 查询校验与键 ---------- */

  function validateQuery(queryArg) {
    const q = queryArg == null ? {} : queryArg;
    if (!q || typeof q !== "object") return { ok: false, reason: "query-not-object" };
    const capability = q.capability;
    if (typeof capability !== "string" || MKT_CAPABILITIES_STAGE_A.indexOf(capability) < 0) {
      return { ok: false, reason: "unknown-capability" };
    }
    const pv = mktValidateQueryParams(capability, q.params);
    if (!pv.ok) return { ok: false, reason: pv.reason };
    if (capability !== "instrument.search" && capability !== "calendar.economic" &&
      capability !== "news.feed" && capability !== "news.search" && capability !== "quote.batch" &&
      !q.instrumentId) {
      return { ok: false, reason: "missing:instrumentId" };
    }
    if (q.instrumentId != null && typeof q.instrumentId !== "string") return { ok: false, reason: "type:instrumentId" };
    const requestId = mktValidateRequestId(q.requestId);
    if (requestId == null) return { ok: false, reason: "type:requestId" };
    const qr = q.qualityRequirement == null ? null : String(q.qualityRequirement);
    if (qr != null && qr !== "fresh") return { ok: false, reason: "enum:qualityRequirement" };
    return {
      ok: true,
      query: {
        capability,
        instrumentId: q.instrumentId || null,
        instrumentIds: pv.normalized.instrumentIds || null,
        params: pv.normalized,
        requestId,
        qualityRequirement: qr,
      },
    };
  }

  function cacheKeyOf(capability, q) {
    if (capability === "quote.latest") return { bucket: "quote", key: q.instrumentId, idKey: q.instrumentId };
    if (capability === "quote.batch") {
      const ids = (q.instrumentIds || []).slice().sort();
      return { bucket: "quote", key: "batch|" + ids.join(","), idKey: "batch:" + ids.join(",") };
    }
    if (capability === "chart.intraday") {
      /* ADR D23：键含 range|points——points=60 的请求不得命中 points=480 的缓存（三源都按
       * points 切片，键漏 points 会把 480 点序列当 60 点结果返回且出口无裁剪）。
       * sparkline（改写为 chart.intraday、params 只有 range+buckets）与缺省分时同键共享。 */
      const range = q.params && q.params.range ? q.params.range : "1d";
      const points = q.params && q.params.points != null ? q.params.points : "";
      return { bucket: "intraday", key: q.instrumentId + "|" + range + "|" + points, idKey: q.instrumentId + "|" + range + "|" + points };
    }
    if (capability === "chart.ohlc") {
      const limit = q.params && q.params.limit != null ? q.params.limit : 120;
      return { bucket: "ohlc", key: q.instrumentId + "|" + limit, idKey: q.instrumentId + "|ohlc|" + limit };   // 独立桶：不挤占分时
    }
    if (capability === "calendar.economic") {
      const range = q.params && q.params.range ? q.params.range : "today";
      const kw = q.params && q.params.keyword ? q.params.keyword : "";
      /* minImportance 与 keyword 都是装配时的本地过滤，过滤后的结果才进缓存：键里必须带它，
       * 否则先查「重要性≥3」的把过滤后的子集缓存 6 小时，之后不带过滤的查询命中同一个键。 */
      const imp = q.params && q.params.minImportance != null ? q.params.minImportance : "";
      return { bucket: "calendar", key: range + "|" + kw + "|" + imp, idKey: "cal:" + range + "|" + kw + "|" + imp };
    }
    if (capability === "news.feed" || capability === "news.search") {
      const hash = svcStableHash(capability + "|" + JSON.stringify(q.params || {}));
      /* feedHash 是不含 cursor 的 feed 身份：游标绑定（NewsPage.cursor）只在
       * 同 provider + 同 feed + 同 generation 下可用（契约分册 §3）。 */
      const feedParams = Object.assign({}, q.params || {});
      delete feedParams.cursor;
      const feedHash = svcStableHash(capability + "|" + JSON.stringify(feedParams));
      return { bucket: "news", key: hash, idKey: "news:" + feedHash, queryHash: feedHash };
    }
    return { bucket: "quote", key: String(q.instrumentId || ""), idKey: String(q.instrumentId || "") };
  }

  function ttlMsFor(capability, scenario, visibility) {
    let ttl;
    if (capability === "quote.latest") ttl = scenario === "chip" ? refreshBaseSeconds * 1000 : MKT_TTL.watchlistMs;
    else if (capability === "quote.batch") ttl = MKT_TTL.watchlistMs;
    else if (capability === "chart.intraday") ttl = MKT_TTL.intradayMs;
    else if (capability === "chart.ohlc") ttl = MKT_TTL.ohlcMs;
    else if (capability === "calendar.economic") ttl = MKT_TTL.calendarMs;
    else if (capability === "news.feed") ttl = MKT_TTL.newsMs;
    else if (capability === "news.search") ttl = MKT_TTL.newsSearchMs;
    else ttl = MKT_TTL.watchlistMs;
    if (visibility === "background") ttl *= MKT_TTL.backgroundMultiplier;
    return ttl;
  }

  /* 合并键的凭据档：链上全部同档取该档；混合档按 "anon"（免费源优先路径不受影响）。 */
  function chainProfileOf(capability) {
    const order = registry.routes && registry.routes[capability] ? registry.routes[capability] : [];
    if (!order.length) return "anon";
    let profile = null;
    for (const pid of order) {
      const p = profileFor(pid);
      if (profile == null) profile = p;
      else if (profile !== p) return "anon";
    }
    return profile || "anon";
  }

  /* ---------- 结果组装 ---------- */

  function freshWarningFor(providerTimestamp, fetchedAt, warnings) {
    const fr = mktFreshnessOf(providerTimestamp, fetchedAt);
    if (fr === "delayed" && providerTimestamp != null && fetchedAt - providerTimestamp > MKT_LIMITS.freshness.delayedMs) {
      warnings.push("old-provider-time");
    }
    return fr;
  }

  function assembleQuote(q, providerQuote, fetchedAt) {
    const ins = mktInstrumentOf(q.instrumentId);
    const warnings = [];
    if (ins && ins.unitUnverified) warnings.push("unit-unverified");
    const quote = {
      instrumentId: q.instrumentId,
      name: providerQuote.name == null ? (ins ? ins.name.zh : null) : providerQuote.name,
      price: providerQuote.price,
      change: providerQuote.change,
      changePercent: providerQuote.changePercent,
      open: providerQuote.open,
      high: providerQuote.high,
      low: providerQuote.low,
      previousClose: providerQuote.previousClose,
      volume: providerQuote.volume,
      currency: ins ? ins.currency : null,
      quoteUnit: ins ? ins.quoteUnit : null,
    };
    const missing = [];
    for (const f of ["price", "change", "changePercent", "open", "high", "low", "previousClose", "volume"]) {
      if (quote[f] == null) missing.push(f);
    }
    const pt = providerQuote.providerTimestamp;
    return {
      quote,
      status: quote.price == null ? "partial" : "ok",
      missing,
      warnings,
      providerTimestamp: pt,
      freshness: freshWarningFor(pt, fetchedAt, warnings),
      tradingDate: mktTradingDate(ins ? ins.timezone : "UTC", pt != null ? pt : fetchedAt),
    };
  }

  function downsamplePoints(points, buckets) {
    if (!Array.isArray(points) || !points.length || buckets == null || points.length <= buckets) return points.slice();
    const first = points[0].timestamp;
    const last = points[points.length - 1].timestamp;
    const size = Math.max(1, (last - first) / buckets);
    const out = [];
    let bucketIdx = -1;
    let lastPoint = null;
    for (const p of points) {
      let bi = Math.floor((p.timestamp - first) / size);
      if (bi >= buckets) bi = buckets - 1;
      if (bi !== bucketIdx) {
        if (lastPoint != null && bucketIdx >= 0) out.push(lastPoint);   // 每桶取最后一点
        bucketIdx = bi;
      }
      lastPoint = p;
    }
    if (lastPoint != null) out.push(lastPoint);
    return out;
  }

  /* sparkline 是 intraday 的降采样视图（契约分册：同一数据源的 chart.intraday 结果按 buckets 降采样）。
   * 缓存与 last-good 里始终存完整的分时点，降采样只在出口做：降采样后的点一旦写进两者共享的键，
   * 分时图在 TTL 内就会拿到十几二十个点（独立审查 R9-① MAJOR 2）。 */
  function sparkView(buckets, data) {
    if (buckets == null || !data || !Array.isArray(data.points)) return data;
    return { instrumentId: data.instrumentId, range: data.range, buckets, points: downsamplePoints(data.points, buckets) };
  }

  /* quote.batch 逐项信封组装（ADR D20/D23）：输出按输入首次出现顺序；每项独立
   * source/timing/quality/error——freshness 按该项自己的 providerTimestamp 判定，批次信封只
   * 汇总最差状态用于整级展示，消费方要逐项读。未知 id 只该项 unsupported（合法 id 不受影响）。 */
  function assembleBatchItems(q, routed, fetchedAt, unknownIds) {
    const byId = new Map();
    for (const e of routed.items || []) byId.set(e.instrumentId, e);
    const out = [];
    const missing = [];
    const warnings = [];
    const freshnessRank = { live: 3, delayed: 2, stale: 1, unknown: 0 };
    let worstRank = 99;
    let worstFr = "unknown";
    let latest = null;
    for (const id of q.instrumentIds || []) {
      const e = unknownIds.indexOf(id) >= 0 ? null : byId.get(id);
      if (e && e.item) {
        const a = assembleQuote({ instrumentId: id }, e.item, fetchedAt);
        const itemWarnings = a.warnings.slice();
        out.push({
          instrumentId: id,
          quote: a.quote,
          error: null,
          source: { providerId: e.providerId, fallbackFrom: e.fallback || [] },
          timing: { fetchedAt, providerTimestamp: a.providerTimestamp, tradingDate: a.tradingDate },
          quality: { status: a.status, freshness: a.freshness, marketStatus: "unknown", missingFields: a.missing, warnings: itemWarnings },
        });
        for (const m of a.missing) missing.push(id + "." + m);
        for (const w of itemWarnings) if (warnings.indexOf(w) < 0) warnings.push(w);
        const rank = freshnessRank[a.freshness] != null ? freshnessRank[a.freshness] : 0;
        if (rank < worstRank) { worstRank = rank; worstFr = a.freshness; }
        if (a.providerTimestamp != null && (latest == null || a.providerTimestamp > latest)) latest = a.providerTimestamp;
      } else {
        /* 失败项 / 未登记 id：只该项 unavailable / unsupported，不影响其它合法 id。 */
        const err = e && e.err ? e.err : mktErr(unknownIds.indexOf(id) >= 0 ? "unsupported" : "unavailable", unknownIds.indexOf(id) >= 0 ? "unknown instrument: " + id : "no data");
        out.push({
          instrumentId: id,
          quote: null,
          error: { code: err.code, message: err.message, retryAt: err.retryAt },
          source: { providerId: (e && e.providerId) || null, fallbackFrom: (e && e.fallback) || routed.fallbackFrom || [] },
          timing: { fetchedAt, providerTimestamp: null, tradingDate: null },
          quality: { status: "unavailable", freshness: "unknown", marketStatus: "unknown", missingFields: [], warnings: [] },
        });
        missing.push(id);
      }
    }
    return {
      data: out,
      status: missing.length ? "partial" : "ok",
      missing,
      warnings: [],
      qualityWarnings: warnings,
      providerTimestamp: latest,
      freshness: worstRank === 99 ? "unknown" : worstFr,   // 批次汇总 = 逐项最差（ADR D23）
      tradingDate: null,
    };
  }

  function assemblePayload(q, capability, payload, fetchedAt) {
    if (capability === "quote.latest") {
      const a = assembleQuote(q, payload.quotes[0], fetchedAt);
      return {
        data: a.quote,
        status: a.status,
        missing: a.missing,
        warnings: [],
        qualityWarnings: a.warnings,
        providerTimestamp: a.providerTimestamp,
        freshness: a.freshness,
        tradingDate: a.tradingDate,
      };
    }
    /* quote.batch 不走这里：逐项信封由 assembleBatchItems 组装（ADR D20/D23）。 */
    if (capability === "chart.intraday") {
      const ins = mktInstrumentOf(q.instrumentId);
      const warnings = [];
      if (ins && ins.unitUnverified) warnings.push("unit-unverified");
      for (const w of payload.warnings || []) if (warnings.indexOf(w) < 0) warnings.push(w);
      const range = q.params && q.params.range ? q.params.range : "1d";
      const pt = payload.providerTimestamp;
      /* P1-01（2026-12-06）：IntradayPoint 的 price 必须是有限数、volume 为 null 或有限数——
       * 非有限 price 的点在引擎出口组装处丢弃（时间升序由校验层保证，丢弃不打乱次序）；
       * 全无合法点的序列已在 validatePayload 按 invalid_data 拒掉，不交付空壳序列冒充成功。 */
      const points = [];
      for (const p of payload.points) {
        if (!p || !Number.isFinite(p.price)) continue;
        points.push({ timestamp: p.timestamp, price: p.price, volume: p.volume == null ? null : (Number.isFinite(p.volume) ? p.volume : null) });
      }
      return {
        data: { instrumentId: q.instrumentId, range, points },
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: warnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, warnings),
        tradingDate: mktTradingDate(ins ? ins.timezone : "UTC", pt != null ? pt : fetchedAt),
      };
    }
    if (capability === "chart.ohlc") {
      const ins = mktInstrumentOf(q.instrumentId);
      const qualityWarnings = [];
      if (ins && ins.unitUnverified) qualityWarnings.push("unit-unverified");
      const bars = payload.bars;
      const last = bars[bars.length - 1];
      return {
        data: { instrumentId: q.instrumentId, interval: "1d", bars },
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings,
        // 上游时间字段 = 末根交易日的日期（UTC 零点，只表示日期；契约分册 §3：不拿取数时刻冒充）。
        // 能走到这里说明序列没死（提供方的 provCheckOhlcSeries 已按 16 个自然日卡过）→ 恒 live。
        providerTimestamp: last ? last.timestamp : null,
        freshness: "live",
        // 日线 timestamp 是交易日的 UTC 零点；加 12 小时再按市场时区取日，各时区都落回交易日当天
        tradingDate: last ? mktTradingDate(ins ? ins.timezone : "UTC", last.timestamp + 12 * 3600e3) : null,
      };
    }
    if (capability === "calendar.economic") {
      /* range 过滤按 Asia/Shanghai 自然日（金十事件以北京时间为准）；minImportance / keyword 同步过滤。 */
      const t = fetchedAt;
      const dayStart = Math.floor((t + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3;
      const range = q.params && q.params.range ? q.params.range : "today";
      const minImp = q.params && q.params.minImportance != null ? q.params.minImportance : null;
      const kw = q.params && q.params.keyword ? String(q.params.keyword).toLowerCase() : null;
      const lo = range === "tomorrow" ? dayStart + 86400e3 : dayStart;
      const hi = range === "week" ? dayStart + 7 * 86400e3 : range === "tomorrow" ? dayStart + 2 * 86400e3 : dayStart + 86400e3;
      const events = [];
      for (const e of payload.events || []) {
        if (e.scheduledAt == null || e.scheduledAt < lo || e.scheduledAt >= hi) continue;
        if (minImp != null && (e.importance == null || e.importance < minImp)) continue;
        if (kw && (e.title || "").toLowerCase().indexOf(kw) < 0) continue;
        events.push(e);
      }
      events.sort((a, b) => (a.scheduledAt || 0) - (b.scheduledAt || 0));
      /* 日历/快讯的「上游时间」即本次上游服务时间：fetch 成功视为 live（合法空也是数据）。 */
      return {
        data: events,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: t,
        freshness: "live",
        tradingDate: null,
      };
    }
    if (capability === "news.feed" || capability === "news.search") {
      /* news.search 的 range（24h / week）是本地过滤：金十的 search_flash 没有时间参数。没有发布时间的条目判断不了，保留。 */
      const windowMs = capability === "news.search" && q.params && q.params.range === "week" ? 7 * 86400e3
        : capability === "news.search" && q.params && q.params.range === "24h" ? 86400e3 : null;
      const allItems = (payload.items || []).filter((it) => windowMs == null || !it || it.publishedAt == null || fetchedAt - it.publishedAt <= windowMs);
      /* limit 兜底（契约分册 §1：limit int[1,50]）：源自己按 limit 取页时这里不触发；源多给了才裁。
       * 裁掉的条目在源游标之前——再拿这个游标续页会跳过它们，所以裁过就按「没有更多」处理（fail-closed）。 */
      const limit = q.params && q.params.limit != null ? q.params.limit : null;
      const trimmed = limit != null && allItems.length > limit;
      const items = trimmed ? allItems.slice(0, limit) : allItems;
      return {
        data: { items, hasMore: trimmed ? false : !!payload.hasMore },
        status: "ok",
        missing: [],
        warnings: trimmed ? ["limit-trimmed"] : [],
        qualityWarnings: [],
        providerTimestamp: payload.providerTimestamp != null ? payload.providerTimestamp : fetchedAt,
        freshness: "live",
        tradingDate: null,
        cursor: trimmed ? null : (payload.cursor != null ? String(payload.cursor) : null),
      };
    }
    return null;
  }

  /* ---------- 主查询管线 ---------- */

  function validatePayload(capability, payload, request) {
    if (!payload || typeof payload !== "object") throw mktErr("invalid_data", "provider payload missing");
    if (capability === "quote.latest" || capability === "quote.batch") {
      const list = Array.isArray(payload.quotes) ? payload.quotes : null;
      if (!list || !list.length) throw mktErr("invalid_data", "provider returned no quotes");
      for (const item of list) {
        if (!item || item.instrumentId == null) throw mktErr("invalid_data", "quote missing instrumentId");
        if (capability === "quote.latest" && request.instrumentId && item.instrumentId !== request.instrumentId) {
          throw mktErr("invalid_data", "quote asset mismatch", { detail: "asset-mismatch" });
        }
        if (capability === "quote.batch" && (request.instrumentIds || []).indexOf(item.instrumentId) < 0) {
          throw mktErr("invalid_data", "quote asset mismatch", { detail: "asset-mismatch" });
        }
      }
    } else if (capability === "chart.intraday") {
      const pts = Array.isArray(payload.points) ? payload.points : null;
      if (!pts || !pts.length) throw mktErr("invalid_data", "provider returned no points");
      let last = -Infinity;
      let finitePrice = false;
      for (const p of pts) {
        if (!p || p.timestamp == null || p.timestamp <= last) throw mktErr("invalid_data", "points not ascending", { detail: "time-order" });
        if (p.price != null && Number.isFinite(p.price)) finitePrice = true;   // P1-01：全无有限价点的序列按 invalid_data 失败
        last = p.timestamp;
      }
      if (!finitePrice) throw mktErr("invalid_data", "provider returned no finite-price points", { detail: "invalid-point" });
    } else if (capability === "chart.ohlc") {
      const bars = Array.isArray(payload.bars) ? payload.bars : null;
      if (!bars || !bars.length) throw mktErr("invalid_data", "provider returned no bars");
      let last = -Infinity;
      for (const b of bars) {
        if (!b || b.timestamp == null || b.timestamp <= last) throw mktErr("invalid_data", "bars not ascending", { detail: "time-order" });
        if (!(b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)) throw mktErr("invalid_data", "bar prices invalid", { detail: "invalid-ohlc" });
        last = b.timestamp;
      }
    } else if (capability === "calendar.economic") {
      if (!Array.isArray(payload.events)) throw mktErr("invalid_data", "provider returned no events array");
    } else if (capability === "news.feed" || capability === "news.search") {
      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    }
  }

  function errorResult(code, message, extra) {
    const o = extra == null ? {} : extra;
    const err = mktErr(code, message, o.detail != null ? { detail: o.detail } : null);
    if (o.retryAt != null) err.retryAt = o.retryAt;
    return mktMakeResult(null, {
      source: { providerId: o.providerId || null, fallbackFrom: o.fallbackFrom || [] },
      timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
      quality: { status: "unavailable", freshness: "unknown" },
      error: { code: err.code, message: err.message, retryAt: err.retryAt },
      generation,
    });
  }

  /* 铸造续页句柄（D17）：≤64 字符、字符集 [0-9A-Za-z._:-]，randomBytes 派生、碰撞重摇；
   * 绑定 {providerId, queryHash, generation, expiresAt, 上游真实游标}，超限按 LRU 挤最老。 */
  function newsHandleMint(providerId, queryHash, upstream) {
    let h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    while (newsHandles.has(h)) h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    newsHandles.set(h, { providerId, queryHash, generation, expiresAt: now() + SVC_NEWS_HANDLE_TTL_MS, upstream: String(upstream) });
    while (newsHandles.size > SVC_NEWS_HANDLE_MAX) newsHandles.delete(newsHandles.keys().next().value);
    return h;
  }
  /* 取用句柄：惰性 TTL、代际更替（含凭据/配置 fence）都判失效；命中即 LRU touch。 */
  function newsHandleResolve(handle) {
    if (typeof handle !== "string" || handle === "") return null;
    const entry = newsHandles.get(handle);
    if (!entry) return null;
    if (now() > entry.expiresAt || entry.generation !== generation) {
      newsHandles.delete(handle);
      return null;
    }
    newsHandles.delete(handle);
    newsHandles.set(handle, entry);
    return entry;
  }

  async function runPipeline(q, capability, ck, sparkBuckets, ctx) {
    /* 快讯续页（D17）：params.cursor 是我们铸造的句柄——有效则换入上游真实游标（只在这里换，不外泄），
     * 并把绑定 provider 交给路由器；陌生/过期/被淘汰/换代的句柄不报错，按首屏重来并在结果里标 reset:true。
     * 路由层对无绑定的 cursor 一律剥掉（跨源不续页）。 */
    let upstreamParams = q.params;
    let newsBoundProvider = null;
    let newsReset = false;
    if (capability === "news.feed" && upstreamParams && typeof upstreamParams.cursor === "string" && upstreamParams.cursor !== "") {
      const entry = newsHandleResolve(upstreamParams.cursor);
      if (entry) {
        newsBoundProvider = entry.providerId;
        upstreamParams = Object.assign({}, upstreamParams, { cursor: entry.upstream });
      } else {
        newsReset = true;
      }
    }
    /* 在途中止句柄：disable()/dispose() 同步中止（硬规则），结算后注销。 */
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) {
      inflightCalls.add(ctrl);
      if (ctx.signal) {
        const onOuterAbort = () => { try { ctrl.abort(); } catch (e) { /* 已毁 */ } };
        if (ctx.signal.aborted) onOuterAbort();
        else ctx.signal.addEventListener("abort", onOuterAbort, { once: true });
      }
    }
    try {
      /* ADR D20：未登记 id 只该项 unsupported，不整批拒绝——路由只拿目录内的子集，
       * unknownIds 留给组装阶段逐项标注。 */
      const unknownIds = capability === "quote.batch"
        ? (q.instrumentIds || []).filter((id) => !mktInstrumentOf(id))
        : [];
      const routableIds = capability === "quote.batch"
        ? (q.instrumentIds || []).filter((id) => mktInstrumentOf(id))
        : q.instrumentIds;
      const routed = capability === "quote.batch" && unknownIds.length && !routableIds.length
        ? { ok: true, batch: true, items: [], fallbackFrom: [] }   // 整批都是未登记 id：全部按 unsupported 交付
        : await router.run({
        capability,
        instrumentId: q.instrumentId,
        instrument: q.instrumentId ? mktInstrumentOf(q.instrumentId) : null,
        instrumentIds: routableIds,
        params: upstreamParams,
        priority: ctx.priority,
        signal: ctrl ? ctrl.signal : ctx.signal,
        deadlineAt: ctx.deadlineAt,
        qualityRequirement: q.qualityRequirement,
        cursorBinding: newsBoundProvider ? { providerId: newsBoundProvider } : null,
        probe: q.probe ? { providerId: q.probe } : null,
      });

    if (routed.cancelled) {
      const err = routed.error && routed.error.code === "cancelled" ? routed.error : mktErr("cancelled");
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: routed.fallbackFrom || [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: { code: "cancelled", message: err.message },
        generation,
      });
    }

    if (!routed.ok) {
      const lastCode = routed.error ? routed.error.code : "unavailable";
      /* ADR D24 结算面：事件也属状态写——最后一个失败候选的代际已失效（routed.stale）时，
       * 该失败只归旧调用方，不发系统事件；当前代的失败照常发。 */
      if (lastCode === "quota" && routed.stale !== true) emitSystem("quota", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      if (lastCode === "auth" && routed.stale !== true) emitSystem("auth", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      /* 全部候选失败 → last-good（fresh 要求拒绝回 last-good，回 stale） */
      if (q.qualityRequirement === "fresh") {
        return mktMakeResult(null, {
          source: { providerId: null, fallbackFrom: routed.fallbackFrom || [] },
          timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
          quality: { status: "unavailable", freshness: "unknown" },
          error: { code: "stale", message: "fresh requested but no fresh data" },
          generation,
        });
      }
      const lg = cache.getLastGood(capability + "|" + ck.idKey);
      if (lg) {
        return mktMakeResult(sparkView(sparkBuckets, lg.data), {
          source: { providerId: lg.providerId || null, fallbackFrom: routed.fallbackFrom || [] },
          timing: { fetchedAt: lg.timing.fetchedAt, providerTimestamp: lg.timing.providerTimestamp, tradingDate: lg.timing.tradingDate },
          quality: { status: "partial", freshness: "stale", warnings: ["last-good"] },
          error: {
            code: routed.error ? routed.error.code : "unavailable",
            message: routed.error ? routed.error.message : "all candidates failed",
            retryAt: routed.error && routed.error.retryAt != null ? routed.error.retryAt : null,
          },
          generation,
        });
      }
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: routed.fallbackFrom || [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: {
          code: routed.error ? routed.error.code : "unavailable",
          message: routed.error ? routed.error.message : "all candidates failed",
          retryAt: routed.error && routed.error.retryAt != null ? routed.error.retryAt : null,
        },
        generation,
      });
    }

    /* 成功：组装 → 写 L2 + last-good（ok/partial 才写 last-good）→ 事件 */
    const fetchedAt = now();
    const assembled = capability === "quote.batch" && routed.batch
      ? assembleBatchItems(q, routed, fetchedAt, unknownIds)
      : assemblePayload(q, capability, routed.payload, fetchedAt);
    const data = assembled.data;   // sparkline 也存完整的点，降采样只在出口（sparkView）
    if (capability === "news.feed") {
      /* D17：句柄进 data（NewsPage.cursor）；回退到别的源、或句柄本就无效（回首屏）→ reset:true。
       * hasMore:false（含裁页）→ cursor:null、不铸造句柄（MC-SVC-48 行为保持）。
       * 交付面恒带句柄（D24 结算面）：hasMore 且上游有游标就铸——句柄是交付给调用方的续页能力，
       * 不是缓存/last-good 状态写；旧代成功只免缓存/last-good/事件，不免交付——hasMore:true 而
       * 无句柄的 stale 页让调用方拿到无法续页的数据（实测 data.cursor === undefined）。 */
      if (newsReset || (newsBoundProvider != null && routed.providerId !== newsBoundProvider)) data.reset = true;
      if (!data.hasMore || assembled.cursor == null) data.cursor = null;
      else data.cursor = newsHandleMint(routed.providerId, ck.queryHash, assembled.cursor);   // 缓存副本携带同一句柄
    }
    const timing = { fetchedAt, providerTimestamp: assembled.providerTimestamp, tradingDate: assembled.tradingDate };
    /* ADR D24：结算前逐一校验候选快照——旧代成功照常交付调用方，但不写缓存/last-good、
     * 不发事件。批量任一成功项的候选代际失效 → 整批判旧代（不做「失效项降级进缓存副本」——
     * stillCurrent=false 时副本不会被读，是死分支）。 */
    let stillCurrent = !disposed;
    if (capability === "quote.batch" && routed.batch) {
      if (routed.items.some((e) => e.item && !fenceTokenValid(e.fenceToken))) stillCurrent = false;
    } else if (!fenceTokenValid(routed.fenceToken)) {
      stillCurrent = false;
    }
    /* 探测成功：解除该凭据档的 auth / quota 冻结——只认当前代的成功（旧代探测成功不解冻新代）。 */
    if (q.probe && routed.ok && fenceTokenValid(routed.fenceToken)) breaker.resumeProfile(profileFor(q.probe));
    if (stillCurrent) {
      // status / missing / freshness 随条目保存：命中时回放入缓存时的值，partial 报价不会在 TTL 内变成 ok；
      // freshness 也不能在命中时拿 mktFreshnessOf 重算——快讯 / 日历 / 日 K 的首次结果不是按那个公式来的（MC-SVC-53）
      cache.set(ck.bucket, ck.key, { data, timing, providerId: routed.providerId, status: assembled.status, missing: assembled.missing, freshness: assembled.freshness }, fetchedAt);
      cache.setLastGood(capability + "|" + ck.idKey, { data, timing, generation, providerId: routed.providerId });
      emitUpdate({ capability, instrumentIds: [q.instrumentId || (q.instrumentIds || []).join(",")], providerId: routed.providerId });
    }
    return mktMakeResult(sparkView(sparkBuckets, data), {
      source: { providerId: routed.providerId, fallbackFrom: routed.fallbackFrom || [] },
      timing,
      quality: { status: assembled.status, freshness: assembled.freshness, missingFields: assembled.missing, warnings: assembled.warnings.concat(assembled.qualityWarnings) },
      error: null,
      generation,
    });
    } finally {
      if (ctrl) inflightCalls.delete(ctrl);
    }
  }

  async function query(queryArg, optsArg) {
    const opts = optsArg == null ? {} : optsArg;
    metrics.counters.queries++;
    if (disposed || !enabled) return errorResult("disabled", "market module disabled");
    const v = validateQuery(queryArg);
    if (!v.ok) return errorResult("invalid_data", "invalid query: " + v.reason);
    const q = v.query;

    /* 本地资产检索：A 阶段只查目录，不出网，无 provider 声明。 */
    if (q.capability === "instrument.search") {
      const items = mktSearchInstruments(q.params.keyword, q.params.market, q.params.limit != null ? q.params.limit : 20);
      return mktMakeResult(items, {
        source: { providerId: null, fallbackFrom: [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "ok", freshness: "unknown" },
        error: null,
        generation,
      });
    }
    /* 未登记资产 → unsupported 零请求（fail-closed）。quote.batch 例外（ADR D20）：未知 id
     * 只该项 unsupported，不影响其它合法 id；整批 schema 非法已在参数校验整批拒绝。 */
    if (q.instrumentId && !mktInstrumentOf(q.instrumentId) && q.capability !== "quote.batch") {
      return errorResult("unsupported", "unknown instrument: " + q.instrumentId);
    }

    let capability = q.capability;
    let sparkBuckets = null;
    if (q.capability === "chart.sparkline") {
      capability = "chart.intraday";                       // sparkline 不走路由：同源 intraday 降采样
      sparkBuckets = q.params.buckets != null ? q.params.buckets : 24;
    }

    /* quote.batch 的缓存/合并交付按「本请求」的输入序回映射（Round-2 复审 N1，契约分册 §1：
     * 结果按输入首次出现顺序——存储序只属于首请求者，键稳定靠排序副本，出口逐请求重排）。 */
    const orderBatchToRequest = (data) => {
      if (capability !== "quote.batch" || !Array.isArray(data) || !Array.isArray(q.instrumentIds) || data.length === 0) return data;
      const byId = new Map();
      for (const e of data) if (e && e.instrumentId != null) byId.set(e.instrumentId, e);
      const out = [];
      for (const id of q.instrumentIds) { const e = byId.get(id); if (e) out.push(e); }
      return out.length === data.length ? out : data;   // 形状不符（防御）原样交付
    };
    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        const hv = hit.value;
        const storedFreshness = hv.freshness != null ? hv.freshness : mktFreshnessOf(hv.timing.providerTimestamp, hv.timing.fetchedAt);
        /* ADR D23：fresh 查询只接受 freshness=live 且未过 live 阈值的命中——delayed/stale/unknown
         * 的缓存视同未命中（走候选链取新，全不满足回 stale/unavailable 语义不变），
         * 不得把过期/延迟缓存标成 fresh 交付。不带 fresh 的查询行为不变。 */
        const freshOk = q.qualityRequirement !== "fresh" ||
          (storedFreshness === "live" && mktFreshnessOf(hv.timing.providerTimestamp, now()) === "live");
        if (freshOk) {
          metrics.counters.cacheHits++;
          const hitData = capability === "quote.batch" ? orderBatchToRequest(hv.data) : sparkView(sparkBuckets, hv.data);
          return mktMakeResult(hitData, {
            source: { providerId: hv.providerId || null, fallbackFrom: [] },
            timing: hv.timing,                        // fetchedAt 保留原始抓取时间
            quality: {
              status: hv.status || "ok",              // 回放入缓存时的状态：partial 报价命中后仍是 partial
              freshness: storedFreshness,
              missingFields: hv.missing,
            },
            error: null,
            generation,
          });
        }
      }
    }

    const profile = chainProfileOf(capability, q);
    /* 合并键用排序后的 ids 副本：规一化去重保序后，同集合不同输入序的批量仍合并（键稳定性，
     * 与 cacheKeyOf 的排序副本同口径；缓存键排序见 cacheKeyOf quote.batch 分支）。 */
    const flightParams = capability === "quote.batch"
      ? Object.assign({}, q.params, { instrumentIds: (q.instrumentIds || []).slice().sort() })
      : q.params;
    const fkey = [epochOf(profile), profile, capability, ck.idKey, JSON.stringify(flightParams), q.qualityRequirement || ""].join("|");
    return flights.merge(fkey, () => runPipeline(q, capability, ck, sparkBuckets, {
      bypassTtl: !!opts.bypassTtl,
      scenario: opts.scenario,
      visibility: opts.visibility || "visible",
      signal: opts.signal || null,
      deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      priority: opts.priority === 1 ? 1 : 0,
    })).then((r) => {
      if (r && capability === "quote.batch") return { ...r, data: orderBatchToRequest(r.data) };
      return r;
    });
  }

  /* ---------- 手动刷新：绕过 L2 TTL，不绕过熔断/预算/并发 ----------
   * D19（2026-12-06）：收完整 spec {scope:"chip"|"watchlist"|"quote", instrumentId?, range?}。
   * watchlist 的 items 由 lifecycle 转发时以 instrumentIds 携带（服务层不读配置文件）：空 → 零任务、返回 []；
   * quote 必须带 instrumentId（缺 → invalid_data，零请求），同一资产刷 quote.latest + chart.intraday
   * （range 透传、缺省 1d）；chip 刷引擎指定的芯片品种（缺省默认芯片）。
   * instrumentIds 一律入 params——查询顶层会被参数白名单拒绝（自选手动刷新恒 invalid_data 的真因）。 */
  async function refresh(specArg) {
    const spec = specArg != null && typeof specArg === "object" && !Array.isArray(specArg) ? specArg : {};
    const scope = typeof spec.scope === "string" ? spec.scope : "";
    const tasks = [];
    if (scope === "chip") {
      const id = typeof spec.instrumentId === "string" && spec.instrumentId ? spec.instrumentId : MKT_DEFAULT_CHIP_INSTRUMENT;
      tasks.push({ capability: "quote.latest", instrumentId: id, params: {} });
    } else if (scope === "watchlist") {
      const ids = [];
      const raw = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of raw) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      if (!ids.length) return [];
      tasks.push({ capability: "quote.batch", params: { instrumentIds: ids } });
    } else if (scope === "quote") {
      if (typeof spec.instrumentId !== "string" || !spec.instrumentId) {
        return [errorResult("invalid_data", "quote refresh needs instrumentId")];
      }
      const range = typeof spec.range === "string" && spec.range ? spec.range : "1d";
      tasks.push({ capability: "quote.latest", instrumentId: spec.instrumentId, params: {} });
      tasks.push({ capability: "chart.intraday", instrumentId: spec.instrumentId, params: { range } });
    } else {
      return [errorResult("invalid_data", "unknown refresh scope")];
    }
    const results = [];
    for (const t of tasks) {
      results.push(await query({ capability: t.capability, instrumentId: t.instrumentId, params: t.params, requestId: "refresh" }, { bypassTtl: true, scenario: "chip" }));
    }
    return results;
  }

  /* ---------- 订阅与调度 ---------- */

  const SVC_SCHEDULABLE = ["quote.latest", "quote.batch", "chart.intraday", "calendar.economic", "news.feed", "news.search"];

  const scheduler = mktCreateScheduler({
    now,
    intervalFor(capability) {
      if (capability === "chart.intraday") return MKT_TTL.intradayMs;
      if (capability === "calendar.economic") return MKT_TTL.calendarMs;
      if (capability === "news.feed") return MKT_TTL.newsMs;
      if (capability === "news.search") return MKT_TTL.newsSearchMs;
      return refreshBaseSeconds * 1000;
    },
    collectDue(due) {
      /* ADR D28：quote.batch 组装 params.instrumentIds（数组），不是逐 id 的单资产查询——
       * 只发单 instrumentId 会让路由器按「batch 无 ids」整批 unavailable 并被误判停滞降频。
       * 同一需求的批量项在同一拍合并为一次查询；单资产能力保持原样（不伪造 batch）。 */
      const batchBySubscriber = new Map();
      for (const item of due) {
        if (disposed || !enabled) break;
        if (SVC_SCHEDULABLE.indexOf(item.capability) < 0) continue;
        if (item.capability === "quote.batch") {
          let entry = batchBySubscriber.get(item.demand.subscriberId);
          if (!entry) { entry = { item, ids: [] }; batchBySubscriber.set(item.demand.subscriberId, entry); }
          if (item.instrumentId != null && entry.ids.indexOf(item.instrumentId) < 0) entry.ids.push(item.instrumentId);
          continue;
        }
        const q = {
          capability: item.capability,
          instrumentId: item.instrumentId || undefined,
          params: item.capability === "chart.intraday" ? { range: "1d" } : {},
          requestId: "sched",
        };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0 })
          .then((r) => {
            scheduler.noteResult(item.capability, item.instrumentId || null, r && r.timing ? r.timing.providerTimestamp : null);
          })
          .catch(() => { /* 查询失败不影响排程 */ });
      }
      for (const entry of batchBySubscriber.values()) {
        const item = entry.item;
        const ids = entry.ids.length ? entry.ids : (Array.isArray(item.demand.ids) ? item.demand.ids.slice() : []);
        if (!ids.length) continue;
        const q = { capability: "quote.batch", params: { instrumentIds: ids }, requestId: "sched" };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0 })
          .then((r) => {
            /* ADR D23 停滞按项判定：按 r.data 逐项的 timing.providerTimestamp 回填——批次级
             * 「最新值」会让同批停滞项被前进项重置（missed 永不累积，退避失效）；失败项自身
             * providerTimestamp 为 null 照常记停滞；整批失败（无 data）才逐 id 记 null。 */
            if (r && Array.isArray(r.data)) {
              for (const row of r.data) {
                if (row && row.instrumentId != null) {
                  scheduler.noteResult("quote.batch", row.instrumentId, row.timing && row.timing.providerTimestamp != null ? row.timing.providerTimestamp : null);
                }
              }
              return;
            }
            const ts = r && r.timing ? r.timing.providerTimestamp : null;
            for (const id of ids) scheduler.noteResult("quote.batch", id, ts);
          })
          .catch(() => { /* 查询失败不影响排程 */ });
      }
    },
  });

  function subscribe(demandArg) {
    if (disposed || !enabled) return null;
    const dm = demandArg == null ? {} : demandArg;
    const visibility = dm.visibility;
    if (visibility !== "visible" && visibility !== "background" && visibility !== "hidden") return null;
    if (!Array.isArray(dm.capabilities) || !dm.capabilities.length) return null;
    /* ADR D28：SVC_SCHEDULABLE 之外的能力（如本地 instrument.search）过滤后接受，不再整体
     * 拒绝——挂载层实发七能力 demand 会被整体拒掉，视图需求从未成功；过滤后为空才 null。 */
    const schedulable = [];
    const filtered = [];
    for (const c of dm.capabilities) {
      if (SVC_SCHEDULABLE.indexOf(c) >= 0) schedulable.push(c);
      else filtered.push(c);
    }
    if (!schedulable.length) return null;
    const ids = dm.ids == null ? [] : dm.ids;
    if (!Array.isArray(ids)) return null;
    for (const id of ids) {
      if (typeof id !== "string" || !mktInstrumentOf(id)) return null;
    }
    if (dm.priority !== 0 && dm.priority !== 1) return null;
    if (dm.expiresAt != null && !(typeof dm.expiresAt === "number" && Number.isFinite(dm.expiresAt))) return null;
    if (demands.size >= MKT_LIMITS.subscriptionsMax) return null;
    const subscriberId = "s" + (++subSeq);
    const demand = {
      subscriberId,
      generation,
      visibility,
      capabilities: schedulable,
      ids: ids.slice(),
      priority: dm.priority,
      expiresAt: dm.expiresAt == null ? null : dm.expiresAt,
    };
    demands.set(subscriberId, demand);
    scheduler.setDemands(demands);
    return {
      subscriberId,
      generation,
      filtered,                                  // 回执注明被过滤的能力（ADR D28）
      unsubscribe() {
        demands.delete(subscriberId);
        scheduler.setDemands(demands);
      },
    };
  }

  function unsubscribe(subscriberId) {
    demands.delete(String(subscriberId == null ? "" : subscriberId));
    scheduler.setDemands(demands);
  }

  /* ---------- 配置 / 凭据 / 生命周期 ---------- */

  function abortAllInflight() {
    for (const c of Array.from(inflightCalls)) {
      try { c.abort(); } catch (e) { /* 已毁 */ }
    }
  }
  const inflightCalls = new Set();
  /* 按源登记的在途候选（ADR D24）：applyConfig 禁用单源时只中止该源的在途并放行其排队 waiter，
   * 其它源不受影响（全量 disable()/dispose() 仍经 abortAllInflight 中止全部）。 */
  const inflightByProvider = new Map();
  function abortProviderInflight(providerId) {
    const set = inflightByProvider.get(providerId);
    if (set) {
      for (const c of Array.from(set)) {
        try { c.abort(); } catch (e) { /* 已毁 */ }
      }
    }
    gates.cancelProvider(providerId);
  }

  function enable() {
    if (disposed || enabled) return;
    enabled = true;
    budget.load();
    scheduler.setDemands(demands);
  }

  function disable() {
    if (disposed || !enabled) return;
    enabled = false;
    generation++;                                   // 代际 fence
    for (const key of Array.from(epochs.keys())) epochs.set(key, epochs.get(key) + 1);
    abortAllInflight();
    gates.cancelAll();
    flights.clear();
    scheduler.clearDemands();                       // 清排程与需求
    demands.clear();                                // 缓存冻结保留（不清 last-good / L2）
  }

  function applyConfig(cfgArg) {
    if (disposed) return;
    const cfg = cfgArg == null ? {} : cfgArg;
    const prevEnabled = Object.assign(Object.create(null), enabledSet);
    const providersCfg = cfg.providers && typeof cfg.providers === "object" ? cfg.providers : null;
    const prevRoutes = routeOverride;
    configProvidersInto({
      providers: providersCfg || currentProvidersConfig(),
      routes: cfg.routes && typeof cfg.routes === "object" ? cfg.routes : routeOverride,
      refreshBaseSeconds: cfg.refreshBaseSeconds,
      market_provider_consents: cfg.market_provider_consents,   // ADR D27：同意记录随配置走（键缺失 = 两道门）
    });
    rebuildRegistry(prevRoutes, prevEnabled);
    /* ADR D24：单源禁用 → 该源配置代际 bump + 中止该源在途与排队（其它源不动）；
     * 不再按凭据档整体 fence（混档链下 bump "anon" 会误伤同档其它源）。
     * auth/quota 冻结的解除仍按凭据档（resumeProfile，引擎分册 §2.4）。 */
    const changedProfiles = new Set();
    for (const rec of admissionTable) {
      if (!rec) continue;
      const before = prevEnabled[rec.id] === true;
      const afterv = enabledSet[rec.id] === true;
      if (before !== afterv && rec.admission === "APPROVED") {
        changedProfiles.add(profileFor(rec.id));
        if (before && !afterv) {
          sourceEpochs.set(rec.id, (sourceEpochs.get(rec.id) || 0) + 1);
          abortProviderInflight(rec.id);
        }
      }
    }
    generation++;
    for (const p of changedProfiles) breaker.resumeProfile(p);
    for (const dm of demands.values()) dm.generation = generation;
    if (enabled) scheduler.setDemands(demands);
    if (cfg.enabled === true) enable();
    else if (cfg.enabled === false) disable();
  }

  function currentProvidersConfig() {
    const out = {};
    for (const rec of admissionTable) {
      if (!rec) continue;
      out[rec.id] = { enabled: enabledSet[rec.id] === true };
    }
    return out;
  }

  /* 登记表随配置即刻重建（此前 routeOverride 只写不读，运行期改 market_routes 要等下次启动才生效）：
   * 登记表是 routes 与「准入 × 启用（× 凭据）」的唯一载体，所以路由顺序、任一源的启用状态或
   * needsCredential 源的凭据在场与否变了都重建。生产链上引擎不注入 registry（10-engine.cjs 的
   * ensureServices 交 config + admission），重建走的就是这里；注入了 registry 的夹具不重建——那是调用方自己的替身。 */
  function rebuildRegistry(prevRoutes, prevEnabled) {
    if (d.registry) return;
    const sig = consentSignature();
    const consentChanged = sig !== lastConsentSig;   // consent 门结果变了：登记表必须重建（ADR D27）
    lastConsentSig = sig;
    const credSig = credentialSignature();
    const credChanged = credSig !== lastCredSig;     // needsCredential 源的凭据在场与否变了：同样必须重建
    lastCredSig = credSig;
    if (!consentChanged && !credChanged && routeOverride === prevRoutes) {
      let sameEnabled = true;
      for (const rec of admissionTable) {
        if (rec && (prevEnabled[rec.id] === true) !== (enabledSet[rec.id] === true)) { sameEnabled = false; break; }
      }
      if (sameEnabled) return;
    }
    registry = mktBuildRegistry({ config: { providers: currentProvidersConfig(), routes: routeOverride || {} }, admission: consentedAdmissionTable(), credentialGet: credentialPresent });
  }

  function setCredential(profileId, value) {
    if (disposed) return;
    const p = String(profileId == null ? "" : profileId);
    credentials.set(p, value == null ? null : String(value));
    bumpEpoch(p);                    // 只 fence 该凭据档；不重置本地预算
    breaker.resumeProfile(p);        // auth 冻结与 quota 暂停随凭据变更解除
    /* needsCredential 源（金十）凭据在场与否可能翻转：触发登记表重建（启用中的金十没 Token 不在册，
     * 设好 Token 立即入册；清掉 Token 反向出册）。没变化的重建会被 rebuildRegistry 的指纹判等挡掉。 */
    try { rebuildRegistry(routeOverride, Object.assign({}, enabledSet)); } catch { /* 重建失败保旧表 */ }
    emitSystem("auth", null);
  }

  function dispose() {
    if (disposed) return;
    disable();
    disposed = true;
    scheduler.dispose();
    gates.cancelAll();
    flights.clear();
    cache.clear();                   // dispose 释放全部资源（last-good 一并清除）
    breaker.clear();
    newsHandles.clear();
  }

  /* 清空 L2 缓存与 last-good（诊断页「清空缓存」）：同步、幂等；不动本地日预算、
   * 不动熔断状态、不发任何请求。快讯句柄注册表一并清空（D17：句柄失效 → 消费端回首屏）。 */
  function clearCache() {
    cache.clear();
    newsHandles.clear();
  }

  /* 诊断页「测试连接」：用户显式触发的有界单次探测。只对指定的 (provider, capability)
   * 发一次请求，绕过熔断 OPEN 与 quota 暂停（quota 暂停只有两条恢复路径：凭据变更，
   * 或这里探测成功）；不绕过 auth 冻结、预算、并发闸与 deadline。失败按常规记账。
   * 冷却 60 秒内重复触发回 rate_limit（带 retryAt），不让诊断页变成绕过限流的口子。 */
  async function probe(providerIdArg, capabilityArg) {
    metrics.counters.queries++;
    if (disposed || !enabled) return errorResult("disabled", "market module disabled");
    const providerId = String(providerIdArg == null ? "" : providerIdArg);
    const capability = String(capabilityArg == null ? "" : capabilityArg);
    if (SVC_PROBE_CAPABILITIES.indexOf(capability) < 0) return errorResult("unsupported", "capability not probeable", { providerId });
    const p = registry.providers.find((x) => x.id === providerId);
    if (!p) return errorResult("unsupported", "provider not registered", { providerId });
    if (enabledSet[providerId] !== true) return errorResult("disabled", "provider disabled", { providerId });
    let instrumentId = null;
    if (capability === "quote.latest" || capability === "chart.intraday") {
      instrumentId = MKT_DEFAULT_WATCHLIST.find((id) => p.declares(capability, id)) || null;
      if (!instrumentId) return errorResult("unsupported", "provider declares no instrument for " + capability, { providerId });
    }
    const t0 = now();
    if (t0 < probeNotBefore) return errorResult("rate_limit", "probe cooling down", { providerId, retryAt: probeNotBefore });
    probeNotBefore = t0 + SVC_PROBE_COOLDOWN_MS;
    const q = {
      capability,
      instrumentId,
      params: capability === "chart.intraday" ? { range: "1d" }
        : capability === "calendar.economic" ? { range: "today" } : {},
      qualityRequirement: null,
      probe: providerId,
    };
    const r = await runPipeline(q, capability, cacheKeyOf(capability, q), null, {
      signal: null,
      deadlineAt: t0 + MKT_LIMITS.queryTotalMs,
      priority: 1,
      visibility: "visible",
    });
    /* 探测只回报这次请求本身：失败不拿 last-good 顶替。 */
    if (r.error) return errorResult(r.error.code, r.error.message, { providerId, retryAt: r.retryAt });
    return r;
  }

  /* ---------- health ---------- */

  function health() {
    const t = now();
    const lat = metrics.percentiles();
    const providers = [];
    for (const p of registry.providers) {
      let worst = "closed";
      let openUntil = null;
      let halfOpenProbe = false;
      /* 熔断键带 market 维（资产的 exchange）：同一能力的全部市场合起来看最差的一个 */
      for (const c of p.manifest.capabilities || []) {
        for (const snap of breaker.snapshotsWithPrefix(p.id + "|" + c.capability + "|")) {
          if (snap.freeze === "auth") worst = "frozen-auth";
          else if (snap.freeze === "quota" && worst !== "frozen-auth") worst = "frozen-quota";
          else if (snap.freeze === "rate" && worst === "closed") worst = "frozen-rate";
          else if (snap.state === "open" && (worst === "closed" || worst === "frozen-rate")) worst = "open";
          else if (snap.state === "probing" && worst === "closed") worst = "half-open";
          if (snap.openUntil != null && (openUntil == null || snap.openUntil > openUntil)) openUntil = snap.openUntil;
          if (snap.halfOpenProbe) halfOpenProbe = true;
        }
      }
      const u = budget.usageOf(p.id);
      const limit = p.manifest.capabilities && p.manifest.capabilities.length
        ? (budget.limitOf(p.id, p.manifest.capabilities[0].capability) == null ? null : budget.limitOf(p.id, p.manifest.capabilities[0].capability))
        : null;
      let admission = "BLOCKED";
      for (const rec of admissionTable) {
        if (rec && rec.id === p.id) { admission = rec.admission; break; }
      }
      providers.push({
        id: p.id,
        admission,
        enabled: enabledSet[p.id] === true,
        consentOk: true,   // 登记即过三道门（ADR D27）；被 consent 拦下的源在下方补条目
        circuit: { state: worst, openUntil, halfOpenProbe },
        budget: { used: u.used, limit, day: u.day },
        usage: { day: u.day, counts: u.counts },
      });
    }
    /* ADR D27 + D32：APPROVED ∧ enabled 但未登记的源——登记表里没有，health 补一条脱敏条目。
     * gateReason 区分拦它的那道门：needsCredential 源缺凭据（金十未设 Token）→ "credential"（用户该做的是
     * 填 Token，重新开关无效）；consent 记录不符 → "consent"（重新开启一次即恢复）。 */
    const registeredIds = Object.create(null);
    for (const p of registry.providers) registeredIds[p.id] = true;
    for (const rec of admissionTable) {
      if (!rec || rec.admission !== "APPROVED" || registeredIds[rec.id]) continue;
      if (enabledSet[rec.id] !== true) continue;
      const u = budget.usageOf(rec.id);
      providers.push({
        id: rec.id,
        admission: rec.admission,
        enabled: true,
        consentOk: false,
        gateReason: rec.needsCredential === true && !credentialPresent(rec.id) ? "credential" : "consent",
        circuit: { state: "closed", openUntil: null, halfOpenProbe: false },
        budget: { used: u.used, limit: null, day: u.day },
        usage: { day: u.day, counts: {} },
      });
    }
    const gs = gates.stats();
    return {
      generation,
      owner: { instanceId: null, startedAt, endpointKind: null },
      uptimeMs: Math.max(0, t - startedAt),
      providers,
      counters: {
        queries: metrics.counters.queries,
        upstreamRequests: metrics.counters.upstreamRequests,
        cacheHits: metrics.counters.cacheHits,
        failures: metrics.counters.failures,
        inflight: gs.global,
        queued: gates.waiting(),
        providerExecutions: metrics.counters.providerExecutions,   // ADR D22：execute 次数，只进诊断
        httpAttempts: metrics.counters.httpAttempts,               // 真实出网 HTTP 次数（预算同口径）
        queueFull: metrics.counters.queueFull,                     // 队列硬上限拒绝次数
      },
      latency: { p50Ms: lat.p50Ms, p95Ms: lat.p95Ms },
      updatedAt: t,
    };
  }

  /* 测试与诊断只读辅助（非冻结接口）。 */
  function __internals() {
    return { cache, flights, breaker, budget, gates, metrics, scheduler, demands, newsHandles, epochs, credentials, enabledSet,
      get registry() { return registry; } };   // applyConfig 的 routes / 启用状态即刻生效（MC-SVC-46）靠它观察
  }

  return {
    enable,
    disable,
    subscribe,
    unsubscribe,
    query,
    refresh,
    health,
    applyConfig,
    setCredential,
    clearCache,
    probe,
    dispose,
    __internals,
  };
}

/* FNV-1a（services 私有小副本，用于 news queryHash）。 */
function svcStableHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? "" : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}
/* services/06-metrics.cjs —— 计数与延迟分位（有界环形样本 256），health() 投影。
 * 零样本 → null（明确「无数据」，不用 0 冒充）；不落盘。 */
"use strict";

function mktCreateMetrics(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const capacity = MKT_LIMITS.latencySamples;
  const ring = new Float64Array(capacity);
  let ringN = 0;
  let ringPos = 0;
  /* ADR D22：providerExecutions = adapter execute 次数（只进诊断）；httpAttempts = 真实出网
   * HTTP 次数（含重定向跳、翻页、协议握手，预算同口径）；queueFull = 队列硬上限拒绝次数。 */
  const counters = { queries: 0, upstreamRequests: 0, cacheHits: 0, failures: 0, inflight: 0, queued: 0, providerExecutions: 0, httpAttempts: 0, queueFull: 0 };

  function recordLatency(ms) {
    ring[ringPos] = ms;
    ringPos = (ringPos + 1) % capacity;
    if (ringN < capacity) ringN++;
  }

  /* 最近值优先：环形覆盖后旧样本自然淘汰。 */
  function percentiles() {
    if (ringN === 0) return { p50Ms: null, p95Ms: null, samples: 0 };
    const arr = [];
    for (let i = 0; i < ringN; i++) arr.push(ring[i]);
    arr.sort((a, b) => a - b);
    return {
      p50Ms: arr[Math.floor((arr.length - 1) * 0.5)],
      p95Ms: arr[Math.floor((arr.length - 1) * 0.95)],
      samples: arr.length,
    };
  }

  return {
    counters,
    recordLatency,
    percentiles,
    updatedAt: now,
  };
}
// ===== gateway/00-wire.cjs · 网关线上协议：常量与纯函数 =====
// 依据：总纲 specs/market-center.md §4.2（帧上限、握手/请求/应答形状、角色权限）、
// 架构分册 specs/market-architecture.md §6（帧与校验、权限矩阵、限流计数）。
// 本片只引用 core 层符号（MKT_PROTOCOL_VERSION / mktErr / mktScrubText / mktIsOwn），
// 不做任何 I/O；由 10-server 与 20-client 消费。拼接作用域内声明，勿在本片启动任何定时器。

var mktGwCrypto = require("node:crypto");

// ---- 协议常量（总纲 §4.2 / §6 预算表，冻结值） ----
var MKT_GW_PROTOCOL_V = 1; // 与 core 的 MKT_PROTOCOL_VERSION 同值；本片独立常量避免跨层读对象
var MKT_GW_HANDSHAKE_MAX_BYTES = 4096;
var MKT_GW_REQUEST_MAX_BYTES = 16384;
var MKT_GW_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
var MKT_GW_MAX_CONNECTIONS = 8;
var MKT_GW_IDLE_CLOSE_MS = 5000;
var MKT_GW_LEASE_MAX_MS = 120000;
var MKT_GW_CLOSE_GRACE_MS = 500;

var MKT_GW_ROLES = { mcp: 1, peer: 1 };
var MKT_GW_ACTIONS = { query: 1, health: 1 };
// mcp 角色允许的能力子集 = 7 个 MCP 工具所需（架构分册 §6.2）
var MKT_GW_MCP_CAPABILITIES = {
  "quote.latest": 1,
  "quote.batch": 1,
  "chart.intraday": 1,
  "instrument.search": 1,
  "calendar.economic": 1,
  "news.feed": 1,
  "news.search": 1,
};
// 握手失败码（应答 error 字段取值；bad_frame 为快拒分类，同样回给对端便于排查）
var MKT_GW_HANDSHAKE_ERRORS = { unauthorized: 1, bad_version: 1, busy: 1, bad_frame: 1 };

// ---- UTF-8 严格解码（§6.1：失败 → 快拒 bad_frame） ----
var mktGwUtf8Decoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: true }) : null;

function mktGwDecodeUtf8(buf) {
  if (!mktGwUtf8Decoder) return buf.toString("utf8");
  try {
    return mktGwUtf8Decoder.decode(buf);
  } catch (e) {
    throw mktErr("invalid_data", "frame is not valid utf-8");
  }
}

function mktGwIsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// core 的 mktIsOwn 是「查表取值」（值可能是 false / 0 / null）；判断「有没有这个键」必须用本函数。
// 拿 mktIsOwn 当布尔用，值为 false 的键会被当成不存在——白名单键被跳过、总开关关不掉都出自这里。
function mktGwHasOwn(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
}

// 健康快照的 owner 视图：服务层不知道实例身份，role / owner.instanceId / gateway 诊断块
// （快拒计数，架构分册 §6）由网关应答与 lifecycle 的 health() 共用这一处补齐。
function mktGwOwnerHealthView(snap, instanceId, gatewayStats) {
  if (!mktGwIsPlainObject(snap)) return snap;
  var owner = mktGwIsPlainObject(snap.owner) ? Object.assign({}, snap.owner) : {};
  if (owner.instanceId == null) owner.instanceId = instanceId;
  var out = Object.assign({}, snap, { role: "owner", owner: owner });
  if (gatewayStats) out.gateway = Object.assign({}, gatewayStats);
  return out;
}

// 未知键拒绝（§6.1 字段白名单）
function mktGwCheckKeys(obj, allowed) {
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    if (!mktGwHasOwn(obj, keys[i])) continue;
    if (!mktGwHasOwn(allowed, keys[i])) return false;
  }
  return true;
}

// ---- 握手行解析 ----
// → { ok:true, auth, role, instanceId } | { ok:false, error:"bad_frame"|"bad_version" }
function mktGwParseHandshake(line) {
  var obj;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: "bad_frame" };
  }
  if (!mktGwIsPlainObject(obj)) return { ok: false, error: "bad_frame" };
  if (!mktGwCheckKeys(obj, { v: 1, auth: 1, role: 1, instanceId: 1 })) return { ok: false, error: "bad_frame" };
  if (obj.v !== MKT_GW_PROTOCOL_V) return { ok: false, error: "bad_version" };
  if (typeof obj.auth !== "string" || obj.auth.length < 16 || obj.auth.length > 512 || !/^[0-9a-f]+$/.test(obj.auth)) {
    return { ok: false, error: "bad_frame" };
  }
  if (!mktIsOwn(MKT_GW_ROLES, obj.role)) return { ok: false, error: "bad_frame" };
  if (typeof obj.instanceId !== "string" || obj.instanceId.length < 1 || obj.instanceId.length > 128) {
    return { ok: false, error: "bad_frame" };
  }
  return { ok: true, auth: obj.auth, role: obj.role, instanceId: obj.instanceId };
}

// 认证材料比对：先比长度再常数时间比较（§6.1 / §5.5）
function mktGwAuthEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length === 0) return false;
  var a = Buffer.from(provided, "utf8");
  var b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return mktGwCrypto.timingSafeEqual(a, b);
}

// ---- 请求行解析（一个连接一次请求；白名单外的动作不存在，§4.2） ----
// → { ok:true, id, generation, action, query?, leaseMs? } | { ok:false, error:"bad_frame", id:"" }
function mktGwParseRequest(line) {
  var obj;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: "bad_frame", id: "" };
  }
  if (!mktGwIsPlainObject(obj)) return { ok: false, error: "bad_frame", id: "" };
  if (!mktGwCheckKeys(obj, { id: 1, generation: 1, action: 1, query: 1, leaseMs: 1 })) {
    return { ok: false, error: "bad_frame", id: typeof obj.id === "string" ? obj.id : "" };
  }
  var id = typeof obj.id === "string" && obj.id.length >= 1 && obj.id.length <= 128 && /^[\x20-\x7e]*$/.test(obj.id) ? obj.id : null;
  if (id == null) return { ok: false, error: "bad_frame", id: "" };
  if (typeof obj.generation !== "number" || !Number.isFinite(obj.generation) || obj.generation < 0 || Math.floor(obj.generation) !== obj.generation) {
    return { ok: false, error: "bad_frame", id: id };
  }
  if (!mktIsOwn(MKT_GW_ACTIONS, obj.action)) return { ok: false, error: "bad_frame", id: id };
  if (obj.action === "query" && !mktGwIsPlainObject(obj.query)) return { ok: false, error: "bad_frame", id: id };
  if (mktGwHasOwn(obj, "leaseMs") && (typeof obj.leaseMs !== "number" || !Number.isFinite(obj.leaseMs) || obj.leaseMs < 0 || obj.leaseMs > MKT_GW_LEASE_MAX_MS)) {
    return { ok: false, error: "bad_frame", id: id };
  }
  var out = { ok: true, id: id, generation: obj.generation, action: obj.action };
  if (obj.action === "query") out.query = obj.query;
  if (mktGwHasOwn(obj, "leaseMs")) out.leaseMs = obj.leaseMs;
  return out;
}

// ---- 角色权限矩阵（架构分册 §6.2） ----
// → null（允许）| { code, message }；历史注：2026-12-07 起 MCP 不再设第二道门（ADR D34）；MCP 服务已整体移除，mcp 角色仅余网关协议面（现无客户端）
function mktGwCheckPermission(role, action, query) {
  if (action === "health") return null;
  if (action !== "query" || !mktGwIsPlainObject(query)) return { code: "invalid_data", message: "bad request" };
  if (role === "mcp") {
    var cap = typeof query.capability === "string" ? query.capability : "";
    if (cap.length === 0 || !mktIsOwn(MKT_GW_MCP_CAPABILITIES, cap)) {
      return { code: "unsupported", message: "capability not allowed for role mcp" };
    }
  }
  return null;
}

// 需求租约：mcp 一律按 0（§6.2「忽略并按 0 处理」）；peer 限 0..120000
function mktGwEffectiveLeaseMs(role, leaseMs) {
  if (role !== "peer") return 0;
  var n = Number(leaseMs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
}

// ---- 协议层错误 ----
// unauthorized / bad_version / busy / stale_generation / no_owner / timeout / cancelled 不在
// 总纲 §7 的 16 个 MarketResult 错误码表内，是网关协议层错误；绝不能经 core 的 mktErr 构造
// （mktErr 对表外码抛错）。引擎把它映射进 16 码表（见 10-engine 的 resultFromError）。
function mktGwProtocolError(code, message) {
  var e = new Error(mktScrubText(String(message || code)));
  e.code = String(code);
  e.protocol = true;
  return e;
}

// ---- 应答构造（文本一律经 mktScrubText；认证材料从不进入任何应答字段） ----
function mktGwEncodeLine(value) {
  return Buffer.from(JSON.stringify(value) + "\n", "utf8");
}

function mktGwHandshakeOk(generation, instanceId) {
  return { v: MKT_GW_PROTOCOL_V, ok: true, generation: generation, instanceId: mktScrubText(String(instanceId == null ? "" : instanceId)) };
}

function mktGwHandshakeError(error) {
  var code = mktIsOwn(MKT_GW_HANDSHAKE_ERRORS, error) ? error : "bad_frame";
  return { v: MKT_GW_PROTOCOL_V, ok: false, error: code };
}

function mktGwRequestOk(id, generation, result) {
  return { id: id, generation: generation, result: result };
}

function mktGwRequestError(id, generation, code, message) {
  var msg = mktScrubText(String(message == null ? "" : message));
  if (msg.length > 500) msg = msg.slice(0, 500) + "…";
  return { id: id, generation: generation, error: { code: String(code), message: msg } };
}

function mktGwLineFits(buf) {
  return buf.length <= MKT_GW_RESPONSE_MAX_BYTES;
}
// ===== gateway/10-server.cjs · 网关服务端（UDS；引擎本阶段只在 POSIX 上运行，架构分册 §5.8） =====
// 依据：总纲 §4.2、架构分册 §6.3/§6.4。一个连接只处理一次握手和一次请求，应答后关闭；
// 并发 ≤8（第 9 个立即 busy）、每连接空闲 5s 关、快拒计数、优雅关闭排空在途 ≤500ms。
// 关闭后不留下任何句柄与定时器；本片不做 owner 选举，也不 unlink 端点文件（那是 lifecycle 的职责，
// 见架构分册 §5.4：只有选举六步与失去所有权后的自清理允许动端点文件）。

function mktCreateGateway(deps) {
  var net = require("node:net");
  var service = deps.service;
  var endpoint = String(deps.endpoint || "");
  var log = deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var now = typeof deps.now === "function" ? deps.now : Date.now;
  var authMaterial = deps.auth;
  var token = typeof authMaterial === "string" ? authMaterial : authMaterial && authMaterial.token;
  var ownerInstanceId = deps.instanceId != null ? String(deps.instanceId) : (authMaterial && authMaterial.instanceId) || "";
  // 当前代际：lifecycle 传入 getGeneration()；缺省回退 service 上的只读视图
  var getGeneration =
    typeof deps.getGeneration === "function"
      ? deps.getGeneration
      : function () {
          if (service && typeof service.generation === "function") return service.generation();
          if (service && typeof service.generation === "number") return service.generation;
          return 0;
        };
  // 每次 accept 新连接批前的 owner 自证钩子（架构分册 §5.4）：返回 false → 立即停听
  var onAccept = typeof deps.onAccept === "function" ? deps.onAccept : null;
  // 测试可注入更短空闲窗；生产用冻结值
  var idleMs = Number.isFinite(deps.idleMs) && deps.idleMs > 0 ? Math.floor(deps.idleMs) : MKT_GW_IDLE_CLOSE_MS;

  var server = null;
  var listenState = "idle"; // idle | listening | closed
  var closing = false;
  var closeWaiter = null;
  var sockets = new Set();
  var abandoned = false;
  var stats = {
    accepted: 0,
    connections: 0,
    handshakeOk: 0,
    requests: 0,
    busy: 0,
    unauthorized: 0,
    bad_version: 0,
    bad_frame: 0,
    frame_too_large: 0,
    stale_generation: 0,
    response_too_large: 0,
    idle_closed: 0,
    aborted: 0,
    rejected: 0,
  };

  function touchStats(key) {
    stats[key] = (stats[key] || 0) + 1;
  }

  // ---- 单连接状态机 ----
  function armIdle(conn) {
    if (conn.idleTimer) clearTimeout(conn.idleTimer);
    conn.idleTimer = setTimeout(function () {
      conn.idleTimer = null;
      if (conn.done) return;
      touchStats("idle_closed");
      destroyConn(conn);
    }, idleMs);
    if (typeof conn.idleTimer.unref === "function") conn.idleTimer.unref();
  }

  function clearConnTimers(conn) {
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    if (conn.finTimer) { clearTimeout(conn.finTimer); conn.finTimer = null; }
  }

  function detachConn(conn) {
    clearConnTimers(conn);
    if (sockets.has(conn.socket)) {
      sockets.delete(conn.socket);
      stats.connections = sockets.size;
    }
    if (conn.ac) {
      conn.ac.abort();
      conn.ac = null;
      touchStats("aborted");
    }
    if (closeWaiter && closeWaiter.trySettle) closeWaiter.trySettle(); // 排空后结算关停
  }

  function destroyConn(conn) {
    conn.done = true;
    detachConn(conn);
    try { conn.socket.destroy(); } catch (e) { /* 已关 */ }
  }

  // 快拒：计数 + 可选一行应答 + 立即销毁（§6.3）
  function failFast(conn, kind, replyLine) {
    touchStats(kind);
    touchStats("rejected");
    if (replyLine) {
      try { conn.socket.write(replyLine); } catch (e) { /* destroy 兜底 */ }
    }
    destroyConn(conn);
  }

  function replyAndClose(conn, lineBuf) {
    if (conn.done) return;
    conn.done = true;
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    try { conn.socket.end(lineBuf); } catch (e) { destroyConn(conn); return; }
    // 客户端不读时避免悬挂：有限时窗后强拆（unref，结算即清）
    conn.finTimer = setTimeout(function () {
      conn.finTimer = null;
      try { conn.socket.destroy(); } catch (e) { /* 已关 */ }
    }, idleMs);
    if (typeof conn.finTimer.unref === "function") conn.finTimer.unref();
  }

  function handleHandshake(conn, lineBuf) {
    var text;
    try { text = mktGwDecodeUtf8(lineBuf); } catch (e) { return failFast(conn, "bad_frame"); }
    var hs = mktGwParseHandshake(text);
    if (!hs.ok) {
      if (hs.error === "bad_version") return failFast(conn, "bad_version", mktGwEncodeLine(mktGwHandshakeError("bad_version")));
      return failFast(conn, "bad_frame");
    }
    if (!mktGwAuthEqual(hs.auth, token)) {
      return failFast(conn, "unauthorized", mktGwEncodeLine(mktGwHandshakeError("unauthorized")));
    }
    conn.role = hs.role;
    stats.handshakeOk++;
    conn.phase = "request";
    conn.limit = MKT_GW_REQUEST_MAX_BYTES;
    try { conn.socket.write(mktGwEncodeLine(mktGwHandshakeOk(getGeneration(), ownerInstanceId))); } catch (e) { destroyConn(conn); }
  }

  function sendResult(conn, id, generation, result) {
    var okLine = mktGwEncodeLine(mktGwRequestOk(id, generation, result));
    if (!mktGwLineFits(okLine)) {
      touchStats("response_too_large");
      touchStats("rejected");
      // 应答超 2MB：安全拒绝，回小错误帧（§6.1 应答上限）
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(id, generation, "invalid_data", "response too large")));
    }
    stats.requests++;
    replyAndClose(conn, okLine);
  }

  async function handleRequest(conn, lineBuf) {
    conn.phase = "replying";
    var generation = getGeneration();
    var text;
    try { text = mktGwDecodeUtf8(lineBuf); } catch (e) {
      return failFast(conn, "bad_frame", mktGwEncodeLine(mktGwRequestError("", generation, "invalid_data", "bad_frame")));
    }
    var req = mktGwParseRequest(text);
    if (!req.ok) {
      return failFast(conn, "bad_frame", mktGwEncodeLine(mktGwRequestError(req.id || "", generation, "invalid_data", "bad_frame")));
    }
    if (req.generation !== generation) {
      touchStats("stale_generation");
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, "stale_generation", "generation mismatch")));
    }
    var perm = mktGwCheckPermission(conn.role, req.action, req.query);
    if (perm) {
      touchStats("rejected");
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, perm.code, perm.message)));
    }
    if (req.action === "health") {
      var snap;
      try { snap = await service.health(); } catch (e) {
        return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, (e && e.code) || "unavailable", (e && e.message) || "health failed")));
      }
      // 与 lifecycle 的 health() 同口径：服务层快照的 generation 是服务自己的计数，对外报选举代际
      return sendResult(conn, req.id, generation, mktGwOwnerHealthView(
        Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), ownerInstanceId, statsSnapshot()));
    }
    // query（配置写 / 凭据写 / 订阅 / 通知动作在协议层不存在，§4.2）
    var leaseMs = mktGwEffectiveLeaseMs(conn.role, req.leaseMs);
    conn.ac = new AbortController();
    var result;
    try {
      result = await service.query(req.query, { leaseMs: leaseMs, signal: conn.ac.signal });
    } catch (e) {
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, (e && e.code) || "unavailable", (e && e.message) || "query failed")));
    } finally {
      conn.ac = null;
    }
    if (conn.done) return; // 连接已断（结果按在途中止丢弃）
    sendResult(conn, req.id, generation, result);
  }

  function drain(conn) {
    if (conn.done || conn.processing) return;
    var idx = conn.buf.indexOf(0x0a);
    if (idx === -1) {
      if (conn.buf.length > conn.limit) failFast(conn, "frame_too_large");
      return;
    }
    var line = conn.buf.slice(0, idx);
    conn.buf = conn.buf.slice(idx + 1);
    if (line.length > conn.limit) return failFast(conn, "frame_too_large");
    if (conn.phase === "handshake") {
      handleHandshake(conn, line);
    } else if (conn.phase === "request") {
      conn.processing = true;
      Promise.resolve(handleRequest(conn, line)).catch(function (e) {
        log.error(mktScrubText("gateway request handler error: " + ((e && e.message) || e)));
        destroyConn(conn);
      }).then(function () {
        conn.processing = false;
        if (!conn.done && conn.buf.length > 0) drain(conn); // 请求后多余数据在 onData 拦截，此处兜底
      });
    }
  }

  function onData(conn, chunk) {
    if (conn.done) return;
    // 应答期再收到数据 = 违反一次性协议（§4.2）
    if (conn.phase === "replying") return failFast(conn, "bad_frame");
    armIdle(conn);
    conn.buf = conn.buf.length === 0 ? chunk : Buffer.concat([conn.buf, chunk]);
    drain(conn);
  }

  function attach(socket) {
    var conn = { socket: socket, phase: "handshake", buf: Buffer.alloc(0), limit: MKT_GW_HANDSHAKE_MAX_BYTES, idleTimer: null, finTimer: null, ac: null, role: null, done: false, processing: false };
    sockets.add(socket);
    stats.accepted++;
    stats.connections = sockets.size;
    armIdle(conn);
    socket.on("data", function (chunk) { onData(conn, chunk); });
    socket.on("error", function () { destroyConn(conn); });
    socket.on("close", function () { destroyConn(conn); });
  }

  function onConnection(socket) {
    if (closing) { try { socket.destroy(); } catch (e) { /* 已关 */ } return; }
    if (onAccept) {
      var ok = false;
      try { ok = onAccept() !== false; } catch (e) { ok = false; }
      if (!ok) {
        // owner 自证失败：不再收新连接，进入关停序（§5.4）
        try { socket.destroy(); } catch (e2) { /* 已关 */ }
        startClose(MKT_GW_CLOSE_GRACE_MS);
        return;
      }
    }
    if (sockets.size >= MKT_GW_MAX_CONNECTIONS) {
      touchStats("busy");
      touchStats("rejected");
      socket.on("error", function () {});
      try { socket.end(mktGwEncodeLine(mktGwHandshakeError("busy"))); } catch (e) { try { socket.destroy(); } catch (e2) { /* 已关 */ } }
      // busy 应答后立即关闭：FIN 已发，限时兜底强拆（不进 sockets 集合，无空闲定时器）
      var busyTimer = setTimeout(function () { try { socket.destroy(); } catch (e3) { /* 已关 */ } }, 1000);
      if (typeof busyTimer.unref === "function") busyTimer.unref();
      return;
    }
    attach(socket);
  }

  // ---- 生命周期 ----
  function listen() {
    return new Promise(function (resolve, reject) {
      if (listenState === "listening") return resolve();
      if (!server) {
        server = net.createServer(onConnection);
        server.on("error", function (err) {
          log.error(mktScrubText("gateway server error: " + ((err && err.code) || err.message || err)));
        });
      }
      var onErr = function (err) {
        listenState = "idle";
        reject(err);
      };
      server.once("error", onErr);
      server.listen(endpoint, function () {
        server.removeListener("error", onErr);
        listenState = "listening";
        closing = false;
        resolve();
      });
    });
  }

  function destroyAll() {
    var list = Array.from(sockets);
    for (var i = 0; i < list.length; i++) {
      try { list[i].destroy(); } catch (e) { /* 已关 */ }
    }
  }

  // 关停序（§6.4）：停 accept → 等在途应答 ≤grace → 其余 destroy → server.close。
  // 结算条件 = server 句柄已关 且 连接集合已排空（detachConn 里会计数并触发复查），
  // 保证 close() 结算时在途调用已被 abort、'close' 处理已跑完，不留半结算状态。
  function startClose(grace) {
    if (closing && closeWaiter) return closeWaiter.promise;
    closing = true;
    var st = { done: false, serverClosed: false, graceTimer: null };
    var promise = new Promise(function (resolve) {
      st.resolve = resolve;
    });
    closeWaiter = { promise: promise };
    var trySettle = function () {
      if (st.done || !st.serverClosed || sockets.size > 0) return;
      st.done = true;
      if (st.graceTimer) { clearTimeout(st.graceTimer); st.graceTimer = null; }
      closeWaiter = null;
      listenState = "closed";
      st.resolve();
    };
    closeWaiter.trySettle = trySettle;
    if (!server || listenState !== "listening") {
      st.serverClosed = true;
      destroyAll();
      trySettle();
      return promise;
    }
    st.graceTimer = setTimeout(function () { destroyAll(); }, Math.max(0, grace));
    if (typeof st.graceTimer.unref === "function") st.graceTimer.unref();
    try {
      server.close(function () {
        st.serverClosed = true;
        trySettle();
      });
    } catch (e) {
      st.serverClosed = true;
      destroyAll();
      trySettle();
    }
    return promise;
  }

  function close(opts) {
    var grace = opts && Number.isFinite(opts.drainMs) ? Math.max(0, Math.floor(opts.drainMs)) : MKT_GW_CLOSE_GRACE_MS;
    return startClose(grace);
  }

  // 被取代时的退场（架构分册 §5.4）：不调用 server.close()——libuv 会按绑定时的路径名 unlink，删掉继任者
  // 绑在同一路径的 socket。只停止接受连接、拆掉全部连接、unref；监听句柄随进程退出回收（每个网关实例
  // 最多遗留一个）。没在监听的网关照常走关停序。
  function abandon() {
    if (!server || listenState !== "listening") return startClose(0);
    abandoned = true;
    listenState = "abandoned";
    destroyAll();
    try { server.removeAllListeners("connection"); } catch (e) { /* 尽力 */ }
    try { if (typeof server.unref === "function") server.unref(); } catch (e2) { /* 尽力 */ }
    return Promise.resolve();
  }

  function statsSnapshot() {
    var out = {};
    var keys = Object.keys(stats);
    for (var i = 0; i < keys.length; i++) out[keys[i]] = stats[keys[i]];
    out.connections = sockets.size;
    out.listening = listenState === "listening";
    out.abandoned = abandoned;
    return out;
  }

  return {
    listen: listen,
    close: close,
    abandon: abandon,
    stats: statsSnapshot,
    get endpoint() { return endpoint; },
    get listening() { return listenState === "listening"; },
  };
}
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
// ===== lifecycle/00-owner.cjs · owner 选举、描述符与认证材料 =====
// 依据：架构分册 specs/market-architecture.md §5（选举算法、§5.2.5 stale 清理六步、§5.3 前置条件、§5.4 自证与失去、
// §5.8 Windows 本阶段不启用引擎——本片的选举、自证与退场全部以「端点是一个 socket 文件」为前提，只在 POSIX 上运行）。
// 总纲 §5.3「禁止删除仍存活 owner 的 socket」。
// macOS 实测（2026-12-04，Node 26 / darwin 27）：connect 到普通文件/目录 → ENOTSOCK；
// 不存在路径 → ENOENT；SIGKILL 残留 socket → ECONNREFUSED（且干净 close 会自动摘文件）。
// 因此 POSIX 的「明确的无监听」判定码 = ECONNREFUSED | ENOENT | ENOTSOCK（ENOTSOCK 是规格
// 之外补充的，普通文件永远不会是监听者；已列入最终回复待主 Agent 确认）。

var mktFs = require("node:fs");
var mktPath = require("node:path");
var mktCrypto = require("node:crypto");

var MKT_DIR_MODE = 0o700;
var MKT_FILE_MODE = 0o600;
var MKT_OWNER_DESCRIPTOR = "owner.json";
var MKT_AUTH_FILE = "auth";
var MKT_ENDPOINT_FILE = "gw.sock";
var MKT_ENDPOINT_SHORT_FILE = "m.s"; // §3.8 超长回退：端点仍在本目录，文件名省 4 字节
var MKT_STALE_MARKER_PREFIX = ".stale.";
var MKT_PLACEHOLDER_MARK = "retire"; // 监听退场占位目录里的标记文件（内容是本进程 pid）
var MKT_ELECTION_ROUNDS = 4;
var MKT_ELECTION_BACKOFF_MS = [250, 500, 1000];
var MKT_PROBE_DEFAULT_TIMEOUT_MS = 1500;

function mktIsWindows() {
  return process.platform === "win32";
}

// 「明确的无监听」判定（§5.2.3/§5.2.5 第 2 步）
var MKT_CLEAR_NO_LISTENER_CODES = { ECONNREFUSED: 1, ENOENT: 1, ENOTSOCK: 1 };

function mktIsClearNoListenerCode(code) {
  return mktIsOwn(MKT_CLEAR_NO_LISTENER_CODES, String(code));
}

function mktMarketDirOf(dataPath) {
  return mktPath.join(String(dataPath || ""), "market");
}

// POSIX socket 路径按字节计（UTF-8，不含结尾 NUL）的上限，取客户端里最严的一个：macOS 上 Node 可到 104，
// 但 MCP 客户端曾是 Python（CPython 的 socket 对 >= 104 字节报 AF_UNIX path too long，实测 103 可连）→ 取 103；
// MCP 服务已移除，103 保留不放宽——网关 bind/connect 同走此限；Linux sun_path 108 取 107。
function mktSocketPathMaxBytes() {
  return process.platform === "darwin" ? 103 : 107;
}

// 端点路径的唯一判定点（架构分册 §3.8）。POSIX = <dir>/gw.sock，放不下改 <dir>/m.s，仍放不下则 fits:false
// （调用方不启用网关、不建目录、不写文件，诊断记 endpoint-too-long；不回退 loopback、不写半截路径）。
// → { fits:true, endpoint } | { fits:false, endpoint:"" }
function mktEndpointForDir(dir) {
  var full = mktPath.join(dir, MKT_ENDPOINT_FILE);
  if (Buffer.byteLength(full) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: full };
  var short = mktPath.join(dir, MKT_ENDPOINT_SHORT_FILE);
  if (Buffer.byteLength(short) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: short };
  return { fits: false, endpoint: "" };
}

function mktPrepareMarketDir(dir) {
  try {
    mktFs.mkdirSync(dir, { recursive: true, mode: MKT_DIR_MODE });
    var st = mktFs.lstatSync(dir); // 不跟随符号链接：market/ 被预置成指向别处的链接时不启用，下面的 chmod 也不会落到目标目录
    if (!st.isDirectory()) return { ok: false, reason: "not_a_directory" };
    if ((st.mode & 0o777) !== MKT_DIR_MODE) {
      try { mktFs.chmodSync(dir, MKT_DIR_MODE); } catch (e) { return { ok: false, reason: "dir_mode" }; }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e && e.code) || "mkdir_failed" };
  }
}

// 原子写（tmp + rename；Windows 上 rename 目标存在会失败，按 extension-main.cjs 先例重试）
function mktAtomicWriteFileSync(filePath, text, mode) {
  var tmp = filePath + ".tmp-" + mktCrypto.randomBytes(6).toString("hex");
  mktFs.writeFileSync(tmp, text, { mode: mode });
  for (var i = 0; i < 3; i++) {
    try {
      mktFs.renameSync(tmp, filePath);
      try { mktFs.chmodSync(filePath, mode); } catch (e2) { /* umask 已保证 */ }
      return;
    } catch (e) {
      if (!mktIsWindows()) {
        try { mktFs.unlinkSync(tmp); } catch (e3) { /* 尽力 */ }
        throw e;
      }
      try { mktFs.unlinkSync(filePath); } catch (e4) { /* 尽力 */ }
    }
  }
  try { mktFs.unlinkSync(tmp); } catch (e5) { /* 尽力 */ }
  throw mktErr("unavailable", "atomic write failed: " + mktPath.basename(filePath));
}

function mktWriteDescriptorSync(dir, desc) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), JSON.stringify(desc) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 描述符损坏 / 无法解析 → 视同不存在（§5.7）
function mktReadDescriptor(dir) {
  try {
    var parsed = JSON.parse(mktFs.readFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function mktWriteAuthFileSync(dir, token) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_AUTH_FILE), String(token) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 认证材料：randomBytes(32) 十六进制（§5.1）；peer 同读此文件（§7.2；MCP 服务已移除）
function mktReadAuthFile(dir) {
  try {
    var t = String(mktFs.readFileSync(mktPath.join(dir, MKT_AUTH_FILE), "utf8")).trim();
    return /^[0-9a-f]{32,256}$/.test(t) ? t : null;
  } catch (e) {
    return null;
  }
}

function mktGenToken() {
  return mktCrypto.randomBytes(32).toString("hex");
}

// inode 自守 / 自证（§5.3.3、§5.4）；ENOENT → null
function mktEndpointIno(endpoint) {
  try {
    return mktFs.statSync(endpoint).ino;
  } catch (e) {
    return null;
  }
}

// ---- 监听退场（§5.4 保证链）----
// Node 的 server.close() 会让 libuv 按「绑定时的路径名」unlink 文件且不看 inode（2026-12-04 实测：继任者绑在
// 同一路径后，旧 owner 一 close 就把继任者的 socket 删了）。所以 close 之前先按 inode 判定端点归属：自己的名字
// 改名挪走再删，并用一个非空目录占住路径（bind → EADDRINUSE；候选者的自愈只认空目录或已死进程留下的占位，
// 动不了活的）。本进程 pid 写在占位目录的标记文件里，供后来的选举判断占位是不是死进程留下的。
function mktPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}

// 占位目录残留自愈（选举前调用）。→ "none"（路径上没有目录）| "healed"（已清掉）| "blocked"（活着的退场序列
// 或别的东西：不动）。只可能是上次进程在「建占位 → close → 删占位」之间退出才会留下：空目录直接删；只剩标记
// 文件且标记里的进程已不在 → 删；其它一律不动。
function mktPlaceholderHeal(endpoint) {
  var st;
  try {
    st = mktFs.lstatSync(endpoint);
  } catch (e) {
    return "none";
  }
  if (!st.isDirectory()) return "none";
  var marker = mktPath.join(endpoint, MKT_PLACEHOLDER_MARK);
  try {
    var names = mktFs.readdirSync(endpoint);
    if (names.length === 0) {
      mktFs.rmdirSync(endpoint);
      return "healed";
    }
    if (names.length === 1 && names[0] === MKT_PLACEHOLDER_MARK) {
      var pid = parseInt(String(mktFs.readFileSync(marker, "utf8")).trim(), 10);
      if (Number.isFinite(pid) && pid > 0 && !mktPidAlive(pid)) {
        mktFs.unlinkSync(marker);
        mktFs.rmdirSync(endpoint);
        return "healed";
      }
    }
  } catch (e2) { /* 读不了 / 删不掉：按 blocked 处理 */ }
  return "blocked";
}

function mktPlaceholderRemove(endpoint) {
  try { mktFs.unlinkSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK)); } catch (e) { /* 尽力 */ }
  try { mktFs.rmdirSync(endpoint); } catch (e2) { /* 尽力；留给 mktPlaceholderHeal */ }
}

// 监听退场的唯一执行点。ino = listen 成功后记下的 inode。→
//   "deposed" — 路径已是别人的：调用方绝不 close（只拆连接、unref，句柄随进程退出回收）
//   "skipped"  — 无法安全退场（改名 / 建占位失败）：按 deposed 处理
//   "retired"  — 自己的名字已挪走并删除、占位目录已就位：调用方 close 后立即 mktPlaceholderRemove
function mktRetireEndpoint(endpoint, ino) {
  if (ino == null) return "skipped";
  var inoNow = mktEndpointIno(endpoint);
  if (inoNow != null && inoNow !== ino) return "deposed";
  if (inoNow != null) {
    var retire = endpoint + MKT_STALE_MARKER_PREFIX + "retire-" + mktCrypto.randomBytes(6).toString("hex");
    try {
      mktFs.renameSync(endpoint, retire);
    } catch (e) {
      return "skipped";
    }
    var moved = mktEndpointIno(retire);
    if (moved != null && moved !== ino) {
      // stat 与 rename 之间被别人换了文件：把它的名字还回去，自己按被取代处理
      try { mktFs.renameSync(retire, endpoint); } catch (e2) { /* 尽力还原 */ }
      return "deposed";
    }
    try { mktFs.unlinkSync(retire); } catch (e3) { /* 已被并发的 .stale.* 清理删掉 */ }
  }
  try {
    mktFs.mkdirSync(endpoint, { mode: MKT_DIR_MODE });
    mktFs.writeFileSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK), String(process.pid) + "\n", { mode: MKT_FILE_MODE });
  } catch (e4) {
    mktPlaceholderRemove(endpoint);
    return "skipped";
  }
  return "retired";
}

// 探测一个端点上是否有存活 owner（connect + 完整握手）。结果：
//   { alive:true, reply } | { alive:false, code }（code 是 errno 或 TIMEOUT / BAD_REPLY / unauthorized 等）
function mktProbeOwner(endpoint, opts) {
  var net = require("node:net");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  return new Promise(function (resolve) {
    var s;
    try {
      s = net.connect(String(endpoint));
    } catch (e) {
      return resolve({ alive: false, code: (e && e.code) || "ERROR" });
    }
    var settled = false;
    var timer = setTimeout(function () {
      done({ alive: false, code: "TIMEOUT" });
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    var buf = Buffer.alloc(0);
    function done(r) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.removeAllListeners("data");
      s.removeAllListeners("error");
      s.removeAllListeners("close");
      try { s.destroy(); } catch (e) { /* 已关 */ }
      resolve(r);
    }
    s.on("error", function (e) {
      done({ alive: false, code: (e && e.code) || "ERROR" });
    });
    s.on("connect", function () {
      try {
        s.write(mktGwEncodeLine({ v: MKT_GW_PROTOCOL_V, auth: (opts && opts.token) || "", role: "peer", instanceId: (opts && opts.instanceId) || "probe" }));
      } catch (e2) {
        done({ alive: false, code: "EPIPE" });
      }
    });
    s.on("data", function (chunk) {
      if (settled) return;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      var idx = buf.indexOf(0x0a);
      if (idx === -1) {
        if (buf.length > MKT_GW_HANDSHAKE_MAX_BYTES) done({ alive: false, code: "BAD_REPLY" });
        return;
      }
      var reply;
      try {
        reply = JSON.parse(mktGwDecodeUtf8(buf.slice(0, idx)));
      } catch (e3) {
        return done({ alive: false, code: "BAD_REPLY" });
      }
      if (reply && reply.ok === true) done({ alive: true, reply: reply });
      else done({ alive: false, code: (reply && reply.error) || "BAD_REPLY" });
    });
  });
}

// §5.2.5 stale 清理六步（POSIX 唯一允许改动端点文件的路径）。返回：
//   { outcome:"cleaned", marker } — 可以立即重试 listen；marker 是本次改名文件（确认 owner 后删除；
//     ino 不一致时 marker 为 null —— 移走的可能是活监听者的文件，绝不能删，§5.2.5 第 4 步）
//   { outcome:"skip" } — 本轮放弃，回到探测循环
//   { outcome:"blocked", marker:null } — 路径上不是 socket：不动它，本次选举以 endpoint_blocked 结束
async function mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs) {
  // 0) 占位目录残留（§5.4 监听退场在删占位前退出）：空目录或标记进程已不在 → 清掉；活着的退场序列 → 不动
  if (mktPlaceholderHeal(endpoint) === "healed") return { outcome: "cleaned", marker: null };
  // 1) lstat 记 inode（不跟随符号链接）；文件已不存在 → 直接去 listen；不是 socket（含活着的占位目录、
  //    普通文件、非空目录）→ 不归我们动：blocked
  var inoX = null;
  var st1;
  try {
    st1 = mktFs.lstatSync(endpoint);
  } catch (e) {
    if (e && e.code === "ENOENT") return { outcome: "cleaned", marker: null };
    return { outcome: "skip", marker: null };
  }
  if (!st1.isSocket()) return { outcome: "blocked", marker: null };
  inoX = st1.ino;
  // 2) connect 探测，必须是明确的无监听；其它错误码一律按「未知」处理，不动文件
  var probe = await mktProbeOwner(endpoint, { timeoutMs: probeTimeoutMs });
  if (probe.alive || !mktIsClearNoListenerCode(probe.code)) return { outcome: "skip", marker: null };
  // 3) rename 改名（原子）
  var marker = endpoint + MKT_STALE_MARKER_PREFIX + instanceId;
  try {
    mktFs.renameSync(endpoint, marker);
  } catch (e2) {
    return { outcome: "skip", marker: null };
  }
  // 4) stat 改名后的文件核对 inode；三种情况都继续（§5.2.5 第 4 步）
  try {
    var st2 = mktFs.statSync(marker);
    if (st2.ino !== inoX) return { outcome: "cleaned", marker: null, note: "moved_a_live_listeners_file" };
  } catch (e3) {
    // ENOENT → 已被别的参选者处理
  }
  return { outcome: "cleaned", marker: marker };
}

// 确认成为 owner 后清理 .stale.* 残留（§5.2.5 第 6 步：它们永远不会是存活 owner 的端点）
function mktCleanupStaleMarkers(dir, ownMarker) {
  try {
    if (ownMarker) {
      try { mktFs.unlinkSync(ownMarker); } catch (e) { /* 尽力 */ }
    }
    var names = mktFs.readdirSync(dir);
    for (var i = 0; i < names.length; i++) {
      if (names[i].indexOf(MKT_STALE_MARKER_PREFIX) !== 0) continue;
      var full = mktPath.join(dir, names[i]);
      if (full === ownMarker) continue;
      try { mktFs.unlinkSync(full); } catch (e2) { /* 尽力 */ }
    }
  } catch (e3) { /* 尽力 */ }
}

// §5.3 成为 owner 的前置条件。ctx = { dir, endpoint, instanceId, token, generationBase, now }
async function mktConfirmOwnership(ctx) {
  var ino = mktEndpointIno(ctx.endpoint); // listen 后立即记录（前置条件 3 的基准）
  if (ino == null) return { ok: false, reason: "endpoint_vanished" };
  var prev = ctx.generationBase;
  var generation = (prev && typeof prev.generation === "number" && prev.generation >= 0 ? Math.floor(prev.generation) : 0) + 1;
  var written = mktWriteDescriptorSync(
    ctx.dir,
    { v: 1, protocolVersion: MKT_PROTOCOL_VERSION, instanceId: ctx.instanceId, generation: generation, endpoint: ctx.endpoint, startedAt: Math.floor(ctx.now() / 1000), state: "owner" }
  );
  if (!written) return { ok: false, reason: "descriptor_write_failed" };
  var back = mktReadDescriptor(ctx.dir); // 前置条件 2：回读 instanceId === 自己
  if (!back || back.instanceId !== ctx.instanceId) return { ok: false, reason: "descriptor_readback_failed" };
  if (mktEndpointIno(ctx.endpoint) !== ino) return { ok: false, reason: "endpoint_replaced" }; // 前置条件 3：inode 自守
  if (!mktWriteAuthFileSync(ctx.dir, ctx.token)) return { ok: false, reason: "auth_write_failed" }; // 前置条件 5
  return { ok: true, generation: generation, ino: ino };
}

// ---- 选举主流程（§5.2）。opts = { dir, endpoint, instanceId, token, bind, release, log, now, probeTimeoutMs, cancelled }
// cancelled(): 调用方的作废谓词——真则尽快以 ELECTION_CANCELLED 收尾：不再探测、不再参选、不再发起端点清理
//   （清理六步内部不再插入检查：第 4 步的 inode 核对保证移走活监听者的文件时不会删它，见 §5.2.5）
// bind(): () => Promise<{ ok:true } | { ok:false, code }> —— 由引擎提供（装配网关并 listen）
// release(): () => void —— bind 成功后确认失败时的回滚（引擎关网关）
// → { role:"owner", endpoint, generation, ino, token } | { role:"peer", endpoint, generation, instanceId }
//   | { role:"none", reason }
async function mktElectOwner(opts) {
  var dir = opts.dir;
  var endpoint = opts.endpoint;
  var instanceId = opts.instanceId;
  var token = opts.token;
  var bind = opts.bind;
  var release = opts.release || function () {};
  var now = typeof opts.now === "function" ? opts.now : Date.now;
  var probeTimeoutMs = Number.isFinite(opts.probeTimeoutMs) && opts.probeTimeoutMs > 0 ? opts.probeTimeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  var cancelled = typeof opts.cancelled === "function" ? opts.cancelled : null;

  async function tryConfirm(generationBase) {
    var confirmed = await mktConfirmOwnership({ dir: dir, endpoint: endpoint, instanceId: instanceId, token: token, generationBase: generationBase, now: now });
    if (confirmed.ok) return { role: "owner", endpoint: endpoint, generation: confirmed.generation, ino: confirmed.ino, token: token };
    release(); // 确认失败必须释放已占住的监听（描述符指向的不是我们时绝不能留下假 owner）
    if (confirmed.reason === "endpoint_replaced" || confirmed.reason === "endpoint_vanished") return null; // 回到探测循环
    return { role: "none", reason: confirmed.reason };
  }

  for (var round = 0; round < MKT_ELECTION_ROUNDS; round++) {
    if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 每轮开头：在途期间被作废就不动文件、不参选
    if (round > 0) await mktDelay(MKT_ELECTION_BACKOFF_MS[Math.min(round - 1, MKT_ELECTION_BACKOFF_MS.length - 1)]);
    // 2. 读描述符并探测现存 owner
    var desc = mktReadDescriptor(dir);
    if (desc && desc.state === "owner" && typeof desc.endpoint === "string" && desc.endpoint) {
      var probe = await mktProbeOwner(desc.endpoint, { token: mktReadAuthFile(dir), instanceId: instanceId, timeoutMs: probeTimeoutMs });
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 探测返回后再核：作废后不去清理端点
      if (probe.alive) {
        if (probe.reply && probe.reply.instanceId === desc.instanceId) {
          return { role: "peer", endpoint: desc.endpoint, generation: Number(probe.reply.generation) || 0, instanceId: desc.instanceId };
        }
        continue; // 端点被未知身份占用：不动任何文件，退避重探
      }
      if (!mktIsClearNoListenerCode(probe.code)) continue; // 未知错误：不动文件
    }
    // 4. 参选
    var bindRes = await bind();
    if (bindRes.ok) {
      var owned = await tryConfirm(desc);
      if (owned) return owned;
      continue;
    }
    var code = bindRes.code;
    if (code === "ELECTION_CANCELLED") return { role: "none", reason: code }; // 调用方已作废本次选举：立即收尾，不再清理端点或重试
    if (code === "EADDRINUSE" || code === "EEXIST") {
      // macOS 实测：活 socket 路径通常报 EADDRINUSE，但三方并发参选的竞争窗口里也观察到 EEXIST；
      // 两者同义「路径被占」，是否 stale 交给六步里的 connect 探测判定（§5.2.4/§5.2.5）
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 作废后不发起端点清理
      // 5. stale 清理六步（唯一允许动端点文件的路径）
      var cleaned = await mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs);
      if (cleaned.outcome === "blocked") return { role: "none", reason: "endpoint_blocked" };
      if (cleaned.outcome !== "cleaned") continue; // 回到第 2 步
      var bindRes2 = await bind(); // 5.5 立即重试 listen
      if (bindRes2.ok) {
        var owned2 = await tryConfirm(desc);
        if (owned2 && owned2.role === "owner") {
          mktCleanupStaleMarkers(dir, cleaned.marker); // 5.6
          return owned2;
        }
        if (owned2 === null) continue;
        return owned2; // { role:"none", reason }
      }
      continue; // 竞争败者，回到第 2 步
    }
    return { role: "none", reason: code || "listen_failed" };
  }
  return { role: "none", reason: "election_exhausted" };
}

// 停用 / 失去所有权后的描述符收尾：state:"released"（§5.4、§7.3 第 5 步）
function mktReleaseDescriptorSync(dir, generation) {
  var prev = mktReadDescriptor(dir);
  mktWriteDescriptorSync(dir, {
    v: 1,
    protocolVersion: MKT_PROTOCOL_VERSION,
    instanceId: (prev && prev.instanceId) || "",
    generation: typeof generation === "number" ? generation : (prev && prev.generation) || 0,
    endpoint: (prev && prev.endpoint) || "",
    startedAt: (prev && prev.startedAt) || 0,
    state: "released",
  });
}

// 停用 / 失去所有权后的描述符收尾，只在描述符仍是自己的时候做（state 仍是 owner 且 instanceId 相符）：
// 被取代时它已经是继任者的描述符，覆盖成 released 会让后来者跳过探测、又因端点被占而选举耗尽（级联）。
function mktReleaseDescriptorIfOwn(dir, instanceId, generation) {
  var prev = mktReadDescriptor(dir);
  if (!prev || prev.state !== "owner" || prev.instanceId !== instanceId) return false;
  mktReleaseDescriptorSync(dir, generation);
  return true;
}

function mktDelay(ms) {
  return new Promise(function (resolve) {
    var t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") t.unref();
  });
}
// ===== lifecycle/10-engine.cjs · 引擎装配与生命周期（总纲 §4.1b） =====
// owner 时在内部按跨层符号表装配 transport/service 并挂网关（登记表归服务所有，引擎只交配置与准入表）；peer 时经 connectGateway
// 只读代理（query/health + 需求租约，无推送，架构分册 §7.5）；owner 自证（§5.4：30s 周期 +
// 每次发起新一批上游请求前 + 每次 accept 新连接批）；失去所有权后的同步停止序（§5.4）。
// 本片只引用跨层符号表名字与 00-owner 的内部符号；不读环境变量；日志一律经清洗。

function mktCreateLifecycle(deps) {
  var mktCrypto = require("node:crypto");
  var dataPath = String((deps && deps.dataPath) || "");
  var now = deps && typeof deps.now === "function" ? deps.now : Date.now;
  var log = deps && deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var budgetStore = deps && deps.budgetStore;
  // 测试可注入更短的探测/自证周期；生产用架构分册 §8.3 的冻结值
  var intervals = (deps && deps.intervals) || {};
  var peerProbeMs = Number.isFinite(intervals.peerProbeMs) && intervals.peerProbeMs > 0 ? intervals.peerProbeMs : 5000;
  var ownerVerifyMs = Number.isFinite(intervals.ownerVerifyMs) && intervals.ownerVerifyMs > 0 ? intervals.ownerVerifyMs : 30000;

  var disposed = false;
  // market_watchlist / market_chip_instrument：挂载层经 applyConfig 下发的自选与芯片配置；
  // 引擎在手动刷新转发时解析（D19），服务层不读配置文件
  var cfg = { enabled: false, providers: {}, routes: {}, refreshBaseSeconds: 30, market_watchlist: { items: [] }, market_chip_instrument: null };   /* v669/ADR D34：MCP 第二道门移除，mcpEnabled 不再存在 */
  var diag = { invalidConfigKeys: 0 };
  var instanceId = mktCrypto.randomUUID();
  var generation = 0;
  var state = { role: "none", enabled: false, generation: 0, status: "disabled", reason: "default_off" };
  var service = null;
  var gateway = null;
  var transport = null;
  var ownerInfo = null; // { endpoint, ino, token }
  var peerInfo = null; // { endpoint, generation, instanceId }
  var activating = null;
  var electionEpoch = 0; // 选举代次：停用 / 关总开关 / dispose 时 +1，让在途选举作废（不落「模块已关却还在当 owner」的僵尸）
  var wanted = false;    // 调用方当前是否仍要引擎运行（activate 置真、deactivate / 关总开关置假）：作废的在途选举收尾后据此决定是否重新参选
  var pendingToken = null;
  var credentialMemo = null;   // 最近一次 setCredential 的 {id, value}：owner 未就位期间暂存，新 service 实例创建时补投。
  // 单槽前提：登记表当前唯一 needsCredential 源是 jin10（01-admission.cjs），生产只有这一个 profile；
  // 未来若加第二个 needsCredential 源，这里必须升格为按 profileId 的 Map，否则重建补投会丢非最后档。
  var peerMisses = 0;
  var eventSubs = new Set();
  var timers = new Map();

  function marketDir() {
    return mktMarketDirOf(dataPath);
  }
  function endpointPath() {
    return mktEndpointForDir(marketDir()).endpoint;
  }

  // ---- 定时器（全部 unref、按名登记，状态退出即清，架构分册 §8.3） ----
  function armTimer(name, ms, fn) {
    clearTimer(name);
    var t = setTimeout(function () {
      timers.delete(name);
      fn();
    }, ms);
    if (typeof t.unref === "function") t.unref();
    timers.set(name, t);
  }
  function clearTimer(name) {
    var t = timers.get(name);
    if (t) {
      clearTimeout(t);
      timers.delete(name);
    }
  }
  function clearAllTimers() {
    var list = Array.from(timers.values());
    for (var i = 0; i < list.length; i++) clearTimeout(list[i]);
    timers.clear();
  }

  function setState(role, status, reason) {
    state = { role: role, enabled: cfg.enabled, generation: generation, status: status, reason: reason || "" };
  }

  // 引擎结果里的错误必须落总纲 §7 的 16 码表；网关协议层错误映射为 unavailable 并以 detail 保留原码
  var MKT_PROTOCOL_ONLY_CODES = { unauthorized: 1, bad_version: 1, busy: 1, stale_generation: 1 };
  function resultFromError(err) {
    var src = err && typeof err === "object" ? err : mktErr("unavailable", String(err));
    if (src.code && mktIsOwn(MKT_PROTOCOL_ONLY_CODES, src.code)) {
      return {
        data: null,
        error: { code: "unavailable", message: mktScrubText(String(src.message || src.code)), detail: src.code },
        quality: { status: "unavailable", freshness: "unknown" },
      };
    }
    var e = mktScrubErr(src);
    return { data: null, error: { code: e.code, message: e.message }, quality: { status: "unavailable", freshness: "unknown" } };
  }

  // ---- 事件出口（总纲 §4.1 硬规则：旧代际丢弃；引擎分册 §2.9）----
  // 服务层有自己的代际计数（enable / applyConfig / 凭据档 fence 时自增），与选举代际不是同一个数：拿
  // evt.generation 和选举代际比较，会把真实服务的事件全部丢掉（真机实证）。是否「旧代」按发出事件的服务实例
  // 判定（fence / 失去所有权后 service 置空或换成新实例）；对外的 generation 一律改写为选举代际，
  // 与 state()、描述符、网关握手是同一个数。
  function deliverEvent(evt) {
    if (!evt || typeof evt !== "object") return;
    var out = Object.assign({}, evt, { generation: generation });
    var subs = Array.from(eventSubs);
    for (var i = 0; i < subs.length; i++) {
      try { subs[i](out); } catch (e) { /* 订阅者异常不外溢 */ }
    }
  }

  function ensureServices() {
    if (service) return;
    transport = mktCreateTransport({});
    // 登记表由服务按当前配置与准入表自己装配、自己重建（MC-LC-29 / MC-SVC-46）：此前引擎先建登记表再注入，
    // 服务拿不到配置、不知道哪些源启用，候选链恒为空；运行期改路由或启用状态也到不了登记表
    var fresh = mktCreateService({ now: now, transport: transport, config: cfg, admission: MARKET_PROVIDER_ADMISSION, budgetStore: budgetStore, log: log,
      // 服务层排程 / 订阅路径发起每一笔上游请求前的自证（§5.4）：还没确认 owner 或已被取代 → 不放行（路由器按
      // cancelled 结算，不计预算与熔断）；已被取代就地排一次同步停止序
      upstreamAllowed: function () {
        if (state.role !== "owner" || !ownerInfo) return false;
        if (verifyOwnershipSync()) return true;
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      },
      onEvent: function (evt) { if (service === fresh) deliverEvent(evt); } });
    service = fresh;
    try { service.enable(); } catch (e) { /* 服务自身降级 */ }
    if (credentialMemo) {   // 新实例补投最近凭据（setCredential 在 owner 未就位期间落的 memo）
      try { service.setCredential(credentialMemo.id, credentialMemo.value); } catch (e) { /* 吞错：登记门按缺凭据降级 */ }
    }
  }

  // ---- owner 自证（§5.4）----
  function verifyOwnershipSync() {
    if (!ownerInfo) return false;
    return mktEndpointIno(ownerInfo.endpoint) === ownerInfo.ino; // 只在 POSIX 上会成为 owner（Windows 本阶段不启用，§5.8）
  }

  function ownershipLoss(reason) {
    if (disposed || state.role !== "owner") return;
    generation++; // fence：旧代际的迟到结果与事件一律丢弃
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) { /* 同步停止序里的吞错 */ }
    var info = ownerInfo;
    ownerInfo = null;
    peerInfo = null;
    var gw = gateway;
    gateway = null;
    service = null;
    transport = null;
    if (gw) {
      // 被取代：绝不能 close（libuv 会按路径删掉继任者的 socket）→ shutdownGateway 走 abandon
      shutdownGateway(gw, MKT_GW_CLOSE_GRACE_MS).then(function () {
        mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); // 描述符已是继任者的就不动
      });
    } else if (info) {
      mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation);
    }
    setState("none", "idle", reason);
    startRejoinLoop(); // §5.4：状态回 none，随后按 §5.2.6 转 peer
  }

  // 已绑定网关的退场唯一入口（§5.4 保证链）。gw.__ino 是 listen 成功时记下的 inode：
  //   路径已是别人的 → 绝不 close → abandon；
  //   路径仍是自己的 → mktRetireEndpoint 改名挪位 + 占位目录就位 → close（unlink 落在目录上）→ 立即删占位
  //     （unlink 在 close() 内同步发生，实测）。
  function shutdownGateway(gw, drainMs) {
    if (!gw) return Promise.resolve();
    var verdict = mktRetireEndpoint(gw.__endpoint, gw.__ino);
    if (verdict === "deposed" || verdict === "skipped") {
      try { return gw.abandon(); } catch (e) { return Promise.resolve(); }
    }
    var p;
    try { p = gw.close({ drainMs: drainMs }); } catch (e2) { p = null; }
    if (verdict === "retired") mktPlaceholderRemove(gw.__endpoint);
    return p || Promise.resolve();
  }

  // 失去所有权后的回归（§5.4「随后按 §5.2.6 转 peer」）：每个 peer 探测周期重走一次选举——继任者已写好
  // 描述符就以 peer 身份加入，没人接管就自己重新参选。模块关闭 / deactivate 即清。
  function startRejoinLoop() {
    // 回归链直接调 startEngine()、不经过 activate()，所以必须自己看 wanted：deactivate() 不改 cfg.enabled，
    // 少了这道判断，停用后在途选举作废收尾，控制权回到下面的 .then()，下一拍又排一次回归、重新落账 owner。
    if (disposed || !wanted) return;
    armTimer("rejoin", peerProbeMs, function () {
      if (disposed || !wanted || !cfg.enabled || state.role !== "none") return;
      startEngine().catch(function (e) {
        setState("none", "failed", mktScrubText(String((e && e.code) || "rejoin_failed")));
      }).then(function () {
        if (!disposed && wanted && cfg.enabled && state.role === "none") startRejoinLoop();
      });
    });
  }

  function scheduleOwnershipLoss(reason) {
    // 从网关 accept 钩子里触发：推到下一拍，避免在连接回调内重入关停
    setImmediate(function () { ownershipLoss(reason); });
  }

  function gatewayAcceptGate() {
    // 选举 bind 进行中（state 尚为 starting、ownerInfo 未确立）：没有自证基准，必须放行——
    // 其它实例的探测握手正是这个时候打进来的，若在这里关听会让 winner 拿着一个已关闭的网关。
    if (state.role === "owner" && ownerInfo) {
      if (!verifyOwnershipSync()) {
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      }
    }
    return true;
  }

  function startOwnerVerifyTimer() {
    armTimer("ownerVerify", ownerVerifyMs, function () {
      if (state.role !== "owner") return;
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return;
      }
      startOwnerVerifyTimer();
    });
  }

  // ---- peer 探测循环（§5.2.6：连续 2 次明确无监听 → 回参选） ----
  function startPeerProbe() {
    armTimer("peerProbe", peerProbeMs, function () {
      if (disposed || state.role !== "peer" || !peerInfo) return;
      mktProbeOwner(peerInfo.endpoint, { token: mktReadAuthFile(marketDir()), instanceId: instanceId, timeoutMs: 1200 }).then(function (probe) {
        if (disposed || state.role !== "peer") return;
        if (probe.alive) {
          peerMisses = 0;
          if (probe.reply && typeof probe.reply.generation === "number") {
            peerInfo.generation = probe.reply.generation;
            generation = probe.reply.generation;
            setState("peer", "active", "");
          }
          startPeerProbe();
          return;
        }
        if (mktIsClearNoListenerCode(probe.code)) {
          peerMisses++;
          if (peerMisses >= 2) {
            peerMisses = 0;
            peerInfo = null;
            setState("none", "starting", "owner_lost");
            startEngine().catch(function (e) {
              setState("none", "failed", mktScrubText(String((e && e.code) || "reelection_failed")));
            });
            return;
          }
        }
        startPeerProbe();
      });
    });
  }

  // ---- 选举与装配 ----
  function bindGateway(epoch) {
    // 每次参选 bind 都用新网关实例：失败的 listen（如 EADDRINUSE）会留下不可复用的 server 句柄
    return new Promise(function (resolve) {
      // 选举已作废（在途时被停用 / 关总开关 / dispose）：不装配、不占端口，立即回报，选举主流程据此收尾
      if (epoch !== electionEpoch) { resolve({ ok: false, code: "ELECTION_CANCELLED" }); return; }
      ensureServices();
      var fresh = mktCreateGateway({
        service: service,
        auth: pendingToken,
        endpoint: endpointPath(),
        log: log,
        now: now,
        instanceId: instanceId,
        getGeneration: function () { return generation; },
        onAccept: gatewayAcceptGate,
      });
      fresh.__endpoint = endpointPath();
      fresh.__ino = null;
      fresh.listen().then(
        function () {
          fresh.__ino = mktEndpointIno(fresh.__endpoint);
          if (epoch !== electionEpoch) { // listen 成功的同一拍里选举已被作废：按退场流程收掉刚占的端口
            shutdownGateway(fresh, 0);
            resolve({ ok: false, code: "ELECTION_CANCELLED" });
            return;
          }
          var old = gateway;
          gateway = fresh;
          if (old && old !== fresh) shutdownGateway(old, 0);
          resolve({ ok: true });
        },
        function (err) {
          try { fresh.close({ drainMs: 0 }); } catch (e2) { /* 尽力 */ }
          resolve({ ok: false, code: (err && err.code) || "listen_failed" });
        }
      );
    });
  }

  function releaseGatewayBind() {
    var gw = gateway;
    gateway = null;
    shutdownGateway(gw, 0);
  }

  async function startEngine() {
    var dir = marketDir();
    // Windows 本阶段不启用引擎（架构分册 §5.8）：与端点预算判定同样的零足迹——不建目录、不参选、不监听、不写任何文件
    if (mktIsWindows()) {
      setState("none", "failed", "platform-unsupported");
      log.warn(mktScrubText("market engine: not supported on this platform (platform-unsupported), gateway not started"));
      return;
    }
    // 端点路径预算（架构分册 §3.8 第 3 步）：放不下就不启用网关——不建目录、不参选、不写任何文件。
    // 先于 mktPrepareMarketDir 判定，留不下空的 market/ 目录；日志不带路径。
    if (!mktEndpointForDir(dir).fits) {
      setState("none", "failed", "endpoint-too-long");
      log.warn(mktScrubText("market engine: endpoint path too long (endpoint-too-long), gateway not started"));
      return;
    }
    var prep = mktPrepareMarketDir(dir);
    if (!prep.ok) {
      setState("none", "failed", "unconfigured");
      return;
    }
    var epoch = electionEpoch;
    pendingToken = mktGenToken(); // owner 换代即换 token（§5.5）
    var election = await mktElectOwner({
      dir: dir,
      endpoint: endpointPath(),
      instanceId: instanceId,
      token: pendingToken,
      bind: function () { return bindGateway(epoch); },
      release: releaseGatewayBind,
      log: log,
      now: now,
      cancelled: function () { return disposed || epoch !== electionEpoch; }, // 选举主流程每轮开头与探测返回后各问一次
    });
    if (epoch !== electionEpoch) {
      // 选举在途时被停用 / 关总开关 / dispose：统一走 §5.4 的退场流程——没落账时 fence 只是把 bind 入口已经建好的
      // 服务实例停掉；确认流程若已落账（监听 + owner 描述符），顺带收掉监听并把自己的描述符写成 released，不留
      // 僵尸 owner。角色与启停状态保持调用方停用时留下的样子（没落账时 reason 也保持）；调用方此刻仍要引擎
      // 运行（停用后立刻又 activate，复用的正是这次在途启动）则按新代次重新参选
      var landed = election.role === "owner";
      if (landed) {
        ownerInfo = { endpoint: election.endpoint, ino: election.ino, token: election.token };
        generation = election.generation;
        log.info(mktScrubText("market engine: election cancelled after confirm, released"));
      }
      fence(landed ? "election_cancelled" : (state.reason || "election_cancelled"));
      if (disposed || !wanted) return;
      return startEngine();
    }
    if (disposed) return;
    if (election.role === "owner") {
      ownerInfo = { endpoint: election.endpoint, ino: election.ino, token: election.token };
      generation = election.generation;
      setState("owner", "active", "");
      startOwnerVerifyTimer();
      log.info(mktScrubText("market engine: owner at gen " + generation));
    } else if (election.role === "peer") {
      peerInfo = { endpoint: election.endpoint, generation: election.generation, instanceId: election.instanceId };
      generation = election.generation;
      peerMisses = 0;
      setState("peer", "active", "");
      startPeerProbe();
      log.info(mktScrubText("market engine: peer of gen " + generation));
    } else {
      gateway = null;
      setState("none", "failed", mktScrubText(String(election.reason || "election_failed")));
    }
  }

  // ---- 对外 API（总纲 §4.1b） ----
  async function activate() {
    if (disposed) return state;
    if (state.role === "owner" || state.role === "peer") return state;
    wanted = true;
    if (activating) return activating; // 复用在途启动；它在途期间被停用过的话，引擎会在收尾后按新代次重新参选
    activating = (async function () {
      try {
        if (!cfg.enabled) {
          setState("none", "disabled", "disabled_by_config");
          return state;
        }
        setState("none", "starting", "");
        await startEngine();
      } catch (e) {
        setState("none", "failed", mktScrubText(String((e && e.code) || "activate_failed")));
        log.warn(mktScrubText("market activate failed: " + ((e && e.message) || e)));
      } finally {
        activating = null;
      }
      return state;
    })();
    return activating;
  }

  // 同步 fence（§7.3）：≤300ms、幂等、不等待网络回包
  function fence(reason) {
    generation++;
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) { /* 吞错 */ }
    var info = ownerInfo;
    var gw = gateway;
    ownerInfo = null;
    peerInfo = null;
    service = null;
    gateway = null;
    transport = null;
    shutdownGateway(gw, 0); // 监听退场（§5.4 保证链；角色尚未自证失败但实际已被取代时走 abandon）
    if (info) mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); // ≤50ms 同步原子写；只动自己的描述符
    setState("none", cfg.enabled ? "idle" : "disabled", reason);
  }

  function deactivate() {
    if (disposed) return state;
    wanted = false;
    electionEpoch++; // 作废在途选举
    if (state.role === "none" && !service && !gateway && !ownerInfo && timers.size === 0) {
      setState("none", cfg.enabled ? "idle" : "disabled", "deactivated"); // 幂等
      return state;
    }
    fence("deactivated");
    return state;
  }

  function dispose() {
    if (disposed) return;
    deactivate();
    eventSubs.clear();
    disposed = true;
  }

  function applyConfig(patch) {
    if (disposed || !patch || typeof patch !== "object") return;
    var next = { enabled: cfg.enabled, providers: cfg.providers, routes: cfg.routes, refreshBaseSeconds: cfg.refreshBaseSeconds,
      market_watchlist: cfg.market_watchlist, market_chip_instrument: cfg.market_chip_instrument };
    if (mktGwHasOwn(cfg, "market_provider_consents")) next.market_provider_consents = cfg.market_provider_consents; // 从未下发过 = 键不存在 = 两道门（D27 兼容语义）
    if (mktGwHasOwn(patch, "enabled")) {
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
      else { next.enabled = false; diag.invalidConfigKeys++; } // 总开关非法按关闭（总纲 §4.4）
    }
    if (mktGwHasOwn(patch, "providers")) {
      if (patch.providers && typeof patch.providers === "object" && !Array.isArray(patch.providers)) next.providers = patch.providers;
      else { next.providers = {}; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "routes")) {
      if (patch.routes && typeof patch.routes === "object" && !Array.isArray(patch.routes)) next.routes = patch.routes;
      else { next.routes = {}; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "refreshBaseSeconds")) {
      var n = Number(patch.refreshBaseSeconds);
      if (Number.isFinite(n)) next.refreshBaseSeconds = Math.min(120, Math.max(30, n)); // clamp 30..120（§3.6）
      else { next.refreshBaseSeconds = 30; diag.invalidConfigKeys++; }
    }
    // 手动刷新的自选与芯片（D19）：只取 items 里的非空字符串并去重、截到自选上限；非法形态按空表记账。
    // 上限 50 与 core 的 watchlistMax 一致（gateway/lifecycle 桩拼接作用域没有 core 限额表，这里用字面量）
    if (mktGwHasOwn(patch, "market_watchlist")) {
      var wl = patch.market_watchlist;
      var rawItems = wl && typeof wl === "object" && !Array.isArray(wl) && Array.isArray(wl.items) ? wl.items : null;
      if (rawItems) {
        var items = [];
        for (var wi = 0; wi < rawItems.length && items.length < 50; wi++) {
          if (typeof rawItems[wi] === "string" && rawItems[wi] && items.indexOf(rawItems[wi]) < 0) items.push(rawItems[wi]);
        }
        next.market_watchlist = { items: items };
      } else { next.market_watchlist = { items: [] }; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "market_chip_instrument")) {
      if (typeof patch.market_chip_instrument === "string" && patch.market_chip_instrument) next.market_chip_instrument = patch.market_chip_instrument;
      else { next.market_chip_instrument = null; diag.invalidConfigKeys++; }
    }
    // 逐源同意记录（D27/E06）：第三道门的输入。对象形态 {源id:{admission,at}}；非法形态整键记账丢弃（保持旧值）。
    if (mktGwHasOwn(patch, "market_provider_consents")) {
      var cs = patch.market_provider_consents;
      if (cs && typeof cs === "object" && !Array.isArray(cs)) {
        var consents = {};
        for (var ck in cs) {
          if (!mktGwHasOwn(cs, ck)) continue;
          var cv = cs[ck];
          if (cv && typeof cv === "object" && !Array.isArray(cv) && typeof cv.admission === "string" && cv.admission) {
            consents[ck] = { admission: cv.admission, at: typeof cv.at === "number" && Number.isFinite(cv.at) ? cv.at : 0 };
          }
        }
        next.market_provider_consents = consents;
      } else { diag.invalidConfigKeys++; } // 非法形态：保持旧值（next 初始化已带 cfg 旧值）
    }
    var wasEnabled = cfg.enabled;
    cfg = next;
    // 服务在（含选举中已装配、尚未自证为 owner）就交配置：服务是配置的唯一消费者，漏交一次它就停在旧配置上
    if (service) {
      try { service.applyConfig(cfg); } catch (e) { /* 服务侧降级 */ }
    }
    if (wasEnabled && !cfg.enabled) {
      wanted = false;
      electionEpoch++; // 作废在途选举
      if (state.role === "owner" || state.role === "peer") {
        fence("config_disabled");
        return;
      }
    }
    if (!cfg.enabled) setState("none", "disabled", "disabled_by_config");
    else if (state.role === "none" && state.status === "disabled") setState("none", "idle", "");
  }

  // ---- peer 代理（架构分册 §7.5）：一次性请求 + 短需求租约，无推送 ----
  function clampLease(ms) {
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
  }

  async function proxyRequest(body) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var auth = mktReadAuthFile(marketDir());
      if (!auth || !peerInfo) return null;
      var client;
      try {
        client = connectGateway(peerInfo.endpoint, { auth: auth, role: "peer", instanceId: instanceId, timeoutMs: 5000 });
      } catch (e) {
        return { error: resultFromError(e).error };
      }
      try {
        var reply = await client.request(body);
        return reply;
      } catch (e2) {
        if (e2 && e2.code === "stale_generation") continue; // 重读描述符重握手（§7.5）
        return { error: resultFromError(e2).error };
      } finally {
        try { client.close(); } catch (e3) { /* 尽力 */ }
      }
    }
    return { error: { code: "unavailable", message: "owner generation changed" } };
  }

  async function proxyQuery(query, opts) {
    var reply = await proxyRequest({ action: "query", query: query, leaseMs: clampLease(opts && opts.leaseMs) });
    if (!reply) return resultFromError(mktErr("no_owner", "no owner"));
    if (reply.error) return { data: null, error: reply.error, quality: { status: "unavailable", freshness: "unknown" } };
    return reply.result;
  }

  async function proxyHealth() {
    var reply = await proxyRequest({ action: "health" });
    if (!reply || reply.error) return { role: "peer", error: (reply && reply.error) || { code: "no_owner", message: "owner absent" } };
    var snap = reply.result && typeof reply.result === "object" ? reply.result : {};
    return Object.assign({}, snap, { role: "peer" });
  }

  async function query(q, opts) {
    if (disposed) return resultFromError(mktErr("disabled", "engine disposed"));
    if (!cfg.enabled) return resultFromError(mktErr("disabled", "market disabled"));
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return resultFromError(mktErr("no_owner", "ownership lost"));
      }
      try {
        return await service.query(q, { signal: opts && opts.signal, leaseMs: opts && opts.leaseMs });
      } catch (e) {
        return resultFromError(e);
      }
    }
    if (state.role === "peer") return proxyQuery(q, opts);
    return resultFromError(mktErr("no_owner", "no owner"));
  }

  // 手动刷新（D19 完整 spec 透传）：owner 走 service.refresh({scope, instrumentId?, range?, instrumentIds?})——
  // watchlist 的 items 由引擎解析 cfg.market_watchlist 携带（服务层不读配置文件）、chip 由引擎解析
  // cfg.market_chip_instrument；peer 同语义降级为对应能力的代理查询（instrumentIds 一律进 params）。
  function watchItemsOf() {
    var wl = cfg.market_watchlist;
    var items = wl && typeof wl === "object" && !Array.isArray(wl) && Array.isArray(wl.items) ? wl.items : [];
    var out = [];
    for (var i = 0; i < items.length; i++) {
      if (typeof items[i] === "string" && items[i] && out.indexOf(items[i]) < 0) out.push(items[i]);
    }
    return out;
  }
  function chipInstrumentOf() {
    // 缺省芯片优先取 core 的 MKT_DEFAULT_CHIP_INSTRUMENT（真实拼接作用域有 core 层）；
    // gateway/lifecycle 桩拼接作用域没有 core 符号，落回同一字面量（改目录时与 core/04 同步）
    return (typeof cfg.market_chip_instrument === "string" && cfg.market_chip_instrument) ||
      (typeof MKT_DEFAULT_CHIP_INSTRUMENT === "string" && MKT_DEFAULT_CHIP_INSTRUMENT) ||
      "commodity:spot:XAUUSD";
  }

  async function refresh(spec) {
    var s = spec && typeof spec === "object" && !Array.isArray(spec) ? spec : {};
    var scope = typeof s.scope === "string" ? s.scope : "chip";
    if (disposed || !cfg.enabled) return [resultFromError(mktErr("disabled", "market disabled"))];
    if (scope !== "chip" && scope !== "watchlist" && scope !== "quote") {
      return [resultFromError(mktErr("invalid_data", "unknown refresh scope"))];
    }
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return [resultFromError(mktErr("no_owner", "ownership lost"))];
      }
      var fwd = { scope: scope };
      if (typeof s.instrumentId === "string" && s.instrumentId) fwd.instrumentId = s.instrumentId;
      if (typeof s.range === "string" && s.range) fwd.range = s.range;
      if (scope === "watchlist") fwd.instrumentIds = watchItemsOf();
      if (scope === "chip" && !fwd.instrumentId) fwd.instrumentId = chipInstrumentOf();
      try {
        var out = await service.refresh(fwd);
        return Array.isArray(out) ? out : [out];
      } catch (e) {
        return [resultFromError(e)];
      }
    }
    if (state.role === "peer") {
      if (scope === "watchlist") {
        var items = watchItemsOf();
        if (!items.length) return [];
        return [await proxyQuery({ capability: "quote.batch", params: { instrumentIds: items } }, { leaseMs: 0 })];
      }
      if (scope === "quote") {
        if (typeof s.instrumentId !== "string" || !s.instrumentId) {
          return [resultFromError(mktErr("invalid_data", "quote refresh needs instrumentId"))];
        }
        var range = typeof s.range === "string" && s.range ? s.range : "1d";
        return [
          await proxyQuery({ capability: "quote.latest", instrumentId: s.instrumentId, params: {} }, { leaseMs: 0 }),
          await proxyQuery({ capability: "chart.intraday", instrumentId: s.instrumentId, params: { range: range } }, { leaseMs: 0 }),
        ];
      }
      var chip = (typeof s.instrumentId === "string" && s.instrumentId) || chipInstrumentOf();
      return [await proxyQuery({ capability: "quote.latest", instrumentId: chip, params: {} }, { leaseMs: 0 })];
    }
    return [resultFromError(mktErr("no_owner", "no owner"))];
  }

  // 诊断页「测试连接」：owner → service.probe（只打指定的源；绕过熔断 OPEN 与 quota 暂停，
  // 是 quota 暂停的第二条恢复路径，见 services/05）。网关协议没有 probe 动作：peer 按普通
  // query 代理到 owner（无绕过，只作连通性诊断）。
  async function probe(providerId, capability) {
    var cap = String(capability || "");
    if (disposed || !cfg.enabled) return resultFromError(mktErr("disabled", "market disabled"));
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return resultFromError(mktErr("no_owner", "ownership lost"));
      }
      try {
        if (typeof service.probe === "function") return await service.probe(String(providerId || ""), cap);
        return await service.query({ capability: cap }, { leaseMs: 0 });
      } catch (e) {
        return resultFromError(e);
      }
    }
    if (state.role === "peer") {
      var q = { capability: cap };
      if (cap === "quote.latest" || cap === "chart.intraday") {
        q.instrumentId = MKT_DEFAULT_CHIP_INSTRUMENT;
        if (cap === "chart.intraday") q.params = { range: "1d" };
      }
      return proxyQuery(q, { leaseMs: 0 });
    }
    return resultFromError(mktErr("no_owner", "no owner"));
  }

  // owner 的健康快照：与网关应答同一视图（role / owner.instanceId / gateway 诊断块）
  function ownerHealthView(snap) {
    var stats = null;
    try { stats = gateway ? gateway.stats() : null; } catch (e) { stats = null; }
    // 服务层快照里的 generation 是服务自己的计数；对外的健康快照一律报选举代际（与描述符、握手同一个数）
    return mktGwOwnerHealthView(
      Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), instanceId, stats);
  }

  function health() {
    if (state.role === "owner" && service) {
      try {
        var snap = service.health();
        return Promise.resolve(snap).then(ownerHealthView, function (e) { return Object.assign(resultFromError(e), { role: "owner" }); });
      } catch (e) {
        return Promise.resolve(Object.assign(resultFromError(e), { role: "owner" }));
      }
    }
    if (state.role === "peer") return proxyHealth();
    return Promise.resolve({ role: "none", status: state.status, reason: state.reason, generation: generation });
  }

  function subscribe(demand) {
    if (state.role !== "owner" || !service) return null; // peer 无推送（§7.5）
    try { return service.subscribe(demand); } catch (e) { return null; }
  }

  function unsubscribe(subscriberId) {
    if (state.role !== "owner" || !service) return;
    try { service.unsubscribe(subscriberId); } catch (e) { /* 吞错 */ }
  }

  function setCredential(profileId, value) {
    // 凭据备忘录（2026-12-07 修复）：挂载层 boot 是「先 setCredential 再 activate」的顺序，owner 未就位时
    // 直接丢会让 needsCredential 源（金十）整个不在册（日历恒 no approved provider，状态文件 credentialSet
    // 还照写 true 掩盖）。记下最近一次值，owner 侧每个新 service 实例创建时补投——owner 失而复得重建
    // service 的路径同样靠它。凭据不出本进程、不落盘，peer 仍不外发。
    credentialMemo = { id: profileId == null ? "" : String(profileId), value: value == null ? null : value };
    // 直投门只看 service 在不在（bindGateway 先建 service 后落账 owner 的窗口内来的新值也要进本次实例，
    // 否则挂载侧 pushedCredential 同值短路会把它丢到下次重建才生效）；凭据不出本进程：peer 不外发，
    // bind 后竞选失败的残留实例同样只进本地（上游请求仍被 upstreamAllowed 挡住）。
    if (!service) return;
    try { service.setCredential(profileId, value); } catch (e) { /* 吞错 */ }
  }

  // 清空 L2 缓存与 last-good：同步、幂等；不动本地日预算计数、不动熔断状态、不发任何请求。
  // peer / none / disposed：no-op（网关协议层没有这个动作，只影响本进程 owner 的服务）。
  function clearCache() {
    if (disposed) return;
    if (state.role === "owner" && service && typeof service.clearCache === "function") {
      try { service.clearCache(); } catch (e) { /* 吞错 */ }
    }
  }

  function onEvent(cb) {
    if (typeof cb !== "function" || disposed) return function () {};
    eventSubs.add(cb);
    return function () { eventSubs.delete(cb); };
  }

  return {
    activate: activate,
    deactivate: deactivate,
    dispose: dispose,
    state: function () { return { role: state.role, enabled: state.enabled, generation: generation, status: state.status, reason: state.reason }; },
    applyConfig: applyConfig,
    query: query,
    refresh: refresh,
    probe: probe,
    subscribe: subscribe,
    unsubscribe: unsubscribe,
    health: health,
    setCredential: setCredential,
    clearCache: clearCache,
    onEvent: onEvent,
    // 诊断只读视图（视图 diagnostics 分节用；非 §4.1b 冻结面）
    __diag: function () { return { instanceId: instanceId, diag: diag, timers: timers.size, endpoint: dataPath ? endpointPath() : "" }; },
  };
}
// ===== lifecycle/20-cli.cjs · 命令行自检与健康查询（引擎分册 §3） =====
// 只有离线 --selftest 与经网关的 --health 两个入口；不读任何环境变量（D14）。
// 退出码：--selftest 0 通过 / 2 失败；--health 0 正常 / 3 网关不可达 / 4 认证失败 / 5 代际不符。
// 命令行逻辑收在 mktRunCli 内，可在注入桩的情况下测试；仅 require.main === module 时真正运行。

function mktCliSilentLog() {
  return { info: function () {}, warn: function () {}, error: function () {} };
}

function mktCliFlagValue(args, flag) {
  var idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return String(args[idx + 1]);
}

var MKT_ERROR_CODE_EXPECTED = [
  "disabled", "no_owner", "unconfigured", "unsupported", "auth", "quota", "rate_limit",
  "timeout", "network", "http", "parse", "invalid_data", "stale", "budget", "cancelled", "unavailable",
];

// 离线自检（零联网、零写盘）：→ Promise<0|2>
async function mktCliSelftest() {
  await null; // 拼接作用域里 90-exports 的 VERSION 在本片之后赋值；让过模块体再自检
  var results = [];
  function check(name, ok) {
    results.push({ name: name, ok: !!ok });
  }
  check("symbol_mktErr", typeof mktErr === "function");
  check("symbol_mktScrubText", typeof mktScrubText === "function");
  check("symbol_mktScrubErr", typeof mktScrubErr === "function");
  check("symbol_mktIsOwn", typeof mktIsOwn === "function");
  check("symbol_mktCreateService", typeof mktCreateService === "function");
  check("symbol_mktBuildRegistry", typeof mktBuildRegistry === "function");
  check("symbol_mktCreateTransport", typeof mktCreateTransport === "function");
  check("symbol_mktCreateGateway", typeof mktCreateGateway === "function");
  check("symbol_connectGateway", typeof connectGateway === "function");
  check("symbol_mktCreateLifecycle", typeof mktCreateLifecycle === "function");
  check("protocol_version", MKT_PROTOCOL_VERSION === 1);
  check("version", typeof VERSION === "string" && VERSION.length > 0);
  check(
    "provider_admission_snapshot",
    Array.isArray(PROVIDER_ADMISSION) && PROVIDER_ADMISSION.length > 0 && Object.isFrozen(PROVIDER_ADMISSION)
      && PROVIDER_ADMISSION.every(function (rec) { return Object.isFrozen(rec); })
  );
  var errorCodeCount = Array.isArray(MKT_ERRORS) ? MKT_ERRORS.length : Object.keys(MKT_ERRORS).length;
  var allCodes = true;
  for (var i = 0; i < MKT_ERROR_CODE_EXPECTED.length; i++) {
    if ((Array.isArray(MKT_ERRORS) ? MKT_ERRORS : Object.keys(MKT_ERRORS)).indexOf(MKT_ERROR_CODE_EXPECTED[i]) < 0) allCodes = false;
  }
  check("error_code_table_complete", allCodes && errorCodeCount === 16);

  // 准入 × 启用 fail-closed（D08）：配置里没有显式启用的源 → 登记源数为 0、任一查询返回 unavailable、传输层零调用
  // （用空配置装配真实登记表：已准入的源没被用户启用也不登记）
  var transportCalls = 0;
  var baseTransport = mktCreateTransport({});
  var countingTransport = function (url, opts, call) {
    transportCalls++;
    return baseTransport(url, opts, call);
  };
  var admission = typeof MARKET_PROVIDER_ADMISSION === "undefined" ? null : MARKET_PROVIDER_ADMISSION;
  var reg = mktBuildRegistry({ config: {}, admission: admission });
  check("admission_fail_closed_registry_empty", Array.isArray(reg.providers) && reg.providers.length === 0);
  var svc = mktCreateService({ now: Date.now, transport: countingTransport, registry: reg, log: mktCliSilentLog(), onEvent: function () {} });
  var queryRes = null;
  try {
    svc.enable(); // 模块启用后仍须 fail-closed（未启用时回 disabled，验不到准入）
    queryRes = await svc.query({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD" });
    svc.disable();
  } catch (e) {
    queryRes = null;
  }
  check("query_unavailable_without_registered_provider", !!(queryRes && queryRes.error && queryRes.error.code === "unavailable"));
  check("zero_transport_calls_without_registered_provider", transportCalls === 0);

  var failed = [];
  for (var j = 0; j < results.length; j++) {
    if (!results[j].ok) failed.push(results[j].name);
  }
  if (failed.length > 0) {
    try { process.stderr.write(mktScrubText("selftest failed: " + failed.join(",")) + "\n"); } catch (e2) { /* 尽力 */ }
    return 2;
  }
  return 0;
}

// 机器协议的 JSON 输出不进 mktScrubText：那是日志行脱敏（截到 200 字符、遮盖长 hex），
// 套在 JSON 上会把输出截成坏 JSON。JSON.stringify 自身已转义 C0 控制字符；这里只兜掉
// DEL / C1 控制字符与行分隔符（替换成空格不会破坏 JSON），不截断、不改任何数值。
function mktCliJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, " ");
}

// --health --dir <market 目录>（任务冻结形状）：读 owner.json 与 auth，以 peer 角色连网关发 health。
// 同时接受 --socket <端点路径>（引擎分册 §3 的形状）：端点直接给定，auth 与描述符取其所在目录。
async function mktCliHealth(args, io) {
  var dir = mktCliFlagValue(args, "--dir");
  var socketOverride = mktCliFlagValue(args, "--socket");
  if (!dir && socketOverride) dir = mktPath.dirname(socketOverride);
  if (!dir) {
    io.err(mktCliJson({ error: { code: "invalid_data", message: "missing --dir <market-dir> (or --socket <endpoint>)" } }));
    return 2;
  }
  var desc = mktReadDescriptor(dir);
  var token = mktReadAuthFile(dir);
  var endpoint = socketOverride || (desc && desc.endpoint);
  if (!endpoint || !token) {
    io.err(mktCliJson({ error: { code: "no_owner", message: "no owner descriptor or auth material" } }));
    return 3;
  }
  var client;
  try {
    client = connectGateway(endpoint, { auth: token, role: "peer", instanceId: "market-health-cli", timeoutMs: 5000 });
  } catch (e) {
    io.err(mktCliJson({ error: { code: (e && e.code) || "no_owner" } }));
    return 3;
  }
  try {
    var reply = await client.request({ id: "health", generation: desc && typeof desc.generation === "number" ? desc.generation : 0, action: "health" });
    if (reply && reply.error) {
      var code0 = reply.error.code || "unavailable";
      io.err(mktCliJson({ error: { code: code0 } }));
      return code0 === "stale_generation" ? 5 : 3;
    }
    io.out(mktCliJson(reply && mktGwHasOwn(reply, "result") ? reply.result : reply));
    return 0;
  } catch (e) {
    var code = (e && e.code) || "no_owner";
    io.err(mktCliJson({ error: { code: code } }));
    if (code === "unauthorized") return 4;
    if (code === "stale_generation") return 5;
    return 3; // no_owner / timeout / busy / bad_version 等：网关不可达族
  } finally {
    try { client.close(); } catch (e2) { /* 尽力 */ }
  }
}

// → Promise<exitCode>；io = { out(str), err(str) }（缺省接 process.stdout/stderr）
function mktRunCli(argv, io) {
  var out = io && typeof io.out === "function" ? io.out : function (s) { try { process.stdout.write(s + "\n"); } catch (e) { /* 尽力 */ } };
  var err = io && typeof io.err === "function" ? io.err : function (s) { try { process.stderr.write(s + "\n"); } catch (e) { /* 尽力 */ } };
  var consoleIo = { out: out, err: err };
  var args = Array.isArray(argv) ? argv : [];
  if (args[0] === "--selftest") {
    return mktCliSelftest().then(function (code) {
      if (code === 0) out("selftest ok");
      return code;
    });
  }
  if (args[0] === "--health") return mktCliHealth(args.slice(1), consoleIo);
  err("usage: market-engine.cjs --selftest | --health --dir <market-dir>");
  return Promise.resolve(2);
}

if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  mktRunCli(typeof process !== "undefined" ? process.argv.slice(2) : []).then(
    function (code) {
      if (typeof process !== "undefined") process.exitCode = Number(code) || 0;
    },
    function (e) {
      if (typeof process !== "undefined") {
        try { process.stderr.write(mktScrubText(String((e && e.message) || e)) + "\n"); } catch (e2) { /* 尽力 */ }
        process.exitCode = 2;
      }
    }
  );
}
// ===== lifecycle/90-exports.cjs · 引擎对外导出（总纲 §4.1b，最后一片） =====
// 挂载模块与命令行只用这一层；加载期零副作用（上面所有分片只声明，不监听、不定时、不联网）。
// PROVIDER_ADMISSION 是准入登记表的只读快照（数组形状，与 providers 层的登记表一致）：
// 挂载层在模块关闭（不启动引擎）时也要能读准入状态给设置页显示；数组和每一项都冻结。

var VERSION = "3.0.0-a.1";

function mktFreezeAdmissionSnapshot(src) {
  var list = Array.isArray(src) ? src
    : (src && typeof src === "object" && Array.isArray(src.providers) ? src.providers : []);
  return Object.freeze(list.map(function (rec) {
    return Object.freeze(Object.assign({}, rec));
  }));
}

var PROVIDER_ADMISSION = mktFreezeAdmissionSnapshot(MARKET_PROVIDER_ADMISSION);

module.exports = Object.freeze({
  VERSION: VERSION,
  PROTOCOL_VERSION: MKT_PROTOCOL_VERSION,
  PROVIDER_ADMISSION: PROVIDER_ADMISSION,
  createMarketLifecycle: mktCreateLifecycle,
  connectGateway: connectGateway,
});
