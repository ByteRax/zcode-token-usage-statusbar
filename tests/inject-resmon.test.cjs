"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("vm");
const pathModule = require("node:path");

const realSysmon = require("../sysmon-client.cjs");
const { sliceInject } = require("./helpers/overlay-extract.cjs");
const nodeFs = require("node:fs");

/* 资源中心主进程接线单测（resmon-* 实现在 domain-resmon.cjs，sysmon 订阅链在 domain-sysmon.cjs，Fastfetch 接线仍在内核）：
 *  - V2 多窗需求合并（unionRc 并集覆盖「最后加入窗口」残留）与按窗协商下发（proto!==2 剥 v2）；
 *  - resmon-* pluginRequest 动作：入参逐字段校验（非法零副作用）、诊断日志（脱敏/轮转/预算与保留
 *    清理六条纪律）、报告落盘固定文件名、外部 lagfix 只读检测（未知项 null）、lagfix settings 只读迁移；
 *  - serve 常驻子进程 track/untrack 接线；sweep/destroy 钩子对协商记录的同步清理。
 * fs 一律为内存替身：不写真实磁盘，夹具直接控制 size/mtime/符号链接。 */

/* 资源中心诊断的实现已迁入 resmon 域（domain-resmon.cjs），系统状态订阅链已迁入 sysmon 域（domain-sysmon.cjs）：
 * 两个域文件正文（跳过绑定行与状态声明）前后拼在一起——沙箱直接驱动两个域的实现；中间补上内核的路径脱敏
 * resmonScrubPaths（留在引导层，resmon 域经依赖取用——日志 / 报告的脱敏与符号链接判定都靠它）。 */
const BIG_SLICE = sliceInject("function pushSysmonTo(wc, frame) {", "\nmodule.exports = { id:", { file: "domain-sysmon.cjs" })
  + "\n" + sliceInject("const RESMON_PATH_RE = ", "/* ---------- Fastfetch 硬件传感器增强 IPC")
  + "\n" + sliceInject("const RESMON_LOG_BUDGETS = [20, 50, 100, 200];", "\nmodule.exports = { id:", { file: "domain-resmon.cjs" });
/* 窗口清理两条（兜底清扫 / 窗口销毁）在 sysmon 域：只要这两个函数，沙箱自己给状态表与同步桩 */
const CLEANUP_SLICE = sliceInject("function forgetSysmonWindow(wcId) {", "\nfunction invalidateSysmonGroup(", { file: "domain-sysmon.cjs" });
/* startResident 实现在常驻查询泵域（domain-stats-pump.cjs）：切片尾是它后面的统一查询入口注释 */
const SERVE_SLICE = sliceInject("function startResident() {", "\n/* 统一查询入口：resident", { file: "domain-stats-pump.cjs" });
/* 跨分片计量钩子切片（review 04 m-1：rcRelay 抛错不得波及既有链路） */
function sliceFile(rel, startMark, endMark, keep) {
  const src = nodeFs.readFileSync(pathModule.join(__dirname, "..", rel), "utf8");
  const a = src.indexOf(startMark), b = src.indexOf(endMark, a);
  assert.ok(a >= 0 && b > a, rel + " 切片锚点缺失");
  return src.slice(a, b + (keep || 0));   // keep>0：把 endMark 处的收尾大括号留在切片内
}
const QUOTA_RAWFETCH_SLICE = sliceFile("src/quota/05-scheduler-and-exports.cjs", "async function rawFetch", "\n  const http = {");
const PULLER_READJSON_SLICE = sliceFile("src/puller/00-constants-and-catalog.cjs", "async function readJsonBounded", "\n}", 2);
/* 与生产 resmonDayString 同口径的本地日期（toISOString 是 UTC：跨日界的 16 小时里会写读错文件，review 04 M-1） */
const localDay = (sb) => sb.resmonDayString(Date.now());
function fixedClock(ms) { const F = class extends Date { }; F.now = () => ms; return F; }

const DAY = 86400000;
const RESMON_LOG_SWEEP_MS = 60 * 1000;   // 与 inject-main.cjs 的清理节流同值（仅测试用）

/* ---------- 内存 fs 替身：只实现 resmon 段用到的 API ---------- */
function makeMemFs() {
  const files = new Map();   // 绝对路径 → { size, mtimeMs, data }
  const dirs = new Set();
  const links = new Map();   // 绝对路径 → 目标
  const mutations = [];
  /* 键统一正斜杠归一（Windows 上 path.resolve 返回反斜杠，键/前缀必须同形才能 startsWith 匹配；
   * POSIX 上 split(sep) 是无害恒等变换） */
  const P = (p) => pathModule.resolve(p).split(pathModule.sep).join("/");
  const resolveTarget = (p) => { let cur = p, hops = 0; while (links.has(cur) && hops++ < 8) cur = links.get(cur); return cur; };
  const api = {};
  api.files = files; api.dirs = dirs; api.links = links; api.mutations = mutations;
  api.P = P;   // 测试用例取 files/mutations 键时必须走同一归一（Windows 反斜杠）
  api.addDir = (p) => { dirs.add(P(p)); };
  api.addFile = (p, opts = {}) => {
    const fp = P(p);
    const data = opts.data != null ? Buffer.from(opts.data) : null;
    files.set(fp, { size: opts.size != null ? opts.size : (data ? data.length : 0), mtimeMs: opts.mtimeMs != null ? opts.mtimeMs : Date.now(), data });
  };
  api.addLink = (p, target) => { links.set(P(p), target); };
  api.lstatSync = (p) => {
    const fp = P(p);
    if (links.has(fp)) return { isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true, size: 0, mtimeMs: 0 };
    if (files.has(fp)) { const f = files.get(fp); return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: f.size, mtimeMs: f.mtimeMs }; }
    if (dirs.has(fp)) return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false, size: 0, mtimeMs: 0 };
    const e = new Error("ENOENT"); e.code = "ENOENT"; throw e;
  };
  api.existsSync = (p) => { const fp = P(p); return files.has(fp) || dirs.has(fp) || links.has(fp); };
  api.readdirSync = (p, opts) => {
    const fp = resolveTarget(P(p));
    if (!dirs.has(fp)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
    const prefix = fp === "/" ? "/" : fp + "/";
    const out = [];
    for (const name of files.keys()) if (name.startsWith(prefix) && name.indexOf("/", prefix.length) < 0) out.push(name.slice(prefix.length));
    for (const name of dirs) if (name !== fp && name.startsWith(prefix) && name.indexOf("/", prefix.length) < 0) out.push(name.slice(prefix.length));
    for (const name of links.keys()) if (name.startsWith(prefix) && name.indexOf("/", prefix.length) < 0) out.push(name.slice(prefix.length));
    /* v0.4.6：resmonLogMaxSeq 用 { withFileTypes: true } 读 Dirent；默认仍返回字符串名 */
    if (opts && opts.withFileTypes) {
      return out.map((name) => {
        const full = prefix + name;
        return {
          name,
          isFile: () => files.has(full) && !links.has(full),
          isDirectory: () => dirs.has(full),
          isSymbolicLink: () => links.has(full),
        };
      });
    }
    return out;
  };
  api.mkdirSync = (p, opts) => {
    const fp = P(p);
    mutations.push(["mkdir", fp]);
    if (opts && opts.recursive) { let cur = ""; for (const part of fp.split("/").filter(Boolean)) { cur = cur ? cur + "/" + part : (/^[a-z]:$/i.test(part) ? part : "/" + part); dirs.add(cur); } return; }
    dirs.add(fp);
  };
  api.writeFileSync = (p, data, opts) => {
    const fp = P(p);
    mutations.push(["write", fp]);
    if ((files.has(fp) || links.has(fp)) && opts && opts.flag === "wx") { const e = new Error("EEXIST"); e.code = "EEXIST"; throw e; }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), (opts && opts.encoding) || "utf8");
    files.set(fp, { size: buf.length, mtimeMs: Date.now(), data: buf });
  };
  api.appendFileSync = (p, data, enc) => {
    const fp = P(p);
    mutations.push(["append", fp]);
    const add = Buffer.isBuffer(data) ? data : Buffer.from(String(data), enc || "utf8");
    const cur = files.get(fp);
    if (cur) { cur.data = cur.data ? Buffer.concat([cur.data, add]) : add; cur.size += add.length; }   // 已有条目 mtime 保持夹具值（活动文件守卫用）
    else files.set(fp, { size: add.length, mtimeMs: Date.now(), data: add });
  };
  api.renameSync = (a, b) => {
    const fa = P(a), fb = P(b);
    mutations.push(["rename", fa, fb]);
    if (!files.has(fa)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
    files.set(fb, files.get(fa)); files.delete(fa);
  };
  api.unlinkSync = (p) => {
    const fp = P(p);
    mutations.push(["unlink", fp]);
    if (!files.has(fp)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
    files.delete(fp);
  };
  api.readFileSync = (p, enc) => {
    const fp = resolveTarget(P(p));
    const f = files.get(fp);
    if (!f) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
    return enc === "utf8" || enc === "utf-8" ? f.data.toString("utf8") : f.data;
  };
  api.promises = {
    open: async (p) => {
      const fp = resolveTarget(P(p));
      const f = files.get(fp);
      if (!f) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return {
        stat: async () => ({ isFile: () => true, size: f.size }),
        read: async (buffer, offset, length, position) => {
          const src = f.data || Buffer.alloc(0);
          const n = Math.max(0, Math.min(length, Math.max(0, f.size - position)));
          src.copy(buffer, offset, position, position + n);
          return { bytesRead: n, buffer };
        },
        close: async () => { },
      };
    },
  };
  /* resmon-lagfix-scan 2026-11-30 走 fs.promises（主进程零同步 FS）：lstat/readFile 与同步版同款形状；
   * 实现取同一底座但不经同步入口委托——零同步断言计数只反映产品真实走的同步口。键归一跟随 files/dirs/links
   * 的既有口径（未归一的 pathModule.resolve，或引入 P() 之后的正斜杠归一），两种形态下都能查到键 */
  const normKey = (p) => (typeof P === "function" ? P(p) : pathModule.resolve(p));
  const lstatShape = (p) => {
    const fp = normKey(p);
    if (links.has(fp)) return { isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true, size: 0, mtimeMs: 0 };
    if (files.has(fp)) { const f = files.get(fp); return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: f.size, mtimeMs: f.mtimeMs }; }
    if (dirs.has(fp)) return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false, size: 0, mtimeMs: 0 };
    const e = new Error("ENOENT"); e.code = "ENOENT"; throw e;
  };
  api.promises.lstat = async (p) => lstatShape(p);
  api.promises.readFile = async (p, enc) => {
    const fp = resolveTarget(normKey(p));
    const f = files.get(fp);
    if (!f) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
    return enc === "utf8" || enc === "utf-8" ? f.data.toString("utf8") : f.data;
  };
  return api;
}

