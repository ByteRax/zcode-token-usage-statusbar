/* providers/15-hithink.cjs —— 同花顺金融数据（fuyao.aicubes.cn；用户自备 API Key，X-api-key 请求头）。
 * 2026-12-12 随「参考 Financial-API 查缺补漏」接入：此前 A 股个股 / ETF 只有 tickflow 一家声明，且没有任何源能按
 * 名称检索 A 股；本源补上「在线检索任意 A 股 / ETF / 指数（含同花顺板块指数）→ 加为自定义资产 → 报价与带复权日 K」
 * 这条链路，另把 A 股新股日历并入财经日历、A 股栏目快讯并入资讯流。
 * 契约依据＝参考仓库 Hithink-Tech-Org/Financial-API 快照 850d0e7 的 docs/api（接口正文由官方文档源确定性同步）：
 *  - GET /api/meta/tickers/search?q=&asset_type=&limit=      → data:{timestamp,item:[{thscode,ticker,name,exchange,asset_type,currency,list_date,end_date,…}]}
 *  - GET /api/a-share/prices/snapshot?thscodes=a,b           → data:{timestamp,total,item:[{thscode,last_price,price_change,price_change_ratio_pct,
 *                                                                    open_price,high_price,low_price,prev_price,volume,turnover}]}
 *  - GET /api/a-share-index/prices/snapshot?thscodes=a,b     → 同形（必须传 thscodes）
 *  - GET /api/fund/market/snapshot?thscode=a,b               → 同形（参数名是单数 thscode；ETF / LOF）
 *  - GET /api/a-share/prices/historical?thscode=&interval=1d&start=&end=&adjust=   → data:{timestamp,item:[{date_ms,open_price,high_price,
 *                                                                    low_price,close_price,volume,turnover}]}（升序）
 *  - GET /api/a-share-index/prices/historical?thscode=&interval=1d&start=&end=    → 同形；无 adjust（指数无复权语义）
 *  - GET /api/fund/market/historical?thscode=&interval=1d&start=&end=             → 同形；仅 ETF，价格固定前复权
 *  - GET /api/a-share/ipo/calendar-list?market=&status=     → data:{market,status,item:[{thscode,ticker,name,subscription_code,subscription_date,listing_date,issue_price}]}
 *  - GET /api/news/flash/list?tag_id=&seq=                   → data:{items:[{id,seq,title,encoded_url,summary,tags,type,create_time_ms,update_time_ms}]}
 * 信封：HTTP 200 且 code==0 才是业务成功；1xxx 参数 / 2xxx 认证与权限 / 3xxx 标的与数据 / 4001 限流 / 5xxx 服务端。
 * 时间：毫秒 Unix；日期与交易日按 Asia/Shanghai 解释（date_ms 是交易日当地零点，bar 时间戳归一成该日的 UTC 零点）。
 * 口径纪律：
 *  - 快照只有整批一个「数据就绪时间」（data.timestamp＝本批最新上游有效时间），没有逐项时间：逐项都记它；它缺失时记 null
 *    （freshness unknown），不拿本地钟冒充；
 *  - historical 的 adjust 上游缺省是 forward：请求一律显式带 adjust，不复用上游缺省（没指定时取 none，与 tickflow 同口径）；
 *    ETF 历史固定前复权、指数无复权——请求口径兑现不了时 bars.adjustment 记实际口径并带 adjust-forward-only 警告（图例照实显示）；
 *  - 成交量：A 股文档写明是股（目录口径，×1）；ETF 文档没写单位，按示例的量额比推为股（待实测校准）；指数不给——文档字段表
 *    经引用链说「与 A 股快照一致」（即股），但指数示例的量额比隐含的是手（上证综指 321000000 量对 420000000000 额），
 *    两处对不上就不给口径不明的数；
 *  - 端外只有日线：不声明 chart.intraday；周 / 月线多取日线由引擎聚合（时间窗 1805 天，守在 ETF 历史端点 5 个自然年的上限之内）；
 *  - LOF 只有快照没有日线、场外基金只有净值：检索只收 a-share / a-share-index / fund-etf，不把 LOF 冒充 ETF；
 *  - 单次 execute 内串行出网、各跳共用一个请求时限（参考实现按约 5 QPS 给上游设客户端间隔，python/marketdb/providers/rest.py）；
 *    跨 execute 的并发由路由器与调度器决定，未另设客户端间隔。
 * 线上实测（2026-12-12，样本在 wire-samples/probe/hithink-api-*）：无 Key 探测两端点可达（HTTP 200，code 2003 Missing X-api-key）；
 * 用户提供的一枚令牌被数据层拒绝（REST 与 MCP 数据调用均 code 2003 Invalid or revoked API key）——code=0 的数据路径仍未实测，
 * 离线夹具按官方文档示例构造，准入记录标「规范已核、线上待校准」。 */
