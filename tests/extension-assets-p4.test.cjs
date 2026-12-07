"use strict";
// 会话资源中心 · P4 文件动作的工具层（specs/session-assets-actions.md）。
// 覆盖：A 主桥能力探测（ping 票据三态 + refresh 重探）、B 四个动作工具的同步失败表（§8）、
// C 票据形状与原子写、D 目标选择（reference / staged）、E changed 确认、F 可执行后缀表、
// G 结果处理（读出即删、畸形忽略、ping 驱动）、H assets_action_status（终态 / 65 秒 / 账本）、
// I 换绑与拒绝态的作废、J 暂存（权限、命名收紧、清理时机）、K 隐私与收尾（无路径、无新定时器）。
// 夹具与 worker 桩共用 tests/helpers/extension-assets-harness.cjs；worker 是假的（locator / content
// 按 map 应答），全部离线、确定性。路径只出现在桩的应答与磁盘上的票据里，任何工具应答与日志不得出现。
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const H = require("./helpers/extension-assets-harness.cjs");

const M = H.loadMount();
const PROJ_SCOPE = { kind: "project", host: "zcode", hostId: "local", projectId: "proj-1" };

let reqCounter = 0;
const rid = () => String(++reqCounter).padStart(32, "0");
let seqCounter = 0;

/* 夹具路径：含独一无二的目录段与文件名，供「应答与日志不含路径」整份扫描用（worker 桩不读盘，路径是虚构的） */
const FIXTURE_DIR_MARK = "sa-p4-fixture-dir-7c41";
const FIXTURE_BASENAME = "p4-secret-report-final.pdf";
const REF_PATH = "/" + FIXTURE_DIR_MARK + "/" + FIXTURE_BASENAME;
const STAGED_BYTES = Buffer.from("staged attachment bytes for p4", "utf8");
const STAGED_B64 = STAGED_BYTES.toString("base64");

const TICKET_FILE_RE = /^assets-ticket-([0-9a-f]{32})\.json$/;
const hex32 = (s) => typeof s === "string" && /^[0-9a-f]{32}$/.test(s);

function defaultFacadeRows() {
  return {
    sessionsByProject: { "proj-1": [H.sessionRow("sess_1", "proj-1")] },
    summaries: { sess_1: H.sessionRow("sess_1", "proj-1") },
  };
}

/* locator / content 的桩应答：map[assetId] 直接给出应答体（content 自动补 ok:true，见 P3 的同名注释：
 * 内容层失败是 ok:true + state，整帧抛错才是 ok:false） */
function respondFactory(locatorMap, contentMap) {
  return (msg) => {
    if (msg.op === "locator") {
      const r = locatorMap[msg.assetId];
      return r !== undefined ? r : { ok: false, error: { code: "artifact_missing", reason: "artifact_missing" } };
    }
    if (msg.op === "content") {
      const r = (contentMap || {})[msg.assetId];
      if (r === undefined) return { ok: false, error: { code: "unavailable", reason: "no_fixture" } };
      return Object.hasOwn(r, "ok") ? r : Object.assign({ ok: true }, r);
    }
    return undefined;
  };
}

/* 引用类（有真实文件）与附件类（无 file，走暂存）的标准夹具 */
function stdLocatorMap() {
  return {
    ref: {
      ok: true, kind: "reference", path: REF_PATH, suggestedName: FIXTURE_BASENAME, mime: "application/pdf",
      sizeBytes: 4321, collection: "references",
      file: { path: REF_PATH, sizeBytes: 4321, changed: false },
    },
    refChanged: {
      ok: true, kind: "reference", path: REF_PATH, suggestedName: FIXTURE_BASENAME, mime: "application/pdf",
      sizeBytes: 4321, collection: "references",
      file: { path: REF_PATH, sizeBytes: 9999, changed: true },
    },
    refNoFile: {
      ok: true, kind: "reference", path: REF_PATH, suggestedName: FIXTURE_BASENAME, mime: "application/pdf",
      collection: "references",
    },
    att: {
      ok: true, kind: "artifact", suggestedName: "slides-deck.png", mime: "image/png", sizeBytes: STAGED_BYTES.length,
      collection: "default",
    },
    attWeird: {
      ok: true, kind: "inline", suggestedName: "../" + FIXTURE_BASENAME, mime: "text/plain",
      collection: "default",
    },
  };
}

function stdContentMap() {
  return {
    att: { state: "ok", mode: "file", data: STAGED_B64, mime: "image/png", sizeBytes: STAGED_BYTES.length },
    attWeird: { state: "ok", mode: "file", data: STAGED_B64, mime: "text/plain", sizeBytes: STAGED_BYTES.length },
  };
}

async function setup(opts = {}, depsExtra = {}) {
  const h = H.createCtx(Object.assign({ config: { session_assets_enabled: true }, facade: defaultFacadeRows() }, opts));
  const spawnWorker = H.createSpawnRecorder(Object.assign({ respond: respondFactory(stdLocatorMap(), stdContentMap()) }, opts.worker || {}));
  h.spawnWorker = spawnWorker;
  h.usedTickets = new Set();   // ticketOf 的占位：同动作多张票据时逐个认领，避免误配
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

async function submit(h, mount, { scope, windowKey = "w1", requestId = rid(), seq }) {
  H.writeReq(h.runtimeDir, { requestId, seq: seq === undefined ? ++seqCounter : seq, windowKey, scope });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await H.flush();
  return requestId;
}

async function bindOnce(h, mount, opts = {}) {
  const requestId = await submit(h, mount, opts);
  const st = mount.debugState();
  assert.ok(st.instances.length === 1 && st.instances[0].bound === true, "实例已绑定");
  assert.ok(H.readAck(h.runtimeDir, requestId).state === "bound");
  return { requestId, instanceId: st.instances[0].instanceId, generation: st.instances[0].generation };
}

/* 主进程身份：写一张结果文件（动作分册 §4 的形状），再走一轮事件管线 */
function writeResult(runtimeDir, ticket, state, extra = {}) {
  const body = Object.assign({ v: 1, ticket, state, at: Date.now() }, extra);
  fs.writeFileSync(path.join(runtimeDir, "assets-result-" + ticket + ".json"), JSON.stringify(body), "utf8");
}

function ticketFiles(runtimeDir) {
  return H.listRuntimeFiles(runtimeDir, TICKET_FILE_RE);
}

/* 读出当前唯一一张票据文件（返回 {name, payload}）；多张时断言失败 */
function readSingleTicket(runtimeDir) {
  const names = ticketFiles(runtimeDir);
  assert.ok(names.length === 1, "恰好一张票据文件，实际 " + names.length);
  const payload = JSON.parse(fs.readFileSync(path.join(runtimeDir, names[0]), "utf8"));
  return { name: names[0], payload };
}

/* 每次快照驱动一拍探测（动作分册 §7）：首拍写 ping 票据 → probing；以主进程身份回一张
 * succeeded 的 ping 结果 → ok。ping 票据随后按「已被主进程赎回」删掉，后续用例数票据时不再看到它。 */
async function probeOk(h, mount, viewArg) {
  const tools = h.registeredViews["session-assets"].tools;
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap1.capabilities,
    { actions: false, actionsReason: "bridge_probing", preview: true, manualScope: true }, "首拍：探测中");
  const probe = readSingleTicket(h.runtimeDir);
  assert.ok(probe.payload.action === "ping");
  writeResult(h.runtimeDir, probe.payload.ticket, "succeeded");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  fs.unlinkSync(path.join(h.runtimeDir, probe.name));   // 主进程赎回：票据读走即删
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap2.capabilities, { actions: true, preview: true, manualScope: true }, "探测成功：actions 真");
  assert.strictEqual(mount.debugState().bridge, "ok");
  return probe;
}

async function bindAndProbe(h, mount) {
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const probe = await probeOk(h, mount, viewArg);
  return { bound, viewArg, probe, tools: h.registeredViews["session-assets"].tools };
}

async function until(pred, ms = 2000) {
  const end = Date.now() + ms;
  for (;;) {
    if (pred()) return true;
    if (Date.now() >= end) return pred();
    await H.wait(10);
  }
}

const stagingRoot = (h) => path.join(h.runtimeDir, "assets-staging");

/* ---------- A 主桥能力探测（动作分册 §7） ---------- */

test("A1 零补丁：capabilities.actions 假、actionsReason zero_patch、不写任何文件；动作工具回 zero_patch", async () => {
  const { h, mount } = await setup({ zeroPatch: true });
  h.openManually("session-assets");
  await H.flush();
  const inst = mount.debugState().instances[0];
  const viewArg = { view: { id: inst.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  const snap = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap.capabilities,
    { actions: false, actionsReason: "zero_patch", preview: true, manualScope: true });
  assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-/), [], "零补丁不写任何文件");
  assert.ok(!fs.existsSync(stagingRoot(h)), "不建暂存目录");
  const r = await tools.assets_open.run({ assetId: "ref", generation: 1 }, viewArg);
  assert.deepStrictEqual(r.error, { code: "unavailable", reason: "zero_patch" });
  assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-/), [], "被拒的动作也不写票据");
  mount.deactivate();
  h.cleanup();
});

test("A2 非零补丁：首次快照写出 ping 票据（五个键）转探测中；收到结果 → actions 真、通知视图；ping 结果文件被读走即删", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length >= 1, 500), "绑定通知先落，基线干净");
  const notifyBefore = h.viewNotifyCalls(bound.instanceId).length;
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap1.capabilities,
    { actions: false, actionsReason: "bridge_probing", preview: true, manualScope: true });
  const probe = readSingleTicket(h.runtimeDir);
  // ping 票据恰好五个键（动作分册 §4）：v、ticket、action、createdAt、ttlMs
  assert.deepStrictEqual(Object.keys(probe.payload).sort(), ["action", "createdAt", "ticket", "ttlMs", "v"]);
  assert.strictEqual(probe.payload.v, 1);
  assert.ok(hex32(probe.payload.ticket));
  assert.strictEqual(probe.payload.ttlMs, M.TICKET_TTL_MS);
  assert.ok(probe.payload.createdAt <= Date.now() + 5000);
  assert.ok(probe.name === "assets-ticket-" + probe.payload.ticket + ".json", "票据号与文件名一致");
  // 主进程赎回：结果文件写在先，事件管线里读出即删，ping 的结果驱动能力状态
  writeResult(h.runtimeDir, probe.payload.ticket, "succeeded");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-result-/), [], "结果读出即删");
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap2.capabilities, { actions: true, preview: true, manualScope: true }, "actions 只在 ok 时为真");
  assert.ok(await until(() => h.viewNotifyCalls(bound.instanceId).length > notifyBefore), "能力翻真通知视图重取");
  mount.deactivate();
  h.cleanup();
});