/* ---------- 沙箱工厂（参照 inject-sysmon.test.cjs；sysmon 域的状态表与依赖由沙箱注入） ---------- */
function stubClient(opts) {
  return {
    opts,
    applyConfigArgs: [],
    subscribed: null,
    setSubscribed(want) { this.subscribed = want; },
    applyConfig(cfg, projectPath) { this.applyConfigArgs.push([cfg, projectPath]); },
    setProjectPaths(paths) { this.paths = Array.from(paths); },
    refreshNow() { },
    capabilities() { return { "cpu:system": "available" }; },
    onFrame(f) { opts.onFrame(f); },
  };
}
function makeSandbox(opts = {}) {
  const deliveries = [], log = [], execCalls = [];
  const fsImpl = opts.fs || makeMemFs();
  const sb = {
    sysmonSubs: new Map(), sysmonConfigs: new Map(), sysmonPaths: new Map(),
    sysmonAdmittedPaths: [], sysmonClient: null, sysmonSubMeta: null, sysmonRcProto: new Map(),
    loadedHashes: {}, HERE: "/rt", fs: fsImpl, path: pathModule,
    originalFs: opts.originalFs || null,   // resmon 域经绑定拿到的名字：Electron 原生 fs（沙箱按用例注入；普通 Node 下为 null）
    sysmonClientNow: () => sb.sysmonClient,   // 采样器实例归 sysmon 域：resmon 域经内核的同步视图现读
    /* sysmon 域经绑定拿到的名字 */
    hostDbFile: () => "/rt/db.sqlite", fastfetchManagerNow: () => null, hiddenNow: () => false,
    sysmonClientModule: () => sb.require("./sysmon-client.cjs"), forgetModuleHash: (name) => { delete sb.loadedHashes[name]; },
    scope: { releaseChild() {} },   // 代际作用域（取消探针后出册）：切片单测里不跟踪子进程
    Buffer, JSON, Date: opts.Date || Date, Math, Object, Array, Map, Set, Promise, Number, String, Boolean, Error, RegExp,
    setTimeout, clearTimeout,
    process: Object.assign({ platform: "darwin", resourcesPath: "/fake/Resources", pid: 4321 }, opts.process),
    app: { getPath: () => "/home-test" },
    BrowserWindow: opts.browserWindow || { getAllWindows: () => [] },
    execFile: (file, args, options, cb) => { execCalls.push({ file, args, options }); return opts.execFile ? opts.execFile(file, args, options, cb) : undefined; },   // 透传子进程句柄（取消用例要 kill）
    isMainWindowState: opts.trust === false ? () => false : () => true,
    isLocalHostPage: () => true,
    deliverPluginRequest: (wc, requestId, result) => { deliveries.push({ requestId, result: Object.assign({}, result) }); },
    LOG: (...a) => log.push(a.join(" ")),
    require: (id) => {
      if (id === "original-fs") {   // Electron 内置的未打补丁 fs：沙箱按用例注入；没有就是普通 Node 的「模块不存在」
        if (opts.originalFs) return opts.originalFs;
        const e = new Error("Cannot find module 'original-fs'"); e.code = "MODULE_NOT_FOUND"; throw e;
      }
      if (id !== "./sysmon-client.cjs") throw new Error("unexpected require: " + id);
      if (opts.modMissing) { const e = new Error("Cannot find module './sysmon-client.cjs'"); e.code = "MODULE_NOT_FOUND"; throw e; }
      if (opts.mod) return opts.mod;
      return { createSysmonClient: (copts) => stubClient(copts), unionRc: realSysmon.unionRc, normalizeRc: realSysmon.normalizeRc };
    },
  };
  sb.webContents = { getAllWebContents: () => opts.webContentsList || [] };
  vm.runInNewContext(BIG_SLICE, sb);
  return { sb, deliveries, log, fs: fsImpl, execCalls };
}
function makeWc(id) { return { id, isDestroyed: () => false, executeJavaScript: async () => undefined }; }
const payloadOf = (js) => JSON.parse(js.slice(js.indexOf("(") + 1, js.lastIndexOf(")")));
const rcOf = (metrics, scopes, intervals, details) => ({ proto: 2, metrics, scopes, intervals: intervals || {}, details: details === true });
async function enableLog(sb, patch) {
  await sb.handleResmonRequest(Object.assign({ action: "resmon-log-config", enabled: true, budgetMB: 20, retentionDays: 14 }, patch), { id: 1, isDestroyed: () => false });
}

/* ---------- V2 多窗需求合并（unionRc 并集覆盖残留） ---------- */
test("union merge: metrics/scopes union, min intervals, details or", async () => {
  const { sb } = makeSandbox();
  const w1 = makeWc(1), w2 = makeWc(2);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 5000, rc: rcOf(["cpu", "memory"], ["system"], { cpu: 5000, net: 4000 }) } }, w1);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 2000, rc: rcOf(["cpu", "storage"], ["system", "electron"], { cpu: 3000, net: 6000 }, true) } }, w2);
  const merged = sb.sysmonClient.applyConfigArgs.at(-1)[0];
  assert.deepEqual(merged.rc.metrics, ["cpu", "memory", "storage"]);
  assert.deepEqual(merged.rc.scopes, ["system", "electron"]);
  assert.equal(merged.rc.intervals.cpu, 3000, "intervals 每组取最小");
  assert.equal(merged.rc.intervals.net, 4000, "intervals 每组取最小");
  assert.equal(merged.rc.details, true, "details 取或");
});

test("union merge: nobody negotiated proto 2 leaves merged.rc explicitly null", () => {
  const { sb } = makeSandbox();
  const w1 = makeWc(1), w2 = makeWc(2);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 5000 } }, w1);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 2000, rc: { proto: 1 } } }, w2);   // proto 非 2：整块忽略
  const merged = sb.sysmonClient.applyConfigArgs.at(-1)[0];
  assert.equal(merged.rc, null, "无人协商时并集为 null，不得残留最后窗口的需求");
});

test("old sampler without unionRc export keeps carried-over last-window rc (guard)", () => {
  const { sb } = makeSandbox({ mod: { createSysmonClient: (o) => stubClient(o) } });
  const w1 = makeWc(1), w2 = makeWc(2);
  const rcRef = rcOf(["cpu"], ["system"]);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 5000 } }, w1);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 2000, rc: rcRef } }, w2);
  const merged = sb.sysmonClient.applyConfigArgs.at(-1)[0];
  assert.equal(merged.rc, rcRef, "热模块缺席/旧版：保持原合并结果不改");
});

test("missing sampler module also keeps the original merge result", () => {
  const { sb } = makeSandbox({ modMissing: true });
  const w1 = makeWc(1);
  const rcRef = rcOf(["cpu"], ["system"]);
  sb.handleSysmonRequest({ want: true, cfg: { intervalMs: 5000, rc: rcRef } }, w1);
  assert.equal(sb.sysmonClient, null, "采样器缺席不建实例");
  assert.equal(sb.sysmonSubMeta.cfg.rc, rcRef, "留档 cfg 携带 rc，热换重建回放后由 applyConfig 归一");
});

/* ---------- 按窗协商下发 ---------- */
test("per-window negotiation: proto 1 window never receives v2, proto 2 does", () => {
  const w1 = makeWc(1), w2 = makeWc(2);
  const pushes1 = [], pushes2 = [];
  w1.executeJavaScript = async (js) => { pushes1.push(js); };
  w2.executeJavaScript = async (js) => { pushes2.push(js); };
  const { sb } = makeSandbox({ webContentsList: [w1, w2] });
  const client = sb.createSysmonClientInstance();
  sb.handleSysmonRequest({ want: true, cfg: { rc: rcOf(["cpu"], ["system"]) } }, w1);
  sb.handleSysmonRequest({ want: true, cfg: {} }, w2);
  assert.equal(sb.sysmonRcProto.get(1), 2);
  assert.equal(sb.sysmonRcProto.get(2), 1);
  const frame = { v: 1, ts: 1, cpu: { state: "ok", pct: 1 }, mem: {}, disk: { vols: [] }, v2: { v: 2, gen: 1, seq: 1, ts: 1, s: {} } };
  client.onFrame(frame);
  assert.equal(pushes1.length, 1);
  assert.equal(pushes2.length, 1);
  assert.equal(payloadOf(pushes1[0]).v2.v, 2, "proto:2 窗口收完整帧");
  assert.equal(payloadOf(pushes2[0]).v2, undefined, "proto!==2 窗口收剥掉 v2 的 V1 信封");
  assert.equal(payloadOf(pushes2[0]).v, 1);
  assert.equal(payloadOf(pushes2[0]).cpu.pct, 1, "V1 字段原样保留");
});

test("per-window negotiation follows the latest cfg.rc.proto per window", () => {
  const w1 = makeWc(1);
  const pushes = [];
  w1.executeJavaScript = async (js) => { pushes.push(js); };
  const { sb } = makeSandbox({ webContentsList: [w1] });
  const client = sb.createSysmonClientInstance();
  sb.handleSysmonRequest({ want: true, cfg: { rc: rcOf(["cpu"], ["system"]) } }, w1);
  sb.handleSysmonRequest({ want: true, cfg: {} }, w1);   // 最新一次请求未协商 → 降回 V1 下发
  assert.equal(sb.sysmonRcProto.get(1), 1);
  client.onFrame({ v: 1, ts: 1, cpu: {}, mem: {}, disk: {}, v2: { v: 2, gen: 1, seq: 1, ts: 1, s: {} } });
  assert.equal(payloadOf(pushes[0]).v2, undefined);
});

test("unsubscribe and window teardown clear the negotiation record", () => {
  const { sb } = makeSandbox();
  const w1 = makeWc(1);
  sb.handleSysmonRequest({ want: true, cfg: { rc: rcOf(["cpu"], ["system"]) } }, w1);
  assert.equal(sb.sysmonRcProto.has(1), true);
  sb.handleSysmonRequest({ want: false }, w1);
  assert.equal(sb.sysmonRcProto.has(1), false, "退订同步清理协商记录");
});

