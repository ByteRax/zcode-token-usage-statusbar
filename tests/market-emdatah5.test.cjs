/* tests/market-emdatah5.test.cjs —— 加固轮：东财牛熊风向标源适配器（LF-065 涨跌家数 / LF-070 热点主题）
 * 与 services/10-breadth 切片钳制。全离线：夹具按 P3 受控冒烟真样本构造
 * （goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-updown.txt /
 * emdatah5-hottheme.txt / emdatah5-robots.txt——字段名与值一致，FieldName 按已知六字段补全截断尾巴），
 * 零真实网络。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "providers", "services"],
  expose: ["mktEmdatah5Create", "mktCreateBreadth", "MarketError", "mktErr", "MKT_QUERY_PARAMS"],
});

const prov = m.mktEmdatah5Create([]);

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
    now: Date.UTC(2026, 11, 16, 8, 20, 0),
    credential: null, profile: "anon",
  }, extra || {});
}

/* P3 真样本（emdatah5-updown.txt head400 逐字段一致）。 */
function updownSample(over) {
  const row = Object.assign({
    time: "2026-12-16 16:12:03", up: 1416, down: 3698, t: 34, tn: 32, b: 34,
    rn5: 93, rn1: 2273, rp1: 2458, rp5: 595, rp10: 87, rn01: 1298, r0: 479, rp01: 700,
  }, over || {});
  return [row];
}

/* P3 真样本（emdatah5-hottheme.txt；FieldName 冒烟采样截断——按 Data 行与上游渲染代码确证的六字段补全）。 */
function hotthemeSample(over) {
  return [Object.assign({
    Data: [
      { CategoryCode: "007003015", CategoryName: "锦江系", CZDF: "3.85627793584843", SecurityCode: "600650", SecurityName: "锦江在线", SZDF: "9.98" },
      { CategoryCode: "007003052", CategoryName: "航天科工集团", CZDF: "2.69602373333835", SecurityCode: "600501", SecurityName: "航天晨光", SZDF: "9.88" },
    ],
    TableName: "RptBullBearBellwhether", TotalPage: 2, ConsumeMSecond: 0, SplitSymbol: "|",
    FieldName: "CategoryCode,CategoryName,CZDF,SecurityCode,SecurityName,SZDF",
  }, over || {})];
}

/* P3 真样本（emdatah5-robots.txt head）：host 无 robots 时的 HTML 错误页（Content-Type text/html）。 */
const ROBOTS_404_HTML = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><html xmlns="http://www.w3.org/1999/xhtml"><head><meta http-equiv="Content-Type" content="text/html; charset=gb2312"/><title>404 - page not found</title></head><body></body></html>';

const UPDOWN_URL = "https://emdatah5.eastmoney.com/dc/NXFXB/GetUpDownData";
const HOTTHEME_URL = "https://emdatah5.eastmoney.com/dc/NXFXB/GetHotTheme";
const EXPECTED_ASOF = Date.UTC(2026, 11, 16, 8, 12, 3);   // 2026-12-16 16:12:03 北京 → 08:12:03Z

test("manifest：只声明 market.breadth / market.hotTheme 两能力（全局、无 instrumentIds），准入与缓存口径如实", () => {
  assert.equal(prov.id, "eastmoney-emdatah5");
  assert.equal(prov.manifest.admission, "APPROVED");
  assert.equal(prov.manifest.authType, "none");
  assert.equal(prov.manifest.cachePolicy.persist, false);
  assert.deepEqual(prov.manifest.capabilities.map((c) => c.capability).sort(), ["market.breadth", "market.hotTheme"]);
  for (const c of prov.manifest.capabilities) {
    assert.equal(c.instrumentIds, null, "全局快照能力不挂资产目录");
  }
  assert.equal(prov.declares("market.breadth", null), true);
  assert.equal(prov.declares("market.hotTheme", null), true);
  assert.equal(prov.declares("quote.latest", null), false);
  assert.equal(prov.declares("sector.list", null), false);
  assert.equal(prov.declares("disclosure.list", null), false);
});

