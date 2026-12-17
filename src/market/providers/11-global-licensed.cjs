/* providers/11-global-licensed.cjs —— 官方授权 REST 适配器批次：tickflow / twelvedata / finnhub。
 * 鉴权位置各随上游：tickflow/finnhub 走请求头，twelvedata 只认 query 参数 apikey（头方式上游不读）——
 * 三源同为用户自备 API key 的凭据门控源（authType 非 none）：
 *   - 缺凭据直接 mktErr("unconfigured", "<id>: api key required")，零请求（登记门之外的自证防御）；
 *   - 凭据只存在于请求头（X-API-Key / "Authorization: apikey …" / X-Finnhub-Token），绝不进
 *     URL 查询串，绝不进错误消息（出口再过一层凭据原文清洗，与金十同构，MC-PROV-14）；
 *   - HTTP 401/403 → auth、429 → rate_limit（含 retryAt/retryAfterMs）由传输层铸好，
 *     provLicWrapErr 原样保留——绝不走免 key 源的 provWrapErr（那里 401/403 是反爬、会被吞成 http）；
 *   - 授权条款未取得：cachePolicy 一律按最严（persist/redistribute=false，strictest，同金十）。
 * 各源字段口径（2026-12 离线编写，凭真实账号准入后实测校准，同金十先例）：
 *   - tickflow：中美港历史 K 线与报价；/v1/quotes 缺价时回退 /v1/klines 末两根归一（不重复伪造）；
 *   - twelvedata：全球股票/ETF/外汇/加密（2026-12-17 退役出登记表，适配器留档不注册）；time_series 原生 adjusted 布尔（只有有/无调整两档），
 *     目录 adjust 词汇 none→adjusted=false、forward/backward→adjusted=true（bars.adjustment 记请求值）；
 *   - finnhub：free 档只声明 search/quote/news/fundamental metric/market-status，
 *     premium-only 的 chart.ohlc 与 calendar.economic 绝不声明。
 * TD /quote 的 datetime 是交易所本地时刻串且无时区字段：只有 ISO 带时区或纯日期才解
 * providerTimestamp，裸本地时刻记 null（freshness 由服务层标 unknown），不猜时区。 */
"use strict";

const PROV_TF_URL = "https://api.tickflow.org";
const PROV_TD_URL = "https://api.twelvedata.com";
const PROV_FH_URL = "https://finnhub.io";
const PROV_TF_ADJUSTS = ["none", "forward", "backward"];
const PROV_TD_MS_DAY = 86400e3;

/* 授权源共用错误归一：与 provWrapErr 的唯一差别是 auth / rate_limit 原样上抛（凭据源
 * 401/403 是真认证失败要冻结凭据档，429 要带 retryAt 让调度器按限流冻结）。 */
function provLicWrapErr(e, providerId, capability) {
  if (e instanceof MarketError) {
    if (e.code === "auth" || e.code === "rate_limit") return e;
    if (e.code === "cancelled") return mktErr("cancelled");
    return e;
  }
  return mktErr("network", providerId + " " + capability + " request failed");
}

/* 第二层凭据清洗（源适配器出口）：错误消息里出现凭据原文一律替换为 "[redacted]"（只读时放弃）。 */
function provLicScrubErr(e, key) {
  if (e && key && typeof e.message === "string" && e.message.indexOf(key) >= 0) {
    try { e.message = e.message.split(key).join("[redacted]"); } catch (err) { /* 只读放弃 */ }
  }
  return e;
}

/* 凭据自证：缺凭据零请求。trim 防纯空白串假凭据。 */
function provLicKeyOf(call, providerId) {
  const k = call && call.credential != null ? String(call.credential).trim() : "";
  if (!k) throw mktErr("unconfigured", providerId + ": api key required");
  return k;
}

/* 授权源共用 GET+JSON：headers 由各源注入凭据头；错误统一过 provLicWrapErr + 凭据清洗。 */
async function provLicFetchJson(url, headers, limitBytes, providerId, capability, call, key) {
  let res;
  try {
    res = await call.transport.fetch(url, { method: "GET", headers, limitBytes }, call);
  } catch (e) { throw provLicScrubErr(provLicWrapErr(e, providerId, capability), key); }
  return provLicScrubErr(provParseJson(provDecodeUtf8(res.bytes), providerId + " " + capability + " JSON 解析失败"), key);
}

function provLicStr(v) { return v == null ? null : String(v); }

/* epoch ms → "YYYY-MM-DD"（UTC 日切；日历窗口参数用）。 */
function provLicUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 源时间串/秒或毫秒时间戳 → epoch ms；带 Z/偏移的 ISO 直解，纯日期取 UTC 零点交易日标记；
 * 裸 "YYYY-MM-DD HH:MM(:SS)"（交易所本地时刻、无时区）返回 null 不猜。 */
