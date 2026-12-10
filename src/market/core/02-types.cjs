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

/* MarketResult 骨架（契约分册 §3）。marketStatus 取 quality.marketStatus（V4：由经验证交易时钟给出，
 * open/pre-market/post-market/lunch-break/closed/holiday/unknown）；缺省 "unknown"，绝不猜。 */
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
      marketStatus: quality.marketStatus == null ? "unknown" : String(quality.marketStatus),
      marketVerified: quality.marketVerified === true,
      marketSession: quality.marketSession == null ? null : String(quality.marketSession),
      calendarNote: quality.calendarNote == null ? null : String(quality.calendarNote),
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
    } else if (rule.type === "bool") {
      if (typeof v !== "boolean") return { ok: false, reason: "type:" + key };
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
