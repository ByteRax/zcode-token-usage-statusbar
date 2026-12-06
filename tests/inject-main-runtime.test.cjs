"use strict";
/* 主进程业务域 × 内核接线（整份 vm 加载 inject-main.cjs）：经真实监督核装配真实的 domain-git.cjs，
 * 用内存文件系统模拟部署工具「写规范路径 → 原子发布 ready 清单」，驱动换代并核对：
 * 同一进程（同 runtimeInstanceId / PID）下业务行为真实变化、内核路由函数不变、旧代资源回收且不重复注册、
 * 候选被拒或回退时旧代照常、重启契约只认在用代字节、忙态/热更关闭/全隐藏时不换代、退出全释放，
 * 以及旧 loader（没有监督核）的降级形态。监督核自身的机制细节见 tests/main-supervisor.test.cjs。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const mainRuntime = require("./helpers/main-runtime-fixture.cjs");

const source = mainRuntime.readRuntimeModule("inject-main.cjs");
const FX = process.platform === "win32" ? path.resolve(path.sep, "fixture") : "/fixture";
const HOST_URL = require("node:url").pathToFileURL(path.join(FX, "resources", "index.html")).href;
const RT = path.join(FX, "runtime");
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

function harness(t, opts = {}) {
  const files = new Map(), dirs = new Set([RT]);   // 内存文件系统：监督核协议路径 + 重启契约里的 .cjs（真实字节）
  for (const name of mainRuntime.trackedModules(source)) {
    if (/^domain-/.test(name)) continue;   // 域文件的规范路径由 state.domain / state.domains 提供
    try { files.set(path.join(RT, name), mainRuntime.readRuntimeModule(name)); } catch (e) { /* 仓库里没有的文件按缺失处理 */ }
  }
  files.set(path.join(RT, "runtime_lock.py"), "# 销账脚本在场即可（内容不执行）：--ack-restart 经 execFile 替身记录\n");
  const timers = new Map(), intervals = [], windows = [], execs = [], watches = [], logs = [], acks = [], spawned = [];
  const appHandlers = new Map();   // app.on 登记的监听（web-contents-created 等）：用例按需触发
  const state = { busy: false, config: "{}", hidden: false, domain: opts.domain || REAL, holdStatus: 0, holdRevparse: 0, held: [], mtimes: {}, livePids: new Set([4242]),
    domains: Object.fromEntries(DOMAIN_FILES.map((n) => [path.join(RT, n), (opts.domains || {})[n] === undefined ? mainRuntime.readRuntimeModule(n) : opts.domains[n]])) };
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
      if (key === DOMAIN || files.has(key) || state.domains[key]) return { isFile: () => true, isDirectory: () => false };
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
    renameSync: (from, to) => { files.set(String(to), files.get(String(from))); files.delete(String(from)); },
    unlinkSync: (file) => { if (!files.delete(String(file))) throw enoent(file); },
    watch: (dir, o, fn) => { const w = { dir, opts: o || {}, fn, closed: 0, on() {}, close() { this.closed++; } }; watches.push(w); return w; },
  };
  let notedAcks = 0, notesBuilt = 0;
  const sandbox = {
    __dirname: RT, console: { error: (...a) => logs.push(a.join(" ")) }, Buffer,
    // process.kill 替身（锁协议的持有者存活判定）：state.livePids 里的 pid 存活，其余 ESRCH
    process: { resourcesPath: path.join(FX, "resources"), execPath: process.execPath, pid: 4242, uptime: () => 1, env: {}, platform: process.platform,
      kill: (pid) => { if (state.livePids.has(pid)) return true; throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); } },
    module: { exports: {} },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
    clearTimeout: (n) => timers.delete(n),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: (n) => { const it = intervals[n - 1]; if (it) it.cleared = true; },
    require(name) {
      if (name === "./account-core.cjs" || name === "./account-quota.cjs") return require(path.join(__dirname, "..", name));   // 账号管家引擎（真实模块，只读）
      if (name === "./main-supervisor.cjs" && !opts.noSupervisor) return mainRuntime.supervisor();   // 主进程代际监督核（真实模块）
      if (name === "fs") return mockFs;
      if (["path", "url", "crypto"].includes(name)) return require(name);
      if (name === "electron") return {
        app: { getPath: () => path.join(FX, "home"), on(ev, fn) { if (!appHandlers.has(ev)) appHandlers.set(ev, []); appHandlers.get(ev).push(fn); } },
        // 宿主窗口句柄：内核要求 BrowserWindow 是函数且带 fromWebContents；窗口可见性由 state.hidden 驱动
        BrowserWindow: Object.assign(function BrowserWindow() { }, { fromWebContents: () => ({ isVisible: () => !state.hidden, isMinimized: () => false, isFocused: () => !state.hidden, on() {} }) }),
        webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter(),
      };
      if (name === "child_process") return {
        spawn(cmd, args) {
          const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
          p.stdin = new EventEmitter(); p.stdin.writable = true; p.killed = 0; p.kill = () => { p.killed++; return true; };
          p.args = args; spawned.push(p); return p;   // 一次性子进程（turn-text 等域）：由用例决定何时关闭
        },
        execFile(cmd, args, o, cb) {
          execs.push({ cmd, args });
          if (args.includes("--ack-restart")) { acks.push(JSON.parse(args[3])); cb(null, "", ""); return; }
          if (args.includes("status") && state.holdStatus > 0) { state.holdStatus--; state.held.push(cb); return; }   // 模拟旧代在途的 git 子进程
          if (args.includes("rev-parse") && state.holdRevparse > 0) { state.holdRevparse--; state.held.push(cb); return; }   // 模拟旧代在途的元数据解析
          cb(null, respond(args), "");
        },
      };
      if (name === "./plugin-release.cjs") return {   // 既有热主模块的替身：更新日志域经内核访问器取到的就是它
        createNotesCache: () => ({}),
        createNotesService: () => { notesBuilt++; return { getNotes: async (p) => ({ ok: true, version: p.version }), getList: async (p) => ({ ok: true, releases: [], force: p.force }) }; },
        readChannel: () => ({ kind: "release", flavor: "github", repository: "a/b" }),
      };
      if (name === "./plugin-updater.cjs") return { createUpdater: (o) => {
        o.notify({});
        return { request: async () => {}, tick: async () => {}, status: () => ({ busy: state.busy, phase: "idle" }), noteRuntimeAcked: () => { notedAcks++; } };
      } };
      throw new Error(name);
    },
  };
  vm.runInNewContext(source, sandbox);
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
  const addWindow = (gitPaths) => {
    const wc = { id: windows.length + 1, gitPaths, requests: [], pushes: [], turnText: [], iconPushes: [], stateFrames: [], pathsReads: 0,
      getType: () => "window", isDestroyed: () => false, getURL: () => HOST_URL,
      executeJavaScript: async (js) => {
        if (js.includes("__zusageGitPaths")) { wc.pathsReads++; return JSON.stringify(wc.gitPaths); }
        if (js.includes("__zusagePluginRequests")) return wc.requests.splice(0, 8);
        if (js.startsWith("window.__zusageGitState") || js.startsWith("window.__zusagePluginResult")) wc.pushes.push(js);
        if (js.startsWith("window.__zusageDeliverTurnText")) { wc.turnText.push(js); return "null"; }   // turn-text 域的富文本回推
        if (js.startsWith("window.__zusageProjectIcons")) { wc.iconPushes.push(js); return "null"; }   // project-icons 域的提交广播
        if (js.startsWith("window.__zusagePluginUpdate")) { wc.stateFrames.push(JSON.parse(js.slice(js.indexOf("(") + 1, -1))); return "null"; }   // 插件状态帧（行情设置走这条通道）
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
  return { api, state, files, logs, acks, execs, watches, intervals, timers, spawned, fds, ev, git, group, settle, settleGroup, flush, deploy, deployGroup, addWindow, repoWatches, releaseHeld, sandbox,
    emitApp: (ev, ...args) => { for (const fn of appHandlers.get(ev) || []) fn(...args); },
    notedAcks: () => notedAcks, notesBuilt: () => notesBuilt, setConfig: (text) => { state.config = text; configMtime++; } };
}

test("[H01/H03] boot: the kernel assembles the git domain through the supervisor and keeps its restart contract honest", (t) => {
  const h = harness(t);
  const g = h.git();
  assert.equal(g.state, "ACTIVE");
  assert.equal(g.generation, 1);
  assert.equal(g.source, "boot");
  assert.deepEqual(g.files, [{ name: "domain-git.cjs", sha256: sha(REAL), size: Buffer.byteLength(REAL) }]);
  assert.equal(h.ev().identity.pid, 4242);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(REAL), "启动即持有域文件的真实摘要");
  assert.equal(h.api.hotModuleState().hashes["main-supervisor.cjs"], sha(mainRuntime.readRuntimeModule("main-supervisor.cjs")));
  assert.deepEqual({ ...h.api.parseGitPorcelain(PORCELAIN_61, true), files: undefined }, { ...h.api.parseGitPorcelain(PORCELAIN_61, true), files: undefined });
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60, "原行为：明细帽 60");
  assert.equal(h.repoWatches().length, 0, "启动不建 watcher：监听面随首轮 tick 建立");
  assert.equal(h.acks.length, 1, "内核启动时销账一次（先于更新器初始化）");
  assert.equal(h.acks[0]["domain-git.cjs"], sha(REAL), "启动销账带的是实际装配的域字节摘要");
});

