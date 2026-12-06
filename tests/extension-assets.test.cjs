"use strict";
// 会话资源中心 · 扩展挂载模块的离线回归（specs/session-assets-invoke.md §5、§9 可离线验证的场景）。
// 假 ctx + 临时运行目录 + 内存桩 worker（同一 JSON 行协议），全部确定性；真实子进程用例
// （assets_query.py serve + 合成夹具库）在文件末尾，机器没有 Python 时显式跳过并写明原因。
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const H = require("./helpers/extension-assets-harness.cjs");

const REQ_RE = /^assets-req-(\d{12})-([0-9a-f]{32})\.json$/;
const PROJ_SCOPE = { kind: "project", host: "zcode", hostId: "local", projectId: "proj-1" };
const PROJ2_SCOPE = { kind: "project", host: "zcode", hostId: "local", projectId: "proj-2" };
const SESS_SCOPE = { kind: "session", host: "zcode", hostId: "local", sessionId: "sess_1", workspaceKey: "/synthetic/ws" };

let reqCounter = 0;
const rid = () => String(++reqCounter).padStart(32, "0");
let seqCounter = 0;

function defaultFacadeRows() {
  return {
    sessionsByProject: {
      "proj-1": [H.sessionRow("sess_1", "proj-1")],
      "proj-2": [H.sessionRow("sess_2", "proj-2")],
    },
    summaries: { sess_1: H.sessionRow("sess_1", "proj-1") },
  };
}

function makeDeps(h, extra = {}) {
  return Object.assign({
    runtimeDir: h.runtimeDir,
    onRuntimeDirEvent: h.onRuntimeDirEvent,
    pythonCandidates: [["py-candidate-bin"]],
    spawnWorker: h.spawnWorker,
    idleExitMs: 10 * 60 * 1000,
    callTimeoutMs: 5000,
  }, extra);
}

/* 建夹具 + 挂载 + 激活（默认开关开启） */
async function setup(opts = {}, depsExtra = {}) {
  const h = H.createCtx(Object.assign({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() }, opts));
  const spawnWorker = H.createSpawnRecorder(opts.worker || {});
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, Object.assign({ spawnWorker }, depsExtra)));
  await mount.activate();
  return { h, mount, spawnWorker, tools: () => h.registeredViews["session-assets"].tools };
}

/* 写一条请求 → 发运行目录事件 → 推一轮处理（绕过 30ms 去抖，保证确定性） */
async function submit(h, mount, { scope, windowKey = "w1", requestId = rid(), ttlMs, createdAt, seq }) {
  const s = seq === undefined ? ++seqCounter : seq;
  H.writeReq(h.runtimeDir, { requestId, seq: s, windowKey, scope, ttlMs, createdAt });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await H.flush();
  return requestId;
}

/* 一次完整绑定：请求 → 打开 → onDidOpen → bound */
async function bindOnce(h, mount, opts = {}) {
  const requestId = await submit(h, mount, opts);
  const st = mount.debugState();
  assert.strictEqual(st.instances.length, 1, "恰好一个存活实例");
  const inst = st.instances[0];
  assert.strictEqual(inst.bound, true, "实例已绑定");
  const ack = H.readAck(h.runtimeDir, requestId);
  assert.ok(ack, "bound 应答已写出");
  assert.strictEqual(ack.state, "bound");
  assert.strictEqual(ack.instanceId, inst.instanceId);
  return { requestId, instanceId: inst.instanceId, generation: inst.generation };
}

/* ---------- 状态与注册 ---------- */

test("开启时激活：视图注册、启动器恢复默认、state=active", async () => {
  const { h, mount } = await setup();
  assert.strictEqual(mount.status().state, "active");
  assert.strictEqual(mount.status().viewRegistered, true);
  assert.ok(h.registeredViews["session-assets"], "视图已注册");
  assert.ok(h.registeredViews["session-assets"].tools.assets_snapshot, "工具层已挂");
  const launcher = h.slotUpdates.filter((u) => u.itemId === "session-assets");
  assert.ok(launcher.length >= 1);
  assert.strictEqual(launcher[launcher.length - 1].patch.visible, null, "开启 → visible:null 恢复清单默认");
  assert.strictEqual(launcher[0].scope, "app");
  mount.deactivate();
  h.cleanup();
});

test("开关关闭零足迹：不注册视图、隐藏启动器、不处理请求文件、不启动 worker、不写文件", async () => {
  const { h, mount, spawnWorker } = await setup({ config: { session_assets_enabled: false } });
  assert.strictEqual(mount.status().state, "disabled");
  assert.strictEqual(mount.status().viewRegistered, false);
  assert.strictEqual(Object.keys(h.registeredViews).length, 0, "视图未注册");
  const launcher = h.slotUpdates.filter((u) => u.itemId === "session-assets");
  assert.strictEqual(launcher[launcher.length - 1].patch.visible, false, "关闭 → 启动器隐藏");
  const requestId = rid();
  H.writeReq(h.runtimeDir, { requestId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 1, "请求文件未被处理");
  assert.strictEqual(H.readAck(h.runtimeDir, requestId), null, "没有应答");
  assert.strictEqual(spawnWorker.calls.length, 0, "worker 未启动");
  assert.strictEqual(h.openedViews.length, 0, "没有打开视图");
  assert.deepStrictEqual(h.logLines, [], "关闭时不记任何日志");
  mount.deactivate();
  h.cleanup();
});

test("关闭 + 宿主缺门面：不查宿主能力、状态仍是 disabled、不记 unsupported 警告；上一代文件不清", async () => {
  const h = H.createCtx({ config: { session_assets_enabled: false }, noSessions: true });
  const leftoverId = rid();
  H.writeReq(h.runtimeDir, { requestId: leftoverId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  assert.strictEqual(mount.status().state, "disabled", "开关关着就不看宿主能力");
  assert.deepStrictEqual(h.logLines, [], "缺省关闭的用户不会在日志里看到 unsupported");
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 1, "关闭时不清上一代文件（主进程启动时清）");
  // 运行期打开开关：此时才查能力 → 宿主缺门面 → unsupported，记一条警告，上一代文件仍不重放（本模块不处理）
  h.writeConfig({ session_assets_enabled: true });
  h.emitRuntimeEvent("config.json");
  await H.wait(70);
  await H.flush();
  assert.strictEqual(mount.status().state, "unsupported");
  assert.strictEqual(mount.status().reason, "unsupported-version");
  assert.strictEqual(h.logLines.filter((l) => l[0] === "warn").length, 1, "开着开关才记一条警告");
  assert.strictEqual(Object.keys(h.registeredViews).length, 0, "不注册");
  const launcher = h.slotUpdates.filter((u) => u.itemId === "session-assets");
  assert.strictEqual(launcher[launcher.length - 1].patch.visible, false, "启动器隐藏");
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  assert.strictEqual(H.readAck(h.runtimeDir, leftoverId), null, "unsupported 状态不处理请求文件");
  mount.deactivate();
  h.cleanup();
});

test("宿主缺能力 → unsupported + 原因码，不注册、隐藏启动器", async () => {
  const h = H.createCtx({ config: { session_assets_enabled: true }, facade: defaultFacadeRows(), noSessions: true });
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h));
  await mount.activate();
  const st = mount.status();
  assert.strictEqual(st.state, "unsupported");
  assert.strictEqual(st.reason, "unsupported-version");
  assert.strictEqual(st.viewRegistered, false);
  assert.strictEqual(Object.keys(h.registeredViews).length, 0);
  const launcher = h.slotUpdates.filter((u) => u.itemId === "session-assets");
  assert.strictEqual(launcher[launcher.length - 1].patch.visible, false);
  assert.strictEqual(h.logLines.filter((l) => l[0] === "warn" && l[1] === "assets mount disabled: unsupported-version").length, 1,
    "开着开关遇到旧宿主：记一条警告，方便定位");
  mount.deactivate();
  h.cleanup();
});

