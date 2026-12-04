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
