// ===== market-lifecycle.test.cjs · MC-LC：owner 选举、崩溃恢复、停用 fence、资源回收 =====
// 依据总纲 §8：MC-LC 对应门禁 G03 G06。真实 net + 临时目录（macOS 为真实 UDS）；
// 子进程用例通过临时目录里的 bundle 驱动（require.main 真实路径）。清理一律在 finally。

"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");

const { loadMarketGw, buildMarketGwBundleSource } = require("./helpers/market-gw-load.cjs");
const { loadMarket } = require("./helpers/market-slices.cjs");

const gw = loadMarketGw();
const I = gw.internals;

// 行情引擎本阶段只在 POSIX 上运行：Windows 上整份用例不适用，
// 显式跳过并写明原因（不留静默通过的空用例）。
const POSIX_ONLY = process.platform === "win32" && "行情引擎本阶段不在 Windows 上运行";


function tmpdir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mclw-" + label + "-"));
}

function marketDirOf(dataPath) {
  return path.join(dataPath, "market");
}

function endpointOf(dataPath) {
  return path.join(marketDirOf(dataPath), "gw.sock");
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function makeLifecycle(dataPath, extra) {
  return gw.exports.createMarketLifecycle(Object.assign({ dataPath }, extra || {}));
}

// 默认脚本化服务应答：peer 代理用例与 owner 查询用例共用
function scriptQueryResult() {
  return { data: { price: 2391.5 }, error: null, quality: { status: "ok", freshness: "live" } };
}

function readDescriptor(dir) {
  return I.mktReadDescriptor(marketDirOf(dir));
}

function fileMode(p) {
  return fs.statSync(p).mode & 0o777;
}

function serverHandleCount() {
  if (typeof process.getActiveResourcesInfo !== "function") return -1;
  return process.getActiveResourcesInfo().filter((k) => k === "ListenSocket" || k === "TCPSocketWrap" || k === "TCPSocket").length;
}

// 把当前分片拼成真实 bundle 落到临时目录，供子进程按 require.main 运行
function writeBundle(dir) {
  const p = path.join(dir, "market-engine-bundle.cjs");
  fs.writeFileSync(p, buildMarketGwBundleSource());
  return p;
}

// 子进程驱动器：启用模块 → activate → 打印一行角色 JSON；owner 常驻直到被杀，peer 立即退出
function writeDriver(dir) {
  const p = path.join(dir, "driver.cjs");
  const src = [
    '"use strict";',
    "const bundlePath = process.argv[2];",
    "const dataPath = process.argv[3];",
    "const { createMarketLifecycle } = require(bundlePath);",
    "const L = createMarketLifecycle({ dataPath });",
    "L.applyConfig({ enabled: true });",
    "L.activate().then(() => {",
    "  const t = setInterval(() => {",
    "    const s = L.state();",
    '    if (s.role === "owner") { clearInterval(t); process.stdout.write(JSON.stringify({ role: "owner", generation: s.generation }) + "\\n"); }',
    '    else if (s.role === "peer") { clearInterval(t); process.stdout.write(JSON.stringify({ role: "peer", generation: s.generation }) + "\\n"); process.exit(0); }',
    '    else if (s.status === "failed") { clearInterval(t); process.stdout.write(JSON.stringify({ role: "failed", reason: s.reason }) + "\\n"); process.exit(4); }',
    "  }, 40);",
    "});",
    'setTimeout(() => { process.stdout.write(JSON.stringify({ role: "timeout" }) + "\\n"); process.exit(3); }, 9000);',
  ].join("\n");
  fs.writeFileSync(p, src);
  return p;
}

function readFirstLine(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("driver timeout: " + buf));
    }, timeoutMs || 12000);
    const onData = (c) => {
      buf += String(c);
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      cleanup();
      resolve(JSON.parse(buf.slice(0, idx)));
    };
    function cleanup() {
      clearTimeout(timer);
      child.stdout.off("data", onData);
    }
    child.stdout.on("data", onData);
    child.stdout.on("error", (e) => {
      cleanup();
      reject(e);
    });
  });
}

function lastCalls(svc, name) {
  return svc.calls.filter((c) => c[0] === name);
}

// 真实形态的 stale 端点：进程异常退出留下的 socket 文件（不是普通文件）。六步清理与「不是 socket 就不动」
// 的判定都按文件类型走，夹具不能拿普通文件冒充。
function deadSocketFile(ep) {
  const code = "const net = require('node:net'); const s = net.createServer(() => {}); s.listen(process.argv[1], () => process.exit(0));";
  const r = spawnSync(process.execPath, ["-e", code, ep], { timeout: 8000 });
  assert.strictEqual(r.status, 0, "dead-socket helper must exit cleanly: " + String(r.stderr));
  assert.ok(fs.lstatSync(ep).isSocket(), "stale endpoint must be a real socket file");
}

// 异步 spawn：等子进程退出并收集输出。不要用 spawnSync —— 它会阻塞本进程事件循环，
// 而 --health 打的网关就活在本进程里（握手无人应答 → 子进程超时假红）。
// 让 Python 真连一次本机套接字端点：退出码 0 = 连上；PATH 上没有 python3 → "SKIP"
function pythonConnect(endpoint) {
  return new Promise((resolve) => {
    const code = "import socket,sys\ns=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)\ntry:\n    s.connect(sys.argv[1]); s.close(); sys.exit(0)\nexcept OSError as e:\n    sys.stderr.write(str(e)); sys.exit(3)\n";
    const c = spawn("python3", ["-I", "-c", code, endpoint], { stdio: ["ignore", "ignore", "pipe"] });
    const timer = setTimeout(() => { c.kill("SIGKILL"); resolve("TIMEOUT"); }, 8000);
    c.on("error", (e) => { clearTimeout(timer); resolve(e.code === "ENOENT" ? "SKIP" : "ERR:" + e.code); });
    c.stderr.on("data", () => {});
    c.on("close", (code2) => { clearTimeout(timer); resolve(code2); });
  });
}

function runNode(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      c.kill("SIGKILL");
      reject(new Error("child timeout: " + args.join(" ")));
    }, timeoutMs || 20000);
    c.stdout.on("data", (d) => {
      out += d;
    });
    c.stderr.on("data", (d) => {
      err += d;
    });
    c.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    c.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout: out, stderr: err });
    });
  });
}

// ---------- MC-LC ----------

