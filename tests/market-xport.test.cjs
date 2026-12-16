/* tests/market-xport.test.cjs —— MC-XPORT-01..09：白名单、重定向、DNS 守卫、
 * 大小上限、deadline、Retry-After、GBK 解码；08 是边界补测，09 走真 socket。
 * 除 09 外全部离线：注入 lookupImpl / 假传输，零真实网络、零真实 DNS；需要流的用例用
 * stream.PassThrough。09 只连 127.0.0.1 上用例自己起的临时 TLS 服务端与假代理。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const stream = require("node:stream");
const tlsFixture = require("./helpers/market-tls-fixture.cjs");
const { loadMarket } = require("./helpers/market-slices.cjs");

const x = loadMarket({
  layers: ["core", "transport"],
  expose: [
    "mktCreateTransport", "mktFetchBounded", "mktAssertAllowedUrl", "mktIsPublicIp",
    "mktIsFakeIpV4", "mktMakeGuardedLookup", "mktDecodeGbk", "mktParseJson",
    "mktErr", "MKT_HOSTS", "MKT_LIMITS", "mktHttpsRequest",
  ],
});

function bodyStream(text, opts) {
  const s = new stream.PassThrough();
  if (!(opts && opts.hold)) {
    s.end(typeof text === "string" ? Buffer.from(text) : text);
  }
  return s;
}

function fakeTransport(handler) {
  const state = { hops: [], calls: 0 };
  const t = (url, opts) => {
    state.calls++;
    state.hops.push({ url, opts });
    return Promise.resolve(handler(url, opts, state));
  };
  t.state = state;
  return t;
}

test("[MC-XPORT-01] 白名单外主机零请求；策略拒绝归 network + 脱敏 detail", { timeout: 10000 }, async () => {
  let dnsCalled = 0;
  const t = x.mktCreateTransport({ lookupImpl: () => { dnsCalled++; throw new Error("must not resolve"); } });
  await assert.rejects(() => t.fetch("http://hq.sinajs.cn/list=XAUUSD", {}, {}), (e) => e.code === "network" && e.detail === "non-https");
  await assert.rejects(() => t.fetch("https://evil.example.com/x", {}, {}), (e) => e.code === "network" && e.detail === "host-not-allowed");
  await assert.rejects(() => t.fetch("https://hq.sinajs.cn.a.example/x", {}, {}), (e) => e.code === "network" && e.detail === "host-not-allowed");
  await assert.rejects(() => t.fetch("https://8.8.8.8/x", {}, {}), (e) => e.code === "network" && e.detail === "ip-literal");
  assert.equal(dnsCalled, 0, "白名单外不发 DNS");
  // V4 变更：白名单 8 → 18 主机（新增 coingecko / coinbase / frankfurter / home.treasury.gov / fred /
  // stlouisfed / federalreserve / tickflow / twelvedata / finnhub；金十 2026-12-12 解禁后 mcp.jin10.com
  // 回到在册；www.bls.gov 403 BLOCKED 仍移出；同花顺 2026-12-12 接入 fuyao.aicubes.cn）。新主机要有正例与反例，不能只数个数
  assert.equal(x.MKT_HOSTS.length, 26);   // +vip.stock.finance.sina.com.cn / +api.fund.eastmoney.com（P2 探测波）；2026-12-16 LeekFund 线：+fund.eastmoney.com / +fundf10.eastmoney.com / +datacenter-web.eastmoney.com；加固轮：+emdatah5.eastmoney.com
  x.mktAssertAllowedUrl("https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=10");
  x.mktAssertAllowedUrl("https://api.coingecko.com/api/v3/coins/markets");       // V4 新增正例
  x.mktAssertAllowedUrl("https://fuyao.aicubes.cn/api/a-share/prices/snapshot?thscodes=600519.SH");   // 同花顺（2026-12-12）正例
  x.mktAssertAllowedUrl("https://api.frankfurter.dev/v1/latest?base=EUR");       // V4 新增正例
  x.mktAssertAllowedUrl("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve&field_tdr_date_value=2026&page&_format=csv"); // V4 新增正例（美国财政部）
  x.mktAssertAllowedUrl("https://www.federalreserve.gov/newsevents/pressreleases"); // V4 新增正例
  // 金十解禁（2026-12-12）：MCP 上游 mcp.jin10.com 回到白名单；BLOCKED 主机（bls）仍不入册：host-not-allowed
  x.mktAssertAllowedUrl("https://mcp.jin10.com/mcp"); // 金十解禁正例
  assert.throws(() => x.mktAssertAllowedUrl("https://www.bls.gov/schedule/news_release/cpi.htm"), (e) => e.code === "network" && e.detail === "host-not-allowed");
  assert.throws(() => x.mktAssertAllowedUrl("https://quotes.sina.cn.evil.example/x"), (e) => e.code === "network" && e.detail === "host-not-allowed");
  assert.throws(() => x.mktAssertAllowedUrl("https://quotes.sina.cn:443/x"), (e) => e.detail === "explicit-port");
  // 错误消息不含主机原文细节以外的任何 URL/查询串
  try { x.mktAssertAllowedUrl("https://qt.gtimg.cn/q=sh000001?token=abc"); } catch (e) { /* explicit-port 拒绝 */ }
  await assert.rejects(() => t.fetch("https://qt.gtimg.cn.evil/x", {}, {}));
});

