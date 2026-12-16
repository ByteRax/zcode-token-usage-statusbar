"use strict";
/* 天天基金（tiantian）provider 与基金服务层离线用例（providers/16-tiantian-fund.cjs、
 * services/07-funds.cjs）。
 * 夹具口径：从 S1 受控冒烟样本的脱敏结构摘要构造（goal-evidence run-001/S1/wire-samples/
 * sp-1-nav-latest-jjjz.txt、sp-3-fundsearch-api.txt、sp-5-profile.txt、smoke-report.md）——
 * 结构（表头集合、信封键、Datas 字段清单）以样本为锚，数值一律合成（样本值已打码）；
 * 档案页/净值页的单元格文本格式标「待线上校准」。全程零联网：所有出网都打到本文件内的假传输。
 * 覆盖：三能力正向解析、HTML 结构漂移守卫（改一行标签 → parse 而非垃圾）、单只失败不连坐、
 * 货基 null 语义、代码前缀映射、错误码归一、search 分页与 ErrCode≠0 业务错。 */
const test = require("node:test");
const assert = require("node:assert/strict");

const { loadMarket } = require("./helpers/market-slices.cjs");

const scope = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: [
    "mktErr", "MarketError", "MKT_INSTRUMENTS", "MKT_LIMITS", "MKT_TTL", "MARKET_PROVIDER_ADMISSION",
    "PROV_DEFAULT_PRIORITY", "mktTiantianFundCreate", "mktCreateFunds", "mktCreateCache",
    "mktNormalizeFundNav", "mktNormalizeFundProfile", "mktFundCodeOf",
  ],
});

/* 测试时钟：冒烟时刻（2026-12-15T19:20Z）之后——夹具里的日期都在过去。 */
const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const FUND_INS = (codes) => codes.map((c) => ({ id: "fund:CN:" + c, kind: "fund", exchange: "OTC", currency: "CNY" }));

function ok(bytes) {
  return { statusCode: 200, headers: {}, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) };
}
/* 假传输：按先匹配的路由应答；路由抛错＝模拟传输层归一后的错误。 */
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
  return { now: NOW, credential: null, transport, signal: null, deadlineMs: 10000 };
}
async function errOf(promise) {
  try { await promise; return null; } catch (e) { return e; }
}

/* ---------- 夹具（结构锚自 sp-3：topKeys ErrCode/ErrMsg/Datas；DatasFields 15 字段） ---------- */
function ttSearchRow(code, name, extra) {
  const o = extra == null ? {} : extra;
  return {
    HIGHTLIGHT: "<str>",                                   // 样本字段清单原样（值合成）
    _id: 1,
    CODE: code,
    NAME: name,
    JP: o.jp != null ? o.jp : "HX",
    CATEGORY: o.category != null ? o.category : 3,
    CATEGORYDESC: o.categoryDesc != null ? o.categoryDesc : "混合型-偏股",
    STOCKMARKET: null,
    BACKCODE: 0,
    MatchCount: 10,
    FundBaseInfo: "<str>",
    StockHolder: null,
    ZTJJInfo: "",
    SEARCHWEIGHT: 1,
    NEWTEXCH: "",
  };
}

/* ---------- 夹具（结构锚自 sp-1：chrome 表头四件套＋净值表表头集合） ---------- */
const TT_CHROME = "<table><tr><th>热点推荐&nbsp;手机买基金</th><th>基金数据</th><th>基金交易登录|开户</th><th>服务指南</th></tr></table>";
function ttNavTable(headers, rows) {
  return "<table><tr>" + headers.map((h) => "<th>" + h + "</th>").join("") + "</tr>" +
    rows.map((r) => "<tr>" + r.map((c) => "<td>" + c + "</td>").join("") + "</tr>").join("") + "</table>";
}
const TT_EQUITY_HEADERS = ["净值日期", "单位净值", "累计净值", "周增长率", "日增长率"];
const TT_MONEY_HEADERS = ["净值日期", "每万份收益", "7日年化收益率（%）", "日增长率"];

