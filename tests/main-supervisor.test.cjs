"use strict";
/* 主进程代际监督核（main-supervisor.cjs）单元测试：真目录、假时钟、可控的假域模块。
 * 覆盖 main-hot/scenarios.json 里属于监督核机制的 BOOT / STAGE / SWAP / BUSY / RESOURCE 场景；
 * 内核接线与真实域见 tests/inject-main-runtime.test.cjs 和各域自己的测试。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { ABI, createMainRuntime, createScope, staticGuard, stripForScan } = require("../main-supervisor.cjs");

const FILE = "domain-demo.cjs";
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
/* 与内核 inject-main.cjs 同款的编译入口：在本 realm 用 new Function 按 CJS 形参包装 */
const compileDomain = (text, name) => new Function("module", "exports", "__dirname", "__filename", "require", "__zusageBind",
  text + "\n//# sourceURL=" + name);
const TRANSIENT = ["VALIDATING", "PREPARED", "DRAINING", "SWITCHING", "VERIFYING", "ROLLING_BACK"];
const ZERO = { timeouts: 0, intervals: 0, watchers: 0, children: 0, listeners: 0, abortControllers: 0, disposers: 0, operations: 0 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* 本进程此刻打开的文件描述符数（macOS／Linux 可量；Windows 上量不了返回 None）。换代不留下句柄＝数量回到起点 */
function fdCount() {
  try {
    for (const dir of ["/dev/fd", "/proc/self/fd"]) if (fs.existsSync(dir)) return fs.readdirSync(dir).length;
  } catch (e) { /* 量不了就返回 null */ }
  return null;
}
const rssMb = () => Math.round(process.memoryUsage.rss() / 1048576);
const turns = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };   // 有界事件循环轮数（不按时间等）
async function settle(rt, id = "demo") {   // 等在途事务走到终态（排水有真实时限，按时间等），再多让一拍让事务收尾
  for (let i = 0; i < 1000 && TRANSIENT.includes(rt.status(id).state); i++) await sleep(2);
  await sleep(2);
  return rt.status(id);
}
/* 带上限的轮询：读到想要的状况才返回 true，到上限返回 false（断言紧跟其后，不用固定 sleep 等异步效果） */
async function until(read, limitMs = 4000) {
  for (const end = Date.now() + limitMs; ; ) {
    if (read()) return true;
    if (Date.now() > end) return false;
    await sleep(2);
  }
}

function fakeTimers() {
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) { const id = ++seq; pending.set(id, { fn, ms, interval: false }); return id; },
    clearTimeout(id) { pending.delete(id); },
    setInterval(fn, ms) { const id = ++seq; pending.set(id, { fn, ms, interval: true }); return id; },
    clearInterval(id) { pending.delete(id); },
    fire(id) { const t = pending.get(id); if (!t) return false; if (!t.interval) pending.delete(id); t.fn(); return true; },
    get size() { return pending.size; },
  };
}
/* 没有写能力的文件系统：运行目录只读（受保护安装）时的形态 */
function readOnlyFs() {
  const out = Object.create(null);
  for (const key of Object.keys(fs)) {
    if (typeof fs[key] === "function" && !/^(mkdirSync|writeFileSync|renameSync|unlinkSync|rmSync)$/.test(key)) out[key] = fs[key];
  }
  return out;
}
/* rename 撞上读者的文件系统（Windows：目标被别的句柄打开时 renameSync 报 EPERM）：只对 evidence.json，读者由用例拿放 */
function readerCollisionFs() {
  const out = Object.create(null);
  for (const key of Object.keys(fs)) if (typeof fs[key] === "function") out[key] = fs[key];
  let holding = false;   // 读者是否正拿着 evidence.json
  out.renameSync = (from, to) => {
    if (holding && String(to).endsWith("evidence.json")) {
      throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    }
    return fs.renameSync(from, to);
  };
  out.hold = () => { holding = true; };
  out.release = () => { holding = false; };
  return out;
}
/* 假域模块：顶层只有声明；各生命周期钩子由用例注入片段（都用 LOG 留痕） */
function demoSource(o = {}) {
  const version = JSON.stringify(o.version || "v1");
  const factory = o.factory || `module.exports = { id: ${JSON.stringify(o.id || "demo")}, abi: ${o.abi === undefined ? String(ABI) : JSON.stringify(o.abi)},
    dependencies: ${JSON.stringify(o.dependencies || [])}, stateVersion: ${o.stateVersion || 1},
    create() {
      return {
        prepare() { ${o.prepare || ""} },
        activate(scope) {
          live = true; active = scope;
          ${o.activate || ""}
        },
        health() { ${o.health || "return { ok: true };"} },
        quiesce() { ${o.quiesce || ""} },
        resume() { ${o.resume || ""} },
        exportState() { ${o.exportState || "return undefined;"} },
        importState(prev) { ${o.importState || ""} },
        replay(prev) { ${o.replay || ""} },
        dispose() { ${o.dispose || ""} },
        api: { parse, version: () => ${version},
          arm(ms) { return setTimeout(() => { ticks++; }, ms); },
          ticks: () => ticks, alive: () => active !== null && active.alive(),
          run(cmd, cb) { return execFile(cmd, [], {}, cb); },
          hang() { return new Promise((resolve) => { ctl.release = resolve; }); } },
      };
    },
  };`;
  return `"use strict";
const { LOG, execFile, setTimeout${o.extraServices || ""}, deps: { tag, ctl${o.extraDeps || ""} } } = __zusageBind(module);
${o.top || ""}
let live = false, active = null, ticks = 0;
function parse(text) { return { version: ${version}, tag, value: String(text).length }; }
${factory}
`;
}
const GATED_QUIESCE = "return new Promise((resolve) => { ctl.gate = resolve; });";

/* Windows 的 rmSync 撞只读文件直接 EPERM 且整树一个都不删（maxRetries 也无效），而快照里的域文件
 * 恰恰是 0o444（main-supervisor 的 last-known-good 防改设计）：拆卸前先把整棵树的写位放开再删
 * （0o200 属主写位：Windows 清只读属性，POSIX 不做全局放宽），否则每台 Windows 上每次全量都会因
 * after 钩子失败挂 35 条，还在 %TEMP% 留下 msup-* 目录。 */
function rmTree(root) {
  const walk = (dir) => {
    let names; try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      const p = path.join(dir, name);
      let st; try { st = fs.lstatSync(p); } catch (e) { continue; }
      if (st.isSymbolicLink()) continue;   // chmod 会跟着链接改到目标；rmSync 对目录 junction 会顺链删目标内容（与改前基线一致，夹具不产生 junction）
      if (st.isDirectory()) walk(p);
      try { fs.chmodSync(p, st.isDirectory() ? 0o700 : 0o200); } catch (e) { }
    }
  };
  walk(root);
  try { fs.chmodSync(root, 0o700); } catch (e) { }
  fs.rmSync(root, { recursive: true, force: true });
}

/* 文件符号链接建不建得了按真实能力探测（与 extension-market 的 D26 门同一口径，不按平台猜）：
 * Windows 未开开发者模式 / 无 SeCreateSymbolicLinkPrivilege 时 symlinkSync 报 EPERM，建不了的
 * 机器跳过符号链接用例并写明原因；其余错误（磁盘、临时目录瞬时故障）照常抛出，不悄悄跳成假绿。 */
let symlinkFileAvailable_;
function symlinkFileAvailable() {
  if (symlinkFileAvailable_ === undefined) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msup-symlink-probe-"));
    try {
      const target = path.join(dir, "target.cjs");
      fs.writeFileSync(target, "x");
      fs.symlinkSync(target, path.join(dir, "link.cjs"));
      symlinkFileAvailable_ = fs.lstatSync(path.join(dir, "link.cjs")).isSymbolicLink();
    } catch (e) {
      if (!(e && (e.code === "EPERM" || e.code === "EACCES"))) throw e;
      symlinkFileAvailable_ = false;
    } finally {
      rmTree(dir);
    }
  }
  return symlinkFileAvailable_;
}
const needSymlink = () => !symlinkFileAvailable() && "本机建不了文件符号链接（Windows 未开开发者模式 / 无 SeCreateSymbolicLinkPrivilege 时 symlinkSync 报 EPERM）";

function fixture(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msup-"));
  t.after(() => rmTree(dir));
  const timers = fakeTimers();
  const logs = [], commits = [], kills = [];
  const ctl = {};
  const state = { busy: false, reloadAllowed: true, onBusyCheck: null };
  const write = (text, name = FILE) => fs.writeFileSync(path.join(dir, name), text);
  write(demoSource({ version: "v1" }));
  let seq = 0;
  const deps = { tag: "kernel-tag", ctl };
  const groups = opts.groups || [{ id: "demo", files: [FILE], services: ["LOG", "execFile"], deps, drainMs: opts.drainMs || 40, drainTimeout: opts.drainTimeout }];
  const rt = createMainRuntime({
    here: dir, fs: opts.fs || fs, compile: compileDomain, log: (m) => logs.push(String(m)),
    services: {
      LOG: (...a) => logs.push("LOG " + a.join(" ")),
      execFile: (cmd) => { const child = new EventEmitter(); child.kill = () => { kills.push(cmd); }; return child; },
    },
    timers, groups,
    isBusy: () => { if (state.onBusyCheck) state.onBusyCheck(); return state.busy; },
    hotReloadAllowed: () => state.reloadAllowed,
    identity: () => ({ pid: 4242, startedAt: 7 }),
    onCommitted: (id, gen, old) => commits.push({ id, gen, old }),
  });
  const readyFile = path.join(dir, ".main-gen", "ready");
  const ready = (text, extra = {}, as = "demo") => {   // 发布 ready 清单（as = 清单文件名，用来造 group 不符）
    const manifest = Object.assign({ schema: 1, group: "demo", transactionId: "tx" + (++seq), epoch: seq, source: "dev",
      files: [{ name: FILE, sha256: sha(text) }] }, extra);
    fs.mkdirSync(readyFile, { recursive: true });
    fs.writeFileSync(path.join(readyFile, as + ".json"), JSON.stringify(manifest));
    return manifest;
  };
  const manifestOnDisk = () => fs.existsSync(path.join(readyFile, "demo.json"));
  const snapDirs = () => fs.readdirSync(path.join(dir, ".main-gen", "demo")).filter((n) => fs.statSync(path.join(dir, ".main-gen", "demo", n)).isDirectory());
  return { dir, rt, logs, commits, kills, ctl, state, timers, write, ready, manifestOnDisk, snapDirs, ev: () => rt.status("demo") };
}

