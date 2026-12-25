"use strict";
/* 主题按需交付域的测试夹具（specs/theme-on-demand.md §12）。
 * 提供六类替身：
 * - createMemFs：内存文件系统（域的全部 fs 面），带一次性失败注入（ENOSPC/EACCES/EPERM/EBUSY）、
 *   边界中断钩子（rename/writeFileSync 后打断）、符号链接标记与虚拟 mtime；
 * - createTimers：虚拟时钟（驱动退避、试用超时、staging 清扫；域内 opTimeout/setTimeout 都走它）；
 * - createTransport：假下载通道（可编程：超时、截断、错误摘要、404、5xx、重定向、逐块滴流、reset）；
 * - createFakeStore：v2 配置文档存储（冻结接口 specs §6.3：get/apply/commit/rollback/reset/stats），
 *   不依赖 src/theme-store.cjs 的真实实现；
 * - createCatalogFixture：合成包工厂＋清单原始字节（无签名层，分发的就是清单字节本身）；
 * - loadThemeDomain / makeWindow：vm 装载 domain-theme.cjs 并接上全部替身。 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const HOST_URL = "file:///fixture/resources/index.html";
const ASSETS_ROOT = path.join(path.sep, "fixture", "home", "raxbox-theme", "assets");
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
/* 夹具主题的版本跟真实依赖表走（scripts/theme_pkg.py 的 PACKAGES：fixture.rain 的版本与它依赖的 fx 版本），不再在夹具里
 * 硬编码「fx 1.1.0 ↔ rain 1.0.1」——fx 再升版本时这里不会悄悄落后。表外的 fx 版本里，主线已发布的 1.0.1 基线配
 * rain 1.0.0；其余一律报错（同版本不同内容会被 version_conflict 整份拒绝，宁可在这里点名）。 */
const RAIN_TABLE = (() => {
  const text = fs.readFileSync(path.join(__dirname, "..", "..", "scripts", "theme_pkg.py"), "utf8");
  const row = /\{"id": "fixture\.rain", "version": "([^"]+)",[\s\S]*?"deps": \[([^\]]*)\]/.exec(text);
  if (!row) throw new Error("scripts/theme_pkg.py PACKAGES lost its fixture.rain row");
  const fx = /"fx@([^"]+)"/.exec(row[2]);
  if (!fx) throw new Error("scripts/theme_pkg.py PACKAGES: fixture.rain no longer depends on fx");
  return Object.freeze({ version: row[1], fx: fx[1] });
})();
function rainVersionFor(fxVersion) {
  if (fxVersion === RAIN_TABLE.fx) return RAIN_TABLE.version;
  if (fxVersion === "1.0.1") return "1.0.0";
  throw new Error("fixture.rain has no table row for fx@" + fxVersion + " — update scripts/theme_pkg.py PACKAGES (and this fixture)");
}

/* ---------- 虚拟时钟：setTimeout 走「空闲账」，opTimeout 走「操作账」（排水期照常触发同语义） ---------- */
function createTimers() {
  const pending = new Map();
  let seq = 0;
  const timers = {
    now: 1,
    setTimeout(fn, ms) { const id = ++seq; pending.set(id, { id, fn, at: timers.now + Math.max(0, ms), kind: "idle" }); return id; },
    opTimeout(fn, ms) { const id = ++seq; pending.set(id, { id, fn, at: timers.now + Math.max(0, ms), kind: "op" }); return id; },
    clearTimeout(id) { pending.delete(id); },
    pending(kind) { return [...pending.values()].filter((t) => !kind || t.kind === kind); },
    async advance(ms) {
      const deadline = timers.now + ms;
      for (;;) {
        let best = null;
        for (const t of pending.values()) if (t.at <= deadline && (best === null || t.at < best.at)) best = t;
        if (!best) break;
        pending.delete(best.id);
        timers.now = Math.max(timers.now, best.at);
        best.fn();
        await flush(2);
      }
      timers.now = deadline;
      await flush(2);
    },
  };
  return timers;
}

/* ---------- 内存 fs：域只用到这些方法；失败注入一次性消费，钩子在写入前触发 ---------- */
/* 键统一成 POSIX 形式（分隔符一律 "/"），与宿主无关：域经 path.join 在 Windows 上给出反斜杠路径，真实 fs 两种
 * 分隔符都认；这里过去按字符串原样取键，测试里用 "/" 拼的路径在 Windows 上找不到域写的文件（16 条只在 Windows 上红），
 * parents() 还会因为根目录 "/" 永远不等于 path.sep 而死循环。 */
