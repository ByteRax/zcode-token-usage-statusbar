"use strict";
/* M2 引擎装配冒烟（LeekFund 两服务进查询与排程路径；specs/market-leekfund-contracts.md §2/§4/§7）。
 * 装配点全走生产链：真登记表（MARKET_PROVIDER_ADMISSION）× 配置启用 tiantian / eastmoney-data →
 * 真 registry 路由 → 真 facade（services/05）→ services/07-funds 批量路径 / services/09-disclosure。
 * 伪造 transport 回放冒烟夹具（结构锚自 tests/market-fund-providers.test.cjs 与 S1 样本，数值合成），
 * 全程零联网。覆盖：
 * - L.query('fund.nav.latest')：单信封批次形状 {navs,failures}、逐项行、单只失败不连坐、逐项 L2 命中零出网；
 * - fund.profile / fund.search：单资产与检索页透传；
 * - disclosure.list：契约 §3 dataCenter 形状、行归一映射、L2 缓存、缺 date 拒；
 * - refresh（facade 层）：funds 分片批量、dataCenter 单任务、空集零任务、缺 list 拒；
 * - refresh（lifecycle 层）：scope 表放行 funds/dataCenter（未启引擎时落到 no_owner 而非 unknown scope）。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "transport", "providers", "services", "gateway", "lifecycle"],
  expose: [
    "mktCreateService", "mktCreateLifecycle", "mktErr", "MKT_PROVIDER_ADMISSION", "MKT_LIMITS", "MKT_TTL",
    "mktRegisterCustomInstruments", "mktCustomInstruments",
  ],
});

/* 测试时钟：冒烟时刻（2026-12-15T19:20Z）之后。 */
const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const FUND_A = "fund:CN:000001";
const FUND_B = "fund:CN:161725";
const FUND_INS = [
  { id: FUND_A, name: { zh: "华夏成长混合", en: "HXCZ Mix" }, providerSymbols: { tiantian: "000001" } },
  { id: FUND_B, name: { zh: "天弘中证食品饮料", en: "TH Food" }, providerSymbols: { tiantian: "161725" } },
];

function ok(bytes) {
  return { statusCode: 200, headers: {}, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) };
}
/* 假传输：按先匹配的路由应答；路由抛错＝传输层归一后的错误（不匹配 → network）。 */
function fakeTransport(routes) {
  const calls = [];
  return {
    calls,
    async fetch(url) {
      calls.push({ url });
      for (const r of routes) if (r.test(url)) return r.respond(url);
      throw m.mktErr("network", "no fixture route for url: " + url);
    },
  };
}

/* ---------- 夹具（结构锚自 sp-1 净值页 / sp-3 检索 / sp-5 档案页 / sp-6 lhb） ---------- */
const TT_CHROME = "<table><tr><th>热点推荐&nbsp;手机买基金</th><th>基金数据</th><th>基金交易登录|开户</th><th>服务指南</th></tr></table>";
function ttNavHtml(navDate, unitNav, accNav) {
  return TT_CHROME +
    "<table><tr><th>净值日期</th><th>单位净值</th><th>累计净值</th><th>周增长率</th><th>日增长率</th></tr>" +
    "<tr><td>" + navDate + "</td><td>" + unitNav + "</td><td>" + accNav + "</td><td>0.88%</td><td>0.12%</td></tr></table>";
}
function ttSearchEnvelope(codes) {
  return JSON.stringify({
    ErrCode: 0, ErrMsg: "<str>",
    Datas: codes.map((c) => ({ HIGHTLIGHT: "<str>", _id: 1, CODE: c, NAME: "华夏成长混合" + c, JP: "HX",
      CATEGORY: 3, CATEGORYDESC: "混合型-偏股", STOCKMARKET: null, BACKCODE: 0, MatchCount: 10,
      FundBaseInfo: "<str>", StockHolder: null, ZTJJInfo: "", SEARCHWEIGHT: 1, NEWTEXCH: "" })),
  });
}
function lhbSourceRow(code) {
  return {
    SECUCODE: code, SECURITY_CODE: 600072, SECURITY_NAME_ABBR: "样本股" + code, TRADE_DATE: "2026-12-15",
    MARKET: "上海主板", CLOSE_PRICE: 12.34, CHANGE_RATE: 10.01, TURNOVERRATE: 5.6, FREE_MARKET_CAP: 12300000000,
    BILLBOARD_DEAL_AMT: 250000000, BILLBOARD_BUY_AMT: 180000000, BILLBOARD_SELL_AMT: 70000000,
    BILLBOARD_NET_AMT: 110000000, DEAL_AMOUNT_RATIO: 11.2, EXPLANATION: "日涨幅偏离值达7%的证券",
    BUY_SEAT_NEW: "机构专用", SELL_SEAT_NEW: "样本证券营业部",
  };
}
function dcEnvelope(rows, count) {
  return JSON.stringify({ success: true, code: 0, message: "ok", result: { data: rows, count, pages: 17 }, message2: null });
}