test("dead-window sweep drops the negotiation record of dead windows", () => {
  const sb = {
    sysmonSubs: new Map([[1, true], [2, true]]),
    sysmonConfigs: new Map(), sysmonPaths: new Map(),
    sysmonRcProto: new Map([[1, 2], [2, 1]]),
    sysmonSyncSubscribed: () => { },
  };
  vm.runInNewContext(CLEANUP_SLICE, sb);
  sb.pruneSysmonWindows(new Set([2]));
  assert.equal(sb.sysmonRcProto.has(1), false);
  assert.equal(sb.sysmonRcProto.get(2), 1, "存活窗口的协商记录保留");
});

test("window teardown drops the negotiation record", () => {
  const sb = {
    sysmonSubs: new Map([[3, true]]), sysmonConfigs: new Map([[3, {}]]), sysmonPaths: new Map([[3, []]]),
    sysmonRcProto: new Map([[3, 2]]),
    sysmonSyncSubscribed: () => { },
  };
  vm.runInNewContext(CLEANUP_SLICE, sb);
  sb.forgetSysmonWindow(3);
  assert.equal(sb.sysmonRcProto.has(3), false);
});

test("frames stop for stripped windows after sole subscriber unsubscribes", () => {
  const w1 = makeWc(1);
  const pushes = [];
  w1.executeJavaScript = async (js) => { pushes.push(js); };
  const { sb } = makeSandbox({ webContentsList: [w1] });
  const client = sb.createSysmonClientInstance();
  sb.handleSysmonRequest({ want: true, cfg: {} }, w1);
  sb.handleSysmonRequest({ want: false }, w1);
  client.onFrame({ v: 1, ts: 2, cpu: {}, mem: {}, disk: {}, v2: { v: 2, gen: 1, seq: 1, ts: 1, s: {} } });
  assert.equal(pushes.length, 0);
});

/* ---------- 诊断日志：配置 / 追加 / 脱敏 / 轮转 ---------- */
test("resmon-log-config validates fields and keeps state untouched on rejection", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-log-config", enabled: "yes", budgetMB: 50, retentionDays: 14 }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-log-config", enabled: true, budgetMB: 30, retentionDays: 14 }, makeWc(1));   // 预算不在白名单
  await sb.handleResmonRequest({ action: "resmon-log-config", enabled: true, budgetMB: 50, retentionDays: 0 }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-log-config", enabled: true, budgetMB: 50, retentionDays: 31 }, makeWc(1));
  assert.equal(deliveries.filter((d) => d.result.ok === false).length, 4);
  await sb.handleResmonRequest({ action: "resmon-log-status" }, makeWc(1));
  assert.deepEqual(deliveries.at(-1).result, { ok: true, enabled: false, bytes: 0, files: 0, dropped: 0, budgetMB: 50, retentionDays: 14 }, "非法配置零副作用，默认值未变");
  assert.equal(fs.existsSync("/rt/resmon-log"), false, "配置被拒不建目录");
});

test("resmon-log-append rejects when disabled and when input is malformed (zero side effects)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["hello"] }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, false, "未启用拒写");
  assert.match(deliveries.at(-1).result.error, /disabled/);
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: "not-array" }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: [] }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: Array.from({ length: 51 }, () => "x") }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["x".repeat(513)] }, makeWc(1));
  assert.equal(deliveries.filter((d) => d.result.ok === false).length, 5);
  assert.equal(fs.existsSync("/rt/resmon-log"), false, "非法入参不落任何副作用");
});

test("resmon-log-append sanitizes lines: dirty dropped, absolute paths replaced (m-4)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await enableLog(sb);
  const lines = [
    "hello world 123",
    "visit https://example.com",
    "see http://intranet",
    "Bearer abc",
    "path /Users/alice/x",
    "path /home/bob",
    "C:\\Users\\bob",
    "my token here",
    "api_key=zz",
    "top secret",
    "broken\nline",
  ];
  await sb.handleResmonRequest({ action: "resmon-log-append", lines }, makeWc(1));
  assert.deepEqual(deliveries.at(-1).result, { ok: true, written: 4, dropped: 7 });
  const content = fs.readFileSync("/rt/resmon-log/resmon-" + localDay(sb) + ".jsonl", "utf8");
  assert.equal(content, "hello world 123\npath <path>\npath <path>\n<path>\n", "控制字符/URL/凭据整行丢弃，绝对路径替换占位符");
});

test("resmon-log-append redacts every absolute path form to the placeholder (m-4)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await enableLog(sb);
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: [
    "cfg /Users/alice/notes.txt end",
    "see /home/bob/x",
    "sys /private/var/log/x",
    "win C:\\Users\\bob\\x",
    "win2 C:/Users/bob/x",
    "furl file:///C:/Users/d/e.txt end",
    "unc \\\\srv\\share\\file.txt",
    "home ~/.zcode/cli/db.sqlite",
    "tilde2 ~\\work\\foo\\bar.db end",
    "gen /relative/only",
    "tmp /tmp/zusage-x/report.txt",
    "vol /Volumes/Data/Users/carol/proj/a.ts:12",
    "存储（/Volumes/Data/Users/carol/db.sqlite）完成",
    "之后：/opt/homebrew/bin/node",
    "收尾，/tmp/zusage-x/y.log",
    "opt=/opt/homebrew/bin/node",
    "json {\"db\":\"/var/folders/ab/_/T/x/y.sqlite\"}",
    "plain text",
    "and/or",
    "I/O",
    "读/写",
    "ratio 12/5",
    "A / B",
    "sp /Users/a b/App Support/ZCode/logs/x.log end",
    "win C:\\Users\\a b\\App Data\\x.log end",
    "prose /Users/alice then the app crashed",
  ] }, makeWc(1));
  assert.deepEqual(deliveries.at(-1).result, { ok: true, written: 26, dropped: 0 });
  const rows = fs.readFileSync("/rt/resmon-log/resmon-" + localDay(sb) + ".jsonl", "utf8").split("\n");
  assert.deepEqual(rows.slice(0, 26), [
    "cfg <path> end",
    "see <path>",
    "sys <path>",
    "win <path>",
    "win2 <path>",
    "furl file:<path>:<path> end",   // 盘符 \b 后 file: 词尾不再被吞；file:// 链接本就由渲染层先行替换，主进程兜底按多删方向双段替换
    "unc <path>",
    "home <path>",
    "tilde2 <path> end",
    "gen <path>",
    "tmp <path>",
    "vol <path>:12",
    "存储（<path>）完成",
    "之后：<path>",
    "收尾，<path>",
    "opt=<path>",
    "json {\"db\":\"<path>\"}",
    "plain text",
    "and/or",
    "I/O",
    "读/写",
    "ratio 12/5",
    "A / B",
    "sp <path> end",
    "win <path> end",
    "prose <path> then the app crashed",
  ], "绝对路径形态逐一替换（含 ~\\ 反斜杠形态与 file:/// 盘符不误吞词尾）；任意绝对路径（/tmp、/Volumes、/opt、/var）同样替换且边界字符保留；含空格路径整体替换；散文里的斜杠保留");
});

/* review/12 r2：报告目录根守卫与日志清理同款——根是符号链接时不跟随（不写、不删） */
test("symlinked report root: save refuses and sweep skips entirely", async () => {
  const { sb, fs } = makeSandbox();
  fs.addDir("/elsewhere/reports");
  const old = "/elsewhere/reports/resource-report-20200101-000000.txt";
  fs.addFile(old, { size: 5, mtimeMs: Date.now() - 30 * DAY });
  fs.addLink("/rt/resmon-reports", "/elsewhere/reports");
  assert.throws(() => sb.resmonReportSave("report body"), /not a plain directory/);
  sb.resmonReportSweep("/rt/resmon-reports");
  assert.equal(fs.existsSync(old), true, "根目录是符号链接 → 清理整体跳过");
  assert.equal(fs.readdirSync("/elsewhere/reports").some((n) => n.indexOf(".tmp-") === 0), false, "不留临时文件");
});

/* review/12 r2：保存中断（临时文件写完、替换前退出）留下的半成品过龄后随例行清理删掉；新鲜的与不认识的文件不碰 */
test("report sweep removes stale interrupted-save temp files only after they age out", () => {
  const { sb, fs } = makeSandbox();
  fs.addDir("/rt/resmon-reports");
  const stale = "/rt/resmon-reports/.tmp-4242-1700000000000-resource-report-20200101-000000.txt";
  const fresh = "/rt/resmon-reports/.tmp-4242-1700000000001-resource-report-20200101-000000.txt";
  const foreign = "/rt/resmon-reports/.tmp-someone-else.txt";
  const odd = "/rt/resmon-reports/.tmp-4242-1700000000002-notes.txt";
  fs.addFile(stale, { size: 5, mtimeMs: Date.now() - 11 * 60 * 1000 });
  fs.addFile(fresh, { size: 5, mtimeMs: Date.now() - 60 * 1000 });
  fs.addFile(foreign, { size: 5, mtimeMs: Date.now() - 30 * DAY });
  fs.addFile(odd, { size: 5, mtimeMs: Date.now() - 30 * DAY });
  sb.resmonReportSweep("/rt/resmon-reports");
  assert.equal(fs.existsSync(stale), false, "过龄的半成品删掉");
  assert.equal(fs.existsSync(fresh), true, "10 分钟内的不碰（可能另一个实例正在写）");
  assert.equal(fs.existsSync(foreign), true, "不在本插件命名规则内的 .tmp- 文件绝不删");
  assert.equal(fs.existsSync(odd), true, "前缀像但不是报告名的 .tmp- 文件不删");
  // 正常保存不留临时文件，且保存自身触发的清理不误删刚写的报告
  const saved = sb.resmonReportSave("report body");
  assert.equal(fs.readdirSync("/rt/resmon-reports").some((n) => n.indexOf(".tmp-") === 0), true, "只剩那个新鲜临时文件");
  assert.equal(fs.existsSync(saved), true);
});

test("resmon-log-append rotates at 5MB per file", async () => {
  const { sb, fs } = makeSandbox();
  await enableLog(sb);
  const day = localDay(sb);
  fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl", { size: 5 * 1024 * 1024, mtimeMs: Date.now() - DAY });
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["next segment"] }, makeWc(1));
  const rotated = fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.1", "utf8");
  assert.equal(rotated, "next segment\n");
  assert.equal(fs.lstatSync("/rt/resmon-log/resmon-" + day + ".jsonl").size, 5 * 1024 * 1024, "满文件原样保留");
});

