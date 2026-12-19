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

// 行情引擎自 2026-12-15 起在 win32 上同样运行（端点是命名管道，架构分册 §5.8）：握手 / 权限 / 帧上限 / 代际 /
// 快拒绝这些协议层用例两平台都跑，只有端点取法按平台分（见 gwEndpoint）。
const WIN = process.platform === "win32";
// 平台合适的网关端点：POSIX＝<dir>/gw.sock；win32＝按目录算出的命名管道名（用引擎自己的算法，不另抄一份）
const gwEndpoint = (dir) => (WIN ? I.mktPipeNameForDir(dir) : path.join(dir, "gw.sock"));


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
        endpoint: gwEndpoint(dir),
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
  // V4 变更：网关协议 1 → 2（core MKT_PROTOCOL_VERSION = gateway MKT_GW_PROTOCOL_V = 2）
  const msg = Object.assign({ v: 2, auth: AUTH_OK, role: "peer", instanceId: "client-1" }, overrides || {});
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
  // win32 上命名管道句柄叫 PipeWrap（2026-12-15 实测）——只在 win32 上计入，POSIX 的断言口径不变
  const kinds = ["ListenSocket", "TCPSocketWrap", "TCPSocket"].concat(WIN ? ["PipeWrap"] : []);
  return process.getActiveResourcesInfo().filter((k) => kinds.indexOf(k) >= 0).length;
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