test("[MC-LC-01] 首个参选者成为 owner，描述符与认证材料落盘且权限正确", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc01");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const st = L.state();
    assert.strictEqual(st.role, "owner");
    assert.strictEqual(st.status, "active");
    const mdir = marketDirOf(dir);
    assert.strictEqual(fileMode(mdir), 0o700, "market dir must be 0700");
    const descPath = path.join(mdir, "owner.json");
    assert.ok(fs.existsSync(descPath));
    assert.strictEqual(fileMode(descPath), 0o600, "owner.json must be 0600");
    const desc = JSON.parse(fs.readFileSync(descPath, "utf8"));
    assert.strictEqual(desc.state, "owner");
    assert.strictEqual(desc.instanceId, L.__diag().instanceId);
    assert.ok(desc.generation >= 1);
    assert.strictEqual(desc.endpoint, endpointOf(dir));
    const authPath = path.join(mdir, "auth");
    assert.strictEqual(fileMode(authPath), 0o600, "auth must be 0600");
    const token = fs.readFileSync(authPath, "utf8").trim();
    assert.match(token, /^[0-9a-f]{64}$/, "auth material must be 64 hex chars");
    assert.ok(fs.statSync(endpointOf(dir)).isSocket(), "endpoint must be a real socket");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-02] 已有存活 owner 时第二个成为 peer（不 bind、不写描述符）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc02");
  const L1 = makeLifecycle(dir);
  const L2 = makeLifecycle(dir);
  try {
    L1.applyConfig({ enabled: true });
    await L1.activate();
    assert.strictEqual(L1.state().role, "owner");
    const desc1 = readDescriptor(dir);
    const ino1 = I.mktEndpointIno(endpointOf(dir));
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer");
    const desc2 = readDescriptor(dir);
    assert.strictEqual(desc2.instanceId, desc1.instanceId, "descriptor must not be rewritten by the peer");
    assert.strictEqual(desc2.generation, desc1.generation);
    assert.strictEqual(I.mktEndpointIno(endpointOf(dir)), ino1, "endpoint file must be untouched");
    assert.strictEqual(L2.state().generation, L1.state().generation);
  } finally {
    L1.dispose();
    L2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 凭据备忘录（2026-12-07）：挂载层 boot 是「先 setCredential 再 activate」，owner 未就位时不得丢——
// 丢了 needsCredential 源（金十）整个不在册，calendar.economic 恒 no approved provider。
// 观察点用桩 service 的调用记录（真实登记门语义由 market-service.test.cjs 侧钉住）。
function lastSvcCalls() {
  const S = gw.internals.lastService();
  return S ? S.calls : [];
}

test("[MC-LC-33] setCredential 先于 activate：owner 就位后备忘录补投到 service", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc33");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    L.setCredential("jin10", "sk-lc33-test");   // 故意压着 boot 顺序：此刻还没有 service
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const hit = lastSvcCalls().find((c) => c[0] === "setCredential" && c[1] === "jin10" && c[2] === "<set>");
    assert.ok(hit, "owner 就位后应把备忘录里的凭据补投给 service");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-34] setCredential 在停用窗口调用：再激活后新 service 实例同样补投", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc34");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    L.deactivate();
    L.setCredential("jin10", "sk-lc34-test");   // 停用窗口：无 service 可投，只能靠备忘录
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const fresh = gw.internals.lastService();
    assert.ok(fresh && fresh.enabled, "再激活应创建并启用新 service 实例");
    const hit = fresh.calls.find((c) => c[0] === "setCredential" && c[1] === "jin10" && c[2] === "<set>");
    assert.ok(hit, "新实例创建时应拿到备忘录凭据");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-35] setCredential 清空（null）经备忘录补投：新实例收到清空指令（出册语义）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc35");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    L.setCredential("jin10", "sk-lc35-a");
    L.setCredential("jin10", null);   // 清空也走备忘录：重建后凭据必须是「无」
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const clears = lastSvcCalls().filter((c) => c[0] === "setCredential" && c[1] === "jin10" && c[2] === null);
    assert.ok(clears.length >= 1, "备忘录的 null 值应补投给 service（凭据清空→needsCredential 源出册）");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-36] owner 在位换值后再重建：补投的是最新值而非旧值", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc36");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    L.setCredential("jin10", "sk-lc36-a");   // owner 在位：直投 service1 + memo 同步更新
    L.setCredential("jin10", null);          // 后值清空：memo 必须被覆盖成 null
    L.deactivate();
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const fresh = gw.internals.lastService();
    assert.ok(fresh && fresh.enabled, "再激活应创建并启用新 service 实例");
    const jin10Calls = fresh.calls.filter((c) => c[0] === "setCredential" && c[1] === "jin10");
    assert.ok(jin10Calls.length >= 1, "重建实例应收到备忘录补投");
    assert.equal(jin10Calls[jin10Calls.length - 1][2], null, "补投的是 memo 最新值（null），不得回退成旧字符串");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-03] stale 端点文件按六步清理后成为 owner，代际 +1", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc03");
  const mdir = marketDirOf(dir);
  fs.mkdirSync(mdir, { recursive: true });
  const ep = endpointOf(dir);
  // 上一代 owner 的残留：描述符 state:"owner" + 端点是它崩溃留下的 socket 文件（connect → ECONNREFUSED，
  // listen → EADDRINUSE）；不写 auth，握手材料由新 owner 自己写
  fs.writeFileSync(
    path.join(mdir, "owner.json"),
    JSON.stringify({ v: 1, protocolVersion: 1, instanceId: "dead-instance", generation: 7, endpoint: ep, startedAt: 0, state: "owner" }) + "\n",
    { mode: 0o600 }
  );
  deadSocketFile(ep);
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const st = L.state();
    assert.strictEqual(st.role, "owner");
    assert.strictEqual(st.generation, 8, "generation must be old descriptor + 1");
    assert.ok(fs.statSync(ep).isSocket(), "endpoint must now be our socket");
    const leftovers = fs.readdirSync(mdir).filter((n) => n.startsWith(".stale."));
    assert.strictEqual(leftovers.length, 0, "stale markers must be cleaned after confirmation");
    const desc = readDescriptor(dir);
    assert.strictEqual(desc.instanceId, L.__diag().instanceId);
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-04] 存活 owner 的 socket 绝不会被删：参选者探测成功转 peer，端点 inode 不变", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc04");
  const L1 = makeLifecycle(dir);
  const L2 = makeLifecycle(dir);
  try {
    L1.applyConfig({ enabled: true });
    await L1.activate();
    const ep = endpointOf(dir);
    const ino1 = I.mktEndpointIno(ep);
    assert.ok(ino1 != null);
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer");
    assert.strictEqual(I.mktEndpointIno(ep), ino1, "live owner's socket inode must not change");
    assert.ok(fs.existsSync(ep), "live owner's socket must never be deleted");
    assert.strictEqual(L1.state().role, "owner");
    // L2 的探测连接打到了 L1 的网关上
    assert.ok(readDescriptor(dir).instanceId === L1.__diag().instanceId);
  } finally {
    L1.dispose();
    L2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-05] owner 进程被 SIGKILL 后参选者接管（代际 +1）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc05");
  const dataPath = path.join(work, "data");
  const bundlePath = writeBundle(work);
  const driverPath = writeDriver(work);
  fs.mkdirSync(dataPath, { recursive: true });
  let child = null;
  const L2 = makeLifecycle(dataPath);
  try {
    child = spawn(process.execPath, [driverPath, bundlePath, dataPath], { stdio: ["ignore", "pipe", "inherit"] });
    const line = await readFirstLine(child);
    assert.strictEqual(line.role, "owner", "child should win the first election, got " + JSON.stringify(line));
    const gen1 = readDescriptor(dataPath).generation;
    child.kill("SIGKILL");
    child = null;
    await wait(300); // 让内核回收监听、socket 文件残留
    assert.ok(fs.existsSync(endpointOf(dataPath)), "SIGKILL leaves the socket file behind");
    L2.applyConfig({ enabled: true });
    await L2.activate();
    const st = L2.state();
    assert.strictEqual(st.role, "owner", "successor must take over after SIGKILL");
    assert.strictEqual(st.generation, gen1 + 1, "takeover bumps generation by 1");
    assert.notStrictEqual(readDescriptor(dataPath).instanceId, line.instanceId || "x");
  } finally {
    if (child) {
      child.kill("SIGKILL");
      child = null;
    }
    L2.dispose();
    await wait(30);
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-LC-06] 3 个参选者同时启动（子进程）→ 恰好一个 owner", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc06");
  const dataPath = path.join(work, "data");
  const bundlePath = writeBundle(work);
  const driverPath = writeDriver(work);
  fs.mkdirSync(dataPath, { recursive: true });
  const children = [];
  try {
    const lines = await Promise.all(
      [0, 1, 2].map(() => {
        const c = spawn(process.execPath, [driverPath, bundlePath, dataPath], { stdio: ["ignore", "pipe", "inherit"] });
        children.push(c);
        return readFirstLine(c);
      })
    );
    const owners = lines.filter((l) => l.role === "owner");
    const peers = lines.filter((l) => l.role === "peer");
    assert.strictEqual(owners.length, 1, "exactly one owner among concurrent candidates: " + JSON.stringify(lines));
    assert.strictEqual(peers.length, 2, "losers must become peers: " + JSON.stringify(lines));
    const gens = new Set(lines.map((l) => l.generation));
    assert.strictEqual(gens.size, 1, "peer must see the owner's generation");
  } finally {
    for (const c of children.splice(0)) {
      c.kill("SIGKILL");
    }
    await wait(50);
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-LC-07] 自证发现端点被替换（inode 变了）→ 同步停止，之后不再有新的上游调用", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc07");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    const ep = endpointOf(dir);
    // 模拟端点被替换：原 socket 改名移走，路径上放一个 inode 不同的普通文件
    fs.renameSync(ep, ep + ".moved");
    fs.writeFileSync(ep, "someone else now", { mode: 0o600 });
    const refreshBefore = lastCalls(svc, "refresh").length;
    const out = await L.refresh({ scope: "chip" });
    assert.strictEqual(out[0].error.code, "no_owner");
    assert.strictEqual(lastCalls(svc, "refresh").length, refreshBefore, "upstream refresh must not be dispatched after ownership loss");
    assert.strictEqual(L.state().role, "none");
    assert.ok(lastCalls(svc, "disable").length >= 1, "service must be disabled synchronously");
    await wait(120);
    assert.strictEqual(lastCalls(svc, "refresh").length, refreshBefore, "no late upstream calls after stop");
    assert.strictEqual(L.state().role, "none", "engine must not re-enter owner by itself");
    // 退场入口直测：ino 不符 → deposed，别人的文件原样留着（占位文件的存亡在此之前的版本里并不可靠，
    // 这正是 A-01：libuv 在 close 时按路径删文件）
    const guardDir = path.join(dir, "guard-check");
    fs.mkdirSync(guardDir, { recursive: true });
    const guardFile = path.join(guardDir, "f");
    fs.writeFileSync(guardFile, "x");
    const guardIno = fs.statSync(guardFile).ino;
    assert.strictEqual(I.mktRetireEndpoint(guardFile, guardIno + 1), "deposed", "foreign ino must be reported as deposed");
    assert.ok(fs.existsSync(guardFile), "file with foreign ino must survive");
    assert.strictEqual(I.mktReleaseDescriptorIfOwn(marketDirOf(dir), "someone-else", 99), false, "descriptor of another instance must not be released");
    assert.strictEqual(readDescriptor(dir).instanceId, L.__diag().instanceId, "a foreign instanceId must never rewrite the descriptor");
    fs.rmSync(guardDir, { recursive: true, force: true });
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-08] 有在途请求时 deactivate() 在 300ms 内完成，服务被 disable，描述符写 released，定时器与句柄归零", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc08");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const svc = gw.lastService();
    svc.script.hangQuery = true;
    const pending = L.query({ capability: "quote.latest" });
    await wait(60); // 让请求进入在途
    const t0 = performance.now();
    L.deactivate();
    const dt = performance.now() - t0;
    assert.ok(dt < 300, "deactivate must finish within 300ms, took " + dt.toFixed(1) + "ms");
    assert.strictEqual(L.state().role, "none");
    assert.ok(lastCalls(svc, "disable").length >= 1);
    const desc = readDescriptor(dir);
    assert.strictEqual(desc.state, "released");
    const r = await pending;
    assert.strictEqual(r.error.code, "cancelled", "in-flight request must settle as cancelled");
    await wait(60);
    assert.strictEqual(L.__diag().timers, 0);
    const handles = serverHandleCount();
    assert.ok(handles === 0 || handles === -1, "no listen/socket handles should remain");
    // 幂等
    L.deactivate();
    assert.strictEqual(L.state().role, "none");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-09] peer 经网关代理查询带回 owner 的结果；owner 不在时得 no_owner", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc09");
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const L1 = makeLifecycle(dir);
  const L2 = makeLifecycle(dir);
  try {
    L1.applyConfig({ enabled: true });
    await L1.activate();
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer");
    const r = await L2.query({ capability: "quote.latest" });
    assert.strictEqual(r.error, null);
    assert.deepStrictEqual(r.data, { price: 2391.5 });
    assert.strictEqual(L1.state().role, "owner");
    L1.deactivate(); // 停止并摘除自己的端点
    await wait(50);
    const r2 = await L2.query({ capability: "quote.latest" });
    assert.strictEqual(r2.error.code, "no_owner");
  } finally {
    L1.dispose();
    L2.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-10] 事件出口：服务层代际 ≠ 选举代际的事件照常送达并改写为选举代际；被替换的旧服务实例的迟到事件丢弃；在途请求随 disable 以 cancelled 结算", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  // 真机缺陷回归：旧实现拿 evt.generation 与选举代际比较，而真实服务的 generation 是它自己的计数
  // （enable / applyConfig / 凭据档 fence 时自增）——真实事件全部被丢掉。桩服务以前总发选举代际，盖不住。
  const dir = tmpdir("lc10");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const svcOld = gw.lastService();
    const gen = L.state().generation;
    const seen = [];
    const off = L.onEvent((e) => seen.push(e));
    svcOld.__emitEvent({ type: "quote", generation: gen + 7 }); // 服务层自己的代际，与选举代际无关
    assert.strictEqual(seen.length, 1, "不同代际数照样送达");
    assert.strictEqual(seen[0].generation, gen, "对外的 generation 是选举代际");
    // 在途请求：disable 后以 cancelled 结算，且不再有新的服务调用
    svcOld.script.hangQuery = true;
    const qBefore = lastCalls(svcOld, "query").length;
    const pending = L.query({ capability: "quote.latest" });
    await wait(60);
    L.deactivate();
    const r = await pending;
    assert.strictEqual(r.error.code, "cancelled");
    assert.strictEqual(lastCalls(svcOld, "query").length, qBefore + 1, "no additional service queries after fence");
    svcOld.__emitEvent({ type: "quote", generation: gen }); // 已被替换的旧服务实例 → 丢弃
    assert.strictEqual(seen.length, 1, "旧服务实例的迟到事件被丢弃");
    // 重新启用：新服务实例的事件带新的选举代际
    L.applyConfig({ enabled: true });
    await L.activate();
    const svcNew = gw.lastService();
    assert.notStrictEqual(svcNew, svcOld);
    const gen2 = L.state().generation;
    assert.notStrictEqual(gen2, gen);
    svcNew.__emitEvent({ type: "quote", generation: 1 });
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[1].generation, gen2);
    off();
  } finally {
    L.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-11] applyConfig({enabled:false}) → 服务停、网关关、端点摘除", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc11");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const svc = gw.lastService();
    const ep = endpointOf(dir);
    L.applyConfig({ enabled: false });
    assert.strictEqual(L.state().role, "none");
    assert.strictEqual(L.state().status, "disabled");
    assert.ok(lastCalls(svc, "disable").length >= 1, "service must be disabled by config fence");
    assert.strictEqual(fs.existsSync(ep), false, "endpoint must be unlinked by the owner itself");
    await wait(60);
    const handles = serverHandleCount();
    assert.ok(handles === 0 || handles === -1, "gateway must be closed");
    assert.strictEqual(L.__diag().timers, 0);
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-12] 全部分片加桩拼起来 require，零副作用（无定时器、无句柄、无监听）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const src = buildMarketGwBundleSource();
  const kinds = ["Timeout", "Immediate", "ListenSocket", "TCPSocketWrap", "TCPSocket", "DNSCHANNEL", "AsyncResource"];
  function snapshot() {
    if (typeof process.getActiveResourcesInfo !== "function") return {};
    const list = process.getActiveResourcesInfo();
    const out = {};
    for (const k of kinds) out[k] = list.filter((x) => x === k).length;
    return out;
  }
  const before = snapshot();
  const fn = new Function("require", "module", "exports", "__filename", "__dirname", "__mktCapture", src);
  const mod = { exports: {} };
  fn(require, mod, mod.exports, path.join(os.tmpdir(), "market-gw-bundle.cjs"), process.cwd(), () => {});
  const after = snapshot();
  for (const k of kinds) {
    assert.strictEqual(after[k], before[k], "resource kind " + k + " changed just by loading the bundle");
  }
  const keys = Object.keys(mod.exports).sort();
  assert.deepStrictEqual(keys, ["PROTOCOL_VERSION", "PROVIDER_ADMISSION", "VERSION", "connectGateway", "createMarketLifecycle"]);
  assert.ok(Object.isFrozen(mod.exports));
  assert.strictEqual(mod.exports.VERSION, "3.0.0-a.1");
  assert.strictEqual(mod.exports.PROTOCOL_VERSION, 1);
  const admission = mod.exports.PROVIDER_ADMISSION;
  assert.ok(Array.isArray(admission), "admission snapshot is the array-shaped registry");
  assert.ok(admission.length > 0);
  assert.ok(Object.isFrozen(admission));
  assert.ok(admission.every((p) => Object.isFrozen(p)));
  // 这里拼的是桩登记表（tests/helpers/market-gw-load.cjs，四条桩源全 BLOCKED），锁的是导出形状；
  // 真实登记表的内容由 MC-PROV-36（源码）与 MC-PROD-01（产物）锁定
  assert.ok(admission.every((p) => p && typeof p.id === "string" && p.admission === "BLOCKED"), "桩登记表全 BLOCKED 原样导出");
  assert.strictEqual(typeof mod.exports.createMarketLifecycle, "function");
  assert.strictEqual(typeof mod.exports.connectGateway, "function");
});

