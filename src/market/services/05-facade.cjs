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
  // admission 没传才用受审登记表；传了但不是非空数组 → 一个都不登记（与 mktBuildRegistry 同口径，MC-SVC-54）
  const admissionTable = d.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(d.admission) ? d.admission : []);
  const transportRef = d.transport || null;

  let disposed = false;
  let enabled = false;
  let generation = 1;
  const startedAt = now();
  const epochs = new Map();          // credentialProfile → epoch（凭据档代际）
  const credentials = new Map();     // profile → token string|null
  const enabledSet = Object.create(null);   // providerId → true
  let refreshBaseSeconds = 30;
  let routeOverride = null;
  const initialConfig = d.config == null ? {} : d.config;
  let registry = d.registry || mktBuildRegistry({ config: initialConfig, admission: admissionTable });
  configProvidersInto(initialConfig);

  const cache = mktCreateCache({ now });
  const flights = mktCreateFlights();
  const breaker = mktCreateBreaker({ now, jitter });
  const budget = mktCreateBudget({ now, budgetStore: d.budgetStore });
  const gates = mktCreateGates();
  const metrics = mktCreateMetrics({ now });
  const demands = new Map();         // subscriberId → demand
  const newsPages = new Map();       // queryHash → {providerId, cursor, hasMore, generation}
  let subSeq = 0;
  let probeNotBefore = 0;           // 诊断探测冷却到期时刻（service.probe）

  const SVC_PROBE_CAPABILITIES = ["quote.latest", "chart.intraday", "calendar.economic", "news.feed", "news.search"];
  const SVC_PROBE_COOLDOWN_MS = 60 * 1000;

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
    fencedGet(profile, snap) {
      if (disposed) return true;
      if (!snap) return false;
      const s = mktIsOwn(snap, profile);
      return s != null && s !== epochOf(profile);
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
  function bumpEpoch(profile) {
    epochs.set(profile, (epochs.get(profile) || 0) + 1);
    generation++;
    for (const dm of demands.values()) dm.generation = generation;
  }

  function configProvidersInto(cfg) {
    const providers = cfg && cfg.providers && typeof cfg.providers === "object" ? cfg.providers : {};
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
      const range = q.params && q.params.range ? q.params.range : "1d";
      return { bucket: "intraday", key: q.instrumentId + "|" + range, idKey: q.instrumentId + "|" + range };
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
    if (capability === "quote.batch") {
      const byId = new Map();
      for (const item of payload.quotes) byId.set(item.instrumentId, item);
      const out = [];
      const missing = [];
      let latest = payload.providerTimestamp;
      const warnings = [];
      for (const id of q.instrumentIds || []) {
        const item = byId.get(id);
        if (item) {
          const a = assembleQuote({ instrumentId: id }, item, fetchedAt);
          out.push({ instrumentId: id, quote: a.quote, error: null });
          for (const m of a.missing) missing.push(id + "." + m);
          for (const w of a.warnings) if (warnings.indexOf(w) < 0) warnings.push(w);
          if (a.providerTimestamp != null && (latest == null || a.providerTimestamp > latest)) latest = a.providerTimestamp;
        } else {
          out.push({ instrumentId: id, quote: null, error: { code: "unavailable", message: "no data" } });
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
        freshness: freshWarningFor(latest, fetchedAt, warnings),
        tradingDate: null,
      };
    }
    if (capability === "chart.intraday") {
      const ins = mktInstrumentOf(q.instrumentId);
      const warnings = [];
      if (ins && ins.unitUnverified) warnings.push("unit-unverified");
      for (const w of payload.warnings || []) if (warnings.indexOf(w) < 0) warnings.push(w);
      const range = q.params && q.params.range ? q.params.range : "1d";
      const pt = payload.providerTimestamp;
      return {
        data: { instrumentId: q.instrumentId, range, points: payload.points },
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
      for (const p of pts) {
        if (!p || p.timestamp == null || p.timestamp <= last) throw mktErr("invalid_data", "points not ascending", { detail: "time-order" });
        last = p.timestamp;
      }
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

  function newsBindingFor(q, capability, ck) {
    if (capability !== "news.feed" || !q.params || q.params.cursor == null) return null;
    const entry = newsPages.get(ck.queryHash);
    if (!entry) return null;
    if (entry.generation !== generation) return null;             // 重开代际 → 首屏重来
    if (entry.cursor !== q.params.cursor) return null;            // 游标与登记不符 → 首屏重来
    return { providerId: entry.providerId, opaque: entry.cursor };
  }

  async function runPipeline(q, capability, ck, sparkBuckets, ctx) {
    const fenceSnapshot = {};
    const profile = chainProfileOf(capability);
    fenceSnapshot[profile] = epochOf(profile);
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
      const routed = await router.run({
        capability,
        instrumentId: q.instrumentId,
        instrument: q.instrumentId ? mktInstrumentOf(q.instrumentId) : null,
        instrumentIds: q.instrumentIds,
        params: q.params,
        priority: ctx.priority,
        signal: ctrl ? ctrl.signal : ctx.signal,
        deadlineAt: ctx.deadlineAt,
        qualityRequirement: q.qualityRequirement,
        cursorBinding: newsBindingFor(q, capability, ck),
        probe: q.probe ? { providerId: q.probe } : null,
        fenceSnapshot,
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
      if (lastCode === "quota") emitSystem("quota", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      if (lastCode === "auth") emitSystem("auth", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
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
    const assembled = assemblePayload(q, capability, routed.payload, fetchedAt);
    const data = assembled.data;   // sparkline 也存完整的点，降采样只在出口（sparkView）
    const timing = { fetchedAt, providerTimestamp: assembled.providerTimestamp, tradingDate: assembled.tradingDate };
    const settleProfile = chainProfileOf(capability);
    const stillCurrent = !disposed && epochOf(settleProfile) === fenceSnapshot[settleProfile];
    if (q.probe && routed.ok) breaker.resumeProfile(profileFor(q.probe));   // 探测成功：解除该凭据档的 auth / quota 冻结
    if (stillCurrent) {
      // status / missing / freshness 随条目保存：命中时回放入缓存时的值，partial 报价不会在 TTL 内变成 ok；
      // freshness 也不能在命中时拿 mktFreshnessOf 重算——快讯 / 日历 / 日 K 的首次结果不是按那个公式来的（MC-SVC-53）
      cache.set(ck.bucket, ck.key, { data, timing, providerId: routed.providerId, status: assembled.status, missing: assembled.missing, freshness: assembled.freshness }, fetchedAt);
      cache.setLastGood(capability + "|" + ck.idKey, { data, timing, generation, providerId: routed.providerId });
      if (capability === "news.feed" && assembled.cursor != null) {
        newsPages.set(ck.queryHash, { providerId: routed.providerId, cursor: assembled.cursor, hasMore: !!assembled.data.hasMore, generation });
      }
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
    /* 未登记资产 → unsupported 零请求（fail-closed）。 */
    if (q.instrumentId && !mktInstrumentOf(q.instrumentId)) return errorResult("unsupported", "unknown instrument: " + q.instrumentId);
    if (q.instrumentIds) {
      for (const id of q.instrumentIds) {
        if (!mktInstrumentOf(id)) return errorResult("unsupported", "unknown instrument: " + id);
      }
    }

    let capability = q.capability;
    let sparkBuckets = null;
    if (q.capability === "chart.sparkline") {
      capability = "chart.intraday";                       // sparkline 不走路由：同源 intraday 降采样
      sparkBuckets = q.params.buckets != null ? q.params.buckets : 24;
    }

    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        const hv = hit.value;
        return mktMakeResult(sparkView(sparkBuckets, hv.data), {
          source: { providerId: hv.providerId || null, fallbackFrom: [] },
          timing: hv.timing,                        // fetchedAt 保留原始抓取时间
          quality: {
            status: hv.status || "ok",              // 回放入缓存时的状态：partial 报价命中后仍是 partial
            freshness: hv.freshness != null ? hv.freshness : mktFreshnessOf(hv.timing.providerTimestamp, hv.timing.fetchedAt),
            missingFields: hv.missing,
          },
          error: null,
          generation,
        });
      }
    }

    const profile = chainProfileOf(capability, q);
    const fkey = [epochOf(profile), profile, capability, ck.idKey, JSON.stringify(q.params || {}), q.qualityRequirement || ""].join("|");
    return flights.merge(fkey, () => runPipeline(q, capability, ck, sparkBuckets, {
      bypassTtl: !!opts.bypassTtl,
      scenario: opts.scenario,
      visibility: opts.visibility || "visible",
      signal: opts.signal || null,
      deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      priority: opts.priority === 1 ? 1 : 0,
    }));
  }

  /* ---------- 手动刷新：绕过 L2 TTL，不绕过熔断/预算/并发 ---------- */

  async function refresh(scopeArg) {
    const scope = scopeArg == null ? {} : scopeArg;
    const tasks = [];
    if (scope === "chip") {
      tasks.push({ capability: "quote.latest", instrumentId: MKT_DEFAULT_CHIP_INSTRUMENT, params: {} });
    } else if (scope === "watchlist") {
      tasks.push({ capability: "quote.batch", instrumentIds: MKT_DEFAULT_WATCHLIST.slice(), params: {} });
    } else if (typeof scope === "object" && !Array.isArray(scope)) {
      const cap = scope.capability || (scope.instrumentIds ? "quote.batch" : "quote.latest");
      if (cap === "quote.batch") {
        tasks.push({ capability: cap, instrumentIds: scope.instrumentIds || MKT_DEFAULT_WATCHLIST.slice(), params: {} });
      } else if (scope.instrumentId) {
        tasks.push({ capability: cap, instrumentId: scope.instrumentId, params: cap === "chart.intraday" ? { range: scope.range || "1d" } : {} });
      }
    }
    const results = [];
    for (const t of tasks) {
      results.push(await query({ capability: t.capability, instrumentId: t.instrumentId, instrumentIds: t.instrumentIds, params: t.params, requestId: "refresh" }, { bypassTtl: true, scenario: "chip" }));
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
      for (const item of due) {
        if (disposed || !enabled) break;
        if (SVC_SCHEDULABLE.indexOf(item.capability) < 0) continue;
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
    },
  });

  function subscribe(demandArg) {
    if (disposed || !enabled) return null;
    const dm = demandArg == null ? {} : demandArg;
    const visibility = dm.visibility;
    if (visibility !== "visible" && visibility !== "background" && visibility !== "hidden") return null;
    if (!Array.isArray(dm.capabilities) || !dm.capabilities.length) return null;
    for (const c of dm.capabilities) {
      if (SVC_SCHEDULABLE.indexOf(c) < 0) return null;
    }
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
      capabilities: dm.capabilities.slice(),
      ids: ids.slice(),
      priority: dm.priority,
      expiresAt: dm.expiresAt == null ? null : dm.expiresAt,
    };
    demands.set(subscriberId, demand);
    scheduler.setDemands(demands);
    return {
      subscriberId,
      generation,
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
    });
    rebuildRegistry(prevRoutes, prevEnabled);
    /* 受影响的凭据档才 fence：逐源比对 enabled 变化。 */
    const changedProfiles = new Set();
    for (const rec of admissionTable) {
      if (!rec) continue;
      const before = prevEnabled[rec.id] === true;
      const afterv = enabledSet[rec.id] === true;
      if (before !== afterv && rec.admission === "APPROVED") changedProfiles.add(profileFor(rec.id));
    }
    generation++;
    for (const p of changedProfiles) {
      epochs.set(p, (epochs.get(p) || 0) + 1);
      breaker.resumeProfile(p);
    }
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
   * 登记表是 routes 与「准入 × 启用」的唯一载体，所以路由顺序或任一源的启用状态变了都重建。
   * 生产链上引擎不注入 registry（10-engine.cjs 的 ensureServices 交 config + admission），重建走的就是这里；
   * 注入了 registry 的夹具不重建——那是调用方自己的替身。 */
  function rebuildRegistry(prevRoutes, prevEnabled) {
    if (d.registry) return;
    if (routeOverride === prevRoutes) {
      let sameEnabled = true;
      for (const rec of admissionTable) {
        if (rec && (prevEnabled[rec.id] === true) !== (enabledSet[rec.id] === true)) { sameEnabled = false; break; }
      }
      if (sameEnabled) return;
    }
    registry = mktBuildRegistry({ config: { providers: currentProvidersConfig(), routes: routeOverride || {} }, admission: admissionTable });
  }

  function setCredential(profileId, value) {
    if (disposed) return;
    const p = String(profileId == null ? "" : profileId);
    credentials.set(p, value == null ? null : String(value));
    bumpEpoch(p);                    // 只 fence 该凭据档；不重置本地预算
    breaker.resumeProfile(p);        // auth 冻结与 quota 暂停随凭据变更解除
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
    newsPages.clear();
  }

  /* 清空 L2 缓存与 last-good（诊断页「清空缓存」）：同步、幂等；不动本地日预算、
   * 不动熔断状态、不发任何请求。 */
  function clearCache() {
    cache.clear();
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
        circuit: { state: worst, openUntil, halfOpenProbe },
        budget: { used: u.used, limit, day: u.day },
        usage: { day: u.day, counts: u.counts },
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
      },
      latency: { p50Ms: lat.p50Ms, p95Ms: lat.p95Ms },
      updatedAt: t,
    };
  }

  /* 测试与诊断只读辅助（非冻结接口）。 */
  function __internals() {
    return { cache, flights, breaker, budget, gates, metrics, scheduler, demands, newsPages, epochs, credentials, enabledSet,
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