test("breadth 正向（P3 真样本）：URL 冻结、up/down 数字、asOf 北京→epoch、冻结 null 位、t/tn/b/rn*/rp* 不透传", async () => {
  const net = fakeNet(() => ({ statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" }, bytes: Buffer.from(JSON.stringify(updownSample()), "utf8") }));
  const out = await prov.execute({ capability: "market.breadth", instrumentId: null, params: { market: "CN" } }, call(net));
  assert.equal(net.state.requests.length, 1);
  assert.equal(net.state.requests[0].url, UPDOWN_URL);
  assert.equal(out.up, 1416);
  assert.equal(out.down, 3698);
  assert.equal(out.flat, null, "flat 无总数依据恒 null");
  assert.equal(out.limitUp, null, "涨跌停家数语义未解恒 null（不冒充）");
  assert.equal(out.limitDown, null);
  assert.equal(out.amountTotal, null);
  assert.equal(out.asOf, EXPECTED_ASOF);
  assert.ok(out.coverage && /t\/tn\/b\/rn\*\/rp\* 字段语义未解/.test(out.coverage.note) && /不冒充涨跌停家数/.test(out.coverage.note), "coverage.note 写明语义未解");
  assert.deepEqual(Object.keys(out).sort(),
    ["amountTotal", "asOf", "coverage", "down", "flat", "limitDown", "limitUp", "up"], "载荷即契约块形状，白名单外字段（t/rn1/rp01…）一律不透传");
});

test("hotTheme 正向（P3 真样本）：URL 冻结、行白名单重命名、SZDF 数值化、信封字段不透传、asOf null", async () => {
  const net = fakeNet(() => ({ statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" }, bytes: Buffer.from(JSON.stringify(hotthemeSample()), "utf8") }));
  const out = await prov.execute({ capability: "market.hotTheme", instrumentId: null, params: {} }, call(net));
  assert.equal(net.state.requests.length, 1);
  assert.equal(net.state.requests[0].url, HOTTHEME_URL);
  assert.deepEqual(out.rows, [
    { categoryCode: "007003015", categoryName: "锦江系", changePercent: 3.85627793584843, securityCode: "600650", securityName: "锦江在线", szdf: 9.98 },
    { categoryCode: "007003052", categoryName: "航天科工集团", changePercent: 2.69602373333835, securityCode: "600501", securityName: "航天晨光", szdf: 9.88 },
  ]);
  assert.equal(out.asOf, null, "端点无机器可读时刻：asOf 如实 null");
  assert.deepEqual(Object.keys(out).sort(), ["asOf", "rows"], "TableName/TotalPage/ConsumeMSecond/SplitSymbol/FieldName 不透传");
});

test("HTML 错误页（host 无 robots 的 404 页同款）→ parse，两能力同罚（响应体不是 JSON 数组）", async () => {
  for (const capability of ["market.breadth", "market.hotTheme"]) {
    const net = fakeNet(() => ({ statusCode: 200, headers: { "content-type": "text/html" }, bytes: Buffer.from(ROBOTS_404_HTML, "utf8") }));
    await assert.rejects(
      prov.execute({ capability, instrumentId: null, params: {} }, call(net)),
      (e) => {
        assert.ok(e instanceof m.MarketError);
        assert.equal(e.code, "parse");
        return true;
      },
    );
  }
});

test("顶层信封 fail-closed：非数组 / 空数组 / [0] 非对象 → parse", async () => {
  for (const body of [{ nope: 1 }, [], [null], ["str"]]) {
    const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(body), "utf8") }));
    await assert.rejects(prov.execute({ capability: "market.breadth", instrumentId: null, params: {} }, call(net)), (e) => e.code === "parse");
  }
});

test("breadth 数值白名单 fail-closed：up/down 非数值、time 缺失/乱串/滚日 → parse 整体", async () => {
  const cases = [
    updownSample({ up: "abc" }),
    updownSample({ down: undefined }),
    updownSample({ time: undefined }),
    updownSample({ time: "2026-12-16T16:12:03Z" }),      // 形态漂移（ISO 串）不猜
    updownSample({ time: "2026-02-30 10:00:00" }),       // Date.UTC 滚日拒绝
    updownSample({ time: "2026-12-16 24:12:03" }),       // 越界时刻拒绝
  ];
  for (const body of cases) {
    const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(body), "utf8") }));
    await assert.rejects(prov.execute({ capability: "market.breadth", instrumentId: null, params: {} }, call(net)), (e) => e.code === "parse");
  }
  /* 数值串合法（该接口族数字以字符串发布是常态，CZDF 同款）：up:"1416" → 1416 */
  const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(updownSample({ up: "1416" })), "utf8") }));
  const out = await prov.execute({ capability: "market.breadth", instrumentId: null, params: {} }, call(net));
  assert.equal(out.up, 1416);
});

