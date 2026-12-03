/* market-manager.test.cjs（M11–M17、M23）——路由、回退、熔断、预算、无凭据、TTL 与 Mock。
 * 全程注入 transport / lookupImpl 或开启 mock，零联网；加载的是构建产物 market-client.cjs。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { PassThrough } = require("stream");
const mc = require("../market-client.cjs");
const I = mc._internals;

const TOKEN14 = "sk-m14-token-abcdef0123456789";

/* ---------- 夹具 ---------- */

function sinaLine(fields) {
  return 'var hq="' + fields.join(",") + '";';
}
function hfFields(price, prev, open, high, low) {
  const f = [];
  f[0] = String(price); f[1] = String(prev); f[2] = String(price); f[3] = String(open);
  f[4] = String(high); f[5] = String(low); f[6] = "15:30:00"; f[7] = String(prev);
  f[8] = String(prev); f[12] = "2026-12-04"; f[13] = "XAU";
  return f;
}
function fxFields(price, prev) {
  const f = [];
  f[0] = "15:30:00"; f[5] = String(prev); f[6] = String(price); f[7] = String(price);
  f[8] = String(price); f[9] = "FX"; f[10] = "999"; f[11] = "0.9"; f[17] = "2026-12-04";
  return f;
}
function rtFields(price, prev) {
  const f = [];
  f[0] = "rt"; f[1] = "HSI"; f[2] = String(prev); f[3] = String(prev); f[4] = String(price);
  f[5] = String(price); f[6] = String(price); f[7] = ""; f[8] = ""; f[17] = "2026/12/04"; f[18] = "16:08:03";
  return f;
}
function qtFields(name, price, prev) {
  const f = [];
  f[1] = name; f[3] = String(price); f[4] = String(prev); f[5] = String(prev); f[6] = "1000";
  f[30] = "15:30:00"; f[31] = ""; f[32] = ""; f[33] = String(price); f[34] = String(prev);
  return f;
}
const SINA_FIXTURES = {
  "hf_XAU": sinaLine(hfFields("2650.35", "2641.00", "2648.00", "2655.80", "2645.20")),
  "hf_XAG": sinaLine(hfFields("30.15", "30.00", "30.05", "30.30", "29.95")),
  "hf_CL": sinaLine(hfFields("70.25", "69.80", "70.00", "70.60", "69.90")),
  "fx_susdjpy": sinaLine(fxFields("160.68", "160.50")),
  "fx_susdcnh": sinaLine(fxFields("7.1352", "7.1234")),
  "rt_hkHSI": sinaLine(rtFields("26550.30", "26400.55")),
};
function qtBodyFor(code) {
  const map = { sh000001: "SH-IDX", sz399001: "SZ-IDX", hkHSI: "HSI-IDX", usDJI: "DJI-IDX", usINX: "SPX-IDX", usNDX: "NDX-IDX" };
  const price = { sh000001: [3450.12, 3440.55], sz399001: [11000.5, 10950], hkHSI: [19800.1, 19750], usDJI: [44000.5, 43900], usINX: [6000.2, 5980], usNDX: [21000.4, 20900] }[code];
  return 'v_' + code + '="' + qtFields(map[code] || code, price[0], price[1]).join("~") + '";';
}
const SINA_MINLINE = 'var _XAU=({"count":-1,"minLine_1d":[' +
  '["09:30",2650.1,0,0,2649.8,"2026-12-04 09:30:00"],' +
  '["09:31",2650.9,0,0,2649.9,"2026-12-04 09:31:00"]]});';
