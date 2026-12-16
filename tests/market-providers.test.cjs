/* tests/market-providers.test.cjs —— MC-PROV-01..18：各源解析语义、字段缺失、
 * 游标绑定、manifest 精确能力。全部离线：注入假传输与合成响应，零真实网络。
 * 需要 SSE/JSON 双形态的用例用合成字符串；不接触任何真实上游。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: [
    "mktSinaCreate", "mktTencentCreate", "mktEastmoneyCreate", "mktJin10SourceCreate", "mktHithinkCreate", "MKT_DEFAULT_WATCHLIST",
    "provJin10ClientCreate", "mktBuildRegistry", "MARKET_PROVIDER_ADMISSION",
    "MKT_INSTRUMENTS", "mktErr", "mktInstrumentOf", "mktCreateService", "MKT_ERRORS",
  ],
});

/* 假传输：fetch 返回 fetchBounded 形状 {statusCode, headers, bytes}；可抛错模拟 4xx。 */
function fakeNet(handler) {
  const state = { requests: [] };
  const transport = {
    fetch(url, opts) {
      state.requests.push({ url, opts, body: opts && opts.body });
      return Promise.resolve().then(() => handler(url, opts, state.requests.length));
    },
    decodeGbk(b) { return gbk.decode(Buffer.from(b)); },
    decodeText(b) { return Buffer.from(b).toString("utf8"); },
  };
  transport.state = state;
  return transport;
}
const gbk = new TextDecoder("gbk");

function call(transport, extra) {
  return Object.assign({
    transport, signal: null, deadlineMs: 5000,
    now: Date.UTC(2026, 11, 4, 8, 0, 0),   // 北京时间 2026-12-04 16:00
    credential: null, profile: "anon",
  }, extra || {});
}

// A 股 5 分钟线的真实形态：每个交易日 48 根（09:35–11:30、13:05–15:00，北京时间），跳过周末；
// 末根锚在 endMs（缺省 2026-12-04 15:00 +08:00），向前铺满 count 根。夹具要迁就现实，不能迁就守卫。
function aShareM5Bars(count, endMs) {
  const end = endMs == null ? Date.UTC(2026, 11, 4, 7, 0) : endMs;
  const slots = [];
  for (let s = 9 * 60 + 35; s <= 11 * 60 + 30; s += 5) slots.push(s);
  for (let s = 13 * 60 + 5; s <= 15 * 60; s += 5) slots.push(s);
  const stamp = (ms) => { const d = new Date(ms + 8 * 3600e3).toISOString(); return d.slice(0, 4) + d.slice(5, 7) + d.slice(8, 10) + d.slice(11, 13) + d.slice(14, 16); };
  const bars = [];
  const day = new Date(Date.UTC(2026, 11, 4));
  while (bars.length < count) {
    const dow = day.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      for (let i = slots.length - 1; i >= 0 && bars.length < count; i--) {
        const ms = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 0, slots[i]) - 8 * 3600e3;
        if (ms > end) continue;
        bars.unshift([stamp(ms), "3290.00", "0", "3310.00", "3285.00", "0", {}, "0.31"]);
      }
    }
    day.setUTCDate(day.getUTCDate() - 1);
  }
  for (let i = 0; i < bars.length; i++) { bars[i][2] = String(3300 + i); bars[i][5] = String(1000 + i); }   // 价格按时间升序编号
  return bars;
}

function jsonRes(obj) {
  return { statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(obj), "utf8") };
}
function textRes(text) {
  return { statusCode: 200, headers: {}, bytes: Buffer.from(text, "utf8") };
}
function jsonpText(rows) {
  return "var _XAU=(" + JSON.stringify({ minLine_1d: rows }) + ");";
}

const sina = m.mktSinaCreate(m.MKT_INSTRUMENTS);
const tencent = m.mktTencentCreate(m.MKT_INSTRUMENTS);
const east = m.mktEastmoneyCreate(m.MKT_INSTRUMENTS);
/* 金十最小目录夹具（2026-12-12 解禁后内置目录已有 27 项 providerSymbols.jin10，见 MC-PROV-39；这里的离线用例仍用最小目录——
 * 「XAUUSD 有金十符号」旧前提失效）。适配器文件保留为离线参考，其解析逻辑仍按
 * 「传入目录里的 providerSymbols.jin10」工作（MC-PROV-35 同款：不偷用全局目录），
 * 针对适配器本身的离线用例改用这份最小目录驱动。 */
const jin10Cat = [
  { id: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: { zh: "现货黄金", en: "Spot Gold" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: { jin10: "XAUUSD" } },
];

test("[MC-PROV-01] 新浪 hf_：涨跌用 [7] 昨收；今开取 [8]，[3]（卖价）既不参与涨跌也不当今开", { timeout: 10000 }, async () => {
  const row = "673.20,672.00,673.20,100.00,677.60,672.10,15:30:00,660.00,661.20,0,0,0,2026-12-04,x";
  const net = fakeNet(() => textRes('var hq_str_hf_XAU="' + row + '";'));
  const r = await sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net));
  const q = r.quotes[0];
  assert.equal(q.price, 673.2);
  assert.equal(q.previousClose, 660.0);           // [7]
  assert.equal(q.change, 13.2);                   // (673.20-660.00)
  assert.equal(q.changePercent, 2);               // 若误用 [3]=100 会算出 573%
  assert.equal(q.open, 661.2);                    // [8] 才是今开；[3]=100 是卖价（随现价移动），不进 open
  assert.equal(q.volume, null);                   // 新浪报价无量
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 30));
  assert.ok(net.state.requests[0].url.indexOf("hf_XAU") >= 0);
});

test("[MC-PROV-02] 新浪 fx_s：只用 [5] 昨收；[10][11] 禁用；今开 null", { timeout: 10000 }, async () => {
  // [10]=-0.21（「点」）与 [11]=-0.0042（小数比率）都是陷阱值
  const row = "15:30:00,,,,,1.0500,1.0580,1.0520,1.0550,EURUSD,-0.21,-0.0042,,,,,,2026-12-04";
  const net = fakeNet(() => textRes('var hq_str_fx_seurusd="' + row + '";'));
  const r = await sina.execute({ capability: "quote.latest", instrumentId: "fx:EUR:USD", params: {} }, call(net));
  const q = r.quotes[0];
  assert.equal(q.price, 1.055);
  assert.equal(q.previousClose, 1.05);
  assert.equal(q.change, 0.005);
  assert.equal(q.changePercent, 0.48);            // 由 [5] 自算：(1.0550-1.0500)/1.0500
  assert.notEqual(q.changePercent, -0.42);
  assert.equal(q.open, null);                     // fx_s 无今开，不拿昨收顶替
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 30));
});

test("[MC-PROV-03] 新浪 rt_hkHSI 字段序与涨跌字段（优先上游 [7][8]）", { timeout: 10000 }, async () => {
  const f = new Array(19).fill("0");
  f[1] = "HSI"; f[2] = "24800.00"; f[3] = "24700.00"; f[4] = "25100.00"; f[5] = "24500.00";
  f[6] = "24950.50"; f[7] = "150.50"; f[8] = "0.61"; f[17] = "2026/12/04"; f[18] = "16:05:00";
  const net = fakeNet(() => textRes('var hq_str_rt_hkHSI="' + f.join(",") + '";'));
  const r = await sina.execute({ capability: "quote.latest", instrumentId: "index:HKEX:HSI", params: {} }, call(net));
  const q = r.quotes[0];
  assert.equal(q.price, 24950.5);
  assert.equal(q.change, 150.5);                  // 上游涨跌字段优先（昨收自算是 1.01%）
  assert.equal(q.changePercent, 0.61);
  assert.equal(q.previousClose, 24700);
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 8, 5));
});

test("[MC-PROV-04] 新浪分时：JSONP 提取、行解析、升序、只产 IntradayPoint", { timeout: 10000 }, async () => {
  const rows = [
    ["15:45", 100.1, 0, 0, 100.0, "2026-12-04 15:45:00"],
    ["15:46", 100.2, 0, 0, 100.1, "2026-12-04 15:46:00"],
    ["15:47", 100.3, 0, 0, 100.2, "2026-12-04 15:47:00"],
  ];
  const net = fakeNet(() => textRes(jsonpText(rows)));
  const r = await sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d", points: 2 } }, call(net));
  assert.equal(r.points.length, 2);               // 按 points 截取最近 2 根
  for (const p of r.points) {
    assert.deepEqual(Object.keys(p).sort(), ["price", "timestamp", "volume"]);   // 无 open/high/low/close
    assert.equal(p.volume, null);
  }
  assert.ok(r.points[0].timestamp < r.points[1].timestamp);
  assert.equal(r.providerTimestamp, Date.UTC(2026, 11, 4, 7, 47));
  assert.deepEqual(r.warnings, []);
});

test("[MC-PROV-05] 新浪报价与分时都带 Referer；403 → http 计瞬败（无凭据档不冻结）", { timeout: 10000 }, async () => {
  const net = fakeNet((url, opts) => {
    assert.equal(opts.headers.Referer, "https://finance.sina.com.cn");
    return textRes('var hq_str_hf_XAU="1,2,3,4,5,6,15:30:00,8,9,0,0,0,2026-12-04,x";');
  });
  await sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net));
  const net2 = fakeNet((url, opts) => {
    assert.equal(opts.headers.Referer, "https://finance.sina.com.cn");
    return textRes(jsonpText([["15:45", 1, 0, 0, 1, "2026-12-04 15:45:00"]]));
  });
  await sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d" } }, call(net2));
  const net3 = fakeNet(() => { throw m.mktErr("auth", "upstream rejected credentials", { httpStatus: 403 }); });
  await assert.rejects(() => sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net3)),
    (e) => e.code === "http" && e.httpStatus === 403);
});

test("[MC-PROV-06] 腾讯 qt：~ 字段序（[30][31][32]）、GBK、none_match 跳过", { timeout: 10000 }, async () => {
  const f = new Array(40).fill("");
  f[0] = "1"; f[3] = "3300.10"; f[4] = "3280.00"; f[5] = "3290.00"; f[6] = "123456";
  f[30] = "20261204150000"; f[31] = "20.10"; f[32] = "0.61"; f[33] = "3310.00"; f[34] = "3285.00";
  const nameBytes = Buffer.from([0xC9, 0xCF, 0xD6, 0xA4, 0xD6, 0xB8, 0xCA, 0xFD]);   // GBK「上证指数」
  const gbkLine = Buffer.concat([
    Buffer.from('v_sh000001="1~', "latin1"),
    nameBytes,
    Buffer.from('~000001~' + f.slice(3).join("~") + '"; ', "latin1"),
  ]);
  const net = fakeNet(() => ({ statusCode: 200, headers: {}, bytes: gbkLine }));
  const r = await tencent.execute({ capability: "quote.latest", instrumentId: "index:SSE:000001", params: {} }, call(net));
  assert.ok(net.state.requests[0].url.indexOf("q=sh000001") >= 0);
  const q = r.quotes[0];
  assert.equal(q.name, "上证指数");               // GBK 正确解码
  assert.equal(q.price, 3300.1);
  assert.equal(q.previousClose, 3280.0);          // [4]
  assert.equal(q.change, 20.1);                   // [31] 优先
  assert.equal(q.changePercent, 0.61);            // [32] 优先
  assert.equal(q.volume, 123456);                 // [6]（A 股口径=手）
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 0));
  // none_match 占位行跳过：只回占位 → parse 失败而非伪造
  const noneNet = fakeNet(() => textRes('v_pv_none_match="1"; '));
  await assert.rejects(() => tencent.execute({ capability: "quote.latest", instrumentId: "index:SSE:000001", params: {} }, call(noneNet)),
    (e) => e.code === "parse");
});

test("[MC-PROV-07] 腾讯分时行解析；date YYYYMMDD/空双形态兜底 qt[30]", { timeout: 10000 }, async () => {
  function minuteBody(date, t30) {
    const node = { data: { date, data: ["0930 3300.10 100 330010000", "0931 3301.00 200 330200000"] } };
    if (t30 != null) node.qt = { sh000001: new Array(31).fill("").map((_, i) => (i === 30 ? t30 : "")) };
    return { data: { sh000001: node } };
  }
  const net1 = fakeNet(() => jsonRes(minuteBody("20261204", null)));
  const r1 = await tencent.execute({ capability: "chart.intraday", instrumentId: "index:SSE:000001", params: { range: "1h" } }, call(net1));
  assert.equal(r1.points.length, 2);
  assert.equal(r1.points[0].timestamp, Date.UTC(2026, 11, 4, 1, 30));   // 09:30 +08:00
  assert.equal(r1.points[0].price, 3300.1);
  assert.equal(r1.points[0].volume, 100);
  // date 为空（盘中美股形态）→ 兜底 qt[30] 前 10 位
  const net2 = fakeNet(() => jsonRes(minuteBody("", "20261204150000")));
  const r2 = await tencent.execute({ capability: "chart.intraday", instrumentId: "index:SSE:000001", params: { range: "1h" } }, call(net2));
  assert.equal(r2.points.length, 2);
  assert.equal(r2.points[0].timestamp, Date.UTC(2026, 11, 4, 1, 30));
  // 两种形态都拿不到日期 → 不猜日期，无可用点 → unavailable
  const net3 = fakeNet(() => jsonRes(minuteBody("", null)));
  await assert.rejects(() => tencent.execute({ capability: "chart.intraday", instrumentId: "index:SSE:000001", params: { range: "1h" } }, call(net3)),
    (e) => e.code === "unavailable");
});

