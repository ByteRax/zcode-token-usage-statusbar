/* market-client.test.cjs（M01、M02、M22、M24、M25）——加载零副作用、构建一致性、
 * 凭据不外泄、stop 生命周期与命令行 smoke。除 M01/M25 的子进程外全程零联网；
 * 加载的是构建产物 market-client.cjs（不是分片）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { PassThrough } = require("stream");
const mc = require("../market-client.cjs");
const I = mc._internals;

const ROOT = path.resolve(__dirname, "..");
const ARTIFACT = path.join(ROOT, "market-client.cjs");
const TOKEN = "sk-m22-token-abcdef0123456789";

function stubTransport(handlers) {
  const calls = [];
  async function transport(url, opts) {
    calls.push(url);
    const h = handlers(url, opts || {}, calls.length);
    if (!h) throw new Error("stub: unexpected url " + url);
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

/* ---------- M01 加载产物零副作用 ---------- */

test("M01: loading the artifact does zero fs/network/timer work", async () => {
  const script = `
const fsMod = require("fs");
const src = fsMod.readFileSync(${JSON.stringify(ARTIFACT)}, "utf8");   // 读取动作属于本探针，先于打点
const counts = { fs: 0, net: 0, timer: 0, require: [] };
for (const k of ["readFileSync", "writeFileSync", "appendFileSync", "existsSync", "statSync", "lstatSync",
  "readdirSync", "openSync", "readFile", "writeFile", "appendFile", "open", "createReadStream",
  "createWriteStream", "mkdirSync", "rmSync", "unlinkSync"]) {
  const orig = fsMod[k];
  if (typeof orig !== "function") continue;
  fsMod[k] = function (...a) { counts.fs++; return orig.apply(this, a); };
}
const netMod = require("net");
const origConnect = netMod.Socket.prototype.connect;
netMod.Socket.prototype.connect = function (...a) { counts.net++; return origConnect.apply(this, a); };
const httpMod = require("http");
const httpsMod = require("https");
for (const m of [httpMod, httpsMod]) {
  const origReq = m.request;
  m.request = function (...a) { counts.net++; return origReq.apply(this, a); };
}
const dnsMod = require("dns");
const origLookup = dnsMod.lookup;
dnsMod.lookup = function (...a) { counts.net++; return origLookup.apply(this, a); };
const g = globalThis;
for (const k of ["setTimeout", "setInterval", "setImmediate"]) {
  const orig = g[k];
  g[k] = function (...a) { counts.timer++; return orig.apply(this, a); };
}
const fakeRequire = (name) => {
  counts.require.push(name);
  if (name === "https") return httpsMod;
  if (name === "dns") return dnsMod;
  if (name === "net") return netMod;
  throw new Error("unexpected require " + name);
};
const mod = { exports: {} };
new Function("require", "module", "exports", "__filename", "__dirname", src)(
  fakeRequire, mod, mod.exports, ${JSON.stringify(ARTIFACT)}, ${JSON.stringify(path.dirname(ARTIFACT))});
const names = Object.keys(mod.exports);
console.log(JSON.stringify({ counts, names }));
`;
  const out = execFileSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30000 });
  const parsed = JSON.parse(out.trim().split("\n").pop());
  assert.strictEqual(parsed.counts.fs, 0, "加载期零文件读写");
  assert.strictEqual(parsed.counts.net, 0, "加载期零网络");
  assert.strictEqual(parsed.counts.timer, 0, "加载期零定时器");
  assert.deepStrictEqual(parsed.names, ["createMarketClient", "_internals"]);
  assert.deepStrictEqual(parsed.counts.require, ["https", "dns", "net"], "只允许内置传输依赖");
});

/* ---------- M02 构建一致性（进程内拼接对照，不依赖 shell） ---------- */

test("M02: artifact bytes equal in-process concatenation of shards", () => {
  const dir = path.join(ROOT, "src", "market");
  const partRe = /^[0-9]{2}-[A-Za-z0-9_-]+\.cjs$/;
  const parts = fs.readdirSync(dir).filter((n) => partRe.test(n)).sort();
  assert.ok(parts.length >= 7, "分片数量合理: " + parts.length);
  const chunks = [];
  for (const name of parts) {
    const data = fs.readFileSync(path.join(dir, name));
    assert.ok(data.length > 0, name + " 非空");
    assert.strictEqual(data[data.length - 1], 0x0a, name + " 以 LF 结尾");
    assert.ok(data.indexOf(Buffer.from("\r\n")) < 0, name + " 无 CRLF");
    chunks.push(data);
  }
  const expected = Buffer.concat(chunks);
  const actual = fs.readFileSync(ARTIFACT);
  assert.ok(expected.equals(actual), "market-client.cjs 与分片拼接逐字节一致");
  // 产物可加载且导出面正确（M01 之外的行为面）
  assert.strictEqual(typeof mc.createMarketClient, "function");
  assert.ok(mc._internals && typeof mc._internals.createSourceManager === "function");
});

