"use strict";
// Zero-Patch 纯原生降级模式下的扩展独立激活。
// 场景：隔离 HOME，运行目录根本不存在——没有 config.json、ext-open-request.json、inject-main.cjs，
// 也不带 ZUSAGE_PLUGIN_RUNTIME：扩展必须按标准位置 <HOME>/.zcode/zcode-token-usage-statusbar 自己定位。
// CommonJS 文件才会被 scripts/check_all.py 收进 tests/*.test.cjs（与 extension-phase1 同理）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const childProcess = require("node:child_process");

const requirePlugin = createRequire(__filename);
const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-zero-"));
const HOME = path.join(TMP, "home");
fs.mkdirSync(HOME);
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
delete process.env.ZUSAGE_PLUGIN_RUNTIME;
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });
const RUNTIME = path.join(HOME, ".zcode", "zcode-token-usage-statusbar");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* 扩展入口在模块加载时解构 child_process.execFile：要替身必须在 require 之前换掉。
 * 替身按候选名应答：zcode-python 拉不起来（宿主 3.18.2 及以下或预装工具未就绪的 ENOENT）、
 * python 拉不起来（ENOENT）、python3 是应用商店占位别名（能启动但退出码 9009）、py -3 才跑起来。 */
const UNUSABLE = {
  "zcode-python": { err: { code: "ENOENT" } },
  python: { err: { code: "ENOENT" } },
  python3: { err: { code: 9009, message: "Python was not found; run without arguments to install from the Microsoft Store" } },
};
const spawns = [];
const realExecFile = childProcess.execFile;
childProcess.execFile = (file, args, opts, cb) => {
  spawns.push({ file, args, opts });
  const reply = UNUSABLE[file];
  const stdout = reply ? "" : JSON.stringify({ ok: true, interpreter: file, tail: args.slice(-2) });
  setImmediate(() => cb(reply ? reply.err : null, stdout));
};
const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));
childProcess.execFile = realExecFile;

function makeCtx(dataPath, sessions) {
  const state = {
    views: {}, commands: {}, opened: [], contextGets: [], slotUpdates: [], warnings: [], errors: [], disposed: [],
    sessions: sessions || [{ sessionId: "sess_focus_1", isDraft: false, focused: true, workspace: { rootPath: HOME } }],
  };
  const disposable = (name) => ({ dispose() { state.disposed.push(name); } });
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "zero-patch-test", path: PLUGIN, dataPath },
    log: {
      info() {},
      warn(...args) { state.warnings.push(args); },
      error(...args) { state.errors.push(args); },
    },
    slots: { update(itemId, patch, scope) { state.slotUpdates.push({ itemId, patch, scope }); } },
    views: {
      register(id, def) { state.views[id] = def; return disposable("view:" + id); },
      async open(id, scope) {
        state.opened.push(scope === undefined ? id : { id, sessionId: scope ? scope.sessionId : undefined });
      },
    },
    commands: { register(id, run) { state.commands[id] = run; return disposable("command:" + id); } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return disposable("env"); } },
    workbench: {
      async visibleSessions() { return state.sessions; },
      onDidChange(fn) { state.onWorkbench = fn; return disposable("workbench"); },
    },
    context: {
      async get(arg) {
        state.contextGets.push(arg);
        return { sessionId: arg.sessionId, estimatedTokens: 1200,
                 categories: [{ id: "messages", tokens: 1200, chars: 4800 }] };
      },
      onDidChange(fn) { state.onContext = fn; return disposable("context"); },
    },
    sessions: { async openSession() {} },
  };
  return { ctx, state };
}

function dataDir(name) { return fs.mkdtempSync(path.join(TMP, name + "-")); }

/* 进程里活着的 fs.watch 监听数（Node 把它记作 FSEventWrap 句柄）：比 mock 计数更接近「dispose 后没有残留」。 */
function liveWatchers() {
  return typeof process.getActiveResourcesInfo === "function"
    ? process.getActiveResourcesInfo().filter((kind) => kind === "FSEventWrap").length : -1;
}

/* 收集未捕获异常与未处理的 Promise 拒绝：用例末尾断言为空（收尾时摘掉，真异常仍会让用例失败）。 */
function collectUncaught() {
  const seen = [];
  const onUncaught = (error) => seen.push(error);
  const onRejection = (reason) => seen.push(reason);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onRejection);
  return { seen, stop() {
    process.removeListener("uncaughtException", onUncaught);
    process.removeListener("unhandledRejection", onRejection);
  } };
}