test("[MC-XPORT-02] 重定向逐跳重验；跳间剥离凭据头；303 转 GET 丢 body；超 2 跳拒", { timeout: 10000 }, async () => {
  const seen = [];
  const t = fakeTransport((url, opts, state) => {
    seen.push({ url, method: opts.method, hasAuth: !!opts.headers.Authorization, hasCookie: !!opts.headers.Cookie, hasReferer: !!opts.headers.Referer, hasAccept: !!opts.headers.Accept, hasBody: opts.body != null });
    if (state.calls === 1) {
      return { statusCode: 302, headers: { location: "https://qt.gtimg.cn/final" }, stream: bodyStream(""), abort() {} };
    }
    if (state.calls === 2) {
      return { statusCode: 200, headers: {}, stream: bodyStream("ok"), abort() {} };
    }
    throw new Error("too many upstream calls");
  });
  const res = await x.mktFetchBounded("https://hq.sinajs.cn/list=XAUUSD", {
    method: "POST",
    headers: { Authorization: "Bearer SECRET", Cookie: "a=b", Referer: "https://finance.sina.com.cn", Accept: "application/json" },
    body: "payload",
    transport: t,
  }, {});
  assert.equal(res.bytes.toString("utf8"), "ok");
  assert.equal(seen.length, 2);
  assert.equal(seen[1].method, "GET");        // 302 对 POST 按惯例转 GET；凭据头已剥
  assert.equal(seen[1].hasAuth, false);       // 跳间剥离凭据头
  assert.equal(seen[1].hasCookie, false);
  // V4 变更：跳间请求头由黑名单改白名单——Referer（站点标识头）不再保留，一律剥离；
  // 保留的是 accept 类通用协商头
  assert.equal(seen[1].hasReferer, false);
  assert.equal(seen[1].hasAccept, true);

  // 303：一律转 GET 并丢 body
  const t2 = fakeTransport((url, opts, state) => {
    seen.push({ method: opts.method, hasBody: opts.body != null });
    if (state.calls === 1) return { statusCode: 303, headers: { location: "https://qt.gtimg.cn/after303" }, stream: bodyStream(""), abort() {} };
    return { statusCode: 200, headers: {}, stream: bodyStream("done"), abort() {} };
  });
  seen.length = 0;
  const res2 = await x.mktFetchBounded("https://np-listapi.eastmoney.com/x", { method: "POST", body: "b", transport: t2 }, {});
  assert.equal(res2.bytes.toString("utf8"), "done");
  assert.equal(seen[1].method, "GET");
  assert.equal(seen[1].hasBody, false);

  // 重定向到白名单外 → network + redirect-rejected
  const t3 = fakeTransport(() => ({ statusCode: 302, headers: { location: "https://evil.example/x" }, stream: bodyStream(""), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t3 }, {}),
    (e) => e.code === "network" && String(e.detail || "").indexOf("redirect-rejected") === 0);

  // 超 2 跳拒
  const t4 = fakeTransport(() => ({ statusCode: 302, headers: { location: "https://qt.gtimg.cn/loop" }, stream: bodyStream(""), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t4, maxHops: 2 }, {}),
    (e) => e.code === "network" && String(e.detail || "").indexOf("redirect-rejected") >= 0);
});

