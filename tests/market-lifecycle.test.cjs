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

// 行情引擎自 2026-12-15 起在 win32 上同样运行（端点是命名管道，架构分册 §5.8）。选举 / peer / 停用 / 事件 /
// 配置接缝 / 命令行 / 崩溃接管这些用例两平台都跑，端点取法按平台分（endpointOf）；只有「端点是一个 socket 文件」的
// 用例是 POSIX 专属——路径预算（§3.8）、stale 清理六步、inode 自守、改名＋占位目录的退场序列、0700 / 属主校验、
// 被取代的 owner（含回归链在途：靠「端点文件被改名」造被取代）、端点路径被非 socket 文件占住——在 Windows 上
// 显式跳过并写明原因（不留静默通过的空用例）。
const WIN = process.platform === "win32";
const POSIX_SOCKET_ONLY = WIN && "POSIX socket 文件语义专属（命名管道没有 inode、没有残留端点文件、没有路径预算）";
// MC-LC-25 的「被取代」靠把在任者的端点文件改名、让继任者占位来造：命名管道先到先得，在任者不放手没人能占名，这个构造在
// Windows 上做不出来。那边只是部分等效覆盖：MC-LC-24 锁「选举在途时停用 → 作废、不落账 owner、停用后立刻 activate 则
// 重新参选」，MC-LC-W4 锁 peer 探测循环与代理请求；本条特有的两点——作废后不再排回归链的定时器、继任者随后下线也不
// 重新参选——在 Windows 上没有用例覆盖（零覆盖，如实记在这里）
const POSIX_DISPLACED_ONLY = WIN && "被取代（端点文件被改名让位）在命名管道上造不出来；Windows 上仅部分等效覆盖（MC-LC-24 / MC-LC-W4），回归链作废后不再排定时器、继任者下线不重新参选两点未覆盖";


function tmpdir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mclw-" + label + "-"));
}

function marketDirOf(dataPath) {
  return path.join(dataPath, "market");
}

// 平台合适的端点：POSIX＝<dataPath>/market/gw.sock；win32＝按 market 目录算出的命名管道名（用引擎自己的算法，不另抄一份）
function endpointOf(dataPath) {
  return WIN ? I.mktPipeNameForDir(marketDirOf(dataPath)) : path.join(marketDirOf(dataPath), "gw.sock");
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
  // win32 上命名管道句柄叫 PipeWrap（2026-12-15 实测：在听 1、有一条连接 3、关净 0）——不数它，「零遗留监听」就是空断言。
  // 只在 win32 上计入：POSIX 的 UDS 句柄也叫 PipeWrap、此前不在计数里，那边的断言口径保持不变
  const kinds = ["ListenSocket", "TCPSocketWrap", "TCPSocket"].concat(WIN ? ["PipeWrap"] : []);
  return process.getActiveResourcesInfo().filter((k) => kinds.indexOf(k) >= 0).length;
}

/* 句柄回到基线。win32：PipeWrap 的回收比 POSIX 晚一两拍（在途的探测 / 刚关的监听实例要先走完 close），且测试进程自己的
 * stdout 也是一条 PipeWrap——只能相对基线断言，并有界等到回到基线再报（实测 50–60ms 内归零）。
 * POSIX 维持原同步断言：absolute＝原写法「归零」（handles === 0 || handles === -1），否则「回到基线」；那边 CI 本机跑不了，口径不动。 */
async function assertHandlesClean(before, msg, absolute) {
  if (!WIN) {
    const now = serverHandleCount();
    if (absolute) assert.ok(now === 0 || now === -1, msg);
    else assert.strictEqual(now, before, msg);
    return;
  }
  const deadline = Date.now() + 1500;
  while (serverHandleCount() > before && Date.now() < deadline) await wait(25);
  assert.ok(serverHandleCount() <= before, msg + "（句柄 " + serverHandleCount() + " / 基线 " + before + "）");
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
// 连一下端点只看结果码（win32 用例区分「名字已消失」ENOENT 与「还在」）：连上＝connected
function connectCode(endpoint) {
  return new Promise((resolve) => {
    const s = net.connect(endpoint);
    const timer = setTimeout(() => { s.destroy(); resolve("TIMEOUT"); }, 3000);
    s.on("error", (e) => { clearTimeout(timer); resolve(e.code || "ERROR"); });
    s.on("connect", () => { clearTimeout(timer); s.destroy(); resolve("connected"); });
  });
}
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

test("[MC-LC-01] 首个参选者成为 owner，描述符与认证材料落盘且权限正确", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc01");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const st = L.state();
    assert.strictEqual(st.role, "owner");
    assert.strictEqual(st.status, "active");
    const mdir = marketDirOf(dir);
    if (WIN) {
      // win32：没有 POSIX 权限位（Node 的 chmod 只动只读位），落盘文件的访问控制靠数据目录继承的 NTFS ACL；
      // 端点是命名管道、不落文件。这里钉「目录是建出来的真目录、本身不是链接 / 目录联接」
      const dst = fs.lstatSync(mdir);
      assert.ok(dst.isDirectory() && !dst.isSymbolicLink(), "market dir must be a real directory (not a link)");
      assert.ok(!fs.readdirSync(mdir).includes("gw.sock"), "win32 端点是命名管道：目录里没有 socket 文件");
    } else {
      assert.strictEqual(fileMode(mdir), 0o700, "market dir must be 0700");
    }
    const descPath = path.join(mdir, "owner.json");
    assert.ok(fs.existsSync(descPath));
    if (!WIN) assert.strictEqual(fileMode(descPath), 0o600, "owner.json must be 0600");
    const desc = JSON.parse(fs.readFileSync(descPath, "utf8"));
    assert.strictEqual(desc.state, "owner");
    assert.strictEqual(desc.instanceId, L.__diag().instanceId);
    assert.ok(desc.generation >= 1);
    assert.strictEqual(desc.endpoint, endpointOf(dir));
    if (WIN) assert.match(desc.endpoint, /^\\\\\.\\pipe\\zusage-market-[0-9a-f]{16}$/, "win32 端点名＝管道前缀＋market 目录规范形式的哈希前 16 位（架构分册 §5.8）");
    const authPath = path.join(mdir, "auth");
    if (!WIN) assert.strictEqual(fileMode(authPath), 0o600, "auth must be 0600");
    const token = fs.readFileSync(authPath, "utf8").trim();
    assert.match(token, /^[0-9a-f]{64}$/, "auth material must be 64 hex chars");
    if (WIN) {
      // 端点确实在监听、而且是我：以 peer 身份探测，应答里的 instanceId 就是自己的
      const pr = await I.mktProbeOwner(endpointOf(dir), { token: token, instanceId: "lc01-probe", timeoutMs: 2000 });
      assert.ok(pr.alive && pr.reply && pr.reply.instanceId === desc.instanceId, "endpoint must be our listening named pipe: " + JSON.stringify(pr));
    } else {
      assert.ok(fs.statSync(endpointOf(dir)).isSocket(), "endpoint must be a real socket");
    }
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-02] 已有存活 owner 时第二个成为 peer（不 bind、不写描述符）", { timeout: 15000 }, async () => {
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
    if (WIN) {
      // win32：端点是命名管道，stat 拿到的编号不是身份（架构分册 §5.8）。等价的不变量＝名字先到先得，peer 加入动不了
      // owner——L1 仍是 owner，且端点上应答的仍是描述符里的那个在任者
      assert.strictEqual(L1.state().role, "owner", "L1 stays owner after the peer joins");
      const pr = await I.mktProbeOwner(endpointOf(dir), { token: fs.readFileSync(path.join(marketDirOf(dir), "auth"), "utf8").trim(), instanceId: "lc02-probe", timeoutMs: 2000 });
      assert.ok(pr.alive && pr.reply && pr.reply.instanceId === desc1.instanceId, "endpoint must still answer as the owner on record: " + JSON.stringify(pr));
    } else {
      assert.strictEqual(I.mktEndpointIno(endpointOf(dir)), ino1, "endpoint file must be untouched");
    }
    assert.strictEqual(L2.state().generation, L1.state().generation);
  } finally {
    L1.dispose();
    L2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 凭据备忘录（2026-12-07 引入；V4 起升格为 Map、逐档补投，见下方 [V4-LC-01]）：挂载层 boot 是
// 「先 setCredential 再 activate」，owner 未就位时不得丢——丢了 needsCredential 源整个不在册。
// V4 变更：凭据档样本原 jin10（已 BLOCKED 退役，不再需要凭据）→ 现 tickflow / finnhub（APPROVED +
// needsCredential，默认关闭）。
// 观察点用桩 service 的调用记录（真实登记门语义由 market-service.test.cjs 侧钉住）。
function lastSvcCalls() {
  const S = gw.internals.lastService();
  return S ? S.calls : [];
}

test("[MC-LC-33] setCredential 先于 activate：owner 就位后备忘录补投到 service", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc33");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    L.setCredential("tickflow", "sk-lc33-test");   // 故意压着 boot 顺序：此刻还没有 service（V4 变更：样本原 jin10 → 现 tickflow）
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const hit = lastSvcCalls().find((c) => c[0] === "setCredential" && c[1] === "tickflow" && c[2] === "<set>");
    assert.ok(hit, "owner 就位后应把备忘录里的凭据补投给 service");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-34] setCredential 在停用窗口调用：再激活后新 service 实例同样补投", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc34");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    L.deactivate();
    L.setCredential("tickflow", "sk-lc34-test");   // 停用窗口：无 service 可投，只能靠备忘录（V4 变更：样本原 jin10 → 现 tickflow）
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const fresh = gw.internals.lastService();
    assert.ok(fresh && fresh.enabled, "再激活应创建并启用新 service 实例");
    const hit = fresh.calls.find((c) => c[0] === "setCredential" && c[1] === "tickflow" && c[2] === "<set>");
    assert.ok(hit, "新实例创建时应拿到备忘录凭据");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-35] setCredential 清空（null）经备忘录补投：新实例收到清空指令（出册语义）", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc35");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    L.setCredential("tickflow", "sk-lc35-a");
    L.setCredential("tickflow", null);   // 清空也走备忘录：重建后凭据必须是「无」（V4 变更：样本原 jin10 → 现 tickflow）
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const clears = lastSvcCalls().filter((c) => c[0] === "setCredential" && c[1] === "tickflow" && c[2] === null);
    assert.ok(clears.length >= 1, "备忘录的 null 值应补投给 service（凭据清空→needsCredential 源出册）");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-36] owner 在位换值后再重建：补投的是最新值而非旧值", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc36");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    L.setCredential("tickflow", "sk-lc36-a");   // owner 在位：直投 service1 + memo 同步更新（V4 变更：样本原 jin10 → 现 tickflow）
    L.setCredential("tickflow", null);          // 后值清空：memo 必须被覆盖成 null
    L.deactivate();
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const fresh = gw.internals.lastService();
    assert.ok(fresh && fresh.enabled, "再激活应创建并启用新 service 实例");
    const tickflowCalls = fresh.calls.filter((c) => c[0] === "setCredential" && c[1] === "tickflow");
    assert.ok(tickflowCalls.length >= 1, "重建实例应收到备忘录补投");
    assert.equal(tickflowCalls[tickflowCalls.length - 1][2], null, "补投的是 memo 最新值（null），不得回退成旧字符串");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-03] stale 端点文件按六步清理后成为 owner，代际 +1", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-04] 存活 owner 的 socket 绝不会被删：参选者探测成功转 peer，端点 inode 不变", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-05] owner 进程被 SIGKILL 后参选者接管（代际 +1）", { timeout: 15000 }, async () => {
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
    child.kill("SIGKILL");   // win32 上即 TerminateProcess
    child = null;
    await wait(300); // 让内核回收监听、socket 文件残留
    if (WIN) {
      // win32：管道随持有进程消亡立即消失（2026-12-15 实测）——没有残留端点文件要清理，参选者探测得「明确无监听」(ENOENT) 后直接参选
      assert.strictEqual(await connectCode(endpointOf(dataPath)), "ENOENT", "named pipe vanishes with its owner process");
    } else {
      assert.ok(fs.existsSync(endpointOf(dataPath)), "SIGKILL leaves the socket file behind");
    }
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