/* ---------- 夹具（结构锚自 sp-5：18 张表里的 chrome＋档案块＋持仓表＋净值块） ---------- */
const TT_PROFILE_HTML = TT_CHROME +
  "<table>" +
  "<tr><th>基金全称</th><td>华夏成长混合型证券投资基金</td><th>基金简称</th><td>华夏成长混合</td></tr>" +
  "<tr><th>基金代码</th><td>000001</td><th>基金类型</th><td>混合型</td></tr>" +
  "<tr><th>发行日期</th><td>2001年11月09日</td><th>成立日期/规模</th><td>2001年12月18日 / 32.356亿份</td></tr>" +
  "<tr><th>资产规模</th><td>45.98亿元（2026-09-30披露）</td><th>份额规模</th><td>32.1207亿份</td></tr>" +
  "<tr><th>基金管理人</th><td>华夏基金</td><th>基金托管人</td><td>建设银行</td></tr>" +
  "<tr><th>基金经理人</th><td>张三、李四</td><th>管理人回报</th><td>-12.50%</td></tr>" +
  "<tr><th>管理费率</th><td>1.50%</td><th>托管费率</th><td>0.25%</td></tr>" +
  "<tr><th>风险收益特征</th><td>中风险</td><th>最高认购费率</th><td>1.20%</td></tr>" +
  "</table>" +
  "<table><tr><th>股票名称</th><th>持仓占比</th><th>涨跌幅</th><th>相关资讯</th></tr>" +
  "<tr><td>贵州茅台</td><td>9.81%</td><td>0.55%</td><td>资讯</td></tr></table>" +
  "<table><tr><th>日期</th><th>单位净值</th><th>累计净值</th><th>日增长率</th></tr>" +
  "<tr><td>2026-12-15</td><td>1.2345</td><td>2.8760</td><td>0.12%</td></tr></table>";
/* HTTP 200 伪装 404 页形态（F10 aspx 已下线时上游真实 404 页的形态：有 chrome 无业务标签） */
const TT_FAKE_404 = "<html><head><title>页面不存在</title></head><body>" + TT_CHROME + "<p>页面不存在或已下线</p></body></html>";

/* ================================================================== manifest 与端点面铁律 */
test("[TT-01] manifest 只声明冒烟通过的四个能力（A7：fund.nav.history 随 SP-9 lsjz 转正）；准入登记表 tiantian 行在册且默认开启语义齐备（2026-12-16 维护者决定，行内保留原「默认关闭」决策记录）；优先级已登记", () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001", "000198"]));
  assert.equal(p.id, "tiantian");
  assert.equal(p.manifest.authType, "none");
  assert.deepEqual(p.manifest.capabilities.map((c) => c.capability).sort(), ["fund.nav.history", "fund.nav.latest", "fund.profile", "fund.search", "instrument.search"]);
  assert.equal(p.declares("fund.search", null), true);
  assert.equal(p.declares("fund.nav.latest", "fund:CN:000001"), true);
  assert.equal(p.declares("fund.nav.latest", "fund:CN:999999"), false, "未登记的基金 ID 不声明");
  assert.equal(p.declares("fund.nav.history", null), true, "A7：lsjz 冒烟通过转正（代码全局，params 带六位代码）");
  assert.equal(p.declares("fund.estimate", null), false, "无批量端点不登记（LK-11）");
  assert.equal(p.declares("fund.ranking", null), false);
  assert.equal(p.declares("fund.holdings", "fund:CN:000001"), false);
  assert.equal(p.declares("instrument.search", null), true, "A6b：在线检索扇出源（复用 fundsuggest 端点，让搜索资产能出基金候选）");
  assert.equal(p.declares("quote.latest", null), false);
  assert.equal(p.symbolFor("fund:CN:000001"), "000001", "代码前缀映射：ID 后缀＝六位代码");
  const rec = scope.MARKET_PROVIDER_ADMISSION.find((r) => r && r.id === "tiantian");
  assert.ok(rec && rec.admission === "APPROVED");
  assert.ok(rec.conditions.some((c) => c.indexOf("F10DataApi") >= 0), "负清单钉在准入条件里");
  assert.equal(scope.PROV_DEFAULT_PRIORITY.tiantian, 8);
});