function provLicInstantMs(v) {
  if (v == null) return null;
  if (typeof v === "number" || /^\d{10,13}$/.test(String(v).trim())) {
    let n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (n > 0 && n < 1e12) n *= 1000;   // 秒 → ms
    return Math.floor(n);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  if (/[zZ]$/.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/* ---------- tickflow：中/美/港 股票·ETF·指数 行情与 K 线（用户自备 X-API-Key） ----------
 * 契约依据＝官方 OpenAPI（https://api.tickflow.org/openapi.json，TickFlow 行情数据 API 1.0.0，
 * 2026-12-09 取回并存运行现场 s2/wire-samples/docs/tickflow-openapi.json）。此前按猜测形状写的
 * 版本与规范不符（参数名、字段名、行/列式、搜索端点全错），已整体重写：
 *  - GET /v1/quotes?symbols=a,b            → {data:[Quote]}，Quote{symbol,region,last_price,prev_close,open,high,
 *                                            low,volume,amount,timestamp(ms),session?}
 *  - GET /v1/klines?symbol=&period=&count=&adjust= → {data:{timestamp[],open[],high[],low[],close[],volume[],amount[]}}（列式）
 *  - GET /v1/klines/intraday?symbol=&period=&count= → 同列式（最新交易日的分钟 K）
 *  - GET /v1/instruments?symbols=a,b       → {data:[{symbol,exchange,code,region,name?,type?}]}（按代码取元数据，无关键词搜索）
 *  - GET /v1/financials/metrics?symbols=&latest=true → {data:{…}}（MetricsRecord：eps_basic/roe/net_margin/…）
 *  标的代码形态（规范示例）：600000.SH / 000001.SZ / AAPL.US；地区 CN/US/HK，交易所 SH、SZ、BJ、US、HK。
 *  错误体 {code,message}（如 SYMBOL_NOT_FOUND、INVALID_PERIOD），HTTP 401/403 鉴权失败。
 * 上游不给涨跌额/涨跌幅：由 last_price 与 prev_close 相减相除得出（两个字段都是上游真实值）。
 * 无真实 key 不做线上 smoke（不使用用户 Token）：准入记录按「规范已核、线上待校准」登记。 */

const PROV_TF_TF_BATCH_MAX = 32;
const PROV_TF_REGION = Object.create(null);      // exchange → { region, market, currency }
PROV_TF_REGION.SH = { region: "CN", market: "SSE", currency: "CNY" };
PROV_TF_REGION.SZ = { region: "CN", market: "SZSE", currency: "CNY" };
PROV_TF_REGION.BJ = { region: "CN", market: "BSE", currency: "CNY" };
PROV_TF_REGION.US = { region: "US", market: "US", currency: "USD" };
PROV_TF_REGION.HK = { region: "HK", market: "HKEX", currency: "HKD" };
const PROV_TF_TYPES = { stock: "equity", etf: "etf", index: "index" };   // 其余（bond/fund/options/other）不入目录

function provTfExchangeOf(symbol) {
  const s = String(symbol == null ? "" : symbol);
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(i + 1).toUpperCase() : "";
}

/* 列式 K 线（CompactKlineData）→ 行数组，按 timestamp 升序；各列长度不一致时以最短列为准，缺值行丢弃。 */
function provTfColumnsToRows(data) {
  if (data == null || typeof data !== "object" || !Array.isArray(data.timestamp)) return null;
  const col = (k) => (Array.isArray(data[k]) ? data[k] : []);
  const n = Math.min(data.timestamp.length, col("open").length, col("high").length, col("low").length, col("close").length);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const ts = provNum(data.timestamp[i]);
    const o = provNum(col("open")[i]);
    const h = provNum(col("high")[i]);
    const l = provNum(col("low")[i]);
    const c = provNum(col("close")[i]);
    if (ts == null || o == null || h == null || l == null || c == null) continue;
    rows.push({ timestamp: ts, open: o, high: h, low: l, close: c, volume: provNum(col("volume")[i]) });
  }
  rows.sort((x, y) => x.timestamp - y.timestamp);
  return rows;
}

function mktTickflowCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const idBySymbol = Object.create(null);
  const ids = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || typeof ins.providerSymbols.tickflow !== "string") continue;
    const sym = ins.providerSymbols.tickflow;
    if (!provTfExchangeOf(sym) || !mktIsOwn(PROV_TF_REGION, provTfExchangeOf(sym))) continue;   // 只认规范内的交易所后缀
    byId[ins.id] = ins;
    idBySymbol[sym] = ins.id;
    ids.push(ins.id);
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && typeof ins.providerSymbols.tickflow === "string" ? ins.providerSymbols.tickflow : null;
  }

  const manifest = {
    id: "tickflow",
    version: "2026.12",
    authType: "header_api_key",
    priority: 7,
    attribution: "TickFlow",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: ids.slice(), quality: "live", limits: { batchMax: PROV_TF_TF_BATCH_MAX, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.intraday", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 2 * 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 2 * 1024 * 1024 } },
      { capability: "fundamental.snapshot", instrumentIds: ids.slice(), quality: "delayed", limits: { maxBodyBytes: 512 * 1024 } },
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  /* 业务错误体 {code,message}：401/403 由 transport 铸 auth；这里只认 HTTP 200 却带回错误体的情况。 */
  function provTfCheckBiz(body) {
    if (body && typeof body === "object" && !Array.isArray(body) && typeof body.code === "string" && body.data === undefined) {
      const code = body.code.toUpperCase();
      if (code === "UNAUTHORIZED" || code === "FORBIDDEN") throw mktErr("auth", "tickflow: " + code.toLowerCase());
      throw mktErr("unavailable", "tickflow: " + mktScrubText(body.code), { detail: "upstream-error" });
    }
  }

  /* Quote 行 → 规范 Quote。 */
  function provTfQuoteFromRow(o, instrumentId, nowMs) {
    const price = provNum(o.last_price);
    if (price == null) throw mktErr("unavailable", "tickflow quote: no last_price", { detail: "empty-quote" });
    const ts = provNum(o.timestamp);
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    const prev = provNum(o.prev_close);
    return provQuote({
      instrumentId,
      name: null,
      price,
      change: prev != null && prev > 0 ? provRound(price - prev, 8) : null,          // 上游无涨跌字段：由真实字段相减
      changePercent: prev != null && prev > 0 ? provRound((price - prev) / prev * 100, 2) : null,
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: prev,
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
  }

  async function tfGetJson(pathAndQuery, limitBytes, capability, call, key) {
    return provLicFetchJson(PROV_TF_URL + pathAndQuery, { "x-api-key": key }, limitBytes, "tickflow", capability, call, key);
  }

  async function fetchQuotes(symbols, call, key, capability) {
    const body = await tfGetJson("/v1/quotes?symbols=" + symbols.map(encodeURIComponent).join(","), 512 * 1024, capability, call, key);
    provTfCheckBiz(body);
    if (body == null || typeof body !== "object" || !Array.isArray(body.data)) throw mktErr("parse", "tickflow quotes: unexpected shape");
    return body.data;
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "tickflow");
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const rows = await fetchQuotes([sym], call, key, cap);
        const row = rows.find((r) => r && typeof r.symbol === "string" && r.symbol.toUpperCase() === sym.toUpperCase());
        if (!row) throw mktErr("unavailable", "tickflow quote: symbol missing in response", { detail: "empty-quote" });
        const q = provTfQuoteFromRow(row, id, nowMs);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "quote.batch") {
        const idsIn = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
        if (!idsIn.length || idsIn.length > PROV_TF_TF_BATCH_MAX) throw mktErr("invalid_data", "tickflow: batch size out of range");
        const symOf = Object.create(null);
        const symbols = [];
        for (const id of idsIn) {
          const sym = symbolFor(id);
          if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
          symOf[sym.toUpperCase()] = id;
          symbols.push(sym);
        }
        const rows = await fetchQuotes(symbols, call, key, cap);
        const quotes = [];
        let latest = null;
        for (const r of rows) {
          if (!r || typeof r.symbol !== "string") continue;
          const id = mktIsOwn(symOf, r.symbol.toUpperCase());
          if (!id) continue;                                     // 请求子集之外的行不收（validate 也会拒）
          try {
            const q = provTfQuoteFromRow(r, id, nowMs);
            quotes.push(q);
            if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
          } catch (e) {
            if (e instanceof MarketError && (e.code === "unavailable" || e.code === "invalid_data")) continue;   // 单行缺价只丢该项
            throw e;
          }
        }
        if (!quotes.length) throw mktErr("unavailable", "tickflow batch: no usable rows", { detail: "empty-series" });
        return { quotes, providerTimestamp: latest };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const params = request.params || {};
        const limit = params.limit != null ? Math.max(1, Math.min(320, Math.floor(Number(params.limit)))) : 120;
        /* 周期取原生 1d/1w/1M（规范 Period 枚举）；周/月线由上游给，不在本地聚合（口径由上游统一）。 */
        const period = params.interval === "1w" || params.interval === "1M" ? params.interval : "1d";
        const adjust = ["none", "forward", "backward"].indexOf(params.adjust) >= 0 ? params.adjust : "none";
        const body = await tfGetJson("/v1/klines?symbol=" + encodeURIComponent(sym) + "&period=" + period + "&count=" + String(limit) + "&adjust=" + adjust, 2 * 1024 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = provTfColumnsToRows(body && typeof body === "object" ? body.data : null);
        if (!rows || !rows.length) throw mktErr("unavailable", "tickflow klines: empty", { detail: "empty-series" });
        const bars = provBars(rows, (r) => [new Date(r.timestamp).toISOString().slice(0, 10), r.open, r.high, r.low, r.close, r.volume], 1);
        if (!bars.length) throw mktErr("unavailable", "tickflow klines: empty", { detail: "empty-series" });
        const outBars = bars.map((b) => Object.assign({}, b, { adjustment: adjust, interval: period }));   // 根上标周期：周/月线是上游原生给的
        const bad = provCheckOhlcSeries(outBars, nowMs);
        if (bad) throw bad;
        return { bars: outBars, providerTimestamp: outBars[outBars.length - 1].timestamp };
      }
      if (cap === "chart.intraday") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const range = request.params && request.params.range != null ? String(request.params.range) : "1d";
        const spanMs = range === "1h" ? 3600e3 : range === "4h" ? 4 * 3600e3 : 24 * 3600e3;
        const period = range === "1h" ? "1m" : "5m";
        const count = range === "1h" ? 60 : 480;                 // 5m × 一个完整交易日足够覆盖 4h/1d 窗
        const body = await tfGetJson("/v1/klines/intraday?symbol=" + encodeURIComponent(sym) + "&period=" + period + "&count=" + String(count), 2 * 1024 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = provTfColumnsToRows(body && typeof body === "object" ? body.data : null);
        if (!rows || !rows.length) throw mktErr("unavailable", "tickflow intraday: empty", { detail: "empty-series" });
        const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(Number(request.params.points)))) : 240;
        const cutoff = rows[rows.length - 1].timestamp - spanMs;
        const pts = rows.filter((r) => r.timestamp >= cutoff).slice(-want);
        const points = pts.map((r) => provPoint({ timestamp: r.timestamp, price: r.close, volume: r.volume }));
        const bad = provCheckIntradaySeries(points, nowMs, spanMs, null);
        if (bad) throw bad;
        return { points, providerTimestamp: points[points.length - 1].timestamp, warnings: ["minute-bars-close"] };
      }
      if (cap === "instrument.search") {
        /* 规范没有关键词搜索端点：instruments 按代码取元数据。关键词按形态拼出候选代码一次查询：
         *   纯数字 5–6 位 → N.SH / N.SZ / N.BJ；字母数字 1–12 位 → K.US / K.HK。 */
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim().toUpperCase() : "";
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };
        let cands = null;
        if (/^\d{5,6}$/.test(kw)) cands = [kw + ".SH", kw + ".SZ", kw + ".BJ"];
        else if (/^[A-Z][A-Z0-9.\-]{0,11}$/.test(kw)) cands = [kw + ".US", kw + ".HK"];
        if (!cands) return { items: [], hasMore: false, providerTimestamp: nowMs };
        const limit = params.limit != null ? Math.max(1, Math.min(50, Math.floor(Number(params.limit)))) : 20;
        const body = await tfGetJson("/v1/instruments?symbols=" + cands.map(encodeURIComponent).join(","), 256 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = body && Array.isArray(body.data) ? body.data : [];
        const items = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const tfSym = typeof o.symbol === "string" ? o.symbol : null;
          const ex = tfSym ? provTfExchangeOf(tfSym) : "";
          const meta = mktIsOwn(PROV_TF_REGION, ex);
          const type = typeof o.type === "string" && mktIsOwn(PROV_TF_TYPES, o.type) ? PROV_TF_TYPES[o.type] : null;
          if (!tfSym || !meta || !type) continue;               // 规范外交易所 / 非股票·ETF·指数：不入目录
          items.push({
            symbol: typeof o.code === "string" && o.code !== "" ? o.code : tfSym.slice(0, tfSym.length - ex.length - 1),
            name: o.name == null ? null : String(o.name),
            exchange: meta.market,
            region: meta.region,
            currency: meta.currency,
            instrumentType: type,
            providerSymbol: tfSym,
            providerId: "tickflow",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: false, providerTimestamp: nowMs, matchMode: "code" };
      }
      if (cap === "fundamental.snapshot") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const ins = mktIsOwn(byId, id);
        const body = await tfGetJson("/v1/financials/metrics?symbols=" + encodeURIComponent(sym) + "&latest=true", 512 * 1024, cap, call, key);
        provTfCheckBiz(body);
        /* 规范只声明 data 为 object：在其中找第一个含 period_end 的 MetricsRecord（对象或数组内）。 */
        let rec = null;
        const dig = (v, depth) => {
          if (rec || v == null || typeof v !== "object" || depth > 3) return;
          if (!Array.isArray(v) && typeof v.period_end === "string") { rec = v; return; }
          for (const k of Object.keys(v)) dig(v[k], depth + 1);
        };
        dig(body && body.data != null ? body.data : body, 0);
        if (!rec) throw mktErr("unavailable", "tickflow metrics: no record", { detail: "empty-metric" });
        return {
          instrumentId: id,
          asOf: rec.announce_date != null ? String(rec.announce_date) : null,
          periodEnd: String(rec.period_end),
          currency: ins && ins.currency != null ? String(ins.currency) : null,
          source: "tickflow",
          metrics: {
            epsBasic: provNum(rec.eps_basic),
            epsDiluted: provNum(rec.eps_diluted),
            bps: provNum(rec.bps),
            ocfps: provNum(rec.ocfps),
            roe: provNum(rec.roe),
            roeDiluted: provNum(rec.roe_diluted),
            roa: provNum(rec.roa),
            grossMargin: provNum(rec.gross_margin),
            netMargin: provNum(rec.net_margin),
            revenueYoY: provNum(rec.revenue_yoy),
            netIncomeYoY: provNum(rec.net_income_yoy),
            debtToAssetRatio: provNum(rec.debt_to_asset_ratio),
            inventoryTurnover: provNum(rec.inventory_turnover),
            operatingCashToRevenue: provNum(rec.operating_cash_to_revenue),
          },
          warnings: ["period-end-" + String(rec.period_end)],
        };
      }
      throw mktErr("unsupported", "tickflow: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "tickflow", cap), key);
    }
  }

  return {
    id: "tickflow",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}

/* ---------- twelvedata：全球股票/ETF/外汇/加密（用户自备 key，官方只认 query 参数 apikey——
 * 2026-12-17 真实冒烟证实：apikey 请求头一律 401「not specified」，头鉴权是适配器早期误设）。
 * 免费档实测口径：quote 为日级收盘（datetime 纯日期、16 天新鲜度门内），earnings_calendar 为
 * 付费档专属（403 plan-gated）——免费档只声明检索/最新价/K线三能力。 ---------- */

function mktTwelveDataCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const ids = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.twelvedata) { byId[ins.id] = ins; ids.push(ins.id); }
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.twelvedata ? ins.providerSymbols.twelvedata : null;
  }

  const manifest = {
    id: "twelvedata",
    version: "2026.12",
    authType: "query_api_key",
    priority: 9,   // 免费档凭据源：排在免费源之后兜底（同 jin10/hithink 口径）
    attribution: "Twelve Data",
    admission: "BLOCKED",   // 2026-12-17 冒烟后曾解禁，同日用户令彻底退役：登记表已无此行、适配器留档不注册；复用须重新走准入。准入门只看登记表，这里是防误导的元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 512 * 1024 } },
      // calendar.economic（earnings_calendar）是上游付费档能力（2026-12-17 免 Key 实测 403 plan-gated）：
      // 免费档不声明——声明一个当前凭据用不了的能力就是误导；升付费档补测后再加回。
    ],
  };

  /* 业务错误识别（body.status === "error"）：code 401 → auth、429 → rate_limit（缺省冻结
   * 一档，retryAt 由本地时钟 + rateLimitDefaultMs），其余 → invalid_data。 */
  function provTdCheckBiz(body, nowMs) {
    if (body && typeof body === "object" && body.status === "error") {
      const code = provNum(body.code);
      if (code === 401) throw mktErr("auth", "twelvedata: unauthorized");
      if (code === 429) {
        const e = mktErr("rate_limit", "twelvedata: rate limited");
        e.retryAfterMs = MKT_LIMITS.rateLimitDefaultMs;
        e.retryAt = nowMs + MKT_LIMITS.rateLimitDefaultMs;
        throw e;
      }
      throw mktErr("invalid_data", "twelvedata: " + (body.message != null ? mktScrubText(body.message) : "error"));
    }
  }

  /* symbol_search 行归一：保留 exchange/mic_code/timezone/type/country/currency——同名 ticker
   * 在不同交易所是不同标的，绝不混为一谈；缺 symbol 的行丢弃。 */
  function provTdSearchItems(rows) {
    const items = [];
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const sym = provLicStr(o.symbol);
      if (sym == null || sym === "") continue;
      items.push({
        symbol: sym,
        name: provLicStr(o.instrument_name),
        exchange: provLicStr(o.exchange),
        micCode: provLicStr(o.mic_code),
        exchangeTimezone: provLicStr(o.exchange_timezone),
        instrumentType: provLicStr(o.instrument_type),
        country: provLicStr(o.country),
        currency: provLicStr(o.currency),
        providerId: "twelvedata",
      });
    }
    return items;
  }

  function provTdQuote(id, body, nowMs) {
    const o = body == null ? {} : body;
    const price = provNum(o.close);
    if (price == null) throw mktErr("unavailable", "twelvedata quote: empty", { detail: "empty-quote" });
    const ts = provLicInstantMs(o.datetime);   // 裸本地时刻串不可解 → null（不猜时区）
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    const q = provQuote({
      instrumentId: id,
      name: provLicStr(o.name),
      price,
      change: provNum(o.change),
      changePercent: provNum(o.percent_change),
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: provNum(o.previous_close),
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
    /* is_market_open：契约 Quote 没有这个字段，服务层归一会剥掉；此处保留仅供诊断 */
    q.isMarketOpen = o.is_market_open === true ? true : o.is_market_open === false ? false : null;
    return q;
  }

  function provTdBars(rows, adjust) {
    /* time_series 的 values[] 是降序；provBars 自带升序去重，直接喂即可。 */
    const bars = provBars(rows, (r) => {
      const o = r == null ? {} : r;
      const d = provLicStr(o.datetime);
      return d != null && /^\d{4}-\d{2}-\d{2}/.test(d) ? [d.slice(0, 10), o.open, o.high, o.low, o.close, o.volume] : null;
    }, 1);
    if (!bars.length) throw mktErr("unavailable", "twelvedata time_series: empty", { detail: "empty-series" });
    return adjust === "none" ? bars : bars.map((b) => Object.assign({}, b, { adjustment: adjust }));
  }

  /* 财报日历行 → CalendarEvent：只有交易日（date）与盘前/盘后语义，无精确时刻与确定时区——
   * scheduledAt 取该日 UTC 零点作日期标记，timezone 记 null，不猜。 */
  function provTdEvents(rows, nowMs, s1, s2) {
    const events = [];
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const dateStr = provLicStr(o.date);
      if (dateStr == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
      if (dateStr < s1 || dateStr > s2) continue;
      const ticker = provLicStr(o.ticker) != null ? provLicStr(o.ticker) : provLicStr(o.symbol);
      if (ticker == null || ticker === "") continue;
      const name = provLicStr(o.name);
      const scheduledAt = Date.UTC(Number(dateStr.slice(0, 4)), Number(dateStr.slice(5, 7)) - 1, Number(dateStr.slice(8, 10)));
      const actual = o.eps_actual != null ? String(o.eps_actual) : null;
      events.push({
        id: "twelvedata:" + provStableHash(dateStr + "|" + ticker + "|" + (o.exchange == null ? "" : String(o.exchange))),
        sourceId: "twelvedata",
        scheduledAt,
        timezone: null,
        title: name != null && name !== "" && name !== ticker ? name + " (" + ticker + ")" : ticker,
        importance: null,            // 上游无重要性口径：不猜
        actual,
        forecast: o.eps_estimate != null ? String(o.eps_estimate) : null,
        previous: o.eps_prior != null ? String(o.eps_prior) : null,
        unit: null,
        status: actual != null ? "released" : (scheduledAt > nowMs ? "scheduled" : "awaiting"),
        affect: null,
        updatedAt: null,
      });
    }
    events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return events;
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "twelvedata");
    /* 凭据走官方 query 参数 apikey（2026-12-17 冒烟证实上游不读任何请求头）。Key 会进 URL——官方
     * 设计如此；泄密面缓解：错误消息两层清洗（引擎清洗+本出口 provLicScrubErr）、缓存键只含能力
     * 与参数不含 URL、transport 不落 URL 日志。 */
    const headers = {};
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword) : "";
        const limit = params.limit != null ? params.limit : 20;
        const url = PROV_TD_URL + "/symbol_search?symbol=" + encodeURIComponent(kw) + "&outputsize=" + String(limit) + "&apikey=" + encodeURIComponent(key);
        const body = await provLicFetchJson(url, headers, 256 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.data) ? body.data : [];
        /* symbol_search 无翻页游标：一次 outputsize 到顶，hasMore 恒 false */
        return { items: provTdSearchItems(rows), hasMore: false, providerTimestamp: nowMs };
      }
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "twelvedata: no symbol for instrument");
        const body = await provLicFetchJson(PROV_TD_URL + "/quote?symbol=" + encodeURIComponent(sym) + "&apikey=" + encodeURIComponent(key), headers, 256 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const q = provTdQuote(id, body, nowMs);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "twelvedata: no symbol for instrument");
        const params = request.params || {};
        const limit = params.limit != null ? params.limit : 120;   // core 已校验 1..320
        const adjust = PROV_TF_ADJUSTS.indexOf(params.adjust) >= 0 ? params.adjust : "none";
        /* 目录 adjust 词汇 → TD 原生 adjusted 布尔：TD 只有有/无调整两档，forward/backward
         * 都走 adjusted=true，bars.adjustment 记录请求口径 */
        const adjusted = adjust === "none" ? "false" : "true";
        const url = PROV_TD_URL + "/time_series?symbol=" + encodeURIComponent(sym) +
          "&interval=1day&outputsize=" + String(limit) + "&adjusted=" + adjusted + "&apikey=" + encodeURIComponent(key);
        const body = await provLicFetchJson(url, headers, 512 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.values) ? body.values : [];
        const bars = provTdBars(rows, adjust);
        const bad = provCheckOhlcSeries(bars, nowMs);
        if (bad) throw bad;
        return { bars, providerTimestamp: bars[bars.length - 1].timestamp };
      }
      if (cap === "calendar.economic") {
        const params = request.params || {};
        let s1;
        let s2;
        if (params.range === "tomorrow") { s1 = provLicUtcDate(nowMs + PROV_TD_MS_DAY); s2 = s1; }
        else if (params.range === "week") { s1 = provLicUtcDate(nowMs); s2 = provLicUtcDate(nowMs + 6 * PROV_TD_MS_DAY); }
        else { s1 = provLicUtcDate(nowMs); s2 = s1; }   // today 与缺省
        const url = PROV_TD_URL + "/earnings_calendar?start_date=" + s1 + "&end_date=" + s2 + "&apikey=" + encodeURIComponent(key);
        const body = await provLicFetchJson(url, headers, 512 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.earnings_calendar) ? body.earnings_calendar : [];
        const events = provTdEvents(rows, nowMs, s1, s2);
        return { events, providerTimestamp: nowMs };
      }
      throw mktErr("unsupported", "twelvedata: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "twelvedata", cap), key);
    }
  }

  return {
    id: "twelvedata",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}