test("A3 探测中连续三次快照都没有等到结果 → stale（bridge_unavailable），动作工具同步拒绝", async () => {
  const { h, mount } = await setup({
    worker: { respond: (msg) => (msg.op === "locator" ? { ok: false, error: { code: "artifact_missing" } } : undefined) },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap1.capabilities.actionsReason, "bridge_probing", "首拍写票据转探测中");
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap2.capabilities.actionsReason, "bridge_probing", "第二拍没等到结果");
  const snap3 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap3.capabilities.actionsReason, "bridge_probing", "第三拍没等到结果");
  const snap4 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap4.capabilities,
    { actions: false, actionsReason: "bridge_unavailable", preview: true, manualScope: true },
    "连续三拍没有等到结果 → stale");
  assert.strictEqual(mount.debugState().bridge, "stale");
  const r = await tools.assets_open.run({ assetId: "ref", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r.error, { code: "unavailable", reason: "bridge_unavailable" }, "旧主进程：动作同步拒绝");
  mount.deactivate();
  h.cleanup();
});

test("A4 assets_refresh 把 stale 退回 unknown，下一次快照再探一次（唯一重试入口；成功后 actions 真）", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  for (let i = 0; i < 4; i++) await tools.assets_snapshot.run({}, viewArg);   // 首拍 + 三拍无结果
  assert.strictEqual(mount.debugState().bridge, "stale");
  const refreshed = await tools.assets_refresh.run({ generation: bound.generation }, viewArg);
  assert.ok(refreshed.error === undefined, "refresh 正常");
  assert.strictEqual(mount.debugState().bridge, "unknown", "stale 退回 unknown");
  // stale 期间的旧票据按「已被主进程收走或丢弃」清场，只看重探新写的那张
  for (const name of ticketFiles(h.runtimeDir)) fs.unlinkSync(path.join(h.runtimeDir, name));
  const snap = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap.capabilities.actionsReason, "bridge_probing", "重探：探测中");
  const probe = readSingleTicket(h.runtimeDir);
  assert.ok(probe.payload.action === "ping", "重探写了一张新 ping 票据");
  writeResult(h.runtimeDir, probe.payload.ticket, "succeeded");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap2.capabilities, { actions: true, preview: true, manualScope: true });
  // 探测成功后 refresh 不再动能力状态
  await tools.assets_refresh.run({ generation: bound.generation }, viewArg);
  assert.strictEqual(mount.debugState().bridge, "ok");
  mount.deactivate();
  h.cleanup();
});

/* ---------- B 同步失败表（动作分册 §8「写票据之前的同步失败」） ---------- */

test("B1 开关运行期关闭 → unavailable/disabled；动作不写票据、不再调用 worker", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  h.writeConfig({ session_assets_enabled: false });
  mount.debugReloadConfig();
  await H.flush();
  const callsBefore = h.spawnWorker.last().state.requests.length;
  const tools = env.tools;
  for (const name of ["assets_open", "assets_reveal", "assets_export", "assets_copy_path"]) {
    const r = await tools[name].run({ assetId: "ref", generation: env.bound.generation }, env.viewArg);
    assert.deepStrictEqual(r.error, { code: "unavailable", reason: "disabled" }, name + " 回 disabled");
  }
  assert.strictEqual(h.spawnWorker.last().state.requests.length, callsBefore, "关闭后动作不再触达 worker");
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [], "不写票据");
  assert.ok(!fs.existsSync(stagingRoot(h)), "不建暂存目录");
  mount.deactivate();
  h.cleanup();
});

test("B2 探测中 / 旧主进程的同步拒绝；实例与代际：未绑定实例 → scope_unbound、代际不符 → stale_generation", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  await tools.assets_snapshot.run({}, viewArg);   // probing
  const probing = await tools.assets_open.run({ assetId: "ref", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(probing.error, { code: "unavailable", reason: "bridge_probing" }, "探测中");
  for (let i = 0; i < 3; i++) await tools.assets_snapshot.run({}, viewArg);
  const stale = await tools.assets_export.run({ assetId: "ref", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(stale.error, { code: "unavailable", reason: "bridge_unavailable" }, "旧主进程");
  // 从 stale 回到探测成功：refresh 是唯一的重试入口；旧票据清场后重探
  const refreshed = await tools.assets_refresh.run({ generation: bound.generation }, viewArg);
  assert.ok(refreshed.error === undefined);
  for (const name of ticketFiles(h.runtimeDir)) fs.unlinkSync(path.join(h.runtimeDir, name));
  await probeOk(h, mount, viewArg);
  const ghost = await tools.assets_open.run({ assetId: "ref", generation: bound.generation },
    { view: { id: "inst-ghost" } });
  assert.deepStrictEqual(ghost.error, { code: "scope_unbound" }, "路由到不存在的实例");
  const staleGen = await tools.assets_open.run({ assetId: "ref", generation: bound.generation + 1 }, viewArg);
  assert.deepStrictEqual(staleGen.error, { code: "stale_generation" }, "代际不符");
  const malformed = await tools.assets_open.run({ assetId: "ref", generation: bound.generation, path: "/x" }, viewArg);
  assert.deepStrictEqual(malformed.error, { code: "unavailable" }, "其余键拒绝");
  const mistyped = await tools.assets_open.run({ assetId: 7, generation: bound.generation, viewCurrent: "yes" }, viewArg);
  assert.deepStrictEqual(mistyped.error, { code: "unavailable" }, "类型不符拒绝");
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [], "以上调用全部不写票据");
  mount.deactivate();
  h.cleanup();
});

test("B3 locator 失败逐行透传：artifact_missing / local_missing / denied+拒绝标记 / unavailable+not_regular_file", async () => {
  const { h, mount } = await setup({
    worker: {
      respond: respondFactory({
        gone: { ok: false, error: { code: "artifact_missing", reason: "artifact_missing" } },
        vanished: { ok: false, error: { code: "local_missing", reason: "local_missing" } },
        secret: { ok: false, error: { code: "denied", reason: "deny_sensitive_file" } },
        weird: { ok: false, error: { code: "unavailable", reason: "not_regular_file" } },
      }, {}),
    },
  });
  const env = await (async () => {
    const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const viewArg = { view: { id: bound.instanceId } };
    const probe = await probeOk(h, mount, viewArg);
    return { bound, viewArg, probe };
  })();
  const tools = h.registeredViews["session-assets"].tools;
  const cases = [
    ["gone", { code: "artifact_missing", reason: "artifact_missing" }],
    ["vanished", { code: "local_missing", reason: "local_missing" }],
    ["secret", { code: "denied", reason: "deny_sensitive_file" }],
    ["weird", { code: "unavailable", reason: "not_regular_file" }],
  ];
  for (const [assetId, expect] of cases) {
    const r = await tools.assets_open.run({ assetId, generation: env.bound.generation }, env.viewArg);
    assert.deepStrictEqual(r.error, expect, assetId + " 的定位失败原样透传（协议层码归一后）");
  }
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [], "失败不写票据");
  assert.strictEqual(mount.debugState().instances[0].actionInflight, 0, "在途计数已归还");
  mount.deactivate();
  h.cleanup();
});

test("B4 引用类没有 file → unavailable/no_target 且不写票据；locator 调用超时按既有失败纪律收口、计数归还", async () => {
  const { h, mount } = await setup({
    worker: { respond: respondFactory({ refNoFile: stdLocatorMap().refNoFile }, {}) },
  });
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  await probeOk(h, mount, viewArg);
  const tools = h.registeredViews["session-assets"].tools;
  const noTarget = await tools.assets_open.run({ assetId: "refNoFile", generation: bound.generation }, viewArg);
  assert.deepStrictEqual(noTarget.error, { code: "unavailable", reason: "no_target" }, "定位不到任何可用目标");
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [], "不写票据");
  mount.deactivate();
  h.cleanup();

  const s2 = await setup({
    worker: { hangOps: ["locator"], respond: respondFactory(stdLocatorMap(), stdContentMap()) },
  }, { callTimeoutMs: 300 });
  const bound2 = await bindOnce(s2.h, s2.mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const view2 = { view: { id: bound2.instanceId } };
  await probeOk(s2.h, s2.mount, view2);
  const tools2 = s2.h.registeredViews["session-assets"].tools;
  const timedOut = await tools2.assets_reveal.run({ assetId: "ref", generation: bound2.generation }, view2);
  assert.deepStrictEqual(timedOut.error, { code: "timeout", reason: "call_timeout" },
    "调用超时按失败收口，不把等待当成功（reason 与既有工具同一约定）");
  assert.strictEqual(s2.mount.debugState().instances[0].actionInflight, 0, "计数已归还");
  assert.deepStrictEqual(ticketFiles(s2.h.runtimeDir), [], "不写票据");
  s2.mount.deactivate();
  s2.h.cleanup();
});

/* ---------- C 票据形状（动作分册 §4） ---------- */

test("C 四种动作的票据：键集、文件名、ttl、大小 ≤4KiB、原子写不残留临时文件；ping 五键", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const openR = await tools.assets_open.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(openR.ok === true && openR.action === "open" && openR.generation === g);
  assert.ok(hex32(openR.actionRef), "actionRef 是 128 位随机句柄");
  const revealR = await tools.assets_reveal.run({ assetId: "ref", generation: g }, env.viewArg);
  assert.ok(revealR.ok === true && revealR.action === "reveal");
  const exportR = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(exportR.ok === true && exportR.action === "export");
  const copyR = await tools.assets_copy_path.run({ assetId: "ref", generation: g }, env.viewArg);
  assert.ok(copyR.ok === true && copyR.action === "copy-path");
  // 逐张核对票据
  const byAction = {};
  for (const name of ticketFiles(h.runtimeDir)) {
    const full = path.join(h.runtimeDir, name);
    const payload = JSON.parse(fs.readFileSync(full, "utf8"));
    const m = TICKET_FILE_RE.exec(name);
    assert.ok(m, "文件名是协议的一部分：" + name);
    assert.strictEqual(payload.ticket, m[1], "票据号与文件名一致");
    assert.ok(Buffer.byteLength(fs.readFileSync(full, "utf8"), "utf8") <= 4096, "票据 ≤4KiB");
    assert.strictEqual(payload.v, 1);
    assert.strictEqual(payload.ttlMs, 60000);
    assert.ok(Number.isInteger(payload.createdAt) && payload.createdAt <= Date.now() + 5000);
    if (payload.action === "ping") {
      assert.deepStrictEqual(Object.keys(payload).sort(), ["action", "createdAt", "ticket", "ttlMs", "v"]);
      continue;
    }
    assert.deepStrictEqual(Object.keys(payload).sort(),
      ["action", "createdAt", "path", "sizeBytes", "source", "suggestedName", "ticket", "ttlMs", "v"],
      payload.action + " 的票据是全部九个键");
    byAction[payload.action] = payload;
  }
  assert.deepStrictEqual(Object.keys(byAction).sort(), ["copy-path", "export", "open", "reveal"]);
  assert.deepStrictEqual(byAction.open.source, "staged");
  assert.strictEqual(byAction.open.sizeBytes, STAGED_BYTES.length);
  assert.strictEqual(byAction.reveal.source, "reference");
  assert.strictEqual(byAction.reveal.sizeBytes, 4321);
  assert.strictEqual(byAction["copy-path"].source, "reference");
  for (const a of ["open", "reveal", "export", "copy-path"]) {
    const p = byAction[a];
    assert.ok(path.isAbsolute(p.path), "path 是绝对路径");
    assert.ok(p.suggestedName.length >= 1 && p.suggestedName.length <= M.SUGGESTED_NAME_MAX);
    assert.ok(!/[\\/]/.test(p.suggestedName) && p.suggestedName !== "." && p.suggestedName !== "..");
  }
  // 原子写：运行目录里不残留点开头的临时文件
  assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^\./), [], "原子写不残留临时文件");
  // 工具应答只有 ok/actionRef/action/generation，没有路径
  for (const r of [openR, revealR, exportR, copyR]) {
    assert.deepStrictEqual(Object.keys(r).sort(), ["action", "actionRef", "generation", "ok"]);
  }
  mount.deactivate();
  h.cleanup();
});