test("[MC-PROV-08] 腾讯 m5 仅 sh/sz；close/volume 转点序列 + mixed-interval；240 根不被 100 截断", { timeout: 10000 }, async () => {
  // 320 根 5 分钟线的真实形态：末根 2026-12-04 15:00（北京时间），跨 7 个交易日（含一个周末）
  const m5 = aShareM5Bars(320);
  const net = fakeNet((url) => {
    if (url.indexOf("/minute/query") >= 0) {
      return jsonRes({ data: { sh000001: { data: { date: "20261204", data: ["1500 3400.00 100 340000000"] } } } });
    }
    return jsonRes({ data: { sh000001: { m5 } } });
  });
  const r = await tencent.execute({ capability: "chart.intraday", instrumentId: "index:SSE:000001", params: { range: "4h", points: 240 } }, call(net));
  assert.equal(net.state.requests.length, 2);     // 分时 + m5 两跳
  assert.ok(net.state.requests[1].url.indexOf("mkline") >= 0);
  assert.equal(r.points.length, 240);             // 320 根窗口不被 100 截断
  assert.ok(r.warnings.indexOf("mixed-interval") >= 0);
  assert.ok(r.points.every((p) => !("open" in p || "high" in p || "low" in p || "close" in p)));
  assert.equal(r.points[r.points.length - 1].price, 3400, "当日分时 15:00 与 m5 15:00 重叠：保留分时精度");
  assert.equal(r.points[r.points.length - 2].price, 3300 + 318);   // m5 close→price（high=[3]/low=[4] 不冒充）
  // 恒指（hkHSI）无 m5 → 4h unavailable
  const net2 = fakeNet(() => jsonRes({ data: { hkHSI: { data: { date: "20261204", data: ["1000 25000.00 100"] } } } }));
  await assert.rejects(() => tencent.execute({ capability: "chart.intraday", instrumentId: "index:HKEX:HSI", params: { range: "4h" } }, call(net2)),
    (e) => e.code === "unavailable" && e.detail === "range-unsupported");
});

test("[MC-PROV-20] 腾讯 m5 真实跨日形态（320 根跨 9 个自然日）：4h/1d 成功、只返回窗口内点；窗口内混入离群过期点才判 invalid_data", { timeout: 10000 }, async () => {
  const minute = (day) => jsonRes({ data: { sh000001: { data: { date: day || "20261204", data: ["1500 3400.00 100 340000000"] } } } });
  const m5net = (bars, day) => fakeNet((url) => (url.indexOf("/minute/query") >= 0 ? minute(day) : jsonRes({ data: { sh000001: { m5: bars } } })));
  const run = (range, net) => tencent.execute({ capability: "chart.intraday", instrumentId: "index:SSE:000001", params: { range } }, call(net));
  // 320 根里最早一根距今约 223h：旧守卫（每点都必须在 48h 内）会把它整体判成 invalid_data
  for (const range of ["4h", "1d"]) {
    const r = await run(range, m5net(aShareM5Bars(320)));
    assert.equal(r.points.length, 240, range + "：只返回窗口内 240 根");
    assert.equal(r.points[0].timestamp, Date.UTC(2026, 10, 30, 1, 35), range + "：窗口起点是最近 240 根里最早的一根（11-30 09:35 +08:00）");
    assert.ok(r.warnings.indexOf("mixed-interval") >= 0);
  }
  // 最新一根已死（距今 > 16 个自然日，例如长期停牌 / 上游停更）→ stale-time
  const dead = aShareM5Bars(320, Date.UTC(2026, 10, 10, 7, 0));   // 末根 11-10 15:00，距今 24 天（分时也是那天的）
  await assert.rejects(() => run("1d", m5net(dead, "20261110")), (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 窗口内混进一根 40 天前的离群点 → 整次 invalid_data（不静默截断）
  const outlier = aShareM5Bars(239);
  outlier.unshift(["202610250935", "3290.00", "1", "2", "0", "1", {}, "0.31"]);
  await assert.rejects(() => run("1d", m5net(outlier)), (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 1h 窗（只用当日分时）序列已死：最新一点距今 > 16 个自然日 → stale-time（48h～16 天的休市见 MC-PROV-21）
  const deadMinute = fakeNet(() => jsonRes({ data: { sh000001: { data: { date: "20261110", data: ["1500 3400.00 100 340000000"] } } } }));
  await assert.rejects(() => run("1h", deadMinute), (e) => e.code === "invalid_data" && e.detail === "stale-time");
});

test("[MC-PROV-21] 休市期间的分时照常返回（腾讯 / 新浪 / 金十同一守卫）：多日休市（最新一点 73h 前，超过旧上限 48h）与长假后（9 天前）不算序列已死；超过 16 个自然日才 stale-time；providerTimestamp 是上游最新一点", { timeout: 10000 }, async () => {
  // 注入时钟 = 2026-12-04 16:00 +08。休市时上游返回的仍是最近一个交易日的序列；旧守卫（最新一点必须在 48h 内）
  // 会在周一清晨、长假之后把整次查询判成 invalid_data（计入瞬败、累计熔断）。
  const minuteNet = (day, m5) => fakeNet((url) => (url.indexOf("/minute/query") >= 0
    ? jsonRes({ data: { sh000001: { data: { date: day, data: ["1500 3400.00 100 340000000"] } } } })
    : jsonRes({ data: { sh000001: { m5 } } })));
  const runT = (range, net) => tencent.execute({ capability: "chart.intraday", instrumentId: "index:SSE:000001", params: { range } }, call(net));
  // 腾讯：末根 12-01 15:00（3 天 1 小时前，超过旧上限 48h）→ 1h / 1d 都照常返回
  const weekendEnd = Date.UTC(2026, 11, 1, 7, 0);
  for (const range of ["1h", "1d"]) {
    const r = await runT(range, minuteNet("20261201", aShareM5Bars(320, weekendEnd)));
    assert.ok(r.points.length > 0, range + "：休市序列照常返回");
    assert.equal(r.providerTimestamp, weekendEnd, range + "：providerTimestamp 是上游最新一点（不伪装成现在）");
  }
  // 腾讯：长假 9 天（末根 11-25 15:00）→ 仍返回；17 天（末根 11-17 15:00）→ 序列已死
  const rHoliday = await runT("1d", minuteNet("20261125", aShareM5Bars(320, Date.UTC(2026, 10, 25, 7, 0))));
  assert.ok(rHoliday.points.length > 0, "长假后第一个交易日：9 天前的序列照常返回");
  await assert.rejects(() => runT("1d", minuteNet("20261117", aShareM5Bars(320, Date.UTC(2026, 10, 17, 7, 0)))),
    (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 新浪：单日分时，最新一点 3 天前 → 返回；24 天前 → 序列已死
  const sinaRun = (stamps) => sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d" } },
    call(fakeNet(() => textRes(jsonpText(stamps.map((s) => [s.slice(11, 16), 100.1, 0, 0, 100.0, s]))))));
  const rSina = await sinaRun(["2026-12-01 15:44:00", "2026-12-01 15:45:00"]);
  assert.equal(rSina.points.length, 2, "新浪：周末休市的分时照常返回");
  assert.equal(rSina.providerTimestamp, Date.UTC(2026, 11, 1, 7, 45));
  await assert.rejects(() => sinaRun(["2026-11-10 15:45:00"]), (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 新浪开盘快照会重发同一分钟（2026-12-07 实测 07:01 两行）：同分钟后值覆盖，序列仍严格升序交守卫
  const dupRows = [
    ["07:00", "100.0", "0", "0", "100.0", "2026-12-04 07:00:00"],
    ["07:01", "101.0", "0", "0", "100.0", "2026-12-04 07:01:00"],
    ["07:01", "101.5", "0", "0", "100.0", "2026-12-04 07:01:00"],
    ["07:02", "102.0", "0", "0", "100.0", "2026-12-04 07:02:00"],
  ];
  const rDup = await sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d" } },
    call(fakeNet(() => textRes(jsonpText(dupRows)))));
  assert.equal(rDup.points.length, 3, "重复分钟清洗后只余严格升序点");
  assert.equal(rDup.points[1].price, 101.5, "同分钟后值覆盖前值");
  assert.deepEqual(rDup.points.map((p) => p.timestamp),
    [Date.UTC(2026, 11, 3, 23, 0), Date.UTC(2026, 11, 3, 23, 1), Date.UTC(2026, 11, 3, 23, 2)],
    "清洗后时间戳严格升序（北京 07:00/07:01/07:02）");
  // 金十：get_kline 终点是 9 天前（翻页并入 120 根）→ 返回；17 天前 → 序列已死
  const klineNet = (endSec) => fakeNet((url, opts) => {   // 金十走 MCP：握手三步与 MC-PROV-13 同形
    const body = JSON.parse(opts.body);
    if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return { statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "get_quote" }, { name: "get_kline" }, { name: "list_calendar" }, { name: "list_flash" }, { name: "search_flash" }] } }), "utf8") };
    if (body.method === "initialize") return { statusCode: 200, headers: { "mcp-session-id": "S" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), "utf8") };
    const args = body.params.arguments;
    const endTime = args.time != null ? args.time : endSec;
    const klines = [];
    for (let i = 0; i < args.count; i++) klines.push({ time: endTime - i * 60, open: "1", high: "2", low: "0.5", close: String(1 + (i % 7) * 0.01), volume: "1" });
    return { statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ status: 200, data: { code: "XAUUSD", klines } }) }] } }), "utf8") };
  });
  const runJ = (endSec) => m.mktJin10SourceCreate(jin10Cat).execute(   // V4 变更：金十退役，适配器用例改用离线参考目录
    { capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d", points: 120 } },
    call(klineNet(endSec), { credential: "tok", profile: "jin10" })
  );
  const rJ = await runJ(endSecOf(Date.UTC(2026, 10, 25, 7, 0)));
  assert.equal(rJ.points.length, 120, "金十：长假休市的分时照常返回，翻页补齐");
  await assert.rejects(() => runJ(endSecOf(Date.UTC(2026, 10, 17, 7, 0))), (e) => e.code === "invalid_data" && e.detail === "stale-time");
});

function endSecOf(ms) { return Math.floor(ms / 1000); }

test("[MC-PROV-09] 腾讯 quote.batch 单请求多码逐项归一", { timeout: 10000 }, async () => {
  const f1 = new Array(40).fill(""); f1[3] = "3300.10"; f1[4] = "3280.00"; f1[30] = "20261204150000"; f1[31] = "20.10"; f1[32] = "0.61";
  const f2 = new Array(40).fill(""); f2[3] = "3900.00"; f2[4] = "3890.00"; f2[30] = "20261204150000"; f2[31] = "10.00"; f2[32] = "0.26";
  const net = fakeNet(() => textRes('v_sh000001="1~a~000001~' + f1.slice(3).join("~") + '"; v_sh000300="1~b~000300~' + f2.slice(3).join("~") + '";'));
  const r = await tencent.execute({ capability: "quote.batch", instrumentIds: ["index:SSE:000001", "index:CSI:000300"], params: {} }, call(net));
  assert.equal(net.state.requests.length, 1);     // 单请求
  assert.ok(net.state.requests[0].url.indexOf("sh000001") >= 0 && net.state.requests[0].url.indexOf("sh000300") >= 0);
  assert.equal(r.quotes.length, 2);
  const ids = r.quotes.map((q) => q.instrumentId).sort();
  assert.deepEqual(ids, ["index:CSI:000300", "index:SSE:000001"]);
  const sse = r.quotes.find((q) => q.instrumentId === "index:SSE:000001");
  assert.equal(sse.price, 3300.1);
});

test("[MC-PROV-10] 东财 code!=='1' 报错；sortEnd 游标；importance 恒 null", { timeout: 10000 }, async () => {
  const page1 = { code: "1", data: { fastNewsList: [{ code: "c1", title: "【重磅】标题", summary: "内容", showTime: "2026-12-04 15:00" }], sortEnd: "1796317030053210" } };
  const net = fakeNet(() => jsonRes(page1));
  const r = await east.execute({ capability: "news.feed", params: {} }, call(net));
  assert.equal(r.items.length, 1);
  const item = r.items[0];
  assert.equal(item.importance, null);            // 「【」启发式不进 importance
  assert.equal(item.id, "eastmoney:c1");
  assert.equal(item.providerId, "eastmoney");
  assert.equal(item.publishedAt, Date.UTC(2026, 11, 4, 7, 0));
  assert.equal(r.cursor, "1796317030053210");     // sortEnd 游标透出
  // 第二页带游标：URL 带 sortEnd
  const net2 = fakeNet((url) => { assert.ok(url.indexOf("sortEnd=1796317030053210") >= 0); return jsonRes(page1); });
  await east.execute({ capability: "news.feed", params: { cursor: "1796317030053210" } }, call(net2));
  // code!=='1' → 业务错误 invalid_data（脱敏）
  const bad = fakeNet(() => jsonRes({ code: "-1", message: "server busy Bearer abcdef1234567890abcdef1234567890" }));
  await assert.rejects(() => east.execute({ capability: "news.feed", params: {} }, call(bad)),
    (e) => e.code === "invalid_data" && e.message.indexOf("abcdef1234567890") === -1);
});

test("[MC-PROV-11] 东财游标字符集白名单，非法游标 fail-closed 零请求", { timeout: 10000 }, async () => {
  const net = fakeNet(() => { throw new Error("must not fetch"); });
  await assert.rejects(() => east.execute({ capability: "news.feed", params: { cursor: "abc$%!.." } }, call(net)), (e) => e.code === "invalid_data");
  await assert.rejects(() => east.execute({ capability: "news.feed", params: { cursor: "x".repeat(65) } }, call(net)), (e) => e.code === "invalid_data");
  assert.equal(net.state.requests.length, 0);
  // 合法字符集放行
  const okNet = fakeNet(() => jsonRes({ code: "1", data: { fastNewsList: [], sortEnd: null } }));
  await east.execute({ capability: "news.feed", params: { cursor: "2026-12-04 15:00:00,3" } }, call(okNet));
});