test("清单未声明 → 完全静默（inactive、零注册、零插槽）", async () => {
  const { h, mount } = await setup({ manifest: "undeclared" });
  assert.strictEqual(mount.status().state, "inactive");
  assert.strictEqual(Object.keys(h.registeredViews).length, 0);
  assert.strictEqual(h.slotUpdates.length, 0, "没有插槽更新");
  mount.deactivate();
  h.cleanup();
});

test("status() 四种状态与停用幂等", async () => {
  const h = H.createCtx({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  assert.strictEqual(mount.status().state, "inactive");   // 未激活
  await mount.activate();
  assert.strictEqual(mount.status().state, "active");
  mount.deactivate();
  assert.strictEqual(mount.status().state, "inactive");
  mount.deactivate();   // 幂等
  assert.strictEqual(mount.status().state, "inactive");
  h.cleanup();
});

/* ---------- 请求接收与校验 ---------- */

test("正常请求：打开视图、绑定、bound 应答形状完整且请求文件被删", async () => {
  const { h, mount } = await setup();
  const { requestId } = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, requestId);
  assert.strictEqual(ack.v, 1);
  assert.strictEqual(ack.requestId, requestId);
  assert.ok(typeof ack.at === "number" && ack.at > 0);
  assert.ok(/^[0-9a-f]{32}$/.test(ack.requestId));
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0, "请求文件处理后删除");
  assert.strictEqual(h.openedViews.length, 1);
  assert.strictEqual(h.openedViews[0].scope, "app");
  mount.deactivate();
  h.cleanup();
});

test("畸形请求：直接删除、不写应答、不打开视图", async () => {
  const { h, mount } = await setup();
  const t = Date.now();
  const cases = [
    { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE, v: 2 },            // v 不符
    { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE, _nameSeq: 1 },      // seq 与文件名不符
    { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE, createdAt: t + 60000 }, // createdAt 晚 60 秒
    { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE, ttlMs: 0 },          // ttl 下界外
    { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE, ttlMs: 60001 },      // ttl 上界外
    { requestId: rid(), seq: ++seqCounter, windowKey: "x".repeat(65), scope: PROJ_SCOPE },          // windowKey 超长
    { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: null },                          // 撤销请求缺 revokeOf
  ];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const seq = c._nameSeq !== undefined ? 1 : c.seq;   // 故意让内容 seq 与文件名不一致
    const name = H.reqFileName(c.requestId, seq);
    fs.writeFileSync(path.join(h.runtimeDir, name), JSON.stringify({
      v: 1, createdAt: c.createdAt !== undefined ? c.createdAt : Date.now(), ttlMs: 15000, scope: null, ...c,
    }), "utf8");
  }
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0, "畸形文件全部删除");
  for (const c of cases) assert.strictEqual(H.readAck(h.runtimeDir, c.requestId), null, "畸形不写应答");
  assert.strictEqual(h.openedViews.length, 0, "不打开视图");
  assert.ok(mount.debugState().diagCounts.req_malformed >= 1, "记了畸形诊断");
  mount.deactivate();
  h.cleanup();
});

test("过期请求：删除、不写应答", async () => {
  const { h, mount } = await setup();
  const requestId = rid();
  H.writeReq(h.runtimeDir, { requestId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE,
    createdAt: Date.now() - 20000, ttlMs: 15000 });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0);
  assert.strictEqual(H.readAck(h.runtimeDir, requestId), null, "过期不写应答");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

test("同窗归并：同 windowKey 只有 seq 最大的进入处理，其余回 superseded", async () => {
  const { h, mount } = await setup();
  const oldId = rid();
  const newId = rid();
  H.writeReq(h.runtimeDir, { requestId: oldId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  H.writeReq(h.runtimeDir, { requestId: newId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.readAck(h.runtimeDir, oldId).state, "superseded");
  assert.strictEqual(H.readAck(h.runtimeDir, newId).state, "bound");
  assert.strictEqual(h.openedViews.length, 1, "只打开一次");
  mount.deactivate();
  h.cleanup();
});

test("不同窗口各自处理；已处理 requestId 重放不再处理", async () => {
  const { h, mount } = await setup();
  const idA = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "wA" });
  // 已处理的请求重放：写回同名文件再发事件
  H.writeReq(h.runtimeDir, { requestId: idA, seq: 1, windowKey: "wA", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0, "重放文件被清掉");
  assert.strictEqual(h.openedViews.length, 1, "没有第二次打开");
  mount.deactivate();
  h.cleanup();
});

test("scope 形状非法（文件边界重验）：删除、回 failed/scope_mismatch、不打开视图", async () => {
  const { h, mount } = await setup();
  const badScopes = [
    { kind: "task", host: "zcode", hostId: "local", projectId: "p" },
    { kind: "project", host: "zcode", hostId: "remote", projectId: "p" },
    { kind: "project", host: "zcode", hostId: "local", projectId: "x".repeat(201) },
    { kind: "project", host: "zcode", hostId: "local", projectId: "p", sessionId: "sess_1" },
    { kind: "session", host: "zcode", hostId: "local", sessionId: "bad-shape", workspaceKey: "/w" },
    { kind: "session", host: "zcode", hostId: "local", sessionId: "sess_1", workspaceKey: "" },
  ];
  const ids = [];
  for (const scope of badScopes) {
    const requestId = rid();
    ids.push(requestId);
    H.writeReq(h.runtimeDir, { requestId, seq: ++seqCounter, windowKey: "w1", scope });
  }
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0);
  for (const id of ids) {
    const ack = H.readAck(h.runtimeDir, id);
    assert.strictEqual(ack.state, "failed");
    assert.strictEqual(ack.error, "scope_mismatch", "对端立刻得到结论，不用等到超时");
  }
  assert.strictEqual(h.facade.calls.listProjects.length, 0, "形状不对不进权威校验");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

/* ---------- 权威校验 ---------- */

test("项目范围：项目不存在 → failed/scope_mismatch", async () => {
  const { h, mount } = await setup();
  const id = await submit(h, mount, { scope: { ...PROJ_SCOPE, projectId: "nope" }, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "scope_mismatch");
  assert.strictEqual(h.openedViews.length, 0, "校验失败不打开视图");
  mount.deactivate();
  h.cleanup();
});

test("项目范围：存在但非本机 → failed/remote_unsupported", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: { projects: [{ project: { kind: "app", projectId: "proj-1", sourceServerId: "srv-9" }, title: "Alpha" }], sessionsByProject: {}, summaries: {} },
  });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "remote_unsupported");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

test("成员级反向校验：混入的其它项目成员被剔除并标 partial", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: {
      sessionsByProject: {
        "proj-1": [H.sessionRow("sess_1", "proj-1"), H.sessionRow("sess_2", "proj-2")],   // 第二行是别的项目的会话
      },
      summaries: {},
    },
  });
  const spawnWorker = H.createSpawnRecorder({ assetCount: 1 });
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const inst = mount.debugState().instances[0];
  assert.strictEqual(inst.memberCount, 1, "混入成员被剔除");
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: inst.instanceId } });
  assert.strictEqual(snap.status, "partial", "有剔除即 partial");
  mount.deactivate();
  h.cleanup();
});

test("deps.pythonCandidates 传函数（入口导出的同款）也认：每次启动 worker 时调用，候选按数组消费", async () => {
  // 真机首验回归：入口传的是函数，模块曾按数组直接遍历 → TypeError 把 worker 启动整个卡死
  const seen = [];
  const { h, mount, spawnWorker } = await setup({}, {
    pythonCandidates: (rt) => { seen.push(rt); return [["py-from-function", "--flag"]]; },
  });
  const first = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: first.instanceId } });
  assert.strictEqual(spawnWorker.calls.length, 1, "worker 用函数给出的候选起来了");
  assert.strictEqual(spawnWorker.calls[0].cmd, "py-from-function");
  assert.deepStrictEqual(spawnWorker.calls[0].args.slice(0, 2), ["--flag", "-B"]);
  assert.deepStrictEqual(seen, [h.runtimeDir], "函数在启动 worker 时才调用，入参是运行目录");
  assert.strictEqual(snap.status, "ready");
  mount.deactivate();
  h.cleanup();
});

