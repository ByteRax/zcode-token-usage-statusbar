/* market-sources.test.cjs（M03–M10、M18–M21）——解析器与受限传输。
 * 全程注入 transport / lookupImpl，零联网（.zcode/rules/tests.md §1）。
 * 加载的是构建产物 market-client.cjs（不是分片）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { PassThrough } = require("stream");
const mc = require("../market-client.cjs");
const I = mc._internals;

const GBK_SHANGZHENG = Buffer.from("c9cfd6a4d6b8cafd", "hex");   // GBK「上证指数」
const GBK_HENGSHENG = Buffer.from("bae3c9fad6b8cafd", "hex");    // GBK「恒生指数」

/* transport 桩：handlers(url, opts) → {statusCode?, headers?, body?, throw?, hang?} */
function stubTransport(handlers) {
  const calls = [];
  async function transport(url, opts) {
    calls.push(url);
    const h = handlers(url, opts || {}, calls.length);
    if (!h) throw new Error("stub: unexpected url " + url);
    if (h.throw) throw h.throw;
    if (h.hang) {
      return new Promise((resolve, reject) => {
        const on = () => reject(Object.assign(new Error("stub aborted"), { code: "cancelled" }));
        if (opts.signal && opts.signal.aborted) return on();
        opts.signal.addEventListener("abort", on);
      });
    }
    const stream = new PassThrough();
    Promise.resolve().then(() => { if (h.body != null) stream.end(h.body); });
    return { statusCode: h.statusCode || 200, headers: h.headers || {}, stream, abort: () => stream.destroy() };
  }
  transport.calls = calls;
  return transport;
}

async function codeOfAsync(fn) {
  try { await fn(); } catch (e) { return e && e.code; }
  return null;
}
function codeOf(fn) {
  try { fn(); } catch (e) { return e && e.code; }
  return null;
}

/* ---------- M03 品种代码归一与 unsupported ---------- */

test("M03: codes normalize uppercase/whitespace and unknown codes are unsupported", async () => {
  assert.deepStrictEqual(I.mktParseCodes(" xauusd ， hsi ,\t000001 ,hsi "), ["XAUUSD", "HSI", "000001"]);
  const stub = stubTransport(() => ({ body: "should-not-be-called" }));
  // 管理器无凭据路径：链为空 → 精确 no_source，且零请求
  const mgr = I.createSourceManager({ transport: stub });
  await assert.rejects(mgr.quote("NOPE"), (e) => e.code === "no_source");
  assert.strictEqual(stub.calls.length, 0, "未知代码不得发请求");
  // 直接源级调用：精确 unsupported
  const sina = I.mktCreateMockSources("ok", () => 0).find((s) => s.name === "sina");
  await assert.rejects(sina.quote("NOPE"), (e) => e.code === "unsupported");
  // 客户端 kline 入口对未知代码的守卫：unsupported 且零请求
  const client = mc.createMarketClient({ transport: stub });
  await assert.rejects(client.kline("NOPE", 60), (e) => e.code === "unsupported");
  assert.strictEqual(stub.calls.length, 0, "未知代码不得发请求");
  const res = await client.refreshQuotes(["nope", "XAUUSD"]);
  assert.strictEqual(res.ok.length, 0);
  assert.strictEqual(res.failed.length, 2);
});

/* ---------- M03b 原型链属性名不是主机也不是品种 ---------- */

test("M03b: inherited property names are not codes or hosts (no prototype-chain lookups)", async () => {
  // 白名单层：__proto__ / constructor / toString 不能穿透主机白名单
  for (const host of ["__proto__", "constructor", "toString"]) {
    assert.strictEqual(codeOf(() => I.mktAssertAllowedUrl("https://" + host + "/x", false)), "unsupported_host", host);
  }
  const stub = stubTransport(() => ({ body: "ok" }));
  for (const host of ["__proto__", "constructor", "toString"]) {
    assert.strictEqual(await codeOfAsync(() => I.mktFetchBounded("https://" + host + "/x", { limitBytes: 1024, transport: stub })), "unsupported_host", host);
  }
  assert.strictEqual(stub.calls.length, 0, "原型属性名主机零请求");
  // 名称表：继承属性名不当品种短名，原样大写返回
  assert.strictEqual(I.mktNameOf("__proto__"), "__PROTO__");
  assert.strictEqual(I.mktNameOf("constructor"), "CONSTRUCTOR");
  // 管理器：constructor / __proto__ 不是已知品种 → no_source 且零请求
  const mgr = I.createSourceManager({ transport: stub });
  await assert.rejects(mgr.quote("constructor"), (e) => e.code === "no_source");
  await assert.rejects(mgr.quote("__proto__"), (e) => e.code === "no_source");
  assert.strictEqual(stub.calls.length, 0, "原型属性名品种零请求");
});