test("[MC-PROV-12] 金十握手三步 + tools/list 比对 + JSON/SSE 双形态；无效 JSON → parse", { timeout: 10000 }, async () => {
  const quotePayload = JSON.stringify({
    status: 200, data: { code: "XAUUSD", name: "金", open: "1.20", high: "2.00", low: "0.50", close: "1.50", ups_price: "0.01", ups_percent: "0.67", volume: "9", time: "2026-12-04 15:30" },
  });
  const rpc = (id, result) => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }), "utf8") });
  const tools = { tools: [{ name: "get_quote" }, { name: "get_kline" }, { name: "list_calendar" }, { name: "list_flash" }, { name: "search_flash" }] };
  const steps = [];
  const net = fakeNet((url, opts, n) => {
    const body = JSON.parse(opts.body);
    steps.push(body.method);
    if (n === 1) {
      assert.equal(body.method, "initialize");
      assert.equal(opts.headers.Authorization, "Bearer tok123");
      return { statusCode: 200, headers: { "mcp-session-id": "S1" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26" } }), "utf8") };
    }
    if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return rpc(body.id, tools);
    assert.equal(opts.headers["Mcp-Session-Id"], "S1");
    // tools/call：SSE 形态返回
    const sse = 'data: {"jsonrpc":"2.0","id":' + body.id + ',"result":{"content":[{"type":"text","text":' + JSON.stringify(quotePayload) + '}]}}\n\n';
    return { statusCode: 200, headers: {}, bytes: Buffer.from(sse, "utf8") };
  });
  const c = call(net, { credential: "tok123", profile: "jin10" });
  // V4 变更：金十退役（登记表 BLOCKED、目录无金十符号），适配器解析逻辑的离线用例改用 jin10Cat 参考目录
  const r = await m.mktJin10SourceCreate(jin10Cat).execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, c);
  assert.deepEqual(steps, ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  const q = r.quotes[0];
  assert.equal(q.price, 1.5);
  assert.equal(q.changePercent, 0.67);
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 30));
  // 缺工具 → unsupported + tool-missing
  const net2 = fakeNet((url, opts, n) => {
    const body = JSON.parse(opts.body);
    if (n === 1) return { statusCode: 200, headers: { "mcp-session-id": "S2" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), "utf8") };
    if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return rpc(body.id, { tools: [{ name: "get_quote" }] });
    throw new Error("must not call tools");
  });
  await assert.rejects(() => m.mktJin10SourceCreate(jin10Cat).execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net2, { credential: "tok", profile: "jin10" })),
    (e) => e.code === "unsupported" && e.detail === "tool-missing");
  // 无效 JSON → parse（不抛未捕获）
  const net3 = fakeNet((url, opts, n) => {
    const body = JSON.parse(opts.body);
    if (n === 1) return { statusCode: 200, headers: { "mcp-session-id": "S3" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), "utf8") };
    if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return rpc(body.id, tools);
    return { statusCode: 200, headers: {}, bytes: Buffer.from('data: {"jsonrpc":"2.0","id":' + body.id + ',"result":{"content":[{"type":"text","text":"{oops"}}]}}\n\n', "utf8") };
  });
  await assert.rejects(() => m.mktJin10SourceCreate(jin10Cat).execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net3, { credential: "tok", profile: "jin10" })),
    (e) => e.code === "parse");
});

test("[MC-PROV-13] 金十 get_kline count 钳位、time 终点降序 → 归一升序、100 根/页补齐", { timeout: 10000 }, async () => {
  const t0 = 1796371200;   // 2026-12-04T08:00:00Z（秒），与注入时钟同日
  let pageNo = 0;
  const argsSeen = [];
  const net = fakeNet((url, opts, n) => {
    const body = JSON.parse(opts.body);
    if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return { statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "get_quote" }, { name: "get_kline" }, { name: "list_calendar" }, { name: "list_flash" }, { name: "search_flash" }] } }), "utf8") };
    if (body.method === "initialize") return { statusCode: 200, headers: { "mcp-session-id": "S" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), "utf8") };
    argsSeen.push(body.params.arguments);
    pageNo++;
    const count = body.params.arguments.count;
    const endTime = body.params.arguments.time != null ? body.params.arguments.time : t0;
    // 终点往前取、降序返回
    const klines = [];
    for (let i = 0; i < count; i++) {
      const ts = endTime - i * 60;
      klines.push({ time: ts, open: "1", high: "2", low: "0.5", close: String(1 + (ts % 7) * 0.01), volume: "1" });
    }
    return { statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ status: 200, data: { code: "XAUUSD", klines } }) }] } }), "utf8") };
  });
  const r = await m.mktJin10SourceCreate(jin10Cat).execute(   // V4 变更：金十退役，适配器用例改用离线参考目录
    { capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d", points: 240 } },
    call(net, { credential: "tok", profile: "jin10" })
  );
  assert.equal(argsSeen.length, 3);               // 240 根 → 100/100/100 三页（封顶 maxPages=3），末页 slice
  assert.equal(argsSeen[0].count, 100);           // want=240 首页 count 钳到 100
  assert.equal(argsSeen[1].time, t0 - 99 * 60 - 1);   // time 终点 = 上一页最旧点（t0−99min）− 1
  assert.ok(argsSeen[2].time < argsSeen[1].time);
  assert.equal(r.points.length, 240);
  for (let i = 1; i < r.points.length; i++) assert.ok(r.points[i].timestamp > r.points[i - 1].timestamp, "归一升序");
});

test("[MC-PROV-14] 金十 401/403 → auth；额度文案 → quota；两层独立 Token 清洗", { timeout: 10000 }, async () => {
  const TOKEN = "jin10-secret-token-XYZ";
  const tools = { tools: [{ name: "get_quote" }, { name: "get_kline" }, { name: "list_calendar" }, { name: "list_flash" }, { name: "search_flash" }] };
  const rpc = (id, result) => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }), "utf8") });
  function handshaker(afterTools) {
    return fakeNet((url, opts, n) => {
      const body = JSON.parse(opts.body);
      if (n === 1) return { statusCode: 200, headers: { "mcp-session-id": "S" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), "utf8") };
      if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
      if (body.method === "tools/list") return rpc(body.id, tools);
      return afterTools(body);
    });
  }
  // 401 → auth（V4 变更：金十退役，适配器用例改用 jin10Cat 离线参考目录）
  const net401 = handshaker(() => { throw m.mktErr("auth", "upstream rejected credentials", { httpStatus: 401 }); });
  await assert.rejects(() => m.mktJin10SourceCreate(jin10Cat).execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net401, { credential: TOKEN, profile: "jin10" })),
    (e) => e.code === "auth" && e.message.indexOf(TOKEN) === -1);
  // 额度文案 → quota
  const netQuota = handshaker((body) => ({
    statusCode: 200, headers: {},
    bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: "MCP error -32000: 今日该工具调用次数已达上限，请明日再试 " + TOKEN }] } }), "utf8"),
  }));
  await assert.rejects(() => m.mktJin10SourceCreate(jin10Cat).execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(netQuota, { credential: TOKEN, profile: "jin10" })),
    (e) => { assert.equal(e.code, "quota"); assert.equal(e.message.indexOf(TOKEN), -1, "第二层清洗后不含 Token 原文"); return true; });
  // 客户端层（第一层）独立清洗：错误消息里的 Token 原文被替换
  const clientNet = fakeNet(() => { throw new Error("boom " + TOKEN); });
  const client = m.provJin10ClientCreate({ apiKey: TOKEN, transport: clientNet });
  await assert.rejects(() => client.call("get_quote", {}, { transport: clientNet, credential: TOKEN }),
    (e) => { assert.equal(String(e.message).indexOf(TOKEN), -1, "第一层清洗后不含原文"); assert.ok(String(e.message).indexOf("sk-") >= 0); return true; });
});

test("[MC-PROV-38] 金十 list_calendar：pub_time/star/consensus/affect_txt → 事件字段；方向只认利多/利好/利空", { timeout: 10000 }, async () => {
  const tools = { tools: [{ name: "get_quote" }, { name: "get_kline" }, { name: "list_calendar" }, { name: "list_flash" }, { name: "search_flash" }] };
  const rpc = (id, result) => ({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }), "utf8") });
  const rows = [
    { pub_time: "2026-12-04 20:30:00", title: "美国当周初请失业金人数", star: 4, actual: "21.2", consensus: "21.5", previous: "21.1", affect_txt: "利空" },
    { pub_time: "2026-12-04 09:30:00", title: "中国11月贸易帐(亿美元)", star: 3, consensus: "650", previous: "684", affect_txt: "利多" },
    { pub_time: "2026-12-04 09:00:00", title: "欧元区某数据", star: 3, affect_txt: "利好" },
    { pub_time: "2026-12-04 07:50:00", title: "日本某数据", star: 2, affect_txt: "中性" },
    { pub_time: "2026-12-04 07:00:00", title: "无方向数据", star: 1 },
  ];
  const net = fakeNet((url, opts, n) => {
    const body = JSON.parse(opts.body);
    if (n === 1) return { statusCode: 200, headers: { "mcp-session-id": "S" }, bytes: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), "utf8") };
    if (body.method === "notifications/initialized") return { statusCode: 200, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return rpc(body.id, tools);
    return rpc(body.id, { content: [{ type: "text", text: JSON.stringify({ status: 200, data: rows }) }] });
  });
  const r = await m.mktJin10SourceCreate(m.MKT_INSTRUMENTS).execute(
    { capability: "calendar.economic", params: {} }, call(net, { credential: "tok", profile: "jin10" }));
  assert.equal(r.events.length, 5);
  assert.equal(r.events[0].status, "released", "有 actual → released");
  assert.equal(r.events[0].affect, "bearish", "利空 → bearish");
  assert.equal(r.events[0].importance, 4, "star 1–5 直通");
  assert.equal(r.events[0].forecast, "21.5", "consensus → forecast");
  assert.equal(r.events[1].affect, "bullish", "利多 → bullish");
  assert.equal(r.events[1].status, "scheduled", "无 actual → scheduled");
  assert.equal(r.events[2].affect, "bullish", "利好 → bullish");
  assert.equal(r.events[3].affect, null, "中性不猜方向");
  assert.equal(r.events[4].affect, null, "缺方向字段 → null");
});

test("[MC-PROV-15] manifest 精确能力：未声明的 (capability, 资产) 不路由", { timeout: 10000 }, async () => {
  const approved = m.MARKET_PROVIDER_ADMISSION.map((r) => ({ id: r.id, admission: "APPROVED", approvedAt: "2026-12-04", updatedAt: "2026-12-04", evidence: [], conditions: [], maintainerNeeds: [] }));
  // V4 变更：金十退役——登记工厂表里已无 jin10（凭据+准入也入不了册），对照组改用在册源
  // sina / tencent / eastmoney / builtin-calendar
  const config = { providers: { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: true }, "builtin-calendar": { enabled: true } } };
  const reg = m.mktBuildRegistry({ config, admission: approved });
  assert.deepEqual(reg.routes["quote.batch"], ["sina", "tencent"]);   // 新浪（≤8 码/请求）与腾讯声明批量；日历源无（契约分册 §4.1 / §5）
  assert.deepEqual(reg.routes["calendar.economic"], ["builtin-calendar"]);
  assert.deepEqual(reg.routes["news.feed"], ["eastmoney"]);           // fednews 未启用不登记
  assert.ok(reg.routes["quote.latest"].indexOf("sina") === 0);        // sina → tencent（优先级在前）
  // 资产级精确：腾讯不接 equity:SZSE:000001（sz000001 可达也不路由）
  assert.equal(reg.providers.find((p) => p.id === "tencent").declares("quote.latest", "equity:SZSE:000001"), false);
  assert.equal(reg.providers.find((p) => p.id === "tencent").declares("quote.latest", "index:SSE:000001"), true);
  assert.equal(reg.providers.find((p) => p.id === "sina").declares("chart.intraday", "index:HKEX:HSI"), false);   // 恒指无新浪分时
  assert.equal(reg.providers.find((p) => p.id === "sina").declares("chart.intraday", "futures:NYMEX:CL:continuous"), true);
  assert.equal(reg.providers.find((p) => p.id === "builtin-calendar").declares("quote.latest", "macro:US:DGS10"), false);   // 日历源无报价
  // 生产登记表 × 在册四源全部启用：只登记已准入的源；金十（BLOCKED 且无登记工厂）不登记
  const regProd = m.mktBuildRegistry({ config, admission: m.MARKET_PROVIDER_ADMISSION });
  assert.deepEqual(regProd.providers.map((p) => p.id).sort(), ["builtin-calendar", "eastmoney", "sina", "tencent"]);
  assert.deepEqual(regProd.routes["calendar.economic"], ["builtin-calendar"], "经济日历 V4 由内置日历声明（原只有金十）");
  assert.ok(regProd.routes["news.feed"].indexOf("eastmoney") >= 0);
  assert.ok(regProd.routes["chart.ohlc"].length >= 1, "日 K 数据侧在生产登记表下有路由");
  // 生产登记表 × 没有启用任何源（默认状态）→ 注册数 0
  const regOffProd = m.mktBuildRegistry({ config: {}, admission: m.MARKET_PROVIDER_ADMISSION });
  assert.equal(regOffProd.providers.length, 0);
  assert.equal(regOffProd.routes["quote.latest"], undefined);
  // 未启用 → 不登记
  const regOff = m.mktBuildRegistry({ config: { providers: { sina: { enabled: false } } }, admission: approved });
  assert.equal(regOff.providers.length, 0);
});