function minuteRows(startHHMM, count, basePrice) {
  const rows = [];
  let h = Math.floor(startHHMM / 100);
  let m = startHHMM % 100;
  for (let i = 0; i < count; i++) {
    const hh = String(h + Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    rows.push(hh + mm + " " + (basePrice + i * 0.1).toFixed(2) + " " + (100 + i));
    m++;
  }
  return rows;
}
function tencentMinuteBody(tencentCode, rows, date, qt30) {
  const qtArr = new Array(40).fill("0");
  qtArr[1] = "NAME"; qtArr[30] = qt30 || "";
  return JSON.stringify({ code: 0, data: { [tencentCode]: { data: { date: date || "", data: rows }, qt: { [tencentCode]: qtArr } } } });
}
const EAST_GOOD = JSON.stringify({
  code: "1", message: "ok",
  data: {
    fastNewsList: [
      { showTime: "2026-12-04 09:30:00", summary: "【重磅】利好落地" },
      { showTime: "2026-12-04 09:29:00", summary: "普通消息" },
    ],
    sortEnd: "2026-12-04 09:29:00,77",
  },
});
/* 免费源桩：sina/tencent/eastmoney 全覆盖；sinaFail 期间新浪全部 500 */
function freeHandler(sinaFail) {
  return (url) => {
    if (url.indexOf("hq.sinajs.cn/list=") >= 0) {
      if (sinaFail) return { statusCode: 500, body: "no" };
      const m = url.match(/list=([a-zA-Z0-9_]+)$/);
      return { body: SINA_FIXTURES[m[1]] };
    }
    if (url.indexOf("stock2.finance.sina.com.cn") >= 0) return { body: SINA_MINLINE };
    if (url.indexOf("qt.gtimg.cn/q=") >= 0) {
      const m = url.match(/q=([a-z]{2}[0-9A-Za-z]+)/);
      return { body: qtBodyFor(m[1]) };
    }
    if (url.indexOf("web.ifzq.gtimg.cn/appstock/app/minute/query?code=") >= 0) {
      const m = url.match(/code=([a-zA-Z]+)/);
      if (m[1] === "hkHSI") return { body: tencentMinuteBody("hkHSI", minuteRows(930, 70, 19800), "20261204") };
      if (m[1] === "sh000001") return { body: tencentMinuteBody("sh000001", ["0930 3450.10 500"], "20261204") };
      return { body: tencentMinuteBody(m[1], ["2210 100.5 9"], "", "2026/12/03 22:10:00") };
    }
    if (url.indexOf("np-listapi.eastmoney.com") >= 0) return { body: EAST_GOOD };
    return null;
  };
}

/* transport 桩 */
function stubTransport(handlers) {
  const calls = [];
  async function transport(url, opts) {
    calls.push(url);
    const h = handlers(url, opts || {}, calls.length);
    if (!h) throw new Error("stub: unexpected url " + url);
    const stream = new PassThrough();
    Promise.resolve().then(() => { if (h.body != null) stream.end(h.body); });
    return { statusCode: h.statusCode || 200, headers: h.headers || {}, stream, abort: () => stream.destroy() };
  }
  transport.calls = calls;
  return transport;
}

/* 金十 MCP 桩：initialize → initialized(202) → tools/call；form "json" | "sse" */
function makeMcp(toolImpl, form) {
  const state = { sessions: [], toolCalls: [] };
  state.handler = (url, opts) => {
    if (url.indexOf("mcp.jin10.com") < 0) return null;
    let body;
    try { body = JSON.parse(opts.body); } catch (e) { return { statusCode: 400, body: "bad" }; }
    const wrap = (rpc) => (form === "sse" ? "event: message\ndata: " + JSON.stringify(rpc) + "\n\n" : JSON.stringify(rpc));
    if (body.method === "initialize") {
      const sid = "sess-" + (state.sessions.length + 1);
      state.sessions.push(sid);
      return {
        statusCode: 200,
        headers: { "mcp-session-id": sid },
        body: wrap({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "jin10", version: "1" } } }),
      };
    }
    if (body.method === "notifications/initialized") return { statusCode: 202, body: "" };
    if (body.method === "tools/call") {
      state.toolCalls.push({ name: body.params.name, session: opts.headers && opts.headers["Mcp-Session-Id"] });
      return {
        statusCode: 200,
        body: wrap({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: toolImpl(body.params.name, body.params.arguments || {}) }], isError: false } }),
      };
    }
    return { statusCode: 400, body: "unknown" };
  };
  return state;
}
function jin10OkText(name, data) {
  return JSON.stringify({ status: 200, message: "ok", data });
}
const QUOTA_TEXT = JSON.stringify({ status: 500, message: "MCP error -32000: 今日该工具调用次数已达上限，请明日再试" });
function jin10QuoteText(code) {
  return jin10OkText("get_quote", { code, name: code, open: "5", high: "5.1", low: "4.9", close: "5.05", ups_price: "0.05", ups_percent: "0.10", volume: "1000", time: "2026-12-04 15:30" });
}
function jin10KlineText(code, n) {
  const bars = [];
  const end = 1767000000;
  for (let i = 0; i < n; i++) bars.push({ time: end - i * 60, open: "5", high: "5.1", low: "4.9", close: "5.05", volume: "10" });
  return jin10OkText("get_kline", { code, name: code, klines: bars });
}
const CALENDAR_INNER = JSON.stringify({
  status: 200, message: "ok",
  data: [{ pub_time: "2026-12-04 20:30", title: "美国当周初请失业金人数", star: 4, actual: "21.2", consensus: "22.0", previous: "21.8", affect_txt: "利多" }],
});