test("[TT-02] 负向：未声明的能力不可执行（registry 层的不可路由行为由现有用例覆盖，这里钉 provider 自证）", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  const t = fakeTransport([]);
  const e = await errOf(p.execute({ capability: "quote.latest", instrumentId: "fund:CN:000001" }, mkCall(t)));
  assert.ok(e instanceof scope.MarketError);
  assert.equal(e.code, "unsupported");
  assert.equal(t.calls.length, 0, "未声明能力零出网");
});

/* ================================================================== fund.search */
test("[TT-03] search 正向：URL/参数按冒烟样本；信封 ErrCode/ErrMsg/Datas；条目取 CODE/NAME/CATEGORY/JP；非六位代码行不入候选", async () => {
  const p = scope.mktTiantianFundCreate([]);
  const datas = [
    ttSearchRow("000001", "华夏成长混合"),
    ttSearchRow(460000, "华夏稳盛灵活配置混合", { categoryDesc: "混合型-灵活" }),   // 样本里 CODE 是数值形态
    ttSearchRow("009975", "华夏互联网龙头混合", { categoryDesc: "混合型-偏股" }),
    ttSearchRow("000021", "华夏成长混合", null),                                   // 同名不同代码分行
    ttSearchRow("12", "非六位代码行"),
    ttSearchRow(null, "空代码行"),
  ];
  const t = fakeTransport([{ test: (u) => u.indexOf("fundsuggest.eastmoney.com") >= 0, respond: () => ok(JSON.stringify({ ErrCode: 0, ErrMsg: "<str>", Datas: datas })) }]);
  const out = await p.execute({ capability: "fund.search", params: { keyword: "华夏" } }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=%E5%8D%8E%E5%A4%8F", "路径按样本");
  assert.deepEqual(out.items, [
    { code: "000001", name: "华夏成长混合", category: "混合型-偏股", jp: "HX" },
    { code: "460000", name: "华夏稳盛灵活配置混合", category: "混合型-灵活", jp: "HX" },
    { code: "009975", name: "华夏互联网龙头混合", category: "混合型-偏股", jp: "HX" },
    { code: "000021", name: "华夏成长混合", category: "混合型-偏股", jp: "HX" },
  ], "数值 CODE 归一成六位字符串；非六位与空代码行丢弃；同名不同代码分行；candidateId 组装在挂载层");
  assert.equal(out.items[0].code.length, 6);
  assert.equal(out.hasMore, false);
});

test("[TT-04] search 分页：offset/limit 对候选切片、hasMore 如实；limit/offset 越界钳制；纯空白关键词不出网", async () => {
  const p = scope.mktTiantianFundCreate([]);
  const datas = [1, 2, 3, 4].map((i) => ttSearchRow("00000" + i, "基金" + i));
  const t = fakeTransport([{ test: () => true, respond: () => ok(JSON.stringify({ ErrCode: 0, ErrMsg: "<str>", Datas: datas })) }]);
  const page = await p.execute({ capability: "fund.search", params: { keyword: "基金", offset: 1, limit: 2 } }, mkCall(t));
  assert.deepEqual(page.items.map((x) => x.code), ["000002", "000003"]);
  assert.equal(page.hasMore, true, "后面还有未交付的候选");
  const tail = await p.execute({ capability: "fund.search", params: { keyword: "基金", offset: 3, limit: 2 } }, mkCall(t));
  assert.deepEqual(tail.items.map((x) => x.code), ["000004"]);
  assert.equal(tail.hasMore, false);
  const empty = await p.execute({ capability: "fund.search", params: { keyword: "基金", offset: 9, limit: 2 } }, mkCall(t));
  assert.deepEqual(empty.items, []);
  /* limit 钳制：60 行候选要 999 → 给 50（白名单上限），hasMore 如实 */
  const datas60 = Array.from({ length: 60 }, (_, i) => ttSearchRow(String(100000 + i), "基金" + i));
  const big = fakeTransport([{ test: () => true, respond: () => ok(JSON.stringify({ ErrCode: 0, ErrMsg: "<str>", Datas: datas60 })) }]);
  const capped = await p.execute({ capability: "fund.search", params: { keyword: "基金", limit: 999 } }, mkCall(big));
  assert.equal(capped.items.length, 50);
  assert.equal(capped.hasMore, true);
  const blank = fakeTransport([]);
  const none = await p.execute({ capability: "fund.search", params: { keyword: "   " } }, mkCall(blank));
  assert.deepEqual(none.items, []);
  assert.equal(blank.calls.length, 0, "纯空白关键词不出网");
});

test("[TT-05] search 错误码归一：ErrCode≠0 是业务错 → unavailable（不冒充数据）；信封漂移 → parse；坏 JSON → parse", async () => {
  const p = scope.mktTiantianFundCreate([]);
  const bizErr = fakeTransport([{ test: () => true, respond: () => ok(JSON.stringify({ ErrCode: 9501, ErrMsg: "报表名无效", Datas: [] })) }]);
  const e1 = await errOf(p.execute({ capability: "fund.search", params: { keyword: "基金" } }, mkCall(bizErr)));
  assert.equal(e1 && e1.code, "unavailable");
  assert.equal(e1 && e1.detail, "upstream-9501", "HTTP 200 业务错带上游码 detail");
  const noCode = fakeTransport([{ test: () => true, respond: () => ok(JSON.stringify({ ErrMsg: "x", Datas: [] })) }]);
  const e2 = await errOf(p.execute({ capability: "fund.search", params: { keyword: "基金" } }, mkCall(noCode)));
  assert.equal(e2 && e2.code, "parse", "信封没有 ErrCode → parse");
  const noDatas = fakeTransport([{ test: () => true, respond: () => ok(JSON.stringify({ ErrCode: 0, ErrMsg: "x" })) }]);
  const e3 = await errOf(p.execute({ capability: "fund.search", params: { keyword: "基金" } }, mkCall(noDatas)));
  assert.equal(e3 && e3.code, "parse", "Datas 不是数组 → parse");
  const badJson = fakeTransport([{ test: () => true, respond: () => ok("<html>502</html>") }]);
  const e4 = await errOf(p.execute({ capability: "fund.search", params: { keyword: "基金" } }, mkCall(badJson)));
  assert.equal(e4 && e4.code, "parse", "响应体不是 JSON → parse");
});

/* ================================================================== instrument.search（A6b 真机轮补） */
test("[TT-10] instrument.search：复用 fundsuggest 端点出基金候选行（kind=fund，providerSymbol=六位代码）；空关键词零出网", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  const body = JSON.stringify({ ErrCode: 0, ErrMsg: "ok", Datas: [
    { CODE: "000001", NAME: "华夏成长混合", CATEGORYDESC: "混合型", JP: "hxcz" },
    { CODE: "000011", NAME: "华夏大盘精选混合", CATEGORYDESC: "混合型", JP: "hxpd" },
  ] });
  const t = fakeTransport([{ test: (u) => u.indexOf("fundsuggest") >= 0, respond: () => ok(body) }]);
  const res = await p.execute({ capability: "instrument.search", params: { keyword: "华夏", limit: 20 } }, mkCall(t));
  assert.equal(t.calls.length, 1, "一次出网（复用 search 端点）");
  assert.ok(t.calls[0].url.indexOf("fundsuggest") >= 0);
  assert.deepEqual(res.results, [
    { symbol: "000001", name: "华夏成长混合", kind: "fund", providerSymbol: "000001", currency: null },
    { symbol: "000011", name: "华夏大盘精选混合", kind: "fund", providerSymbol: "000011", currency: null },
  ]);
  assert.equal(res.hasMore, false);
  // 空关键词零出网
  const t2 = fakeTransport([]);
  const res2 = await p.execute({ capability: "instrument.search", params: { keyword: "" } }, mkCall(t2));
  assert.deepEqual(res2.results, []);
  assert.equal(t2.calls.length, 0, "空关键词零出网");
});

