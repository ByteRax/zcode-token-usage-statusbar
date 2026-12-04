// ===== lifecycle/00-owner.cjs · owner 选举、描述符与认证材料 =====
// 依据：架构分册 specs/market-architecture.md §5（选举算法、§5.2.5 stale 清理六步、§5.3 前置条件、
// §5.4 自证与失去、§5.8 Windows 差异）。总纲 §5.3「禁止删除仍存活 owner 的 socket」。
// macOS 实测（2026-12-04，Node 26 / darwin 27）：connect 到普通文件/目录 → ENOTSOCK；
// 不存在路径 → ENOENT；SIGKILL 残留 socket → ECONNREFUSED（且干净 close 会自动摘文件）。
// 因此 POSIX 的「明确的无监听」判定码 = ECONNREFUSED | ENOENT | ENOTSOCK（ENOTSOCK 是规格
// 之外补充的，普通文件永远不会是监听者；已列入最终回复待主 Agent 确认）。

var mktFs = require("node:fs");
var mktPath = require("node:path");
var mktCrypto = require("node:crypto");

var MKT_DIR_MODE = 0o700;
var MKT_FILE_MODE = 0o600;
var MKT_OWNER_DESCRIPTOR = "owner.json";
var MKT_AUTH_FILE = "auth";
var MKT_ENDPOINT_FILE = "gw.sock";
var MKT_ENDPOINT_SHORT_FILE = "m.s"; // §3.8 超长回退：端点仍在本目录，文件名省 4 字节
var MKT_STALE_MARKER_PREFIX = ".stale.";
var MKT_PLACEHOLDER_MARK = "retire"; // 监听退场占位目录里的标记文件（内容是本进程 pid）
var MKT_ELECTION_ROUNDS = 4;
var MKT_ELECTION_BACKOFF_MS = [250, 500, 1000];
var MKT_PROBE_DEFAULT_TIMEOUT_MS = 1500;

function mktIsWindows() {
  return process.platform === "win32";
}

// 「明确的无监听」判定（§5.2.3/§5.2.5 第 2 步）。Windows 命名管道只有 ENOENT（未实机，§5.9）。
function mktClearNoListenerCodes() {
  return mktIsWindows() ? { ENOENT: 1 } : { ECONNREFUSED: 1, ENOENT: 1, ENOTSOCK: 1 };
}

function mktIsClearNoListenerCode(code) {
  return mktIsOwn(mktClearNoListenerCodes(), String(code));
}

function mktMarketDirOf(dataPath) {
  return mktPath.join(String(dataPath || ""), "market");
}

// POSIX socket 路径按字节计（UTF-8，不含结尾 NUL）的上限，取客户端里最严的一个：macOS 上 Node 可到 104，
// 但 MCP 服务是 Python，CPython 的 socket 对 >= 104 字节报 AF_UNIX path too long（实测 103 可连）→ 取 103；
// Linux sun_path 108 取 107。Windows 具名管道无路径限制。
function mktSocketPathMaxBytes() {
  return process.platform === "darwin" ? 103 : 107;
}

// 端点路径的唯一判定点（架构分册 §3.8）。POSIX = <dir>/gw.sock，放不下改 <dir>/m.s，仍放不下则 fits:false
// （调用方不启用网关、不建目录、不写文件，诊断记 endpoint-too-long；不回退 loopback、不写半截路径）。
// Windows = 具名管道，名字空间扁平无路径限制。→ { fits:true, endpoint } | { fits:false, endpoint:"" }
function mktEndpointForDir(dir) {
  if (mktIsWindows()) {
    var name = "zusage-market-" + mktCrypto.createHash("sha256").update(String(dir)).digest("hex").slice(0, 16);
    return { fits: true, endpoint: "\\\\.\\pipe\\" + name };
  }
  var full = mktPath.join(dir, MKT_ENDPOINT_FILE);
  if (Buffer.byteLength(full) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: full };
  var short = mktPath.join(dir, MKT_ENDPOINT_SHORT_FILE);
  if (Buffer.byteLength(short) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: short };
  return { fits: false, endpoint: "" };
}