test("deps.pythonCandidates 形状不对（函数返回字符串 / 抛错）时回落平台缺省链，不抛 TypeError", async () => {
  const expected = process.platform === "win32" ? "zcode-python" : "zcode-python";
  // （字符串条目是候选链本来就认的形态：tryCandidate 对数组和字符串都处理，不在「形状不对」之列）
  for (const bad of [() => "python3", () => { throw new Error("boom"); }, 42, {}]) {
    const { h, mount, spawnWorker } = await setup({}, { pythonCandidates: bad });
    const first = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: first.instanceId } });
    assert.strictEqual(snap.status, "ready", "候选链形状 %j 不影响取数", bad);
    assert.strictEqual(spawnWorker.calls[0].cmd, expected, "回落平台缺省链的首个候选");
    mount.deactivate();
    h.cleanup();
  }
});

test("候选链全失败：拒绝照常传给等待方，且不泄漏 unhandledRejection（worker start 的 .finally 派生 promise 回归锁）", async () => {
  // failPing 让唯一候选 ping 被拒 → tryCandidate resolve(null) → 链尽 throw interpreter_unavailable；
  // plan:["error"] 的桩语义是 ping 握手成功后才补发 error，触发不了链尽拒绝，故不用它。
  const { h, mount } = await setup({ worker: { failPing: true } });
  const leaks = [];
  const onLeak = (reason) => {
    const msg = String((reason && (reason.reason || reason.message)) || reason);
    if (msg.includes("unavailable")) leaks.push(msg);
  };
  process.on("unhandledRejection", onLeak);
  try {
    const requestId = await submit(h, mount, { scope: PROJ_SCOPE });
    assert.strictEqual(H.readAck(h.runtimeDir, requestId).state, "bound", "worker 惰性启动：绑定照常完成");
    const inst = mount.debugState().instances[0];
    const tools = h.registeredViews["session-assets"].tools;
    const snap = await tools.assets_snapshot.run({}, { view: { id: inst.instanceId } });
    // 泄漏形态是拒绝后的微任务链，给足排空窗口再断言
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(snap.error || snap.status === "failed",
      "候选耗尽的拒绝照常传播到工具应答: " + JSON.stringify(snap).slice(0, 240));
    assert.strictEqual(leaks.length, 0, `不得出现 unhandledRejection：${leaks.join("; ")}`);
  } finally {
    process.off("unhandledRejection", onLeak);
    mount.deactivate();
    h.cleanup();
  }
});

test("同 cwd 两个项目互不可见：各自绑定只带自己的成员", async () => {
  const { h, mount, spawnWorker } = await setup();
  const first = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  await tools.assets_snapshot.run({}, { view: { id: first.instanceId } });   // worker 惰性启动：工具调用才 spawn
  const firstOpens = spawnWorker.last().state.opens.slice();
  assert.strictEqual(firstOpens.length, 1);
  assert.strictEqual(firstOpens[0].sessions.length, 1);
  assert.strictEqual(firstOpens[0].sessions[0].sessionId, "sess_1");
  // 换绑到 proj-2：同 cwd 场景下第二个项目看不到第一个项目的会话
  await submit(h, mount, { scope: PROJ2_SCOPE, windowKey: "w1" });
  await tools.assets_snapshot.run({}, { view: { id: first.instanceId } });
  const opens = spawnWorker.last().state.opens;
  assert.strictEqual(opens.length, 1, "换绑后新 worker 只登记新范围");
  assert.strictEqual(opens[0].sessions.length, 1);
  assert.strictEqual(opens[0].sessions[0].sessionId, "sess_2");
  mount.deactivate();
  h.cleanup();
});

test("会话范围：workspaceKey 不等 → failed/scope_mismatch", async () => {
  const { h, mount } = await setup();
  const id = await submit(h, mount, { scope: { ...SESS_SCOPE, workspaceKey: "/other/path" }, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "scope_mismatch");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

test("会话范围：远端会话 → failed/remote_unsupported", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: { sessionsByProject: {}, summaries: { sess_1: H.sessionRow("sess_1", "proj-1", { sourceServerId: "srv-9" }) } },
  });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  const id = await submit(h, mount, { scope: SESS_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, id).error, "remote_unsupported");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

test("会话范围：未知会话（forbidden）→ failed/scope_mismatch", async () => {
  const { h, mount } = await setup();
  const id = await submit(h, mount, { scope: { ...SESS_SCOPE, sessionId: "sess_ghost" }, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "scope_mismatch");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

test("会话范围：成功绑定后 open_scope 恰好一条成员且等于 scope.sessionId", async () => {
  const { h, mount, spawnWorker } = await setup();
  const bound = await bindOnce(h, mount, { scope: SESS_SCOPE, windowKey: "w1" });
  await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  const opens = spawnWorker.last().state.opens;
  assert.strictEqual(opens.length, 1);
  assert.strictEqual(opens[0].sessions.length, 1);
  assert.strictEqual(opens[0].sessions[0].sessionId, "sess_1");
  mount.deactivate();
  h.cleanup();
});

test("门面 not-granted → failed/denied（§8 错误码；permission-denied 只是页面状态名）；不打开视图、不启动 worker；授权恢复后下一次请求照常绑定", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: { stickyError: { code: "not-granted" }, sessionsByProject: {}, summaries: {} },
  });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  const id1 = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, id1).error, "denied");
  assert.ok(h.facade.calls.listProjects.length >= 1, "第一次确实调了门面");
  // 授权仍未恢复：每条请求都再问一次门面（不读 CLI 库、不启动 worker），结论不变
  const id2 = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w2" });
  assert.strictEqual(H.readAck(h.runtimeDir, id2).error, "denied");
  assert.strictEqual(h.facade.calls.listProjects.length, 2, "不因上次被拒而短路：门面是授权的唯一权威");
  assert.strictEqual(h.openedViews.length, 0, "被拒时不打开视图");
  assert.strictEqual(spawnWorker.calls.length, 0, "被拒时不读 CLI 库");
  // 用户重新授权：门面恢复应答 → 下一次请求照常绑定（不需要重启扩展）
  h.facade.state.stickyError = null;
  h.facade.state.sessionsByProject = defaultFacadeRows().sessionsByProject;
  h.facade.state.summaries = defaultFacadeRows().summaries;
  const againBound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w3" });
  assert.strictEqual(H.readAck(h.runtimeDir, againBound.requestId).state, "bound", "授权恢复后照常绑定");
  assert.strictEqual(h.facade.calls.listProjects.length, 3, "恢复后的请求照常走门面");
  mount.deactivate();
  h.cleanup();
});

test("revokeGrant()：已绑定的实例立即进入 permission-denied（清空、停 worker），之后的门面读成功可恢复", async () => {
  const { h, mount, spawnWorker } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const snap1 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap1.status, "ready");
  mount.revokeGrant();
  await H.flush();
  const snap2 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap2.status, "permission-denied", "授权被拒后页面照实显示");
  assert.strictEqual(snap2.scope.label, "", "展示标签已清空");
  assert.strictEqual(snap2.counts, null, "不读 CLI 库");
  assert.strictEqual(mount.debugState().instances[0].workerAlive, false, "worker 已停");
  assert.ok(spawnWorker.last().state.killed >= 1);
  // 恢复：同范围再发起一次 → 门面读成功 → 重新绑定
  const again = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, again).state, "bound", "恢复后照常绑定");
  const snap3 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap3.status, "ready");
  // 停用之后 revokeGrant 没有任何动作（实例表已清、不置拒绝标志）
  mount.deactivate();
  mount.revokeGrant();
  assert.strictEqual(mount.debugState().grantDenied, false, "停用后不置拒绝标志");
  assert.strictEqual(mount.debugState().instances.length, 0);
  h.cleanup();
});

