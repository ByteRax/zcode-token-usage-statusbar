/* services/08-sectors.cjs —— 板块服务层（LeekFund 契约 §3 sectors / sectorDetail 的数据面，工作包 A7）。
 * taxonomy 写死 SINA（唯一在册源 sina-boards，type industry；概念/地区族未冒烟不接）。
 * 数据流：入参校验 → deps.query（facade 注入的原始管线，路由器/预算/熔断一个不绕）单次查询 →
 * 行形状透传（provider 已按白名单投影，这里只做信封归一与如实字段）。本层零出网。
 * 分工口径：contract §3 sectors 分节的 sort（default/change_desc）是分节入参不是引擎查询参数
 * （MKT_QUERY_PARAMS.sector.list 无 sort 键）——排序在挂载投影做；本服务交全量列表（≤100 行），
 * 分页同理由挂载对全量切片（成分分页 members 则由 provider 按 node+page 拉取，这里透传 page/hasMore）。
 * 错误码不新造：入参不合法 invalid_data + detail（挂载映射 invalid-input）；上游失败原错误透传
 * （code 不改写）。members 的 total 上游不提供 → 恒 null（不数页冒充总数）。 */
"use strict";

const SVC_SEC_TAXONOMY = "SINA";
const SVC_SEC_TYPE = "industry";
const SVC_SEC_TYPES = ["industry", "concept", "region", "all"];
const SVC_SEC_ID_RE = /^sector:SINA:([A-Za-z0-9._-]{1,32})$/;
const SVC_SEC_LIMIT_MAX = 100;       // 引擎 sector.list/sector.members 参数上限（MKT_QUERY_PARAMS 同表）
const SVC_SEC_OFFSET_MAX = 10000;
const SVC_SEC_LIST_FETCH = 100;      // 列表一次全量（行业板块数十个量级，100 上限内）

function mktCreateSectorsService(env) {
  const now = env.now;
  const query = env.query;                       // (capability, request) → MarketResult（runPipeline 同形）
  const generationOf = typeof env.generation === "function" ? env.generation
    : (env.generation == null ? () => null : () => env.generation);

  /* 整数钳取：非有限数回缺省（钳制不报错）。 */
  function clampInt(v, lo, hi, dflt) {
    const n = Math.floor(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }
  function invalid(detail) {
    return { ok: false, error: mktErr("invalid_data", "sectors: invalid " + detail, { detail }) };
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
      error: routed && routed.error ? routed.error : mktErr("unavailable", fallbackMessage || "sectors: no data"),
      fallbackFrom: routed && Array.isArray(routed.fallbackFrom) ? routed.fallbackFrom.slice() : [],
    };
  }

  /* 板块列表：taxonomies[]（在册 taxonomy 及可用性）＋items[]（provider 行透传，含 candidateId/
   * providerSymbols 候选形状）＋flow 独立块位恒 null（sector.flow 无在册源，如实缺席不造数）。
   * type 白名单里 concept/region 虽是契约枚举值，但在册源只覆盖 industry——非 industry 如实
   * unsupported（不拿行业行冒充概念/地区行）。 */
  async function list(q) {
    const query_ = q == null ? {} : q;
    const type = typeof query_.type === "string" && SVC_SEC_TYPES.indexOf(query_.type) >= 0 ? query_.type : SVC_SEC_TYPE;
    if (type !== SVC_SEC_TYPE) {
      return { ok: false, fallbackFrom: [],
        error: mktErr("unsupported", "sectors: only industry in registry", { detail: "type-not-available" }) };
    }
    let routed;
    try {
      routed = await query("sector.list", { instrumentId: null, params: { taxonomy: SVC_SEC_TAXONOMY, type, offset: 0, limit: SVC_SEC_LIST_FETCH } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "sectors: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.items)) return failOf(routed);
    return Object.assign({
      ok: true,
      taxonomy: SVC_SEC_TAXONOMY,
      type,
      taxonomies: [{ taxonomy: SVC_SEC_TAXONOMY, name: "新浪行业", types: [SVC_SEC_TYPE], available: true }],
      items: routed.data.items,
      flow: null,                                  // 行级资金流块位：无源恒 null（契约「flow 独立块或 null」）
    }, metaOf(routed));
  }

  /* 板块成分：instrumentId 必须是 sector:SINA:<nodeId> 形态；分页透传（offset/limit 钳制不报错）；
   * asOf 取引擎 timing（providerTimestamp 为 null 时回退取数时刻——快照语义，同披露先例）。 */
  async function members(q) {
    const query_ = q == null ? {} : q;
    const id = typeof query_.instrumentId === "string" ? query_.instrumentId : "";
    const m = SVC_SEC_ID_RE.exec(id);
    if (!m) return invalid("instrumentId");
    const offset = clampInt(query_.offset, 0, SVC_SEC_OFFSET_MAX, 0);
    const limit = clampInt(query_.limit, 1, SVC_SEC_LIMIT_MAX, 20);
    let routed;
    try {
      routed = await query("sector.members", { instrumentId: null, params: { instrumentId: id, offset, limit } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "sectors: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.rows)) return failOf(routed);
    const timing = routed.timing || { fetchedAt: now(), providerTimestamp: null };
    const asOf = Number.isFinite(timing.providerTimestamp) ? timing.providerTimestamp
      : (Number.isFinite(timing.fetchedAt) ? timing.fetchedAt : now());
    return Object.assign({
      ok: true,
      instrumentId: id,
      taxonomy: SVC_SEC_TAXONOMY,
      sectorId: m[1],
      asOf,
      rows: routed.data.rows,
      page: { offset, limit, total: null },        // 上游无 total：如实 null
      hasMore: routed.data.hasMore === true,
    }, metaOf(routed));
  }

  return { list, members, taxonomy: SVC_SEC_TAXONOMY, idRe: SVC_SEC_ID_RE };
}