/* ---------- M04 新浪 hf_ 解析 ---------- */

test("M04: sina hf_ change uses [7] prev close, [3] today open not involved", () => {
  const meta = { code: "XAUUSD", name: "现货黄金" };
  const f = [];
  f[0] = "2650.35"; f[1] = "2640.10"; f[2] = "2650.35"; f[3] = "2648.00";
  f[4] = "2655.80"; f[5] = "2645.20"; f[6] = "15:30:00"; f[7] = "2641.00";
  f[8] = "2640.50"; f[12] = "2026-12-04"; f[13] = "现货黄金";
  const q = I.mktParseHf(f.join(","), meta);
  assert.ok(q);
  assert.strictEqual(q.price, 2650.35);
  assert.strictEqual(q.open, 2648.00);
  assert.strictEqual(q.high, 2655.80);
  assert.strictEqual(q.low, 2645.20);
  assert.strictEqual(q.change, 9.35);          // 2650.35 - 2641.00([7])，不是 -2650.35+2648
  assert.strictEqual(q.changePercent, 0.35);   // (2650.35-2641)/2641*100 → 0.35
  assert.strictEqual(q.time, "2026-12-04 15:30:00");
  assert.strictEqual(q.volume, null);
  // [7] 缺失回退 [1]
  const f2 = f.slice();
  f2[7] = "";
  const q2 = I.mktParseHf(f2.join(","), meta);
  assert.strictEqual(q2.change, 10.25);        // 2650.35 - 2640.10
  assert.strictEqual(q2.changePercent, 0.39);
});

/* ---------- M05 新浪 fx_s 解析 ---------- */

test("M05: sina fx_s change computed from [5], ignoring [10]/[11]", () => {
  const meta = { code: "USDCNH", name: "美元/人民币" };
  const f = [];
  f[0] = "15:30:00"; f[5] = "7.1234"; f[6] = "7.1400"; f[7] = "7.1100";
  f[8] = "7.1352"; f[9] = "美元/人民币"; f[10] = "118"; f[11] = "0.165"; f[17] = "2026-12-04";
  const q = I.mktParseFx(f.join(","), meta);
  assert.ok(q);
  assert.strictEqual(q.price, 7.1352);
  assert.strictEqual(q.change, 0.0118);        // 7.1352 - 7.1234，不是 [10] 的 118（点）
  assert.strictEqual(q.changePercent, 0.17);   // 0.0118/7.1234*100 → 0.17，不是 [11] 的 0.165
  assert.strictEqual(q.high, 7.14);
  assert.strictEqual(q.low, 7.11);
  assert.strictEqual(q.decimals, 4);
  assert.strictEqual(q.time, "2026-12-04 15:30:00");
  assert.strictEqual(q.volume, null);
  assert.strictEqual(q.open, null);             // fx_s 没有今开字段：保持 null，不拿昨收顶替
  // 昨收缺失 → change/changePercent 为 null
  const f2 = f.slice();
  f2[5] = "";
  const q2 = I.mktParseFx(f2.join(","), meta);
  assert.strictEqual(q2.change, null);
  assert.strictEqual(q2.changePercent, null);
});

/* ---------- M06 新浪 rt_ 解析（恒指） ---------- */

