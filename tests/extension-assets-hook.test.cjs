"use strict";
// 会话资源中心挂载模块在扩展入口里的挂钩（specs/session-assets-invoke.md §2.2、§2.3、§5.1、§5.12）：
// extension-main.cjs 在同一激活事务内、行情挂载之后惰性 require 挂载模块并 await 它的 activate()，失败吞掉只记原因，
// 不影响 insights / context / 行情模块的注册与停用；ext-status.json 的 sessionAssets 只在模块处于启用态时为 true，
// 模块状态变化后重写；dispose() 停用模块；运行目录没有主桥（零补丁）时不写任何文件。
// 挂载模块本体换成 require.cache 里的替身——本文件只锁入口这一侧的挂钩，模块自身的行为由 tests/extension-assets.test.cjs 锁。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const requirePlugin = createRequire(path.join(PLUGIN, "extension-main.cjs"));
// 扩展进程按 ZUSAGE_PLUGIN_RUNTIME 定位运行目录：测试指向临时目录，激活时的写盘与监听不落在个人运行目录上（AGENTS.md §6）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-assets-hook-"));
const RUNTIME = path.join(TMP, "runtime");
process.env.ZUSAGE_PLUGIN_RUNTIME = RUNTIME;
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });
const ASSETS_KEY = requirePlugin.resolve("./extension-assets.cjs");
const EXT_STATUS = path.join(RUNTIME, "ext-status.json");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));

function makeCtx(name) {
  const dataPath = fs.mkdtempSync(path.join(TMP, name + "-data-"));
  const state = { views: {}, commands: {}, opened: [], slotUpdates: [], warnings: [], errors: [], disposed: [] };
  const disposable = (what) => ({ dispose() { state.disposed.push(what); } });
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "assets-hook-test", path: PLUGIN, dataPath },
    log: {
      info() {},
      warn(...args) { state.warnings.push(args); },
      error(...args) { state.errors.push(args); },
    },
    slots: { update(itemId, patch, scope) { state.slotUpdates.push({ itemId, patch, scope }); } },
    views: {
      register(id, def) { state.views[id] = def; return disposable("view:" + id); },
      async open(id, scope) { state.opened.push(scope === undefined ? { id } : { id, scope }); },
    },
    commands: { register(id, run) { state.commands[id] = run; return disposable("command:" + id); } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return disposable("env"); } },
    workbench: {
      async visibleSessions() { return [{ sessionId: "sess_focus_1", isDraft: false, focused: true, workspace: { rootPath: TMP } }]; },
      onDidChange() { return disposable("workbench"); },
    },
    context: {
      async get(arg) { return { sessionId: arg.sessionId, estimatedTokens: 1200, categories: [{ id: "messages", tokens: 1200, chars: 4800 }] }; },
      onDidChange() { return disposable("context"); },
    },
    sessions: { async openSession() {} },
  };
  return { ctx, state };
}

/* 运行目录重置：bridge 为真时放一个主桥占位文件（扩展据此决定要不要登记就绪状态），并保证没有上一条用例的状态文件。 */
function resetRuntime(bridge) {
  fs.rmSync(RUNTIME, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME, { recursive: true });
  if (bridge) fs.writeFileSync(path.join(RUNTIME, "inject-main.cjs"), "// placeholder\n");
}

function stubAssetsModule(exports) {
  require.cache[ASSETS_KEY] = { id: ASSETS_KEY, filename: ASSETS_KEY, loaded: true, exports };
}

function readExtStatus() {
  return JSON.parse(fs.readFileSync(EXT_STATUS, "utf8"));
}

/* 可控的挂载模块替身：createAssetsMount 记下入参并返回 mount；state 只在 activate() 走完之后才变成启用态。 */
function fakeMount(record, opts = {}) {
  const mount = {
    state: "inactive",
    calls: [],
    async activate() {
      mount.calls.push("activate");
      if (opts.activateDelayMs) await sleep(opts.activateDelayMs);
      if (opts.activateThrows !== undefined) throw opts.activateThrows;
      mount.state = opts.state || "active";
    },
    deactivate() {
      mount.calls.push("deactivate");
      if (opts.deactivateThrows) throw new Error("boom-deactivate");
    },
    status() {
      if (opts.statusThrows) throw new Error("boom-status");
      return { state: mount.state, viewRegistered: true };
    },
  };
  stubAssetsModule({
    createAssetsMount(ctx, deps) {
      record.push({ ctx, deps });
      return opts.returns === undefined ? mount : opts.returns;
    },
  });
  return mount;
}

