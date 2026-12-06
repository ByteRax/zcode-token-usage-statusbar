"use strict";
// 会话资源中心 · P3 工具层增量（specs/session-assets-ui.md §4，specs/session-assets-invoke.md §5.10）。
// 覆盖：A 未绑定快照应答与 entry、B 能力位、C scope 加性字段（sessions / membersComplete）、
// D 进程内句柄表与 assets_targets / assets_select_scope、E content 转发（thumbnail / preview、并发上限、
// 错误归一、有界读行）、F assets_request_grant、G 扫描推进泵、H 处理器不抛。
// 夹具与 worker 桩共用 tests/helpers/extension-assets-harness.cjs；全部离线、确定性。
const { test } = require("node:test");
const assert = require("node:assert");
const H = require("./helpers/extension-assets-harness.cjs");

const M = H.loadMount();
const PROJ_SCOPE = { kind: "project", host: "zcode", hostId: "local", projectId: "proj-1" };
const PROJ2_SCOPE = { kind: "project", host: "zcode", hostId: "local", projectId: "proj-2" };
const SESS_SCOPE = { kind: "session", host: "zcode", hostId: "local", sessionId: "sess_1", workspaceKey: "/synthetic/ws" };
const WORKSPACE_KEY = "/synthetic/ws";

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

async function setup(opts = {}, depsExtra = {}) {
  const h = H.createCtx(Object.assign({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() }, opts));
  const spawnWorker = H.createSpawnRecorder(opts.worker || {});
  h.spawnWorker = spawnWorker;
  const mount = H.loadMount().createAssetsMount(h.ctx, Object.assign({
    runtimeDir: h.runtimeDir,
    onRuntimeDirEvent: h.onRuntimeDirEvent,
    pythonCandidates: [["py-candidate-bin"]],
    spawnWorker,
    idleExitMs: 10 * 60 * 1000,
    callTimeoutMs: 5000,
  }, depsExtra));
  await mount.activate();
  return { h, mount, spawnWorker, tools: () => h.registeredViews["session-assets"].tools };
}

async function submit(h, mount, { scope, windowKey = "w1", requestId = rid(), ttlMs, createdAt, seq }) {
  const s = seq === undefined ? ++seqCounter : seq;
  H.writeReq(h.runtimeDir, { requestId, seq: s, windowKey, scope, ttlMs, createdAt });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await H.flush();
  return requestId;
}

async function bindOnce(h, mount, opts = {}) {
  const requestId = await submit(h, mount, opts);
  const st = mount.debugState();
  assert.ok(st.instances.length === 1, "恰好一个存活实例");
  assert.ok(st.instances[0].bound === true, "实例已绑定");
  const ack = H.readAck(h.runtimeDir, requestId);
  assert.ok(ack && ack.state === "bound");
  return { requestId, instanceId: st.instances[0].instanceId, generation: st.instances[0].generation };
}

/* 带上限的轮询（不用固定 sleep 后直接断言） */
async function until(pred, ms = 2000) {
  const end = Date.now() + ms;
  for (;;) {
    if (pred()) return true;
    if (Date.now() >= end) return pred();
    await H.wait(10);
  }
}

const hex32 = (s) => typeof s === "string" && /^[0-9a-f]{32}$/.test(s);

/* ---------- A 未绑定快照 / B 能力位 / C scope 加性字段 ---------- */

test("A 正例：未绑定实例的快照是 unbound 的正常应答（generation 0、entry.contextMenu 真）", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: inst.instanceId } });
  assert.ok(snap.error === undefined, "未绑定不是错误");
  assert.ok(snap.status === "unbound");
  assert.deepStrictEqual(snap.scope, { kind: "", label: "", sessions: 0, membersComplete: true });
  assert.ok(snap.generation === 0);
  assert.deepStrictEqual(snap.entry, { contextMenu: true }, "运行目录里有主桥：右键入口可用");
  assert.ok(snap.progress === null);
  assert.ok(snap.counts === null);
  mount.deactivate();
  h.cleanup();
});

test("A 反例面：零补丁模式下 entry.contextMenu 为假（页面不写右键提示）", async () => {
  const { h, mount } = await setup({ zeroPatch: true });
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: inst.instanceId } });
  assert.deepStrictEqual(snap.entry, { contextMenu: false }, "零补丁（运行目录没有主桥）：右键入口不可用");
  assert.ok(snap.status === "unbound");
  mount.deactivate();
  h.cleanup();
});

test("B：绑定的快照带 P3 能力位（preview / manualScope 真，actions 假）", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  // P4 起 actions 按主桥探测状态给出：首次快照写 ping 票据转探测中（动作分册 §7）
  assert.deepStrictEqual(snap.capabilities,
    { actions: false, actionsReason: "bridge_probing", preview: true, manualScope: true });
  mount.deactivate();
  h.cleanup();
});

test("C 正例：项目范围的 scope.sessions = 成员会话数；会话范围恒 1", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const snap = await h.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.deepStrictEqual(snap.scope, { kind: "project", label: "Alpha", sessions: 1, membersComplete: true });
  mount.deactivate();
  h.cleanup();
  {
    const h2 = H.createCtx({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() });
    const sw = H.createSpawnRecorder();
    h2.spawnWorker = sw;
    const mount2 = H.loadMount().createAssetsMount(h2.ctx, {
      runtimeDir: h2.runtimeDir, onRuntimeDirEvent: h2.onRuntimeDirEvent, pythonCandidates: [["py"]], spawnWorker: sw,
    });
    await mount2.activate();
    const bound2 = await (async () => {
      await submit2(h2, mount2, SESS_SCOPE);
      return mount2.debugState().instances[0];
    })();
    const snap2 = await h2.registeredViews["session-assets"].tools.assets_snapshot.run({}, { view: { id: bound2.instanceId } });
    assert.ok(snap2.scope.sessions === 1, "会话范围的成员会话数恒为 1");
    assert.ok(snap2.scope.membersComplete === true);
    assert.ok(snap2.scope.kind === "session");
    mount2.deactivate();
    h2.cleanup();
  }
});

async function submit2(h, mount, scope) {
  const requestId = rid();
  H.writeReq(h.runtimeDir, { requestId, seq: ++seqCounter, windowKey: "w1", scope });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await H.flush();
  return requestId;
}

test("C 反例：权威成员清单没取全（剔除了混入行 / 授权清空）→ membersComplete 假", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: {
      sessionsByProject: {
        "proj-1": [H.sessionRow("sess_1", "proj-1"), H.sessionRow("sess_2", "proj-2")],
      },
      summaries: {},
    },
  });
  const sw = H.createSpawnRecorder({ assetCount: 1 });
  h.spawnWorker = sw;
  const mount = H.loadMount().createAssetsMount(h.ctx, {
    runtimeDir: h.runtimeDir, onRuntimeDirEvent: h.onRuntimeDirEvent, pythonCandidates: [["py"]], spawnWorker: sw,
  });
  await mount.activate();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const snap = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.ok(snap.status === "partial", "有剔除即 partial");
  assert.ok(snap.scope.sessions === 1, "剔除的成员不计入 sessions");
  assert.ok(snap.scope.membersComplete === false, "清单没取全 → membersComplete 假");
  // 授权被撤：数据清空，membersComplete 保持假（没有一份取全的权威清单）
  mount.revokeGrant();
  await H.flush();
  const denied = await tools.assets_snapshot.run({}, { view: { id: bound.instanceId } });
  assert.ok(denied.status === "permission-denied");
  assert.deepStrictEqual(denied.scope, { kind: "project", label: "", sessions: 0, membersComplete: false });
  mount.deactivate();
  h.cleanup();
});

