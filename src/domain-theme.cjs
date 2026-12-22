"use strict";
/* 主题按需交付域（specs/theme-on-demand.md §4–§8）。安全不变量（§11）：下载字节只在隔离世界执行，
 * 对包内容只做字节级校验/解压/落盘/逐字拼装，不 require/eval/Function/vm.run；路径只由摘要/序号/锁摘要派生并经正则校验；
 * 每次载入重核对象字节与清单摘要，不看 mtime；占位或 test:true 信任根＝通道关闭，已安装主题照常离线运行。
 */
 const { scope, deps: { themeStore, themeContract, themeTrust, assetsRoot, parseThemeJson, deliverPluginRequest, broadcastTheme, themeExec, pushThemeEvent, onWebContentsGone, transport, themeTakeRequests },
 LOG, fs, path, crypto, zlib, https, setTimeout, clearTimeout, opTimeout } = __zusageBind(module);
 module.exports = { id: "theme", abi: 1, dependencies: [], stateVersion: 1,
 create() {
 const TC = themeContract;
 const CAT_MAX = 262144, LOCK_MAX = 65536, PKG_MAX = 8 * 1024 * 1024;
 const BOOT_MS = 8000, CONN_MS = 30000, TOTAL_MS = 60000, RETRY = [1000, 3000], HOPS = 3, PUSH_MS = 100, KEEP_MS = 60000, STAGE_AGE = 3600e3, UA = "zusage-theme/2", DRAIN_MS = 500;
 const HEX = /^[0-9a-f]{64}$/, ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, TID = /^(?!builtin\.)[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, VER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, MET = /^[a-z][A-Za-z0-9]{0,31}$/, ASSET = /^([0-9a-f]{64})\.(br|gz)$/;
 const ops = new Map(), flights = new Map(), tTok = new Map(), loaded = new Map();
 // theme-sync 每域代至多成功受理一次：浮层启动的自动同步只此一拍，同代重复调用一律 skipped（失败不置位，下次浮层起来再试）
 let synced = false, syncTried = false;
 const now = () => Date.now(), clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), fail = (error, x) => Object.assign({ ok: false, error }, x || {});
 const err = (c, m) => Object.assign(new Error(m || c), { code: c }), sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), rid = (n) => crypto.randomBytes(n).toString("hex");
 /* 以下四个是域内高频写法的收口（常驻预算紧，§14 按运行副本字节计）：live＝操作已取消即抛；step＝阶段检查点进度；
  * cbOf＝包的压缩字节（清单缺失记 0）；isInt＝安全整数判定。 */
 const corrupt = () => err("integrity_failed"), live = (op) => { if (op.cx) throw err("cancelled"); }, step = (op) => progress(op, null, true), keyOf = (p) => p.id + "@" + p.version, cbOf = (byKey, p) => (byKey.get(keyOf(p)) || { compressedBytes: 0 }).compressedBytes, isInt = Number.isSafeInteger;
 const str = (v) => typeof v === "string", plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
 let draining = false;   // 排水期（域热换）：监督核不再受理新的操作定时器，退避等待立即放行、由取消收尾
 const delay = (ms) => draining ? Promise.resolve() : new Promise((r) => { opTimeout(() => r(), ms); });
 const xk = (o, k) => plain(o) && Object.keys(o).length === k.length && k.every((x) => Object.prototype.hasOwnProperty.call(o, x));
 const tidOk = (v) => str(v) && v.length <= 64 && TID.test(v);
 const pkOk = (v) => { if (typeof v !== "string" || v.length > 160) return false; const a = v.lastIndexOf("@"); return a > 0 && a < v.length - 1 && ID.test(v.slice(0, a)) && VER.test(v.slice(a + 1)); };
 const newer = (a, b) => { const p = (v) => (VER.test(String(v)) ? String(v).split(".").map(Number) : null), x = p(a), y = p(b); return !!x && !!y && (x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]); };
 const oP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad object digest"); return path.join(assetsRoot, "objects", d); };
 const lP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad lock digest"); return path.join(assetsRoot, "locks", d + ".json"); };
 const eP = (n) => { if (!isInt(n) || n < 1) throw err("io_error", "bad sequence"); return path.join(assetsRoot, "catalog", n + ".json"); };
 const stg = () => path.join(assetsRoot, "staging");
 const fsErr = (e) => (e && e.code === "ENOSPC" ? "no_space" : e && (e.code === "EBUSY" || e.code === "ETXTBSY") ? "file_in_use" : "io_error"), delErr = (e) => (e && (e.code === "EBUSY" || e.code === "ETXTBSY" || e.code === "EPERM" || e.code === "EACCES") ? "file_in_use" : fsErr(e));   // 删除类：Windows 上被占用的文件回 EPERM／EACCES，同样是「稍后可重试」
 const wAtom = (abs, data) => { /* 目录一律递归建、0700：数据根在首次应用前不存在（缺父链的非递归 mkdir＝ENOENT），建过之后已存在
  * （非递归 mkdir＝EEXIST）——两种都是真机首装/二次清单的 io_error 来源（2026-12-17 隔离实例实测）；数据根若由本域
  * 先建，必须是私有目录（存储 worker 的 private root 检查）。 */
 const t = abs + ".tmp-" + rid(6); try { fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 448 }); fs.writeFileSync(t, data, { mode: 384 }); fs.renameSync(t, abs); } catch (e) { try { fs.unlinkSync(t); } catch (e2) {} throw e; } };
 const trustOk = () => !!(themeTrust && themeTrust.configured === true && plain(themeTrust.trust));
 const pUrl = (url) => { // 无 userinfo/IPv6 字面量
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
 const hopOk = (url, s) => { const g = pUrl(url); return !g || g.port !== s.port || s.hs.indexOf(g.host) < 0 ? err("unsafe_redirect") : null; }; // 每跳端口=源端口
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
 const fmtBad = p.format !== "iife-factory" || (p.compression !== "br" && p.compression !== "gzip"), apiBad = p.hostApi !== 1; // 结构描述包同为工厂壳（§4.4 只认一种格式）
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
 const cats = () => {
 const names = ls("catalog");
 const out = [];
 for (const name of names) {
 const m = /^([0-9]{1,9})\.json$/.exec(name);
 if (!m) continue;
 try {
 const bytes = fs.readFileSync(path.join(assetsRoot, "catalog", name)), cat = catJsonOf(bytes);
 if (cat && cat.sequence === Number(m[1]) && vCatOk(cat)) out.push({ sequence: Number(m[1]), digest: sha(bytes), bytes, cat });
 } catch (e) {}
 }
 return out.sort((a, b) => a.sequence - b.sequence);
 };
 const topCat = () => { const h = cats(); return h.length ? h[h.length - 1] : null; };
 /* 时间戳的 ISO 形式（秒级、无毫秒）：清单的 issuedAt 上界校验与过期判定共用。
  * 清单过期判定（规格 §5：只拦新安装——首装与更新都算，已验证锁离线运行不受影响）。缓存清单过期后，更新意图与
  * 「有更新」提示都不再采信它（2026-12-17 PR #976 审查：过期清单照常落盘，此前更新意图与列表不复查有效期）。
  * 边界与规格、发布工具同为 now > expiresAt：expiresAt 那一秒仍有效（此前写成 <=，比规格早一秒；第二轮审查对齐）。 */
 const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"), catExpired = (cat) => cat.expiresAt < iso(now());
 /* 盘上清单回读时重跑全部结构规则（§4.4）：只看「能解析」会让半截／被改坏的清单照样驱动更新、选锁与版本冲突判定（T16）。
  * 通道未配置时只查结构（已安装主题照常离线运行）。 */
 const vCatOk = (cat) => { try { vCat(cat, trustOk() ? themeTrust.trust : { channel: cat.channel }); return true; } catch (e) { return false; } };
 /* 统一资源锁读取（Theme Engine 3.1 R02／R03）。锁目录里每个 <digest>.json 只经这里进入业务流程：常规文件、非符号链接、
  * 严格 JSON、结构自洽（TC.validateLock 重算 digest）、文件名＝内容摘要。不合格的先按可信来源重建——配置文档内嵌的锁、
  * 窗口已载入或在途操作手里的锁、盘上清单按 mkLock 重算——重建后回读复核才放行；重建不了的隔离成坏锁：不进候选集合、
  * 不拖垮列表与别的主题，其正文里出现过的对象摘要保守视为仍被引用（GC 推迟回收、记录原因）。此前只比对 digest 字段：内容被改
  * 而字段保留的锁会带着坏结构进流程（accept 的版本冲突循环抛「packages is not iterable」→ 所有主题的检查／首装全成 version_conflict）。 */
 const lockJson = (raw) => parseThemeJson(raw.toString("utf8"), LOCK_MAX), parseLock = (raw) => { try { const lock = lockJson(raw); return plain(lock) && TC.validateLock(lock) ? lock : null; } catch (e) { return null; } };
 function readLock(name) {
 try {
 const abs = path.join(assetsRoot, "locks", name), lst = fs.lstatSync(abs);
 if (!lst.isFile() || lst.isSymbolicLink() || lst.size > LOCK_MAX) return null;
 const lock = parseLock(fs.readFileSync(abs));
 return lock && lock.digest === name.slice(0, -5) ? lock : null;
 } catch (e) { return null; }
 }
 /* 把可信来源的锁写回 <digest>.json（临时文件＋原子替换）并回读复核；写不了／复核不过返回 null，坏锁原地隔离 */
 function restoreLock(lock) {
 if (!TC.validateLock(lock)) return null;
 try { wAtom(lP(lock.digest), JSON.stringify(lock)); } catch (e) { return null; }
 schKey = null;
 return readLock(lock.digest + ".json");
 }
 function trustedLocks() {
 const out = [], got = rawDoc();
 if (got.ok) { out.push(got.doc.lock); out.push(got.doc.previous); }
 loaded.forEach((l) => out.push(l));
 ops.forEach((o) => out.push(o.lock));
 return out;
 }
 let lockRepairs = 0;   // 最近一次扫描重建／归位的锁数（诊断用）
 /* 本代已试过重建且失败的坏锁：键＝文件名:大小:mtime + 可信来源签名（域最近一次读配置是否成功、盘上清单各文件的名字／大小／修改时间）——
  * 文件与可信来源都没变就不再重试（读路径不反复读配置与清单）；清单后来补回、同名重写，或配置从读不出恢复成可读，签名变了会再试一次。
  * 只记「读没读得出」不记 revision：读不出时缺了最主要的可信来源（文档里的锁），恢复后就该再试；可读期间配置换锁不会让坏锁变得可修
  * （写进配置的锁都先过了载入核对），每次配置写入不必多试。扫描开头的「读没读得出」可能是上一次读的旧值（theme-check／theme-sync
  * 先接受清单、后读配置），所以记失败时用试过之后的值 */
 let docOk;   // 域最近一次读配置是否成功（读不出为 false；本代还没读过为 undefined）
 const badTried = new Map();
 function scanLocks() {
 const out = [], bad = [];
 lockRepairs = 0;
 /* 盘上清单签名：清单按序号落盘，同名文件可能从半截被重写成完好的，所以除了文件名还要大小与修改时间；盘上清单只有最近几份，逐个 lstat 便宜 */
 let srcSig = null;
 const sourceSig = () => {
 if (srcSig === null) srcSig = String(docOk) + "|" + ls("catalog").sort().map((name) => { try { const l = fs.lstatSync(path.join(assetsRoot, "catalog", name)); return name + "@" + l.size + ":" + l.mtimeMs; } catch (e) { return name + "@-"; } }).join(",");
 return srcSig;
 };
 let scanCats = null;   // 本次扫描读到的盘上清单（按需、只读一遍）
 const repaired = () => { schKey = null; };   // 锁目录内容变了：结构描述集的缓存作废
 const triedKey = (abs, name) => { try { const l = fs.lstatSync(abs); return name + ":" + l.size + ":" + l.mtimeMs; } catch (e) { return name + "::"; } };
 for (const name of ls("locks")) {
 if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
 const digest = name.slice(0, -5), abs = path.join(assetsRoot, "locks", name);
 let raw = null, lock = null, fixed = null;
 try { const lst = fs.lstatSync(abs); if (lst.isFile() && !lst.isSymbolicLink() && lst.size <= LOCK_MAX) raw = fs.readFileSync(abs); } catch (e) {}
 if (raw !== null) lock = parseLock(raw);
 if (lock && lock.digest === digest) { out.push(lock); continue; }
 if (lock) {   // 文件名与内容摘要不一致：内容自洽就归位；正确名字已存在＝多余副本，删掉
 try { lockRepairs++; if (readLock(lock.digest + ".json")) fs.unlinkSync(abs); else fs.renameSync(abs, lP(lock.digest)); fixed = readLock(lock.digest + ".json"); repaired(); } catch (e) {}   // 只有正确名字下的文件本身有效时这份副本才算多余，否则它可能是唯一的好副本：改名覆盖过去
 if (fixed) { const i = bad.findIndex((b) => b.digest === lock.digest); if (i >= 0) bad.splice(i, 1); }   // 正名文件本轮先被当成坏锁、现已被这份副本盖好：同一次扫描里不再算坏
 } else if (!(raw === null || badTried.has(triedKey(abs, name) + "|" + sourceSig()))) {   // 读不到字节（瞬时 I/O）不记；本代对这把坏锁（文件与可信来源都没变）已经试过：不再读配置、清单重建
 let cand = trustedLocks().find((l) => l && l.digest === digest) || null;
 if (!cand) { if (!scanCats) scanCats = cats(); for (const c of scanCats) { for (const th of Array.isArray(c.cat.themes) ? c.cat.themes : []) { if (!plain(th)) continue; try { const l = mkLock(c.cat, c.bytes, th); if (l.digest === digest) { cand = l; break; } } catch (e) {} } if (cand) break; } }   // 多把坏锁共用同一次清单读取
 if (cand) { fixed = restoreLock(cand); if (fixed) { lockRepairs++; repaired(); } }
 if (!fixed) { srcSig = null; badTried.set(triedKey(abs, name) + "|" + sourceSig(), true); }   // 记「试过之后」的签名：上面找可信锁时刚读过配置，读没读得出以那一次为准（扫描开头的值可能是上一次读的旧值）
 }
 if (fixed) out.push(fixed);
 else bad.push({ name, digest, keep: raw ? raw.toString("latin1").match(/[0-9a-f]{64}/g) || [] : [] });
 }
 return { ok: out, bad };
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
 const hist = cats();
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
 /* 对象读取只此一处：读一次、验一次（常规文件、非链接、字节数与摘要相符）→ 返回核对过的原始字节；不符返回 null。
  * 载入核对拿到的字节直接交给引导脚本逐字拼装：执行的就是核对过的字节（关掉「核对与交付之间再读一次盘」的窗口，§15.7），
  * 一次操作里同一对象不再被读三遍、算三遍摘要。 */
 function objRead(p) {
 try {
 const f = oP(p.rawSha256), lst = fs.lstatSync(f);
 if (!lst.isFile() || lst.isSymbolicLink() || lst.size !== p.rawBytes) return null;
 const buf = fs.readFileSync(f);
 return buf.length === p.rawBytes && sha(buf) === p.rawSha256 ? buf : null;
 } catch (e) { return null; }
 }
 const objOk = (p) => objRead(p) !== null;
 const catLoad = (seq) => { const raw = fs.readFileSync(eP(seq)); return { raw, cat: catJson(raw) }; };
 const catSt = (cat) => { try { return vCat(cat, trustOk() ? themeTrust.trust : { channel: cat.channel }); } catch (e) { return null; } };
 /* 载入核对（§6.1）：内存锁自洽；盘上锁自洽且与内存锁同摘要（损坏时就地按内存锁重建后回读——内存锁来自配置文档、已核对的扫描
  * 或已接受的清单，都是可信来源）；每个对象字节与摘要相符；清单在盘且摘要相符；锁的包集合＝清单里该主题的依赖闭包、逐包摘要
  * 与字节数一致（少一项会让未核对的对象绕过载入核对）；hostApi 一致。bufs 里已有核对过的字节就不再读盘。 */
 /* allowCreate：只有活动锁的文件丢了才按内存锁重建（崩溃丢文件的自愈）；previous／别的锁文件缺失＝主题已被删除，
  * 不复活（否则回滚会写回一把没有对象的锁，留下一个永远失败的回滚按钮）。存在但损坏的照样就地重建。 */
 function chain(lock, bufs, allowCreate) {
 const no = () => ({ error: "integrity_failed" });
 try {
 if (!TC.validateLock(lock)) return no();
 if (!readLock(lock.digest + ".json")) { if (!allowCreate && !fs.existsSync(lP(lock.digest))) return no(); if (!restoreLock(lock)) return no(); }
 const out = bufs || new Map();
 for (const p of lock.packages) if (!out.has(p.rawSha256)) { const b = objRead(p); if (!b) return no(); out.set(p.rawSha256, b); }
 let e;
 try { e = catLoad(lock.catalogSequence); } catch (e2) { return no(); }
 if (sha(e.raw) !== lock.catalogDigest) return no();
 const theme = Array.isArray(e.cat.themes) ? e.cat.themes.find((x) => plain(x) && x.id === lock.themeId && x.version === lock.version) : null;
 if (!theme || theme.hostApi !== lock.hostApi) return no();
 const closure = topo(e.cat, theme);
 if (closure.length !== lock.packages.length || !lock.packages.every((p) => closure.indexOf(keyOf(p)) >= 0)) return no();
 for (const p of lock.packages) {
 const cp = Array.isArray(e.cat.packages) ? e.cat.packages.find((x) => plain(x) && keyOf(x) === keyOf(p)) : null;
 if (!cp || cp.rawSha256 !== p.rawSha256 || cp.rawBytes !== p.rawBytes) return no();
 }
 return { ok: true, cat: e.cat, theme, bufs: out };
 } catch (e3) { return no(); }
 }
 /* 版本健康（R01）：失败候选与用户回滚过的版本按锁摘要记在 assets/health.json（状态记录与不可变资源摘要关联，不动被签名覆盖的
  * 内容）。选锁＝活动锁，否则该主题「未判失败」的锁里序号最高的；全部判失败才退回最高序号那把（留给出手重试，试运行照常把门）。
  * 失败记录只认明确属于该版本的终态（init_failed／integrity_failed），取消、窗口销毁、网络、revision 冲突一律不记；
  * 7 天过期、首帧成功即清除；自动同步按次数退避（10 分钟→1 小时→24 小时）跳过，手动检查／重试／更新不受影响。 */
 const FAIL_TTL = 7 * 86400e3, FAIL_BACKOFF = [600e3, 3600e3, 86400e3], SYNC_BACKOFF = [30e3, 120e3, 600e3, 3600e3], VERSION_FAULTS = ["init_failed", "integrity_failed"];
 let healthMem = null;
 const hP = () => path.join(assetsRoot, "health.json");
 function healthRead() {
 if (healthMem) return healthMem;
 let h = null;
 try { h = parseThemeJson(fs.readFileSync(hP()).toString("utf8"), 65536); } catch (e) {}
 healthMem = { failed: plain(h) && plain(h.failed) ? h.failed : {}, held: plain(h) && plain(h.held) ? h.held : {}, sync: plain(h) && plain(h.sync) ? h.sync : {} };
 return healthMem;
 }
 function healthWrite() {
 const h = healthRead(), empty = !Object.keys(h.failed).length && !Object.keys(h.held).length && !Object.keys(h.sync).length;
 try { if (empty) fs.unlinkSync(hP()); else wAtom(hP(), JSON.stringify({ schema: 1, failed: h.failed, held: h.held, sync: h.sync })); } catch (e) {}
 }
 /* 记账身份＝主题@版本：入口包摘要——与清单序号无关（锁摘要把 catalogSequence／catalogDigest 算了进去：清单一重新编号，
  * 按锁摘要记的回滚保留就失效，自动同步会把用户更回刚回滚的版本）。 */
 const ident = (lock) => { if (!lock || !Array.isArray(lock.packages)) return null; const entry = lock.packages.find((p) => p.id === lock.themeId); return lock.themeId + "@" + lock.version + ":" + (entry ? entry.rawSha256 : lock.digest); };
 const failedNow = (d) => { const f = healthRead().failed[d]; return !!f && VERSION_FAULTS.indexOf(f.error) >= 0 && isInt(f.at) && f.at <= now() && now() - f.at < FAIL_TTL; };   // 只认两类失败码（文件可被本机改写，不下发任意文本）；at 在未来＝时钟回拨，按过期
 const cooling = (d) => { const f = healthRead().failed[d]; return !!f && failedNow(d) && now() - f.at < FAIL_BACKOFF[Math.min(f.count || 1, FAIL_BACKOFF.length) - 1]; };
 const heldNow = (d) => !!healthRead().held[d];
 const markFailed = (d, error) => { if (!d) return; const h = healthRead(), prev = h.failed[d] || {}; h.failed[d] = { error, count: (prev.count || 0) + 1, at: now() }; healthWrite(); };
 const clearFailed = (d) => { if (!d || !healthRead().failed[d]) return; delete healthRead().failed[d]; healthWrite(); },
 markGood = (d) => { if (!d) return; const h = healthRead(); if (h.failed[d] || h.held[d]) { delete h.failed[d]; delete h.held[d]; healthWrite(); } };
 const markHeld = (d) => { if (!d) return; const h = healthRead(); if (!h.held[d]) { h.held[d] = { at: now() }; healthWrite(); } };
 /* 健康记录的清理：盘上锁、配置文档里都再没有这个身份的，一并清掉（gc 与启动维护时做） */
 function healthPrune(doc, files) {
 const h = healthRead(), live = new Set((files || []).map(ident));
 if (doc) { live.add(ident(doc.lock)); live.add(ident(doc.previous)); }
 let changed = false;
 for (const d of Object.keys(h.failed)) if (!live.has(d)) { delete h.failed[d]; changed = true; }
 for (const d of Object.keys(h.held)) if (!live.has(d)) { delete h.held[d]; changed = true; }
 if (changed) healthWrite();
 }
 const pickAmong = (list) => { const good = list.filter((l) => !failedNow(ident(l))); return (good.length ? good : list)[0] || null; };
 const pickLock = (doc, t, files) => (doc && doc.lock && doc.lock.themeId === t ? doc.lock : pickAmong(locksWith(t, files)));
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
 const HEADERS = { "user-agent": UA, "accept-encoding": "identity" }; // 固定头，不带凭据
 function race(p, ms, onTimeout) {
 return new Promise((resolve, reject) => {
 let done = false;
 const t = opTimeout(() => { if (!done) { done = true; try { onTimeout && onTimeout(); } catch (e) {} reject(err("timeout")); } }, ms);
 Promise.resolve(p).then((v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } }, (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
 });
 }
 /* 生产下载通道（规格 §5）：transport 注入点缺省时用内核 https 服务逐请求建连。证书按系统信任库校验
  * （不传 ca、不放宽校验）；不跟随重定向（每跳由 open() 过白名单）；连接/空闲 CONN_MS、单请求总时长 TOTAL_MS。
  * 失败一律带网络类 code（ECONNRESET／timeout／offline），由上层做有界重试与镜像切换。 */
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
 /* 响应没读完就断（res.complete=false）也算重置：否则半包会被当成正常 EOF 走字节数不符的校验分支 */
 read: () => it.next().then((x) => { if (x.done) { if (killed) throw err(killed); if (!res.complete) throw err("ECONNRESET"); return null; } return x.value; }, (e) => { throw err(killed || netFail(e).code); }),
 abort: () => { try { res.destroy(); req.destroy(); } catch (e) {} } });
 });
 const total = setTimeout(kill, TOTAL_MS);   // 单请求总时长（含正文）
 if (total.unref) total.unref();
 req.on("close", () => clearTimeout(total));
 req.on("error", (e) => { if (!done) { done = true; reject(killed ? err(killed) : netFail(e)); } });
 req.setTimeout(CONN_MS, kill);   // 连接与正文空闲共用 socket 空闲窗口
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
 if (fl) { fl.current = res; if (fl.aborted) { try { res.abort(); } catch (e) {} throw err("cancelled"); } }   // 跳间（上一跳已 abortCurrent）被取消：新到的响应立即释放
 const st = Number(res.status) || 0;
 if (st >= 300 && st < 400 && res.headers && res.headers.location) {
 if (fl) fl.current = null;
 try { res.abort(); } catch (e) {}   // 非终态响应的连接不等正文，立即释放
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
 try { wAtom(oP(cp.rawSha256), rawBuf); } catch (e) { throw err(fsErr(e)); }   // EACCES／EPERM／EROFS 等裸 errno 不外传给面板，一律归类
 return rawBuf;   // 已核对、已落盘的原始字节：调用方直接留用，载入核对不再读盘
 }
 }
 async function retries(s, cp, fl, onDelta) {
 for (let a = 0; ; a++) {
 try { return await dl1(s, cp, fl, onDelta); }
 catch (e) {
 const code = (e && e.code) || "offline";
 if (code === "cancelled" || fl.aborted) throw err("cancelled");
 if (!netErr(code) || a >= RETRY.length) throw e;
 await delay(RETRY[a]); // 有界退避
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
 if (last && last.code === "ECONNRESET") throw err("offline"); // §10 归「离线」类
 throw last || err("offline");
 }
 async function dlShared(op, cp, base) {
 const key = cp.compressedSha256;
 let fl = flights.get(key);
 if (fl && fl.settled) { flights.delete(key); fl = null; } // 最后等待者已放手（退避期 promise 未落定）：另起航班，不让新操作搭上必败的旧航班
 if (!fl) {
 fl = mkFlight(key);
 flights.set(key, fl);
 fl.promise = runFlight(fl, cp, (n) => { for (const fn of fl.listeners) fn(n); }).finally(() => { if (flights.get(key) === fl) flights.delete(key); }); // 只清自己：落定时表里可能已是另起的新航班
 }
 fl.waiters.add(op.id);
 op.flights.add(fl);
 const ln = (n) => { op.rcv = Math.min(op.tot, Math.max(op.rcv, base + n)); progress(op); };
 fl.listeners.add(ln);
 /* 本操作被取消时立即离场：别的窗口还在等同一航班，航班本身照常跑完；此前取消的操作要挂在航班上直到它落定（单请求最长 60 s），
  * 期间本窗口一直 busy。onCx 由 cancel() 触发，离场即摘。 */
 let off = null;
 const own = new Promise((_, reject) => { off = () => reject(err("cancelled")); op.cxs.add(off); });   // 每次等待各有自己的信号（同一操作的两个 worker 可同时在等）
 try {
 const got = await Promise.race([fl.promise, own]); // 先 await 再 +=：复合赋值在 await 前读旧值
 op.tr += cp.compressedBytes;
 if (got && op.bufs) op.bufs.set(cp.rawSha256, got);   // 航班核对过的字节留用（同一 Buffer 只读共享）
 } catch (e) {
 if ((e && e.code) === "cancelled" && !op.cx) throw err("offline");
 throw e;
 } finally {
 op.cxs.delete(off);
 fl.listeners.delete(ln);
 fl.waiters.delete(op.id);
 op.flights.delete(fl);
 if (!fl.waiters.size && !fl.settled) { fl.settled = true; fl.abort(); } // 最后等待者取消才真停
 }
 }
 function plan(op, lock, byKey) {
 const missing = [];
 let cached = 0;
 for (const p of lock.packages) { const b = objRead(p); if (!b) missing.push(p); else { op.bufs.set(p.rawSha256, b); cached += p.rawBytes; } }   // 在盘对象：这一遍核对的结果留给 verify／trial 用
 op.tot = missing.reduce((n, p) => n + cbOf(byKey, p), 0);
 op.cached = cached; // 缓存命中字节（§5.10）
 op.rcv = 0;
 return missing;
 }
 function spaceOk(missing, byKey) { /* §5.9 空间预检：缺失包的 compressedBytes＋rawBytes 之和再加 16 MiB 余量，不够就在动网络之前判 no_space。
  * 数据根可能尚未建（首装）——查最近的已存在祖先目录；平台不支持查询时跳过，写入期的 ENOSPC 仍归 no_space。 */
 try {
 let dir = assetsRoot;
 for (; !fs.existsSync(dir) && path.dirname(dir) !== dir; dir = path.dirname(dir));
 const st = fs.statfsSync(dir);
 return st.bsize * st.bavail >= 16777216 + missing.reduce((n, p) => n + p.rawBytes + cbOf(byKey, p), 0);
 } catch (e) { return true; }
 }
 async function dlMissing(op, missing, byKey) {
 if (!missing.length) return;
 if (!spaceOk(missing, byKey)) {   // 预检不过：先做一次安全回收（无引用对象、陈旧临时文件；在途操作的目标包都在可达集里）再判
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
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
 step(op); // 每包完成检查点
 }
 };
 await Promise.all([worker(), worker()]); // 并发 ≤2
 }
 function progress(op, patch, force) {
 if (!op.wc || (op.finished && !patch)) return;   // 终态只推一次：一个 worker 失败收尾后，兄弟 worker 的共享航班还在滴流（只有 finish 自己的终态能再推）
 const stage = patch && patch.stage ? patch.stage : op.stage, terminal = stage === "done" || stage === "failed" || stage === "cancelled", t = now();
 if (!terminal && !force && t - op.lp < PUSH_MS) return;
 op.lp = t;
 pushThemeEvent(op.wc, Object.assign({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: ++op.seq, stage, received: op.rcv, total: op.tot, cancellable: op.canc }, patch || {}));
 }
 const mkOp = (wc, req) => ({ id: rid(12), wcId: wc && wc.id, wc, themeId: req.themeId, intent: req.intent, rev: req.expectedRevision,
 lang: req.lang === "en" ? "en" : "zh", tokens: req.tokens, stage: "resolve", seq: 0, rcv: 0, tot: 0, canc: true, cx: false,
 tr: 0, cached: 0, lock: null, byKey: null, instance: null, nonce: null, token: null, error: null, detail: null, finished: false, pf: false,
 lp: 0, rdy: null, cjc: null, tt: null, dw: [], flights: new Set(), cxs: new Set(), bufs: new Map(), rep: 0, changed: false });
 /* SnowFX 4.1 设置迁移的读路径：主进程读文档（含 mount/settings 下发之前）统一走 getDoc——
  * get(schemas) 在内存里补齐旧代设置并应答新文档，随后这里节流发起一次 CAS 事务把迁移原子写回；
  * 写回成功才 broadcastTheme（窗口看到的快照与盘上逐字节一致）。节流：同一签名只发一次，
  * 失败 5 s 后随下一次读取重试（迁移应答始终是内存补齐的，写回失败不影响本进程行为，原存盘不动）。 */
 const sawDoc = (got) => { docOk = !!(got && got.ok); return got; };   // 域读配置的两个入口都经这里记下「读没读得出」（坏锁重试签名用；读不出要记成 false，恢复后才会再试）
 const rawDoc = () => sawDoc(themeStore.get());
 /* 热换安全（SnowFX 4.1 本机部署）：contract／store 由冷层 inject-main 在启动时加载并作为服务注入，域可以先于它们换代——
  * 运行中的旧 store／contract 没有 migrate(schemas)／migrateSettings。能力探测：旧服务在时迁移整体不跑，文档原样应答、
  * 旧代主题照常服务；新的 contract／store 落盘后待完全重启，届时迁移自然生效。 */
 const MIG = typeof themeStore.migrate === "function" && typeof themeContract.migrateSettings === "function";
 var migSig = null, migDone = false, migAt = 0, lastIncompatSig = null;
 const getDoc = () => {
 const got = MIG ? themeStore.get(schemas()) : themeStore.get();
 var incompatSig = got.ok && Array.isArray(got.incompatible) && got.incompatible.length ? got.incompatible.join(",") : null;
 if (incompatSig && incompatSig !== lastIncompatSig) { lastIncompatSig = incompatSig; try { LOG("theme settings incompatible with installed schema (kept as-is):", incompatSig); } catch (e) {} }
   else if (!incompatSig) lastIncompatSig = null;   /* 审查 2 MINOR-2：同一签名只记一次日志，读路径高频不刷 */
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
 /* 清单拉取在途合并：同一时刻的多次拉取（双窗口同时首装、自动同步与手动检查撞车）共用一次网络；失败后自动同步按
  * 次数退避（30 秒→2 分钟→10 分钟→1 小时，记在 health.sync），手动路径的任何一次成功拉取都清掉退避（R09）。 */
 let catFlight = null;
 const pullCat = async () => {
 if (!trustOk() || !srcs().length) throw err("channel_unconfigured");
 if (!catFlight) catFlight = fCat(srcs()).finally(() => { catFlight = null; });
 const out = accept(await catFlight);
 if (out.ok) syncRecovered();
 return out;
 };
 const syncCooling = () => { const b = healthRead().sync; return !!b.fails && isInt(b.at) && b.at <= now() && now() - b.at < SYNC_BACKOFF[Math.min(b.fails, SYNC_BACKOFF.length) - 1]; };   // at 在未来＝时钟回拨，不退避
 const syncFailed = () => { const h = healthRead(); h.sync = { fails: (h.sync.fails || 0) + 1, at: now() }; healthWrite(); };
 const syncRecovered = () => { const h = healthRead(); if (h.sync.fails) { h.sync = {}; healthWrite(); } };
 async function resolve(op) {
 const got = getDoc();
 if (!got.ok) throw err(cfgErr(got.error));
 if (got.doc.revision !== op.rev) throw err("revision_conflict");
 const have = pickLock(got.doc, op.themeId);
 /* 用既有锁：包表取自它的清单；盘上清单缺失／损坏时联网补一次（接受即落盘），补不回按完整性失败处理（此前是 io_error） */
 const keep = async () => {
 op.lock = have;
 try { op.byKey = catByKey(have); return; } catch (e) {}
 let accepted = null;
 try { accepted = await pullCat(); } catch (e) {}
 op.byKey = accepted && accepted.ok ? catByKey(have) : null;
 if (!op.byKey) throw corrupt();
 };
 if (op.intent === "redownload") {
 if (!have) throw err("not_installed");
 op.lockBad = !readLock(have.digest + ".json");   // 锁文件读不出：修复（扫描或下面核对时按可信来源重建）算一处，收尾前记一次
 await keep();
 return;
 }
 if (op.intent === "update") {
 if (!have) throw err("not_installed");
 const top = topCat();
 if (!top || catExpired(top.cat)) throw err(top ? "expired_catalog" : "offline"); // 缓存清单已过期：不从它装新版本
 const theme = top.cat.themes.find((x) => plain(x) && x.id === op.themeId), st = catSt(top.cat);
 if (!theme) throw err("not_installed");
 /* 与 apply／check 同口径：hostApi 或格式不支持的主题不可更新（此前直接按清单建锁——白下载全部对象、落一把必被载入核对拒绝的死锁） */
 if (!st || !st.inst.has(op.themeId)) throw err((st && st.te.get(op.themeId)) || "not_installed");
 if (!newer(theme.version, have.version)) { await keep(); op.same = true; return; }
 op.lock = mkLock(top.cat, top.bytes, theme);
 op.byKey = keyMap(top.cat.packages);
 return;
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
 if (last && last.code === "ECONNRESET") last = err("offline"); // §10 归「离线」类（与对象下载同口径）
 throw last || err("offline");
 }
 async function verify(op) {
 for (const p of op.lock.packages) {   // plan 核对过／航班留用的字节直接复用，只补读没有的（不再整包重算一遍）
 live(op);
 if (!op.bufs.has(p.rawSha256)) { const b = objRead(p); if (!b) throw corrupt(); op.bufs.set(p.rawSha256, b); }
 }
 }
 /* 安装＝原子写锁；盘上已有同名锁时必须是严格有效且逐项一致的内容才复用（此前只比对 digest 字段：内容损坏而字段保留的锁
  * 永远不会被重写，之后每次载入核对都 integrity_failed）；写完回读验证。 */
 function install(op) {
 const name = op.lock.digest + ".json";
 if (!readLock(name)) { try { wAtom(lP(op.lock.digest), JSON.stringify(op.lock)); } catch (e) { throw err(fsErr(e)); } }
 if (!readLock(name)) throw corrupt();
 }
 const execFail = (res) => (res && res.error === "unsupported_target" ? "unsupported_host" : res && res.error === "compile_failed" ? "integrity_failed" : "init_failed");
 async function trial(op) {
 const v = chain(op.lock, op.bufs);
 if (!v.ok) throw err(v.error);
 op.instance = rid(16); // §9.2：instance／nonce 均为 32 位小写十六进制（包 activate 断言；原 rid(4) 只有 8 位，真机一执行即抛 invalid boot ids）
 op.nonce = rid(16);
 const res = await deliver(op.wc, op.lock, v, op.lang, op.tokens, op.instance, op.nonce, "zusage-theme-boot-" + op.lock.digest.slice(0, 12), () => live(op));
 if (!res || !res.ok) throw err(execFail(res), "exec failed");
 const doc = getDoc(), runtime = doc.ok && doc.doc.runtime ? doc.doc.runtime : { quality: "adaptive" };
 /* 等待执行结果期间已被取消：包已在隔离世界里 activate（实例已建）。把实例交给窗口、随即以取消收尾——会话收到终态当场销毁它；
  * 不注册令牌、不起 8 秒定时器（此前照样注册、照样推 trial，候选实例要挂到超时才拆）。 */
 if (op.cx) {
 pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: rid(16), settings: trialSettings(op, doc), runtime });
 throw err("cancelled");
 }
 op.token = rid(16);
 tTok.set(op.token, { operationId: op.id, wcId: op.wcId });
 pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: op.token,
 settings: trialSettings(op, doc), runtime });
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
 clearFailed(ident(op.lock));   // 真实首帧＝本机可运行的证明：清掉失败记录（回滚保留要到提交成功才解除）
 }
 async function commit(op) {
 const res = await themeStore.commit({ protocol: 1, expectedRevision: op.rev, themeId: op.themeId, lock: op.lock, settings: settingsFor(op.themeId) });
 if (!res || !res.ok) throw err((res && res.error) || "io_error");
 op.changed = res.changed !== false;
 markGood(ident(op.lock));   // 提交成功：失败记录与回滚保留一并解除
 if (op.changed) {
 let doc = res.doc;
 if (!doc) { const got = getDoc(); doc = got.ok ? got.doc : null; }
 try { if (doc) cast(doc); } catch (e) {}   // 配置已落盘＝提交成功；广播失败不能把这次提交报成 io_error（各窗口靠下一份快照对齐）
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
 op.bufs = null;   // 核对过的字节随操作结束释放
 op.stage = error ? "failed" : op.cx ? "cancelled" : "done";
 /* 版本健康（R01）：明确属于该版本的失败终态记一笔（取消／网络／配置冲突不记，op.cx 的失败也不记）；首帧成功或提交成功即清。
  * 自动同步据此按次数退避跳过该候选，手动重试不受影响。 */
 if (error && !op.cx && VERSION_FAULTS.indexOf(error) >= 0 && op.lock) markFailed(ident(op.lock), error);
 /* 自动同步门闩回滚：syncAll 的 synced 只覆盖「拉清单」自身的失败路径；清单同步成功后由渲染端自动发起的更新
  * 若以错误收场（典型：窗口不可见时试运行拿不到首帧，BOOT_MS 后 init_failed），原先不回滚——同代主题域内
  * 之后每次浮层启动都被 skipped，直到宿主完全重启（2026-12-21 真机：清单 506 已接受、新锁已备好，主题连停三轮
  * 热重载不升）。出错即放开，下次浮层启动重试；用户取消的不放开——尊重取消，不在下次启动又自动去更。 */
 if (error && error !== "cancelled" && !op.cx) synced = false;
 progress(op, { stage: op.stage, error: error || undefined, detail: detail || undefined, transferred: op.tr, cached: op.cached, cancellable: false }, true);
 op.endedAt = now();
 for (const w of op.dw.splice(0)) w();
 setTimeout(() => { ops.delete(op.id); }, KEEP_MS);   // 定时器可能被排水栅栏丢弃：另按 endedAt 惰性清理（见 pruneOps）
 }
 /* 已结束操作的记录保留 KEEP_MS 供面板查询；定时器被栅栏丢弃时记录会永久留在表里（列表一直多一条 done），所以每次读表前按时间清一遍 */
 function pruneOps() {
 const cutoff = now() - KEEP_MS;
 for (const [id, o] of ops) if (o.finished && isInt(o.endedAt) && o.endedAt < cutoff) ops.delete(id);
 }
 /* 操作在途期间的定向取件：内核的常规取件聚焦 1s、失焦可见 5s 一拍（规则 28），切回默认时排进窗口队列的 theme-cancel 会晚于下载结束
  * 才被取走——白下一趟，失焦窗口里下载还在卡片上走完（2026-12-19 隔离实例）。从受理到试运行开始之前，域每 DRAIN_MS 取走该窗口
  * theme- 前缀的请求进域（与内核试运行期的定向取件 #32 同一个原语、同一条回执路径；页内一次性 splice，同一条请求不会被两边各取一次）；
  * 进试运行前或操作结束即停（试运行期间由内核的定向取件接手，它在 trial 事件推出时启动）。取件是已受理操作自己的事，走 opTimeout（排水期照常触发）。取走即必须分发：
  * 请求已从页面队列摘除，常规轮询不会再见到它。 */
 const drains = new Map();   // wc → { timer, stopped }
 const WRITES = ["theme-prepare", "theme-prefetch", "theme-remove", "theme-rollback", "theme-apply", "theme-reset-config"];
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
 /* 取走即必须分发：请求已从页面队列摘除，常规轮询不会再见到它。排水期取回的写类请求不能进旧代（栅栏下新操作起不了定时器，会一直挂着）：回 unavailable 让渲染端重发 */
 for (const req of Array.isArray(list) ? list : []) {
 if ((draining || d.stopped) && req && WRITES.indexOf(req.action) >= 0) { try { void deliverPluginRequest(wc, req.requestId, { ok: false, error: "unavailable" }); } catch (e) {} continue; }
 void handleRequest(req, wc).catch(() => {});   /* handleRequest 自带回执兜底，这里只防它自己抛出去 */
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
 /* 「校验并修复」（redownload 意图）：锁与对象都完好就到此为止——不试用不提交，终态带 detail.same／checked（面板说「未发现损坏」）；
  * 有损坏才重取缺失／损坏的对象（完好的共享依赖照常复用），照旧走试运行＋提交。 */
 op.rep += missing.length;
 await dlMissing(op, missing, op.byKey);
 live(op);
 op.stage = "verify";
 step(op);
 await verify(op);
 if (op.intent === "redownload") {
 /* 「校验并修复」收尾前照旧过一遍载入核对（锁文件、清单摘要、闭包；对象已在 verify 核对）：锁与对象完好时此前直接收尾，
  * 清单被改坏查不出来——面板说「未发现损坏」而载入仍 integrity_failed。缺对象时不在这里查（要先补下） */
 const lockBad = op.lockBad || !readLock(op.lock.digest + ".json");   // resolve 时就坏（途中被扫描或别的窗口修好）、或 resolve 之后才坏（下面核对重建）：都算一处
 const chk = chain(op.lock, op.bufs, true);   // 允许按 op.lock（pickLock 选出的可信锁）重建缺失的锁文件，否则文件丢失时在重建之前就失败
 if (!chk.ok) throw err(chk.error);
 if (lockBad) op.rep++;
 if (!op.rep) return finish(op, null, { same: true, checked: op.lock.packages.length });
 }
 if (op.same) return finish(op, null, { same: true }); // 已是最新：完整性照验，不试用不提交；终态带 detail.same，面板据此摘掉过期的「可更新」并说明
 live(op);
 op.stage = "install";
 step(op);
 install(op);
 live(op);
 if (op.pf) return finish(op, null, { prefetched: true });   // 预取到此为止：不试运行不提交（提交＝应用，非激活主题绝不静默切换）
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
 if (op.changed) gcLater();   // 成功换锁后延迟清理：旧版本若无引用稍后回收，不挡渲染与输入
 } catch (e) {
 const code = (e && e.code) || "io_error";
 /* 未分类异常（没有错误码的）只回 io_error，原因必须留痕——否则真机上只剩一个 io_error 无从排查（截断、不外传） */
 if (!e || !e.code) { try { LOG("theme operation failed:", String(e && e.stack || e).slice(0, 300)); } catch (e9) {} }
 if (code === "cancelled" || op.cx) { op.cx = true; finish(op, null); }
 else finish(op, code, e && e.detail);
 } finally { drainStop(op.wc, drain); }
 }
 function cancel(op) {
 if (op.finished || !op.canc) return false; // 提交段不可取消：让操作做完，由快照仲裁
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
 /* 成功换锁后的延迟清理（R07）：合并调度（同一时刻至多一个）、空闲账定时器（排水期不触发——换代中途旧域不能去删新域在途操作的对象） */
 let gcTimer = null, gcPending = false;
 const GC_MS = 30000;
 function gcRun() { gcTimer = null; gcPending = false; try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {} }
 function gcLater() {
 gcPending = true;   // 排水会撤掉定时器、栅栏下也排不上：resume() 时补排，不等下一次提交
 if (gcTimer !== null) return;
 gcTimer = setTimeout(gcRun, GC_MS) || null;
 }
 /* 可达性（§5）＝活动锁 ∪ previous ∪ 其余锁文件引用的包 ∪ 进行中操作的目标包 ∪ 仍被窗口载入的锁 ∪ 每个主题最高序号的锁。
  * 坏锁的引用关系无法确认：其正文里出现过的对象摘要一律保留（推迟清理，不因解析失败误删可能仍被使用的共享资源），
  * 有坏锁在时清单文件也不清（留作日后重建的来源）。返回实际删掉的对象摘要（卸载按它核算释放字节）。 */
 function gc(doc, drop) {
 if (!doc) return new Map();   // 配置读不出：文档里的活动锁与回滚锚点都看不到，照常回收会把在用版本当「没人引用」删掉——失败关闭，什么都不删
 const scan = scanLocks(), files = scan.ok, anchors = [], add = (l) => { if (l && str(l.digest) && HEX.test(l.digest)) anchors.push(l); };
 add(doc && doc.lock);
 if (!(drop && doc && doc.previous && doc.previous.themeId === drop)) add(doc && doc.previous); // 被显式删除的主题不再当回滚锚点
 loaded.forEach(add);
 ops.forEach((o) => { if (!o.finished) add(o.lock); });
 const newest = new Map();
 for (const l of files) { const c = newest.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) newest.set(l.themeId, l); }
 newest.forEach(add);
 const keep = new Set(anchors.map((l) => l.digest)), reach = new Set(), seqs = new Set();
 for (const l of files) {
 if (!keep.has(l.digest)) { try { fs.unlinkSync(lP(l.digest)); } catch (e) {} continue; }
 for (const p of l.packages) reach.add(p.rawSha256);
 seqs.add(l.catalogSequence);
 }
 for (const l of anchors) { for (const p of l.packages) reach.add(p.rawSha256); seqs.add(l.catalogSequence); }
 const refs = new Set(anchors.map((l) => l.digest)), stale = now() - 7 * 86400e3, stillBad = [];
 for (const b of scan.bad) {
 let referenced = refs.has(b.digest);
 try { referenced = referenced || fs.statSync(path.join(assetsRoot, "locks", b.name)).mtimeMs > stale; } catch (e) {}
 if (referenced) { stillBad.push(b); for (const d of b.keep) reach.add(d); }
 else { try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { stillBad.push(b); for (const d of b.keep) reach.add(d); } }   // 无人引用的坏锁留 7 天（给重建留机会）后清走，不让它永久钉住清单回收
 }
 scan.bad = stillBad;
 const names = ls("objects"), doomed = new Map();
 for (const name of names) if (HEX.test(name) && !reach.has(name)) { try { const n = fs.statSync(oP(name)).size; fs.unlinkSync(oP(name)); doomed.set(name, n); } catch (e) {} }
 const hist = cats(), maxSeq = hist.length ? hist[hist.length - 1].sequence : 0;
 if (!scan.bad.length) for (const s of hist) if (s.sequence < maxSeq && !seqs.has(s.sequence)) { try { fs.unlinkSync(eP(s.sequence)); } catch (e) {} }
 for (const name of ls("catalog")) if (/^[0-9]{1,9}\.env$/.test(name)) { try { fs.unlinkSync(path.join(assetsRoot, "catalog", name)); } catch (e) {} }   // 退役信封（v816 前的 <seq>.env）顺带回收
 healthPrune(doc, files);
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
 function devLocalEntry(themeId, version, cat) {
  try {
   const cfg = devLocalCfg();
   const repo = cfg && typeof cfg[themeId] === "string" ? cfg[themeId] : "";
   if (!repo || !path.isAbsolute(repo)) return null;
   const dir = path.join(repo, "src", "theme-pack", themeId);
   const ext = path.join(repo, "src", "overlay", "05-theme-external.js");
   if (!fs.existsSync(dir) || !fs.existsSync(ext)) return null;
   const parts = [fs.readFileSync(ext, "utf8")];
   for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js")).sort()) parts.push(fs.readFileSync(path.join(dir, f), "utf8"));
   let body = parts.join("\n").replace(/^var PKG_VERSION = "[^"]+";$/m, 'var PKG_VERSION = "' + version + '";');
   /* 工作树里的依赖行可能已前移（如 schema 升版）而本机锁里还是旧号：按锁的清单把 __raxRequire("<id>@…") 对齐到已装版本，
    * 否则引导脚本在「缺包」上抛、实例起不来（2026-12-21 snowtale.schema 1.1.0→1.1.1 真机 init_failed）。 */
   for (const p of (cat && Array.isArray(cat.packages) ? cat.packages : [])) {
    if (!p || typeof p.id !== "string" || p.id === themeId || typeof p.version !== "string" || !/^[0-9A-Za-z._-]+$/.test(p.id)) continue;
    body = body.replace(new RegExp('__raxRequire\\("' + p.id + '@[^"]*"\\)', "g"), '__raxRequire("' + p.id + "@" + p.version + '")');
   }
   LOG("theme dev-local override:", themeId + "@" + version, dir);
   return "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})";
  } catch (e) { return null; }
 }
 /* 引导脚本分两段（R08）：BOOT 里的 instance／nonce 每次随机，写进脚本体就让脚本体每次都是新字符串——冷层 vm.Script 的语法校验
  * 永远命中不了 V8 编译缓存（约 1.6 MB 同步编译约 25 ms，占一次载入主线程块的九成；同一字符串第二次编译≈0 ms）。改为先投一段极小
  * 脚本把 BOOT 写进隔离世界的 window，再投「与锁一一对应」的固定脚本体：同一把锁第二次起编译≈0 ms。两段都经 themeExec（位置卫兵＋
  * 只编译不运行的语法校验＋执行同一份字符串，§8.3 不变）。按窗口串行投递：同一窗口的实载与试用（同锁重下时并存）不能交错，
  * 否则后到的脚本体可能读到另一段 BOOT。 */
 const bootChains = new Map(), bootGen = new Map();   // 投递代际：窗口导航／销毁时前进，两段之间换了文档就不再投脚本体
 function bootScript(lock, cat, theme, lang, tokens, instance, nonce, bufs) {
 const boot = { instance, nonce, themeId: lock.themeId, version: lock.version, lockDigest: lock.digest, lang: lang === "en" ? "en" : "zh", tokens };
 const L = ["(function(){", "var BOOT=window.__raxBoot;",
 "if(!BOOT||!/^[0-9a-f]{32}$/.test(String(BOOT.instance))||!/^[0-9a-f]{32}$/.test(String(BOOT.nonce)))throw new Error('rax theme: boot missing');",   // 固定文本里的形状断言：BOOT 段落到旧文档、本段落到新文档时失败关闭
 "var M=Object.create(null);",
 "function __raxRequire(k){var m=M[k];if(!m)throw new Error('rax theme: missing package '+k);return m;}",
 "function __raxRegister(k,f){var e={};f(__raxRequire,e);M[k]=Object.freeze(e);}", "var ENTRY=" + JSON.stringify(theme.entry) + ";"];
 for (const key of topo(cat, theme)) {
 const p = cat.packages.find((x) => keyOf(x) === key);
 const devSrc = key === theme.entry ? devLocalEntry(lock.themeId, lock.version, cat) : null;
 const verified = bufs && bufs.get(p.rawSha256);
 L.push("__raxRegister(" + JSON.stringify(key) + "," + (devSrc || (verified || fs.readFileSync(oP(p.rawSha256))).toString("utf8")) + ");");
 }
 L.push("var p=__raxRequire(ENTRY).pkg;", "if(!p||typeof p.activate!=='function')throw new Error('rax theme: entry missing pkg.activate');",
 "var inst=p.activate({instance:BOOT.instance,nonce:BOOT.nonce,themeId:BOOT.themeId,version:BOOT.version,lockDigest:BOOT.lockDigest,lang:BOOT.lang,tokens:BOOT.tokens,post:function(m){window.postMessage(m,'*');}});",
 "if(!inst||typeof inst.handle!=='function'||typeof inst.dispose!=='function')throw new Error('rax theme: bad instance');", "return BOOT.instance;", "})();");
 return { pre: "window.__raxBoot=" + JSON.stringify(boot) + ";", main: L.join("\n") };
 }
 /* gate：两段之间复查（试用操作在此期间被取消就不再投脚本体——包还没 activate，没有实例要收拾） */
 async function deliver(wc, lock, v, lang, tokens, instance, nonce, label, gate) {
 const b = bootScript(lock, v.cat, v.theme, lang, tokens, instance, nonce, v.bufs), key = wc && wc.id, gen = bootGen.get(key) || 0;
 const moved = () => (bootGen.get(key) || 0) !== gen;
 const prev = bootChains.get(key) || Promise.resolve();
 const next = prev.then(async () => {
 if (moved()) return fail("unsupported_target");
 const pre = await themeExec(wc, b.pre, label + "-boot");
 if (!pre || !pre.ok) return pre;
 if (moved()) return fail("unsupported_target");   // BOOT 段与脚本体之间窗口导航了：新文档里没有 BOOT，不投
 if (gate) gate();
 return themeExec(wc, b.main, label);
 });
 bootChains.set(key, next.catch(() => {}));
 return next;
 }
 function tokensOk(v) { /* 节点总数（两顶层组＋全部键）≤ 256：现行 ZU_TOKENS 载荷 88 节点，按约 3 倍余量留口；
  * 原上限 64 连现行载荷都拒（真机「操作失败」根因之一）。 */
 if (!plain(v) || Object.keys(v).length !== 2 || !plain(v.scene) || !plain(v.color)) return false; // 顶层恰为 scene+color（包内断言）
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
 /* snapshot 就是 v2 文档本身（与 broadcastTheme 的载荷同形）：渲染端 client 对回执与广播走同一套 zuThemeValidDoc */
 const cfgErr = (e) => e === "io_error" || e === "unsupported_schema" ? e : "corrupt_config", /* 存储错误码原样透传：io_error 提示「重试」，只有真损坏才引导「重置主题配置」 */
 snap = (doc) => clone(doc), snapErr = (e) => fail(cfgErr(e), { revision: null });
  /* 文档换锁（切回默认／更新提交／回滚／重置）即清窗口账本：旧锁的实例由各窗口的会话在快照到达时销毁，
  * 主进程收不到「卸载」消息，不清账的话旧锁会一直当可达锚点——删除主题时承诺可释放的字节并不释放、
  * 还被误报成「与其他主题共用」（2026-12-17 隔离宿主 #19）。 */
 const cast = (doc) => { for (const [k, l] of loaded) if (!doc.lock || l.digest !== doc.lock.digest) loaded.delete(k); broadcastTheme(doc); };
 const wrap = (r, ch) => { if (r.ok && r.changed) { try { cast(r.doc); } catch (e) {} } if (!r.ok) { const bad = fail(r.error || "io_error"); if (r.doc) bad.snapshot = snap(r.doc); return bad; } /* 冲突回执带权威文档 */ const out = { ok: true, snapshot: snap(r.doc) }; if (ch) out.changed = !!r.changed; return out; };
 const invalid = () => fail("invalid_request");
 /* 结构描述包（<theme>.schema）与工具产出同形：可选的首行注释＋固定工厂壳，壳内恰好一处 `__raxExports.schema = <JSON 字面量>;`。
  * 主进程不执行下载内容（§11）：只按壳形切出字面量再 parseThemeJson；多一条语句、壳形不符、字面量不合法都视为没有结构描述。 */
 const SCHEMA_SHELL = "(function (__raxRequire, __raxExports) {\n\"use strict\";\n__raxExports.schema = ";
 function schemaOf(text) {
 const c = text.startsWith("/* raxbox-theme-pkg ") ? text.indexOf("*/\n") : -1, body = c > 0 ? text.slice(c + 3) : text;
 if (body.indexOf(SCHEMA_SHELL) !== 0 || !body.endsWith(";\n})\n")) return null;
 const obj = parseThemeJson(body.slice(SCHEMA_SHELL.length, -5), 65536);
 return TC.validateSchemaAsset(obj) ? obj : null;
 }
 /* 主题设置：文档里没有该主题的键（首次安装、尚未提交）时取结构描述的 defaults——包挂载要求设置键齐全，
  * 空对象会被包判 invalid mount payload（真机新装即 fault）。试用事件与首次提交都从这里取。 */
 const settingsFor = (themeId) => { const got = getDoc(), cur = got.ok ? got.doc.settings[themeId] : null; return plain(cur) ? cur : (schemas()[themeId] || {}).defaults || {}; };
 /* SnowFX 4.1：试用设置按「试用锁自己钉住的 schema 包」对齐——更新试用时活动锁还是旧版（旧 schema 键集），
  * 不按试用锁迁移的话新包挂载会收到旧代设置、在精确校验处 fault（init_failed），key-adding 更新流走不通。
  * 读不到试用锁的 schema（包缺失／损坏）时回退活动口径，不阻塞试用。 */
 function trialSettings(op, doc) {
 const cur = doc.ok && plain(doc.doc.settings[op.themeId]) ? doc.doc.settings[op.themeId] : null;
 const entry = op.lock && Array.isArray(op.lock.packages) ? op.lock.packages.find((p) => p.id === op.themeId + ".schema") : null;
 let schema = null;
 if (entry) { try { schema = schemaOf(fs.readFileSync(oP(entry.rawSha256)).toString("utf8")); } catch (e) {} }
 /* 审查 B P3：读不到试用锁的 schema 时不能回退 cur（旧代键集会让新包在精确校验处 fault）——回退缺省。
  * 实际到不了这里：试用锁的对象在 §6.1 载入核对阶段已按摘要验过，schema 读不出即 integrity_failed。 */
 if (!schema) return (schemas()[op.themeId] || {}).defaults || {};
 if (!MIG) return cur || schema.defaults || {};
 const r = TC.migrateSettings(schema, cur || schema.defaults);
 return r.ok ? r.value : (cur || schema.defaults || {});
 }
 /* 结构描述包解析顺序：活动锁优先（读路径的迁移以「当前挂载的包」为准），其余按清单序号新→旧——
  * 原先 readdir 任意序＋seen 首见即取，活动锁排在末尾的 take 实际上是死代码；多个锁并存（更新试用、回滚锚点）
  * 时解析结果不确定，这里收敛为确定序。 */
 /* 结果缓存（R08）：结构描述集只随「配置文档的锁／revision」与「锁目录里的文件名」变化；键不变就不再扫锁目录、读对象、解析
  * 结构描述（getDoc 每次都要它，是读路径上最重的一步）。扫描重建／归位过锁时键作废。 */
 var schKey = null, schCache = null;
 function schemas() {
 const got = rawDoc(), key = (got.ok ? got.doc.revision + ":" + (got.doc.lock ? got.doc.lock.digest : "-") : "!") + "|" + ls("locks").filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).sort().join(",");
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
    obj.fields.scene.values = ["hockey", "fishing", "kite", "skating", "random"];
   }
   out[lock.themeId] = obj;
  }
 } catch (e) {}
 };
 if (got.ok && got.doc.lock) take(got.doc.lock);
 for (const lock of locks().sort((a, b) => b.catalogSequence - a.catalogSequence)) take(lock);
 schKey = key; schCache = out;
 return out;
 }
 function list(wc) {
 pruneOps();
 /* 一次扫描、一次读文档（此前同一次列表请求要扫 7 遍锁目录、读 3 遍配置）；版本号按「选锁」口径报——活动锁，否则该主题未判失败的
  * 最高序号锁（R01：失败候选的版本不得顶替在用版本）；failed＝最新候选的失败记录（面板据此说明「更新失败，继续使用 x」）；
  * rollback＝previous 指向的锁在盘且自洽（无有效 previous 时不给可执行的回滚）。 */
 const got = getDoc(), doc = got.ok ? got.doc : null, scan = scanLocks(), files = scan.ok, newest = new Map(), byTheme = new Map();
 for (const l of files) {
 const c = newest.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) newest.set(l.themeId, l);
 if (!byTheme.has(l.themeId)) byTheme.set(l.themeId, []);
 byTheme.get(l.themeId).push(l);
 }
 const top = topCat(), st = top ? catSt(top.cat) : null;   // 过期清单不产生「有更新」（见 catExpired）；hostApi／格式不支持的主题也不标「可更新」
 const none = { reclaimable: 0, shared: false }, themes = [Object.assign({ id: "builtin.native", state: "builtin", installedVersion: null, bytes: { raw: 0, compressed: 0 } }, none)];
 const listed = new Set(["builtin.native"]);
 /* 引用基线：窗口已载入的锁、进行中操作的目标包、坏锁正文里出现过的摘要（引用关系无法确认，一律不算可释放） */
 const base = new Set(), digests = (set, l) => { if (l && Array.isArray(l.packages)) for (const p of l.packages) set.add(p.rawSha256); };
 loaded.forEach((l) => digests(base, l)); ops.forEach((o) => { if (!o.finished) digests(base, o.lock); });
 for (const b of scan.bad) for (const d of b.keep) base.add(d);
 /* 删除该主题实际可释放的原始字节，以及是否与其他主题／活动锁／上一个锁共用依赖（面板区分展示，共用依赖保留）。 */
 const freed = (themeId, own) => {
 const reach = new Set(base), seen = new Set(); let bytes = 0, shared = false;
 digests(reach, doc && doc.lock);
 if (doc && doc.previous && doc.previous.themeId !== themeId) digests(reach, doc.previous);
 for (const [id, arr] of byTheme) if (id !== themeId) for (const l of arr) digests(reach, l);
 for (const l of own) for (const p of l.packages) { if (reach.has(p.rawSha256)) shared = true; else if (!seen.has(p.rawSha256)) { seen.add(p.rawSha256); bytes += p.rawBytes; } }
 return { reclaimable: bytes, shared };
 };
 const rollOk = !!(doc && doc.previous && readLock(doc.previous.digest + ".json"));
 const view = (id, active, own, bytes) => {
 const run = active ? doc.lock : pickAmong(own), top2 = newest.get(id);
 let latest;
 if (top && !catExpired(top.cat)) { const th = top.cat.themes.find((x) => plain(x) && x.id === id); if (th && (!run || newer(th.version, run.version)) && (!st || st.inst.has(id))) latest = { version: th.version, sequence: top.sequence }; }
 const f = run && top2 && top2.digest !== run.digest && failedNow(ident(top2)) ? healthRead().failed[ident(top2)] : null;
 return Object.assign({ id, state: active ? "active" : top2 ? (latest ? "update" : "installed") : "available", installedVersion: run ? run.version : null,
 bytes: bytes || (run ? { raw: run.packages.reduce((n, p) => n + p.rawBytes, 0), compressed: 0 } : { raw: 0, compressed: 0 }), latest, rollback: rollOk },
 f ? { failed: { error: f.error, count: f.count || 1, version: top2.version } } : null, top2 ? freed(id, own) : none);
 };
 let catalog = [];
 try { catalog = themeContract && typeof themeContract.catalog === "function" ? themeContract.catalog() || [] : []; } catch (e) {}
 for (const entry of catalog) {
 if (listed.has(entry.id) || !entry || typeof entry.id !== "string") continue;
 listed.add(entry.id);
 themes.push(view(entry.id, !!(doc && doc.lock && doc.lock.themeId === entry.id), byTheme.get(entry.id) || [], entry.bytes || { raw: 0, compressed: 0 }));
 }
 for (const [themeId, lock] of newest) {
 if (listed.has(themeId)) continue;
 listed.add(themeId);
 themes.push(view(themeId, !!(doc && doc.lock && doc.lock.themeId === themeId), byTheme.get(themeId) || []));
 }
 const operations = [];
 for (const op of ops.values()) operations.push({ operationId: op.id, themeId: op.themeId, intent: op.intent, stage: op.stage, seq: op.seq, received: op.rcv, total: op.tot, cancellable: op.canc && !op.finished && op.wcId === (wc && wc.id), own: op.wcId === (wc && wc.id), error: op.error });   // own＝本窗口发起：面板只采纳本窗的失败记录
 return { ok: true, themes, operations, catalog: top ? { sequence: top.sequence, digest: top.digest, expiresAt: top.cat.expiresAt || null } : null,
 channel: trustOk() ? String(themeTrust.trust.channel || "") : null, diagnostics: { loadedWindows: loaded.size, flights: flights.size, corruptLocks: scan.bad.length, lockRepairs } };
 }
 async function check(req) {
 if (!tidOk(req.themeId)) return fail("invalid_request");
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return fail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return fail(accepted.error);
 if (accepted.replayed) return fail("replayed_catalog");
 if (accepted.expired) return fail("expired_catalog");
 const doc = getDoc(), existing = doc.ok ? pickLock(doc.doc, req.themeId) : null;
 const theme = accepted.cat.themes.find((x) => plain(x) && x.id === req.themeId);
 if (!theme || !accepted.inst.has(req.themeId)) return existing ? { ok: true, current: existing.version } : fail(accepted.te.get(req.themeId) || "not_installed");
 /* 与 list() 同口径：已装版本不比目录旧时没有可更新的版本，latest 为 null——此前连比已装更低的版本也照样报，面板据此标「可更新」，
  * 点「更新并应用」却在 resolve() 里按「已是最新」原地保持（2026-12-19 隔离实例）。未安装时照常报目录版本。 */
 return { ok: true, current: existing ? existing.version : null, latest: existing && !newer(theme.version, existing.version) ? null : { version: theme.version, sequence: accepted.sequence } };
 }
 function prepare(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || ["apply", "update", "redownload"].indexOf(req.intent) < 0 || !isInt(req.expectedRevision) || req.expectedRevision < 0 || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en")) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 pruneOps();
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, req);
 ops.set(op.id, op);
 const p = run(op);
 if (typeof scope.track === "function") scope.track(p); else void p;
 return { ok: true, operationId: op.id };
 }
 /* 自动同步（插件发版后把已装主题包更到最新，§8.1 增补）：每域代一次，先枚举已装主题（锁去重取最新）再拉清单——
  * 没装过主题的用户零网络。只报「目录版本比已装新」的已装主题；目录已下架或 hostApi 不符的主题不带 latest，
  * 渲染端不会动它（下架主题照常离线可用）。清单回放／过期不置位，下次浮层起来重试。执行驱动在渲染端：
  * 活动主题的更新要窗口试运行＋提交，非激活主题走 theme-prefetch 只到落锁（见 prefetch）。 */
 async function syncAll() {
 if (synced) return { ok: true, skipped: true };
 const installed = new Map();
 for (const l of locks()) { const c = installed.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) installed.set(l.themeId, l); }
 if (!installed.size) { synced = true; return { ok: true, themes: [] }; }
 /* 上次自动同步失败后的有界退避：只拦「新一代域的第一次」自动同步（浮层频繁重载／离线时不重复联网）；同代内的重试照旧放行
  * （门闩回滚的既有语义）；手动检查／更新的任何一次成功拉取都清掉退避。 */
 if (!syncTried && syncCooling()) return { ok: true, skipped: true, backoff: true };
 syncTried = true;
 synced = true;   // 先占门再打网络：并发第二窗口一律 skipped（下方失败路径回滚，允许同代重试）
 const bail = (error) => { synced = false; if (error !== "channel_unconfigured") syncFailed(); return fail(error); };   // 通道未配置不走网络，不计退避
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return bail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return bail(accepted.error);
 if (accepted.replayed) return bail("replayed_catalog");
 if (accepted.expired) return bail("expired_catalog");
 const doc = getDoc();   // 清单校验过后现取：拉清单的数秒窗口内主题被切换时，active 以当前文档为准
 const themes = [];
 for (const [themeId, lock] of installed) {
 const active = !!(doc.ok && doc.doc.lock && doc.doc.lock.themeId === themeId), cur = active ? doc.doc.lock : lock;
 const th = accepted.cat.themes.find((x) => plain(x) && x.id === themeId);
 let latest = null;
 if (th && accepted.inst.has(themeId) && newer(th.version, cur.version)) {
 /* 用户刚回滚过的版本不自动更回去；试用判失败的候选按次数退避（10 分钟→1 小时→24 小时）再试——手动检查／重试／更新不受此限 */
 try { const d = ident(mkLock(accepted.cat, accepted.raw, th)); if (!heldNow(d) && !cooling(d)) latest = { version: th.version, sequence: accepted.sequence }; } catch (e) {}
 }
 themes.push({ themeId, current: cur.version, active, latest });
 }
 return { ok: true, themes };
 }
 /* 后台预取（自动同步的执行臂，非激活主题用，§8.2 增补）：resolve→download→verify→install 落新锁与对象字节即止，
  * 不试运行不提交——提交的语义就是「应用」（commitDoc 换活动锁），非激活主题绝不静默切换；下次应用（prepare apply）
  * 按「该主题最高序号锁」选锁，自然用上预取的新版，试运行照常兜底。busy 口径与 prepare 相同（同窗口单在途操作）。 */
 function prefetch(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision) || req.expectedRevision < 0) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, { themeId: req.themeId, intent: "update", expectedRevision: req.expectedRevision, lang: "zh", tokens: { scene: {}, color: {} } });
 op.pf = true;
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
 const got = getDoc(), lock = pickLock(got.ok ? got.doc : null, req.themeId);
 if (!lock) return fail("not_installed");
 const v = chain(lock, undefined, !!(got.ok && got.doc.lock && got.doc.lock.digest === lock.digest));
 if (!v.ok) return fail(v.error);
 const instance = rid(16), nonce = rid(16); // 同上：32 位小写十六进制
 const res = await deliver(wc, lock, v, req.lang, req.tokens, instance, nonce, "zusage-theme-" + lock.digest.slice(0, 12));
 if (!res || !res.ok) return fail(execFail(res));
 /* 等待执行期间主题可能被卸载或换了锁：锁已不在盘上就不记这笔账（幻影账会让别的主题误报共用依赖） */
 if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return fail("unsupported_host");   // 等待执行期间窗口已销毁：不记幻影账
 if (!readLock(lock.digest + ".json")) return Object.assign(fail("not_installed"), { instance, nonce });   // 等待期间主题被别的窗口卸载：包已激活，把实例 id 交给窗口由会话销毁
 loaded.set(wc.id, lock);
 return { ok: true, instance, nonce, lockDigest: lock.digest, version: lock.version };
 }
 /* 卸载事务（R04）。顺序：复核 revision 与引用（活动主题、本主题在途操作、另一窗口正在删）→ 配置事务：previous 指向该主题
  * 就在文件锁内清空（store.prunePrevious；旧 store 没有这一步时 previous 原样保留、回滚照旧失败关闭）→ 逐个删锁 → GC 回收
  * 无引用对象（按实际删掉的对象核算释放字节）→ 广播。任何一步之后进程异常退出，盘上都是自洽状态：配置先落盘，删到一半的主题
  * 仍是「已安装未启用」，再点一次删除即完成。removing 守卫：删除进行中，别的窗口对该主题的 prepare／prefetch／load 一律 busy，
  * 资源不会刚删又被装回来。 */
 const removing = new Set();
 async function remove(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision)) return invalid();
 void wc;
 const themeId = req.themeId;
 let doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return Object.assign(fail("revision_conflict"), { snapshot: snap(doc.doc) });
 if (doc.doc.lock && doc.doc.lock.themeId === themeId) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.themeId === themeId) return fail("busy");
 if (removing.has(themeId)) return fail("busy");
 const victim = locksWith(themeId);
 if (!victim.length) return fail("not_installed");
 if (doc.doc.previous && doc.doc.previous.themeId === themeId && typeof themeStore.prunePrevious === "function") {
 removing.add(themeId);
 let pruned;
 try { pruned = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.doc.revision, themeId }); } catch (e) { pruned = fail("io_error"); }
 removing.delete(themeId);
 if (!pruned.ok) { const bad = fail(pruned.error || "io_error"); if (pruned.doc) bad.snapshot = snap(pruned.doc); return bad; }
 if (pruned.changed !== false && pruned.doc) { try { cast(pruned.doc); } catch (e) {} }
 doc = getDoc();
 }
 const own = new Set();
 for (const l of victim) for (const p of l.packages) own.add(p.rawSha256);
 removing.add(themeId);
 try {
 for (const l of victim) { try { fs.unlinkSync(lP(l.digest)); } catch (e) { if (!e || e.code !== "ENOENT") return fail(delErr(e)); } }   // 等事务期间别的窗口的 GC 可能已删掉其中几把：当作已删，照常回收与广播
 const cur = getDoc();
 const doomed = gc(cur.ok ? cur.doc : null, themeId);
 let freed = 0;
 for (const [name, bytes] of doomed) if (own.has(name)) freed += bytes;
 try { if (cur.ok) cast(cur.doc); } catch (e) {}   // 列表变了：各窗口面板重列（同 revision 的再广播＝刷新信号）
 return { ok: true, snapshot: cur.ok ? snap(cur.doc) : null, freed };
 } finally { removing.delete(themeId); }
 }
 /* previous 指向的锁文件已不在盘上（旧版本卸载留下的悬空引用、上次卸载事务中途退出）：回滚对它只会 integrity_failed，
  * 用事务清掉；新 store 才有这个事务，旧 store（未完全重启）原样保留。 */
 function healPrevious() {
 if (typeof themeStore.prunePrevious !== "function") return false;
 const got = rawDoc();
 if (!got.ok || !got.doc.previous || fs.existsSync(lP(got.doc.previous.digest))) return false;   // 文件还在（哪怕半截）：扫描会按可信来源重建，不清
 try {
 return Promise.resolve(themeStore.prunePrevious({ protocol: 1, expectedRevision: got.doc.revision, themeId: got.doc.previous.themeId })).then((r) => {
 if (r && r.ok && r.changed !== false && r.doc) { try { cast(r.doc); } catch (e) {} }
 return true;
 }, () => false);
 } catch (e) { return false; }
 }
 /* 资源中心「主题」页签（v852）的只读诊断。主题包自带的只读钩子都挂在隔离世界（world 1010）的 window 上，主世界读不到——
  * 经 themeExec 原地读一次：__raxThemeDiag()（两个包都有：资源计数／阶段／场景状态）、__raxSceneStats（snowtale 的 Pixi 后端：
  * 帧计数／最近帧耗时／质量档位／雪花数／绘制路径）、__raxDiag（最近一条诊断记录）。纯读：不翻 __raxSnowDebug（它会装 GL
  * 计数器；规格 §5 帧时明细只在调试模式暴露），不写任何状态。回执只留白名单里的标量（数字／布尔／短字符串），其余键不外传。 */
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
 /* 同一窗口同时只读一次：包的 getter 挂住时，渲染端 8 秒超时后的重发不在主进程堆起多个 20 秒的 themeExec（各自等满才释放）；
  * 同窗口并发到的请求共用这一次读取的结果。 */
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
 const ACT = {
 "theme-get": () => { const got = getDoc(); return got.ok ? { ok: true, snapshot: snap(got.doc) } : snapErr(got.error); },
 "theme-apply": async (req) => (req.protocol !== 1 || !plain(req.candidate) || !isInt(req.expectedRevision) ? invalid() : wrap(await themeStore.apply({ protocol: 1, expectedRevision: req.expectedRevision, candidate: req.candidate }, { schemas: schemas() }), 1)),
 "theme-reset-config": async (req) => (req.confirmed !== true ? invalid() : wrap(await themeStore.reset({ confirmed: true }))),
 "theme-list": (req, wc) => list(wc),
 "theme-check": (req) => check(req),
 "theme-sync": () => syncAll(),
 "theme-prefetch": (req, wc) => prefetch(req, wc),
 "theme-prepare": (req, wc) => prepare(req, wc),
 "theme-cancel": (req, wc) => {
 let op = str(req.operationId) ? ops.get(req.operationId) : null;
 /* 按主题取消（不带 operationId）：面板刚发出 theme-prepare、还拿不到 operationId 时用——同一窗口每主题同时只有一个在途操作，
  * 取消请求排在那条 prepare 之后，受理与取消在同一拍里先后处理。只认本窗口的：不同窗口可以对同一主题并行（§8.1），
  * 不按窗口过滤的话会摸到别的窗口晚受理的那个、再被下面的归属守卫拒掉。带了 operationId 却对不上的，仍按未知操作拒绝。 */
 if (!op && req.operationId === undefined && tidOk(req.themeId)) for (const o of ops.values()) if (!o.finished && o.themeId === req.themeId && o.wcId === (wc && wc.id)) { op = o; break; }
 if (!op || op.finished || op.wcId !== (wc && wc.id)) return fail("unknown_operation");
 return cancel(op) ? { ok: true } : fail("unknown_operation");
 },
 "theme-ready": (req, wc) => ready(req, wc),
 "theme-rollback": async (req) => {
 if (req.protocol !== 1 || !isInt(req.expectedRevision)) return invalid();
 const doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return Object.assign(fail("revision_conflict"), { snapshot: snap(doc.doc) });   // 冲突回执带权威快照（客户端据此落账，双窗口不必点两次）
 /* 上一个锁的文件读不出：文件还在（半截／被改）就先按文档里的锁重建；文件确实不在（主题被删）才清掉 previous（回滚按钮随之消失），旧 store 下失败关闭、不复活 */
 if (doc.doc.previous && !readLock(doc.doc.previous.digest + ".json")) {
 const prev = doc.doc.previous;
 if (fs.existsSync(lP(prev.digest))) { if (!restoreLock(prev)) return fail("integrity_failed"); }   // 文件还在但重建不了（I/O 占用等）：失败关闭，不清回滚指针
 else {
 if (typeof themeStore.prunePrevious === "function") { const pr = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.doc.revision, themeId: prev.themeId }); if (pr && pr.ok && pr.changed !== false && pr.doc) { try { cast(pr.doc); } catch (e) {} } }
 return fail("no_previous");
 }
 }
 if (doc.doc.previous && !chain(doc.doc.previous).ok) return fail("integrity_failed");
 const res = await themeStore.rollback({ protocol: 1, expectedRevision: req.expectedRevision });
 /* 用户主动回滚：被换下的版本记一笔（markHeld），自动同步不立即把它更回去；手动「更新并应用」照常，成功即解除 */
 if (res && res.ok && res.doc && res.doc.previous) markHeld(ident(res.doc.previous));
 return wrap(res);
 },
 "theme-load": (req, wc) => load(req, wc),
 "theme-remove": (req, wc) => remove(req, wc),
 "theme-stats-get": () => themeStore.stats(null, false),
 "theme-stats-add": async (req) => (!plain(req.batch) || !deltaOk(req.batch.delta) ? invalid() : themeStore.stats(req.batch, false)),
 "theme-stats-clear": (req) => (req.confirmed !== true ? invalid() : themeStore.stats(null, true)),
 "theme-diag": (req, wc) => diag(wc),
 };
 async function handleRequest(req, wc) {
 let result;
 try {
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
 for (const op of ops.values()) if (!op.finished && op.wcId === wcId) { if (cancel(op)) synced = false; }   // 窗口没了不是用户取消：自动同步的门闩放开，浮层重载后可续跑
 for (const [token, entry] of Array.from(tTok)) if (entry.wcId === wcId) tTok.delete(token);
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
 }
 function sweep() {
 try {
 const cutoff = now() - STAGE_AGE;
 for (const sub of ["locks", "catalog", "objects"]) {   // 原子写被 SIGKILL 打断留下的 .tmp-*（wAtom 的异常分支来不及删），此前无人回收
 for (const name of ls(sub)) if (/\.tmp-[0-9a-f]{12}$/.test(name)) { const abs = path.join(assetsRoot, sub, name); try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {} }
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
 try { void healPrevious(); } catch (e) {}   // 启动维护：清悬空的 previous、补回收上次中断留下的孤儿对象、清过期的健康记录
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
 try {
 const devCfg = devLocalCfg();
 if (devCfg && typeof scope.watch === "function") {
  const watchers = [], timers = new Map();
  let bounceTimer = null;
  const bounce = (tid) => {
   try {
    const got = getDoc();
    if (!got.ok || !got.doc || got.doc.activeThemeId !== tid) return;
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
 /* 排水（域热换）：监督核在排水期丢弃新登记的操作定时器——在途操作若还等着懒登记的定时器（退避、启动超时）就成了僵尸，
  * scope.idle() 永不结算、之后每次事务都 DEFERRED_BUSY。所以先把未进提交段的操作取消掉（提交段照常做完，由快照仲裁），
  * 再等在途操作走完。 */
 quiesce() {
 draining = true;
 if (gcTimer !== null) { try { clearTimeout(gcTimer); } catch (e) {} gcTimer = null; }
 for (const op of Array.from(ops.values())) if (!op.finished) cancel(op);
 return scope.idle();
 },
 resume() { draining = false; if (gcPending && gcTimer === null) gcLater(); },   // 监督核保留旧代继续服务（延后换代／回退）时复位：退避等待恢复；撤掉的延迟回收补排
 api: { handleRequest, debugOps: () => ops },
 };
 },
 };