"use strict";

const PROV_HT_URL = "https://fuyao.aicubes.cn";
const PROV_HT_DAY_MS = 86400e3;
const PROV_HT_FLASH_TAG = 21103;                       // 快讯栏目：A 股（公开六栏目之一）
const PROV_HT_SEARCH_TYPES = "a-share,a-share-index,fund-etf";
const PROV_HT_IPO_MARKETS = ["sh_sz", "bj"];           // 新股日历的市场分组：沪深一组、京市一组
const PROV_HT_IPO_STATUS = ["upcoming", "subscribable", "awaiting_listing"];
const PROV_HT_ADJUSTS = ["none", "forward", "backward"];
/* 单次最多取的日线根数：1050 根 ≈ 4.4 年交易日，对应时间窗 1805 天，守在上游指数 / ETF「近 5 年」之内。 */
const PROV_HT_MAX_DAILY_BARS = 1050;

/* thscode 后缀 → 目录的市场命名空间（ID 第二段）。TI 是同花顺指数／板块：没有对应交易所，市场段记 THS
 * （交易时钟不认识 → 市况如实 unknown），不冒充沪深交易所指数。 */
const PROV_HT_MARKET_OF = Object.create(null);
PROV_HT_MARKET_OF.SH = "SSE";
PROV_HT_MARKET_OF.SZ = "SZSE";
PROV_HT_MARKET_OF.BJ = "BSE";
PROV_HT_MARKET_OF.TI = "THS";

/* 检索结果的 asset_type → 目录资产类型（其余类型没有对应资产类型或没有行情端点：不入目录）。 */
const PROV_HT_TYPE_OF = Object.create(null);
PROV_HT_TYPE_OF["a-share"] = "equity";
PROV_HT_TYPE_OF["a-share-index"] = "index";
PROV_HT_TYPE_OF["fund-etf"] = "etf";

/* 端点族：股票 / 指数 / 场内基金三类资产各有快照与历史端点（字段同形，路径与参数名不同——基金快照的参数名是单数 thscode）。
 * adjust：该族历史端点是否接受 adjust 参数。 */
const PROV_HT_ENDPOINTS = Object.create(null);
PROV_HT_ENDPOINTS.equity = { snapshot: "/api/a-share/prices/snapshot?thscodes=", historical: "/api/a-share/prices/historical", adjust: true };
PROV_HT_ENDPOINTS.etf = { snapshot: "/api/fund/market/snapshot?thscode=", historical: "/api/fund/market/historical", adjust: false };
PROV_HT_ENDPOINTS.index = { snapshot: "/api/a-share-index/prices/snapshot?thscodes=", historical: "/api/a-share-index/prices/historical", adjust: false };

function provHtSuffixOf(thscode) {
  const s = String(thscode == null ? "" : thscode);
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(i + 1).toUpperCase() : "";
}

