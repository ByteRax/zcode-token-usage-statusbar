"use strict";
/* 基金历史净值离线用例（工作包 A7）：providers/16-tiantian-fund.cjs 的 fund.nav.history
 * （api.fund f10/lsjz，SP-9 冒烟信封）＋ services/07-funds.cjs 的 history（from/to 裁剪、
 * 跨度 ≤3 年、去重升序、L2 键 fundhistory|<id>|<from>|<to>）。
 * 夹具口径：从 S2 冒烟样本脱敏结构摘要构造（goal-evidence run-001/S2/wire-samples2/sp-9*.txt：
 * 信封 topKeys Data/ErrCode/ErrMsg/TotalCount/PageSize/PageIndex，行在 Data.LSJZList、14 字段），
 * 数值合成；全程零联网。覆盖：Referer 头断言、分页合并去重、ErrCode≠0 业务错、空态、
 * provider from/to 停止条件、服务层裁剪/升序/L2。 */
const test = require("node:test");
const assert = require("node:assert/strict");

const { loadMarket } = require("./helpers/market-slices.cjs");

const scope = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: [
    "mktErr", "MarketError", "MKT_LIMITS", "MKT_TTL",
    "mktTiantianFundCreate", "mktCreateFunds", "mktCreateCache", "mktFundCodeOf",
  ],
});

const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const FUND = "fund:CN:000001";

function ok(bytes) {
  return { statusCode: 200, headers: {}, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) };
}
function fakeTransport(routes) {
  const calls = [];
  return {
    calls,
    async fetch(url, opts, call) {
      calls.push({ url, opts: opts || {} });
      for (const r of routes) if (r.test(url)) return r.respond(url);
      throw scope.mktErr("network", "no fixture route for url: " + url);
    },
  };
}
function mkCall(transport) {
  return { now: NOW, credential: null, transport, signal: null, deadlineMs: 30000 };
}
async function errOf(promise) {
  try { await promise; return null; } catch (e) { return e; }
}

/* ---------- lsjz 夹具（结构锚自 sp-9：信封 topKeys＋Data.LSJZList 行字段 FSRQ/DWJZ/LJJZ/JZZZL 等 14 字段） ---------- */
function lsjzRow(dateStr, unit, accum, ret) {
  return { FSRQ: dateStr, DWJZ: unit, LJJZ: accum, JZZZL: ret, SGZT: "2026-12-16", HBJZ: "", FHSP: "",
    JJFE: "", SGZT_2: null, DONGJIAN: "", ACCNAV: accum, UNITNAV: unit, NAVDAILYGROWTHRATE: ret, FSRQ_2: dateStr };
}
function lsjzEnvelope(rows, pageIndex, totalCount) {
  return { TotalCount: totalCount == null ? rows.length : totalCount, PageSize: 49, PageIndex: pageIndex,
    Data: { LSJZList: rows }, ErrCode: 0, ErrMsg: null, Expansion: "1" };
}
/* 生成 n 天的连续日频行（自 endDate 往回），供分页用。 */
function lsjzRowsBack(endIso, n) {
  const rows = [];
  const end = new Date(endIso + "T00:00:00Z");
  for (let i = 0; i < n; i++) {
    const d = new Date(end.getTime() - i * 86400e3).toISOString().slice(0, 10);
    rows.push(lsjzRow(d, "1.2345", "2.8760", "0.12"));
  }
  return rows;
}
function lsjzBody(env) { return ok(JSON.stringify(env)); }
const PAGE_SIZE = 49;

/* ================================================================== provider：lsjz 解析与分页 */
test("[FH-01] fund.nav.history：lsjz 信封解析（FSRQ/DWJZ/LJJZ/JZZZL→观察日行）；Referer 头必带；pageSize=49", async () => {
  const t = fakeTransport([{ test: (u) => u.indexOf("api.fund.eastmoney.com/f10/lsjz") >= 0,
    respond: () => lsjzBody(lsjzEnvelope(lsjzRowsBack("2026-12-15", 3), 1, 3)) }]);
  const p = scope.mktTiantianFundCreate([{}]);
  const res = await p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.ok(t.calls[0].url.indexOf("fundCode=000001") >= 0, "六位代码入 URL");
  assert.ok(t.calls[0].url.indexOf("pageIndex=1") >= 0 && t.calls[0].url.indexOf("pageSize=49") >= 0);
  assert.equal(t.calls[0].opts.headers && t.calls[0].opts.headers.Referer, "https://fundf10.eastmoney.com/",
    "Referer 头＝fundf10（SP-9 实锚：不带上游拒答）");
  assert.equal(res.rows.length, 3);
  assert.deepEqual(res.rows[0], { date: "2026-12-15", unitNav: 1.2345, accumulatedNav: 2.876, dailyReturn: 0.12 },
    "行＝{date,unitNav,accumulatedNav,dailyReturn}（字符串数值归一）");
  assert.equal(res.providerTimestamp, null);
});

