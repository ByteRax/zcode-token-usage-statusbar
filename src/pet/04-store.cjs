/* ---------------------------------------------------------------------------
 * ZCode Pet v2 · 长期库存储（specs/pet-library.md「存储层」，实现合同 §6，E）
 *
 * 库根 ~/.zcode/zusage-pets/（env ZUSAGE_PETS_DIR 覆盖，ZCODE_DESKTOP_HOME_DIR 定 home）：
 * 不写运行目录（install.py --remove 会 rmtree）、不写插件缓存、不写 asar。
 * 布局：index.json（权威索引，同目录 tmp + rename 原子替换）、config.json（05-config 所有）、
 * packages/<key>/gen-<n>/（不可变代际目录，gen 号取该键既有最大号 +1）、
 * tmp/stage-<pid>-<rand>/.owner（写入暂存 + 归属标记）、index.json.lock（跨进程锁）。
 *
 * 写序：校验完整 stage → rename 进 packages/<key>/gen-<n>（目标号唯一，绝不覆盖）
 * → 原子替换 index.json → 返回 → GC 旧代际（index 无引用且超龄才删）。
 * 并发：进程内 Promise 队列串行 + O_EXCL 锁文件（pid 存活主判据、30s 锁龄兜底，
 * rename 接管后必须核对内容，照 zupicoApply；锁内重读最新 index 再判定）。
 * Windows：rename 替换已存在文件是原子的（MOVEFILE_REPLACE_EXISTING），但目标被杀软/
 * 索引器瞬时占用会 EPERM/EBUSY —— 有界重试（照 runtime_lock._replace 语义）。
 * 崩溃恢复 recover() 幂等：只清自己 tmp/ 命名空间下带本进程风格 .owner 标记且超龄的
 * stage、超龄的 index tmp 残留、index 无引用且超龄的 gen；index 损坏 = corrupt
 * fail-closed 保留原字节（不 GC）。GC/清理绝不碰库根之外的目录，也绝不删不认识的文件。
 * 顶层只声明（const/function），零副作用；错误一律 throw petErr(code, detail?)（00-parse）。
 * ------------------------------------------------------------------------- */

const petStoreFs = require("fs");
const petStorePath = require("path");
const petStoreOs = require("os");
const petStoreCrypto = require("crypto");

const PET_STORE_CAPS = { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 };   // §5 冻结（v557 起上限 16，原 8）
const PET_STORE_GC_AGE_MS = 30 * 60 * 1000;      // stage/tmp 残留/gen 的超龄线：不确定则保留
const PET_STORE_LOCK_STALE_MS = 30000;           // 锁龄兜底接管（活写者的锁靠 pid 判据保护）
const PET_STORE_LOCK_TRIES = 40;                 // 有界等待 ≈4s，仍拿不到按 busy
const PET_STORE_LOCK_TICK_MS = 100;
const PET_STORE_REPLACE_RETRIES = 10;            // Windows rename 目标被占用的有界重试
const PET_STORE_STAGE_PREFIX = "stage-";         // 只清本命名空间：tmp/ 下以它开头
const PET_STORE_OWNER_NS = "pet-store";          // .owner 标记内容归属

/* 库根定位：env ZUSAGE_PETS_DIR 显式覆盖（测试隔离入口），支持 "~/x" 相对 home 展开；
 * 否则 <home>/.zcode/zusage-pets，home 取 ZCODE_DESKTOP_HOME_DIR || os.homedir()
 * （与账号管家 account-core.cjs:24 同款，测试可用 env 指到隔离目录）。 */
function petStoreDefaultRoot(env) {
  const e = env || process.env;
  const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
  const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
    ? e.ZCODE_DESKTOP_HOME_DIR : petStoreOs.homedir();
  if (override) {
    if (override === "~" || override.indexOf("~/") === 0) return petStorePath.join(home, override.slice(2));
    return petStorePath.resolve(override);
  }
  return petStorePath.join(home, ".zcode", "zusage-pets");
}

function petStoreSleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* 无 Atomics 就自旋让出无效，重试退化为立即 */ }
}

function petStoreSha256(buf) {
  return petStoreCrypto.createHash("sha256").update(buf).digest("hex");
}

