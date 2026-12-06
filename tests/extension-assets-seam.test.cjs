"use strict";
// 会话资源中心——真接缝回归：真实的 extension-main.cjs + 真实的 extension-assets.cjs，deps 由入口原样构造（不替身），
// 只把 child_process.spawn 换成讲 assets_query.py serve 协议的内存桩。
// 锁的是「入口传给挂载模块的解释器候选链，模块按同一形状消费」：2026-12 真机首验时入口传的是函数、模块按数组遍历，
// 启动 worker 抛 unhandled rejection（TypeError: cands is not iterable），两侧各自的测试却都是绿的
// （入口测试把模块换成替身、模块测试把候选链写成数组）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const H = require("./helpers/extension-assets-harness.cjs");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const requirePlugin = createRequire(path.join(PLUGIN, "extension-main.cjs"));
// 扩展进程按 ZUSAGE_PLUGIN_RUNTIME 定位运行目录：测试指向临时目录，监听与写盘不落在个人运行目录上（AGENTS.md §6）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-assets-seam-"));
const RUNTIME = path.join(TMP, "runtime");
process.env.ZUSAGE_PLUGIN_RUNTIME = RUNTIME;
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

/* 只替换 spawn：挂载模块加载时从 child_process 解构拿引用，所以必须赶在任何模块加载之前 */
const cp = require("node:child_process");
const realSpawn = cp.spawn;
// 首个候选：ping 被拒（让位）；之后每个候选都是讲协议的正常桩
const spawnRecorder = H.createSpawnRecorder({ plan: [() => H.createStubWorker({ failPing: true }), "ok"] });
cp.spawn = spawnRecorder;

const unhandled = [];
const onRejection = (reason) => unhandled.push(reason);
process.on("unhandledRejection", onRejection);

const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));
const ASSETS_KEY = requirePlugin.resolve("./extension-assets.cjs");
assert.ok(!require.cache[ASSETS_KEY], "模块尚未加载（spawn 替换先于模块加载）");

function makeCtx() {
  const dataPath = fs.mkdtempSync(path.join(TMP, "data-"));
  const state = { views: {}, opened: [] };
  const disposable = () => ({ dispose() {} });
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "assets-seam-test", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: {
      register(id, def) { state.views[id] = def; return disposable(); },
      async open(id, scope) { state.opened.push({ id, scope }); },
    },
    commands: { register() { return disposable(); } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return disposable(); } },
    workbench: {
      async visibleSessions() { return []; },
      onDidChange() { return disposable(); },
    },
    context: {
      async get() { return { categories: [] }; },
      onDidChange() { return disposable(); },
    },
    // 门面按宿主事实 §5 的形状（夹具桩）；openSession 是既有「跳转会话」动作用的
    sessions: Object.assign({ async openSession() {} }, H.createFacade()),
  };
  return { ctx, state };
}

async function until(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await H.wait(20);
  }
  return pred();
}

test("seam: 入口传给模块的候选链函数被模块按数组消费——worker 用配置的 python_path 起得来，首个候选失败让位下一个", async () => {
  fs.rmSync(RUNTIME, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME, { recursive: true });
  fs.writeFileSync(path.join(RUNTIME, "inject-main.cjs"), "// placeholder\n");
  const configured = path.join(TMP, "configured-python");
  fs.writeFileSync(path.join(RUNTIME, "config.json"), JSON.stringify({ session_assets_enabled: true, python_path: configured }));
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const def = state.views["session-assets"];
    assert.ok(def && typeof def.onDidOpen === "function", "视图已注册");
    assert.strictEqual(spawnRecorder.calls.length, 0, "worker 是惰性的：绑定前不启动");

    // 一条合法请求 → 入口的运行目录事件源（fs.watch）→ 模块校验归属后请求打开视图
    const requestId = "ab".repeat(16);
    H.writeReq(RUNTIME, { requestId, seq: 1, windowKey: "1", scope: { kind: "project", host: "zcode", hostId: "local", projectId: "proj-1" } });
    assert.ok(await until(() => state.opened.length === 1, 6000), "模块经入口的事件源读到请求并请求打开视图");
    assert.deepStrictEqual(state.opened[0], { id: "session-assets", scope: "app" });

    // 宿主打开视图：onDidOpen 带实例 id
    const instanceId = "11111111-2222-4333-8444-555555555555";
    def.onDidOpen(H.makeView(null, instanceId));
    await H.flush();
    const ack = H.readAck(RUNTIME, requestId);
    assert.strictEqual(ack && ack.state, "bound");
    assert.strictEqual(ack.instanceId, instanceId);

    const snap = await def.tools.assets_snapshot.run({}, { view: { id: instanceId } });
    assert.strictEqual(snap.status, "ready", "取数成功（不是 unavailable / interpreter_unavailable，更没有抛出）");
    assert.deepStrictEqual(unhandled, [], "没有未处理的 Promise 拒绝");
    assert.strictEqual(spawnRecorder.calls.length, 2, "首个候选启动失败（error 事件）后让位下一个候选");
    assert.strictEqual(spawnRecorder.calls[0].cmd, configured, "首个候选 = 运行目录 config.json 的 python_path（入口候选链函数给出的）");
    assert.deepStrictEqual(spawnRecorder.calls[0].args.slice(-3), ["-B", path.join(PLUGIN, "assets_query.py"), "serve"]);
    assert.strictEqual(spawnRecorder.calls[1].cmd, "zcode-python", "让位给入口链的下一个候选");
  } finally {
    try { if (handle && typeof handle.dispose === "function") handle.dispose(); } catch { /* ignore */ }
    try { extension.deactivate(); } catch { /* ignore */ }
  }
});

test("seam: 没有配置 python_path 时首个候选是宿主托管入口，整条链按入口的平台顺序", async () => {
  fs.rmSync(RUNTIME, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME, { recursive: true });
  fs.writeFileSync(path.join(RUNTIME, "inject-main.cjs"), "// placeholder\n");
  fs.writeFileSync(path.join(RUNTIME, "config.json"), JSON.stringify({ session_assets_enabled: true }));
  const before = spawnRecorder.calls.length;
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const def = state.views["session-assets"];
    const requestId = "cd".repeat(16);
    H.writeReq(RUNTIME, { requestId, seq: 1, windowKey: "1", scope: { kind: "project", host: "zcode", hostId: "local", projectId: "proj-1" } });
    assert.ok(await until(() => state.opened.length === 1, 6000));
    const instanceId = "22222222-2222-4333-8444-555555555555";
    def.onDidOpen(H.makeView(null, instanceId));
    await H.flush();
    const snap = await def.tools.assets_snapshot.run({}, { view: { id: instanceId } });
    assert.strictEqual(snap.status, "ready");
    assert.deepStrictEqual(unhandled, []);
    const cmds = spawnRecorder.calls.slice(before).map((c) => c.cmd);
    assert.strictEqual(cmds[0], "zcode-python", "入口候选链函数在非 Windows 上的首个候选（测试只在 POSIX 上断言顺序）");
  } finally {
    try { if (handle && typeof handle.dispose === "function") handle.dispose(); } catch { /* ignore */ }
    try { extension.deactivate(); } catch { /* ignore */ }
  }
});

test("seam: 收尾——恢复 child_process.spawn", () => {
  cp.spawn = realSpawn;
  process.removeListener("unhandledRejection", onRejection);
  assert.strictEqual(cp.spawn, realSpawn);
});
