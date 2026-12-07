"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");

const { getInjectSlice, readInjectSource } = require("./helpers/overlay-extract.cjs");

/* Fastfetch 主桥接线单测（fastfetch-sensor-enhancement.md（git 历史） §5 / §9 / §10 / §14）：
 *  1) 9+1 动作严格白名单与 payload 校验（禁未知键、禁原型键、requestId 必填且 ≤120、hex32 约束）；
 *  2) 信任门（非主窗口/外部页/已销毁窗口零副作用）与原生确认框/文件选择 fail-closed；
 *  3) 同步闸门并发：一拍 8 条 resmon-fastfetch-install，确认框仅弹 1 次、其余 7 条立回 busy；
 *  4) 日志脱敏（路径 + URL query），IPC 仅回枚举 errorCode；
 *  5) 推送 pushFastfetchTo / broadcastFastfetch（信任门 + U+2028/2029 转义）与 pushPluginState fastfetch:1；
 *  6) 账号管家切换 armed 拒绝启动操作，relaunch 放行门把 fastfetchManager.isBusy() 计入；
 *  7) 热换忙态延后、空闲热换（dispose→purge→init→invalidateGroup clearSample:false）、动态 facade getter、
 *     python 选项映射与退出清理顺序（fastfetchManager.dispose → sysmonClient.dispose）、
 *     热换批次抛错也放互斥（日志自身抛错同样结算）与忙态推迟 / 失败分开记的日志。
 * 采样器实例归 sysmon 域（domain-sysmon.cjs，随代重建）：切片夹具把内核段与域正文拼在一起（内核的 sysmonSync 视图经
 * 最小监督核替身转给采样器实例）；全文件夹具接上真监督核，经 ensureSysmonClient 取或建采样器。 */

const SYSMON_SLICE = getInjectSlice("sysmonBlock") + "\n" + getInjectSlice("sysmonDomain");   // 内核段在前、域正文在后（域实现覆盖内核的同名路由）
const PUSH_STATE_SLICE = getInjectSlice("pushPluginState");
const FULL_INJECT = readInjectSource();
const HEX_A = "0123456789abcdef0123456789abcdef";
const HEX_B = "fedcba9876543210fedcba9876543210";

function makeWc(id, { type = "window", destroyed = false, local = true, pushes = [] } = {}) {
  return {
    id,
    getType: () => type,
    isDestroyed: () => destroyed,
    __local: local,
    executeJavaScript: async (js) => { pushes.push(js); return undefined; },
  };
}

function makeSliceSandbox(opts = {}) {
  const deliveries = [], logs = [], dialogCalls = [], openCalls = [];
  const webContentsList = opts.webContentsList || [];
  const ownerMap = opts.ownerMap || new Map();
  let dialogImpl = opts.dialog || {
    showMessageBox: async (owner, cfg) => { dialogCalls.push({ owner, cfg }); return { response: 1 }; },
    showOpenDialog: async (owner, cfg) => { openCalls.push({ owner, cfg }); return { canceled: false, filePaths: ["/tmp/fastfetch.zip"] }; },
  };
  const sb = {
    sysmonSubs: new Map(),
    sysmonConfigs: new Map(),
    sysmonPaths: new Map(),
    sysmonRcProto: new Map(),
    sysmonAdmittedPaths: [],
    sysmonClient: opts.sysmonClient || null,
    sysmonSubMeta: null,
    fastfetchManager: opts.fastfetchManager !== undefined ? opts.fastfetchManager : null,
    ahPendingSwitch: opts.ahPendingSwitch || null,
    loadedHashes: {},
    webContents: { getAllWebContents: () => webContentsList },
    BrowserWindow: opts.BrowserWindow || {
      fromWebContents: (wc) => ownerMap.get(wc) || null,
    },
    dialog: dialogImpl,
    process: opts.process || { platform: "darwin", arch: "arm64", env: {} },
    isMainWindowState: (wc) => !!(wc && typeof wc.getType === "function" && wc.getType() === "window"),
    isLocalHostPage: (wc) => !!(wc && wc.__local === true),
    deliverPluginRequest: (wc, requestId, result) => {
      deliveries.push({ wcId: wc.id, requestId, result: JSON.parse(JSON.stringify(result)) });
    },
    path,
    /* sysmon 域经绑定拿到的名字（统计链库文件解析、Fastfetch 门面与隐藏档取值函数、采样器模块现取、热模块摘要表） */
    hostDbFile: () => "/fixture/db.sqlite",
    fastfetchManagerNow: () => sb.fastfetchManager,
    hiddenNow: () => false,
    sysmonClientModule: () => sb.require("./sysmon-client.cjs"),
    forgetModuleHash: (name) => { delete sb.loadedHashes[name]; },
    LOG: (...a) => logs.push(a.join(" ")),
    JSON, Date, Map, Set, Array, Object, Promise, Error, RegExp, Number, String, Boolean, Buffer,
    setTimeout, clearTimeout,
    require: (id) => {
      if (id !== "./sysmon-client.cjs") throw new Error("unexpected require: " + id);
      return {
        createSysmonClient: (cOpts) => {
          const stub = { opts: cOpts, applyConfig() {}, setSubscribed() {}, dispose() {} };
          return stub;
        },
      };
    },
  };
  /* 内核的同步视图 sysmonSync 经监督核转发：切片夹具没有监督核，用最小替身把调用直接交给采样器实例
   * （域不在用 = 采样器缺席，与生产行为一致：视图回 undefined，Fastfetch 段照常回执） */
  sb.mainRuntime = { ready: (group) => group === "sysmon" && !!sb.sysmonClient, callSync: (group, method, args) => sb.sysmonClient[method](...args) };
  vm.runInNewContext(SYSMON_SLICE, sb);
  return { sb, deliveries, logs, dialogCalls, openCalls, ownerMap };
}

test("pushPluginState carries fastfetch:1 capability flag for old-loader handshake", () => {
  const pushes = [];
  const wc = makeWc(1, { pushes });
  const sb = {
    isMainWindowState: () => true,
    isLocalHostPage: () => true,
    app: { getVersion: () => "4.1.2" },
    readCfgCached: () => ({}),
    quotaEnabled: () => true,
    resetBadgeEnabled: () => true,
    insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,
    enhanceEnabled: () => false,
    suggestEnabled: () => false,
    enhanceProviderView: () => null,
    enhanceContextView: () => null,
    mobileEnabled: () => false,
    quotaClient: null,
    enginePatcher: null,
    JSON, Object, String,
  };
  vm.runInNewContext(PUSH_STATE_SLICE + "\npushPluginState(wc, { phase: 'idle' });", { ...sb, wc });
  assert.equal(pushes.length, 1);
  const m = pushes[0].match(/window\.__zusagePluginUpdate\((.*)\)$/);
  assert.ok(m);
  const payload = JSON.parse(m[1]);
  assert.equal(payload.fastfetch, 1);
});