test("[H16/H40] a deployed git domain swap takes effect in the same process: new behavior, same routes, old generation released", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  const bootInstance = h.ev().runtimeInstanceId;
  const bootAcks = h.acks.length;
  const intervalsBefore = h.intervals.length;
  const firstWatch = h.repoWatches();
  assert.equal(firstWatch.length, 2, "工作区 + 仓库元数据目录各一个 watcher");
  assert.equal(firstWatch[0].opts.recursive, true, "macOS/Windows 工作区递归监听");
  const pushCountBefore = wc.pushes.length;
  assert.ok(wc.pushes.some((js) => js.includes('"ahead":1')), "换代前：状态已推送");

  const manifest = h.deploy(V2);
  h.api.mainRuntimeTick();
  const after = await h.settle();

  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(after.lastOutcome.state, "ACTIVE");
  assert.equal(after.files[0].sha256, sha(V2));
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61, "换代后：业务行为真实变化（明细帽 61）");
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(V2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.ev().runtimeInstanceId, bootInstance, "同一引导实例：没有重启、没有重建监督核");
  assert.equal(h.intervals.length, intervalsBefore, "内核常驻节拍不重复注册");
  assert.equal(h.repoWatches().length, 4, "新代重建监听面（2 个），没有多建");
  assert.deepEqual(firstWatch.map((w) => w.closed), [1, 1], "旧代 watcher 随代释放");
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 2, "在用 watcher 恰为新代那 2 个");
  assert.ok(wc.pushes.length > pushCountBefore, "换代后桥状态全量刷新：新代立即推了一帧");
  assert.deepEqual(after.resources, { timeouts: 0, intervals: 0, watchers: 2, children: 0, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 });
  // 销账不早于提交：确认重启标记时带的是新代的摘要与热加载时间戳
  assert.equal(h.acks.length, bootAcks + 1, "换代成功后销账一次");
  const ack = h.acks[bootAcks];
  assert.equal(ack["domain-git.cjs"], sha(V2));
  assert.equal(Number.isInteger(ack._hotLoadedAt["domain-git.cjs"]), true);
  assert.equal(ack._tracked.includes("domain-git.cjs"), true);
  assert.equal(h.notedAcks(), 1);
  // 路由不变：渲染端的 git-refresh 请求经内核 gitTick 进到新代
  await h.api.gitTick(true, "req-after-swap", wc, "/fixture/repo");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after-swap"') && js.includes('"ok":true')));
  assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "git.json")), false, "清单已消费");
  const evidence = JSON.parse(h.files.get(path.join(RT, ".main-gen", "evidence.json")));
  assert.equal(evidence.groups.git.generation, 2);
  assert.equal(evidence.groups.git.digest, after.digest);
  assert.equal(JSON.stringify(evidence).includes(FX), false, "证据不含运行目录绝对路径");
});

test("[H23] a late result from the replaced generation is neither pushed nor turned into new watchers", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  h.state.holdStatus = 1;   // 旧代一次带刷新请求的 tick：status 子进程挂起，渲染端在等回执
  const oldTick = h.api.gitTick(true, "req-old", wc, "/fixture/repo");
  await h.flush();
  assert.equal(h.state.held.length, 1, "旧代有一个在途查询");
  h.deploy(V2);
  h.api.mainRuntimeTick();
  const after = await h.settle();
  assert.equal(after.generation, 2, "只读域登记为 fence：排水超时后在途子进程不阻塞换代");
  assert.equal(after.lastOutcome.durationMs >= 700, true, "确实等到了排水时限才放行");
  const replies = () => wc.pushes.filter((js) => js.includes('"id":"req-old"')).length;
  assert.equal(replies(), 1, "在途刷新请求随白名单状态交给新代，由新代回执一次");
  const pushesAfterSwap = wc.pushes.length;
  const watchesAfterSwap = h.repoWatches().length;
  h.releaseHeld("## old-late\x00M  late.py\x00");   // 旧代的子进程此刻才返回
  await oldTick;
  await h.flush();
  assert.equal(wc.pushes.length, pushesAfterSwap, "旧代迟到的结果不推送、不重复回执");
  assert.equal(wc.pushes.some((js) => js.includes("old-late") || js.includes("late.py")), false);
  assert.equal(replies(), 1);
  assert.equal(h.repoWatches().length, watchesAfterSwap, "旧代迟到回调不重建 watcher");
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61, "在用代不受影响");

  const k = harness(t);   // 旧代在途期间又来一拍防抖：旧代记下「结束后补跑」
  const wc3 = k.addWindow(["/fixture/repo"]);
  k.state.holdStatus = 1;
  const pendingTick = k.api.gitTick(true, "req-pending", wc3, "/fixture/repo");
  await k.flush();
  await k.api.gitTick(false);
  k.deploy(V2);
  k.api.mainRuntimeTick();
  assert.equal((await k.settle()).generation, 2);
  const readsAfterSwap = wc3.pathsReads, pushesAfterSwap2 = wc3.pushes.length;
  k.releaseHeld("## main\x00");
  await pendingTick;
  await k.flush();
  assert.equal(wc3.pathsReads, readsAfterSwap, "旧代收尾时记下的补跑不再启动：排水后连渲染端的路径读取都不发生");
  assert.equal(wc3.pushes.length, pushesAfterSwap2, "也不多推一帧");
  assert.equal(wc3.pushes.filter((js) => js.includes('"id":"req-pending"')).length, 1, "刷新请求只回执一次");

  const g = harness(t);   // 旧代在途的是 watcher 建档前的元数据解析
  const wc2 = g.addWindow(["/fixture/repo"]);
  g.state.holdRevparse = 1;
  await g.api.gitTick(false);
  await g.flush();
  assert.equal(g.state.held.length, 1);
  assert.equal(g.repoWatches().length, 0, "元数据没解析完，watcher 尚未建立");
  g.deploy(V2);
  g.api.mainRuntimeTick();
  assert.equal((await g.settle()).generation, 2);
  const live = g.repoWatches().filter((w) => !w.closed).length;
  g.releaseHeld("/fixture/repo/.git\n/fixture/repo/.git\n");   // 旧代的解析此刻才返回
  await g.flush();
  assert.equal(g.repoWatches().filter((w) => !w.closed).length, live, "旧代迟到回调不重建 watcher");
  assert.equal(g.logs.some((l) => l.includes("fs.watch unavailable")), false, "旧代迟到回调不会把被丢弃的登记误报成监听不可用");
});