/* ---------- D 句柄表与 assets_targets / assets_select_scope ---------- */

test("D 正例：未绑定实例也能列项目；条目只含 token/kind/label/remote，不含项目 id 与路径", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const out = await tools.assets_targets.run({}, { view: { id: inst.instanceId } });
  assert.ok(out.error === undefined);
  assert.ok(Array.isArray(out.items) && out.items.length === 2);
  assert.ok(out.nextCursor === undefined, "不足一页没有 nextCursor");
  for (const item of out.items) {
    assert.ok(Object.keys(item).length === 4, "形状恰为 token/kind/label/remote");
    assert.ok(hex32(item.token), "令牌是 128 位随机数的十六进制");
    assert.ok(item.kind === "project");
    assert.ok(typeof item.label === "string" && item.label.length > 0);
    assert.ok(item.remote === false);
  }
  assert.ok(out.items[0].label === "Alpha" && out.items[1].label === "Beta", "按宿主顺序");
  const text = JSON.stringify(out);
  assert.ok(!text.includes("proj-1") && !text.includes("proj-2"), "不返回项目 id");
  assert.ok(!text.includes("/synthetic"), "不返回任何路径");
  mount.deactivate();
  h.cleanup();
});

test("D 正例：项目令牌下钻到会话列表（含归档）；workspaceKey 只进句柄表，不进应答也不进 worker 的成员清单", async () => {
  const { h, mount } = await setup({
    facade: {
      sessionsByProject: { "proj-1": [H.sessionRow("sess_1", "proj-1", { archived: true })], "proj-2": [] },
      summaries: {},
    },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const projects = await tools.assets_targets.run({}, viewArg);
  const projToken = projects.items.find((x) => x.label === "Alpha").token;
  const sessions = await tools.assets_targets.run({ project: projToken }, viewArg);
  assert.ok(sessions.error === undefined);
  assert.ok(sessions.items.length === 1);
  const item = sessions.items[0];
  assert.ok(Object.keys(item).length === 4, "形状恰为 token/kind/label/archived");
  assert.ok(item.kind === "session");
  assert.ok(item.archived === true, "归档标志透传");
  assert.ok(hex32(item.token));
  const text = JSON.stringify(sessions);
  assert.ok(!text.includes(WORKSPACE_KEY), "workspacePath 不进任何应答");
  assert.ok(!text.includes("/synthetic"));
  // 交给 worker 的成员清单同样没有路径类字段（open_scope 的 sessions 恰有五个允许的键）
  await tools.assets_snapshot.run({}, viewArg);
  const opens = h.spawnWorker.last().state.opens;
  assert.ok(opens.length === 1);
  assert.deepStrictEqual(opens[0].sessions, [{
    sessionId: "sess_1", title: "Synthetic sess_1", archived: true, status: "idle", updatedAt: 1790000000000,
  }], "成员清单只含 sessionId/title/archived/status/updatedAt");
  mount.deactivate();
  h.cleanup();
});

test("D 正例：session:<成员会话 id> 为当前项目成员铸会话令牌，select 后绑定会话范围；非成员与会话范围前提 → scope_mismatch；值类型不对 → unavailable", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const out = await tools.assets_targets.run({ session: "sess_1" }, viewArg);
  assert.ok(out.error === undefined);
  assert.ok(out.items.length === 1);
  assert.ok(out.items[0].kind === "session");
  assert.ok(!JSON.stringify(out).includes(WORKSPACE_KEY));
  // 前提反例：不是当前项目的成员
  const stranger = await tools.assets_targets.run({ session: "sess_2" }, viewArg);
  assert.deepStrictEqual(stranger.error, { code: "scope_mismatch" });
  const ghost = await tools.assets_targets.run({ session: "sess_ghost" }, viewArg);
  assert.deepStrictEqual(ghost.error, { code: "scope_mismatch" });
  // 值类型不对是畸形入参，不是前提不成立
  const mistyped = await tools.assets_targets.run({ session: 42 }, viewArg);
  assert.deepStrictEqual(mistyped.error, { code: "unavailable" });
  // select：走与右键相同的权威校验后绑定会话范围
  const sel = await tools.assets_select_scope.run({ scopeToken: out.items[0].token }, viewArg);
  assert.ok(sel.error === undefined);
  assert.ok(sel.generation === bound.generation + 1, "代际自增");
  assert.ok(sel.status === "loading");
  assert.ok(sel.scope.kind === "session" && sel.scope.sessions === 1);
  const snap = await tools.assets_snapshot.run({}, viewArg);
  assert.ok(snap.scope.kind === "session");
  assert.ok(snap.generation === bound.generation + 1);
  // 换绑到会话范围后，session: 前提不再成立
  const after = await tools.assets_targets.run({ session: "sess_1" }, viewArg);
  assert.deepStrictEqual(after.error, { code: "scope_mismatch" });
  mount.deactivate();
  h.cleanup();
});

test("D 反例：成员资格按绑定记录的权威清单判定（清单里没有的会话，即使 summary 可读也不铸令牌）", async () => {
  // 绑定时成员清单被截断（pageHook 过滤掉 sess_x，summary 仍可读且归属本项目）：
  // sess_x 不在绑定记录的成员清单里 → targets {session} 的前提不成立 → scope_mismatch，不从 summary 反推
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: {
      sessionsByProject: { "proj-1": [H.sessionRow("sess_1", "proj-1"), H.sessionRow("sess_x", "proj-1")] },
      summaries: {
        sess_1: H.sessionRow("sess_1", "proj-1"),
        sess_x: H.sessionRow("sess_x", "proj-1"),
      },
    },
  });
  h.facade.state.pageHook = (rows) => rows.filter((r) => r.session.sessionId !== "sess_x");
  const sw = H.createSpawnRecorder();
  h.spawnWorker = sw;
  const mount = H.loadMount().createAssetsMount(h.ctx, {
    runtimeDir: h.runtimeDir, onRuntimeDirEvent: h.onRuntimeDirEvent, pythonCandidates: [["py"]], spawnWorker: sw,
  });
  await mount.activate();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  assert.ok(mount.debugState().instances[0].memberCount === 1, "绑定记录里只有 sess_1");
  const tools = h.registeredViews["session-assets"].tools;
  const out = await tools.assets_targets.run({ session: "sess_x" }, { view: { id: bound.instanceId } });
  assert.deepStrictEqual(out.error, { code: "scope_mismatch" }, "不在绑定记录的成员清单 → 不铸令牌");
  mount.deactivate();
  h.cleanup();
});