async function codeOfAsync(fn) {
  try { await fn(); } catch (e) { return e && e.code; }
  return null;
}

/* ---------- M11 路由 ---------- */

test("M11: routing — quote prefers sina; HSI quote goes sina rt, HSI kline goes tencent", async () => {
  const stub = stubTransport(freeHandler(false));
  const mgr = I.createSourceManager({ transport: stub });
  const qHsi = await mgr.quote("HSI");
  assert.strictEqual(qHsi.source, "sina");
  assert.ok(stub.calls[0].indexOf("hq.sinajs.cn/list=rt_hkHSI") >= 0, "HSI 报价走新浪 rt_");
  const kHsi = await mgr.kline("HSI", 60);
  assert.strictEqual(kHsi.source, "tencent");
  assert.ok(stub.calls.some((u) => u.indexOf("web.ifzq.gtimg.cn") >= 0), "HSI 分时走腾讯");
  assert.ok(!stub.calls.some((u) => u.indexOf("stock2.finance.sina.com.cn") >= 0), "新浪无恒指分钟线，未被调用");
  const qIdx = await mgr.quote("000001");
  assert.strictEqual(qIdx.source, "tencent");   // 新浪不支持 A 股指数
  const qGold = await mgr.quote("XAUUSD");
  assert.strictEqual(qGold.source, "sina");     // 报价先新浪
  assert.strictEqual(qGold.result.change, 9.35);
});

/* ---------- M12 回退 ---------- */

test("M12: first source network error falls to next source and reports actual source", async () => {
  const stub = stubTransport(freeHandler(true));   // 新浪全 500
  const mgr = I.createSourceManager({ transport: stub });
  const r = await mgr.quote("HSI");
  assert.strictEqual(r.source, "tencent");
  assert.ok(stub.calls.some((u) => u.indexOf("hq.sinajs.cn") >= 0), "先试了新浪");
  assert.ok(stub.calls.some((u) => u.indexOf("qt.gtimg.cn") >= 0), "再落腾讯");
  assert.strictEqual(r.result.changePercent, 0.25);   // (19800.1-19750)/19750*100 → 0.25
});

/* ---------- M13 全部失败 + stale 缓存 ---------- */