/* ---------- 词法扫描与静态守卫 ---------- */

test("stripForScan blanks comments, strings, templates and regex literals but keeps code and newlines", () => {
  const src = [
    "const a = 1; // require(1) fs.watch(x)",
    "/* eval(2) */ const b = 'c\\\\\" require(3)';",
    "const c = \"// not a comment /* nor this */\";",
    "const d = `line ${'e} } f')} more ${ { g: 1 }.g } tail`;",
    "const re = /[\"'/]/g; const h = 4 / 2 / 1;",
    "const i = x\n  / 2;",
  ].join("\n");
  const out = stripForScan(src);
  assert.equal(out.split("\n").length, 7, "行数不变");
  assert.equal(/require|eval|fs\.watch|not a comment/.test(out), false);
  assert.equal(out.split("\n")[1].trim().startsWith("const b ="), true);
  assert.equal(/line|more|tail/.test(out.split("\n")[3]), false, "模板正文整段抹空");
  assert.equal(out.split("\n")[4].includes("const h = 4 / 2 / 1;"), true, "除号不被当成正则");
  assert.equal(out.split("\n")[6], "  / 2;", "换行后的 / 仍是除号");
});

test("staticGuard accepts a well-formed domain (including tricky literals) and returns null", () => {
  const body = [
    "/* 说明：文中提到 require(\"fs\") 与 eval 只是在注释里 */",
    "const { LOG, fs } = __zusageBind(module);",
    "const note = '字符串里的 require(1) / new Function(2) / fs.watch(3) 不算';",
    "const tpl = `样式",
    "body { color: red; }",
    "setInterval(f, 1000);",
    "`;",
    "const re = /[\"']/;",
    "function probe(s) { return /require\\s*\\(/.test(s) && /\\//.test(s); }",
    "async function later() { return await Promise.resolve(1); }",
    "class Thing { run() { if (globalThis.__zusageRead) return 1; } }",
    "let cached = globalThis.__zusageRead;",
    "module.exports = {",
    "  id: \"demo\",",
    "};",
    "}",
  ].join("\n");
  assert.equal(staticGuard({ name: FILE, text: "\"use strict\";\n" + body }), null);
  assert.equal(staticGuard({ name: FILE, text: "\n'use strict';\nconst a = 1;\n" }), null);
});

test("staticGuard refuses host capabilities that are not bound to the generation (timers, child process entry points)", () => {
  const guard = (text) => staticGuard({ name: FILE, text });
  const bound = '"use strict";\nconst { LOG, setTimeout, clearTimeout, spawn, deps: { tag, ctl } } = __zusageBind(module);\n';
  assert.equal(guard(bound + 'function f() { const t = setTimeout(g, 1); clearTimeout(t); return spawn("x", []); }\n'), null);
  assert.match(guard('"use strict";\nfunction f() { return setTimeout(g, 1); }\n'), /宿主能力未经绑定：setTimeout/);
  assert.match(guard('"use strict";\nconst { LOG } = __zusageBind(module);\nfunction f() { return execFile("git", []); }\n'), /宿主能力未经绑定：execFile/);
  assert.match(guard(bound.replace("setTimeout, ", "") + 'const t = setInterval(g, 1);\n'), /宿主能力未经绑定：setInterval/);
  assert.match(guard('"use strict";\nfunction f() { return Promise.resolve().then(() => queueMicrotask(g)); }\n'), /宿主能力未经绑定：queueMicrotask/);
  // 合法形近：作用域成员访问、模板与注释里的同名词、绑定名当值传递
  assert.equal(guard(bound + 'function f(s) { s.setTimeout(g, 1); const q = `setTimeout(x)`; /* setTimeout(1) */ const o = { at: setTimeout }; return o; }\n'), null);
});

test("staticGuard flags missing strict mode, top-level side effects and forbidden calls", () => {
  const guard = (text) => staticGuard({ name: FILE, text });
  assert.match(guard("const a = 1;\n"), /"use strict"/);
  assert.match(guard("\"use strict\";\nsetInterval(f, 1000);\n"), /顶层副作用语句（第 2 行）/);
  assert.match(guard("\"use strict\";\nif (typeof module === \"object\") { module.exports.__x = 1; }\n"), /顶层副作用语句（第 2 行）/);
  assert.match(guard("\"use strict\";\n(function () { LOG(1); })();\n"), /顶层副作用语句（第 2 行）/);
  assert.match(guard("\"use strict\";\nconst a = 1;\ntry { LOG(1); } catch (e) { }\n"), /顶层副作用语句（第 3 行）/);
  assert.match(guard("\"use strict\";\nfunction f() { return require (\"fs\"); }\n"), /require/);
  assert.match(guard("\"use strict\";\nfunction f() { return require/*c*/(\"fs\"); }\n"), /require/);
  assert.match(guard("\"use strict\";\nconst t = `x ${require(\"fs\")} y`;\n"), /require/);
  assert.match(guard("\"use strict\";\nconst a = eval(\"1\");\n"), /eval/);
  assert.match(guard("\"use strict\";\nconst F = new Function(\"x\");\n"), /Function 构造/);
  assert.match(guard("\"use strict\";\nfunction f() { return fs.watch(dir, cb); }\n"), /fs\.watch/);
  assert.match(guard("\"use strict\";\nfunction f() { ipcMain.on(\"x\", g); }\n"), /ipcMain 监听/);
  assert.match(guard("\"use strict\";\nfunction f() { app.on(\"x\", g); }\n"), /app 监听/);
  assert.match(guard("\"use strict\";\nfunction f() { process.on(\"exit\", g); }\n"), /process 监听/);
  assert.match(guard("\"use strict\";\nfunction f() { globalThis.__zusageLeak = 1; }\n"), /写 globalThis/);
  // 形近但合法：不是 require 调用、不是 fs.watch
  assert.equal(guard("\"use strict\";\nconst a = requires(1), b = fs.watcher, c = myapp.on(\"x\", g);\nconst d = { require: 1 };\n"), null);
});

/* ---------- 资源作用域 ---------- */

test("createScope: nothing registers before activate; quiesced and disposed generations are fenced; dispose releases everything once", () => {
  const timers = fakeTimers(), closed = [], killed = [], disposed = [], aborted = [];
  const scope = createScope(7, { timers, fs: { watch: (dir) => ({ close() { closed.push(dir); } }) } });
  const emitter = new EventEmitter();
  assert.throws(() => scope.setTimeout(() => {}, 1), /generation 7: timer registered before activate/);
  assert.throws(() => scope.setInterval(() => {}, 1), /registered before activate/);
  assert.throws(() => scope.watch("/repo", {}, () => {}), /registered before activate/);
  assert.throws(() => scope.on(emitter, "ping", () => {}), /registered before activate/);
  assert.throws(() => scope.abortController(), /registered before activate/);
  assert.equal(scope.stats.early, 5);
  scope._arm();
  let runs = 0, pings = 0;
  scope.setTimeout(() => {}, 1000);
  const interval = scope.setInterval(() => { runs++; }, 500);
  scope.watch("/repo", { recursive: true }, () => {});
  scope.on(emitter, "ping", () => { pings++; });
  const ac = scope.abortController();
  ac.signal.addEventListener("abort", () => aborted.push(1));
  scope.addDisposer(() => disposed.push("a"));
  scope.addDisposer(() => disposed.push("b"));
  const child = new EventEmitter();
  child.kill = () => { killed.push(1); };
  scope.trackChild(child);
  assert.equal(scope.alive(), false, "装配期可登记资源，但副作用尚未放行");
  assert.deepEqual(scope.counts(), { timeouts: 1, intervals: 1, watchers: 1, children: 1, listeners: 1, abortControllers: 1, disposers: 2, operations: 0 });
  emitter.emit("ping");
  assert.equal(pings, 0, "门控关闭时事件回调不执行");
  scope._open();
  assert.equal(scope.alive(), true);
  emitter.emit("ping");
  assert.equal(pings, 1);
  scope._quiesce();
  assert.equal(scope.setTimeout(() => {}, 1), 0, "排水期登记定时器被丢弃");
  assert.equal(scope.setInterval(() => {}, 1), 0);
  assert.equal(scope.watch("/x", {}, () => {}), null);
  timers.fire(interval);
  emitter.emit("ping");
  assert.equal(runs, 0, "排水期在册定时器触发也不执行");
  assert.equal(pings, 1);
  assert.equal(scope.stats.fenced, 3);
  scope._reopen();
  timers.fire(interval);
  assert.equal(runs, 1, "回退后旧代恢复工作");
  scope.watch("/again", {}, () => {});
  scope.releaseWatchers();
  assert.equal(scope.counts().watchers, 0, "排水主动释放 watcher 并出册");
  /* 域自己 kill 过的子进程出册：释放阶段不重复 kill；没出册的仍由作用域兜底回收 */
  const handled = new EventEmitter();
  handled.kill = () => { killed.push(2); };
  scope.trackChild(handled);
  scope.releaseChild(handled);
  assert.equal(scope.counts().children, 1, "域已收尾的子进程出册，兜底只留给没出册的");
  scope.dispose("test");
  assert.equal(timers.size, 0);
  assert.deepEqual(closed, ["/repo", "/again"], "出册后释放阶段不重复关");
  assert.deepEqual(killed, [1], "没出册的子进程兜底 kill 一次；域已收尾出册的不重复 kill");
  assert.equal(emitter.listenerCount("ping"), 0);
  assert.deepEqual(aborted, [1]);
  assert.deepEqual(disposed, ["b", "a"], "释放器后进先出");
  assert.deepEqual(scope.counts(), ZERO);
  assert.equal(scope.alive(), false);
  scope.dispose("again");
  assert.deepEqual(killed, [1], "重复释放不重复回收");
  assert.equal(scope.setTimeout(() => {}, 1), 0, "释放后旧代迟到回调再登记被丢弃");
  const late = [];
  scope.addDisposer(() => late.push(1));
  assert.deepEqual(late, [1], "释放后补登记的释放器立即执行");
});