test("[H20] a candidate failing its health probe rolls back: the old generation keeps serving and rebuilds its watchers", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  const bootAcks = h.acks.length;
  const sick = REAL.replace(HEALTH_LINE, "return { ok: false, detail: \"probe failed\" };").replace(CAP_LINE, "const GIT_FILES_CAP = 61;");
  h.deploy(sick);
  h.api.mainRuntimeTick();
  const st = await h.settle();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "resume");
  assert.equal(st.files[0].sha256, sha(REAL));
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60, "回退后仍是旧行为");
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(REAL), "没通过验证就不更新重启契约");
  assert.equal(h.acks.length, bootAcks, "回退不销账");
  assert.equal(h.notedAcks(), 0);
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 2, "旧代恢复后监听面重建");
  await h.api.gitTick(true, "req-after-rollback", wc, "/fixture/repo");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after-rollback"') && js.includes('"ok":true')));
});

test("[H10/H18] a broken candidate is rejected before the old generation is touched", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  const pushesBefore = wc.pushes.length, watchBefore = h.repoWatches();
  h.deploy(REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61; ("));
  h.api.mainRuntimeTick();
  let st = await h.settle();
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.equal(st.generation, 1);
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  h.deploy(REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61;").replace("function gitTick(", "function gitTick(", 1) + "\nrequire(\"fs\");\n");
  h.api.mainRuntimeTick();
  st = await h.settle();
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /禁用写法：require/);
  assert.equal(h.repoWatches().length, watchBefore.length, "旧代没被排水：watcher 原样");
  assert.ok(watchBefore.every((w) => !w.closed));
  await h.api.gitTick(false);
  assert.equal(wc.pushes.length, pushesBefore + 1, "旧代照常工作");
});

test("[H09/H46] a manual overwrite without a ready manifest is not loaded and cannot be acknowledged", async (t) => {
  const h = harness(t);
  h.state.domain = V2;   // 手工覆盖规范路径，没有发布清单
  h.api.mainRuntimeTick();
  const st = await h.settle();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "RESTART_REQUIRED");
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(REAL), "进程没持有被覆盖的字节，不许销账");
  assert.notEqual(st.deployedDigest, st.digest, "证据区分磁盘摘要与在用摘要");
  h.state.domain = REAL;
  h.api.mainRuntimeTick();
  assert.equal(h.git().pending, null);
});

test("[H26/H31] a busy updater defers the swap; it proceeds once the host is idle", async (t) => {
  const h = harness(t);
  h.deploy(V2);
  h.state.busy = true;
  h.api.mainRuntimeTick();
  let st = await h.settle();
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  h.state.busy = false;
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 1, "退避拍");
  h.api.mainRuntimeTick();
  st = await h.settle();
  assert.equal(st.generation, 2);
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61);
});

test("[H37] hot_reload=false keeps deployments pending until a restart, before or during a swap", async (t) => {
  const h = harness(t);
  h.setConfig(JSON.stringify({ hot_reload: false }));
  h.deploy(V2);
  h.api.hotTickBody();   // 生产路径：热更节拍（关闭热更时不核对清单）
  await h.settle();
  assert.equal(h.git().generation, 1);
  assert.equal(h.ev().reload.allowed, false);
  assert.equal(h.files.has(path.join(RT, ".main-gen", "ready", "git.json")), true, "清单原样保留");
  const g = harness(t);
  g.state.holdStatus = 1;   // 旧代有一个在途查询：换代停在排水段
  const wc = g.addWindow(["/fixture/repo"]);
  const oldTick = g.api.gitTick(false);
  await g.flush();
  g.deploy(V2);
  g.api.mainRuntimeTick();   // 热更新还开着：事务已开始
  await g.flush();
  assert.equal(g.git().state, "DRAINING");
  g.setConfig(JSON.stringify({ hot_reload: false }));   // 排水期间热更新被关掉
  g.releaseHeld("## main\x00M  a.py\x00");
  await oldTick;
  const st = await g.settle();
  assert.equal(st.generation, 1, "不切换");
  assert.equal(st.pending.state, "DISABLED");
  assert.match(st.pending.reason, /热更关闭：文件已部署，重启后生效/);
  assert.equal(g.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 60);
  assert.equal(g.files.has(path.join(RT, ".main-gen", "ready", "git.json")), false, "这份清单不再重试：留给下次重启");
  assert.equal(g.acks.length, 1, "热更关闭不销账：仍只有启动那一次");
});

test("[H36] all windows hidden pauses domain ticks under the default policy but not in dev mode", async (t) => {
  const quiet = harness(t);
  quiet.addWindow(["/fixture/repo"]);
  quiet.state.hidden = true;
  quiet.deploy(V2);
  quiet.api.hotTickBody();
  await quiet.settle();
  assert.equal(quiet.git().generation, 1, "默认档：全部隐藏时不核对清单");
  assert.equal(quiet.api.perfState().mainPausedNow, true);
  quiet.state.hidden = false;
  quiet.api.hotTickBody();   // 恢复可见：节拍内对账后立即补一拍
  await quiet.settle();
  assert.equal(quiet.git().generation, 2, "恢复可见后换代");
  const dev = harness(t);
  dev.addWindow(["/fixture/repo"]);
  dev.state.hidden = true;
  dev.setConfig(JSON.stringify({ hot_reload: true }));
  dev.deploy(V2);
  dev.api.hotTickBody();
  await dev.settle();
  assert.equal(dev.git().generation, 2, "开发档（hot_reload=true）：隐藏也照常换代");
});

test("[H32] quit releases the domain with the kernel and the runtime goes terminal", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(["/fixture/repo"]);
  await h.api.gitTick(false);
  await h.flush();
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 2);
  const instance = h.ev().runtimeInstanceId;
  const bootAcks = h.acks.length;
  h.api.disposePluginOnQuit();
  assert.equal(h.repoWatches().filter((w) => !w.closed).length, 0, "git watcher 随退出释放");
  assert.equal(h.git().state, "SHUTTING_DOWN");
  assert.equal(h.ev().runtimeInstanceId, instance);
  h.deploy(V2);
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 1, "终止态不再激活");
  assert.equal(h.acks.length, bootAcks, "终止态不销账");
  await assert.rejects(h.api.gitTick(true, "req-quit", wc, "/fixture/repo"), /正在退出/);
  assert.throws(() => h.api.parseGitPorcelain("## main"), /正在退出/);
});

test("[H22] a republished identical manifest is a no-op and a stale one is refused", async (t) => {
  const h = harness(t);
  const manifest = h.deploy(V2);
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 2);
  h.files.set(path.join(RT, ".main-gen", "ready", "git.json"), JSON.stringify(manifest));
  h.api.mainRuntimeTick();
  await h.settle();
  assert.equal(h.git().generation, 2, "同一事务不重复加载");
  const again = h.deploy(V2, { epoch: manifest.epoch + 1 });
  h.api.mainRuntimeTick();
  let st = await h.settle();
  assert.equal(st.generation, 2, "相同摘要不重载");
  assert.equal(st.lastOutcome.state, "NO_CHANGE");
  assert.equal(st.epoch, again.epoch);
  h.deploy(V2, { epoch: 1 });
  h.api.mainRuntimeTick();
  st = await h.settle();
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /epoch 不大于/);
});

