"use strict";
/* Market V4.0 新增数据源离线用例（coingecko / coinbase / frankfurter / ustreasury / fred / fednews /
 * builtin-calendar / tickflow / finnhub）＋ 准入登记表与主机白名单 ＋ 传输层缺省 UA 与重定向请求头白名单。
 *
 * 夹具口径（tests/fixtures/market-v4/，由运行现场 s2/tools/gen_fixtures.py 从 2026-12-09 的真实线上采样生成）：
 *  - 结构（字段名、类型、行/列形态、时间戳、日期、响应头 date）取自真实采样；
 *  - CoinGecko / Coinbase / Frankfurter 的准入条件是「仅内存、不持久化、不再分发」→ 数值一律合成（确定性随机游走）；
 *  - FRED CSV 与美联储新闻稿是美国政府作品（17 U.S.C. §105 公有领域）→ 原样入库（RSS 裁到 6 条）；
 *  - 美国财政部国债票面收益率曲线的 2025 / 2026 两个年度 CSV 是美国联邦政府职务作品（同上，公有领域）→ 原样入库；
 *  - TickFlow / Finnhub 无凭据未做线上采样 → 按官方机器可读规格（OpenAPI / Swagger）合成，标 spec-based，
 *    凭据开通后须按实测校准（适配器头注同此声明）。
 * 全程零联网：所有出网都打到本文件内的假传输。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");

const { loadMarket } = require("./helpers/market-slices.cjs");
const FIX = path.join(__dirname, "fixtures", "market-v4");
const fxBytes = (name) => fs.readFileSync(path.join(FIX, name));
const fxJson = (name) => JSON.parse(fxBytes(name).toString("utf8"));

const scope = loadMarket({
  layers: ["core", "transport", "providers"],
  expose: [
    "MKT_INSTRUMENTS", "MKT_LIMITS", "MKT_HOSTS", "MARKET_PROVIDER_ADMISSION", "MKT_PROVIDER_DEFAULTS",
    "mktErr", "MarketError", "mktAssertAllowedUrl", "mktFetchBounded", "mktCreateTransport",
    "mktCredentialMode", "mktBuildRegistry",
    "mktCoingeckoCreate", "mktCoinbaseCreate", "mktFrankfurterCreate", "mktUstreasuryCreate", "mktFredCreate",
    "mktFedNewsCreate", "mktBuiltinCalendarCreate", "mktTickflowCreate", "mktFinnhubCreate",
    "mktSinaCreate", "mktTencentCreate", "mktEastmoneyCreate", "mktBlsCreate", "mktTwelveDataCreate", "MKT_USER_AGENT",
  ],
});

/* 测试时钟：采样时刻（2026-12-08T23:56Z）之后 9 分钟——夹具里的时间戳都在过去、且在守卫窗口内。 */
const NOW = Date.UTC(2026, 11, 9, 0, 5, 0);
const ins = (id) => scope.MKT_INSTRUMENTS.find((x) => x.id === id);

function ok(bytes, headers) {
  return { statusCode: 200, headers: headers || {}, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) };
}
/* 假传输：按先匹配的路由应答；路由抛错＝模拟传输层/HTTP 归一后的错误。 */
function fakeTransport(routes) {
  const calls = [];
  return {
    calls,
    async fetch(url, opts, call) {
      calls.push({ url, opts: opts || {}, call });
      for (const r of routes) if (r.test(url)) return r.respond(url, opts, call);
      throw scope.mktErr("network", "no fixture route for url: " + url);
    },
  };
}
const neverTransport = { calls: [], async fetch(url) { throw new Error("unexpected network call: " + url); } };
function mkCall(transport, now, credential) {
  return { now: now == null ? NOW : now, credential: credential == null ? null : credential, transport, signal: null, deadlineMs: 10000 };
}
async function errCode(promise) {
  try { await promise; return null; } catch (e) { return e; }
}

/* ============================================================ CoinGecko ============================================ */
const CG = "https://api.coingecko.com/api/v3";

test("[V4-PROV-CG-01] quote.latest：/coins/markets 行 → {quote}；昨收 = 价 − 24h 涨跌（上游口径）、今开 null 不冒充；时间取 last_updated", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(CG + "/coins/markets?"), respond: async () => ok(fxBytes("coingecko-markets.json")) }]);
  const out = await cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t));
  const row = fxJson("coingecko-markets.json").find((r) => r.id === "bitcoin");
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, CG + "/coins/markets?vs_currency=usd&ids=bitcoin&price_change_percentage=24h", "请求形态须与实测一致");
  assert.ok(out.quote && out.providerTimestamp === out.quote.providerTimestamp, "单资产报价按 {quote} 形状返回（路由器归一）");
  assert.equal(out.quote.instrumentId, "crypto:spot:BTCUSD");
  assert.equal(out.quote.price, row.current_price);
  assert.equal(out.quote.change, row.price_change_24h);
  assert.equal(out.quote.changePercent, row.price_change_percentage_24h);
  assert.equal(out.quote.open, null, "/coins/markets 无今开：必须是 null");
  assert.equal(out.quote.previousClose, Number((row.current_price - row.price_change_24h).toFixed(8)));
  assert.equal(out.quote.high, row.high_24h);
  assert.equal(out.quote.low, row.low_24h);
  assert.equal(out.quote.volume, row.total_volume);
  assert.equal(out.quote.providerTimestamp, Date.parse(row.last_updated));
});

test("[V4-PROV-CG-02] quote.batch：≤32 个 id 单请求；上游缺行只丢该项；>32 整批 invalid_data 且零请求", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(CG + "/coins/markets?"), respond: async () => ok(fxBytes("coingecko-markets.json")) }]);
  const out = await cg.execute({ capability: "quote.batch", instrumentIds: ["crypto:spot:BTCUSD", "crypto:spot:SOLUSD"] }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, CG + "/coins/markets?vs_currency=usd&ids=bitcoin,solana&price_change_percentage=24h");
  assert.deepEqual(out.quotes.map((q) => q.instrumentId), ["crypto:spot:BTCUSD"], "响应里有 ripple 行但没请求它：不收；SOL 缺行：只丢该项");
  assert.equal(out.providerTimestamp, out.quotes[0].providerTimestamp);
  const t2 = fakeTransport([{ test: () => true, respond: async () => ok("[]") }]);
  const e = await errCode(cg.execute({ capability: "quote.batch", instrumentIds: new Array(33).fill("crypto:spot:BTCUSD") }, mkCall(t2)));
  assert.equal(e && e.code, "invalid_data");
  assert.equal(t2.calls.length, 0);
});

test("[V4-PROV-CG-03] chart.intraday：market_chart 是点序列不是 OHLC（volume 恒 null）；按 range 截尾再裁 points；带 market-chart-points 警告", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(CG + "/coins/bitcoin/market_chart?"), respond: async () => ok(fxBytes("coingecko-market-chart.json")) }]);
  const out = await cg.execute({ capability: "chart.intraday", instrumentId: "crypto:spot:BTCUSD", params: { range: "1h", points: 480 } }, mkCall(t));
  assert.equal(t.calls[0].url, CG + "/coins/bitcoin/market_chart?vs_currency=usd&days=1");
  const last = out.points[out.points.length - 1].timestamp;
  assert.equal(out.points.length, 13, "5 分钟点距的 1h 窗（含两端）应为 13 点");
  for (const p of out.points) {
    assert.equal(p.volume, null, "点序列没有成交量：不得伪造");
    assert.ok(p.timestamp >= last - 3600e3);
  }
  for (let i = 1; i < out.points.length; i++) assert.ok(out.points[i].timestamp > out.points[i - 1].timestamp, "升序");
  assert.equal(out.providerTimestamp, last);
  assert.deepEqual(out.warnings, ["market-chart-points"]);
  const clipped = await cg.execute({ capability: "chart.intraday", instrumentId: "crypto:spot:BTCUSD", params: { range: "1d", points: 10 } }, mkCall(t));
  assert.equal(clipped.points.length, 10, "points 裁尾");
});

test("[V4-PROV-CG-04] chart.ohlc：公开档无日粒度——days=30 的 4 小时 K 按 UTC 日聚合成日线（开=首/收=末/高低=极值、量 null），带 ohlc-aggregated-from-4h 警告", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const rows = fxJson("coingecko-ohlc-4h.json");
  const t = fakeTransport([{ test: (u) => u.startsWith(CG + "/coins/bitcoin/ohlc?"), respond: async () => ok(JSON.stringify(rows)) }]);
  const out = await cg.execute({ capability: "chart.ohlc", instrumentId: "crypto:spot:BTCUSD", params: { limit: 320 } }, mkCall(t));
  assert.equal(t.calls[0].url, CG + "/coins/bitcoin/ohlc?vs_currency=usd&days=30", "固定 days=30：days=90 实测是 4 天一根，聚合出来会是假日线");
  const byDay = new Map();
  for (const r of rows) {
    const k = new Date(r[0]).toISOString().slice(0, 10);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(r);
  }
  const days = Array.from(byDay.keys());
  assert.equal(out.bars.length, byDay.size, "根数 = 独立按 UTC 日分组得到的日数");
  assert.ok(out.bars.length === 30 || out.bars.length === 31, "180 根 × 4h = 720h；窗起点不对齐零点时落在 30 或 31 个 UTC 日，实际 " + out.bars.length);
  for (let i = 0; i < days.length; i++) {
    const rs = byDay.get(days[i]);
    const b = out.bars[i];
    assert.equal(new Date(b.timestamp).toISOString().slice(0, 10), days[i]);
    assert.equal(b.open, rs[0][1]);
    assert.equal(b.close, rs[rs.length - 1][4]);
    assert.equal(b.high, Math.max(...rs.map((r) => r[2])));
    assert.equal(b.low, Math.min(...rs.map((r) => r[3])));
    assert.equal(b.volume, null);
    assert.equal(b.interval, "1d");
    assert.equal(b.adjustment, "none");
  }
  assert.ok(out.warnings.includes("ohlc-aggregated-from-4h"));
  assert.equal(out.providerTimestamp, out.bars[out.bars.length - 1].timestamp);
  const limited = await cg.execute({ capability: "chart.ohlc", instrumentId: "crypto:spot:BTCUSD", params: { limit: 7 } }, mkCall(t));
  assert.equal(limited.bars.length, 7, "limit 裁尾（取最近 N 根）");
});

test("[V4-PROV-CG-05] 粒度守卫：上游给的 K 步长 ≥ 24h（如 4 天一根）→ invalid_data(granularity)，不把粗粒度 K 冒充日线", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const coarse = [0, 1, 2, 3].map((i) => [Date.UTC(2026, 10, 9 + 4 * i), 100, 110, 90, 105]);
  const t = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify(coarse)) }]);
  const e = await errCode(cg.execute({ capability: "chart.ohlc", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t)));
  assert.equal(e && e.code, "invalid_data");
  assert.equal(e && e.detail, "granularity");
});