/* ================================================================== fund.nav.latest（lsjz 载体，D-e2e 换基） */
const TT_LSJZ_ENV = (rows) => JSON.stringify({ TotalCount: String(rows.length + 500), PageSize: "14", PageIndex: "1", ErrCode: 0, ErrMsg: null, Expansion: null, Data: { LSJZList: rows } });

test("[TT-06] nav 正向（lsjz 载体）：第一页取最新观察日行（行序不假设）；Referer 必带；数值字符串进数字出", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  const env = TT_LSJZ_ENV([
    { FSRQ: "2026-12-14", DWJZ: "1.2330", LJJZ: "2.8745", JZZZL: "-0.20", SGZT: "开放申购", SHZT: "开放赎回", FHFC: "" },
    { FSRQ: "2026-12-15", DWJZ: "1.2345", LJJZ: "2.8760", JZZZL: "0.55", SGZT: "开放申购", SHZT: "开放赎回", FHFC: "" },
  ]);
  const t = fakeTransport([{ test: (u) => u.indexOf("f10/lsjz?fundCode=000001") >= 0, respond: () => ok(env) }]);
  const out = await p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001"] }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].opts.headers.Referer, "https://fundf10.eastmoney.com/", "lsjz 必带 fundf10 Referer（上游技术要求）");
  assert.deepEqual(out.navs, [scope.mktNormalizeFundNav({
    instrumentId: "fund:CN:000001", navDate: "2026-12-15", navPublishedAt: null,
    unitNav: 1.2345, accumulatedNav: 2.876, per10kYield: null, sevenDayAnnualized: null, currency: "CNY",
  })], "取最新观察日行（行序倒置也不出错）；日增长率不在冻结形状里");
  assert.equal(out.providerTimestamp, null);
  assert.deepEqual(out.failures, []);
});

