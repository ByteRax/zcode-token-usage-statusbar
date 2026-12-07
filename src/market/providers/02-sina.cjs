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