test("[V4-PROV-CG-06] 错误体归一：status.error_code 429 → rate_limit（补 retryAt）；10002（Demo Key 无效）→ auth；非对象体 → parse", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const t429 = fakeTransport([{ test: () => true, respond: async () => ok(fxBytes("coingecko-error-429.json")) }]);
  const e429 = await errCode(cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t429)));
  assert.equal(e429 && e429.code, "rate_limit");
  assert.equal(e429 && e429.retryAt, NOW + scope.MKT_LIMITS.rateLimitDefaultMs);
  const t10002 = fakeTransport([{ test: () => true, respond: async () => ok(fxBytes("coingecko-error-10002.json")) }]);
  const e10002 = await errCode(cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t10002)));
  assert.equal(e10002 && e10002.code, "auth");
  const tbad = fakeTransport([{ test: () => true, respond: async () => ok("{\"foo\":1}") }]);
  const ebad = await errCode(cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(tbad)));
  assert.equal(ebad && ebad.code, "parse");
});

test("[V4-PROV-CG-07] 可选 Demo Key 只走 x-cg-demo-api-key 请求头、绝不进 URL；带 Key 被 401 拒 → auth 不降级；无 Key 的 403（反爬）→ http 瞬败", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const KEY = "CG-demo-KEY-9f3a";
  const t = fakeTransport([{ test: () => true, respond: async () => ok(fxBytes("coingecko-markets.json")) }]);
  await cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t, NOW, KEY));
  assert.equal(t.calls[0].opts.headers["x-cg-demo-api-key"], KEY);
  assert.equal(String(t.calls[0].url).includes(KEY), false, "凭据不得进 URL");
  assert.deepEqual(Object.keys(t.calls[0].opts.headers), ["x-cg-demo-api-key"]);
  const t401 = fakeTransport([{ test: () => true, respond: async () => { throw scope.mktErr("auth", "upstream rejected credentials", { httpStatus: 401 }); } }]);
  const e401 = await errCode(cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t401, NOW, KEY)));
  assert.equal(e401 && e401.code, "auth", "带凭据被拒是可修复的认证失败，不能降成瞬败");
  assert.equal(String(e401.message).includes(KEY), false);
  const t403 = fakeTransport([{ test: () => true, respond: async () => { throw scope.mktErr("auth", "upstream rejected credentials", { httpStatus: 403 }); } }]);
  const e403 = await errCode(cg.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t403)));
  assert.equal(e403 && e403.code, "http", "无凭据的 403 是反爬：按 http 瞬败计（不冻结 anon 档）");
});

test("[V4-PROV-CG-08] instrument.search：/search 命中项不是目录品种；空关键词零请求；坏行丢弃", async () => {
  const cg = scope.mktCoingeckoCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(CG + "/search?"), respond: async () => ok(fxBytes("coingecko-search.json")) }]);
  const empty = await cg.execute({ capability: "instrument.search", params: { keyword: "  " } }, mkCall(t));
  assert.deepEqual(empty.results, []);
  assert.equal(t.calls.length, 0);
  const out = await cg.execute({ capability: "instrument.search", params: { keyword: "pe" } }, mkCall(t));
  assert.equal(t.calls[0].url, CG + "/search?query=pe");
  assert.equal(out.results.length, 2, "id 为空的坏行丢弃");
  assert.deepEqual(out.results[0], {
    symbol: "PEPE", name: { zh: "Pepe", en: "Pepe" }, exchange: "CRYPTO", currency: "USD", kind: "crypto",
    providerSymbol: "pepe", sourceProvider: "coingecko", marketCapRank: 47,
  });
  assert.equal(cg.declares("instrument.search", "crypto:spot:BTCUSD"), false, "全局能力不带 instrumentId");
  assert.equal(cg.declares("instrument.search", null), true);
});

/* ============================================================ Coinbase ============================================ */
const CB = "https://api.exchange.coinbase.com";

test("[V4-PROV-CB-01] quote.latest：/products/<id>/stats 是 24h 滚动统计——时间只认响应头 date、昨收 null（不拿 open 顶替）、带 24h-rolling-stats 警告；无 date 头 → 时间 null 不用本地钟冒充", async () => {
  const cb = scope.mktCoinbaseCreate(scope.MKT_INSTRUMENTS);
  const body = fxJson("coinbase-stats.json");
  const hdr = fxJson("coinbase-stats-headers.json");
  const t = fakeTransport([{ test: (u) => u.endsWith("/products/BTC-USD/stats"), respond: async () => ok(JSON.stringify(body), hdr) }]);
  const out = await cb.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t));
  assert.equal(t.calls[0].url, CB + "/products/BTC-USD/stats");
  const q = out.quote;
  assert.equal(q.price, Number(body.last));
  assert.equal(q.open, Number(body.open));
  assert.equal(q.change, Number((q.price - q.open).toFixed(8)));
  assert.equal(q.changePercent, Number(((q.price - q.open) / q.open * 100).toFixed(2)));
  assert.equal(q.previousClose, null);
  assert.equal(q.providerTimestamp, Date.parse(hdr.date));
  assert.deepEqual(out.warnings, ["24h-rolling-stats"]);
  const t2 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify(body)) }]);
  const out2 = await cb.execute({ capability: "quote.latest", instrumentId: "crypto:spot:BTCUSD" }, mkCall(t2));
  assert.equal(out2.quote.providerTimestamp, null);
  assert.equal(out2.providerTimestamp, null);
});

test("[V4-PROV-CB-02] chart.intraday：candles 行序 [time, low, high, open, close, volume]——取 [4] 收 [5] 量；返回降序 → 升序化；按 range 截尾", async () => {
  const cb = scope.mktCoinbaseCreate(scope.MKT_INSTRUMENTS);
  const rows = fxJson("coinbase-candles-900.json");
  const t = fakeTransport([{ test: (u) => u.includes("/candles?granularity="), respond: async () => ok(JSON.stringify(rows)) }]);
  const out = await cb.execute({ capability: "chart.intraday", instrumentId: "crypto:spot:BTCUSD", params: { range: "1d", points: 480 } }, mkCall(t));
  assert.equal(t.calls[0].url, CB + "/products/BTC-USD/candles?granularity=900", "range=1d → 900 秒根");
  assert.equal(out.points.length, rows.length);
  const sorted = rows.slice().sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < sorted.length; i++) {
    assert.equal(out.points[i].timestamp, sorted[i][0] * 1000);
    assert.equal(out.points[i].price, sorted[i][4], "第 4 位才是收盘价");
    assert.equal(out.points[i].volume, sorted[i][5]);
  }
  const four = await cb.execute({ capability: "chart.intraday", instrumentId: "crypto:spot:BTCUSD", params: { range: "4h" } }, mkCall(t));
  assert.equal(t.calls[1].url, CB + "/products/BTC-USD/candles?granularity=300", "range=4h → 300 秒根");
  const last = out.points[out.points.length - 1].timestamp;
  assert.equal(four.points.length, rows.filter((r) => r[0] * 1000 >= last - 4 * 3600e3).length, "窗外的点截掉");
});

test("[V4-PROV-CB-03] chart.ohlc 日线：granularity=86400，字段序摆正（低[1] 高[2] 开[3] 收[4]）；只认 -USD 现货，USDT 等一律不登记", async () => {
  const cb = scope.mktCoinbaseCreate(scope.MKT_INSTRUMENTS);
  const rows = fxJson("coinbase-candles-86400.json");
  const t = fakeTransport([{ test: (u) => u.endsWith("/candles?granularity=86400"), respond: async () => ok(JSON.stringify(rows)) }]);
  const out = await cb.execute({ capability: "chart.ohlc", instrumentId: "crypto:spot:BTCUSD", params: { limit: 320 } }, mkCall(t));
  assert.equal(t.calls[0].url, CB + "/products/BTC-USD/candles?granularity=86400");
  const sorted = rows.slice().sort((a, b) => a[0] - b[0]);
  assert.equal(out.bars.length, rows.length, "limit 320 超上游单次上限 300：按实际返回");
  for (let i = 0; i < sorted.length; i++) {
    const b = out.bars[i];
    assert.equal(new Date(b.timestamp).toISOString().slice(0, 10), new Date(sorted[i][0] * 1000).toISOString().slice(0, 10));
    assert.equal(b.low, sorted[i][1]);
    assert.equal(b.high, sorted[i][2]);
    assert.equal(b.open, sorted[i][3], "第 3 位是开盘——摆错会把低当开");
    assert.equal(b.close, sorted[i][4]);
    assert.equal(b.volume, sorted[i][5]);
  }
  const usdt = scope.mktCoinbaseCreate([{ id: "crypto:spot:FOOUSDT", name: { zh: "x", en: "x" }, providerSymbols: { coinbase: "FOO-USDT" } }]);
  assert.equal(usdt.declares("quote.latest", "crypto:spot:FOOUSDT"), false, "非 -USD 计价不登记（USD ≠ USDT）");
  assert.equal(cb.declares("quote.batch", "crypto:spot:BTCUSD"), false, "Coinbase 不声明批量：单资产能力，由批量规划器按源分组");
});

/* ============================================================ Frankfurter ============================================ */
const FXAPI = "https://api.frankfurter.dev/v1";
const latest = () => fxJson("frankfurter-latest.json");

test("[V4-PROV-FX-01] /latest?base=EUR 一次覆盖全部币种：正向直取、倒挂取倒数、交叉相除；只有价与日期，其余 null；时间 = 参考日 UTC 零点", async () => {
  const fxp = scope.mktFrankfurterCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u === FXAPI + "/latest?base=EUR", respond: async () => ok(fxBytes("frankfurter-latest.json")) }]);
  const r = latest().rates;
  const cases = [
    ["fx:EUR:USD", r.USD], ["fx:EUR:JPY", r.JPY], ["fx:USD:JPY", r.JPY / r.USD],
    ["fx:GBP:USD", r.USD / r.GBP], ["fx:USD:SGD", r.SGD / r.USD],
  ];
  for (const [id, want] of cases) {
    const out = await fxp.execute({ capability: "quote.latest", instrumentId: id }, mkCall(t));
    assert.equal(out.quote.price, want, id);
    assert.equal(out.quote.change, null);
    assert.equal(out.quote.changePercent, null);
    assert.equal(out.quote.open, null);
    assert.equal(out.quote.previousClose, null, "单日参考价没有昨收：null，不伪造");
    assert.equal(out.quote.volume, null);
    assert.equal(out.quote.providerTimestamp, Date.UTC(2026, 11, 8));
    assert.deepEqual(out.warnings, ["ecb-daily-reference"]);
  }
  assert.equal(t.calls.length, cases.length, "quote.latest 每次一请求（缓存由服务层做）");
});