/* ---------- 诊断日志：预算 / 保留清理（六条纪律） ---------- */
test("budget sweep deletes only whitelisted oldest files until under budget", async () => {
  const { sb, fs } = makeSandbox();
  const day = localDay(sb);
  const old = Date.now() - 2 * 60 * 60 * 1000;
  for (let i = 1; i <= 5; i++) fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl." + i, { size: 5 * 1024 * 1024, mtimeMs: old + i * 1000 });
  await enableLog(sb, { budgetMB: 20 });
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["trigger sweep"] }, makeWc(1));   // 首次 append 触发预算清理
  assert.equal(fs.existsSync("/rt/resmon-log/resmon-" + day + ".jsonl.1"), false, "最旧的 5MB 被删");
  for (let i = 2; i <= 5; i++) assert.equal(fs.existsSync("/rt/resmon-log/resmon-" + day + ".jsonl." + i), true, "删到预算内即停（20MB）");
});

test("retention deletes expired files; files written within 10 minutes survive", async () => {
  const { sb, fs } = makeSandbox();
  const stale = Date.now() - 30 * DAY;
  fs.addFile("/rt/resmon-log/resmon-20200101.jsonl", { size: 100, mtimeMs: stale });                       // 过期 + 老 mtime → 删
  fs.addFile("/rt/resmon-log/resmon-20200102.jsonl", { size: 100, mtimeMs: Date.now() - 5 * 60 * 1000 });  // 过期但 10 分钟内 → 留
  fs.addFile("/rt/resmon-log/resmon-19990101.jsonl", { size: 100, mtimeMs: stale });                       // 伪日期非白名单 → 留
  fs.addFile("/rt/resmon-log/db.sqlite", { size: 1024, mtimeMs: stale });                                  // 宿主 DB 样例 → 绝不删
  fs.addFile("/rt/resmon-log/observe-7.jsonl", { size: 64, mtimeMs: stale });                              // 其它插件日志样例 → 绝不删
  fs.addFile("/rt/resmon-log/plugin-runtime.json", { size: 32, mtimeMs: stale });                          // 运行文件样例 → 绝不删
  await enableLog(sb, { retentionDays: 14 });
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["trigger sweep"] }, makeWc(1));
  assert.equal(fs.existsSync("/rt/resmon-log/resmon-20200101.jsonl"), false, "超保留期的白名单文件被删");
  assert.equal(fs.existsSync("/rt/resmon-log/resmon-20200102.jsonl"), true, "mtime 距今 < 10 分钟不删");
  for (const keep of ["resmon-19990101.jsonl", "db.sqlite", "observe-7.jsonl", "plugin-runtime.json"]) {
    assert.equal(fs.existsSync("/rt/resmon-log/" + keep), true, keep + " 必须存活（白名单外绝不删）");
  }
});

test("symlinked log root: sweep skips entirely", async () => {
  const { sb, fs } = makeSandbox();
  fs.addDir("/elsewhere/logs");
  fs.addFile("/elsewhere/logs/resmon-20200101.jsonl", { size: 100, mtimeMs: Date.now() - 30 * DAY });
  fs.addLink("/rt/resmon-log", "/elsewhere/logs");
  await enableLog(sb);
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["trigger sweep"] }, makeWc(1));
  assert.equal(fs.existsSync("/elsewhere/logs/resmon-20200101.jsonl"), true, "根目录是符号链接 → 整体跳过");
});

test("active log file survives even when oldest and over budget", async () => {
  const { sb, fs } = makeSandbox();
  const day = localDay(sb);
  fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl", { size: 1024, mtimeMs: Date.now() - 3 * 60 * 60 * 1000 });   // 追加目标：mtime 保持夹具旧值
  await enableLog(sb, { budgetMB: 20 });
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["into seeded base"] }, makeWc(1));
  // 追加后人为把活动文件撑大（模拟统计竞窗）：它是最旧且总超额，但活动文件守卫必须保护它
  const base = fs.files.get(fs.P("/rt/resmon-log/resmon-" + day + ".jsonl"));
  base.size = 25 * 1024 * 1024;
  fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl.1", { size: 25 * 1024 * 1024, mtimeMs: Date.now() - 2 * 60 * 60 * 1000 });
  sb.resmonLogSweep(Date.now() + RESMON_LOG_SWEEP_MS + 1000);   // append 触发过一次清理，须越过 60s 节流
  assert.equal(fs.existsSync("/rt/resmon-log/resmon-" + day + ".jsonl"), true, "活动文件永不删");
  assert.equal(fs.existsSync("/rt/resmon-log/resmon-" + day + ".jsonl.1"), false, "非活动的超额文件被删");
});

/* ---------- 报告落盘 ---------- */
test("resmon-report-save writes a fixed-name file and rejects invalid text", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-report-save", text: 42 }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "x".repeat(256 * 1024 + 1) }, makeWc(1));
  assert.equal(deliveries.filter((d) => d.result.ok === false).length, 2);
  assert.equal(fs.existsSync("/rt/resmon-reports"), false, "非法入参不建目录");

  await sb.handleResmonRequest({ action: "resmon-report-save", text: "report body" }, makeWc(1));
  const first = deliveries.at(-1).result;
  assert.equal(first.ok, true);
  assert.match(String(first.path).replace(/^.*[\\/]/, ""), /^resource-report-\d{8}-\d{6}\.txt$/, "文件名固定格式");
  assert.equal(fs.readFileSync(String(first.path), "utf8"), "report body");
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "second body" }, makeWc(1));
  const second = deliveries.at(-1).result;
  assert.equal(second.ok, true);
  assert.notEqual(first.path, second.path, "同名冲突自动加序号");
  assert.equal(fs.existsSync(String(first.path)), true);
  assert.equal(fs.existsSync(String(second.path)), true);
  assert.equal(fs.readdirSync("/rt/resmon-reports").filter((n) => n.startsWith(".tmp-")).length, 0, "不留临时文件");
});

test("resmon-report-save 落盘前过主进程脱敏（渲染端单层兜底补强，2026-11-30 审查）", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "sec C:\\Users\\bob\\x and tilde ~\\work\\a.txt and unc \\\\srv\\s\\f.txt end" }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.equal(r.ok, true);
  const saved = fs.readFileSync(String(r.path), "utf8");
  assert.equal(saved, "sec <path> and tilde <path> and unc <path> end", "Windows 绝对路径 / ~\\ 反斜杠 / UNC 形态落盘前替换为占位符");
});

test("resmonReportSave 字节门落在脱敏后的字节上（跨限文本，2026-11-30 审查 m-3）", () => {
  const { sb, fs } = makeSandbox();
  const LIMIT = 2 * 1024 * 1024;   // RESMON_REPORT_MAX_BYTES（内部门；handleResmonRequest 另有 256KB 原文入参门在先）
  /* 原文 LIMIT-2 过门；末尾 " /a"（3B，任意绝对路径分支最短形）脱敏成 "<path>"（6B）后
   * LIMIT+2 超限——门必须落在实际写盘的 clean 字节上，挪回原文则本用例必红。 */
  const text = "z".repeat(LIMIT - 5) + " /a";
  assert.throws(() => sb.resmonReportSave(text), /report too large/);
  assert.equal(fs.existsSync("/rt/resmon-reports"), false, "脱敏后超限：不建目录不落盘");
});

/* ---------- 外部 lagfix 只读检测（未知项 null，绝不当 false） ---------- */
test("resmon-lagfix-scan: clean machine → all false except missing asar = null", async () => {
  const { sb, deliveries } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.equal(r.ok, true);
  assert.equal(r.installed, false);
  assert.equal(r.pending, false);
  assert.equal(r.optout, false);
  assert.equal(r.asarMarked, null, "读不到的项为 null（未知），不得当 false");
});

test("resmon-lagfix-scan: registry hit, runtime main, pending tmp/lock and optout are detected", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  fs.addDir("/home-test/.zcode/cli/plugins");
  fs.addFile("/home-test/.zcode/cli/plugins/installed_plugins.json", { data: JSON.stringify({ plugins: [{ id: "zcode-lagfix@0.3.8" }] }) });
  fs.addDir("/home-test/.zcode/zcode-lagfix");
  fs.addFile("/home-test/.zcode/zcode-lagfix/lagfix-main.cjs", { size: 10, mtimeMs: 1 });
  fs.addFile("/home-test/.zcode/zcode-lagfix/app.asar.lagfix.tmp", { size: 10, mtimeMs: 1 });
  fs.addFile("/home-test/.zcode/zcode-lagfix/.lagfix-optout", { size: 0, mtimeMs: 1 });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.equal(r.installed, true);
  assert.equal(r.pending, true);
  assert.equal(r.optout, true);
  // 锁文件也算 pending 信号（ledger §7「外部 pending 文件（app.asar.lagfix.tmp 等）」）
  const fs2 = makeMemFs();
  fs2.addDir("/home-test/.zcode/zcode-lagfix");
  fs2.addFile("/home-test/.zcode/zcode-lagfix/app.asar.lagfix.lock", { size: 0, mtimeMs: 1 });
  const sb2 = makeSandbox({ fs: fs2 });
  await sb2.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(sb2.deliveries.at(-1).result.pending, true, "锁在场 → pending");
});

test("resmon-lagfix-scan: unreadable registry yields installed=null, malformed asar stays null", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  fs.addFile("/home-test/.zcode/cli/plugins/installed_plugins.json", { data: "{not json" });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.equal(r.installed, null, "解析失败 = 未知");
  assert.equal(r.pending, false);
});

test("resmon-lagfix-scan: asar marker found, including across the 1MB chunk boundary", async () => {
  const needle = Buffer.from("lagfix-main.cjs", "utf8");
  const boundaryBuf = Buffer.alloc(1024 * 1024 + needle.length, 0x41);
  needle.copy(boundaryBuf, 1024 * 1024 - 8);   // 骑在 1MB 边界上
  for (const [name, data] of [["plain", Buffer.from("xxlagfix-main.cjsyy", "utf8")], ["boundary", boundaryBuf]]) {
    const fs = makeMemFs();
    fs.addFile("/fake/Resources/app.asar", { data });
    const { sb, deliveries } = makeSandbox({ fs });
    await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
    assert.equal(deliveries.at(-1).result.asarMarked, true, name + " 检出字节串");
  }
  const fs = makeMemFs();
  fs.addFile("/fake/Resources/app.asar", { data: Buffer.alloc(2 * 1024 * 1024, 0x42) });   // 2MB 无标记
  const { sb, deliveries } = makeSandbox({ fs });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.asarMarked, false, "全量扫描无标记 → false");
});