test("[TT-07] nav 缺失占位：DWJZ/LJJZ 空串 → null（货基语义歧义载体待核——per10k/sevenDay 恒 null 不伪造）", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000198"]));
  const env = TT_LSJZ_ENV([{ FSRQ: "2026-12-15", DWJZ: "0.6173", LJJZ: "", JZZZL: "" }]);
  const t = fakeTransport([{ test: () => true, respond: () => ok(env) }]);
  const out = await p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000198"] }, mkCall(t));
  assert.deepEqual(out.navs, [scope.mktNormalizeFundNav({
    instrumentId: "fund:CN:000198", navDate: "2026-12-15", navPublishedAt: null,
    unitNav: 0.6173, accumulatedNav: null, per10kYield: null, sevenDayAnnualized: null, currency: "CNY",
  })], "空串占位 → null；货基专用字段经此载体不给（准入 maintainerNeeds 在案）");
});

test("[TT-08] nav 结构漂移守卫（lsjz）：ErrCode≠0 → unavailable；无 ErrCode → parse；LSJZList 缺 → parse；整页垃圾 → parse；伪装 404（HTML）→ parse", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  const mk = (body) => fakeTransport([{ test: () => true, respond: () => ok(body) }]);
  const e1 = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001"] }, mkCall(mk(JSON.stringify({ ErrCode: 4, ErrMsg: "err", Data: null })))));
  assert.equal(e1 && e1.code, "unavailable", "ErrCode≠0 是业务错");
  const e2 = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001"] }, mkCall(mk(JSON.stringify({ Data: { LSJZList: [] } })))));
  assert.equal(e2 && e2.code, "parse", "无 ErrCode＝结构漂移");
  const e3 = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001"] }, mkCall(mk(JSON.stringify({ ErrCode: 0, Data: {} })))));
  assert.equal(e3 && e3.code, "parse", "Data.LSJZList 缺失");
  const e4 = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001"] }, mkCall(mk(JSON.stringify({ ErrCode: 0, Data: { LSJZList: [{ FSRQ: "2026-12-15", DWJZ: "暂无", LJJZ: "2.87", JZZZL: "0.5" }] } })))));
  assert.equal(e4 && e4.code, "parse", "整页无可用行 → parse（垃圾行跳过、不冒充）");
  const e5 = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001"] }, mkCall(mk(TT_FAKE_404))));
  assert.equal(e5 && e5.code, "parse", "伪装 404 页不是 JSON → parse");
  assert.ok(/^tiantian lsjz:|^tiantian nav:/.test((e1.message || "") + (e3.message || "")), "错误消息带源前缀，不带响应体原文");
});