/* ---------- D 目标选择（file 优先；附件类走暂存；引用类没有 file 报错） ---------- */

test("D 有 file → source reference、路径就是 file.path；附件类 → staged 且暂存字节与 worker 回的一致；权限位 0o700/0o600", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const openR = await tools.assets_open.run({ assetId: "ref", generation: g }, env.viewArg);
  assert.ok(openR.ok === true);
  const refTicket = readSingleTicket(h.runtimeDir).payload;
  assert.strictEqual(refTicket.source, "reference");
  assert.strictEqual(refTicket.path, REF_PATH, "路径就是 locator 的 file.path");
  assert.strictEqual(refTicket.sizeBytes, 4321);
  // 清掉引用票据，再验附件类
  fs.unlinkSync(path.join(h.runtimeDir, "assets-ticket-" + refTicket.ticket + ".json"));
  const attR = await tools.assets_open.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(attR.ok === true);
  const attTicket = readSingleTicket(h.runtimeDir).payload;
  assert.strictEqual(attTicket.source, "staged");
  assert.strictEqual(attTicket.suggestedName, "slides-deck.png");
  const stagedFile = path.join(h.runtimeDir, "assets-staging", attTicket.ticket, "slides-deck.png");
  assert.deepStrictEqual(fs.readFileSync(stagedFile), STAGED_BYTES, "暂存字节与 worker 回的一致");
  assert.strictEqual(attTicket.path, stagedFile);
  assert.strictEqual(attTicket.sizeBytes, STAGED_BYTES.length);
  if (process.platform !== "win32") {
    const rootMode = fs.statSync(stagingRoot(h)).mode & 0o777;
    const dirMode = fs.statSync(path.join(stagingRoot(h), attTicket.ticket)).mode & 0o777;
    const fileMode = fs.statSync(stagedFile).mode & 0o777;
    assert.strictEqual(rootMode, 0o700, "暂存根目录仅本人");
    assert.strictEqual(dirMode, 0o700, "票据子目录仅本人");
    assert.strictEqual(fileMode, 0o600, "暂存文件仅本人");
  }
  // 打开的暂存保留给系统应用读取
  assert.ok(fs.existsSync(stagedFile), "打开的暂存保留");
  mount.deactivate();
  h.cleanup();
});

/* ---------- E changed 确认 ---------- */

test("E file.changed 为真且没有 viewCurrent → changed/view_current_required、不写票据；带 viewCurrent:true 正常", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const ticketsBefore = ticketFiles(h.runtimeDir).length;
  const refused = await tools.assets_open.run({ assetId: "refChanged", generation: g }, env.viewArg);
  assert.deepStrictEqual(refused.error, { code: "changed", reason: "view_current_required" });
  assert.strictEqual(ticketFiles(h.runtimeDir).length, ticketsBefore, "不写票据");
  const ok = await tools.assets_open.run(
    { assetId: "refChanged", generation: g, viewCurrent: true }, env.viewArg);
  assert.ok(ok.ok === true, "用户确认后正常");
  const okTicket = readSingleTicket(h.runtimeDir);
  assert.strictEqual(okTicket.payload.path, REF_PATH);
  // viewCurrent:false 与缺省同义（false 是合法布尔，不等于确认）
  const refused2 = await tools.assets_reveal.run(
    { assetId: "refChanged", generation: g, viewCurrent: false }, env.viewArg);
  assert.deepStrictEqual(refused2.error, { code: "changed", reason: "view_current_required" });
  // 附件类没有原文件：定位与复制路径直接拒绝，不写票据也不落暂存
  const noReveal = await tools.assets_reveal.run({ assetId: "att", generation: g }, env.viewArg);
  assert.deepStrictEqual(noReveal.error, { code: "unavailable", reason: "no_original_file" });
  const noCopy = await tools.assets_copy_path.run({ assetId: "att", generation: g }, env.viewArg);
  assert.deepStrictEqual(noCopy.error, { code: "unavailable", reason: "no_original_file" });
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [okTicket.name], "拒绝不写票据");
  mount.deactivate();
  h.cleanup();
});

/* ---------- F 可执行 / 脚本后缀（动作分册 §5.6） ---------- */

test("F open 命中本平台表 → denied/executable_file、不写票据；export 不受限；大小写与 NFKC 变体同样命中；别平台后缀不命中", async () => {
  const table = M.ASSETS_EXEC_EXTENSIONS[process.platform] || [];
  assert.ok(table.length > 0, "本平台有后缀表");
  const others = [];
  for (const plat of ["darwin", "win32", "linux"]) {
    if (plat === process.platform) continue;
    for (const ext of M.ASSETS_EXEC_EXTENSIONS[plat]) {
      if (!table.includes(ext) && !others.includes(ext)) others.push(ext);
    }
  }
  const foreignExt = others[0];
  const localExt = table[0];
  const fw = (s) => Array.from(s).map((c) =>
    (c >= "a" && c <= "z") || (c >= "0" && c <= "9") ? String.fromCharCode(c.charCodeAt(0) + 0xFEE0) : c).join("");
  const locatorMap = {
    exec: { ok: true, kind: "reference", path: "/somewhere/payload." + localExt, suggestedName: "payload." + localExt,
      mime: "application/octet-stream", sizeBytes: 3, collection: "references",
      file: { path: "/somewhere/payload." + localExt, sizeBytes: 3, changed: false } },
    upper: { ok: true, kind: "reference", path: "/somewhere/PAYLOAD." + localExt.toUpperCase(),
      suggestedName: "PAYLOAD." + localExt.toUpperCase(), mime: "application/octet-stream", sizeBytes: 3,
      collection: "references",
      file: { path: "/somewhere/PAYLOAD." + localExt.toUpperCase(), sizeBytes: 3, changed: false } },
    nfkc: { ok: true, kind: "reference", path: "/somewhere/payload." + fw(localExt), suggestedName: "payload." + fw(localExt),
      mime: "application/octet-stream", sizeBytes: 3, collection: "references",
      file: { path: "/somewhere/payload." + fw(localExt), sizeBytes: 3, changed: false } },
    foreign: { ok: true, kind: "reference", path: "/somewhere/payload." + foreignExt,
      suggestedName: "payload." + foreignExt, mime: "application/octet-stream", sizeBytes: 3,
      collection: "references",
      file: { path: "/somewhere/payload." + foreignExt, sizeBytes: 3, changed: false } },
    sneaky: { ok: true, kind: "reference", path: "/somewhere/payload",
      suggestedName: "payload." + localExt, mime: "application/octet-stream", sizeBytes: 3,
      collection: "references",
      file: { path: "/somewhere/payload", sizeBytes: 3, changed: false } },
  };
  const { h, mount } = await setup({ worker: { respond: respondFactory(locatorMap, {}) } });
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const denied = await tools.assets_open.run({ assetId: "exec", generation: g }, env.viewArg);
  assert.deepStrictEqual(denied.error, { code: "denied", reason: "executable_file" }, "写票据之前就拒");
  const upper = await tools.assets_open.run({ assetId: "upper", generation: g }, env.viewArg);
  assert.deepStrictEqual(upper.error, { code: "denied", reason: "executable_file" }, "比较前转小写");
  const nfkc = await tools.assets_open.run({ assetId: "nfkc", generation: g }, env.viewArg);
  assert.deepStrictEqual(nfkc.error, { code: "denied", reason: "executable_file" }, "比较前做 NFKC 归一（全角变体）");
  const foreign = await tools.assets_open.run({ assetId: "foreign", generation: g }, env.viewArg);
  assert.ok(foreign.ok === true, "别平台表里的后缀在本平台不命中");
  const sneaky = await tools.assets_open.run({ assetId: "sneaky", generation: g }, env.viewArg);
  assert.deepStrictEqual(sneaky.error, { code: "denied", reason: "executable_file" },
    "路径本身没有扩展名，suggestedName 命中同样拒绝（两处各查一次）");
  const exportR = await tools.assets_export.run({ assetId: "exec", generation: g }, env.viewArg);
  assert.ok(exportR.ok === true, "另存为不受后缀表限制");
  const copyR = await tools.assets_copy_path.run({ assetId: "exec", generation: g }, env.viewArg);
  assert.ok(copyR.ok === true, "复制路径不受后缀表限制");
  // 纯函数的边界：无扩展名、".name" 隐藏文件、反斜杠路径
  assert.strictEqual(M.isExecName("/x/README"), false);
  assert.strictEqual(M.isExecName("/x/.env"), false);
  const winPath = "C:\\somewhere\\payload." + localExt;
  assert.strictEqual(M.isExecName(winPath), true, "反斜杠路径取基本文件名再查表");
  assert.strictEqual(M.isExecName("/x/payload." + localExt + "."), true, "结尾带点：系统会吞掉它，判断前先去掉（与主进程同一套取法）");
  assert.strictEqual(M.isExecName("/x/payload." + localExt + "  "), true, "结尾带空格同理");
  mount.deactivate();
  h.cleanup();
});

