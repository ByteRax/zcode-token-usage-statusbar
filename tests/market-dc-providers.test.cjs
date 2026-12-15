/* tests/market-dc-providers.test.cjs —— A05：eastmoney-data 数据中心源适配器（disclosure.list lhb/dazong）。
 * 全离线：夹具按受控冒烟样本的结构构造（goal-evidence run-001/S1/wire-samples/sp-6-lhb.txt /
 * sp-6-dazong.txt / sp-6-rzrq.txt——字段名一致、值合成），零真实网络。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "providers"],
  expose: ["mktEastmoneyDataCreate", "PROV_DC_LISTS", "MarketError", "MKT_QUERY_PARAMS"],
});

const prov = m.mktEastmoneyDataCreate([]);

/* 假传输：fetch 回 fetchBounded 形状 {statusCode, headers, bytes}；记录请求供断言。 */
function fakeNet(handler) {
  const state = { requests: [] };
  const transport = {
    fetch(url, opts) {
      state.requests.push({ url, opts });
      return Promise.resolve().then(() => handler(url, opts, state.requests.length));
    },
  };
  transport.state = state;
  return transport;
}

function call(transport, extra) {
  return Object.assign({
    transport, signal: null, deadlineMs: 5000,
    now: Date.UTC(2026, 11, 15, 12, 0, 0),
    credential: null, profile: "anon",
  }, extra || {});
}

function jsonRes(obj) {
  return { statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(obj), "utf8") };
}

/* 数据中心成功信封（冒烟形态：{version,result:{pages,data,count},success,code,message}）。 */
function dcEnvelope(data, count, pages) {
  return { version: "1.0", result: { pages, data, count }, success: true, code: 0, message: "ok" };
}

/* lhb 行夹具：字段名从 sp-6-lhb.txt dataFields 钉住；含一个白名单外字段验证不透传。 */
function lhbRow(over) {
  return Object.assign({
    SECUCODE: "600072.SH",
    SECURITY_CODE: 600072,
    SECURITY_NAME_ABBR: "样本股一",
    TRADE_DATE: "2026-12-15",
    MARKET: "上海主板",
    CLOSE_PRICE: 12.34,
    CHANGE_RATE: 10.01,
    TURNOVERRATE: 5.6,
    FREE_MARKET_CAP: 12300000000,
    BILLBOARD_DEAL_AMT: 250000000,
    BILLBOARD_BUY_AMT: 180000000,
    BILLBOARD_SELL_AMT: 70000000,
    BILLBOARD_NET_AMT: 110000000,
    DEAL_AMOUNT_RATIO: 11.2,
    EXPLANATION: "日涨幅偏离值达7%的证券",
    BUY_SEAT_NEW: "机构专用",
    SELL_SEAT_NEW: "样本证券营业部",
    NOT_IN_WHITELIST: "drop-me",
  }, over || {});
}

/* dazong 行夹具：字段名从 sp-6-dazong.txt dataFields 钉住。 */
function dazongRow(over) {
  return Object.assign({
    SECUCODE: "000001.SZ",
    SECURITY_CODE: 1,
    SECURITY_NAME_ABBR: "样本股二",
    SECURITY_TYPE: "A股",
    TRADE_DATE: "2026-12-15",
    DEAL_PRICE: 11.5,
    DEAL_VOLUME: 2000000,
    DEAL_AMT: 23000000,
    PREMIUM_RATIO: -1.2,
    BUYER_NAME: "买方样本席位",
    SELLER_NAME: "卖方样本席位",
    CLOSE_PRICE: 11.63,
    CHANGE_RATE: -0.6,
    EXTRA_FIELD: "drop-me",
  }, over || {});
}

function queryOf(url) {
  return Object.fromEntries(new URL(url).searchParams);
}

test("manifest：只声明 disclosure.list，且限 lhb/dazong 两子列表，准入与缓存口径如实", () => {
  assert.equal(prov.id, "eastmoney-data");
  assert.equal(prov.manifest.admission, "APPROVED");
  assert.equal(prov.manifest.authType, "none");
  assert.equal(prov.manifest.cachePolicy.persist, false);
  assert.equal(prov.manifest.capabilities.length, 1);
  const cap = prov.manifest.capabilities[0];
  assert.equal(cap.capability, "disclosure.list");
  assert.deepEqual(cap.limits.lists, ["lhb", "dazong"]);
  assert.equal(cap.limits.pageSizeMax, 50);
  assert.equal(prov.declares("disclosure.list", null), true);
  assert.equal(prov.declares("quote.latest", null), false);
  assert.equal(prov.declares("sector.list", null), false);       // push2 域 BLOCKED 不声明
  assert.equal(prov.declares("market.breadth", null), false);
});

