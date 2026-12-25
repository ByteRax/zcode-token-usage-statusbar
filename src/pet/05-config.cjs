/* ---------------------------------------------------------------------------
 * ZCode Pet v2 · 宠物配置（specs/pet-library.md「配置」，实现合同 §5/§6，E）
 *
 * config.json（库根）= 跨窗口共享的活跃配置，主进程权威 + revision CAS：
 *   {schemaVersion:1, revision, enabledCustomIds:[], placement, lookEnabled, hoverEnabled,
 *    radius, scalePercent, freePositions}
 * patch 只许 §5 白名单键（不含 schemaVersion/revision，多余键 invalid）；值域校验全在这里。
 * 缺文件 = 默认值，首次读取即写入（幂等，默认保持——老用户/新用户默认行为不变）；
 * 文件损坏 = corrupt fail-closed 保留原字节，绝不默默重建。
 * 并发：config.json.lock（O_EXCL，pid 存活 + 30s 龄兜底接管，照 zupicoApply）；
 * 04-store 的 prune 在 index 锁内拿同一把 config 锁（锁序恒 index→config，无死锁）。
 * 本分片自足：不调用 04-store 的内部函数（跨分片只走合同 §6 冻结的 createPetStore /
 * createPetConfig），因此锁/原子替换在这里有小段同型实现。顶层只声明，零副作用。
 * ------------------------------------------------------------------------- */

const petCfgFs = require("fs");
const petCfgPath = require("path");
const petCfgOs = require("os");

const PET_CFG_LOCK_STALE_MS = 30000;
const PET_CFG_LOCK_TRIES = 40;
const PET_CFG_LOCK_TICK_MS = 100;
const PET_CFG_REPLACE_RETRIES = 10;
const PET_CFG_NS = "pet-config";

/* §5 冻结默认（与合同 JSON 一字不差）。 */
function petConfigDefaults() {
  return {
    schemaVersion: 1, revision: 0,
    enabledCustomIds: [],
    placement: "composer",
    lookEnabled: true, hoverEnabled: true,
    radius: 220, scalePercent: 100,
    freePositions: {},
  };
}

const PET_CFG_PATCH_KEYS = {
  enabledCustomIds: true, placement: true, lookEnabled: true, hoverEnabled: true,
  radius: true, scalePercent: true, freePositions: true,
};

/* patch 校验与归一：返回只含合法键的子集对象；违规 throw invalid（detail=键名）。
 * - enabledCustomIds：数组 ≤16（v557 起原 8）、元素全是合法键（isPetKey）、不重复；
 * - placement ∈ {"composer","free"}；
 * - lookEnabled/hoverEnabled 严格布尔；
 * - radius 整数 100–500；scalePercent 整数 50–150；
 * - freePositions：≤32 项，键=合法键，值恰为 {nx,ny} 且各是 [0,1] 有限数。 */
function petConfigValidatePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw petErr("invalid", "patch");
  const out = {};
  const keys = Object.keys(patch);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!Object.prototype.hasOwnProperty.call(PET_CFG_PATCH_KEYS, k)) throw petErr("invalid", k);   // 含 schemaVersion/revision 与继承键名一并拒绝
    const v = patch[k];
    if (k === "enabledCustomIds") {
      if (!Array.isArray(v) || v.length > 16) throw petErr("invalid", k);   // v557 起上限 16（原 8）
      const seen = new Set();
      for (let j = 0; j < v.length; j++) {
        const id = v[j];
        if (typeof id !== "string" || !isPetKey(id)) throw petErr("invalid", k);
        if (seen.has(id)) throw petErr("invalid", k + ":duplicate");
        seen.add(id);
      }
      out[k] = v.slice();
    } else if (k === "placement") {
      if (v !== "composer" && v !== "free") throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "lookEnabled" || k === "hoverEnabled") {
      if (typeof v !== "boolean") throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "radius") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 100 || v > 500) throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "scalePercent") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 50 || v > 150) throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "freePositions") {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw petErr("invalid", k);
      const fks = Object.keys(v);
      if (fks.length > 32) throw petErr("invalid", k + ":too-many");
      const fp = {};
      for (let j = 0; j < fks.length; j++) {
        const fk = fks[j];
        if (!isPetKey(fk)) throw petErr("invalid", k + ":key");
        const pos = v[fk];
        if (!pos || typeof pos !== "object" || Array.isArray(pos)) throw petErr("invalid", k + ":value");
        const pk = Object.keys(pos);
        if (pk.length !== 2 || pk.indexOf("nx") < 0 || pk.indexOf("ny") < 0) throw petErr("invalid", k + ":value");
        const nx = pos.nx, ny = pos.ny;
        if (typeof nx !== "number" || !isFinite(nx) || nx < 0 || nx > 1) throw petErr("invalid", k + ":nx");
        if (typeof ny !== "number" || !isFinite(ny) || ny < 0 || ny > 1) throw petErr("invalid", k + ":ny");
        fp[fk] = { nx: nx, ny: ny };
      }
      out[k] = fp;
    }
  }
  return out;
}

