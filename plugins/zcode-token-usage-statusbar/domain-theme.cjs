"use strict";




 const { scope, deps: { themeStore, themeContract, themeTrust, assetsRoot, parseThemeJson, deliverPluginRequest, broadcastTheme, themeExec, pushThemeEvent, onWebContentsGone, transport, themeTakeRequests },
 LOG, fs, path, crypto, zlib, https, setTimeout, clearTimeout, opTimeout } = __zusageBind(module);
 module.exports = { id: "theme", abi: 1, dependencies: [], stateVersion: 1,
 create() {
 const TC = themeContract;
 const CAT_MAX = 262144, LOCK_MAX = 65536, PKG_MAX = 8 * 1024 * 1024;
 const BOOT_MS = 8000, CONN_MS = 30000, TOTAL_MS = 60000, RETRY = [1000, 3000], HOPS = 3, PUSH_MS = 100, KEEP_MS = 60000, STAGE_AGE = 3600e3, UA = "zusage-theme/2", DRAIN_MS = 500;
 const HEX = /^[0-9a-f]{64}$/, ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, TID = /^(?!builtin\.)[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, VER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, MET = /^[a-z][A-Za-z0-9]{0,31}$/, ASSET = /^([0-9a-f]{64})\.(br|gz)$/;
 const ops = new Map(), flights = new Map(), tTok = new Map(), loaded = new Map();
 
 
 const SYNC_PERIOD_MS = 6 * 3600 * 1000;
 let synced = false, syncedAt = 0;
 const now = () => Date.now(), clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), fail = (error, x) => Object.assign({ ok: false, error }, x || {});
 const err = (c, m) => Object.assign(new Error(m || c), { code: c }), isIo = (e) => !!(e && e.code && e.code !== "ENOENT"), sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), rid = (n) => crypto.randomBytes(n).toString("hex");
 

 const corrupt = () => err("integrity_failed"), live = (op) => { if (op.cx) throw err("cancelled"); }, step = (op) => progress(op, null, true), keyOf = (p) => p.id + "@" + p.version, cbOf = (byKey, p) => (byKey.get(keyOf(p)) || { compressedBytes: 0 }).compressedBytes, isInt = Number.isSafeInteger;
 const str = (v) => typeof v === "string", plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
 let draining = false;   
 const delay = (ms) => draining ? Promise.resolve() : new Promise((r) => { opTimeout(() => r(), ms); });
 const xk = (o, k) => plain(o) && Object.keys(o).length === k.length && k.every((x) => Object.prototype.hasOwnProperty.call(o, x));
 const tidOk = (v) => str(v) && v.length <= 64 && TID.test(v);
 const pkOk = (v) => { if (typeof v !== "string" || v.length > 160) return false; const a = v.lastIndexOf("@"); return a > 0 && a < v.length - 1 && ID.test(v.slice(0, a)) && VER.test(v.slice(a + 1)); };
 const newer = (a, b) => { const p = (v) => (VER.test(String(v)) ? String(v).split(".").map(Number) : null), x = p(a), y = p(b); return !!x && !!y && (x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]); };
 const oP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad object digest"); return path.join(assetsRoot, "objects", d); };
 const lP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad lock digest"); return path.join(assetsRoot, "locks", d + ".json"); };
 const eP = (n) => { if (!isInt(n) || n < 1) throw err("io_error", "bad sequence"); return path.join(assetsRoot, "catalog", n + ".json"); };
 const stg = () => path.join(assetsRoot, "staging");
 const fsErr = (e) => (e && e.code === "ENOSPC" ? "no_space" : e && (e.code === "EBUSY" || e.code === "ETXTBSY") ? "file_in_use" : "io_error"), delErr = (e) => (e && (e.code === "EBUSY" || e.code === "ETXTBSY" || e.code === "EPERM" || e.code === "EACCES") ? "file_in_use" : fsErr(e));   
 const wAtom = (abs, data) => { 


 const t = abs + ".tmp-" + rid(6); try { fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 448 }); fs.writeFileSync(t, data, { mode: 384 }); fs.renameSync(t, abs); } catch (e) { try { fs.unlinkSync(t); } catch (e2) {} throw e; } };
 




 const SNAP_BYTES = 32768, SNAP_MAX = 8;
 const snapDir = (tid) => path.join(assetsRoot, "settings-snapshots", tid);
 const snapFile = (tid, d) => { if (!tidOk(tid) || !HEX.test(d)) throw err("io_error", "bad snapshot path"); return path.join(snapDir(tid), d + ".json"); };
 const stable = (v) => JSON.stringify(v, (k, o) => (plain(o) ? Object.keys(o).sort().reduce((a, k2) => { a[k2] = o[k2]; return a; }, {}) : o));    
 function readSnapshot(tid, name) {
 let raw;
 try { raw = fs.readFileSync(path.join(snapDir(tid), name)); } catch (e) { return null; }   
 if (!raw || raw.length > SNAP_BYTES) return { bad: true };
 let doc = null;
 try { doc = parseThemeJson(raw.toString("utf8")); } catch (e) { return { bad: true }; }
 if (!plain(doc) || doc.v !== 1 || doc.themeId !== tid || !str(doc.lockDigest) || !HEX.test(doc.lockDigest) || doc.lockDigest + ".json" !== name || !plain(doc.settings) || !plain(doc.projected)) return { bad: true };
 return { snap: doc };
 }
 


 function durableSync(p) {
 try {
 if (typeof fs.openSync !== "function" || typeof fs.fsyncSync !== "function") return;
 const fd = fs.openSync(p, "r+");
 try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
 } catch (e) { if (e && e.code === "EINVAL") return; throw e; }
 }
 function writeSnapshot(tid, digest, settings, projected) {
 const body = JSON.stringify({ v: 1, themeId: tid, lockDigest: digest, at: now(), settings, projected });
 

 if (Buffer.byteLength(body, "utf8") > SNAP_BYTES) throw err("invalid_config", "settings snapshot too large");
 const dir = snapDir(tid), olds = [];
 let names = [];
 try { names = fs.readdirSync(dir); } catch (e) {}
 for (const n of names) if (/^[0-9a-f]{64}\.json$/.test(n) && n !== digest + ".json") { try { olds.push({ n, at: fs.statSync(path.join(dir, n)).mtimeMs }); } catch (e2) {} }
 olds.sort((a, b) => a.at - b.at);   
 

 const abs = snapFile(tid, digest), t = abs + ".tmp-" + rid(6);
 try {
 fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 448 });
 fs.writeFileSync(t, body, { mode: 384 });
 durableSync(t);
 const back = fs.readFileSync(t);
 if (back.length !== Buffer.byteLength(body, "utf8") || back.toString("utf8") !== body) throw err("io_error", "settings snapshot readback mismatch");
 fs.renameSync(t, abs);
 } catch (e) { try { fs.unlinkSync(t); } catch (e2) {} throw e; }
 const excess = olds.length + 1 - SNAP_MAX;
 for (let i = 0; i < excess; i++) { try { fs.unlinkSync(path.join(dir, olds[i].n)); } catch (e3) {} }
 }
 function touchSnapshots(tid, cur) {
 let names;
 try { names = fs.readdirSync(snapDir(tid)); } catch (e) { return { live: null, count: 0, superseded: 0 }; }
 let live = null, liveAt = -1, count = 0, superseded = 0;
 for (const n of names) {
  if (!/^[0-9a-f]{64}\.json$/.test(n)) continue;
  const r = readSnapshot(tid, n);
  if (r === null) { count++; continue; }   
  if (r.bad) { try { fs.unlinkSync(path.join(snapDir(tid), n)); } catch (e) {} continue; }   
  const s = r.snap;
  if (cur !== null && stable(cur) === stable(s.settings)) { try { fs.unlinkSync(path.join(snapDir(tid), n)); } catch (e) {} continue; }   
  if (cur !== null && stable(cur) === stable(s.projected)) { count++; if (isInt(s.at) && s.at > liveAt) { live = s; liveAt = s.at; } continue; }   
  try { fs.unlinkSync(path.join(snapDir(tid), n)); } catch (e) {} superseded++;   
 }
 return { live, count, superseded };
 }
 const trustOk = () => !!(themeTrust && themeTrust.configured === true && plain(themeTrust.trust));
 const pUrl = (url) => { 
 const m = /^https:\/\/([^/?#]+)(?:[/?#]|$)/.exec(String(url || ""));
 if (!m || m[1].indexOf("@") >= 0 || m[1].charAt(0) === "[") return null;
 const i = m[1].lastIndexOf(":"), host = i < 0 ? m[1] : m[1].slice(0, i), ps = i < 0 ? "" : m[1].slice(i + 1);
 if (!/^[A-Za-z0-9.-]{1,255}$/.test(host)) return null;
 const port = ps === "" ? 443 : Number(ps);
 return isInt(port) && port > 0 && port < 65536 ? { host, port } : null;
 };
 function srcs() {
 const t = trustOk() ? themeTrust.trust : null, out = [];
 if (t && Array.isArray(t.sources)) for (const s of t.sources) {
 if (!plain(s) || typeof s.catalog !== "string" || typeof s.objects !== "string") continue;
 const c = pUrl(s.catalog);
 if (!c) continue;
 out.push({ cu: s.catalog.split("<channel>").join(String(t.channel || "stable")), ou: s.objects,
 hs: [c.host].concat(Array.isArray(s.redirectHosts) ? s.redirectHosts.filter((h) => /^[A-Za-z0-9.-]{1,255}$/.test(h)) : []), port: c.port });
 }
 return out;
 }
 const objUrl = (s, a) => { if (!ASSET.test(a)) throw bad(); const b = s.ou; return b.indexOf("<assetName>") >= 0 ? b.split("<assetName>").join(a) : b.endsWith("/") ? b + a : b + "/" + a; };
 const hopOk = (url, s) => { const g = pUrl(url); return !g || g.port !== s.port || s.hs.indexOf(g.host) < 0 ? err("unsafe_redirect") : null; }; 
 const redir = (loc, base) => { if (typeof loc !== "string" || loc.length > 2048) return null; if (loc.indexOf("https://") === 0) return loc; const b = pUrl(base); return !b || loc.indexOf("/") !== 0 ? null : "https://" + b.host + (b.port === 443 ? "" : ":" + b.port) + loc; };
 const bad = () => { throw err("catalog_invalid"); };
 const catJson = (raw) => parseThemeJson(raw.toString("utf8"), CAT_MAX);
 const catJsonOf = (raw) => { try { return catJson(raw); } catch (e) { return null; } };
 function vCat(cat, t) {
 if (!xk(cat, ["schema", "channel", "sequence", "issuedAt", "expiresAt", "themes", "packages"])) bad();
 if (cat.schema !== 1 || cat.channel !== t.channel || !isInt(cat.sequence) || cat.sequence < 1) bad();
 const future = iso(now() + 3e5);
 if (typeof cat.issuedAt !== "string" || typeof cat.expiresAt !== "string" || !ISO.test(cat.issuedAt) || !ISO.test(cat.expiresAt) || !(cat.expiresAt > cat.issuedAt) || cat.issuedAt > future) bad();
 if (!Array.isArray(cat.packages) || !Array.isArray(cat.themes)) bad();
 const te = new Map(), byKey = new Map(), seenT = new Set(), seenK = new Set(), seenA = new Set();
 for (const p of cat.packages) {
 if (!xk(p, ["id", "version", "hostApi", "deps", "format", "compression", "assetName", "compressedBytes", "compressedSha256", "rawBytes", "rawSha256"])) bad();
 const key = keyOf(p), am = ASSET.exec(String(p.assetName));
 if (!ID.test(p.id) || !VER.test(p.version) || seenK.has(key)) bad();
 seenK.add(key);
 if (!Array.isArray(p.deps) || p.deps.length > 64 || new Set(p.deps).size !== p.deps.length || !p.deps.every(pkOk)) bad();
 if (!am || am[1] !== p.rawSha256 || am[2] !== (p.compression === "br" ? "br" : "gz") || seenA.has(p.assetName)) bad();
 seenA.add(p.assetName);
 if (!HEX.test(p.rawSha256) || !HEX.test(p.compressedSha256)) bad();
 if (!isInt(p.rawBytes) || p.rawBytes < 1 || !isInt(p.compressedBytes) || p.compressedBytes < 1 || p.rawBytes > PKG_MAX || p.compressedBytes > PKG_MAX) bad();
 const fmtBad = p.format !== "iife-factory" || (p.compression !== "br" && p.compression !== "gzip"), apiBad = p.hostApi !== 1; 
 if (fmtBad || apiBad) for (const th of cat.themes) if (plain(th) && Array.isArray(th.packages) && th.packages.indexOf(key) >= 0) te.set(th.id, fmtBad ? "unsupported_format" : "unsupported_host_api");
 byKey.set(key, p);
 }
 const inst = new Set();
 for (const th of cat.themes) {
 if (!xk(th, ["id", "version", "hostApi", "entry", "packages", "name", "rawBytes", "compressedBytes"])) bad();
 if (!tidOk(th.id) || !VER.test(th.version) || seenT.has(th.id)) bad();
 seenT.add(th.id);
 if (!plain(th.name) || typeof th.name.zh !== "string" || typeof th.name.en !== "string" || Object.keys(th.name).length > 4) bad();
 if (!isInt(th.rawBytes) || th.rawBytes < 0 || !isInt(th.compressedBytes) || th.compressedBytes < 0) bad();
 if (!pkOk(th.entry) || !Array.isArray(th.packages) || new Set(th.packages).size !== th.packages.length || !th.packages.every(pkOk)) bad();
 if (th.hostApi !== 1) { te.set(th.id, "unsupported_host_api"); continue; }
 if (te.has(th.id)) continue;
 const st = new Map(), cl = [], ids = new Set();
 const visit = (k) => {
 if (st.get(k) === 1 || !byKey.has(k)) bad();
 if (st.get(k) === 2) return;
 st.set(k, 1);
 const id = k.slice(0, k.lastIndexOf("@"));
 if (ids.has(id)) bad();
 ids.add(id);
 for (const d of byKey.get(k).deps) visit(d);
 st.set(k, 2);
 cl.push(k);
 };
 visit(th.entry);
 if (th.packages.indexOf(th.entry) < 0) bad();
 const cs = new Set(cl);
 if (cs.size !== th.packages.length || !th.packages.every((k) => cs.has(k))) bad();
 inst.add(th.id);
 }
 return { byKey, inst, te };
 }
 const ls = (sub) => { try { return fs.readdirSync(path.join(assetsRoot, sub)); } catch (e) { return []; } };
 

 const lsStrict = (sub) => { try { return { list: fs.readdirSync(path.join(assetsRoot, sub)), error: null }; } catch (e) { return { list: [], error: e && e.code !== "ENOENT" ? e.code || "io_error" : null }; } };
  
 const cats = () => {
 const dir = lsStrict("catalog");
 if (dir.error) throw err("io_error");
 const names = dir.list;
 const out = [], bad = [], unreadable = [];   
 for (const name of names) {
 const m = /^([0-9]{1,9})\.json$/.exec(name);
 if (!m) continue;
 let bytes = null;
 try { bytes = fs.readFileSync(path.join(assetsRoot, "catalog", name)); } catch (e) { if (isIo(e)) unreadable.push(Number(m[1])); continue; }
 const dg = sha(bytes), e = catOf(dg, bytes);
 if (e.cat && e.cat.sequence === Number(m[1]) && e.st) out.push({ sequence: Number(m[1]), digest: dg, bytes, cat: e.cat, st: e.st });
 else bad.push(Number(m[1]));
 }
 out.sort((a, b) => a.sequence - b.sequence);
 out.bad = bad; out.unreadable = unreadable;
  
 out.blind = unreadable.some((q) => !out.length || q > out[out.length - 1].sequence);
 return out;
 };
 const topCat = () => { let h; try { h = cats(); } catch (e) { return null; } return h.length ? h[h.length - 1] : null; };
 



 const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"), catExpired = (cat) => cat.expiresAt < iso(now());
 


 const catMem = new Map();
 function catOf(digest, bytes) {
 let e = catMem.get(digest);
 if (!e) { if (catMem.size >= 8) catMem.delete(catMem.keys().next().value); e = { cat: catJsonOf(bytes), st: undefined }; catMem.set(digest, e); }
 if (e.st === undefined) e.st = e.cat ? vCatSt(e.cat) : false;
 return e;
 }
 

 const vCatSt = (cat) => { try { return vCat(cat, trustOk() ? themeTrust.trust : { channel: cat.channel }); } catch (e) { return false; } };
 




 const lockJson = (raw) => parseThemeJson(raw.toString("utf8"), LOCK_MAX), parseLock = (raw) => { try { const lock = lockJson(raw); return plain(lock) && TC.validateLock(lock) ? lock : null; } catch (e) { return null; } };
 

 const fileState = (abs) => { try { fs.lstatSync(abs); return "present"; } catch (e) { return e && e.code === "ENOENT" ? "missing" : "unknown"; } };
 function readLock(name) {
 try {
 const abs = path.join(assetsRoot, "locks", name), lst = fs.lstatSync(abs);
 if (!lst.isFile() || lst.isSymbolicLink() || lst.size > LOCK_MAX) return null;
 const lock = parseLock(fs.readFileSync(abs));
 return lock && lock.digest === name.slice(0, -5) ? lock : null;
 } catch (e) { return null; }
 }
  
 function restoreLock(lock) {
 if (!TC.validateLock(lock)) return null;
 schScan = null;   
 try { wAtom(lP(lock.digest), JSON.stringify(lock)); } catch (e) { return null; }
 schKey = null;
 return readLock(lock.digest + ".json");
 }
 const docLocks = (doc) => (doc && plain(doc.locks) ? doc.locks : {});
 const docPrevLocks = (doc) => (doc && plain(doc.previousLocks) ? doc.previousLocks : {});
 const lockOf = (doc, tid) => (doc && plain(doc.locks) && Object.prototype.hasOwnProperty.call(doc.locks, tid) ? doc.locks[tid] : null);
 const prevLockOf = (doc, tid) => (doc && plain(doc.previousLocks) && Object.prototype.hasOwnProperty.call(doc.previousLocks, tid) ? doc.previousLocks[tid] : null);
 const allDocLocks = (doc) => Object.values(docLocks(doc));
 const allDocPrevLocks = (doc) => Object.values(docPrevLocks(doc));
 const activeDigestSet = (doc) => new Set(allDocLocks(doc).map((l) => l && l.digest).filter(Boolean));
 const eachLoaded = (fn) => { loaded.forEach((m) => { if (m && typeof m.forEach === "function") m.forEach((l) => fn(l)); else if (m && m.digest) fn(m); }); };
 const loadedSize = () => { let n = 0; loaded.forEach((m) => { n += m && typeof m.forEach === "function" ? m.size : 1; }); return n; };
 const setLoaded = (wcId, lock) => { let m = loaded.get(wcId); if (!(m instanceof Map)) { m = new Map(); loaded.set(wcId, m); } m.set(lock.themeId, lock); };
 function trustedLocks() {
 const out = [], got = rawDoc();
 if (got.ok) { for (const l of allDocLocks(got.doc)) out.push(l); for (const l of allDocPrevLocks(got.doc)) out.push(l); }
 eachLoaded((l) => out.push(l));
 ops.forEach((o) => out.push(o.lock));
 return out;
 }
 let lockRepairs = 0;   
 




 let docOk;   
 var schScan = null;   
 const badTried = new Map(), badWho = new Map();   
 function scanLocks() {
 const out = [], bad = [], repairs = [];   
 lockRepairs = 0;
  
 let srcSig = null;
 const sourceSig = () => {
 if (srcSig === null) srcSig = String(docOk) + "|" + ls("catalog").sort().map((name) => { try { const l = fs.lstatSync(path.join(assetsRoot, "catalog", name)); return name + "@" + l.size + ":" + l.mtimeMs; } catch (e) { return name + "@-"; } }).join(",");
 return srcSig;
 };
 let scanCats = null;   
 const repaired = () => { schKey = null; };   
 const triedKey = (abs, name) => { try { const l = fs.lstatSync(abs); return name + ":" + l.size + ":" + l.mtimeMs; } catch (e) { return name + "::"; } };
 

 if (schScan) { const st = schScan; schScan = null; return st; }   
 const dir = lsStrict("locks");
 if (dir.error) { lockRepairs = 0; return { ok: [], bad: [], repairs, error: dir.error }; }   
 for (const name of dir.list) {
 if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
 const digest = name.slice(0, -5), abs = path.join(assetsRoot, "locks", name);
 let raw = null, lock = null, fixed = null, ioErr = null;
 try {
 const lst = fs.lstatSync(abs);
 if (lst.isDirectory()) continue;   
 if (lst.isSymbolicLink() || !lst.isFile()) ioErr = "irregular";   
 else if (lst.size > LOCK_MAX) ioErr = "oversize";
 else raw = fs.readFileSync(abs);
 } catch (e) { if (e && e.code === "ENOENT") continue; ioErr = (e && e.code) || "io_error"; }   
 if (raw !== null) lock = parseLock(raw);
 if (lock && lock.digest === digest) { out.push(lock); badWho.delete(name); if (unreadNames && unreadNames.has(name)) clearUnreadable(name); continue; }   
 if (!lock && raw === null && ioErr && ioErr !== "irregular" && ioErr !== "oversize") {   
 

 const tw = trustedLocks().find((l) => l && l.digest === digest) || null;
 if (tw && !badTried.has(triedKey(abs, name) + "|" + sourceSig())) { lockRepairs++; fixed = restoreLock(tw); if (fixed) { repairs.push(fixed.digest); repaired(); } else badTried.set(triedKey(abs, name) + "|" + sourceSig(), true); }
 if (fixed) out.push(fixed);
 else { const who = badWho.get(name); noteUnreadable(name); bad.push(Object.assign({ name, digest, full: false, keep: [] }, who || {}, { themeId: tw ? tw.themeId : who && who.themeId, unreadable: true, reason: ioErr })); }
 continue;
 }
 if (lock) {   
 try { lockRepairs++; if (readLock(lock.digest + ".json")) fs.unlinkSync(abs); else fs.renameSync(abs, lP(lock.digest)); fixed = readLock(lock.digest + ".json"); repaired(); } catch (e) {}   
 if (fixed) { repairs.push(fixed.digest); badWho.delete(name); const i = bad.findIndex((b) => b.digest === lock.digest); if (i >= 0) bad.splice(i, 1); }   
 } else if (!(raw === null || badTried.has(triedKey(abs, name) + "|" + sourceSig()))) {   
 let cand = trustedLocks().find((l) => l && l.digest === digest) || null;
 if (!cand) { if (!scanCats) { try { scanCats = cats(); } catch (e) { scanCats = []; } } for (const c of scanCats) { for (const th of Array.isArray(c.cat.themes) ? c.cat.themes : []) { if (!plain(th)) continue; try { const l = mkLock(c.cat, c.bytes, th); if (l.digest === digest) { cand = l; break; } } catch (e) {} } if (cand) break; } }   
 if (cand) { badWho.set(name, { themeId: cand.themeId, ident: ident(cand) }); fixed = restoreLock(cand); if (fixed) { lockRepairs++; repairs.push(fixed.digest); badWho.delete(name); repaired(); } }
 if (!fixed) { srcSig = null; badTried.set(triedKey(abs, name) + "|" + sourceSig(), true); }   
 }
 if (fixed) out.push(fixed);
 else { let full = false; try { full = !!(raw && Array.isArray(lockJson(raw).packages)); } catch (e) {} bad.push(Object.assign({ name, digest, full, keep: raw ? raw.toString("latin1").match(/[0-9a-f]{64}/g) || [] : [] }, badWho.get(name) || {},
 { unreadable: !!(ioErr && ioErr !== "irregular" && ioErr !== "oversize"), reason: ioErr || null })); }   
 }
  
 const live = new Set(dir.list);
 for (const k of badWho.keys()) if (!live.has(k)) badWho.delete(k);
 for (const k of badTried.keys()) if (!live.has(k.slice(0, k.indexOf(":")))) badTried.delete(k);
 return { ok: out, bad, repairs, error: null };
 }
 const locks = () => scanLocks().ok;
 const locksWith = (t, files) => (files || locks()).filter((l) => l.themeId === t).sort((a, b) => b.catalogSequence - a.catalogSequence);
 function accept(raw) {
 if (!trustOk()) return fail("channel_unconfigured");
 const cat = catJsonOf(raw);
 if (!cat) return fail("catalog_invalid");
 let st;
 try { st = vCat(cat, themeTrust.trust); } catch (e) { return fail(e.code || "catalog_invalid"); }
 const known = new Map();
 const rec = (k, d) => { if (known.has(k) && known.get(k) !== d) throw err("version_conflict"); known.set(k, d); };
 let hist;
 try { hist = cats(); } catch (e) { return fail("io_error"); }   
 try {
 for (const s of hist) for (const p of s.cat.packages) rec(keyOf(p), p.rawSha256);
 for (const l of scanLocks().ok) for (const p of l.packages) rec(keyOf(p), p.rawSha256);
 for (const p of cat.packages) rec(keyOf(p), p.rawSha256);
 } catch (e) { return fail(e.code || "version_conflict"); }
 const digest = sha(raw), top = hist.length ? hist[hist.length - 1] : null;
 let replayed = false, idem = false;
 if (top) { if (cat.sequence < top.sequence) replayed = true; else if (cat.sequence === top.sequence) { if (top.digest === digest) idem = true; else replayed = true; } }
 const expired = catExpired(cat);
 if (!replayed && !idem) { try { wAtom(eP(cat.sequence), raw); } catch (e) { return fail(fsErr(e)); } }
 return { ok: true, cat, raw, byKey: st.byKey, inst: st.inst, te: st.te, digest, sequence: cat.sequence, replayed, expired };
 }
 


 


 const IO_FAULT = err("io_error");
 function objRead(p) {
 try {
 const f = oP(p.rawSha256), lst = fs.lstatSync(f);
 if (!lst.isFile() || lst.isSymbolicLink() || lst.size !== p.rawBytes) return null;
 const buf = fs.readFileSync(f);
 return buf.length === p.rawBytes && sha(buf) === p.rawSha256 ? buf : null;
 } catch (e) { if (isIo(e)) throw IO_FAULT; return null; }
 }
 const objOk = (p) => objRead(p) !== null;
 const catLoad = (seq) => { let raw; try { raw = fs.readFileSync(eP(seq)); } catch (e) { if (isIo(e)) throw IO_FAULT; throw e; } const dg = sha(raw); return { raw, digest: dg, cat: catOf(dg, raw).cat }; };
 


 

 function chain(lock, bufs, allowCreate) {
 const no = () => ({ error: "integrity_failed" });
 try {
 if (!TC.validateLock(lock)) return no();
 if (!readLock(lock.digest + ".json")) { const st0 = fileState(lP(lock.digest)); if (!allowCreate && st0 === "missing") return no(); if (!restoreLock(lock)) return no(); }   
 const out = bufs || new Map();
 for (const p of lock.packages) if (!out.has(p.rawSha256)) { const b = objRead(p); if (!b) return no(); out.set(p.rawSha256, b); }
 let e;
 try { e = catLoad(lock.catalogSequence); } catch (e2) { if (e2 === IO_FAULT) return { error: "io_error" }; return no(); }
 if (e.digest !== lock.catalogDigest) return no();
 const theme = Array.isArray(e.cat.themes) ? e.cat.themes.find((x) => plain(x) && x.id === lock.themeId && x.version === lock.version) : null;
 if (!theme || theme.hostApi !== lock.hostApi) return no();
 const closure = topo(e.cat, theme);
 if (closure.length !== lock.packages.length || !lock.packages.every((p) => closure.indexOf(keyOf(p)) >= 0)) return no();
 for (const p of lock.packages) {
 const cp = Array.isArray(e.cat.packages) ? e.cat.packages.find((x) => plain(x) && keyOf(x) === keyOf(p)) : null;
 if (!cp || cp.rawSha256 !== p.rawSha256 || cp.rawBytes !== p.rawBytes) return no();
 }
 return { ok: true, cat: e.cat, theme, bufs: out };
 } catch (e3) { return e3 === IO_FAULT ? { error: "io_error" } : no(); }
 }
 



 const FAIL_TTL = 7 * 86400e3, FAIL_BACKOFF = [600e3, 3600e3, 86400e3], SYNC_BACKOFF = [30e3, 120e3, 600e3, 3600e3], VERSION_FAULTS = ["init_failed", "integrity_failed"];
 let healthMem = null, healthSig = null, healthHash = null;   
 





 const hSig = () => { try { const st = fs.lstatSync(hP()); return st.mtimeMs + ":" + st.size; } catch (e) { return "none"; } };
 const diskHealth = () => { try { return fs.readFileSync(hP()); } catch (e) { if (e && e.code === "ENOENT") return null; throw e; } };   
 const healthSync = (exact) => {
 if (!healthMem) return;
 let same = false;
 try { same = exact ? sha(diskHealth() || Buffer.alloc(0)) === healthHash : hSig() === healthSig; } catch (e) { same = false; }   
 if (same) return;
 let state = "ok", raw = null;   
 try { raw = diskHealth(); if (raw !== null) parseThemeJson(raw.toString("utf8"), 65536); } catch (e) { state = e && e.code && e.code !== "ENOENT" ? "io" : (e && e.code === "ENOENT" ? "ok" : "corrupt"); }
 

 if (state === "corrupt" || (state === "ok" && raw === null && !draining && healthHash !== sha(""))) { healthWrite(); return; }   
 healthMem = null;
 };
 const hP = () => path.join(assetsRoot, "health.json");
  
 const HEALTH_MAX = 64, capOrder = (e) => (e && isInt(e.k) ? e.k : (e && e.at) || 0), healthCap = (h) => { for (const k of ["failed", "held", "good", "unread"]) { if (!plain(h[k])) continue; const m = h[k], ks = Object.keys(m); if (ks.length > HEALTH_MAX) ks.sort((a, b) => capOrder(m[a]) - capOrder(m[b])).slice(0, ks.length - HEALTH_MAX).forEach((d) => { delete m[d]; }); } };   
 const KEEP_ALL = "*";   
 let healthUnreadable = false, unreadNames = null, corruptKeep = null;   
 

 const nextK = (h) => { let n = isInt(h.n) ? h.n : 0; for (const d of Object.keys(h.good)) if (plain(h.good[d]) && isInt(h.good[d].k) && h.good[d].k > n) n = h.good[d].k; h.n = n + 1; return h.n; };   
 const healthMut = [];   
 function healthRead() {
 if (healthMem) return healthMem;
 let h = null, ioErr = false, corrupt = false, raw = null;
 try { raw = diskHealth(); h = raw === null ? null : parseThemeJson(raw.toString("utf8"), 65536); } catch (e) { if (e && e.code && e.code !== "ENOENT") ioErr = true; else if (!(e && e.code === "ENOENT")) corrupt = true; }   
 if (ioErr) { healthUnreadable = true; return { failed: {}, held: {}, sync: {}, good: {}, unread: {} }; }   
 healthUnreadable = false;
 healthSig = hSig(); healthHash = sha(raw || Buffer.alloc(0));
 

 if (corrupt && !corruptKeep) { const d = lsStrict("locks"); corruptKeep = new Set(d.error ? [KEEP_ALL] : d.list.filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).map((n) => n.slice(0, -5))); }   
 healthMem = { failed: plain(h) && plain(h.failed) ? h.failed : {}, held: plain(h) && plain(h.held) ? h.held : {}, sync: plain(h) && plain(h.sync) ? h.sync : {}, good: {}, unread: {} };
 const hg = plain(h) && plain(h.good) ? h.good : null;   
 if (hg) for (const d of Object.keys(hg)) if (plain(hg[d]) && isInt(hg[d].at)) healthMem.good[d] = { at: hg[d].at, k: isInt(hg[d].k) ? hg[d].k : 0 };
 healthMem.n = plain(h) && isInt(h.n) ? h.n : 0;   
 const hu = plain(h) && plain(h.unread) ? h.unread : null;   
 if (hu) for (const k of Object.keys(hu)) if (plain(hu[k]) && isInt(hu[k].at)) healthMem.unread[k] = { at: hu[k].at };
  
 const hsn = plain(h) && plain(h.snap) && str(h.snap.themeId) && (h.snap.outcome === "restored" || h.snap.outcome === "kept") && isInt(h.snap.at) ? { themeId: String(h.snap.themeId).slice(0, 64), outcome: h.snap.outcome, reason: h.snap.reason === "invalid" || h.snap.reason === "edited" ? h.snap.reason : null, at: h.snap.at } : null;
 healthMem.snap = hsn;
 

 if (healthMut.length) { for (const g of healthMut.splice(0)) { try { g(healthMem); } catch (e) {} } healthWrite(); }
 unreadNames = new Set(Object.keys(healthMem.unread));
 return healthMem;
 }
  
 function healthApply(fn) {
 healthSync(true);
 const h = healthRead();
 if (healthUnreadable) { healthMut.push(fn); return; }
 if (fn(h) === false) return;
 healthWrite();
 }
 function healthWrite() {
 const h = healthRead(); if (healthUnreadable) return;   
 const empty = !Object.keys(h.failed).length && !Object.keys(h.held).length && !Object.keys(h.good).length && !Object.keys(h.unread || {}).length && !Object.keys(h.sync).length && !h.snap;
 let text = null, written = false;
 try { if (empty) { fs.unlinkSync(hP()); text = ""; } else { const out = { schema: 1, failed: h.failed, held: h.held, good: h.good, sync: h.sync, unread: h.unread || {} }; if (h.n > 0) out.n = h.n; if (h.snap) out.snap = h.snap; text = JSON.stringify(out); wAtom(hP(), text); } written = true; } catch (e) {}   
 if (written) { healthSig = hSig(); healthHash = sha(text); }   

 }
 



 const closureKey = (lock) => lock.packages.map((p) => keyOf(p) + ":" + p.rawSha256).sort().join("\n");
 const catClosureKey = (cat, theme, keys) => { const by = keys || keyMap(cat.packages); return theme.packages.map((k) => k + ":" + (by.get(k) || { rawSha256: "?" }).rawSha256).sort().join("\n"); };
 const themeIdent = (cat, theme, keys) => theme.id + "@" + theme.version + ":" + sha(catClosureKey(cat, theme, keys)).slice(0, 32);
 

 const hasUpdate = (theme, cat, keys, run) => !run || newer(theme.version, run.version) || (theme.version === run.version && catClosureKey(cat, theme, keys) !== closureKey(run));
 

 const identMem = new Map();
 const ident = (lock) => {
 if (!lock || !Array.isArray(lock.packages)) return null;
 const keyed = !!(str(lock.digest) && HEX.test(lock.digest));
 if (keyed) { const d = identMem.get(lock.digest); if (d !== undefined) return d; }
 const d = lock.packages.some((p) => p.id === lock.themeId) ? lock.themeId + "@" + lock.version + ":" + sha(closureKey(lock)).slice(0, 32) : lock.themeId + "@" + lock.version + ":" + lock.digest;
 if (keyed) { if (identMem.size >= 512) identMem.clear(); identMem.set(lock.digest, d); }
 return d;
 };
 const failedNow = (d) => { const f = healthRead().failed[d]; return !!f && VERSION_FAULTS.indexOf(f.error) >= 0 && isInt(f.at) && f.at <= now() && now() - f.at < FAIL_TTL; };   
 const cooling = (d) => { const f = healthRead().failed[d]; return !!f && failedNow(d) && now() - f.at < FAIL_BACKOFF[Math.min(f.count || 1, FAIL_BACKOFF.length) - 1]; };
 const heldNow = (d) => !!healthRead().held[d];
 const markFailed = (d, error) => { if (!d) return; healthApply((h) => { const prev = h.failed[d] || {}; h.failed[d] = { error, count: (prev.count || 0) + 1, at: now() }; healthCap(h); }); },
 clearFailed = (d) => { if (!d) return; healthApply((h) => { if (!h.failed[d]) return false; delete h.failed[d]; }); };
 

 const markRan = (d) => { if (!d) return; healthApply((h) => { h.good[d] = { at: now(), k: nextK(h) }; healthCap(h); }); },
 markGood = (d) => { if (!d) return; healthApply((h) => { delete h.failed[d]; delete h.held[d]; h.good[d] = { at: now(), k: nextK(h) }; healthCap(h); }); },
 markHeld = (d) => { if (!d) return; healthApply((h) => { if (h.held[d]) return false; h.held[d] = { at: now() }; healthCap(h); }); };
 

 const ranAt = (d, doc) => { const g = d ? healthRead().good[d] : null; if (g) return isInt(g.k) ? g.k : g.at; return doc && d && (allDocLocks(doc).some((l) => ident(l) === d) || allDocPrevLocks(doc).some((l) => ident(l) === d)) ? 0 : null; };
 


 const noteUnreadable = (name) => { if (!unreadNames) unreadNames = new Set(); if (unreadNames.has(name)) return; unreadNames.add(name); healthApply((h) => { if (!plain(h.unread)) h.unread = {}; if (h.unread[name]) return false; h.unread[name] = { at: now() }; healthCap(h); }); };
 const clearUnreadable = (name) => { if (!unreadNames || !unreadNames.has(name)) return; healthApply((h) => { if (!h.unread || !h.unread[name]) { unreadNames.delete(name); return false; } delete h.unread[name]; unreadNames.delete(name); }); };   
 



 function healthPrune(doc, files, top, names, sure) {
 const h = healthRead(), live = new Set((files || []).map(ident)); if (healthUnreadable) return;   
 names = names || new Set(files.map((l) => l.digest + ".json"));   
 if (doc) { for (const l of allDocLocks(doc)) live.add(ident(l)); for (const l of allDocPrevLocks(doc)) live.add(ident(l)); }
 const published = new Set();
 if (top && top.cat && Array.isArray(top.cat.themes)) { const keys = keyMap(top.cat.packages); for (const th of top.cat.themes) { if (!plain(th)) continue; try { published.add(themeIdent(top.cat, th, keys)); } catch (e) {} } }
 let changed = false;
 for (const d of Object.keys(h.failed)) if (!live.has(d) && sure && !published.has(d)) { delete h.failed[d]; changed = true; }
 for (const d of Object.keys(h.held)) if (!live.has(d)) { delete h.held[d]; changed = true; }
 for (const d of Object.keys(h.good)) if (!live.has(d)) { delete h.good[d]; changed = true; }
 if (h.unread) { for (const k of Object.keys(h.unread)) if (!names.has(k)) { delete h.unread[k]; changed = true; } unreadNames = new Set(Object.keys(h.unread)); }
 if (changed) healthWrite();
 }
 









 function classify(t, doc, files) {
 const byId = new Map();
 for (const l of files) {
 if (l.themeId !== t) continue;   
 const d = ident(l);
 if (!d) continue;
 let v = byId.get(d);
 if (!v) byId.set(d, v = { ident: d, version: l.version, top: l, failed: false, held: false, ran: null });
 if (l.catalogSequence > v.top.catalogSequence) v.top = l;
 }
 const bySeq = [...byId.values()].sort((a, b) => b.top.catalogSequence - a.top.catalogSequence);
 let healthy = null;
 for (const v of bySeq) { v.failed = failedNow(v.ident); v.held = heldNow(v.ident); v.ran = ranAt(v.ident, doc); if (v.ran !== null && (!healthy || v.ran > healthy.ran)) healthy = v; }
 const rank = (v) => v.held ? 0 : !v.failed ? 3 : v.ran !== null ? 2 : 1;
 const versions = bySeq.slice().sort((a, b) => rank(b) - rank(a));   
 const active = lockOf(doc, t);
 return { active, previous: prevLockOf(doc, t), versions, bySeq, newest: bySeq.length ? bySeq[0].top : null,
 selected: active || (versions.length ? versions[0].top : null), healthy: healthy ? healthy.top : null };
 }
 const pickLock = (doc, t, files) => classify(t, doc, files || locks()).selected;
 const groupBy = (files) => { const m = new Map(); for (const l of files) { if (!m.has(l.themeId)) m.set(l.themeId, []); m.get(l.themeId).push(l); } return m; };   
 const keyMap = (list) => { const m = new Map(); for (const p of list) m.set(keyOf(p), p); return m; }, catByKey = (lock) => keyMap(catLoad(lock.catalogSequence).cat.packages);
 function topo(cat, theme) {
 const byKey = keyMap(cat.packages), done = new Set(), mark = new Set(), out = [];
 const visit = (k) => {
 if (done.has(k)) return;
 if (mark.has(k) || !byKey.has(k)) throw err("catalog_invalid");
 mark.add(k);
 for (const d of byKey.get(k).deps) visit(d);
 mark.delete(k);
 done.add(k);
 out.push(k);
 };
 visit(theme.entry);
 return out;
 }
 const mkLock = (cat, raw, theme) => {
 const lock = { schema: 1, themeId: theme.id, version: theme.version, hostApi: theme.hostApi, catalogSequence: cat.sequence, catalogDigest: sha(raw),
 packages: topo(cat, theme).map((k) => { const p = cat.packages.find((x) => keyOf(x) === k); return { id: p.id, version: p.version, rawSha256: p.rawSha256, rawBytes: p.rawBytes }; }) };
 lock.digest = TC.lockDigest(lock);
 return lock;
 };
 const netErr = (c) => c === "offline" || c === "not_found" || c === "timeout" || c === "ECONNRESET";
 const HEADERS = { "user-agent": UA, "accept-encoding": "identity" }; 
 function race(p, ms, onTimeout) {
 return new Promise((resolve, reject) => {
 let done = false;
 const t = opTimeout(() => { if (!done) { done = true; try { onTimeout && onTimeout(); } catch (e) {} reject(err("timeout")); } }, ms);
 Promise.resolve(p).then((v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } }, (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
 });
 }
 


 const netFail = (e) => err(e && (e.code === "ECONNRESET" || /aborted|socket hang up/i.test(String(e.message))) ? "ECONNRESET" : e && e.code === "timeout" ? "timeout" : "offline");
 function httpsReq(o) {
 return new Promise((resolve, reject) => {
 let u;
 try { u = new URL(String(o.url)); if (u.protocol !== "https:" || u.username || u.password) throw 0; } catch (e) { reject(err("unsafe_redirect")); return; }
 if (!https || typeof https.request !== "function") { reject(err("offline")); return; }
 let done = false, killed = null;
 const kill = () => { killed = "timeout"; try { req.destroy(new Error("timeout")); } catch (e) {} };
 const req = https.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: "GET", headers: o.headers, agent: false }, (res) => {
 if (done) { res.destroy(); return; }
 const it = res[Symbol.asyncIterator]();
 done = true;
 resolve({ status: res.statusCode, headers: res.headers,
  
 read: () => it.next().then((x) => { if (x.done) { if (killed) throw err(killed); if (!res.complete) throw err("ECONNRESET"); return null; } return x.value; }, (e) => { throw err(killed || netFail(e).code); }),
 abort: () => { try { res.destroy(); req.destroy(); } catch (e) {} } });
 });
 const total = setTimeout(kill, TOTAL_MS);   
 if (total.unref) total.unref();
 req.on("close", () => clearTimeout(total));
 req.on("error", (e) => { if (!done) { done = true; reject(killed ? err(killed) : netFail(e)); } });
 req.setTimeout(CONN_MS, kill);   
 req.end();
 });
 }
 const treq = (o) => (transport && typeof transport.request === "function" ? Promise.resolve(transport.request(o)) : httpsReq(o));
 async function open(s, url, fl) {
 for (let hop = 0; ; hop++) {
 const badHop = hopOk(url, s);
 if (badHop) throw badHop;
 if (hop > HOPS) throw err("unsafe_redirect");
 const res = await race(treq({ url, headers: HEADERS }), TOTAL_MS, fl ? () => { try { fl.abortCurrent(); } catch (e) {} } : null);
 if (!res || typeof res.read !== "function") throw err("offline");
 if (fl) { fl.current = res; if (fl.aborted) { try { res.abort(); } catch (e) {} throw err("cancelled"); } }   
 const st = Number(res.status) || 0;
 if (st >= 300 && st < 400 && res.headers && res.headers.location) {
 if (fl) fl.current = null;
 try { res.abort(); } catch (e) {}   
 const next = redir(res.headers.location, url);
 if (!next) throw err("unsafe_redirect");
 url = next;
 continue;
 }
 if (st === 200) return res;
 try { res.abort(); } catch (e) {}
 if (st >= 500 || st === 429) throw err("offline");
 throw err("not_found");
 }
 }
 async function dl1(s, cp, fl, onDelta) {
 let url = objUrl(s, cp.assetName);
 for (;;) {
 const res = await open(s, url, fl);
 const cl = res.headers && res.headers["content-length"] !== undefined ? Number(res.headers["content-length"]) : null;
 if (cl !== null && Number.isFinite(cl) && cl !== cp.compressedBytes) throw corrupt();
 const tmp = path.join(stg(), rid(8) + ".part");
 let got = 0, first = true;
 const hash = crypto.createHash("sha256");
 try {
 fs.mkdirSync(stg(), { recursive: true, mode: 448 });
 for (;;) {
 if (fl.aborted) throw err("cancelled");
 const chunk = await res.read();
 if (chunk === null || chunk === undefined) break;
 got += chunk.length;
 if (got > cp.compressedBytes) { try { res.abort(); } catch (e) {} throw err("too_large"); }
 hash.update(chunk);
 if (first) { fs.writeFileSync(tmp, chunk, { mode: 384 }); first = false; } else fs.appendFileSync(tmp, chunk);
 if (onDelta) { try { onDelta(got); } catch (e) {} }
 }
 if (first) fs.writeFileSync(tmp, Buffer.alloc(0), { mode: 384 });
 } catch (e) {
 try { fs.unlinkSync(tmp); } catch (e2) {}
 if (e && (e.code === "ENOSPC" || e.code === "EBUSY" || e.code === "ETXTBSY")) throw err(fsErr(e));
 throw e;
 }
 fl.current = null;
 if (got !== cp.compressedBytes || hash.digest("hex") !== cp.compressedSha256) { try { fs.unlinkSync(tmp); } catch (e) {} throw corrupt(); }
 let rawBuf;
 try {
 const packed = fs.readFileSync(tmp);
 rawBuf = cp.compression === "br" ? zlib.brotliDecompressSync(packed, { maxOutputLength: cp.rawBytes }) : zlib.gunzipSync(packed, { maxOutputLength: cp.rawBytes });
 } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) {} throw err("too_large"); }
 try { fs.unlinkSync(tmp); } catch (e) {}
 if (rawBuf.length !== cp.rawBytes || sha(rawBuf) !== cp.rawSha256) throw corrupt();
 try { wAtom(oP(cp.rawSha256), rawBuf); } catch (e) { throw err(fsErr(e)); }   
 return rawBuf;   
 }
 }
 async function retries(s, cp, fl, onDelta) {
 for (let a = 0; ; a++) {
 try { return await dl1(s, cp, fl, onDelta); }
 catch (e) {
 const code = (e && e.code) || "offline";
 if (code === "cancelled" || fl.aborted) throw err("cancelled");
 if (!netErr(code) || a >= RETRY.length) throw e;
 await delay(RETRY[a]); 
 if (fl.aborted) throw err("cancelled");
 }
 }
 }
 const mkFlight = (key) => ({ key, waiters: new Set(), aborted: false, settled: false, current: null, promise: null, listeners: new Set(),
 abortCurrent() { try { if (this.current && typeof this.current.abort === "function") this.current.abort(); } catch (e) {} }, abort() { this.aborted = true; this.abortCurrent(); } });
 async function runFlight(fl, cp, onDelta) {
 const sources = srcs();
 if (!sources.length) throw err("channel_unconfigured", "channel closed");
 let last = null;
 for (const s of sources) {
 try { return await retries(s, cp, fl, onDelta); }
 catch (e) {
 if ((e && e.code) === "cancelled" || fl.aborted) throw err("cancelled");
 if (!netErr((e && e.code) || "")) throw e;
 last = e;
 }
 }
 if (last && last.code === "ECONNRESET") throw err("offline"); 
 throw last || err("offline");
 }
 async function dlShared(op, cp, base) {
 const key = cp.compressedSha256;
 let fl = flights.get(key);
 if (fl && fl.settled) { flights.delete(key); fl = null; } 
 if (!fl) {
 fl = mkFlight(key);
 flights.set(key, fl);
 fl.promise = runFlight(fl, cp, (n) => { for (const fn of fl.listeners) fn(n); }).finally(() => { if (flights.get(key) === fl) flights.delete(key); }); 
 }
 fl.waiters.add(op.id);
 op.flights.add(fl);
 const ln = (n) => { op.rcv = Math.min(op.tot, Math.max(op.rcv, base + n)); progress(op); };
 fl.listeners.add(ln);
 

 let off = null;
 const own = new Promise((_, reject) => { off = () => reject(err("cancelled")); op.cxs.add(off); });   
 try {
 const got = await Promise.race([fl.promise, own]); 
 op.tr += cp.compressedBytes;
 if (got && op.bufs) op.bufs.set(cp.rawSha256, got);   
 } catch (e) {
 if ((e && e.code) === "cancelled" && !op.cx) throw err("offline");
 throw e;
 } finally {
 op.cxs.delete(off);
 fl.listeners.delete(ln);
 fl.waiters.delete(op.id);
 op.flights.delete(fl);
 if (!fl.waiters.size && !fl.settled) { fl.settled = true; fl.abort(); } 
 }
 }
 function plan(op, lock, byKey) {
 const missing = [];
 let cached = 0;
 for (const p of lock.packages) { const b = objRead(p); if (!b) missing.push(p); else { op.bufs.set(p.rawSha256, b); cached += p.rawBytes; } }   
 op.tot = missing.reduce((n, p) => n + cbOf(byKey, p), 0);
 op.cached = cached; 
 op.rcv = 0;
 return missing;
 }
 function spaceOk(missing, byKey) { 

 try {
 let dir = assetsRoot;
 for (; !fs.existsSync(dir) && path.dirname(dir) !== dir; dir = path.dirname(dir));
 const st = fs.statfsSync(dir);
 return st.bsize * st.bavail >= 16777216 + missing.reduce((n, p) => n + p.rawBytes + cbOf(byKey, p), 0);
 } catch (e) { return true; }
 }
 async function dlMissing(op, missing, byKey) {
 if (!missing.length) return;
 if (!spaceOk(missing, byKey)) {   
 try { const got = getDoc(); if (got.ok) gc(got.doc); else sweep(); } catch (e) {}   
 if (!spaceOk(missing, byKey)) throw err("no_space");
 }
 const px = [];
 let acc = 0;
 for (const p of missing) { px.push(acc); acc += cbOf(byKey, p); }
 let cursor = 0, stopped = false;
 const worker = async () => {
 for (;;) {
 if (op.cx || stopped) throw err("cancelled");
 const i = cursor++;
 if (i >= missing.length) return;
 const cp = byKey.get(keyOf(missing[i]));
 if (!cp) throw corrupt();
 try { await dlShared(op, cp, px[i]); } catch (e) { stopped = true; throw e; }
 op.rcv = Math.min(op.tot, Math.max(op.rcv, px[i] + cp.compressedBytes));
 step(op); 
 }
 };
 await Promise.all([worker(), worker()]); 
 }
 function progress(op, patch, force) {
 if (!op.wc || (op.finished && !patch)) return;   
 const stage = patch && patch.stage ? patch.stage : op.stage, terminal = stage === "done" || stage === "failed" || stage === "cancelled", t = now();
 if (!terminal && !force && t - op.lp < PUSH_MS) return;
 op.lp = t;
 pushThemeEvent(op.wc, Object.assign({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: ++op.seq, stage, received: op.rcv, total: op.tot, cancellable: op.canc }, patch || {}));
 }
 const mkOp = (wc, req) => ({ id: rid(12), wcId: wc && wc.id, wc, themeId: req.themeId, intent: req.intent, rev: req.expectedRevision,
 lang: req.lang === "en" ? "en" : "zh", tokens: req.tokens, stage: "resolve", seq: 0, rcv: 0, tot: 0, canc: true, cx: false,
 tr: 0, cached: 0, lock: null, byKey: null, instance: null, nonce: null, token: null, error: null, detail: null, finished: false, pf: false,
 lp: 0, rdy: null, cjc: null, tt: null, dw: [], flights: new Set(), cxs: new Set(), bufs: new Map(), rep: 0, changed: false });
 



 const sawDoc = (got) => { docOk = !!(got && got.ok); return got; };   
 const rawDoc = () => sawDoc(themeStore.get());
 


 const MIG = typeof themeStore.migrate === "function" && typeof themeContract.migrateSettings === "function";
 var migSig = null, migDone = false, migAt = 0, lastIncompatSig = null;
 const getDoc = () => {
 const got = MIG ? themeStore.get(schemas()) : themeStore.get();
 var incompatSig = got.ok && Array.isArray(got.incompatible) && got.incompatible.length ? got.incompatible.join(",") : null;
 if (incompatSig && incompatSig !== lastIncompatSig) { lastIncompatSig = incompatSig; try { LOG("theme settings incompatible with installed schema (kept as-is):", incompatSig); } catch (e) {} }
   else if (!incompatSig) lastIncompatSig = null;    
 if (MIG && got.ok && got.migrated) {
 const sig = JSON.stringify(got.doc.settings);
 if (migSig !== sig || (!migDone && now() - migAt >= 5000)) {
 migSig = sig; migDone = false; migAt = now();
 void Promise.resolve(themeStore.migrate(schemas())).then((res) => {
 if (!res || !res.ok) return;
 migDone = true;
 if (res.changed !== false && res.doc) { try { cast(res.doc); } catch (e) {} }
 }, () => {});
 }
 }
 return sawDoc(got);
 };
 

 let catFlight = null;
 const pullCat = async () => {
 if (!trustOk() || !srcs().length) throw err("channel_unconfigured");
 if (!catFlight) catFlight = fCat(srcs()).finally(() => { catFlight = null; });
 const out = accept(await catFlight);
 if (out.ok && !out.replayed && !out.expired) syncRecovered();   
 return out;
 };
 const syncCooling = () => { const b = healthRead().sync; return !!b.fails && isInt(b.at) && b.at <= now() && now() - b.at < SYNC_BACKOFF[Math.min(b.fails, SYNC_BACKOFF.length) - 1]; };   
 const syncFailed = () => healthApply((h) => { h.sync = { fails: (h.sync.fails || 0) + 1, at: now() }; });
 const syncRecovered = () => healthApply((h) => { if (!h.sync.fails) return false; h.sync = {}; });
 async function resolve(op) {
 const got = getDoc();
 if (!got.ok) throw err(cfgErr(got.error));
 if (got.doc.revision !== op.rev) throw err("revision_conflict");
 

 healthRead();
 const activeL = lockOf(got.doc, op.themeId);
 if (healthUnreadable && !activeL) throw err("io_error");
 

 const scan = activeL && op.intent !== "redownload" ? null : scanLocks(), c = activeL && scan === null ? { active: activeL, selected: activeL } : classify(op.themeId, got.doc, scan.ok), have = c.selected;
 if (scan && scan.error) throw err("io_error");   
  
 const base = c.selected;
  
 const keep = async () => {
 op.lock = base;
 try { op.byKey = catByKey(base); return; } catch (e) { if (e === IO_FAULT) throw e; }   
 let accepted = null, pullErr = null;
 try { accepted = await pullCat(); } catch (e) { pullErr = e; }
 if (accepted && accepted.ok) { try { op.byKey = catByKey(base); return; } catch (e) { if (e === IO_FAULT) throw e; } }
 

 const same = (a, b) => a.length === b.length && a.every((p) => b.some((q) => keyOf(q) === keyOf(p) && q.rawSha256 === p.rawSha256 && q.rawBytes === p.rawBytes));
 const histSame = cats();
 for (const c of histSame.slice().reverse()) {
 const th = c.cat.themes.find((x) => plain(x) && x.id === base.themeId && x.version === base.version);
 if (!th) continue;
 let l = null;
 try { l = mkLock(c.cat, c.bytes, th); } catch (e) { continue; }
 if (l.catalogSequence !== base.catalogSequence && same(l.packages, base.packages)) { op.lock = l; op.byKey = keyMap(c.cat.packages); op.relock = true; return; }
 }
 if (histSame.unreadable.length) throw IO_FAULT;   
 

 if (op.intent === "redownload" && accepted && accepted.ok && accepted.inst.has(op.themeId)) {
 const th0 = accepted.cat.themes.find((x) => plain(x) && x.id === op.themeId);
 

 if (heldNow(themeIdent(accepted.cat, th0, accepted.byKey))) throw err("rolled_back");
 op.lock = mkLock(accepted.cat, accepted.raw, th0); op.byKey = accepted.byKey; op.relock = true; return;
 }
 if (pullErr && netErr(pullErr.code)) throw pullErr;
 throw corrupt();
 };
 if (op.intent === "redownload") {
 if (!base) {
  
 let histRd; try { histRd = cats(); } catch (e) { throw err("io_error"); }
 if (histRd.blind) throw err("io_error");   
 const top = histRd.length ? histRd[histRd.length - 1] : null, th = top ? top.cat.themes.find((x) => plain(x) && x.id === op.themeId) : null, st0 = top ? top.st : null;
 if (!top || catExpired(top.cat) || !th || !st0 || !st0.inst.has(op.themeId)) throw err(top ? (catExpired(top.cat) ? "expired_catalog" : (st0 && st0.te.get(op.themeId)) || "not_installed") : "offline");
 if (heldNow(themeIdent(top.cat, th))) throw err("rolled_back");   
 op.lock = mkLock(top.cat, top.bytes, th); op.byKey = keyMap(top.cat.packages); op.rep = 1;   
 return;
 }
 

 if (heldNow(ident(base)) && !(c.active && c.active.digest === base.digest)) throw err("rolled_back");
 op.lockBad = !readLock(base.digest + ".json") || scan.repairs.indexOf(base.digest) >= 0;   
 await keep();
 return;
 }
 if (op.intent === "update") {
 if (!base) throw err("not_installed");
 let histUp; try { histUp = cats(); } catch (e) { throw err("io_error"); }   
 if (histUp.blind) throw err("io_error");   
 const top = histUp.length ? histUp[histUp.length - 1] : null;
 if (!top || catExpired(top.cat)) throw err(top ? "expired_catalog" : "offline"); 
 const theme = top.cat.themes.find((x) => plain(x) && x.id === op.themeId), st = top.st;
 if (!theme) throw err("not_installed");
  
 if (!st || !st.inst.has(op.themeId)) throw err((st && st.te.get(op.themeId)) || "not_installed");
 

 let cand = null;
 try { cand = mkLock(top.cat, top.bytes, theme); } catch (e) { throw err("catalog_invalid"); }
 if (!hasUpdate(theme, top.cat, null, base)) { await keep(); op.same = true; return; }
 if (op.auto && (healthUnreadable || heldNow(themeIdent(top.cat, theme)) || cooling(themeIdent(top.cat, theme)))) { await keep(); op.skipAuto = true; return; }   
 op.lock = cand; op.byKey = keyMap(top.cat.packages); return;
 }
 if (have) { await keep(); return; }
 const accepted = await pullCat();
 if (!accepted.ok) throw err(accepted.error);
 if (accepted.replayed) throw err("replayed_catalog");
 if (accepted.expired) throw err("expired_catalog");
 const te = accepted.inst.has(op.themeId) ? null : accepted.te.get(op.themeId) || "not_installed";
 if (te) throw err(te);
 op.lock = mkLock(accepted.cat, accepted.raw, accepted.cat.themes.find((x) => x.id === op.themeId));
 op.byKey = accepted.byKey;
 }
 async function fCat(sources) {
 let last = null;
 for (const s of sources) {
 try {
 const res = await open(s, s.cu, null), chunks = [];
 let size = 0;
 for (;;) {
 const chunk = await res.read();
 if (chunk === null || chunk === undefined) break;
 size += chunk.length;
 if (size > CAT_MAX) throw err("too_large");
 chunks.push(chunk);
 }
 return Buffer.concat(chunks);
 } catch (e) {
 const code = (e && e.code) || "offline";
 if (!netErr(code)) throw e;
 last = e;
 }
 }
 if (last && last.code === "ECONNRESET") last = err("offline"); 
 throw last || err("offline");
 }
 async function verify(op) {
 for (const p of op.lock.packages) {   
 live(op);
 if (!op.bufs.has(p.rawSha256)) { const b = objRead(p); if (!b) throw corrupt(); op.bufs.set(p.rawSha256, b); }
 }
 }
 

 function install(op) {
 const name = op.lock.digest + ".json";
 if (!readLock(name)) { schScan = null; try { wAtom(lP(op.lock.digest), JSON.stringify(op.lock)); } catch (e) { throw err(fsErr(e)); } }
 if (!readLock(name)) throw corrupt();
 }
 const execFail = (res) => (res && res.error === "unsupported_target" ? "unsupported_host" : res && res.error === "compile_failed" ? "integrity_failed" : res && res.error === "exec_timeout" ? "window_busy" : "init_failed");   
 async function trial(op) {
 const v = chain(op.lock, op.bufs);
 if (!v.ok) throw err(v.error);
 



 


 const doc = getDoc();
 if (!doc.ok) throw err(cfgErr(doc.error));
 const ts = trialSettings(op, doc);
 if (!ts.ok && !op.cx) {
 const e2 = err(ts.code || "invalid_config", "trial settings: " + ts.reason);
 if (ts.keys && ts.keys.length) e2.detail = { keys: ts.keys.slice(0, 32) };
 noteTrialIncompat(op.themeId, op.lock.digest, ts.keys);
 throw e2;
 }
 if (ts.ok) noteTrialOk(op.themeId);
 


 op.trialValue = ts.value;
 op.trialSchema = ts.schema || null;
 op.snapRestore = ts.restore ? snapFile(op.themeId, ts.restore) : null;
 op.instance = rid(16); 
 op.nonce = rid(16);
 const res = await deliver(op.wc, op.lock, v, op.lang, op.tokens, op.instance, op.nonce, "zusage-theme-boot-" + op.lock.digest.slice(0, 12), () => live(op));
 if (!res || !res.ok) throw err(execFail(res), "exec failed");
 const runtime = doc.ok && doc.doc.runtime ? doc.doc.runtime : { quality: "adaptive" };
 


 if (op.cx) {
 if (ts.ok) pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: rid(16), settings: ts.value, runtime });
 throw err("cancelled");
 }
 op.token = rid(16);
 tTok.set(op.token, { operationId: op.id, wcId: op.wcId });
 pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: op.token,
 settings: ts.value, runtime });
 step(op);
 await new Promise((resolve, reject) => {
 op.rdy = resolve;
 op.cjc = () => reject(err("cancelled"));
 op.tt = opTimeout(() => reject(err("init_failed", "boot timeout")), BOOT_MS);
 });
 clearTimeout(op.tt);
 op.tt = null;
 op.rdy = null;
 op.cjc = null;
 live(op);
 clearFailed(ident(op.lock));   
 }
 async function commit(op) {
 



 const res = await themeStore.commit({ protocol: 1, expectedRevision: op.rev, themeId: op.themeId, lock: op.lock, settings: op.trialValue !== undefined ? op.trialValue : settingsFor(op.themeId) },
  { schemas: op.trialSchema ? Object.assign({}, schemas(), { [op.themeId]: op.trialSchema }) : schemas() });
 let landed = res && res.ok ? res : null;
 if (!landed) {
 




 const code = res && res.error;
 if (res && code !== "io_error" && code !== "unavailable") throw err(code);
 const cur = getDoc();
 const curL = cur.ok ? lockOf(cur.doc, op.themeId) : null;
 if (curL && op.lock && curL.digest === op.lock.digest) landed = { changed: true };
 else throw err((res && res.error) || "io_error");
 }
 op.changed = landed.changed !== false;
 markGood(ident(op.lock));   
 if (op.snapRestore) {   
 try { fs.unlinkSync(op.snapRestore); } catch (e) {}
 op.snapRestore = null;
 noteSnapRestore(op.themeId, "restored", null);
 }
 if (op.changed) {
 let doc = landed.doc;
 if (!doc) { const got = getDoc(); doc = got.ok ? got.doc : null; }
 

 const prevOp = doc ? prevLockOf(doc, op.themeId) : null;
 if (prevOp && (op.relock || ident(prevOp) === ident(op.lock)) && typeof themeStore.prunePrevious === "function") {
 try { const pr = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.revision, themeId: op.themeId }); if (pr && pr.ok && pr.changed !== false && pr.doc) doc = pr.doc; } catch (e) {}
 }
 try { if (doc) cast(doc); } catch (e) {}   
 }
 }
 function finish(op, error, detail) {
 if (op.finished) return;
 op.finished = true;
 op.error = error || null;
 op.detail = detail || null;
 if (op.tt !== null) { try { clearTimeout(op.tt); } catch (e) {} op.tt = null; }
 op.rdy = null;
 op.cjc = null;
 op.cxs.clear();
 for (const [token, entry] of Array.from(tTok)) if (entry.operationId === op.id) tTok.delete(token);
 op.bufs = null;   
 op.stage = error ? "failed" : op.cx ? "cancelled" : "done";
 

 if (error && !op.cx && VERSION_FAULTS.indexOf(error) >= 0 && op.lock) markFailed(ident(op.lock), error);
 



 if (error && error !== "cancelled" && !op.cx) { if (op.auto && (netErr(error) || error === "io_error")) syncFailed(); synced = false; }   
 progress(op, { stage: op.stage, error: error || undefined, detail: detail || undefined, transferred: op.tr, cached: op.cached, cancellable: false }, true);
 op.endedAt = now();
 for (const w of op.dw.splice(0)) w();
 setTimeout(() => { ops.delete(op.id); }, KEEP_MS);   
 }
  
 function pruneOps() {
 const cutoff = now() - KEEP_MS;
 for (const [id, o] of ops) if (o.finished && isInt(o.endedAt) && o.endedAt < cutoff) ops.delete(id);
 }
 




 const drains = new Map();   
 const DRAIN_ALLOW = ["theme-get", "theme-list", "theme-ready", "theme-cancel", "theme-diag", "theme-stats-get", "theme-stats-add", "theme-stats-clear"];   
 function drainStart(wc) {
 if (!wc || typeof themeTakeRequests !== "function" || drains.has(wc)) return null;
 const d = { timer: null, stopped: false };
 const arm = () => { d.timer = null; if (!d.stopped) d.timer = opTimeout(tick, DRAIN_MS); };
 const tick = () => {
 d.timer = null;
 if (d.stopped || draining) return;
 let taken;
 try { taken = themeTakeRequests(wc); } catch (e) { taken = null; }
 Promise.resolve(taken).then((list) => {
  
 for (const req of Array.isArray(list) ? list : []) {
 if ((draining || d.stopped) && req && DRAIN_ALLOW.indexOf(req.action) < 0) { try { void deliverPluginRequest(wc, req.requestId, { ok: false, error: "unavailable" }); } catch (e) {} continue; }
 void handleRequest(req, wc).catch(() => {});    
 }
 if (draining || d.stopped) { if (drains.get(wc) === d) drains.delete(wc); return; }
 arm();
 }, arm);
 };
 drains.set(wc, d);
 arm();
 return d;
 }
 function drainStop(wc, d) {
 if (!d) return;
 d.stopped = true;
 if (d.timer !== null) clearTimeout(d.timer);
 if (drains.get(wc) === d) drains.delete(wc);
 }
 async function run(op) {
 const drain = drainStart(op.wc);
 try {
 step(op);
 await resolve(op);
 live(op);
 op.stage = "download";
 const missing = plan(op, op.lock, op.byKey);
 step(op);
 

 op.rep += missing.length;
 await dlMissing(op, missing, op.byKey);
 live(op);
 op.stage = "verify";
 step(op);
 await verify(op);
 if (op.intent === "redownload") {
 

 const lockBad = op.lockBad || !readLock(op.lock.digest + ".json");   
 const chk = chain(op.lock, op.bufs, true);   
 if (!chk.ok) throw err(chk.error);
 if (lockBad || op.relock) op.rep++;   
 if (!op.rep) return finish(op, null, { same: true, checked: op.lock.packages.length });
 }
 if (op.skipAuto) return finish(op, null, { skipped: "cooling" });   
 if (op.same) return finish(op, null, { same: true }); 
 live(op);
 op.stage = "install";
 step(op);
 install(op);
 live(op);
 if (op.pf) return finish(op, null, { prefetched: true });   
 drainStop(op.wc, drain);
 op.stage = "trial";
 step(op);
 await trial(op);
 live(op);
 op.stage = "commit";
 op.canc = false;
 step(op);
 await commit(op);
 finish(op, null, op.intent === "redownload" && op.rep ? { repaired: op.rep } : null);
 if (op.changed) gcLater();   
 } catch (e) {
 const code = (e && e.code) || "io_error";
  
 if (!e || !e.code) { try { LOG("theme operation failed:", String(e && e.stack || e).slice(0, 300)); } catch (e9) {} }
 if (code === "cancelled" || op.cx) { op.cx = true; finish(op, null); }
 else finish(op, code, e && e.detail);
 } finally { drainStop(op.wc, drain); }
 }
 function cancel(op) {
 if (op.finished || !op.canc) return false; 
 op.cx = true;
 for (const fl of op.flights) {
 fl.waiters.delete(op.id);
 if (!fl.waiters.size && !fl.settled) { fl.settled = true; fl.abort(); }
 }
 op.flights.clear();
 for (const off of Array.from(op.cxs)) { try { off(); } catch (e) {} }
 if (op.stage === "trial" && typeof op.cjc === "function") { try { op.cjc(); } catch (e) {} }
 return true;
 }
  
 let gcTimer = null, gcPending = false;
 const GC_MS = 30000;
 function gcRun() { gcTimer = null; gcPending = false; try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {} }
 function gcLater() {
 gcPending = true;   
 if (gcTimer !== null) return;
 gcTimer = setTimeout(gcRun, GC_MS) || null;
 }
 




 function gc(doc, drop) {
 if (!doc) return new Map();   
 const scan = scanLocks();
 if (scan.error) return new Map();   
 const files = scan.ok, anchors = [], add = (l) => { if (l && str(l.digest) && HEX.test(l.digest)) anchors.push(l); };
 for (const l of allDocLocks(doc)) add(l);
 for (const l of allDocPrevLocks(doc)) if (!(drop && l && l.themeId === drop)) add(l);
 eachLoaded(add);
 ops.forEach((o) => { if (!o.finished) add(o.lock); });
 const byTheme = groupBy(files);
 healthSync(true);   
 const hv = healthRead();
 for (const [t, own] of byTheme) { if (drop && t === drop) continue; if (healthUnreadable) { for (const l of own) add(l); continue; } const c = classify(t, doc, own); add(c.selected); add(c.healthy); add(c.newest); }   
 const keep = new Set(anchors.map((l) => l.digest)), reach = new Set(), seqs = new Set();
 if (corruptKeep) { if (corruptKeep.has(KEEP_ALL)) for (const l of files) keep.add(l.digest); else for (const d of corruptKeep) keep.add(d); }   
 const survivors = [];   
 for (const l of files) {
 if (!keep.has(l.digest)) {
 try { fs.unlinkSync(lP(l.digest)); } catch (e) { survivors.push(l); for (const p of l.packages) reach.add(p.rawSha256); seqs.add(l.catalogSequence); }   
 continue;
 }
 survivors.push(l);
 for (const p of l.packages) reach.add(p.rawSha256);
 seqs.add(l.catalogSequence);
 }
 for (const l of anchors) { for (const p of l.packages) reach.add(p.rawSha256); seqs.add(l.catalogSequence); }
 const refs = new Set(anchors.map((l) => l.digest)), stale = now() - 7 * 86400e3, stillBad = [], unsure = [];
 for (const b of scan.bad) {
 const hold = () => { stillBad.push(b); for (const d of b.keep) reach.add(d); if (!b.full) unsure.push(b.name); };   
 if (b.unreadable) {   
 if (refs.has(b.digest)) { hold(); continue; }   
 let fresh = true, u = hv.unread ? hv.unread[b.name] : null;
 try { const age = now() - fs.lstatSync(path.join(assetsRoot, "locks", b.name)).mtimeMs; fresh = age >= 0 && age < 7 * 86400e3; } catch (e) { if (e && e.code === "ENOENT") fresh = false; }
 if (fresh || !(u && isInt(u.at) && u.at <= now() && now() - u.at >= 7 * 86400e3)) { hold(); continue; }   
 try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { hold(); }
 continue;
 }
 let referenced = refs.has(b.digest);
 try { const age = now() - fs.lstatSync(path.join(assetsRoot, "locks", b.name)).mtimeMs; referenced = referenced || (age >= 0 && age < 7 * 86400e3); } catch (e) { if (!(e && e.code === "ENOENT")) referenced = true; }   
 if (referenced) hold();
 else { try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { hold(); } }   
 }
 scan.bad = stillBad;
 const lockNames = new Set(files.map((l) => l.digest + ".json").concat(scan.bad.map((b) => b.name)));   
 const objs = lsStrict("objects"), doomed = new Map();
 if (!unsure.length && !objs.error) for (const name of objs.list) if (HEX.test(name) && !reach.has(name)) { try { const n = fs.statSync(oP(name)).size; fs.unlinkSync(oP(name)); doomed.set(name, n); } catch (e) {} }   
 let hist = null;
 try { hist = cats(); } catch (e) {}
 if (hist && !scan.bad.length) {
 const maxSeq = hist.length ? hist[hist.length - 1].sequence : 0;
 for (const s of hist) if (s.sequence < maxSeq && !seqs.has(s.sequence)) { try { fs.unlinkSync(eP(s.sequence)); } catch (e) {} }
 for (const n of hist.bad) if (n < maxSeq && !seqs.has(n)) { try { if (fs.statSync(eP(n)).mtimeMs < now() - 3600e3) fs.unlinkSync(eP(n)); } catch (e) {} }   
 }
 for (const name of ls("catalog")) if (/^[0-9]{1,9}\.env$/.test(name)) { try { fs.unlinkSync(path.join(assetsRoot, "catalog", name)); } catch (e) {} }   
 const surePub = !!hist && !hist.blind && !hist.bad.length && hist.length > 0;   
 if (!scan.bad.length) healthPrune(doc, survivors, surePub ? hist[hist.length - 1] : null, lockNames, surePub);   
 sweep();
 return doomed;
}
 function devLocalCfg() {
  try {
   const cfgPath = path.join(assetsRoot, "..", "dev-local.json");
   const lst = fs.lstatSync(cfgPath);
   if (!lst.isFile() || lst.isSymbolicLink() || lst.size > 4096) return null;
   const cfg = parseThemeJson(fs.readFileSync(cfgPath, "utf8"), 4096);
   return plain(cfg) ? cfg : null;
  } catch (e) { return null; }
 }
 

 function devLocalPaths(themeId, cfg) {
  const repo = cfg && typeof cfg[themeId] === "string" ? cfg[themeId] : "";
  if (!repo || !path.isAbsolute(repo)) return null;
  const p = { repo, dir: path.join(repo, "src", "theme-pack", themeId), ext: path.join(repo, "src", "overlay", "05-theme-external.js") };
  p.cfg = path.join(p.dir, "01-config.js");
  return fs.existsSync(p.dir) && fs.existsSync(p.ext) ? p : null;
 }
 function devLocalEntry(themeId, version, cat) {
  try {
   const p = devLocalPaths(themeId, devLocalCfg());
   if (!p) return null;
   const parts = [fs.readFileSync(p.ext, "utf8")];
   for (const f of fs.readdirSync(p.dir).filter((n) => n.endsWith(".js")).sort()) parts.push(fs.readFileSync(path.join(p.dir, f), "utf8"));
   let body = parts.join("\n").replace(/^var PKG_VERSION = "[^"]+";$/m, 'var PKG_VERSION = "' + version + '";');
   

   for (const p2 of (cat && Array.isArray(cat.packages) ? cat.packages : [])) {
    if (!p2 || typeof p2.id !== "string" || p2.id === themeId || typeof p2.version !== "string" || !/^[0-9A-Za-z._-]+$/.test(p2.id)) continue;
    body = body.replace(new RegExp('__raxRequire\\("' + p2.id + '@[^"]*"\\)', "g"), '__raxRequire("' + p2.id + "@" + p2.version + '")');
   }
   LOG("theme dev-local override:", themeId + "@" + version, p.dir);
   return "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})";
  } catch (e) { return null; }
 }
 



 const DEV_SPEC_FN = /function (zu[A-Za-z0-9]*SettingsSpec)\s*\(/g;
 const devSchemas = new Map();   
 const devLocalSig = (p) => { try { const st = fs.statSync(p.cfg); return st.isFile() ? st.mtimeMs + ":" + st.size : null; } catch (e) { return null; } };   
 const devSchemaJson = (text) => { try { const obj = parseThemeJson(text, 65536); return TC.validateSchemaAsset(obj) ? obj : null; } catch (e) { return null; } };
 


 function warmDevSchemas(wc) {
  const cfg = wc ? devLocalCfg() : null;
  if (!cfg) return null;
  const jobs = [];
  for (const themeId of Object.keys(cfg)) {
   const p = tidOk(themeId) ? devLocalPaths(themeId, cfg) : null, sig = p ? devLocalSig(p) : null;
   if (!sig) { devSchemas.delete(themeId); continue; }
   const cur = devSchemas.get(themeId);
   if (cur && cur.sig === sig && (cur.schema || now() - cur.at < 2000)) continue;
   const st = { sig, schema: null, at: now() };
   devSchemas.set(themeId, st);
   jobs.push(devSchemaFetch(wc, themeId, p, st));
  }
  for (const t of Array.from(devSchemas.keys())) if (typeof cfg[t] !== "string") devSchemas.delete(t);   
  return jobs.length ? Promise.all(jobs) : null;
 }
 function devSchemaFetch(wc, themeId, p, st) {
  return new Promise((resolve) => {
   let src, fn;
   try {
    src = fs.readFileSync(p.cfg, "utf8");
    const fns = new Set();
    let m; DEV_SPEC_FN.lastIndex = 0;
    while ((m = DEV_SPEC_FN.exec(src))) fns.add(m[1]);
    if (fns.size !== 1 || src.length > 262144) throw new Error("spec fn");
    fn = Array.from(fns)[0];
   } catch (e) { resolve(null); return; }
   let timer = null, done = false;
   const fin = () => { if (done) return; done = true; if (timer !== null) clearTimeout(timer); };
   timer = opTimeout(() => { fin(); resolve(null); }, 250);
   Promise.resolve().then(() => themeExec(wc, "(function(){" + src + "\n;return JSON.stringify(" + fn + "());})()", "zusage-theme-devschema-" + themeId))
    .then((res) => { const obj = res && res.ok && str(res.result) ? devSchemaJson(res.result) : null; if (obj) st.schema = obj; fin(); resolve(obj); }, () => { fin(); resolve(null); });
  }).then((obj) => { if (!obj && !st.schema) LOG("theme dev-local schema unavailable (using installed schema):", themeId); return obj; });
 }
 

 function devSchemaFor(themeId, got) {
  const cfg = devLocalCfg(), p = cfg ? devLocalPaths(themeId, cfg) : null, st = p ? devSchemas.get(themeId) : null;
  if (!st || !st.schema || st.sig !== devLocalSig(p)) return null;
  const v = got && got.ok && plain(got.doc.settings[themeId]) ? got.doc.settings[themeId] : st.schema.defaults;
  if (!MIG) return typeof TC.validateSettings === "function" && TC.validateSettings(st.schema, v) === true ? st.schema : null;
  const r = TC.migrateSettings(st.schema, v);
  return r && r.ok && !r.incompatible ? st.schema : null;
 }
 




 const bootChains = new Map(), bootGen = new Map();   
 function bootScript(lock, cat, theme, lang, tokens, instance, nonce, bufs, devSch) {
 const boot = { instance, nonce, themeId: lock.themeId, version: lock.version, lockDigest: lock.digest, lang: lang === "en" ? "en" : "zh", tokens };
 const L = ["(function(){", "var BOOT=window.__raxBoot;",
 "if(!BOOT||!/^[0-9a-f]{32}$/.test(String(BOOT.instance))||!/^[0-9a-f]{32}$/.test(String(BOOT.nonce)))throw new Error('rax theme: boot missing');",   
 "var M=Object.create(null);",
 "function __raxRequire(k){var m=M[k];if(!m)throw new Error('rax theme: missing package '+k);return m;}",
 "function __raxRegister(k,f){var e={};f(__raxRequire,e);M[k]=Object.freeze(e);}", "var ENTRY=" + JSON.stringify(theme.entry) + ";"];
 const devOn = !!devLocalPaths(lock.themeId, devLocalCfg());   
 for (const key of topo(cat, theme)) {
  const p = cat.packages.find((x) => keyOf(x) === key);
  const devSrc = devOn && key === theme.entry ? devLocalEntry(lock.themeId, lock.version, cat) : null;
  

  const devSchP = devSch && p && p.id === lock.themeId + ".schema" ? devSch : null;
  const verified = bufs && bufs.get(p.rawSha256);
  L.push("__raxRegister(" + JSON.stringify(key) + "," + (devSrc || (devSchP ? SCHEMA_SHELL + JSON.stringify(devSchP) + ";\n})\n" : null) || (verified || fs.readFileSync(oP(p.rawSha256))).toString("utf8")) + ");");
 }
 L.push("var p=__raxRequire(ENTRY).pkg;", "if(!p||typeof p.activate!=='function')throw new Error('rax theme: entry missing pkg.activate');",
 "var inst=p.activate({instance:BOOT.instance,nonce:BOOT.nonce,themeId:BOOT.themeId,version:BOOT.version,lockDigest:BOOT.lockDigest,lang:BOOT.lang,tokens:BOOT.tokens,post:function(m){window.postMessage(m,'*');}});",
 "if(!inst||typeof inst.handle!=='function'||typeof inst.dispose!=='function')throw new Error('rax theme: bad instance');", "return BOOT.instance;", "})();");
 return { pre: "window.__raxBoot=" + JSON.stringify(boot) + ";", main: L.join("\n") };
 }
  
 async function deliver(wc, lock, v, lang, tokens, instance, nonce, label, gate) {
  
 const devSch = devLocalPaths(lock.themeId, devLocalCfg()) ? devSchemaFor(lock.themeId, getDoc()) : null;
 const b = bootScript(lock, v.cat, v.theme, lang, tokens, instance, nonce, v.bufs, devSch), key = wc && wc.id, gen = bootGen.get(key) || 0;
 const moved = () => (bootGen.get(key) || 0) !== gen;
 const prev = bootChains.get(key) || Promise.resolve();
 const next = prev.then(async () => {
 if (moved()) return fail("unsupported_target");
 const pre = await themeExec(wc, b.pre, label + "-boot");
 if (!pre || !pre.ok) return pre;
 if (moved()) return fail("unsupported_target");   
 if (gate) gate();
 return themeExec(wc, b.main, label);
 });
 bootChains.set(key, next.catch(() => {}));
 return next;
 }
 function tokensOk(v) { 

 if (!plain(v) || Object.keys(v).length !== 2 || !plain(v.scene) || !plain(v.color)) return false; 
 let n = 2;
 const walk = (x, d) => {
 if (x === null || typeof x === "boolean") return true;
 if (typeof x === "number") return Number.isFinite(x);
 if (str(x)) return x.length <= 64;
 if (!plain(x) || d > 4) return false;
 for (const k of Object.keys(x)) { n++; if (n > 256 || !walk(x[k], d + 1)) return false; }
 return true;
 };
 return walk(v.scene, 2) && walk(v.color, 2);
 }
 const deltaOk = (d) => plain(d) && Object.keys(d).length > 0 && Object.keys(d).length <= 16 && Object.keys(d).every((k) => MET.test(k) && isInt(d[k]) && d[k] >= 0);
  
 const cfgErr = (e) => e === "io_error" || e === "unsupported_schema" ? e : "corrupt_config",  
 snap = (doc) => clone(doc), snapErr = (e) => fail(cfgErr(e), { revision: null });
  


 const cast = (doc) => { const liveDigests = activeDigestSet(doc); for (const [k, m] of loaded) { if (m instanceof Map) { for (const [tid, l] of m) if (!l || !liveDigests.has(l.digest)) m.delete(tid); if (!m.size) loaded.delete(k); } else if (!m || !liveDigests.has(m.digest)) loaded.delete(k); } broadcastTheme(doc); };
 const wrap = (r, ch) => { if (r.ok && r.changed) { try { cast(r.doc); } catch (e) {} } if (!r.ok) { const bad = fail(r.error || "io_error"); if (r.doc) bad.snapshot = snap(r.doc); return bad; }   const out = { ok: true, snapshot: snap(r.doc) }; if (ch) out.changed = !!r.changed; return out; };
 const invalid = () => fail("invalid_request");
 

 const SCHEMA_SHELL = "(function (__raxRequire, __raxExports) {\n\"use strict\";\n__raxExports.schema = ";
 function schemaOf(text) {
 const c = text.startsWith("/* raxbox-theme-pkg ") ? text.indexOf("*/\n") : -1, body = c > 0 ? text.slice(c + 3) : text;
 if (body.indexOf(SCHEMA_SHELL) !== 0 || !body.endsWith(";\n})\n")) return null;
 const obj = parseThemeJson(body.slice(SCHEMA_SHELL.length, -5), 65536);
 return TC.validateSchemaAsset(obj) ? obj : null;
 }
  
 const schemaOfLock = (lock) => {
 const entry = lock && Array.isArray(lock.packages) ? lock.packages.find((p) => p.id === lock.themeId + ".schema") : null;
 if (!entry) return null;
 try { return schemaOf(fs.readFileSync(oP(entry.rawSha256)).toString("utf8")); } catch (e) { return null; }
 };
 

 const settingsFor = (themeId) => { const got = getDoc(), cur = got.ok ? got.doc.settings[themeId] : null; return plain(cur) ? cur : (schemas()[themeId] || {}).defaults || {}; };
 

 const trialIncompat = new Map();
 const noteTrialOk = (themeId) => { trialIncompat.delete(themeId); };
 const noteTrialIncompat = (themeId, lockDigest, keys) => { trialIncompat.set(themeId, { themeId, lockDigest, keys: (Array.isArray(keys) ? keys : []).slice(0, 32), at: now() }); };
 

 const noteSnapRestore = (themeId, outcome, reason) => { healthApply((h) => { h.snap = { themeId: String(themeId || "").slice(0, 64), outcome, reason: reason || null, at: now() }; }); };
 const incompatView = (doc) => {
 const out = [];
 for (const rec of trialIncompat.values()) {
 const cur = doc && plain(doc.settings) ? doc.settings[rec.themeId] : null;
 if (!plain(cur) || !rec.keys.some((k) => Object.prototype.hasOwnProperty.call(cur, k))) continue;   
 out.push({ themeId: rec.themeId, lockDigest: rec.lockDigest, keys: rec.keys.slice() });
 }
 return out;
 };
 




 function trialSettings(op, doc) {
 const cur = doc.ok && plain(doc.doc.settings[op.themeId]) ? doc.doc.settings[op.themeId] : null;
 const entry = op.lock && Array.isArray(op.lock.packages) ? op.lock.packages.find((p) => p.id === op.themeId + ".schema") : null;
 

 let schema = devSchemaFor(op.themeId, doc);
 if (!schema && entry) { try { const b = op.bufs ? op.bufs.get(entry.rawSha256) : null; schema = schemaOf((b || fs.readFileSync(oP(entry.rawSha256))).toString("utf8")); } catch (e) {} }   
 

 if (!schema) return { ok: true, value: (schemas()[op.themeId] || {}).defaults || {} };
 const vset = typeof TC.validateSettings === "function" ? (s, v) => TC.validateSettings(s, v) : null;
 const unknownOf = (v) => (plain(v) ? Object.keys(v).filter((k) => !Object.prototype.hasOwnProperty.call(schema.fields, k)) : []);
 const rejected = (reason, v, keysOverride) => ({ ok: false, reason, keys: Array.isArray(keysOverride) ? keysOverride.slice(0, 32) : unknownOf(v || cur || {}) });
 if (!MIG) {
 

 if (vset) { const v = cur || schema.defaults || {}; return vset(schema, v) ? { ok: true, value: v } : rejected("settings fail target schema (migration unavailable)", v); }
 try { LOG("theme trial settings kept as-is: migrateSettings unavailable (cold files pending restart)"); } catch (e) {}
 return { ok: true, value: cur || schema.defaults || {} };
 }
 const r = TC.migrateSettings(schema, cur || schema.defaults);
 if (!r.ok) return rejected("settings fail target schema: " + (r.error || "corrupt_config"), cur);
 if (r.incompatible) {
  


  const proj = typeof TC.projectSettings === "function" ? TC.projectSettings(schema, cur) : { ok: false };
  if (!proj.ok) return rejected("settings incompatible with target schema (no safe projection)", cur, proj.keys);
  try { writeSnapshot(op.themeId, op.lock.digest, cur, proj.value); } catch (e) { return { ok: false, code: (e && e.code) === "invalid_config" ? "invalid_config" : "io_error", reason: "settings snapshot failed (" + ((e && e.code) || e) + ")", keys: unknownOf(cur) }; }
  return { ok: true, value: proj.value, schema, snap: "downgrade" };
 }
 

 var value = r.value, restore = null;
 if (typeof TC.projectSettings === "function") {
  const tc = touchSnapshots(op.themeId, cur);
  if (tc.live && vset && TC.validateSettings(schema, tc.live.settings)) restore = tc.live.lockDigest, value = tc.live.settings;
  else if (tc.live) noteSnapRestore(op.themeId, "kept", "invalid");   
  else if (tc.superseded) noteSnapRestore(op.themeId, "kept", "edited");   
 }
 return vset && !vset(schema, value) ? rejected("settings fail target schema after migrate", value) : { ok: true, value, restore, schema };
 }
 


 

 var schKey = null, schCache = null;
  
 const keepScan = (sc) => { schScan = sc; Promise.resolve().then(() => { if (schScan === sc) schScan = null; }); return sc; };
 function schemas() {
  
 const devKeyOf = () => { const cfg = devLocalCfg(); if (!cfg) return ""; return Object.keys(cfg).sort().map((t) => { const p = tidOk(t) ? devLocalPaths(t, cfg) : null, st = p ? devSchemas.get(t) : null; return t + (p ? ":" + devLocalSig(p) + (st && st.schema ? "+" : "-") : ""); }).join(","); };
 const got = rawDoc(), key = (got.ok ? got.doc.revision + ":" + allDocLocks(got.doc).map((l) => l.digest).sort().join(",") : "!") + "|" + ls("locks").filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).sort().join(",") + "|" + devKeyOf();
 if (key === schKey && schCache) return schCache;
 const out = {}, seen = new Set(), take = (lock) => {
 if (!lock || seen.has(lock.themeId)) return;
 seen.add(lock.themeId);
 const entry = lock.packages.find((p) => p.id === lock.themeId + ".schema");
 if (!entry) return;
 try {
  const obj = schemaOf(fs.readFileSync(oP(entry.rawSha256)).toString("utf8"));
  if (obj) {
   const devCfg = devLocalCfg();
   if (devCfg && typeof devCfg[lock.themeId] === "string" && lock.themeId === "frostrink" && obj.fields && obj.fields.scene) {
    obj.fields.scene.values = ["hockey", "fishing", "kite", "skating", "curling", "penguins", "random"];
   }
   out[lock.themeId] = devSchemaFor(lock.themeId, got) || obj;   
  }
 } catch (e) {}
 };
 if (got.ok) for (const l of allDocLocks(got.doc)) take(l);
 const sc = schScan || scanLocks();
 for (const lock of sc.ok.slice().sort((a, b) => b.catalogSequence - a.catalogSequence)) take(lock);
 schKey = key; schCache = out;
 keepScan(sc);
 return out;
 }
 function list(wc) {
 pruneOps();
 


 const got = getDoc(), doc = got.ok ? got.doc : null, scan = scanLocks(), files = scan.ok, byTheme = groupBy(files);   
 if (scan.error) return fail("io_error", { diagnostics: { scanError: scan.error } });   
 let hist = [];
 try { hist = cats(); } catch (e) {}   
 const top = hist.length ? hist[hist.length - 1] : null, st = top ? top.st : null, topKeys = top ? keyMap(top.cat.packages) : null, badSeq = new Set(hist.bad || []);   
 const none = { reclaimable: 0, shared: false }, themes = [Object.assign({ id: "builtin.native", state: "builtin", installedVersion: null, bytes: { raw: 0, compressed: 0 } }, none)];
 const listed = new Set(["builtin.native"]);
  
 const base = new Set(), digests = (set, l) => { if (l && Array.isArray(l.packages)) for (const p of l.packages) set.add(p.rawSha256); };
 eachLoaded((l) => digests(base, l)); ops.forEach((o) => { if (!o.finished) digests(base, o.lock); });
 for (const b of scan.bad) for (const d of b.keep) base.add(d);
  
 const freed = (themeId, own) => {
 const reach = new Set(base), seen = new Set(); let bytes = 0, shared = false;
 for (const l of allDocLocks(doc)) digests(reach, l);
 for (const l of allDocPrevLocks(doc)) if (l && l.themeId !== themeId) digests(reach, l);
 for (const [id, arr] of byTheme) if (id !== themeId) for (const l of arr) digests(reach, l);
 for (const l of own) for (const p of l.packages) { if (reach.has(p.rawSha256)) shared = true; else if (!seen.has(p.rawSha256)) { seen.add(p.rawSha256); bytes += p.rawBytes; } }
 return { reclaimable: bytes, shared };
 };
 const rollOkFor = (id) => { const pv = prevLockOf(doc, id); return !!(pv && readLock(pv.digest + ".json") && hist.some((c) => c.sequence === pv.catalogSequence)); };
 


 const view = (id, active, own, bytes) => {
 const c = classify(id, doc, own), run = c.active || c.selected, cand = c.newest, h = healthRead();
 let latest;
 if (top && !catExpired(top.cat)) { const th = top.cat.themes.find((x) => plain(x) && x.id === id); if (th && hasUpdate(th, top.cat, topKeys, run) && (!st || st.inst.has(id))) latest = { version: th.version, sequence: top.sequence }; }   
 const failOf = (l) => { const d = ident(l), f = h.failed[d]; return failedNow(d) ? { error: f.error, count: f.count || 1, version: l.version } : null; };
 const f = run && failedNow(ident(run)) ? failOf(run) : cand && (!run || cand.digest !== run.digest) ? failOf(cand) : null;
 const d0 = cand ? ident(cand) : null, extra = {};
 if (!f && cand && (!run || cand.digest !== run.digest)) { if (heldNow(d0)) extra.held = { version: cand.version }; else if (ranAt(d0, doc) === null) extra.prefetched = { version: cand.version }; }
 const damaged = scan.bad.filter((b) => b.themeId === id).length + new Set([run, cand].filter((l) => l && badSeq.has(l.catalogSequence)).map((l) => l.digest)).size;   
 if (damaged) extra.damaged = damaged;
 return Object.assign({ id, state: active ? "active" : own.length || damaged ? (latest ? "update" : "installed") : "available", installedVersion: run ? run.version : null,
 bytes: bytes || (run ? { raw: run.packages.reduce((n, p) => n + p.rawBytes, 0), compressed: 0 } : { raw: 0, compressed: 0 }), latest, rollback: rollOkFor(id) }, f ? { failed: f } : null, extra, own.length || damaged ? freed(id, own) : none);
 };
 let catalog = [];
 try { catalog = themeContract && typeof themeContract.catalog === "function" ? themeContract.catalog() || [] : []; } catch (e) {}
 for (const entry of catalog) {
 if (listed.has(entry.id) || !entry || typeof entry.id !== "string") continue;
 listed.add(entry.id);
 themes.push(view(entry.id, !!lockOf(doc, entry.id), byTheme.get(entry.id) || [], entry.bytes || { raw: 0, compressed: 0 }));
 }
 const extraIds = new Set(byTheme.keys());
 for (const b of scan.bad) if (b.themeId) extraIds.add(b.themeId);   
 for (const themeId of extraIds) {
 if (listed.has(themeId)) continue;
 listed.add(themeId);
 themes.push(view(themeId, !!lockOf(doc, themeId), byTheme.get(themeId) || []));
 }
 const operations = [];
 for (const op of ops.values()) operations.push({ operationId: op.id, themeId: op.themeId, intent: op.intent, stage: op.stage, seq: op.seq, received: op.rcv, total: op.tot, cancellable: op.canc && !op.finished && op.wcId === (wc && wc.id), own: op.wcId === (wc && wc.id), error: op.error });   
  
 const schemaAll = schemas(), settingsSchemas = {};
 for (const t of themes) {
 if (!t || t.id === "builtin.native" || schemaAll[t.id] === undefined) continue;
 let text = null;
 try { text = JSON.stringify(schemaAll[t.id]); } catch (e) { continue; }
 if (text && text.length <= 65536) settingsSchemas[t.id] = schemaAll[t.id];
 }
  
 let snapCount = 0;
 for (const tid of ls("settings-snapshots")) {
 if (!tidOk(tid)) continue;
 let names = [];
 try { names = fs.readdirSync(snapDir(tid)); } catch (e) { continue; }
 for (const n of names) { const r = /^[0-9a-f]{64}\.json$/.test(n) ? readSnapshot(tid, n) : null; if (r && r.snap) snapCount++; }
 }
 return { ok: true, themes, operations, catalog: top ? { sequence: top.sequence, digest: top.digest, expiresAt: top.cat.expiresAt || null } : null,
 channel: trustOk() ? String(themeTrust.trust.channel || "") : null, settingsSchemas, diagnostics: { loadedWindows: loaded.size, loadedInstances: loadedSize(), flights: flights.size, healthError: healthUnreadable ? "unreadable" : null, corruptLocks: scan.bad.length, unreadableLocks: scan.bad.filter((b) => b.unreadable).length, lockRepairs, scanError: scan.error || null,
 corrupt: scan.bad.slice(0, 8).map((b) => ({ name: b.name.slice(0, 12), themeId: b.themeId || null, kind: b.unreadable ? "unreadable" : "corrupt", reason: b.reason || null, full: !!b.full })),   
 incompatible: incompatView(doc), settingsSnapshots: { count: snapCount, lastRestore: (healthRead() || {}).snap || null } } };   
 }
 async function check(req) {
 if (!tidOk(req.themeId)) return fail("invalid_request");
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return fail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return fail(accepted.error);
 if (accepted.replayed) return fail("replayed_catalog");
 if (accepted.expired) return fail("expired_catalog");
 const doc = getDoc(), scan = scanLocks(), existing = doc.ok ? classify(req.themeId, doc.doc, scan.ok).selected : null;   
 if (scan.error) return fail("io_error");   
 const theme = accepted.cat.themes.find((x) => plain(x) && x.id === req.themeId);
 if (!theme || !accepted.inst.has(req.themeId)) return existing ? { ok: true, current: existing.version } : fail(accepted.te.get(req.themeId) || "not_installed");
 

 return { ok: true, current: existing ? existing.version : null, latest: existing && !hasUpdate(theme, accepted.cat, null, existing) ? null : { version: theme.version, sequence: accepted.sequence } };   
 }
 function prepare(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || ["apply", "update", "redownload"].indexOf(req.intent) < 0 || !isInt(req.expectedRevision) || req.expectedRevision < 0 || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en") || (req.auto !== undefined && typeof req.auto !== "boolean") || (req.auto === true && req.intent !== "update")) return invalid();   
 if (removing.has(req.themeId)) return fail("busy");
 pruneOps();
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, req); op.auto = req.auto === true;
 ops.set(op.id, op);
 const p = run(op);
 if (typeof scope.track === "function") scope.track(p); else void p;
 return { ok: true, operationId: op.id };
 }
 



 async function syncAll(req) {
 const periodic = !!(req && req.periodic === true);
 if (synced && (!periodic || now() - syncedAt < SYNC_PERIOD_MS)) return { ok: true, skipped: true };
 const installed = new Map();
 const pre = getDoc();   
 const scan = scanLocks(), byTheme = groupBy(scan.ok);
 if (pre.ok) for (const l of allDocLocks(pre.doc)) if (!byTheme.has(l.themeId)) byTheme.set(l.themeId, []);
 for (const [t, own] of byTheme) installed.set(t, own);
 if (!installed.size) return { ok: true, themes: [] };   
 

 if (syncCooling()) return { ok: true, skipped: true, backoff: true };
 if (healthUnreadable) return { ok: true, skipped: true, healthUnreadable: true };   
 synced = true; syncedAt = now();   
 const bail = (error) => { synced = false; if (error !== "channel_unconfigured") syncFailed(); return fail(error); };   
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return bail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return bail(accepted.error);
 if (accepted.replayed) return bail("replayed_catalog");
 if (accepted.expired) return bail("expired_catalog");
 const doc = getDoc();   
 const themes = [];
 for (const [themeId, own] of installed) {
 const c = classify(themeId, doc.ok ? doc.doc : null, own), cur = c.selected, active = !!c.active;   
 const th = accepted.cat.themes.find((x) => plain(x) && x.id === themeId);
 let latest = null;
 if (th && accepted.inst.has(themeId) && hasUpdate(th, accepted.cat, accepted.byKey, cur)) {
  
 try { const d = themeIdent(accepted.cat, th); if (!heldNow(d) && !cooling(d)) latest = { version: th.version, sequence: accepted.sequence }; } catch (e) {}
 }
 themes.push({ themeId, current: cur.version, active, latest });
 }
 return { ok: true, themes };
 }
 


 function prefetch(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision) || req.expectedRevision < 0 || (req.auto !== undefined && typeof req.auto !== "boolean")) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, { themeId: req.themeId, intent: "update", expectedRevision: req.expectedRevision, lang: "zh", tokens: { scene: {}, color: {} } });
 op.pf = true; op.auto = req.auto === true;   
 ops.set(op.id, op);
 const p = run(op);
 if (typeof scope.track === "function") scope.track(p); else void p;
 return { ok: true, operationId: op.id };
 }
 async function ready(req, wc) {
 const token = str(req.token) ? req.token : "", entry = tTok.get(token), op = entry ? ops.get(entry.operationId) : null;
 if (!entry || !op || entry.operationId !== req.operationId || entry.wcId !== (wc && wc.id) || op.stage !== "trial" || op.finished) return fail("unknown_operation");
 tTok.delete(token);
 if (typeof op.rdy === "function") { const r = op.rdy; op.rdy = null; r(true); }
 await new Promise((resolve) => { if (op.finished) resolve(); else op.dw.push(resolve); });
 if (op.error) return fail(op.error);
 if (op.cx) return fail("cancelled");
 const got = getDoc();
 return { ok: true, snapshot: got.ok ? snap(got.doc) : null };
 }
 async function load(req, wc) {
 if (!tidOk(req.themeId) || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en")) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 const got = getDoc(), active = got.ok ? lockOf(got.doc, req.themeId) : null;
 

 const scan = active ? null : scanLocks(), c = active ? { active, selected: active } : classify(req.themeId, got.ok ? got.doc : null, scan.ok), lock = c.selected;
 if (scan && scan.error) return fail("io_error");
 if (!lock) return fail("not_installed");
 if (!c.active && healthUnreadable) return fail("io_error");   
 if (!c.active && failedNow(ident(lock))) return fail("init_failed");   
 const v = chain(lock, undefined, !!(got.ok && activeDigestSet(got.doc).has(lock.digest)));
 if (!v.ok) return fail(v.error);
 const instance = rid(16), nonce = rid(16); 
 const res = await deliver(wc, lock, v, req.lang, req.tokens, instance, nonce, "zusage-theme-" + lock.digest.slice(0, 12));
 if (!res || !res.ok) return fail(execFail(res));
  
 if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return fail("unsupported_host");   
 if (fileState(lP(lock.digest)) === "missing") return Object.assign(fail("not_installed"), { instance, nonce });   
 setLoaded(wc.id, lock);
 return { ok: true, instance, nonce, lockDigest: lock.digest, version: lock.version };
 }
 




 const removing = new Set();
 async function remove(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision)) return invalid();
 void wc;
 const themeId = req.themeId;
 let doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return Object.assign(fail("revision_conflict"), { snapshot: snap(doc.doc) });
 if (lockOf(doc.doc, themeId)) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.themeId === themeId) return fail("busy");
 if (removing.has(themeId)) return fail("busy");
 const scan = scanLocks();
 if (scan.error) return fail("io_error");   
 const victim = locksWith(themeId, scan.ok), trash = scan.bad.filter((b) => b.themeId === themeId);   
 if (!victim.length && !trash.length && !prevLockOf(doc.doc, themeId)) return fail("not_installed");
 removing.add(themeId);   
 try {
 

 let want = doc.doc.revision;
 const recheck = (cur) => {
 if (draining) return fail("unavailable");   
 if (!cur.ok) return snapErr(cur.error);
 if (lockOf(cur.doc, themeId)) return Object.assign(fail("busy"), { snapshot: snap(cur.doc) });
 for (const op of ops.values()) if (!op.finished && op.themeId === themeId) return fail("busy");
 if (cur.doc.revision !== want) return Object.assign(fail("revision_conflict"), { snapshot: snap(cur.doc) });
 return null;
 };
 if (prevLockOf(doc.doc, themeId) && typeof themeStore.prunePrevious === "function") {
 let pruned;
 try { pruned = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.doc.revision, themeId }); } catch (e) { pruned = fail("io_error"); }
 if (pruned.ok && pruned.changed !== false && pruned.doc) { try { cast(pruned.doc); } catch (e) {} if (isInt(pruned.doc.revision)) want = pruned.doc.revision; }
 doc = getDoc();
 if (!pruned.ok) { const bad = fail(pruned.error || "io_error"); if (pruned.doc) bad.snapshot = snap(pruned.doc); return bad; }
 const again = recheck(doc);
 if (again) return again;
 }
  
 const now2 = scanLocks();
 if (now2.error) return fail("io_error");
 for (const l of locksWith(themeId, now2.ok)) if (!victim.some((v) => v.digest === l.digest)) victim.push(l);
 for (const b of now2.bad.filter((x) => x.themeId === themeId)) if (!trash.some((x) => x.name === b.name)) trash.push(b);
 const own = new Set();
 for (const l of victim) for (const p of l.packages) own.add(p.rawSha256);
 for (const b of trash) for (const d of b.keep) own.add(d);
 for (const l of victim) { try { fs.unlinkSync(lP(l.digest)); } catch (e) { if (!e || e.code !== "ENOENT") return fail(delErr(e)); } }   
 for (const b of trash) { try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { if (!e || e.code !== "ENOENT") return fail(delErr(e)); } }
 const cur = getDoc();
 const doomed = gc(cur.ok ? cur.doc : null, themeId);
 

 healthApply((h) => { let changed = false; for (const table of ["held", "good"]) for (const d of Object.keys(h[table])) if (d.indexOf(themeId + "@") === 0) { delete h[table][d]; changed = true; } return changed ? undefined : false; });
 let freed = 0;
 for (const [name, bytes] of doomed) if (own.has(name)) freed += bytes;
 try { if (cur.ok) cast(cur.doc); } catch (e) {}   
 return { ok: true, snapshot: cur.ok ? snap(cur.doc) : null, freed };
 } finally { removing.delete(themeId); }
 }
 

 function healPrevious() {
 if (typeof themeStore.prunePrevious !== "function") return false;
 const got = rawDoc();
 if (!got.ok) return false;
 const missing = allDocPrevLocks(got.doc).filter((p) => p && fileState(lP(p.digest)) === "missing");
 if (!missing.length) return false;
 let rev = got.doc.revision, any = false;
 const step = (p) => themeStore.prunePrevious({ protocol: 1, expectedRevision: rev, themeId: p.themeId });
 const apply = (r) => { if (r && r.ok && r.changed !== false && r.doc) { any = true; rev = r.doc.revision; try { cast(r.doc); } catch (e) {} } };
 for (let i = 0; i < missing.length; i++) {
  try {
   const r = step(missing[i]);
   if (r && typeof r.then === "function") {
    return r.then((v) => { apply(v); return missing.slice(i + 1).reduce((ch, p) => ch.then(() => Promise.resolve(step(p)).then(apply, () => {})), Promise.resolve()).then(() => any, () => false); }, () => false);
   }
   apply(r);
  } catch (e) {}
 }
 return any;
 }
 



 const DIAG_SCRIPT = "(function(){function rd(k,f){try{d[k]=f()||null;}catch(e){d.err=(d.err||\"\")+k+\";\";}}var d={};try{d.t=performance.now();}catch(e){}rd(\"theme\",function(){var h=window.__raxThemeDiag;if(typeof h!==\"function\")return null;d.instance=h.__zuInstance||null;return h();});rd(\"scene\",function(){return window.__raxSceneStats;});rd(\"last\",function(){return window.__raxDiag;});return JSON.stringify(d);})()";
 const DIAG_KEYS = {
 theme: ["instances", "tickers", "listeners", "textures", "canvases", "audioContexts", "phase", "scene", "sceneReason", "appearance", "frozen", "animPhase", "dropped", "generation"],
 scene: ["frames", "costMs", "qualityTier", "qualityReason", "backend", "flakePath", "flakePathFallback", "visibleFlakes", "totalFlakes", "crystalCount", "flocCount", "softCount", "bokehCount", "streakCount", "flakeInstances", "pileMode", "pileUploads", "pileUploadBytes", "pileVertices", "pileTriangles", "pileGlsl", "lights"],
 last: ["stage", "reason", "at", "failures"],
 };
 function diagPick(src, keys) {
 if (!plain(src)) return null;
 const out = {};
 for (const k of keys) {
  if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
  const v = src[k];
  if (typeof v === "number") { if (Number.isFinite(v)) out[k] = v; }
  else if (typeof v === "boolean" || v === null) out[k] = v;
  else if (str(v)) out[k] = v.slice(0, 80);
 }
 return out;
 }
 async function diagRun(wc) {
 const res = await themeExec(wc, DIAG_SCRIPT, "zusage-theme-diag");
 if (!res || !res.ok) return fail(execFail(res));
 let raw = null;
 try { raw = str(res.result) && res.result.length <= 16384 ? JSON.parse(res.result) : null; } catch (e) { raw = null; }
 if (!plain(raw)) return fail("diag_failed");
 return { ok: true, diag: { t: typeof raw.t === "number" && Number.isFinite(raw.t) ? raw.t : null, instance: str(raw.instance) && raw.instance.length <= 32 ? raw.instance : null,
  theme: diagPick(raw.theme, DIAG_KEYS.theme), scene: diagPick(raw.scene, DIAG_KEYS.scene), last: diagPick(raw.last, DIAG_KEYS.last) } };
 }
 

 const diagInflight = new Map();
 function diag(wc) {
 const key = wc && wc.id;
 if (key === undefined || key === null) return diagRun(wc);
 const running = diagInflight.get(key);
 if (running) return running;
 const p = diagRun(wc).finally(() => { diagInflight.delete(key); });
 diagInflight.set(key, p);
 return p;
 }
 





 const HEX32 = /^[0-9a-f]{32}$/;
 function diagInstancesReq(req) {
 if (!Array.isArray(req.instances) || req.instances.length > 8) return null;
 const out = [];
 for (const it of req.instances) {
 if (!plain(it) || !xk(it, ["instance", "themeId"]) || !HEX32.test(it.instance) || !tidOk(it.themeId)) return null;
 out.push({ instance: it.instance, themeId: it.themeId });
 }
 const known = new Set(Object.keys(schemas()));   
 try { for (const t of (typeof TC.catalog === "function" ? TC.catalog() : [])) if (t && str(t.id)) known.add(t.id); } catch (e) {}
 for (const it of out) if (!known.has(it.themeId)) return null;
 return out;
 }
 



 const diagInstancesScript = (list) => "(function(){var D=window.__raxThemeDiags,has=Object.prototype.hasOwnProperty,take=function(v){if(typeof v===\"function\")v=v();return v===undefined?null:v;},q=" + JSON.stringify(list) + ",t=0,parts=[],scene=\"null\",trunc=false,i;" +
 "try{t=performance.now();}catch(e){}" +
 "for(i=0;i<q.length;i++){(function(e){var id=e.instance,r=null,s=null;" +
 "try{if(D&&typeof D===\"object\"&&has.call(D,id)){r=take(D[id]);s=\"instance\";}" +
 "else if(D&&typeof D===\"object\"&&has.call(D,e.themeId)){r=take(D[e.themeId]);s=\"theme\";}" +
 "else if(typeof window.__raxThemeDiag===\"function\"){r=take(window.__raxThemeDiag());s=\"legacy\";}" +
 "var cell=s===null?{error:\"unavailable\"}:{source:s,row:r};" +
 "try{parts.push('\"'+id+'\":'+JSON.stringify(cell));}catch(x2){parts.push('\"'+id+'\":{\"error\":\"error\"}');}}" +
 "catch(x){parts.push('\"'+id+'\":{\"error\":\"error\"}');}})(q[i]);}" +
 "try{var S=window.__raxSceneStats;if(typeof S===\"function\")S=S();if(S&&typeof S===\"object\")scene=JSON.stringify(S);}catch(x3){}" +
 "var body='';for(;;){body='{\"t\":'+JSON.stringify(t)+',\"rows\":{'+parts.join(',')+'},\"scene\":'+scene+(trunc?',\"truncated\":true':'')+'}';" +
 "if(body.length<=60000)break;" +
 "var dropped=false;" +
 "for(var j=parts.length-1;j>=0;j--){if(parts[j].indexOf('\\\"error\\\"')<0){parts[j]=parts[j].slice(0,parts[j].indexOf(':')+1)+'{\\\"error\\\":\\\"unavailable\\\"}';trunc=true;dropped=true;break;}}" +
 "if(!dropped){if(scene!=='null'){scene='null';trunc=true;}else{break;}}}" +
 "return body;})()";
 

 function diagRowPick(src) {
 if (!plain(src)) return null;
 const badKey = (k) => !str(k) || k.length > 64 || k === "__proto__" || k === "constructor" || k === "prototype";
 const scalar = (v) => typeof v === "number" ? Number.isFinite(v) : typeof v === "boolean" || v === null || (str(v) && v.length <= 64);
 const walk = (node, d) => {
 const out = {};
 let n = 0;
 for (const k of Object.keys(node)) {
 if (n >= 32 || badKey(k)) continue;
 const v = node[k];
 if (scalar(v)) { out[k] = v; n++; }
 else if (plain(v) && d < 2) { out[k] = walk(v, d + 1); n++; }
 }
 return out;
 };
 const row = walk(src, 1);
 return Object.keys(row).length ? row : null;
 }
 async function diagInstancesRun(wc, list) {
 const res = await themeExec(wc, diagInstancesScript(list), "zusage-theme-diag");
 if (!res || !res.ok) return fail(execFail(res));
 let raw = null;
 try { raw = str(res.result) && res.result.length <= 65536 ? JSON.parse(res.result) : null; } catch (e) { raw = null; }
 if (!plain(raw) || !plain(raw.rows)) return fail("diag_failed");
 const diags = {}, errors = {}, ids = list.map((e) => e.instance);
 


 const sc = plain(raw.scene) && str(raw.scene.instance) ? diagPick(raw.scene, DIAG_KEYS.scene) : null;
 for (const id of ids) {
 const e = raw.rows[id], ent = plain(e) ? e : null;
 let row = null, ec = null;
 if (!ent || (ent.error !== undefined && ent.error !== "unavailable" && ent.error !== "error")) ec = "invalid";
 else if (ent.error) ec = ent.error;
 else {
 row = diagRowPick(ent.row);
 if (!row) ec = "invalid";
 else {
 row.source = ent.source === "instance" || ent.source === "theme" || ent.source === "legacy" ? ent.source : "legacy";
 if (sc && Object.keys(sc).length && raw.scene.instance === id) row.scene = sc;
 }
 }
 diags[id] = row;
 if (ec) errors[id] = ec;
 }
 let truncated = raw.truncated === true;   
 for (;;) {   
 const body = { ok: true, t: typeof raw.t === "number" && Number.isFinite(raw.t) ? raw.t : now(), diags };
 if (Object.keys(errors).length) body.errors = errors;
 if (truncated) body.truncated = true;
 if (Buffer.byteLength(JSON.stringify(body), "utf8") <= 16384) return body;
 let dropped = false;
 for (let i = ids.length - 1; i >= 0; i--) { const id = ids[i]; if (diags[id] !== null) { diags[id] = null; if (!errors[id]) errors[id] = "unavailable"; truncated = true; dropped = true; break; } }
 if (!dropped) return body;
 }
 }
 const diagInstInflight = new Map();
 function diagInstances(list, wc) {
 const key = (wc && wc.id !== undefined && wc.id !== null ? String(wc.id) : "") + "|" + JSON.stringify(list);
 const running = diagInstInflight.get(key);
 if (running) return running;
 const p = diagInstancesRun(wc, list).finally(() => { diagInstInflight.delete(key); });
 diagInstInflight.set(key, p);
 return p;
 }
 const ACT = {
 "theme-get": () => { const got = getDoc(); return got.ok ? { ok: true, snapshot: snap(got.doc) } : snapErr(got.error); },
 "theme-apply": async (req) => (req.protocol !== 1 || !plain(req.candidate) || !isInt(req.expectedRevision) ? invalid() : wrap(await themeStore.apply({ protocol: 1, expectedRevision: req.expectedRevision, candidate: req.candidate }, { schemas: schemas() }), 1)),
 "theme-reset-config": async (req) => (req.confirmed !== true ? invalid() : wrap(await themeStore.reset({ confirmed: true }))),
 "theme-list": (req, wc) => list(wc),
 "theme-check": (req) => check(req),
 "theme-sync": (req) => syncAll(req),
 "theme-prefetch": (req, wc) => prefetch(req, wc),
 "theme-prepare": (req, wc) => prepare(req, wc),
 "theme-cancel": (req, wc) => {
 let op = str(req.operationId) ? ops.get(req.operationId) : null;
 


 if (!op && req.operationId === undefined && tidOk(req.themeId)) for (const o of ops.values()) if (!o.finished && o.themeId === req.themeId && o.wcId === (wc && wc.id)) { op = o; break; }
 if (!op || op.finished || op.wcId !== (wc && wc.id)) return fail("unknown_operation");
 return cancel(op) ? { ok: true } : fail("unknown_operation");
 },
 "theme-ready": (req, wc) => ready(req, wc),
 "theme-rollback": async (req) => {
 if (req.protocol !== 1 || !isInt(req.expectedRevision) || (req.themeId !== undefined && !tidOk(req.themeId))) return invalid();
 const doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return Object.assign(fail("revision_conflict"), { snapshot: snap(doc.doc) });
 const pks = Object.keys(docPrevLocks(doc.doc)).sort();
 const tid = req.themeId !== undefined ? req.themeId : (doc.doc.activeThemeIds && doc.doc.activeThemeIds.length === 1 && prevLockOf(doc.doc, doc.doc.activeThemeIds[0]) ? doc.doc.activeThemeIds[0] : pks[0]);
 const prev = tid ? prevLockOf(doc.doc, tid) : null;
 if (!prev) return fail("no_previous");
 if (!readLock(prev.digest + ".json")) {
 const st = fileState(lP(prev.digest));
 if (st !== "missing") { if (!restoreLock(prev)) return fail("integrity_failed"); }
 else {
 if (typeof themeStore.prunePrevious === "function") { const pr = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.doc.revision, themeId: prev.themeId }); if (pr && pr.ok && pr.changed !== false && pr.doc) { try { cast(pr.doc); } catch (e) {} } }
 return fail("no_previous");
 }
 }
 const ch = chain(prev); if (!ch.ok) return fail(ch.error || "integrity_failed");
 



 let rbSettings, rbSchema = null, rbRestore = null;
 const rbCur = plain(doc.doc.settings) && plain(doc.doc.settings[tid]) ? doc.doc.settings[tid] : null;
 if (rbCur && typeof TC.projectSettings === "function" && (rbSchema = schemaOfLock(prev))) {
 const r = TC.migrateSettings(rbSchema, rbCur);
 if (!r.ok) {
  const badKeys = Object.keys(rbCur).filter((k) => !Object.prototype.hasOwnProperty.call(rbSchema.fields, k)).slice(0, 32);
  noteTrialIncompat(tid, prev.digest, badKeys);
  return fail("invalid_config", { detail: { keys: badKeys } });   
 }
 if (r.incompatible) {
  const proj = TC.projectSettings(rbSchema, rbCur);
  if (!proj.ok) {
   noteTrialIncompat(tid, prev.digest, proj.keys || []);
   return fail("invalid_config", { detail: { keys: (proj.keys || []).slice(0, 32) } });   
  }
  try { writeSnapshot(tid, prev.digest, rbCur, proj.value); } catch (e) { return fail((e && e.code) === "invalid_config" ? "invalid_config" : "io_error"); }
  rbSettings = proj.value;
 } else {
  rbSettings = r.value;
  const tc = touchSnapshots(tid, rbCur);   
  if (tc.live && typeof TC.validateSettings === "function" && TC.validateSettings(rbSchema, tc.live.settings)) rbSettings = tc.live.settings, rbRestore = tc.live.lockDigest;
  else if (tc.live) noteSnapRestore(tid, "kept", "invalid");
  else if (tc.superseded) noteSnapRestore(tid, "kept", "edited");
 }
 if (rbSettings && stable(rbSettings) === stable(rbCur)) rbSettings = undefined;   
 }
 const rbReq = req.themeId !== undefined || rbSettings !== undefined ? Object.assign({ protocol: 1, expectedRevision: req.expectedRevision, themeId: tid }, rbSettings !== undefined ? { settings: rbSettings } : {}) : { protocol: 1, expectedRevision: req.expectedRevision };
 const res = await themeStore.rollback(rbReq, { schemas: rbSchema ? Object.assign({}, schemas(), { [tid]: rbSchema }) : schemas() });
 if (res && res.ok && res.doc) {
  const np = prevLockOf(res.doc, tid); if (np) markHeld(ident(np));
  const nl = lockOf(res.doc, tid); if (nl) markGood(ident(nl));
  if (rbRestore) {   
  try { fs.unlinkSync(snapFile(tid, rbRestore)); } catch (e) {}
  rbRestore = null;
  noteSnapRestore(tid, "restored", null);
  }
 }
 return wrap(res);
 },
 "theme-load": (req, wc) => load(req, wc),
 "theme-remove": (req, wc) => remove(req, wc),
 "theme-stats-get": () => themeStore.stats(null, false),
 "theme-stats-add": async (req) => (!plain(req.batch) || !deltaOk(req.batch.delta) ? invalid() : themeStore.stats(req.batch, false)),
 "theme-stats-clear": (req) => (req.confirmed !== true ? invalid() : themeStore.stats(null, true)),
 "theme-diag": (req, wc) => {
 if (req.instances === undefined) return diag(wc);   
 const list = diagInstancesReq(req);
 return list ? diagInstances(list, wc) : invalid();
 },
 };
 async function handleRequest(req, wc) {
 let result;
 try {
 healthSync(false);   
 { let warm = null; if (wc && !draining) { try { warm = warmDevSchemas(wc); } catch (e) {} }   
 if (warm) { try { await warm; } catch (e) {} } }
 const fn = plain(req) && str(req.action) ? ACT[req.action] : null;
 result = fn ? await fn(req, wc) : invalid();
 } catch (e) {
 LOG("theme action failed:", req && req.action, (e && e.message) || e);
 result = fail("io_error");
 }
 try { await deliverPluginRequest(wc, req && req.requestId, result); } catch (e) {}
 return result;
 }
 function forget(wcId) {
 loaded.delete(wcId);
 bootChains.delete(wcId);
 bootGen.set(wcId, (bootGen.get(wcId) || 0) + 1);
 for (const op of ops.values()) if (!op.finished && op.wcId === wcId) { if (cancel(op)) synced = false; }   
 for (const [token, entry] of Array.from(tTok)) if (entry.wcId === wcId) tTok.delete(token);
 if (!draining) try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}   
 }
 function sweep() {
 try {
 const cutoff = now() - STAGE_AGE;
 for (const sub of ["locks", "catalog", "objects", "."]) {   
 for (const name of ls(sub)) if (/\.tmp-[0-9a-f]{12}$/.test(name)) { const abs = path.join(assetsRoot, sub, name); try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {} }
 }
 

 for (const tid of ls("settings-snapshots")) {
 if (!tidOk(tid)) continue;
 for (const name of ls(path.join("settings-snapshots", tid))) {
 if (!/\.tmp-[0-9a-f]{12}$/.test(name)) continue;
 const abs = path.join(assetsRoot, "settings-snapshots", tid, name);
 try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {}
 }
 }
 if (!fs.existsSync(stg()) || flights.size) return;
 for (const name of fs.readdirSync(stg())) {
 if (!/\.part$/.test(name)) continue;
 const abs = path.join(stg(), name);
 try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {}
 }
 } catch (e) {}
 }
 function health() {
 try {
 for (const fn of [themeStore.get, themeStore.apply, themeStore.commit, themeStore.rollback, themeStore.reset, themeStore.stats, TC.lockDigest, TC.validateLock, TC.canonicalJson, parseThemeJson, deliverPluginRequest, broadcastTheme, themeExec, pushThemeEvent, onWebContentsGone]) {
 if (typeof fn !== "function") return { ok: false, detail: "theme deps missing" };
 }
 if (typeof assetsRoot !== "string" || !path.isAbsolute(assetsRoot) || !plain(themeTrust) || typeof themeTrust.configured !== "boolean") return { ok: false, detail: "theme wiring invalid" };
 return { ok: true };
 } catch (e) { return { ok: false, detail: "theme wiring invalid" }; }
 }
 return {
 activate(scopeArg) {
 try {
 const unsub = onWebContentsGone((wc) => { try { forget(wc && wc.id); } catch (e) {} });
 if (scopeArg && typeof scopeArg.addDisposer === "function") scopeArg.addDisposer(() => { try { unsub(); } catch (e) {} gcPending = false; if (gcTimer !== null) { try { clearTimeout(gcTimer); } catch (e) {} gcTimer = null; } });
 } catch (e) {}
 sweep();
 try { void healPrevious(); } catch (e) {}   
 


 try { const got = getDoc(), hv = got.ok ? healthRead() : null; if (hv) for (const l of allDocPrevLocks(got.doc).concat(allDocLocks(got.doc))) { const d = ident(l); if (d && !hv.good[d]) markRan(d); } gc(got.ok ? got.doc : null); } catch (e) {}
 

 try { const got2 = getDoc(); if (got2.ok && plain(got2.doc.settings)) for (const tid of ls("settings-snapshots")) if (tidOk(tid)) touchSnapshots(tid, got2.doc.settings[tid] || null); } catch (e) {}
 try {
 const devCfg = devLocalCfg();
 if (devCfg && typeof scope.watch === "function") {
  const watchers = [], timers = new Map();
  let bounceTimer = null;
  const bounce = (tid) => {
   try {
    const got = getDoc();
    if (!got.ok || !got.doc || !lockOf(got.doc, tid)) return;
    broadcastTheme({ __devBounce: 1, themeId: tid });
   } catch (e) {}
  };
  for (const tid of Object.keys(devCfg)) {
   const repo = typeof devCfg[tid] === "string" ? devCfg[tid] : "";
   if (!tidOk(tid) || !repo || !path.isAbsolute(repo)) continue;
   const dir = path.join(repo, "src", "theme-pack", tid);
   if (!fs.existsSync(dir)) continue;
   try {
    const w = scope.watch(dir, { persistent: false }, (_evt, name) => {
     if (name && !String(name).endsWith(".js")) return;
     if (timers.has(tid)) clearTimeout(timers.get(tid));
     timers.set(tid, setTimeout(() => { timers.delete(tid); bounce(tid); }, 220));
    });
    if (w) watchers.push(w);
    setTimeout(() => bounce(tid), 150);
   } catch (e) {}
  }
  if (scopeArg && typeof scopeArg.addDisposer === "function") {
   scopeArg.addDisposer(() => {
    for (const w of watchers) { try { w.close(); } catch (e) {} }
    for (const t of timers.values()) { try { clearTimeout(t); } catch (e) {} }
    timers.clear();
    if (bounceTimer) { try { clearTimeout(bounceTimer); } catch (e) {} bounceTimer = null; }
   });
  }
 }
 } catch (e) {}
 },
 health,
 


 quiesce() {
 draining = true;
 if (gcTimer !== null) { try { clearTimeout(gcTimer); } catch (e) {} gcTimer = null; }
 for (const op of Array.from(ops.values())) if (!op.finished) cancel(op);
 return scope.idle();
 },
 resume() { draining = false; if (gcPending && gcTimer === null) gcLater(); },   
 api: { handleRequest, debugOps: () => ops },
 };
 },
 };