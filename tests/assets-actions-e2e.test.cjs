"use strict";
// 会话资源中心 P4 · 全链 E2E（specs/session-assets-actions.md）：三层串起来跑。
//   数据层：真 Python worker（assets_query.py serve + tests/helpers/session_assets_fixture.py 合成夹具库，
//           ZCODE_SESSION_DB_PATH / ZCODE_STORAGE_DIR 注入，pythonCandidates=[[PY]]，装配照
//           tests/extension-assets.test.cjs 的「真实子进程」用例）；
//   扩展层：真挂载（extension-assets.cjs createAssetsMount，runtimeDir 事件由宿主桩发——与既有测试同一接缝）；
//   主进程：赎回段冷接线（inject-main.cjs 的会话资源中心区块切片进 VM，装配照 tests/inject-assets-actions.test.cjs
//           的 makeEnv，但 HERE 指向与扩展挂载同一个 runtimeDir、开关真读共享的 config.json、用真 fs.watch）。
// 三层的唯一约定边界是运行目录：票据 / 结果 / 暂存全部落真实磁盘。规避 fs.watch 启动竞窗：建监听后先等一个
// 探针事件再让扩展写票据。系统接口（shell / dialog / clipboard）用桩替答（动作分册 §14 的无人值守取舍）。
// 场景：① ping 探测；② 引用资源 open 全链；③ 附件 export 全链；④ 附件 reveal 同步拒绝；
//       ⑤ 改源文件 → changed 确认后重发；⑥ 过期与重放票据按 failed 收口。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { fileURLToPath } = require("node:url");

const H = require("./helpers/extension-assets-harness.cjs");
const { sliceInject } = require("./helpers/overlay-extract.cjs");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
const BLOCK = sliceInject("/* ---------- 会话资源中心", "\n/* ---------- 统计详情中心");
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const PROJ_SCOPE = { kind: "project", host: "zcode", hostId: "local", projectId: "proj-1" };
// 夹具 upload-report 的载荷（session_assets_fixture.build_default 固定写死 b"# synthetic report\n"）：
// 另存为落盘的字节必须逐字节等于它（worker 解容器 → 扩展落暂存 → 主进程拷贝，三段任何一个改了字节都会在这里红）。
const REPORT_BYTES = Buffer.from("# synthetic report\n", "utf8");
const TICKET_FILE_RE = /^assets-ticket-([0-9a-f]{32})\.json$/;

let reqCounter = 0;
const rid = () => String(++reqCounter).padStart(32, "0");
let seqCounter = 0;
const flush = H.flush;
const wait = H.wait;

