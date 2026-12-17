/* tests/market-dc-service.test.cjs —— A05：disclosure.list 通用有界分页列表服务（契约 §3 dataCenter 形状）。
 * 全离线：deps.run 注入假路由器（请求可断言、结果可控），夹具字段名与冒烟样本一致。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "providers", "services"],
  expose: ["mktCreateDisclosureService", "mktErr", "MarketError", "SVC_DC_ENUM", "SVC_DC_IMPLEMENTED", "SVC_DC_ROW_MAP", "PROV_DC_LISTS", "MKT_QUERY_PARAMS", "svcDcDefaultDate"],
});

/* 假路由器：记录每次 run 的请求形态，按 responder 回 {ok, payload|error, providerId, fallbackFrom}。 */
function fakeRun(responder) {
  const state = { requests: [] };
  const run = (request) => {
    state.requests.push(request);
    return Promise.resolve().then(() => responder(request, state.requests.length));
  };
  run.state = state;
  return run;
}

/* provider 出口的白名单行（services/09 映射表的输入形态）。 */
function lhbSrcRow(over) {
  return Object.assign({
    SECUCODE: "600072.SH", SECURITY_CODE: 600072, SECURITY_NAME_ABBR: "样本股一", TRADE_DATE: "2026-12-15",
    MARKET: "上海主板", CLOSE_PRICE: 12.34, CHANGE_RATE: 10.01, TURNOVERRATE: 5.6, FREE_MARKET_CAP: 12300000000,
    BILLBOARD_DEAL_AMT: 250000000, BILLBOARD_BUY_AMT: 180000000, BILLBOARD_SELL_AMT: 70000000,
    BILLBOARD_NET_AMT: 110000000, DEAL_AMOUNT_RATIO: 11.2, EXPLANATION: "日涨幅偏离值达7%的证券",
    BUY_SEAT_NEW: "机构专用", SELL_SEAT_NEW: "样本证券营业部",
  }, over || {});
}

function dazongSrcRow(over) {
  return Object.assign({
    SECUCODE: "000001.SZ", SECURITY_CODE: 1, SECURITY_NAME_ABBR: "样本股二", SECURITY_TYPE: "A股", TRADE_DATE: "2026-12-15",
    DEAL_PRICE: 11.5, DEAL_VOLUME: 2000000, DEAL_AMT: 23000000, PREMIUM_RATIO: -1.2,
    BUYER_NAME: "买方样本席位", SELLER_NAME: "卖方样本席位", CLOSE_PRICE: 11.63, CHANGE_RATE: -0.6,
  }, over || {});
}

function okRouted(payload) {
  return { ok: true, payload, providerId: "eastmoney-data", fallbackFrom: [] };
}

test("信封形状：{list,date,rows,page{offset,limit,total},sources,coverage}（契约 §3 dataCenter）", async () => {
  const run = fakeRun(() => okRouted({ list: "lhb", date: "2026-12-15", rows: [lhbSrcRow()], total: 85, pages: 17 }));
  const svc = m.mktCreateDisclosureService({ run });
  const res = await svc.list({ list: "lhb", date: "2026-12-15", limit: 5, offset: 0 });
  assert.equal(res.ok, true);
  assert.equal(res.list, "lhb");
  assert.equal(res.date, "2026-12-15");
  assert.deepEqual(res.page, { offset: 0, limit: 5, total: 85 });
  assert.deepEqual(res.sources, ["eastmoney-data"]);
  assert.deepEqual(res.coverage, { lists: ["lhb", "dazong"] });   // 覆盖口径＝已实现子列表，不冒充全 8 类
  assert.equal(res.rows.length, 1);
  assert.equal(run.state.requests.length, 1);
  assert.deepEqual(run.state.requests[0].params, { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 });
});

test("lhb 行归一映射表：逐字段重命名，缺失字段 null", async () => {
  const run = fakeRun(() => okRouted({ rows: [lhbSrcRow(), lhbSrcRow({ EXPLANATION: undefined, TURNOVERRATE: undefined, SELL_SEAT_NEW: undefined })], total: 85 }));
  const svc = m.mktCreateDisclosureService({ run });
  const res = await svc.list({ list: "lhb", date: "2026-12-15", limit: 20, offset: 0 });
  assert.deepEqual(res.rows[0], {
    code: "600072.SH", market: "上海主板", name: "样本股一", date: "2026-12-15",
    close: 12.34, changeRate: 10.01, turnoverRate: 5.6, freeCap: 12300000000,
    dealAmt: 250000000, buyAmt: 180000000, sellAmt: 70000000, netAmt: 110000000,
    dealRatio: 11.2, reason: "日涨幅偏离值达7%的证券", buySeat: "机构专用", sellSeat: "样本证券营业部",
  });
  assert.deepEqual(res.rows[1], {
    code: "600072.SH", market: "上海主板", name: "样本股一", date: "2026-12-15",
    close: 12.34, changeRate: 10.01, turnoverRate: null, freeCap: 12300000000,
    dealAmt: 250000000, buyAmt: 180000000, sellAmt: 70000000, netAmt: 110000000,
    dealRatio: 11.2, reason: null, buySeat: "机构专用", sellSeat: null,
  });
});

