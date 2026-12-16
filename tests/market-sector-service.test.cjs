"use strict";
/* 板块服务层离线用例（services/08-sectors.cjs，工作包 A7）：契约 §3 sectors/sectorDetail 形状。
 * 全离线：env.query 注入假管线（请求可断言、结果可控）——taxonomy 写死 SINA、type 只认 industry
 * （concept/region 如实 unsupported 不冒充）、members 分页钳制与形状透传、上游失败原错误透传。
 * 排序口径：contract §3 sectors 的 sort 是分节入参、引擎 sector.list 参数白名单无 sort——排序在
 * 挂载投影做（extension-market sectionSectors 对全量排序后切片），本服务交全量 ≤100 行。 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "providers", "services"],
  expose: ["mktCreateSectorsService", "mktErr", "MarketError"],
});

const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);

/* 假管线：记录每次查询，按 responder 回 MarketResult 形状（runPipeline 出口同形）。 */
function fakeQuery(responder) {
  const state = { queries: [] };
  const query = (capability, request) => {
    state.queries.push(Object.assign({ capability }, request));
    return Promise.resolve().then(() => responder(capability, request, state.queries.length));
  };
  query.state = state;
  return query;
}
function okRouted(data) {
  return { data, source: { providerId: "sina-boards", fallbackFrom: [] },
    timing: { fetchedAt: NOW, providerTimestamp: null, tradingDate: null },
    quality: { status: "ok", freshness: "live" }, error: null, generation: 1 };
}
function sbItem(id, name, pct) {
  return { sectorId: id, name, changePercent: pct, candidateId: "sector:SINA:" + id, providerSymbols: { "sina-boards": id } };
}

test("[SEC-SVC-01] list：taxonomy 写死 SINA、type 缺省 industry；taxonomies[]/items[]/flow:null；引擎参数面带 taxonomy/type/limit=100", async () => {
  const q = fakeQuery(() => okRouted({ items: [sbItem("hangye_ZA01", "银行", -1.23)] }));
  const svc = m.mktCreateSectorsService({ now: () => NOW, query: q, generation: () => 1 });
  const res = await svc.list({});
  assert.equal(res.ok, true);
  assert.equal(res.taxonomy, "SINA");
  assert.equal(res.type, "industry");
  assert.deepEqual(res.taxonomies, [{ taxonomy: "SINA", name: "新浪行业", types: ["industry"], available: true }]);
  assert.equal(res.flow, null, "flow 块位恒 null（无在册流源，不造数）");
  assert.deepEqual(res.items, [sbItem("hangye_ZA01", "银行", -1.23)], "行透传（候选形状原样）");
  assert.deepEqual(q.state.queries[0].params, { taxonomy: "SINA", type: "industry", offset: 0, limit: 100 });
  assert.equal(q.state.queries[0].instrumentId, null);
  assert.deepEqual(res.source, { providerId: "sina-boards", fallbackFrom: [] });
});

test("[SEC-SVC-02] list：type concept/region 虽是契约枚举但在册源只覆盖 industry → unsupported（不拿行业行冒充）", async () => {
  const q = fakeQuery(() => okRouted({ items: [] }));
  const svc = m.mktCreateSectorsService({ now: () => NOW, query: q, generation: () => 1 });
  for (const type of ["concept", "region"]) {
    const res = await svc.list({ type });
    assert.equal(res.ok, false, type);
    assert.equal(res.error instanceof m.MarketError && res.error.code, "unsupported", type + " → unsupported 零出网");
  }
  assert.equal(q.state.queries.length, 0, "unsupported 不触管线零出网");
});

test("[SEC-SVC-03] list：上游失败原错误透传（code 不改写）+fallbackFrom 带出", async () => {
  const q = fakeQuery(() => ({ data: null, source: { providerId: null, fallbackFrom: [] },
    timing: { fetchedAt: NOW, providerTimestamp: null }, quality: { status: "unavailable" },
    error: m.mktErr("rate_limit", "blocked") }));
  const svc = m.mktCreateSectorsService({ now: () => NOW, query: q, generation: () => 1 });
  const res = await svc.list({});
  assert.equal(res.ok, false);
  assert.equal(res.error instanceof m.MarketError && res.error.code, "rate_limit", "原错误透传");
});