test("M06: sina rt_ fields for HSI", () => {
  const meta = { code: "HSI", name: "恒生指数" };
  const f = [];
  f[0] = "rt_hkHSI"; f[1] = "恒生指数"; f[2] = "26500.10"; f[3] = "26400.55";
  f[4] = "26600.00"; f[5] = "26380.20"; f[6] = "26550.30"; f[7] = "149.75"; f[8] = "0.57";
  f[17] = "2026/12/04"; f[18] = "16:08:03";
  const q = I.mktParseRt(f.join(","), meta);
  assert.ok(q);
  assert.strictEqual(q.name, "恒生指数");
  assert.strictEqual(q.price, 26550.30);
  assert.strictEqual(q.open, 26500.10);
  assert.strictEqual(q.high, 26600.00);
  assert.strictEqual(q.low, 26380.20);
  assert.strictEqual(q.change, 149.75);
  assert.strictEqual(q.changePercent, 0.57);
  assert.strictEqual(q.decimals, 2);
  assert.strictEqual(q.time, "2026-12-04 16:08:03");   // 斜杠日期归一
  // 涨跌字段缺失 → 由昨收自算
  const f2 = f.slice();
  f2[7] = ""; f2[8] = "";
  const q2 = I.mktParseRt(f2.join(","), meta);
  assert.strictEqual(q2.change, 149.75);
  assert.strictEqual(q2.changePercent, 0.57);
});

/* ---------- M07 腾讯 qt 解析（GBK + none_match） ---------- */

function qtLine(varName, fields) {
  return "v_" + varName + '="' + fields.join("~") + '";';
}

test("M07: tencent qt field order via ~ separator; none_match lines skipped; GBK decode", async () => {
  const f = [];
  f[1] = "上证指数"; f[3] = "3450.12"; f[4] = "3440.55"; f[5] = "3445.00"; f[6] = "123456";
  f[30] = "15:30:00"; f[31] = "9.57"; f[32] = "0.28"; f[33] = "3458.90"; f[34] = "3438.21";
  const raw = qtLine("sh000001", f);
  const q = I.mktParseQt(raw, "000001");
  assert.ok(q);
  assert.strictEqual(q.name, "上证指数");
  assert.strictEqual(q.price, 3450.12);
  assert.strictEqual(q.open, 3445.00);
  assert.strictEqual(q.change, 9.57);
  assert.strictEqual(q.changePercent, 0.28);
  assert.strictEqual(q.volume, 123456);
  assert.strictEqual(q.decimals, 2);
  // 涨跌字段缺失 → 由昨收 [4] 自算
  const f2 = f.slice();
  f2[31] = ""; f2[32] = "";
  const q2 = I.mktParseQt(qtLine("sh000001", f2), "000001");
  assert.strictEqual(q2.change, 9.57);
  assert.strictEqual(q2.changePercent, 0.28);
  // GBK 解码走真实传输桩：字节流里是 GBK 的「上证指数」
  const prefix = 'v_sh000001="1~';
  const suffix = '~000001~3450.12~3440.55~3445.00~123456~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~15:30:00~9.57~0.28~3458.90~3438.21~0~0";';
  const body = Buffer.concat([Buffer.from(prefix, "latin1"), GBK_SHANGZHENG, Buffer.from(suffix, "latin1")]);
  const stub = stubTransport(() => ({ body }));
  // 真实 TencentSource 经 manager 走通 GBK 解码
  const mgr = I.createSourceManager({ transport: stub });
  const r = await mgr.quote("000001");
  assert.strictEqual(r.source, "tencent");
  assert.strictEqual(r.result.name, "上证指数");
  assert.strictEqual(r.result.changePercent, 0.28);
  assert.strictEqual(stub.calls.length, 1);
  // none_match 行跳过：只有占位行时 → empty
  const stub2 = stubTransport(() => ({ body: 'v_pv_none_match="1";' }));
  const mgr2 = I.createSourceManager({ transport: stub2 });
  assert.strictEqual(await codeOfAsync(() => mgr2.quote("000001")), "empty");
});

/* ---------- M08 腾讯分时 ---------- */