test("[H04] a domain that cannot be assembled at boot is disabled without holding a digest; a fixed deployment brings it up", async (t) => {
  const h = harness(t, { domain: REAL.replace(CAP_LINE, "const GIT_FILES_CAP = 61; ((") });
  const g = h.git();
  assert.equal(g.state, "DISABLED");
  assert.equal(g.generation, 0);
  assert.match(g.reason, /Unexpected/);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], undefined, "没有在用代就不持有摘要：重启标记不会被误销");
  assert.throws(() => h.api.parseGitPorcelain("## main"), /不可用：.*Unexpected/);
  assert.equal(h.intervals.length > 0, true, "宿主与内核其余部分照常启动");
  const wc = h.addWindow(["/fixture/repo"]);
  await assert.rejects(h.api.gitTick(true, "req-disabled", wc, "/fixture/repo"), /不可用/);
  h.deploy(V2);
  h.api.mainRuntimeTick();
  const st = await h.settle();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(h.api.parseGitPorcelain(PORCELAIN_61, true).files.length, 61);
  assert.equal(h.api.hotModuleState().hashes["domain-git.cjs"], sha(V2));
  await h.api.gitTick(true, "req-enabled", wc, "/fixture/repo");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-enabled"') && js.includes('"ok":true')));
});

test("[H02] a kernel without the supervisor loads with domains disabled and keeps serving everything else", async (t) => {
  const h = harness(t, { noSupervisor: true });
  assert.equal(h.api.mainRuntimeEvidence(), null);
  assert.throws(() => h.api.parseGitPorcelain("## main"), /主进程监督核未加载：git\.parseGitPorcelain/);
  const wc = h.addWindow(["/fixture/repo"]);
  wc.requests.push({ action: "git-refresh", requestId: "req-legacy", path: "/fixture/repo" }, { action: "noop", requestId: "req-other" });
  await h.api.pollPluginRequests();   // 渲染端的 git-refresh 进到内核路由：拒绝的 Promise 被调用点接住，轮询不中断
  await h.flush();
  assert.equal(wc.requests.length, 0, "请求已取走");
  assert.ok(h.logs.some((l) => l.includes("main runtime unavailable")));
  assert.equal(h.intervals.length > 0, true, "内核常驻节拍照常注册");
  h.api.disposePluginOnQuit();   // 退出路径同样不依赖监督核
});

/* ---------- turn-text 域：确定性历史行的富文本旁路查询（只读、无跨请求状态） ---------- */
const TURN = mainRuntime.readRuntimeModule("domain-turn-text.cjs");
const TURN_TIMEOUT = "  }, 15000);";
assert.equal(TURN.split(TURN_TIMEOUT).length, 2, "夹具锚点：turn-text 看门狗时限");
const TURN2 = TURN.replace(TURN_TIMEOUT, "  }, 16000);");   // 业务改动：看门狗 15s → 16s（经沙箱定时器可观察）
const IDLE = { timeouts: 0, intervals: 0, watchers: 0, children: 0, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 };
const turnRequest = (wc, sid, turnRef) => wc.requests.push({ action: "turn-text", sid, unitEpoch: "7:1", turnRef });

test("[turn-text] a renderer request reaches the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0]["domain-turn-text.cjs"], sha(TURN), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.spawned.length, 1, "一次查询 = 一个一次性子进程");
  assert.equal(h.spawned[0].args[0], path.join(RT, "token_rate.py"));
  assert.ok(h.spawned[0].args.includes("--current") && h.spawned[0].args.includes("sess_main1"));
  assert.equal([...h.timers.values()].some((x) => x.ms === 15000), true, "原行为：15s 看门狗");
  h.spawned[0].stdout.emit("data", Buffer.from("first line"));
  h.spawned[0].emit("close", 0);
  await h.flush();
  assert.equal(wc.turnText.length, 1);
  assert.ok(wc.turnText[0].includes('"first line"'));

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("turn-text", { "domain-turn-text.cjs": TURN2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("turn-text");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.api.hotModuleState().hashes["domain-turn-text.cjs"], sha(TURN2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  turnRequest(wc, "sess_subagent_abc12", "msg_mwt9w9x9_9");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 16000), true, "换代后：业务行为真实变化（16s 看门狗）");
  assert.equal(h.spawned[1].args.includes("--turn-ref"), true, "路由不改：子代理窗格照旧按页面轮号定位");
  h.spawned[1].emit("close", 0);
  await h.flush();
  assert.equal(wc.turnText.length, 2);
  assert.deepEqual(h.group("turn-text").resources, IDLE, "查询结束即归零：不留定时器、不留子进程");
  const ack = h.acks[h.acks.length - 1];
  assert.equal(ack["domain-turn-text.cjs"], sha(TURN2), "换代提交后销账带新代摘要");
});

test("[turn-text] an in-flight query drains before the swap and is answered once by the old generation; the new generation serves the next request", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  const old = h.spawned[0];
  h.deployGroup("turn-text", { "domain-turn-text.cjs": TURN2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("turn-text").state, "DRAINING", "在途查询没回完：换代停在排水段，不打断");
  assert.equal(old.killed, 0);
  old.stdout.emit("data", Buffer.from("answered by gen 1"));
  old.emit("close", 0);
  const after = await h.settleGroup("turn-text");
  assert.equal(after.generation, 2, "查询回完即切换");
  assert.equal(old.killed, 0, "正常回完的查询不被回收");
  assert.equal(wc.turnText.length, 1, "在途请求由旧代按原合同回执一次");
  assert.ok(wc.turnText[0].includes("answered by gen 1") && !wc.turnText[0].includes('"pyerr"'));
  assert.deepEqual(h.group("turn-text").resources, IDLE, "看门狗定时器随查询结束清掉");
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.spawned.length, 2, "新代接手后续请求");
  h.spawned[1].stdout.emit("data", Buffer.from("served by gen 2"));
  h.spawned[1].emit("close", 0);
  await h.flush();
  assert.equal(wc.turnText.length, 2);
  assert.ok(wc.turnText[1].includes("served by gen 2") && !wc.turnText[1].includes('"pyerr"'));
  assert.deepEqual(after.resources, IDLE);
});

test("[turn-text] a query that outlives the drain deadline does not block the swap: it is reaped with its old generation and answered once as a failure", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  await h.api.pollPluginRequests();
  await h.flush();
  const stuck = h.spawned[0];
  h.deployGroup("turn-text", { "domain-turn-text.cjs": TURN2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("turn-text");
  assert.equal(after.generation, 2, "只读域登记为 fence：排水超时后在途子进程不阻塞换代");
  assert.equal(after.lastOutcome.durationMs >= 1400, true, "确实等到排水时限才放行");
  assert.equal(stuck.killed, 1, "旧代在途子进程随代回收");
  stuck.emit("close", null);   // 被杀的子进程此刻才关闭
  await h.flush();
  assert.equal(wc.turnText.length, 1, "在途请求按既有失败合同回执一次，渲染端限流重试");
  assert.ok(wc.turnText[0].includes('"pyerr"'));
  assert.deepEqual(h.group("turn-text").resources, IDLE, "旧代看门狗定时器随代清除");
});

test("[turn-text] a domain missing from the runtime directory is disabled: the router keeps polling and nothing is spawned", async (t) => {
  const h = harness(t, { domains: { "domain-turn-text.cjs": null } });
  assert.equal(h.group("turn-text").state, "DISABLED");
  assert.equal(h.api.hotModuleState().hashes["domain-turn-text.cjs"], undefined, "没有在用代就不持有摘要");
  const wc = h.addWindow();
  turnRequest(wc, "sess_main1");
  wc.requests.push({ action: "noop", requestId: "req-after" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.spawned.length, 0);
  assert.equal(wc.requests.length, 0, "请求照常取走");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after"')), "轮询不中断：后续请求照常回执");
  assert.ok(h.logs.some((l) => l.includes("turn text query unavailable")));
  assert.equal(h.group("git").state, "ACTIVE", "其它域照常");
});

/* ---------- release-notes 域：⚙ 更新日志（无定时器无子进程；依赖既有热主模块 plugin-release.cjs） ---------- */
const NOTES = mainRuntime.readRuntimeModule("domain-release-notes.cjs");
const NOTES_CUT = "req.version.slice(0, 32)";
assert.equal(NOTES.split(NOTES_CUT).length, 2, "夹具锚点：版本参数截断");
const NOTES2 = NOTES.replace(NOTES_CUT, "req.version.slice(0, 16)");   // 业务改动：截断 32 → 16（经回执可观察）
const noteReplies = (wc, id) => wc.pushes.filter((js) => js.includes('"id":"' + id + '"'));
const parseReply = (js) => JSON.parse(js.slice(js.indexOf("__zusagePluginResult(") + "__zusagePluginResult(".length, -1));   // 取掉外层的 window.__zusagePluginResult( … )

test("[release-notes] a request reaches the domain through the kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.requests.push({ action: "release-notes", version: "x".repeat(40), requestId: "notes-1" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(h.notesBuilt(), 1, "启动装配一次更新日志服务");
  assert.equal(noteReplies(wc, "notes-1").length, 1);
  assert.equal(parseReply(noteReplies(wc, "notes-1")[0]).version.length, 32, "原行为：版本参数截断到 32");
  assert.equal(parseReply(noteReplies(wc, "notes-1")[0]).verified, true, "Release 渠道回执带 verified:true");
  const instance = h.ev().runtimeInstanceId;
  h.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("release-notes");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(h.notesBuilt(), 2, "新代重建服务（旧代句柄随旧代丢弃）");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.api.hotModuleState().hashes["domain-release-notes.cjs"], sha(NOTES2));
  wc.requests.push({ action: "release-notes", version: "y".repeat(40), requestId: "notes-2" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "notes-2")[0]).version.length, 16, "换代后：业务行为真实变化（截断到 16）");
  assert.deepEqual(after.resources, IDLE);
});