test("[MC-PROV-16] NewsPage 游标绑定 provider：跨源/跨代拒用，源切换回首屏", { timeout: 10000 }, async () => {
  const calls = [];
  function newsProvider(id, priority, cursorValue) {
    const manifest = { id, version: "t", authType: "none", priority, capabilities: [{ capability: "news.feed", instrumentIds: null }], rateLimit: null, cachePolicy: {}, attribution: id, admission: "APPROVED" };
    return {
      id, manifest, priority,
      declares(cap) { return cap === "news.feed"; },
      symbolFor() { return null; },
      async execute(request, callObj) {
        calls.push({ id, cursor: request.params && request.params.cursor != null ? request.params.cursor : null });
        if (cursorValue.failNext && calls.filter((c) => c.id === id).length > 1) throw m.mktErr("network", "down");
        return { items: [{ id: id + ":1", providerId: id, publishedAt: 1, title: "t", summary: "s", url: null, importance: null, tags: [] }], cursor: id === "na" ? "CUR-NA" : "CUR-NB", hasMore: true, providerTimestamp: 1 };
      },
    };
  }
  const na = newsProvider("na", 1, {});
  const nb = newsProvider("nb", 2, {});
  const reg = { instruments: m.MKT_INSTRUMENTS, providers: [na, nb], routes: { "news.feed": ["na", "nb"] } };
  let clock = Date.UTC(2026, 11, 4, 8, 0, 0);
  const events = [];
  const svc = m.mktCreateService({
    now: () => clock, jitter: () => 0, registry: reg,
    admission: [{ id: "na", admission: "APPROVED" }, { id: "nb", admission: "APPROVED" }],
    config: { providers: { na: { enabled: true }, nb: { enabled: true } } },
    onEvent: (e) => events.push(e),
  });
  svc.enable();
  const r1 = await svc.query({ capability: "news.feed", params: {}, requestId: "p16a" });
  assert.equal(r1.source.providerId, "na");
  assert.equal(calls[calls.length - 1].cursor, null);
  // 第二页带 na 的游标：na 失败 → nb 接手时必须丢掉 na 的游标（首屏重来）
  const origExecute = na.execute;
  na.execute = async (request, callObj) => {
    calls.push({ id: "na", cursor: request.params && request.params.cursor != null ? request.params.cursor : null });
    throw m.mktErr("network", "down");
  };
  const r2 = await svc.query({ capability: "news.feed", params: { cursor: "CUR-NA" }, requestId: "p16b" });
  assert.equal(r2.source.providerId, "nb");
  const nbCall = calls.filter((c) => c.id === "nb").pop();
  assert.equal(nbCall.cursor, null, "跨源游标拒用，回首屏");
  // 换代后旧游标一律拒用（binding.generation 不符 → 剥游标、回首屏）
  svc.setCredential("anon", "k");
  na.execute = origExecute;
  const r3 = await svc.query({ capability: "news.feed", params: { cursor: "CUR-NB" }, requestId: "p16c" });
  assert.equal(r3.source.providerId, "na");       // 新一代回 na 首屏
  assert.equal(calls[calls.length - 1].cursor, null, "跨代游标拒用");
  svc.dispose();
});

test("[MC-PROV-17] 合法空：日历当日无事件 → data=[]+error=null；搜索无命中 ≠ 失败", { timeout: 10000 }, async () => {
  function emptyProvider(id, capability, payload) {
    const manifest = { id, version: "t", authType: "none", priority: 1, capabilities: [{ capability, instrumentIds: null }], rateLimit: null, cachePolicy: {}, attribution: id, admission: "APPROVED" };
    return {
      id, manifest, priority: 1,
      declares(cap) { return cap === capability; },
      symbolFor() { return null; },
      async execute() { return payload; },
    };
  }
  const reg = {
    instruments: m.MKT_INSTRUMENTS,
    providers: [emptyProvider("cal", "calendar.economic", { events: [], providerTimestamp: null }), emptyProvider("srch", "news.search", { items: [], cursor: null, hasMore: false, providerTimestamp: null })],
    routes: { "calendar.economic": ["cal"], "news.search": ["srch"] },
  };
  const svc = m.mktCreateService({
    now: () => Date.UTC(2026, 11, 4, 8, 0, 0), jitter: () => 0, registry: reg,
    admission: [{ id: "cal", admission: "APPROVED" }, { id: "srch", admission: "APPROVED" }],
    config: { providers: { cal: { enabled: true }, srch: { enabled: true } } },
  });
  svc.enable();
  const rc = await svc.query({ capability: "calendar.economic", params: { range: "today" }, requestId: "p17a" });
  assert.deepEqual(rc.data, []);
  assert.equal(rc.error, null);
  assert.equal(rc.quality.status, "ok");
  assert.equal(rc.quality.freshness, "live");     // 合法空是数据不是降级
  const rs = await svc.query({ capability: "news.search", params: { keyword: "不存在的词" }, requestId: "p17b" });
  assert.deepEqual(rs.data.items, []);
  assert.equal(rs.error, null);
  assert.equal(rs.quality.status, "ok");
  svc.dispose();
});

test("[MC-PROV-18] 错误资产/时间倒挂/未来时间/离群过期 → invalid_data / parse", { timeout: 10000 }, async () => {
  // 换行错位：hf 代码吃到 fx 形态的行 → 首字段是时刻串，price 解析不出 → parse
  const net1 = fakeNet(() => textRes('var hq_str_hf_XAU="15:30:00,,,,,1.0500,1.0580,1.0520,1.0550,x,-0.21,-0.0042,,,,,,2026-12-04";'));
  await assert.rejects(() => sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net1)), (e) => e.code === "parse");
  // 时间倒挂：分时行非升序
  const net2 = fakeNet(() => textRes(jsonpText([
    ["15:46", 100.2, 0, 0, 100.1, "2026-12-04 15:46:00"],
    ["15:45", 100.1, 0, 0, 100.0, "2026-12-04 15:45:00"],
  ])));
  await assert.rejects(() => sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d" } }, call(net2)),
    (e) => e.code === "invalid_data" && e.detail === "time-order");
  // 未来时间
  const net3 = fakeNet(() => textRes(jsonpText([["15:45", 100.1, 0, 0, 100.0, "2026-12-06 15:45:00"]])));
  await assert.rejects(() => sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d" } }, call(net3)),
    (e) => e.code === "invalid_data" && e.detail === "future-time");
  // 序列已死（>16 个自然日；3 天的周末休市见 MC-PROV-21）
  const net4 = fakeNet(() => textRes(jsonpText([["15:45", 100.1, 0, 0, 100.0, "2026-11-10 15:45:00"]])));
  await assert.rejects(() => sina.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { range: "1d" } }, call(net4)),
    (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 报价时间离群（>16 个自然日，ADR D30；7～16 天的合法降级见 MC-PROV-37）
  const net5 = fakeNet(() => textRes('var hq_str_hf_XAU="673.20,672.00,673.20,100.00,677.60,672.10,15:30:00,660.00,661.20,0,0,0,2026-11-01,x";'));
  await assert.rejects(() => sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net5)),
    (e) => e.code === "invalid_data" && e.detail === "stale-time");
});

test("[MC-PROV-19] 新浪 quote.batch：多码单请求逐项归一；空串/离群行只丢该项；>8 个代码分批；全坏 → parse", { timeout: 10000 }, async () => {
  const HF = "673.20,672.00,673.20,100.00,677.60,672.10,15:30:00,660.00,661.20,0,0,0,2026-12-04,x";
  const FX = "15:30:00,,,,,150.0000,151.0000,149.5000,150.5000,USDJPY,-0.21,-0.0042,,,,,,2026-12-04";
  const body = [
    'var hq_str_hf_XAU="' + HF + '";',
    'var hq_str_fx_susdjpy="' + FX + '";',
    'var hq_str_rt_hkHSI="";',                                           // 空串：停牌/无数据
    'var hq_str_hf_XAG="673.20,672.00,673.20,100.00,677.60,672.10,15:30:00,660.00,661.20,0,0,0,2026-11-01,x";', // 离群过期
    'var hq_str_hf_GC="1,2,3,4,5,6,15:30:00,8,9,0,0,0,2026-12-04,x";',  // 上游多回、未请求的代码
  ].join("\r\n");
  const net = fakeNet(() => textRes(body));
  const r = await sina.execute({
    capability: "quote.batch",

    instrumentIds: ["commodity:spot:XAUUSD", "fx:USD:JPY", "index:HKEX:HSI", "commodity:spot:XAGUSD"],
    params: {},
  }, call(net));
  assert.equal(net.state.requests.length, 1, "≤8 个代码只发一次请求");
  assert.equal(net.state.requests[0].opts.headers.Referer, "https://finance.sina.com.cn");
  const codes = net.state.requests[0].url.split("list=")[1].split(",");
  assert.deepEqual(codes, ["hf_XAU", "fx_susdjpy", "rt_hkHSI", "hf_XAG"]);
  assert.deepEqual(r.quotes.map((q) => q.instrumentId), ["commodity:spot:XAUUSD", "fx:USD:JPY"], "坏行与未请求的代码不留伪造行");
  assert.equal(r.quotes[0].price, 673.2);
  assert.equal(r.quotes[0].change, 13.2);
  assert.equal(r.quotes[1].price, 150.5);
  assert.equal(r.quotes[1].open, null);
  assert.equal(r.providerTimestamp, Date.UTC(2026, 11, 4, 7, 30));

  // >8 个代码：按 batchMax 顺序分批（10 → 8 + 2），全部逐项归一
  const ten = ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "commodity:spot:XPTUSD", "futures:NYMEX:CL:continuous",
    "futures:ICE:BRN:continuous", "futures:NYMEX:NG:continuous", "fx:EUR:USD", "fx:USD:JPY", "fx:GBP:USD", "fx:USD:CNH"];
  const net2 = fakeNet((url) => {
    const syms = url.split("list=")[1].split(",");
    return textRes(syms.map((s) => 'var hq_str_' + s + '="' + (s.indexOf("hf_") === 0 ? HF : FX) + '";').join("\n"));
  });
  const r2 = await sina.execute({ capability: "quote.batch", instrumentIds: ten, params: {} }, call(net2));
  assert.equal(net2.state.requests.length, 2);
  assert.equal(net2.state.requests[0].url.split("list=")[1].split(",").length, 8);
  assert.equal(net2.state.requests[1].url.split("list=")[1].split(",").length, 2);
  assert.equal(r2.quotes.length, 10);
  assert.deepEqual(r2.quotes.map((q) => q.instrumentId), ten);

  // 声明核对：quote.batch 与 quote.latest 覆盖同一批资产（总览不会漏掉只在新浪有的品种）
  const caps = sina.manifest.capabilities;
  const latest = caps.find((c) => c.capability === "quote.latest");
  const batch = caps.find((c) => c.capability === "quote.batch");
  assert.deepEqual(batch.instrumentIds, latest.instrumentIds);
  assert.equal(batch.limits.batchMax, 8);

  // 全部无可用行 → parse（不是空数组成功）
  const net3 = fakeNet(() => textRes('var hq_str_hf_XAU="";\n'));
  await assert.rejects(() => sina.execute({ capability: "quote.batch", instrumentIds: ["commodity:spot:XAUUSD"], params: {} }, call(net3)),
    (e) => e.code === "parse");
  // 未声明资产（腾讯专属：美股指数）→ unsupported，零请求（A 股指数 2026-12-05 起有新浪报价，不再当反例）
  const net4 = fakeNet(() => textRes(body));
  await assert.rejects(() => sina.execute({ capability: "quote.batch", instrumentIds: ["index:US:DJI"], params: {} }, call(net4)),
    (e) => e.code === "unsupported");
  assert.equal(net4.state.requests.length, 0);
});

test("[MC-PROV-22] 准入门只认精确的 \"APPROVED\"：REVIEW / approved / 前后空白 / 空串 / null / 缺字段一律不登记，配置里显式启用也不行", { timeout: 10000 }, () => {
  // V4 变更：金十退役（登记工厂移除，任何准入值都入不了册）——第四个成员改用同为 required 凭据模式的
  // tickflow（在册、官方规范已核、默认关闭），凭据门语义由 credentialGet 体现
  const ids = ["sina", "tencent", "eastmoney", "tickflow"];
  const config = { providers: { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: true }, tickflow: { enabled: true } } };
  const credGet = (id) => (id === "tickflow" ? "tok" : null);
  const approved = m.mktBuildRegistry({ config, admission: ids.map((id) => ({ id, admission: "APPROVED" })), credentialGet: credGet });
  assert.equal(approved.providers.length, 4, "对照组：精确的 APPROVED 才登记 4 个");
  assert.ok(Object.keys(approved.routes).length > 0);
  for (const bad of ["REVIEW", "PENDING", "approved", "Approved", " APPROVED", "APPROVED ", "APPROVED\n", "BLOCKED", "", null, undefined, 1, 0, true, {}]) {
    const reg = m.mktBuildRegistry({ config, admission: ids.map((id) => ({ id, admission: bad })), credentialGet: credGet });
    assert.equal(reg.providers.length, 0, "准入值 " + JSON.stringify(bad) + " 不得登记任何源");
    assert.deepEqual(Object.keys(reg.routes), [], "没有路由");
  }
  // 准入记录缺 admission 字段：同样一个都不登记
  assert.equal(m.mktBuildRegistry({ config, admission: ids.map((id) => ({ id })), credentialGet: credGet }).providers.length, 0);
  // 表不是数组、或是空数组：同样一个都不登记。四源全 BLOCKED 的年代这里恰好也是 0，但靠的是「回退到受审登记表、
  // 而受审登记表恰好为空」——实现其实是 fail-open 的回退，三源准入后会把畸形入参静默换成生产表。
  // 现在 fail-closed：畸形入参不登记（MC-SVC-54 在服务层钉同一口径）
  for (const badTable of ["APPROVED", [], null, {}, 0]) {
    const regBad = m.mktBuildRegistry({ config, admission: badTable });
    assert.equal(regBad.providers.length, 0, "admission=" + JSON.stringify(badTable) + " 不得登记任何源");
    assert.deepEqual(Object.keys(regBad.routes), []);
  }
  // 没传 admission：才用受审登记表
  assert.deepEqual(m.mktBuildRegistry({ config }).providers.map((p) => p.id).sort(), ["eastmoney", "sina", "tencent"]);
});