/* ---------- G2 审查修复回归（R1：待定过期、探测翻真、名字收紧、异常原因白名单） ---------- */

test("G2a 另存为的对话框开 11 分钟（R2 P2-1 的真实时序）：面板关闭→页面先查仍是 pending（不被句柄期删）→结果到达入账、暂存删除", async () => {
  const { h, mount } = await setup({ worker: { respond: respondFactory(stdLocatorMap(), stdContentMap()) } });
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const reply = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(reply.ok === true, "另存为票据已写");
  const ticket = readSingleTicket(h.runtimeDir).payload.ticket;
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60 * 1000;   // 超过句柄期（10 分钟）：真实时序是面板先关、页面再查
    let st = await tools.assets_action_status.run({ actionRef: reply.actionRef }, env.viewArg);
    assert.equal(st.status, "pending", "状态查询不按句柄期删待定条目");
    Date.now = () => realNow() + 12 * 60 * 1000;   // 主进程拷贝完才写结果
    writeResult(h.runtimeDir, ticket, "succeeded");
    h.emitRuntimeEvent("assets-result-x");
    await mount.debugProcessRequests();
    await H.flush();
    st = await tools.assets_action_status.run({ actionRef: reply.actionRef }, env.viewArg);
    assert.equal(st.status, "succeeded", "迟到的结果照常入账");
    const staging = path.join(h.runtimeDir, "assets-staging");
    assert.deepEqual(fs.existsSync(staging) ? fs.readdirSync(staging) : [], [], "暂存随结果删除");
    Date.now = () => realNow() + 25 * 60 * 1000;   // 定稿 10 分钟后：账本过期是正常语义（清扫删、回 expired），非缺陷
    st = await tools.assets_action_status.run({ actionRef: reply.actionRef }, env.viewArg);
    assert.equal(st.error && st.error.code, "expired", "定稿 10 分钟后条目被清扫，状态工具回 expired");
  } finally {
    Date.now = realNow;
  }
  mount.deactivate();
  h.cleanup();
});

test("G2b ping 的 failed 结果同样证明桥在：probing 转 ok（R1：排队过期 / 被拒也是赎回链活着的证据）", async () => {
  const { h, mount } = await setup();
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const tools = h.registeredViews["session-assets"].tools;
  const viewArg = { view: { id: bound.instanceId } };
  const snap1 = await tools.assets_snapshot.run({}, viewArg);
  assert.strictEqual(snap1.capabilities.actionsReason, "bridge_probing", "首拍写票据转探测中");
  writeResult(h.runtimeDir, readSingleTicket(h.runtimeDir).payload.ticket, "failed", { error: "expired", reason: "ticket_ttl" });
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  const snap2 = await tools.assets_snapshot.run({}, viewArg);
  assert.deepStrictEqual(snap2.capabilities, { actions: true, preview: true, manualScope: true },
    "收到 failed 的 ping 结果也转 ok");
  assert.strictEqual(mount.debugState().bridge, "ok");
  mount.deactivate();
  h.cleanup();
});

test("G2c suggestedName 的冒号收紧成下划线：暂存名与票据名都用收紧后的（R1：Windows 盘符 / ADS 语法）", async () => {
  const { h, mount } = await setup({ worker: { respond: respondFactory(
    { colon: { ok: true, kind: "artifact", suggestedName: "C:evil.txt", mime: "text/plain", sizeBytes: 5, collection: "default" } },
    { colon: { state: "ok", data: Buffer.from("hello").toString("base64"), mime: "text/plain", sizeBytes: 5 } }) } });
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const reply = await tools.assets_open.run({ assetId: "colon", generation: env.bound.generation }, env.viewArg);
  assert.ok(reply.ok === true, "附件类走暂存打开");
  const ticket = readSingleTicket(h.runtimeDir);
  assert.ok(ticket.payload.suggestedName.indexOf(":") < 0, "票据名没有冒号");
  assert.equal(ticket.payload.suggestedName, "C_evil.txt", "冒号与控制字符同等替换成下划线（收紧不做大小写归一）");
  /* 暂存路径是绝对路径：Windows 的盘符自带一个冒号（C:\…），这里防的是文件名里的备用数据流语法——
   * 去掉盘符之后不得再有冒号；暂存件的基本文件名就是收紧后的名字（两个平台都成立） */
  const pathNoDrive = process.platform === "win32" ? ticket.payload.path.replace(/^[A-Za-z]:/, "") : ticket.payload.path;
  assert.ok(pathNoDrive.indexOf(":") < 0, "暂存路径除盘符外没有冒号");
  assert.equal(path.basename(ticket.payload.path), "C_evil.txt", "暂存件用收紧后的名字落盘");
  mount.deactivate();
  h.cleanup();
});

test("G2d 工具执行链异常的 reason 过白名单：worker 抛错带的陌生 reason 不外传（R1：与 locator 路径同一纪律）", async () => {
  const base = respondFactory(stdLocatorMap(), stdContentMap());
  const { h, mount } = await setup({ worker: { respond: (msg) => {
    if (msg.op === "locator" && msg.assetId === "any") throw Object.assign(new Error("boom"), { reason: "leak_marker" });
    return base(msg);
  } } });
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const r = await tools.assets_open.run({ assetId: "any", generation: env.bound.generation }, env.viewArg);
  assert.equal(r.ok, undefined);
  assert.equal(r.error.code, "unavailable");
  assert.equal(JSON.stringify(r).includes("leak_marker"), false, "陌生 reason 不进应答");
  mount.deactivate();
  h.cleanup();
});

/* ---------- G 结果处理（动作分册 §4：读出即删、畸形忽略、账本更新、通知） ---------- */

test("G1 结果写入后账本更新、视图收到通知、状态工具给出终态；另存为的暂存在结果到达后立即删除", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const openR = await tools.assets_open.run({ assetId: "ref", generation: g }, env.viewArg);
  const exportR = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(await until(() => h.viewNotifyCalls(env.bound.instanceId).length >= 1, 500), "基线通知先落");
  const notifyBefore = h.viewNotifyCalls(env.bound.instanceId).length;
  const pending1 = await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
  assert.deepStrictEqual(pending1,
    { ok: true, actionRef: openR.actionRef, action: "open", status: "pending", generation: g }, "待定");
  // open 成功
  writeResult(h.runtimeDir, ticketOf(h, openR), "succeeded");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  const done = await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
  assert.deepStrictEqual(done, { ok: true, actionRef: openR.actionRef, action: "open", status: "succeeded", generation: g });
  assert.ok(await until(() => h.viewNotifyCalls(env.bound.instanceId).length > notifyBefore), "结果到达通知视图");
  // export 取消：暂存立即删
  const expTicket = ticketOf(h, exportR);
  const stagedDir = path.join(stagingRoot(h), expTicket);
  assert.ok(fs.existsSync(stagedDir), "另存为的暂存先落好");
  writeResult(h.runtimeDir, expTicket, "cancelled");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  const cancelled = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
  assert.strictEqual(cancelled.status, "cancelled");
  assert.strictEqual(cancelled.error, undefined, "取消没有 error");
  assert.ok(!fs.existsSync(stagedDir), "另存为用的暂存在结果到达后立即删除（取消也删）");
  // 状态是只读的：反复查询不改变结果，句柄不被消费
  const again = await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
  assert.strictEqual(again.status, "succeeded");
  mount.deactivate();
  h.cleanup();
});

/* 从一次成功应答反查它写下的票据号（用例辅助；应答本身不含任何路径或票据号） */
function ticketOf(h, okReply) {
  const names = ticketFiles(h.runtimeDir);
  assert.ok(names.length >= 1);
  for (const name of names) {
    const payload = JSON.parse(fs.readFileSync(path.join(h.runtimeDir, name), "utf8"));
    if (payload.action === okReply.action && !h.usedTickets.has(payload.ticket)) {
      h.usedTickets.add(payload.ticket);
      return payload.ticket;
    }
  }
  throw new Error("no matching ticket");
}