test("已绑定的实例：门面转 not-granted 后进入 permission-denied（清空、停 worker、代际自增），不读 CLI 库", async () => {
  const { h, mount, spawnWorker } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const snap1 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap1.status, "ready");
  // 用户在宿主侧撤销授权：下一次右键发起时门面回 not-granted
  h.facade.state.stickyError = { code: "not-granted" };
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, id).error, "denied");
  await H.flush();
  const snap2 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap2.status, "permission-denied", "已打开的页面照实显示");
  assert.strictEqual(snap2.scope.label, "", "展示标签已清空");
  assert.strictEqual(snap2.counts, null, "不读 CLI 库，不以本机数据充数");
  assert.ok(snap2.generation > bound.generation, "代际自增（旧 ID 失效）");
  assert.strictEqual(mount.debugState().instances[0].workerAlive, false, "worker 已停");
  assert.ok(spawnWorker.last().state.killed >= 1);
  // 拒绝态优先于代际校验：带旧代际与当前代际的调用一律 denied（§8 错误码），不漏任何数据
  for (const g of [bound.generation, snap2.generation]) {
    const refused = await tools.assets_list.run({ generation: g, limit: 5 }, { view: { id: bound.instanceId } });
    assert.strictEqual(refused.error.code, "denied", "generation=" + g);
  }
  mount.deactivate();
  h.cleanup();
});

test("门面 host-unavailable → failed/unavailable", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: { stickyError: { code: "host-unavailable" }, sessionsByProject: {}, summaries: {} },
  });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, id).error, "unavailable");
  mount.deactivate();
  h.cleanup();
});

/* ---------- 打开或重绑 ---------- */

test("views.open 失败 → 撤掉 pending、回 failed/unavailable", async () => {
  const { h, mount } = await setup({ openBehavior: "fail" });
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "unavailable");
  assert.strictEqual(mount.debugState().pending.length, 0, "pending 已撤掉");
  mount.deactivate();
  h.cleanup();
});

test("onDidOpen 时没有等待的请求 → 实例保持未绑定（启动器手动打开形态）：快照回 unbound 的正常应答（P3 契约，界面分册 §4.1）", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  assert.strictEqual(inst.bound, false);
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: inst.instanceId } });
  assert.strictEqual(snap.error, undefined, "未绑定不再是错误");
  assert.strictEqual(snap.status, "unbound");
  assert.deepStrictEqual(snap.scope, { kind: "", label: "", sessions: 0, membersComplete: true });
  assert.strictEqual(snap.generation, 0);
  // P4 起 capabilities.actions 按主桥探测状态给出：首次快照写 ping 票据转探测中（动作分册 §7）
  assert.deepStrictEqual(snap.capabilities,
    { actions: false, actionsReason: "bridge_probing", preview: true, manualScope: true });
  assert.deepStrictEqual(snap.entry, { contextMenu: true }, "运行目录里有主桥：右键入口可用");
  assert.strictEqual(snap.progress, null);
  assert.strictEqual(snap.counts, null);
  mount.deactivate();
  h.cleanup();
});

