"use strict";

/* The caller supplies a private application data directory and the shared V1
 * contract. No I/O occurs until get/apply is called. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const readline = require("readline");
const { TextDecoder } = require("util");
const { parseThemeJson } = require("./theme-json.cjs");

function createThemeStore({ root, contract, python = (process.platform === "win32" ? "python" : "python3"), clock = () => new Date() }) {
  if (typeof root !== "string" || !path.isAbsolute(root) || !contract) throw new TypeError("invalid store dependencies");
  const file = path.join(root, "theme-config.json");
  const statsFile = path.join(root, "theme-stats.json");
  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
    return value;
  }
  /* Fields removed from the schema (sound, pc4Interaction) must not brick an existing config:
   * drop exactly those keys and keep every other value byte-for-byte. Anything else stays invalid. */
  function migrateRemovedFields(doc) {
    if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.schemaVersion !== 1 ||
        !doc.packSettings || typeof doc.packSettings !== "object" || Array.isArray(doc.packSettings)) return null;
    const pack = doc.packSettings["builtin.snowtale"];
    if (!pack || typeof pack !== "object" || Array.isArray(pack)) return null;
    const removed = ["sound", "pc4Interaction"].filter(k => Object.prototype.hasOwnProperty.call(pack, k));
    if (!removed.length) return null;
    const next = JSON.parse(JSON.stringify(doc));
    removed.forEach(k => { delete next.packSettings["builtin.snowtale"][k]; });
    return contract.validate(next) ? next : null;
  }
  function migrateLegacyDoc(doc) {
    if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.schemaVersion !== 1 ||
        !doc.packSettings || typeof doc.packSettings !== "object" || Array.isArray(doc.packSettings)) return null;
    const topKeys = Object.keys(doc);
    if (topKeys.length !== 5 || !["schemaVersion", "revision", "activeThemeId", "runtime", "packSettings"].every(k => Object.prototype.hasOwnProperty.call(doc, k))) return null;
    const packKeys = Object.keys(doc.packSettings);
    if (packKeys.length !== 1 || packKeys[0] !== "builtin.snowtale") return null;
    const old = doc.packSettings["builtin.snowtale"];
    if (!old || typeof old !== "object" || Array.isArray(old)) return null;
    const legacyKeys = ["scope", "density", "flakeSize", "wind", "maxPileDepth", "accumulation", "ledgeSnow",
      "snowballs", "snowmen", "autoClear", "sweepIntervalMin", "plowStyle", "plowSpeed",
      "garland", "garlandPalette", "twinkle", "trees", "treePlacement", "sleigh", "santa",
      "sleighIntervalMin", "gifts", "meteors"];
    const oldKeys = Object.keys(old);
    if (oldKeys.length !== legacyKeys.length || !legacyKeys.every(k => Object.prototype.hasOwnProperty.call(old, k))) return null;
    if (typeof old.ledgeSnow !== "boolean" || typeof old.garland !== "boolean" ||
        !["classic", "warm", "frost"].includes(old.garlandPalette) ||
        typeof old.twinkle !== "number" || !Number.isFinite(old.twinkle) || old.twinkle < 0 || old.twinkle > 1) return null;
    const legacyDensity = { low: 40, medium: 170, high: 340 };
    const merged = Object.assign({}, contract.defaults().packSettings["builtin.snowtale"], old);
    if (typeof merged.density === "string") merged.density = legacyDensity[merged.density] || 340;
    merged.windowSnow = old.ledgeSnow;
    delete merged.ledgeSnow; delete merged.garland; delete merged.garlandPalette; delete merged.twinkle;
    const upgraded = { schemaVersion: 1, revision: doc.revision, activeThemeId: doc.activeThemeId,
      runtime: doc.runtime, packSettings: { "builtin.snowtale": merged } };
    return contract.validate(upgraded) ? upgraded : null;
  }
  function parseDocument(bytes) {
    if (bytes === null) return { ok: true, doc: contract.defaults() };
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (e) { return { ok: false, error: "invalid_config", corrupt: bytes }; }
    let doc;
    try { doc = parseThemeJson(text); } catch (e) { return { ok: false, error: "invalid_config", corrupt: bytes }; }
    if (doc && Object.prototype.hasOwnProperty.call(doc, "schemaVersion") && doc.schemaVersion !== 1) return { ok: false, error: "unsupported_schema" };
    if (!contract.validate(doc)) {
      const migrated = migrateRemovedFields(doc) || migrateLegacyDoc(doc);
      if (migrated && contract.validate(migrated)) return { ok: true, doc: migrated };
      return { ok: false, error: "invalid_config", corrupt: bytes };
    }
    return { ok: true, doc };
  }
  function read() {
    let fd;
    try {
      const rootInfo = fs.lstatSync(root);
      if (!rootInfo.isDirectory() || (process.platform !== "win32" &&
          (rootInfo.uid !== process.getuid() || (rootInfo.mode & 0o077) !== 0))) return { ok: false, error: "io_error" };
      const before = fs.lstatSync(file);
      if (!before.isFile()) return { ok: false, error: "io_error" };
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || st.size > 65536) return { ok: false, error: "invalid_config" };
      /* 2.1 A09-01：与 readStatsDoc 的 A06-03 修复同口径——fstat 后追加不再经 readFileSync 读到 EOF
       * 放大为主进程同步阻塞（CP1 实测 48MB→46.5ms）。有界 65537B，截断解析必败走原错误路径。 */
      const bounded = Buffer.allocUnsafe(65537);
      const read = fs.readSync(fd, bounded, 0, 65537, null);
      return parseDocument(bounded.subarray(0, read));
    } catch (e) {
      if (e && e.code === "ENOENT") return { ok: true, doc: contract.defaults() };
      return { ok: false, error: "io_error" };
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  function backup(result) {
    if (!Buffer.isBuffer(result.corrupt)) return;
    const digest = crypto.createHash("sha256").update(result.corrupt).digest("hex");
    try { fs.writeFileSync(file + ".corrupt-" + digest, result.corrupt, { mode: 0o600, flag: "wx" }); }
    catch (e) { if (!e || e.code !== "EEXIST") throw e; }
  }
  function get() {
    const result = read();
    if (result.corrupt !== undefined) { try { backup(result); } catch (e) { /* original stays untouched */ } delete result.corrupt; }
    return result;
  }
  async function apply(request) {
    if (!request || request.protocol !== 1) return { ok: false, error: "protocol_mismatch" };
    if (!contract.validateApply(request)) return { ok: false, error: "invalid_config" };
    try { request = parseThemeJson(JSON.stringify(request)); }
    catch (error) { return { ok: false, error: "invalid_config" }; }
    if (!contract.validateApply(request)) return { ok: false, error: "invalid_config" };
    return transaction("config", bytes => {
      const current = parseDocument(bytes);
      if (!current.ok) { backup(current); return { ok: false, error: current.error }; }
      if (current.doc.revision !== request.expectedRevision) return { ok: false, error: "revision_conflict", doc: current.doc };
      const candidate = { schemaVersion: 1, revision: current.doc.revision, activeThemeId: request.candidate.activeThemeId,
        runtime: request.candidate.runtime, packSettings: request.candidate.packSettings };
      if (JSON.stringify(stable(candidate)) === JSON.stringify(stable(current.doc))) return { ok: true, doc: current.doc, changed: false };
      if (candidate.revision >= 9007199254740990) return { ok: false, error: "invalid_config" };
      candidate.revision++;
      return { ok: true, doc: candidate, changed: true };
    });
  }
  async function transaction(kind, update) {
    let child, timer, closed;
    try {
      const resolved = typeof python === "function" ? python() : { exe: python, pre: [] };
      if (!resolved || typeof resolved.exe !== "string" || !Array.isArray(resolved.pre)) return { ok: false, error: "unavailable" };
      child = spawn(resolved.exe, resolved.pre.concat(["-B", path.join(__dirname, "theme-store-worker.py"), root], kind === "stats" ? [kind] : []), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });   // Windows：不闪控制台黑框（docs/rules/tests.md §6）
      closed = new Promise(resolve => child.once("close", resolve));
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const first = await lines.next();
      if (first.done) return { ok: false, error: "io_error" };
      const snapshot = JSON.parse(first.value);
      if (!Object.prototype.hasOwnProperty.call(snapshot, "data") || !(snapshot.data === null || typeof snapshot.data === "string")) return { ok: false, error: "io_error" };
      const result = update(snapshot.data === null ? null : Buffer.from(snapshot.data, "base64"));
      if (!result.ok || !result.changed) return result;
      child.stdin.write(JSON.stringify({ action: "write", text: JSON.stringify(result.doc) + "\n" }) + "\n");
      const reply = await lines.next();
      if (reply.done) return { ok: false, error: "io_error" };
      const outcome = JSON.parse(reply.value);
      if (!outcome.ok) return { ok: false, error: outcome.error || "io_error" };
      return result;
    } catch (e) { return { ok: false, error: "io_error" }; }
    finally {
      if (child) child.stdin.end();
      if (closed) await closed;
      if (timer) clearTimeout(timer);
    }
  }
  const metrics = ["landedFlakes", "snowmenBuilt", "cleansCompleted"];
  function empty() { return { landedFlakes: 0, snowmenBuilt: 0, cleansCompleted: 0 }; }
  function counts(value) {
    return value && typeof value === "object" && Object.keys(value).length === metrics.length &&
      metrics.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0);
  }
  /* Same safe-read discipline as the config read() (O_NOFOLLOW, lstat/fstat identity, size
   * cap). Returns null on missing/corrupt/invalid so the caller falls back to the locked
   * worker transaction, which owns creation, corruption backups and repairs. */
  function readStatsDoc() {
    let fd;
    try {
      const rootInfo = fs.lstatSync(root);
      if (!rootInfo.isDirectory() || (process.platform !== "win32" &&
          (rootInfo.uid !== process.getuid() || (rootInfo.mode & 0o077) !== 0))) return null;
      const before = fs.lstatSync(statsFile);
      if (!before.isFile()) return null;
      fd = fs.openSync(statsFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || st.size > 65536) return null;
      /* 2.1 A06-03：fstat 与读之间文件可被追加——readFileSync 读到 EOF，追加量直接变成主进程
       * 同步阻塞（CP1 实测 64MB→8ms 且线性放大）。改有界 readSync（首 65537B，与 Python worker
       * stream.read(65537) 同口径）：截断的 JSON 解析必败 → 走锁事务路径，语义不回退。 */
      const bounded = Buffer.allocUnsafe(65537);
      const read = fs.readSync(fd, bounded, 0, 65537, null);
      const doc = parseThemeJson(new TextDecoder("utf-8", { fatal: true }).decode(bounded.subarray(0, read)));
      if (!doc || doc.schemaVersion !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(doc.day) || !counts(doc.today) || !counts(doc.total) ||
          (doc.generation !== undefined && (!Number.isSafeInteger(doc.generation) || doc.generation < 0)) ||
          !doc.sources || typeof doc.sources !== "object" || Array.isArray(doc.sources) || Object.keys(doc.sources).length > 128 ||
          !Object.entries(doc.sources).every(([key, seq]) => /^[a-f0-9]{32}$/.test(key) && Number.isSafeInteger(seq) && seq > 0)) return null;
      return doc;
    } catch (e) { return null; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  function statsView(doc) {
    return { ok: true, changed: false, day: doc.day, today: doc.today, total: doc.total, generation: doc.generation || 0 };
  }
  async function stats(batch = null, clear = false) {
    if (batch !== null) {
      if (!batch || typeof batch.source !== "string" || !/^[a-f0-9]{32}$/.test(batch.source) || !Number.isSafeInteger(batch.seq) || batch.seq < 1 ||
          !counts(batch.delta) || metrics.some(key => batch.delta[key] > 1000000)) return { ok: false, error: "invalid_batch" };
      if (batch.day !== undefined && (typeof batch.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(batch.day))) return { ok: false, error: "invalid_batch" };
      const generation = batch.generation === undefined ? 0 : batch.generation;
      if (!Number.isSafeInteger(generation) || generation < 0) return { ok: false, error: "invalid_batch" };
      batch = { source: batch.source, seq: batch.seq, day: batch.day, generation, delta: { ...batch.delta } };
    }
    /* Node-side fast paths (Theme Engine 2.0 R14): pure reads and provably-idempotent adds
     * answer from the snapshot without spawning a Python worker. Outcomes are exactly what
     * the locked transaction would produce (seq <= last is a no-op; unknown source with a
     * stale generation is expired). Anything else — writes, clears, day rollover, missing or
     * corrupt files — still goes through the locked transaction. */
    const snapshot = readStatsDoc();
    if (snapshot) {
      const now = clock();
      const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
      if (batch === null && clear === false) {
        if (day <= snapshot.day) return statsView(snapshot);
        /* rollover must persist -> fall through to the locked transaction */
      } else if (batch !== null && clear === false) {
        /* E2：跨日后的可证 no-op 也不走快路径——先经事务统一换日视图，重复包与 get 同帧同答案。 */
        if (day > snapshot.day) { /* fall through */ }
        else {
          if (batch.seq <= (snapshot.sources[batch.source] || 0)) return statsView(snapshot);
          if (!snapshot.sources[batch.source] && batch.generation !== (snapshot.generation || 0)) return { ok: false, error: "expired_source" };
        }
      }
    }
    const result = await transaction("stats", bytes => {
      const now = clock();
      const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
      const doc = bytes === null ? { schemaVersion: 1, day, today: empty(), total: empty(), sources: {} } : parseThemeJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!doc || doc.schemaVersion !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(doc.day) || !counts(doc.today) || !counts(doc.total) ||
          (doc.generation !== undefined && (!Number.isSafeInteger(doc.generation) || doc.generation < 0)) ||
          !doc.sources || typeof doc.sources !== "object" || Array.isArray(doc.sources) || Object.keys(doc.sources).length > 128 ||
          !Object.entries(doc.sources).every(([key, seq]) => /^[a-f0-9]{32}$/.test(key) && Number.isSafeInteger(seq) && seq > 0)) return { ok: false, error: "invalid_stats" };
      var rolled = false;
      if (day > doc.day) { doc.day = day; doc.today = empty(); rolled = true; }
      if (clear === true && batch === null) {
        /* E4（清空代际）：清 sources＋generation++——清空窗口外未提交的旧批次按过期拒绝，
         * 不会复活清零后的总数；清空后产生的合法新数据由客户端重新准入正常入账。 */
        doc.today = empty(); doc.total = empty(); doc.day = day;
        doc.sources = {};
        doc.generation = (doc.generation || 0) + 1;
        if (!Number.isSafeInteger(doc.generation)) return { ok: false, error: "stats_overflow" };
        return { ok: true, changed: true, doc };
      }
      /* E3：换日本身也要持久化——即使没有任何新计数（否则磁盘日期永停昨天，快/慢路径视图分裂）。 */
      if (!batch || batch.seq <= (doc.sources[batch.source] || 0)) return { ok: true, changed: rolled, doc };
      // Unknown writers must have read the current admission generation. An
      // evicted writer's first packet can never become a fresh write again.
      if (!doc.sources[batch.source] && batch.generation !== (doc.generation || 0)) return { ok: false, error: "expired_source" };
      if (batch.seq !== (doc.sources[batch.source] || 0) + 1) return { ok: false, error: "sequence_gap" };
      if (!doc.sources[batch.source] && Object.keys(doc.sources).length >= 128) {
        doc.generation = (doc.generation || 0) + 1;
        if (!Number.isSafeInteger(doc.generation)) return { ok: false, error: "stats_overflow" };
        delete doc.sources[Object.keys(doc.sources)[0]];
      }
      for (const key of metrics) {
        doc.total[key] += batch.delta[key];
        if ((batch.day || day) === doc.day) doc.today[key] += batch.delta[key];
      }
      if (!counts(doc.total) || !counts(doc.today)) return { ok: false, error: "stats_overflow" };
      delete doc.sources[batch.source];
      doc.sources[batch.source] = batch.seq;
      return { ok: true, changed: true, doc };
    });
    if (!result.ok) return result;
    const { day, today, total } = result.doc;
    return { ok: true, changed: result.changed, day, today, total, generation: result.doc.generation || 0 };
  }
  return { get, apply, stats };
}

module.exports = { createThemeStore };
