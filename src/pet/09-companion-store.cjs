/* ---------------------------------------------------------------------------
 * 09-companion-store.cjs（PC4 V2 · Beta 重构 P1/A02'）——companion-config-v2.json 存储分片。
 * 契约：CONTRACT_LOCK §2（V2 唯一权威、不双读双写）+ FILE_MAP §A（本分片职责表）+ A02' brief
 * 冻结接口：pc4CreateStore({now, fs, log, root}) → {get, peek, set(expectedRevision, patch),
 * rendererView}。复用既有同作用域 helper（本分片自身仅 require crypto，命名 pc4Crypto 防撞）：
 *   05-config：petCfgFs/petCfgPath/petCfgAcquireLock/petCfgReleaseLock/petCfgReplaceFile/
 *              petCfgEnsureRoot/petCfgDefaultRoot（O_EXCL 锁、同目录 tmp+rename 原子替换、0600）
 *   00-parse：parsePetJson（重复键/原型键/NaN·Infinity 文法级拒绝）、petErr
 *   08-companion-config：pc4Defaults/pc4ValidateDoc/pc4NormalizePatch/pc4ApplyPatch/
 *              pc4SanitizeForRenderer/pc4CheckValue/pc4DangerKey/pc4PetKeyValid/pc4IsPlainObject/
 *              PC4_SCHEMA_VERSION/PC4_DOC_SECTIONS/PC4_PETS_FIELDS
 * 纪律（与 V1 09-behavior-store 同款）：缺文件 = 锁内首建 pc4Defaults()（幂等）；损坏或
 * schemaVersion≠2 = 显式报错 + 安全备份 .corrupt-<ts>-<pid>（同内容只备一次），绝不按默认覆盖；
 * 读侧 0600 自愈、写侧恒 0600；set 恒 resolve 不 reject（CAS revision_conflict 附权威 doc）。
 * 一次性 V1 迁移（marker .pc4-migrated.json 幂等：中断重启不重复迁移、不重复备份；V1 缺席
 * 不建 marker 不迁移）：仅当 V1 behavior-config.json 存在且文法合法时读一次，逐字段防御式
 * 映射（映射表见 pc4MigrateDocFromV1 注释；天气城市/授权/通知/AI 自动参数/运行态一律不迁）；
 * 产物须过 pc4ValidateDoc，不过则放弃迁移（走默认首建）并在 marker 记 reason；迁移成功写
 * marker（源 sha256 前 16 位）→ 备份 V1 原文件一次（.pre-pc4-migration-<ts>）——marker 先于
 * 备份，崩溃窗口至多丢备份不产生双备份（V1 原文件从不改写，备份只是双保险）。
 * 顶层只声明+工厂，零副作用、零定时器、零加载期文件 I/O（首建/迁移都发生在首次 get/set）。
 * ------------------------------------------------------------------------- */

const pc4Crypto = require("crypto");

const PC4_STORE_FILE = "companion-config-v2.json";
const PC4_V1_FILE = "behavior-config.json";
const PC4_MARKER_FILE = ".pc4-migrated.json";
const PC4_STORE_NS = "pet-companion";
/* 体量上界按最坏合法文档估算：pets ≤512 × personaText ≤2000 字符（全星形区字符 JSON 转义最坏
 * 每字符 12 字节）≈ 12MB，取 16MiB 留余量；超界不读入内存（V1 sidecar 256KiB 同纪律按 V2 放大）。 */
const PC4_STORE_MAX_BYTES = 16 * 1024 * 1024;

/* marker 迁移记账用的源指纹：sha256 前 16 位（足够识别「同一份 V1」防重复迁移）。 */
function pc4Sha16(text) {
  return pc4Crypto.createHash("sha256").update(Buffer.from(String(text), "utf8")).digest("hex").slice(0, 16);
}

