/* providers/08-frankfurter.cjs —— Frankfurter 适配器（承载 ECB 参考汇率，免 Key 批次 A3）。
 * Frankfurter 是承载欧洲央行（ECB）每日参考汇率的社区开放 API（ECB 本身没有官方 API）：每个 TARGET
 * 工作日约 16:00 CET 更新当日参考价。/latest 一次带
 * base=EUR 即覆盖全部 31 币种 → quote.latest / quote.batch 共用一次请求，交叉/倒挂方向换算
 * 统一走 calcFxRate（apiBase 固定 "EUR"；查表只认自有属性；非正/非有限 → null）。
 * providerSymbols.frankfurter 形如 "EUR/USD"（三字码，登记时白名单校验，fail-closed）。
 * /latest 只有单日参考价：open/high/low/昨收/量一律 null（不伪造）；providerTimestamp =
 * body.date 的 UTC 零点（T-1 参考价的日期），warnings: ["ecb-daily-reference"]。
 * chart.ohlc 走 <start>..<end>?base=<base>&symbols=<quote>：日参考序列
 * open=high=low=close=rate、volume null，warnings: ["ecb-reference-single-rate"]；日期窗按
 * limit×1.6 + 8 自然日取（覆盖周末与 TARGET 假日），末尾裁 limit 根；守卫照
 * provCheckOhlcSeries（16 自然日口径，长假日不误杀）。
 * 授权：接口站点的使用条款 2026-12-09 未归档 → cachePolicy 按最严（不持久化、不再分发），仅内存展示。 */
"use strict";

const PROV_FX_API = "https://api.frankfurter.dev/v1";
const PROV_FX_BODY_BYTES = 256 * 1024;
const PROV_FX_BATCH_MAX = 32;

/* 日期串 → UTC 零点 ms；格式不符/假日期（2026-02-30）→ null，绝不滚日。 */
function fxDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === String(dateStr) ? ts : null;
}

function fxIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 精确汇率方向换算：apiBase 是取数基准（本适配器固定 "EUR"）。apiBase === base 直接取
 * rates[quote]；apiBase === quote 取 1 / rates[base]；其余交叉 rates[quote] / rates[base]。
 * 查表只认自有属性（mktIsOwn）；任何非正/非有限 → null。 */
function calcFxRate(base, quote, apiBase, rates) {
  const t = rates != null && typeof rates === "object" ? rates : null;
  if (t == null || typeof base !== "string" || typeof quote !== "string" || typeof apiBase !== "string") return null;
  let r = null;
  if (apiBase === base) {
    r = provNum(mktIsOwn(t, quote));
  } else if (apiBase === quote) {
    const rb = provNum(mktIsOwn(t, base));
    r = rb != null && rb > 0 ? 1 / rb : null;
  } else {
    const rq = provNum(mktIsOwn(t, quote));
    const rb = provNum(mktIsOwn(t, base));
    r = rq != null && rb != null && rb > 0 ? rq / rb : null;
  }
  return r != null && Number.isFinite(r) && r > 0 ? r : null;
}

function mktFrankfurterCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → ins
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.frankfurter) continue;
    if (!/^[A-Z]{3}\/[A-Z]{3}$/.test(String(ins.providerSymbols.frankfurter))) continue;   // 只认 "BASE/QUOTE" 三字码
    byId[ins.id] = ins;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function pairOf(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    const s = ins && ins.providerSymbols.frankfurter ? String(ins.providerSymbols.frankfurter) : null;
    if (!s) return null;
    return { base: s.slice(0, 3), quote: s.slice(4, 7) };
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.frankfurter ? ins.providerSymbols.frankfurter : null;
  }

  async function fxLatest(call) {
    let res;
    try {
      res = await call.transport.fetch(PROV_FX_API + "/latest?base=EUR", { method: "GET", limitBytes: PROV_FX_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "frankfurter", "quote"); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "frankfurter JSON 解析失败");
    if (body == null || typeof body !== "object" || typeof body.date !== "string" || fxDayTs(body.date) == null ||
      body.rates == null || typeof body.rates !== "object") {
      throw mktErr("parse", "frankfurter latest: unexpected shape");
    }
    return body;
  }

  /* /latest 单日参考价 → Quote：只有 price 与日期，其余字段 null（T-1 官方参考价没有盘中量价）。 */
  function fxQuote(instrumentId, body) {
    const p = pairOf(instrumentId);
    const ins = mktIsOwn(byId, instrumentId);
    const rate = calcFxRate(p.base, p.quote, "EUR", body.rates);
    if (rate == null) throw mktErr("invalid_data", "frankfurter: pair not covered by ECB table");
    return provQuote({
      instrumentId,
      name: ins && ins.name ? ins.name.zh : null,
      price: rate,
      change: null,
      changePercent: null,
      open: null,
      high: null,
      low: null,
      previousClose: null,
      volume: null,
      providerTimestamp: fxDayTs(body.date),
    });
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    if (!pairOf(id)) throw mktErr("unsupported", "frankfurter: no symbol for instrument");
    const body = await fxLatest(call);
    const q = fxQuote(id, body);
    return { quote: q, providerTimestamp: q.providerTimestamp, warnings: ["ecb-daily-reference"] };
  }

  /* 批量：一次 /latest 覆盖全部 31 币种；不在 ECB 表里的对只丢该项（服务层标 missing）。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "frankfurter: batch size out of range");
    for (const id of ids) {
      if (!pairOf(id)) throw mktErr("unsupported", "frankfurter: no symbol for instrument");
    }
    const body = await fxLatest(call);
    const quotes = [];
    for (const id of ids) {
      try { quotes.push(fxQuote(id, body)); }
      catch (e) {
        if (e instanceof MarketError && e.code === "invalid_data") continue;
        throw e;
      }
    }
    if (!quotes.length) throw mktErr("parse", "frankfurter batch: no usable rows");
    return { quotes, providerTimestamp: quotes[0].providerTimestamp, warnings: ["ecb-daily-reference"] };
  }

  /* 日参考序列：日期窗 = limit×1.6 + 8 自然日（周末与 TARGET 假日按日历折算），末尾裁 limit 根。
   * 单利率日序列：open=high=low=close=rate、volume null（provBars 统一升序去重/假日期丢弃）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const p = pairOf(id);
    if (!p) throw mktErr("unsupported", "frankfurter: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const nowMs = call.now != null ? call.now : Date.now();
    const endMs = fxDayTs(fxIsoDay(nowMs));
    const startMs = endMs - (Math.ceil(limit * 1.6) + 8) * 24 * 3600 * 1000;
    const url = PROV_FX_API + "/" + fxIsoDay(startMs) + ".." + fxIsoDay(endMs) +
      "?base=" + encodeURIComponent(p.base) + "&symbols=" + encodeURIComponent(p.quote);
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes: PROV_FX_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "frankfurter", "chart.ohlc"); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "frankfurter JSON 解析失败");
    if (body == null || typeof body !== "object" || body.rates == null || typeof body.rates !== "object") {
      throw mktErr("parse", "frankfurter timeseries: unexpected shape");
    }
    const rows = [];
    for (const day of Object.keys(body.rates)) {
      const r = provNum(mktIsOwn(body.rates[day], p.quote));
      if (r == null) continue;
      rows.push([day, r, r, r, r, null]);
    }
    const bars = provBars(rows, (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "frankfurter timeseries: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, nowMs);   // 序列已死 / 末根在未来 → 不当活数据给出去（16 自然日口径，长假日不误杀）
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["ecb-reference-single-rate"] };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "frankfurter: capability not declared");
  }

  const manifest = {
    id: "frankfurter",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.frankfurter,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: "ECB reference rates (via Frankfurter API)",
    admission: "APPROVED",                          // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   // 条款未归档：按最严
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "delayed", limits: { maxBodyBytes: PROV_FX_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "delayed", limits: { batchMax: PROV_FX_BATCH_MAX, maxBodyBytes: PROV_FX_BODY_BYTES } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "delayed", limits: { maxBars: 320, maxBodyBytes: PROV_FX_BODY_BYTES } },
    ],
  };

  return {
    id: "frankfurter",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
