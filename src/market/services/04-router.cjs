/* services/04-router.cjs —— 路由与回退。
 * 候选链 = registry 中声明了 (capability × 资产) ∧ 已启用 ∧ 未熔断/冻结 ∧ 预算未超 ∧
 * 并发闸有位的源；截断到前 3 个。逐个尝试：成功 → 校验归一 → 返回；瞬时失败 → 记熔断、
 * 试下一候选；budget 静默让位；auth/quota/rate_limit 冻结后下一候选；unconfigured 跳过。
 * fallbackFrom 按顺序记录「尝试过且失败」或「因熔断/预算被跳过」的 providerId（一轮内不重复）。
 * 不绕过熔断/预算/并发；deadline 剩余不足一个最小请求直接 deadline-exhausted，不超发。 */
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
  const fencedGet = env.fencedGet;             // (profile) → bool（已 fence 则丢弃后续尝试）

  function chainFor(capability, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    /* 诊断探测（service.probe）：链只含指定的那一个源；仍须已启用且声明了该能力。 */
    const order = request.probe
      ? (byId.get(request.probe.providerId) ? [request.probe.providerId] : [])
      : (registry.routes && registry.routes[capability] ? registry.routes[capability] : []);
    const chain = [];
    for (const pid of order) {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true) continue;
      if (capability === "quote.batch") {
        const ids = request.instrumentIds || [];
        let all = ids.length > 0;
        for (const id of ids) { if (!p.declares(capability, id)) { all = false; break; } }
        if (!all) continue;                    // 未声明逐项能力：静默跳过，不记 fallbackFrom
      } else if (!p.declares(capability, request.instrumentId || null)) {
        continue;                              // 未声明的 (capability, 资产) 不路由（不计全源故障）
      }
      chain.push(p);
      if (chain.length >= MKT_LIMITS.candidatesMax) break;   // 候选上限 3
    }
    return chain;
  }

  async function run(request) {
    const chain = chainFor(request.capability, request);
    if (!chain.length) {
      return { ok: false, fallbackFrom: [], error: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }) };
    }
    const fallbackFrom = [];
    let lastErr = null;
    let cancelled = false;
    for (const p of chain) {
      const profile = profileFor(p.id);
      if (fencedGet(profile, request.fenceSnapshot)) { cancelled = true; break; }
      /* 熔断闸门 */
      const market = request.instrument ? request.instrument.market : "global";
      const bkey = mktBreakerKey(p.id, request.capability, market, profile);
      const g = breaker.gate(bkey);
      /* gate 放行的是半开探针、而本候选在发起前就退出时，把探针槽位还回去（不计失败、不升冷却）；
       * 否则该键会一直停在 probeBusy，直到熔断器的探针租期兜底（services/01）。 */
      const dropProbe = () => { if (g.probe) breaker.releaseProbe(bkey); };
      /* 诊断探测绕过熔断 OPEN 与 quota 暂停（这正是它的用途）；auth 冻结与限流冻结不绕过。 */
      const probeBypass = !!request.probe && (g.detail === "circuit-open" || g.detail === "quota-paused");
      if (!g.allowed && !probeBypass) {
        lastErr = mktErr("unavailable", "provider unavailable", { detail: g.detail || "circuit-open" });
        if (g.retryAt != null) lastErr.retryAt = g.retryAt;
        if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        continue;
      }
      /* 凭据 */
      const needsCred = !!(p.manifest && p.manifest.authType && p.manifest.authType !== "none");
      const cred = needsCred ? credentialGet(profile) : null;
      if (needsCred && !cred) {
        lastErr = mktErr("unconfigured", "credential missing for " + profile);
        if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        dropProbe();
        continue;
      }
      /* 预算（先看余量；发起才计数） */
      if (!budget.hasHeadroom(p.id, request.capability)) {
        lastErr = mktErr("budget", "local daily budget reached");
        if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        dropProbe();
        continue;
      }
      /* deadline：剩余不足以完成一个最小请求 → 不超发 */
      const remaining = request.deadlineAt - now();
      if (remaining < SVC_MIN_REQUEST_MS) {
        lastErr = mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" });
        dropProbe();
        break;
      }
      /* 并发闸（全局 4 / 单源 2） */
      await gates.acquire(p.id, request.priority);
      const afterWait = request.deadlineAt - now();
      if (fencedGet(profile, request.fenceSnapshot) || (request.signal && request.signal.aborted)) {
        gates.release(p.id);
        dropProbe();
        cancelled = true;
        break;
      }
      if (afterWait < SVC_MIN_REQUEST_MS) {
        gates.release(p.id);
        dropProbe();
        lastErr = mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" });
        if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        break;
      }
      /* 游标绑定：news 游标只回给绑定的 provider；绑定缺失（跨源/跨代/跨 feed）一律首屏
       * （契约分册 §3：旧草案把金十游标喂给东财 sortEnd 是真 bug，类型上禁止）。 */
      const cursorBound = !!(request.cursorBinding && request.cursorBinding.providerId === p.id);
      const reqForProvider = request.params && request.params.cursor != null && !cursorBound
        ? Object.assign({}, request.params, { cursor: null })
        : request.params;
      /* 所有权自证（架构分册 §5.4）：被取代的旧 owner 不再发请求——按 cancelled 结算（与 fence 同一条出口），
       * 不计预算、不计熔断。 */
      if (typeof env.upstreamAllowed === "function" && !env.upstreamAllowed()) {
        gates.release(p.id);
        dropProbe();
        cancelled = true;
        break;
      }
      budget.count(p.id, request.capability);   // 发起即计（失败也计）
      metrics.counters.upstreamRequests++;
      const call = {
        transport: env.transportGet(),
        signal: request.signal || null,
        deadlineMs: Math.min(MKT_LIMITS.requestMs, afterWait),
        now: now(),
        credential: cred,
        profile,
      };
      const t0 = now();
      try {
        const payload = await p.execute({
          capability: request.capability,
          instrumentId: request.instrumentId || null,
          instrument: request.instrument || null,
          instrumentIds: request.instrumentIds || null,
          params: reqForProvider || {},
        }, call);
        metrics.recordLatency(Math.max(0, now() - t0));
        if (validate) validate(request.capability, payload, request);   // 漂移 → invalid_data（瞬败）
        breaker.recordSuccess(bkey);
        gates.release(p.id);
        return { ok: true, payload, providerId: p.id, fallbackFrom };
      } catch (e) {
        gates.release(p.id);
        const err = e instanceof MarketError ? e : mktErr("network", "provider failed");
        if (err.code === "cancelled" || (request.signal && request.signal.aborted)) {
          breaker.recordInconclusive(bkey);
          cancelled = true;
          lastErr = err.code === "cancelled" ? err : mktErr("cancelled");
          break;
        }
        if (err.code === "timeout") breaker.recordInconclusive(bkey);
        else breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });
        if (err.code === "rate_limit" && err.retryAt == null && err.retryAfterMs != null) {
          err.retryAt = now() + err.retryAfterMs;   // 结果里的 retryAt 回传（总纲 §7）
        }
        if (SVC_TRANSIENT_CODES.indexOf(err.code) >= 0) metrics.counters.failures++;
        lastErr = err;
        if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        /* unsupported/parse 等继续下一候选；cancelled 已 break */
        if (err.code === "unsupported") continue;
      }
    }
    /* 链尾：budget 静默让位不可用时并入 unavailable（契约分册 §7），detail 保留区分。 */
    let finalErr = lastErr || mktErr("unavailable", "all candidates failed");
    if (finalErr.code === "budget") finalErr = mktErr("unavailable", "local budget exhausted", { detail: "budget" });
    return { ok: false, cancelled, fallbackFrom, error: finalErr };
  }

  return { run, chainFor };
}