/* 收集未捕获异常与未处理的 Promise 拒绝：挂钩把模块的失败吞在 try 里，不能靠未处理拒绝泄出去。 */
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

function assertOthersIntact(state) {
  // 性能中心自 V4.4 起是三个视图（追踪路由页＋overview 与 models 两个路由页），与行情、洞察、上下文同批注册；
  // 社区讨论视图（specs/community.md §4）自 T013 起随挂载模块无条件注册，一并列入「其余照常注册」的集合
  assert.deepEqual(Object.keys(state.views).sort(), ["community", "context", "insights", "market", "performance", "performance-models", "performance-overview"], "行情、洞察、上下文、性能三页与社区讨论共七个视图照常注册");
  assert.deepEqual(Object.keys(state.commands).sort(), ["open-context", "open-insights", "open-market"]);
}

test("hook: the mount is created inside the activation with the shared deps, awaited before ext-status.json is written, and stopped on dispose", async () => {
  resetRuntime(true);
  const uncaught = collectUncaught();
  const { ctx, state } = makeCtx("ok");
  const record = [];
  const mount = fakeMount(record, { activateDelayMs: 40 });
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    assert.equal(record.length, 1, "挂载模块只创建一次");
    assert.equal(record[0].ctx, ctx, "模块拿到的就是本次激活的 ctx");
    const deps = record[0].deps;
    assert.equal(typeof deps.onRuntimeDirEvent, "function", "运行目录事件源：请求文件的到达靠它");
    assert.equal(typeof deps.onStatusChange, "function", "状态变化回调：模块启用后要有人重写 ext-status.json");
    assert.equal(deps.runtimeDir, extension.runtimeDir, "运行目录与本入口的常量是同一个");
    assert.equal(typeof deps.pythonCandidates, "function", "解释器候选链函数与本入口的 CLI 调用同一条（模块每次启动 worker 时调用）");
    assert.equal(deps.interpreterUnusable, undefined, "模块按「任何启动失败都让位下一个候选」处理，不需要这个判定");
    assert.deepEqual(mount.calls, ["activate"], "activate() 在扩展激活返回之前已经走完");
    const status = readExtStatus();
    assert.equal(status.v, 1, "既有字段原样保留");
    assert.equal(status.openSession, true);
    assert.equal(status.grantRequest, false);
    assert.equal(status.sessionsGranted, null);
    assert.equal(typeof status.ts, "number");
    // 替身要等 40ms 才变成启用态：入口若没有 await，这里读到的会是不支持 / 未启用
    assert.equal(status.sessionAssets, true, "激活完成后的模块状态就是 ext-status.json 里的值");
    assert.deepEqual(state.errors, []);
    assert.deepEqual(state.warnings, []);
    assertOthersIntact(state);
  } finally {
    if (handle) handle.dispose();
    uncaught.stop();
  }
  assert.deepEqual(mount.calls, ["activate", "deactivate"], "dispose() 停用挂载模块");
  assert.ok(state.disposed.includes("view:market") && state.disposed.includes("view:insights"), "其它视图照常释放");
  assert.deepEqual(uncaught.seen, [], "无未捕获异常 / 未处理的 Promise 拒绝");
});

test("hook: an activate() failure is swallowed with its reason only; the other views, commands and market module keep working", async () => {
  const uncaught = collectUncaught();
  const cases = [
    { opts: { activateThrows: new Error("unsupported-version") }, reason: "unsupported-version" },
    { opts: { activateThrows: "plain string" }, reason: "plain string" },
    { opts: { activateThrows: new Error("") }, reason: "Error" },
    { opts: { activateDelayMs: 20, activateThrows: new Error("late failure") }, reason: "late failure" },
  ];
  try {
    for (const [index, item] of cases.entries()) {
      resetRuntime(true);
      const { ctx, state } = makeCtx("throw" + index);
      const record = [];
      const mount = fakeMount(record, item.opts);
      let handle = null;
      try {
        handle = await extension.activate(ctx);
        assert.deepEqual(state.errors, [["assets mount disabled:", item.reason]], "只记一条原因，不带堆栈");
        assert.deepEqual(state.warnings, []);
        assert.equal(readExtStatus().sessionAssets, false, "模块没起来，入口能力不亮");
        assertOthersIntact(state);
        await state.commands["open-market"]({ scope: { kind: "app" } });
        assert.deepEqual(state.opened, [{ id: "market", scope: "app" }], "行情命令不受影响");
      } finally {
        if (handle) handle.dispose();
      }
      assert.deepEqual(mount.calls, ["activate"], "没起来的模块不会被再次停用");
      assert.ok(state.disposed.includes("view:market"), "行情模块照常释放");
    }
  } finally {
    uncaught.stop();
  }
  assert.deepEqual(uncaught.seen, []);
});