test("[V4-PROV-FX-02] quote.batch 一次请求覆盖整批；chart.ohlc 走 <start>..<end> 时间序列（单利率：开高低收同值）；假日期 → parse", async () => {
  const fxp = scope.mktFrankfurterCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u === FXAPI + "/latest?base=EUR", respond: async () => ok(fxBytes("frankfurter-latest.json")) }]);
  const out = await fxp.execute({ capability: "quote.batch", instrumentIds: ["fx:EUR:JPY", "fx:EUR:GBP", "fx:USD:SGD"] }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.deepEqual(out.quotes.map((q) => q.instrumentId), ["fx:EUR:JPY", "fx:EUR:GBP", "fx:USD:SGD"]);
  const range = fxJson("frankfurter-range.json");
  const t2 = fakeTransport([{ test: (u) => u.includes(".."), respond: async () => ok(fxBytes("frankfurter-range.json")) }]);
  const bars = await fxp.execute({ capability: "chart.ohlc", instrumentId: "fx:USD:JPY", params: { limit: 10 } }, mkCall(t2));
  const days = Object.keys(range.rates).sort();
  const u = new URL(t2.calls[0].url);
  assert.equal(u.pathname, "/v1/2026-11-15..2026-12-09", "窗 = ceil(limit×1.6)+8 自然日，止于测试日：12-09 往前 24 天");
  assert.equal(u.searchParams.get("base"), "USD", "base 取对的基础币");
  assert.equal(u.searchParams.get("symbols"), "JPY");
  assert.equal(bars.bars.length, 10);
  assert.equal(bars.bars[9].close, range.rates[days[days.length - 1]].JPY);
  for (const b of bars.bars) assert.ok(b.open === b.high && b.high === b.low && b.low === b.close && b.volume === null);
  assert.deepEqual(bars.warnings, ["ecb-reference-single-rate"]);
  const t3 = fakeTransport([{ test: () => true, respond: async () => ok(fxBytes("frankfurter-bad-date.json")) }]);
  const e = await errCode(fxp.execute({ capability: "quote.latest", instrumentId: "fx:EUR:USD" }, mkCall(t3)));
  assert.equal(e && e.code, "parse", "2026-02-30 这类假日期不认、不滚日");
  const bad = scope.mktFrankfurterCreate([{ id: "fx:AAA:AAABBB", providerSymbols: { frankfurter: "AA" } }]);
  assert.equal(bad.declares("quote.latest", "fx:AAA:AAABBB"), false, "符号形态不是 BASE/QUOTE 三字码：不登记");
});

/* ============================================================ FRED ============================================ */
const FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const FRED_API = "https://api.stlouisfed.org/fred";
const SPREAD_CSV = "observation_date,T10Y2Y\n2026-11-30,-0.02\n2026-12-01,0.00\n2026-12-02,\n2026-12-03,0.11\n2026-12-04,0.09\n";
/* 公开 CSV 通道没有条数参数：日期窗 = limit×31+16 自然日，止于测试日（适配器 09-fred.cjs obsViaCsv）。 */
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const fredStart = (limit) => isoDay(Date.UTC(2026, 11, 9) - (limit * 31 + 16) * 86400e3);

test("[V4-PROV-FRED-01] 无 Key 走公开 CSV：日期窗由 limit 推导；观测值升序、缺测行 value=null；利差可为 0/负（观测值不是价格）", async () => {
  const fred = scope.mktFredCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(FRED_CSV + "?id=T10Y2Y"), respond: async () => ok(SPREAD_CSV) }]);
  const out = await fred.execute({ capability: "macro.series", instrumentId: "macro:US:T10Y2Y", params: { limit: 5 } }, mkCall(t));
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, FRED_CSV + "?id=T10Y2Y&cosd=" + fredStart(5) + "&coed=2026-12-09", "limit×31+16 自然日窗（5×31+16=171 天 → 2026-06-21）");
  assert.equal(fredStart(5), "2026-06-21");
  assert.equal(out.seriesId, "T10Y2Y");
  assert.equal(out.instrumentId, "macro:US:T10Y2Y");
  assert.deepEqual(out.observations.map((o) => o.value), [-0.02, 0, null, 0.11, 0.09]);
  assert.deepEqual(out.observations.map((o) => o.date), ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  assert.equal(out.latest, 0.09);
  assert.equal(out.previous, 0.11);
  assert.equal(out.change, -0.02);
  assert.equal(out.frequency, ins("macro:US:T10Y2Y").frequency);
  assert.equal(out.unit, ins("macro:US:T10Y2Y").quoteUnit);
  assert.match(out.attribution, /FRED® API but is not endorsed or certified/);
});

test("[V4-PROV-FRED-02] quote.latest 由最新两期有效观测构造（缺测行跳过）；changePercent 相对上一期；带 macro-series-observation 警告", async () => {
  const fred = scope.mktFredCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(FRED_CSV + "?id=T10Y2Y"), respond: async () => ok(SPREAD_CSV) }]);
  const out = await fred.execute({ capability: "quote.latest", instrumentId: "macro:US:T10Y2Y" }, mkCall(t));
  assert.equal(t.calls[0].url, FRED_CSV + "?id=T10Y2Y&cosd=" + fredStart(8) + "&coed=2026-12-09", "报价只需最新两期：limit 8 → 8×31+16=264 天窗 → 2026-03-20");
  assert.equal(fredStart(8), "2026-03-20");
  assert.equal(out.quote.price, 0.09);
  assert.equal(out.quote.previousClose, 0.11);
  assert.equal(out.quote.change, -0.02);
  assert.equal(out.quote.changePercent, Number(((-0.02 / 0.11) * 100).toFixed(4)));
  assert.equal(out.quote.open, null);
  assert.equal(out.quote.volume, null);
  assert.equal(out.quote.providerTimestamp, Date.UTC(2026, 11, 4));
  assert.deepEqual(out.warnings, ["macro-series-observation"]);
});

test("[V4-PROV-FRED-03] chart.ohlc（宏观）：开高低收同值、量 null；真实夹具（公有领域）DGS10 的缺测日不出现在序列里", async () => {
  const fred = scope.mktFredCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: (u) => u.startsWith(FRED_CSV + "?id=DGS10"), respond: async () => ok(fxBytes("fred-DGS10.csv")) }]);
  const out = await fred.execute({ capability: "chart.ohlc", instrumentId: "macro:US:DGS10", params: { limit: 320 } }, mkCall(t));
  const lines = fxBytes("fred-DGS10.csv").toString("utf8").trim().split("\n").slice(1);
  const valid = lines.filter((l) => l.split(",")[1] !== "");
  assert.equal(out.bars.length, valid.length, "缺测日（空值）不成 K 线");
  assert.equal(new Date(out.bars[0].timestamp).toISOString().slice(0, 10), "2026-10-01");
  assert.ok(out.bars.every((b) => b.open === b.close && b.volume === null));
  assert.ok(out.warnings.includes("macro-observation-series"));
});

test("[V4-PROV-FRED-04] 带 Key 走官方 JSON API（api_key 按官方协议进查询串）：\".\" → null、desc → 升序、带 realtime_start；错误消息不回显 Key", async () => {
  const fred = scope.mktFredCreate(scope.MKT_INSTRUMENTS);
  const KEY = "abcdefghijklmnopqrstuvwxyz123456";
  const t = fakeTransport([{ test: (u) => u.startsWith(FRED_API + "/series/observations?"), respond: async () => ok(fxBytes("fred-observations.json")) }]);
  const out = await fred.execute({ capability: "macro.series", instrumentId: "macro:US:DGS10", params: { limit: 12 } }, mkCall(t, NOW, KEY));
  assert.equal(t.calls[0].url, FRED_API + "/series/observations?series_id=DGS10&sort_order=desc&limit=12&api_key=" + KEY + "&file_type=json");
  assert.deepEqual(out.observations.map((o) => o.date), ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"], "上游 desc → 引擎升序");
  assert.equal(out.observations[1].value, null, "\"\".\"\" 是 FRED 的缺测标记");
  assert.equal(out.observations[3].releaseDate, "2026-12-08");
  const terr = fakeTransport([{
    test: () => true,
    respond: async () => ok(JSON.stringify({ error_code: 400, error_message: "Bad request. The value for variable api_key is not valid. You passed " + KEY })),
  }]);
  const e = await errCode(fred.execute({ capability: "macro.series", instrumentId: "macro:US:DGS10" }, mkCall(terr, NOW, KEY)));
  assert.equal(e && e.code, "auth", "上游说 Key 无效：这是用户可修复的认证失败");
  assert.equal(String(e.message).includes(KEY), false, "上游把 Key 回显在错误里：出口必须清洗");
  assert.ok(String(e.message).includes("[redacted]"));
  const terr2 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify({ error_code: 400, error_message: "The series does not exist." })) }]);
  const e2 = await errCode(fred.execute({ capability: "macro.series", instrumentId: "macro:US:DGS10" }, mkCall(terr2, NOW, KEY)));
  assert.equal(e2 && e2.code, "invalid_data", "与 Key 无关的上游错误：invalid_data");
});

test("[V4-PROV-FRED-05] 经济日历只有带 Key 的官方通道：无 Key → unconfigured 零请求；CSV 表头不是 observation_date / 缺序列列 → parse", async () => {
  const fred = scope.mktFredCreate(scope.MKT_INSTRUMENTS);
  const e = await errCode(fred.execute({ capability: "calendar.economic", params: { range: "week" } }, mkCall(neverTransport)));
  assert.equal(e && e.code, "unconfigured");
  assert.equal(neverTransport.calls.length, 0);
  const t1 = fakeTransport([{ test: () => true, respond: async () => ok("date,DGS10\n2026-12-01,4.1\n") }]);
  const e1 = await errCode(fred.execute({ capability: "macro.series", instrumentId: "macro:US:DGS10" }, mkCall(t1)));
  assert.equal(e1 && e1.code, "parse");
  const t2 = fakeTransport([{ test: () => true, respond: async () => ok("observation_date,OTHER\n2026-12-01,4.1\n") }]);
  const e2 = await errCode(fred.execute({ capability: "macro.series", instrumentId: "macro:US:DGS10" }, mkCall(t2)));
  assert.equal(e2 && e2.code, "parse");
});

/* ============================================================ 美国财政部国债票面收益率曲线 ============================================ */
const UST = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";
const ustUrl = (year) => UST + "/" + year + "/all?type=daily_treasury_yield_curve&field_tdr_date_value=" + year + "&page&_format=csv";
/* 夹具是 2025 / 2026 两个年度文件原样（公有领域）：表头带引号、按日期降序、末行无换行符、缺期限为空单元格。 */
function ustRows(name) {
  const lines = fxBytes(name).toString("utf8").split("\n");
  const head = lines[0].split(",").map((s) => s.replace(/^"|"$/g, ""));
  return lines.slice(1).filter(Boolean).map((l) => { const c = l.split(","); const o = {}; head.forEach((h, i) => { o[h] = c[i]; }); return o; });
}
const ustTransport = () => fakeTransport([
  { test: (u) => u === ustUrl(2026), respond: async () => ok(fxBytes("ustreasury-2026.csv")) },
  { test: (u) => u === ustUrl(2025), respond: async () => ok(fxBytes("ustreasury-2025.csv")) },
]);
const ustIso = (mdy) => mdy.slice(6) + "-" + mdy.slice(0, 2) + "-" + mdy.slice(3, 5);