test("M08: tencent minute rows parse, +08:00 timestamps, ascending; A-share m5 merge dedup", async () => {
  const minuteBody = JSON.stringify({
    code: 0,
    data: { hkHSI: { data: { date: "20261204", data: ["0931 19810.20 80", "0930 19800.10 120", "0932 19805.00 60"] }, qt: { hkHSI: [] } } },
  });
  const stub = stubTransport((url) => {
    if (url.indexOf("web.ifzq.gtimg.cn/appstock/app/minute/query?code=hkHSI") >= 0) return { body: minuteBody };
    return null;
  });
  const mgr = I.createSourceManager({ transport: stub });
  const r = await mgr.kline("HSI", 60);
  assert.strictEqual(r.source, "tencent");
  const bars = r.result.klines;
  assert.strictEqual(bars.length, 3);
  const t0930 = Math.floor(new Date("2026-12-04T09:30:00+08:00").getTime() / 1000);
  assert.strictEqual(bars[0].time, t0930);
  assert.ok(bars[0].time < bars[1].time && bars[1].time < bars[2].time, "升序");
  assert.strictEqual(bars[0].close, 19800.10);
  assert.strictEqual(bars[0].volume, 120);

  // A 股：分时 + 5 分钟线合并，重叠时段去重（保留分时精度）
  const minute2 = JSON.stringify({
    code: 0,
    data: { sh000001: { data: { date: "20261204", data: ["0930 3450.10 500", "0931 3451.00 300", "0932 3449.50 200"] }, qt: { sh000001: [] } } },
  });
  const m5Body = JSON.stringify({
    code: 0,
    data: { sh000001: { m5: [
      ["202612040925", "3440.00", "3444.50", "3445.00", "3439.50", "12345"],
      ["202612040930", "3445.00", "3448.00", "3448.50", "3444.00", "6789"],   // 与分时 0930 重叠
    ] } },
  });
  const stub2 = stubTransport((url) => {
    if (url.indexOf("web.ifzq.gtimg.cn/appstock/app/minute/query?code=sh000001") >= 0) return { body: minute2 };
    if (url.indexOf("ifzq.gtimg.cn/appstock/app/kline/mkline") >= 0) return { body: m5Body };
    return null;
  });
  const mgr2 = I.createSourceManager({ transport: stub2 });
  const r2 = await mgr2.kline("000001", 60);
  const bars2 = r2.result.klines;
  assert.strictEqual(bars2.length, 4);   // 0925 + 0930/0931/0932（m5 的 0930 去重）
  const t0925 = Math.floor(new Date("2026-12-04T09:25:00+08:00").getTime() / 1000);
  assert.strictEqual(bars2[0].time, t0925);
  assert.strictEqual(bars2[0].open, 3440.00);
  assert.strictEqual(bars2[1].open, 3450.10);   // 0930 保留分时精度，不是 m5 的 3445.00
  // 美股：date 为空时兜底 qt[30] 的日期
  const djQtArr = "100~DJI~usDJI~44000.5~43900~43950~1~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026/12/03 22:10:00~0~0~0~0~0".split("~");
  djQtArr[30] = "2026/12/03 22:10:00";
  const minute3 = JSON.stringify({
    code: 0,
    data: { usDJI: { data: { date: "", data: ["2210 44000.5 900"] }, qt: { usDJI: djQtArr } } },
  });
  const stub3 = stubTransport((url) => {
    if (url.indexOf("code=usDJI") >= 0) return { body: minute3 };
    return null;
  });
  const mgr3 = I.createSourceManager({ transport: stub3 });
  const r3 = await mgr3.kline("DJI", 60);
  const t2210 = Math.floor(new Date("2026-12-03T22:10:00+08:00").getTime() / 1000);
  assert.strictEqual(r3.result.klines.length, 1);
  assert.strictEqual(r3.result.klines[0].time, t2210);
});

/* ---------- M08b 240 分钟窗口拿满（免费源不被 100 根截断） ---------- */

