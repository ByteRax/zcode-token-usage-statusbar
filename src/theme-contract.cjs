"use strict";
/* V3 theme contract: pure validation, multi-theme coexistence (mode + slot),
 * lossless v2->v3 upgrade, and document assembly; schemas are plain data shipped in theme packages. */
const crypto = require("crypto");
const { parseThemeJson } = require("./theme-json.cjs");
var MAXR = 9007199254740990;
var ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, VER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, HEX = /^[0-9a-f]{64}$/, MET = /^[a-z][A-Za-z0-9]{0,31}$/;
var QUAL = ["adaptive", "balanced", "eco"];
var DK2 = "schemaVersion revision activeThemeId lock previous runtime settings".split(" ");
var DK = "schemaVersion revision activeThemeIds locks previousLocks runtime settings".split(" ");
var LK = "schema themeId version hostApi catalogSequence catalogDigest packages digest".split(" ");
var PK = ["id", "version", "rawSha256", "rawBytes"], CK = ["activeThemeIds", "runtime", "settings"];
var SK = ["schema", "key", "fields", "defaults", "stats"], QK = ["quality"], RK = ["protocol", "expectedRevision"];
/* 规格 §8.5：静态目录 Core 与主进程各一份，测试对账；bytes 由构建工具回填。
 * mode: "overlay"（可并存）| "exclusive"（独占）；slot: 同槽位互斥（palette/composer/ambient/null）。 */