/* ---------- 主进程赎回段环境（照 inject-assets-actions.test.cjs 的 makeEnv，HERE 指向共享运行目录） ---------- */
function makeMainEnv(opts = {}) {
  const dir = opts.dir;   // 与扩展挂载同一个 runtimeDir，不再另建
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "sa-p4-e2e-work-"));
  const home = path.join(work, "home");
  fs.mkdirSync(home, { recursive: true });
  const state = {
    dir, work, home, logs: [], clockShift: 0, watchEvents: [],
    calls: { openPath: [], showItemInFolder: [], writeText: [], saveDialog: [], messageBox: [] },
    openResult: "", saveAnswer: () => ({ canceled: true }), replaceAnswer: 0,
  };
  const fsx = Object.assign(Object.create(fs), {
    watch: (target, listener) => fs.watch(target, (eventType, name) => {
      state.watchEvents.push(typeof name === "string" ? name : "");
      listener(eventType, name);
    }),
  });
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Map, Set, Buffer,
    Date: { now: () => Date.now() + state.clockShift },   // 默认走真钟；过期用例整段拨快
    fs: fsx, path, fileURLToPath,
    randomBytes: (n) => crypto.randomBytes(n),
    process: { pid: 424242, platform: process.platform, env: {}, resourcesPath: path.sep },
    HERE: dir,
    LOG: (...a) => { state.logs.push(a.map((x) => String(x)).join(" ")); },
    webContents: { getAllWebContents: () => [{ id: 7, isDestroyed: () => false }] },
    isMainWindowState: (wc) => !wc || !wc.notMain,
    isLocalHostPage: (wc) => !wc || !wc.external,
    readCfgCached: () => {   // 开关真读共享的 config.json（扩展挂载写的那份），不另设假开关
      try { return JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")); } catch { return {}; }
    },
    broadcastPluginState: () => {},
    app: { getPath: (name) => (name === "home" ? home : undefined) },
    shell: {
      openPath: (p) => { state.calls.openPath.push(p); return typeof state.openResult === "function" ? state.openResult() : state.openResult; },
      showItemInFolder: (p) => { state.calls.showItemInFolder.push(p); },
    },
    dialog: {
      showSaveDialog: async (a, b) => { state.calls.saveDialog.push(b || a); return state.saveAnswer(); },
      showMessageBox: async (a, b) => { state.calls.messageBox.push(b || a); return { response: state.replaceAnswer }; },
    },
    clipboard: { writeText: (t) => { state.calls.writeText.push(t); } },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(BLOCK, context);
  return {
    state, sandbox, dir, work, home,
    close() {
      try { sandbox.assetsTicketWatchClose(); } catch { /* 没建过监听 */ }
      try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

/* ---------- 运行目录读侧工具 ---------- */
const ticketNames = (runtimeDir) => H.listRuntimeFiles(runtimeDir, TICKET_FILE_RE);
function newTicketNames(runtimeDir, before) {
  const fresh = ticketNames(runtimeDir).filter((n) => !before.includes(n));
  assert.equal(fresh.length, 1, "恰好落一张新票据，实际 " + JSON.stringify(fresh));
  return fresh[0];
}
function readTicket(runtimeDir, name) {
  return JSON.parse(fs.readFileSync(path.join(runtimeDir, name), "utf8"));
}
async function waitResultFile(runtimeDir, ticket, budget = 10000) {
  const file = path.join(runtimeDir, "assets-result-" + ticket + ".json");
  const end = Date.now() + budget;
  for (;;) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    if (Date.now() > end) assert.fail("10 秒内没有等到结果文件 " + ticket);
    await wait(20);
  }
}
const readResultFile = (runtimeDir, ticket) =>
  JSON.parse(fs.readFileSync(path.join(runtimeDir, "assets-result-" + ticket + ".json"), "utf8"));
/* 宿主事件桩：结果文件已在磁盘上，发一轮事件让扩展挂载收讫。
 * 排空 30ms 去抖定时器：否则它会在后续步骤中途再跑一轮管线，提前收走磁盘上的结果文件（时序就不可控了）。 */
async function pumpResults(h, mount) {
  h.emitRuntimeEvent("assets-result-x");
  await mount.debugProcessRequests();
  await flush();
  await wait(40);
  await flush();
}

/* ---------- 世界装配：夹具库 + 真挂载 + 主进程赎回段 + 监听就绪 + 绑定 ---------- */
async function buildWorld() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sa-p4-e2e-"));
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
  // 合成夹具库：仓库自己的生成器（子进程跑，PYTHONDONTWRITEBYTECODE=1）
  const driver = path.join(root, "make_fixture.py");
  fs.writeFileSync(driver, [
    "import json, sys",
    "sys.path.insert(0, " + JSON.stringify(path.join(__dirname, "helpers")) + ")",
    "import session_assets_fixture as fxmod",
    "fx = fxmod.build_default(" + JSON.stringify(fxRoot) + ")",
    "sid = fx.sessions[\"alpha-main\"]",
    "fx.close()",
    "print(json.dumps({\"db\": str(fx.db_path), \"sid\": sid, \"work\": str(fx.work)}))",
  ].join("\n"), "utf8");
  const built = spawnSync(PY, [driver], { encoding: "utf8", env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
  if (built.error || built.status !== 0) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    throw new Error("夹具库生成失败（" + (built.error ? built.error.code : "exit " + built.status) + "）");
  }
  const fx = JSON.parse(built.stdout.trim().split("\n").pop());
  const notesFile = path.join(fx.work, "alpha", "notes.txt");   // 提示词文件引用指向的真实文件（18 字节）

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
  // 主进程赎回段：区块加载即做启动清理，先于挂载激活与任何票据落盘
  const env = makeMainEnv({ dir: runtimeDir });
  assert.equal(env.sandbox.assetsActionsSupported(), true, "shell/dialog/clipboard 齐备，主进程宣称支持");
  env.sandbox.assetsTicketWatchSync(true);
  // 规避 fs.watch 启动竞窗：写名字不像票据的探针文件，等监听确实报过事件再进入用例
  for (let i = 0; i < 150 && env.state.watchEvents.length === 0; i++) {
    fs.writeFileSync(path.join(runtimeDir, ".assets-watch-probe-" + i), "x");
    await wait(100);
  }
  assert.ok(env.state.watchEvents.length > 0, "15 秒内 fs.watch 没有报过任何事件");
  env.state.watchEvents.length = 0;

  const mount = H.loadMount().createAssetsMount(h.ctx, {
    runtimeDir,
    onRuntimeDirEvent: h.onRuntimeDirEvent,
    pythonCandidates: [[PY]],
  });
  await mount.activate();
  assert.equal(mount.status().state, "active");

  // 绑定（照既有用例：请求文件 → 运行目录事件 → 推一轮处理）
  const requestId = rid();
  H.writeReq(runtimeDir, { requestId, seq: ++seqCounter, windowKey: "w1", scope: PROJ_SCOPE });
  h.emitRuntimeEvent("assets-req-x");
  await mount.debugProcessRequests();
  await flush();
  await wait(40);   // 排空事件去抖定时器：之后的步骤不再有隐藏的管线轮次
  await flush();
  const st = mount.debugState();
  assert.equal(st.instances.length, 1, "恰好一个存活实例");
  assert.equal(st.instances[0].bound, true, "实例已绑定");
  assert.equal(H.readAck(runtimeDir, requestId).state, "bound");
  const instanceId = st.instances[0].instanceId;
  const generation = st.instances[0].generation;
  const viewArg = { view: { id: instanceId } };
  const tools = h.registeredViews["session-assets"].tools;
  const bridgeState = () => mount.debugState().bridge;

  return {
    root, fx, fxRoot, h, mount, env, runtimeDir, tools, viewArg, generation, bridgeState,
    notesFile, notesReal: fs.realpathSync(notesFile),
    prevDb, prevStorage,
    async listBy(collection) {
      const r = await tools.assets_list.run({ generation, filter: { collection }, limit: 60 }, viewArg);
      assert.equal(r.error, undefined, "assets_list(" + collection + ") 应成功");
      return r.items;
    },
    teardown() {
      try { mount.deactivate(); } catch { /* ignore */ }   // 终止真实 worker 子进程
      env.close();   // 先撤监听再删运行目录
      if (prevDb === undefined) delete process.env.ZCODE_SESSION_DB_PATH; else process.env.ZCODE_SESSION_DB_PATH = prevDb;
      if (prevStorage === undefined) delete process.env.ZCODE_STORAGE_DIR; else process.env.ZCODE_STORAGE_DIR = prevStorage;
      try { h.cleanup(); } catch { /* ignore */ }
      try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

/* ---------- 全链用例 ---------- */
test("会话资源中心 P4 全链：真 worker + 真挂载 + 主进程赎回段（六场景）", async (t) => {
  const probe = spawnSync(PY, ["-c", "import sqlite3, sys; print(\"%d.%d\" % sys.version_info[:2])"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip(`机器上找不到可用的 ${PY}（${probe.error ? probe.error.code : "exit " + probe.status}）：全链用例显式跳过`);
    return;
  }
  const w = await buildWorld();
  try {
    await t.test("① ping 探测：首拍写 ping 票据 → 主进程赎回 succeeded → 扩展收讫 → bridgeState=ok、actions 真", async () => {
      /* 真主进程赎回常常快过一次快照的在途时间，先暂停赎回确定性地看到「探测中」，恢复后由真监听收事件 */
      w.env.sandbox.assetsTicketWatchSync(false);
      const snap1 = await w.tools.assets_snapshot.run({}, w.viewArg);
      assert.deepEqual(snap1.capabilities,
        { actions: false, actionsReason: "bridge_probing", preview: true, manualScope: true }, "首拍：探测中");
      const names = ticketNames(w.runtimeDir);
      assert.equal(names.length, 1, "恰好一张 ping 票据");
      const payload = readTicket(w.runtimeDir, names[0]);
      assert.equal(payload.action, "ping");
      assert.deepEqual(Object.keys(payload).sort(), ["action", "createdAt", "ticket", "ttlMs", "v"]);
      w.env.sandbox.assetsTicketWatchSync(true);   // 恢复：重建监听立即补扫，赎回这张在等的票据
      const result = await waitResultFile(w.runtimeDir, payload.ticket);
      assert.equal(result.state, "succeeded", "主进程赎回 ping：真监听收事件、真校验、写结果");
      assert.equal(fs.existsSync(path.join(w.runtimeDir, names[0])), false, "票据读出即删");
      await pumpResults(w.h, w.mount);
      assert.equal(fs.existsSync(path.join(w.runtimeDir, "assets-result-" + payload.ticket + ".json")), false,
        "扩展收讫：结果文件读出即删");
      const snap2 = await w.tools.assets_snapshot.run({}, w.viewArg);
      assert.deepEqual(snap2.capabilities, { actions: true, preview: true, manualScope: true }, "探测成功：actions 真");
      assert.equal(w.bridgeState(), "ok");
    });

    await t.test("② 引用资源 open 全链：actionRef → 票据 → 主进程赎回 → openPath(真实路径) 恰一次 → status succeeded", async () => {
      const refs = await w.listBy("references");
      const notes = refs.find((it) => it.name === "notes.txt");
      assert.ok(notes, "references 集合里有提示词文件引用 notes.txt");
      const before = ticketNames(w.runtimeDir);
      const openR = await w.tools.assets_open.run({ assetId: notes.assetId, generation: w.generation }, w.viewArg);
      assert.deepEqual(Object.keys(openR).sort(), ["action", "actionRef", "generation", "ok"], "应答只有四个键、不含路径");
      assert.equal(openR.action, "open");
      const name = newTicketNames(w.runtimeDir, before);
      const payload = readTicket(w.runtimeDir, name);
      assert.equal(payload.action, "open");
      assert.equal(payload.source, "reference");
      assert.equal(fs.realpathSync(payload.path), w.notesReal, "票据路径指向夹具里的真实文件");
      assert.equal(payload.sizeBytes, 18, "sizeBytes 是此刻 lstat 的大小（worker 给的 file.sizeBytes）");
      const result = await waitResultFile(w.runtimeDir, payload.ticket);
      assert.equal(result.state, "succeeded", "主进程过全表校验后交给 shell.openPath");
      assert.deepEqual(w.env.state.calls.openPath, [w.notesReal], "openPath 桩收到真实路径、恰一次");
      await pumpResults(w.h, w.mount);
      const done = await w.tools.assets_action_status.run({ actionRef: openR.actionRef }, w.viewArg);
      assert.deepEqual(done,
        { ok: true, actionRef: openR.actionRef, action: "open", status: "succeeded", generation: w.generation });
    });

    await t.test("③ 附件 export 全链：扩展落暂存 → 另存为桩选目的地 → 落盘逐字节等于解码字节 → 暂存删除、status succeeded", async () => {
      const items = await w.listBy("default");
      const report = items.find((it) => it.name === "report.md");
      assert.ok(report, "default 集合里有上传附件 report.md");
      const destDir = path.join(w.env.work, "dest");
      fs.mkdirSync(destDir, { recursive: true });
      const dest = path.join(destDir, "report-copy.md");
      w.env.state.saveAnswer = () => ({ canceled: false, filePath: dest });
      const before = ticketNames(w.runtimeDir);
      const exportR = await w.tools.assets_export.run({ assetId: report.assetId, generation: w.generation }, w.viewArg);
      assert.equal(exportR.ok, true);
      assert.equal(exportR.action, "export");
      const name = newTicketNames(w.runtimeDir, before);
      const payload = readTicket(w.runtimeDir, name);
      assert.equal(payload.source, "staged", "附件类走暂存");
      assert.equal(payload.suggestedName, "report.md");
      const stagedFile = path.join(w.runtimeDir, "assets-staging", payload.ticket, "report.md");
      assert.equal(payload.path, stagedFile);
      assert.deepEqual(fs.readFileSync(stagedFile), REPORT_BYTES, "暂存字节 = worker 解容器字节");
      const result = await waitResultFile(w.runtimeDir, payload.ticket);
      assert.equal(result.state, "succeeded");
      assert.deepEqual(fs.readFileSync(dest), REPORT_BYTES, "目的地文件逐字节等于解码字节（主进程从暂存拷贝）");
      assert.deepEqual(fs.readdirSync(destDir).sort(), ["report-copy.md"], "临时文件不残留");
      assert.equal(w.env.state.calls.saveDialog.length, 1);
      assert.equal(w.env.state.calls.saveDialog[0].defaultPath, "report.md", "默认名是票据里的名字");
      assert.deepEqual(Array.from(w.env.state.calls.saveDialog[0].properties),
        ["createDirectory", "showOverwriteConfirmation"]);
      await pumpResults(w.h, w.mount);
      assert.equal(fs.existsSync(path.join(w.runtimeDir, "assets-staging", payload.ticket)), false,
        "另存为的暂存在结果到达后删除");
      const done = await w.tools.assets_action_status.run({ actionRef: exportR.actionRef }, w.viewArg);
      assert.deepEqual(done,
        { ok: true, actionRef: exportR.actionRef, action: "export", status: "succeeded", generation: w.generation });
    });

    await t.test("④ 附件 reveal / copy-path：写票据之前的同步拒绝（no_original_file），不产生票据", async () => {
      const items = await w.listBy("default");
      const report = items.find((it) => it.name === "report.md");
      const before = ticketNames(w.runtimeDir);
      const r1 = await w.tools.assets_reveal.run({ assetId: report.assetId, generation: w.generation }, w.viewArg);
      assert.deepEqual(r1.error, { code: "unavailable", reason: "no_original_file" },
        "附件类没有原文件（扩展进程按 §8 同步失败表拒绝）");
      const r2 = await w.tools.assets_copy_path.run({ assetId: report.assetId, generation: w.generation }, w.viewArg);
      assert.deepEqual(r2.error, { code: "unavailable", reason: "no_original_file" });
      assert.deepEqual(ticketNames(w.runtimeDir), before, "同步失败不产生票据");
      assert.equal(w.env.state.calls.showItemInFolder.length, 0);
      assert.equal(w.env.state.calls.writeText.length, 0);
    });

    await t.test("⑤ 改源文件：open → changed/view_current_required；带 viewCurrent:true 重发成功且按现大小过主进程校验", async () => {
      fs.appendFileSync(w.notesFile, "more");   // 18 → 22 字节：副本记录的大小与此刻不等
      const before = ticketNames(w.runtimeDir);
      const notes = (await w.listBy("references")).find((it) => it.name === "notes.txt");
      const r = await w.tools.assets_open.run({ assetId: notes.assetId, generation: w.generation }, w.viewArg);
      assert.deepEqual(r.error, { code: "changed", reason: "view_current_required" }, "file.changed 且没有确认 → 同步拒绝");
      assert.deepEqual(ticketNames(w.runtimeDir), before, "不写票据");
      const ok = await w.tools.assets_open.run(
        { assetId: notes.assetId, generation: w.generation, viewCurrent: true }, w.viewArg);
      assert.equal(ok.ok, true, "用户确认后重发成功");
      const name = newTicketNames(w.runtimeDir, before);
      const payload = readTicket(w.runtimeDir, name);
      assert.equal(payload.sizeBytes, 22, "票据带的是当前大小");
      const result = await waitResultFile(w.runtimeDir, payload.ticket);
      assert.equal(result.state, "succeeded", "主进程按当前大小校验通过");
      assert.equal(w.env.state.calls.openPath.length, 2);
      assert.equal(w.env.state.calls.openPath[1], w.notesReal);
      await pumpResults(w.h, w.mount);
      const done = await w.tools.assets_action_status.run({ actionRef: ok.actionRef }, w.viewArg);
      assert.equal(done.status, "succeeded");
    });

    await t.test("⑥ 伪造 / 重放票据：主进程拒绝，动作按 failed 收口（ticket_ttl 与 replayed 各验一条）", async () => {
      const refs = await w.listBy("references");
      const notes = refs.find((it) => it.name === "notes.txt");
      /* —— 过期：暂停赎回 → 发真实动作 → 主进程时钟拨过有效期 → 恢复监听（建立即补扫）→ failed/expired/ticket_ttl —— */
      w.env.sandbox.assetsTicketWatchSync(false);
      const c1 = await w.tools.assets_copy_path.run(
        { assetId: notes.assetId, generation: w.generation, viewCurrent: true }, w.viewArg);
      assert.equal(c1.ok, true, "动作已登记、票据已落盘（还没人赎）");
      const before1 = ticketNames(w.runtimeDir);
      assert.equal(before1.length, 1);
      const payload1 = readTicket(w.runtimeDir, before1[0]);
      w.env.state.clockShift = 61000;   // 拨过 60 秒有效期
      w.env.sandbox.assetsTicketWatchSync(true);   // 重建监听：建立即补扫，赎回这条票据
      const r1 = await waitResultFile(w.runtimeDir, payload1.ticket);
      assert.deepEqual([r1.state, r1.error, r1.reason], ["failed", "expired", "ticket_ttl"], "主进程拒绝过期票据");
      assert.equal(w.env.state.calls.writeText.length, 0, "过期不执行");
      await pumpResults(w.h, w.mount);
      const s1 = await w.tools.assets_action_status.run({ actionRef: c1.actionRef }, w.viewArg);
      assert.equal(s1.status, "failed", "动作按 failed 收口（过期）");
      assert.deepEqual(s1.error, { code: "expired", reason: "ticket_ttl" });
      w.env.state.clockShift = 0;   // 拨回真钟
      /* —— 重放：已被赎回的票据原样再写一次 → expired/replayed；重放的结果覆盖同号结果文件，动作按 failed 收口 —— */
      w.env.sandbox.assetsTicketWatchSync(false);
      const c2 = await w.tools.assets_copy_path.run(
        { assetId: notes.assetId, generation: w.generation, viewCurrent: true }, w.viewArg);
      assert.equal(c2.ok, true);
      const before2 = ticketNames(w.runtimeDir);
      assert.equal(before2.length, 1);
      const payload2 = readTicket(w.runtimeDir, before2[0]);
      const raw = fs.readFileSync(path.join(w.runtimeDir, before2[0]));
      w.env.sandbox.assetsRedeemTicket(before2[0]);   // 第一次赎回（监听暂停，手动触发等价于事件到达）
      await w.env.sandbox.assetsActionIdle();
      assert.equal(readResultFile(w.runtimeDir, payload2.ticket).state, "succeeded", "首次赎回成功");
      assert.deepEqual(w.env.state.calls.writeText, [w.notesReal], "路径恰被复制一次");
      fs.writeFileSync(path.join(w.runtimeDir, before2[0]), raw);   // 同一号票据原样重放
      w.env.sandbox.assetsRedeemTicket(before2[0]);
      await w.env.sandbox.assetsActionIdle();
      const r2 = readResultFile(w.runtimeDir, payload2.ticket);
      assert.deepEqual([r2.state, r2.error, r2.reason], ["failed", "expired", "replayed"], "主进程拒绝重放（同号结果文件被覆盖）");
      assert.equal(w.env.state.calls.writeText.length, 1, "重放不执行");
      await pumpResults(w.h, w.mount);
      const s2 = await w.tools.assets_action_status.run({ actionRef: c2.actionRef }, w.viewArg);
      assert.equal(s2.status, "failed", "动作按 failed 收口（重放）");
      assert.deepEqual(s2.error, { code: "expired", reason: "replayed" });
      w.env.sandbox.assetsTicketWatchSync(true);   // 恢复监听（收尾一致）
    });
  } finally {
    w.teardown();
  }
});
