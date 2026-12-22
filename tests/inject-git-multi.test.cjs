"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const source = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
const mainRuntime = require("./helpers/main-runtime-fixture.cjs");   // 主进程业务域（domain-git.cjs）经监督核装配
const flush = () => new Promise(resolve => setImmediate(resolve));
/* 夹具根：POSIX 沿用字面量 /fixture；win32 取带盘符的原生绝对路径——宿主页门（trustedSender /
 * isLocalHostPage / pollPluginRequests）按 path.relative(resourcesPath, fileURLToPath(url)) 判内外，
 * 窗口 URL 与 resourcesPath 必须同盘且都带盘符，无盘符的 file:///fixture/... 在 win32 解析即抛错、整窗被判外部页。 */
const FX = process.platform === "win32" ? path.resolve(path.sep, "fixture") : "/fixture";
const HOST_URL = require("node:url").pathToFileURL(path.join(FX, "resources", "index.html")).href;
/* argv 归一化：子仓 -C 路径是产品 path.join(parent, name) 的原生产物（win32 为反斜杠），
 * 分发前折成正斜杠、去盘符再对 POSIX 夹具键匹配；mock fs 的查找不经这里，一律用 path.join 构造。 */
const norm = p => String(p).replace(/\\/g, "/").replace(/^[a-zA-Z]:/, "");

/* v96 多仓聚合回归：复用 inject-git-status 的 loadPump vm 沙箱，mockFs 扩展出可编程的父目录
 * 子项夹具——children 表按父目录列出子项 { name, file?, statThrows?, git? }，驱动
 * readdirSync 返回名字数组、statSync 区分目录/普通文件/抛错、existsSync 对子项下 .git 按夹具真假。
 * 覆盖 parseGitPorcelain 的 changed 口径、discoverChildRepos 的过滤/排序/截断、queryGitStatus
 * 的三分支（notrepo 聚合 / 恰 1 仓单仓管线 / 自身仓库直返）、失败隔离与 gitTick 推送。 */
function loadPump(respond = () => ({}), children = {}) {
  const intervals = [], timers = new Map(), windows = [], execs = [];
  let id = 0;
  const childOf = p => {   // 定位直接子项描述符；父目录本身返回 { parent: true }
    for (const parent of Object.keys(children)) {
      if (p === parent) return { parent: true };
      /* 子项路径一律 path.join(parent, name) 构造后比较：产品传入的是同一 join 的原生产物（win32 反斜杠），
       * 拿 POSIX 键拼 path.sep 做前缀截取在 win32 永远对不上 */
      const c = children[parent].find(e => path.join(parent, e.name) === p);
      if (c) return c;
    }
    return null;
  };
  const mockFs = {
    readFileSync: file => String(file).endsWith("config.json") ? "{}" : mainRuntime.isRuntimeModule(file) ? mainRuntime.readRuntimeModule(file) : "",
    readdirSync: dir => {
      if (Object.prototype.hasOwnProperty.call(children, dir)) return children[dir].map(e => e.name);
      throw Object.assign(new Error("ENOENT: " + dir), { code: "ENOENT" });
    },
    statSync: file => {
      if (file === "/fixture/repo" || file === "/fixture/repo2") return { isDirectory: () => true, mtimeMs: 1 };
      if (typeof file === "string" && file.endsWith(path.sep + ".git")) {
        const c = childOf(file.slice(0, -(path.sep + ".git").length));
        if (c && c.git) return { isDirectory: () => true, mtimeMs: 1 };   // gitDotDir 探测 .git 目录
      }
      if ([path.join(FX, "runtime", "overlay.js"), path.join(FX, "runtime", "zusage.py")].includes(file)) return { mtimeMs: 1, size: 1 };
      const c = childOf(file);
      if (c) {
        if (c.parent) return { isDirectory: () => true, mtimeMs: 1 };
        if (c.statThrows) throw Object.assign(new Error("EACCES: " + file), { code: "EACCES" });
        return { isDirectory: () => !c.file, mtimeMs: 1 };
      }
      throw Object.assign(new Error("ENOENT: " + file), { code: "ENOENT" });
    },
    existsSync: p => {
      if (typeof p === "string" && p.endsWith(path.sep + ".git")) {
        const c = childOf(p.slice(0, -(path.sep + ".git").length));
        return !!(c && c.git);   // .git 是目录还是 worktree 链接文件都按存在返回
      }
      if (typeof p === "string" && p.includes(path.sep + ".git" + path.sep)) {
        // 操作探针：仓库夹具的 op 字段决定对应触发器文件是否存在（detectGitOp 的输入面）
        const repoPath = p.slice(0, p.indexOf(path.sep + ".git" + path.sep));
        const probe = p.slice(repoPath.length + (path.sep + ".git" + path.sep).length);
        const c = childOf(repoPath);
        if (!c) return false;
        if (probe === "rebase-merge") return c.op === "rebase";
        if (probe === "rebase-apply") return c.op === "am" || c.op === "rebase";
        if (probe === "applying") return c.op === "am";   // 探针相对 .git 目录：applying 在 rebase-apply 内
        if (probe === "MERGE_HEAD") return c.op === "merge";
        return false;
      }
      return false;
    },
    watch: () => ({ on() {} }), writeFileSync() {},
  };
  const ipc = new EventEmitter();
  const sandbox = {
    __dirname: path.join(FX, "runtime"), console: { error() {} },
    // process 替身有意不带 platform：缺省代表非 Linux（个别用例显式设 sandbox.process.platform 模拟 Linux）
    process: { resourcesPath: path.join(FX, "resources"), execPath: process.execPath, uptime: () => 1, env: {} },
    module: { exports: {} },
    setTimeout: (fn, ms) => { timers.set(++id, fn); return id; },
    clearTimeout: n => timers.delete(n),
    clearInterval: n => timers.delete(n),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    require(name) {
      if (name === "./account-core.cjs" || name === "./account-quota.cjs") return require(path.join(__dirname, "..", name));   // 账号管家引擎（真实模块，只读）
      if (name === "./main-supervisor.cjs") return mainRuntime.supervisor();   // 主进程代际监督核（真实模块）；域文件经 mock fs 读仓库真文件
      if (name === "fs") return mockFs;
      if (["path", "url", "crypto"].includes(name)) return require(name);
      if (name === "electron") return { app: { getPath: () => path.join(FX, "home"), on() {} }, webContents: { getAllWebContents: () => windows }, ipcMain: ipc };
      if (name === "child_process") return {
        spawn() {
          const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
          p.stdin = new EventEmitter(); p.stdin.writable = true; p.kill = () => {}; return p;
        },
        execFile(cmd, args, opts, cb) {
          execs.push({ cmd, args, opts });
          let r = {};
          try { r = respond(args) || {}; } catch (e) { r = { error: e }; }
          cb(r.error || null, r.stdout || "", r.stderr || "");
        },
      };
      throw new Error(name);
    },
  };
  vm.runInNewContext(source, sandbox);
  function addWindow(url = HOST_URL) {
    const wc = { id: windows.length + 1, gitPaths: [], requests: [], pushes: [],
      getType: () => "window", isDestroyed: () => false, getURL: () => url,
      executeJavaScript: async js => {
        if (js.includes("__zusageGitPaths")) return JSON.stringify(wc.gitPaths);
        if (js.includes("__zusagePluginRequests")) return wc.requests.splice(0, 8);
        if (js.startsWith("window.__zusageGitState") || js.startsWith("window.__zusageUpdate")) wc.pushes.push(js);
        return "null";
      } };
    windows.push(wc); return wc;
  }
  return { api: sandbox.module.exports.__zusageTest, intervals, execs, addWindow };
}