test("resmon-lagfix-scan: Electron 的归档感知 fs 把 app.asar 当目录（EISDIR）时，经 original-fs 读归档本体", async () => {
  /* 真实 Electron 主进程里 fs.stat(app.asar) 报目录、fs.promises.open 报 EISDIR（Electron 45.2.3 实测）；
     旧实现只用 fs → asarMarked 恒 null → 渲染端按「未知=存在」计入冲突门、宿主补丁永远冲突暂停。 */
  const electronFs = makeMemFs();
  electronFs.promises.open = async () => { const e = new Error("EISDIR: illegal operation on a directory"); e.code = "EISDIR"; throw e; };
  for (const [name, data, want] of [["clean", Buffer.alloc(2 * 1024 * 1024, 0x42), false], ["marked", Buffer.from("xxlagfix-main.cjsyy", "utf8"), true]]) {
    const raw = makeMemFs();
    raw.addFile("/fake/Resources/app.asar", { data });
    const h = makeSandbox({ fs: electronFs, originalFs: raw });
    await h.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
    assert.equal(h.deliveries.at(-1).result.asarMarked, want, name + "：经 original-fs 读归档本体得到确定结论");
  }
  /* 没有 original-fs：归档本体读不到 → null=未知，不冒充 false */
  const h2 = makeSandbox({ fs: electronFs });
  await h2.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(h2.deliveries.at(-1).result.asarMarked, null, "归档本体读不到 → 未知");
});

test("resmon-lagfix-scan: 归档身份（路径+大小+mtime）不变时复用上次结论，归档变了才重扫；归档缺失不留缓存", async () => {
  /* 扫一遍要读完整个 asar（真机 384MB ≈ 200ms），而渲染端每 30 秒请求一次——身份不变就不再读 */
  const fs = makeMemFs();
  fs.addFile("/fake/Resources/app.asar", { data: Buffer.alloc(2 * 1024 * 1024, 0x42) });
  let reads = 0;
  const rawOpen = fs.promises.open;
  fs.promises.open = async (p) => { const h = await rawOpen(p); const r = h.read; h.read = function () { reads++; return r.apply(this, arguments); }; return h; };
  const { sb, deliveries } = makeSandbox({ fs });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.asarMarked, false);
  assert.equal(deliveries.at(-1).result.asarCached, false, "第一次真的扫了");
  assert.ok(reads >= 2, "2MB 归档按 1MB 分块读完");
  const readsAfterFirst = reads;
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(reads, readsAfterFirst, "归档没变：不再读归档");
  assert.equal(deliveries.at(-1).result.asarCached, true, "复用缓存");
  assert.equal(deliveries.at(-1).result.asarMarked, false);
  // 归档被改写（外部工具装了 lagfix）：大小变了 → 重扫，结论更新
  fs.addFile("/fake/Resources/app.asar", { data: Buffer.concat([Buffer.alloc(1024 * 1024 + 100, 0x41), Buffer.from("lagfix-main.cjs", "utf8"), Buffer.alloc(4096, 0x43)]) });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.ok(reads > readsAfterFirst, "归档变了：重扫");
  assert.equal(deliveries.at(-1).result.asarCached, false);
  assert.equal(deliveries.at(-1).result.asarMarked, true, "新结论");
  // 同样大小、不同 mtime（原地改写，外部工具装 lagfix 就是这种）也要重扫
  let mtime = 1000;
  const fs3 = makeMemFs();
  const sameSize = Buffer.alloc(2 * 1024 * 1024, 0x42);
  fs3.addFile("/fake/Resources/app.asar", { data: sameSize });
  let reads3 = 0;
  const rawOpen3 = fs3.promises.open;
  fs3.promises.open = async (p) => { const h = await rawOpen3(p); const r = h.read; h.read = function () { reads3++; return r.apply(this, arguments); }; h.stat = async () => ({ isFile: () => true, size: sameSize.length, mtimeMs: mtime }); return h; };
  const h3 = makeSandbox({ fs: fs3 });
  await h3.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(h3.deliveries.at(-1).result.asarMarked, false);
  const afterFirst = reads3;
  await h3.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(reads3, afterFirst, "同大小同 mtime：不重读");
  const rewritten = Buffer.alloc(2 * 1024 * 1024, 0x42); Buffer.from("lagfix-main.cjs", "utf8").copy(rewritten, 1536 * 1024 - 5);   // 同大小、含标记、骑在 1MB 边界外
  fs3.addFile("/fake/Resources/app.asar", { data: rewritten });
  mtime = 2000;
  await h3.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.ok(reads3 > afterFirst, "同大小但 mtime 变了：重扫");
  assert.equal(h3.deliveries.at(-1).result.asarMarked, true);
  // 归档缺失（null）不留缓存：归档出现后下次就扫得出
  const fs2 = makeMemFs();
  const h2 = makeSandbox({ fs: fs2 });
  await h2.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(h2.deliveries.at(-1).result.asarMarked, null);
  assert.equal(h2.deliveries.at(-1).result.asarCached, false);
  fs2.addFile("/fake/Resources/app.asar", { data: Buffer.from("xlagfix-main.cjsy", "utf8") });
  await h2.sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(h2.deliveries.at(-1).result.asarMarked, true, "归档出现后扫得出");
});

/* ---------- lagfix settings 只读迁移 ---------- */
test("resmon-migrate-read: validates source, reads once, never writes", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-migrate-read", source: "other" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, false, "source 白名单外拒绝");
  const settingsPath = "/home-test/.zcode/zcode-lagfix/settings.json";
  fs.addFile(settingsPath, { data: JSON.stringify({ v: "lagfix.settings.v1", logMaxMB: 50 }), mtimeMs: 12345 });
  await sb.handleResmonRequest({ action: "resmon-migrate-read", source: "lagfix-settings" }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.equal(r.ok, true);
  assert.equal(r.settings.logMaxMB, 50);
  assert.equal(fs.readFileSync(settingsPath, "utf8"), JSON.stringify({ v: "lagfix.settings.v1", logMaxMB: 50 }), "文件内容不变");
  assert.equal(fs.mutations.filter((m) => m[0] !== "mkdir" && m[1] === fs.P(settingsPath)).length, 0, "对 settings.json 零写操作");
  const sbMissing = makeSandbox();
  await sbMissing.sb.handleResmonRequest({ action: "resmon-migrate-read", source: "lagfix-settings" }, makeWc(1));
  assert.equal(sbMissing.deliveries.at(-1).result.ok, false, "settings 缺失 → ok:false");
  const fs2 = makeMemFs();
  fs2.addFile(settingsPath, { data: "{broken", mtimeMs: 1 });
  const sb2 = makeSandbox({ fs: fs2 });
  await sb2.sb.handleResmonRequest({ action: "resmon-migrate-read", source: "lagfix-settings" }, makeWc(1));
  assert.equal(sb2.deliveries.at(-1).result.ok, false, "JSON 解析失败 → ok:false");
  const fs3 = makeMemFs();
  fs3.addFile(settingsPath, { size: 64 * 1024 + 1, mtimeMs: 1 });
  const sb3 = makeSandbox({ fs: fs3 });
  await sb3.sb.handleResmonRequest({ action: "resmon-migrate-read", source: "lagfix-settings" }, makeWc(1));
  assert.equal(sb3.deliveries.at(-1).result.ok, false, "超过 64KB 拒读");
});

/* ---------- caps / probe / 信任门 / 未知动作 ---------- */
test("resmon-caps reports sampler capabilities and log status; unavailable sampler fails closed", async () => {
  const { sb, deliveries } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-caps" }, makeWc(1));   // 采样器未建
  assert.equal(deliveries.at(-1).result.ok, false);
  const sb2 = makeSandbox();
  sb2.sb.createSysmonClientInstance();
  await sb2.sb.handleResmonRequest({ action: "resmon-caps" }, makeWc(1));
  const r = sb2.deliveries.at(-1).result;
  assert.equal(r.ok, true);
  assert.deepEqual(r.caps, { "cpu:system": "available" }, "本用例的采样器是夹具替身；真实 caps 不随订阅收窄由 sysmon-client.test.cjs 锁");
  assert.equal(r.log.enabled, false);
});

test("resmon-probe is windows-only and never invokes execFile elsewhere", async () => {
  const { sb, deliveries, execCalls } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  assert.deepEqual(deliveries.at(-1).result, { ok: false, error: "windows-only" });
  assert.equal(execCalls.length, 0);
});

test("resmon-probe validates timeoutMs on win32 before spawning anything", async () => {
  const { sb, deliveries, execCalls } = makeSandbox({ process: { platform: "win32" } });
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: "fast" }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 99999 }, makeWc(1));
  for (const ms of [10, 49.9]) {   // 下限 50ms：太短的探针测不出消息泵时延
    await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: ms }, makeWc(1));
    assert.equal(deliveries.at(-1).result.error, "invalid timeoutMs", ms + "ms：拒绝原因是参数非法（不是后面的 no window handle）");
  }
  assert.equal(deliveries.filter((d) => d.result.ok === false).length, 4);
  assert.equal(execCalls.length, 0, "非法入参零副作用");
});

test("resmon-probe runs the WM_NULL probe against the main window handle on win32", async () => {
  const handle = Buffer.alloc(8);
  handle.writeUInt32LE(0x12345678, 0);
  const { sb, deliveries, execCalls } = makeSandbox({
    process: { platform: "win32" },
    browserWindow: { getAllWindows: () => [{ getNativeWindowHandle: () => handle }] },
    execFile: (file, args, options, cb) => { setTimeout(() => cb(null, "12,14,10\n"), 0); },
  });
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.equal(r.ok, true);
  assert.equal(r.p50Ms, 12);
  assert.equal(r.maxMs, 14);
  assert.deepEqual(Array.from(r.samples), [12, 14, 10], "samples 数组逐值相等（跨 VM 域先落回本域）");
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].file, "powershell.exe");
  assert.match(execCalls[0].args.join(" "), /305419896/, "命令里带主窗口句柄（十进制）");
  assert.ok(optionsHaveTimeout(execCalls[0].options), "有总超时兜底");
});