test("M13: all sources failing throws last error; cached values kept and marked stale", async () => {
  let t = 1700000000000;
  let minuteFail = true;
  const stub = stubTransport((url) => {
    if (url.indexOf("web.ifzq.gtimg.cn") >= 0) {
      return minuteFail ? { statusCode: 500, body: "no" } : { body: tencentMinuteBody("hkHSI", minuteRows(930, 70, 19800), "20261204") };
    }
    return freeHandler(true)(url, {});   // 新浪恒 500
  });
  const client = mc.createMarketClient({ transport: stub, now: () => t });
  // 无缓存全失败 → 不抛，安全降级（bars 空且 error 非空；全景见 M13b）
  const kFail = await client.kline("HSI", 60);
  assert.strictEqual(kFail.bars.length, 0);
  assert.strictEqual(kFail.source, null);
  assert.ok(kFail.error && kFail.error.length > 0);
  // 首次成功入缓存
  minuteFail = false;
  const k1 = await client.kline("HSI", 60);
  assert.strictEqual(k1.stale, false);
  assert.ok(k1.bars.length >= 60);
  // 过期后全失败 → 回缓存并标 stale
  t += 31 * 1000;
  minuteFail = true;
  const k2 = await client.kline("HSI", 60);
  assert.strictEqual(k2.stale, true);
  assert.ok(k2.error && k2.error.length > 0);
  assert.strictEqual(k2.bars.length, k1.bars.length);
  // 报价整轮失败：ok 空、failed 带错误、缓存保留并标 stale
  let t2 = 1700000000000;
  let goldFail = false;
  const stub3 = stubTransport((url) => {
    if (goldFail && url.indexOf("list=hf_XAU") >= 0) return { statusCode: 500, body: "no" };
    return freeHandler(false)(url, {});
  });
  const client4 = mc.createMarketClient({ transport: stub3, now: () => t2 });
  const ok1 = await client4.refreshQuotes(["XAUUSD", "HSI"]);
  assert.strictEqual(ok1.ok.length, 2);
  t2 += 61 * 1000;
  goldFail = true;
  const ok2 = await client4.refreshQuotes(["XAUUSD", "HSI"]);
  assert.strictEqual(ok2.ok.length, 1);   // HSI 落腾讯成功
  assert.strictEqual(ok2.failed[0].code, "XAUUSD");
  const snap = client4.snapshot({ codes: ["XAUUSD", "HSI"] });
  assert.strictEqual(snap.stale, true);
  const gold = snap.quotes.find((q) => q.code === "XAUUSD");
  assert.strictEqual(gold.stale, true);
  assert.strictEqual(gold.price, 2650.35);   // 保留最近成功值
  assert.ok(snap.error && snap.error.length > 0);
});

/* ---------- M14 额度熔断（按能力） ---------- */

test("M14: jin10 quota trips per-capability circuit until next Beijing midnight; other caps live", async () => {
  let t = 1767000000000;
  const mcp = makeMcp((name) => {
    if (name === "get_quote") return QUOTA_TEXT;
    if (name === "get_kline") return jin10KlineText("COPPER", 60);
    if (name === "list_calendar") return CALENDAR_INNER;
    return QUOTA_TEXT;
  }, "sse");
  const stub = stubTransport((url, opts) => mcp.handler(url, opts) || freeHandler(false)(url, opts));
  const client = mc.createMarketClient({ apiKey: TOKEN14, transport: stub, now: () => t });
  const res = await client.refreshQuotes(["COPPER"]);   // COPPER 无免费源 → 直接打金十
  assert.strictEqual(res.ok.length, 0);
  assert.match(res.failed[0].error, /上限/);
  assert.strictEqual(res.failed[0].error.indexOf(TOKEN14), -1, "错误信息不含 Token");
  const info = client.sourcesInfo.find((s) => s.name === "jin10");
  assert.deepStrictEqual(info.disabledCaps, ["quote"]);
  assert.strictEqual(info.disabledUntil, I.mktNextBjMidnight(t));
  assert.strictEqual(mcp.toolCalls.filter((c) => c.name === "get_quote").length, 1);
  // 其余能力不受影响：kline 可用（会话头回带）
  const k = await client.kline("COPPER", 60);
  assert.strictEqual(k.source, "jin10");
  assert.strictEqual(k.bars.length, 60);
  assert.strictEqual(mcp.toolCalls.filter((c) => c.name === "get_kline").length, 1);
  assert.strictEqual(mcp.toolCalls[1].session, "sess-1", "tools/call 回带 Mcp-Session-Id");
  // 日历可用（SSE 形态解析）
  const cal = await client.calendar();
  assert.strictEqual(cal.degraded, false);
  assert.strictEqual(cal.events.length, 1);
  assert.strictEqual(cal.events[0].star, 4);
  assert.strictEqual(cal.events[0].impact, "利多");
  // 熔断期内 quote 不再打金十：直接 no_source，且额度提示保留
  t += 61 * 1000;
  const res2 = await client.refreshQuotes(["COPPER"]);
  assert.strictEqual(res2.ok.length, 0);
  assert.strictEqual(res2.failed[0].error.indexOf("没有可用的数据源"), 0);
  assert.strictEqual(mcp.toolCalls.filter((c) => c.name === "get_quote").length, 1, "熔断期不再发 get_quote");
  const snap = client.snapshot({ codes: ["COPPER"] });
  assert.ok(snap.quota);
  assert.deepStrictEqual(snap.quota.caps, ["quote"]);
  assert.match(snap.quota.message, /上限/);
  assert.ok(snap.quota.until >= I.mktNextBjMidnight(t));
});