/* ---------- M22 凭据只在内存 ---------- */

test("M22: token never appears in errors, sourcesInfo, snapshot or logs; sent only as header", async () => {
  const headers = [];
  const mcpSessions = [];
  const CALENDAR_INNER = JSON.stringify({
    status: 200, message: "ok",
    data: [{ pub_time: "2026-12-04 20:30", title: "美国当周初请", star: 3, affect_txt: "利多" }],
  });
  const handlers = (url, opts) => {
    if (url.indexOf("mcp.jin10.com") >= 0) {
      headers.push(String(opts.headers && opts.headers.Authorization));
      mcpSessions.push(Object.assign({}, opts.headers));
      let body;
      try { body = JSON.parse(opts.body); } catch (e) { return { statusCode: 400, body: "" }; }
      const wrap = (rpc) => (body.method === "notifications/initialized"
        ? ""
        : "event: message\ndata: " + JSON.stringify(rpc) + "\n\n");
      if (body.method === "initialize") {
        return { statusCode: 200, headers: { "mcp-session-id": "sess-m22" }, body: wrap({ jsonrpc: "2.0", id: body.id, result: {} }) };
      }
      if (body.method === "notifications/initialized") return { statusCode: 202, body: wrap({ jsonrpc: "2.0", method: "notifications/initialized" }) };
      if (body.method === "tools/call") {
        return {
          statusCode: 200,
          body: wrap({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: CALENDAR_INNER }], isError: false } }),
        };
      }
      return { statusCode: 400, body: "" };
    }
    if (url.indexOf("hq.sinajs.cn/list=hf_XAU") >= 0) {
      return { body: 'var hq="2650.35,2641.00,2650.35,2648.00,2655.80,2645.20,15:30:00,2641.00,2640.50,,,,2026-12-04,现货黄金";' };
    }
    return { statusCode: 500, body: "no" };
  };
  const stub = stubTransport(handlers);
  const logLines = [];
  const client = mc.createMarketClient({ apiKey: TOKEN, transport: stub, log: (...a) => logLines.push(a.join(" ")) });
  const res = await client.refreshQuotes(["XAUUSD"]);
  assert.strictEqual(res.ok.length, 1);
  await client.calendar();   // 建立金十会话（Token 作为 Authorization 头发出）
  assert.ok(headers.some((h) => h === "Bearer " + TOKEN), "Token 只作为 Authorization 头");
  assert.ok(mcpSessions.some((hs) => hs["Mcp-Session-Id"] === "sess-m22"), "后续请求回带会话头");
  // Token 不出现在任何导出数据与日志
  const surfaces = {
    sourcesInfo: JSON.stringify(client.sourcesInfo),
    snapshot: JSON.stringify(client.snapshot({ codes: ["XAUUSD"] })),
    logs: JSON.stringify(logLines),
  };
  for (const name of Object.keys(surfaces)) {
    assert.strictEqual(surfaces[name].indexOf(TOKEN), -1, name + " 不含 Token");
  }
  // 错误对象也不含 Token：quota 失败路径
  const failing = stubTransport((url) => (url.indexOf("mcp.jin10.com") >= 0
    ? {
      statusCode: 200, headers: { "mcp-session-id": "s" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ status: 500, message: "今日该工具调用次数已达上限" }) }], isError: false } }),
    }
    : { statusCode: 500, body: "no" }));
  const client2 = mc.createMarketClient({ apiKey: TOKEN, transport: failing });
  const errCode = await codeOfAsync(() => client2.refreshQuotes(["COPPER"]));
  assert.strictEqual(errCode, null);   // refreshQuotes 不抛，错误在 failed 里
  const snap2 = JSON.stringify(client2.snapshot({ codes: ["COPPER"] }));
  assert.strictEqual(snap2.indexOf(TOKEN), -1);
  assert.ok(snap2.indexOf("上限") >= 0, "额度错误语义保留");
});

