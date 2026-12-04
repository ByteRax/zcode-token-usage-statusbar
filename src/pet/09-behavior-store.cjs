/* ---------------------------------------------------------------------------
 * 09-behavior-store.cjs（G）——行为配置 sidecar 存储（specs/smart-pet-config.md §3，
 * 冻结接口 §4）：文件 <库根>/behavior-config.json（与 05-config 的 config.json 同根不同文件、
 * 不同锁 behavior-config.json.lock、不同事务域）。锁/原子替换/库根复用 05-config 既有同作用域
 * helper（petCfgAcquireLock/petCfgReleaseLock/petCfgReplaceFile/petCfgEnsureRoot/petCfgDefaultRoot）；
 * JSON 解析复用 00-parse 的 parsePetJson（重复键/原型键/NaN·Infinity 文法级拒绝）。
 * 纪律：缺文件 = 默认值锁内首建（幂等）；损坏/未知 schemaVersion = 显式报错 + 安全备份
 * .corrupt-<时间戳>（同内容只备一次），绝不按默认值覆盖；读侧 0600 自愈；写入恒 0600。
 * set 恒返回 Promise（resolve {ok,…}，不 reject）。dispose 无定时器/监听器，幂等占位。
 * ------------------------------------------------------------------------- */

const PET_BHV_FILE = "behavior-config.json";
const PET_BHV_NS = "pet-behavior";
const PET_BHV_FILE_MAX_BYTES = 262144;