/* 该资产走哪一族端点：只认股票 / ETF / 指数三类（该源没有别的资产类型的端点）。 */
function provHtFamilyOf(ins) {
  return ins && (ins.kind === "equity" || ins.kind === "etf" || ins.kind === "index") ? ins.kind : null;
}

/* date_ms（交易日的 Asia/Shanghai 零点）→ "YYYY-MM-DD"：加 8 小时后取 UTC 日，落在当地 [00:00, 24:00) 内的时刻都归回当天。 */
function provHtShanghaiDate(ms) {
  return ms == null ? null : new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
}

/* 数值参数夹取：非有限数回缺省值。 */
function provHtClamp(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  return v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

/* 信封判定（docs/api/README.md「错误处理」）：HTTP 200 且 code==0 才算成功。
 * 2xxx → auth（冻结凭据档，不自动重试）；4001 → rate_limit（缺省冻结一档，retryAt 由本地时钟给）；3xxx → 标的不存在 /
 * 数据未就绪 → unavailable、类型不支持 → unsupported；1xxx → invalid_data（请求形态错，不重试）；5xxx → http（服务端瞬败，
 * 计熔断）；其余 → invalid_data。message 过脱敏器，凭据原文由出口的 provLicScrubErr 再清一层。 */
function provHtUnwrap(body, capability, nowMs) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw mktErr("parse", "hithink " + capability + ": unexpected envelope");
  const code = provNum(body.code);
  if (code == null) throw mktErr("parse", "hithink " + capability + ": envelope without code");
  if (code === 0) {
    if (body.data == null || typeof body.data !== "object") throw mktErr("parse", "hithink " + capability + ": success without data");
    return body.data;
  }
  const note = (c) => mktScrubText(body.message != null ? body.message : "code " + c);
  if (code >= 2000 && code <= 2999) throw mktErr("auth", "hithink: " + note(code));   // 2xxx 全族是认证与权限（表内 2001 / 2003 / 2004；未列的同族码不降成数据错）
  if (code === 4001) {
    const e = mktErr("rate_limit", "hithink: rate limited");
    e.retryAfterMs = MKT_LIMITS.rateLimitDefaultMs;
    e.retryAt = nowMs + MKT_LIMITS.rateLimitDefaultMs;
    throw e;
  }
  if (code === 3001) throw mktErr("unavailable", "hithink: instrument not found", { detail: "not-found" });
  if (code === 3002) throw mktErr("unavailable", "hithink: data not ready", { detail: "not-ready" });
  if (code === 3004) throw mktErr("unsupported", "hithink: instrument type not supported");
  if (code >= 5000 && code <= 5999) throw mktErr("http", "hithink: upstream error " + code, { detail: "upstream-5xxx" });
  throw mktErr("invalid_data", "hithink: " + note(code), { detail: "upstream-" + code });
}

/* 源级状况（取消 / 认证 / 限流 / 本地预算）：不是某一族端点自己的问题，批量里遇到一律整批上抛，不拿半批结果收场。 */
function provHtIsProviderLevel(e) {
  return e instanceof MarketError && (e.code === "cancelled" || e.code === "auth" || e.code === "rate_limit" || e.code === "budget");
}

function mktHithinkCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const knownIds = Object.create(null);   // 目录里已有的资产 id（内置＋已添加的自定义）：在线检索不再给——本地检索已列出，再给会撞「已在目录」
  const knownSymbols = Object.create(null);   // 目录里已登记的同花顺代码（大写）：内置沪深 300 记在 CSI 命名空间，只按 id 比对认不出 000300.SH
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    knownIds[ins.id] = true;
    if (!ins.providerSymbols || typeof ins.providerSymbols.hithink !== "string") continue;
    knownSymbols[ins.providerSymbols.hithink.toUpperCase()] = true;
    if (!provHtFamilyOf(ins) || !mktIsOwn(PROV_HT_MARKET_OF, provHtSuffixOf(ins.providerSymbols.hithink))) continue;   // 只认带市场后缀的股票 / ETF / 指数
    byId[ins.id] = ins;
    ids.push(ins.id);
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && typeof ins.providerSymbols.hithink === "string" ? ins.providerSymbols.hithink : null;
  }

  const manifest = {
    id: "hithink",
    version: "2026.12",
    authType: "header_api_key",
    priority: 9,
    attribution: "同花顺金融数据",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true, volumeUnit: { CN: "股" } },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      { capability: "quote.batch", instrumentIds: ids.slice(), quality: "live", limits: { batchMax: MKT_LIMITS.batchMax, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: PROV_HT_MAX_DAILY_BARS, maxBodyBytes: 2 * 1024 * 1024 } },
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      /* 端外没有 A 股分钟级数据：chart.intraday 不声明（详情页分时周期按「无来源」如实禁用）。 */
    ],
  };

  /* 一次 execute 的截止时刻（真实时钟）：路由器给的 call.deadlineMs 已扣掉排队时间，从首次出网起算并按 call 对象记住——
   * 同一次 execute 的多跳串行共用这一份时限，每跳只拿剩余部分（新股日历 6 连发不会拖成 6 个请求时限）。 */
  const deadlineOf = new WeakMap();
  function deadlineAtOf(call) {
    let at = deadlineOf.get(call);
    if (at == null) {
      const dm = call.deadlineMs;
      at = Date.now() + (Number.isFinite(dm) ? Math.min(MKT_LIMITS.requestMs, Math.max(1, dm)) : MKT_LIMITS.requestMs);
      deadlineOf.set(call, at);
    }
    return at;
  }

  async function getJson(pathAndQuery, limitBytes, capability, call, key, nowMs) {
    /* 入参（检索关键词）里混入凭据：出了网就是把凭据写进 URL 查询串——不发这个请求。关键词是编码后拼进 URL 的，
     * 所以除原文还要查编码形态（Key 带保留字符时两者不同）。 */
    const encKey = encodeURIComponent(key);
    if (pathAndQuery.indexOf(key) >= 0 || (encKey !== key && pathAndQuery.indexOf(encKey) >= 0)) {
      throw mktErr("invalid_data", "hithink: request rejected", { detail: "credential-in-input" });
    }
    const left = deadlineAtOf(call) - Date.now();
    if (left <= 0) throw mktErr("timeout", "hithink: query deadline reached");   // 必超时的请求不发，也不占出网预算
    const body = await provLicFetchJson(PROV_HT_URL + pathAndQuery, { "X-api-key": key }, limitBytes, "hithink", capability,
      Object.assign({}, call, { deadlineMs: left }), key);
    return provHtUnwrap(body, capability, nowMs);
  }

  /* 快照行 → 规范 Quote。时间是整批的数据就绪时间（上游没有逐项时间）；0 价不是有效报价（未成交 / 无数据）。 */
  function provHtQuoteFromRow(o, instrumentId, batchTs, withVolume) {
    const row = o == null || typeof o !== "object" ? {} : o;
    const price = provNum(row.last_price);
    if (price == null || price <= 0) throw mktErr("unavailable", "hithink quote: no last_price", { detail: "empty-quote" });
    return provQuote({
      instrumentId,
      name: null,
      price,
      change: provNum(row.price_change),
      changePercent: provNum(row.price_change_ratio_pct),
      open: provNum(row.open_price),
      high: provNum(row.high_price),
      low: provNum(row.low_price),
      previousClose: provNum(row.prev_price),
      volume: withVolume ? provNum(row.volume) : null,
      providerTimestamp: batchTs,
    });
  }

  /* 一族端点取一批代码的快照：按 URL 长度分段（urlMax 512 是传输层硬上限，自定义资产代码最长 48 字符），段间串行。
   * 回 { rows: Map<thscode 大写 → 行>, batchTs }。 */
  async function fetchSnapshot(family, codes, call, key, capability, nowMs) {
    const ep = PROV_HT_ENDPOINTS[family];
    const prefix = PROV_HT_URL + ep.snapshot;
    const chunks = [];
    let cur = [];
    let len = prefix.length;
    for (const c of codes) {
      const add = encodeURIComponent(c).length + (cur.length ? 1 : 0);
      if (cur.length && len + add > MKT_LIMITS.urlMax - 8) { chunks.push(cur); cur = []; len = prefix.length; }
      cur.push(c);
      len += add;
    }
    if (cur.length) chunks.push(cur);
    const rows = Object.create(null);
    let batchTs = null;
    let seenTs = false;
    for (const ch of chunks) {
      const data = await getJson(ep.snapshot + ch.map(encodeURIComponent).join(","), 512 * 1024, capability, call, key, nowMs);
      if (!Array.isArray(data.item)) throw mktErr("parse", "hithink snapshot: unexpected shape");
      /* 整批时间守卫：未来 / 离群过期的时间戳不让任何一行冒充实时 */
      const ts = provNum(data.timestamp);
      const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
      if (bad) throw bad;
      if (ts != null && (!seenTs || ts > batchTs)) { batchTs = ts; seenTs = true; }
      for (const r of data.item) {
        if (!r || typeof r.thscode !== "string" || r.thscode === "") continue;
        const k = r.thscode.toUpperCase();
        if (!mktIsOwn(rows, k)) rows[k] = r;        // 同一代码多行只认第一行，不拼接
      }
    }
    return { rows, batchTs };
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "hithink");
    const nowMs = call && call.now != null ? call.now : Date.now();
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const ins = mktIsOwn(byId, id);
        if (!ins) throw mktErr("unsupported", "hithink: no symbol for instrument");
        const sym = ins.providerSymbols.hithink;
        const { rows, batchTs } = await fetchSnapshot(ins.kind, [sym], call, key, cap, nowMs);
        const row = mktIsOwn(rows, sym.toUpperCase());
        if (!row) throw mktErr("unavailable", "hithink quote: symbol missing in response", { detail: "empty-quote" });
        const q = provHtQuoteFromRow(row, id, batchTs, ins.kind !== "index");
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "quote.batch") {
        const idsIn = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
        if (!idsIn.length || idsIn.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "hithink: batch size out of range");
        /* 按端点族分组（路由器按市场分组，同一市场里股票 / ETF / 指数仍可能混在一批） */
        const byFamily = Object.create(null);
        for (const id of idsIn) {
          const ins = mktIsOwn(byId, id);
          if (!ins) throw mktErr("unsupported", "hithink: no symbol for instrument");
          (byFamily[ins.kind] || (byFamily[ins.kind] = [])).push(id);
        }
        const quotes = [];
        let latest = null;
        let firstErr = null;
        for (const family of Object.keys(byFamily)) {
          const famIds = byFamily[family];
          let got = null;
          try {
            got = await fetchSnapshot(family, famIds.map((id) => byId[id].providerSymbols.hithink), call, key, cap, nowMs);
          } catch (e) {
            /* 一族端点失败只让这一族的项落空（路由器逐项回退到下一候选），别族的行照常交付；全族都失败才按失败收场。 */
            if (provHtIsProviderLevel(e)) throw e;
            if (!firstErr) firstErr = e;
            continue;
          }
          for (const id of famIds) {
            const row = mktIsOwn(got.rows, byId[id].providerSymbols.hithink.toUpperCase());
            if (!row) continue;                                    // 上游缺行：只丢该项
            try {
              const q = provHtQuoteFromRow(row, id, got.batchTs, byId[id].kind !== "index");
              quotes.push(q);
              if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
            } catch (e) {
              if (e instanceof MarketError && (e.code === "unavailable" || e.code === "invalid_data")) continue;   // 单行缺价只丢该项
              throw e;
            }
          }
        }
        if (!quotes.length) throw firstErr || mktErr("unavailable", "hithink batch: no usable rows", { detail: "empty-series" });
        return { quotes, providerTimestamp: latest };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const ins = mktIsOwn(byId, id);
        if (!ins) throw mktErr("unsupported", "hithink: no symbol for instrument");
        const params = request.params || {};
        const interval = params.interval === "1w" || params.interval === "1M" ? params.interval : "1d";
        const want = provHtClamp(params.limit, 1, 320, 120);
        /* 端外只有日线：周线一周约 5 根、月线约 22 根，按周期放大取数再由引擎聚合（否则 180 根周线聚合出来只剩 36 根）。 */
        const limit = interval === "1w" ? Math.min(PROV_HT_MAX_DAILY_BARS, want * 5 + 5)
          : interval === "1M" ? Math.min(PROV_HT_MAX_DAILY_BARS, want * 22 + 10) : want;
        const ep = PROV_HT_ENDPOINTS[ins.kind];
        /* 请求口径与实际口径：股票按请求的 adjust（显式带，不复用上游缺省 forward）；ETF 历史固定前复权；指数无复权。 */
        const requested = PROV_HT_ADJUSTS.indexOf(params.adjust) >= 0 ? params.adjust : "none";
        const actual = ep.adjust ? requested : (ins.kind === "etf" ? "forward" : "none");
        /* 时间窗按条数推：A 股一年约 243 个交易日，多给七成余量吸收长假与停牌。 */
        const spanDays = Math.ceil(limit * 1.7) + 20;
        const data = await getJson(ep.historical + "?thscode=" + encodeURIComponent(ins.providerSymbols.hithink) + "&interval=1d" +
          (ep.adjust ? "&adjust=" + requested : "") + "&start=" + String(nowMs - spanDays * PROV_HT_DAY_MS) + "&end=" + String(nowMs),
          2 * 1024 * 1024, cap, call, key, nowMs);
        if (!Array.isArray(data.item)) throw mktErr("parse", "hithink historical: unexpected shape");
        const withVolume = ins.kind !== "index";
        const bars = provBars(data.item, (r) => {
          const d = r && typeof r === "object" ? provHtShanghaiDate(provNum(r.date_ms)) : null;
          return d ? [d, r.open_price, r.high_price, r.low_price, r.close_price, withVolume ? r.volume : null] : null;
        }, 1).map((b) => Object.assign({}, b, { adjustment: actual }));
        if (!bars.length) throw mktErr("unavailable", "hithink historical: empty", { detail: "empty-series" });
        const outBars = bars.slice(-limit);
        const bad = provCheckOhlcSeries(outBars, nowMs);
        if (bad) throw bad;
        return {
          bars: outBars,
          providerTimestamp: outBars[outBars.length - 1].timestamp,
          warnings: actual === requested ? [] : [ins.kind === "etf" ? "adjust-forward-only" : "adjust-not-applicable"],
        };
      }
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };   // 纯空白不出网
        const limit = provHtClamp(params.limit, 1, 50, 20);
        const q = encodeURIComponent(kw);
        const path = "/api/meta/tickers/search?q=" + q + "&asset_type=" + PROV_HT_SEARCH_TYPES + "&limit=" + String(limit);
        /* 关键词编码后带传输层拒收的编码分隔符（百分号、斜杠等）或整条 URL 超长：不发必被拒的请求，按无匹配收场。 */
        if (/%(?:2f|5c|00|25)/i.test(q) || (PROV_HT_URL + path).length > MKT_LIMITS.urlMax) return { items: [], hasMore: false, providerTimestamp: nowMs };
        const data = await getJson(path, 256 * 1024, cap, call, key, nowMs);
        if (!Array.isArray(data.item)) throw mktErr("parse", "hithink search: unexpected shape");
        const items = [];
        for (const r of data.item) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const thscode = typeof o.thscode === "string" ? o.thscode : "";
          const suffix = provHtSuffixOf(thscode);
          const ticker = typeof o.ticker === "string" && o.ticker !== "" ? o.ticker : (suffix ? thscode.slice(0, thscode.length - suffix.length - 1) : "");
          const type = mktIsOwn(PROV_HT_TYPE_OF, String(o.asset_type == null ? "" : o.asset_type));
          const market = mktIsOwn(PROV_HT_MARKET_OF, suffix);
          if (!/^[A-Za-z0-9._-]{1,24}$/.test(ticker) || !type || !market) continue;   // 规范外类型 / 后缀：不入目录
          if (o.end_date != null) continue;                     // 已到期（退市）的不给
          /* 目录里已有的（内置或已添加的自定义）：本地检索已列出——按规范 id 或已登记的同花顺代码任一命中即跳过 */
          if (mktIsOwn(knownIds, type + ":" + market + ":" + ticker) || mktIsOwn(knownSymbols, thscode.toUpperCase())) continue;
          items.push({
            symbol: ticker,
            name: o.name == null ? null : String(o.name),
            exchange: market,
            region: "CN",
            currency: typeof o.currency === "string" && /^[A-Z]{3}$/.test(o.currency) ? o.currency : "CNY",   // 币种照上游给（文档字段）；缺了才按人民币
            instrumentType: type,
            providerSymbol: thscode,
            providerId: "hithink",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: false, providerTimestamp: nowMs };
      }
      if (cap === "calendar.economic") {
        /* 新股日历：沪深、京市两个市场 × 三个发行阶段，各取一次（市场与阶段都是单值必填，并不成更少的请求）；上游只给在途记录，
         * 没有时间窗与可传的分页参数（文档写「分页从 1 开始、实际记录范围以返回值为准」——单次是否全量待实测校准），窗口过滤由服务层做。 */
        const recs = [];
        for (const market of PROV_HT_IPO_MARKETS) {
          for (const status of PROV_HT_IPO_STATUS) {
            const data = await getJson("/api/a-share/ipo/calendar-list?market=" + market + "&status=" + status, 256 * 1024, cap, call, key, nowMs);
            if (!Array.isArray(data.item)) throw mktErr("parse", "hithink ipo: unexpected shape");
            recs.push.apply(recs, data.item);
          }
        }
        /* 同一只新股可能同时出现在多个阶段：按代码合并，字段以信息量最大的一条为准，不拼接两行。 */
        const best = Object.create(null);
        for (const r of recs) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const code = typeof o.ticker === "string" && o.ticker !== "" ? o.ticker : (typeof o.thscode === "string" ? o.thscode : "");
          if (!code) continue;
          const rich = ["name", "subscription_date", "listing_date", "issue_price"].filter((k) => o[k] != null).length;
          const prev = mktIsOwn(best, code);
          if (!prev || rich > prev.rich) best[code] = { rich, o };
        }
        const events = [];
        /* 一条发行记录出两个全天事件：申购日（重要性 2）与上市日（重要性 1）。日期未定（上市日常为 null）的不编。 */
        const push = (kind, rec, dateStr, importance, zh, en) => {
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
          if (!m) return;
          const code = typeof rec.ticker === "string" && rec.ticker !== "" ? rec.ticker : String(rec.thscode);
          const name = rec.name == null ? code : String(rec.name);
          const bj = provHtSuffixOf(rec.thscode) === "BJ";
          const subCode = kind === "sub" && typeof rec.subscription_code === "string" && rec.subscription_code !== "" && rec.subscription_code !== code
            ? rec.subscription_code : null;
          const price = rec.issue_price == null ? null : provRound(rec.issue_price, 2);   // 未定价（null）不补零
          const scheduledAt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 8 * 3600e3;   // 当地零点作日期标记
          events.push({
            id: "hithink-ipo-" + kind + ":" + code,
            sourceId: "hithink",
            scheduledAt,
            timezone: "Asia/Shanghai",
            allDay: true,
            timeVerified: false,                                   // 全天事件：没有精确时刻
            country: "CN",
            currency: "CNY",
            title: zh + "：" + name + "（" + code + (bj ? " · 北交所" : "") + "）" + (subCode ? " · 申购代码 " + subCode : "") + (price != null ? " · 发行价 " + price + " 元" : ""),
            titleEn: en + ": " + name + " (" + code + (bj ? " · BSE" : "") + ")" + (subCode ? " · code " + subCode : "") + (price != null ? " · issue price " + price + " CNY" : ""),
            importance,
            actual: null,
            forecast: null,
            previous: null,
            unit: null,
            status: scheduledAt > nowMs ? "scheduled" : "awaiting",   // 没有公布值：到点后 awaiting，不伪造
            affect: null,
            updatedAt: null,
            scopeNote: "ipo-cn",
          });
        };
        for (const code of Object.keys(best)) {
          const rec = best[code].o;
          push("sub", rec, rec.subscription_date, 2, "新股申购", "IPO subscription");
          push("list", rec, rec.listing_date, 1, "新股上市", "IPO listing");
        }
        events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return { events, providerTimestamp: nowMs, warnings: ["ipo-calendar-cn"] };
      }
      if (cap === "news.feed") {
        /* A 股栏目快讯：首屏 seq=0，翻历史传上一页末条的 seq。上游没有页长参数：多给的按 limit 截断，游标记在
         * 实际交付的末条上（不是上游页末条），续页从它之后接着取；空页＝没有更多历史。 */
        const params = request.params || {};
        if (params.cursor != null && !(typeof params.cursor === "string" && /^\d{1,20}$/.test(params.cursor))) {
          throw mktErr("invalid_data", "hithink flash: bad cursor");   // 不是本源发过的游标：不悄悄回到首屏重发一遍
        }
        const cursor = params.cursor == null ? "0" : params.cursor;
        const limit = provHtClamp(params.limit, 1, 50, 20);
        const data = await getJson("/api/news/flash/list?tag_id=" + String(PROV_HT_FLASH_TAG) + "&seq=" + cursor, 1024 * 1024, cap, call, key, nowMs);
        if (!Array.isArray(data.items)) throw mktErr("parse", "hithink flash: unexpected shape");
        const page = data.items.slice(0, limit);
        const items = [];
        for (const r of page) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const idv = typeof o.id === "string" && o.id !== "" ? o.id : (o.create_time_ms != null && o.title != null ? provStableHash(String(o.create_time_ms) + "|" + String(o.title)) : "");
          if (!idv || typeof o.title !== "string" || o.title === "") continue;
          items.push({
            id: "hithink:" + idv,
            providerId: "hithink",
            publishedAt: provNum(o.create_time_ms),
            title: o.title,
            summary: o.summary == null ? null : String(o.summary),
            url: typeof o.encoded_url === "string" && /^https:\/\//.test(o.encoded_url) ? o.encoded_url : null,
            importance: null,                                     // 上游没有重要性口径：不猜
            tags: Array.isArray(o.tags) ? o.tags.map((t) => (t && typeof t.name === "string" ? t.name : null)).filter((x) => x != null) : [],
          });
        }
        const last = page[page.length - 1];
        const hasMore = page.length > 0 && last != null && typeof last.seq === "string" && /^\d{1,20}$/.test(last.seq);
        return {
          items,
          cursor: hasMore ? String(last.seq) : null,
          hasMore,
          providerTimestamp: items.reduce((m, it) => (it.publishedAt != null && (m == null || it.publishedAt > m) ? it.publishedAt : m), null),
        };
      }
      throw mktErr("unsupported", "hithink: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "hithink", cap), key);
    }
  }

  return {
    id: "hithink",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