test("D 正例：parent:true 为所属项目铸项目令牌；未归属项目的会话前提不成立 → scope_mismatch", async () => {
  const { h, mount } = await setup({
    facade: {
      sessionsByProject: {},
      summaries: {
        sess_1: H.sessionRow("sess_1", "proj-1"),
        sess_np: H.sessionRow("sess_np", null, { project: null }),
      },
    },
  });
  const bound = await bindOnce(h, mount, { scope: { ...SESS_SCOPE, sessionId: "sess_np", workspaceKey: "/synthetic/ws" },
    windowKey: "w1", requestId: rid() });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  // sess_np 未归属项目（summary 的 project 为空）
  const none = await tools.assets_targets.run({ parent: true }, viewArg);
  assert.deepStrictEqual(none.error, { code: "scope_mismatch" });
  // 换绑到有归属项目的 sess_1（经 targets {session} 拿令牌）
  mount.deactivate();
  h.cleanup();

  const h2 = H.createCtx({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() });
  const sw = H.createSpawnRecorder();
  h2.spawnWorker = sw;
  const mount2 = H.loadMount().createAssetsMount(h2.ctx, {
    runtimeDir: h2.runtimeDir, onRuntimeDirEvent: h2.onRuntimeDirEvent, pythonCandidates: [["py"]], spawnWorker: sw,
  });
  await mount2.activate();
  const bound2Id = await submit2(h2, mount2, SESS_SCOPE);
  assert.ok(H.readAck(h2.runtimeDir, bound2Id).state === "bound");
  const inst2 = mount2.debugState().instances[0];
  const tools2 = h2.registeredViews["session-assets"].tools;
  const view2 = { view: { id: inst2.instanceId } };
  const out = await tools2.assets_targets.run({ parent: true }, view2);
  assert.ok(out.error === undefined, "会话范围有所属项目：铸项目令牌");
  assert.ok(out.items.length === 1);
  assert.ok(out.items[0].kind === "project");
  assert.ok(out.items[0].label === "Alpha");
  assert.ok(out.items[0].remote === false);
  const sel = await tools2.assets_select_scope.run({ scopeToken: out.items[0].token }, view2);
  assert.ok(sel.error === undefined);
  assert.ok(sel.scope.kind === "project" && sel.scope.label === "Alpha");
  assert.ok(sel.generation === inst2.generation + 1);
  mount2.deactivate();
  h2.cleanup();
});

test("D 正例：select_scope 换绑并发通知、不写应答文件；令牌用后即删（重用 → expired）", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const projects = await tools.assets_targets.run({}, viewArg);
  const beta = projects.items.find((x) => x.label === "Beta").token;
  const acksBefore = H.listRuntimeFiles(h.runtimeDir, /^assets-ack-/).length;
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length >= 1, 500), "绑定通知先落，基线干净");
  const notifyBefore = h.viewNotifyCalls(bound.instanceId).length;
  const sel = await tools.assets_select_scope.run({ scopeToken: beta }, viewArg);
  assert.ok(sel.error === undefined);
  assert.ok(sel.generation === bound.generation + 1);
  assert.ok(sel.scope.kind === "project" && sel.scope.label === "Beta");
  assert.ok(H.listRuntimeFiles(h.runtimeDir, /^assets-ack-/).length === acksBefore, "select_scope 不写应答文件");
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length > notifyBefore), "view.notify 已发");
  // 令牌一次有效：重用同一个令牌 → expired
  const reuse = await tools.assets_select_scope.run({ scopeToken: beta }, viewArg);
  assert.deepStrictEqual(reuse.error, { code: "expired" });
  assert.ok(mount.debugState().instances[0].generation === bound.generation + 1, "失败的 select 不再换绑");
  // 换绑后旧 worker 终止，新 worker 登记新范围
  await tools.assets_snapshot.run({}, viewArg);
  const opens = h.spawnWorker.last().state.opens;
  assert.ok(opens.length === 1);
  assert.ok(opens[0].scope.projectId === "proj-2");
  assert.ok(opens[0].sessions[0].sessionId === "sess_2");
  mount.deactivate();
  h.cleanup();
});

test("D 反例：伪造令牌、改写令牌、游标错用为 select 令牌、畸形 scopeToken → 全部 expired / unavailable", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: inst.instanceId } };
  const projects = await tools.assets_targets.run({}, viewArg);
  const realToken = projects.items[0].token;
  /* 改写首字符：真令牌是十六进制，首字符恰为 f 时要换成 e，否则「伪造」出来的还是真令牌
     （2026-12-06：这里原写成 slice(0, 31) === "f"，恒为假，约 1/16 的概率假红） */
  const forged = (realToken.charAt(0) === "f" ? "e" : "f") + realToken.slice(1);
  for (const token of [forged, "0".repeat(32), "not-a-token", ""]) {
    const r = await tools.assets_select_scope.run({ scopeToken: token }, viewArg);
    assert.deepStrictEqual(r.error, { code: "expired" }, "伪造或改写的 id 只会得到 expired：" + JSON.stringify(token));
  }
  const badType = await tools.assets_select_scope.run({ scopeToken: 42 }, viewArg);
  assert.deepStrictEqual(badType.error, { code: "unavailable" }, "类型不对是畸形入参");
  // 真令牌仍可用，且用后即删
  const ok = await tools.assets_select_scope.run({ scopeToken: realToken }, viewArg);
  assert.ok(ok.error === undefined);
  const again = await tools.assets_select_scope.run({ scopeToken: realToken }, viewArg);
  assert.deepStrictEqual(again.error, { code: "expired" });
  // 项目令牌错拿去下钻（此时它已被 select 消费）→ expired
  const drill = await tools.assets_targets.run({ project: realToken }, viewArg);
  assert.deepStrictEqual(drill.error, { code: "expired" });
  mount.deactivate();
  h.cleanup();
});

test("D 反例：过期令牌与过期游标（超过十分钟）→ expired；游标翻页与每页 60 条", async () => {
  const manyProjects = [];
  for (let i = 0; i < 61; i++) {
    manyProjects.push({ project: { kind: "app", projectId: "proj-" + i, sourceServerId: "local" }, title: "P" + i });
  }
  const { h, mount } = await setup();
  h.facade.state.projects = manyProjects;
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: inst.instanceId } };
  const page1 = await tools.assets_targets.run({}, viewArg);
  assert.ok(page1.items.length === 60, "每页至多 60 条");
  assert.ok(hex32(page1.nextCursor));
  const page2 = await tools.assets_targets.run({ cursor: page1.nextCursor }, viewArg);
  assert.ok(page2.items.length === 1);
  assert.ok(page2.nextCursor === undefined, "没有更多页");
  // 互斥键：cursor 与 parent 同给 → unavailable
  const both = await tools.assets_targets.run({ cursor: page1.nextCursor, parent: true }, viewArg);
  assert.deepStrictEqual(both.error, { code: "unavailable" });
  // 游标错拿去 select_scope：回 expired，但不消费——随后照常拿它翻页（对抗审查 P3 第一轮：原先先删后验类，
  // 误传一次「加载更多」就静默失效，还看不出是哪一步出的问题）
  const wrongKind = await tools.assets_select_scope.run({ scopeToken: page1.nextCursor }, viewArg);
  assert.deepStrictEqual(wrongKind.error, { code: "expired" }, "游标不是令牌");
  const stillWorks = await tools.assets_targets.run({ cursor: page1.nextCursor }, viewArg);
  assert.ok(stillWorks.error === undefined && stillWorks.items.length === 1, "游标没被 select 消费，翻页照常");
  // 时间推过令牌 / 游标的十分钟有效期 → 全部 expired
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + M.HANDLE_TTL_MS + 60000;
    const expiredToken = await tools.assets_select_scope.run({ scopeToken: page2.items[0].token }, viewArg);
    assert.deepStrictEqual(expiredToken.error, { code: "expired" }, "过期令牌");
    const expiredCursor = await tools.assets_targets.run({ cursor: page1.nextCursor }, viewArg);
    assert.deepStrictEqual(expiredCursor.error, { code: "expired" }, "过期游标");
  } finally {
    Date.now = realNow;
  }
  mount.deactivate();
  h.cleanup();
});

