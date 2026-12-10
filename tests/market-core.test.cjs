/* tests/market-core.test.cjs —— MC-CORE-01..10：资产身份、类型校验、清洗、时间。
 * 全部离线：只加载 core 层切片，零网络、零 DNS。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const core = loadMarket({
  layers: ["core"],
  expose: [
    "MKT_ERRORS", "MKT_PROTOCOL_VERSION", "mktErr", "mktScrubText", "mktScrubErr", "mktIsOwn",
    "mktNum", "mktRound", "mktNormalizeQuote", "mktNormalizePoint", "mktNormalizeEvent",
    "mktNormalizeNewsItem", "mktFreshnessOf", "mktMakeResult", "mktTradingDate",
    "mktParseBeijingTime", "mktParseBeijingCompact", "mktNextBjMidnight", "mktBjDay",
    "MKT_INSTRUMENTS", "mktInstrumentOf", "mktInstrumentIdByProviderSymbol", "mktSameInstrument",
    "mktSearchInstruments", "mktValidateQueryParams", "mktValidateRequestId",
    "MKT_LIMITS", "MKT_DAILY_BUDGET", "MKT_TTL", "MKT_HOSTS", "MKT_CAPABILITIES_STAGE_A",
  ],
});

test("[MC-CORE-01] 未登记 instrumentId 查不到目录，支持 fail-closed", () => {
  // V4 变更：A 目录 37 → 126 项（117 项 + 美国财政部票面收益率曲线独有的 9 个期限），A 股个股（如 equity:SZSE:000001 平安银行）已入册；
  // fail-closed 不变量保持：未登记 id 一律 undefined。
  assert.equal(core.mktInstrumentOf("equity:SZSE:999999"), undefined);   // 未登记的个股 id
  assert.equal(core.mktInstrumentOf("commodity:spot:XAUUSD").symbol, "XAUUSD");
  assert.equal(core.mktInstrumentOf(""), undefined);
  assert.equal(core.mktInstrumentOf(null), undefined);
  assert.equal(core.MKT_INSTRUMENTS.length, 126);   // 契约分册 §2：V4 目录 126 项
  // 目录内 126 项 id 唯一
  const ids = new Set(core.MKT_INSTRUMENTS.map((i) => i.id));
  assert.equal(ids.size, 126);
});

test("[MC-CORE-02] __proto__/constructor 作 id/host/参数名不穿透任何查表", () => {
  const table = Object.create(null);
  table.good = 1;
  assert.equal(core.mktIsOwn(table, "good"), 1);
  assert.equal(core.mktIsOwn(table, "__proto__"), undefined);
  assert.equal(core.mktIsOwn(table, "constructor"), undefined);
  assert.equal(core.mktIsOwn(table, "toString"), undefined);
  const inherited = Object.create({ hole: 42 });
  inherited.own = 7;
  assert.equal(core.mktIsOwn(inherited, "hole"), undefined);   // 原型链属性不算
  assert.equal(core.mktIsOwn(inherited, "own"), 7);
  assert.equal(core.mktIsOwn({}, "__proto__"), undefined);
});

test("[MC-CORE-03] Quote/IntradayPoint/CalendarEvent/NewsItem 缺字段一律 null，绝不伪造 0", () => {
  const q = core.mktNormalizeQuote({});
  for (const k of ["instrumentId", "price", "change", "changePercent", "open", "high", "low", "previousClose", "volume", "currency", "quoteUnit"]) {
    assert.equal(q[k], null, "quote." + k);
  }
  const p = core.mktNormalizePoint(undefined);
  assert.deepEqual([p.timestamp, p.price, p.volume], [null, null, null]);
  assert.equal(Object.keys(p).some((k) => ["open", "high", "low", "close"].indexOf(k) >= 0), false);   // 无 OHLC
  const e = core.mktNormalizeEvent(null);
  assert.equal(e.scheduledAt, null);
  assert.equal(e.importance, null);
  assert.equal(e.status, null);
  assert.equal(e.affect, null, "event.affect 缺失 → null");
  assert.equal(core.mktNormalizeEvent({ affect: "利多" }).affect, null, "上游方向文案不得直通，只收方向码");
  assert.equal(core.mktNormalizeEvent({ affect: "bullish" }).affect, "bullish");
  assert.equal(core.mktNormalizeEvent({ affect: "bearish" }).affect, "bearish");
  const n = core.mktNormalizeNewsItem(undefined);
  assert.equal(n.publishedAt, null);
  assert.equal(n.importance, null);
});

test("[MC-CORE-04] 非有限数（NaN/Infinity/空白串/超精度）→ null，不冒充 0", () => {
  assert.equal(core.mktNum("abc"), null);
  assert.equal(core.mktNum(NaN), null);
  assert.equal(core.mktNum(Infinity), null);
  assert.equal(core.mktNum(-Infinity), null);
  assert.equal(core.mktNum(" "), null);          // 空白串不是 0
  assert.equal(core.mktNum("1e999"), null);      // 溢出成 Infinity
  assert.equal(core.mktNum({}), null);
  assert.equal(core.mktNum("0"), 0);             // 真实 0 合法（如涨跌 0.00）
  assert.equal(core.mktNum(0), 0);
  assert.equal(core.mktRound("x", 2), null);
});

test("[MC-CORE-05] changePercent 是百分数口径，数据层不写颜色", () => {
  const q = core.mktNormalizeQuote({ instrumentId: "x", changePercent: -0.17 });
  assert.equal(q.changePercent, -0.17);   // 跌 0.17%，不是小数比例
  assert.equal(Object.keys(q).some((k) => /color|up|down|rail/i.test(k)), false);
});

test("[MC-CORE-06] providerTimestamp 缺失 → null + unknown，fetchedAt 不冒充", () => {
  assert.equal(core.mktFreshnessOf(null, 1000), "unknown");
  assert.equal(core.mktFreshnessOf(undefined, 1000), "unknown");
  const r = core.mktMakeResult(null, { timing: { fetchedAt: 999 } });
  assert.equal(r.timing.providerTimestamp, null);
  assert.equal(r.quality.freshness, "unknown");
  assert.equal(r.quality.marketStatus, "unknown");   // A 阶段恒 unknown
  // Δ 阈值：≤120s live；>120s delayed（>10min 仍 delayed + 警告由调用方加）
  assert.equal(core.mktFreshnessOf(1000000 - 60 * 1000, 1000000), "live");
  assert.equal(core.mktFreshnessOf(1000000 - 121 * 1000, 1000000), "delayed");
});

test("[MC-CORE-07] tradingDate 按市场时区日切；OTC 按 UTC；北京时间串正确换算", () => {
  const t = Date.UTC(2026, 11, 3, 17, 30, 0);   // 北京时间 12-04 01:30
  assert.equal(core.mktTradingDate("Asia/Shanghai", t), "2026-12-04");
  assert.equal(core.mktTradingDate("UTC", t), "2026-12-03");        // OTC 按 UTC
  assert.equal(core.mktTradingDate("America/New_York", t), "2026-12-03");
  assert.equal(core.mktParseBeijingTime("2026-12-04", "00:30"), Date.UTC(2026, 11, 3, 16, 30));
  assert.equal(core.mktParseBeijingTime("2026/12/04", "15:30:05"), Date.UTC(2026, 11, 4, 7, 30, 5));
  assert.equal(core.mktParseBeijingTime("bad", "00:30"), null);
  assert.equal(core.mktParseBeijingCompact("20261204153000"), Date.UTC(2026, 11, 4, 7, 30, 0));
  assert.equal(core.mktParseBeijingCompact("20261204"), null);
  // UTC+8 日预算锚点：北京 12-04 04:00 → 当日北京 0 点已过，下一锚点是 12-05 0 点（UTC 12-04 16:00）
  const ms = Date.UTC(2026, 11, 3, 20, 0, 0);
  assert.equal(core.mktNextBjMidnight(ms), Date.UTC(2026, 11, 4, 16, 0, 0));
  assert.match(core.mktBjDay(ms), /^2026-12-04$/);
});

test("[MC-CORE-08] index:SSE:000001 ≠ equity:SZSE:000001；sz000001 可达也不路由", () => {
  const sse = core.mktInstrumentOf("index:SSE:000001");
  assert.ok(sse);
  assert.equal(sse.providerSymbols.tencent, "sh000001");
  // 两个腾讯符号都可达，但目录只登记了指数；个股不进目录 → 反查不到 → 不路由
  assert.equal(core.mktInstrumentIdByProviderSymbol("tencent", "sh000001"), "index:SSE:000001");
  assert.equal(core.mktInstrumentIdByProviderSymbol("tencent", "sz000001"), undefined);
  assert.equal(core.mktSameInstrument("index:SSE:000001", "equity:SZSE:000001"), false);
});

test("[MC-CORE-09] 期货连续 ≠ 现货；USD ≠ USDT（assetType 不同不等价）", () => {
  const cl = core.mktInstrumentOf("futures:NYMEX:CL:continuous");
  const au = core.mktInstrumentOf("commodity:spot:XAUUSD");
  assert.equal(cl.kind, "future_continuous");
  assert.equal(au.kind, "spot");
  assert.equal(core.mktSameInstrument(cl.id, au.id), false);   // 只有同一 id 等价
  // V4 变更：crypto 已入 A 目录（27 项，kind:"crypto"）——「A 目录无 crypto」旧前提失效；
  // USD ≠ USDT 不变量保持为：目录无任何 USDT 计价资产，且 crypto 与 USD 外汇对绝不因币种同名而等价。
  const btc = core.mktInstrumentOf("crypto:spot:BTCUSD");
  assert.equal(btc.kind, "crypto");
  assert.equal(core.MKT_INSTRUMENTS.some((i) => i.currency === "USDT"), false, "无 USDT 计价资产");
  assert.equal(core.mktSameInstrument(btc.id, "fx:USD:JPY"), false);
  assert.equal(core.mktSameInstrument(btc.id, "commodity:spot:XAUUSD"), false);
  // 同一 ID 内换源允许：CL 的新浪与腾讯符号都挂在同一资产上
  // V4 变更：金十退役，原 jin10:"USOIL" 符号已从目录移除，不再挂任何 providerSymbols
  assert.equal(cl.providerSymbols.sina, "hf_CL");
  assert.equal(cl.providerSymbols.tencent, "hf_CL");
  assert.equal(cl.providerSymbols.jin10, undefined);
  assert.equal(core.mktInstrumentIdByProviderSymbol("jin10", "USOIL"), undefined);
});

test("[MC-CORE-10] Token 清洗：原文→sk-…，错误/结果出口统一过 scrub", () => {
  const token = "abcdef1234567890abcdef1234567890";
  const e = core.mktScrubErr(core.mktErr("network", "request failed with Bearer " + token));
  assert.equal(e.code, "network");
  assert.ok(e.message.indexOf("sk-") >= 0, "message 已清洗");
  assert.equal(e.message.indexOf(token), -1, "原文不出现在 message");
  const e2 = core.mktScrubErr(core.mktErr("http", "https://x/y?token=SECRETVALUE&z=1"));
  assert.equal(e2.message.indexOf("SECRETVALUE"), -1);
  const e3 = core.mktScrubText("Authorization: Basic QUJDREVGRw==" + "\u0007bell");
  assert.equal(e3.indexOf("QUJDREVGRw"), -1);
  assert.equal(e3.indexOf("\u0007"), -1, "控制字符被清");
  const long = "x".repeat(500);
  assert.ok(core.mktScrubText(long).length <= 201);
  // 未知错误对象收敛为 unavailable；码表 16 个且唯一
  assert.equal(core.mktScrubErr(new Error("boom")).code, "unavailable");
  assert.equal(core.MKT_ERRORS.length, 16);
  assert.equal(new Set(core.MKT_ERRORS).size, 16);
  assert.equal(core.MKT_PROTOCOL_VERSION, 2);   // V4 变更：网关协议版本 1 → 2（NO_MCP，不跨版本混跑）
  // 查询白名单：未列字段拒绝
  assert.equal(core.mktValidateQueryParams("quote.latest", { junk: 1 }).ok, false);
  assert.equal(core.mktValidateQueryParams("chart.intraday", { range: "2h" }).ok, false);
  assert.equal(core.mktValidateQueryParams("quote.batch", { instrumentIds: ["a", "a"] }).normalized.instrumentIds.length, 1);
  assert.equal(core.mktValidateRequestId("../etc"), null);
});

test("[MC-CORE-11] instrument.search 的 keyword 可省略：省略或空白列出目录（limit 缺省 20），market 过滤仍生效", () => {
  // 真机缺陷回归：挂载层用 { limit: 50 } 取自选「添加资产」的目录，此前被 required 校验拒绝 → 目录恒为空
  assert.equal(core.mktValidateQueryParams("instrument.search", { limit: 50 }).ok, true, "不带 keyword 合法");
  assert.equal(core.mktValidateQueryParams("instrument.search", {}).ok, true);
  assert.equal(core.mktValidateQueryParams("instrument.search", { keyword: "" }).ok, true, "空串合法");
  assert.equal(core.mktValidateQueryParams("instrument.search", { keyword: "x".repeat(65) }).ok, false, "长度上限不变");
  assert.equal(core.mktValidateQueryParams("instrument.search", { keyword: 5 }).ok, false, "类型仍是 string");
  // V4 变更：目录 37 → 126 项；mktSearchInstruments 返回 {items,total,offset,limit} 分页对象而非数组
  const total = core.MKT_INSTRUMENTS.length;
  assert.equal(total, 126, "契约分册 §2：V4 目录全表 126 项");
  assert.equal(core.mktSearchInstruments(undefined, undefined, 50).items.length, 50, "省略 → 全表按页取（单页上限 50）");
  assert.equal(core.mktSearchInstruments(undefined, undefined, 50).total, 126, "total 仍是全表数");
  assert.equal(core.mktSearchInstruments("   ", null, 50).items.length, 50, "空白 → 不过滤");
  assert.equal(core.mktSearchInstruments(undefined, null, undefined).items.length, 20, "limit 缺省 20");
  assert.equal(core.mktSearchInstruments(undefined, null, 5).items.length, 5, "limit 仍生效");
  const ex = core.MKT_INSTRUMENTS[0].exchange;   // "OTC"
  const byMarket = core.mktSearchInstruments("", ex, 50);
  assert.equal(byMarket.items.length, 22, "market 过滤仍生效（V4：OTC = 5 贵金属/铜 + 17 外汇对）");
  assert.ok(byMarket.items.every((x) => x.exchange === ex || x.kind === String(ex).toLowerCase()));
  assert.equal(core.mktSearchInstruments("XAU", null, 50).items.length, 1, "带关键字仍按关键字过滤");
  assert.equal(core.mktSearchInstruments("不存在的关键字", null, 50).items.length, 0);
  // 分页语义（V4 新增）：offset 跳过前页、条目带 providerIds 与 custom 标记
  const p1 = core.mktSearchInstruments(undefined, null, 10, 0);
  const p2 = core.mktSearchInstruments(undefined, null, 10, 10);
  assert.deepEqual(p1.items.map((x) => x.instrumentId), core.mktSearchInstruments(undefined, null, 20, 0).items.slice(0, 10).map((x) => x.instrumentId));
  assert.notDeepEqual(p1.items.map((x) => x.instrumentId), p2.items.map((x) => x.instrumentId), "offset 推进窗口");
  assert.equal(p2.offset, 10);
  assert.ok(p1.items.every((x) => Array.isArray(x.providerIds) && x.custom === false), "条目带 providerIds/custom");
});