test("[FH-02] 货基空串 → null；日期非法/数值垃圾行跳过；整页零合法行且上游有数据 → parse", async () => {
  const rows = [
    { FSRQ: "2026-12-15", DWJZ: "", LJJZ: "", JZZZL: "", SGZT: "", HBJZ: "0.8210", FHSP: "", JJFE: "", DONGJIAN: "", ACCNAV: "", UNITNAV: "", NAVDAILYGROWTHRATE: "", FSRQ_2: "" },
    { FSRQ: "2026-12-14", DWJZ: "垃圾", LJJZ: "1", JZZZL: "1" },
    { FSRQ: "2026-13-40", DWJZ: "1", LJJZ: "1", JZZZL: "1" },
    { FSRQ: "2026-12-11", DWJZ: "1.0000", LJJZ: "1.0000", JZZZL: "0.00" },
  ];
  const t = fakeTransport([{ test: () => true, respond: () => lsjzBody(lsjzEnvelope(rows, 1, 4)) }]);
  const p = scope.mktTiantianFundCreate([{}]);
  const res = await p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } }, mkCall(t));
  assert.deepEqual(res.rows, [
    { date: "2026-12-15", unitNav: null, accumulatedNav: null, dailyReturn: null },
    { date: "2026-12-11", unitNav: 1, accumulatedNav: 1, dailyReturn: 0 },
  ], "空串→null（货基语义）；垃圾行/假日期行跳过不连坐");
});

