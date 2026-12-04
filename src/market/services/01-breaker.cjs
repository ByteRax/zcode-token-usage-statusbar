/* services/01-breaker.cjs —— 三态熔断（移植 DSA CircuitBreaker，键扩维）。
 * 键 = (providerId, capability, market, credentialProfile)。
 * 状态机：CLOSED --连续 3 次瞬时失败--> OPEN --冷却到期--> 放行单探针 --探针成功(计第 1 次
 * 有效结果)--> PROBING --再 1 次有效结果（稳定期共 2 次）--> CLOSED；探针或 PROBING 任何
 * 失败/超时/取消 --> OPEN（冷却继续按阶梯增长）。
 * 瞬时失败 = timeout/network/http/parse/invalid_data；unsupported/unconfigured/budget/
 * cancelled 不计；auth/quota/rate_limit 走各自冻结。
 * 冷却 60s 起，每次开闸 ×2 上限 30min，加有界抖动 jitter()×0.1×cooldown（测试注入 0 复现）。
 * 半开探针有租期（probeLeaseMs）：gate 放行探针后路由器提前退出又不回写时，超期重新放行探针——
 * 不计失败、不升冷却（那不是数据源的错）；路由器在 gate 之后的提前退出路径另会主动 releaseProbe。
 * auth 冻结到凭据变更；quota 暂停到明确恢复（无自动换日解锁）；rate_limit 冻结到
 * Retry-After（缺省 60s），到期自动回 CLOSED 并清计数。 */
"use strict";

const SVC_TRANSIENT_CODES = ["timeout", "network", "http", "parse", "invalid_data"];

function mktBreakerKey(providerId, capability, market, profile) {
  return providerId + "|" + capability + "|" + (market || "global") + "|" + (profile || "anon");
}