function mktPrepareMarketDir(dir) {
  try {
    mktFs.mkdirSync(dir, { recursive: true, mode: MKT_DIR_MODE });
    var st = mktFs.statSync(dir);
    if (!st.isDirectory()) return { ok: false, reason: "not_a_directory" };
    if ((st.mode & 0o777) !== MKT_DIR_MODE) {
      try { mktFs.chmodSync(dir, MKT_DIR_MODE); } catch (e) { return { ok: false, reason: "dir_mode" }; }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e && e.code) || "mkdir_failed" };
  }
}

// 原子写（tmp + rename；Windows 上 rename 目标存在会失败，按 extension-main.cjs 先例重试）
function mktAtomicWriteFileSync(filePath, text, mode) {
  var tmp = filePath + ".tmp-" + mktCrypto.randomBytes(6).toString("hex");
  mktFs.writeFileSync(tmp, text, { mode: mode });
  for (var i = 0; i < 3; i++) {
    try {
      mktFs.renameSync(tmp, filePath);
      try { mktFs.chmodSync(filePath, mode); } catch (e2) { /* umask 已保证 */ }
      return;
    } catch (e) {
      if (!mktIsWindows()) {
        try { mktFs.unlinkSync(tmp); } catch (e3) { /* 尽力 */ }
        throw e;
      }
      try { mktFs.unlinkSync(filePath); } catch (e4) { /* 尽力 */ }
    }
  }
  try { mktFs.unlinkSync(tmp); } catch (e5) { /* 尽力 */ }
  throw mktErr("unavailable", "atomic write failed: " + mktPath.basename(filePath));
}

function mktWriteDescriptorSync(dir, desc) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), JSON.stringify(desc) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 描述符损坏 / 无法解析 → 视同不存在（§5.7）
function mktReadDescriptor(dir) {
  try {
    var parsed = JSON.parse(mktFs.readFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function mktWriteAuthFileSync(dir, token) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_AUTH_FILE), String(token) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 认证材料：randomBytes(32) 十六进制（§5.1）；peer 与 mcp 同读此文件（§7.2）
function mktReadAuthFile(dir) {
  try {
    var t = String(mktFs.readFileSync(mktPath.join(dir, MKT_AUTH_FILE), "utf8")).trim();
    return /^[0-9a-f]{32,256}$/.test(t) ? t : null;
  } catch (e) {
    return null;
  }
}

function mktGenToken() {
  return mktCrypto.randomBytes(32).toString("hex");
}

// inode 自守 / 自证（§5.3.3、§5.4）；ENOENT → null
function mktEndpointIno(endpoint) {
  try {
    return mktFs.statSync(endpoint).ino;
  } catch (e) {
    return null;
  }
}

// ---- 监听退场（§5.4 保证链）----
// Node 的 server.close() 会让 libuv 按「绑定时的路径名」unlink 文件且不看 inode（2026-12-04 实测：继任者绑在
// 同一路径后，旧 owner 一 close 就把继任者的 socket 删了）。所以 close 之前先按 inode 判定端点归属：自己的名字
// 改名挪走再删，并用一个非空目录占住路径（bind → EADDRINUSE；候选者的自愈只认空目录或已死进程留下的占位，
// 动不了活的）。本进程 pid 写在占位目录的标记文件里，供后来的选举判断占位是不是死进程留下的。
function mktPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}

// 占位目录残留自愈（选举前调用）。→ "none"（路径上没有目录）| "healed"（已清掉）| "blocked"（活着的退场序列
// 或别的东西：不动）。只可能是上次进程在「建占位 → close → 删占位」之间退出才会留下：空目录直接删；只剩标记
// 文件且标记里的进程已不在 → 删；其它一律不动。
function mktPlaceholderHeal(endpoint) {
  var st;
  try {
    st = mktFs.lstatSync(endpoint);
  } catch (e) {
    return "none";
  }
  if (!st.isDirectory()) return "none";
  var marker = mktPath.join(endpoint, MKT_PLACEHOLDER_MARK);
  try {
    var names = mktFs.readdirSync(endpoint);
    if (names.length === 0) {
      mktFs.rmdirSync(endpoint);
      return "healed";
    }
    if (names.length === 1 && names[0] === MKT_PLACEHOLDER_MARK) {
      var pid = parseInt(String(mktFs.readFileSync(marker, "utf8")).trim(), 10);
      if (Number.isFinite(pid) && pid > 0 && !mktPidAlive(pid)) {
        mktFs.unlinkSync(marker);
        mktFs.rmdirSync(endpoint);
        return "healed";
      }
    }
  } catch (e2) { /* 读不了 / 删不掉：按 blocked 处理 */ }
  return "blocked";
}

function mktPlaceholderRemove(endpoint) {
  try { mktFs.unlinkSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK)); } catch (e) { /* 尽力 */ }
  try { mktFs.rmdirSync(endpoint); } catch (e2) { /* 尽力；留给 mktPlaceholderHeal */ }
}