/* 入参字节归一：Buffer 原样；ArrayBuffer/TypedArray 转 Buffer；其余 invalid。 */
function petStoreToBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(new Uint8Array(bytes));
  throw petErr("invalid", "bytes");
}

/* Windows 私有目录 ACL（照 account-core.cjs:153-171：只在目录根设一次可继承「仅当前用户」
 * FullControl ACE；$ErrorActionPreference=Stop，5s 超时，stdio ignore，失败抛出由调用方
 * 记日志不阻塞——权限收紧失败不该让素材库不可用）。child_process 是 Node 内置模块，
 * 函数内惰性 require（普通 Node 测试在非 win32 平台不会走到）。 */
/* 会话级记账（照 account-core）：首装首建只发生一次，但用户删库重建会再走到 !existed 分支——
 * 异步失败也不重试，同一会话内至多冷启一次。 */
var petStoreAclStarted = false;

function petStoreRestrictWindowsAccess(dir, log) {
  let cp;
  try { cp = require("child_process"); } catch (e) { return; }
  const program = petStorePath.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl = New-Object System.Security.AccessControl.DirectorySecurity",
    "$acl.SetAccessRuleProtection($true,$false)",
    "$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')",
    "$acl.AddAccessRule($rule)",
    "Set-Acl -LiteralPath $env:ZUSAGE_PETS_ACL_PATH -AclObject $acl",
  ].join("\n");
  /* 异步 execFile（照 account-core.cjs 的 issue #638 修法）：同步冷启 PowerShell 每次 1.5–2 秒，
   * 会阻塞主进程——首建库发生在 inject-main 模块加载路径上，期间全部窗口无响应。失败只记日志
   * 不阻塞（权限维持默认是既有语义，profile 下目录默认继承私有 ACL）；回调里不抛（记日志通道
   * 自身出错也不能变成主线程未捕获异常）。 */
  const fail = (e) => { try { if (log) log("pet store: Windows ACL 设置失败（继续，权限维持默认）:", e && e.message); } catch (e2) { } };
  try {
    cp.execFile(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      env: Object.assign({}, process.env, { ZUSAGE_PETS_ACL_PATH: dir }),
      windowsHide: true, timeout: 5000, stdio: "ignore",
    }, (error) => { if (error) fail(error); });
  } catch (e) { fail(e); }
}

/* 建库根：mkdir 0700；win32 设 ACL；非 win32 权限不符再 chmod（不逐文件收紧，
 * 文件继承目录权限）。返回目录是否真实新建（首次用）。 */
function petStoreEnsureRoot(fsMod, root, log) {
  const existed = fsMod.existsSync(root);
  fsMod.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fsMod.lstatSync(root);
  if (!stat.isDirectory()) throw petErr("io_error", "library root is not a directory");
  if (process.platform === "win32") {
    if (!existed && !petStoreAclStarted) {
      petStoreAclStarted = true;   // 先记账（照 account-core）：异步失败也不重试
      petStoreRestrictWindowsAccess(root, log);
    }
  } else if ((stat.mode & 0o777) !== 0o700) {
    fsMod.chmodSync(root, 0o700);
  }
}

/* O_EXCL 锁：pid 存活是主判据（kill(pid,0) ESRCH=死主；EPERM=活着但不同会话也算活），
 * 锁龄 30s 只兜进程清单不可得的场景；接管用 rename 原子覆盖死主锁，接管后核对内容
 * 是自己的 marker 才进临界区（两个竞争接管者先后 rename，后写者覆盖前者的标记）。
 * 有界等待 ≈4s，拿不到 throw busy。index.json.lock 与 config.json.lock 各护各的文件；
 * 既有锁序只有 index→config 一向（prune 在 index 锁内拿 config 锁），config 侧绝不
 * 反向拿 index 锁，无死锁。 */