/* 周期定时器替身（与 extension-phase1 同款）：句柄记下回调与周期，由用例手动触发；unref 也记账。 */
function stubIntervals() {
  const intervals = [];
  const real = { setInterval: global.setInterval, clearInterval: global.clearInterval };
  global.setInterval = (fn, ms) => {
    const id = { fn, ms, cleared: false, unrefs: 0, unref() { this.unrefs += 1; } };
    intervals.push(id);
    return id;
  };
  global.clearInterval = (id) => { if (id && typeof id === "object") id.cleared = true; };
  return { intervals, restore() { global.setInterval = real.setInterval; global.clearInterval = real.clearInterval; } };
}

/* fs.watch 替身：只提供 error 事件，不派发任何变更事件——请求只能靠轮询被看到。 */
function stubWatchers() {
  const watchers = [];
  const realWatch = fs.watch;
  fs.watch = () => {
    const watcher = new EventEmitter();
    watcher.closes = 0;
    watcher.close = () => { watcher.closes += 1; };
    watchers.push(watcher);
    return watcher;
  };
  return { watchers, restore() { fs.watch = realWatch; } };
}

function writeRequest(body) {
  const reqPath = path.join(RUNTIME, "ext-open-request.json");
  fs.writeFileSync(reqPath, JSON.stringify({ ts: Date.now(), ...body }));
  const later = new Date(Date.now() + 60000);   // 文件系统时钟粒度粗时两次写入可能同 mtime：显式拨后
  fs.utimesSync(reqPath, later, later);
  return reqPath;
}

test("Zero-Patch: activate() succeeds with no runtime directory at all; views, tools and commands register and only the directory is created", async () => {
  assert.equal(fs.existsSync(RUNTIME), false, "夹具前提：运行目录不存在");
  assert.equal(extension.runtimeDir, RUNTIME, "不带 ZUSAGE_PLUGIN_RUNTIME 时按隔离 HOME 下的标准位置定位");
  const uncaught = collectUncaught();
  const dataPath = dataDir("data");
  const { ctx, state } = makeCtx(dataPath);
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    await sleep(150);   // 激活即取一次种子（异步 stat）
    assert.deepEqual(uncaught.seen, [], "无未捕获异常 / 未处理的 Promise 拒绝");
    assert.deepEqual(state.errors, []);
    assert.deepEqual(state.warnings, [], "没有请求文件可读，也不该报 warn");
    // 社区讨论视图（specs/community.md §4）自 T013 起随挂载模块无条件注册，与既有六页同批
    assert.deepEqual(Object.keys(state.views).sort(), ["community", "context", "insights", "market", "performance", "performance-models", "performance-overview"]);
    assert.deepEqual(Object.keys(state.views.market.tools).sort(), ["market_action", "market_snapshot"]);
    assert.deepEqual(Object.keys(state.views.insights.tools).sort(), ["insights_open_session", "insights_snapshot"]);
    assert.deepEqual(Object.keys(state.views.context.tools).sort(),
      ["context_browser", "context_capture_set", "context_open_folder", "context_snapshot"]);
    assert.deepEqual(Object.keys(state.views.performance.tools).sort(), ["performance_open_models", "performance_open_overview", "performance_trace"]);
    assert.deepEqual(Object.keys(state.views["performance-overview"].tools).sort(),
      ["performance_diagnostics", "performance_models", "performance_open_models", "performance_open_trace", "performance_overview", "performance_recent"]);
    assert.deepEqual(Object.keys(state.views["performance-models"].tools).sort(),
      ["performance_models", "performance_open_overview", "performance_open_trace"]);
    for (const id of Object.keys(state.views)) {
      assert.equal(fs.existsSync(path.join(PLUGIN, state.views[id].entry)), true, id + " 的视图页面在位");
      assert.equal(typeof state.views[id].resources[Object.keys(state.views[id].resources)[0]].read, "function");
    }
    assert.deepEqual(Object.keys(state.commands).sort(), ["open-context", "open-insights", "open-market"]);
    // 首次使用：主导航亮未读蓝点（已读标记落在 ctx.extension.dataPath，不在运行目录）
    assert.deepEqual(state.slotUpdates.filter((u) => u.itemId === "insights"),
      [{ itemId: "insights", patch: { badge: "dot" }, scope: "app" }]);
    // 行情模块缺省关闭：侧栏入口隐藏（visible:false），不设 text；芯片条目 v658 起不走插槽
    // （载荷随状态文件下发、浮层自绘，清单声明保留但不写）；
    // 会话资源中心缺省关闭：启动器条目同样隐藏（它不注册视图、不查宿主能力、不写文件）
    assert.deepEqual(state.slotUpdates.filter((u) => u.itemId !== "insights").map((u) => [u.itemId, u.patch, u.scope]),
      [["market", { visible: false }, "app"], ["session-assets", { visible: false }, "app"]]);
    // 运行目录不存在时允许为监听而创建目录，不得因此写入其它文件
    assert.equal(fs.statSync(RUNTIME).isDirectory(), true, "为监听建了运行目录");
    assert.deepEqual(fs.readdirSync(RUNTIME), [], "运行目录里只有目录本身：没有 config.json / ext-open-request.json / inject-main.cjs");
    await state.commands["open-insights"]();
    await state.commands["open-context"]({ scope: { kind: "session", sessionId: "sess_by_command" } });
    assert.deepEqual(state.opened, [{ id: "insights", sessionId: undefined }, { id: "context", sessionId: "sess_by_command" }]);
    assert.deepEqual(fs.readdirSync(dataPath), [], "视图没有真正打开：已读标记不落盘（它属于扩展数据目录，不在运行目录）");
  } finally {
    if (handle) handle.dispose();
    uncaught.stop();
  }
  assert.ok(state.disposed.includes("view:insights") && state.disposed.includes("command:open-context"));
  assert.ok(state.disposed.includes("view:market") && state.disposed.includes("command:open-market"), "行情视图与命令同样随扩展释放");
  assert.ok(state.disposed.includes("env") && state.disposed.includes("workbench") && state.disposed.includes("context"));
});

