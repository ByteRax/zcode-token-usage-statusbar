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
 // theme-sync 每域代至多成功受理一次：浮层启动的自动同步只此一拍，同代重复调用一律 skipped（失败不置位，下次浮层起来再试——受 health.sync 的退避约束）；
 // periodic === true 允许在距离上次成功受理超过 6 小时后执行一次低频后台复查。
 const SYNC_PERIOD_MS = 6 * 3600 * 1000;
 let synced = false, syncedAt = 0;
 const now = () => Date.now(), clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), fail = (error, x) => Object.assign({ ok: false, error }, x || {});
 const err = (c, m) => Object.assign(new Error(m || c), { code: c }), isIo = (e) => !!(e && e.code && e.code !== "ENOENT"), sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), rid = (n) => crypto.randomBytes(n).toString("hex");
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
 /* IF-v2 §H 版本化配置快照（assets/settings-snapshots/<themeId>/<目标锁摘要>.json）：降级（目标锁 schema 比现用设置旧、
  * migrateSettings 报 incompatible）时先把该主题完整设置原子写入（0600、≤32KiB、每主题 ≤8 份淘汰最旧），再投影进试用；
  * 重升到能表示的版本先从快照恢复（快照值过目标 schema 校验才恢复），恢复随提交落盘成功后删快照。自愈规则（中断于
  * 快照写／投影／提交任一步、重启后一致，孤儿可回收）：快照的完整设置＝现用设置（已恢复／降级没提交）→ 删；快照的投影＝
  * 现用设置（降级后用户没动过）→ 留作恢复源；其余（用户改过、状态已前进）→ 删——恢复会盖掉后续修改（禁止自动撤销）。 */
 const SNAP_BYTES = 32768, SNAP_MAX = 8;
 const snapDir = (tid) => path.join(assetsRoot, "settings-snapshots", tid);
 const snapFile = (tid, d) => { if (!tidOk(tid) || !HEX.test(d)) throw err("io_error", "bad snapshot path"); return path.join(snapDir(tid), d + ".json"); };
 const stable = (v) => JSON.stringify(v, (k, o) => (plain(o) ? Object.keys(o).sort().reduce((a, k2) => { a[k2] = o[k2]; return a; }, {}) : o));   /* 键序无关的相等比较（canonicalJson 不收小数） */
 function readSnapshot(tid, name) {
 let raw;
 try { raw = fs.readFileSync(path.join(snapDir(tid), name)); } catch (e) { return null; }   // 读不出（瞬时 io）：不当坏文件、不删
 if (!raw || raw.length > SNAP_BYTES) return { bad: true };
 let doc = null;
 try { doc = parseThemeJson(raw.toString("utf8")); } catch (e) { return { bad: true }; }
 if (!plain(doc) || doc.v !== 1 || doc.themeId !== tid || !str(doc.lockDigest) || !HEX.test(doc.lockDigest) || doc.lockDigest + ".json" !== name || !plain(doc.settings) || !plain(doc.projected)) return { bad: true };
 return { snap: doc };
 }
 /* 快照落盘＝「写临时→fsync→回读校验→原子替换」（01-REVIEW「P1 发布」：基线 wAtom 无 fsync 与回读校验，
  * 写坏/SIGKILL 中途的文件只有被读回时才暴露）。fsync 走真实 fd；夹具 fs 无 fd 接口时自动跳过
  * （写失败注入面在 writeFileSync 上），EINVAL（个别文件系统不支持）不阻断——数据已在盘，回读校验随后把关。 */
 function durableSync(p) {
 try {
 if (typeof fs.openSync !== "function" || typeof fs.fsyncSync !== "function") return;
 const fd = fs.openSync(p, "r+");
 try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
 } catch (e) { if (e && e.code === "EINVAL") return; throw e; }
 }
 function writeSnapshot(tid, digest, settings, projected) {
 const body = JSON.stringify({ v: 1, themeId: tid, lockDigest: digest, at: now(), settings, projected });
 /* 尺寸判定与 readSnapshot 同一口径（UTF-8 字节）：基线用 body.length（UTF-16 码元），多字节配置写得出
  * 却注定读不回（raw.length > SNAP_BYTES 被当坏文件清掉）——降级备份静默丢失 */
 if (Buffer.byteLength(body, "utf8") > SNAP_BYTES) throw err("invalid_config", "settings snapshot too large");
 const dir = snapDir(tid), olds = [];
 let names = [];
 try { names = fs.readdirSync(dir); } catch (e) {}
 for (const n of names) if (/^[0-9a-f]{64}\.json$/.test(n) && n !== digest + ".json") { try { olds.push({ n, at: fs.statSync(path.join(dir, n)).mtimeMs }); } catch (e2) {} }
 olds.sort((a, b) => a.at - b.at);   // mtime 在未来（时钟回拨）的排最后淘汰；读不到 mtime 的不参与淘汰（下一拍再说）
 /* 先让新文件安全在盘且可回读，再淘汰超限旧记录（基线先淘汰后写入：写临时失败／替换失败／ENOSPC 时
  * 最旧快照已被删——先丢备份再失败）。淘汰失败＝本轮超限暂留，下一次写入收敛（excess 按含新文件计数）。 */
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
  if (r === null) { count++; continue; }   // 瞬时读不出：不动也不当恢复源（下一拍再试）
  if (r.bad) { try { fs.unlinkSync(path.join(snapDir(tid), n)); } catch (e) {} continue; }   // 改坏／超限：孤儿清走
  const s = r.snap;
  if (cur !== null && stable(cur) === stable(s.settings)) { try { fs.unlinkSync(path.join(snapDir(tid), n)); } catch (e) {} continue; }   // 完整值已在现用设置：已恢复或降级没提交
  if (cur !== null && stable(cur) === stable(s.projected)) { count++; if (isInt(s.at) && s.at > liveAt) { live = s; liveAt = s.at; } continue; }   // 降级投影原样在用：恢复源
  try { fs.unlinkSync(path.join(snapDir(tid), n)); } catch (e) {} superseded++;   // 状态已前进：留作恢复源会盖掉后续的用户修改
 }
 return { live, count, superseded };
 }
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
 /* 目录枚举的两种结果要分开：「目录不存在」（ENOENT，确实没有）与「暂时读不了」（EACCES／EIO／EMFILE…）。读路径用 ls()、一律当空；
  * 破坏性路径（GC、卸载、锁扫描、清单重放判定）用 lsStrict——读不了就停手，不把「读不到」当成「没有」 */
 const lsStrict = (sub) => { try { return { list: fs.readdirSync(path.join(assetsRoot, sub)), error: null }; } catch (e) { return { list: [], error: e && e.code !== "ENOENT" ? e.code || "io_error" : null }; } };
 /* 清单目录枚举不了时抛 io_error：调用方各自失败关闭（接受清单→io_error；最高序号→当作没有；GC→不清清单；坏锁重建→不重建） */
 const cats = () => {
 const dir = lsStrict("catalog");
 if (dir.error) throw err("io_error");
 const names = dir.list;
 const out = [], bad = [], unreadable = [];   // bad＝读得出来、却不合格的清单文件名；unreadable＝此刻读不出（瞬时 I/O）的序号——不是「没有」，调用方据此失败关闭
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
 /* 盘上序号最高的那份清单此刻读不出：可见的最高序号可能不是真的最高——判「有没有更新」「修复退到哪份」都说不清 */
 out.blind = unreadable.some((q) => !out.length || q > out[out.length - 1].sequence);
 return out;
 };
 const topCat = () => { let h; try { h = cats(); } catch (e) { return null; } return h.length ? h[h.length - 1] : null; };
 /* 时间戳的 ISO 形式（秒级、无毫秒）：清单的 issuedAt 上界校验与过期判定共用。
  * 清单过期判定（规格 §5：只拦新安装——首装与更新都算，已验证锁离线运行不受影响）。缓存清单过期后，更新意图与
  * 「有更新」提示都不再采信它（2026-12-17 PR #976 审查：过期清单照常落盘，此前更新意图与列表不复查有效期）。
  * 边界与规格、发布工具同为 now > expiresAt：expiresAt 那一秒仍有效（此前写成 <=，比规格早一秒；第二轮审查对齐）。 */
 const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"), catExpired = (cat) => cat.expiresAt < iso(now());
 /* 清单解析与结构校验的结果缓存（Theme Engine 3.1 R2，性能审查 R2-05）：按内容摘要——清单是内容寻址的不可变字节，被改就换键；
 * 有界（至多 8 份：盘上清单只有最近几份）。st＝结构校验的结果（不合格为 false），cats() 顺带带回：列表不再把刚校验过的
 * 最高序号清单再校验一遍。通道未配置时只查结构（已安装主题照常离线运行）。 */
 const catMem = new Map();
 function catOf(digest, bytes) {
 let e = catMem.get(digest);
 if (!e) { if (catMem.size >= 8) catMem.delete(catMem.keys().next().value); e = { cat: catJsonOf(bytes), st: undefined }; catMem.set(digest, e); }
 if (e.st === undefined) e.st = e.cat ? vCatSt(e.cat) : false;
 return e;
 }
 /* 盘上清单回读时重跑全部结构规则（§4.4）：只看「能解析」会让半截／被改坏的清单照样驱动更新、选锁与版本冲突判定（T16）。
  * 通道未配置时只查结构（已安装主题照常离线运行）；不合格回 false。 */
 const vCatSt = (cat) => { try { return vCat(cat, trustOk() ? themeTrust.trust : { channel: cat.channel }); } catch (e) { return false; } };
 /* 统一资源锁读取（Theme Engine 3.1 R02／R03）。锁目录里每个 <digest>.json 只经这里进入业务流程：常规文件、非符号链接、
  * 严格 JSON、结构自洽（TC.validateLock 重算 digest）、文件名＝内容摘要。不合格的先按可信来源重建——配置文档内嵌的锁、
  * 窗口已载入或在途操作手里的锁、盘上清单按 mkLock 重算——重建后回读复核才放行；重建不了的隔离成坏锁：不进候选集合、
  * 不拖垮列表与别的主题，其正文里出现过的对象摘要保守视为仍被引用（GC 推迟回收、记录原因）。此前只比对 digest 字段：内容被改
  * 而字段保留的锁会带着坏结构进流程（accept 的版本冲突循环抛「packages is not iterable」→ 所有主题的检查／首装全成 version_conflict）。 */
 const lockJson = (raw) => parseThemeJson(raw.toString("utf8"), LOCK_MAX), parseLock = (raw) => { try { const lock = lockJson(raw); return plain(lock) && TC.validateLock(lock) ? lock : null; } catch (e) { return null; } };
 /* 文件在不在要分三种：在、确实不在（ENOENT）、说不好（其余 I/O 错误）。说不好时调用方一律按「还在」处理（失败关闭），
  * 不当成不存在——审计实测：锁文件一次瞬时读失败，回滚指针会被当成「主题已删」而清掉。 */
 const fileState = (abs) => { try { fs.lstatSync(abs); return "present"; } catch (e) { return e && e.code === "ENOENT" ? "missing" : "unknown"; } };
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
 schScan = null;   // 要写锁了：之前的扫描结果作废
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
 let lockRepairs = 0;   // 最近一次扫描重建／归位的锁数（诊断用）
 /* 本代已试过重建且失败的坏锁：键＝文件名:大小:mtime + 可信来源签名（域最近一次读配置是否成功、盘上清单各文件的名字／大小／修改时间）——
  * 文件与可信来源都没变就不再重试（读路径不反复读配置与清单）；清单后来补回、同名重写，或配置从读不出恢复成可读，签名变了会再试一次。
  * 只记「读没读得出」不记 revision：读不出时缺了最主要的可信来源（文档里的锁），恢复后就该再试；可读期间配置换锁不会让坏锁变得可修
  * （写进配置的锁都先过了载入核对），每次配置写入不必多试。扫描开头的「读没读得出」可能是上一次读的旧值（theme-check／theme-sync
  * 先接受清单、后读配置），所以记失败时用试过之后的值 */
 let docOk;   // 域最近一次读配置是否成功（读不出为 false；本代还没读过为 undefined）
 var schScan = null;   // 同一段同步代码里刚扫过的锁（schemas 未命中时扫的那一遍）：留给紧随其后的 scanLocks 复用——只活到本段同步代码结束
 const badTried = new Map(), badWho = new Map();   // badWho＝每把坏锁最近一次的可信归属（按文件名，域代内保留：本代不再重试的坏锁沿用上次的结论）
 function scanLocks() {
 const out = [], bad = [], repairs = [];   // repairs＝本次扫描重建／归位好的锁摘要（「校验并修复」据此把受理时那次扫描修好的锁也算一处）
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
 /* 坏锁的可信归属：重建时找到过摘要相同的可信锁（配置文档、窗口已载入、在途操作、盘上清单重算），记下它属于哪个主题——这是删除与
  * 面板「资源损坏」的唯一归属依据；坏锁正文里自报的 themeId 不可信，不采用。本代不再重试的坏锁沿用上次的结论 */
 if (schScan) { const st = schScan; schScan = null; return st; }   // 同一拍里刚扫过（读文档时结构描述缓存未命中扫的那一遍）：直接复用，不再枚举、全量扫第二遍（性能审查 R2-03）
 const dir = lsStrict("locks");
 if (dir.error) { lockRepairs = 0; return { ok: [], bad: [], repairs, error: dir.error }; }   // 锁目录读不了：里面的锁一概不知，不当作「没有」
 for (const name of dir.list) {
 if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
 const digest = name.slice(0, -5), abs = path.join(assetsRoot, "locks", name);
 let raw = null, lock = null, fixed = null, ioErr = null;
 try {
 const lst = fs.lstatSync(abs);
 if (lst.isDirectory()) continue;   // 同名目录不是锁：不读、不算坏锁、不动它
 if (lst.isSymbolicLink() || !lst.isFile()) ioErr = "irregular";   // 符号链接等非常规文件：不跟随，按坏锁隔离
 else if (lst.size > LOCK_MAX) ioErr = "oversize";
 else raw = fs.readFileSync(abs);
 } catch (e) { if (e && e.code === "ENOENT") continue; ioErr = (e && e.code) || "io_error"; }   // 列目录与读之间文件没了：跳过
 if (raw !== null) lock = parseLock(raw);
 if (lock && lock.digest === digest) { out.push(lock); badWho.delete(name); if (unreadNames && unreadNames.has(name)) clearUnreadable(name); continue; }   // 读得出来的好锁：不留旧的归属与「读不出」计时
 if (!lock && raw === null && ioErr && ioErr !== "irregular" && ioErr !== "oversize") {   // 读不出字节（瞬时 I/O，或一直读不出）：不是坏锁
 /* 可信来源（配置文档、窗口已载入、在途操作）里有同一把锁（文件名＝锁摘要）时就地重建——重建好这一轮就当好锁；重建不了（写不进）记下
  * 归属：列表算它一处「资源损坏」、卸载能把它清走。本代对这把锁（文件与可信来源都没变）只试一次。 */
 const tw = trustedLocks().find((l) => l && l.digest === digest) || null;
 if (tw && !badTried.has(triedKey(abs, name) + "|" + sourceSig())) { lockRepairs++; fixed = restoreLock(tw); if (fixed) { repairs.push(fixed.digest); repaired(); } else badTried.set(triedKey(abs, name) + "|" + sourceSig(), true); }
 if (fixed) out.push(fixed);
 else { const who = badWho.get(name); noteUnreadable(name); bad.push(Object.assign({ name, digest, full: false, keep: [] }, who || {}, { themeId: tw ? tw.themeId : who && who.themeId, unreadable: true, reason: ioErr })); }
 continue;
 }
 if (lock) {   // 文件名与内容摘要不一致：内容自洽就归位；正确名字已存在＝多余副本，删掉
 try { lockRepairs++; if (readLock(lock.digest + ".json")) fs.unlinkSync(abs); else fs.renameSync(abs, lP(lock.digest)); fixed = readLock(lock.digest + ".json"); repaired(); } catch (e) {}   // 只有正确名字下的文件本身有效时这份副本才算多余，否则它可能是唯一的好副本：改名覆盖过去
 if (fixed) { repairs.push(fixed.digest); badWho.delete(name); const i = bad.findIndex((b) => b.digest === lock.digest); if (i >= 0) bad.splice(i, 1); }   // 正名文件本轮先被当成坏锁、现已被这份副本盖好：同一次扫描里不再算坏
 } else if (!(raw === null || badTried.has(triedKey(abs, name) + "|" + sourceSig()))) {   // 读不到字节（瞬时 I/O）不记；本代对这把坏锁（文件与可信来源都没变）已经试过：不再读配置、清单重建
 let cand = trustedLocks().find((l) => l && l.digest === digest) || null;
 if (!cand) { if (!scanCats) { try { scanCats = cats(); } catch (e) { scanCats = []; } } for (const c of scanCats) { for (const th of Array.isArray(c.cat.themes) ? c.cat.themes : []) { if (!plain(th)) continue; try { const l = mkLock(c.cat, c.bytes, th); if (l.digest === digest) { cand = l; break; } } catch (e) {} } if (cand) break; } }   // 多把坏锁共用同一次清单读取
 if (cand) { badWho.set(name, { themeId: cand.themeId, ident: ident(cand) }); fixed = restoreLock(cand); if (fixed) { lockRepairs++; repairs.push(fixed.digest); badWho.delete(name); repaired(); } }
 if (!fixed) { srcSig = null; badTried.set(triedKey(abs, name) + "|" + sourceSig(), true); }   // 记「试过之后」的签名：上面找可信锁时刚读过配置，读没读得出以那一次为准（扫描开头的值可能是上一次读的旧值）
 }
 if (fixed) out.push(fixed);
 else { let full = false; try { full = !!(raw && Array.isArray(lockJson(raw).packages)); } catch (e) {} bad.push(Object.assign({ name, digest, full, keep: raw ? raw.toString("latin1").match(/[0-9a-f]{64}/g) || [] : [] }, badWho.get(name) || {},
 { unreadable: !!(ioErr && ioErr !== "irregular" && ioErr !== "oversize"), reason: ioErr || null })); }   // unreadable＝非常规文件（符号链接等）读不了字节；读不出字节的常规文件在上面单独处理   // full＝正文能解析出完整包表（引用集合已知）；否则引用集合不完整，GC 不得据此删对象
 }
 /* 两张小表随文件消失而清理（性能审查 R2-07：此前域代内只增不减——每来一份新清单，每把坏锁的「试过」记录就多一条） */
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
 try { hist = cats(); } catch (e) { return fail("io_error"); }   // 清单目录读不了：不知道会不会重放，不接受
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
 /* 「不在」（ENOENT）才是缺失；读不出（EACCES／EIO…）是瞬时 I/O，不是资源的问题——objRead／catLoad 抛同一个 IO_FAULT，调用方按 io_error
 * 处理：不联网重下、不重算锁、不记版本失败（Theme Engine 3.1 R2，审查 R1-F3：此前一次读失败就当「缺失／损坏」，在用的健康版本被记成
 * integrity_failed 留 7 天、自动载入拒绝一个完好的版本，离线时白跑一趟重下）。 */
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
 /* 载入核对（§6.1）：内存锁自洽；盘上锁自洽且与内存锁同摘要（损坏时就地按内存锁重建后回读——内存锁来自配置文档、已核对的扫描
  * 或已接受的清单，都是可信来源）；每个对象字节与摘要相符；清单在盘且摘要相符；锁的包集合＝清单里该主题的依赖闭包、逐包摘要
  * 与字节数一致（少一项会让未核对的对象绕过载入核对）；hostApi 一致。bufs 里已有核对过的字节就不再读盘。 */
 /* allowCreate：只有活动锁的文件丢了才按内存锁重建（崩溃丢文件的自愈）；previous／别的锁文件缺失＝主题已被删除，
  * 不复活（否则回滚会写回一把没有对象的锁，留下一个永远失败的回滚按钮）。存在但损坏的照样就地重建。 */
 function chain(lock, bufs, allowCreate) {
 const no = () => ({ error: "integrity_failed" });
 try {
 if (!TC.validateLock(lock)) return no();
 if (!readLock(lock.digest + ".json")) { const st0 = fileState(lP(lock.digest)); if (!allowCreate && st0 === "missing") return no(); if (!restoreLock(lock)) return no(); }   // 读不了≠不在：说不好就按还在处理（就地重建）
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
 /* 版本健康（R01）：失败候选与用户回滚过的版本按锁摘要记在 assets/health.json（状态记录与不可变资源摘要关联，不动被签名覆盖的
  * 内容）。选锁＝活动锁，否则该主题「未判失败」的锁里序号最高的；全部判失败才退回最高序号那把（留给出手重试，试运行照常把门）。
  * 失败记录只认明确属于该版本的终态（init_failed／integrity_failed），取消、窗口销毁、网络、revision 冲突一律不记；
  * 7 天过期、首帧成功即清除；自动同步按次数退避（10 分钟→1 小时→24 小时）跳过，手动检查／重试／更新不受影响。 */
 const FAIL_TTL = 7 * 86400e3, FAIL_BACKOFF = [600e3, 3600e3, 86400e3], SYNC_BACKOFF = [30e3, 120e3, 600e3, 3600e3], VERSION_FAULTS = ["init_failed", "integrity_failed"];
 let healthMem = null, healthSig = null, healthHash = null;   // healthSig＝本代最后一次读盘／写盘后 health.json 的「修改时间:大小」，healthHash＝那一刻的内容摘要
 /* 盘上的健康文件和本代最后一次读到／写下的不一样时（每次请求的入口比签名；写盘前再比内容——时间戳与大小都相同的改动也看得出来）：
  * 别的代写过就采纳盘上的（作废缓存重读。换代中途新旧两代并存：旧代排水期里补记回滚、新代已经在写，谁拿着旧缓存写盘都会把对方刚写的
  * 记录整份盖掉——第三轮审查实测）；文件被改坏（读得出来、解析不了）而本代手里有一份完好的缓存，就按缓存把它修回来，记录不丢
  * （此前要等下一次写入碰巧用缓存整份重写才恢复，其间读到的都是空表）；读不出来（I/O）就作废缓存、交回「读不出期间」的处理：
  * 要写的改动照常排队，读得出来后补做（核对时读不出来不抛——抛出去会让回滚请求回 io_error 而配置已落盘、回滚记录没排队而丢失）。
  * 读—改—写在同一拍里同步完成，两代之间不会交错 */
 const hSig = () => { try { const st = fs.lstatSync(hP()); return st.mtimeMs + ":" + st.size; } catch (e) { return "none"; } };
 const diskHealth = () => { try { return fs.readFileSync(hP()); } catch (e) { if (e && e.code === "ENOENT") return null; throw e; } };   // 读盘上的原始字节；不存在＝null；其它读不出来抛出
 const healthSync = (exact) => {
 if (!healthMem) return;
 let same = false;
 try { same = exact ? sha(diskHealth() || Buffer.alloc(0)) === healthHash : hSig() === healthSig; } catch (e) { same = false; }   // 请求入口只比签名（一次 lstat）；写盘前比内容——时间戳与大小都相同的改动也看得出来。此刻读不出来不抛：说不清一不一样，按「变了」往下走
 if (same) return;
 let state = "ok", raw = null;   // ok＝盘上完好或不存在；io＝读不出来；corrupt＝内容坏了
 try { raw = diskHealth(); if (raw !== null) parseThemeJson(raw.toString("utf8"), 65536); } catch (e) { state = e && e.code && e.code !== "ENOENT" ? "io" : (e && e.code === "ENOENT" ? "ok" : "corrupt"); }
 /* 修回来：内容坏了，或者文件不在了而本代手里的缓存不是空的（只有本代把记录清空时才会自己删它——那时缓存也是空的；外部删除、清垃圾的工具）。
  * 排水期的旧代不修：新代把记录清空、文件删掉之后，旧代手里的是换代前的旧记录，修回去等于把新代刚清掉的记录救活——旧代采纳空表 */
 if (state === "corrupt" || (state === "ok" && raw === null && !draining && healthHash !== sha(""))) { healthWrite(); return; }   // healthWrite 随后更新签名与摘要
 healthMem = null;
 };
 const hP = () => path.join(assetsRoot, "health.json");
 /* 三张记录表都有界：每张至多 HEALTH_MAX 条，超出丢「时间最早」的（记录不是权威数据，丢旧条只影响保留与退避的精度，不会无界增长） */
 const HEALTH_MAX = 64, capOrder = (e) => (e && isInt(e.k) ? e.k : (e && e.at) || 0), healthCap = (h) => { for (const k of ["failed", "held", "good", "unread"]) { if (!plain(h[k])) continue; const m = h[k], ks = Object.keys(m); if (ks.length > HEALTH_MAX) ks.sort((a, b) => capOrder(m[a]) - capOrder(m[b])).slice(0, ks.length - HEALTH_MAX).forEach((d) => { delete m[d]; }); } };   // 「跑过」表按只增不减的计数丢最早的，其余按时间
 const KEEP_ALL = "*";   // corruptKeep 里的这一个记号＝那一刻锁目录枚举不了、盘上的锁说不清有哪些：这一代全留
 let healthUnreadable = false, unreadNames = null, corruptKeep = null;   // corruptKeep＝这一代读到过内容损坏的健康文件时盘上的锁：记录已经没了、说不清哪把是最近正常跑过的版本——这一代都留着   // unreadNames＝挂了「读不出」计时的锁文件名（内存镜像：扫描里按它决定要不要动健康记录）
 /* 「跑过」的先后（Theme Engine 3.1 R2）：每次记「跑过」给一个只增不减的序号（health.json 的 n），GC 据此挑「最近一次提交成功的版本」。
   * 此前比墙钟时间：系统时钟回拨之后最近跑通的版本反而排在前面，被挑中的是更早的那版——它钉着坏清单时永远清不掉（状态机实测） */
 const nextK = (h) => { let n = isInt(h.n) ? h.n : 0; for (const d of Object.keys(h.good)) if (plain(h.good[d]) && isInt(h.good[d].k) && h.good[d].k > n) n = h.good[d].k; h.n = n + 1; return h.n; };   // 文件被改写得计数倒退时，按表里最大的续
 const healthMut = [];   // 健康文件暂时读不出来（EACCES／EIO…）期间积压的改动：读得出来后按序补做再落盘——回滚保留、失败记录不丢
 function healthRead() {
 if (healthMem) return healthMem;
 let h = null, ioErr = false, corrupt = false, raw = null;
 try { raw = diskHealth(); h = raw === null ? null : parseThemeJson(raw.toString("utf8"), 65536); } catch (e) { if (e && e.code && e.code !== "ENOENT") ioErr = true; else if (!(e && e.code === "ENOENT")) corrupt = true; }   // 读不出来（I/O）≠内容坏了≠不存在
 if (ioErr) { healthUnreadable = true; return { failed: {}, held: {}, sync: {}, good: {}, unread: {} }; }   // 只读视图：当没有记录用，但不缓存、不落盘；下次读再试
 healthUnreadable = false;
 healthSig = hSig(); healthHash = sha(raw || Buffer.alloc(0));
 /* 内容坏了：记录按空表用（下一次写入覆盖坏文件）；但损坏时盘上的锁这一代都留着——启动维护会立刻用空表把文件重写，
  * 只看「此刻是否损坏」的话保护窗口一闪而过（Theme Engine 3.1 R2，对抗性自查） */
 if (corrupt && !corruptKeep) { const d = lsStrict("locks"); corruptKeep = new Set(d.error ? [KEEP_ALL] : d.list.filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).map((n) => n.slice(0, -5))); }   // 锁目录此刻枚举不了：说不清盘上有哪些锁——这一代按全留处理，不建成空集
 healthMem = { failed: plain(h) && plain(h.failed) ? h.failed : {}, held: plain(h) && plain(h.held) ? h.held : {}, sync: plain(h) && plain(h.sync) ? h.sync : {}, good: {}, unread: {} };
 const hg = plain(h) && plain(h.good) ? h.good : null;   // good＝跑过的版本（Theme Engine 3.1 R2）：条目只认「at 是安全整数」（文件可被本机改写）；k＝先后序号（没有记号的旧条目当最早）
 if (hg) for (const d of Object.keys(hg)) if (plain(hg[d]) && isInt(hg[d].at)) healthMem.good[d] = { at: hg[d].at, k: isInt(hg[d].k) ? hg[d].k : 0 };
 healthMem.n = plain(h) && isInt(h.n) ? h.n : 0;   // 「跑过」的序号计数（nextK）
 const hu = plain(h) && plain(h.unread) ? h.unread : null;   // unread＝首次读到「读不出」的锁文件名与时间（Theme Engine 3.1 R2，性能审查 R2-01）
 if (hu) for (const k of Object.keys(hu)) if (plain(hu[k]) && isInt(hu[k].at)) healthMem.unread[k] = { at: hu[k].at };
 /* IF-v2 §H：最近一次快照恢复结果（单条有界记录；theme-list.diagnostics 暴露） */
 const hsn = plain(h) && plain(h.snap) && str(h.snap.themeId) && (h.snap.outcome === "restored" || h.snap.outcome === "kept") && isInt(h.snap.at) ? { themeId: String(h.snap.themeId).slice(0, 64), outcome: h.snap.outcome, reason: h.snap.reason === "invalid" || h.snap.reason === "edited" ? h.snap.reason : null, at: h.snap.at } : null;
 healthMem.snap = hsn;
 /* 读得出来了：先把读不出期间积压的改动按序补做并落盘（审查 R1-F2：此前要等下一次「有东西可写」的改动才连带落盘，其间进程一退出就丢）；
  * 内存里的文件名集合在补做之后重建（排队的那几条「读不出」计时也在内） */
 if (healthMut.length) { for (const g of healthMut.splice(0)) { try { g(healthMem); } catch (e) {} } healthWrite(); }
 unreadNames = new Set(Object.keys(healthMem.unread));
 return healthMem;
 }
 /* 改健康记录的统一入口：读不出来时把改动排进队列（不落盘）；读得出来了由 healthRead 补做积压并落盘。fn 返回 false＝没什么要写 */
 function healthApply(fn) {
 healthSync(true);
 const h = healthRead();
 if (healthUnreadable) { healthMut.push(fn); return; }
 if (fn(h) === false) return;
 healthWrite();
 }
 function healthWrite() {
 const h = healthRead(); if (healthUnreadable) return;   // 读不出来时不写：不把「空表」落盘盖掉真实记录
 const empty = !Object.keys(h.failed).length && !Object.keys(h.held).length && !Object.keys(h.good).length && !Object.keys(h.unread || {}).length && !Object.keys(h.sync).length && !h.snap;
 let text = null, written = false;
 try { if (empty) { fs.unlinkSync(hP()); text = ""; } else { const out = { schema: 1, failed: h.failed, held: h.held, good: h.good, sync: h.sync, unread: h.unread || {} }; if (h.n > 0) out.n = h.n; if (h.snap) out.snap = h.snap; text = JSON.stringify(out); wAtom(hP(), text); } written = true; } catch (e) {}   // 记过「跑过」才带序号计数
 if (written) { healthSig = hSig(); healthHash = sha(text); }   // 没写成：签名与摘要保持原样（盘上没变），缓存里没落盘的改动等下一次写盘时一并落盘

 }
 /* 记账身份＝主题@版本:依赖闭包摘要（Theme Engine 3.1 R2）：入口包连同它必需的全部依赖包（id@版本:字节摘要，排序后）的摘要。
  * 与清单序号无关——锁摘要把 catalogSequence／catalogDigest 算了进去，清单一重新编号按锁摘要记的回滚保留就失效；也只认实际执行的
  * 字节：无关主题发版不丢记录，而同版本换了必需依赖（FX／schema／运行时）就是另一个要重新验证的候选（此前只看入口包字节：
  * 同版本换依赖的新闭包沿用旧的健康与回滚记录，更新、检查、同步也都不认它）。锁里找不到入口包时退回锁摘要。 */
 const closureKey = (lock) => lock.packages.map((p) => keyOf(p) + ":" + p.rawSha256).sort().join("\n");
 const catClosureKey = (cat, theme, keys) => { const by = keys || keyMap(cat.packages); return theme.packages.map((k) => k + ":" + (by.get(k) || { rawSha256: "?" }).rawSha256).sort().join("\n"); };
 const themeIdent = (cat, theme, keys) => theme.id + "@" + theme.version + ":" + sha(catClosureKey(cat, theme, keys)).slice(0, 32);
 /* 「有更新」＝目录版本更新，或版本号相同但依赖闭包变了（同版本换了必需依赖＝要重新验证的新候选）；版本号更低的不算。
  * 检查、列表、同步、更新共用（Theme Engine 3.1 R2，性能审查 R2-11：此前四处各写一遍）。run＝已装版本的那把锁。 */
 const hasUpdate = (theme, cat, keys, run) => !run || newer(theme.version, run.version) || (theme.version === run.version && catClosureKey(cat, theme, keys) !== closureKey(run));
 /* 锁是不可变、按内容摘要寻址的：同一把锁的身份只算一次（有界的内存表；Theme Engine 3.1 R2，性能审查 R2-06——此前 51 个主题
  * 一次 theme-list 把 51 把锁的身份算 253 遍）。锁摘要不合规的不记忆。 */
 const identMem = new Map();
 const ident = (lock) => {
 if (!lock || !Array.isArray(lock.packages)) return null;
 const keyed = !!(str(lock.digest) && HEX.test(lock.digest));
 if (keyed) { const d = identMem.get(lock.digest); if (d !== undefined) return d; }
 const d = lock.packages.some((p) => p.id === lock.themeId) ? lock.themeId + "@" + lock.version + ":" + sha(closureKey(lock)).slice(0, 32) : lock.themeId + "@" + lock.version + ":" + lock.digest;
 if (keyed) { if (identMem.size >= 512) identMem.clear(); identMem.set(lock.digest, d); }
 return d;
 };
 const failedNow = (d) => { const f = healthRead().failed[d]; return !!f && VERSION_FAULTS.indexOf(f.error) >= 0 && isInt(f.at) && f.at <= now() && now() - f.at < FAIL_TTL; };   // 只认两类失败码（文件可被本机改写，不下发任意文本）；at 在未来＝时钟回拨，按过期
 const cooling = (d) => { const f = healthRead().failed[d]; return !!f && failedNow(d) && now() - f.at < FAIL_BACKOFF[Math.min(f.count || 1, FAIL_BACKOFF.length) - 1]; };
 const heldNow = (d) => !!healthRead().held[d];
 const markFailed = (d, error) => { if (!d) return; healthApply((h) => { const prev = h.failed[d] || {}; h.failed[d] = { error, count: (prev.count || 0) + 1, at: now() }; healthCap(h); }); },
 clearFailed = (d) => { if (!d) return; healthApply((h) => { if (!h.failed[d]) return false; delete h.failed[d]; }); };
 /* 跑过（good）只在提交成功时记：首帧、下载完成、落锁、预下载都不算（I12 预下载不冒充健康版本）。markRan 只记这一笔、不动失败与回滚记录
  * （启动时给配置文档里的锁补记要用它：回滚锚点可以正是用户刚回滚掉的版本，那笔回滚记录必须留着）；markGood＝提交成功，失败与回滚记录一并解除。 */
 const markRan = (d) => { if (!d) return; healthApply((h) => { h.good[d] = { at: now(), k: nextK(h) }; healthCap(h); }); },
 markGood = (d) => { if (!d) return; healthApply((h) => { delete h.failed[d]; delete h.held[d]; h.good[d] = { at: now(), k: nextK(h) }; healthCap(h); }); },
 markHeld = (d) => { if (!d) return; healthApply((h) => { if (h.held[d]) return false; h.held[d] = { at: now() }; healthCap(h); }); };
 /* 跑过的先后：有记录取记录的序号；没有记录（3.1 R2 之前装的）但它是配置文档里的活动锁或回滚锚点——文档里的锁都是过了首帧＋提交才写进去的，
  * 同样算跑过（按最早）。其余 null＝没跑过。 */
 const ranAt = (d, doc) => { const g = d ? healthRead().good[d] : null; if (g) return isInt(g.k) ? g.k : g.at; return doc && d && (allDocLocks(doc).some((l) => ident(l) === d) || allDocPrevLocks(doc).some((l) => ident(l) === d)) ? 0 : null; };
 /* 「读不出」计时（Theme Engine 3.1 R2，性能审查 R2-01）：一直读不出的锁此前既不像坏锁那样 7 天后清走、卸载也删不到，它引用了什么
 * 又不知道——对象、清单、健康记录的回收从此永久停摆。按文件名记下第一次读到它读不出的时间：连续 7 天读不出、且没人引用
 * （配置文档、已载入、在途操作）才当坏锁清走。文件读得出来了就清掉计时。 */
 const noteUnreadable = (name) => { if (!unreadNames) unreadNames = new Set(); if (unreadNames.has(name)) return; unreadNames.add(name); healthApply((h) => { if (!plain(h.unread)) h.unread = {}; if (h.unread[name]) return false; h.unread[name] = { at: now() }; healthCap(h); }); };
 const clearUnreadable = (name) => { if (!unreadNames || !unreadNames.has(name)) return; healthApply((h) => { if (!h.unread || !h.unread[name]) { unreadNames.delete(name); return false; } delete h.unread[name]; unreadNames.delete(name); }); };   // 内存里的计时集合跟着改动一起更新：缓存若在这次改动之前被作废重读，盘上那条还没删
 /* 健康记录的清理：盘上锁、配置文档里都再没有这个身份的，一并清掉（gc 与启动维护时做）。失败记录另认一半来源：最新清单上仍在
  * 发布的版本——下载／核对阶段就判失败的候选没有锁在盘，记录要留到它不再发布，否则下一次自动同步又整包重下（对抗审查 R3-R5）。
  * sure＝看得清最新清单上有哪些版本（盘上有完好的清单、没有读不出或不合格的）：看不清时失败记录不清（Theme Engine 3.1 R2，状态机实测：
  * 唯一的清单被改坏后一次回收就把失败记录清空，清单补回来后自动同步又整包重下） */
 function healthPrune(doc, files, top, names, sure) {
 const h = healthRead(), live = new Set((files || []).map(ident)); if (healthUnreadable) return;   // 读不出来：不清（当没看见真实记录）
 names = names || new Set(files.map((l) => l.digest + ".json"));   // 盘上现有的锁文件名（好锁＋坏锁，取自本轮扫描）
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
 /* 版本分类（Theme Engine 3.1 R2，统一版本选择）：一个主题在盘上的锁按「版本身份」ident 归并——同一版本被清单重新编号后会有多把序号
  * 不同的锁，它们是同一个可执行版本；每个版本只看序号最高的那把（top）。应用、启动载入、更新、检查、列表、自动同步、GC、卸载共用这一份
  * 分类事实，不再各入口各写一套「取最新」（此前选锁滤掉失败版本、GC 却只按序号保护最新版本：B 失败后 A 只要不还在文档里就被回收，
  * 再应用只剩失败的 B；回滚记录只在自动同步里查，切回默认再应用又选回被回滚的版本）。
  * 偏好顺序（高的在前）：①未判失败且未被回滚的（含尚未试运行的预下载候选——应用时照常试运行把门）；②跑过但最近一次试用失败的（留给出手重试，
  * 不让更早的失败候选顶上来）；③没跑过、判失败的；④被用户回滚的——主动回滚是最强的「不要」：只要盘上还有别的版本，普通应用就不选它
  * （哪怕别的版本判过失败——那也只是再试运行一次）。全是①以外的版本时，用户点应用＝明确重试／重选。同级按清单序号。
  * 自动路径（启动恢复、自动同步）不走②③④。纯函数：不改盘上状态、不联网，时钟经 now()。
  * 返回：active＝活动锁；previous＝指向本主题的回滚锚点；versions＝偏好序的版本表；bySeq＝序号序；newest＝盘上序号最高的锁（更新候选，
  * 不看健康）；selected＝活动锁，否则普通应用会用的那把；healthy＝最近一次提交成功的版本的锁（GC 的保护锚点）。 */
 function classify(t, doc, files) {
 const byId = new Map();
 for (const l of files) {
 if (l.themeId !== t) continue;   // 先按主题过滤：别的主题的锁不算身份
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
 const versions = bySeq.slice().sort((a, b) => rank(b) - rank(a));   // 稳定排序：同级保持序号降序
 const active = lockOf(doc, t);
 return { active, previous: prevLockOf(doc, t), versions, bySeq, newest: bySeq.length ? bySeq[0].top : null,
 selected: active || (versions.length ? versions[0].top : null), healthy: healthy ? healthy.top : null };
 }
 const pickLock = (doc, t, files) => classify(t, doc, files || locks()).selected;
 const groupBy = (files) => { const m = new Map(); for (const l of files) { if (!m.has(l.themeId)) m.set(l.themeId, []); m.get(l.themeId).push(l); } return m; };   // 盘上的锁按主题分组（GC、列表、同步共用）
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
 try { const got = getDoc(); if (got.ok) gc(got.doc); else sweep(); } catch (e) {}   // 配置恰好读不出：回收做不了（失败关闭），陈旧的半截文件照清——不然没清就判 no_space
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
 if (out.ok && !out.replayed && !out.expired) syncRecovered();   // 回放／过期的清单不解除退避（它们本身就是失败态）
 return out;
 };
 const syncCooling = () => { const b = healthRead().sync; return !!b.fails && isInt(b.at) && b.at <= now() && now() - b.at < SYNC_BACKOFF[Math.min(b.fails, SYNC_BACKOFF.length) - 1]; };   // at 在未来＝时钟回拨，不退避
 const syncFailed = () => healthApply((h) => { h.sync = { fails: (h.sync.fails || 0) + 1, at: now() }; });
 const syncRecovered = () => healthApply((h) => { if (!h.sync.fails) return false; h.sync = {}; });
 async function resolve(op) {
 const got = getDoc();
 if (!got.ok) throw err(cfgErr(got.error));
 if (got.doc.revision !== op.rev) throw err("revision_conflict");
 /* 健康记录读不出（Theme Engine 3.1 R2，审查 R1-F1）：哪个版本失败过、被回滚过、跑过都说不清——不做版本选择。活动主题照常（活动锁
  * 来自配置文档，不靠健康记录）；别的主题回 io_error，稍后重试。 */
 healthRead();
 const activeL = lockOf(got.doc, op.themeId);
 if (healthUnreadable && !activeL) throw err("io_error");
 /* 活动主题的基准就是文档里的活动锁（不靠健康记录）——应用、更新都不必扫锁目录（主题在用时这是最高频的路径）；修复要看这一拍的扫描修好了
  * 哪些锁，别的主题要按盘上的锁分类，这两条才扫。 */
 const scan = activeL && op.intent !== "redownload" ? null : scanLocks(), c = activeL && scan === null ? { active: activeL, selected: activeL } : classify(op.themeId, got.doc, scan.ok), have = c.selected;
 if (scan && scan.error) throw err("io_error");   // 锁目录枚举不了：盘上有哪些锁一概不知——不按「没有可用的锁」重算，也不选版本（§17.10）
 /* 「已装版本」的基准（修复／更新都对它比）＝classify 的 selected：在用的，否则普通应用会选的那把 */
 const base = c.selected;
 /* 用既有锁：包表取自它的清单；盘上清单缺失／损坏时联网补一次（接受即落盘），补不回按完整性失败处理（此前是 io_error） */
 const keep = async () => {
 op.lock = base;
 try { op.byKey = catByKey(base); return; } catch (e) { if (e === IO_FAULT) throw e; }   // 这把锁钉着的清单此刻读不出：如实报文件系统错误，不联网补拉
 let accepted = null, pullErr = null;
 try { accepted = await pullCat(); } catch (e) { pullErr = e; }
 if (accepted && accepted.ok) { try { op.byKey = catByKey(base); return; } catch (e) { if (e === IO_FAULT) throw e; } }
 /* 这把锁钉的清单文件读不出来（盘上清单被改坏、半截），联网补回的也只有最新序号那一份（Theme Engine 3.1 R2）：按「同一主题版本、
  * 同一包集合」在盘上最新的合格清单里重算一把锁——对象是同一批（内容寻址），修复落到这把新锁上，旧序号的那把随后由 GC 回收。 */
 const same = (a, b) => a.length === b.length && a.every((p) => b.some((q) => keyOf(q) === keyOf(p) && q.rawSha256 === p.rawSha256 && q.rawBytes === p.rawBytes));
 const histSame = cats();
 for (const c of histSame.slice().reverse()) {
 const th = c.cat.themes.find((x) => plain(x) && x.id === base.themeId && x.version === base.version);
 if (!th) continue;
 let l = null;
 try { l = mkLock(c.cat, c.bytes, th); } catch (e) { continue; }
 if (l.catalogSequence !== base.catalogSequence && same(l.packages, base.packages)) { op.lock = l; op.byKey = keyMap(c.cat.packages); op.relock = true; return; }
 }
 if (histSame.unreadable.length) throw IO_FAULT;   // 盘上有清单此刻读不出：说不清同版本的那份在不在——不退到「最新清单上的版本」（那会换版本）
 /* 同一个版本在盘上再没有完好的清单可依：「校验并修复」退到最新清单上的这个主题——把这个主题修到可用（可能是更新的版本），
  * 不让用户对着一个永远 integrity_failed 的版本反复点修复。拉不到清单时如实报网络错误（离线修不了，不是完整性失败）。 */
 if (op.intent === "redownload" && accepted && accepted.ok && accepted.inst.has(op.themeId)) {
 const th0 = accepted.cat.themes.find((x) => plain(x) && x.id === op.themeId);
 /* 最新清单上的这个版本是用户主动回滚过的：「校验并修复」不替用户重选——不试运行、不提交、不解除回滚记录，如实说明（要用它就走
  * 「更新并应用」明确重选）。Theme Engine 3.1 R2，对抗审查 R3 */
 if (heldNow(themeIdent(accepted.cat, th0, accepted.byKey))) throw err("rolled_back");
 op.lock = mkLock(accepted.cat, accepted.raw, th0); op.byKey = accepted.byKey; op.relock = true; return;
 }
 if (pullErr && netErr(pullErr.code)) throw pullErr;
 throw corrupt();
 };
 if (op.intent === "redownload") {
 if (!base) {
 /* 这个主题在盘上已没有可用的锁（只剩归属可确认、却重建不了的坏锁）：按盘上最新清单重算一把——对象都在就不下载，照旧试运行＋提交 */
 let histRd; try { histRd = cats(); } catch (e) { throw err("io_error"); }
 if (histRd.blind) throw err("io_error");   // 最高序号的清单此刻读不出：说不清该按哪份修
 const top = histRd.length ? histRd[histRd.length - 1] : null, th = top ? top.cat.themes.find((x) => plain(x) && x.id === op.themeId) : null, st0 = top ? top.st : null;
 if (!top || catExpired(top.cat) || !th || !st0 || !st0.inst.has(op.themeId)) throw err(top ? (catExpired(top.cat) ? "expired_catalog" : (st0 && st0.te.get(op.themeId)) || "not_installed") : "offline");
 if (heldNow(themeIdent(top.cat, th))) throw err("rolled_back");   // 盘上能重算出来的只有用户回滚过的版本：修复不替用户重选（要点应用才是明确重选）
 op.lock = mkLock(top.cat, top.bytes, th); op.byKey = keyMap(top.cat.packages); op.rep = 1;   // 锁文件本身就是修好的一处
 return;
 }
 /* 盘上可用的只有用户回滚过的版本、且它不在用：「校验并修复」同样不替用户重选（修好了就会试运行＋提交，把回滚掉的版本换回来）——
  * 如实说明，要点「应用」才是明确重选。在用的那把不受此限。Theme Engine 3.1 R2，对抗审查 R3 */
 if (heldNow(ident(base)) && !(c.active && c.active.digest === base.digest)) throw err("rolled_back");
 op.lockBad = !readLock(base.digest + ".json") || scan.repairs.indexOf(base.digest) >= 0;   // 锁文件读不出：修复算一处——受理时已坏（上面那次扫描或别的窗口重建的也算），或收尾核对之前才坏；收尾前记一次
 await keep();
 return;
 }
 if (op.intent === "update") {
 if (!base) throw err("not_installed");
 let histUp; try { histUp = cats(); } catch (e) { throw err("io_error"); }   // 清单目录读不了：如实报文件系统错误，不是离线
 if (histUp.blind) throw err("io_error");   // 最高序号的清单此刻读不出：不拿旧的当最新、也不判「已是最新」
 const top = histUp.length ? histUp[histUp.length - 1] : null;
 if (!top || catExpired(top.cat)) throw err(top ? "expired_catalog" : "offline"); // 缓存清单已过期：不从它装新版本
 const theme = top.cat.themes.find((x) => plain(x) && x.id === op.themeId), st = top.st;
 if (!theme) throw err("not_installed");
 /* 与 apply／check 同口径：hostApi 或格式不支持的主题不可更新（此前直接按清单建锁——白下载全部对象、落一把必被载入核对拒绝的死锁） */
 if (!st || !st.inst.has(op.themeId)) throw err((st && st.te.get(op.themeId)) || "not_installed");
 /* 有更新＝目录版本更新，或版本号相同但依赖闭包变了（同版本换了必需依赖＝要重新验证的新候选）；版本号更低的不算有更新。两者都没有才是「已是最新」：
  * 原地核对——用户明确点的「更新并应用」＝对手上这把的重试，判失败／被回滚的版本也照走试运行 */
 let cand = null;
 try { cand = mkLock(top.cat, top.bytes, theme); } catch (e) { throw err("catalog_invalid"); }
 if (!hasUpdate(theme, top.cat, null, base)) { await keep(); op.same = true; return; }
 if (op.auto && (healthUnreadable || heldNow(themeIdent(top.cat, theme)) || cooling(themeIdent(top.cat, theme)))) { await keep(); op.skipAuto = true; return; }   // 自动同步驱动的：判了 latest 之后别的窗口已让这个候选进了退避、或用户刚回滚了它——不再试运行，原地核对后收尾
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
 if (!readLock(name)) { schScan = null; try { wAtom(lP(op.lock.digest), JSON.stringify(op.lock)); } catch (e) { throw err(fsErr(e)); } }
 if (!readLock(name)) throw corrupt();
 }
 const execFail = (res) => (res && res.error === "unsupported_target" ? "unsupported_host" : res && res.error === "compile_failed" ? "integrity_failed" : res && res.error === "exec_timeout" ? "window_busy" : "init_failed");   // 冷层执行超时＝窗口一时没空执行（环境问题），不记成版本失败
 async function trial(op) {
 const v = chain(op.lock, op.bufs);
 if (!v.ok) throw err(v.error);
 /* Theme Engine 2.1（03 §1「合并裁决与拒绝路径」）：mount 载荷里的设置必须先过目标锁 schema 的 validateSettings——
  * migrateSettings 报 incompatible（降级：新键无法在目标 schema 表示、原值透传）或 ok:false（存量设置损坏）时
  * 绝不下发未验证的值：操作以 invalid_config 收尾（面板可展示、不记版本失败），现用实例与设置原样保留、
  * 不清空、不静默退回 cur。校验放在引导（deliver）之前：失败的试用不往隔离世界引导候选实例。 */
 /* 配置文档这一拍读不出（store io_error——Windows 上杀软／索引器对刚换名的 theme-config.json 的瞬时共享冲突就会落到这里）：
  * 现用设置说不清，trialSettings 会把 cur 折成 null、拿缺省值当有效设置带进 mount 与提交（实测：用户设置被覆盖成缺省、
  * 快照被当孤儿清掉）。与 resolve() 同口径失败关闭：io_error 提示重试，不引导候选实例、不推 trial；已取消的操作照旧按取消收尾。 */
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
 /* 试用期的有效设置（迁移补哨兵／降级投影／快照恢复值）随提交走设置事务（IF-v2 §H）：降级把投影落盘、
  * 恢复把完整值落盘；快照恢复在提交落盘成功后删快照（中断成孤儿，touchSnapshots 自愈）。
  * op.trialSchema＝试用锁自己的 schema：提交事务里设置要按「目标锁」的 schema 复验（活动锁此时还是旧版）。 */
 op.trialValue = ts.value;
 op.trialSchema = ts.schema || null;
 op.snapRestore = ts.restore ? snapFile(op.themeId, ts.restore) : null;
 op.instance = rid(16); // §9.2：instance／nonce 均为 32 位小写十六进制（包 activate 断言；原 rid(4) 只有 8 位，真机一执行即抛 invalid boot ids）
 op.nonce = rid(16);
 const res = await deliver(op.wc, op.lock, v, op.lang, op.tokens, op.instance, op.nonce, "zusage-theme-boot-" + op.lock.digest.slice(0, 12), () => live(op));
 if (!res || !res.ok) throw err(execFail(res), "exec failed");
 const runtime = doc.ok && doc.doc.runtime ? doc.doc.runtime : { quality: "adaptive" };
 /* 等待执行结果期间已被取消：包已在隔离世界里 activate（实例已建）。把实例交给窗口、随即以取消收尾——会话收到终态当场销毁它；
  * 不注册令牌、不起 8 秒定时器（此前照样注册、照样推 trial，候选实例要挂到超时才拆）。设置未过校验时不再推 trial
  * 事件（未验证的值不进 mount 载荷），以取消收尾即可。 */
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
 clearFailed(ident(op.lock));   // 真实首帧＝本机可运行的证明：清掉失败记录（回滚保留要到提交成功才解除）
 }
 async function commit(op) {
 /* J03：settings 随提交走设置事务——同 digest 再提交时 store 需要该主题的 schema 复验设置（与 apply 同一条配置写入）；
  * 旧 store（热换窗口）不认第二参，settings 变化沿旧行为幂等短路，不丢现值。
  * IF-v2 §H：settings 取试用期的有效值（op.trialValue＝迁移补哨兵／降级投影／快照恢复值）——降级把投影替换盘上完整值
  * （完整值在快照里，不丢）、重升把恢复值写回；没走试用面的调用（历史）仍取文档现值。 */
 const res = await themeStore.commit({ protocol: 1, expectedRevision: op.rev, themeId: op.themeId, lock: op.lock, settings: op.trialValue !== undefined ? op.trialValue : settingsFor(op.themeId) },
  { schemas: op.trialSchema ? Object.assign({}, schemas(), { [op.themeId]: op.trialSchema }) : schemas() });
 let landed = res && res.ok ? res : null;
 if (!landed) {
 /* 回执丢失认账只认传输类失败（回执缺失／io_error／unavailable；事务超时杀 worker 也归 io_error）：此时按当前文档认账，
  * 配置其实已落盘的那次提交仍算成功——否则面板报失败、「跑过」不记、各窗口也没有广播。
  * 语义失败必须如实抛出（W2-A01-02 F2）：invalid_config（设置没过目标 schema／无 schema／revision 溢出）与
  * revision_conflict（别的写者动了文档，带 settings 的提交落没落盘说不清）——同 digest 再提交时锁摘要与活动锁恒相等，
  * 按摘要认账会把它们吞成「提交成功」：markGood 清掉回滚保留、广播成功，盘上设置实际没写。 */
 const code = res && res.error;
 if (res && code !== "io_error" && code !== "unavailable") throw err(code);
 const cur = getDoc();
 const curL = cur.ok ? lockOf(cur.doc, op.themeId) : null;
 if (curL && op.lock && curL.digest === op.lock.digest) landed = { changed: true };
 else throw err((res && res.error) || "io_error");
 }
 op.changed = landed.changed !== false;
 markGood(ident(op.lock));   // 提交成功：记「跑过」，失败记录与回滚保留一并解除
 if (op.snapRestore) {   // 恢复值已落盘：删快照（删除失败＝孤儿，touchSnapshots 按自愈规则清）
 try { fs.unlinkSync(op.snapRestore); } catch (e) {}
 op.snapRestore = null;
 noteSnapRestore(op.themeId, "restored", null);
 }
 if (op.changed) {
 let doc = landed.doc;
 if (!doc) { const got = getDoc(); doc = got.ok ? got.doc : null; }
 /* 回滚锚点与刚提交的是同一个版本（旧序号的那把锁、或按新清单重算前的旧锁）：回滚对它只在同版本的两把锁之间打转、
  * 对重算过的锁更只会 integrity_failed——用事务清掉这个无意义的锚点，旧锁与坏清单随后由 GC 回收（Theme Engine 3.1 R2）。 */
 const prevOp = doc ? prevLockOf(doc, op.themeId) : null;
 if (prevOp && (op.relock || ident(prevOp) === ident(op.lock)) && typeof themeStore.prunePrevious === "function") {
 try { const pr = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.revision, themeId: op.themeId }); if (pr && pr.ok && pr.changed !== false && pr.doc) doc = pr.doc; } catch (e) {}
 }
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
 if (error && error !== "cancelled" && !op.cx) { if (op.auto && (netErr(error) || error === "io_error")) syncFailed(); synced = false; }   // 自动同步驱动的更新以网络类错误收场：记一笔退避——否则下一次浮层起来立刻再拉再试，毫无间隔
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
 const DRAIN_ALLOW = ["theme-get", "theme-list", "theme-ready", "theme-cancel", "theme-diag", "theme-stats-get", "theme-stats-add", "theme-stats-clear"];   // 其余动作都会起新的异步工作（等首帧、等下载、等事务）：排水期进旧代没人收尾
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
 if ((draining || d.stopped) && req && DRAIN_ALLOW.indexOf(req.action) < 0) { try { void deliverPluginRequest(wc, req.requestId, { ok: false, error: "unavailable" }); } catch (e) {} continue; }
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
 if (lockBad || op.relock) op.rep++;   // 锁文件修好、或按新清单重算了一把，都算一处
 if (!op.rep) return finish(op, null, { same: true, checked: op.lock.packages.length });
 }
 if (op.skipAuto) return finish(op, null, { skipped: "cooling" });   // 自动同步让路：不换锁、不试用（面板不把它当成「已是最新」）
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
 /* 可达性（§5）与有界保留（Theme Engine 3.1 R2）。保护：活动锁 ∪ previous（被显式删除的主题除外）∪ 仍被窗口载入的锁 ∪ 进行中操作的目标锁
  * ∪ 每个主题的三把——普通应用会选的（选锁口径，与面板显示一致）、最近一次提交成功的（更新失败不挤掉它；用户主动回滚到的版本也在内）、
  * 盘上序号最高的（更新候选：失败／被回滚／预下载未试运行，留给手动重试与更新）。其余历史版本才是可回收的。
  * 失败关闭：配置读不出、锁目录枚举不了、仍有引用集合不完整的坏锁（截断到摘要之前／读不出字节）、对象目录枚举不了——不删任何对象；
  * 坏锁正文里出现过的对象摘要一律保留，有坏锁在时清单文件也不清（留作日后重建的来源）。返回实际删掉的对象摘要（卸载按它核算释放字节）。 */
 function gc(doc, drop) {
 if (!doc) return new Map();   // 配置读不出：文档里的活动锁与回滚锚点都看不到——失败关闭，什么都不删
 const scan = scanLocks();
 if (scan.error) return new Map();   // 锁目录枚举不了（不是「不存在」）：谁引用了哪些对象无从得知，这一轮什么都不删
 const files = scan.ok, anchors = [], add = (l) => { if (l && str(l.digest) && HEX.test(l.digest)) anchors.push(l); };
 for (const l of allDocLocks(doc)) add(l);
 for (const l of allDocPrevLocks(doc)) if (!(drop && l && l.themeId === drop)) add(l);
 eachLoaded(add);
 ops.forEach((o) => { if (!o.finished) add(o.lock); });
 const byTheme = groupBy(files);
 healthSync(true);   // 回收多由定时器触发、不经请求入口：读健康记录之前先与盘上对齐——别的代（换代中途写过记录的那一代）写的记录，不被这一轮清理整份盖掉
 const hv = healthRead();
 for (const [t, own] of byTheme) { if (drop && t === drop) continue; if (healthUnreadable) { for (const l of own) add(l); continue; } const c = classify(t, doc, own); add(c.selected); add(c.healthy); add(c.newest); }   // 健康记录读不出：说不清哪把是最近正常跑过的版本——别的主题的锁这一轮一把不删（只删被显式卸载的主题），读得出来再回收历史
 const keep = new Set(anchors.map((l) => l.digest)), reach = new Set(), seqs = new Set();
 if (corruptKeep) { if (corruptKeep.has(KEEP_ALL)) for (const l of files) keep.add(l.digest); else for (const d of corruptKeep) keep.add(d); }   // 健康文件内容损坏时盘上的锁：这一代不回收历史（那一刻锁目录枚举不了的：全留）
 const survivors = [];   // 这一轮之后还留在盘上的好锁：健康记录按它清——这一轮刚回收的锁，记录同一轮就清（此前按回收前的扫描结果清，要等下一轮，连续两次回收结果不一样）
 for (const l of files) {
 if (!keep.has(l.digest)) {
 try { fs.unlinkSync(lP(l.digest)); } catch (e) { survivors.push(l); for (const p of l.packages) reach.add(p.rawSha256); seqs.add(l.catalogSequence); }   // 删不掉（Windows 文件占用等）：这一轮它的对象与清单照旧当被引用——不留一把内容自洽、对象却没了的悬空锁；下一轮再删
 continue;
 }
 survivors.push(l);
 for (const p of l.packages) reach.add(p.rawSha256);
 seqs.add(l.catalogSequence);
 }
 for (const l of anchors) { for (const p of l.packages) reach.add(p.rawSha256); seqs.add(l.catalogSequence); }
 const refs = new Set(anchors.map((l) => l.digest)), stale = now() - 7 * 86400e3, stillBad = [], unsure = [];
 for (const b of scan.bad) {
 const hold = () => { stillBad.push(b); for (const d of b.keep) reach.add(d); if (!b.full) unsure.push(b.name); };   // 引用集合不完整的坏锁还在：对象这一轮不回收
 if (b.unreadable) {   // 读不出字节的锁：不是坏锁。被配置文档／已载入／在途操作按文件名（＝锁摘要）引用的必须留；刚写的（7 天内）按瞬时 I/O 留；
 if (refs.has(b.digest)) { hold(); continue; }   // 其余的连续 7 天读不出才当坏锁清走（Theme Engine 3.1 R2，性能审查 R2-01：此前永久钉住回收）
 let fresh = true, u = hv.unread ? hv.unread[b.name] : null;
 try { const age = now() - fs.lstatSync(path.join(assetsRoot, "locks", b.name)).mtimeMs; fresh = age >= 0 && age < 7 * 86400e3; } catch (e) { if (e && e.code === "ENOENT") fresh = false; }
 if (fresh || !(u && isInt(u.at) && u.at <= now() && now() - u.at >= 7 * 86400e3)) { hold(); continue; }   // 它引用了什么不知道——不满 7 天：对象这一轮不回收
 try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { hold(); }
 continue;
 }
 let referenced = refs.has(b.digest);
 try { const age = now() - fs.lstatSync(path.join(assetsRoot, "locks", b.name)).mtimeMs; referenced = referenced || (age >= 0 && age < 7 * 86400e3); } catch (e) { if (!(e && e.code === "ENOENT")) referenced = true; }   // 修改时间在未来（时钟回拨）的不算「刚坏」；读不到修改时间＝说不清：留着
 if (referenced) hold();
 else { try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { hold(); } }   // 无人引用的坏锁留 7 天（给重建留机会）后清走，不让它永久钉住清单回收
 }
 scan.bad = stillBad;
 const lockNames = new Set(files.map((l) => l.digest + ".json").concat(scan.bad.map((b) => b.name)));   // 盘上现有的锁文件名：清「读不出」计时用（不再枚举一遍目录）
 const objs = lsStrict("objects"), doomed = new Map();
 if (!unsure.length && !objs.error) for (const name of objs.list) if (HEX.test(name) && !reach.has(name)) { try { const n = fs.statSync(oP(name)).size; fs.unlinkSync(oP(name)); doomed.set(name, n); } catch (e) {} }   // 对象目录读不了＝不知道哪些无引用：一个不删
 let hist = null;
 try { hist = cats(); } catch (e) {}
 if (hist && !scan.bad.length) {
 const maxSeq = hist.length ? hist[hist.length - 1].sequence : 0;
 for (const s of hist) if (s.sequence < maxSeq && !seqs.has(s.sequence)) { try { fs.unlinkSync(eP(s.sequence)); } catch (e) {} }
 for (const n of hist.bad) if (n < maxSeq && !seqs.has(n)) { try { if (fs.statSync(eP(n)).mtimeMs < now() - 3600e3) fs.unlinkSync(eP(n)); } catch (e) {} }   // 读得出来却不合格、没有锁引用它的清单：1 小时后回收（此前永远留着，每次扫描都要读一遍）
 }
 for (const name of ls("catalog")) if (/^[0-9]{1,9}\.env$/.test(name)) { try { fs.unlinkSync(path.join(assetsRoot, "catalog", name)); } catch (e) {} }   // 退役信封（v816 前的 <seq>.env）顺带回收
 const surePub = !!hist && !hist.blind && !hist.bad.length && hist.length > 0;   // 看得清最新清单上有哪些版本
 if (!scan.bad.length) healthPrune(doc, survivors, surePub ? hist[hist.length - 1] : null, lockNames, surePub);   // 有坏锁在时不清记录：坏锁背后可能正是某条记录对应的版本，归属确认之前不动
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
 /* dev-local 生效判定（入口包直连与 schema 取源共用）：dev-local.json 给了本主题的仓库绝对路径，且工作树里包目录与
  * 05-theme-external.js 都在。themeId 来自锁（已过 tidOk）或 dev-local.json 的键（调用方先过 tidOk，不拿它拼路径）。 */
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
   /* 工作树里的依赖行可能已前移（如 schema 升版）而本机锁里还是旧号：按锁的清单把 __raxRequire("<id>@…") 对齐到已装版本，
    * 否则引导脚本在「缺包」上抛、实例起不来（2026-12-21 snowtale.schema 1.1.0→1.1.1 真机 init_failed）。 */
   for (const p2 of (cat && Array.isArray(cat.packages) ? cat.packages : [])) {
    if (!p2 || typeof p2.id !== "string" || p2.id === themeId || typeof p2.version !== "string" || !/^[0-9A-Za-z._-]+$/.test(p2.id)) continue;
    body = body.replace(new RegExp('__raxRequire\\("' + p2.id + '@[^"]*"\\)', "g"), '__raxRequire("' + p2.id + "@" + p2.version + '")');
   }
   LOG("theme dev-local override:", themeId + "@" + version, p.dir);
   return "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})";
  } catch (e) { return null; }
 }
 /* dev-local 连 schema 一起取源（2027-01-03）：此前只换入口包——包内挂载校验用的是源码自带的 spec（如 2.1 的 36 键），
  * 主进程却按锁里的旧 schema（33 键）备设置，键数不等即在 mount 处 init_failed（真机 snowtale／frostrink 双挂）。
  * 源码求值只在窗口隔离世界做（与入口包同一信任面；域不执行 JS）：把工作树 01-config.js 原样交给 themeExec，取
  * zu*SettingsSpec() 的 JSON 回来，按源码签名（mtime:size）缓存；源码改了下一拍请求重新取。 */
 const DEV_SPEC_FN = /function (zu[A-Za-z0-9]*SettingsSpec)\s*\(/g;
 const devSchemas = new Map();   // themeId → { sig, schema|null, at }：schema 为 null＝这个签名还没取到（源码有错／窗口不可用），2 s 内不重试
 const devLocalSig = (p) => { try { const st = fs.statSync(p.cfg); return st.isFile() ? st.mtimeMs + ":" + st.size : null; } catch (e) { return null; } };   // 与入口包读源同口径（跟链接）：只拿它当缓存签名
 const devSchemaJson = (text) => { try { const obj = parseThemeJson(text, 65536); return TC.validateSchemaAsset(obj) ? obj : null; } catch (e) { return null; } };
 /* 请求入口先取一遍：只在 dev-local 配了主题且源码签名变了时才有一次隔离世界往返；往返带上限（250 ms），窗口忙时不拖住
  * 这次请求——缓存没热起来这一拍照旧用锁里的 schema，下一拍再取（迟到的成功结果照样进缓存）。没有要取的返回 null：
  * 请求入口不为它多等一拍（动作照旧同步起跑）。 */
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
  for (const t of Array.from(devSchemas.keys())) if (typeof cfg[t] !== "string") devSchemas.delete(t);   // 从 dev-local.json 移除的主题：缓存项随手清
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
 /* 源码 schema 的采用条件：运行中的 Core 能把现用设置迁到它上面（迁移表覆盖缺键；没有迁移能力时设置本来就过它）。迁不动
  * 就留锁里的 schema——文档照旧可读、行为同此前（包在挂载处 init_failed），绝不让存量设置被判 corrupt_config。返回 null＝不采用。 */
 function devSchemaFor(themeId, got) {
  const cfg = devLocalCfg(), p = cfg ? devLocalPaths(themeId, cfg) : null, st = p ? devSchemas.get(themeId) : null;
  if (!st || !st.schema || st.sig !== devLocalSig(p)) return null;
  const v = got && got.ok && plain(got.doc.settings[themeId]) ? got.doc.settings[themeId] : st.schema.defaults;
  if (!MIG) return typeof TC.validateSettings === "function" && TC.validateSettings(st.schema, v) === true ? st.schema : null;
  const r = TC.migrateSettings(st.schema, v);
  return r && r.ok && !r.incompatible ? st.schema : null;
 }
 /* 引导脚本分两段（R08）：BOOT 里的 instance／nonce 每次随机，写进脚本体就让脚本体每次都是新字符串——冷层 vm.Script 的语法校验
  * 永远命中不了 V8 编译缓存（约 1.6 MB 同步编译约 25 ms，占一次载入主线程块的九成；同一字符串第二次编译≈0 ms）。改为先投一段极小
  * 脚本把 BOOT 写进隔离世界的 window，再投「与锁一一对应」的固定脚本体：同一把锁第二次起编译≈0 ms。两段都经 themeExec（位置卫兵＋
  * 只编译不运行的语法校验＋执行同一份字符串，§8.3 不变）。按窗口串行投递：同一窗口的实载与试用（同锁重下时并存）不能交错，
  * 否则后到的脚本体可能读到另一段 BOOT。 */
 const bootChains = new Map(), bootGen = new Map();   // 投递代际：窗口导航／销毁时前进，两段之间换了文档就不再投脚本体
 function bootScript(lock, cat, theme, lang, tokens, instance, nonce, bufs, devSch) {
 const boot = { instance, nonce, themeId: lock.themeId, version: lock.version, lockDigest: lock.digest, lang: lang === "en" ? "en" : "zh", tokens };
 const L = ["(function(){", "var BOOT=window.__raxBoot;",
 "if(!BOOT||!/^[0-9a-f]{32}$/.test(String(BOOT.instance))||!/^[0-9a-f]{32}$/.test(String(BOOT.nonce)))throw new Error('rax theme: boot missing');",   // 固定文本里的形状断言：BOOT 段落到旧文档、本段落到新文档时失败关闭
 "var M=Object.create(null);",
 "function __raxRequire(k){var m=M[k];if(!m)throw new Error('rax theme: missing package '+k);return m;}",
 "function __raxRegister(k,f){var e={};f(__raxRequire,e);M[k]=Object.freeze(e);}", "var ENTRY=" + JSON.stringify(theme.entry) + ";"];
 const devOn = !!devLocalPaths(lock.themeId, devLocalCfg());   // 入口包直连生效中
 for (const key of topo(cat, theme)) {
  const p = cat.packages.find((x) => keyOf(x) === key);
  const devSrc = devOn && key === theme.entry ? devLocalEntry(lock.themeId, lock.version, cat) : null;
  /* 入口包直连时 schema 包同取源码（dev-local 连 schema 一起取源）：devSch＝deliver 这一拍采用的源码 schema；包里 __raxRequire
   * 拿到的与主进程校验设置的是同一份 */
  const devSchP = devSch && p && p.id === lock.themeId + ".schema" ? devSch : null;
  const verified = bufs && bufs.get(p.rawSha256);
  L.push("__raxRegister(" + JSON.stringify(key) + "," + (devSrc || (devSchP ? SCHEMA_SHELL + JSON.stringify(devSchP) + ";\n})\n" : null) || (verified || fs.readFileSync(oP(p.rawSha256))).toString("utf8")) + ");");
 }
 L.push("var p=__raxRequire(ENTRY).pkg;", "if(!p||typeof p.activate!=='function')throw new Error('rax theme: entry missing pkg.activate');",
 "var inst=p.activate({instance:BOOT.instance,nonce:BOOT.nonce,themeId:BOOT.themeId,version:BOOT.version,lockDigest:BOOT.lockDigest,lang:BOOT.lang,tokens:BOOT.tokens,post:function(m){window.postMessage(m,'*');}});",
 "if(!inst||typeof inst.handle!=='function'||typeof inst.dispose!=='function')throw new Error('rax theme: bad instance');", "return BOOT.instance;", "})();");
 return { pre: "window.__raxBoot=" + JSON.stringify(boot) + ";", main: L.join("\n") };
 }
 /* gate：两段之间复查（试用操作在此期间被取消就不再投脚本体——包还没 activate，没有实例要收拾） */
 async function deliver(wc, lock, v, lang, tokens, instance, nonce, label, gate) {
 /* dev-local 采用与否对着读路径同一份文档（getDoc）判定：与同一拍 schemas() 的结论一致，不另读一遍盘 */
 const devSch = devLocalPaths(lock.themeId, devLocalCfg()) ? devSchemaFor(lock.themeId, getDoc()) : null;
 const b = bootScript(lock, v.cat, v.theme, lang, tokens, instance, nonce, v.bufs, devSch), key = wc && wc.id, gen = bootGen.get(key) || 0;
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
 const cast = (doc) => { const liveDigests = activeDigestSet(doc); for (const [k, m] of loaded) { if (m instanceof Map) { for (const [tid, l] of m) if (!l || !liveDigests.has(l.digest)) m.delete(tid); if (!m.size) loaded.delete(k); } else if (!m || !liveDigests.has(m.digest)) loaded.delete(k); } broadcastTheme(doc); };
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
 /* 锁钉住的 schema 包（W4-A01-02 回滚对齐用）：包字节在载入核对阶段已按摘要验过，这里按摘要读盘解析。 */
 const schemaOfLock = (lock) => {
 const entry = lock && Array.isArray(lock.packages) ? lock.packages.find((p) => p.id === lock.themeId + ".schema") : null;
 if (!entry) return null;
 try { return schemaOf(fs.readFileSync(oP(entry.rawSha256)).toString("utf8")); } catch (e) { return null; }
 };
 /* 主题设置：文档里没有该主题的键（首次安装、尚未提交）时取结构描述的 defaults——包挂载要求设置键齐全，
  * 空对象会被包判 invalid mount payload（真机新装即 fault）。试用事件与首次提交都从这里取。 */
 const settingsFor = (themeId) => { const got = getDoc(), cur = got.ok ? got.doc.settings[themeId] : null; return plain(cur) ? cur : (schemas()[themeId] || {}).defaults || {}; };
 /* 试用设置失闭的明细（Theme Engine 2.1）：面板经 theme-list.diagnostics.incompatible 展示「哪个主题、哪个候选版本、
  * 哪些键无法在目标 schema 表示」。同一主题以最近一次失败为准；设置修正（键从存量文档消失）或该主题试用成功后不再展示／清除。 */
 const trialIncompat = new Map();
 const noteTrialOk = (themeId) => { trialIncompat.delete(themeId); };
 const noteTrialIncompat = (themeId, lockDigest, keys) => { trialIncompat.set(themeId, { themeId, lockDigest, keys: (Array.isArray(keys) ? keys : []).slice(0, 32), at: now() }); };
 /* IF-v2 §H：快照恢复结果记账（单条，health.json 随行落盘；theme-list.diagnostics 暴露）。outcome＝restored（恢复值已随提交落盘）
  * ／kept（保留现值未恢复：reason＝invalid 快照过不了目标 schema｜edited 状态已前进、快照被当孤儿清走）。 */
 const noteSnapRestore = (themeId, outcome, reason) => { healthApply((h) => { h.snap = { themeId: String(themeId || "").slice(0, 64), outcome, reason: reason || null, at: now() }; }); };
 const incompatView = (doc) => {
 const out = [];
 for (const rec of trialIncompat.values()) {
 const cur = doc && plain(doc.settings) ? doc.settings[rec.themeId] : null;
 if (!plain(cur) || !rec.keys.some((k) => Object.prototype.hasOwnProperty.call(cur, k))) continue;   // 设置已修：不再展示
 out.push({ themeId: rec.themeId, lockDigest: rec.lockDigest, keys: rec.keys.slice() });
 }
 return out;
 };
 /* SnowFX 4.1：试用设置按「试用锁自己钉住的 schema 包」对齐——更新试用时活动锁还是旧版（旧 schema 键集），
  * 不按试用锁迁移的话新包挂载会收到旧代设置、在精确校验处 fault（init_failed），key-adding 更新流走不通。
  * Theme Engine 2.1（03 §1）：一切进 mount 的设置先过目标锁 schema 的 validateSettings——incompatible
  * （降级透传的新键）与 ok:false（存量设置损坏）都失闭不退回。返回 { ok, value } 或
  * { ok:false, reason, keys }（keys＝无法在目标 schema 表示的键名，挂 diagnostics.incompatible 用）。 */
 function trialSettings(op, doc) {
 const cur = doc.ok && plain(doc.doc.settings[op.themeId]) ? doc.doc.settings[op.themeId] : null;
 const entry = op.lock && Array.isArray(op.lock.packages) ? op.lock.packages.find((p) => p.id === op.themeId + ".schema") : null;
 /* dev-local 连 schema 一起取源：源码 schema 采用中时，试用挂载的设置也按它准备——deliver 挂进去的入口包是源码构建（包内 exact
  * 键集校验），按锁里的旧 schema 降维会在 mount 处 init_failed。采用判定用调用方这一拍的文档。 */
 let schema = devSchemaFor(op.themeId, doc);
 if (!schema && entry) { try { const b = op.bufs ? op.bufs.get(entry.rawSha256) : null; schema = schemaOf((b || fs.readFileSync(oP(entry.rawSha256))).toString("utf8")); } catch (e) {} }   // 核对过的字节已在 op.bufs：不再读一遍盘
 /* 审查 B P3：读不到试用锁的 schema 时不能回退 cur（旧代键集会让新包在精确校验处 fault）——回退缺省。
  * 实际到不了这里：试用锁的对象在 §6.1 载入核对阶段已按摘要验过，schema 读不出即 integrity_failed。 */
 if (!schema) return { ok: true, value: (schemas()[op.themeId] || {}).defaults || {} };
 const vset = typeof TC.validateSettings === "function" ? (s, v) => TC.validateSettings(s, v) : null;
 const unknownOf = (v) => (plain(v) ? Object.keys(v).filter((k) => !Object.prototype.hasOwnProperty.call(schema.fields, k)) : []);
 const rejected = (reason, v, keysOverride) => ({ ok: false, reason, keys: Array.isArray(keysOverride) ? keysOverride.slice(0, 32) : unknownOf(v || cur || {}) });
 if (!MIG) {
 /* 热换窗口（旧 store／contract 在跑，迁移能力探测失败）：设置能过目标 schema 校验才放行；连 validateSettings
  * 都没有的更旧 contract 沿用 4.1 前的行为保留 cur（记日志，不静默）。 */
 if (vset) { const v = cur || schema.defaults || {}; return vset(schema, v) ? { ok: true, value: v } : rejected("settings fail target schema (migration unavailable)", v); }
 try { LOG("theme trial settings kept as-is: migrateSettings unavailable (cold files pending restart)"); } catch (e) {}
 return { ok: true, value: cur || schema.defaults || {} };
 }
 const r = TC.migrateSettings(schema, cur || schema.defaults);
 if (!r.ok) return rejected("settings fail target schema: " + (r.error || "corrupt_config"), cur);
 if (r.incompatible) {
  /* IF-v2 §H 降级：目标锁 schema 比现用设置旧、migrateSettings 报 incompatible——先快照后投影。没有安全投影路径
   * （投影后仍不过校验）→ 明确 incompatible：保持当前可用版本、不清空设置、原值不覆盖；快照写不出／写不下 →
   * io_error／invalid_config 收尾，同样不覆盖（不能在丢备份保障的情况下降级）。 */
  const proj = typeof TC.projectSettings === "function" ? TC.projectSettings(schema, cur) : { ok: false };
  if (!proj.ok) return rejected("settings incompatible with target schema (no safe projection)", cur, proj.keys);
  try { writeSnapshot(op.themeId, op.lock.digest, cur, proj.value); } catch (e) { return { ok: false, code: (e && e.code) === "invalid_config" ? "invalid_config" : "io_error", reason: "settings snapshot failed (" + ((e && e.code) || e) + ")", keys: unknownOf(cur) }; }
  return { ok: true, value: proj.value, schema, snap: "downgrade" };
 }
 /* 重升（或任何试用）先看快照：降级投影原样在用（现值＝快照投影）且快照完整值过目标 schema 校验才恢复，
  * 否则保留现值并在 diagnostics 记一笔（快照对更高版本仍有效时不删）。touch 顺手按自愈规则回收孤儿。 */
 var value = r.value, restore = null;
 if (typeof TC.projectSettings === "function") {
  const tc = touchSnapshots(op.themeId, cur);
  if (tc.live && vset && TC.validateSettings(schema, tc.live.settings)) restore = tc.live.lockDigest, value = tc.live.settings;
  else if (tc.live) noteSnapRestore(op.themeId, "kept", "invalid");   // 快照值过不了这个 schema：保留现值（哨兵迁移值），快照留给更高的版本
  else if (tc.superseded) noteSnapRestore(op.themeId, "kept", "edited");   // 状态已前进（用户改过设置）：快照被清，保留现值
 }
 return vset && !vset(schema, value) ? rejected("settings fail target schema after migrate", value) : { ok: true, value, restore, schema };
 }
 /* 结构描述包解析顺序：活动锁优先（读路径的迁移以「当前挂载的包」为准），其余按清单序号新→旧——
  * 原先 readdir 任意序＋seen 首见即取，活动锁排在末尾的 take 实际上是死代码；多个锁并存（更新试用、回滚锚点）
  * 时解析结果不确定，这里收敛为确定序。 */
 /* 结果缓存（R08）：结构描述集只随「配置文档的锁／revision」与「锁目录里的文件名」变化；键不变就不再扫锁目录、读对象、解析
  * 结构描述（getDoc 每次都要它，是读路径上最重的一步）。扫描重建／归位过锁时键作废。 */
 var schKey = null, schCache = null;
 /* schemas() 刚扫过的结果留给同一拍里紧随其后的 scanLocks（列表、回收、卸载都是「读文档→扫锁」）；微任务一出本段同步代码就作废 */
 const keepScan = (sc) => { schScan = sc; Promise.resolve().then(() => { if (schScan === sc) schScan = null; }); return sc; };
 function schemas() {
 /* 缓存键带上 dev-local 源码 schema 的签名与取到与否：源码改了（或这一拍才取到）结果就变 */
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
   out[lock.themeId] = devSchemaFor(lock.themeId, got) || obj;   // dev-local 连 schema 一起取源：采用条件见 devSchemaFor，迁不动留锁里的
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
 /* 一次扫描、一次读文档（此前同一次列表请求要扫 7 遍锁目录、读 3 遍配置）；版本号按「选锁」口径报——活动锁，否则该主题未判失败的
  * 最高序号锁（R01：失败候选的版本不得顶替在用版本）；failed＝最新候选的失败记录（面板据此说明「更新失败，继续使用 x」）；
  * rollback＝previous 指向的锁在盘且自洽（无有效 previous 时不给可执行的回滚）。 */
 const got = getDoc(), doc = got.ok ? got.doc : null, scan = scanLocks(), files = scan.ok, byTheme = groupBy(files);   // 读文档（结构描述缓存未命中时扫一遍锁）→ 扫锁：同一拍只扫一遍
 if (scan.error) return fail("io_error", { diagnostics: { scanError: scan.error } });   // 锁目录枚举不了：说不清哪些主题已装、用的是哪版——如实报错，不把已装的都报成「未安装」（面板沿用上一份列表）
 let hist = [];
 try { hist = cats(); } catch (e) {}   // 清单目录读不了：当作没有目录（不报可更新），坏清单集合为空
 const top = hist.length ? hist[hist.length - 1] : null, st = top ? top.st : null, topKeys = top ? keyMap(top.cat.packages) : null, badSeq = new Set(hist.bad || []);   // 过期清单不产生「有更新」（见 catExpired）；hostApi／格式不支持的主题也不标「可更新」
 const none = { reclaimable: 0, shared: false }, themes = [Object.assign({ id: "builtin.native", state: "builtin", installedVersion: null, bytes: { raw: 0, compressed: 0 } }, none)];
 const listed = new Set(["builtin.native"]);
 /* 引用基线：窗口已载入的锁、进行中操作的目标包、坏锁正文里出现过的摘要（引用关系无法确认，一律不算可释放） */
 const base = new Set(), digests = (set, l) => { if (l && Array.isArray(l.packages)) for (const p of l.packages) set.add(p.rawSha256); };
 eachLoaded((l) => digests(base, l)); ops.forEach((o) => { if (!o.finished) digests(base, o.lock); });
 for (const b of scan.bad) for (const d of b.keep) base.add(d);
 /* 删除该主题实际可释放的原始字节，以及是否与其他主题／活动锁／上一个锁共用依赖（面板区分展示，共用依赖保留）。 */
 const freed = (themeId, own) => {
 const reach = new Set(base), seen = new Set(); let bytes = 0, shared = false;
 for (const l of allDocLocks(doc)) digests(reach, l);
 for (const l of allDocPrevLocks(doc)) if (l && l.themeId !== themeId) digests(reach, l);
 for (const [id, arr] of byTheme) if (id !== themeId) for (const l of arr) digests(reach, l);
 for (const l of own) for (const p of l.packages) { if (reach.has(p.rawSha256)) shared = true; else if (!seen.has(p.rawSha256)) { seen.add(p.rawSha256); bytes += p.rawBytes; } }
 return { reclaimable: bytes, shared };
 };
 const rollOkFor = (id) => { const pv = prevLockOf(doc, id); return !!(pv && readLock(pv.digest + ".json") && hist.some((c) => c.sequence === pv.catalogSequence)); };
 /* 卡片口径（与选锁同一份分类事实，I13）：run＝在用的或普通应用会用的版本（installedVersion）；cand＝盘上序号最高的候选。候选不是 run 时
  * 才报候选的状态——failed（更新失败，继续用 run）／held（已回滚，可手动重试）／prefetched（已下载、未试运行，可应用）；run 自己就判失败
  * （盘上只剩失败版本）时报 run 的失败。damaged＝归属可确认的坏锁数（面板给「校验并修复」）。 */
 const view = (id, active, own, bytes) => {
 const c = classify(id, doc, own), run = c.active || c.selected, cand = c.newest, h = healthRead();
 let latest;
 if (top && !catExpired(top.cat)) { const th = top.cat.themes.find((x) => plain(x) && x.id === id); if (th && hasUpdate(th, top.cat, topKeys, run) && (!st || st.inst.has(id))) latest = { version: th.version, sequence: top.sequence }; }   // 同版本换了依赖闭包＝有更新
 const failOf = (l) => { const d = ident(l), f = h.failed[d]; return failedNow(d) ? { error: f.error, count: f.count || 1, version: l.version } : null; };
 const f = run && failedNow(ident(run)) ? failOf(run) : cand && (!run || cand.digest !== run.digest) ? failOf(cand) : null;
 const d0 = cand ? ident(cand) : null, extra = {};
 if (!f && cand && (!run || cand.digest !== run.digest)) { if (heldNow(d0)) extra.held = { version: cand.version }; else if (ranAt(d0, doc) === null) extra.prefetched = { version: cand.version }; }
 const damaged = scan.bad.filter((b) => b.themeId === id).length + new Set([run, cand].filter((l) => l && badSeq.has(l.catalogSequence)).map((l) => l.digest)).size;   // 坏锁＋钉着坏清单的在用版本／最新候选（按摘要去重；等着回收的旧锁不算）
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
 for (const b of scan.bad) if (b.themeId) extraIds.add(b.themeId);   // 静态目录之外、盘上有它的东西的主题（含只剩坏锁的）
 for (const themeId of extraIds) {
 if (listed.has(themeId)) continue;
 listed.add(themeId);
 themes.push(view(themeId, !!lockOf(doc, themeId), byTheme.get(themeId) || []));
 }
 const operations = [];
 for (const op of ops.values()) operations.push({ operationId: op.id, themeId: op.themeId, intent: op.intent, stage: op.stage, seq: op.seq, received: op.rcv, total: op.tot, cancellable: op.canc && !op.finished && op.wcId === (wc && wc.id), own: op.wcId === (wc && wc.id), error: op.error });   // own＝本窗口发起：面板只采纳本窗的失败记录
 /* IF-v2 §J/G：已装主题的设置 schema 随列表下发（渲染端据此校验导入／组合里的 settings；纯数据、每份 ≤64KiB）。 */
 const schemaAll = schemas(), settingsSchemas = {};
 for (const t of themes) {
 if (!t || t.id === "builtin.native" || schemaAll[t.id] === undefined) continue;
 let text = null;
 try { text = JSON.stringify(schemaAll[t.id]); } catch (e) { continue; }
 if (text && text.length <= 65536) settingsSchemas[t.id] = schemaAll[t.id];
 }
 /* IF-v2 §H：快照数量（只读计数，list 不做回收）与最近一次恢复结果（health.json 随行，重启不丢）。 */
 let snapCount = 0;
 for (const tid of ls("settings-snapshots")) {
 if (!tidOk(tid)) continue;
 let names = [];
 try { names = fs.readdirSync(snapDir(tid)); } catch (e) { continue; }
 for (const n of names) { const r = /^[0-9a-f]{64}\.json$/.test(n) ? readSnapshot(tid, n) : null; if (r && r.snap) snapCount++; }
 }
 return { ok: true, themes, operations, catalog: top ? { sequence: top.sequence, digest: top.digest, expiresAt: top.cat.expiresAt || null } : null,
 channel: trustOk() ? String(themeTrust.trust.channel || "") : null, settingsSchemas, diagnostics: { loadedWindows: loaded.size, loadedInstances: loadedSize(), flights: flights.size, healthError: healthUnreadable ? "unreadable" : null, corruptLocks: scan.bad.length, unreadableLocks: scan.bad.filter((b) => b.unreadable).length, lockRepairs, scanError: scan.error || null,
 corrupt: scan.bad.slice(0, 8).map((b) => ({ name: b.name.slice(0, 12), themeId: b.themeId || null, kind: b.unreadable ? "unreadable" : "corrupt", reason: b.reason || null, full: !!b.full })),   // 诊断明细（至多 8 条）：文件名前 12 位、可信归属、类别
 incompatible: incompatView(doc), settingsSnapshots: { count: snapCount, lastRestore: (healthRead() || {}).snap || null } } };   // 试用设置失闭明细（Theme Engine 2.1）：{ themeId, lockDigest, keys: 无法在目标 schema 表示的键名 }
 }
 async function check(req) {
 if (!tidOk(req.themeId)) return fail("invalid_request");
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return fail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return fail(accepted.error);
 if (accepted.replayed) return fail("replayed_catalog");
 if (accepted.expired) return fail("expired_catalog");
 const doc = getDoc(), scan = scanLocks(), existing = doc.ok ? classify(req.themeId, doc.doc, scan.ok).selected : null;   // 「已装版本」与应用同口径
 if (scan.error) return fail("io_error");   // 锁目录枚举不了：说不清已装的是哪版，不把已装的当没装、照报「可更新」（§17.10）
 const theme = accepted.cat.themes.find((x) => plain(x) && x.id === req.themeId);
 if (!theme || !accepted.inst.has(req.themeId)) return existing ? { ok: true, current: existing.version } : fail(accepted.te.get(req.themeId) || "not_installed");
 /* 与 list() 同口径：已装版本不比目录旧时没有可更新的版本，latest 为 null——此前连比已装更低的版本也照样报，面板据此标「可更新」，
  * 点「更新并应用」却在 resolve() 里按「已是最新」原地保持（2026-12-19 隔离实例）。未安装时照常报目录版本。 */
 return { ok: true, current: existing ? existing.version : null, latest: existing && !hasUpdate(theme, accepted.cat, null, existing) ? null : { version: theme.version, sequence: accepted.sequence } };   // 版本号相同但依赖闭包变了也算有更新（与列表、同步、更新同口径）
 }
 function prepare(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || ["apply", "update", "redownload"].indexOf(req.intent) < 0 || !isInt(req.expectedRevision) || req.expectedRevision < 0 || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en") || (req.auto !== undefined && typeof req.auto !== "boolean") || (req.auto === true && req.intent !== "update")) return invalid();   // auto＝渲染端自动同步链发起，只许 update 意图
 if (removing.has(req.themeId)) return fail("busy");
 pruneOps();
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, req); op.auto = req.auto === true;
 ops.set(op.id, op);
 const p = run(op);
 if (typeof scope.track === "function") scope.track(p); else void p;
 return { ok: true, operationId: op.id };
 }
 /* 自动同步（插件发版后把已装主题包更到最新，§8.1 增补）：每域代一次，先枚举已装主题（锁去重取最新）再拉清单——
  * 没装过主题的用户零网络。只报「目录版本比已装新」的已装主题；目录已下架或 hostApi 不符的主题不带 latest，
  * 渲染端不会动它（下架主题照常离线可用）。清单回放／过期不置位，下次浮层起来重试。执行驱动在渲染端：
  * 活动主题的更新要窗口试运行＋提交，非激活主题走 theme-prefetch 只到落锁（见 prefetch）。 */
 async function syncAll(req) {
 const periodic = !!(req && req.periodic === true);
 if (synced && (!periodic || now() - syncedAt < SYNC_PERIOD_MS)) return { ok: true, skipped: true };
 const installed = new Map();
 const pre = getDoc();   // 活动锁的文件此刻读不出或不在：主题仍算已装（扫描只看盘上读得出来的文件）；先读文档再扫锁：同一拍只扫一遍
 const scan = scanLocks(), byTheme = groupBy(scan.ok);
 if (pre.ok) for (const l of allDocLocks(pre.doc)) if (!byTheme.has(l.themeId)) byTheme.set(l.themeId, []);
 for (const [t, own] of byTheme) installed.set(t, own);
 if (!installed.size) return { ok: true, themes: [] };   // 没装过主题：不占门（同代里后来装了主题，下次调用照常受理）、零网络
 /* 上次自动同步失败后的有界退避：每一次自动调用都受它约束（Theme Engine 3.1 R2——此前只拦本代第一次：失败后门闩回滚，多窗口初始化／
  * 浮层重载立刻再打网络）；手动检查／更新的任何一次成功拉取都清掉退避，网络恢复后用户点一次检查即可续上。 */
 if (syncCooling()) return { ok: true, skipped: true, backoff: true };
 if (healthUnreadable) return { ok: true, skipped: true, healthUnreadable: true };   // 健康记录读不出：说不清哪个候选被回滚过、在退避——这一轮不驱动更新（不占门）
 synced = true; syncedAt = now();   // 先占门再打网络：并发第二窗口一律 skipped（下方失败路径回滚，允许同代重试）
 const bail = (error) => { synced = false; if (error !== "channel_unconfigured") syncFailed(); return fail(error); };   // 通道未配置不走网络，不计退避
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return bail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return bail(accepted.error);
 if (accepted.replayed) return bail("replayed_catalog");
 if (accepted.expired) return bail("expired_catalog");
 const doc = getDoc();   // 清单校验过后现取：拉清单的数秒窗口内主题被切换时，active 以当前文档为准
 const themes = [];
 for (const [themeId, own] of installed) {
 const c = classify(themeId, doc.ok ? doc.doc : null, own), cur = c.selected, active = !!c.active;   // 「已装版本」与应用同口径
 const th = accepted.cat.themes.find((x) => plain(x) && x.id === themeId);
 let latest = null;
 if (th && accepted.inst.has(themeId) && hasUpdate(th, accepted.cat, accepted.byKey, cur)) {
 /* 用户刚回滚过的版本不自动更回去；试用判失败的候选按次数退避（10 分钟→1 小时→24 小时）再试——手动检查／重试／更新不受此限 */
 try { const d = themeIdent(accepted.cat, th); if (!heldNow(d) && !cooling(d)) latest = { version: th.version, sequence: accepted.sequence }; } catch (e) {}
 }
 themes.push({ themeId, current: cur.version, active, latest });
 }
 return { ok: true, themes };
 }
 /* 后台预取（自动同步的执行臂，非激活主题用，§8.2 增补）：resolve→download→verify→install 落新锁与对象字节即止，
  * 不试运行不提交——提交的语义就是「应用」（commitDoc 换活动锁），非激活主题绝不静默切换；下次应用（prepare apply）
  * 按「该主题最高序号锁」选锁，自然用上预取的新版，试运行照常兜底。busy 口径与 prepare 相同（同窗口单在途操作）。 */
 function prefetch(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision) || req.expectedRevision < 0 || (req.auto !== undefined && typeof req.auto !== "boolean")) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, { themeId: req.themeId, intent: "update", expectedRevision: req.expectedRevision, lang: "zh", tokens: { scene: {}, color: {} } });
 op.pf = true; op.auto = req.auto === true;   // 自动同步链发起的预取：以网络类错误收场同样记退避（对抗审查 R3-R4）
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
 /* 活动锁直接用（载入核对照做），不必扫锁目录——主题在用时这是最高频的路径；不是活动主题才按盘上的锁分类。
  * 锁目录枚举不了时不是「没装」：如实回文件系统错误（§17.10） */
 const scan = active ? null : scanLocks(), c = active ? { active, selected: active } : classify(req.themeId, got.ok ? got.doc : null, scan.ok), lock = c.selected;
 if (scan && scan.error) return fail("io_error");
 if (!lock) return fail("not_installed");
 if (!c.active && healthUnreadable) return fail("io_error");   // 健康记录读不出：说不清这把判没判过失败——如实回文件系统错误，不替用户重试
 if (!c.active && failedNow(ident(lock))) return fail("init_failed");   // 不是活动锁、又判失败：自动载入不替用户重试（出手应用才试运行）
 const v = chain(lock, undefined, !!(got.ok && activeDigestSet(got.doc).has(lock.digest)));
 if (!v.ok) return fail(v.error);
 const instance = rid(16), nonce = rid(16); // 同上：32 位小写十六进制
 const res = await deliver(wc, lock, v, req.lang, req.tokens, instance, nonce, "zusage-theme-" + lock.digest.slice(0, 12));
 if (!res || !res.ok) return fail(execFail(res));
 /* 等待执行期间主题可能被卸载或换了锁：锁已不在盘上就不记这笔账（幻影账会让别的主题误报共用依赖） */
 if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return fail("unsupported_host");   // 等待执行期间窗口已销毁：不记幻影账
 if (fileState(lP(lock.digest)) === "missing") return Object.assign(fail("not_installed"), { instance, nonce });   // 等待期间主题被别的窗口卸载（文件确实没了）：包已激活，把实例 id 交给窗口由会话销毁；只是读不了就不判卸载
 setLoaded(wc.id, lock);
 return { ok: true, instance, nonce, lockDigest: lock.digest, version: lock.version };
 }
 /* 卸载事务（R04）。顺序：复核 revision 与引用（活动主题、本主题在途操作、另一窗口正在删）→ 配置事务：previous 指向该主题
  * 就在文件锁内清空（store.prunePrevious；旧 store 没有这一步时 previous 原样保留、回滚照旧失败关闭）→ 逐个删锁 → GC 回收
  * 无引用对象（按实际删掉的对象核算释放字节）→ 广播。任何一步之后进程异常退出，盘上都是自洽状态：配置先落盘，删到一半的主题
  * 仍是「已安装未启用」，再点一次删除即完成。removing 守卫：删除进行中，别的窗口对该主题的 prepare／prefetch／load 一律 busy，
  * 资源不会刚删又被装回来（Theme Engine 3.1 R2：守卫覆盖全程；事务之后复查状态；只剩坏锁的主题也能卸载）。 */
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
 if (scan.error) return fail("io_error");   // 锁目录枚举不了：不知道要删哪些，一个都不删
 const victim = locksWith(themeId, scan.ok), trash = scan.bad.filter((b) => b.themeId === themeId);   // trash＝归属经可信来源确认、却重建不了的坏锁
 if (!victim.length && !trash.length && !prevLockOf(doc.doc, themeId)) return fail("not_installed");
 removing.add(themeId);   // 从这里到结束全程守卫：别的窗口对该主题的 prepare／prefetch／load 一律 busy，资源不会刚删又被装回来
 try {
 /* 事务后的复查（Theme Engine 3.1 R2）：await 期间配置可能被别的写者改了——它已是活动主题、本主题有了新的在途操作、修订号不是
  * 事务回来的那一个，都不删（此前只看第一次校验，等完事务拿着旧的 victim 列表照删）。 */
 let want = doc.doc.revision;
 const recheck = (cur) => {
 if (draining) return fail("unavailable");   // 等事务期间域进了排水（换代中途）：旧代不再动盘——新代可能已在应用同一主题；配置事务已落盘无妨，用户重试即可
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
 /* 等事务期间盘上的锁可能变了（别的窗口拉回清单把坏锁重建好、或新落了一把）：按现在的盘面重算要删的锁——不然重建好的那把躲过卸载，主题仍是「已安装」 */
 const now2 = scanLocks();
 if (now2.error) return fail("io_error");
 for (const l of locksWith(themeId, now2.ok)) if (!victim.some((v) => v.digest === l.digest)) victim.push(l);
 for (const b of now2.bad.filter((x) => x.themeId === themeId)) if (!trash.some((x) => x.name === b.name)) trash.push(b);
 const own = new Set();
 for (const l of victim) for (const p of l.packages) own.add(p.rawSha256);
 for (const b of trash) for (const d of b.keep) own.add(d);
 for (const l of victim) { try { fs.unlinkSync(lP(l.digest)); } catch (e) { if (!e || e.code !== "ENOENT") return fail(delErr(e)); } }   // 等事务期间别的窗口的 GC 可能已删掉其中几把：当作已删，照常回收与广播
 for (const b of trash) { try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { if (!e || e.code !== "ENOENT") return fail(delErr(e)); } }
 const cur = getDoc();
 const doomed = gc(cur.ok ? cur.doc : null, themeId);
 /* 卸载＝忘掉这个主题：它的回滚记录与「跑过」记录当场清掉，不等回收——盘上有坏锁时回收不清记录，记录会留到下次装回同一版本时再冒出来
  * （用户回滚过的版本卸载重装后仍被当成「刚回滚过」；Theme Engine 3.1 R2，状态机实测）。失败记录照旧由回收按「是否仍在发布」处理 */
 healthApply((h) => { let changed = false; for (const table of ["held", "good"]) for (const d of Object.keys(h[table])) if (d.indexOf(themeId + "@") === 0) { delete h[table][d]; changed = true; } return changed ? undefined : false; });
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
 /* IF-v1 §3.2 按实例诊断：请求 { instances: [{ instance, themeId }, ...] }（≤8 项）在隔离世界一次执行——
  * 逐 id 读 window.__raxThemeDiags[instance]（新登记位），缺失回退 [themeId]（同主题 live/trial 互覆的旧键），
  * 再回退单入口 window.__raxThemeDiag()（多包并存时只属于「最后激活者」，读方据此降权），每行标 source。
  * 三级取值同规则（§3.1 登记值优先是函数：读取现算保证 frames／t 前进）：函数则调用取返回值，纯数据对象直接用，
  * 其它类型由主进程按 invalid 处理。逐实例 try/catch：一行挂了不拖垮其它行。行数据只在主进程做白名单过滤
  * （世界回传只是 JSON 串）；旧形状 {} 行为完全不变。 */
 const HEX32 = /^[0-9a-f]{32}$/;
 function diagInstancesReq(req) {
 if (!Array.isArray(req.instances) || req.instances.length > 8) return null;
 const out = [];
 for (const it of req.instances) {
 if (!plain(it) || !xk(it, ["instance", "themeId"]) || !HEX32.test(it.instance) || !tidOk(it.themeId)) return null;
 out.push({ instance: it.instance, themeId: it.themeId });
 }
 const known = new Set(Object.keys(schemas()));   // 已装锁（能解析出 schema 的）＋静态目录；否则 invalid_request
 try { for (const t of (typeof TC.catalog === "function" ? TC.catalog() : [])) if (t && str(t.id)) known.add(t.id); } catch (e) {}
 for (const it of out) if (!known.has(it.themeId)) return null;
 return out;
 }
 /* 逐行 stringify（W2-A01-02 F5）：取值与序列化各有自己的 try/catch——登记函数抛错／行含循环引用只废该行
  * （记 {error:"error"}），不再因末尾整包 stringify 抛错把整批打成 diag_failed；scene 段同样只丢自己。
  * 世界回执按 64KiB 预算（留 t／scene／truncated 余量取 60000）自检：装不下的行从尾部起置 {"error":"unavailable"}
  * 并标 truncated:true，主进程据此在回执上带 truncated——单行超限不再让整批失败。行内白名单化仍由主进程 diagRowPick 做。 */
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
 /* 行级白名单：只放有限数值／布尔／null／≤64 短串／纯数据对象（每层 ≤32 键、嵌套 ≤2 层）；
  * 数组、函数（跨世界 JSON 已失真，这里防数组与深层嵌套）、超长串、原型可疑键整键丢弃。 */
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
 /* SnowTale 场景级统计仍在 __raxSceneStats()（返回值附 instance，A03）：每次执行解析一次，按 instance 归属——
  * 匹配上的行才挂 row.scene（沿用既有 DIAG_KEYS.scene 白名单：有限数值／布尔／null／≤80 短串），
  * 匹配不上任何请求实例（含旧包没有 instance 字段）就不挂到任何行上：无法归属＝不串。 */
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
 let truncated = raw.truncated === true;   // 世界侧按 64KiB 预算丢过行（F5）：标记透传到回执
 for (;;) {   // 16KiB 封顶：行自身有界（≤32 键×64 字符），超出截掉尾部行——总回执字节硬上限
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
 /* 按主题取消（不带 operationId）：面板刚发出 theme-prepare、还拿不到 operationId 时用——同一窗口每主题同时只有一个在途操作，
  * 取消请求排在那条 prepare 之后，受理与取消在同一拍里先后处理。只认本窗口的：不同窗口可以对同一主题并行（§8.1），
  * 不按窗口过滤的话会摸到别的窗口晚受理的那个、再被下面的归属守卫拒掉。带了 operationId 却对不上的，仍按未知操作拒绝。 */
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
 /* W4-A01-02（IF-v2 §H）：回滚与目标锁的设置对齐与降级试用同一条链——目标（previous）锁 schema 比现用设置旧
  * （migrateSettings 报 incompatible）→ 先存快照再投影，投影随锁换位同一 CAS 事务落盘（新值在快照里，不丢）；
  * 无安全投影路径 → 明确 invalid_config 收尾、当前版本不动、不清空设置；滚回更高版本（重升）→ 快照完整值
  * 过目标 schema 校验才随事务恢复，成功后删快照。哨兵补齐（缺键）同样随事务落盘，避免旧包重挂 fault。 */
 let rbSettings, rbSchema = null, rbRestore = null;
 const rbCur = plain(doc.doc.settings) && plain(doc.doc.settings[tid]) ? doc.doc.settings[tid] : null;
 if (rbCur && typeof TC.projectSettings === "function" && (rbSchema = schemaOfLock(prev))) {
 const r = TC.migrateSettings(rbSchema, rbCur);
 if (!r.ok) {
  const badKeys = Object.keys(rbCur).filter((k) => !Object.prototype.hasOwnProperty.call(rbSchema.fields, k)).slice(0, 32);
  noteTrialIncompat(tid, prev.digest, badKeys);
  return fail("invalid_config", { detail: { keys: badKeys } });   // 存量设置损坏：不在锁换位时静默带上旧包
 }
 if (r.incompatible) {
  const proj = TC.projectSettings(rbSchema, rbCur);
  if (!proj.ok) {
   noteTrialIncompat(tid, prev.digest, proj.keys || []);
   return fail("invalid_config", { detail: { keys: (proj.keys || []).slice(0, 32) } });   // 无安全投影：当前版本不动
  }
  try { writeSnapshot(tid, prev.digest, rbCur, proj.value); } catch (e) { return fail((e && e.code) === "invalid_config" ? "invalid_config" : "io_error"); }
  rbSettings = proj.value;
 } else {
  rbSettings = r.value;
  const tc = touchSnapshots(tid, rbCur);   // 顺手自愈＋找恢复源（滚回更高版本＝重升）
  if (tc.live && typeof TC.validateSettings === "function" && TC.validateSettings(rbSchema, tc.live.settings)) rbSettings = tc.live.settings, rbRestore = tc.live.lockDigest;
  else if (tc.live) noteSnapRestore(tid, "kept", "invalid");
  else if (tc.superseded) noteSnapRestore(tid, "kept", "edited");
 }
 if (rbSettings && stable(rbSettings) === stable(rbCur)) rbSettings = undefined;   // 与现值相同：不传，保持旧请求形状（热换窗口的旧 store 也照常受理）
 }
 const rbReq = req.themeId !== undefined || rbSettings !== undefined ? Object.assign({ protocol: 1, expectedRevision: req.expectedRevision, themeId: tid }, rbSettings !== undefined ? { settings: rbSettings } : {}) : { protocol: 1, expectedRevision: req.expectedRevision };
 const res = await themeStore.rollback(rbReq, { schemas: rbSchema ? Object.assign({}, schemas(), { [tid]: rbSchema }) : schemas() });
 if (res && res.ok && res.doc) {
  const np = prevLockOf(res.doc, tid); if (np) markHeld(ident(np));
  const nl = lockOf(res.doc, tid); if (nl) markGood(ident(nl));
  if (rbRestore) {   // 恢复值已随事务落盘：删快照（删除失败＝孤儿，touchSnapshots 自愈）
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
 if (req.instances === undefined) return diag(wc);   // 旧调用方：单入口快照，行为完全不变
 const list = diagInstancesReq(req);
 return list ? diagInstances(list, wc) : invalid();
 },
 };
 async function handleRequest(req, wc) {
 let result;
 try {
 healthSync(false);   // 请求入口看一眼签名：盘上变了就先对齐（采纳别的代写的、或把改坏的修回来）；一次请求里用同一份缓存
 { let warm = null; if (wc && !draining) { try { warm = warmDevSchemas(wc); } catch (e) {} }   // dev-local 源码 schema 先取到（排水期不排操作定时器：这一代不再取）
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
 for (const op of ops.values()) if (!op.finished && op.wcId === wcId) { if (cancel(op)) synced = false; }   // 窗口没了不是用户取消：自动同步的门闩放开，浮层重载后可续跑
 for (const [token, entry] of Array.from(tTok)) if (entry.wcId === wcId) tTok.delete(token);
 if (!draining) try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}   // 排水期（域热换中途）不回收：旧代不能去删新代在途操作的对象；换代后的启动维护会做
 }
 function sweep() {
 try {
 const cutoff = now() - STAGE_AGE;
 for (const sub of ["locks", "catalog", "objects", "."]) {   // 原子写被 SIGKILL 打断留下的 .tmp-*（wAtom 的异常分支来不及删），此前无人回收；assets 根下的（health.json.tmp-*）也在内
 for (const name of ls(sub)) if (/\.tmp-[0-9a-f]{12}$/.test(name)) { const abs = path.join(assetsRoot, sub, name); try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {} }
 }
 /* 快照目录的 .tmp-*（写快照被 SIGKILL 打断的残留）在主题子目录下，单独扫一层：读路径与自愈都不把它当快照，
  * 但基线无人回收（每份残留至多 32KiB 永久占盘） */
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
 try { void healPrevious(); } catch (e) {}   // 启动维护：清悬空的 previous、补回收上次中断留下的孤儿对象、清过期的健康记录
 /* 配置文档里的锁都过了首帧＋提交才写得进去：没有「跑过」记录的（3.1 R2 之前装的、或记录丢失后的）补记，GC 才知道要保它（已有记录的不动：每次域启动都写一遍）。
  * 回滚锚点先补记、当前锁后补记：「跑过」的先后按序号排，当前在用的版本才是最近跑过的那个——反过来的话记录丢失后的那一代会把刚回滚掉的那版
  * 当成最近跑过的版本去保，刚才还在用的版本回收时被当成更早的版本清掉（收口审查二轮实测） */
 try { const got = getDoc(), hv = got.ok ? healthRead() : null; if (hv) for (const l of allDocPrevLocks(got.doc).concat(allDocLocks(got.doc))) { const d = ident(l); if (d && !hv.good[d]) markRan(d); } gc(got.ok ? got.doc : null); } catch (e) {}
 /* IF-v2 §H：启动自愈——中断于快照写／投影／提交任一步留下的孤儿按规则回收（恢复中的快照保留）。
  * 配置文档读不出时现用设置说不清：整目录不动（失败关闭）——此前折成 cur=null 会把每份完好的快照都当「状态已前进」删掉。 */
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