test("trust gate and requestId validation drop untrusted or invalid-requestId messages with zero side effects", async () => {
  let called = 0;
  const mgr = { status: () => { called++; return { component: "absent" }; } };
  const { sb, deliveries } = makeSliceSandbox({ fastfetchManager: mgr });

  const untrustedExternal = makeWc(1, { local: false });
  const untrustedWebview = makeWc(2, { type: "webview", local: true });
  const destroyed = makeWc(3, { destroyed: true, local: true });
  const trusted = makeWc(4, { local: true });

  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "r1" }, untrustedExternal);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "r2" }, untrustedWebview);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "r3" }, destroyed);
  // 缺失/非法/超长 requestId 静默丢弃不回执
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status" }, trusted);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "" }, trusted);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: 123 }, trusted);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "x".repeat(121) }, trusted);

  assert.equal(called, 0);
  assert.equal(deliveries.length, 0);

  // 边界合法 requestId（120 字符）原样回显
  const maxId = "a".repeat(120);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: maxId }, trusted);
  assert.equal(called, 1);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].requestId, maxId);
  assert.equal(deliveries[0].result.ok, true);
});

test("strict payload whitelist rejects extra keys, prototype pollution keys, bad hex IDs, and unknown actions", async () => {
  let mgrCalls = 0;
  const mgr = {
    status: () => { mgrCalls++; return {}; },
    install: async () => { mgrCalls++; return { ok: true, operationId: HEX_A }; },
    cancel: async () => { mgrCalls++; return { ok: true, cancelled: true }; },
    useExternal: async () => { mgrCalls++; return { ok: true, status: {} }; },
  };
  const { sb, deliveries } = makeSliceSandbox({ fastfetchManager: mgr });
  const wc = makeWc(1);

  const badReqs = [
    { action: "resmon-fastfetch-install", requestId: "b1", url: "https://evil.example/a.zip" },
    { action: "resmon-fastfetch-install", requestId: "b2", path: "/etc/passwd" },
    { action: "resmon-fastfetch-install", requestId: "b3", version: "9.9.9" },
    { action: "resmon-fastfetch-install", requestId: "b4", sha256: HEX_A },
    { action: "resmon-fastfetch-install", requestId: "b5", confirmed: true },
    JSON.parse('{"action":"resmon-fastfetch-status","requestId":"b6","__proto__":{"polluted":1}}'),
    { action: "resmon-fastfetch-status", requestId: "b7", constructor: {} },
    { action: "resmon-fastfetch-status", requestId: "b8", prototype: {} },
    { action: "resmon-fastfetch-cancel", requestId: "b9" },
    { action: "resmon-fastfetch-cancel", requestId: "b10", operationId: "not-hex" },
    { action: "resmon-fastfetch-cancel", requestId: "b11", operationId: HEX_A.toUpperCase() },
    { action: "resmon-fastfetch-cancel", requestId: "b12", operationId: HEX_A + "00" },
    { action: "resmon-fastfetch-cancel", requestId: "b13", operationId: HEX_A, extra: 1 },
    { action: "resmon-fastfetch-use-external", requestId: "b14", candidateId: "../homebrew" },
    { action: "resmon-fastfetch-use-external", requestId: "b15", candidateId: "a".repeat(65) },
  ];
  for (const r of badReqs) await sb.handleResmonRequest(r, wc);

  // 非普通对象（类实例 / 数组）与 Symbol 键
  class CustomReq { constructor() { this.action = "resmon-fastfetch-status"; this.requestId = "b16"; } }
  await sb.handleResmonRequest(new CustomReq(), wc);
  const withSym = { action: "resmon-fastfetch-status", requestId: "b17" };
  withSym[Symbol("x")] = 1;
  await sb.handleResmonRequest(withSym, wc);

  assert.equal(mgrCalls, 0);
  assert.equal(deliveries.length, badReqs.length + 2);
  for (const d of deliveries) {
    assert.deepEqual(d.result, { ok: false, error: "bad request" });
  }

  // 未知 resmon-fastfetch-* 动作返回 unknown resmon action
  await sb.handleResmonRequest({ action: "resmon-fastfetch-shell", requestId: "u1" }, wc);
  assert.deepEqual(deliveries.at(-1).result, { ok: false, error: "unknown resmon action" });
  assert.equal(mgrCalls, 0);
});

test("all 10 whitelisted actions map exact reply shapes and sanitize sample/error outputs", async () => {
  const seen = [];
  const baseStatus = { apiVersion: 1, seq: 3, component: "ready", sensor: "available" };
  const mgr = {
    isBusy: () => false,
    status: () => baseStatus,
    detect: async () => { seen.push(["detect"]); return { ok: true, status: baseStatus }; },
    install: async (kind) => { seen.push(["install", kind]); return { ok: true, operationId: HEX_A }; },
    importZip: async () => { seen.push(["import"]); return { ok: true, operationId: HEX_B }; },
    useExternal: async (id) => { seen.push(["use-external", id]); return { ok: true, status: baseStatus }; },
    uninstall: async () => { seen.push(["uninstall"]); return { ok: true, partialCleanup: true }; },
    cancel: async (id) => {
      seen.push(["cancel", id]);
      return id === HEX_A ? { ok: true, cancelled: true } : { ok: false, errorCode: "too-late", cancelled: false };
    },
    test: async () => {
      seen.push(["test"]);
      return {
        ok: true,
        status: baseStatus,
        sample: {
          ok: true,
          cpu: 54.5,
          gpus: [{ name: "Apple M3\x07\nGPU", c: 48.2, secretPath: "/Users/alice/x" }],
          reason: null,
          sensorState: "available",
          leakedStderr: "/Users/alice/secret",
        },
      };
    },
  };
  const { sb, deliveries } = makeSliceSandbox({ fastfetchManager: mgr });
  const wc = makeWc(1);

  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "1" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-detect", requestId: "2" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-install", requestId: "3" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-update", requestId: "4" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-reinstall", requestId: "5" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-import", requestId: "6" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-use-external", requestId: "7", candidateId: HEX_A }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-cancel", requestId: "8", operationId: HEX_A }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-cancel", requestId: "9", operationId: HEX_B }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-test", requestId: "10" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-uninstall", requestId: "11" }, wc);

  const byId = Object.fromEntries(deliveries.map((d) => [d.requestId, d.result]));
  assert.deepEqual(byId["1"], { ok: true, status: baseStatus });
  assert.deepEqual(byId["2"], { ok: true, status: baseStatus });
  assert.deepEqual(byId["3"], { ok: true, operationId: HEX_A });
  assert.deepEqual(byId["4"], { ok: true, operationId: HEX_A });
  assert.deepEqual(byId["5"], { ok: true, operationId: HEX_A });
  assert.deepEqual(byId["6"], { ok: true, operationId: HEX_B });
  assert.deepEqual(byId["7"], { ok: true, status: baseStatus });
  assert.deepEqual(byId["8"], { ok: true, cancelled: true });
  assert.deepEqual(byId["9"], { ok: false, errorCode: "too-late", cancelled: false });
  assert.deepEqual(byId["10"], {
    ok: true,
    status: baseStatus,
    sample: { ok: true, cpu: 54.5, gpus: [{ name: "Apple M3  GPU", c: 48.2 }], reason: null, sensorState: "available" },
  });
  assert.deepEqual(byId["11"], { ok: true, status: baseStatus, partialCleanup: true });
  assert.deepEqual(seen, [
    ["detect"], ["install", "install"], ["install", "update"], ["install", "reinstall"],
    ["import"], ["use-external", HEX_A], ["cancel", HEX_A], ["cancel", HEX_B], ["test"], ["uninstall"],
  ]);
});

