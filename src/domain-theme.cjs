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
 let synced = false;
 const now = () => Date.now(), clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), fail = (error, x) => Object.assign({ ok: false, error }, x || {});
 const err = (c, m) => Object.assign(new Error(m || c), { code: c }), sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), rid = (n) => crypto.randomBytes(n).toString("hex");
 /* 以下四个是域内高频写法的收口（常驻预算紧，§14 按运行副本字节计）：live＝操作已取消即抛；step＝阶段检查点进度；
  * cbOf＝包的压缩字节（清单缺失记 0）；isInt＝安全整数判定。 */
 const corrupt = () => err("integrity_failed"), live = (op) => { if (op.cx) throw err("cancelled"); }, step = (op) => progress(op, null, true), keyOf = (p) => p.id + "@" + p.version, cbOf = (byKey, p) => (byKey.get(keyOf(p)) || { compressedBytes: 0 }).compressedBytes, isInt = Number.isSafeInteger;
 const str = (v) => typeof v === "string", plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v), delay = (ms) => new Promise((r) => { opTimeout(() => r(), ms); });
 const xk = (o, k) => plain(o) && Object.keys(o).length === k.length && k.every((x) => Object.prototype.hasOwnProperty.call(o, x));
 const tidOk = (v) => str(v) && v.length <= 64 && TID.test(v);
 const pkOk = (v) => { if (typeof v !== "string" || v.length > 160) return false; const a = v.lastIndexOf("@"); return a > 0 && a < v.length - 1 && ID.test(v.slice(0, a)) && VER.test(v.slice(a + 1)); };
 const newer = (a, b) => { const p = (v) => (VER.test(String(v)) ? String(v).split(".").map(Number) : null), x = p(a), y = p(b); return !!x && !!y && (x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]); };
 const oP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad object digest"); return path.join(assetsRoot, "objects", d); };
 const lP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad lock digest"); return path.join(assetsRoot, "locks", d + ".json"); };
 const eP = (n) => { if (!isInt(n) || n < 1) throw err("io_error", "bad sequence"); return path.join(assetsRoot, "catalog", n + ".json"); };
 const stg = () => path.join(assetsRoot, "staging");
 const fsErr = (e) => (e && e.code === "ENOSPC" ? "no_space" : e && (e.code === "EBUSY" || e.code === "ETXTBSY") ? "file_in_use" : "io_error");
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
 if (cat) out.push({ sequence: Number(m[1]), digest: sha(bytes), bytes, cat });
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
 const locks = () => {
 const names = ls("locks");
 const out = [];
 for (const name of names) {
 if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
 try { const lock = parseThemeJson(fs.readFileSync(path.join(assetsRoot, "locks", name)).toString("utf8"), LOCK_MAX); if (plain(lock) && lock.digest === name.slice(0, -5)) out.push(lock); } catch (e) {}
 }
 return out;
 };
 const locksWith = (t) => locks().filter((l) => l.themeId === t).sort((a, b) => b.catalogSequence - a.catalogSequence);
 function accept(raw) {
 if (!trustOk()) return fail("channel_unconfigured");
 const cat = catJsonOf(raw);
 if (!cat) return fail("catalog_invalid");
 let st;
 try { st = vCat(cat, themeTrust.trust); } catch (e) { return fail(e.code || "catalog_invalid"); }
 const known = new Map();
 const rec = (k, d) => { if (known.has(k) && known.get(k) !== d) throw err("version_conflict"); known.set(k, d); };
 try {
 for (const s of cats()) for (const p of s.cat.packages) rec(keyOf(p), p.rawSha256);
 for (const l of locks()) for (const p of l.packages) rec(keyOf(p), p.rawSha256);
 for (const p of cat.packages) rec(keyOf(p), p.rawSha256);
 } catch (e) { return fail(e.code || "version_conflict"); }
 const digest = sha(raw), hist = cats(), top = hist.length ? hist[hist.length - 1] : null;
 let replayed = false, idem = false;
 if (top) { if (cat.sequence < top.sequence) replayed = true; else if (cat.sequence === top.sequence) { if (top.digest === digest) idem = true; else replayed = true; } }
 const expired = catExpired(cat);
 if (!replayed && !idem) { try { wAtom(eP(cat.sequence), raw); } catch (e) { return fail(fsErr(e)); } }
 return { ok: true, cat, raw, byKey: st.byKey, inst: st.inst, te: st.te, digest, sequence: cat.sequence, replayed, expired };
 }
 const objOk = (p) => {
 try {
 const f = oP(p.rawSha256), lst = fs.lstatSync(f);
 return lst.isFile() && !lst.isSymbolicLink() && fs.statSync(f).size === p.rawBytes && sha(fs.readFileSync(f)) === p.rawSha256;
 } catch (e) { return false; }
 };
 const catLoad = (seq) => { const raw = fs.readFileSync(eP(seq)); return { raw, cat: catJson(raw) }; };
 function chain(lock) {
 const no = () => ({ error: "integrity_failed" });
 try {
 if (!TC.validateLock(lock)) return no();
 let disk;
 try { disk = parseThemeJson(fs.readFileSync(lP(lock.digest)).toString("utf8"), LOCK_MAX); } catch (e) { return no(); }
 if (!TC.validateLock(disk) || disk.digest !== lock.digest) return no();
 for (const p of lock.packages) if (!objOk(p)) return no();
 let e;
 try { e = catLoad(lock.catalogSequence); } catch (e2) { return no(); }
 if (sha(e.raw) !== lock.catalogDigest) return no();
 const theme = Array.isArray(e.cat.themes) ? e.cat.themes.find((x) => plain(x) && x.id === lock.themeId && x.version === lock.version) : null;
 if (!theme) return no();
 for (const p of lock.packages) {
 const cp = Array.isArray(e.cat.packages) ? e.cat.packages.find((x) => plain(x) && keyOf(x) === keyOf(p)) : null;
 if (!cp || cp.rawSha256 !== p.rawSha256 || cp.rawBytes !== p.rawBytes) return no();
 }
 return { ok: true, cat: e.cat, theme };
 } catch (e3) { return no(); }
 }
 const pickLock = (doc, t) => (doc && doc.lock && doc.lock.themeId === t ? doc.lock : locksWith(t)[0] || null);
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
 if (fl) fl.current = res;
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
 try { wAtom(oP(cp.rawSha256), rawBuf); } catch (e) { if (e && e.code && fsErr(e) !== "io_error") throw err(fsErr(e)); throw e; }
 return cp.compressedBytes;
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
 try {
 const got = await fl.promise; // 先 await 再 +=：复合赋值在 await 前读旧值
 op.tr += got;
 } catch (e) {
 if ((e && e.code) === "cancelled" && !op.cx) throw err("offline");
 throw e;
 } finally {
 fl.listeners.delete(ln);
 fl.waiters.delete(op.id);
 op.flights.delete(fl);
 if (!fl.waiters.size && !fl.settled) { fl.settled = true; fl.abort(); } // 最后等待者取消才真停
 }
 }
 function plan(op, lock, byKey) {
 const missing = [];
 let cached = 0;
 for (const p of lock.packages) { if (!objOk(p)) missing.push(p); else cached += p.rawBytes; }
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
 if (!spaceOk(missing, byKey)) throw err("no_space");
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
 if (!op.wc) return;
 const stage = patch && patch.stage ? patch.stage : op.stage, terminal = stage === "done" || stage === "failed" || stage === "cancelled", t = now();
 if (!terminal && !force && t - op.lp < PUSH_MS) return;
 op.lp = t;
 pushThemeEvent(op.wc, Object.assign({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: ++op.seq, stage, received: op.rcv, total: op.tot, cancellable: op.canc }, patch || {}));
 }
 const mkOp = (wc, req) => ({ id: rid(12), wcId: wc && wc.id, wc, themeId: req.themeId, intent: req.intent, rev: req.expectedRevision,
 lang: req.lang === "en" ? "en" : "zh", tokens: req.tokens, stage: "resolve", seq: 0, rcv: 0, tot: 0, canc: true, cx: false,
 tr: 0, cached: 0, lock: null, byKey: null, instance: null, nonce: null, token: null, error: null, detail: null, finished: false, pf: false,
 lp: 0, rdy: null, cjc: null, tt: null, dw: [], flights: new Set() });
 /* SnowFX 4.1 设置迁移的读路径：主进程读文档（含 mount/settings 下发之前）统一走 getDoc——
  * get(schemas) 在内存里补齐旧代设置并应答新文档，随后这里节流发起一次 CAS 事务把迁移原子写回；
  * 写回成功才 broadcastTheme（窗口看到的快照与盘上逐字节一致）。节流：同一签名只发一次，
  * 失败 5 s 后随下一次读取重试（迁移应答始终是内存补齐的，写回失败不影响本进程行为，原存盘不动）。 */
 const rawDoc = () => themeStore.get();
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
 return got;
 };
 const pullCat = async () => { if (!trustOk() || !srcs().length) throw err("channel_unconfigured"); return accept(await fCat(srcs())); };
 async function resolve(op) {
 const got = getDoc();
 if (!got.ok) throw err(cfgErr(got.error));
 if (got.doc.revision !== op.rev) throw err("revision_conflict");
 const have = pickLock(got.doc, op.themeId), keep = () => { op.lock = have; op.byKey = catByKey(have); };
 if (op.intent === "redownload") {
 if (!have) throw err("not_installed");
 keep();
 return;
 }
 if (op.intent === "update") {
 if (!have) throw err("not_installed");
 const top = topCat();
 if (!top || catExpired(top.cat)) throw err(top ? "expired_catalog" : "offline"); // 缓存清单已过期：不从它装新版本
 const theme = top.cat.themes.find((x) => plain(x) && x.id === op.themeId);
 if (!theme) throw err("not_installed");
 if (!newer(theme.version, have.version)) { keep(); op.same = true; return; }
 op.lock = mkLock(top.cat, top.bytes, theme);
 op.byKey = keyMap(top.cat.packages);
 return;
 }
 if (have) { keep(); return; }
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
 for (const p of op.lock.packages) {
 live(op);
 if (!objOk(p)) throw corrupt();
 }
 }
 function install(op) {
 const dest = lP(op.lock.digest);
 let same = false;
 try { same = parseThemeJson(fs.readFileSync(dest).toString("utf8"), LOCK_MAX).digest === op.lock.digest; } catch (e) {}
 if (!same) { try { wAtom(dest, JSON.stringify(op.lock)); } catch (e) { throw err(fsErr(e)); } }
 }
 const execFail = (res) => (res && res.error === "unsupported_target" ? "unsupported_host" : res && res.error === "compile_failed" ? "integrity_failed" : "init_failed");
 async function trial(op) {
 const v = chain(op.lock);
 if (!v.ok) throw err(v.error);
 op.instance = rid(16); // §9.2：instance／nonce 均为 32 位小写十六进制（包 activate 断言；原 rid(4) 只有 8 位，真机一执行即抛 invalid boot ids）
 op.nonce = rid(16);
 const res = await themeExec(op.wc, bootScript(op.lock, v.cat, v.theme, op.lang, op.tokens, op.instance, op.nonce), "zusage-theme-boot-" + op.lock.digest.slice(0, 12));
 if (!res || !res.ok) throw err(execFail(res), "exec failed");
 op.token = rid(16);
 tTok.set(op.token, { operationId: op.id, wcId: op.wcId });
 const doc = getDoc();
 pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: op.token,
 settings: trialSettings(op, doc), runtime: doc.ok && doc.doc.runtime ? doc.doc.runtime : { quality: "adaptive" } });
 step(op);
 await new Promise((resolve, reject) => {
 op.rdy = resolve;
 op.cjc = () => reject(err("cancelled"));
 op.tt = opTimeout(() => reject(err("init_failed", "boot timeout")), BOOT_MS);
 });
 clearTimeout(op.tt);
 op.tt = null;
 live(op);
 }
 async function commit(op) {
 const res = await themeStore.commit({ protocol: 1, expectedRevision: op.rev, themeId: op.themeId, lock: op.lock, settings: settingsFor(op.themeId) });
 if (!res || !res.ok) throw err((res && res.error) || "io_error");
 if (res.changed !== false) {
 let doc = res.doc;
 if (!doc) { const got = getDoc(); doc = got.ok ? got.doc : null; }
 if (doc) cast(doc);
 }
 }
 function finish(op, error, detail) {
 if (op.finished) return;
 op.finished = true;
 op.error = error || null;
 op.detail = detail || null;
 if (op.tt !== null) { try { clearTimeout(op.tt); } catch (e) {} op.tt = null; }
 for (const [token, entry] of Array.from(tTok)) if (entry.operationId === op.id) tTok.delete(token);
 op.stage = error ? "failed" : op.cx ? "cancelled" : "done";
 /* 自动同步门闩回滚：syncAll 的 synced 只覆盖「拉清单」自身的失败路径；清单同步成功后由渲染端自动发起的更新
  * 若以错误收场（典型：窗口不可见时试运行拿不到首帧，BOOT_MS 后 init_failed），原先不回滚——同代主题域内
  * 之后每次浮层启动都被 skipped，直到宿主完全重启（2026-12-21 真机：清单 506 已接受、新锁已备好，主题连停三轮
  * 热重载不升）。出错即放开，下次浮层启动重试；用户取消的不放开——尊重取消，不在下次启动又自动去更。 */
 if (error && error !== "cancelled" && !op.cx) synced = false;
 progress(op, { stage: op.stage, error: error || undefined, detail: detail || undefined, transferred: op.tr, cached: op.cached, cancellable: false }, true);
 for (const w of op.dw.splice(0)) w();
 setTimeout(() => { ops.delete(op.id); }, KEEP_MS);
 }
 /* 操作在途期间的定向取件：内核的常规取件聚焦 1s、失焦可见 5s 一拍（规则 28），切回默认时排进窗口队列的 theme-cancel 会晚于下载结束
  * 才被取走——白下一趟，失焦窗口里下载还在卡片上走完（2026-12-19 隔离实例）。从受理到试运行开始之前，域每 DRAIN_MS 取走该窗口
  * theme- 前缀的请求进域（与内核试运行期的定向取件 #32 同一个原语、同一条回执路径；页内一次性 splice，同一条请求不会被两边各取一次）；
  * 进试运行前或操作结束即停（试运行期间由内核的定向取件接手，它在 trial 事件推出时启动）。取件是已受理操作自己的事，走 opTimeout（排水期照常触发）。取走即必须分发：
  * 请求已从页面队列摘除，常规轮询不会再见到它。 */
 const drains = new Map();   // wc → { timer, stopped }
 function drainStart(wc) {
 if (!wc || typeof themeTakeRequests !== "function" || drains.has(wc)) return null;
 const d = { timer: null, stopped: false };
 const arm = () => { d.timer = null; if (!d.stopped) d.timer = opTimeout(tick, DRAIN_MS); };
 const tick = () => {
 d.timer = null;
 if (d.stopped) return;
 let taken;
 try { taken = themeTakeRequests(wc); } catch (e) { taken = null; }
 Promise.resolve(taken).then((list) => { for (const req of Array.isArray(list) ? list : []) void handleRequest(req, wc).catch(() => {}); arm(); }, arm);   /* handleRequest 自带回执兜底，这里只防它自己抛出去 */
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
 await dlMissing(op, missing, op.byKey);
 live(op);
 op.stage = "verify";
 step(op);
 await verify(op);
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
 finish(op, null);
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
 if (op.stage === "trial" && typeof op.cjc === "function") { try { op.cjc(); } catch (e) {} }
 return true;
 }
 function gc(doc, drop) {
 const files = locks(), anchors = [], add = (l) => { if (l && str(l.digest) && HEX.test(l.digest)) anchors.push(l); };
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
 const names = ls("objects");
 for (const name of names) if (HEX.test(name) && !reach.has(name)) { try { fs.unlinkSync(oP(name)); } catch (e) {} }
 const hist = cats(), maxSeq = hist.length ? hist[hist.length - 1].sequence : 0;
 for (const s of hist) if (s.sequence < maxSeq && !seqs.has(s.sequence)) { try { fs.unlinkSync(eP(s.sequence)); } catch (e) {} }
 for (const name of ls("catalog")) if (/^[0-9]{1,9}\.env$/.test(name)) { try { fs.unlinkSync(path.join(assetsRoot, "catalog", name)); } catch (e) {} }   // 退役信封（v816 前的 <seq>.env）顺带回收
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
 function bootScript(lock, cat, theme, lang, tokens, instance, nonce) {   // 位置卫兵由冷层 themeExec 统一前置
 const boot = { instance, nonce, themeId: lock.themeId, version: lock.version, lockDigest: lock.digest, lang: lang === "en" ? "en" : "zh", tokens };
 const L = ["(function(){", "var BOOT=" + JSON.stringify(boot) + ";", "var M=Object.create(null);",
 "function __raxRequire(k){var m=M[k];if(!m)throw new Error('rax theme: missing package '+k);return m;}",
 "function __raxRegister(k,f){var e={};f(__raxRequire,e);M[k]=Object.freeze(e);}", "var ENTRY=" + JSON.stringify(theme.entry) + ";"];
 for (const key of topo(cat, theme)) {
 const p = cat.packages.find((x) => keyOf(x) === key);
  const devSrc = key === theme.entry ? devLocalEntry(lock.themeId, lock.version, cat) : null;
 L.push("__raxRegister(" + JSON.stringify(key) + "," + (devSrc || fs.readFileSync(oP(p.rawSha256)).toString("utf8")) + ");");
 }
 L.push("var p=__raxRequire(ENTRY).pkg;", "if(!p||typeof p.activate!=='function')throw new Error('rax theme: entry missing pkg.activate');",
 "var inst=p.activate({instance:BOOT.instance,nonce:BOOT.nonce,themeId:BOOT.themeId,version:BOOT.version,lockDigest:BOOT.lockDigest,lang:BOOT.lang,tokens:BOOT.tokens,post:function(m){window.postMessage(m,'*');}});",
 "if(!inst||typeof inst.handle!=='function'||typeof inst.dispose!=='function')throw new Error('rax theme: bad instance');", "return BOOT.instance;", "})();");
 return L.join("\n");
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
 function schemas() {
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
 const got = rawDoc();
 if (got.ok && got.doc.lock) take(got.doc.lock);
 for (const lock of locks().slice().sort((a, b) => b.catalogSequence - a.catalogSequence)) take(lock);
 return out;
 }
 function list(wc) {
 const got = getDoc(), doc = got.ok ? got.doc : null, newest = new Map();
 for (const l of locks()) { const c = newest.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) newest.set(l.themeId, l); }
 const top = topCat();   // 过期清单不产生「有更新」（见 catExpired）
 const none = { reclaimable: 0, shared: false }, themes = [Object.assign({ id: "builtin.native", state: "builtin", installedVersion: null, bytes: { raw: 0, compressed: 0 } }, none)];
 const listed = new Set(["builtin.native"]);
 const refsExcept = (skip) => {   // 除 skip 主题外被引用的对象摘要：活动锁、仍可回滚的上一个锁、窗口已载入、进行中操作、其他主题的锁
 const reach = new Set(), add = (l) => { if (l && Array.isArray(l.packages)) for (const p of l.packages) reach.add(p.rawSha256); };
 const cur = getDoc(); add(cur.ok ? cur.doc.lock : null);
 if (cur.ok && !(cur.doc.previous && cur.doc.previous.themeId === skip)) add(cur.doc.previous);
 loaded.forEach(add); ops.forEach((o) => { if (!o.finished) add(o.lock); });
 for (const l of locks()) if (l.themeId !== skip) add(l);
 return reach;
 };
 /* 删除该主题实际可释放的原始字节，以及是否与其他主题／活动锁共用依赖（面板区分展示，共用依赖保留）。 */
 const freed = (themeId) => {
 const others = refsExcept(themeId), seen = new Set(); let bytes = 0, shared = false;
 for (const l of locksWith(themeId)) for (const p of l.packages) { if (others.has(p.rawSha256)) shared = true; else if (!seen.has(p.rawSha256)) { seen.add(p.rawSha256); bytes += p.rawBytes; } }
 return { reclaimable: bytes, shared };
 };
 let catalog = [];
 try { catalog = themeContract && typeof themeContract.catalog === "function" ? themeContract.catalog() || [] : []; } catch (e) {}
 for (const entry of catalog) {
 if (listed.has(entry.id) || !entry || typeof entry.id !== "string") continue;
 listed.add(entry.id);
 /* run＝正在运行的锁（活动主题以文档为准）：更新试用失败会在盘上留下新版锁文件，按「最新锁」上报会把
  * 没提交成功的版本当成已安装版本（真机：活动 1.0.1 却报已装 1.0.2，卡片不再显示可更新，2026-12-17 #17）。 */
 const lock = newest.get(entry.id), active = !!(doc && doc.lock && doc.lock.themeId === entry.id), run = active ? doc.lock : lock;
 let latest;
 if (top && !catExpired(top.cat)) { const th = top.cat.themes.find((x) => plain(x) && x.id === entry.id); if (th && (!run || newer(th.version, run.version))) latest = { version: th.version, sequence: top.sequence }; }
 themes.push(Object.assign({ id: entry.id, state: active ? "active" : lock ? (latest ? "update" : "installed") : "available", installedVersion: run ? run.version : null, bytes: entry.bytes || { raw: 0, compressed: 0 }, latest }, lock ? freed(entry.id) : none));
 }
 for (const [themeId, lock] of newest) {
 if (listed.has(themeId)) continue;
 listed.add(themeId);
 const active = !!(doc && doc.lock && doc.lock.themeId === themeId);
 themes.push(Object.assign({ id: themeId, state: active ? "active" : "installed", installedVersion: active ? doc.lock.version : lock.version, bytes: { raw: lock.packages.reduce((n, p) => n + p.rawBytes, 0), compressed: 0 } }, freed(themeId)));
 }
 const operations = [];
 for (const op of ops.values()) operations.push({ operationId: op.id, themeId: op.themeId, intent: op.intent, stage: op.stage, seq: op.seq, received: op.rcv, total: op.tot, cancellable: op.canc && !op.finished && op.wcId === (wc && wc.id), error: op.error });
 return { ok: true, themes, operations, catalog: top ? { sequence: top.sequence, digest: top.digest, expiresAt: top.cat.expiresAt || null } : null,
 channel: trustOk() ? String(themeTrust.trust.channel || "") : null, diagnostics: { loadedWindows: loaded.size, flights: flights.size } };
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
 synced = true;   // 先占门再打网络：并发第二窗口一律 skipped（下方失败路径回滚，允许同代重试）
 let accepted;
 try { accepted = await pullCat(); } catch (e) { synced = false; return fail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) { synced = false; return fail(accepted.error); }
 if (accepted.replayed) { synced = false; return fail("replayed_catalog"); }
 if (accepted.expired) { synced = false; return fail("expired_catalog"); }
 const doc = getDoc();   // 清单校验过后现取：拉清单的数秒窗口内主题被切换时，active 以当前文档为准
 const themes = [];
 for (const [themeId, lock] of installed) {
 const active = !!(doc.ok && doc.doc.lock && doc.doc.lock.themeId === themeId), cur = active ? doc.doc.lock : lock;
 const th = accepted.cat.themes.find((x) => plain(x) && x.id === themeId);
 const latest = th && accepted.inst.has(themeId) && newer(th.version, cur.version) ? { version: th.version, sequence: accepted.sequence } : null;
 themes.push({ themeId, current: cur.version, active, latest });
 }
 return { ok: true, themes };
 }
 /* 后台预取（自动同步的执行臂，非激活主题用，§8.2 增补）：resolve→download→verify→install 落新锁与对象字节即止，
  * 不试运行不提交——提交的语义就是「应用」（commitDoc 换活动锁），非激活主题绝不静默切换；下次应用（prepare apply）
  * 按「该主题最高序号锁」选锁，自然用上预取的新版，试运行照常兜底。busy 口径与 prepare 相同（同窗口单在途操作）。 */
 function prefetch(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision) || req.expectedRevision < 0) return invalid();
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
 const got = getDoc();
 return { ok: true, snapshot: got.ok ? snap(got.doc) : null };
 }
 async function load(req, wc) {
 if (!tidOk(req.themeId) || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en")) return invalid();
 const got = getDoc(), lock = pickLock(got.ok ? got.doc : null, req.themeId);
 if (!lock) return fail("not_installed");
 const v = chain(lock);
 if (!v.ok) return fail(v.error);
 const instance = rid(16), nonce = rid(16); // 同上：32 位小写十六进制
 const res = await themeExec(wc, bootScript(lock, v.cat, v.theme, req.lang, req.tokens, instance, nonce), "zusage-theme-" + lock.digest.slice(0, 12));
 if (!res || !res.ok) return fail(execFail(res));
 loaded.set(wc && wc.id, lock);
 return { ok: true, instance, nonce, lockDigest: lock.digest, version: lock.version };
 }
 function remove(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision)) return invalid();
 void wc;
 const doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return fail("revision_conflict");
 if (doc.doc.lock && doc.doc.lock.themeId === req.themeId) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.themeId === req.themeId) return fail("busy");
 const victim = locksWith(req.themeId);
 if (!victim.length) return fail("not_installed");
 const dirBytes = () => { let n = 0; try { for (const name of fs.readdirSync(path.join(assetsRoot, "objects"))) if (HEX.test(name)) { try { n += fs.statSync(oP(name)).size; } catch (e) {} } } catch (e) {} return n; };
 const before = dirBytes();
 for (const l of victim) { try { fs.unlinkSync(lP(l.digest)); } catch (e) { return fail(fsErr(e)); } }
 gc(doc.doc, req.themeId);
 const got = getDoc();
 return { ok: true, snapshot: got.ok ? snap(got.doc) : null, freed: before - dirBytes() };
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
 if (doc.doc.revision !== req.expectedRevision) return fail("revision_conflict");
 if (doc.doc.previous && !chain(doc.doc.previous).ok) return fail("integrity_failed");
 return wrap(await themeStore.rollback({ protocol: 1, expectedRevision: req.expectedRevision }));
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
 for (const op of ops.values()) if (!op.finished && op.wcId === wcId) cancel(op);
 for (const [token, entry] of Array.from(tTok)) if (entry.wcId === wcId) tTok.delete(token);
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
 }
 function sweep() {
 try {
 if (!fs.existsSync(stg()) || flights.size) return;
 const cutoff = now() - STAGE_AGE;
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
 if (scopeArg && typeof scopeArg.addDisposer === "function") scopeArg.addDisposer(() => { try { unsub(); } catch (e) {} });
 } catch (e) {}
 sweep();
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
 quiesce() { return scope.idle(); },
 api: { handleRequest, debugOps: () => ops },
 };
 },
 };