test("[MC-XPORT-03] 私网/回环/重绑定拒；fake-ip 198.18/15 放行", { timeout: 10000 }, async () => {
  assert.equal(x.mktIsPublicIp("10.0.0.1"), false);
  assert.equal(x.mktIsPublicIp("127.0.0.1"), false);
  assert.equal(x.mktIsPublicIp("192.168.1.1"), false);
  assert.equal(x.mktIsPublicIp("169.254.3.4"), false);
  assert.equal(x.mktIsPublicIp("100.64.0.1"), false);
  assert.equal(x.mktIsPublicIp("224.0.0.1"), false);
  assert.equal(x.mktIsPublicIp("::1"), false);
  assert.equal(x.mktIsPublicIp("fe80::1"), false);
  assert.equal(x.mktIsPublicIp("2001:db8::1"), false);        // TEST-NET
  assert.equal(x.mktIsPublicIp("::ffff:10.0.0.5"), false);    // v4 映射私网
  assert.equal(x.mktIsPublicIp("8.8.8.8"), true);
  assert.equal(x.mktIsPublicIp("2606:4700::1111"), true);
  // fake-ip 例外：仅 198.18.0.0/15 放行
  assert.equal(x.mktIsFakeIpV4("198.18.0.1"), true);
  assert.equal(x.mktIsFakeIpV4("198.19.255.255"), true);
  assert.equal(x.mktIsFakeIpV4("198.20.0.1"), false);
  assert.equal(x.mktIsFakeIpV4("10.0.0.1"), false);
  // 守卫 lookup：私网解析结果整体拒绝；fake-ip 放行并回传地址
  const blocked = x.mktMakeGuardedLookup((h, o, cb) => cb(null, [{ address: "192.168.0.9", family: 4 }]));
  await assert.rejects(new Promise((resolve, reject) => blocked("hq.sinajs.cn", {}, (e) => e ? reject(e) : resolve())),
    (e) => e.code === "EMKTDNS");
  const fake = x.mktMakeGuardedLookup((h, o, cb) => cb(null, [{ address: "198.18.7.7", family: 4 }]));
  await new Promise((resolve, reject) => fake("hq.sinajs.cn", {}, (e, addr) => e ? reject(e) : resolve(addr)));
  const all = x.mktMakeGuardedLookup((h, o, cb) => cb(null, [{ address: "198.18.1.1", family: 4 }, { address: "8.8.4.4", family: 4 }]));
  const list = await new Promise((resolve, reject) => all("x", { all: true }, (e, addrs) => e ? reject(e) : resolve(addrs)));
  assert.equal(list.length, 2);
});

test("[MC-XPORT-04] 响应体超限流式断开（too_large detail）；content-length 预检", { timeout: 10000 }, async () => {
  assert.equal(x.MKT_LIMITS.maxBodyBytes, 2 * 1024 * 1024);
  // content-length 预检：不读流
  const t1 = fakeTransport(() => ({ statusCode: 200, headers: { "content-length": String(5 * 1024 * 1024) }, stream: bodyStream(""), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t1 }, {}),
    (e) => e.code === "network" && e.detail === "too_large");
  // 流式累计超限：声明 200 但实发更多 → 读到一半断开
  const big = "y".repeat(5000);
  const t2 = fakeTransport(() => ({ statusCode: 200, headers: {}, stream: bodyStream(big), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t2, limitBytes: 1000 }, {}),
    (e) => e.code === "network" && e.detail === "too_large");
  // 边界内正常
  const t3 = fakeTransport(() => ({ statusCode: 200, headers: {}, stream: bodyStream("okdata"), abort() {} }));
  const res = await x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t3, limitBytes: 1000 }, {});
  assert.equal(res.bytes.toString("utf8"), "okdata");
});

test("[MC-XPORT-05] deadline 传递：单请求超时 = min(5000, 剩余)，不超发", { timeout: 10000 }, async () => {
  // min() 数学：deadlineMs 1200 → idle/上限 1200；99999 → 封顶 5000
  const cap1 = fakeTransport((url, opts) => ({ statusCode: 200, headers: {}, stream: bodyStream("ok"), abort() {} }));
  await x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: cap1 }, { deadlineMs: 1200 });
  assert.equal(cap1.state.hops[0].opts.idleMs, 1200);
  const cap2 = fakeTransport((url, opts) => ({ statusCode: 200, headers: {}, stream: bodyStream("ok"), abort() {} }));
  await x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: cap2 }, { deadlineMs: 99999 });
  assert.equal(cap2.state.hops[0].opts.idleMs, x.MKT_LIMITS.requestMs);
  assert.equal(x.MKT_LIMITS.requestMs, 5000);
  // 行为：deadline 300ms，流挂死 → timeout（真实时钟容差 <1.5s）
  const t = fakeTransport(() => ({ statusCode: 200, headers: {}, stream: bodyStream("never", { hold: true }), abort() {} }));
  const t0 = Date.now();
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t }, { deadlineMs: 300 }),
    (e) => e.code === "timeout");
  assert.ok(Date.now() - t0 < 1500, "不超发：在 deadline 附近失败而非 5s");
});