/* ---------- M22b 上游回显 Token 的清洗 ---------- */

test("M22b: upstream-echoed token is scrubbed to sk-… in all outbound errors", async () => {
  const inner = JSON.stringify({ status: 500, message: "invalid key " + TOKEN });
  const mode = { kind: "init" };
  const stub = stubTransport((url, opts) => {
    if (url.indexOf("mcp.jin10.com") < 0) return { statusCode: 500, body: "no" };
    const body = JSON.parse(opts.body);
    const wrap = (rpc) => (body.method === "notifications/initialized" ? "" : JSON.stringify(rpc));
    if (body.method === "initialize") {
      if (mode.kind === "init") {
        return { statusCode: 200, headers: { "mcp-session-id": "s" }, body: wrap({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "auth failed for " + TOKEN } }) };
      }
      return { statusCode: 200, headers: { "mcp-session-id": "s" }, body: wrap({ jsonrpc: "2.0", id: body.id, result: {} }) };
    }
    if (body.method === "notifications/initialized") return { statusCode: 202, body: "" };
    if (body.method === "tools/call") {
      if (mode.kind === "rpc") {
        return { statusCode: 200, body: wrap({ jsonrpc: "2.0", id: body.id, error: { code: -32001, message: "call failed " + TOKEN } }) };
      }
      return { statusCode: 200, body: wrap({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: inner }], isError: false } }) };
    }
    return { statusCode: 400, body: "" };
  });
  /* 三处回显：initialize 的 error.message / tools/call 的 msg.error / payload.message */
  for (const kind of ["init", "rpc", "payload"]) {
    mode.kind = kind;
    const client = mc.createMarketClient({ apiKey: TOKEN, transport: stub });
    const res = await client.refreshQuotes(["COPPER"]);
    assert.strictEqual(res.failed.length, 1, kind + ": 走到金十并失败");
    const msg = res.failed[0].error || "";
    assert.strictEqual(msg.indexOf(TOKEN), -1, kind + " 错误不含 Token 原文");
    assert.ok(msg.indexOf("sk-…") >= 0, kind + " 错误含 sk-… 脱敏");
  }
});

/* ---------- M24 生命周期 ---------- */

test("M24: stop() aborts in-flight requests, is idempotent and leaves no pending handles", async () => {
  const stub = stubTransport((url) => {
    if (url.indexOf("web.ifzq.gtimg.cn") >= 0) return { hang: true };
    return { body: "x" };
  });
  const client = mc.createMarketClient({ transport: stub });
  const pending = client.kline("HSI", 60);
  await new Promise((r) => setImmediate(r));   // 让请求进入在途
  const stopP = client.stop();
  await assert.rejects(pending, (e) => e.code === "cancelled", "在途请求被中止");
  await stopP;
  await client.stop();   // 幂等
  // stop 之后的调用立即取消，不再发请求
  const callsBefore = stub.calls.length;
  assert.strictEqual(await codeOfAsync(() => client.kline("HSI", 60)), "cancelled");
  assert.strictEqual(stub.calls.length, callsBefore, "stop 后零请求");
  assert.strictEqual(await codeOfAsync(() => client.refreshQuotes(["XAUUSD"])), "cancelled");
});

/* ---------- M25 命令行 smoke ---------- */

test("M25: --smoke --mock exits 0 offline; output has quotes and no token", () => {
  const env = Object.assign({}, process.env, { JIN10_API_KEY: "", JIN10_MOCK: "" });
  const out = execFileSync(process.execPath, [ARTIFACT, "--smoke", "--mock"], { encoding: "utf8", timeout: 30000, env });
  assert.ok(out.indexOf("现货黄金") >= 0, "逐品种输出代码 名称 价格 涨跌% 源");
  assert.ok(out.indexOf("sina") >= 0, "带来源列");
  assert.ok(out.indexOf("sk-") === -1, "输出不含 Token");
  const json = execFileSync(process.execPath, [ARTIFACT, "--smoke", "--mock", "--json"], { encoding: "utf8", timeout: 30000, env });
  const parsed = JSON.parse(json);
  assert.strictEqual(parsed.ok.length, 6);
  assert.strictEqual(parsed.failed.length, 0);
  assert.strictEqual(parsed.mock, true, "JSON 顶层带 mock 标记");
});

/* ---------- M25b mock 提示行 ---------- */