test("hook: a module that fails to load or breaches the factory contract is swallowed the same way", async () => {
  const uncaught = collectUncaught();
  const broken = {};
  Object.defineProperty(broken, "createAssetsMount", { get() { throw new Error("boom-load"); } });
  const cases = [
    { exports: broken, reason: "boom-load" },
    { exports: {}, reason: "createAssetsMount is not a function" },
    { exports: { createAssetsMount: () => null }, reason: /activate/ },
    { exports: { createAssetsMount: "not a function" }, reason: "createAssetsMount is not a function" },
  ];
  try {
    for (const [index, item] of cases.entries()) {
      resetRuntime(true);
      stubAssetsModule(item.exports);
      const { ctx, state } = makeCtx("broken" + index);
      let handle = null;
      try {
        handle = await extension.activate(ctx);
        assert.equal(state.errors.length, 1, "只记一条原因");
        assert.equal(state.errors[0][0], "assets mount disabled:");
        if (item.reason instanceof RegExp) assert.match(state.errors[0][1], item.reason);
        else assert.equal(state.errors[0][1], item.reason);
        assert.equal(typeof state.errors[0][1], "string", "原因一律是字符串");
        assert.equal(readExtStatus().sessionAssets, false);
        assertOthersIntact(state);
      } finally {
        if (handle) handle.dispose();
      }
    }
  } finally {
    uncaught.stop();
  }
  assert.deepEqual(uncaught.seen, []);
});

test("hook: ext-status.json carries sessionAssets true only for the active state", async () => {
  const uncaught = collectUncaught();
  const cases = [
    { opts: { state: "active" }, expected: true },
    { opts: { state: "disabled" }, expected: false },
    { opts: { state: "unsupported" }, expected: false },
    { opts: { state: "inactive" }, expected: false },
    { opts: { state: "ACTIVE" }, expected: false, why: "大小写不同不是启用态" },
    { opts: { statusThrows: true }, expected: false, why: "status() 抛错按未启用处理" },
  ];
  try {
    for (const [index, item] of cases.entries()) {
      resetRuntime(true);
      const { ctx, state } = makeCtx("state" + index);
      fakeMount([], item.opts);
      let handle = null;
      try {
        handle = await extension.activate(ctx);
        assert.equal(readExtStatus().sessionAssets, item.expected, "state " + item.opts.state + (item.why ? "：" + item.why : ""));
        assert.deepEqual(state.errors, [], "状态不是启用不算错误");
      } finally {
        if (handle) handle.dispose();
      }
    }
  } finally {
    uncaught.stop();
  }
  assert.deepEqual(uncaught.seen, []);
});

test("hook: a status change rewrites ext-status.json; without status() or a status callback nothing is written on its own", async () => {
  resetRuntime(true);
  const uncaught = collectUncaught();
  const { ctx, state } = makeCtx("change");
  const record = [];
  const mount = fakeMount(record, { state: "disabled" });
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    const first = readExtStatus();
    assert.equal(first.sessionAssets, false);
    await sleep(15);   // ts 至少前进 1ms，才能分清新旧两份
    mount.state = "active";
    record[0].deps.onStatusChange();
    const second = readExtStatus();
    assert.equal(second.sessionAssets, true, "模块启用后主桥读到的入口能力要跟着变");
    assert.ok(second.ts > first.ts, "文件确实重写了");
    mount.state = "unsupported";
    record[0].deps.onStatusChange();
    assert.equal(readExtStatus().sessionAssets, false);
    await sleep(15);
    const before = readExtStatus().ts;
    mount.status = () => { throw new Error("boom-status"); };
    record[0].deps.onStatusChange();
    assert.equal(readExtStatus().sessionAssets, false, "回调里 status() 抛错不外溢，按未启用写");
    assert.ok(readExtStatus().ts > before);
    assert.deepEqual(state.errors, []);
  } finally {
    if (handle) handle.dispose();
    uncaught.stop();
  }
  assert.deepEqual(uncaught.seen, []);
});