test("M08b: minutes=240 returns 240 bars from full-day minute data, not capped at 100", async () => {
  const rows = [];
  let h = 9, m = 30;
  for (let i = 0; i < 260; i++) {
    const hh = String(h + Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    rows.push(hh + mm + " " + (19800 + i * 0.1).toFixed(2) + " " + (100 + i));
    m++;
  }
  const body = JSON.stringify({
    code: 0,
    data: { hkHSI: { data: { date: "20261204", data: rows }, qt: { hkHSI: [] } } },
  });
  const stub = stubTransport((url) => {
    if (url.indexOf("web.ifzq.gtimg.cn/appstock/app/minute/query?code=hkHSI") >= 0) return { body };
    return null;
  });
  const client = mc.createMarketClient({ transport: stub });
  const k = await client.kline("HSI", 240);
  assert.strictEqual(k.bars.length, 240);
  assert.strictEqual(k.source, "tencent");
  assert.ok(k.bars[0].time < k.bars[k.bars.length - 1].time, "升序");
});

/* ---------- M09 东方财富快讯 ---------- */

test("M09: eastmoney flash code gate and sortEnd cursor", async () => {
  const good = JSON.stringify({
    code: "1", message: "ok",
    data: {
      fastNewsList: [
        { showTime: "2026-12-04 09:30:00", summary: "【重磅】利好落地" },
        { showTime: "2026-12-04 09:29:00", summary: "普通消息" },
      ],
      sortEnd: "2026-12-04 09:29:00,77",
    },
  });
  const urls = [];
  const stub = stubTransport((url) => {
    urls.push(url);
    if (url.indexOf("np-listapi.eastmoney.com") >= 0) return { body: good };
    return null;
  });
  const mgr = I.createSourceManager({ transport: stub, now: () => 1700000000000 });
  const page1 = await mgr.flash(null);
  assert.strictEqual(page1.source, "eastmoney");
  assert.strictEqual(page1.result.items.length, 2);
  assert.strictEqual(page1.result.items[0].time, "2026-12-04T09:30:00+08:00");
  assert.strictEqual(page1.result.items[0].important, true);   // 【 前缀
  assert.strictEqual(page1.result.items[1].important, false);
  assert.strictEqual(page1.result.next_cursor, "2026-12-04 09:29:00,77");
  assert.strictEqual(page1.result.has_more, false);            // 少于 20 条
  await mgr.flash("2026-12-04 09:29:00,77");
  assert.ok(urls[1].indexOf("sortEnd=2026-12-04%2009%3A29%3A00%2C77") >= 0, "翻页带上页 sortEnd 游标");
  // code !== "1" → 报错
  // 其余字段齐全：确保报错来自 code 门，而不是 data 缺失
  const badBody = JSON.stringify({
    code: "0", message: "busy",
    data: { fastNewsList: [{ showTime: "2026-12-04 09:30:00", summary: "x" }], sortEnd: "s" },
  });
  const bad = stubTransport(() => ({ body: badBody }));
  const mgr2 = I.createSourceManager({ transport: bad, now: () => 1700000000000 });
  assert.strictEqual(await codeOfAsync(() => mgr2.flash(null)), "parse");
});

/* ---------- M09b 东财游标字符集 ---------- */

test("M09b: eastmoney cursor charset is restricted; unsafe cursors fail closed", async () => {
  const good = JSON.stringify({
    code: "1", message: "ok",
    data: { fastNewsList: [{ showTime: "2026-12-04 09:30:00", summary: "x" }], sortEnd: "1796317030053210" },
  });
  const stub = stubTransport((url) => {
    if (url.indexOf("np-listapi.eastmoney.com") >= 0) return { body: good };
    return null;
  });
  const mgr = I.createSourceManager({ transport: stub, now: () => 1700000000000 });
  // 真实形态的游标（纯数字串）放行
  const page = await mgr.flash("1796317030053210");
  assert.strictEqual(page.source, "eastmoney");
  assert.ok(stub.calls[0].indexOf("sortEnd=1796317030053210") >= 0, "合法数字游标拼进 URL");
  // 非法字符 / 超长 → unsupported 且零请求（fail-closed）
  for (const badCursor of ["x/y", "a%b", "a?b", "a&b=1", "#f", "a\tb", "a".repeat(65)]) {
    assert.strictEqual(await codeOfAsync(() => mgr.flash(badCursor)), "unsupported", JSON.stringify(badCursor.slice(0, 8)));
  }
  assert.strictEqual(stub.calls.length, 1, "非法游标零请求");
  // 首屏空游标照常
  assert.strictEqual(await codeOfAsync(() => mgr.flash(null)), null);
  assert.strictEqual(stub.calls.length, 2);
});

/* ---------- M10 缺字段为 null，不伪造 0 ---------- */

test("M10: missing numeric fields are null, never 0", () => {
  const meta = { code: "XAUUSD", name: "现货黄金" };
  const f = [];
  f[0] = "2650.35"; f[7] = "2641.00"; f[6] = "15:30:00"; f[12] = "2026-12-04";
  const q = I.mktParseHf(f.join(","), meta);
  assert.strictEqual(q.open, null);
  assert.strictEqual(q.high, null);
  assert.strictEqual(q.low, null);
  assert.strictEqual(q.volume, null);
  assert.strictEqual(q.change, 9.35);
  const qtF = [];
  qtF[1] = "SH"; qtF[3] = "3450.12"; qtF[4] = "3440.55";
  const q2 = I.mktParseQt(qtLine("sh000001", qtF), "000001");
  assert.strictEqual(q2.open, null);
  assert.strictEqual(q2.high, null);
  assert.strictEqual(q2.low, null);
  assert.strictEqual(q2.volume, null);
  assert.strictEqual(q2.change, 9.57);         // 由昨收自算
  // 现价缺失 → 解析失败（返回 null，上层抛 parse）
  assert.strictEqual(I.mktParseHf(",2641.00".concat(Array(12).fill(",").join("")), meta), null);
  const bar = I.mktNormalizeBar({ time: 1, open: "", high: undefined, low: null, close: "3", volume: "x" });
  assert.strictEqual(bar.open, null);
  assert.strictEqual(bar.high, null);
  assert.strictEqual(bar.low, null);
  assert.strictEqual(bar.volume, null);
  assert.strictEqual(bar.close, 3);
});

/* ---------- M18 主机白名单 ---------- */

test("M18: non-whitelisted host → unsupported_host with zero requests", async () => {
  assert.strictEqual(codeOf(() => I.mktAssertAllowedUrl("https://evil.example.com/a?b=1", false)), "unsupported_host");
  assert.strictEqual(codeOf(() => I.mktAssertAllowedUrl("http://hq.sinajs.cn/list=hf_XAU", false)), "unsafe_url");
  for (const host of I.MARKET_HOSTS) {
    assert.strictEqual(codeOf(() => I.mktAssertAllowedUrl("https://" + host + "/x", false)), null, host);
  }
  const stub = stubTransport(() => ({ body: "ok" }));
  assert.strictEqual(await codeOfAsync(() => I.mktFetchBounded("https://evil.example.com/x", { limitBytes: 1024, transport: stub })), "unsupported_host");
  assert.strictEqual(stub.calls.length, 0, "白名单外零请求");
});

/* ---------- M18b 重定向跳丢凭据、303 转 GET ---------- */

test("M18b: redirect hops drop credentials and 303 switches to GET without body", async () => {
  const seen = [];
  const redirect = (status) => stubTransport((url, opts) => {
    seen.push({ url, method: opts.method, headers: opts.headers || {}, body: opts.body });
    if (seen.length === 1) return { statusCode: status, headers: { location: "https://qt.gtimg.cn/b" } };
    return { body: "ok" };
  });
  const req = { method: "POST", headers: { "Authorization": "Bearer TOK", "Content-Type": "application/json" }, body: "secret=1" };
  await I.mktFetchBounded("https://mcp.jin10.com/mcp", Object.assign({ limitBytes: 1024, transport: redirect(303) }, req));
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[0].method, "POST");
  assert.strictEqual(seen[1].method, "GET", "303 转 GET");
  assert.ok(seen[1].body == null, "303 丢 body");
  assert.strictEqual(seen[1].headers.Authorization, undefined, "重定向跳不带 Authorization");
  assert.strictEqual(seen[1].headers["Content-Type"], "application/json", "普通头保留");
  // 307：保持 POST 与原 body，但仍不带 Authorization
  seen.length = 0;
  await I.mktFetchBounded("https://mcp.jin10.com/mcp", Object.assign({ limitBytes: 1024, transport: redirect(307) }, req));
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[1].method, "POST", "307 保持 POST");
  assert.strictEqual(seen[1].body, "secret=1", "307 保持原 body");
  assert.strictEqual(seen[1].headers.Authorization, undefined, "307 跳也不带 Authorization");
  // 凭据类请求头一律剥除（含 Proxy-*），大小写不敏感；普通头原样保留
  seen.length = 0;
  await I.mktFetchBounded("https://mcp.jin10.com/mcp", {
    limitBytes: 1024, transport: redirect(302), method: "POST", body: "x=1",
    headers: { "authorization": "Bearer TOK", "COOKIE": "a=1", "Proxy-Authorization": "Basic x", "Proxy-Cookie": "b=2", "Accept": "application/json" },
  });
  assert.deepStrictEqual(Object.keys(seen[1].headers), ["Accept"], "重定向跳只剩普通头");
});

