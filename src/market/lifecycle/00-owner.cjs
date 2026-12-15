// ===== lifecycle/00-owner.cjs · owner 选举、描述符与认证材料 =====
// 依据：架构分册 specs/market-architecture.md §5（选举算法、§5.2.5 stale 清理六步、§5.3 前置条件、§5.4 自证与失去、
// §5.8 Windows：端点是具名管道，没有 socket 文件 / inode / stale 清理，按各函数内的 win32 分支走）。
// 总纲 §5.3「禁止删除仍存活 owner 的 socket」。
// macOS 实测（2026-12-04，Node 26 / darwin 27）：connect 到普通文件/目录 → ENOTSOCK；
// 不存在路径 → ENOENT；SIGKILL 残留 socket → ECONNREFUSED（且干净 close 会自动摘文件）。
// 因此 POSIX 的「明确的无监听」判定码 = ECONNREFUSED | ENOENT | ENOTSOCK（ENOTSOCK 是规格
// 之外补充的，普通文件永远不会是监听者；已列入最终回复待主 Agent 确认）。
// Windows 实测（2026-12-15，Node 24.21 / 26、win32 26300）：端点必须是显式的 \\.\pipe\ 名——带盘符的文件路径 listen 直接
// EACCES（不是「任意字符串都当管道名」）；首 listen 者胜，后来者 EADDRINUSE；无监听时 connect 报 ENOENT（已在
// 无监听判定表内）；持有进程被杀后管道名立即消失，server.close() 之后要到在途连接全部销毁才放开（网关关停序排空
// ≤500ms 后强拆）——没有残留端点文件，不需要 stale 清理与占位目录；管道名没有长度预算；对管道名 stat 时灵时不灵
// （有连接时直接 EBUSY），inode 不能当身份。管道名字空间全机共享：任何本机用户都能先占一个名字，所以 win32 上
// 交出认证材料之前先核对服务端身份（mktProbeOwner 的 verifyOwner、gateway/20-client 的 mktGwVerifyOwner）。

var mktFs = require("node:fs");
var mktPath = require("node:path");
var mktCrypto = require("node:crypto");

var MKT_DIR_MODE = 0o700;
var MKT_FILE_MODE = 0o600;
var MKT_OWNER_DESCRIPTOR = "owner.json";
var MKT_GENERATION_FLOOR = "generation-floor.json";   // 代际地板（S8 第二轮）：描述符链断时同目录代际仍只升不降
var MKT_AUTH_FILE = "auth";
var MKT_ENDPOINT_FILE = "gw.sock";
var MKT_ENDPOINT_SHORT_FILE = "m.s"; // §3.8 超长回退：端点仍在本目录，文件名省 4 字节
var MKT_SHORT_DIR_PREFIX = "zm-"; // §3.8 短目录回退：<回退根>/zm-<uid>-<sha256(dataPath)[0:12]>/（见 mktResolveMarketDir）
var MKT_STALE_MARKER_PREFIX = ".stale.";
var MKT_PLACEHOLDER_MARK = "retire"; // 监听退场占位目录里的标记文件（内容是本进程 pid）
var MKT_ELECTION_ROUNDS = 4;
var MKT_ELECTION_BACKOFF_MS = [250, 500, 1000];
var MKT_PROBE_DEFAULT_TIMEOUT_MS = 1500;
// Windows 端点前缀：\\.\pipe\ 是本机管道名字空间（扁平、无路径长度限制），名字后缀由 market 目录规范形式的哈希得出
//（mktCanonicalWinDir）
var MKT_PIPE_PREFIX = "\\\\.\\pipe\\zusage-market-";

function mktIsWindows() {
  return process.platform === "win32";
}

// 「明确的无监听」判定（§5.2.3/§5.2.5 第 2 步）
var MKT_CLEAR_NO_LISTENER_CODES = { ECONNREFUSED: 1, ENOENT: 1, ENOTSOCK: 1 };

function mktIsClearNoListenerCode(code) {
  return mktIsOwn(MKT_CLEAR_NO_LISTENER_CODES, String(code));
}