test("[FH-03] ErrCode≠0 → unavailable(upstream-*)；信封无 ErrCode / Data 非 LSJZList → parse；空序列 → unavailable(empty-series)", async () => {
  const p = scope.mktTiantianFundCreate([{}]);
  let e = await errOf(p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } },
    mkCall(fakeTransport([{ test: () => true, respond: () => lsjzBody({ TotalCount: 0, PageSize: 49, PageIndex: 1, Data: "", ErrCode: 4, ErrMsg: "err" }) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "unavailable", "HTTP 200 业务错不冒充数据");
  assert.equal(e.detail, "upstream-4");
  e = await errOf(p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } },
    mkCall(fakeTransport([{ test: () => true, respond: () => lsjzBody({ Data: { LSJZList: [] } }) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "parse", "信封无 ErrCode → parse");
  e = await errOf(p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } },
    mkCall(fakeTransport([{ test: () => true, respond: () => lsjzBody({ ErrCode: 0, Data: { LSJZList: "x" }, TotalCount: 1, PageSize: 49, PageIndex: 1 }) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "parse", "LSJZList 非数组 → parse");
  e = await errOf(p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } },
    mkCall(fakeTransport([{ test: () => true, respond: () => lsjzBody(lsjzEnvelope([], 1, 0)) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "unavailable", "空序列 → unavailable");
  assert.equal(e.detail, "empty-series");
});

test("[FH-04] 分页：首页满 49 → 续拉页 2；跨页按 FSRQ 去重；from 停止条件（越过即停不发多余页）", async () => {
  // 页 1：2026-12-15 往回 49 天（2026-10-28）；页 2：再往回 10 天，首行与页 1 末行重叠（去重位）
  const page1 = lsjzRowsBack("2026-12-15", PAGE_SIZE);
  const page2Raw = lsjzRowsBack("2026-10-28", 11);            // [2026-10-28 … 2026-10-19]，首行重叠
  const page2 = page2Raw.slice(1);
  const seenUrls = [];
  const t = fakeTransport([{
    test: (u) => u.indexOf("api.fund.eastmoney.com/f10/lsjz") >= 0,
    respond: (u) => {
      seenUrls.push(u);
      if (u.indexOf("pageIndex=1") >= 0) return lsjzBody(lsjzEnvelope(page1, 1, PAGE_SIZE + page2.length));
      if (u.indexOf("pageIndex=2") >= 0) return lsjzBody(lsjzEnvelope(page2, 2, PAGE_SIZE + page2.length));
      throw scope.mktErr("network", "unexpected page: " + u);
    },
  }]);
  const p = scope.mktTiantianFundCreate([{}]);
  const res = await p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND } }, mkCall(t));
  assert.equal(t.calls.length, 2, "49+10 两页收口（页 2 短页即末端）");
  assert.equal(res.rows.length, PAGE_SIZE + page2.length, "跨页合并");
  assert.equal(res.rows[0].date, "2026-12-15", "行序＝上游披露序（新→旧；升序归一在服务层）");
  assert.ok(seenUrls[1].indexOf("pageIndex=2") >= 0);
  // from 停止条件：from=2026-12-10 时页 1 中段就越过（行 2026-12-09 < from）→ 不发页 2
  const t2 = fakeTransport([{ test: () => true, respond: (u) => lsjzBody(lsjzEnvelope(page1, 1, 60)) }]);
  const res2 = await p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND, from: "2026-12-10", to: "2026-12-15" } }, mkCall(t2));
  assert.equal(t2.calls.length, 1, "越过 from 不发后续页");
  assert.equal(res2.rows.every((r) => r.date >= "2026-12-10" && r.date <= "2026-12-15"), true, "from/to 窗口内行如实");
  assert.equal(res2.from, "2026-12-10");
});

test("[FH-05] provider 入参门：非基金 ID → unsupported；非法 from/to → invalid_data", async () => {
  const p = scope.mktTiantianFundCreate([{}]);
  let e = await errOf(p.execute({ capability: "fund.nav.history", params: { instrumentId: "equity:SZSE:000001" } },
    mkCall(fakeTransport([{ test: () => true, respond: () => lsjzBody(lsjzEnvelope(lsjzRowsBack("2026-12-15", 1), 1, 1)) }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "unsupported", "非基金形态零出网");
  e = await errOf(p.execute({ capability: "fund.nav.history", params: { instrumentId: FUND, from: "2026/01/01" } },
    mkCall(fakeTransport([{ test: () => true, respond: () => { throw scope.mktErr("network", "should not fetch"); } }]))));
  assert.equal(e instanceof scope.MarketError && e.code, "invalid_data", "非法 from → invalid_data");
  assert.equal(e.detail, "from");
});

/* ================================================================== 服务层：裁剪 / 升序 / L2 */
function buildFundsSvc(queryLog) {
  const cache = scope.mktCreateCache({ now: () => NOW });
  const queryOne = (capability, request) => {
    queryLog.push(Object.assign({ capability }, request));
    return Promise.resolve(okRouted());
  };
  function okRouted() {
    return { data: { instrumentId: FUND, rows: [] }, source: { providerId: "tiantian", fallbackFrom: [] },
      timing: { fetchedAt: NOW, providerTimestamp: null }, quality: { status: "ok", freshness: "live" }, error: null };
  }
  const svc = scope.mktCreateFunds({ now: () => NOW, cache, generation: () => 1, query: () => { throw new Error("not used"); }, queryOne });
  return { svc, cache };
}

test("[FH-06] 服务层入参门：from/to 必填真日期、from≤to、跨度≤3 年（否则 invalid_data，零出网）", async () => {
  const log = [];
  const { svc } = buildFundsSvc(log);
  let r = await svc.history(FUND, "2026/01/01", "2026-12-15");
  assert.equal(r.error && r.error.code, "invalid_data");
  assert.ok(/invalid from/.test(r.error && r.error.message), "假格式 → invalid from（信封 error 无 detail 位，判据在 message）");
  r = await svc.history(FUND, "2026-12-15", "2020-01-01");
  assert.ok(/from after to/.test(r.error && r.error.message), "from>to 拒");
  r = await svc.history(FUND, "2020-01-01", "2026-12-15");
  assert.ok(/span over 3y/.test(r.error && r.error.message), "跨度 7 年 > 3 年拒（挂载 fundDetail range 枚举外的纵深防御）");
  r = await svc.history("equity:SZSE:000001", "2026-01-01", "2026-12-15");
  assert.equal(r.error && r.error.code, "unsupported", "非基金形态 → unsupported");
  r = await svc.history(FUND, "2026-02-30", "2026-12-15");
  assert.ok(/invalid from/.test(r.error && r.error.message), "假日期（2 月 30 日）拒");
  assert.equal(log.length, 0, "入参门全零出网");
  // 边界：3 年整（1096 天差）放行
  r = await svc.history(FUND, "2023-12-16", "2026-12-15");
  assert.equal(r.error, null, "3 年整窗口放行");
  assert.equal(log.length, 1);
});

test("[FH-07] 服务层：窗口裁剪（from/to 在服务层裁）＋按观察日去重＋升序；缺口如实不插值", async () => {
  const log = [];
  let routed;
  const cache = scope.mktCreateCache({ now: () => NOW });
  const queryOne = (capability, request) => {
    log.push(Object.assign({ capability }, request));
    return Promise.resolve(routed);
  };
  const svc = scope.mktCreateFunds({ now: () => NOW, cache, generation: () => 1, query: () => { throw new Error("not used"); }, queryOne });
  routed = { data: { instrumentId: FUND, rows: [
    { date: "2026-12-10", unitNav: 1.1, accumulatedNav: 2, dailyReturn: 0.1 },
    { date: "2026-12-12", unitNav: 1.3, accumulatedNav: 2.2, dailyReturn: 0.3 },
    { date: "2026-12-12", unitNav: 9.99, accumulatedNav: 9.99, dailyReturn: 9.99 },   // 跨页重叠位
    { date: "2026-12-08", unitNav: 1.0, accumulatedNav: 1.9, dailyReturn: null },      // 窗口外（from 之前）
    { date: "2026-12-20", unitNav: 1.5, accumulatedNav: 2.4, dailyReturn: 0.4 },       // 窗口外（to 之后）
    { date: "not-a-date", unitNav: 1, accumulatedNav: 1, dailyReturn: 1 },             // 垃圾行丢弃
  ] }, source: { providerId: "tiantian", fallbackFrom: [] }, timing: { fetchedAt: NOW, providerTimestamp: null },
  quality: { status: "ok", freshness: "live" }, error: null };
  const r = await svc.history(FUND, "2026-12-09", "2026-12-15");
  assert.equal(r.error, null);
  assert.deepEqual(r.data.rows, [
    { date: "2026-12-10", unitNav: 1.1, accumulatedNav: 2, dailyReturn: 0.1 },
    { date: "2026-12-12", unitNav: 1.3, accumulatedNav: 2.2, dailyReturn: 0.3 },
  ], "窗口外裁掉、去重保先到值、升序；12-11 缺口如实（不插值）");
  assert.deepEqual(r.data.from, "2026-12-09");
  assert.deepEqual(r.data.to, "2026-12-15");
  assert.deepEqual(log[0].params, { instrumentId: FUND, from: "2026-12-09", to: "2026-12-15" });
});

test("[FH-08] 服务层 L2：键 fundhistory|<id>|<from>|<to>；命中零出网；bypassCache 绕 TTL 重查；失败不落缓存", async () => {
  const log = [];
  let routed;
  const cache = scope.mktCreateCache({ now: () => NOW });
  const queryOne = (capability, request) => {
    log.push(Object.assign({ capability }, request));
    return Promise.resolve(routed);
  };
  const svc = scope.mktCreateFunds({ now: () => NOW, cache, generation: () => 1, query: () => { throw new Error("not used"); }, queryOne });
  routed = { data: { instrumentId: FUND, rows: [{ date: "2026-12-15", unitNav: 1.1, accumulatedNav: 2, dailyReturn: 0.1 }] },
    source: { providerId: "tiantian", fallbackFrom: [] }, timing: { fetchedAt: NOW, providerTimestamp: null },
    quality: { status: "ok", freshness: "live" }, error: null };
  const r1 = await svc.history(FUND, "2026-12-01", "2026-12-15");
  assert.equal(r1.error, null);
  const r2 = await svc.history(FUND, "2026-12-01", "2026-12-15");
  assert.equal(r2.data.rows.length, 1, "L2 命中同形状");
  assert.equal(r2.source.providerId, "tiantian");
  assert.equal(log.length, 1, "第二次零出网（L2 命中）");
  // 不同窗口不同键（键含 from/to）
  await svc.history(FUND, "2026-11-01", "2026-12-15");
  assert.equal(log.length, 2, "异窗不互命中");
  // bypassCache：同窗重查（手动刷新绕 TTL 不绕闸——闸在管线层，本测只证绕读）
  await svc.history(FUND, "2026-12-01", "2026-12-15", { bypassCache: true });
  assert.equal(log.length, 3, "bypassCache 重查出网");
  // 失败路径不落缓存：错误后再查仍出网（换新窗口，避开上面已落缓存的键）
  log.length = 0;
  routed = { data: null, source: { providerId: null, fallbackFrom: [] }, timing: { fetchedAt: NOW, providerTimestamp: null },
    quality: { status: "unavailable" }, error: scope.mktErr("unavailable", "upstream down") };
  const r3 = await svc.history(FUND, "2026-06-01", "2026-06-30");
  assert.equal(r3.error && r3.error.code, "unavailable", "上游失败原错误透传");
  const r4 = await svc.history(FUND, "2026-06-01", "2026-06-30");
  assert.equal(log.length, 2, "失败不落缓存：再查仍出网");
  assert.equal(r4.error && r4.error.code, "unavailable");
});