/* ---------- M19 重定向逐跳重验 ---------- */

test("M19: whitelisted redirect allowed within 2 hops; off-whitelist hop rejected", async () => {
  const stub = stubTransport((url) => {
    if (url === "https://hq.sinajs.cn/a") return { statusCode: 302, headers: { location: "https://qt.gtimg.cn/b" } };
    if (url === "https://qt.gtimg.cn/b") return { body: "ok" };
    return null;
  });
  const res = await I.mktFetchBounded("https://hq.sinajs.cn/a", { limitBytes: 1024, transport: stub });
  assert.strictEqual(res.bytes.toString(), "ok");
  assert.strictEqual(res.hops.length, 2);
  // 跳到非白名单主机被拒
  const stub2 = stubTransport(() => ({ statusCode: 302, headers: { location: "https://evil.example.com/x" } }));
  assert.strictEqual(await codeOfAsync(() => I.mktFetchBounded("https://hq.sinajs.cn/a", { limitBytes: 1024, transport: stub2 })), "redirect_rejected");
  assert.strictEqual(stub2.calls.length, 1, "跳到白名单外的地址从未发出请求");
  // 第 3 跳被拒（白名单内但超过 2 跳）
  const chain = stubTransport((url) => {
    const next = { "https://hq.sinajs.cn/a": "https://qt.gtimg.cn/b", "https://qt.gtimg.cn/b": "https://web.ifzq.gtimg.cn/c", "https://web.ifzq.gtimg.cn/c": "https://ifzq.gtimg.cn/d" }[url];
    if (next) return { statusCode: 302, headers: { location: next } };
    return { body: "end" };
  });
  assert.strictEqual(await codeOfAsync(() => I.mktFetchBounded("https://hq.sinajs.cn/a", { limitBytes: 1024, transport: chain })), "redirect_rejected");
  assert.strictEqual(chain.calls.length, 3, "只发 3 跳请求（首跳 + 2 次重定向）");
});