function mktMarketDirOf(dataPath) {
  return mktPath.join(String(dataPath || ""), "market");
}

// POSIX socket 路径按字节计（UTF-8，不含结尾 NUL）的上限：macOS 取 103、Linux sun_path 108 取 107——保守值，
// 带 NUL 结尾、任何本机工具都连得上（macOS 上 Node 可到 104，那是靠不结尾的写法）。市场 MCP 已删除，这个上限
// 不再是为它保留的，只是没有放宽的理由；网关 bind/connect 同走此限。
// Windows 端点是具名管道名，不受 sun_path 预算约束：取 Infinity 让 mktEndpointForDir 的「放得下」判定恒真。
function mktSocketPathMaxBytes() {
  if (mktIsWindows()) return Infinity;
  return process.platform === "darwin" ? 103 : 107;
}

// 单个目录里的端点路径判定（架构分册 §3.8）。POSIX = <dir>/gw.sock，放不下改 <dir>/m.s，仍放不下则 fits:false。
// 用哪个目录由 mktResolveMarketDir 决定（数据目录放不下时回退短目录）；两边都放不下才是 endpoint-too-long。
// Windows = \\.\pipe\zusage-market-<sha256(market 目录规范形式)[0:16]>：同一目录的各实例算出同一个名字（靠它找到彼此），
// 不同目录互不相干；没有「放不下」，恒 fits:true。
// → { fits:true, endpoint } | { fits:false, endpoint:"" }
function mktIsPipeName(s) {
  return typeof s === "string" && s.indexOf(MKT_PIPE_PREFIX) === 0;
}

// win32 目录的规范形式：绝对路径 → 已存在的最深一级祖先取真实路径（真实大小写、8.3 短名展开、目录联接解析）
// → 余下尚未存在的分量接回去 → 整体小写（NTFS 路径不分大小写）。哈希入参必须是它：同一个 market 目录的不同写法
// （短名 / 长名、大小写、斜杠方向、相对路径）若算出不同的管道名，各实例会各占一个名字、共享同一份描述符与认证材料，
// 结果是两个 owner（双采集、预算双花）。目录还不存在时也能算（走已存在的祖先）。
function mktCanonicalWinDir(dir) {
  var abs = mktPath.resolve(String(dir));
  var rest = [];
  var cur = abs;
  for (;;) {
    var real = null;
    try { real = mktFs.realpathSync.native(cur); } catch (e) { real = null; }
    if (real != null) return mktPath.join.apply(mktPath, [real].concat(rest)).toLowerCase();
    var parent = mktPath.dirname(cur);
    if (parent === cur) return abs.toLowerCase();
    rest.unshift(mktPath.basename(cur));
    cur = parent;
  }
}

// win32 端点名：管道前缀 + market 目录规范形式的 sha256 前 16 位十六进制
function mktPipeNameForDir(dir) {
  return MKT_PIPE_PREFIX + mktCrypto.createHash("sha256").update(mktCanonicalWinDir(dir), "utf8").digest("hex").slice(0, 16);
}

function mktEndpointForDir(dir) {
  if (mktIsWindows()) return { fits: true, endpoint: mktPipeNameForDir(dir) };
  var full = mktPath.join(dir, MKT_ENDPOINT_FILE);
  if (Buffer.byteLength(full) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: full };
  var short = mktPath.join(dir, MKT_ENDPOINT_SHORT_FILE);
  if (Buffer.byteLength(short) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: short };
  return { fits: false, endpoint: "" };
}