test("M25b: --smoke --mock prints mock notice as first text line", () => {
  const env = Object.assign({}, process.env, { JIN10_API_KEY: "", JIN10_MOCK: "" });
  const out = execFileSync(process.execPath, [ARTIFACT, "--smoke", "--mock"], { encoding: "utf8", timeout: 30000, env });
  assert.ok(out.split("\n")[0].indexOf("mock") >= 0, "首行含 mock 提示");
});

/* ---------- setApiKey ---------- */

test("setApiKey rebuilds jin10 source and clears circuits and caches", async () => {
  const stub = stubTransport(() => ({ body: "x" }));
  const client = mc.createMarketClient({ transport: stub });   // 无凭据：不注册金十
  assert.strictEqual(client.sourcesInfo.some((s) => s.name === "jin10"), false);
  const on = client.setApiKey("sk-toggle");
  assert.strictEqual(on.hasJin10, true);
  assert.ok(client.sourcesInfo.some((s) => s.name === "jin10"));
  const off = client.setApiKey("");
  assert.strictEqual(off.hasJin10, false);
  assert.strictEqual(client.sourcesInfo.some((s) => s.name === "jin10"), false);
  // mock 模式下金十 mock 与凭据无关，换 Key 不移除
  const mockClient = mc.createMarketClient({ mock: true });
  assert.ok(mockClient.sourcesInfo.some((s) => s.name === "jin10"));
  mockClient.setApiKey("");
  assert.ok(mockClient.sourcesInfo.some((s) => s.name === "jin10"));
});

/* ---------- M22c 两层清洗各自独立生效 ---------- */

test("M22c: raw jin10 client and Jin10Source each scrub an echoed token on their own", async () => {
  const stub = stubTransport((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.method === "initialize") {
      return { statusCode: 200, headers: { "mcp-session-id": "s" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "auth failed for " + TOKEN } }) };
    }
    return { statusCode: 202, body: "" };
  });
  /* 第一层：裸客户端（不经 Jin10Source 的二次清洗） */
  const raw = I.mktJin10Create({ apiKey: TOKEN, transport: stub });
  const err = await raw.call("get_quote", { code: "COPPER" }).then(() => null, (e) => e);
  assert.ok(err, "裸客户端拒绝");
  assert.strictEqual(String(err.message).indexOf(TOKEN), -1, "第一层清洗后不含 Token 原文");
  assert.ok(String(err.message).indexOf("sk-…") >= 0, "第一层清洗为 sk-…");
  /* 第二层：Jin10Source 面对只会原样回显 Token 的客户端 */
  const echoClient = { call() { return Promise.reject(new Error("upstream said " + TOKEN)); }, reset() {}, close: async () => {} };
  const src = new I.Jin10Source({ apiKey: TOKEN, client: echoClient });
  const err2 = await src.quote("COPPER").then(() => null, (e) => e);
  assert.ok(err2, "Jin10Source 拒绝");
  assert.strictEqual(String(err2.message).indexOf(TOKEN), -1, "第二层清洗后不含 Token 原文");
  assert.ok(String(err2.message).indexOf("sk-…") >= 0, "第二层清洗为 sk-…");
});

/* ---------- M25c 全失败退出码 ---------- */

test("M25c: --smoke exits 2 when every source fails (mock down)", () => {
  const env = Object.assign({}, process.env, { JIN10_API_KEY: "", JIN10_MOCK: "down" });
  const r = spawnSync(process.execPath, [ARTIFACT, "--smoke", "--json"], { encoding: "utf8", timeout: 30000, env });
  assert.strictEqual(r.status, 2, "全失败退出码 2");
  const parsed = JSON.parse(r.stdout);
  assert.strictEqual(parsed.ok.length, 0);
  assert.strictEqual(parsed.failed.length, 6);
  assert.strictEqual(parsed.mock, true);
});

/* ---------- M26 setApiKey 的在途中止与代际守卫 ---------- */

function hsiMinuteBody(rows) {
  const data = [];
  for (let i = 0; i < rows; i++) {
    data.push("09" + String(30 + i).padStart(2, "0") + " " + (19800 + i * 0.1).toFixed(2) + " " + (100 + i));
  }
  return JSON.stringify({ code: 0, data: { hkHSI: { data: { date: "20261204", data }, qt: { hkHSI: [] } } } });
}