/* ---------- M15 预算让位 ---------- */

test("M15: daily budget exceeded → budget error, silent yield, not counted as quota", async () => {
  const mcp = makeMcp((name, args) => (name === "get_quote" ? jin10QuoteText(args.code) : QUOTA_TEXT), "json");
  const spy = [];
  const stub = stubTransport((url, opts) => mcp.handler(url, opts) || freeHandler(false)(url, opts));
  const mgr = I.createSourceManager({ apiKey: "sk-budget", transport: stub, onQuota: (...a) => spy.push(a) });
  for (let i = 0; i < 50; i++) {
    const r = await mgr.quote("COPPER");
    assert.strictEqual(r.source, "jin10");
  }
  assert.strictEqual(mcp.toolCalls.length, 50);
  await assert.rejects(mgr.quote("COPPER"), (e) => e.code === "budget");
  assert.strictEqual(mcp.toolCalls.length, 50, "第 51 次不再发请求");
  assert.strictEqual(spy.length, 0, "预算让位不经 onQuota");
  assert.strictEqual(mgr.sourcesInfo().find((s) => s.name === "jin10").disabledCaps.length, 0, "预算不是熔断");
  // 客户端层：超预算的品种抛 budget；有免费源的品种静默回退成功、不计错误
  let t = 1767000000000;
  const mcp2 = makeMcp((name, args) => (name === "get_kline" ? jin10KlineText(args.code, 60) : QUOTA_TEXT), "json");
  const stub2 = stubTransport((url, opts) => mcp2.handler(url, opts) || freeHandler(false)(url, opts));
  const client = mc.createMarketClient({ apiKey: "sk-budget", transport: stub2, now: () => t });
  for (let i = 0; i < 30; i++) {
    const k = await client.kline("COPPER", 60);
    assert.strictEqual(k.source, "jin10");
    t += 31 * 1000;   // 绕过 30s TTL，真实计数
  }
  // 客户端级：缓存存在时超预算按规格回 stale 缓存，错误带预算语义且不算额度
  const staleK = await client.kline("COPPER", 60);
  assert.strictEqual(staleK.stale, true);
  assert.match(staleK.error, /预算/);
  const res = await client.refreshQuotes(["XAUUSD"]);
  assert.strictEqual(res.ok.length, 1);
  assert.strictEqual(client.snapshot().error, null);
  assert.strictEqual(client.snapshot().quota, null, "预算静默：不产生额度提示");
});

/* ---------- M16 无凭据 ---------- */

