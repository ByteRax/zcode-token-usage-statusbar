/* providers/06-coingecko.cjs —— CoinGecko 公开行情适配器（加密货币，免 Key 公开官方源批次 A3）。
 * 免 Key 公开请求即可用；用户可选配 Demo Key：只作为 x-cg-demo-api-key 请求头存在，绝不拼进
 * URL（与金十 Token 同纪律，错误/日志一律不回显）。带凭据被拒（上游 401/403 或错误体
 * status.error_code=10002）→ auth 不降级（可修复，非瞬败）；无凭据时的 401/403 是反爬 →
 * provWrapErr 按 http 瞬败（引擎分册 MC-PROV-05）。429 → rate_limit：HTTP 429 由 transport
 * 归一并带 Retry-After 的 retryAt，原样透传；错误体 429 无 Retry-After，按缺省冻结补 retryAt。
 * /coins/markets 单次 ids 上限 32（与 MKT_LIMITS.batchMax 同值）；last_updated 是 ISO 串 →
 * UTC epoch ms。/coins/markets 无今开 → null（不拿 24h 高低冒充）；previousClose =
 * price − price_change_24h（上游 24h 口径），change/changePercent 由上游直给。
 * market_chart 是「点序列」不是 OHLC：只产 IntradayPoint（volume 恒 null，明确不是 OHLC），
 * 附 warnings: ["market-chart-points"]；先按 range 截尾（最新点 − 窗长），再按 points 裁。
 * /coins/ohlc 的 K 线粒度随 days 变（2026-12-09 实测：days=30 → 180 根 4 小时 K；days=90 → 4 天一根）：
 * 公开档没有日粒度，所以固定取 days=30（4 小时 K）再按 UTC 日聚合成规范 OHLCBar（volume 恒 null，
 * 约 30 根日线），附 warnings: ["ohlc-aggregated-from-4h"]；limit 超出可得根数时按实际返回。
 * instrument.search 走 /search，命中项不是目录品种：providerSymbol/sourceProvider 供服务层
 * 组 instrumentId。本批（A3）单资产报价按新契约返回 { quote }（旧批次 sina 是 { quotes:[q] }），
 * 由主控集成的引擎按此消费。 */
"use strict";

const PROV_CG_API = "https://api.coingecko.com/api/v3";
const PROV_CG_BATCH_MAX = 32;            // /coins/markets ids 上限（与 MKT_LIMITS.batchMax 同值）
const PROV_CG_BODY_BYTES = 1024 * 1024;

/* 上游错误体归一：{status:{error_code,error_message}}。10002（Demo Key 无效/缺失鉴权）→ auth；
 * 429 → rate_limit（无 Retry-After，按缺省冻结补 retryAt）；其余 → invalid_data。消息过
 * mktScrubText，不带原文。 */
function provCgBodyErr(body, call) {
  const st = body != null && typeof body === "object" && body.status != null && typeof body.status === "object" ? body.status : null;
  const code = provNum(st && st.error_code);
  if (code == null) throw mktErr("parse", "coingecko: unexpected payload");
  const msg = mktScrubText(st && st.error_message != null ? String(st.error_message) : "error_code " + code);
  if (code === 10002) throw mktErr("auth", "coingecko: " + msg);
  if (code === 429) {
    const e = mktErr("rate_limit", "coingecko: " + msg);
    e.retryAt = (call && call.now != null ? call.now : Date.now()) + MKT_LIMITS.rateLimitDefaultMs;
    throw e;
  }
  throw mktErr("invalid_data", "coingecko: " + msg);
}

function mktCoingeckoCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → ins
  const idByCoin = Object.create(null);   // coinId → instrumentId
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.coingecko) continue;
    const cid = String(ins.providerSymbols.coingecko);
    byId[ins.id] = ins;
    idByCoin[cid] = ins.id;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.coingecko ? ins.providerSymbols.coingecko : null;
  }

  /* 免 Key 公开请求；有凭据只带头不进 URL。带凭据被 auth 拒不降级（可修复）；无凭据的
   * 401/403 按 provWrapErr 降 http 瞬败。429 原样透传（transport 已附 retryAt）。 */
  async function cgGet(pathAndQuery, capability, call) {
    const cred = call && call.credential != null && call.credential !== "" ? String(call.credential) : null;
    let res;
    try {
      res = await call.transport.fetch(PROV_CG_API + pathAndQuery, {
        method: "GET",
        headers: cred ? { "x-cg-demo-api-key": cred } : {},
        limitBytes: PROV_CG_BODY_BYTES,
      }, call);
    } catch (e) {
      if (cred && e instanceof MarketError && e.code === "auth") {
        throw mktErr("auth", "coingecko: demo key rejected", { httpStatus: e.httpStatus });
      }
      throw provWrapErr(e, "coingecko", capability);
    }
    return res;
  }

  async function cgGetJson(pathAndQuery, capability, call) {
    const res = await cgGet(pathAndQuery, capability, call);
    return provParseJson(provDecodeUtf8(res.bytes), "coingecko JSON 解析失败");
  }

  /* /coins/markets 行 → Quote。previousClose = price − change（上游 24h 口径）。 */
  function cgQuoteFromRow(row, instrumentId, nowMs) {
    const c = row == null ? {} : row;
    if (typeof c.id !== "string" || c.id === "") throw mktErr("parse", "coingecko quote: no coin id");
    const price = provNum(c.current_price);
    if (price == null) throw mktErr("parse", "coingecko quote: no current_price");
    let ts = typeof c.last_updated === "string" && c.last_updated !== "" ? Date.parse(c.last_updated) : NaN;
    ts = Number.isFinite(ts) ? ts : null;
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    const change = provNum(c.price_change_24h);
    return provQuote({
      instrumentId,
      name: c.name == null ? null : String(c.name),
      price,
      change,
      changePercent: provNum(c.price_change_percentage_24h),
      open: null,                       // /coins/markets 无今开：null，不拿 24h 高低冒充
      high: provNum(c.high_24h),
      low: provNum(c.low_24h),
      previousClose: change != null ? provRound(price - change, 8) : null,
      volume: provNum(c.total_volume),
      providerTimestamp: ts,
    });
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const rows = await cgGetJson("/coins/markets?vs_currency=usd&ids=" + encodeURIComponent(cid) + "&price_change_percentage=24h", "quote.latest", call);
    if (!Array.isArray(rows)) provCgBodyErr(rows, call);
    const row = rows.find((r) => r != null && r.id === cid);
    if (!row) throw mktErr("unavailable", "coingecko: coin missing in response", { detail: "empty-series" });
    const q = cgQuoteFromRow(row, id, call.now);
    return { quote: q, providerTimestamp: q.providerTimestamp };
  }

  /* 批量：单请求 ≤32 个 id；上游缺行/单行解析失败只丢该项，缺失由服务层标 missing。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "coingecko: batch size out of range");
    const coinIds = [];
    for (const id of ids) {
      const cid = symbolFor(id);
      if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
      coinIds.push(cid);
    }
    const rows = await cgGetJson("/coins/markets?vs_currency=usd&ids=" + coinIds.map(encodeURIComponent).join(",") + "&price_change_percentage=24h", "quote.batch", call);
    if (!Array.isArray(rows)) provCgBodyErr(rows, call);
    const byCid = Object.create(null);
    for (const r of rows) {
      if (r != null && typeof r.id === "string") byCid[r.id] = r;
    }
    const quotes = [];
    let latest = null;
    for (const cid of coinIds) {
      const row = mktIsOwn(byCid, cid);
      if (!row) continue;
      let q;
      try { q = cgQuoteFromRow(row, mktIsOwn(idByCoin, cid), call.now); }
      catch (e) {
        if (e instanceof MarketError && (e.code === "parse" || e.code === "invalid_data")) continue;
        throw e;
      }
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (!quotes.length) throw mktErr("parse", "coingecko batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  /* 分时：market_chart（days=1，≈5 分钟点距）只产 IntradayPoint，明确不是 OHLC。
   * 先按 range 截尾（最新点 − 窗长），再按 points 裁；守卫查返回窗。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const body = await cgGetJson("/coins/" + encodeURIComponent(cid) + "/market_chart?vs_currency=usd&days=1", "chart.intraday", call);
    if (body == null || typeof body !== "object" || !Array.isArray(body.prices)) provCgBodyErr(body, call);
    const range = request.params && request.params.range != null ? String(request.params.range) : "1d";
    const spanMs = range === "1h" ? 3600 * 1000 : range === "4h" ? 4 * 3600 * 1000 : 24 * 3600 * 1000;
    const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
    const points = [];
    const seen = Object.create(null);
    for (const r of body.prices) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const ts = provNum(r[0]);
      const price = provNum(r[1]);
      if (ts == null || price == null || seen[ts]) continue;
      seen[ts] = true;
      points.push(provPoint({ timestamp: ts, price, volume: null }));
    }
    if (!points.length) throw mktErr("unavailable", "coingecko market_chart: empty series", { detail: "empty-series" });
    points.sort((a, b) => a.timestamp - b.timestamp);
    const cutoff = points[points.length - 1].timestamp - spanMs;
    const windowed = points.filter((p) => p.timestamp >= cutoff).slice(-want);
    /* 时间守卫：升序、不在未来；窗内最老一点不早于「最新 − 窗长」（按构造成立，防御上游乱序）。 */
    const bad = provCheckIntradaySeries(windowed, call.now, spanMs, null);
    if (bad) throw bad;
    return { points: windowed, providerTimestamp: windowed[windowed.length - 1].timestamp, warnings: ["market-chart-points"] };
  }

  /* 日K：/coins/ohlc days=30（4 小时 K，公开档无日粒度）。行 [tsMs, o, h, l, c] → 按 UTC 日聚合：
   * open 取首值、close 取末值、high/low 取极值；日期取 UTC 零点。volume 恒 null。
   * 上游若改变粒度（步长 ≥ 24h 的根不得再聚合冒充日线）→ invalid_data，不交付假日线。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const body = await cgGetJson("/coins/" + encodeURIComponent(cid) + "/ohlc?vs_currency=usd&days=30", "chart.ohlc", call);
    if (!Array.isArray(body)) provCgBodyErr(body, call);
    /* 粒度守卫：相邻根步长 ≥ 24h 说明上游给的已不是日内 K（如 4 天一根），聚合出来会是一根根假日线。 */
    let prevTs = null;
    for (const r of body) {
      const t0 = Array.isArray(r) ? provNum(r[0]) : null;
      if (t0 != null && prevTs != null && t0 - prevTs >= 24 * 3600e3) {
        throw mktErr("invalid_data", "coingecko ohlc: candle granularity is not sub-day", { detail: "granularity" });
      }
      if (t0 != null) prevTs = t0;
    }
    const rows = [];
    for (const r of body) {
      if (!Array.isArray(r) || r.length < 5) continue;
      const ts = provNum(r[0]);
      const o = provNum(r[1]), h = provNum(r[2]), l = provNum(r[3]), c = provNum(r[4]);
      if (ts == null || o == null || h == null || l == null || c == null) continue;
      rows.push({ ts, o, h, l, c });
    }
    rows.sort((a, b) => a.ts - b.ts);
    const byDay = Object.create(null);
    const days = [];
    for (const r of rows) {
      const key = new Date(r.ts).toISOString().slice(0, 10);
      const b = mktIsOwn(byDay, key);
      if (!b) {
        byDay[key] = { key, open: r.o, high: r.h, low: r.l, close: r.c };
        days.push(byDay[key]);
        continue;
      }
      if (r.h > b.high) b.high = r.h;
      if (r.l < b.low) b.low = r.l;
      b.close = r.c;
    }
    const bars = provBars(days, (d) => [d.key, d.open, d.high, d.low, d.close, null], 1);
    if (!bars.length) throw mktErr("unavailable", "coingecko ohlc: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["ohlc-aggregated-from-4h"] };
  }

  /* 搜索：/search?query=<kw>，有界返回 ≤limit 条。空关键词零请求返回空（无「列目录」语义）。 */
  async function executeSearch(request, call) {
    const kw = request.params && request.params.keyword != null ? String(request.params.keyword).trim() : "";
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(50, Math.floor(request.params.limit))) : 20;
    if (kw === "") return { results: [], providerTimestamp: null };
    const body = await cgGetJson("/search?query=" + encodeURIComponent(kw), "instrument.search", call);
    if (body == null || typeof body !== "object" || !Array.isArray(body.coins)) provCgBodyErr(body, call);
    const results = [];
    for (const c of body.coins) {
      const o = c == null ? {} : c;
      if (typeof o.id !== "string" || o.id === "") continue;
      const nm = o.name == null ? "" : String(o.name);
      results.push({
        symbol: o.symbol != null ? String(o.symbol) : null,
        name: { zh: nm, en: nm },
        exchange: "CRYPTO",
        currency: "USD",
        kind: "crypto",
        providerSymbol: o.id,
        sourceProvider: "coingecko",
        marketCapRank: provNum(o.market_cap_rank),
      });
      if (results.length >= limit) break;
    }
    return { results, providerTimestamp: null };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    if (request.capability === "instrument.search") return executeSearch(request, call);
    throw mktErr("unsupported", "coingecko: capability not declared");
  }

  const manifest = {
    id: "coingecko",
    version: "2026.12",
    authType: "optional_header",
    priority: PROV_DEFAULT_PRIORITY.coingecko,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: "Data provided by CoinGecko",
    admission: "APPROVED",                        // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: PROV_CG_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "live", limits: { batchMax: PROV_CG_BATCH_MAX, maxBodyBytes: PROV_CG_BODY_BYTES } },
      { capability: "chart.intraday", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: PROV_CG_BODY_BYTES, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: 31, maxBodyBytes: PROV_CG_BODY_BYTES } },   // 公开档约 30 根日线
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  return {
    id: "coingecko",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