test("hook: deactivate() runs once on dispose, its own failure is swallowed, and the other modules are still released", async () => {
  resetRuntime(true);
  const uncaught = collectUncaught();
  const { ctx, state } = makeCtx("dispose");
  const mount = fakeMount([], { deactivateThrows: true });
  const handle = await extension.activate(ctx);
  try {
    assert.equal(readExtStatus().sessionAssets, true);
    handle.dispose();
    handle.dispose();   // 幂等：不会第二次停用
  } finally {
    uncaught.stop();
  }
  assert.deepEqual(mount.calls, ["activate", "deactivate"]);
  assert.deepEqual(state.errors, [], "停用模块的异常不进日志");
  assert.ok(state.disposed.includes("view:insights") && state.disposed.includes("view:context") && state.disposed.includes("view:market"));
  assert.ok(state.disposed.includes("env") && state.disposed.includes("workbench") && state.disposed.includes("context"));
  assert.deepEqual(uncaught.seen, []);
});

test("hook: a refused session grant (not-granted) tells the mount to revoke; a granted reply does not", async () => {
  resetRuntime(true);
  const intervals = stubIntervals();
  const uncaught = collectUncaught();
  const record = [];
  const { ctx, state } = makeCtx("revoke");
  ctx.grants = undefined;
  ctx.sessions.openSession = async () => { const e = new Error("not granted"); e.code = "not-granted"; throw e; };
  const mount = fakeMount(record, {});
  mount.revokeCalls = 0;
  mount.revokeGrant = () => { mount.revokeCalls += 1; };
  const handle = await extension.activate(ctx);
  try {
    assert.equal(readExtStatus().sessionAssets, true);
    // 「从浮层打开会话」被宿主拒绝（not-granted）：入口把授权状态记为假，并通知挂载模块
    writeOpenRequest({ id: "req-revoke-1", ts: Date.now(), viewId: "session", sessionId: "sess_revoke_1" });
    intervals.intervals[0].fn();
    await sleep(120);
    assert.equal(mount.revokeCalls, 1, "授权被拒 → revokeGrant 恰好一次");
    const st = readExtStatus();
    assert.equal(st.sessionsGranted, false, "入口的授权状态为假");
    assert.equal(st.sessionAssets, true, "模块本身仍启用（入口能力不变）");
    assert.equal(fs.existsSync(path.join(RUNTIME, "ext-open-ack.json")), true, "给浮层回了拒绝的应答");
  } finally {
    if (handle) handle.dispose();
    intervals.restore();
    uncaught.stop();
  }
  assert.deepEqual(uncaught.seen, []);
});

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

/* 与 extension-zero-patch 同款：写一条 ext-open-request.json 并把 mtime 显式拨后 */
function writeOpenRequest(body) {
  const reqPath = path.join(RUNTIME, "ext-open-request.json");
  fs.writeFileSync(reqPath, JSON.stringify({ ts: Date.now(), ...body }));
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(reqPath, later, later);
  return reqPath;
}

test("hook: Zero-Patch (no inject-main.cjs in the runtime dir) still activates the mount but never writes ext-status.json", async () => {
  resetRuntime(false);
  const uncaught = collectUncaught();
  const { ctx, state } = makeCtx("zero");
  const record = [];
  const mount = fakeMount(record, {});
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    assert.deepEqual(mount.calls, ["activate"], "纯原生模式下挂载模块照常激活（启动器入口可用）");
    assert.equal(fs.existsSync(EXT_STATUS), false, "运行目录没有主桥就不登记就绪状态");
    record[0].deps.onStatusChange();
    assert.equal(fs.existsSync(EXT_STATUS), false, "状态变化回调同样不写");
    assert.deepEqual(fs.readdirSync(RUNTIME), [], "运行目录里没有多出任何文件");
    assert.deepEqual(state.errors, []);
    assertOthersIntact(state);
  } finally {
    if (handle) handle.dispose();
    uncaught.stop();
  }
  assert.deepEqual(mount.calls, ["activate", "deactivate"]);
  assert.deepEqual(uncaught.seen, []);
});