const canon = (p) => { const s = String(p); return path.sep === "/" ? s : s.split(path.sep).join("/"); };
const parentOf = (key) => key.slice(0, Math.max(0, key.lastIndexOf("/"))) || "/";
function createMemFs(timers) {
  const files = new Map();   // p -> { data: Buffer, mode, mtime, symlink }
  const dirs = new Set(["/"]);
  const calls = [];
  const failQueue = [];
  const hooks = {};
  const state = { freeBytes: 1 << 30 };
  const now = () => (timers ? timers.now : 0);
  const enoent = (p) => Object.assign(new Error("ENOENT: " + p), { code: "ENOENT" });
  function failFor(op, p) {
    for (let i = 0; i < failQueue.length; i++) {
      const f = failQueue[i];
      if (f.op === op && (!f.pathRe || f.pathRe.test(p))) {
        failQueue.splice(i, 1);
        throw Object.assign(new Error(f.code + ": " + p), { code: f.code });
      }
    }
  }
  function parents(key) {
    const made = [];
    for (let cur = parentOf(key); cur !== "/" && !dirs.has(cur); cur = parentOf(cur)) made.push(cur);
    for (const d of made.reverse()) dirs.add(d);
  }
  const entry = (p) => files.get(canon(p));
  const mem = {
    ROOT_DIRS: dirs, files, calls, failQueue, hooks, state,
    failNext(op, opts = {}) { failQueue.push({ op, pathRe: opts.pathRe || null, code: opts.code || "ENOSPC" }); },
    markSymlink(p) { const e = entry(p); if (e) e.symlink = true; },
    setMtime(p, ms) { const e = entry(p); if (e) e.mtime = ms; },
    snapshot() { return [...files.keys()].filter((p) => !p.endsWith(".part")).sort(); },
    bytesOnDisk() { let n = 0; for (const e of files.values()) n += e.data.length; return n; },
    existsSync(p) { const key = canon(p); calls.push({ op: "exists", p: key }); return files.has(key) || dirs.has(key); },
    /* 与真实 fs.mkdirSync 同语义：不带 recursive 时父目录不存在＝ENOENT、目录已存在＝EEXIST；
     * 带 recursive 时补齐缺失的父链且已存在不报错。（原先无条件成功——真机首装因非递归 mkdir 失败，这里却全绿。） */
    mkdirSync(p, opts) {
      const key = canon(p), recursive = !!(opts && opts.recursive);
      calls.push({ op: "mkdir", p: key, recursive, mode: opts && opts.mode });
      if (files.has(key)) throw Object.assign(new Error("EEXIST: " + key), { code: "EEXIST" });
      if (dirs.has(key)) { if (!recursive) throw Object.assign(new Error("EEXIST: " + key), { code: "EEXIST" }); return; }
      if (!recursive && !dirs.has(parentOf(key))) throw enoent(key);
      parents(key); dirs.add(key);
    },
    readFileSync(p) {
      const key = canon(p); calls.push({ op: "read", p: key }); failFor("readFileSync", key);
      const e = entry(key); if (!e) throw enoent(key); return Buffer.from(e.data);
    },
    writeFileSync(p, data, opts) {
      const key = canon(p); calls.push({ op: "write", p: key }); failFor("writeFileSync", key);
      if (hooks.writeFileSync) hooks.writeFileSync(key, data);
      parents(key);
      files.set(key, { data: Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(String(data), "utf8"), mode: opts && opts.mode !== undefined ? opts.mode : 0o600, mtime: now(), symlink: false });
    },
    appendFileSync(p, data) {
      const key = canon(p); calls.push({ op: "append", p: key }); failFor("appendFileSync", key);
      const e = entry(key);
      if (!e) throw enoent(key);
      const tail = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
      e.data = Buffer.concat([e.data, tail]);
      e.mtime = now();
    },
    renameSync(from, to) {
      const a = canon(from), b = canon(to); calls.push({ op: "rename", p: a }); failFor("renameSync", a);
      if (hooks.renameSync) hooks.renameSync(a, b);
      const e = entry(a); if (!e) throw enoent(a);
      files.delete(a); parents(b); files.set(b, e);
    },
    unlinkSync(p) { const key = canon(p); calls.push({ op: "unlink", p: key }); failFor("unlinkSync", key); if (!files.delete(key)) throw enoent(key); },
    readdirSync(p) {
      const base = canon(p); calls.push({ op: "readdir", p: base }); failFor("readdirSync", base);
      const prefix = base.endsWith("/") ? base : base + "/";
      const names = new Set();
      for (const k of files.keys()) if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split("/")[0]);
      for (const d of dirs) if (d.startsWith(prefix) && d !== base) names.add(d.slice(prefix.length).split("/")[0]);
      if (!names.size && !dirs.has(base)) throw enoent(base);
      return [...names];
    },
    statSync(p) {
      const key = canon(p); calls.push({ op: "stat", p: key }); failFor("statSync", key);
      const e = entry(key);
      if (e) {
        if (e.symlink) throw enoent(key);   // statSync 跟随链接：夹具里的链接一律悬空
        return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: e.data.length, mtimeMs: e.mtime, mode: e.mode };
      }
      if (dirs.has(key)) return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false, size: 0, mtimeMs: now(), mode: 0o755 };
      throw enoent(key);
    },
    lstatSync(p) {
      const key = canon(p); calls.push({ op: "lstat", p: key }); failFor("lstatSync", key);
      const e = entry(key);
      if (e) return { isFile: () => !e.symlink, isDirectory: () => false, isSymbolicLink: () => !!e.symlink, size: e.data.length, mtimeMs: e.mtime, mode: e.mode };
      if (dirs.has(key)) return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false, size: 0, mtimeMs: now(), mode: 0o755 };
      throw enoent(key);
    },
    rmSync(p, opts) { const key = canon(p); if (files.delete(key) || dirs.delete(key)) return; if (!(opts && opts.force)) throw enoent(key); },
    chmodSync(p, mode) { const e = entry(p); if (e) e.mode = mode; },
    statfsSync() { return { bsize: 4096, bavail: Math.floor(state.freeBytes / 4096), blocks: 1048576, bfree: Math.floor(state.freeBytes / 4096) }; },
  };
  return mem;
}

