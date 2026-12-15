/* services/04-router.cjs —— 路由与回退。
 * 候选链 = registry 中声明了 (capability × 资产) ∧ 已启用 ∧ 未熔断/冻结 ∧ 预算未超 ∧
 * 并发闸有位的源；截断到前 3 个。逐个尝试：成功 → 校验归一 → 返回；瞬时失败 → 记熔断、
 * 试下一候选；budget 静默让位；auth/quota/rate_limit 冻结后下一候选；unconfigured 跳过。
 * fallbackFrom 按顺序记录「尝试过且失败」或「因熔断/预算被跳过」的 providerId（一轮内不重复）。
 * 不绕过熔断/预算/并发；deadline 剩余不足一个最小请求直接 deadline-exhausted，不超发。
 * quote.batch 走 BatchPlanner（ADR D20）：按「声明 batch ∧ 覆盖该资产 ∧ 已启用」把 ids 分组到源，
 * 每组 ≤ 源上限一次批量请求；组间在并发预算内并行，组失败只让该组走下一候选（候选上限 3 按
 * 组独立计），单项缺失只回退该项；输出按输入首次出现顺序逐项。
 * V4：没有任何源为某资产声明 quote.batch（只有单资产报价的源：FRED 宏观序列、Coinbase 现货等）时，
 * 该项按自己的 quote.latest 候选链逐项取（回退链、熔断、预算、并发闸一个不绕），结果归位成同一份
 * 逐项信封——自选的批量刷新因此覆盖全部在册资产，不因源没有批量端点而恒不可用。 */
"use strict";

const SVC_MIN_REQUEST_MS = 500;   // 剩余预算低于该值视为无法完成一个最小请求