test("[SEC-SVC-04] members：instrumentId 必须 sector:SINA:<node>（否则 invalid_data+detail）；offset/limit 钳制；行/asOf/page 透传", async () => {
  const q = fakeQuery(() => okRouted({ rows: [{ symbol: "SZ100001", name: "样本股", trade: 10.5, changePercent: 1.2,
    turnoverRatio: 2.5, mktCap: 1230000, nmc: 1000000, code: "100001", weight: null }], hasMore: true, total: null }));
  const svc = m.mktCreateSectorsService({ now: () => NOW, query: q, generation: () => 1 });
  const bad = await svc.members({ instrumentId: "sector:THS:881101" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error instanceof m.MarketError && bad.error.code, "invalid_data");
  assert.equal(bad.error.detail, "instrumentId", "形态错 → invalid-input, detail:instrumentId（挂载映射）");
  const bad2 = await svc.members({});
  assert.equal(bad2.ok, false);
  const res = await svc.members({ instrumentId: "sector:SINA:hangye_ZA01", offset: 5000, limit: 999 });
  assert.equal(res.ok, true);
  assert.deepEqual(q.state.queries[0].params, { instrumentId: "sector:SINA:hangye_ZA01", offset: 5000, limit: 100 }, "limit 钳 100（引擎参数面上限）");
  assert.equal(res.instrumentId, "sector:SINA:hangye_ZA01");
  assert.equal(res.taxonomy, "SINA");
  assert.equal(res.sectorId, "hangye_ZA01");
  assert.equal(res.asOf, NOW, "asOf 回退取数时刻（providerTimestamp 为 null 的快照语义）");
  assert.equal(res.rows[0].weight, null, "权重位 null 如实");
  assert.deepEqual(res.page, { offset: 5000, limit: 100, total: null }, "上游无 total：null 不冒充");
  assert.equal(res.hasMore, true);
  const clampNeg = await svc.members({ instrumentId: "sector:SINA:hangye_ZA01", offset: -5, limit: 0 });
  assert.deepEqual(q.state.queries[1].params, { instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 1 }, "负/零钳到边界（offset 0 / limit 下限 1，与 disclosure 同式）");
  assert.equal(clampNeg.ok, true);
  await svc.members({ instrumentId: "sector:SINA:hangye_ZA01" });
  assert.deepEqual(q.state.queries[2].params, { instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 20 }, "缺省 offset 0 / limit 20");
});

test("[SEC-SVC-05] members：node 不存在（unavailable+unknown-node）原样透传；形状垃圾（无 rows）按 unavailable 收场", async () => {
  const q = fakeQuery(() => ({ data: null, source: { providerId: "sina-boards", fallbackFrom: [] },
    timing: { fetchedAt: NOW, providerTimestamp: null }, quality: { status: "unavailable" },
    error: m.mktErr("unavailable", "sina-boards members: node not found or empty", { detail: "unknown-node" }) }));
  const svc = m.mktCreateSectorsService({ now: () => NOW, query: q, generation: () => 1 });
  const res = await svc.members({ instrumentId: "sector:SINA:hangye_NOPE", offset: 0, limit: 20 });
  assert.equal(res.ok, false);
  assert.equal(res.error instanceof m.MarketError && res.error.code, "unavailable");
  assert.equal(res.error.detail, "unknown-node", "detail 透传（挂载错误码面如实）");
  const q2 = fakeQuery(() => okRouted({ unexpected: true }));
  const svc2 = m.mktCreateSectorsService({ now: () => NOW, query: q2, generation: () => 1 });
  const res2 = await svc2.members({ instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 20 });
  assert.equal(res2.ok, false, "无 rows 的形状垃圾不冒充空成分");
});