/* ---------- 假 transport：行为按 FIFO 消费；缺省 404 ---------- */
function createTransport(timers) {
  const queue = [];
  const calls = [];
  function request({ url, headers }) {
    const call = { url, headers, aborted: false };
    calls.push(call);
    /* 行为可带 match(url)：并发下载下与到达顺序解耦；无匹配走 FIFO，再无则 404 */
    let idx = queue.findIndex((b) => b.match && b.match(url));
    if (idx < 0) idx = queue.findIndex((b) => !b.match);
    const b = idx >= 0 ? queue.splice(idx, 1)[0] : { status: 404 };
    return new Promise((resolve, reject) => {
      if (b.timeout) { call.hangReject = reject; return; }   // 悬挂：由域的超时竞态裁决；测试可 call.hangReject()
      if (b.reset) { setImmediate(() => reject(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }))); return; }
      setImmediate(() => {
        if (b.redirect) {
          resolve({ status: b.status || 302, headers: { location: b.redirect }, abort() { call.aborted = true; }, read: () => Promise.resolve(null) });
          return;
        }
        if (b.status && b.status >= 300) {
          resolve({ status: b.status, headers: {}, abort() { call.aborted = true; }, read: () => Promise.resolve(null) });
          return;
        }
        const whole = b.body !== undefined ? (Buffer.isBuffer(b.body) ? b.body : Buffer.from(String(b.body))) : null;
        const chunks = b.drip ? b.drip.slice() : whole !== null ? [whole] : [];
        let i = 0;
        let streamErr = null;
        const pendingReads = [];
        const declared = b.declared !== undefined ? String(b.declared) : String(whole !== null ? whole.length : chunks.reduce((n, c) => n + c.length, 0));
        resolve({
          status: 200,
          headers: b.headers || { "content-length": declared },
          abort() {
            call.aborted = true;
            streamErr = Object.assign(new Error("aborted"), { code: "cancelled" });
            for (const p of pendingReads.splice(0)) p.reject(streamErr);
          },
          read() {
            if (streamErr) return Promise.reject(streamErr);
            if (i < chunks.length) return Promise.resolve(chunks[i++]);
            if (b.pending) return new Promise((resolve, reject) => { pendingReads.push({ resolve, reject }); });   // 停在中途：abort 前不 EOF
            return Promise.resolve(null);
          },
        });
      });
    });
  }
  return { request, calls, push(behavior) { queue.push(behavior); } };
}