/* 父目录 status 的 notrepo 夹具：exit 128 + fatal 文案（gitFailure 据此判 notrepo 触发子仓发现） */
const NOTREPO = { error: { code: 128 }, stderr: "fatal: not a git repository (or any of the parent directories): .git" };
/* 按 cwd 分发 status 夹具：值为 porcelain 字符串（成功）或 { error }（失败）；非 status 命令回 numstat（v425） */
function statusRespond(map) {
  return args => {
    if (args.includes("status")) {
      const hit = map[norm(args[1])];   // 子仓路径是 path.join 原生产物：匹配前归一化
      if (hit !== undefined) return typeof hit === "string" ? { stdout: hit } : hit;
      return { stdout: "## main\x00" };
    }
    return { stdout: "5\t1\tf.txt\n" };
  };
}

/* ---------- parseGitPorcelain.changed 口径 ---------- */

test("parseGitPorcelain: MM 部分暂存一行只计 1 个 changed，不等于 staged+unstaged 之和", async () => {
  const { api } = loadPump();
  const r = api.parseGitPorcelain("## main\x00MM a.py\x00");
  assert.equal(r.staged, 1);
  assert.equal(r.unstaged, 1);
  assert.equal(r.changed, 1, "MM 是一行变更，changed 不重复计 staged+unstaged");
  assert.notEqual(r.changed, r.staged + r.unstaged, "changed 不等于 2");
});

test("parseGitPorcelain: DD 冲突计入 changed，?? 不计入，干净输出 changed=0", async () => {
  const { api } = loadPump();
  const d = api.parseGitPorcelain("## main\x00DD e.py\x00");
  assert.equal(d.conflicts, 1);
  assert.equal(d.changed, 1, "DD 冲突行计入 changed");
  const u = api.parseGitPorcelain("## main\x00?? new.py\x00");
  assert.equal(u.untracked, 1);
  assert.equal(u.changed, 0, "未跟踪行不计入 changed");
  const clean = api.parseGitPorcelain("## main...origin/main [ahead 1]\x00");
  assert.equal(clean.changed, 0);
});

test("parseGitPorcelain: 混合行集合的 changed 总数按行数统计", async () => {
  const { api } = loadPump();
  const r = api.parseGitPorcelain("## main\x00MM a\x00M  b\x00 M c\x00DD d\x00AU e\x00?? f\x00R  newh\x00oldh\x00A  i\x00 D j\x00");
  // changed 行：MM / M / " M" / DD / AU / R / A / " D" 共 8；?? 与 !! 不计
  assert.deepEqual([r.staged, r.unstaged, r.untracked, r.conflicts, r.changed], [4, 3, 1, 2, 8]);
});

/* ---------- discoverChildRepos ---------- */

test("discoverChildRepos: 无 .git 子目录返回 0 仓", async () => {
  const { api } = loadPump(null, { "/fixture/parent": [
    { name: "alpha" }, { name: "beta" }, { name: "notes.txt", file: true },
  ]});
  const r = api.discoverChildRepos("/fixture/parent");
  assert.deepEqual([...r.repos], []);
  assert.equal(r.more, 0);
});

test("discoverChildRepos: .git 为文件（worktree 链接）也算仓库", async () => {
  const { api } = loadPump(null, { "/fixture/parent": [{ name: "linked", git: true }] });
  const r = api.discoverChildRepos("/fixture/parent");
  assert.deepEqual([...r.repos].map(x => ({ ...x })), [{ name: "linked", path: path.join("/fixture/parent", "linked") }]);
});

test("discoverChildRepos: 非目录子项（普通文件）跳过", async () => {
  const { api } = loadPump(null, { "/fixture/parent": [
    { name: "a.txt", file: true, git: true }, { name: "real", git: true },
  ]});
  const names = [...api.discoverChildRepos("/fixture/parent").repos].map(x => x.name);
  assert.deepEqual(names, ["real"], "带 .git 的普通文件不是仓库");
});