test("[MC-PROV-23] 腾讯 qt 代码位回校验：返回行的 [2] 与请求代码对不上就丢弃，不拿别的资产行顶替", { timeout: 10000 }, async () => {
  const row = (code) => { const f = new Array(40).fill(""); f[3] = "3300.10"; f[4] = "3280.00"; f[30] = "20261204150000"; f[31] = "20.10"; f[32] = "0.61"; return "1~x~" + code + "~" + f.slice(3).join("~"); };
  // 变量名说是 sh000001，行里的代码位却是 000300：串号 → 单项报价 parse 失败而非把沪深300当成上证
  const crossed = fakeNet(() => textRes('v_sh000001="' + row("000300") + '";'));
  await assert.rejects(() => tencent.execute({ capability: "quote.latest", instrumentId: "index:SSE:000001", params: {} }, call(crossed)),
    (e) => e.code === "parse");
  // 批量：两行的代码位互换 → 两行都不认，没有可用行
  const swapped = fakeNet(() => textRes('v_sh000001="' + row("000300") + '"; v_sh000300="' + row("000001") + '";'));
  await assert.rejects(() => tencent.execute({ capability: "quote.batch", instrumentIds: ["index:SSE:000001", "index:CSI:000300"], params: {} }, call(swapped)),
    (e) => e.code === "parse");
  // 代码位正确时照常解析（对照：回校验不是把所有行都拒了）
  const ok = fakeNet(() => textRes('v_sh000001="' + row("000001") + '";'));
  const r = await tencent.execute({ capability: "quote.latest", instrumentId: "index:SSE:000001", params: {} }, call(ok));
  assert.equal(r.quotes[0].price, 3300.1);
  // 各家族的代码位写法：hk 去前缀、us 前加点
  const usRow = "200~Dow~.DJI~39000.00~38900.00~38950.00~100~" + new Array(24).fill("").join("~") + "2026-12-04 13:46:39";
  const usNet = fakeNet(() => textRes('v_usDJI="' + usRow + '";'));
  const us = await tencent.execute({ capability: "quote.latest", instrumentId: "index:US:DJI", params: {} }, call(usNet));
  assert.equal(us.quotes[0].price, 39000);
});

test("[MC-PROV-24] 东财快讯按 limit 取页：pageSize=limit，hasMore 以 limit 计，游标仍是本页末条", { timeout: 10000 }, async () => {
  const page = (n) => ({ code: "1", data: { fastNewsList: Array.from({ length: n }, (_, i) => ({ code: "c" + i, title: "t" + i, showTime: "2026-12-04 15:00" })), sortEnd: "1796317030053210" } });
  const net5 = fakeNet(() => jsonRes(page(5)));
  const r5 = await east.execute({ capability: "news.feed", params: { limit: 5 } }, call(net5));
  assert.ok(net5.state.requests[0].url.indexOf("pageSize=5") >= 0, "limit=5 → pageSize=5");
  assert.equal(r5.items.length, 5);
  assert.equal(r5.hasMore, true, "取满 5 条 → 还有更多");
  // 要 20 条只回 3 条：没取满一页 = 到头
  const net3 = fakeNet(() => jsonRes(page(3)));
  const r3 = await east.execute({ capability: "news.feed", params: {} }, call(net3));
  assert.ok(net3.state.requests[0].url.indexOf("pageSize=20") >= 0, "缺省 pageSize=20");
  assert.equal(r3.hasMore, false);
  assert.equal(r3.cursor, "1796317030053210");
  // 缺省一页取满 → 还有更多
  const net20 = fakeNet(() => jsonRes(page(20)));
  assert.equal((await east.execute({ capability: "news.feed", params: {} }, call(net20))).hasMore, true);
  assert.equal(east.manifest.capabilities[0].limits.pageSizeMax, 50);
});

test("[MC-PROV-25] 腾讯 hf_（外盘期货，逗号分隔）：今开取 [8] 不取 [3]（卖价）、昨收 [7]；黄金从此有腾讯报价但不声明分时", { timeout: 10000 }, async () => {
  // 2026-12-05 实测形态：[1] 是涨跌%（新浪同位置是昨收），[3] 是卖价
  const row = "673.20,2.00,673.20,673.55,677.60,672.10,15:30:00,660.00,661.20,0,0,0,2026-12-04,XAU";
  const net = fakeNet(() => textRes('v_hf_XAU="' + row + '";'));
  const r = await tencent.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(net));
  assert.ok(net.state.requests[0].url.indexOf("q=hf_XAU") >= 0);
  const q = r.quotes[0];
  assert.equal(q.price, 673.2);
  assert.equal(q.previousClose, 660);             // [7]
  assert.equal(q.open, 661.2);                    // [8] 才是今开；[3]=673.55 是卖价
  assert.equal(q.high, 677.6);
  assert.equal(q.low, 672.1);
  assert.equal(q.change, 13.2);
  assert.equal(q.changePercent, 2);
  assert.equal(q.volume, null);
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 30));
  assert.equal(tencent.declares("quote.latest", "commodity:spot:XAUUSD"), true, "黄金有腾讯报价（第二来源）");
  assert.equal(tencent.declares("quote.batch", "commodity:spot:XAUUSD"), true);
  assert.equal(tencent.declares("chart.intraday", "commodity:spot:XAUUSD"), false, "minute/query 不认 hf_：不声明分时");
});

test("[MC-PROV-26] 腾讯 wh（外汇，22 字段）：昨收 [6] 今开 [7] 高低 [8][9] 涨跌 [12][13]；代码位回校验；USDCNH 仍无腾讯来源", { timeout: 10000 }, async () => {
  const f = new Array(22).fill("");
  f[0] = "310"; f[1] = "EURUSD"; f[2] = "EURUSD"; f[3] = "1.0830"; f[4] = "0"; f[5] = "20261204150000";
  f[6] = "1.0816"; f[7] = "1.0812"; f[8] = "1.0859"; f[9] = "1.0789"; f[10] = "1.0829"; f[11] = "1.0830"; f[12] = "0.0020"; f[13] = "0.18"; f[21] = "2026-12-04";   // [12][13] 故意不等于 (价-昨收)：钉住「涨跌用上游的，不自算」
  const net = fakeNet(() => textRes('v_whEURUSD="' + f.join("~") + '";'));
  const r = await tencent.execute({ capability: "quote.latest", instrumentId: "fx:EUR:USD", params: {} }, call(net));
  assert.ok(net.state.requests[0].url.indexOf("q=whEURUSD") >= 0);
  const q = r.quotes[0];
  assert.equal(q.price, 1.083);
  assert.equal(q.previousClose, 1.0816);
  assert.equal(q.open, 1.0812, "腾讯外汇有今开（新浪 fx_s 没有）");
  assert.equal(q.high, 1.0859);
  assert.equal(q.low, 1.0789);
  assert.equal(q.change, 0.002, "涨跌额取上游 [12]（自算会是 0.0014）");
  assert.equal(q.changePercent, 0.18, "涨跌 % 取上游 [13]（自算会是 0.13）");
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 0));
  // 代码位回校验：变量名是 whEURUSD、行里的代码却是 USDJPY → 解析不出
  f[2] = "USDJPY";
  const crossed = fakeNet(() => textRes('v_whEURUSD="' + f.join("~") + '";'));
  await assert.rejects(() => tencent.execute({ capability: "quote.latest", instrumentId: "fx:EUR:USD", params: {} }, call(crossed)),
    (e) => e.code === "parse");
  // 离岸人民币：腾讯 whUSDCNH 不返回（2026-12-05 实测）→ 目录里保持为空，回 unsupported 零请求
  // （V4 变更：id 为 fx:USD:CNH；且目录 providerSymbols 不再写 tencent:null 占位，直接省键）
  const cnhNet = fakeNet(() => { throw new Error("must not fetch"); });
  await assert.rejects(() => tencent.execute({ capability: "quote.latest", instrumentId: "fx:USD:CNH", params: {} }, call(cnhNet)),
    (e) => e.code === "unsupported");
  assert.equal(tencent.declares("chart.intraday", "fx:EUR:USD"), false, "外汇不声明腾讯分时");
});

test("[MC-PROV-27] 新浪 sh/sz（A 股指数）：今开 [1] 昨收 [2] 现价 [3]；成交量口径不一致不取；A 股指数从此有新浪报价但无新浪分时", { timeout: 10000 }, async () => {
  const f = new Array(33).fill("0");
  f[0] = "SSE"; f[1] = "3685.6220"; f[2] = "3664.0214"; f[3] = "3618.6890"; f[4] = "3700.0000"; f[5] = "3607.6202";   // 最高故意不等于今开（实测那天开=高，照抄会让 [1]/[4] 取混看不出）
  f[8] = "538890760"; f[9] = "934160268200"; f[30] = "2026-12-04"; f[31] = "15:35:57"; f[32] = "00";
  const net = fakeNet(() => textRes('var hq_str_sh000001="' + f.join(",") + ',";\n'));
  const r = await sina.execute({ capability: "quote.latest", instrumentId: "index:SSE:000001", params: {} }, call(net));
  assert.ok(net.state.requests[0].url.indexOf("sh000001") >= 0);
  const q = r.quotes[0];
  assert.equal(q.price, 3618.689);
  assert.equal(q.previousClose, 3664.0214);
  assert.equal(q.open, 3685.622);
  assert.equal(q.high, 3700);
  assert.equal(q.low, 3607.6202);
  assert.equal(q.changePercent, -1.24, "与腾讯同日涨跌 % 一致");
  assert.equal(q.volume, null, "上证手 / 深证股口径不一：不取");
  assert.equal(q.providerTimestamp, Date.UTC(2026, 11, 4, 7, 35, 57), "时间 [31] 带秒");
  assert.equal(sina.declares("quote.latest", "index:SSE:000001"), true, "A 股指数有新浪报价（第二来源）");
  assert.equal(sina.declares("chart.intraday", "index:SSE:000001"), false, "新浪 A 股指数无分时");
  // 批量：沪市与深市代码混在一批，逐行归位
  const g = f.slice(); g[0] = "SZSE"; g[2] = "11035.204"; g[3] = "10701.060";
  const net2 = fakeNet(() => textRes('var hq_str_sh000688="' + f.join(",") + ',";\nvar hq_str_sz399001="' + g.join(",") + ',";\n'));
  const rb = await sina.execute({ capability: "quote.batch", instrumentIds: ["index:SSE:000688", "index:SZSE:399001"], params: {} }, call(net2));
  assert.equal(rb.quotes.length, 2);
  assert.deepEqual(rb.quotes.map((x) => x.instrumentId).sort(), ["index:SSE:000688", "index:SZSE:399001"]);
});