test("onDidOpen 时恰一个 pending → 绑定该请求；打开在途被新请求取代 → 旧回 superseded 新绑定", async () => {
  // 第一段：恰一个 pending
  {
    const { h, mount } = await setup();
    const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    assert.strictEqual(H.readAck(h.runtimeDir, id).state, "bound");
    mount.deactivate();
    h.cleanup();
  }
  // 第二段：打开在途期间同窗来了新请求，以新请求为准
  {
    const { h, mount } = await setup({ openBehavior: "deferred" });
    const oldId = rid();
    H.writeReq(h.runtimeDir, { requestId: oldId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
    h.emitRuntimeEvent("");
    const stuck = mount.debugProcessRequests();   // 打开在途：这一轮停在 await views.open，不 await 它
    await H.flush();                              // 让处理链先停在 open 的 await 上
    const newId = rid();
    H.writeReq(h.runtimeDir, { requestId: newId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
    h.emitRuntimeEvent("");
    h.resolveOpens();                     // 放行第一次 open
    await stuck;
    const stuck2 = mount.debugProcessRequests();   // 处理新请求：取代 pending，再一次停在 open
    await H.flush();
    h.resolveOpens();                     // 放行第二次 open
    await stuck2;
    await H.flush();
    assert.strictEqual(H.readAck(h.runtimeDir, oldId).state, "superseded", "被取代的旧请求回 superseded");
    h.openManually("session-assets");     // 宿主为已 resolve 的 open 补发 onDidOpen
    await H.flush();
    const ack = H.readAck(h.runtimeDir, newId);
    assert.strictEqual(ack.state, "bound");
    const inst = mount.debugState().instances[0];
    assert.strictEqual(inst.bound, true);
    assert.strictEqual(inst.requestId, newId, "绑的是最新请求");
    mount.deactivate();
    h.cleanup();
  }
});

test("onDidOpen 时多于一个 pending → 全部回 ambiguous_instance、实例保持未绑定", async () => {
  const { h, mount } = await setup({ openBehavior: "deferred" });
  const idA = rid();
  const idB = rid();
  H.writeReq(h.runtimeDir, { requestId: idA, seq: ++seqCounter, windowKey: "wA", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  const stuck = mount.debugProcessRequests();   // 打开在途，不 await
  await H.flush();                              // 让处理链先停在 open 的 await 上
  h.resolveOpens();
  await stuck;
  await mount.debugProcessRequests();
  H.writeReq(h.runtimeDir, { requestId: idB, seq: ++seqCounter, windowKey: "wB", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  const stuck2 = mount.debugProcessRequests();   // 第二个窗口的请求也进入 pending，停在 open
  await H.flush();
  h.resolveOpens();
  await stuck2;
  await H.flush();
  h.openManually("session-assets");     // 此刻 pending 恰好两个
  await H.flush();
  assert.strictEqual(H.readAck(h.runtimeDir, idA).error, "ambiguous_instance");
  assert.strictEqual(H.readAck(h.runtimeDir, idB).error, "ambiguous_instance");
  assert.strictEqual(mount.debugState().instances[0].bound, false, "实例保持未绑定");
  mount.deactivate();
  h.cleanup();
});

test("已有实例时直接重绑：代际自增、view.notify、回 bound", async () => {
  const { h, mount } = await setup();
  const first = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const notifyBefore = h.viewNotifyCalls(first.instanceId).length;
  const secondId = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const st = mount.debugState();
  assert.strictEqual(st.instances.length, 1, "没有新开实例");
  assert.strictEqual(st.instances[0].instanceId, first.instanceId, "复用同一实例");
  assert.strictEqual(st.instances[0].generation, first.generation + 1, "代际自增");
  const ack = H.readAck(h.runtimeDir, secondId);
  assert.strictEqual(ack.state, "bound");
  assert.strictEqual(ack.instanceId, first.instanceId);
  await H.wait(70);   // 通知去抖 30ms + 余量
  assert.ok(h.viewNotifyCalls(first.instanceId).length > notifyBefore, "view.notify 已发");
  mount.deactivate();
  h.cleanup();
});

test("存活实例多于一个 → failed/ambiguous_instance，不猜", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  h.openManually("session-assets");
  await H.flush();
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "ambiguous_instance");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

test("pending 超过自身有效期仍未等到实例 → 丢弃、不写应答", async () => {
  const { h, mount } = await setup({ openBehavior: "deferred" });
  const id = rid();
  H.writeReq(h.runtimeDir, { requestId: id, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE, ttlMs: 1 });
  h.emitRuntimeEvent("");
  const stuck = mount.debugProcessRequests();   // 打开在途：pending 里挂着这条，不 await
  await H.flush();                              // 让处理链先停在 open 的 await 上
  h.resolveOpens();
  await stuck;
  await mount.debugProcessRequests();   // 新一轮处理：过期 pending 被丢弃
  await H.wait(15);                     // 越过 ttl 的 1 毫秒有效期（Date.now 毫秒粒度，不能贴边断言）
  await H.flush();
  h.openManually("session-assets");
  await H.flush();
  assert.strictEqual(H.readAck(h.runtimeDir, id), null, "过期不写应答");
  assert.strictEqual(mount.debugState().instances[0].bound, false, "没有可绑的请求");
  mount.deactivate();
  h.cleanup();
});

/* ---------- 撤销请求 ---------- */

test("撤销请求：释放绑定、代际自增、停 worker、不写应答", async () => {
  const { h, mount, spawnWorker } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.ok(spawnWorker.last(), "worker 已启动");
  const revokeId = rid();
  H.writeReq(h.runtimeDir, { requestId: revokeId, seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: bound.requestId });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  const inst = mount.debugState().instances[0];
  assert.strictEqual(inst.bound, false, "实例回到未绑定");
  assert.strictEqual(inst.generation, bound.generation + 1, "代际自增");
  assert.ok(spawnWorker.last().state.killed >= 1, "worker 已终止");
  assert.strictEqual(H.readAck(h.runtimeDir, revokeId), null, "撤销不写应答");
  await H.wait(70);   // 通知去抖 30ms + 余量
  assert.ok(h.viewNotifyCalls(bound.instanceId).length >= 1, "view.notify 已发");
  mount.deactivate();
  h.cleanup();
});

test("撤销请求没有匹配的绑定则忽略", async () => {
  const { h, mount } = await setup();
  const revokeId = rid();
  H.writeReq(h.runtimeDir, { requestId: revokeId, seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: rid() });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.readAck(h.runtimeDir, revokeId), null);
  assert.strictEqual(mount.debugState().instances.length, 0);
  mount.deactivate();
  h.cleanup();
});

/* 撤销请求不参与同窗归并：主进程在投递前发现多窗口而补写的撤销（§4.3 第 7 步），可能与同一窗口后来的请求
   落在同一批里。按 seq 归并会把撤销挤掉——绑定不释放，撤销还收到一个不该写的应答（总纲 §5 第 3 步）。 */
test("撤销请求与更高 seq 的同窗请求同批：撤销仍先执行（释放绑定）、不写应答，后来的请求照常处理", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const revokeId = rid();
  H.writeReq(h.runtimeDir, { requestId: revokeId, seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: bound.requestId });
  const laterId = rid();
  H.writeReq(h.runtimeDir, { requestId: laterId, seq: ++seqCounter, windowKey: "w1",
    scope: { kind: "project", host: "zcode", hostId: "local", projectId: "proj-99" } });   // 权威校验必失败
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  const inst = mount.debugState().instances[0];
  assert.strictEqual(inst.bound, false, "撤销没有被后来的请求挤掉：绑定已释放");
  assert.strictEqual(inst.requestId, null, "实例不再指向被撤销的那条请求");
  assert.strictEqual(inst.generation, bound.generation + 1, "释放时代际自增（旧 ID 失效）");
  assert.strictEqual(H.readAck(h.runtimeDir, revokeId), null, "撤销不写应答");
  const laterAck = H.readAck(h.runtimeDir, laterId);
  assert.ok(laterAck && laterAck.state === "failed" && laterAck.error === "scope_mismatch", "后来的请求照常处理并应答");
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0, "两个请求文件都已删除");
  mount.deactivate();
  h.cleanup();
});

test("撤销请求与更高 seq 的同窗有效请求同批：先释放，再绑定到后来的请求", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  H.writeReq(h.runtimeDir, { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: bound.requestId });
  const laterId = rid();
  H.writeReq(h.runtimeDir, { requestId: laterId, seq: ++seqCounter, windowKey: "w1", scope: PROJ2_SCOPE });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  const inst = mount.debugState().instances[0];
  assert.strictEqual(inst.bound, true);
  assert.strictEqual(inst.requestId, laterId, "绑定到后来的请求");
  assert.strictEqual(inst.generation, bound.generation + 2, "先释放（+1）再绑定（+1）");
  assert.strictEqual(H.readAck(h.runtimeDir, laterId).state, "bound");
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0, "两个请求文件都已删除");
  mount.deactivate();
  h.cleanup();
});

test("同批的多条撤销请求各自执行、互不归并（后到的撤销不会让先到的失效）", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const firstId = rid();
  H.writeReq(h.runtimeDir, { requestId: firstId, seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: bound.requestId });
  const secondId = rid();
  H.writeReq(h.runtimeDir, { requestId: secondId, seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: rid() });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(mount.debugState().instances[0].bound, false, "先到的撤销（匹配绑定）已执行");
  assert.strictEqual(H.readAck(h.runtimeDir, firstId), null, "先到的撤销不写应答");
  assert.strictEqual(H.readAck(h.runtimeDir, secondId), null, "后到的撤销不写应答");
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0);
  mount.deactivate();
  h.cleanup();
});

test("撤销的 seq 比同窗请求高：那条请求不被它挤掉，照常处理并应答", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const earlierId = rid();
  H.writeReq(h.runtimeDir, { requestId: earlierId, seq: ++seqCounter, windowKey: "w1", scope: PROJ2_SCOPE });
  const revokeId = rid();
  H.writeReq(h.runtimeDir, { requestId: revokeId, seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: rid() });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  const ack = H.readAck(h.runtimeDir, earlierId);
  assert.ok(ack && ack.state === "bound", "seq 较小的那条请求照常绑定（撤销不占同窗归并的名额）");
  assert.strictEqual(mount.debugState().instances[0].requestId, earlierId);
  assert.strictEqual(H.readAck(h.runtimeDir, revokeId), null, "撤销不写应答");
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 0);
  mount.deactivate();
  h.cleanup();
});

/* ---------- 应答文件 ---------- */

test("应答一次性：已写出的应答不改写", async () => {
  const { h, mount } = await setup();
  const id = rid();
  const ackPath = h.ackPath(id);
  fs.writeFileSync(ackPath, JSON.stringify({ v: 1, requestId: id, state: "superseded", at: 1 }), "utf8");
  await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1", requestId: id });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "superseded", "已存在的应答保持原样");
  assert.strictEqual(ack.at, 1);
  mount.deactivate();
  h.cleanup();
});

test("应答容量：64 个未过期已满 → 停止写出；只逐出已过期的", async () => {
  const { h, mount } = await setup();
  // 预置的占位 ack 用带字母前缀的 id，避免与测试生成的纯数字 requestId 撞文件名
  const fakeId = (i) => "c" + String(i).padStart(31, "0");
  for (let i = 0; i < 64; i++) {
    fs.writeFileSync(path.join(h.runtimeDir, "assets-ack-" + fakeId(i) + ".json"),
      JSON.stringify({ v: 1, requestId: fakeId(i), state: "bound", at: Date.now() }), "utf8");
  }
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const st = mount.debugState();
  assert.strictEqual(st.instances.length, 1, "容量满不影响绑定本身");
  assert.strictEqual(st.instances[0].bound, true);
  assert.strictEqual(H.readAck(h.runtimeDir, id), null, "满了不再写出（绑定本身照常完成）");
  assert.ok(st.diagCounts.ack_capacity_full >= 1);
  // 全部置为过期（mtime 120s 前）→ 逐出后腾出容量
  for (let i = 0; i < 64; i++) {
    const p = path.join(h.runtimeDir, "assets-ack-" + fakeId(i) + ".json");
    const old = new Date(Date.now() - 120000);
    fs.utimesSync(p, old, old);
  }
  const id2 = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, id2).state, "bound", "逐出已过期后恢复写出");
  mount.deactivate();
  h.cleanup();
});

/* ---------- 重启不重放 ---------- */

test("激活时删除上一代四族文件，磁盘残留请求不重放", async () => {
  const h = H.createCtx({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() });
  const staleId = rid();
  H.writeReq(h.runtimeDir, { requestId: staleId, seq: 1, windowKey: "w1", scope: PROJ_SCOPE });
  fs.writeFileSync(path.join(h.runtimeDir, "assets-ack-" + rid() + ".json"), "{}", "utf8");
  fs.writeFileSync(path.join(h.runtimeDir, "assets-ticket-" + "a".repeat(32) + ".json"), "{}", "utf8");
  fs.writeFileSync(path.join(h.runtimeDir, "assets-result-" + "b".repeat(32) + ".json"), "{}", "utf8");
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  const left = fs.readdirSync(h.runtimeDir).filter((n) => n.startsWith("assets-"));
  assert.deepStrictEqual(left, [], "四族文件全部清掉");
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  assert.strictEqual(H.readAck(h.runtimeDir, staleId), null, "上一代请求不重放");
  assert.strictEqual(h.openedViews.length, 0);
  mount.deactivate();
  h.cleanup();
});

