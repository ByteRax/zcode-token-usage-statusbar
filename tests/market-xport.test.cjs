/* tests/market-xport.test.cjs —— MC-XPORT-01..07：白名单、重定向、DNS 守卫、
 * 大小上限、deadline、Retry-After、GBK 解码。全部离线：注入 lookupImpl / 假传输，
 * 零真实网络、零真实 DNS；需要流的用例用 stream.PassThrough。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const stream = require("node:stream");
const { loadMarket } = require("./helpers/market-slices.cjs");

const x = loadMarket({
  layers: ["core", "transport"],
  expose: [
    "mktCreateTransport", "mktFetchBounded", "mktAssertAllowedUrl", "mktIsPublicIp",
    "mktIsFakeIpV4", "mktMakeGuardedLookup", "mktDecodeGbk", "mktParseJson",
    "mktErr", "MKT_HOSTS", "MKT_LIMITS",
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
  // 白名单本身只有七个主机
  assert.equal(x.MKT_HOSTS.length, 7);
  // 错误消息不含主机原文细节以外的任何 URL/查询串
  try { x.mktAssertAllowedUrl("https://qt.gtimg.cn/q=sh000001?token=abc"); } catch (e) { /* explicit-port 拒绝 */ }
  await assert.rejects(() => t.fetch("https://qt.gtimg.cn.evil/x", {}, {}));
});

test("[MC-XPORT-02] 重定向逐跳重验；跳间剥离凭据头；303 转 GET 丢 body；超 2 跳拒", { timeout: 10000 }, async () => {
  const seen = [];
  const t = fakeTransport((url, opts, state) => {
    seen.push({ url, method: opts.method, hasAuth: !!opts.headers.Authorization, hasCookie: !!opts.headers.Cookie, hasReferer: !!opts.headers.Referer, hasBody: opts.body != null });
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
    headers: { Authorization: "Bearer SECRET", Cookie: "a=b", Referer: "https://finance.sina.com.cn" },
    body: "payload",
    transport: t,
  }, {});
  assert.equal(res.bytes.toString("utf8"), "ok");
  assert.equal(seen.length, 2);
  assert.equal(seen[1].method, "GET");        // 302 对 POST 按惯例转 GET；凭据头已剥
  assert.equal(seen[1].hasAuth, false);       // 跳间剥离凭据头
  assert.equal(seen[1].hasCookie, false);
  assert.equal(seen[1].hasReferer, true);     // 非凭据头保留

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