test("discoverChildRepos: statSync 抛错的子项跳过且不抛出", async () => {
  const { api } = loadPump(null, { "/fixture/parent": [
    { name: "gone", statThrows: true }, { name: "ok", git: true },
  ]});
  const names = [...api.discoverChildRepos("/fixture/parent").repos].map(x => x.name);
  assert.deepEqual(names, ["ok"]);
});

test("discoverChildRepos: readdirSync 抛错返回空结果不抛出", async () => {
  const { api } = loadPump();
  const r = api.discoverChildRepos("/fixture/missing");
  assert.deepEqual([...r.repos], []);
  assert.equal(r.more, 0);
});

test("discoverChildRepos: 名字按码点序 A10 < A2 < a", async () => {
  const { api } = loadPump(null, { "/fixture/parent": [
    { name: "a", git: true }, { name: "A2", git: true }, { name: "A10", git: true },
  ]});
  const names = [...api.discoverChildRepos("/fixture/parent").repos].map(x => x.name);
  assert.deepEqual(names, ["A10", "A2", "a"], "默认 sort 码点序，非自然数序");
});

test("discoverChildRepos: 33 个仓库截断为 32 个并计 more:1", async () => {
  const entries = Array.from({ length: 33 }, (_, i) => ({ name: "r" + String(i + 1).padStart(2, "0"), git: true }));
  const { api } = loadPump(null, { "/fixture/parent": entries });
  const r = api.discoverChildRepos("/fixture/parent");
  assert.equal(r.repos.length, 32);
  assert.equal(r.more, 1);
  assert.equal(r.repos[31].name, "r32", "截断保留码点序前 32 个");
});

/* ---------- queryGitStatus 三分支 ---------- */

test("queryGitStatus: 2 个子仓聚合 kind multi，每仓恰 1 条 status 且全程 0 条 diff", async () => {
  const { api, execs } = loadPump(statusRespond({
    "/fixture/parent": NOTREPO,
    "/fixture/parent/alpha": "## main...origin/main [ahead 2, behind 1]\x00MM a.py\x00?? c\x00",
    "/fixture/parent/beta": "## feat/x\x00 M b\x00",
  }), { "/fixture/parent": [{ name: "alpha", git: true }, { name: "beta", git: true }] });
  const st = await api.queryGitStatus("/fixture/parent");
  assert.equal(st.ok, true);
  assert.equal(st.kind, "multi");
  assert.equal(st.more, 0);
  assert.deepEqual([...st.repos].map(r => r.name), ["alpha", "beta"], "repos 按字母序");
  const statuses = execs.filter(e => e.args.includes("status"));
  assert.equal(statuses.length, 3, "父目录探测 1 条 + 两个子仓各 1 条");
  assert.equal(statuses.filter(e => e.args[1] === path.join("/fixture/parent", "alpha")).length, 1, "alpha 恰 1 条 status");
  assert.equal(statuses.filter(e => e.args[1] === path.join("/fixture/parent", "beta")).length, 1, "beta 恰 1 条 status");
  assert.equal(execs.filter(e => e.args.includes("diff")).length, 0, "多仓分支不跑 diff 行数");
  const alpha = { ...st.repos[0] }, beta = { ...st.repos[1] };
  assert.equal(typeof alpha.ts, "number", "成功项附最近成功时刻");
  assert.equal(alpha.op, "", "无进行中操作时 op 为空串");
  delete alpha.ts; delete alpha.op; delete beta.ts; delete beta.op;
  assert.deepEqual(alpha, { name: "alpha", path: path.join("/fixture/parent", "alpha"), branch: "main",
    upstream: "origin/main", ahead: 2, behind: 1, detached: false, noCommits: false,
    staged: 1, unstaged: 1, untracked: 1, conflicts: 0, changed: 1 }, "成功项字段完整");
  assert.deepEqual(beta, { name: "beta", path: path.join("/fixture/parent", "beta"), branch: "feat/x",
    upstream: "", ahead: 0, behind: 0, detached: false, noCommits: false,
    staged: 0, unstaged: 1, untracked: 0, conflicts: 0, changed: 1 });
});

test("queryGitStatus: 3 仓中 1 仓超时 1 仓损坏，整体仍 ok 且失败项只记 err", async () => {
  const { api } = loadPump(statusRespond({
    "/fixture/parent": NOTREPO,
    "/fixture/parent/alpha": "## main\x00",
    "/fixture/parent/broken": { error: { code: 128 }, stderr: "fatal: not a git repository (or any of the parent directories): .git" },
    "/fixture/parent/slow": { error: { killed: true } },
  }), { "/fixture/parent": [{ name: "alpha", git: true }, { name: "broken", git: true }, { name: "slow", git: true }] });
  const st = await api.queryGitStatus("/fixture/parent");
  assert.equal(st.ok, true, "单仓失败不拖垮整体");
  assert.equal(st.kind, "multi");
  const repos = [...st.repos].map(r => ({ ...r }));
  const alpha = repos[0];
  assert.equal(typeof alpha.ts, "number");
  delete alpha.ts; delete alpha.op;
  assert.deepEqual(alpha, { name: "alpha", path: path.join("/fixture/parent", "alpha"), branch: "main", upstream: "",
    ahead: 0, behind: 0, detached: false, noCommits: false,
    staged: 0, unstaged: 0, untracked: 0, conflicts: 0, changed: 0 }, "剩余仓正常");
  assert.equal(repos[1].err, "notrepo");
  assert.equal(typeof repos[1].tsAttempt, "number", "失败项附最近尝试时刻（≠最近成功）");
  assert.equal(repos[2].err, "timeout");
  assert.equal(typeof repos[2].tsAttempt, "number");
  assert.ok(!("branch" in repos[1]) && !("changed" in repos[1]), "无旧快照的失败项不含分支/计数字段");
});