test("D 正例：项目内会话列表翻页走宿主游标（每页 60、nextCursor 续页）", async () => {
  const rows = [];
  for (let i = 0; i < 61; i++) {
    rows.push(H.sessionRow("sess_p" + i, "proj-1", { title: "会话 " + i }));
  }
  const { h, mount } = await setup({
    facade: { sessionsByProject: { "proj-1": rows }, summaries: {} },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const projects = await tools.assets_targets.run({}, viewArg);
  const projToken = projects.items[0].token;
  const page1 = await tools.assets_targets.run({ project: projToken }, viewArg);
  assert.ok(page1.items.length === 60, "宿主每页 60 条");
  assert.ok(hex32(page1.nextCursor));
  assert.ok(page1.items.every((x) => x.kind === "session"));
  const page2 = await tools.assets_targets.run({ cursor: page1.nextCursor }, viewArg);
  assert.ok(page2.items.length === 1);
  assert.ok(page2.nextCursor === undefined);
  // 两页不重不漏
  const seen = new Set();
  for (const item of [...page1.items, ...page2.items]) seen.add(item.label);
  assert.ok(seen.size === 61);
  mount.deactivate();
  h.cleanup();
});

test("D 正例：句柄表满一千条先清过期项、仍满淘汰最旧——最旧令牌失效、最新令牌可用、表不再增长", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: inst.instanceId } };
  const first = await tools.assets_targets.run({}, viewArg);
  const firstToken = first.items[0].token;
  const callsNeeded = Math.ceil(M.HANDLE_MAX / 2);   // 每次列表铸 2 枚项目令牌
  for (let i = 0; i < callsNeeded; i++) {
    await tools.assets_targets.run({}, viewArg);
  }
  assert.ok(mount.debugState().handleCount >= M.HANDLE_MAX - 2, "表按容量截住");
  assert.ok(mount.debugState().handleCount <= M.HANDLE_MAX);
  const evicted = await tools.assets_select_scope.run({ scopeToken: firstToken }, viewArg);
  assert.deepStrictEqual(evicted.error, { code: "expired" }, "最旧的令牌被淘汰");
  const fresh = await tools.assets_targets.run({}, viewArg);
  const drill = await tools.assets_targets.run({ project: fresh.items[0].token }, viewArg);
  assert.ok(drill.error === undefined, "最新令牌照常可用");
  mount.deactivate();
  h.cleanup();
});

test("D 反例：远程项目照列并标 remote:true，select 它回 remote_unsupported；门面缺授权 → targets denied", async () => {
  const h = H.createCtx({
    config: { session_assets_enabled: true },
    facade: {
      projects: [
        { project: { kind: "app", projectId: "proj-1", sourceServerId: "local" }, title: "Alpha" },
        { project: { kind: "app", projectId: "proj-r", sourceServerId: "srv-9" }, title: "Remote" },
      ],
      sessionsByProject: { "proj-1": [] },
      summaries: {},
    },
  });
  const sw = H.createSpawnRecorder();
  h.spawnWorker = sw;
  const mount = H.loadMount().createAssetsMount(h.ctx, {
    runtimeDir: h.runtimeDir, onRuntimeDirEvent: h.onRuntimeDirEvent, pythonCandidates: [["py"]], spawnWorker: sw,
  });
  await mount.activate();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: inst.instanceId } };
  const out = await tools.assets_targets.run({}, viewArg);
  assert.ok(out.items.length === 2);
  assert.ok(out.items.find((x) => x.label === "Remote").remote === true);
  assert.ok(out.items.find((x) => x.label === "Alpha").remote === false);
  const remoteToken = out.items.find((x) => x.label === "Remote").token;
  const sel = await tools.assets_select_scope.run({ scopeToken: remoteToken }, viewArg);
  assert.deepStrictEqual(sel.error, { code: "remote_unsupported" }, "远程项目不本地回退");
  // 门面缺授权：targets 的门面读被拒 → denied
  h.facade.state.stickyError = { code: "not-granted" };
  const deniedTargets = await tools.assets_targets.run({}, viewArg);
  assert.deepStrictEqual(deniedTargets.error, { code: "denied" });
  mount.deactivate();
  h.cleanup();
});

test("D 反例：授权被拒后 select 回 denied 且令牌不复活；未绑定实例可经 select 直接绑定（启动器形态，无应答文件）；开关关闭后 targets/select 回 unavailable", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: inst.instanceId } };
  const projects = await tools.assets_targets.run({}, viewArg);
  const token = projects.items[0].token;
  h.facade.state.stickyError = { code: "not-granted" };
  const sel = await tools.assets_select_scope.run({ scopeToken: token }, viewArg);
  assert.deepStrictEqual(sel.error, { code: "denied" }, "权威校验被拒 → denied");
  h.facade.state.stickyError = null;
  const sel2 = await tools.assets_select_scope.run({ scopeToken: token }, viewArg);
  assert.deepStrictEqual(sel2.error, { code: "expired" }, "用后即删：失败的 select 也消费令牌");
  // 授权恢复后重新铸令牌即可绑定未绑定的实例
  const again = await tools.assets_targets.run({}, viewArg);
  const ok = await tools.assets_select_scope.run({ scopeToken: again.items[0].token }, viewArg);
  assert.ok(ok.error === undefined);
  assert.ok(mount.debugState().instances[0].bound === true, "手动选择绑定发起调用的实例");
  assert.ok(H.listRuntimeFiles(h.runtimeDir, /^assets-ack-/).length === 0, "全程没有应答文件");
  // 开关运行期关闭：targets / select 不再做工具工作
  h.writeConfig({ session_assets_enabled: false });
  mount.debugReloadConfig();
  await H.flush();
  const offTargets = await tools.assets_targets.run({}, viewArg);
  assert.deepStrictEqual(offTargets.error, { code: "unavailable" });
  const offSel = await tools.assets_select_scope.run({ scopeToken: "a".repeat(32) }, viewArg);
  assert.deepStrictEqual(offSel.error, { code: "unavailable" });
  mount.deactivate();
  h.cleanup();
});

/* ---------- E assets_thumbnail / assets_preview ---------- */

function contentRespond(map) {
  // 只特判 content；其余 op 返回 undefined 走桩的默认处理（open_scope / snapshot / list）。
  // 没写 ok 的条目是「内容层失败」的真实形态：worker 只在整帧抛错时才 ok:false，读不出内容是 ok:true + state:"<错误码>"
  // （assets_query.py handle() 把 content 的结果原样摊在应答上）。桩若把它写成 ok:false，就测不到工具层认不认这一支。
  return (msg) => {
    if (msg.op !== "content") return undefined;
    const r = map[msg.mode + ":" + msg.assetId];
    return r !== undefined ? (Object.hasOwn(r, "ok") ? r : Object.assign({ ok: true }, r))
      : { ok: false, error: { code: "unavailable", reason: "no_fixture" } };
  };
}