var CATALOG = [{ id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, blurb: { zh: "输入框与工作区飘雪、积雪、雪人与铲雪车", en: "Snow, drifts, snowmen and plows on your workspace" }, hostApi: 1, mode: "overlay", slot: null, version: "1.5.17", packages: ["pixi@8.23.0", "fx@1.1.0", "snowtale@1.5.17", "snowtale.schema@1.1.1"], bytes: { raw: 2142901, compressed: 458675 } }, { id: "frostrink", name: { zh: "FrostRink · 冰霜待机", en: "FrostRink" }, blurb: { zh: "输入框闲置结霜毛玻璃与冰球、冰钓、放风筝、花滑、冰壶、企鹅小动画", en: "Frosted composer idle overlay with pixel hockey, fishing, kites, skating, curling and penguins" }, hostApi: 1, mode: "overlay", slot: "composer", version: "1.2.2", packages: ["frostrink@1.2.2", "frostrink.schema@1.0.3"], bytes: { raw: 344871, compressed: 78055 } }, { id: "obsidian", name: { zh: "Obsidian · 黑曜棱镜", en: "Obsidian" }, blurb: { zh: "经典四套配色、悬停彩虹光边、边缘流光与波纹", en: "Four classic palettes, rainbow input rim, edge glow and chat wave ripples" }, hostApi: 1, mode: "overlay", slot: "palette", version: "1.0.7", packages: ["obsidian@1.0.7", "obsidian.schema@1.0.1"], bytes: { raw: 182973, compressed: 34661 } }];
var IDS = new Set(CATALOG.map(t => t.id));
var BY_ID = new Map(CATALOG.map(t => [t.id, t]));
var obj = v => v !== null && typeof v === "object" && !Array.isArray(v), sv = v => typeof v === "string";
var has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
var keys = Object.keys, ai = Array.isArray;
var exact = (v, ks) => obj(v) && keys(v).length === ks.length && ks.every(k => has(v, k));
var str = (v, re) => sv(v) && re.test(v), arrOk = (a, f) => ai(a) && a.length > 0 && a.every(f), evOk = v => sv(v) || Number.isSafeInteger(v);
var isId = v => str(v, ID) && !v.startsWith("builtin.");
var revOk = v => Number.isSafeInteger(v) && v >= 0 && v <= MAXR, uniq = a => new Set(a).size === a.length;
var runtimeOk = r => exact(r, QK) && QUAL.includes(r.quality);
var settingsOk = s => obj(s) && keys(s).every(k => IDS.has(k) && obj(s[k]));
function conflicts(a, b) {
 if (a === b) return false;
 var ma = BY_ID.get(a) || null, mb = BY_ID.get(b) || null;
 if (!ma || !mb) return false;
 if (ma.mode === "exclusive" || mb.mode === "exclusive") return true;
 return !!(ma.slot && mb.slot && ma.slot === mb.slot);
}
function displacedBy(activeIds, themeId) {
 if (!ai(activeIds) || !isId(themeId)) return [];
 return activeIds.filter(id => id !== themeId && conflicts(id, themeId));
}
function activeSetOk(ids) {
 if (!ai(ids) || !ids.every(isId) || !uniq(ids)) return false;
 for (var i = 0; i < ids.length; i++) for (var j = i + 1; j < ids.length; j++) if (conflicts(ids[i], ids[j])) return false;
 return true;
}
/* canonicalJson：键按 UTF-16 码元序、无空白、数组保序、仅安全整数；宽容模式供候选比较（有限小数可过） */
function ser(v, s) {
 if (sv(v) || typeof v === "boolean" || v === null || typeof v === "number") { if (typeof v === "number" && s && !Number.isSafeInteger(v)) throw new TypeError("n"); return JSON.stringify(v); }
 if (ai(v)) return "[" + v.map(x => ser(x, s)).join(",") + "]";
 if (obj(v)) return "{" + keys(v).sort().map(k => JSON.stringify(k) + ":" + ser(v[k], s)).join(",") + "}";
 throw new TypeError("u");
}
var canonicalJson = v => ser(v, true);
var lockDigest = lock => { if (!obj(lock)) return null; var c = { ...lock }; delete c.digest; try { return crypto.createHash("sha256").update(ser(c, true)).digest("hex"); } catch (e) { return null; } };
function validateLock(lock) {
 try {
  if (!exact(lock, LK) || lock.schema !== 1 || !isId(lock.themeId) || !str(lock.version, VER) || lock.hostApi !== 1 || !Number.isSafeInteger(lock.catalogSequence) || lock.catalogSequence < 1 || !str(lock.catalogDigest, HEX)) return false;
  var seen = new Set();
  return ai(lock.packages) && lock.packages.length > 0 && lock.packages.every(p => exact(p, PK) && str(p.id, ID) && str(p.version, VER) && str(p.rawSha256, HEX) && Number.isSafeInteger(p.rawBytes) && p.rawBytes >= 1 && !seen.has(p.id) && seen.add(p.id) !== undefined) && lock.digest === lockDigest(lock);
 } catch (e) { return false; }
}
/* 兼容读取 v2 文档（严格校验，仅用于 upgradeV2ToV3） */
function validateV2(d) {
 try {
  if (!exact(d, DK2) || d.schemaVersion !== 2 || !revOk(d.revision) || d.activeThemeId !== "builtin.native" && !isId(d.activeThemeId)) return false;
  if (d.lock === null ? d.activeThemeId !== "builtin.native" : !validateLock(d.lock) || d.lock.themeId !== d.activeThemeId) return false;
  if (d.previous !== null && !validateLock(d.previous)) return false;
  if (d.lock !== null && d.previous !== null && d.lock.digest === d.previous.digest) return false;
  return runtimeOk(d.runtime) && settingsOk(d.settings);
 } catch (e) { return false; }
}
function validate(d) {
 try {
  if (!exact(d, DK) || d.schemaVersion !== 3 || !revOk(d.revision) || !activeSetOk(d.activeThemeIds)) return false;
  if (!obj(d.locks) || !obj(d.previousLocks)) return false;
  var lks = keys(d.locks);
  if (lks.length !== d.activeThemeIds.length || !d.activeThemeIds.every(id => has(d.locks, id) && validateLock(d.locks[id]) && d.locks[id].themeId === id)) return false;
  var pks = keys(d.previousLocks);
  if (!pks.every(id => isId(id) && validateLock(d.previousLocks[id]) && d.previousLocks[id].themeId === id && (!has(d.locks, id) || d.locks[id].digest !== d.previousLocks[id].digest))) return false;
  return runtimeOk(d.runtime) && settingsOk(d.settings);
 } catch (e) { return false; }
}
function upgradeV2ToV3(v2) {
 try {
  if (!validateV2(v2) || v2.revision >= MAXR) return null;
  var activeThemeIds = v2.lock ? [v2.lock.themeId] : [];
  var locks = {}; if (v2.lock) locks[v2.lock.themeId] = JSON.parse(JSON.stringify(v2.lock));
  var previousLocks = {}; if (v2.previous) previousLocks[v2.previous.themeId] = JSON.parse(JSON.stringify(v2.previous));
  var next = { schemaVersion: 3, revision: v2.revision + 1, activeThemeIds, locks, previousLocks, runtime: JSON.parse(JSON.stringify(v2.runtime)), settings: JSON.parse(JSON.stringify(v2.settings)) };
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
/* 规格 §7：设置结构描述形状（legacy 只允许出现在 density 上）与数据驱动取值校验 */
function ruleOk(key, r) {
 if (!obj(r) || !sv(r.type)) return false;
 if (r.type === "boolean") return exact(r, ["type"]);
 if (r.type === "enum") return exact(r, ["type", "values"]) && (arrOk(r.values, sv) || arrOk(r.values, Number.isSafeInteger)) && uniq(r.values);
 if (r.type !== "number" && r.type !== "integer") return false;
 var lg = has(r, "legacy");
 if (!exact(r, lg ? ["type", "min", "max", "legacy"] : ["type", "min", "max"]) || !Number.isFinite(r.min) || !Number.isFinite(r.max) || r.min > r.max) return false;
 return !lg || (key === "density" && arrOk(r.legacy, sv));
}
function valOk(r, v) {
 if (r.type === "boolean") return typeof v === "boolean";
 if (r.type === "enum") return evOk(v) && r.values.indexOf(v) >= 0;
 if (r.type === "number") return typeof v === "number" && Number.isFinite(v) && v >= r.min && v <= r.max || ai(r.legacy) && sv(v) && r.legacy.indexOf(v) >= 0;
 return r.type === "integer" && Number.isInteger(v) && v >= r.min && v <= r.max;
}
var valsOk = (f, v) => obj(v) && keys(v).length === keys(f).length && keys(f).every(k => has(v, k) && valOk(f[k], v[k]));
function validateSchemaAsset(s) {
 try {
  if (!exact(s, SK) || s.schema !== 1 || !isId(s.key) || !obj(s.fields)) return false;
  var ks = keys(s.fields);
  if (ks.length < 1 || !ks.every(k => ruleOk(k, s.fields[k])) || !valsOk(s.fields, s.defaults)) return false;
  return exact(s.stats, ["metrics"]) && arrOk(s.stats.metrics, m => str(m, MET)) && uniq(s.stats.metrics);
 } catch (e) { return false; }
}
var validateSettings = (s, v) => { try { return validateSchemaAsset(s) && valsOk(s.fields, v); } catch (e) { return false; } };
var SETTINGS_MIGRATIONS = { snowtale: { add: { aiWeatherEnabled: false, pointerWindEnabled: false } }, obsidian: { add: { enableSubmitKick: true } } };
function migrateSettings(s, v) {
 try {
  if (!validateSchemaAsset(s)) return { ok: false, error: "corrupt_config" };
  if (validateSettings(s, v)) return { ok: true, value: v, changed: false };
  if (!obj(v)) return { ok: false, error: "corrupt_config" };
  var mig = has(SETTINGS_MIGRATIONS, s.key) ? SETTINGS_MIGRATIONS[s.key] : null;
  if (!mig) return { ok: false, error: "corrupt_config" };
  var add = keys(mig.add), S = keys(s.fields);
  var unknown = keys(v).filter(k => !S.includes(k)), missing = S.filter(k => !has(v, k));
  if (unknown.length === 0 && missing.length > 0 && missing.every(k => add.includes(k))) {
   var up = Object.assign({}, v);
   missing.forEach(k => { up[k] = s.defaults[k]; });
   return validateSettings(s, up) ? { ok: true, value: up, changed: true } : { ok: false, error: "corrupt_config" };
  }
  if (missing.length === 0 && unknown.length > 0 && unknown.every(k => add.includes(k))) {
   if (!unknown.every(k => v[k] === mig.add[k])) return { ok: true, value: v, changed: false, incompatible: true };
   var down = {};
   keys(v).forEach(k => { if (!add.includes(k)) down[k] = v[k]; });
   return validateSettings(s, down) ? { ok: true, value: down, changed: true } : { ok: false, error: "corrupt_config" };
  }
  return { ok: false, error: "corrupt_config" };
 } catch (e) { return { ok: false, error: "corrupt_config" }; }
}
var revReq = (q, ks) => exact(q, ks) && q.protocol === 1 && revOk(q.expectedRevision);
function validateApply(q) {
 try {
  if (!revReq(q, RK.concat(["candidate"]))) return false;
  var c = q.candidate;
  if (!exact(c, CK) || !activeSetOk(c.activeThemeIds)) return false;
  return runtimeOk(c.runtime) && settingsOk(c.settings);
 } catch (e) { return false; }
}
var CK2 = RK.concat(["themeId", "lock", "settings"]);
var validateCommit = q => { try { return (revReq(q, RK.concat(["themeId", "lock"])) || revReq(q, CK2) && obj(q.settings)) && isId(q.themeId) && validateLock(q.lock); } catch (e) { return false; } };
var validateRollback = q => { try { return revReq(q, RK) || (revReq(q, RK.concat(["themeId"])) && isId(q.themeId)); } catch (e) { return false; } };
var validatePrune = q => { try { return revReq(q, RK.concat(["themeId"])) && isId(q.themeId); } catch (e) { return false; } };
var cloneObj = o => Object.assign({}, o);
var base = doc => ({ schemaVersion: 3, revision: doc.revision, activeThemeIds: keys(doc.locks).sort(), locks: cloneObj(doc.locks), previousLocks: cloneObj(doc.previousLocks), runtime: doc.runtime, settings: doc.settings });
/* apply 只改 runtime／settings 或保留当前活动集的子集（停用指定主题）；不能无锁新增主题 */
function applyDoc(doc, q, schemas) {
 try {
  if (!validate(doc) || !validateApply(q)) return null;
  var c = q.candidate;
  if (!c.activeThemeIds.every(id => has(doc.locks, id))) return null;
  var keep = new Set(c.activeThemeIds);
  var next = base(doc); next.runtime = c.runtime; next.settings = c.settings;
  for (const id of keys(doc.locks)) {
   if (!keep.has(id)) {
    next.previousLocks[id] = doc.locks[id];
    delete next.locks[id];
   }
  }
  next.activeThemeIds = keys(next.locks).sort();
  if (!keys(c.settings).every(k => { var b = has(doc.settings, k) ? doc.settings[k] : undefined; return b !== undefined && ser(b, false) === ser(c.settings[k], false) || validateSettings(obj(schemas) ? schemas[k] : null, c.settings[k]); })) return null;
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
/* commit 按 themeId 落锁，并自动停用与该主题冲突（exclusive 或同 slot）的已启用主题；仅更新 themeId 自己的 previousLocks */
function commitDoc(doc, themeId, lock, settings) {
 try {
  if (!validate(doc) || !isId(themeId) || !validateLock(lock) || lock.themeId !== themeId) return null;
  var next = base(doc);
  var prevCur = has(doc.locks, themeId) ? doc.locks[themeId] : null;
  for (const d of displacedBy(keys(next.locks), themeId)) delete next.locks[d];
  next.locks[themeId] = lock;
  if (prevCur !== null && prevCur.digest !== lock.digest) next.previousLocks[themeId] = prevCur;
  if (has(next.previousLocks, themeId) && next.previousLocks[themeId].digest === lock.digest) delete next.previousLocks[themeId];
  next.activeThemeIds = keys(next.locks).sort();
  if (obj(settings) && !has(doc.settings, themeId)) { next.settings = Object.assign({}, doc.settings); next.settings[themeId] = settings; }
  if (!revOk(next.revision) || next.revision >= MAXR) return null;
  next.revision++;
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
function prunePreviousDoc(doc, themeId) {
 try {
  if (!validate(doc) || !isId(themeId) || !has(doc.previousLocks, themeId)) return null;
  var next = base(doc); delete next.previousLocks[themeId];
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
function rollbackDoc(doc, themeId) {
 try {
  if (!validate(doc)) return null;
  var pks = keys(doc.previousLocks).sort();
  if (!pks.length) return null;
  var id = themeId;
  if (id === undefined) {
   var act = doc.activeThemeIds;
   id = act.length === 1 && has(doc.previousLocks, act[0]) ? act[0] : (pks.length === 1 ? pks[0] : pks[0]);
  }
  if (!isId(id) || !has(doc.previousLocks, id)) return null;
  var prev = doc.previousLocks[id], cur = has(doc.locks, id) ? doc.locks[id] : null;
  var next = base(doc);
  for (const d of displacedBy(keys(next.locks), id)) delete next.locks[d];
  next.locks[id] = prev;
  if (cur !== null && cur.digest !== prev.digest) next.previousLocks[id] = cur;
  else delete next.previousLocks[id];
  next.activeThemeIds = keys(next.locks).sort();
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
var defaults = () => ({ schemaVersion: 3, revision: 0, activeThemeIds: [], locks: {}, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} });
var catalog = () => JSON.parse(JSON.stringify(CATALOG));
function zuThemeContract() {
 return { schemaVersion: 3, catalog, defaults, validate, validateV2, upgradeV2ToV3, conflicts, displacedBy, validateLock, validateSchemaAsset, validateSettings, migrateSettings, validateApply, validateCommit, validateRollback, validatePrune, canonicalJson, lockDigest, applyDoc, commitDoc, rollbackDoc, prunePreviousDoc };
}
module.exports = { zuThemeContract, parseThemeJson };
