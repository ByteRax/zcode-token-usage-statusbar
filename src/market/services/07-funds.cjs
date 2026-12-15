/* services/07-funds.cjs —— 基金服务层（LeekFund 契约 §3 funds 分节的数据面）。
 * 批量 nav 归一：instrumentIds（fund:CN:xxxxxx）→ 逐项独立六元信封（data/source/timing/quality/
 * error/generation）——输入序交付（ADR D20 同口径）；单只失败不连坐：某只取不到只让自己的信封
 * 带 error，其余照常交付（失败原因优先取 provider 逐项 failures，缺了才落到整批 routed.error）。
 * 基金行缓存放现有 L2（fundamental 桶、键 fundnav|<instrumentId>、TTL=MKT_TTL.fundNavMs=6h）：
 * 复用 mktCreateCache 的字节记账与逐出，不新建机制；预算/熔断/并发闸都在 query 下面的路由器，
 * 本层零出网。query 返回的 routed.data 形状与 provider payload 冻结一致：
 * { navs:[FundNav…], failures:[{instrumentId, code, message}] }（16-tiantian-fund 的 fund.nav.latest）。
 * 非基金 ID（fund:CN: 前缀之外的形态）逐项 unsupported，不发查询。 */
"use strict";

const SVC_FUND_NAV_BUCKET = "fundamental";       // 现有 L2 桶复用：披露类数据与基本面快照同桶不同键
const SVC_FUND_NAV_KEY = "fundnav|";

function mktCreateFunds(env) {
  const now = env.now;
  const query = env.query;                       // (capability, request) → 六元信封（facade.query 同形）
  const cache = env.cache;                       // mktCreateCache 实例（L2 + last-good 复用）
  const generationOf = typeof env.generation === "function" ? env.generation
    : (env.generation == null ? () => null : () => env.generation);

  function navEnvelope(id, data, src, timing, quality, error) {
    return mktMakeResult(data, {
      source: src,
      timing,
      quality,
      error,
      generation: generationOf(),
    });
  }

  /* 批量净值：返回与 instrumentIds 等长的信封数组（输入序逐项，绝不整批坍缩成一个错误）。
   * opts.bypassCache（M2 装配）：手动刷新绕 L2（不绕预算/熔断）——跳过逐项缓存读、直接合并缺项
   * 走一次原始批量查询；成功行照常回写缓存。 */
  async function navLatest(instrumentIds, opts) {
    const skipCache = opts != null && opts.bypassCache === true;
    const ids = Array.isArray(instrumentIds) ? instrumentIds.filter((x) => typeof x === "string" && x !== "") : [];
    if (!ids.length) {
      return [navEnvelope(null, null, { providerId: null }, { fetchedAt: now(), providerTimestamp: null },
        { status: "unavailable", freshness: "unknown" }, { code: "invalid_data", message: "fund nav: instrumentIds required", retryAt: null })];
    }
    const out = new Array(ids.length);
    const missingIdx = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!mktFundCodeOf(id)) {
        out[i] = navEnvelope(id, null, { providerId: null }, { fetchedAt: now(), providerTimestamp: null },
          { status: "unavailable", freshness: "unknown" }, { code: "unsupported", message: "fund nav: not a fund instrument", retryAt: null });
        continue;
      }
      if (!skipCache) {
        const hit = cache.get(SVC_FUND_NAV_BUCKET, SVC_FUND_NAV_KEY + id, MKT_TTL.fundNavMs);
        if (hit) {
          out[i] = navEnvelope(id, hit.value.data, { providerId: hit.value.providerId }, hit.value.timing,
            { status: hit.value.status, freshness: hit.value.freshness }, null);
          continue;
        }
      }
      missingIdx.push(i);
    }
    if (missingIdx.length) {
      const routed = await query("fund.nav.latest", { instrumentIds: missingIdx.map((i) => ids[i]) });
      const routedSrc = routed && routed.source ? routed.source : { providerId: null, fallbackFrom: [] };
      const routedTiming = routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null };
      const byId = new Map();
      const navsArr = routed && routed.data && Array.isArray(routed.data.navs) ? routed.data.navs : [];
      for (const nav of navsArr) {
        if (nav && typeof nav.instrumentId === "string") byId.set(nav.instrumentId, nav);
      }
      const failById = new Map();
      const failArr = routed && routed.data && Array.isArray(routed.data.failures) ? routed.data.failures : [];
      for (const f of failArr) {
        if (f && typeof f.instrumentId === "string") failById.set(f.instrumentId, f);
      }
      for (const i of missingIdx) {
        const id = ids[i];
        const nav = byId.get(id);
        if (nav) {
          const freshness = mktFreshnessOf(routedTiming.providerTimestamp, routedTiming.fetchedAt);
          cache.set(SVC_FUND_NAV_BUCKET, SVC_FUND_NAV_KEY + id,
            { data: nav, timing: routedTiming, providerId: routedSrc.providerId, status: "ok", missing: [], freshness },
            routedTiming.fetchedAt);
          out[i] = navEnvelope(id, nav, routedSrc, routedTiming, { status: "ok", freshness }, null);
          continue;
        }
        const f = failById.get(id);
        const err = f ? { code: f.code, message: f.message, retryAt: null }
          : routed && routed.error ? { code: routed.error.code, message: routed.error.message, retryAt: routed.error.retryAt }
            : { code: "unavailable", message: "fund nav: no row", retryAt: null };
        out[i] = navEnvelope(id, null, routedSrc, routedTiming, { status: "unavailable", freshness: "unknown" }, err);
      }
    }
    return out;
  }

  return { navLatest };
}
