/* services/06-metrics.cjs —— 计数与延迟分位（有界环形样本 256），health() 投影。
 * 零样本 → null（明确「无数据」，不用 0 冒充）；不落盘。 */
"use strict";

function mktCreateMetrics(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const capacity = MKT_LIMITS.latencySamples;
  const ring = new Float64Array(capacity);
  let ringN = 0;
  let ringPos = 0;
  /* ADR D22：providerExecutions = adapter execute 次数（只进诊断）；httpAttempts = 真实出网
   * HTTP 次数（含重定向跳、翻页、协议握手，预算同口径）；queueFull = 队列硬上限拒绝次数。 */
  const counters = { queries: 0, upstreamRequests: 0, cacheHits: 0, failures: 0, inflight: 0, queued: 0, providerExecutions: 0, httpAttempts: 0, queueFull: 0 };

  function recordLatency(ms) {
    ring[ringPos] = ms;
    ringPos = (ringPos + 1) % capacity;
    if (ringN < capacity) ringN++;
  }

  /* 最近值优先：环形覆盖后旧样本自然淘汰。 */
  function percentiles() {
    if (ringN === 0) return { p50Ms: null, p95Ms: null, samples: 0 };
    const arr = [];
    for (let i = 0; i < ringN; i++) arr.push(ring[i]);
    arr.sort((a, b) => a - b);
    return {
      p50Ms: arr[Math.floor((arr.length - 1) * 0.5)],
      p95Ms: arr[Math.floor((arr.length - 1) * 0.95)],
      samples: arr.length,
    };
  }

  return {
    counters,
    recordLatency,
    percentiles,
    updatedAt: now,
  };
}