/* 存量 config 的读侧校验（宽容未知键做前向兼容，已知键逐个验型）。 */
function petConfigCheckStored(st) {
  if (!st || typeof st !== "object" || Array.isArray(st)) return false;
  if (typeof st.revision !== "number" || st.revision < 0 || Math.floor(st.revision) !== st.revision) return false;
  if (!Array.isArray(st.enabledCustomIds) || st.enabledCustomIds.length > 16) return false;
  for (let i = 0; i < st.enabledCustomIds.length; i++) if (!isPetKey(st.enabledCustomIds[i])) return false;
  if (st.placement !== "composer" && st.placement !== "free") return false;
  if (typeof st.lookEnabled !== "boolean" || typeof st.hoverEnabled !== "boolean") return false;
  if (typeof st.radius !== "number" || !Number.isInteger(st.radius) || st.radius < 100 || st.radius > 500) return false;
  if (typeof st.scalePercent !== "number" || !Number.isInteger(st.scalePercent) || st.scalePercent < 50 || st.scalePercent > 150) return false;
  if (!st.freePositions || typeof st.freePositions !== "object" || Array.isArray(st.freePositions)) return false;
  const fks = Object.keys(st.freePositions);
  if (fks.length > 32) return false;
  for (let i = 0; i < fks.length; i++) {
    if (!isPetKey(fks[i])) return false;
    const pos = st.freePositions[fks[i]];
    if (!pos || typeof pos !== "object") return false;
    if (typeof pos.nx !== "number" || !isFinite(pos.nx) || pos.nx < 0 || pos.nx > 1) return false;
    if (typeof pos.ny !== "number" || !isFinite(pos.ny) || pos.ny < 0 || pos.ny > 1) return false;
  }
  return true;
}

function petCfgSleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { }
}

let petCfgLockSeq = 0;
function petCfgMakeMarker(ns, ts) {
  petCfgLockSeq = (petCfgLockSeq + 1) % 1e9;
  return JSON.stringify({ pid: process.pid, ts: ts, seq: petCfgLockSeq, ns: ns });
}
function petCfgMakeTmp(base, ts) {
  petCfgLockSeq = (petCfgLockSeq + 1) % 1e9;
  return base + ".tmp." + process.pid + "." + ts + "." + petCfgLockSeq;
}

/* 有界等待（锁至多 40×100ms，替换重试 50–275ms）。定时器不 unref：要保活到 Promise 落定——
 * 事件循环没有其它句柄时（裸 node 进程、脚本、测试），unref 会让进程在等待中直接退出，
 * set() 既不 resolve 也不 reject；同步版靠阻塞天然没有这个问题。 */
function petCfgSleepAsync(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

/* 同目录 tmp + rename 原子替换（异步退避版，不阻塞主进程事件循环）。 */
function petCfgReplaceFileAsync(fsMod, from, to) {
  petStoreSyncFile(fsMod, from);
  let i = 0;
  function attempt() {
    let last = null;
    try { fsMod.renameSync(from, to); return Promise.resolve(); } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") {
      try { fsMod.unlinkSync(from); } catch (e2) { }
      return Promise.reject(petErr("io_error", (last && last.message) || "replace"));
    }
    if (i >= PET_CFG_REPLACE_RETRIES - 1) {
      try { fsMod.unlinkSync(from); } catch (e3) { }
      return Promise.reject(petErr("io_error", (last && last.message) || "replace"));
    }
    const waitMs = 50 + i * 25;
    i++;
    return petCfgSleepAsync(waitMs).then(attempt);
  }
  return attempt();
}

