/* services/07-funds.cjs —— 基金服务层（LeekFund 契约 §3 funds 分节的数据面）。
 * 批量 nav 归一：instrumentIds（fund:CN:xxxxxx）→ 逐项独立六元信封（data/source/timing/quality/
 * error/generation）——输入序交付（ADR D20 同口径）；单只失败不连坐：某只取不到只让自己的信封
 * 带 error，其余照常交付（失败原因优先取 provider 逐项 failures，缺了才落到整批 routed.error）。
 * 基金行缓存放现有 L2（fundamental 桶、键 fundnav|<instrumentId>、TTL=MKT_TTL.fundNavMs=6h）：
 * 复用 mktCreateCache 的字节记账与逐出，不新建机制；预算/熔断/并发闸都在 query 下面的路由器，
 * 本层零出网。query 返回的 routed.data 形状与 provider payload 冻结一致：
 * { navs:[FundNav…], failures:[{instrumentId, code, message}] }（16-tiantian-fund 的 fund.nav.latest）。
 * 非基金 ID（fund:CN: 前缀之外的形态）逐项 unsupported，不发查询。
 * 历史净值（A7，fund.nav.history）：history(id, from, to)——from/to 必填且 YYYY-MM-DD 真日期、
 * 跨度 ≤3 年（契约 §2；超出 → invalid_data + detail）；L2 键 fundhistory|<id>|<from>|<to>（6h TTL，
 * 手动刷新 bypassCache 绕 TTL 不绕闸）。分页拉取在 provider（lsjz 自最新页倒序），这里做窗口裁剪
 * （from/to 在服务层裁）＋按观察日去重＋升序归一（契约「按观察日去重升序；缺口如实不插值」）。
 * env.queryOne 是「带任意 params 的原始管线查询」（facade 注入，同 env.query 的闸面）。 */
"use strict";

const SVC_FUND_NAV_BUCKET = "fundamental";       // 现有 L2 桶复用：披露类数据与基本面快照同桶不同键
const SVC_FUND_NAV_KEY = "fundnav|";
const SVC_FUND_HIST_KEY = "fundhistory|";
const SVC_FUND_HIST_SPAN_MAX_DAYS = 1096;        // 3 年（3×365＋闰日余量）；契约「跨度≤3年」的裁决线

function mktCreateFunds(env) {
  const now = env.now;
  const query = env.query;                       // (capability, request) → 六元信封（facade.query 同形）
  const queryOne = env.queryOne;                 // (capability, request) → 同上；params 原样透传（history 用）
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

  /* 历史净值：from/to 必填（YYYY-MM-DD 真日期）、跨度 ≤3 年；返回单信封
   * { data:{instrumentId, from, to, rows:[{date, unitNav, accumulatedNav, dailyReturn}]}, …六元 }。 */
  async function history(instrumentId, from, to, opts) {
    const skipCache = opts != null && opts.bypassCache === true;
    const id = typeof instrumentId === "string" ? instrumentId : "";
    const fail = (code, message, detail) => navEnvelope(id, null, { providerId: null },
      { fetchedAt: now(), providerTimestamp: null }, { status: "unavailable", freshness: "unknown" },
      Object.assign({ code, message, retryAt: null }, detail != null ? { detail } : {}));
    if (!mktFundCodeOf(id)) return fail("unsupported", "fund history: not a fund instrument");
    const f = mktFundDateOf(from);
    if (!f) return fail("invalid_data", "fund history: invalid from", "from");
    const t = mktFundDateOf(to);
    if (!t) return fail("invalid_data", "fund history: invalid to", "to");
    if (f > t) return fail("invalid_data", "fund history: from after to", "span");
    if ((Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10))) -
      Date.UTC(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1, Number(f.slice(8, 10)))) / 86400e3 > SVC_FUND_HIST_SPAN_MAX_DAYS) {
      return fail("invalid_data", "fund history: span over 3y", "span");
    }
    const key = SVC_FUND_HIST_KEY + id + "|" + f + "|" + t;
    if (!skipCache) {
      const hit = cache.get(SVC_FUND_NAV_BUCKET, key, MKT_TTL.fundNavMs);
      if (hit) {
        return navEnvelope(id, hit.value.data, { providerId: hit.value.providerId }, hit.value.timing,
          { status: hit.value.status, freshness: hit.value.freshness }, null);
      }
    }
    const routed = await queryOne("fund.nav.history", { instrumentId: null, params: { instrumentId: id, from: f, to: t } });
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.rows)) {
      const err = routed && routed.error ? routed.error : null;
      return navEnvelope(id, null,
        routed && routed.source ? routed.source : { providerId: null },
        routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null },
        { status: "unavailable", freshness: "unknown" },
        err ? { code: err.code, message: err.message, retryAt: err.retryAt }
          : { code: "unavailable", message: "fund history: no rows", retryAt: null });
    }
    /* 窗口裁剪（from/to 在服务层裁，纵深防御：provider 已裁）＋按观察日去重（保先到值，跨页重叠位
     * 不被后到覆盖）＋升序（契约 §2「按观察日去重升序；缺口如实不插值」）。 */
    const byDate = new Map();
    for (const row of routed.data.rows) {
      if (!row || typeof row.date !== "string" || !mktFundDateOf(row.date)) continue;   // 垃圾行丢弃
      if (row.date < f || row.date > t) continue;
      if (byDate.has(row.date)) continue;
      byDate.set(row.date, { date: row.date, unitNav: row.unitNav == null ? null : row.unitNav,
        accumulatedNav: row.accumulatedNav == null ? null : row.accumulatedNav,
        dailyReturn: row.dailyReturn == null ? null : row.dailyReturn });
    }
    const rows = Array.from(byDate.keys()).sort().map((d) => byDate.get(d));
    const data = { instrumentId: id, from: f, to: t, rows };
    const timing = routed.timing || { fetchedAt: now(), providerTimestamp: null };
    const freshness = mktFreshnessOf(timing.providerTimestamp, timing.fetchedAt);
    cache.set(SVC_FUND_NAV_BUCKET, key,
      { data, timing, providerId: routed.source && routed.source.providerId, status: "ok", missing: [], freshness },
      timing.fetchedAt);
    return navEnvelope(id, data, routed.source, timing, { status: "ok", freshness }, null);
  }

  return { navLatest, history };
}