test("[TT-09] nav 批量：单只失败不连坐（逐项 failures）；非基金 ID 不出网；全败按失败收场；批超上限拒", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001", "000002", "000003"]));
  const envOk = (nav) => TT_LSJZ_ENV([{ FSRQ: "2026-12-15", DWJZ: nav, LJJZ: "2.876", JZZZL: "0.55" }]);
  const t = fakeTransport([
    { test: (u) => u.indexOf("fundCode=000001") >= 0, respond: () => ok(envOk("1.2345")) },
    { test: (u) => u.indexOf("fundCode=000002") >= 0, respond: () => { throw scope.mktErr("network", "down"); } },
    { test: (u) => u.indexOf("fundCode=000003") >= 0, respond: () => ok(envOk("3.4567")) },
  ]);
  const out = await p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001", "fund:CN:000002", "fund:CN:12ab", "fund:CN:000003"] }, mkCall(t));
  assert.deepEqual(t.calls.map((c) => c.url.match(/fundCode=(\d+)/)[1]).sort(), ["000001", "000002", "000003"], "串行逐码；非基金 ID 不出网");
  assert.deepEqual(out.navs.map((n) => n.instrumentId), ["fund:CN:000001", "fund:CN:000003"], "成功的两只照常交付");
  assert.deepEqual(out.failures.map((f) => [f.instrumentId, f.code]), [["fund:CN:000002", "network"], ["fund:CN:12ab", "unsupported"]], "逐项失败原因独立");
  const allDown = fakeTransport([{ test: () => true, respond: () => { throw scope.mktErr("network", "down"); } }]);
  const e = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: ["fund:CN:000001", "fund:CN:000002"] }, mkCall(allDown)));
  assert.equal(e && e.code, "network");
  const big = fakeTransport([]);
  const e2 = await errOf(p.execute({ capability: "fund.nav.latest", instrumentIds: new Array(33).fill("fund:CN:000001") }, mkCall(big)));
  assert.equal(e2 && e2.code, "invalid_data");
  assert.equal(big.calls.length, 0);
  if (typeof appendTTHistory !== "undefined") { /* 无 */ }
});

/* ================================================================== fund.profile */
test("[TT-09b] profile 变体轮换重试：首次 parse 失败（伪装 404 变体）→ 二次取数解析成功；两次都不可解析 → parse 且只发 2 发", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  let n = 0;
  const t = fakeTransport([{ test: () => true, respond: () => { n += 1; return ok(n === 1 ? TT_FAKE_404 : TT_PROFILE_HTML); } }]);
  const out = await p.execute({ capability: "fund.profile", instrumentId: "fund:CN:000001" }, mkCall(t));
  assert.ok(out.profile && typeof out.profile === "object" && out.profile.manager != null, "二次取数命中可解析变体（profile 归一形状，与 TT-10 同口径）");
  assert.equal(n, 2, "恰好两次取数");
  const t2 = fakeTransport([{ test: () => true, respond: () => ok(TT_FAKE_404) }]);
  const e = await errOf(p.execute({ capability: "fund.profile", instrumentId: "fund:CN:000001" }, mkCall(t2)));
  assert.equal(e && e.code, "parse", "两次都不可解析如实 parse");
  assert.equal(t2.calls.length, 2, "重试一次封顶");
});
test("[TT-10] profile 正向：冻结标签白名单逐字段提取；中式日期/亿口径/百分比/经理列表各自归一；份额规模不冒充资产规模；档案页内嵌持仓/净值块不污染", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  const t = fakeTransport([{ test: (u) => u === "https://fund.eastmoney.com/000001.html", respond: () => ok(TT_PROFILE_HTML) }]);
  const out = await p.execute({ capability: "fund.profile", instrumentId: "fund:CN:000001" }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.deepEqual(out.profile, scope.mktNormalizeFundProfile({
    instrumentId: "fund:CN:000001",
    manager: "华夏基金",
    establishedDate: "2001-12-18",
    fundType: "混合型",
    scale: 45.98,
    scaleAsOf: "2026-09-30",
    mgmtFeeRate: 1.5,
    custodyFeeRate: 0.25,
    riskLevel: "中风险",
    managers: ["张三", "李四"],
    currency: "CNY",
  }));
  assert.equal(out.profile.scale, 45.98, "资产规模（亿元）进 scale；成立日期/规模行里的 亿份 是份额，不混算");
  assert.deepEqual(out.warnings, ["profile-disclosure-snapshot"], "披露快照语义随载荷交付");
  assert.equal(out.providerTimestamp, null, "档案页无机器可读披露时刻：如实 null");
  /* 没披露的字段 → null（拿不到不编造） */
  const htmlSparse = TT_CHROME +
    "<table>" +
    "<tr><th>基金类型</th><td>货币型</td></tr>" +
    "<tr><th>基金管理人</th><td>华夏基金</td></tr>" +
    "</table>";
  const t2 = fakeTransport([{ test: () => true, respond: () => ok(htmlSparse) }]);
  const out2 = await p.execute({ capability: "fund.profile", instrumentId: "fund:CN:000001" }, mkCall(t2));
  assert.equal(out2.profile.fundType, "货币型");
  assert.equal(out2.profile.establishedDate, null);
  assert.equal(out2.profile.scale, null);
  assert.equal(out2.profile.scaleAsOf, null);
  assert.equal(out2.profile.custodyFeeRate, null);
  assert.equal(out2.profile.managers, null);
});