test("E 正例：thumbnail / preview 转 worker content——mode 映射与透传、page 不落地、内部字段剥离、generation 回显", async () => {
  const seen = [];
  const { h, mount } = await setup({
    worker: {
      respond: (msg) => {
        if (msg.op !== "content") return undefined;
        seen.push({ mode: msg.mode, pageLeak: Object.hasOwn(msg, "page") });
        if (msg.mode === "thumbnail") {
          return { ok: true, state: "ok", mode: "thumbnail", data: "QUJD", mime: "image/png", sizeBytes: 3, width: 4, height: 2 };
        }
        if (msg.mode === "text") {
          return { ok: true, state: "ok", mode: "text", text: "hello", truncated: true, sizeBytes: 100 };
        }
        if (msg.mode === "image") {
          return { ok: true, state: "ok", mode: "image", data: "aGVsbG8=", mime: "image/jpeg", sizeBytes: 5, width: 8, height: 6 };
        }
        return { ok: true, state: "ok", mode: "metadata", mime: "application/pdf", sizeBytes: 9 };
      },
    },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const thumb = await tools.assets_thumbnail.run({ assetId: "a1", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(thumb, {
    generation: bound.generation, state: "ok", mode: "thumbnail",
    data: "QUJD", mime: "image/png", sizeBytes: 3, width: 4, height: 2,
  }, "回包 = worker 应答去掉内部字段、加 generation");
  const text = await tools.assets_preview.run(
    { assetId: "a2", generation: bound.generation, mode: "text", page: 3 }, viewArg);
  assert.deepStrictEqual(text, {
    generation: bound.generation, state: "ok", mode: "text", text: "hello", truncated: true, sizeBytes: 100,
  });
  const image = await tools.assets_preview.run(
    { assetId: "a3", generation: bound.generation, mode: "image", page: 1 }, viewArg);
  assert.ok(image.state === "ok" && image.mode === "image" && image.data === "aGVsbG8=");
  const meta = await tools.assets_preview.run({ assetId: "a4", generation: bound.generation, mode: "metadata" }, viewArg);
  assert.deepStrictEqual(meta, {
    generation: bound.generation, state: "ok", mode: "metadata", mime: "application/pdf", sizeBytes: 9,
  });
  // 发给 worker 的请求：thumbnail → mode "thumbnail"；preview 的 mode 原样透传、page 不落地
  assert.deepStrictEqual(seen, [
    { mode: "thumbnail", pageLeak: false },
    { mode: "text", pageLeak: false },
    { mode: "image", pageLeak: false },
    { mode: "metadata", pageLeak: false },
  ]);
  // 畸形 mode / 多余键 / 缺 assetId → unavailable，不触 worker
  const before = seen.length;
  const badMode = await tools.assets_preview.run({ assetId: "a1", generation: bound.generation, mode: "html" }, viewArg);
  assert.deepStrictEqual(badMode.error, { code: "unavailable" });
  const extraKey = await tools.assets_thumbnail.run({ assetId: "a1", generation: bound.generation, x: 1 }, viewArg);
  assert.deepStrictEqual(extraKey.error, { code: "unavailable" });
  const noAsset = await tools.assets_thumbnail.run({ generation: bound.generation }, viewArg);
  assert.deepStrictEqual(noAsset.error, { code: "unavailable" });
  assert.ok(seen.length === before, "畸形入参不触 worker");
  mount.deactivate();
  h.cleanup();
});

test("E 正例：内容层失败（worker 回 ok:true + state）归一——§7 之外的错误码收口 unavailable、白名单外的 reason 剔除、白名单内原样透传", async () => {
  const { h, mount } = await setup({
    worker: {
      respond: contentRespond({
        "thumbnail:a1": { state: "local_missing", reason: "local_missing", mode: "thumbnail" },
        "thumbnail:a2": { state: "denied", reason: "deny_sensitive_file", mode: "thumbnail" },
        "thumbnail:a3": { state: "unsupported_mime", reason: "made_up_marker", mode: "thumbnail" },
        "thumbnail:a4": { state: "too_large", reason: "too_large", mode: "thumbnail" },
        "thumbnail:a6": { state: "artifact_missing", reason: "artifact_missing", mode: "thumbnail" },
        "text:a5": { state: "unavailable", reason: "reference_only", mode: "text" },
      }),
    },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const r1 = await tools.assets_thumbnail.run({ assetId: "a1", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r1, { generation: bound.generation, state: "unavailable" }, "local_missing 不在 §7 集合 → unavailable");
  const r2 = await tools.assets_thumbnail.run({ assetId: "a2", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r2, { generation: bound.generation, state: "denied", reason: "deny_sensitive_file" });
  const r3 = await tools.assets_thumbnail.run({ assetId: "a3", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r3, { generation: bound.generation, state: "unsupported_mime" }, "白名单外的 reason 剔除");
  const r4 = await tools.assets_thumbnail.run({ assetId: "a4", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r4, { generation: bound.generation, state: "too_large", reason: "too_large" });
  const r5 = await tools.assets_preview.run({ assetId: "a5", generation: bound.generation, mode: "text" }, viewArg);
  assert.deepStrictEqual(r5, { generation: bound.generation, state: "unavailable", reason: "reference_only" });
  const r6 = await tools.assets_thumbnail.run({ assetId: "a6", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r6, { generation: bound.generation, state: "artifact_missing", reason: "artifact_missing" });
  mount.deactivate();
  h.cleanup();
});

test("E 正例：整帧抛错的 worker 应答（ok:false + error）同样归一——内部码不外露", async () => {
  const { h, mount } = await setup({
    worker: {
      respond: contentRespond({
        "thumbnail:a1": { ok: false, error: { code: "stale_generation", reason: "generation_mismatch" } },
        "image:a2": { ok: false, error: { code: "denied", reason: "outside_root" } },
      }),
    },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const r1 = await tools.assets_thumbnail.run({ assetId: "a1", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r1, { generation: bound.generation, state: "unavailable" }, "stale_generation 不是内容错误码 → unavailable");
  const r2 = await tools.assets_preview.run({ assetId: "a2", generation: bound.generation, mode: "image" }, viewArg);
  assert.deepStrictEqual(r2, { generation: bound.generation, state: "denied", reason: "outside_root" });
  mount.deactivate();
  h.cleanup();
});

test("E 反例：并发上限兜底——thumbnail 第 4 个、preview 第 2 个回 busy；worker 释放后在途全部按 unavailable 收口", async () => {
  const { h, mount } = await setup({ worker: { hangOps: ["content"] } }, { callTimeoutMs: 300 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const thumbs = [];
  for (let i = 0; i < 3; i++) {
    thumbs.push(tools.assets_thumbnail.run({ assetId: "a" + i, generation: bound.generation }, viewArg));
  }
  const fourth = await tools.assets_thumbnail.run({ assetId: "a3", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(fourth.error, { code: "busy" }, "thumbnail 在途上限 3");
  const previews = [];
  previews.push(tools.assets_preview.run({ assetId: "p0", generation: bound.generation, mode: "image" }, viewArg));
  const secondPreview = await tools.assets_preview.run(
    { assetId: "p1", generation: bound.generation, mode: "image" }, viewArg);
  assert.deepStrictEqual(secondPreview.error, { code: "busy" }, "preview 在途上限 1");
  assert.ok(mount.debugState().instances[0].thumbInflight === 3);
  assert.ok(mount.debugState().instances[0].previewInflight === 1);
  // 释放 worker：在途调用立即失败收口，计数归零
  await h.closeView(bound.instanceId);
  const settled = await Promise.all([...thumbs, ...previews]);
  for (const r of settled) {
    assert.ok(r.error === undefined, "在途回包是结构化结果不是 reject");
    assert.ok(r.generation !== undefined && r.state === "unavailable");
  }
  await H.flush();
  assert.ok(mount.debugState().instances.length === 0, "实例已释放");
  mount.deactivate();
  h.cleanup();
});

test("E 反例：worker 标准输出一行超过上限——按头部 id 精确拒绝并收口 unavailable，后续行照常处理", async () => {
  // 专用的 content 超限桩：写一行超过上限且不带换行的应答（头部带 id），随后恢复正常的行协议
  function overlongWorker() {
    const { PassThrough } = require("node:stream");
    const { EventEmitter } = require("node:events");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = new EventEmitter();
    child.stdin = stdin;
    child.stdout = stdout;
    child.stderr = stderr;
    child.state = { pings: 0, requests: [], opens: [], killed: 0, exitEmitted: false };
    child.exitCode = null;
    child.unref = () => {};
    child.kill = () => {
      child.state.killed += 1;
      if (!child.state.exitEmitted) {
        child.state.exitEmitted = true;
        setImmediate(() => child.emit("exit", 0, null));
      }
    };
    let buf = "";
    stdin.on("data", (c) => {
      buf += c.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg = null;
        try { msg = JSON.parse(line); } catch { continue; }
        child.state.requests.push(msg);
        const reply = (obj) => stdout.write(JSON.stringify(obj) + "\n");
        if (msg.op === "ping") {
          child.state.pings += 1;
          reply({ id: msg.id, ok: true, v: 1, py: "3.12" });
          continue;
        }
        if (msg.op === "open_scope") {
          child.state.opens.push(msg);
          reply({ id: msg.id, ok: true, status: "ready", scope: { kind: "project" },
            progress: { state: "complete", doneSessions: 1, totalSessions: 1, discoveredAssets: 1 },
            revision: 1, counts: { assets: 1 }, refreshing: false, diagnostics: {} });
          continue;
        }
        if (msg.op === "list") {
          reply({ id: msg.id, ok: true, items: [{ assetId: "ok-after-overlong" }], nextCursor: null,
            filteredCount: 1, counts: { assets: 1 }, complete: true,
            progress: { state: "complete", doneSessions: 1, totalSessions: 1, discoveredAssets: 1 } });
          continue;
        }
        if (msg.op === "content") {
          const head = JSON.stringify({ id: msg.id, ok: true, state: "ok", mode: "thumbnail", data: "" }).slice(0, -2);
          // 一行整体超过上限（LF 结尾）：读取侧对完整行同样按上限收口
          stdout.write(head + "A".repeat(M.WORKER_LINE_MAX_BYTES + 4096) + "\n");
          continue;
        }
        reply({ id: msg.id, ok: false, error: { code: "invalid_input", reason: "unknown_op" } });
      }
    });
    return child;
  }
  const { h, mount } = await setup({ worker: { plan: [() => overlongWorker()] } });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const r = await tools.assets_thumbnail.run({ assetId: "big", generation: bound.generation }, viewArg);
  assert.ok(r.error === undefined, "处理器没有抛出、没有 reject");
  assert.ok(r.generation === bound.generation);
  assert.ok(r.state === "unavailable", "超限行按 unavailable 收口");
  assert.ok(r.reason === undefined, "line_too_large 不在 §7 白名单内，不外露");
  assert.ok(mount.debugState().diagCounts.worker_line_too_large === 1,
    "走的是超限收口路径（diag 计数），不是调用超时兜底");
  // 读取侧恢复：后续的正常应答照常处理
  const list = await tools.assets_list.run({ generation: bound.generation }, viewArg);
  assert.ok(list.error === undefined && list.items.length === 1);
  assert.ok(list.items[0].assetId === "ok-after-overlong");
  mount.deactivate();
  h.cleanup();
});

test("E 反例：worker 意外退出重启换代后，带旧代际的 content 调用不再生效（收口 unavailable）", async () => {
  const { h, mount, spawnWorker } = await setup({ worker: { assetCount: 2 } });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const ok = await tools.assets_thumbnail.run({ assetId: "a", generation: bound.generation }, viewArg);
  assert.ok(ok.error === undefined && ok.state === "unavailable",
    "桩没有 content 处理器：content 形态的结构化 unavailable（不是抛出、不是 {error}）");
  spawnWorker.last().emitExit();   // 意外退出
  await H.flush();
  const stale = await tools.assets_thumbnail.run({ assetId: "a", generation: bound.generation }, viewArg);
  assert.ok(stale.error === undefined, "content 的失败也是结构化应答");
  assert.ok(stale.generation === bound.generation + 1, "重启按换绑处理：代际已自增");
  assert.ok(stale.state === "unavailable", "旧代际的调用收口 unavailable（stale_generation 不在 §7 集合）");
  assert.ok(spawnWorker.calls.length === 2, "worker 重启了一次");
  // 入参代际就不对：入口即拒（§8 错误码，不到 worker）
  const entry = await tools.assets_thumbnail.run({ assetId: "a", generation: 999999 }, viewArg);
  assert.deepStrictEqual(entry.error, { code: "stale_generation" });
  mount.deactivate();
  h.cleanup();
});

/* ---------- F assets_request_grant ---------- */

test("F 正例：request_grant 发起一次最小门面读取；未授权被拒回 granted:false；恢复后对已绑定范围重新校验换绑", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.ok(snap1.status === "ready");
  mount.revokeGrant();   // 授权被撤：permission-denied、worker 停
  await H.flush();
  const denied = await tools.assets_snapshot.run({}, viewArg);
  assert.ok(denied.status === "permission-denied");
  const lpBefore = h.facade.calls.listProjects.length;
  const lsBefore = h.facade.calls.listSessions.length;
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length >= 1, 500), "撤销通知先落，基线干净");
  const notifyBefore = h.viewNotifyCalls(bound.instanceId).length;
  const grant = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(grant, { granted: true }, "门面读成功 = 用户授予了");
  assert.ok(h.facade.calls.listProjects.length === lpBefore + 2,
    "两次门面读：grant 的一次最小读取 + 对原范围的重新权威校验");
  assert.ok(h.facade.calls.listSessions.length === lsBefore + 1, "重校验翻了成员清单");
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.ok(snap2.status === "ready", "对原范围重新权威校验后恢复");
  assert.ok(snap2.generation > denied.generation, "按换绑处理：代际自增");
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length > notifyBefore),
    "view.notify 已发（页面重取即可恢复）");
  mount.deactivate();
  h.cleanup();
});

test("F 正例：未绑定实例 request_grant 只触发门面读取（granted:true，不发生换绑）", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  const lpBefore = h.facade.calls.listProjects.length;
  const grant = await tools.assets_request_grant.run({}, { view: { id: inst.instanceId } });
  assert.deepStrictEqual(grant, { granted: true });
  assert.ok(h.facade.calls.listProjects.length === lpBefore + 1);
  assert.ok(mount.debugState().instances[0].bound === false, "未绑定不因 grant 改变");
  mount.deactivate();
  h.cleanup();
});

test("F 反例：用户拒绝回 granted:false；宿主能力缺失 unavailable/unsupported；门面故障回结构化错误；全程不写文件", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const filesBefore = H.listRuntimeFiles(h.runtimeDir, /^assets-/).length;
  h.facade.state.stickyError = { code: "not-granted" };
  const refused = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(refused, { granted: false }, "被拒或取消：granted:false，不是错误");
  assert.ok(mount.debugState().instances[0].denied === false, "拒绝不改变绑定状态（门面才是权威）");
  h.facade.state.stickyError = { code: "host-unavailable" };
  const failed = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(failed.error, { code: "unavailable" });
  h.facade.state.stickyError = null;
  // 宿主能力缺失（激活后门面被摘）：unavailable/unsupported
  h.ctx.sessions = undefined;
  const unsupported = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(unsupported.error, { code: "unavailable", reason: "unsupported" });
  assert.ok(H.listRuntimeFiles(h.runtimeDir, /^assets-/).length === filesBefore, "request_grant 不写任何文件");
  mount.deactivate();
  h.cleanup();
});

test("F：去授权先经宿主 grants.request 弹授权框（H12），再以门面读取为准；取消回 granted:false 不是错误", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  mount.revokeGrant();
  await H.flush();
  // 用户取消：授权框弹了一次，门面读仍被拒 → granted:false（不是错误），绑定状态不变
  h.facade.state.stickyError = { code: "not-granted" };
  h.facade.state.grantDecision = "deny";
  const lpBefore = h.facade.calls.listProjects.length;
  const refused = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(refused, { granted: false }, "取消不是错误");
  assert.strictEqual(h.grantCalls.length, 1, "宿主授权框请求了一次");
  assert.ok(h.facade.calls.listProjects.length === lpBefore + 1, "授予与否以随后的门面读取为准");
  assert.ok(mount.debugState().instances[0].denied === true, "取消后仍是无权限");
  // 用户同意：授权框再弹一次，门面读成功，对原范围重新校验换绑
  const notifyBefore = h.viewNotifyCalls(bound.instanceId).length;
  h.facade.state.grantDecision = "allow";
  const grant = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(grant, { granted: true });
  assert.strictEqual(h.grantCalls.length, 2, "每次点击弹一次");
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.ok(snap2.status === "ready", "同意后对原范围重新校验，页面重取即恢复");
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length > notifyBefore), "view.notify 已发");
  mount.deactivate();
  h.cleanup();
});

test("F：授权框拿不到窗口（host-unavailable）回 unavailable 且不再读门面；弹框路径也不写文件", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  mount.revokeGrant();
  await H.flush();
  h.facade.state.stickyError = { code: "not-granted" };
  h.facade.state.grantDecision = "host-unavailable";
  const filesBefore = H.listRuntimeFiles(h.runtimeDir, /^assets-/).length;
  const lpBefore = h.facade.calls.listProjects.length;
  const failed = await tools.assets_request_grant.run({}, viewArg);
  assert.deepStrictEqual(failed.error, { code: "unavailable" });
  assert.strictEqual(h.grantCalls.length, 1);
  assert.ok(h.facade.calls.listProjects.length === lpBefore, "授权框都没弹出来就不读门面");
  assert.ok(H.listRuntimeFiles(h.runtimeDir, /^assets-/).length === filesBefore, "不写任何文件");
  mount.deactivate();
  h.cleanup();
});

test("F：较旧宿主没有 grants.request → 退回只做门面读取（不弹框，只探测）", async () => {
  const { h, mount } = await setup();
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const tools = h.registeredViews["session-assets"].tools;
  h.ctx.grants = undefined;   // 激活后摘掉：宿主没有这个入口
  const lpBefore = h.facade.calls.listProjects.length;
  const grant = await tools.assets_request_grant.run({}, { view: { id: inst.instanceId } });
  assert.deepStrictEqual(grant, { granted: true });
  assert.strictEqual(h.grantCalls.length, 0, "没有 grants.request 就不弹框");
  assert.ok(h.facade.calls.listProjects.length === lpBefore + 1, "只做一次门面读取");
  mount.deactivate();
  h.cleanup();
});

/* ---------- G 扫描推进泵 ---------- */

test("G 正例：扫描中的应答排出推进链，完成后通知并停止；完成的应答不再排链", async () => {
  const { h, mount, spawnWorker } = await setup(
    { worker: { scanPlan: { ticks: 4, total: 4, step: 1 } } },
    { pumpIntervalMs: 5, pumpNotifyMinMs: 60000 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length >= 1, 500), "绑定通知先落，基线干净");
  const notifyBefore = h.viewNotifyCalls(bound.instanceId).length;
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.ok(snap1.progress.state === "scanning", "夹具从扫描中开始");
  assert.ok(mount.debugState().instances[0].pumpActive === true, "未完成的应答排了一次推进");
  assert.ok(await until(() => mount.debugState().instances[0].pumpActive === false), "扫描完成后链停止");
  assert.ok(spawnWorker.last().state.scan.left === 0, "泵确实推进了扫描（每次调用一片）");
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length > notifyBefore),
    "扫描完成 → view.notify 唤醒页面重取");
  const pumpCalls = spawnWorker.last().state.requests.filter((r) => r.op === "snapshot").length;
  // 完成的应答不再排链：再取快照，无新推进调用、无新通知
  const notifyMid = h.viewNotifyCalls(bound.instanceId).length;
  await tools.assets_snapshot.run({}, viewArg);
  await until(() => spawnWorker.last().state.requests.filter((r) => r.op === "snapshot").length > pumpCalls, 60);
  await H.wait(30);
  assert.ok(spawnWorker.last().state.requests.filter((r) => r.op === "snapshot").length === pumpCalls + 1,
    "只有页面自己的那一次调用，泵没有再排");
  assert.ok(h.viewNotifyCalls(bound.instanceId).length === notifyMid, "完成态没有额外通知");
  assert.ok(mount.debugState().instances[0].pumpActive === false);
  mount.deactivate();
  h.cleanup();
});

test("G：同一 worker 代理至多一条推进链（两次扫描中快照只排一条）；已发现数变化的通知受节流窗口约束", async () => {
  const { h, mount, spawnWorker } = await setup(
    { worker: { scanPlan: { ticks: 6, total: 6, step: 1 } } },
    { pumpIntervalMs: 30, pumpNotifyMinMs: 30000 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length >= 1, 500), "绑定通知先落，基线干净");
  const notifyBefore = h.viewNotifyCalls(bound.instanceId).length;
  const t0 = Date.now();
  const p1 = tools.assets_snapshot.run({}, viewArg);   // 排链
  const p2 = tools.assets_snapshot.run({}, viewArg);   // 已有链：不排第二条
  await Promise.all([p1, p2]);
  assert.ok(mount.debugState().instances[0].pumpActive === true);
  assert.ok(await until(() => mount.debugState().instances[0].pumpActive === false), "扫描完成、链停止");
  const elapsed = Date.now() - t0;
  // 页面两次调用已推进 2 片、余 4 片：一条链按 30ms 节拍 ≥120ms 才完成；两条并发链约 60ms 就会跑完
  assert.ok(elapsed >= 100, "只有一条推进链（实际耗时 " + elapsed + "ms，两条链会明显更短）");
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length - notifyBefore >= 1, 1000),
    "完成通知恰好一次");
  await until(() => h.viewNotifyCalls(bound.instanceId).length - notifyBefore > 1, 150);
  assert.ok(h.viewNotifyCalls(bound.instanceId).length - notifyBefore === 1,
    "节流窗内「已发现数」变化合并，没有第二条通知");
  void spawnWorker;
  mount.deactivate();
  h.cleanup();
});

test("G 反例：解绑（撤销）清掉推进链——迟到应答不再排新的，worker 不再被泵调用", async () => {
  const { h, mount, spawnWorker } = await setup(
    { worker: { scanPlan: { ticks: 100000, total: 100000, step: 1 } } },
    { pumpIntervalMs: 5, pumpNotifyMinMs: 60000 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  await tools.assets_snapshot.run({}, viewArg);
  assert.ok(mount.debugState().instances[0].pumpActive === true);
  // 撤销绑定：链立即清掉
  H.writeReq(h.runtimeDir, { requestId: rid(), seq: ++seqCounter, windowKey: "w1", scope: null, revokeOf: bound.requestId });
  h.emitRuntimeEvent("");
  await mount.debugProcessRequests();
  await H.flush();
  assert.ok(mount.debugState().instances[0].pumpActive === false, "解绑立即清链");
  const callsAtClear = spawnWorker.last().state.requests.length;
  await until(() => spawnWorker.last().state.requests.length > callsAtClear, 80);
  await H.wait(20);
  assert.ok(spawnWorker.last().state.requests.length === callsAtClear, "清掉的链不再调用 worker");
  assert.ok(mount.debugState().instances[0].pumpActive === false);
  mount.deactivate();
  h.cleanup();
});

test("G 反例：换代（同窗换绑）清掉旧链，只有新代际的应答才排新链", async () => {
  const { h, mount, spawnWorker } = await setup(
    { worker: { scanPlan: { ticks: 100000, total: 100000, step: 1 } } },
    { pumpIntervalMs: 5, pumpNotifyMinMs: 60000 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  await tools.assets_snapshot.run({}, viewArg);
  assert.ok(mount.debugState().instances[0].pumpActive === true);
  const oldGen = bound.generation;
  await submit(h, mount, { scope: PROJ2_SCOPE, windowKey: "w1" });   // 换绑：代际自增
  const gen2 = mount.debugState().instances[0].generation;
  assert.ok(gen2 === oldGen + 1);
  assert.ok(mount.debugState().instances[0].pumpActive === false, "换代立即清链");
  const opensBefore = spawnWorker.last().state.opens.length;
  await until(() => spawnWorker.last().state.opens.length > opensBefore, 80);
  await H.wait(20);
  const opens = spawnWorker.last().state.opens;
  assert.ok(opens.length === opensBefore, "旧链的推进不再触达 worker");
  assert.ok(spawnWorker.last().state.requests.every((r) => r.op !== "snapshot" || r.generation <= oldGen),
    "没有带旧代际的泵调用漏网");
  // 新代际的扫描中应答才排新链
  await tools.assets_snapshot.run({}, viewArg);
  assert.ok(mount.debugState().instances[0].pumpActive === true, "新代际照常排泵");
  mount.deactivate();
  h.cleanup();
});

test("G 反例：授权被撤、关闭标签、停用各自立即清掉推进链", async () => {
  const { h, mount, spawnWorker } = await setup(
    { worker: { scanPlan: { ticks: 100000, total: 100000, step: 1 } } },
    { pumpIntervalMs: 5, pumpNotifyMinMs: 60000 });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  await tools.assets_snapshot.run({}, viewArg);
  assert.ok(mount.debugState().instances[0].pumpActive === true);
  // 1) 授权被撤
  mount.revokeGrant();
  await H.flush();
  assert.ok(mount.debugState().instances[0].pumpActive === false, "授权被撤立即清链");
  // 2) 重新绑定并排链，然后关闭标签
  await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  await tools.assets_snapshot.run({}, viewArg);
  assert.ok(mount.debugState().instances[0].pumpActive === true);
  const callsBeforeClose = spawnWorker.last().state.requests.length;
  await h.closeView(bound.instanceId);
  await H.flush();
  assert.ok(mount.debugState().instances.length === 0, "实例已释放");
  await until(() => spawnWorker.last().state.requests.length > callsBeforeClose, 80);
  await H.wait(20);
  assert.ok(spawnWorker.last().state.requests.length === callsBeforeClose, "释放后泵不再调用 worker");
  // 3) 再排一条链然后停用
  const inst2 = h.openManually("session-assets");
  await H.flush();
  const rec2 = mount.debugState().instances[0];
  await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w2" });
  await tools.assets_snapshot.run({}, { view: { id: rec2.instanceId } });
  assert.ok(mount.debugState().instances[0].pumpActive === true);
  mount.deactivate();
  await H.flush();
  const callsAtDeactivate = spawnWorker.last().state.requests.length;
  await until(() => spawnWorker.last().state.requests.length > callsAtDeactivate, 80);
  await H.wait(20);
  assert.ok(spawnWorker.last().state.requests.length === callsAtDeactivate, "停用后泵不再调用 worker");
  assert.ok(spawnWorker.last().state.killed >= 1, "worker 已终止");
  void inst2;
  h.cleanup();
});

test("G：推进链的定时器 unref，不阻塞进程退出", async () => {
  const realSetTimeout = global.setTimeout;
  const pumpTimers = [];
  let unrefCalls = 0;
  global.setTimeout = function (fn, ms, ...rest) {
    const t = realSetTimeout(fn, ms, ...rest);
    if (ms === 17) {   // 本测试的推进间隔独占 17ms，避免误捕其它定时器
      pumpTimers.push(t);
      const orig = t.unref.bind(t);
      t.unref = () => { unrefCalls += 1; return orig(); };
    }
    return t;
  };
  let h;
  let mount;
  try {
    const s = await setup(
      { worker: { scanPlan: { ticks: 1000, total: 1000, step: 1 } } },
      { pumpIntervalMs: 17, pumpNotifyMinMs: 60000 });
    h = s.h;
    mount = s.mount;
    const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    await s.tools().assets_snapshot.run({}, { view: { id: bound.instanceId } });
    assert.ok(pumpTimers.length >= 1, "推进链排了定时器");
    assert.ok(unrefCalls >= 1, "每个推进定时器都调用了 unref");
    assert.ok(unrefCalls === pumpTimers.length, "全部推进定时器都 unref");
  } finally {
    global.setTimeout = realSetTimeout;
    if (mount) mount.deactivate();
    if (h) h.cleanup();
  }
});

/* ---------- H 处理器不抛 ---------- */

test("H：全部工具处理器对畸形入参不抛、不 reject，一律回 §8 集合内的结构化错误", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const badInputs = ["garbage", 42, ["array"], { unexpectedKey: 1 }, { generation: "not-a-number" },
    { assetId: 7, generation: bound.generation }, { scopeToken: 1 }, { mode: 3 }, { parent: "yes" }];
  const names = ["assets_snapshot", "assets_list", "assets_sessions", "assets_targets", "assets_select_scope",
    "assets_refresh", "assets_detail", "assets_references", "assets_thumbnail", "assets_preview",
    "assets_request_grant", "assets_open", "assets_reveal", "assets_export", "assets_open_session",
    "assets_action_status"];
  for (const name of names) {
    for (const bad of badInputs) {
      let r = null;
      let threw = null;
      try {
        r = await tools[name].run(bad, viewArg);
      } catch (e) {
        threw = e;
      }
      assert.ok(threw === null, name + " 对 " + JSON.stringify(bad) + " 没有抛出" + (threw ? ("：" + threw.message) : ""));
      assert.ok(r && typeof r === "object", name + " 回结构化结果");
      if (r.error !== undefined) {
        assert.ok(typeof r.error.code === "string" && M.ACK_ERROR_CODES.has(r.error.code),
          name + " 的错误码在总纲 §8 集合内：" + JSON.stringify(r.error));
      }
      if (r.state !== undefined) {
        assert.ok(M.CONTENT_ERROR_CODES.has(r.state), "content 形态的错误 state 在数据分册 §7 集合内");
      }
    }
  }
  // call 缺 view 也一样安全（宿主按实例路由，理论上不发生，但处理器不得抛）
  const noView = await tools.assets_snapshot.run({}, undefined);
  assert.ok(noView && typeof noView === "object");
  mount.deactivate();
  h.cleanup();
});