/* 挂起传输：park 模式把完整响应压到 abort 之后才交付（模拟「迟到」数据）；open 模式直接返回 */
function lateTransport(getBody) {
  const calls = [];
  let mode = "park";
  const deliver = () => {
    const stream = new PassThrough();
    stream.end(getBody());
    return { statusCode: 200, headers: {}, stream, abort() {} };
  };
  const transport = (url, opts) => {
    calls.push(url);
    if (mode === "open" || !opts.signal) return Promise.resolve(deliver());
    return new Promise((resolve) => {
      const onAbort = () => resolve(deliver());
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  transport.calls = calls;
  transport.setMode = (m) => { mode = m; };
  return transport;
}

test("M26: setApiKey aborts in-flight work (cancelled), closes the old manager and keeps the snapshot clean", { timeout: 10000 }, async () => {
  const body = hsiMinuteBody(5);
  const origClose = I.Jin10Source.prototype.close;
  let closeCalls = 0;
  I.Jin10Source.prototype.close = function () { closeCalls++; return origClose.call(this); };
  try {
    const transport = lateTransport(() => body);
    const client = mc.createMarketClient({ apiKey: "sk-m26", transport });
    const pending = client.kline("HSI", 60);          // 挂在 park 模式的传输上
    await new Promise((r) => setImmediate(r));        // 让请求进入在途
    assert.strictEqual(transport.calls.length, 1);
    client.setApiKey("sk-m26-2");                     // 旧代作废：中止在途 + 失效写回 + 关旧 manager
    await assert.rejects(pending, (e) => e.code === "cancelled", "旧在途请求以 cancelled 结束");
    /* 迟到的完整响应虽已交付，但旧代写回被丢弃：快照里仍是 pending */
    const snap = client.snapshot({ codes: ["HSI"] });
    assert.deepStrictEqual(snap.quotes, [{ code: "HSI", name: "恒生指数", pending: true }]);
    assert.ok(closeCalls >= 1, "旧 manager 的 closeAll 关闭了金十源");
    // 新代正常工作：数据写入新缓存（TTL 内第二次调用命中缓存、不再发请求）
    transport.setMode("open");
    const fresh = await client.kline("HSI", 60);
    assert.strictEqual(fresh.bars.length, 5);
    assert.strictEqual(fresh.stale, false);
    const callsBeforeTtl = transport.calls.length;
    await client.kline("HSI", 60);
    assert.strictEqual(transport.calls.length, callsBeforeTtl, "新代写回成功：TTL 内命中缓存");
  } finally {
    I.Jin10Source.prototype.close = origClose;
  }
});

/* ---------- M26b 被 setApiKey 取消的旧一轮报价不污染新状态 ---------- */

test("M26b: a refresh cancelled by setApiKey reports failure and leaves the new state untouched", { timeout: 10000 }, async () => {
  const transport = lateTransport(() => 'var hq_str_hf_XAU="2650.35,,,,,,,2641.00,,2026-12-04,15:30:00",');
  const client = mc.createMarketClient({ transport });
  const pending = client.refreshQuotes(["XAUUSD"]);   // 挂在 park 模式的传输上
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(transport.calls.length, 1);
  client.setApiKey("");                                // 中止在途：旧一轮以 cancelled 结束
  const round = await pending;
  assert.deepStrictEqual(round.ok, []);
  assert.strictEqual(round.failed.length, 1);
  const snap = client.snapshot({ codes: ["XAUUSD"] });
  assert.strictEqual(snap.error, null, "旧一轮的取消错误不写入新状态");
  assert.deepStrictEqual(snap.quotes, [{ code: "XAUUSD", name: "现货黄金", pending: true }]);
  await client.stop();
});

/* ---------- M17g 旧代在途结算不误删新代的合并键 ---------- */

test("M17g: a stale in-flight promise does not delete the new generation's merge key", { timeout: 10000 }, async () => {
  const gates = [];
  const calls = [];
  const transport = (url) => {
    calls.push(url);
    return new Promise((resolve) => {
      gates.push(() => {
        const stream = new PassThrough();
        stream.end('var hq_str_hf_XAU="2650.35,,,,,,,2641.00,,2026-12-04,15:30:00",');
        resolve({ statusCode: 200, headers: {}, stream, abort() {} });
      });
    });
  };
  const client = mc.createMarketClient({ transport });
  const tick = () => new Promise((r) => setImmediate(r));
  const stale = client.refreshQuotes(["XAUUSD"]);   // 旧代：停在闸门上（传输不理会中止）
  await tick();
  client.setApiKey("");                              // 中止旧代并清空合并表
  const fresh = client.refreshQuotes(["XAUUSD"]);   // 新代：同一合并键的新请求
  await tick();
  assert.strictEqual(calls.length, 2);
  gates[0]();                                        // 旧代迟到结算：已被中止 → cancelled
  const staleRound = await stale;
  assert.strictEqual(staleRound.ok.length, 0);
  const joined = client.refreshQuotes(["XAUUSD"]);  // 并入仍在途的新代请求，不另发请求
  await tick();
  assert.strictEqual(calls.length, 2, "新代的合并键没有被旧代结算误删");
  gates[1]();
  const freshRound = await fresh;
  await joined;
  assert.strictEqual(freshRound.ok.length, 1);
  const snap = client.snapshot({ codes: ["XAUUSD"] });
  assert.strictEqual(snap.quotes[0].price, 2650.35);
  await client.stop();
});

/* ---------- M22d 响应体解析失败的消息同样清洗 ---------- */

test("M22d: a malformed-JSON initialize response echoing the token is scrubbed by the raw client", { timeout: 10000 }, async () => {
  /* 以 { 开头但不是合法 JSON：错误消息会带响应体前 120 字符，必须清洗 */
  const stub = stubTransport(() => ({ statusCode: 200, headers: { "mcp-session-id": "s" }, body: '{"jsonrpc":"2.0","id":1,"echo":"' + TOKEN + '"' }));
  const raw = I.mktJin10Create({ apiKey: TOKEN, transport: stub });
  const err = await raw.call("get_quote", { code: "COPPER" }).then(() => null, (e) => e);
  assert.ok(err, "裸客户端拒绝");
  assert.strictEqual(String(err.message).indexOf(TOKEN), -1, "解析错误消息不含 Token 原文");
  assert.ok(String(err.message).indexOf("sk-…") >= 0, "解析错误清洗为 sk-…");
});

/* ---------- M26c 旧代迟到的额度结算不挂回新状态 ---------- */

const JIN10_QUOTA_TEXT = "MCP error -32000: 今日该工具调用次数已达上限，请明日再试";

test("M26c: a quota settlement that lands after setApiKey does not attach to the new state", { timeout: 10000 }, async () => {
  let leaked = 0;
  let quotaRounds = 0;
  /* 额度错误在响应体读完（end 事件）之后才结算。让换 Key 落在 end 之后的第 n 个微任务间隙：
   * 从读完到结算之间的任何间隙里换 Key，旧代的额度提示都不得留给新代。 */
  for (let n = 0; n < 12; n++) {
    let client;
    const transport = async (url, opts) => {
      const body = JSON.parse(opts.body);
      const stream = new PassThrough();
      const done = (statusCode, headers) => ({ statusCode, headers: headers || {}, stream, abort() {} });
      if (body.method === "initialize") {
        stream.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "jin10", version: "1" } } }));
        return done(200, { "mcp-session-id": "s" });
      }
      if (body.method === "notifications/initialized") { stream.end(""); return done(202); }
      /* tools/call 的额度错误：到宏任务里才交付，并在 end 事件之后的第 n 个微任务间隙换 Key */
      setImmediate(() => {
        stream.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: JIN10_QUOTA_TEXT } }));
        stream.once("end", () => {
          let hops = n;   // 用局部副本倒数：不能动外层循环变量
          const step = () => { if (hops-- > 0) Promise.resolve().then(step); else client.setApiKey("sk-new"); };
          step();
        });
      });
      return done(200);
    };
    client = mc.createMarketClient({ apiKey: "sk-old", transport });
    const round = await client.refreshQuotes(["COPPER"]);   // COPPER 只有金十支持
    if (/上限/.test(round.failed[0] ? round.failed[0].error : "")) quotaRounds++;
    if (client.snapshot().quota) leaked++;
    await client.stop();
  }
  assert.strictEqual(quotaRounds, 12, "对照：旧一轮报价以额度错误结束，换 Key 落在响应体读完之后");
  assert.strictEqual(leaked, 0, "旧代迟到的额度结算不得挂回新状态");
});