test("[MC-LC-15] clearCache：同步清空 L2 与 last-good、预算不变、传输层零调用、幂等", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc15");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    // 造出缓存与 last-good 的状态（桩服务上的假账本）
    svc.cacheEntries = { "quote.latest:commodity:spot:XAUUSD": { fetchedAt: 1, bytes: 128 } };
    svc.lastGood = { "quote.latest:commodity:spot:XAUUSD": { at: 1 } };
    svc.budgetUsed = 7; // 本地日预算计数
    const recBefore = gw.rec.length;
    L.clearCache(); // 同步
    L.clearCache(); // 幂等
    assert.deepStrictEqual(svc.cacheEntries, {}, "L2 cache must be empty after clearCache");
    assert.strictEqual(svc.lastGood, null, "last-good must be dropped");
    assert.strictEqual(svc.budgetUsed, 7, "local daily budget counters must be untouched");
    const transportCalls = gw.rec.slice(recBefore).filter((r) => r[0] === "transport.call");
    assert.strictEqual(transportCalls.length, 0, "clearCache must not trigger any transport call");
    assert.ok(lastCalls(svc, "clearCache").length >= 2, "service.clearCache should be delegated on owner");
    // none 时 no-op（不抛）
    L.deactivate();
    L.clearCache();
    assert.strictEqual(L.state().role, "none");
  } finally {
    L.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-16] probe：owner 委托 service.probe(源, 能力)；模块关闭 disabled；停用后 no_owner；peer 按普通 query 代理", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc16");
  const L = makeLifecycle(dir);
  try {
    const off = await L.probe("sina", "quote.latest");
    assert.strictEqual(off.error.code, "disabled", "module off must not reach any service");
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    const r = await L.probe("sina", "quote.latest");
    assert.strictEqual(r.error, null);
    const calls = lastCalls(svc, "probe");
    assert.strictEqual(calls.length, 1, "owner must delegate to service.probe");
    assert.deepStrictEqual(calls[0].slice(1), ["sina", "quote.latest"]);
    assert.strictEqual(lastCalls(svc, "query").length, 0, "probe must not fall back to a plain query when service.probe exists");
    L.deactivate();
    const stopped = await L.probe("sina", "quote.latest");
    assert.strictEqual(stopped.error.code, "no_owner");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // peer：网关协议没有 probe 动作 → 以普通 query 代理（无绕过）；providerId 不外发
  const dir2 = tmpdir("lc16-peer");
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const owner = makeLifecycle(dir2);
  const peer = makeLifecycle(dir2);
  try {
    owner.applyConfig({ enabled: true });
    await owner.activate();
    const svc = gw.lastService(); // owner 的服务（peer 不建服务；网关把请求转给它）
    peer.applyConfig({ enabled: true });
    await peer.activate();
    assert.strictEqual(peer.state().role, "peer");
    const r = await peer.probe("jin10", "news.feed");
    assert.strictEqual(r.error, null);
    assert.strictEqual(lastCalls(svc, "probe").length, 0, "peer must not trigger the owner's bypass probe");
    const q = lastCalls(svc, "query");
    assert.strictEqual(q.length, 1);
    assert.deepStrictEqual(q[0][1], { capability: "news.feed" });
  } finally {
    owner.dispose();
    peer.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test("[MC-LC-17] applyConfig 的 false / 0 值补丁不被忽略：刷新间隔 0 钳到 30、非法值按关闭（mcpEnabled 已随第二道门移除，ADR D34）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  // 回归：core 的 mktIsOwn 是「查表取值」；当布尔用时 { enabled:false } 被当成
  // 「没这个键」而静默忽略——模块关不掉。桩装载器的 mktIsOwn 已与 core 同语义。
  const dir = tmpdir("lc17");
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    const cfgSeen = () => lastCalls(svc, "applyConfig").slice(-1)[0][1];
    const token = fs.readFileSync(path.join(marketDirOf(dir), "auth"), "utf8").trim();
    L.applyConfig({ refreshBaseSeconds: 0 });        // 值为 0 的补丁：钳位到下限，不是忽略
    assert.strictEqual(cfgSeen().refreshBaseSeconds, 30);
    L.applyConfig({ refreshBaseSeconds: 9999 });
    assert.strictEqual(cfgSeen().refreshBaseSeconds, 120);
    assert.strictEqual(L.state().role, "owner", "非总开关的配置变更不停用 owner");
    L.applyConfig({ enabled: false });               // 值为 false 的总开关：必须同步停止
    assert.strictEqual(L.state().role, "none");
    assert.strictEqual(readDescriptor(dir).state, "released");
    assert.strictEqual((await L.query({ capability: "quote.latest" })).error.code, "disabled");
  } finally {
    L.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 端点路径预算（架构分册 §3.8）。真机回归：隔离实例的长 HOME 让 listen 直接报 EINVAL ----
// POSIX socket 路径按字节计，上限 macOS 103 / Linux 107。macOS 不取 Node 实测的 104：MCP 服务是 Python，
// CPython 的 socket 对 ≥104 报 AF_UNIX path too long。下面两条不写死「一定连得上」：LC-19 的 owner 是真 listen、
// 还让 Python 真连一次，上限常量偏大就翻红。
const SOCK_MAX = process.platform === "darwin" ? 103 : 107;

// 造一个 dataPath，使 <dataPath>/market/<file> 的字节数恰为 want；han=true 时用中文名（每字 3 字节）
function dataPathFor(work, file, want, han) {
  const k = want - (Buffer.byteLength(path.join(work, "market", file)) + 1);
  assert.ok(k > 0 && k <= 240, "cannot build a path of " + want + " bytes (k=" + k + ")");
  return path.join(work, (han ? "字".repeat(Math.floor(k / 3)) : "") + "x".repeat(han ? k % 3 : k));
}

test("[MC-LC-18] 端点路径超长：不建目录、不监听、不写文件，none/failed/endpoint-too-long（中文名按字节计）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  for (const han of [false, true]) {
    const work = tmpdir(han ? "lc18h" : "lc18");
    // 最短的候选 <dir>/m.s 恰好超上限 1 字节 → 两个候选都放不下
    const dataPath = dataPathFor(work, "m.s", SOCK_MAX + 1, han);
    if (han) assert.ok(Buffer.byteLength(path.join(dataPath, "market", "m.s")) > SOCK_MAX && path.join(dataPath, "market", "m.s").length < SOCK_MAX, "字符数不超、字节数超");
    assert.deepStrictEqual(I.mktEndpointForDir(path.join(dataPath, "market")), { fits: false, endpoint: "" });
    const handles = serverHandleCount();
    const svcBefore = gw.lastService(); // 桩的「最近一次装配」是进程级的：只断言没有新的装配
    gw.stubs.serviceScript = { query: scriptQueryResult() };
    const L = makeLifecycle(dataPath);
    try {
      L.applyConfig({ enabled: true });
      await L.activate();
      assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "endpoint-too-long" });
      assert.strictEqual(fs.existsSync(dataPath), false, "连 market/ 目录都不建（dataPath 本身也未建）");
      assert.strictEqual(serverHandleCount(), handles, "没有新增监听句柄");
      assert.strictEqual(gw.lastService(), svcBefore, "不装配服务");
      assert.strictEqual((await L.query({ capability: "quote.latest" })).error.code, "no_owner", "查询不抛，按无 owner 降级");
      assert.strictEqual((await L.health()).reason, "endpoint-too-long");
      // 关再开（重选路径）结论一致，仍零足迹
      L.applyConfig({ enabled: false });
      L.applyConfig({ enabled: true });
      await L.activate();
      assert.strictEqual(L.state().reason, "endpoint-too-long");
      assert.strictEqual(fs.existsSync(dataPath), false);
    } finally {
      L.dispose();
      gw.stubs.serviceScript = {};
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
});

test("[MC-LC-19] 超长回退 m.s：gw.sock 放不下而 m.s 放得下 → 以 m.s 成为 owner，描述符、第二实例与 --health 都经它连上；恰好等于上限仍用 gw.sock", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc19");
  // <dir>/gw.sock 恰好超上限 1 字节（m.s 短 4 字节 → 余 3）
  const dataPath = dataPathFor(work, "gw.sock", SOCK_MAX + 1, false);
  const mdir = marketDirOf(dataPath);
  const shortEp = path.join(mdir, "m.s");
  assert.deepStrictEqual(I.mktEndpointForDir(mdir), { fits: true, endpoint: shortEp });
  assert.strictEqual(Buffer.byteLength(shortEp), SOCK_MAX - 3);
  const bundlePath = writeBundle(work);
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const L = makeLifecycle(dataPath);
  const P = makeLifecycle(dataPath);
  const dataPath2 = dataPathFor(work, "gw.sock", SOCK_MAX, false); // 边界：恰好等于上限
  const L2 = makeLifecycle(dataPath2);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner", "m.s 要能真正 listen");
    assert.ok(fs.statSync(shortEp).isSocket(), "端点文件就是 m.s");
    assert.strictEqual(fs.existsSync(endpointOf(dataPath)), false, "不留 gw.sock，也不写半截路径");
    assert.strictEqual(readDescriptor(dataPath).endpoint, shortEp, "描述符记录的是实际端点");
    assert.strictEqual(fileMode(mdir), 0o700);
    assert.strictEqual(fileMode(path.join(mdir, "auth")), 0o600);
    // 第二实例按描述符里的端点连上 → peer
    P.applyConfig({ enabled: true });
    await P.activate();
    assert.strictEqual(P.state().role, "peer");
    assert.strictEqual(P.state().generation, L.state().generation);
    const ph = await P.health();
    assert.strictEqual(ph.role, "peer", "peer 的健康快照带 owner 视图");
    assert.strictEqual(ph.owner && ph.owner.instanceId, (await L.health()).owner.instanceId);
    // 跨进程：--health --dir 读描述符里的端点
    const st = await runNode([bundlePath, "--health", "--dir", mdir]);
    assert.strictEqual(st.status, 0, "health should be 0: " + st.stderr);
    assert.strictEqual(JSON.parse(st.stdout).role, "owner");
    P.dispose();
    L.dispose();
    assert.strictEqual(fs.existsSync(shortEp), false, "停用后摘掉自己的端点文件");
    assert.strictEqual(readDescriptor(dataPath).state, "released");
    // 边界：<dir>/gw.sock 恰好等于上限 → 仍用 gw.sock，不回退
    assert.strictEqual(I.mktEndpointForDir(marketDirOf(dataPath2)).endpoint, endpointOf(dataPath2));
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "owner", "恰好到上限仍能 listen");
    assert.ok(fs.statSync(endpointOf(dataPath2)).isSocket());
    assert.strictEqual(fs.existsSync(path.join(marketDirOf(dataPath2), "m.s")), false, "没有回退文件");
    // 跨语言边界：端点恰好等于上限时，MCP 服务用的 Python 也要能连上——macOS 上 Node 可到 104 字节，
    // CPython 的 socket 对 ≥104 直接报 AF_UNIX path too long（真机实证：引擎与命令行都正常、唯独 MCP 连不上）
    const py = await pythonConnect(endpointOf(dataPath2));
    assert.notStrictEqual(py, "TIMEOUT", "python connect 卡住");
    if (py !== "SKIP") assert.strictEqual(py, 0, "Python socket.connect 必须能连上恰好到上限的端点，退出码 " + py);
  } finally {
    L.dispose();
    P.dispose();
    L2.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-LC-13] --selftest 与 --health 的退出码（打真实临时网关）", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc13");
  const dataPath = path.join(work, "data");
  fs.mkdirSync(dataPath, { recursive: true });
  const bundlePath = writeBundle(work);
  const L = makeLifecycle(dataPath);
  try {
    // --selftest：离线，退出码 0（owner 起来之前跑，避免与本进程网关并发访问）
    const st0 = await runNode([bundlePath, "--selftest"]);
    assert.strictEqual(st0.status, 0, "selftest should pass: " + st0.stderr);
    assert.ok(st0.stdout.includes("selftest ok"));
    // 未知入口 → 2
    const st1 = await runNode([bundlePath, "--bogus"]);
    assert.strictEqual(st1.status, 2);
    // --health：无 owner → 3
    const st2 = await runNode([bundlePath, "--health", "--dir", marketDirOf(dataPath)]);
    assert.strictEqual(st2.status, 3);
    // 真实 owner 起来后 → 0
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const mdir = marketDirOf(dataPath);
    const st3 = await runNode([bundlePath, "--health", "--dir", mdir]);
    assert.strictEqual(st3.status, 0, "health should be 0: " + st3.stderr);
    const snap = JSON.parse(st3.stdout);
    assert.strictEqual(snap.role, "owner");
    // --socket 形状（引擎分册 §3）同样可用
    const st3b = await runNode([bundlePath, "--health", "--socket", endpointOf(dataPath)]);
    assert.strictEqual(st3b.status, 0, "--socket variant should be 0: " + st3b.stderr);
    // 认证失败 → 4
    const authPath = path.join(mdir, "auth");
    const realToken = fs.readFileSync(authPath, "utf8");
    fs.writeFileSync(authPath, "f".repeat(64) + "\n", { mode: 0o600 });
    const st4 = await runNode([bundlePath, "--health", "--dir", mdir]);
    assert.strictEqual(st4.status, 4, "wrong auth must exit 4");
    fs.writeFileSync(authPath, realToken, { mode: 0o600 });
    // 代际不符 → 5
    const descPath = path.join(mdir, "owner.json");
    const desc = JSON.parse(fs.readFileSync(descPath, "utf8"));
    desc.generation += 5;
    fs.writeFileSync(descPath, JSON.stringify(desc) + "\n", { mode: 0o600 });
    const st5 = await runNode([bundlePath, "--health", "--dir", mdir]);
    assert.strictEqual(st5.status, 5, "generation mismatch must exit 5");
  } finally {
    L.dispose();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

/* ---------- A-01 / A-03：监听退场保证链、排程路径自证、占位目录自愈、被取代后的回归 ---------- */

test("[MC-LC-20] 被取代的旧 owner：不删继任者的 socket、不覆盖继任者的描述符；旧 owner 随后以 peer 回归，第三个实例也以 peer 加入", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc20");
  const ep = endpointOf(dir);
  const fast = { intervals: { peerProbeMs: 300 } };
  const L1 = makeLifecycle(dir, fast);
  const L2 = makeLifecycle(dir, fast);
  const L3 = makeLifecycle(dir, fast);
  try {
    L1.applyConfig({ enabled: true });
    await L1.activate();
    assert.strictEqual(L1.state().role, "owner");
    // §5.2.5 第 4 步：L1 的端点文件被移走，继任者 L2 在原路径绑定并写下自己的描述符
    fs.renameSync(ep, ep + ".stale.moved-by-successor");
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "owner", "successor binds at the vacated path");
    const ino2 = fs.statSync(ep).ino;
    const desc2 = readDescriptor(dir);
    assert.strictEqual(desc2.instanceId, L2.__diag().instanceId);
    // 触发 L1 的自证失败（refresh 入口）。整个过程里继任者的文件一次都不能被动：改名（哪怕改名后又还回去）
    // 会更新文件的 ctime——退场前后 ctime 必须一致（macOS 实测改名会改 ctime；ino / mtime / birthtime 不变，不能当证据）
    const ctimeBefore = fs.statSync(ep, { bigint: true }).ctimeNs;
    const out = await L1.refresh({ scope: "chip" });
    assert.strictEqual(out[0].error.code, "no_owner");
    assert.strictEqual(L1.state().role, "none");
    await wait(150);                            // 等 abandon 与描述符收尾落地
    assert.strictEqual(fs.statSync(ep, { bigint: true }).ctimeNs, ctimeBefore, "deposed owner's shutdown must not touch the successor's socket path");
    assert.ok(fs.existsSync(ep), "deposed owner's shutdown must not unlink the successor's socket path");
    assert.ok(fs.lstatSync(ep).isSocket());
    assert.strictEqual(fs.statSync(ep).ino, ino2, "endpoint inode is still the successor's");
    const descAfter = readDescriptor(dir);
    assert.strictEqual(descAfter.state, "owner", "descriptor must not be overwritten as released");
    assert.strictEqual(descAfter.instanceId, desc2.instanceId, "descriptor still belongs to the successor");
    assert.strictEqual(descAfter.generation, desc2.generation);
    const h = await L2.health();                // 继任者的网关仍活着
    assert.strictEqual(h.role, "owner");
    assert.strictEqual(h.generation, L2.state().generation);
    // 旧 owner 在一个探测周期内回归为 peer（§5.4「随后按 §5.2.6 转 peer」），不会自己再当 owner
    await wait(450);
    assert.strictEqual(L1.state().role, "peer", "deposed owner rejoins as a peer of the successor");
    // 第三个实例读到的描述符是继任者的 → 以 peer 加入（不是另起一个 owner）
    L3.applyConfig({ enabled: true });
    await L3.activate();
    assert.strictEqual(L3.state().role, "peer");
    assert.strictEqual(L3.state().generation, L2.state().generation);
  } finally {
    L1.dispose();
    L2.dispose();
    L3.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-21] 服务层排程路径发起上游前的所有权自证：端点被替换后钩子不放行，并就地进入停止序", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc21");
  const ep = endpointOf(dir);
  const L = makeLifecycle(dir, { intervals: { peerProbeMs: 60000 } });
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    assert.strictEqual(typeof svc.upstreamAllowed, "function", "engine must inject the ownership hook into the service");
    assert.strictEqual(svc.upstreamAllowed(), true, "owner in good standing allows upstream");
    fs.renameSync(ep, ep + ".moved");
    fs.writeFileSync(ep, "successor's file", { mode: 0o600 });
    const allowed = svc.upstreamAllowed();      // 服务层排程器走的就是这条钩子
    assert.strictEqual(allowed, false, "deposed owner must not start a new upstream batch");
    await new Promise((r) => setImmediate(r));  // 停止序排在下一拍
    assert.strictEqual(L.state().role, "none", "engine enters the stop sequence");
    assert.ok(lastCalls(svc, "disable").length >= 1, "service is fenced");
    assert.ok(fs.existsSync(ep), "deposed owner's listener is abandoned, not closed: successor's file survives");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-22] 端点路径被非 socket 文件占住：不动它，none/failed/endpoint_blocked，不留监听与定时器", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc22");
  const mdir = marketDirOf(dir);
  fs.mkdirSync(mdir, { recursive: true });
  const ep = endpointOf(dir);
  fs.writeFileSync(
    path.join(mdir, "owner.json"),
    JSON.stringify({ v: 1, protocolVersion: 1, instanceId: "dead-instance", generation: 3, endpoint: ep, startedAt: 0, state: "owner" }) + "\n",
    { mode: 0o600 }
  );
  fs.writeFileSync(ep, "not a socket", { mode: 0o600 });
  const ino = fs.statSync(ep).ino;
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const st = L.state();
    assert.strictEqual(st.role, "none");
    assert.strictEqual(st.status, "failed");
    assert.strictEqual(st.reason, "endpoint_blocked");
    assert.strictEqual(fs.statSync(ep).ino, ino, "non-socket file at the endpoint is never touched");
    assert.strictEqual(fs.readFileSync(ep, "utf8"), "not a socket");
    assert.deepStrictEqual(fs.readdirSync(mdir).filter((n) => n.startsWith(".stale.")), [], "nothing renamed away");
    assert.strictEqual(L.__diag().timers, 0);
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-23] 监听退场的占位目录：正常停用后不留痕；残留（空目录 / 死进程标记）选举前自愈，活进程的占位不动", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc23");
  const holder = path.join(work, "h.sock");
  fs.writeFileSync(holder, "x");
  const holderIno = fs.statSync(holder).ino;
  // 自己的路径：改名挪走并删除，占位目录（含本进程 pid 标记）就位；close 后移除占位
  assert.strictEqual(I.mktRetireEndpoint(holder, holderIno), "retired");
  assert.ok(fs.lstatSync(holder).isDirectory(), "placeholder directory sits on the endpoint path");
  assert.strictEqual(fs.readFileSync(path.join(holder, "retire"), "utf8").trim(), String(process.pid));
  fs.writeFileSync(path.join(work, "probe"), "p");           // 占位期间别的名字照常可用
  assert.ok(fs.existsSync(path.join(work, "probe")));
  fs.rmSync(path.join(work, "probe"));
  I.mktPlaceholderRemove(holder);
  assert.ok(!fs.existsSync(holder), "placeholder removed after close");
  // 空目录残留 → healed
  fs.mkdirSync(holder);
  assert.strictEqual(I.mktPlaceholderHeal(holder), "healed");
  assert.ok(!fs.existsSync(holder));
  // 死进程留下的标记 → healed
  const dead = spawnSync(process.execPath, ["-e", "0"]);
  fs.mkdirSync(holder);
  fs.writeFileSync(path.join(holder, "retire"), String(dead.pid) + "\n");
  assert.strictEqual(I.mktPlaceholderHeal(holder), "healed");
  assert.ok(!fs.existsSync(holder));
  // 活进程的占位 → blocked；别的东西 → blocked
  fs.mkdirSync(holder);
  fs.writeFileSync(path.join(holder, "retire"), process.pid + "\n");
  assert.strictEqual(I.mktPlaceholderHeal(holder), "blocked");
  assert.ok(fs.existsSync(path.join(holder, "retire")));
  fs.rmSync(holder, { recursive: true, force: true });
  fs.mkdirSync(holder);
  fs.writeFileSync(path.join(holder, "other"), "o");
  assert.strictEqual(I.mktPlaceholderHeal(holder), "blocked");
  fs.rmSync(holder, { recursive: true, force: true });
  // 端到端：正常停用后目录里没有占位目录、没有 socket
  const dir = path.join(work, "data");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    L.deactivate();
    const names = fs.readdirSync(marketDirOf(dir));
    assert.ok(names.indexOf("gw.sock") < 0, "no endpoint entry left: " + names.join(","));
    assert.ok(names.indexOf("m.s") < 0);
    assert.deepStrictEqual(names.filter((n) => n.startsWith(".stale.")), [], "retire names are cleaned");
  } finally {
    L.dispose();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-LC-24] 选举在途时停用 / 关总开关 / dispose：在途选举作废，不落账 owner（不监听、不写 owner 描述符）；停用后立刻又 activate 则收尾后重新参选", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  // 上一代 owner 崩溃留下的残留：描述符仍写 owner，端点是死 socket。参选者要先探测（ECONNREFUSED 下一拍才回）、
  // 再清理、再 bind——选举在途的窗口就这么长，停用必须发生在这个窗口里才测得到
  const staleOwner = (dir) => {
    const mdir = marketDirOf(dir);
    fs.mkdirSync(mdir, { recursive: true });
    const ep = endpointOf(dir);
    fs.writeFileSync(
      path.join(mdir, "owner.json"),
      JSON.stringify({ v: 1, protocolVersion: 1, instanceId: "dead-instance", generation: 7, endpoint: ep, startedAt: 0, state: "owner" }) + "\n",
      { mode: 0o600 }
    );
    deadSocketFile(ep);
    return ep;
  };
  const cleanup = (L, dir) => { L.dispose(); fs.rmSync(dir, { recursive: true, force: true }); };
  const handlesBefore = serverHandleCount();
  // 1. deactivate()：探测还在途时停用
  const d1 = tmpdir("lc24a");
  staleOwner(d1);
  const L1 = makeLifecycle(d1);
  try {
    L1.applyConfig({ enabled: true });
    const starting = L1.activate();
    L1.deactivate();
    await starting;
    const st = L1.state();
    assert.strictEqual(st.role, "none", "停用后不得落账 owner（旧实现：选举继续走完确认流程，模块已关却还在当 owner）");
    assert.strictEqual(st.reason, "deactivated", "状态保持调用方停用时留下的样子");
    assert.strictEqual(readDescriptor(d1).instanceId, "dead-instance", "没写自己的 owner 描述符");
    assert.strictEqual(L1.__diag().timers, 0, "零定时器");
    assert.strictEqual(serverHandleCount(), handlesBefore, "零遗留监听");
  } finally {
    cleanup(L1, d1);
  }
  // 2. 停用后同一拍又 activate（停用后立刻重启：第二个调用方复用在途启动）→ 收尾后按新代次重新参选，真正成为 owner
  const d2 = tmpdir("lc24b");
  const ep2 = staleOwner(d2);
  const L2 = makeLifecycle(d2);
  try {
    L2.applyConfig({ enabled: true });
    const p1 = L2.activate();
    L2.deactivate();
    const p2 = L2.activate();                         // activate 是 async 函数，每次调用各包一层 Promise，但等的是同一次在途启动
    await Promise.all([p1, p2]);
    assert.strictEqual(L2.state().role, "owner", "重新启用后以新代次重新参选");
    assert.strictEqual(L2.state().generation, 8, "代际 = 旧描述符 + 1");
    assert.ok(fs.statSync(ep2).isSocket(), "端点是自己的 socket");
    assert.strictEqual(readDescriptor(d2).instanceId, L2.__diag().instanceId, "描述符是自己");
  } finally {
    cleanup(L2, d2);
  }
  // 3. applyConfig({ enabled:false })：关总开关同样作废在途选举，状态停在 disabled
  const d3 = tmpdir("lc24c");
  staleOwner(d3);
  const L3 = makeLifecycle(d3);
  try {
    L3.applyConfig({ enabled: true });
    const p3 = L3.activate();
    L3.applyConfig({ enabled: false });
    await p3;
    assert.strictEqual(L3.state().role, "none", "关总开关后不得落账 owner");
    assert.strictEqual(L3.state().status, "disabled");
    assert.strictEqual(readDescriptor(d3).instanceId, "dead-instance");
  } finally {
    cleanup(L3, d3);
  }
  // 4. dispose()：选举在途时销毁，不留监听
  const d4 = tmpdir("lc24d");
  staleOwner(d4);
  const L4 = makeLifecycle(d4);
  L4.applyConfig({ enabled: true });
  const p4 = L4.activate();
  L4.dispose();
  await p4;
  assert.strictEqual(L4.state().role, "none", "dispose 后不得落账 owner");
  assert.strictEqual(serverHandleCount(), handlesBefore, "dispose 后零遗留监听");
  cleanup(L4, d4);
});