/* ---------- v3 假 store（支持多主题并存；兼容传入旧 v2 doc 自动升级） ---------- */
function fakeDefaultDoc() {
  return { schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {},
    runtime: { quality: "adaptive" }, settings: {} };
}
function fakeNormalizeDoc(d) {
  if (!d || typeof d !== "object") return fakeDefaultDoc();
  if (d.schemaVersion === 3) return clone(d);
  const locks = {}, previousLocks = {};
  if (d.lock && d.lock.themeId) locks[d.lock.themeId] = clone(d.lock);
  if (d.previous && d.previous.themeId) previousLocks[d.previous.themeId] = clone(d.previous);
  return { schemaVersion: 3, revision: d.revision || 1, activeThemeIds: Object.keys(locks).sort(), locks, previousLocks,
    runtime: clone(d.runtime || { quality: "adaptive" }), settings: clone(d.settings || {}) };
}
function fakeValidateSettings(schema, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = schema && schema.fields;
  if (!fields || typeof fields !== "object") return false;
  return Object.keys(value).every((key) => {
    const rule = fields[key], v = value[key];
    if (!rule) return false;
    if (rule.type === "enum") return rule.values.indexOf(v) >= 0;
    if (rule.type === "boolean") return typeof v === "boolean";
    if (rule.type === "number") return typeof v === "number" && Number.isFinite(v) && v >= rule.min && v <= rule.max;
    if (rule.type === "integer") return Number.isInteger(v) && v >= rule.min && v <= rule.max;
    return false;
  });
}
function createFakeStore({ doc, fail: failSpec } = {}) {
  let state = doc ? fakeNormalizeDoc(doc) : fakeDefaultDoc();
  const calls = { get: 0, apply: 0, commit: 0, rollback: 0, reset: 0, stats: 0, prunePrevious: 0 };
  const empty = () => ({ landedFlakes: 0, snowmenBuilt: 0, cleansCompleted: 0 });
  const totals = empty();
  const sources = new Map();
  let generation = 0;
  const failing = (method) => (failSpec && failSpec[method] ? (typeof failSpec[method] === "function" ? failSpec[method] : { ok: false, error: failSpec[method] }) : null);
  return {
    calls,
    get doc() { return clone(state); },
    get() { calls.get++; const f = failing("get"); return f || { ok: true, doc: clone(state) }; },
    async apply(req, opts = {}) {
      calls.apply++; const f = failing("apply"); if (f) return f;
      if (!req || req.protocol !== 1) return { ok: false, error: "protocol_mismatch" };
      if (req.expectedRevision !== state.revision) return { ok: false, error: "revision_conflict" };
      const c = req.candidate || {};
      if (!c || typeof c !== "object" || !Array.isArray(c.activeThemeIds) ||
          ["activeThemeIds", "runtime", "settings"].some((k) => !Object.prototype.hasOwnProperty.call(c, k)) ||
          Object.keys(c).length !== 3) return { ok: false, error: "invalid_config" };
      if (!c.activeThemeIds.every((id) => Object.prototype.hasOwnProperty.call(state.locks, id))) return { ok: false, error: "invalid_config" };
      const settings = c.settings && typeof c.settings === "object" && !Array.isArray(c.settings) ? c.settings : null;
      if (!settings) return { ok: false, error: "invalid_config" };
      for (const key of Object.keys(settings)) {
        const cur = state.settings[key];
        if (cur !== undefined && JSON.stringify(cur) === JSON.stringify(settings[key])) continue;
        const schema = opts.schemas && opts.schemas[key];
        if (!schema || !fakeValidateSettings(schema, settings[key])) return { ok: false, error: "invalid_config" };
      }
      const next = clone(state);
      const keep = new Set(c.activeThemeIds);
      for (const id of Object.keys(next.locks)) {
        if (!keep.has(id)) {
          next.previousLocks[id] = clone(next.locks[id]);
          delete next.locks[id];
        }
      }
      next.activeThemeIds = Object.keys(next.locks).sort();
      next.runtime = clone(c.runtime);
      next.settings = clone(settings);
      if (JSON.stringify(next) === JSON.stringify(Object.assign(clone(state), { revision: next.revision }))) return { ok: true, changed: false, doc: clone(state) };
      next.revision = state.revision + 1;
      state = next;
      return { ok: true, changed: true, doc: clone(state) };
    },
    async commit(req) {
      calls.commit++; const f = failing("commit"); if (f) return f;
      if (!req || req.protocol !== 1) return { ok: false, error: "protocol_mismatch" };
      if (req.expectedRevision !== state.revision) return { ok: false, error: "revision_conflict" };
      if (!req.lock || typeof req.lock.digest !== "string") return { ok: false, error: "invalid_config" };
      const tid = String(req.themeId);
      if (state.locks[tid] && state.locks[tid].digest === req.lock.digest) return { ok: true, changed: false, doc: clone(state) };
      const next = clone(state);
      if (next.locks[tid]) next.previousLocks[tid] = clone(next.locks[tid]);
      if (next.previousLocks[tid] && next.previousLocks[tid].digest === req.lock.digest) delete next.previousLocks[tid];
      next.locks[tid] = clone(req.lock);
      next.activeThemeIds = Object.keys(next.locks).sort();
      if (req.settings && typeof req.settings === "object" && !Object.prototype.hasOwnProperty.call(next.settings, tid)) {
        next.settings = Object.assign({}, next.settings);
        next.settings[tid] = clone(req.settings);
      }
      next.revision = state.revision + 1;
      state = next;
      return { ok: true, changed: true, doc: clone(state) };
    },
    async rollback(req) {
      calls.rollback++; const f = failing("rollback"); if (f) return f;
      if (!req || req.protocol !== 1) return { ok: false, error: "protocol_mismatch" };
      if (req.expectedRevision !== state.revision) return { ok: false, error: "revision_conflict" };
      const pks = Object.keys(state.previousLocks).sort();
      const tid = req.themeId || (state.activeThemeIds.length === 1 && state.previousLocks[state.activeThemeIds[0]] ? state.activeThemeIds[0] : pks[0]);
      if (!tid || !state.previousLocks[tid]) return { ok: false, error: "no_previous" };
      const next = clone(state);
      const prev = clone(next.previousLocks[tid]), cur = next.locks[tid] ? clone(next.locks[tid]) : null;
      next.locks[tid] = prev;
      if (cur && cur.digest !== prev.digest) next.previousLocks[tid] = cur;
      else delete next.previousLocks[tid];
      next.activeThemeIds = Object.keys(next.locks).sort();
      next.revision = state.revision + 1;
      state = next;
      return { ok: true, changed: true, doc: clone(state) };
    },
    async prunePrevious(req) {
      calls.prunePrevious++; const f = failing("prunePrevious"); if (f) return f;
      if (!req || req.protocol !== 1 || !Number.isSafeInteger(req.expectedRevision)) return { ok: false, error: "invalid_request" };
      if (req.expectedRevision !== state.revision) return { ok: false, error: "revision_conflict", doc: clone(state) };
      const tid = String(req.themeId);
      if (!state.previousLocks[tid]) return { ok: true, changed: false, doc: clone(state) };
      const next = clone(state);
      delete next.previousLocks[tid];
      next.revision = state.revision + 1;
      state = next;
      return { ok: true, changed: true, doc: clone(state) };
    },
    async reset(req) {
      calls.reset++; const f = failing("reset"); if (f) return f;
      if (!req || req.confirmed !== true) return { ok: false, error: "invalid_request" };
      state = fakeDefaultDoc();
      return { ok: true, changed: true, doc: clone(state) };
    },
    async stats(batch, clear) {
      calls.stats++; const f = failing("stats"); if (f) return f;
      if (clear === true && batch === null) { totals.landedFlakes = 0; totals.snowmenBuilt = 0; totals.cleansCompleted = 0; sources.clear(); generation++; }
      else if (batch) {
        if (typeof batch.source !== "string" || !Number.isSafeInteger(batch.seq)) return { ok: false, error: "invalid_batch" };
        const last = sources.get(batch.source) || 0;
        if (batch.seq <= last) { /* 幂等 */ }
        else if (batch.seq !== last + 1) return { ok: false, error: "sequence_gap" };
        else {
          const gen = batch.generation === undefined ? 0 : batch.generation;
          if (!sources.has(batch.source) && gen !== generation) return { ok: false, error: "expired_source" };
          for (const k of Object.keys(empty())) totals[k] += (batch.delta && batch.delta[k]) || 0;
          sources.set(batch.source, batch.seq);
        }
      }
      return { ok: true, changed: !!batch || clear === true, day: "2026-12-17", today: clone(totals), total: clone(totals), generation };
    },
  };
}