/* 全装配：真登记表 × 配置启用两源（基金条目进目录 → fund.nav.latest 进路由）→ 真 facade。 */
function buildService(transport, extraConfig) {
  const svc = m.mktCreateService({
    now: () => NOW,
    jitter: () => 0,
    config: Object.assign({
      providers: { tiantian: { enabled: true }, "eastmoney-data": { enabled: true } },
      market_instruments_custom: FUND_INS.slice(),
    }, extraConfig || {}),
    transport,
  });
  svc.enable();
  return svc;
}
/* nav.latest 换基 lsjz（D-e2e）：夹具同步——f10/lsjz 首页含 DWJZ/LJJZ（行序 desc，提供层取最新观察日） */
const ttLsjzEnv = (navDate, unitNav, accNav) => JSON.stringify({ ErrCode: 0, ErrMsg: null, TotalCount: "600", PageSize: "14", PageIndex: "1", Expansion: null, Data: { LSJZList: [
  { FSRQ: navDate, DWJZ: String(unitNav), LJJZ: String(accNav), JZZZL: "0.55", SGZT: "开放申购", SHZT: "开放赎回", FHFC: "" },
] } });
const fundRoutes = (extra) => [
  { test: (u) => u.indexOf("f10/lsjz?fundCode=000001") >= 0, respond: () => ok(ttLsjzEnv("2026-12-15", 1.2345, 2.876)) },
  { test: (u) => u.indexOf("f10/lsjz?fundCode=161725") >= 0, respond: () => ok(ttLsjzEnv("2026-12-14", 2.1, 2.1)) },
].concat(extra || []);

/* ================================================================== fund.nav.latest 批量路径 */
test("[M2-FS-01] L.query('fund.nav.latest')：批次形状 {navs,failures} 单信封；逐项行带 NAV 字段；未路由单只失败不连坐", async () => {
  const t = fakeTransport(fundRoutes());
  const svc = buildService(t);
  try {
    const r = await svc.query({ capability: "fund.nav.latest", params: { instrumentIds: [FUND_A, FUND_B, "fund:CN:999999"] }, requestId: "t1" });
    assert.equal(r.error, null, "部分成功不是整批错误");
    assert.equal(r.quality.status, "partial");
    assert.ok(Array.isArray(r.data.navs) && Array.isArray(r.data.failures), "挂载冻结形状：data={navs,failures}");
    assert.deepEqual(r.data.navs.map((n) => n.instrumentId).sort(), [FUND_A, FUND_B]);
    const a = r.data.navs.find((n) => n.instrumentId === FUND_A);
    assert.equal(a.navDate, "2026-12-15");
    assert.equal(a.unitNav, 1.2345);
    assert.equal(a.accumulatedNav, 2.876);
    assert.ok(Array.isArray(r.data.failures) && r.data.failures.length === 1, "单只失败不连坐");
    assert.equal(r.data.failures[0].instrumentId, "fund:CN:999999");
    assert.ok(r.data.failures[0].code && r.data.failures[0].message, "失败行带 code/message");
    assert.equal(r.source.providerId, "tiantian", "批次级 source 取成功链");
    assert.ok(Array.isArray(r.quality.missingFields) && r.quality.missingFields.indexOf("fund:CN:999999") >= 0);
  } finally {
    svc.dispose();
  }
});