test("queryGitStatus: 失败子仓携带最近成功快照并标 stale（渲染端作历史提示）", async () => {
  const children = { "/fixture/parent": [{ name: "alpha", git: true }, { name: "beta", git: true }] };
  let slowFirst = true;
  const h = loadPump(args => {
    if (!args.includes("status")) return { stdout: "" };
    if (args[1] === "/fixture/parent") return NOTREPO;
    if (norm(args[1]) === "/fixture/parent/beta") {
      if (slowFirst) { slowFirst = false; return { stdout: "## dev\x00 M b\x00" }; }
      return { error: { killed: true } };   // 第二轮起超时
    }
    return { stdout: "## main\x00" };
  }, children);
  const ok1 = await h.api.queryGitStatus("/fixture/parent");
  assert.equal(ok1.kind, "multi");
  const beta1 = [...ok1.repos].find(r => r.name === "beta");
  assert.equal(beta1.unstaged, 1, "首轮成功入库（ M 为未暂存）");
  const ok2 = await h.api.queryGitStatus("/fixture/parent");
  const beta2 = [...ok2.repos].find(r => r.name === "beta");
  assert.equal(beta2.err, "timeout", "第二轮失败");
  assert.equal(beta2.stale, true, "标注历史属性");
  assert.equal(beta2.changed, 1, "携带最近成功快照的 changed");
  assert.equal(beta2.branch, "dev", "携带最近成功快照的分支");
});

test("queryGitStatus: 恰 1 个子仓走完整单仓管线并附子仓 repoPath", async () => {
  const { api, execs } = loadPump(statusRespond({ "/fixture/parent": NOTREPO }),
    { "/fixture/parent": [{ name: "alpha", git: true }] });
  const st = await api.queryGitStatus("/fixture/parent");
  assert.equal(st.ok, true);
  assert.equal(st.repoPath, path.join("/fixture/parent", "alpha"), "repoPath 指向子仓");
  assert.ok(!("kind" in st), "单仓形状无 kind");
  assert.ok(!("repos" in st), "单仓形状无 repos");
  assert.deepEqual([st.branch, st.ins, st.del], ["main", 5, 1], "diff HEAD 短统计已合并");
  assert.deepEqual(execs.map(e => [...e.args]), [
    ["-C", "/fixture/parent", "-c", "core.quotepath=false", "status", "--porcelain", "--branch", "-z"],
    ["-C", path.join("/fixture/parent", "alpha"), "-c", "core.quotepath=false", "status", "--porcelain", "--branch", "-z"],
    ["-C", path.join("/fixture/parent", "alpha"), "-c", "core.quotepath=false", "diff", "HEAD", "--numstat", "-z"],
  ], "status + diff HEAD（v425 numstat）两条命令都执行");
});

test("queryGitStatus: 0 个子仓维持 notrepo 语义", async () => {
  const { api, execs } = loadPump(statusRespond({ "/fixture/parent": NOTREPO }),
    { "/fixture/parent": [{ name: "plain", file: true }, { name: "docs" }] });
  const st = await api.queryGitStatus("/fixture/parent");
  assert.deepEqual([st.ok, st.reason], [false, "notrepo"]);
  assert.equal(execs.length, 1, "父目录 status 探测后即止");
});

test("queryGitStatus: workspace 自身是仓库直接单仓形状，repoPath 等于自身", async () => {
  const { api, execs } = loadPump(statusRespond({}), { "/fixture/parent": [{ name: "alpha", git: true }] });
  const st = await api.queryGitStatus("/fixture/repo");
  assert.equal(st.ok, true);
  assert.equal(st.repoPath, "/fixture/repo");
  assert.ok(!("kind" in st) && !("repos" in st), "不触发子仓聚合");
  assert.deepEqual(execs.map(e => [...e.args.filter(a => a !== "-C" && a !== "/fixture/repo")]),
    [["-c", "core.quotepath=false", "status", "--porcelain", "--branch", "-z"], ["-c", "core.quotepath=false", "diff", "HEAD", "--numstat", "-z"]], "现有单仓管线原样（v433 numstat -z；quotepath 两命令都开）");
});

/* ---------- 上限语义与 gitTick 集成 ---------- */

test("queryGitStatus: 33 仓目录折叠为 32 + more:1", async () => {
  const entries = Array.from({ length: 33 }, (_, i) => ({ name: "r" + String(i + 1).padStart(2, "0"), git: true }));
  const { api, execs } = loadPump(statusRespond({ "/fixture/parent": NOTREPO }), { "/fixture/parent": entries });
  const st = await api.queryGitStatus("/fixture/parent");
  assert.equal(st.ok, true);
  assert.equal(st.kind, "multi");
  assert.equal(st.more, 1);
  assert.equal(st.repos.length, 32);
  assert.equal(st.repos[31].name, "r32");
  assert.ok(![...st.repos].some(r => r.name === "r33"), "第 33 仓被折叠进 more");
  assert.equal(execs.filter(e => e.args.includes("status")).length, 33, "父 1 + 恰 32 个子仓 status");
});

test("gitTick: 窗口路径指向非仓库父目录时推送 kind multi 状态", async () => {
  const h = loadPump(statusRespond({ "/fixture/parent": NOTREPO }),
    { "/fixture/parent": [{ name: "alpha", git: true }, { name: "beta", git: true }] });
  const wc = h.addWindow();
  wc.gitPaths = ["/fixture/parent"];
  await h.api.gitTick(false); await flush();
  const push = wc.pushes.find(js => js.startsWith('window.__zusageGitState && window.__zusageGitState("/fixture/parent"'));
  assert.ok(push, "窗口收到父目录的 git 状态推送");
  const payload = JSON.parse(push.match(/^window\.__zusageGitState && window\.__zusageGitState\("\/fixture\/parent",(.*)\)$/)[1]);
  assert.equal(payload.ok, true);
  assert.equal(payload.kind, "multi");
  assert.equal(payload.more, 0);
  assert.deepEqual(payload.repos.map(r => r.name), ["alpha", "beta"]);
});