// ---- 目录可信校验（工作包 ENGINE 分册：POSIX 短 socket 放在当前用户 0700 私有目录，验证 owner、mode、symlink）----
// auth 与 owner.json 都写在这个目录里，所以整条路径都要可信：从根逐级看到目录本身，每一级必须是目录、属主是 root 或本人、
// 不被 group/other 改写——唯一例外是 root 所有＋sticky 的公共目录（/tmp、/var/folders 这一类，谁都不能换别人的条目）。
// 祖先里的符号链接只认 root / 本人的，链接目标再过一遍；目录本身必须是真目录（lstat 不跟随：链接能把 socket 目录指到别处）。
// Windows：Node 的 lstat mode 是合成值（目录恒 0o666、uid 恒 0）、mkdir/chmod 的 mode 位不生效、没有 getuid——POSIX 的
// 属主与权限位校验在这台机器上没有可读的事实源，不再判（Windows 的访问控制走 ACL，由用户目录自身的 ACL 兜底）；
// 「每一级必须是真目录」这条仍然校验（junction / 符号链接祖先同样按 lstat 结果判）。
// 当前进程的 uid；没有 getuid 的平台为 null（判空 = 不看属主，只看权限位；Windows 连权限位也不看）
function mktSelfUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

// 单级祖先目录的可信判定。statLike = lstat/stat 结果（不含「是不是符号链接」，那一步调用方先看）。
// → null 可信 | "not_a_directory" | "owner"（属主既不是 root 也不是本人）| "writable"（group/other 可写，且不是 root＋sticky）
function mktDirTrustOf(statLike, uid) {
  if (!statLike || typeof statLike.isDirectory !== "function" || !statLike.isDirectory()) return "not_a_directory";
  // Windows：mode 位是合成的 0o666，按 POSIX 规则每级都会落 "writable"；这里只保留「是目录」这一条
  if (mktIsWindows()) return null;
  if (uid != null && statLike.uid !== 0 && statLike.uid !== uid) return "owner";
  if (((statLike.mode & 0o022) !== 0) && !(statLike.uid === 0 && (statLike.mode & 0o1000) !== 0)) return "writable";
  return null;
}

// 末级目录（放 auth 的那一级）的判定：必须是真目录（lstat 结果——符号链接落 not_a_directory），且是本人所有。
// → null 可信 | "not_a_directory" | "dir_owner"
function mktFinalDirTrustOf(statLike, uid) {
  if (!statLike || typeof statLike.isDirectory !== "function" || !statLike.isDirectory()) return "not_a_directory";
  if (uid != null && statLike.uid !== uid) return "dir_owner";
  return null;
}

// 整条路径的逐级校验。stopAtMissing = true 时走到第一个不存在的分量就停（建目录之前先查：来路不明的目录下面连目录都不建）。
// 路径按平台切分：POSIX 按 "/"，Windows 按 "\" 与 "/"（path.resolve 在 Windows 上产出反斜杠路径，按 "/" 切会得到
// 整串一个元素、拼出 "/C:\..." 这种不存在的路径，每级祖先都判 not_a_directory）。
// → { ok:true } | { ok:false, reason }；reason 取 not_a_directory | dir_ancestor（某级祖先不可信）| dir_owner（目录本身不是本人的）
function mktDirTrust(dir, uid, stopAtMissing) {
  var onWindows = mktIsWindows();
  var parts = mktPath.resolve(String(dir)).split(onWindows ? /[\\/]+/ : "/");
  var last = -1;
  for (var i = 0; i < parts.length; i++) if (parts[i]) last = i;
  var sep = onWindows ? "\\" : "/";
  var cur = "";
  for (var j = 0; j <= last; j++) {
    if (!parts[j]) continue;
    // Windows 的第一个分量是盘符（"C:"），单独作为前缀（lstat("C:") 是盘相对路径——解析到进程在该盘的当前目录，
    // 这里只借它核「是个目录」；从第二级起拼出的都是绝对路径）；
    // 之后每一级都是「前缀 + 分隔符 + 分量」。POSIX 首级时 cur 为空，得到的正是 "/tmp" 这种以分隔符开头的绝对路径
    if (onWindows && cur === "" && /^[A-Za-z]:$/.test(parts[j])) cur = parts[j];
    else cur = cur + sep + parts[j];
    var st;
    try {
      st = mktFs.lstatSync(cur);
    } catch (e) {
      if (stopAtMissing && e && e.code === "ENOENT") return { ok: true };
      return { ok: false, reason: "not_a_directory" };
    }
    if (j === last) {
      var own = mktFinalDirTrustOf(st, uid);
      return own ? { ok: false, reason: own } : { ok: true };
    }
    if (st.isSymbolicLink()) {
      if (uid != null && st.uid !== 0 && st.uid !== uid) return { ok: false, reason: "dir_ancestor" };
      var target = null;
      try { target = mktFs.statSync(cur); } catch (e2) { /* 断链：下面按不是目录处理 */ }
      var linkBad = target ? mktDirTrustOf(target, uid) : "not_a_directory";
      if (linkBad) return { ok: false, reason: linkBad === "not_a_directory" ? "not_a_directory" : "dir_ancestor" };
      continue;
    }
    var bad = mktDirTrustOf(st, uid);
    if (bad) return { ok: false, reason: bad === "not_a_directory" ? "not_a_directory" : "dir_ancestor" };
  }
  return { ok: true };
}