test("resmon-probe bit31 句柄按符号扩展传递（int32 语义），4 字节句柄 Buffer 也可用", async () => {
  /* USER 句柄的 64 位形式是符号扩展的 32 位值（微软 IPC 文档）：bit31=1 的句柄若按 readUInt32LE
   * 零扩展拼成 0x0000000080001234，SendMessageTimeout 立即失败且探针仍 ok:true 上报假 0ms 样本。 */
  const handle = Buffer.alloc(8);
  handle.writeInt32LE(-2147478988, 0);   // 0x80001234 的符号扩展形
  const { sb, deliveries, execCalls } = makeSandbox({
    process: { platform: "win32" },
    browserWindow: { getAllWindows: () => [{ getNativeWindowHandle: () => handle }] },
    execFile: (file, args, options, cb) => { setTimeout(() => cb(null, "9\n"), 0); },
  });
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 100 }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, true);
  assert.equal(execCalls.length, 1);
  assert.ok(execCalls[0].args.join(" ").indexOf("-2147478988") >= 0, "bit31 句柄必须是符号扩展十进制（负数），不是零扩展的 2147488308");
  assert.ok(execCalls[0].args.join(" ").indexOf("2147488308") < 0, "零扩展形不得出现");
  const handle4 = Buffer.alloc(4);
  handle4.writeUInt32LE(0x12345678, 0);
  const sb4 = makeSandbox({
    process: { platform: "win32" },
    browserWindow: { getAllWindows: () => [{ getNativeWindowHandle: () => handle4 }] },
    execFile: (file, args, options, cb) => { setTimeout(() => cb(null, "9\n"), 0); },
  });
  await sb4.sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 100 }, makeWc(1));
  assert.equal(sb4.deliveries.at(-1).result.ok, true, "4 字节句柄 Buffer（32 位进程形态）同样可用");
});

test("resmon-probe 探针测的是发起窗自己的泵（fromWebContents 命中时不回退首窗）", async () => {
  const handleA = Buffer.alloc(8), handleB = Buffer.alloc(8);
  handleA.writeUInt32LE(0x11111111, 0);
  handleB.writeUInt32LE(0x22222222, 0);
  const winA = { getNativeWindowHandle: () => handleA };
  const winB = { getNativeWindowHandle: () => handleB };
  const sb2 = makeSandbox({
    process: { platform: "win32" },
    browserWindow: { getAllWindows: () => [winA, winB], fromWebContents: (wc) => (wc && wc.id === 1 ? winB : winA) },
    execFile: (file, args, options, cb) => { setTimeout(() => cb(null, "9\n"), 0); },
  });
  await sb2.sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 100 }, makeWc(1));
  assert.equal(sb2.deliveries.at(-1).result.ok, true);
  const script = sb2.execCalls[0].args.join(" ");
  assert.ok(script.indexOf("572662306") >= 0, "句柄取发起窗（wc.id=1 → winB 0x22222222）");
  assert.ok(script.indexOf("286331153") < 0, "不得回退到首窗 winA 0x11111111");
});

test("resmon-probe percentile helper is nearest-rank and safe on empty input", () => {
  const { sb } = makeSandbox();
  assert.equal(sb.resmonProbePercentile([], 50), 0);
  assert.equal(sb.resmonProbePercentile([5, 1, 9, 3], 50), 3);
  assert.equal(sb.resmonProbePercentile([5, 1, 9, 3], 100), 9);
});

test("untrusted sender gets no reply and no side effects", async () => {
  const { sb, deliveries, fs } = makeSandbox({ trust: false });
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "hi" }, makeWc(1));
  assert.equal(deliveries.length, 0);
  assert.equal(fs.existsSync("/rt/resmon-reports"), false);
});

test("unknown resmon-* action replies ok:false without side effects", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  await sb.handleResmonRequest({ action: "resmon-unknown" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, false);
  assert.match(deliveries.at(-1).result.error, /unknown resmon action/);
  assert.equal(fs.existsSync("/rt/resmon-log"), false);
});
function optionsHaveTimeout(options) { return options && typeof options.timeout === "number" && options.timeout > 0; }

/* ---------- serve 常驻子进程登记 ---------- */
/* 全面热更新 3.0（S4 预热换新）给常驻域加了一组域级状态（domain-stats-pump.cjs 顶部声明，切片起点之前）：startResident →
   spawnResident 会读写纪元与候选账，沙箱按接缝给初值——这里只验 resmon 登记，不验换新本身（那在 tests/stats-pump-hot3.test.cjs） */
const SERVE_STATE = { pyCand: null, pyCandFail: 0, pyCandBackoff: 1000, PY_CAND_TRIES: 3, pyEpochSeq: 0, pyLastRequest: null,
  pyClosure: null, pyClosureStamps: null, PY_CLOSURE_DEFAULT: ["zusage.py", "token_pricing.py"] };
test("serve resident process is tracked at spawn and untracked at finish", () => {
  const tracked = [], untracked = [];
  const relay = { track: (proc, meta) => tracked.push([proc, meta]), untrack: (pid) => untracked.push(pid) };
  const proc = { pid: 4242, handlers: {}, on(ev, fn) { this.handlers[ev] = fn; }, stdin: { on() { } }, stdout: { on() { } }, stderr: { on() { } }, kill() { } };
  const spawnCalls = [];
  const sb = {
    pyRes: null, pyFail: 99, pyBackoff: 1000, draining: false, disposed: false, slotRestart: {}, slotIdle: {}, cancelSlot() {}, armSlot() {}, ...SERVE_STATE,
    residentAllowed: () => true,
    readCfgCached: () => ({ python_path: "python3" }),
    pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }),
    spawn: (cmd, args, opts) => { spawnCalls.push([cmd, args, opts]); return proc; },
    ZUSAGE: "zusage.py", LOG: () => { }, armResidentIdle: () => { },
    warmPyc: () => { },   // issue #926 T2：字节码预热在切片起点之前定义，沙箱里按接缝给空实现（这里只验 resmon 登记）
    setTimeout, clearTimeout, Date,
  };
  sb.__zusageResmon = relay;
  vm.runInNewContext(SERVE_SLICE, sb);
  sb.startResident();
  assert.equal(spawnCalls.length, 1);
  /* 内核以模块方式启动（2026-12-12）：python -B -m zusage，工作目录＝内核所在目录。脚本方式 python zusage.py 对主脚本
     从不用字节码缓存、每次现场编译 1.9 万行（加载峰值 102MB）；模块方式读部署时刷新的缓存（29MB）；-B 不让解释器
     自己写缓存（那种按时间戳校验，同秒同长的重新部署后会跑旧字节码）。 */
  assert.deepEqual(spawnCalls[0][1].slice(0, 4), ["-B", "-m", "zusage", "serve"], "常驻服务：模块方式启动、带 -B");
  assert.equal(spawnCalls[0][2] && spawnCalls[0][2].cwd, ".", "内核路径不带目录 → 工作目录就是当前目录");
  assert.equal(tracked.length, 1, "spawn 成功即登记");
  assert.equal(tracked[0][0], proc);
  assert.equal(tracked[0][1].id, "serve");
  proc.handlers.close();
  assert.deepEqual(untracked, [4242], "退出/收尾解除登记");
});

test("serve track wiring is a zero-overhead passthrough without the relay", () => {
  const proc = { pid: 7, handlers: {}, on(ev, fn) { this.handlers[ev] = fn; }, stdin: { on() { } }, stdout: { on() { } }, stderr: { on() { } }, kill() { } };
  const sb = {
    pyRes: null, pyFail: 99, pyBackoff: 1000, draining: false, disposed: false, slotRestart: {}, slotIdle: {}, cancelSlot() {}, armSlot() {}, ...SERVE_STATE,
    residentAllowed: () => true,
    readCfgCached: () => ({ python_path: "python3" }),
    pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }),
    spawn: () => proc,
    ZUSAGE: "zusage.py", LOG: () => { }, armResidentIdle: () => { },
    warmPyc: () => { },   // issue #926 T2：字节码预热在切片起点之前定义，沙箱里按接缝给空实现（这里只验 resmon 登记）
    setTimeout, clearTimeout, Date,
  };
  vm.runInNewContext(SERVE_SLICE, sb);
  sb.startResident();   // __zusageResmon 未部署：守卫直通，不抛不登记
  proc.handlers.close();
});

/* ---------- 报告保存：wx（O_EXCL）防线与保留策略（review 04 测试缺口 / m-2） ---------- */
test("resmon-report-save wx temp file: an existing temp is never clobbered, save fails closed", async () => {
  const FIXED = 1700000001234;
  const { sb, deliveries, fs } = makeSandbox({ Date: fixedClock(FIXED) });
  const stamp = sb.resmonTsString(FIXED);
  const fp = "/rt/resmon-reports/resource-report-" + stamp + ".txt";
  const tmp = "/rt/resmon-reports/.tmp-4321-" + FIXED + "-resource-report-" + stamp + ".txt";
  fs.addFile(tmp, { data: "seed-tmp" });
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "body" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, false, "O_EXCL 命中 → 明确失败，绝不覆盖已有临时文件");
  assert.match(deliveries.at(-1).result.error, /report save failed/);
  assert.equal(fs.readFileSync(tmp, "utf8"), "seed-tmp", "已存在的临时文件内容原样保留");
  assert.equal(fs.existsSync(fp), false, "目标文件未被创建");
  assert.equal(fs.mutations.some((m) => m[0] === "rename"), false, "未发生 rename");
});

test("resmon-report-save same time bucket: second save takes a new name, first file intact", async () => {
  const FIXED = 1700000001234;
  const { sb, deliveries, fs } = makeSandbox({ Date: fixedClock(FIXED) });
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "first" }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "second" }, makeWc(1));
  const first = deliveries.at(-2).result, second = deliveries.at(-1).result;
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.ok(String(second.path).endsWith("-2.txt"), "同一时间桶第二份落 -2 序号文件");
  assert.equal(fs.readFileSync(String(first.path), "utf8"), "first", "第一份未被覆盖");
  assert.equal(fs.readFileSync(String(second.path), "utf8"), "second");
});

test("resmon-report-save rejects oversized text before touching the directory (m-2)", () => {
  const { sb, fs } = makeSandbox();
  assert.throws(() => sb.resmonReportSave("x".repeat(2 * 1024 * 1024 + 1)), /report too large/, "函数级 2MB 上限拒写并给出明确错误");
  assert.equal(fs.existsSync("/rt/resmon-reports"), false, "拒写不建目录");
});