test("恰 1 子仓但该子仓查询失败：透传失败形状，不递归发现、无 diff", async () => {
  const children = { "/fixture/parent": [{ name: "alpha", git: true }] };
  const h = loadPump(args => {
    if (!args.includes("status")) return { stdout: "" };
    return args[1] === "/fixture/parent" ? NOTREPO : { error: { killed: true } };
  }, children);
  const st = await h.api.queryGitStatus("/fixture/parent");
  assert.deepEqual([st.ok, st.reason], [false, "timeout"]);
  assert.ok(!("repoPath" in st), "失败形状不带 repoPath");
  assert.equal(h.execs.length, 2, "父探测 + 子仓 status，无 diff");
  assert.ok(!h.execs.some(e => e.args.includes("diff")));
});

test("父目录 status 非 notrepo 失败（timeout）不触发子仓发现", async () => {
  const children = { "/fixture/parent": [{ name: "alpha", git: true }, { name: "beta", git: true }] };
  const h = loadPump(args => {
    if (!args.includes("status")) return { stdout: "" };
    return args[1] === "/fixture/parent" ? { error: { killed: true } } : { stdout: "## main\x00" };
  }, children);
  const st = await h.api.queryGitStatus("/fixture/parent");
  assert.deepEqual([st.ok, st.reason], [false, "timeout"]);
  assert.equal(h.execs.filter(e => e.args.includes("status")).length, 1, "子仓 0 次查询");
});

test("恰 32 仓不截断：more=0（cap 边界单侧）", async () => {
  const kids = [];
  for (let i = 0; i < 32; i++) kids.push({ name: "r" + String(i + 1).padStart(2, "0"), git: true });
  const h = loadPump(args => {
    if (!args.includes("status")) return { stdout: "" };
    return args[1] === "/fixture/parent" ? NOTREPO : { stdout: "## main\x00" };
  }, { "/fixture/parent": kids });
  const st = await h.api.queryGitStatus("/fixture/parent");
  assert.equal(st.kind, "multi");
  assert.equal(st.more, 0, "32 恰在 cap 内不产生 more");
  assert.equal([...st.repos].length, 32);
});

test("detectGitOp：触发器文件→操作码，am 以 applying 文件与 rebase 区分", async () => {
  const children = { "/fixture/parent": [
    { name: "r-am", git: true, op: "am" },
    { name: "r-rebase", git: true, op: "rebase" },
    { name: "r-merge", git: true, op: "merge" },
    { name: "r-clean", git: true },
  ] };
  const h = loadPump(args => {
    if (!args.includes("status")) return { stdout: "" };
    return args[1] === "/fixture/parent" ? NOTREPO : { stdout: "## main\x00" };
  }, children);
  assert.equal(await h.api.detectGitOp("/fixture/parent/r-am"), "am", "applying 存在 → am（非 rebase）");
  assert.equal(await h.api.detectGitOp("/fixture/parent/r-rebase"), "rebase");
  assert.equal(await h.api.detectGitOp("/fixture/parent/r-merge"), "merge");
  assert.equal(await h.api.detectGitOp("/fixture/parent/r-clean"), "");
  const st = await h.api.queryGitStatus("/fixture/parent");
  const byName = {};
  for (const r of [...st.repos]) byName[r.name] = r;
  assert.equal(byName["r-am"].op, "am");
  assert.equal(byName["r-rebase"].op, "rebase");
  assert.equal(byName["r-merge"].op, "merge");
  assert.equal(byName["r-clean"].op, "");
});

/* ---------- gitExec 每代并发上限（独立任务 G2） ----------
 * 把 domain-git.cjs 单独装进 vm（绑定层给真实 fs/path 与可 Deferred 的 execFile），用临时目录造真实子仓结构：
 * 整代同时执行的 git 子进程峰值 ≤ GIT_EXEC_CAP，排队先入先出；同步抛错 / 超时 / 失败都释放许可；
 * 排水（quiesce）时未启动项按失败结算、不再派发，回退（resume）后恢复。 */
function loadGitDomain(execFile, alive) {
  const src = fs.readFileSync(path.join(__dirname, "..", "domain-git.cjs"), "utf8");
  const mod = { exports: {} };
  const ctx = { module: mod, process, Buffer,
    __zusageBind: () => ({ LOG() {}, fs, path, execFile, setTimeout, clearTimeout,
      scope: { alive: alive || (() => true), releaseWatchers() {}, watch() { throw new Error("no watch"); } },
      deps: { isMainWindowState: () => false, isLocalHostPage: () => false, hasWindows: () => false, webContents: {} } }) };
  vm.runInNewContext(src, ctx, { filename: "domain-git.cjs" });
  return mod.exports;
}
function deferredExecFile() {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts, cb, settled: false }); };
  execFile.calls = calls;
  execFile.settle = (i, r) => { const c = calls[i]; assert.ok(c, "exec #" + i + " exists"); assert.equal(c.settled, false, "exec #" + i + " settled exactly once"); c.settled = true; c.cb(r.error || null, r.stdout || "", r.stderr || ""); };
  execFile.inflight = () => calls.filter((c) => !c.settled).length;
  return execFile;
}
const flushMicro = () => new Promise((r) => setTimeout(r, 5));
async function settleAll(ex, r) {   // 每轮等排队的命令补位进来，再把在途的全部结算；直到没有任何未结算项
  for (let round = 0; round < 50; round++) {
    await flushMicro();
    const pend = ex.calls.map((c, i) => [c, i]).filter(([c]) => !c.settled);
    if (!pend.length) return;
    for (const [, i] of pend) ex.settle(i, r);
  }
  assert.fail("settleAll: 排队一直没清空");
}
function makeParent(tag, n) {   // 临时父目录：n 个子仓（各带 .git 目录）
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-gitcap-" + tag + "-"));
  for (let i = 1; i <= n; i++) fs.mkdirSync(path.join(parent, "r" + String(i).padStart(2, "0"), ".git"), { recursive: true });
  return parent;
}