// 监听退场的唯一执行点。ino = listen 成功后记下的 inode。→
//   "deposed" — 路径已是别人的：调用方绝不 close（只拆连接、unref，句柄随进程退出回收）
//   "skipped"  — 无法安全退场（改名 / 建占位失败）：按 deposed 处理
//   "retired"  — 自己的名字已挪走并删除、占位目录已就位：调用方 close 后立即 mktPlaceholderRemove
//   "win"      — Windows 具名管道无文件，直接 close
function mktRetireEndpoint(endpoint, ino) {
  if (mktIsWindows()) return "win";
  if (ino == null) return "skipped";
  var inoNow = mktEndpointIno(endpoint);
  if (inoNow != null && inoNow !== ino) return "deposed";
  if (inoNow != null) {
    var retire = endpoint + MKT_STALE_MARKER_PREFIX + "retire-" + mktCrypto.randomBytes(6).toString("hex");
    try {
      mktFs.renameSync(endpoint, retire);
    } catch (e) {
      return "skipped";
    }
    var moved = mktEndpointIno(retire);
    if (moved != null && moved !== ino) {
      // stat 与 rename 之间被别人换了文件：把它的名字还回去，自己按被取代处理
      try { mktFs.renameSync(retire, endpoint); } catch (e2) { /* 尽力还原 */ }
      return "deposed";
    }
    try { mktFs.unlinkSync(retire); } catch (e3) { /* 已被并发的 .stale.* 清理删掉 */ }
  }
  try {
    mktFs.mkdirSync(endpoint, { mode: MKT_DIR_MODE });
    mktFs.writeFileSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK), String(process.pid) + "\n", { mode: MKT_FILE_MODE });
  } catch (e4) {
    mktPlaceholderRemove(endpoint);
    return "skipped";
  }
  return "retired";
}