/* 同目录 tmp + rename 原子替换；Windows EPERM/EBUSY 有界重试（照 runtime_lock 语义）。 */
function petCfgReplaceFile(fsMod, from, to) {
  petStoreSyncFile(fsMod, from);   // rename 前 fsync（WDA：掉电防半截 config；尽力而为）
  let last = null;
  for (let i = 0; i < PET_CFG_REPLACE_RETRIES; i++) {
    try { fsMod.renameSync(from, to); return; } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") break;
    petCfgSleepSync(50 + i * 25);
  }
  try { fsMod.unlinkSync(from); } catch (e) { }
  throw petErr("io_error", (last && last.message) || "replace");
}

/* O_EXCL 锁（照 zupicoApply：pid 存活主判据 + 30s 龄兜底 + 接管后内容核对）。 */
function petCfgAcquireLock(fsMod, lockPath, marker) {
  for (let i = 0; i < PET_CFG_LOCK_TRIES; i++) {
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
          stale = age > PET_CFG_LOCK_STALE_MS;
        } else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_CFG_LOCK_STALE_MS;
        }
      }
      if (stale) {
        const tmp = petCfgMakeTmp(lockPath, Date.now());
        try {
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) {
          try { fsMod.unlinkSync(tmp); } catch (e5) { }
        }
      }
    }
    petCfgSleepSync(PET_CFG_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet config lock");
}

function petCfgAcquireLockAsync(fsMod, lockPath, marker) {
  let i = 0;
  function tryOnce() {
    try {
      const fd = fsMod.openSync(lockPath, "wx");
      try { fsMod.writeFileSync(fd, marker); } finally { fsMod.closeSync(fd); }
      return Promise.resolve(lockPath);
    } catch (e) {
      if (!e || e.code !== "EEXIST") return Promise.reject(petErr("io_error", (e && e.message) || "lock"));
      let stale = false;
      let age = NaN;
      try { age = Date.now() - fsMod.statSync(lockPath).mtimeMs; } catch (e3) { }
      if (Number.isFinite(age)) {
        let owner = null, parsed = false;
        try { owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8")); parsed = !!(owner && typeof owner === "object"); } catch (e3) { }
        if (!parsed) stale = age > PET_CFG_LOCK_STALE_MS;
        else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_CFG_LOCK_STALE_MS;
        }
      }
      if (stale) {
        const tmp = petCfgMakeTmp(lockPath, Date.now());
        try {
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return Promise.resolve(lockPath);
        } catch (e4) {
          try { fsMod.unlinkSync(tmp); } catch (e5) { }
        }
      }
    }
    if (++i >= PET_CFG_LOCK_TRIES) return Promise.reject(petErr("busy", "pet config lock"));
    return petCfgSleepAsync(PET_CFG_LOCK_TICK_MS).then(tryOnce);
  }
  return tryOnce();
}

function petCfgReleaseLock(fsMod, lockPath, marker) {
  try {
    if (fsMod.readFileSync(lockPath, "utf8") === marker) fsMod.unlinkSync(lockPath);
  } catch (e) { }
}

/* 建库根（仅 mkdir 0700 / 非 win32 chmod；win32 的目录根 ACL 由 04-store 统一设一次，
 * 服务层 createPetLibraryDefault 总是同时装配 store+config，不重复起 PowerShell）。 */
function petCfgEnsureRoot(fsMod, root) {
  fsMod.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fsMod.lstatSync(root);
  if (!stat.isDirectory()) throw petErr("io_error", "library root is not a directory");
  if (process.platform !== "win32" && (stat.mode & 0o777) !== 0o700) fsMod.chmodSync(root, 0o700);
}

/* 库根定位：与 04-store.petStoreDefaultRoot 同款（env ZUSAGE_PETS_DIR 覆盖 + ~ 展开；
 * ZCODE_DESKTOP_HOME_DIR 定 home）。本分片自足复制，独立加载（无 04-store）也能定位。 */