test("[MC-LC-06] 3 个参选者同时启动（子进程）→ 恰好一个 owner", { timeout: 15000 }, async () => {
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

test("[MC-LC-07] 自证发现端点被替换（inode 变了）→ 同步停止，之后不再有新的上游调用", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-08] 有在途请求时 deactivate() 在 300ms 内完成，服务被 disable，描述符写 released，定时器与句柄归零", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc08");
  const L = makeLifecycle(dir);
  const handlesBase = serverHandleCount();   // win32 上测试进程自己的 stdout 就是一条 PipeWrap：只能相对基线断言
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
    await assertHandlesClean(handlesBase, "no listen/socket handles should remain", true);   // POSIX 维持原「归零」断言
    // 幂等
    L.deactivate();
    assert.strictEqual(L.state().role, "none");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-09] peer 经网关代理查询带回 owner 的结果；owner 不在时得 no_owner", { timeout: 15000 }, async () => {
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

test("[MC-LC-10] 事件出口：服务层代际 ≠ 选举代际的事件照常送达并改写为选举代际；被替换的旧服务实例的迟到事件丢弃；在途请求随 disable 以 cancelled 结算", { timeout: 15000 }, async () => {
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

test("[MC-LC-11] applyConfig({enabled:false}) → 服务停、网关关、端点摘除", { timeout: 15000 }, async () => {
  const dir = tmpdir("lc11");
  const L = makeLifecycle(dir);
  const handlesBase = serverHandleCount();
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const svc = gw.lastService();
    const ep = endpointOf(dir);
    L.applyConfig({ enabled: false });
    assert.strictEqual(L.state().role, "none");
    assert.strictEqual(L.state().status, "disabled");
    assert.ok(lastCalls(svc, "disable").length >= 1, "service must be disabled by config fence");
    if (!WIN) assert.strictEqual(fs.existsSync(ep), false, "endpoint must be unlinked by the owner itself");
    await wait(60);
    if (WIN) {
      // win32：端点是命名管道、不落文件（existsSync 对管道名恒假，不能当存活判定）——owner 自己关掉网关后名字不再可连
      assert.notStrictEqual(await connectCode(ep), "connected", "gateway must be closed: the pipe name must no longer accept connections");
    }
    await assertHandlesClean(handlesBase, "gateway must be closed", true);   // POSIX 维持原「归零」断言
    assert.strictEqual(L.__diag().timers, 0);
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-12] 全部分片加桩拼起来 require，零副作用（无定时器、无句柄、无监听）", { timeout: 15000 }, async () => {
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
  // V4 变更：导出从 5 个键扩大到 13 个（新增 PROVIDER_DEFAULTS / CAPABILITIES / LOCAL_CAPABILITIES /
  // LIMITS / TTL / DEFAULT_WATCHLIST / DEFAULT_CHIP_INSTRUMENT / core 只读面）；gateway/lifecycle 桩
  // 拼接作用域没有 core/providers 层，可选键按 90-exports 的回落分支取值（空对象 / 空数组 / null）。
  // V4 挂载增量：再加第 14 个键 describeRegistry（按门装配的登记表描述）——桩作用域同样回落 null。
  assert.deepStrictEqual(keys, [
    "CAPABILITIES", "DEFAULT_CHIP_INSTRUMENT", "DEFAULT_WATCHLIST", "LIMITS", "LOCAL_CAPABILITIES",
    "PROTOCOL_VERSION", "PROVIDER_ADMISSION", "PROVIDER_DEFAULTS", "TTL", "VERSION",
    "connectGateway", "core", "createMarketLifecycle", "describeRegistry",
  ]);
  assert.ok(Object.isFrozen(mod.exports));
  // V4 变更：VERSION 原 "3.0.0-a.1" → 现 "4.0.0"；协议版本原 1 → 现 2
  assert.strictEqual(mod.exports.VERSION, "4.0.0");
  assert.strictEqual(mod.exports.PROTOCOL_VERSION, 2);
  const admission = mod.exports.PROVIDER_ADMISSION;
  assert.ok(Array.isArray(admission), "admission snapshot is the array-shaped registry");
  assert.strictEqual(admission.length, 15, "V4 变更：登记表 15 条（原桩 4 条全 BLOCKED 的 snap 形态已退役）");
  assert.ok(Object.isFrozen(admission));
  assert.ok(admission.every((p) => Object.isFrozen(p)));
  // 这里拼的是桩登记表（tests/helpers/market-gw-load.cjs，与真实受审表同形的 14 条），锁的是导出形状：
  // 快照原样导出、逐项冻结、每条带字符串 id 与合法 admission 值、APPROVED / BLOCKED 混合；
  // 真实登记表的内容由 MC-PROV-36（源码）与 MC-PROD-01（产物）锁定
  assert.ok(admission.every((p) => p && typeof p.id === "string" && (p.admission === "APPROVED" || p.admission === "BLOCKED")), "桩登记表原样导出，admission 只允许两态");
  assert.ok(admission.some((p) => p.admission === "APPROVED") && admission.some((p) => p.admission === "BLOCKED"), "V4 登记表 APPROVED / BLOCKED 混合");
  assert.strictEqual(new Set(admission.map((p) => p.id)).size, admission.length, "providerId 无重复");
  // V4 新增导出在桩作用域下的回落值（可选键：真实拼接作用域里才有内容，回落不为 undefined 即形状成立）
  assert.deepStrictEqual(mod.exports.PROVIDER_DEFAULTS, {});
  assert.deepStrictEqual(mod.exports.CAPABILITIES, []);
  assert.deepStrictEqual(mod.exports.LOCAL_CAPABILITIES, []);
  assert.deepStrictEqual(mod.exports.LIMITS, {});
  assert.deepStrictEqual(mod.exports.TTL, {});
  assert.deepStrictEqual(mod.exports.DEFAULT_WATCHLIST, []);
  assert.strictEqual(mod.exports.DEFAULT_CHIP_INSTRUMENT, "commodity:spot:XAUUSD");
  assert.strictEqual(mod.exports.core, null);
  assert.strictEqual(mod.exports.describeRegistry, null, "V4 挂载增量：桩作用域没有登记表层 → 回落 null（与 core 同口径）");
  assert.strictEqual(typeof mod.exports.createMarketLifecycle, "function");
  assert.strictEqual(typeof mod.exports.connectGateway, "function");
});

test("[MC-LC-15] clearCache：同步清空 L2 与 last-good、预算不变、传输层零调用、幂等", { timeout: 15000 }, async () => {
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

test("[MC-LC-16] probe：owner 委托 service.probe(源, 能力)；模块关闭 disabled；停用后 no_owner；peer 按普通 query 代理", { timeout: 15000 }, async () => {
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

test("[MC-LC-17] applyConfig 的 false / 0 值补丁不被忽略：刷新间隔 0 钳到 30、非法值按关闭（mcpEnabled 已随第二道门移除，ADR D34）", { timeout: 15000 }, async () => {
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

test("[MC-LC-18] 端点路径超长（数据目录与短目录回退根都放不下）：不建目录、不监听、不写文件，none/failed/endpoint-too-long（中文名按字节计）", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
  for (const han of [false, true]) {
    const work = tmpdir(han ? "lc18h" : "lc18");
    // 最短的候选 <dir>/m.s 恰好超上限 1 字节 → 两个候选都放不下
    const dataPath = dataPathFor(work, "m.s", SOCK_MAX + 1, han);
    if (han) assert.ok(Buffer.byteLength(path.join(dataPath, "market", "m.s")) > SOCK_MAX && path.join(dataPath, "market", "m.s").length < SOCK_MAX, "字符数不超、字节数超");
    assert.deepStrictEqual(I.mktEndpointForDir(path.join(dataPath, "market")), { fits: false, endpoint: "" });
    // V4：数据目录放不下时回退到 <回退根>/zm-<uid>-<哈希>/（默认根 = 系统临时目录，很短；默认回退放得下的情形见 MC-LC-38）。
    // 这里注入一个长到连回退候选都超的根——判定只算路径，根目录不必存在
    const shortRoot = path.join(work, "r".repeat(SOCK_MAX));
    assert.deepStrictEqual(I.mktResolveMarketDir(dataPath, shortRoot), { fits: false, dir: "", endpoint: "", kind: "" });
    const handles = serverHandleCount();
    const svcBefore = gw.lastService(); // 桩的「最近一次装配」是进程级的：只断言没有新的装配
    gw.stubs.serviceScript = { query: scriptQueryResult() };
    const L = makeLifecycle(dataPath, { shortRoot });
    try {
      L.applyConfig({ enabled: true });
      await L.activate();
      assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "endpoint-too-long" });
      assert.strictEqual(fs.existsSync(shortRoot), false, "回退根目录也不建");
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

test("[MC-LC-19] 超长回退 m.s：gw.sock 放不下而 m.s 放得下 → 以 m.s 成为 owner，描述符、第二实例与 --health 都经它连上；恰好等于上限仍用 gw.sock", { timeout: 20000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-13] --selftest 与 --health 的退出码（打真实临时网关）", { timeout: 15000 }, async () => {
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
    // --socket 形状（引擎分册 §3）同样可用；win32 的端点是命名管道、不在任何目录里（推不出 market 目录），须同时给 --dir
    const st3b = WIN
      ? await runNode([bundlePath, "--health", "--socket", endpointOf(dataPath), "--dir", mdir])
      : await runNode([bundlePath, "--health", "--socket", endpointOf(dataPath)]);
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

test("[MC-LC-20] 被取代的旧 owner：不删继任者的 socket、不覆盖继任者的描述符；旧 owner 随后以 peer 回归，第三个实例也以 peer 加入", { timeout: 20000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-21] 服务层排程路径发起上游前的所有权自证：端点被替换后钩子不放行，并就地进入停止序", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-22] 端点路径被非 socket 文件占住：不动它，none/failed/endpoint_blocked，不留监听与定时器", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-23] 监听退场的占位目录：正常停用后不留痕；残留（空目录 / 死进程标记）选举前自愈，活进程的占位不动", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-24] 选举在途时停用 / 关总开关 / dispose：在途选举作废，不落账 owner（不监听、不写 owner 描述符）；停用后立刻又 activate 则收尾后重新参选", { timeout: 15000 }, async () => {
  // 上一代 owner 崩溃留下的残留：描述符仍写 owner，端点是死 socket。参选者要先探测（ECONNREFUSED 下一拍才回）、
  // 再清理、再 bind——选举在途的窗口就这么长，停用必须发生在这个窗口里才测得到。
  // win32 没有死 socket 可造（管道随进程消亡）：只留描述符——参选者先探测（connect → ENOENT 的那一拍在途）、再 bind。
  const staleOwner = (dir) => {
    const mdir = marketDirOf(dir);
    fs.mkdirSync(mdir, { recursive: true });
    const ep = endpointOf(dir);
    fs.writeFileSync(
      path.join(mdir, "owner.json"),
      JSON.stringify({ v: 1, protocolVersion: 1, instanceId: "dead-instance", generation: 7, endpoint: ep, startedAt: 0, state: "owner" }) + "\n",
      { mode: 0o600 }
    );
    if (!WIN) deadSocketFile(ep);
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
    await assertHandlesClean(handlesBefore, "零遗留监听");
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
    if (WIN) assert.strictEqual(await connectCode(ep2), "connected", "端点是自己的管道：在监听");
    else assert.ok(fs.statSync(ep2).isSocket(), "端点是自己的 socket");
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
  await assertHandlesClean(handlesBefore, "dispose 后零遗留监听");
  cleanup(L4, d4);
});

test("[MC-LC-25] 回归链发起的选举在途时停用：引擎不复活——作废后不再排回归定时器，继任者随后下线也不重新参选、不落账 owner，状态停在停用时留下的样子", { timeout: 15000, skip: POSIX_DISPLACED_ONLY }, async () => {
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

test("[MC-LC-26] listen 已发起、尚未成功的那一拍关总开关：刚占的端口按退场流程收掉，bind 入口已建好的服务实例停掉，状态停在 disabled", { timeout: 15000 }, async () => {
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
    await assertHandlesClean(handlesBefore, "刚占的端口按退场流程收掉，零遗留监听");
    assert.strictEqual(L.__diag().timers, 0, "零定时器");
    if (WIN) {
      // win32 端点是命名管道、不落文件（existsSync 对管道名恒假，不能当证据）：等价的不变量是刚占的名字已放掉、不再接受连接
      let cc = "connected";
      for (const deadline = Date.now() + 1500; cc === "connected" && Date.now() < deadline;) cc = await connectCode(ep);
      assert.notStrictEqual(cc, "connected", "刚占的管道名按退场流程放掉，不再接受连接：" + cc);
    } else {
      assert.ok(!fs.existsSync(ep), "端口路径没留下 socket，也没留下占位目录");
    }
    assert.ok(!fs.existsSync(path.join(marketDirOf(dir), "owner.json")), "没写描述符");
    const off = await L.query({ capability: "quote.latest" });
    assert.strictEqual(off.error.code, "disabled", "停掉之后查询按关闭口径应答");
  } finally {
    net.Server.prototype.listen = realListen;
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-27] listen 失败的那一拍选举已被作废：不发起端点清理（死 socket 原样留在路径上、不留改名文件），状态停在 disabled", { timeout: 15000, skip: POSIX_SOCKET_ONLY }, async () => {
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

test("[MC-LC-28] market/ 被预置成符号链接时不启用：不跟随链接、不 chmod 目标目录、不写文件，none/failed/unconfigured", { timeout: 15000 }, async () => {
  const work = tmpdir("lc28");
  const dataPath = path.join(work, "data");
  const elsewhere = path.join(work, "elsewhere");
  fs.mkdirSync(dataPath, { recursive: true });
  fs.mkdirSync(elsewhere, { mode: 0o755 });
  const link = path.join(dataPath, "market");
  // win32 建目录符号链接要特权：退到不要特权的目录联接（lstat 对两者都报符号链接，走产品同一条「目录是链接 → 不启用」判定）
  fs.symlinkSync(elsewhere, link, WIN ? "junction" : "dir");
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
    assert.strictEqual(L.__diag().dirReason, "not_a_directory");
    assert.strictEqual(gw.lastService(), svcBefore, "不装配服务");
    assert.strictEqual((await L.health()).reason, "unconfigured");
    assert.strictEqual((await L.query({ capability: "quote.latest" })).error.code, "no_owner", "查询不抛，按无 owner 降级");
  } finally {
    L.dispose();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

/* ---------- win32 专属（命名管道端点；2026-12-15 外部 PR #949 审查补钉） ---------- */

const WIN_ONLY = !WIN && "命名管道端点的专属行为，只在 Windows 上运行";

// 占住管道名的「陌生人」：记录收到的每一帧；可配置应答（缺省不应答——探测只能超时）
function pipeOccupier(ep, replyLine) {
  const frames = [];
  const socks = new Set();
  const server = net.createServer((sock) => {
    socks.add(sock);
    sock.on("close", () => socks.delete(sock));
    sock.on("error", () => {});
    sock.setEncoding("utf8");
    sock.on("data", (d) => {
      frames.push(...String(d).split("\n").filter(Boolean));
      if (replyLine) sock.write(replyLine + "\n");
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(ep, () => resolve({
      frames,
      close: () => new Promise((r) => { for (const s of socks) s.destroy(); server.close(() => r()); }),
    }));
  });
}

// 连一下端点只看结果码：连上＝connected
function connectCode(endpoint) {
  return new Promise((resolve) => {
    const s = net.connect(endpoint);
    const timer = setTimeout(() => { s.destroy(); resolve("TIMEOUT"); }, 3000);
    s.on("error", (e) => { clearTimeout(timer); resolve(e.code || "ERROR"); });
    s.on("connect", () => { clearTimeout(timer); s.destroy(); resolve("connected"); });
  });
}

const SECRET_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const onlyDummyAuth = (frames) => frames.length > 0 && frames.every((f) => { let o = null; try { o = JSON.parse(f); } catch (e) { /* ignore */ } return o && o.auth === I.MKT_GW_DUMMY_AUTH; });

test("[MC-LC-W1] win32 名字先到先得：名字被占时参选者不清理、不落账、不动任何文件（election_exhausted），占用者照常在；它下线后重新参选即接管", { timeout: 20000, skip: WIN_ONLY }, async () => {
  const dir = tmpdir("lcw1");
  const ep = endpointOf(dir);
  const squatter = await pipeOccupier(ep);   // 没有描述符：来路不明的监听者先占了名字
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "election_exhausted" },
      "名字被占：退避重探 4 轮后以选举耗尽收尾，不落账 owner");
    assert.deepStrictEqual(fs.readdirSync(marketDirOf(dir)), [], "不动任何文件：没有 owner 描述符、没有认证材料、没有 stale 改名文件、没有占位目录");
    assert.strictEqual(L.__diag().timers, 0, "不留定时器");
    assert.strictEqual(await connectCode(ep), "connected", "占用者没被挤掉");
  } finally {
    L.dispose();
    await squatter.close();
  }
  const L2 = makeLifecycle(dir);
  try {
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "owner", "名字空出来后接管");
    assert.strictEqual(await connectCode(ep), "connected");
  } finally {
    L2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-W2] win32 交出认证材料之前先核对服务端身份（HMAC 质询–应答）：服务端证明持有认证材料才发；抢注名字的进程（直接回 ok、重放录下来的应答、自称系统错误码、不带 proof）只收得到哑认证，一个字节的真认证材料都收不到", { timeout: 20000, skip: WIN_ONLY }, async () => {
  const dir = tmpdir("lcw2");
  const pipe = endpointOf(dir);
  const silent = { info() {}, warn() {}, error() {} };
  let replay = "";
  // 向端点发一帧哑认证握手（instanceId 当 nonce），读回第一行应答的 proof：用来录下真 owner 的应答
  const askProof = (ep, nonce) => new Promise((resolve, reject) => {
    const sock = net.connect(ep);
    let buf = Buffer.alloc(0);
    sock.on("error", reject);
    sock.on("connect", () => sock.write(I.mktGwEncodeLine({ v: 2, auth: I.MKT_GW_DUMMY_AUTH, role: "peer", instanceId: nonce })));
    sock.on("data", (d) => { buf = Buffer.concat([buf, d]); const i = buf.indexOf(10); if (i >= 0) { const msg = JSON.parse(buf.slice(0, i).toString("utf8")); sock.destroy(); resolve(msg); } });
    sock.on("close", () => reject(new Error("closed before reply")));
  });
  // a) 真 owner：服务端证知自己持有认证材料（HMAC 质询–应答）→ 对得上才完成握手；对不上 → UNVERIFIED
  const g = I.mktCreateGateway({ service: { health: async () => ({ role: "owner" }), query: async () => ({ data: 1 }) },
    auth: SECRET_TOKEN, endpoint: pipe, log: silent, now: Date.now, instanceId: "own-1", getGeneration: () => 1 });
  try {
    await g.listen();
    const okProbe = await I.mktProbeOwner(pipe, { token: SECRET_TOKEN, instanceId: "p", verifyOwner: true, timeoutMs: 2000 });
    assert.strictEqual(okProbe.alive, true, "质询–应答对得上：照常完成握手：" + JSON.stringify(okProbe));
    assert.strictEqual(okProbe.reply.instanceId, "own-1");
    // 应答是按认证材料键控的：拿别的认证材料去核就对不上（错的认证材料也只发了哑认证那一帧，没发全）
    assert.deepStrictEqual(await I.mktProbeOwner(pipe, { token: "f".repeat(64), instanceId: "p", verifyOwner: true, timeoutMs: 2000 }),
      { alive: false, code: "UNVERIFIED" }, "认证材料对不上：不发，也不算「明确无监听」");
    // 一次性客户端同样先核身：核不上以 no_owner 结算
    const cBad = gw.exports.connectGateway(pipe, { auth: "f".repeat(64), role: "peer", instanceId: "c", verifyOwner: true, timeoutMs: 2000 });
    await assert.rejects(cBad.hello(), (e) => e.code === "no_owner");
    cBad.close();
    const cOk = gw.exports.connectGateway(pipe, { auth: SECRET_TOKEN, role: "peer", instanceId: "c", verifyOwner: true, timeoutMs: 2000 });
    assert.strictEqual((await cOk.hello()).ok, true, "质询–应答对得上的客户端照常握手");
    cOk.close();
    // 预核在途时被 close()：按 cancelled 结算，核身结果回来后不再续连（网关的成功握手计数不增——真认证材料没出门）
    const handshakeOkBefore = g.stats().handshakeOk;
    const cRace = gw.exports.connectGateway(pipe, { auth: SECRET_TOKEN, role: "peer", instanceId: "c-race", verifyOwner: true, timeoutMs: 2000 });
    const raceHello = cRace.hello();
    cRace.close();
    await assert.rejects(raceHello, (e) => e.code === "cancelled");
    await wait(120);
    assert.strictEqual(g.stats().handshakeOk, handshakeOkBefore, "已关闭的客户端不续连：没有发出真认证材料的握手");
    // 录下真 owner 对某个 nonce 的应答：服务端证知不透露认证材料；之后拿它冒充，对不上新 nonce
    const recorded = await askProof(pipe, "nonce-recorded-1");
    replay = recorded.proof;
    assert.deepStrictEqual(Object.keys(recorded).sort(), ["error", "ok", "proof", "v"], "拒绝握手的应答只有这四个字段：不带认证材料，也不带 instanceId（身份标签会被任何连上来的进程问出来）");
    assert.strictEqual(replay, I.mktGwOwnerProof(SECRET_TOKEN, "nonce-recorded-1"), "应答 = HMAC(认证材料, nonce)");
    assert.equal(String(replay).includes(SECRET_TOKEN), false, "应答里没有认证材料原文");
  } finally {
    await g.close({ drainMs: 0 }).catch(() => { /* ignore */ });
  }
  // b) 抢注者的四种花招——直接回 ok、重放录下来的旧应答、在应答里自称系统错误码、不带 proof——都核不上，只收得到哑认证
  for (const [label, reply] of [
    ["回 ok", JSON.stringify({ v: 2, ok: true, generation: 1, instanceId: "own-1" })],
    ["重放录下来的应答", JSON.stringify({ v: 2, ok: false, error: "unauthorized", proof: replay })],
    ["自称无监听", JSON.stringify({ v: 2, ok: false, error: "ENOENT" })],
    ["不带 proof", JSON.stringify({ v: 2, ok: false, error: "unauthorized" })],
  ]) {
    const trickster = await pipeOccupier(pipe, reply);
    try {
      assert.deepStrictEqual(await I.mktProbeOwner(pipe, { token: SECRET_TOKEN, instanceId: "p", verifyOwner: true, timeoutMs: 2000 }),
        { alive: false, code: "UNVERIFIED" }, label);
      const tc = gw.exports.connectGateway(pipe, { auth: SECRET_TOKEN, role: "peer", instanceId: "c", verifyOwner: true, timeoutMs: 2000 });
      await assert.rejects(tc.hello(), (e) => e.code === "no_owner", label);
      tc.close();
      await wait(60);
      assert.ok(onlyDummyAuth(trickster.frames), label + "：抢注者收到的每一帧都只有哑认证：" + JSON.stringify(trickster.frames.map((f) => JSON.parse(f).auth)));
    } finally {
      await trickster.close();
    }
  }
  // c) 选举：描述符指向已死的上一任 → 探测先核身 → 不认抢注者、不作 peer、不动描述符
  const squatter = await pipeOccupier(pipe, JSON.stringify({ v: 2, ok: true, generation: 1, instanceId: "own-1" }));
  const L = makeLifecycle(dir);
  try {
    assert.deepStrictEqual(await I.mktProbeOwner(pipe, { token: SECRET_TOKEN, instanceId: "p", verifyOwner: true, timeoutMs: 2000 }),
      { alive: false, code: "UNVERIFIED" }, "哑认证竟然被「接受」：按身份未核实处理");
    const c = gw.exports.connectGateway(pipe, { auth: SECRET_TOKEN, role: "peer", instanceId: "c", verifyOwner: true, timeoutMs: 2000 });
    await assert.rejects(c.hello(), (e) => e.code === "no_owner");
    c.close();
    fs.mkdirSync(marketDirOf(dir), { recursive: true });
    fs.writeFileSync(path.join(marketDirOf(dir), "owner.json"),
      JSON.stringify({ v: 1, protocolVersion: 1, instanceId: "dead-instance", generation: 3, endpoint: pipe, startedAt: 0, state: "owner" }) + "\n");
    fs.writeFileSync(path.join(marketDirOf(dir), "auth"), SECRET_TOKEN + "\n");
    const before = fs.readFileSync(path.join(marketDirOf(dir), "owner.json"), "utf8");
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "election_exhausted" }, "不认抢注者");
    await wait(80);
    assert.ok(onlyDummyAuth(squatter.frames), "抢注者收到的每一帧都只有哑认证：" + JSON.stringify(squatter.frames.map((f) => JSON.parse(f).auth)));
    assert.strictEqual(fs.readFileSync(path.join(marketDirOf(dir), "owner.json"), "utf8"), before, "描述符原样留着");
    // c'）描述符里没有可核对的 instanceId：干脆不探测（抢注者连哑认证都收不到），直接参选 → 名字被占 → 选举耗尽
    const framesBefore = squatter.frames.length;
    fs.writeFileSync(path.join(marketDirOf(dir), "owner.json"),
      JSON.stringify({ v: 1, protocolVersion: 1, generation: 3, endpoint: pipe, startedAt: 0, state: "owner" }) + "\n");
    const L4 = makeLifecycle(dir);
    try {
      L4.applyConfig({ enabled: true });
      await L4.activate();
      assert.deepStrictEqual(L4.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "election_exhausted" });
      assert.strictEqual(squatter.frames.length, framesBefore, "没有可核对的身份就不探测：抢注者一帧都收不到");
    } finally {
      L4.dispose();
    }
  } finally {
    L.dispose();
    await squatter.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-LC-W3] win32 端点名按目录的规范形式算：短名 / 长名、大小写、斜杠方向、相对路径都是同一个名字——同一数据目录只有一个 owner；描述符里的端点与自算名字不一致时不认", { timeout: 20000, skip: WIN_ONLY }, async () => {
  // 本机临时目录常以 8.3 短名出现（C:\Users\ABCD12~1\…），同一个目录另有长名写法；不规范化就会各占一个名字、选出两个 owner
  const tmpLong = fs.realpathSync.native(os.tmpdir());
  const base = path.join(os.tmpdir(), "lcw3-canon");
  const names = new Set([base, base.toUpperCase(), path.join(tmpLong, "lcw3-canon"), base.replace(/\\/g, "/"), path.relative(process.cwd(), base)]
    .map((v) => I.mktPipeNameForDir(v)));
  assert.strictEqual(names.size, 1, "所有写法同一个管道名：" + JSON.stringify(Array.from(names)));
  assert.notStrictEqual(I.mktPipeNameForDir(base), I.mktPipeNameForDir(base + "-other"), "不同目录不同名字");
  // 端到端：第二个实例用大写写法建出来 → 算出同一个端点、以 peer 加入
  const work = tmpdir("lcw3");
  const dataPath = path.join(work, "data");
  const L1 = makeLifecycle(dataPath);
  const L2 = makeLifecycle(dataPath.toUpperCase());
  let foreign = null;
  try {
    L1.applyConfig({ enabled: true });
    await L1.activate();
    assert.strictEqual(L1.state().role, "owner");
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer", "同一目录的另一种写法：依附同一个 owner");
    assert.strictEqual(L2.__diag().endpoint, L1.__diag().endpoint);
    assert.strictEqual(L1.state().role, "owner", "owner 只有一个");
    L2.dispose();
    // 描述符里的端点被改写成别的管道名（那里放一个记录连接的「陌生人」），而真 owner 仍在监听：不连那个端点、不认它当 owner
    const ep = endpointOf(dataPath);
    const descPath = path.join(marketDirOf(dataPath), "owner.json");
    const desc = JSON.parse(fs.readFileSync(descPath, "utf8"));
    const foreignEp = ep.slice(0, -16) + "0000000000000000";
    let foreignConnections = 0;
    foreign = await new Promise((resolve, reject) => {
      const server = net.createServer((sock) => { foreignConnections++; sock.on("error", () => {}); sock.on("data", () => {}); });
      server.on("error", reject);
      server.listen(foreignEp, () => resolve(server));
    });
    fs.writeFileSync(descPath, JSON.stringify(Object.assign({}, desc, { state: "owner", endpoint: foreignEp })) + "\n");
    const L3 = makeLifecycle(dataPath);
    try {
      L3.applyConfig({ enabled: true });
      await L3.activate();
      assert.deepStrictEqual(L3.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "election_exhausted" }, "描述符对不上：既不认它当 owner，也不去抢名字");
      assert.strictEqual(foreignConnections, 0, "没去连描述符里那个来路不明的端点");
    } finally {
      L3.dispose();
    }
  } finally {
    L1.dispose();
    L2.dispose();
    if (foreign) await new Promise((r) => foreign.close(r));
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-LC-W4] win32 peer 的后续路径同样先核身：owner 下线、名字被抢注后，peer 探测循环与代理请求都只发哑认证，抢注者收不到真认证材料；peer 不误判成「无监听」去抢名字", { timeout: 20000, skip: WIN_ONLY }, async () => {
  const work = tmpdir("lcw4");
  const ep = endpointOf(work);
  const L1 = makeLifecycle(work, { intervals: { peerProbeMs: 80 } });
  const L2 = makeLifecycle(work, { intervals: { peerProbeMs: 80 } });
  let squatter = null;
  try {
    L1.applyConfig({ enabled: true });
    await L1.activate();
    assert.strictEqual(L1.state().role, "owner", "前提：L1 是 owner");
    L2.applyConfig({ enabled: true });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer", "前提：L2 以 peer 加入");
    // 桩服务没配数据源，应答是服务层的 unavailable——关键是它不是 no_owner：请求确实经管道到达了 owner
    assert.notStrictEqual((await L2.query({ capability: "quote.latest" })).error.code, "no_owner", "前提：peer 的查询经 owner 代理到达");
    // owner 下线，名字随即被抢注：收到什么帧都回 ok、身份乱填（它不知道真 instanceId）
    L1.dispose();
    // owner 的关停序是异步的：在途连接（peer 的周期探测）排空之前名字还被占着——抢注者 listen 有界重试到成功为止
    for (const deadline = Date.now() + 3000; !squatter; await wait(50)) {
      try {
        squatter = await pipeOccupier(ep, JSON.stringify({ v: 2, ok: true, generation: 1, instanceId: "whatever" }));
      } catch (e) {
        if (Date.now() > deadline) throw e;
      }
    }
    await wait(400);   // 过了几个探测周期（80ms）
    const viaPeer = await L2.query({ capability: "quote.latest" });
    assert.strictEqual(viaPeer.error && viaPeer.error.code, "no_owner", "代理请求核不上身份：按网关不可达结算：" + JSON.stringify(viaPeer.error));
    await wait(100);
    assert.strictEqual(L2.state().role, "peer", "身份未核实不是「明确无监听」：peer 不去抢名字（名字正被别人占着）");
    assert.ok(onlyDummyAuth(squatter.frames), "探测循环与代理请求发给抢注者的每一帧都只有哑认证：" + JSON.stringify(squatter.frames.map((f) => String(JSON.parse(f).auth).slice(0, 8))));
    // 抢注者下线：名字真空出来（ENOENT 才是「明确无监听」）→ 连续两次后 peer 回参选并接管
    await squatter.close();
    squatter = null;
    for (let i = 0; i < 60 && L2.state().role !== "owner"; i++) await wait(100);
    assert.strictEqual(L2.state().role, "owner", "抢注者下线后 peer 接管成为 owner");
    assert.strictEqual(await connectCode(ep), "connected");
  } finally {
    L2.dispose();
    L1.dispose();
    if (squatter) await squatter.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// ---- V4 平台项（工作包 ENGINE 分册「POSIX 短 socket 放在当前用户 0700 私有目录，验证 owner、mode、symlink」；
// R13「长路径阻塞 → 短路径候选」）。此前目录只核「是目录＋0700＋末级不是符号链接」：属主是谁、上级目录能不能被别人改写都没看；
// 主目录路径一长整个引擎就不启动（macOS 上 home 超过 21 字节的用户行情全灭）。 ----

/* 目录可信判定的纯函数段（喂合成的 stat，不碰文件系统）：两个平台都跑——此前它藏在 MC-LC-37 里，随整条用例在 Windows 上
 * 一起跳过，win32 那条「不按合成的权限位与属主判」的约定在 Windows 上零覆盖。
 * POSIX 按权限位 / 属主 / sticky 判；win32 的 lstat mode 是合成的 0o666、没有可靠的属主事实源，mktDirTrustOf 只保留
 * 「是不是目录」（架构分册 §5.8）——按 POSIX 规则会落 writable / owner 的合成 stat，在 win32 上必须是可信（null）。
 * 末级目录的判定不分支（属主由调用方给 uid，拿不到就不看）：两平台同断言。文件系统段留在 MC-LC-37。 */
test("[MC-LC-37a] 目录可信判定（纯函数，喂合成 stat）：POSIX 按权限位 / 属主 / sticky 判；win32 只看「是不是目录」，不按合成的权限位与属主判", () => {
  // 单级目录的可信判定（纯函数，喂合成的 stat）
  const st = (isDir, uid, mode) => ({ isDirectory: () => isDir, uid, mode });
  const me = typeof process.getuid === "function" ? process.getuid() : 501;
  if (WIN) {
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o777), null), null, "win32：合成 mode 0o777 的目录也判可信（不按权限位）");
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o666), null), null, "win32：lstat 合成的 0o666 不落 writable");
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o775), null), null, "win32：组可写位不参与判定");
    assert.strictEqual(I.mktDirTrustOf(st(true, 502, 0o755), null), null, "win32：没有 uid 事实源，不看属主");
    assert.strictEqual(I.mktDirTrustOf(st(true, 502, 0o755), 501), null, "win32：平台短路先于属主判定——即使调用方给了 uid 也不按属主拒");
    assert.strictEqual(I.mktDirTrustOf(st(false, 501, 0o755), null), "not_a_directory", "win32：不是目录照旧拒");
  } else {
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o41777), me), null, "root 所有＋sticky 的公共目录（/tmp 这一类）可信");
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o755), me), null, "root 所有的系统目录可信");
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o777), me), "writable", "root 所有但没有 sticky 的全局可写目录不可信（谁都能换掉里面的条目）");
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o775), me), "writable", "root 所有、组可写、没有 sticky：不可信");
    assert.strictEqual(I.mktDirTrustOf(st(true, 0, 0o1775), me), null, "root 所有＋sticky 的目录即使组可写也可信（谁都不能换别人的条目）");
    assert.strictEqual(I.mktDirTrustOf(st(true, me, 0o775), me), "writable", "本人的目录被组可写也不行");
    assert.strictEqual(I.mktDirTrustOf(st(true, me, 0o702), me), "writable", "本人的目录被其他人可写也不行");
    assert.strictEqual(I.mktDirTrustOf(st(true, me, 0o1775), me), "writable", "本人的目录带 sticky 也挡不住组里的人换条目：sticky 的例外只给 root");
    assert.strictEqual(I.mktDirTrustOf(st(true, me, 0o700), me), null);
    assert.strictEqual(I.mktDirTrustOf(st(true, me + 1, 0o755), me), "owner", "别人所有的目录不可信");
    assert.strictEqual(I.mktDirTrustOf(st(false, me, 0o755), me), "not_a_directory");
    assert.strictEqual(I.mktDirTrustOf(st(true, me + 7, 0o755), null), null, "拿不到 uid 的平台不看属主，只看权限位");
  }
  // 末级目录：必须是真目录（符号链接不算）、必须本人所有
  assert.strictEqual(I.mktFinalDirTrustOf(st(true, me, 0o755), me), null);
  assert.strictEqual(I.mktFinalDirTrustOf(st(true, 0, 0o755), me), "dir_owner", "root 所有的目录不当本人的私有目录");
  assert.strictEqual(I.mktFinalDirTrustOf(st(true, me + 1, 0o700), me), "dir_owner");
  assert.strictEqual(I.mktFinalDirTrustOf(st(false, me, 0o755), me), "not_a_directory");
  assert.strictEqual(I.mktFinalDirTrustOf(st(true, 0, 0o755), null), null);
});
test("[MC-LC-37] 目录可信校验：上级目录能被组/其他人改写、上级是断链、数据目录不可写 → 都不启用（unconfigured），不建目录、不写文件、不监听；本人所有的符号链接上级照常可用；建目录后的复核拦下竞态", { timeout: 20000, skip: POSIX_SOCKET_ONLY }, async (t) => {
  const AS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;   // root 不受权限位约束：不可写目录那一段跳过

  // a) 上级目录被组可写（非 root 所有）：连目录都不建
  {
    const work = tmpdir("lc37a");
    const dataPath = path.join(work, "data");
    const mode0 = fileMode(work);
    fs.chmodSync(work, 0o775);
    const handles = serverHandleCount();
    const svcBefore = gw.lastService();
    gw.stubs.serviceScript = { query: scriptQueryResult() };
    const L = makeLifecycle(dataPath);
    try {
      L.applyConfig({ enabled: true });
      await L.activate();
      assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "unconfigured" });
      assert.strictEqual(L.__diag().dirReason, "dir_ancestor");
      assert.strictEqual(fs.existsSync(dataPath), false, "来路不明的目录下面连目录都不建");
      assert.strictEqual(serverHandleCount(), handles, "没有新增监听句柄");
      assert.strictEqual(gw.lastService(), svcBefore, "不装配服务");
      assert.strictEqual((await L.query({ capability: "quote.latest" })).error.code, "no_owner", "查询不抛，按无 owner 降级");
      assert.strictEqual((await L.health()).reason, "unconfigured");
    } finally {
      L.dispose();
      gw.stubs.serviceScript = {};
      fs.chmodSync(work, mode0);
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  // b) 上级是断掉的符号链接：不顺着链接在别处建目录
  {
    const work = tmpdir("lc37b");
    const gone = path.join(work, "gone");
    fs.symlinkSync(path.join(work, "nope"), gone, "dir");
    const L = makeLifecycle(path.join(gone, "data"));
    try {
      L.applyConfig({ enabled: true });
      await L.activate();
      assert.strictEqual(L.state().reason, "unconfigured");
      assert.strictEqual(L.__diag().dirReason, "not_a_directory");
      assert.strictEqual(fs.existsSync(path.join(work, "nope")), false, "链接目标没有被建出来");
    } finally {
      L.dispose();
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  // c) 数据目录本人所有但不可写（0500）：建不了 market/ → unconfigured，原因码原样可诊断；root 不受权限位约束，跳过
  {
    const work = tmpdir("lc37c");
    const dataPath = path.join(work, "data");
    fs.mkdirSync(dataPath, { mode: 0o500 });
    const L = makeLifecycle(dataPath);
    try {
      if (!AS_ROOT) {
        L.applyConfig({ enabled: true });
        await L.activate();
        assert.strictEqual(L.state().reason, "unconfigured");
        assert.strictEqual(L.__diag().dirReason, "EACCES");
        assert.strictEqual(fs.existsSync(marketDirOf(dataPath)), false, "建不出来就是建不出来，不换别的地方");
      }
    } finally {
      L.dispose();
      fs.chmodSync(dataPath, 0o700);
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  // d) 本人所有的符号链接当上级：照常（macOS 的 /var → /private/var 这类 root 所有的链接每条用例都在走）
  {
    const work = tmpdir("lc37d");
    const real = path.join(work, "real");
    fs.mkdirSync(real);
    const link = path.join(work, "link");
    fs.symlinkSync(real, link, "dir");
    const dataPath = path.join(link, "data");
    const L = makeLifecycle(dataPath);
    try {
      L.applyConfig({ enabled: true });
      await L.activate();
      assert.strictEqual(L.state().role, "owner", "本人所有的链接上级可信");
      assert.ok(fs.statSync(path.join(real, "data", "market", "gw.sock")).isSocket(), "socket 落在链接指向的真实目录里");
      assert.strictEqual(L.__diag().dirReason, "");
    } finally {
      L.dispose();
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  // e) 建目录之后的那次复核（竞态防线）：公共临时目录（root 所有＋sticky，谁都能在里面建目录）下，查完祖先、
  //    建目录的间隙里别人抢先建了同名目录——测试进程没法改属主，用 uid 注入把「刚建出来的目录」模拟成别人的。
  //    复核在就拦下（dir_owner）；少了复核就会拿着别人的目录继续往下走
  {
    let pub = null;
    try { pub = fs.statSync("/tmp"); } catch { pub = null; }
    if (pub && pub.uid === 0 && (pub.mode & 0o1000) !== 0 && (pub.mode & 0o002) !== 0 && typeof process.getuid === "function") {
      const race = path.join("/tmp", "zm-lc37-race-" + process.pid + "-" + Date.now());
      try {
        assert.strictEqual(fs.existsSync(race), false);
        const res = I.mktPrepareMarketDir(race, { uid: process.getuid() + 1000 });
        assert.deepStrictEqual(res, { ok: false, reason: "dir_owner" }, "建目录后的复核：目录不是「本人」的 → 不用");
        assert.strictEqual(fs.lstatSync(race).isDirectory(), true, "目录是这一步自己建出来的（真实属主是测试进程）");
        assert.strictEqual(fileMode(race), 0o700, "没走到 chmod：保持建出来时的 0700");
      } finally {
        fs.rmSync(race, { recursive: true, force: true }); // 断言失败也要清掉公共目录里的东西
      }
    } else {
      t.diagnostic("跳过「建目录后复核」一段：/tmp 不是 root 所有＋sticky＋其他用户可写，构造不出竞态前提");
    }
  }
});

test("[MC-LC-38] 短目录回退：数据目录放不下时落到 <回退根>/zm-<uid>-<dataPath 哈希>/（0700）成为 owner；数据目录不建；同 dataPath 的第二实例按同一回退目录连上；回退目录被系统清掉后自愈", { timeout: 25000, skip: POSIX_SOCKET_ONLY }, async () => {
  const work = tmpdir("lc38");
  // <dataPath>/market/m.s 恰好超上限 1 字节 → 数据目录下的两个候选都放不下
  const dataPath = dataPathFor(path.join(work, "w"), "m.s", SOCK_MAX + 1, false);
  const shortRoot = path.join(work, "s"); // 注入回退根（默认是系统临时目录，见文末）
  const r = I.mktResolveMarketDir(dataPath, shortRoot);
  assert.strictEqual(r.fits, true);
  assert.strictEqual(r.kind, "short-dir");
  const alt = r.dir;
  assert.strictEqual(alt, path.join(shortRoot, path.basename(alt)), "回退目录直接挂在回退根下");
  const nameRe = typeof process.getuid === "function" ? /^zm-\d+-[0-9a-f]{12}$/ : /^zm-[0-9a-f]{12}$/;
  assert.match(path.basename(alt), nameRe, "目录名带 uid 与 dataPath 的哈希：" + path.basename(alt));
  assert.strictEqual(r.endpoint, path.join(alt, "gw.sock"));
  assert.ok(Buffer.byteLength(r.endpoint) <= SOCK_MAX);
  // 同一 dataPath 的不同写法算出同一目录；不同 dataPath 不同目录——各实例靠这个找到同一份 owner 描述符
  assert.strictEqual(I.mktResolveMarketDir(dataPath + path.sep, shortRoot).dir, alt);
  assert.notStrictEqual(I.mktResolveMarketDir(dataPath + "x", shortRoot).dir, alt);
  assert.strictEqual(fs.existsSync(alt), false, "判定只算路径，不建目录");
  assert.strictEqual(fs.existsSync(shortRoot), false, "回退根也不建");
  // 默认回退根 = 系统临时目录：路径够短，纯计算不落盘
  const d = I.mktResolveMarketDir(dataPath);
  assert.strictEqual(d.fits, true, "系统临时目录下放得下");
  assert.strictEqual(d.kind, "short-dir");
  assert.strictEqual(path.dirname(d.dir), path.resolve(os.tmpdir()));
  assert.strictEqual(fs.existsSync(d.dir), false);

  const bundle = writeBundle(work);
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const fast = { intervals: { peerProbeMs: 150, ownerVerifyMs: 150 } }; // 自证/探测周期缩短，自愈那段才等得起
  const L = makeLifecycle(dataPath, Object.assign({ shortRoot }, fast));
  const P = makeLifecycle(dataPath, { shortRoot });
  try {
    const handles = serverHandleCount();
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner", "回退目录里照样成为 owner：" + JSON.stringify(L.__diag()));
    assert.ok(fs.statSync(r.endpoint).isSocket(), "端点文件在回退目录里");
    assert.strictEqual(fileMode(alt), 0o700, "回退目录是本人私有");
    assert.strictEqual(fileMode(path.join(alt, "auth")), 0o600);
    assert.strictEqual(fs.existsSync(dataPath), false, "数据目录（太长，放不下）不建");
    assert.strictEqual(L.__diag().dirKind, "short-dir");
    assert.strictEqual(L.__diag().endpoint, r.endpoint);
    const desc = I.mktReadDescriptor(alt);
    assert.strictEqual(desc.state, "owner");
    assert.strictEqual(desc.endpoint, r.endpoint, "描述符记的是实际端点，放在回退目录里");
    // 第二实例：同样的 dataPath → 算出同一个回退目录 → 读到描述符 → peer
    P.applyConfig({ enabled: true });
    await P.activate();
    assert.strictEqual(P.state().role, "peer", "第二实例经同一个回退目录依附");
    assert.strictEqual(P.state().generation, L.state().generation);
    const viaPeer = await P.query({ capability: "quote.latest" });
    assert.strictEqual(viaPeer.error, null);
    assert.deepStrictEqual(viaPeer.data, { price: 2391.5 }, "peer 代理查询经回退目录的网关走通");
    // 跨进程：--health --dir 指回退目录
    const st = await runNode([bundle, "--health", "--dir", alt]);
    assert.strictEqual(st.status, 0, "health should be 0: " + st.stderr);
    assert.strictEqual(JSON.parse(st.stdout).role, "owner");
    // 自愈：系统清理临时目录把回退目录整个删掉（描述符也一起没了）→ owner 自证失败 → 退场 → 回归循环重建目录重新当选。
    // 描述符没了，代际计数从头再来（与「描述符损坏视同不存在」同一语义，架构分册 §5.7）——所以看的是「先丢后复」，不是代际前进
    P.dispose();
    fs.rmSync(alt, { recursive: true, force: true });
    assert.strictEqual(fs.existsSync(alt), false, "前提：回退目录连同描述符一起被删");
    let lostAt = 0;
    let healed = null;
    for (const deadline = Date.now() + 8000; Date.now() < deadline; await wait(40)) {
      const s = L.state();
      if (s.role !== "owner") lostAt = Date.now();
      else if (lostAt && fs.existsSync(r.endpoint)) { healed = s; break; }
    }
    assert.ok(lostAt, "目录没了之后 owner 先发现自己已失去所有权");
    assert.ok(healed, "回退目录被清掉后自愈重新当选：" + JSON.stringify(L.state()) + " " + JSON.stringify(L.__diag()));
    assert.ok(fs.statSync(r.endpoint).isSocket(), "socket 重新落在同一个回退目录");
    assert.strictEqual(fileMode(alt), 0o700);
    assert.strictEqual(I.mktReadDescriptor(alt).generation, healed.generation, "描述符与重新当选的代际一致");
    assert.strictEqual(L.__diag().dirKind, "short-dir");
    L.dispose();
    assert.strictEqual(fs.existsSync(r.endpoint), false, "停用后摘掉自己的端点文件");
    assert.strictEqual(I.mktReadDescriptor(alt).state, "released");
    assert.strictEqual(serverHandleCount(), handles, "停用后监听句柄回到启动前");
  } finally {
    P.dispose();
    L.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-LC-39] 回退根本身不可信（组可写）→ 不在里面建任何东西、unconfigured/dir_ancestor；回退目录预置成 0755 → 收回 0700 后照常成为 owner", { timeout: 20000, skip: POSIX_SOCKET_ONLY }, async () => {
  const work = tmpdir("lc39");
  const dataPath = dataPathFor(path.join(work, "w"), "m.s", SOCK_MAX + 1, false);
  const shortRoot = path.join(work, "s");
  fs.mkdirSync(shortRoot, { mode: 0o775 });
  fs.chmodSync(shortRoot, 0o775); // mkdir 的 mode 会被 umask 收掉：显式放开组写
  assert.strictEqual(fileMode(shortRoot) & 0o020, 0o020, "前提：回退根确实组可写");
  const L = makeLifecycle(dataPath, { shortRoot });
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.deepStrictEqual(L.state(), { role: "none", enabled: true, generation: 0, status: "failed", reason: "unconfigured" });
    assert.strictEqual(L.__diag().dirReason, "dir_ancestor", "原因指向目录可信校验，不是路径超长");
    assert.deepStrictEqual(fs.readdirSync(shortRoot), [], "不可信的回退根里什么都没建");
    assert.strictEqual(fs.existsSync(dataPath), false);
    assert.strictEqual(L.__diag().dirKind, "", "没解析出可用目录");
    // 收回 0700：回退目录预置成 0755（比如上次是别的 umask 建的）→ chmod 成 0700 再用
    fs.chmodSync(shortRoot, 0o700);
    const alt = I.mktResolveMarketDir(dataPath, shortRoot).dir;
    fs.mkdirSync(alt, { mode: 0o755 });
    gw.stubs.serviceScript = { query: scriptQueryResult() };
    L.applyConfig({ enabled: false });
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner", "回退根可信后照常启动");
    assert.strictEqual(fileMode(alt), 0o700, "回退目录权限收回本人私有");
    assert.strictEqual(L.__diag().dirKind, "short-dir");
    assert.strictEqual(L.__diag().dirReason, "");
  } finally {
    L.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// 层间接缝（第十轮独立审查 MAJOR）：登记表归服务所有，引擎只交配置与准入表。此前引擎自建登记表注入、
// 不交配置——服务不知道哪些源启用，候选链恒为空；运行期改路由 / 启用状态也到不了登记表。
// 四源全 BLOCKED 时两层各自的单测都看不出来，所以这条用例让引擎装配一个真实服务（真实登记表 + 真实路由器）。
test("[MC-LC-29] 引擎 → 真实服务的配置接缝：启动时候选链就是配置里的启用集合；运行期改启用状态 / 路由经引擎 applyConfig 即刻生效", { timeout: 20000 }, async () => {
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
    await assertHandlesClean(handlesBefore, "dispose 后零遗留监听");
  } finally {
    L.dispose(); // 幂等：上面断言失败时也保证退场
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// 同一处接缝的另一半：配置要交给「已经建好、还没自证为 owner」的服务（MC-LC-26 那个窗口）。此前只在已是
// owner 时才交，这一拍的变更要等下一次改设置才到服务。卡这一拍的手法与 MC-LC-26 相同。
test("[MC-LC-30] 服务已建、角色尚未落账的那一拍改配置：配置照常交给服务（恰好一次、内容是合并后的全量配置），随后正常成为 owner", { timeout: 15000 }, async () => {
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
test("[MC-LC-31] 手动刷新完整 spec 透传（owner）：service.refresh 收到 {scope, instrumentId?, range?}，watchlist 携带配置自选、chip 携带配置芯片", { timeout: 15000 }, async () => {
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
test("[MC-LC-32] 手动刷新完整 spec 透传（peer 同语义）：watchlist 代理 quote.batch（instrumentIds 进 params）、quote 同刷报价与分时、缺 instrumentId / 空自选本地回码零代理", { timeout: 15000 }, async () => {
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

/* ---------- V4 生命周期契约（V4-CONTRACT-CHANGELOG §8）新增用例 ---------- */

// V4：凭据备忘录由单槽升为 Map（changelog §8）——需凭据的源不止一档（tickflow / finnhub 各自一档），
// 旧单槽实现重建补投时会丢非最后档。不变量与 MC-LC-33/34 相同：owner 未就位期间落下的每一档凭据，
// 都必须到达每个新建的 service 实例。
test("[V4-LC-01] 凭据备忘录逐档（Map）：activate 前 setCredential 的 tickflow 与 finnhub 两档都在新 service 实例上补投，不再丢非最后档", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV401");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });            // 此刻还没有 service 实例（activate 里才装配）
    L.setCredential("tickflow", "tf-v4-lc01");
    L.setCredential("finnhub", "fh-v4-lc01");    // 第二档：旧单槽备忘录会把它覆盖掉第一档
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const fresh = gw.internals.lastService();
    assert.ok(fresh && fresh.enabled, "owner 就位应创建并启用 service 实例");
    const ids = fresh.calls.filter((c) => c[0] === "setCredential").map((c) => c[1]);
    assert.ok(ids.includes("tickflow"), "第一档（tickflow）必须补投到新实例（旧单槽实现会丢）");
    assert.ok(ids.includes("finnhub"), "第二档（finnhub）必须补投到新实例");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// V4：applyConfig 白名单新增 market_instruments_custom（changelog §8）——数组原样透传给服务；
// 非数组按空表归一并计一次 invalidConfigKeys（调用方明确下了这个键 = 「清空自定义资产」，
// 不得静默沿用旧表），诊断经 __diag() 可读。
test("[V4-LC-02] applyConfig 透传 market_instruments_custom 给服务；非数组归一成 [] 并计一次 invalidConfigKeys", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV402");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    assert.strictEqual(L.__diag().diag.invalidConfigKeys, 0, "前提：合法补丁不记账");
    const custom = [{ id: "crypto:custom:MYCOIN", symbol: "MYCOIN", name: { zh: "我的币", en: "My Coin" }, group: "custom" }];
    L.applyConfig({ market_instruments_custom: custom });
    assert.deepStrictEqual(lastCalls(svc, "applyConfig").pop()[1].market_instruments_custom, custom,
      "数组原样透传给 service.applyConfig");
    L.applyConfig({ market_instruments_custom: "not-an-array" });
    assert.deepStrictEqual(lastCalls(svc, "applyConfig").pop()[1].market_instruments_custom, [],
      "非数组按空表归一（清空语义），不静默沿用旧表");
    assert.strictEqual(L.__diag().diag.invalidConfigKeys, 1, "非法形态计且只计一次 invalidConfigKeys");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// V4：refresh 支持 calendar / news / macro 新 scope，period / fromMs / toMs / source 透传（changelog §8）；
// 未知 scope 本地回 invalid_data，不触服务。owner 路径不变量与 MC-LC-31 相同：字段缺省时不伪造。
test("[V4-LC-03] refresh 新 scope（owner）：quote 带 period、calendar 带 fromMs/toMs、news 带 source 原样透传；未知 scope 回 invalid_data 且不触服务", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV403");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    await L.refresh({ scope: "quote", instrumentId: "index:HKEX:HSI", period: "1d" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1],
      { scope: "quote", instrumentId: "index:HKEX:HSI", period: "1d" },
      "V4 变更：quote 刷新新增 period 透传（1d/1w/1M → 日 K 聚合，不发分时）");
    await L.refresh({ scope: "calendar", fromMs: 1767225600000, toMs: 1767830400000 });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1],
      { scope: "calendar", fromMs: 1767225600000, toMs: 1767830400000 },
      "V4 变更：calendar 为新 scope，fromMs/toMs 显式窗口透传");
    await L.refresh({ scope: "news", source: "fednews" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1],
      { scope: "news", source: "fednews" },
      "V4 变更：news 为新 scope，source（指定单源）透传");
    const before = lastCalls(svc, "refresh").length;
    const out = await L.refresh({ scope: "nope" });
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].error.code, "invalid_data", "未知 scope：invalid_data");
    assert.strictEqual(lastCalls(svc, "refresh").length, before, "未知 scope 不得触达服务");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// V4：peer 路径 watchlist 按 32 项分片（R09：quote.batch 上限 32，owner 侧超 32 整批 invalid_data）。
// 不变量与 MC-LC-32 相同：instrumentIds 进 params 的 quote.batch 代理查询；32 分片是 V4 新形状。
test("[V4-LC-04] peer 路径 watchlist 40 项自选拆成 32+8 两次 quote.batch 代理查询", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV404");
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const items = Array.from({ length: 40 }, (_, i) => "x:y:" + (i + 1));
  const L1 = makeLifecycle(dir);
  const L2 = makeLifecycle(dir);
  try {
    L1.applyConfig({ enabled: true, market_watchlist: { items } });
    await L1.activate();
    L2.applyConfig({ enabled: true, market_watchlist: { items } });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer");
    const ownerSvc = gw.lastService(); // L2 首轮探测即命中存活 owner → peer 不装配服务，lastService 是 L1 的
    const rw = await L2.refresh({ scope: "watchlist" });
    assert.strictEqual(rw.length, 2, "40 项 → 恰好两片（32 + 8）");
    const calls = lastCalls(ownerSvc, "query").slice(-2).map((c) => c[1]);
    assert.deepStrictEqual(calls, [
      { capability: "quote.batch", params: { instrumentIds: items.slice(0, 32) } },
      { capability: "quote.batch", params: { instrumentIds: items.slice(32) } },
    ], "第一片 32 项、第二片 8 项，顺序不乱");
  } finally {
    L1.dispose();
    L2.dispose();
    gw.stubs.serviceScript = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// V4：refresh 新增 quotes（任意资产集——市场页当前可见行，不是配置自选）。owner 不变量与 MC-LC-31 相同：
// 规范化后的 instrumentIds 原样交给 service.refresh；与 watchlist 的差别是「不读配置自选」——
// 空集 / 全非法即零任务，绝不落成刷新配置自选。
test("[V4-LC-05] refresh scope quotes（owner）：instrumentIds 去重、丢非字符串、截 200 后透传；空集不回落配置自选；不改调用方 spec", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV405");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true, market_watchlist: { items: ["x:y:cfg"] } });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    const spec = { scope: "quotes", instrumentIds: ["a:b:1", "a:b:2", "a:b:1", "", 7, null, "a:b:3"] };
    await L.refresh(spec);
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1], { scope: "quotes", instrumentIds: ["a:b:1", "a:b:2", "a:b:3"] },
      "quotes：规范化后的任意资产集原样透传（不是配置自选）");
    assert.deepStrictEqual(spec.instrumentIds, ["a:b:1", "a:b:2", "a:b:1", "", 7, null, "a:b:3"], "不改调用方传入的 spec 对象");
    await L.refresh({ scope: "quotes", instrumentIds: [] });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1], { scope: "quotes", instrumentIds: [] }, "空集：空表透传（服务层零任务）");
    await L.refresh({ scope: "quotes" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1], { scope: "quotes", instrumentIds: [] }, "缺 instrumentIds：空表，不回落配置自选 x:y:cfg");
    await L.refresh({ scope: "quotes", instrumentIds: "a:b:1" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1], { scope: "quotes", instrumentIds: [] }, "非数组：空表");
    const many = Array.from({ length: 260 }, (_, i) => "x:y:" + (i + 1));
    await L.refresh({ scope: "quotes", instrumentIds: many });
    const out = lastCalls(svc, "refresh").pop()[1];
    assert.strictEqual(out.instrumentIds.length, 200, "超过自选上限 200 的部分截掉（与 applyConfig 同口径）");
    assert.deepStrictEqual(out.instrumentIds, many.slice(0, 200), "保持调用方顺序");
    // watchlist 语义不受影响：仍解析配置自选
    await L.refresh({ scope: "watchlist" });
    assert.deepStrictEqual(lastCalls(svc, "refresh").pop()[1], { scope: "watchlist", instrumentIds: ["x:y:cfg"] }, "watchlist 仍读配置自选");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// V4：peer 路径 quotes 同语义——任意资产集按 32 项分片代理 quote.batch（不变量与 V4-LC-04 相同）；空集零代理。
test("[V4-LC-06] peer 路径 quotes 40 项拆成 32+8 两次 quote.batch 代理；空集与去重后空集零代理", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV406");
  gw.stubs.serviceScript = { query: scriptQueryResult() };
  const items = Array.from({ length: 40 }, (_, i) => "x:y:" + (i + 1));
  const L1 = makeLifecycle(dir);
  const L2 = makeLifecycle(dir);
  try {
    L1.applyConfig({ enabled: true, market_watchlist: { items: ["x:y:cfg"] } });
    await L1.activate();
    L2.applyConfig({ enabled: true, market_watchlist: { items: ["x:y:cfg"] } });
    await L2.activate();
    assert.strictEqual(L2.state().role, "peer");
    const ownerSvc = gw.lastService(); // L2 首轮探测即命中存活 owner → peer 不装配服务，lastService 是 L1 的
    const rq = await L2.refresh({ scope: "quotes", instrumentIds: items.concat([items[0]]) });
    assert.strictEqual(rq.length, 2, "去重后 40 项 → 恰好两片（32 + 8）");
    assert.deepStrictEqual(lastCalls(ownerSvc, "query").slice(-2).map((c) => c[1]), [
      { capability: "quote.batch", params: { instrumentIds: items.slice(0, 32) } },
      { capability: "quote.batch", params: { instrumentIds: items.slice(32) } },
    ], "第一片 32 项、第二片 8 项，顺序不乱；不是配置自选");
    const before = lastCalls(ownerSvc, "query").length;
    assert.deepStrictEqual(await L2.refresh({ scope: "quotes", instrumentIds: [] }), [], "空集：零任务零代理");
    assert.deepStrictEqual(await L2.refresh({ scope: "quotes", instrumentIds: ["", 7] }), [], "全非法：零任务零代理");
    assert.deepStrictEqual(await L2.refresh({ scope: "quotes" }), [], "缺 instrumentIds：零任务零代理（不回落配置自选）");
    assert.strictEqual(lastCalls(ownerSvc, "query").length, before, "空集不出代理请求");
  } finally {
    gw.stubs.serviceScript = {};
    L1.dispose();
    L2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// V4：自选上限 50 → 200（契约 B）。applyConfig 只取非空字符串、去重、截 200；263 项（含重复与非字符串）→ 恰好 200 项交给服务。
test("[V4-LC-07] applyConfig 自选上限 200：263 项去重、丢非法后截到恰好 200 项交给 service；非法形态仍按空表记账", { timeout: 15000 }, async () => {
  const dir = tmpdir("lcV407");
  const L = makeLifecycle(dir);
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const svc = gw.lastService();
    const many = Array.from({ length: 260 }, (_, i) => "x:y:" + (i + 1));
    L.applyConfig({ market_watchlist: { items: many.concat(["x:y:1", "", 42, null]), highFreq: ["x:y:1"] } });
    const fwd = lastCalls(svc, "applyConfig").pop()[1];
    assert.deepStrictEqual(fwd.market_watchlist.items, many.slice(0, 200), "去重丢非法后 260 项截到前 200 项，顺序不变");
    assert.strictEqual(L.__diag().diag.invalidConfigKeys, 0, "列表里有非法项不等于整键非法");
    L.applyConfig({ market_watchlist: { items: "nope" } });
    assert.deepStrictEqual(lastCalls(svc, "applyConfig").pop()[1].market_watchlist.items, [], "items 非数组：整键按空表");
    assert.strictEqual(L.__diag().diag.invalidConfigKeys, 1, "并计一次 invalidConfigKeys");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