test("log scrubbing strips paths and URL query while IPC never leaks e.message", async () => {
  const mgr = {
    detect: async () => {
      throw new Error("spawn /Users/alice/.zcode/tools/fastfetch failed on https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/a.zip?token=supersecret");
    },
  };
  const { sb, deliveries, logs } = makeSliceSandbox({ fastfetchManager: mgr });
  const wc = makeWc(1);

  await sb.handleResmonRequest({ action: "resmon-fastfetch-detect", requestId: "e1" }, wc);
  assert.deepEqual(deliveries[0].result, { ok: false, errorCode: "execution-failed" });
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("/Users/alice"), "日志不得包含本地绝对路径");
  assert.ok(!logs[0].includes("token=supersecret"), "日志不得包含 URL query");
  assert.ok(logs[0].includes("<path>"));
  assert.ok(!logs[0].includes("?token="));
});

test("native confirm & pickFile: wording includes local platform, defaultId/cancelId=0, and fail-closed without owner", async () => {
  const wc = makeWc(1);
  const fakeOwner = { isDestroyed: () => false };
  const ownerMap = new Map([[wc, fakeOwner]]);
  const { sb, dialogCalls, openCalls } = makeSliceSandbox({ ownerMap });

  // 无活动 owner 时 fail-closed，不弹框
  assert.equal(await sb.fastfetchConfirm("install", { version: "2.72.0", bytes: 2120897 }), false);
  assert.equal(await sb.fastfetchPickFile(), null);
  assert.equal(dialogCalls.length, 0);
  assert.equal(openCalls.length, 0);

  // 通过交互调用绑定 owner 窗口后弹框
  sb.fastfetchManager = {
    isBusy: () => false,
    install: async () => {
      const ok = await sb.fastfetchConfirm("install", { version: "2.72.0", bytes: 2120897 });
      return ok ? { ok: true, operationId: HEX_A } : { ok: false, errorCode: "user-declined" };
    },
    importZip: async () => {
      const p = await sb.fastfetchPickFile();
      return p ? { ok: true, operationId: HEX_B } : { ok: false, errorCode: "user-declined" };
    },
  };
  await sb.handleResmonRequest({ action: "resmon-fastfetch-install", requestId: "c1" }, wc);
  assert.equal(dialogCalls.length, 1);
  assert.equal(dialogCalls[0].owner, fakeOwner);
  assert.equal(dialogCalls[0].cfg.defaultId, 0);
  assert.equal(dialogCalls[0].cfg.cancelId, 0);
  assert.match(dialogCalls[0].cfg.message, /安装到本机（macOS arm64）/);

  await sb.handleResmonRequest({ action: "resmon-fastfetch-import", requestId: "c2" }, wc);
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].owner, fakeOwner);
  assert.deepEqual([...openCalls[0].cfg.properties], ["openFile"]);
});

test("update/reinstall go through the native confirm too (R2-B1): default cancel, no dialog for unknown kinds, external dialog shows realpath", async () => {
  const wc = makeWc(2);
  const fakeOwner = { isDestroyed: () => false };
  const { sb, dialogCalls } = makeSliceSandbox({ ownerMap: new Map([[wc, fakeOwner]]) });
  const seenKinds = [];
  sb.fastfetchManager = {
    isBusy: () => false,
    install: async (kind) => {
      seenKinds.push(kind);
      const ok = await sb.fastfetchConfirm(kind, { version: "2.72.0", bytes: 2120897 });
      return ok ? { ok: true, operationId: HEX_A } : { ok: false, errorCode: "user-declined" };
    },
    useExternal: async () => {
      const ok = await sb.fastfetchConfirm("use-external", { label: "homebrew-arm", realpath: "/opt/homebrew/Cellar/fastfetch/2.72.0/bin/fastfetch\n\u0007" });
      return ok ? { ok: true, status: {} } : { ok: false, errorCode: "user-declined" };
    },
  };
  // 桩对话框回 1（确认键）：更新/重装都必须弹框且默认键=取消
  sb.dialog.showMessageBox = async (owner, cfg) => { dialogCalls.push({ owner, cfg }); return { response: 1 }; };
  const replies = [];
  for (const action of ["resmon-fastfetch-update", "resmon-fastfetch-reinstall"]) {
    const before = sb.__deliveries;
    await sb.handleResmonRequest({ action, requestId: action }, wc);
    replies.push(action);
  }
  assert.deepEqual(seenKinds, ["update", "reinstall"]);
  assert.equal(dialogCalls.length, 2);
  for (const d of dialogCalls) {
    assert.equal(d.owner, fakeOwner);
    assert.equal(d.cfg.defaultId, 0);
    assert.equal(d.cfg.cancelId, 0);
    assert.deepEqual([...d.cfg.buttons], ["取消", d === dialogCalls[0] ? "更新" : "重新安装"]);
    assert.match(d.cfg.detail, /校验 SHA256/);
  }
  assert.match(dialogCalls[0].cfg.message, /更新本机（macOS arm64）/);
  assert.match(dialogCalls[1].cfg.message, /重新安装本机（macOS arm64）/);

  // 外部授权框展示真实路径（剥控制字符），且仍只经本地模态框
  await sb.handleResmonRequest({ action: "resmon-fastfetch-use-external", requestId: "ue1", candidateId: HEX_B }, wc);
  assert.equal(dialogCalls.length, 3);
  assert.match(dialogCalls[2].cfg.detail, /文件：\/opt\/homebrew\/Cellar\/fastfetch\/2\.72\.0\/bin\/fastfetch；/);   // 末尾换行与 BEL 作为控制字符被剥掉
  assert.equal(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u0007]/.test(dialogCalls[2].cfg.detail), false, "控制字符必须被剥掉");

  // 未知 kind 直接 false 且不弹框
  assert.equal(await sb.fastfetchConfirm("format-disk", {}), false);
  assert.equal(dialogCalls.length, 3);

  // 桩对话框回 0（取消）：管理器 confirm=false → user-declined，零事务
  sb.dialog.showMessageBox = async (owner, cfg) => { dialogCalls.push({ owner, cfg }); return { response: 0 }; };
  await sb.handleResmonRequest({ action: "resmon-fastfetch-reinstall", requestId: "r-declined" }, wc);
  assert.equal(seenKinds.length, 3);
});