test("createScope.watch gates the fs.watch callback like timers: a closed or disposed generation is not woken by late events", () => {
  let listener = null;
  const scope = createScope(3, { timers: fakeTimers(), fs: { watch: (dir, opts, l) => { listener = l; return { close() {} }; } } });
  scope._arm();
  let hits = 0;
  scope.watch("/repo", {}, () => { hits++; });
  listener("rename", "a.js");
  assert.equal(hits, 0, "装配期（门控关闭）事件不执行");
  scope._open();
  listener("rename", "a.js");
  assert.equal(hits, 1);
  scope._quiesce();
  listener("rename", "a.js");
  assert.equal(hits, 1, "排水期迟到事件不执行");
  scope.dispose("test");
  listener("rename", "a.js");
  assert.equal(hits, 1);
});

test("createScope.opTimeout still fires while a generation is quiesced (an accepted operation must finish) and is cleared on dispose", () => {
  const timers = fakeTimers();
  const scope = createScope(5, { timers, fs: {} });
  scope._arm(); scope._open();
  let work = 0, lockRetry = 0;
  const workTimer = scope.setTimeout(() => { work++; }, 50);
  const opTimer = scope.opTimeout(() => { lockRetry++; }, 25);
  scope._quiesce();
  timers.fire(workTimer);
  timers.fire(opTimer);
  assert.equal(work, 0, "排新工作的定时器：排水期不执行");
  assert.equal(lockRetry, 1, "操作内定时器：排水期照常触发");
  assert.equal(scope.opTimeout(() => {}, 1), 0, "排水期新登记的操作定时器被丢弃");
  scope._reopen();
  const late = scope.opTimeout(() => { lockRetry++; }, 5);
  scope.dispose("test");
  assert.equal(timers.fire(late), false, "释放时操作定时器一并清除");
  assert.equal(scope.counts().timeouts, 0);
});

test("createScope.track + idle settle with the tracked operation; once listeners fire a single time", async () => {
  const timers = fakeTimers();
  const scope = createScope(1, { timers, fs: {} });
  scope._arm(); scope._open();
  let resolveOp;
  scope.track(new Promise((resolve) => { resolveOp = resolve; }));
  let idle = false;
  scope.idle().then(() => { idle = true; });
  await Promise.resolve();
  assert.equal(idle, false);
  resolveOp();
  await new Promise((r) => setImmediate(r));
  assert.equal(idle, true);
  assert.equal(scope.counts().operations, 0);
  const emitter = new EventEmitter();
  let hits = 0;
  scope.once(emitter, "one", () => { hits++; });
  emitter.emit("one"); emitter.emit("one");
  assert.equal(hits, 1);
  assert.equal(emitter.listenerCount("one"), 0);
});

/* ---------- 启动 ---------- */

test("[H01/H03] boot assembles the canonical file as generation 1 and persists snapshot and evidence", (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", activate: 'LOG("activate v1");' }));
  const ev = f.rt.boot();
  assert.equal(f.logs.filter((l) => l === "LOG activate v1").length, 1, "启动只装配一次");
  assert.equal(ev.groups.demo.state, "ACTIVE");
  assert.equal(ev.groups.demo.generation, 1);
  assert.equal(ev.groups.demo.source, "boot");
  assert.equal(ev.groups.demo.files[0].sha256, sha(demoSource({ version: "v1", activate: 'LOG("activate v1");' })));
  assert.deepEqual(ev.identity, { pid: 4242, startedAt: 7 });
  assert.equal(ev.reload.allowed, true);
  assert.match(ev.runtimeInstanceId, /^[0-9a-f]{16}$/);
  assert.equal(ev.snapshot, "disk");
  const root = path.join(f.dir, ".main-gen");
  const lkg = JSON.parse(fs.readFileSync(path.join(root, "demo", "lkg.json"), "utf8"));
  assert.equal(lkg.schema, 1);
  assert.equal(lkg.files[0].sha256, ev.groups.demo.files[0].sha256, "快照清单摘要 = 在用代摘要");
  assert.equal(lkg.epoch, 0);
  assert.equal(fs.readFileSync(path.join(root, "demo", lkg.transactionId, FILE), "utf8"), demoSource({ version: "v1", activate: 'LOG("activate v1");' }));
  const disk = JSON.parse(fs.readFileSync(path.join(root, "evidence.json"), "utf8"));
  assert.equal(disk.groups.demo.generation, 1);
  assert.equal(disk.groups.demo.state, "ACTIVE");
  assert.equal(JSON.stringify(disk).includes(f.dir), false, "证据不含绝对路径");
  assert.deepEqual(f.rt.callSync("demo", "parse", ["abc"]), { version: "v1", tag: "kernel-tag", value: 3 });
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.equal(f.timers.size, 0);
  assert.equal(f.commits.length, 0, "启动装配不算热加载");
  f.rt.boot();
  assert.equal(f.rt.status("demo").generation, 1, "重复 boot 幂等");
});

test("[H04] boot falls back to the last-known-good snapshot when the canonical file is broken", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  assert.equal((await settle(f.rt)).generation, 2);
  f.write("\"use strict\";\nthis is not javascript (((;\n");
  const again = createMainRuntime({   // 模拟完全重启后的新进程：同一运行目录
    here: f.dir, fs, compile: compileDomain, services: { LOG() {}, execFile() { return { on() {} }; } },
    groups: [{ id: "demo", files: [FILE], services: ["LOG", "execFile"], deps: { tag: "kernel-tag", ctl: {} } }],
    timers: fakeTimers(), identity: () => ({ pid: 4243, startedAt: 8 }),
  });
  const ev = again.boot();
  assert.equal(ev.groups.demo.state, "ACTIVE");
  assert.equal(ev.groups.demo.source, "lkg");
  assert.equal(ev.groups.demo.generation, 1);
  assert.equal(again.callSync("demo", "version"), "v2");
  assert.equal(ev.groups.demo.pending.state, "RESTART_REQUIRED", "如实报告规范路径不可用");
  assert.notEqual(ev.groups.demo.deployedDigest, ev.groups.demo.digest, "磁盘摘要与在用摘要分开记");
});

test("[H04] boot with a broken canonical file and no snapshot disables only that group; the host carries on", async (t) => {
  const f = fixture(t, { groups: [
    { id: "demo", files: [FILE], services: ["LOG", "execFile"], deps: { tag: "kernel-tag", ctl: {} } },
    { id: "other", files: ["domain-other.cjs"], services: ["LOG", "execFile"], deps: { tag: "kernel-tag", ctl: {} } },
  ] });
  f.write(demoSource({ version: "o1", id: "other" }), "domain-other.cjs");
  fs.unlinkSync(path.join(f.dir, FILE));
  const ev = f.rt.boot();
  assert.equal(ev.groups.demo.state, "DISABLED");
  assert.match(ev.groups.demo.reason, /ENOENT/);
  assert.equal(JSON.stringify(ev).includes(f.dir), false, "失败原因里的绝对路径已收口");
  assert.equal(ev.groups.other.state, "ACTIVE");
  assert.equal(f.rt.callSync("other", "version"), "o1");
  assert.throws(() => f.rt.callSync("demo", "version"), /主进程域 demo\.version 不可用：.*ENOENT/);
  await assert.rejects(f.rt.invoke("demo", "version"), /不可用/);
});

test("[H04/H15] a candidate with an unknown ABI or mismatched id is refused at boot and at reload", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ abi: 99 }));
  let ev = f.rt.boot();
  assert.equal(ev.groups.demo.state, "DISABLED");
  assert.match(ev.groups.demo.reason, /abi=99 与监督核 abi=1 不符/);
  f.write(demoSource({ id: "ghost" }));
  const g = fixture(t);
  g.write(demoSource({ id: "ghost" }));
  ev = g.rt.boot();
  assert.match(ev.groups.demo.reason, /导出的 id 不符：ghost/);
  const h = fixture(t);
  h.rt.boot();
  const bad = demoSource({ version: "v9", abi: 2 });
  h.write(bad); h.ready(bad); h.rt.tick();
  const st = await settle(h.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /abi=2 与监督核 abi=1 不符/);
  assert.equal(h.rt.callSync("demo", "version"), "v1");
});

test("[H12] a symlinked canonical file is refused", { skip: needSymlink() }, (t) => {
  const f = fixture(t);
  fs.renameSync(path.join(f.dir, FILE), path.join(f.dir, "real.cjs"));
  fs.symlinkSync(path.join(f.dir, "real.cjs"), path.join(f.dir, FILE));
  const ev = f.rt.boot();
  assert.equal(ev.groups.demo.state, "DISABLED");
  assert.match(ev.groups.demo.reason, /不是普通文件/);
});

test("[H12] an oversized canonical file is refused", (t) => {
  const g = fixture(t);
  g.write("\"use strict\";\n" + "// pad\n".repeat(400000));
  const ev = g.rt.boot();
  assert.equal(ev.groups.demo.state, "DISABLED");
  assert.match(ev.groups.demo.reason, /超过上限/);
});

test("runtime directory without write capability: everything works in memory, nothing is persisted", async (t) => {
  const f = fixture(t, { fs: readOnlyFs() });
  f.rt.boot();
  assert.equal(f.ev().snapshot, "memory-only");
  assert.equal(fs.existsSync(path.join(f.dir, ".main-gen")), false);
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 2);
  assert.equal(f.rt.callSync("demo", "version"), "v2");
  assert.equal(f.manifestOnDisk(), true, "只读目录删不掉清单");
  f.rt.tick();
  await settle(f.rt);
  assert.equal(f.ev().generation, 2, "删不掉的清单靠内存账防重复加载");
});

/* ---------- 就绪清单与暂存校验 ---------- */

test("[H09/H46] files changed without a ready manifest are not loaded: the old generation keeps serving and the evidence says restart", (t) => {
  const f = fixture(t);
  f.rt.boot();
  f.write(demoSource({ version: "v2" }));
  f.rt.tick();
  const st = f.ev();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "RESTART_REQUIRED");
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.notEqual(st.deployedDigest, st.digest, "磁盘摘要变了、在用摘要没变");
  f.write(demoSource({ version: "v1" }));
  f.rt.tick();
  assert.equal(f.ev().pending, null, "磁盘字节还原后提示消失");
});

