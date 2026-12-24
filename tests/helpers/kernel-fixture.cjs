"use strict";
/* 内核级测试夹具（从 tests/inject-main-runtime.test.cjs 原样抽出，供它与换代压力测试共用）：
 * 整份 vm 加载 inject-main.cjs、真实监督核装配真实域文件，内存 fs 模拟「写规范路径 → 原子发布 ready 清单」。
 * 常量与 harness 的语义说明见 tests/inject-main-runtime.test.cjs 头注释。 */
const assert = require("node:assert/strict");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const vm = require("node:vm");
const mainRuntime = require("./main-runtime-fixture.cjs");

const source = mainRuntime.readRuntimeModule("inject-main.cjs");
const FX = process.platform === "win32" ? path.resolve(path.sep, "fixture") : "/fixture";
const HOST_URL = require("node:url").pathToFileURL(path.join(FX, "resources", "index.html")).href;
const RT = path.join(FX, "runtime");
const RESMON_LOG_DIR = path.join(RT, "resmon-log");   // 资源中心诊断日志目录（resmon 域只往这里写白名单文件）
const DOMAIN = path.join(RT, "domain-git.cjs");
const REAL = mainRuntime.readRuntimeModule(DOMAIN);
const sha = mainRuntime.sha256;
const TRANSIENT = ["VALIDATING", "PREPARED", "DRAINING", "SWITCHING", "VERIFYING", "ROLLING_BACK"];
const CAP_LINE = "const GIT_FILES_CAP = 60;";
const HEALTH_LINE = "return p.changed === 1 && p.files.length === 1 && n.ins === 1 && n.del === 2 ? { ok: true } : { ok: false, detail: \"git parsers out of order\" };";
assert.equal(REAL.split(CAP_LINE).length, 2, "夹具锚点：逐文件明细帽");
assert.equal(REAL.split(HEALTH_LINE).length, 2, "夹具锚点：健康探针");
const V2 = REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61;");   // 业务改动：明细帽 60 → 61（可观察）
/* 其余业务域：规范路径同样由 state.domains 提供（缺省取仓库真文件；传 null 表示「运行目录缺这个文件」） */
const fsReal = require("node:fs");
const DOMAIN_FILES = fsReal.readdirSync(mainRuntime.ROOT).filter((n) => /^domain-[a-z0-9-]+\.cjs$/.test(n) && n !== "domain-git.cjs").sort();
const PORCELAIN_61 = ["## main"].concat(Array.from({ length: 61 }, (_, i) => "M  f" + i + ".py")).join("\x00");
/* 主题信任根的缺省替身＝未配置态（与占位信任根同形，内核装配成 configured:false）。不用仓库里的真文件做缺省：
 * 夹具把真 https 模块交给主题域，而仓库根目录那份自 2026-12-17 起是生产值——缺省带可用下载通道跑用例，
 * 哪条用例触发清单请求就会真连 GitHub。要验真文件的用例自己传 opts.themeTrustModule（只看能力标记，不发请求）。 */
const UNCONFIGURED_TRUST = { placeholder: true, schema: 1, channel: "stable", sources: [], test: false };