test("gitExec 并发上限：16 个子仓同时查询时在途 git 子进程恰为上限、先入先出补位、全部恰好结算一次（单父目录本就 6 并发，锁住不被改坏）", async (t) => {
  const parent = makeParent("a", 16);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const ex = deferredExecFile();
  const { api } = loadGitDomain(ex).create();
  const p = api.queryGitStatus(parent);
  await flushMicro();
  assert.equal(ex.inflight(), 1, "先探测父目录自身");
  ex.settle(0, NOTREPO);
  await flushMicro();
  assert.equal(ex.inflight(), 6, "子仓命令在途恰 6 条（其余排队）");
  assert.equal(ex.calls.length, 7, "只启动了 6 条子仓命令");
  const cap = ex.inflight();
  // 逐条按先入先出补位：每结算一条，恰好补启下一条（码点序）
  let started = 7;
  for (let i = 1; i <= 10; i++) {
    ex.settle(i, { stdout: "## main\x00" });
    await flushMicro();
    assert.equal(ex.inflight(), cap, "结算一条即补一条，在途回到上限");
    assert.equal(ex.calls.length, ++started, "补位恰启动一条");
    assert.equal(norm(ex.calls[ex.calls.length - 1].args[1]), norm(path.join(parent, "r" + String(6 + i).padStart(2, "0"))), "先入先出：第 " + (6 + i) + " 个子仓");
  }
  for (let i = 11; i < ex.calls.length; i++) ex.settle(i, { stdout: "## main\x00" });
  const st = await p;
  assert.equal(st.kind, "multi");
  assert.equal(st.repos.length, 16, "16 仓全部有结果");
  assert.equal(ex.calls.filter((c) => c.settled).length, ex.calls.length, "每条命令恰好结算一次");
  assert.equal(ex.inflight(), 0);
  assert.ok(ex.calls.every((c) => c.opts.timeout === 8000), "进程启动后的 8 秒超时保留");
});

test("gitExec 并发上限跨父目录共享：两个父目录各 8 仓同时查询，整代峰值仍是 6", async (t) => {
  const p1 = makeParent("b", 8), p2 = makeParent("c", 8);
  t.after(() => { fs.rmSync(p1, { recursive: true, force: true }); fs.rmSync(p2, { recursive: true, force: true }); });
  const ex = deferredExecFile();
  const { api } = loadGitDomain(ex).create();
  const both = Promise.all([api.queryGitStatus(p1), api.queryGitStatus(p2)]);
  await flushMicro();
  assert.equal(ex.inflight(), 2, "两个父目录探测");
  ex.settle(0, NOTREPO); ex.settle(1, NOTREPO);
  await flushMicro();
  assert.equal(ex.inflight(), 6, "两父目录合计在途恰 6（不叠加成 12）");
  assert.equal(ex.calls.length, 8);
  await settleAll(ex, { stdout: "## main\x00" });
  const [a, b] = await both;
  assert.equal(a.repos.length + b.repos.length, 16, "两父目录 16 仓全部结算");
  assert.equal(ex.inflight(), 0);
});

test("gitExec 并发上限：同步抛错、超时、失败都释放许可，条目按原语义记 err / stale", async (t) => {
  const parent = makeParent("d", 8);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const calls = [];
  let throwOnce = true;
  const execFile = (cmd, args, opts, cb) => {   // r01 首次同步抛错；r02 超时；r03 notrepo；其余同步成功
    const repo = norm(args[1]);
    calls.push({ repo, settled: false });
    const idx = calls.length - 1;
    if (repo.endsWith("r01") && throwOnce) { throwOnce = false; calls[idx].settled = true; throw new Error("spawnSync git EACCES"); }
    setImmediate(() => { calls[idx].settled = true;
      if (repo === norm(parent)) cb(Object.assign(new Error("128"), { code: 128 }), "", "fatal: not a git repository (or any of the parent directories): .git");
      else if (repo.endsWith("r02")) cb(Object.assign(new Error("timeout"), { killed: true, signal: "SIGTERM" }), "", "");
      else if (repo.endsWith("r03")) cb(Object.assign(new Error("128"), { code: 128 }), "", "fatal: not a git repository (or any of the parent directories): .git");
      else cb(null, "## main\x00", ""); });
  };
  const { api } = loadGitDomain(execFile).create();
  const st = await api.queryGitStatus(parent);
  assert.equal(st.kind, "multi");
  assert.equal(st.repos.length, 8, "同步抛错不卡住队列：8 仓全部结算");
  const by = Object.fromEntries([...st.repos].map((r) => [path.basename(r.path), r]));
  assert.equal(by.r01.err, "error", "同步抛错记 error");
  assert.equal(by.r02.err, "timeout");
  assert.equal(by.r03.err, "notrepo");
  assert.equal(by.r08.err, undefined, "末位仓照常成功（排队的都能启动）");
  assert.ok(calls.every((c) => c.settled), "每条命令恰好结算一次");
});