test("[release-notes] hot-swapping plugin-release.cjs re-initialises the service through the kernel route; a disabled domain does not break that accounting", async (t) => {
  const h = harness(t);
  h.state.mtimes[path.join(RT, "plugin-release.cjs")] = 2;   // 部署工具改了既有热主模块
  const acksBefore = h.acks.length;
  assert.equal(await h.api.hotReloadMainModules(), true);
  assert.equal(h.notesBuilt(), 2, "内核路由 initReleaseNotes 让在用代重建服务：拿到的是热换后的模块实例");
  assert.ok(h.logs.some((l) => l.includes("hot reloaded main modules: plugin-release.cjs")), "更新器组热换成功");
  assert.equal(h.acks.length, acksBefore + 1, "热主模块销账照常一次");
  assert.equal(h.group("release-notes").generation, 1, "既有热主模块的热换不触发域换代");

  const d = harness(t, { domains: { "domain-release-notes.cjs": null } });   // 域停用：请求回 unsupported，更新器组热换不受牵连
  const wc = d.addWindow();
  wc.requests.push({ action: "release-notes", version: "1.0.0", requestId: "notes-off" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "notes-off")[0]), { ok: false, reason: "unsupported", id: "notes-off" }, "域停用：按原「服务不可用」形状回 unsupported");
  d.state.mtimes[path.join(RT, "plugin-release.cjs")] = 2;
  assert.equal(await d.api.hotReloadMainModules(), true);
  assert.equal(d.notesBuilt(), 0);
  assert.ok(d.logs.some((l) => l.includes("hot reloaded main modules: plugin-release.cjs")), "域停用时热换成败只看模块本身能否加载");
});

test("[H47/H53] the trusted sync hook processes published domain manifests before the module pass and acknowledges once: a domain-only sync leaves no restart flag", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  const bootAcks = h.acks.length, bootNoted = h.notedAcks();
  const instance = h.ev().runtimeInstanceId;
  // 可信同步的形态：更新器写完规范路径并发布了就绪清单，随后（更新器已空闲）调用宿主钩子
  const manifest = h.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(h.group("release-notes").generation, 1, "发布清单本身不触发换代：等核对");
  assert.equal(await h.api.hotReloadMainModules({ domains: true }), true, "钩子报告有热加载发生");
  const after = h.group("release-notes");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.api.hotModuleState().hashes["domain-release-notes.cjs"], sha(NOTES2), "重启契约只认在用代持有的字节");
  assert.equal(h.acks.length, bootAcks + 1, "域换代提交后销账一次；没有模块可换时主模块一遍不再销账");
  assert.equal(h.acks[bootAcks]["domain-release-notes.cjs"], sha(NOTES2), "销账带的是新代持有的字节摘要");
  assert.equal(h.notedAcks(), bootNoted + 1, "更新器的红点同步撤下一次");
  assert.equal(h.notesBuilt(), 2, "新代重建服务");
  wc.requests.push({ action: "release-notes", version: "y".repeat(40), requestId: "notes-sync" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "notes-sync")[0]).version.length, 16, "钩子返回时新代已在服务");

  // 同一次同步既换了域又换了既有热主模块：域先换代销账，模块随后热换销账，各一次、次序固定
  const k = harness(t);
  k.state.mtimes[path.join(RT, "plugin-release.cjs")] = 2;
  k.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(await k.api.hotReloadMainModules({ domains: true }), true);
  assert.equal(k.group("release-notes").generation, 2);
  assert.ok(k.logs.some((l) => l.includes("hot reloaded main modules: plugin-release.cjs")), "模块一遍照常热换");
  const domainAt = k.logs.findIndex((l) => l.includes("域 release-notes 已热加载为第 2 代"));
  const moduleAt = k.logs.findIndex((l) => l.includes("hot reloaded main modules: plugin-release.cjs"));
  assert.ok(domainAt >= 0 && moduleAt > domainAt, "域换代（含销账）排在主模块热换之前");
  assert.equal(k.acks.length, 3, "启动一次 + 域换代一次 + 模块热换一次");

  // 热更节拍（不传 opts）不在这里核对清单：它自己 tick 过，同一拍不多扫一遍
  const b = harness(t);
  b.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(await b.api.hotReloadMainModules(), false, "没有域换代也没有模块热换");
  assert.equal(b.group("release-notes").generation, 1);
  assert.equal(b.acks.length, 1);

  // 关闭热更：清单原样保留，钩子不动任何东西
  const off = harness(t);
  off.setConfig(JSON.stringify({ hot_reload: false }));
  off.deployGroup("release-notes", { "domain-release-notes.cjs": NOTES2 });
  assert.equal(await off.api.hotReloadMainModules({ domains: true }), false);
  assert.equal(off.group("release-notes").generation, 1);
  assert.equal(off.files.has(path.join(RT, ".main-gen", "ready", "release-notes.json")), true);
});

/* ---------- usage-detail 域：统计详情中心的一次性只读查询（每窗在途表；排水等查询跑完，超时推迟） ---------- */
const UD = mainRuntime.readRuntimeModule("domain-usage-detail.cjs");
const UD_LIMITS = "const USAGE_DETAIL_LIMITS = [20, 50, 100];";
assert.equal(UD.split(UD_LIMITS).length, 2, "夹具锚点：分页上限白名单");
const UD2 = UD.replace(UD_LIMITS, "const USAGE_DETAIL_LIMITS = [20, 50];");   // 业务改动：limit=100 不再合法（经回执可观察）
const udRequest = (wc, requestId, limit) => wc.requests.push({ action: "usage-detail-overview", requestId, view: "overview", scope: { kind: "today" }, limit });
const udChildren = (h) => h.spawned.filter((p) => p.args.includes("usage-detail"));
const watchdogs = (h) => [...h.timers.values()].filter((x) => x.ms === 20000).length;
const GOOD = '{"v":1,"ok":true,"status":"ready","items":[],"nextCursor":null,"asOfMs":123}';