test("G2 畸形结果删除并忽略：账本不受影响、在途保持 pending；未知票据的结果删掉即可；错误的 ping 结果不动能力位", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const openR = await tools.assets_open.run({ assetId: "ref", generation: g }, env.viewArg);
  const ticket = ticketOf(h, openR);
  const bad = [
    { v: 1, ticket, state: "ok" },                                        // state 不在码表
    { v: 1, ticket, state: "succeeded", extra: 1 },                       // 多余键
    { v: 1, ticket: "f".repeat(32), state: "succeeded" },                 // ticket 与文件名不一致
    { v: 2, ticket, state: "succeeded" },                                 // v 不对
    { v: 1, ticket, state: "failed" },                                    // failed 没带 error
    { v: 1, ticket, state: "succeeded", error: "denied" },                // 成功却带 error
    { v: 1, ticket, state: "failed", error: "made_up_code" },             // error 不在总纲 §8 码表
    { v: 1, ticket, state: "failed", error: "denied", reason: "made_up" },// reason 不在 §5.5 标记表
  ];
  for (const body of bad) {
    fs.writeFileSync(path.join(h.runtimeDir, "assets-result-" + ticket + ".json"), JSON.stringify(body), "utf8");
    h.emitRuntimeEvent("assets-result-x");
    await mount.debugProcessRequests();
    await H.flush();
    assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-result-/), [], "畸形结果删除");
    const st = await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
    assert.strictEqual(st.status, "pending", "畸形结果不影响账本：" + JSON.stringify(body));
  }
  // 未知票据的结果：删掉、不崩
  writeResult(h.runtimeDir, "a".repeat(32), "succeeded");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-result-/), []);
  // 正确形状的结果这才入账
  writeResult(h.runtimeDir, ticket, "failed", { error: "denied", reason: "deny_list" });
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  const st = await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
  assert.strictEqual(st.status, "failed");
  assert.deepStrictEqual(st.error, { code: "denied", reason: "deny_list" });
  mount.deactivate();
  h.cleanup();
});

/* ---------- H assets_action_status ---------- */

test("H1 未知与过期句柄 → expired；令牌 / 游标传给状态工具 → expired 且句柄不被消费", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const forged = await tools.assets_action_status.run({ actionRef: "0".repeat(32) }, env.viewArg);
  assert.deepStrictEqual(forged.error, { code: "expired" }, "未知句柄");
  const malformed = await tools.assets_action_status.run({ actionRef: "not-a-ref" }, env.viewArg);
  assert.deepStrictEqual(malformed.error, { code: "expired" }, "形状不像句柄的 id 与未知句柄同口径（伪造得不到任何东西）");
  // 游标传给状态工具：expired，且游标不被消费（翻页照常）
  h.openManually("session-assets");
  await H.flush();
  const inst2 = mount.debugState().instances[1];
  const targets = await tools.assets_targets.run({}, { view: { id: inst2.instanceId } });
  assert.ok(targets.items.length >= 1);
  const asStatus = await tools.assets_action_status.run({ actionRef: targets.items[0].token }, env.viewArg);
  assert.deepStrictEqual(asStatus.error, { code: "expired" }, "令牌不是动作句柄");
  const drill = await tools.assets_targets.run({ project: targets.items[0].token }, { view: { id: inst2.instanceId } });
  assert.ok(drill.error === undefined, "令牌没被状态工具消费，下钻照常");
  // 过期：句柄十分钟有效期，把墙钟拨过有效期。用另存为（没有 65 秒结算）验「待定 10 分钟后删除」这一条
  const exportR = await tools.assets_export.run({ assetId: "att", generation: env.bound.generation }, env.viewArg);
  const wrongInstance = await tools.assets_action_status.run(
    { actionRef: exportR.actionRef }, { view: { id: inst2.instanceId } });
  assert.deepStrictEqual(wrongInstance.error, { code: "expired" }, "不属于本实例的句柄对别实例 expired");
  const stNow = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
  assert.strictEqual(stNow.status, "pending", "别实例的查询不消费句柄");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + M.HANDLE_TTL_MS + 60000;
    const st11 = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
    assert.strictEqual(st11.status, "pending", "待定条目不受句柄期约束（R2 P2-1）：另存为等 60 分钟，查询不删条目");
  } finally {
    Date.now = realNow;
  }
  mount.deactivate();
  h.cleanup();
});

test("H2 待定超过 65 秒：另存为以外的按 failed/timeout 结算（惰性，无定时器）；定稿 10 分钟后条目删除；账本容量淘汰最旧", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const revealR = await tools.assets_reveal.run({ assetId: "ref", generation: g }, env.viewArg);
  const exportR = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + M.ACTION_SETTLE_MS + 5000;
    const settled = await tools.assets_action_status.run({ actionRef: revealR.actionRef }, env.viewArg);
    assert.strictEqual(settled.status, "failed", "65 秒没有结果：按 failed 结算");
    assert.deepStrictEqual(settled.error, { code: "timeout" }, "结算码 timeout");
    const exportSt = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
    assert.strictEqual(exportSt.status, "pending", "另存为的对话框可以开很久，等主进程的结果");
    // 定稿 10 分钟后删除；另存为的待定 60 分钟后删除（其余动作 65 秒先结算，不会走到删除分支）
    Date.now = () => realNow() + M.ACTION_SETTLE_MS + 5000 + M.ACTION_LEDGER_MS + 5000;
    const gone = await tools.assets_action_status.run({ actionRef: revealR.actionRef }, env.viewArg);
    assert.deepStrictEqual(gone.error, { code: "expired" }, "定稿 10 分钟后条目删除");
    const exportSt15 = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
    assert.strictEqual(exportSt15.status, "pending", "待定另存为 15 分钟仍在窗口内");
    Date.now = () => realNow() + 61 * 60 * 1000;
    const exportGone = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
    assert.deepStrictEqual(exportGone.error, { code: "expired" }, "另存为的待定 60 分钟后删除");
  // 账本容量：灌满句柄表后最旧的条目被淘汰、表不再增长。每批 3 个登记，随批做一次 65 秒惰性结算
  //（腾出在途名额；结算把条目变成定稿，仍留在表里占容量）
  Date.now = realNow;
  const replies = [];
  let registered = 0;
  while (registered < M.HANDLE_MAX + 1) {
    const batch = [];
    for (let i = 0; i < 3 && registered < M.HANDLE_MAX + 1; i++) {
      const r = await tools.assets_copy_path.run({ assetId: "ref", generation: g }, env.viewArg);
      batch.push(r);
      replies.push(r);
      registered += 1;
    }
    const shifted = Date.now;
    try {
      Date.now = () => realNow() + M.ACTION_SETTLE_MS + 1000;
      const settledHead = await tools.assets_action_status.run({ actionRef: batch[0].actionRef }, env.viewArg);
      assert.ok(settledHead.status === "failed", "批内待定在 65 秒拍上惰性结算");
    } finally {
      Date.now = shifted;
    }
  }
  assert.ok(replies.every((r) => r.ok === true), "全部登记成功");
  assert.ok(mount.debugState().handleCount <= M.HANDLE_MAX, "表按容量截住");
  const oldest = await tools.assets_action_status.run({ actionRef: replies[0].actionRef }, env.viewArg);
  assert.deepStrictEqual(oldest.error, { code: "expired" }, "最旧的条目被淘汰");
  const fresh = await tools.assets_copy_path.run({ assetId: "ref", generation: g }, env.viewArg);
  assert.ok(fresh.ok === true);
  const newest = await tools.assets_action_status.run({ actionRef: fresh.actionRef }, env.viewArg);
  assert.strictEqual(newest.status, "pending", "最新条目仍在");
  } finally {
    Date.now = realNow;
  }
  mount.deactivate();
  h.cleanup();
});

/* ---------- I 换绑 / 拒绝态 / 关闭的作废（动作分册 §8 末段） ---------- */

test("I1 换绑：尚未赎回的待定动作立即作废——票据与暂存被删、cancelled/scope_changed；已赎回的保留到结果到达", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const revealR = await tools.assets_reveal.run({ assetId: "ref", generation: g }, env.viewArg);
  const exportR = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  const revealTicket = ticketOf(h, revealR);
  const exportTicket = ticketOf(h, exportR);
  const exportStaging = path.join(stagingRoot(h), exportTicket);
  assert.ok(fs.existsSync(path.join(h.runtimeDir, "assets-ticket-" + revealTicket + ".json")));
  assert.ok(fs.existsSync(exportStaging));
  // export 的票据已被主进程读走（赎回）：换绑不作废它、它的暂存不能删
  fs.unlinkSync(path.join(h.runtimeDir, "assets-ticket-" + exportTicket + ".json"));
  await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });   // 同窗换绑，代际自增
  const g2 = mount.debugState().instances[0].generation;
  assert.ok(g2 === g + 1);
  assert.ok(!fs.existsSync(path.join(h.runtimeDir, "assets-ticket-" + revealTicket + ".json")), "未赎回的票据被删");
  const st1 = await tools.assets_action_status.run({ actionRef: revealR.actionRef }, env.viewArg);
  assert.strictEqual(st1.status, "cancelled", "未赎回的待定动作立即结算");
  assert.strictEqual(st1.reason, "scope_changed");
  assert.strictEqual(st1.generation, g, "结算里带登记时的代际");
  assert.strictEqual(mount.debugState().instances[0].actionInflight, 1, "只剩 export 一个在途");
  const st2 = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
  assert.strictEqual(st2.status, "pending", "已赎回的留给主进程收尾，保持待定");
  assert.ok(fs.existsSync(exportStaging), "已赎回动作的暂存不能删");
  // 结果到达后照常入账（另存为的暂存随即删）
  writeResult(h.runtimeDir, exportTicket, "cancelled");
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await H.flush();
  const st3 = await tools.assets_action_status.run({ actionRef: exportR.actionRef }, env.viewArg);
  assert.strictEqual(st3.status, "cancelled");
  assert.ok(!fs.existsSync(exportStaging), "另存为的暂存在结果到达后删除");
  assert.strictEqual(mount.debugState().instances[0].actionInflight, 0);
  mount.deactivate();
  h.cleanup();
});