function harness(t, opts = {}) {
  const files = new Map(), dirs = new Set([RT]);   // 内存文件系统：监督核协议路径 + 重启契约里的 .cjs（真实字节）
  for (const name of mainRuntime.trackedModules(source)) {
    if (/^domain-/.test(name)) continue;   // 域文件的规范路径由 state.domain / state.domains 提供
    try { files.set(path.join(RT, name), mainRuntime.readRuntimeModule(name)); } catch (e) { /* 仓库里没有的文件按缺失处理 */ }
  }
  files.set(path.join(RT, "runtime_lock.py"), "# 销账脚本在场即可（内容不执行）：--ack-restart 经 execFile 替身记录\n");
  const timers = new Map(), intervals = [], windows = [], execs = [], watches = [], logs = [], acks = [], spawned = [], relays = [];
  const appHandlers = new Map();   // app.on 登记的监听（web-contents-created 等）：用例按需触发
  const ipcMain = new EventEmitter();   // 宿主 IPC 发射器：窗口事实的监听登记在这里（换代前后按名清点，防重复注册）
  const state = { busy: false, config: "{}", hidden: false, domain: opts.domain || REAL, holdStatus: 0, holdRevparse: 0, held: [], mtimes: {}, livePids: new Set([4242]),
    platform: "", hwnd: 0, powershell: [],   // resmon 域的 Windows 消息泵探针：平台可冒充、窗口可给原生句柄、探针子进程可挂住
    saves: [], dialogs: [], dialogResponse: undefined,   // enhance 域：供应商保存子进程（回调按需挂住）、原生确认框（缺省点「继续」）
    configHeld: [],   // quota-detail 域：按需挂住的配置事务（opts.holdConfig）
    sysmonModule: opts.sysmonModule || null,   // sysmon 域：采样器模块替身（缺省缺席 = 热模块未部署；用例可换成新版或置回 null）
    domains: Object.fromEntries(DOMAIN_FILES.map((n) => [path.join(RT, n), (opts.domains || {})[n] === undefined ? mainRuntime.readRuntimeModule(n) : opts.domains[n]])),
    overlay: opts.overlay === undefined ? null : opts.overlay };   // 渲染端资产：用例可换成新版（缺省 null ＝ 运行目录里没有 overlay.js，读到 ENOENT）。3.0 起字节没变只变 mtime 不重载，要触发热更得换内容
  const dirPaths = new Set(["/fixture/repo", "/fixture/repo/.git", "/fixture/parent", "/fixture/parent/a"]);
  const enoent = (p) => Object.assign(new Error("ENOENT: " + p), { code: "ENOENT" });
  let id = 0, configMtime = 1, fdSeq = 100;
  const fds = new Map();   // openSync 发出的描述符 → 内存文件（配置锁协议：独占创建、写标记、关闭）
  const respond = (args) => {
    if (args.includes("rev-parse")) return "/fixture/repo/.git\n/fixture/repo/.git\n";
    if (args.includes("diff")) return "1\t2\ta.py\x00";
    return "## main...origin/main [ahead 1]\x00M  a.py\x00?? b.md\x00";   // status
  };
  const mockFs = {
    readFileSync: (file) => {
      const key = String(file);
      if (key === path.join(RT, "config.json")) return state.config;
      if (key === DOMAIN) return state.domain;
      if (key === path.join(RT, "overlay.js") && state.overlay !== null) return state.overlay;
      if (state.domains[key] !== undefined && state.domains[key] !== null) return state.domains[key];
      if (files.has(key)) return files.get(key);
      throw enoent(key);   // 与真实 fs 一致：不存在的文件抛 ENOENT（监督核据此判定「没有清单」）
    },
    statSync: (file) => {
      const key = String(file);
      if (key === path.join(RT, "config.json")) return { mtimeMs: configMtime, size: 1, isDirectory: () => false };
      if (state.mtimes[key] !== undefined) return { mtimeMs: state.mtimes[key], size: 1, isDirectory: () => false };
      return { mtimeMs: 1, size: 1, isDirectory: () => dirs.has(key) || dirPaths.has(key) };
    },
    lstatSync: (file) => {
      const key = String(file);
      if (key === RESMON_LOG_DIR) return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };   // 诊断日志目录与日志文件：清理与状态统计按「普通文件 + 字节数」认
      if (key.startsWith(RESMON_LOG_DIR + path.sep) && files.has(key)) return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: Buffer.byteLength(files.get(key)) };
      if (key === DOMAIN || files.has(key) || state.domains[key]) return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, mode: 0o600 };   // 普通文件：非符号链接、0600
      throw enoent(key);
    },
    existsSync: (file) => files.has(String(file)) || dirs.has(String(file)),
    readdirSync: (dir) => {
      const base = String(dir) + path.sep, names = new Set();
      for (const key of [...files.keys(), ...dirs]) if (key.startsWith(base)) names.add(key.slice(base.length).split(path.sep)[0]);
      return [...names];
    },
    mkdirSync: (dir) => { dirs.add(String(dir)); },
    openSync: (file, flags) => {
      const key = String(file);
      if (String(flags).includes("x") && files.has(key)) throw Object.assign(new Error("EEXIST: " + key), { code: "EEXIST" });
      files.set(key, "");
      const fd = ++fdSeq; fds.set(fd, key); return fd;
    },
    writeSync: (fd, data) => { files.set(fds.get(fd), String(data)); },
    closeSync: (fd) => { fds.delete(fd); },
    writeFileSync: (file, data) => { files.set(typeof file === "number" ? fds.get(file) : String(file), String(data)); },
    appendFileSync: (file, data) => { const key = String(file); files.set(key, (files.get(key) || "") + String(data)); },
    renameSync: (from, to) => { files.set(String(to), files.get(String(from))); files.delete(String(from)); },
    unlinkSync: (file) => { if (!files.delete(String(file))) throw enoent(file); },
    watch: (dir, o, fn) => { const w = { dir, opts: o || {}, fn, closed: 0, on() {}, close() { this.closed++; } }; watches.push(w); return w; },
  };
  let notedAcks = 0, notesBuilt = 0;
  const sandbox = {
    __dirname: RT, console: { error: (...a) => logs.push(a.join(" ")) }, Buffer, URL, AbortController,   // 后两个：enhance 域用到的宿主全局（vm 上下文不自带）
    __zusagePycWarm: () => { },   // issue #926 T2：字节码预热的可替换接缝——夹具里不起真实编译进程，既有 spawn 计数与子进程账本断言只量查询/常驻进程；要验预热的用例自行替换
    // process.kill 替身（锁协议的持有者存活判定）：state.livePids 里的 pid 存活，其余 ESRCH
    process: { resourcesPath: path.join(FX, "resources"), execPath: process.execPath, pid: 4242, uptime: () => 1, env: {},
      get platform() { return state.platform || process.platform; },   // 按需读：resmon 域的 Windows 探针用例启动后再冒充平台
      kill: (pid) => { if (state.livePids.has(pid)) return true; throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); } },
    module: { exports: {} },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
    clearTimeout: (n) => timers.delete(n),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: (n) => { const it = intervals[n - 1]; if (it) it.cleared = true; },
    require(name) {
      if (name === "./account-core.cjs" || name === "./account-quota.cjs") return require(path.join(__dirname, "..", name));   // 账号管家引擎（真实模块，只读）
      if (name === "./theme-contract.cjs") return require(path.join(mainRuntime.ROOT, "theme-contract.cjs"));
      if (name === "./theme-json.cjs") return require(path.join(mainRuntime.ROOT, "theme-json.cjs"));
      if (name === "./theme-trust.cjs") return opts.themeTrustModule || UNCONFIGURED_TRUST;
      if (name === "./theme-store.cjs") return { createThemeStore: ({ contract }) => opts.themeStore || {
        /* v2 存储契约（specs/theme-on-demand.md §6.3）的最小替身：默认文档＋全部动作按不可用回 */
        get: () => ({ ok: true, doc: { schemaVersion: 2, revision: 1, activeThemeId: "builtin.native", lock: null, previous: null, runtime: { quality: "adaptive" }, settings: {} } }),
        apply: async () => ({ ok: false, error: "unavailable" }), commit: async () => ({ ok: false, error: "unavailable" }),
        rollback: async () => ({ ok: false, error: "no_previous" }), reset: async () => ({ ok: false, error: "unavailable" }),
        stats: async () => ({ ok: false, error: "unavailable" }) } };
      if (name === "./main-supervisor.cjs" && !opts.noSupervisor) return mainRuntime.supervisor();   // 主进程代际监督核（真实模块）
      if (name === "fs") return mockFs;
      if (["path", "url", "crypto", "zlib", "https", "vm"].includes(name)) return require(name);
      if (name === "electron") return {
        app: { getPath: () => path.join(FX, "home"), on(ev, fn) { if (!appHandlers.has(ev)) appHandlers.set(ev, []); appHandlers.get(ev).push(fn); } },
        dialog: { showMessageBox: async (owner, options) => { state.dialogs.push(options); return { response: state.dialogResponse === undefined ? 1 : state.dialogResponse }; } },
        // 宿主窗口句柄：内核要求 BrowserWindow 是函数且带 fromWebContents；窗口可见性由 state.hidden 驱动
        BrowserWindow: Object.assign(function BrowserWindow() { }, {
          getAllWindows: () => [],
          fromWebContents: () => ({ isVisible: () => !state.hidden, isMinimized: () => false, isFocused: () => !state.hidden, on() {},
            getNativeWindowHandle: () => { if (!state.hwnd) return null; const b = Buffer.alloc(8); b.writeInt32LE(state.hwnd, 0); return b; } }),   // 探针取窗口句柄（int32 读数）
        }),
        webContents: { getAllWebContents: () => windows }, ipcMain,
      };
      if (name === "child_process") return {
        spawn(cmd, args, opts) {
          const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
          p.opts = opts || {};   // 启动选项原样记下（用例核对工作目录、windowsHide 等）
          p.stdin = new EventEmitter(); p.stdin.writable = true; p.killed = 0; p.kill = () => { p.killed++; return true; };
          p.stdin.write = (line, cb) => { (p.lines = p.lines || []).push(String(line)); if (cb) cb(); };   // 常驻查询泵的 JSON 行协议：请求行记在进程上
          p.pid = 40000 + spawned.length; p.args = args; spawned.push(p); return p;   // pid 供资源中心登记 / 注销（常驻查询泵域）
        },
        execFile(cmd, args, o, cb) {
          execs.push({ cmd, args });
          if (String(cmd).includes("powershell")) {   // Windows 消息泵探针（resmon 域）：回调按需挂住，交出可 kill 的句柄
            const child = new EventEmitter(); child.killed = 0; child.kill = () => { child.killed++; return true; };
            state.powershell.push({ cmd, args, child, cb }); return child;
          }
          if (args.includes("--update-enhance-provider")) {   // 增强供应商保存事务（enhance 域）：python 子进程，入参走 stdin，回调按需挂住
            const child = new EventEmitter(); child.killed = 0; child.kill = () => { child.killed++; return true; };
            child.stdin = new EventEmitter(); child.stdin.writable = true; child.stdin.end = (line) => { (child.lines = child.lines || []).push(String(line)); };
            state.saves.push({ cmd, args, child, cb }); return child;
          }
          if (args.includes("--ack-restart")) { acks.push(JSON.parse(args[3])); cb(null, "", ""); return; }
          if (args.includes("status") && state.holdStatus > 0) { state.holdStatus--; state.held.push(cb); return; }   // 模拟旧代在途的 git 子进程
          if (args.includes("rev-parse") && state.holdRevparse > 0) { state.holdRevparse--; state.held.push(cb); return; }   // 模拟旧代在途的元数据解析
          cb(null, respond(args), "");
        },
      };
      if (name === "./mobile-relay.cjs") {   // 手机中继替身（只在 opts.mobileRelay 时给：缺省照旧建不起来，不影响其余用例）
        if (!opts.mobileRelay) throw new Error(name);
        return { createMobileRelay: (options) => {
          const relay = { options, pushes: 0, disabled: 0, disposed: 0, pump() {}, push() { this.pushes++; }, disable() { this.disabled++; }, dispose() { this.disposed++; } };
          relays.push(relay); return relay; } };
      }
      if (name === "./quota-client.cjs") return Object.assign({   // 模型拉取器的依赖替身（合成凭据，零网络）；给了 opts.quotaClient 才当额度客户端的工厂（quota-detail 域：内核持有的额度客户端替身）
        decryptValue: (v) => String(v == null ? "" : v).replace(/^enc:/, ""), deriveCipherKey: () => "synthetic-key",
        resolveQuotaPaths: () => ({ customCfgPath: path.join(FX, "provider_config.json"), builtinCfgPath: "", credsPath: path.join(FX, "credentials.json") }),
      }, opts.quotaClient ? { createQuotaClient: () => opts.quotaClient } : {});
      if (name === "./sysmon-client.cjs") {   // 采样器模块替身（sysmon 域经内核访问器现取）：缺省缺席，域照常记账并回「采样器缺席」
        if (!state.sysmonModule) throw new Error(name);
        return state.sysmonModule;
      }
      if (name === "./model-puller.cjs") {   // 模型拉取器替身：实例由用例给（缺省建不起来，enhance 域回「model puller unavailable」）
        if (!opts.modelPuller) throw new Error(name);
        return Object.assign({ createModelPuller: () => opts.modelPuller }, opts.pullerModule || {});
      }
      if (name === "./plugin-release.cjs") return {   // 既有热主模块的替身：更新日志域经内核访问器取到的就是它
        createNotesCache: () => ({}),
        createNotesService: () => { notesBuilt++; return { getNotes: async (p) => ({ ok: true, version: p.version }), getList: async (p) => ({ ok: true, releases: [], force: p.force }) }; },
        readChannel: () => ({ kind: "release", flavor: "github", repository: "a/b" }),
      };
      if (name === "./plugin-updater.cjs") return {
        updateConfig: (rt, changes, py, defaults, merge) => {   // 配置事务替身：顶层键改写＋merge 整键替换（runtime_lock 的语义）；写后推进 mtime 让内核重读（opts.frozenConfigMtime：模拟 mtime 粒度不够、写后 mtime 不动；opts.holdConfig：事务按需挂住，用例放行时才落盘）
          const commit = () => {
            state.config = JSON.stringify(Object.assign(JSON.parse(state.config), changes || {}, merge || {}));
            if (!opts.frozenConfigMtime) configMtime++;
            return { ok: true, changed: true };
          };
          if (!opts.holdConfig) return Promise.resolve(commit());
          return new Promise((resolve) => { state.configHeld.push({ changes, finish: () => resolve(commit()) }); });
        },
        createUpdater: (o) => {
        o.notify({});
        return { request: async () => {}, tick: async () => {}, status: () => ({ busy: state.busy, phase: "idle" }), noteRuntimeAcked: () => { notedAcks++; } };
      } };
      throw new Error(name);
    },
  };
  const text = opts.kernelPatch ? source.replace(opts.kernelPatch[0], opts.kernelPatch[1]) : source;   // 按用例把引导层的某一行改坏（证明域的自检拦得住）
  if (opts.kernelPatch) assert.notEqual(text, source, "夹具锚点：内核补丁没命中");
  vm.runInNewContext(text, sandbox);
  const api = sandbox.module.exports.__zusageTest;
  const flush = async (n = 4, ms = 0) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, ms)); };
  const ev = () => api.mainRuntimeEvidence();
  const git = () => (ev() ? ev().groups.git : null);
  const settleGroup = async (id) => {   // 等某一组的事务走到终态（排水有真实时限，最多等 9 秒），再多让几拍收尾
    const deadline = Date.now() + 9000;
    while (TRANSIENT.includes(group(id).state) && Date.now() < deadline) await flush(1, 5);
    await flush(6);
    return group(id);
  };
  const group = (id) => (ev() ? ev().groups[id] : null);
  let seq = 0;
  const deploy = (text, extra = {}) => {   // 部署工具的等价物：写规范路径，最后原子发布 ready 清单
    state.domain = text;
    const manifest = Object.assign({ schema: 1, group: "git", transactionId: "tx" + (++seq), epoch: seq, source: "dev",
      files: [{ name: "domain-git.cjs", sha256: sha(text) }] }, extra);
    files.set(path.join(RT, ".main-gen", "ready", "git.json"), JSON.stringify(manifest));
    return manifest;
  };
  const addWindow = (gitPaths, windowOpts = {}) => {
    const wc = { id: windows.length + 1, gitPaths, requests: [], pushes: [], turnText: [], iconPushes: [], stateFrames: [], statsPushes: [], sysmonFrames: [], themePushes: [], isoCalls: [], jsCalls: [], pathsReads: 0,
      getType: () => "window", isDestroyed: () => false, getURL: () => HOST_URL,
      isoBehavior: windowOpts.iso || null,   // 隔离世界执行的可编程应答（themeExec 用例：悬挂/失败/正常）
      executeJavaScriptInIsolatedWorld: async (worldId, scripts, userGesture) => {
        const call = { worldId, scripts, userGesture, code: scripts[0] && scripts[0].code };
        wc.isoCalls.push(call);
        if (wc.isoBehavior) return wc.isoBehavior(call);
        return "null";
      },
      executeJavaScript: async (js) => {
        wc.jsCalls.push(String(js));
        if (js.includes("__zusageGitPaths")) { wc.pathsReads++; return JSON.stringify(wc.gitPaths); }
        if (js.includes("__zusagePluginRequests")) return vm.runInNewContext(js, { window: { __zusagePluginRequests: wc.requests } });   // 队列脚本按真实语义执行：常规轮询的 splice(0,8) 与定向取件（只取 theme- 前缀）都作用在 wc.requests 上
        if (wc.wantSids !== undefined && js.includes("__zusageWantSids")) return JSON.stringify({ s: wc.wantSids, w: wc.wantIdents || {}, p: {} });   // 常驻查询泵读本窗的会话需求（wantIdents：会话 → workspaceIdentity；没设 wantSids 的窗口照旧答 null）
        if (js.startsWith("window.__zusageUpdate && window.__zusageUpdate(")) wc.statsPushes.push(js);   // 统计帧（常驻查询泵推送）
        if (js.startsWith("window.__zusageGitState") || js.startsWith("window.__zusagePluginResult")) wc.pushes.push(js);
        if (js.startsWith("window.__zusageDeliverTurnText")) { wc.turnText.push(js); return "null"; }   // turn-text 域的富文本回推
        if (js.startsWith("window.__zusageProjectIcons")) { wc.iconPushes.push(js); return "null"; }   // project-icons 域的提交广播
        if (js.startsWith("window.__zusagePluginUpdate")) { wc.stateFrames.push(JSON.parse(js.slice(js.indexOf("(") + 1, -1))); return "null"; }   // 插件状态帧（行情设置走这条通道）
        if (js.startsWith("window.__zusageSysmon && window.__zusageSysmon(")) { wc.sysmonFrames.push(JSON.parse(js.slice(js.indexOf("(") + 1, -1))); return "null"; }   // 系统状态帧（sysmon 域按窗分发）
        if (js.startsWith("window.__zusageThemeSnapshot && window.__zusageThemeSnapshot(")) { wc.themePushes.push(JSON.parse(js.slice(js.indexOf("(") + 1, -1))); return "null"; }
        return "null";
      } };
    windows.push(wc);
    return wc;
  };
  const repoWatches = () => watches.filter((w) => w.dir === "/fixture/repo" || w.dir === "/fixture/repo/.git");
  const releaseHeld = (stdout) => { for (const cb of state.held.splice(0)) cb(null, stdout, ""); };
  const deployGroup = (groupId, texts, extra = {}) => {   // 任意域的「写规范路径 → 原子发布 ready 清单」
    const names = Object.keys(texts);
    for (const name of names) state.domains[path.join(RT, name)] = texts[name];
    const manifest = Object.assign({ schema: 1, group: groupId, transactionId: groupId + "-" + (++seq), epoch: seq, source: "dev",
      files: names.map((name) => ({ name, sha256: sha(texts[name]) })) }, extra);
    files.set(path.join(RT, ".main-gen", "ready", groupId + ".json"), JSON.stringify(manifest));
    return manifest;
  };
  const settle = async () => { const st = await settleGroup("git"); await flush(4); return st; };   // git 域换代后的 replay → gitTick 要多跑几拍
  return { api, state, files, logs, acks, execs, watches, intervals, timers, spawned, fds, ev, git, group, settle, settleGroup, flush, deploy, deployGroup, addWindow, repoWatches, releaseHeld, sandbox, ipcMain, relays,
    emitApp: (ev, ...args) => { for (const fn of appHandlers.get(ev) || []) fn(...args); },
    notedAcks: () => notedAcks, notesBuilt: () => notesBuilt, setConfig: (text) => { state.config = text; configMtime++; } };
}

module.exports = { harness, source, REAL, DOMAIN_FILES, sha, FX, HOST_URL, RT, RESMON_LOG_DIR, PORCELAIN_61, mainRuntime, CAP_LINE, HEALTH_LINE, V2, TRANSIENT };