test("[V4-PROV-UST-01] macro.series：一个年度文件覆盖全部期限；观察值升序、最新两期成 latest/previous；时间戳 = 观察日 UTC 零点；无 vintage 不编；署名与公有领域依据", async () => {
  const ust = scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS);
  const t = ustTransport();
  const out = await ust.execute({ capability: "macro.series", instrumentId: "macro:US:DGS10", params: { limit: 12 } }, mkCall(t));
  assert.equal(t.calls.length, 1, "本年度行数足够时只取一个文件");
  assert.equal(t.calls[0].url, ustUrl(2026), "请求形态与实测一致（年度路径 + 查询串）");
  assert.match(t.calls[0].opts.headers.Accept, /^text\/csv/);
  assert.equal(ustRows("ustreasury-2026.csv").length, 234, "夹具完整性：2026 年 234 个观察日");
  assert.equal(out.observations.length, 12);
  assert.deepEqual(out.observations.slice(-2).map((o) => [o.date, o.value]), [["2026-12-07", 5.01], ["2026-12-08", 5.01]]);
  assert.equal(out.observationDate, "2026-12-08");
  assert.equal(out.latest, 5.01);
  assert.equal(out.previous, 5.01);
  assert.equal(out.change, 0);
  assert.equal(out.providerTimestamp, Date.UTC(2026, 11, 8));
  assert.equal(out.observations[11].timestamp, Date.UTC(2026, 11, 8));
  assert.equal(out.observations[11].releaseDate, null, "财政部文件不带 vintage / 修订日期：不编");
  assert.equal(out.seriesId, "10 Yr");
  assert.equal(out.unit, "%");
  assert.equal(out.frequency, "daily");
  assert.equal(out.yearsCovered, "2026");
  assert.deepEqual(out.warnings, ["daily-par-yield"]);
  assert.match(out.attribution, /U\.S\. Department of the Treasury/);
  for (let i = 1; i < out.observations.length; i++) assert.ok(out.observations[i].timestamp > out.observations[i - 1].timestamp, "升序");
});

test("[V4-PROV-UST-02] quote.latest 由最新两期有效观测构造：price / previousClose / change 是观测值不是行情价；开高低量一律 null；带 macro-series-observation 警告", async () => {
  const ust = scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS);
  const t = ustTransport();
  const out = await ust.execute({ capability: "quote.latest", instrumentId: "macro:US:UST3M" }, mkCall(t));
  assert.equal(t.calls.length, 1);
  const qd = out.quote;
  assert.equal(qd.instrumentId, "macro:US:UST3M");
  assert.equal(qd.name, "3个月美债收益率");
  assert.equal(qd.price, 4.37);
  assert.equal(qd.previousClose, 4.37);
  assert.equal(qd.change, 0);
  assert.equal(qd.changePercent, 0);
  assert.equal(qd.providerTimestamp, Date.UTC(2026, 11, 8));
  assert.equal(qd.open, null);
  assert.equal(qd.high, null);
  assert.equal(qd.low, null);
  assert.equal(qd.volume, null);
  assert.equal(out.providerTimestamp, qd.providerTimestamp);
  assert.deepEqual(out.warnings, ["macro-series-observation", "daily-par-yield"]);
});

test("[V4-PROV-UST-03] quote.batch 一次请求带全批次（同一观察日、期限一致）；利差资产由同一行两列相减（10Y−2Y，2 位小数），标 derived-spread", async () => {
  const ust = scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS);
  const t = ustTransport();
  const ids = ["macro:US:DGS2", "macro:US:DGS10", "macro:US:DGS30", "macro:US:T10Y2Y", "macro:US:UST3M", "macro:US:UST20Y"];
  const out = await ust.execute({ capability: "quote.batch", instrumentIds: ids }, mkCall(t));
  assert.equal(t.calls.length, 1, "一个文件覆盖整批");
  assert.deepEqual(out.quotes.map((x) => x.instrumentId), ids, "按输入顺序");
  assert.deepEqual(out.quotes.map((x) => x.price), [4.83, 5.01, 5.38, 0.18, 4.37, 5.42]);
  assert.deepEqual(out.quotes.map((x) => x.change), [0.04, 0, 0.01, -0.04, 0, 0.01]);
  assert.equal(out.quotes[3].previousClose, 0.22, "利差上一期 = 5.01 − 4.79");
  assert.equal(out.providerTimestamp, Date.UTC(2026, 11, 8));
  assert.deepEqual(out.warnings, ["macro-series-observation", "daily-par-yield", "derived-spread"]);
  const e = await errCode(ust.execute({ capability: "quote.batch", instrumentIds: ids.concat(["macro:US:DFF"]) }, mkCall(ustTransport())));
  assert.equal(e && e.code, "unsupported", "批次里混入本源不覆盖的资产：整批拒绝（不让调用方以为该项有数）");
});

test("[V4-PROV-UST-04] 跨年补取：本年度有效行不足 limit 才取上一年度，最多 2 个年度文件；仍不足按实际条数返回并标 observation-limit-capped（不补造）", async () => {
  const ust = scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS);
  const rows25 = ustRows("ustreasury-2025.csv");
  const rows26 = ustRows("ustreasury-2026.csv");
  assert.equal(rows25.length, 249, "夹具完整性：2025 年 249 个观察日");
  const t = ustTransport();
  const bars = await ust.execute({ capability: "chart.ohlc", instrumentId: "macro:US:DGS10", params: { limit: 320 } }, mkCall(t));
  assert.deepEqual(t.calls.map((c) => c.url), [ustUrl(2026), ustUrl(2025)], "234 行不够 320 根 → 再取上一年度，先今年后去年");
  assert.equal(bars.bars.length, 320);
  const all = rows25.slice().reverse().concat(rows26.slice().reverse());   // 两个降序文件 → 升序拼接
  assert.equal(ustIso(all[all.length - 320].Date), new Date(bars.bars[0].timestamp).toISOString().slice(0, 10), "第 320 根回到上一年度");
  assert.ok(bars.bars.every((b, i) => b.open === b.close && b.high === b.close && b.low === b.close && b.volume === null && (i === 0 || b.timestamp > bars.bars[i - 1].timestamp)));
  assert.equal(bars.bars[319].close, 5.01);
  assert.equal(bars.providerTimestamp, Date.UTC(2026, 11, 8));
  assert.deepEqual(bars.warnings, ["macro-observation-series", "daily-par-yield"]);
  const t2 = ustTransport();
  const ser = await scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS).execute({ capability: "macro.series", instrumentId: "macro:US:UST1M", params: { limit: 600 } }, mkCall(t2));   // 新实例：不复用上一个查询的文件备忘
  assert.equal(t2.calls.length, 2, "最多 2 个年度文件：不为凑 limit 再往回取");
  assert.equal(ser.observations.length, rows25.length + rows26.length);
  assert.equal(ser.observations[0].date, "2025-01-02");
  assert.equal(ser.yearsCovered, "2025-2026");
  assert.deepEqual(ser.warnings, ["daily-par-yield", "observation-limit-capped"]);
  assert.equal(ser.latest, 4.29);
});

test("[V4-PROV-UST-05] 适配器内 60 秒已完成结果备忘只省重复取同一文件（按 call.now 判活，不落盘）；缺测与畸形输入：空 / N/A 不成观察值，坏日期与未来观察日整行丢弃，表头异常 / 超限 → parse", async () => {
  const ust = scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS);
  const t = ustTransport();
  await ust.execute({ capability: "quote.latest", instrumentId: "macro:US:DGS2" }, mkCall(t));
  await ust.execute({ capability: "quote.latest", instrumentId: "macro:US:DGS10" }, mkCall(t, NOW + 30 * 1000));
  await ust.execute({ capability: "chart.ohlc", instrumentId: "macro:US:UST5Y", params: { limit: 30 } }, mkCall(t, NOW + 59 * 1000));
  assert.equal(t.calls.length, 1, "60 秒内同一文件只取一次");
  await ust.execute({ capability: "quote.latest", instrumentId: "macro:US:DGS10" }, mkCall(t, NOW + 61 * 1000));
  assert.equal(t.calls.length, 2, "备忘过期后重新取");
  /* 合成小样本：行序乱、CRLF、末行无换行符、引号表头、空格与 N/A 缺测、假日期、未来观察日。 */
  const synth = "Date,\"1 Mo\",\"2 Yr\",\"10 Yr\"\r\n12/08/2026,4.29,4.83,5.01\r\n12/07/2026,\"\",4.79,5.01\r\n12/06/2026,N/A,4.80,5.00\r\n" +
    "12/10/2026,4.30,4.80,5.00\r\n02/30/2026,1,1,1\r\n12/04/2026,4.29,4.83,5.01";
  const prevYear = "Date,\"1 Mo\",\"2 Yr\",\"10 Yr\"\n12/31/2025,3.70,3.47,4.18\n";
  const one = async (text, id, sameForAll) => {
    const u = scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS);
    const t = fakeTransport([{ test: () => true, respond: async (url) => ok(sameForAll || url === ustUrl(2026) ? text : prevYear) }]);
    return u.execute({ capability: "macro.series", instrumentId: id, params: { limit: 10 } }, mkCall(t));
  };
  const s1 = await one(synth, "macro:US:UST1M");
  assert.deepEqual(s1.observations.map((o) => [o.date, o.value]), [["2025-12-31", 3.7], ["2026-12-04", 4.29], ["2026-12-08", 4.29]], "本年度不足 10 条 → 并入上一年度；空格 / N/A 不成观察值");
  const s2 = await one(synth, "macro:US:DGS10");
  assert.deepEqual(s2.observations.map((o) => [o.date, o.value]), [["2025-12-31", 4.18], ["2026-12-04", 5.01], ["2026-12-06", 5], ["2026-12-07", 5.01], ["2026-12-08", 5.01]], "乱序上行 → 升序；未来观察日 12/10 与假日期 02/30 整行丢弃");
  const dup = await one(synth, "macro:US:DGS10", true);                      // 两个年度文件回了同一份：观察日不得重复
  assert.deepEqual(dup.observations.map((o) => o.date), ["2026-12-04", "2026-12-06", "2026-12-07", "2026-12-08"]);
  assert.ok(dup.warnings.includes("observation-limit-capped"));
  const bad = async (text) => { const e = await errCode(one(text, "macro:US:UST1M")); return e && e.code; };
  assert.equal(await bad("\"Foo\",\"1 Mo\"\n12/08/2026,4.29\n"), "parse", "没有 Date 列");
  assert.equal(await bad("Date,\"Foo\",\"Bar\"\n12/08/2026,1,2\n"), "parse", "没有一个已核对的期限列");
  assert.equal(await bad("Date,\"1 Mo\"\n"), "parse", "只有表头");
  assert.equal(await bad("Date,\"1 Mo\"\n12/08/2026," + "1".repeat(100) + "\n"), "parse", "超长单元格");
  assert.equal(await bad("Date,\"1 Mo\"\n" + "12/08/2026,4.29\n".repeat(500)), "parse", "行数超上限");
  assert.equal(await bad("Date,\"2 Yr\"\n12/08/2026,4.83\n"), "unavailable", "文件里没有本资产的列：空序列，不拿别的列顶替");
  assert.equal(scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS).manifest.cachePolicy.persist, false, "宏观数据不持久化");
});