test("I2 进入拒绝态与关闭开关同样作废：cancelled/scope_changed；关闭开关删整个暂存目录", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const openR = await tools.assets_open.run({ assetId: "att", generation: g }, env.viewArg);
  const ticket = ticketOf(h, openR);
  assert.ok(fs.existsSync(path.join(stagingRoot(h), ticket)), "暂存已落");
  // 授权被撤：实例进入 permission-denied，待定动作作废
  mount.revokeGrant();
  await H.flush();
  const st = await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
  assert.strictEqual(st.status, "cancelled");
  assert.strictEqual(st.reason, "scope_changed");
  assert.ok(!fs.existsSync(path.join(h.runtimeDir, "assets-ticket-" + ticket + ".json")), "票据被删");
  assert.ok(!fs.existsSync(path.join(stagingRoot(h), ticket)), "暂存被删");
  // 重新绑定、再落一份暂存，然后运行期关闭开关。换绑不改写主桥探测状态（它不是按实例的）
  await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const bound2 = mount.debugState().instances[0];
  const view2 = { view: { id: bound2.instanceId } };
  const snap = await tools.assets_snapshot.run({}, view2);
  assert.deepStrictEqual(snap.capabilities, { actions: true, preview: true, manualScope: true }, "重绑后能力仍在");
  const openR2 = await tools.assets_open.run({ assetId: "att", generation: bound2.generation }, view2);
  assert.ok(openR2.ok === true);
  assert.ok(fs.existsSync(stagingRoot(h)), "暂存目录在");
  h.writeConfig({ session_assets_enabled: false });
  mount.debugReloadConfig();
  await H.flush();
  assert.ok(!fs.existsSync(stagingRoot(h)), "关闭开关删除整个暂存目录");
  assert.deepStrictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-ticket-/), [], "未赎回的票据一并作废");
  const st2 = await tools.assets_action_status.run({ actionRef: openR2.actionRef }, view2);
  assert.strictEqual(st2.status, "cancelled");
  assert.strictEqual(st2.reason, "scope_changed");
  mount.deactivate();
  h.cleanup();
});

/* ---------- J 暂存（动作分册 §6） ---------- */

test("J1 suggestedName 再收紧：路径分隔符剥成基本文件名；超长截到 120 码元；./.. 与收紧后为空 → no_target 且不落暂存", async () => {
  const { h, mount } = await setup({
    worker: {
      respond: respondFactory({
        traverse: { ok: true, kind: "artifact", suggestedName: "../../" + FIXTURE_BASENAME, mime: "text/plain",
          collection: "default" },
        long: { ok: true, kind: "inline", suggestedName: "x".repeat(200) + ".txt", mime: "text/plain",
          collection: "default" },
        dot: { ok: true, kind: "artifact", suggestedName: "..", mime: "text/plain", collection: "default" },
        empt: { ok: true, kind: "artifact", suggestedName: "///", mime: "text/plain", collection: "default" },
      }, {
        traverse: { state: "ok", mode: "file", data: STAGED_B64, mime: "text/plain", sizeBytes: STAGED_BYTES.length },
        long: { state: "ok", mode: "file", data: STAGED_B64, mime: "text/plain", sizeBytes: STAGED_BYTES.length },
      }),
    },
  });
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const t = await tools.assets_export.run({ assetId: "traverse", generation: g }, env.viewArg);
  assert.ok(t.ok === true);
  const ticket = readSingleTicket(h.runtimeDir).payload;
  assert.strictEqual(ticket.suggestedName, FIXTURE_BASENAME, "只取基本文件名，路径分隔符剥掉");
  const staged = fs.readFileSync(path.join(stagingRoot(h), ticket.ticket, FIXTURE_BASENAME));
  assert.deepStrictEqual(staged, STAGED_BYTES);
  fs.unlinkSync(path.join(h.runtimeDir, "assets-ticket-" + ticket.ticket + ".json"));
  const long = await tools.assets_export.run({ assetId: "long", generation: g }, env.viewArg);
  assert.ok(long.ok === true);
  const longTicket = readSingleTicket(h.runtimeDir).payload;
  assert.ok(longTicket.suggestedName.length === M.SUGGESTED_NAME_MAX, "截到 120 个码元");
  assert.ok(/^x+$/.test(longTicket.suggestedName), "截断是硬截断（本例扩展名被截掉，规格只约束长度上限）");
  fs.unlinkSync(path.join(h.runtimeDir, "assets-ticket-" + longTicket.ticket + ".json"));
  for (const assetId of ["dot", "empt"]) {
    const r = await tools.assets_export.run({ assetId, generation: g }, env.viewArg);
    assert.deepStrictEqual(r.error, { code: "unavailable", reason: "no_target" }, assetId + " 收紧后不可用");
  }
  assert.strictEqual(ticketFiles(h.runtimeDir).length, 0, "失败不写票据");
  assert.deepStrictEqual(H.listRuntimeFiles(stagingRoot(h), /^\.\.$/), [], "没有越出暂存根的名字");
  mount.deactivate();
  h.cleanup();
});

test("J2 暂存清理时机：新建暂存时清超 60 分钟的、至多保留 8 份；激活清上一代整目录；关闭态不建目录", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  // 第一拍：2 份旧暂存（mtime 拨到 70 分钟前＝TTL＋10 分钟余量）+ 3 份新暂存——总数不超 8，
  // 「超过 60 分钟整份删」的效果不被「至多 8 份」的淘汰掩盖
  const oldDirs = [];
  for (let i = 0; i < 2; i++) {
    const dir = path.join(stagingRoot(h), "a".repeat(31) + String(i));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "old.txt"), "x");
    oldDirs.push(dir);
  }
  for (let i = 0; i < 3; i++) {
    fs.mkdirSync(path.join(stagingRoot(h), "b".repeat(31) + String(i)), { recursive: true });
  }
  const oldPast = new Date(Date.now() - M.STAGING_OPEN_TTL_MS - 10 * 60000);   // 余量放宽到 10 分钟：并行全量下 utime 与清扫之间不再怕调度毛刺（2026-12-07 全量偶发一次）
  for (const dir of oldDirs) fs.utimesSync(dir, oldPast, oldPast);
  const r1 = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(r1.ok === true);
  let names = fs.readdirSync(stagingRoot(h));
  assert.strictEqual(names.length, 4, "只删超时的（2 份旧 + 3 份新 + 1 份刚建 = 4），实际 " + names.length);
  // 按完整目录名核对，别用前缀：刚建的暂存目录名是随机票据的 32 位十六进制，有 1/16 的概率同样以 "a" 开头，
  // 前缀判断会把它当成没删掉的旧目录而假红（2026-12-07 巡检 WDA-124，未改动的基线上多轮 whole-file 复现）
  assert.ok(oldDirs.every((d) => !names.includes(path.basename(d))), "超过 60 分钟的整份删除");
  const ticket1 = readSingleTicket(h.runtimeDir).payload;
  assert.ok(names.includes(ticket1.ticket), "刚建的这份保留");
  fs.unlinkSync(path.join(h.runtimeDir, "assets-ticket-" + ticket1.ticket + ".json"));   // 按已赎回清场
  // 第二拍：再铺 9 份新暂存——总数超 8，按最旧淘汰到 8 份
  for (let i = 0; i < 9; i++) {
    fs.mkdirSync(path.join(stagingRoot(h), "c".repeat(31) + String(i)), { recursive: true });
  }
  const r2 = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  assert.ok(r2.ok === true);
  names = fs.readdirSync(stagingRoot(h));
  assert.strictEqual(names.length, M.STAGING_KEEP_MAX, "至多 8 份，实际 " + names.length);
  const ticket2 = readSingleTicket(h.runtimeDir).payload;
  assert.ok(names.includes(ticket2.ticket), "刚建的这份保留");
  assert.ok(!names.includes(ticket1.ticket), "最旧的先淘汰");
  // 激活清上一代整目录：新挂载在同一运行目录上激活后，暂存目录消失
  const second = await setup({ runtimeDir: h.runtimeDir });
  assert.ok(!fs.existsSync(stagingRoot(second.h)), "激活时清掉上一代留下的整个暂存目录");
  mount.deactivate();
  second.mount.deactivate();
  h.cleanup();
  second.h.cleanup();
});

/* ---------- K 隐私与收尾 ---------- */

test("K1 全部工具应答、通知与日志里不含夹具路径、文件名或运行目录", async () => {
  const { h, mount } = await setup();
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const replies = [];
  const call = async (label, p) => {
    const r = await p;
    replies.push([label, r]);
    return r;
  };
  await call("open-ok", tools.assets_open.run({ assetId: "ref", generation: g }, env.viewArg));
  await call("export-ok", tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg));
  await call("reveal-ok", tools.assets_reveal.run({ assetId: "ref", generation: g }, env.viewArg));
  await call("copy-ok", tools.assets_copy_path.run({ assetId: "ref", generation: g }, env.viewArg));
  await call("changed", tools.assets_open.run({ assetId: "refChanged", generation: g }, env.viewArg));
  await call("no-original", tools.assets_reveal.run({ assetId: "att", generation: g }, env.viewArg));
  await call("missing", tools.assets_open.run({ assetId: "gone", generation: g }, env.viewArg));
  await call("too-large", tools.assets_open.run({ assetId: "big", generation: g }, env.viewArg));
  for (const [label, r] of replies) {
    const text = JSON.stringify(r);
    assert.ok(!text.includes(FIXTURE_DIR_MARK), label + " 应答不含夹具目录段：" + text.slice(0, 200));
    assert.ok(!text.includes(FIXTURE_BASENAME), label + " 应答不含文件名");
    assert.ok(!text.includes(REF_PATH), label + " 应答不含路径");
    assert.ok(!text.includes(h.runtimeDir), label + " 应答不含运行目录");
  }
  for (const line of h.logLines) {
    const text = JSON.stringify(line);
    assert.ok(!text.includes(FIXTURE_DIR_MARK) && !text.includes(FIXTURE_BASENAME) && !text.includes(h.runtimeDir),
      "日志不含路径：" + text);
  }
  for (const calls of [h.viewNotifyCalls(env.bound.instanceId)]) {
    for (const uri of calls) assert.ok(!uri.includes(FIXTURE_BASENAME) && !uri.includes(h.runtimeDir), "通知不含路径");
  }
  mount.deactivate();
  h.cleanup();
});