test("[usage-detail] a renderer request reaches the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0]["domain-usage-detail.cjs"], sha(UD), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  udRequest(wc, "ud-1", 100);
  await h.api.pollPluginRequests();
  await h.flush();
  const first = udChildren(h);
  assert.equal(first.length, 1, "一次查询 = 一个一次性子进程");
  assert.deepEqual(Array.from(first[0].args).slice(0, 3), ["-B", path.join(RT, "zusage.py"), "usage-detail"]);
  assert.deepEqual(JSON.parse(first[0].args[3]), { view: "overview", scope: { kind: "today" }, filters: {}, limit: 100 }, "单个 JSON 位置参数，无 shell");
  assert.equal(watchdogs(h), 1, "20s 看门狗已挂（操作定时器）");
  first[0].stdout.emit("data", Buffer.from(GOOD + "\n"));
  first[0].emit("close", 0);
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ud-1")[0]), { v: 1, ok: true, status: "ready", items: [], nextCursor: null, asOfMs: 123,
    requestId: "ud-1", scopeKey: "local:today:", id: "ud-1" }, "回执带主进程盖的 requestId / scopeKey");
  assert.equal(watchdogs(h), 0, "查询结束即清看门狗");
  assert.deepEqual(h.group("usage-detail").resources, IDLE);

  const instance = h.ev().runtimeInstanceId;
  const manifest = h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.api.hotModuleState().hashes["domain-usage-detail.cjs"], sha(UD2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(h.ev().identity.pid, 4242, "同一主进程 PID");
  assert.equal(h.group("git").generation, 1, "其它域不受牵动");
  udRequest(wc, "ud-2", 100);
  udRequest(wc, "ud-3", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(udChildren(h).length, 2, "limit=100 在新代不合法：不 spawn");
  assert.deepEqual(parseReply(noteReplies(wc, "ud-2")[0]), { ok: false, status: "bad_request", reason: "bad_request", id: "ud-2" }, "换代后：业务行为真实变化");
  assert.equal(JSON.parse(udChildren(h)[1].args[3]).limit, 50, "合法的 limit 照常查询");
  udChildren(h)[1].emit("close", 0);
  await h.flush();
  assert.deepEqual(h.group("usage-detail").resources, IDLE);
  assert.equal(h.acks[h.acks.length - 1]["domain-usage-detail.cjs"], sha(UD2), "换代提交后销账带新代摘要");
});

test("[usage-detail] an in-flight query holds the swap in the drain stage and is answered once by the old generation; the new generation serves the next request", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  udRequest(wc, "ud-drain", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  const old = udChildren(h)[0];
  h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("usage-detail").state, "DRAINING", "在途查询没回完：换代停在排水段，不杀查询");
  assert.equal(old.killed, 0);
  old.stdout.emit("data", Buffer.from(GOOD + "\n"));
  old.emit("close", 0);
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.generation, 2, "查询回完即切换");
  assert.equal(old.killed, 0, "正常回完的查询不被回收");
  assert.deepEqual(parseReply(noteReplies(wc, "ud-drain")[0]), { v: 1, ok: true, status: "ready", items: [], nextCursor: null, asOfMs: 123,
    requestId: "ud-drain", scopeKey: "local:today:", id: "ud-drain" }, "已受理的查询由旧代按原合同回执一次");
  udRequest(wc, "ud-next", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(udChildren(h).length, 2, "新代接手后续请求");
  udChildren(h)[1].emit("close", 0);
  await h.flush();
  assert.equal(noteReplies(wc, "ud-drain").length, 1);
  assert.deepEqual(h.group("usage-detail").resources, IDLE);
});

test("[usage-detail] a query that outlives the drain deadline defers the swap without being killed; the swap lands on a later tick", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  udRequest(wc, "ud-slow", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  const slow = udChildren(h)[0];
  h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  const st = await h.settleGroup("usage-detail");
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.equal(st.lastOutcome.durationMs >= 2900, true, "确实等到排水时限才放弃");
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(slow.killed, 0, "一次性只读查询不因换代被杀");
  assert.equal(h.api.hotModuleState().hashes["domain-usage-detail.cjs"], sha(UD), "没切换就不更新重启契约");
  assert.equal(watchdogs(h), 1, "看门狗仍在：在途查询照常受监管");
  slow.stdout.emit("data", Buffer.from(GOOD + "\n"));
  slow.emit("close", 0);
  await h.flush();
  assert.equal(noteReplies(wc, "ud-slow").length, 1, "旧代照常回执");
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("usage-detail").generation, 1, "退避拍：暂缓后的第一拍不重试");
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.generation, 2, "退避过后补上换代");
  assert.equal(h.acks.length, 2, "启动一次、推迟不销账、补上换代一次");
});