test("Zero-Patch: without config.json the tools resolve the interpreter from the hooks fallback chain and follow the focused session", async () => {
  const uncaught = collectUncaught();
  const { ctx, state } = makeCtx(dataDir("tools"));
  spawns.length = 0;
  const handle = await extension.activate(ctx);
  try {
    const tools = state.views.context.tools;
    const first = await tools.context_snapshot.run({}, { view: { id: "v1" } });   // 视图不带会话：跟随焦点会话
    assert.equal(first.status, "ready");
    assert.equal(first.sessionId, "sess_focus_1");
    assert.equal(first.stats.ok, true);
    assert.equal(first.stats.interpreter, "py", "前三个候选不可用时让位给回退链的下一个");
    // 与 hooks 同款的回退链：Windows 是 zcode-python → python → python3 → py -3，其它平台 zcode-python → python3 → python → py -3
    assert.deepEqual(spawns.map((s) => s.file), process.platform === "win32" ? ["zcode-python", "python", "python3", "py"] : ["zcode-python", "python3", "python", "py"]);
    assert.deepEqual(spawns[3].args.slice(0, 5), ["-3", "-B", "-X", "utf8", path.join(PLUGIN, "zusage.py")]);
    assert.deepEqual(spawns[3].args.slice(5), ["session-stats", "sess_focus_1"]);
    assert.equal(spawns.every((s) => s.opts.windowsHide === true), true, "不闪控制台窗口");
    assert.deepEqual(first.capture, { enabled: false }, "req-capture.json 缺席一律按关闭");
    // 焦点会话追踪不依赖运行目录：workbench 推送新列表后，不带会话的视图跟着切
    state.onWorkbench({ sessions: [{ sessionId: "sess_focus_2", isDraft: true, focused: true }] });
    const second = await tools.context_snapshot.run({}, { view: { id: "v1" } });
    assert.equal(second.sessionId, "sess_focus_2");
    assert.equal(second.isDraft, true);
    assert.deepEqual(state.contextGets.map((a) => a.sessionId), ["sess_focus_1", "sess_focus_2"]);
    const insights = await state.views.insights.tools.insights_snapshot.run({ days: 7 });
    assert.equal(insights.ok, true);
    assert.equal(insights.extensionVersion, "zero-patch-test");
    assert.deepEqual(spawns[spawns.length - 1].args.slice(-2), ["insights", "7"]);
    const browser = await tools.context_browser.run({ limit: 5 }, { view: { id: "v1" } });
    assert.equal(browser.ok, true);
    assert.deepEqual(spawns[spawns.length - 1].args.slice(-2), ["sess_focus_2", JSON.stringify({ limit: 5, offset: 0 })]);
    assert.deepEqual(uncaught.seen, []);
    assert.deepEqual(fs.readdirSync(RUNTIME), [], "取数过程没有往运行目录写任何文件");
  } finally {
    handle.dispose();
    uncaught.stop();
  }
});