// 探测一个端点上是否有存活 owner（connect + 完整握手）。结果：
//   { alive:true, reply } | { alive:false, code }（code 是 errno 或 TIMEOUT / BAD_REPLY / unauthorized 等）
function mktProbeOwner(endpoint, opts) {
  var net = require("node:net");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  return new Promise(function (resolve) {
    var s;
    try {
      s = net.connect(String(endpoint));
    } catch (e) {
      return resolve({ alive: false, code: (e && e.code) || "ERROR" });
    }
    var settled = false;
    var timer = setTimeout(function () {
      done({ alive: false, code: "TIMEOUT" });
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    var buf = Buffer.alloc(0);
    function done(r) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.removeAllListeners("data");
      s.removeAllListeners("error");
      s.removeAllListeners("close");
      try { s.destroy(); } catch (e) { /* 已关 */ }
      resolve(r);
    }
    s.on("error", function (e) {
      done({ alive: false, code: (e && e.code) || "ERROR" });
    });
    s.on("connect", function () {
      try {
        s.write(mktGwEncodeLine({ v: MKT_GW_PROTOCOL_V, auth: (opts && opts.token) || "", role: "peer", instanceId: (opts && opts.instanceId) || "probe" }));
      } catch (e2) {
        done({ alive: false, code: "EPIPE" });
      }
    });
    s.on("data", function (chunk) {
      if (settled) return;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      var idx = buf.indexOf(0x0a);
      if (idx === -1) {
        if (buf.length > MKT_GW_HANDSHAKE_MAX_BYTES) done({ alive: false, code: "BAD_REPLY" });
        return;
      }
      var reply;
      try {
        reply = JSON.parse(mktGwDecodeUtf8(buf.slice(0, idx)));
      } catch (e3) {
        return done({ alive: false, code: "BAD_REPLY" });
      }
      if (reply && reply.ok === true) done({ alive: true, reply: reply });
      else done({ alive: false, code: (reply && reply.error) || "BAD_REPLY" });
    });
  });
}

// §5.2.5 stale 清理六步（POSIX 唯一允许改动端点文件的路径）。返回：
//   { outcome:"cleaned", marker } — 可以立即重试 listen；marker 是本次改名文件（确认 owner 后删除；
//     ino 不一致时 marker 为 null —— 移走的可能是活监听者的文件，绝不能删，§5.2.5 第 4 步）
//   { outcome:"skip" } — 本轮放弃，回到探测循环
//   { outcome:"blocked", marker:null } — 路径上不是 socket：不动它，本次选举以 endpoint_blocked 结束
async function mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs) {
  // 0) 占位目录残留（§5.4 监听退场在删占位前退出）：空目录或标记进程已不在 → 清掉；活着的退场序列 → 不动
  if (mktPlaceholderHeal(endpoint) === "healed") return { outcome: "cleaned", marker: null };
  // 1) lstat 记 inode（不跟随符号链接）；文件已不存在 → 直接去 listen；不是 socket（含活着的占位目录、
  //    普通文件、非空目录）→ 不归我们动：blocked
  var inoX = null;
  var st1;
  try {
    st1 = mktFs.lstatSync(endpoint);
  } catch (e) {
    if (e && e.code === "ENOENT") return { outcome: "cleaned", marker: null };
    return { outcome: "skip", marker: null };
  }
  if (!st1.isSocket()) return { outcome: "blocked", marker: null };
  inoX = st1.ino;
  // 2) connect 探测，必须是明确的无监听；其它错误码一律按「未知」处理，不动文件
  var probe = await mktProbeOwner(endpoint, { timeoutMs: probeTimeoutMs });
  if (probe.alive || !mktIsClearNoListenerCode(probe.code)) return { outcome: "skip", marker: null };
  // 3) rename 改名（原子）
  var marker = endpoint + MKT_STALE_MARKER_PREFIX + instanceId;
  try {
    mktFs.renameSync(endpoint, marker);
  } catch (e2) {
    return { outcome: "skip", marker: null };
  }
  // 4) stat 改名后的文件核对 inode；三种情况都继续（§5.2.5 第 4 步）
  try {
    var st2 = mktFs.statSync(marker);
    if (st2.ino !== inoX) return { outcome: "cleaned", marker: null, note: "moved_a_live_listeners_file" };
  } catch (e3) {
    // ENOENT → 已被别的参选者处理
  }
  return { outcome: "cleaned", marker: marker };
}

// 确认成为 owner 后清理 .stale.* 残留（§5.2.5 第 6 步：它们永远不会是存活 owner 的端点）
function mktCleanupStaleMarkers(dir, ownMarker) {
  try {
    if (ownMarker) {
      try { mktFs.unlinkSync(ownMarker); } catch (e) { /* 尽力 */ }
    }
    var names = mktFs.readdirSync(dir);
    for (var i = 0; i < names.length; i++) {
      if (names[i].indexOf(MKT_STALE_MARKER_PREFIX) !== 0) continue;
      var full = mktPath.join(dir, names[i]);
      if (full === ownMarker) continue;
      try { mktFs.unlinkSync(full); } catch (e2) { /* 尽力 */ }
    }
  } catch (e3) { /* 尽力 */ }
}