test("[M2-FS-02] 逐项 L2：TTL 内重复查询命中 services/07-funds 逐项键，零出网；强制刷（refresh）绕 TTL 回上游", async () => {
  const t = fakeTransport(fundRoutes());
  const svc = buildService(t);
  try {
    const q1 = await svc.query({ capability: "fund.nav.latest", params: { instrumentIds: [FUND_A, FUND_B] }, requestId: "t1" });
    assert.equal(q1.data.navs.length, 2);
    const callsAfterFirst = t.calls.length;
    assert.ok(callsAfterFirst === 2, "两只基金各一次净值页请求");
    const q2 = await svc.query({ capability: "fund.nav.latest", params: { instrumentIds: [FUND_A, FUND_B] }, requestId: "t2" });
    assert.equal(t.calls.length, callsAfterFirst, "逐项缓存命中：零新增出网");
    assert.equal(q2.data.navs.length, 2);
    /* 手动刷新绕 TTL（不绕预算/熔断）：重新出网 */
    const outs = await svc.refresh({ scope: "funds", instrumentIds: [FUND_A, FUND_B] });
    assert.equal(outs.length, 1, "≤32 只一片：一个任务");
    assert.equal(outs[0].data.navs.length, 2);
    assert.ok(t.calls.length > callsAfterFirst, "refresh 绕 TTL：重新出网");
  } finally {
    svc.dispose();
  }
});

/* ================================================================== fund.profile / fund.search */
test("[M2-FS-03] fund.profile 单资产：档案透传（data.profile）；fund.search 检索页透传（data.items）", async () => {
  const profileHtml = TT_CHROME +
    "<table>" +
    "<tr><th>基金全称</th><td>华夏成长混合型证券投资基金</td><th>基金简称</th><td>华夏成长混合</td></tr>" +
    "<tr><th>基金代码</th><td>000001</td><th>基金类型</th><td>混合型</td></tr>" +
    "<tr><th>成立日期/规模</th><td>2001年12月18日 / 32.356亿份</td></tr>" +
    "<tr><th>资产规模</th><td>45.98亿元（2026-09-30披露）</td><th>份额规模</th><td>32.1207亿份</td></tr>" +
    "<tr><th>基金管理人</th><td>华夏基金</td><th>基金托管人</th><td>建设银行</td></tr>" +
    "<tr><th>基金经理人</th><td>张三</td><th>管理费率</th><td>1.50%</td></tr>" +
    "<tr><th>托管费率</th><td>0.25%</td><th>风险收益特征</th><td>中风险</td></tr>" +
    "</table>";
  const t = fakeTransport(fundRoutes([
    { test: (u) => u.indexOf("fund.eastmoney.com/") >= 0, respond: () => ok(profileHtml) },
    { test: (u) => u.indexOf("fundsuggest.eastmoney.com") >= 0, respond: () => ok(ttSearchEnvelope(["000001", "000021"])) },
  ]));
  const svc = buildService(t);
  try {
    const pr = await svc.query({ capability: "fund.profile", instrumentId: FUND_A, params: { instrumentId: FUND_A }, requestId: "t3" });
    assert.equal(pr.error, null);
    assert.equal(pr.data.profile.manager, "华夏基金");
    assert.equal(pr.data.profile.instrumentId, FUND_A);
    const sr = await svc.query({ capability: "fund.search", params: { keyword: "华夏" }, requestId: "t4" });
    assert.equal(sr.error, null);
    assert.equal(sr.data.items.length, 2);
    assert.equal(sr.data.items[0].code, "000001");
  } finally {
    svc.dispose();
  }
});

/* ================================================================== disclosure.list */
test("[M2-FS-04] disclosure.list：契约 dataCenter 形状 {list,date,rows,page,sources,coverage}；行归一映射；L2 缓存命中零出网", async () => {
  const t = fakeTransport([
    { test: (u) => u.indexOf("datacenter-web.eastmoney.com") >= 0 && u.indexOf("RPT_DAILYBILLBOARD_DETAILSNEW") >= 0,
      respond: () => ok(dcEnvelope([lhbSourceRow("600072.SH"), lhbSourceRow("600073.SH")], 85)) },
  ]);
  const svc = buildService(t);
  try {
    const r = await svc.query({ capability: "disclosure.list", params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 }, requestId: "t5" });
    assert.equal(r.error, null);
    assert.deepEqual(Object.keys(r.data).sort(), ["coverage", "date", "list", "page", "rows", "sources"]);
    assert.equal(r.data.list, "lhb");
    assert.equal(r.data.date, "2026-12-15");
    assert.equal(r.data.page.total, 85);
    assert.deepEqual(r.data.sources, ["eastmoney-data"]);
    assert.deepEqual(r.data.coverage, { lists: ["lhb", "dazong"] }, "覆盖口径＝已实现子列表");
    const row = r.data.rows[0];
    assert.equal(row.code, "600072.SH", "行归一映射（SECUCODE→code）");
    assert.equal(row.dealAmt, 250000000, "BILLBOARD_DEAL_AMT→dealAmt");
    assert.equal(row.name, "样本股600072.SH");
    assert.equal(t.calls.length, 1);
    const r2 = await svc.query({ capability: "disclosure.list", params: { list: "lhb", date: "2026-12-15", limit: 5, offset: 0 }, requestId: "t6" });
    assert.equal(t.calls.length, 1, "TTL 内命中 L2：零新增出网");
    assert.equal(r2.data.rows.length, 2);
    /* 缺 date：services/09 解「最近已收盘的 SSE 交易日」后放行（解出值随信封回读；落到具体某天才出网） */
    const defaulted = await svc.query({ capability: "disclosure.list", params: { list: "lhb" }, requestId: "t7" });
    assert.equal(defaulted.error, null);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(defaulted.data.date), "缺省日期已解出");
    assert.equal(t.calls.length, 2, "缺省日期正常出网一次");
  } finally {
    svc.dispose();
  }
});