test("[usage-detail] window destroy reaches the old generation at once through the kernel hook, releasing the drain; the terminated query is never answered", async (t) => {
  const h = harness(t);
  h.setConfig(JSON.stringify({ resident: false }));   // 常驻查询泵不在本用例范围
  const wc = h.addWindow();
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  wc.isLoading = () => true;
  h.emitApp("web-contents-created", {}, wc);   // 宿主窗口出现：内核挂钩（与生产同一条路径）
  udRequest(wc, "ud-gone", 50);
  await h.api.pollPluginRequests();
  await h.flush();
  const gone = udChildren(h)[0];
  h.deployGroup("usage-detail", { "domain-usage-detail.cjs": UD2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("usage-detail").state, "DRAINING");
  wc.isDestroyed = () => true;
  for (const fn of handlers.get("destroyed")) fn();
  assert.equal(gone.killed, 1, "窗口销毁：本窗在途查询立即终止（不等换代事务）");
  assert.equal(watchdogs(h), 0, "看门狗同步清掉");
  const after = await h.settleGroup("usage-detail");
  assert.equal(after.generation, 2, "在途清零：排水放行，换代完成");
  gone.emit("close", null);   // 被杀的子进程此刻才关闭
  await h.flush();
  assert.deepEqual(noteReplies(wc, "ud-gone"), [], "已销毁窗口不回包");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.deepEqual(h.group("usage-detail").resources, IDLE, "子进程关闭后账本归零");
});

test("[usage-detail] a missing domain file answers internal without breaking polling; quit kills an in-flight query and its watchdog", async (t) => {
  const d = harness(t, { domains: { "domain-usage-detail.cjs": null } });
  assert.equal(d.group("usage-detail").state, "DISABLED");
  assert.equal(d.api.hotModuleState().hashes["domain-usage-detail.cjs"], undefined, "没有在用代就不持有摘要");
  const wc = d.addWindow();
  udRequest(wc, "ud-off", 50);
  wc.requests.push({ action: "noop", requestId: "req-after" });
  await d.api.pollPluginRequests();
  await d.flush();
  assert.equal(udChildren(d).length, 0);
  assert.equal(wc.requests.length, 0, "请求照常取走");
  assert.deepEqual(parseReply(noteReplies(wc, "ud-off")[0]), { ok: false, status: "error", reason: "internal", id: "ud-off" }, "域停用：按原处理器失败形状回执");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after"')), "轮询不中断：后续请求照常回执");
  assert.equal(d.group("git").state, "ACTIVE", "其它域照常");

  const q = harness(t);
  q.setConfig(JSON.stringify({ resident: false }));
  const wc2 = q.addWindow();
  udRequest(wc2, "ud-quit", 50);
  await q.api.pollPluginRequests();
  await q.flush();
  assert.equal(watchdogs(q), 1);
  q.api.disposePluginOnQuit();
  assert.equal(udChildren(q)[0].killed, 1, "退出：在途查询随代际作用域回收");
  assert.equal(watchdogs(q), 0, "看门狗一并清除");
  assert.equal(q.group("usage-detail").state, "SHUTTING_DOWN");
});

/* ---------- project-icons 域：项目自定义图标（运行目录 project-icons.json 的条件写：串行队列 + 锁内读改写） ---------- */
const ICONS = mainRuntime.readRuntimeModule("domain-project-icons.cjs");
const ICONS_LIMIT = "const ZUPICO_LIMIT = { entries: 4096,";
assert.equal(ICONS.split(ICONS_LIMIT).length, 2, "夹具锚点：条目上限");
const ICONS2 = ICONS.replace(ICONS_LIMIT, "const ZUPICO_LIMIT = { entries: 1,");   // 业务改动：条目上限 4096 → 1（经回执可观察）
const ICONS_FILE = path.join(RT, "project-icons.json"), ICONS_LOCK = ICONS_FILE + ".lock";
const iconRequest = (wc, requestId, extra) => wc.requests.push(Object.assign({ action: "project-icon-set", requestId, host: "local", id: "p1", icon: "lucide:rocket", expectedRev: null }, extra));
/* 等锁的重试是操作定时器：夹具的定时器不自己到点，由用例按毫秒数触发（触发即出册，与真实定时器一致） */
const fireTimers = (h, ms) => { let n = 0; for (const [id, x] of [...h.timers]) if (x.ms === ms) { h.timers.delete(id); x.fn(); n++; } return n; };
const entry = (id) => ({ host: "local", id, icon: "lucide:rocket", rev: 1 });

test("[project-icons] renderer reads and writes reach the domain through the unchanged kernel route; a deployed swap changes behaviour in the same process", async (t) => {
  const h = harness(t);
  assert.equal(h.acks[0]["domain-project-icons.cjs"], sha(ICONS), "启动销账带的是实际装配的域字节摘要");
  const wc = h.addWindow();
  wc.requests.push({ action: "project-icons-read", requestId: "ico-read" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ico-read")[0]), { ok: true, protocol: 1, enabled: true, revision: 0, entries: [], state: "ok", id: "ico-read" }, "读：缺文件 = 空配置");
  assert.equal(h.files.has(ICONS_FILE), false, "读不落盘");
  iconRequest(wc, "ico-set");
  iconRequest(wc, "ico-set-2", { id: "p2" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ico-set")[0]), { ok: true, revision: 1, entry: entry("p1"), id: "ico-set" }, "写：串行队列里第一条");
  assert.deepEqual(parseReply(noteReplies(wc, "ico-set-2")[0]), { ok: true, revision: 2, entry: { ...entry("p2"), rev: 2 }, id: "ico-set-2" }, "写：第二条接着落盘");
  assert.deepEqual(JSON.parse(h.files.get(ICONS_FILE)), { schemaVersion: 1, revision: 2, enabled: true, entries: [entry("p1"), { ...entry("p2"), rev: 2 }] });
  assert.equal(h.files.has(ICONS_LOCK), false, "写完锁已释放");
  assert.equal(h.fds.size, 0, "没有漏掉的文件描述符");
  assert.equal(wc.iconPushes.length, 2, "每次成功提交广播一帧");
  assert.deepEqual(h.group("project-icons").resources, IDLE);

  const instance = h.ev().runtimeInstanceId;
  h.deployGroup("project-icons", { "domain-project-icons.cjs": ICONS2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("project-icons");
  assert.equal(after.generation, 2);
  assert.equal(h.api.hotModuleState().hashes["domain-project-icons.cjs"], sha(ICONS2), "重启契约只认在用代持有的字节");
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  iconRequest(wc, "ico-3", { id: "p3" });
  iconRequest(wc, "ico-upd", { expectedRev: 1 });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.deepEqual(parseReply(noteReplies(wc, "ico-3")[0]), { ok: false, error: "limit", id: "ico-3" }, "换代后：业务行为真实变化（上限 1，新增被拒）");
  assert.equal(parseReply(noteReplies(wc, "ico-upd")[0]).ok, true, "既有条目照常更新");
  assert.deepEqual(h.group("project-icons").resources, IDLE);
});

test("[project-icons] a write waiting for the lock holds the swap in the drain stage and finishes before the switch; the lock is never left behind", async (t) => {
  const h = harness(t);
  h.state.livePids.add(777);   // 别的进程持有一把新鲜锁
  h.files.set(ICONS_LOCK, JSON.stringify({ pid: 777, ts: Date.now() }));
  h.state.mtimes[ICONS_LOCK] = Date.now();
  const wc = h.addWindow();
  iconRequest(wc, "ico-lock");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(noteReplies(wc, "ico-lock").length, 0, "锁被别人持有：写在等");
  h.deployGroup("project-icons", { "domain-project-icons.cjs": ICONS2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("project-icons").state, "DRAINING", "在途的写没走完：换代停在排水段，不打断锁内读改写");
  assert.ok(fireTimers(h, 100) >= 1, "等锁的重试是操作定时器：排水期照常排上");
  assert.equal(h.group("project-icons").state, "DRAINING", "锁还在：继续等，不切换");
  assert.equal(h.files.has(ICONS_FILE), false, "拿不到锁不落盘");
  h.files.delete(ICONS_LOCK);   // 持有者放锁
  for (let i = 0; i < 40 && h.group("project-icons").state === "DRAINING"; i++) { fireTimers(h, 100); await h.flush(2); }
  const after = await h.settleGroup("project-icons");
  assert.equal(after.generation, 2, "写走完即切换");
  assert.deepEqual(parseReply(noteReplies(wc, "ico-lock")[0]), { ok: true, revision: 1, entry: entry("p1"), id: "ico-lock" }, "等锁的写由旧代完成后才换代，回执一次");
  assert.equal(h.files.has(ICONS_LOCK), false, "旧代走完 finally：锁已释放（没有留给别的进程按残留接管）");
  assert.equal(h.files.has(ICONS_FILE), true, "等锁的写照常落盘");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(h.api.hotModuleState().hashes["domain-project-icons.cjs"], sha(ICONS2));
});

/* ---------- market-settings 域：行情设置主进程桥（配置写 + 运行目录监听 → 推帧） ---------- */
const MARKET = mainRuntime.readRuntimeModule("domain-market-settings.cjs");
const MARKET_WATCH = "const MARKET_WATCH_MS = 200;";
assert.equal(MARKET.split(MARKET_WATCH).length, 2, "夹具锚点：去抖窗口");
const MARKET2 = MARKET.replace(MARKET_WATCH, "const MARKET_WATCH_MS = 210;");   // 业务改动：去抖 200 → 210ms（经沙箱定时器可观察）
const MARKET_FILE = path.join(RT, "market-config.json"), MARKET_LOCK = MARKET_FILE + ".lock";
const marketGet = (wc, requestId) => wc.requests.push({ action: "market-config-get", requestId });
const marketSet = (wc, requestId, patch) => wc.requests.push({ action: "market-config-set", requestId, patch });
const marketWatches = (h) => h.watches.filter((w) => w.dir === RT);
const marketFrames = (wc) => wc.stateFrames.filter((f) => f.marketSettings);

test("[market-settings] the directory watcher is a generation resource: built at boot, rebuilt by the new generation, released with the old one and on quit", async (t) => {
  const h = harness(t);
  const first = marketWatches(h);
  assert.equal(first.length, 1, "启动：原顶层调用挪进 activate，监听面照常建立");
  const wc = h.addWindow();
  marketGet(wc, "mkt-read");
  marketSet(wc, "mkt-set", { market_enabled: true });
  await h.api.pollPluginRequests();
  await h.flush();
  const read = parseReply(noteReplies(wc, "mkt-read")[0]);
  assert.equal(read.ok, true); assert.equal(read.exists, false, "缺文件：全默认"); assert.equal(read.config.market_enabled, false);
  const set = parseReply(noteReplies(wc, "mkt-set")[0]);
  assert.equal(set.ok, true); assert.equal(set.config.market_enabled, true, "写回执带归一后的配置"); assert.equal(set.id, "mkt-set");
  assert.equal(JSON.parse(h.files.get(MARKET_FILE)).market_enabled, true, "配置落盘");
  assert.equal(h.files.has(MARKET_LOCK), false, "写完锁已释放");
  assert.equal(h.fds.size, 0);
  assert.equal(marketFrames(wc).length, 1, "写路径主动推一帧");
  assert.equal(h.files.has(path.join(RT, ".main-gen", "evidence.json")), true);

  const instance = h.ev().runtimeInstanceId;
  const timersBefore = h.timers.size;
  first[0].fn("rename", "other.txt");   // 在用代（第 1 代）收到一次无关文件事件
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 200), false, "无关文件不排去抖");
  const manifest = h.deployGroup("market-settings", { "domain-market-settings.cjs": MARKET2 });
  h.api.mainRuntimeTick();
  const after = await h.settleGroup("market-settings");
  assert.equal(after.state, "ACTIVE");
  assert.equal(after.generation, 2);
  assert.equal(after.transactionId, manifest.transactionId);
  assert.equal(h.ev().runtimeInstanceId, instance, "同一引导实例：没有重启");
  assert.equal(first[0].closed, 1, "旧代 watcher 随代释放");
  const live = marketWatches(h).filter((w) => !w.closed);
  assert.equal(live.length, 1, "新代重建监听面，没有多建");
  assert.deepEqual(after.resources, { ...IDLE, watchers: 1, listeners: 1 }, "在用代只持有这一个 watcher 及其 error 监听");
  assert.equal(marketFrames(wc).length, 2, "新代接手补推一帧：排水窗口里漏掉的文件事件由此补齐");
  assert.equal(h.api.hotModuleState().hashes["domain-market-settings.cjs"], sha(MARKET2), "重启契约只认在用代持有的字节");
  first[0].fn("rename", "market-config.json");   // 旧代已关的 watcher 迟到的一次事件
  await h.flush();
  assert.equal(h.timers.size, timersBefore, "旧代 watcher 的事件不再触发任何工作");
  live[0].fn("rename", "market-config.json");
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 210), true, "换代后：业务行为真实变化（去抖 210ms）");
  assert.ok(fireTimers(h, 210) >= 1);
  await h.flush();
  assert.equal(marketFrames(wc).length, 3, "去抖到点推一帧");
  marketGet(wc, "mkt-after");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "mkt-after")[0]).config.market_enabled, true, "路由不改：新代读到的是同一份文件");
  h.api.disposePluginOnQuit();   // 退出：原 disposePluginOnQuit 里的 zuMarketWatchStop() 由代际作用域代劳
  assert.equal(live[0].closed, 1, "退出时 watcher 释放");
  assert.equal(h.group("market-settings").state, "SHUTTING_DOWN");
});

test("[market-settings] a write waiting for the config lock holds the swap in the drain stage; it finishes before the switch", async (t) => {
  const h = harness(t);
  h.state.livePids.add(777);   // 行情扩展（别的进程）持有一把新鲜锁
  h.files.set(MARKET_LOCK, JSON.stringify({ pid: 777, token: "ext", createdAt: Date.now() }));
  h.state.mtimes[MARKET_LOCK] = Date.now();
  const wc = h.addWindow();
  marketSet(wc, "mkt-lock", { market_enabled: true });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(noteReplies(wc, "mkt-lock").length, 0, "锁被别人持有：写在等");
  h.deployGroup("market-settings", { "domain-market-settings.cjs": MARKET2 });
  h.api.mainRuntimeTick();
  await h.flush();
  assert.equal(h.group("market-settings").state, "DRAINING", "在途的写没走完：换代停在排水段");
  assert.equal(marketWatches(h)[0].closed, 1, "排水一开始就收监听面");
  assert.ok(fireTimers(h, 25) >= 1, "等锁的重试是操作定时器：排水期照常排上");
  h.files.delete(MARKET_LOCK);   // 持有者放锁
  for (let i = 0; i < 40 && h.group("market-settings").state === "DRAINING"; i++) { fireTimers(h, 25); await h.flush(2); }
  const after = await h.settleGroup("market-settings");
  assert.equal(after.generation, 2, "写走完即切换");
  assert.equal(parseReply(noteReplies(wc, "mkt-lock")[0]).ok, true, "等锁的写由旧代完成后才换代，回执一次");
  assert.equal(JSON.parse(h.files.get(MARKET_FILE)).market_enabled, true, "等锁的写照常落盘");
  assert.equal(h.files.has(MARKET_LOCK), false, "旧代走完 finally：只放自己那把锁，没有残留");
  assert.deepEqual(after.lastOutcome.oldResources, IDLE, "旧代释放后账本归零");
  assert.equal(marketWatches(h).filter((w) => !w.closed).length, 1, "新代重建监听面");
});

test("[market-settings] a candidate failing its health probe rolls back: the old generation resumes with its watcher rebuilt and a catch-up frame", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  marketGet(wc, "mkt-1");
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(marketFrames(wc).length, 0);
  const first = marketWatches(h)[0];
  const PROBE = 'typeof fs.readFileSync === "function" ? { ok: true }';
  assert.equal(MARKET.split(PROBE).length, 2, "夹具锚点：健康探针");
  h.deployGroup("market-settings", { "domain-market-settings.cjs": MARKET.replace(PROBE, 'typeof fs.readFileSync === "function" ? { ok: false, detail: "probe failed" }') });
  h.api.mainRuntimeTick();
  const st = await h.settleGroup("market-settings");
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "resume");
  assert.equal(st.generation, 1, "没切换");
  assert.equal(first.closed, 1, "排水时旧代收掉了监听面");
  const live = marketWatches(h).filter((w) => !w.closed);
  assert.equal(live.length, 1, "旧代 resume：监听面重建，没有多建");
  assert.equal(marketFrames(wc).length, 1, "resume 补推一帧：排水窗口里漏掉的文件事件由此补齐");
  assert.equal(h.api.hotModuleState().hashes["domain-market-settings.cjs"], sha(MARKET), "回退不更新重启契约");
  live[0].fn("rename", "market-status.json");
  await h.flush();
  assert.equal([...h.timers.values()].some((x) => x.ms === 200), true, "回退后仍是旧代在工作（去抖 200ms）");
  marketSet(wc, "mkt-2", { market_enabled: true });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(parseReply(noteReplies(wc, "mkt-2")[0]).ok, true, "旧代照常服务");
});