test("[TT-11] profile 负向：无冻结标签的 200 页 → parse（伪装 404 判据）；非基金 ID → unsupported 零出网", async () => {
  const p = scope.mktTiantianFundCreate(FUND_INS(["000001"]));
  const t = fakeTransport([{ test: () => true, respond: () => ok(TT_FAKE_404) }]);
  const e = await errOf(p.execute({ capability: "fund.profile", instrumentId: "fund:CN:000001" }, mkCall(t)));
  assert.equal(e && e.code, "parse");
  const t2 = fakeTransport([]);
  const e2 = await errOf(p.execute({ capability: "fund.profile", instrumentId: "equity:SZSE:000001" }, mkCall(t2)));
  assert.equal(e2 && e2.code, "unsupported");
  assert.equal(t2.calls.length, 0);
});

/* ================================================================== services/07-funds */
function navFor(id, unit) {
  return scope.mktNormalizeFundNav({ instrumentId: id, navDate: "2026-12-15", unitNav: unit, currency: "CNY" });
}
function routedOk(navs, failures, fetchedAt) {
  return {
    data: { navs: navs || [], failures: failures || [] },
    source: { providerId: "tiantian", fallbackFrom: [] },
    timing: { fetchedAt: fetchedAt, providerTimestamp: null, tradingDate: null },
    quality: { status: "ok", freshness: "unknown" },
    error: null,
  };
}

function setupFunds() {
  let t = NOW;
  const cache = scope.mktCreateCache({ now: () => t });
  const svc = { t: () => t, cache };
  return { svc, cache, advance: (ms) => { t += ms; } };
}

test("[TT-SVC-01] nav 批量归一：逐项独立六元信封按输入序交付；单只失败不连坐（失败原因取逐项 failures）", async () => {
  const { svc, cache } = setupFunds();
  let calls = 0;
  const query = async (capability, request) => {
    calls++;
    assert.equal(capability, "fund.nav.latest");
    assert.deepEqual(request.instrumentIds, ["fund:CN:000001", "fund:CN:000002", "fund:CN:000003"]);
    return routedOk(
      [navFor("fund:CN:000001", "1.2345"), navFor("fund:CN:000003", null)],
      [{ instrumentId: "fund:CN:000002", code: "parse", message: "tiantian nav: drift" }],
      svc.t()
    );
  };
  const funds = scope.mktCreateFunds({ now: () => svc.t(), query, cache, generation: 7 });
  const out = await funds.navLatest(["fund:CN:000001", "fund:CN:000002", "fund:CN:000003"]);
  assert.equal(out.length, 3);
  for (const env of out) {
    assert.deepEqual(Object.keys(env).sort(), ["data", "error", "generation", "quality", "source", "timing"], "六元信封逐项独立");
    assert.equal(env.generation, 7);
  }
  assert.equal(out[0].data.unitNav, 1.2345);
  assert.equal(out[0].error, null);
  assert.equal(out[0].quality.status, "ok");
  assert.equal(out[0].source.providerId, "tiantian");
  assert.equal(out[1].data, null);
  assert.equal(out[1].error.code, "parse", "失败那只只让自己的信封带 error");
  assert.equal(out[1].quality.status, "unavailable");
  assert.equal(out[2].data.instrumentId, "fund:CN:000003");
  assert.equal(out[2].data.unitNav, null, "货基行 null 语义原样透传");
  assert.equal(out[2].error, null);
  assert.equal(calls, 1, "一次批量查询");
});