function petBhvStoreCreate(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const filePath = petCfgPath.join(root, PET_BHV_FILE);
  let lastBackupKey = null;   // 同内容的损坏态只备份一次（重复 get 不刷备份文件）
  /* 读缓存（集成裁决）：键 = (mtimeMs, size, ino)。sidecar 只经 set() 的原子替换或外部编辑改变，键不变即内容
   * 不变。通知服务在每次 DB 写入事件都读一次 notification 开关（specs/smart-pet-quota-notify.md 的 onDbEvent），
   * 有此缓存时「通知关闭」= 每事件一次 statSync，不再整读 + 严格校验。缺文件/读失败/损坏不缓存；
   * 注入的假 fs 缺这些数值字段时不缓存（键为空）。 */
  let cacheKey = "", cacheVal = null;
  function statKeyOf(st) {
    const a = st.mtimeMs, b = st.size, c = st.ino;
    if (typeof a !== "number" || !Number.isFinite(a) || typeof b !== "number" || typeof c !== "number") return "";
    return a + ":" + b + ":" + c;
  }

  function fail(code, detail) { throw petErr(code, detail); }

  function storeErr(e) {
    return { ok: false, error: e && typeof e.code === "string" ? e.code : "io_error" };
  }

  /* 损坏内容取证备份：behavior-config.json.corrupt-<时间戳>-<pid>，内容 = 原字节；
   * 备份失败只记日志——绝不因备份失败改报其它错或改写原文件。 */
  function backupCorrupt(text) {
    if (text === lastBackupKey) return;
    lastBackupKey = text;
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
      fsMod.writeFileSync(filePath + ".corrupt-" + stamp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) { log("pet behavior sidecar backup failed:", e && e.message); }
  }

  /* 内部读（不建根、不拿锁）：缺文件 = null；空/半写/截断/重复键/坏形状 = corrupt；
   * schemaVersion 在场但 !== 1 = unsupported_schema（接口 §4：显式报错 + 备份，不降级写）。 */
  function readDoc() {
    let st;
    try { st = fsMod.statSync(filePath); } catch (e) {
      if (e && e.code === "ENOENT") return null;
      fail("io_error", (e && e.message) || "stat behavior sidecar");
    }
    if (!st.isFile()) fail("corrupt", "not a regular file");
    if (st.size > PET_BHV_FILE_MAX_BYTES) fail("corrupt", "sidecar too large");   // 超界不读入内存；原字节本就不动
    const key = statKeyOf(st);
    if (key && key === cacheKey && cacheVal) return cacheVal;
    let text;
    try { text = fsMod.readFileSync(filePath, "utf8"); } catch (e) { fail("io_error", (e && e.message) || "read behavior sidecar"); }
    if (text.length > PET_BHV_FILE_MAX_BYTES) fail("corrupt", "sidecar too large");
    if (process.platform !== "win32" && (st.mode & 0o077)) {
      try { fsMod.chmodSync(filePath, 0o600); } catch (e2) { /* 权限自愈失败不阻塞读 */ }
    }
    let doc;
    try { doc = parsePetJson(text); } catch (e) { backupCorrupt(text); fail("corrupt", "parse"); }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) { backupCorrupt(text); fail("corrupt", "not an object"); }
    if (!Object.prototype.hasOwnProperty.call(doc, "schemaVersion")) { backupCorrupt(text); fail("corrupt", "no schemaVersion"); }
    if (doc.schemaVersion !== 1) { backupCorrupt(text); fail("unsupported_schema", String(doc.schemaVersion)); }
    if (!petBhvValidateDoc(doc)) { backupCorrupt(text); fail("corrupt", "strict validation"); }
    const out = { revision: doc.revision, doc: doc };
    if (key) { cacheKey = key; cacheVal = out; }
    return out;
  }

  /* 同目录 tmp（0600）+ rename 原子替换；读者只见完整新旧之一，断电不留半写目标。 */
  function writeDoc(doc) {
    const body = JSON.stringify(doc, null, 2) + "\n";
    const tmp = filePath + ".tmp." + process.pid + "." + now();
    fsMod.writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    petCfgReplaceFile(fsMod, tmp, filePath);
  }

  /* 读：缺文件 = 默认值锁内首建（与 05-config 同款防并发覆盖：无锁 tmp+rename 会把并发
   * set() 刚写出的 revision:1 盖回默认值）。损坏/未知 schema 抛 petErr，由服务层映射回执。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const cur = readDoc();
    if (cur !== null) return cur;
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_BHV_NS });
    const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
    try {
      const fresh = readDoc();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const cfg = petBhvDefaults();
      writeDoc(cfg);
      return { revision: 0, doc: cfg };
    } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
  }

  /* CAS 写：验参（不碰磁盘）→ 锁内重读 → revision 比对（conflict 附当前权威）→ 应用 →
   * 跨字段与整文档严格校验 → revision+1 原子写（0600）。schemaVersion!==1 / 损坏：报错不写。 */
  function set(expectedRevision, patch) {
    return new Promise(function (resolve) {
      try {
        if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 0) fail("invalid", "expectedRevision");
        const norm = petBhvNormalizePatch(patch);
        if (!norm.ok) { resolve({ ok: false, error: "invalid", invalidKeys: norm.invalidKeys }); return; }
        petCfgEnsureRoot(fsMod, root);
        const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_BHV_NS });
        const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
        try {
          let cur;
          try { cur = readDoc(); } catch (e) { resolve(storeErr(e)); return; }
          const base = cur !== null ? cur.doc : petBhvDefaults();
          const baseRev = cur !== null ? cur.revision : 0;
          if (baseRev !== expectedRevision) { resolve({ ok: false, error: "conflict", revision: baseRev, doc: base }); return; }
          const merged = petBhvApplyPatch(base, patch);
          merged.schemaVersion = 1;
          merged.revision = baseRev + 1;
          if (!(merged.sleep && typeof merged.sleep === "object" && merged.sleep.dreamMax > merged.sleep.dreamMin)) {
            resolve({ ok: false, error: "invalid", invalidKeys: ["sleep.dreamMax"] }); return;
          }
          if (!petBhvValidateDoc(merged)) { resolve({ ok: false, error: "invalid", invalidKeys: ["doc"] }); return; }
          writeDoc(merged);
          cacheKey = ""; cacheVal = null;   // 刚写过：下次 get 按 新 mtime 重读（不猜新键）
          resolve({ ok: true, revision: merged.revision, doc: merged });
        } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
      } catch (e) { resolve(storeErr(e)); }
    });
  }

  /* 本存储无定时器/无监听器/无句柄：dispose 幂等占位（disposed 语义归服务层）。 */
  function dispose() { }

  /* 只读窥视（集成裁决）：不建根、不建文件、不拿锁——缺文件返回默认值（revision 0）。通知/环境/聊天服务
   * 在每次 DB 写入事件读一次开关（specs/smart-pet-quota-notify.md），不能让「用户从未打开过宠物设置」的
   * 机器凭空长出一个 sidecar；损坏/未知 schema 与 get 同样抛错，由调用方按能力不可用处理。 */
  function peek() {
    const cur = readDoc();
    return cur !== null ? cur : { revision: 0, doc: petBhvDefaults() };
  }

  return { get: get, peek: peek, set: set, dispose: dispose };
}