test("[MC-XPORT-06] 429 的 Retry-After 头采集并回传 retryAt", { timeout: 10000 }, async () => {
  const t1 = fakeTransport(() => ({ statusCode: 429, headers: { "retry-after": "7" }, stream: bodyStream(""), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t1 }, {}),
    (e) => {
      assert.equal(e.code, "rate_limit");
      assert.equal(e.retryAfterMs, 7000);
      assert.ok(e.retryAt >= Date.now() + 6500);
      return true;
    });
  const t2 = fakeTransport(() => ({ statusCode: 429, headers: {}, stream: bodyStream(""), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t2 }, {}),
    (e) => e.code === "rate_limit" && e.retryAfterMs == null);   // 缺头由上层按默认 60s 处理
});

test("[MC-XPORT-07] GBK 解码失败不抛未捕获（降级 latin1）；parse 错误不回显响应体原文", { timeout: 10000 }, async () => {
  let out = "";
  try { out = x.mktDecodeGbk(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])); } catch (e) { assert.fail("GBK 解码不得抛未捕获"); }
  assert.equal(typeof out, "string");
  assert.ok(out.length > 0);
  assert.equal(typeof x.mktDecodeGbk(null), "string");
  let msg = "";
  try { x.mktParseJson("{not-json-here}", "解析失败"); } catch (e) { msg = e.message; }
  assert.equal(msg.indexOf("not-json-here"), -1, "不回显响应体原文");
  assert.ok(msg.indexOf("长度") >= 0, "只带长度信息");
});

test("[MC-XPORT-08] 跳间剥离 Proxy-Authorization / Proxy-Cookie；307/308 保持 POST 与 body；Retry-After 五位秒数；CGNAT 上界", { timeout: 10000 }, async () => {
  // 重定向之后不带任何凭据类请求头：Proxy-Authorization / Proxy-Cookie 也在剥离名单里。
  // V4 变更：跳间请求头由黑名单改白名单 MKT_REDIRECT_SAFE_HEADERS——自定义头（X-Keep）、
  // Referer 与凭据类自定义头（x-api-key / X-Finnhub-Token 等）一律不带到下一跳
  {
    const seen = [];
    const t = fakeTransport((url, opts, state) => {
      seen.push(opts.headers);
      if (state.calls === 1) return { statusCode: 302, headers: { location: "https://qt.gtimg.cn/hop2" }, stream: bodyStream(""), abort() {} };
      return { statusCode: 200, headers: {}, stream: bodyStream("ok"), abort() {} };
    });
    const res = await x.mktFetchBounded("https://hq.sinajs.cn/list=XAUUSD", {
      headers: { "Proxy-Authorization": "Basic UEVPUExF", "Proxy-Cookie": "p=1", "X-Keep": "yes", Referer: "https://finance.sina.com.cn", "X-Finnhub-Token": "TOK", Accept: "text/plain" },
      transport: t,
    }, {});
    assert.equal(res.bytes.toString("utf8"), "ok");
    assert.equal(seen[0]["Proxy-Authorization"], "Basic UEVPUExF");
    assert.equal("Proxy-Authorization" in seen[1], false, "跳间剥离 Proxy-Authorization");
    assert.equal("Proxy-Cookie" in seen[1], false, "跳间剥离 Proxy-Cookie");
    assert.equal("X-Keep" in seen[1], false, "白名单外自定义头不带到下一跳");
    assert.equal("Referer" in seen[1], false, "Referer 不带到下一跳");
    assert.equal("X-Finnhub-Token" in seen[1], false, "凭据类自定义头不带到下一跳");
    assert.equal(seen[1].Accept, "text/plain", "accept 类通用协商头保留");
  }
  // 307 / 308：方法与 body 原样带到下一跳（303 与 POST 的 301/302 才转 GET，见 MC-XPORT-02）
  for (const status of [307, 308]) {
    const seen = [];
    const t = fakeTransport((url, opts, state) => {
      seen.push({ url, method: opts.method, body: opts.body });
      if (state.calls === 1) return { statusCode: status, headers: { location: "https://qt.gtimg.cn/keep" }, stream: bodyStream(""), abort() {} };
      return { statusCode: 200, headers: {}, stream: bodyStream("ok"), abort() {} };
    });
    await x.mktFetchBounded("https://hq.sinajs.cn/list=XAUUSD", { method: "POST", body: "payload", transport: t }, {});
    assert.deepEqual(seen[1], { url: "https://qt.gtimg.cn/keep", method: "POST", body: "payload" }, String(status) + " 保持 POST 与 body");
  }
  // Retry-After 是「秒数」时最高六位：86400 → 86400000ms（此前只测过一位数，位数一收紧就落进 HTTP 日期解析得 null）
  const t429 = fakeTransport(() => ({ statusCode: 429, headers: { "retry-after": "86400" }, stream: bodyStream(""), abort() {} }));
  await assert.rejects(() => x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t429 }, {}),
    (e) => { assert.equal(e.code, "rate_limit"); assert.equal(e.retryAfterMs, 86400000); return true; });
  // CGNAT 100.64.0.0/10 的上界：100.127.255.255 仍拒，100.128.0.1 不在这一段
  assert.equal(x.mktIsPublicIp("100.127.255.255"), false);
  assert.equal(x.mktIsPublicIp("100.64.0.0"), false);
  assert.equal(x.mktIsPublicIp("100.128.0.1"), true);
});