// §5.3 成为 owner 的前置条件。ctx = { dir, endpoint, instanceId, token, generationBase, now }
async function mktConfirmOwnership(ctx) {
  var ino = mktEndpointIno(ctx.endpoint); // listen 后立即记录（前置条件 3 的基准）
  if (ino == null) return { ok: false, reason: "endpoint_vanished" };
  var prev = ctx.generationBase;
  var generation = (prev && typeof prev.generation === "number" && prev.generation >= 0 ? Math.floor(prev.generation) : 0) + 1;
  var written = mktWriteDescriptorSync(
    ctx.dir,
    { v: 1, protocolVersion: MKT_PROTOCOL_VERSION, instanceId: ctx.instanceId, generation: generation, endpoint: ctx.endpoint, startedAt: Math.floor(ctx.now() / 1000), state: "owner" }
  );
  if (!written) return { ok: false, reason: "descriptor_write_failed" };
  var back = mktReadDescriptor(ctx.dir); // 前置条件 2：回读 instanceId === 自己
  if (!back || back.instanceId !== ctx.instanceId) return { ok: false, reason: "descriptor_readback_failed" };
  if (mktEndpointIno(ctx.endpoint) !== ino) return { ok: false, reason: "endpoint_replaced" }; // 前置条件 3：inode 自守
  if (!mktWriteAuthFileSync(ctx.dir, ctx.token)) return { ok: false, reason: "auth_write_failed" }; // 前置条件 5
  return { ok: true, generation: generation, ino: ino };
}

// ---- 选举主流程（§5.2）。opts = { dir, endpoint, instanceId, token, bind, release, log, now, probeTimeoutMs, cancelled }
// cancelled(): 调用方的作废谓词——真则尽快以 ELECTION_CANCELLED 收尾：不再探测、不再参选、不再发起端点清理
//   （清理六步内部不再插入检查：第 4 步的 inode 核对保证移走活监听者的文件时不会删它，见 §5.2.5）
// bind(): () => Promise<{ ok:true } | { ok:false, code }> —— 由引擎提供（装配网关并 listen）
// release(): () => void —— bind 成功后确认失败时的回滚（引擎关网关）
// → { role:"owner", endpoint, generation, ino, token } | { role:"peer", endpoint, generation, instanceId }
//   | { role:"none", reason }
async function mktElectOwner(opts) {
  var dir = opts.dir;
  var endpoint = opts.endpoint;
  var instanceId = opts.instanceId;
  var token = opts.token;
  var bind = opts.bind;
  var release = opts.release || function () {};
  var now = typeof opts.now === "function" ? opts.now : Date.now;
  var probeTimeoutMs = Number.isFinite(opts.probeTimeoutMs) && opts.probeTimeoutMs > 0 ? opts.probeTimeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  var isWin = mktIsWindows();
  var cancelled = typeof opts.cancelled === "function" ? opts.cancelled : null;

  async function tryConfirm(generationBase) {
    var confirmed = await mktConfirmOwnership({ dir: dir, endpoint: endpoint, instanceId: instanceId, token: token, generationBase: generationBase, now: now });
    if (confirmed.ok) return { role: "owner", endpoint: endpoint, generation: confirmed.generation, ino: confirmed.ino, token: token };
    release(); // 确认失败必须释放已占住的监听（描述符指向的不是我们时绝不能留下假 owner）
    if (confirmed.reason === "endpoint_replaced" || confirmed.reason === "endpoint_vanished") return null; // 回到探测循环
    return { role: "none", reason: confirmed.reason };
  }

  for (var round = 0; round < MKT_ELECTION_ROUNDS; round++) {
    if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 每轮开头：在途期间被作废就不动文件、不参选
    if (round > 0) await mktDelay(MKT_ELECTION_BACKOFF_MS[Math.min(round - 1, MKT_ELECTION_BACKOFF_MS.length - 1)]);
    // 2. 读描述符并探测现存 owner
    var desc = mktReadDescriptor(dir);
    if (desc && desc.state === "owner" && typeof desc.endpoint === "string" && desc.endpoint) {
      var probe = await mktProbeOwner(desc.endpoint, { token: mktReadAuthFile(dir), instanceId: instanceId, timeoutMs: probeTimeoutMs });
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 探测返回后再核：作废后不去清理端点
      if (probe.alive) {
        if (probe.reply && probe.reply.instanceId === desc.instanceId) {
          return { role: "peer", endpoint: desc.endpoint, generation: Number(probe.reply.generation) || 0, instanceId: desc.instanceId };
        }
        continue; // 端点被未知身份占用：不动任何文件，退避重探
      }
      if (!mktIsClearNoListenerCode(probe.code)) continue; // 未知错误：不动文件
    }
    // 4. 参选
    var bindRes = await bind();
    if (bindRes.ok) {
      var owned = await tryConfirm(desc);
      if (owned) return owned;
      continue;
    }
    var code = bindRes.code;
    if (code === "ELECTION_CANCELLED") return { role: "none", reason: code }; // 调用方已作废本次选举：立即收尾，不再清理端点或重试
    if (isWin) {
      // Windows 命名管道：无 stale 文件（§5.8），EADDRINUSE 即有人监听 → 探测转 peer 或退避重试。未实机。
      var winProbe = await mktProbeOwner(endpoint, { token: mktReadAuthFile(dir), instanceId: instanceId, timeoutMs: probeTimeoutMs });
      if (winProbe.alive && desc && winProbe.reply && winProbe.reply.instanceId === desc.instanceId) {
        return { role: "peer", endpoint: endpoint, generation: Number(winProbe.reply.generation) || 0, instanceId: desc.instanceId };
      }
      continue;
    }
    if (code === "EADDRINUSE" || code === "EEXIST") {
      // macOS 实测：活 socket 路径通常报 EADDRINUSE，但三方并发参选的竞争窗口里也观察到 EEXIST；
      // 两者同义「路径被占」，是否 stale 交给六步里的 connect 探测判定（§5.2.4/§5.2.5）
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 作废后不发起端点清理
      // 5. stale 清理六步（唯一允许动端点文件的路径）
      var cleaned = await mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs);
      if (cleaned.outcome === "blocked") return { role: "none", reason: "endpoint_blocked" };
      if (cleaned.outcome !== "cleaned") continue; // 回到第 2 步
      var bindRes2 = await bind(); // 5.5 立即重试 listen
      if (bindRes2.ok) {
        var owned2 = await tryConfirm(desc);
        if (owned2 && owned2.role === "owner") {
          mktCleanupStaleMarkers(dir, cleaned.marker); // 5.6
          return owned2;
        }
        if (owned2 === null) continue;
        return owned2; // { role:"none", reason }
      }
      continue; // 竞争败者，回到第 2 步
    }
    return { role: "none", reason: code || "listen_failed" };
  }
  return { role: "none", reason: "election_exhausted" };
}