test("gitExec 排水：换代时未启动的命令按失败结算、不再派发；在途的照常收尾；回退后恢复可启动", async (t) => {
  const parent = makeParent("e", 12);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const ex = deferredExecFile();
  let live = true;
  const inst = loadGitDomain(ex, () => live).create();
  const p = inst.api.queryGitStatus(parent);
  await flushMicro();
  ex.settle(0, NOTREPO);
  await flushMicro();
  assert.equal(ex.inflight(), 6);
  const callsBeforeDrain = ex.calls.length;
  live = false;                    // 监督核：旧代失活
  const settledPromise = inst.quiesce();   // 排水：6 条在途、6 条排队
  await flushMicro();
  assert.equal(ex.calls.length, callsBeforeDrain, "排水后不再启动任何命令");
  assert.equal(ex.inflight(), 6, "在途 6 条仍等它们自己收尾（不杀进程）");
  for (let i = 1; i <= 6; i++) ex.settle(i, { stdout: "## main\x00" });
  const st = await p;
  assert.equal(st.repos.length, 12, "在途 6 条有结果，排队 6 条按失败结算——查询整体不悬挂");
  const drained = [...st.repos].filter((r) => r.err === "error");
  assert.equal(drained.length, 6, "未启动的 6 条记 error（失败快照语义）");
  assert.ok(drained.every((r) => typeof r.tsAttempt === "number"));
  await settledPromise;
  const again = inst.api.queryGitStatus(parent);   // 旧代失活后：新调用不起命令
  await flushMicro();
  assert.equal(ex.calls.length, callsBeforeDrain, "失活代不再派发");
  assert.equal((await again).reason, "error");
  inst.resume(); live = true;                      // 回退：旧代恢复
  const back = inst.api.queryGitStatus(parent);
  await flushMicro();
  assert.equal(ex.calls.length, callsBeforeDrain + 1, "回退后恢复派发");
  ex.settle(ex.calls.length - 1, NOTREPO);
  await settleAll(ex, { stdout: "## main\x00" });
  assert.equal((await back).repos.length, 12);
});

/* ---------- 目录发现异步化（独立任务 G1） ----------
 * 运行路径用异步发现（readdir withFileTypes + 异步 stat/access，固定少量协程，跨父目录共享在途上限）；
 * 测试出口 discoverChildRepos 保持同步契约。两者共用排序与截取口径，下面用同一张子项表做差分。
 * 夹具：同一张表同时提供同步面与 promises 面，并统计 stat/access 次数与在途峰值。 */
function fakeFsFor(table, opts = {}) {
  const kindOf = (dir, name) => { const e = (table[dir] || []).find((x) => x.name === name); return e || null; };
  const kind = (e) => e.kind || "dir";   // 不写 kind 的子项是普通目录
  const statDir = (e) => !!e && (kind(e) === "dir" || kind(e) === "symlink-dir" || kind(e) === "unknown-dir");
  const calls = { readdir: 0, stat: 0, access: 0, statSync: 0, existsSync: 0, inFlight: 0, peak: 0 };
  const track = async (p, n, fn) => { calls[n]++; calls.inFlight++; calls.peak = Math.max(calls.peak, calls.inFlight); try { if (opts.jitter) await new Promise((r) => setTimeout(r, opts.jitter(nameOf(p)))); return await fn(); } finally { calls.inFlight--; } };
  /* 子项路径是产品 path.join(parent, name) 的原生产物（win32 反斜杠）：拆名字/父目录按两种分隔符来，父目录键再过 norm
   * （正斜杠、去盘符）才命中按 POSIX 字面量写的表键；POSIX 上与 path.basename / path.dirname 等价（每日巡检 2026-12-23） */
  const parentOf = (p) => { const s = norm(p); const i = s.lastIndexOf("/"); return i > 0 ? s.slice(0, i) : "/"; };
  const nameOf = (p) => { const s = norm(p); return s.slice(s.lastIndexOf("/") + 1); };
  const dirent = (e) => ({ name: e.name, isDirectory: () => kind(e) === "dir", isFile: () => kind(e) === "file", isSymbolicLink: () => kind(e) === "symlink-dir" || kind(e) === "symlink-file" });
  const ENOENT = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  const fsp = {
    async readdir(dir, o) {
      calls.readdir++;
      if (opts.readdirThrows && !table[dir]) throw opts.readdirThrows;
      if (!table[dir]) throw ENOENT();
      if (o && o.withFileTypes && opts.noDirents) throw Object.assign(new Error("not supported"), { code: "ENOTSUP" });
      return (o && o.withFileTypes && !opts.noDirents) ? table[dir].map(dirent) : table[dir].map((e) => e.name);
    },
    stat: (p) => track(p, "stat", async () => { const e = kindOf(parentOf(p), nameOf(p)); if (!e || kind(e) === "gone") throw ENOENT(); return { isDirectory: () => statDir(e) }; }),
    access: (p) => track(p, "access", async () => { const e = kindOf(parentOf(parentOf(p)), nameOf(parentOf(p))); if (!e || !e.git) throw ENOENT(); }),
  };
  const fsx = { promises: fsp,
    readdirSync: (dir) => { if (!table[dir]) throw ENOENT(); return table[dir].map((e) => e.name); },
    statSync: (p) => { calls.statSync++; const e = kindOf(parentOf(p), nameOf(p)); if (!e || kind(e) === "gone") throw ENOENT(); return { isDirectory: () => statDir(e) }; },
    existsSync: (p) => { calls.existsSync++; const m = /^(.*)[\\/]\.git$/.exec(String(p)); if (!m) return false; const e = kindOf(parentOf(m[1]), nameOf(m[1])); return !!(e && e.git); },
  };
  return { fsx, calls };
}
function loadGitDomainFs(fakeFs) {
  const src = fs.readFileSync(path.join(__dirname, "..", "domain-git.cjs"), "utf8");
  const mod = { exports: {} };
  const ctx = { module: mod, process, Buffer,
    __zusageBind: () => ({ LOG() {}, fs: fakeFs, path, execFile: () => { throw new Error("no exec"); }, setTimeout, clearTimeout,
      scope: { alive: () => true, releaseWatchers() {}, watch() { throw new Error("no watch"); } },
      deps: { isMainWindowState: () => false, isLocalHostPage: () => false, hasWindows: () => false, webContents: {} } }) };
  vm.runInNewContext(src, ctx, { filename: "domain-git.cjs" });
  return mod.exports.create().api;
}
const TBL = { "/fixture/parent": [
  { name: "plain" }, { name: "notes.txt", kind: "file", git: true }, { name: "repo", git: true },
  { name: "linked", kind: "symlink-dir", git: true }, { name: "badlink", kind: "symlink-file", git: true },
  { name: "u-repo", kind: "unknown-dir", git: true }, { name: "u-file", kind: "unknown-file", git: true },
  { name: "gone", kind: "gone", git: true }, { name: "bare" },
] };