test("[MC-GW-01] 握手成功并回代际与 instanceId，health 请求可用", { timeout: 15000 }, async () => {
  const dir = tmpdir("gw01");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, {});
    const hs = await readLine(sock);
    assert.strictEqual(hs.v, 2); // V4 变更：原 1 → 现 2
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

test("[MC-GW-02] 认证材料错误 → unauthorized 并关闭", { timeout: 15000 }, async () => {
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
    // unauthorized 的应答带 proof = HMAC(认证材料, 握手里的 instanceId 当 nonce)：服务端证知自己持有认证材料而不透露它，
    // 也不带任何身份标签（客户端据此在交出认证材料之前核对服务端身份；win32 的管道名字可能被别的用户占着，架构分册 §5.8）
    assert.deepStrictEqual(Object.keys(hs).sort(), ["error", "ok", "proof", "v"], "应答只有这四个字段：不带认证材料，也不带身份标签");
    assert.strictEqual(hs.proof, I.mktGwOwnerProof(AUTH_OK, "client-1"), "proof = HMAC(认证材料, nonce)——握手里的 instanceId（client-1）当 nonce");
    assert.strictEqual(hs.instanceId, undefined, "不透露 instanceId：它会被任何连上来的进程问出来，不能当身份依据");
    assert.equal(JSON.stringify(hs).includes(AUTH_OK), false, "应答里绝无认证材料");
    await waitClosed(sock, 2000);
    assert.ok(sock.destroyed, "socket should be closed after unauthorized");
    assert.ok(g.stats().unauthorized >= 1);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-03] 协议版本不符 → bad_version", { timeout: 15000 }, async () => {
  const dir = tmpdir("gw03");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    sock = await rawConnect(g.endpoint);
    handshake(sock, { v: 1 }); // V4 变更：现协议是 2，用旧版本 1 触发 bad_version（原用例发 2）
    const hs = await readLine(sock);
    assert.strictEqual(hs.ok, false);
    assert.strictEqual(hs.error, "bad_version");
    assert.strictEqual(hs.proof, undefined, "只有 unauthorized 带 proof：bad_version 应答形状不变");
    await waitClosed(sock, 2000);
    assert.ok(g.stats().bad_version >= 1);
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-04] mcp 角色（V4 NO_MCP 已退役）：握手即被快拒（无应答直接断开）、能力子集常量已删除、权限层纵深拒绝非 peer", { timeout: 15000 }, async () => {
  // V4 变更：原 mcp 是合法角色（租约剥 0 + 能力子集裁剪 + health 放行）→ 现网关只有 peer，
  // 旧角色名在握手即拒。守的不变量不变：非 peer 角色拿不到租约、能力子集通道不存在、
  // 越权连接一个请求都到不了服务层。
  const dir = tmpdir("gw04");
  const service = makeService({
    query: { data: { ok: true }, error: null, quality: { status: "ok", freshness: "live" } },
  });
  const g = makeGateway(dir, service);
  let sock = null;
  try {
    await g.listen();
    // 握手即拒：角色不在 V4 角色表（只有 peer）→ bad_frame 快拒，无应答、连接关闭
    sock = await rawConnect(g.endpoint);
    handshake(sock, { role: "mcp" });
    let gotReply = false;
    sock.on("data", () => {
      gotReply = true;
    });
    await waitClosed(sock, 2000);
    assert.strictEqual(gotReply, false, "mcp handshake must be fast-rejected without a reply");
    assert.strictEqual(g.stats().handshakeOk, 0, "mcp must not complete a handshake");
    assert.ok(g.stats().bad_frame >= 1, "mcp role counts as bad_frame");
    assert.strictEqual(service.calls.filter((c) => c[0] === "query" || c[0] === "health").length, 0, "rejected role must not reach the service");
    // 能力子集常量已随 NO_MCP 删除
    assert.strictEqual(I.MKT_GW_MCP_CAPABILITIES, undefined, "MKT_GW_MCP_CAPABILITIES must not exist (NO_MCP)");
    // 纵深防御：即使角色名漏进权限层，非 peer 一律 unauthorized；租约按 0（原「mcp 租约剥 0」的后继）
    assert.deepStrictEqual(
      I.mktGwCheckPermission("mcp", "query", { capability: "quote.latest" }),
      { code: "unauthorized", message: "unknown role" }
    );
    assert.strictEqual(I.mktGwEffectiveLeaseMs("mcp", 5000), 0, "non-peer lease must be treated as 0");
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-05] 超大帧被拒（握手 >4KB、请求 >16KB）", { timeout: 15000 }, async () => {
  const dir = tmpdir("gw05");
  const service = makeService({});
  const g = makeGateway(dir, service);
  let sock = null;
  let sock2 = null;
  try {
    await g.listen();
    // 握手行超 4096 字节 → 快拒，无应答（超限在解析之前判，版本字段取现协议值 2 不影响结论）
    sock = await rawConnect(g.endpoint);
    const bigHandshake = JSON.stringify({ v: 2, auth: AUTH_OK, role: "peer", instanceId: "x", pad: "a".repeat(6000) });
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

test("[MC-GW-06] 畸形 JSON / 非法 UTF-8 被拒（bad_frame，无应答直接断开）", { timeout: 15000 }, async () => {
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

test("[MC-GW-07] 代际不符 → stale_generation，且不触达服务", { timeout: 15000 }, async () => {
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

test("[MC-GW-08] 第 9 个并发连接得 busy 后关闭", { timeout: 15000 }, async () => {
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

test("[MC-GW-09] 每连接空闲超时被关（可注入短空闲窗，不真等 5 秒）", { timeout: 15000 }, async () => {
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

test("[MC-GW-10] 超过 2MB 的应答被安全拒绝（回小错误帧）", { timeout: 15000 }, async () => {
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

test("[MC-GW-11] 认证材料不出现在任何应答、错误或日志里", { timeout: 15000 }, async () => {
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
    endpoint: gwEndpoint(dir),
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

test("[MC-GW-12] 关闭时排空在途、中止服务调用、不留服务端句柄", { timeout: 15000 }, async () => {
  const dir = tmpdir("gw12");
  const handlesBase = serverHandleCount();   // win32：测试进程自己的 stdout 就是一条 PipeWrap，只能相对基线断言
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
    // win32：命名管道句柄（PipeWrap）的回收晚一两拍——有界等到回到基线再断言；POSIX 维持原同步断言
    const deadline = Date.now() + 1500;
    while (WIN && serverHandleCount() > handlesBase && Date.now() < deadline) await wait(25);
    const handles = serverHandleCount();
    assert.ok(handles === 0 || handles === -1 || (WIN && handles <= handlesBase), "no server-side listen/socket handles should remain（" + handles + " / 基线 " + handlesBase + "）");
  } finally {
    if (sock) sock.destroy();
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-GW-13] 客户端把连接被拒 / 端点异常映射成 no_owner", { timeout: 15000 }, async () => {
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

test("[MC-GW-14] 键存在性不被假值骗过：未知键的值为 null/0/false 照样 bad_frame；leaseMs:0 合法且原样保留", { timeout: 15000 }, async () => {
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

test("[MC-GW-99] 端点被占（选举里预期的一步）：listen 照常拒绝，日志记 warn 而不是 error", { timeout: 15000 }, async () => {
  const dir = tmpdir("busy");
  const logs = [];
  const levelled = { info: (s) => logs.push(["info", String(s)]), warn: (s) => logs.push(["warn", String(s)]), error: (s) => logs.push(["error", String(s)]) };
  const service = makeService();
  const g = makeGateway(dir, service, { log: levelled });
  const squatter = net.createServer();   // 端点上已经有一个活的监听者：相当于上一实例留下的 socket
  try {
    await new Promise((resolve, reject) => { squatter.once("error", reject); squatter.listen(gwEndpoint(dir), resolve); });
    await assert.rejects(() => g.listen(), (err) => !!err && (err.code === "EADDRINUSE" || err.code === "EEXIST"));
    const busy = logs.filter(([, msg]) => /^gateway server error: (EADDRINUSE|EEXIST)$/.test(msg));
    assert.strictEqual(busy.length, 1, "恰好记一行：" + JSON.stringify(logs));
    assert.strictEqual(busy[0][0], "warn", "端点被占交给选举清理后重绑，不按 error 报：" + JSON.stringify(logs));
    assert.strictEqual(logs.filter(([lvl]) => lvl === "error").length, 0, "没有 error 级日志：" + JSON.stringify(logs));
  } finally {
    await new Promise((resolve) => squatter.close(resolve));
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 只有 POSIX socket 能稳定造出「端点被占以外」的 listen 错误（上级是普通文件）；win32 的端点是命名管道，
// 没有等价且可移植的造错手法。记 error 的分支本身与平台无关，这一例按平台跳过。
const POSIX_LISTEN_ERROR_ONLY = WIN && "win32 命名管道没有可移植的「端点被占以外」listen 造错手法";

test("[MC-GW-100] 端点被占以外的 listen 错误照常记 error：上级是普通文件——恰好一行、error 级、没有 warn", { timeout: 15000, skip: POSIX_LISTEN_ERROR_ONLY }, async () => {
  const dir = tmpdir("notdir");
  const logs = [];
  const levelled = { info: (s) => logs.push(["info", String(s)]), warn: (s) => logs.push(["warn", String(s)]), error: (s) => logs.push(["error", String(s)]) };
  const service = makeService();
  const blocker = path.join(dir, "afile");
  fs.writeFileSync(blocker, "x");   // 端点的上级是普通文件：bind 失败的一定是路径类错误，不可能是「被占」
  const g = makeGateway(dir, service, { log: levelled, endpoint: path.join(blocker, "gw.sock") });
  let code = "";
  try {
    await assert.rejects(() => g.listen(), (err) => {
      code = String((err && err.code) || "");
      return !!code && code !== "EADDRINUSE" && code !== "EEXIST";
    });
    const lines = logs.filter(([, msg]) => msg === "gateway server error: " + code);
    assert.strictEqual(lines.length, 1, "恰好记一行：" + JSON.stringify(logs));
    assert.strictEqual(lines[0][0], "error", "被占以外的 listen 错误不是选举预期的一步，照常按 error 报：" + JSON.stringify(logs));
    assert.strictEqual(logs.filter(([lvl]) => lvl === "warn").length, 0, "没有 warn 级日志：" + JSON.stringify(logs));
    assert.strictEqual(g.listening, false);
  } finally {
    await g.close({ drainMs: 0 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