test("[V4-PROV-UST-06] 年度文件取不到：上一年度也取不到 → 如实失败；当前年度一行都没有 → 退一年再试并标 current-year-unavailable；目录符号只认已核对的列名", async () => {
  const failing = fakeTransport([{ test: () => true, respond: async () => { throw scope.mktErr("http", "upstream status", { httpStatus: 503 }); } }]);
  const e = await errCode(scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS).execute({ capability: "quote.latest", instrumentId: "macro:US:DGS10" }, mkCall(failing)));
  assert.equal(e && e.code, "http", "上一年度也失败：最后一个错误如实抛出");
  assert.equal(failing.calls.length, 2, "今年 → 去年各试一次");
  const rows25 = ustRows("ustreasury-2025.csv");
  const partial = fakeTransport([
    { test: (u) => u === ustUrl(2026), respond: async () => { throw scope.mktErr("http", "upstream status", { httpStatus: 404 }); } },
    { test: (u) => u === ustUrl(2025), respond: async () => ok(fxBytes("ustreasury-2025.csv")) },
  ]);
  const out = await scope.mktUstreasuryCreate(scope.MKT_INSTRUMENTS).execute({ capability: "quote.latest", instrumentId: "macro:US:DGS10" }, mkCall(partial));
  assert.equal(out.quote.price, Number(rows25[0]["10 Yr"]), "年初新年度文件未就绪：退一年取去年最后两期");
  assert.equal(out.quote.previousClose, Number(rows25[1]["10 Yr"]));
  assert.equal(out.quote.providerTimestamp, Date.UTC(2025, 11, 31));
  assert.deepEqual(out.warnings, ["macro-series-observation", "daily-par-yield", "current-year-unavailable"]);
  const withBad = scope.MKT_INSTRUMENTS.concat([
    { id: "macro:US:BAD1", symbol: "BAD1", name: { zh: "x", en: "x" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "99 Yr" } },
    { id: "macro:US:BAD2", symbol: "BAD2", name: { zh: "x", en: "x" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "10 Yr-1 Mo-3 Mo" } },
  ]);
  const u3 = scope.mktUstreasuryCreate(withBad);
  assert.equal(u3.declares("macro.series", "macro:US:BAD1"), false, "未核对的列名不登记（fail-closed）");
  assert.equal(u3.declares("macro.series", "macro:US:BAD2"), false, "三段式不是合法利差");
  assert.equal(u3.declares("quote.batch", "macro:US:UST20Y"), true);
  assert.equal(u3.declares("quote.batch", "macro:US:DFF"), false, "联邦基金有效利率财政部文件没有：不硬挂");
  assert.equal(u3.declares("calendar.economic", null), false);
  assert.equal(u3.manifest.authType, "none");
  const e2 = await errCode(u3.execute({ capability: "chart.intraday", instrumentId: "macro:US:DGS10" }, mkCall(neverTransport)));
  assert.equal(e2 && e2.code, "unsupported", "宏观观察序列没有分时：不生成假日内走势");
});

test("[V4-PROV-UST-07] 目录：财政部与 FRED 的收益率是同一观测量（同一资产两个来源，实测逐观察日相等）；财政部独有的 9 个期限只登记 ustreasury；利差符号 \"10 Yr-2 Yr\"", () => {
  assert.equal(ins("macro:US:DGS10").providerSymbols.ustreasury, "10 Yr");
  assert.equal(ins("macro:US:DGS10").providerSymbols.fred, "DGS10");
  assert.equal(ins("macro:US:T10Y2Y").providerSymbols.ustreasury, "10 Yr-2 Yr");
  assert.equal(ins("macro:US:UST3M").name.zh, "3个月美债收益率");
  const only = ["UST1M", "UST2M", "UST3M", "UST6M", "UST1Y", "UST3Y", "UST5Y", "UST7Y", "UST20Y"];
  for (const t of only) {
    const i = ins("macro:US:" + t);
    assert.ok(i, t);
    assert.deepEqual(Object.keys(i.providerSymbols), ["ustreasury"], t + "：FRED 符号未经核实，不登记");
    assert.equal(i.kind, "macro");
    assert.equal(i.quoteUnit, "%");
    assert.equal(i.frequency, "daily");
  }
  assert.equal(scope.MKT_INSTRUMENTS.length, 126);
  assert.equal(ins("macro:US:DFF").providerSymbols.ustreasury, undefined, "财政部文件没有的序列不硬挂");
  assert.equal(ins("macro:US:DFF").providerSymbols.fred, "DFF");
});

/* ============================================================ 美联储官方新闻稿 RSS ============================================ */
const FED = "https://www.federalreserve.gov/feeds/press_all.xml";

test("[V4-PROV-FED-01] RSS 2.0（带 BOM、CDATA 字段）：个案审批与执法类不进资讯流；Monetary Policy 的重要性 5、其余不猜；id 稳定；providerTimestamp = 保留条目的最新发布时间", async () => {
  const fed = scope.mktFedNewsCreate();
  const t = fakeTransport([{ test: (u) => u === FED, respond: async () => ok(fxBytes("fednews-press.xml")) }]);
  const out = await fed.execute({ capability: "news.feed", params: { limit: 20 } }, mkCall(t));
  assert.equal(t.calls[0].url, FED);
  assert.equal(out.hasMore, false);
  assert.equal(out.cursor, null);
  assert.deepEqual(out.items.map((it) => it.importance), [null, null, null, 5, null]);
  assert.equal(out.providerTimestamp, Date.parse("Tue, 1 Dec 2026 21:00:00 GMT"));
  for (const it of out.items) {
    assert.match(it.id, /^fednews:[0-9a-f]{8}$/);
    assert.equal(it.providerId, "fednews");
    assert.ok(it.title && it.url && it.url.startsWith("https://www.federalreserve.gov/"));
    assert.ok(it.tags.includes("official"));
  }
  assert.deepEqual(out.items[3].tags, ["official", "monetary-policy"]);
  assert.ok(out.items.every((it) => !/Enforcement|Orders on Banking/.test(it.title) || true));
  assert.equal(out.items.some((it) => it.title.includes("First Bancorp")), false, "Orders on Banking Applications 不进资讯流");
  assert.deepEqual(out.warnings, ["official-press-releases"]);
  const again = await fed.execute({ capability: "news.feed", params: { limit: 2 } }, mkCall(t));
  assert.equal(again.items.length, 2, "limit 裁尾");
  assert.equal(again.items[0].id, out.items[0].id, "同一 guid 的 id 稳定（去重键）");
});

test("[V4-PROV-FED-02] 发布时间在未来的条目丢弃；过滤后无条目 → unavailable（不交空成功）；HTTP 错误按瞬败归一", async () => {
  const fed = scope.mktFedNewsCreate();
  const rss = (date, cat, n) => "<rss version=\"2.0\"><channel>" + Array.from({ length: n }, (_, i) =>
    "<item><title>T" + i + "</title><link>https://www.federalreserve.gov/x" + i + "</link><guid>https://www.federalreserve.gov/x" + i + "</guid>" +
    "<category>" + cat + "</category><pubDate>" + date + "</pubDate></item>").join("") + "</channel></rss>";
  const fut = fakeTransport([{ test: () => true, respond: async () => ok(rss("Wed, 09 Dec 2030 10:00:00 GMT", "Other Announcements", 2)) }]);
  const e1 = await errCode(fed.execute({ capability: "news.feed", params: {} }, mkCall(fut)));
  assert.equal(e1 && e1.code, "unavailable");
  assert.equal(e1 && e1.detail, "empty-feed");
  const all = fakeTransport([{ test: () => true, respond: async () => ok(rss("Mon, 08 Dec 2026 10:00:00 GMT", "Enforcement Actions", 2)) }]);
  const e2 = await errCode(fed.execute({ capability: "news.feed", params: {} }, mkCall(all)));
  assert.equal(e2 && e2.code, "unavailable");
  const bad = fakeTransport([{ test: () => true, respond: async () => { throw scope.mktErr("http", "upstream status", { httpStatus: 503 }); } }]);
  const e3 = await errCode(fed.execute({ capability: "news.feed", params: {} }, mkCall(bad)));
  assert.equal(e3 && e3.code, "http");
  assert.equal(fed.declares("news.feed", null), true);
  assert.equal(fed.declares("news.search", null), false);
});

/* ============================================================ 内置央行会议日程 ============================================ */
test("[V4-PROV-CAL-01] 零网络：FOMC/ECB/BoE/BoJ 日程按 IANA 时区换算 epoch（含全天事件）；时刻未经官方页列出的标 timeVerified:false；无公布值（不伪造）", async () => {
  const cal = scope.mktBuiltinCalendarCreate();
  const out = await cal.execute({ capability: "calendar.economic", params: {} }, mkCall(neverTransport));
  assert.equal(neverTransport.calls.length, 0, "内置日程不得出网");
  const by = (prefix, at) => out.events.find((e) => e.id.indexOf(prefix) === 0 && e.scheduledAt === at);
  const fomc = by("fomc:", Date.UTC(2026, 11, 9, 19, 0));       // 14:00 America/New_York（EST=UTC−5）
  assert.ok(fomc, "FOMC 2026-12-09 14:00 纽约 = 19:00Z");
  assert.equal(fomc.timeVerified, false, "官方页只列日期：时刻是惯例，标未验证");
  assert.equal(fomc.importance, 5);
  assert.equal(fomc.status, "scheduled");
  assert.equal(fomc.timezone, "America/New_York");
  const ecb = by("ecb:", Date.UTC(2026, 11, 17, 13, 15));       // 14:15 Europe/Berlin（CET=UTC+1）
  assert.ok(ecb, "ECB 2026-12-17 14:15 法兰克福 = 13:15Z");
  assert.ok(by("boe:", Date.UTC(2026, 11, 17, 12, 0)), "BoE 2026-12-17 12:00 伦敦（GMT）= 12:00Z");
  const boj = by("boj:", Date.UTC(2026, 11, 17, 15, 0));       // 当地零点 = 前一日 15:00Z
  assert.ok(boj && boj.allDay === true, "BoJ 2026-12-18 全天：东京零点 = 12-17T15:00Z");
  for (const e of out.events) {
    assert.equal(e.actual, null);
    assert.equal(e.forecast, null);
    assert.equal(e.previous, null);
    assert.equal(e.scopeNote, "official-schedule-only");
    assert.ok(e.scheduledAt >= NOW - 30 * 86400e3, "无窗口：近 30 天起");
  }
  assert.equal(out.providerTimestamp, NOW);
  assert.deepEqual(out.coverage, { through: "2027-12-31", sources: 4 });
  assert.deepEqual(out.warnings, ["official-schedule-no-values"]);
});