test("M16: no credentials — jin10 not registered; calendar degrades without request; flash falls to eastmoney", async () => {
  const stub = stubTransport(freeHandler(false));
  const client = mc.createMarketClient({ transport: stub });
  assert.strictEqual(client.sourcesInfo.some((s) => s.name === "jin10"), false);
  const cal = await client.calendar();
  assert.strictEqual(cal.degraded, true);
  assert.strictEqual(cal.reason, "no_credentials");
  assert.deepStrictEqual(cal.events, []);
  assert.strictEqual(stub.calls.length, 0, "降级不发请求");
  const fl = await client.flash();
  assert.strictEqual(fl.source, "eastmoney");
  assert.strictEqual(fl.items.length, 2);
  assert.strictEqual(fl.items[0].important, true);
  assert.strictEqual(stub.calls.length, 1);
  assert.ok(stub.calls[0].indexOf("np-listapi.eastmoney.com") >= 0);
  const sf = await client.flash({ keyword: "黄金" });
  assert.strictEqual(sf.degraded, true);
  assert.strictEqual(sf.reason, "no_credentials");
  assert.strictEqual(sf.items.length, 0);
  assert.strictEqual(stub.calls.length, 1, "搜索无凭据也不发请求");
});

/* ---------- M17 TTL 与并发合并 ---------- */

test("M17: TTL gates requests; concurrent same-key calls merge into one network call", async () => {
  let t = 1767000000000;
  const now = () => t;
  const stub = stubTransport(freeHandler(false));
  const client = mc.createMarketClient({ transport: stub, now });
  await client.refreshQuotes(["XAUUSD"]);
  assert.strictEqual(stub.calls.length, 1);
  await client.refreshQuotes(["XAUUSD"]);       // 未过期 → 回缓存
  assert.strictEqual(stub.calls.length, 1);
  t += 61 * 1000;                                // 过期
  const before = stub.calls.length;
  await Promise.all([
    client.refreshQuotes(["XAUUSD"]),
    client.refreshQuotes(["XAUUSD"]),
  ]);
  assert.strictEqual(stub.calls.length - before, 1, "过期才发且并发合并为一次");
  // 分钟线：30s TTL + 并发合并
  await client.kline("HSI", 60);
  const kCalls = stub.calls.length;
  await client.kline("HSI", 60);
  assert.strictEqual(stub.calls.length, kCalls, "分钟线未过期回缓存");
  t += 31 * 1000;
  await Promise.all([client.kline("HSI", 60), client.kline("HSI", 60)]);
  assert.strictEqual(stub.calls.length - kCalls, 1, "分钟线过期发一次");
  // 日历 12h TTL
  const cal = await client.calendar();
  assert.strictEqual(cal.events.length, 0);   // 无凭据降级，不计数
  assert.ok(stub.calls.every((u) => u.indexOf("mcp.jin10.com") < 0));
});

/* ---------- M23 Mock 三态 ---------- */