test("K2 停用后句柄表、账本、监听清零；结果管线与 65 秒结算不新增常驻定时器（全部惰性）", async () => {
  const realSetTimeout = global.setTimeout;
  const realSetInterval = global.setInterval;
  const intervals = [];
  const longTimers = [];
  let h = null;
  let mount = null;
  try {
    global.setInterval = (fn, ms, ...rest) => { intervals.push(ms); return realSetInterval(fn, ms, ...rest); };
    global.setTimeout = (fn, ms, ...rest) => {
      const t = realSetTimeout(fn, ms, ...rest);
      if (typeof ms === "number" && ms > 1000) longTimers.push(ms);
      return t;
    };
    const s = await setup();
    h = s.h;
    mount = s.mount;
    const env = await bindAndProbe(h, mount);
    const tools = env.tools;
    const g = env.bound.generation;
    longTimers.length = 0;
    intervals.length = 0;
    const openR = await tools.assets_open.run({ assetId: "ref", generation: g }, env.viewArg);
    writeResult(h.runtimeDir, ticketOf(h, openR), "succeeded");
    h.emitRuntimeEvent("assets-result-x");
    await mount.debugProcessRequests();
    await H.flush();
    await tools.assets_action_status.run({ actionRef: openR.actionRef }, env.viewArg);
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + M.ACTION_SETTLE_MS + 5000;
      const revealR = await tools.assets_reveal.run({ assetId: "ref", generation: g }, env.viewArg);
      await tools.assets_action_status.run({ actionRef: revealR.actionRef }, env.viewArg);
    } finally {
      Date.now = realNow;
    }
    // 允许出现的长定时器只有既有的：调用超时（5000）、worker 空闲退出（600000）
    const allowed = new Set([5000, 10 * 60 * 1000]);
    assert.deepStrictEqual(intervals, [], "P4 流程不挂任何 setInterval（结果管线与结算是惰性的）");
    assert.ok(longTimers.every((ms) => allowed.has(ms)), "长定时器只有既有两类：" + JSON.stringify(longTimers));
    // 停用：句柄表（含账本）清零、监听撤掉——之后的运行目录事件不再被处理
    mount.deactivate();
    assert.strictEqual(mount.debugState().handleCount, 0, "句柄表与账本清零");
    assert.strictEqual(mount.debugState().instances.length, 0);
    writeResult(h.runtimeDir, "c".repeat(32), "succeeded");
    h.emitRuntimeEvent("assets-result-x");
    await mount.debugProcessRequests();
    await H.flush();
    assert.strictEqual(H.listRuntimeFiles(h.runtimeDir, /^assets-result-/).length, 1, "停用后事件不再被处理");
  } finally {
    global.setTimeout = realSetTimeout;
    global.setInterval = realSetInterval;
    if (mount) mount.deactivate();
    if (h) h.cleanup();
  }
});

/* ---------- 补充：内容层失败与 busy ---------- */

test("L1 原始字节超限 → too_large、不落暂存不写票据；content 整帧失败归一；在途上限 4（busy）随结算释放", async () => {
  const { h, mount } = await setup({
    worker: {
      respond: respondFactory(stdLocatorMap(), {
        att: { state: "too_large", reason: "too_large", mode: "file" },
        nocopy: undefined,
      }),
    },
  });
  const env = await bindAndProbe(h, mount);
  const tools = env.tools;
  const g = env.bound.generation;
  const big = await tools.assets_export.run({ assetId: "att", generation: g }, env.viewArg);
  assert.deepStrictEqual(big.error, { code: "too_large", reason: "too_large" }, "内容层失败按失败收口");
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [], "不写票据");
  assert.ok(!fs.existsSync(stagingRoot(h)), "不落暂存");
  assert.strictEqual(mount.debugState().instances[0].actionInflight, 0, "失败归还计数");
  // content 整帧失败：码在数据分册 §7 集合内、reason 白名单内原样透传
  const s2 = await setup({
    worker: {
      respond: (msg) => {
        if (msg.op === "content" && msg.assetId === "att") {
          return { ok: false, error: { code: "unavailable", reason: "no_copy" } };
        }
        return respondFactory(stdLocatorMap(), {})(msg);
      },
    },
  });
  const env2 = await (async () => {
    const bound = await bindOnce(s2.h, s2.mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const viewArg = { view: { id: bound.instanceId } };
    await probeOk(s2.h, s2.mount, viewArg);
    return { bound, viewArg };
  })();
  const tools2 = s2.h.registeredViews["session-assets"].tools;
  const nocopy = await tools2.assets_export.run({ assetId: "att", generation: env2.bound.generation }, env2.viewArg);
  assert.deepStrictEqual(nocopy.error, { code: "unavailable", reason: "no_copy" });
  // busy：4 个在途（登记成功、未结算）之后第 5 个拒绝
  const four = [];
  for (let i = 0; i < 4; i++) {
    four.push(await tools2.assets_copy_path.run({ assetId: "ref", generation: env2.bound.generation }, env2.viewArg));
  }
  assert.ok(four.every((r) => r.ok === true));
  const fifth = await tools2.assets_copy_path.run({ assetId: "ref", generation: env2.bound.generation }, env2.viewArg);
  assert.deepStrictEqual(fifth.error, { code: "busy" }, "每实例在途上限 4");
  // 结算一个后腾出名额
  const t4 = ticketOf(s2.h, four[3]);
  writeResult(s2.h.runtimeDir, t4, "succeeded");
  s2.h.emitRuntimeEvent("assets-result-x");
  await s2.mount.debugProcessRequests();
  await H.flush();
  const sixth = await tools2.assets_copy_path.run({ assetId: "ref", generation: env2.bound.generation }, env2.viewArg);
  assert.ok(sixth.ok === true, "结算后在途回落，新动作可以登记");
  s2.mount.deactivate();
  s2.h.cleanup();
  mount.deactivate();
  h.cleanup();
});

/* ---------- M assets_open_session（总纲 §7 工具表；宿主事实 §8：会话导航只能经
 * ctx.sessions.openSession 且只有会话级）---------- */

const REF_A = "r" + "a".repeat(32);
const REF_B = "r" + "b".repeat(32);
const REF_GONE = "r" + "c".repeat(32);
const ASSET_ID_A = "a" + "1".repeat(32);

/* references 应答的桩条目（数据分册 §5.8 AssetReference 形状；sessionId 恒为根成员） */
function refItem(refId, sessionId) {
  return {
    refId, assetId: ASSET_ID_A, sessionId, sessionTitle: "Synthetic " + sessionId, archived: false,
    source: "upload", messageId: "m-" + refId.slice(-4), partId: "p-" + refId.slice(-4),
    time: 1790000000000, evidenceKind: "captured", availability: "available",
  };
}

/* 合并桩：references 按给定条目应答，其余 op 走标准 locator / content 桩 */
function withRefsRespond(items) {
  const base = respondFactory(stdLocatorMap(), stdContentMap());
  return (msg) => {
    if (msg.op === "references") return { ok: true, items, nextCursor: null };
    return base(msg);
  };
}

/* ctx.sessions.openSession 桩（宿主事实 §5：session 与 sessionId 二选一，扩展侧用 {sessionId}） */
function withOpenSession(h, opts = {}) {
  const calls = [];
  h.facade.openSession = async (input) => {
    calls.push(input && input.sessionId);
    if (opts.openError) throw H.errCode(opts.openError);
    return undefined;
  };
  return calls;
}

async function bindWithRefs(items, facadeRows) {
  return setup({ facade: facadeRows, worker: { respond: withRefsRespond(items) } });
}