function petCfgDefaultRoot(env) {
  const e = env || process.env;
  const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
    ? e.ZCODE_DESKTOP_HOME_DIR : petCfgOs.homedir();
  const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
  if (override) {
    if (override === "~" || override.indexOf("~/") === 0) return petCfgPath.join(home, override.slice(2));
    return petCfgPath.resolve(override);
  }
  return petCfgPath.join(home, ".zcode", "zusage-pets");
}

/* 配置门面（合同 §6 冻结签名）。root 缺省同库根；fs/now 可注入。 */
function createPetConfig(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const now = o.now || Date.now;

  /* 只读解析（不拿锁、不落盘）：缺文件返回 null；损坏/未来 schema = fail-closed 状态。
   * set() 在锁内用它重读——不能调 get()，get() 的首次落盘也要拿同一把锁（同一进程内不可重入）。 */
  function readState() {
    const file = petCfgPath.join(root, "config.json");
    let text;
    try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
      if (e && e.code !== "ENOENT") throw petErr("io_error", (e && e.message) || "read config");
      return null;
    }
    let st;
    try { st = JSON.parse(text); } catch (e) { return { state: "corrupt", revision: -1, config: null }; }
    if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt", revision: -1, config: null };
    if (st.schemaVersion !== 1) return { state: "unsupported-schema", revision: -1, config: null };
    if (!petConfigCheckStored(st)) return { state: "corrupt", revision: -1, config: null };
    return { state: "ok", revision: st.revision, config: st };
  }

  /* 读：缺文件 = 默认值并落盘（首次读取即写入，幂等）。
   * 首次落盘在 config.json.lock 内做并二次检查：此前无锁地 tmp+rename，会把并发 set() 刚写出的
   * revision:1 整份盖回默认值（第一轮审查 J-R1-MAIN-15）。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const st = readState();
    if (st !== null) return st;
    const file = petCfgPath.join(root, "config.json");
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_CFG_NS });
    const lockPath = petCfgAcquireLock(fsMod, file + ".lock", marker);
    try {
      const fresh = readState();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const cfg = petConfigDefaults();
      const tmp = file + ".tmp." + process.pid + "." + now();
      fsMod.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
      petCfgReplaceFile(fsMod, tmp, file);
      return { state: "ok", revision: 0, config: cfg };
    } finally { petCfgReleaseLock(fsMod, lockPath, marker); }
  }

  /* CAS 写：锁内重读 → revision 比对 → 合并 patch → revision+1 原子写。
   * 参数校验失败也返回 rejected promise（契约：set 恒返回 Promise）。 */
  function set(expectedRevision, patch) {
    let valid;
    try {
      valid = petConfigValidatePatch(patch);   // 先验参，不碰磁盘
    } catch (e) { return Promise.reject(e); }
    const marker = petCfgMakeMarker(PET_CFG_NS, now());
    const lockFile = petCfgPath.join(root, "config.json.lock");
    let acquired = false;
    return petCfgAcquireLockAsync(fsMod, lockFile, marker).then(function () {
      acquired = true;
      let cur = readState();
      if (cur === null) cur = { state: "ok", revision: 0, config: petConfigDefaults() };
      if (cur.state === "corrupt") throw petErr("corrupt", "config.json");
      if (cur.state === "unsupported-schema") throw petErr("unsupported_schema", "config.json");
      const base = cur.config || petConfigDefaults();
      if (base.revision !== expectedRevision) throw petErr("conflict", "revision");
      const merged = Object.assign({}, base, valid);
      merged.schemaVersion = 1;
      merged.revision = base.revision + 1;
      const file = petCfgPath.join(root, "config.json");
      const tmp = petCfgMakeTmp(file, now());
      fsMod.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", "utf8");
      return petCfgReplaceFileAsync(fsMod, tmp, file).then(function () {
        return { ok: true, revision: merged.revision, config: merged };
      });
    }).finally(function () {
      if (acquired) petCfgReleaseLock(fsMod, lockFile, marker);
    });
  }

  return { get: get, set: set };
}