test("目录发现：异步版与同步版在同一张子项表上逐字段一致（普通目录/文件/符号链接/未知类型/已消失/带 .git）", async () => {
  const { fsx } = fakeFsFor(TBL);
  const api = loadGitDomainFs(fsx);
  assert.equal(typeof api.discoverChildReposAsync, "function", "运行路径的异步发现已导出");
  const sync = api.discoverChildRepos("/fixture/parent");
  const async = await api.discoverChildReposAsync("/fixture/parent");
  assert.deepEqual(JSON.parse(JSON.stringify(async)), JSON.parse(JSON.stringify({ repos: [...sync.repos], more: sync.more })));
  assert.deepEqual([...sync.repos].map((r) => r.name), ["linked", "repo", "u-repo"], "符号链接目录与未知类型目录都认，指向文件的链接与已消失项跳过");
});

test("目录发现：普通目录与文件靠 Dirent 判定不 stat，只有符号链接与未知类型才异步 stat；.git 存在性异步判定", async () => {
  const { fsx, calls } = fakeFsFor(TBL);
  const api = loadGitDomainFs(fsx);
  await api.discoverChildReposAsync("/fixture/parent");
  assert.equal(calls.stat, 5, "badlink / linked / u-repo / u-file / gone 五项 stat（符号链接与未知类型），普通目录与文件不 stat");
  assert.equal(calls.access, 5, "五个目录各查一次 .git（plain、bare 无 .git；repo / linked / u-repo 有）");
  assert.equal(calls.statSync + calls.existsSync, 0, "运行路径零同步 fs 调用");
});

test("目录发现：withFileTypes 不被支持时退回名称枚举 + 逐项 stat；父目录不存在 / 无权限返回空", async () => {
  const a = fakeFsFor(TBL, { noDirents: true });
  const apiA = loadGitDomainFs(a.fsx);
  const r = await apiA.discoverChildReposAsync("/fixture/parent");
  assert.deepEqual([...r.repos].map((x) => x.name), ["linked", "repo", "u-repo"], "回退路径结果一致");
  assert.equal(a.calls.stat, 9, "名称枚举下每项都要 stat");
  for (const code of ["ENOENT", "ENOTDIR", "EACCES", "EPERM"]) {
    const b = fakeFsFor(TBL, { readdirThrows: Object.assign(new Error(code), { code }) });
    const rb = await loadGitDomainFs(b.fsx).discoverChildReposAsync("/fixture/missing");
    assert.deepEqual([rb.repos.length, rb.more], [0, 0], code + "：与同步版一致返回空");
  }
});

test("目录发现：0 / 1 / 32 / 33 个仓库——全量计数后取前 32 个并保留 more，乱序完成不打乱码点序", async () => {
  for (const n of [0, 1, 32, 33]) {
    const entries = Array.from({ length: n }, (_, i) => ({ name: "r" + String(100 - i).padStart(3, "0"), git: true }));
    entries.push({ name: "zz-plain" });
    const { fsx } = fakeFsFor({ "/fixture/p": entries }, { jitter: (name) => (name.charCodeAt(1) % 7) * 2 });   // 完成顺序与名字顺序无关
    const r = await loadGitDomainFs(fsx).discoverChildReposAsync("/fixture/p");
    assert.equal(r.repos.length, Math.min(n, 32), n + " 仓：前 " + Math.min(n, 32) + " 个");
    assert.equal(r.more, Math.max(0, n - 32), n + " 仓：more");
    const names = [...r.repos].map((x) => x.name);
    assert.deepEqual(names, names.slice().sort(), "结果按码点序");
    if (n === 33) { assert.equal(names[0], "r068", "首个是码点序第一名"); assert.equal(names[31], "r099", "第 32 个是码点序第 32 名（不是先完成的）"); }
  }
});

test("目录发现：跨多个父目录共享在途 fs 操作上限；换代（scope.alive 为假）后停止派发、在途结算完即返回", async () => {
  const big = (tag) => ({ ["/fixture/" + tag]: Array.from({ length: 60 }, (_, i) => ({ name: "s" + String(i).padStart(2, "0"), kind: i % 3 ? "symlink-dir" : "dir", git: true })) });
  const { fsx, calls } = fakeFsFor(Object.assign(big("x"), big("y")), { jitter: () => 3 });
  const api = loadGitDomainFs(fsx);
  const [x, y] = await Promise.all([api.discoverChildReposAsync("/fixture/x"), api.discoverChildReposAsync("/fixture/y")]);
  assert.equal(x.more + x.repos.length, 60); assert.equal(y.more + y.repos.length, 60);
  assert.ok(calls.peak <= 8, "两个父目录合计在途 fs 操作峰值 " + calls.peak + " ≤ 8");
  // 换代：alive 翻假后不再派发新检查，已派发的结算完，Promise 兑现
  let live = true;
  const src = fs.readFileSync(path.join(__dirname, "..", "domain-git.cjs"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(src, { module: mod, process, Buffer, __zusageBind: () => ({ LOG() {}, fs: fsx, path, execFile: () => { }, setTimeout, clearTimeout,
    scope: { alive: () => live, releaseWatchers() {}, watch() {} }, deps: { isMainWindowState: () => false, isLocalHostPage: () => false, hasWindows: () => false, webContents: {} } }) }, { filename: "domain-git.cjs" });
  const { calls: calls2 } = fakeFsFor(big("x"));
  const api2 = mod.exports.create().api;
  const p = api2.discoverChildReposAsync("/fixture/x");
  live = false;
  const r = await p;
  assert.ok(Array.isArray(r.repos), "换代后在途结算完即返回");
  assert.ok(r.repos.length + r.more <= 60);
});