test("M1 入参严格校验与绑定 / 代际拒绝：多余键、形状、幽灵实例、代际不符、未登记的 refId", async () => {
  const s = await bindWithRefs([refItem(REF_A, "sess_1")], defaultFacadeRows());
  const { h, mount } = s;
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const open = h.registeredViews["session-assets"].tools.assets_open_session;
  // 形状与键集（畸形入参一律 unavailable，invalid_input 不进页面）
  for (const bad of [
    { refId: REF_A, generation: bound.generation, extra: 1 },
    { generation: bound.generation },
    { refId: 7, generation: bound.generation },
    { refId: "a" + "a".repeat(32), generation: bound.generation },
    { refId: "r" + "a".repeat(31), generation: bound.generation },
    { refId: "R" + "a".repeat(32), generation: bound.generation },
    { refId: "r" + "a".repeat(32) + "ff", generation: bound.generation },
  ]) {
    const r = await open.run(bad, viewArg);
    assert.deepStrictEqual(r.error, { code: "unavailable" }, "畸形入参 unavailable：" + JSON.stringify(bad));
  }
  // 绑定与代际
  const ghost = await open.run({ refId: REF_A, generation: bound.generation }, { view: { id: "inst-ghost" } });
  assert.deepStrictEqual(ghost.error, { code: "scope_unbound" }, "路由到不存在的实例");
  const stale = await open.run({ refId: REF_A, generation: bound.generation + 1 }, viewArg);
  assert.deepStrictEqual(stale.error, { code: "stale_generation" }, "代际不符");
  const noGen = await open.run({ refId: REF_A }, viewArg);
  assert.deepStrictEqual(noGen.error, { code: "unavailable" }, "缺必填键按畸形入参收口");
  // 形状合法但未经 references 登记：当前代际解析不到 → stale_generation/unknown_reference
  const unknown = await open.run({ refId: REF_B, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(unknown.error, { code: "stale_generation", reason: "unknown_reference" });
  assert.strictEqual(h.facade.calls.readSession.length, 0, "拒绝路径不触达门面");
  mount.deactivate();
  h.cleanup();
});

test("M2 成功形状与调用链：references 登记后导航成功 {ok, generation, sessionId}；映射可重复使用且按 refId 区分", async () => {
  const rows = {
    sessionsByProject: { "proj-1": [H.sessionRow("sess_1", "proj-1")] },
    summaries: {
      sess_1: H.sessionRow("sess_1", "proj-1"),
      sess_2: H.sessionRow("sess_2", "proj-1"),
    },
  };
  const s = await bindWithRefs([refItem(REF_A, "sess_1"), refItem(REF_B, "sess_2")], rows);
  const { h, mount } = s;
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  const navCalls = withOpenSession(h);
  // 先经 references 登记（页面引用列表的正常取数路径）
  const refs = await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
  assert.ok(Array.isArray(refs.items) && refs.items.length === 2 && refs.generation === bound.generation,
    "引用页正常");
  // refA → sess_1
  const r1 = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r1, { ok: true, generation: bound.generation, sessionId: "sess_1" }, "导航结果形状");
  assert.deepStrictEqual(navCalls, ["sess_1"], "openSession 以 {sessionId} 调用");
  assert.deepStrictEqual(h.facade.calls.readSession[h.facade.calls.readSession.length - 1],
    { sessionId: "sess_1", view: "summary" }, "导航前经 summary 读取做授权确认");
  // 同一 refId 可重复使用（映射不消费），refB 按 refId 区分到 sess_2
  const r2 = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r2, { ok: true, generation: bound.generation, sessionId: "sess_1" });
  const r3 = await tools.assets_open_session.run({ refId: REF_B, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r3, { ok: true, generation: bound.generation, sessionId: "sess_2" });
  assert.deepStrictEqual(navCalls, ["sess_1", "sess_1", "sess_2"]);
  mount.deactivate();
  h.cleanup();
});

test("M3 授权 / 目标校验：未授权 denied 并进入拒绝态；目标已删 scope_mismatch；openSession 抛错按门面映射", async () => {
  // 未授权：summary 读取抛 not-granted → denied，且全部实例进入拒绝态（applyDenyAll）
  const s1 = await bindWithRefs([refItem(REF_A, "sess_1")], defaultFacadeRows());
  {
    const { h, mount } = s1;
    const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const viewArg = { view: { id: bound.instanceId } };
    const tools = h.registeredViews["session-assets"].tools;
    withOpenSession(h);
    await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
    h.facade.state.stickyError = { code: "not-granted" };
    const r = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
    assert.deepStrictEqual(r.error, { code: "denied" }, "门面没授权 → denied");
    assert.strictEqual(mount.debugState().instances[0].denied, true, "实例进入拒绝态");
    assert.deepStrictEqual(h.facade.openSession.calls, undefined, "拒绝路径不触达导航");
    mount.deactivate();
    h.cleanup();
  }
  // 目标会话已不在（宿主对未知会话回 forbidden）→ scope_mismatch；不触达 openSession
  const rows = {
    sessionsByProject: { "proj-1": [H.sessionRow("sess_1", "proj-1")] },
    summaries: { sess_1: H.sessionRow("sess_1", "proj-1") },
  };
  const s2 = await bindWithRefs([refItem(REF_A, "sess_1"), refItem(REF_GONE, "sess_gone")], rows);
  {
    const { h, mount } = s2;
    const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const viewArg = { view: { id: bound.instanceId } };
    const tools = h.registeredViews["session-assets"].tools;
    const navCalls = withOpenSession(h);
    await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
    const r = await tools.assets_open_session.run({ refId: REF_GONE, generation: bound.generation }, viewArg);
    assert.deepStrictEqual(r.error, { code: "scope_mismatch" }, "未知会话 forbidden → scope_mismatch");
    assert.deepStrictEqual(navCalls, [], "目标校验不过不导航");
    // openSession 抛错按门面错误映射：not-granted → denied；host-unavailable → unavailable
    h.facade.openSession = async () => { throw H.errCode("not-granted"); };
    const r2 = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
    assert.deepStrictEqual(r2.error, { code: "denied" }, "导航被拒 → denied");
    assert.strictEqual(mount.debugState().instances[0].denied, true, "openSession 的 not-granted 同样进拒绝态");
    mount.deactivate();
    h.cleanup();
  }
  const s3 = await bindWithRefs([refItem(REF_A, "sess_1")], rows);
  {
    const { h, mount } = s3;
    const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
    const viewArg = { view: { id: bound.instanceId } };
    const tools = h.registeredViews["session-assets"].tools;
    withOpenSession(h, { openError: "host-unavailable" });
    await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
    const r = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
    assert.deepStrictEqual(r.error, { code: "unavailable" }, "host-unavailable → unavailable");
    mount.deactivate();
    h.cleanup();
  }
});

test("M4 宿主没有 openSession 入口 → navigation_unsupported（总纲 §8 导航专用码），且不触达门面", async () => {
  const s = await bindWithRefs([refItem(REF_A, "sess_1")], defaultFacadeRows());
  const { h, mount } = s;
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
  delete h.facade.openSession;   // 较旧宿主：没有会话导航能力
  const readsBefore = h.facade.calls.readSession.length;
  const r = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r.error, { code: "navigation_unsupported" }, "能力缺失按导航不支持降级");
  assert.strictEqual(h.facade.calls.readSession.length, readsBefore, "能力检查在门面调用之前");
  // 写一张票据也不发生：该工具与票据链完全无关
  assert.deepStrictEqual(ticketFiles(h.runtimeDir), [], "会话导航不写票据");
  mount.deactivate();
  h.cleanup();
});

test("M5 换绑 / 关闭标签后旧 refId 失效：映射与代际同生共死；重新登记后恢复", async () => {
  const s = await bindWithRefs([refItem(REF_A, "sess_1")], defaultFacadeRows());
  const { h, mount } = s;
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  const navCalls = withOpenSession(h);
  await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
  assert.ok((await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg)).ok === true);
  // 换绑：同窗再来一条请求 → 代际自增、映射清空
  const second = await submit(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const st = mount.debugState().instances[0];
  assert.strictEqual(st.bound, true, "同窗换绑成功");
  assert.strictEqual(H.readAck(h.runtimeDir, second).state, "bound");
  assert.strictEqual(st.requestId, second, "实例已换绑到新请求");
  const oldRefOldGen = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(oldRefOldGen.error, { code: "stale_generation" }, "旧代际先被代际校验拦下");
  const oldRefNewGen = await tools.assets_open_session.run({ refId: REF_A, generation: st.generation }, viewArg);
  assert.deepStrictEqual(oldRefNewGen.error, { code: "stale_generation", reason: "unknown_reference" },
    "新代际下旧 refId 解析不到");
  // 重新取引用页登记后恢复
  await tools.assets_references.run({ assetId: ASSET_ID_A, generation: st.generation }, viewArg);
  const ok2 = await tools.assets_open_session.run({ refId: REF_A, generation: st.generation }, viewArg);
  assert.deepStrictEqual(ok2, { ok: true, generation: st.generation, sessionId: "sess_1" }, "重新登记后可导航");
  // 关闭标签：实例释放 → scope_unbound
  await h.closeView(st.instanceId);
  const closed = await tools.assets_open_session.run({ refId: REF_A, generation: st.generation }, viewArg);
  assert.deepStrictEqual(closed.error, { code: "scope_unbound" }, "实例已关闭");
  assert.deepStrictEqual(navCalls, ["sess_1", "sess_1"], "成功导航恰两次，失败路径不触达导航");
  mount.deactivate();
  h.cleanup();
});

test("M6 开关运行期关闭 → unavailable（与 targets / select_scope 同口径），不触达门面与导航", async () => {
  const s = await bindWithRefs([refItem(REF_A, "sess_1")], defaultFacadeRows());
  const { h, mount } = s;
  const bound = await bindOnce(h, mount, { scope: PROJ_SCOPE, windowKey: "w1" });
  const viewArg = { view: { id: bound.instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  const navCalls = withOpenSession(h);
  await tools.assets_references.run({ assetId: ASSET_ID_A, generation: bound.generation }, viewArg);
  h.writeConfig({ session_assets_enabled: false });
  mount.debugReloadConfig();
  await H.flush();
  const readsBefore = h.facade.calls.readSession.length;
  const r = await tools.assets_open_session.run({ refId: REF_A, generation: bound.generation }, viewArg);
  assert.deepStrictEqual(r.error, { code: "unavailable" }, "开关关闭时工具不可用");
  assert.strictEqual(h.facade.calls.readSession.length, readsBefore, "不触达门面");
  assert.deepStrictEqual(navCalls, [], "不触达导航");
  mount.deactivate();
  h.cleanup();
});

/* 临时把 process.platform 换成目标平台再跑 async fn，跑完必还原（先例：tests/assets-actions-winab.test.cjs 的
 * withPlatform；这里要跨 await——票据是在 worker 应答之后才写的）。文件内用例串行，还原窗口不与别的用例重叠。 */
const REAL_PLATFORM = process.platform;
async function withPlatformAsync(plat, fn) {
  Object.defineProperty(process, "platform", { value: plat, configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", { value: REAL_PLATFORM, configurable: true });
  }
}

/* 每日巡检 WDA-119：数据分册 §7.3 的 win 规范形是「统一正斜杠、盘符大写」（worker 原样放进 locator 的
 * file.path），而主进程赎回按本平台的 path 实现校验「规范化后与自身逐字相同」——path.win32.normalize 会把
 * 正斜杠折成反斜杠、与自身不等即 invalid_path。修复前扩展进程把规范形原样写进票据，Windows 上引用类的
 * 打开 / 定位 / 复制路径整类被拒（附件类走暂存路径是 path.join 出来的原生形态，不受影响）。
 * 真实三层的全链在 tests/assets-actions-e2e.test.cjs（真 worker + 真主进程赎回段）；这里用桩在任意平台上
 * 把两种方言各钉一遍。 */
test("G2e 引用类票据的 path 用宿主原生分隔符：win32 把数据层的正斜杠规范形换成反斜杠，POSIX 原样", async () => {
  const canonical = "C:/Users/w/notes.txt";
  const native = "C:\\Users\\w\\notes.txt";
  for (const [plat, expected] of [["win32", native], ["darwin", canonical], ["linux", canonical]]) {
    const { h, mount } = await setup({ worker: { respond: respondFactory(
      { ref: { ok: true, kind: "reference", path: canonical, suggestedName: "notes.txt", mime: "text/plain",
        collection: "references", file: { path: canonical, sizeBytes: 5, changed: false } } }) } });
    try {
      const env = await bindAndProbe(h, mount);
      const reply = await withPlatformAsync(plat, () =>
        env.tools.assets_open.run({ assetId: "ref", generation: env.bound.generation }, env.viewArg));
      assert.strictEqual(reply.ok, true, plat + ": " + JSON.stringify(reply));
      const ticket = readSingleTicket(h.runtimeDir);
      assert.strictEqual(ticket.payload.source, "reference");
      assert.strictEqual(ticket.payload.path, expected, plat + "：票据 path 的分隔符方言");
      assert.strictEqual(ticket.payload.suggestedName, "notes.txt");
    } finally {
      mount.deactivate();
      h.cleanup();
    }
  }
});