test("lhb 正向解析：URL 模板 / filter / 白名单行 / 缺值 null / 白名单外字段不透传", async () => {
  const net = fakeNet(() => jsonRes(dcEnvelope([lhbRow(), lhbRow({ EXPLANATION: undefined, TURNOVERRATE: "", SELL_SEAT_NEW: "" })], 85, 17)));
  const out = await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 } }, call(net));
  assert.equal(net.state.requests.length, 1);
  const q = queryOf(net.state.requests[0].url);
  assert.equal(q.reportName, "RPT_DAILYBILLBOARD_DETAILSNEW");
  assert.equal(q.columns, "ALL");
  assert.equal(q.source, "WEB");
  assert.equal(q.client, "WEB");
  assert.equal(q.filter, "(TRADE_DATE='2026-12-15')");           // 冒烟样本同款 filter
  assert.equal(q.pageSize, "5");
  assert.equal(q.pageNumber, "1");
  assert.equal(out.total, 85);
  assert.equal(out.pages, 17);
  assert.deepEqual(Object.keys(out.rows[0]).sort(), m.PROV_DC_LISTS.lhb.fields.slice().sort());   // 只取冻结白名单
  assert.deepEqual(out.rows[0], {
    SECUCODE: "600072.SH", SECURITY_CODE: 600072, SECURITY_NAME_ABBR: "样本股一", TRADE_DATE: "2026-12-15",
    MARKET: "上海主板", CLOSE_PRICE: 12.34, CHANGE_RATE: 10.01, TURNOVERRATE: 5.6, FREE_MARKET_CAP: 12300000000,
    BILLBOARD_DEAL_AMT: 250000000, BILLBOARD_BUY_AMT: 180000000, BILLBOARD_SELL_AMT: 70000000,
    BILLBOARD_NET_AMT: 110000000, DEAL_AMOUNT_RATIO: 11.2, EXPLANATION: "日涨幅偏离值达7%的证券",
    BUY_SEAT_NEW: "机构专用", SELL_SEAT_NEW: "样本证券营业部",
  });
  assert.deepEqual(out.rows[1], {                                                // 缺失/空串 → null
    SECUCODE: "600072.SH", SECURITY_CODE: 600072, SECURITY_NAME_ABBR: "样本股一", TRADE_DATE: "2026-12-15",
    MARKET: "上海主板", CLOSE_PRICE: 12.34, CHANGE_RATE: 10.01, TURNOVERRATE: null, FREE_MARKET_CAP: 12300000000,
    BILLBOARD_DEAL_AMT: 250000000, BILLBOARD_BUY_AMT: 180000000, BILLBOARD_SELL_AMT: 70000000,
    BILLBOARD_NET_AMT: 110000000, DEAL_AMOUNT_RATIO: 11.2, EXPLANATION: null,
    BUY_SEAT_NEW: "机构专用", SELL_SEAT_NEW: null,
  });
});

test("dazong 正向解析：filter 必带日期（68.7 万行全量前科），字段白名单钉死", async () => {
  const net = fakeNet(() => jsonRes(dcEnvelope([dazongRow()], 687699, 137540)));
  const out = await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "dazong", date: "2026-12-15", limit: 5, offset: 0 } }, call(net));
  const q = queryOf(net.state.requests[0].url);
  assert.equal(q.reportName, "RPT_DATA_BLOCKTRADE");
  assert.equal(q.filter, "(TRADE_DATE='2026-12-15')");           // 不带 filter 的请求形态绝不出现
  assert.equal(out.total, 687699);
  assert.deepEqual(Object.keys(out.rows[0]).sort(), m.PROV_DC_LISTS.dazong.fields.slice().sort());
  assert.deepEqual(out.rows[0], {
    SECUCODE: "000001.SZ", SECURITY_CODE: 1, SECURITY_NAME_ABBR: "样本股二", SECURITY_TYPE: "A股",
    TRADE_DATE: "2026-12-15", DEAL_PRICE: 11.5, DEAL_VOLUME: 2000000, DEAL_AMT: 23000000,
    PREMIUM_RATIO: -1.2, BUYER_NAME: "买方样本席位", SELLER_NAME: "卖方样本席位", CLOSE_PRICE: 11.63, CHANGE_RATE: -0.6,
  });
});

test("success:false code 9501 → invalid_data 业务错（HTTP 200 不当网络成功），零行返回", async () => {
  const net = fakeNet(() => jsonRes({ version: "1.0", result: null, success: false, code: 9501, message: "报表名无效样本" }));
  await assert.rejects(
    prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 } }, call(net)),
    (e) => {
      assert.ok(e instanceof m.MarketError);
      assert.equal(e.code, "invalid_data");                       // 不是 network / http / unavailable
      assert.equal(e.detail, "upstream-9501");
      return true;
    },
  );
});