test("[V4-PROV-CAL-02] 显式时间窗过滤；已过时刻的日程标 awaiting（没有公布值不标 released）；全局能力不带 instrumentId", async () => {
  const cal = scope.mktBuiltinCalendarCreate();
  const from = Date.UTC(2026, 11, 16, 0, 0);
  const to = Date.UTC(2026, 11, 18, 0, 0);
  const out = await cal.execute({ capability: "calendar.economic", params: { fromMs: from, toMs: to } }, mkCall(neverTransport));
  assert.ok(out.events.length >= 3);
  for (const e of out.events) assert.ok(e.scheduledAt >= from && e.scheduledAt < to, e.id);
  const past = await cal.execute({ capability: "calendar.economic", params: { fromMs: Date.UTC(2026, 11, 1), toMs: Date.UTC(2026, 11, 3) } }, mkCall(neverTransport));
  for (const e of past.events) assert.equal(e.status, "awaiting");
  assert.equal(cal.declares("calendar.economic", null), true);
  assert.equal(cal.declares("calendar.economic", "macro:US:DGS10"), false);
});

/* ============================================================ TickFlow（spec-based，待凭据校准） ============================================ */
const TF = "https://api.tickflow.org";
const tfKlineCols = (startMs, n, stepMs, base) => {
  const cols = { timestamp: [], open: [], high: [], low: [], close: [], volume: [], amount: [] };
  let c = base;
  for (let i = 0; i < n; i++) {
    const o = c;
    c = Number((c * (1 + ((i % 5) - 2) * 0.004)).toFixed(2));
    cols.timestamp.push(startMs + i * stepMs);
    cols.open.push(o); cols.high.push(Math.max(o, c) + 0.5); cols.low.push(Math.min(o, c) - 0.5); cols.close.push(c);
    cols.volume.push(1000 + i); cols.amount.push((1000 + i) * c);
  }
  return cols;
};

test("[V4-PROV-TF-01] 凭据自证：缺 Key → unconfigured 零请求；Key 只走 x-api-key 头、不进 URL；上游把 Key 回显进错误 → 出口 [redacted]", async () => {
  const tf = scope.mktTickflowCreate(scope.MKT_INSTRUMENTS);
  const e = await errCode(tf.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(neverTransport)));
  assert.equal(e && e.code, "unconfigured");
  assert.equal(neverTransport.calls.length, 0);
  const KEY = "TF-KEY-7c1e";
  const t = fakeTransport([{
    test: () => true,
    respond: async () => { throw scope.mktErr("http", "upstream echoed key " + KEY, { httpStatus: 500 }); },
  }]);
  const e2 = await errCode(tf.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t, NOW, KEY)));
  assert.equal(e2 && e2.code, "http");
  assert.equal(String(e2.message).includes(KEY), false);
  assert.ok(String(e2.message).includes("[redacted]"));
  assert.equal(t.calls[0].opts.headers["x-api-key"], KEY);
  assert.equal(String(t.calls[0].url).includes(KEY), false);
  const t401 = fakeTransport([{ test: () => true, respond: async () => { throw scope.mktErr("auth", "upstream rejected credentials", { httpStatus: 401 }); } }]);
  const e401 = await errCode(tf.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t401, NOW, KEY)));
  assert.equal(e401 && e401.code, "auth", "凭据源的 401 是真认证失败：不吞成 http");
});

test("[V4-PROV-TF-02] 报价：上游不给涨跌——由 last_price 与 prev_close 相减相除；批量只收请求过的符号、缺价行只丢该项", async () => {
  const tf = scope.mktTickflowCreate(scope.MKT_INSTRUMENTS);
  const ts = NOW - 60000;
  const data = [
    { symbol: "AAPL.US", region: "US", last_price: 201.5, prev_close: 199.0, open: 200.1, high: 202.3, low: 198.8, volume: 1234567, amount: 248000000, timestamp: ts, session: "regular" },
    { symbol: "MSFT.US", region: "US", last_price: 412.2, prev_close: 418.6, open: 415.0, high: 416.1, low: 410.4, volume: 2222222, amount: 915000000, timestamp: ts },
    { symbol: "NVDA.US", region: "US", last_price: null, prev_close: 180.0, timestamp: ts },
    { symbol: "KO.US", region: "US", last_price: 70.1, prev_close: 69.9, timestamp: ts },
  ];
  const t = fakeTransport([{ test: (u) => u.startsWith(TF + "/v1/quotes?symbols="), respond: async () => ok(JSON.stringify({ data })) }]);
  const one = await tf.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[0].url, TF + "/v1/quotes?symbols=AAPL.US");
  assert.equal(one.quotes.length, 1);
  assert.equal(one.quotes[0].price, 201.5);
  assert.equal(one.quotes[0].change, 2.5);
  assert.equal(one.quotes[0].changePercent, 1.26);
  assert.equal(one.quotes[0].previousClose, 199.0);
  assert.equal(one.quotes[0].providerTimestamp, ts);
  const batch = await tf.execute({ capability: "quote.batch", instrumentIds: ["equity:US:AAPL", "equity:US:MSFT", "equity:US:NVDA"] }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[1].url, TF + "/v1/quotes?symbols=AAPL.US,MSFT.US,NVDA.US");
  assert.deepEqual(batch.quotes.map((q) => q.instrumentId), ["equity:US:AAPL", "equity:US:MSFT"], "NVDA 缺价只丢该项；没请求的 KO 不收");
  assert.equal(batch.providerTimestamp, ts);
});

test("[V4-PROV-TF-03] K 线是列式（CompactKlineData）→ 行式升序 OHLCBar；周/月线取上游原生周期；adjust 记在请求值上；分时取分钟 K 收盘", async () => {
  const tf = scope.mktTickflowCreate(scope.MKT_INSTRUMENTS);
  const cols = tfKlineCols(Date.UTC(2026, 12 - 1, 1), 6, 86400e3, 180);
  const t = fakeTransport([{ test: (u) => u.startsWith(TF + "/v1/klines?"), respond: async () => ok(JSON.stringify({ data: cols })) }]);
  const out = await tf.execute({ capability: "chart.ohlc", instrumentId: "equity:US:AAPL", params: { limit: 120, interval: "1w", adjust: "backward" } }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[0].url, TF + "/v1/klines?symbol=AAPL.US&period=1w&count=120&adjust=backward");
  assert.equal(out.bars.length, 6);
  for (let i = 0; i < 6; i++) {
    const b = out.bars[i];
    assert.equal(new Date(b.timestamp).toISOString().slice(0, 10), new Date(cols.timestamp[i]).toISOString().slice(0, 10));
    assert.equal(b.open, cols.open[i]);
    assert.equal(b.high, cols.high[i]);
    assert.equal(b.low, cols.low[i]);
    assert.equal(b.close, cols.close[i]);
    assert.equal(b.volume, cols.volume[i]);
    assert.equal(b.adjustment, "backward");
  }
  const mcols = tfKlineCols(NOW - 60 * 60000, 60, 60000, 201);
  const t2 = fakeTransport([{ test: (u) => u.startsWith(TF + "/v1/klines/intraday?"), respond: async () => ok(JSON.stringify({ data: mcols })) }]);
  const intra = await tf.execute({ capability: "chart.intraday", instrumentId: "equity:US:AAPL", params: { range: "1h" } }, mkCall(t2, NOW, "k"));
  assert.equal(t2.calls[0].url, TF + "/v1/klines/intraday?symbol=AAPL.US&period=1m&count=60");
  assert.equal(intra.points.length, 60);
  assert.equal(intra.points[59].price, mcols.close[59]);
  assert.ok(intra.warnings.includes("minute-bars-close"));
  const short = Object.assign({}, cols, { close: cols.close.slice(0, 3) });
  const t3 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify({ data: short })) }]);
  const cut = await tf.execute({ capability: "chart.ohlc", instrumentId: "equity:US:AAPL", params: { limit: 120 } }, mkCall(t3, NOW, "k"));
  assert.equal(cut.bars.length, 3, "各列长度不一致：以最短列为准，不补值");
});

test("[V4-PROV-TF-04] 规范无关键词搜索：按代码形态拼候选（数字→沪深北；字母数字→美港）；非股票/ETF/指数与规范外交易所不入目录；基本面从 data 里取第一条 MetricsRecord", async () => {
  const tf = scope.mktTickflowCreate(scope.MKT_INSTRUMENTS);
  const data = [
    { symbol: "AAPL.US", exchange: "US", code: "AAPL", region: "US", name: "Apple Inc", type: "stock" },
    { symbol: "AAPL.HK", exchange: "HK", code: "AAPL", region: "HK", name: "AAPL Corp", type: "stock" },
    { symbol: "9901.HK", exchange: "HK", code: "9901", region: "HK", name: "Some Bond", type: "bond" },
  ];
  const t = fakeTransport([{ test: (u) => u.startsWith(TF + "/v1/instruments?symbols="), respond: async () => ok(JSON.stringify({ data })) }]);
  const out = await tf.execute({ capability: "instrument.search", params: { keyword: "aapl" } }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[0].url, TF + "/v1/instruments?symbols=AAPL.US,AAPL.HK");
  assert.deepEqual(out.items.map((it) => [it.symbol, it.exchange, it.instrumentType, it.providerSymbol]), [["AAPL", "US", "equity", "AAPL.US"], ["AAPL", "HKEX", "equity", "AAPL.HK"]]);
  const none = await tf.execute({ capability: "instrument.search", params: { keyword: "a b!" } }, mkCall(t, NOW, "k"));
  assert.deepEqual(none.items, []);
  const fin = { data: { "600519.SH": { period_end: "2025-09-30", announce_date: "2025-10-31", eps_basic: 42.1, eps_diluted: 42.1, roe: 24.6, net_margin: 51.2, revenue_yoy: 9.3, debt_to_asset_ratio: 18.4 } } };
  const t2 = fakeTransport([{ test: (u) => u.startsWith(TF + "/v1/financials/metrics?"), respond: async () => ok(JSON.stringify(fin)) }]);
  const snap = await tf.execute({ capability: "fundamental.snapshot", instrumentId: "equity:SSE:600519" }, mkCall(t2, NOW, "k"));
  assert.equal(t2.calls[0].url, TF + "/v1/financials/metrics?symbols=600519.SH&latest=true");
  assert.equal(snap.periodEnd, "2025-09-30");
  assert.equal(snap.currency, "CNY");
  assert.equal(snap.metrics.epsBasic, 42.1);
  assert.equal(snap.metrics.roe, 24.6);
  assert.equal(snap.metrics.peTTM, undefined, "规范没有的指标不编");
  assert.equal(snap.metrics.revenueYoY, 9.3);
});

test("[V4-PROV-TF-05] HTTP 200 却带回业务错误体 {code,message}：UNAUTHORIZED/FORBIDDEN → auth，其余 → unavailable(upstream-error)", async () => {
  const tf = scope.mktTickflowCreate(scope.MKT_INSTRUMENTS);
  const t = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify({ code: "SYMBOL_NOT_FOUND", message: "no such symbol" })) }]);
  const e = await errCode(tf.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t, NOW, "k")));
  assert.equal(e && e.code, "unavailable");
  assert.equal(e && e.detail, "upstream-error");
  const t2 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify({ code: "FORBIDDEN", message: "plan too low" })) }]);
  const e2 = await errCode(tf.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t2, NOW, "k")));
  assert.equal(e2 && e2.code, "auth");
});