function mktCreateBreaker(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const jitter = opts && typeof opts.jitter === "function" ? opts.jitter : Math.random;
  const states = new Map();

  function st(key) {
    let v = states.get(key);
    if (!v) {
      v = { state: "closed", failures: 0, cooldownMs: 0, openUntil: 0, probe: false, probeAt: 0, stable: 0, freeze: null, freezeUntil: 0 };
      states.set(key, v);
    }
    return v;
  }

  function resetToClosed(v) {
    v.state = "closed"; v.failures = 0; v.stable = 0; v.probe = false; v.probeAt = 0; v.openUntil = 0;
    v.cooldownMs = 0;
  }

  function toOpen(v) {
    v.cooldownMs = v.cooldownMs
      ? Math.min(MKT_LIMITS.breaker.cooldownMaxMs, v.cooldownMs * 2)
      : MKT_LIMITS.breaker.cooldownBaseMs;
    let cd = v.cooldownMs;
    const j = jitter();
    if (j > 0) cd = Math.round(cd * (1 + j * MKT_LIMITS.breaker.jitterFraction));
    v.state = "open";
    v.openUntil = now() + cd;
    v.probe = false;
    v.stable = 0;
    v.failures = 0;
  }

  /* 请求闸门：返回 {allowed:true, probe?} 或 {allowed:false, detail, openUntil?, retryAt?} */
  function gate(key) {
    const v = st(key);
    const t = now();
    if (v.freeze === "auth") return { allowed: false, detail: "auth-frozen" };
    if (v.freeze === "quota") return { allowed: false, detail: "quota-paused" };
    if (v.freeze === "rate") {
      if (t < v.freezeUntil) return { allowed: false, detail: "rate-limit", retryAt: v.freezeUntil };
      v.freeze = null; v.freezeUntil = 0; v.failures = 0;   // 到期自动回 CLOSED 计数清零
    }
    if (v.state === "open") {
      if (t < v.openUntil) return { allowed: false, detail: "circuit-open", openUntil: v.openUntil };
      v.state = "probing"; v.probe = true; v.probeAt = t; v.stable = 0;   // HALF_OPEN 只放行一个探针
      return { allowed: true, probe: true };
    }
    if (v.state === "probing") {
      if (v.probe) {
        /* 探针在途 → 其余请求不并发探测。探针租期：放行后超过 probeLeaseMs 仍没有回写，说明路由器在 gate 与
         * record 之间提前退出且没归还槽位（实测会永久 probeBusy）——按「探针丢失」处理：不计失败、不升冷却，
         * 直接重新放行一个探针。 */
        if (t - v.probeAt < MKT_LIMITS.breaker.probeLeaseMs) return { allowed: false, detail: "circuit-open", probeBusy: true };
        v.probeAt = t; v.stable = 0;
        return { allowed: true, probe: true, probeLost: true };
      }
      /* 探针已成功（稳定期）→ 放行常规请求（其结果计第 2 次有效结果，成功即 CLOSED、失败回 OPEN）。 */
      return { allowed: true };
    }
    return { allowed: true };
  }

  /* 路由器在 gate 放行探针之后、发起之前就退出（凭据缺失 / 预算 / deadline / 取消 / 所有权自证不过）：把探针
   * 槽位还回去——不计失败、不升冷却，回到「冷却已到期的 OPEN」，下一次 gate 重新放行一个探针。 */
  function releaseProbe(key) {
    const v = st(key);
    if (v.state !== "probing" || !v.probe) return false;
    v.state = "open"; v.openUntil = now(); v.probe = false; v.stable = 0;
    return true;
  }

  function recordSuccess(key) {
    const v = st(key);
    if (v.state === "probing") {
      v.stable++;          // 探针成功计第 1 次有效结果
      v.probe = false;     // 稳定期放行常规请求
      if (v.stable >= 2) resetToClosed(v);   // 再 1 次有效结果（共 2 次）→ CLOSED
      return;
    }
    resetToClosed(v);
  }

  function recordFailure(key, code, extra) {
    const v = st(key);
    if (code === "auth") { v.freeze = "auth"; v.probe = false; v.state = "closed"; v.failures = 0; return; }
    if (code === "quota") { v.freeze = "quota"; v.probe = false; v.state = "closed"; v.failures = 0; return; }
    if (code === "rate_limit") {
      const wait = extra && extra.retryAfterMs != null ? Math.max(0, extra.retryAfterMs) : MKT_LIMITS.rateLimitDefaultMs;
      v.freeze = "rate"; v.freezeUntil = now() + wait; v.probe = false;
      return;
    }
    if (SVC_TRANSIENT_CODES.indexOf(code) < 0) return;   // unsupported/unconfigured/budget/cancelled 不计
    if (v.state === "probing") { toOpen(v); return; }    // 稳定期失败 → OPEN（冷却阶梯继续）
    v.failures++;
    if (v.failures >= MKT_LIMITS.breaker.failureThreshold) toOpen(v);
  }

  /* 超时/取消在稳定期的转回 OPEN（DSA record_inconclusive 语义）。 */
  function recordInconclusive(key) {
    const v = st(key);
    if (v.state === "probing") toOpen(v);
  }

  /* 凭据变更 / probe 动作：解除该凭据档的 auth/quota 冻结。 */
  function resumeProfile(profile) {
    const suffix = "|" + (profile || "anon");
    for (const [key, v] of states) {
      if (key.endsWith(suffix) && (v.freeze === "auth" || v.freeze === "quota")) {
        v.freeze = null; v.freezeUntil = 0;
      }
    }
  }

  function clear() { states.clear(); }

  function snapshotFor(key) {
    const v = states.get(key);
    if (!v) return { state: "closed", openUntil: null, halfOpenProbe: false, freeze: null };
    return {
      state: v.freeze === "auth" ? "frozen-auth" : v.freeze === "quota" ? "frozen-quota" : v.freeze === "rate" ? "frozen-rate" : v.state,
      openUntil: v.state === "open" && v.openUntil > now() ? v.openUntil : null,
      halfOpenProbe: v.probe,
      freeze: v.freeze,
    };
  }

  /* 键以 prefix 开头的全部状态快照（只读，不建状态）。熔断键带 market 维之后，健康快照按
   * (providerId, capability) 聚合要跨市场看。 */
  function snapshotsWithPrefix(prefix) {
    const out = [];
    for (const key of states.keys()) if (key.indexOf(prefix) === 0) out.push(snapshotFor(key));
    return out;
  }

  return { gate, recordSuccess, recordFailure, recordInconclusive, releaseProbe, resumeProfile, clear, snapshotFor, snapshotsWithPrefix };
}