function pc4CreateStore(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const filePath = petCfgPath.join(root, PC4_STORE_FILE);
  const v1Path = petCfgPath.join(root, PC4_V1_FILE);
  const markerPath = petCfgPath.join(root, PC4_MARKER_FILE);
  let lastBackupKey = null;   // 同内容的损坏态只备份一次（重复 get 不刷备份文件）
  let v1BackupDone = false;   // 进程内 V1 迁移备份只做一次（跨进程幂等由 marker 守护）
  let readCache = null;       // { key, revision, docJson } 按 (mtimeMs, size, ino) 缓存，写后失效

  function fail(code, detail) { throw petErr(code, detail); }
  function storeErr(e) {
    return { ok: false, error: e && typeof e.code === "string" ? e.code : "io_error" };
  }

  /* 损坏内容取证备份：companion-config-v2.json.corrupt-<时间戳>-<pid>，内容 = 原字节；
   * 备份失败只记日志——绝不因备份失败改报其它错或改写原文件。 */
  function backupCorrupt(text) {
    if (text === lastBackupKey) return;
    lastBackupKey = text;
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
      fsMod.writeFileSync(filePath + ".corrupt-" + stamp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) { log("pet companion sidecar backup failed:", e && e.message); }
  }

  /* 同目录 tmp（0600）+ rename 原子替换；读者只见完整新旧之一，断电不留半写目标。
   * 同步/异步两版共用下面这一段（置空缓存 → 写 tmp），免得两处各写一遍、日后改一漏一。 */
  function writeTmp(file, text) {
    if (file === filePath) readCache = null;
    const tmp = petCfgMakeTmp(file, now());
    try {
      fsMod.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) {
      try { fsMod.unlinkSync(tmp); } catch (e2) { }   // 写一半失败（如 ENOSPC）不留残缺 tmp
      throw e;
    }
    return tmp;
  }

  function writeAtomic(file, text) {
    petCfgReplaceFile(fsMod, writeTmp(file, text), file);
    if (file === filePath) readCache = null;
  }

  function writeAtomicAsync(file, text) {
    return petCfgReplaceFileAsync(fsMod, writeTmp(file, text), file).then(function () {
      if (file === filePath) readCache = null;
    });
  }

  /* 内部读（不建根、不拿锁）：缺文件 = null；空/半写/截断/重复键/危险键/坏形状 = corrupt；
   * schemaVersion 在场但 !== 2 = unsupported_schema——都先取证备份再抛（fail-closed，绝不
   * 按默认覆盖未知数据，matrix T009/T010）。 */
  function readDoc() {
    let st;
    try { st = fsMod.statSync(filePath); } catch (e) {
      if (e && e.code === "ENOENT") return null;
      fail("io_error", (e && e.message) || "stat companion sidecar");
    }
    if (!st.isFile()) fail("corrupt", "not a regular file");
    if (st.size > PC4_STORE_MAX_BYTES) fail("corrupt", "sidecar too large");
    const modeBad = process.platform !== "win32" && typeof st.mode === "number" && (st.mode & 0o077);
    const cKey = (st.ino || 0) + ":" + st.size + ":" + (st.mtimeMs || 0) + ":" + (st.ctimeMs || 0) + ":" + ((st.mode || 0) & 0o777);
    if (!modeBad && readCache && readCache.key === cKey) {
      return { revision: readCache.revision, doc: JSON.parse(readCache.docJson) };
    }
    let text;
    try { text = fsMod.readFileSync(filePath, "utf8"); } catch (e) { fail("io_error", (e && e.message) || "read companion sidecar"); }
    if (process.platform !== "win32" && typeof st.mode === "number" && (st.mode & 0o077)) {
      try { fsMod.chmodSync(filePath, 0o600); } catch (e2) { /* 权限自愈失败不阻塞读 */ }
    }
    let doc;
    try { doc = parsePetJson(text); } catch (e) { backupCorrupt(text); fail("corrupt", "parse"); }
    if (!pc4IsPlainObject(doc)) { backupCorrupt(text); fail("corrupt", "not an object"); }
    if (!Object.prototype.hasOwnProperty.call(doc, "schemaVersion")) { backupCorrupt(text); fail("corrupt", "no schemaVersion"); }
    if (doc.schemaVersion !== PC4_SCHEMA_VERSION) { backupCorrupt(text); fail("unsupported_schema", String(doc.schemaVersion)); }
    if (!pc4ValidateDoc(doc).ok) { backupCorrupt(text); fail("corrupt", "strict validation"); }
    /* v764 天气总开关：存量 5 键文档读取即按默认补 enabled=false（默认关，12-11 用户明令；
     * 纯内存归一、不回写盘）——下游（pc4-get 视图/CAS/面板回填）恒见 6 键形态；
     * 5 键宽容只存在于本层校验一处。 */
    if (pc4IsPlainObject(doc.environment) && pc4IsPlainObject(doc.environment.weather) &&
        !Object.prototype.hasOwnProperty.call(doc.environment.weather, "enabled")) {
      doc.environment.weather.enabled = false;
    }
    readCache = { key: cKey, revision: doc.revision, docJson: JSON.stringify(doc) };
    return { revision: doc.revision, doc: doc };
  }

  /* ---------- 一次性 V1 迁移 ---------- */

  function markerRead() {
    try {
      const j = parsePetJson(fsMod.readFileSync(markerPath, "utf8"));
      return pc4IsPlainObject(j) ? j : null;
    } catch (e) { return null; }
  }

  function markerWrite(obj) {
    writeAtomic(markerPath, JSON.stringify(obj, null, 2) + "\n");
  }

  function backupV1Once(text) {
    if (v1BackupDone) return;
    v1BackupDone = true;
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
      fsMod.writeFileSync(v1Path + ".pre-pc4-migration-" + stamp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) { log("pet companion v1 backup failed:", e && e.message); }
  }

  /* V1 → V2 逐字段防御式映射（brief 冻结表；每字段独立过 V2 值规格，非法值静默弃用保持默认）：
   *   whisper.customMin → companion.customMin
   *   whisper.mode === "off" → companion.idleMode = "off"（其余值一律不迁，保持默认 normal）
   *   physics.preset → interaction.physicsPreset；physics.slingshot/collide → 同名
   *   pets.<key>.persona → pets.<key>.personaText；pets.<key>.sleepSetId → sleepPose
   *     （crouch/prone 同名迁，default/未知 → "inherit"）
   *   chat.mode/providerId/modelId/historyRounds/outputLimit 同名迁移（dailyLimit V1 无来源，
   *     保持默认）；balance.enabled/sourceMode/fixedSourceKey/lowThreshold/cooldownMin 同名迁移
   *   天气城市/授权、任务文本、通知、AI 自动参数（autoAI/dailyMax/aiDream）、work.*、sleep.*、
   *     运行态一律不迁移（重置冻结默认）。
   * pets 身份键须过 V2 冻结正则（V1 native:gg 这类旧键被剥除）；整表超 512 防御性放弃。 */
  function pc4MigrateDocFromV1(v1) {
    const doc = pc4Defaults();
    const whisper = pc4IsPlainObject(v1.whisper) ? v1.whisper : null;
    if (whisper) {
      if (pc4CheckValue(PC4_DOC_SECTIONS.companion.customMin, whisper.customMin)) doc.companion.customMin = whisper.customMin;
      if (whisper.mode === "off") doc.companion.idleMode = "off";
    }
    const phys = pc4IsPlainObject(v1.physics) ? v1.physics : null;
    if (phys) {
      if (pc4CheckValue(PC4_DOC_SECTIONS.interaction.physicsPreset, phys.preset)) doc.interaction.physicsPreset = phys.preset;
      if (typeof phys.slingshot === "boolean") doc.interaction.slingshot = phys.slingshot;
      if (typeof phys.collide === "boolean") doc.interaction.collide = phys.collide;
    }
    if (pc4IsPlainObject(v1.pets)) {
      const keys = Object.keys(v1.pets);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (pc4DangerKey(k) || !pc4PetKeyValid(k)) continue;
        const e = v1.pets[k];
        if (!pc4IsPlainObject(e)) continue;
        const entry = { personaPreset: "default", personaText: "", sleepPose: "inherit" };
        if (pc4CheckValue(PC4_PETS_FIELDS.personaText, e.persona)) entry.personaText = e.persona;
        if (e.sleepSetId === "crouch" || e.sleepSetId === "prone") entry.sleepPose = e.sleepSetId;
        doc.pets[k] = entry;
      }
      if (Object.keys(doc.pets).length > 512) doc.pets = {};
    }
    const ch = pc4IsPlainObject(v1.chat) ? v1.chat : null;
    if (ch) {
      if (pc4CheckValue(PC4_DOC_SECTIONS.chat.mode, ch.mode)) doc.chat.mode = ch.mode;
      if (ch.providerId === null || pc4CheckValue(PC4_DOC_SECTIONS.chat.providerId, ch.providerId)) doc.chat.providerId = ch.providerId;
      if (ch.modelId === null || pc4CheckValue(PC4_DOC_SECTIONS.chat.modelId, ch.modelId)) doc.chat.modelId = ch.modelId;
      if (pc4CheckValue(PC4_DOC_SECTIONS.chat.historyRounds, ch.historyRounds)) doc.chat.historyRounds = ch.historyRounds;
      if (pc4CheckValue(PC4_DOC_SECTIONS.chat.outputLimit, ch.outputLimit)) doc.chat.outputLimit = ch.outputLimit;
    }
    const bal = pc4IsPlainObject(v1.balance) ? v1.balance : null;
    if (bal) {
      if (typeof bal.enabled === "boolean") doc.balance.enabled = bal.enabled;
      if (pc4CheckValue(PC4_DOC_SECTIONS.balance.sourceMode, bal.sourceMode)) doc.balance.sourceMode = bal.sourceMode;
      if (bal.fixedSourceKey === null || pc4CheckValue(PC4_DOC_SECTIONS.balance.fixedSourceKey, bal.fixedSourceKey)) doc.balance.fixedSourceKey = bal.fixedSourceKey;
      if (pc4CheckValue(PC4_DOC_SECTIONS.balance.lowThreshold, bal.lowThreshold)) doc.balance.lowThreshold = bal.lowThreshold;
      if (pc4CheckValue(PC4_DOC_SECTIONS.balance.cooldownMin, bal.cooldownMin)) doc.balance.cooldownMin = bal.cooldownMin;
    }
    return doc;
  }

  /* 首建路径内调用（锁内）：返回迁移产物 doc（已落盘，revision 0）或 null（走默认首建）。
   * marker 在场 = 迁移已定账：既不迁移也不备份（幂等）。V1 缺席/暂不可读：不建 marker
   * 不迁移（可读后下次首建再迁）。 */
  function migrateIfNeededLocked() {
    if (markerRead()) return null;
    try {
      const v1St = fsMod.statSync(v1Path);
      if (!v1St.isFile()) return null;
      if (v1St.size > PC4_STORE_MAX_BYTES) {
        markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_too_large", ts: now() });
        return null;
      }
    } catch (e) { return null; }
    let text;
    try { text = fsMod.readFileSync(v1Path, "utf8"); } catch (e) { return null; }
    if (text.length > PC4_STORE_MAX_BYTES) {
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_too_large", ts: now() });
      return null;
    }
    let v1;
    try { v1 = parsePetJson(text); } catch (e) {
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_invalid", sourceSha256: pc4Sha16(text), ts: now() });
      return null;
    }
    if (!pc4IsPlainObject(v1)) {
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_invalid", sourceSha256: pc4Sha16(text), ts: now() });
      return null;
    }
    const mapped = pc4MigrateDocFromV1(v1);
    const chk = pc4ValidateDoc(mapped);
    const sha = pc4Sha16(text);
    if (!chk.ok) {
      /* 产物不过严格校验 = 放弃迁移走默认首建；marker 记 reason（T005/T006：幂等不重试）。 */
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "migration_invalid", path: chk.path, sourceSha256: sha, ts: now() });
      backupV1Once(text);
      return null;
    }
    writeAtomic(filePath, JSON.stringify(mapped, null, 2) + "\n");
    markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: true, sourceSha256: sha, ts: now() });
    backupV1Once(text);
    return mapped;
  }

  /* 读：缺文件 = 锁内首建（先试一次性 V1 迁移，再退默认；与 05-config 同款防并发覆盖：
   * 无锁 tmp+rename 会把并发 set() 刚写出的 revision:1 盖回默认值）。损坏/未知 schema 抛
   * petErr，由服务层映射回执。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const cur = readDoc();
    if (cur !== null) return cur;
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PC4_STORE_NS });
    const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
    try {
      const fresh = readDoc();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const migrated = migrateIfNeededLocked();
      if (migrated) return { revision: 0, doc: migrated };
      const cfg = pc4Defaults();
      writeAtomic(filePath, JSON.stringify(cfg, null, 2) + "\n");
      return { revision: 0, doc: cfg };
    } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
  }

  /* CAS 写：验参（不碰磁盘）→ 归一 → 锁内重读（缺文件先迁移）→ revision 比对（conflict 附
   * 权威 doc）→ 应用 → 整文档严格校验 → revision+1 原子写（0600）。schemaVersion/revision 不在
   * patch 白名单（08 分片），恒由本层钉 2 / baseRev+1。set 恒 resolve，绝不 reject。 */
  function set(expectedRevision, patch) {
    if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
      return Promise.resolve({ ok: false, error: "invalid", path: "expectedRevision" });
    }
    let norm;
    try { norm = pc4NormalizePatch(patch); } catch (eN) { return Promise.resolve({ ok: false, error: "invalid", path: "patch" }); }   // 带抛错 getter 的补丁按 invalid 回，不得让 set 同步抛
    if (!norm.ok) {
      return Promise.resolve({ ok: false, error: "invalid", path: norm.path, invalidKeys: norm.invalidKeys, reason: norm.reason });
    }
    try { petCfgEnsureRoot(fsMod, root); } catch (e0) { return Promise.resolve(storeErr(e0)); }
    const marker = petCfgMakeMarker(PC4_STORE_NS, now());
    const lockFile = filePath + ".lock";
    let acquired = false;
    return petCfgAcquireLockAsync(fsMod, lockFile, marker).then(function () {
      acquired = true;
      let cur;
      cur = readDoc();
      let base, baseRev;
      if (cur !== null) {
        base = cur.doc;
        baseRev = cur.revision;
      } else {
        const migrated = migrateIfNeededLocked();
        base = migrated || pc4Defaults();
        baseRev = 0;
      }
      if (baseRev !== expectedRevision) {
        return { ok: false, error: "revision_conflict", revision: baseRev, doc: base };
      }
      const merged = pc4ApplyPatch(base, norm.patch);
      merged.schemaVersion = PC4_SCHEMA_VERSION;
      merged.revision = baseRev + 1;
      const chk = pc4ValidateDoc(merged);
      if (!chk.ok) return { ok: false, error: "invalid", path: chk.path };
      return writeAtomicAsync(filePath, JSON.stringify(merged, null, 2) + "\n").then(function () {
        return { ok: true, revision: merged.revision, doc: merged };
      });
    }).finally(function () {
      if (acquired) petCfgReleaseLock(fsMod, lockFile, marker);
    }).catch(function (e) {
      return storeErr(e);
    });
  }

  /* 只读窥视（不建根、不建文件、不拿锁、不迁移）：缺文件回冻结默认（revision 0）；损坏/未知
   * schema 与 get 同样抛错（fail-closed），由调用方按能力不可用处理。 */
  function peek() {
    const cur = readDoc();
    return cur !== null ? cur : { revision: 0, doc: pc4Defaults() };
  }

  /* 特权写（主进程内部通道）：天气城市落盘。渲染端 patch 白名单不含 environment.weather.city
   * （坐标只存主进程，08 分片裁决）；城市由天气服务在 select/清空/冷恢复认领成功时经本通道
   * 写入——city 过 PC4_T_WEATHER_CITY 值规格（恰 6 键含坐标，来自 08 分片共享作用域），
   * null 即清空。与 set() 同款：锁内重读（缺文件先迁移）→ revision+1 → 整文档严格校验 →
   * 原子写（0600）；恒 resolve，绝不 reject。 */
  function setWeatherCity(city) {
    if (city !== null && !pc4CheckValue(PC4_T_WEATHER_CITY, city)) {
      return Promise.resolve({ ok: false, error: "invalid", path: "environment.weather.city" });
    }
    try { petCfgEnsureRoot(fsMod, root); } catch (e0) { return Promise.resolve(storeErr(e0)); }
    const marker = petCfgMakeMarker(PC4_STORE_NS, now());
    const lockFile = filePath + ".lock";
    let acquired = false;
    return petCfgAcquireLockAsync(fsMod, lockFile, marker).then(function () {
      acquired = true;
      const cur = readDoc();
      let base, baseRev;
      if (cur !== null) {
        base = cur.doc;
        baseRev = cur.revision;
      } else {
        const migrated = migrateIfNeededLocked();
        base = migrated || pc4Defaults();
        baseRev = 0;
      }
      if (!pc4IsPlainObject(base.environment) || !pc4IsPlainObject(base.environment.weather)) {
        return { ok: false, error: "invalid", path: "environment.weather" };
      }
      const merged = JSON.parse(JSON.stringify(base));
      merged.environment.weather.city = city === null ? null : JSON.parse(JSON.stringify(city));
      merged.schemaVersion = PC4_SCHEMA_VERSION;
      merged.revision = baseRev + 1;
      const chk = pc4ValidateDoc(merged);
      if (!chk.ok) return { ok: false, error: "invalid", path: chk.path };
      return writeAtomicAsync(filePath, JSON.stringify(merged, null, 2) + "\n").then(function () {
        return { ok: true, revision: merged.revision, doc: merged };
      });
    }).finally(function () {
      if (acquired) petCfgReleaseLock(fsMod, lockFile, marker);
    }).catch(function (e) {
      return storeErr(e);
    });
  }

  /* 渲染端视图：pc4SanitizeForRenderer(权威文档)——天气城市坐标（latitude/longitude）只存
   * 主进程，任何渲染端回执都经这里裁剪（CONTRACT_LOCK §2 实现裁决）。内部 get() 允许首建。 */
  function rendererView() {
    const cur = get();
    return pc4SanitizeForRenderer(cur.doc);
  }

  /* 本存储无定时器/无监听器/无句柄：dispose 幂等占位（bookkeeping 归协调器）。 */
  function dispose() { }

  return { get: get, peek: peek, set: set, setWeatherCity: setWeatherCity, rendererView: rendererView, dispose: dispose };
}