/* ================================================================== refresh（facade 层） */
test("[M2-FS-05] refresh：funds 分片批量（≤32/片）、空集零任务、dataCenter 单任务带 list/date、缺 list 拒", async () => {
  const t = fakeTransport(fundRoutes([
    { test: (u) => u.indexOf("datacenter-web.eastmoney.com") >= 0, respond: () => ok(dcEnvelope([lhbSourceRow("600072.SH")], 85)) },
  ]));
  const svc = buildService(t);
  try {
    const empty = await svc.refresh({ scope: "funds", instrumentIds: [] });
    assert.deepEqual(empty, [], "空集零任务");
    const many = Array.from({ length: 33 }, (_, i) => "fund:CN:" + String(100000 + i).slice(1));
    const outs = await svc.refresh({ scope: "funds", instrumentIds: many });
    assert.equal(outs.length, 2, "33 只 → 两片（32+1）");
    const dc = await svc.refresh({ scope: "dataCenter", list: "lhb", date: "2026-12-15" });
    assert.equal(dc.length, 1);
    assert.equal(dc[0].data.list, "lhb");
    const noList = await svc.refresh({ scope: "dataCenter" });
    assert.equal(noList.length, 1);
    assert.equal(noList[0].error && noList[0].error.code, "invalid_data", "缺 list 纵深防御");
    /* A7：sectors scope 转正（SINA 行业列表一页任务）——假传输无夹具路由 → 任务按 unavailable 收场 */
    const sectors = await svc.refresh({ scope: "sectors" });
    assert.equal(sectors.length, 1);
    assert.equal(sectors[0].error && sectors[0].error.code, "unavailable", "sectors 放行：任务落无源 unavailable");
    const unknown = await svc.refresh({ scope: "heatmap" });
    assert.equal(unknown[0].error && unknown[0].error.code, "invalid_data", "未接 scope 仍拒");
  } finally {
    svc.dispose();
  }
});

/* ================================================================== refresh（lifecycle 层）：scope 表装配 */
test("[M2-FS-06] lifecycle refresh scope 表：funds/dataCenter/sectors（A7）放行（未启引擎落到 no_owner，不再是 unknown scope）；heatmap 仍拒", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m2-fs-lifecycle-"));
  try {
    const L = m.mktCreateLifecycle({ dataPath: dir });
    L.applyConfig({ enabled: true });
    const noOwner = await L.refresh({ scope: "funds", instrumentIds: [FUND_A] });
    assert.equal(noOwner.length, 1);
    assert.equal(noOwner[0].error && noOwner[0].error.code, "no_owner", "过了 scope 表：按引擎角色收场");
    const noOwnerDc = await L.refresh({ scope: "dataCenter", list: "lhb" });
    assert.equal(noOwnerDc[0].error && noOwnerDc[0].error.code, "no_owner");
    const noList = await L.refresh({ scope: "dataCenter" });
    assert.equal(noList[0].error && noList[0].error.code, "invalid_data", "dataCenter 必带 list（lifecycle 纵深防御）");
    const noOwnerSectors = await L.refresh({ scope: "sectors" });
    assert.equal(noOwnerSectors[0].error && noOwnerSectors[0].error.code, "no_owner", "A7：sectors 过 scope 表");
    const unknown = await L.refresh({ scope: "heatmap" });
    assert.equal(unknown[0].error && unknown[0].error.code, "invalid_data");
    assert.equal(unknown[0].error && unknown[0].error.message, "unknown refresh scope");
    L.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