function petStoreAcquireLock(fsMod, lockPath, marker) {
  for (let i = 0; i < PET_STORE_LOCK_TRIES; i++) {
    try {
      const fd = fsMod.openSync(lockPath, "wx");
      try { fsMod.writeFileSync(fd, marker); } finally { fsMod.closeSync(fd); }
      return lockPath;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw petErr("io_error", (e && e.message) || "lock");
      /* 先量锁龄，再单独解析内容：空 / 截断 / 非法 JSON 的锁是崩溃留下的（写在 openSync(wx) 与 writeFileSync
       * 之间），没有 pid 可查，只能按锁龄判——刚建的空锁（毫秒级）是在途持有者，超过阈值才接管。此前解析失败
       * 就跳过判定，锁会永久死锁（第一轮审查 J-R1-MAIN-05）。 */
      let stale = false;
      let age = NaN;
      try { age = Date.now() - fsMod.statSync(lockPath).mtimeMs; } catch (e3) { /* 锁刚被释放：下一轮重试 */ }
      if (Number.isFinite(age)) {
        let owner = null, parsed = false;
        try { owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8")); parsed = !!(owner && typeof owner === "object"); } catch (e3) { /* 空 / 截断 */ }
        if (!parsed) {
          stale = age > PET_STORE_LOCK_STALE_MS;
        } else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_STORE_LOCK_STALE_MS;
        }
      }
      if (stale) {
        const tmp = lockPath + ".tmp." + process.pid + "." + Date.now();
        try {
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) {
          try { fsMod.unlinkSync(tmp); } catch (e5) { }
          /* 覆盖失败再走普通重试 */
        }
      }
    }
    petStoreSleepSync(PET_STORE_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet store lock");
}

/* 只释放内容核对是自己 marker 的锁；崩溃残留留给下次接管（照 zupicoApply finally）。 */
function petStoreReleaseLock(fsMod, lockPath, marker) {
  try {
    if (fsMod.readFileSync(lockPath, "utf8") === marker) fsMod.unlinkSync(lockPath);
  } catch (e) { }
}

/* 同目录 tmp + rename 原子替换；Windows 上目标被瞬时占用（杀软/索引器/读者句柄）会
 * EPERM/EBUSY —— 有界重试（照 runtime_lock.py 的 os.replace 重试语义）。 */
/* rename 前对来源文件 fsync：掉电窗口内「无 fsync 的 rename」可留下零字节/半截目标——
 * index.json 损坏按规格 fail-closed 不重建，等价整个素材库变砖，值得一次 fsync。
 * 尽力而为：来源是目录、stub 无 openSync/fsyncSync、文件系统不支持时一律忽略。 */
function petStoreSyncFile(fsMod, file) {
  let fd = -1;
  try {
    if (typeof fsMod.openSync === "function" && typeof fsMod.fsyncSync === "function") {
      fd = fsMod.openSync(file, "r+");
      fsMod.fsyncSync(fd);
    }
  } catch (e) { }
  if (fd >= 0) { try { fsMod.closeSync(fd); } catch (e2) { } }
}

function petStoreReplaceFile(fsMod, from, to) {
  petStoreSyncFile(fsMod, from);
  let last = null;
  for (let i = 0; i < PET_STORE_REPLACE_RETRIES; i++) {
    try { fsMod.renameSync(from, to); return; } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") break;
    petStoreSleepSync(50 + i * 25);
  }
  try { fsMod.unlinkSync(from); } catch (e) { }
  throw petErr("io_error", (last && last.message) || "replace");
}

/* 读 index.json：缺文件 = 全新空库（ok/revision 0）；解析/形状坏 = corrupt；
 * schemaVersion 非 1 = unsupported-schema。fail-closed：绝不按空库覆盖坏文件。 */
function petStoreReadIndex(fsMod, root) {
  const file = petStorePath.join(root, "index.json");
  let text;
  try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return { state: "ok", fresh: true, revision: 0, packages: [] };
    throw petErr("io_error", (e && e.message) || "read index");
  }
  let st;
  try { st = JSON.parse(text); } catch (e) { return { state: "corrupt" }; }
  if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt" };
  if (st.schemaVersion !== 1) return { state: "unsupported-schema" };
  if (!Array.isArray(st.packages) || typeof st.revision !== "number" || st.revision < 0 || Math.floor(st.revision) !== st.revision) {
    return { state: "corrupt" };
  }
  for (let i = 0; i < st.packages.length; i++) {
    const p = st.packages[i];
    if (!p || typeof p !== "object" || !isPetKey(p.key) ||
        !Number.isSafeInteger(p.rev) || p.rev < 0 ||
        !Number.isSafeInteger(p.gen) || p.gen < 1 ||
        !p.manifest || typeof p.manifest.sha256 !== "string" || !Number.isSafeInteger(p.manifest.bytes) || p.manifest.bytes < 0 ||
        !p.atlas || typeof p.atlas.sha256 !== "string" || !Number.isSafeInteger(p.atlas.bytes) || p.atlas.bytes < 0) {
      return { state: "corrupt" };
    }
  }
  return { state: "ok", revision: st.revision, packages: st.packages };
}

/* index 条目 → §5 冻结的 pkg 形状（剥掉内部 gen 字段，回执/列表不泄内部布局）。 */
function petStorePublicPkg(p) {
  return {
    key: p.key, provider: p.provider, id: p.id, displayName: p.displayName,
    author: p.author == null ? null : p.author, license: p.license == null ? null : p.license,
    format: p.format, width: p.width, height: p.height, createdAt: p.createdAt, rev: p.rev,
    sourceUrl: p.sourceUrl == null ? null : p.sourceUrl,
    manifest: { name: p.manifest.name, sha256: p.manifest.sha256, bytes: p.manifest.bytes },
    atlas: { name: p.atlas.name, mime: p.atlas.mime, sha256: p.atlas.sha256, bytes: p.atlas.bytes },
  };
}

function petStoreTotalBytes(packages) {
  let sum = 0;
  for (let i = 0; i < packages.length; i++) sum += (packages[i].manifest.bytes || 0) + (packages[i].atlas.bytes || 0);
  return sum;
}

/* 写 index：tmp 与目标同目录（同卷，杜绝 EXDEV）+ rename 有界重试。写失败时 tmp
 * 自清；旧 index 仍指旧有效代际 —— 读者永远只见完整新旧之一。 */
function petStoreWriteIndexAtomic(fsMod, root, revision, packages) {
  const file = petStorePath.join(root, "index.json");
  const body = JSON.stringify({ schemaVersion: 1, revision: revision, packages: packages }, null, 2) + "\n";
  const tmp = file + ".tmp." + process.pid + "." + Date.now();
  fsMod.writeFileSync(tmp, body, "utf8");
  petStoreReplaceFile(fsMod, tmp, file);
}

/* packages/<key>/ 下既有 gen-<n> 最大号 +1（崩溃孤儿代际占过的号不复用）。 */
function petStoreNextGen(fsMod, pkgDir) {
  let max = 0;
  let names;
  try { names = fsMod.readdirSync(pkgDir); } catch (e) { return 1; }
  for (let i = 0; i < names.length; i++) {
    const m = /^gen-(\d+)$/.exec(names[i]);
    if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; }
  }
  return max + 1;
}