test("dazong 行归一映射表：大宗字段（价格/成交量额/溢价率/买卖席位）", async () => {
  const run = fakeRun(() => okRouted({ rows: [dazongSrcRow()], total: 312 }));
  const svc = m.mktCreateDisclosureService({ run });
  const res = await svc.list({ list: "dazong", date: "2026-12-15", limit: 20, offset: 0 });
  assert.deepEqual(res.rows[0], {
    code: "000001.SZ", name: "样本股二", type: "A股", date: "2026-12-15",
    price: 11.5, volume: 2000000, amount: 23000000, premiumRatio: -1.2,
    buyer: "买方样本席位", seller: "卖方样本席位", close: 11.63, changeRate: -0.6,
  });
});

test("假日期 → invalid（invalid_data + detail:date，桥层映射 invalid-input），零路由调用", async () => {
  for (const date of ["20261215", "2026-1-2", "2026-02-30"]) {   // 2026-02-30 会被 Date.UTC 悄悄滚日，双查拦下
    const run = fakeRun(() => okRouted({ rows: [], total: 0 }));
    const svc = m.mktCreateDisclosureService({ run });
    const res = await svc.list({ list: "lhb", date, limit: 5, offset: 0 });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "invalid_data");                 // 引擎 16 码表内，不新造 invalid_input
    assert.equal(res.error.detail, "date");
    assert.equal(run.state.requests.length, 0);
  }
});

test("缺 date → 解「最近已收盘的 SSE 交易日」（契约 §3 date?），信封与路由入参都带解出日期", async () => {
  const run = fakeRun(() => okRouted({ rows: [], total: 0 }));
  const svc = m.mktCreateDisclosureService({ run });
  // 2026-12-17（周四）盘中 10:30 → 上一交易日 2026-12-16（龙虎榜按日披露，盘中查当天必空）
  const r1 = await svc.list({ list: "lhb", limit: 5, offset: 0 }, { nowMs: Date.UTC(2026, 11, 17, 2, 30) });
  assert.equal(r1.ok, true);
  assert.equal(r1.date, "2026-12-16");
  assert.equal(run.state.requests[0].params.date, "2026-12-16");
  // 收盘线后（15:00 CN）→ 当天
  const r2 = await svc.list({ list: "lhb" }, { nowMs: Date.UTC(2026, 11, 17, 7, 0) });
  assert.equal(r2.date, "2026-12-17");
  // 周六 → 周五；国庆长假首日 → 9-30；春节连休首日（周一）→ 2-13（连休表 2-16..2-20、2-23 全跳）
  const cases = [
    [Date.UTC(2026, 11, 19, 4, 0), "2026-12-18"],
    [Date.UTC(2026, 9, 1, 4, 0), "2026-09-30"],
    [Date.UTC(2026, 1, 23, 2, 0), "2026-02-13"],
  ];
  for (const [nowMs, want] of cases) {
    const r = await svc.list({ list: "dazong" }, { nowMs });
    assert.equal(r.date, want, "nowMs=" + nowMs);
    assert.equal(run.state.requests[run.state.requests.length - 1].params.date, want);
  }
});

test("svcDcDefaultDate 边界：14:59 仍是上一交易日、15:00 起算当天；非法/超界钟面回空串", async () => {
  assert.equal(m.svcDcDefaultDate(Date.UTC(2026, 11, 17, 6, 59)), "2026-12-16");
  assert.equal(m.svcDcDefaultDate(Date.UTC(2026, 11, 17, 7, 0)), "2026-12-17");
  assert.equal(m.svcDcDefaultDate(Date.UTC(2026, 11, 20, 0, 0)), "2026-12-18");   // 周日 → 周五
  assert.equal(m.svcDcDefaultDate(1e16), "");   // 超出 JS 可表示日期，Intl 抛错 → 解不出，不硬猜
});

test("未知 list → invalid（detail:list）；缺 list 同罚，零路由调用", async () => {
  for (const list of [undefined, "", "bogus", "LHB"]) {
    const run = fakeRun(() => okRouted({ rows: [], total: 0 }));
    const svc = m.mktCreateDisclosureService({ run });
    const res = await svc.list({ list, date: "2026-12-15", limit: 5, offset: 0 });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "invalid_data");
    assert.equal(res.error.detail, "list");
    assert.equal(run.state.requests.length, 0);
  }
});