/* ---------- 生命周期：关闭标签 / 授权撤销 / 停用 / 开关运行时切换 ---------- */

test("关闭标签 → 释放绑定、停 worker", async () => {
  const { h, mount, spawnWorker } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.ok(spawnWorker.last());
  await h.closeView(bound.instanceId);
  await H.flush();
  assert.strictEqual(mount.debugState().instances.length, 0, "实例已释放");
  assert.ok(spawnWorker.last().state.killed >= 1, "worker 已停");
  mount.deactivate();
  h.cleanup();
});

test("授权撤销（isSessionsGranted=false）→ permission-denied、清空、停 worker", async () => {
  let granted = true;
  const { h, mount, spawnWorker } = await setup({}, { isSessionsGranted: () => granted });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const snap1 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap1.status, "ready");
  granted = false;
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.strictEqual(H.readAck(h.runtimeDir, id).error, "denied");
  await H.flush();
  const snap2 = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.strictEqual(snap2.status, "permission-denied", "permission-denied 照实返回");
  assert.strictEqual(snap2.scope.label, "", "展示标签已清空");
  assert.strictEqual(snap2.counts, null, "不读 CLI 库，不以本机数据充数");
  assert.strictEqual(mount.debugState().instances[0].workerAlive, false, "worker 已停");
  assert.ok(spawnWorker.last().state.killed >= 1);
  mount.deactivate();
  h.cleanup();
});

test("停用：pending 写 failed/unavailable、worker 终止、插槽恢复、注册释放、之后不再处理", async () => {
  const { h, mount, spawnWorker } = await setup({ openBehavior: "deferred" });
  const id = rid();
  H.writeReq(h.runtimeDir, { requestId: id, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  const stuck = mount.debugProcessRequests();   // 打开在途（pending 在挂），不 await
  await H.flush();                              // 让处理链先停在 open 的 await 上
  mount.deactivate();
  assert.strictEqual(H.readAck(h.runtimeDir, id).error, "unavailable", "pending 回 failed/unavailable");
  assert.strictEqual(mount.status().state, "inactive");
  const launcher = h.slotUpdates.filter((u) => u.itemId === "session-assets");
  assert.strictEqual(launcher[launcher.length - 1].patch.visible, null, "恢复清单默认值");
  assert.strictEqual(h.registrationDisposables.filter((d) => d.disposed).length, h.registrationDisposables.length, "注册句柄全部释放");
  assert.strictEqual(mount.debugState().instances.length, 0);
  h.resolveOpens();   // 放行在途 open，让停用前的处理链收尾
  await stuck;
  // 停用后再来的请求不处理（主进程那边自然回 timeout）
  const lateId = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w2" });
  assert.strictEqual(H.readAck(h.runtimeDir, lateId), null);
  assert.strictEqual(spawnWorker.calls.length, 0, "worker 从未启动");
  h.cleanup();
});

test("运行时切换开关：config.json 事件触发重读，开启后注册视图；每次状态变化都通知入口重写 ext-status.json", async () => {
  let statusCalls = 0;
  const { h, mount } = await setup({ config: { session_assets_enabled: false } }, { onStatusChange: () => { statusCalls += 1; } });
  assert.strictEqual(mount.status().state, "disabled");
  assert.strictEqual(statusCalls, 1, "激活结束通知一次（入口随后写 ext-status.json）");
  h.writeConfig({ session_assets_enabled: true });
  h.emitRuntimeEvent("config.json");
  await H.wait(70);   // 30ms 去抖 + 余量
  await H.flush();
  assert.strictEqual(mount.status().state, "active");
  assert.ok(h.registeredViews["session-assets"], "开启后注册视图");
  assert.strictEqual(statusCalls, 2, "开启 → 通知（运行期打开开关后主桥才读得到 sessionAssets:true）");
  h.writeConfig({ session_assets_enabled: false });
  h.emitRuntimeEvent("config.json");
  await H.wait(70);
  await H.flush();
  assert.strictEqual(mount.status().state, "disabled");
  assert.strictEqual(statusCalls, 3, "关闭 → 通知");
  // 开关没变的 config.json 事件（别的键改了）不算状态变化
  h.writeConfig({ session_assets_enabled: false, other: 1 });
  h.emitRuntimeEvent("config.json");
  await H.wait(70);
  await H.flush();
  assert.strictEqual(statusCalls, 3, "开关没变不通知");
  mount.deactivate();
  h.cleanup();
});

/* ---------- 对接回归（主桥 → 扩展进程的线上形状） ---------- */

test("主桥写出的线上形状：seq 是 12 位零填充串，照常处理；同窗归并按数值比较，整数与串混用也对", async () => {
  const { h, mount } = await setup();
  const older = rid();
  H.writeReq(h.runtimeDir, { requestId: older, seq: "000000000009", windowKey: "w1", scope: PROJ_SCOPE });
  const newer = rid();
  H.writeReq(h.runtimeDir, { requestId: newer, seq: "000000000010", windowKey: "w1", scope: PROJ2_SCOPE });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.readAck(h.runtimeDir, older).state, "superseded", "9 被 10 取代（按数值比较，不是按字符串）");
  const ack = H.readAck(h.runtimeDir, newer);
  assert.strictEqual(ack.state, "bound", "串形态的 seq 照常绑定");
  const st = mount.debugState();
  assert.strictEqual(st.instances.length, 1);
  assert.strictEqual(st.instances[0].requestId, newer);
  // 整数形态（夹具 / 其它写入方）同样有效；同窗两条按数值比较，大的进入处理
  const intId = rid();
  H.writeReq(h.runtimeDir, { requestId: intId, seq: 12, windowKey: "w1", scope: PROJ_SCOPE });
  const strId = rid();
  H.writeReq(h.runtimeDir, { requestId: strId, seq: "000000000013", windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await H.flush();
  assert.strictEqual(H.readAck(h.runtimeDir, intId).state, "superseded", "整数 12 被串形态的 13 取代");
  assert.strictEqual(H.readAck(h.runtimeDir, strId).state, "bound", "串形态 13 绑定");
  assert.strictEqual(mount.debugState().instances[0].requestId, strId);
  const M = H.loadMount();
  const wire = (seq) => ({ v: 1, requestId: "a".repeat(32), seq, createdAt: Date.now(), ttlMs: 15000, windowKey: "w", scope: PROJ_SCOPE });
  assert.strictEqual(M.validateRequestEnvelope(wire(7), 7, "a".repeat(32)), null, "整数形态");
  assert.strictEqual(M.validateRequestEnvelope(wire("000000000007"), 7, "a".repeat(32)), null, "主桥的 12 位零填充串");
  assert.strictEqual(M.validateRequestEnvelope(wire("7"), 7, "a".repeat(32)), "malformed", "不是 12 位零填充");
  assert.strictEqual(M.validateRequestEnvelope(wire("000000000008"), 7, "a".repeat(32)), "malformed", "数值不等于文件名那一段");
  assert.strictEqual(M.validateRequestEnvelope(wire(8), 7, "a".repeat(32)), "malformed", "整数数值不等于文件名那一段");
  assert.strictEqual(M.validateRequestEnvelope(wire("0000000000" + 7), 7, "a".repeat(32)), "malformed", "只有 11 位：不是 12 位零填充");
  assert.strictEqual(M.validateRequestEnvelope(Object.assign(wire(7), { requestId: "b".repeat(32) }), 7, "a".repeat(32)), "malformed", "requestId 必须逐字等于文件名那一段");
  mount.deactivate();
  h.cleanup();
});

test("validateScopeShape 连续校验不同的坏字符串每一次都拒（拒收字符正则不保留状态）", () => {
  const M = H.loadMount();
  const base = { kind: "project", host: "zcode", hostId: "local" };
  const bad = ["a\u0000b", "c\u001fd", "e\u007ff", "g\ud83dh", "i\u0000j", "k\ud83dl"];
  for (let round = 0; round < 3; round++) {
    for (const pid of bad) {
      assert.strictEqual(M.validateScopeShape(Object.assign({}, base, { projectId: pid })), false, JSON.stringify(pid) + " 第 " + round + " 轮");
    }
  }
  const sess = { kind: "session", host: "zcode", hostId: "local", sessionId: "sess_ok" };
  for (const wk of ["/w\u0000x", "/w\ud83dx", "/w\u001fx", "/w\ud83dx"]) {
    assert.strictEqual(M.validateScopeShape(Object.assign({}, sess, { workspaceKey: wk })), false, JSON.stringify(wk));
  }
  // 对照：合法的照常通过（零宽字符不在拒收集合里，与主桥、渲染端同一口径）
  assert.strictEqual(M.validateScopeShape(Object.assign({}, base, { projectId: "proj-1" })), true);
  assert.strictEqual(M.validateScopeShape(Object.assign({}, base, { projectId: "/tmp/中文 目录" })), true);
  assert.strictEqual(M.validateScopeShape(Object.assign({}, sess, { workspaceKey: "/tmp/中文\u200b" })), true);
});

/* ---------- 工具层 ---------- */

test("工具层：代际不等 → stale_generation；多余字段拒绝；P4 动作工具入参畸形回 unavailable、未知 actionRef 回 expired", async () => {
  const { h, mount } = await setup({ worker: { assetCount: 5 } });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const stale = await tools.assets_list.run({ generation: bound.generation + 5 }, viewArg);
  assert.strictEqual(stale.error.code, "stale_generation");
  const extra = await tools.assets_list.run({ generation: bound.generation, foo: 1 }, viewArg);
  assert.strictEqual(extra.error.code, "unavailable", "多余字段拒绝");
  // P3 起 targets / select_scope / thumbnail / preview / request_grant 已实现（各自的正反例在
  // tests/extension-assets-p3.test.cjs）；P4 起动作四件套与 action_status 也已实现（P4 用例在
  // tests/extension-assets-p4.test.cjs）——这里只钉住畸形入参与未知句柄的静态行为：
  for (const name of ["assets_open", "assets_reveal", "assets_export", "assets_copy_path"]) {
    const r = await tools[name].run({}, viewArg);
    assert.deepStrictEqual(r.error, { code: "unavailable" }, name + " 缺必填入参回 unavailable");
  }
  const openSession = await tools.assets_open_session.run({}, viewArg);
  assert.deepStrictEqual(openSession.error, { code: "unavailable", reason: "unsupported" }, "open_session 仍待后续阶段");
  const action = await tools.assets_action_status.run({ actionRef: "x" }, viewArg);
  assert.deepStrictEqual(action.error, { code: "expired" }, "未知动作句柄回 expired");
  mount.deactivate();
  h.cleanup();
});

test("工具层：snapshot / list / sessions / detail / references 透传并带 generation", async () => {
  const { h, mount } = await setup({ worker: { assetCount: 5, items: [{ assetId: "a1" }] } });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const snap = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap.status, "ready");
  assert.deepStrictEqual(snap.scope, { kind: "project", label: "Alpha", sessions: 1, membersComplete: true },
    "scope 带两个加性字段（成员数与清单取全标志）");
  assert.strictEqual(snap.generation, bound.generation);
  // P4 起 actions 按主桥探测状态给出：首次快照写 ping 票据转探测中（动作分册 §7）
  assert.deepStrictEqual(snap.capabilities,
    { actions: false, actionsReason: "bridge_probing", preview: true, manualScope: true });
  assert.strictEqual(snap.counts.assets, 5);
  const list = await tools.assets_list.run({ generation: bound.generation, limit: 10 }, viewArg);
  assert.strictEqual(list.items.length, 1);
  assert.strictEqual(list.generation, bound.generation);
  assert.strictEqual(list.complete, true);
  const sessions = await tools.assets_sessions.run({ generation: bound.generation }, viewArg);
  assert.ok(Array.isArray(sessions.items));
  assert.strictEqual(sessions.generation, bound.generation);
  const detail = await tools.assets_detail.run({ generation: bound.generation, assetId: "a1" }, viewArg);
  assert.strictEqual(detail.asset.assetId, "a1");
  const refs = await tools.assets_references.run({ generation: bound.generation, assetId: "a1" }, viewArg);
  assert.ok(Array.isArray(refs.items));
  assert.strictEqual(refs.generation, bound.generation);
  mount.deactivate();
  h.cleanup();
});

test("worker 意外退出：下次调用重启并按换绑处理（旧代际 stale_generation）", async () => {
  const { h, mount, spawnWorker } = await setup({ worker: { assetCount: 2 } });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap1.generation, bound.generation);
  spawnWorker.last().emitExit();   // 意外退出
  await H.flush();
  const stale = await tools.assets_list.run({ generation: bound.generation }, viewArg);
  assert.strictEqual(stale.error.code, "stale_generation", "进程密钥随 worker 变化，旧 ID 失效");
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap2.generation, bound.generation + 1, "重启按换绑处理：代际自增");
  assert.strictEqual(spawnWorker.calls.length, 2, "worker 重启了一次");
  mount.deactivate();
  h.cleanup();
});