test("hotTheme 行作废：关键字段缺或非数值 → 该行丢弃不连坐；SZDF 非数值 → null（冻结语义 数字|null）", async () => {
  const data = [
    { CategoryCode: "C1", CategoryName: "样一", CZDF: "abc", SecurityCode: "600650", SecurityName: "锦江在线", SZDF: "9.98" },   // CZDF 非数值 → 行作废
    { CategoryCode: "C2", CategoryName: "", CZDF: "1.0", SecurityCode: "600650", SecurityName: "锦江在线" },                     // 空名 → 行作废
    { CategoryName: "样三", CZDF: "1.0", SecurityCode: "600650", SecurityName: "锦江在线" },                                     // 缺码 → 行作废
    { CategoryCode: "C4", CategoryName: "样四", CZDF: "1.5", SecurityCode: "600501", SecurityName: "航天晨光", SZDF: "x" },      // SZDF 垃圾 → null（合法行）
    { CategoryCode: "C5", CategoryName: "样五", CZDF: 2.5, SecurityCode: "600501", SecurityName: "航天晨光" },                   // 缺 SZDF → null
  ];
  const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(hotthemeSample({ Data: data })), "utf8") }));
  const out = await prov.execute({ capability: "market.hotTheme", instrumentId: null, params: {} }, call(net));
  assert.deepEqual(out.rows, [
    { categoryCode: "C4", categoryName: "样四", changePercent: 1.5, securityCode: "600501", securityName: "航天晨光", szdf: null },
    { categoryCode: "C5", categoryName: "样五", changePercent: 2.5, securityCode: "600501", securityName: "航天晨光", szdf: null },
  ]);
});

test("hotTheme 整体 fail-closed：Data 非数组 / Data 空 / 全行作废 → parse", async () => {
  for (const over of [{ Data: null }, { Data: "x" }, { Data: [] }, { Data: [{ CategoryCode: "C1" }] }]) {
    const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(hotthemeSample(over)), "utf8") }));
    await assert.rejects(prov.execute({ capability: "market.hotTheme", instrumentId: null, params: {} }, call(net)), (e) => e.code === "parse");
  }
});

test("未声明能力 → unsupported 且零请求；传输失败 → network（与 parse 分轨）", async () => {
  const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: Buffer.from("[]", "utf8") }));
  await assert.rejects(prov.execute({ capability: "sector.list", instrumentId: null, params: {} }, call(net)), (e) => e.code === "unsupported");
  assert.equal(net.state.requests.length, 0, "未声明能力不出网");
  const boom = fakeNet(() => { throw new Error("connection reset"); });
  await assert.rejects(prov.execute({ capability: "market.breadth", instrumentId: null, params: {} }, call(boom)), (e) => e.code === "network");
});

/* ============================== services/10-breadth：切片与钳制 ============================== */

/* 假管线：记录每次 query 的 (capability, request)，按 responder 回 MarketResult 形状。 */
function fakeQuery(responder) {
  const state = { requests: [] };
  const query = (capability, request) => {
    state.requests.push({ capability, request });
    return Promise.resolve().then(() => responder(capability, request, state.requests.length));
  };
  query.state = state;
  return query;
}

function routedOk(data) {
  return { data, source: { providerId: "eastmoney-emdatah5", fallbackFrom: [] },
    timing: { fetchedAt: 1700000000000, providerTimestamp: data.asOf == null ? 1700000000000 : data.asOf, tradingDate: null },
    quality: { status: "ok", freshness: "live" }, error: null };
}

function hotRows(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({ categoryCode: "C" + i, categoryName: "样" + i, changePercent: i + 0.5, securityCode: "60065" + (i % 10), securityName: "股" + i, szdf: null });
  }
  return rows;
}

test("服务 hotTheme 切片与 limit 钳制：缺省 20、超限钳 50、下界钳 1、非数回缺省；全量一次取回不按 limit 出网", async () => {
  const q = fakeQuery(() => routedOk({ rows: hotRows(60), asOf: null }));
  const svc = m.mktCreateBreadth({ now: () => 1700000000000, generation: () => 7, query: q });
  const dflt = await svc.hotTheme({});
  assert.deepEqual(q.state.requests[0], { capability: "market.hotTheme", request: { instrumentId: null, params: {} } }, "上游无分页参数：全量一次取回");
  assert.equal(dflt.ok, true);
  assert.equal(dflt.rows.length, 20, "缺省 20");
  assert.equal((await svc.hotTheme({ limit: 200 })).rows.length, 50, "超限钳 50");
  assert.equal((await svc.hotTheme({ limit: 0 })).rows.length, 1, "下界钳 1");
  assert.equal((await svc.hotTheme({ limit: "x" })).rows.length, 20, "非数回缺省");
  assert.equal((await svc.hotTheme({ limit: 2 })).rows.length, 2, "切片 [0, limit)");
  assert.equal((await svc.hotTheme({ limit: 2 })).rows[0].categoryCode, "C0", "切片自首行起");
  assert.equal(dflt.generation, 7);
  assert.equal(dflt.source.providerId, "eastmoney-emdatah5");
  assert.equal(dflt.asOf, null);
});