test("resmon-report-save keeps at most 20 reports and never touches files outside the naming rule (m-2)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  fs.addDir("/rt/resmon-reports");
  const base = Date.now() - 60 * 1000;
  for (let i = 1; i <= 24; i++) {
    fs.addFile("/rt/resmon-reports/resource-report-20200101-" + String(i).padStart(6, "0") + ".txt", { size: 10, mtimeMs: base + i * 1000 });
  }
  fs.addFile("/rt/resmon-reports/keepme-notes.txt", { size: 5, mtimeMs: base - 99999 });                          // 命名规则外
  fs.addFile("/rt/resmon-reports/resource-report-20200101.txt", { size: 5, mtimeMs: base - 99999 });              // 缺 -HHMMSS：不匹配
  fs.addFile("/rt/resmon-reports/.tmp-1-resource-report-20200101-000000.txt", { size: 5, mtimeMs: base - 99999 }); // 临时文件
  fs.addLink("/rt/resmon-reports/resource-report-20200101-999999.txt", "/elsewhere/x");                            // 符号链接不进清理清单
  await sb.handleResmonRequest({ action: "resmon-report-save", text: "fresh" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, true);
  const re = /^resource-report-\d{8}-\d{6}(-\d+)?\.txt$/;
  const kept = fs.readdirSync("/rt/resmon-reports").filter((n) => re.test(n) && !fs.lstatSync("/rt/resmon-reports/" + n).isSymbolicLink());
  assert.equal(kept.length, 20, "保留最近 20 份（含本次新文件）");
  for (let i = 1; i <= 5; i++) assert.equal(fs.existsSync("/rt/resmon-reports/resource-report-20200101-" + String(i).padStart(6, "0") + ".txt"), false, "mtime 最旧的 5 份被清");
  for (const n of ["keepme-notes.txt", "resource-report-20200101.txt", ".tmp-1-resource-report-20200101-000000.txt", "resource-report-20200101-999999.txt"]) {
    assert.equal(fs.existsSync("/rt/resmon-reports/" + n), true, n + " 命名规则外绝不删");
  }
});

/* ---------- 探测频控（review 04 m-3） ---------- */
test("resmon-probe rate-limits repeated calls per source window (1s min interval)", async () => {
  const handle = Buffer.alloc(8);
  handle.writeUInt32LE(0x12345678, 0);
  const { sb, deliveries, execCalls } = makeSandbox({
    process: { platform: "win32" },
    browserWindow: { getAllWindows: () => [{ getNativeWindowHandle: () => handle }] },
    execFile: (file, args, options, cb) => { setTimeout(() => cb(null, "5,6\n"), 0); },
  });
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 200 }, makeWc(1));
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 200 }, makeWc(1));
  assert.equal(deliveries[0].result.ok, true);
  assert.equal(deliveries[1].result.ok, false, "同窗 1s 内第二次被明确拒绝");
  assert.match(deliveries[1].result.error, /rate limited/);
  assert.equal(execCalls.length, 1, "超频不再起探测进程");
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 200 }, makeWc(2));
  assert.equal(deliveries[2].result.ok, true, "不同来源窗各自计频");
  assert.equal(execCalls.length, 2);
});

/* ---------- 探针手动取消（plans/03「有超时/取消」；interfaces §C resmon-probe-cancel） ---------- */
function winProbeSandbox(execImpl, extra) {
  const handle = Buffer.alloc(8);
  handle.writeUInt32LE(0x12345678, 0);
  return makeSandbox(Object.assign({
    process: { platform: "win32" },
    browserWindow: { getAllWindows: () => [{ getNativeWindowHandle: () => handle }] },
  }, extra || {}, { execFile: execImpl }));
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("resmon-probe-cancel settles the same window's in-flight probe as cancelled and kills the child", async () => {
  let kills = 0, lateCb = null;
  const { sb, deliveries, execCalls } = winProbeSandbox((file, args, options, cb) => { lateCb = cb; return { kill: () => { kills++; return true; } }; });
  const probe = sb.handleResmonRequest({ requestId: "p1", action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  await tick();
  assert.equal(execCalls.length, 1);
  assert.equal(deliveries.length, 0, "探测未结算前不回执");
  await sb.handleResmonRequest({ requestId: "c1", action: "resmon-probe-cancel" }, makeWc(1));
  const byId = (id) => deliveries.filter((d) => d.requestId === id).map((d) => d.result);
  assert.deepEqual(byId("c1"), [{ ok: true, cancelled: true }], "取消动作应答 cancelled:true");
  assert.deepEqual(byId("p1"), [{ ok: false, error: "cancelled" }], "在途的探测请求回 cancelled（紧跟在取消应答之后）");
  await probe;
  assert.equal(kills, 1, "子进程被杀且只杀一次");
  const n = deliveries.length;
  lateCb(null, "1,2,3\n");   // 取消后才到的子进程结果
  await tick();
  assert.equal(deliveries.length, n, "取消后迟到的结果不回执、不覆盖");
  await sb.handleResmonRequest({ requestId: "c2", action: "resmon-probe-cancel" }, makeWc(1));
  assert.deepEqual(byId("c2"), [{ ok: false, error: "no probe in flight" }], "结算后在途表已清");
});

test("resmon-probe-cancel is isolated per source window and ignores every payload field", async () => {
  const kids = [];
  const { sb, deliveries } = winProbeSandbox((file, args, options, cb) => { const k = { killed: false, kill() { this.killed = true; return true; } }; kids.push({ k, cb }); return k; });
  const probe1 = sb.handleResmonRequest({ requestId: "p1", action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  await tick();
  await sb.handleResmonRequest({ requestId: "c2", action: "resmon-probe-cancel", srcKey: 1, id: 1, timeoutMs: 5000 }, makeWc(2));
  assert.deepEqual(deliveries.filter((d) => d.requestId === "c2").map((d) => d.result), [{ ok: false, error: "no probe in flight" }], "窗 2 取消不到窗 1 的探针");
  assert.ok(kids[0].k.killed === false, "别的窗的探针没被杀");
  kids[0].cb(null, "7,8\n");
  await probe1;
  assert.equal(deliveries.at(-1).result.ok, true, "窗 1 的探针照常完成");
  assert.equal(deliveries.at(-1).result.p50Ms, 7);
});

test("a second probe on the same window is rejected while one is in flight and allowed after it settles", async () => {
  let nowMs = 1e9, firstCb = null, calls = 0;
  class FakeDate extends Date { static now() { return nowMs; } }
  const { sb, deliveries, execCalls } = winProbeSandbox((file, args, options, cb) => {
    if (++calls === 1) { firstCb = cb; return { kill: () => true }; }   // 首次悬挂在途，由用例手动结算
    setTimeout(() => cb(null, "3,4\n"), 0);
    return { kill: () => true };
  }, { Date: FakeDate });
  const probe1 = sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  await tick();
  nowMs += 5000;   // 越过 1 秒频控，但上一个探针还在途
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  assert.deepEqual(deliveries.at(-1).result, { ok: false, error: "probe already running" });
  assert.equal(execCalls.length, 1, "不起第二个探测进程");
  firstCb(null, "1,2\n");
  await probe1;
  assert.equal(deliveries.at(-1).result.ok, true);
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));   // 假时钟没动：被拒的那次没盖频控戳，结算后立刻重跑不必再等 1 秒
  assert.equal(deliveries.at(-1).result.ok, true, "结算后可以立刻再跑");
  assert.equal(execCalls.length, 2);
});

test("a probe whose child was killed by the exec timeout reports probe timed out", async () => {
  const { sb, deliveries } = winProbeSandbox((file, args, options, cb) => {
    setTimeout(() => cb(Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM" })), 0);
    return { kill: () => true };
  });
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  assert.deepEqual(deliveries.at(-1).result, { ok: false, error: "probe timed out" });
});

test("resmon-probe-cancel still settles when the child cannot be killed", async () => {
  const { sb, deliveries } = winProbeSandbox(() => ({ kill() { throw new Error("kill failed"); } }));
  const probe = sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  await tick();
  await sb.handleResmonRequest({ action: "resmon-probe-cancel" }, makeWc(1));
  await probe;
  assert.deepEqual(deliveries.at(-1).result, { ok: false, error: "cancelled" }, "kill 抛错不影响结算");
});

test("a synchronously settled exec leaves no stale in-flight entry", async () => {
  const { sb, deliveries, execCalls } = winProbeSandbox((file, args, options, cb) => { cb(null, "9,9\n"); return { kill: () => true }; });
  await sb.handleResmonRequest({ action: "resmon-probe", timeoutMs: 300 }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, true);
  await sb.handleResmonRequest({ requestId: "c1", action: "resmon-probe-cancel" }, makeWc(1));
  assert.deepEqual(deliveries.filter((d) => d.requestId === "c1").map((d) => d.result), [{ ok: false, error: "no probe in flight" }], "同步结算的探测不留在途表残项");
  assert.equal(execCalls.length, 1, "取消没另起进程");
});

test("resmon-probe-cancel is a known action off Windows (no probe in flight) and stays behind the trust gate", async () => {
  const ok = makeSandbox();
  await ok.sb.handleResmonRequest({ action: "resmon-probe-cancel" }, makeWc(1));
  assert.deepEqual(ok.deliveries.at(-1).result, { ok: false, error: "no probe in flight" }, "不是 unknown resmon action");
  assert.equal(ok.execCalls.length, 0, "零副作用");
  const denied = makeSandbox({ trust: false });
  await denied.sb.handleResmonRequest({ action: "resmon-probe-cancel" }, makeWc(1));
  assert.equal(denied.deliveries.length, 0, "不可信来源不应答");
});

/* ---------- m-5 加固 ---------- */
test("resmon-lagfix-scan: oversized registry file reads as unknown (m-5)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  fs.addDir("/home-test/.zcode/cli/plugins");
  fs.addFile("/home-test/.zcode/cli/plugins/installed_plugins.json", { size: 1024 * 1024 + 1, data: JSON.stringify({ plugins: [{ id: "zcode-lagfix@9" }] }) });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  assert.equal(deliveries.at(-1).result.installed, null, "超限登记文件按未知，不猜 false/true");
});

test("log append skips a symlink occupying the active target name (m-5)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  const day = localDay(sb);
  fs.addDir("/elsewhere");
  fs.addFile("/elsewhere/evil.txt", { data: "do-not-touch" });
  fs.addLink("/rt/resmon-log/resmon-" + day + ".jsonl", "/elsewhere/evil.txt");
  await enableLog(sb);
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["safe"] }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, true);
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.1", "utf8"), "safe\n", "轮转到下一序号文件");
  assert.equal(fs.lstatSync("/rt/resmon-log/resmon-" + day + ".jsonl").isSymbolicLink(), true, "占位符号链接原样保留");
  assert.equal(fs.readFileSync("/elsewhere/evil.txt", "utf8"), "do-not-touch", "链接目标绝不被写");
});

test("log rotation resumes from the highest existing archive sequence, never reuses .1 (v0.4.6)", async () => {
  const { sb, deliveries, fs } = makeSandbox();
  const day = localDay(sb);
  /* 预算清理删掉最旧的 .1 之后，新归档不能回到 .1 覆盖仍在保留期内的旧档。
   * .7 已写满（≥5MB 轮转阈值），下一次追加必须轮到 .8。 */
  fs.addDir("/rt/resmon-log");
  fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl.3", { data: "old3\n" });
  fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl.7", { size: 5 * 1024 * 1024, data: "old7\n" });
  /* 非整数序号（Number("1e999")=Infinity）必须被忽略，不能把游标推到 Infinity */
  fs.addFile("/rt/resmon-log/resmon-" + day + ".jsonl.1e999", { data: "bogus\n" });
  await enableLog(sb);
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["safe"] }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, true);
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.8", "utf8"), "safe\n", "从已有最大序号 +1 续写");
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.3", "utf8"), "old3\n", "旧归档原样保留");
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.7", "utf8"), "old7\n", "旧归档原样保留");
  /* 同一天后续追加走内存游标，不重复扫描目录 */
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["second"] }, makeWc(1));
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.8", "utf8"), "safe\nsecond\n", "同一天续写同一文件");
});

