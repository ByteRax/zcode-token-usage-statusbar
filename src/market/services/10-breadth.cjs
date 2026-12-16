/* services/10-breadth.cjs —— 市场广度/热点主题服务层（加固轮 LF-065 / LF-070，emdatah5 波）。
 * 数据流同 sectors（08）：入参校验 → deps.query（facade 注入的原始管线，路由器/预算/熔断一个不绕）
 * → 载荷透传（provider 已按冻结语义投影，这里只做信封归一）。本层零出网。
 * breadth：单次查询包装——market 枚举在册只 CN（缺省 CN；非 CN unsupported 零请求）；
 * flat/limitUp/limitDown/amountTotal 由 provider 冻结为 null（语义未解不冒充），这里原样透传。
 * hotTheme：单次查询 + rows 本地切片——上游无分页参数证据（services 快照缺失，不猜页参）；
 * limit 钳 1..50 缺省 20，切片 [0, limit)。asOf 透传（hotTheme 上游无时刻 → null）。
 * 错误码不新造：入参不合法 invalid_data / unsupported + detail；上游失败原错误透传（code 不改写）。 */
"use strict";

const SVC_BR_MARKET = "CN";
const SVC_BR_LIMIT_MAX = 50;         // 引擎 market.hotTheme 参数上限（MKT_QUERY_PARAMS 同表）

function mktCreateBreadth(env) {
  if (!env || typeof env.query !== "function") {
    throw mktErr("unconfigured", "breadth: deps.query required");
  }
  const now = env.now;
  const generationOf = typeof env.generation === "function" ? env.generation
    : (env.generation == null ? () => null : () => env.generation);

  /* 整数钳取：非有限数回缺省（钳制不报错）。 */
  function clampInt(v, lo, hi, dflt) {
    const n = Math.floor(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }
  /* MarketResult → 薄信封（挂载投影消费 source/timing/quality/error）。 */
  function metaOf(routed) {
    return {
      source: routed && routed.source ? routed.source : { providerId: null, fallbackFrom: [] },
      timing: routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null },
      quality: routed && routed.quality ? routed.quality : null,
      generation: generationOf(),
    };
  }
  function failOf(routed, fallbackMessage) {
    return {
      ok: false,
      error: routed && routed.error ? routed.error : mktErr("unavailable", fallbackMessage || "breadth: no data"),
      fallbackFrom: routed && Array.isArray(routed.fallbackFrom) ? routed.fallbackFrom.slice() : [],
    };
  }

  /* 全市场广度（契约 §3 market 分节 breadthMarket 块形状；CN 唯一在册市场）。 */
  async function breadth(q) {
    const query_ = q == null ? {} : q;
    const market = typeof query_.market === "string" && query_.market !== "" ? query_.market : SVC_BR_MARKET;
    if (market !== SVC_BR_MARKET) {
      return { ok: false, fallbackFrom: [],
        error: mktErr("unsupported", "breadth: only CN in registry", { detail: "market-not-available" }) };
    }
    let routed;
    try {
      routed = await env.query("market.breadth", { instrumentId: null, params: { market } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "breadth: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || typeof routed.data !== "object") {
      return failOf(routed);
    }
    return Object.assign({
      ok: true,
      up: routed.data.up,
      down: routed.data.down,
      flat: routed.data.flat == null ? null : routed.data.flat,
      limitUp: routed.data.limitUp == null ? null : routed.data.limitUp,
      limitDown: routed.data.limitDown == null ? null : routed.data.limitDown,
      amountTotal: routed.data.amountTotal == null ? null : routed.data.amountTotal,
      asOf: routed.data.asOf == null ? null : routed.data.asOf,
      coverage: routed.data.coverage == null ? null : routed.data.coverage,
    }, metaOf(routed));
  }

  /* 热点主题（LF-070）：全量行一次取回，limit 切片在本地（不同 limit 不互命中由 facade 缓存键保证）。 */
  async function hotTheme(q) {
    const query_ = q == null ? {} : q;
    const limit = clampInt(query_.limit, 1, SVC_BR_LIMIT_MAX, 20);
    let routed;
    try {
      routed = await env.query("market.hotTheme", { instrumentId: null, params: {} });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "breadth: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.rows)) {
      return failOf(routed);
    }
    return Object.assign({
      ok: true,
      rows: routed.data.rows.slice(0, limit),
      asOf: routed.data.asOf == null ? null : routed.data.asOf,
    }, metaOf(routed));
  }

  return { breadth, hotTheme };
}