/* ---------- M26d 旧代的失败不把新代缓存当自己的旧缓存 ---------- */

/* 首个请求停在「响应头已到、响应体未结束」且不理会中止（真实传输里中止可能落在响应体中途）；
 * 之后的请求交给 respond 正常应答。failFirst() 让首个请求以非 cancelled 的网络错误结束。 */
function parkedFirstTransport(respond) {
  let first = true;
  let failFirst = null;
  const transport = async (url, opts) => {
    if (first) {
      first = false;
      const stream = new PassThrough();
      failFirst = () => stream.destroy();
      return { statusCode: 200, headers: {}, stream, abort() {} };
    }
    const res = await respond(url, opts);
    const stream = new PassThrough();
    stream.end(res.body);
    return { statusCode: res.statusCode || 200, headers: res.headers || {}, stream, abort() {} };
  };
  transport.failFirst = () => { if (failFirst) failFirst(); };
  return transport;
}

test("M26d: a stale failure does not serve the new generation's calendar or flash cache", { timeout: 10000 }, async () => {
  const tick = () => new Promise((r) => setImmediate(r));
  /* 日历：旧代停在金十 initialize；新代完整取到一天的事件并写入缓存；旧代随后以网络错误失败 */
  {
    const transport = parkedFirstTransport((url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.method === "initialize") return { headers: { "mcp-session-id": "s-new" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "jin10", version: "1" } } }) };
      if (body.method === "notifications/initialized") return { statusCode: 202, body: "" };
      const inner = { status: 200, message: "ok", data: [{ pub_time: "2026-12-04 20:30", title: "新代事件", star: 4 }] };
      return { body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify(inner) }], isError: false } }) };
    });
    const client = mc.createMarketClient({ apiKey: "sk-a", transport });
    const stale = client.calendar();
    await tick();
    client.setApiKey("sk-b");
    assert.strictEqual((await client.calendar()).events.length, 1, "新代日历写入缓存");
    transport.failFirst();
    const late = await stale;
    assert.strictEqual(late.degraded, true, "旧代的失败按降级返回，不借用新代日历");
    assert.strictEqual(late.events.length, 0);
    assert.strictEqual((await client.calendar()).events.length, 1, "新代缓存不受影响");
    await client.stop();
  }
  /* 快讯：旧代停在东方财富首屏；新代取到一页；旧代随后失败 */
  {
    const page = JSON.stringify({ code: "1", message: "ok", data: { fastNewsList: [{ showTime: "2026-12-04 09:30:00", summary: "新代快讯" }], sortEnd: "1" } });
    const transport = parkedFirstTransport(() => ({ body: page }));
    const client = mc.createMarketClient({ transport });
    const stale = client.flash();
    await tick();
    client.setApiKey("");
    assert.strictEqual((await client.flash()).items.length, 1, "新代快讯写入缓存");
    transport.failFirst();
    const late = await stale;
    assert.strictEqual(late.degraded, true, "旧代的失败按降级返回，不借用新代快讯");
    assert.strictEqual(late.items.length, 0);
    await client.stop();
  }
});

