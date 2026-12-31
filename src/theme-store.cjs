"use strict";
/* Locked theme store: caller supplies a private data dir and the shared V2 contract. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const readline = require("readline");
const { TextDecoder } = require("util");
const { parseThemeJson } = require("./theme-json.cjs");
var MAXR = 9007199254740990;
var MET = /^[a-z][A-Za-z0-9]{0,31}$/, DAY = /^\d{4}-\d{2}-\d{2}$/, SRC = /^[a-f0-9]{32}$/;
function createThemeStore({ root, contract, python = (process.platform === "win32" ? "python" : "python3"), clock = () => new Date() }) {
 if (typeof root !== "string" || !path.isAbsolute(root) || !contract) throw new TypeError("invalid store dependencies");
 const file = path.join(root, "theme-config.json"), statsFile = path.join(root, "theme-stats.json");
 var objArg = v => v !== null && typeof v === "object" && !Array.isArray(v);
 var has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
 var sha256 = b => crypto.createHash("sha256").update(b).digest("hex");
 var utf8 = b => new TextDecoder("utf-8", { fatal: true }).decode(b);
 var ymd = () => { const d = clock(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
 var flat = v => Array.isArray(v) ? "[" + v.map(flat).join(",") + "]" : objArg(v) ? "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + flat(v[k])).join(",") + "}" : JSON.stringify(v);
 var bad = error => ({ ok: false, error }), err = error => Object.assign(bad(error), { revision: null });
 var conflict = doc => ({ ok: false, error: "revision_conflict", doc });
 var okDoc = cand => contract.validate(cand) ? { ok: true, doc: cand, changed: true } : bad("invalid_config");
 var metricsOk = v => objArg(v) && Object.keys(v).every(k => MET.test(k) && Number.isSafeInteger(v[k]) && v[k] >= 0);
 var deltaOk = d => objArg(d) && Object.keys(d).length >= 1 && Object.keys(d).length <= 16 && metricsOk(d);
 /* stats 文档形状：快路径与事务内同一口径 */
 var statsOk = doc => !!doc && doc.schemaVersion === 1 && DAY.test(doc.day) && metricsOk(doc.today) && metricsOk(doc.total) && (doc.generation === undefined || Number.isSafeInteger(doc.generation) && doc.generation >= 0) && objArg(doc.sources) && Object.keys(doc.sources).length <= 128 && Object.entries(doc.sources).every(([k, s]) => SRC.test(k) && Number.isSafeInteger(s) && s > 0);
 /* 不可用文档只分两类：旧 schema（unsupported_schema，含 v1，文件原样保留走重置入口）
  * 与其余不可解析／不合规内容（corrupt_config）。合法 v2 文档无损升级为 v3（写事务前备份原文件 .v2-<sha256>）。 */
 function parseDocument(bytes) {
  if (bytes === null) return { ok: true, doc: contract.defaults() };
  let doc;
  try { doc = parseThemeJson(utf8(bytes)); }
  catch (e) { return { ok: false, error: "corrupt_config", corrupt: bytes }; }
  if (doc && has(doc, "schemaVersion") && doc.schemaVersion === 2 && typeof contract.upgradeV2ToV3 === "function") {
   const upgraded = contract.upgradeV2ToV3(doc);
   return upgraded ? { ok: true, doc: upgraded, needsUpgrade: true, rawV2: bytes } : { ok: false, error: "corrupt_config", corrupt: bytes };
  }
  if (doc && has(doc, "schemaVersion") && doc.schemaVersion !== 3) return bad("unsupported_schema");
  return contract.validate(doc) ? { ok: true, doc } : { ok: false, error: "corrupt_config", corrupt: bytes };
 }
 /* 安全读（O_NOFOLLOW＋lstat/fstat 身份＋65536 上限＋有界 65537B 读，防追加放大），config/stats 共用 */
 function safeRead(p) {
  let fd;
  try {
   const ri = fs.lstatSync(root);
   if (!ri.isDirectory() || process.platform !== "win32" && (ri.uid !== process.getuid() || (ri.mode & 0o077) !== 0)) return { error: "io_error" }; // 先验私有根，再碰文件：根不合规时不产生任何「文件不存在」的结论
   const before = fs.lstatSync(p);
   if (!before.isFile()) return { error: "io_error" };
   fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
   const st = fs.fstatSync(fd);
   if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || st.size > 65536) return { error: "corrupt_config" };
   const buf = Buffer.allocUnsafe(65537);
   return { data: buf.subarray(0, fs.readSync(fd, buf, 0, 65537, null)) };
  } catch (e) { return { error: "io_error", enoent: !!(e && e.code === "ENOENT") }; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
 }
 function read() {
  const r = safeRead(file);
  if (r.data) return parseDocument(r.data);
  if (r.enoent) return { ok: true, doc: contract.defaults() };
  return bad(r.error);
 }
 function backup(r) {
  if (!Buffer.isBuffer(r.corrupt)) return;
  try { fs.writeFileSync(file + ".corrupt-" + sha256(r.corrupt), r.corrupt, { mode: 0o600, flag: "wx" }); }
  catch (e) { if (!e || e.code !== "EEXIST") throw e; }
 }
 function get() {
  const r = read();
  if (r.corrupt !== undefined) { try { backup(r); } catch (e) { /* original stays untouched */ } delete r.corrupt; }
  if (!r.ok) r.revision = null;
  return r;
 }
 /* SnowFX 4.1 设置结构迁移（纯部分，落盘在 migrate()）：传入 schemas（themeId → 结构描述包对象，主进程从
  * 内容寻址的 <theme>.schema 包里切出）时，对每个有 schema 的主题按 contract.migrateSettings 走一遍：
  * 已是当前代原样（幂等）；旧代精确键集补齐后应答（revision+1，与 migrate() 落盘的文档一致），调用方据此
  * 发起 CAS 事务原子写回；未知键／非法值 → 文档按 corrupt_config 应答、盘上字节不动（精确键集 §6.2，
  * 「重置主题配置」是唯一修复入口）；回滚后带非缺省新键的 incompatible 形态原样保留并在结果上报告。
  * 没有结构描述包（下载失败／缓存不匹配／包体损坏）的主题整个跳过——迁移不发生，值原样透传。 */
 function settingsPass(doc, schemas) {
  let changed = false;
  const failed = [], incompatible = [], settings = Object.assign({}, doc.settings);
  for (const key of Object.keys(settings)) {
   const schema = schemas[key];
   if (!objArg(schema)) continue;
   const r = contract.migrateSettings(schema, settings[key]);
   if (!r.ok) { failed.push(key); continue; }
   if (r.changed) { settings[key] = r.value; changed = true; }
   else if (r.incompatible) incompatible.push(key);
  }
  return { changed, failed, incompatible, settings };
 }
 function backupV2(raw) {
  if (!Buffer.isBuffer(raw)) return;
  try { fs.writeFileSync(file + ".v2-" + sha256(raw), raw, { mode: 0o600, flag: "wx" }); }
  catch (e) { if (!e || e.code !== "EEXIST") throw e; }
 }
 function get(schemas) {
  const r = read();
  if (r.corrupt !== undefined) { try { backup(r); } catch (e) { /* original stays untouched */ } delete r.corrupt; }
  if (!r.ok) { r.revision = null; return r; }
  const upgraded = !!r.needsUpgrade;
  delete r.needsUpgrade; delete r.rawV2;
  if (!objArg(schemas)) return upgraded ? { ok: true, doc: r.doc, migrated: true } : r;
  const pass = settingsPass(r.doc, schemas);
  if (pass.failed.length) return err("corrupt_config");
  if (pass.incompatible.length) r.incompatible = pass.incompatible;
  if (!pass.changed) return upgraded ? { ok: true, doc: r.doc, migrated: true } : r;
  const next = Object.assign({}, r.doc, { settings: pass.settings });
  if (!upgraded) {
   if (next.revision >= MAXR) return err("invalid_config");
   next.revision++;
  }
  return contract.validate(next) ? { ok: true, doc: next, migrated: true } : err("corrupt_config");
 }
 function migrate(schemas) {
  return transaction("config", b => {
   const cur = b === null ? { ok: true, doc: contract.defaults() } : parseDocument(b);
   if (!cur.ok) return { ok: false, error: cur.error || "corrupt_config" };
   const upgraded = !!cur.needsUpgrade;
   if (upgraded && cur.rawV2) { try { backupV2(cur.rawV2); } catch (e) { /* keep migrating safely */ } }
   const pass = objArg(schemas) ? settingsPass(cur.doc, schemas) : { changed: false, failed: [], incompatible: [], settings: cur.doc.settings };
   if (pass.failed.length) return { ok: false, error: "corrupt_config" };
   if (!pass.changed && !upgraded) return { ok: true, changed: false, doc: cur.doc };
   const next = Object.assign({}, cur.doc, { settings: pass.settings });
   if (!upgraded && pass.changed) {
    if (next.revision >= MAXR) return { ok: false, error: "invalid_config" };
    next.revision++;
   }
   return contract.validate(next) ? { ok: true, changed: true, doc: next } : { ok: false, error: "corrupt_config" };
  });
 }
 function roundTrip(request, vfn) {
  if (!vfn(request)) return null;
  try { request = parseThemeJson(JSON.stringify(request)); } catch (e) { return null; }
  return vfn(request) ? request : null;
 }
 function parsed(c) { if (c.ok) { if (c.needsUpgrade && c.rawV2) { try { backupV2(c.rawV2); } catch (e) { /* keep original safe */ } } return c; } backup(c); return bad(c.error); }
 /* 三类写事务同一道门：当前文档不可用原样返回；修订号不符报冲突；过了门才轮到 step(当前文档, 请求) */
 var guarded = step => (cur, request) => cur.ok ? (cur.doc.revision === request.expectedRevision ? step(cur.doc, request) : conflict(cur.doc)) : cur;
 var configTx = (vfn, step, request) => {
  request = roundTrip(request, vfn);
  return request ? transaction("config", b => step(parsed(parseDocument(b)), request)) : err("invalid_config");
 };
 function apply(request, options) {
  const schemas = options && objArg(options.schemas) ? options.schemas : {};
  return configTx(q => contract.validateApply(q), guarded((doc, request) => {
   const cand = contract.applyDoc(doc, request, schemas);
   if (!cand) return bad("invalid_config");
   if (flat(cand) === flat(doc)) return { ok: true, doc, changed: false };
   if (cand.revision >= MAXR) return bad("invalid_config");
   cand.revision++; /* 候选组装后必须再过一次 validate 才进 worker（规格 §6.3） */
   return okDoc(cand);
  }), request);
 }
 function commit(request, options) {
  const schemas = options && objArg(options.schemas) ? options.schemas : {};
  return configTx(q => contract.validateCommit(q), guarded((doc, request) => {
   const curLock = doc.locks && has(doc.locks, request.themeId) ? doc.locks[request.themeId] : null;
   if (curLock && curLock.digest === request.lock.digest) {
    /* Theme Engine 2.1 J03：同 digest 再提交不再静默丢弃设置——请求带的 settings 与当前文档该主题的设置不同时
     * 走设置事务（与 apply 同一条配置写入）：候选＝当前文档＋合并后的 settings，经该主题 schema 的 validateSettings，
     * revision 递增、changed:true；相同（或请求不带 settings）→ changed:false 幂等，一字节不写。
     * 其它主题的设置原样保留；没有 schema（调用方未供或该主题读不出结构描述）或值不过校验 → invalid_config，盘上不动。 */
    if (!objArg(request.settings)) return { ok: true, doc, changed: false };
    const cur = has(doc.settings, request.themeId) ? doc.settings[request.themeId] : undefined;
    if (flat(request.settings) === flat(cur)) return { ok: true, doc, changed: false };
    const schema = schemas[request.themeId];
    if (!objArg(schema) || typeof contract.validateSettings !== "function" || contract.validateSettings(schema, request.settings) !== true) return bad("invalid_config");
    if (doc.revision >= MAXR) return bad("invalid_config");
    const settings = Object.assign({}, doc.settings);
    settings[request.themeId] = request.settings;
    return okDoc(Object.assign({}, doc, { revision: doc.revision + 1, settings }));
   }
   let cand = contract.commitDoc(doc, request.themeId, request.lock, request.settings);
   /* Theme Engine 2.1 IF-v2 §H：降级投影／快照恢复把试用期的有效设置随提交落盘——commitDoc 只在文档还没有该主题
    * 设置时写入；这里对「已有设置且与请求不同」的补一条：过该主题 schema 的 validateSettings 才写，同一事务
    * （expectedRevision／目标摘要／前后配置同一道门）；相同或不带设置 → 保持原值一字节不动。 */
   if (cand && objArg(request.settings) && has(doc.settings, request.themeId) && flat(request.settings) !== flat(doc.settings[request.themeId])) {
    const schema = schemas[request.themeId];
    if (!objArg(schema) || typeof contract.validateSettings !== "function" || contract.validateSettings(schema, request.settings) !== true) return bad("invalid_config");
    cand = Object.assign({}, cand, { settings: Object.assign({}, cand.settings, { [request.themeId]: request.settings }) });
    if (!contract.validate(cand)) return bad("invalid_config");
   }
   return cand ? okDoc(cand) : bad("invalid_config");
  }), request);
 }
 function rollback(request, options) {
  const schemas = options && objArg(options.schemas) ? options.schemas : {};
  return configTx(q => contract.validateRollback(q), guarded((doc, request) => {
   /* IF-v2 §H（W4-A01-02）：回滚携带的设置（降级投影／快照恢复值）与锁换位同一事务、同一道门：
    * 过该主题 schema 的 validateSettings 才写（调用方按目标锁供 schemas）；不带 settings 沿旧行为。 */
   if (objArg(request.settings)) {
    const schema = schemas[request.themeId];
    if (!objArg(schema) || typeof contract.validateSettings !== "function" || contract.validateSettings(schema, request.settings) !== true) return bad("invalid_config");
   }
   const cand = contract.rollbackDoc(doc, request.themeId, request.settings);
   if (!cand) return bad("no_previous");
   if (cand.revision >= MAXR) return bad("invalid_config");
   cand.revision++;
   return okDoc(cand);
  }), request);
 }
 /* 卸载事务（Theme Engine 3.1 R04）：previous 指向被删除的主题时在文件锁内清空；不是该主题＝不改（changed:false），revision 不等＝revision_conflict。
  * 冷层服务：运行中的旧 store 没有这一步，域按能力探测降级（previous 原样保留）。 */
 function prunePrevious(request) {
 return configTx(q => contract.validatePrune(q), guarded((doc, request) => {
 const cand = contract.prunePreviousDoc(doc, request.themeId);
 if (!cand) return { ok: true, changed: false, doc };
 if (cand.revision >= MAXR) return bad("invalid_config");
 cand.revision++;
 return okDoc(cand);
 }), request);
 }
 function reset(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) || Object.keys(request).length !== 1 || request.confirmed !== true) return err("invalid_request");
  return transaction("reset", bytes => {
   if (bytes !== null) { /* 规格 §6.3：旧文件备份 unsupported-<sha256>；备份失败不阻塞修复入口 */
    try { fs.writeFileSync(file + ".unsupported-" + sha256(bytes), bytes, { mode: 0o600, flag: "wx" }); } catch (e) { /* keep repairing */ }
   }
   var revision = 1;
   if (bytes !== null) {
    try { const old = parseThemeJson(utf8(bytes)); if (old && Number.isSafeInteger(old.revision) && old.revision >= 0 && old.revision < MAXR) revision = old.revision + 1; } catch (e) { /* unreadable -> 1 */ }
   }
   const fresh = contract.defaults();
   fresh.revision = revision;
   return contract.validate(fresh) ? { ok: true, doc: fresh, changed: true } : bad("invalid_config");
  });
 }
 async function transaction(kind, update) {
  let child, timer, closed;
  try {
   const resolved = typeof python === "function" ? python() : { exe: python, pre: [] };
   if (!resolved || typeof resolved.exe !== "string" || !Array.isArray(resolved.pre)) return bad("unavailable");
   child = spawn(resolved.exe, resolved.pre.concat(["-B", path.join(__dirname, "theme-store-worker.py"), root, kind]), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); // Windows 不闪控制台（docs/rules/tests.md §6）
   closed = new Promise(resolve => child.once("close", resolve));
   child.on("error", () => {});
   child.stdin.on("error", () => {});
   timer = setTimeout(() => child.kill("SIGKILL"), 5000);
   const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
   const first = await lines.next();
   if (first.done) return bad("io_error");
   const snapshot = JSON.parse(first.value);
   if (!has(snapshot, "data") || !(snapshot.data === null || typeof snapshot.data === "string")) return bad("io_error");
   const result = update(snapshot.data === null ? null : Buffer.from(snapshot.data, "base64"));
   if (!result.ok || !result.changed) return result;
   child.stdin.write(JSON.stringify({ action: "write", text: JSON.stringify(result.doc) + "\n" }) + "\n");
   const reply = await lines.next();
   if (reply.done) return bad("io_error");
   const outcome = JSON.parse(reply.value);
   return outcome.ok ? result : bad(outcome.error || "io_error");
  } catch (e) { return bad("io_error"); }
  finally { if (child) child.stdin.end(); if (closed) await closed; if (timer) clearTimeout(timer); }
 }
 function readStatsDoc() {
  const r = safeRead(statsFile);
  if (!r.data) return null;
  try { const doc = parseThemeJson(utf8(r.data)); return statsOk(doc) ? doc : null; } catch (e) { return null; }
 }
 var view = doc => ({ ok: true, changed: false, day: doc.day, today: doc.today, total: doc.total, generation: doc.generation || 0 });
 async function stats(batch = null, clear = false) {
  if (batch !== null) {
   if (!batch || typeof batch.source !== "string" || !SRC.test(batch.source) || !Number.isSafeInteger(batch.seq) || batch.seq < 1 || !deltaOk(batch.delta) || batch.day !== undefined && (typeof batch.day !== "string" || !DAY.test(batch.day))) return bad("invalid_batch");
   const g = batch.generation === undefined ? 0 : batch.generation;
   if (!Number.isSafeInteger(g) || g < 0) return bad("invalid_batch");
   batch = { source: batch.source, seq: batch.seq, day: batch.day, generation: g, delta: { ...batch.delta } };
  }
  /* Node 快路径：纯读与可证 no-op 直接答快照（与锁事务逐字节同结论）；其余全走锁事务 */
  const snap = readStatsDoc();
  if (snap) {
   const day = ymd();
   if (batch === null && clear === false) { if (day <= snap.day) return view(snap); }
   else if (batch !== null && clear === false && day <= snap.day) {
    if (batch.seq <= (snap.sources[batch.source] || 0)) return view(snap);
    if (!snap.sources[batch.source] && batch.generation !== (snap.generation || 0)) return bad("expired_source");
   }
  }
  const result = await transaction("stats", bytes => {
   const day = ymd();
   let doc = null;
   try { doc = bytes === null ? {} : parseThemeJson(utf8(bytes)); } catch (e) { /* 解析失败按空账 */ }
   /* 统计是可丢数据：盘上文档损坏（解析失败／形状不合规）按空账重建——否则连「清空」都永远走不通（P5 磁盘 P1） */
   if (!statsOk(doc)) doc = { schemaVersion: 1, day, today: {}, total: {}, sources: {} };
   var rolled = false;
   if (day > doc.day) { doc.day = day; doc.today = {}; rolled = true; }
   if (clear === true && batch === null) { /* E4 清空代际：清 sources＋generation++，旧批次过期 */
    doc.today = {}; doc.total = {}; doc.day = day; doc.sources = {};
    doc.generation = (doc.generation || 0) + 1;
    return Number.isSafeInteger(doc.generation) ? { ok: true, changed: true, doc } : bad("stats_overflow");
   }
   if (!batch || batch.seq <= (doc.sources[batch.source] || 0)) return { ok: true, changed: rolled, doc }; /* E3 换日也要持久化 */
   if (!doc.sources[batch.source] && batch.generation !== (doc.generation || 0)) return bad("expired_source");
   if (batch.seq !== (doc.sources[batch.source] || 0) + 1) return bad("sequence_gap");
   if (!doc.sources[batch.source] && Object.keys(doc.sources).length >= 128) { /* 128 写手逐出 */
    doc.generation = (doc.generation || 0) + 1;
    if (!Number.isSafeInteger(doc.generation)) return bad("stats_overflow");
    delete doc.sources[Object.keys(doc.sources)[0]];
   }
   for (const k of Object.keys(batch.delta)) {
    doc.total[k] = (doc.total[k] || 0) + batch.delta[k];
    if ((batch.day || day) === doc.day) doc.today[k] = (doc.today[k] || 0) + batch.delta[k];
   }
   if (!metricsOk(doc.total) || !metricsOk(doc.today)) return bad("stats_overflow");
   delete doc.sources[batch.source];
   doc.sources[batch.source] = batch.seq;
   return { ok: true, changed: true, doc };
  });
  if (!result.ok) return result;
  const { day, today, total, generation } = result.doc;
  return { ok: true, changed: result.changed, day, today, total, generation: generation || 0 };
 }
 return { get, migrate, apply, commit, rollback, prunePrevious, reset, stats };
}
module.exports = { createThemeStore };