/* ---------- M20 解析地址（DNS 守卫与 fake-ip 放行） ---------- */

function lookupCb(impl, host, cb) {
  const guarded = I.mktMakeGuardedLookup(impl);
  guarded(host, { all: true }, cb);
}
function lookupOnce(addr) {
  return (host, opts, cb) => cb(null, [{ address: addr, family: 4 }]);
}

test("M20: private/loopback resolved addresses rejected; fake-ip 198.18/15 allowed", () => {
  const bad = ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.9", "169.254.1.1", "224.0.0.5", "0.0.0.0", "198.51.100.9"];
  for (const addr of bad) {
    lookupCb(lookupOnce(addr), "hq.sinajs.cn", (err) => {
      assert.ok(err, "expect blocked: " + addr);
      assert.strictEqual(err.code, "EMKTDNS");
    });
  }
  const good = ["93.184.216.34", "198.18.5.5", "198.19.100.1"];   // 公网 + fake-ip 段
  for (const addr of good) {
    lookupCb(lookupOnce(addr), "hq.sinajs.cn", (err, list) => {
      assert.strictEqual(err, null, "expect allowed: " + addr);
      assert.strictEqual(list.length, 1);
      assert.strictEqual(list[0].address, addr);
    });
  }
  // 混合结果里混入私网 → 整条拒绝
  lookupCb((h, o, cb) => cb(null, [{ address: "93.184.216.34" }, { address: "10.0.0.9" }]), "hq.sinajs.cn", (err) => {
    assert.ok(err && err.code === "EMKTDNS");
  });
  assert.strictEqual(I.mktIsPublicIp("192.168.1.1"), false);
  assert.strictEqual(I.mktIsPublicIp("8.8.8.8"), true);
  assert.strictEqual(I.mktIsFakeIpV4("198.18.255.255"), true);
  assert.strictEqual(I.mktIsFakeIpV4("198.20.0.1"), false);
});