/* ---------- M26e 旧代迟到的成功不写进新状态 ---------- */

/* 带钩子的传输：respond 返回 { hook: true } 的那次请求，响应体到宏任务里才交付，
 * 并在它的 end 事件之后立刻调用 onEnd()——把换 Key 精确落在「响应体读完、结算之前」的窗口里。 */
function hookedTransport(respond, onEnd) {
  const transport = async (url, opts) => {
    const res = await respond(url, opts);
    const stream = new PassThrough();
    if (res.hook) setImmediate(() => { stream.end(res.body); stream.once("end", onEnd); });
    else stream.end(res.body);
    return { statusCode: res.statusCode || 200, headers: res.headers || {}, stream, abort() {} };
  };
  return transport;
}

/* 金十成功应答：握手 + tools/call。toolImpl(工具名, 第几次 tools/call) 返回 { data, hook? } */
function jin10OkRespond(toolImpl) {
  let n = 0;
  return (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.method === "initialize") {
      return { headers: { "mcp-session-id": "s" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "jin10", version: "1" } } }) };
    }
    if (body.method === "notifications/initialized") return { statusCode: 202, body: "" };
    n++;
    const out = toolImpl(body.params.name, n);
    return {
      hook: !!out.hook,
      body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ status: 200, message: "ok", data: out.data }) }], isError: false } }),
    };
  };
}