test("[TT-SVC-02] 整批失败：每只各自拿同一个错误的独立信封（不整批坍缩、不抛出），缓存不写", async () => {
  const { svc, cache } = setupFunds();
  const query = async () => ({
    data: null,
    source: { providerId: null, fallbackFrom: ["tiantian"] },
    timing: { fetchedAt: svc.t(), providerTimestamp: null, tradingDate: null },
    quality: { status: "unavailable", freshness: "unknown" },
    error: { code: "budget", message: "daily budget exhausted", retryAt: null },
  });
  const funds = scope.mktCreateFunds({ now: () => svc.t(), query, cache, generation: 1 });
  const out = await funds.navLatest(["fund:CN:000001", "fund:CN:000002"]);
  assert.equal(out.length, 2);
  assert.equal(out[0].data, null);
  assert.equal(out[0].error.code, "budget");
  assert.equal(out[1].error.code, "budget");
  assert.deepEqual(out[0].source.fallbackFrom, ["tiantian"]);
  assert.equal(cache.sizes().fundamental, 0, "失败不进缓存");
});

test("[TT-SVC-03] 基金行缓存放现有 L2（fundamental 桶）：TTL 内免查询、过期重查；信封回放缓存时的 timing/quality", async () => {
  const { svc, cache, advance } = setupFunds();
  let calls = 0;
  const query = async (capability, request) => {
    calls++;
    return routedOk([navFor("fund:CN:000001", "1.2345")], [], svc.t());
  };
  const funds = scope.mktCreateFunds({ now: () => svc.t(), query, cache, generation: 1 });
  const first = await funds.navLatest(["fund:CN:000001"]);
  assert.equal(calls, 1);
  assert.equal(cache.sizes().fundamental, 1, "写入现有 L2 桶，不新建机制");
  advance(1000);
  const second = await funds.navLatest(["fund:CN:000001"]);
  assert.equal(calls, 1, "TTL 内不重查");
  assert.equal(second[0].data.unitNav, 1.2345);
  assert.equal(second[0].timing.fetchedAt, first[0].timing.fetchedAt, "回放缓存时的 timing，不用本地钟冒充");
  assert.equal(second[0].source.providerId, "tiantian");
  advance(scope.MKT_TTL.fundNavMs);
  await funds.navLatest(["fund:CN:000001"]);
  assert.equal(calls, 2, "过 TTL（6h）重查");
});

test("[TT-SVC-04] 非基金 ID 逐项 unsupported 且不进查询；坏入参单信封 invalid_data；混合批次只查合法 ID（前缀映射过服务层）", async () => {
  const { svc, cache } = setupFunds();
  const seen = [];
  const query = async (capability, request) => {
    seen.push(request.instrumentIds.slice());
    return routedOk(request.instrumentIds.map((id) => navFor(id, "1.5")), [], svc.t());
  };
  const funds = scope.mktCreateFunds({ now: () => svc.t(), query, cache, generation: 1 });
  const out = await funds.navLatest(["equity:SZSE:000001", "fund:CN:12"]);
  assert.equal(out.length, 2);
  assert.equal(out[0].error.code, "unsupported");
  assert.equal(out[1].error.code, "unsupported");
  assert.equal(seen.length, 0, "没有合法基金 ID：不发查询");
  const mixed = await funds.navLatest(["fund:CN:000001", "equity:SZSE:000001"]);
  assert.deepEqual(seen[seen.length - 1], ["fund:CN:000001"], "fund:CN:000001 原样进查询（映射在 provider 侧收口）");
  assert.equal(mixed[0].error, null);
  assert.equal(mixed[1].error.code, "unsupported");
  const bad = await funds.navLatest("not-an-array");
  assert.equal(bad.length, 1);
  assert.equal(bad[0].error.code, "invalid_data");
  const none = await funds.navLatest([]);
  assert.equal(none.length, 1);
  assert.equal(none[0].error.code, "invalid_data");
});
