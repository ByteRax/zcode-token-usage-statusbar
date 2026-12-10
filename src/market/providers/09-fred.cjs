/* providers/09-fred.cjs —— FRED（圣路易斯联储）宏观序列适配器（双通道，可选 Key，批次 A3）。
 * 有 Key：官方 JSON API api.stlouisfed.org/fred/series/observations（sort_order=desc 按期取，
 *   "." → null，带 vintage 日期），并支持 calendar.economic（/fred/releases/dates）。api_key 按官方协议只进
 *   URL 查询；错误/日志一律不回显——出口统一过 mktScrubText（其 [?&]api_key= 规则）+ Key 原文
 *   精确替换双层清洗（同金十 MC-PROV-14 纪律）。带 Key 被 401/403 拒 → auth 不降级（可修复）；
 *   provWrapErr 把 auth+401/403 降 http 瞬败是无凭据反爬的口径，这里语义不同。
 * 无 Key：公开无密钥 CSV fred.stlouisfed.org/graph/fredgraph.csv（官方图表数据端点），日期窗
 *   cosd/coed 由 limit 推导（CSV 没有条数参数，按 limit×31+16 自然日取窗，末尾裁 limit 条，
 *   覆盖日/月/季节奏）。
 * 该端点按 User-Agent 放行（2026-12-09 实测，s2/wire-samples/probe/ua-matrix.log）：缺省 UA、浏览器 UA、
 *   "node"、不带地址的 RaxBox 标识一律被重置连接；带项目地址的诚实标识（transport 缺省 UA
 *   MKT_USER_AGENT）稳定 200（引擎真实传输、生产 5 秒上限 3 轮 24/24，fred-ua-real-url.json）。
 *   本适配器不自带 UA：不伪装成 curl / python / 浏览器，靠如实自报身份通过。
 * 宏观数据节奏随序列（日/月/季）：provider 只拒未来时间；陈旧度按频率由服务层判（16 日口径
 * 会误杀月度序列，故 quote/chart 不套 quoteMaxAgeMs/intradaySeriesMaxAgeMs）。
 * 宏观序列是观测值不是市场价：unit "%" 的收益率系列照样忠实给绝对变化（基点）与百分比变化，
 * 绝不冒充债券价格。VIXCLS 有版权署名要求 → warnings: ["copyrighted-citation-required"]。
 * 宏观数据严禁持久化存档（cachePolicy 双 false）。macro.series 是 A3 新增能力（不在
 * MKT_CAPABILITIES_STAGE_A），由主控集成的引擎按本文件返回形状消费。 */
"use strict";

const PROV_FRED_API = "https://api.stlouisfed.org/fred";
const PROV_FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const PROV_FRED_LIMIT_MAX = 1000;
const PROV_FRED_ATTRIBUTION = "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.";

/* 观测值归一："." / 空 / 非数 → null（FRED 缺测标记）。 */
function fredObsValue(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === "" || s === ".") return null;
  return provNum(s);
}

/* 日期串 → UTC 零点 ms；格式不符/假日期（2026-02-30）→ null，绝不滚日。 */
function fredDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === String(dateStr) ? ts : null;
}

function fredIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 两层清洗：先通用脱敏（查询串 api_key 规则等），再按 Key 原文精确替换（与 core 层相互独立）。 */
function fredScrub(text, key) {
  let s = mktScrubText(text);
  if (key && s.indexOf(key) >= 0) s = s.split(key).join("[redacted]");
  return s;
}