test("服务 hotTheme 行数少于 limit：全量返回不补位；rows 形状垃圾 → unavailable（fail-closed）", async () => {
  const q = fakeQuery(() => routedOk({ rows: hotRows(3), asOf: null }));
  const svc = m.mktCreateBreadth({ now: () => 1700000000000, query: q });
  assert.equal((await svc.hotTheme({ limit: 50 })).rows.length, 3);
  const bad = fakeQuery(() => routedOk({ rows: "x", asOf: null }));
  const svcBad = m.mktCreateBreadth({ now: () => 1700000000000, query: bad });
  const res = await svcBad.hotTheme({});
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "unavailable");
});

test("服务 breadth：契约块形状透传 + 六元信封；非 CN unsupported 零请求", async () => {
  const q = fakeQuery(() => routedOk({ up: 1416, down: 3698, flat: null, limitUp: null, limitDown: null, amountTotal: null, asOf: EXPECTED_ASOF, coverage: { note: "n" } }));
  const svc = m.mktCreateBreadth({ now: () => 1700000000000, generation: () => 3, query: q });
  const res = await svc.breadth({});
  assert.deepEqual(q.state.requests[0], { capability: "market.breadth", request: { instrumentId: null, params: { market: "CN" } } }, "缺省 CN 入管线");
  assert.equal(res.ok, true);
  assert.deepEqual(
    { up: res.up, down: res.down, flat: res.flat, limitUp: res.limitUp, limitDown: res.limitDown, amountTotal: res.amountTotal, asOf: res.asOf, coverage: res.coverage },
    { up: 1416, down: 3698, flat: null, limitUp: null, limitDown: null, amountTotal: null, asOf: EXPECTED_ASOF, coverage: { note: "n" } },
  );
  for (const market of ["US", "HK", "cn"]) {
    const q2 = fakeQuery(() => routedOk({}));
    const svc2 = m.mktCreateBreadth({ now: () => 1700000000000, query: q2 });
    const r2 = await svc2.breadth({ market });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, "unsupported", "在册只 CN");
    assert.equal(q2.state.requests.length, 0, "非 CN 零请求");
  }
});

test("服务：路由失败原错误透传（code 不改写）+ fallbackFrom；query 抛错分轨（MarketError 原样 / 普通错误 network）；缺 deps.query unconfigured", async () => {
  const run = m.mktErr("timeout", "router timeout");
  const q1 = fakeQuery(() => { throw run; });
  const svc1 = m.mktCreateBreadth({ now: () => 1700000000000, query: q1 });
  const r1 = await svc1.breadth({});
  assert.equal(r1.ok, false);
  assert.equal(r1.error.code, "timeout");

  const q2 = fakeQuery(() => Promise.reject(m.mktErr("cancelled")));
  const svc2 = m.mktCreateBreadth({ now: () => 1700000000000, query: q2 });
  assert.equal((await svc2.hotTheme({})).error.code, "cancelled");

  const q3 = fakeQuery(() => { throw new Error("boom"); });
  const svc3 = m.mktCreateBreadth({ now: () => 1700000000000, query: q3 });
  assert.equal((await svc3.breadth({})).error.code, "network");

  const q4 = fakeQuery(() => ({ data: null, error: { code: "unavailable", message: "all candidates failed" }, fallbackFrom: ["eastmoney-emdatah5"] }));
  const svc4 = m.mktCreateBreadth({ now: () => 1700000000000, query: q4 });
  const r4 = await svc4.hotTheme({});
  assert.equal(r4.ok, false);
  assert.equal(r4.error.code, "unavailable");
  assert.deepEqual(r4.fallbackFrom, ["eastmoney-emdatah5"]);

  assert.throws(() => m.mktCreateBreadth({}), (e) => e.code === "unconfigured");
  assert.throws(() => m.mktCreateBreadth(), (e) => e.code === "unconfigured");
});

test("冻结表一致性：market.hotTheme 参数白名单与契约同源（limit int 1..50）", () => {
  const spec = m.MKT_QUERY_PARAMS["market.hotTheme"];
  assert.deepEqual(Object.keys(spec), ["limit"]);
  assert.equal(spec.limit.type, "int");
  assert.equal(spec.limit.min, 1);
  assert.equal(spec.limit.max, 50);
  assert.deepEqual(Object.keys(m.MKT_QUERY_PARAMS["market.breadth"]), ["market"]);
});