/* ---------- 合成包与清单（无签名层：分发与落盘都是清单原始字节） ---------- */
const SCHEMA_OBJ = { schema: 1, key: "snowtale",
  fields: { scope: { type: "enum", values: ["composer", "workspace", "window"] },
    density: { type: "number", min: 40, max: 950 }, flakeSize: { type: "number", min: 0.55, max: 1.65 },
    buddyPuppy: { type: "integer", min: 0, max: 3 }, accumulation: { type: "boolean" } },
  defaults: { scope: "workspace", density: 340, flakeSize: 1, buddyPuppy: 1, accumulation: true },
  stats: { metrics: ["landedFlakes", "snowmenBuilt", "cleansCompleted"] } };
const DEPS = { "pixi": [], "fx": ["pixi@8.23.0"], "snowtale": ["pixi@8.23.0", "fx@1.0.1", "snowtale.schema@1.0.0"],
  "snowtale.schema": [], "fixture.rain": ["pixi@8.23.0", "fx@1.0.1"] };

function pkgSource(id, version, body) {
  return "/* raxbox-theme-pkg " + id + "@" + version + " */\n" +
    "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})\n";
}
function pixiSource() {
  return pkgSource("pixi", "8.23.0", [
    "function Application(opts) { this.opts = opts || {}; this.name = \"Application\"; }",
    "Application.prototype.destroy = function () { this.destroyed = true; };",
    "function Container() { this.children = []; }",
    "Container.prototype.addChild = function (c) { this.children.push(c); return c; };",
    "__raxExports.Application = Application;",
    "__raxExports.Container = Container;",
    "__raxExports.Sprite = function Sprite() { this.anchor = { x: 0, y: 0 }; };",
    "__raxExports.RendererType = { WEBGL: \"webgl\", CANVAS: \"canvas\" };",
    "__raxExports.__pixiVersion = \"8.23.0\";",
  ].join("\n"));
}
function fxSource(version) {
  return pkgSource("fx", version || "1.0.1", [
    "var pixi = __raxRequire(\"pixi@8.23.0\");",
    "__raxExports.raxCreateThemeFxRuntime = function (opts) { return { kind: \"fx-runtime\", pixi: pixi, quality: (opts && opts.quality) || \"adaptive\" }; };",
    "__raxExports.raxCreateShaderLayer = function () { return { kind: \"shader-layer\" }; };",
    "__raxExports.raxCreateSurfaceRegistry = function () { return { surfaces: {} }; };",
  ].join("\n"));
}
function snowtaleSource(version, fxVersion) {
  return pkgSource("snowtale", version, [
    "var pixi = __raxRequire(\"pixi@8.23.0\");",
    "var fx = __raxRequire(\"fx@" + (fxVersion || "1.0.1") + "\");",
    "__raxExports.pkg = {",
    "  hostApi: 1, id: \"snowtale\", version: \"" + version + "\",",
    "  meta: { capabilities: { required: [\"dom\", \"canvas2d\"], optional: [] }, channels: [\"foreground\"], settingsKey: \"snowtale\", statsMetrics: [\"landedFlakes\", \"snowmenBuilt\", \"cleansCompleted\"] },",
    "  activate: function (boot) { __raxExports.__lastBoot = boot; if (boot && typeof boot.post === \"function\") boot.post(\"status\", { phase: \"running\" }); return { handle: function () {}, dispose: function () { this.disposed = true; } }; }",
    "};",
    "__raxExports.__snowtaleVersion = \"" + version + "\";",
  ].join("\n"));
}
function rainSource(fxVersion, version) {
  const rv = version || "1.0.0";
  return pkgSource("fixture.rain", rv, [
    "var pixi = __raxRequire(\"pixi@8.23.0\");",
    "var fx = __raxRequire(\"fx@" + (fxVersion || "1.0.1") + "\");",
    "__raxExports.pkg = { hostApi: 1, id: \"fixture.rain\", version: \"" + rv + "\",",
    "  meta: { capabilities: { required: [\"dom\"], optional: [] }, channels: [\"foreground\"], settingsKey: \"fixture.rain\", statsMetrics: [] },",
    "  activate: function (boot) { __raxExports.__lastBoot = boot; return { handle: function () {}, dispose: function () {} }; } };",
  ].join("\n"));
}
/* 与 theme_pkg.py wrap_package＋schema 包体逐字符同形（规格 §4.4：包格式只认 iife-factory） */
function schemaPackage(spec, idAtVersion) {
  return "/* raxbox-theme-pkg " + idAtVersion + " */\n(function (__raxRequire, __raxExports) {\n\"use strict\";\n__raxExports.schema = "
    + JSON.stringify(spec) + ";\n})\n";
}