test("[H11] malformed manifests are rejected and removed: traversal, duplicate or foreign paths, bad hash, schema, epoch, abi", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2);
  const good = { name: FILE, sha256: sha(v2) };
  const cases = [
    [{ files: [{ name: "../" + FILE, sha256: good.sha256 }] }, /组外或非法路径/],
    [{ files: [good, good] }, /重复路径/],
    [{ files: [{ name: "domain-other.cjs", sha256: good.sha256 }] }, /组外或非法路径/],
    [{ files: [{ name: FILE, sha256: "zz" + good.sha256.slice(2) }] }, /摘要格式不合法/],
    [{ files: [] }, /文件集不一致/],
    [{ schema: 2 }, /schema/],
    [{ epoch: 0 }, /epoch/],
    [{ epoch: 1.5 }, /epoch/],
    [{ abi: 7 }, /abi/],
    [{ transactionId: "bad id!" }, /transactionId/],
    [{ source: "web" }, /source/],
  ];
  for (const [extra, re] of cases) {
    f.ready(v2, extra);
    f.rt.tick();
    const st = await settle(f.rt);
    assert.equal(st.lastOutcome.state, "REJECTED", JSON.stringify(extra));
    assert.match(st.lastOutcome.reason, re, JSON.stringify(extra));
    assert.equal(f.manifestOnDisk(), false, "被拒的清单被清掉，不会每拍重复处理");
  }
  f.ready(v2, { group: "elsewhere" });
  f.rt.tick();
  assert.match(f.ev().lastOutcome.reason, /group 与组不符/);
  fs.writeFileSync(path.join(f.dir, ".main-gen", "ready", "demo.json"), "{not json");
  f.rt.tick();
  assert.equal(f.ev().pending.state, "WAITING_FILES", "解析不了的清单当作尚未发布完");
  f.ready(v2);
  f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.generation, 2, "合法清单随后照常生效");
  assert.equal(f.ev().pending, null);
});

test("[H11/H52] a manifest whose digests disagree with the bytes on disk waits instead of loading", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.ready(demoSource({ version: "v3" }));   // 清单描述的是 v3
  f.write(v2);                              // 磁盘上是 v2（部署没写完）
  f.rt.tick();
  const st = f.ev();
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "WAITING_FILES");
  assert.equal(f.manifestOnDisk(), true, "清单保留，等部署写完");
  f.write(demoSource({ version: "v3" }));
  f.rt.tick();
  assert.equal((await settle(f.rt)).generation, 2);
  assert.equal(f.rt.callSync("demo", "version"), "v3");
});

test("[H10] a required file that went missing is rejected without touching the running generation", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const m = f.ready(demoSource({ version: "v1" }));
  fs.unlinkSync(path.join(f.dir, FILE));
  f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /缺失或不可读/);
  assert.equal(st.state, "ACTIVE");
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.equal(m.transactionId !== undefined, true);
});

test("[H12] canonical bytes replaced while the candidate is being prepared abort the transaction", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2);
  let checks = 0;
  f.state.onBusyCheck = () => { if (++checks === 1) f.write(demoSource({ version: "v3" })); };   // 装配与复核之间磁盘被改写
  f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /装配期间规范路径文件被改写/);
  assert.equal(st.generation, 1);
  assert.equal(f.rt.callSync("demo", "version"), "v1");
});

/* ---------- 切换 ---------- */

test("[H16] a matching ready manifest swaps the active generation: new behavior, old generation released, evidence written", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", activate: 'LOG("activate v1");', dispose: 'LOG("dispose v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", activate: 'LOG("activate v2");', replay: 'LOG("replay v2");' });
  const m = f.ready(v2);
  f.write(v2);
  f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 2);
  assert.equal(st.transactionId, m.transactionId);
  assert.equal(st.epoch, m.epoch);
  assert.equal(st.lastOutcome.state, "ACTIVE");
  assert.equal(st.lastOutcome.generation, 2);
  assert.deepEqual(st.lastOutcome.oldResources, ZERO);
  assert.deepEqual(st.resources, ZERO);
  assert.equal(f.rt.callSync("demo", "version"), "v2");
  assert.deepEqual(f.rt.callSync("demo", "parse", ["ab"]), { version: "v2", tag: "kernel-tag", value: 2 });
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG activate v1", "LOG activate v2", "LOG dispose v1", "LOG replay v2"]);
  assert.equal(f.manifestOnDisk(), false, "清单已消费");
  assert.deepEqual(f.commits.map((c) => [c.id, c.gen.generation, c.old.generation]), [["demo", 2, 1]]);
  assert.equal(f.commits[0].gen.digest, st.digest);
  assert.equal(f.commits[0].gen.files[0].sha256, sha(v2));
  assert.equal(f.commits[0].gen.files[0].name, FILE);
  const lkg = JSON.parse(fs.readFileSync(path.join(f.dir, ".main-gen", "demo", "lkg.json"), "utf8"));
  assert.equal(lkg.transactionId, m.transactionId);
  assert.equal(lkg.epoch, m.epoch);
  assert.equal(st.snapshot, "disk");
  const disk = JSON.parse(fs.readFileSync(path.join(f.dir, ".main-gen", "evidence.json"), "utf8"));
  assert.equal(disk.groups.demo.generation, 2);
  assert.equal(disk.groups.demo.digest, st.digest);
  assert.equal(JSON.stringify(disk).includes(f.dir), false);
  assert.equal(f.ev().deployedDigest, st.digest, "磁盘与在用一致");
});

test("[H17] in-flight work is drained before the switch and whitelisted state crosses generations", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE, exportState: 'return { stateVersion: 1, state: { note: "from-v1", alive: active.alive() } };' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", importState: 'LOG("import " + JSON.stringify(prev));' });
  f.write(v2); f.ready(v2); f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  assert.equal(f.rt.callSync("demo", "version"), "v1", "排水期间仍是旧代在服务");
  f.ctl.gate();
  const st = await settle(f.rt);
  assert.equal(st.generation, 2);
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG import")), ['LOG import {"stateVersion":1,"state":{"note":"from-v1","alive":false}}']);
});

test("[H17] a routed call is an in-flight operation of the active generation: a domain draining on scope.idle() waits for it", async (t) => {
  const f = fixture(t, { drainMs: 1500 });
  f.write(demoSource({ version: "v1", activate: "ctl.scope = scope;", quiesce: "return ctl.scope.idle();" }));
  f.rt.boot();
  const call = f.rt.invoke("demo", "hang");
  await turns(5);
  const v2 = demoSource({ version: "v2", activate: "ctl.scope = scope;", quiesce: "return ctl.scope.idle();" });
  f.write(v2); f.ready(v2); f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  await turns(300);
  assert.equal(f.ev().state, "DRAINING", "路由进来的在途调用没结束：排水继续等，不切换");
  assert.equal(f.rt.callSync("demo", "version"), "v1", "排水期间仍是旧代在服务");
  f.ctl.release("done");
  assert.equal(await call, "done", "已受理的调用按原合同完成");
  const st = await settle(f.rt);
  assert.equal(st.generation, 2);
  assert.equal(f.rt.callSync("demo", "version"), "v2");
});

test("[H17] invoke during an in-flight transaction waits for it and then reaches the new generation", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  let answered = null;
  const pending = f.rt.invoke("demo", "version").then((v) => { answered = v; return v; });
  await turns();
  assert.equal(answered, null, "事务在途时不抢答");
  f.ctl.gate();
  assert.equal(await pending, "v2");
});

test("[H17] invokeNow (cleanup routes) does not wait for an in-flight transaction: it reaches the old generation while it drains", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  assert.deepEqual(await f.rt.invokeNow("demo", "parse", ["x"]), { version: "v1", tag: "kernel-tag", value: 1 }, "清理类调用立即到达排水中的旧代");
  let answered = null;
  const queued = f.rt.invoke("demo", "version").then((v) => { answered = v; });
  await turns(5);
  assert.equal(answered, null, "普通路由仍然等事务");
  f.ctl.gate();
  await queued;
  assert.equal(answered, "v2");
  assert.deepEqual(await f.rt.invokeNow("demo", "parse", ["x"]), { version: "v2", tag: "kernel-tag", value: 1 }, "事务结束后交给在用的新代");
  await assert.rejects(f.rt.invokeNow("demo", "nope"), /不可用/);
  await assert.rejects(f.rt.invokeNow("unregistered", "parse", ["x"]), /组未登记/);
});

test("[H22] repeated same digest is a no-op; a stale epoch is refused", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  await settle(f.rt);
  const again = f.ready(v2, { epoch: 5 });
  f.rt.tick();
  let st = await settle(f.rt);
  assert.equal(st.generation, 2, "相同摘要不重载");
  assert.equal(st.lastOutcome.state, "NO_CHANGE");
  assert.equal(st.lastOutcome.transactionId, again.transactionId);
  assert.equal(st.epoch, 5);
  assert.equal(f.manifestOnDisk(), false);
  const replay = f.ready(v2, { epoch: 3 });   // 过期清单（epoch 倒退）
  f.rt.tick();
  st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /epoch 不大于已生效的 5/);
  assert.equal(st.epoch, 5);
  assert.equal(replay.epoch, 3);
});

test("[H22] rapid A/B/C: a manifest published during an in-flight swap is kept for the next tick", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", quiesce: GATED_QUIESCE });
  const m2 = f.ready(v2);
  f.write(v2);
  f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  const v3 = demoSource({ version: "v3" });
  const m3 = f.ready(v3);
  f.rt.tick();
  assert.equal(f.ev().state, "DRAINING", "在途期间不起第二个事务");
  f.write(v3);
  f.ctl.gate();
  let st = await settle(f.rt);
  assert.equal(st.generation, 2);
  assert.equal(st.transactionId, m2.transactionId);
  assert.equal(f.manifestOnDisk(), true, "在途期间发布的新清单不被旧事务消费");
  f.rt.tick();
  f.ctl.gate();   // 第 2 代同样是闸门排水：放行
  st = await settle(f.rt);
  assert.equal(st.generation, 3);
  assert.equal(st.transactionId, m3.transactionId);
  assert.equal(f.rt.callSync("demo", "version"), "v3");
  assert.equal(f.manifestOnDisk(), false);
  assert.equal(f.snapDirs().length <= 3, true, "快照保留有界");
});

