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
  const mktCrypto = require("node:crypto");
  // admission 没传才用受审登记表；传了但不是非空数组 → 一个都不登记（与 mktBuildRegistry 同口径，MC-SVC-54）
  const admissionTable = d.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(d.admission) ? d.admission : []);
  const transportRef = d.transport || null;

  /* ---------- ADR D27（V3.1 E06；2026-12-07 修订）：逐源同意记录第三道门（登记装配的单一执行点） ----------
   * cfg.market_provider_consents 存在（键在）即进入三道门：有记录时 admission 必须等于该源**当前**登记状态
   * 才登记（准入状态变化后旧记录不再联网，fail-closed）；**记录缺失**的 APPROVED 源放行——2026-12-07
   * 维护者决定「已准入的数据源默认开启」，默认启用不经显式开关、没有记录，不能再当未同意挡掉；
   * 显式开关仍照旧写记录。BLOCKED 源缺记录照旧挡（本就被第一道门拦）。
   * cfg 不带 consents 键 → 旧行为（登记 × 启用两道门，旧调用方/测试兼容；生产链 applyConfig 必带）。
   * 登记表归服务所有：两处装配点都传过滤后的准入表。 */
  let consentMap = null;             // null = 调用方没带 consents 键（两道门）；对象 = 三道门生效
  function consentsInto(cfg) {
    if (cfg == null || mktIsOwn(cfg, "market_provider_consents") === undefined) { consentMap = null; return; }
    const c = mktIsOwn(cfg, "market_provider_consents");
    consentMap = c && typeof c === "object" && !Array.isArray(c) ? c : Object.create(null);
  }
  function consentAllows(rec) {
    if (consentMap === null) return true;                       // 两道门（兼容）
    const recCfg = mktIsOwn(consentMap, rec.id);
    if (!recCfg || typeof recCfg !== "object") return rec.admission === "APPROVED";   // 缺记录：已准入源默认开启放行；BLOCKED 照挡
    return recCfg.admission === rec.admission;                  // 有记录：必须与当前登记状态一致（含「曾经 enabled 后被改判」的恢复路径）
  }
  function consentedAdmissionTable() {
    if (consentMap === null) return admissionTable;
    const out = [];
    for (const rec of admissionTable) {
      if (rec && consentAllows(rec)) out.push(rec);
    }
    return out;
  }
  let lastConsentSig = null;         // 各源「记录匹配当前登记状态」的指纹：applyConfig 只改 consent 也触发重建
  function consentSignature() {
    if (consentMap === null) return "-";
    const parts = [];
    for (const rec of admissionTable) parts.push(rec && rec.id ? (consentAllows(rec) ? "1" : "0") : ".");
    return parts.join("");
  }

  let disposed = false;
  let enabled = false;
  let generation = 1;
  const startedAt = now();
  const epochs = new Map();          // credentialProfile → epoch（凭据档代际）
  const sourceEpochs = new Map();    // providerId → epoch（源配置代际：单源禁用 bump，ADR D24）
  const credentials = new Map();     // profile → token string|null
  const enabledSet = Object.create(null);   // providerId → true
  let refreshBaseSeconds = 30;
  let routeOverride = null;
  const initialConfig = d.config == null ? {} : d.config;
  consentsInto(initialConfig);   // 先吸收同意记录：登记表装配就要过第三道门（ADR D27）
  lastConsentSig = consentSignature();
  /* needsCredential 源（金十）的凭据门：登记装配时没有可用凭据就不登记（2026-12-07 用户自备 Token 模式）；
   * setCredential 变更凭据档后按指纹变化重建登记表（见 rebuildRegistry / setCredential）。 */
  function credentialPresent(profile) {
    const v = credentials.has(profile) ? credentials.get(profile) : null;
    return typeof v === "string" && v.length > 0;
  }
  function credentialSignature() {
    const parts = [];
    for (const rec of admissionTable) parts.push(rec && rec.needsCredential === true ? (credentialPresent(rec.id) ? "1" : "0") : ".");
    return parts.join("");
  }
  let lastCredSig = credentialSignature();
  let registry = d.registry || mktBuildRegistry({ config: initialConfig, admission: consentedAdmissionTable(), credentialGet: credentialPresent });
  configProvidersInto(initialConfig);

  const cache = mktCreateCache({ now });
  const flights = mktCreateFlights();
  const breaker = mktCreateBreaker({ now, jitter });
  const budget = mktCreateBudget({ now, budgetStore: d.budgetStore });
  const gates = mktCreateGates({ now });
  const metrics = mktCreateMetrics({ now });
  const demands = new Map();         // subscriberId → demand
  // 快讯续页句柄注册表（D17，2026-12-06）：句柄 → {providerId, queryHash, generation, expiresAt, 上游真实游标}。
  // ≤128 条 LRU、单条 TTL 30 分钟（取用时惰性检查）、clearCache/dispose 同步清空；上游 token 只存在这里，不出引擎。
  const newsHandles = new Map();
  let subSeq = 0;
  let probeNotBefore = 0;           // 诊断探测冷却到期时刻（service.probe）

  const SVC_PROBE_CAPABILITIES = ["quote.latest", "chart.intraday", "calendar.economic", "news.feed", "news.search"];
  const SVC_PROBE_COOLDOWN_MS = 60 * 1000;
  const SVC_NEWS_HANDLE_MAX = 128;
  const SVC_NEWS_HANDLE_TTL_MS = 30 * 60 * 1000;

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
    /* ADR D24：逐候选 epoch fence——每个候选发起前记录「实际源 + 实际凭据档」快照，
     * 结算前校验。凭据档代际管换凭据；源配置代际管单源禁用（互不牵连其它源）。 */
    fenceCapture: fenceTokenCapture,
    fenceValid: fenceTokenValid,
    tagInflight(providerId, ctrl) {
      let set = inflightByProvider.get(providerId);
      if (!set) { set = new Set(); inflightByProvider.set(providerId, set); }
      set.add(ctrl);
    },
    untagInflight(providerId, ctrl) {
      const set = inflightByProvider.get(providerId);
      if (set) { set.delete(ctrl); if (!set.size) inflightByProvider.delete(providerId); }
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
  /* ADR D24：逐候选 epoch fence 快照与校验（facade 作用域；router env 与结算路径共用）。
   * credEpoch 管换凭据（setCredential bump），srcEpoch 管单源禁用（applyConfig bump）。 */
  function fenceTokenCapture(providerId, profile) {
    return {
      providerId,
      profile,
      credEpoch: disposed ? -1 : epochOf(profile),
      srcEpoch: disposed ? -1 : (sourceEpochs.get(providerId) || 0),
    };
  }
  function fenceTokenValid(token) {
    if (disposed || !token) return false;
    return token.credEpoch === epochOf(token.profile) && token.srcEpoch === (sourceEpochs.get(token.providerId) || 0);
  }
  function bumpEpoch(profile) {
    epochs.set(profile, (epochs.get(profile) || 0) + 1);
    generation++;
    for (const dm of demands.values()) dm.generation = generation;
  }

  function configProvidersInto(cfg) {
    const providers = cfg && cfg.providers && typeof cfg.providers === "object" ? cfg.providers : {};
    consentsInto(cfg);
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
      /* ADR D23：键含 range|points——points=60 的请求不得命中 points=480 的缓存（三源都按
       * points 切片，键漏 points 会把 480 点序列当 60 点结果返回且出口无裁剪）。
       * sparkline（改写为 chart.intraday、params 只有 range+buckets）与缺省分时同键共享。 */
      const range = q.params && q.params.range ? q.params.range : "1d";
      const points = q.params && q.params.points != null ? q.params.points : "";
      return { bucket: "intraday", key: q.instrumentId + "|" + range + "|" + points, idKey: q.instrumentId + "|" + range + "|" + points };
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

  /* quote.batch 逐项信封组装（ADR D20/D23）：输出按输入首次出现顺序；每项独立
   * source/timing/quality/error——freshness 按该项自己的 providerTimestamp 判定，批次信封只
   * 汇总最差状态用于整级展示，消费方要逐项读。未知 id 只该项 unsupported（合法 id 不受影响）。 */
  function assembleBatchItems(q, routed, fetchedAt, unknownIds) {
    const byId = new Map();
    for (const e of routed.items || []) byId.set(e.instrumentId, e);
    const out = [];
    const missing = [];
    const warnings = [];
    const freshnessRank = { live: 3, delayed: 2, stale: 1, unknown: 0 };
    let worstRank = 99;
    let worstFr = "unknown";
    let latest = null;
    for (const id of q.instrumentIds || []) {
      const e = unknownIds.indexOf(id) >= 0 ? null : byId.get(id);
      if (e && e.item) {
        const a = assembleQuote({ instrumentId: id }, e.item, fetchedAt);
        const itemWarnings = a.warnings.slice();
        out.push({
          instrumentId: id,
          quote: a.quote,
          error: null,
          source: { providerId: e.providerId, fallbackFrom: e.fallback || [] },
          timing: { fetchedAt, providerTimestamp: a.providerTimestamp, tradingDate: a.tradingDate },
          quality: { status: a.status, freshness: a.freshness, marketStatus: "unknown", missingFields: a.missing, warnings: itemWarnings },
        });
        for (const m of a.missing) missing.push(id + "." + m);
        for (const w of itemWarnings) if (warnings.indexOf(w) < 0) warnings.push(w);
        const rank = freshnessRank[a.freshness] != null ? freshnessRank[a.freshness] : 0;
        if (rank < worstRank) { worstRank = rank; worstFr = a.freshness; }
        if (a.providerTimestamp != null && (latest == null || a.providerTimestamp > latest)) latest = a.providerTimestamp;
      } else {
        /* 失败项 / 未登记 id：只该项 unavailable / unsupported，不影响其它合法 id。 */
        const err = e && e.err ? e.err : mktErr(unknownIds.indexOf(id) >= 0 ? "unsupported" : "unavailable", unknownIds.indexOf(id) >= 0 ? "unknown instrument: " + id : "no data");
        out.push({
          instrumentId: id,
          quote: null,
          error: { code: err.code, message: err.message, retryAt: err.retryAt },
          source: { providerId: (e && e.providerId) || null, fallbackFrom: (e && e.fallback) || routed.fallbackFrom || [] },
          timing: { fetchedAt, providerTimestamp: null, tradingDate: null },
          quality: { status: "unavailable", freshness: "unknown", marketStatus: "unknown", missingFields: [], warnings: [] },
        });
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
      freshness: worstRank === 99 ? "unknown" : worstFr,   // 批次汇总 = 逐项最差（ADR D23）
      tradingDate: null,
    };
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
    /* quote.batch 不走这里：逐项信封由 assembleBatchItems 组装（ADR D20/D23）。 */
    if (capability === "chart.intraday") {
      const ins = mktInstrumentOf(q.instrumentId);
      const warnings = [];
      if (ins && ins.unitUnverified) warnings.push("unit-unverified");
      for (const w of payload.warnings || []) if (warnings.indexOf(w) < 0) warnings.push(w);
      const range = q.params && q.params.range ? q.params.range : "1d";
      const pt = payload.providerTimestamp;
      /* P1-01（2026-12-06）：IntradayPoint 的 price 必须是有限数、volume 为 null 或有限数——
       * 非有限 price 的点在引擎出口组装处丢弃（时间升序由校验层保证，丢弃不打乱次序）；
       * 全无合法点的序列已在 validatePayload 按 invalid_data 拒掉，不交付空壳序列冒充成功。 */
      const points = [];
      for (const p of payload.points) {
        if (!p || !Number.isFinite(p.price)) continue;
        points.push({ timestamp: p.timestamp, price: p.price, volume: p.volume == null ? null : (Number.isFinite(p.volume) ? p.volume : null) });
      }
      return {
        data: { instrumentId: q.instrumentId, range, points },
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
      let finitePrice = false;
      for (const p of pts) {
        if (!p || p.timestamp == null || p.timestamp <= last) throw mktErr("invalid_data", "points not ascending", { detail: "time-order" });
        if (p.price != null && Number.isFinite(p.price)) finitePrice = true;   // P1-01：全无有限价点的序列按 invalid_data 失败
        last = p.timestamp;
      }
      if (!finitePrice) throw mktErr("invalid_data", "provider returned no finite-price points", { detail: "invalid-point" });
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

  /* 铸造续页句柄（D17）：≤64 字符、字符集 [0-9A-Za-z._:-]，randomBytes 派生、碰撞重摇；
   * 绑定 {providerId, queryHash, generation, expiresAt, 上游真实游标}，超限按 LRU 挤最老。 */
  function newsHandleMint(providerId, queryHash, upstream) {
    let h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    while (newsHandles.has(h)) h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    newsHandles.set(h, { providerId, queryHash, generation, expiresAt: now() + SVC_NEWS_HANDLE_TTL_MS, upstream: String(upstream) });
    while (newsHandles.size > SVC_NEWS_HANDLE_MAX) newsHandles.delete(newsHandles.keys().next().value);
    return h;
  }
  /* 取用句柄：惰性 TTL、代际更替（含凭据/配置 fence）都判失效；命中即 LRU touch。 */
  function newsHandleResolve(handle) {
    if (typeof handle !== "string" || handle === "") return null;
    const entry = newsHandles.get(handle);
    if (!entry) return null;
    if (now() > entry.expiresAt || entry.generation !== generation) {
      newsHandles.delete(handle);
      return null;
    }
    newsHandles.delete(handle);
    newsHandles.set(handle, entry);
    return entry;
  }

  async function runPipeline(q, capability, ck, sparkBuckets, ctx) {
    /* 快讯续页（D17）：params.cursor 是我们铸造的句柄——有效则换入上游真实游标（只在这里换，不外泄），
     * 并把绑定 provider 交给路由器；陌生/过期/被淘汰/换代的句柄不报错，按首屏重来并在结果里标 reset:true。
     * 路由层对无绑定的 cursor 一律剥掉（跨源不续页）。 */
    let upstreamParams = q.params;
    let newsBoundProvider = null;
    let newsReset = false;
    if (capability === "news.feed" && upstreamParams && typeof upstreamParams.cursor === "string" && upstreamParams.cursor !== "") {
      const entry = newsHandleResolve(upstreamParams.cursor);
      if (entry) {
        newsBoundProvider = entry.providerId;
        upstreamParams = Object.assign({}, upstreamParams, { cursor: entry.upstream });
      } else {
        newsReset = true;
      }
    }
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
      /* ADR D20：未登记 id 只该项 unsupported，不整批拒绝——路由只拿目录内的子集，
       * unknownIds 留给组装阶段逐项标注。 */
      const unknownIds = capability === "quote.batch"
        ? (q.instrumentIds || []).filter((id) => !mktInstrumentOf(id))
        : [];
      const routableIds = capability === "quote.batch"
        ? (q.instrumentIds || []).filter((id) => mktInstrumentOf(id))
        : q.instrumentIds;
      const routed = capability === "quote.batch" && unknownIds.length && !routableIds.length
        ? { ok: true, batch: true, items: [], fallbackFrom: [] }   // 整批都是未登记 id：全部按 unsupported 交付
        : await router.run({
        capability,
        instrumentId: q.instrumentId,
        instrument: q.instrumentId ? mktInstrumentOf(q.instrumentId) : null,
        instrumentIds: routableIds,
        params: upstreamParams,
        priority: ctx.priority,
        signal: ctrl ? ctrl.signal : ctx.signal,
        deadlineAt: ctx.deadlineAt,
        qualityRequirement: q.qualityRequirement,
        cursorBinding: newsBoundProvider ? { providerId: newsBoundProvider } : null,
        probe: q.probe ? { providerId: q.probe } : null,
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
      /* ADR D24 结算面：事件也属状态写——最后一个失败候选的代际已失效（routed.stale）时，
       * 该失败只归旧调用方，不发系统事件；当前代的失败照常发。 */
      if (lastCode === "quota" && routed.stale !== true) emitSystem("quota", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      if (lastCode === "auth" && routed.stale !== true) emitSystem("auth", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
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
    const assembled = capability === "quote.batch" && routed.batch
      ? assembleBatchItems(q, routed, fetchedAt, unknownIds)
      : assemblePayload(q, capability, routed.payload, fetchedAt);
    const data = assembled.data;   // sparkline 也存完整的点，降采样只在出口（sparkView）
    if (capability === "news.feed") {
      /* D17：句柄进 data（NewsPage.cursor）；回退到别的源、或句柄本就无效（回首屏）→ reset:true。
       * hasMore:false（含裁页）→ cursor:null、不铸造句柄（MC-SVC-48 行为保持）。
       * 交付面恒带句柄（D24 结算面）：hasMore 且上游有游标就铸——句柄是交付给调用方的续页能力，
       * 不是缓存/last-good 状态写；旧代成功只免缓存/last-good/事件，不免交付——hasMore:true 而
       * 无句柄的 stale 页让调用方拿到无法续页的数据（实测 data.cursor === undefined）。 */
      if (newsReset || (newsBoundProvider != null && routed.providerId !== newsBoundProvider)) data.reset = true;
      if (!data.hasMore || assembled.cursor == null) data.cursor = null;
      else data.cursor = newsHandleMint(routed.providerId, ck.queryHash, assembled.cursor);   // 缓存副本携带同一句柄
    }
    const timing = { fetchedAt, providerTimestamp: assembled.providerTimestamp, tradingDate: assembled.tradingDate };
    /* ADR D24：结算前逐一校验候选快照——旧代成功照常交付调用方，但不写缓存/last-good、
     * 不发事件。批量任一成功项的候选代际失效 → 整批判旧代（不做「失效项降级进缓存副本」——
     * stillCurrent=false 时副本不会被读，是死分支）。 */
    let stillCurrent = !disposed;
    if (capability === "quote.batch" && routed.batch) {
      if (routed.items.some((e) => e.item && !fenceTokenValid(e.fenceToken))) stillCurrent = false;
    } else if (!fenceTokenValid(routed.fenceToken)) {
      stillCurrent = false;
    }
    /* 探测成功：解除该凭据档的 auth / quota 冻结——只认当前代的成功（旧代探测成功不解冻新代）。 */
    if (q.probe && routed.ok && fenceTokenValid(routed.fenceToken)) breaker.resumeProfile(profileFor(q.probe));
    if (stillCurrent) {
      // status / missing / freshness 随条目保存：命中时回放入缓存时的值，partial 报价不会在 TTL 内变成 ok；
      // freshness 也不能在命中时拿 mktFreshnessOf 重算——快讯 / 日历 / 日 K 的首次结果不是按那个公式来的（MC-SVC-53）
      cache.set(ck.bucket, ck.key, { data, timing, providerId: routed.providerId, status: assembled.status, missing: assembled.missing, freshness: assembled.freshness }, fetchedAt);
      cache.setLastGood(capability + "|" + ck.idKey, { data, timing, generation, providerId: routed.providerId });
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
    /* 未登记资产 → unsupported 零请求（fail-closed）。quote.batch 例外（ADR D20）：未知 id
     * 只该项 unsupported，不影响其它合法 id；整批 schema 非法已在参数校验整批拒绝。 */
    if (q.instrumentId && !mktInstrumentOf(q.instrumentId) && q.capability !== "quote.batch") {
      return errorResult("unsupported", "unknown instrument: " + q.instrumentId);
    }

    let capability = q.capability;
    let sparkBuckets = null;
    if (q.capability === "chart.sparkline") {
      capability = "chart.intraday";                       // sparkline 不走路由：同源 intraday 降采样
      sparkBuckets = q.params.buckets != null ? q.params.buckets : 24;
    }

    /* quote.batch 的缓存/合并交付按「本请求」的输入序回映射（Round-2 复审 N1，契约分册 §1：
     * 结果按输入首次出现顺序——存储序只属于首请求者，键稳定靠排序副本，出口逐请求重排）。 */
    const orderBatchToRequest = (data) => {
      if (capability !== "quote.batch" || !Array.isArray(data) || !Array.isArray(q.instrumentIds) || data.length === 0) return data;
      const byId = new Map();
      for (const e of data) if (e && e.instrumentId != null) byId.set(e.instrumentId, e);
      const out = [];
      for (const id of q.instrumentIds) { const e = byId.get(id); if (e) out.push(e); }
      return out.length === data.length ? out : data;   // 形状不符（防御）原样交付
    };
    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        const hv = hit.value;
        const storedFreshness = hv.freshness != null ? hv.freshness : mktFreshnessOf(hv.timing.providerTimestamp, hv.timing.fetchedAt);
        /* ADR D23：fresh 查询只接受 freshness=live 且未过 live 阈值的命中——delayed/stale/unknown
         * 的缓存视同未命中（走候选链取新，全不满足回 stale/unavailable 语义不变），
         * 不得把过期/延迟缓存标成 fresh 交付。不带 fresh 的查询行为不变。 */
        const freshOk = q.qualityRequirement !== "fresh" ||
          (storedFreshness === "live" && mktFreshnessOf(hv.timing.providerTimestamp, now()) === "live");
        if (freshOk) {
          metrics.counters.cacheHits++;
          const hitData = capability === "quote.batch" ? orderBatchToRequest(hv.data) : sparkView(sparkBuckets, hv.data);
          return mktMakeResult(hitData, {
            source: { providerId: hv.providerId || null, fallbackFrom: [] },
            timing: hv.timing,                        // fetchedAt 保留原始抓取时间
            quality: {
              status: hv.status || "ok",              // 回放入缓存时的状态：partial 报价命中后仍是 partial
              freshness: storedFreshness,
              missingFields: hv.missing,
            },
            error: null,
            generation,
          });
        }
      }
    }

    const profile = chainProfileOf(capability, q);
    /* 合并键用排序后的 ids 副本：规一化去重保序后，同集合不同输入序的批量仍合并（键稳定性，
     * 与 cacheKeyOf 的排序副本同口径；缓存键排序见 cacheKeyOf quote.batch 分支）。 */
    const flightParams = capability === "quote.batch"
      ? Object.assign({}, q.params, { instrumentIds: (q.instrumentIds || []).slice().sort() })
      : q.params;
    const fkey = [epochOf(profile), profile, capability, ck.idKey, JSON.stringify(flightParams), q.qualityRequirement || ""].join("|");
    return flights.merge(fkey, () => runPipeline(q, capability, ck, sparkBuckets, {
      bypassTtl: !!opts.bypassTtl,
      scenario: opts.scenario,
      visibility: opts.visibility || "visible",
      signal: opts.signal || null,
      deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      priority: opts.priority === 1 ? 1 : 0,
    })).then((r) => {
      if (r && capability === "quote.batch") return { ...r, data: orderBatchToRequest(r.data) };
      return r;
    });
  }

  /* ---------- 手动刷新：绕过 L2 TTL，不绕过熔断/预算/并发 ----------
   * D19（2026-12-06）：收完整 spec {scope:"chip"|"watchlist"|"quote", instrumentId?, range?}。
   * watchlist 的 items 由 lifecycle 转发时以 instrumentIds 携带（服务层不读配置文件）：空 → 零任务、返回 []；
   * quote 必须带 instrumentId（缺 → invalid_data，零请求），同一资产刷 quote.latest + chart.intraday
   * （range 透传、缺省 1d）；chip 刷引擎指定的芯片品种（缺省默认芯片）。
   * instrumentIds 一律入 params——查询顶层会被参数白名单拒绝（自选手动刷新恒 invalid_data 的真因）。 */
  async function refresh(specArg) {
    const spec = specArg != null && typeof specArg === "object" && !Array.isArray(specArg) ? specArg : {};
    const scope = typeof spec.scope === "string" ? spec.scope : "";
    const tasks = [];
    if (scope === "chip") {
      const id = typeof spec.instrumentId === "string" && spec.instrumentId ? spec.instrumentId : MKT_DEFAULT_CHIP_INSTRUMENT;
      tasks.push({ capability: "quote.latest", instrumentId: id, params: {} });
    } else if (scope === "watchlist") {
      const ids = [];
      const raw = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of raw) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      if (!ids.length) return [];
      tasks.push({ capability: "quote.batch", params: { instrumentIds: ids } });
    } else if (scope === "quote") {
      if (typeof spec.instrumentId !== "string" || !spec.instrumentId) {
        return [errorResult("invalid_data", "quote refresh needs instrumentId")];
      }
      const range = typeof spec.range === "string" && spec.range ? spec.range : "1d";
      tasks.push({ capability: "quote.latest", instrumentId: spec.instrumentId, params: {} });
      tasks.push({ capability: "chart.intraday", instrumentId: spec.instrumentId, params: { range } });
    } else {
      return [errorResult("invalid_data", "unknown refresh scope")];
    }
    const results = [];
    for (const t of tasks) {
      results.push(await query({ capability: t.capability, instrumentId: t.instrumentId, params: t.params, requestId: "refresh" }, { bypassTtl: true, scenario: "chip" }));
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
      /* ADR D28：quote.batch 组装 params.instrumentIds（数组），不是逐 id 的单资产查询——
       * 只发单 instrumentId 会让路由器按「batch 无 ids」整批 unavailable 并被误判停滞降频。
       * 同一需求的批量项在同一拍合并为一次查询；单资产能力保持原样（不伪造 batch）。 */
      const batchBySubscriber = new Map();
      for (const item of due) {
        if (disposed || !enabled) break;
        if (SVC_SCHEDULABLE.indexOf(item.capability) < 0) continue;
        if (item.capability === "quote.batch") {
          let entry = batchBySubscriber.get(item.demand.subscriberId);
          if (!entry) { entry = { item, ids: [] }; batchBySubscriber.set(item.demand.subscriberId, entry); }
          if (item.instrumentId != null && entry.ids.indexOf(item.instrumentId) < 0) entry.ids.push(item.instrumentId);
          continue;
        }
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
      for (const entry of batchBySubscriber.values()) {
        const item = entry.item;
        const ids = entry.ids.length ? entry.ids : (Array.isArray(item.demand.ids) ? item.demand.ids.slice() : []);
        if (!ids.length) continue;
        const q = { capability: "quote.batch", params: { instrumentIds: ids }, requestId: "sched" };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0 })
          .then((r) => {
            /* ADR D23 停滞按项判定：按 r.data 逐项的 timing.providerTimestamp 回填——批次级
             * 「最新值」会让同批停滞项被前进项重置（missed 永不累积，退避失效）；失败项自身
             * providerTimestamp 为 null 照常记停滞；整批失败（无 data）才逐 id 记 null。 */
            if (r && Array.isArray(r.data)) {
              for (const row of r.data) {
                if (row && row.instrumentId != null) {
                  scheduler.noteResult("quote.batch", row.instrumentId, row.timing && row.timing.providerTimestamp != null ? row.timing.providerTimestamp : null);
                }
              }
              return;
            }
            const ts = r && r.timing ? r.timing.providerTimestamp : null;
            for (const id of ids) scheduler.noteResult("quote.batch", id, ts);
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
    /* ADR D28：SVC_SCHEDULABLE 之外的能力（如本地 instrument.search）过滤后接受，不再整体
     * 拒绝——挂载层实发七能力 demand 会被整体拒掉，视图需求从未成功；过滤后为空才 null。 */
    const schedulable = [];
    const filtered = [];
    for (const c of dm.capabilities) {
      if (SVC_SCHEDULABLE.indexOf(c) >= 0) schedulable.push(c);
      else filtered.push(c);
    }
    if (!schedulable.length) return null;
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
      capabilities: schedulable,
      ids: ids.slice(),
      priority: dm.priority,
      expiresAt: dm.expiresAt == null ? null : dm.expiresAt,
    };
    demands.set(subscriberId, demand);
    scheduler.setDemands(demands);
    return {
      subscriberId,
      generation,
      filtered,                                  // 回执注明被过滤的能力（ADR D28）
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
  /* 按源登记的在途候选（ADR D24）：applyConfig 禁用单源时只中止该源的在途并放行其排队 waiter，
   * 其它源不受影响（全量 disable()/dispose() 仍经 abortAllInflight 中止全部）。 */
  const inflightByProvider = new Map();
  function abortProviderInflight(providerId) {
    const set = inflightByProvider.get(providerId);
    if (set) {
      for (const c of Array.from(set)) {
        try { c.abort(); } catch (e) { /* 已毁 */ }
      }
    }
    gates.cancelProvider(providerId);
  }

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
      market_provider_consents: cfg.market_provider_consents,   // ADR D27：同意记录随配置走（键缺失 = 两道门）
    });
    rebuildRegistry(prevRoutes, prevEnabled);
    /* ADR D24：单源禁用 → 该源配置代际 bump + 中止该源在途与排队（其它源不动）；
     * 不再按凭据档整体 fence（混档链下 bump "anon" 会误伤同档其它源）。
     * auth/quota 冻结的解除仍按凭据档（resumeProfile，引擎分册 §2.4）。 */
    const changedProfiles = new Set();
    for (const rec of admissionTable) {
      if (!rec) continue;
      const before = prevEnabled[rec.id] === true;
      const afterv = enabledSet[rec.id] === true;
      if (before !== afterv && rec.admission === "APPROVED") {
        changedProfiles.add(profileFor(rec.id));
        if (before && !afterv) {
          sourceEpochs.set(rec.id, (sourceEpochs.get(rec.id) || 0) + 1);
          abortProviderInflight(rec.id);
        }
      }
    }
    generation++;
    for (const p of changedProfiles) breaker.resumeProfile(p);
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
   * 登记表是 routes 与「准入 × 启用（× 凭据）」的唯一载体，所以路由顺序、任一源的启用状态或
   * needsCredential 源的凭据在场与否变了都重建。生产链上引擎不注入 registry（10-engine.cjs 的
   * ensureServices 交 config + admission），重建走的就是这里；注入了 registry 的夹具不重建——那是调用方自己的替身。 */
  function rebuildRegistry(prevRoutes, prevEnabled) {
    if (d.registry) return;
    const sig = consentSignature();
    const consentChanged = sig !== lastConsentSig;   // consent 门结果变了：登记表必须重建（ADR D27）
    lastConsentSig = sig;
    const credSig = credentialSignature();
    const credChanged = credSig !== lastCredSig;     // needsCredential 源的凭据在场与否变了：同样必须重建
    lastCredSig = credSig;
    if (!consentChanged && !credChanged && routeOverride === prevRoutes) {
      let sameEnabled = true;
      for (const rec of admissionTable) {
        if (rec && (prevEnabled[rec.id] === true) !== (enabledSet[rec.id] === true)) { sameEnabled = false; break; }
      }
      if (sameEnabled) return;
    }
    registry = mktBuildRegistry({ config: { providers: currentProvidersConfig(), routes: routeOverride || {} }, admission: consentedAdmissionTable(), credentialGet: credentialPresent });
  }

  function setCredential(profileId, value) {
    if (disposed) return;
    const p = String(profileId == null ? "" : profileId);
    credentials.set(p, value == null ? null : String(value));
    bumpEpoch(p);                    // 只 fence 该凭据档；不重置本地预算
    breaker.resumeProfile(p);        // auth 冻结与 quota 暂停随凭据变更解除
    /* needsCredential 源（金十）凭据在场与否可能翻转：触发登记表重建（启用中的金十没 Token 不在册，
     * 设好 Token 立即入册；清掉 Token 反向出册）。没变化的重建会被 rebuildRegistry 的指纹判等挡掉。 */
    try { rebuildRegistry(routeOverride, Object.assign({}, enabledSet)); } catch { /* 重建失败保旧表 */ }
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
    newsHandles.clear();
  }

  /* 清空 L2 缓存与 last-good（诊断页「清空缓存」）：同步、幂等；不动本地日预算、
   * 不动熔断状态、不发任何请求。快讯句柄注册表一并清空（D17：句柄失效 → 消费端回首屏）。 */
  function clearCache() {
    cache.clear();
    newsHandles.clear();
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
        consentOk: true,   // 登记即过三道门（ADR D27）；被 consent 拦下的源在下方补条目
        circuit: { state: worst, openUntil, halfOpenProbe },
        budget: { used: u.used, limit, day: u.day },
        usage: { day: u.day, counts: u.counts },
      });
    }
    /* ADR D27 + D32：APPROVED ∧ enabled 但未登记的源——登记表里没有，health 补一条脱敏条目。
     * gateReason 区分拦它的那道门：needsCredential 源缺凭据（金十未设 Token）→ "credential"（用户该做的是
     * 填 Token，重新开关无效）；consent 记录不符 → "consent"（重新开启一次即恢复）。 */
    const registeredIds = Object.create(null);
    for (const p of registry.providers) registeredIds[p.id] = true;
    for (const rec of admissionTable) {
      if (!rec || rec.admission !== "APPROVED" || registeredIds[rec.id]) continue;
      if (enabledSet[rec.id] !== true) continue;
      const u = budget.usageOf(rec.id);
      providers.push({
        id: rec.id,
        admission: rec.admission,
        enabled: true,
        consentOk: false,
        gateReason: rec.needsCredential === true && !credentialPresent(rec.id) ? "credential" : "consent",
        circuit: { state: "closed", openUntil: null, halfOpenProbe: false },
        budget: { used: u.used, limit: null, day: u.day },
        usage: { day: u.day, counts: {} },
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
        providerExecutions: metrics.counters.providerExecutions,   // ADR D22：execute 次数，只进诊断
        httpAttempts: metrics.counters.httpAttempts,               // 真实出网 HTTP 次数（预算同口径）
        queueFull: metrics.counters.queueFull,                     // 队列硬上限拒绝次数
      },
      latency: { p50Ms: lat.p50Ms, p95Ms: lat.p95Ms },
      updatedAt: t,
    };
  }

  /* 测试与诊断只读辅助（非冻结接口）。 */
  function __internals() {
    return { cache, flights, breaker, budget, gates, metrics, scheduler, demands, newsHandles, epochs, credentials, enabledSet,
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