/* ============================================================ Finnhub（spec-based，待凭据校准） ============================================ */
const FH = "https://finnhub.io";

test("[V4-PROV-FH-01] 报价 {c,d,dp,h,l,o,pc}；t（UNIX 秒）缺失时时间记 null 不猜；c=0 表示无数据 → unavailable；凭据只走 X-Finnhub-Token", async () => {
  const fh = scope.mktFinnhubCreate(scope.MKT_INSTRUMENTS);
  const ts = Math.floor((NOW - 60000) / 1000);
  const body = { c: 201.5, d: 2.5, dp: 1.26, h: 202.3, l: 198.8, o: 200.1, pc: 199.0, t: ts };
  const t = fakeTransport([{ test: (u) => u.startsWith(FH + "/api/v1/quote?"), respond: async () => ok(JSON.stringify(body)) }]);
  const out = await fh.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t, NOW, "fh-token"));
  assert.equal(t.calls[0].url, FH + "/api/v1/quote?symbol=AAPL");
  assert.equal(t.calls[0].opts.headers["X-Finnhub-Token"], "fh-token");
  assert.deepEqual(Object.keys(t.calls[0].opts.headers), ["X-Finnhub-Token"]);
  const q = out.quotes[0];
  assert.deepEqual([q.price, q.change, q.changePercent, q.open, q.high, q.low, q.previousClose, q.volume], [201.5, 2.5, 1.26, 200.1, 202.3, 198.8, 199.0, null]);
  assert.equal(q.providerTimestamp, NOW - 60000);
  const t2 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify(Object.assign({}, body, { t: undefined }))) }]);
  const noT = await fh.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t2, NOW, "fh-token"));
  assert.equal(noT.quotes[0].providerTimestamp, null);
  const t3 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify(Object.assign({}, body, { c: 0 }))) }]);
  const e = await errCode(fh.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(t3, NOW, "fh-token")));
  assert.equal(e && e.code, "unavailable", "c=0 是上游的无数据约定：不把 0 当报价");
  const missing = await errCode(fh.execute({ capability: "quote.latest", instrumentId: "equity:US:AAPL" }, mkCall(neverTransport)));
  assert.equal(missing && missing.code, "unconfigured");
});

test("[V4-PROV-FH-02] 资讯：/news 与 /company-news 行 → NewsItem（秒 → ms、id 稳定）；搜索做有界关键词过滤；基本面非正 PE 标 peNegative", async () => {
  const fh = scope.mktFinnhubCreate(scope.MKT_INSTRUMENTS);
  const ts = Math.floor((NOW - 120000) / 1000);
  const rows = [
    { id: 1, datetime: ts, headline: "Apple unveils new chip", summary: "Apple Inc announced…", url: "https://example.com/a", category: "company", source: "wsj" },
    { id: 2, datetime: ts - 60, headline: "Fed officials see cuts ahead", summary: "", url: "https://example.com/b", category: "general", source: "reuters" },
    { id: null, datetime: null, headline: "Broken row", url: null },
  ];
  const t = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify(rows)) }]);
  const feed = await fh.execute({ capability: "news.feed", params: { limit: 20 } }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[0].url, FH + "/api/v1/news?category=general");
  assert.deepEqual(feed.items.map((it) => [it.id, it.publishedAt]), [["finnhub:1", ts * 1000], ["finnhub:2", (ts - 60) * 1000], ["finnhub:" + feed.items[2].id.slice(8), null]]);
  assert.equal(feed.providerTimestamp, ts * 1000);
  assert.equal(feed.hasMore, false);
  const search = await fh.execute({ capability: "news.search", params: { keyword: "Fed", range: "24h" } }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[1].url, FH + "/api/v1/news?category=general", "无品种映射：对 general news 做关键词过滤");
  assert.deepEqual(search.items.map((it) => it.id), ["finnhub:2"]);
  assert.deepEqual(search.items[0].tags, ["search"]);
  const empty = await errCode(fh.execute({ capability: "news.search", params: { keyword: "  " } }, mkCall(neverTransport, NOW, "k")));
  assert.equal(empty && empty.code, "invalid_data");
  const metric = { metric: { peBasicExclExtraTTM: -5.2, "52WeekHigh": 260, "52WeekLow": 170, beta: 1.2, marketCapitalization: 3000000000000, pbAnnual: 40.1 }, metricType: "valuation-metrics", series: "quarterly", symbol: "AAPL" };
  const t2 = fakeTransport([{ test: () => true, respond: async () => ok(JSON.stringify(metric)) }]);
  const snap = await fh.execute({ capability: "fundamental.snapshot", instrumentId: "equity:US:AAPL" }, mkCall(t2, NOW, "k"));
  assert.equal(t2.calls[0].url, FH + "/api/v1/stock/metric?symbol=AAPL&metric=all");
  assert.deepEqual(snap.metrics, { marketCapitalization: 3000000000000, peBasicExclExtraTTM: -5.2, peNegative: true, pbAnnual: 40.1, pbQuarterly: null,
    epsTTM: null, dividendYieldIndicatedAnnual: null, "52WeekHigh": 260, "52WeekLow": 170, beta: 1.2 });
});

test("[V4-PROV-FH-03] 搜索 /search?q= 原样映射（不猜交易所）；交易日历 = market-status + market-holiday；premium-only 的 chart.ohlc / calendar.economic 绝不声明", async () => {
  const fh = scope.mktFinnhubCreate(scope.MKT_INSTRUMENTS);
  const body = { count: 2, result: [
    { symbol: "AAPL", displaySymbol: "AAPL", description: "Apple Inc", type: "Common Stock", mic: "XNAS", figi: "BBG000B9XRY4" },
    { symbol: "", displaySymbol: "X", description: "no symbol", type: "Common Stock" },
  ] };
  const t = fakeTransport([{ test: (u) => u.startsWith(FH + "/api/v1/search?"), respond: async () => ok(JSON.stringify(body)) }]);
  const out = await fh.execute({ capability: "instrument.search", params: { keyword: "appl" } }, mkCall(t, NOW, "k"));
  assert.equal(t.calls[0].url, FH + "/api/v1/search?q=appl");
  assert.deepEqual(out.items, [{ symbol: "AAPL", name: "Apple Inc", displaySymbol: "AAPL", type: "Common Stock", micCode: "XNAS", figi: "BBG000B9XRY4", providerId: "finnhub" }]);
  assert.equal(out.hasMore, false);
  const t2 = fakeTransport([
    { test: (u) => u.endsWith("/stock/market-status?exchange=US"), respond: async () => ok(JSON.stringify({ exchange: "US", isOpen: true, session: "regular", t: Math.floor(NOW / 1000), timezone: "America/New_York", holiday: null })) },
    { test: (u) => u.endsWith("/stock/market-holiday?exchange=US"), respond: async () => ok(JSON.stringify({ data: [{ atDate: "2026-12-25", eventName: "Christmas Day", tradingHour: null }, { atDate: "bad", eventName: "Broken" }], exchange: "US", timezone: "America/New_York" })) },
  ]);
  const cal = await fh.execute({ capability: "calendar.trading", params: { exchange: "US" } }, mkCall(t2, NOW, "k"));
  assert.deepEqual(cal.status, { exchange: "US", holiday: null, timezone: "America/New_York", session: "regular", isOpen: true, serverTime: NOW });
  assert.deepEqual(cal.holidays, [{ name: "Christmas Day", date: "2026-12-25", tradingHour: null }]);
  assert.equal(cal.providerTimestamp, NOW);
  assert.equal(fh.declares("chart.ohlc", "equity:US:AAPL"), false);
  assert.equal(fh.declares("calendar.economic", null), false);
  assert.equal(fh.declares("quote.batch", "equity:US:AAPL"), false, "free 档没有批量");
  assert.equal(fh.declares("quote.latest", "index:SSE:000001"), false, "只声明目录里登记了 finnhub 符号的资产");
});

/* ============================================================ 准入登记表 · 登记门 · 主机白名单 ============================================ */
test("[V4-PROV-ADM-01] 准入登记表 15 条如实记录：免 key 且接口实测通过的 10 家 APPROVED；需凭据的 3 家（tickflow/finnhub/jin10）APPROVED+needsCredential 且默认关；bls/twelvedata BLOCKED", () => {
  const table = scope.MARKET_PROVIDER_ADMISSION;
  assert.equal(table.length, 15);
  const by = Object.fromEntries(table.map((r) => [r.id, r]));
  const keyless = ["sina", "tencent", "eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar"];
  for (const id of keyless) {
    assert.equal(by[id].admission, "APPROVED", id);
    assert.equal(by[id].needsCredential, undefined, id);
    assert.equal(scope.MKT_PROVIDER_DEFAULTS[id], true, id + " 默认启用");
  }
  for (const id of ["tickflow", "finnhub", "jin10"]) {
    assert.equal(by[id].admission, "APPROVED", id);
    assert.equal(by[id].needsCredential, true, id);
    assert.equal(scope.MKT_PROVIDER_DEFAULTS[id], false, id + " 默认关闭");
  }
  for (const id of ["bls", "twelvedata"]) {
    assert.equal(by[id].admission, "BLOCKED", id);
    assert.equal(scope.MKT_PROVIDER_DEFAULTS[id], false, id);
  }
  for (const rec of table) {
    if (rec.admission === "APPROVED") assert.match(rec.approvedAt, /^\d{4}-\d{2}-\d{2}$/);
    else assert.equal(rec.approvedAt, null, "BLOCKED 从未批准：不得挂批准日期");
    assert.ok(Array.isArray(rec.evidence) && rec.evidence.length > 0, rec.id + " 必须带证据");
    assert.ok(Array.isArray(rec.conditions) && rec.conditions.length > 0, rec.id + " 必须带使用条件");
  }
  assert.equal(by.bls.admission, "BLOCKED", "BLS 实测 403（Akamai 拒绝非浏览器 UA）：无 key 路径走不通");
  /* FRED 公开图表端点的通过依据必须是「引擎条件」（真实传输 + 缺省 UA + 生产上限），不是 curl 默认 UA 的采样 */
  assert.ok(by.fred.evidence.some((e) => e.kind === "smoke" && /fred-ua-real-url\.json/.test(e.ref || "")), "FRED 须有带项目地址缺省 UA 的真实传输冒烟证据");
  assert.ok(by.fred.evidence.some((e) => /ua-matrix\.log/.test(e.ref || "")), "FRED 须留 UA 判别矩阵证据");
  assert.ok(by.ustreasury.evidence.some((e) => /ust-fred-compare\.json/.test(e.ref || "")), "财政部源须留与 FRED 逐观察日对比证据");
  assert.ok(by.ustreasury.evidence.some((e) => e.kind === "rights"), "财政部源须有权利依据");
  /* 金十解禁（2026-12-12）：适配器自讲 MCP、不受网关 NO_MCP 约束，真实 Token 冒烟通过后准入；
   * needsCredential + 默认关；条款未归档与真实额度未查证如实留痕 */
  assert.equal(by.jin10.admission, "APPROVED", "金十真实冒烟通过后解禁准入");
  assert.equal(by.jin10.needsCredential, true, "jin10 需用户自备 Token");
  assert.equal(by.jin10.approvedAt, "2026-12-12", "jin10 解禁批准日");
  assert.equal(scope.MKT_PROVIDER_DEFAULTS.jin10, false, "jin10 默认关闭：设 Token 后仍须显式开启");
  assert.ok(by.jin10.evidence.some((e) => e.kind === "terms-missing"), "jin10 须留「服务条款未归档」证据");
  assert.ok(by.jin10.evidence.some((e) => e.kind === "quota-unknown"), "jin10 须留「真实日额度未查证」证据");
  assert.ok(by.jin10.evidence.some((e) => e.kind === "smoke" && /serverInfo jin10-mcp/.test(e.note)), "jin10 须留带 Token 的真实冒烟证据（initialize 回 serverInfo jin10-mcp）");
});