test("空闲退出：5 分钟无调用终止 worker，下次调用重启并自增代际（夹具缩短空闲时长）", async () => {
  const { h, mount, spawnWorker } = await setup({ worker: { assetCount: 2 } }, { idleExitMs: 60 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(spawnWorker.calls.length, 1);
  await H.wait(160);   // 空闲 60ms + 余量
  await H.flush();
  assert.strictEqual(spawnWorker.last().state.killed >= 1, true, "空闲退出已终止");
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap2.generation, bound.generation + 1, "重启按换绑处理");
  assert.strictEqual(spawnWorker.calls.length, 2);
  mount.deactivate();
  h.cleanup();
});

test("单次调用超时：在途应答取消并回 timeout，测试进程可自行退出", async () => {
  const { h, mount } = await setup({ worker: { hangOps: ["list"] } }, { callTimeoutMs: 80 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const r = await tools.assets_list.run({ generation: bound.generation }, { view: { id: bound.instanceId } });
  assert.strictEqual(r.error.code, "timeout");
  mount.deactivate();
  h.cleanup();
});

test("通知去抖：30ms 内的多次状态变化合并为一次 view.notify", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  // 同一批里：撤销（unbind → notify 排队）+ 重绑（第二次 notify 合并）
  H.writeReq(h.runtimeDir, { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: bound.requestId });
  H.writeReq(h.runtimeDir, { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.wait(70);   // 去抖窗 + 余量
  await H.flush();
  assert.strictEqual(h.viewNotifyCalls(bound.instanceId).length, 1, "合并为一次");
  mount.deactivate();
  h.cleanup();
});

/* ---------- Zero-Patch 模式 ---------- */

test("零补丁模式：原生激活、启动器可用、页面未绑定态打开、不读请求文件", async () => {
  const h = H.createCtx({ config: { session_assets_enabled: true }, facade: defaultFacadeRows(), zeroPatch: true });
  const spawnWorker = H.createSpawnRecorder();
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, makeDeps(h, { spawnWorker }));
  await mount.activate();
  assert.strictEqual(mount.status().state, "active");
  assert.strictEqual(mount.debugState().zeroPatch, true);
  assert.ok(h.registeredViews["session-assets"], "视图照常注册");
  // 请求文件不读不删不答
  const requestId = rid();
  H.writeReq(h.runtimeDir, { requestId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, REQ_RE).length, 1, "请求文件保持原样");
  assert.strictEqual(H.readAck(h.runtimeDir, requestId), null);
  assert.strictEqual(h.openedViews.length, 0);
  assert.strictEqual(spawnWorker.calls.length, 0);
  mount.deactivate();
  h.cleanup();
});

/* ---------- 真实子进程：assets_query.py serve + 合成夹具库 ---------- */

const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

test("真实子进程：候选链启动 assets_query.py serve，走 open_scope → list 全链", async (t) => {
  const probe = spawnSync(PY, ["-c", "import sqlite3, sys; print(\"%d.%d\" % sys.version_info[:2])"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip(`机器上找不到可用的 ${PY}（${probe.error ? probe.error.code : "exit " + probe.status}）：真实子进程用例显式跳过`);
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-assets-real-"));
  const fxRoot = path.join(root, "fx");
  const pluginDir = path.join(root, "plugin");
  const runtimeDir = path.join(root, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, "inject-main.cjs"), "// harness bridge stub\n", "utf8");
  H.writeConfigFile(runtimeDir, { session_assets_enabled: true });
  H.writeManifest(pluginDir, "declared");
  const srcDir = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
  fs.copyFileSync(path.join(srcDir, "assets_query.py"), path.join(pluginDir, "assets_query.py"));
  fs.copyFileSync(path.join(srcDir, "zusage.py"), path.join(pluginDir, "zusage.py"));
  // 合成夹具库：用仓库自己的夹具生成器（子进程跑，PYTHONDONTWRITEBYTECODE=1）
  const driver = path.join(root, "make_fixture.py");
  fs.writeFileSync(driver, [
    "import json, sys",
    "sys.path.insert(0, " + JSON.stringify(path.join(__dirname, "helpers")) + ")",
    "import session_assets_fixture as fxmod",
    "fx = fxmod.build_default(" + JSON.stringify(fxRoot) + ")",
    "sid = fx.sessions[\"alpha-main\"]",
    "fx.close()",
    "print(json.dumps({\"db\": str(fx.db_path), \"sid\": sid}))",
  ].join("\n"), "utf8");
  const built = spawnSync(PY, [driver], { encoding: "utf8", env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
  if (built.error || built.status !== 0) {
    t.skip(`夹具库生成失败（${built.error ? built.error.code : "exit " + built.status}）：真实子进程用例显式跳过`);
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    return;
  }
  const fx = JSON.parse(built.stdout.trim().split("\n").pop());
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    pluginDir,
    runtimeDir,
    facade: {
      projects: [{ project: { kind: "app", projectId: "proj-1", sourceServerId: "local" }, title: "Alpha" }],
      sessionsByProject: { "proj-1": [H.sessionRow(fx.sid, "proj-1")] },
      summaries: {},
    },
  });
  const prevDb = process.env.ZCODE_SESSION_DB_PATH;
  const prevStorage = process.env.ZCODE_STORAGE_DIR;
  process.env.ZCODE_SESSION_DB_PATH = fx.db;
  process.env.ZCODE_STORAGE_DIR = path.join(fxRoot, "home", ".zcode", "cli");
  const mount = H.loadMount().createAssetsMount(h.ctx, {
    runtimeDir,
    onRuntimeDirEvent: h.onRuntimeDirEvent,
    pythonCandidates: [[PY]],
    // 候选链只有一条、无法像生产那样让位下一个候选：慢 runner（macos-13 Intel 实证，CI run 47636354761）
    // 上 worker 冷启动超过默认 5s ping 预算会把「链走得通」误判成 interpreter_unavailable。这里只放宽
    // 启动预算，断言不弱化——ping / open_scope / snapshot / list 的真实链路检查原样保留。
    pingTimeoutMs: 30000,
  });
  try {
    await mount.activate();
    assert.strictEqual(mount.status().state, "active");
    const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const tools = h.registeredViews["session-assets"].tools;
    const viewArg = { view: { id: bound.instanceId } };
    const snap = await tools.assets_snapshot.run({}, viewArg);
    assert.strictEqual(snap.error, undefined, "真实 worker ping/open_scope 通过");
    assert.strictEqual(snap.status, "ready", "单成员小范围首片即完成");
    assert.ok(snap.counts && snap.counts.assets > 0, "合成夹具的资源被真实扫出");
    const list = await tools.assets_list.run({ generation: snap.generation }, viewArg);
    assert.ok(Array.isArray(list.items) && list.items.length > 0, "list 透传真 worker 的条目");
    assert.strictEqual(list.generation, snap.generation);
    // 内容层的两种应答都经真实 worker 走一遍：成功是 ok:true + state:"ok" + 字节；读不出内容是 ok:true + state:"<错误码>"
    // （不是 ok:false + error——那是整帧抛错才有的形态）。工具层曾只认 ok:false，把内容失败当成功回给页面，
    // 页面拿不到字节只能按解码失败兜底（2026-12-06 真机取证）。桩写成 ok:false 时这一支在离线用例里永远是绿的
    const image = list.items.find((it) => it.type === "image" && it.availability === "available" && it.hasContent);
    assert.ok(image, "合成夹具里有可用的图片");
    const thumb = await tools.assets_thumbnail.run({ assetId: image.assetId, generation: snap.generation }, viewArg);
    assert.strictEqual(thumb.state, "ok", "可用图片的缩略图字节");
    assert.ok(typeof thumb.data === "string" && thumb.data.length > 0 && typeof thumb.mime === "string", "成功应答带字节与类型");
    const asText = await tools.assets_preview.run(
      { assetId: image.assetId, generation: snap.generation, mode: "text" }, viewArg);
    assert.deepStrictEqual(asText, { generation: snap.generation, state: "unsupported_mime", reason: "not_text" },
      "内容层失败原样转出（图片按文本模式取），不冒充成功");
  } finally {
    mount.deactivate();   // 终止真实子进程
    if (prevDb === undefined) delete process.env.ZCODE_SESSION_DB_PATH; else process.env.ZCODE_SESSION_DB_PATH = prevDb;
    if (prevStorage === undefined) delete process.env.ZCODE_STORAGE_DIR; else process.env.ZCODE_STORAGE_DIR = prevStorage;
    h.cleanup();
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});


test("failed 应答的 error 与工具错误只用总纲 §8 的错误码：授权被拒是 denied，表外的码降为 unavailable", async () => {
  const M = H.loadMount();
  const { h, mount, spawnWorker } = await setup({}, { isSessionsGranted: () => false });
  const id = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const ack = H.readAck(h.runtimeDir, id);
  assert.strictEqual(ack.state, "failed");
  assert.strictEqual(ack.error, "denied", "应答写 §8 的错误码：主桥的白名单认它");
  assert.strictEqual(M.ACK_ERROR_CODES.has(ack.error), true);
  assert.strictEqual(spawnWorker.calls.length, 0);
  for (const bad of ["permission-denied", "not-granted", "", undefined, null, 42, "__proto__"]) {
    assert.strictEqual(M.ackErrorCode(bad), "unavailable", "表外降为 unavailable：" + String(bad));
  }
  assert.strictEqual(M.ackErrorCode("denied"), "denied");
  assert.strictEqual(M.facadeErrorCode({ code: "not-granted" }), "denied");
  assert.strictEqual(M.facadeErrorCode({ code: "permission-denied" }), "denied", "宿主门面的同名错误也映射到 §8");
  mount.deactivate();
  h.cleanup();
});

/* 跨层回归（真机抓到过）：模块写出的错误码主桥必须认——主桥 assetsAckNormalize 按自己的表拒绝应答，表外的码
 * 会被当成「没有应答」，浮层等到超时才看到一条不相干的提示。两张表逐项一致。 */
test("模块与主桥的错误码表逐项一致（任何一侧改表都必须同步另一侧）", () => {
  const M = H.loadMount();
  const bridgeSrc = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
  const m = /const ASSETS_ERROR_CODES = \[([\s\S]*?)\];/.exec(bridgeSrc);
  assert.ok(m, "主桥的 ASSETS_ERROR_CODES 还在");
  const bridge = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort();
  assert.deepStrictEqual([...M.ACK_ERROR_CODES].sort(), bridge);
  assert.ok(bridge.includes("denied"), "授权未授予或被拒的错误码在表内");
  assert.ok(!bridge.includes("permission-denied"), "视图状态名不是错误码");
});