/* 递归删除（目录或文件）；逐项重试一次以扛 Windows 瞬时占用；失败上抛由调用方决定。 */
function petStoreRmPath(fsMod, target) {
  try {
    fsMod.rmSync(target, { recursive: true, force: true });
  } catch (e) {
    petStoreSleepSync(50);
    fsMod.rmSync(target, { recursive: true, force: true });
  }
}

/* GC 单个键目录下无引用的 gen：只认 gen-<n> 命名；referenced = 该键当前 index 引用号集合。
 * index 非 ok 时不动任何 gen（没有引用真值，不确定则保留）。 */
function petStoreGcPackage(fsMod, pkgDir, referenced, cut) {
  /* cut = now() - GC 宽限（注入时钟算出）：此前这里写死 Date.now()，测试推进假时钟后孤儿代际不回收（J-R1-MAIN-15）；
   * 第二轮 J-R2-MAIN-02：installOnce 漏传 cut 时 undefined 比较恒 false → 刚被替换的旧代际被秒删。不确定则保留。 */
  if (!referenced || !Number.isFinite(cut)) return;
  let names;
  try { names = fsMod.readdirSync(pkgDir); } catch (e) { return; }
  for (let i = 0; i < names.length; i++) {
    const m = /^gen-(\d+)$/.exec(names[i]);
    if (!m) continue;   // 不认识的条目绝不碰
    if (referenced.has(parseInt(m[1], 10))) continue;
    const full = petStorePath.join(pkgDir, names[i]);
    try { if (fsMod.statSync(full).mtimeMs > cut) continue; } catch (e) { continue; }
    try { petStoreRmPath(fsMod, full); } catch (e) { }
  }
}

