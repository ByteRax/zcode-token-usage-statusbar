"use strict";
// v179 自动压缩阈值接线回归：pollPluginRequests 白名单新分支（autocompact-patch/
// autocompact-config）分发契约 + pushPluginState 的 enginePatch 状态字段注入。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { getInjectSlice, sliceInject } = require("./helpers/overlay-extract.cjs");

function pollSlice() {
  return getInjectSlice("pollPluginRequests");
}

function runPoll(requests, stubs) {
  const HOST_URL = require("url").pathToFileURL(path.join(path.sep, "client", "resources", "app", "out", "main", "index.js")).href;
  const wc = { isDestroyed: () => false, getURL: () => HOST_URL, executeJavaScript: async () => requests };
  const calls = { patch: [], config: [], deliveries: [] };
  vm.runInNewContext(pollSlice() + "\npollPluginRequests();", {
    path, fileURLToPath: require("url").fileURLToPath,
    process: { platform: process.platform, resourcesPath: path.join(path.sep, "client", "resources") },
    webContents: { getAllWebContents: () => [wc] },
    isMainWindowState: () => true,
    pluginRequestBusy: false,
    pluginUpdater: null, quotaClient: null, enginePatcher: null, modelPuller: null, gitTick: async () => { },
    setAnswerRateLine: () => { }, setRestartNotice: () => { }, setQuotaEnabled: () => { }, setResetBadgeEnabled: () => { },
    handleQuotaProviders: () => { }, handleQuotaSourceRequest: () => { }, handleModelPullRequest: () => { },
    queryTurnText: () => { }, quotaEnabled: () => true, enhanceEnabled: () => true,
    setAutoCompactPatch: (enabled, wc2, requestId) => calls.patch.push({ enabled, requestId }),
    handleAutoCompactConfig: (req2) => calls.config.push({ mode: req2.mode, value: req2.value, requestId: req2.requestId }),
    deliverPluginRequest: (w, requestId, result) => calls.deliveries.push({ requestId, result }),
    LOG: () => { }, setTimeout, clearTimeout, Promise,
  });
  return calls;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));   // pollPluginRequests 是 async：等分发落账再断言

test("autocompact-patch dispatches only with a strict boolean", async () => {
  const ok = runPoll([{ action: "autocompact-patch", enabled: true, requestId: "r1" }]);
  await settle();
  assert.deepEqual(ok.patch, [{ enabled: true, requestId: "r1" }]);
  const bad = runPoll([{ action: "autocompact-patch", enabled: "yes", requestId: "r2" }]);
  await settle();
  assert.deepEqual(bad.patch, [], "非布尔拒绝：不落白名单分支");
});

test("autocompact-config dispatches mode/value passthrough", async () => {
  const calls = runPoll([{ action: "autocompact-config", mode: "percent", value: 70, requestId: "r3" }]);
  await settle();
  assert.deepEqual(calls.config, [{ mode: "percent", value: 70, requestId: "r3" }]);
});

test("summary-list 只回请求窗口；配置写入成功才广播", () => {
  const handler = sliceInject("function handleAutoCompactConfig(req, wc) {", "/* ---------- market settings");
  const windows = [{ id: 1 }, { id: 2 }], replies = [], pushes = [];
  const model = { providerId: "p", modelId: "m" };
  const handle = vm.runInNewContext(handler + "\nhandleAutoCompactConfig", {
    enginePatcher: { writeConfig(mode, value) {
      if (mode === "summary-list") return { models: [model] };
      if (mode === "invalid") throw new Error("invalid mode");
      return { mode, value };
    } },
    broadcastPluginState: () => pushes.push("broadcast"),
    deliverPluginRequest: (wc, id, result) => replies.push({ wc, id, ...result }),
  });
  handle({ mode: "summary-list", requestId: "list" }, windows[1]);
  assert.deepEqual(replies, [{ wc: windows[1], id: "list", ok: true, config: { models: [model] } }]);
  assert.equal(pushes.length, 0);
  for (const [mode, value] of [["summary-model", model], ["summary-model", { ...model, reasoningLevel: "low" }], ["summary-model", null], ["percent", 70]]) {
    const before = pushes.length;
    handle({ mode, value, requestId: "save" }, windows[0]);
    assert.equal(pushes.length, before + 1);
    assert.deepEqual(replies.pop(), { wc: windows[0], id: "save", ok: true, config: { mode, value } });
  }
  const before = pushes.length;
  handle({ mode: "invalid", requestId: "bad" }, windows[1]);
  assert.equal(pushes.length, before);
  assert.deepEqual(replies.pop(), { wc: windows[1], id: "bad", ok: false, error: "invalid mode" });
});