test("M26e: a late success from the old generation never lands in the new state", { timeout: 10000 }, async () => {
  /* 日历：旧代响应体读完的瞬间换 Key，随后迟到成功——不得写进新代缓存 */
  {
    let client;
    const respond = jin10OkRespond((name, n) => ({ data: [{ pub_time: "2026-12-04 20:30", title: n === 1 ? "旧代事件" : "新代事件", star: 4 }], hook: n === 1 }));
    client = mc.createMarketClient({ apiKey: "sk-a", transport: hookedTransport(respond, () => client.setApiKey("sk-b")) });
    const stale = await client.calendar();
    assert.strictEqual(stale.events[0].title, "旧代事件", "旧代调用拿到的是自己的数据");
    assert.strictEqual((await client.calendar()).events[0].title, "新代事件", "旧代迟到的成功没有写进新代日历缓存");
    await client.stop();
  }
  /* 报价（COPPER 只有金十支持）：迟到成功按 cancelled 记为失败，不报 ok */
  {
    let client;
    const respond = jin10OkRespond((name, n) => ({ data: { code: "COPPER", name: "COPPER", open: "100", high: "130", low: "90", close: n === 1 ? "111" : "222", ups_price: "1", ups_percent: "1", volume: "1000", time: "2026-12-04 15:30" }, hook: n === 1 }));
    client = mc.createMarketClient({ apiKey: "sk-a", transport: hookedTransport(respond, () => client.setApiKey("sk-b")) });
    const staleQ = await client.refreshQuotes(["COPPER"]);
    assert.strictEqual(staleQ.ok.length, 0, "旧代迟到的报价成功不报 ok");
    assert.strictEqual(staleQ.failed.length, 1);
    assert.strictEqual(client.snapshot({ codes: ["COPPER"] }).quotes[0].pending, true, "旧代报价没有写进新状态");
    await client.stop();
  }
  /* 分钟线：旧代调用拿到自己的数据，但不写进新代缓存 */
  {
    let client;
    const respond = jin10OkRespond((name, n) => ({ data: { code: "COPPER", name: "COPPER", klines: [{ time: 1767000000, open: "100", high: "130", low: "90", close: n === 1 ? "111" : "222", volume: "10" }] }, hook: n === 1 }));
    client = mc.createMarketClient({ apiKey: "sk-a", transport: hookedTransport(respond, () => client.setApiKey("sk-b")) });
    assert.strictEqual((await client.kline("COPPER", 60)).bars[0].close, 111, "旧代调用拿到的是自己的数据");
    assert.strictEqual((await client.kline("COPPER", 60)).bars[0].close, 222, "旧代迟到的分钟线没有写进新代缓存");
    await client.stop();
  }
  /* 快讯（东方财富）：迟到成功以 cancelled 结束，不把新代数据当自己的成功返回 */
  {
    let client;
    let n = 0;
    const respond = () => {
      n++;
      return { hook: n === 1, body: JSON.stringify({ code: "1", message: "ok", data: { fastNewsList: [{ showTime: "2026-12-04 09:30:00", summary: n === 1 ? "旧代快讯" : "新代快讯" }], sortEnd: "1" } }) };
    };
    client = mc.createMarketClient({ transport: hookedTransport(respond, () => client.setApiKey("")) });
    await assert.rejects(client.flash(), (e) => e.code === "cancelled", "旧代迟到的快讯成功以 cancelled 结束");
    const freshF = await client.flash();
    assert.strictEqual(freshF.items[0].content, "新代快讯", "旧代迟到的快讯没有写进新代缓存");
    await client.stop();
  }
});

/* ---------- M26f 旧代的失败不把新代的新鲜报价标成 stale ---------- */

test("M26f: a stale failure does not mark the new generation's fresh quote as stale", { timeout: 10000 }, async () => {
  const transport = parkedFirstTransport(() => ({ body: 'var hq_str_hf_XAU="2650.35,,,,,,,2641.00,,2026-12-04,15:30:00",' }));
  const client = mc.createMarketClient({ transport });
  const stale = client.refreshQuotes(["XAUUSD"]);
  await new Promise((r) => setImmediate(r));
  client.setApiKey("");
  const fresh = await client.refreshQuotes(["XAUUSD"]);   // 新代取到新鲜报价
  assert.strictEqual(fresh.ok.length, 1);
  transport.failFirst();                                  // 旧代此刻才失败
  await stale;
  const snap = client.snapshot({ codes: ["XAUUSD"] });
  assert.strictEqual(snap.quotes[0].stale, false, "新代的新鲜报价不被旧代失败标成 stale");
  assert.strictEqual(snap.error, null, "旧代的失败错误也不写入新状态");
  await client.stop();
});
