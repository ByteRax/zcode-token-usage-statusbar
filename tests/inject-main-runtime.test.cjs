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
const PORCELAIN_61 = ["## main"].concat(Array.from({ length: 61 }, (_, i) => "M  f" + i + ".py")).join("\x00");

function harness(t, opts = {}) {
  const files = new Map(), dirs = new Set([RT]);   // 内存文件系统：监督核协议路径 + 重启契约里的 .cjs（真实字节）
  for (const name of mainRuntime.trackedModules(source)) {
    if (name === "domain-git.cjs") continue;   // 规范路径由 state.domain 提供
    try { files.set(path.join(RT, name), mainRuntime.readRuntimeModule(name)); } catch (e) { /* 仓库里没有的文件按缺失处理 */ }
  }
  files.set(path.join(RT, "runtime_lock.py"), "# 销账脚本在场即可（内容不执行）：--ack-restart 经 execFile 替身记录\n");
  const timers = new Map(), intervals = [], windows = [], execs = [], watches = [], logs = [], acks = [];
  const state = { busy: false, config: "{}", hidden: false, domain: opts.domain || REAL, holdStatus: 0, holdRevparse: 0, held: [] };
  const dirPaths = new Set(["/fixture/repo", "/fixture/repo/.git", "/fixture/parent", "/fixture/parent/a"]);
  const enoent = (p) => Object.assign(new Error("ENOENT: " + p), { code: "ENOENT" });
  let id = 0, configMtime = 1;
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
      if (files.has(key)) return files.get(key);
      throw enoent(key);   // 与真实 fs 一致：不存在的文件抛 ENOENT（监督核据此判定「没有清单」）
    },
    statSync: (file) => {
      const key = String(file);
      if (key === path.join(RT, "config.json")) return { mtimeMs: configMtime, size: 1, isDirectory: () => false };
      return { mtimeMs: 1, size: 1, isDirectory: () => dirs.has(key) || dirPaths.has(key) };
    },
    lstatSync: (file) => {
      const key = String(file);
      if (key === DOMAIN || files.has(key)) return { isFile: () => true, isDirectory: () => false };
      throw enoent(key);
    },
    existsSync: (file) => files.has(String(file)) || dirs.has(String(file)),
    readdirSync: (dir) => {
      const base = String(dir) + path.sep, names = new Set();
      for (const key of [...files.keys(), ...dirs]) if (key.startsWith(base)) names.add(key.slice(base.length).split(path.sep)[0]);
      return [...names];
    },
    mkdirSync: (dir) => { dirs.add(String(dir)); },
    writeFileSync: (file, data) => { files.set(String(file), String(data)); },
    renameSync: (from, to) => { files.set(String(to), files.get(String(from))); files.delete(String(from)); },
    unlinkSync: (file) => { if (!files.delete(String(file))) throw enoent(file); },
    watch: (dir, o, fn) => { const w = { dir, opts: o || {}, fn, closed: 0, on() {}, close() { this.closed++; } }; watches.push(w); return w; },
  };
  let notedAcks = 0;
  const sandbox = {
    __dirname: RT, console: { error: (...a) => logs.push(a.join(" ")) }, Buffer,
    process: { resourcesPath: path.join(FX, "resources"), execPath: process.execPath, pid: 4242, uptime: () => 1, env: {}, platform: process.platform },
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
        app: { getPath: () => path.join(FX, "home"), on() {} },
        // 宿主窗口句柄：内核要求 BrowserWindow 是函数且带 fromWebContents；窗口可见性由 state.hidden 驱动
        BrowserWindow: Object.assign(function BrowserWindow() { }, { fromWebContents: () => ({ isVisible: () => !state.hidden, isMinimized: () => false, isFocused: () => !state.hidden, on() {} }) }),
        webContents: { getAllWebContents: () => windows }, ipcMain: new EventEmitter(),
      };
      if (name === "child_process") return {
        spawn() {
          const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
          p.stdin = new EventEmitter(); p.stdin.writable = true; p.kill = () => {}; return p;
        },
        execFile(cmd, args, o, cb) {
          execs.push({ cmd, args });
          if (args.includes("--ack-restart")) { acks.push(JSON.parse(args[3])); cb(null, "", ""); return; }
          if (args.includes("status") && state.holdStatus > 0) { state.holdStatus--; state.held.push(cb); return; }   // 模拟旧代在途的 git 子进程
          if (args.includes("rev-parse") && state.holdRevparse > 0) { state.holdRevparse--; state.held.push(cb); return; }   // 模拟旧代在途的元数据解析
          cb(null, respond(args), "");
        },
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
  const settle = async () => {
    for (let i = 0; i < 600 && TRANSIENT.includes(git().state); i++) await flush(1, 5);   // 排水有真实时限（800ms），按时间等
    await flush(6);   // 换代后的 replay → gitTick 还要跑完
    return git();
  };
  let seq = 0;
  const deploy = (text, extra = {}) => {   // 部署工具的等价物：写规范路径，最后原子发布 ready 清单
    state.domain = text;
    const manifest = Object.assign({ schema: 1, group: "git", transactionId: "tx" + (++seq), epoch: seq, source: "dev",
      files: [{ name: "domain-git.cjs", sha256: sha(text) }] }, extra);
    files.set(path.join(RT, ".main-gen", "ready", "git.json"), JSON.stringify(manifest));
    return manifest;
  };
  const addWindow = (gitPaths) => {
    const wc = { id: windows.length + 1, gitPaths, requests: [], pushes: [], pathsReads: 0,
      getType: () => "window", isDestroyed: () => false, getURL: () => HOST_URL,
      executeJavaScript: async (js) => {
        if (js.includes("__zusageGitPaths")) { wc.pathsReads++; return JSON.stringify(wc.gitPaths); }
        if (js.includes("__zusagePluginRequests")) return wc.requests.splice(0, 8);
        if (js.startsWith("window.__zusageGitState") || js.startsWith("window.__zusagePluginResult")) wc.pushes.push(js);
        return "null";
      } };
    windows.push(wc);
    return wc;
  };
  const repoWatches = () => watches.filter((w) => w.dir === "/fixture/repo" || w.dir === "/fixture/repo/.git");
  const releaseHeld = (stdout) => { for (const cb of state.held.splice(0)) cb(null, stdout, ""); };
  return { api, state, files, logs, acks, execs, watches, intervals, timers, ev, git, settle, flush, deploy, addWindow, repoWatches, releaseHeld, sandbox,
    notedAcks: () => notedAcks, setConfig: (text) => { state.config = text; configMtime++; } };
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