test("[MC-PROV-28] 目录映射（V4 126 项：V3 实测登记的符号一个不丢、金十映射恰 27 项且符号与品种 symbol 一致、同花顺映射恰 16 项 A 股）；取不到或无法核实的候选不登记", { timeout: 10000 }, () => {
  // 2026-12-12 变更：金十解禁，官方品种表对上的 27 项（贵金属 5 / 外汇 8 / 指数 14）写入 providerSymbols.jin10
  assert.equal(m.MKT_INSTRUMENTS.length, 126);
  const sym = (id) => m.MKT_INSTRUMENTS.find((i) => i.id === id).providerSymbols;
  assert.deepEqual(sym("index:HKEX:HSTECH"), { sina: "rt_hkHSTECH", tencent: "hkHSTECH" });
  assert.deepEqual(sym("index:HKEX:HSCEI"), { sina: "rt_hkHSCEI", tencent: "hkHSCEI" });
  assert.deepEqual(sym("index:SSE:000688"), { sina: "sh000688", tencent: "sh000688", hithink: "000688.SH" });
  assert.deepEqual(sym("index:CSI:000905"), { sina: "sh000905", tencent: "sh000905", hithink: "000905.SH" });
  assert.deepEqual(sym("futures:COMEX:HG:continuous"), { sina: "hf_HG", tencent: "hf_HG" });
  assert.deepEqual(sym("commodity:spot:XPDUSD"), { sina: "hf_XPD", tencent: "hf_XPD", jin10: "XPDUSD" });
  assert.equal(sym("commodity:spot:XAUUSD").tencent, "hf_XAU", "默认芯片品种黄金有第二来源");
  for (const id of ["index:HKEX:HSTECH", "index:HKEX:HSCEI", "index:SSE:000688", "index:CSI:000905", "futures:COMEX:HG:continuous"]) {
    assert.equal(sym(id).jin10, undefined, id + "：不在金十 27 项映射里（V4 省键而非 null 占位）");
  }
  const jin10Mapped = m.MKT_INSTRUMENTS.filter((i) => i.providerSymbols && i.providerSymbols.jin10 !== undefined);
  assert.deepEqual(jin10Mapped.map((i) => i.id).sort(), [
    "commodity:spot:COPPER", "commodity:spot:XAGUSD", "commodity:spot:XAUUSD", "commodity:spot:XPDUSD", "commodity:spot:XPTUSD",
    "fx:AUD:USD", "fx:EUR:USD", "fx:GBP:USD", "fx:NZD:USD", "fx:USD:CAD", "fx:USD:CHF", "fx:USD:HKD", "fx:USD:JPY",
    "index:AU:AXJO", "index:BR:BVSP", "index:CSI:000300", "index:DE:GDAXI", "index:FR:FCHI", "index:HKEX:HSI", "index:JP:N225",
    "index:KR:KS11", "index:SSE:000001", "index:SZSE:399001", "index:SZSE:399006", "index:UK:FTSE", "index:US:DJI", "index:US:SPX",
  ].sort(), "金十映射恰好是官方品种表对上的 27 项（贵金属 5 / 外汇 8 / 指数 14）");
  for (const i of jin10Mapped) assert.equal(i.providerSymbols.jin10, i.symbol, i.id + "：金十符号与品种 symbol 一致");
  // 2026-12-12 变更：同花顺接入，A 股 16 项（指数 6 / 股票 6 / ETF 4）写入 providerSymbols.hithink（同花顺代码＝代码＋.SH / .SZ）
  const htMapped = m.MKT_INSTRUMENTS.filter((i) => i.providerSymbols && i.providerSymbols.hithink !== undefined);
  assert.deepEqual(htMapped.map((i) => i.id).sort(), [
    "equity:SSE:600036", "equity:SSE:600519", "equity:SSE:601318", "equity:SZSE:000001", "equity:SZSE:000858", "equity:SZSE:300750",
    "etf:SSE:510300", "etf:SSE:510500", "etf:SSE:588000", "etf:SZSE:159915",
    "index:CSI:000300", "index:CSI:000905", "index:SSE:000001", "index:SSE:000688", "index:SZSE:399001", "index:SZSE:399006",
  ].sort(), "同花顺映射恰好是 A 股 16 项（指数 6 / 股票 6 / ETF 4）");
  for (const i of htMapped) {
    assert.equal(i.providerSymbols.hithink, i.symbol + (i.exchange === "SZSE" ? ".SZ" : ".SH"), i.id + "：同花顺代码＝代码＋市场后缀");
    if (i.providerSymbols.tickflow !== undefined) assert.equal(i.providerSymbols.hithink, i.providerSymbols.tickflow, i.id + "：与 tickflow 的同花顺代码一致");
  }
  assert.equal(htMapped.filter((i) => i.providerSymbols.tickflow === undefined).length, 6, "六只指数此前只有抓取源：现在多一家官方源");
  assert.equal(htMapped.length, 16);
  const cnStocks = m.MKT_INSTRUMENTS.filter((i) => (i.group === "equity" || i.group === "etf") && /^(SSE|SZSE|BSE)$/.test(i.exchange));
  assert.ok(cnStocks.length === 10 && cnStocks.every((i) => i.providerSymbols.hithink !== undefined), "目录里沪深交易所的 10 只股票 / ETF 全部登记了同花顺代码（美股 / 港股不在该源的公开接入范围内，不登记）");
  assert.ok(m.MKT_INSTRUMENTS.filter((i) => i.group === "equity" && i.exchange !== "SSE" && i.exchange !== "SZSE").every((i) => i.providerSymbols.hithink === undefined), "非 A 股股票不登记同花顺代码");
  assert.equal(sym("fx:USD:CNH").tencent, undefined, "腾讯 whUSDCNH 不返回：保持只有新浪（V4 省键而非 null 占位）");
  assert.equal(sym("fx:USD:CNH").jin10, undefined, "USDCNH 在金十标注「美元/人民币」、在岸离岸不明：故意不映射");
  assert.equal(sym("fx:USD:CHF").sina, "fx_susdchf", "美元/瑞郎的新浪代码更正（fx_suschf 上游返回空）");
  // 免费源取不到 / 无法核实的候选：不登记（DAX 等全球指数没有免费源；金十虽映射但需凭据且默认关，不进免费路由）
  assert.equal(sym("index:DE:GDAXI").sina, undefined);
  assert.equal(sym("index:DE:GDAXI").tencent, undefined);
  assert.ok(!m.MKT_INSTRUMENTS.some((i) => /DXY|VIX/.test(i.symbol)));
  // 默认自选与目录 defaultWatch 是同一份数据（M09 对齐，2026-12-06）：调度表不再手抄、永不漂移；
  // 新增/摘除品种只改目录行的 defaultWatch 标志，两处镜像一致。
  // V4（2026-12-09）：缺省自选集合＝契约 §8.1 的首次启动精选预设 8 项（摘 USDCNH，加 SPX / BTCUSD / 美债10Y）；
  // 这里按目录顺序钉，挂载 PRESET_WATCHLIST 按契约展示序（集合一致由 extension-market 用例锁定）。
  assert.deepEqual(m.MKT_DEFAULT_WATCHLIST,
    ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "fx:USD:JPY", "crypto:spot:BTCUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "macro:US:DGS10"]);
  assert.deepEqual(m.MKT_INSTRUMENTS.filter((i) => i.defaultWatch).map((i) => i.id), m.MKT_DEFAULT_WATCHLIST,
    "目录 defaultWatch 行与 MKT_DEFAULT_WATCHLIST 镜像一致");
  // 腾讯分时只声明 sh/sz/hk/us；新浪分时只声明 hf_
  const tcIntraday = tencent.manifest.capabilities.find((c) => c.capability === "chart.intraday").instrumentIds;
  assert.ok(tcIntraday.indexOf("index:HKEX:HSTECH") >= 0 && tcIntraday.indexOf("index:SSE:000688") >= 0);
  for (const id of ["commodity:spot:XAUUSD", "fx:EUR:USD", "futures:COMEX:HG:continuous"]) assert.ok(tcIntraday.indexOf(id) < 0, id);
  const sinaIntraday = sina.manifest.capabilities.find((c) => c.capability === "chart.intraday").instrumentIds;
  assert.ok(sinaIntraday.indexOf("commodity:spot:XPDUSD") >= 0 && sinaIntraday.indexOf("futures:COMEX:HG:continuous") >= 0);
  assert.ok(sinaIntraday.indexOf("index:SSE:000001") < 0);
});

test("[MC-PROV-29] 腾讯日K（fqkline/get）：行 [日期,开,收,高,低,量]（第 2 位是收盘）；A 股量手×100 成股、美股不乘；美股代码带点；空序列 unavailable；hf_ 不声明", { timeout: 10000 }, async () => {
  const body = { code: 0, data: { sh000001: { day: [
    ["2026-12-04", "3685.620", "3618.690", "3685.620", "3607.620", "538890760.000"],
    ["2026-12-03", "3600.000", "3610.000", "3620.000", "3590.000", "100.000"],
    ["2026-12-03", "3600.000", "3610.000", "3620.000", "3590.000", "100.000"],   // 重复日：去重
    ["2026-12-02", "bad", "3610.000", "3620.000", "3590.000", "100.000"],        // 价格坏行：丢弃
  ], qt: {}, prec: 2, version: "1" } } };
  const net = fakeNet((url) => { assert.ok(url.indexOf("fqkline/get?param=sh000001%2Cday%2C%2C%2C120%2C") >= 0, "指数无复权：末段留空、不带 qfq；" + url); return jsonRes(body); });
  const r = await tencent.execute({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: {} }, call(net));
  assert.equal(r.bars.length, 2, "升序、去重、丢坏行");
  assert.deepEqual(r.bars[0], { timestamp: Date.UTC(2026, 11, 3), open: 3600, high: 3620, low: 3590, close: 3610, volume: 10000, adjustment: "none", interval: "1d", session: "regular" });
  assert.equal(r.bars[1].open, 3685.62, "第 1 位是开");
  assert.equal(r.bars[1].close, 3618.69, "第 2 位是收盘，不是最高");
  assert.equal(r.bars[1].high, 3685.62);
  assert.equal(r.bars[1].low, 3607.62);
  assert.equal(r.bars[1].volume, 53889076000, "A 股手 ×100 成股（与新浪同日 51219271400 股逐根核对一致）");
  // limit 透传；美股必须用带点的代码，量不乘
  const usBody = { code: 0, data: { "us.DJI": { day: [["2026-12-04", "51143.43", "50889.45", "51372.54", "50849.34", "378028344"]] } } };
  const usNet = fakeNet((url) => { assert.ok(url.indexOf("param=us.DJI%2Cday%2C%2C%2C5%2C") >= 0, url); return jsonRes(usBody); });
  const us = await tencent.execute({ capability: "chart.ohlc", instrumentId: "index:US:DJI", params: { limit: 5 } }, call(usNet));
  assert.equal(us.bars.length, 1);
  assert.equal(us.bars[0].volume, 378028344);
  // 空序列 → unavailable（不伪造）
  const emptyNet = fakeNet(() => jsonRes({ code: 0, msg: "", data: { hkHSI: { day: [] } } }));
  await assert.rejects(() => tencent.execute({ capability: "chart.ohlc", instrumentId: "index:HKEX:HSI", params: {} }, call(emptyNet)),
    (e) => e.code === "unavailable" && e.detail === "empty-series");
  // 外盘期货 / 外汇：fqkline 不认 → 不声明，零请求
  const noNet = fakeNet(() => { throw new Error("must not fetch"); });
  await assert.rejects(() => tencent.execute({ capability: "chart.ohlc", instrumentId: "commodity:spot:XAUUSD", params: {} }, call(noNet)),
    (e) => e.code === "unsupported");
  assert.equal(tencent.declares("chart.ohlc", "index:HKEX:HSTECH"), true);
  assert.equal(tencent.declares("chart.ohlc", "fx:EUR:USD"), false);
});

test("[MC-PROV-30] 新浪日K（quotes.sina.cn，仅 A 股指数）：行 {day,open,high,low,close,volume}，量为股；港股 / 外盘不声明", { timeout: 10000 }, async () => {
  const rows = [
    { day: "2026-11-23", open: "3503.523", high: "3544.601", low: "3476.650", close: "3538.948", volume: "51219271400" },
    { day: "2026-11-24", open: "3567.841", high: "3585.223", low: "3539.007", close: "3548.369", volume: "49352629600" },
  ];
  const net = fakeNet((url) => {
    assert.ok(url.indexOf("https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=10") >= 0, url);
    return jsonRes(rows);
  });
  const r = await sina.execute({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: { limit: 10 } }, call(net));
  assert.equal(net.state.requests[0].opts.headers.Referer, "https://finance.sina.com.cn");
  assert.equal(r.bars.length, 2);
  assert.deepEqual([r.bars[0].open, r.bars[0].high, r.bars[0].low, r.bars[0].close, r.bars[0].volume], [3503.523, 3544.601, 3476.65, 3538.948, 51219271400]);
  assert.equal(r.bars[0].timestamp, Date.UTC(2026, 10, 23));
  assert.equal(r.bars[0].adjustment, "none");
  const noNet = fakeNet(() => { throw new Error("must not fetch"); });
  await assert.rejects(() => sina.execute({ capability: "chart.ohlc", instrumentId: "index:HKEX:HSI", params: {} }, call(noNet)), (e) => e.code === "unsupported");
  assert.equal(sina.declares("chart.ohlc", "index:CSI:000905"), true);
  assert.equal(sina.declares("chart.ohlc", "index:US:DJI"), false);
});

test("[MC-PROV-31] 日 K 按 limit 截尾：上游多给只留末尾 limit 根（两家）；腾讯只认 day 键；新浪返回的不是数组 → invalid_data", { timeout: 10000 }, async () => {
  const days = (n) => Array.from({ length: n }, (_, i) => String(25 + i));   // 2026-11-25 …（都在 16 天窗口内）
  const tq = (n) => ({ code: 0, data: { sh000001: { day: days(n).map((d) => ["2026-11-" + d, "100", "101", "102", "99", "10"]) } } });
  const net3 = fakeNet((url) => { assert.ok(url.indexOf("param=sh000001%2Cday%2C%2C%2C3%2C") >= 0, url); return jsonRes(tq(5)); });
  const t3 = await tencent.execute({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: { limit: 3 } }, call(net3));
  assert.deepEqual(t3.bars.map((b) => new Date(b.timestamp).toISOString().slice(8, 10)), ["27", "28", "29"], "5 根只要 3 根：留末尾 3 根");
  const sq = (n) => days(n).map((d) => ({ day: "2026-11-" + d, open: "100", high: "102", low: "99", close: "101", volume: "10" }));
  const net2 = fakeNet((url) => { assert.ok(url.indexOf("datalen=2") >= 0, url); return jsonRes(sq(5)); });
  const s2 = await sina.execute({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: { limit: 2 } }, call(net2));
  assert.deepEqual(s2.bars.map((b) => new Date(b.timestamp).toISOString().slice(8, 10)), ["28", "29"]);
  // 腾讯只认实测过的 day 键：只有 qfqday（复权）的响应不认 → unavailable，不当无复权数据给出去
  const qfq = fakeNet(() => jsonRes({ code: 0, data: { sh000001: { qfqday: [["2026-12-04", "1", "1", "2", "0.5", "1"]] } } }));
  await assert.rejects(() => tencent.execute({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: {} }, call(qfq)),
    (e) => e.code === "unavailable" && e.detail === "empty-series");
  // 新浪返回的 JSON 不是数组（比如错误对象）→ invalid_data，不让它在遍历时抛出类型错误
  const bad = fakeNet(() => jsonRes({ error: "something" }));
  await assert.rejects(() => sina.execute({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: {} }, call(bad)),
    (e) => e.code === "invalid_data");
});

test("[MC-PROV-32] 腾讯 wh 行不足 22 字段就不认：代码位和现价都在也不解析（布局不是实测的那一种）", { timeout: 10000 }, async () => {
  const f = new Array(22).fill("");
  f[1] = "EURUSD"; f[2] = "EURUSD"; f[3] = "1.0830"; f[5] = "20261204150000"; f[6] = "1.0816"; f[7] = "1.0812";
  const short = fakeNet(() => textRes('v_whEURUSD="' + f.slice(0, 10).join("~") + '";'));
  await assert.rejects(() => tencent.execute({ capability: "quote.latest", instrumentId: "fx:EUR:USD", params: {} }, call(short)), (e) => e.code === "parse");
  // 对照：补齐 22 字段的同一行照常解析（不是把外汇行都拒了）
  const ok = fakeNet(() => textRes('v_whEURUSD="' + f.join("~") + '";'));
  const r = await tencent.execute({ capability: "quote.latest", instrumentId: "fx:EUR:USD", params: {} }, call(ok));
  assert.equal(r.quotes[0].price, 1.083);
});

test("[MC-PROV-33] 腾讯 qt 行 [30] 的时间按家族解：hk 的斜杠时间是港铁时间（同为 UTC+8）照常解析并参与时间守卫；us 的是美东时间，不当北京时间解 → null", { timeout: 10000 }, async () => {
  const row = (name, code, ts) => "200~" + name + "~" + code + "~3469.140~3517.810~3513.130~0~" + new Array(24).fill("").join("~") + ts;
  const hkNet = fakeNet(() => textRes('v_hkHSTECH="' + row("HSTECH", "HSTECH", "2026/12/04 15:59:59") + '";'));
  const hk = await tencent.execute({ capability: "quote.latest", instrumentId: "index:HKEX:HSTECH", params: {} }, call(hkNet));
  assert.equal(hk.quotes[0].price, 3469.14);
  assert.equal(hk.quotes[0].providerTimestamp, Date.UTC(2026, 11, 4, 7, 59, 59), "港股时间 = 北京时间（2026-12-05 实测 \"2026/12/04 16:08:34\"）");
  // 同一族、超过 16 个自然日的旧时间（ADR D30 起 14 天内的旧报价时间不再丢弃，见 MC-PROV-37）：照常被时间守卫拒绝（证明时间真的参与了校验）
  const oldNet = fakeNet(() => textRes('v_hkHSTECH="' + row("HSTECH", "HSTECH", "2026/11/17 15:59:59") + '";'));
  await assert.rejects(() => tencent.execute({ capability: "quote.latest", instrumentId: "index:HKEX:HSTECH", params: {} }, call(oldNet)),
    (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // [30] 带尾随空白：先去空白再认，照常解析；带尾随垃圾：整串不认（正则钉到末尾），数据时间保持未知
  const at = (ts) => tencent.execute({ capability: "quote.latest", instrumentId: "index:HKEX:HSTECH", params: {} },
    call(fakeNet(() => textRes('v_hkHSTECH="' + row("HSTECH", "HSTECH", ts) + '";'))));
  assert.equal((await at("2026/12/04 15:59:59 ")).quotes[0].providerTimestamp, Date.UTC(2026, 11, 4, 7, 59, 59), "尾随空白不碍事");
  assert.equal((await at("2026/12/04 15:59:59x")).quotes[0].providerTimestamp, null, "尾随垃圾：不当成有效时间");
  // 美股行的时间是美东时间：解成北京时间会差 13 小时 → 保持未知，也不参与时间守卫
  const usNet = fakeNet(() => textRes('v_usDJI="' + row("Dow", ".DJI", "2026-12-04 13:46:39") + '";'));
  const us = await tencent.execute({ capability: "quote.latest", instrumentId: "index:US:DJI", params: {} }, call(usNet));
  assert.equal(us.quotes[0].price, 3469.14);
  assert.equal(us.quotes[0].providerTimestamp, null);
});

test("[MC-PROV-34] 日 K 序列守卫与坏行：末根超过 16 个自然日 → stale-time（两家同款）；假日期（2026-02-30）丢弃；负成交量不当真", { timeout: 10000 }, async () => {
  const SSE = "index:SSE:000001";
  await assert.rejects(() => tencent.execute({ capability: "chart.ohlc", instrumentId: SSE, params: {} },
    call(fakeNet(() => jsonRes({ code: 0, data: { sh000001: { day: [["2026-11-10", "1", "1.5", "2", "0.5", "1"]] } } })))),
    (e) => e.code === "invalid_data" && e.detail === "stale-time");
  await assert.rejects(() => sina.execute({ capability: "chart.ohlc", instrumentId: SSE, params: {} },
    call(fakeNet(() => jsonRes([{ day: "2026-11-10", open: "1", high: "2", low: "0.5", close: "1.5", volume: "1" }])))),
    (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 对照：末根在 16 天内（隔了长假的上一个交易日）照常返回
  const fresh = await sina.execute({ capability: "chart.ohlc", instrumentId: SSE, params: {} },
    call(fakeNet(() => jsonRes([{ day: "2026-11-30", open: "1", high: "2", low: "0.5", close: "1.5", volume: "1" }]))));
  assert.equal(fresh.bars.length, 1);
  // 假日期：2026-02-30 不存在，不能被 Date.UTC 悄悄滚成 3 月 2 日
  const rows = [
    { day: "2026-02-30", open: "1", high: "2", low: "0.5", close: "1.5", volume: "1" },
    { day: "2026-12-03", open: "1", high: "2", low: "0.5", close: "1.5", volume: "-5" },
    { day: "2026-12-04", open: "1", high: "2", low: "0.5", close: "1.5", volume: "7" },
  ];
  const r = await sina.execute({ capability: "chart.ohlc", instrumentId: SSE, params: {} }, call(fakeNet(() => jsonRes(rows))));
  assert.deepEqual(r.bars.map((b) => b.timestamp), [Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 4)]);
  assert.equal(r.bars[0].volume, null, "负成交量不是真数据：置未知");
  assert.equal(r.bars[1].volume, 7);
});

test("[MC-PROV-35] 适配器工厂传入自定义目录时，清单声明的品种与解析表同源（不偷用全局目录）；目录外的品种解析表里没有", { timeout: 10000 }, () => {
  const only = m.MKT_INSTRUMENTS.filter((i) => i.id === "commodity:spot:XAUUSD" || i.id === "index:SSE:000001");
  const ids = (provider, cap) => provider.manifest.capabilities.find((c) => c.capability === cap).instrumentIds;
  const s = m.mktSinaCreate(only);
  assert.deepEqual(ids(s, "quote.latest"), ["commodity:spot:XAUUSD", "index:SSE:000001"]);
  assert.deepEqual(ids(s, "chart.intraday"), ["commodity:spot:XAUUSD"], "新浪分时只给 hf_ 族");
  assert.deepEqual(ids(s, "chart.ohlc"), ["index:SSE:000001"], "新浪日 K 只给 A 股指数");
  assert.equal(s.symbolFor("commodity:spot:XAGUSD"), null);
  assert.deepEqual(ids(m.mktTencentCreate(only), "quote.latest"), ["commodity:spot:XAUUSD", "index:SSE:000001"]);
});

test("[MC-PROV-36] 生产登记表如实记录（V4 20 条）：3 个 V3 抓取源 APPROVED 带「维护者决定、没有供应方书面许可」证据；V4 新增源按「免 key 实测 / 凭据门控 / BLOCKED」分级；金十 2026-12-12 解禁为 APPROVED（需凭据、真实 Token 冒烟）；LeekFund 线 2026-12-16 增 tiantian / eastmoney-data / sina-boards（条款已审、冒烟后转正、默认关）；加固轮 +eastmoney-emdatah5；在册适配器自述与登记表同步", { timeout: 10000 }, () => {
  const byId = Object.fromEntries(m.MARKET_PROVIDER_ADMISSION.map((r) => [r.id, r]));
  // 2026-12-12 变更：金十解禁回 APPROVED + needsCredential；2026-12-16 LeekFund 线增 tiantian / eastmoney-data
  assert.deepEqual(Object.keys(byId).sort(),
    ["bls", "builtin-calendar", "coinbase", "coingecko", "eastmoney", "eastmoney-data", "eastmoney-emdatah5", "fednews", "finnhub", "frankfurter", "fred", "hithink", "jin10", "sina", "sina-boards", "tencent", "tiantian", "tickflow", "twelvedata", "ustreasury"]);
  // 全表公共形状：准入状态只允许 APPROVED | BLOCKED，且都带登记日期与证据
  for (const r of m.MARKET_PROVIDER_ADMISSION) {
    assert.ok(r.admission === "APPROVED" || r.admission === "BLOCKED", r.id + "：状态二值");
    assert.match(String(r.updatedAt), /^\d{4}-\d{2}-\d{2}$/, r.id + "：登记带日期");
    assert.ok(Array.isArray(r.evidence) && Array.isArray(r.conditions) && Array.isArray(r.maintainerNeeds), r.id + "：三件套齐");
  }
  // V3 抓取源（sina / tencent / eastmoney）：APPROVED 带批准日期与「维护者决定」证据，照实写没有供应方许可
  for (const id of ["sina", "tencent", "eastmoney"]) {
    const r = byId[id];
    assert.equal(r.admission, "APPROVED", id);
    assert.match(String(r.approvedAt), /^\d{4}-\d{2}-\d{2}$/, id + "：批准带日期");
    // 日期是事实性记录，测试验证不了对错；只钉住弱约束：更新日期不早于批准日期（审查建议，防手滑）
    assert.ok(String(r.updatedAt) >= String(r.approvedAt), id + "：更新日期不早于批准日期");
    const decision = r.evidence.filter((e) => e && e.kind === "maintainer-decision");
    assert.equal(decision.length, 1, id + "：恰有一条「维护者决定」的证据");
    assert.equal(decision[0].date, r.approvedAt, id + "：证据日期与批准日期一致");
    // 照实写：这是维护者决定，不是供应方许可
    const note = String(decision[0].note);
    assert.ok(note.includes("维护者决定") && note.includes("没有供应方书面许可"), id + "：" + note);
    assert.ok(!/已(获)?(授权|许可)/.test(note), id + "：不得写成供应方已授权");
    // 条款缺失的记录原样保留；供应方许可仍列为待补
    assert.ok(r.evidence.some((e) => e && e.kind === "terms-missing"), id + "：条款缺失的证据保留");
    assert.ok(r.maintainerNeeds.some((x) => String(x).includes("准入后仍待补")), id + "：供应方许可仍列为待补");
  }
  // V4 分级：免 key 实测源 APPROVED 默认开；官方规范已核但无线上实测的凭据源 APPROVED+needsCredential；
  // 接口无法核实的源 BLOCKED
  const approvedNoCred = ["coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar"];
  for (const id of approvedNoCred) {
    assert.equal(byId[id].admission, "APPROVED", id);
    assert.equal(byId[id].needsCredential, undefined, id + "：免 key 源不带凭据门槛");
  }
  for (const id of ["tickflow", "finnhub"]) {
    assert.equal(byId[id].admission, "APPROVED", id + "：官方规范已核 → APPROVED");
    assert.equal(byId[id].needsCredential, true, id + " needsCredential：用户自备 key，无 key 不登记");
  }
  // 金十（2026-12-12 解禁）：APPROVED 且 needsCredential，批准日期钉为解禁日；真实 Token 冒烟已做
  //（区别于 tickflow / finnhub 的 smoke-missing 候选模式），条款未归档与额度未查证照实入档
  assert.equal(byId.jin10.admission, "APPROVED", "jin10：解禁准入");
  assert.equal(byId.jin10.needsCredential, true, "jin10 needsCredential：用户自备 Token，无 Token 不登记");
  assert.equal(byId.jin10.approvedAt, "2026-12-12", "jin10：批准日期＝解禁日");
  const jKinds = byId.jin10.evidence.map((e) => e && e.kind);
  assert.ok(jKinds.includes("smoke") && !jKinds.includes("smoke-missing"), "jin10：真实 Token 冒烟在档，不是 smoke-missing 的候选模式");
  assert.ok(jKinds.includes("terms-missing"), "jin10：服务条款未归档照实入档");
  assert.ok(jKinds.includes("quota-unknown"), "jin10：真实日额度未查证照实入档");
  const jDecision = byId.jin10.evidence.filter((e) => e && e.kind === "decision");
  assert.ok(jDecision.length === 1 && String(jDecision[0].note).includes("没有供应方书面许可") && String(jDecision[0].note).includes("默认关闭"),
    "jin10：准入依据写明维护者决定、无供应方书面许可、默认关闭");
  // 同花顺（2026-12-12 接入）：与 tickflow / finnhub 同档——官方契约 + 无 Key 探测（端点可达、鉴权门控）+ 带 Key 数据路径未实测；
  // 条款未归档 / 额度未查证照实入档；准入依据写明无书面许可、默认关闭，并挂「待维护者复核」
  assert.equal(byId.hithink.admission, "APPROVED", "hithink：接入准入");
  assert.equal(byId.hithink.needsCredential, true, "hithink needsCredential：用户自备 API Key，无 Key 不登记");
  assert.equal(byId.hithink.approvedAt, "2026-12-12", "hithink：批准日期＝接入日");
  const hKinds = byId.hithink.evidence.map((e) => e && e.kind);
  assert.ok(hKinds.includes("spec") && hKinds.includes("smoke") && hKinds.includes("smoke-missing"), "hithink：官方契约 + 无 Key 探测在档，带 Key 的数据路径仍是 smoke-missing");
  assert.ok(hKinds.includes("terms-missing") && hKinds.includes("quota-unknown"), "hithink：条款未归档、额度未查证照实入档");
  const hDecision = byId.hithink.evidence.filter((e) => e && e.kind === "decision");
  assert.ok(hDecision.length === 1 && String(hDecision[0].note).includes("没有供应方书面许可") && String(hDecision[0].note).includes("默认关闭"),
    "hithink：准入依据写明维护者决定、无供应方书面许可、默认关闭");
  assert.ok(byId.hithink.maintainerNeeds.some((x) => String(x).startsWith("复核本条准入决定")), "hithink：准入决定待维护者复核");
  // 快照口径：18 准入 / 2 未准入（LeekFund 线 2026-12-16：tiantian / eastmoney-data 条款已审、冒烟后转正；加固轮 +eastmoney-emdatah5）
  assert.equal(m.MARKET_PROVIDER_ADMISSION.filter((r) => r.admission === "APPROVED").length, 18, "18 条 APPROVED");
  assert.equal(m.MARKET_PROVIDER_ADMISSION.filter((r) => r.admission === "BLOCKED").length, 2, "2 条 BLOCKED");
  assert.ok(byId["sina-boards"] && byId["sina-boards"].admission === "APPROVED", "sina-boards：P2 探测波准入");
  assert.ok(byId["sina-boards"].evidence.some((x) => String(x.note || x.ref || "").includes("robots")), "sina-boards：host 无 robots 证据位");
  for (const id of ["tiantian", "eastmoney-data"]) {
    assert.equal(byId[id].admission, "APPROVED", id + "：条款已审登记 APPROVED");
    assert.ok(byId[id].evidence.some((x) => x.kind === "smoke"), id + "：受控冒烟已执行且样本归档（2026-12-16 SP-1~6）");
    assert.ok(byId[id].evidence.some((x) => x.kind === "decision" && String(x.note).includes("没有供应方书面许可")), id + "：维护者决定措辞");
  }
  assert.ok(byId.tiantian.evidence.some((x) => String(x.note || x.ref || "").includes("fundgz")), "tiantian：fundgz 不接的边界写进证据");
  assert.ok(byId["eastmoney-data"].evidence.some((x) => String(x.note || x.ref || "").includes("push2")), "eastmoney-data：push2 robots 禁抓边界写进证据");
  for (const id of ["bls", "twelvedata"]) {
    assert.equal(byId[id].admission, "BLOCKED", id + "：V4 判 BLOCKED");
    assert.equal(byId[id].approvedAt, null, id + "：BLOCKED 无批准日期");
  }
  // 准入状态写在三处，这是第二处：适配器 manifest 的 admission 自述（挂载层镜像由 MC-PROD-05 锁定）。
  // 2026-12-12 变更：金十解禁回登记表（工厂也重新登记），适配器自述改回 APPROVED 与登记表同步；四个在册抓取源全钉。
  for (const [create, id] of [[m.mktSinaCreate, "sina"], [m.mktTencentCreate, "tencent"], [m.mktEastmoneyCreate, "eastmoney"], [m.mktJin10SourceCreate, "jin10"], [m.mktHithinkCreate, "hithink"]]) {
    assert.equal(create(m.MKT_INSTRUMENTS).manifest.admission, byId[id].admission, id + "：manifest 自述与登记表一致");
  }
});

test("[MC-PROV-37] 报价单点守卫对齐 16 自然日（ADR D30）：长假尾段 9 个自然日前的最近收盘报价照常返回（freshness=delayed + old-provider-time，不冒充 live）；17 个自然日前仍 stale-time 整行丢弃", { timeout: 10000 }, async () => {
  const row = (date) => textRes('var hq_str_hf_XAU="673.20,672.00,673.20,100.00,677.60,672.10,15:30:00,660.00,661.20,0,0,0,' + date + ',x";');
  // 夹具时钟 call()=2026-12-04 08:00Z：2026-11-25 07:30Z 距今 9 个自然日（旧 7 日口径整行丢弃，新 16 日口径保留）
  const keep = await sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} },
    call(fakeNet(() => row("2026-11-25"))));
  assert.equal(keep.quotes.length, 1, "9 个自然日前的报价不再整行丢弃");
  assert.equal(keep.quotes[0].price, 673.2);
  assert.equal(keep.quotes[0].providerTimestamp, Date.UTC(2026, 10, 25, 7, 30));
  // 17 个自然日前：仍离群 → stale-time
  await assert.rejects(() => sina.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} },
    call(fakeNet(() => row("2026-11-17")))), (e) => e.code === "invalid_data" && e.detail === "stale-time");
  // 服务层：freshness 按 providerTimestamp 判 delayed（9 天前的数据时间不许冒充 live）
  const admission = [{ id: "sina", admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }];
  const svc = m.mktCreateService({
    now: () => Date.UTC(2026, 11, 4, 8, 0, 0), jitter: () => 0, admission,
    config: { providers: { sina: { enabled: true } } },
    transport: fakeNet(() => row("2026-11-25")),
  });
  try {
    svc.enable();
    const r = await svc.query({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {}, requestId: "d30-9d" });
    assert.equal(r.error, null);
    assert.equal(r.data.price, 673.2);
    assert.equal(r.quality.freshness, "delayed", "9 天前的数据时间是延迟，不是实时");
    assert.ok(r.quality.warnings.includes("old-provider-time"), "old-provider-time 警告在");
  } finally {
    svc.dispose();   // 断言失败也要收掉真实服务的定时器，不漏进同进程后面的用例
  }
});