/* ---------- 计量钩子异常隔离（review 04 m-1：rcRelay 桩抛错，既有链路行为不变） ---------- */
test("quota metering hook: throwing rcRelay tx/rx keeps the request chain intact (m-1)", async () => {
  const fetchCalls = [];
  const sb = {
    Buffer, BODY_LIMIT: 1024 * 1024,
    qErr: (code, msg) => { const e = new Error(msg); e.code = code; return e; },
    fetchImpl: async (url, opts) => {
      fetchCalls.push({ url, opts });
      const chunks = [Buffer.from("he"), Buffer.from("llo")];
      let i = 0;
      return {
        status: 200, headers: { get: () => null },
        body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) },
        text: async () => "hello",
      };
    },
  };
  sb.__zusageResmon = { tx: () => { throw new Error("tx boom"); }, rx: () => { throw new Error("rx boom"); } };
  vm.runInNewContext(QUOTA_RAWFETCH_SLICE, sb);
  const r = await sb.rawFetch("https://x.example/api", {}, null, "POST", '{"q":1}');
  assert.equal(r.status, 200);
  assert.equal(r.text, "hello", "rx 逐段抛错不阻断流式读取");
  assert.equal(fetchCalls.length, 1, "tx 抛错不阻断请求发出");
});

test("puller metering hook: throwing rcRelay rx keeps bounded read intact (m-1)", async () => {
  const sb = { Buffer };
  sb.__zusageResmon = { rx: () => { throw new Error("rx boom"); } };
  vm.runInNewContext(PULLER_READJSON_SLICE, sb);
  const chunks = [Buffer.from('{"a":'), Buffer.from("1}")];
  let i = 0;
  const res = { body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) } };
  const out = await sb.readJsonBounded(res, 1024 * 1024);
  assert.equal(out.a, 1, "rx 抛错不阻断读取与解析（跨 realm 逐字段比）");
});

test("serve track/untrack throwing relay keeps resident lifecycle intact (m-1)", () => {
  const proc = { pid: 9, handlers: {}, on(ev, fn) { this.handlers[ev] = fn; }, stdin: { on() { } }, stdout: { on() { } }, stderr: { on() { } }, kill() { } };
  const sb = {
    pyRes: null, pyFail: 99, pyBackoff: 1000, draining: false, disposed: false, slotRestart: {}, slotIdle: {}, cancelSlot() {}, armSlot() {}, ...SERVE_STATE,
    residentAllowed: () => true,
    readCfgCached: () => ({ python_path: "python3" }),
    pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }),
    spawn: () => proc,
    ZUSAGE: "zusage.py", LOG: () => { }, armResidentIdle: () => { },
    warmPyc: () => { },   // issue #926 T2：字节码预热在切片起点之前定义，沙箱里按接缝给空实现（这里只验 resmon 登记）
    setTimeout, clearTimeout, Date,
    __zusageResmon: { track: () => { throw new Error("track boom"); }, untrack: () => { throw new Error("untrack boom"); } },
  };
  vm.runInNewContext(SERVE_SLICE, sb);
  sb.startResident();
  assert.ok(sb.pyRes, "track 抛错不阻断常驻启动");
  const done = [];
  sb.pyRes.waiters.push((v) => done.push(v));
  proc.handlers.close();
  assert.equal(sb.pyRes, null, "untrack 抛错不阻断收尾");
  assert.deepEqual(done, [null], "等待方照常放行");
});

/* 首轮审查漏网变异补强：日志目录根是符号链接 → 清理整体跳过（与报告目录同款） */
test("symlinked log root: the budget/retention sweep skips entirely", async () => {
  const { sb, fs } = makeSandbox();
  fs.addDir("/elsewhere/log");
  const old = "/elsewhere/log/resmon-20200101.jsonl";
  fs.addFile(old, { size: 5 * 1024 * 1024, mtimeMs: Date.now() - 30 * DAY });
  fs.addLink("/rt/resmon-log", "/elsewhere/log");
  await enableLog(sb, { budgetMB: 20, retentionDays: 14 });
  let listings = 0;
  const realReaddir = fs.readdirSync;
  fs.readdirSync = (p) => { listings++; return realReaddir(p); };
  try { sb.resmonLogSweep(Date.now() + 60000); } finally { fs.readdirSync = realReaddir; }   // 直接调清理
  assert.equal(listings, 0, "根目录是符号链接 → 清理在列目录之前就整体跳过");
  assert.equal(fs.existsSync(old), true);
  assert.equal(fs.mutations.filter((m) => m[0] === "unlink").length, 0, "零删除");
});

/* ---------- 2026-11-30 主进程零同步 FS：resmon-lagfix-scan 的存在性核对与
 * 登记文件读取走 fs.promises——渲染端每 30 秒随冲突检测拍请求一次，慢盘 / 杀软扫描下不得阻塞主进程
 * 事件循环。四信号（installed/pending/optout/asarMarked）取值与同步版逐项一致。 */
test("resmon-lagfix-scan：全程零同步 fs 调用，检测结果与同步版逐字段一致", async () => {
  const fx = makeMemFs();
  fx.addFile("/home-test/.zcode/cli/plugins/installed_plugins.json", { data: JSON.stringify({ plugins: [{ id: "zcode-lagfix@1.0" }] }) });
  fx.addFile("/home-test/.zcode/zcode-lagfix/lagfix-main.cjs", { data: "x" });
  fx.addFile("/home-test/.zcode/zcode-lagfix/.lagfix-optout", { data: "" });
  fx.addFile("/fake/Resources/app.asar", { data: Buffer.concat([Buffer.alloc(1024 * 1024, 0x41), Buffer.from("lagfix-main.cjs"), Buffer.alloc(17, 0x42)]) });
  const syncCalls = [];
  for (const k of Object.keys(fx)) {
    if (!(String(k).endsWith("Sync") && typeof fx[k] === "function")) continue;
    const orig = fx[k];
    fx[k] = (...a) => { syncCalls.push(k); return orig(...a); };
  }
  const { sb, deliveries } = makeSandbox({ fs: fx });
  await sb.handleResmonRequest({ action: "resmon-lagfix-scan" }, makeWc(1));
  const r = deliveries.at(-1).result;
  assert.deepEqual([r.ok, r.installed, r.pending, r.optout, r.asarMarked], [true, true, false, true, true],
    "四信号取值：registry 命中 / 运行件在场 / optout 在场 / asar 标记命中");
  assert.deepEqual(syncCalls, [], "零同步 fs：lstat/read 一律走 promises");
});

test("log rotation: readdir failure degrades max-scan, 100 full slots keep newest archive instead of dropping (v0.4.6)", async () => {
  const fsImpl = makeMemFs();
  const realReaddir = fsImpl.readdirSync;
  let readdirBroken = true;
  fsImpl.readdirSync = (p, opts) => {
    if (readdirBroken) { const e = new Error("EMFILE"); e.code = "EMFILE"; throw e; }
    return realReaddir(p, opts);
  };
  const { sb, deliveries, fs } = makeSandbox({ fs: fsImpl });
  const day = localDay(sb);
  /* 耗尽防御路径的可达构造：readdir 瞬时失败（EMFILE）让 max 扫描退化为 0，候选位从当前文件起步，
   * .jsonl～.99 共 100 个候选位全部满载占用 → 上游 v0.4.6 口径＝不再轮转、继续写最新一代，绝不丢样本。
   * readdir 恢复后下一批照常轮出新序号（游标已推进到最新一代）。 */
  fsImpl.addDir("/rt/resmon-log");
  fsImpl.addFile("/rt/resmon-log/resmon-" + day + ".jsonl", { size: 5 * 1024 * 1024, data: "base\n" });
  for (let i = 1; i <= 99; i++) fsImpl.addFile("/rt/resmon-log/resmon-" + day + ".jsonl." + i, { size: 5 * 1024 * 1024, data: "archive" + i + "\n" });
  await enableLog(sb);
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["safe"] }, makeWc(1));
  assert.equal(deliveries.at(-1).result.ok, true);
  assert.equal(deliveries.at(-1).result.written, 1, "样本照常计入 written，不进 dropped");
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.99", "utf8"), "archive99\nsafe\n", "序号耗尽不再轮转，最新一代归档照写");
  readdirBroken = false;
  await sb.handleResmonRequest({ action: "resmon-log-append", lines: ["second"] }, makeWc(1));
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.100", "utf8"), "second\n", "readdir 恢复后下一批照常轮出新序号");
  assert.equal(fs.readFileSync("/rt/resmon-log/resmon-" + day + ".jsonl.99", "utf8"), "archive99\nsafe\n", "已写档案不再被改");
});