test("concurrency: 8 resmon-fastfetch-install requests in one tick show only 1 confirm dialog and 7 immediately reply busy", async () => {
  const wc = makeWc(1);
  const fakeOwner = { isDestroyed: () => false };
  const ownerMap = new Map([[wc, fakeOwner]]);
  let resolveDialog = null;
  let dialogCount = 0;
  const dialog = {
    showMessageBox: () => {
      dialogCount += 1;
      return new Promise((resolve) => { resolveDialog = resolve; });
    },
  };
  // 模拟遵循规格 v2 同步闸门的 manager：在首次 await 前同步置 busy
  let busy = false;
  const { sb, deliveries } = makeSliceSandbox({ ownerMap, dialog });
  sb.fastfetchManager = {
    isBusy: () => busy,
    install: async () => {
      if (busy) return { ok: false, errorCode: "busy" };
      busy = true;
      try {
        const ok = await sb.fastfetchConfirm("install", { version: "2.72.0", bytes: 2120897 });
        if (!ok) return { ok: false, errorCode: "user-declined" };
        return { ok: true, operationId: HEX_A };
      } finally {
        busy = false;
      }
    },
  };

  // 模拟 pollPluginRequests 一拍内同步派发 8 条安装请求
  const promises = [];
  for (let i = 0; i < 8; i++) {
    promises.push(sb.handleResmonRequest({ action: "resmon-fastfetch-install", requestId: "q" + i }, wc));
  }
  // 确认框尚未关闭，其余 7 条应不等待弹框立即结算为 busy
  await Promise.all(promises.slice(1));
  assert.equal(dialogCount, 1, "8 条并发请求只能弹 1 次原生确认框");
  assert.equal(deliveries.length, 7, "其余 7 条必须立即返回 busy");
  for (const d of deliveries) {
    assert.deepEqual(d.result, { ok: false, errorCode: "busy" });
  }

  // 放行确认框：首条请求成功返回 operationId
  resolveDialog({ response: 1 });
  await Promise.all(promises);
  assert.equal(dialogCount, 1);
  assert.equal(deliveries.length, 8);
  const first = deliveries.find((d) => d.requestId === "q0");
  assert.deepEqual(first.result, { ok: true, operationId: HEX_A });
});

test("account-hub armed switch rejects mutating fastfetch actions with busy without invoking manager", async () => {
  let called = 0;
  const mgr = {
    isBusy: () => false,
    status: () => ({ component: "absent" }),
    install: async () => { called++; return { ok: true, operationId: HEX_A }; },
    importZip: async () => { called++; return { ok: true, operationId: HEX_A }; },
    useExternal: async () => { called++; return { ok: true, status: {} }; },
    uninstall: async () => { called++; return { ok: true, status: {} }; },
  };
  const { sb, deliveries } = makeSliceSandbox({ fastfetchManager: mgr, ahPendingSwitch: { armed: true } });
  const wc = makeWc(1);

  await sb.handleResmonRequest({ action: "resmon-fastfetch-install", requestId: "a1" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-update", requestId: "a2" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-reinstall", requestId: "a3" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-import", requestId: "a4" }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-use-external", requestId: "a5", candidateId: HEX_A }, wc);
  await sb.handleResmonRequest({ action: "resmon-fastfetch-uninstall", requestId: "a6" }, wc);
  assert.equal(called, 0);
  for (const d of deliveries) assert.deepEqual(d.result, { ok: false, errorCode: "busy" });

  // 只读 status 不受影响
  await sb.handleResmonRequest({ action: "resmon-fastfetch-status", requestId: "a7" }, wc);
  assert.deepEqual(deliveries.at(-1).result, { ok: true, status: { component: "absent" } });
});

test("pushFastfetchTo and broadcastFastfetch enforce trust gate and escape U+2028/U+2029", () => {
  const localPushes = [], extPushes = [], webviewPushes = [], deadPushes = [];
  const wcLocal = makeWc(1, { local: true, pushes: localPushes });
  const wcExt = makeWc(2, { local: false, pushes: extPushes });
  const wcWebview = makeWc(3, { type: "webview", local: true, pushes: webviewPushes });
  const wcDead = makeWc(4, { destroyed: true, local: true, pushes: deadPushes });
  const { sb } = makeSliceSandbox({ webContentsList: [wcLocal, wcExt, wcWebview, wcDead] });

  sb.broadcastFastfetch({ seq: 1, component: "ready", note: "a\u2028b\u2029c" });
  assert.equal(localPushes.length, 1);
  assert.equal(extPushes.length, 0);
  assert.equal(webviewPushes.length, 0);
  assert.equal(deadPushes.length, 0);
  assert.ok(localPushes[0].startsWith("window.__zusageFastfetch && window.__zusageFastfetch("));
  assert.ok(!localPushes[0].includes("\u2028") && !localPushes[0].includes("\u2029"));
  assert.ok(localPushes[0].includes("\\u2028") && localPushes[0].includes("\\u2029"));
});

