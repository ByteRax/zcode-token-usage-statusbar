// ===== market-gateway.test.cjs · MC-GW：握手、权限、帧上限、代际、快拒绝 =====
// 依据总纲 §8：MC-GW 对应门禁 G03 G10。真实 net + 临时目录（macOS 为真实 UDS），
// 桩来自 tests/helpers/market-gw-load.cjs；每个用例 { timeout: 15000 }，清理在 finally。

"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const { loadMarketGw, MARKET_GW_ROOT } = require("./helpers/market-gw-load.cjs");

const gw = loadMarketGw();
const I = gw.internals;

// 行情引擎本阶段只在 POSIX 上运行（specs/market-architecture.md §5.8）：Windows 上整份用例不适用，
// 显式跳过并写明原因（不留静默通过的空用例）。
const POSIX_ONLY = process.platform === "win32" && "行情引擎本阶段不在 Windows 上运行（specs/market-architecture.md §5.8）";


const AUTH_OK = "3f2a9c1e5b7d40618c2e4a6b8d0f1234abcd5678ef9012345678abcdef123456";

function tmpdir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mcgw-" + label + "-"));
}

function silentLog() {
  return { info() {}, warn() {}, error() {} };
}

// 造一个桩 service（登记表为空：网关测试不允许任何真实上游语义）
function makeService(scripts) {
  gw.stubs.serviceScript = scripts || {};
  return I.mktCreateService({
    now: Date.now,
    transport() {
      throw new Error("gateway tests must not touch transport");
    },
    registry: { instruments: [], providers: [], routes: {} },
    log: silentLog(),
    onEvent() {},
  });
}

function makeGateway(dir, service, overrides) {
  return I.mktCreateGateway(
    Object.assign(
      {
        service,
        auth: AUTH_OK,
        endpoint: path.join(dir, "gw.sock"),
        log: silentLog(),
        now: Date.now,
        instanceId: "owner-inst-1",
        getGeneration: () => 7,
      },
      overrides || {}
    )
  );
}

function rawConnect(endpoint) {
  return new Promise((resolve, reject) => {
    const s = net.connect(endpoint);
    s.on("connect", () => resolve(s));
    s.on("error", reject);
  });
}

function sendJson(sock, obj) {
  sock.write(I.mktGwEncodeLine(obj));
}

function handshake(sock, overrides) {
  const msg = Object.assign({ v: 1, auth: AUTH_OK, role: "peer", instanceId: "client-1" }, overrides || {});
  sendJson(sock, msg);
}

function readLine(sock, timeoutMs) {
  const limit = timeoutMs || 3000;
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("readLine timeout"));
    }, limit);
    if (typeof timer.unref === "function") timer.unref();
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf(0x0a);
      if (idx === -1) return;
      cleanup();
      try {
        resolve(JSON.parse(buf.slice(0, idx).toString("utf8")));
      } catch (e) {
        reject(e);
      }
    };
    const onClose = () => {
      cleanup();
      reject(new Error("closed before line"));
    };
    const onErr = (e) => {
      cleanup();
      reject(e);
    };
    function cleanup() {
      clearTimeout(timer);
      sock.off("data", onData);
      sock.off("close", onClose);
      sock.off("error", onErr);
    }
    sock.on("data", onData);
    sock.on("close", onClose);
    sock.on("error", onErr);
  });
}