test("Zero-Patch: the open-request fallback polls every 10000ms, is unref'ed, and dispose leaves no timer or watcher behind", async () => {
  const uncaught = collectUncaught();
  const intervals = stubIntervals();
  const realStat = fs.stat;
  const statCalls = [];
  fs.stat = (...args) => {
    if (String(args[0]).endsWith("ext-open-request.json")) statCalls.push(Date.now());
    return realStat(...args);
  };
  const { ctx, state } = makeCtx(dataDir("poll"));
  await sleep(20);   // 上一条用例关掉的 watcher 要过一个事件循环才从句柄表里消失：先让基线落定
  const baselineWatchers = liveWatchers();
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    await sleep(150);
    assert.equal(intervals.intervals.length, 1, "只有一个周期定时器：没有额外的快轮询档");
    const poll = intervals.intervals[0];
    assert.equal(poll.ms, 10000, "轮询周期 10000ms");
    assert.equal(poll.unrefs, 1, "定时器 unref：不拖住扩展进程");
    assert.equal(poll.cleared, false);
    assert.equal(statCalls.length, 1, "激活即取一次种子：之后每个周期只做一次异步 stat");
    assert.ok(liveWatchers() > baselineWatchers, "激活后有一个真实的 fs.watch 在场");
    // 请求文件缺席时每拍只是一次落空的 stat：不报错、不打开视图
    poll.fn();
    await sleep(80);
    assert.equal(statCalls.length, 2);
    assert.deepEqual(state.opened, []);
    assert.deepEqual(state.warnings, []);
    handle.dispose();
    await sleep(80);
    assert.equal(poll.cleared, true, "dispose 清掉周期定时器");
    assert.equal(liveWatchers(), baselineWatchers, "dispose 关掉 fs.watch：没有残留监听");
    assert.deepEqual(uncaught.seen, []);
    // 已停用后迟到的轮询（例如 stat 回调还在路上）不再重建监听
    poll.fn();
    await sleep(80);
    assert.equal(liveWatchers(), baselineWatchers, "停用后的轮询不重建 watcher");
    assert.equal(statCalls.length, 3, "轮询本身照常发出 stat，回调按 disposed 直接返回");
  } finally {
    if (handle) handle.dispose();
    fs.stat = realStat;
    intervals.restore();
    uncaught.stop();
  }
  assert.equal(liveWatchers(), baselineWatchers, "重复 dispose 也无残留");
});

test("Zero-Patch: a watcher error triggers one immediate poll (delivery and rebuild) without waiting for the period; a fast-failing rebuilt watcher does not spin", async () => {
  const uncaught = collectUncaught();
  const intervals = stubIntervals();
  const { watchers, restore: restoreWatch } = stubWatchers();
  const realStat = fs.stat;
  const realNow = Date.now;
  let statCalls = 0;
  fs.stat = (...args) => {
    if (String(args[0]).endsWith("ext-open-request.json")) statCalls += 1;
    return realStat(...args);
  };
  const { ctx, state } = makeCtx(dataDir("error"));
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    await sleep(150);   // 种子落定
    assert.equal(watchers.length, 1, "激活时建一个 watcher");
    // 监听在场但事件丢了（Windows 上 fs.watch 可能漏事件），紧接着监听报 error：替身不派发变更事件
    writeRequest({ id: "req-before-error", viewId: "insights" });
    assert.deepEqual(state.opened, []);
    let statsBefore = statCalls;
    watchers[0].emit("error", new Error("EPERM"));
    assert.equal(watchers[0].closes, 1, "报 error 的 watcher 被关掉");
    await sleep(300);   // 补轮询（stat）→ 30ms 防抖 → 打开视图；全程没有触发周期轮询
    assert.deepEqual(state.opened, [{ id: "insights", sessionId: undefined }],
      "error 后立即补一次轮询，请求不等到下一个 10 秒周期");
    assert.equal(statCalls, statsBefore + 1, "error 回调同步补了一次轮询");
    assert.equal(watchers.length, 2, "补轮询顺带重建了监听，不等下一个周期");
    assert.equal(watchers[1].closes, 0);
    assert.equal(intervals.intervals[0].cleared, false, "周期定时器照旧：没有换成快轮询");
    assert.equal(intervals.intervals.length, 1);

    // 刚重建又报错：同一周期内不再补轮询，否则 error → 重建 → error 会转成忙循环；交给周期轮询重建
    statsBefore = statCalls;
    watchers[1].emit("error", new Error("EPERM"));
    await sleep(150);
    assert.equal(statCalls, statsBefore, "同一周期内的第二次 error 不再触发补轮询");
    assert.equal(watchers.length, 2, "没有连环重建");
    assert.equal(watchers[1].closes, 1);
    intervals.intervals[0].fn();
    await sleep(150);
    assert.equal(watchers.length, 3, "周期轮询发现 watcher 不在场则重建（既有逻辑不变）");

    // 限次按周期算：过了周期之后再报 error，照常立即补一次轮询
    statsBefore = statCalls;
    Date.now = () => realNow() + 60000;
    watchers[2].emit("error", new Error("EPERM"));
    await sleep(150);
    Date.now = realNow;
    assert.equal(statCalls, statsBefore + 1, "新周期里的 error 再次立即补轮询");
    assert.equal(watchers.length, 4);
    assert.deepEqual(uncaught.seen, []);
    assert.deepEqual(state.errors, []);
  } finally {
    Date.now = realNow;
    if (handle) handle.dispose();
    fs.stat = realStat;
    restoreWatch();
    intervals.restore();
    uncaught.stop();
  }
  assert.equal(watchers[watchers.length - 1].closes, 1, "dispose 关掉在场的 watcher");
  assert.equal(intervals.intervals[0].cleared, true);
});