// 目录就绪 = 建出来（递归、0700）＋整条路径可信＋权限位恰好 0700（不符 chmod 一次，失败即禁用）。
// 任何一步不满足都不启用网关（fail-closed）：不改别人的目录、不在来路不明的目录里写 auth / owner.json。
// opts.uid 仅供用例注入（验证「目录属主不是本人」的分支——测试进程没法 chown）；生产不传，取当前进程的 uid。
// → { ok:true } | { ok:false, reason }；reason 另有 mkdir/chmod 的 errno（EACCES 等）或 dir_mode
function mktPrepareMarketDir(dir, opts) {
  var uid = opts && opts.uid != null ? opts.uid : mktSelfUid();
  try {
    var pre = mktDirTrust(dir, uid, true);
    if (!pre.ok) return pre;
    mktFs.mkdirSync(dir, { recursive: true, mode: MKT_DIR_MODE });
    var trust = mktDirTrust(dir, uid, false);
    if (!trust.ok) return trust;
    // 权限位恰好 0700（不符 chmod 一次，失败即禁用）只在 POSIX 核：Windows 的 lstat mode 是合成的 0o666、chmod 不改变它，
    // 按这条判会把每个目录都判成 dir_mode
    if (!mktIsWindows()) {
      var st = mktFs.lstatSync(dir);
      if ((st.mode & 0o777) !== MKT_DIR_MODE) {
        try { mktFs.chmodSync(dir, MKT_DIR_MODE); } catch (e) { return { ok: false, reason: "dir_mode" }; }
      }
    }
    return { ok: true };
  } catch (e2) {
    return { ok: false, reason: (e2 && e2.code) || "mkdir_failed" };
  }
}

// ---- 端点目录判定（架构分册 §3.8；V4 增补短目录回退，工作包 R13「长路径阻塞 → 短路径候选」）----
//   1. <dataPath>/market 放得下（gw.sock，其次 m.s）→ 用它：与旧版同一目录，混跑的旧实例找得到同一份描述符；
//   2. 放不下 → 回退到 <回退根>/zm-<uid>-<sha256(dataPath)[0:12]>/：同一 dataPath 的各实例算出同一路径（靠它找到同一份
//      描述符），不同用户、不同 dataPath 互不相干。回退根缺省是系统临时目录（macOS 上是本人专用的 0700 目录；Linux 上
//      通常是个公共目录，回退目录自身 0700、名字带 uid）。此前走到这里直接不启用——主目录稍长的用户整个行情模块不可用；
//   3. 仍放不下 → fits:false：调用方不启用网关、不建目录、不写文件（endpoint-too-long），不回退 loopback、不写半截路径。
// 纯路径计算，不落盘（建目录与可信校验在 mktPrepareMarketDir）。shortRoot 缺省 = 系统临时目录；测试可注入，传 null 关闭回退。
// → { fits:true, dir, endpoint, kind } | { fits:false, dir:"", endpoint:"", kind:"" }
//   kind：data（<dataPath>/market/gw.sock）| data-short-name（<dataPath>/market/m.s）| short-dir（短目录回退）
function mktShortRootDefault() {
  return mktPath.resolve(require("node:os").tmpdir());
}