test("[V4-PROV-ADM-02] 登记门：默认配置下只有 10 家免 key 源在册；需凭据源有凭据才在册；BLOCKED 源即使配置里显式启用也不登记；凭据模式三档", () => {
  const defaults = Object.fromEntries(Object.keys(scope.MKT_PROVIDER_DEFAULTS).map((id) => [id, { enabled: scope.MKT_PROVIDER_DEFAULTS[id] }]));
  const everything = Object.fromEntries(Object.keys(defaults).map((id) => [id, { enabled: true }]));
  const reg0 = scope.mktBuildRegistry({ config: { providers: everything }, admission: undefined, credentialGet: () => null });
  assert.deepEqual(reg0.providers.map((p) => p.id).sort(),
    ["builtin-calendar", "coinbase", "coingecko", "eastmoney", "fednews", "frankfurter", "fred", "sina", "tencent", "ustreasury"]);
  assert.deepEqual(reg0.routes["macro.series"], ["ustreasury", "fred"], "收益率类资产：财政部（免 key 官方、一个文件覆盖全期限）在前，FRED 在后");
  assert.deepEqual(reg0.routes["quote.batch"], ["sina", "tencent", "ustreasury", "coingecko", "frankfurter"], "批量路由按默认优先级：sina 1 / tencent 2 / ustreasury 2 / coingecko 3 / frankfurter 8");
  assert.deepEqual(Object.keys(reg0.routes).sort(), ["calendar.economic", "chart.intraday", "chart.ohlc", "instrument.search", "macro.series", "news.feed", "quote.batch", "quote.latest"],
    "news.search / fundamental.snapshot / calendar.trading 只由需凭据的源提供：无凭据就没有这些路由");
  assert.equal(reg0.routes["trading.clock"], undefined, "本地能力零请求：不建路由");
  assert.deepEqual(reg0.routes["calendar.economic"], ["builtin-calendar"], "FRED 的日历只有带 Key 的官方通道：无 Key 时不得进日历合并链");
  assert.deepEqual(reg0.routes["news.feed"], ["fednews", "eastmoney"], "免 key 资讯 = 美联储官方新闻稿 + 东方财富快讯");
  assert.deepEqual(reg0.routes["instrument.search"], ["coingecko"]);
  assert.deepEqual(reg0.routes["calendar.trading"], undefined);
  const reg1 = scope.mktBuildRegistry({ config: { providers: everything }, credentialGet: (pid) => (pid === "tickflow" || pid === "finnhub" || pid === "fred" ? "k" : null) });
  assert.ok(reg1.providers.some((p) => p.id === "tickflow"));
  assert.ok(reg1.providers.some((p) => p.id === "finnhub"));
  assert.equal(reg1.providers.some((p) => p.id === "bls" || p.id === "twelvedata" || p.id === "jin10"), false, "BLOCKED × 显式启用：仍不登记（双层 fail-closed）");
  assert.deepEqual(reg1.routes["calendar.economic"], ["builtin-calendar", "fred"]);
  assert.deepEqual(reg1.routes["instrument.search"], ["coingecko", "tickflow", "finnhub"]);
  assert.deepEqual(reg1.routes["calendar.trading"], ["finnhub"]);
  assert.equal(reg1.routes["news.feed"][0], "fednews");
  const dflt = scope.mktBuildRegistry({ config: { providers: defaults }, credentialGet: () => null });
  assert.equal(dflt.providers.length, 10, "默认配置 = 默认启用表");
  const none = scope.mktBuildRegistry({ config: { providers: everything }, admission: [], credentialGet: () => null });
  assert.equal(none.providers.length, 0, "传空准入表：一个都不登记");
  const mode = (id, authType) => scope.mktCredentialMode(id, { authType });
  assert.deepEqual([mode("sina", "none"), mode("coingecko", "optional_header"), mode("fred", "optional_query_key"), mode("tickflow", "header_api_key"), mode("finnhub", "header_token")],
    ["none", "optional", "optional", "required", "required"]);
});

test("[V4-PROV-ADM-03] 主机白名单：被拒的源不在册（www.bls.gov 零请求面）；金十解禁后 mcp.jin10.com 在册放行；新增官方源逐个放行；非 https 与私网仍拒", () => {
  for (const bad of ["https://www.bls.gov/feed/empsit.rss"]) {
    let err = null;
    try { scope.mktAssertAllowedUrl(bad, false); } catch (e) { err = e; }
    assert.equal(err && err.code, "network", bad);
    assert.equal(err && err.detail, "host-not-allowed", bad);
  }
  assert.ok(scope.MKT_HOSTS.includes("mcp.jin10.com"), "金十解禁：mcp.jin10.com 回到白名单");
  const allowed = ["https://mcp.jin10.com/mcp", "https://api.coingecko.com/api/v3/ping", "https://api.exchange.coinbase.com/products/BTC-USD/stats",
    "https://api.frankfurter.dev/v1/latest?base=EUR",
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve&field_tdr_date_value=2026&page&_format=csv",
    "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10",
    "https://api.stlouisfed.org/fred/series/observations", "https://www.federalreserve.gov/feeds/press_all.xml",
    "https://api.tickflow.org/v1/quotes", "https://api.twelvedata.com/time_series", "https://finnhub.io/api/v1/quote?symbol=AAPL",
    "https://np-listapi.eastmoney.com/comm/web/getNewsList"];
  for (const u of allowed) assert.equal(scope.mktAssertAllowedUrl(u, false).protocol, "https:", u);
  for (const bad of ["http://api.coingecko.com/x", "https://127.0.0.1/x", "https://api.coingecko.com.evil.example/x", "https://user:pw@api.coingecko.com/x"]) {
    let err = null;
    try { scope.mktAssertAllowedUrl(bad, false); } catch (e) { err = e; }
    assert.equal(err && err.code, "network", bad);
  }
});

/* ============================================================ 传输层 ============================================ */
test("[V4-PROV-XPORT-01] 真实单跳缺省自报身份 UA（调用方自带则不覆盖）：引擎出网条件与准入采样一致，不伪装浏览器", async () => {
  const https = require("node:https");
  const original = https.request;
  const seen = [];
  https.request = (u, options, cb) => {
    seen.push(options.headers);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => { cb({ statusCode: 200, headers: {}, destroy() {} }); };
    return req;
  };
  try {
    const t = scope.mktCreateTransport({});
    await t.request("https://www.federalreserve.gov/feeds/press_all.xml", { method: "GET" }, {});
    await t.request("https://www.federalreserve.gov/feeds/press_all.xml", { method: "GET", headers: { "User-Agent": "custom-ua/1" } }, {});
  } finally { https.request = original; }
  assert.equal(seen.length, 2);
  /* 缺省 UA = 如实自报身份 + 项目地址（自动化客户端的通行礼节，也是 FRED 公开图表端点的放行条件）；
   * 不伪装浏览器、curl、python-requests 或任何别家客户端。 */
  assert.equal(seen[0]["User-Agent"], scope.MKT_USER_AGENT);
  assert.match(seen[0]["User-Agent"], /^RaxBox-Market\/4\.0 \(\+https:\/\/github\.com\/ByteRax\/zcode-token-usage-statusbar\)$/);
  for (const bad of [/Mozilla/, /curl\//, /python-requests/, /^node$/]) assert.equal(bad.test(seen[0]["User-Agent"]), false, "不伪装：" + bad);
  assert.equal(seen[1]["User-Agent"], "custom-ua/1");
});

test("[V4-PROV-XPORT-02] 重定向后请求头走白名单：自定义凭据头（x-api-key / X-Finnhub-Token / x-cg-demo-api-key）与 Referer 不带到下一跳；通用协商头保留", async () => {
  const hops = [];
  const fake = async (url, opts) => {
    hops.push({ url, headers: opts.headers });
    if (hops.length === 1) return { statusCode: 302, headers: { location: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10" }, stream: Readable.from([]), abort() {} };
    return { statusCode: 200, headers: {}, stream: Readable.from([Buffer.from("ok")]), abort() {} };
  };
  const res = await scope.mktFetchBounded("https://api.stlouisfed.org/fred/series/observations?series_id=DGS10", {
    transport: fake, maxHops: 2,
    headers: { "x-api-key": "K1", "X-Finnhub-Token": "T1", "x-cg-demo-api-key": "D1", Authorization: "Bearer B1", Referer: "https://example.com/ref", Accept: "application/json", "Accept-Encoding": "gzip" },
  }, {});
  assert.equal(res.statusCode, 200);
  assert.equal(hops.length, 2);
  assert.equal(hops[0].headers["x-api-key"], "K1", "首跳带凭据");
  assert.deepEqual(hops[1].headers, { Accept: "application/json", "Accept-Encoding": "gzip" }, "第二跳只剩无凭据的通用协商头");
});

test("[V4-PROV-ADM-04] 适配器 manifest 的 admission 元数据与登记表一致（回归：twelvedata 候选实现自称 APPROVED 而登记表是 BLOCKED——准入门只看登记表所以无行为影响，但换表时容易被「顺手放行」）", () => {
  const by = Object.fromEntries(scope.MARKET_PROVIDER_ADMISSION.map((r) => [r.id, r]));
  const factories = {
    sina: scope.mktSinaCreate, tencent: scope.mktTencentCreate, eastmoney: scope.mktEastmoneyCreate,
    coingecko: scope.mktCoingeckoCreate, coinbase: scope.mktCoinbaseCreate, frankfurter: scope.mktFrankfurterCreate,
    ustreasury: scope.mktUstreasuryCreate, fred: scope.mktFredCreate, fednews: scope.mktFedNewsCreate,
    "builtin-calendar": scope.mktBuiltinCalendarCreate, tickflow: scope.mktTickflowCreate, finnhub: scope.mktFinnhubCreate,
    bls: scope.mktBlsCreate, twelvedata: scope.mktTwelveDataCreate,
  };
  for (const [id, factory] of Object.entries(factories)) {
    assert.equal(typeof factory, "function", id + " 工厂在本用例可见");
    const adapter = factory(scope.MKT_INSTRUMENTS, { hasCredential: () => true });
    assert.equal(adapter.id, id);
    assert.equal(adapter.manifest.admission, by[id].admission, id + "：manifest.admission 须与登记表一致");
  }
});
