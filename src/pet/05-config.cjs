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
 * - enabledCustomIds：数组 ≤8、元素全是合法键（isPetKey）、不重复；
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
    if (!PET_CFG_PATCH_KEYS[k]) throw petErr("invalid", k);   // 含 schemaVersion/revision 一并拒绝
    const v = patch[k];
    if (k === "enabledCustomIds") {
      if (!Array.isArray(v) || v.length > 8) throw petErr("invalid", k);
      const seen = {};
      for (let j = 0; j < v.length; j++) {
        const id = v[j];
        if (typeof id !== "string" || !isPetKey(id)) throw petErr("invalid", k);
        if (seen[id]) throw petErr("invalid", k + ":duplicate");
        seen[id] = true;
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
  if (!Array.isArray(st.enabledCustomIds) || st.enabledCustomIds.length > 8) return false;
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

/* 同目录 tmp + rename 原子替换；Windows EPERM/EBUSY 有界重试（照 runtime_lock 语义）。 */
function petCfgReplaceFile(fsMod, from, to) {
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
      let stale = false;
      try {
        const owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8"));
        const age = Date.now() - fsMod.statSync(lockPath).mtimeMs;
        let alive = true;
        if (typeof process.kill === "function" && owner && Number.isFinite(owner.pid)) {
          try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = e2 && e2.code === "EPERM"; }
        }
        stale = !alive || age > PET_CFG_LOCK_STALE_MS;
      } catch (e3) { }
      if (stale) {
        try {
          const tmp = lockPath + ".tmp." + process.pid;
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) { }
      }
    }
    petCfgSleepSync(PET_CFG_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet config lock");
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

  /* 读：缺文件 = 默认值并落盘（首次读取即写入，幂等）；损坏/未来 schema = fail-closed。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const file = petCfgPath.join(root, "config.json");
    let text;
    try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
      if (e && e.code !== "ENOENT") throw petErr("io_error", (e && e.message) || "read config");
      const cfg = petConfigDefaults();
      const tmp = file + ".tmp." + process.pid + "." + now();
      fsMod.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
      try { petCfgReplaceFile(fsMod, tmp, file); } catch (e2) { /* 并发首读竞态：另一方已写入，读回来 */ }
      return { state: "ok", revision: 0, config: cfg };
    }
    let st;
    try { st = JSON.parse(text); } catch (e) { return { state: "corrupt", revision: -1, config: null }; }
    if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt", revision: -1, config: null };
    if (st.schemaVersion !== 1) return { state: "unsupported-schema", revision: -1, config: null };
    if (!petConfigCheckStored(st)) return { state: "corrupt", revision: -1, config: null };
    return { state: "ok", revision: st.revision, config: st };
  }

  /* CAS 写：锁内重读 → revision 比对 → 合并 patch → revision+1 原子写。
   * 参数校验失败也返回 rejected promise（契约：set 恒返回 Promise）。 */
  function set(expectedRevision, patch) {
    let valid;
    try {
      valid = petConfigValidatePatch(patch);   // 先验参，不碰磁盘
    } catch (e) { return Promise.reject(e); }
    return new Promise(function (resolve, reject) {
      const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_CFG_NS });
      let lockPath;
      try {
        lockPath = petCfgAcquireLock(fsMod, petCfgPath.join(root, "config.json.lock"), marker);
      } catch (e) { reject(e); return; }
      try {
        const cur = get();
        if (cur.state === "corrupt") throw petErr("corrupt", "config.json");
        if (cur.state === "unsupported-schema") throw petErr("unsupported_schema", "config.json");
        const base = cur.config || petConfigDefaults();
        if (base.revision !== expectedRevision) throw petErr("conflict", "revision");
        const merged = Object.assign({}, base, valid);
        merged.schemaVersion = 1;
        merged.revision = base.revision + 1;
        const file = petCfgPath.join(root, "config.json");
        const tmp = file + ".tmp." + process.pid + "." + now();
        fsMod.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", "utf8");
        petCfgReplaceFile(fsMod, tmp, file);
        resolve({ ok: true, revision: merged.revision, config: merged });
      } catch (e) {
        reject(e);
      } finally {
        petCfgReleaseLock(fsMod, petCfgPath.join(root, "config.json.lock"), marker);
      }
    });
  }

  return { get: get, set: set };
}