function createCatalogFixture({ now = Date.now(), catalogHost = "catalog.test.example", objectsHost = "objects.test.example", port = "" } = {}) {
  const trust = { schema: 1, channel: "stable",
    sources: [{ id: "test-primary", redirectHosts: [objectsHost],
      catalog: "https://" + catalogHost + port + "/releases/<channel>.json",
      objects: "https://" + objectsHost + port + "/<assetName>" }],
    test: false };
  function rawSource(id, version) {
    if (id === "pixi") return pixiSource();
    if (id === "fx") return fxSource();
    if (id === "snowtale") return snowtaleSource(version);
    if (id === "fixture.rain") return rainSource();
    /* 结构描述包与 scripts/theme_pkg.py 的产出同形（iife-factory：首行注释＋工厂壳＋一处 exports.schema = 字面量）——
     * 主进程只按壳形切字面量；夹具早先给的是裸 JSON（json-data），与工具产出脱节，真机整份清单被判 unsupported_format。 */
    if (id === "snowtale.schema") return schemaPackage(SCHEMA_OBJ, "snowtale.schema@1.0.0");
    throw new Error("unknown fixture package " + id);
  }
  /* 构建清单原始字节；opts.mutate(obj) 在序列化前改写（做坏清单用）；opts.rawText(id, version) 改写包体原文 */
  function buildCatalog(opts = {}) {
    const sv = (opts.versions && opts.versions.snowtale) || "1.0.1";
    /* 真包用例按真包的版本号取 fx（fx 接口有变时依赖键随之前移，见 pack.packVersions）；合成用例保持主线已发布的 1.0.1 基线 */
    const fv = (opts.versions && opts.versions.fx) || "1.0.1";
    /* SnowFX 4.1：schema 键同样随真入口的 require 前移（内容寻址，真包用例传 packVersions().schema）；合成 snowtale 源不 require schema，保持 1.0.0 基线 */
    const kv = (opts.versions && opts.versions.schema) || "1.0.0";
    /* 夹具主题依赖 fx：fx 换版本时它的包体也变（__raxRequire 的键），版本跟着真实依赖表走（rainVersionFor） */
    const rv = rainVersionFor(fv);
    /* opts.extra：额外的轻量夹具主题 [{ id, version, deps, body }]（状态机用例的第三个主题）：包体由用例给、无结构描述；
     * 依赖只认「已有包的 id@版本」字符串，主题的包集合按依赖链算出（与 vCat 的闭包规则同口径） */
    const extras = opts.extra || [];
    for (const x of extras) if (!/^fixture\.[a-z]+$/.test(x.id) || !/^\d+\.\d+\.\d+$/.test(x.version) || !Array.isArray(x.deps) || typeof x.body !== "string") throw new Error("bad extra theme " + x.id);
    const ids = [["pixi", "8.23.0"], ["fx", fv], ["snowtale", sv], ["snowtale.schema", kv], ["fixture.rain", rv]].concat(extras.map((x) => [x.id, x.version]));
    const rawFor = (id, version) => { const x = extras.find((e) => e.id === id); return x ? pkgSource(id, version, x.body) : id === "fx" ? fxSource(version) : id === "snowtale" ? snowtaleSource(version, fv) : id === "fixture.rain" ? rainSource(fv, version) : rawSource(id, version); };
    const depsOf = (key) => { const x = extras.find((e) => e.id + "@" + e.version === key); if (x) return x.deps; const [id, v] = key.split("@"); return (DEPS[id] || []).map((d) => (d.startsWith("fx@") ? "fx@" + fv : d.startsWith("snowtale.schema@") ? "snowtale.schema@" + kv : d)).filter((d) => ids.some(([i, vv]) => i + "@" + vv === d)).map((d) => d).concat(id === "fx" ? [] : []); };
    const closureOf = (key) => { const out = [], seen = new Set(), visit = (k) => { if (seen.has(k)) return; seen.add(k); for (const d of depsOf(k)) visit(d); out.push(k); }; visit(key); return out; };
    const raw = new Map(), compressed = new Map(), packages = [];
    for (const [id, version] of ids) {
      const custom = opts.rawText && opts.rawText(id, version);
      const buf = Buffer.from(typeof custom === "string" ? custom : rawFor(id, version), "utf8");   // 钩子回非字符串＝不改写
      const isSchema = id.endsWith(".schema");
      const compression = isSchema ? "gzip" : "br";   // 结构描述包走 gzip：两种压缩在用例里都有覆盖
      const packed = compression === "br" ? zlib.brotliCompressSync(buf) : zlib.gzipSync(buf);
      const rawSha256 = sha256Hex(buf);
      raw.set(id + "@" + version, buf);
      compressed.set(id + "@" + version, packed);
      packages.push({ id, version, hostApi: 1, deps: extras.some((e) => e.id === id && e.version === version) ? extras.find((e) => e.id === id).deps.slice() : DEPS[id].slice().map((d) => (d.startsWith("fx@") ? "fx@" + fv : d.startsWith("snowtale.schema@") ? "snowtale.schema@" + kv : d)), format: "iife-factory",
        compression, assetName: rawSha256 + (compression === "br" ? ".br" : ".gz"),
        compressedBytes: packed.length, compressedSha256: sha256Hex(packed), rawBytes: buf.length, rawSha256 });
    }
    const obj = { schema: 1, channel: opts.channel || "stable", sequence: opts.sequence === undefined ? 7 : opts.sequence,
      issuedAt: opts.issuedAt || new Date(now - 3600e3).toISOString().replace(/\.\d{3}Z$/, "Z"),
      expiresAt: opts.expiresAt || new Date(now + 30 * 86400e3).toISOString().replace(/\.\d{3}Z$/, "Z"),
      themes: [
        { id: "snowtale", version: sv, hostApi: 1, entry: "snowtale@" + sv,
          packages: ["pixi@8.23.0", "fx@" + fv, "snowtale@" + sv, "snowtale.schema@" + kv],
          name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, rawBytes: 0, compressedBytes: 0 },
        { id: "fixture.rain", version: rv, hostApi: 1, entry: "fixture.rain@" + rv,
          packages: ["pixi@8.23.0", "fx@" + fv, "fixture.rain@" + rv],
          name: { zh: "夹具雨", en: "Fixture Rain" }, rawBytes: 0, compressedBytes: 0 }].concat(extras.map((x) => ({ id: x.id, version: x.version, hostApi: 1, entry: x.id + "@" + x.version,
          packages: closureOf(x.id + "@" + x.version), name: { zh: "夹具 " + x.id, en: "Fixture " + x.id }, rawBytes: 0, compressedBytes: 0 }))),
      packages };
    if (opts.mutate) opts.mutate(obj);
    return { obj, bytes: Buffer.from(JSON.stringify(obj), "utf8"), raw, compressed };
  }
  return { trust, buildCatalog, rawSource };
}