test("createSysmonClientInstance injects dynamic fastfetch facade without requiring fastfetch-manager.cjs", async () => {
  const { sb } = makeSliceSandbox();
  const client = sb.createSysmonClientInstance();
  assert.equal(typeof client.opts.fastfetch.getRuntime, "function");
  assert.equal(typeof client.opts.fastfetch.probe, "function");
  assert.equal(typeof client.opts.fastfetch.noteSensor, "function");
  assert.equal(typeof client.opts.fastfetch.status, "function");

  // manager 缺失时安全降级
  assert.equal(client.opts.fastfetch.getRuntime(), null);
  assert.equal(client.opts.fastfetch.status(), null, "status 是可选成员：管理器缺席回 null（采集器据此纯内存区分「未安装」）");
  assert.deepEqual({ ...(await client.opts.fastfetch.probe({})) }, { ok: false, errorCode: "no-runtime", durationMs: 0 });
  client.opts.fastfetch.noteSensor({ ok: true });

  // 动态切换到新 manager 实例无需重建 sysmonClient
  const noted = [];
  sb.fastfetchManager = {
    getRuntime: () => ({ version: "2.72.0", identity: "abc" }),
    probe: async (o) => ({ ok: true, stdout: "[]", durationMs: 12, seen: o }),
    noteSensor: (p) => noted.push(p),
    status: () => ({ component: "ready" }),
  };
  assert.deepEqual(client.opts.fastfetch.getRuntime(), { version: "2.72.0", identity: "abc" });
  const pr = await client.opts.fastfetch.probe({ timeoutMs: 3000 });
  assert.equal(pr.ok, true);
  client.opts.fastfetch.noteSensor({ ok: true, cpu: 50 });
  assert.equal(noted.length, 1);
  assert.deepEqual({ ...(await Promise.resolve(client.opts.fastfetch.status())) }, { component: "ready" }, "status 同样现读管理器");
});

/* ---------- 全文件 inject-main.cjs 集成：initFastfetchManager、热换忙态延后/重建、relaunch 门、quit 顺序 ----------
 * 采样器实例归 sysmon 域：夹具接上真监督核与仓库里的域文件（接线同 tests/helpers/main-runtime-fixture.cjs 头注释）。 */