/* ---------- M21 响应上限 ---------- */

test("M21: over-limit responses are cut with too_large", async () => {
  const big = Buffer.alloc(300 * 1024 + 1, 0x61);
  const stub = stubTransport(() => ({ body: big }));
  assert.strictEqual(await codeOfAsync(() => I.mktFetchBounded("https://hq.sinajs.cn/list=hf_XAU", { limitBytes: 256 * 1024, transport: stub })), "too_large");
  // content-length 预检：超限直接拒
  const stub2 = stubTransport(() => ({ headers: { "content-length": String(300 * 1024) }, body: Buffer.alloc(10) }));
  assert.strictEqual(await codeOfAsync(() => I.mktFetchBounded("https://hq.sinajs.cn/list=hf_XAU", { limitBytes: 256 * 1024, transport: stub2 })), "too_large");
  assert.strictEqual(stub2.calls.length, 1);
  // 正常上限内不误伤
  const stub3 = stubTransport(() => ({ body: Buffer.alloc(1024, 0x62) }));
  const res = await I.mktFetchBounded("https://hq.sinajs.cn/list=hf_XAU", { limitBytes: 256 * 1024, transport: stub3 });
  assert.strictEqual(res.bytes.length, 1024);
});

/* ---------- SSE / JSON-RPC 抽取（金十协议的响应形态） ---------- */

test("rpc extraction: JSON body and SSE data lines both work", () => {
  const msg = { jsonrpc: "2.0", id: 1, result: { ok: 1 } };
  assert.deepStrictEqual(I.mktSseExtract('event: message\ndata: ' + JSON.stringify(msg) + "\n\n"), msg);
  assert.deepStrictEqual(I.mktSseExtract(": ping\r\ndata: " + JSON.stringify(msg) + "\r\n"), msg);
  assert.strictEqual(codeOf(() => I.mktSseExtract("data: not-json")), "parse");
  assert.deepStrictEqual(I.mktRpcFromBytes(Buffer.from(JSON.stringify(msg))), msg);
  assert.deepStrictEqual(I.mktRpcFromBytes(Buffer.from("data: " + JSON.stringify(msg))), msg);
});

/* ---------- M07c 新浪请求必须带 Referer（实测不带返回 403） ---------- */

test("M07c: sina quote and minute-line requests carry the sina Referer header", async () => {
  const seen = [];
  const stub = stubTransport((url, opts) => {
    seen.push({ url, headers: opts.headers || {} });
    if (url.indexOf("hq.sinajs.cn") >= 0) return { body: Buffer.from('var hq_str_hf_XAU="2650.35,,,,,,,2641.00,,2026-12-04,15:30:00",', "latin1") };
    return { body: '=({"minLine_1d":[["15:30","2650.00",0,0,"2650.00","2026-12-04 15:30:00"]]})' };
  });
  const mgr = I.createSourceManager({ transport: stub, now: () => 1700000000000 });
  await mgr.quote("XAUUSD");
  await mgr.kline("XAUUSD", 60, null);
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[0].headers.Referer, "https://finance.sina.com.cn", "报价请求带 Referer");
  assert.strictEqual(seen[1].headers.Referer, "https://finance.sina.com.cn", "分钟线请求带 Referer");
});