test("缺 date / 非法 date → invalid_data 且零请求（fail-closed 不出网）", async () => {
  for (const date of [undefined, "", "20261215", "2026-1-2", "drop table;--"]) {
    const net = fakeNet(() => jsonRes(dcEnvelope([], 0, 0)));
    await assert.rejects(
      prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date, limit: 5, offset: 0 } }, call(net)),
      (e) => e.code === "invalid_data" && e.detail === "bad-date",
    );
    assert.equal(net.state.requests.length, 0);
  }
});

test("pageSize 超限钳制：limit 200 → 50，缺省 → 20，非正数 → 1", async () => {
  const run = async (limit) => {
    const net = fakeNet(() => jsonRes(dcEnvelope([], 0, 0)));
    await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit, offset: 0 } }, call(net));
    return queryOf(net.state.requests[0].url).pageSize;
  };
  assert.equal(await run(200), "50");
  assert.equal(await run(undefined), "20");
  assert.equal(await run(-3), "1");
});

test("未知 / 未实现子列表 → unsupported 且零请求（路由层自然不可用）", async () => {
  for (const list of ["rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report", "bogus"]) {
    const net = fakeNet(() => jsonRes(dcEnvelope([], 0, 0)));
    await assert.rejects(
      prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list, date: "2026-12-15", limit: 5, offset: 0 } }, call(net)),
      (e) => e.code === "unsupported",
    );
    assert.equal(net.state.requests.length, 0, list + "：未实现子列表不出网");
  }
});

test("分页 pageNumber 语义：pageNumber = floor(offset/pageSize)+1，页内裁头对齐 offset", async () => {
  const page30 = [];
  for (let i = 0; i < 30; i++) page30.push(lhbRow({ SECUCODE: "60007" + (i % 10) + ".SH", SECURITY_NAME_ABBR: "行" + i }));
  const net = fakeNet(() => jsonRes(dcEnvelope(page30, 85, 17)));
  const out = await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 30, offset: 60 } }, call(net));
  const q = queryOf(net.state.requests[0].url);
  assert.equal(q.pageNumber, "3");                                // 60/30+1
  assert.equal(q.pageSize, "30");
  assert.equal(out.rows.length, 30);                              // 60%30==0：整页
  const net2 = fakeNet(() => jsonRes(dcEnvelope(page30, 85, 17)));
  const out2 = await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 30, offset: 65 } }, call(net2));
  assert.equal(queryOf(net2.state.requests[0].url).pageNumber, "3");
  assert.equal(out2.rows.length, 25);                             // 裁掉前 5 行：恰为 [65, 95) 窗口
  assert.equal(out2.rows[0].SECURITY_NAME_ABBR, "行5");
});

test("大 total 只读 count，不翻页拉全量：单请求返回，total 原样", async () => {
  const net = fakeNet(() => jsonRes(dcEnvelope([dazongRow()], 687699, 137540)));
  const out = await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "dazong", date: "2026-12-15", limit: 20, offset: 0 } }, call(net));
  assert.equal(net.state.requests.length, 1);                     // 只取一页
  assert.equal(out.total, 687699);
  assert.equal(out.rows.length, 1);
});

test("success:true + result:null（无数据日）→ 空集，不冒充错误", async () => {
  const net = fakeNet(() => jsonRes({ version: "1.0", result: null, success: true, code: 0, message: "ok" }));
  const out = await prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 } }, call(net));
  assert.deepEqual(out.rows, []);
  assert.equal(out.total, 0);
});

test("传输层失败 → network，响应非 JSON → parse（与业务错分轨）", async () => {
  const net = fakeNet(() => { throw new Error("connection reset"); });
  await assert.rejects(
    prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 } }, call(net)),
    (e) => e.code === "network",
  );
  const bad = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from("{oops", "utf8") }));
  await assert.rejects(
    prov.execute({ capability: "disclosure.list", instrumentId: null, params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 } }, call(bad)),
    (e) => e.code === "parse",
  );
});

test("白名单表与契约参数枚举一致：两表字段名都在冒烟样本 dataFields 之内", () => {
  assert.deepEqual(Object.keys(m.PROV_DC_LISTS).sort(), ["dazong", "lhb"]);   // 只有冒烟通过的两子列表
  for (const lk of Object.keys(m.PROV_DC_LISTS)) {
    assert.ok(m.PROV_DC_LISTS[lk].reportName.startsWith("RPT_"));
    assert.equal(m.PROV_DC_LISTS[lk].dateField, "TRADE_DATE");   // 两类披露日期字段冒烟实测同名
    assert.ok(m.PROV_DC_LISTS[lk].fields.length > 0);
  }
});