/* §5：移除包时同步从 config.json 的 enabledCustomIds 剔除该键（最小改动：只替换该数组
 * 并 bump revision，其余字段原样保留；config 损坏/不可读 = 跳过不修——05-config 会
 * fail-closed，这里绝不重建）。写前拿 config.json.lock（与 05-config 同一把锁）并在锁内
 * 重读，防与 pet-config-set 互相覆盖；锁序恒 index→config 一向，无死锁。 */
function petStorePruneEnabledIds(fsMod, root, key) {
  const file = petStorePath.join(root, "config.json");
  let st;
  try { st = JSON.parse(fsMod.readFileSync(file, "utf8")); } catch (e) { return; }
  if (!st || typeof st !== "object" || !Array.isArray(st.enabledCustomIds)) return;
  const next = st.enabledCustomIds.filter((k) => k !== key);
  if (next.length === st.enabledCustomIds.length) return;
  const marker = JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS });
  const lockPath = petStoreAcquireLock(fsMod, file + ".lock", marker);
  try {
    let fresh;
    try { fresh = JSON.parse(fsMod.readFileSync(file, "utf8")); } catch (e) { return; }   // 锁内重读，锁外读可能已错位
    if (!fresh || typeof fresh !== "object" || !Array.isArray(fresh.enabledCustomIds)) return;
    fresh.enabledCustomIds = fresh.enabledCustomIds.filter((k2) => k2 !== key);
    fresh.revision = (typeof fresh.revision === "number" ? fresh.revision : 0) + 1;
    const body = JSON.stringify(fresh, null, 2) + "\n";
    const tmp = file + ".tmp." + process.pid + "." + Date.now();
    fsMod.writeFileSync(tmp, body, "utf8");
    petStoreReplaceFile(fsMod, tmp, file);
  } finally {
    petStoreReleaseLock(fsMod, lockPath, marker);
  }
}

/* 长期库门面（合同 §6 冻结签名）。root 缺省取 petStoreDefaultRoot()；fs/now/log 可注入
 * （测试替身）。view/readAsset 是无锁读者（index 原子替换保证只见完整新旧之一）；
 * install/remove/recover 经进程内队列 + 跨进程锁串行。 */