test("开发安装主桥将压缩配置定位到引擎读取的固定目录", () => {
  const init = sliceInject("function initEnginePatcher() {", "\ninitEnginePatcher();");
  let options;
  vm.runInNewContext(init + "\ninitEnginePatcher();", {
    HERE: "checkout", path, process: {}, app: { getVersion: () => "fixture" }, enginePatcher: null,
    require: name => name === "os" ? { homedir: () => "home" } : {
      createEnginePatcher(o) { options = o; return { syncStartup() {} }; },
    }, LOG: () => {},
  });
  assert.equal(options.runtime, "checkout");
  assert.equal(options.configDir, path.join("home", ".zcode", "zcode-token-usage-statusbar"));
});

function pushStateSlice() {
  return getInjectSlice("pushPluginState");
}

test("pushPluginState carries enginePatch status for the settings panel", () => {
  let captured = null;
  const wc = { isDestroyed: () => false, executeJavaScript: async (js) => { captured = js; } };
  vm.runInNewContext(pushStateSlice() + "\npushPluginState(wc, { foo: 1 });", {
    wc,
    isMainWindowState: () => true, isLocalHostPage: () => true,
    readCfgCached: () => ({ answer_rate_line: false, restart_notice: true }),
quotaEnabled: () => false, resetBadgeEnabled: () => true, insightsEntryEnabled: () => false, healSecondJumpEnabled: () => false, enhanceEnabled: () => true, suggestEnabled: () => true, enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: 'default', keyConfigured: false }), enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "0000000000000000", grantCount: 0 }), quotaClient: null, mobileEnabled: () => false, quotaClient: null,
    enginePatcher: { status: () => ({ enabled: true, state: "applied", build: "3.17.1" }) },
    JSON, webContentsDummy: 0,
  });
  assert.ok(captured && captured.includes("window.__zusagePluginUpdate"), "走 __zusagePluginUpdate 通道");
  const payload = JSON.parse(captured.replace(/^window\.__zusagePluginUpdate && window\.__zusagePluginUpdate\(/, "").replace(/\)$/s, ""));
  assert.equal(payload.enginePatch.state, "applied");
  assert.equal(payload.enginePatch.build, "3.17.1");
  assert.equal(payload.rateLine, false);
  assert.equal(payload.restartNotice, true);
  assert.equal(payload.insightsEntryEnabled, false, "insights_entry_enabled truth rides the plugin state (issue #541 panel toggle)");
});

test("pushPluginState survives a missing engine patcher (null field)", () => {
  let captured = null;
  const wc = { isDestroyed: () => false, executeJavaScript: async (js) => { captured = js; } };
  vm.runInNewContext(pushStateSlice() + "\npushPluginState(wc, {});", {
    wc,
    isMainWindowState: () => true, isLocalHostPage: () => true,
    readCfgCached: () => ({}),
quotaEnabled: () => false, resetBadgeEnabled: () => false, insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false, enhanceEnabled: () => true, suggestEnabled: () => true, enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: 'default', keyConfigured: false }), enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "0000000000000000", grantCount: 0 }), quotaClient: null, mobileEnabled: () => false, quotaClient: null,
    enginePatcher: null,
    JSON,
  });
  assert.ok(captured.includes('"enginePatch":null'), "patcher 缺失时推送 null（旧主进程兼容形状）");
});