test("[MC-LC-25] 回归链发起的选举在途时停用：引擎不复活——作废后不再排回归定时器，继任者随后下线也不重新参选、不落账 owner，状态停在停用时留下的样子", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  // 不依赖修复才加的旋钮（探测超时等）：把引擎整体退回修复前的实现，这条用例也必须变红。
  // 「继任者」：在原路径监听，对握手立刻回 unauthorized（不是「明确无监听」，参选者只能退避重探，选举因此停在途）；
  // 停用之后由测试让它下线（关监听、删 socket）——修复前的引擎会在在途选举耗尽后再排一次回归，随即无人占位而重新落账 owner
  const dir = tmpdir("lc25");
  const ep = endpointOf(dir);
  const L = makeLifecycle(dir, { intervals: { peerProbeMs: 60 } });
  let offline = false;
  const sockets = new Set();
  const successor = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {});
    sock.on("data", () => { if (!offline) sock.write(JSON.stringify({ ok: false, error: "unauthorized" }) + "\n"); });
  });
  const goOffline = () => new Promise((resolve) => {
    offline = true;
    for (const s of sockets) s.destroy();   // server.close() 要等在途连接结束才回调：先掐掉可能挂着的握手连接
    successor.close(() => { try { fs.unlinkSync(ep); } catch (e) { /* 已不在 */ } resolve(); });
  });
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    fs.renameSync(ep, ep + ".stale.moved-by-successor");
    await new Promise((resolve) => successor.listen(ep, resolve));
    fs.writeFileSync(
      path.join(marketDirOf(dir), "owner.json"),
      JSON.stringify({ v: 1, protocolVersion: 1, instanceId: "successor", generation: 2, endpoint: ep, startedAt: 0, state: "owner" }) + "\n",
      { mode: 0o600 }
    );
    const out = await L.refresh({ scope: "chip" });   // 触发自证失败 → 失去所有权 → 回归循环
    assert.strictEqual(out[0].error.code, "no_owner");
    assert.strictEqual(L.state().role, "none");
    await wait(120);                                   // 回归定时器（60ms）已触发：首轮探测已被拒，选举停在 250ms 退避里
    L.deactivate();                                    // 选举在途时停用
    assert.strictEqual(L.state().reason, "deactivated");
    await wait(280);
    assert.strictEqual(L.__diag().timers, 0, "作废收尾后不再排回归定时器");
    await goOffline();                                 // 继任者下线：此刻若还有人在跑选举，就会把自己选成 owner
    await wait(3000);                                  // 远超修复前「在途选举耗尽（≈1.8s）→ 再排回归 → 重新参选」所需的时间
    const st = L.state();
    assert.strictEqual(st.role, "none", "停用后引擎不得经回归链复活、重新落账 owner");
    assert.strictEqual(st.reason, "deactivated", "状态保持停用时留下的样子，不被选举失败态覆盖");
    assert.strictEqual(L.__diag().timers, 0);
    assert.strictEqual(readDescriptor(dir).instanceId, "successor", "没动继任者的描述符");
    assert.ok(!fs.existsSync(ep), "没人在继任者下线后重新占住端点");
  } finally {
    L.dispose();
    await new Promise((resolve) => (successor.listening ? successor.close(resolve) : resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-26] listen 已发起、尚未成功的那一拍关总开关：刚占的端口按退场流程收掉，bind 入口已建好的服务实例停掉，状态停在 disabled", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc26");
  const ep = endpointOf(dir);
  const L = makeLifecycle(dir);
  // 在 server.listen() 被调用的同一拍里关总开关：此时服务实例已由 bind 入口建好并 enable，端口还没 listen 成功——
  // 这是「作废收尾」里唯一会出现「服务已建、角色未落账」的窗口；从测试代码里用定时器去卡这一拍卡不准，所以挂在这里
  const realListen = net.Server.prototype.listen;
  let fire = null;
  net.Server.prototype.listen = function () {
    const r = realListen.apply(this, arguments);
    if (fire) { const f = fire; fire = null; f(); }
    return r;
  };
  try {
    const handlesBefore = serverHandleCount();
    fire = () => L.applyConfig({ enabled: false });
    L.applyConfig({ enabled: true });
    await L.activate();
    const st = L.state();
    assert.strictEqual(st.role, "none", "关总开关后不得落账 owner");
    assert.strictEqual(st.status, "disabled");
    const svc = gw.lastService();
    assert.ok(svc && svc.calls.some((c) => c[0] === "enable"), "前提：服务实例确实在 listen 之前就建好并启用了（否则测不到目标分支）");
    assert.strictEqual(svc.enabled, false, "作废收尾把已建好的服务实例停掉");
    assert.strictEqual(svc.calls.filter((c) => c[0] === "disable").length, 1, "恰好停一次");
    assert.strictEqual(serverHandleCount(), handlesBefore, "刚占的端口按退场流程收掉，零遗留监听");
    assert.strictEqual(L.__diag().timers, 0, "零定时器");
    assert.ok(!fs.existsSync(ep), "端口路径没留下 socket，也没留下占位目录");
    assert.ok(!fs.existsSync(path.join(marketDirOf(dir), "owner.json")), "没写描述符");
    const off = await L.query({ capability: "quote.latest" });
    assert.strictEqual(off.error.code, "disabled", "停掉之后查询按关闭口径应答");
  } finally {
    net.Server.prototype.listen = realListen;
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-27] listen 失败的那一拍选举已被作废：不发起端点清理（死 socket 原样留在路径上、不留改名文件），状态停在 disabled", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc27");
  const ep = endpointOf(dir);
  fs.mkdirSync(marketDirOf(dir), { recursive: true });
  deadSocketFile(ep);                                   // 上一代 owner 崩溃留下的死 socket：listen 报 EADDRINUSE，正常流程走六步清理后接管
  const inoDead = fs.statSync(ep).ino;
  const L = makeLifecycle(dir);
  const realListen = net.Server.prototype.listen;
  let fire = null;
  net.Server.prototype.listen = function () {
    const r = realListen.apply(this, arguments);
    if (fire) { const f = fire; fire = null; f(); }     // listen 已发起、失败事件还没到：此时关总开关
    return r;
  };
  try {
    const handlesBefore = serverHandleCount();
    fire = () => L.applyConfig({ enabled: false });
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "none");
    assert.strictEqual(L.state().status, "disabled");
    assert.ok(fs.lstatSync(ep).isSocket() && fs.statSync(ep).ino === inoDead, "死 socket 原样留在路径上（inode 不变）：作废后没有发起端点清理，也没有清理后重新绑定");
    assert.ok(fs.readdirSync(marketDirOf(dir)).every((n) => !n.startsWith(".stale.")), "没有留下清理用的改名文件");
    assert.strictEqual(L.__diag().timers, 0);
    assert.strictEqual(serverHandleCount(), handlesBefore, "零遗留监听");
  } finally {
    net.Server.prototype.listen = realListen;
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-28] market/ 被预置成符号链接时不启用：不跟随链接、不 chmod 目标目录、不写文件，none/failed/unconfigured", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc28");
  const dataPath = path.join(work, "data");
  const elsewhere = path.join(work, "elsewhere");
  fs.mkdirSync(dataPath, { recursive: true });
  fs.mkdirSync(elsewhere, { mode: 0o755 });
  const link = path.join(dataPath, "market");
  fs.symlinkSync(elsewhere, link, "dir");
  const modeBefore = fileMode(elsewhere);
  const svcBefore = gw.lastService(); // 桩的「最近一次装配」是进程级的：只断言没有新的装配
  const L = makeLifecycle(dataPath);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "unconfigured" });
    assert.ok(fs.lstatSync(link).isSymbolicLink(), "链接本身不动");
    assert.deepStrictEqual(fs.readdirSync(elsewhere), [], "目标目录里没有写任何文件（此前会顺着链接建 socket 与描述符）");
    assert.strictEqual(fileMode(elsewhere), modeBefore, "目标目录的权限位不变（此前 chmod 0700 会作用到链接目标）");
    assert.strictEqual(gw.lastService(), svcBefore, "不装配服务");
    assert.strictEqual((await L.health()).reason, "unconfigured");
    assert.strictEqual((await L.query({ capability: "quote.latest" })).error.code, "no_owner", "查询不抛，按无 owner 降级");
  } finally {
    L.dispose();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// 层间接缝（第十轮独立审查 MAJOR）：登记表归服务所有，引擎只交配置与准入表。此前引擎自建登记表注入、
// 不交配置——服务不知道哪些源启用，候选链恒为空；运行期改路由 / 启用状态也到不了登记表。
// 四源全 BLOCKED 时两层各自的单测都看不出来，所以这条用例让引擎装配一个真实服务（真实登记表 + 真实路由器）。
test("[MC-LC-29] 引擎 → 真实服务的配置接缝：启动时候选链就是配置里的启用集合；运行期改启用状态 / 路由经引擎 applyConfig 即刻生效", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const work = tmpdir("lc29");
  const dataPath = work; // 目录要已存在：引擎只负责在 dataPath 下建 market/（宿主激活前 mkdir -p）
  const admission = ["sina", "tencent"].map((id) => ({ id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }));
  const real = loadMarket({ layers: ["core", "transport", "providers", "services"], expose: ["mktCreateService", "mktBuildRegistry", "mktErr"] });
  const gwReal = loadMarketGw({ admission });
  // 引擎若还要自己建登记表，也用真实的建（修复前的引擎就是这样）：两种实现下这条用例比的都是真实路由结果
  gwReal.stubs.buildRegistry = (input) => real.mktBuildRegistry(input);
  let fetches = 0;
  gwReal.stubs.createService = (deps) => real.mktCreateService(Object.assign({}, deps, {
    transport: { fetch() { fetches++; throw real.mktErr("network", "injected transport down"); } },
  }));
  const L = gwReal.exports.createMarketLifecycle({ dataPath });
  const tried = async (id) => {
    const r = await L.query({ capability: "quote.latest", instrumentId: "index:HKEX:HSI", requestId: id });
    assert.equal(r.error && r.error.code, "network", id + "：候选链里的源都真实走过并失败（不是「无已准入源」）");
    return r.source.fallbackFrom.slice();
  };
  const handlesBefore = serverHandleCount();
  try {
    L.applyConfig({ enabled: true, providers: { sina: { enabled: false }, tencent: { enabled: true } } });
    await L.activate();
    assert.equal(L.state().role, "owner");
    assert.deepEqual(await tried("q1"), ["tencent"], "启动时：候选链就是引擎配置里的启用集合（此前服务拿不到配置，候选链恒为空）");
    L.applyConfig({ providers: { sina: { enabled: true }, tencent: { enabled: true } } });
    assert.deepEqual(await tried("q2"), ["sina", "tencent"], "运行期启用一个源：经引擎 applyConfig 即刻进入候选链，按默认优先级排在前面（此前要等下次启动）");
    L.applyConfig({ routes: { "quote.latest": ["tencent", "sina"] } });
    assert.deepEqual(await tried("q3"), ["tencent", "sina"], "运行期改路由：候选顺序即刻反过来（此前引擎注入的登记表让服务侧的重建短路）");
    assert.equal(fetches, 5, "上游调用数 = 每一问走过的候选数之和：没有多余的请求");
    // 真实服务 + 真实网关跑过一轮之后的退场也要干净：后面的用例只拿各自的相对基线，抓不到这里的绝对泄漏
    L.dispose();
    assert.strictEqual(L.__diag().timers, 0, "dispose 后零定时器");
    await wait(60);
    const handles = serverHandleCount();
    assert.ok(handles === -1 || handles === handlesBefore, "dispose 后零遗留监听：" + handles + " / " + handlesBefore);
  } finally {
    L.dispose(); // 幂等：上面断言失败时也保证退场
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// 同一处接缝的另一半：配置要交给「已经建好、还没自证为 owner」的服务（MC-LC-26 那个窗口）。此前只在已是
// owner 时才交，这一拍的变更要等下一次改设置才到服务。卡这一拍的手法与 MC-LC-26 相同。
test("[MC-LC-30] 服务已建、角色尚未落账的那一拍改配置：配置照常交给服务（恰好一次、内容是合并后的全量配置），随后正常成为 owner", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc30");
  const L = makeLifecycle(dir);
  const realListen = net.Server.prototype.listen;
  let fire = null;
  net.Server.prototype.listen = function () {
    const r = realListen.apply(this, arguments);
    if (fire) { const f = fire; fire = null; f(); }
    return r;
  };
  try {
    fire = () => L.applyConfig({ providers: { sina: { enabled: true } }, refreshBaseSeconds: 90 });
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner", "前提：这一拍改配置不打断选举");
    const svc = gw.lastService();
    assert.ok(svc && svc.calls.some((c) => c[0] === "enable"), "前提：服务实例在 listen 之前就建好并启用了（否则测不到目标分支）");
    const forwarded = svc.calls.filter((c) => c[0] === "applyConfig");
    assert.strictEqual(forwarded.length, 1, "那一拍的配置变更交给了服务恰好一次（此前要等下一次改设置才交）");
    assert.deepStrictEqual(forwarded[0][1].providers, { sina: { enabled: true } });
    assert.strictEqual(forwarded[0][1].refreshBaseSeconds, 90);
    assert.strictEqual(forwarded[0][1].enabled, true, "交的是合并后的全量配置：总开关状态也在里面");
  } finally {
    net.Server.prototype.listen = realListen;
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 手动刷新完整 spec 透传（D19/E03）：挂载层把 {scope, instrumentId?, range?} 原样传给 L.refresh，
// 引擎转交 service.refresh(spec)——watchlist 由引擎解析 cfg.market_watchlist.items 以 instrumentIds
// 携带（服务层不读配置文件）、chip 由引擎解析 cfg.market_chip_instrument 传入。
test("[MC-LC-31] 手动刷新完整 spec 透传（owner）：service.refresh 收到 {scope, instrumentId?, range?}，watchlist 携带配置自选、chip 携带配置芯片", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc31");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({
      enabled: true,
      market_watchlist: { items: ["x:y:1", "x:y:2"], highFreq: ["x:y:1"], groups: {} },
      market_chip_instrument: "x:chip:9",
    });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    await L.refresh({ scope: "watchlist" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1],
      { scope: "watchlist", instrumentIds: ["x:y:1", "x:y:2"] }, "watchlist：引擎把配置自选以 instrumentIds 携带");
    await L.refresh({ scope: "quote", instrumentId: "x:y:1", range: "4h" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1],
      { scope: "quote", instrumentId: "x:y:1", range: "4h" }, "quote：instrumentId + range 原样透传");
    await L.refresh({ scope: "quote", instrumentId: "x:y:1" });
    const fq = lastCalls(svc, "refresh").pop()[1];
    assert.strictEqual(fq.range, undefined, "range 缺省时不伪造字段（服务层缺省 1d）");
    await L.refresh({ scope: "chip" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1],
      { scope: "chip", instrumentId: "x:chip:9" }, "chip：引擎解析配置芯片品种传入");
    // 未配置自选 / 芯片：fail-closed 空表 / 缺省由服务层兜底
    const dir2 = tmpdir("lc31b");
    const L2 = makeLifecycle(dir2);
    try {
      L2.applyConfig({ enabled: true });
      await L2.activate();
      const svc2 = gw.lastService();
      await L2.refresh({ scope: "watchlist" });
      assert.deepStrictEqual(lastCalls(svc2, "refresh").pop()[1],
        { scope: "watchlist", instrumentIds: [] }, "没配置自选：空数组（服务层零任务）");
      await L2.refresh({ scope: "chip" });
      assert.deepStrictEqual(lastCalls(svc2, "refresh").pop()[1],
        { scope: "chip", instrumentId: "commodity:spot:XAUUSD" }, "没配置芯片：缺省默认芯片（服务层兜底口径一致）");
    } finally {
      L2.dispose();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// peer 路径同语义（架构分册 §4.2 refresh 行）：watchlist/quote/chip 都按对应查询代理到 owner；
// 本地就能判定的失败（空自选、quote 缺 instrumentId）不出代理请求。
test("[MC-LC-32] 手动刷新完整 spec 透传（peer 同语义）：watchlist 代理 quote.batch（instrumentIds 进 params）、quote 同刷报价与分时、缺 instrumentId / 空自选本地回码零代理", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lc32");
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const L1 = makeLifecycle(dir);
  const L2 = makeLifecycle(dir);
  try {
    L1.applyConfig({ enabled: true, market_watchlist: { items: ["x:y:1", "x:y:2"] }, market_chip_instrument: "x:chip:9" });
    await L1.activate();
    L2.applyConfig({ enabled: true, market_watchlist: { items: ["x:y:1", "x:y:2"] }, market_chip_instrument: "x:chip:9" });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer");
    const ownerSvc = gw.lastService();
    // watchlist → quote.batch，instrumentIds 在 params
    const rw = await L2.refresh({ scope: "watchlist" });
    assert.strictEqual(rw.length, 1);
    assert.deepStrictEqual(lastCalls(ownerSvc, "query").pop()[1],
      { capability: "quote.batch", params: { instrumentIds: ["x:y:1", "x:y:2"] } }, "peer watchlist 同语义：instrumentIds 进 params");
    // quote → quote.latest + chart.intraday 两笔代理
    const rq = await L2.refresh({ scope: "quote", instrumentId: "x:y:1", range: "4h" });
    assert.strictEqual(rq.length, 2);
    const qcalls = lastCalls(ownerSvc, "query").slice(-2).map((c) => c[1]);
    assert.deepStrictEqual(qcalls, [
      { capability: "quote.latest", instrumentId: "x:y:1", params: {} },
      { capability: "chart.intraday", instrumentId: "x:y:1", params: { range: "4h" } },
    ], "peer quote 同语义：报价 + 分时两笔");
    // chip → quote.latest 配置芯片
    const rc = await L2.refresh({ scope: "chip" });
    assert.strictEqual(rc.length, 1);
    assert.deepStrictEqual(lastCalls(ownerSvc, "query").pop()[1],
      { capability: "quote.latest", instrumentId: "x:chip:9", params: {} }, "peer chip 同语义：配置芯片品种");
    // 本地判定：空自选 / 缺 instrumentId → 不发代理请求
    const before = lastCalls(ownerSvc, "query").length;
    const L3 = makeLifecycle(dir);
    try {
      L3.applyConfig({ enabled: true });
      await L3.activate();
      assert.strictEqual(L3.state().role, "peer");
      assert.deepStrictEqual(await L3.refresh({ scope: "watchlist" }), [], "peer 空自选：零任务零代理");
      const rq0 = await L3.refresh({ scope: "quote" });
      assert.strictEqual(rq0.length, 1);
      assert.strictEqual(rq0[0].error.code, "invalid_data", "peer quote 缺 instrumentId：invalid_data");
    } finally {
      L3.dispose();
    }
    assert.strictEqual(lastCalls(ownerSvc, "query").length, before, "本地判定的失败不出代理请求");
  } finally {
    gw.stubs.serviceScript = {};
    L1.dispose();
    L2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