function mktFredCreate(instruments, factoryCtx) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  /* 经济日历只有带 Key 的官方通道：没 Key 不声明（声明了每次日历合并都会白跑并落一个 unconfigured）。 */
  const withKey = Boolean(factoryCtx && typeof factoryCtx.hasCredential === "function" && factoryCtx.hasCredential("fred"));
  const byId = Object.create(null);       // instrumentId → ins
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.fred) continue;
    const sid = String(ins.providerSymbols.fred);
    if (!/^[A-Z0-9_]{1,32}$/.test(sid)) continue;   // FRED series id 形态白名单（fail-closed）
    byId[ins.id] = ins;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.fred ? ins.providerSymbols.fred : null;
  }

  function credOf(call) {
    return call && call.credential != null && call.credential !== "" ? String(call.credential) : null;
  }

  /* 带 Key 被 401/403 拒 → auth 不降级（用户可修复）。 */
  function fredWrapErr(e, capability, key) {
    if (key && e instanceof MarketError && e.code === "auth") {
      return mktErr("auth", "fred: api key rejected", { httpStatus: e.httpStatus });
    }
    return provWrapErr(e, "fred", capability);
  }

  /* 官方 API 错误体 {error_code,error_message} → 归一；消息清洗，不回显 Key。 */
  function fredBodyErr(body, key) {
    const code = provNum(body != null && typeof body === "object" ? body.error_code : null);
    if (code == null) throw mktErr("parse", "fred: unexpected payload");
    const msg = fredScrub(body && body.error_message != null ? String(body.error_message) : "error_code " + code, key);
    if (/api_key/i.test(msg)) throw mktErr("auth", "fred: " + msg);
    throw mktErr("invalid_data", "fred: " + msg);
  }

  /* 官方 JSON 通道（带 Key）：qs 以 "?" 开头；api_key/file_type 在此追加。 */
  async function fredApiGet(qs, capability, call) {
    const key = credOf(call);
    if (!key) throw mktErr("unconfigured", "fred: credential required for " + capability);
    let res;
    try {
      res = await call.transport.fetch(PROV_FRED_API + qs + "&api_key=" + encodeURIComponent(key) + "&file_type=json",
        { method: "GET", limitBytes: 2 * 1024 * 1024 }, call);
    } catch (e) { throw fredWrapErr(e, capability, key); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "fred JSON 解析失败");
    if (body == null || typeof body !== "object") throw mktErr("parse", "fred: unexpected payload");
    return body;
  }

  /* observations（desc）→ 升序 [{date, timestamp, value, releaseDate}]；releaseDate 取
   * realtime_start（vintage 日期）。坏日期行丢弃，不伪造。 */
  function obsFromJson(body, key) {
    if (!Array.isArray(body.observations)) fredBodyErr(body, key);
    const obs = [];
    for (const o of body.observations) {
      if (o == null || typeof o !== "object") continue;
      const d = String(o.date == null ? "" : o.date);
      const ts = fredDayTs(d);
      if (ts == null) continue;
      const rel = o.realtime_start != null ? fredDayTs(String(o.realtime_start)) : null;
      obs.push({ date: d, timestamp: ts, value: fredObsValue(o.value), releaseDate: rel != null ? String(o.realtime_start) : null });
    }
    obs.reverse();   // 上游 sort_order=desc → 引擎口径升序
    return obs;
  }

  /* 公开 CSV 通道：observation_date,<sid> 表；空值/"." → null；升序原样。 */
  function obsFromCsvText(text, sid) {
    const lines = String(text == null ? "" : text).split(/\r?\n/);
    if (!lines.length || lines[0].trim() === "") throw mktErr("parse", "fred csv: empty payload");
    const head = lines[0].split(",").map((s) => s.trim());
    if (head[0] !== "observation_date") throw mktErr("parse", "fred csv: unexpected header");
    let col = -1;
    for (let i = 1; i < head.length; i++) {
      if (head[i] === sid) { col = i; break; }
    }
    if (col < 0) throw mktErr("parse", "fred csv: series column missing");
    const obs = [];
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "") continue;
      const cells = lines[i].split(",");
      const d = cells[0] != null ? cells[0].trim() : "";
      const ts = fredDayTs(d);
      if (ts == null) continue;
      obs.push({ date: d, timestamp: ts, value: fredObsValue(cells[col]), releaseDate: null });
    }
    return obs;
  }

  async function obsViaJson(sid, limit, call) {
    const body = await fredApiGet("/series/observations?series_id=" + encodeURIComponent(sid) +
      "&sort_order=desc&limit=" + String(limit), "macro.series", call);
    return obsFromJson(body, credOf(call));
  }

  /* CSV 通道没有条数参数：按 limit×31+16 自然日取窗（覆盖月/季节奏），末尾由调用方裁 limit 条。 */
  async function obsViaCsv(sid, limit, call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const end = fredIsoDay(nowMs);
    const start = fredIsoDay(fredDayTs(end) - (limit * 31 + 16) * 24 * 3600 * 1000);
    const url = PROV_FRED_CSV + "?id=" + encodeURIComponent(sid) + "&cosd=" + start + "&coed=" + end;
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes: 2 * 1024 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "fred", "macro.series"); }
    return obsFromCsvText(provDecodeUtf8(res.bytes), sid);
  }

  function obsFor(sid, limit, call) {
    return credOf(call) ? obsViaJson(sid, limit, call) : obsViaCsv(sid, limit, call);
  }

  /* 最新两期有效观测（缺测 "." 行跳过）：不足两期不成 quote/change。 */
  function latestTwo(obs) {
    let last = null;
    let prev = null;
    for (let i = obs.length - 1; i >= 0; i--) {
      if (obs[i].value == null) continue;
      if (last == null) { last = obs[i]; continue; }
      prev = obs[i];
      break;
    }
    return { last, prev };
  }

  function baseWarnings(sid) {
    return sid === "VIXCLS" ? ["copyrighted-citation-required"] : [];
  }

  async function executeSeries(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const ins = mktIsOwn(byId, id);
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(PROV_FRED_LIMIT_MAX, Math.floor(request.params.limit))) : 120;
    const obs = await obsFor(sid, limit, call);
    if (!obs.length) throw mktErr("unavailable", "fred: empty series", { detail: "empty-series" });
    const two = latestTwo(obs);
    if (!two.last || !two.prev) throw mktErr("unavailable", "fred: not enough valid observations", { detail: "empty-series" });
    return {
      seriesId: sid,
      instrumentId: id,
      unit: ins && ins.quoteUnit != null ? ins.quoteUnit : null,
      frequency: ins && ins.frequency != null ? ins.frequency : "daily",
      observations: obs,
      latest: two.last.value,
      previous: two.prev.value,
      change: provRound(two.last.value - two.prev.value, 6),
      warnings: baseWarnings(sid),
      attribution: PROV_FRED_ATTRIBUTION,
    };
  }

  /* 报价：由最新两期有效观测值构造——price/previousClose 是观测值，change/changePercent 是
   * 观测值变化。宏观序列不是市场价：unit "%" 的收益率系列同样忠实给绝对变化（基点）与百分比
   * 变化，绝不冒充债券价格。 */
  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const ins = mktIsOwn(byId, id);
    const obs = await obsFor(sid, 8, call);   // 只需最新两期有效观测：多取几期防末期为缺测
    const two = latestTwo(obs);
    if (!two.last || !two.prev) throw mktErr("unavailable", "fred: not enough valid observations", { detail: "empty-series" });
    /* 只拒未来时间；陈旧度按频率由服务层判（月度序列不能按 16 日口径卡死） */
    const bad = provCheckTimestamp(two.last.timestamp, call.now, null);
    if (bad) throw bad;
    const q = provQuote({
      instrumentId: id,
      name: ins && ins.name ? ins.name.zh : null,
      price: two.last.value,
      change: provRound(two.last.value - two.prev.value, 6),
      changePercent: two.prev.value !== 0 ? provRound((two.last.value - two.prev.value) / two.prev.value * 100, 4) : null,
      open: null,
      high: null,
      low: null,
      previousClose: two.prev.value,
      volume: null,
      providerTimestamp: two.last.timestamp,
    });
    return { quote: q, providerTimestamp: two.last.timestamp, warnings: ["macro-series-observation"].concat(baseWarnings(sid)) };
  }

  /* 宏观历史日线观察序列：open=high=low=close=value、volume null（单利率序列，不冒充市场 OHLC）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const obs = await obsFor(sid, limit, call);
    const rows = [];
    for (const o of obs) {
      if (o.value == null) continue;
      rows.push([o.date, o.value, o.value, o.value, o.value, null]);
    }
    const bars = provBars(rows, (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "fred: empty series", { detail: "empty-series" });
    /* 只拒未来时间；月/季节奏不按 16 日口径卡死（同 quote.latest） */
    const bad = provCheckTimestamp(bars[bars.length - 1].timestamp, call.now, null);
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["macro-observation-series"].concat(baseWarnings(sid)) };
  }

  /* 经济日历（仅带 Key 官方通道）：/fred/releases/dates 取最近 200 条（desc），按 range 窗过滤。
   * FRED 只给日期不给时刻（UTC 零点只表示「该日」），也无重要性评级 → importance 恒 null
   * （minImportance 参数无从过滤，忽略不报错）；keyword 按标题包含过滤。 */
  async function executeCalendar(request, call) {
    const key = credOf(call);
    if (!key) throw mktErr("unconfigured", "fred: release calendar needs api key");
    const body = await fredApiGet("/releases/dates?include_release_dates_with_no_data=true&sort_order=desc&limit=200", "calendar.economic", call);
    if (!Array.isArray(body.release_dates)) fredBodyErr(body, key);
    const nowMs = call.now != null ? call.now : Date.now();
    const day0 = fredDayTs(fredIsoDay(nowMs));
    const range = request.params && request.params.range != null ? String(request.params.range) : "week";
    const winStart = range === "tomorrow" ? day0 + 24 * 3600 * 1000
      : range === "today" ? day0
        : day0 - 7 * 24 * 3600 * 1000;   // week：含过去 7 天（刚发布的也要能看见）
    const winEnd = range === "today" ? day0 + 24 * 3600 * 1000
      : range === "tomorrow" ? day0 + 2 * 24 * 3600 * 1000
        : day0 + 7 * 24 * 3600 * 1000;
    const kw = request.params && request.params.keyword != null ? String(request.params.keyword).trim().toLowerCase() : "";
    const todayIso = fredIsoDay(nowMs);
    const events = [];
    let latest = null;
    for (const r of body.release_dates) {
      if (r == null || typeof r !== "object") continue;
      const d = String(r.date == null ? "" : r.date);
      const ts = fredDayTs(d);
      if (ts == null || ts < winStart || ts >= winEnd) continue;
      const title = r.release_name != null ? String(r.release_name) : null;
      if (kw && !(title != null && title.toLowerCase().indexOf(kw) >= 0)) continue;
      events.push({
        id: "fred:" + provStableHash(d + "|" + title),
        sourceId: "fred",
        scheduledAt: ts,
        timezone: "UTC",
        title,
        importance: null,        // 无评级：不猜
        actual: null,
        forecast: null,
        previous: null,
        unit: null,
        status: d < todayIso ? "released" : "scheduled",   // 日期级判断：昨日及以前视作已发布，当日未知按 scheduled
        affect: null,
        updatedAt: null,
      });
      if (latest == null || ts > latest) latest = ts;
    }
    events.sort((a, b) => a.scheduledAt - b.scheduledAt);
    return { events, providerTimestamp: latest };
  }

  async function execute(request, call) {
    if (request.capability === "macro.series") return executeSeries(request, call);
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    if (request.capability === "calendar.economic") return executeCalendar(request, call);
    throw mktErr("unsupported", "fred: capability not declared");
  }

  const manifest = {
    id: "fred",
    version: "2026.12",
    authType: "optional_query_key",
    priority: PROV_DEFAULT_PRIORITY.fred,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: PROV_FRED_ATTRIBUTION,
    admission: "APPROVED",                   // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   // 宏观数据严禁持久化存档
    capabilities: [
      { capability: "macro.series", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 2 * 1024 * 1024 } },
      { capability: "quote.latest", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 2 * 1024 * 1024 } },
    ].concat(withKey
      ? [{ capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 2 * 1024 * 1024 } }]
      : []),
  };

  return {
    id: "fred",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