/* ---------- finnhub：美股搜索/报价/新闻/基本面/交易所日历（用户自备 X-Finnhub-Token）----------
 * 契约依据＝官方文档页内嵌的 Swagger 2.0（Finnhub API 1.0.0，2026-12-09 取回，存运行现场
 * s2/wire-samples/docs/finnhub-swagger-extracted.json）：
 *  - GET /quote?symbol=               → {c,d,dp,h,l,o,pc}（现行接口另带 t＝UNIX 秒；规范未列，缺失时时间记 null）
 *  - GET /stock/metric?symbol=&metric=all → {metric:{…},metricType,series,symbol}
 *  - GET /stock/market-status?exchange=US → {exchange,holiday,isOpen,session,t,timezone}（session: pre-market/regular/…）
 *  - GET /stock/market-holiday?exchange=US → {data:[{atDate,eventName,tradingHour?}],exchange,timezone}
 *  - GET /news?category=general | /company-news?symbol=&from=&to= → [{id,datetime(秒),headline,summary,url,category,source,…}]
 *  - GET /search?q=                   → {count,result:[{symbol,displaySymbol,description,type,…}]}
 * 鉴权：X-Finnhub-Token 头（规范：URL token 参数或该请求头；本适配器只走请求头，不进 URL）。
 * free 档边界：premium-only 的 chart.ohlc（candles）与 calendar.economic（经济日历）绝不声明。 */

function mktFinnhubCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const ids = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.finnhub) { byId[ins.id] = ins; ids.push(ins.id); }
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.finnhub ? ins.providerSymbols.finnhub : null;
  }

  const manifest = {
    id: "finnhub",
    version: "2026.12",
    authType: "header_token",
    priority: 8,
    attribution: "Finnhub",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 64 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "fundamental.snapshot", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "calendar.trading", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 128 * 1024 } },
      /* premium-only：chart.ohlc（/stock/candle）与 calendar.economic 不声明（free 403） */
    ],
  };

  /* 上游新闻行 → NewsItem（feed 与 search 共用）。 */
  function provFhNewsItem(o, isSearch) {
    const idv = o.id != null ? String(o.id) : "";
    const ts = provNum(o.datetime);
    return {
      id: "finnhub:" + (idv !== "" ? idv : provStableHash((o.datetime == null ? "" : String(o.datetime)) + "|" + (o.headline == null ? "" : String(o.headline)))),
      providerId: "finnhub",
      publishedAt: ts != null && ts > 0 ? Math.floor(ts * 1000) : null,   // 秒 → ms
      title: provLicStr(o.headline),
      summary: provLicStr(o.summary),
      url: provLicStr(o.url),
      importance: null,
      tags: isSearch ? ["search"] : [],
    };
  }

  function provFhLatestTs(items) {
    let latest = null;
    for (const it of items) {
      if (it.publishedAt != null && (latest == null || it.publishedAt > latest)) latest = it.publishedAt;
    }
    return latest;
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "finnhub");
    const headers = { "X-Finnhub-Token": key };
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";   // 纯空白不算关键词（否则空查询照常出网）
        if (!kw) throw mktErr("invalid_data", "finnhub search: empty keyword");
        const url = PROV_FH_URL + "/api/v1/search?q=" + encodeURIComponent(kw);
        const body = await provLicFetchJson(url, headers, 256 * 1024, "finnhub", cap, call, key);
        const rows = body && Array.isArray(body.result) ? body.result : [];
        const limit = params.limit != null ? Math.max(1, Math.min(50, Math.floor(Number(params.limit) || 20))) : 20;
        const items = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const sym = provLicStr(o.symbol);
          if (sym == null || sym === "") continue;
          items.push({
            symbol: sym,
            name: provLicStr(o.description),
            displaySymbol: provLicStr(o.displaySymbol),
            type: provLicStr(o.type),
            micCode: provLicStr(o.mic),
            figi: provLicStr(o.figi),
            providerId: "finnhub",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: rows.length > limit, providerTimestamp: nowMs };   // 以「上游行数超过单页上限」判还有没有，不把被丢弃的坏行算进去
      }
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "finnhub: no symbol for instrument");
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/quote?symbol=" + encodeURIComponent(sym), headers, 64 * 1024, "finnhub", cap, call, key);
        const o = body == null ? {} : body;
        const price = provNum(o.c);
        const tsSec = provNum(o.t);
        /* 上游约定：c 为 0 表示无数据（退市/无覆盖），按 unavailable 而非伪造报价；t 为 0 同样视为无数据 */
        if (price == null || price === 0 || tsSec === 0) {
          throw mktErr("unavailable", "finnhub quote: no data", { detail: "empty-quote" });
        }
        /* 规范的 Quote 没有 t 字段：现行接口带（UNIX 秒）；缺失则时间记 null（新鲜度 unknown），不拿本地时间冒充 */
        const ts = tsSec != null ? Math.floor(tsSec * 1000) : null;
        const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
        if (bad) throw bad;
        return {
          quotes: [provQuote({
            instrumentId: id,
            name: null,
            price,
            change: provNum(o.d),
            changePercent: provNum(o.dp),
            open: provNum(o.o),
            high: provNum(o.h),
            low: provNum(o.l),
            previousClose: provNum(o.pc),
            volume: null,               // /quote 无成交量字段：null，不用别的字段凑
            providerTimestamp: ts,
          })],
          providerTimestamp: ts,
        };
      }
      if (cap === "news.feed") {
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/news?category=general", headers, 1024 * 1024, "finnhub", cap, call, key);
        const rows = Array.isArray(body) ? body : [];
        const limit = request.params && request.params.limit != null ? request.params.limit : 20;
        const items = [];
        for (const r of rows) {
          items.push(provFhNewsItem(r == null ? {} : r, false));
          if (items.length >= limit) break;
        }
        return { items, cursor: null, hasMore: false, providerTimestamp: provFhLatestTs(items) };
      }
      if (cap === "news.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";   // 纯空白不算关键词（否则空查询照常出网）
        if (!kw) throw mktErr("invalid_data", "finnhub search: empty keyword");
        const span = params.range === "24h" ? PROV_TD_MS_DAY : 7 * PROV_TD_MS_DAY;
        const to = provLicUtcDate(nowMs);
        const from = provLicUtcDate(nowMs - span);
        /* 有品种映射走 company-news（from/to 窗口）；无品种对 general news 做有界关键词过滤 */
        const sym = request.instrumentId != null ? symbolFor(request.instrumentId) : null;
        const url = sym != null
          ? PROV_FH_URL + "/api/v1/company-news?symbol=" + encodeURIComponent(sym) + "&from=" + from + "&to=" + to
          : PROV_FH_URL + "/api/v1/news?category=general";
        const body = await provLicFetchJson(url, headers, 1024 * 1024, "finnhub", cap, call, key);
        const rows = Array.isArray(body) ? body : [];
        const needle = kw.toLowerCase();
        const limit = params.limit != null ? params.limit : 20;
        const items = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const hay = (provLicStr(o.headline) == null ? "" : provLicStr(o.headline) + " ") + (provLicStr(o.summary) == null ? "" : provLicStr(o.summary));
          if (hay.toLowerCase().indexOf(needle) < 0) continue;
          items.push(provFhNewsItem(o, true));
          if (items.length >= limit) break;
        }
        return { items, cursor: null, hasMore: false, providerTimestamp: provFhLatestTs(items) };
      }
      if (cap === "fundamental.snapshot") {
        const id = request.instrumentId;
        const ins = mktIsOwn(byId, id);
        if (!ins || !ins.providerSymbols.finnhub) throw mktErr("unsupported", "finnhub: no symbol for instrument");
        const sym = ins.providerSymbols.finnhub;
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/stock/metric?symbol=" + encodeURIComponent(sym) + "&metric=all", headers, 256 * 1024, "finnhub", cap, call, key);
        const m = body && typeof body.metric === "object" && body.metric ? body.metric : null;
        if (!m) throw mktErr("unavailable", "finnhub metric: empty", { detail: "empty-metric" });
        const pe = provNum(m.peBasicExclExtraTTM);
        return {
          instrumentId: id,
          asOf: nowMs,
          period: "TTM",
          currency: ins.currency != null ? String(ins.currency) : null,
          source: "finnhub",
          metrics: {
            marketCapitalization: provNum(m.marketCapitalization),
            peBasicExclExtraTTM: pe,
            /* 非正 PE 明确口径（peNegative: true），绝不伪造正 PE */
            peNegative: pe != null && pe <= 0 ? true : null,
            pbAnnual: provNum(m.pbAnnual),
            pbQuarterly: provNum(m.pbQuarterly),
            epsTTM: provNum(m.epsTTM),
            dividendYieldIndicatedAnnual: provNum(m.dividendYieldIndicatedAnnual),
            "52WeekHigh": provNum(m["52WeekHigh"]),
            "52WeekLow": provNum(m["52WeekLow"]),
            beta: provNum(m.beta),
          },
        };
      }
      if (cap === "calendar.trading") {
        const exchange = request.params && typeof request.params.exchange === "string" && request.params.exchange
          ? String(request.params.exchange).toUpperCase() : "US";
        const status = await provLicFetchJson(PROV_FH_URL + "/api/v1/stock/market-status?exchange=" + encodeURIComponent(exchange), headers, 128 * 1024, "finnhub", cap, call, key);
        const holidays = await provLicFetchJson(PROV_FH_URL + "/api/v1/stock/market-holiday?exchange=" + encodeURIComponent(exchange), headers, 128 * 1024, "finnhub", cap, call, key);
        const st = status == null ? {} : status;
        /* 规范：t＝当前时间戳（UNIX 秒） */
        const serverSec = provNum(st.t);
        const serverMs = serverSec != null && serverSec > 0 ? Math.floor(serverSec * 1000) : null;
        const session = provLicStr(st.session);
        /* 开闭市：规范字段 isOpen（布尔）；缺席不按 session 字符串猜 */
        const isOpen = st.isOpen === true ? true : st.isOpen === false ? false : null;
        /* 规范：{data:[{atDate,eventName,tradingHour?}],exchange,timezone} */
        const rows = Array.isArray(holidays && holidays.data) ? holidays.data : [];
        const days = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const dateStr = provLicStr(o.atDate);
          if (dateStr == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
          days.push({
            name: provLicStr(o.eventName),
            date: dateStr,
            tradingHour: provLicStr(o.tradingHour),          // 半日市/部分休市时上游给出交易时段
          });
        }
        return {
          status: {
            exchange: provLicStr(st.exchange) != null ? provLicStr(st.exchange) : exchange,
            holiday: provLicStr(st.holiday),
            timezone: provLicStr(st.timezone),
            session,
            isOpen,
            serverTime: serverMs,
          },
          holidays: days,
          providerTimestamp: serverMs != null ? serverMs : nowMs,
        };
      }
      throw mktErr("unsupported", "finnhub: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "finnhub", cap), key);
    }
  }

  return {
    id: "finnhub",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