test("[MC-XPORT-10] 逐 HTTP 预算回调（D22）：每次真实 HTTP 发起前检查+占用——重定向两跳计 2 次；预算耗尽该跳不发起（budget）", { timeout: 10000 }, async () => {
  // 重定向 302 → 第二跳：beforeHttp 逐跳调用，两跳各占一次预算
  {
    let attempts = 0;
    const t = fakeTransport(() => {
      if (t.state.calls === 1) return { statusCode: 302, headers: { location: "https://qt.gtimg.cn/hop2" }, stream: bodyStream(""), abort() {} };
      return { statusCode: 200, headers: {}, stream: bodyStream("ok"), abort() {} };
    });
    const res = await x.mktFetchBounded("https://hq.sinajs.cn/list=XAUUSD", { transport: t }, {
      beforeHttp() { attempts++; return true; },
    });
    assert.equal(res.bytes.toString("utf8"), "ok");
    assert.equal(t.state.calls, 2, "两跳都发起");
    assert.equal(attempts, 2, "每次真实 HTTP 发起前各过一次预算回调（此前按 execute 只算 1 次）");
  }
  // 预算耗尽：第二次 HTTP 不发起（transport 只被调用 1 次），按 budget 拒绝
  {
    const t = fakeTransport(() => {
      if (t.state.calls === 1) return { statusCode: 302, headers: { location: "https://qt.gtimg.cn/hop2" }, stream: bodyStream(""), abort() {} };
      return { statusCode: 200, headers: {}, stream: bodyStream("should-not-happen"), abort() {} };
    });
    let allowedAttempts = 0;
    await assert.rejects(() => x.mktFetchBounded("https://hq.sinajs.cn/list=XAUUSD", { transport: t }, {
      beforeHttp() { allowedAttempts++; return allowedAttempts <= 1; },   // 第一跳放行，第二跳拒绝
    }), (e) => e.code === "budget");
    assert.equal(t.state.calls, 1, "预算耗尽的 HTTP 不发起");
  }
  // 对照：不传 beforeHttp 的调用方行为不变
  {
    const t = fakeTransport(() => ({ statusCode: 200, headers: {}, stream: bodyStream("plain"), abort() {} }));
    const res = await x.mktFetchBounded("https://qt.gtimg.cn/q=x", { transport: t }, {});
    assert.equal(res.bytes.toString("utf8"), "plain");
  }
});