test("M23: mock modes deterministic and network-free", async () => {
  const spy = stubTransport(() => { throw new Error("mock 模式不得联网"); });
  const NOW = 1767000000000;
  const c1 = mc.createMarketClient({ mock: true, transport: spy, now: () => NOW });
  const res = await c1.refreshQuotes(["XAUUSD", "HSI"]);
  assert.deepStrictEqual(res.ok, ["XAUUSD", "HSI"]);
  assert.strictEqual(spy.calls.length, 0, "mock 零联网");
  const snap1 = c1.snapshot({ codes: ["XAUUSD"] });
  assert.strictEqual(snap1.quotes[0].source, "sina");
  assert.strictEqual(snap1.quotes[0].name, "现货黄金");
  const k = await c1.kline("XAUUSD", 60);
  assert.strictEqual(k.bars.length, 60);
  assert.ok(k.bars.every((b, i) => i === 0 || b.time > k.bars[i - 1].time), "mock 分钟线升序");
  const cal = await c1.calendar();
  assert.strictEqual(cal.degraded, false);
  assert.ok(cal.events.length > 0);
  const fl = await c1.flash();
  assert.strictEqual(fl.items.length, 20);
  assert.strictEqual(spy.calls.length, 0);
  // 同时钟确定性：两个实例价格一致
  const c2 = mc.createMarketClient({ mock: true, transport: spy, now: () => NOW });
  await c2.refreshQuotes(["XAUUSD"]);
  assert.strictEqual(c2.snapshot({ codes: ["XAUUSD"] }).quotes[0].price, snap1.quotes[0].price);
  // quota 模式：金十全部调用报额度用尽，免费源照常；日历无缓存失败降级且 reason=quota
  const cq = mc.createMarketClient({ mock: "quota", transport: spy });
  const calQ = await cq.calendar();
  assert.strictEqual(calQ.degraded, true);
  assert.strictEqual(calQ.reason, "quota");
  assert.match(calQ.error, /上限/);
  assert.ok(cq.sourcesInfo.find((s) => s.name === "jin10").disabledCaps.indexOf("calendar") >= 0);
  const rq = await cq.refreshQuotes(["XAUUSD"]);
  assert.strictEqual(rq.ok.length, 1);
  assert.strictEqual(rq.failed.length, 0);
  // badkey 模式：错误提示明确、不熔断、免费源接手；日历降级 reason=error
  const cb = mc.createMarketClient({ mock: "badkey", transport: spy });
  const rb = await cb.refreshQuotes(["XAUUSD"]);
  assert.strictEqual(rb.ok.length, 1);
  const calB = await cb.calendar();
  assert.strictEqual(calB.degraded, true);
  assert.strictEqual(calB.reason, "error");
  assert.match(calB.error, /API Key 无效/);
  assert.strictEqual(cb.sourcesInfo.find((s) => s.name === "jin10").disabledCaps.length, 0, "badkey 不是额度熔断");
});

/* ---------- M13b 失败不抛（统一安全降级） ---------- */

test("M13b: calendar/flash resolve degraded on no-cache upstream failure; quota maps to reason quota", async () => {
  const stub = stubTransport(() => ({ statusCode: 500, body: "no" }));
  const client = mc.createMarketClient({ apiKey: "sk-m13b", transport: stub });
  const cal = await client.calendar();
  assert.strictEqual(cal.degraded, true);
  assert.strictEqual(cal.reason, "error");
  assert.deepStrictEqual(cal.events, []);
  assert.ok(cal.error && cal.error.length > 0);
  const fl = await client.flash();
  assert.strictEqual(fl.degraded, true);
  assert.strictEqual(fl.reason, "error");
  assert.deepStrictEqual(fl.items, []);
  assert.strictEqual(fl.source, null);
  // quota 失败 → reason "quota"
  const mcp = makeMcp(() => JSON.stringify({ status: 500, message: "今日该工具调用次数已达上限" }), "json");
  const stub2 = stubTransport((url, opts) => (url.indexOf("mcp.jin10.com") >= 0 ? mcp.handler(url, opts) : { statusCode: 500, body: "no" }));
  const client2 = mc.createMarketClient({ apiKey: "sk-m13b", transport: stub2 });
  const cal2 = await client2.calendar();
  assert.strictEqual(cal2.degraded, true);
  assert.strictEqual(cal2.reason, "quota");
});

/* ---------- M17b 缓存命中只看 TTL ---------- */

test("M17b: short minute data within TTL does not bypass cache", async () => {
  let t = 1767000000000;
  const stub = stubTransport((url) => {
    if (url.indexOf("web.ifzq.gtimg.cn") >= 0) return { body: tencentMinuteBody("hkHSI", minuteRows(930, 30, 19800), "20261204") };
    return null;
  });
  const client = mc.createMarketClient({ transport: stub, now: () => t });
  const k1 = await client.kline("HSI", 60);
  assert.strictEqual(k1.bars.length, 30);   // 盘中数据不足属正常
  const calls = stub.calls.length;
  const k2 = await client.kline("HSI", 60);   // TTL 内：bars < minutes 也不得重发
  assert.strictEqual(stub.calls.length, calls, "TTL 内不重发请求");
  assert.strictEqual(k2.bars.length, 30);
});
