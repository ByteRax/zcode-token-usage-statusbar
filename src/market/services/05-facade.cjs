/* services/05-facade.cjs —— 服务门面 mktCreateService(deps)（总纲 §4.1 冻结签名）。
 * deps 全部可注入：now / transport / lookupImpl / registry / budgetStore / jitter / log /
 * onEvent（另有 admission/config：登记表归服务所有，按这两项装配，routes 或启用状态变了就重建；
 * 注入了 registry 的夹具不重建）。硬规则：
 * - disable()/dispose() 返回时不留定时器、socket、句柄、在途请求；
 * - 旧 generation 的迟到结果既不写缓存也不发事件；
 * - 凭据撤销只重置对应凭据档的代际，不重置本地预算；
 * - refresh() 绕过 L2 TTL，不绕过熔断/预算/并发。
 * V4.0（2026-12-09）增量规则：
 * - 按页按周期刷新：refresh scope = chip / watchlist / quote / calendar / news / macro；quote 带 period 时只请求
 *   当前周期（日/周/月 K 不发隐藏的分时请求，R08）；周/月 K 由日线在引擎内聚合（mktAggregateOhlc）；
 * - 排程分片：quote.batch 一律按 32 项分片（R09），高频标的与预警规则标的走芯片级间隔；
 * - 日历动态 TTL：缓存写入时按事件临近程度定 TTL（R11）；日历是多源合并（零网络的内置央行日程 + 在册源）；
 * - 逐资产交易状态：每条报价按其交易所挂经验证交易时钟（R12），时钟不认识的交易所 → unknown；
 * - 本地能力零请求：trading.clock（可选上游假日交叉核对）、instrument.search（online=true 才逐源扇出）。 */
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
  /* 凭据指纹：需凭据源（在场与否决定在不在册）与可选凭据源（coingecko / fred：能力面随凭据变化，
     如 FRED 的日历通道）都计入——这两类源的凭据一变登记表就要重建。 */
  function credentialSignature() {
    const parts = [];
    for (const rec of admissionTable) {
      const tracked = rec && (rec.needsCredential === true || mktIsOwn(MKT_CREDENTIAL_OPTIONAL, rec.id) === true);
      parts.push(tracked ? (credentialPresent(rec.id) ? "1" : "0") : ".");
    }
    return parts.join("");
  }
  let lastCredSig = credentialSignature();
  /* V4 自定义资产（用户经在线检索添加）：构造即登记——owner 失而复得会新建服务实例，登记表必须从配置重建。
     全进程一张表（单 owner）；本实例登记过的，dispose 时清空，避免测试夹具之间串台。 */
  let customOwned = false;
  if (initialConfig && Array.isArray(initialConfig.market_instruments_custom)) {
    mktRegisterCustomInstruments(initialConfig.market_instruments_custom);
    customOwned = true;
  }
  let registry = d.registry || mktBuildRegistry({ config: initialConfig, admission: consentedAdmissionTable(), credentialGet: credentialPresent, instruments: mktAllInstruments() });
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

  const SVC_PROBE_CAPABILITIES = ["quote.latest", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed", "news.search", "macro.series", "fundamental.snapshot"];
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

  /* ---------- LeekFund 服务（M2 装配 funds/disclosure；A7 装配 sectors）----------
   * funds 的 env.query 是「原始批量查询」：直接走主管线 runPipeline（路由器/预算/熔断/并发闸/代际 fence
   * 一个不绕），**绕过 facade.query 的 fund.nav.latest 委托分支**——否则 navLatest 内部的缺项合并会
   * 递归回委托分支。交付面仍是挂载冻结的批次形状 {navs,failures}（fundsNavLatestResult 聚合）。
   * env.queryOne 同管线但 params 原样透传（A7：fund.nav.history 的 instrumentId/from/to 走参数面）。
   * disclosure 的 deps.run＝router.run：入参裁决（date 必填/枚举/钳制）与行归一在服务里，闸全在路由器。
   * sectors 的 env.query 同款原始管线（A7：sector.list/sector.members 全局查询，taxonomy 写死 SINA）。 */
  const svcPipelineOpts = () => ({
    bypassTtl: false, scenario: "chip", visibility: "visible", signal: null,
    deadlineAt: now() + MKT_LIMITS.queryTotalMs, priority: 0,
  });
  const fundsSvc = mktCreateFunds({
    now,
    cache,
    generation: () => generation,
    query: (capability, request) => {
      const ids = request && Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
      const rawQ = { capability, instrumentId: null, instrumentIds: ids, params: { instrumentIds: ids },
        requestId: "fundbatch", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
    queryOne: (capability, request) => {
      const params = request && request.params ? request.params : {};
      const rawQ = { capability, instrumentId: null, instrumentIds: null, params,
        requestId: "fundhistory", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
  });
  const disclosureSvc = mktCreateDisclosureService({
    run: (req) => router.run(Object.assign({
      priority: 0, signal: null, deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      qualityRequirement: null, cursorBinding: null, probe: null,
    }, req)),
  });
  const sectorsSvc = mktCreateSectorsService({
    now,
    cache,
    generation: () => generation,
    query: (capability, request) => {
      const params = request && request.params ? request.params : {};
      const rawQ = { capability, instrumentId: null, instrumentIds: null, params,
        requestId: "sectors", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
  });
  /* 加固轮（LF-065/070，2026-12-16）：市场广度/热点主题（emdatah5 波）——env.query 同 sectors 原始管线
   * （路由器/预算/熔断一个不绕）；breadth 单次查询、hotTheme 全量行一次取回由服务切片。 */
  const breadthSvc = mktCreateBreadth({
    now,
    generation: () => generation,
    query: (capability, request) => {
      const params = request && request.params ? request.params : {};
      const rawQ = { capability, instrumentId: null, instrumentIds: null, params,
        requestId: "breadth", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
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
      capability !== "trading.clock" && capability !== "calendar.trading" &&
      /* LeekFund（M2 装配）：批量/全局查询免顶层 instrumentId——fund.search（关键词全局）、
       * fund.nav.latest（instrumentIds 批量）、disclosure.list（子列表全局）；fund.profile 的
       * instrumentId 在 params（单资产形态），顶层带不带都放行（带时 query 的目录门照常裁决）。
       * A7 装配：sector.list（板块全局列表）、sector.members / fund.nav.history（instrumentId
       * 在 params 的单资产形态，同 fund.profile 口径——板块/基金不在内置目录，目录门不裁决它们）。 */
      capability !== "fund.search" && capability !== "fund.nav.latest" &&
      capability !== "fund.profile" && capability !== "disclosure.list" &&
      capability !== "sector.list" && capability !== "sector.members" &&
      capability !== "fund.nav.history" &&
      /* 加固轮（emdatah5 波）：market.breadth / market.hotTheme 是全局快照查询（无 instrumentId）。 */
      capability !== "market.breadth" && capability !== "market.hotTheme" &&
      !q.instrumentId) {
      return { ok: false, reason: "missing:instrumentId" };
    }
    if (capability === "calendar.economic" && (pv.normalized.fromMs != null || pv.normalized.toMs != null)) {
      const lo = pv.normalized.fromMs;
      const hi = pv.normalized.toMs;
      if (lo == null || hi == null || hi <= lo || hi - lo > MKT_LIMITS.calendarWindowMaxMs ||
          lo > now() + 400 * 24 * 3600e3) {
        return { ok: false, reason: "range:calendarWindow" };
      }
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
      /* V4：键含 interval 与 adjust——周线请求不得命中日线缓存（聚合只在出口按请求做）。 */
      const interval = q.params && q.params.interval ? q.params.interval : "1d";
      const adjust = q.params && q.params.adjust ? q.params.adjust : "none";
      return { bucket: "ohlc", key: q.instrumentId + "|" + limit + "|" + interval + "|" + adjust, idKey: q.instrumentId + "|ohlc|" + limit + "|" + interval + "|" + adjust };   // 独立桶：不挤占分时
    }
    if (capability === "macro.series") {
      const limit = q.params && q.params.limit != null ? q.params.limit : 120;
      return { bucket: "macro", key: q.instrumentId + "|" + limit, idKey: q.instrumentId + "|macro|" + limit };
    }
    if (capability === "fundamental.snapshot") {
      return { bucket: "fundamental", key: q.instrumentId, idKey: q.instrumentId + "|fundamental" };
    }
    /* LeekFund（M2 装配）：参数白名单归一后的 params 键序固定（mktValidateQueryParams 按 spec 键序
     * 出口），直接序列化做键；批量净值的键带排序副本（与 quote.batch 同口径）。fund.nav.latest 的
     * 批次缓存只作在途合并的落点——读路径走 services/07-funds 的逐项键（fundnav|<id>）。 */
    if (capability === "fund.nav.latest") {
      const ids = (q.instrumentIds || []).slice().sort();
      return { bucket: "fundamental", key: "fundnavbatch|" + ids.join(","), idKey: "fundnavbatch|" + ids.join(",") };
    }
    if (capability === "fund.search") {
      return { bucket: "fundamental", key: "fundsearch|" + JSON.stringify(q.params || {}), idKey: "fundsearch|" + JSON.stringify(q.params || {}) };
    }
    if (capability === "fund.profile") {
      return { bucket: "fundamental", key: q.instrumentId + "|profile", idKey: q.instrumentId + "|profile" };
    }
    if (capability === "disclosure.list") {
      return { bucket: "fundamental", key: "dc|" + JSON.stringify(q.params || {}), idKey: "dc|" + JSON.stringify(q.params || {}) };
    }
    /* LeekFund（A7 装配）：板块列表/成分与基金历史净值。板块走 quote 桶（开市轮换数据，从严 TTL）；
     * members 键带 offset/limit（不同页不互命中）；history 键＝fundhistory|<id>|<from>|<to>，
     * 与 services/07-funds 的 L2 键同形（双层缓存：管线 TTL 短、服务层 6h）。 */
    if (capability === "sector.list") {
      const k = "sectorlist|" + JSON.stringify(q.params || {});
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "sector.members") {
      const p = q.params || {};
      const k = (p.instrumentId != null ? String(p.instrumentId) : "") + "|members|" +
        (p.offset != null ? p.offset : 0) + "|" + (p.limit != null ? p.limit : "");
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "fund.nav.history") {
      const p = q.params || {};
      const k = "fundhistory|" + String(p.instrumentId || "") + "|" + String(p.from || "") + "|" + String(p.to || "");
      return { bucket: "fundamental", key: k, idKey: k };
    }
    /* 加固轮（emdatah5 波）：广度/热点主题是 A 股轮换族快照——走 quote 桶（从严 TTL，同 sector.list）。
     * 广度键带 market；热点主题键带 limit（服务层对全量行切片，不同 limit 不互命中；管线层共享全量行）。 */
    if (capability === "market.breadth") {
      const k = "breadth|" + (q.params && q.params.market ? q.params.market : "CN");
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "market.hotTheme") {
      const k = "hottheme|" + (q.params && q.params.limit != null ? q.params.limit : "");
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "calendar.trading") {
      const ex = q.params && q.params.exchange ? String(q.params.exchange) : "";
      return { bucket: "calendar", key: "trading|" + ex, idKey: "cal:trading|" + ex };
    }
    if (capability === "calendar.economic") {
      const range = q.params && q.params.range ? q.params.range : "today";
      const kw = q.params && q.params.keyword ? q.params.keyword : "";
      /* minImportance 与 keyword 都是装配时的本地过滤，过滤后的结果才进缓存：键里必须带它，
       * 否则先查「重要性≥3」的把过滤后的子集缓存 6 小时，之后不带过滤的查询命中同一个键。 */
      const imp = q.params && q.params.minImportance != null ? q.params.minImportance : "";
      /* V4：显式时间窗进键——不同窗口的合并结果不得互相命中。 */
      const win = q.params && q.params.fromMs != null ? "|" + q.params.fromMs + "-" + q.params.toMs : "";
      return { bucket: "calendar", key: range + "|" + kw + "|" + imp + win, idKey: "cal:" + range + "|" + kw + "|" + imp + win };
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
    else if (capability === "calendar.economic") ttl = MKT_TTL.calendarMs;   // 上限；真实 TTL 在写入时按事件临近动态定（R11）
    else if (capability === "news.feed") ttl = MKT_TTL.newsMs;
    else if (capability === "news.search") ttl = MKT_TTL.newsSearchMs;
    else if (capability === "macro.series") ttl = 6 * 3600 * 1000;            // 宏观序列按日/月/季发布
    else if (capability === "fundamental.snapshot") ttl = 6 * 3600 * 1000;    // 基本面按季度更新
    else if (capability === "calendar.trading") ttl = 6 * 3600 * 1000;
    /* LeekFund（LK-11）：正式净值按披露日粒度 6h；档案页与检索面。披露列表按子列表 1h。
     * A7：历史净值同披露日粒度 6h（观察日序列一天一条）；板块列表/成分开市数据从严（watchlist 2min，
     * 准入条件「开市 TTL，不持久化原文」，轮换族闭市由 scheduler 冻结）。 */
    else if (capability === "fund.nav.latest") ttl = MKT_TTL.fundNavMs;
    else if (capability === "fund.profile") ttl = MKT_TTL.fundNavMs;
    else if (capability === "fund.search") ttl = MKT_TTL.watchlistMs;
    else if (capability === "fund.nav.history") ttl = MKT_TTL.fundNavMs;
    else if (capability === "sector.list" || capability === "sector.members") ttl = MKT_TTL.watchlistMs;
    /* 加固轮（emdatah5 波）：广度 60s（开市数据）、热点主题 300s（慢变快照）。 */
    else if (capability === "market.breadth") ttl = MKT_TTL.breadthMs;
    else if (capability === "market.hotTheme") ttl = MKT_TTL.hotThemeMs;
    else if (capability === "disclosure.list") ttl = MKT_TTL.disclosureMs;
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

  /* 经验证交易时钟（V4 R12）：每条报价按自己所属交易所取 marketStatus / marketSession。
   * 同一交易所 30 秒内复用快照（逐项重算 Intl 格式化在大批量下是纯浪费）；时钟不认识的交易所 → unknown/未验证。
   * 两维独立：报价 freshness（数据多新）与 marketStatus（交易所开没开）互不推导。 */
  const clockMemo = new Map();
  function marketStateOf(ins, at) {
    const ex = ins && typeof ins.exchange === "string" && ins.exchange ? ins.exchange : null;
    if (!ex) return { status: "unknown", session: null, verified: false, note: null };
    const slot = Math.floor((at == null ? now() : at) / 30000);
    const k = ex + "|" + slot;
    let snap = clockMemo.get(k);
    if (!snap) {
      if (clockMemo.size > 96) clockMemo.clear();
      snap = mktGetTradingClock(ex, at == null ? now() : at);
      clockMemo.set(k, snap);
    }
    const st = snap && typeof snap.status === "string" ? snap.status : "unknown";
    return {
      status: st === "pre" ? "pre-market" : st === "post" ? "post-market" : (st === "open" || st === "break" || st === "closed" ? st : "unknown"),
      session: snap && snap.sessionLabel != null ? String(snap.sessionLabel) : null,
      verified: !!(snap && snap.verified === true),
      note: snap && snap.calendarNote != null ? String(snap.calendarNote) : null,
    };
  }

  function assembleQuote(q, providerQuote, fetchedAt) {
    const ins = mktInstrumentOf(q.instrumentId);
    const warnings = [];
    if (ins && ins.unitUnverified) warnings.push("unit-unverified");
    const ms = marketStateOf(ins, fetchedAt);
    if (ms.note && warnings.indexOf(ms.note) < 0) warnings.push(ms.note);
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
      marketStatus: ms.status,
      marketSession: ms.session,
      marketVerified: ms.verified,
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
          quality: {
            status: a.status, freshness: a.freshness,
            marketStatus: a.marketStatus, marketSession: a.marketSession, marketVerified: a.marketVerified,   // 逐项、按该项自己的交易所（R02/R12）
            missingFields: a.missing, warnings: itemWarnings,
          },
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
          quality: Object.assign(
            { status: "unavailable", freshness: "unknown", missingFields: [], warnings: [] },
            (() => { const m = marketStateOf(mktInstrumentOf(id), fetchedAt); return { marketStatus: m.status, marketSession: m.session, marketVerified: m.verified }; })(),
          ),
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
        marketStatus: a.marketStatus,
        marketSession: a.marketSession,
        marketVerified: a.marketVerified,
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
      for (const w of payload.warnings || []) if (qualityWarnings.indexOf(String(w)) < 0) qualityWarnings.push(String(w));
      const interval = q.params && q.params.interval === "1w" || q.params && q.params.interval === "1M" ? q.params.interval : "1d";
      const adjustment = payload.bars.length && payload.bars[0].adjustment ? String(payload.bars[0].adjustment) : "none";
      let bars = payload.bars;
      let aggregated = false;
      /* 上游已按目标周期给的（适配器把 interval 标在根上，如 tickflow 原生周/月线）直接采信，不再二次聚合；
         barCount / partial 上游没给就留 null（不知道就说不知道）。 */
      const nativePeriod = interval !== "1d" && bars.length > 0 && bars.every((b) => b && b.interval === interval);
      if (nativePeriod) {
        bars = bars.map((b) => ({
          timestamp: b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
          adjustment: b.adjustment || adjustment, interval, session: b.session || "regular", barCount: null, partial: null,
        }));
      } else if (interval !== "1d") {
        /* 周线按 ISO 周、月线按自然月，由日线聚合（core/05 mktAggregateOhlc）；末根带 partial（周期未走完）。 */
        bars = mktAggregateOhlc(payload.bars, interval, { nowMs: fetchedAt }).map((r) => ({
          timestamp: r.timestamp, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume,
          adjustment: r.adjustment || adjustment, interval, session: "regular", barCount: r.barCount, partial: r.partial,
        }));
        aggregated = true;
        if (aggregated && qualityWarnings.indexOf("aggregated-from-daily") < 0) qualityWarnings.push("aggregated-from-daily");
      }
      void aggregated;
      const last = bars[bars.length - 1];
      return {
        data: { instrumentId: q.instrumentId, interval, adjustment, bars },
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
      /* V4：显式时间窗 [fromMs, toMs) 优先于 range（校验层已保证两者同给、to > from、窗口 ≤ 上限）。 */
      const lo = q.params && q.params.fromMs != null ? q.params.fromMs : range === "tomorrow" ? dayStart + 86400e3 : dayStart;
      const hi = q.params && q.params.toMs != null ? q.params.toMs
        : range === "week" ? dayStart + 7 * 86400e3 : range === "tomorrow" ? dayStart + 2 * 86400e3 : dayStart + 86400e3;
      /* 同 id 多行（同一源重复给，或多个源共用一套稳定 id）按信息量取行，不按先到先得：否则路由靠前、
         只给日程的源会把别家带实际值／修订标记的那一行挡掉（预期/实际/修订不混写）。重要性/关键词过滤
         仍逐行生效——留下的行必须自己过筛。 */
      const bestEv = Object.create(null);
      for (const raw of payload.events || []) {
        const e = svcCalendarEvent(raw);
        if (!e || e.scheduledAt < lo || e.scheduledAt >= hi) continue;   // 没有 id/时间的行丢弃
        if (minImp != null && (e.importance == null || e.importance < minImp)) continue;
        if (kw && (e.title || "").toLowerCase().indexOf(kw) < 0 && (e.titleEn || "").toLowerCase().indexOf(kw) < 0) continue;
        const prev = bestEv[e.id];
        if (!prev || svcCalendarBetter(e, prev) > 0) bestEv[e.id] = e;
      }
      const events = Object.keys(bestEv).map((k) => bestEv[k]);
      events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
    /* LeekFund（M2 装配）：批量净值的原始批量查询（services/07-funds 的 env.query）走这里——
     * 载荷 {navs,failures} 原样透传（挂载冻结形状），上游无机器可读披露时刻 → providerTimestamp 恒 null、
     * freshness unknown（不拿取数时刻冒充披露时间）。 */
    if (capability === "fund.nav.latest") {
      const navs = Array.isArray(payload.navs) ? payload.navs : [];
      const failures = Array.isArray(payload.failures) ? payload.failures : [];
      return {
        data: { navs, failures },
        status: navs.length ? "ok" : "partial",
        missing: failures.map((f) => (f && f.instrumentId != null ? String(f.instrumentId) : "")),
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: null,
        freshness: "unknown",
        tradingDate: null,
      };
    }
    /* fund.profile / fund.search：单资产档案与检索页，载荷透传（形状由适配器与 validatePayload 冻结）。 */
    if (capability === "fund.profile" || capability === "fund.search") {
      const pt = payload.providerTimestamp != null ? payload.providerTimestamp : null;
      const qualityWarnings = [];
      for (const w of payload.warnings || []) if (qualityWarnings.indexOf(String(w)) < 0) qualityWarnings.push(String(w));
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, qualityWarnings),
        tradingDate: null,
      };
    }
    /* A7：sector.list / sector.members / fund.nav.history——载荷透传（服务层与挂载投影消费）。
     * 快照/披露类载荷无机器可读上游时刻：沿披露先例「fetch 成功视为 live」，providerTimestamp=取数时刻。 */
    if (capability === "sector.list" || capability === "sector.members" || capability === "fund.nav.history") {
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: fetchedAt,
        freshness: "live",
        tradingDate: null,
      };
    }
    /* 加固轮（emdatah5 波）：market.breadth——观察时刻 = 上游 time（北京墙钟转 epoch），freshness 按它算
     * （收盘后如实 delayed，不拿取数时刻冒充）；载荷即契约 §3 breadthMarket 块形状（provider 冻结投影）。
     * market.hotTheme——端点无机器可读时刻（asOf:null）：沿披露先例「fetch 成功视为 live」。 */
    if (capability === "market.breadth") {
      const warnings = [];
      for (const w of payload.warnings || []) if (warnings.indexOf(String(w)) < 0) warnings.push(String(w));
      const pt = Number.isFinite(payload.asOf) ? payload.asOf : null;
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: warnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, warnings),
        tradingDate: null,
      };
    }
    if (capability === "market.hotTheme") {
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: fetchedAt,
        freshness: "live",
        tradingDate: null,
      };
    }
    /* V4 透传能力：宏观序列 / 基本面快照 / 上游交易日历——数据形状由各适配器定义并经 validatePayload 校验，
       这里只统一信封：warnings 逐条转字符串进质量警告，freshness 按上游时间算。 */
    if (capability === "macro.series" || capability === "fundamental.snapshot" || capability === "calendar.trading") {
      const qualityWarnings = [];
      for (const w of payload.warnings || []) if (qualityWarnings.indexOf(String(w)) < 0) qualityWarnings.push(String(w));
      const pt = payload.providerTimestamp != null ? payload.providerTimestamp : null;
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, qualityWarnings),
        tradingDate: null,
      };
    }
    return null;
  }

  /* 日历事件归一（多源合并用）：只保留契约字段；没有字符串 id 或有限时间的行丢弃（不猜时间、不编 id）。 */
  function svcCalendarEvent(raw) {
    const o = raw == null || typeof raw !== "object" ? null : raw;
    if (!o || typeof o.id !== "string" || o.id === "" || o.id.length > 160) return null;
    const ts = mktNum(o.scheduledAt);
    if (ts == null) return null;
    const keep = (k) => (o[k] == null ? null : o[k]);
    const status = o.status == null ? null : String(o.status);
    return {
      id: o.id,
      sourceId: keep("sourceId") == null ? null : String(o.sourceId),
      scheduledAt: Math.floor(ts),
      timezone: keep("timezone") == null ? null : String(o.timezone),
      allDay: o.allDay === true ? true : null,
      timeVerified: o.timeVerified === true ? true : (o.timeVerified === false ? false : null),
      country: keep("country") == null ? null : String(o.country),
      currency: keep("currency") == null ? null : String(o.currency),
      title: keep("title") == null ? null : String(o.title),
      titleEn: keep("titleEn") == null ? null : String(o.titleEn),
      importance: mktNum(o.importance),
      actual: keep("actual") == null ? null : String(o.actual),
      forecast: keep("forecast") == null ? null : String(o.forecast),
      previous: keep("previous") == null ? null : String(o.previous),
      unit: keep("unit") == null ? null : String(o.unit),
      status: ["scheduled", "awaiting", "released", "revised"].indexOf(status) >= 0 ? status : null,
      affect: o.affect === "bullish" || o.affect === "bearish" ? o.affect : null,
      updatedAt: keep("updatedAt") == null ? null : String(o.updatedAt),
      scopeNote: keep("scopeNote") == null ? null : String(o.scopeNote),
      tentative: o.tentative === true ? true : null,
    };
  }

  /* 同 id 取行的比较尺：状态 已修订＞已公布＞等待数据＞待公布（认不出的状态最低）→ 实际/预期/前值齐不齐 →
     updatedAt 新旧（认不出的当未知，低于任何认得出的时间）→ 全同返回 0（调用方留先到的那行，结果稳定）。
     正数 = a 好，负数 = b 好。 */
  const SVC_CAL_STATUS_RANK = { revised: 4, released: 3, awaiting: 2, scheduled: 1 };
  function svcCalendarUpdatedMs(text) {
    if (typeof text !== "string" || text === "") return NaN;
    const ms = /^\d{12,}$/.test(text) ? Number(text) : Date.parse(text);
    return Number.isFinite(ms) ? ms : NaN;
  }
  function svcCalendarBetter(a, b) {
    const ra = [SVC_CAL_STATUS_RANK[a.status] || 0, a.actual != null ? 1 : 0, a.forecast != null ? 1 : 0, a.previous != null ? 1 : 0];
    const rb = [SVC_CAL_STATUS_RANK[b.status] || 0, b.actual != null ? 1 : 0, b.forecast != null ? 1 : 0, b.previous != null ? 1 : 0];
    for (let i = 0; i < ra.length; i++) {
      if (ra[i] !== rb[i]) return ra[i] > rb[i] ? 1 : -1;
    }
    const ua = svcCalendarUpdatedMs(a.updatedAt);
    const ub = svcCalendarUpdatedMs(b.updatedAt);
    if (Number.isNaN(ua) || Number.isNaN(ub)) return Number.isNaN(ua) ? (Number.isNaN(ub) ? 0 : -1) : 1;
    return ua === ub ? 0 : (ua > ub ? 1 : -1);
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
      /* 宏观序列是观测值不是价格（利差可为 0 或负）：只要求有限数；价格资产仍要求严格为正。 */
      const observation = !!(request && request.instrument && request.instrument.kind === "macro");
      for (const b of bars) {
        if (!b || b.timestamp == null || b.timestamp <= last) throw mktErr("invalid_data", "bars not ascending", { detail: "time-order" });
        const finite = Number.isFinite(b.open) && Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close);
        if (observation ? !finite : !(finite && b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)) {
          throw mktErr("invalid_data", "bar prices invalid", { detail: "invalid-ohlc" });
        }
        last = b.timestamp;
      }
    } else if (capability === "calendar.economic") {
      if (!Array.isArray(payload.events)) throw mktErr("invalid_data", "provider returned no events array");
    } else if (capability === "news.feed" || capability === "news.search") {
      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    } else if (capability === "macro.series") {
      if (!Array.isArray(payload.observations) || !payload.observations.length) throw mktErr("invalid_data", "provider returned no observations");
    } else if (capability === "fundamental.snapshot") {
      if (!payload.metrics || typeof payload.metrics !== "object" || Array.isArray(payload.metrics)) throw mktErr("invalid_data", "provider returned no metrics");
    } else if (capability === "calendar.trading") {
      if (!payload.status || typeof payload.status !== "object" || Array.isArray(payload.status)) throw mktErr("invalid_data", "provider returned no market status");
    } else if (capability === "fund.nav.latest") {
      /* 批量净值载荷 = {navs, failures}：失败清单与成功行并存（单只失败不连坐）；两数组缺一即 invalid_data。 */
      if (!Array.isArray(payload.navs) || !Array.isArray(payload.failures)) throw mktErr("invalid_data", "provider returned no navs");
    } else if (capability === "fund.profile") {
      if (!payload.profile || typeof payload.profile !== "object" || Array.isArray(payload.profile)) throw mktErr("invalid_data", "provider returned no profile");
    } else if (capability === "fund.search") {
      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    } else if (capability === "sector.list") {
      /* A7：板块列表/成分/历史净值——列表 items、成分 rows（空成分在 provider 侧按 unknown-node
       * unavailable，这里只查形状）、历史 rows（窗口内零行在 provider 侧 empty-range unavailable）。 */
      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    } else if (capability === "sector.members") {
      if (!Array.isArray(payload.rows)) throw mktErr("invalid_data", "provider returned no rows array");
    } else if (capability === "fund.nav.history") {
      if (!Array.isArray(payload.rows)) throw mktErr("invalid_data", "provider returned no rows array");
    } else if (capability === "market.breadth") {
      /* 加固轮：广度快照的交付底线 = up/down（有限数）与观察时刻 asOf——缺一即 invalid_data
       * （provider 侧已 parse，这里再守一道）；flat/limitUp/limitDown/amountTotal 冻结 null 不校验。 */
      if (!Number.isFinite(payload.up) || !Number.isFinite(payload.down)) throw mktErr("invalid_data", "provider returned no breadth counts");
      if (!Number.isFinite(payload.asOf)) throw mktErr("invalid_data", "provider returned no breadth time");
    } else if (capability === "market.hotTheme") {
      if (!Array.isArray(payload.rows)) throw mktErr("invalid_data", "provider returned no hot theme rows");
    }
  }

  /* 日历多源合并（V4）：对在册且声明 calendar.economic 的每个源各跑一次（熔断/预算/并发闸照常），
   * 合并全部成功源的事件（逐条归一、按 id 去重在装配层做）；全失败才按链尾语义走 last-good。
   * 代际凭证取 anon 档快照（内置日程零网络、免 key 源同档）；凭据源成功时以同样凭证记当前代。 */
  async function calendarMerge(req) {
    const list = (registry.routes && registry.routes["calendar.economic"]) ? registry.routes["calendar.economic"] : [];
    const runs = await router.runProviders(list, req);
    const events = [];
    const sources = [];
    const tokens = [];
    let lastErr = null;
    let cancelled = false;
    for (const r of runs) {
      if (r.fenceToken) tokens.push(r.fenceToken);
      if (r.cancelled) { cancelled = true; continue; }
      if (r.ok) {
        try { validatePayload("calendar.economic", r.payload, req); }
        catch (e) { lastErr = e; continue; }
        sources.push(r.providerId);
        for (const e of r.payload.events || []) events.push(e);
      } else if (r.error) lastErr = r.error;
    }
    if (cancelled && !sources.length) return { ok: false, cancelled: true, fallbackFrom: list.slice(), error: mktErr("cancelled") };
    if (!sources.length) return { ok: false, fallbackFrom: list.slice(), error: lastErr || mktErr("unavailable", "no calendar source") };
    /* 代际凭证是逐源的（合并结果 = 多源并集）：任一源在途期间凭据/配置换代，整个合并结果按旧代处理（不进缓存）。 */
    return { ok: true, payload: { events, sources }, sources, providerId: sources.length === 1 ? sources[0] : null, fallbackFrom: [], fenceTokens: tokens };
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
      const routerRequest = {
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
        /* V4 多源资讯：params.source 指定在册源（游标绑定的源优先——跨源不续页） */
        onlyProvider: newsBoundProvider || (upstreamParams && typeof upstreamParams.source === "string" && upstreamParams.source ? upstreamParams.source : null),
      };
      const routed = capability === "quote.batch" && unknownIds.length && !routableIds.length
        ? { ok: true, batch: true, items: [], fallbackFrom: [] }   // 整批都是未登记 id：全部按 unsupported 交付
        : capability === "calendar.economic" && !q.probe
          ? await calendarMerge(routerRequest)                     // V4：日历是多源合并，不是首源即停的回退链
          : await router.run(routerRequest);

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
        const failure = {
          code: routed.error ? routed.error.code : "unavailable",
          message: routed.error ? routed.error.message : "all candidates failed",
          retryAt: routed.error && routed.error.retryAt != null ? routed.error.retryAt : null,
        };
        return mktMakeResult(sparkView(sparkBuckets, restampLastGoodBatch(capability, lg.data, failure)), {
          source: { providerId: lg.providerId || null, fallbackFrom: routed.fallbackFrom || [] },
          timing: { fetchedAt: lg.timing.fetchedAt, providerTimestamp: lg.timing.providerTimestamp, tradingDate: lg.timing.tradingDate },
          quality: { status: "partial", freshness: "stale", warnings: ["last-good"] },
          error: failure,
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
    /* V4 日历动态 TTL（R11）：写入缓存的条目自带按事件临近算出的有效期（远期 6h → 临近 30s 地板），
       读取时以它为准（见 query 的命中判定），不再固定 6 小时。 */
    const entryTtl = capability === "calendar.economic"
      ? mktDynamicCalendarTtlMs(Array.isArray(data) ? data : [], fetchedAt, 30e3)
      : null;
    /* ADR D24：结算前逐一校验候选快照——旧代成功照常交付调用方，但不写缓存/last-good、
     * 不发事件。批量任一成功项的候选代际失效 → 整批判旧代（不做「失效项降级进缓存副本」——
     * stillCurrent=false 时副本不会被读，是死分支）。 */
    let stillCurrent = !disposed;
    if (capability === "quote.batch" && routed.batch) {
      if (routed.items.some((e) => e.item && !fenceTokenValid(e.fenceToken))) stillCurrent = false;
    } else {
      const tokens = Array.isArray(routed.fenceTokens) ? routed.fenceTokens : [routed.fenceToken];
      if (tokens.some((t) => !fenceTokenValid(t))) stillCurrent = false;
    }
    /* 探测成功：解除该凭据档的 auth / quota 冻结——只认当前代的成功（旧代探测成功不解冻新代）。 */
    if (q.probe && routed.ok && fenceTokenValid(routed.fenceToken)) breaker.resumeProfile(profileFor(q.probe));
    if (stillCurrent) {
      // status / missing / freshness 随条目保存：命中时回放入缓存时的值，partial 报价不会在 TTL 内变成 ok；
      // freshness 也不能在命中时拿 mktFreshnessOf 重算——快讯 / 日历 / 日 K 的首次结果不是按那个公式来的（MC-SVC-53）
      cache.set(ck.bucket, ck.key, { data, timing, providerId: routed.providerId, status: assembled.status, missing: assembled.missing, freshness: assembled.freshness, entryTtl }, fetchedAt);
      cache.setLastGood(capability + "|" + ck.idKey, { data, timing, generation, providerId: routed.providerId });
      /* 推送按资产逐个投递（S8 审查 A-F2）：需求过滤是「事件的某个资产 ∈ 需求的 ids」，事件必须带逐个 id。
         旧写法把整批拼成一个逗号串，多资产批量的推送对任何带 ids 的需求都匹配不上，一个都送不到。 */
      emitUpdate({ capability, instrumentIds: Array.isArray(q.instrumentIds) && q.instrumentIds.length ? q.instrumentIds.slice() : (q.instrumentId != null ? [q.instrumentId] : []), providerId: routed.providerId });
    }
    const out = mktMakeResult(sparkView(sparkBuckets, data), {
      source: { providerId: routed.providerId, fallbackFrom: routed.fallbackFrom || [] },
      timing,
      quality: { status: assembled.status, freshness: assembled.freshness, marketStatus: assembled.marketStatus, marketSession: assembled.marketSession, marketVerified: assembled.marketVerified, missingFields: assembled.missing, warnings: assembled.warnings.concat(assembled.qualityWarnings) },
      error: null,
      generation,
    });
    if (capability === "calendar.economic" && Array.isArray(routed.sources)) out.sources = routed.sources.slice();   // 合并了哪些源
    return out;
    } finally {
      if (ctrl) inflightCalls.delete(ctrl);
    }
  }

  /* 本地经验证交易时钟（V4 R12）：指定交易所 → 该所时钟 + 全球四地时钟 + 假日表覆盖范围；
   * 在册源若声明 calendar.trading（凭据门控，默认不在册），取其休市表与内置表交叉核对：
   * 一致 → verified 照旧；不一致 → 时钟按「两边休市日的并集」重算并标 verified:false + calendarNote=source-mismatch
   * （上游更可能知道临时休市；绝不把分歧悄悄抹平）；没比成 → crossCheck.checked=false，不把「没比」说成「一致」。 */
  async function localClock(q) {
    const t = now();
    const exRaw = q.params && q.params.exchange ? String(q.params.exchange).trim() : "";
    const out = { now: t, coverage: Object.assign({}, MKT_HOLIDAY_COVERAGE), global: mktGetGlobalClocks(t), clock: null, crossCheck: null };
    if (exRaw) {
      let snap = mktGetTradingClock(exRaw, t);
      out.clock = snap;
      const list = enabled && registry.routes && registry.routes["calendar.trading"] ? registry.routes["calendar.trading"] : [];
      if (snap.status !== "unknown" && list.length) {
        const ct = await query({ capability: "calendar.trading", params: { exchange: exRaw } }, { scenario: "chip", visibility: "background" });
        if (ct && ct.data && Array.isArray(ct.data.holidays)) {
          const dates = ct.data.holidays.map((h) => (h && typeof h.date === "string" ? h.date : null));
          const xc = mktCrossCheckTradingCalendar(exRaw, dates, t, t + 60 * 24 * 3600e3);
          out.crossCheck = Object.assign({ source: ct.source && ct.source.providerId ? ct.source.providerId : null }, xc);
          if (xc.checked && xc.mismatch && xc.sourceOnly.length) {
            const extra = {};
            for (const d of xc.sourceOnly) extra[d] = "upstream-calendar";
            snap = mktGetTradingClock(exRaw, t, { holidays: extra });
            snap.verified = false;
            snap.calendarNote = "source-mismatch";
            out.clock = snap;
          }
        } else {
          out.crossCheck = { checked: false, mismatch: false, reason: ct && ct.error ? ct.error.code : "no-data" };
        }
      }
    }
    return mktMakeResult(out, {
      source: { providerId: null, fallbackFrom: [] },
      timing: { fetchedAt: t, providerTimestamp: null, tradingDate: null },
      quality: { status: "ok", freshness: "unknown" },
      error: null,
      generation,
    });
  }

  /* finnhub 的 type 文案 → 目录 kind（其余类型不认，不猜）。 */
  function finnhubUsKindOf(type) {
    const t = String(type == null ? "" : type).toLowerCase();
    if (t === "common stock" || t === "reit" || t === "adr") return "equity";
    if (t === "etp" || t === "etf") return "etf";
    if (t === "index") return "index";
    return null;
  }
  const FINNHUB_US_MIC = ["XNYS", "XNAS", "XASE", "ARCX", "BATS", "XBOS", "XCHI", "XNGS", "XNMS"];

  /* 在线检索条目归一：各家结果统一成 { candidateId, symbol, name, exchange, instrumentType, currency, providerSymbol }。
   * candidateId 只在能按确定性规则拼出规范 ID 时给（拼不出留 null，界面不提供「加入自选」）：
   *  - coingecko：币种 id + USD 计价 → crypto:spot:<SYMBOL>USD（USD ≠ USDT）
   *  - tickflow / finnhub：代码 + 交易所地区 → <equity|etf|index>:<市场>:<代码> */
  function svcOnlineItem(providerId, o) {
    if (!o || typeof o !== "object") return null;
    const providerSymbol = o.providerSymbol != null ? String(o.providerSymbol) : (o.symbol != null ? String(o.symbol) : null);
    if (!providerSymbol) return null;
    let name = null;
    if (typeof o.name === "string") name = o.name;
    else if (o.name && typeof o.name === "object") name = o.name.zh != null ? String(o.name.zh) : (o.name.en != null ? String(o.name.en) : null);
    if (o.instrument_name != null && name == null) name = String(o.instrument_name);
    const itype = o.instrumentType != null ? String(o.instrumentType) : (o.kind != null ? String(o.kind) : null);
    let candidateId = null;
    if (providerId === "coingecko") {
      const sym = typeof o.symbol === "string" ? o.symbol.toUpperCase() : "";
      if (/^[A-Z0-9]{1,12}$/.test(sym)) candidateId = "crypto:spot:" + sym + "USD";
    } else if (providerId === "finnhub" && finnhubUsKindOf(o.type) && typeof o.symbol === "string" && /^[A-Z]{1,6}(\.[A-Z])?$/.test(o.symbol) &&
               (o.mic == null || FINNHUB_US_MIC.indexOf(String(o.mic)) >= 0)) {
      // finnhub 搜索结果不带交易所名、只带 MIC 与类型：只有类型落在股票/ETF/指数、MIC 是美国主板市场之一
      // （或没有 MIC 且代码是纯美股形态）才拼 <kind>:US:<代码>；其余（带 .L/.HK 后缀的境外代码）不拼。
      // MIC 集合按规格示例整理，凭据开通后须按实测校准。
      candidateId = finnhubUsKindOf(o.type) + ":US:" + o.symbol;
    } else if (providerId === "sina-boards" && itype === "sector" && typeof o.symbol === "string" &&
               /^[A-Za-z0-9._-]{1,32}$/.test(o.symbol)) {
      // A7：新浪行业板块候选 → sector:SINA:<nodeId>（provider 行 symbol＝node id）。
      // 注册门在 core/04（LK-04 sector symbol 位收紧），候选 ID 形态本身按 LK-02/LK-04 冻结。
      candidateId = "sector:SINA:" + o.symbol;
    } else if (providerId === "tiantian" && itype === "fund" && typeof o.symbol === "string" && /^[0-9]{6}$/.test(o.symbol)) {
      // A6b：天天基金检索候选 → fund:CN:<六位代码>（自定义资产身份；watch.add 与 FUND_ID_RE 同门）。
      candidateId = "fund:CN:" + o.symbol;
    } else if (itype && /^(equity|etf|index)$/.test(itype) && typeof o.exchange === "string" && /^[A-Za-z0-9]{1,12}$/.test(o.exchange) &&
               typeof o.symbol === "string" && /^[A-Za-z0-9._-]{1,24}$/.test(o.symbol)) {
      candidateId = itype + ":" + o.exchange + ":" + o.symbol;
    }
    return {
      candidateId,
      symbol: o.symbol != null ? String(o.symbol) : null,
      name,
      exchange: o.exchange != null ? String(o.exchange) : null,
      instrumentType: itype,
      currency: o.currency != null ? String(o.currency) : null,
      providerSymbol,
      providerId,
    };
  }

  async function searchInstruments(q, opts) {
    const limit = q.params.limit != null ? q.params.limit : 20;
    const page = mktSearchInstruments(q.params.keyword, q.params.market, limit, q.params.offset);
    const res = mktMakeResult(page.items, {
      source: { providerId: null, fallbackFrom: [] },
      timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
      quality: { status: "ok", freshness: "unknown" },
      error: null,
      generation,
    });
    res.page = { total: page.total, offset: page.offset, limit: page.limit };
    if (q.params.online !== true) return res;
    const kw = String(q.params.keyword == null ? "" : q.params.keyword).trim();
    if (!kw) { res.online = { status: "skipped", reason: "keyword-required", sources: [] }; return res; }
    if (!enabled) { res.online = { status: "unavailable", reason: "disabled", sources: [] }; return res; }
    const list = registry.routes && registry.routes["instrument.search"] ? registry.routes["instrument.search"] : [];
    if (!list.length) { res.online = { status: "unavailable", reason: "no-online-source", sources: [] }; return res; }
    const runs = await router.runProviders(list, {
      capability: "instrument.search",
      instrumentId: null,
      params: { keyword: kw, limit: Math.min(20, limit) },
      priority: opts.priority === 1 ? 1 : 0,
      signal: opts.signal || null,
      deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      qualityRequirement: null,
      cursorBinding: null,
      probe: null,
    });
    const sources = [];
    for (const r of runs) {
      if (!r.ok) { sources.push({ providerId: r.providerId, ok: false, error: r.error ? r.error.code : "unavailable", items: [] }); continue; }
      const rows = Array.isArray(r.payload && r.payload.results) ? r.payload.results : (Array.isArray(r.payload && r.payload.items) ? r.payload.items : []);
      const items = [];
      for (const row of rows) {
        const it = svcOnlineItem(r.providerId, row);
        if (it) items.push(it);
        if (items.length >= 20) break;
      }
      sources.push({ providerId: r.providerId, ok: true, items });
    }
    res.online = { status: "ok", query: kw, sources };
    return res;
  }

  /* ---------- LeekFund 两能力的组装面（M2 装配） ---------- */

  /* 基金批量净值：services/07-funds.navLatest 已按输入序给出逐项信封（逐项 L2＋缺项合并成一次原始
   * 批量查询），这里聚回挂载冻结的批次形状 data = {navs, failures}（fundNavBlocks 的消费形状）。
   * 单只失败不连坐：批次级 source/timing 取首个成功项，质量按成功数聚合（全失败才带 error）。 */
  async function fundsNavLatestResult(q, opts) {
    const ids = Array.isArray(q.instrumentIds) ? q.instrumentIds : [];
    const envelopes = await fundsSvc.navLatest(ids, { bypassCache: !!(opts && opts.bypassTtl) });
    const navs = [];
    const failures = [];
    let src = null;
    let timing = null;
    let lastErr = null;
    for (let i = 0; i < ids.length; i++) {
      const e = envelopes[i];
      const nav = e && e.error == null && e.data != null && e.data.instrumentId === ids[i] ? e.data : null;
      if (nav) {
        navs.push(nav);
        if (src == null) src = e.source || null;
        if (timing == null) timing = e.timing || null;
        continue;
      }
      const err = e && e.error ? e.error : null;
      if (err) lastErr = err;
      failures.push({ instrumentId: ids[i], code: err ? err.code : "unavailable", message: err ? err.message : "fund nav: no row" });
    }
    const status = ids.length && navs.length === ids.length ? "ok" : (navs.length ? "partial" : "unavailable");
    return mktMakeResult({ navs, failures }, {
      source: src || { providerId: null, fallbackFrom: [] },
      timing: timing || { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
      quality: {
        status,
        freshness: timing ? mktFreshnessOf(timing.providerTimestamp, timing.fetchedAt) : "unknown",
        missingFields: failures.map((f) => f.instrumentId),
        warnings: [],
      },
      error: navs.length ? null : (lastErr ? { code: lastErr.code, message: lastErr.message, retryAt: lastErr.retryAt }
        : { code: "unavailable", message: "fund nav: no rows", retryAt: null }),
      generation,
    });
  }

  /* 披露列表：services/09-disclosure 出 {list,date,rows,page,sources,coverage}；这里做 L2 缓存
   * （TTL=disclosureMs；手动刷新经 opts.bypassTtl 绕过）与信封组装。行是披露快照（无机器可读时刻）——
   * 沿日历/快讯先例「fetch 成功视为 live」，providerTimestamp=取数时刻。不做 last-good（失败整节如实报错，
   * 挂载 dataCenter 分节按块透传）。 */
  async function disclosureQuery(q, opts) {
    const ck = cacheKeyOf("disclosure.list", q);
    const ttl = ttlMsFor("disclosure.list", opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        return mktMakeResult(hit.value.data, {
          source: { providerId: hit.value.providerId || null, fallbackFrom: [] },
          timing: hit.value.timing,
          quality: { status: hit.value.status || "ok", freshness: hit.value.freshness || "unknown", missingFields: [], warnings: [] },
          error: null,
          generation,
        });
      }
    }
    const r = await disclosureSvc.list(q.params);
    if (!r || r.ok !== true) {
      const err = r && r.error ? r.error : null;
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: Array.isArray(r && r.fallbackFrom) ? r.fallbackFrom : [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: err ? { code: err.code, message: err.message, retryAt: err.retryAt } : { code: "unavailable", message: "disclosure failed", retryAt: null },
        generation,
      });
    }
    const fetchedAt = now();
    const data = { list: r.list, date: r.date, rows: r.rows, page: r.page, sources: r.sources, coverage: r.coverage };
    const providerId = Array.isArray(r.sources) && r.sources.length ? r.sources[0] : null;
    cache.set(ck.bucket, ck.key, { data, timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null }, providerId, status: "ok", missing: [], freshness: "live" }, fetchedAt);
    emitUpdate({ capability: "disclosure.list", instrumentIds: [], providerId });
    return mktMakeResult(data, {
      source: { providerId, fallbackFrom: [] },
      timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null },
      quality: { status: "ok", freshness: "live", missingFields: [], warnings: [] },
      error: null,
      generation,
    });
  }

  /* A7：板块列表/成分（services/08-sectors 出契约 §3 形状）；这里做 L2 缓存（TTL=watchlistMs；
   * 手动刷新经 opts.bypassTtl 绕过）与信封组装。快照语义沿披露先例「fetch 成功视为 live」。
   * 失败整节如实报错（code 不改写），挂载 sectors/sectorDetail 分节按块透传。 */
  async function sectorsQuery(q, opts, members) {
    const capability = members ? "sector.members" : "sector.list";
    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        return mktMakeResult(hit.value.data, {
          source: { providerId: hit.value.providerId || null, fallbackFrom: [] },
          timing: hit.value.timing,
          quality: { status: hit.value.status || "ok", freshness: hit.value.freshness || "unknown", missingFields: [], warnings: [] },
          error: null,
          generation,
        });
      }
    }
    const r = members ? await sectorsSvc.members(q.params) : await sectorsSvc.list(q.params);
    if (!r || r.ok !== true) {
      const err = r && r.error ? r.error : null;
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: Array.isArray(r && r.fallbackFrom) ? r.fallbackFrom : [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: err ? { code: err.code, message: err.message, retryAt: err.retryAt } : { code: "unavailable", message: "sectors failed", retryAt: null },
        generation,
      });
    }
    const fetchedAt = now();
    const data = members
      ? { instrumentId: r.instrumentId, taxonomy: r.taxonomy, sectorId: r.sectorId, asOf: r.asOf, rows: r.rows, page: r.page, hasMore: r.hasMore }
      : { taxonomy: r.taxonomy, type: r.type, taxonomies: r.taxonomies, items: r.items, flow: r.flow };
    const providerId = r.source && r.source.providerId != null ? r.source.providerId : null;
    cache.set(ck.bucket, ck.key, { data, timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null }, providerId, status: "ok", missing: [], freshness: "live" }, fetchedAt);
    emitUpdate({ capability, instrumentIds: [], providerId });
    return mktMakeResult(data, {
      source: { providerId, fallbackFrom: [] },
      timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null },
      quality: { status: "ok", freshness: "live", missingFields: [], warnings: [] },
      error: null,
      generation,
    });
  }

  /* A7：基金历史净值——services/07-funds.history（from/to 校验裁剪＋L2 fundhistory 键＋升序归一），
   * 这里透传其信封（信封已是完整 MarketResult 形状）。 */
  async function fundsHistoryResult(q, opts) {
    const p = q.params || {};
    return fundsSvc.history(String(p.instrumentId || ""), p.from, p.to, { bypassCache: !!(opts && opts.bypassTtl) });
  }

  /* 加固轮（LF-065/070，2026-12-16）：市场广度 / 热点主题——services/10-breadth 出契约 §3 形状；这里做
   * L2 缓存（TTL=breadthMs 60s / hotThemeMs 300s；手动刷新经 opts.bypassTtl 绕过）与信封组装。
   * 广度观察时刻 = 上游 time（管线装配的 providerTimestamp）；热点主题无时刻沿披露先例 live。
   * 失败整块如实报错（code 不改写），挂载 market 分节按块透传、无源时块缺席。 */
  async function breadthQuery(q, opts, hot) {
    const capability = hot ? "market.hotTheme" : "market.breadth";
    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        return mktMakeResult(hit.value.data, {
          source: { providerId: hit.value.providerId || null, fallbackFrom: [] },
          timing: hit.value.timing,
          quality: { status: hit.value.status || "ok", freshness: hit.value.freshness || "unknown", missingFields: [], warnings: [] },
          error: null,
          generation,
        });
      }
    }
    const r = hot ? await breadthSvc.hotTheme(q.params) : await breadthSvc.breadth(q.params);
    if (!r || r.ok !== true) {
      const err = r && r.error ? r.error : null;
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: Array.isArray(r && r.fallbackFrom) ? r.fallbackFrom : [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: err ? { code: err.code, message: err.message, retryAt: err.retryAt } : { code: "unavailable", message: "breadth failed", retryAt: null },
        generation,
      });
    }
    const fetchedAt = now();
    const data = hot
      ? { rows: r.rows, asOf: r.asOf }
      : { up: r.up, down: r.down, flat: r.flat, limitUp: r.limitUp, limitDown: r.limitDown, amountTotal: r.amountTotal, asOf: r.asOf, coverage: r.coverage };
    const providerId = r.source && r.source.providerId != null ? r.source.providerId : null;
    const pt = r.timing && Number.isFinite(r.timing.providerTimestamp) ? r.timing.providerTimestamp : fetchedAt;
    cache.set(ck.bucket, ck.key, { data, timing: { fetchedAt, providerTimestamp: pt, tradingDate: null }, providerId, status: "ok", missing: [], freshness: (r.quality && r.quality.freshness) || "live" }, fetchedAt);
    emitUpdate({ capability, instrumentIds: [], providerId });
    return mktMakeResult(data, {
      source: { providerId, fallbackFrom: [] },
      timing: { fetchedAt, providerTimestamp: pt, tradingDate: null },
      quality: { status: "ok", freshness: hot ? "live" : ((r.quality && r.quality.freshness) || "live"), missingFields: [], warnings: [] },
      error: null,
      generation,
    });
  }

  async function query(queryArg, optsArg) {
    const opts = optsArg == null ? {} : optsArg;
    metrics.counters.queries++;
    if (disposed || !enabled) return errorResult("disabled", "market module disabled");
    const v = validateQuery(queryArg);
    if (!v.ok) return errorResult("invalid_data", "invalid query: " + v.reason);
    const q = v.query;

    /* 本地能力（零请求）：目录检索（online=true 才并入在册在线源）与经验证交易时钟。 */
    if (q.capability === "instrument.search") return searchInstruments(q, opts);
    if (q.capability === "trading.clock") return localClock(q);
    /* LeekFund（M2 装配）：批量净值走 services/07-funds（逐项 L2＋缺项合并一次原始批量），披露列表走
     * services/09-disclosure（date 必填＋行归一＋分页）。两分支都只在门面组装，路由器/预算/熔断不绕。
     * A7：板块列表/成分走 services/08-sectors，历史净值走 services/07-funds.history——同口径不绕闸。 */
    if (q.capability === "fund.nav.latest") return fundsNavLatestResult(q, opts);
    if (q.capability === "disclosure.list") return disclosureQuery(q, opts);
    if (q.capability === "sector.list") return sectorsQuery(q, opts, false);
    if (q.capability === "sector.members") return sectorsQuery(q, opts, true);
    if (q.capability === "fund.nav.history") return fundsHistoryResult(q, opts);
    /* 加固轮（emdatah5 波）：广度/热点主题走 services/10-breadth——同口径不绕闸。 */
    if (q.capability === "market.breadth") return breadthQuery(q, opts, false);
    if (q.capability === "market.hotTheme") return breadthQuery(q, opts, true);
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
    let ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, capability === "calendar.economic" ? MKT_TTL.calendarMs : ttl);
      /* 日历条目按写入时的动态 TTL 判活（R11）：上限 6h 只是读路径的粗筛，真实有效期是 entryTtl。 */
      if (hit && capability === "calendar.economic") {
        const eff = hit.value.entryTtl != null ? hit.value.entryTtl : ttl;
        if (now() - hit.value.timing.fetchedAt >= eff) { cache.del(ck.bucket, ck.key); ttl = eff; }
        else ttl = eff;
      }
      if (hit && !(capability === "calendar.economic" && now() - hit.value.timing.fetchedAt >= (hit.value.entryTtl != null ? hit.value.entryTtl : MKT_TTL.calendarMs))) {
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
   * V4 增 scope:"quotes"（任意资产集，instrumentIds 由调用方给，lifecycle 已去重截断）。
   * watchlist 的 items 由 lifecycle 转发时以 instrumentIds 携带（服务层不读配置文件）：空 → 零任务、返回 []；
   * quote 必须带 instrumentId（缺 → invalid_data，零请求），同一资产刷 quote.latest + chart.intraday
   * （range 透传、缺省 1d）；chip 刷引擎指定的芯片品种（缺省默认芯片）。
   * instrumentIds 一律入 params——查询顶层会被参数白名单拒绝（自选手动刷新恒 invalid_data 的真因）。 */
  async function refresh(specArg) {
    const spec = specArg != null && typeof specArg === "object" && !Array.isArray(specArg) ? specArg : {};
    const scope = typeof spec.scope === "string" ? spec.scope : "";
    const tasks = [];
    /* V4 周期口径（R08）：period ∈ 1h / 4h / intraday → 分时（range 透传）；1d / 1w / 1M → K 线（不发分时请求）。
       只带 range 的旧调用方保持旧语义（分时）。 */
    const period = typeof spec.period === "string" && spec.period ? spec.period : null;
    const klinePeriod = period === "1d" || period === "1w" || period === "1M";
    if (scope === "chip") {
      const id = typeof spec.instrumentId === "string" && spec.instrumentId ? spec.instrumentId : MKT_DEFAULT_CHIP_INSTRUMENT;
      tasks.push({ capability: "quote.latest", instrumentId: id, params: {} });
    } else if (scope === "watchlist" || scope === "quotes") {
      /* V4：quotes ＝ 任意资产集（市场页可见行等），与配置自选同一分片口径；instrumentIds 由调用方给。 */
      const ids = [];
      const raw = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of raw) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      for (let i = 0; i < ids.length; i += MKT_LIMITS.batchMax) {   // 32 项分片（R09）
        tasks.push({ capability: "quote.batch", params: { instrumentIds: ids.slice(i, i + MKT_LIMITS.batchMax) } });
      }
      if (!ids.length) return [];
    } else if (scope === "quote") {
      if (typeof spec.instrumentId !== "string" || !spec.instrumentId) {
        return [errorResult("invalid_data", "quote refresh needs instrumentId")];
      }
      const range = period === "1h" || period === "4h" ? period : (typeof spec.range === "string" && spec.range ? spec.range : "1d");
      tasks.push({ capability: "quote.latest", instrumentId: spec.instrumentId, params: {} });
      if (klinePeriod) tasks.push({ capability: "chart.ohlc", instrumentId: spec.instrumentId, params: { limit: 180, interval: period } });
      else tasks.push({ capability: "chart.intraday", instrumentId: spec.instrumentId, params: { range } });
    } else if (scope === "calendar") {
      const p = {};
      if (typeof spec.fromMs === "number" && typeof spec.toMs === "number") { p.fromMs = Math.floor(spec.fromMs); p.toMs = Math.floor(spec.toMs); }
      tasks.push({ capability: "calendar.economic", params: p });
    } else if (scope === "news") {
      tasks.push({ capability: "news.feed", params: typeof spec.source === "string" && spec.source ? { source: spec.source, limit: 20 } : { limit: 20 } });
    } else if (scope === "macro") {
      if (typeof spec.instrumentId !== "string" || !spec.instrumentId) {
        return [errorResult("invalid_data", "macro refresh needs instrumentId")];
      }
      tasks.push({ capability: "macro.series", instrumentId: spec.instrumentId, params: { limit: 120 } });
    } else if (scope === "funds") {
      /* LeekFund（契约 §4）：基金页刷新＝当前可见基金行（instrumentIds 由 lifecycle 去重后携带），
       * 32 项分片逐片批量净值；空集零任务（与 quotes 同口径）。 */
      const ids = [];
      const rawIds = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of rawIds) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      if (!ids.length) return [];
      for (let i = 0; i < ids.length; i += MKT_LIMITS.batchMax) {
        tasks.push({ capability: "fund.nav.latest", params: { instrumentIds: ids.slice(i, i + MKT_LIMITS.batchMax) } });
      }
    } else if (scope === "dataCenter") {
      /* LeekFund（契约 §4）：数据中心刷新＝当前子列表一页；list 必填（lifecycle 已校验枚举，这里纵深防御）。 */
      if (typeof spec.list !== "string" || !spec.list) {
        return [errorResult("invalid_data", "dataCenter refresh needs list")];
      }
      const p = { list: spec.list };
      if (typeof spec.date === "string" && spec.date) p.date = spec.date;
      tasks.push({ capability: "disclosure.list", params: p });
    } else if (scope === "sectors") {
      /* LeekFund（A7）：板块页刷新＝SINA 行业列表全量一页（≤100 行；类型固定 industry）。 */
      tasks.push({ capability: "sector.list", params: { taxonomy: "SINA", type: "industry", limit: 100 } });
    } else {
      return [errorResult("invalid_data", "unknown refresh scope")];   // 未知 scope 拒绝（纵深防御：生命周期层也拦，服务层不依赖它）
    }
    const results = [];
    for (const t of tasks) {
      results.push(await query({ capability: t.capability, instrumentId: t.instrumentId, params: t.params, requestId: "refresh" }, { bypassTtl: true, scenario: "chip" }));
    }
    return results;
  }

  /* ---------- 订阅与调度 ---------- */

  /* LeekFund（LK-11）：两需求族入排程——fund.nav.latest 按披露 TTL 6h、disclosure.list 按子列表 1h。
   * A7：sector.list 入排程（MKT_ROTATION_CAPABILITIES 轮换族——开市感知闭市冻结在 scheduler 侧）。
   * 加固轮（emdatah5 波）：market.breadth（60s）/ market.hotTheme（300s）同为 A 股轮换族入排程。 */
  const SVC_SCHEDULABLE = ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed", "news.search",
    "fund.nav.latest", "disclosure.list", "sector.list", "market.breadth", "market.hotTheme"];

  const scheduler = mktCreateScheduler({
    now,
    /* LK-11/C7：开市感知钩子透传（测试注入假钟；缺省 null → scheduler 用引擎 trading.clock）。 */
    marketClock: typeof d.marketClock === "function" ? d.marketClock : null,
    intervalFor(capability, id, demand) {
      if (capability === "chart.intraday") return MKT_TTL.intradayMs;
      if (capability === "chart.ohlc") return MKT_TTL.ohlcMs;
      if (capability === "calendar.economic") return MKT_TTL.calendarMs;
      if (capability === "news.feed") return MKT_TTL.newsMs;
      if (capability === "news.search") return MKT_TTL.newsSearchMs;
      if (capability === "fund.nav.latest") return MKT_TTL.fundNavMs;
      if (capability === "disclosure.list") return MKT_TTL.disclosureMs;
      /* 加固 A7-P2-1：sector 族消费冻结常量（此前零消费 → 落 30s 兜底，4× 文档口径） */
      if (capability === "sector.list") return MKT_TTL.sectorListMs;
      if (capability === "sector.flow") return MKT_TTL.sectorFlowMs;
      /* 加固轮（emdatah5 波）：广度/热点主题按各自冻结 TTL 排程 */
      if (capability === "market.breadth") return MKT_TTL.breadthMs;
      if (capability === "market.hotTheme") return MKT_TTL.hotThemeMs;
      /* V4：高频标的（demand.fastIds）走芯片级间隔；其余报价按自选级间隔 */
      if (capability === "quote.batch" && demand && Array.isArray(demand.fastIds) && id != null && demand.fastIds.indexOf(id) >= 0) {
        return refreshBaseSeconds * 1000;
      }
      if (capability === "quote.batch") return MKT_TTL.watchlistMs;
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
        /* 批量能力（quote.batch / fund.nav.latest）按订阅者合并成整批查询：逐 id 单发会把批量
         * 语义打碎（基金净值一次 32 只一片；ADR D20 同口径）。 */
        if (item.capability === "quote.batch" || item.capability === "fund.nav.latest") {
          let entry = batchBySubscriber.get(item.demand.subscriberId);
          if (!entry) { entry = { item, ids: [], capability: item.capability }; batchBySubscriber.set(item.demand.subscriberId, entry); }
          if (item.instrumentId != null && entry.ids.indexOf(item.instrumentId) < 0) entry.ids.push(item.instrumentId);
          continue;
        }
        const capParams = (item.demand.params && item.demand.params[item.capability]) || {};
        const q = {
          capability: item.capability,
          instrumentId: item.instrumentId || undefined,
          params: item.capability === "chart.intraday"
            ? Object.assign({ range: "1d" }, capParams)
            : item.capability === "chart.ohlc" ? Object.assign({ limit: 180, interval: "1d" }, capParams)
              : Object.assign({}, capParams),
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
        const batchCap = entry.capability;
        const ids = entry.ids.length ? entry.ids : (Array.isArray(item.demand.ids) ? item.demand.ids.slice() : []);
        if (!ids.length) continue;
        /* 高频标的（demand.fastIds）单独成片并绕过 TTL：否则短间隔会被批量缓存（自选级 TTL）吃掉，高频名存实亡；
           普通标的照旧走缓存。片序：先普通后高频。fund.nav.latest 是披露类（TTL 6h），fastIds 语义不适用（需求不带）。 */
        const fastSet = batchCap === "quote.batch" && Array.isArray(item.demand.fastIds) ? item.demand.fastIds : [];
        const normalIds = [];
        const fastIds = [];
        for (const id of ids) (fastSet.indexOf(id) >= 0 ? fastIds : normalIds).push(id);
        const chunks = [];
        for (let i = 0; i < normalIds.length; i += MKT_LIMITS.batchMax) chunks.push({ ids: normalIds.slice(i, i + MKT_LIMITS.batchMax), fast: false });
        for (let i = 0; i < fastIds.length; i += MKT_LIMITS.batchMax) chunks.push({ ids: fastIds.slice(i, i + MKT_LIMITS.batchMax), fast: true });
        for (const ch of chunks) {
        const chunk = ch.ids;   // V4 R09：一律 ≤32 项一片，超过不再 invalid_data
        const q = { capability: batchCap, params: { instrumentIds: chunk }, requestId: "sched" };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0, bypassTtl: ch.fast })
          .then((r) => {
            /* ADR D23 停滞按项判定：按 r.data 逐项的 timing.providerTimestamp 回填——批次级
             * 「最新值」会让同批停滞项被前进项重置（missed 永不累积，退避失效）；失败项自身
             * providerTimestamp 为 null 照常记停滞；整批失败（无 data）才逐 id 记 null。
             * fund.nav.latest 是披露数据（无机器可读时刻）：按取数时刻回填（上游真抓了一拍就前进；
             * 逐项 L2 命中的 fetchedAt 不变 → 记停滞，但只是本地缓存查询，不出网）。 */
            if (batchCap === "fund.nav.latest" && r && r.data && Array.isArray(r.data.navs)) {
              const ts = r.timing && r.timing.fetchedAt != null ? r.timing.fetchedAt : null;
              for (const nav of r.data.navs) {
                if (nav && nav.instrumentId != null) scheduler.noteResult(batchCap, nav.instrumentId, ts);
              }
              for (const f of r.data.failures || []) {
                if (f && f.instrumentId != null) scheduler.noteResult(batchCap, f.instrumentId, null);
              }
              return;
            }
            if (r && Array.isArray(r.data)) {
              for (const row of r.data) {
                if (row && row.instrumentId != null) {
                  scheduler.noteResult(batchCap, row.instrumentId, row.timing && row.timing.providerTimestamp != null ? row.timing.providerTimestamp : null);
                }
              }
              return;
            }
            const ts = r && r.timing ? r.timing.providerTimestamp : null;
            for (const id of chunk) scheduler.noteResult(batchCap, id, ts);
          })
          .catch(() => { /* 查询失败不影响排程 */ });
        }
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
    /* V4 需求级参数：{ <capability>: {…} }，逐能力过参数白名单（非法项整能力丢弃，不影响其它）。 */
    const params = {};
    if (dm.params && typeof dm.params === "object" && !Array.isArray(dm.params)) {
      for (const c of schedulable) {
        const pv = mktValidateQueryParams(c, dm.params[c]);
        if (pv.ok) params[c] = pv.normalized;
      }
    }
    const fastIds = [];
    if (Array.isArray(dm.fastIds)) {
      for (const x of dm.fastIds) if (typeof x === "string" && ids.indexOf(x) >= 0 && fastIds.indexOf(x) < 0) fastIds.push(x);
    }
    const subscriberId = "s" + (++subSeq);
    const demand = {
      subscriberId,
      generation,
      visibility,
      capabilities: schedulable,
      ids: ids.slice(),
      priority: dm.priority,
      expiresAt: dm.expiresAt == null ? null : dm.expiresAt,
      params,
      fastIds,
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
    /* V4 自定义资产：先登记再重建设置 provider 的符号索引（顺序不能反——重建要看到新目录）；有增/删/改就
       清空缓存（被移除标的的旧条目不得再被读到）并强制重建。非法条目按 rejected 计数，不中断其它配置。 */
    let customChanged = false;
    if (cfg.market_instruments_custom !== undefined) {
      const custom = mktRegisterCustomInstruments(Array.isArray(cfg.market_instruments_custom) ? cfg.market_instruments_custom : []);
      customOwned = true;
      customChanged = custom.added > 0 || custom.removed > 0 || custom.updated > 0;
      if (customChanged) { cache.clear(); newsHandles.clear(); }
    }
    rebuildRegistry(prevRoutes, prevEnabled, customChanged);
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
  function rebuildRegistry(prevRoutes, prevEnabled, force) {
    if (d.registry) return;
    const sig = consentSignature();
    const consentChanged = sig !== lastConsentSig;   // consent 门结果变了：登记表必须重建（ADR D27）
    lastConsentSig = sig;
    const credSig = credentialSignature();
    const credChanged = credSig !== lastCredSig;     // needsCredential 源的凭据在场与否变了：同样必须重建
    lastCredSig = credSig;
    if (!force && !consentChanged && !credChanged && routeOverride === prevRoutes) {
      let sameEnabled = true;
      for (const rec of admissionTable) {
        if (rec && (prevEnabled[rec.id] === true) !== (enabledSet[rec.id] === true)) { sameEnabled = false; break; }
      }
      if (sameEnabled) return;
    }
    registry = mktBuildRegistry({ config: { providers: currentProvidersConfig(), routes: routeOverride || {} }, admission: consentedAdmissionTable(), credentialGet: credentialPresent, instruments: mktAllInstruments() });
  }

  function setCredential(profileId, value) {
    if (disposed) return;
    const p = String(profileId == null ? "" : profileId);
    credentials.set(p, value == null ? null : String(value));
    bumpEpoch(p);                    // 只 fence 该凭据档；不重置本地预算
    breaker.resumeProfile(p);        // auth 冻结与 quota 暂停随凭据变更解除
    /* needsCredential 源（金十）凭据在场与否可能翻转：触发登记表重建（启用中的金十没 Token 不在册，
     * 设好 Token 立即入册；清掉 Token 反向出册）。没变化的重建会被 rebuildRegistry 的指纹判等挡掉。 */
    try { rebuildRegistry(routeOverride, Object.assign({}, enabledSet), false); } catch { /* 重建失败保旧表 */ }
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
    if (customOwned) { mktRegisterCustomInstruments([]); customOwned = false; }   // 自定义资产随本实例退场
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
    if (capability === "quote.latest" || capability === "chart.intraday" || capability === "chart.ohlc" ||
        capability === "macro.series" || capability === "fundamental.snapshot") {
      instrumentId = MKT_DEFAULT_WATCHLIST.find((id) => p.declares(capability, id)) ||
        mktAllInstruments().find((ins) => p.declares(capability, ins.id) && ins.custom !== true);
      instrumentId = instrumentId && typeof instrumentId === "object" ? instrumentId.id : instrumentId;
      if (!instrumentId) return errorResult("unsupported", "provider declares no instrument for " + capability, { providerId });
    }
    const t0 = now();
    if (t0 < probeNotBefore) return errorResult("rate_limit", "probe cooling down", { providerId, retryAt: probeNotBefore });
    probeNotBefore = t0 + SVC_PROBE_COOLDOWN_MS;
    const q = {
      capability,
      instrumentId,
      params: capability === "chart.intraday" ? { range: "1d" }
        : capability === "calendar.economic" ? { range: "today" }
          : capability === "chart.ohlc" ? { limit: 30, interval: "1d" }
            : capability === "macro.series" ? { limit: 12 } : {},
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
      /* limit 与 used 同口径（S8 审查 A-F3）：used 是该源各能力当日合计，limit 取各能力限额之和——
         旧写法只取首个能力的单桶值，几个能力都用上时读数就成了 used>limit。任一能力不设预算则不给上限。 */
      let limit = null;
      for (const c of (p.manifest.capabilities || [])) {
        const cl = budget.limitOf(p.id, c.capability);
        if (cl != null) limit = (limit || 0) + cl;   // 只加设了预算的能力：与 used 的计数范围一致
      }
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
      routes: Object.keys(registry.routes || {}).reduce((o, k) => { o[k] = registry.routes[k].slice(); return o; }, {}),
      customInstruments: mktCustomInstruments().length,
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

/* 保底批次的逐项重标（S8 审查 A-F1）：quote.batch 的 last-good 存的是成功当时的逐项信封，质量位是那时的 live。
 * 结果级已标 stale＋last-good，但挂载的行投影、芯片、预警引擎读的都是逐项质量位——不逐项重标，过期价就会被
 * 当实时价评估、当现价显示。契约 §1 硬规则 2（ok＋error ⇒ stale＋last-good）对逐项信封同样成立。
 * 只重标带数据的项；本来就没数据的项（unsupported 等）保留自己的错误与未知质量。不改写入缓存的对象。 */
function restampLastGoodBatch(capability, data, failure) {
  if (capability !== "quote.batch" || !Array.isArray(data)) return data;
  return data.map((env) => {
    if (env == null || typeof env !== "object" || env.quote == null) return env;
    const q = env.quality && typeof env.quality === "object" ? env.quality : {};
    const warnings = (Array.isArray(q.warnings) ? q.warnings : []).concat(["last-good"]);   // last-good 只在成功时写入：逐项警示里不会已有同名项
    return Object.assign({}, env, {
      quality: Object.assign({}, q, { status: "partial", freshness: "stale", warnings }),
      error: failure,
    });
  });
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