// Windows 自证：向自己的端点握手，应答 instanceId 必须是自己（§5.8）。本机不可测，未验证。
async function mktSelfVerifyByHandshake(endpoint, opts) {
  var probe = await mktProbeOwner(endpoint, { token: opts && opts.token, instanceId: opts && opts.instanceId, timeoutMs: MKT_PROBE_DEFAULT_TIMEOUT_MS });
  return !!(probe.alive && probe.reply && probe.reply.instanceId === (opts && opts.instanceId));
}

// 停用 / 失去所有权后的描述符收尾：state:"released"（§5.4、§7.3 第 5 步）
function mktReleaseDescriptorSync(dir, generation) {
  var prev = mktReadDescriptor(dir);
  mktWriteDescriptorSync(dir, {
    v: 1,
    protocolVersion: MKT_PROTOCOL_VERSION,
    instanceId: (prev && prev.instanceId) || "",
    generation: typeof generation === "number" ? generation : (prev && prev.generation) || 0,
    endpoint: (prev && prev.endpoint) || "",
    startedAt: (prev && prev.startedAt) || 0,
    state: "released",
  });
}

// 停用 / 失去所有权后的描述符收尾，只在描述符仍是自己的时候做（state 仍是 owner 且 instanceId 相符）：
// 被取代时它已经是继任者的描述符，覆盖成 released 会让后来者跳过探测、又因端点被占而选举耗尽（级联）。
function mktReleaseDescriptorIfOwn(dir, instanceId, generation) {
  var prev = mktReadDescriptor(dir);
  if (!prev || prev.state !== "owner" || prev.instanceId !== instanceId) return false;
  mktReleaseDescriptorSync(dir, generation);
  return true;
}

function mktDelay(ms) {
  return new Promise(function (resolve) {
    var t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") t.unref();
  });
}