function waitClosed(sock, timeoutMs) {
  return new Promise((resolve) => {
    if (sock.destroyed || !sock.readable) return resolve();
    const t = setTimeout(done, timeoutMs || 3000);
    function done() {
      clearTimeout(t);
      sock.off("close", done);
      resolve();
    }
    sock.on("close", done);
  });
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function serverHandleCount() {
  if (typeof process.getActiveResourcesInfo !== "function") return -1;
  return process.getActiveResourcesInfo().filter((k) => k === "ListenSocket" || k === "TCPSocketWrap" || k === "TCPSocket").length;
}

test("桩装载器契约：market-gw-load.cjs 桩里的 mktIsOwn 与 core 逐字同规（查表取值，false 也是命中）", () => {
  const fnBody = (src, label) => {
    const at = src.indexOf("function mktIsOwn(table, key) {");
    assert.ok(at >= 0, label + " 里找不到 mktIsOwn");
    // 只归一空白与引号风格（桩源码是字符串数组，只能用单引号）；语义差异一个字符都不放过
    return src.slice(at, src.indexOf("}", at)).replace(/\s+/g, "").replace(/'/g, '"');
  };
  const helper = fs.readFileSync(path.join(__dirname, "helpers", "market-gw-load.cjs"), "utf8");
  const core = fs.readFileSync(path.join(MARKET_GW_ROOT, "src", "market", "core", "00-const.cjs"), "utf8");
  assert.equal(fnBody(helper, "桩装载器"), fnBody(core, "core"), "桩的 mktIsOwn 语义漂了：布尔桩会盖住「false 值补丁被忽略」这类缺陷");
  assert.strictEqual(I.mktIsOwn({ enabled: false }, "enabled"), false);
  assert.strictEqual(I.mktIsOwn({}, "enabled"), undefined);
  assert.strictEqual(I.mktIsOwn(null, "x"), undefined);
});

// ---------- MC-GW ----------

test("[MC-GW-01] 握手成功并回代际与 instanceId，health 请求可用", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw01");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, {});
    const hs = await readLine(sock);
    assert.strictEqual(hs.v, 1);
    assert.strictEqual(hs.ok, true);
    assert.strictEqual(hs.generation, 7);
    assert.strictEqual(hs.instanceId, "owner-inst-1");
    sendJson(sock, { id: "h1", generation: 7, action: "health" });
    const reply = await readLine(sock);
    assert.strictEqual(reply.id, "h1");
    assert.strictEqual(reply.generation, 7);
    assert.strictEqual(reply.result.role, "owner");
    assert.ok(!("error" in reply) || reply.error === null);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-02] 认证材料错误 → unauthorized 并关闭", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw02");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, { auth: "0".repeat(64) });
    const hs = await readLine(sock);
    assert.strictEqual(hs.ok, false);
    assert.strictEqual(hs.error, "unauthorized");
    await waitClosed(sock, 2000);
    assert.ok(sock.destroyed, "socket should be closed after unauthorized");
    assert.ok(g.stats().unauthorized >= 1);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-03] 协议版本不符 → bad_version", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw03");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, { v: 2 });
    const hs = await readLine(sock);
    assert.strictEqual(hs.ok, false);
    assert.strictEqual(hs.error, "bad_version");
    await waitClosed(sock, 2000);
    assert.ok(g.stats().bad_version >= 1);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-04] mcp 角色：不能用租约（按 0 处理）、只能查限定能力、受 mcpEnabled 门控", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw04");
  const service = makeService({
    query: { data: { ok: true }, error: null, quality: { status: "ok", freshness: "live" } },
  });
  const g = makeGateway(dir, service);
  let sock = null;
  let sock2 = null;
  let sock3 = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, { role: "mcp" });
    await readLine(sock);
    // 允许的能力 + 试图带租约 → 租约被剥成 0
    sendJson(sock, { id: "m1", generation: 7, action: "query", query: { capability: "quote.latest" }, leaseMs: 5000 });
    const r1 = await readLine(sock);
    assert.strictEqual(r1.result.data.ok, true);
    const qCall = service.calls.find((c) => c[0] === "query");
    assert.ok(qCall, "service.query should be called");
    assert.strictEqual(qCall[2].leaseMs, 0, "mcp leaseMs must be treated as 0");
    await waitClosed(sock, 2000);
    // 能力子集之外 → unsupported（一连接一请求，另起新连接）
    sock2 = await rawConnect(g.endpoint);
    handshake(sock2, { role: "mcp" });
    await readLine(sock2);
    sendJson(sock2, { id: "m2", generation: 7, action: "query", query: { capability: "chart.history" } });
    const r2 = await readLine(sock2);
    assert.strictEqual(r2.error.code, "unsupported");
    await waitClosed(sock2, 2000);
    // health 对 mcp 放行（新连接）
    const sockH = await rawConnect(g.endpoint);
    try {
      handshake(sockH, { role: "mcp" });
      await readLine(sockH);
      sendJson(sockH, { id: "m4", generation: 7, action: "health" });
      const r4 = await readLine(sockH);
      assert.strictEqual(r4.result.role, "owner");
    } finally {
      sockH.destroy();
    }
    // mcpEnabled=false：网关拒绝 mcp 查询并回 disabled
    const g2 = makeGateway(dir, service, { isMcpEnabled: () => false, endpoint: path.join(dir, "gw2.sock") });
    await g2.listen();
    try {
      sock3 = await rawConnect(g2.endpoint);
      handshake(sock3, { role: "mcp" });
      await readLine(sock3);
      sendJson(sock3, { id: "m3", generation: 7, action: "query", query: { capability: "quote.latest" } });
      const r3 = await readLine(sock3);
      assert.strictEqual(r3.error.code, "disabled");
    } finally {
      if (sock3) sock3.destroy();
      await g2.close({ drainMs: 0 }).catch(() => {});
    }
  } finally {
    if (sock) sock.destroy();
    if (sock2) sock2.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-05] 超大帧被拒（握手 >4KB、请求 >16KB）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw05");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  let sock2 = null;
  try {
    await g.listen();
    // 握手行超 4096 字节 → 快拒，无应答
    sock = await rawConnect(g.endpoint);
    const bigHandshake = JSON.stringify({ v: 1, auth: AUTH_OK, role: "peer", instanceId: "x", pad: "a".repeat(6000) });
    sock.write(Buffer.from(bigHandshake + "\n", "utf8"));
    let gotReply = false;
    sock.on("data", () => {
      gotReply = true;
    });
    await waitClosed(sock, 2000);
    assert.strictEqual(gotReply, false);
    assert.ok(g.stats().frame_too_large >= 1);
    // 握手通过后请求行 >16KB → 同样快拒
    sock2 = await rawConnect(g.endpoint);
    handshake(sock2, {});
    await readLine(sock2);
    const bigReq = JSON.stringify({ id: "big", generation: 7, action: "query", query: { capability: "quote.latest", pad: "b".repeat(20000) } });
    sock2.write(Buffer.from(bigReq + "\n", "utf8"));
    await waitClosed(sock2, 2000);
    assert.ok(g.stats().frame_too_large >= 2);
  } finally {
    if (sock) sock.destroy();
    if (sock2) sock2.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-06] 畸形 JSON / 非法 UTF-8 被拒（bad_frame，无应答直接断开）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw06");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  let sock2 = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    sock.write(Buffer.from("{not json\n", "utf8"));
    let gotReply = false;
    sock.on("data", () => {
      gotReply = true;
    });
    await waitClosed(sock, 2000);
    assert.strictEqual(gotReply, false);
    assert.ok(g.stats().bad_frame >= 1);
    // 非法 UTF-8 也是坏帧
    sock2 = await rawConnect(g.endpoint);
    sock2.write(Buffer.from([0xff, 0xfe, 0x0a]));
    await waitClosed(sock2, 2000);
    assert.ok(g.stats().bad_frame >= 2);
  } finally {
    if (sock) sock.destroy();
    if (sock2) sock2.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-07] 代际不符 → stale_generation，且不触达服务", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw07");
  const service = makeService({ query: { data: null, error: null, quality: { status: "ok", freshness: "live" } } });
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, {});
    await readLine(sock);
    sendJson(sock, { id: "s1", generation: 6, action: "query", query: { capability: "quote.latest" } });
    const reply = await readLine(sock);
    assert.strictEqual(reply.error.code, "stale_generation");
    assert.strictEqual(reply.generation, 7, "reply carries the current generation");
    const qCalls = service.calls.filter((c) => c[0] === "query");
    assert.strictEqual(qCalls.length, 0, "stale requests must not reach the service");
    assert.ok(g.stats().stale_generation >= 1);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-08] 第 9 个并发连接得 busy 后关闭", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw08");
  const service = makeService({});
  const g = makeGateway(dir, service, { idleMs: 10000 });
  const socks = [];
  try {
    await g.listen();
    for (let i = 0; i < 8; i++) {
      const s = await rawConnect(g.endpoint);
      socks.push(s);
      handshake(s, { instanceId: "c" + i });
      await readLine(s);
    }
    assert.strictEqual(g.stats().connections, 8);
    const ninth = await rawConnect(g.endpoint);
    socks.push(ninth);
    const busy = await readLine(ninth);
    assert.strictEqual(busy.ok, false);
    assert.strictEqual(busy.error, "busy");
    await waitClosed(ninth, 2000);
    assert.ok(g.stats().busy >= 1);
  } finally {
    for (const s of socks) s.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-09] 每连接空闲超时被关（可注入短空闲窗，不真等 5 秒）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw09");
  const service = makeService({});
  const g = makeGateway(dir, service, { idleMs: 120 });
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, {});
    await readLine(sock);
    await waitClosed(sock, 2000);
    assert.ok(g.stats().idle_closed >= 1, "idle connection must be closed by the server");
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-10] 超过 2MB 的应答被安全拒绝（回小错误帧）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw10");
  const service = makeService({
    query: { data: { blob: "x".repeat(3 * 1024 * 1024) }, error: null, quality: { status: "ok", freshness: "live" } },
  });
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, {});
    await readLine(sock);
    sendJson(sock, { id: "big", generation: 7, action: "query", query: { capability: "quote.latest" } });
    let raw = Buffer.alloc(0);
    sock.on("data", (c) => {
      raw = Buffer.concat([raw, c]);
    });
    const reply = await readLine(sock);
    assert.strictEqual(reply.id, "big");
    assert.strictEqual(reply.error.code, "invalid_data");
    assert.ok(raw.length < 4096, "error reply must be small, got " + raw.length);
    assert.ok(!raw.includes("x".repeat(1024)), "oversized payload must not leak");
    assert.ok(g.stats().response_too_large >= 1);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-11] 认证材料不出现在任何应答、错误或日志里", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw11");
  const service = makeService({});
  const logs = [];
  const log = {
    info: (s) => logs.push(String(s)),
    warn: (s) => logs.push(String(s)),
    error: (s) => logs.push(String(s)),
  };
  const g = I.mktCreateGateway({
    service,
    auth: AUTH_OK,
    endpoint: path.join(dir, "gw.sock"),
    log,
    now: Date.now,
    instanceId: "owner-inst-1",
    getGeneration: () => 7,
  });
  let sock = null;
  let sock2 = null;
  let sock3 = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, { auth: "9".repeat(64) });
    const hs = await readLine(sock);
    assert.strictEqual(hs.error, "unauthorized");
    await waitClosed(sock, 2000);
    sock2 = await rawConnect(g.endpoint);
    handshake(sock2, {});
    await readLine(sock2);
    sock2.write(Buffer.from("###\n", "utf8")); // 请求期坏帧
    await waitClosed(sock2, 2000);
    sock3 = await rawConnect(g.endpoint);
    handshake(sock3, {});
    await readLine(sock3);
    sendJson(sock3, { id: "s", generation: 1, action: "query", query: { capability: "quote.latest" } });
    const stale = await readLine(sock3);
    assert.strictEqual(stale.error.code, "stale_generation");
    await waitClosed(sock3, 2000);
    let allOutput = "";
    for (const line of logs) allOutput += line + "\n";
    assert.ok(!allOutput.includes(AUTH_OK), "auth token must not appear in logs");
    assert.ok(!allOutput.includes("9".repeat(64)), "client-provided material must not be echoed in logs");
  } finally {
    if (sock) sock.destroy();
    if (sock2) sock2.destroy();
    if (sock3) sock3.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-12] 关闭时排空在途、中止服务调用、不留服务端句柄", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw12");
  const service = makeService({ hangQuery: true });
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, {});
    await readLine(sock);
    sendJson(sock, { id: "inflight", generation: 7, action: "query", query: { capability: "quote.latest" } });
    await wait(80); // 让服务进入在途
    await g.close({ drainMs: 200 });
    await waitClosed(sock, 2000);
    assert.ok(sock.destroyed, "in-flight connection must be destroyed on close");
    assert.ok(g.stats().aborted >= 1, "in-flight service call must be aborted");
    assert.strictEqual(service.pending.length, 0, "stub service pending queue must be drained");
    await wait(30);
    const handles = serverHandleCount();
    assert.ok(handles === 0 || handles === -1, "no server-side listen/socket handles should remain");
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-13] 客户端把连接被拒 / 端点异常映射成 no_owner", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gw13");
  try {
    // 端点不存在（macOS 实测 connect → ENOENT）
    const c1 = I.connectGateway(path.join(dir, "missing.sock"), { auth: AUTH_OK, role: "peer", instanceId: "c", timeoutMs: 2000 });
    await assert.rejects(c1.hello(), (e) => e.code === "no_owner");
    c1.close();
    // 普通文件占住端点（macOS 实测 connect → ENOTSOCK，也是「明确的无监听」）
    const plainPath = path.join(dir, "plain.sock");
    fs.writeFileSync(plainPath, "not a socket");
    const c2 = I.connectGateway(plainPath, { auth: AUTH_OK, role: "peer", instanceId: "c", timeoutMs: 2000 });
    await assert.rejects(c2.hello(), (e) => e.code === "no_owner");
    // 一次性：request 复用已失败的客户端 → rejected（cancelled / no_owner 均属快失败）
    await assert.rejects(c2.request({ action: "health" }), (e) => e.code === "cancelled" || e.code === "no_owner");
    c2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-14] 键存在性不被假值骗过：未知键的值为 null/0/false 照样 bad_frame；leaseMs:0 合法且原样保留", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  // 回归：mktIsOwn 是「查表取值」，当布尔用时值为 false 的键会被当成不存在 → 白名单被跳过
  const dir = tmpdir("gw14");
  const service = makeService({});
  const g = makeGateway(dir, service);
  // 坏握手帧是快拒：不回帧直接关（§6.1）；这里只断言「没握上手 + 连接被关 + 计入 bad_frame」
  const tryHandshake = async (overrides) => {
    const sock = await rawConnect(g.endpoint);
    handshake(sock, overrides);
    let line = null;
    try { line = await readLine(sock, 1500); } catch (e) { line = null; }
    await waitClosed(sock, 2000).catch(() => {});
    sock.destroy();
    return line;
  };
  try {
    await g.listen();
    const badBefore = g.stats().bad_frame;
    for (const bad of [{ extra: null }, { extra: 0 }, { extra: false }, { extra: "" }]) {
      const hs = await tryHandshake(bad);
      assert.ok(hs === null || hs.ok === false, "unknown key " + JSON.stringify(bad) + " must not complete a handshake");
    }
    assert.strictEqual(g.stats().bad_frame - badBefore, 4, "四个带假值未知键的握手帧都计入 bad_frame");
    assert.strictEqual(g.stats().handshakeOk, 0);
    // 白名单内的键照常放行（leaseMs 属请求帧，不属握手帧）
    const ok = await tryHandshake({});
    assert.strictEqual(ok.ok, true);
    // 请求帧：leaseMs:0（peer 的合法值）通过并保留；越界值拒绝
    const sock = await rawConnect(g.endpoint);
    try {
      handshake(sock, {});
      await readLine(sock);
      sendJson(sock, { id: "z", generation: 7, action: "query", query: { capability: "quote.latest" }, leaseMs: 0 });
      const reply = await readLine(sock);
      assert.ok(!("error" in reply) || reply.error === null, "leaseMs:0 must be accepted");
      assert.strictEqual(reply.result.error.code, "unavailable");   // 桩服务登记表为空：请求确实到了服务层
    } finally {
      sock.destroy();
    }
    const req0 = I.mktGwParseRequest(JSON.stringify({ id: "z", generation: 7, action: "query", query: {}, leaseMs: 0 }));
    assert.strictEqual(req0.ok, true);
    assert.strictEqual(req0.leaseMs, 0, "值为 0 的 leaseMs 不得被当成「没这个键」丢掉");
    const reqBad = I.mktGwParseRequest(JSON.stringify({ id: "z", generation: 7, action: "query", query: {}, leaseMs: null }));
    assert.strictEqual(reqBad.ok, false, "leaseMs:null 必须校验并拒绝（不能因值为假而跳过）");
    assert.strictEqual(I.mktGwHasOwn({ a: false }, "a"), true);
    assert.strictEqual(I.mktGwHasOwn({ a: false }, "b"), false);
    assert.strictEqual(I.mktGwHasOwn(Object.create({ a: 1 }), "a"), false, "原型链上的键不算");
  } finally {
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