function mktCreateRouter(env) {
  const now = env.now;
  const registryGet = env.registryGet;         // () → {providers, routes, instruments}
  const enabledGet = env.enabledGet;           // () → {providerId:true}
  const breaker = env.breaker;
  const budget = env.budget;
  const gates = env.gates;
  const metrics = env.metrics;
  const validate = env.validate;               // (capability, payload, request) → throws invalid_data
  const credentialGet = env.credentialGet;     // (profile) → string|null
  const profileFor = env.profileFor;           // (providerId) → "jin10"|"anon"

  /* 候选链（单资产能力）：声明该 (capability, 资产) ∧ 已启用，截到前 3。 */
  function chainFor(capability, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    /* 诊断探测（service.probe）：链只含指定的那一个源；仍须已启用且声明了该能力。
     * onlyProvider（V4 多源资讯）：同样只含指定的那一个源，但不像 probe 那样绕过熔断 OPEN / quota 暂停。 */
    const order = request.probe
      ? (byId.get(request.probe.providerId) ? [request.probe.providerId] : [])
      : request.onlyProvider
        ? (byId.get(request.onlyProvider) ? [request.onlyProvider] : [])
        : (registry.routes && registry.routes[capability] ? registry.routes[capability] : []);
    const chain = [];
    /* M2 装配（LeekFund）：批量参数能力（fund.nav.latest 等）顶层无 instrumentId，声明按
     * 「该源声明了请求里至少一个 id」判——单源整批承担是 services/07-funds 的分片前提
     * （≤32/片逐 id 串行）；quote.batch 不经这里（早分流到 runBatch 逐 id 建链）。 */
    const batchIds = Array.isArray(request.instrumentIds) && request.instrumentIds.length ? request.instrumentIds : null;
    const declaresCap = (p) => (batchIds
      ? batchIds.some((id) => p.declares(capability, id))
      : p.declares(capability, request.instrumentId || null));
    for (const pid of order) {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true) continue;
      if (!declaresCap(p)) {
        continue;                              // 未声明的 (capability, 资产) 不路由（不计全源故障）
      }
      chain.push(p);
      if (chain.length >= MKT_LIMITS.candidatesMax) break;   // 候选上限 3
    }
    return chain;
  }

  /* quote.batch 的逐 id 候选链（ADR D20）：声明 batch ∧ 覆盖该资产 ∧ 已启用，候选上限按 id 独立计。 */
  function batchChains(request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    const order = registry.routes && registry.routes["quote.batch"] ? registry.routes["quote.batch"] : [];
    const chains = new Map();
    for (const id of request.instrumentIds || []) {
      const chain = [];
      for (const pid of order) {
        const p = byId.get(pid);
        if (!p || enabled[p.id] !== true) continue;
        if (!p.declares("quote.batch", id)) continue;
        chain.push(p);
        if (chain.length >= MKT_LIMITS.candidatesMax) break;
      }
      chains.set(id, chain);
    }
    return chains;
  }

  /* 一次候选尝试：熔断闸门→凭据→预算余量→deadline→并发闸→执行→校验→熔断记分。
   * attemptReq 是本次尝试的请求形态（单资产或批子集），validate 的资产核对也按它。
   * ADR D24：每个候选发起前记录「实际源 + 实际凭据档」的 epoch 快照（fenceCapture），结算
   * （熔断记分）前校验（fenceValid）——混档候选链逐候选记录，不再把链上多档坍缩成一个键；
   * 旧代成功照常交付调用方但不记熔断成功（stale 标记交给 facade 抑制缓存/事件），旧代失败
   * 不推进熔断。另为本候选建独立中止句柄并按源登记（tagInflight）：applyConfig 禁用单源时
   * 只中止该源的在途，其它源不动。
   * 返回 {state:"ok", payload, profile, token, stale?} | {state:"err", err, skip, stale?}（skip=true
   * 记 fallbackFrom 并换下一候选；provider 级取消——单源禁用放行排队 waiter、候选代际失效——也走
   * 这条：外部码仍 cancelled（16 码表「停用中止」），detail="provider-cancelled" 供链上识别）|
   * {state:"stop", err, skip?}（收口路径分两条：deadline-exhausted 无 skip——单链整链停、批量按该错
   * 收口未结算项；queue-full 带 skip——单链同样整链停，批量按组换下一候选逐项推进，不整批停）|
   * {state:"cancelled", err?}（用户取消 / 停用全线中止 / 所有权自证不过——管线级）。 */
  async function attemptOn(p, request, attemptReq) {
    const profile = profileFor(p.id);
    const token = typeof env.fenceCapture === "function" ? env.fenceCapture(p.id, profile) : null;
    /* 熔断闸门（market 维：批量候选显式带组市场，单资产取资产目录 exchange——D20 逐市场记分） */
    const market = attemptReq.market != null ? attemptReq.market : mktInstrumentMarket(attemptReq.instrument);
    const bkey = mktBreakerKey(p.id, request.capability, market, profile);
    const g = breaker.gate(bkey);
    /* gate 放行的是半开探针、而本候选在发起前就退出时，把探针槽位还回去（不计失败、不升冷却）；
     * 否则该键会一直停在 probeBusy，直到熔断器的探针租期兜底（services/01）。 */
    const dropProbe = () => { if (g.probe) breaker.releaseProbe(bkey); };
    /* 诊断探测绕过熔断 OPEN 与 quota 暂停（这正是它的用途）；auth 冻结与限流冻结不绕过。 */
    const probeBypass = !!request.probe && (g.detail === "circuit-open" || g.detail === "quota-paused");
    if (!g.allowed && !probeBypass) {
      const err = mktErr("unavailable", "provider unavailable", { detail: g.detail || "circuit-open" });
      if (g.retryAt != null) err.retryAt = g.retryAt;
      return { state: "err", err, skip: true };
    }
    /* 凭据（V4 三种模式）：none 不带；required 缺凭据不路由；optional（公开档可用）有则带、没有照常。 */
    const credMode = mktCredentialMode(p.id, p.manifest);
    const cred = credMode !== "none" ? credentialGet(profile) : null;
    if (credMode === "required" && !cred) {
      dropProbe();
      return { state: "err", err: mktErr("unconfigured", "credential missing for " + profile), skip: true };
    }
    /* 预算（先看余量；真实占用在每次 HTTP 发起前的同步临界区内，见 chargeHttp） */
    if (!budget.hasHeadroom(p.id, request.capability)) {
      dropProbe();
      return { state: "err", err: mktErr("budget", "local daily budget reached"), skip: true };
    }
    /* deadline：剩余不足以完成一个最小请求 → 不超发 */
    const remaining = request.deadlineAt - now();
    if (remaining < SVC_MIN_REQUEST_MS) {
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
    }
    /* 并发闸（全局 4 / 单源 2；ADR D22：队列硬上限 64、waiter 可取消、有绝对到期）。
     * 排队中取消/到点即时结算，不等闸位；queue-full 即时拒绝（不入队无限等，计诊断）。 */
    const slot = await gates.acquire(p.id, request.priority, { deadlineAt: request.deadlineAt, signal: request.signal });
    if (!slot.ok) {
      dropProbe();
      if (slot.reason === "queue-full") {
        metrics.counters.queueFull++;
        return { state: "stop", err: mktErr("unavailable", "queue full", { detail: "queue-full" }), skip: true };
      }
      if (slot.reason === "deadline") {
        return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
      }
      if (slot.reason === "provider-cancelled") {
        /* provider 级取消（单源禁用放行排队 waiter，ADR D24）：该候选跳过换下一候选、按项正常
         * 结算，不发请求——不把整链/整批拖成 cancelled（旧实现的兄弟组孤儿请求与白耗预算）。 */
        return { state: "err", err: mktErr("cancelled", "provider cancelled while queued", { detail: "provider-cancelled" }), skip: true };
      }
      return { state: "cancelled" };             // 用户取消 / 停用放行（管线级）
    }
    const afterWait = request.deadlineAt - now();
    if (request.signal && request.signal.aborted) {
      gates.release(p.id);
      dropProbe();
      return { state: "cancelled" };             // 管线级取消（用户/停用全线中止）
    }
    if (token && typeof env.fenceValid === "function" && !env.fenceValid(token)) {
      /* 候选代际在排队/放行间隙失效（单源禁用、换凭据）：provider 级取消——跳过本候选换下一候选，
       * 不发请求；管线级取消（signal 已中止）在上一分支已收场。 */
      gates.release(p.id);
      dropProbe();
      return { state: "err", err: mktErr("cancelled", "provider superseded", { detail: "provider-cancelled" }), skip: true };
    }
    if (afterWait < SVC_MIN_REQUEST_MS) {
      gates.release(p.id);
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }), skip: true };
    }
    /* 本候选的在途中止句柄：链到管线 signal（用户取消/停用全线中止），并按源登记——
     * 单源禁用只中止该源（attemptCtrl 收到 abort 后 execute 按本候选失败收场，管线继续）。 */
    const attemptCtrl = typeof AbortController === "function" ? new AbortController() : null;
    let onPipelineAbort = null;
    if (attemptCtrl) {
      if (request.signal) {
        if (request.signal.aborted) { try { attemptCtrl.abort(); } catch (e) { /* 已毁 */ } }
        else {
          onPipelineAbort = () => { try { attemptCtrl.abort(); } catch (e) { /* 已毁 */ } };
          request.signal.addEventListener("abort", onPipelineAbort, { once: true });
        }
      }
      if (typeof env.tagInflight === "function") env.tagInflight(p.id, attemptCtrl);
    }
    const settleAttempt = () => {
      if (attemptCtrl && typeof env.untagInflight === "function") env.untagInflight(p.id, attemptCtrl);
      if (onPipelineAbort && request.signal) {
        try { request.signal.removeEventListener("abort", onPipelineAbort); } catch (e) { /* 旧宿主 signal */ }
      }
    };
    /* 游标绑定：news 游标只回给绑定的 provider；绑定缺失（跨源/跨代/跨 feed）一律首屏
     * （契约分册 §3：旧草案把金十游标喂给东财 sortEnd 是真 bug，类型上禁止）。 */
    const cursorBound = !!(request.cursorBinding && request.cursorBinding.providerId === p.id);
    const reqParams = attemptReq.params && attemptReq.params.cursor != null && !cursorBound
      ? Object.assign({}, attemptReq.params, { cursor: null })
      : attemptReq.params;
    /* 所有权自证（架构分册 §5.4）：被取代的旧 owner 不再发请求——按 cancelled 结算（与 fence 同一条出口），
     * 不计预算、不计熔断。 */
    if (typeof env.upstreamAllowed === "function" && !env.upstreamAllowed()) {
      gates.release(p.id);
      dropProbe();
      settleAttempt();
      return { state: "cancelled" };
    }
    /* ADR D22：预算按真实出网 HTTP 计——execute 不再占预算，providerExecutions 单独只进诊断；
     * chargeHttp 在每次真实 HTTP 发起前的同步临界区内检查+占用（transport/02 的 beforeHttp）。 */
    metrics.counters.upstreamRequests++;
    metrics.counters.providerExecutions++;
    const chargeHttp = () => {
      if (!budget.charge(p.id, request.capability)) return false;   // 检查+占用同一段同步代码，无并发超发
      metrics.counters.httpAttempts++;                              // 被拒的 HTTP 没发起，不计
      return true;
    };
    const call = {
      transport: env.transportGet(),
      /* 本候选的 signal：管线中止（用户取消/停用）与单源禁用（abortProviderInflight）都经它中止 execute；
       * 排队等待仍用管线 signal（gates waiter，见上）。 */
      signal: attemptCtrl ? attemptCtrl.signal : (request.signal || null),
      deadlineMs: Math.min(MKT_LIMITS.requestMs, afterWait),
      now: now(),
      credential: cred,
      profile,
      beforeHttp: chargeHttp,
    };
    const t0 = now();
    try {
      let payload = await p.execute({
        capability: attemptReq.capability,
        instrumentId: attemptReq.instrumentId || null,
        instrument: attemptReq.instrument || null,
        instrumentIds: attemptReq.instrumentIds || null,
        params: reqParams || {},
      }, call);
      /* 单资产报价的两种返回形状归一：V4 新适配器给 { quote }，旧批次给 { quotes:[q] }——引擎内统一成后者。 */
      if (attemptReq.capability === "quote.latest" && payload && typeof payload === "object" &&
          !Array.isArray(payload.quotes) && payload.quote && typeof payload.quote === "object") {
        payload = Object.assign({}, payload, { quotes: [payload.quote] });
      }
      metrics.recordLatency(Math.max(0, now() - t0));
      if (validate) validate(attemptReq.capability, payload, attemptReq);   // 漂移 → invalid_data（瞬败）
      gates.release(p.id);
      settleAttempt();
      /* ADR D24：结算前校验快照——旧代成功交付调用方（调用方拿到自己那代的结果，MC-SVC-02），
       * 但不记熔断成功、不写缓存不发事件（stale 标记交给 facade）。 */
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      if (!stale) breaker.recordSuccess(bkey);
      return { state: "ok", payload, profile, token, stale };
    } catch (e) {
      gates.release(p.id);
      settleAttempt();
      const err = e instanceof MarketError ? e : mktErr("network", "provider failed");
      if (err.code === "cancelled" || (request.signal && request.signal.aborted)) {
        breaker.recordInconclusive(bkey);
        /* 管线级取消（用户/停用）→ 整链收场；只有本候选被中止（单源禁用）→ 按本候选失败换下一候选。 */
        if (request.signal && request.signal.aborted) {
          return { state: "cancelled", err: err.code === "cancelled" ? err : mktErr("cancelled") };
        }
        return { state: "err", err, skip: true };
      }
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      /* ADR D21：到达上游的真实 timeout 是瞬时失败，CLOSED 态按瞬败计数（连续 3 次 OPEN）；
       * recordInconclusive 只留给「没到上游」的结算（排队取消、deadline-exhausted、半开态本地取消）。
       * recordFailure 对 probing 态的任何瞬败（含 timeout）转回 OPEN——半开探针超时语义不变（MC-SVC-11）。 */
      if (!stale) breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });   // 旧代失败不推进熔断（D24）
      if (err.code === "rate_limit" && err.retryAt == null && err.retryAfterMs != null) {
        err.retryAt = now() + err.retryAfterMs;   // 结果里的 retryAt 回传（总纲 §7）
      }
      if (!stale && SVC_TRANSIENT_CODES.indexOf(err.code) >= 0) metrics.counters.failures++;
      return { state: "err", err, skip: true, stale };   // stale 上浮：facade 据此抑制旧代失败的系统事件（D24 结算面）
    }
  }

  function chainTail(lastErr, fallbackFrom, cancelled, stale) {
    /* 链尾：budget 静默让位不可用时并入 unavailable（契约分册 §7），detail 保留区分。
     * stale：最后一个失败候选的代际已失效（旧代失败）——facade 据此不发系统事件（D24 结算面）。 */
    let finalErr = lastErr || mktErr("unavailable", "all candidates failed");
    if (finalErr.code === "budget") finalErr = mktErr("unavailable", "local budget exhausted", { detail: "budget" });
    return { ok: false, cancelled, fallbackFrom, error: finalErr, stale: stale === true };
  }

  async function run(request) {
    /* BatchPlanner（ADR D20）：quote.batch 按「声明 ∧ 覆盖」分组拆批，不再要求单源覆盖全部 ids。 */
    if (request.capability === "quote.batch" && !request.probe) return runBatch(request);
    const chain = chainFor(request.capability, request);
    if (!chain.length) {
      return { ok: false, fallbackFrom: [], error: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }) };
    }
    const fallbackFrom = [];
    let lastErr = null;
    let lastErrStale = false;
    let cancelled = false;
    for (const p of chain) {
      const r = await attemptOn(p, request, {
        capability: request.capability,
        instrumentId: request.instrumentId || null,
        instrument: request.instrument || null,
        /* M2 装配（LeekFund）：批量参数能力（fund.nav.latest；后续同形的 fund.estimate / sector.flow /
         * instrument.flow）的 ids 由 provider 从 request.instrumentIds 读——quote.batch 已先行分流到
         * runBatch（上面的 early return），不会带着批量 ids 走到这条通用链。单资产能力请求恒无
         * instrumentIds，行为不变。 */
        instrumentIds: request.instrumentIds || null,
        params: request.params,
      });
      if (r.state === "ok") return { ok: true, payload: r.payload, providerId: p.id, fallbackFrom, fenceToken: r.token, stale: !!r.stale };
      if (r.state === "cancelled") {
        cancelled = true;
        lastErr = r.err || lastErr;
        break;
      }
      if (r.err) { lastErr = r.err; lastErrStale = r.stale === true; }
      if (r.skip && fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
      if (r.state === "stop") break;             // deadline-exhausted / queue-full：整链停
    }
    return chainTail(lastErr, fallbackFrom, cancelled, lastErrStale);
  }

  /* BatchPlanner（ADR D20）：输入 ids（已去重保输入序、≤32）+ 总 deadline。每轮把未结算 ids 按
   * 「各自当前候选」分组（同源同市场一组 ≤ 一次批量请求，熔断键的 market 维随组），组间并行；
   * 组内成功保留、组失败只让该组走下一候选（候选上限 3 按 id 独立计），响应里缺失的单项也只回退
   * 该项。输出按输入首次出现顺序逐项信封数据（facade 组装）；unknown id 由 facade 标 unsupported，
   * 到不了这里。 */
  async function runBatch(request) {
    const ids = request.instrumentIds || [];
    const chains = batchChains(request);
    const cursor = new Map();
    const settled = new Map();                 // id → {item, providerId} | {err, providerId}
    const perFallback = new Map();             // id → [providerId...]（按尝试顺序）
    let pending = [];
    const singles = [];                       // 没有批量候选、但有单资产报价候选的项（V4 逐项回退）
    for (const id of ids) {
      cursor.set(id, 0);
      perFallback.set(id, []);
      if ((chains.get(id) || []).length) pending.push(id);
      else if (chainFor("quote.latest", { instrumentId: id }).length) singles.push(id);
      else settled.set(id, { err: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }), providerId: null });
    }
    const fallbackFrom = [];
    let lastErr = null;
    let lastErrStale = false;
    let cancelled = false;
    let stopErr = null;
    let guard = 0;
    /* 单资产回退项与批量组并行发起（共用本请求的 deadline / signal）；每项一条完整的 quote.latest 候选链。
     * 请求形态换成单资产：capability / instrumentId 归位，批量的 instrumentIds 参数不带过去。 */
    const singleRuns = singles.length ? Promise.all(singles.map((id) =>
      run(Object.assign({}, request, { capability: "quote.latest", instrumentId: id, instrumentIds: null, params: {} }))
        .then((r) => ({ id, r }))
        .catch((e) => ({ id, r: { ok: false, cancelled: false, fallbackFrom: [], error: e instanceof MarketError ? e : mktErr("network", "provider failed") } })))) : null;
    while (pending.length && !cancelled && !stopErr && guard++ <= MKT_LIMITS.candidatesMax + 1) {
      /* 按各 id 当前候选分组：同源同市场一组，组内一次批量请求（≤ 该源上限，输入本身 ≤32）。
       * 分组键含 market 维（D20：熔断按 (provider,capability,market,profile) 逐市场记分）——
       * 同源同能力跨市场的资产不并组，否则组级失败/熔断会跨市场牵连。 */
      const groups = new Map();
      for (const id of pending) {
        const p = chains.get(id)[cursor.get(id)];
        const market = mktInstrumentMarket(mktInstrumentOf(id));
        const gk = p.id + "|" + market;
        if (!groups.has(gk)) groups.set(gk, { provider: p, market, ids: [] });
        groups.get(gk).ids.push(id);
      }
      const outcomes = await Promise.all(Array.from(groups.values()).map((grp) =>
        attemptOn(grp.provider, request, {
          capability: "quote.batch",
          instrumentId: null,
          instrument: null,
          instrumentIds: grp.ids,
          market: grp.market,
          params: request.params,
        }).then((r) => ({ grp, r })).catch((e) => ({
          grp,
          r: { state: "err", err: e instanceof MarketError ? e : mktErr("network", "provider failed"), skip: true },
        })),
      ));
      const nextPending = [];
      for (const { grp, r } of outcomes) {
        const p = grp.provider;
        if (r.state === "ok") {
          /* 响应按 id 归位：请求子集之外的多余行已由 validate 拒（asset-mismatch → 整组瞬败）。 */
          const got = new Map();
          const rows = r.payload && Array.isArray(r.payload.quotes) ? r.payload.quotes : [];
          for (const item of rows) {
            if (item && item.instrumentId != null && grp.ids.indexOf(item.instrumentId) >= 0) got.set(item.instrumentId, item);
          }
          for (const id of grp.ids) {
            const item = got.get(id);
            if (item) {
              settled.set(id, { item, providerId: p.id, token: r.token });
            } else {
              /* 单项缺失只回退该项（ADR D20：单项失败不拖垮其它项）。 */
              const fb = perFallback.get(id);
              if (fb.indexOf(p.id) < 0) fb.push(p.id);
              if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
              const ci = cursor.get(id);
              if (ci + 1 < chains.get(id).length) { cursor.set(id, ci + 1); nextPending.push(id); }
              else settled.set(id, { err: mktErr("unavailable", "no data"), providerId: p.id });
            }
          }
          continue;
        }
        if (r.state === "cancelled") {
          cancelled = true;
          lastErr = r.err || lastErr;
          break;
        }
        if (r.err) { lastErr = r.err; lastErrStale = r.stale === true; }
        if (r.skip && fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        for (const id of grp.ids) {
          const fb = perFallback.get(id);
          if (fb.indexOf(p.id) < 0) fb.push(p.id);
          const ci = cursor.get(id);
          if (r.state === "stop" && !r.skip) {   // deadline-exhausted：整批收口，未结算项按该错结算（queue-full 带 skip 走下一候选）
            stopErr = r.err;
          } else if (ci + 1 < chains.get(id).length) {
            cursor.set(id, ci + 1);
            nextPending.push(id);
          } else {
            settled.set(id, { err: r.err || mktErr("unavailable", "all candidates failed"), providerId: p.id });
          }
        }
        if (stopErr) break;
      }
      pending = nextPending;
    }
    if (cancelled) {
      return { ok: false, cancelled: true, fallbackFrom, error: lastErr && lastErr.code === "cancelled" ? lastErr : mktErr("cancelled") };
    }
    for (const id of pending) {                  // stop 退出时的残留（组内未结算项）
      if (!settled.has(id)) settled.set(id, { err: stopErr || mktErr("unavailable", "all candidates failed"), providerId: chains.get(id)[cursor.get(id)] ? chains.get(id)[cursor.get(id)].id : null });
    }
    if (singleRuns) {
      /* 单资产回退项归位：成功的报价行与批量组的行同一形状（assembleBatchItems 统一组装）；该项的回退记录、
       * 取消与错误语义与批量组一致（单项取消 → 整批取消；失败只结算该项）。 */
      const settledSingles = await singleRuns;
      for (const { id, r } of settledSingles) {
        const fb = perFallback.get(id);
        for (const pid of r.fallbackFrom || []) {
          if (fb.indexOf(pid) < 0) fb.push(pid);
          if (fallbackFrom.indexOf(pid) < 0) fallbackFrom.push(pid);
        }
        if (r.ok) {
          const rows = r.payload && Array.isArray(r.payload.quotes) ? r.payload.quotes : [];
          const item = rows.find((x) => x && x.instrumentId === id) || null;
          if (item) settled.set(id, { item, providerId: r.providerId, token: r.fenceToken });
          else settled.set(id, { err: mktErr("unavailable", "no data"), providerId: r.providerId });
        } else {
          if (r.cancelled) cancelled = true;
          if (r.error) { lastErr = r.error; lastErrStale = r.stale === true; }
          settled.set(id, { err: r.error || mktErr("unavailable", "all candidates failed"), providerId: null });
        }
      }
    }
    const items = [];
    let anyOk = false;
    let firstErr = null;
    for (const id of ids) {
      const s = settled.get(id);
      if (!s) break;                             // 不会发生：上面的残留循环保证全覆盖
      /* 成功项也带逐项 fallback（契约分册 §5：尝试过且失败者写入 source.fallbackFrom——回退成功项同样尝试过失败源）。 */
      if (s.item) { anyOk = true; items.push({ instrumentId: id, item: s.item, providerId: s.providerId, fenceToken: s.token, fallback: perFallback.get(id) || [] }); }
      else {
        if (!firstErr) firstErr = s.err;
        items.push({ instrumentId: id, err: s.err, providerId: s.providerId, fallback: perFallback.get(id) || [] });
      }
    }
    if (!anyOk) {
      /* 全部项失败 → 走链尾语义（facade 按 last-good / unavailable 收口）。 */
      return chainTail(lastErr || firstErr || mktErr("unavailable", "all candidates failed"), fallbackFrom, false, lastErrStale);
    }
    return { ok: true, batch: true, items, fallbackFrom };
  }

  /* 指定多个源各跑一次（V4 在线检索扇出 / 日历多源合并）：每个源独立过 attemptOn（熔断/预算/并发闸
   * 一个不绕），并行发起（并发闸全局 4 / 单源 2 仍然兜底），不做候选截断、不做回退；
   * 逐源回 { providerId, ok, payload | error, fenceToken, cancelled? }，顺序 = 入参顺序。
   * 未启用或未声明的源不发起（ok:false，detail=not-active）；管线级取消逐源标 cancelled，不静默吞掉。 */
  async function runProviders(providerIds, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    const uniq = [];
    for (const pid of Array.isArray(providerIds) ? providerIds : []) {
      if (typeof pid !== "string" || uniq.indexOf(pid) >= 0) continue;
      uniq.push(pid);
    }
    return Promise.all(uniq.map(async (pid) => {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true || !p.declares(request.capability, request.instrumentId || null)) {
        return { providerId: pid, ok: false, error: mktErr("unavailable", "provider not active", { detail: "not-active" }) };
      }
      const r = await attemptOn(p, request, {
        capability: request.capability,
        instrumentId: request.instrumentId || null,
        instrument: request.instrumentId ? mktInstrumentOf(request.instrumentId) : null,
        instrumentIds: null,
        params: request.params,
      });
      if (r.state === "ok") return { providerId: pid, ok: true, payload: r.payload, fenceToken: r.token };
      if (r.state === "cancelled") {
        return { providerId: pid, ok: false, cancelled: true, error: r.err || mktErr("cancelled") };
      }
      return { providerId: pid, ok: false, error: r.err || mktErr("unavailable", "candidate failed") };
    }));
  }

  return { run, runProviders, chainFor };
}