test("[MC-PROV-39] 金十线上样本回放（2026-12-12 真实 Token 冒烟取回的形状，Token 不入库）：SSE＋会话头、8 个工具的真实清单、报价/分钟K/快讯翻页/日历/错误码逐项解析；内置目录的金十映射让适配器对 27 个品种声明报价", { timeout: 10000 }, async () => {
  // 线上实测：响应一律 text/event-stream，data: 行内是 JSON-RPC；initialize 回 serverInfo jin10-mcp 1.0.0
  const sse = (id, result) => Buffer.from("event: message\ndata: " + JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n\n", "utf8");
  const text = (payload) => sse(0, { content: [{ type: "text", text: JSON.stringify(payload) }], isError: false });
  const TOOLS = ["get_kline", "get_news", "get_quote", "list_calendar", "list_flash", "list_news", "search_flash", "search_news"].map((name) => ({ name }));
  // 以下 data 均为线上原样（字段名与类型不变，快讯正文截短）
  const QUOTE = { status: 200, message: "", data: { close: "3693.80", code: "XAUUSD", high: "3740.13", low: "3641.50", name: "现货黄金", open: "3684.03", time: "2026-12-11T23:59:07+08:00", ups_percent: "0.29", ups_price: "10.76", volume: 308615 } };
  const BAD = { data: null, message: '不支持该品种 "NOT_A_CODE"，请通过 quote://codes 资源查询支持的品种列表', status: 400 };
  const KLINE = { data: { code: "XAUUSD", name: "现货黄金", klines: [
    { close: "3693.64", high: "3694.74", low: "3693.29", open: "3694.49", time: 1797004740, volume: 116 },
    { close: "3694.43", high: "3696.57", low: "3693.82", open: "3695.49", time: 1797004680, volume: 363 },
    { close: "3695.49", high: "3698.41", low: "3695.49", open: "3697.56", time: 1797004620, volume: 368 },
    { close: "3697.72", high: "3698.96", low: "3696.83", open: "3698.69", time: 1797004560, volume: 368 },
    { close: "3698.76", high: "3700.48", low: "3697.98", open: "3698.98", time: 1797004500, volume: 371 },
  ] }, message: "", status: 200 };
  const FLASH1 = { data: { has_more: true, items: [
    { content: "俄罗斯外长与挪威外交大臣讨论双边关系。", time: "2026-12-11T23:47:03+08:00", url: "https://flash.jin10.com/detail/20261211234703890800" },
    { content: "美国众议院民主党领袖杰弗里斯发表讲话。", time: "2026-12-11T23:25:07+08:00", url: "https://flash.jin10.com/detail/20261211232507275800" },
  ], next_cursor: "1797002707075" }, message: "", status: 200 };
  const FLASH2 = { data: { has_more: true, items: [
    { content: "下一条快讯。", time: "2026-12-11T23:24:54+08:00", url: "https://flash.jin10.com/detail/20261211232454000000" },
  ], next_cursor: "1797002694000" }, message: "", status: 200 };
  const SEARCH = { data: { items: [
    { content: "港股黄金股走强。", time: "2026-12-11T20:16:29+08:00", url: "https://flash.jin10.com/detail/20261211201629503800" },
    { content: "港股黄金股午盘走势。", time: "2026-12-07T09:34:46+08:00", url: "https://flash.jin10.com/detail/20261207093446397800" },
  ] }, message: "", status: 200 };
  const CAL = { data: [
    { actual: "11685", affect_txt: "利空", consensus: null, previous: "11791", pub_time: "2026-12-07 07:50", revised: null, star: 2, title: "日本11月外汇储备(亿美元)" },
    { actual: null, affect_txt: "", consensus: "3.2", previous: "3.1", pub_time: "2026-12-14 21:30", revised: null, star: 3, title: "某国11月CPI年率(%)" },
  ], message: "", status: 200 };
  const seen = [];
  const net = fakeNet((url, opts) => {
    const body = JSON.parse(opts.body);
    seen.push(body.method + (body.params && body.params.name ? ":" + body.params.name : ""));
    if (body.method === "initialize") return { statusCode: 200, headers: { "mcp-session-id": "sess-real" }, bytes: sse(body.id, { capabilities: { logging: {}, resources: {}, tools: {} }, protocolVersion: "2025-03-26", serverInfo: { name: "jin10-mcp", title: "金十数据智能开放平台", version: "1.0.0" } }) };
    if (body.method === "notifications/initialized") return { statusCode: 202, headers: {}, bytes: Buffer.from("") };
    if (body.method === "tools/list") return { statusCode: 200, headers: {}, bytes: sse(body.id, { ttlMs: 0, cacheScope: "public", tools: TOOLS }) };
    assert.equal(opts.headers["Mcp-Session-Id"], "sess-real", "tools/call 回带会话头");
    const name = body.params.name;
    if (name === "get_quote") return { statusCode: 200, headers: {}, bytes: text(body.params.arguments.code === "XAUUSD" ? QUOTE : BAD) };
    if (name === "get_kline") return { statusCode: 200, headers: {}, bytes: text(KLINE) };
    if (name === "list_flash") return { statusCode: 200, headers: {}, bytes: text(body.params.arguments.cursor ? FLASH2 : FLASH1) };
    if (name === "search_flash") return { statusCode: 200, headers: {}, bytes: text(SEARCH) };
    if (name === "list_calendar") return { statusCode: 200, headers: {}, bytes: text(CAL) };
    throw new Error("unexpected tool " + name);
  });
  const NOW = Date.parse("2026-12-11T23:59:30+08:00");
  const src = m.mktJin10SourceCreate(m.MKT_INSTRUMENTS);   // 生产目录：27 个品种带 providerSymbols.jin10
  const c = call(net, { credential: "tok-sample", profile: "jin10", now: NOW });
  const declared = src.manifest.capabilities.find((x) => x.capability === "quote.latest").instrumentIds;
  assert.equal(declared.length, 27, "内置目录的金十映射恰好 27 项（贵金属 5、外汇 8、指数 14）");
  assert.equal(src.symbolFor("commodity:spot:XAUUSD"), "XAUUSD");
  assert.equal(src.symbolFor("fx:USD:CNH"), null, "USDCNH 在岸离岸不明：故意不映射");
  // 报价：字符串数值 → 数值；昨收上游没有 → null；时间是带 +08:00 的 ISO
  const q = (await src.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD", params: {} }, c)).quotes[0];
  assert.deepEqual([q.price, q.open, q.high, q.low, q.change, q.changePercent, q.volume, q.previousClose], [3693.8, 3684.03, 3740.13, 3641.5, 10.76, 0.29, 308615, null]);
  assert.equal(q.providerTimestamp, Date.parse("2026-12-11T23:59:07+08:00"));
  // 分钟 K：最新在前 → 升序；秒级 time → ms
  const k = await src.execute({ capability: "chart.intraday", instrumentId: "commodity:spot:XAUUSD", params: { points: 5 } }, c);
  assert.deepEqual(k.points.map((p) => p.timestamp), KLINE.data.klines.map((r) => r.time).reverse().map((s) => s * 1000));
  assert.deepEqual(k.points.map((p) => p.price), ["3698.76", "3697.72", "3695.49", "3694.43", "3693.64"].map(Number));
  assert.deepEqual([k.points[4].price, k.points[4].volume], [3693.64, 116]);
  // 快讯：游标翻页原样透传
  const f1 = await src.execute({ capability: "news.feed", params: { limit: 2 } }, c);
  assert.deepEqual([f1.hasMore, f1.cursor, f1.items.length], [true, "1797002707075", 2]);
  assert.equal(f1.items[0].url, "https://flash.jin10.com/detail/20261211234703890800");
  const f2 = await src.execute({ capability: "news.feed", params: { cursor: f1.cursor } }, c);
  assert.deepEqual([f2.hasMore, f2.items.length, f2.cursor], [true, 1, "1797002694000"]);
  const s = await src.execute({ capability: "news.search", params: { keyword: "黄金" } }, c);
  assert.deepEqual([s.items.length, s.hasMore, s.items[1].publishedAt], [2, false, Date.parse("2026-12-07T09:34:46+08:00")]);
  // 日历：consensus → forecast；无 actual → scheduled；「利空」→ bearish、空串 → 不猜
  const cal = await src.execute({ capability: "calendar.economic", params: {} }, c);
  assert.deepEqual(cal.events.map((e) => [e.status, e.affect, e.importance, e.forecast, e.previous]), [["released", "bearish", 2, null, "11791"], ["scheduled", null, 3, "3.2", "3.1"]]);
  // 错误码：不支持的品种 → 上游 status 400 + 说明，归 invalid_data
  await assert.rejects(() => src.execute({ capability: "quote.latest", instrumentId: "commodity:spot:XAGUSD", params: {} }, c),
    (e) => e.code === "invalid_data" && /不支持该品种/.test(e.message));
  assert.equal(seen[0], "initialize");
  assert.equal(seen.filter((x) => x === "tools/list").length, 1, "工具清单只在首次调用前比对一次");
  assert.equal(JSON.stringify(net.state.requests.map((r) => r.body)).indexOf("tok-sample") < 0, true, "Token 只在请求头里，不进请求体");
});