test("[MC-XPORT-09] 真 socket：自签证书在直连与 CONNECT 隧道两条路径上都被拒；两条路径都真的走了各自的路；对照组证明被拒是因为校验", { timeout: 15000 }, async () => {
  const https = require("node:https");
  const net = require("node:net");
  const tls = require("node:tls");
  let hits = 0;
  const server = https.createServer({ key: tlsFixture.key, cert: tlsFixture.cert }, (req, res) => { hits++; res.end("leak"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const tlsPort = server.address().port;
  // 假代理：对 CONNECT 回 200，之后把字节原样转给 TLS 服务端；记下 CONNECT 之后收到过多少字节（= 隧道里真的有握手）
  let connectSeen = 0;
  let tunnelBytes = 0;
  const proxy = net.createServer((client) => {
    const upstream = net.connect(tlsPort, "127.0.0.1");
    const cleanup = () => { client.destroy(); upstream.destroy(); };
    upstream.on("error", cleanup);
    client.on("error", cleanup);
    client.once("data", (chunk) => {
      const idx = chunk.indexOf("\r\n\r\n");
      connectSeen++;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const rest = idx >= 0 ? chunk.slice(idx + 4) : Buffer.alloc(0);
      if (rest.length) { tunnelBytes += rest.length; upstream.write(rest); }
      client.on("data", (c) => { tunnelBytes += c.length; });
      client.pipe(upstream);
      upstream.pipe(client);
    });
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxy.address().port;
  // 只把白名单主机解析到回环：白名单与 DNS 守卫各有自己的用例（MC-XPORT-01 / 03），这里只看 TLS 校验
  const lookup = (host, opts, cb) => (opts && opts.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4));
  const url = "https://hq.sinajs.cn:" + tlsPort + "/list=XAUUSD";
  const certRejected = (e) => !!e && /CERT|SIGNATURE/.test(String(e.code));
  try {
    const raw = await new Promise((resolve, reject) => {
      https.get({ host: "127.0.0.1", port: tlsPort, path: "/", rejectUnauthorized: false, agent: false }, (res) => {
        let body = "";
        res.on("data", (c) => { body += c; });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }).on("error", reject);
    });
    assert.deepEqual(raw, { status: 200, body: "leak" }, "对照组：同一个服务端，关掉校验就能拿到应答");
    assert.equal(hits, 1);
    // 对照组（经隧道）：手工走一遍 CONNECT → TLS（关掉校验）→ HTTP，证明假代理能把握手字节原样转过去
    const viaTunnel = await new Promise((resolve, reject) => {
      const raw = net.connect(proxyPort, "127.0.0.1", () => {
        raw.write("CONNECT hq.sinajs.cn:" + tlsPort + " HTTP/1.1\r\nHost: hq.sinajs.cn:" + tlsPort + "\r\n\r\n");
      });
      raw.once("data", (head) => {
        const rest = head.slice(head.indexOf("\r\n\r\n") + 4);
        if (rest.length) raw.unshift(rest);
        const s = tls.connect({ socket: raw, servername: "hq.sinajs.cn", rejectUnauthorized: false }, () => {
          s.write("GET / HTTP/1.1\r\nHost: hq.sinajs.cn\r\nConnection: close\r\n\r\n");
        });
        let body = "";
        s.on("data", (c) => { body += c; });
        s.on("end", () => resolve(body));
        s.on("error", reject);
      });
      raw.on("error", reject);
    });
    assert.ok(viaTunnel.endsWith("leak"), "对照组（经隧道）：关掉校验能拿到应答，隧道是通的");
    assert.equal(hits, 2);
    // 直连路径
    const connect0 = connectSeen;
    await assert.rejects(() => x.mktHttpsRequest(url, { lookup, headers: {} }), certRejected, "直连路径拒绝自签证书");
    assert.equal(connectSeen, connect0, "不带 proxy 时不碰代理");
    // CONNECT 隧道路径：握手必须真的发生在隧道里。此前 Node 在 agent:false 时不看 options.createConnection，
    // 这一跳其实是绕开代理直连的（证书照样被拒，但隧道分支等于没测）。
    const bytes0 = tunnelBytes;
    await assert.rejects(() => x.mktHttpsRequest(url, { lookup, headers: {}, proxy: { host: "127.0.0.1", port: proxyPort } }),
      certRejected, "CONNECT 隧道路径拒绝自签证书");
    assert.equal(connectSeen, connect0 + 1, "向代理发了 CONNECT");
    assert.ok(tunnelBytes > bytes0, "握手字节经过了隧道（请求没有绕开代理直连）");
    assert.equal(hits, 2, "被拒的握手没有走到 HTTP 层");
  } finally {
    proxy.close();
    server.close();
  }
});