test("枚举内未实现子列表（rzrq）放行路由：unsupported 原样透传不改写", async () => {
  const run = fakeRun(() => ({ ok: false, error: m.mktErr("unsupported", "eastmoney-data: list not implemented"), fallbackFrom: ["eastmoney-data"] }));
  const svc = m.mktCreateDisclosureService({ run });
  const res = await svc.list({ list: "rzrq", date: "2026-12-15", limit: 5, offset: 0 });
  assert.equal(run.state.requests.length, 1);                     // 不在服务层谎报，交给路由层
  assert.equal(run.state.requests[0].params.list, "rzrq");
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "unsupported");                    // code 不改写
  assert.deepEqual(res.fallbackFrom, ["eastmoney-data"]);
});

test("limit/offset 钳制：超限钳到 1..50 / 0..10000，非法值回缺省，不报错", async () => {
  const run = fakeRun(() => okRouted({ rows: [], total: 0 }));
  const svc = m.mktCreateDisclosureService({ run });
  await svc.list({ list: "lhb", date: "2026-12-15", limit: 200, offset: -10 });
  assert.deepEqual(run.state.requests[0].params, { list: "lhb", date: "2026-12-15", limit: 50, offset: 0 });
  await svc.list({ list: "lhb", date: "2026-12-15", limit: undefined, offset: 100000 });
  assert.deepEqual(run.state.requests[1].params, { list: "lhb", date: "2026-12-15", limit: 20, offset: 10000 });
  await svc.list({ list: "lhb", date: "2026-12-15", limit: "x", offset: "x" });
  assert.deepEqual(run.state.requests[2].params, { list: "lhb", date: "2026-12-15", limit: 20, offset: 0 });
});

test("大 total 不拉全量：687699 行只取一页，page.total 只读上游 count", async () => {
  const run = fakeRun(() => okRouted({ rows: [dazongSrcRow()], total: 687699, pages: 137540 }));
  const svc = m.mktCreateDisclosureService({ run });
  const res = await svc.list({ list: "dazong", date: "2026-12-15", limit: 20, offset: 40 });
  assert.equal(run.state.requests.length, 1);                     // 一页一请求，绝不翻页拉全量
  assert.deepEqual(run.state.requests[0].params, { list: "dazong", date: "2026-12-15", limit: 20, offset: 40 });
  assert.deepEqual(res.page, { offset: 40, limit: 20, total: 687699 });
});

test("单子列表失败独立信封：路由失败 ok:false + 原 error，失败信封不带半份 rows", async () => {
  const run = fakeRun(() => ({ ok: false, error: m.mktErr("unavailable", "all candidates failed"), fallbackFrom: [] }));
  const svc = m.mktCreateDisclosureService({ run });
  const res = await svc.list({ list: "lhb", date: "2026-12-15", limit: 5, offset: 0 });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "unavailable");
  assert.equal(res.rows, undefined);                              // 失败信封不带半份 rows
});

test("run 抛 MarketError 原样透传；抛普通错误归 network", async () => {
  const runA = fakeRun(() => { throw m.mktErr("timeout", "router timeout"); });
  const svcA = m.mktCreateDisclosureService({ run: runA });
  const resA = await svcA.list({ list: "lhb", date: "2026-12-15", limit: 5, offset: 0 });
  assert.equal(resA.ok, false);
  assert.equal(resA.error.code, "timeout");

  const runB = fakeRun(() => { throw new Error("boom"); });
  const svcB = m.mktCreateDisclosureService({ run: runB });
  const resB = await svcB.list({ list: "lhb", date: "2026-12-15", limit: 5, offset: 0 });
  assert.equal(resB.ok, false);
  assert.equal(resB.error.code, "network");

  const runC = fakeRun(() => Promise.reject(m.mktErr("cancelled")));
  const svcC = m.mktCreateDisclosureService({ run: runC });
  const resC = await svcC.list({ list: "lhb", date: "2026-12-15", limit: 5, offset: 0 });
  assert.equal(resC.ok, false);
  assert.equal(resC.error.code, "cancelled");
});

test("构造缺 deps.run → unconfigured（装配错误不静默）", () => {
  assert.throws(() => m.mktCreateDisclosureService({}), (e) => e.code === "unconfigured");
  assert.throws(() => m.mktCreateDisclosureService(), (e) => e.code === "unconfigured");
});

test("冻结表一致性：服务枚举＝契约白名单枚举；行映射字段 ⊆ provider 白名单；两表只含实现子列表", () => {
  assert.deepEqual(m.SVC_DC_ENUM, m.MKT_QUERY_PARAMS["disclosure.list"].list.values);   // 与 core 冻结枚举同源
  assert.deepEqual(m.SVC_DC_IMPLEMENTED, ["lhb", "dazong"]);
  for (const lk of m.SVC_DC_IMPLEMENTED) {
    const whitelist = m.PROV_DC_LISTS[lk].fields;
    for (const k of Object.keys(m.SVC_DC_ROW_MAP[lk])) {
      assert.ok(whitelist.indexOf(m.SVC_DC_ROW_MAP[lk][k]) >= 0, lk + "." + k + " → " + m.SVC_DC_ROW_MAP[lk][k] + " 必须在 provider 白名单内");
    }
  }
});
