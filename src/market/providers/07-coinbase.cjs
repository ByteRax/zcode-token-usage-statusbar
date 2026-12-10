/* providers/07-coinbase.cjs —— Coinbase Exchange 公开行情适配器（USD 现货，免 Key 批次 A3）。
 * 符号形如 BTC-USD：登记时严守 USD 计价（非 -USD 后缀一律不登记，绝不混用 USDT）。
 * /products/<pid>/stats 是 24h 滚动统计：无昨收、无独立时间戳——providerTimestamp 只认响应头
 * date（服务器观测时刻，transport 透传小写键 headers.date），解析不了就 null，绝不用本地
 * fetchedAt 冒充；附 warnings: ["24h-rolling-stats"]。previousClose 恒 null（不拿 open 顶替）。
 * /products/<pid>/candles 行序 [timeSec, low, high, open, close, volume]——[1] 低 [2] 高 [3] 开
 * [4] 收，与直觉不同，摆错会把低当开（字段序实测核对）。返回降序，取回后升序化。
 * granularity 按 range：1h→60 / 4h→300 / 1d→900（缺省 1d）；日线固定 86400，单次至多 300 根
 * （上游上限，limit 超出时按 300 根返回）。分时只产 IntradayPoint（收盘价序列）。
 * 本批（A3）单资产报价按新契约返回 { quote }（旧批次 sina 是 { quotes:[q] }），由主控集成的
 * 引擎按此消费。 */
"use strict";

const PROV_CB_API = "https://api.exchange.coinbase.com";
const PROV_CB_CANDLE_MAX = 300;          // /candles 单次至多 300 根（上游上限）
const PROV_CB_BODY_BYTES = 1024 * 1024;

function mktCoinbaseCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → ins
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.coinbase) continue;
    const pid = String(ins.providerSymbols.coinbase);
    if (!/^[A-Za-z0-9.\-]+-USD$/.test(pid)) continue;   // 严守 USD 现货；USDT 等其它计价一律不登记（fail-closed）
    byId[ins.id] = ins;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.coinbase ? ins.providerSymbols.coinbase : null;
  }

  async function cbGetJson(pathAndQuery, capability, call) {
    let res;
    try {
      res = await call.transport.fetch(PROV_CB_API + pathAndQuery, { method: "GET", limitBytes: PROV_CB_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "coinbase", capability); }
    return provParseJson(provDecodeUtf8(res.bytes), "coinbase JSON 解析失败");
  }

  /* 报价：24h 滚动统计。change = last − open、changePercent 按 open>0 才算。 */
  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const pid = symbolFor(id);
    if (!pid) throw mktErr("unsupported", "coinbase: no symbol for instrument");
    let res;
    try {
      res = await call.transport.fetch(PROV_CB_API + "/products/" + encodeURIComponent(pid) + "/stats", { method: "GET", limitBytes: 64 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "coinbase", "quote.latest"); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "coinbase stats JSON 解析失败");
    if (body == null || typeof body !== "object") throw mktErr("parse", "coinbase stats: unexpected shape");
    const price = provNum(body.last);
    if (price == null) throw mktErr("parse", "coinbase stats: no last");
    const open = provNum(body.open);
    /* 时间只认响应头 date（服务器观测时刻）；解析不了 → null，绝不用 fetchedAt 冒充 */
    let ts = res.headers && res.headers.date != null ? Date.parse(String(res.headers.date)) : NaN;
    ts = Number.isFinite(ts) ? ts : null;
    const bad = provCheckTimestamp(ts, call.now, MKT_LIMITS.quoteMaxAgeMs);   // null 时守卫自动放行
    if (bad) throw bad;
    const ins = mktIsOwn(byId, id);
    const q = provQuote({
      instrumentId: id,
      name: ins && ins.name ? ins.name.zh : null,
      price,
      change: open != null ? provRound(price - open, 8) : null,
      changePercent: open != null && open > 0 ? provRound((price - open) / open * 100, 2) : null,
      open,
      high: provNum(body.high),
      low: provNum(body.low),
      previousClose: null,             // 24h 滚动统计无昨收：null，不拿 open 顶替
      volume: provNum(body.volume),
      providerTimestamp: ts,
    });
    return { quote: q, providerTimestamp: ts, warnings: ["24h-rolling-stats"] };
  }

  /* 分时：candles 收盘价序列。先按 range 窗截尾（最新根 − 窗长），再按 points 裁；
   * 守卫查返回窗（升序、不在未来、序列没死——crypto 24/7 无休市误杀）。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const pid = symbolFor(id);
    if (!pid) throw mktErr("unsupported", "coinbase: no symbol for instrument");
    const range = request.params && request.params.range != null ? String(request.params.range) : "1d";
    const granularity = range === "1h" ? 60 : range === "4h" ? 300 : 900;
    const body = await cbGetJson("/products/" + encodeURIComponent(pid) + "/candles?granularity=" + String(granularity), "chart.intraday", call);
    if (!Array.isArray(body)) throw mktErr("invalid_data", "coinbase candles: unexpected shape");
    const points = [];
    const seen = Object.create(null);
    for (const r of body) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const sec = provNum(r[0]);
      const close = provNum(r[4]);
      if (sec == null || close == null) continue;
      const ts = Math.floor(sec * 1000);
      if (seen[ts]) continue;
      seen[ts] = true;
      points.push(provPoint({ timestamp: ts, price: close, volume: provNum(r[5]) }));
    }
    if (!points.length) throw mktErr("unavailable", "coinbase candles: empty series", { detail: "empty-series" });
    points.sort((a, b) => a.timestamp - b.timestamp);
    const rangeSpanMs = range === "1h" ? 3600 * 1000 : range === "4h" ? 4 * 3600 * 1000 : 24 * 3600 * 1000;
    const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
    const cutoff = points[points.length - 1].timestamp - rangeSpanMs;
    const windowed = points.filter((p) => p.timestamp >= cutoff).slice(-want);
    const bad = provCheckIntradaySeries(windowed, call.now, rangeSpanMs, null);
    if (bad) throw bad;
    return { points: windowed, providerTimestamp: windowed[windowed.length - 1].timestamp, warnings: [] };
  }

  /* 日线：granularity=86400。字段序 [timeSec, low, high, open, close, volume] → 摆成
   * provBars 的 [日期, 开, 高, 低, 收, 量]（升序去重、缺价行丢弃都在 provBars）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const pid = symbolFor(id);
    if (!pid) throw mktErr("unsupported", "coinbase: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const body = await cbGetJson("/products/" + encodeURIComponent(pid) + "/candles?granularity=86400", "chart.ohlc", call);
    if (!Array.isArray(body)) throw mktErr("invalid_data", "coinbase daily candles: unexpected shape");
    const rows = [];
    for (const r of body) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const sec = provNum(r[0]);
      if (sec == null) continue;
      rows.push([
        new Date(sec * 1000).toISOString().slice(0, 10),
        provNum(r[3]), provNum(r[2]), provNum(r[1]), provNum(r[4]), provNum(r[5]),
      ]);
    }
    const bars = provBars(rows, (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "coinbase daily candles: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };   // 上游单次至多 300 根：limit > 300 时按上游上限返回
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "coinbase: capability not declared");
  }

  const manifest = {
    id: "coinbase",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.coinbase,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: "Coinbase Exchange",
    admission: "APPROVED",                       // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 64 * 1024 } },
      { capability: "chart.intraday", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: PROV_CB_BODY_BYTES, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: PROV_CB_CANDLE_MAX, maxBodyBytes: PROV_CB_BODY_BYTES } },
    ],
  };

  return {
    id: "coinbase",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