test("[H23] after commit the old generation is fenced: resources released, late work dropped, no child restart", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", activate: `
    ctl.ids = [scope.setTimeout(() => LOG("late timer ran"), 1000), scope.setInterval(() => LOG("late interval ran"), 500)];
    ctl.child = execFile("git-probe", [], {}, () => {});
    ctl.late = () => {
      LOG("late-alive:" + active.alive());
      scope.setTimeout(() => LOG("late timer ran"), 1);
      try { execFile("late", [], {}, () => {}); } catch (e) { LOG("late execFile: " + e.message); }
    };` }));
  f.rt.boot();
  assert.equal(f.timers.size, 2);
  f.rt.tick();   // 无清单、磁盘未变：什么都不发生
  assert.equal(f.ev().generation, 1);
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.generation, 2);
  assert.equal(f.timers.size, 0, "旧代定时器与轮询全部回收");
  assert.equal(f.timers.fire(f.ctl.ids[0]), false);
  assert.equal(f.timers.fire(f.ctl.ids[1]), false);
  assert.deepEqual(f.kills, ["git-probe"], "旧代子进程被回收");
  f.ctl.late();
  assert.ok(f.logs.includes("LOG late-alive:false"), "旧代实例自检：已不在用");
  assert.equal(f.logs.some((l) => l.includes("late timer ran") || l.includes("late interval ran")), false, "旧代迟到回调不再产生副作用");
  assert.ok(f.logs.some((l) => l.startsWith("LOG late execFile: generation 1 fenced: execFile dropped")));
  assert.deepEqual(f.kills, ["git-probe"], "被栅栏的旧代起不了新子进程");
  assert.equal(f.rt.callSync("demo", "alive"), true);
});

/* ---------- 忙态与排水 ---------- */

test("[H26/H31] a busy host defers the swap with backoff; the manifest waits and is applied once the host is idle", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2);
  f.state.busy = true;
  f.rt.tick();
  let st = await settle(f.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.equal(st.deferred, 1);
  assert.equal(f.manifestOnDisk(), true, "忙态不消费清单");
  assert.equal(f.commits.length, 0);
  f.state.busy = false;
  f.rt.tick();
  await settle(f.rt);
  assert.equal(f.ev().generation, 1, "退避拍：不立刻重试");
  f.rt.tick();
  st = await settle(f.rt);
  assert.equal(st.generation, 2);
  assert.equal(st.pending, null);
  assert.equal(st.deferred, 0);
  assert.equal(f.rt.callSync("demo", "version"), "v2");
});

test("[H27] busy beginning after the first check (during drain) still defers and the old generation resumes", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE, resume: 'LOG("resume v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  let checks = 0;
  f.state.onBusyCheck = () => { if (++checks === 2) f.state.busy = true; };   // 第二次检查（排水之后）转入忙态
  f.write(v2); f.ready(v2); f.rt.tick();
  f.ctl.gate();
  const st = await settle(f.rt);
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "DEFERRED_BUSY");
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG resume v1"]);
  assert.equal(f.rt.callSync("demo", "alive"), true, "旧代恢复在用");
  assert.equal(f.manifestOnDisk(), true);
});

test("[H30] quiesce that never settles: default policy defers and resumes the old generation", async (t) => {
  const f = fixture(t, { drainMs: 30 });
  f.write(demoSource({ version: "v1", quiesce: "return new Promise(() => {});", resume: 'LOG("resume v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "DEFERRED_BUSY");
  assert.match(st.lastOutcome.reason, /排水超时/);
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG resume v1"]);
  assert.equal(f.rt.callSync("demo", "alive"), true);
});

test("[H29] a read-only group declared as fence switches even when the old generation has work in flight", async (t) => {
  const f = fixture(t, { drainMs: 30, drainTimeout: "fence" });
  f.write(demoSource({ version: "v1", quiesce: "return new Promise(() => {});" }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.generation, 2);
  assert.equal(st.lastOutcome.state, "ACTIVE");
  assert.equal(f.rt.callSync("demo", "version"), "v2");
  assert.equal(f.timers.size, 0);
});

test("a quiesce that throws rolls back to the old generation", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: 'throw new Error("drain blew up");', resume: 'LOG("resume v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.match(st.lastOutcome.reason, /旧代排水抛错：drain blew up/);
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG resume v1"]);
});

/* ---------- 回退 ---------- */

test("[H13/H14] a candidate that needs an undeclared dependency or breaks the module contract is refused before the old generation is touched", async (t) => {
  const cases = [
    [{ extraServices: ", nope" }, /白名单之外的依赖：nope/],
    [{ extraDeps: ", ghost" }, /未登记的依赖：ghost/],
    [{ dependencies: ["ghost"] }, /依赖了未登记的组：ghost/],
    [{ factory: 'module.exports = { id: "demo", abi: 1 };' }, /缺少 create\(context\)/],
    [{ factory: 'module.exports = { id: "demo", abi: 1, create() { return { health() { return { ok: true }; } }; } };' }, /实例缺少 activate\(scope\)/],
    [{ factory: 'module.exports = null;' }, /没有导出/],
    [{ top: 'setInterval(() => {}, 1000);' }, /顶层副作用语句/],
    [{ top: 'const hidden = require("fs");' }, /禁用写法：require/],
    [{ top: 'globalThis.__zusageLeak = 1;' }, /写 globalThis/],
    ["SYNTAX", /Unexpected/],
  ];
  for (const [opts, re] of cases) {
    const f = fixture(t);
    f.write(demoSource({ version: "v1", quiesce: 'LOG("quiesce v1");', resume: 'LOG("resume v1");', activate: 'LOG("activate v1");' }));
    f.rt.boot();
    const bad = opts === "SYNTAX" ? "\"use strict\";\nfunction broken( {\n" : demoSource(Object.assign({ version: "v2" }, opts));
    const m = f.ready(bad);
    f.write(bad);
    f.rt.tick();
    const st = await settle(f.rt);
    assert.equal(st.lastOutcome.state, "REJECTED", JSON.stringify(opts));
    assert.match(st.lastOutcome.reason, re, JSON.stringify(opts));
    assert.equal(st.state, "ACTIVE", JSON.stringify(opts));
    assert.equal(st.generation, 1);
    assert.equal(st.pending, null);
    assert.equal(f.rt.callSync("demo", "version"), "v1");
    assert.equal(f.manifestOnDisk(), false, "被拒的清单被消费");
    assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG activate v1"], "旧代没被排水也没被重启：" + JSON.stringify(opts));
    f.rt.tick();
    await settle(f.rt);
    assert.equal(f.commits.length, 0, "同一清单不重试：" + JSON.stringify(opts));
    const v3 = demoSource({ version: "v3" });
    f.write(v3); f.ready(v3, { epoch: m.epoch + 1 });
    f.rt.tick();
    assert.equal((await settle(f.rt)).generation, 2, "下一份合格清单照常生效：" + JSON.stringify(opts));
  }
});

test("[H18] a candidate whose prepare throws is rejected; the old generation never drains", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: 'LOG("quiesce v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", prepare: 'throw new Error("prepare failed");' });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /prepare failed/);
  assert.equal(st.lastOutcome.stage, "PREPARED");
  assert.equal(f.logs.filter((l) => l.startsWith("LOG ")).length, 0);
  assert.equal(f.rt.callSync("demo", "version"), "v1");
});

test("[H19] activate throwing after registering resources rolls back: the old generation resumes and the candidate's resources are gone", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: 'LOG("quiesce v1");', resume: 'LOG("resume v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", activate: 'scope.setTimeout(() => LOG("never"), 10); scope.setInterval(() => LOG("never"), 10); throw new Error("activate failed");' });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "resume");
  assert.equal(st.lastOutcome.stage, "SWITCHING");
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG quiesce v1", "LOG resume v1"]);
  assert.equal(f.timers.size, 0, "候选登记的资源随候选一起释放");
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.equal(f.rt.callSync("demo", "alive"), true);
  assert.equal(f.commits.length, 0);
  assert.equal(f.manifestOnDisk(), false);
});

test("[H20] a failing health check after the switch routes back to the old generation", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2", health: 'return { ok: false, detail: "probe says no /Users/someone/private/x" };' });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 1);
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.stage, "VERIFYING");
  assert.match(st.lastOutcome.reason, /健康检查未通过：probe says no ~\/private\/x/);
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.equal(f.commits.length, 0, "没通过验证就不提交");
});

test("[H21] when the old generation cannot resume, the last-known-good snapshot is rebuilt as a newer generation", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: "live = false;", health: "return { ok: live };" }));   // 排水后旧实例无法恢复
  f.rt.boot();
  const v2 = demoSource({ version: "v2", health: 'return { ok: false, detail: "sick" };' });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.state, "ACTIVE");
  assert.equal(st.generation, 3, "重建是新的代际号（1 启动 → 2 候选 → 3 重建），不回退");
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(st.lastOutcome.restoredBy, "snapshot");
  assert.equal(st.source, "rollback");
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.equal(f.rt.callSync("demo", "alive"), true);
  assert.equal(f.timers.size, 0);
});

test("[H21] rollback that cannot be proven degrades only that group and says so", async (t) => {
  const deps = { tag: "kernel-tag", ctl: {} };
  const f = fixture(t, { fs: readOnlyFs(), groups: [
    { id: "demo", files: [FILE], services: ["LOG", "execFile"], deps, drainMs: 20 },
    { id: "other", files: ["domain-other.cjs"], services: ["LOG", "execFile"], deps },
  ] });
  f.write(demoSource({ version: "o1", id: "other" }), "domain-other.cjs");
  f.write(demoSource({ version: "v1", quiesce: "live = false;", health: "return { ok: live };" }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", health: 'return { ok: false };' });
  f.write(v2); f.ready(v2); f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.state, "DEGRADED");
  assert.equal(st.lastOutcome.state, "ROLLBACK_FAILED");
  assert.match(st.reason, /回退失败/);
  await assert.rejects(f.rt.invoke("demo", "version"), /不可用：回退失败/);
  assert.equal(f.rt.status("other").state, "ACTIVE", "其它组不受影响");
  assert.equal(f.rt.callSync("other", "version"), "o1");
  assert.equal(f.commits.length, 0);
  assert.equal(f.timers.size, 0);
});

/* ---------- 退出与热更关闭 ---------- */

test("[H32] quit starting during candidate activation aborts the swap: nothing is committed and the runtime goes terminal", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE, dispose: 'LOG("dispose v1");' }));
  f.rt.boot();
  const v2 = demoSource({ version: "v2", activate: 'scope.setTimeout(() => LOG("never"), 10);' });
  f.write(v2); f.ready(v2); f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  f.rt.shutdown();
  assert.equal(f.ev().state, "SHUTTING_DOWN");
  assert.deepEqual(f.logs.filter((l) => l.startsWith("LOG ")), ["LOG dispose v1"]);
  f.ctl.gate();
  await turns(50);
  assert.equal(f.commits.length, 0, "退出过程中不提交、不销账");
  assert.equal(f.timers.size, 0);
  assert.equal(f.ev().generation, 1);
  await assert.rejects(f.rt.invoke("demo", "version"), /宿主正在退出/);
  assert.throws(() => f.rt.callSync("demo", "version"), /宿主正在退出/);
  f.rt.tick();
  f.rt.shutdown();
  await turns(50);
  assert.equal(f.commits.length, 0, "终止态不再激活");
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, ".main-gen", "evidence.json"), "utf8")).state, "SHUTTING_DOWN");
});

test("[H37] hot reload switched off: nothing loads; switched off during a swap: old generation stays and the deploy is reported as pending restart", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2", quiesce: GATED_QUIESCE });
  f.write(v2); f.ready(v2);
  f.state.reloadAllowed = false;
  f.rt.tick();
  assert.equal(f.ev().generation, 1);
  assert.equal(f.manifestOnDisk(), true, "关闭期间清单原样保留");
  assert.equal(f.rt.evidence().reload.allowed, false);
  const g = fixture(t);
  g.rt.boot();
  const w2 = demoSource({ version: "v2" });
  g.write(w2); g.ready(w2);
  g.state.onBusyCheck = () => { g.state.reloadAllowed = false; };
  g.rt.tick();
  const st = await settle(g.rt);
  assert.equal(st.generation, 1);
  assert.equal(st.pending.state, "DISABLED");
  assert.match(st.pending.reason, /热更关闭：文件已部署，重启后生效/);
  assert.equal(g.manifestOnDisk(), false, "关闭后这份清单不再重试：留给下次重启");
  assert.equal(g.rt.callSync("demo", "version"), "v1");
  assert.equal(g.commits.length, 0);
});

/* ---------- 资源与长期运行 ---------- */

test("[H33] 20 alternating successful and failed swaps leave resources, timers and snapshots at a stable level", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v0", activate: `
    scope.setTimeout(() => LOG("t"), 60000);
    scope.setInterval(() => LOG("i"), 60000);
    ctl.child = execFile("resident", [], {}, () => {});`, quiesce: "LOG(\"quiesce\");", resume: 'LOG("resume");' }));
  f.rt.boot();
  const baseline = JSON.stringify(f.ev().resources);
  let epoch = 0;
  for (let i = 1; i <= 20; i++) {
    const good = i % 2 === 1;
    const next = demoSource({ version: "v" + i, activate: good
      ? 'scope.setTimeout(() => LOG("t"), 60000); scope.setInterval(() => LOG("i"), 60000); ctl.child = execFile("resident", [], {}, () => {});'
      : 'scope.setTimeout(() => LOG("never"), 60000); throw new Error("cycle " + i + " fails");' });
    f.write(next);
    f.ready(next, { epoch: ++epoch });
    f.rt.tick();
    const st = await settle(f.rt);
    assert.equal(st.lastOutcome.state, good ? "ACTIVE" : "ROLLED_BACK", "cycle " + i);
    assert.equal(JSON.stringify(st.resources), baseline, "cycle " + i + " 后在用代资源回到基线");
    assert.equal(f.timers.size, 2, "cycle " + i + " 后定时器数恒定");
    assert.equal(st.state, "ACTIVE");
  }
  assert.equal(f.ev().generation, 11, "10 次成功切换：被回退的候选不占代际号");
  assert.equal(f.rt.callSync("demo", "version"), "v19");
  assert.deepEqual([...new Set(f.kills)], ["resident"]);
  assert.equal(f.kills.length, 10, "启动代 + 9 个被替换的成功代各回收一次在册子进程，无泄漏");
  assert.equal(f.snapDirs().length <= 3, true, "磁盘快照保留有界：" + f.snapDirs().length);
  assert.equal(f.ev().deferred, 0);
  assert.equal(f.ev().pending, null);
  const rollbacks = f.logs.filter((l) => l.includes("候选失败已回退"));
  assert.equal(rollbacks.length, 10, "每次失败各记一条，不重复刷");
});

test("[H22] re-publishing an already processed transaction does not reload", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  const m = f.ready(v2);
  f.write(v2);
  f.rt.tick();
  await settle(f.rt);
  assert.equal(f.ev().generation, 2);
  fs.writeFileSync(path.join(f.dir, ".main-gen", "ready", "demo.json"), JSON.stringify(m));   // 同一份清单再来一次
  f.rt.tick();
  await settle(f.rt);
  assert.equal(f.ev().generation, 2);
  assert.equal(f.rt.status("demo").transactionId, m.transactionId);
});

test("settleAll waits for the in-flight transactions of every group and resolves at once when none is running", async (t) => {
  const f = fixture(t, { drainMs: 5000 });
  f.write(demoSource({ version: "v1", quiesce: GATED_QUIESCE }));
  f.rt.boot();
  let early = null;
  f.rt.settleAll().then((r) => { early = r; });
  await turns(5);
  assert.deepEqual(early, [], "没有在途事务立即结束");
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2);
  f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  let result = null;
  f.rt.settleAll().then((r) => { result = r; });
  await turns(20);
  assert.equal(result, null, "排水未结束：等待者不结算");
  f.ctl.gate();
  await turns(50);
  assert.deepEqual(result, ["ACTIVE"], "各组结论按登记顺序返回");
  assert.equal(f.ev().generation, 2);
  assert.equal(f.ev().lastOutcome.state, "ACTIVE", "记结论的 settle(rec, …) 没有被同名函数遮蔽");
  assert.equal(f.rt.callSync("demo", "version"), "v2");
});

test("boot sweeps the ready manifests of groups this bootstrap no longer registers and leaves everything else alone", (t) => {
  const f = fixture(t);
  const dir = path.join(f.dir, ".main-gen", "ready");
  fs.mkdirSync(dir, { recursive: true });
  const ghost = JSON.stringify({ schema: 1, group: "ghost", transactionId: "tx-gone", epoch: 3, source: "deploy",
    files: [{ name: "domain-ghost.cjs", sha256: "0".repeat(64) }] });
  fs.writeFileSync(path.join(dir, "ghost.json"), ghost);
  fs.writeFileSync(path.join(dir, "notes.txt"), ghost);                                        // 文件名不是组名形态：不碰
  fs.writeFileSync(path.join(dir, "legacy.json"), JSON.stringify({ schema: 2, group: "legacy" }));  // 不是本协议的清单：不碰
  fs.writeFileSync(path.join(dir, "broken.json"), "{ not json");                               // 解析不了：不碰
  fs.writeFileSync(path.join(dir, "demo.json"), JSON.stringify({ schema: 1, group: "demo", transactionId: "tx-keep", epoch: 2,
    source: "deploy", files: [{ name: FILE, sha256: sha(demoSource({ version: "v2" })) }] }));     // 登记组的清单：留给 tick 处理
  f.rt.boot();
  assert.deepEqual(fs.readdirSync(dir).sort(), ["broken.json", "demo.json", "legacy.json", "notes.txt"]);
  assert.equal(f.ev().generation, 1, "启动不读取就绪清单");
  const ro = fixture(t, { fs: readOnlyFs() });
  const roDir = path.join(ro.dir, ".main-gen", "ready");
  fs.mkdirSync(roDir, { recursive: true });
  fs.writeFileSync(path.join(roDir, "ghost.json"), ghost);
  assert.doesNotThrow(() => ro.rt.boot(), "只读运行目录：没有可删的能力时静默跳过");
  assert.equal(fs.existsSync(path.join(roDir, "ghost.json")), true);
});

test("registry validation refuses malformed groups before anything loads", () => {
  const base = { here: "/fixture/runtime", fs: readOnlyFs(), compile: compileDomain, services: { LOG() {} } };
  const g = (extra) => Object.assign({ id: "demo", files: [FILE], services: ["LOG"], deps: {} }, extra);
  assert.throws(() => createMainRuntime(Object.assign({}, base)), /必填/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { compile: null })), /必填/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [] })), /必填/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ id: "Bad_ID" })] })), /非法的组 id/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g(), g()] })), /组 id 重复/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ files: ["../x.cjs"] })] })), /白名单形态/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ files: ["sub/x.cjs"] })] })), /白名单形态/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ files: ["x.js"] })] })), /白名单形态/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g(), g({ id: "two" })] })), /已属于组 demo/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ services: ["nope"] })] })), /内核未提供服务：nope/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ services: ["scope"] })] })), /隐式名冲突/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ drainTimeout: "yolo" })] })), /drainTimeout/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { groups: [g({ deps: null })] })), /deps 必须是对象/);
  assert.throws(() => createMainRuntime(Object.assign({}, base, { here: "" })), /here 必填/);
});

test("ready(id) reports whether the group has a live generation right now", (t) => {
  const f = fixture(t);
  assert.equal(f.rt.ready("demo"), false, "启动前没有在用代");
  assert.equal(f.rt.ready("nope"), false, "未登记的组");
  f.rt.boot();
  assert.equal(f.rt.ready("demo"), true);
  f.rt.shutdown();
  assert.equal(f.rt.ready("demo"), false, "宿主退出后没有在用代");
  const broken = fixture(t, { groups: [{ id: "demo", files: [FILE], services: ["LOG", "execFile"], deps: { tag: "t", ctl: {} }, drainMs: 40 }] });
  broken.write(demoSource({ version: "v1", activate: 'throw new Error("boom");' }));
  broken.rt.boot();
  assert.equal(broken.ev().state, "DISABLED");
  assert.equal(broken.rt.ready("demo"), false, "装配失败的域没有在用代");
  assert.throws(() => broken.rt.callSync("demo", "parse", ["x"]), /不可用/, "callSync 对停用的域仍抛「不可用」：内核的同步转发先问 ready，域内抛错才照常上抛");
});

/* ---------- 全面热更新 3.0（specs/hot-update-3.md）：按事务的回执、epoch 高水位、组间独立、不重放副作用 ---------- */

const RECEIPT_STATES = ["ACTIVE", "NO_CHANGE", "REJECTED", "ROLLED_BACK", "ROLLBACK_FAILED", "DEFERRED_BUSY"];
const readReceipt = (dir, tx) => {
  const file = path.join(dir, ".main-gen", "receipts", tx + ".json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
};

test("[3.0] every transaction outcome writes a per-transaction receipt carrying fence, composition and identity; evidence advertises protocol 2", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const ev = f.rt.evidence();
  assert.equal(ev.protocol, 2, "证据标出协议版本：部署工具据此知道有按事务的回执");
  assert.equal(ev.receipts, true);
  assert.equal(ev.loaded, null, "内核没给 loadedDigests 钩子时留空");
  const v2 = demoSource({ version: "v2" });
  f.write(v2);
  const m = f.ready(v2, { epoch: 10, fence: "abc123", composition: "a".repeat(64), requestId: "req-7" });
  f.rt.tick();
  let st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "ACTIVE");
  const receipt = readReceipt(f.dir, m.transactionId);
  assert.ok(receipt, "按事务的回执落盘");
  assert.equal(receipt.state, "ACTIVE");
  assert.equal(receipt.group, "demo");
  assert.equal(receipt.epoch, 10);
  assert.equal(receipt.generation, st.generation);
  assert.equal(receipt.digest, st.digest, "回执里是在用代的摘要");
  assert.equal(receipt.fence, "abc123", "清单里的 fence 原样进回执");
  assert.equal(receipt.composition, "a".repeat(64));
  assert.equal(receipt.requestId, "req-7");
  assert.equal(receipt.runtimeInstanceId, ev.runtimeInstanceId);
  assert.deepEqual(receipt.identity, { pid: 4242, startedAt: 7 });
  assert.ok(receipt.oldResources && Object.values(receipt.oldResources).every((n) => n === 0), "旧代资源归零进回执");
  // 坏清单、过期清单、重复摘要也都各有回执
  const bad = f.ready(v2, { epoch: "x" });
  f.rt.tick(); await settle(f.rt);
  assert.equal(readReceipt(f.dir, bad.transactionId).state, "REJECTED");
  const stale = f.ready(v2, { epoch: 3 });
  f.rt.tick(); await settle(f.rt);
  assert.equal(readReceipt(f.dir, stale.transactionId).state, "REJECTED", "过期清单");
  const same = f.ready(v2, { epoch: 11 });
  f.rt.tick(); await settle(f.rt);
  assert.equal(readReceipt(f.dir, same.transactionId).state, "NO_CHANGE", "重复摘要不重载，但也回执");
  assert.equal(f.rt.evidence().identity.pid, 4242, "同一个进程：换代不是重启");
});

test("[3.0] evidence carries the digests of what is actually loaded when the kernel provides loadedDigests", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msup-"));
  t.after(() => rmTree(dir));
  fs.writeFileSync(path.join(dir, FILE), demoSource({ version: "v1" }));
  const rt = createMainRuntime({
    here: dir, fs, compile: compileDomain, services: { LOG() { } }, timers: fakeTimers(),
    groups: [{ id: "demo", files: [FILE], services: ["LOG"], deps: { tag: "t", ctl: {} }, drainMs: 40 }],
    identity: () => ({ pid: 1, startedAt: 1 }),
    loadedDigests: () => ({ hot: { "quota-client.cjs": "h".repeat(64) }, renderer: { "overlay.js": "r".repeat(64) } }),
  });
  rt.boot();
  assert.deepEqual(rt.evidence().loaded, { hot: { "quota-client.cjs": "h".repeat(64) }, renderer: { "overlay.js": "r".repeat(64) } });
  rt.shutdown();
});

test("[3.0] persistEvidence rewrites the evidence file with what the kernel holds right now (renderer asset swaps change no domain)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msup-"));
  t.after(() => rmTree(dir));
  fs.writeFileSync(path.join(dir, FILE), demoSource({ version: "v1" }));
  const held = { "overlay.js": "a".repeat(64) };   // 引导层内存里将注入的那一份：渲染端资产换新后它会变，而这时没有域换代
  const rt = createMainRuntime({
    here: dir, fs, compile: compileDomain, services: { LOG() { } }, timers: fakeTimers(),
    groups: [{ id: "demo", files: [FILE], services: ["LOG"], deps: { tag: "t", ctl: {} }, drainMs: 40 }],
    identity: () => ({ pid: 1, startedAt: 1 }),
    loadedDigests: () => ({ renderer: { "overlay.js": held["overlay.js"] } }),
  });
  const file = path.join(dir, ".main-gen", "evidence.json");
  const onDisk = () => JSON.parse(fs.readFileSync(file, "utf8")).loaded.renderer["overlay.js"];
  rt.boot();
  assert.equal(onDisk(), "a".repeat(64), "装配时写一次");
  held["overlay.js"] = "b".repeat(64);
  assert.equal(onDisk(), "a".repeat(64), "资产换新本身不触发域换代：文件停在旧值");
  assert.equal(rt.evidence().loaded.renderer["overlay.js"], "b".repeat(64), "内存里的证据每次现算，已是新值");
  assert.equal(rt.persistEvidence(), true, "引导层在渲染端资产换新后调它");
  assert.equal(onDisk(), "b".repeat(64), "文件跟上：读它的人不会把过时的摘要当成「主进程内存里的那份」");
  rt.shutdown();
});

test("[3.0/T01] the epoch high-water survives a restart: a manifest published before the restart still applies, a stale one is refused", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  const v2 = demoSource({ version: "v2" });
  f.write(v2);
  const before = f.ready(v2, { epoch: 100 });
  f.rt.tick();
  await settle(f.rt);
  assert.equal(f.ev().epoch, 100);
  f.rt.shutdown();   // 宿主重启
  const timers = fakeTimers();
  const rt2 = createMainRuntime({
    here: f.dir, fs, compile: compileDomain, log: () => { }, timers,
    services: { LOG() { }, execFile: () => { const child = new EventEmitter(); child.kill = () => { }; return child; } },
    groups: [{ id: "demo", files: [FILE], services: ["LOG", "execFile"], deps: { tag: "t", ctl: {} }, drainMs: 40 }],
    isBusy: () => false, hotReloadAllowed: () => true, identity: () => ({ pid: 4243, startedAt: 9 }),
  });
  rt2.boot();
  assert.equal(rt2.evidence().identity.pid, 4243);
  assert.notEqual(rt2.evidence().runtimeInstanceId, f.rt.evidence().runtimeInstanceId, "新进程新的实例身份");
  assert.equal(rt2.status("demo").epoch, 100, "启动时把回执里的高水位计入：重启不丢 epoch 记忆");
  // 重启前发布、还没来得及处理的清单（epoch 101）照常生效
  const v3 = demoSource({ version: "v3" });
  fs.writeFileSync(path.join(f.dir, FILE), v3);
  const pending = f.ready(v3, { epoch: 101 });
  rt2.tick();
  let st = await settle(rt2);
  assert.equal(st.lastOutcome.transactionId, pending.transactionId);
  assert.equal(st.lastOutcome.state, "ACTIVE");
  assert.equal(rt2.callSync("demo", "version"), "v3");
  // 比已生效过的更小的清单（时钟倒退／旧工具晚到）按过期拒绝：epoch 严增，不被倒退的时钟拉回去
  const v4 = demoSource({ version: "v4" });
  fs.writeFileSync(path.join(f.dir, FILE), v4);
  const stale = f.ready(v4, { epoch: 50 });
  rt2.tick();
  st = await settle(rt2);
  assert.equal(st.lastOutcome.state, "REJECTED");
  assert.match(st.lastOutcome.reason, /epoch 不大于已生效的 101/);
  assert.equal(readReceipt(f.dir, stale.transactionId).state, "REJECTED");
  assert.equal(rt2.callSync("demo", "version"), "v3", "被拒的清单不影响在用代");
  assert.equal(fs.existsSync(path.join(f.dir, ".main-gen", "ready", "demo.json")), false, "过期清单被消费掉，不给下一拍再拒一次");
  assert.ok(readReceipt(f.dir, before.transactionId), "重启前的回执还在（有界保留，不随进程清空）");
  rt2.shutdown();
});

test("[3.0] malformed optional protocol fields are rejected before anything loads", async (t) => {
  const f = fixture(t);
  f.rt.boot();
  for (const extra of [{ fence: "bad fence!" }, { fence: 42 }, { composition: "xyz" }, { requestId: "" }]) {
    const v2 = demoSource({ version: "v2" });
    f.write(v2);
    const m = f.ready(v2, extra);
    f.rt.tick();
    const st = await settle(f.rt);
    assert.equal(st.lastOutcome.state, "REJECTED", JSON.stringify(extra));
    assert.match(st.lastOutcome.reason, /不合法/);
    assert.equal(readReceipt(f.dir, m.transactionId).state, "REJECTED");
  }
  assert.equal(f.ev().generation, 1, "在用代没动过");
});

test("[3.0/T04] groups are independent: a rejected candidate in one group leaves the other group's committed generation intact", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msup-"));
  t.after(() => rmTree(dir));
  const timers = fakeTimers();
  const deps = { tag: "t", ctl: {} };
  fs.writeFileSync(path.join(dir, FILE), demoSource({ version: "v1" }));
  fs.writeFileSync(path.join(dir, "domain-other.cjs"), demoSource({ id: "other", version: "o1" }));
  const rt = createMainRuntime({
    here: dir, fs, compile: compileDomain, log: () => { }, timers,
    services: { LOG() { }, execFile: () => { const child = new EventEmitter(); child.kill = () => { }; return child; } },
    groups: [
      { id: "demo", files: [FILE], services: ["LOG", "execFile"], deps, drainMs: 40 },
      { id: "other", files: ["domain-other.cjs"], services: ["LOG", "execFile"], deps, drainMs: 40 },
    ],
    isBusy: () => false, hotReloadAllowed: () => true, identity: () => ({ pid: 7, startedAt: 1 }),
  });
  rt.boot();
  const publish = (group, file, text, epoch) => {
    const manifest = { schema: 1, group, transactionId: "tx-" + group + "-" + epoch, epoch, source: "dev",
      files: [{ name: file, sha256: sha(text) }] };
    fs.writeFileSync(path.join(dir, file), text);
    fs.mkdirSync(path.join(dir, ".main-gen", "ready"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".main-gen", "ready", group + ".json"), JSON.stringify(manifest));
    return manifest;
  };
  const good = publish("demo", FILE, demoSource({ version: "v2" }), 5);
  const bad = publish("other", "domain-other.cjs", demoSource({ id: "other", version: "o2", health: "return { ok: false, detail: 'nope' };" }), 5);
  rt.tick();
  await until(() => !TRANSIENT.includes(rt.status("demo").state) && !TRANSIENT.includes(rt.status("other").state)
               && !!rt.status("demo").lastOutcome && !!rt.status("other").lastOutcome);
  assert.equal(rt.status("demo").lastOutcome.state, "ACTIVE", "好的那组照常换代");
  assert.equal(rt.status("other").lastOutcome.state, "ROLLED_BACK", "坏的那组自己回退");
  assert.equal(rt.callSync("demo", "version"), "v2");
  assert.equal(rt.callSync("other", "version"), "o1", "回退到旧代");
  assert.equal(readReceipt(dir, good.transactionId).state, "ACTIVE");
  assert.equal(readReceipt(dir, bad.transactionId).state, "ROLLED_BACK");
  assert.equal(readReceipt(dir, bad.transactionId).group, "other");
  assert.match(readReceipt(dir, bad.transactionId).reason, /健康检查未通过/);
  rt.shutdown();
});

test("[3.0] a routed side effect runs exactly once across a rollback: nothing is replayed on the old generation", async (t) => {
  const f = fixture(t);
  f.write(demoSource({ version: "v1", top: "let bumps = 0;", extraDeps: "", activate: "",
    factory: 'module.exports = { id: "demo", abi: 1, dependencies: [], stateVersion: 1,\n    create() { return { activate(scope) { live = true; }, health() { return { ok: true }; }, quiesce() {}, resume() {},\n      api: { bump() { bumps++; return bumps; }, bumps: () => bumps, version: () => "v1" } }; } };' }));
  f.rt.boot();
  assert.equal(f.rt.callSync("demo", "bump"), 1, "旧代执行一次副作用");
  const v2 = demoSource({ version: "v2", health: "return { ok: false, detail: 'candidate is bad' };" });
  f.write(v2);
  const m = f.ready(v2, { epoch: 2 });
  f.rt.tick();
  const st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "ROLLED_BACK");
  assert.equal(f.rt.callSync("demo", "bumps"), 1, "回退到旧代后副作用没有被重放");
  assert.equal(f.rt.callSync("demo", "version"), "v1");
  assert.equal(readReceipt(f.dir, m.transactionId).state, "ROLLED_BACK");
  assert.equal(readReceipt(f.dir, m.transactionId).generation, st.generation);
});

test("[3.0] in-flight routing: cleanup calls reach the draining old generation at once, ordinary calls wait for the transaction and reach the winner", async (t) => {
  const bumps = 'module.exports = { id: "demo", abi: 1, dependencies: [], stateVersion: 1,\n'
    + '    create() { return { activate(scope) { live = true; }, quiesce() { return new Promise((resolve) => { ctl.gate = resolve; }); }, health() { return { ok: true }; },\n'
    + '      api: { bump() { bumps++; return bumps; }, bumps: () => bumps, version: () => VERSION } }; } };';
  const versioned = (version, extra) => demoSource({ version, top: "let bumps = 0;", quiesce: GATED_QUIESCE, ...extra,
    factory: bumps.replace("VERSION", JSON.stringify(version)) });
  const f = fixture(t);
  f.write(versioned("v1", {}));
  f.rt.boot();
  assert.equal(f.rt.callSync("demo", "bump"), 1);
  f.write(versioned("v3", {}));
  f.ready(versioned("v3", {}), { epoch: 3 });
  f.rt.tick();
  assert.equal(f.ev().state, "DRAINING");
  assert.equal(await f.rt.invokeNow("demo", "bump"), 2, "排水期 invokeNow 立即交给在用的旧代");
  const queued = f.rt.invoke("demo", "version");   // 普通调用等事务结束
  f.ctl.gate();
  const st = await settle(f.rt);
  assert.equal(st.lastOutcome.state, "ACTIVE");
  assert.equal(await queued, "v3", "事务成功：排队的调用到达新代");
  assert.equal(f.rt.callSync("demo", "bumps"), 0, "新代从零开始：旧代的副作用没有被重放进新代");
  assert.equal(f.rt.callSync("demo", "version"), "v3");
});

test("[B03] 100 consecutive swaps in one process: each old generation's resources return to zero, the shared host object keeps exactly one listener, children are reclaimed, receipts stay bounded", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msup-b03-"));
  t.after(() => rmTree(dir));
  const timers = fakeTimers();
  const ctl = new EventEmitter();
  const killed = [];
  // 每一代在装配期登记一只定时节拍、共享宿主对象上的一只监听、一个子进程——换代时旧代的这些都必须归零
  const ACT = "scope.setInterval(() => { ticks++; }, 1000); scope.on(ctl, 'tick', () => { ticks++; }); const child = execFile('probe', [], {}, () => {}); scope.trackChild(child);";
  fs.writeFileSync(path.join(dir, FILE), demoSource({ version: "v0", activate: ACT }));
  const rt = createMainRuntime({
    here: dir, fs, compile: compileDomain, log: () => { }, timers,
    services: { LOG() { }, execFile: () => { const child = new EventEmitter(); child.kill = () => { killed.push(1); }; return child; } },
    groups: [{ id: "demo", files: [FILE], services: ["LOG", "execFile"], deps: { tag: "t", ctl }, drainMs: 20 }],
    isBusy: () => false, hotReloadAllowed: () => true, identity: () => ({ pid: 7, startedAt: 1 }),
  });
  const fd0 = fdCount(), rss0 = rssMb();
  rt.boot();
  rt.tick();   // 启动后第一拍：按盘上字节装配第 1 代
  for (let i = 0; i < 2000 && rt.evidence().groups.demo.generation !== 1; i++) await sleep(1);
  await sleep(2);
  const fd1 = fdCount();   // 第 1 代在用时：之后的每一代都必须回到这个数
  const shape = () => rt.evidence().groups.demo.resources;
  const base = shape();
  assert.deepEqual(base, { timeouts: 0, intervals: 1, watchers: 0, children: 1, listeners: 1, abortControllers: 0, disposers: 0, operations: 0 });
  assert.equal(ctl.listenerCount("tick"), 1, "共享宿主对象上只有在用代的那一只监听");
  for (let k = 1; k <= 100; k++) {
    const text = demoSource({ version: "v" + k, activate: ACT });
    const manifest = { schema: 1, group: "demo", transactionId: "tx-b03-" + k, epoch: k + 1, source: "dev",
      files: [{ name: FILE, sha256: sha(text) }] };
    fs.writeFileSync(path.join(dir, FILE), text);
    fs.mkdirSync(path.join(dir, ".main-gen", "ready"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".main-gen", "ready", "demo.json"), JSON.stringify(manifest));
    rt.tick();
    await until(() => !TRANSIENT.includes(rt.status("demo").state) && rt.evidence().groups.demo.generation === k + 1
                 && !!rt.status("demo").lastOutcome);
    assert.equal(rt.status("demo").lastOutcome.state, "ACTIVE", "第 " + k + " 次换代");
    assert.equal(rt.evidence().groups.demo.epoch, k + 1, "epoch 严格递增");
    assert.deepEqual(shape(), base, "第 " + k + " 代：在用代的资源形态不变（不随换代累积）");
    assert.equal(ctl.listenerCount("tick"), 1, "第 " + k + " 代：共享宿主对象上的监听不累积");
    assert.equal(killed.length, k, "第 " + k + " 代：上一代的子进程已被回收");
    if (fd1 !== null) assert.equal(fdCount(), fd1, "第 " + k + " 代：打开的文件描述符数与第 1 代在用时相同（换代不留下句柄）");
  }
  if (global.gc) global.gc();
  const rss1 = rssMb();
  t.diagnostic("100 次换代后 RSS " + rss0 + "MB → " + rss1 + "MB（含第 1 代启动；假时钟、假子进程，真编译的域模块），fd " + fd0 + " → " + fd1 + " → " + fdCount());
  assert.ok(rss1 - rss0 < 256, "100 次换代后常驻内存增长有界（<" + 256 + "MB，实测 " + (rss1 - rss0) + "MB）：旧代的编译产物与闭包没有被一直攥着");
  rt.shutdown();
  assert.equal(shape(), null);
  assert.equal(ctl.listenerCount("tick"), 0, "关停后在用代的监听也摘掉");
  assert.equal(killed.length, 101, "在用代的子进程随关停回收");
  const receipts = fs.existsSync(path.join(dir, ".main-gen", "receipts")) ? fs.readdirSync(path.join(dir, ".main-gen", "receipts")) : [];
  assert.ok(receipts.length <= 64, "按事务的回执有界保留：" + receipts.length);
});


/* Windows：另一个进程正读着 evidence.json（Python 的 open 不带 FILE_SHARE_DELETE）时 rename 被拒 EPERM。
   写侧要收敛：证据没写成就在下一拍补写，而不是等到下一次状态变化（每日巡检 2026-12-31 WDA-548）。 */
test("evidence whose write collided with a reader is rewritten on the next tick instead of waiting for the next state change", async (t) => {
  const blocked = readerCollisionFs();
  const f = fixture(t, { fs: blocked });
  f.rt.boot();
  const disk = () => JSON.parse(fs.readFileSync(path.join(f.dir, ".main-gen", "evidence.json"), "utf8"));
  assert.equal(disk().groups.demo.generation, 1, "启动证据已落盘");
  const v2 = demoSource({ version: "v2" });
  f.write(v2); f.ready(v2);
  blocked.hold();   // 换代收尾那几笔写证据都撞上读者
  f.rt.tick();
  assert.equal((await settle(f.rt)).generation, 2, "内存里已是第 2 代（换代本身成功）");
  assert.equal(f.rt.status("demo").generation, 2);
  assert.equal(disk().groups.demo.generation, 1, "写证据撞上读者：盘上还是旧的一代");
  f.rt.tick();
  assert.equal(disk().groups.demo.generation, 1, "读者还没松手：这一拍仍写不成，继续等");
  blocked.release();
  f.rt.tick();
  assert.equal(disk().groups.demo.generation, 2, "读者松手后的第一拍就补上，不用等下一次状态变化");
});
