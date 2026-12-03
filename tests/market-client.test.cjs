/* market-client.test.cjs（M01、M02、M22、M24、M25）——加载零副作用、构建一致性、
 * 凭据不外泄、stop 生命周期与命令行 smoke。除 M01/M25 的子进程外全程零联网；
 * 加载的是构建产物 market-client.cjs（不是分片）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("child_process");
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