/* ---------- 窗口替身（双窗口、可编程隔离世界应答） ---------- */
function makeWindow(id, { url = HOST_URL, iso = null } = {}) {
  const wc = {
    id, requests: [], themeEvents: [], isoCalls: [], jsCalls: [], pushes: [],
    destroyed: false, isoBehavior: iso,
    getURL: () => url,
    getType: () => "window",
    isDestroyed: () => wc.destroyed,
    on(ev, fn) { (wc.handlers[ev] = wc.handlers[ev] || []).push(fn); },
    handlers: {},
    fire(ev) { for (const fn of wc.handlers[ev] || []) fn(); },
    executeJavaScript(js) { wc.jsCalls.push(String(js)); return Promise.resolve("null"); },
    executeJavaScriptInIsolatedWorld(worldId, scripts, userGesture) {
      wc.isoCalls.push({ worldId, scripts, userGesture, code: scripts[0] && scripts[0].code });
      if (wc.isoBehavior) return Promise.resolve(wc.isoBehavior(wc.isoCalls[wc.isoCalls.length - 1]));
      return Promise.resolve("null");
    },
  };
  return wc;
}

/* ---------- 域装载：vm 加载真域文件，__zusageBind 全部由替身供给 ---------- */
function loadThemeDomain({ deps = {}, services = {} } = {}) {
  const timers = services.timers || createTimers();
  const memfs = services.fs || createMemFs(timers);
  const transport = Object.prototype.hasOwnProperty.call(deps, "transport") ? deps.transport : createTransport(timers);
  const logs = [], replies = [], broadcasts = [];
  const goneCallbacks = new Set();
  const scope = { alive: () => true, disposers: [], addDisposer(fn) { scope.disposers.push(fn); }, track() {}, idle: () => Promise.resolve() };
  /* 真契约（canonicalJson/lockDigest/validateLock/validateSchemaAsset 与生产同源）＋夹具扩展目录 */
  const fakeContract = Object.assign(require("../../theme-contract.cjs").zuThemeContract(), { catalog: () => [
    { id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, blurb: { zh: "雪", en: "Snow" }, hostApi: 1, version: "1.0.1",
      packages: ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"], bytes: { raw: 0, compressed: 0 } },
    { id: "fixture.rain", name: { zh: "夹具雨", en: "Fixture Rain" }, blurb: { zh: "雨", en: "Rain" }, hostApi: 1, version: "1.0.0",
      packages: ["pixi@8.23.0", "fx@1.0.1", "fixture.rain@1.0.0"], bytes: { raw: 0, compressed: 0 } }] });
  const baseDeps = {
    themeStore: createFakeStore(),
    themeContract: fakeContract,
    themeTrust: { configured: false },
    assetsRoot: ASSETS_ROOT,
    parseThemeJson: require("../../theme-json.cjs").parseThemeJson,
    deliverPluginRequest: (wc, requestId, result) => { replies.push({ wc, requestId, result }); return Promise.resolve(true); },
    broadcastTheme: (doc) => { broadcasts.push(clone(doc)); },
    themeExec: (wc, code, label) => { const call = { wc, code, label }; wc.isoCalls.push({ worldId: 1010, scripts: [{ code }], code }); return Promise.resolve({ ok: true, result: "null", call }); },
    pushThemeEvent: (wc, evt) => { wc.themeEvents.push(clone(evt)); return true; },
    onWebContentsGone: (cb) => { goneCallbacks.add(cb); return () => goneCallbacks.delete(cb); },
    transport,
  };
  const merged = Object.assign(baseDeps, deps);
  const bind = () => ({ scope, deps: merged, fs: memfs, path, crypto, zlib, https: services.https || {},
    LOG: (...a) => logs.push(a.map((x) => (x && x.message) || String(x)).join(" ")),
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, opTimeout: timers.opTimeout });
  const sandbox = { module: { exports: {} }, __zusageBind: bind, Buffer, URL };
  if (services.Date) sandbox.Date = services.Date;   /* 可控时钟：边界用例把域里的 Date 换成冻结钟（只换域上下文的，夹具与 node:test 不受影响） */
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "..", "domain-theme.cjs"), "utf8"), sandbox, { filename: "domain-theme.cjs" });
  const inst = sandbox.module.exports.create();
  inst.activate(scope);
  async function request(wc, req) { await inst.api.handleRequest(req, wc); return replies[replies.length - 1].result; }
  return { inst, scope, deps: merged, memfs, timers, transport, logs, replies, broadcasts, goneCallbacks, request, flush };
}