test("[project-icons/market-settings] a missing domain file answers with the original failure shape and never breaks polling", async (t) => {
  const h = harness(t, { domains: { "domain-project-icons.cjs": null, "domain-market-settings.cjs": null } });
  assert.deepEqual([h.group("project-icons").state, h.group("market-settings").state], ["DISABLED", "DISABLED"]);
  assert.equal(marketWatches(h).length, 0, "域停用：不建监听");
  assert.equal(h.api.hotModuleState().hashes["domain-project-icons.cjs"], undefined);
  assert.equal(h.api.hotModuleState().hashes["domain-market-settings.cjs"], undefined);
  const wc = h.addWindow();
  iconRequest(wc, "ico-off");
  marketSet(wc, "mkt-off", { market_enabled: true });
  wc.requests.push({ action: "noop", requestId: "req-after" });
  await h.api.pollPluginRequests();
  await h.flush();
  assert.equal(wc.requests.length, 0, "请求照常取走");
  assert.deepEqual(parseReply(noteReplies(wc, "ico-off")[0]), { ok: false, error: "io_error", id: "ico-off" }, "图标：原处理器失败形状");
  assert.deepEqual(parseReply(noteReplies(wc, "mkt-off")[0]), { ok: false, error: "market settings action failed", id: "mkt-off" }, "行情：原分发处失败形状");
  assert.ok(wc.pushes.some((js) => js.includes('"id":"req-after"')), "轮询不中断：后续请求照常回执");
  assert.equal(h.files.has(ICONS_FILE) || h.files.has(MARKET_FILE), false, "不落盘");
  assert.equal(h.group("git").state, "ACTIVE", "其它域照常");
});