function createPetStore(opts) {
  const o = opts || {};
  const fsMod = o.fs || petStoreFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petStorePath.resolve(o.root) : petStoreDefaultRoot(process.env);
  petStoreEnsureRoot(fsMod, root, log);
  let queue = Promise.resolve();

  function enqueue(job) {
    const run = queue.then(job, job);
    queue = run.then(function () { }, function () { });
    return run;
  }

  function lockMarker() {
    return JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS });
  }

  function view() {
    const st = petStoreReadIndex(fsMod, root);
    if (st.state !== "ok") return { state: st.state, revision: -1, packages: [], totalBytes: 0 };
    return {
      state: "ok", revision: st.revision,
      packages: st.packages.map(petStorePublicPkg),
      totalBytes: petStoreTotalBytes(st.packages),
    };
  }

  /* 安装/替换（合同 §6 input 形状）。语义：
   * - 同键同 manifest+atlas 哈希 → 幂等返回现有包（replaced:false，不写盘）；
   * - 同键不同哈希且未 replaceApproved → throw exists（detail 带 key/displayName/format）；
   * - replaceApproved 且 expectedRev 给定但既有包 rev 已变 → throw conflict（防 ABA）；
   * - 包数/总量超 caps → throw limit；
   * - signal 中止 → throw cancelled 且不留临时目录；
   * - 成功 → revision 单调 +1，旧代际留给超龄 GC。 */
  function installOnce(input) {
    if (!input || typeof input !== "object") throw petErr("invalid", "input");
    if (!isPetKey(input.key)) throw petErr("invalid", "key");
    if (input.signal && input.signal.aborted) throw petErr("cancelled");
    const mBytes = petStoreToBuffer(input.manifest && input.manifest.bytes);
    const aBytes = petStoreToBuffer(input.atlas && input.atlas.bytes);
    if (!mBytes.length || !aBytes.length) throw petErr("invalid", "empty bytes");
    const mSha = petStoreSha256(mBytes);
    const aSha = petStoreSha256(aBytes);
    if (input.manifest.sha256 && input.manifest.sha256 !== mSha) throw petErr("hash_mismatch", "manifest");
    if (input.atlas.sha256 && input.atlas.sha256 !== aSha) throw petErr("hash_mismatch", "atlas");
    if (typeof input.manifest.name !== "string" || !input.manifest.name ||
        input.manifest.name.indexOf("/") >= 0 || input.manifest.name.indexOf("\\") >= 0 ||
        input.manifest.name.indexOf("..") >= 0) throw petErr("invalid", "manifest name");
    if (typeof input.atlas.name !== "string" || !input.atlas.name ||
        input.atlas.name.indexOf("/") >= 0 || input.atlas.name.indexOf("\\") >= 0 ||
        input.atlas.name.indexOf("..") >= 0) throw petErr("invalid", "atlas name");

    const marker = lockMarker();
    const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
    let stageDir = null;
    try {
      const st = petStoreReadIndex(fsMod, root);   // 锁内重读：不信任锁外状态
      if (st.state === "corrupt") throw petErr("corrupt", "index.json");
      if (st.state === "unsupported-schema") throw petErr("unsupported_schema", "index.json");

      let idx = -1;
      for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === input.key) { idx = i; break; }
      if (idx >= 0) {
        const ex = st.packages[idx];
        if (ex.manifest.sha256 === mSha && ex.atlas.sha256 === aSha &&
            ex.manifest.bytes === mBytes.length && ex.atlas.bytes === aBytes.length) {
          return { ok: true, revision: st.revision, package: petStorePublicPkg(ex), replaced: false };
        }
        if (!input.replaceApproved) {
          const err = petErr("exists");
          err.detail = { key: input.key, displayName: ex.displayName, format: ex.format };
          throw err;
        }
        if (input.expectedRev != null && input.expectedRev !== ex.rev) throw petErr("conflict", "package rev changed");
      } else if (input.expectedRev != null && input.expectedRev > 0) {
        /* 调用方带着「替换既有包 rev=N（N>0）」的预期来，包却不在了（异步下载期间被别的窗口删除）：不得静默复活（J-R2-MAIN-03）；
         * expectedRev === 0 表示 resolve 时包本就不存在，带 replaceApproved:true 的新包正常安装（J-R2F-01）。 */
        throw petErr("conflict", "package removed since resolve");
      }

      const isNew = idx < 0;
      if (st.packages.length + (isNew ? 1 : 0) > PET_STORE_CAPS.maxPackages) throw petErr("limit", "maxPackages");
      const replacedBytes = isNew ? 0 : st.packages[idx].manifest.bytes + st.packages[idx].atlas.bytes;
      if (petStoreTotalBytes(st.packages) - replacedBytes + mBytes.length + aBytes.length > PET_STORE_CAPS.maxTotalBytes) {
        throw petErr("limit", "maxTotalBytes");
      }

      if (input.signal && input.signal.aborted) throw petErr("cancelled");
      const rev = st.revision + 1;
      const stageRel = PET_STORE_STAGE_PREFIX + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      stageDir = petStorePath.join(root, "tmp", stageRel);
      fsMod.mkdirSync(stageDir, { recursive: true });
      fsMod.writeFileSync(petStorePath.join(stageDir, ".owner"),
        JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS }), "utf8");
      fsMod.writeFileSync(petStorePath.join(stageDir, input.manifest.name), mBytes);
      if (input.signal && input.signal.aborted) throw petErr("cancelled");
      fsMod.writeFileSync(petStorePath.join(stageDir, input.atlas.name), aBytes);
      // 完整性复核：字节在内存里刚哈希过，这里校验落盘尺寸一致（防截断写）。
      if (fsMod.statSync(petStorePath.join(stageDir, input.manifest.name)).size !== mBytes.length ||
          fsMod.statSync(petStorePath.join(stageDir, input.atlas.name)).size !== aBytes.length) {
        throw petErr("io_error", "stage size mismatch");
      }
      if (input.signal && input.signal.aborted) throw petErr("cancelled");

      const pkgDir = petStorePath.join(root, "packages", input.key);
      fsMod.mkdirSync(pkgDir, { recursive: true });
      const genNum = petStoreNextGen(fsMod, pkgDir);
      // 目录 rename 同样走有界重试（目标号唯一，无覆盖歧义）：Windows 上杀软/索引器瞬时持有
      // 刚写完的 stage 目录会让无重试的 rename 直接 EPERM，整次安装 io_error（同文件
      // petStoreReplaceFile 的既有纪律）。
      petStoreReplaceFile(fsMod, stageDir, petStorePath.join(pkgDir, "gen-" + genNum));
      stageDir = null;   // 已发布；此后失败只留 index 无引用的 gen，交给 GC
      const entry = {
        key: input.key,
        provider: typeof input.provider === "string" ? input.provider : "local",
        id: typeof input.id === "string" ? input.id : input.key,
        displayName: typeof input.displayName === "string" ? input.displayName : input.key,
        author: input.author == null ? null : input.author,
        license: input.license == null ? null : input.license,
        format: input.format === 2 ? 2 : 1,
        width: input.width, height: input.height,
        createdAt: now(), rev: rev, sourceUrl: input.sourceUrl == null ? null : input.sourceUrl,
        gen: genNum,
        manifest: { name: input.manifest.name, sha256: mSha, bytes: mBytes.length },
        atlas: { name: input.atlas.name, mime: input.atlas.mime || "application/octet-stream", sha256: aSha, bytes: aBytes.length },
      };
      const packages = st.packages.slice();
      if (idx >= 0) packages[idx] = entry; else packages.push(entry);
      petStoreWriteIndexAtomic(fsMod, root, rev, packages);
      petStoreGcPackage(fsMod, pkgDir, new Set([genNum]), now() - PET_STORE_GC_AGE_MS);   // 旧代际留给宽限期内的无锁读者
      return { ok: true, revision: rev, package: petStorePublicPkg(entry), replaced: idx >= 0 };
    } finally {
      if (stageDir) { try { petStoreRmPath(fsMod, stageDir); } catch (e) { } }   // cancelled/io_error 不留临时目录
      petStoreReleaseLock(fsMod, lockPath, marker);
    }
  }

  function install(input) {
    return enqueue(function () { return installOnce(input); });
  }

  /* 移除：unpublish（index 先去掉条目）→ 删目标包目录（失败留待 GC）→
   * 从 config enabledCustomIds 剔除（§5）。expectedRev 是库 revision（st.revision，
   * 与 view 帧/回执里的 revision 一致；包自身的 rev 只用于 install/replace 的 ABA 判定），
   * 不符 throw conflict；键不存在 throw not_found。只删这一个键的目录。 */
  function removeOnce(key, expectedRev) {
    if (!isPetKey(key)) throw petErr("invalid", "key");
    const marker = lockMarker();
    const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
    try {
      const st = petStoreReadIndex(fsMod, root);
      if (st.state === "corrupt") throw petErr("corrupt", "index.json");
      if (st.state === "unsupported-schema") throw petErr("unsupported_schema", "index.json");
      let idx = -1;
      for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === key) { idx = i; break; }
      if (idx < 0) throw petErr("not_found", key);
      if (st.revision !== expectedRev) throw petErr("conflict", "revision");
      const packages = st.packages.slice();
      packages.splice(idx, 1);
      const rev = st.revision + 1;
      petStoreWriteIndexAtomic(fsMod, root, rev, packages);   // 先 unpublish
      try { petStoreRmPath(fsMod, petStorePath.join(root, "packages", key)); } catch (e) { log("pet store: remove dir failed:", e && e.message); }
      try { petStorePruneEnabledIds(fsMod, root, key); } catch (e) { log("pet store: prune enabledCustomIds failed:", e && e.message); }
      return { ok: true, revision: rev };
    } finally {
      petStoreReleaseLock(fsMod, lockPath, marker);
    }
  }

  function remove(key, expectedRev) {
    return enqueue(function () { return removeOnce(key, expectedRev); });
  }

  /* 读图集字节：包在库但 gen 文件读不到（被外部清掉）→ null；index 非 ok → fail-closed。 */
  function readAsset(key) {
    const st = petStoreReadIndex(fsMod, root);
    if (st.state !== "ok") throw petErr(st.state === "corrupt" ? "corrupt" : "unsupported_schema", "index.json");
    let entry = null;
    for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === key) { entry = st.packages[i]; break; }
    if (!entry) return null;
    let bytes;
    try {
      bytes = fsMod.readFileSync(petStorePath.join(root, "packages", key, "gen-" + entry.gen, entry.atlas.name));
    } catch (e) { return null; }
    return { bytes: bytes, mime: entry.atlas.mime, sha256: entry.atlas.sha256, name: entry.atlas.name };
  }

  /* 启动恢复（幂等，可重复调）：清超龄的 stage（必须带本命名空间 .owner 标记）、
   * 超龄的 index tmp 残留、index 无引用且超龄的 gen；index 损坏只清 tmp 不动 gen。
   * 全程在锁内，且绝不碰 tmp/packages 之外或不符合命名的东西。 */
  function recover() {
    return enqueue(function () {
      const marker = lockMarker();
      const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
      try {
        const st = petStoreReadIndex(fsMod, root);
        const cut = now() - PET_STORE_GC_AGE_MS;
        const tmpDir = petStorePath.join(root, "tmp");
        let names = null;
        try { names = fsMod.readdirSync(tmpDir); } catch (e) { }
        if (names) {
          for (let i = 0; i < names.length; i++) {
            if (names[i].indexOf(PET_STORE_STAGE_PREFIX) !== 0) continue;
            const full = petStorePath.join(tmpDir, names[i]);
            let okOwner = false, old = false;
            try {
              const stat = fsMod.statSync(full);
              old = stat.mtimeMs <= cut;
              const owner = JSON.parse(fsMod.readFileSync(petStorePath.join(full, ".owner"), "utf8"));
              okOwner = owner && owner.ns === PET_STORE_OWNER_NS;
            } catch (e) { }
            if (old && okOwner) { try { petStoreRmPath(fsMod, full); } catch (e2) { } }
          }
        }
        // root 下的 index tmp 残留（只认自己的前缀，超龄才删）
        let rootNames = null;
        try { rootNames = fsMod.readdirSync(root); } catch (e) { }
        if (rootNames) {
          for (let i = 0; i < rootNames.length; i++) {
            if (rootNames[i].indexOf("index.json.tmp.") !== 0 && rootNames[i].indexOf("index.json.lock.tmp.") !== 0) continue;
            const full = petStorePath.join(root, rootNames[i]);
            try { if (fsMod.statSync(full).mtimeMs <= cut) petStoreRmPath(fsMod, full); } catch (e) { }
          }
        }
        if (st.state === "ok") {
          const ref = new Map();   // key -> Set(gen)
          for (let i = 0; i < st.packages.length; i++) {
            const p = st.packages[i];
            if (!ref.has(p.key)) ref.set(p.key, new Set());
            ref.get(p.key).add(p.gen);
          }
          const pkgRoot = petStorePath.join(root, "packages");
          let keys = null;
          try { keys = fsMod.readdirSync(pkgRoot); } catch (e) { }
          if (keys) {
            for (let i = 0; i < keys.length; i++) {
              const refSet = ref.get(keys[i]) || new Set();
              petStoreGcPackage(fsMod, petStorePath.join(pkgRoot, keys[i]), refSet, cut);
            }
            // index 已无此键 → 整键目录内 gen 全部无引用，逐个走超龄判定
            for (let i = 0; i < keys.length; i++) {
              if (ref.has(keys[i])) continue;
              const dir = petStorePath.join(pkgRoot, keys[i]);
              let gens = null;
              try { gens = fsMod.readdirSync(dir); } catch (e) { }
              if (!gens) continue;
              for (let j = 0; j < gens.length; j++) {
                if (!/^gen-(\d+)$/.test(gens[j])) continue;
                const full = petStorePath.join(dir, gens[j]);
                try { if (fsMod.statSync(full).mtimeMs > cut) continue; } catch (e) { continue; }
                try { petStoreRmPath(fsMod, full); } catch (e2) { }
              }
              try {
                if (fsMod.readdirSync(dir).length === 0 && fsMod.statSync(dir).mtimeMs <= cut) petStoreRmPath(fsMod, dir);
              } catch (e) { }
            }
          }
        }
      } finally {
        petStoreReleaseLock(fsMod, lockPath, marker);
      }
    });
  }

  function dispose() {
    /* 释放引用：在途 job 由队列自然排干（同步 job 无法中断）；重启后由新实例 recover 接管。 */
    queue = Promise.resolve();
  }

  return { view: view, install: install, remove: remove, readAsset: readAsset, recover: recover, dispose: dispose };
}