function mktShortDirName(dataPath) {
  var uid = mktSelfUid();
  var h = mktCrypto.createHash("sha256").update(mktPath.resolve(String(dataPath)), "utf8").digest("hex").slice(0, 12);
  return MKT_SHORT_DIR_PREFIX + (uid == null ? "" : String(uid) + "-") + h;
}

function mktResolveMarketDir(dataPath, shortRoot) {
  var primary = mktMarketDirOf(dataPath);
  var p = mktEndpointForDir(primary);
  // Windows 的端点是管道名、恒放得下，不会走到短目录回退；kind 直接取 "pipe"
  if (p.fits) return { fits: true, dir: primary, endpoint: p.endpoint, kind: mktIsWindows() ? "pipe" : (mktPath.basename(p.endpoint) === MKT_ENDPOINT_FILE ? "data" : "data-short-name") };
  var root = shortRoot === undefined ? mktShortRootDefault() : shortRoot;
  if (root == null || root === "") return { fits: false, dir: "", endpoint: "", kind: "" };
  var alt = mktPath.join(mktPath.resolve(String(root)), mktShortDirName(dataPath));
  var a = mktEndpointForDir(alt);
  if (!a.fits) return { fits: false, dir: "", endpoint: "", kind: "" };
  return { fits: true, dir: alt, endpoint: a.endpoint, kind: "short-dir" };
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

// 代际地板：确认 ownership 成功后写、confirm 时读。损坏 / 缺失按 0（与描述符缺失同口径）；写失败尽力而为——
// 地板丢了最多退回「描述符链」口径，不阻塞确认（S8 第二轮：视图水位线锁死的引擎根因）
function mktReadGenerationFloor(dir) {
  try {
    var parsed = JSON.parse(mktFs.readFileSync(mktPath.join(dir, MKT_GENERATION_FLOOR), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.v !== 1) return 0;
    return typeof parsed.floor === "number" && parsed.floor >= 0 ? Math.floor(parsed.floor) : 0;
  } catch (e) {
    return 0;
  }
}

function mktWriteGenerationFloor(dir, floor) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_GENERATION_FLOOR), JSON.stringify({ v: 1, floor: floor }) + "\n", MKT_FILE_MODE);
  } catch (e) { /* 尽力 */ }
}