/* ---------- 真实渲染端 tokens 载荷：装载 Core 的 00（ZU_TOKENS 注册表）与 05-theme-client（zuThemeTokensPayload）后调用 ---------- */
function realTokensPayload() {
  const vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
  const dir = path.join(__dirname, "..", "..", "src", "overlay"), sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(dir, "00-ui-a-tokens-and-icons.js"), "utf8") + "\n" + fs.readFileSync(path.join(dir, "05-theme-client.js"), "utf8")
    + "\nthis.__payload = zuThemeTokensPayload();", sandbox, { filename: "tokens-payload.js" });
  return sandbox.__payload;
}
/* tokensOk 的节点计数（两顶层组＋全部键）：主进程上限的边界用例按它构造 */
function tokenNodes(v) {
  let n = 2;
  const walk = (x) => { if (!x || typeof x !== "object") return; for (const k of Object.keys(x)) { n++; walk(x[k]); } };
  walk(v.scene); walk(v.color);
  return n;
}

/* ---------- ops 用例的常用步骤 ---------- */
function lastReply(h) { return h.replies[h.replies.length - 1].result; }
function progressEvents(wc) { return wc.themeEvents.filter((e) => e.type === "progress"); }
function trialEvent(wc) { for (let i = wc.themeEvents.length - 1; i >= 0; i--) if (wc.themeEvents[i].type === "trial") return wc.themeEvents[i]; return null; }
async function waitOpDone(h, operationId, { budget = 200 } = {}) {
  for (let i = 0; i < budget; i++) {
    await flush(4);
    const op = h.inst.api.debugOps().get(operationId);
    if (op && op.finished) return op;
  }
  throw new Error("operation did not settle: " + operationId);
}
/* 一次「准备→试用→就绪」的完整驱动；opts.drive 控制每一阶段前插入动作 */
async function applyViaTrial(h, wc, req, opts = {}) {
  const reply = await h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  if (!reply.ok) return reply;
  const op = await waitOpDone(h, reply.operationId, opts);
  if (op.stage !== "trial") return { ok: false, error: op.error || ("stage:" + op.stage), operationId: reply.operationId };
  if (opts.beforeReady) await opts.beforeReady(op);
  const trial = trialEvent(wc);
  const ready = await h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  await waitOpDone(h, reply.operationId, opts);
  return ready;
}

module.exports = { clone, sha256Hex, HOST_URL, ASSETS_ROOT, flush,
  createTimers, createMemFs, createTransport, createFakeStore, fakeDefaultDoc, fakeValidateSettings, SCHEMA_OBJ,
  createCatalogFixture, makeWindow, loadThemeDomain, lastReply, progressEvents, trialEvent, waitOpDone, applyViaTrial,
  realTokensPayload, tokenNodes, schemaPackage, RAIN_TABLE, rainVersionFor };