const mainRuntime = require("./helpers/main-runtime-fixture.cjs");
function fullHarness() {
  const FX = process.platform === "win32" ? path.resolve(path.sep, "fixture") : "/fixture";
  const runtimeDir = path.join(FX, "runtime");
  const resourcesDir = path.join(FX, "resources");
  const mtimes = {};
  const contents = {};
  for (const name of [
    "inject-main.cjs", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs",
    "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "mobile-relay.cjs",
    "sysmon-client.cjs", "python-runtime.cjs", "fastfetch-manager.cjs", "overlay.js", "zusage.py",
  ]) {
    mtimes[name] = 1000;
    contents[path.join(runtimeDir, name)] = "/* " + name + " v1 */";
  }

  const events = [];
  const acks = [];
  const pyResolves = [];
  const queue = [];
  const pushes = [];
  const deliveries = [];
  let ffBusy = false;
  let ffInstances = 0;
  let ffDisposeGate = null;   // 只拦下一次 dispose()：模拟旧实例的在途探测要等一会儿才退出
  let ffDisposeCalled = null;   // 下一次 dispose() 被调用时兑现（测试用显式信号代替睡眠）
  let updaterBusy = false;    // 更新链忙态旋钮：热换等旧 Fastfetch 实例退出期间也能拨
  let updaterInstances = 0;
  let lastFfOpts = null;
  let pyResolveResult = { executable: "/usr/bin/python3", prefixArgs: ["-3"], source: "managed", epoch: 1 };
  let parseFn = (stdout, plat) => ({ ok: true, cpu: 61.5, gpus: [], reason: null, sensorState: "available", rawLen: stdout.length, plat });
  let sysmonInvalidates = [];
  let relaunchCalls = 0, quitCalls = 0;
  const hotLogs = [];   // 主进程 LOG（console.error）的全部输出：热换日志文案的断言用
  let updaterStatusError = null;   // 非空时更新链 status() 抛错：让整批热换抛错（落到包装器的失败分支）
  let logThrows = false;           // 为真时 LOG 自己抛错：热换失败分支不得因此卡死互斥

  const app = new EventEmitter();
  app.getPath = () => path.join(FX, "home");
  app.getVersion = () => "4.1.2";
  app.relaunch = () => { relaunchCalls += 1; };
  app.quit = () => { quitCalls += 1; };

  const wc = new EventEmitter();
  Object.assign(wc, {
    id: 1,
    getType: () => "window",
    isDestroyed: () => false,
    isLoading: () => false,
    getURL: () => pathToFileURL(path.join(resourcesDir, "index.html")).href,
    executeJavaScript: async (js) => {
      pushes.push(js);
      if (js.includes("__zusagePluginRequests")) return queue.splice(0, 8);
      const m = js.match(/__zusagePluginResult\((.*)\)$/);
      if (m) deliveries.push(JSON.parse(m[1]));
      return null;
    },
  });

  const sandbox = {
    __dirname: runtimeDir,
    URL, AbortController,   // vm 上下文不自带宿主全局：增强区等域的健康检查要用（缺了会停用，与生产装配形态不一致）
    console: { error: (...a) => { if (logThrows) throw new Error("console is broken"); hotLogs.push(a.map(String).join(" ")); } },
    Buffer,
    process: { resourcesPath: resourcesDir, execPath: process.execPath, uptime: () => 1, platform: process.platform, arch: process.arch, env: {} },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn) => { return 1; },
    clearTimeout: () => {},
    module: { exports: {} },
    require: (id) => {
      if (id === "./account-core.cjs" || id === "./account-quota.cjs") return require(path.join(__dirname, "..", id));
      if (id === "./main-supervisor.cjs") return mainRuntime.supervisor();   // 主进程代际监督核（真实模块）：sysmon 域照常装配
      if (id === "path") return path;
      if (id === "url") return require("url");
      if (id === "crypto") return crypto;
      if (id === "fs") return {
        statSync: (file) => {
          if (mainRuntime.isRuntimeModule(file)) return { mtimeMs: 1, size: 1 };   // 监督核与域文件取仓库真文件
          const base = path.basename(String(file));
          if (!(base in mtimes)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          return { mtimeMs: mtimes[base] };
        },
        readFileSync: (file) => {
          if (mainRuntime.isRuntimeModule(file)) return mainRuntime.readRuntimeModule(file);
          if (String(file) in contents) return contents[String(file)];
          if (path.basename(String(file)) === "setting.json") return "{}";
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
        existsSync: () => true,
        watch: () => ({ on() {}, close() {} }),
        writeFileSync: () => {}, renameSync: () => {}, unlinkSync: () => {},
        lstatSync: () => ({ isFile: () => true, isDirectory: () => false }),   // 监督核核对域文件的规范路径
      };
      if (id === "child_process") return {
        spawn: () => { throw new Error("unexpected spawn"); },
        execFile: (cmd, args, opts, cb) => { acks.push({ cmd, args }); if (typeof cb === "function") cb(null); },
      };
      if (id === "electron") return {
        app,
        BrowserWindow: {
          fromWebContents: () => ({ isDestroyed: () => false, isVisible: () => true, isFocused: () => true, isMinimized: () => false }),
          getAllWindows: () => [],
        },
        webContents: { getAllWebContents: () => [wc] },
        dialog: { showMessageBox: async () => ({ response: 1 }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        ipcMain: { on: () => {} },
      };
      if (id === "./python-runtime.cjs") return {
        createPythonRuntime: () => ({
          resolve: async (reason) => { pyResolves.push(reason); return pyResolveResult; },
          currentSync: () => ({ executable: "/usr/bin/python3", prefixArgs: [], source: "managed", epoch: 1 }),
          invalidate: () => {},
        }),
      };
      if (id === "./sysmon-client.cjs") return {
        createSysmonClient: (opts) => ({
          opts,
          applyConfig() {},
          setSubscribed() {},
          setHidden() {},
          invalidateGroup: (group, o) => { sysmonInvalidates.push({ group, o }); },
          dispose: () => { events.push("sysmon.dispose"); },
        }),
        _internals: { rcFastfetchParse: (...a) => parseFn(...a) },
      };
      if (id === "./fastfetch-manager.cjs") return {
        createFastfetchManager: (opts) => {
          lastFfOpts = opts;
          const idNum = ++ffInstances;
          events.push("ff.create#" + idNum);
          return {
            id: idNum,
            isBusy: () => ffBusy,
            status: () => ({ apiVersion: 1, seq: idNum, component: "absent" }),
            getRuntime: () => ({ identity: "id#" + idNum }),
            probe: async () => ({ ok: true, stdout: "[]", durationMs: 5 }),
            noteSensor: () => {},
            dispose: () => {
              events.push("ff.dispose#" + idNum);
              if (ffDisposeCalled) { const signalIt = ffDisposeCalled; ffDisposeCalled = null; signalIt(); }
              const gate = ffDisposeGate;
              ffDisposeGate = null;
              return gate ? gate.then(() => { events.push("ff.dispose-settled#" + idNum); }) : undefined;
            },
          };
        },
      };
      if (id === "./plugin-updater.cjs") return {
        createUpdater: () => {
          updaterInstances += 1;
          return {
            status: () => {
              if (updaterStatusError) throw updaterStatusError;
              return { busy: updaterBusy, installActive: false, phase: updaterBusy ? "downloading" : "idle" };
            },
            tick: async () => {},
            request: async () => {},
            noteRuntimeAcked: () => {},
          };
        },
      };
      throw new Error("unexpected require: " + id);
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(FULL_INJECT, ctx);
  const api = sandbox.module.exports.__zusageTest;
  return {
    api, app, ctx, events, acks, mtimes, contents, runtimeDir, pyResolves, queue, pushes, deliveries,
    sysmonInvalidates, hotLogs,
    get lastFfOpts() { return lastFfOpts; },
    get relaunchCalls() { return relaunchCalls; },
    get quitCalls() { return quitCalls; },
    get updaterInstances() { return updaterInstances; },
    setFfBusy: (v) => { ffBusy = v; },
    setFfDisposeGate: (p) => { ffDisposeGate = p; },
    nextDisposeCall: () => new Promise((r) => { ffDisposeCalled = r; }),
    setUpdaterBusy: (v) => { updaterBusy = v; },
    setUpdaterStatusError: (e) => { updaterStatusError = e; },
    setLogThrows: (v) => { logThrows = v; },
    setPyResolveResult: (v) => { pyResolveResult = v; },
    setParseFn: (fn) => { parseFn = fn; },
  };
}

test("initFastfetchManager wires python resolver, dynamic sysmon parse, onEvent broadcast, and onRuntimeChanged temp invalidation", async () => {
  const h = fullHarness();
  assert.ok(h.lastFfOpts, "启动时应装配 fastfetch-manager");
  assert.equal(h.lastFfOpts.runtimeDir, h.runtimeDir);

  // python 回调将 pyRuntime.resolve 映射为 { cmd, args }（只带一份前缀：Windows `py -3` 曾被拼成 `-3 -3`）；解析失败返回 null
  const py = await h.lastFfOpts.python();
  assert.deepEqual(JSON.parse(JSON.stringify(py)), { cmd: "/usr/bin/python3", args: ["-3"] });
  assert.equal("pre" in py, false);
  h.setPyResolveResult({ executable: null, prefixArgs: [], source: "none" });
  assert.equal(await h.lastFfOpts.python(), null);

  // parse 动态转调 sysmon-client._internals.rcFastfetchParse
  const parsed = h.lastFfOpts.parse("[{}]", "darwin");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.cpu, 61.5);
  assert.equal(parsed.plat, "darwin");

  // onEvent 广播到 window.__zusageFastfetch
  h.lastFfOpts.onEvent({ seq: 9, component: "ready" });
  assert.ok(h.pushes.some((s) => s.includes("__zusageFastfetch") && s.includes('"seq":9')));

  // onRuntimeChanged 定向失效 temp 组（clearSample: true）
  h.api.ensureSysmonClient();
  h.lastFfOpts.onRuntimeChanged("commit");
  assert.deepEqual(JSON.parse(JSON.stringify(h.sysmonInvalidates)), [{ group: "temp", o: { clearSample: true } }]);
});

test("hotReloadMainModules defers whole batch while fastfetchManager is busy and swaps cleanly once idle", async () => {
  const h = fullHarness();
  const sysmon = h.api.ensureSysmonClient();
  assert.equal(sysmon.opts.fastfetch.getRuntime().identity, "id#1");

  // 触发 mtime 变化但 fastfetch 正在忙：整批延后，不 dispose、不更新 mtime
  h.mtimes["fastfetch-manager.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "fastfetch-manager.cjs")] = "/* fastfetch-manager.cjs v2 */";
  h.setFfBusy(true);
  const deferred = await h.api.hotReloadMainModules();
  assert.equal(deferred, false);
  assert.equal(h.api.fastfetchState().manager.id, 1);
  assert.equal(h.api.hotModuleState().mtimes["fastfetch-manager.cjs"], 1000);
  assert.ok(!h.events.includes("ff.dispose#1"));

  // 空闲后热换：旧 dispose → purge → 新建 → sysmonClient.invalidateGroup("temp", {clearSample:false})
  h.setFfBusy(false);
  const swapped = await h.api.hotReloadMainModules();
  assert.equal(swapped, true);
  assert.equal(h.api.fastfetchState().manager.id, 2);
  assert.equal(h.api.hotModuleState().mtimes["fastfetch-manager.cjs"], 2000);
  assert.ok(h.api.hotModuleState().hashes._hotLoadedAt["fastfetch-manager.cjs"] > 0);
  assert.equal(sysmon.opts.fastfetch.getRuntime().identity, "id#2", "sysmon 动态 facade 自动切到新实例");
  assert.deepEqual(JSON.parse(JSON.stringify(h.sysmonInvalidates.at(-1))), { group: "temp", o: { clearSample: false } });
  assert.ok(h.events.indexOf("ff.dispose#1") < h.events.indexOf("ff.create#2"));
  assert.ok(h.acks.length >= 1, "全部热换成功后自动销账 restart marker");
});

test("hot reload waits for the old fastfetchManager's dispose() to settle before the new instance is built (no probe overlap across instances)", async () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  let release = null;
  h.setFfDisposeGate(new Promise((r) => { release = r; }));
  h.mtimes["fastfetch-manager.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "fastfetch-manager.cjs")] = "/* fastfetch-manager.cjs v2 */";

  let settled = false;
  const disposeCalled = h.nextDisposeCall();
  const swapping = h.api.hotReloadMainModules().then((v) => { settled = true; return v; });
  await disposeCalled;   // 旧实例的 dispose() 已被调用（显式信号，不靠睡眠）
  assert.ok(h.events.includes("ff.dispose#1"), "the old instance's dispose() was called");
  assert.ok(!h.events.includes("ff.create#2"), "the new instance must not be built while the old one is still settling");
  assert.equal(settled, false, "the hot-reload tick itself waits");
  assert.equal(h.sysmonInvalidates.length, 0, "temp is not invalidated before the handover");

  release();
  assert.equal(await swapping, true);
  assert.ok(h.events.indexOf("ff.dispose-settled#1") >= 0);
  assert.ok(h.events.indexOf("ff.dispose-settled#1") < h.events.indexOf("ff.create#2"), "the new instance is built only after dispose() settled");
  assert.equal(h.api.fastfetchState().manager.id, 2);
  assert.equal(h.sysmonInvalidates.length, 1, "temp is invalidated once after the handover");
});

test("hot reload: when the app starts quitting while the old fastfetchManager's dispose() is still pending, the handover stops and nothing is rebuilt", async () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  let release = null;
  h.setFfDisposeGate(new Promise((r) => { release = r; }));
  h.mtimes["fastfetch-manager.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "fastfetch-manager.cjs")] = "/* fastfetch-manager.cjs v2 */";

  const acksAtBoot = h.acks.length;   // 测试台启动时 marker「已存在」，会先销一次账
  const disposeCalled = h.nextDisposeCall();
  const swapping = h.api.hotReloadMainModules();
  await disposeCalled;
  assert.ok(h.events.includes("ff.dispose#1"), "the old instance's dispose() was called by the hot reload");
  // 等待期间应用开始退出（before-quit / quit → disposePluginOnQuit）：退出链收走旧实例
  h.api.disposePluginOnQuit();
  release();
  assert.equal(await swapping, false, "the tick reports that it did not complete the swap");
  assert.ok(!h.events.includes("ff.create#2"), "no new manager may be built once the app is quitting");
  assert.equal(h.api.fastfetchState().manager, null, "the quit chain's nulling stands");
  assert.equal(h.api.hotModuleState().mtimes["fastfetch-manager.cjs"], 1000, "mtime is not acknowledged");
  assert.equal(h.sysmonInvalidates.length, 0, "the disposed sysmon client is not touched after the quit");
  assert.equal(h.acks.length, acksAtBoot, "no restart marker is acknowledged");
  assert.equal(h.api.hotModuleState().busy, false, "the hot-reload mutex is released");
});

test("hot reload: an updater that turns busy while the batch waits for the old fastfetchManager is left for the next tick", async () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  const instancesAtBoot = h.updaterInstances;
  const acksAtBoot = h.acks.length;
  let release = null;
  h.setFfDisposeGate(new Promise((r) => { release = r; }));
  h.mtimes["fastfetch-manager.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "fastfetch-manager.cjs")] = "/* fastfetch-manager.cjs v2 */";
  h.mtimes["plugin-updater.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "plugin-updater.cjs")] = "/* plugin-updater.cjs v2 */";

  const disposeCalled = h.nextDisposeCall();
  const swapping = h.api.hotReloadMainModules();
  await disposeCalled;
  assert.ok(h.events.includes("ff.dispose#1"));
  h.setUpdaterBusy(true);   // 更新链在等待期间开始下载：旧更新链还持有旧实例闭包
  release();
  assert.equal(await swapping, true, "partial success: Fastfetch is swapped in");
  assert.equal(h.api.fastfetchState().manager.id, 2);
  assert.equal(h.api.hotModuleState().mtimes["fastfetch-manager.cjs"], 2000);
  assert.equal(h.updaterInstances, instancesAtBoot, "the busy updater is not rebuilt");
  assert.equal(h.api.hotModuleState().mtimes["plugin-updater.cjs"], 1000, "its mtime is not acknowledged: retried next tick");
  assert.equal(h.acks.length, acksAtBoot, "partial: no restart marker is acknowledged");

  // 日志把「忙态推迟」和「真正失败」分开说：更新器不在「失败保留待重启」里
  const swappedLine = h.hotLogs.find((l) => l.includes("hot reloaded main modules:") && l.includes("fastfetch-manager.cjs"));
  assert.ok(swappedLine, "the partial swap is logged");
  assert.ok(swappedLine.includes("（更新器忙，推迟到下一轮: plugin-updater.cjs）"), swappedLine);
  assert.ok(!swappedLine.includes("失败保留待重启"), swappedLine);
  assert.ok(h.hotLogs.some((l) => l.includes("hot reload deferred: updater busy (turned busy while the batch was waiting)")));

  // 下一轮：更新链空闲后换入并销账
  h.setUpdaterBusy(false);
  assert.equal(await h.api.hotReloadMainModules(), true);
  assert.equal(h.updaterInstances, instancesAtBoot + 1);
  assert.equal(h.api.hotModuleState().mtimes["plugin-updater.cjs"], 2000);
  assert.ok(h.acks.length > acksAtBoot, "the marker is acknowledged once the whole batch is in");
});

test("hot reload does nothing once the app has started quitting: a later tick must not rebuild what the quit chain tore down", async () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  h.api.disposePluginOnQuit();   // 退出链：shuttingDown = true，管理器已被收走
  h.events.length = 0;
  const acksAtBoot = h.acks.length;
  h.mtimes["fastfetch-manager.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "fastfetch-manager.cjs")] = "/* fastfetch-manager.cjs v2 */";

  // 退出链之后轮询定时器仍可能跳一拍（或更新链的回调进来）
  assert.equal(await h.api.hotReloadMainModules(), false);
  assert.ok(!h.events.includes("ff.create#2"), "no module may be rebuilt after the quit chain ran");
  assert.equal(h.api.fastfetchState().manager, null);
  assert.equal(h.api.hotModuleState().mtimes["fastfetch-manager.cjs"], 1000);
  assert.equal(h.sysmonInvalidates.length, 0);
  assert.equal(h.acks.length, acksAtBoot);
  assert.equal(h.api.hotModuleState().busy, false);
});

test("hot reload releases its mutex before it resolves, so a same-realm caller can re-enter right after awaiting it", async () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  h.mtimes["fastfetch-manager.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "fastfetch-manager.cjs")] = "/* fastfetch-manager.cjs v2 */";

  // 在沙箱自己的 realm 里 await：跨 realm 的 await 会多一拍微任务，掩盖「先结算、后放锁」的顺序
  const [value, busyRightAfter] = await vm.runInContext(
    "(async () => { const v = await module.exports.__zusageTest.hotReloadMainModules(); return [v, module.exports.__zusageTest.hotModuleState().busy]; })()", h.ctx);
  assert.equal(value, true);
  assert.equal(busyRightAfter, false, "hotMainBusy must already be false when the awaited call resumes");
});

test("hot reload: a batch that throws settles as false and releases its mutex, even when the logger itself throws", { timeout: 15000 }, async () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  const acksAtBoot = h.acks.length;
  const updatersAtBoot = h.updaterInstances;
  h.mtimes["plugin-updater.cjs"] = 2000;
  h.contents[path.join(h.runtimeDir, "plugin-updater.cjs")] = "/* plugin-updater.cjs v2 */";
  h.setUpdaterStatusError(new Error("updater status exploded"));   // 整批热换在读更新链忙态时抛错，落到包装器的失败分支

  // 在沙箱自己的 realm 里 await：调用方恢复的那一刻互斥必须已经放开（跨 realm 会多一拍微任务，掩盖顺序）
  const run = () => vm.runInContext(
    "(async () => { const v = await module.exports.__zusageTest.hotReloadMainModules(); return [v, module.exports.__zusageTest.hotModuleState().busy]; })()", h.ctx);
  assert.deepEqual([...(await run())], [false, false], "a rejected batch reports false and has already released hotMainBusy");
  assert.equal(h.api.hotModuleState().mtimes["plugin-updater.cjs"], 1000, "a batch that threw acknowledges no mtime");
  assert.equal(h.updaterInstances, updatersAtBoot, "nothing was rebuilt");
  assert.ok(h.hotLogs.some((l) => l.includes("hot reload failed: updater status exploded")));

  // LOG 自己也抛错：失败分支照样放互斥、照样结算（等不到就撞上面的超时，不靠睡眠）
  h.setLogThrows(true);
  assert.deepEqual([...(await run())], [false, false], "a throwing logger must not leave hotMainBusy stuck");
  assert.equal(h.api.hotModuleState().busy, false);

  // 抛错原因消失后下一轮照常换入并销账：互斥没有被上一轮的异常带走
  h.setLogThrows(false);
  h.setUpdaterStatusError(null);
  assert.equal(await h.api.hotReloadMainModules(), true);
  assert.equal(h.api.hotModuleState().mtimes["plugin-updater.cjs"], 2000);
  assert.equal(h.updaterInstances, updatersAtBoot + 1);
  assert.ok(h.acks.length > acksAtBoot, "the restart marker is acknowledged once the batch actually lands");
});

test("relaunch gate blocks restart while fastfetchManager is busy", async () => {
  const h = fullHarness();
  h.setFfBusy(true);
  h.queue.push({ action: "relaunch", requestId: "rel-1" });
  await h.api.pollPluginRequests();
  assert.equal(h.relaunchCalls, 0);
  assert.equal(h.quitCalls, 0);
  const reply = h.deliveries.find((d) => d && d.id === "rel-1");
  assert.ok(reply, "relaunch 被忙态阻断时必须回执");
  assert.equal(reply.ok, false);
});

test("disposePluginOnQuit disposes fastfetchManager before sysmonClient", () => {
  const h = fullHarness();
  h.api.ensureSysmonClient();
  h.events.length = 0;
  h.api.disposePluginOnQuit();
  const ffIdx = h.events.indexOf("ff.dispose#1");
  const sysIdx = h.events.indexOf("sysmon.dispose");
  assert.ok(ffIdx >= 0, "退出必须调用 fastfetchManager.dispose()");
  assert.ok(sysIdx >= 0, "退出必须调用 sysmonClient.dispose()");
  assert.ok(ffIdx < sysIdx, "必须先停 fastfetchManager 再停 sysmonClient");
});

test("resmon-fastfetch-test: a successful re-test invalidates the temp group (clearSample:false) so the 600s no-sensor backoff cannot hold the tooltip; failures and a missing sysmon do not", async () => {
  const invalidated = [];
  const sysmonClient = { invalidateGroup: (group, o) => invalidated.push({ group, o }) };
  let next = { ok: true, status: { component: "ready" }, sample: { ok: true, cpu: 58.4, gpus: [], reason: null, sensorState: "partial" } };
  const mgr = { isBusy: () => false, status: () => ({ component: "ready" }), test: async () => next };
  const wc = makeWc(1);

  const okRun = makeSliceSandbox({ fastfetchManager: mgr, sysmonClient });
  await okRun.sb.handleResmonRequest({ action: "resmon-fastfetch-test", requestId: "1" }, wc);
  assert.deepEqual(JSON.parse(JSON.stringify(invalidated)), [{ group: "temp", o: { clearSample: false } }], "re-test success must make sysmon re-sample at once, keeping the existing sample");

  next = { ok: false, errorCode: "integrity-failed" };
  await okRun.sb.handleResmonRequest({ action: "resmon-fastfetch-test", requestId: "2" }, wc);
  assert.equal(invalidated.length, 1, "a failed re-test must not invalidate");
  assert.deepEqual(okRun.deliveries.find((d) => d.requestId === "2").result, { ok: false, errorCode: "integrity-failed" });

  // sysmonClient 缺席（旧 loader / 采样器未就绪）：照常回执，不报错
  next = { ok: true, status: { component: "ready" }, sample: { ok: true, cpu: 1, gpus: [], reason: null, sensorState: "available" } };
  const bare = makeSliceSandbox({ fastfetchManager: mgr });
  await bare.sb.handleResmonRequest({ action: "resmon-fastfetch-test", requestId: "3" }, wc);
  assert.equal(bare.deliveries.find((d) => d.requestId === "3").result.ok, true);
  assert.equal(bare.logs.some((l) => /re-test invalidate temp failed/.test(l)), false);
});