function mktWriteAuthFileSync(dir, token) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_AUTH_FILE), String(token) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 认证材料：randomBytes(32) 十六进制（§5.1）；peer 同读此文件（§7.2；MCP 服务已移除）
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
function mktRetireEndpoint(endpoint, ino) {
  // Windows：端点是具名管道，随监听实例句柄回收而消失（在途连接排空 / 强拆之后）、没有文件可被误删，也不需要占位目录——
  // 直接按 "retired" 走正常 close。
  // 「被取代」在管道上由首 listen 者胜保证（后来者 EADDRINUSE），不存在 POSIX 那种「旧 owner close 删掉继任者 socket」的风险
  if (mktIsWindows()) return "retired";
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
// opts.verifyOwner（可选；win32 上由选举与 peer 探测循环传入）：先过 mktGwVerifyOwner 核对服务端确实持有认证材料，
// 核不上就不发认证材料、回 { alive:false, code:"UNVERIFIED" }——它不在「明确无监听」判定表里，调用方只会退避重探、
// 不去动任何东西。可信并原样透传的只有两类：连接层的系统错误码（ENOENT 等）与 TIMEOUT——崩溃接管的判定不受影响；
// 对端在应答里自称的失败码里只有 bad_version / busy 照旧透传，其余（含占着名字的进程伪造的 "ENOENT"）一律 UNVERIFIED。
async function mktProbeOwner(endpoint, opts) {
  var net = require("node:net");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  if (opts && opts.verifyOwner === true) {
    var verdict = await mktGwVerifyOwner(String(endpoint), opts.token, timeoutMs);
    if (!verdict || verdict.verdict !== "verified") {
      var code = !verdict ? "UNVERIFIED"
        : verdict.verdict === "timeout" ? "TIMEOUT"
        : verdict.verdict === "connect" ? verdict.code
        : verdict.verdict === "app" && (verdict.code === "bad_version" || verdict.code === "busy") ? verdict.code
        : "UNVERIFIED";
      return { alive: false, code: code };
    }
  }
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
  // Windows：管道没有 stale 文件（进程退出即消失；close 之后到在途连接销毁才放开），EADDRINUSE 只可能是活 owner
  //（或正在排空退场的前任）——不动任何东西、回探测循环，
  // 由它以 peer 身份加入（lstat(管道名) 会 ENOENT，占位目录自愈与 socket 类型判定在这里都没有对象）
  if (mktIsWindows()) return { outcome: "skip", marker: null };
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
// Windows：端点是具名管道、没有 inode——前置条件 3（inode 自守）不适用，ino 记 null；「仍是 owner」由引擎的
// verifyOwnershipSync 按网关是否仍在监听判定（首 listen 者胜，别人绑不上同名管道）
async function mktConfirmOwnership(ctx) {
  var onWindows = mktIsWindows();
  var ino = onWindows ? null : mktEndpointIno(ctx.endpoint); // listen 后立即记录（前置条件 3 的基准）
  if (!onWindows && ino == null) return { ok: false, reason: "endpoint_vanished" };
  var prev = ctx.generationBase;
  var floor = mktReadGenerationFloor(ctx.dir);
  var generation = Math.max(prev && typeof prev.generation === "number" && prev.generation >= 0 ? Math.floor(prev.generation) : 0, floor) + 1;
  var written = mktWriteDescriptorSync(
    ctx.dir,
    { v: 1, protocolVersion: MKT_PROTOCOL_VERSION, instanceId: ctx.instanceId, generation: generation, endpoint: ctx.endpoint, startedAt: Math.floor(ctx.now() / 1000), state: "owner" }
  );
  if (!written) return { ok: false, reason: "descriptor_write_failed" };
  var back = mktReadDescriptor(ctx.dir); // 前置条件 2：回读 instanceId === 自己
  if (!back || back.instanceId !== ctx.instanceId) return { ok: false, reason: "descriptor_readback_failed" };
  if (!onWindows && mktEndpointIno(ctx.endpoint) !== ino) return { ok: false, reason: "endpoint_replaced" }; // 前置条件 3：inode 自守
  if (!mktWriteAuthFileSync(ctx.dir, ctx.token)) return { ok: false, reason: "auth_write_failed" }; // 前置条件 5
  mktWriteGenerationFloor(ctx.dir, generation);   // 全部前置条件过了才落地板：失败的确认不抬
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
    // win32：描述符带 instanceId 才探测——探测先经 HMAC 质询–应答核对服务端身份（核不上不发认证材料），认不认它当 owner 还要看应答里的
    // instanceId 与描述符是否一致；描述符没有 instanceId 就无从对照，不探测、直接参选（名字被占则 bind 报 EADDRINUSE、走退避重探）。POSIX 不需要这道前提。
    var canVerify = !mktIsWindows() || (desc && typeof desc.instanceId === "string" && desc.instanceId.length > 0);
    if (desc && desc.state === "owner" && typeof desc.endpoint === "string" && desc.endpoint && canVerify) {
      // win32：探测打自己算出的管道名，并先核对服务端身份（mktGwVerifyOwner：核不上不发认证材料）；描述符里的 endpoint
      // 只用来核对——对不上就不认它当 owner。管道名字空间全机共享，不像 socket 文件待在本人 0700 的目录里。POSIX 两者恒相等。
      var probeTarget = mktIsWindows() ? endpoint : desc.endpoint;
      var probe = await mktProbeOwner(probeTarget, Object.assign({ token: mktReadAuthFile(dir), instanceId: instanceId, timeoutMs: probeTimeoutMs },
        mktIsWindows() ? { verifyOwner: true } : {}));
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 探测返回后再核：作废后不去清理端点
      if (probe.alive) {
        if (probe.reply && probe.reply.instanceId === desc.instanceId && desc.endpoint === probeTarget) {
          return { role: "peer", endpoint: probeTarget, generation: Number(probe.reply.generation) || 0, instanceId: desc.instanceId };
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
